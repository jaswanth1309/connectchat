const {test}=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs');
const {webcrypto}=require('node:crypto');
const js=fs.readFileSync('public/chat.js','utf8');
function fixture(){
 const disk=new Map(),messages=[{id:1,content:'private text',timestamp:new Date(0).toISOString()}];
 const state={me:'Alice',activeChat:'Bravo',messages:{Bravo:messages}};
 const ctx=vm.createContext({state,crypto:webcrypto,TextEncoder,TextDecoder,btoa,atob,removedIds:new Set(),
   sessionStorage:{setItem:(k,v)=>disk.set(k,v),getItem:k=>disk.get(k),removeItem:k=>disk.delete(k)}});
 vm.runInContext(js.slice(js.indexOf('const threadWindows='),js.indexOf('async function syncThread(user)')),ctx);
 vm.runInContext("threadWindows.set('Bravo',{cursor:42,more:true})",ctx);
 return {disk,ctx,state};
}
test('only the active tab session and matching account can reopen an encrypted tail',async()=>{
 const {ctx,disk,state}=fixture();ctx.unlockTab('ac'.repeat(32));await ctx.saveTab('Bravo');
 const raw=disk.get('cc-thread-v1');assert.ok(raw);assert.doesNotMatch(raw,/private text/);
 assert.equal((await ctx.restoreTab('Bravo')).cursor,42);
 assert.equal(await ctx.restoreTab('Charlie'),null);
 state.me='Other';assert.equal(await ctx.restoreTab('Bravo'),null);
 state.me='Alice';ctx.unlockTab('bc'.repeat(32));assert.equal(await ctx.restoreTab('Bravo'),null);
 ctx.clearTabCache();assert.equal(disk.size,0);
});
test('cached history is validated through the cursor before reuse and holds at most 60 messages',async()=>{
 const {ctx,state}=fixture();
 state.messages.Bravo=Array.from({length:75},(_,id)=>({id,content:'line '+id}));
 ctx.unlockTab('ab'.repeat(32));await ctx.saveTab('Bravo');
 const cached=await ctx.restoreTab('Bravo');
 assert.equal(cached.messages.length,60);assert.equal(cached.messages[0].id,15);assert.equal(cached.more,true);
 const result=ctx.mergeDelta(cached.messages,[{id:66,content:'edit'},{id:75,content:'new text'}],true);
 assert.equal(result.length,61);assert.equal(result.find(x=>x.id===66).content,'edit');
});
