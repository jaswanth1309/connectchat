const {test}=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs'),vm=require('node:vm');
const source=fs.readFileSync('public/chat.js','utf8');
const start=source.indexOf('function nearBottom(){'),end=source.indexOf('// Store the first message',start);
function harness(top=700){
  let visible=false,scrollTop=top,id=0;
  const timers=new Map();
  const row={style:{get display(){return visible?'flex':'none'},set display(v){visible=v==='flex';scrollTop=Math.min(scrollTop,1000-(visible?275:300))}}};
  const thread={scrollHeight:1000,get clientHeight(){return visible?275:300},get scrollTop(){return scrollTop},set scrollTop(v){scrollTop=Math.min(v,1000-thread.clientHeight)}};
  const state={activeChat:'Peer'},name={textContent:''},avatar={name:null},classes=new Set();
  const pane={classList:{toggle:(key,on)=>on?classes.add(key):classes.delete(key)}};
  const ctx=vm.createContext({thread,state,typingTimer:null,by:k=>({typingRow:row,typingName:name,typingAvatar:avatar,chatPane:pane})[k],renderAvatar:(el,n)=>el.name=n,displayNameFor:u=>u==='Peer'?'Friend':u,
    setTimeout:(fn,ms)=>{assert.equal(ms,2300);timers.set(++id,fn);return id},
    clearTimeout:key=>timers.delete(key)});
  vm.runInContext(source.slice(start,end),ctx);
  return {row,thread,state,name,avatar,classes,timers,call:(...args)=>ctx.setTypingIndicator(...args),timeout:()=>{const fn=[...timers.values()][0];fn()}};
}
test('last message stays fully visible at the bottom when typing row appears and disappears',()=>{
  const t=harness();t.call('Peer');
  assert.equal(t.row.style.display,'flex');assert.equal(t.name.textContent,'Friend is typing');assert.equal(t.avatar.name,'Friend');assert.ok(t.classes.has('typing-active'));
  assert.equal(t.thread.scrollTop+t.thread.clientHeight,t.thread.scrollHeight);
  t.timeout();
  assert.equal(t.row.style.display,'none');assert.equal(t.name.textContent,'');assert.ok(!t.classes.has('typing-active'));assert.equal(t.thread.scrollTop+t.thread.clientHeight,t.thread.scrollHeight);
});
test('typing does not scroll a reader who is browsing older messages',()=>{
  const t=harness(180);t.call('Peer');assert.equal(t.thread.scrollTop,180);t.timeout();assert.equal(t.thread.scrollTop,180);
});
test('a repeated cue refreshes the timer, and a chat switch or incoming message clears it',()=>{
  const t=harness();t.call('Peer');const first=[...t.timers.keys()][0];t.call('Peer');
  assert.equal(t.timers.size,1);assert.ok(!t.timers.has(first));t.call();
  assert.equal(t.timers.size,0);assert.equal(t.row.style.display,'none');
});
test('typing cues from another chat leave the active transcript untouched',()=>{
  const t=harness();t.call('Unrelated');assert.equal(t.row.style.display,'none');assert.equal(t.timers.size,0);
});
