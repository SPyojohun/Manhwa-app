/* ===========================================================
   만화 — Manhwa Library
   - IndexedDB persistence (resists cache clearing)
   - JSON Export/Import for backup
   - PWA installable
   - Share system (serverless: items are packed into a link, shown as a
     QR code that expires after 1 hour)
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

function openDB(){
  return new Promise((res, rej)=>{
    const req = indexedDB.open(DB_NAME, DB_VER);
    req.onupgradeneeded = ()=>{
      const db = req.result;
      if(!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE);
    };
    req.onsuccess = ()=>res(req.result);
    req.onerror = ()=>rej(req.error);
  });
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
let saveTimer;
async function saveState(){
  clearTimeout(saveTimer);
  saveTimer = setTimeout(()=> dbSet(STATE_KEY, state), 120);
}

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
  if(name==='search') $('#searchInput').focus();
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
  return `<span style="font-family:'Noto Sans KR',sans-serif;font-weight:900;">만화</span>`;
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
      <button class="today-card" data-id="${m.id}" aria-label="เปิด ${escapeHTML(m.title)}">
        <div class="today-img">${m.img ? `<img src="${m.img}" alt="" loading="lazy">` : placeholderImg()}</div>
        <span>${escapeHTML(m.title)}</span>
      </button>
      <button class="pin-btn on" data-action="pin" data-id="${m.id}" aria-pressed="true" aria-label="เลิกปักหมุด">${PIN_SVG}</button>
    </div>`).join('');
  sec.hidden = false;
}
$('#pinnedRow').addEventListener('click', e=>{
  const c = e.target.closest('.today-card'); if(c) openManhwa(c.dataset.id);
});
// one delegated handler: works in the grid, search results and the collection viewer
document.addEventListener('click', e=>{
  const b = e.target.closest('[data-action="pin"]'); if(!b) return;
  e.preventDefault(); e.stopPropagation();
  togglePin(b.dataset.id);
});

function manhwaCard(m){
  const img = m.img
    ? `<img src="${m.img}" alt="${escapeHTML(m.title)}" loading="lazy">`
    : placeholderImg();
  return `
    <div class="card" data-id="${m.id}">
      <div class="card-img">${img}${pinBtn(m)}</div>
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
    <button class="today-card" data-id="${m.id}" aria-label="เปิด ${escapeHTML(m.title)}">
      <div class="today-img">${m.img ? `<img src="${m.img}" alt="" loading="lazy">` : placeholderImg()}</div>
      <span>${escapeHTML(m.title)}</span>
    </button>`).join('');
  sec.hidden = false;
}
$('#todayRow').addEventListener('click', e=>{
  const c = e.target.closest('.today-card'); if(c) openManhwa(c.dataset.id);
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
  if(state.manhwa.length===0){
    if(selectMode){ selectMode=false; selectedIds.clear(); document.body.classList.remove('selecting'); $('#selectBar').hidden=true; $('#btnQuickAdd').hidden=false; }
    grid.classList.remove('selecting');
    grid.innerHTML = '';
    $('#manhwaEmpty').classList.add('show');
    return;
  }
  $('#manhwaEmpty').classList.remove('show');
  // sort newest first
  const list = [...state.manhwa].sort((a,b)=> b.createdAt - a.createdAt);
  grid.innerHTML = list.map(manhwaCard).join('');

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
    if(v === null) delete m.ep; else m.ep = v;
    saveState();
    closeModal();
    renderManhwa();
    toast(v === null ? 'ลบป้ายตอนที่แล้ว' : 'บันทึกตอนที่ ' + v);
    Sound.pop();
  };
  $('#ep_save').addEventListener('click', save);
  input.addEventListener('keydown', e=>{ if(e.key === 'Enter'){ e.preventDefault(); save(); } });
  setTimeout(()=>{ input.focus(); input.select(); }, 50);
}

/* quick-add (+) next to "เลือก" */
$('#btnQuickAdd').addEventListener('click', ()=>{ Sound.click(); openManhwaForm(); });

/* -------------------- Add/Edit Manhwa form -------------------- */
function openManhwaForm(id){
  const editing = state.manhwa.find(m => m.id===id);
  let imgData = editing?.img || '';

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
      <label>รูปปก <small>(ไม่บังคับ — ถ้าไม่ใส่ จะใช้รูป "만화")</small></label>
      <div class="img-picker">
        <div class="img-preview" id="f_imgPreview">${imgData? `<img src="${imgData}">`:'만화'}</div>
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

  $('#f_pickImg').addEventListener('click', ()=> $('#f_imgInput').click());
  $('#f_imgInput').addEventListener('change', async (e)=>{
    const file = e.target.files[0]; if(!file) return;
    const compressed = await compressImage(file);
    imgData = compressed;
    $('#f_imgPreview').innerHTML = `<img src="${imgData}">`;
  });
  $('#f_clearImg').addEventListener('click', ()=>{
    imgData=''; $('#f_imgPreview').innerHTML='만화';
  });
  $('#f_save').addEventListener('click', ()=>{
    const title = $('#f_title').value.trim();
    const url = $('#f_url').value.trim();
    const desc = $('#f_desc').value.trim();
    if(!title){ toast('กรุณาใส่ชื่อ'); return; }
    if(!url){ toast('กรุณาใส่ URL'); return; }
    if(editing){
      Object.assign(editing, {title, url, desc, img:imgData});
      toast('บันทึกแล้ว');
    } else {
      state.manhwa.push({id:uid(), title, url, desc, img:imgData, createdAt:Date.now()});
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
  g.querySelectorAll('[data-action="del-col"]').forEach(b=> b.addEventListener('click',()=> confirmDelete('คอลเล็กชั่นนี้', ()=>{
    state.collections = state.collections.filter(c=> c.id!==b.dataset.id);
    saveState(); renderCollections(); toast('ลบคอลเล็กชั่นแล้ว');
  })));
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
    <label class="check-row">
      <input type="checkbox" data-mid="${m.id}" ${selected.has(m.id)?'checked':''}>
      <span class="thumb">${m.img?`<img src="${m.img}">`:'만'}</span>
      <span>${escapeHTML(m.title)}</span>
    </label>`).join('') || '<p style="padding:12px;color:var(--ink-soft);font-size:13px;">ยังไม่มีมังฮวา</p>';

  openModal(editing?'แก้ไขคอลเล็กชั่น':'สร้างคอลเล็กชั่น', `
    <div class="field"><label>ชื่อคอลเล็กชั่น</label>
      <input type="text" id="c_name" value="${escapeHTML(editing?.name||'')}" placeholder="เช่น โรแมนติกย้อนยุค"></div>
    <div class="field"><label>คำอธิบาย <small>(ไม่บังคับ)</small></label>
      <textarea id="c_desc">${escapeHTML(editing?.desc||'')}</textarea></div>
    <div class="field"><label>รูป <small>(ไม่บังคับ)</small></label>
      <div class="img-picker">
        <div class="img-preview" id="c_imgPreview">${imgData?`<img src="${imgData}">`:'만화'}</div>
        <div class="img-pick-btns">
          <button type="button" class="btn-ghost" id="c_pickImg">เลือกรูป</button>
          <button type="button" class="btn-ghost" id="c_clearImg">ล้างรูป</button>
        </div>
      </div>
      <input type="file" id="c_imgInput" accept="image/*" hidden>
    </div>
    <div class="field"><label>เลือกมังฮวาในคอลเล็กชั่น</label>
      <div class="check-list" id="c_items">${itemsHTML}</div>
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
  $('#c_clearImg').onclick = ()=>{ imgData=''; $('#c_imgPreview').innerHTML='만화'; };

  $('#c_items').addEventListener('change', e=>{
    const cb = e.target;
    if(cb.checked) selected.add(cb.dataset.mid); else selected.delete(cb.dataset.mid);
  });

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
  const img = h.img ? `<img src="${h.img}" alt="${escapeHTML(h.name)}" loading="lazy">` : `<span style="font-family:'Noto Sans KR';font-weight:900;">여주</span>`;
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
  g.querySelectorAll('[data-action="del-h"]').forEach(b=> b.addEventListener('click',()=> confirmDelete('นางเอกคนนี้', ()=>{
    state.heroines = state.heroines.filter(h=>h.id!==b.dataset.id);
    saveState(); renderHeroines(); toast('ลบแล้ว');
  })));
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
        <div class="img-preview" id="h_imgPreview" style="border-radius:50%;width:80px;height:80px;">${imgData?`<img src="${imgData}">`:'여주'}</div>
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
  $('#h_clearImg').onclick = ()=>{ imgData=''; $('#h_imgPreview').innerHTML='여주'; };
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
$('#searchInput').addEventListener('input', e=>{
  const q = e.target.value.trim().toLowerCase();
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
  box.querySelectorAll('[data-action="open"]').forEach(b=> b.addEventListener('click',()=> openManhwa(b.dataset.id)));
  box.querySelectorAll('[data-action="edit"]').forEach(b=> b.addEventListener('click',()=> openManhwaForm(b.dataset.id)));
  box.querySelectorAll('[data-action="view"]').forEach(b=> b.addEventListener('click',()=> viewCollection(b.dataset.id)));
  box.querySelectorAll('[data-action="edit-h"]').forEach(b=> b.addEventListener('click',()=> openHeroineForm(b.dataset.id)));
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
      <div class="thumb">${m.img?`<img src="${m.img}">`:'만'}</div>
      <div class="info"><b>${escapeHTML(m.title)}</b><small>${escapeHTML(m.url)}</small></div>
      <div class="acts">
        <button data-act="edit" aria-label="แก้ไข"><svg viewBox="0 0 24 24"><path d="M4 20h4l10-10-4-4L4 16v4z" stroke="currentColor" stroke-width="2" fill="none"/></svg></button>
        <button class="del" data-act="del" aria-label="ลบ"><svg viewBox="0 0 24 24"><path d="M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13" stroke="currentColor" stroke-width="2" fill="none"/></svg></button>
      </div>
    </div>`).join('')}</div>`;
  openModal('จัดการมังฮวา', html);
  $$('#modalBody .manage-row').forEach(row=>{
    const id = row.dataset.id;
    row.querySelector('[data-act="edit"]').onclick = ()=>{ closeModal(); openManhwaForm(id); };
    row.querySelector('[data-act="del"]').onclick = ()=> confirmDelete(`มังฮวานี้`, ()=>{
      state.manhwa = state.manhwa.filter(m=> m.id!==id);
      // also remove from collections
      state.collections.forEach(c => c.items = c.items.filter(i=> i!==id));
      saveState(); renderManhwa();
      toast('ลบแล้ว');
      openManageModal(); // refresh
    });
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

  const scroller = $('#modal .modal');
  function draw(){
    const keepScroll = scroller ? scroller.scrollTop : 0;
    // drop picks that no longer exist
    for(const id of [...picked]) if(!state.history.some(h=>h.id===id)) picked.delete(id);
    const rows = state.history.map(h=>{
      const d = new Date(h.openedAt);
      const time = d.toLocaleString('th-TH',{dateStyle:'medium',timeStyle:'short'});
      const m = state.manhwa.find(x=>x.id===h.manhwaId);
      const thumb = `<div class="thumb">${m?.img?`<img src="${m.img}">`:'만'}</div>`;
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
        confirmDelete(`ประวัติที่เลือก ${ids.size} รายการ`, ()=>{
          state.history = state.history.filter(h=> !ids.has(h.id));
          saveState();
          toast(`ลบประวัติแล้ว ${ids.size} รายการ`);
          openHistoryModal();
        });
      };
    } else {
      body.querySelectorAll('[data-mid]').forEach(b=> b.onclick = ()=> openManhwa(b.dataset.mid));
      $('#h_select').onclick = ()=>{ Sound.click(); selecting = true; draw(); };
      $('#h_clear').onclick = ()=> confirmDelete('ประวัติทั้งหมด', ()=>{
        state.history = []; saveState(); openHistoryModal(); toast('ล้างประวัติแล้ว');
      });
    }
    if(scroller) scroller.scrollTop = keepScroll;
  }
  draw();
}

/* -------------------- Modal core -------------------- */
let onModalClose = null; // optional callback fired when the modal is dismissed
function openModal(title, bodyHTML){
  onModalClose = null;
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

/* -------------------- Confirm dialog -------------------- */
function confirmDelete(what, onConfirm){
  Sound.warn();
  openModal('ยืนยันการลบ', `
    <div class="confirm-text">
      ต้องการลบ <b>${escapeHTML(what)}</b> ใช่หรือไม่?<br>
      การลบนี้ไม่สามารถย้อนกลับได้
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
  const blob = new Blob([JSON.stringify(state,null,2)], {type:'application/json'});
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  const ts = new Date().toISOString().slice(0,10);
  a.href = url; a.download = `manhwa-backup-${ts}.json`;
  a.click();
  URL.revokeObjectURL(url);
  toast('ดาวน์โหลด backup แล้ว');
  Sound.pop();
}

$('#importFile').addEventListener('change', async e=>{
  const f = e.target.files[0]; if(!f) return;
  try{
    const text = await f.text();
    const data = JSON.parse(text);
    if(!data || typeof data!=='object') throw 0;
    confirmDelete('ข้อมูลปัจจุบันทั้งหมด (จะถูกแทนที่)', async ()=>{
      state = {
        manhwa: data.manhwa||[],
        collections: data.collections||[],
        heroines: data.heroines||[],
        history: data.history||[],
      };
      await saveState();
      renderManhwa();
      toast('นำเข้าข้อมูลแล้ว');
      showPage('manhwa');
    });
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
  confirmDelete(`มังฮวาที่เลือก ${ids.size} เรื่อง`, ()=>{
    state.manhwa = state.manhwa.filter(m=> !ids.has(m.id));
    state.collections.forEach(c => c.items = c.items.filter(i=> !ids.has(i)));  // keep collections consistent
    selectedIds.clear();
    saveState();
    renderManhwa();          // stays in select mode (resets itself if the library is now empty)
    toast(`ลบแล้ว ${ids.size} เรื่อง`);
  });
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
      <div class="thumb">${it.img?`<img src="${it.img}" alt="">`:'만'}</div>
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
const APP_VERSION = '4';   // keep in step with CACHE in sw.js (manhwa-v4)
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
    await Promise.all(['./','index.html','style.css','script.js','qr.js','manifest.json','sw.js']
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

/* -------------------- Init -------------------- */
(async function init(){
  await loadState();
  renderManhwa();
  // opened via a share link?
  const code = extractShareCode(location.hash);
  if(code) showReceive(code, true);
})();
window.addEventListener('hashchange', ()=>{
  const code = extractShareCode(location.hash);
  if(code) showReceive(code, true);
});
