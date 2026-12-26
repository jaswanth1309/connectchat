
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
  authMode:'login'
};

/* ---------------- helpers ---------------- */
function initials(name){ return (name||'?').slice(0,2).toUpperCase(); }
function avatarColor(name){
  const colors=['#2563EB','#7C3AED','#0EA5E9','#22C55E','#F59E0B','#EF4444','#EC4899'];
  let h=0; for(const c of (name||'')) h = (h*31 + c.charCodeAt(0))>>>0;
  return colors[h % colors.length];
}
function renderAvatar(el,name){
  el.textContent = initials(name);
  el.style.background = `linear-gradient(135deg, ${avatarColor(name)}, #1e293b)`;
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
  let res;
  try{
    res = await fetch(API_BASE+path, Object.assign({}, opts, {headers}));
  }catch(e){
    throw new Error('Could not reach the backend at '+API_BASE+'. Check that it is running and reachable from your browser.');
  }
  if(res.status === 401 && retry && state.refreshToken){
    const ok = await tryRefresh();
    if(ok)return api(path, opts, false);
    if(state.me&&res.status===401){sessionStorage.removeItem(sessionKey);location.replace('/auth')}
  }
  return res;
}
async function refreshSession(){
  try{
    const res = await fetch(API_BASE+'/auth/refresh', {
      method:'POST', headers:{'Content-Type':'application/json'},
      body: JSON.stringify({refreshToken: state.refreshToken})
    });
    if(!res.ok) return false;
    const data = await res.json();
    if(data.accessToken){ state.accessToken = data.accessToken; if(data.refreshToken) state.refreshToken = data.refreshToken; saveSession();return true; }
    return false;
  }catch(e){ return false; }
}

/* ---------------- AUTH ---------------- */

const one=s=>document.querySelector(s);
const all=s=>document.querySelectorAll(s);
const sessionKey='cc-session-v1';
function saveSession(){
  sessionStorage.setItem(sessionKey,JSON.stringify({accessToken:state.accessToken, refreshToken:state.refreshToken, me:state.me}));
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
    const res=await api('/auth/login',opts,false);
    if(!res.ok)throw Error('Could not sign in. Check your username and password.');
    const data=await res.json();
    if(!data.accessToken || !data.refreshToken)throw Error('No session returned. Please retry.');
    state.me=username;state.accessToken=data.accessToken;state.refreshToken=data.refreshToken;
    by('authPassword').value='';
    enterApp();
  }catch(error){by('authError').textContent=error.message;by('authError').style.display='block'}
  finally{btn.innerHTML=label;by('guest').disabled=by('authSubmit').disabled=false}
}
by('authForm').onsubmit=e=>{e.preventDefault();authenticate()};
by('guest').onclick=()=>authenticate(true);
function boot(){
  const path=location.pathname;
  if(!['/auth','/register','/chat'].includes(path)){
    document.body.className='landing';by('home').hidden=false;
    if(location.hash)by(location.hash.slice(1))?.scrollIntoView();
    return;
  }
  let session;
  try{session=JSON.parse(sessionStorage.getItem(sessionKey))}catch{}
  if(session?.me&&session?.accessToken&&session?.refreshToken){
    state.me=session.me;state.accessToken=session.accessToken;state.refreshToken=session.refreshToken;enterApp();
  }else{
    document.body.className='account';by('authScreen').hidden=false;setAuthMode(path==='/register'?'register':'login');
  }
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
  connectWS();
  pollPresence();
  setInterval(pollPresence, 8000);
}

document.getElementById('logoutBtn').onclick = async ()=>{
  try{ await api('/auth/logout', {method:'POST', body: JSON.stringify({refreshToken: state.refreshToken})}); }catch(e){}
  state.me=null;socket?.close();sessionStorage.removeItem(sessionKey);location.replace('/auth');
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
  el.style.background = `linear-gradient(135deg, ${avatarColor(name)}, #1e293b)`;
}
function escapeHtml(s){ return (s||'').replace(/[&<>"']/g, c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c])); }

document.getElementById('globalSearch').addEventListener('input', renderChatList);

/* ---------------- OPEN A CHAT ---------------- */
async function openChat(username){
  if(state.activeChat!==username){msgInput.value='';by('findText').value='';by('inlineSearch').hidden=true;by('emojiMenu').hidden=true;by('typingRow').style.display='none'}
  state.activeChat=username;
  document.getElementById('emptyState').style.display='none';
  document.getElementById('chatPane').style.display='flex';
  document.getElementById('app').classList.add('mobile-chat-open');
  document.getElementById('headerName').textContent = username;
  renderAvatar(document.getElementById('headerAvatar'), username);
  updateHeaderStatus();
  renderChatList();
  renderRightPanel(username);
  document.getElementById('messages').innerHTML = skeletonMessages();
  try{
    const res = await api('/messages/history?receiver='+encodeURIComponent(username));
    if(!res.ok) throw new Error('Could not load message history.');
    const msgs = await res.json();
    if(state.activeChat!==username)return;
    const ids=new Set(msgs.map(m=>m.id));
    const arrived=(state.messages[username]||[]).filter(m=>!ids.has(m.id));
    state.messages[username]=msgs.concat(arrived);
    sendRead(username);
    renderMessages();
  }catch(e){
    document.getElementById('messages').innerHTML = `<div class="rp-empty">${escapeHtml(e.message)}</div>`;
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
  el.textContent = online ? 'Online' : 'Offline';
  el.className = 'chat-header-status' + (online ? ' online' : '');
}
document.getElementById('backBtn').onclick = ()=>{
  document.getElementById('app').classList.remove('mobile-chat-open');state.activeChat=null;by('chatPane').style.display='none';by('emptyState').style.display='flex';renderChatList();
};

/* ---------------- RENDER MESSAGES ---------------- */
function statusTicks(status){
  if(status==='READ') return `<span class="ticks" style="color:#93C5FD;">✓✓</span>`;
  if(status==='DELIVERED') return `<span class="ticks">✓✓</span>`;
  return `<span class="ticks">✓</span>`;
}
function renderMessages(){
  const box = document.getElementById('messages');
  if(!state.activeChat)return;
  renderRightPanel(state.activeChat);
  const q=by('findText').value.trim().toLowerCase();
  const msgs=(state.messages[state.activeChat]||[]).filter(m=>m.content.toLowerCase().includes(q));
  if(q&&!msgs.length){box.innerHTML='<div class="rp-empty">No matching messages.</div>';return}
  if(msgs.length===0){ box.innerHTML = `<div class="rp-empty" style="margin:auto;">No messages yet — say hello 👋</div>`; return; }
  let html=''; let lastDay=null;
  msgs.forEach(m=>{
    const day = fmtDay(m.timestamp);
    if(day !== lastDay){ html += `<div class="date-sep"><span>${day}</span></div>`; lastDay = day; }
    const out = m.sender === state.me;
    html += `<div class="msg-row ${out?'out':'in'}">
      <div class="bubble">
        <div class="text">${attachmentMarkup(m.content)}</div>
        <div class="meta">${fmtTime(m.timestamp)} ${out?statusTicks(m.status):''}</div>
      </div>
    </div>`;
  });
  box.innerHTML = html;
  box.scrollTop = box.scrollHeight;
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
  msgInput.style.height='auto';
  msgInput.style.height = Math.min(msgInput.scrollHeight,120)+'px';
});
msgInput.addEventListener('keydown', e=>{
  if(e.key==='Enter' && !e.shiftKey){ e.preventDefault(); sendCurrentMessage(); }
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
  const idx=state.conversations.findIndex(c=>c.otherUser===user);
  const c=idx>=0?state.conversations.splice(idx,1)[0]:{otherUser:user,unreadCount:0};
  c.lastMessage=msg.content;c.lastMessageTime=msg.timestamp;
  if(incoming&&!open)c.unreadCount++;
  state.conversations.unshift(c);renderChatList();
  if(open){
    by('typingRow').style.display='none';renderMessages();
    if(incoming)sendRead(user);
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
function sendRead(username){
  if(!username||document.hidden)return;
  const c=state.conversations.find(c=>c.otherUser===username);
  if(c)c.unreadCount=0;
  renderChatList();
  if(!transmit('read-messages',{sender:username}))api('/messages/read',{method:'POST',body:JSON.stringify({sender:username})}).catch(()=>{});
}
function connectWS(){
  if(!state.me||socket?.readyState===WebSocket.CONNECTING||socket?.readyState===WebSocket.OPEN)return;
  const url=new URL(API_BASE);
  socket=new WebSocket(API_BASE.replace(/^http/,'ws')+'/ws-native',['v12.stomp']);
  let buffer='';
  const ws=socket,deadline=setTimeout(()=>{if(!state.wsConnected)ws.close()},12000);
  ws.onopen=()=>frame('CONNECT',{'accept-version':'1.2',host:url.host,'heart-beat':'0,0',Authorization:'Bearer '+state.accessToken});
  ws.onmessage=e=>{
    buffer+=e.data;
    let end;
    while((end=buffer.indexOf('\0'))>=0){
      const packet=buffer.slice(0,end).replace(/\r/g,'').trimStart();buffer=buffer.slice(end+1);
      const head=packet.slice(0,packet.indexOf('\n\n'));
      if(packet.startsWith('CONNECTED')){
        clearTimeout(deadline);state.wsConnected=true;
        ['messages','read-receipts','typing'].forEach((name,i)=>frame('SUBSCRIBE',{id:'sub-'+i,destination:'/user/queue/'+name,ack:'auto'}));
        by('connBanner').classList.remove('shown');
        one('.who .status').textContent='Online';
        if(tries)syncChats();
        tries=0;pollPresence();
      }else if(packet.startsWith('MESSAGE')){
        const msg=JSON.parse(packet.slice(packet.indexOf('\n\n')+2));
        if(head.includes('subscription:sub-2')){
          if(msg.sender===state.activeChat){
            by('typingName').textContent=msg.sender;by('typingRow').style.display='flex';
            clearTimeout(typingTimer);typingTimer=setTimeout(()=>by('typingRow').style.display='none',2300);
          }
        }else if(head.includes('subscription:sub-1')){
          for(const m of state.messages[msg.receiver]||[])if(m.sender===state.me)m.status='READ';
          if(state.activeChat===msg.receiver)renderMessages();
        }else messageArrived(msg);
      }else if(packet.startsWith('ERROR'))ws.close();
    }
  };
  ws.onclose=()=>{
    clearTimeout(deadline);state.wsConnected=false;if(!state.me)return;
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
      state.messages[user]=messages;renderMessages();
      if(messages.some(m=>m.receiver===state.me&&m.status!=='READ'))sendRead(user);
    }
  }catch{}finally{syncing=false}
}
setInterval(()=>{if(!state.wsConnected)syncChats()},5000);
document.addEventListener('visibilitychange',()=>{if(!document.hidden&&state.activeChat){sendRead(state.activeChat);syncChats()}});
async function sendBody(content,receiver){
  if(!content||!receiver)return false;
  try{
    if(transmit('private-message',{receiver,content})){
      setTimeout(()=>{if(!state.messages[receiver]?.some(m=>m.sender===state.me&&m.content===content))syncChats()},2800);
    }else{
      const res=await api('/messages',{method:'POST',body:JSON.stringify({receiver,content})});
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
  if(await sendBody(message.trim(),receiver)&&msgInput.value===message&&receiver===state.activeChat){
    msgInput.value='';msgInput.style.height='auto';by('emojiMenu').hidden=true;
  }
  sendBtn.disabled=false;msgInput.focus();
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
  const form=new FormData();form.append('receiver',receiver);form.append('file',file);
  by('attachBtn').disabled=true;
  try{
    const result=await api('/media',{method:'POST',body:form});
    if(!result.ok)throw Error(result.status===429?'Upload limit reached.':'Use a supported image, audio, PDF or text file.');
    const {id}=await result.json();
    await sendBody('attachment:'+id+':'+file.name.replace(/[\r\n]/g,' ').slice(0,100),receiver);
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
  if(e.key==='Escape'){ cmdk.classList.remove('shown'); newChatOverlay.classList.remove('shown'); }
});
cmdk.addEventListener('click', e=>{ if(e.target===cmdk) cmdk.classList.remove('shown'); });

/* init auth mode */
boot();
})();
