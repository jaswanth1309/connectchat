/* Only background bells; no caching, network interception or private message data. */
self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('push', event => {
  let data;
  try { data=event.data?.json(); } catch { return; }
  if(data?.type!=='bell')return;
  event.waitUntil(self.registration.showNotification('Connect', {
    body:'Nenu Vacheysaa....',
    tag:'connect-bell',
    renotify:true,
    icon:'/logo.svg',
    badge:'/logo.svg',
    data:{path:'/chat'}
  }));
});
self.addEventListener('notificationclick', event => {
  event.notification.close();
  event.waitUntil((async()=>{
    const windows=await self.clients.matchAll({type:'window',includeUncontrolled:true});
    const chat=windows.find(c=>new URL(c.url).origin===self.location.origin && new URL(c.url).pathname==='/chat');
    if(chat)return chat.focus();
    return self.clients.openWindow('/chat');
  })());
});
