
(function(){
"use strict";
const API_BASE = ['localhost','127.0.0.1'].includes(location.hostname)?'http://127.0.0.1:8080':'https://connectchat-production.up.railway.app';
const by=id=>document.getElementById(id);
let refreshing;
function tryRefresh(){
  if(!refreshing)refreshing=refreshSession().finally(()=>refreshing=null);
  return refreshing;
}
/* ---------------- state ---------------- */
const state = {
  accessToken:null, refreshToken:null, me:null,
  conversations:[], activeChat:null, messages:Object.create(null), // messages[username] = array
  onlineUsers:new Set(), stomp:null, wsConnected:false,
  authMode:'login', guest:false, inChat:false, reply:null
};

/* ---------------- helpers ---------------- */
function initials(name){ return (name||'?').slice(0,2).toUpperCase(); }
function avatarColor(name){
  const colors=['#22C55E','#7C3AED','#0EA5E9','#4166FF','#F59E0B','#EF4444','#EC4899'];
  let h=0; for(const c of (name||'')) h = (h*31 + c.charCodeAt(0))>>>0;
  return colors[h % colors.length];
}
function avatarGradient(name){
  const color=avatarColor(name);
  return 'linear-gradient(135deg,'+color+','+(color==='#4166FF'?'#2940be':'#1e293b')+')';
}
function renderAvatar(el,name){
  el.textContent = initials(name);
  el.style.background=avatarGradient(name);
}
function toast(msg, type){
  const t = document.createElement('div');
  t.className = 'toast' + (type ? ' '+type : '');
  t.textContent = msg;
  document.getElementById('toasts').appendChild(t);
  setTimeout(()=>{ t.style.opacity='0'; t.style.transition='opacity .3s'; setTimeout(()=>t.remove(),300); }, 3500);
}
function fmtTime(iso){
  try{ const d = new Date(iso); return d.toLocaleTimeString([], {hour:'2-digit', minute:'2-digit'}); }catch(e){ return ''; }
}
function fmtDay(iso){
  const d = new Date(iso), today = new Date();
  const isToday = d.toDateString() === today.toDateString();
  const yest = new Date(today); yest.setDate(yest.getDate()-1);
  if(isToday) return 'Today';
  if(d.toDateString() === yest.toDateString()) return 'Yesterday';
  return d.toLocaleDateString([], {month:'short', day:'numeric', year:'numeric'});
}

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
  setBells(false);
  if(!state.guest)localStorage.removeItem(rememberedKey);
  state.me=null;state.accessToken=null;state.refreshToken=null;
  sessionStorage.removeItem(sessionKey);
  socket?.close();
  location.replace('/auth');
}
window.addEventListener('storage',e=>{
  if(e.key===rememberedKey && state.me && !state.guest && e.newValue!==e.oldValue)location.reload();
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
    state.accessToken=data.accessToken;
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
    state.guest=guest;state.me=username;state.accessToken=data.accessToken;state.refreshToken=data.refreshToken||null;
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
    const progress=document.createElement('p');
    progress.className='rp-empty';progress.style.marginTop='35vh';progress.textContent='Opening your chats…';
    document.body.append(progress);
    try{
      let res=old?.refreshToken&&!localStorage.getItem(rememberedKey)
        ?await device('upgrade',{refreshToken:old.refreshToken}):await device('restore');
      if(res.ok){
        const data=await res.json();
        if(!data.me||!data.accessToken)throw Error();
        progress.remove();state.me=data.me;state.accessToken=data.accessToken;enterApp();return;
      }
      if(res.status!==401)throw Error();
      sessionStorage.removeItem(sessionKey);localStorage.removeItem(rememberedKey);
      progress.remove();
    }catch{
      progress.textContent='Connection interrupted. Retrying…';
      setTimeout(()=>{progress.remove();boot()},4500);return;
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
  saveSession();history.replaceState(null,'','/chat');document.body.className='';
  by('home').hidden=true;by('authScreen').hidden=true;
  document.getElementById('authScreen').style.display='none';
  const app = document.getElementById('app');
  app.classList.add('shown');
  document.getElementById('meName').textContent = state.me;
  renderAvatar(document.getElementById('meAvatar'), state.me);
  loadConversations();
  restoreBells();
  connectWS();
  pollPresence();
  setInterval(pollPresence, 8000);
}

document.getElementById('logoutBtn').onclick=async()=>{
  try{
    const res=state.guest?await api('/auth/logout',{method:'POST',body:JSON.stringify({refreshToken:state.refreshToken})},false)
      :await device('logout');
    if(!res.ok&&res.status!==401)throw Error();
    leaveAccount();
  }catch{toast('Unable to sign out. Check your connection and retry.','error')}
};

/* ---------------- CONVERSATIONS ---------------- */
const chatListEl = document.getElementById('chatList');

async function loadConversations(){
  chatListEl.innerHTML = skeletonRows(5);
  try{
    const res = await api('/conversations');
    if(!res.ok) throw new Error('unauthorized');
    state.conversations = await res.json();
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
  const q = (document.getElementById('globalSearch').value||'').toLowerCase();
  const list = state.conversations.filter(c=> !q || c.otherUser.toLowerCase().includes(q)||(c.lastMessage||"").toLowerCase().includes(q));
  if(q&&!list.length){chatListEl.innerHTML='<div class="rp-empty" style="margin:12px">No matching conversations. Use New chat to find a username.</div>';return}
  if(list.length===0){ chatListEl.innerHTML = `<div class="rp-empty" style="margin:12px;">No conversations yet. Start one with “New chat”.</div>`; return; }
  chatListEl.innerHTML = list.map(c=>{
    const online = state.onlineUsers.has(c.otherUser);
    const active = state.activeChat === c.otherUser;
    return `<div role="button" tabindex="0" class="chat-item ${active?'active':''}" data-user="${escapeHtml(c.otherUser)}">
      <div class="avatar" data-avatar="${escapeHtml(c.otherUser)}">${online?'<div class="online-dot"></div>':''}</div>
      <div class="chat-item-body">
        <div class="chat-item-top">
          <span class="chat-item-name">${escapeHtml(c.otherUser)}</span>
          <span class="chat-item-time">${c.lastMessageTime?fmtTime(c.lastMessageTime):''}</span>
        </div>
        <div class="chat-item-top">
          <span class="chat-item-preview">${escapeHtml(previewText(c.lastMessage)||'')}</span>
          ${c.unreadCount?`<span class="unread-badge">${c.unreadCount}</span>`:''}
        </div>
      </div>
    </div>`;
  }).join('');
  chatListEl.querySelectorAll('[data-avatar]').forEach(el=> renderAvatarKeepChildren(el, el.getAttribute('data-avatar')));
  chatListEl.querySelectorAll('.chat-item').forEach(el=>{
    el.addEventListener('click', ()=> openChat(el.getAttribute('data-user')));
  });
}
function renderAvatarKeepChildren(el,name){
  const kids = el.innerHTML;
  el.textContent='';
  el.textContent=initials(name);
  el.insertAdjacentHTML('beforeend', kids);
  el.style.background=avatarGradient(name);
}
function escapeHtml(s){ return (s||'').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

document.getElementById('globalSearch').addEventListener('input', renderChatList);

/* ---------------- OPEN A CHAT ---------------- */
async function openChat(username){
  if(state.activeChat===username && displayedUser===username){syncChats();return}
  if(state.activeChat!==username){
    if(state.activeChat)changeView(null);chooseReply(null,false);
    msgInput.value='';msgInput.style.height='auto';by('findText').value='';
    by('inlineSearch').hidden=true;by('emojiMenu').hidden=true;by('typingRow').style.display='none';
    displayedUser=null;rows.clear();
  }
  state.activeChat=username;
  document.getElementById('emptyState').style.display='none';
  document.getElementById('chatPane').style.display='flex';
  document.getElementById('app').classList.add('mobile-chat-open');
  document.getElementById('headerName').textContent = username;
  renderAvatar(document.getElementById('headerAvatar'), username);
  updateHeaderStatus();
  renderChatList();
  renderRightPanel(username);
  if(state.messages[username]?.length)renderMessages({goToEnd:true});
  else thread.innerHTML=skeletonMessages();
  changeView(username);pollPresence();
  try{
    const res = await api('/messages/history?receiver='+encodeURIComponent(username));
    if(!res.ok) throw new Error('Could not load message history.');
    const msgs = await res.json();
    if(state.activeChat!==username)return;
    mergeHistory(username,msgs);
    renderMessages();
  }catch(e){
    if(state.activeChat!==username)return;
    if(state.messages[username]?.length){toast('Unable to sync. Showing saved chats.');return}
    thread.innerHTML='<div class="rp-empty">Could not load chat. <button id="reloadChat">Retry</button></div>';
    by('reloadChat').onclick=()=>openChat(username);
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
function updateHeaderStatus(){
  const online = state.onlineUsers.has(state.activeChat);
  const el = document.getElementById('headerStatus');
  el.textContent=state.inChat?'In this chat':online?'Online':'Offline';
  el.className='chat-header-status'+(online||state.inChat?' online':'');
  by('headerAvatar').classList.toggle('active',online||state.inChat);
}
document.getElementById('backBtn').onclick = ()=>{
  changeView(null);chooseReply(null,false);displayedUser=null;rows.clear();thread.replaceChildren();
  document.getElementById('app').classList.remove('mobile-chat-open');state.activeChat=null;by('chatPane').style.display='none';by('emptyState').style.display='flex';renderChatList();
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
  const original=m.replyToId?lookup.get(m.replyToId):null;
  const quote=original?'<button type="button" class="quote" data-source="'+original.id+'">'+quoteMarkup(original)+'</button>':'';
  row.innerHTML=`
    <div class="bubble">
      ${quote}<div class="text" dir="auto">${attachmentMarkup(m.content)}</div>
      <div class="meta">${fmtTime(m.timestamp)}
      ${out?'<span class="ticks" role="img"><svg aria-hidden="true" fill="none" viewBox="0 0 24 16" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M2 8l4 4 9-10"/><path class="second" d="M10 10l3 3L23 2"/></svg></span>':''}</div>
    </div>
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
    renderRightPanel(user);return;
  }
  const lookup=new Map(allMessages.map(m=>[m.id,m]));
  let day='',previous=null;
  for(const m of msgs){
    let row=rows.get(m.id);
    const date=fmtDay(m.timestamp);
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
      if(!sep){sep=document.createElement('div');sep.className='date-sep';sep.append(document.createElement('span'));row.before(sep)}
      if(sep.firstChild.textContent!==date)sep.firstChild.textContent=date;
    }else sep?.remove();
    day=date;previous=row;
    if(m.sender===state.me)setTicks(row,m.status||'SENT');
  }
  if(stick)thread.scrollTop=thread.scrollHeight;
  renderRightPanel(user);
  scheduleRead();
}
function appendMessage(msg,history,incoming){
  if(!rows.size || history.length<2 || lastFilter || displayedUser!==state.activeChat || history.at(-1)!==msg){
    renderMessages({animateId:msg.id,goToEnd:!incoming});
    return;
  }
  const stick=!incoming || nearBottom();
  const day=fmtDay(msg.timestamp);
  if(day!==fmtDay(history.at(-2).timestamp)){
    const sep=document.createElement('div');sep.className='date-sep';
    sep.append(document.createElement('span'));sep.firstChild.textContent=day;thread.append(sep);
  }
  const source=msg.replyToId?history.find(m=>m.id===msg.replyToId):null;
  const row=createRow(msg,new Map(source?[[source.id,source]]:[]),true);
  rows.set(msg.id,row);thread.append(row);
  if(!incoming)setTicks(row,msg.status||'SENT');
  if(stick)thread.scrollTop=thread.scrollHeight;
  if(mediaPattern.test(msg.content)||/https?:/.test(msg.content))renderRightPanel(state.activeChat);
  scheduleRead();
}
function mergeHistory(user,messages){
  const existing=state.messages[user]||[];
  const merged=new Map(existing.map(m=>[m.id,m]));
  for(const m of messages){
    const current=merged.get(m.id);
    if(current&&tickRanks[current.status]>tickRanks[m.status])m.status=current.status;
    merged.set(m.id,m);
  }
  state.messages[user]=[...merged.values()].sort((a,b)=>a.id-b.id);
}
function chooseReply(m,focus=true){
  const stick=nearBottom();
  state.reply=m||null;by('replyPreview').hidden=!m;
  by('replySource').innerHTML=m?quoteMarkup(m):'';
  if(focus)msgInput.focus({preventScroll:true});
  if(stick)thread.scrollTop=thread.scrollHeight;
}
function jumpTo(id){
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
let drag;
thread.addEventListener('pointerdown',e=>{
  const bubble=e.target.closest('.bubble');
  if(!bubble||!e.isPrimary||e.button!==0)return;
  const row=bubble.closest('.msg-row');
  drag={row,bubble,button:row.querySelector('.reply-btn'),id:e.pointerId,x:e.clientX,y:e.clientY,active:false};
});
thread.addEventListener('pointermove',e=>{
  if(!drag || drag.id!==e.pointerId)return;
  const dx=e.clientX-drag.x,dy=e.clientY-drag.y;
  if(!drag.active){
    if(Math.abs(dy)>8&&Math.abs(dy)>Math.abs(dx)){drag=null;return}
    if(Math.abs(dx)<9||Math.abs(dx)<1.35*Math.abs(dy))return;
    drag.direction=dx>0?1:-1;
    if(drag.direction<0&&!drag.row.classList.contains('out')){drag=null;return}
    drag.active=true;
    drag.bubble.setPointerCapture(e.pointerId);
    drag.row.classList.add('dragging');
    drag.button.style.left=drag.direction>0?(drag.bubble.offsetLeft+'px'):'auto';
    drag.button.style.right=drag.direction<0?'0':'auto';
    getSelection()?.removeAllRanges();
  }
  const distance=Math.max(0,dx*drag.direction);
  const amount=Math.min(84,Math.min(60,distance)+Math.max(0,distance-60)*.2);
  drag.bubble.style.transform='translateX('+(amount*drag.direction)+'px)';
  drag.button.style.opacity=Math.min(1,amount/50);
  drag.button.style.transform='scale('+(.5+.5*Math.min(1,amount/54))+')';
  drag.row.classList.toggle('ready',amount>=52);
});
function endSwipe(e){
  if(!drag||e.pointerId!==drag.id||(e.type==='lostpointercapture'&&e.target!==drag.bubble))return;
  const {row,bubble,button,active}=drag;drag=null;
  if(!active)return;
  const ready=row.classList.contains('ready');
  row.classList.remove('dragging','ready');button.removeAttribute('style');bubble.style.transform='';
  row.classList.add('released');setTimeout(()=>row.classList.remove('released'),210);
  if(e.type==='pointerup'&&ready&&row.isConnected)replyToRow(row);
}
for(const event of ['pointerup','pointercancel','lostpointercapture'])document.addEventListener(event,endSwipe);
thread.addEventListener('scroll',scheduleRead,{passive:true});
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
async function pollPresence(){
  try{
    const res = await api('/users/online');
    if(res.ok){
      const list = await res.json();
      const online = new Set(list);
      if (online.size===state.onlineUsers.size && list.every(name=>state.onlineUsers.has(name)))return;
      state.onlineUsers=online;
      // Presence updates should preserve focus, scroll position and pending clicks.
      chatListEl.querySelectorAll('[data-avatar]').forEach(avatar=>{
        const dot=avatar.querySelector('.online-dot');
        if(online.has(avatar.dataset.avatar)){
          if(!dot){
            const badge=document.createElement('div');
            badge.className='online-dot';avatar.append(badge);
          }
        }else dot?.remove();
      });
      if(state.activeChat){
        updateHeaderStatus();
        const panel=by('rpContent').querySelector('.status');
        if(panel){
          const available=online.has(state.activeChat);
          panel.textContent=available?'Online':'Offline';
          panel.style.color=available?'var(--success)':'var(--text-2)';
        }
      }
    }
  }catch(e){ /* silent - presence is best-effort */ }
}

/* ---------------- SEND MESSAGE ---------------- */
const msgInput = document.getElementById('msgInput');
const sendBtn = document.getElementById('sendBtn');

msgInput.addEventListener('input', ()=>{
  const stick=nearBottom();
  msgInput.style.height='auto';
  msgInput.style.height = Math.min(msgInput.scrollHeight,120)+'px';
  if(stick)thread.scrollTop=thread.scrollHeight;
});
msgInput.addEventListener('keydown', e=>{
  if(e.key==='Enter' && !e.isComposing && !e.shiftKey){ e.preventDefault(); sendCurrentMessage(); }
});
sendBtn.onclick = sendCurrentMessage;

const mediaPattern=/^attachment:([0-9a-f]{8}-[0-9a-f-]{27}):(.+)$/;
function attachmentMarkup(content) {
  const match=mediaPattern.exec(content||'');
  return match?`<button class="download" data-media="${match[1]}">↧ ${escapeHtml(match[2])}</button>`:escapeHtml(content);
}
function previewText(content){return mediaPattern.test(content)?'Attachment · '+content.split(':').slice(2).join(':'):content}
function renderRightPanel(username){
  const el=by('rpContent'),online=state.onlineUsers.has(username),msgs=state.messages[username]||[];
  const media=msgs.filter(m=>mediaPattern.test(m.content)).reverse().slice(0,12);
  const links=msgs.flatMap(m=>m.content.match(/https?:\/\/[^\s<>"']+/ig)||[]).reverse().slice(0,10);
  el.innerHTML=`<div class="rp-center"><div class="avatar lg" id="rpAvatar"></div>
      <h3>${escapeHtml(username)}</h3><div class="status" style="color:${online?'var(--success)':'var(--text-2)'}">${online?'Online':'Offline'}</div></div>
    <div class="rp-section"><h4>Shared files and media</h4><div class="rp-empty">${media.length?media.map(m=>attachmentMarkup(m.content)).join('<br>'):'No shared media yet.'}</div></div>
    <div class="rp-section"><h4>Shared links</h4><div class="rp-empty">${links.length?links.map(url=>'<a href="'+escapeHtml(url)+'" target="_blank" rel="noreferrer noopener">'+escapeHtml(url)+'</a>').join('<br>'):'No links shared yet.'}</div></div>`;
  renderAvatar(by('rpAvatar'), username);
}
function messageArrived(msg){
  const incoming=msg.sender!==state.me;
  const user=incoming?msg.sender:msg.receiver;
  const open=state.activeChat===user,arr=state.messages[user]??=[];
  if(arr.some(m=>m.id===msg.id))return;
  arr.push(msg);
  if(arr.length>1 && arr.at(-2).id>msg.id)arr.sort((a,b)=>a.id-b.id);
  const idx=state.conversations.findIndex(c=>c.otherUser===user);
  const c=idx>=0?state.conversations.splice(idx,1)[0]:{otherUser:user,unreadCount:0};
  c.lastMessage=msg.content;c.lastMessageTime=msg.timestamp;
  if(incoming)c.unreadCount++;
  state.conversations.unshift(c);renderChatList();
  if(open){
    if(incoming)by('typingRow').style.display='none';
    appendMessage(msg,arr,incoming);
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
  bellSetting.setAttribute('aria-pressed',String(value));
  bellSetting.title=value?'Mute bell sounds':'Enable bell sounds';
  bellPlayer.allow(value);
}
function restoreBells(){
  let allow=false;
  try{allow=localStorage.getItem('connect-bells:'+state.me)==='yes'}catch{}
  setBells(allow);
}
bellSetting.onclick=()=>{
  setBells(!allowBells);
  try{localStorage.setItem('connect-bells:'+state.me,allowBells?'yes':'no')}catch{}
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
      if(!c.unreadCount)chatListEl.querySelector('[data-user="'+CSS.escape(user)+'"] .unread-badge')?.remove();
    }
  }catch{}finally{
    reading.delete(user);
    if(ok)scheduleRead();else setTimeout(scheduleRead,4000);
  }
}
let peekExpiry;
function setHere(here){
  clearTimeout(peekExpiry);
  if(here)peekExpiry=setTimeout(()=>setHere(false),35000);
  if(here===state.inChat)return;
  if(here)state.onlineUsers.add(state.activeChat);
  state.inChat=here;by('peek').classList.toggle('here',here);updateHeaderStatus();
}
function changeView(user){
  if(!user || document.hidden)setHere(false);
  transmit('viewing',{receiver:document.hidden?null:user});
}
setInterval(()=>{if(!document.hidden&&state.activeChat)changeView(state.activeChat)},12000);
window.addEventListener('pagehide',()=>changeView(null));
window.addEventListener('pageshow',e=>{if(e.persisted)location.reload()});
function applyReceipt(receipt){
  const {receiver:user,throughId,status='READ'}=receipt;
  for(const m of state.messages[user]||[]){
    if(m.sender!==state.me || (throughId!=null && m.id>throughId) || tickRanks[m.status]>=tickRanks[status])continue;
    m.status=status;
    const row=user===displayedUser&&rows.get(m.id);
    if(row)setTicks(row,status);
  }
}
function connectWS(){
  if(!state.me||socket?.readyState===WebSocket.CONNECTING||socket?.readyState===WebSocket.OPEN)return;
  const url=new URL(API_BASE);
  socket=new WebSocket(API_BASE.replace(/^http/,'ws')+'/ws-native',['v12.stomp']);
  let buffer='';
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
        clearTimeout(deadline);state.wsConnected=true;
        ['messages','read-receipts','typing','viewing','bell'].forEach((name,i)=>frame('SUBSCRIBE',{id:'sub-'+i,destination:'/user/queue/'+name,ack:'auto'}));
        by('connBanner').classList.remove('shown');
        one('.who .status').textContent='Online';
        bellButton.disabled=false;
        if(bellPlayer.ready())transmit('bell-ready',{enabled:true});
        transmit('inbox',{});
        changeView(state.activeChat);
        if(tries||state.activeChat)syncChats();
        tries=0;pollPresence();
      }else if(packet.startsWith('MESSAGE')){
        const msg=JSON.parse(packet.slice(packet.indexOf('\n\n')+2));
        if(head.split('\n').includes('subscription:sub-4')){
          bellPlayer.receive(msg);
        }else if(head.includes('subscription:sub-2')){
          if(msg.sender===state.activeChat){
            by('typingName').textContent=msg.sender;by('typingRow').style.display='flex';
            clearTimeout(typingTimer);typingTimer=setTimeout(()=>by('typingRow').style.display='none',2300);
          }
        }else if(head.includes('subscription:sub-1')){
          applyReceipt(msg);
        }else if(head.includes('subscription:sub-3')){
          if(msg.sender===state.activeChat&&!document.hidden)setHere(!!msg.active);
        }else messageArrived(msg);
      }else if(packet.startsWith('ERROR'))ws.close();
    }
  };
  ws.onclose=()=>{
    clearTimeout(deadline);if(socket!==ws)return;
    bellButton.disabled=true;
    state.wsConnected=false;setHere(false);if(!state.me)return;
    by('connBanner').classList.add('shown');one('.who .status').textContent='Reconnecting';
    clearTimeout(reconnectTimer);
    reconnectTimer=setTimeout(connectWS,Math.min(30000,1500*2**Math.min(5,tries++)));
  };
}
let syncing=false;
async function syncChats(){
  if(!state.me||syncing||document.hidden)return;
  syncing=true;
  try{
    const r=await api('/conversations');
    if(!r.ok)return;
    state.conversations=await r.json();renderChatList();
    const user=state.activeChat;if(!user)return;
    const hist=await api('/messages/history?receiver='+encodeURIComponent(user));
    if(!hist.ok||user!==state.activeChat)return;
    const messages=await hist.json();
    if(user===state.activeChat&&JSON.stringify(state.messages[user])!==JSON.stringify(messages)){
      mergeHistory(user,messages);renderMessages();
    }
  }catch{}finally{syncing=false}
}
setInterval(()=>{if(!state.wsConnected)syncChats()},5000);
document.addEventListener('visibilitychange',()=>{
  if(!state.me)return;
  changeView(state.activeChat);
  if(!document.hidden){connectWS();syncChats();scheduleRead()}
});
window.addEventListener('online',()=>{if(state.me){connectWS();syncChats();pollPresence()}});
async function sendBody(content,receiver,reply=null){
  if(!content||!receiver)return false;
  try{
    const payload={receiver,content,replyToId:reply?.id||null};
    const lastId=state.messages[receiver]?.at(-1)?.id||0;
    if(transmit('private-message',payload)){
      setTimeout(()=>{if(!state.messages[receiver]?.some(m=>m.id>lastId&&m.sender===state.me&&m.content===content))syncChats()},2800);
    }else{
      const res=await api('/messages',{method:'POST',body:JSON.stringify(payload)});
      if(!res.ok)throw Error();
      messageArrived(await res.json());
    }
    return true;
  }catch{toast('Could not send your message. Try again.','error');return false}
}
async function sendCurrentMessage(){
  const message=msgInput.value,receiver=state.activeChat;
  if(!message.trim()||sendBtn.disabled)return;
  sendBtn.disabled=true;
  const reply=state.reply;
  if(await sendBody(message.trim(),receiver,reply)&&msgInput.value===message&&receiver===state.activeChat){
    if(state.reply===reply)chooseReply(null,false);
    msgInput.value='';msgInput.style.height='auto';by('emojiMenu').hidden=true;
  }
  sendBtn.disabled=false;
  if(state.activeChat===receiver)msgInput.focus({preventScroll:true});
}
msgInput.addEventListener('input',()=>{
  if(state.activeChat&&Date.now()-lastTyped>1100){transmit('typing',{receiver:state.activeChat});lastTyped=Date.now()}
});
by('findChat').onclick=()=>{
  const el=by('inlineSearch');el.hidden=!el.hidden;by('findText').value='';renderMessages();
  if(!el.hidden)by('findText').focus();
};
by('findText').oninput=renderMessages;
by('emojiBtn').onclick=()=>by('emojiMenu').hidden=!by('emojiMenu').hidden;
for(const emoji of ['😀','😊','😂','😍','😎','🤔','👍','🙌','🎉','❤️','🚀','✨']){
  const button=document.createElement('button');button.textContent=emoji;
  button.onclick=()=>{
    if(msgInput.value.length+emoji.length<=1000)msgInput.setRangeText(emoji,msgInput.selectionStart,msgInput.selectionEnd,'end');
    msgInput.focus();by('emojiMenu').hidden=true;
  };
  by('emojiMenu').append(button);
}
by('attachBtn').onclick=()=>by('filePicker').click();
by('filePicker').onchange=e=>{const file=e.target.files[0];if(file)upload(file,state.activeChat);e.target.value=''};
async function upload(file,receiver){
  if(!receiver)return;
  if(file.size>900000||!file.size)return toast('Choose a nonempty file up to 900 KB.','error');
  const reply=state.reply;
  const form=new FormData();form.append('receiver',receiver);form.append('file',file);
  by('attachBtn').disabled=true;
  try{
    const result=await api('/media',{method:'POST',body:form});
    if(!result.ok)throw Error(result.status===429?'Upload limit reached.':'Use a supported image, audio, PDF or text file.');
    const {id}=await result.json();
    const sent=await sendBody('attachment:'+id+':'+file.name.replace(/[\r\n]/g,' ').slice(0,100),receiver,reply);
    if(sent&&reply===state.reply&&receiver===state.activeChat)chooseReply(null,false);
  }catch(e){toast(e.message,'error')}finally{by('attachBtn').disabled=false}
}
const urls=new Set();
by('mediaBox').onclose=()=>{by('viewer').replaceChildren();for(const url of urls)URL.revokeObjectURL(url);urls.clear()};
by('closeViewer').onclick=()=>by('mediaBox').close();
document.addEventListener('click',async e=>{
  const button=e.target.closest('[data-media]');if(!button)return;
  try{
    const result=await api('/media/'+button.dataset.media);if(!result.ok)throw Error();
    const blob=await result.blob(),url=URL.createObjectURL(blob);urls.add(url);
    const view=by('viewer');view.replaceChildren();
    if(/^image\/(jpeg|png|webp|gif)$/.test(blob.type)||blob.type.startsWith('audio/')){
      const child=document.createElement(blob.type.startsWith('image')?'img':'audio');
      child.controls=true;child.src=url;view.append(child);
    }
    const link=document.createElement('a');link.href=url;link.download=button.textContent.slice(2).replace(/[^\w .-]/g,'_');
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
    btn.textContent='■';btn.style.color='#ff686e';btn.title='Stop and send voice note';
    rec.ondataavailable=e=>chunks.push(e.data);
    rec.onstop=()=>{
      stream.getTracks().forEach(t=>t.stop());
      btn.innerHTML=label;btn.style.color='';btn.title='Record voice note';
      const type=rec.mimeType.split(';')[0];
      if(receiver===state.activeChat)upload(new File(chunks,'Voice note.'+type.split('/')[1],{type}),receiver);
    };
    rec.start();toast('Recording · tap stop to send (max 30 seconds)');
    setTimeout(()=>{if(rec.state==='recording')rec.stop()},30000);
  }catch{stream?.getTracks().forEach(t=>t.stop());toast('Microphone unavailable. Attach an audio clip instead.','error')}
};

/* ---------------- NEW CHAT ---------------- */
const newChatOverlay = document.getElementById('newChatOverlay');
document.getElementById('newChatBtn').onclick = ()=>{ newChatOverlay.classList.add('shown'); document.getElementById('userSearchInput').value=''; document.getElementById('userSearchResults').innerHTML=''; document.getElementById('userSearchInput').focus(); };
document.getElementById('closeNewChat').onclick = ()=> newChatOverlay.classList.remove('shown');
newChatOverlay.addEventListener('click', e=>{ if(e.target===newChatOverlay) newChatOverlay.classList.remove('shown'); });

let searchDebounce;
document.getElementById('userSearchInput').addEventListener('input', e=>{
  clearTimeout(searchDebounce);
  const kw = e.target.value.trim();
  if(!kw){ document.getElementById('userSearchResults').innerHTML=''; return; }
  searchDebounce = setTimeout(()=>doUserSearch(kw), 250);
});
async function doUserSearch(kw){
  const box = document.getElementById('userSearchResults');
  box.innerHTML = skeletonRows(3);
  try{
    const res = await api('/users/search?keyword='+encodeURIComponent(kw));
    if(!res.ok)throw Error('Please retry in a moment.');
    const users = await res.json();
    if(by('userSearchInput').value.trim()!==kw)return;
    if(users.length===0){ box.innerHTML = `<div class="rp-empty">No users found.</div>`; return; }
    box.innerHTML = users.map(u=>`<div role="button" tabindex="0" class="result-item" data-user="${escapeHtml(u.username)}">
      <div class="avatar sm" data-avatar="${escapeHtml(u.username)}"></div>
      <div style="flex:1;">${escapeHtml(u.username)}</div>
      ${u.online?'<span class="online-dot" style="position:static;border:none;"></span>':''}
    </div>`).join('');
    box.querySelectorAll('[data-avatar]').forEach(el=>renderAvatar(el, el.getAttribute('data-avatar')));
    box.querySelectorAll('.result-item').forEach(el=>{
      el.onclick = ()=>{ newChatOverlay.classList.remove('shown'); openChat(el.getAttribute('data-user')); };
    });
  }catch(e){
    box.innerHTML = `<div class="rp-empty">Search failed. ${escapeHtml(e.message||'')}</div>`;
  }
}

/* ---------------- THEME ---------------- */
document.getElementById('themeToggle').onclick = ()=>{
  toggleTheme();
};

/* ---------------- COMMAND PALETTE ---------------- */
const cmdk = document.getElementById('cmdk');
const cmdActions = [
  {label:'New chat', kbd:'', run:()=>{ document.getElementById('newChatBtn').click(); }},
  {label:'Toggle dark / light mode', kbd:'', run:()=>{ document.getElementById('themeToggle').click(); }},
  {label:'Focus search', kbd:'', run:()=>{ document.getElementById('globalSearch').focus(); }},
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
  if(e.key==='Escape'){ if(state.reply)chooseReply(null);cmdk.classList.remove('shown'); newChatOverlay.classList.remove('shown'); }
});
cmdk.addEventListener('click', e=>{ if(e.target===cmdk) cmdk.classList.remove('shown'); });

/* init auth mode */
boot();
})();
