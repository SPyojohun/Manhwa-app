/* ===========================================================
   recommend.js — the app's PURE logic (no DOM, no storage), shared by the page (script.js) AND the service worker (sw.js).
   Anything that must behave the same in both places lives here, and it is the part that can be unit-tested in plain Node
   (set globalThis.self = globalThis, TZ=Asia/Bangkok, then require it and use self.ManhwaRec).

   What is inside:
   - recommendation: greetings, scoring / picking a manhwa, notification text, 4-hour + quiet-hours rule
   - streak:  advanceStreak / currentStreak (a "day" = local calendar day index, rolls at local 00:00)
              restoreStreak / getRepair / restoreInfo (48 h window after the first missed day ends, 4 restores per calendar
              month, cost = number of missed days, restored days keep the streak alive but do NOT add to the count)
              calendarDays (35-cell calendar), streakStatus (everything the UI needs in one object)
   - weekly stats: addReadLog / seedReadLog / weekStats (week starts Sunday)
   - evening reminder: eveningDue / buildEveningNotification
   - daily swipe deck ("อ่านไหม?"): pickSwipeDeck
   Rules for editing: keep every function pure (state in -> new state out, never mutate the argument; normStreak copies),
   keep saved shapes backward compatible (normStreak fills missing fields), and keep it free of window/document.

   One message = greeting  →  "แนะนำสำหรับคุณ"  →  cover  →  "Name"
=========================================================== */
(function(root){
  const RECOMMEND_LABEL = 'แนะนำสำหรับคุณ';

  // 20 different greetings, written like texts from a girl — one is picked at random each time
  const GREETINGS = [
    'คิดถึงอ่ะ... มาอ่านด้วยกันมั้ย 🥺',
    'เธออยู่ไหนน้า~ ทำไมยังไม่ทักมาเลย 💭',
    'กินข้าวยัง? เดี๋ยวค่อยมาอ่านก็ได้นะ 🍚💕',
    'อย่าเพิ่งนอนน้า~ ฉันมีเรื่องมาให้ดู 🌙',
    'เฮ้ออ เบื่ออ่ะ มาอ่านมังฮวากับฉันหน่อย 😪',
    'อุ๊ยย ฉันเจอเรื่องนี้มา ต้องบอกเธอเลย!! 🙈',
    'ตอบหน่อยสิ~ ว่าอยากอ่านเรื่องนี้มั้ย 😚',
    'ทำอะไรอยู่เอ่ย? พักแป๊บนึงนะคนดี 🎀',
    'ไม่ได้งอนนะ แต่ไม่ได้เข้ามานานแล้วน้า 😤💗',
    'จุ๊บๆ ขอให้วันนี้เป็นวันดีๆ น้า 😘🌷',
    'อยู่ตรงนี้นะ ไม่ไปไหนเลย รอเธออยู่ 🥺',
    'เหนื่อยมั้ยวันนี้? มาพักอ่านกับฉันนะ 🤗',
    'ฉันซื้อขนมมาแล้วนะ มาอ่านด้วยกันเร็ว 🍰',
    'เมื่อกี้ฝันถึงเธอด้วยล่ะ... แหะๆ 🙊',
    'ดื่มน้ำยังน้า? แล้วมาดูเรื่องนี้ด้วยกัน 💧',
    'หนูเหงาา~ ตอบหนูหน่อยน้าา 🐰',
    'สัญญาว่าเรื่องนี้ต้องถูกใจแน่ๆ เชื่อฉัน 💋',
    'อ่านเรื่องนี้ไปด้วยกันมั้ย? แอบเขินนะ 😳',
    'อย่าเพิ่งทำงานเยอะนะ มาเล่นกับฉันก่อน 😝',
    'วันนี้ก็สู้ๆ นะคนเก่ง ฉันเป็นกำลังใจให้เสมอ 💪💕'
  ];

  // reading status of a manhwa (m.status); no status = not sorted yet
  const STATUSES = {
    reading: { label: 'กำลังอ่าน', emoji: '📖' },
    plan:    { label: 'อยากอ่าน',  emoji: '💭' },
    done:    { label: 'อ่านจบแล้ว', emoji: '✅' },
    dropped: { label: 'ดรอป',      emoji: '💤' }
  };

  // replies she sends back when you answer "later" to a recommendation
  const LATER_REPLIES = [
    'โอเคค่ะ~ ไว้ค่อยอ่านนะ แต่ห้ามลืมฉันน้า 🥺',
    'ก็ได้ๆ ไม่บังคับหรอก... แต่แอบงอนนิดนึงนะ 😤',
    'รับทราบค่า~ งั้นฉันรออยู่ตรงนี้ละกัน 🌷',
    'อื้มม ไม่เป็นไรจ้า พักผ่อนก่อนนะคนดี 💕',
    'โอเคๆ แต่เดี๋ยวฉันมาตามใหม่นะ! รอไว้เลย 😝',
    'ได้เลย~ ว่างเมื่อไหร่ค่อยมาหาฉันน้า 🎀'
  ];

  // streak: one certificate every STREAK_STEP days of reading in a row
  const STREAK_STEP = 25;
  const STREAK_MESSAGES = [
    'เก่งที่สุดเลย!! อ่านกับฉันมาตั้งนาน ภูมิใจในตัวเธอจัง 🥰',
    'ว้าวว ไม่ขาดเลยสักวัน!! ฉันหลงรักความขยันของเธอแล้วนะ 💕',
    'จุ๊บๆๆ รางวัลคนเก่ง 😘 อยู่กับฉันแบบนี้ไปนานๆ น้า',
    'ฉันบอกแล้วว่าเธอทำได้!! ตื่นเต้นมากกก 🎉',
    'ขอกอดแน่นๆ หนึ่งที สำหรับคนที่ไม่เคยทิ้งฉันไป 🤗',
    'เธอนี่มันที่หนึ่งในใจฉันจริงๆ เลยนะ 🏆💗',
    'เห็นความพยายามของเธอทุกวันเลยน้า เก่งมากกก 🌷',
    'วันนี้ฉันจะเลี้ยงขนมเอง!! ฉลองกันนน 🍰✨',
    'ไม่เคยลืมกันเลยนะ ใจฟูมากเลยอ่ะ 🥺💞',
    'สุดยอดดด! รักเธอที่สุดเลย ไปต่อด้วยกันอีกนะ 💖'
  ];

  // she reacts when you restore a broken streak
  const RESTORE_MESSAGES = [
    'กู้สตรีคให้แล้วน้า~ คราวหน้าอย่าลืมฉันอีกนะ 🥺💕',
    'เฮ้อ โล่งอก... ฉันกลัวสตรีคเธอหายไปแล้วเชียว 😮',
    'เรียบร้อยค่า! แต่สัญญานะว่าจะมาอ่านกับฉันทุกวัน 🤙💗',
    'ไม่เป็นไรน้า ฉันช่วยเก็บไว้ให้แล้ว ไปต่อด้วยกันเลย 🌷',
    'จุ๊บๆ ช่วยชีวิตสตรีคได้ทันเลย ใจฟูจัง 😘',
    'กู้คืนสำเร็จ! คราวหน้าห้ามหายไปเงียบๆ อีกน้า 😤💞'
  ];

  // "you have not read today" reminder in the evening
  const EVENING_MESSAGES = [
    'ทุ่มกว่าแล้วนะ วันนี้เธอยังไม่ได้อ่านกับฉันเลย 🥺',
    'อย่าลืมสตรีคน้า เปิดอ่านสักตอนก่อนนอนก็ยังทันนะ 🌙',
    'คิดถึงจัง... มาอ่านด้วยกันหน่อยมั้ย 💕',
    'ใกล้เที่ยงคืนแล้วน้า รีบมาเก็บสตรีคเร็ว 🔥',
    'วันนี้ฉันเหงาจัง ยังไม่มีใครอ่านด้วยเลย 🥺 มาหาหน่อยสิ',
    'ฮึ่ม ยังไม่เปิดอ่านเลยนะวันนี้ 😤 แค่ตอนเดียวก็ยังดี'
  ];
  const WEEKLY_GOAL_DEFAULT = 5;     // days of reading per week
  const READLOG_KEEP_DAYS = 120;

  const SWIPE_DECK_SIZE = 10;        // cards in the daily "อ่านไหม?" swipe deck

  // streak restore rules
  const RESTORES_PER_MONTH = 4;     // restores you can use per calendar month (local time)
  const RESTORE_WINDOW_DAYS = 2;    // 48 h, counted from the moment the first missed day ended (00:00)
  const CAL_KEEP_DAYS = 120;        // how many reading days are remembered for the calendar

  // how often a message is sent, and when it stays quiet (local time, 24h clock)
  const REC_INTERVAL_MS = 4 * 60 * 60 * 1000;   // every 4 hours
  const QUIET_FROM = 0, QUIET_TO = 7;           // no messages from 00:00 to 06:59

  function randomGreeting(rnd){
    return GREETINGS[Math.floor((rnd || Math.random)() * GREETINGS.length)];
  }

  // when each manhwa was last opened: { id: ms }  (history is newest-first)
  function openedMap(history){
    const o = {};
    (history || []).forEach(h => { if(h && h.manhwaId && !(h.manhwaId in o)) o[h.manhwaId] = h.openedAt || 0; });
    return o;
  }
  // how much we want to recommend this one (0 = never)
  function scoreManhwa(m, opened, now){
    if(m.status === 'dropped') return 0;
    let w = 1;
    if(m.status === 'plan') w *= 3;               // you said you want to read it
    else if(m.status === 'reading') w *= 2.2;     // keep going
    else if(m.status === 'done') w *= 0.35;       // finished: rarely, for a re-read
    else w *= 1.5;                                // not sorted yet
    if(m.pinned) w *= 1.8;                        // favourites
    const last = opened[m.id];
    if(!last) w *= 1.6;                           // never opened
    else {
      const days = ((now || Date.now()) - last) / 864e5;
      w *= days < 1 ? 0.2 : days < 3 ? 0.6 : days < 7 ? 1 : days < 30 ? 1.4 : 1.8;   // not seen for a while
    }
    return w;
  }
  function weightedPick(items, weights, rnd){
    const total = weights.reduce((a, b) => a + b, 0);
    if(total <= 0) return null;
    let r = (rnd || Math.random)() * total;
    for(let i = 0; i < items.length; i++){ r -= weights[i]; if(r < 0) return items[i]; }
    return items[items.length - 1];
  }
  // smarter pick: weighted by status / pinned / how long since you last opened it; never the last one again
  function pickRecommendation(list, lastId, rnd, history, now){
    if(!Array.isArray(list) || list.length === 0) return null;
    const pool = list.length > 1 ? list.filter(m => m.id !== lastId) : list;
    const opened = openedMap(history);
    return weightedPick(pool, pool.map(m => scoreManhwa(m, opened, now)), rnd);
  }
  // "surprise me": a random one you haven't started — wants-to-read, or never opened and unsorted
  function pickSurprise(list, excludeId, rnd, history, now){
    if(!Array.isArray(list) || list.length === 0) return null;
    const opened = openedMap(history);
    let pool = list.filter(m => m.status === 'plan' || (!m.status && !opened[m.id] && !Number.isInteger(m.ep)));
    if(excludeId && pool.length > 1) pool = pool.filter(m => m.id !== excludeId);
    if(pool.length) return pool[Math.floor((rnd || Math.random)() * pool.length)];
    return pickRecommendation(list, excludeId, rnd, history, now);   // nothing unread left: fall back to the smart pick
  }

  // ---- daily swipe deck ("อ่านไหม?") ----
  // Up to n manhwa ids for today, picked at random but weighted like the recommendations (scoreManhwa: wants-to-read, reading,
  // not opened for a while count more; dropped never). Fewer than n eligible -> just those. excludeIds = already in today's deck
  // (used to top the deck up when the library grew during the day). Weighted sampling without replacement: key = rnd^(1/weight).
  function pickSwipeDeck(list, history, rnd, now, n, excludeIds){
    n = n || SWIPE_DECK_SIZE; rnd = rnd || Math.random;
    const opened = openedMap(history), skip = new Set(excludeIds || []);
    const keyed = [];
    (list || []).forEach(m => {
      if(!m || skip.has(m.id)) return;
      const w = scoreManhwa(m, opened, now);
      if(w > 0) keyed.push({id: m.id, k: Math.pow(rnd(), 1 / w)});
    });
    keyed.sort((a, b) => b.k - a.k);
    return keyed.slice(0, n).map(x => x.id);
  }

  // ---- reading streak (pure functions: the page and the service worker both call them) ----
  // A "day" is the local calendar day as an integer. 00:00 local time is where one day ends and the next begins.
  function dayIndex(t){
    const d = new Date(t);
    return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);   // local calendar day
  }
  function dayStart(idx){                                   // local 00:00 (ms) of a day index
    const d = new Date(idx * 864e5);
    return new Date(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()).getTime();
  }
  function monthKey(t){
    const d = new Date(t);
    return d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0');
  }
  function normStreak(s){
    const o = Object.assign({
      count: 0, best: 0, lastDay: -1, certs: [], pending: [],
      days: null,                                     // reading days (for the calendar)
      saved: [],                                      // days that were saved by a restore
      restores: {month: '', used: 0},                 // monthly restore quota
      repair: null,                                   // snapshot of a broken streak that was started again: {count,lastDay,resumedDay}
      lastAt: 0                                       // last time the streak changed (spots a clock set back)
    }, s || {});
    o.certs = (o.certs || []).slice();
    o.pending = (o.pending || []).slice();
    o.saved = (o.saved || []).slice();
    o.restores = Object.assign({month: '', used: 0}, o.restores);
    o.repair = o.repair ? Object.assign({}, o.repair) : null;
    if(Array.isArray(o.days)) o.days = o.days.slice();
    else {                                            // saved before the calendar existed: rebuild it from count / lastDay
      o.days = [];
      if(o.count > 0 && o.lastDay >= 0)
        for(let d = Math.max(o.lastDay - o.count + 1, o.lastDay - CAL_KEEP_DAYS + 1); d <= o.lastDay; d++) o.days.push(d);
    }
    return o;
  }
  function addDay(s, d, today){                       // remember a reading day (sorted, last CAL_KEEP_DAYS only)
    if(!s.days.includes(d)) s.days.push(d);
    s.days.sort((a, b) => a - b);
    const min = today - CAL_KEEP_DAYS;
    s.days = s.days.filter(x => x > min);
    s.saved = s.saved.filter(x => x > min);
  }
  function repairDeadline(lastDay){                   // lastDay + 1 = first missed day; it ends at 00:00 of lastDay + 2
    return dayStart(lastDay + 2 + RESTORE_WINDOW_DAYS);
  }
  function makeCert(days, now, rnd){
    return {days, date: now, msg: Math.floor((rnd || Math.random)() * STREAK_MESSAGES.length)};
  }
  // call when the user reads something. Returns {streak, changed, cert?} — cert is set when a milestone was hit
  function advanceStreak(prev, now, rnd){
    const s = normStreak(prev);
    now = now || Date.now();
    const today = dayIndex(now);
    if(s.lastDay === today) return {streak: s, changed: false};
    if(s.lastDay === today - 1) s.count += 1;
    else {
      // a running streak is broken: keep a snapshot so it can still be restored inside the 48 h window
      s.repair = (s.count > 0 && s.lastDay >= 0 && now < repairDeadline(s.lastDay))
        ? {count: s.count, lastDay: s.lastDay, resumedDay: today} : null;
      s.count = 1;                                            // missed a day -> starts again at 1
    }
    s.lastDay = today;
    s.lastAt = now;
    s.best = Math.max(s.best, s.count);
    addDay(s, today, today);
    let cert = null;
    if(s.count % STREAK_STEP === 0){
      cert = makeCert(s.count, now, rnd);
      s.certs.push(cert);
      s.pending.push(cert.date);                               // celebrate the next time the app is on screen (keyed by date: the same day-count can be earned twice)
    }
    return {streak: s, changed: true, cert};
  }
  // the streak to display today (a streak that was not continued yesterday is already broken)
  function currentStreak(prev, now){
    const s = normStreak(prev);
    return s.lastDay >= dayIndex(now || Date.now()) - 1 ? s.count : 0;
  }

  // ---- restoring a broken streak ----
  // What can be restored right now? null when nothing.
  //   merge:false  the streak is broken and has not been started again  -> the missed days are filled in
  //   merge:true   a new streak was started after the break              -> missed days are filled and old + new are joined
  function getRepair(prev, now){
    const s = normStreak(prev);
    now = now || Date.now();
    const today = dayIndex(now);
    let r = null;
    if(s.count > 0 && s.lastDay >= 0 && s.lastDay < today - 1)
      r = {count: s.count, lastDay: s.lastDay, resumedDay: today, merge: false};
    else if(s.repair && s.repair.lastDay >= 0 && s.lastDay >= s.repair.resumedDay)
      r = {count: s.repair.count, lastDay: s.repair.lastDay, resumedDay: s.repair.resumedDay, merge: true};
    if(!r) return null;
    r.missed = r.resumedDay - 1 - r.lastDay;                  // days to fill = restores it costs
    r.deadline = repairDeadline(r.lastDay);
    if(r.missed < 1 || now >= r.deadline) return null;
    r.left = r.deadline - now;                                // ms left to restore
    return r;
  }
  function restoresLeft(s, now){
    return s.restores.month === monthKey(now) ? Math.max(0, RESTORES_PER_MONTH - s.restores.used) : RESTORES_PER_MONTH;
  }
  function clockLooksWrong(s, now){ return s.lastAt > now + 10 * 60 * 1000; }   // the device clock was set back
  // {repair, quota, max, can, reason}  reason: '' | 'quota' | 'clock'
  function restoreInfo(prev, now){
    now = now || Date.now();
    const s = normStreak(prev);
    const repair = getRepair(s, now), quota = restoresLeft(s, now);
    let reason = '';
    if(repair){
      if(clockLooksWrong(s, now)) reason = 'clock';
      else if(repair.missed > quota) reason = 'quota';
    }
    return {repair, quota, max: RESTORES_PER_MONTH, can: !!repair && !reason, reason};
  }
  // everything the UI needs about the streak at this moment
  function streakStatus(prev, now){
    now = now || Date.now();
    const s = normStreak(prev);
    const count = currentStreak(s, now), readToday = s.lastDay === dayIndex(now);
    return Object.assign({count, best: s.best, readToday, atRisk: count > 0 && !readToday}, restoreInfo(s, now));
  }
  // use restores to fill the missed days. Returns {ok, streak, restored?, merged?, cert?} or {ok:false, reason, streak}
  // The restored days only keep the streak alive: they are not added to the count, so they never earn a certificate by themselves.
  function restoreStreak(prev, now, rnd){
    now = now || Date.now();
    const s = normStreak(prev), info = restoreInfo(s, now);
    if(!info.can) return {ok: false, reason: info.repair ? info.reason : 'none', streak: s};
    const r = info.repair, today = dayIndex(now), mk = monthKey(now);
    if(s.restores.month !== mk) s.restores = {month: mk, used: 0};
    s.restores.used += r.missed;
    for(let i = 1; i <= r.missed; i++){
      const d = r.lastDay + i;
      if(!s.saved.includes(d)) s.saved.push(d);
      addDay(s, d, today);
    }
    let cert = null;
    if(r.merge){
      const before = s.count;
      s.count = r.count + before;                             // old streak + the days read since
      s.repair = null;
      const reached = Math.floor(s.count / STREAK_STEP) * STREAK_STEP;
      if(reached > 0 && reached > Math.floor(before / STREAK_STEP) * STREAK_STEP){
        cert = makeCert(reached, now, rnd);
        s.certs.push(cert); s.pending.push(cert.date);
      }
    } else {
      s.lastDay = r.lastDay + r.missed;                       // = yesterday: the streak is alive again
    }
    s.best = Math.max(s.best, s.count);
    s.lastAt = now;
    return {ok: true, streak: s, restored: r.missed, merged: r.merge, cert};
  }
  // calendar cells for the last `weeks` weeks (Sunday first, ends with the current week)
  // state: read | saved | today (not read yet) | missed | none (before the first reading day) | future
  function calendarDays(prev, now, weeks){
    const s = normStreak(prev);
    now = now || Date.now(); weeks = weeks || 5;
    const today = dayIndex(now), start = today - new Date(now).getDay() - (weeks - 1) * 7;
    const read = new Set(s.days), saved = new Set(s.saved), first = s.days.length ? s.days[0] : Infinity;
    const cells = [];
    for(let d = start; d < start + weeks * 7; d++){
      const state = d > today ? 'future' : saved.has(d) ? 'saved' : read.has(d) ? 'read'
        : d === today ? 'today' : d > first ? 'missed' : 'none';
      cells.push({day: d, dom: new Date(dayStart(d)).getDate(), state, today: d === today});
    }
    return cells;
  }


  // ---- reading log (for the weekly stats): { [dayIndex]: { n: opens, c: { [manhwaId]: opens } } } ----
  function addReadLog(log, id, now){
    log = log || {};
    now = now || Date.now();
    const d = dayIndex(now), e = log[d] || (log[d] = {n: 0, c: {}});
    e.n += 1; e.c[id] = (e.c[id] || 0) + 1;
    const min = d - READLOG_KEEP_DAYS;
    for(const k of Object.keys(log)) if(+k <= min) delete log[k];
    return log;
  }
  // first run: build the log from the history list that already exists
  function seedReadLog(history){
    const log = {};
    (history || []).slice().reverse().forEach(h => addReadLog(log, h.manhwaId, h.openedAt));
    return log;
  }
  function weekStart(idx){ return idx - new Date(dayStart(idx)).getDay(); }     // the Sunday that starts this week
  function weekSummary(log, start){
    const days = [], count = {};
    let opens = 0, daysRead = 0;
    for(let i = 0; i < 7; i++){
      const d = start + i, e = log[d];
      days.push({day: d, n: e ? e.n : 0});
      if(e && e.n > 0){
        daysRead++; opens += e.n;
        for(const id of Object.keys(e.c)) count[id] = (count[id] || 0) + e.c[id];
      }
    }
    const top = Object.keys(count).map(id => ({id, n: count[id]})).sort((a, b) => b.n - a.n);
    return {days, daysRead, opens, distinct: top.length, top};
  }
  // this week (Sunday first) against last week
  function weekStats(log, now){
    log = log || {};
    const today = dayIndex(now || Date.now()), ws = weekStart(today);
    const cur = weekSummary(log, ws), prev = weekSummary(log, ws - 7);
    return Object.assign(cur, {today, start: ws, prev: {daysRead: prev.daysRead, opens: prev.opens}});
  }

  // ---- evening reminder ----
  // prefs: {enabled, hour, minute, lastDay}.  Due from the chosen time until the day ends, once per day, only while today is unread.
  function eveningDue(prefs, streakPrev, now){
    if(!prefs || !prefs.enabled) return false;
    now = now || Date.now();
    const d = new Date(now), today = dayIndex(now);
    const at = (prefs.hour == null ? 20 : prefs.hour) * 60 + (prefs.minute || 0);
    if(d.getHours() * 60 + d.getMinutes() < at) return false;
    if(prefs.lastDay === today) return false;
    return normStreak(streakPrev).lastDay !== today;
  }
  function randomEveningMessage(rnd){
    return EVENING_MESSAGES[Math.floor((rnd || Math.random)() * EVENING_MESSAGES.length)];
  }
  function eveningBody(count){
    return count > 0 ? 'สตรีค ' + count + ' วันของเธอกำลังจะขาดตอนเที่ยงคืนน้า 🔥' : 'เปิดอ่านสักเรื่องเพื่อเริ่มสตรีคใหม่กันนะ 💕';
  }
  function buildEveningNotification(count, rnd){
    const title = randomEveningMessage(rnd);
    return {title, options: {
      body: eveningBody(count),
      icon: 'icons/icon-192.png', badge: 'icons/favicon.png',
      tag: 'manhwa-evening', renotify: true, data: {kind: 'evening'}
    }};
  }

  function randomRestoreMessage(rnd){
    return RESTORE_MESSAGES[Math.floor((rnd || Math.random)() * RESTORE_MESSAGES.length)];
  }

  function randomLaterReply(rnd){
    return LATER_REPLIES[Math.floor((rnd || Math.random)() * LATER_REPLIES.length)];
  }

  function inQuietHours(d){
    const h = (d || new Date()).getHours();
    return QUIET_FROM <= QUIET_TO ? (h >= QUIET_FROM && h < QUIET_TO) : (h >= QUIET_FROM || h < QUIET_TO);
  }
  // time for the next message? (prefs.lastAt = ms timestamp of the previous one)
  function isDue(prefs, now){
    now = now || Date.now();
    return !!(prefs && prefs.enabled) && !inQuietHours(new Date(now)) && (now - (prefs.lastAt || 0)) >= REC_INTERVAL_MS;
  }

  // arguments for registration.showNotification(title, options)
  // opts.hideCover: privacy mode is on -> leave the cover out of the notification (the big image would show on the lock screen)
  function buildNotification(m, greeting, opts){
    greeting = greeting || randomGreeting();
    const options = {
      body: RECOMMEND_LABEL + '\n“' + m.title + '”',
      icon: 'icons/icon-192.png',
      badge: 'icons/favicon.png',
      tag: 'manhwa-recommend',
      renotify: true,
      data: { id: m.id, url: m.url || '', greeting },
      actions: [
        { action: 'read',  title: 'อ่านเลย 📖' },
        { action: 'later', title: 'ไว้ก่อนน้า 🥺' }
      ]
    };
    if(m.img && !(opts && opts.hideCover)) options.image = m.img;           // the cover
    return { title: greeting, options };
  }

  root.ManhwaRec = {
    RECOMMEND_LABEL, GREETINGS, STATUSES, LATER_REPLIES, STREAK_STEP, STREAK_MESSAGES, RESTORE_MESSAGES,
    RESTORES_PER_MONTH, RESTORE_WINDOW_DAYS, REC_INTERVAL_MS, QUIET_FROM, QUIET_TO,
    randomGreeting, randomLaterReply, randomRestoreMessage, openedMap, scoreManhwa, pickRecommendation, pickSurprise,
    dayIndex, dayStart, monthKey, normStreak, advanceStreak, currentStreak,
    getRepair, restoreInfo, streakStatus, restoreStreak, calendarDays,
    SWIPE_DECK_SIZE, pickSwipeDeck,
    EVENING_MESSAGES, WEEKLY_GOAL_DEFAULT, addReadLog, seedReadLog, weekStart, weekStats,
    eveningDue, randomEveningMessage, eveningBody, buildEveningNotification,
    inQuietHours, isDue, buildNotification
  };
})(typeof self !== 'undefined' ? self : window);
