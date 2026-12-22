// One canvas atlas for everything printed or lit: street-name panels, parking signs,
// pedestrian-signal symbols and the LED lens pattern. All wording is generic and original.
import * as THREE from 'three';

const W = 2048, H = 2048;
const rect = (x, y, w, h) => [x / W, 1 - (y + h) / H, (x + w) / W, 1 - y / H];

const FONT = "'Helvetica Neue', 'Arial Narrow', Arial, sans-serif";
const rounded = (g,x,y,w,h,r) => { g.beginPath(); g.moveTo(x+r,y); g.arcTo(x+w,y,x+w,y+h,r); g.arcTo(x+w,y+h,x,y+h,r); g.arcTo(x,y+h,x,y,r); g.arcTo(x,y,x+w,y,r); g.closePath(); };

function paintName(g,name) {
  const rr=(...args)=>rounded(g,...args);
    const x = 0, y = 0, w = 1024, h = 150;
    g.fillStyle = '#0d5a38'; rr(x + 2, y + 2, w - 4, h - 4, 16); g.fill();
    g.strokeStyle = '#e9efe9'; g.lineWidth = 7; rr(x + 10, y + 10, w - 20, h - 20, 12); g.stroke();
    const m = name.match(/^(.*)\s(\S+)$/), main = m ? m[1] : name, suf = m ? m[2] : '';
    g.fillStyle = '#f2f6f1'; g.textBaseline = 'alphabetic';
    g.font = `600 104px ${FONT}`; const mw = g.measureText(main).width;
    g.font = `600 58px ${FONT}`; const sw = g.measureText(suf).width;
    const tot = mw + 22 + sw, x0 = x + (w - tot) / 2;
    g.font = `600 104px ${FONT}`; g.textAlign = 'left'; g.fillText(main, x0, y + 112);
    g.font = `600 58px ${FONT}`; g.fillText(suf, x0 + mw + 22, y + 112);
    // a little road film along the bottom edge
    const gr = g.createLinearGradient(0, y + 80, 0, y + h); gr.addColorStop(0, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(10,8,4,0.28)');
    g.fillStyle = gr; g.fillRect(x, y + 80, w, h - 80);
}

export function makeNameAtlas(streets) {
  const names = [...new Set(streets.map(s=>s.name))];
  const cols = names.length>1?2:1, w=1024*cols, h=160*Math.ceil(names.length/cols);
  const c=document.createElement('canvas'); c.width=w;c.height=h;
  const g=c.getContext('2d'), uv={};
  g.fillStyle='#000';g.fillRect(0,0,w,h);
  names.forEach((name,i)=>{
    const x=1024*(i%cols), y=160*Math.floor(i/cols);
    g.save();g.translate(x,y);paintName(g,name);g.restore();
    uv[name]=[x/w,1-(y+150)/h,(x+1024)/w,1-y/h];
  });
  const tex = new THREE.CanvasTexture(c); tex.colorSpace=THREE.SRGBColorSpace; tex.anisotropy=8;
  return {tex,uv};
}

export function makeAtlas(G) {
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = '#000'; g.fillRect(0, 0, W, H);
  const uv = {};
  const rr = (x, y, w, h, r) => { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); };
  const FONT = "'Helvetica Neue', 'Arial Narrow', Arial, sans-serif";

  // ---- street-name panels (white on green), 1024 x 150 each ---------------------------------
  // Reserve the left half for names. Scale and wrap within it as more streets are added.
  const count = G.level.streets.length;
  const columns = Math.ceil(Math.sqrt(count * 160 / H));
  const rows = Math.ceil(count / columns);
  const scale = Math.min(1 / columns, H / (rows * 160));
  G.level.streets.forEach((s, i) => {
    const left = (i % columns) * 1024 * scale, top = Math.floor(i / columns) * 160 * scale;
    g.save();
    g.translate(left, top);
    g.scale(scale, scale);
    const w=1024,h=150;
    paintName(g,s.name);
    g.restore();
    uv['name_' + s.id] = rect(left, top, w * scale, h * scale);
  });

  // ---- parking / regulation signs, 256 x 384 each -------------------------------------------
  const signs = [
    { id: 'no_standing', col: '#b3211c', lines: ['NO', 'STANDING', 'ANYTIME'], arrow: true },
    { id: 'two_hour', col: '#16663c', lines: ['2 HOUR', 'PARKING', '8AM – 7PM', 'EXCEPT SUNDAY'], arrow: true },
    { id: 'cleaning', col: '#b3211c', lines: ['NO PARKING', 'TUES & FRI', '9 – 10:30AM', 'STREET CLEANING'], arrow: false },
    { id: 'loading', col: '#b3211c', lines: ['LOADING', 'ZONE', '30 MIN LIMIT', 'COMMERCIAL ONLY'], arrow: true },
  ];
  signs.forEach((s, i) => {
    const x = 1024 + i * 256, y = 0, w = 256, h = 384;
    g.fillStyle = '#e9e7df'; rr(x + 3, y + 3, w - 6, h - 6, 18); g.fill();
    g.strokeStyle = s.col; g.lineWidth = 8; rr(x + 14, y + 14, w - 28, h - 28, 12); g.stroke();
    g.fillStyle = s.col; g.textAlign = 'center';
    let ty = y + 92;
    s.lines.forEach((ln, k) => {
      const big = k < 2; g.font = `700 ${big ? 50 : 30}px ${FONT}`;
      let fs = big ? 50 : 30; while (g.measureText(ln).width > w - 50 && fs > 14) { fs -= 2; g.font = `700 ${fs}px ${FONT}`; }
      g.fillText(ln, x + w / 2, ty); ty += big ? 56 : 42;
    });
    if (s.arrow) { // double-headed arrow
      const ay = y + h - 54; g.lineWidth = 9; g.strokeStyle = s.col;
      g.beginPath(); g.moveTo(x + 62, ay); g.lineTo(x + w - 62, ay); g.stroke();
      for (const d of [-1, 1]) { const ax = x + w / 2 + d * (w / 2 - 44); g.beginPath(); g.moveTo(ax, ay); g.lineTo(ax - d * 26, ay - 17); g.lineTo(ax - d * 26, ay + 17); g.closePath(); g.fill(); }
    }
    // grime, sun-fade and a sticker ghost
    const gr = g.createLinearGradient(0, y, 0, y + h); gr.addColorStop(0, 'rgba(60,50,30,0.16)'); gr.addColorStop(0.3, 'rgba(0,0,0,0)'); gr.addColorStop(1, 'rgba(40,34,24,0.26)');
    g.fillStyle = gr; g.fillRect(x, y, w, h);
    g.fillStyle = 'rgba(70,70,66,0.25)'; g.fillRect(x + 150, y + 300 - i * 40, 60, 34);
    uv['sign_' + s.id] = rect(x, y, w, h);
  });

  // ---- pedestrian signal symbols (drawn white; tinted by vertex colour) ----------------------
  { // raised hand
    const x = 1024, y = 400, s = 256; g.save(); g.translate(x + s / 2, y + s / 2);
    g.fillStyle = '#fff';
    rr(-52, -10, 104, 96, 30); g.fill();                                   // palm
    for (let i = 0; i < 4; i++) { rr(-52 + i * 27, -92 + Math.abs(i - 1.4) * 12, 22, 100, 11); g.fill(); } // fingers
    g.save(); g.translate(56, 30); g.rotate(0.6); rr(-10, -52, 22, 70, 11); g.fill(); g.restore();         // thumb
    g.restore(); uv.hand = rect(x, y, s, s);
  }
  { // walking figure
    const x = 1280, y = 400, s = 256; g.save(); g.translate(x + s / 2, y + s / 2);
    g.fillStyle = '#fff'; g.strokeStyle = '#fff'; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.arc(8, -86, 19, 0, Math.PI * 2); g.fill();
    g.lineWidth = 26; g.beginPath(); g.moveTo(4, -54); g.lineTo(-6, 10); g.stroke();                       // torso
    g.lineWidth = 17;
    g.beginPath(); g.moveTo(4, -48); g.lineTo(-34, -22); g.lineTo(-46, 6); g.stroke();                     // back arm
    g.beginPath(); g.moveTo(6, -46); g.lineTo(40, -22); g.lineTo(54, -34); g.stroke();                     // front arm
    g.lineWidth = 20;
    g.beginPath(); g.moveTo(-6, 10); g.lineTo(30, 52); g.lineTo(34, 102); g.stroke();                      // front leg
    g.beginPath(); g.moveTo(-6, 10); g.lineTo(-30, 56); g.lineTo(-62, 92); g.stroke();                     // back leg
    g.restore(); uv.walk = rect(x, y, s, s);
  }
  { // LED lens: a disc of dots
    const x = 1536, y = 400, s = 256, cx = x + s / 2, cy = y + s / 2;
    const rg = g.createRadialGradient(cx, cy, 0, cx, cy, s / 2); rg.addColorStop(0, '#9a9a9a'); rg.addColorStop(0.8, '#6a6a6a'); rg.addColorStop(1, '#1a1a1a');
    g.fillStyle = rg; g.beginPath(); g.arc(cx, cy, s / 2 - 2, 0, Math.PI * 2); g.fill();
    g.fillStyle = '#fff';
    for (let j = -9; j <= 9; j++) for (let i = -9; i <= 9; i++) {
      const px = cx + (i + (j & 1) * 0.5) * 13, py = cy + j * 11.3; if (Math.hypot(px - cx, py - cy) > s / 2 - 10) continue;
      g.beginPath(); g.arc(px, py, 4.2, 0, Math.PI * 2); g.fill();
    }
    uv.lens = rect(x, y, s, s);
  }
  { // plain soft-white patch (lamp lenses, countdown blanks)
    const x = 1792, y = 400, s = 128; g.fillStyle = '#fff'; g.fillRect(x, y, s, s); uv.white = rect(x + 8, y + 8, s - 16, s - 16);
  }
  { // speed limit
    const x = 1024, y = 672, w = 256, h = 320;
    g.fillStyle = '#ecebe4'; rr(x + 3, y + 3, w - 6, h - 6, 16); g.fill(); g.strokeStyle = '#141414'; g.lineWidth = 7; rr(x + 13, y + 13, w - 26, h - 26, 10); g.stroke();
    g.fillStyle = '#141414'; g.textAlign = 'center'; g.font = `700 44px ${FONT}`; g.fillText('SPEED', x + w / 2, y + 74); g.fillText('LIMIT', x + w / 2, y + 122);
    g.font = `700 150px ${FONT}`; g.fillText('25', x + w / 2, y + 270);
    uv.sign_speed = rect(x, y, w, h);
  }
  { // no turn on red
    const x = 1280, y = 672, w = 256, h = 320;
    g.fillStyle = '#ecebe4'; rr(x + 3, y + 3, w - 6, h - 6, 16); g.fill(); g.strokeStyle = '#141414'; g.lineWidth = 7; rr(x + 13, y + 13, w - 26, h - 26, 10); g.stroke();
    g.fillStyle = '#141414'; g.textAlign = 'center'; g.font = `700 60px ${FONT}`; g.fillText('NO', x + w / 2, y + 86); g.fillText('TURN', x + w / 2, y + 150); g.fillText('ON', x + w / 2, y + 214);
    g.fillStyle = '#b3211c'; g.fillText('RED', x + w / 2, y + 282);
    uv.sign_noturn = rect(x, y, w, h);
  }
  { // push-button plaque
    const x = 1536, y = 672, w = 192, h = 256;
    g.fillStyle = '#e9e7df'; rr(x + 2, y + 2, w - 4, h - 4, 10); g.fill(); g.fillStyle = '#141414'; g.textAlign = 'center';
    g.font = `700 30px ${FONT}`; g.fillText('PUSH', x + w / 2, y + 50); g.fillText('BUTTON', x + w / 2, y + 86); g.fillText('TO CROSS', x + w / 2, y + 122);
    g.beginPath(); g.moveTo(x + 40, y + 180); g.lineTo(x + w - 60, y + 180); g.lineWidth = 12; g.strokeStyle = '#141414'; g.stroke();
    g.beginPath(); g.moveTo(x + w - 36, y + 180); g.lineTo(x + w - 70, y + 156); g.lineTo(x + w - 70, y + 204); g.closePath(); g.fill();
    uv.plaque = rect(x, y, w, h);
  }

  // ---- what people stick on poles: flyers, tape ghosts, stickers (all invented) ---------------
  {
    const P = [
      { bg: '#e8e4d6', fg: '#1b1b1b', head: 'LOST CAT', lines: ['GREY TABBY · "BISCUIT"', 'LAST SEEN ALDER ST', 'REWARD — CALL 555 0142'], box: '#8c8c86' },
      { bg: '#f1d23a', fg: '#141414', head: 'MOVING?', lines: ['2 GUYS + A VAN', 'ANY DAY · CASH', '555 0177'], box: null },
      { bg: '#d9e6ef', fg: '#17324d', head: 'GUITAR', lines: ['LESSONS · ALL AGES', 'FIRST ONE FREE', 'ASK AT BLUE HERON'], box: null },
      { bg: '#efe9e1', fg: '#7a1c16', head: 'ROOM', lines: ['FOR RENT · 4TH & CASK', 'NO PETS · QUIET', '555 0119'], box: null },
    ];
    P.forEach((p, i) => {
      const x = 1024 + i * 208, y = 1024, w = 200, h = 260;
      g.fillStyle = p.bg; g.fillRect(x, y, w, h);
      g.fillStyle = p.fg; g.textAlign = 'center'; g.font = `800 38px ${FONT}`; g.fillText(p.head, x + w / 2, y + 48);
      if (p.box) { g.fillStyle = p.box; g.fillRect(x + 40, y + 62, w - 80, 80); g.fillStyle = p.fg; }
      g.font = `600 13px ${FONT}`; p.lines.forEach((ln, k) => g.fillText(ln, x + w / 2, y + (p.box ? 166 : 90) + k * 22));
      // tear-off tabs along the bottom
      g.strokeStyle = 'rgba(0,0,0,0.5)'; g.lineWidth = 1; for (let k = 1; k < 8; k++) { g.beginPath(); g.moveTo(x + k * w / 8, y + h - 44); g.lineTo(x + k * w / 8, y + h); g.stroke(); }
      g.fillStyle = '#74797d'; g.fillRect(x + (2 + i) * w / 8, y + h - 44, w / 8, 44); g.fillRect(x + (5 - i) * w / 8, y + h - 40, w / 8, 40);
      // rain: wrinkles, run ink, grey film
      const gr = g.createLinearGradient(0, y, 0, y + h); gr.addColorStop(0, 'rgba(60,60,56,0.1)'); gr.addColorStop(1, 'rgba(50,46,40,0.38)');
      g.fillStyle = gr; g.fillRect(x, y, w, h - 44);
      for (let k = 0; k < 9; k++) { g.fillStyle = 'rgba(40,40,40,0.1)'; g.fillRect(x + ((k * 53 + i * 17) % w), y, 2 + (k % 3), h - 44); }
      uv['flyer' + i] = rect(x, y, w, h);
    });
    // tape / torn-off paper ghost
    const x = 1024, y = 1300; g.fillStyle = '#b9b5a8'; g.fillRect(x, y, 200, 120); g.fillStyle = '#8f8b80';
    for (let k = 0; k < 30; k++) g.fillRect(x + (k * 37) % 190, y + (k * 23) % 110, 14 + (k % 5) * 6, 5 + (k % 3) * 4);
    uv.ghost = rect(x, y, 200, 120);
  }

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 16; tex.generateMipmaps = true;
  return { tex, uv, canvas: c };
}
