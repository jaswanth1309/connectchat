const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const js=fs.readFileSync('public/chat.js','utf8');
const html=fs.readFileSync('public/index.html','utf8');
const start=js.indexOf('/* ---------------- SEND MESSAGE ---------------- */');
const end=js.indexOf('const mediaPattern=',start);
assert.ok(start>=0&&end>start);
test('textarea Enter is native newline and explicit Send remains wired',()=>{
  let sent=0;
  const listeners={};
  const input={value:'First line',addEventListener:(event,fn)=>{listeners[event]=fn}};
  const send={};
  const elements={msgInput:input,sendBtn:send};
  const by=id=>elements[id]??={};
  vm.runInNewContext(js.slice(start,end),{document:{getElementById:by,addEventListener(){}},by,
    sendCurrentMessage:()=>sent++});
  assert.equal(listeners.keydown,undefined,'Composer must not intercept Enter to send');
  assert.equal(typeof listeners.input,'function','Composer still resizes on typing');
  assert.equal(sent,0);
  send.onclick();
  assert.equal(sent,1);
});
test('mobile newline keyboard hint and non-submit Send button',()=>{
  assert.match(html,/<textarea[^>]*id="msgInput"[^>]*enterkeyhint="enter"/);
  assert.match(html,/<button[^>]*type="button"[^>]*id="sendBtn"/);
  assert.match(fs.readFileSync('public/conversation.css','utf8'),/\.bubble \.text\{[^}]*white-space:pre-wrap/);
});
