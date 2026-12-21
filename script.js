/* ===========================================================
   만화 — Manhwa Library          NOTES FOR THE NEXT AI / MAINTAINER (read this first)
   ===========================================================
   WHAT IT IS
   An installable PWA, plain HTML/CSS/JS: no framework, no build step, no server (static hosting, e.g. GitHub Pages).
   A personal manhwa library (library, collections, heroines, history, share-by-QR-link, JSON backup) plus "girlfriend"
   companion features (recommendations, reading streak + certificates, reminders). UI language is Thai. User-facing text is
   written like texts from a girlfriend ("เธอ / ฉัน / น้า / 🥺💕") — keep that voice when adding text.

   FILES
   index.html     shell + all pages (sections switched by showPage)      style.css   all styles (map at the top of the file)
   script.js      ALL UI and state (this file)                            qr.js       QR encoder (no library)
   recommend.js   PURE logic shared with the service worker (no DOM!)     sw.js       offline shell + background notifications
   updates.js     change log AND the single source of the app version     manifest.json, icons/, README.txt (developer history)
   Load order in index.html: qr.js, recommend.js, updates.js, script.js (script.js last). sw.js imports recommend.js + updates.js.

   STORAGE  (IndexedDB db 'manhwa_library', object store 'kv'; helpers dbGet/dbSet — one cached connection, do not reopen per call)
   state_v1 library {manhwa, collections, heroines, history}    streak_v1 streak + restore quota + calendar days
   rec_prefs recommendations on/off + lastAt/lastId              evening_prefs evening reminder {enabled,hour,minute,lastDay}
   readlog_v1 per-day open counts (weekly stats)                 goal_prefs weekly goal   backup_meta last backup / reminder times
   seen_update last update pop-up shown                          ui_prefs device UI flags (privacy mode)
   swipe_v1 today's "อ่านไหม?" deck {day, ids, idx, ans}          (not in the backup: it is rebuilt every day)
   Backup JSON = state + streak + readLog + goal (device-only prefs are not in it). localStorage is for tiny flags only.
   sw.js reads some of these keys directly, so keep saved shapes backward compatible (normalize on load, see normStreak).

   HOW STATE WORKS
   - `state` is one object. Mutate it, then saveState() (debounced; flushState() runs when the app is hidden). Never write to
     IndexedDB directly for library data. Redraw with renderManhwa() / refreshViews() / refreshAll().
   - Destructive actions: confirmDelete() then withUndo() (snapshot + "เลิกทำ" bar for 6 s; refused if anything else changed).
   - A "day" is the LOCAL calendar day (ManhwaRec.dayIndex). Streak, today's list, restore countdown and reminders all roll at
     local 00:00: checkDay() runs on a timer set for midnight + every minute + on focus/visibility.

   STREAK RULES (implemented in recommend.js)
   Reading = opening a manhwa with openManhwa(). Streak lives if you read yesterday (today is a grace day). Broken streak can be
   restored within 48 h after the first missed day ends, max 4 restores per calendar month, cost = number of missed days,
   restored days keep it alive but do not add to the count. Every 25 days = a certificate.

   THINGS ON TOP OF THE PAGE (z-index): swipe deck #swipeView 90 (below #modal on purpose) · #modal 100 · recommendation window .rec-win 155 · floating card .mc-backdrop 160 ·
   toast 200 · undo bar 205 · certificate 300 · update pop-up 310. Small reminders ("banners": restore / evening / backup) go
   through showBanner(): ONE at a time, never over the windows above (bannerBusy), priority restore > evening > backup, and a
   banner pushed away "un-marks" itself so it returns later. The recommendation window always wins (dropBanners()).
   Tapping a manhwa in Pinned / Today / search / recommendation, or swiping right in the daily "อ่านไหม?" deck, opens the floating
   card (showManhwaCard) — it never opens the link by itself; the link opens only from the card's "เปิด" button.

   GOTCHAS LEARNED THE HARD WAY
   - Touch screens: never autofocus an input on open (it pops the keyboard). Use matchMedia('(pointer:fine)') for the desktop-only focus.
   - The `hidden` attribute loses to any `display:` rule — add `X[hidden]{display:none}` when styling a toggled element.
   - Backdrops animate opacity only (a translate leaves a gap at the screen edge where taps fall through).
   - No server exists: nothing can be pushed to users. Notifications are scheduled on the user's own device (Periodic Sync, Chrome/Edge
     Android, installed app, best effort, never exact) — say so in the UI.
   - Privacy mode swaps covers for the "no cover" look in pure CSS (end of style.css). A cover box with NO image must wrap its
     placeholder text in <span class="ph"> (see placeholderImg) — privacy mode hides .ph and draws the text itself, otherwise it doubles.
     A new kind of cover box must be added to the three selector groups in that CSS block.
   - Don't use :has() in CSS (older WebViews). Keep code comments in English, UI text in Thai.

   HOW IT WAS VERIFIED (no test files ship in the zip)
   node --check on every .js; unit tests of recommend.js in Node (TZ=Asia/Bangkok); Playwright against `python3 -m http.server`
   with page.clock for fake dates (midnight rollover, 48 h window, 7-day reminders) and phone emulation (has_touch/is_mobile);
   the service worker is tested by feeding it hand-built events.

   VERSIONING (full rules + release steps are in the header of updates.js)
   x.y.z — MORE THAN ONE new function: x+1 · one new function / small additions: y+0.1 · bug fixes / tiny tweaks: z+0.0.1.
   Release = new entry on top of UPDATES in updates.js (+ README.txt history). APP_VERSION and the cache name follow automatically.
=========================================================== */

/* -------------------- Audio (click sound) -------------------- */
const Sound = (()=> {
  let ctx;
  function play(freq=520, dur=0.05, type='sine', vol=0.06){
    try{
      ctx = ctx || new (window.AudioContext||window.webkitAudioContext)();
      const o = ctx.createOscillator(), g = ctx.createGain();
      o.type=type; o.frequency.value=freq;
      g.gain.value=vol;
      o.connect(g); g.connect(ctx.destination);
      o.start();
      g.gain.exponentialRampToValueAtTime(0.0001, ctx.currentTime+dur);
      o.stop(ctx.currentTime+dur+0.02);
    }catch(_){}
  }
  return {
    click: ()=>play(620,0.04,'triangle',0.05),
    pop:   ()=>play(880,0.06,'sine',0.05),
    soft:  ()=>play(420,0.07,'sine',0.04),
    warn:  ()=>play(280,0.12,'sawtooth',0.04),
  };
})();

/* -------------------- IndexedDB store -------------------- */
const DB_NAME = 'manhwa_library';
const DB_VER = 1;
const STORE = 'kv';

let dbPromise = null;                    // one connection, opened once and reused
function openDB(){
  if(dbPromise) return dbPromise;
  dbPromise = new Promise((res, rej)=>{
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = ()=>{
      const db = req.result;
      if(!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = ()=>{
      const db = req.result;
      db.onversionchange = ()=>{ db.close(); dbPromise = null; };   // let another tab / the service worker upgrade
      db.onclose = ()=>{ dbPromise = null; };
      res(db);
    };
    req.onerror = ()=>{ dbPromise = null; rej(req.error); };
  });
  return dbPromise;
}
async function dbGet(key){
  const db = await openDB();
  return new Promise((res, rej)=>{
    const tx = db.transaction(STORE,'readonly');
    const r = tx.objectStore(STORE).get(key);
    r.onsuccess=()=>res(r.result); r.onerror=()=>rej(r.error);
  });
}
async function dbSet(key, val){
  const db = await openDB();
  return new Promise((res, rej)=>{
    const tx = db.transaction(STORE,'readwrite');
    tx.objectStore(STORE).put(val, key);
    tx.oncomplete=()=>res(); tx.onerror=()=>rej(tx.error);
  });
}

/* -------------------- App State (JSON shape) -------------------- */
let state = {
  manhwa: [],      // {id,title,desc,url,img,createdAt,ep?}  ep = episode number (int, optional)
  collections: [], // {id,name,desc,img,items:[manhwaId]}
  heroines: [],    // {id,name,desc,img}
  history: [],     // {id, manhwaId, title, openedAt}
};

const STATE_KEY = 'state_v1';
async function loadState(){
  const d = await dbGet(STATE_KEY);
  if(d) state = {...state, ...d};
}
let saveTimer, savePending = false, stateRev = 0;     // stateRev: bumped on every change (undo uses it to see if anything else changed meanwhile)
async function saveState(){
  stateRev++;
  savePending = true;
  clearTimeout(saveTimer);
  saveTimer = setTimeout(flushState, 120);
}
function flushState(){                   // also called when the app is hidden / closed, so a quick edit is never lost
  if(!savePending) return Promise.resolve();
  clearTimeout(saveTimer); savePending = false;
  return dbSet(STATE_KEY, state).catch(()=>{});
}
document.addEventListener('visibilitychange', ()=>{ if(document.hidden) flushState(); });
window.addEventListener('pagehide', flushState);

const uid = ()=> Date.now().toString(36)+Math.random().toString(36).slice(2,8);

/* -------------------- DOM helpers -------------------- */
const $ = s => document.querySelector(s);
const $$ = s => document.querySelectorAll(s);

function toast(msg){
  const t = $('#toast');
  t.textContent = msg; t.hidden=false;
  clearTimeout(t._h);
  t._h = setTimeout(()=>{ t.hidden=true; }, 2200);
}

/* -------------------- Page nav -------------------- */
function showPage(name){
  if(name!=='manhwa' && selectMode) setSelectMode(false);
  $$('.page').forEach(p => p.hidden = p.dataset.page !== name);
  $$('.nav-btn').forEach(b => b.classList.toggle('active', b.dataset.target===name));
  Sound.click();
  if(name==='manhwa') renderManhwa();
  if(name==='collections') renderCollections();
  if(name==='heroine') renderHeroines();
  if(name==='search'){ renderSearch(); if(matchMedia('(pointer:fine)').matches) $('#searchInput').focus(); }   // touch: the keyboard only appears when the box is tapped
  if(name==='more'){ refreshBackupInfo(); refreshEveningInfo(); }
}
$$('.nav-btn').forEach(b => b.addEventListener('click', ()=> showPage(b.dataset.target)));

/* -------------------- Image utils -------------------- */
function fileToDataURL(file){
  return new Promise((res, rej)=>{
    const r = new FileReader();
    r.onload = ()=> res(r.result);
    r.onerror = ()=> rej(r.error);
    r.readAsDataURL(file);
  });
}
async function compressImage(file, maxW=600, quality=0.82){
  const dataURL = await fileToDataURL(file);
  return new Promise((res)=>{
    const img = new Image();
    img.onload = ()=>{
      const scale = Math.min(1, maxW/img.width);
      const w = Math.round(img.width*scale);
      const h = Math.round(img.height*scale);
      const c = document.createElement('canvas');
      c.width=w; c.height=h;
      c.getContext('2d').drawImage(img,0,0,w,h);
      res(c.toDataURL('image/jpeg', quality));
    };
    img.onerror = ()=> res(dataURL);
    img.src = dataURL;
  });
}

function placeholderImg(){
  // returns a markup snippet for placeholder (Korean text)
  return `<span class="ph" style="font-family:'Noto Sans KR',sans-serif;font-weight:900;">만화</span>`;    // class ph: hidden by privacy mode
}

/* -------------------- Card renderers -------------------- */
/* -------------------- Pinning (favourites) -------------------- */
// Stored on the item itself (m.pinned / m.pinnedAt) so it is saved with the library and included in backups.
const PIN_SVG = '<svg viewBox="0 0 24 24"><path d="M9 3h6l-1 6 3.5 3.5V15H6.5v-2.5L10 9 9 3zM12 15v6" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>';
function pinBtn(m){
  return `<button class="pin-btn${m.pinned?' on':''}" data-action="pin" data-id="${m.id}" aria-pressed="${!!m.pinned}" aria-label="${m.pinned?'เลิกปักหมุด':'ปักหมุด'}">${PIN_SVG}</button>`;
}
function togglePin(id){
  const m = state.manhwa.find(x => x.id === id); if(!m) return;
  m.pinned = !m.pinned;
  if(m.pinned) m.pinnedAt = Date.now(); else delete m.pinnedAt;
  saveState();
  // update every visible copy of this card's pin button (grid, search results, collection viewer)
  document.querySelectorAll(`.card .pin-btn[data-id="${id}"]`).forEach(b=>{
    b.classList.toggle('on', m.pinned);
    b.setAttribute('aria-pressed', String(m.pinned));
    b.setAttribute('aria-label', m.pinned ? 'เลิกปักหมุด' : 'ปักหมุด');
  });
  renderPinned();
  toast(m.pinned ? 'ปักหมุดแล้ว' : 'เลิกปักหมุดแล้ว');
  m.pinned ? Sound.pop() : Sound.soft();
}
function renderPinned(){
  const sec = $('#pinnedSection');
  if(selectMode || state.manhwa.length === 0){ sec.hidden = true; return; }   // nothing to pin yet / hidden while selecting
  const pins = state.manhwa.filter(m => m.pinned).sort((a,b)=> (b.pinnedAt||0) - (a.pinnedAt||0));
  $('#pinnedCount').textContent = pins.length ? pins.length + ' เรื่อง' : '';
  $('#pinnedEmpty').hidden = pins.length > 0;
  $('#pinnedRow').hidden = pins.length === 0;
  $('#pinnedRow').innerHTML = pins.map(m => `
    <div class="pin-item">
      <button class="today-card" data-id="${m.id}" aria-label="ดูรายละเอียด ${escapeHTML(m.title)}">
        <div class="today-img">${m.img ? `<img src="${m.img}" alt="" loading="lazy">` : placeholderImg()}</div>
        <span>${escapeHTML(m.title)}</span>
      </button>
      <button class="pin-btn on" data-action="pin" data-id="${m.id}" aria-pressed="true" aria-label="เลิกปักหมุด">${PIN_SVG}</button>
    </div>`).join('');
  sec.hidden = false;
}
$('#pinnedRow').addEventListener('click', e=>{
  const c = e.target.closest('.today-card'); if(c) showManhwaCard(c.dataset.id);
});
// one delegated handler: works in the grid, search results and the collection viewer
document.addEventListener('click', e=>{
  const b = e.target.closest('[data-action="pin"]'); if(!b) return;
  e.preventDefault(); e.stopPropagation();
  togglePin(b.dataset.id);
});

/* -------------------- Status per manhwa -------------------- */
// m.status = 'reading' | 'plan' | 'done' | 'dropped'  (none = not sorted yet). Labels live in recommend.js.
const STATUS_KEYS = ['reading','plan','done','dropped'];
function statusBadge(m){
  const st = ManhwaRec.STATUSES[m.status]; if(!st) return '';
  return `<button class="st-badge st-${m.status}" data-action="status" data-id="${m.id}" aria-label="สถานะ: ${st.label}">${st.label}</button>`;
}
function statusChips(current){
  return STATUS_KEYS.map(k => `<button type="button" class="st-opt st-${k}${current===k?' on':''}" data-st="${k}" aria-pressed="${current===k}">${ManhwaRec.STATUSES[k].emoji} ${ManhwaRec.STATUSES[k].label}</button>`).join('');
}
// tap a badge on the library grid to change the status quickly
function openStatusModal(id){
  const m = state.manhwa.find(x=>x.id===id); if(!m) return;
  openModal('สถานะ', `
    <div class="ep-name">${escapeHTML(m.title)}</div>
    <div class="st-pick" id="q_status">${statusChips(m.status)}</div>
    <div class="modal-actions">
      <button class="btn-ghost" id="q_clear">ล้างสถานะ</button>
      <button class="btn-primary" data-close>เสร็จสิ้น</button>
    </div>`);
  const apply = v => { if(v) m.status = v; else delete m.status; saveState(); closeModal(); renderManhwa(); Sound.pop(); toast(v ? 'ตั้งเป็น "'+ManhwaRec.STATUSES[v].label+'" แล้ว' : 'ล้างสถานะแล้ว'); };
  $('#q_status').addEventListener('click', e=>{ const b = e.target.closest('[data-st]'); if(b) apply(b.dataset.st); });
  $('#q_clear').addEventListener('click', ()=> apply(''));
}
document.addEventListener('click', e=>{
  const b = e.target.closest('#manhwaGrid [data-action="status"]');
  if(!b || selectMode) return;                       // in select mode the badge lets the tap through to the card
  e.preventDefault(); e.stopPropagation();
  openStatusModal(b.dataset.id);
});

let statusFilter = 'all';
function renderStatusFilter(){
  const box = $('#statusFilter');
  if(selectMode || state.manhwa.length === 0){ box.hidden = true; return; }
  const count = k => state.manhwa.filter(m => m.status === k).length;
  box.innerHTML = `<button class="sf-chip${statusFilter==='all'?' on':''}" data-sf="all">ทั้งหมด <i>${state.manhwa.length}</i></button>` +
    STATUS_KEYS.map(k => `<button class="sf-chip st-${k}${statusFilter===k?' on':''}" data-sf="${k}">${ManhwaRec.STATUSES[k].label} <i>${count(k)}</i></button>`).join('');
  box.hidden = false;
}
$('#statusFilter').addEventListener('click', e=>{
  const b = e.target.closest('[data-sf]'); if(!b) return;
  statusFilter = b.dataset.sf; Sound.click(); renderManhwa();
});

function manhwaCard(m){
  const img = m.img
    ? `<img src="${m.img}" alt="${escapeHTML(m.title)}" loading="lazy">`
    : placeholderImg();
  return `
    <div class="card" data-id="${m.id}">
      <div class="card-img">${img}${statusBadge(m)}${pinBtn(m)}</div>
      <div class="card-body">
        <div class="card-title">${escapeHTML(m.title)}</div>
        ${Number.isInteger(m.ep) ? `<div class="card-ep">ตอนที่ ${m.ep}</div>` : ''}
        ${m.desc ? `<div class="card-desc">${escapeHTML(m.desc)}</div>` : ''}
        <div class="card-actions">
          <button class="btn-open" data-action="open" data-id="${m.id}">
            <svg viewBox="0 0 24 24" style="width:14px;height:14px;"><path d="M14 5h5v5M19 5L10 14M5 19h7" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg>
            เปิด
          </button>
          <button class="btn-mini btn-ep" data-action="ep" data-id="${m.id}" aria-label="ตั้งค่าตอนที่">123</button>
          <button class="btn-mini" data-action="edit" data-id="${m.id}" aria-label="แก้ไข">
            <svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z M14 6l4 4" stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round"/></svg>
          </button>
        </div>
      </div>
    </div>`;
}

function escapeHTML(s){
  return String(s||'').replace(/[&<>"']/g, c=>({
    '&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'
  }[c]));
}

/* -------------------- Manhwa page -------------------- */
/* -------------------- Today's list -------------------- */
// 4 random picks from the library, kept stable for the whole day.
// Hidden when the library has fewer than 4 items.
const TODAY_KEY = 'manhwa_today_v1';
const TODAY_SIZE = 4;

function localDayKey(){
  const d = new Date();
  return `${d.getFullYear()}-${d.getMonth()+1}-${d.getDate()}`;
}
function shuffled(arr){
  const a = arr.slice();
  for(let i=a.length-1;i>0;i--){
    const j = Math.floor(Math.random()*(i+1));
    [a[i],a[j]] = [a[j],a[i]];
  }
  return a;
}
function getTodayList(){
  const pool = state.manhwa;
  if(pool.length < TODAY_SIZE) return [];
  const day = localDayKey();
  let saved = null;
  try{ saved = JSON.parse(localStorage.getItem(TODAY_KEY)); }catch(_){}
  // keep today's saved picks that still exist (e.g. none were deleted)
  let ids = (saved && saved.date === day && Array.isArray(saved.ids))
    ? saved.ids.filter(id => pool.some(m => m.id === id))
    : [];
  if(ids.length < TODAY_SIZE){                       // new day, or a pick was deleted -> top up
    const rest = shuffled(pool.filter(m => !ids.includes(m.id)).map(m => m.id));
    ids = ids.concat(rest.slice(0, TODAY_SIZE - ids.length));
  }
  ids = ids.slice(0, TODAY_SIZE);
  try{ localStorage.setItem(TODAY_KEY, JSON.stringify({date:day, ids})); }catch(_){}
  return ids.map(id => pool.find(m => m.id === id));
}
function renderToday(){
  const sec = $('#todaySection');
  const list = selectMode ? [] : getTodayList();
  if(list.length < TODAY_SIZE){ sec.hidden = true; $('#todayRow').innerHTML = ''; return; }
  $('#todayDate').textContent = new Date().toLocaleDateString('th-TH', {weekday:'long', day:'numeric', month:'long'});
  $('#todayRow').innerHTML = list.map(m => `
    <button class="today-card" data-id="${m.id}" aria-label="ดูรายละเอียด ${escapeHTML(m.title)}">
      <div class="today-img">${m.img ? `<img src="${m.img}" alt="" loading="lazy">` : placeholderImg()}</div>
      <span>${escapeHTML(m.title)}</span>
    </button>`).join('');
  sec.hidden = false;
}
$('#todayRow').addEventListener('click', e=>{
  const c = e.target.closest('.today-card'); if(c) showManhwaCard(c.dataset.id);
});
// pick up a new day if the app was left open overnight
document.addEventListener('visibilitychange', ()=>{ if(!document.hidden) renderToday(); });

const CHECK_SVG = '<svg viewBox="0 0 24 24"><path d="M5 12.5l4.5 4.5L19 7.5" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>';

function renderManhwa(){
  const grid = $('#manhwaGrid');
  $('#manhwaCount').textContent = state.manhwa.length + ' เรื่อง';
  $('#btnSelectMode').hidden = state.manhwa.length===0 || selectMode;
  $('#btnQuickAdd').hidden = selectMode;
  renderToday();
  renderPinned();
  renderStatusFilter();
  $('#libBar').hidden = selectMode || state.manhwa.length===0;
  renderSwipeEntry();
  renderStreakChip();
  if(state.manhwa.length===0){
    if(selectMode){ selectMode=false; selectedIds.clear(); document.body.classList.remove('selecting'); $('#selectBar').hidden=true; $('#btnQuickAdd').hidden=false; }
    grid.classList.remove('selecting');
    grid.innerHTML = '';
    $('#manhwaEmpty').classList.add('show');
    return;
  }
  $('#manhwaEmpty').classList.remove('show');
  // sort newest first
  const filtering = !selectMode && statusFilter !== 'all';
  const list = state.manhwa.filter(m => !filtering || m.status === statusFilter).sort((a,b)=> b.createdAt - a.createdAt);
  grid.innerHTML = list.length ? list.map(manhwaCard).join('')
    : `<p class="filter-empty">ยังไม่มีเรื่องที่ "${ManhwaRec.STATUSES[statusFilter]?.label||''}" — แตะที่เรื่องแล้วเลือกสถานะได้เลย</p>`;

  grid.querySelectorAll('[data-action="open"]').forEach(b=>{
    b.addEventListener('click', e=>{ openManhwa(b.dataset.id); });
  });
  grid.querySelectorAll('[data-action="edit"]').forEach(b=>{
    b.addEventListener('click', e=>{ openManhwaForm(b.dataset.id); });
  });
  grid.querySelectorAll('[data-action="ep"]').forEach(b=>{
    b.addEventListener('click', e=>{ openEpisodeModal(b.dataset.id); });
  });

  // selection mode decorations
  grid.classList.toggle('selecting', selectMode);
  if(selectMode){
    // drop ids that no longer exist
    for(const id of [...selectedIds]) if(!state.manhwa.some(m=>m.id===id)) selectedIds.delete(id);
    grid.querySelectorAll('.card').forEach(card=>{
      card.querySelector('.card-img').insertAdjacentHTML('beforeend', `<span class="sel-mark">${CHECK_SVG}</span>`);
      card.classList.toggle('selected', selectedIds.has(card.dataset.id));
    });
    updateSelectBar();
  }
}

function openManhwa(id){
  const m = state.manhwa.find(x=>x.id===id);
  if(!m) return;
  Sound.pop();
  // log history
  state.history.unshift({id: uid(), manhwaId:id, title:m.title, openedAt: Date.now()});
  state.history = state.history.slice(0, 100);
  saveState();
  // open in default browser (new tab => system handles it)
  window.open(m.url, '_blank', 'noopener,noreferrer');
  logRead(id);                                   // weekly stats + goal
  recordRead();                                  // a day of reading for the streak
}

/* -------------------- Episode counter -------------------- */
const EP_MAX = 9999;
function openEpisodeModal(id){
  const m = state.manhwa.find(x=>x.id===id);
  if(!m) return;
  openModal('ตอนที่อ่านล่าสุด', `
    <div class="ep-name">${escapeHTML(m.title)}</div>
    <div class="ep-stepper">
      <button type="button" id="ep_minus" aria-label="ลดหนึ่งตอน">−</button>
      <input type="text" id="ep_in" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off"
             value="${Number.isInteger(m.ep) ? m.ep : ''}" placeholder="—" aria-label="หมายเลขตอน">
      <button type="button" id="ep_plus" aria-label="เพิ่มหนึ่งตอน">+</button>
    </div>
    <div class="ep-hint">ใส่เลขตอนเป็นจำนวนเต็ม 0–${EP_MAX} · เว้นว่างแล้วกดบันทึก = ลบป้ายตอนที่</div>
    <div class="modal-actions">
      <button class="btn-ghost" data-close>ยกเลิก</button>
      <button class="btn-primary" id="ep_save">บันทึก</button>
    </div>
  `);
  const input = $('#ep_in');
  input.addEventListener('input', ()=>{ input.value = input.value.replace(/\D/g,'').slice(0,4); });
  const cur = ()=> input.value === '' ? null : parseInt(input.value, 10);
  $('#ep_minus').addEventListener('click', ()=>{
    Sound.click();
    const v = cur(); if(v === null) return;
    input.value = String(Math.max(0, v - 1));
  });
  $('#ep_plus').addEventListener('click', ()=>{
    Sound.click();
    const v = cur();
    input.value = String(Math.min(EP_MAX, (v === null ? 0 : v) + 1));
  });
  const save = ()=>{
    const v = cur();
    if(v !== null && !(Number.isInteger(v) && v >= 0 && v <= EP_MAX)){ toast('กรุณาใส่เลข 0–' + EP_MAX); return; }
    setEpisode(m, v);
    closeModal();
    refreshViews();
    toast(v === null ? 'ลบป้ายตอนที่แล้ว' : 'บันทึกตอนที่ ' + v);
    Sound.pop();
  };
  $('#ep_save').addEventListener('click', save);
  input.addEventListener('keydown', e=>{ if(e.key === 'Enter'){ e.preventDefault(); save(); } });
  // Touch screens: nothing is focused by itself (that would pop the keyboard up). The keyboard shows only after the number is tapped,
  // and the tap selects it so typing replaces it. A mouse / keyboard device keeps the quick auto-focus.
  input.addEventListener('focus', ()=> setTimeout(()=> input.select(), 0));
  if(matchMedia('(pointer:fine)').matches) setTimeout(()=> input.focus(), 50);
}


/* -------------------- Floating manhwa card -------------------- */
// Tapping a manhwa in Pinned / Today's list / search results / a recommendation shows this card
// (cover, name, open, episode editor, status, edit) instead of opening the link straight away.
function setEpisode(m, v){                    // v = integer 0..EP_MAX, or null to remove the label
  if(v === null) delete m.ep; else m.ep = v;
  saveState();
}
function patchEpLabel(m){                     // cheap live update of the "ตอนที่ N" label on every visible card
  document.querySelectorAll(`.card[data-id="${m.id}"]`).forEach(card=>{
    let el = card.querySelector('.card-ep');
    if(!Number.isInteger(m.ep)){ if(el) el.remove(); return; }
    if(!el){
      const title = card.querySelector('.card-title'); if(!title) return;
      el = document.createElement('div'); el.className = 'card-ep'; title.after(el);
    }
    el.textContent = 'ตอนที่ ' + m.ep;
  });
}
function refreshViews(){                      // a manhwa changed outside its own page: redraw what shows it
  renderManhwa();
  if($('#searchInput').value.trim()) renderSearch();
}

let mcKeyHandler = null, mcDirty = false;
function closeManhwaCard(){
  const el = $('#manhwaCard');
  if(!el || el.classList.contains('out')) return;
  if(mcKeyHandler){ document.removeEventListener('keydown', mcKeyHandler); mcKeyHandler = null; }
  el.classList.add('out');
  setTimeout(()=> el.remove(), 180);
  if(mcDirty){ mcDirty = false; refreshViews(); }       // status changes etc. are drawn once, when the card closes
}
function showManhwaCard(id){
  const m = state.manhwa.find(x => x.id === id);
  if(!m){ toast('ไม่พบมังฮวาเรื่องนี้ในคลังแล้ว'); return; }
  const old = $('#manhwaCard'); if(old) old.remove();
  if(mcKeyHandler){ document.removeEventListener('keydown', mcKeyHandler); mcKeyHandler = null; }
  mcDirty = false;

  const el = document.createElement('div');
  el.className = 'mc-backdrop'; el.id = 'manhwaCard';
  el.innerHTML = `
    <div class="mc" role="dialog" aria-modal="true" aria-label="${escapeHTML(m.title)}" tabindex="-1">
      <div class="mc-grab" aria-hidden="true"></div>
      <button class="rec-x" data-mc="close" aria-label="ปิด">
        <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>
      </button>
      <div class="mc-cover">${m.img ? `<img src="${m.img}" alt="">` : placeholderImg()}</div>
      <h3 class="mc-title">${escapeHTML(m.title)}</h3>
      ${m.desc ? `<p class="mc-desc">${escapeHTML(m.desc)}</p>` : ''}
      <div class="mc-main">
        <button class="btn-primary" data-mc="open">
          <svg viewBox="0 0 24 24" class="ic"><path d="M14 5h5v5M19 5L10 14M5 19h7" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg>
          เปิด
        </button>
      </div>
      <div class="mc-sec">
        <label class="mc-label" for="mcEp">ตอนที่อ่านล่าสุด</label>
        <div class="ep-stepper">
          <button type="button" data-mc="minus" aria-label="ลดหนึ่งตอน">−</button>
          <input type="text" id="mcEp" inputmode="numeric" pattern="[0-9]*" maxlength="4" autocomplete="off"
                 value="${Number.isInteger(m.ep) ? m.ep : ''}" placeholder="—" aria-label="หมายเลขตอน">
          <button type="button" data-mc="plus" aria-label="เพิ่มหนึ่งตอน">+</button>
        </div>
        <div class="mc-ep-foot"><span class="mc-saved" id="mcSaved">บันทึกอัตโนมัติ</span><button type="button" class="mc-link" data-mc="clear">ล้างเลขตอน</button></div>
      </div>
      <div class="mc-sec">
        <span class="mc-label">สถานะ</span>
        <div class="st-pick" id="mcStatus">${statusChips(m.status)}</div>
      </div>
      <div class="mc-foot">
        <button class="btn-ghost" data-mc="edit">
          <svg viewBox="0 0 24 24" class="ic"><path d="M4 20h4l10-10-4-4L4 16v4z M14 6l4 4" stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round"/></svg>
          แก้ไข
        </button>
        <button class="btn-ghost mc-pin" id="mcPin" data-mc="pin"></button>
      </div>
    </div>`;
  document.body.appendChild(el);

  const q = s => el.querySelector(s), sheet = q('.mc'), input = q('#mcEp'), saved = q('#mcSaved');
  const epVal = ()=> input.value === '' ? null : parseInt(input.value, 10);
  let flashT, typeT;
  const flash = ()=>{
    saved.textContent = 'บันทึกแล้ว ✓'; saved.classList.add('ok');
    clearTimeout(flashT); flashT = setTimeout(()=>{ saved.textContent = 'บันทึกอัตโนมัติ'; saved.classList.remove('ok'); }, 1400);
  };
  const syncPin = ()=>{
    const b = q('#mcPin');
    b.classList.toggle('on', !!m.pinned);
    b.innerHTML = PIN_SVG + (m.pinned ? 'เลิกปักหมุด' : 'ปักหมุด');
  };
  const commitEp = v =>{ setEpisode(m, v); patchEpLabel(m); mcDirty = true; flash(); };
  syncPin();

  input.addEventListener('input', ()=>{
    input.value = input.value.replace(/\D/g, '').slice(0, 4);
    clearTimeout(typeT);
    typeT = setTimeout(()=>{ if(input.value !== '') commitEp(epVal()); }, 450);   // save while typing (an empty box is only cleared on leave)
  });
  input.addEventListener('focus', ()=> setTimeout(()=> input.select(), 0));
  input.addEventListener('change', ()=>{ clearTimeout(typeT); commitEp(epVal()); });
  input.addEventListener('keydown', e=>{ if(e.key === 'Enter'){ e.preventDefault(); input.blur(); } });

  el.addEventListener('click', e=>{
    if(e.target === el){ closeManhwaCard(); return; }        // tap outside
    const st = e.target.closest('[data-st]');
    if(st){
      if(m.status === st.dataset.st) delete m.status; else m.status = st.dataset.st;
      saveState(); mcDirty = true; Sound.click(); flash();
      q('#mcStatus').innerHTML = statusChips(m.status);
      return;
    }
    const b = e.target.closest('[data-mc]'); if(!b) return;
    switch(b.dataset.mc){
      case 'close': closeManhwaCard(); break;
      case 'open': openManhwa(id); closeManhwaCard(); break;
      case 'minus': { Sound.click(); const v = epVal(); if(v === null) break; input.value = String(Math.max(0, v - 1)); clearTimeout(typeT); commitEp(epVal()); break; }
      case 'plus':  { Sound.click(); const v = epVal(); input.value = String(Math.min(EP_MAX, (v === null ? 0 : v) + 1)); clearTimeout(typeT); commitEp(epVal()); break; }
      case 'clear': Sound.click(); clearTimeout(typeT); input.value = ''; commitEp(null); break;
      case 'pin': togglePin(id); syncPin(); break;
      case 'edit':                                           // the form lives in the main modal: close the card, come back to it afterwards
        closeManhwaCard();
        openManhwaForm(id);
        onModalClose = ()=> showManhwaCard(id);
        break;
    }
  });

  // swipe down to close
  let y0 = null, dy = 0;
  sheet.addEventListener('touchstart', e=>{ y0 = (sheet.scrollTop <= 0 && e.touches.length === 1) ? e.touches[0].clientY : null; dy = 0; }, {passive:true});
  sheet.addEventListener('touchmove', e=>{
    if(y0 === null) return;
    dy = e.touches[0].clientY - y0;
    if(dy > 0){ sheet.style.transition = 'none'; sheet.style.transform = `translateY(${dy}px)`; }
  }, {passive:true});
  sheet.addEventListener('touchend', ()=>{
    if(y0 === null) return;
    sheet.style.transition = '';
    if(dy > 90) closeManhwaCard(); else sheet.style.transform = '';
    y0 = null; dy = 0;
  }, {passive:true});

  mcKeyHandler = e=>{ if(e.key === 'Escape') closeManhwaCard(); };
  document.addEventListener('keydown', mcKeyHandler);
  Sound.pop();
  sheet.focus({preventScroll:true});
}

/* quick-add (+) next to "เลือก" */
$('#btnQuickAdd').addEventListener('click', ()=>{ Sound.click(); openManhwaForm(); });

/* -------------------- Add/Edit Manhwa form -------------------- */
function openManhwaForm(id){
  const editing = state.manhwa.find(m => m.id===id);
  let imgData = editing?.img || '';
  let statusVal = editing?.status || '';

  openModal(editing ? 'แก้ไขมังฮวา' : 'เพิ่มมังฮวา', `
    <div class="field">
      <label>ชื่อมังฮวา</label>
      <input type="text" id="f_title" value="${escapeHTML(editing?.title||'')}" placeholder="เช่น The Lady's Sword">
    </div>
    <div class="field">
      <label>URL <small>(ลิงก์ที่จะเปิด)</small></label>
      <input type="url" id="f_url" value="${escapeHTML(editing?.url||'')}" placeholder="https://...">
    </div>
    <div class="field">
      <label>คำอธิบาย <small>(ไม่บังคับ)</small></label>
      <textarea id="f_desc" placeholder="แนวเรื่อง / โน้ตส่วนตัว">${escapeHTML(editing?.desc||'')}</textarea>
    </div>
    <div class="field">
      <label>สถานะ <small>(ไม่บังคับ — แตะอีกครั้งเพื่อยกเลิก)</small></label>
      <div class="st-pick" id="f_status">${statusChips(editing?.status)}</div>
    </div>
    <div class="field">
      <label>รูปปก <small>(ไม่บังคับ — ถ้าไม่ใส่ จะใช้รูป "만화")</small></label>
      <div class="img-picker">
        <div class="img-preview" id="f_imgPreview">${imgData? `<img src="${imgData}">`:'<span class="ph">만화</span>'}</div>
        <div class="img-pick-btns">
          <button type="button" class="btn-ghost" id="f_pickImg">เลือกรูป</button>
          <button type="button" class="btn-ghost" id="f_clearImg">ล้างรูป</button>
        </div>
      </div>
      <input type="file" id="f_imgInput" accept="image/*" hidden>
    </div>
    <div class="modal-actions">
      <button class="btn-ghost" data-close>ยกเลิก</button>
      <button class="btn-primary" id="f_save">${editing?'บันทึก':'เพิ่ม'}</button>
    </div>
  `);

  $('#f_status').addEventListener('click', e=>{
    const b = e.target.closest('[data-st]'); if(!b) return;
    statusVal = (statusVal === b.dataset.st) ? '' : b.dataset.st;
    $$('#f_status .st-opt').forEach(o=>{ const on = o.dataset.st === statusVal; o.classList.toggle('on', on); o.setAttribute('aria-pressed', String(on)); });
  });
  $('#f_pickImg').addEventListener('click', ()=> $('#f_imgInput').click());
  $('#f_imgInput').addEventListener('change', async (e)=>{
    const file = e.target.files[0]; if(!file) return;
    const compressed = await compressImage(file);
    imgData = compressed;
    $('#f_imgPreview').innerHTML = `<img src="${imgData}">`;
  });
  $('#f_clearImg').addEventListener('click', ()=>{
    imgData=''; $('#f_imgPreview').innerHTML='<span class="ph">만화</span>';
  });
  $('#f_save').addEventListener('click', ()=>{
    const title = $('#f_title').value.trim();
    const url = $('#f_url').value.trim();
    const desc = $('#f_desc').value.trim();
    if(!title){ toast('กรุณาใส่ชื่อ'); return; }
    if(!url){ toast('กรุณาใส่ URL'); return; }
    if(editing){
      Object.assign(editing, {title, url, desc, img:imgData});
      if(statusVal) editing.status = statusVal; else delete editing.status;
      toast('บันทึกแล้ว');
    } else {
      state.manhwa.push({id:uid(), title, url, desc, img:imgData, createdAt:Date.now(), ...(statusVal ? {status:statusVal} : {})});
      toast('เพิ่มแล้ว');
    }
    saveState();
    closeModal();
    renderManhwa();
    Sound.pop();
  });
}

/* -------------------- Collections -------------------- */
function collectionCard(c){
  const items = c.items.length;
  const img = c.img ? `<img src="${c.img}" alt="${escapeHTML(c.name)}" loading="lazy">` : placeholderImg();
  return `
    <div class="card" data-id="${c.id}">
      <div class="card-img">${img}<span class="card-badge">${items} เรื่อง</span></div>
      <div class="card-body">
        <div class="card-title">${escapeHTML(c.name)}</div>
        ${c.desc ? `<div class="card-desc">${escapeHTML(c.desc)}</div>` : ''}
        <div class="card-actions">
          <button class="btn-open" data-action="view" data-id="${c.id}">
            <svg viewBox="0 0 24 24" style="width:14px;height:14px;"><path d="M3 12h18M13 5l8 7-8 7" stroke="currentColor" stroke-width="2" stroke-linecap="round" fill="none"/></svg>
            ดู
          </button>
          <button class="btn-mini" data-action="edit-col" data-id="${c.id}" aria-label="แก้ไข">
            <svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z M14 6l4 4" stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round"/></svg>
          </button>
          <button class="btn-mini" data-action="del-col" data-id="${c.id}" aria-label="ลบ" style="background:#ffe1e8;color:#d94d75;">
            <svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" stroke="currentColor" stroke-width="2" fill="none" stroke-linejoin="round"/></svg>
          </button>
        </div>
      </div>
    </div>`;
}
function renderCollections(){
  const g = $('#collectionsGrid');
  if(state.collections.length===0){
    g.innerHTML=''; $('#collectionsEmpty').classList.add('show'); return;
  }
  $('#collectionsEmpty').classList.remove('show');
  g.innerHTML = state.collections.map(collectionCard).join('');
  g.querySelectorAll('[data-action="view"]').forEach(b=> b.addEventListener('click',()=> viewCollection(b.dataset.id)));
  g.querySelectorAll('[data-action="edit-col"]').forEach(b=> b.addEventListener('click',()=> openCollectionForm(b.dataset.id)));
  g.querySelectorAll('[data-action="del-col"]').forEach(b=> b.addEventListener('click',()=> confirmDelete('คอลเล็กชั่นนี้', ()=>
    withUndo('ลบคอลเล็กชั่นแล้ว', ()=>{
      state.collections = state.collections.filter(c=> c.id!==b.dataset.id);
      saveState(); renderCollections();
    })
  )));
}

$('#btnAddCollection').addEventListener('click', ()=> openCollectionForm());

function openCollectionForm(id){
  const editing = state.collections.find(c=>c.id===id);
  if(state.manhwa.length===0 && !editing){
    toast('ต้องมีมังฮวาก่อนถึงสร้างคอลเล็กชั่นได้'); Sound.warn(); return;
  }
  let imgData = editing?.img || '';
  let selected = new Set(editing?.items || []);

  const itemsHTML = state.manhwa.map(m=>`
    <label class="pick-row${selected.has(m.id)?' on':''}">
      <input type="checkbox" class="pick-cb" data-mid="${m.id}" ${selected.has(m.id)?'checked':''}>
      <span class="pick-box" aria-hidden="true">${CHECK_SVG}</span>
      <span class="pick-cover">${m.img?`<img src="${m.img}" alt="" loading="lazy">`:'<span class="ph">만</span>'}</span>
      <span class="pick-name"><b>${escapeHTML(m.title)}</b>${Number.isInteger(m.ep)?`<small>ตอนที่ ${m.ep}</small>`:''}</span>
    </label>`).join('') || '<p style="padding:12px;color:var(--ink-soft);font-size:13px;">ยังไม่มีมังฮวา</p>';

  openModal(editing?'แก้ไขคอลเล็กชั่น':'สร้างคอลเล็กชั่น', `
    <div class="field"><label>ชื่อคอลเล็กชั่น</label>
      <input type="text" id="c_name" value="${escapeHTML(editing?.name||'')}" placeholder="เช่น โรแมนติกย้อนยุค"></div>
    <div class="field"><label>คำอธิบาย <small>(ไม่บังคับ)</small></label>
      <textarea id="c_desc">${escapeHTML(editing?.desc||'')}</textarea></div>
    <div class="field"><label>รูป <small>(ไม่บังคับ)</small></label>
      <div class="img-picker">
        <div class="img-preview" id="c_imgPreview">${imgData?`<img src="${imgData}">`:'<span class="ph">만화</span>'}</div>
        <div class="img-pick-btns">
          <button type="button" class="btn-ghost" id="c_pickImg">เลือกรูป</button>
          <button type="button" class="btn-ghost" id="c_clearImg">ล้างรูป</button>
        </div>
      </div>
      <input type="file" id="c_imgInput" accept="image/*" hidden>
    </div>
    <div class="field pick-field">
      <div class="pick-head">
        <span class="pick-title"><span class="kr-mini">컬렉션</span> เลือกมังฮวาในคอลเล็กชั่น</span>
        <span class="pick-count" id="c_count">0/0</span>
      </div>
      <div class="pick-tools">
        <button type="button" class="pick-tool" id="c_all">เลือกทั้งหมด</button>
        <button type="button" class="pick-tool" id="c_none">ล้างที่เลือก</button>
      </div>
      <div class="pick-list" id="c_items">${itemsHTML}</div>
    </div>
    <div class="modal-actions">
      <button class="btn-ghost" data-close>ยกเลิก</button>
      <button class="btn-primary" id="c_save">${editing?'บันทึก':'สร้าง'}</button>
    </div>
  `);

  $('#c_pickImg').onclick = ()=> $('#c_imgInput').click();
  $('#c_imgInput').onchange = async e=>{
    const f=e.target.files[0]; if(!f) return;
    imgData = await compressImage(f);
    $('#c_imgPreview').innerHTML = `<img src="${imgData}">`;
  };
  $('#c_clearImg').onclick = ()=>{ imgData=''; $('#c_imgPreview').innerHTML='<span class="ph">만화</span>'; };

  const updatePickCount = ()=>{ $('#c_count').textContent = selected.size + '/' + state.manhwa.length; };
  updatePickCount();
  $('#c_items').addEventListener('change', e=>{
    const cb = e.target;
    if(!cb.matches || !cb.matches('.pick-cb')) return;
    if(cb.checked) selected.add(cb.dataset.mid); else selected.delete(cb.dataset.mid);
    cb.closest('.pick-row').classList.toggle('on', cb.checked);
    updatePickCount();
  });
  const setAllPicked = on =>{
    $$('#c_items .pick-cb').forEach(cb=>{
      cb.checked = on;
      cb.closest('.pick-row').classList.toggle('on', on);
      if(on) selected.add(cb.dataset.mid); else selected.delete(cb.dataset.mid);
    });
    updatePickCount(); Sound.click();
  };
  $('#c_all').onclick  = ()=> setAllPicked(true);
  $('#c_none').onclick = ()=> setAllPicked(false);

  $('#c_save').onclick = ()=>{
    const name = $('#c_name').value.trim();
    const desc = $('#c_desc').value.trim();
    if(!name){ toast('กรุณาใส่ชื่อ'); return; }
    if(editing){
      Object.assign(editing,{name,desc,img:imgData,items:[...selected]});
      toast('บันทึกแล้ว');
    } else {
      state.collections.push({id:uid(),name,desc,img:imgData,items:[...selected]});
      toast('สร้างแล้ว');
    }
    saveState(); closeModal(); renderCollections(); Sound.pop();
  };
}

function viewCollection(id){
  const c = state.collections.find(x=>x.id===id); if(!c) return;
  const list = c.items.map(mid => state.manhwa.find(m=>m.id===mid)).filter(Boolean);
  const inner = list.length
    ? `<div class="grid">${list.map(manhwaCard).join('')}</div>`
    : '<p style="text-align:center;color:var(--ink-soft);padding:30px;">ยังไม่มีมังฮวาในคอลเล็กชั่นนี้</p>';
  openModal(c.name, inner);
  document.querySelectorAll('#modalBody [data-action="open"]').forEach(b=>{
    b.addEventListener('click',()=> openManhwa(b.dataset.id));
  });
  document.querySelectorAll('#modalBody [data-action="edit"]').forEach(b=>{
    b.addEventListener('click',()=>{ closeModal(); openManhwaForm(b.dataset.id); });
  });
}

/* -------------------- Heroines -------------------- */
function heroineCard(h){
  const img = h.img ? `<img src="${h.img}" alt="${escapeHTML(h.name)}" loading="lazy">` : `<span class="ph" style="font-family:'Noto Sans KR';font-weight:900;">여주</span>`;
  return `
    <div class="card heroine" data-id="${h.id}">
      <div class="card-img">${img}</div>
      <div class="card-body">
        <div class="card-title" style="text-align:center;">${escapeHTML(h.name)}</div>
        ${h.desc?`<div class="card-desc" style="text-align:center;">${escapeHTML(h.desc)}</div>`:''}
        <div class="card-actions">
          <button class="btn-open" data-action="edit-h" data-id="${h.id}">
            <svg viewBox="0 0 24 24" style="width:14px;height:14px;"><path d="M4 20h4l10-10-4-4L4 16v4z" stroke="currentColor" stroke-width="2" fill="none"/></svg>
            แก้ไข
          </button>
          <button class="btn-mini del" data-action="del-h" data-id="${h.id}" style="background:#ffe1e8;color:#d94d75;">
            <svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" stroke="currentColor" stroke-width="2" fill="none"/></svg>
          </button>
        </div>
      </div>
    </div>`;
}
function renderHeroines(){
  const g = $('#heroineGrid');
  if(state.heroines.length===0){ g.innerHTML=''; $('#heroineEmpty').classList.add('show'); return; }
  $('#heroineEmpty').classList.remove('show');
  g.innerHTML = state.heroines.map(heroineCard).join('');
  g.querySelectorAll('[data-action="edit-h"]').forEach(b=> b.addEventListener('click',()=> openHeroineForm(b.dataset.id)));
  g.querySelectorAll('[data-action="del-h"]').forEach(b=> b.addEventListener('click',()=> confirmDelete('นางเอกคนนี้', ()=>
    withUndo('ลบนางเอกแล้ว', ()=>{
      state.heroines = state.heroines.filter(h=>h.id!==b.dataset.id);
      saveState(); renderHeroines();
    })
  )));
}
$('#btnAddHeroine').addEventListener('click', ()=> openHeroineForm());

function openHeroineForm(id){
  const editing = state.heroines.find(h=>h.id===id);
  let imgData = editing?.img || '';
  openModal(editing?'แก้ไขนางเอก':'เพิ่มนางเอก', `
    <div class="field"><label>ชื่อ</label>
      <input type="text" id="h_name" value="${escapeHTML(editing?.name||'')}" placeholder="ชื่อตัวละคร"></div>
    <div class="field"><label>คำอธิบาย <small>(ไม่บังคับ)</small></label>
      <textarea id="h_desc">${escapeHTML(editing?.desc||'')}</textarea></div>
    <div class="field"><label>รูป <small>(ไม่บังคับ)</small></label>
      <div class="img-picker">
        <div class="img-preview" id="h_imgPreview" style="border-radius:50%;width:80px;height:80px;">${imgData?`<img src="${imgData}">`:'<span class="ph">여주</span>'}</div>
        <div class="img-pick-btns">
          <button type="button" class="btn-ghost" id="h_pickImg">เลือกรูป</button>
          <button type="button" class="btn-ghost" id="h_clearImg">ล้างรูป</button>
        </div>
      </div>
      <input type="file" id="h_imgInput" accept="image/*" hidden>
    </div>
    <div class="modal-actions">
      <button class="btn-ghost" data-close>ยกเลิก</button>
      <button class="btn-primary" id="h_save">${editing?'บันทึก':'เพิ่ม'}</button>
    </div>
  `);
  $('#h_pickImg').onclick = ()=> $('#h_imgInput').click();
  $('#h_imgInput').onchange = async e=>{
    const f=e.target.files[0]; if(!f) return;
    imgData = await compressImage(f, 400, 0.85);
    $('#h_imgPreview').innerHTML = `<img src="${imgData}">`;
  };
  $('#h_clearImg').onclick = ()=>{ imgData=''; $('#h_imgPreview').innerHTML='<span class="ph">여주</span>'; };
  $('#h_save').onclick = ()=>{
    const name = $('#h_name').value.trim();
    const desc = $('#h_desc').value.trim();
    if(!name){ toast('กรุณาใส่ชื่อ'); return; }
    if(editing) Object.assign(editing,{name,desc,img:imgData});
    else state.heroines.push({id:uid(),name,desc,img:imgData});
    saveState(); closeModal(); renderHeroines(); Sound.pop();
    toast(editing?'บันทึกแล้ว':'เพิ่มแล้ว');
  };
}

/* -------------------- Search -------------------- */
function renderSearch(){
  const q = $('#searchInput').value.trim().toLowerCase();
  const box = $('#searchResults');
  if(!q){ box.innerHTML = '<p class="hint">เริ่มพิมพ์เพื่อค้นหา</p>'; return; }
  const m = state.manhwa.filter(x => x.title.toLowerCase().includes(q) || (x.desc||'').toLowerCase().includes(q));
  const c = state.collections.filter(x => x.name.toLowerCase().includes(q) || (x.desc||'').toLowerCase().includes(q));
  const h = state.heroines.filter(x => x.name.toLowerCase().includes(q) || (x.desc||'').toLowerCase().includes(q));
  let html='';
  if(m.length) html += `<div class="search-section"><h4><span class="kr-mini">만화</span> มังฮวา (${m.length})</h4><div class="grid">${m.map(manhwaCard).join('')}</div></div>`;
  if(c.length) html += `<div class="search-section"><h4><span class="kr-mini">컬렉션</span> คอลเล็กชั่น (${c.length})</h4><div class="grid">${c.map(collectionCard).join('')}</div></div>`;
  if(h.length) html += `<div class="search-section"><h4><span class="kr-mini">여주</span> นางเอก (${h.length})</h4><div class="grid">${h.map(heroineCard).join('')}</div></div>`;
  if(!html) html = '<p class="hint">ไม่พบผลลัพธ์</p>';
  box.innerHTML = html;
  box.querySelectorAll('.card').forEach(card=>{                        // a manhwa card (has an open button) can be tapped for the floating card
    if(card.querySelector('[data-action="open"]')) card.classList.add('tap');
  });
  box.querySelectorAll('[data-action="open"]').forEach(b=> b.addEventListener('click',()=> openManhwa(b.dataset.id)));
  box.querySelectorAll('[data-action="edit"]').forEach(b=> b.addEventListener('click',()=> openManhwaForm(b.dataset.id)));
  box.querySelectorAll('[data-action="view"]').forEach(b=> b.addEventListener('click',()=> viewCollection(b.dataset.id)));
  box.querySelectorAll('[data-action="edit-h"]').forEach(b=> b.addEventListener('click',()=> openHeroineForm(b.dataset.id)));
}
$('#searchInput').addEventListener('input', renderSearch);
$('#searchResults').addEventListener('click', e=>{
  const card = e.target.closest('.card.tap');
  if(!card || e.target.closest('button, a, input')) return;             // buttons keep their own job
  showManhwaCard(card.dataset.id);
});

/* -------------------- More menu actions -------------------- */
document.querySelectorAll('.more-item').forEach(it=>{
  it.addEventListener('click', ()=>{
    Sound.click();
    const a = it.dataset.action;
    if(a==='add') openManhwaForm();
    else if(a==='manage') openManageModal();
    else if(a==='history') openHistoryModal();
    else if(a==='export') exportData();
    else if(a==='import') $('#importFile').click();
    else if(a==='receive') openReceiveModal();
    else if(a==='streak') openStreakModal();
    else if(a==='privacy') setPrivacy(!uiPrefs.privacy);
    else if(a==='swipe') openSwipe();
    else if(a==='stats') openStatsModal();
    else if(a==='evening') openEveningModal();
    else if(a==='rec-toggle') toggleRecommend();
    else if(a==='recommend') openRecommendSettings();
    else if(a==='whatsnew') openUpdatesModal();
    else if(a==='update') forceUpdate();
    else if(a==='install') triggerInstall();
  });
});

/* manage all manhwa */
function openManageModal(){
  if(state.manhwa.length===0){
    openModal('จัดการข้อมูล','<p style="text-align:center;color:var(--ink-soft);padding:20px;">ยังไม่มีมังฮวาให้จัดการ</p>');
    return;
  }
  const html = `<div class="manage-list">${state.manhwa.map(m=>`
    <div class="manage-row" data-id="${m.id}">
      <div class="thumb">${m.img?`<img src="${m.img}">`:'<span class="ph">만</span>'}</div>
      <div class="info"><b>${escapeHTML(m.title)}</b><small>${escapeHTML(m.url)}</small></div>
      <div class="acts">
        <button data-act="edit" aria-label="แก้ไข"><svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z" stroke="currentColor" stroke-width="2" fill="none"/></svg></button>
        <button class="del" data-act="del" aria-label="ลบ"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" stroke="currentColor" stroke-width="2" fill="none"/></svg></button>
      </div>
    </div>`).join('')}</div>`;
  openModal('จัดการมังฮวา', html);
  $('#modalBody').dataset.view = 'manage';
  $$('#modalBody .manage-row').forEach(row=>{
    const id = row.dataset.id;
    row.querySelector('[data-act="edit"]').onclick = ()=>{ closeModal(); openManhwaForm(id); };
    row.querySelector('[data-act="del"]').onclick = ()=> confirmDelete(`มังฮวานี้`, ()=>
      withUndo('ลบมังฮวาแล้ว', ()=>{
        state.manhwa = state.manhwa.filter(m=> m.id!==id);
        // also remove from collections
        state.collections.forEach(c => c.items = c.items.filter(i=> i!==id));
        saveState(); renderManhwa();
        openManageModal(); // refresh
      }, {after: ()=>{ if(!$('#modal').hidden && $('#modalBody').dataset.view === 'manage') openManageModal(); }})
    );
  });
}

/* history (with multi-select delete) */
function openHistoryModal(){
  if(state.history.length===0){
    openModal('ประวัติการดู','<p style="text-align:center;color:var(--ink-soft);padding:20px;">ยังไม่มีประวัติ</p>');
    return;
  }
  let selecting = false;
  const picked = new Set();
  openModal('ประวัติการดู', '');
  const body = $('#modalBody');
  body.dataset.view = 'history';
  const reopen = ()=>{ if(!$('#modal').hidden && $('#modalBody').dataset.view === 'history') openHistoryModal(); };

  const scroller = $('#modal .modal');
  function draw(){
    const keepScroll = scroller ? scroller.scrollTop : 0;
    // drop picks that no longer exist
    for(const id of [...picked]) if(!state.history.some(h=>h.id===id)) picked.delete(id);
    const rows = state.history.map(h=>{
      const d = new Date(h.openedAt);
      const time = d.toLocaleString('th-TH',{dateStyle:'medium',timeStyle:'short'});
      const m = state.manhwa.find(x=>x.id===h.manhwaId);
      const thumb = `<div class="thumb">${m?.img?`<img src="${m.img}">`:'<span class="ph">만</span>'}</div>`;
      const info = `<div class="info"><b>${escapeHTML(h.title)}</b><small>${time}</small></div>`;
      if(selecting){
        return `<label class="manage-row hist-row">
          <input type="checkbox" data-hid="${h.id}" ${picked.has(h.id)?'checked':''}>
          ${thumb}${info}
        </label>`;
      }
      return `<div class="manage-row">
        ${thumb}${info}
        <div class="acts">${m?`<button data-mid="${m.id}" aria-label="เปิดอีกครั้ง"><svg viewBox="0 0 24 24"><path d="M14 5h5v5M19 5L10 14M5 19h7" stroke="currentColor" stroke-width="2" fill="none"/></svg></button>`:''}</div>
      </div>`;
    }).join('');

    const n = picked.size;
    const allOn = n === state.history.length;
    body.innerHTML = `
      <div class="hist-toolbar">
        ${selecting
          ? `<span class="hist-count">เลือก ${n} / ${state.history.length}</span>
             <span style="display:flex;gap:6px;">
               <button class="btn-ghost sm" id="h_all">${allOn ? 'ล้าง' : 'ทั้งหมด'}</button>
               <button class="btn-ghost sm" id="h_cancel">ยกเลิก</button>
             </span>`
          : `<span class="hist-count">${state.history.length} รายการ</span>
             <button class="btn-ghost sm" id="h_select">เลือก</button>`}
      </div>
      <div class="history-list">${rows}</div>
      <div class="modal-actions">
        ${selecting
          ? `<button class="btn-danger" id="h_del" ${n?'':'disabled'}>ลบที่เลือก${n?` (${n})`:''}</button>`
          : `<button class="btn-ghost" id="h_clear">ล้างประวัติ</button>`}
      </div>`;

    if(selecting){
      body.querySelectorAll('input[data-hid]').forEach(cb=> cb.addEventListener('change', ()=>{
        if(cb.checked) picked.add(cb.dataset.hid); else picked.delete(cb.dataset.hid);
        Sound.click();
        draw();
      }));
      $('#h_all').onclick = ()=>{
        Sound.click();
        if(allOn) picked.clear(); else state.history.forEach(h=> picked.add(h.id));
        draw();
      };
      $('#h_cancel').onclick = ()=>{ Sound.click(); selecting = false; picked.clear(); draw(); };
      $('#h_del').onclick = ()=>{
        const ids = new Set(picked);
        if(!ids.size) return;
        confirmDelete(`ประวัติที่เลือก ${ids.size} รายการ`, ()=>
          withUndo(`ลบประวัติแล้ว ${ids.size} รายการ`, ()=>{
            state.history = state.history.filter(h=> !ids.has(h.id));
            saveState();
            openHistoryModal();
          }, {after: reopen})
        );
      };
    } else {
      body.querySelectorAll('[data-mid]').forEach(b=> b.onclick = ()=> openManhwa(b.dataset.mid));
      $('#h_select').onclick = ()=>{ Sound.click(); selecting = true; draw(); };
      $('#h_clear').onclick = ()=> confirmDelete('ประวัติทั้งหมด', ()=>
        withUndo('ล้างประวัติแล้ว', ()=>{ state.history = []; saveState(); openHistoryModal(); }, {after: reopen})
      );
    }
    if(scroller) scroller.scrollTop = keepScroll;
  }
  draw();
}

/* -------------------- Modal core -------------------- */
let onModalClose = null; // optional callback fired when the modal is dismissed
function openModal(title, bodyHTML){
  onModalClose = null;
  delete $('#modalBody').dataset.view;
  $('#modalTitle').textContent = title;
  $('#modalBody').innerHTML = bodyHTML;
  $('#modal').hidden = false;
  // bind close buttons (data-close)
  $$('#modalBody [data-close]').forEach(b=> b.addEventListener('click', closeModal));
}
function closeModal(){
  $('#modal').hidden = true;
  const f = onModalClose; onModalClose = null;
  if(f) f();
}
$('#modalClose').addEventListener('click', closeModal);
$('#modal').addEventListener('click', e=>{ if(e.target.id==='modal') closeModal(); });

/* -------------------- Undo -------------------- */
// Every delete / replace keeps a snapshot for a few seconds and shows an "เลิกทำ" bar.
// If something else was changed in the meantime the undo is refused (it would overwrite that change).
const UNDO_MS = 6000;
let undoTimer = null;
const cloneData = v => (typeof structuredClone === 'function') ? structuredClone(v) : JSON.parse(JSON.stringify(v));
function showUndo(msg, onUndo){
  let bar = $('#undoBar');
  if(!bar){
    bar = document.createElement('div');
    bar.id = 'undoBar'; bar.className = 'undo-bar'; bar.setAttribute('role', 'status');
    document.body.appendChild(bar);
  }
  bar.innerHTML = '<span></span><button type="button">เลิกทำ</button>';
  bar.firstChild.textContent = msg;
  bar.hidden = false;
  const btn = bar.querySelector('button');
  const hide = ()=>{ bar.hidden = true; btn.onclick = null; };       // also lets go of the snapshot
  btn.onclick = ()=>{ clearTimeout(undoTimer); hide(); Sound.click(); onUndo(); };
  clearTimeout(undoTimer);
  undoTimer = setTimeout(hide, UNDO_MS);
}
function refreshAll(){
  renderManhwa(); renderCollections(); renderHeroines();
  if($('#searchInput').value.trim()) renderSearch();
  renderStreakChip(); refreshBackupInfo();
}
// mutate() does the change (and calls saveState). opts.full: also snapshot streak / reading log (used by import).
async function withUndo(msg, mutate, opts){
  opts = opts || {};
  const snap = cloneData(state);
  const full = opts.full ? {streak: cloneData(streakState), log: cloneData(readLog), goal: cloneData(goalPrefs)} : null;
  await mutate();
  const rev = stateRev;
  showUndo(msg, async ()=>{
    if(stateRev !== rev){ toast('มีการแก้ไขอย่างอื่นไปแล้ว เลิกทำไม่ได้น้า 🥺'); Sound.warn(); return; }
    state = snap;
    if(full){
      streakState = ManhwaRec.normStreak(full.streak); await saveStreak();
      readLog = full.log; goalPrefs = full.goal; saveReadLog(); saveGoal();
    }
    await saveState(); flushState();
    refreshAll();
    if(opts.after) opts.after();
    toast('เลิกทำให้แล้วน้า 💕');
  });
}

/* -------------------- Confirm dialog -------------------- */
function confirmDelete(what, onConfirm){
  Sound.warn();
  openModal('ยืนยันการลบ', `
    <div class="confirm-text">
      ต้องการลบ <b>${escapeHTML(what)}</b> ใช่หรือไม่?<br>
      ลบแล้วมีปุ่ม “เลิกทำ” ให้กดได้ภายในไม่กี่วินาที
    </div>
    <div class="modal-actions">
      <button class="btn-ghost" data-close>ยกเลิก</button>
      <button class="btn-danger" id="confirmYes">
        <svg viewBox="0 0 24 24" class="ic"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" stroke="currentColor" stroke-width="2" fill="none"/></svg>
        ลบ
      </button>
    </div>
  `);
  $('#confirmYes').onclick = ()=>{ closeModal(); onConfirm(); };
}

/* -------------------- Export / Import -------------------- */
function exportData(){
  const blob = new Blob([JSON.stringify({...state, streak: streakState, readLog, goal: goalPrefs},null,2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const ts = new Date().toISOString().slice(0,10);
  a.href = url; a.download = `manhwa-backup-${ts}.json`;
  a.click();
  URL.revokeObjectURL(url);
  backupMeta.lastAt = Date.now(); saveBackupMeta(); refreshBackupInfo();
  toast('ดาวน์โหลด backup แล้ว');
  Sound.pop();
}

$('#importFile').addEventListener('change', async e=>{
  const f = e.target.files[0]; if(!f) return;
  try{
    const text = await f.text();
    const data = JSON.parse(text);
    if(!data || typeof data!=='object') throw 0;
    confirmDelete('ข้อมูลปัจจุบันทั้งหมด (จะถูกแทนที่)', ()=>
      withUndo('นำเข้าข้อมูลแล้ว', async ()=>{
        state = {
          manhwa: data.manhwa||[],
          collections: data.collections||[],
          heroines: data.heroines||[],
          history: data.history||[],
        };
        if(data.streak){ streakState = ManhwaRec.normStreak(data.streak); await saveStreak(); }
        if(data.readLog){ readLog = data.readLog; saveReadLog(); }
        if(data.goal){ goalPrefs = {...goalPrefs, ...data.goal}; saveGoal(); }
        swipe = null; saveSwipe();                                // today's deck belonged to the old library: pick a new one
        await saveState();
        backupMeta.lastAt = Date.now(); saveBackupMeta();        // it came from a backup file
        renderManhwa(); renderStreakChip(); refreshBackupInfo();
        showPage('manhwa');
      }, {full: true})
    );
  }catch(_){
    toast('ไฟล์ไม่ถูกต้อง'); Sound.warn();
  }
  e.target.value='';
});

/* ===========================================================
   SHARE SYSTEM
   No server: the selected items are serialised -> deflate -> base64url
   and placed in the URL hash:  https://your-app/#share=<code>
   The hash never leaves the browser, so nothing is uploaded anywhere.
   Default: the link is shown as QR code(s) (qr.js) so chat-app length limits
   don't matter. With "attach covers" it falls back to long links (covers are
   too big for a QR).
   Expiry: every link carries an expiry time (meta field "x", unix seconds).
   The sender's QR/links are wiped after SHARE_TTL_MS and the receiver refuses
   (and clears) a link whose time has passed.
=========================================================== */

/* ---------- encoding helpers ---------- */
function bytesToB64(bytes){
  let bin = '';
  for(let i=0;i<bytes.length;i+=0x8000) bin += String.fromCharCode.apply(null, bytes.subarray(i,i+0x8000));
  return btoa(bin);
}
function b64uEnc(bytes){
  return bytesToB64(bytes).replace(/\+/g,'-').replace(/\//g,'_').replace(/=+$/,'');
}
function b64uDec(str){
  str = str.replace(/-/g,'+').replace(/_/g,'/');
  while(str.length % 4) str += '=';
  const bin = atob(str);
  const out = new Uint8Array(bin.length);
  for(let i=0;i<bin.length;i++) out[i] = bin.charCodeAt(i);
  return out;
}
async function pipeBytes(bytes, transform, cap=Infinity){
  const reader = new Blob([bytes]).stream().pipeThrough(transform).getReader();
  const chunks = []; let total = 0;
  for(;;){
    const {done, value} = await reader.read();
    if(done) break;
    total += value.length;
    if(total > cap){ reader.cancel(); throw new Error('too-big'); }
    chunks.push(value);
  }
  const out = new Uint8Array(total); let o = 0;
  for(const c of chunks){ out.set(c,o); o += c.length; }
  return out;
}
const MAX_DECODED_BYTES = 4 * 1024 * 1024;   // v1 (old thumbnail links): zip-bomb guard
const MAX_TOTAL_BYTES   = 16 * 1024 * 1024;  // v2: whole link after base64 decode
const MAX_META_BYTES    = 2 * 1024 * 1024;   // v2: text part after inflate
const MAX_IMG_BYTES     = 4 * 1024 * 1024;   // v2: one cover
const MAX_ITEMS = 100;
const SHARE_TTL_MS = 60 * 60 * 1000;         // a share (QR / link) lives for 1 hour

/* ---------- image <-> bytes (covers are sent exactly as stored: no re-encode) ---------- */
function dataURLToBytes(d){
  if(typeof d !== 'string') return null;
  const c = d.indexOf(',');
  if(c < 0 || !/^data:image\/(jpeg|png|webp);base64$/.test(d.slice(0, c))) return null;
  try{ return b64uDec(d.slice(c+1)); }catch(_){ return null; }
}
function sniffImageMime(b){       // trust the bytes, not the label (SVG etc. is rejected)
  if(b.length > 3 && b[0]===0xFF && b[1]===0xD8 && b[2]===0xFF) return 'image/jpeg';
  if(b.length > 8 && b[0]===0x89 && b[1]===0x50 && b[2]===0x4E && b[3]===0x47) return 'image/png';
  if(b.length > 12 && b[0]===0x52 && b[1]===0x49 && b[2]===0x46 && b[3]===0x46 &&
     b[8]===0x57 && b[9]===0x45 && b[10]===0x42 && b[11]===0x50) return 'image/webp';
  return '';
}

/* ---------- v2 link format ----------
   code = kind + base64url( [uint32 metaLen][meta][img0][img1]... )
   kind 'b' = meta is deflate-raw compressed JSON, 'c' = plain JSON (fallback)
   meta = {v:2, x, items:[{t,u,d?,e?,n}]}  x = expiry (unix seconds), n = byte length of that item's cover (0 = none)
   Only the text is compressed: JPEG bytes don't compress, and raw bytes avoid
   the ~33% penalty of base64-inside-JSON that v1 links had.
   Old v1 links ('z' / 'p') are still readable. */
async function encodeShareV2(entries, expiresAt){
  const meta = {v:2, x: Math.floor(expiresAt/1000), items: entries.map(e=>{
    const o = {t:e.t, u:e.u, n: e.img ? e.img.length : 0};
    if(e.d) o.d = e.d;
    if(e.e !== undefined) o.e = e.e;
    return o;
  })};
  let metaBytes = new TextEncoder().encode(JSON.stringify(meta));
  let kind = 'c';
  if(typeof CompressionStream === 'function'){
    try{ metaBytes = await pipeBytes(metaBytes, new CompressionStream('deflate-raw')); kind = 'b'; }catch(_){}
  }
  const imgTotal = entries.reduce((n,e)=> n + (e.img ? e.img.length : 0), 0);
  const out = new Uint8Array(4 + metaBytes.length + imgTotal);
  new DataView(out.buffer).setUint32(0, metaBytes.length);
  out.set(metaBytes, 4);
  let off = 4 + metaBytes.length;
  for(const e of entries) if(e.img){ out.set(e.img, off); off += e.img.length; }
  return kind + b64uEnc(out);
}
async function decodeShare(code){
  const kind = code[0], bytes = b64uDec(code.slice(1));
  if(kind === 'b' || kind === 'c'){
    if(bytes.length < 5 || bytes.length > MAX_TOTAL_BYTES) throw new Error('too-big');
    const metaLen = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(0);
    if(metaLen === 0 || 4 + metaLen > bytes.length) throw new Error('bad-payload');
    let metaBytes = bytes.subarray(4, 4 + metaLen);
    if(kind === 'b'){
      if(typeof DecompressionStream !== 'function') throw new Error('no-decompress');
      metaBytes = await pipeBytes(metaBytes, new DecompressionStream('deflate-raw'), MAX_META_BYTES);
    } else if(metaBytes.length > MAX_META_BYTES) throw new Error('too-big');
    const meta = JSON.parse(new TextDecoder().decode(metaBytes));
    if(!meta || meta.v !== 2 || !Array.isArray(meta.items)) throw new Error('bad-payload');
    let off = 4 + metaLen;
    const items = [];
    for(const x of meta.items.slice(0, MAX_ITEMS)){
      const o = (x && typeof x === 'object') ? x : {};
      const n = (Number.isInteger(o.n) && o.n >= 0) ? o.n : 0;
      if(n > MAX_IMG_BYTES || off + n > bytes.length) throw new Error('bad-payload');
      items.push({t:o.t, u:o.u, d:o.d, e:o.e, bytes: n ? bytes.subarray(off, off + n) : null});
      off += n;
    }
    return {v:2, x:meta.x, items};
  }
  // ---- v1 (legacy thumbnail links)
  let out;
  if(kind === 'z'){
    if(typeof DecompressionStream !== 'function') throw new Error('no-decompress');
    out = await pipeBytes(bytes, new DecompressionStream('deflate-raw'), MAX_DECODED_BYTES);
  } else if(kind === 'p'){
    if(bytes.length > MAX_DECODED_BYTES) throw new Error('too-big');
    out = bytes;
  } else throw new Error('bad-kind');
  return JSON.parse(new TextDecoder().decode(out));
}

/* ---------- incoming data validation (never trust a link) ---------- */
function safeHttpUrl(u){
  try{
    const p = new URL(String(u||'').trim());
    return (p.protocol==='http:' || p.protocol==='https:') ? p.href : '';
  }catch(_){ return ''; }
}
const normKey = u => (safeHttpUrl(u) || String(u||'').trim()).replace(/\/+$/,'').toLowerCase();

/* returns the expiry time (ms). Throws 'expired' / 'legacy' / 'bad-payload'. */
function checkShareExpiry(payload){
  if(!payload || typeof payload !== 'object') throw new Error('bad-payload');
  if(payload.v === 1) throw new Error('legacy');                   // old thumbnail links never expired
  if(payload.v !== 2) throw new Error('bad-payload');
  if(typeof payload.x !== 'number' || !isFinite(payload.x)) throw new Error('legacy');   // v2 link made before expiry existed
  const expiresAt = payload.x * 1000;
  if(Date.now() >= expiresAt){
    const e = new Error('expired'); e.expiresAt = expiresAt; throw e;
  }
  return expiresAt;
}
function fmtDateTime(ms){
  try{ return new Date(ms).toLocaleString([], {dateStyle:'medium', timeStyle:'short'}); }
  catch(_){ return new Date(ms).toLocaleString(); }
}

function sanitizeIncoming(payload){
  if(!payload || !Array.isArray(payload.items) || (payload.v !== 1 && payload.v !== 2)) throw new Error('bad-payload');
  return payload.items.slice(0, MAX_ITEMS).map(x=>{
    if(!x || typeof x !== 'object') return null;
    const url = safeHttpUrl(x.u);                       // only http(s) links
    const title = String(x.t||'').trim().slice(0,200);
    if(!url || !title) return null;
    const desc = String(x.d||'').trim().slice(0,1000);
    let img = '';
    if(payload.v === 2){
      const mime = x.bytes && x.bytes.length <= MAX_IMG_BYTES ? sniffImageMime(x.bytes) : '';
      if(mime) img = 'data:' + mime + ';base64,' + bytesToB64(x.bytes);   // stored exactly as received
    } else {
      const b64 = typeof x.i === 'string' ? x.i : '';
      if(b64 && b64.length < 150000 && /^[A-Za-z0-9+/=]+$/.test(b64)) img = 'data:image/jpeg;base64,' + b64;
    }
    const ep = (Number.isInteger(x.e) && x.e >= 0 && x.e <= EP_MAX) ? x.e : undefined;
    return {title, url, desc, img, ep};
  }).filter(Boolean);
}

/* find a share code inside a full URL, "#share=..." or a bare code */
function extractShareCode(text){
  const t = String(text||'').trim();
  if(!t) return '';
  const m = t.match(/share=([A-Za-z0-9_-]+)/);
  if(m) return m[1];
  const bare = t.replace(/\s+/g,'');
  return /^[zpbc][A-Za-z0-9_-]{8,}$/.test(bare) ? bare : '';
}
function clearShareHash(){
  if(/share=/.test(location.hash)){
    try{ history.replaceState(null, '', location.pathname + location.search); }catch(_){ location.hash=''; }
  }
}

/* ---------- selection mode ---------- */
let selectMode = false;
const selectedIds = new Set();

function setSelectMode(on){
  selectMode = on;
  selectedIds.clear();
  document.body.classList.toggle('selecting', on);
  $('#selectBar').hidden = !on;
  renderManhwa();
  if(on) updateSelectBar();
}
function updateSelectBar(){
  const n = selectedIds.size;
  $('#selCount').innerHTML = '<span class="lbl">เลือก </span>' + n;
  $('#selShare').disabled = n === 0;
  $('#selDelete').disabled = n === 0;
  $('#selAll').textContent = (n === state.manhwa.length && n > 0) ? 'ล้าง' : 'ทั้งหมด';
}
$('#btnSelectMode').addEventListener('click', ()=>{ Sound.click(); setSelectMode(true); });
$('#selCancel').addEventListener('click', ()=>{ Sound.click(); setSelectMode(false); });
$('#selAll').addEventListener('click', ()=>{
  Sound.click();
  if(selectedIds.size === state.manhwa.length) selectedIds.clear();
  else state.manhwa.forEach(m=> selectedIds.add(m.id));
  $$('#manhwaGrid .card').forEach(c=> c.classList.toggle('selected', selectedIds.has(c.dataset.id)));
  updateSelectBar();
});
$('#manhwaGrid').addEventListener('click', e=>{
  if(!selectMode) return;
  const card = e.target.closest('.card'); if(!card) return;
  const id = card.dataset.id;
  if(selectedIds.has(id)) selectedIds.delete(id); else selectedIds.add(id);
  card.classList.toggle('selected', selectedIds.has(id));
  Sound.click();
  updateSelectBar();
});
$('#selShare').addEventListener('click', ()=>{
  if(selectedIds.size) openShareModal();
});
$('#selDelete').addEventListener('click', ()=>{
  const ids = new Set(selectedIds);
  if(!ids.size) return;
  confirmDelete(`มังฮวาที่เลือก ${ids.size} เรื่อง`, ()=>
    withUndo(`ลบแล้ว ${ids.size} เรื่อง`, ()=>{
      state.manhwa = state.manhwa.filter(m=> !ids.has(m.id));
      state.collections.forEach(c => c.items = c.items.filter(i=> !ids.has(i)));  // keep collections consistent
      selectedIds.clear();
      saveState();
      renderManhwa();          // stays in select mode (resets itself if the library is now empty)
    })
  );
});

/* ---------- building links ---------- */
const SHARE_PREFIX = '#share=';

/* Covers go in exactly as stored (no re-encode => no quality loss). A big selection is
   split into several links so that each one stays under maxChars. */
async function buildShareLinks(items, withImg, maxChars, expiresAt){
  const base = location.href.split('#')[0];
  let skipped = 0;
  const prepared = items.map(m=>{
    let img = null;
    if(withImg && m.img){
      const b = dataURLToBytes(m.img);
      if(b && b.length <= MAX_IMG_BYTES) img = b; else skipped++;
    }
    const e = {t:m.title, u:m.url, img};
    if(m.desc) e.d = m.desc;
    if(Number.isInteger(m.ep)) e.e = m.ep;
    const textLen = m.title.length + m.url.length + (m.desc||'').length;
    e.cost = Math.ceil(((img ? img.length : 0) + textLen*3 + 40) * 4/3);   // est. URL chars
    return e;
  });
  const startCost = base.length + SHARE_PREFIX.length + 64;
  const groups = []; let cur = [], curCost = startCost;
  for(const e of prepared){
    if(cur.length && (curCost + e.cost > maxChars || cur.length >= MAX_ITEMS)){
      groups.push(cur); cur = []; curCost = startCost;
    }
    cur.push(e); curCost += e.cost;
  }
  if(cur.length) groups.push(cur);
  const links = [];
  for(const g of groups){
    const url = base + SHARE_PREFIX + await encodeShareV2(g, expiresAt);
    links.push({url, count:g.length, len:url.length});
  }
  return {links, skipped};
}

/* ---------- QR codes (text only) ----------
   A QR holds ~2,950 bytes, so a big selection is split into several codes.
   Groups are sized by really encoding them (not by an estimate), so every code is
   guaranteed to fit. Episode numbers (ep) travel along; covers do not (too big). */
const QR_MAX_CHARS = QR.maxBytes(40, 'L');
async function buildQrCodes(items, expiresAt){
  const base = location.href.split('#')[0];
  const entries = items.map(m=>{
    const e = {t:m.title, u:m.url, img:null};
    if(m.desc) e.d = m.desc;
    if(Number.isInteger(m.ep)) e.e = m.ep;
    return e;
  });
  const urlOf = async g => base + SHARE_PREFIX + await encodeShareV2(g, expiresAt);
  const groups = []; let cur = [], curUrl = '', skipped = 0;
  for(const e of entries){
    if(cur.length){
      const u = await urlOf([...cur, e]);
      if(u.length <= QR_MAX_CHARS && cur.length < MAX_ITEMS){ cur.push(e); curUrl = u; continue; }
      groups.push({url:curUrl, count:cur.length}); cur = []; curUrl = '';
    }
    const u1 = await urlOf([e]);
    if(u1.length > QR_MAX_CHARS){ skipped++; continue; }     // one entry alone is too big for a QR
    cur = [e]; curUrl = u1;
  }
  if(cur.length) groups.push({url:curUrl, count:cur.length});
  const codes = groups.map(g=> ({...g, len:g.url.length, qr:QR.encode(g.url, ['M','L'])}));
  return {codes, skipped};
}

/* Draws the QR (4-module quiet zone) at >=1000px so a saved/sent image stays
   scannable even after a chat app recompresses it.
   `caption` (optional) = [line1, line2] drawn under the code (download only). */
function renderQRCanvas(qr, caption){
  const quiet = 4;
  const scale = Math.max(4, Math.ceil(1000 / (qr.size + quiet*2)));
  const side = (qr.size + quiet*2) * scale;
  const capH = caption ? Math.round(side * 0.14) : 0;
  const c = document.createElement('canvas');
  c.width = side; c.height = side + capH;
  const g = c.getContext('2d');
  g.fillStyle = '#fff'; g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#000';
  for(let y=0; y<qr.size; y++){
    for(let x=0; x<qr.size; x++){
      if(qr.modules[y][x]) g.fillRect((x+quiet)*scale, (y+quiet)*scale, scale, scale);
    }
  }
  if(caption){
    const fs = Math.round(side / 26);
    const fam = 'system-ui, -apple-system, "Noto Sans Thai", "Segoe UI", sans-serif';
    g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillStyle = '#3d2230'; g.font = `600 ${fs}px ${fam}`;
    g.fillText(caption[0], side/2, side + capH*0.32, side*0.94);
    g.fillStyle = '#7a5868'; g.font = `${Math.round(fs*0.85)}px ${fam}`;
    g.fillText(caption[1], side/2, side + capH*0.70, side*0.94);
  }
  return c;
}
const fmtCountdown = ms => {
  const s = Math.max(0, Math.ceil(ms/1000));
  return String(Math.floor(s/60)).padStart(2,'0') + ':' + String(s%60).padStart(2,'0');
};
const canvasToBlob = canvas => new Promise(res => canvas.toBlob(res, 'image/png'));
function canShareFiles(){
  try{
    return typeof navigator.share === 'function' && typeof navigator.canShare === 'function'
      && navigator.canShare({files:[new File([''], 'x.png', {type:'image/png'})]});
  }catch(_){ return false; }
}

/* ---------- share modal ---------- */
async function copyText(text){
  if(navigator.clipboard && window.isSecureContext) return navigator.clipboard.writeText(text);
  const ta = document.createElement('textarea');       // fallback (also copes with very long text)
  ta.value = text; ta.setAttribute('readonly','');
  ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
  document.body.appendChild(ta); ta.select();
  let ok = false;
  try{ ok = document.execCommand('copy'); }catch(_){}
  ta.remove();
  if(!ok) throw new Error('copy-failed');
}
function fmtLen(n){
  return n < 10000 ? `${n.toLocaleString()} ตัวอักษร`
                   : `${Math.round(n/1000).toLocaleString()}K ตัวอักษร (~${(n/1048576).toFixed(2)} MB)`;
}
const LONG_LINK = 100000;     // above this, chat apps are likely to cut the link

async function openShareModal(){
  const items = state.manhwa
    .filter(m => selectedIds.has(m.id))
    .sort((a,b)=> b.createdAt - a.createdAt);
  if(!items.length) return;
  const hasAnyImg = items.some(m=> m.img);
  const isLocal = location.protocol==='file:' || /^(localhost|127\.|192\.168\.|10\.|\[?::1)/.test(location.hostname);
  const canNativeShare = typeof navigator.share === 'function';
  const canShareImg = canShareFiles();

  // The 1-hour clock starts when the dialog opens and is NOT reset by re-building
  // (toggling covers etc.), so it can't be stretched.
  const expiresAt = Date.now() + SHARE_TTL_MS;

  openModal('แชร์มังฮวา', `
    <div class="share-sum">กำลังแชร์ <b>${items.length}</b> เรื่อง — ให้อีกฝ่ายสแกน QR นี้ จะเห็นตัวอย่างก่อน แล้วเลือกรับหรือปฏิเสธได้</div>
    ${hasAnyImg ? `
    <label class="toggle-row">
      <input type="checkbox" id="s_img">
      <span>แนบรูปปก (คุณภาพเดิม)<small>รูปใหญ่เกินกว่าจะใส่ใน QR ได้ — ถ้าเปิด จะเปลี่ยนเป็นลิงก์ยาว (แบ่งหลายลิงก์ตามขนาด) ที่ต้องคัดลอกส่งทางแชท</small></span>
    </label>
    <div class="field" id="s_sizeWrap" hidden>
      <label>ขนาดสูงสุดต่อลิงก์</label>
      <select id="s_size" class="share-size">
        <option value="250000">เล็ก (~250,000 ตัวอักษร)</option>
        <option value="500000" selected>กลาง (~500,000 ตัวอักษร) — แนะนำ</option>
        <option value="1000000">ใหญ่ (~1,000,000 ตัวอักษร)</option>
      </select>
    </div>` : ''}
    <div id="s_qrView">
      <div class="qr-box" id="s_box">
        <canvas id="s_qr" class="qr-canvas" aria-label="QR code"></canvas>
        <div class="qr-overlay" id="s_ovl">กำลังสร้าง QR...</div>
      </div>
      <div class="qr-pager" id="s_pager" hidden>
        <button class="btn-ghost sm" id="s_prev" aria-label="QR ก่อนหน้า">‹</button>
        <span id="s_pg"></span>
        <button class="btn-ghost sm" id="s_next" aria-label="QR ถัดไป">›</button>
      </div>
    </div>
    <div id="s_list" hidden></div>
    <div class="qr-timer" id="s_timer"></div>
    <div class="share-meta" id="s_meta"></div>
    <div class="share-note" id="s_note" hidden>ลิงก์ยาวแบบนี้เปิดใน Chrome ได้ (ข้อมูลอยู่ในลิงก์เอง ไม่ผ่านเซิร์ฟเวอร์) แต่แอปแชตบางแอปจะตัดหรือไม่รับข้อความที่ยาวมาก ถ้าผู้รับเปิดแล้วขึ้นว่าลิงก์ไม่สมบูรณ์ ให้ลองลดขนาดต่อลิงก์ หรือปิด “แนบรูปปก” แล้วใช้ QR แทน</div>
    ${isLocal ? `<div class="share-note">ตอนนี้เปิดแอปจากที่อยู่ในเครื่อง (${escapeHTML(location.hostname||'file')}) — QR/ลิงก์นี้จะใช้ไม่ได้บนเครื่องคนอื่นจนกว่าจะ deploy แอปขึ้นเว็บ (Netlify / GitHub Pages ฯลฯ)</div>` : ''}
    <div class="modal-actions" id="s_qrActions">
      ${canShareImg ? '<button class="btn-ghost" id="s_native" disabled>ส่งรูป QR</button>' : ''}
      <button class="btn-primary" id="s_dl" disabled>บันทึกรูป QR</button>
    </div>
  `);

  const box = $('#s_box'), canvas = $('#s_qr'), ovl = $('#s_ovl');
  const qrView = $('#s_qrView'), qrActions = $('#s_qrActions'), list = $('#s_list'), note = $('#s_note');
  const pager = $('#s_pager'), pg = $('#s_pg');
  const timerEl = $('#s_timer'), meta = $('#s_meta');
  const dlBtn = $('#s_dl'), nativeBtn = $('#s_native');
  const imgToggle = $('#s_img'), sizeSel = $('#s_size'), sizeWrap = $('#s_sizeWrap');
  let token = 0, expired = false, tick = null;
  let codes = [], qi = 0, links = [];

  const setQrButtons = on => { dlBtn.disabled = !on; if(nativeBtn) nativeBtn.disabled = !on; };
  const showOverlay = (text, cls) => {
    canvas.getContext('2d').clearRect(0, 0, canvas.width, canvas.height);
    box.className = 'qr-box ' + (cls || '');
    ovl.textContent = text;
  };
  const captionFor = c => [
    `Manhwa Library · ${c.count} เรื่อง` + (codes.length > 1 ? ` · ชุด ${qi+1}/${codes.length}` : ''),
    `ใช้ได้ถึง ${fmtDateTime(expiresAt)} (1 ชั่วโมง)`
  ];

  function cleanup(){
    clearInterval(tick);
    document.removeEventListener('visibilitychange', update);
  }
  /* wipe everything that could still hold the data */
  function expireNow(){
    if(expired) return;
    expired = true; token++;                  // also cancels any in-flight build
    cleanup();
    codes = []; links = [];
    list.innerHTML = ''; list.hidden = true; note.hidden = true; pager.hidden = true;
    qrView.hidden = false; qrActions.hidden = false;
    showOverlay('หมดอายุแล้ว — ลบแล้ว\nปิดหน้าต่างนี้แล้วกดแชร์ใหม่เพื่อสร้างใหม่', 'expired');
    timerEl.textContent = 'หมดอายุแล้ว'; timerEl.className = 'qr-timer expired';
    meta.textContent = ''; meta.className = 'share-meta';
    setQrButtons(false);
    if(imgToggle) imgToggle.disabled = true;
    if(sizeSel) sizeSel.disabled = true;
  }
  function update(){
    if(!box.isConnected){ cleanup(); return; }    // this dialog was replaced by another one
    const left = expiresAt - Date.now();
    if(left <= 0){ expireNow(); return; }
    timerEl.textContent = `หมดอายุใน ${fmtCountdown(left)} นาที (${fmtDateTime(expiresAt)})`;
    timerEl.className = 'qr-timer' + (left < 5*60*1000 ? ' soon' : '');
  }

  /* ----- QR view ----- */
  function showQR(){
    const c = codes[qi];
    const img = renderQRCanvas(c.qr);
    canvas.width = img.width; canvas.height = img.height;
    canvas.getContext('2d').drawImage(img, 0, 0);
    box.className = 'qr-box ready';
    pager.hidden = codes.length < 2;
    pg.textContent = `QR ${qi+1}/${codes.length} · ${c.count} เรื่อง`;
    meta.textContent = `ข้อมูล ${c.len.toLocaleString()} ตัวอักษร · QR เวอร์ชัน ${c.qr.version}`;
    meta.className = 'share-meta';
    if(c.qr.version >= 25){
      meta.textContent += ' — หนาแน่นมาก สแกนจากหน้าจออาจยาก ให้บันทึก/ส่งเป็นรูปแทน';
      meta.className = 'share-meta warn';
    }
  }
  const go = d => { if(codes.length < 2) return; qi = (qi + d + codes.length) % codes.length; Sound.click(); showQR(); };
  $('#s_prev').addEventListener('click', ()=> go(-1));
  $('#s_next').addEventListener('click', ()=> go(1));

  /* ----- long-link view (covers on) ----- */
  function renderLinks(res){
    links = res.links;
    const total = links.length;
    const anyLong = links.some(l=> l.len > LONG_LINK);
    list.innerHTML = links.map((l,i)=>`
      <div class="share-link">
        <div class="share-link-head">
          <b>${total>1 ? `ลิงก์ ${i+1}/${total}` : 'ลิงก์แชร์'}</b>
          <small class="${l.len>LONG_LINK?'warn':''}">${l.count} เรื่อง · ${fmtLen(l.len)}</small>
        </div>
        <input type="text" class="share-url" readonly value="${escapeHTML(l.url.slice(0,70))}…" aria-label="ลิงก์">
        <div class="modal-actions">
          ${canNativeShare ? `<button class="btn-ghost" data-share="${i}">แชร์ผ่านแอป</button>` : ''}
          <button class="btn-primary" data-copy="${i}">คัดลอกลิงก์</button>
        </div>
      </div>`).join('') +
      (res.skipped ? `<div class="share-meta warn">มี ${res.skipped} เรื่องที่รูปปกใหญ่เกินไป จึงไม่ได้แนบรูป</div>` : '') +
      (total>1 ? `<div class="share-meta">ผู้รับเปิดทีละลิงก์ แล้วกด “ยอมรับ” ของแต่ละลิงก์</div>` : '');
    note.hidden = !anyLong;
  }

  async function build(){
    if(expired) return;
    const my = ++token;
    const withImg = !!(hasAnyImg && imgToggle.checked);
    codes = []; links = []; qi = 0;
    setQrButtons(false); note.hidden = true; pager.hidden = true;
    meta.textContent = ''; meta.className = 'share-meta';
    if(sizeWrap) sizeWrap.hidden = !withImg;
    qrView.hidden = withImg; qrActions.hidden = withImg; list.hidden = !withImg;

    if(!withImg){
      showOverlay('กำลังสร้าง QR...', '');
      let res;
      try{ res = await buildQrCodes(items, expiresAt); }
      catch(_){ if(my === token) showOverlay('สร้าง QR ไม่สำเร็จ', 'error'); return; }
      if(my !== token || expired) return;     // superseded or expired meanwhile
      if(!res.codes.length){
        showOverlay('ข้อมูลของเรื่องที่เลือกยาวเกินกว่าจะใส่ใน QR ได้', 'error');
        meta.textContent = 'ลองตัดคำอธิบายให้สั้นลง'; meta.className = 'share-meta warn';
        return;
      }
      codes = res.codes; showQR(); setQrButtons(true);
      if(res.skipped){
        meta.textContent += ` · มี ${res.skipped} เรื่องที่ข้อมูลยาวเกินกว่าจะใส่ QR จึงถูกข้ามไป`;
        meta.className = 'share-meta warn';
      }
    } else {
      list.innerHTML = '<div class="share-meta">กำลังสร้างลิงก์...</div>';
      const maxChars = parseInt(sizeSel.value, 10);
      let res;
      try{ res = await buildShareLinks(items, true, maxChars, expiresAt); }
      catch(_){ if(my === token) list.innerHTML = '<div class="share-meta warn">สร้างลิงก์ไม่สำเร็จ (หน่วยความจำไม่พอ?) ลองเลือกน้อยลงหรือปิดรูปปก</div>'; return; }
      if(my !== token || expired) return;
      renderLinks(res);
    }
  }

  async function makeFile(){
    const c = codes[qi];
    if(expired || !c) return null;
    const blob = await canvasToBlob(renderQRCanvas(c.qr, captionFor(c)));
    if(!blob) return null;
    const d = new Date(), p = n => String(n).padStart(2,'0');
    const part = codes.length > 1 ? `-${qi+1}of${codes.length}` : '';
    return {blob, name:`manhwa-share-qr-${d.getFullYear()}${p(d.getMonth()+1)}${p(d.getDate())}-${p(d.getHours())}${p(d.getMinutes())}${part}.png`};
  }
  dlBtn.addEventListener('click', async ()=>{
    const f = await makeFile();
    if(!f){ toast(expired ? 'หมดอายุแล้ว' : 'บันทึกรูปไม่สำเร็จ'); return; }
    const href = URL.createObjectURL(f.blob);
    const a = document.createElement('a');
    a.href = href; a.download = f.name;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(()=> URL.revokeObjectURL(href), 2000);
    toast('บันทึกรูป QR แล้ว'); Sound.pop();
  });
  if(nativeBtn) nativeBtn.addEventListener('click', async ()=>{
    const f = await makeFile();
    if(!f){ toast(expired ? 'หมดอายุแล้ว' : 'สร้างรูปไม่สำเร็จ'); return; }
    try{ await navigator.share({files:[new File([f.blob], f.name, {type:'image/png'})], title:'만화 — Manhwa Library'}); }
    catch(_){ /* user cancelled */ }
  });

  /* long-link actions (copy / native share) */
  list.addEventListener('focusin', e=>{ if(e.target.matches('.share-url')) e.target.select(); });
  list.addEventListener('click', async e=>{
    const c = e.target.closest('[data-copy]'), sh = e.target.closest('[data-share]');
    if(expired) return;
    if(c){
      try{ await copyText(links[+c.dataset.copy].url); toast('คัดลอกลิงก์แล้ว'); Sound.pop(); }
      catch(_){ toast('คัดลอกไม่สำเร็จ — ลองลดขนาดต่อลิงก์'); Sound.warn(); }
    } else if(sh){
      const l = links[+sh.dataset.share];
      try{ await navigator.share({title:'만화 — Manhwa Library', text:`แชร์มังฮวา ${l.count} เรื่อง`, url: l.url}); }
      catch(err){ if(err && err.name !== 'AbortError') toast('แชร์ผ่านแอปไม่สำเร็จ (ลิงก์ยาวเกินไป?) ลองกดคัดลอกแทน'); }
    }
  });
  if(imgToggle) imgToggle.addEventListener('change', build);
  if(sizeSel) sizeSel.addEventListener('change', build);

  onModalClose = ()=>{ cleanup(); codes = []; links = []; token++; };   // drop the data when the dialog closes
  update();
  tick = setInterval(update, 1000);
  document.addEventListener('visibilitychange', update);                  // timers are throttled in background tabs
  build();
}

/* ---------- receive: preview + accept / deny ---------- */
function hostOf(u){ try{ return new URL(u).hostname.replace(/^www\./,''); }catch(_){ return u; } }

/* dead-end dialog for a QR/link that can't be used any more */
function showShareEnded(kind, expiresAt){
  const title = kind === 'expired' ? 'QR / ลิงก์นี้หมดอายุแล้ว' : 'ลิงก์รูปแบบเก่า';
  const text = kind === 'expired'
    ? `ลิงก์แชร์ใช้ได้ <b>1 ชั่วโมง</b> หลังสร้าง และหมดอายุเมื่อ <b>${escapeHTML(fmtDateTime(expiresAt))}</b><br>แอปจะไม่รับข้อมูลจากลิงก์นี้อีก และลบลิงก์ออกจากแถบที่อยู่แล้ว — ขอให้ผู้แชร์สร้าง QR ใหม่`
    : 'ลิงก์นี้สร้างจากแอปเวอร์ชันเก่าที่ไม่มีวันหมดอายุ จึงไม่รองรับอีกต่อไป<br>ขอให้ผู้แชร์สร้าง QR ใหม่';
  openModal(title, `
    <div class="confirm-text">${text}</div>
    <div class="modal-actions"><button class="btn-primary" data-close>เข้าใจแล้ว</button></div>
  `);
  Sound.warn();
}

async function showReceive(code, fromHash){
  let items, expiresAt;
  try{
    const payload = await decodeShare(code);
    expiresAt = checkShareExpiry(payload);
    items = sanitizeIncoming(payload);
  }catch(err){
    const msg = err && err.message;
    if(fromHash) clearShareHash();           // an expired/invalid link is removed from the address bar
    if(msg === 'expired' || msg === 'legacy'){
      showShareEnded(msg, err.expiresAt);
      return false;
    }
    toast(msg === 'no-decompress' ? 'เบราว์เซอร์นี้เก่าเกินไปสำหรับลิงก์นี้' : 'ลิงก์แชร์ไม่ถูกต้องหรือไม่สมบูรณ์');
    Sound.warn();
    return false;
  }
  if(!items.length){
    toast('ลิงก์นี้ไม่มีรายการที่ใช้ได้');
    if(fromHash) clearShareHash();
    return false;
  }
  const have = new Set(state.manhwa.map(m=> normKey(m.url)));
  const seen = new Set();
  items.forEach(it=>{
    const k = normKey(it.url);
    it.dup = have.has(k) || seen.has(k);   // already in library (or repeated inside the link)
    seen.add(k);
  });
  const newCount = items.filter(i=>!i.dup).length;

  const rows = items.map((it,i)=>`
    <label class="manage-row recv-row ${it.dup?'off':''}">
      <input type="checkbox" data-i="${i}" ${it.dup?'':'checked'}>
      <div class="thumb">${it.img?`<img src="${it.img}" alt="">`:'<span class="ph">만</span>'}</div>
      <div class="info">
        <b>${escapeHTML(it.title)}</b>
        <small class="host">${escapeHTML(hostOf(it.url))}${Number.isInteger(it.ep) ? ' · ตอนที่ ' + it.ep : ''}</small>
        ${it.desc?`<div class="rdesc">${escapeHTML(it.desc)}</div>`:''}
      </div>
      ${it.dup?'<span class="badge-dup">มีอยู่แล้ว</span>':''}
    </label>`).join('');

  openModal('มีคนแชร์มังฮวามาให้คุณ', `
    <div class="recv-intro">ได้รับ <b>${items.length}</b> เรื่อง — ติ๊กเลือกเรื่องที่ต้องการเก็บ แล้วกด <b>ยอมรับ</b><br><small>ลิงก์นี้ใช้ได้ถึง ${escapeHTML(fmtDateTime(expiresAt))}</small></div>
    <div class="recv-bar"><span id="rv_count"></span><button id="rv_all"></button></div>
    <div class="recv-list">${rows}</div>
    <div class="recv-hint">ตัวอย่างนี้ยังไม่ถูกบันทึก — จะเพิ่มเข้าคลังเมื่อกด “ยอมรับ” เท่านั้น ตรวจสอบโดเมนของลิงก์ก่อนเปิดเสมอ</div>
    <div class="modal-actions">
      <button class="btn-ghost" id="rv_deny">ปฏิเสธ</button>
      <button class="btn-primary" id="rv_accept">ยอมรับ</button>
    </div>
  `);
  onModalClose = ()=> clearShareHash();   // closing the preview = not accepted; don't re-show on reload

  const boxes = [...$$('#modalBody .recv-row input')];
  function refresh(){
    const n = boxes.filter(b=>b.checked).length;
    $('#rv_count').textContent = `เลือกแล้ว ${n} / ${items.length}`;
    $('#rv_accept').textContent = n ? `ยอมรับ (${n})` : 'ยอมรับ';
    $('#rv_accept').disabled = n === 0;
    $('#rv_all').textContent = n === items.length ? 'ยกเลิกทั้งหมด' : 'เลือกทั้งหมด';
    boxes.forEach(b=>{ const r=b.closest('.recv-row'); r.classList.toggle('off', !b.checked); r.classList.toggle('on', b.checked); });
  }
  boxes.forEach(b=> b.addEventListener('change', refresh));
  $('#rv_all').addEventListener('click', ()=>{
    const all = boxes.every(b=>b.checked);
    boxes.forEach(b=> b.checked = !all);
    refresh();
  });
  refresh();

  $('#rv_deny').addEventListener('click', ()=>{
    closeModal();                          // hook clears the hash
    toast('ปฏิเสธแล้ว'); Sound.soft();
  });
  $('#rv_accept').addEventListener('click', ()=>{
    if(Date.now() >= expiresAt){            // preview was left open past the deadline
      closeModal();
      showShareEnded('expired', expiresAt);
      return;
    }
    const picked = boxes.filter(b=>b.checked).map(b=> items[+b.dataset.i]);
    if(!picked.length) return;
    const now = Date.now();
    picked.forEach((it,idx)=>{
      // keep the shared order: earlier in the list = newer createdAt
      const item = {id:uid(), title:it.title, url:it.url, desc:it.desc, img:it.img, createdAt: now + (picked.length-idx)};
      if(Number.isInteger(it.ep)) item.ep = it.ep;
      state.manhwa.push(item);
    });
    saveState();
    closeModal();
    if(selectMode) setSelectMode(false);
    showPage('manhwa');
    toast(`เพิ่ม ${picked.length} เรื่องเข้าคลังแล้ว`); Sound.pop();
  });
  return true;
}

/* ---------- "Receive from URL" (More menu) ---------- */
function openReceiveModal(){
  const canPaste = !!(navigator.clipboard && navigator.clipboard.readText);
  openModal('รับจาก URL', `
    <div class="field">
      <label>วางลิงก์แชร์ที่ได้รับ</label>
      <textarea id="r_in" placeholder="https://.../#share=..." spellcheck="false" autocomplete="off"></textarea>
    </div>
    <div class="recv-hint" style="margin-top:-6px;margin-bottom:6px;">จะแสดงตัวอย่างให้ดูก่อน ยังไม่เพิ่มอะไรเข้าคลังจนกว่าจะกดยอมรับ</div>
    <div class="modal-actions">
      ${canPaste ? '<button class="btn-ghost" id="r_paste">วางจากคลิปบอร์ด</button>' : ''}
      <button class="btn-primary" id="r_go">ดูตัวอย่าง</button>
    </div>
  `);
  const input = $('#r_in');
  const go = async ()=>{
    const code = extractShareCode(input.value);
    if(!code){ toast('ไม่พบลิงก์แชร์ในข้อความนี้'); Sound.warn(); return; }
    await showReceive(code, false);
  };
  $('#r_go').addEventListener('click', go);
  input.addEventListener('paste', ()=> setTimeout(()=>{ if(extractShareCode(input.value)) go(); }, 0));
  if(canPaste) $('#r_paste').addEventListener('click', async ()=>{
    try{ input.value = await navigator.clipboard.readText(); go(); }
    catch(_){ toast('อ่านคลิปบอร์ดไม่ได้ กรุณากดวางเอง'); }
  });
  setTimeout(()=> input.focus(), 50);
}

/* -------------------- PWA service worker -------------------- */
const APP_VERSION = ManhwaUpdates.VERSION;   // from updates.js (also names the service-worker cache) — never hard-code it here
$('#appVersion').textContent = 'เวอร์ชัน ' + APP_VERSION + ' · แตะเพื่อดึงเวอร์ชันล่าสุด';

if('serviceWorker' in navigator){
  // only register on real (not iframe) contexts
  const isInIframe = (()=>{ try{ return window.self!==window.top; }catch(_){ return true; }})();
  if(!isInIframe){
    window.addEventListener('load', async ()=>{
      try{
        const hadController = !!navigator.serviceWorker.controller;
        // updateViaCache:'none' -> the browser never trusts GitHub Pages' cached copy of sw.js
        const reg = await navigator.serviceWorker.register('sw.js', {updateViaCache:'none'});
        reg.update().catch(()=>{});
        // PWAs stay alive in the background: re-check whenever the app comes back to the foreground
        document.addEventListener('visibilitychange', ()=>{ if(!document.hidden) reg.update().catch(()=>{}); });
        // a new service worker took over -> reload once so the new code actually runs
        let reloaded = false;
        navigator.serviceWorker.addEventListener('controllerchange', ()=>{
          if(!hadController || reloaded) return;          // first install: nothing to refresh
          if(!$('#modal').hidden){ toast('มีเวอร์ชันใหม่ — ปิดแล้วเปิดแอปใหม่เพื่ออัปเดต'); return; }  // don't wipe a form mid-edit
          reloaded = true; location.reload();
        });
      }catch(_){}
    });
  }
}

/* manual "pull the latest version" — clears app caches only; your library (IndexedDB) is untouched */
async function forceUpdate(){
  toast('กำลังอัปเดต...');
  try{
    if('serviceWorker' in navigator){
      const regs = await navigator.serviceWorker.getRegistrations();
      await Promise.all(regs.map(r=> r.unregister()));
    }
    if(window.caches){
      const keys = await caches.keys();
      await Promise.all(keys.map(k=> caches.delete(k)));
    }
    // refresh the browser's HTTP cache too (GitHub Pages sends max-age=600)
    await Promise.all(['./','index.html','style.css','script.js','qr.js','recommend.js','updates.js','manifest.json','sw.js']
      .map(u=> fetch(u, {cache:'reload'}).catch(()=>{})));
  }catch(_){}
  location.reload();
}



/* -------------------- PWA install prompt -------------------- */
let deferredInstallPrompt = null;
function showInstallItem(show){
  const el = document.getElementById('installItem');
  if(el) el.hidden = !show;
}
window.addEventListener('beforeinstallprompt', (e)=>{
  e.preventDefault();
  deferredInstallPrompt = e;
  showInstallItem(true);
});
window.addEventListener('appinstalled', ()=>{
  deferredInstallPrompt = null;
  showInstallItem(false);
  toast('ติดตั้งสำเร็จ');
});
function isStandalone(){
  return window.matchMedia('(display-mode: standalone)').matches
    || window.navigator.standalone === true;
}
async function triggerInstall(){
  // Already installed
  if(isStandalone()){
    toast('แอปถูกติดตั้งแล้ว');
    return;
  }
  if(deferredInstallPrompt){
    deferredInstallPrompt.prompt();
    const { outcome } = await deferredInstallPrompt.userChoice;
    deferredInstallPrompt = null;
    showInstallItem(false);
    if(outcome === 'accepted') toast('กำลังติดตั้ง...');
    return;
  }
  // No prompt available — show manual instructions (iOS Safari, unsupported browsers)
  const ua = navigator.userAgent;
  const isIOS = /iPhone|iPad|iPod/i.test(ua);
  const isAndroid = /Android/i.test(ua);
  let how;
  if(isIOS){
    how = 'บน iPhone/iPad: กดปุ่ม <b>แชร์</b> (รูปสี่เหลี่ยมมีลูกศรขึ้น) ที่แถบล่างของ Safari แล้วเลือก <b>Add to Home Screen / เพิ่มที่หน้าจอโฮม</b>';
  } else if(isAndroid){
    how = 'บน Android: กดเมนู <b>⋮</b> ที่มุมขวาบนของ Chrome แล้วเลือก <b>Install app / ติดตั้งแอป</b> หรือ <b>Add to Home screen</b>';
  } else {
    how = 'บนคอม: ที่ Chrome/Edge กดไอคอน <b>ติดตั้ง</b> ที่ปลายขวาของแถบที่อยู่ (address bar) หรือเปิดเมนูแล้วเลือก <b>Install Manhwa Library</b>';
  }
  openModal('ติดตั้งเป็นแอป', `
    <div class="confirm-text">
      เบราว์เซอร์นี้ไม่รองรับการกดติดตั้งโดยตรง<br><br>
      วิธีติดตั้งด้วยตัวเอง:<br>${how}<br><br>
      <small style="color:var(--ink-soft)">หมายเหตุ: ต้องเปิดผ่าน https:// (หรือ localhost) เท่านั้น ไฟล์โลคัล file:// จะติดตั้งไม่ได้</small>
    </div>
    <div class="modal-actions"><button class="btn-primary" data-close>เข้าใจแล้ว</button></div>
  `);
}
// Hide install item when running as installed PWA
if(isStandalone()) showInstallItem(false);

/* -------------------- Recommended manhwa -------------------- */
// Greeting -> "แนะนำสำหรับคุณ" -> cover -> name.  Greetings live in recommend.js (10 of them).
// - In the app: a card slides in every 4 hours (checked on open, on return to the app, and once a minute while open).
// - Outside the app: a system notification every ~4 hours (the browser decides the real timing), via Periodic Background Sync (Chrome/Edge on Android, installed app).
// Prefs live in IndexedDB ('rec_prefs') so the service worker can read them too.
let recPrefs = {enabled:false, lastAt:0, lastId:''};
async function loadRecPrefs(){
  try{ recPrefs = {...recPrefs, ...((await dbGet('rec_prefs')) || {})}; }catch(_){}
}
function saveRecPrefs(){ return dbSet('rec_prefs', recPrefs).catch(()=>{}); }

// The recommendation (the 4-hourly one, "สุ่มให้หน่อย", and the one opened from a notification) is a centred window:
// #recCard is the dimmed backdrop, .rec-card inside it is the window.
let recKeyHandler = null;
function dropRecKey(){ if(recKeyHandler){ document.removeEventListener('keydown', recKeyHandler); recKeyHandler = null; } }
function hideRecCard(){
  const c = $('#recCard'); if(!c) return;
  dropRecKey();
  c.classList.add('out');
  setTimeout(()=> c.remove(), 220);
}
function showRecCard(m, greeting, opts){
  opts = opts || {};
  const old = $('#recCard'); if(old) old.remove();
  dropRecKey();
  dropBanners();                                             // the window goes first; a banner it pushes away comes back later
  const el = document.createElement('div');
  el.className = 'rec-win'; el.id = 'recCard';
  el.innerHTML = `<div class="rec-card" role="dialog" aria-modal="true" aria-label="มังฮวาแนะนำ" tabindex="-1">
    <button class="rec-x" data-rec="close" aria-label="ปิด">
      <svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg>
    </button>
    <div class="rec-greet">${escapeHTML(greeting)}</div>
    <div class="rec-label">${opts.surprise ? '<span class="kr-mini">랜덤</span> สุ่มมาให้เธอแล้วน้า' : `<span class="kr-mini">추천</span> ${ManhwaRec.RECOMMEND_LABEL}`}</div>
    <div class="rec-cover" data-rec="detail" role="button" tabindex="0" aria-label="ดูรายละเอียด">${m.img ? `<img src="${m.img}" alt="">` : placeholderImg()}</div>
    <div class="rec-title" data-rec="detail" role="button" tabindex="0">“${escapeHTML(m.title)}”</div>
    <div class="rec-tip">กด "อ่านเลย" หรือแตะรูปปก เพื่อเปิดการ์ดก่อนน้า</div>
    <div class="rec-actions">
      ${opts.surprise ? '<button class="btn-ghost sm" data-rec="reroll">สุ่มใหม่</button>' : '<button class="btn-ghost sm" data-rec="later">ไว้ก่อนน้า</button>'}
      <button class="btn-primary sm" data-rec="open">อ่านเลย</button>
    </div>
  </div>`;
  el.addEventListener('click', e=>{
    if(e.target === el){ hideRecCard(); return; }          // tap outside the window
    const b = e.target.closest('[data-rec]'); if(!b) return;
    const act = b.dataset.rec;
    if(act === 'reroll'){                                   // surprise me again (never the same one twice in a row)
      const n = ManhwaRec.pickSurprise(state.manhwa, m.id, Math.random, state.history);
      if(n){ showRecCard(n, ManhwaRec.randomGreeting(), opts); return; }
    }
    if(act === 'open' || act === 'detail') showManhwaCard(m.id);   // "อ่านเลย" never jumps to the link: the floating card comes first (its "เปิด" opens it); this window closes below
    if(act === 'later'){ toast(ManhwaRec.randomLaterReply()); Sound.soft(); }   // she answers back
    if(act !== 'reroll') hideRecCard();
  });
  el.addEventListener('keydown', e=>{
    const b = e.target.closest('[data-rec="detail"]');
    if(b && (e.key === 'Enter' || e.key === ' ')){ e.preventDefault(); b.click(); }
  });
  document.body.appendChild(el);
  recKeyHandler = e=>{ if(e.key === 'Escape') hideRecCard(); };
  document.addEventListener('keydown', recKeyHandler);
  Sound.pop();
  el.querySelector('.rec-card').focus({preventScroll:true});
}

// opened from a notification ("อ่านเลย" or tapping it): show that recommendation as a window inside the app
function showRecFromNotification(id, greeting){
  const m = state.manhwa.find(x => x.id === id);
  if(!m){ toast('ไม่พบมังฮวาเรื่องนี้ในคลังแล้ว'); return false; }
  const modal = $('#modal'); if(modal && !modal.hidden) closeModal();
  showRecCard(m, greeting || ManhwaRec.randomGreeting());
  return true;
}
if('serviceWorker' in navigator){
  navigator.serviceWorker.addEventListener('message', e=>{
    if(e.data && e.data.type === 'show-rec') showRecFromNotification(e.data.id, e.data.greeting);
  });
}

function pickRec(){
  return ManhwaRec.pickRecommendation(state.manhwa, recPrefs.lastId, Math.random, state.history);
}
// every 4 hours (and never during quiet hours — see recommend.js)
async function maybeShowRec(){
  if(!ManhwaRec.isDue(recPrefs)) return;
  if(state.manhwa.length === 0 || !$('#modal').hidden || document.hidden) return;
  if($('#updPopup') || $('.banner-card') || $('#manhwaCard') || $('#swipeView')) return;     // something else is on screen: try again next minute
  const m = pickRec(); if(!m) return;
  recPrefs.lastAt = Date.now(); recPrefs.lastId = m.id;
  await saveRecPrefs();
  showRecCard(m, ManhwaRec.randomGreeting());
}
document.addEventListener('visibilitychange', ()=>{ if(!document.hidden) maybeShowRec(); });
setInterval(maybeShowRec, 60*1000);   // app left open: still pick up the 4-hour mark

// system notification (used for "send a sample")
async function sendRecNotification(m){
  const n = ManhwaRec.buildNotification(m, undefined, {hideCover: !!uiPrefs.privacy});
  const reg = ('serviceWorker' in navigator) ? await navigator.serviceWorker.ready : null;
  const show = o => { if(reg) return reg.showNotification(n.title, o); const p = {...o}; delete p.actions; return new Notification(n.title, p); };
  try{ await show(n.options); }
  catch(_){ const o = {...n.options}; delete o.image; await show(o); }   // some browsers reject the big image
}

async function askNotifPermission(){
  let perm = ('Notification' in window) ? Notification.permission : 'unsupported';
  if(perm === 'default'){ try{ perm = await Notification.requestPermission(); }catch(_){} }
  return perm;
}
async function registerPeriodic(tag, ms){          // Periodic Background Sync (Chrome / Edge on Android, installed app)
  try{
    const reg = await navigator.serviceWorker.ready;
    if(reg.periodicSync){ await reg.periodicSync.register(tag, {minInterval: ms}); return true; }
  }catch(_){}
  return false;
}
async function unregisterPeriodic(tag){
  try{ const reg = await navigator.serviceWorker.ready; if(reg.periodicSync) await reg.periodicSync.unregister(tag); }catch(_){}
}
async function enableRecommend(){
  const perm = await askNotifPermission();
  recPrefs.enabled = true;
  await saveRecPrefs();
  const bg = perm === 'granted' && await registerPeriodic('manhwa-daily-rec', ManhwaRec.REC_INTERVAL_MS);
  return {perm, bg};
}
async function disableRecommend(){
  recPrefs.enabled = false; await saveRecPrefs();
  await unregisterPeriodic('manhwa-daily-rec');
}

// keeps the on/off row in the More menu in step with recPrefs.enabled
function refreshRecToggle(){
  const it = $('#recToggleItem'); if(!it) return;
  const on = !!recPrefs.enabled;
  it.setAttribute('aria-checked', on ? 'true' : 'false');
  $('#recToggleTrack').classList.toggle('on', on);
  $('#recToggleState').textContent = on ? 'เปิดอยู่ — ทุก 4 ชั่วโมง (แตะเพื่อปิด)' : 'ปิดอยู่ — แตะเพื่อเปิด';
}
// one tap from the More menu
async function toggleRecommend(){
  if(recPrefs.enabled){
    await disableRecommend(); refreshRecToggle(); toast('ปิดแจ้งเตือนแล้ว');
  } else {
    const r = await enableRecommend(); refreshRecToggle();
    toast(r.bg ? 'เปิดแจ้งเตือนแล้ว ✓' : r.perm === 'granted' ? 'เปิดแล้ว ✓ (แสดงเมื่อเปิดแอป)' : 'เปิดแล้ว ✓ แสดงการ์ดในแอป');
  }
  Sound.pop();
}

function openRecommendSettings(){
  const supported = 'Notification' in window;
  const denied = supported && Notification.permission === 'denied';
  openModal('แจ้งเตือนมังฮวาแนะนำ', `
    <div class="rec-preview">
      <div class="rec-greet" id="recGreetPreview">${escapeHTML(ManhwaRec.GREETINGS[0])}</div>
      <div class="rec-label"><span class="kr-mini">추천</span> ${ManhwaRec.RECOMMEND_LABEL}</div>
      <div class="rec-cover sm"><span class="kr ph">만화</span></div>
      <div class="rec-title">“ชื่อมังฮวา”</div>
    </div>
    <p class="rec-note">ทักทายด้วยข้อความสุ่ม (มี ${ManhwaRec.GREETINGS.length} แบบ) พร้อมรูปปกและชื่อเรื่องที่แนะนำจากคลังของคุณ ทุก 4 ชั่วโมง (เว้นช่วงดึก 00:00–07:00)</p>
    <label class="rec-switch"><input type="checkbox" id="rec_on" ${recPrefs.enabled?'checked':''}>
      <span class="rec-track"><i></i></span><b>เปิดแจ้งเตือน</b></label>
    <p class="rec-note" id="rec_status"></p>
    <div class="modal-actions">
      <button class="btn-ghost" id="rec_test">ส่งตัวอย่างเดี๋ยวนี้</button>
      <button class="btn-primary" data-close>เสร็จสิ้น</button>
    </div>`);
  const status = $('#rec_status');
  const setStatus = t => { status.textContent = t; };
  if(!supported) setStatus('เบราว์เซอร์นี้ไม่รองรับแจ้งเตือนของระบบ — จะแสดงการ์ดแนะนำในแอปแทน');
  else if(denied) setStatus('การแจ้งเตือนของระบบถูกบล็อก (เปิดได้ที่ตั้งค่าเบราว์เซอร์) — ตอนนี้จะแสดงการ์ดแนะนำในแอปแทน');
  $('#rec_on').addEventListener('change', async e=>{
    if(e.target.checked){
      const r = await enableRecommend(); refreshRecToggle();
      setStatus(r.bg ? 'เปิดแล้ว ✓ จะส่งแจ้งเตือนทุก ~4 ชั่วโมงแม้ไม่ได้เปิดแอป (Chrome เป็นผู้เลือกเวลาเอง อาจห่างกว่านี้)'
        : r.perm === 'granted' ? 'เปิดแล้ว ✓ เบราว์เซอร์นี้ส่งเบื้องหลังไม่ได้ — จะแสดงการ์ดแนะนำทุก 4 ชั่วโมงขณะเปิดแอป'
        : 'เปิดแล้ว ✓ จะแสดงการ์ดแนะนำทุก 4 ชั่วโมงขณะเปิดแอป');
    } else { await disableRecommend(); refreshRecToggle(); setStatus('ปิดแล้ว'); }
  });
  $('#rec_test').addEventListener('click', async ()=>{
    const m = pickRec();
    if(!m){ toast('ต้องมีมังฮวาในคลังก่อน'); Sound.warn(); return; }
    const greeting = ManhwaRec.randomGreeting();
    $('#recGreetPreview').textContent = greeting;
    if(supported && Notification.permission === 'default'){ try{ await Notification.requestPermission(); }catch(_){} }
    if(supported && Notification.permission === 'granted'){
      try{ await sendRecNotification(m); toast('ส่งแจ้งเตือนตัวอย่างแล้ว'); return; }catch(_){}
    }
    closeModal(); showRecCard(m, greeting);
  });
}

/* -------------------- Surprise me -------------------- */
/* -------------------- "อ่านไหม?" — daily swipe deck -------------------- */
// Every day up to 10 manhwa are picked (ManhwaRec.pickSwipeDeck) and shown one card at a time: swipe right / "อ่าน" opens the
// floating card (the link opens only from its "เปิด" button), swipe left / "ไม่" does nothing and shows the next card.
// Progress is kept for the day (IndexedDB 'swipe_v1'), so leaving and coming back resumes; a new day = a new deck.
const SWIPE_KEY = 'swipe_v1';
let swipe = null;                                  // {day, ids: [manhwa ids], idx: next card, ans: {id: 'read'|'skip'}}
let swBusy = false, swKeyHandler = null;
async function loadSwipe(){ try{ swipe = (await dbGet(SWIPE_KEY)) || null; }catch(_){} }
const saveSwipe = ()=> dbSet(SWIPE_KEY, swipe).catch(()=>{});
const swipeManhwa = id => state.manhwa.find(m => m.id === id);
function ensureSwipe(){
  const today = ManhwaRec.dayIndex(Date.now()), size = ManhwaRec.SWIPE_DECK_SIZE;
  if(!swipe || swipe.day !== today) swipe = {day: today, ids: [], idx: 0, ans: {}};         // a new day: a new deck
  if(swipe.ids.length < size){                                                              // fill it (or top it up if the library grew today)
    const more = ManhwaRec.pickSwipeDeck(state.manhwa, state.history, Math.random, Date.now(), size - swipe.ids.length, swipe.ids);
    if(more.length){ swipe.ids = swipe.ids.concat(more); saveSwipe(); }
  }
  return swipe;
}
function swipeInfo(){
  const sw = ensureSwipe(), total = sw.ids.length;
  let idx = sw.idx;
  while(idx < total && !swipeManhwa(sw.ids[idx])) idx++;                                    // skip cards whose manhwa was deleted meanwhile
  const reads = sw.ids.filter(id => sw.ans[id] === 'read').length;
  return {sw, total, idx, left: total - idx, reads, done: total > 0 && idx >= total};
}
function renderSwipeEntry(){
  const sec = $('#swipeEntry'); if(!sec) return;
  const info = swipeInfo();
  if(selectMode || info.total === 0){ sec.hidden = true; return; }
  const go = $('#swipeEntryGo');
  if(info.done){ $('#swipeEntryText').textContent = 'ปัดครบแล้ววันนี้ ✓ เลือกอ่านไว้ ' + info.reads + ' เรื่อง'; go.textContent = 'ดูอีกที'; }
  else if(info.idx > 0){ $('#swipeEntryText').textContent = 'ปัดไปแล้ว ' + info.idx + '/' + info.total + ' · เหลืออีก ' + info.left + ' เรื่อง'; go.textContent = 'ปัดต่อ'; }
  else { $('#swipeEntryText').textContent = 'วันนี้มี ' + info.total + ' เรื่องรอเธอปัดอยู่น้า'; go.textContent = 'ปัดเลย'; }
  sec.classList.toggle('done', info.done);
  sec.hidden = false;
}
function agoText(ms){
  const days = ManhwaRec.dayIndex(Date.now()) - ManhwaRec.dayIndex(ms);
  return days <= 0 ? 'วันนี้' : days === 1 ? 'เมื่อวาน' : days >= 60 ? Math.floor(days / 30) + ' เดือนก่อน' : days + ' วันก่อน';
}
function swipeCardHTML(m, behind){
  const opened = ManhwaRec.openedMap(state.history)[m.id];
  const st = ManhwaRec.STATUSES[m.status];
  const meta = [st ? st.emoji + ' ' + st.label : '', Number.isInteger(m.ep) ? 'ตอนที่ ' + m.ep : '', opened ? 'เปิดล่าสุด ' + agoText(opened) : 'ยังไม่เคยเปิด']
    .filter(Boolean).map(t => `<span>${escapeHTML(t)}</span>`).join('');
  return `
    <div class="sw-card${behind ? ' behind' : ''}" data-id="${m.id}"${behind ? ' aria-hidden="true"' : ''}>
      <div class="sw-cover">${m.img ? `<img src="${m.img}" alt="" draggable="false">` : placeholderImg()}
        ${behind ? '' : '<span class="sw-stamp yes">อ่าน</span><span class="sw-stamp no">ไม่</span>'}</div>
      <div class="sw-body"><h3>${escapeHTML(m.title)}</h3><div class="sw-meta">${meta}</div>${m.desc ? `<p class="sw-desc">${escapeHTML(m.desc)}</p>` : ''}</div>
    </div>`;
}
function swipeFinishHTML(info){
  const picked = info.sw.ids.map(swipeManhwa).filter(m => m && info.sw.ans[m.id] === 'read');
  return `<div class="sw-done">
    <div class="sw-done-ic">🎉</div>
    <h3>ปัดครบแล้ววันนี้!</h3>
    <p>${picked.length ? 'เธอเลือกอ่าน ' + picked.length + ' เรื่อง น่าอ่านทั้งนั้นเลย 💕 แตะเรื่องที่เลือกเพื่อเปิดการ์ดได้เลยน้า' : 'วันนี้ไม่ได้เลือกเรื่องไหนเลยเหรอ... พรุ่งนี้ฉันสับไพ่ให้ใหม่น้า 🃏'}</p>
    ${picked.length ? `<div class="sw-picked">${picked.map(m => `
      <button type="button" class="manage-row sw-pick" data-id="${m.id}">
        <div class="thumb">${m.img ? `<img src="${m.img}" alt="">` : '<span class="ph">만</span>'}</div>
        <div class="info"><b>${escapeHTML(m.title)}</b><small>${Number.isInteger(m.ep) ? 'ตอนที่ ' + m.ep : 'แตะเพื่อเปิดการ์ด'}</small></div>
      </button>`).join('')}</div>` : ''}
    <button type="button" class="btn-primary" data-sw="close">ปิด</button>
  </div>`;
}
function drawSwipe(){
  const el = $('#swipeView'); if(!el) return;
  const info = swipeInfo(), sw = info.sw;
  if(sw.idx !== info.idx){ sw.idx = info.idx; saveSwipe(); }
  $('#swCount').textContent = info.done ? 'ครบแล้ว' : (info.idx + 1) + '/' + info.total;
  $('#swProgress').style.width = (info.total ? Math.round(info.idx / info.total * 100) : 0) + '%';
  $('#swUndo').disabled = info.idx === 0;
  $('#swActions').hidden = info.done; $('#swHint').hidden = info.done;
  const stack = $('#swStack');
  if(info.done){ stack.innerHTML = swipeFinishHTML(info); return; }
  const cur = swipeManhwa(sw.ids[info.idx]);
  let next = null;
  for(let i = info.idx + 1; i < info.total && !next; i++) next = swipeManhwa(sw.ids[i]);
  stack.innerHTML = (next ? swipeCardHTML(next, true) : '') + swipeCardHTML(cur, false);
  bindSwipeDrag(stack.querySelector('.sw-card:not(.behind)'));
}
function setSwipeCard(card, dx){
  card.style.transform = `translateX(${dx}px) rotate(${dx / 18}deg)`;
  const yes = card.querySelector('.sw-stamp.yes'), no = card.querySelector('.sw-stamp.no');
  if(yes) yes.style.opacity = Math.max(0, Math.min(1, dx / 90));
  if(no) no.style.opacity = Math.max(0, Math.min(1, -dx / 90));
}
function flySwipeCard(card, ans){                       // animate off screen, then record the answer
  if(swBusy) return; swBusy = true;
  const dir = ans === 'read' ? 1 : -1;
  card.style.transition = 'transform .22s ease, opacity .22s ease';
  setSwipeCard(card, dir * Math.max(window.innerWidth, 400) * 1.1);
  card.style.opacity = '0';
  const stamp = card.querySelector(ans === 'read' ? '.sw-stamp.yes' : '.sw-stamp.no'); if(stamp) stamp.style.opacity = 1;
  setTimeout(()=> answerSwipe(ans), 230);
}
function bindSwipeDrag(card){
  if(!card) return;
  let x0 = null, dx = 0;
  card.addEventListener('pointerdown', e=>{
    if(swBusy || (e.pointerType === 'mouse' && e.button !== 0)) return;
    x0 = e.clientX; dx = 0;
    card.style.transition = 'none';
    try{ card.setPointerCapture(e.pointerId); }catch(_){}
  });
  card.addEventListener('pointermove', e=>{
    if(x0 === null) return;
    dx = e.clientX - x0;
    setSwipeCard(card, dx);
  });
  const end = ()=>{
    if(x0 === null) return;
    const d = dx; x0 = null; dx = 0;
    card.style.transition = '';
    if(Math.abs(d) > Math.max(80, card.offsetWidth * 0.25)) flySwipeCard(card, d > 0 ? 'read' : 'skip');
    else setSwipeCard(card, 0);                          // not far enough: springs back
  };
  card.addEventListener('pointerup', end);
  card.addEventListener('pointercancel', end);
}
function answerSwipe(ans){
  swBusy = false;
  const info = swipeInfo(); if(info.done) return;
  const sw = info.sw, id = sw.ids[info.idx];
  sw.ans[id] = ans; sw.idx = info.idx + 1; saveSwipe();
  drawSwipe();
  if(ans === 'read') showManhwaCard(id);                 // the card comes first, never the link; closing it returns to the deck
}
function undoSwipe(){
  const sw = swipe; if(!sw || swBusy) return;
  let i = sw.idx - 1;
  while(i >= 0 && !swipeManhwa(sw.ids[i])) i--;
  if(i < 0) return;
  delete sw.ans[sw.ids[i]]; sw.idx = i; saveSwipe(); Sound.click(); drawSwipe();
}
function closeSwipe(){
  const el = $('#swipeView'); if(!el) return;
  if(swKeyHandler){ document.removeEventListener('keydown', swKeyHandler); swKeyHandler = null; }
  swBusy = false;
  el.classList.add('out');
  setTimeout(()=> el.remove(), 180);
  renderSwipeEntry();
}
function openSwipe(){
  if(swipeInfo().total === 0){ toast('ยังไม่มีเรื่องให้ปัดน้า เพิ่มมังฮวาก่อนนะ 🥺'); Sound.warn(); return; }
  const old = $('#swipeView'); if(old) old.remove();
  const el = document.createElement('div');
  el.className = 'sw-backdrop'; el.id = 'swipeView';
  el.innerHTML = `
    <div class="sw" role="dialog" aria-modal="true" aria-label="อ่านไหม?" tabindex="-1">
      <div class="sw-top">
        <button type="button" data-sw="close" aria-label="ออก"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg></button>
        <div class="sw-title">อ่านไหม? 🃏<small id="swCount"></small></div>
        <button type="button" data-sw="undo" id="swUndo" aria-label="ย้อนกลับหนึ่งใบ"><svg viewBox="0 0 24 24"><path d="M9 7H5v4M5.5 11A7 7 0 1 1 7 16" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg></button>
      </div>
      <div class="sw-progress"><i id="swProgress"></i></div>
      <div class="sw-stack" id="swStack"></div>
      <div class="sw-actions" id="swActions">
        <button type="button" class="sw-no" data-sw="skip" aria-label="ไม่อ่าน"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="3" stroke-linecap="round"/></svg>ไม่</button>
        <button type="button" class="sw-yes" data-sw="read" aria-label="อ่าน"><svg viewBox="0 0 24 24"><path d="M4 5.5C6.5 4 9.5 4 12 6c2.5-2 5.5-2 8-.5v13c-2.5-1.5-5.5-1.5-8 .5-2.5-2-5.5-2-8-.5v-13zM12 6v13" stroke="currentColor" stroke-width="2" stroke-linejoin="round" fill="none"/></svg>อ่าน</button>
      </div>
      <p class="sw-hint" id="swHint">ปัดขวา = อ่าน · ปัดซ้าย = ข้าม</p>
    </div>`;
  el.addEventListener('click', e=>{
    const b = e.target.closest('[data-sw]');
    if(b){
      const a = b.dataset.sw;
      if(a === 'close') closeSwipe();
      else if(a === 'undo') undoSwipe();
      else if(a === 'read' || a === 'skip'){ const card = el.querySelector('.sw-card:not(.behind)'); if(card) flySwipeCard(card, a); }
      return;
    }
    const pick = e.target.closest('.sw-pick');
    if(pick) showManhwaCard(pick.dataset.id);
  });
  document.body.appendChild(el);
  swKeyHandler = e=>{
    if($('#manhwaCard') || !$('#modal').hidden) return;
    const card = el.querySelector('.sw-card:not(.behind)');
    if(e.key === 'Escape') closeSwipe();
    else if(e.key === 'ArrowRight' && card) flySwipeCard(card, 'read');
    else if(e.key === 'ArrowLeft' && card) flySwipeCard(card, 'skip');
    else if(e.key === 'Backspace' || e.key === 'z') undoSwipe();
  };
  document.addEventListener('keydown', swKeyHandler);
  drawSwipe();
  el.querySelector('.sw').focus({preventScroll:true});
  Sound.pop();
}
$('#btnSwipe').addEventListener('click', openSwipe);

/* -------------------- Privacy mode (hide covers) -------------------- */
// <html class="privacy"> swaps every cover for the default "no cover" look (pure CSS, see the end of style.css). The flag lives in IndexedDB ('ui_prefs', so the service worker can
// leave the cover out of notifications) and is mirrored in localStorage so index.html can set the class before the first paint.
let uiPrefs = {privacy: false};
function applyPrivacy(){
  const on = !!uiPrefs.privacy;
  document.documentElement.classList.toggle('privacy', on);
  try{ localStorage.setItem('manhwa_privacy', on ? '1' : '0'); }catch(_){}
  const b = $('#btnPrivacy'); if(b){ b.setAttribute('aria-pressed', String(on)); b.title = on ? 'โชว์ปก' : 'ซ่อนปก'; }
  const st = $('#privacyState'); if(st) st.textContent = on ? 'เปิดอยู่ — ปกถูกซ่อน (แตะเพื่อปิด)' : 'ปิดอยู่ — แตะเพื่อซ่อนปกทั้งแอป';
}
async function loadUiPrefs(){
  try{ uiPrefs = {...uiPrefs, ...((await dbGet('ui_prefs')) || {})}; }catch(_){}
  applyPrivacy();
}
function setPrivacy(on){
  uiPrefs.privacy = !!on;
  applyPrivacy();
  dbSet('ui_prefs', uiPrefs).catch(()=>{});
  toast(on ? 'ซ่อนปกให้แล้วน้า 🙈' : 'โชว์ปกแล้วน้า 👀');
  Sound.click();
}
$('#btnPrivacy').addEventListener('click', ()=> setPrivacy(!uiPrefs.privacy));

function surpriseMe(){
  const m = ManhwaRec.pickSurprise(state.manhwa, null, Math.random, state.history);
  if(!m){ toast('ยังไม่มีเรื่องให้สุ่ม'); Sound.warn(); return; }
  showRecCard(m, ManhwaRec.randomGreeting(), {surprise:true});
}
$('#btnSurprise').addEventListener('click', surpriseMe);

/* -------------------- Reading streak + certificates -------------------- */
// A day counts when you open a manhwa to read (from the app, or "อ่านเลย" on a notification).
// Every 25 days in a row = a certificate, shown in the middle of the screen with a girlfriend-style congrats.
// Saved in IndexedDB ('streak_v1', separate from the library so the service worker can update it) and included in backups.
const FIRE_SVG = '<svg viewBox="0 0 24 24" class="fire" aria-hidden="true"><defs><linearGradient id="fireG" x1="0" y1="1" x2="0" y2="0"><stop offset="0" stop-color="#ff4d4d"/><stop offset=".55" stop-color="#ff8a2b"/><stop offset="1" stop-color="#ffc83d"/></linearGradient></defs><path d="M12 2.5c.6 3.2-1.2 4.8-2.8 6.9C7.6 11.5 6.5 13.2 6.5 15.4a5.5 5.5 0 0 0 11 0c0-2.1-.9-3.6-2.1-4.9-.3 1.6-1 2.6-2.2 3.1.6-3.4-.1-8.1-1.2-11.1z" fill="url(#fireG)"/><path d="M12 21a3 3 0 0 0 3-3c0-1.6-1.1-2.5-2-3.6-.3 1-.9 1.6-1.6 1.9.2-1.3-.1-2.6-.9-3.6-.9 1.1-1.5 2.4-1.5 5.3a3 3 0 0 0 3 3z" fill="#fff3b0"/></svg>';
let streakState = ManhwaRec.normStreak();
async function loadStreak(){ try{ streakState = ManhwaRec.normStreak(await dbGet('streak_v1')); }catch(_){} }
function saveStreak(){ return dbSet('streak_v1', streakState).catch(()=>{}); }

// there was a streak, a day was missed and no new one has been started yet (restorable or not)
function isStreakLost(st){ return st.count === 0 && streakState.count > 0; }
function renderStreakChip(){
  const chip = $('#streakChip'); if(!chip) return;
  const st = ManhwaRec.streakStatus(streakState, Date.now());
  const fix = st.can ? st.repair : null;                      // something that can be restored right now
  const lost = isStreakLost(st);
  chip.classList.toggle('hot', st.readToday);                 // the fire is grey until today's read is done
  $('#streakAlert').hidden = !lost;
  chip.setAttribute('aria-label', lost ? 'สตรีคการอ่าน (สตรีคขาด)' : 'สตรีคการอ่าน');
  chip.classList.toggle('broken', !!fix && !fix.merge);       // broken, not started again: "กู้สตรีค N วัน"
  chip.classList.toggle('fixable', !!fix && fix.merge);       // started again, the old one can still be joined: a small dot
  $('#streakText').textContent = fix && !fix.merge ? 'กู้สตรีค ' + fix.count + ' วัน' : st.count > 0 ? st.count + ' วัน' : 'เริ่มสตรีค';
}
async function recordRead(){
  try{
    await loadStreak();
    const r = ManhwaRec.advanceStreak(streakState, Date.now());
    streakState = r.streak;
    if(r.changed) await saveStreak();
    renderStreakChip();
    if(r.cert) checkPendingCert();
  }catch(_){}
}
// show a waiting certificate (only while the app is on screen; one at a time)
async function checkPendingCert(){
  if(document.hidden || $('#certOverlay') || $('#updPopup') || !streakState.pending.length) return;
  const date = streakState.pending.shift();
  await saveStreak();
  const cert = streakState.certs.find(c => c.date === date);
  if(cert) showCertificate(cert); else checkPendingCert();
}
document.addEventListener('visibilitychange', async ()=>{
  if(document.hidden) return;
  await loadStreak(); await loadEvening(); renderStreakChip(); refreshEveningInfo(); checkPendingCert();     // the service worker may have updated them
});

function certMessage(cert){ return ManhwaRec.STREAK_MESSAGES[cert.msg % ManhwaRec.STREAK_MESSAGES.length]; }
function certDate(cert){ return new Date(cert.date).toLocaleDateString('th-TH', {day:'numeric', month:'long', year:'numeric'}); }

function showCertificate(cert){
  const old = $('#certOverlay'); if(old) old.remove();
  const el = document.createElement('div');
  el.className = 'cert-backdrop'; el.id = 'certOverlay';
  el.innerHTML = `
    <div class="cert-hearts" aria-hidden="true">${Array.from({length:14}, (_,i)=>`<i style="--x:${(i*7+5)%96}%;--d:${(i%5)*0.35}s;--s:${0.7+(i%4)*0.25}">♥</i>`).join('')}</div>
    <div class="cert" role="dialog" aria-modal="true" aria-label="เกียรติบัตร ${cert.days} วัน">
      <div class="cert-head"><span class="kr-mini">증서</span> เกียรติบัตร</div>
      <div class="cert-sub">อ่านมังฮวาต่อเนื่อง</div>
      <div class="cert-num">${cert.days}</div>
      <div class="cert-unit">วัน</div>
      <div class="cert-fire">${FIRE_SVG}</div>
      <div class="cert-msg">${escapeHTML(certMessage(cert))}</div>
      <div class="cert-date">${certDate(cert)}</div>
      <div class="cert-actions">
        <button class="btn-ghost sm" data-cert="save">บันทึกรูป</button>
        <button class="btn-primary sm" data-cert="close">ปิด</button>
      </div>
    </div>`;
  el.addEventListener('click', e=>{
    const b = e.target.closest('[data-cert]');
    if(b && b.dataset.cert === 'save'){ saveCertificateImage(cert); return; }
    if((b && b.dataset.cert === 'close') || e.target === el){ el.remove(); checkPendingCert(); }
  });
  document.body.appendChild(el);
  Sound.pop();
}

// draw the certificate as a PNG (1080x1350) and share / download it
function wrapLines(g, text, maxW){
  const segs = (window.Intl && Intl.Segmenter) ? [...new Intl.Segmenter('th', {granularity:'word'}).segment(text)].map(x=>x.segment) : [...text];
  const lines = []; let cur = '';
  for(const sg of segs){
    if(g.measureText(cur + sg).width > maxW && cur){ lines.push(cur.trim()); cur = sg; } else cur += sg;
  }
  if(cur.trim()) lines.push(cur.trim());
  return lines;
}
async function saveCertificateImage(cert){
  const W = 1080, H = 1350, c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  try{ await Promise.all([document.fonts.load('700 80px Prompt'), document.fonts.load('900 40px "Noto Sans KR"')]); }catch(_){}
  const bg = g.createLinearGradient(0,0,W,H); bg.addColorStop(0,'#fff5f8'); bg.addColorStop(1,'#ffd6e1');
  g.fillStyle = bg; g.fillRect(0,0,W,H);
  g.strokeStyle = '#ff8fae'; g.lineWidth = 10; g.strokeRect(50,50,W-100,H-100);
  g.strokeStyle = '#ffb6c8'; g.lineWidth = 3; g.strokeRect(80,80,W-160,H-160);
  g.textAlign = 'center'; g.textBaseline = 'alphabetic';
  g.fillStyle = '#d94d75'; g.font = '900 54px "Noto Sans KR", Prompt, sans-serif'; g.fillText('증서 · เกียรติบัตร', W/2, 230);
  g.fillStyle = '#7a5868'; g.font = '400 44px Prompt, sans-serif'; g.fillText('อ่านมังฮวาต่อเนื่อง', W/2, 310);
  g.fillStyle = '#ff6f96'; g.font = '700 340px Prompt, sans-serif'; g.fillText(String(cert.days), W/2, 650);
  g.fillStyle = '#d94d75'; g.font = '700 76px Prompt, sans-serif'; g.fillText('วัน', W/2, 740);
  // flame
  g.save(); g.translate(W/2-90, 760); g.scale(7.5,7.5);
  const fg = g.createLinearGradient(0,21,0,2.5);            // made after the transform: coordinates are in the 24x24 flame space
  fg.addColorStop(0,'#ff4d4d'); fg.addColorStop(.55,'#ff8a2b'); fg.addColorStop(1,'#ffc83d');
  g.fillStyle = fg; g.fill(new Path2D('M12 2.5c.6 3.2-1.2 4.8-2.8 6.9C7.6 11.5 6.5 13.2 6.5 15.4a5.5 5.5 0 0 0 11 0c0-2.1-.9-3.6-2.1-4.9-.3 1.6-1 2.6-2.2 3.1.6-3.4-.1-8.1-1.2-11.1z'));
  g.fillStyle = '#fff3b0'; g.fill(new Path2D('M12 21a3 3 0 0 0 3-3c0-1.6-1.1-2.5-2-3.6-.3 1-.9 1.6-1.6 1.9.2-1.3-.1-2.6-.9-3.6-.9 1.1-1.5 2.4-1.5 5.3a3 3 0 0 0 3 3z'));
  g.restore();
  g.fillStyle = '#3d2230'; g.font = '600 46px Prompt, sans-serif';
  wrapLines(g, certMessage(cert), W-260).forEach((ln,i)=> g.fillText(ln, W/2, 1050 + i*68));
  g.fillStyle = '#7a5868'; g.font = '400 38px Prompt, sans-serif'; g.fillText(certDate(cert), W/2, H-150);
  c.toBlob(async blob=>{
    if(!blob){ toast('บันทึกรูปไม่สำเร็จ'); return; }
    const file = new File([blob], `manhwa-streak-${cert.days}-days.png`, {type:'image/png'});
    if(navigator.canShare && navigator.canShare({files:[file]})){
      try{ await navigator.share({files:[file]}); return; }catch(e){ if(e && e.name === 'AbortError') return; }
    }
    const url = URL.createObjectURL(blob), a = document.createElement('a');
    a.href = url; a.download = file.name; a.click(); setTimeout(()=> URL.revokeObjectURL(url), 4000);
    toast('บันทึกรูปแล้ว');
  }, 'image/png');
}

const fmtLeft = ms => {
  const h = Math.floor(ms / 3.6e6), m = Math.floor(ms % 3.6e6 / 6e4);
  return h > 0 ? `${h} ชม. ${m} นาที` : `${Math.max(m, 1)} นาที`;
};
const SK_DOW = ['อา','จ','อ','พ','พฤ','ศ','ส'];
const RESTORE_FAIL = {
  none:    'ตอนนี้ไม่มีสตรีคให้กู้น้า',
  quota:   'สิทธิ์กู้เดือนนี้ไม่พอแล้วอ่ะ 🥺',
  clock:   'เวลาในเครื่องดูย้อนหลังแปลกๆ น้า ตอนนี้เลยกู้ให้ไม่ได้ 🥺'
};

function repairBoxHTML(st, confirming){
  const r = st.repair; if(!r) return '';
  if(!st.can){
    const why = st.reason === 'clock' ? RESTORE_FAIL.clock
      : `สิทธิ์กู้เดือนนี้เหลือ ${st.quota} ครั้ง แต่ต้องใช้ ${r.missed} ครั้ง เลยกู้ไม่ได้อ่ะ 🥺 รอเดือนหน้าน้า`;
    return `<div class="sk-repair off"><b>สตรีค ${r.count} วัน ขาดไป ${r.missed} วัน</b><p>${why}</p></div>`;
  }
  const head = r.merge
    ? `<b>🩹 สตรีค ${r.count} วัน ยังกู้ต่อได้อยู่น้า</b>
       <p>กู้แล้วฉันจะต่อสตรีคเก่ากับที่เธออ่านมา เป็น <b>${r.count + st.count} วัน</b> · เหลือเวลาอีก <b>${fmtLeft(r.left)}</b></p>`
    : `<b>💔 สตรีค ${r.count} วัน ขาดไป ${r.missed} วันแล้วน้า</b>
       <p>แต่ยังกู้ได้นะ! เหลือเวลาอีก <b>${fmtLeft(r.left)}</b></p>`;
  const act = confirming
    ? `<p class="sk-ask">ใช้ ${r.missed} สิทธิ์ (เหลือ ${st.quota - r.missed}/${st.max} ครั้งในเดือนนี้) ยืนยันนะ?</p>
       <div class="sk-confirm"><button class="btn-ghost sm" data-sk="cancel">ยกเลิก</button><button class="btn-primary sm" data-sk="restore">ยืนยันกู้เลย</button></div>`
    : `<button class="btn-primary" data-sk="ask">กู้สตรีค (ใช้ ${r.missed} สิทธิ์)</button>`;
  return `<div class="sk-repair">${head}${act}</div>`;
}
function calendarHTML(){
  const cells = ManhwaRec.calendarDays(streakState, Date.now(), 5);
  return `<div class="sk-cal" role="img" aria-label="ปฏิทินสตรีค 5 สัปดาห์ล่าสุด">${SK_DOW.map(d => `<span class="sk-dow">${d}</span>`).join('')}${
    cells.map(c => `<span class="sk-day ${c.state}${c.today ? ' now' : ''}">${c.dom}</span>`).join('')}</div>
    <div class="sk-legend"><span><i class="read"></i>อ่านแล้ว</span><span><i class="saved"></i>กู้แล้ว</span><span><i class="missed"></i>ขาด</span></div>`;
}
function streakModalHTML(confirming){
  const now = Date.now(), st = ManhwaRec.streakStatus(streakState, now), n = st.count, step = ManhwaRec.STREAK_STEP;
  const next = (Math.floor(n/step)+1) * step, left = next - n;
  const pct = Math.round(((n % step) / step) * 100);
  const certs = [...streakState.certs].reverse();
  const note = st.readToday ? 'วันนี้อ่านแล้ว ✓ เก่งมากก~'
    : st.repair && !st.repair.merge ? 'สตรีคขาดไปแล้วน้า... เปิดอ่านสักเรื่องเพื่อเริ่มใหม่ หรือกู้คืนก็ได้ 🥺'
    : n > 0 ? 'วันนี้ยังไม่ได้อ่านน้า อย่าให้สตรีคหลุดนะ 🥺' : 'เปิดอ่านมังฮวาสักเรื่องวันนี้ เพื่อเริ่มนับสตรีค 💕';
  const dots = Array.from({length: st.max}, (_, i) => `<i class="${i < st.quota ? 'on' : ''}"></i>`).join('');
  return `
    <div class="streak-hero">
      <div class="streak-fire${st.readToday ? '' : ' off'}">${FIRE_SVG}${isStreakLost(st) ? '<b class="fire-alert" role="img" aria-label="สตรีคขาด">!</b>' : ''}</div>
      <div class="streak-big">${n}<small> วัน</small></div>
      <p class="rec-note" style="text-align:center">${note}</p>
    </div>
    ${repairBoxHTML(st, confirming)}
    <div class="streak-bar"><i style="width:${pct}%"></i></div>
    <p class="rec-note" style="text-align:center">อีก <b>${left}</b> วัน ถึงเกียรติบัตร ${next} วัน · สตรีคสูงสุด ${st.best} วัน</p>
    <div class="sk-quota"><span>สิทธิ์กู้สตรีคเดือนนี้</span><span class="sk-dots">${dots}</span><b>${st.quota}/${st.max}</b></div>
    <p class="rec-note" style="text-align:center">กู้ได้ภายใน 48 ชม. · ขาดกี่วันใช้สิทธิ์เท่านั้นวัน · รีเซ็ตทุกวันที่ 1</p>
    <h4 class="sk-h">ปฏิทินสตรีค</h4>
    ${calendarHTML()}
    <h4 class="sk-h">เกียรติบัตร</h4>
    <div class="cert-list">${certs.length ? certs.map(c => `
      <button class="cert-row" data-days="${c.days}" data-date="${c.date}">
        <span class="cert-row-ic">${'<svg viewBox="0 0 24 24"><path d="M12 2.5c.6 3.2-1.2 4.8-2.8 6.9C7.6 11.5 6.5 13.2 6.5 15.4a5.5 5.5 0 0 0 11 0c0-2.1-.9-3.6-2.1-4.9-.3 1.6-1 2.6-2.2 3.1.6-3.4-.1-8.1-1.2-11.1z" fill="currentColor"/></svg>'}</span>
        <span><b>เกียรติบัตร ${c.days} วัน</b><small>${certDate(c)}</small></span>
        <span class="cert-row-go">ดู</span>
      </button>`).join('') : '<p class="rec-note" style="text-align:center">ยังไม่มีเกียรติบัตร — อ่านต่อเนื่องครบ '+step+' วันแรกเลยน้า 🌷</p>'}</div>
    <div class="modal-actions"><button class="btn-primary" data-close>ปิด</button></div>`;
}
let skConfirming = false;                       // the "are you sure?" step of a restore
const isStreakModalOpen = ()=> !$('#modal').hidden && !!$('#modalBody .streak-hero');
function drawStreakModal(){
  $('#modalBody').innerHTML = streakModalHTML(skConfirming);
  $$('#modalBody [data-close]').forEach(b => b.addEventListener('click', closeModal));
  $$('#modalBody [data-sk]').forEach(b => b.addEventListener('click', ()=>{
    Sound.click();
    const a = b.dataset.sk;
    if(a === 'ask'){ skConfirming = true; drawStreakModal(); }
    else if(a === 'cancel'){ skConfirming = false; drawStreakModal(); }
    else if(a === 'restore') doRestore();
  }));
  $$('#modalBody .cert-row').forEach(b => b.addEventListener('click', ()=>{
    const cert = streakState.certs.find(c => c.days === +b.dataset.days && c.date === +b.dataset.date);
    if(cert){ closeModal(); showCertificate(cert); }
  }));
}
function refreshStreakModal(){ if(isStreakModalOpen()) drawStreakModal(); }
function openStreakModal(){
  skConfirming = false;
  openModal('สตรีคการอ่าน', '');
  drawStreakModal();
}
async function doRestore(){
  await loadStreak();                                              // another tab / the service worker may have changed it
  skConfirming = false;
  const r = ManhwaRec.restoreStreak(streakState, Date.now());
  if(!r.ok){ toast(RESTORE_FAIL[r.reason] || RESTORE_FAIL.none); Sound.warn(); renderStreakChip(); refreshStreakModal(); return; }
  streakState = r.streak;
  await saveStreak();
  renderStreakChip(); refreshStreakModal();
  toast(ManhwaRec.randomRestoreMessage()); Sound.pop();
  if(r.cert) checkPendingCert();                                   // old + new streak reached a certificate
}

/* -------------------- Banners: small reminders at the top -------------------- */
// One at a time, never over the recommendation window / certificate / update pop-up / floating card / a modal.
// Priority: restore reminder > evening reminder > backup reminder. A banner that is pushed away before the user
// answered it "un-marks" itself, so it comes back later instead of being lost.
function bannerBusy(){
  return document.hidden || !$('#modal').hidden ||
    !!($('.banner-card') || $('#recCard') || $('#certOverlay') || $('#updPopup') || $('#manhwaCard') || $('#swipeView'));
}
function showBanner(id, html, onAction, unmark, extraClass){
  const el = document.createElement('div');
  el.className = 'rec-card banner-card' + (extraClass ? ' ' + extraClass : '');
  el.id = id; el.setAttribute('role', 'status');
  el.innerHTML = `<button class="rec-x" data-bn="close" aria-label="ปิด"><svg viewBox="0 0 24 24"><path d="M6 6l12 12M18 6L6 18" stroke="currentColor" stroke-width="2.5" stroke-linecap="round"/></svg></button>${html}`;
  el._unmark = unmark || null;
  el.addEventListener('click', e=>{
    const b = e.target.closest('[data-bn]'); if(!b) return;
    el._unmark = null; el.remove();
    onAction(b.dataset.bn);
  });
  document.body.appendChild(el);
  Sound.pop();
}
function dropBanners(){
  document.querySelectorAll('.banner-card').forEach(el=>{ if(el._unmark) el._unmark(); el.remove(); });
}
function maybeShowBanner(){
  if(bannerBusy()) return;
  maybeWarnRepair() || maybeRemindEvening() || maybeRemindBackup();
}

/* restore window is almost over: once per window */
const REPAIR_WARN_MS = 6 * 3600e3, REPAIR_WARN_KEY = 'manhwa_repair_warned';
let repairWarned = '';
function maybeWarnRepair(){
  const st = ManhwaRec.streakStatus(streakState, Date.now());
  if(!st.can || st.repair.left > REPAIR_WARN_MS) return false;
  const mark = String(st.repair.deadline);
  if(repairWarned === mark) return false;
  try{ if(localStorage.getItem(REPAIR_WARN_KEY) === mark){ repairWarned = mark; return false; } localStorage.setItem(REPAIR_WARN_KEY, mark); }catch(_){}
  repairWarned = mark;
  showBanner('repairWarn', `
    <div class="rec-greet">สตรีคใกล้หมดเวลากู้แล้วน้า ⏳</div>
    <p class="rec-note">สตรีค ${st.repair.count} วันของเธอ เหลือเวลากู้อีกแค่ <b>${fmtLeft(st.repair.left)}</b> เอง กู้เลยมั้ย? 🥺</p>
    <div class="rec-actions">
      <button class="btn-ghost sm" data-bn="close">ไว้ก่อนน้า</button>
      <button class="btn-primary sm" data-bn="go">กู้เลย</button>
    </div>`,
    a => { if(a === 'go') openStreakModal(); },
    ()=>{ repairWarned = ''; try{ localStorage.removeItem(REPAIR_WARN_KEY); }catch(_){} },
    'repair-warn');
  return true;
}

/* -------------------- Evening reminder ("you have not read today") -------------------- */
// In the app: a banner at the chosen time. With the app closed: a notification from the service worker (best effort —
// Periodic Sync cannot wake the app at an exact time). Once a day, only while today is still unread.
let eveningPrefs = {enabled: false, hour: 20, minute: 0, lastDay: -1};
async function loadEvening(){ try{ eveningPrefs = {...eveningPrefs, ...((await dbGet('evening_prefs')) || {})}; }catch(_){} }
function saveEvening(){ return dbSet('evening_prefs', eveningPrefs).catch(()=>{}); }
const pad2 = n => String(n).padStart(2, '0');
const eveningTime = ()=> pad2(eveningPrefs.hour) + ':' + pad2(eveningPrefs.minute);
function showEveningBanner(unmark){
  const st = ManhwaRec.streakStatus(streakState, Date.now());
  showBanner('eveningWarn', `
    <div class="rec-greet">${escapeHTML(ManhwaRec.randomEveningMessage())}</div>
    <p class="rec-note">${escapeHTML(ManhwaRec.eveningBody(st.count))}</p>
    <div class="rec-actions">
      <button class="btn-ghost sm" data-bn="close">ไว้ก่อนน้า</button>
      <button class="btn-primary sm" data-bn="surprise">สุ่มเรื่องให้หน่อย</button>
    </div>`,
    a => { if(a === 'surprise') surpriseMe(); },
    unmark);
}
function maybeRemindEvening(){
  const now = Date.now();
  if(!ManhwaRec.eveningDue(eveningPrefs, streakState, now)) return false;
  const prev = eveningPrefs.lastDay;
  eveningPrefs.lastDay = ManhwaRec.dayIndex(now); saveEvening();
  showEveningBanner(()=>{ eveningPrefs.lastDay = prev; saveEvening(); });
  return true;
}
async function enableEvening(){
  const perm = await askNotifPermission();
  const bg = perm === 'granted' && await registerPeriodic('manhwa-evening', 3 * 3600e3);
  return {perm, bg};
}
function refreshEveningInfo(){
  const el = $('#eveningState'); if(!el) return;
  el.textContent = eveningPrefs.enabled ? 'เปิดอยู่ — ทุกวันตอน ' + eveningTime() + ' ถ้ายังไม่ได้อ่าน' : 'ปิดอยู่ — แตะเพื่อตั้งเวลา';
}
function openEveningModal(){
  openModal('เตือนตอนเย็น', `
    <p class="rec-note" style="text-align:center">ถ้าถึงเวลาที่ตั้งไว้แล้ววันนี้ยังไม่ได้อ่านเลย ฉันจะทักมาเตือนน้า (วันละครั้งเท่านั้น) 🌙</p>
    <label class="ev-row"><span>เปิดการเตือน</span><input type="checkbox" id="ev_on" ${eveningPrefs.enabled ? 'checked' : ''}></label>
    <label class="ev-row"><span>เวลาที่เตือน</span><input type="time" id="ev_time" value="${eveningTime()}"></label>
    <p class="rec-note ev-note">เปิดแอปค้างไว้ ฉันเตือนตรงเวลา · ถ้าปิดแอป จะเตือนผ่านแจ้งเตือนของเครื่อง (ใช้ได้กับ Chrome บน Android ที่ติดตั้งแอปแล้ว) แต่เบราว์เซอร์เป็นคนเลือกเวลาปลุกแอป จึงอาจช้ากว่าที่ตั้งได้</p>
    <div class="modal-actions">
      <button class="btn-ghost" id="ev_test">ดูตัวอย่าง</button>
      <button class="btn-primary" id="ev_save">บันทึก</button>
    </div>`);
  $('#ev_test').onclick = ()=>{
    closeModal();
    setTimeout(()=>{ if(bannerBusy()) return; showEveningBanner(null); }, 250);
  };
  $('#ev_save').onclick = async ()=>{
    const [h, m] = ($('#ev_time').value || '20:00').split(':').map(Number);
    const on = $('#ev_on').checked;
    eveningPrefs.hour = Number.isFinite(h) ? h : 20; eveningPrefs.minute = Number.isFinite(m) ? m : 0;
    eveningPrefs.enabled = on;
    // saving after today's time has passed: start from tomorrow instead of nagging straight away
    const now = Date.now(), d = new Date(now);
    eveningPrefs.lastDay = (d.getHours() * 60 + d.getMinutes() >= eveningPrefs.hour * 60 + eveningPrefs.minute) ? ManhwaRec.dayIndex(now) : -1;
    await saveEvening();
    let msg = 'ปิดการเตือนตอนเย็นแล้ว';
    if(on){
      const r = await enableEvening();
      msg = r.bg ? 'ตั้งเตือนตอน ' + eveningTime() + ' แล้ว ✓' : r.perm === 'granted' ? 'ตั้งแล้ว ✓ (เตือนเมื่อเปิดแอปอยู่)' : 'ตั้งแล้ว ✓ เตือนในแอปตอนเปิดอยู่';
    } else await unregisterPeriodic('manhwa-evening');
    refreshEveningInfo(); closeModal(); toast(msg); Sound.pop();
  };
}

/* -------------------- Backup reminder -------------------- */
// All data lives in this browser only. After 7 days without a backup file, a banner asks (then again after 3 days if dismissed).
const DAY_MS = 864e5, BACKUP_EVERY_DAYS = 7, BACKUP_SNOOZE_DAYS = 3;
let backupMeta = {lastAt: 0, firstSeen: 0, remindedAt: 0};
function saveBackupMeta(){ return dbSet('backup_meta', backupMeta).catch(()=>{}); }
async function loadBackupMeta(){
  try{ backupMeta = {...backupMeta, ...((await dbGet('backup_meta')) || {})}; }catch(_){}
  if(!backupMeta.firstSeen){ backupMeta.firstSeen = Date.now(); saveBackupMeta(); }     // existing users are not nagged on day one
}
const backupAgeDays = now => backupMeta.lastAt ? Math.floor((now - backupMeta.lastAt) / DAY_MS) : null;
function backupInfoText(now){
  const a = backupAgeDays(now);
  return a === null ? 'ยังไม่เคย backup เลย — ดาวน์โหลดไฟล์ไว้หน่อยน้า' : a === 0 ? 'backup ล่าสุด: วันนี้ ✓' : 'backup ล่าสุด: ' + a + ' วันก่อน';
}
function refreshBackupInfo(){ const el = $('#backupInfo'); if(el) el.textContent = backupInfoText(Date.now()); }
function backupDue(now){
  if(state.manhwa.length === 0 && state.collections.length === 0) return false;         // nothing worth saving yet
  return now - Math.max(backupMeta.lastAt, backupMeta.firstSeen) >= BACKUP_EVERY_DAYS * DAY_MS
      && now - backupMeta.remindedAt >= BACKUP_SNOOZE_DAYS * DAY_MS;
}
function maybeRemindBackup(){
  const now = Date.now();
  if(!backupDue(now)) return false;
  const prev = backupMeta.remindedAt;
  backupMeta.remindedAt = now; saveBackupMeta();
  const a = backupAgeDays(now);
  showBanner('backupWarn', `
    <div class="rec-greet">ฉันกลัวข้อมูลของเธอหายน้า 🥺</div>
    <p class="rec-note">${a === null ? 'เธอยังไม่เคย backup เลยนะ' : 'backup ล่าสุดเมื่อ ' + a + ' วันก่อนแล้วน้า'} ข้อมูลอยู่ในเครื่องนี้เครื่องเดียว ส่งออกไฟล์เก็บไว้หน่อยนะ</p>
    <div class="rec-actions">
      <button class="btn-ghost sm" data-bn="close">ไว้ก่อนน้า</button>
      <button class="btn-primary sm" data-bn="go">ส่งออกเลย</button>
    </div>`,
    act => { if(act === 'go') exportData(); },
    ()=>{ backupMeta.remindedAt = prev; saveBackupMeta(); });
  return true;
}

/* -------------------- Weekly stats + goal -------------------- */
// readLog = per-day open counts (recommend.js addReadLog). Saved in IndexedDB, kept when the history list is cleared.
const READLOG_KEY = 'readlog_v1', GOAL_KEY = 'goal_prefs';
let readLog = {}, goalPrefs = {days: ManhwaRec.WEEKLY_GOAL_DEFAULT, doneWeek: -1};
const saveReadLog = ()=> dbSet(READLOG_KEY, readLog).catch(()=>{});
const saveGoal = ()=> dbSet(GOAL_KEY, goalPrefs).catch(()=>{});
async function loadReadLog(){
  try{
    const saved = await dbGet(READLOG_KEY);
    if(saved) readLog = saved;
    else { readLog = ManhwaRec.seedReadLog(state.history); saveReadLog(); }       // first run: start from the existing history
    goalPrefs = {...goalPrefs, ...((await dbGet(GOAL_KEY)) || {})};
  }catch(_){}
}
function logRead(id){
  ManhwaRec.addReadLog(readLog, id, Date.now());
  saveReadLog();
  const w = ManhwaRec.weekStats(readLog, Date.now());
  if(w.daysRead >= goalPrefs.days && goalPrefs.doneWeek !== w.start){            // goal reached: celebrate once per week
    goalPrefs.doneWeek = w.start; saveGoal();
    toast('ครบเป้าหมายสัปดาห์นี้แล้วน้า! 🎉 อ่านครบ ' + goalPrefs.days + ' วัน เก่งที่สุดเลย 💕');
  }
}
function statsMessage(w, goal){
  if(w.daysRead >= goal) return 'ครบเป้าหมายแล้ว! 🎉 เก่งมากก ฉันภูมิใจในตัวเธอสุดๆ เลย';
  if(w.daysRead === 0) return 'สัปดาห์นี้ยังไม่ได้เริ่มเลยน้า มาอ่านกับฉันหน่อยสิ 🥺';
  return 'อีก ' + (goal - w.daysRead) + ' วันก็ถึงเป้าหมายแล้วน้า สู้ๆ 💪';
}
function statsHTML(){
  const w = ManhwaRec.weekStats(readLog, Date.now()), goal = goalPrefs.days;
  const pct = Math.min(100, Math.round(w.daysRead / goal * 100));
  const max = Math.max(1, ...w.days.map(d => d.n));
  const bars = w.days.map((d, i) => `
    <div class="wk-col${d.day === w.today ? ' now' : ''}${d.day > w.today ? ' future' : ''}">
      <span class="wk-n">${d.n || ''}</span>
      <div class="wk-bar"><i style="height:${d.n ? Math.max(10, Math.round(d.n / max * 100)) : 3}%"></i></div>
      <b>${SK_DOW[i]}</b>
    </div>`).join('');
  const diff = w.opens - w.prev.opens;
  const cmp = (w.opens === 0 && w.prev.opens === 0) ? 'ยังไม่มีข้อมูลเทียบ'
    : diff > 0 ? 'มากกว่าสัปดาห์ก่อน ' + diff + ' ครั้ง 📈' : diff < 0 ? 'น้อยกว่าสัปดาห์ก่อน ' + (-diff) + ' ครั้ง' : 'เท่ากับสัปดาห์ก่อน';
  const top = w.top.map(t => ({t, m: state.manhwa.find(x => x.id === t.id)})).filter(x => x.m).slice(0, 3);
  return `
    <div class="wk-hero">
      <div class="wk-days"><b>${w.daysRead}</b><small>/ ${goal} วัน</small></div>
      <div class="streak-bar"><i style="width:${pct}%"></i></div>
      <p class="rec-note" style="text-align:center">${statsMessage(w, goal)}</p>
    </div>
    <h4 class="sk-h">สัปดาห์นี้</h4>
    <div class="wk-chart" role="img" aria-label="จำนวนครั้งที่เปิดอ่านแต่ละวันของสัปดาห์นี้">${bars}</div>
    <div class="wk-cards">
      <div><b>${w.opens}</b><small>ครั้งที่เปิดอ่าน</small></div>
      <div><b>${w.distinct}</b><small>เรื่องที่อ่าน</small></div>
      <div><b>${w.daysRead}</b><small>วันที่อ่าน</small></div>
    </div>
    <p class="rec-note" style="text-align:center">${cmp}</p>
    ${top.length ? `<h4 class="sk-h">เรื่องที่เปิดบ่อยสุด</h4>
      <div class="wk-top">${top.map(({t, m}) => `
        <div class="manage-row"><div class="thumb">${m.img ? `<img src="${m.img}" alt="">` : '<span class="ph">만</span>'}</div>
        <div class="info"><b>${escapeHTML(m.title)}</b><small>${t.n} ครั้ง</small></div></div>`).join('')}</div>` : ''}
    <h4 class="sk-h">เป้าหมายต่อสัปดาห์</h4>
    <div class="wk-goals" role="group" aria-label="เป้าหมายจำนวนวันต่อสัปดาห์">${[1,2,3,4,5,6,7].map(n =>
      `<button type="button" class="wk-goal${n === goal ? ' on' : ''}" data-goal="${n}" aria-pressed="${n === goal}">${n}</button>`).join('')}</div>
    <p class="rec-note" style="text-align:center">อ่านให้ได้กี่วันต่อสัปดาห์ (สัปดาห์เริ่มวันอาทิตย์)</p>
    <div class="modal-actions"><button class="btn-primary" data-close>ปิด</button></div>`;
}
function drawStatsModal(){
  const scroller = $('#modal .modal'), keep = scroller ? scroller.scrollTop : 0;
  $('#modalBody').innerHTML = statsHTML();
  $$('#modalBody [data-close]').forEach(b => b.addEventListener('click', closeModal));
  $$('#modalBody [data-goal]').forEach(b => b.addEventListener('click', ()=>{
    goalPrefs.days = +b.dataset.goal; saveGoal(); Sound.click(); drawStatsModal();
  }));
  if(scroller) scroller.scrollTop = keep;
}
function openStatsModal(){ openModal('สถิติการอ่าน', ''); drawStatsModal(); }

/* -------------------- Day rollover (00:00) -------------------- */
// The streak, today's list and the restore countdown all depend on the date, so they are redrawn the moment a new day starts
// (a timer set for the next 00:00, plus a check every minute and whenever the app comes back to the screen).
let currentDay = ManhwaRec.dayIndex(Date.now()), midnightTimer = null;
function scheduleMidnight(){
  clearTimeout(midnightTimer);
  const n = new Date();
  midnightTimer = setTimeout(checkDay, new Date(n.getFullYear(), n.getMonth(), n.getDate() + 1) - n + 300);
}
function checkDay(){
  const d = ManhwaRec.dayIndex(Date.now());
  const rolled = d !== currentDay;
  if(rolled){ currentDay = d; scheduleMidnight(); }
  if(document.hidden) return;                                       // redrawn when the app is shown again
  if(rolled){ renderToday(); renderSwipeEntry(); if($('#swipeView')) drawSwipe(); }
  renderStreakChip(); refreshStreakModal(); maybeShowBanner();
}
scheduleMidnight();
setInterval(checkDay, 60 * 1000);
document.addEventListener('visibilitychange', ()=>{ if(!document.hidden) checkDay(); });
window.addEventListener('focus', checkDay);
window.addEventListener('pageshow', checkDay);

$('#streakChip').addEventListener('click', ()=>{ Sound.click(); openStreakModal(); });

/* -------------------- What's new (update notes) -------------------- */
// updates.js holds the notes. The pop-up shows the newest one only the first time the app is opened after it;
// อื่นๆ → "มีอะไรใหม่" lists all of them.
const LATEST_UPDATE = ManhwaUpdates.latest;
let seenUpdate = null;
async function loadSeenUpdate(){ try{ seenUpdate = (await dbGet('seen_update')) || null; }catch(_){} }
const hasUnseenUpdate = ()=> seenUpdate !== LATEST_UPDATE.id;
function refreshUpdateBadge(){
  const on = hasUnseenUpdate();
  $('#updNewPill').hidden = !on;
  document.querySelector('.nav-btn[data-target="more"]').classList.toggle('has-dot', on);
}
async function markUpdateSeen(){
  seenUpdate = LATEST_UPDATE.id;
  refreshUpdateBadge();
  try{ await dbSet('seen_update', seenUpdate); }catch(_){}
}
const updateDate = u => u.date ? new Date(u.date + 'T00:00:00').toLocaleDateString('th-TH', {day:'numeric', month:'long', year:'numeric'}) : '';
function updateSectionsHTML(u){
  return u.sections.map(sec => `
    <section class="upd-sec">
      <h4><span class="upd-ic" aria-hidden="true">${escapeHTML(sec.icon)}</span>${escapeHTML(sec.title)}</h4>
      <ul>${sec.items.map(t => `<li>${escapeHTML(t)}</li>`).join('')}</ul>
    </section>`).join('');
}
function showUpdatePopup(u, onClose){
  const el = document.createElement('div');
  el.className = 'upd-backdrop'; el.id = 'updPopup';
  el.innerHTML = `
    <div class="upd" role="dialog" aria-modal="true" aria-label="อัปเดตใหม่">
      <div class="upd-head">
        <span class="upd-tag">NEW · เวอร์ชัน ${escapeHTML(u.version)}</span>
        ${u.date ? `<small class="upd-date">${updateDate(u)}</small>` : ''}
        <h3 class="upd-title">${escapeHTML(u.title)}</h3>
        <p class="upd-intro">${escapeHTML(u.intro)}</p>
      </div>
      <div class="upd-scroll">${updateSectionsHTML(u)}</div>
      <div class="upd-actions">
        <button class="btn-ghost sm" data-upd="all">ดูย้อนหลัง</button>
        <button class="btn-primary sm" data-upd="ok">รับทราบน้า 💕</button>
      </div>
    </div>`;
  const finish = async (openAll)=>{
    if(!el.isConnected) return;
    document.removeEventListener('keydown', onKey);
    el.remove();
    await markUpdateSeen();
    if(onClose) onClose();
    if(openAll) openUpdatesModal();
  };
  const onKey = e=>{ if(e.key === 'Escape') finish(false); };
  el.addEventListener('click', e=>{
    const b = e.target.closest('[data-upd]');
    if(b) finish(b.dataset.upd === 'all');
    else if(e.target === el) finish(false);
  });
  document.addEventListener('keydown', onKey);
  document.body.appendChild(el);
  Sound.pop();
}
function openUpdatesModal(){
  Sound.click();
  openModal('มีอะไรใหม่', `<div class="upd-list">${ManhwaUpdates.UPDATES.map((u, i) => `
    <details class="upd-item"${i === 0 ? ' open' : ''}>
      <summary>
        <span class="upd-ver">เวอร์ชัน ${escapeHTML(u.version)}</span>
        <span class="upd-name">${escapeHTML(u.title)}</span>
        ${i === 0 ? '<span class="upd-latest">ล่าสุด</span>' : ''}
        ${u.date ? `<small>${updateDate(u)}</small>` : ''}
      </summary>
      <p class="upd-intro">${escapeHTML(u.intro)}</p>
      ${updateSectionsHTML(u)}
    </details>`).join('')}</div>
    <div class="modal-actions"><button class="btn-primary" data-close>ปิด</button></div>`);
  markUpdateSeen();
}

/* -------------------- Init -------------------- */
// what normally follows opening the app: a recommendation (after a moment), a waiting certificate, the restore reminder
function afterIntro(){
  setTimeout(async ()=>{ await maybeShowRec(); maybeShowBanner(); }, 900);     // recommendation window first, then a reminder banner (skipped while it is open)
  checkPendingCert();
}
(async function init(){
  await loadState();
  await loadRecPrefs();
  await loadStreak();
  await loadSeenUpdate();
  await loadSwipe();
  await loadUiPrefs();
  await loadEvening();
  await loadBackupMeta();
  await loadReadLog();
  refreshRecToggle(); refreshEveningInfo(); refreshBackupInfo();
  refreshUpdateBadge();
  renderManhwa();
  // opened via a share link?
  const code = extractShareCode(location.hash);
  // opened by tapping a recommendation notification (?rec=<id>&g=<greeting>)
  const qp = new URLSearchParams(location.search);
  const recId = qp.get('rec');
  if(recId){
    try{ history.replaceState(null, '', location.pathname + location.hash); }catch(_){}    // clean the address bar
    if(!showRecFromNotification(recId, qp.get('g'))) setTimeout(maybeShowRec, 900);
    checkPendingCert();
  }
  else if(code) showReceive(code, true);
  else if(hasUnseenUpdate()) showUpdatePopup(LATEST_UPDATE, afterIntro);     // first open after an update: show it once, then the usual
  else afterIntro();
})();
window.addEventListener('hashchange', ()=>{
  const code = extractShareCode(location.hash);
  if(code) showReceive(code, true);
});
