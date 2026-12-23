// Billboards: the lit screens on the buildings round the square.
//
// A lot says which of its faces carry screens (`lot.signs`, see src/data/levels/times_square.js). Each
// such wall is cut into panels of varied size by a seeded subdivision; where two walls meet at a
// corner a column of screens wraps round it; long thin panels become tickers. Every screen stands
// proud of the wall by its own amount on a dark cabinet, so they overlap in depth like the real ones.
//
// They are screens, not lights: one unlit material whose colour is well above paper white (so the
// bloom pass makes them glow and the wet road mirrors them), drawn from one atlas canvas that the ad
// generator (ads.js) fills at load. Cycling adverts and scrolling tickers are done in the shader from
// two per-vertex attributes, so nothing is redrawn per frame. A handful of managed point lights in
// front of the largest screens throw their colour on the street.
//
//   G.world.billboards = { count, screens, feature, setFeature(drawFn), group, update(dt) }
//   setFeature(fn)   fn(ctx, width, height, time) is called about 12 times a second to draw the
//                    feature screen (a 2D canvas context); setFeature(null) puts the generated ad back
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { faceLine } from '../buildings/batch.js';
import { LED, shadeAd, LED_VERT_PARS, LED_VERT, LED_FRAG_PARS, LED_FRAG, screenLevel } from './led.js';
import { createAir, atlasMeans } from './air.js';
import { drawAd, drawTicker, pickKind, drawNvidia, drawDigits, drawClockFace, drawTakeover, brandsOn, noGreen } from './ads.js';

const FACES = ['S', 'E', 'N', 'W'];       // going round the building: the right end of each meets the left end of the next
const GAIN = 4.4;                          // screen white in scene units (paper white is about 3.1)
const ATLAS = 4096, PAD = 3;

export async function createBillboards(G) {
  // (the city's west side has screens of its own: built after Times Square's, from a stream of their own, so the square's
  // screens, their order, their adverts and their atlas places are what they always were)
  const level = G.level, rMain = G.rng.fork('billboards'); let r = rMain;
  const westLot = (l) => l.district === 'west_side';
  const group = new THREE.Group(); group.name = 'billboards';
  const walls = [], screens = [];
  const point = (L, u, y, d) => [L.ox + u * L.rx + d * L.nx, y, L.oz + u * L.rz + d * L.nz];

  // ---- walls ------------------------------------------------------------------------------------
  const addScreen = (s) => { s.d = s.d ?? r.range(0.4, 2.3); s.w = s.segs.reduce((a, g) => a + g.u1 - g.u0, 0); s.h = s.y1 - s.y0; screens.push(s); return s; };
  function lotWalls(lots) {
  const byLot = new Map();
  for (const lot of lots) if (lot.signs) {
    const m = {};
    for (const s of lot.signs) {
      const L = faceLine(lot, s.f), u0 = s.u0 === undefined ? 0 : s.u0 < 0 ? L.len + s.u0 : s.u0, u1 = s.u1 === undefined ? L.len : s.u1 < 0 ? L.len + s.u1 : Math.min(L.len, s.u1);
      const w = { lot, f: s.f, L, u0: Math.max(0, u0), u1, y0: s.y0, y1: s.y1, spec: s };
      if (w.u1 - w.u0 > 3) { walls.push(w); m[s.f] = w; }
    }
    byLot.set(lot, m);
  }

  // ---- columns of screens that wrap round a corner -----------------------------------------------
  for (const [lot, m] of byLot) for (let i = 0; i < 4; i++) {
    const A = m[FACES[i]], B = m[FACES[(i + 1) % 4]];
    if (A && B && A.spec.whole && B.spec.whole) {     // one picture right round the corner (the screen over the store)
      const d = 1.3; addScreen({ lot, wrap: true, d, hero: true, kind: A.spec.kind, own: A.spec.own, y0: Math.max(A.y0, B.y0), y1: Math.min(A.y1, B.y1), segs: [{ L: A.L, u0: A.u0, u1: A.L.len + d }, { L: B.L, u0: -d, u1: B.u1 }] });
      A.done = B.done = true; continue;
    }
    if (!A || !B || A.spec.nowrap || B.spec.nowrap || A.spec.feature || B.spec.feature || A.u1 < A.L.len - 0.6 || B.u0 > 0.6) continue;
    const wa = Math.min(r.range(7, 13), (A.u1 - A.u0) * 0.45), wb = Math.min(r.range(7, 13), (B.u1 - B.u0) * 0.45);
    const yb = Math.max(A.y0, B.y0), yt = Math.min(A.y1, B.y1); if (yt - yb < 6) continue;
    const d = r.range(0.9, 1.8);
    let y = yb;
    while (yt - y > 5) {
      let h = r.range(10, 19); if (yt - (y + h) < 7) h = yt - y;
      addScreen({ lot, wrap: true, d, y0: y + 0.25, y1: y + h - 0.25, segs: [{ L: A.L, u0: A.L.len - wa, u1: A.L.len + d }, { L: B.L, u0: -d, u1: wb }] });
      y += h;
    }
    // what is left of each wall beside and above the column
    if (A.y1 - yt > 5) walls.push({ ...A, u0: A.L.len - wa, u1: A.L.len, y0: yt + 0.3, spec: {} });
    if (B.y1 - yt > 5) walls.push({ ...B, u0: 0, u1: wb, y0: yt + 0.3, spec: {} });
    A.u1 = A.L.len - wa - 0.4; B.u0 = wb + 0.4;
  }
  }
  lotWalls(level.lots.filter((l) => !westLot(l)));

  // ---- screens a level places outright (level.screens): from a to b as seen from the front, y0 to y1 ------
  for (const e of level.screens || []) {
    const len = Math.hypot(e.b[0] - e.a[0], e.b[1] - e.a[1]), rx = (e.b[0] - e.a[0]) / len, rz = (e.b[1] - e.a[1]) / len;
    addScreen({ lot: level.lots.find((l) => l.id === e.lot) || level.lots[0], d: 0.25, hero: true, kind: e.kind, own: e.own, y0: e.y0, y1: e.y1, segs: [{ L: { ox: e.a[0], oz: e.a[1], rx, rz, nx: -rz, nz: rx, len }, u0: 0, u1: len }] });
  }

  // ---- cut every wall into panels ----------------------------------------------------------------
  const M = 0.28;   // half the gap between neighbouring screens
  function split(w, u0, u1, y0, y1, depth) {
    const wd = u1 - u0, h = y1 - y0;
    if (wd < 3.5 || h < 2.6) return;
    const big = wd > 38 || h > 24;
    if (!big && (depth >= 4 || (wd < 17 && h < 11) || r.chance(0.2 + depth * 0.16))) {
      if (depth > 0 && r.chance(0.14)) return;                       // here and there the wall itself shows
      // no two neighbours quite line up: each screen is set in from its cell by its own amount
      const q = () => M + r.range(0, Math.min(1.1, wd * 0.05, h * 0.07));
      addScreen({ lot: w.lot, y0: y0 + q(), y1: y1 - q(), segs: [{ L: w.L, u0: u0 + q(), u1: u1 - q() }] });
      return;
    }
    const cutWidth = wd / h > 1.7 ? true : h / wd > 1.05 ? false : r.chance(0.5), t = r.range(0.34, 0.66);
    if (cutWidth) { const m = u0 + wd * t; split(w, u0, m, y0, y1, depth + 1); split(w, m, u1, y0, y1, depth + 1); }
    else { const m = y0 + h * t; split(w, u0, u1, y0, m, depth + 1); split(w, u0, u1, m, y1, depth + 1); }
  }
  let feature = null;
  function cutWalls(list) {
  for (const w of list) {
    const s = w.spec, wd = w.u1 - w.u0;
    if (wd < 3.5 || w.done) continue;
    if (s.feature) {
      // the feature screen in the middle of the wall, a ticker under it, a row of smaller screens over it
      const A = level.anchors?.feature_billboard || {}, fw = Math.min(A.width || 48, wd - 4), fh = A.height || 18, fy = (A.y || 22) - fh / 2, c = (w.u0 + w.u1) / 2;
      feature = { L: w.L, u0: c - fw / 2, u1: c + fw / 2, y0: fy, y1: fy + fh, d: 1.6, lot: w.lot };
      addScreen({ lot: w.lot, ticker: true, d: 1.9, y0: fy - 2.6, y1: fy - 0.5, segs: [{ L: w.L, u0: w.u0 + 0.5, u1: w.u1 - 0.5 }] });
      split(w, w.u0, w.u1, fy + fh + 0.4, fy + fh + r.range(9, 13), 1);
      continue;
    }
    if (s.stack) {
      // one screen above another, the full width of the wall (and a little over at each side)
      const over = s.over || 0; let y = w.y0;
      while (w.y1 - y > 4) {
        let h = r.range(8, 17); if (w.y1 - (y + h) < 6) h = w.y1 - y;
        addScreen({ lot: w.lot, d: s.proud || 1.0, hero: true, y0: y + 0.3, y1: y + h - 0.3, segs: [{ L: w.L, u0: w.u0 - over, u1: w.u1 + over }] });
        y += h;
      }
      continue;
    }
    let y0 = w.y0;
    if (wd > 22 && r.chance(0.55)) { addScreen({ lot: w.lot, ticker: true, d: r.range(1.2, 2.2), y0: y0 + 0.1, y1: y0 + r.range(1.5, 2.1), segs: [{ L: w.L, u0: w.u0 + 0.4, u1: w.u1 - 0.4 }] }); y0 += 2.5; }
    split(w, w.u0, w.u1, y0, w.y1, 0);
  }
  }
  cutWalls(walls);
  { const W = level.lots.filter((l) => westLot(l) && l.signs); if (W.length) { r = G.rng.fork('billboards-west'); const w0 = walls.length; lotWalls(W); cutWalls(walls.slice(w0)); r = rMain; } }
  for (const screen of feature ? [...screens, feature] : screens) {
    const dy = screen.lot.grade ?? 0;
    screen.y0 += dy; screen.y1 += dy;
  }

  // ---- what each screen shows, and where it sits in the atlas -------------------------------------
  // What each screen shows and how it moves. mode: 0 plain (adverts that cycle wipe from one to the next),
  // 1 the picture runs sideways, 2 a slow push in, 3 a slow pan, the picture sliding in over a block of its own colour at each turn, 4 it rolls upward,
  // 5 a running clock, 6 a countdown. group: screens that are taken over together (1 the north plaza, 2 the south).
  const NORTH = new Set(['B2', 'B3', 'B1']), SOUTH = new Set(['C5', 'C6', 'C4']);
  for (const s of screens) {
    s.aspect = s.w / s.h; s.scroll = 0; s.mode = 0; s.speed = 0; s.frames = 1;
    s.group = s.own ? 0 : NORTH.has(s.lot.block) ? 1 : SOUTH.has(s.lot.block) ? 2 : 0;
    if (s.kind === 'nvidia') { s.frames = 3; s.mode = 2; }   // (a slow push-in, and a hard-edged wipe between its three slides)
    else if (s.ticker || s.aspect > 6.5) { s.kind = 'ticker'; s.scroll = r.range(0.03, 0.07) * 1.4; }
    else {
      s.kind = pickKind(r, s.aspect);
      if ((s.kind === 'info' || r.chance(0.08)) && s.aspect > 1.3 && s.aspect < 4.6) { s.kind = r.chance(0.5) ? 'clock' : 'countdown'; s.mode = s.kind === 'clock' ? 5 : 6; }
      else if (r.chance(0.34)) { s.frames = r.int(2, 3); s.mode = r.pick([0, 2, 3, 0]); }
      else if (s.kind === 'pattern') { s.mode = r.pick([1, 4]); s.speed = r.range(0.03, 0.08) * 1.5 * (r.chance(0.5) ? 1 : -1); }
      else if (s.kind === 'wordmark' && s.aspect > 2.2 && r.chance(0.5)) { s.mode = 1; s.speed = r.range(0.025, 0.05); }
      else s.mode = r.pick([2, 3, 2, 3, 3]);
    }
    s.period = s.kind === 'nvidia' ? 4.5 : r.range(4, 9); s.phase = r();
  }
  // cells the shader reads by itself: the digit strip and the two takeover pictures
  const SP = { digits: { x: PAD, y: PAD, w: 704, h: 88 }, take: { x: PAD + 704 + PAD, y: PAD, w: 640, h: 320 } };
  const SP_H = 320 + PAD;
  let scale = 1, placed = false;
  for (let attempt = 0; attempt < 12 && !placed; attempt++, scale *= 0.88) {
    const ppm = 34 * scale; placed = true;
    for (const s of screens) {
      s.ch = Math.max(48, Math.min(Math.round(s.h * ppm), s.hero ? 560 : 440));
      const cw = s.ch * s.aspect; s.cw = Math.max(48, Math.min(Math.round(cw), s.kind === 'ticker' ? 2600 : 1300));
    }
    const order = [...screens].sort((a, b) => b.ch - a.ch);
    let x = PAD, y = PAD + SP_H, rowH = 0;
    for (const s of order) {
      const tw = s.cw * s.frames + PAD;
      if (x + tw > ATLAS) { x = PAD; y += rowH + PAD; rowH = 0; }
      s.cx = x; s.cy = y; x += tw; rowH = Math.max(rowH, s.ch);
      if (y + s.ch + PAD > ATLAS) { placed = false; break; }
    }
  }
  const canvas = document.createElement('canvas'); canvas.width = canvas.height = ATLAS;
  const ctx = canvas.getContext('2d'); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, ATLAS, ATLAS);
  for (const s of screens) {
    const rs = r.fork('ad' + screens.indexOf(s)); brandsOn(s.lot.id);
    { const c = level.anchors?.player_car, g0 = s.segs[0], p = point(g0.L, (g0.u0 + g0.u1) / 2, 0, s.d); noGreen(!s.own && c && Math.abs(p[2] - c.z) < 62 && Math.abs(p[0] - c.x) < 75); }   // (no green round the lead's start and his car)
    for (let f = 0; f < s.frames; f++) {
      const X = s.cx + f * s.cw, info = s.kind === 'nvidia' ? drawNvidia(ctx, X, s.cy, s.cw, s.ch, f) : s.kind === 'clock' || s.kind === 'countdown' ? drawClockFace(ctx, X, s.cy, s.cw, s.ch, rs, s.kind === 'countdown')
        : s.kind === 'ticker' ? drawTicker(ctx, s.cx + f * s.cw, s.cy, s.cw, s.ch, rs) : drawAd(ctx, s.cx + f * s.cw, s.cy, s.cw, s.ch, rs, f === 0 ? s.kind : pickKind(rs, s.aspect));
      if (f === 0) { s.brand = info.brand; s.rgb = info.rgb; }
      if (LED(G) && s.kind !== 'ticker' && s.kind !== 'nvidia' && s.kind !== 'clock' && s.kind !== 'countdown') shadeAd(ctx, X, s.cy, s.cw, s.ch, rs);
    }
  }
  noGreen(false);
  drawDigits(ctx, SP.digits.x, SP.digits.y, SP.digits.w, SP.digits.h); for (let i = 0; i < 2; i++) { drawTakeover(ctx, SP.take.x + i * SP.take.w, SP.take.y, SP.take.w, SP.take.h, i); if (LED(G)) shadeAd(ctx, SP.take.x + i * SP.take.w, SP.take.y, SP.take.w, SP.take.h, r.fork('take' + i)); }
  const cellOf = (c, frames = 1) => new THREE.Vector4(c.x / ATLAS, 1 - (c.y + c.h) / ATLAS, c.w / ATLAS / 1, c.h / ATLAS);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; tex.generateMipmaps = true; tex.minFilter = THREE.LinearMipmapLinearFilter; tex.magFilter = THREE.LinearFilter; tex.name = 'billboard_atlas';

  const meanOf = atlasMeans(canvas, ATLAS, screens);   // s.means[f] = the mean colour of each advert (linear)

  // ---- geometry: one mesh of screens, one of cabinets --------------------------------------------
  const mk = () => ({ pos: [], uv: [], cell: [], anim: [], fx: [], col: [], led: [], idx: [] }), buckets = { main: mk() }, boxes = [];
  const m4 = new THREE.Matrix4(), bx = new THREE.Vector3(), by = new THREE.Vector3(0, 1, 0), bz = new THREE.Vector3();
  function cabinet(L, u0, u1, y0, y1, d) {
    const g = new THREE.BoxGeometry(u1 - u0 + 0.3, y1 - y0 + 0.3, Math.max(0.2, d - 0.04));
    const c = point(L, (u0 + u1) / 2, (y0 + y1) / 2, (d - 0.04) / 2);
    bx.set(L.rx, 0, L.rz); bz.set(L.nx, 0, L.nz);
    g.applyMatrix4(m4.makeBasis(bx, by, bz).setPosition(c[0], c[1], c[2])); g.deleteAttribute('uv');
    boxes.push(g);
  }
  function quads(s, list) {
    let acc = 0; const gain = s.gain = LED(G) ? (s.own ? 1.8 : s.hero ? r.range(0.9, 1.04) : r.range(0.62, 1.04)) : s.own ? 1.25 : r.range(0.82, 1.12);
    const { pos, uv, cell, anim, fx, col, led, idx } = buckets[s.own || 'main'] || (buckets[s.own] = mk());
    for (const g of s.segs) {
      const a0 = acc / s.w, a1 = (acc + g.u1 - g.u0) / s.w; acc += g.u1 - g.u0;
      const i = pos.length / 3;
      for (const [u, y, lu, lv] of [[g.u0, s.y0, a0, 0], [g.u1, s.y0, a1, 0], [g.u1, s.y1, a1, 1], [g.u0, s.y1, a0, 1]]) {
        pos.push(...point(g.L, u, y, s.d)); uv.push(lu, lv);
        cell.push(s.cx / ATLAS, 1 - (s.cy + s.ch) / ATLAS, s.cw / ATLAS, s.ch / ATLAS); anim.push(s.scroll, s.frames, s.period, s.phase); fx.push(s.mode, s.speed, s.group, Math.min(8, s.aspect)); col.push(gain, gain, gain); led.push(s.own ? -s.w : s.w, s.h, g.L.nx, g.L.nz);
      }
      idx.push(i, i + 1, i + 2, i, i + 2, i + 3);
      cabinet(g.L, Math.max(g.u0, 0), Math.min(g.u1, g.L.len), s.y0, s.y1, s.d); segList.push({ s, L: g.L, u0: g.u0, u1: g.u1 });
    }
    const g0 = s.segs[0], c = point(g0.L, (g0.u0 + g0.u1) / 2, (s.y0 + s.y1) / 2, s.d);
    list.push({ x: c[0], y: c[1], z: c[2], w: s.w, h: s.h, nx: g0.L.nx, nz: g0.L.nz, kind: s.kind, brand: s.brand, frames: s.frames, wrap: !!s.wrap, lot: s.lot.id, rgb: s.rgb, mode: s.mode, group: s.group, own: s.own || null, gain: s.gain, period: s.period, phase: s.phase, means: s.means, y0: s.y0, moving: s.kind === 'ticker' || s.frames > 1 || s.mode > 0 || s.group > 0 });
  }
  const list = [], segList = [];
  for (const s of screens) quads(s, list);
  const uTime = { value: 0 }, uDyn = { value: G.params.screenanim === '0' ? 0 : 1 }, uBias = { value: Number(G.params.bbbias) > 0 ? Number(G.params.bbbias) : 1 }, ledU = { uWash: { value: new THREE.Vector3() }, uPitch: { value: Number(G.params.ledpitch) > 0 ? Number(G.params.ledpitch) : 0.02 }, uMirror: { value: 1 }, uSat: { value: 1 } };
  const mat = new THREE.MeshBasicMaterial({ map: tex, vertexColors: true }); mat.name = 'billboard_screens';
  mat.onBeforeCompile = (sh) => {
    Object.assign(sh.uniforms, ledU); sh.uniforms.uTime = uTime; sh.uniforms.uDyn = uDyn; sh.uniforms.uBias = uBias; sh.uniforms.uFar = { value: G.params.farscreens === '0' ? 0 : 1 }; sh.uniforms.uTick = { value: G.params.bbtick !== undefined ? Number(G.params.bbtick) : 1 };   // (?bbtick=0: distant tickers run as near ones)
    sh.uniforms.uKill = { value: new THREE.Vector3(...[1, 2, 3].map((k) => String(G.params.bbkill || '').includes(k) ? 1 : 0)) };   // (debug: ?bbkill=1 modes off, 2 tickers still, 3 no cuts)
    sh.uniforms.uDigits = { value: cellOf(SP.digits) }; sh.uniforms.uTake = { value: cellOf(SP.take) };   // (one picture's cell; the second sits beside it)
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + LED_VERT_PARS + 'attribute vec4 aCell; attribute vec4 aAnim; attribute vec4 aFx; varying vec4 vCell; varying vec4 vAnim; varying vec4 vFx; varying vec2 vLuv; varying float vWz;')
      .replace('#include <uv_vertex>', '#include <uv_vertex>\nvCell = aCell; vAnim = aAnim; vFx = aFx; vLuv = uv; vWz = position.z;' + LED_VERT);
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + LED_FRAG_PARS + 'uniform float uTime; uniform float uDyn; uniform float uBias; uniform vec3 uKill; uniform float uTick; uniform float uFar; uniform vec4 uDigits; uniform vec4 uTake; varying vec4 vCell; varying vec4 vAnim; varying vec4 vFx; varying vec2 vLuv; varying float vWz;')
      .replace('#include <map_fragment>', /* glsl */`
        vec2 bbDx = dFdx(vLuv) * vCell.zw * uBias, bbDy = dFdy(vLuv) * vCell.zw * uBias;
        // A screen small on screen (its picture a texel or more per pixel: an ordinary advert from about 70 m, the store's
        // blades from about 150 m) is a distant screen: its letters and fine lines are prefiltered a mip coarser so they
        // resolve to stable shapes instead of strokes a pixel wide that break up under the jittered upscaler, its push-in
        // stops, and its cuts become a crossfade over the last quarter of the advert's time (a second or more), so a far sign
        // never flashes between slides of different brightness. (?farscreens=0: as near ones)
        float bbFoot0 = max(length(bbDx), length(bbDy)) * 4096.0 / uBias, bbFar = uFar * smoothstep(0.7, 1.4, bbFoot0);
        bbDx *= 1.0 + bbFar; bbDy *= 1.0 + bbFar;
        #define BB_TEX(frame, l) textureGrad(map, vec2(vCell.x + ((frame) + clamp((l).x, 0.002, 0.998)) * vCell.z, vCell.y + clamp((l).y, 0.004, 0.996) * vCell.w), bbDx, bbDy)
        vec4 bbC;
        if (uDyn < 0.5) bbC = BB_TEX(0.0, vLuv);                      // animation off: the first advert, still
        else {
          float bbT = uTime, bbMode = vFx.x * float(uKill.x < 0.5), bbSeed = fract(vAnim.w * 7.31 + 0.137);
          // which advert of the cycle is up, and how far through its time it is
          float bbFt = bbT / vAnim.z + vAnim.w * vAnim.y;
          float bbFi = floor(mod(bbFt, vAnim.y)), bbFn = mod(bbFi + 1.0, vAnim.y), bbFp = fract(bbFt);
          vec2 bbL = vLuv;
          if ((bbMode > 1.5 && bbMode < 2.5) || bbMode > 4.5) bbL = (bbL - 0.5) / (1.0 + 0.3 * bbFp * (1.0 - bbFar)) + 0.5 + vec2(bbSeed - 0.5, 0.0) * 0.16 * bbFp * (1.0 - bbFar);   // a slow push in that drifts sideways as a camera move would, and snaps back at the cut (behind the digits too)
          // a slow pan across a picture framed a little tighter, and at the start of each of its turns the picture slides in over a block of its own edge colour
          float bbIn = 1.0;
          if (bbMode > 2.5 && bbMode < 3.5) { bbL = (bbL - 0.5) / 1.12 + 0.5 + vec2((bbFp - 0.5) * 0.09 * (bbSeed < 0.5 ? 1.0 : -1.0), 0.0); bbIn = mix(smoothstep(0.0, 0.09, bbFp), 1.0, bbFar); }
          if (bbMode > 0.5 && bbMode < 1.5) bbL.x = fract(bbL.x + bbT * vFx.y);                    // the picture runs sideways
          if (bbMode > 3.5 && bbMode < 4.5) bbL.y = fract(bbL.y + bbT * vFx.y);                    // or rolls
          if (vAnim.x != 0.0 && uKill.y < 0.5) bbL.x = fract(bbL.x + bbT * vAnim.x);                                // a ticker
          bbC = BB_TEX(bbFi, bbL);
          // A ticker's dot-matrix text running past the pixel grid strobes once its dots are about a pixel apart (beyond about
          // 30 m at 1728x1117 x2; the measure is texels per pixel, so it follows the resolution): from there it fades to the same text standing still, by how small it is on screen (a fade, not a stop, so the
          // run never jumps), and a distant ticker reads as a lit band with a headline on it.
          if (vAnim.x != 0.0) { float bbFoot = max(length(bbDx), length(bbDy)) * 4096.0, bbW = uTick * smoothstep(0.35, 0.7, bbFoot); if (bbW > 0.0) bbC = mix(bbC, BB_TEX(bbFi, vLuv), bbW); }
          if (bbIn < 1.0) {
            float e = bbSeed < 0.5 ? vLuv.x : 1.0 - vLuv.x;                                          // the edge it comes in from
            if (e > bbIn) bbC = vec4(BB_TEX(bbFi, vec2(bbSeed < 0.5 ? 0.004 : 0.996, 0.5)).rgb * 0.3, 1.0);   // (its edge colour, dimmed: a white edge pixel must not become a white panel)
          }
          if (vAnim.y > 1.5 && uKill.z < 0.5) {
            // the cut to the next advert: a wipe over the last tenth of its time
            float w = smoothstep(0.9, 1.0, bbFp);
            float along = bbSeed < 0.33 ? vLuv.x : bbSeed < 0.66 ? 1.0 - vLuv.y : (vLuv.x + vLuv.y) * 0.5;
            float cf = smoothstep(0.75, 1.0, bbFp);
            if (w > 0.0 || (bbFar > 0.0 && cf > 0.0)) { vec4 bbN = BB_TEX(bbFn, vLuv); bbC = mix(mix(bbN, bbC, smoothstep(w * 1.02 - 0.02, w * 1.02, along)), mix(bbC, bbN, cf), bbFar); }   // (near: a hard edge, never two legible adverts at once; far: a crossfade)
          }
          if (bbMode > 4.5) {                                                                        // digits: a clock, or ten minutes counting down
            vec2 q = (vLuv - vec2(0.08, 0.29)) / vec2(0.84, 0.44);
            if (q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 1.0) {
              float secs = bbMode < 5.5 ? 70920.0 + bbT : 599.0 - mod(bbT + bbSeed * 600.0, 600.0);
              float slot = floor(q.x * 8.0), fxx = fract(q.x * 8.0);
              float v = slot < 2.0 ? mod(floor(secs / 3600.0), 24.0) : slot < 5.0 ? floor(mod(secs, 3600.0) / 60.0) : floor(mod(secs, 60.0));
              float pos = slot < 2.0 ? slot : slot < 5.0 ? slot - 3.0 : slot - 6.0;
              float g = pos < 0.5 ? floor(v / 10.0) : mod(v, 10.0);
              bool colon = abs(slot - 2.0) < 0.5 || abs(slot - 5.0) < 0.5; if (colon) g = 10.0;
              // (the slope of the picture itself: the lookup jumps from digit to digit, and its own slope there draws a line)
              vec2 dk = vec2(8.0 / 11.0 / 0.84, 1.0 / 0.44) * uDigits.zw / vCell.zw;
              float d = textureGrad(map, vec2(uDigits.x + (g + clamp(fxx, 0.03, 0.97)) / 11.0 * uDigits.z, uDigits.y + clamp(q.y, 0.03, 0.97) * uDigits.w), bbDx * dk, bbDy * dk).r;
              if (colon) d *= step(0.5, fract(bbT));
              bbC.rgb = mix(bbC.rgb * 0.12, vec3(1.0, 0.94, 0.82), d);
            }
          }
          if (vFx.z > 0.5) {                                                                         // a takeover: every screen of the group, the same picture
            // rare and short: every four minutes (the two groups two minutes apart), five seconds, wiped on and off left to right
            float k = mod(bbT + 60.0 + (vFx.z > 1.5 ? 120.0 : 0.0), 240.0);
            if (k < 6.0) {
              float a = max(vFx.w, 0.05), art = step(240.0, mod(bbT + 60.0 + (vFx.z > 1.5 ? 120.0 : 0.0), 480.0));
              vec2 q = (vLuv - 0.5) * vec2(max(a / 2.0, 1.0), max(2.0 / a, 1.0)) + 0.5;
              bool inside = q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 1.0;
              vec2 tq = inside ? q : vec2(0.004, 0.5);
              vec3 tk = texture2D(map, vec2(uTake.x + (art + clamp(tq.x, 0.004, 0.996)) * uTake.z, uTake.y + clamp(tq.y, 0.006, 0.994) * uTake.w)).rgb;
              float dl = (vWz + 200.0) * 0.004, ain = clamp((k - dl) / 0.6, 0.0, 1.0), aout = clamp((k - 5.0 - dl) / 0.6, 0.0, 1.0);
              if (vLuv.x < ain && vLuv.x >= aout) bbC.rgb = tk;
            }
          }
        }
        ${LED_FRAG}
        vec4 sampledDiffuseColor = bbC;
        diffuseColor *= sampledDiffuseColor;`);
  };
  if (LED(G)) mat.defines = { BB_LED: '' };
  mat.customProgramCacheKey = () => 'runoff-billboards-3' + (LED(G) ? 'led' : '');
  // The wet road mirrors what a screen emits, not what the eye makes of it: the light sensor holds the picture
  // under paper white for the eye (led.js), but a lit LED wall is still the brightest thing in the street, and
  // its reflection in wet asphalt is what carries its colour down onto the road. So in the mirror pass the
  // screens draw at their emitted level (?mirrorgain=, 1 = as seen). Set per draw: the mirror pass and the
  // main pass use different cameras, so the material's uniforms are uploaded again for each.
  const MG = Number(G.params.mirrorgain) > 0 ? Number(G.params.mirrorgain) : 2.0;
  let mirrorGain = 1;
  function inMirror() { ledU.uMirror.value = G.render?.planar?.rendering ? mirrorGain : 1; }
  const meshes = {};
  for (const [name, b] of Object.entries(buckets)) {
    if (!b.idx.length) continue;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3)); geo.setAttribute('uv', new THREE.Float32BufferAttribute(b.uv, 2));
    geo.setAttribute('aCell', new THREE.Float32BufferAttribute(b.cell, 4)); geo.setAttribute('aAnim', new THREE.Float32BufferAttribute(b.anim, 4)); geo.setAttribute('aFx', new THREE.Float32BufferAttribute(b.fx, 4)); geo.setAttribute('aLed', new THREE.Float32BufferAttribute(b.led, 4));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3)); geo.setIndex(b.idx); geo.computeBoundingSphere(); geo.computeBoundingBox();
    const m = new THREE.Mesh(geo, mat); m.name = name === 'main' ? 'billboard_screens' : 'billboard_screens_' + name; m.castShadow = false; m.receiveShadow = false; m.matrixAutoUpdate = false;
    group.add(m); meshes[name] = m; m.onBeforeRender = inMirror;
  }
  const mesh = meshes.main;

  // ---- the feature screen: its own canvas, so the game can draw on it ----------------------------
  const F = { mesh: null, canvas: null, ctx: null, width: 0, height: 0, center: null, normal: null, draw: null, acc: 0, t: 0 };
  let featMat = null;
  if (feature) {
    const fw = feature.u1 - feature.u0, fh = feature.y1 - feature.y0;
    F.canvas = document.createElement('canvas'); F.canvas.width = 1536; F.canvas.height = Math.round(1536 * fh / fw / 8) * 8; F.ctx = F.canvas.getContext('2d');
    F.width = fw; F.height = fh;
    const ftex = new THREE.CanvasTexture(F.canvas); ftex.colorSpace = THREE.SRGBColorSpace; ftex.anisotropy = 8; ftex.name = 'billboard_feature';
    featMat = new THREE.MeshBasicMaterial({ map: ftex }); featMat.name = 'billboard_feature';
    if (LED(G)) {   // the same LED wall as the rest (led.js), on the feature screen's own picture
      featMat.defines = { BB_LED: '' };
      featMat.onBeforeCompile = (sh) => {
        Object.assign(sh.uniforms, ledU);
        sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n' + LED_VERT_PARS).replace('#include <uv_vertex>', '#include <uv_vertex>\n' + LED_VERT);
        sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + LED_FRAG_PARS)
          .replace('#include <map_fragment>', `vec4 bbC = texture2D( map, vMapUv ); vec2 vLuv = vMapUv; vec4 vAnim = vec4( 0.37 ); ${LED_FRAG}\n diffuseColor *= bbC;`);
      };
      featMat.customProgramCacheKey = () => 'runoff-billboard-feature-led';
    }
    const P = [[feature.u0, feature.y0], [feature.u1, feature.y0], [feature.u1, feature.y1], [feature.u0, feature.y1]].map(([u, y]) => point(feature.L, u, y, feature.d));
    const fg = new THREE.BufferGeometry();
    fg.setAttribute('position', new THREE.Float32BufferAttribute(P.flat(), 3)); fg.setAttribute('uv', new THREE.Float32BufferAttribute([0, 0, 1, 0, 1, 1, 0, 1], 2)); fg.setAttribute('aLed', new THREE.Float32BufferAttribute([0, 1, 2, 3].flatMap(() => [fw, fh, feature.L.nx, feature.L.nz]), 4)); fg.setIndex([0, 1, 2, 0, 2, 3]); fg.computeBoundingSphere();
    F.mesh = new THREE.Mesh(fg, featMat); F.mesh.onBeforeRender = inMirror; F.mesh.name = 'billboard_feature'; F.mesh.matrixAutoUpdate = false; group.add(F.mesh);
    cabinet(feature.L, feature.u0, feature.u1, feature.y0, feature.y1, feature.d);
    F.center = point(feature.L, (feature.u0 + feature.u1) / 2, (feature.y0 + feature.y1) / 2, feature.d); F.normal = [feature.L.nx, 0, feature.L.nz];
    F.tex = ftex;
    const dr = r.fork('feature');
    F.default = () => { brandsOn(null); const q = dr.fork('ad'); const info = drawAd(F.ctx, 0, 0, F.canvas.width, F.canvas.height, q, 'product'); F.rgb = info.rgb; F.brand = info.brand; ftex.needsUpdate = true; };
    F.default();
    list.push({ x: F.center[0], y: F.center[1], z: F.center[2], w: fw, h: fh, nx: F.normal[0], nz: F.normal[2], kind: 'feature', brand: F.brand, frames: 1, wrap: false, lot: feature.lot.id, rgb: F.rgb, feature: true });
  }

  if (boxes.length) {
    const cab = new THREE.Mesh(mergeGeometries(boxes, false), G.mats.get('metal_dark')); cab.name = 'billboard_cabinets'; cab.castShadow = true; cab.receiveShadow = true; cab.matrixAutoUpdate = false;
    group.add(cab); for (const b of boxes) b.dispose();
  }
  G.scene.add(group);

  // ---- time of day: screens keep their own brightness whatever the hour (preset.glow.screens scales it)
  const lvl = { k: GAIN, day: 0 };
  G.tod?.on((p) => {
    // LED walls run on a light sensor: against the exposure of the hour, white sits just under paper white after
    // dark and clearly under a sunlit wall by day (led.js: screenLevel). ?led=0: the old fixed brightness.
    const L = LED(G) ? screenLevel(p) : { k: GAIN, day: 0, wash: [0, 0, 0] }, k = L.k * (p.glow?.screens ?? 1);
    lvl.k = k; lvl.day = L.day;
    mat.color.setScalar(k); if (featMat) featMat.color.setScalar(k * 1.05);
    ledU.uWash.value.set(L.wash[0] / k, L.wash[1] / k, L.wash[2] / k);
    mirrorGain = LED(G) ? 1 + (MG - 1) * (1 - L.day) : 1;
    ledU.uSat.value = 1 + 0.15 * L.day;
  }, 'billboards');

  // ---- a handful of pooled lights: the colour the biggest screens throw on the street -------------
  const lights = [];
  const air = createAir(G, { list, segs: segList, point, group, uTime, uDyn, lvl, take: [0, 1].map((i) => meanOf(SP.take.x + i * SP.take.w, SP.take.y, SP.take.w, SP.take.h)) });
  if (G.render?.addLight && !air.cast) {
    // the largest low screen in each stretch of the square, so the spill is spread along it
    const bands = new Map();
    for (const s of list) { if (s.y > 30 || Math.abs(s.x) > 75 || s.z < -215 || s.z > 215) continue; const k = Math.floor((s.z + 215) / 54); const b = bands.get(k); if (!b || s.w * s.h > b.w * b.h) bands.set(k, s); }
    for (const s of [...bands.values()].slice(0, 8)) {
      const c = new THREE.Color(s.rgb[0], s.rgb[1], s.rgb[2]).lerp(new THREE.Color(1, 1, 1), 0.45);
      lights.push(G.render.addLight({ cat: 'billboards', type: 'point', pos: [s.x + s.nx * 9, Math.max(6, s.y - s.h * 0.25), s.z + s.nz * 9], color: c.getHex(), intensity: 1500, distance: 55 }));
    }
  }

  return {
    group, mesh, meshes, count: list.length,
    // the motion in the screens on or off (off: every screen shows its first advert, still)
    setAnimated(on) { uDyn.value = on ? 1 : 0; }, get animated() { return uDyn.value > 0.5; },
    // the screens' own clock, seconds (tests step it to see each advert of a cycle)
    get time() { return uTime.value; }, set time(v) { uTime.value = v; },
    screens: list, lights: air.cast ? air.lights : lights, air, atlas: { canvas, scale: +scale.toFixed(3), fits: placed },
    feature: F.mesh ? { mesh: F.mesh, canvas: F.canvas, width: F.width, height: F.height, center: F.center, normal: F.normal } : null,
    // A story on the market wire goes to the marquee and the NVIDIA store's wrap and blade signs.
    setMarketScreens(paint) {
      for (const s of screens.filter(s => s.kind === 'nvidia')) for (let i = 0; i < s.frames; i++) {
        ctx.save(); ctx.translate(s.cx + i * s.cw, s.cy); ctx.beginPath(); ctx.rect(0, 0, s.cw, s.ch); ctx.clip();
        paint(ctx, s.cw, s.ch); ctx.restore();
      }
      tex.needsUpdate = true;
      if (F.mesh) { F.draw = null; paint(F.ctx, F.canvas.width, F.canvas.height); F.tex.needsUpdate = true; }
    },
    setFeature(drawFn) { if (!F.mesh) return false; F.draw = typeof drawFn === 'function' ? drawFn : null; F.acc = 1; if (!F.draw) F.default(); return true; },
    update(dt) {
      uTime.value += dt; air.update(dt);
      if (F.draw) {
        F.acc += dt; F.t += dt;
        if (F.acc >= 1 / 12) { F.acc = 0; try { F.draw(F.ctx, F.canvas.width, F.canvas.height, F.t); } catch (e) { console.error('[billboards] feature draw threw: ' + (e && e.stack || e)); F.draw = null; } F.tex.needsUpdate = true; }
      }
    },
  };
}
