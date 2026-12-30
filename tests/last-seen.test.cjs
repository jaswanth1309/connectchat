const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('public/chat.js','utf8');
const a=source.indexOf('function formatLastSeen('),b=source.indexOf("by('backBtn').onclick",a);
const c=source.indexOf('let presenceGeneration=0;'),d=source.indexOf('/* ---------------- SEND MESSAGE',c);
const e=source.indexOf('/* Last seen privacy'),f=source.indexOf('/* ---------------- API layer',e);
function fixture(api=async()=>({ok:true,json:async()=>({onlineUsers:[],peer:null})})){
  const elements={},calls=[],toasts=[];
  const state={me:'Viewer',activeChat:'Peer',onlineUsers:new Set(),peerPresence:null,inChat:false};
  function by(id){return elements[id]??={
    textContent:'',value:'true',hidden:false,disabled:false,open:false,
    classList:{toggle(){}},querySelector(){return null},
    showModal(){this.open=true},close(){this.open=false;this.closeHandler?.()},
    addEventListener(event,fn){this[event+'Handler']=fn}
  }}
  const document={hidden:false,getElementById:by};
  const ctx=vm.createContext({state,by,document,chatListEl:{querySelectorAll:()=>[]},Date,
    api:async(path,opts)=>{calls.push([path,opts]);return api(path,opts)},toast:m=>toasts.push(m)});
  for(const snippet of [source.slice(a,b),source.slice(c,d),source.slice(e,f)])vm.runInContext(snippet,ctx);
  return {state,by,calls,ctx,document,toasts};
}
test('offline timestamp formatted in local time; hidden or unknown timestamp only displays Offline',()=>{
  const h=fixture(),now=new Date(2026,11,29,11,0);
  assert.match(h.ctx.formatLastSeen(new Date(2026,11,29,10,15).toISOString(),now),/^Last seen today at /);
  assert.match(h.ctx.formatLastSeen(new Date(2026,11,28,11,0).toISOString(),now),/^Last seen yesterday at /);
  h.state.peerPresence={username:'Peer',online:false,lastSeen:null,receivedAt:Date.now()};
  assert.equal(h.ctx.presenceLabel('Peer'),'Offline');
  h.state.peerPresence.lastSeen=new Date(Date.now()-120000).toISOString();
  assert.match(h.ctx.presenceLabel('Peer'),/^Offline · Last seen /);
  h.state.peerPresence.receivedAt=Date.now()-30000;
  assert.equal(h.ctx.presenceLabel('Peer'),'Offline');
});
test('online and in-chat indicators take precedence, background tab sends no heartbeat',async()=>{
  const h=fixture();
  h.state.peerPresence={username:'Peer',online:true,lastSeen:new Date().toISOString(),receivedAt:Date.now()};
  h.ctx.updateHeaderStatus();assert.equal(h.by('headerStatus').textContent,'Online');
  h.state.inChat=true;h.ctx.updateHeaderStatus();assert.equal(h.by('headerStatus').textContent,'In this chat');
  h.document.hidden=true;await h.ctx.pollPresence();assert.equal(h.calls.length,0);
});
test('timestamp refreshes even if online set is unchanged; changing peers discards stale response',async()=>{
  let resolve;
  const h=fixture(()=>new Promise(r=>resolve=r));
  const first=h.ctx.pollPresence();
  h.state.activeChat='Other';
  resolve({ok:true,json:async()=>({onlineUsers:[],peer:{username:'Peer',online:false,lastSeen:new Date().toISOString()}})});
  await first;
  assert.equal(h.state.peerPresence,null);
  const next=h.ctx.pollPresence();
  resolve({ok:true,json:async()=>({onlineUsers:[],peer:{username:'Other',online:false,lastSeen:new Date(Date.now()-120000).toISOString()}})});
  await next;
  assert.match(h.by('headerStatus').textContent,/^Offline · Last seen /);
  const hidden=h.ctx.pollPresence();
  resolve({ok:true,json:async()=>({onlineUsers:[],peer:{username:'Other',online:false,lastSeen:null}})});
  await hidden;
  assert.equal(h.by('headerStatus').textContent,'Offline');
});
test('privacy choice is loaded from backend and saved only on submit',async()=>{
  const h=fixture(async(path,opts)=>({ok:true,json:async()=>({showLastSeen:opts?.method==='PUT'?false:true})}));
  await h.by('privacySettings').onclick();
  assert.equal(h.by('showLastSeen').value,'true');
  h.by('showLastSeen').value='false';
  assert.equal(h.calls.length,1);
  await h.by('privacyForm').onsubmit({preventDefault(){}});
  assert.deepEqual(JSON.parse(h.calls[1][1].body),{showLastSeen:false});
  assert.equal(h.by('privacyDialog').open,false);
  assert.equal(h.toasts[0],'Last seen hidden');
});

function socketFixture(api){
  const h=fixture(api);
  Object.assign(h.ctx,{setTimeout:()=>1,clearTimeout(){},CSS:{escape:user=>user}});
  h.ctx.chatListEl.querySelector=()=>null;
  vm.runInContext(source.slice(source.indexOf('let peekExpiry;'),source.indexOf('function changeView(')),h.ctx);
  return h;
}
test('push repaints the open chat without a poll and stale snapshots cannot override it',async()=>{
  let finish;
  const h=socketFixture(()=>new Promise(resolve=>{finish=resolve}));
  const pending=h.ctx.pollPresence();
  h.ctx.livePresence({sender:'Peer',online:true,active:false});
  assert.equal(h.by('headerStatus').textContent,'Online');
  h.ctx.livePresence({sender:'Peer',online:true,active:true});
  assert.equal(h.by('headerStatus').textContent,'In this chat');
  finish({ok:true,json:async()=>({onlineUsers:[],peer:{username:'Peer',online:false,lastSeen:null}})});
  await pending;
  assert.equal(h.by('headerStatus').textContent,'In this chat');
  h.ctx.livePresence({sender:'Peer',online:true,active:false});
  assert.equal(h.by('headerStatus').textContent,'Online');
  assert.equal(h.calls.length,1);
  h.ctx.livePresence({sender:'Peer',online:false,active:false,lastSeen:new Date().toISOString()});
  assert.equal(h.by('headerStatus').textContent,'Offline');
  assert.equal(h.state.peerPresence.lastSeen,null);
  assert.equal(h.calls.length,2);
  finish({ok:true,json:async()=>({onlineUsers:[],peer:{username:'Peer',online:false,lastSeen:null}})});
});
test('another chat and hidden tabs cannot claim mutual viewing',()=>{
  const h=socketFixture();
  h.ctx.livePresence({sender:'Other',online:true,active:true});
  assert.equal(h.state.inChat,false);
  h.document.hidden=true;
  h.ctx.livePresence({sender:'Peer',online:true,active:true});
  assert.equal(h.state.inChat,false);
  assert.equal(h.state.peerPresence,null);
});
