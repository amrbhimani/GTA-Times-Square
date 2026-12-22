// Canvas atlases and the module's own materials: shop signs, blade signs, posters, neon,
// shop interiors (painted as emissive "baked light"), awning stripes, roller shutters, the wall advert.
// All wording is invented.
import * as THREE from 'three';

function canvas(w, h) { const c = document.createElement('canvas'); c.width = w; c.height = h; return c; }
// Shelf packer over the sub-rectangle (x0, y0, w, h) of an atlas of size W x H.
// When the region is full it starts again from the top (cells get reused) and sets .full.
function shelfPacker(W, H, x0 = 0, y0 = 0, rw = W, rh = H) {
  let x = 0, y = 0, rowH = 0;
  const alloc = (w, h) => {
    if (x + w > rw) { x = 0; y += rowH; rowH = 0; }
    if (y + h > rh) { x = 0; y = 0; rowH = 0; alloc.full = true; }
    const X = x0 + x, Y = y0 + y;
    const cell = { x: X, y: Y, w, h, uv: [(X + 1) / W, 1 - (Y + h - 1) / H, (X + w - 1) / W, 1 - (Y + 1) / H] };
    x += w; rowH = Math.max(rowH, h); return cell;
  };
  alloc.full = false;
  alloc.room = (w, h) => !alloc.full && !(y + (x + w > rw ? rowH : 0) + h > rh);
  return alloc;
}

const PALETTES = [
  ['#a8141c', '#fff1cf'], ['#0f3d2c', '#f0cf6a'], ['#efe6cf', '#1b1b1b'], ['#1a2b60', '#ffffff'], ['#e2ae12', '#141414'],
  ['#141414', '#ff5b38'], ['#f4f3ee', '#b81a1a'], ['#3b2a1f', '#efd8a6'], ['#0b6676', '#ffffff'], ['#63194a', '#ffd8ea'],
  ['#f0f0ea', '#14406e'], ['#222a2e', '#e8e2d0'], ['#d8552a', '#fff6e0'], ['#184f8a', '#ffe36a'],
];
const FONTS = [
  '900 %px Impact, "Arial Narrow", sans-serif', '700 %px "Helvetica Neue", Helvetica, Arial, sans-serif', '700 %px Georgia, serif',
  '600 %px Futura, "Trebuchet MS", sans-serif', '900 %px "Arial Black", Arial, sans-serif', '700 %px "Times New Roman", serif',
  '700 %px "Gill Sans", "Gill Sans MT", sans-serif', '700 %px Copperplate, "Copperplate Gothic Light", serif', '700 %px "American Typewriter", Rockwell, serif',
  '700 %px Rockwell, "Courier New", serif', '700 %px Didot, "Bodoni MT", serif', '600 %px Optima, Candara, sans-serif', 'italic 700 %px Georgia, serif',
];
const NEON_COLORS = ['#ff3b30', '#35e06a', '#ffd23a', '#38d6ff', '#ff4fd0', '#ff8a1e', '#b48cff'];

export function makeAtlases(G) {
  const r = G.rng.fork('bld_atlas');
  // ---------------------------------------------------------------- sign atlas
  // Shop fascias carry the lettering a player reads from the pavement, so they get most of the
  // atlas: 1600 x 200 px for a sign about 9 m long (180 px per metre; it was 640 x 80), and twice
  // that for the hero shop. Far (perimeter) shops keep small cells.
  const SW = 8192, SH = 3480, sc = canvas(SW, SH), sx = sc.getContext('2d');
  sx.fillStyle = '#000'; sx.fillRect(0, 0, SW, SH);
  const BIG_W = 1600, BIG_H = 200, HERO_W = 3200, HERO_H = 400;
  // regions: hero fascia cells, big fascia cells (near shops), small fascia cells (far shops), everything else
  const allocHero = shelfPacker(SW, SH, 0, 0, 6400, 400), allocT = shelfPacker(SW, SH, 6400, 0, 1792, 400);
  const allocBig = shelfPacker(SW, SH, 0, 400, 8000, 2600);
  const allocSmall = shelfPacker(SW, SH, 0, 3000, 2560, 480), allocS = shelfPacker(SW, SH, 2560, 3000, 5632, 480);
  const numberCache = new Map(); let blades = 0;

  function fitText(ctx, text, fontT, maxW, maxH) {
    let px = maxH; ctx.font = fontT.replace('%', px);
    const w = ctx.measureText(text).width; if (w > maxW) px = Math.floor(px * maxW / w);
    ctx.font = fontT.replace('%', px); return px;
  }
  function grime(ctx, c, amt = 0.25) {
    for (let i = 0; i < 26; i++) { const x = c.x + r() * c.w; ctx.fillStyle = `rgba(20,16,12,${(r() * amt * 0.5).toFixed(3)})`; ctx.fillRect(x, c.y, 1 + r() * 5, c.h * (0.4 + r() * 0.6)); }
    const g = ctx.createLinearGradient(0, c.y, 0, c.y + c.h); g.addColorStop(0, `rgba(0,0,0,${amt * 0.5})`); g.addColorStop(0.25, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${amt * 0.35})`);
    ctx.fillStyle = g; ctx.fillRect(c.x, c.y, c.w, c.h);
  }
  // type: 'lit' internally lit box, 'goose' painted board under lamps, 'neon' tubes on a dark board, 'channel' lit letters on a dark board
  const fasciaCache = new Map();
  function fascia(text, rr, opts = {}) {
    // (opts.cacheKey: a look drawn once and shared by every sign that asks for it)
    if (opts.cacheKey && fasciaCache.has(opts.cacheKey)) return fasciaCache.get(opts.cacheKey);
    if (opts.cacheKey) { const out = fasciaDraw(text, rr, opts); fasciaCache.set(opts.cacheKey, out); return out; }
    return fasciaDraw(text, rr, opts);
  }
  function fasciaDraw(text, rr, opts, page) {
    const hero = !opts.small && opts.hero && allocHero.room(HERO_W, HERO_H);
    const big = !hero && !opts.small && allocBig.room(BIG_W, BIG_H);
    const sx = page?.ctx ?? sc.getContext('2d');
    const c = page ? page.slot : hero ? allocHero(HERO_W, HERO_H) : big ? allocBig(BIG_W, BIG_H) : allocSmall(320, 40), type = opts.type || rr.pick(['lit', 'lit', 'goose', 'goose', 'neon', 'channel']);
    const pal = opts.pal || rr.pick(PALETTES), font = opts.font || rr.pick(FONTS);
    sx.save(); sx.beginPath(); sx.rect(c.x, c.y, c.w, c.h); sx.clip();
    // everything below is drawn in a 768 x 96 design space, whatever the cell's real size
    const k = c.w / 768;
    // canvas shadow blur is in device pixels and ignores the transform: scale it to the cell (22 was tuned on a 640 px cell)
    const blurK = c.w / 640;
    sx.translate(c.x, c.y); sx.scale(k, k); sx.translate(-c.x, -c.y); c.w = 768; c.h = 96;
    sx.textAlign = 'center'; sx.textBaseline = 'middle';
    const cx = c.x + c.w / 2, cy = c.y + c.h / 2 + 2;
    let glow = new THREE.Color(pal[0]).lerp(new THREE.Color(pal[1]), 0.35).getHex();
    if (type === 'neon' || type === 'channel') {
      sx.fillStyle = type === 'neon' ? '#07080a' : pal[0]; sx.fillRect(c.x, c.y, c.w, c.h);
      if (type === 'channel') { sx.fillStyle = 'rgba(0,0,0,0.72)'; sx.fillRect(c.x, c.y, c.w, c.h); }
      const col = type === 'neon' ? rr.pick(NEON_COLORS) : '#fff4dc';
      glow = new THREE.Color(col).getHex();
      fitText(sx, text, font, c.w * 0.86, c.h * 0.6);
      sx.shadowColor = col; sx.shadowBlur = 22 * blurK; sx.fillStyle = col;
      if (type === 'neon') { sx.lineWidth = 5; sx.strokeStyle = col; sx.strokeText(text, cx, cy); sx.strokeText(text, cx, cy); sx.shadowBlur = 0; sx.lineWidth = 1.6; sx.strokeStyle = '#ffffff'; sx.strokeText(text, cx, cy); }
      else { sx.fillText(text, cx, cy); sx.shadowBlur = 8 * blurK; sx.fillText(text, cx, cy); }
      sx.shadowBlur = 0;
    } else {
      sx.fillStyle = pal[0]; sx.fillRect(c.x, c.y, c.w, c.h);
      if (rr.chance(0.5)) { sx.strokeStyle = pal[1]; sx.lineWidth = 3; sx.strokeRect(c.x + 8, c.y + 8, c.w - 16, c.h - 16); }
      const sub = opts.sub;
      fitText(sx, text, font, c.w * (sub ? 0.8 : 0.84), c.h * (sub ? 0.46 : 0.58));
      sx.fillStyle = pal[1]; sx.fillText(text, cx, sub ? cy - 14 : cy);
      if (sub) { fitText(sx, sub, '600 %px "Helvetica Neue", Arial, sans-serif', c.w * 0.8, 20); sx.fillText(sub, cx, cy + 27); }
      grime(sx, c, type === 'goose' ? 0.5 : 0.22);
      if (type === 'goose') {
        // painted board: mostly dark, with pools of light under each gooseneck lamp
        const k = opts.lamps || 4; sx.globalCompositeOperation = 'multiply';
        sx.fillStyle = '#5c544b'; sx.fillRect(c.x, c.y, c.w, c.h);
        sx.globalCompositeOperation = 'lighter';
        for (let i = 0; i < k; i++) {
          const px = c.x + (i + 0.5) * c.w / k; const g = sx.createRadialGradient(px, c.y - 10, 4, px, c.y + 20, c.w / k * 0.62);
          g.addColorStop(0, 'rgba(255,214,150,0.55)'); g.addColorStop(0.5, 'rgba(255,205,140,0.2)'); g.addColorStop(1, 'rgba(255,200,130,0)'); sx.fillStyle = g; sx.fillRect(c.x, c.y, c.w, c.h);
        }
        sx.globalCompositeOperation = 'source-over';
      }
    }
    sx.restore();
    return { uv: c.uv, type, pal, glow, material: page?.key };
  }
  function blade(text, rr, pal, page) {
    if (!page && ++blades > 12) return null;
    const sx = page?.ctx ?? sc.getContext('2d'), c = page ? page.slot : allocS(160, 224);
    pal = pal || rr.pick(PALETTES);
    sx.save(); sx.beginPath(); sx.rect(c.x, c.y, c.w, c.h); sx.clip();
    sx.fillStyle = pal[0]; sx.fillRect(c.x, c.y, c.w, c.h); sx.strokeStyle = pal[1]; sx.lineWidth = 4; sx.strokeRect(c.x + 7, c.y + 7, c.w - 14, c.h - 14);
    const words = text.split(' ').slice(0, 3); sx.fillStyle = pal[1]; sx.textAlign = 'center'; sx.textBaseline = 'middle';
    const font = rr.pick(FONTS); const lh = (c.h - 40) / words.length;
    words.forEach((w, i) => { fitText(sx, w, font, c.w - 30, Math.min(52, lh * 0.8)); sx.fillText(w, c.x + c.w / 2, c.y + 20 + lh * (i + 0.5)); });
    grime(sx, c, 0.3); sx.restore();
    return { uv: c.uv, material: page?.key };
  }
  function number(n) {
    n = 100 + ((n * 37) % 30) * 29 + (n % 7);
    if (numberCache.has(n)) return numberCache.get(n);
    if (numberCache.size >= 30) return numberCache.values().next().value;
    const c = allocT(96, 48); numberCache.set(n, { uv: c.uv });
    sx.fillStyle = '#16130f'; sx.fillRect(c.x, c.y, c.w, c.h); sx.fillStyle = '#d9c79a'; sx.textAlign = 'center'; sx.textBaseline = 'middle';
    sx.font = '700 34px Georgia, serif'; sx.fillText(String(n), c.x + c.w / 2, c.y + c.h / 2 + 2);
    return { uv: c.uv };
  }
  const POSTER_TEXT = [['COLD', 'DRINKS', '2 FOR 3'], ['FRESH', 'COFFEE', '1.50'], ['HOT', 'SANDWICH', '4.99'], ['ICE', 'BAGS', 'HERE'], ['PHONE', 'CARDS', 'SOLD'], ['LOTTO', 'JACKPOT', '48 MIL'],
    ['SNACKS', 'CHIPS', '2 / 5'], ['MILK', 'EGGS', 'BREAD'], ['SALE', '50%', 'OFF'], ['NEW', 'ARRIVALS', ''], ['OPEN', 'LATE', ''], ['CASH', 'ONLY', ''], ['HELP', 'WANTED', ''], ['LIVE', 'MUSIC', 'FRI'], ['FOR', 'LEASE', '555-0142'], ['NO', 'LOITERING', '']];
  const POSTER_PAL = [['#ffe14a', '#c4161c'], ['#ffffff', '#12448f'], ['#ff5a2a', '#ffffff'], ['#e9f4ff', '#0d2b52'], ['#1fa35a', '#ffffff'], ['#f5efe0', '#1a1a1a'], ['#d81e3a', '#ffe9a8'], ['#111', '#ffe14a']];
  const posters = POSTER_TEXT.map((lines) => {
    const c = allocS(128, 160), pal = r.pick(POSTER_PAL);
    sx.fillStyle = pal[0]; sx.fillRect(c.x, c.y, c.w, c.h); sx.fillStyle = pal[1]; sx.textAlign = 'center'; sx.textBaseline = 'middle';
    lines.forEach((t, i) => { if (!t) return; fitText(sx, t, i === 2 ? '900 %px Impact, sans-serif' : '800 %px "Helvetica Neue", Arial, sans-serif', c.w - 16, i === 2 ? 48 : 34); sx.fillText(t, c.x + c.w / 2, c.y + 30 + i * 48); });
    sx.fillStyle = 'rgba(0,0,0,0.12)'; sx.fillRect(c.x, c.y, c.w, 3); sx.fillRect(c.x, c.y + c.h - 3, c.w, 3);
    return { uv: c.uv };
  });
  // plain lit colours (lamp lenses, light boxes)
  const swatch = (css) => { const c = allocT(16, 16); sx.fillStyle = css; sx.fillRect(c.x, c.y, c.w, c.h); const u = (c.uv[0] + c.uv[2]) / 2, v = (c.uv[1] + c.uv[3]) / 2; return { uv: [u, v, u, v] }; };
  const swatches = { white: swatch('#fff6e6'), cool: swatch('#e6f2ff'), red: swatch('#ff2a1e'), amber: swatch('#ffb040'), dark: swatch('#050505') };
  const signTex = new THREE.CanvasTexture(sc); signTex.colorSpace = THREE.SRGBColorSpace; signTex.anisotropy = 16;
  const signMat = new THREE.MeshStandardMaterial({ map: signTex, emissiveMap: signTex, emissive: 0xffffff, emissiveIntensity: 1.25, roughness: 0.55, metalness: 0, vertexColors: true });
  signMat.name = 'bld_sign';
  // Vertex colour is a per-quad emission gain (internally lit boxes and neon are many times brighter
  // than a painted board or a door number); it does not tint the painted surface.
  signMat.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <color_fragment>', '').replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\n totalEmissiveRadiance *= vColor.rgb;');
  };
  signMat.customProgramCacheKey = () => 'bld_sign_v2';

  // ---------------------------------------------------------------- neon atlas (additive)
  // (drawn at twice the layout size: neon tubes are thin lines read at arm's length; shadow blur is in device pixels, so it is doubled too)
  const nc = canvas(2048, 1024), nx = nc.getContext('2d'); nx.scale(2, 2); nx.fillStyle = '#000'; nx.fillRect(0, 0, 1024, 512);
  const allocN = shelfPacker(1024, 512), neon = {};
  for (const [word, col, col2] of [['OPEN', '#ff3327', '#3aa8ff'], ['ATM', '#35e06a', '#35e06a'], ['LOTTO', '#ffd23a', '#ff4fd0'], ['24 HRS', '#38d6ff', '#38d6ff'], ['COLD BEER', '#ff8a1e', '#38d6ff'],
    ['DELI', '#ff4fd0', '#ffd23a'], ['PIZZA', '#ff3327', '#35e06a'], ['BAR', '#ff3327', '#ff3327'], ['TATTOO', '#b48cff', '#ff3327'], ['NOODLES', '#ffd23a', '#ff3327'], ['COFFEE', '#ff8a1e', '#ff8a1e'], ['VACANCY', '#ff3327', '#38d6ff']]) {
    const c = allocN(256, 128);
    nx.save(); nx.beginPath(); nx.rect(c.x, c.y, c.w, c.h); nx.clip(); nx.textAlign = 'center'; nx.textBaseline = 'middle';
    nx.shadowColor = col2; nx.shadowBlur = 28; nx.strokeStyle = col2; nx.lineWidth = 4; nx.strokeRect(c.x + 16, c.y + 18, c.w - 32, c.h - 36);
    fitText(nx, word, '700 %px "Helvetica Neue", Arial, sans-serif', c.w - 70, 58);
    nx.shadowColor = col; nx.shadowBlur = 32; nx.lineWidth = 5; nx.strokeStyle = col; nx.strokeText(word, c.x + c.w / 2, c.y + c.h / 2 + 2); nx.strokeText(word, c.x + c.w / 2, c.y + c.h / 2 + 2);
    nx.shadowBlur = 0; nx.lineWidth = 1.5; nx.strokeStyle = '#fff'; nx.strokeText(word, c.x + c.w / 2, c.y + c.h / 2 + 2);
    nx.restore(); neon[word] = { uv: c.uv };
  }
  const neonTex = new THREE.CanvasTexture(nc); neonTex.colorSpace = THREE.SRGBColorSpace; neonTex.anisotropy = 8;
  const neonMat = new THREE.MeshBasicMaterial({ map: neonTex, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, color: new THREE.Color(6.0, 6.0, 6.0), fog: false });
  neonMat.name = 'bld_neon'; G.tod?.bindColor(neonMat, 'neon');

  // ---------------------------------------------------------------- interior atlas (emissive)
  // Laid out on a 2048 grid, painted at twice that: the shelves and counters behind shop glass sit
  // at eye level a few metres from the pavement (everything here is drawn with vector calls, so it just scales).
  const IW = 2048, IH = 2048, ic = canvas(IW * 2, IH * 2), ix = ic.getContext('2d'); ix.scale(2, 2); ix.fillStyle = '#000'; ix.fillRect(0, 0, IW, IH);
  const allocI = shelfPacker(IW, IH);
  const hsl = (h, s, l) => `hsl(${h | 0},${s | 0}%,${l | 0}%)`;
  function vshade(c, top = 0.0, bot = 0.45) { const g = ix.createLinearGradient(0, c.y, 0, c.y + c.h); g.addColorStop(0, `rgba(0,0,0,${top})`); g.addColorStop(1, `rgba(0,0,0,${bot})`); ix.fillStyle = g; ix.fillRect(c.x, c.y, c.w, c.h); }
  function shelves(c, wallCss, rows, dense, hueLo = 0, hueHi = 360, sat = 46) {
    // Real shelving: a dark back panel in the shadow of the shelf above, bottles with necks and caps, boxes, cans and
    // jars (some stacked two high), each with a lit edge, a shaded edge and a paper label; thin shelf lips; uprights.
    ix.save(); ix.beginPath(); ix.rect(c.x, c.y, c.w, c.h); ix.clip();
    ix.fillStyle = wallCss; ix.fillRect(c.x, c.y, c.w, c.h);
    const top = c.y + c.h * 0.14, rh = (c.h * 0.86) / rows;
    ix.fillStyle = 'rgba(0,0,0,0.3)'; ix.fillRect(c.x, c.y, c.w, top - c.y);
    for (let k = 0; k < rows; k++) {
      const y = top + k * rh, base = y + rh - 4; let x = c.x + 3;
      const g = ix.createLinearGradient(0, y, 0, y + rh); g.addColorStop(0, 'rgba(0,0,0,0.82)'); g.addColorStop(0.5, 'rgba(0,0,0,0.56)'); g.addColorStop(1, 'rgba(0,0,0,0.4)'); ix.fillStyle = g; ix.fillRect(c.x, y, c.w, rh);
      while (x < c.x + c.w - 6) {
        const kind = dense ? 4 : (r() * 4 | 0);   // 0 bottle, 1 box, 2 can or jar, 3 bag, 4 spine
        const w = dense ? 2.5 + r() * 4 : kind === 1 ? 8 + r() * 9 : kind === 3 ? 9 + r() * 6 : 5 + r() * 4;
        const h = rh * (dense ? 0.5 + r() * 0.34 : kind === 0 ? 0.55 + r() * 0.25 : kind === 2 ? 0.24 + r() * 0.18 : 0.38 + r() * 0.36);
        const n = dense ? 1 + (r() * 6 | 0) : 2 + (r() * 7 | 0);
        const hue = hueLo + r() * (hueHi - hueLo), s2 = sat * (0.3 + r() * 0.9), l = 20 + r() * 38, lab = r.chance(0.7), gap = r.chance(0.1), lh = hue + 150 + r() * 80;
        const stack = kind === 2 && r.chance(0.5) ? 2 : 1, bh = kind === 0 ? h * 0.72 : h;
        for (let i = 0; i < n && x < c.x + c.w - 6; i++) {
          if (!gap) for (let s = 0; s < stack; s++) {
            const yb = base - s * (h + 1);
            ix.fillStyle = hsl(hue, s2, l + (r() - 0.5) * 5); ix.fillRect(x, yb - bh, w - 1, bh);
            if (kind === 0) { ix.fillRect(x + w * 0.3, yb - h, w * 0.36, h * 0.3); ix.fillStyle = hsl(lh, 30, 68); ix.fillRect(x + w * 0.26, yb - h - 1.5, w * 0.44, 2.5); }
            ix.fillStyle = 'rgba(255,255,255,0.2)'; ix.fillRect(x, yb - bh, Math.max(1, w * 0.22), bh);
            ix.fillStyle = 'rgba(0,0,0,0.34)'; ix.fillRect(x + w - 2.4, yb - bh, 1.4, bh);
            if (lab && !dense) { ix.fillStyle = hsl(lh, 32, 74); ix.fillRect(x + 0.8, yb - bh * 0.62, w - 2.8, bh * (kind === 2 ? 0.4 : 0.26)); ix.fillStyle = hsl(hue + 180, 50, 28); ix.fillRect(x + 1.6, yb - bh * 0.55, (w - 4.4) * 0.7, 1.2); }
            if (kind === 2) { ix.fillStyle = 'rgba(20,20,20,0.55)'; ix.fillRect(x, yb - h, w - 1, 1.5); }
          }
          x += w;
        }
        x += dense ? (r.chance(0.1) ? 4 : 0) : 1.5 + r() * 2.5;
      }
      ix.fillStyle = '#a7a498'; ix.fillRect(c.x, base, c.w, 3.5);
      for (let q = c.x + 4; q < c.x + c.w; q += 12 + r() * 16) { ix.fillStyle = r.chance(0.25) ? '#c8382a' : '#e9e5c0'; ix.fillRect(q, base + 0.5, 4, 2.5); }
      ix.fillStyle = 'rgba(0,0,0,0.6)'; ix.fillRect(c.x, y + rh - 0.5, c.w, 2.5);
    }
    ix.fillStyle = 'rgba(16,16,16,0.8)'; { const nb = Math.max(1, Math.round(c.w / 128)); for (let q = 0; q <= nb; q++) ix.fillRect(c.x + q * c.w / nb - 1.5, top - 4, 3, c.h); }
    ix.restore();
  }
  const backs = {};
  const BW = 680, BH = 300;
  { const c = allocI(BW, BH); shelves(c, '#cfc9b8', 5, false); vshade(c, 0, 0.3); backs.market = c; }
  { // fridges: glass doors glowing cool, rows of bottles grouped by product
    const c = allocI(BW, BH); ix.fillStyle = '#171b1f'; ix.fillRect(c.x, c.y, c.w, c.h); const n = 8, dw = c.w / n;
    const prod = [[32, 70, 34], [118, 45, 30], [18, 55, 16], [0, 0, 88], [2, 72, 42], [212, 60, 40], [28, 85, 52], [50, 75, 55], [190, 40, 70]];
    for (let i = 0; i < n; i++) {
      const x = c.x + i * dw + 5, y = c.y + 40, w = dw - 10, h = c.h - 66; const g = ix.createLinearGradient(0, y, 0, y + h); g.addColorStop(0, '#eef9ff'); g.addColorStop(1, '#bcd6e4'); ix.fillStyle = g; ix.fillRect(x, y, w, h);
      for (let k = 0; k < 5; k++) {
        const yy = y + k * (h / 5), sh = h / 5, pr = prod[(r() * prod.length) | 0], bwid = 6 + r() * 3, bh = sh * (0.62 + r() * 0.2);
        for (let q = x + 3; q < x + w - bwid; q += bwid + 1) {
          ix.fillStyle = hsl(pr[0], pr[1], pr[2] + (r() - 0.5) * 5); ix.fillRect(q, yy + sh - bh - 4, bwid, bh); ix.fillRect(q + bwid * 0.3, yy + sh - bh - 9, bwid * 0.4, 6);
          ix.fillStyle = 'rgba(255,255,255,0.55)'; ix.fillRect(q, yy + sh - bh * 0.6 - 4, bwid, bh * 0.25);
        }
        ix.fillStyle = '#9fb3be'; ix.fillRect(x, yy + sh - 4, w, 3);
      }
      ix.fillStyle = '#0d1114'; ix.fillRect(x + w - 6, y + h * 0.36, 3, h * 0.28);
      ix.strokeStyle = '#30383e'; ix.lineWidth = 2; ix.strokeRect(x, y, w, h);
    }
    ix.fillStyle = '#e3f3ff'; ix.fillRect(c.x, c.y + 10, c.w, 18); ix.fillStyle = '#2a6fb0'; for (let i = 0; i < 6; i++) ix.fillRect(c.x + 20 + i * 112, c.y + 13, 70, 12);
    ix.fillStyle = '#0c0e10'; ix.fillRect(c.x, c.y + c.h - 24, c.w, 24); backs.fridge = c;
  }
  { // laundromat: washers below, dryers above
    const c = allocI(BW, BH); ix.fillStyle = '#d7e0e0'; ix.fillRect(c.x, c.y, c.w, c.h); const n = 10, dw = c.w / n;
    for (let row = 0; row < 2; row++) for (let i = 0; i < n; i++) {
      const x = c.x + i * dw + 3, y = c.y + 40 + row * 128, w = dw - 6, h = 120; ix.fillStyle = row ? '#f4f4f0' : '#c9ced0'; ix.fillRect(x, y, w, h);
      ix.fillStyle = '#1a2026'; ix.beginPath(); ix.arc(x + w / 2, y + h * 0.58, w * 0.33, 0, 7); ix.fill(); ix.fillStyle = '#5d7a88'; ix.beginPath(); ix.arc(x + w / 2, y + h * 0.58, w * 0.24, 0, 7); ix.fill();
      ix.fillStyle = '#39424a'; ix.fillRect(x + 4, y + 5, w - 8, 12);
    }
    vshade(c, 0, 0.25); backs.laundry = c;
  }
  { // bar / diner: back bar with bottles, lit menu boards above
    const c = allocI(BW, BH); ix.fillStyle = '#3a2418'; ix.fillRect(c.x, c.y, c.w, c.h);
    for (let i = 0; i < 4; i++) { ix.fillStyle = '#fff3d0'; ix.fillRect(c.x + 18 + i * 166, c.y + 16, 150, 70); ix.fillStyle = '#5a2d16'; for (let k = 0; k < 6; k++) ix.fillRect(c.x + 28 + i * 166, c.y + 26 + k * 10, 60 + r() * 70, 3); }
    for (let k = 0; k < 3; k++) { const y = c.y + 110 + k * 46; ix.fillStyle = '#c9a56a'; ix.fillRect(c.x, y + 40, c.w, 5); for (let x = c.x + 6; x < c.x + c.w - 8; x += 9 + r() * 6) { ix.fillStyle = hsl(20 + r() * 120, 60, 30 + r() * 40); ix.fillRect(x, y + 40 - 22 - r() * 14, 6, 22 + r() * 14); } }
    ix.fillStyle = '#6b3a22'; ix.fillRect(c.x, c.y + c.h - 44, c.w, 44); vshade(c, 0, 0.3); backs.bar = c;
  }
  { const c = allocI(BW, BH); shelves(c, '#4a3526', 6, true, 0, 60, 45); vshade(c, 0, 0.3); backs.books = c; }
  { // clothes rails
    const c = allocI(BW, BH); ix.fillStyle = '#e4dccb'; ix.fillRect(c.x, c.y, c.w, c.h);
    for (let row = 0; row < 2; row++) { const y = c.y + 30 + row * 130; ix.fillStyle = '#888'; ix.fillRect(c.x + 10, y, c.w - 20, 3); for (let x = c.x + 14; x < c.x + c.w - 20; x += 9 + r() * 5) { ix.fillStyle = hsl(r() * 360, 35 + r() * 30, 25 + r() * 45); ix.fillRect(x, y + 3, 8 + r() * 4, 70 + r() * 40); } }
    vshade(c, 0, 0.28); backs.clothes = c;
  }
  { // lobby: stone panels, two lift doors, a directory board, sconces
    const c = allocI(BW, BH); ix.fillStyle = '#b9a98c'; ix.fillRect(c.x, c.y, c.w, c.h);
    for (let i = 0; i < 9; i++) { ix.fillStyle = `rgba(60,40,20,${0.05 + r() * 0.1})`; ix.fillRect(c.x + i * (c.w / 9), c.y, 2, c.h); }
    for (let i = 0; i < 2; i++) { const x = c.x + 210 + i * 150; ix.fillStyle = '#3d3a36'; ix.fillRect(x - 6, c.y + 70, 112, 230); ix.fillStyle = '#9a9891'; ix.fillRect(x, c.y + 78, 48, 222); ix.fillRect(x + 52, c.y + 78, 48, 222); ix.fillStyle = '#ffd68a'; ix.fillRect(x + 40, c.y + 52, 20, 8); }
    ix.fillStyle = '#17140f'; ix.fillRect(c.x + 520, c.y + 90, 90, 120); ix.fillStyle = '#cdbb8c'; for (let k = 0; k < 9; k++) ix.fillRect(c.x + 528, c.y + 100 + k * 11, 40 + r() * 34, 3);
    for (const sxp of [60, 150, 640]) { const g = ix.createRadialGradient(c.x + sxp, c.y + 90, 2, c.x + sxp, c.y + 90, 70); g.addColorStop(0, 'rgba(255,225,170,0.9)'); g.addColorStop(1, 'rgba(255,225,170,0)'); ix.fillStyle = g; ix.fillRect(c.x + sxp - 70, c.y + 20, 140, 140); }
    vshade(c, 0, 0.3); backs.lobby = c;
  }
  { // generic: painted wall with a dado, framed prints / mirrors, a doorway and a clock
    const c = allocI(BW, BH); const g = ix.createLinearGradient(0, c.y, 0, c.y + c.h); g.addColorStop(0, '#bcb5a4'); g.addColorStop(1, '#8f897b'); ix.fillStyle = g; ix.fillRect(c.x, c.y, c.w, c.h);
    ix.fillStyle = '#6a6256'; ix.fillRect(c.x, c.y + c.h * 0.7, c.w, c.h * 0.3); ix.fillStyle = '#463f36'; ix.fillRect(c.x, c.y + c.h * 0.7, c.w, 4);
    for (let i = 0; i < 4; i++) {
      const x = c.x + 26 + i * 132 + r() * 10, y = c.y + 56 + r() * 12, w = 84 + r() * 16, h = 104 + r() * 14, hue = r() * 360;
      ix.fillStyle = '#231f1b'; ix.fillRect(x - 4, y - 4, w + 8, h + 8);
      const q = ix.createLinearGradient(x, y, x + w, y + h); q.addColorStop(0, hsl(hue, 16, 52)); q.addColorStop(1, hsl(hue + 30, 14, 26)); ix.fillStyle = q; ix.fillRect(x, y, w, h);
      ix.fillStyle = 'rgba(255,255,255,0.12)'; ix.beginPath(); ix.moveTo(x, y); ix.lineTo(x + w * 0.5, y); ix.lineTo(x, y + h * 0.7); ix.fill();
      ix.fillStyle = 'rgba(20,16,12,0.5)'; for (let k = 0; k < 4; k++) ix.fillRect(x + 8 + r() * (w - 40), y + 14 + k * 20 + r() * 6, 14 + r() * 30, 5 + r() * 9);
    }
    ix.fillStyle = '#1d1a17'; ix.fillRect(c.x + 566, c.y + 96, 74, 204); ix.fillStyle = '#3a342c'; ix.fillRect(c.x + 572, c.y + 102, 62, 198);
    ix.fillStyle = '#ece8dc'; ix.beginPath(); ix.arc(c.x + 600, c.y + 52, 20, 0, 7); ix.fill(); ix.strokeStyle = '#222'; ix.lineWidth = 3; ix.stroke();
    ix.fillStyle = '#4a4238'; ix.fillRect(c.x + 20, c.y + 196, 500, 6); for (let x = c.x + 26; x < c.x + 510; x += 10 + r() * 16) { ix.fillStyle = hsl(r() * 360, 22, 28 + r() * 30); ix.fillRect(x, c.y + 196 - 10 - r() * 18, 6 + r() * 8, 10 + r() * 18); }
    vshade(c, 0, 0.3); backs.generic = c;
  }
  { const c = allocI(BW, BH); shelves(c, '#eef2f2', 6, false, 150, 260, 40); ix.fillStyle = '#18a558'; ix.fillRect(c.x, c.y + 6, c.w, 26); vshade(c, 0, 0.22); backs.pharmacy = c; }
  { // pawn shop: pegboard hung with guitars and tools, a shelf of amps, televisions and speakers, lit glass cases below
    const c = allocI(BW, BH); ix.save(); ix.beginPath(); ix.rect(c.x, c.y, c.w, c.h); ix.clip();
    ix.fillStyle = '#6a563e'; ix.fillRect(c.x, c.y, c.w, c.h);
    ix.fillStyle = 'rgba(30,20,10,0.4)'; for (let x = 4; x < c.w; x += 8) for (let y = 4; y < 150; y += 8) ix.fillRect(c.x + x, c.y + y, 1.5, 1.5);
    ix.fillStyle = 'rgba(0,0,0,0.3)'; for (let i = 1; i < 5; i++) ix.fillRect(c.x + i * 136, c.y, 2, 150);
    const GC = [['#b5521a', '#3a1606'], ['#a01818', '#3c0606'], ['#1c1c20', '#000000'], ['#d8cfb4', '#8a8066'], ['#c08a3c', '#5a3610'], ['#1f4f86', '#0a1c36'], ['#2c6a3c', '#0c2814']];
    let gx0 = c.x + 28;
    while (gx0 < c.x + c.w - 150) {
      const col = GC[(r() * GC.length) | 0], ac = r.chance(0.4), y0 = c.y + 10 + r() * 8, bw = ac ? 20 : 16;
      ix.fillStyle = '#2a1a10'; ix.fillRect(gx0 - 2.5, y0 + 8, 5, 62); ix.fillStyle = col[1]; ix.fillRect(gx0 - 4.5, y0, 9, 12);
      const g = ix.createRadialGradient(gx0, y0 + 96, 3, gx0, y0 + 92, bw + 8); g.addColorStop(0, col[0]); g.addColorStop(1, col[1]); ix.fillStyle = g;
      ix.beginPath(); ix.ellipse(gx0, y0 + 80, bw * 0.72, 14, 0, 0, 7); ix.fill(); ix.beginPath(); ix.ellipse(gx0, y0 + 101, bw, 18, 0, 0, 7); ix.fill();
      if (ac) { ix.fillStyle = '#120a06'; ix.beginPath(); ix.arc(gx0, y0 + 86, 5.5, 0, 7); ix.fill(); } else { ix.fillStyle = '#d8d8d8'; ix.fillRect(gx0 - 7, y0 + 88, 14, 3); ix.fillRect(gx0 - 7, y0 + 99, 14, 3); }
      ix.fillStyle = '#1a1a1a'; ix.fillRect(gx0 - 6, y0 + 109, 12, 3);
      ix.fillStyle = 'rgba(255,255,255,0.2)'; ix.beginPath(); ix.ellipse(gx0 - bw * 0.4, y0 + 96, 3, 10, 0.3, 0, 7); ix.fill();
      gx0 += 44 + r() * 18;
    }
    for (let i = 0; i < 14; i++) { const x = c.x + c.w - 128 + (i % 5) * 24 + r() * 6, y = c.y + 14 + ((i / 5) | 0) * 46 + r() * 6; ix.fillStyle = r.pick(['#c9c9c9', '#d8a21c', '#b8281c', '#2a6fb0', '#888888']); ix.fillRect(x, y, 5 + r() * 12, 22 + r() * 14); ix.fillStyle = '#1b1b1b'; ix.fillRect(x - 1, y + 20 + r() * 8, 9, 11); }
    ix.fillStyle = '#1e1610'; ix.fillRect(c.x, c.y + 150, c.w, 78);
    let ex = c.x + 6;
    while (ex < c.x + c.w - 30) {
      const w = 30 + r() * 40, h = 34 + r() * 36, t = (r() * 3) | 0, y = c.y + 226 - h;
      ix.fillStyle = hsl(30, 6, 9 + r() * 12); ix.fillRect(ex, y, w, h);
      if (t === 0) { ix.fillStyle = hsl(205 + r() * 30, 30, 20 + r() * 24); ix.fillRect(ex + 3, y + 3, w - 6, h - 10); ix.fillStyle = 'rgba(255,255,255,0.14)'; ix.beginPath(); ix.moveTo(ex + 3, y + 3); ix.lineTo(ex + w * 0.5, y + 3); ix.lineTo(ex + 3, y + h * 0.6); ix.fill(); }
      else if (t === 1) { ix.fillStyle = '#3a3a3a'; ix.beginPath(); ix.arc(ex + w / 2, y + h * 0.6, Math.min(w, h) * 0.3, 0, 7); ix.fill(); ix.fillStyle = '#111111'; ix.beginPath(); ix.arc(ex + w / 2, y + h * 0.6, Math.min(w, h) * 0.14, 0, 7); ix.fill(); ix.fillStyle = '#c9a23a'; ix.fillRect(ex + 2, y + 2, w - 4, 4); }
      else { ix.fillStyle = '#5c564c'; ix.fillRect(ex + 3, y + 8, w - 6, h - 12); ix.fillStyle = '#d0d0d0'; for (let q = 0; q < 4; q++) ix.fillRect(ex + 5 + q * 6, y + 3, 3, 3); }
      ex += w + 3 + r() * 8;
    }
    ix.fillStyle = '#8a7a5c'; ix.fillRect(c.x, c.y + 226, c.w, 5);
    ix.fillStyle = '#16120e'; ix.fillRect(c.x, c.y + 231, c.w, 69);
    for (let i = 0; i < 5; i++) {
      const x = c.x + 6 + i * 135, g = ix.createLinearGradient(0, c.y + 236, 0, c.y + 266); g.addColorStop(0, '#fff2d2'); g.addColorStop(1, '#6f6248'); ix.fillStyle = g; ix.fillRect(x, c.y + 236, 124, 30);
      for (let q = 0; q < 22; q++) { ix.fillStyle = r.pick(['#ffe9a0', '#ffffff', '#1a1a1a', '#c9a23a', '#3a2a1a']); ix.fillRect(x + 4 + (q % 11) * 10.6 + r() * 2, c.y + 240 + ((q / 11) | 0) * 12, 5, 6); }
    }
    vshade(c, 0, 0.25); ix.restore(); backs.pawn = c;
  }
  // hanging signs: two for a pawn shop, two aisle markers
  const hang = [['#12301f', '#f1e6c4', 'CASH LOANS'], ['#8f1a14', '#ffe9a8', 'WE BUY GOLD'], ['#1d4f8f', '#ffffff', '1  SNACKS · CHIPS'], ['#1d4f8f', '#ffffff', '2  DRINKS · DAIRY']].map(([bg, fg, t]) => {
    const c = allocI(224, 64); ix.fillStyle = bg; ix.fillRect(c.x, c.y, c.w, c.h); ix.strokeStyle = fg; ix.lineWidth = 2; ix.strokeRect(c.x + 4, c.y + 4, c.w - 8, c.h - 8);
    ix.fillStyle = fg; ix.textAlign = 'center'; ix.textBaseline = 'middle'; ix.font = '800 26px "Helvetica Neue", Arial, sans-serif'; ix.fillText(t, c.x + c.w / 2, c.y + c.h / 2 + 1, c.w - 20); return c;
  });
  // product strips for gondola sides
  const strips = [0, 1].map(() => { const c = allocI(512, 150); shelves(c, '#bdb7a8', 4, false); vshade(c, 0, 0.4); return c; });
  // floors (each cell is 4 m x 4 m)
  const floors = {};
  { const c = allocI(256, 256); for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) { const l = (i + j) % 2 ? 62 : 34; ix.fillStyle = hsl(40, 8, l + r() * 5); ix.fillRect(c.x + i * 32, c.y + j * 32, 32, 32); } floors.checker = c; }
  { const c = allocI(256, 256); for (let j = 0; j < 16; j++) { let x = 0; while (x < 256) { const w = 40 + r() * 60; ix.fillStyle = hsl(26 + r() * 8, 38, 26 + r() * 12); ix.fillRect(c.x + x, c.y + j * 16, Math.min(w, 256 - x) - 1, 15); x += w; } } floors.wood = c; }
  { const c = allocI(256, 256); ix.fillStyle = '#8f8a80'; ix.fillRect(c.x, c.y, 256, 256); for (let i = 0; i < 900; i++) { ix.fillStyle = hsl(30 + r() * 20, 10, 30 + r() * 50); ix.fillRect(c.x + r() * 254, c.y + r() * 254, 2, 2); } ix.fillStyle = 'rgba(0,0,0,0.25)'; for (let i = 0; i < 4; i++) { ix.fillRect(c.x + i * 64, c.y, 1, 256); ix.fillRect(c.x, c.y + i * 64, 256, 1); } floors.terrazzo = c; }
  { const c = allocI(256, 256); ix.fillStyle = '#d2cdbf'; ix.fillRect(c.x, c.y, 256, 256); ix.fillStyle = 'rgba(0,0,0,0.22)'; for (let i = 0; i < 8; i++) { ix.fillRect(c.x + i * 32, c.y, 1, 256); ix.fillRect(c.x, c.y + i * 32, 256, 1); } for (let i = 0; i < 60; i++) { ix.fillStyle = `rgba(40,30,20,${r() * 0.12})`; ix.fillRect(c.x + r() * 230, c.y + r() * 230, 6 + r() * 30, 4 + r() * 20); } floors.tile = c; }
  // ceilings: acoustic tile with lit panels / bare with tubes
  const ceils = {};
  { const c = allocI(256, 256); ix.fillStyle = '#8d8a82'; ix.fillRect(c.x, c.y, 256, 256); ix.fillStyle = 'rgba(0,0,0,0.3)'; for (let i = 0; i < 8; i++) { ix.fillRect(c.x + i * 32, c.y, 1, 256); ix.fillRect(c.x, c.y + i * 32, 256, 1); } ix.fillStyle = '#ffffff'; for (let i = 0; i < 2; i++) for (let j = 0; j < 2; j++) ix.fillRect(c.x + 34 + i * 128, c.y + 34 + j * 128, 60, 28); ceils.panel = c; }
  { const c = allocI(256, 256); ix.fillStyle = '#5f5a52'; ix.fillRect(c.x, c.y, 256, 256); ix.fillStyle = '#ffffff'; for (let j = 0; j < 2; j++) ix.fillRect(c.x + 30, c.y + 56 + j * 128, 196, 9); ceils.tube = c; }
  { const c = allocI(256, 256); ix.fillStyle = '#4a3a2c'; ix.fillRect(c.x, c.y, 256, 256); for (let i = 0; i < 4; i++) for (let j = 0; j < 4; j++) { const g = ix.createRadialGradient(c.x + 32 + i * 64, c.y + 32 + j * 64, 1, c.x + 32 + i * 64, c.y + 32 + j * 64, 15); g.addColorStop(0, '#fff'); g.addColorStop(0.3, '#ffd9a0'); g.addColorStop(1, 'rgba(255,200,140,0)'); ix.fillStyle = g; ix.fillRect(c.x + i * 64, c.y + j * 64, 64, 64); } ceils.spots = c; }
  const counter = (() => { const c = allocI(256, 96); ix.fillStyle = '#6e5238'; ix.fillRect(c.x, c.y, c.w, c.h); ix.fillStyle = '#d9d2c2'; ix.fillRect(c.x, c.y, c.w, 8); for (let i = 0; i < 6; i++) { ix.fillStyle = 'rgba(0,0,0,0.25)'; ix.fillRect(c.x + i * 43, c.y + 8, 2, 88); } ix.fillStyle = '#2a2420'; ix.fillRect(c.x, c.y + 84, c.w, 12); vshade(c, 0, 0.45); return c; })();
  const wallPlain = (() => { const c = allocI(128, 128); const g = ix.createLinearGradient(0, c.y, 0, c.y + c.h); g.addColorStop(0, '#cfc8b8'); g.addColorStop(1, '#8a8478'); ix.fillStyle = g; ix.fillRect(c.x, c.y, c.w, c.h); return c; })();
  const lampCell = (() => { const c = allocI(32, 32); ix.fillStyle = '#ffffff'; ix.fillRect(c.x, c.y, 32, 32); return c; })();
  const darkCell = (() => { const c = allocI(32, 32); ix.fillStyle = '#15130f'; ix.fillRect(c.x, c.y, 32, 32); return c; })();
  const intTex = new THREE.CanvasTexture(ic); intTex.colorSpace = THREE.SRGBColorSpace; intTex.anisotropy = 8;
  const intMat = new THREE.MeshStandardMaterial({ color: 0x000000, emissiveMap: intTex, emissive: 0xffffff, emissiveIntensity: 2.3, roughness: 1, vertexColors: true });
  intMat.name = 'bld_interior';
  // Baked light is not even: pools under each row of fittings, falling away between them and towards the floor.
  intMat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n varying vec3 vIntW;').replace('#include <begin_vertex>', '#include <begin_vertex>\n vIntW = ( modelMatrix * vec4( transformed, 1.0 ) ).xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n varying vec3 vIntW;')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
        {
          float pool = 0.74 + 0.33 * cos( vIntW.x * 2.618 ) + 0.33 * cos( vIntW.z * 2.618 );
          float lum = max( vColor.r, max( vColor.g, vColor.b ) );
          pool = mix( pool, 1.0, smoothstep( 1.6, 2.6, lum ) );   // light fittings themselves stay full strength
          totalEmissiveRadiance *= vColor.rgb * pool;
        }`);
  };
  intMat.customProgramCacheKey = () => 'bld_interior_v3';

  // The street mirrored in shop glass: dusk sky over the roofline opposite, a few lit windows, lamps and tail lights.
  const rfc = canvas(512, 256), rfx = rfc.getContext('2d'); rfx.fillStyle = '#000'; rfx.fillRect(0, 0, 512, 256);
  { const g = rfx.createLinearGradient(0, 0, 0, 256); g.addColorStop(0, '#6e7694'); g.addColorStop(0.3, '#6a5a62'); g.addColorStop(0.5, '#2a2428'); g.addColorStop(0.72, '#000000'); rfx.fillStyle = g; rfx.fillRect(0, 0, 512, 256);
    const rq = r.fork ? r.fork('refl') : r; let x = 0;
    while (x < 512) {
      const w = 36 + rq() * 80, t = 14 + rq() * 96; rfx.fillStyle = '#020203'; rfx.fillRect(x, t, w - 3, 256 - t);
      for (let k = 0; k < 7; k++) if (rq() < 0.4) { rfx.fillStyle = rq() < 0.7 ? 'rgba(255,196,120,0.55)' : 'rgba(190,220,255,0.5)'; rfx.fillRect(x + 5 + rq() * (w - 16), t + 8 + rq() * 90, 5, 7); }
      x += w;
    }
    for (let k = 0; k < 5; k++) { const lx = 30 + k * 104 + rq() * 40, ly = 118 + rq() * 26, g2 = rfx.createRadialGradient(lx, ly, 0, lx, ly, 16); g2.addColorStop(0, 'rgba(255,214,150,0.95)'); g2.addColorStop(0.25, 'rgba(255,170,90,0.35)'); g2.addColorStop(1, 'rgba(255,150,70,0)'); rfx.fillStyle = g2; rfx.fillRect(lx - 16, ly - 16, 32, 32); }
    for (let k = 0; k < 3; k++) { const lx = 60 + rq() * 400, ly = 186 + rq() * 12; rfx.fillStyle = 'rgba(255,40,30,0.7)'; rfx.fillRect(lx, ly, 5, 2.5); rfx.fillRect(lx + 16, ly, 5, 2.5); }
  }
  const reflTex = new THREE.CanvasTexture(rfc); reflTex.colorSpace = THREE.SRGBColorSpace; reflTex.wrapS = THREE.RepeatWrapping;
  const reflMat = new THREE.MeshBasicMaterial({ map: reflTex, transparent: true, opacity: 0.8, blending: THREE.AdditiveBlending, depthWrite: false, fog: false }); reflMat.name = 'bld_glass_reflection'; G.tod?.bindColor(reflMat, 'shopGlass');

  // Light thrown out of a shopfront onto the pavement and road: an additive pool, brightest at the glass.
  const spc = canvas(128, 128), spx = spc.getContext('2d'), spd = spx.createImageData(128, 128);
  for (let y = 0; y < 128; y++) for (let x = 0; x < 128; x++) {
    const u = (x + 0.5) / 128, s = (y + 0.5) / 128;   // s: 0 at the glass, 1 at the far edge
    const edge = Math.min(1, u / 0.16) * Math.min(1, (1 - u) / 0.16), e2 = edge * edge * (3 - 2 * edge);
    const mull = 0.8 + 0.2 * Math.cos(u * Math.PI * 2 * 5) * (1 - s);
    const v = Math.exp(-3.0 * s) * Math.pow(1 - s, 0.9) * e2 * mull * Math.min(1, s / 0.03);
    const i = (y * 128 + x) * 4, q = Math.round(255 * Math.min(1, v));
    spd.data[i] = q; spd.data[i + 1] = q; spd.data[i + 2] = q; spd.data[i + 3] = 255;
  }
  spx.putImageData(spd, 0, 0);
  const spillTex = new THREE.CanvasTexture(spc); spillTex.flipY = false;
  const spillMat = new THREE.MeshBasicMaterial({ map: spillTex, vertexColors: true, transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 });
  spillMat.name = 'bld_spill'; G.tod?.bindColor(spillMat, 'spill');

  // ---------------------------------------------------------------- awning stripes, shutters, advert
  const ac_ = canvas(256, 256), ax = ac_.getContext('2d');
  const AW = [['#9e1b1b', '#eee6d2'], ['#17513a', '#eee6d2'], ['#1c2f5e', '#e9e9e4'], ['#1a1a1a', '#d9a520'], ['#6e1730', '#6e1730'], ['#234a3a', '#234a3a'], ['#b5651d', '#f1e3c4'], ['#24292e', '#24292e']];
  AW.forEach(([a, b], row) => { for (let i = 0; i < 8; i++) { ax.fillStyle = i % 2 ? b : a; ax.fillRect(i * 32, row * 32, 32, 32); } const g = ax.createLinearGradient(0, row * 32, 0, row * 32 + 32); g.addColorStop(0, 'rgba(0,0,0,0.0)'); g.addColorStop(1, 'rgba(0,0,0,0.28)'); ax.fillStyle = g; ax.fillRect(0, row * 32, 256, 32); });
  for (let i = 0; i < 500; i++) { ax.fillStyle = `rgba(30,25,20,${r() * 0.1})`; ax.fillRect(r() * 256, r() * 256, 1 + r() * 2, 4 + r() * 20); }
  const awnTex = new THREE.CanvasTexture(ac_); awnTex.colorSpace = THREE.SRGBColorSpace; awnTex.wrapS = THREE.RepeatWrapping; awnTex.anisotropy = 4;
  const awnMat = new THREE.MeshStandardMaterial({ map: awnTex, roughness: 0.85, side: THREE.DoubleSide }); awnMat.name = 'bld_awning';
  const awningRow = (i) => { const v1 = 1 - (i * 32 + 3) / 256, v0 = 1 - (i * 32 + 29) / 256; return [v0, v1]; };

  const shc = canvas(128, 128), shx = shc.getContext('2d');
  for (let k = 0; k < 8; k++) { const g = shx.createLinearGradient(0, k * 16, 0, k * 16 + 16); g.addColorStop(0, '#e8e8e8'); g.addColorStop(0.45, '#bdbdbd'); g.addColorStop(0.8, '#6e6e6e'); g.addColorStop(1, '#3c3c3c'); shx.fillStyle = g; shx.fillRect(0, k * 16, 128, 16); }
  for (let i = 0; i < 90; i++) { shx.fillStyle = `rgba(40,30,20,${r() * 0.16})`; shx.fillRect(r() * 128, 0, 1 + r() * 3, 128); }
  const shutTex = new THREE.CanvasTexture(shc); shutTex.colorSpace = THREE.SRGBColorSpace; shutTex.wrapS = shutTex.wrapT = THREE.RepeatWrapping; shutTex.anisotropy = 4;
  const shutMat = new THREE.MeshStandardMaterial({ map: shutTex, roughness: 0.55, metalness: 0.45, vertexColors: true }); shutMat.name = 'bld_shutter';

  // faded painted wall advert (alpha decal on brick)
  const adc = canvas(1024, 640), adx = adc.getContext('2d');
  adx.fillStyle = 'rgba(232,222,196,0.86)'; adx.fillRect(0, 0, 1024, 640); adx.fillStyle = 'rgba(28,48,74,0.92)'; adx.fillRect(22, 22, 980, 596);
  adx.fillStyle = 'rgba(236,226,200,0.95)'; adx.textAlign = 'center'; adx.textBaseline = 'middle';
  adx.font = '900 150px Impact, sans-serif'; adx.fillText('HARGROVE', 512, 150);
  adx.font = 'italic 700 74px Georgia, serif'; adx.fillText('& Sons', 512, 268);
  adx.font = '700 84px "Times New Roman", serif'; adx.fillText('PIANOS · ORGANS', 512, 380);
  adx.font = '700 54px "Helvetica Neue", Arial, sans-serif'; adx.fillText('TUNING · REPAIRS · EST. 1908', 512, 480);
  adx.font = '600 44px Georgia, serif'; adx.fillText('212 MERIDIAN AVE · UPSTAIRS', 512, 560);
  adx.globalCompositeOperation = 'destination-out';
  for (let i = 0; i < 5200; i++) { adx.fillStyle = `rgba(0,0,0,${0.15 + r() * 0.6})`; const w = 3 + r() * 26; adx.fillRect(r() * 1024, r() * 640, w, 2 + r() * 7); }
  for (let i = 0; i < 70; i++) { const x = r() * 1024, g = adx.createLinearGradient(0, 0, 0, 640); g.addColorStop(0, 'rgba(0,0,0,0)'); g.addColorStop(1, `rgba(0,0,0,${0.3 + r() * 0.5})`); adx.fillStyle = g; adx.fillRect(x, r() * 300, 4 + r() * 22, 640); }
  adx.globalCompositeOperation = 'source-over';
  const adTex = new THREE.CanvasTexture(adc); adTex.colorSpace = THREE.SRGBColorSpace; adTex.anisotropy = 8;
  const adMat = new THREE.MeshStandardMaterial({ map: adTex, transparent: true, opacity: 0.8, roughness: 0.95, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2 }); adMat.name = 'bld_wall_advert';

  // grime streak decal (multiplies the wall darker under sills and copings)
  const gc = canvas(256, 256), gx = gc.getContext('2d'); gx.clearRect(0, 0, 256, 256);
  for (let i = 0; i < 150; i++) { const x = r() * 256, w = 2 + r() * 14, len = 60 + r() * 196; const g = gx.createLinearGradient(0, 0, 0, len); g.addColorStop(0, `rgba(0,0,0,${0.25 + r() * 0.5})`); g.addColorStop(1, 'rgba(0,0,0,0)'); gx.fillStyle = g; gx.fillRect(x, 0, w, len); }
  const grTex = new THREE.CanvasTexture(gc); grTex.wrapS = THREE.RepeatWrapping;
  const grMat = new THREE.MeshBasicMaterial({ map: grTex, color: 0x0c0a08, transparent: true, opacity: 0.55, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1 }); grMat.name = 'bld_grime';

  // lit billboards (invented brands), four designs in one texture, each 512 x 256
  const bc = canvas(1024, 512), bx = bc.getContext('2d');
  const BILL = [
    { bg: ['#0b2a66', '#1f6fd0'], fg: '#ffffff', big: 'NORTHLINE', font: '900 92px "Arial Black", Arial, sans-serif', sub: 'leave tonight.  47 cities nonstop', acc: '#ff8a1e' },
    { bg: ['#c2141c', '#7e0a12'], fg: '#fff3d6', big: 'Kola 77', font: 'italic 700 120px Georgia, serif', sub: 'ICE COLD  ·  SINCE 1977', acc: '#ffd23a' },
    { bg: ['#0d3a26', '#06180f'], fg: '#e9c66a', big: 'HALCYON', font: '700 104px "Times New Roman", serif', sub: 'LAGER  ·  brewed slow since 1911', acc: '#e9c66a' },
    { bg: ['#0a0a12', '#2a0a3a'], fg: '#ffffff', big: 'lumen', font: '700 124px "Helvetica Neue", Arial, sans-serif', sub: 'five bars. everywhere.', acc: '#ff3fd0' },
  ];
  BILL.forEach((b, i) => {
    const x = (i % 2) * 512, y = (i >> 1) * 256; bx.save(); bx.beginPath(); bx.rect(x, y, 512, 256); bx.clip();
    const g = bx.createLinearGradient(x, y, x + 512, y + 256); g.addColorStop(0, b.bg[0]); g.addColorStop(1, b.bg[1]); bx.fillStyle = g; bx.fillRect(x, y, 512, 256);
    bx.fillStyle = b.acc; bx.beginPath(); bx.arc(x + 430, y + 62, 34, 0, 7); bx.fill(); bx.fillRect(x + 28, y + 176, 150, 6);
    bx.textAlign = 'left'; bx.textBaseline = 'middle'; bx.fillStyle = b.fg; bx.font = b.font; let px = 1; const tw = bx.measureText(b.big).width; if (tw > 440) px = 440 / tw;
    bx.save(); bx.translate(x + 28, y + 108); bx.scale(px, px); bx.fillText(b.big, 0, 0); bx.restore();
    bx.font = '600 25px "Helvetica Neue", Arial, sans-serif'; bx.fillText(b.sub, x + 28, y + 212);
    // unevenly lit from the lamps along the top, weathered
    const sh = bx.createLinearGradient(0, y, 0, y + 256); sh.addColorStop(0, 'rgba(0,0,0,0)'); sh.addColorStop(1, 'rgba(0,0,0,0.42)'); bx.fillStyle = sh; bx.fillRect(x, y, 512, 256);
    for (let k = 0; k < 40; k++) { bx.fillStyle = 'rgba(10,8,6,' + (r() * 0.12).toFixed(3) + ')'; bx.fillRect(x + r() * 512, y, 1 + r() * 4, 256); }
    for (let k = 1; k < 4; k++) { bx.fillStyle = 'rgba(0,0,0,0.22)'; bx.fillRect(x + k * 128, y, 1.5, 256); }
    bx.restore();
  });
  const billTex = new THREE.CanvasTexture(bc); billTex.colorSpace = THREE.SRGBColorSpace; billTex.anisotropy = 8;
  const billMat = new THREE.MeshStandardMaterial({ map: billTex, emissiveMap: billTex, emissive: 0xffffff, emissiveIntensity: 2.6, roughness: 0.6, metalness: 0 }); billMat.name = 'bld_billboard';
  // time of day: lit signs, billboards and shop interiors follow the preset (src/data/tod.js)
  const signIntensity = signMat.emissiveIntensity;
  G.tod?.bindEmissive(signMat, 'signs'); G.tod?.bindEmissive(billMat, 'signs'); G.tod?.bindEmissive(intMat, 'interiors');
  const billUv = (i) => { const u0 = (i % 2) * 0.5 + 0.002, v1 = 1 - (i >> 1) * 0.5 - 0.004; return [u0, v1 - 0.492, u0 + 0.496, v1]; };

  // window AC unit: a box with a dark grille face
  const acMaterial = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.62, metalness: 0.25, vertexColors: true }); acMaterial.name = 'bld_ac';
  function acGeometry() {
    const g = new THREE.BoxGeometry(0.62, 0.4, 0.55); const n = g.attributes.normal, col = [];
    for (let i = 0; i < n.count; i++) { const front = n.getZ(i) > 0.5; const v = front ? 0.3 : n.getY(i) > 0.5 ? 0.8 : 1; col.push(v, v, v); }
    g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3)); return g;
  }
  const uvOf = (c, W = IW, H = IH) => [(c.x + 1) / W, 1 - (c.y + c.h - 1) / H, (c.x + c.w - 1) / W, 1 - (c.y + 1) / H];
  const I = { backs: Object.fromEntries(Object.entries(backs).map(([k, c]) => [k, uvOf(c)])), strips: strips.map((c) => uvOf(c)), floors: Object.fromEntries(Object.entries(floors).map(([k, c]) => [k, uvOf(c)])),
    ceils: Object.fromEntries(Object.entries(ceils).map(([k, c]) => [k, uvOf(c)])), counter: uvOf(counter), wall: uvOf(wallPlain), lamp: uvOf(lampCell), dark: uvOf(darkCell), hang: hang.map((c) => uvOf(c)) };

  const materials = {
      '@sign': { material: signMat, colors: true }, '@neon': { material: neonMat, order: 6 }, '@int': { material: intMat, colors: true }, '@spill': { material: spillMat, colors: true, order: 3 }, '@refl': { material: reflMat, order: 4 }, '@bill': { material: billMat },
      '@awning': { material: awnMat, cast: true }, '@shutter': { material: shutMat, colors: true, cast: true }, '@advert': { material: adMat, order: 1 }, '@grime': { material: grMat, order: 1 },
  };

  // Persistent, append-only pages for brands shared between streamed cells.
  // The artist's full-resolution fascia and blade drawing routines are shared.
  const pages = new Map(), tiled = new Map();
  function drawOnPage(kind, w, h, key, draw) {
    const cached = tiled.get(key);
    if (cached) return cached;
    let page = pages.get(kind);
    if (!page?.alloc.room(w, h)) {
      const seq = (page?.seq ?? -1) + 1, W = w * (w > 500 ? 2 : 8), H = h * 8;
      const c = canvas(W,H), tex = new THREE.CanvasTexture(c), mat = signMat.clone();
      tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
      mat.map = mat.emissiveMap = tex;
      G.tod?.bindEmissive(mat, 'signs', signIntensity);
      page = { seq, tex, ctx:c.getContext('2d'), alloc:shelfPacker(W,H), key:'@sign_' + kind + seq };
      materials[page.key] = { material:mat, colors:true };
      pages.set(kind,page);
    }
    const result = draw({ ...page, slot:page.alloc(w,h) });
    page.tex.needsUpdate = true;
    tiled.set(key,result);
    return result;
  }
  const streamed = {
    fascia(text, rr, opts = {}) {
      const key = opts.cacheKey ?? text + '|' + opts.type;
      const small = opts.small, w = small ? 320 : BIG_W, h = small ? 40 : BIG_H;
      return drawOnPage(small ? 'small' : 'fascia', w,h,key, page => fasciaDraw(text,rr,opts,page));
    },
    blade(text, rr, pal) {
      return drawOnPage('blade',160,224,'blade|' + text + '|' + pal.join('|'),page => blade(text,rr,pal,page));
    },
  };
  return { fascia, blade, streamed, number, posters, neon, swatches, interior:I, awningRow, billUv, materials, acMaterial, acGeometry };
}
