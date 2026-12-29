const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');

const source=fs.readFileSync(path.join(__dirname,'../public/chat.js'),'utf8');
const start=source.indexOf('function createScreenHistory(');
const end=source.indexOf('function renderScreenRoute(',start);
assert.ok(start>=0&&end>start);
const sandbox={};
vm.createContext(sandbox);
vm.runInContext(source.slice(start,end),sandbox);

function fixture(){
  const stack=[{outside:true},null], seen=[];
  let cursor=1, pendingBack=false;
  const history={
    get state(){return stack[cursor]},
    get size(){return stack.length},
    get index(){return cursor},
    get backPending(){return pendingBack},
    pushState(value,unused,url){assert.equal(url,'/chat');stack.splice(cursor+1);stack.push(value);cursor++},
    replaceState(value,unused,url){assert.equal(url,'/chat');stack[cursor]=value},
    back(){assert.equal(pendingBack,false,'duplicate Back while the first is pending');pendingBack=true},
    performBack(){assert.ok(cursor>0);cursor--;pendingBack=false;return controller.pop(stack[cursor])},
    forward(){assert.ok(cursor<stack.length-1);cursor++;return controller.pop(stack[cursor])},
  };
  let controller;
  const init=user=>{
    controller=sandbox.createScreenHistory(history,route=>seen.push(JSON.parse(JSON.stringify(route))));
    controller.start(user);
    return controller;
  };
  init('Alice');
  return {init,history,seen,get navigation(){return controller},get latest(){return seen.at(-1)}};
}
test('system Back from an opened chat stays inside app, then Back from Chats exits',()=>{
  const h=fixture();
  assert.equal(h.latest.screen,'chats');
  h.navigation.go('chat','Bobby');
  assert.equal(h.history.size,3);
  assert.deepEqual(h.latest,{screen:'chat',peer:'Bobby'});
  assert.equal(h.history.performBack(),true);
  assert.equal(h.latest.screen,'chats');
  // Root Back is an ordinary browser history traversal, not another entry.
  assert.equal(h.history.performBack(),false);
  assert.equal(h.history.index,0);
});
test('Me and Search each support one-step Back; chat from search replaces secondary entry',()=>{
  const h=fixture();
  h.navigation.go('me');
  assert.equal(h.latest.screen,'me');
  assert.equal(h.history.performBack(),true);
  h.navigation.go('search');
  assert.equal(h.latest.screen,'search');
  h.navigation.go('chat','Bobby');
  h.navigation.go('chat','Clara');
  h.navigation.go('chat','Clara');
  assert.equal(h.history.size,3,'secondary screens do not accumulate');
  assert.deepEqual(h.latest,{screen:'chat',peer:'Clara'});
  assert.equal(h.history.performBack(),true);
  assert.equal(h.latest.screen,'chats');
});
test('in-app Back uses browser history and ignores duplicate taps before popstate',()=>{
  const h=fixture();
  h.navigation.go('chat','Bobby');
  h.navigation.go('chats');
  h.navigation.go('chats');
  assert.equal(h.history.backPending,true);
  assert.equal(h.history.performBack(),true);
  assert.equal(h.latest.screen,'chats');
  assert.equal(h.history.forward(),true);
  assert.deepEqual(h.latest,{screen:'chat',peer:'Bobby'});
});
test('refresh restores current screen without adding entries, account switch resets to Chats',()=>{
  const h=fixture();
  h.navigation.go('chat','Bobby');
  const old=h.history.state;
  h.init('Alice');
  assert.deepEqual(h.latest,{screen:'chat',peer:'Bobby'});
  assert.equal(h.history.size,3);
  h.init('OtherUser');
  assert.equal(h.latest.screen,'chats');
  assert.equal(h.navigation.pop(old),false,'previous account route cannot be restored');
  assert.equal(h.history.size,3);
});
test('invalid screen or peer cannot be added to browser history',()=>{
  const h=fixture();
  h.navigation.go('chat','/auth');
  h.navigation.go('bogus');
  h.navigation.go('chat',null);
  assert.equal(h.history.size,2);
  assert.equal(h.latest.screen,'chats');
});
test('popstate renders prior screen, closes conversation and clears modal overlays',()=>{
  const calls=[];
  const state={activeChat:'Bobby'};
  const ctx={
    state, all:()=>[{close:()=>calls.push('dialog closed')}],
    cmdk:{classList:{remove:()=>calls.push('palette closed')}},
    closeChat:raw=>{assert.equal(raw,true);calls.push('chat closed');state.activeChat=null},
    showPage:(page,raw)=>{assert.equal(raw,true);calls.push('page:'+page)},
    openChat:(peer,raw)=>{assert.equal(raw,true);calls.push('chat:'+peer)}
  };
  vm.createContext(ctx);
  const rendererEnd=source.indexOf('const screenHistory=',end);
  vm.runInContext(source.slice(end,rendererEnd),ctx);
  ctx.renderScreenRoute({screen:'chats',peer:null});
  assert.deepEqual(calls,['dialog closed','palette closed','chat closed','page:chats']);
  calls.length=0;
  ctx.renderScreenRoute({screen:'chat',peer:'Bobby'});
  assert.deepEqual(calls,['dialog closed','palette closed','chat:Bobby']);
});
