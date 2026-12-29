/* Defaults are ON unless explicitly declined. Browser permission remains authoritative. */
(function(root){
  function bellPreference(storage,key){
    try{return storage.getItem(key)!=='no'}catch{return true}
  }
  function rememberBellPreference(storage,key,enabled){
    try{storage.setItem(key,enabled?'yes':'no')}catch{}
  }
  function backgroundDecision({desired,registered,selectedElsewhere,permission,explicitlyEnabled=false}){
    if(registered)return 'on';
    if(!desired)return 'off';
    if(permission==='denied')return 'blocked';
    if(permission==='granted'&&!selectedElsewhere&&explicitlyEnabled)return 'auto';
    return 'offer';
  }
  const helpers={bellPreference,rememberBellPreference,backgroundDecision};
  if(typeof module==='object'&&module.exports)module.exports=helpers;
  else Object.assign(root,helpers);
})(globalThis);
