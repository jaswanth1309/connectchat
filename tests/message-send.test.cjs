// Exercise the actual browser send functions without a network or production accounts.
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const source = fs.readFileSync(path.join(__dirname, '../public/chat.js'), 'utf8');
const start = source.indexOf('const pendingSends=new Map();');
const end = source.indexOf("msgInput.addEventListener('input',()=>{", start);
assert.ok(start >= 0 && end > start);
function harness(handler) {
  let nextKey = 0;
  const calls = [], notices = [];
  const state = {me:'Alice',activeChat:'Bobby',reply:null,messages:{Bobby:[]}};
  const msgInput = {value:'hello',focus(){}};
  const ctx = { state, msgInput, sendBtn:{disabled:false}, editing:null,
    by:()=>({classList:{contains:()=>false}}), crypto:{randomUUID:()=>`retry-${++nextKey}`},
    AbortSignal, api:async (url,options)=>{assert.equal(url,'/messages');assert.equal(options.method,'POST');const payload=JSON.parse(options.body);calls.push(payload);return handler(payload,state,calls.length);},
    messageArrived:m=>{if(!state.messages.Bobby.some(x=>x.id===m.id))state.messages.Bobby.push(m)},
    resizeComposer(){},hideExtras(){},syncChats(){},chooseReply(){},toast:m=>notices.push(m)};
  vm.createContext(ctx);vm.runInContext(source.slice(start,end),ctx);
  return {state,msgInput,calls,notices,send:()=>ctx.sendCurrentMessage()};
}
const committed = payload=>({id:42,sender:'Alice',receiver:'Bobby',content:payload.content,clientMessageId:payload.clientMessageId});
const ok = data=>({ok:true,json:async()=>data});
test('network failure leaves draft; retry has same id and clears after commit',async()=>{
  const h=harness(async (payload,state,attempt)=>{if(attempt===1)throw Error('offline');return ok(committed(payload))});
  await h.send();assert.equal(h.msgInput.value,'hello');assert.equal(h.state.messages.Bobby.length,0);assert.equal(h.notices.length,1);
  await h.send();assert.equal(h.calls[0].clientMessageId,h.calls[1].clientMessageId);assert.equal(h.msgInput.value,'');assert.equal(h.state.messages.Bobby.length,1);
});
test('server failure is not treated as successful send',async()=>{
  const h=harness(async()=>({ok:false,status:500}));await h.send();assert.equal(h.msgInput.value,'hello');assert.equal(h.notices.length,1);
});
test('socket echo of committed request can confirm lost HTTP response',async()=>{
  const h=harness(async (payload,state)=>{state.messages.Bobby.push(committed(payload));throw Error('response lost')});
  await h.send();assert.equal(h.msgInput.value,'');assert.equal(h.state.messages.Bobby.length,1);assert.equal(h.notices.length,0);
});
test('identical text intentionally sent a second time uses a fresh key',async()=>{
  const h=harness(async payload=>ok(committed(payload)));await h.send();h.msgInput.value='hello';await h.send();assert.notEqual(h.calls[0].clientMessageId,h.calls[1].clientMessageId);
});
