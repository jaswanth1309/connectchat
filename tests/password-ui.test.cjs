const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const vm=require('node:vm');
const source=fs.readFileSync('public/chat.js','utf8');
const start=source.indexOf('/* Security settings:');
const end=source.indexOf('/* ---------------- API layer',start);
assert.ok(start>=0&&end>start);
function fixture(response={ok:true}){
  const elements={}, calls=[], toasts=[];
  function by(id){return elements[id]??={
    value:'',hidden:false,disabled:false,open:false,textContent:'',
    addEventListener(event,fn){this[event+'Handler']=fn},
    focus(){},showModal(){this.open=true},
    close(){this.open=false;this.closeHandler?.()},
  }}
  const state={me:'owner',guest:false};
  vm.runInContext(source.slice(start,end),vm.createContext({state,by,toast:m=>toasts.push(m),api:async(path,opts)=>{calls.push([path,opts]);return response}}));
  function fill(){
    by('securitySettings').onclick();
    by('currentPassword').value='OldPass1!';
    by('newPassword').value='NewPass2!';
    by('confirmPassword').value='NewPass2!';
  }
  return {by,state,calls,toasts,fill,submit:()=>by('passwordChangeForm').onsubmit({preventDefault(){}})};
}
test('password change sends only current and new passwords, clears fields and closes on success',async()=>{
  const f=fixture();f.fill();await f.submit();
  assert.equal(f.calls.length,1);
  assert.equal(f.calls[0][0],'/users/me/password');
  assert.deepEqual(JSON.parse(f.calls[0][1].body),{currentPassword:'OldPass1!',newPassword:'NewPass2!'});
  assert.equal(f.by('securityDialog').open,false);
  assert.equal(f.by('newPassword').value,'');
  assert.equal(f.by('currentPassword').value,'');
  assert.equal(f.toasts[0],'Password changed successfully');
});
test('mismatch, identical and weak passwords are not sent',async()=>{
  const f=fixture();f.fill();f.by('confirmPassword').value='Mismatch';await f.submit();
  assert.equal(f.calls.length,0);
  f.by('newPassword').value=f.by('confirmPassword').value='OldPass1!';await f.submit();
  assert.equal(f.calls.length,0);
  f.by('newPassword').value=f.by('confirmPassword').value='weak';await f.submit();
  assert.equal(f.calls.length,0);
});
test('guest cannot send change and cancelling clears sensitive inputs',async()=>{
  const f=fixture();f.fill();f.by('cancelPasswordChange').onclick();
  assert.equal(f.by('currentPassword').value,'');
  f.state.guest=true;f.fill();await f.submit();
  assert.equal(f.by('passwordChangeForm').hidden,true);
  assert.equal(f.calls.length,0);
});
test('incorrect current password shows safe error without claiming success',async()=>{
  const f=fixture({ok:false,status:400,json:async()=>({message:'Current password is incorrect'})});
  f.fill();await f.submit();
  assert.equal(f.by('passwordChangeError').textContent,'Current password is incorrect');
  assert.equal(f.by('securityDialog').open,true);
  assert.equal(f.toasts.length,0);
});
