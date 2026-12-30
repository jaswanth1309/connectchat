const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const js = fs.readFileSync(path.join(__dirname, '../public/chat.js'), 'utf8');
const code = js.slice(js.indexOf('let uploading=false;'),js.indexOf('const urls=new Set();'));
const id='01234567-89ab-4def-acdc-0123456789ab';
const partSize=8*1024*1024;
function setup(api) {
  const els={}, sent=[], notes=[];
  const by=k=>els[k]??={};
  const scope={state:{me:'Alpha',reply:{id:21},activeChat:'Bravo'},api,by,
    setTimeout:fn=>fn(), AbortController, FormData, messageArrived:m=>sent.push(m),
    toast:s=>notes.push(s),chooseReply:()=>{}};
  vm.runInNewContext(code,scope);
  return {sent,notes,by,upload:scope.upload};
}
const start=()=>Response.json({id,partSize});
test('client retries just the failed part and sends one reply',async()=>{
  const pieces=[],calls=[];
  const {by,sent,notes,upload}=setup(async (p,opts)=>{
    if(p==='/media/uploads'){
      const body=JSON.parse(opts.body);
      assert.equal(body.replyToId,21);
      assert.equal(body.receiver,'Bravo');
      return start();
    }
    if(opts.method==='PUT'){
      const n=Number(p.split('/').at(-1));
      calls.push(n);
      if(calls.length===2)return new Response(null,{status:503});
      pieces.push(opts.body.size);
      return new Response(null,{status:204});
    }
    assert.equal(p,'/media/uploads/'+id+'/complete');
    return Response.json({id:103});
  });
  const size=101*1024*1024+123;
  await upload({size,name:'big.txt',type:'text/plain',slice:(from,to)=>({size:to-from})},'Bravo');
  assert.deepEqual(notes,[]);
  assert.deepEqual(calls,[1,2,2,3,4,5,6,7,8,9,10,11,12,13]);
  assert.equal(pieces.reduce((a,b)=>a+b,0),size);
  assert.equal(sent.length,1);
  assert.equal(by('uploadStatus').hidden,true);
  assert.equal(by('attachBtn').disabled,false);
});
test('cancelling a file aborts the upload and releases its slot',async()=>{
  const calls=[];
  const {by,upload,sent}=setup(async (p,opts)=>{
    calls.push(opts.method);
    if(opts.method==='POST')return start();
    if(opts.method==='PUT'){
      by('stopUpload').onclick();
      opts.signal.throwIfAborted();
    }
    return new Response(null,{status:204});
  });
  await upload({size:partSize+1,name:'test.png',type:'image/png',slice:()=>new Blob()},'Bravo');
  assert.deepEqual(calls,['POST','PUT','DELETE']);
  assert.equal(by('attachBtn').disabled,false);
  assert.deepEqual(sent,[]);
});
