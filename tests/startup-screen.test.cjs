const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const read=f=>fs.readFileSync(path.join(__dirname,'../public',f),'utf8');
const source=read('chat.js');
const bootCode=source.slice(source.indexOf('async function boot(){'),source.indexOf('/* ---------------- ENTER APP'));
function fixture({path='/chat',remembered=true,session=null,response}={}){
  const elements={startupScreen:{hidden:true},startupStatus:{textContent:''},home:{hidden:true},authScreen:{hidden:true}};
  let entered=0,requests=0,retry,cleared=0,mode;
  const sandbox={by:id=>elements[id],location:{pathname:path},state:{},sessionKey:'session',rememberedKey:'remembered',
    document:{body:{className:''}},sessionStorage:{getItem:()=>session&&JSON.stringify(session),removeItem:()=>session=null},
    localStorage:{getItem:()=>remembered?'hint':null,removeItem:()=>remembered=false},
    clearTabCache:()=>cleared++,unlockTab:()=>{},enterApp:()=>{entered++;elements.startupScreen.hidden=true},
    setAuthMode:v=>mode=v,device:()=>{requests++;return typeof response==='function'?response():response},
    setTimeout:(fn,ms)=>{assert.equal(ms,4500);retry=fn}
  };
  vm.createContext(sandbox);vm.runInContext(bootCode,sandbox);
  return {elements,sandbox,boot:()=>sandbox.boot(),get entered(){return entered},get retry(){return retry},get requests(){return requests},get cleared(){return cleared},get mode(){return mode}};
}
test('startup overlay opens only while restoring an active session, and successful restore immediately enters app',async()=>{
  let finish;
  const f=fixture({response:()=>new Promise(r=>finish=r)});
  const restoring=f.boot();
  assert.equal(f.elements.startupScreen.hidden,false);
  assert.equal(f.elements.startupStatus.textContent,'Opening your chats…');
  finish({ok:true,json:async()=>({me:'Alice',accessToken:'test-token'})});
  await restoring;
  assert.equal(f.entered,1);
  assert.equal(f.elements.startupScreen.hidden,true);
  assert.match(source,/function enterApp\(\)\{\s*by\('startupScreen'\)\.hidden=true/);
});
test('network retry keeps the same splash, then expired session opens sign-in',async()=>{
  let n=0;const f=fixture({response:()=>++n===1?Promise.reject(Error('network')):{ok:false,status:401}});
  await f.boot();
  assert.equal(f.elements.startupScreen.hidden,false);
  assert.equal(f.elements.startupStatus.textContent,'Connection interrupted. Retrying…');
  await f.retry();
  assert.equal(f.requests,2);
  assert.equal(f.elements.startupScreen.hidden,true);
  assert.equal(f.elements.authScreen.hidden,false);
  assert.equal(f.mode,'login');assert.equal(f.cleared,1);
});
test('signed-out public home and register page do not show or wait on splash',async()=>{
  const landing=fixture({path:'/',remembered:false});await landing.boot();
  assert.equal(landing.elements.home.hidden,false);assert.equal(landing.elements.startupScreen.hidden,true);assert.equal(landing.requests,0);
  const signup=fixture({path:'/register',remembered:false});await signup.boot();
  assert.equal(signup.elements.authScreen.hidden,false);assert.equal(signup.elements.startupScreen.hidden,true);assert.equal(signup.mode,'register');
});
test('guest session restore bypasses the splash and does not call registered restore',async()=>{
  const f=fixture({session:{guest:true,me:'Guest_0123456789',accessToken:'access',refreshToken:'refresh'}});
  await f.boot();assert.equal(f.entered,1);assert.equal(f.requests,0);assert.equal(f.elements.startupScreen.hidden,true);
});
test('splash markup is hidden by default and keeps accessible status and reduced-motion styling',()=>{
  assert.match(read('index.html'),/id="startupScreen" hidden/);assert.match(read('index.html'),/id="startupStatus" role="status"/);
  assert.match(read('conversation.css'),/prefers-reduced-motion:reduce\)\{\.startup-progress span\{animation:none/);
});
