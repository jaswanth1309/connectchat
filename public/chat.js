
(function(){
"use strict";
const API_BASE = ['localhost','127.0.0.1'].includes(location.hostname)?'http://127.0.0.1:8080':'https://connectchat-production.up.railway.app';
const by=id=>document.getElementById(id);
let refreshing,clockOffset=0;
function tryRefresh(){
  if(!refreshing)refreshing=refreshSession().finally(()=>refreshing=null);
  return refreshing;
}
/* ---------------- state ---------------- */
const state = {
  accessToken:null, refreshToken:null, me:null, displayName:null, names:Object.create(null),
  conversations:[], activeChat:null, messages:Object.create(null), // messages[username] = array
  onlineUsers:new Set(), peerPresence:null, stomp:null, wsConnected:false,
  authMode:'login', guest:false, inChat:false, reply:null
};

/* ---------------- helpers ---------------- */
function renderAvatar(el,name){
  const raw=(name||'').trim()||'Connect';
  const letter=raw.match(/[\p{L}\p{N}]/u)?.[0]||'C';
  const dot=el.querySelector('.online-dot');
  el.textContent=letter.toUpperCase();
  if(dot)el.append(dot);
  let tint=0;
  for(const c of raw)tint=(tint*31+c.codePointAt(0))>>>0;
  el.dataset.tint=String(tint%4);
  el.setAttribute('aria-hidden','true');
}
function toast(msg, type){
  const t = document.createElement('div');
  t.className = 'toast' + (type ? ' '+type : '');
  t.textContent = msg;
  document.getElementById('toasts').appendChild(t);
  setTimeout(()=>{ t.style.opacity='0'; t.style.transition='opacity .3s'; setTimeout(()=>t.remove(),300); }, 3500);
}
const clockFormat=new Intl.DateTimeFormat('en-US', {hour:'numeric',minute:'2-digit',hour12:true});
const dateFormat=new Intl.DateTimeFormat('en-GB', {day:'numeric',month:'short',year:'numeric'});
function fmtTime(iso){
  try{ return clockFormat.format(new Date(iso)); }catch(e){ return ''; }
}
function fmtDay(iso,today=new Date()){
  const d = new Date(iso);
  if(!Number.isFinite(d.getTime()))return '';
  const isToday = d.toDateString() === today.toDateString();
  const yest = new Date(today); yest.setDate(yest.getDate()-1);
  if(isToday) return 'Today';
  if(d.toDateString() === yest.toDateString()) return 'Yesterday';
  return dateFormat.format(d);
}

/* Display names are labels only; immutable usernames remain identity keys. */
function displayNameFor(username){
  return (username===state.me?state.displayName:state.names[username]) || username || '';
}
function rememberDisplayName(username, label){
  if(typeof username==='string'&&typeof label==='string'&&label.trim())state.names[username]=label;
}
function rememberConversationNames(conversations){
  for(const c of conversations)rememberDisplayName(c.otherUser,c.otherDisplayName);
  if(state.activeChat){
    const name=displayNameFor(state.activeChat);
    by('headerName').textContent=name;
    by('headerName').title='@'+state.activeChat;
    renderAvatar(by('headerAvatar'),name);
  }
}
function renderMyName(){
  const name=displayNameFor(state.me);
  by('meName').textContent=name;
  renderAvatar(by('meAvatar'),name);
  by('meUsername').textContent='@'+state.me;
  by('meUsername').hidden=name===state.me;
}
async function loadProfile(){
  const user=state.me;
  try{
    const response=await api('/users/me');
    if(!response.ok)throw Error();
    const profile=await response.json();
    if(state.me!==user||profile.username!==user)return;
    state.displayName=profile.displayName||user;
    renderMyName();
  }catch{} // The login username remains a safe fallback.
}
by('editProfileName').onclick=()=>{
  if(!state.me)return;
  by('profileNameInput').value=displayNameFor(state.me);
  by('profileNameError').hidden=true;
  by('profileNameDialog').showModal();
  by('profileNameInput').focus();
  by('profileNameInput').select();
};
by('cancelProfileName').onclick=()=>by('profileNameDialog').close();
by('profileNameForm').onsubmit=async e=>{
  e.preventDefault();
  const user=state.me, name=by('profileNameInput').value.trim();
  const error=by('profileNameError'), save=by('saveProfileName');
  error.hidden=true;save.disabled=true;
  try{
    const response=await api('/users/me',{method:'PUT',body:JSON.stringify({displayName:name})});
    if(!response.ok)throw Error('Choose a valid display name and try again.');
    const profile=await response.json();
    if(state.me!==user||profile.username!==user)throw Error('Session changed. Try again.');
    state.displayName=profile.displayName||user;
    renderMyName();by('profileNameDialog').close();toast('Display name updated');
  }catch(e){error.textContent=e.message||'Could not save your display name.';error.hidden=false}
  finally{save.disabled=false}
};

/* Security settings: credentials stay in the form and HTTPS request only. */
function clearPasswordForm(){
  for(const id of ['currentPassword','newPassword','confirmPassword'])by(id).value='';
  by('passwordChangeError').textContent='';
  by('passwordChangeError').hidden=true;
}
by('securitySettings').onclick=()=>{
  if(!state.me)return;
  clearPasswordForm();
  by('guestPasswordNotice').hidden=!state.guest;
  by('guestSecurityActions').hidden=!state.guest;
  by('passwordChangeForm').hidden=!!state.guest;
  by('securityDialog').showModal();
  if(!state.guest)by('currentPassword').focus();
};
by('cancelPasswordChange').onclick=by('closeGuestSecurity').onclick=()=>by('securityDialog').close();
by('securityDialog').addEventListener('close',clearPasswordForm);
by('passwordChangeForm').onsubmit=async e=>{
  e.preventDefault();
  const current=by('currentPassword').value, next=by('newPassword').value;
  const error=by('passwordChangeError'), save=by('savePasswordChange');
  if(!state.me||state.guest||save.disabled)return;
  error.hidden=true;
  const showError=message=>{error.textContent=message;error.hidden=false};
  if(next!==by('confirmPassword').value){showError('New passwords do not match.');return}
  if(!/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]{8,72}$/.test(next)){
    showError('Use 8–72 characters with uppercase, lowercase, number and one of @$!%*?&.');return
  }
  if(current===next){showError('Choose a different new password.');return}
  const user=state.me;
  save.disabled=true;
  try{
    const response=await api('/users/me/password',{method:'PUT',body:JSON.stringify({currentPassword:current,newPassword:next})});
    if(!response.ok){
      let result={};try{result=await response.json()}catch{}
      throw Error(response.status===400||response.status===403
        ?result.message||result.currentPassword||result.newPassword||'Password change rejected.'
        :'Could not change your password. Try again.');
    }
    if(state.me===user){
      clearPasswordForm();
      if(by('securityDialog').open)by('securityDialog').close();
      toast('Password changed successfully');
    }
  }catch(e){
    if(by('securityDialog').open&&state.me===user)showError(e.message||'Could not change your password.');
  }finally{save.disabled=false}
};

/* Last seen privacy is stored server-side per account, not in local storage. */
let privacyRequest=0;
by('privacySettings').onclick=async()=>{
  if(!state.me)return;
  const user=state.me, generation=++privacyRequest, select=by('showLastSeen'), save=by('savePrivacy');
  const error=by('privacyError');
  error.hidden=true;select.disabled=save.disabled=true;
  by('privacyDialog').showModal();
  try{
    const response=await api('/users/me/privacy',{cache:'no-store'});
    if(!response.ok)throw Error();
    const data=await response.json();
    if(generation!==privacyRequest||user!==state.me||!by('privacyDialog').open)return;
    if(typeof data.showLastSeen!=='boolean')throw Error();
    select.value=String(data.showLastSeen);
    select.disabled=save.disabled=false;
  }catch{
    if(generation===privacyRequest&&by('privacyDialog').open){error.textContent='Could not load privacy settings. Try reopening.';error.hidden=false}
  }
};
by('cancelPrivacy').onclick=()=>by('privacyDialog').close();
by('privacyDialog').addEventListener('close',()=>privacyRequest++);
by('privacyForm').onsubmit=async e=>{
  e.preventDefault();
  const user=state.me, generation=privacyRequest, select=by('showLastSeen'), save=by('savePrivacy'), error=by('privacyError');
  if(!user||save.disabled)return;
  const show=select.value==='true';
  save.disabled=select.disabled=true;error.hidden=true;
  try{
    const response=await api('/users/me/privacy',{method:'PUT',body:JSON.stringify({showLastSeen:show})});
    if(!response.ok)throw Error();
    const data=await response.json();
    if(user!==state.me||generation!==privacyRequest)return;
    if(data.showLastSeen!==show)throw Error();
    by('privacyDialog').close();toast(show?'Last seen visible':'Last seen hidden');
  }catch{
    if(user===state.me&&generation===privacyRequest){error.textContent='Could not save privacy settings. Try again.';error.hidden=false}
  }finally{
    if(user===state.me&&generation===privacyRequest)save.disabled=select.disabled=false;
  }
};

/* ---------------- API layer ---------------- */
async function api(path, opts={}, retry=true){
  const headers = Object.assign({'Content-Type':'application/json'}, opts.headers||{});
  if(opts.body instanceof FormData)delete headers['Content-Type'];
  if(state.accessToken) headers['Authorization'] = 'Bearer ' + state.accessToken;
  const sentToken=state.accessToken;
  let res;
  try{
    res = await fetch(API_BASE+path, Object.assign({}, opts, {headers}));
  }catch(e){
    throw new Error('Could not reach the backend at '+API_BASE+'. Check that it is running and reachable from your browser.');
  }
  const serverDate=Date.parse(res.headers.get('Date'));
  if(Number.isFinite(serverDate))clockOffset=serverDate+500-Date.now();
  if(res.status===401 && retry && state.me){
    if(sentToken!==state.accessToken || await tryRefresh())return api(path,opts,false);
    throw Error('Trying to reconnect…');
  }
  return res;
}

/* Registered sessions use a first-party HttpOnly cookie. Keep guest demos tab-local. */
const one=s=>document.querySelector(s);
const all=s=>document.querySelectorAll(s);
const sessionKey='cc-session-v1';
const rememberedKey='cc-device-active';
const sessionBase=(['localhost','127.0.0.1'].includes(location.hostname)?API_BASE:'')+'/auth/session/';
async function device(action,body={}){
  return fetch(sessionBase+action,{method:'POST',credentials:'include',cache:'no-store',
    headers:{'Content-Type':'application/json','X-ConnectChat':'web'},
    body:JSON.stringify(body),signal:AbortSignal.timeout(15000)});
}
function saveSession(){
  if(state.guest){
    sessionStorage.setItem(sessionKey,JSON.stringify({me:state.me,accessToken:state.accessToken,refreshToken:state.refreshToken,guest:true}));
  }else{
    sessionStorage.removeItem(sessionKey);
    // Only a launch hint. Authentication is always checked on the server.
    if(!localStorage.getItem(rememberedKey))localStorage.setItem(rememberedKey,randomHex(8));
  }
}
function leaveAccount(){
  tabKey=null;clearTabCache();threadWindows.clear();state.messages=Object.create(null);
  setBells(false);
  if(!state.guest)localStorage.removeItem(rememberedKey);
  state.me=null;state.accessToken=null;state.refreshToken=null;
  sessionStorage.removeItem(sessionKey);
  socket?.close();
  location.replace('/auth');
}
window.addEventListener('storage',e=>{
  if(e.key===rememberedKey && state.me && !state.guest && e.newValue!==e.oldValue){clearTabCache();location.reload()}
});
let refreshRetry;
async function refreshSession(){
  try{
    const res=state.guest?await fetch(API_BASE+'/auth/refresh',{
      method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({refreshToken:state.refreshToken})
    }):await device('restore');
    if(res.status===401){leaveAccount();return false}
    if(!res.ok)throw Error();
    const data=await res.json();
    if(!state.me||!data.accessToken)return false;
    if(data.me&&data.me!==state.me){location.reload();return false}
    const previousToken=state.accessToken;
    unlockTab(data.cacheKey);state.accessToken=data.accessToken;
    // A new credential needs a new authenticated socket, not the old session.
    if(previousToken!==state.accessToken && (socket?.readyState===WebSocket.OPEN || socket?.readyState===WebSocket.CONNECTING))socket.close(1000,'Session refreshed');
    if(state.guest)state.refreshToken=data.refreshToken;
    saveSession();
    clearTimeout(refreshRetry);
    return true;
  }catch{
    clearTimeout(refreshRetry);
    refreshRetry=setTimeout(async()=>{if(state.me&&await tryRefresh()){connectWS();syncChats()}},5000);
    return false;
  }
}
function toggleTheme(write=true) {
  if(write) localStorage.setItem('cc-theme',document.documentElement.classList.contains('light')?'dark':'light');
  const light=localStorage.getItem('cc-theme')==='light';
  document.documentElement.classList.toggle('light',light);
  by('themeValue').textContent=light?'Light':'Dark';
  one('meta[name="theme-color"]').content=light?'#f5f8ff':'#020512';
  all('.mode').forEach(b=>b.textContent=light?'☀':'☾');
}
toggleTheme(false);
all('.mode').forEach(b=>b.onclick=()=>toggleTheme());
by('siteaddress').textContent=location.host;
const samples=[
  [['Hey! Are you free to look at the new design?',false],['Just opened it. The new layout looks great!',true],['Thanks! Try sending a message here.',false]],
  [['Welcome to ConnectChat 👋',false],['Is this the interactive preview?',true],['Yes! Sign in for live conversations.',false]]
];
let demoIndex=0;
function preview(index){
  demoIndex=index;
  const buttons=all('.contactp');
  buttons.forEach((button,i)=>button.classList.toggle('selected',i===index));
  by('demoWho').textContent=buttons[index].querySelector('b').textContent;
  by('demoPic').textContent=buttons[index].querySelector('.ppic').textContent;
  const box=one('.chatbubs');
  box.replaceChildren();
  for(const [content,mine] of samples[index]){
    const bubble=document.createElement('p');
    bubble.textContent=content;if(mine)bubble.className='mymsg';
    box.append(bubble);
  }
  box.scrollTop=box.scrollHeight;
}
all('.contactp').forEach((button,index)=>button.onclick=()=>preview(index));
by('previewSearch').oninput=e=>all('.contactp').forEach(btn=>btn.hidden=!btn.textContent.toLowerCase().includes(e.target.value.trim().toLowerCase()));
one('.liveform').onsubmit=e=>{
  e.preventDefault();
  const input=one('.liveform input');
  if(!input.value.trim())return;
  samples[demoIndex].push([input.value.trim(),true]);
  input.value='';preview(demoIndex);
};
preview(0);
function setAuthMode(mode){
  const signup=mode==='register';
  state.authMode=mode;
  by('loginTab').classList.toggle('on',!signup);
  by('registerTab').classList.toggle('on',signup);
  by('authSubmit').textContent=signup?'Create account':'Sign in to ConnectChat';
  by('registerHint').hidden=!signup;
  by('authPassword').autocomplete=signup?'new-password':'current-password';
  by('authError').style.display='none';
  history.replaceState(null,'',signup?'/register':'/auth');
}
by('loginTab').onclick=()=>setAuthMode('login');
by('registerTab').onclick=()=>setAuthMode('register');
by('eye').onclick=()=>{
  const el=by('authPassword');el.type=el.type==='password'?'text':'password';
  by('eye').setAttribute('aria-label',el.type==='password'?'Show password':'Hide password');
};
function randomHex(length){return Array.from(crypto.getRandomValues(new Uint8Array(length)),x=>x.toString(16).padStart(2,'0')).join('')}
async function authenticate(guest=false){
  if(by('authSubmit').disabled)return;
  const username=guest?'Guest_'+randomHex(5):by('authUsername').value.trim();
  const password=guest?'Aa3!'+randomHex(18):by('authPassword').value;
  const signup=guest||state.authMode==='register';
  const opts={method:'POST',body:JSON.stringify({username,password})};
  const btn=guest?by('guest'):by('authSubmit'), label=btn.innerHTML;
  by('authError').style.display='none';
  by('guest').disabled=by('authSubmit').disabled=true;
  btn.textContent='Connecting…';
  try{
    if(signup){
      if(!/^[A-Za-z0-9_]{4,20}$/.test(username))throw Error('Use 4–20 letters, numbers or underscores.');
      if(!/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)(?=.*[@$!%*?&])[A-Za-z\d@$!%*?&]{8,72}$/.test(password))throw Error('Use 8–72 characters with uppercase, lowercase, a number and a symbol from @$!%*?&.');
      const reg=await api('/auth/register',opts,false);
      if(!reg.ok)throw Error(reg.status===409?'That username is already taken.':'Unable to create an account. Please try again.');
    }
    const res=guest?await api('/auth/login',opts,false):await device('login',{username,password});
    if(!res.ok)throw Error('Could not sign in. Check your username and password.');
    const data=await res.json();
    if(!data.accessToken || (guest&&!data.refreshToken))throw Error('No session returned. Please retry.');
    clearTabCache();unlockTab(data.cacheKey);state.guest=guest;state.me=username;state.accessToken=data.accessToken;state.refreshToken=data.refreshToken||null;
    if(!guest)localStorage.setItem(rememberedKey,randomHex(8));
    by('authPassword').value='';
    enterApp();
  }catch(error){by('authError').textContent=error.message;by('authError').style.display='block'}
  finally{btn.innerHTML=label;by('guest').disabled=by('authSubmit').disabled=false}
}
by('authForm').onsubmit=e=>{e.preventDefault();authenticate()};
by('guest').onclick=()=>authenticate(true);
async function boot(){
  const path=location.pathname;
  let old;
  try{old=JSON.parse(sessionStorage.getItem(sessionKey))}catch{}
  if(old?.refreshToken && (old.guest || /^Guest_[0-9a-f]{10}$/.test(old.me))){
    state.guest=true;state.me=old.me;state.accessToken=old.accessToken;state.refreshToken=old.refreshToken;
    enterApp();return;
  }
  if(old?.refreshToken || localStorage.getItem(rememberedKey) || path==='/chat'){
    const splash=by('startupScreen'), status=by('startupStatus');
    splash.hidden=false;status.textContent='Opening your chats…';
    try{
      let res=old?.refreshToken&&!localStorage.getItem(rememberedKey)
        ?await device('upgrade',{refreshToken:old.refreshToken}):await device('restore');
      if(res.ok){
        const data=await res.json();
        if(!data.me||!data.accessToken)throw Error();
        unlockTab(data.cacheKey);state.me=data.me;state.accessToken=data.accessToken;enterApp();return;
      }
      if(res.status!==401)throw Error();
      sessionStorage.removeItem(sessionKey);localStorage.removeItem(rememberedKey);
      clearTabCache();splash.hidden=true;
    }catch{
      status.textContent='Connection interrupted. Retrying…';
      setTimeout(boot,4500);return;
    }
  }
  if(!['/auth','/register','/chat'].includes(path)){
    document.body.className='landing';by('home').hidden=false;
    if(location.hash)by(location.hash.slice(1))?.scrollIntoView();
    return;
  }
  document.body.className='account';by('authScreen').hidden=false;setAuthMode(path==='/register'?'register':'login');
}

/* ---------------- ENTER APP ---------------- */
function enterApp(){
  by('startupScreen').hidden=true;
  saveSession();document.body.className='';
  by('home').hidden=true;by('authScreen').hidden=true;
  document.getElementById('authScreen').style.display='none';
  const app = document.getElementById('app');
  app.classList.add('shown');
  renderMyName();
  connectWS();
  loadProfile();
  fitScreen();
  screenHistory.start(state.me);
  loadConversations();
  restoreBells();
  restoreBackgroundBell();
  pollPresence();
  setInterval(pollPresence, 8000);
}

document.getElementById('logoutBtn').onclick=async()=>{
  try{
    const res=state.guest?await fetch(API_BASE+'/auth/logout',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({refreshToken:state.refreshToken})})
      :await device('logout');
    if(!res.ok&&res.status!==401)throw Error();
    await clearLocalBackgroundBell();
    leaveAccount();
  }catch{toast('Unable to sign out. Check your connection and retry.','error')}
};

/* ---------------- CONVERSATIONS ---------------- */
const chatListEl = document.getElementById('chatList');

let unreadOnly=false;
async function loadConversations(){
  const version=revision;
  chatListEl.innerHTML = skeletonRows(5);
  try{
    const res = await api('/conversations');
    if(!res.ok) throw new Error('unauthorized');
    const data=await res.json();
    if(revision!==version){syncChats();return}
    state.conversations=data;
    rememberConversationNames(data);
    renderChatList();
  }catch(e){
    chatListEl.innerHTML = `<div class="rp-empty" style="margin:12px;">Couldn't load conversations. ${escapeHtml(e.message||'')}</div>`;
  }
}
function skeletonRows(n){
  let h='';
  for(let i=0;i<n;i++) h += `<div style="display:flex;gap:10px;padding:10px;"><div class="skeleton" style="width:44px;height:44px;border-radius:50%;"></div><div style="flex:1;"><div class="skeleton" style="width:60%;height:12px;margin-bottom:8px;"></div><div class="skeleton" style="width:85%;height:10px;"></div></div></div>`;
  return h;
}
function renderChatList(){
  const searching=!by('searchHead').hidden,q=userSearch.value.trim().toLowerCase();
  const list=state.conversations.filter(c=>searching?
      !q||c.otherUser.toLowerCase().includes(q)||displayNameFor(c.otherUser).toLowerCase().includes(q)||(c.lastMessage||'').toLowerCase().includes(q):
      !unreadOnly||c.unreadCount>0);
  if(!list.length){
    if(searching){chatListEl.replaceChildren();return}
    chatListEl.innerHTML=unreadOnly?'<div class="rp-empty">No unread chats</div>':
      '<div class="inbox-empty"><strong>No chats yet</strong><button class="action">New chat</button></div>';
    const start=chatListEl.querySelector('.action');
    if(start)start.onclick=()=>showPage('search');
    return;
  }
  chatListEl.innerHTML = list.map(c=>{
    const online = state.onlineUsers.has(c.otherUser);
    const active = state.activeChat === c.otherUser;
    return `<div role="button" tabindex="0" class="chat-item ${active?'active':''}" data-user="${escapeHtml(c.otherUser)}">
      <div class="avatar" data-avatar="${escapeHtml(displayNameFor(c.otherUser))}">${online?'<div class="online-dot"></div>':''}</div>
      <div class="chat-item-body">
        <div class="chat-item-top">
          <span class="chat-item-name" title="@${escapeHtml(c.otherUser)}">${escapeHtml(displayNameFor(c.otherUser))}</span>
          <span class="chat-item-time">${c.lastMessageTime?fmtTime(c.lastMessageTime):''}</span>
        </div>
        <div class="chat-item-top">
          <span class="chat-item-preview">${escapeHtml(previewText(c.lastMessage)||'')}</span>
          ${c.unreadCount?`<span class="unread-badge">${c.unreadCount}</span>`:''}
        </div>
      </div>
    </div>`;
  }).join('');
  chatListEl.querySelectorAll('[data-avatar]').forEach(el=> renderAvatar(el, el.getAttribute('data-avatar')));
  chatListEl.querySelectorAll('.chat-item').forEach(el=>{
    el.addEventListener('click', ()=> openChat(el.getAttribute('data-user')));
  });
}
function escapeHtml(s){ return (s||'').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

/* ---------------- OPEN A CHAT ---------------- */
async function openChat(username, fromHistory=false){
  if(!fromHistory){screenHistory.go('chat',username);return}
  if(!by('searchHead').hidden||!by('mePage').hidden)showPage('chats',true);
  if(state.activeChat===username && displayedUser===username){syncChats();return}
  if(state.activeChat!==username){
    if(state.activeChat)setHere(false);
    cancelDrag();dismissActions();finishEdit();hideExtras();chooseReply(null,false);
    by('findChat').setAttribute('aria-expanded','false');
    msgInput.value='';msgInput.style.height='auto';by('findText').value='';
    by('inlineSearch').hidden=true;by('emojiMenu').hidden=true;setTypingIndicator();
    displayedUser=null;rows.clear();
  }
  state.activeChat=username;
  changeView(username);
  document.getElementById('emptyState').style.display='none';
  document.getElementById('chatPane').style.display='flex';
  document.getElementById('app').classList.add('mobile-chat-open');
  document.getElementById('headerName').textContent = displayNameFor(username);
  by('headerName').title='@'+username;
  resizeComposer();fitScreen();
  renderAvatar(document.getElementById('headerAvatar'), displayNameFor(username));
  updateHeaderStatus();
  renderChatList();
  renderRightPanel(username);
  if(state.messages[username]?.length)renderMessages({goToEnd:true});
  else{thread.innerHTML=skeletonMessages();paintOutbox(true)}
  pollPresence();
  try{
    await syncThread(username);
  }catch(e){
    if(state.activeChat!==username)return;
    if(state.messages[username]?.length){toast('Unable to sync. Showing saved chats.');return}
    thread.innerHTML='<div class="rp-empty">Could not load chat. <button id="reloadChat">Retry</button></div>';
    by('reloadChat').onclick=()=>openChat(username);paintOutbox();
  }
}
function skeletonMessages(){
  let h='';
  for(let i=0;i<4;i++){
    const out = i%2===1;
    h += `<div style="display:flex;justify-content:${out?'flex-end':'flex-start'};margin-bottom:10px;"><div class="skeleton" style="width:${120+ (i*30)%140}px;height:36px;border-radius:14px;"></div></div>`;
  }
  return h;
}
function formatLastSeen(iso,now=new Date()){
  if(typeof iso!=='string')return '';
  const date=new Date(iso);
  if(!Number.isFinite(date.getTime())||date.getTime()>now.getTime()+60000)return '';
  const yesterday=new Date(now);yesterday.setDate(yesterday.getDate()-1);
  const day=date.toDateString()===now.toDateString()?'today':
    date.toDateString()===yesterday.toDateString()?'yesterday':
    date.toLocaleDateString([], {day:'numeric',month:'short',...(date.getFullYear()!==now.getFullYear()?{year:'numeric'}:{})});
  return 'Last seen '+day+' at '+date.toLocaleTimeString('en-US', {hour:'numeric',minute:'2-digit',hour12:true});
}
function presenceFor(username){
  const peer=state.peerPresence;
  if(peer?.username===username&&Date.now()-peer.receivedAt<22000)return peer;
  return {online:state.onlineUsers.has(username),lastSeen:null};
}
function presenceLabel(username){
  const peer=presenceFor(username);
  if(peer.online)return 'Online';
  const last=formatLastSeen(peer.lastSeen);
  return last?'Offline · '+last:'Offline';
}
function updateHeaderStatus(){
  const online = presenceFor(state.activeChat).online;
  const el = document.getElementById('headerStatus');
  el.textContent=state.inChat?'In this chat':presenceLabel(state.activeChat);
  el.className='chat-header-status'+(online||state.inChat?' online':'');
  by('headerAvatar').classList.toggle('active',online||state.inChat);
}
by('backBtn').onclick=()=>closeChat();
function closeChat(fromHistory=false){
  if(!fromHistory){screenHistory.go('chats');return}
  msgInput.blur();
  cancelDrag();dismissActions();finishEdit();hideExtras();
  setTypingIndicator();changeView(null);chooseReply(null,false);displayedUser=null;rows.clear();thread.replaceChildren();
  document.getElementById('app').classList.remove('mobile-chat-open');state.activeChat=null;state.peerPresence=null;by('chatPane').style.display='none';by('emptyState').style.display='flex';renderChatList();
};

/* ---------------- RENDER MESSAGES ---------------- */
/* Each persisted id owns one row. Delivery and read updates only repaint its checkmarks. */
const thread=by('messages');
const rows=new Map();
const tickRanks={SENT:1,DELIVERED:2,READ:3};
let displayedUser, lastFilter='', readFrame;
function setTicks(row,status){
  const ticks=row.querySelector('.ticks');
  if(!ticks || tickRanks[ticks.dataset.status]>=tickRanks[status])return;
  if(ticks.dataset.status)ticks.classList.add('changed');
  ticks.dataset.status=status;
  ticks.title=ticks.ariaLabel=({SENT:'Sent',DELIVERED:'Delivered',READ:'Read'})[status]||'Sent';
}
function quoteMarkup(original){
  const author=original.sender===state.me?'You':original.sender;
  return '<b>'+escapeHtml(author)+'</b><span>'+escapeHtml(previewText(original.content))+'</span>';
}
function createRow(m,lookup,animate){
  const row=document.createElement('div'),out=m.sender===state.me;
  row.className='msg-row '+(out?'out':'in');
  row.dataset.id=m.id;
  const edited=m.editedAt?'<span class="edited">edited</span>':'';
  const original=m.replyToId?lookup.get(m.replyToId):null;
  const quote=original?'<button type="button" class="quote" data-source="'+original.id+'">'+quoteMarkup(original)+'</button>':'';
  row.innerHTML=`
    <div class="bubble" tabindex="0" aria-haspopup="dialog">
      ${quote}<span class="text" dir="auto">${attachmentMarkup(m.content)}</span><span class="meta">${edited}${out?'<span class="ticks" role="img"><svg aria-hidden="true" fill="none" viewBox="0 0 24 16" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8l4 4 9-10"/><path class="second" d="M10 10l3 3L23 2"/></svg></span>':''}</span>
    </div>
    <time>${fmtTime(m.timestamp)}</time>
    <button type="button" class="reply-btn" aria-label="Reply to message" title="Reply">
      <svg width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M9 5l-6 6 6 6M3 11h10c5 0 8 3 8 9"/></svg>
    </button>`;
  if(animate){
    row.classList.add('fresh');
    row.addEventListener('animationend',()=>row.classList.remove('fresh'),{once:true});
  }
  return row;
}
function nearBottom(){return thread.scrollHeight-thread.scrollTop-thread.clientHeight<55}
// Showing or hiding the typing row shrinks or grows the transcript. Capture
// the bottom position before layout changes; never jump a reader's history.
function setTypingIndicator(user=null){
  if(user && user!==state.activeChat)return;
  clearTimeout(typingTimer);
  const row=by('typingRow'),atEnd=nearBottom();
  if(user){
    const name=displayNameFor(user);
    renderAvatar(by('typingAvatar'),name);
    by('typingName').textContent=name+' is typing';
  }else by('typingName').textContent='';
  row.style.display=user?'flex':'none';
  by('chatPane').classList.toggle('typing-active',!!user);
  if(atEnd)thread.scrollTop=thread.scrollHeight;
  if(user)typingTimer=setTimeout(()=>setTypingIndicator(),2300);
}
// Store the first message's timestamp on each date pill so the relative
// labels can change at local midnight without reloading or moving messages.
function setDateSeparator(sep,timestamp,now=new Date()){
  sep.dataset.timestamp=timestamp;
  const label=fmtDay(timestamp,now);
  if(sep.firstChild.textContent!==label)sep.firstChild.textContent=label;
}
function newDateSeparator(){
  const sep=document.createElement('div');sep.className='date-sep';
  sep.append(document.createElement('span'));return sep;
}
let separatorDay=new Date().toDateString();
function refreshDateSeparators(now=new Date()){
  const current=now.toDateString();
  if(current===separatorDay)return;
  separatorDay=current;
  for(const sep of thread.querySelectorAll('.date-sep[data-timestamp]')){
    setDateSeparator(sep,sep.dataset.timestamp,now);
  }
}
function renderMessages({animateId=null,goToEnd=false}={}){
  const user=state.activeChat;
  if(!user)return;
  const allMessages=state.messages[user]||[];
  const q=by('findText').value.trim().toLowerCase();
  const msgs=q?allMessages.filter(m=>m.content.toLowerCase().includes(q)):allMessages;
  const reset=displayedUser!==user || lastFilter!==q || !rows.size;
  const stick=goToEnd || reset || nearBottom();
  if(reset){thread.replaceChildren();rows.clear();displayedUser=user;lastFilter=q}
  if(!msgs.length){
    thread.innerHTML='<div class="rp-empty" style="margin:auto;">'+(q?'No matching messages.':'No messages yet — say hello 👋')+'</div>';
    paintOutbox(stick);renderRightPanel(user);return;
  }
  const lookup=new Map(allMessages.map(m=>[m.id,m]));
  let day='',previous=null;
  const now=new Date();
  refreshDateSeparators(now);
  for(const m of msgs){
    let row=rows.get(m.id);
    const date=fmtDay(m.timestamp,now);
    if(!row){
      row=createRow(m,lookup,m.id===animateId);
      rows.set(m.id,row);
      thread.insertBefore(row,previous?previous.nextSibling:thread.firstChild);
    }else if(m.replyToId&&!row.querySelector('.quote')&&lookup.has(m.replyToId)){
      const button=document.createElement('button');button.className='quote';
      button.dataset.source=m.replyToId;button.innerHTML=quoteMarkup(lookup.get(m.replyToId));
      row.querySelector('.bubble').prepend(button);
    }
    const prior=row.previousElementSibling;
    let sep=prior?.classList.contains('date-sep')?prior:null;
    if(day!==date){
      if(!sep){sep=newDateSeparator();row.before(sep)}
      setDateSeparator(sep,m.timestamp,now);
    }else sep?.remove();
    day=date;previous=row;
    if(m.sender===state.me)setTicks(row,m.status||'SENT');
  }
  paintOutbox();
  if(stick)thread.scrollTop=thread.scrollHeight;
  renderRightPanel(user);
  scheduleRead();
}
function appendMessage(msg,history,incoming,confirmed=false){
  if(!rows.size || history.length<2 || lastFilter || displayedUser!==state.activeChat || history.at(-1)!==msg){
    renderMessages({animateId:confirmed?null:msg.id,goToEnd:!incoming});
    return;
  }
  const stick=!incoming || nearBottom();
  const waiting=thread.lastElementChild?.classList.contains('pending-row')?thread.querySelector('.pending-row'):null;
  const now=new Date();refreshDateSeparators(now);
  const day=fmtDay(msg.timestamp,now);
  if(day!==fmtDay(history.at(-2).timestamp,now)){
    const sep=newDateSeparator();setDateSeparator(sep,msg.timestamp,now);thread.insertBefore(sep,waiting);
  }
  const source=msg.replyToId?history.find(m=>m.id===msg.replyToId):null;
  const row=createRow(msg,new Map(source?[[source.id,source]]:[]),!confirmed);
  rows.set(msg.id,row);thread.insertBefore(row,waiting);
  if(!incoming)setTicks(row,msg.status||'SENT');
  if(stick)thread.scrollTop=thread.scrollHeight;
  if(mediaPattern.test(msg.content)||/https?:/.test(msg.content))renderRightPanel(state.activeChat);
  scheduleRead();
}
/* History reads are authoritative. If a live event races a read, retry the read. */
let revision=0,syncing=false,resync=false;
const removedIds=new Set();
function refreshTranscript(user){
  if(state.activeChat!==user)return;
  const top=thread.scrollTop,stick=nearBottom();
  cancelDrag();
  rows.clear();renderMessages();
  if(!stick)thread.scrollTop=top;
}
function reconcileReferences(user){
  if(state.activeChat!==user)return;
  const lookup=new Map(state.messages[user].map(m=>[m.id,m]));
  if(selected){
    if(!lookup.has(selected.id))dismissActions();
    else selected=lookup.get(selected.id);
  }
  if(editing?.reply)editing.reply=lookup.get(editing.reply.id);
  if(editing&&!lookup.has(editing.message.id))finishEdit();
  if(state.reply)chooseReply(lookup.get(state.reply.id),false);
}
function applyChange(change){
  const {id,sender,receiver,removed,content,editedAt}=change;
  if(sender!==state.me&&receiver!==state.me)return;
  const user=sender===state.me?receiver:sender;
  const history=state.messages[user]||[];
  const m=history.find(item=>item.id===id);
  if(removedIds.has(id)||(!removed&&m?.editedAt&&m.editedAt>=editedAt))return;
  revision++;
  clearTabCache();
  if(removed||change.expired){
    const mediaId=mediaPattern.exec(m?.content||'')?.[1];
    if(mediaId&&by('mediaBox').dataset.mediaId===mediaId){
      delete by('mediaBox').dataset.mediaId;
      by('mediaBox').close();
    }
  }
  if(removed){
    removedIds.add(id);
    state.messages[user]=history.filter(item=>item.id!==id);
  }else if(m){
    m.content=content;m.editedAt=editedAt;
  }
  if(m){
    reconcileReferences(user);
    refreshTranscript(user);
    const c=state.conversations.find(c=>c.otherUser===user);
    if(c&&history.at(-1)===m){
      const last=state.messages[user].at(-1);
      c.lastMessage=last?.content||'';c.lastMessageTime=last?.timestamp;
    }
    if(c&&removed&&m.receiver===state.me&&m.status!=='READ')c.unreadCount=Math.max(0,c.unreadCount-1);
    renderChatList();
  }
  syncChats();
}
function mergeHistory(user,messages){
  const existing=new Map((state.messages[user]||[]).map(m=>[m.id,m]));
  state.messages[user]=messages.filter(m=>!removedIds.has(m.id)).map(m=>{
    if(m.sender===state.me){confirmPending(m);mergeReceipt(m)}
    const old=existing.get(m.id);
    if(old&&tickRanks[old.status]>tickRanks[m.status])m.status=old.status;
    if(old?.editedAt&&(!m.editedAt||old.editedAt>m.editedAt)){
      m.content=old.content;m.editedAt=old.editedAt;
    }
    return m;
  });
  reconcileReferences(user);
}
function threadMatches(user,messages){
  const current=state.messages[user];
  return current?.length===messages.length&&current.every((m,i)=>{
    const fresh=messages[i];
    return fresh.id===m.id&&fresh.content===m.content&&fresh.status===m.status&&fresh.editedAt===m.editedAt
      &&fresh.replyToId===m.replyToId&&fresh.timestamp===m.timestamp;
  });
}
// Persist at most one encrypted tail in this tab. A restored session supplies
// the key in memory and the server validates the cursor before reusing it.
const threadWindows=new Map(),loadingThreads=new Map(),pagingThreads=new Map();
const tabSlot='cc-thread-v1';
let tabKey=null,tabWrite=0;
function clearTabCache(){
  tabWrite++;
  try{sessionStorage.removeItem(tabSlot)}catch{}
}
function unlockTab(secret){
  if(!/^[a-f0-9]{64}$/.test(secret||'')||!crypto.subtle){
    tabKey=null;clearTabCache();return;
  }
  const raw=Uint8Array.from(secret.match(/../g),n=>parseInt(n,16));
  tabKey=crypto.subtle.importKey('raw',raw,'AES-GCM',false,['encrypt','decrypt']).catch(()=>null);
}
function cacheBinding(user,iv){
  return {name:'AES-GCM',iv,additionalData:new TextEncoder().encode(JSON.stringify([state.me,user]))};
}
async function saveTab(user){
  const cache=threadWindows.get(user),list=state.messages[user];
  if(!tabKey||!cache||!list||state.activeChat!==user)return;
  const write=++tabWrite;
  const message=JSON.stringify({at:Date.now(),cursor:cache.cursor,more:cache.more||list.length>60,messages:list.slice(-60)});
  try{
    const key=await tabKey;
    if(!key||write!==tabWrite)return;
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const bytes=new Uint8Array(await crypto.subtle.encrypt(cacheBinding(user,iv),key,new TextEncoder().encode(message)));
    let raw=String.fromCharCode(...iv);
    for(let i=0;i<bytes.length;i+=8192)raw+=String.fromCharCode(...bytes.subarray(i,i+8192));
    if(write===tabWrite&&user===state.activeChat)sessionStorage.setItem(tabSlot,btoa(raw));
  }catch{}
}
async function restoreTab(user){
  if(!tabKey)return null;
  try{
    const text=sessionStorage.getItem(tabSlot);
    if(!text)return null;
    const raw=Uint8Array.from(atob(text),c=>c.charCodeAt(0));
    const bytes=await crypto.subtle.decrypt(cacheBinding(user,raw.slice(0,12)),await tabKey,raw.slice(12));
    const saved=JSON.parse(new TextDecoder().decode(bytes));
    if(Date.now()-saved.at<900000&&Number.isSafeInteger(saved.cursor)&&Array.isArray(saved.messages))return saved;
    clearTabCache();
  }catch{}
  return null;
}
async function requestThread(user,options={}){
  const r=await api('/messages/sync',{method:'POST',body:JSON.stringify({receiver:user,...options}),signal:AbortSignal.timeout(12000)});
  if(!r.ok)throw Error('Could not load messages.');
  return r.json();
}
function messageOrder(x,y){
  const t=Date.parse(x.timestamp)-Date.parse(y.timestamp);
  return t||x.id-y.id;
}
function mergeDelta(base,changes,more){
  if(!changes.length)return base;
  const next=new Map(base.map(m=>[m.id,m]));
  for(const m of changes){
    if(removedIds.has(m.id))continue;
    if(more&&base.length&&!next.has(m.id)&&messageOrder(m,base[0])<0)continue;
    next.set(m.id,m);
  }
  return [...next.values()].sort(messageOrder);
}
async function syncThread(user){
  if(loadingThreads.has(user))return loadingThreads.get(user);
  const owner=state.me,version=revision;
  const task=(async()=>{
    const windowState=threadWindows.get(user);
    const saved=windowState||await restoreTab(user);
    if(owner!==state.me||user!==state.activeChat)return;
    let batch=await requestThread(user,saved?{cursor:saved.cursor}:{});
    let delta=!!saved;
    if(batch.reset){batch=await requestThread(user);delta=false}
    if(owner!==state.me||user!==state.activeChat)return;
    if(version!==revision){setTimeout(syncChats,0);return}
    const base=windowState?state.messages[user]:saved?.messages;
    const more=delta?saved.more:batch.more;
    const list=delta?mergeDelta(base,batch.messages,more):batch.messages;
    if(!Array.isArray(list)||!Number.isSafeInteger(batch.cursor))throw Error('Missing chat snapshot.');
    threadWindows.set(user,{cursor:batch.cursor,more});
    const same=list===state.messages[user]||threadMatches(user,list);
    if(!same||displayedUser!==user){
      mergeHistory(user,list);
      refreshTranscript(user);
    }
    if(!same||!delta||saved.cursor!==batch.cursor)saveTab(user);
    // Recover referenced older quotes without pulling unrelated history on every open.
    if(more&&list.some(m=>m.replyToId&&m.replyToId<list[0].id))loadOlder(user,'quotes');
  })();
  loadingThreads.set(user,task);
  try{await task}finally{loadingThreads.delete(user)}
}
async function loadOlder(user,mode='page'){
  if(!user||user!==state.activeChat)return;
  const current=pagingThreads.get(user);
  if(current){
    if(mode==='all'){await current;if(threadWindows.get(user)?.more)return loadOlder(user,'all')}
    return;
  }
  const owner=state.me;
  const task=(async()=>{
    while(threadWindows.get(user)?.more&&state.activeChat===user&&state.me===owner){
      const base=state.messages[user],anchor=base?.[0];
      if(!anchor)break;
      const page=await requestThread(user,{beforeId:anchor.id});
      if(user!==state.activeChat||owner!==state.me||anchor.id!==state.messages[user]?.[0]?.id)break;
      const windowState=threadWindows.get(user);
      const list=state.messages[user],ids=new Set(list.map(m=>m.id));
      const extra=page.messages.filter(m=>!removedIds.has(m.id)&&!ids.has(m.id));
      windowState.more=page.more&&extra.length>0;
      if(!extra.length){if(page.cursor!==windowState.cursor)syncChats();break}
      const oldHeight=thread.scrollHeight,top=thread.scrollTop;
      mergeHistory(user,[...extra,...list]);
      if(!lastFilter){
        renderMessages();
        thread.scrollTop=top+thread.scrollHeight-oldHeight;
      }else refreshTranscript(user);
      if(page.cursor!==windowState.cursor)syncChats();
      if(mode==='page'||(mode==='quotes'&&!list.some(m=>m.replyToId&&m.replyToId<extra[0].id)))break;
    }
  })();
  pagingThreads.set(user,task);
  try{await task}catch{if(user===state.activeChat)toast('Could not load older messages. Scroll up to retry.','error')}
  finally{pagingThreads.delete(user)}
}

async function syncChats(){
  if(!state.me||document.hidden)return;
  if(syncing){resync=true;return}
  syncing=true;
  const version=revision,user=state.activeChat;
  try{
    const [chats]=await Promise.all([
      api('/conversations').then(r=>r.ok?r.json():null),
      user?syncThread(user).catch(()=>null):null
    ]);
    if(version!==revision){resync=true;return}
    if(chats){state.conversations=chats;rememberConversationNames(chats);renderChatList()}
  }catch{}finally{
    syncing=false;
    if(resync){resync=false;queueMicrotask(syncChats)}
  }
}

function chooseReply(m,focus=true){
  if(m&&editing){
    if(editing.pending)return;
    finishEdit();
  }
  const stick=nearBottom();
  state.reply=m||null;by('replyPreview').hidden=!m;
  by('replySource').innerHTML=m?quoteMarkup(m):'';
  if(focus)msgInput.focus({preventScroll:true});
  if(stick)thread.scrollTop=thread.scrollHeight;
}
async function jumpTo(id){
  const user=state.activeChat;
  if(!rows.has(Number(id))&&threadWindows.get(user)?.more)await loadOlder(user,'all');
  if(user!==state.activeChat)return;
  if(by('findText').value){by('findText').value='';renderMessages()}
  const row=rows.get(Number(id));
  if(!row)return;
  row.scrollIntoView({block:'center',behavior:matchMedia('(prefers-reduced-motion: reduce)').matches?'instant':'smooth'});
  row.classList.add('flash');setTimeout(()=>row.classList.remove('flash'),1250);
}
by('cancelReply').onclick=()=>chooseReply(null);
by('replySource').onclick=()=>jumpTo(state.reply?.id);
function replyToRow(row){
  const m=state.messages[state.activeChat]?.find(m=>m.id===Number(row.dataset.id));
  if(m)chooseReply(m);
}
thread.addEventListener('click',e=>{
  const reply=e.target.closest('.reply-btn'),source=e.target.closest('[data-source]');
  if(reply)replyToRow(reply.closest('.msg-row'));
  if(source)jumpTo(source.dataset.source);
});
/* Drag left anywhere in the transcript for times. Drag right on a bubble to reply. */
let drag, suppressClickUntil=0;
function rowMessage(row){
  return state.messages[state.activeChat]?.find(m=>m.id===Number(row?.dataset.id));
}
function cancelDrag(){
  if(!drag)return;
  const {row,button,bubble,hold,direction}=drag;
  drag=null;clearTimeout(hold);
  if(direction===-1){
    thread.classList.remove('revealing');
    thread.style.removeProperty('--shift');thread.style.removeProperty('--shown');
  }else if(direction===1){
    row.classList.remove('dragging','ready');
    button.removeAttribute('style');bubble.style.transform='';
    row.classList.add('released');setTimeout(()=>row.classList.remove('released'),210);
  }
}
thread.addEventListener('pointerdown',e=>{
  cancelDrag();
  if(!e.isPrimary||e.button!==0||e.target.closest('.reply-btn,.pending-row'))return;
  const bubble=e.target.closest('.bubble'),row=bubble?.closest('.msg-row');
  drag={row,bubble,button:row?.querySelector('.reply-btn'),id:e.pointerId,x:e.clientX,y:e.clientY};
  if(row)drag.hold=setTimeout(()=>{
    if(!drag||drag.direction)return;
    cancelDrag();suppressClickUntil=performance.now()+480;
    openActions(row);
  },470);
});
thread.addEventListener('pointermove',e=>{
  if(!drag||drag.id!==e.pointerId)return;
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
  if(!drag.direction){
    if(Math.hypot(dx,dy)<9)return;
    clearTimeout(drag.hold);
    if(Math.abs(dx)<Math.abs(dy)*1.25 || (dx>0&&!drag.bubble)){cancelDrag();return}
    drag.direction=dx<0?-1:1;
    thread.setPointerCapture(e.pointerId);
    if(dx<0)thread.classList.add('revealing');
    else{
      drag.button.style.left=drag.bubble.offsetLeft+'px';
      drag.row.classList.add('dragging');
    }
  }
  if(drag.direction===-1){
    const offset=Math.max(0,Math.min(79,-dx));
    thread.style.setProperty('--shift',offset+'px');
    thread.style.setProperty('--shown',Math.max(0,(offset-13)/66));
  }else{
    const amount=Math.max(0,Math.min(78,Math.min(60,dx)+Math.max(0,dx-60)*.2));
    drag.bubble.style.transform='translateX('+amount+'px)';
    drag.button.style.opacity=Math.min(1,amount/50);
    drag.button.style.transform='scale('+(.5+.5*Math.min(1,amount/54))+')';
    drag.row.classList.toggle('ready',amount>=52);
  }
});
function endSwipe(e){
  if(!drag||e.pointerId!==drag.id)return;
  if(e.type==='lostpointercapture' && e.target!==thread)return;
  const {row,direction}=drag;
  const reply=e.type==='pointerup'&&direction===1&&row.classList.contains('ready');
  cancelDrag();
  if(direction)suppressClickUntil=performance.now()+225;
  if(reply&&row.isConnected)replyToRow(row);
}
for(const event of ['pointerup','pointercancel','lostpointercapture'])document.addEventListener(event,endSwipe);
window.addEventListener('blur',cancelDrag);
thread.addEventListener('click',e=>{
  if(e.detail && performance.now()<suppressClickUntil){e.preventDefault();e.stopImmediatePropagation()}
},true);
thread.addEventListener('contextmenu',e=>{
  const row=e.target.closest('.bubble')?.closest('.msg-row');
  if(!row||row.classList.contains('pending-row'))return;
  e.preventDefault();
  if(!actions.open){cancelDrag();openActions(row)}
});
thread.addEventListener('keydown',e=>{
  if(e.target.matches('.bubble') && ['Enter',' ','ContextMenu'].includes(e.key)){
    e.preventDefault();openActions(e.target.closest('.msg-row'));
  }
});

thread.addEventListener('scroll',()=>{
  scheduleRead();
  if(thread.scrollTop<140&&!lastFilter&&thread.scrollHeight>thread.clientHeight)loadOlder(state.activeChat);
},{passive:true});
function scheduleRead(){
  if(readFrame)return;
  readFrame=requestAnimationFrame(()=>{
    readFrame=null;
    const user=state.activeChat;
    if(!user||document.hidden||lastFilter||displayedUser!==user)return;
    const box=thread.getBoundingClientRect();
    const messages=state.messages[user]||[];
    for(let i=messages.length-1;i>=0;i--){
      const m=messages[i];
      if(m.sender!==user)continue;
      if(m.status==='READ')break;
      const rect=rows.get(m.id)?.getBoundingClientRect();
      if(!rect)continue;
      if(rect.bottom<box.top)break;
      if(rect.top<box.bottom-10){sendRead(user,m.id);break}
    }
  });
}

/* ---------------- RIGHT PANEL ---------------- */

/* ---------------- PRESENCE (polling) ---------------- */
let presenceGeneration=0;
let recentPeer,recentPoll=0;
async function pollPresence(coalesce=false){
  if(!state.me||document.hidden)return;
  const user=state.me, peer=state.activeChat;
  if(coalesce&&peer===recentPeer&&Date.now()-recentPoll<600)return;
  recentPeer=peer;recentPoll=Date.now();
  const generation=++presenceGeneration;
  try{
    let res=await api('/users/me/presence',{method:'POST',body:JSON.stringify({peer}),cache:'no-store'});
    // The previous backend remains available during a rolling deployment.
    let result;
    if(res.status===404||res.status===405){
      res=await api('/users/online');
      if(!res.ok)throw Error();
      result={onlineUsers:await res.json(),peer:null};
    }else{
      if(!res.ok)throw Error();
      result=await res.json();
    }
    if(state.me!==user||generation!==presenceGeneration||state.activeChat!==peer||document.hidden)return;
    if(!Array.isArray(result.onlineUsers))throw Error();
    const online = new Set(result.onlineUsers);
    state.peerPresence=result.peer?.username===peer?{...result.peer,receivedAt:Date.now()}:null;
    if(peer&&state.peerPresence){
      if(state.peerPresence.online)online.add(peer);else online.delete(peer);
    }
    const changed=online.size!==state.onlineUsers.size||[...online].some(name=>!state.onlineUsers.has(name));
    state.onlineUsers=online;
    if(changed)chatListEl.querySelectorAll('[data-avatar]').forEach(avatar=>{
      const dot=avatar.querySelector('.online-dot');
      if(online.has(avatar.closest('[data-user]')?.dataset.user)){
        if(!dot){
          const badge=document.createElement('div');
          badge.className='online-dot';avatar.append(badge);
        }
      }else dot?.remove();
    });
    // Last-seen times can change even if the online-user set did not.
    if(state.activeChat){
      updateHeaderStatus();
      const panel=by('rpContent').querySelector('.status');
      if(panel){
        panel.textContent=presenceLabel(state.activeChat);
        panel.style.color=presenceFor(state.activeChat).online?'var(--success)':'var(--text-2)';
      }
    }
  }catch{
    if(state.me===user&&generation===presenceGeneration&&state.activeChat===peer){
      // Never keep showing a possibly hidden timestamp after a failed refresh.
      state.peerPresence=null;
      if(peer){
        updateHeaderStatus();
        const panel=by('rpContent').querySelector('.status');
        if(panel){panel.textContent=presenceLabel(peer);panel.style.color=presenceFor(peer).online?'var(--success)':'var(--text-2)'}
      }
    }
  }
}

/* ---------------- SEND MESSAGE ---------------- */
const msgInput = document.getElementById('msgInput');
const sendBtn = document.getElementById('sendBtn');

function resizeComposer(){
  const stick=nearBottom(),hasText=!!msgInput.value.trim(),recording=by('voiceBtn').classList.contains('recording');
  by('voiceBtn').hidden=!recording&&(hasText||!!editing);
  sendBtn.hidden=!!editing||!hasText||recording;
  by('saveEdit').hidden=!editing;
  by('saveEdit').disabled=!!editing?.pending||!hasText;
  by('cancelEdit').disabled=!!editing?.pending;
  by('attachBtn').disabled=!!editing;
  msgInput.style.height='auto';
  msgInput.style.height=Math.min(msgInput.scrollHeight+2,120)+'px';
  if(stick)thread.scrollTop=thread.scrollHeight;
}
function hideExtras(){
  by('plusMenu').hidden=by('emojiMenu').hidden=true;
  by('plusBtn').setAttribute('aria-expanded','false');
}
by('plusBtn').onclick=()=>{
  const closed=by('plusMenu').hidden&&by('emojiMenu').hidden;
  hideExtras();
  if(closed){by('plusMenu').hidden=false;by('plusBtn').setAttribute('aria-expanded','true')}
};
document.addEventListener('pointerdown',e=>{
  if(!e.target.closest('#plusMenu,#emojiMenu,#plusBtn'))hideExtras();
});
msgInput.addEventListener('input',resizeComposer);

// Leave Enter to the textarea so both mobile and desktop keyboards insert a line break.
sendBtn.onclick = sendCurrentMessage;

const mediaPattern=/^attachment:([0-9a-f]{8}-[0-9a-f-]{27}):(.+)$/;
/* Five minutes from the original server timestamp. Expiry is enforced again on the server. */
const actions=by('messageActions'),editBar=by('editPreview');
let selected,editing,actionClock,confirming=false;
const secondsLeft=m=>Math.max(0,Math.ceil((Date.parse(m.timestamp)+300000-Date.now()-clockOffset)/1000));
const countdown=n=>Math.floor(n/60)+':'+String(n%60).padStart(2,'0');
function updateClocks(){
  if(selected){
    const own=selected.sender===state.me,n=secondsLeft(selected);
    by('actionEdit').hidden=!own||!n||mediaPattern.test(selected.content);
    by('actionUnsend').hidden=!own||!n;
    by('actionTimer').hidden=!own;
    by('actionTimer').textContent=n?'5 min limit · '+countdown(n)+' left':'The 5-minute window has closed.';
  }
  if(editing){
    const n=secondsLeft(editing.message);
    one('.edit-remaining').textContent=countdown(n);
    if(!n&&!editing.pending){
      finishEdit();toast('The 5-minute window has closed.');
    }
  }
  if(!editing&&!selected){clearInterval(actionClock);actionClock=null}
}
function runClocks(){
  if(!actionClock)actionClock=setInterval(updateClocks,500);
  updateClocks();
}
function openActions(row){
  const m=rowMessage(row);
  if(!m||actions.open||editing?.pending)return;
  selected=m;confirming=false;
  by('messageWhen').textContent=fmtDay(m.timestamp)+' · '+fmtTime(m.timestamp);
  by('actionCopy').hidden=mediaPattern.test(m.content)||!navigator.clipboard;
  by('actionUnsend').disabled=false;
  by('actionUnsend').querySelector('span').textContent='Unsend';
  hideExtras();runClocks();actions.showModal();
}
function dismissActions(){selected=null;actions.close();updateClocks()}
actions.onclose=()=>{if(!actions.open){selected=null;updateClocks()}};
by('closeActions').onclick=dismissActions;
for(const dialog of [actions,by('rightPanel')]){
  dialog.addEventListener('click',e=>{
    if(e.target!==dialog)return;
    const r=dialog.getBoundingClientRect();
    if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();
  });
}
by('actionReply').onclick=()=>{const m=selected;dismissActions();chooseReply(m)};
by('actionCopy').onclick=async()=>{
  const text=selected.content;
  dismissActions();
  try{await navigator.clipboard.writeText(text);toast('Copied')}
  catch{toast('Could not copy this message.','error')}
};
by('actionEdit').onclick=()=>{
  const m=selected;dismissActions();
  if(!m||m.sender!==state.me||!secondsLeft(m)||mediaPattern.test(m.content))return;
  if(editing)finishEdit();
  editing={message:m,draft:msgInput.value,reply:state.reply};
  chooseReply(null,false);
  editBar.hidden=false;msgInput.value=m.content;resizeComposer();
  runClocks();msgInput.focus({preventScroll:true});
  msgInput.setSelectionRange(msgInput.value.length,msgInput.value.length);
};
function finishEdit(){
  if(!editing)return;
  const {draft,reply}=editing;
  editing=null;editBar.hidden=true;
  msgInput.readOnly=false;msgInput.value=draft;resizeComposer();
  chooseReply(reply,false);updateClocks();
}
by('cancelEdit').onclick=()=>{if(!editing?.pending){finishEdit();msgInput.focus()}};
async function changeMessage(m,text){
  const remove=text===null;
  try{
    const res=await api('/messages/'+m.id,remove?{method:'DELETE'}:
      {method:'PUT',body:JSON.stringify({content:text})});
    if(!res.ok){
      if(res.status===404||res.status===410){
        if(editing?.message.id===m.id)finishEdit();
        if(selected?.id===m.id)dismissActions();
        syncChats();
      }
      const err=await res.json().catch(()=>({}));
      throw Error(err.message||'Could not change this message.');
    }
    applyChange(await res.json());
    return true;
  }catch(e){toast(e.message||'Unable to update. Please try again.','error');return false}
}
async function saveEdit(){
  const e=editing,text=msgInput.value.trim();
  if(!e||e.pending||!text||!secondsLeft(e.message))return;
  if(text===e.message.content){finishEdit();return}
  e.pending=true;msgInput.readOnly=true;resizeComposer();
  const ok=await changeMessage(e.message,text);
  if(editing!==e)return;
  e.pending=false;msgInput.readOnly=false;
  if(ok)finishEdit();else resizeComposer();
}
by('saveEdit').onclick=saveEdit;
by('actionUnsend').onclick=async()=>{
  const m=selected;
  if(!m||!secondsLeft(m)||m.sender!==state.me)return;
  if(!confirming){
    confirming=true;by('actionUnsend').querySelector('span').textContent='Unsend for both?';
    return;
  }
  by('actionUnsend').disabled=true;
  const ok=await changeMessage(m,null);
  if(selected===m){
    if(ok)dismissActions();
    else by('actionUnsend').disabled=false;
  }
};

function attachmentMarkup(content) {
  const match=mediaPattern.exec(content||'');
  if(!match)return escapeHtml(content);
  const voice=/^Voice note\./i.test(match[2]);
  const icon=voice?'<path d="m8 5 11 7-11 7Z" fill="currentColor"/>':
    '<path d="M12 3v12m-5-5 5 5 5-5M4 16v4h16v-4"/>';
  return '<button class="download" data-media="'+match[1]+'" data-filename="'+escapeHtml(match[2])+'">'+
    '<svg aria-hidden="true" width="21" height="21" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">'+icon+'</svg>'+
    '<span>'+(voice?'Voice note':escapeHtml(match[2]))+'</span></button>';
}
function previewText(content){
  const file=mediaPattern.exec(content||'')?.[2];
  return !file?content:/^Voice note\./i.test(file)?'Voice note':'Attachment · '+file;
}
function renderRightPanel(username){
  const el=by('rpContent'),online=presenceFor(username).online,msgs=state.messages[username]||[];
  const media=[],links=[];
  for(let i=msgs.length-1;i>=0&&(media.length<12||links.length<10);i--){
    const m=msgs[i];
    if(media.length<12&&mediaPattern.test(m.content))media.push(m);
    if(links.length<10&&m.content.includes('://')){
      const urls=m.content.match(/https?:\/\/[^\s<>"']+/ig)||[];
      links.push(...urls.reverse().slice(0,10-links.length));
    }
  }
  el.innerHTML=`<div class="rp-center"><div class="avatar lg" id="rpAvatar"></div>
      <h3>${escapeHtml(displayNameFor(username))}</h3>${displayNameFor(username)!==username?'<div class="profile-username">@'+escapeHtml(username)+'</div>':''}<div class="status" style="color:${online?'var(--success)':'var(--text-2)'}">${escapeHtml(presenceLabel(username))}</div></div>
    <div class="rp-section"><h4>Shared files and media</h4><div class="rp-empty">${media.length?media.map(m=>attachmentMarkup(m.content)).join('<br>'):'No shared media yet.'}</div></div>
    <div class="rp-section"><h4>Shared links</h4><div class="rp-empty">${links.length?links.map(url=>'<a href="'+escapeHtml(url)+'" target="_blank" rel="noreferrer noopener">'+escapeHtml(url)+'</a>').join('<br>'):'No links shared yet.'}</div></div>`;
  renderAvatar(by('rpAvatar'), displayNameFor(username));
}
let listFrame;
function messageArrived(msg){
  const incoming=msg.sender!==state.me;
  const confirmed=!incoming&&confirmPending(msg);
  if(!incoming)mergeReceipt(msg);
  const user=incoming?msg.sender:msg.receiver;
  const open=state.activeChat===user,arr=state.messages[user]??=[];
  if(removedIds.has(msg.id)||arr.some(m=>m.id===msg.id))return;
  revision++;
  arr.push(msg);
  if(arr.length>1 && arr.at(-2).id>msg.id)arr.sort((a,b)=>a.id-b.id);
  const idx=state.conversations.findIndex(c=>c.otherUser===user);
  const c=idx>=0?state.conversations.splice(idx,1)[0]:{otherUser:user,unreadCount:0};
  const last=arr.at(-1);
  c.lastMessage=last.content;c.lastMessageTime=last.timestamp;
  if(incoming)c.unreadCount++;
  state.conversations.unshift(c);
  if(!listFrame)listFrame=requestAnimationFrame(()=>{listFrame=null;renderChatList()});
  if(open){
    if(incoming)setTypingIndicator();
    appendMessage(msg,arr,incoming,confirmed);
  }
}
let socket,reconnectTimer,typingTimer,lastTyped=0,tries=0;
function frame(command,headers={},body=''){
  socket.send(command+'\n'+Object.entries(headers).map(([k,v])=>k+':'+v).join('\n')+'\n\n'+body+'\0');
}
function transmit(dest,body){
  if(!state.wsConnected||socket?.readyState!==WebSocket.OPEN)return false;
  frame('SEND',{destination:'/app/'+dest,'content-type':'application/json'},JSON.stringify(body));
  return true;
}
/* The sender only transmits a target. Only a received cue can play the bell. */
let allowBells=false;
const bellButton=by('sendBell'), bellSetting=by('allowBells');
const bellPlayer=connectBellPlayer(ready=>{
  if(state.me)transmit('bell-ready',{enabled:ready});
});
function setBells(value) {
  allowBells=value;
  by('soundValue').textContent=value?'On':'Off';
  bellSetting.setAttribute('aria-pressed',String(value));
  bellSetting.title=value?'Mute bell sounds':'Enable bell sounds';
  bellPlayer.allow(value);
}
function restoreBells(){
  setBells(bellPreference(localStorage,'connect-bells:'+state.me));
}
bellSetting.onclick=()=>{
  setBells(!allowBells);
  rememberBellPreference(localStorage,'connect-bells:'+state.me,allowBells);
};
window.addEventListener('storage',e=>{
  if(state.me && e.key==='connect-bells:'+state.me)restoreBells();
});
bellButton.onclick=()=>{
  const receiver=state.activeChat;
  if(!state.me || !receiver || receiver===state.me || document.hidden)return;
  transmit('bell',{receiver});
};
setInterval(()=>{
  if(state.me&&bellPlayer.ready())transmit('bell-ready',{enabled:true});
},12000);
window.addEventListener('pagehide',()=>{if(allowBells)transmit('bell-ready',{enabled:false})});

/* Default requested ON; browser notification permission and latest chosen device are authoritative. */
const backgroundBellButton=by('backgroundBell');
let backgroundConfig=null, backgroundRegistration=null, backgroundEnabled=false;
const backgroundPrefKey=()=> 'connect-background-bells:'+state.me;
function backgroundSupported(){
  return !state.guest && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
}
function updateBackgroundBell(label, enabled=false, disabled=false, offer=false){
  backgroundEnabled=enabled;
  backgroundBellButton.disabled=disabled;
  backgroundBellButton.setAttribute('aria-pressed',String(enabled));
  by('backgroundBellValue').textContent=label;
  by('backgroundOffer').hidden=!offer;
}
function keyBytes(value){
  return Uint8Array.from(atob((value+'='.repeat((4-value.length%4)%4)).replace(/-/g,'+').replace(/_/g,'/')),c=>c.charCodeAt(0));
}
async function subscribeBackground(){
  if(Notification.permission!=='granted')throw Error('Notification permission not granted');
  let sub=await backgroundRegistration.pushManager.getSubscription();
  const key=keyBytes(backgroundConfig.publicKey);
  if(sub){
    const oldKey=sub.options.applicationServerKey;
    if(!oldKey || oldKey.byteLength!==key.length || !new Uint8Array(oldKey).every((b,i)=>b===key[i])){
      await sub.unsubscribe();sub=null;
    }
  }
  if(!sub)sub=await backgroundRegistration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
  const response=await api('/bell/push',{method:'POST',body:JSON.stringify(sub.toJSON())});
  if(!response.ok)throw Error();
  backgroundConfig.enabled=true;
  backgroundConfig.selectedElsewhere=false;
  rememberBellPreference(localStorage,backgroundPrefKey(),true);
  updateBackgroundBell('On',true);
}
async function restoreBackgroundBell(){
  if(!backgroundSupported()){
    updateBackgroundBell('Unavailable',false,true);
    backgroundBellButton.title='Use a supported browser (on iPhone, add ConnectChat to Home Screen) and sign in';
    return;
  }
  const user=state.me;
  updateBackgroundBell('Checking…',false,true);
  try{
    const response=await api('/bell/push');
    if(!response.ok)throw Error();
    const config=await response.json();
    if(state.me!==user)return;
    backgroundConfig=config;
    if(!backgroundConfig.publicKey)throw Error();
    backgroundRegistration=await navigator.serviceWorker.register('/bell-sw.js');
    await navigator.serviceWorker.ready;
    const subscription=await backgroundRegistration.pushManager.getSubscription();
    if(state.me!==user)return;
    if(backgroundConfig.enabled && (!subscription || Notification.permission!=='granted')){
      const removed=await api('/bell/push',{method:'DELETE'});
      if(!removed.ok)throw Error();
      backgroundConfig.enabled=false;
    }
    const desired=bellPreference(localStorage,backgroundPrefKey());
    let explicitlyEnabled=false;try{explicitlyEnabled=localStorage.getItem(backgroundPrefKey())==='yes'}catch{}
    const decision=backgroundDecision({desired,explicitlyEnabled,registered:backgroundConfig.enabled,
      selectedElsewhere:backgroundConfig.selectedElsewhere,permission:Notification.permission});
    if(decision==='on'){updateBackgroundBell('On',true);return}
    if(decision==='off'){updateBackgroundBell('Off');return}
    if(decision==='blocked'){updateBackgroundBell('Blocked');return}
    if(decision==='auto'){
      try{await subscribeBackground();return}catch{} // Some browsers still require a direct gesture.
    }
    updateBackgroundBell('Allow',false,false,true);
  }catch{
    updateBackgroundBell('Unavailable',false,true);
  }
}
async function clearLocalBackgroundBell(){
  try{
    if(!('serviceWorker' in navigator))return;
    const reg=await navigator.serviceWorker.getRegistration('/bell-sw.js');
    if(!reg)return;
    const sub=await reg.pushManager.getSubscription();
    if(sub)await sub.unsubscribe();
    for(const n of await reg.getNotifications({tag:'connect-bell'}))n.close();
  }catch{}
}
async function toggleBackgroundBell(){
  if(!state.me || !backgroundRegistration || !backgroundConfig?.publicKey || backgroundBellButton.disabled)return;
  backgroundBellButton.disabled=true;
  try{
    if(backgroundEnabled){
      const response=await api('/bell/push',{method:'DELETE'});
      if(!response.ok)throw Error();
      await clearLocalBackgroundBell();
      backgroundConfig.enabled=false;
      rememberBellPreference(localStorage,backgroundPrefKey(),false);
      updateBackgroundBell('Off');
      toast('Background bells off');
      return;
    }
    const permission=await Notification.requestPermission();
    if(permission!=='granted'){
      rememberBellPreference(localStorage,backgroundPrefKey(),false);
      updateBackgroundBell(permission==='denied'?'Blocked':'Off');
      toast('Allow notifications in your browser settings to receive background bells.','error');
      return;
    }
    await subscribeBackground();
    toast('Background bells enabled on this device');
  }catch{
    toast('Could not update background bells. Please retry.','error');
  }finally{
    backgroundBellButton.disabled=false;
  }
}
backgroundBellButton.onclick=by('enableBackgroundOffer').onclick=toggleBackgroundBell;
by('dismissBackgroundOffer').onclick=()=>{
  if(!state.me||backgroundEnabled)return;
  rememberBellPreference(localStorage,backgroundPrefKey(),false);
  updateBackgroundBell('Off');
};
const reading=new Map();
async function sendRead(user,throughId){
  if(!user||document.hidden||user!==state.activeChat||reading.has(user))return;
  reading.set(user,throughId);
  let ok=false;
  try{
    const body={sender:user,throughId};
    ok=transmit('read-messages',body)||(await api('/messages/read',{method:'POST',body:JSON.stringify(body)})).ok;
    if(!ok)return;
    const history=state.messages[user]||[];
    for(const m of history)if(m.sender===user&&m.id<=throughId)m.status='READ';
    const c=state.conversations.find(c=>c.otherUser===user);
    if(c){
      c.unreadCount=history.filter(m=>m.sender===user&&m.status!=='READ').length;
      if(unreadOnly)renderChatList();
      else if(!c.unreadCount)chatListEl.querySelector('[data-user="'+CSS.escape(user)+'"] .unread-badge')?.remove();
    }
  }catch{}finally{
    reading.delete(user);
    if(ok)scheduleRead();else setTimeout(scheduleRead,4000);
  }
}
let peekExpiry;
function setHere(here){
  clearTimeout(peekExpiry);
  if(here)peekExpiry=setTimeout(()=>setHere(false),11000);
  if(here===state.inChat)return;
  if(here)state.onlineUsers.add(state.activeChat);
  state.inChat=here;updateHeaderStatus();
}
function livePresence(msg){
  const peer=state.activeChat;
  if(!peer||msg.sender!==peer||document.hidden)return;
  if(typeof msg.online!=='boolean'){setHere(!!msg.active);return}
  const online=msg.online, prior=state.peerPresence?.username===peer?state.peerPresence:null;
  const changed=prior?.online!==online;
  if(changed)presenceGeneration++;
  state.peerPresence={username:peer,online,receivedAt:Date.now(),
    lastSeen:online||changed?null:prior?.lastSeen};
  if(online)state.onlineUsers.add(peer);else state.onlineUsers.delete(peer);
  setHere(online&&!!msg.active);
  if(!changed)return;
  updateHeaderStatus();
  const panel=by('rpContent').querySelector('.status');
  if(panel){panel.textContent=presenceLabel(peer);panel.style.color=online?'var(--success)':'var(--text-2)'}
  const avatar=chatListEl.querySelector('[data-user="'+CSS.escape(peer)+'"] [data-avatar]');
  if(avatar){
    const dot=avatar.querySelector('.online-dot');
    if(!online)dot?.remove();
    else if(!dot){const badge=document.createElement('div');badge.className='online-dot';avatar.append(badge)}
  }
  // The last-seen timestamp is available only through the privacy-checked API.
  if(!online)pollPresence();
}
function changeView(user,visible=!document.hidden){
  if(!user||!visible)setHere(false);
  transmit('viewing',{receiver:visible?user:null,visible});
}
setInterval(()=>{if(state.me&&state.wsConnected&&!document.hidden)changeView(state.activeChat)},4000);
window.addEventListener('pagehide',()=>changeView(null,false));
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
// An incoming receipt can beat the HTTP response and even the sender echo.
const receiptCache=new Map();
function mergeReceipt(m){
  const cached=receiptCache.get(m.receiver);
  if(!cached)return;
  const rank=cached.read>=m.id?'READ':cached.delivered>=m.id||cached.single.has(m.id)?'DELIVERED':null;
  if(rank&&tickRanks[rank]>tickRanks[m.status])m.status=rank;
  cached.single.delete(m.id);
}
function applyReceipt(receipt){
  const {receiver:user,throughId,fromId,status='READ'}=receipt;
  const exact=fromId!=null&&fromId===throughId;
  const cached=receiptCache.get(user)||{read:0,delivered:0,single:new Set()};
  receiptCache.set(user,cached);
  if(!exact&&throughId!=null){
    const field=status==='READ'?'read':'delivered';
    cached[field]=Math.max(cached[field],throughId);
  }
  const history=state.messages[user]||[];
  for(let i=history.length-1;i>=0;i--){
    const m=history[i];
    if(m.sender!==state.me||(throughId!=null&&m.id>throughId))continue;
    if(exact&&m.id!==throughId)break;
    if(tickRanks[m.status]<tickRanks[status]){
      m.status=status;
      const row=user===displayedUser&&rows.get(m.id);
      if(row)setTicks(row,status);
    }
    if(exact)return;
  }
  if(exact){
    cached.single.add(throughId);
    if(cached.single.size>128)cached.single.delete(cached.single.values().next().value);
  }
}
function connectWS(){
  if(!state.me||!navigator.onLine||socket?.readyState===WebSocket.CONNECTING||socket?.readyState===WebSocket.OPEN)return;
  clearTimeout(reconnectTimer);
  const url=new URL(API_BASE);
  socket=new WebSocket(API_BASE.replace(/^http/,'ws')+'/ws-native',['v12.stomp']);
  let buffer='',authRejected=false;
  const ws=socket,deadline=setTimeout(()=>{if(!state.wsConnected)ws.close()},12000);
  ws.onopen=()=>frame('CONNECT',{'accept-version':'1.2',host:url.host,'heart-beat':'0,0',Authorization:'Bearer '+state.accessToken});
  ws.onmessage=e=>{
    if(ws!==socket||!state.me)return;
    buffer+=e.data;
    let end;
    while((end=buffer.indexOf('\0'))>=0){
      const packet=buffer.slice(0,end).replace(/\r/g,'').trimStart();buffer=buffer.slice(end+1);
      const head=packet.slice(0,packet.indexOf('\n\n'));
      if(packet.startsWith('CONNECTED')){
        clearTimeout(deadline);state.wsConnected=true;state.socketAck=head.includes('x-connect-ack:1');
        ['messages','read-receipts','typing','viewing','bell','message-changes'].forEach((name,i)=>frame('SUBSCRIBE',{id:'sub-'+i,destination:'/user/queue/'+name,ack:'auto'}));
        by('connBanner').classList.remove('shown');
        one('.who .status').textContent='Online';
        bellButton.disabled=false;
        changeView(state.activeChat);
        transmit('inbox',{});
        if(bellPlayer.ready())transmit('bell-ready',{enabled:true});
        if(tries||state.activeChat)syncChats();
        tries=0;pollPresence(true);
      }else if(packet.startsWith('MESSAGE')){
        const msg=JSON.parse(packet.slice(packet.indexOf('\n\n')+2));
        if(head.split('\n').includes('subscription:sub-4')){
          if(bellPlayer.receive(msg) && typeof msg.id==='string')transmit('bell-heard',{id:msg.id});
        }else if(head.includes('subscription:sub-5')){
          applyChange(msg);
        }else if(head.includes('subscription:sub-2')){
          if(msg.sender===state.activeChat)setTypingIndicator(msg.sender);
        }else if(head.includes('subscription:sub-1')){
          applyReceipt(msg);
        }else if(head.includes('subscription:sub-3')){
          livePresence(msg);
        }else messageArrived(msg);
      }else if(packet.startsWith('ERROR')){authRejected=true;ws.close();}
    }
  };
  ws.onclose=async event=>{
    clearTimeout(deadline);if(socket!==ws)return;
    bellButton.disabled=true;
    state.wsConnected=false;state.socketAck=false;
    for(const item of pendingSends.values())item.wake?.();
    setHere(false);if(!state.me)return;
    by('connBanner').classList.add('shown');one('.who .status').textContent='Reconnecting';
    clearTimeout(reconnectTimer);
    if(authRejected||event.code===1008)await tryRefresh();
    if(socket!==ws||!state.me)return;
    if(!tries&&!document.hidden&&navigator.onLine)syncChats();
    reconnectTimer=setTimeout(connectWS,Math.min(15000,350*2**Math.min(6,tries++)));
  };
}
setInterval(()=>{if(!state.wsConnected&&navigator.onLine)syncChats()},2500);
setInterval(()=>{if(state.activeChat&&!document.hidden)refreshDateSeparators()},30000);
document.addEventListener('visibilitychange',()=>{
  if(!state.me)return;
  changeView(state.activeChat);
  if(!document.hidden){refreshDateSeparators();connectWS();syncChats();scheduleRead();pollPresence()}
});
window.addEventListener('offline',()=>{
  clearTimeout(reconnectTimer);
  state.wsConnected=false;state.socketAck=false;
  if(state.me){setHere(false);by('connBanner').classList.add('shown');one('.who .status').textContent='Reconnecting'}
  socket?.close();
});
window.addEventListener('online',()=>{if(state.me){tries=0;connectWS();syncChats();pollPresence()}});
// Keep in-flight messages separate from saved history. They have no server id
// or ticks, so they cannot be read, quoted, edited or unsent prematurely.
function paintOutbox(scroll=false){
  const user=state.activeChat;
  if(!user)return;
  const filter=by('findText').value.trim().toLowerCase();
  let pending=false;
  for(const item of pendingSends.values()){
    const {payload,failed}=item;
    if(item.sender!==state.me||payload.receiver!==user||!payload.content.toLowerCase().includes(filter))continue;
    pending=true;
    if(!item.row){
      const row=document.createElement('div');
      row.className='msg-row out pending-row';
      const bubble=document.createElement('div');
      bubble.className='bubble';
      if(item.reply){
        const quote=document.createElement('span');
        quote.className='quote';quote.innerHTML=quoteMarkup(item.reply);bubble.append(quote);
      }
      const text=document.createElement('span');text.className='text';text.dir='auto';
      text.textContent=payload.content;bubble.append(text);
      const note=document.createElement('span');
      note.className='meta';note.setAttribute('role','status');bubble.append(note);
      if(failed){
        note.textContent='Not confirmed';
        for(const label of ['Retry','Dismiss']){
          const button=document.createElement('button');button.type='button';button.textContent=label;
          button.onclick=()=>{
            if(!item.failed)return;
            if(label==='Retry')queueSend(item);
            else{removePending(item);if(!rows.size)renderMessages()}
          };
          note.append(button);
        }
      }else{
        note.setAttribute('aria-label','Sending');
        note.innerHTML='<svg aria-hidden="true" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" viewBox="0 0 20 20"><circle cx="10" cy="10" r="8"/><path d="M10 5v5l3 2"/></svg>';
      }
      row.append(bubble);item.row=row;
    }
    if(item.row.parentElement!==thread)thread.append(item.row);
  }
  if(pending&&!rows.size)thread.querySelector('.rp-empty')?.remove();
  if(scroll)thread.scrollTop=thread.scrollHeight;
}
const pendingSends=new Map();
const retryDrafts=new Map(),sendingTo=new Map();
function removePending(item){
  pendingSends.delete(item.payload.clientMessageId);
  item.row?.remove();item.row=null;
}
function confirmPending(msg){
  if(msg.sender!==state.me||!msg.clientMessageId)return false;
  const item=pendingSends.get(msg.clientMessageId);
  if(item&&item.sender===msg.sender&&item.payload.receiver===msg.receiver){
    removePending(item);
    item.confirm?.();
    return true;
  }
  return false;
}
async function postText(item){
  const {sender,payload}=item;
  if(state.me!==sender)throw Error('Account changed.');
  const res=await api('/messages',{method:'POST',body:JSON.stringify(payload),signal:AbortSignal.timeout(12000)});
  if(!res.ok)throw Error('Message send was rejected.');
  const saved=await res.json();
  if(!saved?.id||saved.sender!==sender||saved.receiver!==payload.receiver||saved.clientMessageId!==payload.clientMessageId)throw Error('No send confirmation.');
  if(state.me===sender){
    try{messageArrived(saved)}catch{syncChats()}
  }
}
// The server serializes STOMP writes per socket. Lost acknowledgements use
// the same UUID on HTTP, including after a reconnect or an interrupted tab.
async function deliverPending(item){
  const {sender,payload,reply,draft}=item;
  const {receiver,clientMessageId}=payload;
  if(!pendingSends.has(clientMessageId))return;
  if(state.me!==sender){removePending(item);return}
  try{
    // A socket echo is also a durable acknowledgement. Release the next
    // message immediately even when the HTTP response is delayed or lost.
    const echo=new Promise(resolve=>{item.confirm=resolve});
    let sent=false;
    if(state.socketAck&&state.wsConnected&&!sendingTo.has(receiver)){
      try{sent=transmit('private-message',payload)}catch{}
    }
    if(sent){
      const timeout=new Promise(resolve=>{
        item.wake=resolve;
        item.timer=setTimeout(resolve,1800);
      });
      await Promise.race([echo,timeout]);
      clearTimeout(item.timer);item.wake=null;
    }
    if(pendingSends.has(clientMessageId)){
      const prev=sendingTo.get(receiver);
      const attempt=()=>pendingSends.has(clientMessageId)&&state.me===sender?Promise.race([postText(item),echo]):Promise.resolve();
      const task=prev?prev.then(attempt,attempt):attempt();
      sendingTo.set(receiver,task);
      try{await task}finally{if(sendingTo.get(receiver)===task)sendingTo.delete(receiver)}
    }
    removePending(item);
  }catch{
    if(!pendingSends.has(clientMessageId)||state.me!==sender)return;
    if(state.messages[receiver]?.some(m=>m.sender===sender&&m.clientMessageId===clientMessageId)){
      removePending(item);return;
    }
    item.row?.remove();item.row=null;
    if(state.activeChat===receiver&&!msgInput.value&&!editing&&!state.reply&&!item.failed){
      removePending(item);
      retryDrafts.set(receiver,item);
      msgInput.value=draft;
      if(reply)chooseReply(reply,false);
      resizeComposer();
      if(!state.messages[receiver]?.length)renderMessages();
      toast('Not confirmed. Your draft is ready to retry.','error');
    }else{
      item.failed=true;paintOutbox();
      toast('Message not confirmed. Tap Retry in the chat.','error');
    }
  }finally{item.confirm=null}
}
function queueSend(item){
  const {receiver,clientMessageId}=item.payload;
  item.row?.remove();item.row=null;
  item.failed=false;
  pendingSends.set(clientMessageId,item);
  const task=deliverPending(item);
  paintOutbox(true);
  return task;
}
function sendCurrentMessage(){
  if(editing)return saveEdit();
  if(by('voiceBtn').classList.contains('recording'))return;
  const draft=msgInput.value,content=draft.trim(),receiver=state.activeChat,reply=state.reply;
  if(!state.me||!receiver||!content||sendBtn.disabled)return;
  const replyToId=reply?.id||null,old=retryDrafts.get(receiver);
  const key=old?.sender===state.me&&old.payload.content===content&&old.payload.replyToId===replyToId?
    old.payload.clientMessageId:crypto.randomUUID();
  retryDrafts.delete(receiver);
  msgInput.value='';
  if(reply)chooseReply(null,false);
  resizeComposer();hideExtras();msgInput.focus({preventScroll:true});
  return queueSend({sender:state.me,draft,reply,payload:{receiver,content,replyToId,clientMessageId:key}});
}
msgInput.addEventListener('input',()=>{
  if(state.activeChat&&Date.now()-lastTyped>1100){transmit('typing',{receiver:state.activeChat});lastTyped=Date.now()}
});
by('findChat').onclick=()=>{
  const el=by('inlineSearch');el.hidden=!el.hidden;by('findText').value='';renderMessages();
  by('findChat').setAttribute('aria-expanded',String(!el.hidden));
  if(!el.hidden){by('findText').focus();loadOlder(state.activeChat,'all')}
};
by('findText').oninput=renderMessages;
by('emojiBtn').onclick=()=>{by('plusMenu').hidden=true;by('emojiMenu').hidden=false};
for(const emoji of ['😀','😊','😂','😍','😎','🤔','👍','🙌','🎉','❤️','🚀','✨']){
  const button=document.createElement('button');button.textContent=emoji;
  button.onclick=()=>{
    if(msgInput.value.length+emoji.length<=1000)msgInput.setRangeText(emoji,msgInput.selectionStart,msgInput.selectionEnd,'end');
    resizeComposer();msgInput.focus();hideExtras();
  };
  by('emojiMenu').append(button);
}
by('attachBtn').onclick=()=>{hideExtras();if(!editing)by('filePicker').click()};
by('filePicker').onchange=e=>{const file=e.target.files[0];if(file)upload(file,state.activeChat);e.target.value=''};
let uploading=false;
async function uploadParts(file,receiver,replyToId,owner) {
  const status=by('uploadStatus'), label=by('uploadLabel'), stop=by('stopUpload');
  const controller=new AbortController();
  const signal=controller.signal;
  let path,finished=false;
  const current=()=>state.me===owner&&!signal.aborted;
  const fail=async r=>{
    const detail=await r.json().catch(()=>null);
    if(r.status===413)throw Error('Cloudflare could not accept this upload part.');
    if(r.status===429)throw Error('You can store 20 attachments. Unsend a file to free a slot.');
    if(r.status===415)throw Error('Choose a supported image, audio, PDF or text file.');
    throw Error(detail?.message||'Could not upload this file.');
  };
  async function request(url,options,retries=0) {
    for(let i=0;;i++){
      if(!current())throw Error('Upload cancelled.');
      let result;
      try{result=await api(url,{...options,signal})}
      catch(error){if(!current()||i>=retries)throw error}
      if(result?.ok)return result;
      if(result&&(i>=retries||![408,500,502,503,504].includes(result.status)))return fail(result);
      label.textContent='Reconnecting…';
      await new Promise(resolve=>setTimeout(resolve,600*(2**i)));
    }
  }
  status.hidden=false;
  stop.disabled=false;
  stop.onclick=()=>controller.abort();
  label.textContent='Preparing upload…';
  try {
    const init=await request('/media/uploads',{method:'POST',body:JSON.stringify({
      filename:file.name,mediaType:file.type.split(';')[0].toLowerCase(),receiver,size:file.size,replyToId
    })});
    const {id,partSize}=await init.json();
    if(!/^[a-f0-9-]{36}$/.test(id)||!Number.isSafeInteger(partSize)||partSize<=0)throw Error('Invalid upload settings.');
    path='/media/uploads/'+id;
    for(let offset=0,part=1;offset<file.size;offset+=partSize,part++){
      label.textContent='Uploading '+Math.floor(100*offset/file.size)+'%';
      await request(path+'/'+part,{
        method:'PUT',headers:{'Content-Type':'application/octet-stream'},
        body:file.slice(offset,Math.min(file.size,offset+partSize))
      },2);
    }
    stop.disabled=true;
    label.textContent='Finishing upload…';
    const result=await request(path+'/complete',{method:'POST',body:'{}'},2);
    finished=true;
    return await result.json();
  } finally {
    stop.onclick=null;status.hidden=true;
    if(path&&!finished&&state.me===owner)api(path,{method:'DELETE'}).catch(()=>{});
  }
}
async function upload(file,receiver){
  if(!receiver||uploading)return;
  if(!file.size)return toast('Choose a nonempty file.','error');
  const reply=state.reply, owner=state.me;
  uploading=true;
  by('attachBtn').disabled=true;
  try{
    let saved;
    // Small form posts avoid round trips. Larger files stream in R2 parts.
    if(file.size>4*1024*1024){
      saved=await uploadParts(file,receiver,reply?.id??null,owner);
    }else{
      const form=new FormData();form.append('receiver',receiver);form.append('file',file);
      if(reply?.id)form.append('replyToId',String(reply.id));
      const result=await api('/media/send',{method:'POST',body:form});
      if(!result.ok)throw Error(result.status===429?'20-file limit reached.':'Could not send this attachment. Use a supported image, audio, PDF or text file.');
      saved=await result.json();
    }
    if(state.me!==owner)return;
    if(!saved?.id)throw Error('Attachment send not confirmed. Check the chat before retrying.');
    messageArrived(saved);
    if(reply===state.reply&&receiver===state.activeChat)chooseReply(null,false);
  }catch(e){toast(e.name==='AbortError'?'Upload cancelled.':e.message,'error')}finally{uploading=false;by('attachBtn').disabled=false}
}
const urls=new Set();
by('mediaBox').onclose=()=>{by('viewer').replaceChildren();for(const url of urls)URL.revokeObjectURL(url);urls.clear()};
by('closeViewer').onclick=()=>by('mediaBox').close();
document.addEventListener('click',async e=>{
  const button=e.target.closest('[data-media]');if(!button)return;
  const viewer=by('mediaBox');
  viewer.dataset.mediaId=button.dataset.media;
  try{
    const result=await api('/media/'+button.dataset.media);
    if(result.status===404){syncChats();return toast('This attachment expired or was removed.')}
    if(!result.ok)throw Error();
    const blob=await result.blob();
    if(viewer.dataset.mediaId!==button.dataset.media||!button.isConnected)return;
    const url=URL.createObjectURL(blob);urls.add(url);
    const view=by('viewer');view.replaceChildren();
    if(/^image\/(jpeg|png|webp|gif)$/.test(blob.type)||blob.type.startsWith('audio/')){
      const child=document.createElement(blob.type.startsWith('image')?'img':'audio');
      child.controls=true;child.src=url;view.append(child);
    }
    const link=document.createElement('a');link.href=url;link.download=button.dataset.filename.replace(/[^\w .-]/g,'_');
    link.textContent='Download '+link.download;view.append(link);
    by('mediaBox').showModal();
  }catch{toast('Unable to open this attachment.','error')}
});
let recorder;
by('voiceBtn').onclick=async()=>{
  if(recorder?.state==='recording'){recorder.stop();return}
  const receiver=state.activeChat;let stream;
  try{
    if(!window.MediaRecorder)throw Error();
    stream=await navigator.mediaDevices.getUserMedia({audio:true});
    const chunks=[],rec=new MediaRecorder(stream,{audioBitsPerSecond:64000});recorder=rec;
    const btn=by('voiceBtn'),label=btn.innerHTML;
    btn.textContent='■';btn.classList.add('recording');btn.title=btn.ariaLabel='Stop and send voice note';resizeComposer();
    rec.ondataavailable=e=>chunks.push(e.data);
    rec.onstop=()=>{
      stream.getTracks().forEach(t=>t.stop());
      btn.innerHTML=label;btn.classList.remove('recording');btn.title=btn.ariaLabel='Record voice note';resizeComposer();
      const type=rec.mimeType.split(';')[0];
      if(receiver===state.activeChat)upload(new File(chunks,'Voice note.'+type.split('/')[1],{type}),receiver);
    };
    rec.start();toast('Recording · tap stop to send (max 30 seconds)');
    setTimeout(()=>{if(rec.state==='recording')rec.stop()},30000);
  }catch{stream?.getTracks().forEach(t=>t.stop());toast('Microphone unavailable. Attach an audio clip instead.','error')}
};

/* ---------------- NEW CHAT ---------------- */
/* Search conversations locally and look up new usernames through the API. */
let searchDebounce;
const userSearch=by('userSearchInput');
function showPage(page, fromHistory=false) {
  if(!fromHistory){screenHistory.go(page);return}
  const me=page==='me',searching=page==='search';
  if(!searching&&document.activeElement===userSearch)userSearch.blur();
  by('mePage').hidden=!me;
  by('chatsPage').hidden=me;
  by('searchHead').hidden=!searching;
  by('appTabs').hidden=searching;
  by('inboxTop').hidden=one('.section-head').hidden=searching;
  by('meTab').removeAttribute('aria-current');
  by('chatsTab').removeAttribute('aria-current');
  by(me?'meTab':'chatsTab').setAttribute('aria-current','page');
  clearTimeout(searchDebounce);
  userSearch.value='';
  by('peopleResults').hidden=true;
  by('userSearchResults').replaceChildren();
  renderChatList();
  one('.chatlist').scrollTop=0;
  if(searching)userSearch.focus({preventScroll:true});
}
by('chatsTab').onclick=by('closeNewChat').onclick=()=>showPage('chats');
by('meTab').onclick=()=>showPage('me');
by('newChatBtn').onclick=by('startChat').onclick=()=>showPage('search');
by('unreadFilter').onclick=()=>{
  unreadOnly=!unreadOnly;
  by('unreadFilter').setAttribute('aria-pressed',String(unreadOnly));
  by('listHeading').textContent=unreadOnly?'Unread':'Chats';
  renderChatList();
};
by('showDetails').onclick=()=>{
  if(!state.activeChat)return;
  renderRightPanel(state.activeChat);
  by('rightPanel').showModal();loadOlder(state.activeChat,'all');
};
by('closeDetails').onclick=()=>by('rightPanel').close();
userSearch.addEventListener('input',()=>{
  clearTimeout(searchDebounce);
  renderChatList();
  const kw=userSearch.value.trim();
  const box=by('userSearchResults');
  by('peopleResults').hidden=!kw;
  box.replaceChildren();
  if(!kw)return;
  box.innerHTML=skeletonRows(2);
  searchDebounce=setTimeout(()=>doUserSearch(kw),150);
});
async function doUserSearch(kw){
  const box=by('userSearchResults');
  try{
    const res=await api('/users/search?keyword='+encodeURIComponent(kw));
    if(!res.ok)throw Error();
    const users=await res.json();
    if(userSearch.value.trim()!==kw)return;
    box.replaceChildren();
    for(const u of users){
      if(u.username===state.me || state.conversations.some(c=>c.otherUser===u.username))continue;
      const row=document.createElement('div');
      row.className='result-item';row.role='button';row.tabIndex=0;row.dataset.user=u.username;
      row.innerHTML='<span class="avatar sm"></span><span class="result-name"></span>';
      rememberDisplayName(u.username,u.displayName);
      const name=displayNameFor(u.username);
      row.lastChild.textContent=name===u.username?name:name+' (@'+u.username+')';
      renderAvatar(row.firstChild,name);
      if(u.online)row.firstChild.insertAdjacentHTML('beforeend','<span class="online-dot"></span>');
      row.append(by('closeNewChat').firstElementChild.cloneNode(true));
      row.onclick=()=>openChat(u.username);
      box.append(row);
    }
    if(!box.childElementCount){
      if(chatListEl.childElementCount)by('peopleResults').hidden=true;
      else box.innerHTML='<div class="rp-empty">No matching users.</div>';
    }
  }catch{
    if(userSearch.value.trim()===kw)box.innerHTML='<div class="rp-empty">Search unavailable. Try again.</div>';
  }
}

/* Match the visible viewport without pinning the header to the physical display. */
const viewport=window.visualViewport;
let fitFrame;
function fitScreen(){
  if(!state.me || fitFrame)return;
  fitFrame=requestAnimationFrame(()=>{
    fitFrame=0;
    if(viewport && Math.abs(viewport.scale-1)>.02)return;
    const atEnd=nearBottom(), root=document.documentElement;
    const height=viewport?.height||innerHeight;
    root.style.setProperty('--screen-h',height+'px');
    root.style.setProperty('--screen-y',Math.max(0,viewport?.pageTop??window.scrollY)+'px');
    by('app').classList.toggle('keyboard',height<innerHeight-95);
    if(atEnd)thread.scrollTop=thread.scrollHeight;
    scheduleRead();
  });
}
window.addEventListener('resize',fitScreen);
window.addEventListener('pageshow',fitScreen);
viewport?.addEventListener('resize',fitScreen);
viewport?.addEventListener('scroll',fitScreen);
for(const event of ['focusin','focusout'])by('app').addEventListener(event,()=>{
  fitScreen();setTimeout(fitScreen,330);
});

/* ---------------- THEME ---------------- */
document.getElementById('themeToggle').onclick = ()=>{
  toggleTheme();
};

/* ---------------- COMMAND PALETTE ---------------- */
const cmdk = document.getElementById('cmdk');
const cmdActions = [
  {label:'New chat', kbd:'', run:()=>{ document.getElementById('newChatBtn').click(); }},
  {label:'Toggle dark / light mode', kbd:'', run:()=>{ document.getElementById('themeToggle').click(); }},
  {label:'Focus search', kbd:'', run:()=>{ by('newChatBtn').click(); }},
  {label:'Log out', kbd:'', run:()=>{ document.getElementById('logoutBtn').click(); }},
];
function renderCmdk(){
  document.getElementById('cmdkList').innerHTML = cmdActions.map((a,i)=>`<div class="cmdk-item" data-i="${i}">${a.label}</div>`).join('');
  document.querySelectorAll('.cmdk-item').forEach(el=>{
    el.onclick = ()=>{ cmdActions[+el.getAttribute('data-i')].run(); cmdk.classList.remove('shown'); };
  });
}
document.addEventListener('keydown', e=>{
  if(!state.me)return;
  if((e.key==='Enter'||e.key===' ')&&e.target.matches('[role="button"][data-user]')){
    e.preventDefault();e.target.click();return;
  }
  if((e.ctrlKey||e.metaKey) && e.key.toLowerCase()==='k'){
    e.preventDefault();
    renderCmdk();
    cmdk.classList.toggle('shown');
  }
  if(e.key==='Escape'&&!one('dialog[open]')){
    if(cmdk.classList.contains('shown'))cmdk.classList.remove('shown');
    else if(!by('plusMenu').hidden||!by('emojiMenu').hidden)hideExtras();
    else if(editing)by('cancelEdit').click();
    else if(state.reply)chooseReply(null);
    else if(!by('searchHead').hidden)showPage('chats');
    else if(!by('inlineSearch').hidden)by('findChat').click();
  }
});
cmdk.addEventListener('click', e=>{ if(e.target===cmdk) cmdk.classList.remove('shown'); });

/* A real, shallow browser history for in-app screens. Chats is the root;
 * all secondary screens share one entry so Back returns to Chats rather than
 * leaving the app or traversing a long series of previously opened contacts. */
function createScreenHistory(history, render) {
  const root=()=>({screen:'chats',peer:null});
  let account=null, backing=false;
  function decode(value){
    if(!value||value.connectChatScreen!==1||value.account!==account)return null;
    if(!['chats','me','search','chat'].includes(value.screen))return null;
    if(value.screen==='chat'&&(typeof value.peer!=='string'||!/^\w{4,20}$/.test(value.peer)))return null;
    return {screen:value.screen,peer:value.screen==='chat'?value.peer:null};
  }
  function write(method,route){
    history[method]({connectChatScreen:1,account,...route},'','/chat');
  }
  function resetRoot(){
    const route=root();backing=false;write('replaceState',route);render(route);
  }
  return {
    start(owner){
      account=owner;backing=false;
      const route=decode(history.state);
      if(route)render(route);else resetRoot();
    },
    go(screen, peer=null){
      if(!account||backing)return;
      const next=decode({connectChatScreen:1,account,screen,peer});
      if(!next)return;
      const current=decode(history.state)||root();
      if(current.screen===next.screen&&current.peer===next.peer){render(next);return}
      if(next.screen==='chats'){
        // The header back button and bottom Chats tab use the same real
        // Back operation as the browser, keeping Forward history consistent.
        backing=true;history.back();return;
      }
      write(current.screen==='chats'?'pushState':'replaceState',next);
      render(next);
    },
    pop(value){
      backing=false;
      const route=decode(value);
      if(!route)return false;
      render(route);return true;
    },
    resetRoot
  };
}
function renderScreenRoute(route){
  // Native dialogs can dismiss via system Back; don't retain an old overlay
  // when history itself changes (including after restoring from BFCache).
  all('dialog[open]').forEach(dialog=>dialog.close());
  cmdk.classList.remove('shown');
  if(route.screen==='chat'){void openChat(route.peer,true);return}
  if(state.activeChat)closeChat(true);
  showPage(route.screen,true);
}
const screenHistory=createScreenHistory(history,renderScreenRoute);
window.addEventListener('popstate',event=>{
  if(!state.me)return;
  if(screenHistory.pop(event.state))return;
  // Never restore someone else's former chat history after an account switch.
  // On an actual page outside /chat, let normal browser navigation proceed.
  if(location.pathname==='/chat')screenHistory.resetRoot();
  else location.reload();
});

/* init auth mode */
boot();
})();
