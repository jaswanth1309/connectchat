const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('public/chat.js','utf8');
const start=source.indexOf('/* Display names are labels only;');
const end=source.indexOf('/* Security settings:',start);
assert.ok(start>=0&&end>start);

function fixture(){
  const elements={};
  function by(id){return elements[id]??={
    hidden:false,disabled:false,value:'',textContent:'',title:'',
    showModal(){this.open=true},close(){this.open=false},focus(){},select(){},
  }}
  const state={me:'jashu',displayName:null,names:Object.create(null),activeChat:'friend'};
  const calls=[];
  const context=vm.createContext({state,by,renderAvatar:(el,name)=>{el.avatar=name},toast:()=>{},
    api:async(path,opts)=>{calls.push([path,opts]);return {ok:true,json:async()=>({username:'jashu',displayName:'Jaswanth'})}}});
  vm.runInContext(source.slice(start,end),context);
  return {context,state,by,calls};
}

test('profile edit updates visible name without changing username or chat identity',async()=>{
  const f=fixture();
  f.context.renderMyName();
  assert.equal(f.by('meName').textContent,'jashu');
  f.by('editProfileName').onclick();
  f.by('profileNameInput').value='Jaswanth';
  await f.by('profileNameForm').onsubmit({preventDefault(){}});
  assert.equal(f.calls[0][0],'/users/me');
  assert.equal(f.calls[0][1].method,'PUT');
  assert.deepEqual(JSON.parse(f.calls[0][1].body),{displayName:'Jaswanth'});
  assert.equal(f.state.me,'jashu');
  assert.equal(f.state.activeChat,'friend');
  assert.equal(f.by('meName').textContent,'Jaswanth');
  assert.equal(f.by('meUsername').textContent,'@jashu');
  assert.equal(f.by('meUsername').hidden,false);
});
test('peer display name is a label and the username remains the active chat key',()=>{
  const f=fixture();
  f.context.rememberConversationNames([{otherUser:'friend',otherDisplayName:'Friend Name'}]);
  assert.equal(f.context.displayNameFor('friend'),'Friend Name');
  assert.equal(f.state.activeChat,'friend');
  assert.equal(f.by('headerName').textContent,'Friend Name');
  assert.equal(f.by('headerName').title,'@friend');
});
