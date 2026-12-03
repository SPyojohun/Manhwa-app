/* ===========================================================
   Minimal QR Code encoder — no dependencies, works offline.
   - Byte mode (UTF-8), versions 1–40, error-correction L/M/Q/H
   - Picks the smallest version that fits; tries the levels in the
     order given and uses the first one that can hold the data.
   Usage:
     const qr = QR.encode(text, ['M','L']);   // throws Error('too-long')
     qr.size, qr.version, qr.level, qr.modules[y][x] (true = dark)
=========================================================== */
const QR = (()=>{
  const LEVELS = {L:0, M:1, Q:2, H:3};
  const FORMAT_BITS = {L:1, M:0, Q:3, H:2};

  // index = version (0 unused)
  const ECC_PER_BLOCK = [
    [-1, 7,10,15,20,26,18,20,24,30,18,20,24,26,30,22,24,28,30,28,28,28,28,30,30,26,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
    [-1,10,16,26,18,24,16,18,22,22,26,30,22,22,24,24,28,28,26,26,26,26,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28,28],
    [-1,13,22,18,26,18,24,18,22,20,24,28,26,24,20,30,24,28,28,26,30,28,30,30,30,30,28,30,30,30,30,30,30,30,30,30,30,30,30,30,30],
    [-1,17,28,22,16,22,28,26,26,24,28,24,28,22,24,24,30,28,28,26,28,30,24,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30,30]
  ];
  const NUM_BLOCKS = [
    [-1,1,1,1,1,1,2,2,2,2,4,4,4,4,4,6,6,6,6,7,8,8,9,9,10,12,12,12,13,14,15,16,17,18,19,19,20,21,22,24,25],
    [-1,1,1,1,2,2,4,4,4,5,5,5,8,9,9,10,10,11,13,14,16,17,17,18,20,21,23,25,26,28,29,31,33,35,37,38,40,43,45,47,49],
    [-1,1,1,2,2,4,4,6,6,8,8,8,10,12,16,12,17,16,18,21,20,23,23,25,27,29,34,34,35,38,40,43,45,48,51,53,56,59,62,65,68],
    [-1,1,1,2,4,4,4,5,6,8,8,11,11,16,16,18,16,19,21,25,25,25,34,30,32,35,37,40,42,45,48,51,54,57,60,63,66,70,74,77,81]
  ];

  /* ---------- capacity helpers ---------- */
  function rawModules(ver){
    let r = (16*ver + 128) * ver + 64;
    if(ver >= 2){
      const n = Math.floor(ver/7) + 2;
      r -= (25*n - 10)*n - 55;
      if(ver >= 7) r -= 36;
    }
    return r;
  }
  function dataCodewords(ver, lv){
    return Math.floor(rawModules(ver)/8) - ECC_PER_BLOCK[lv][ver] * NUM_BLOCKS[lv][ver];
  }
  /* max payload bytes for a version/level (byte mode) */
  function maxBytes(ver, level){
    const lv = LEVELS[level];
    const ccBits = ver <= 9 ? 8 : 16;
    return Math.floor((dataCodewords(ver, lv)*8 - 4 - ccBits) / 8);
  }

  /* ---------- Reed–Solomon over GF(256), poly 0x11D ---------- */
  function gfMul(x, y){
    let z = 0;
    for(let i=7; i>=0; i--){
      z = (z << 1) ^ ((z >>> 7) * 0x11D);
      z ^= ((y >>> i) & 1) * x;
    }
    return z;
  }
  function rsDivisor(deg){
    const r = new Array(deg).fill(0); r[deg-1] = 1;
    let root = 1;
    for(let i=0;i<deg;i++){
      for(let j=0;j<r.length;j++){
        r[j] = gfMul(r[j], root);
        if(j+1 < r.length) r[j] ^= r[j+1];
      }
      root = gfMul(root, 2);
    }
    return r;
  }
  function rsRemainder(data, div){
    const r = new Array(div.length).fill(0);
    for(const b of data){
      const f = b ^ r.shift(); r.push(0);
      div.forEach((c,i)=>{ r[i] ^= gfMul(c, f); });
    }
    return r;
  }

  /* ---------- bit stream -> interleaved codewords ---------- */
  function buildCodewords(bytes, ver, lv){
    const ccBits = ver <= 9 ? 8 : 16;
    const bits = [];
    const put = (val, len)=>{ for(let i=len-1;i>=0;i--) bits.push((val >>> i) & 1); };
    put(0b0100, 4); put(bytes.length, ccBits);
    for(const b of bytes) put(b, 8);
    const cap = dataCodewords(ver, lv) * 8;
    put(0, Math.min(4, cap - bits.length));
    put(0, (8 - bits.length % 8) % 8);
    for(let pad=0xEC; bits.length < cap; pad ^= 0xEC ^ 0x11) put(pad, 8);
    const data = [];
    for(let i=0;i<bits.length;i+=8){
      let v = 0; for(let j=0;j<8;j++) v = (v<<1) | bits[i+j];
      data.push(v);
    }
    const nBlocks = NUM_BLOCKS[lv][ver], eccLen = ECC_PER_BLOCK[lv][ver];
    const raw = Math.floor(rawModules(ver)/8);
    const nShort = nBlocks - raw % nBlocks, shortLen = Math.floor(raw / nBlocks);
    const div = rsDivisor(eccLen);
    const blocks = [];
    for(let i=0,k=0;i<nBlocks;i++){
      const dat = data.slice(k, k + shortLen - eccLen + (i < nShort ? 0 : 1));
      k += dat.length;
      const ecc = rsRemainder(dat, div);
      if(i < nShort) dat.push(0);        // placeholder keeps blocks equal length
      blocks.push(dat.concat(ecc));
    }
    const out = [];
    for(let i=0;i<blocks[0].length;i++){
      blocks.forEach((blk,j)=>{
        if(i !== shortLen - eccLen || j >= nShort) out.push(blk[i]);
      });
    }
    return out;
  }

  /* ---------- matrix ---------- */
  function alignPositions(ver){
    if(ver === 1) return [];
    const n = Math.floor(ver/7) + 2;
    const step = ver === 32 ? 26 : Math.ceil((ver*4 + 4) / (n*2 - 2)) * 2;
    const res = [6];
    for(let pos = ver*4 + 10; res.length < n; pos -= step) res.splice(1, 0, pos);
    return res;
  }

  function makeMatrix(ver){
    const size = ver*4 + 17;
    const m = Array.from({length:size}, ()=> new Array(size).fill(false));
    const fn = Array.from({length:size}, ()=> new Array(size).fill(false));
    const setFn = (x,y,dark)=>{ m[y][x] = dark; fn[y][x] = true; };
    return {size, m, fn, setFn};
  }

  function drawFunctionPatterns(M, ver){
    const {size, setFn} = M;
    for(let i=0;i<size;i++){ setFn(6,i,i%2===0); setFn(i,6,i%2===0); }   // timing
    const finder = (cx,cy)=>{
      for(let dy=-4;dy<=4;dy++) for(let dx=-4;dx<=4;dx++){
        const d = Math.max(Math.abs(dx), Math.abs(dy)), x = cx+dx, y = cy+dy;
        if(x>=0 && x<size && y>=0 && y<size) setFn(x,y, d !== 2 && d !== 4);
      }
    };
    finder(3,3); finder(size-4,3); finder(3,size-4);
    const ap = alignPositions(ver), n = ap.length;
    for(let i=0;i<n;i++) for(let j=0;j<n;j++){
      if((i===0&&j===0) || (i===0&&j===n-1) || (i===n-1&&j===0)) continue;
      for(let dy=-2;dy<=2;dy++) for(let dx=-2;dx<=2;dx++)
        setFn(ap[i]+dx, ap[j]+dy, Math.max(Math.abs(dx), Math.abs(dy)) !== 1);
    }
    drawFormat(M, 'L', 0);        // reserve the format area
    drawVersion(M, ver);
  }

  function drawFormat(M, level, mask){
    const {size, setFn} = M;
    const data = (FORMAT_BITS[level] << 3) | mask;
    let rem = data;
    for(let i=0;i<10;i++) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
    const bits = ((data << 10) | rem) ^ 0x5412;
    const bit = i => ((bits >>> i) & 1) !== 0;
    for(let i=0;i<=5;i++) setFn(8,i,bit(i));
    setFn(8,7,bit(6)); setFn(8,8,bit(7)); setFn(7,8,bit(8));
    for(let i=9;i<15;i++) setFn(14-i,8,bit(i));
    for(let i=0;i<8;i++) setFn(size-1-i,8,bit(i));
    for(let i=8;i<15;i++) setFn(8,size-15+i,bit(i));
    setFn(8,size-8,true);         // always-dark module
  }

  function drawVersion(M, ver){
    if(ver < 7) return;
    const {size, setFn} = M;
    let rem = ver;
    for(let i=0;i<12;i++) rem = (rem << 1) ^ ((rem >>> 11) * 0x1F25);
    const bits = (ver << 12) | rem;
    for(let i=0;i<18;i++){
      const dark = ((bits >>> i) & 1) !== 0;
      const a = size - 11 + i % 3, b = Math.floor(i/3);
      setFn(a,b,dark); setFn(b,a,dark);
    }
  }

  function drawCodewords(M, cw){
    const {size, m, fn} = M;
    let i = 0;
    for(let right = size-1; right >= 1; right -= 2){
      if(right === 6) right = 5;
      for(let vert=0; vert<size; vert++){
        for(let j=0;j<2;j++){
          const x = right - j;
          const up = ((right + 1) & 2) === 0;
          const y = up ? size-1-vert : vert;
          if(!fn[y][x] && i < cw.length*8){
            m[y][x] = ((cw[i >>> 3] >>> (7 - (i & 7))) & 1) !== 0;
            i++;
          }
        }
      }
    }
  }

  const MASKS = [
    (x,y)=> (x+y)%2===0,
    (x,y)=> y%2===0,
    (x,y)=> x%3===0,
    (x,y)=> (x+y)%3===0,
    (x,y)=> (Math.floor(x/3)+Math.floor(y/2))%2===0,
    (x,y)=> x*y%2 + x*y%3 === 0,
    (x,y)=> (x*y%2 + x*y%3)%2 === 0,
    (x,y)=> ((x+y)%2 + x*y%3)%2 === 0
  ];
  function applyMask(M, mask){
    const {size, m, fn} = M, f = MASKS[mask];
    for(let y=0;y<size;y++) for(let x=0;x<size;x++)
      if(!fn[y][x] && f(x,y)) m[y][x] = !m[y][x];
  }

  /* ISO 18004 penalty rules N1–N4 */
  function penalty(M){
    const {size, m} = M;
    let score = 0;
    const line = get=>{
      let run = 1;
      for(let i=1;i<size;i++){
        if(get(i) === get(i-1)){ run++; if(run === 5) score += 3; else if(run > 5) score++; }
        else run = 1;
      }
      // N3: 1:1:3:1:1 finder-like pattern with 4 light modules on a side
      for(let i=0;i<=size-7;i++){
        if(get(i)&&!get(i+1)&&get(i+2)&&get(i+3)&&get(i+4)&&!get(i+5)&&get(i+6)){
          const before = i>=4 && !get(i-1)&&!get(i-2)&&!get(i-3)&&!get(i-4);
          const after  = i+10<size && !get(i+7)&&!get(i+8)&&!get(i+9)&&!get(i+10);
          if(before) score += 40;
          if(after)  score += 40;
        }
      }
    };
    for(let y=0;y<size;y++) line(i=> m[y][i]);
    for(let x=0;x<size;x++) line(i=> m[i][x]);
    let dark = 0;
    for(let y=0;y<size;y++) for(let x=0;x<size;x++){
      if(m[y][x]) dark++;
      if(x<size-1 && y<size-1 && m[y][x]===m[y][x+1] && m[y][x]===m[y+1][x] && m[y][x]===m[y+1][x+1]) score += 3;
    }
    const total = size*size;
    score += (Math.ceil(Math.abs(dark*20 - total*10) / total) - 1) * 10;
    return score;
  }

  /* ---------- public ---------- */
  function encode(text, levels){
    levels = levels && levels.length ? levels : ['M','L'];
    const bytes = Array.from(new TextEncoder().encode(String(text)));
    let ver = 0, level = '';
    outer:
    for(const lvName of levels){
      for(let v=1; v<=40; v++){
        if(bytes.length <= maxBytes(v, lvName)){ ver = v; level = lvName; break outer; }
      }
    }
    if(!ver) throw new Error('too-long');
    const lv = LEVELS[level];
    const cw = buildCodewords(bytes, ver, lv);
    const M = makeMatrix(ver);
    drawFunctionPatterns(M, ver);
    drawCodewords(M, cw);
    let best = 0, bestScore = Infinity;
    for(let mask=0; mask<8; mask++){
      applyMask(M, mask); drawFormat(M, level, mask);
      const s = penalty(M);
      if(s < bestScore){ bestScore = s; best = mask; }
      applyMask(M, mask);                 // undo
    }
    applyMask(M, best); drawFormat(M, level, best);
    return {size:M.size, version:ver, level, mask:best, modules:M.m, bytes:bytes.length};
  }

  return {encode, maxBytes, _dataCodewords: dataCodewords};
})();

if(typeof module !== 'undefined') module.exports = QR;   // for Node-based tests
