const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const crypto=require('node:crypto');

test('foreground embeds exact uploaded MP3 bytes',()=>{
  const source=fs.readFileSync('public/bell.js','utf8');
  const clip=Buffer.from(source.match(/const clip = '([^']+)'/)[1],'base64');
  assert.equal(clip.length,31200);
  assert.equal(crypto.createHash('sha256').update(clip).digest('hex'),'ad653c5a6c62d0b1563ff35704d250f7598dd62c2c65cd44ef7a0420a317f03a');
});

test('closed-tab push displays one generic audible notification and click reopens chat',async()=>{
  const handlers={}, notifications=[], opened=[];
  const self={
    location:{origin:'https://connectchat.example'},
    registration:{showNotification:async(title,options)=>notifications.push({title,options})},
    clients:{matchAll:async()=>[],openWindow:async(path)=>opened.push(path)},
    addEventListener:(event,fn)=>handlers[event]=fn
  };
  vm.runInNewContext(fs.readFileSync('public/bell-sw.js','utf8'),{self,URL});
  let pending;
  handlers.push({data:{json:()=>({type:'invalid'})},waitUntil:p=>pending=p});
  assert.equal(notifications.length,0);
  handlers.push({data:{json:()=>({type:'bell'})},waitUntil:p=>pending=p});
  await pending;
  assert.equal(notifications.length,1);
  assert.equal(notifications[0].options.tag,'connect-bell');
  assert.notEqual(notifications[0].options.silent,true);
  assert.equal(notifications[0].title,'Connect');
  assert.equal(notifications[0].options.body,'Nenu Vacheysaa....');
  let closed=false;
  handlers.notificationclick({notification:{close:()=>closed=true},waitUntil:p=>pending=p});
  await pending;
  assert.equal(closed,true);
  assert.deepEqual(opened,['/chat']);
});
