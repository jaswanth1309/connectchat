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
    renderMessages(){},paintOutbox(){},resizeComposer(){},hideExtras(){},syncChats(){},chooseReply(){},toast:m=>notices.push(m)};
  vm.createContext(ctx);vm.runInContext(source.slice(start,end),ctx);
  return {state,msgInput,calls,notices,ctx,pending:()=>vm.runInContext('[...pendingSends.values()]',ctx),send:()=>ctx.sendCurrentMessage()};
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
test('rapid taps instantly free the composer and keep identical texts in order',async()=>{
  const pending=[];
  const h=harness((payload,state,n)=>new Promise(resolve=>pending.push(()=>resolve(ok({...committed(payload),id:n})))));
  const first=h.send();assert.equal(h.msgInput.value,'');assert.equal(h.ctx.sendBtn.disabled,false);
  h.msgInput.value='hello';const second=h.send();
  assert.equal(h.pending().length,2);assert.equal(h.calls.length,1);
  h.msgInput.value='unsent draft';pending[0]();await first;
  assert.equal(h.calls.length,2);assert.notEqual(h.calls[0].clientMessageId,h.calls[1].clientMessageId);
  pending[1]();await second;
  assert.equal(h.pending().length,0);assert.equal(h.msgInput.value,'unsent draft');
  assert.equal(h.state.messages.Bobby.length,2);
});
test('failure never overwrites a newer draft and explicit retry is idempotent',async()=>{
  let fail;
  const h=harness((payload,state,n)=>n===1?new Promise((_,reject)=>{fail=reject}):ok(committed(payload)));
  const sending=h.send();h.msgInput.value='newer';fail(Error('lost'));await sending;
  assert.equal(h.msgInput.value,'newer');const [entry]=h.pending();assert.equal(entry.failed,true);
  await h.ctx.queueSend(entry);
  assert.equal(h.calls[1].clientMessageId,h.calls[0].clientMessageId);
  assert.equal(h.pending().length,0);assert.equal(h.msgInput.value,'newer');
});
test('socket echo releases the next request before a slow HTTP acknowledgement',async()=>{
  let release;
  const h=harness((payload,state,n)=>n===1?new Promise(resolve=>{release=()=>resolve(ok(committed(payload)))}):ok({...committed(payload),id:43}));
  const first=h.send();h.msgInput.value='next';const next=h.send();
  const saved=committed(h.calls[0]);
  assert.equal(h.ctx.confirmPending({...saved,sender:'Charlie'}),false);
  assert.equal(h.ctx.confirmPending({...saved,receiver:'Charlie'}),false);
  assert.equal(h.ctx.confirmPending(saved),true);
  h.ctx.messageArrived(saved);
  await Promise.all([first,next]);assert.equal(h.calls.length,2);
  release();await new Promise(setImmediate);
  assert.equal(h.state.messages.Bobby.length,2);assert.equal(h.pending().length,0);
});
test('a queued send does not cross an account boundary',async()=>{
  let release;
  const h=harness(payload=>new Promise(resolve=>{release=()=>resolve(ok(committed(payload)))}));
  const first=h.send();h.msgInput.value='more';const next=h.send();
  h.state.me=null;release();await Promise.all([first,next]);
  assert.equal(h.calls.length,1);assert.equal(h.pending().length,0);
});
test('an acknowledged socket burst sends immediately without HTTP requests',async()=>{
  const h=harness(()=>{throw Error('unexpected HTTP')});
  Object.assign(h.state,{wsConnected:true,socketAck:true});
  const frames=[];
  Object.assign(h.ctx,{setTimeout,clearTimeout,transmit:(route,msg)=>{assert.equal(route,'private-message');frames.push(msg);return true}});
  const first=h.send();h.msgInput.value='next';const next=h.send();
  assert.equal(frames.length,2);
  for(const payload of frames)assert.equal(h.ctx.confirmPending(committed(payload)),true);
  await Promise.all([first,next]);
  assert.equal(h.calls.length,0);assert.equal(h.pending().length,0);
});
test('socket loss falls back once with the original id',async()=>{
  const h=harness(payload=>ok(committed(payload)));
  Object.assign(h.state,{wsConnected:true,socketAck:true});
  let frame;
  Object.assign(h.ctx,{setTimeout,clearTimeout,transmit:(_,msg)=>{frame=msg;return true}});
  const send=h.send();h.pending()[0].wake();await send;
  assert.equal(h.calls.length,1);assert.equal(h.calls[0].clientMessageId,frame.clientMessageId);
  assert.equal(h.pending().length,0);
});
