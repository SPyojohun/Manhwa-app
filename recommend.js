/* ===========================================================
   Recommended-manhwa message
   Shared by the page (script.js) and the service worker (sw.js),
   so it must not touch the DOM.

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

  // ---- reading streak (pure functions: the page and the service worker both call them) ----
  function dayIndex(t){
    const d = new Date(t);
    return Math.floor(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()) / 864e5);   // local calendar day
  }
  function normStreak(s){
    return Object.assign({count: 0, best: 0, lastDay: -1, certs: [], pending: []}, s || {});
  }
  // call when the user reads something. Returns {streak, changed, cert?} — cert is set when a milestone was hit
  function advanceStreak(prev, now, rnd){
    const s = normStreak(prev);
    now = now || Date.now();
    const today = dayIndex(now);
    if(s.lastDay === today) return {streak: s, changed: false};
    s.count = (s.lastDay === today - 1) ? s.count + 1 : 1;     // missed a day -> starts again at 1
    s.lastDay = today;
    s.best = Math.max(s.best, s.count);
    let cert = null;
    if(s.count % STREAK_STEP === 0){
      cert = {days: s.count, date: now, msg: Math.floor((rnd || Math.random)() * STREAK_MESSAGES.length)};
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
  function buildNotification(m, greeting){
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
    if(m.img) options.image = m.img;           // the cover
    return { title: greeting, options };
  }

  root.ManhwaRec = {
    RECOMMEND_LABEL, GREETINGS, STATUSES, LATER_REPLIES, STREAK_STEP, STREAK_MESSAGES,
    REC_INTERVAL_MS, QUIET_FROM, QUIET_TO,
    randomGreeting, randomLaterReply, openedMap, scoreManhwa, pickRecommendation, pickSurprise,
    dayIndex, normStreak, advanceStreak, currentStreak,
    inQuietHours, isDue, buildNotification
  };
})(typeof self !== 'undefined' ? self : window);
