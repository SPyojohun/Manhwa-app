/* Manhwa Library — Service Worker
   What it does:
   1. Offline shell. NETWORK-FIRST for the app's own files (a new deploy shows up right away), cache only when offline.
   2. Background notifications from Periodic Sync (Chrome/Edge on Android, installed app only; the browser decides WHEN it wakes
      us, so this is best effort): the 4-hourly recommendation (sendRecommendation) and the evening "not read today" reminder
      (sendEvening). Both read IndexedDB directly (same db/keys as script.js: idbGet below) and never notify while a window
      of the app is visible (the page shows its own banner/window instead).
   3. Notification clicks: tapping a recommendation opens the app WITH the recommendation window (never the manhwa link);
      "ไว้ก่อนน้า" sends a cute reply.
   Shared code: importScripts('recommend.js', 'updates.js') — recommend.js = pure logic, updates.js = version + change log.
   The cache is named after the app version, so a release (new entry at the top of updates.js) renames the cache and purges old ones.
   No server exists: nothing can be pushed to users, only scheduled on their own device. */
importScripts('recommend.js', 'updates.js');
const CACHE = 'manhwa-v' + self.ManhwaUpdates.VERSION;     // e.g. manhwa-v7.3.0 — edit updates.js, not this line
const ASSETS = [
  './',
  './index.html',
  './style.css',
  './script.js',
  './qr.js',
  './recommend.js',
  './updates.js',
  './manifest.json',
  './icons/icon-192.png',
  './icons/icon-512.png',
  './icons/favicon.png',
  './icons/placeholder.svg'
];
self.addEventListener('install', e=>{
  e.waitUntil(
    caches.open(CACHE)
      .then(c=> c.addAll(ASSETS.map(u=> new Request(u,{cache:'reload'}))))
      .then(()=> self.skipWaiting())
  );
});
self.addEventListener('activate', e=>{
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k=>k!==CACHE).map(k=> caches.delete(k))))
      .then(()=> self.clients.claim())
  );
});
self.addEventListener('fetch', e=>{
  const req = e.request;
  if(req.method !== 'GET') return;
  const url = new URL(req.url);
  if(url.origin !== location.origin) return;          // fonts etc. -> default browser handling

  e.respondWith((async ()=>{
    try{
      // 'no-cache' = always revalidate with the server, ignoring GitHub Pages' 10-minute max-age
      const resp = await fetch(req, {cache:'no-cache'});
      if(resp && resp.ok && resp.type === 'basic'){
        const copy = resp.clone();
        const key = req.mode === 'navigate' ? './index.html' : req;
        caches.open(CACHE).then(c=> c.put(key, copy)).catch(()=>{});
      }
      return resp;
    }catch(_){
      // offline
      const hit = await caches.match(req, {ignoreSearch:true});
      if(hit) return hit;
      if(req.mode === 'navigate') return (await caches.match('./index.html')) || Response.error();
      return Response.error();
    }
  })());
});

/* ---------------- Recommended manhwa (every 4 hours) ----------------
   Runs from Periodic Background Sync (Chrome/Edge on Android, installed app).
   Reads the library straight from IndexedDB; does nothing unless the user turned it on. */
function idbGet(key){
  return new Promise((res)=>{
    const rq = indexedDB.open('manhwa_library', 1);
    rq.onerror = ()=> res(undefined);
    rq.onsuccess = ()=>{
      try{
        const db = rq.result;
        const r = db.transaction('kv','readonly').objectStore('kv').get(key);
        r.onsuccess = ()=> res(r.result);
        r.onerror = ()=> res(undefined);
      }catch(_){ res(undefined); }
    };
  });
}
function idbSet(key, val){
  return new Promise((res)=>{
    const rq = indexedDB.open('manhwa_library', 1);
    rq.onerror = ()=> res();
    rq.onsuccess = ()=>{
      try{
        const tx = rq.result.transaction('kv','readwrite');
        tx.objectStore('kv').put(val, key);
        tx.oncomplete = ()=> res(); tx.onerror = ()=> res();
      }catch(_){ res(); }
    };
  });
}

async function sendRecommendation(){
  const prefs = (await idbGet('rec_prefs')) || {};
  if(!ManhwaRec.isDue(prefs)) return;
  if(self.Notification && Notification.permission !== 'granted') return;
  // the app is open and visible -> it shows the in-app card instead
  const wins = await self.clients.matchAll({type:'window', includeUncontrolled:true});
  if(wins.some(w => w.visibilityState === 'visible')) return;
  const st = await idbGet('state_v1');
  const m = ManhwaRec.pickRecommendation((st && st.manhwa) || [], prefs.lastId, Math.random, st && st.history);
  if(!m) return;
  const ui = (await idbGet('ui_prefs')) || {};                     // privacy mode: no cover image on the lock screen
  const n = ManhwaRec.buildNotification(m, undefined, {hideCover: !!ui.privacy});
  try{ await self.registration.showNotification(n.title, n.options); }
  catch(_){ delete n.options.image; await self.registration.showNotification(n.title, n.options); }
  await idbSet('rec_prefs', Object.assign({}, prefs, {lastAt: Date.now(), lastId: m.id}));
}
// "you have not read today" reminder at the time the user chose.
// Periodic Sync cannot wake the app at an exact time (the browser picks the moment, often hours apart), so this checks
// "is it past the chosen time and still unread?" every time the worker is woken, and never sends more than once a day.
async function sendEvening(){
  const prefs = (await idbGet('evening_prefs')) || {};
  const streak = await idbGet('streak_v1');
  const now = Date.now();
  if(!ManhwaRec.eveningDue(prefs, streak, now)) return;
  if(self.Notification && Notification.permission !== 'granted') return;
  const wins = await self.clients.matchAll({type:'window', includeUncontrolled:true});
  if(wins.some(w => w.visibilityState === 'visible')) return;          // the app is open: it shows its own reminder
  const n = ManhwaRec.buildEveningNotification(ManhwaRec.streakStatus(streak, now).count);
  await self.registration.showNotification(n.title, n.options);
  await idbSet('evening_prefs', Object.assign({}, prefs, {lastDay: ManhwaRec.dayIndex(now)}));
}
self.addEventListener('periodicsync', e=>{
  if(e.tag === 'manhwa-daily-rec') e.waitUntil(Promise.all([sendRecommendation(), sendEvening()]));   // either wake-up checks both
  if(e.tag === 'manhwa-evening') e.waitUntil(sendEvening());
});
// she answers back when you say "later"
async function sendLaterReply(){
  await self.registration.showNotification(ManhwaRec.randomLaterReply(), {
    icon: 'icons/icon-192.png', badge: 'icons/favicon.png', tag: 'manhwa-reply', renotify: true
  });
}
// tapping the evening reminder: just bring the app forward (it opens on the home page)
async function openApp(){
  const wins = await self.clients.matchAll({type:'window', includeUncontrolled:true});
  if(wins.length){
    const w = wins.find(c => c.visibilityState === 'visible') || wins[0];
    try{ await w.focus(); }catch(_){}
    return;
  }
  await self.clients.openWindow('./');
}
// "อ่านเลย" / tapping the notification: bring the user INTO the app, which then shows the recommendation card
// (like an iOS notification). The reading day is counted when they tap "อ่านเลย" on that card.
async function openAppWithCard(d){
  const wins = await self.clients.matchAll({type:'window', includeUncontrolled:true});
  if(wins.length){
    const w = wins.find(c => c.visibilityState === 'visible') || wins[0];
    try{ await w.focus(); }catch(_){}
    w.postMessage({type:'show-rec', id: d.id, greeting: d.greeting || ''});
    return;
  }
  const q = '?rec=' + encodeURIComponent(d.id || '') + (d.greeting ? '&g=' + encodeURIComponent(d.greeting) : '');
  await self.clients.openWindow('./' + q);
}
self.addEventListener('notificationclick', e=>{
  e.notification.close();
  if(e.action === 'later'){ e.waitUntil(sendLaterReply()); return; }
  if(e.notification.tag === 'manhwa-evening'){ e.waitUntil(openApp()); return; }
  if(e.notification.tag === 'manhwa-reply'){ e.waitUntil(self.clients.openWindow('./')); return; }   // her reply: just open the app
  const d = e.notification.data || {};
  e.waitUntil(d.id ? openAppWithCard(d) : self.clients.openWindow('./'));
});
