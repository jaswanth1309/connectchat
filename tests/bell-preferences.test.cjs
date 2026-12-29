const {test}=require('node:test');
const assert=require('node:assert/strict');
const {bellPreference,rememberBellPreference,backgroundDecision}=require('../public/bell-preferences.js');
function storage(){const map=new Map();return {getItem:k=>map.get(k)??null,setItem:(k,v)=>map.set(k,v)}}

test('new users default to bells on but explicit per-account off is preserved',()=>{
  const s=storage();assert.equal(bellPreference(s,'a'),true);
  rememberBellPreference(s,'a',false);assert.equal(bellPreference(s,'a'),false);
  assert.equal(bellPreference(s,'b'),true);
  rememberBellPreference(s,'a',true);assert.equal(bellPreference(s,'a'),true);
});
test('background permission is never assumed or silently transferred to another device',()=>{
  const base={desired:true,registered:false,selectedElsewhere:false,permission:'default'};
  assert.equal(backgroundDecision(base),'offer');
  assert.equal(backgroundDecision({...base,permission:'denied'}),'blocked');
  assert.equal(backgroundDecision({...base,permission:'granted'}),'offer');
  assert.equal(backgroundDecision({...base,permission:'granted',explicitlyEnabled:true}),'auto');
  assert.equal(backgroundDecision({...base,permission:'granted',explicitlyEnabled:true,selectedElsewhere:true}),'offer');
  assert.equal(backgroundDecision({...base,desired:false,permission:'granted'}),'off');
  assert.equal(backgroundDecision({...base,registered:true,permission:'granted'}),'on');
});
