// Landmarks: the one-off pieces of a level that the facade kit cannot make. For Times Square:
//   the narrow tower on the island at the south end (lot `one_ts`; its screens are the billboards module's),
//   the red glass steps on Duffy Square with the ticket booth under them (level.redSteps),
//   the NVIDIA store (lot `nvidia_store`: a parody shop, two storeys of glass with a lit interior and a door),
//   theatre marquees with invented show names (lots marked `marquee`), subway entrances and the long
//   granite benches of the plazas (level.life).
// Static geometry is merged into one mesh per material; lit signs share one canvas atlas.
import * as THREE from 'three';
import { addPortAuthority } from './port_authority.js';
import { addElevatedRoadways } from './ramps.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { faceLine } from '../buildings/batch.js';
import { THEATRES, drawNvLogo, drawEmblem, NV_GREEN } from '../billboards/ads.js';

const SANS = '"Helvetica Neue", Helvetica, Arial, sans-serif', HEAVY = '"Arial Black", Impact, sans-serif', SERIF = 'Didot, "Bodoni 72", Georgia, serif';
const SHOWS = ['THE LAST MATINEE', 'NEON & RAIN', 'A NIGHT ON 45TH', 'CLOSING TIME', 'GHOSTLIGHT', 'MIDTOWN SERENADE', 'KINGS OF NOWHERE', 'PAPER MOONLIGHT', 'MS. FORTUNE', 'ELEVEN BLOCKS', 'HARBORLIGHT', 'SAY IT IN LIGHTS'];

export async function createLandmarks(G) {
  const level = G.level, H = level.curbH, r = G.rng.fork('landmarks');
  const group = new THREE.Group(); group.name = 'landmarks';
  const parts = new Map(), custom = new Map();
  // All parts, signs and lights in a set piece share its rigid translation.
  let base = 0;
  const put = (key, g) => { g.translate(0, base, 0); (parts.get(key) || parts.set(key, []).get(key)).push(g); };
  const box = (key, x0, x1, y0, y1, z0, z1) => put(key, new THREE.BoxGeometry(Math.abs(x1 - x0), y1 - y0, Math.abs(z1 - z0)).translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2));
  // a box turned about the vertical: centre (x, z), w along its local X, d along its local Z, facing `heading`
  const obox = (key, x, y0, y1, z, w, d, heading) => put(key, new THREE.BoxGeometry(w, y1 - y0, d).rotateY(heading).translate(x, (y0 + y1) / 2, z));
  // an upright prism on a convex footprint [[x, z], ...]
  function prism(key, pts, y0, y1) {
    const pos = [], nor = [], uv = [], idx = [], cx = pts.reduce((a, p) => a + p[0], 0) / pts.length, cz = pts.reduce((a, p) => a + p[1], 0) / pts.length;
    pts.forEach((a, i) => {
      const b2 = pts[(i + 1) % pts.length]; let nx = b2[1] - a[1], nz = -(b2[0] - a[0]); const l = Math.hypot(nx, nz) || 1; nx /= l; nz /= l;
      const flip = nx * ((a[0] + b2[0]) / 2 - cx) + nz * ((a[1] + b2[1]) / 2 - cz) < 0; if (flip) { nx = -nx; nz = -nz; }
      const k = pos.length / 3; pos.push(a[0], y0, a[1], b2[0], y0, b2[1], b2[0], y1, b2[1], a[0], y1, a[1]);
      for (let q = 0; q < 4; q++) { nor.push(nx, 0, nz); uv.push(0, 0); }
      if (flip) idx.push(k, k + 1, k + 2, k, k + 2, k + 3); else idx.push(k, k + 2, k + 1, k, k + 3, k + 2);
    });
    const k = pos.length / 3; for (const p of pts) { pos.push(p[0], y1, p[1]); nor.push(0, 1, 0); uv.push(0, 0); }
    for (let i = 1; i < pts.length - 1; i++) idx.push(k, k + i + 1, k + i, k, k + i, k + i + 1);
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2)); g.setIndex(idx);
    put(key, g);
  }
  const light = (o) => { o.pos[1] += base; return G.render?.addLight?.(o); };

  // ---- lit signs: one atlas canvas, one unlit mesh (colour above paper white, like the screens) ----
  const AT = 2048, cv = document.createElement('canvas'); cv.width = cv.height = AT; const cx2 = cv.getContext('2d'); cx2.fillStyle = '#000'; cx2.fillRect(0, 0, AT, AT);
  let ax = 2, ay = 2, arow = 0;
  const region = (w, h, draw) => { if (ax + w + 2 > AT) { ax = 2; ay += arow + 2; arow = 0; } const R = { x: ax, y: ay, w, h }; ax += w + 2; arow = Math.max(arow, h); cx2.save(); cx2.beginPath(); cx2.rect(R.x, R.y, w, h); cx2.clip(); cx2.translate(R.x, R.y); draw(cx2, w, h); cx2.restore(); return R; };
  const sBuckets = { main: { sPos: [], sUv: [], sCol: [], sIdx: [] }, nv: { sPos: [], sUv: [], sCol: [], sIdx: [] } };
  // p0..p3: bottom-left, bottom-right, top-right, top-left as seen from the front
  function sign(R, p0, p1, p2, p3, gain = 1, bucket = 'main') {
    const { sPos, sUv, sCol, sIdx } = sBuckets[bucket];
    const k = sPos.length / 3, u0 = R.x / AT, u1 = (R.x + R.w) / AT, v0 = 1 - (R.y + R.h) / AT, v1 = 1 - R.y / AT;
    for (const [x, y, z] of [p0, p1, p2, p3]) sPos.push(x, y + base, z); sUv.push(u0, v0, u1, v0, u1, v1, u0, v1); for (let i = 0; i < 4; i++) sCol.push(gain, gain, gain); sIdx.push(k, k + 1, k + 2, k, k + 2, k + 3);
  }
  const fitText = (c, text, weight, face, maxW, maxH) => { let px = maxH; c.font = `${weight} ${px}px ${face}`; const w = c.measureText(text).width; if (w > maxW) px = Math.floor(px * maxW / w); c.font = `${weight} ${px}px ${face}`; return px; };

  const out = { group, nvidia: null, steps: null, tower: null, marquees: [], subways: [] };

  // =============================== the tower on the island ========================================
  const ots = level.lots.find((l) => l.custom === 'one_ts');
  if (ots) {
    base = ots.grade ?? 0;
    const dg = ots.diag, top = ots.towerH || 111, fp = [[ots.minX, ots.minZ], [dg.xN, ots.minZ], [dg.xS, ots.maxZ], [ots.minX, ots.maxZ]];
    const inset = (k) => { const c = [fp.reduce((a, p) => a + p[0], 0) / 4, fp.reduce((a, p) => a + p[1], 0) / 4]; return fp.map((p) => [p[0] + Math.sign(c[0] - p[0]) * k, p[1] + Math.sign(c[1] - p[1]) * k]); };
    prism('stone_granite', fp, (ots.footing ?? 0) - base, 0.9);                                   // plinth course
    prism('glass_storefront', inset(0.25), 0.9, 4.4);                     // the shop that fills the ground floor: glass, with the lit room seen through it
    prism('@shopglow', inset(1.7), 0.9, 4.3); prism('@shopdark', inset(0.4), 4.3, 4.4);
    {
      const fas = region(1500, 64, (c, w, h) => { c.fillStyle = '#0b0b0d'; c.fillRect(0, 0, w, h); c.fillStyle = '#ffe9c0'; c.textAlign = 'center'; c.textBaseline = 'middle'; fitText(c, 'SQUARE ONE DRUGS  ·  OPEN 24 HOURS  ·  SOUVENIRS  ·  SQUARE ONE DRUGS  ·  OPEN 24 HOURS', '700', SANS, w * 0.97, h * 0.6); c.fillText('SQUARE ONE DRUGS  ·  OPEN 24 HOURS  ·  SOUVENIRS  ·  SQUARE ONE DRUGS  ·  OPEN 24 HOURS', w / 2, h * 0.52); });
      // the room behind the glass: shelves of goods, drawn once and hung on the inner walls
      const shop = region(1400, 300, (c, w, h) => {
        c.fillStyle = '#efe6d2'; c.fillRect(0, 0, w, h); const q = r.fork('shelves');
        for (let row = 0; row < 4; row++) { const y = h * (0.1 + row * 0.22); c.fillStyle = '#3a3026'; c.fillRect(0, y + h * 0.17, w, h * 0.02);
          for (let x = 4; x < w - 10;) { const bw = q.range(8, 26), bh = h * q.range(0.08, 0.16); c.fillStyle = q.pick(['#d8362c', '#2f6fd8', '#f2c40e', '#2aa66a', '#f08a1c', '#8a4fd0', '#ffffff', '#1c1c20', '#e85aa0', '#3cc8d8']); c.fillRect(x, y + h * 0.17 - bh, bw, bh); x += bw + q.range(1, 5); } }
        c.fillStyle = 'rgba(255,240,200,.25)'; c.fillRect(0, 0, w, h * 0.06);
      });
      const xi = ots.minX + 1.68, ei = (z) => dg.xN + (dg.xS - dg.xN) * (z - ots.minZ) / (ots.maxZ - ots.minZ) - 1.68, za = ots.minZ + 2, zb = ots.maxZ - 1.72;
      sign(shop, [xi, 0.95, za], [xi, 0.95, zb], [xi, 4.25, zb], [xi, 4.25, za], 1.5);
      sign(shop, [ei(zb), 0.95, zb], [ei(za), 0.95, za], [ei(za), 4.25, za], [ei(zb), 4.25, zb], 1.5);
      sign(shop, [xi, 0.95, zb], [ei(zb), 0.95, zb], [ei(zb), 4.25, zb], [xi, 4.25, zb], 1.5);
      const xw = ots.minX - 0.03; sign(fas, [xw, 4.55, ots.minZ + 1], [xw, 4.55, ots.maxZ - 1], [xw, 5.45, ots.maxZ - 1], [xw, 5.45, ots.minZ + 1], 2.4);
      const e = (z) => dg.xN + (dg.xS - dg.xN) * (z - ots.minZ) / (ots.maxZ - ots.minZ) + 0.03; sign(fas, [e(ots.maxZ - 1), 4.55, ots.maxZ - 1], [e(ots.minZ + 1), 4.55, ots.minZ + 1], [e(ots.minZ + 1), 5.45, ots.minZ + 1], [e(ots.maxZ - 1), 5.45, ots.maxZ - 1], 2.4);
    }
    prism('metal_dark', fp, 4.4, 5.6);                                    // fascia band
    prism('concrete_panel', inset(0.15), 5.6, top);                       // the shaft (almost all of it behind screens)
    prism('metal_dark', inset(-0.15), top, top + 1.2);                    // parapet
    for (const [a, b2] of [[fp[0], fp[3]], [fp[1], fp[2]], [fp[3], fp[2]]]) { // mullions on the shop glass
      const len = Math.hypot(b2[0] - a[0], b2[1] - a[1]), n = Math.round(len / 3), yaw = Math.atan2(b2[0] - a[0], b2[1] - a[1]);
      for (let i = 0; i <= n; i++) obox('metal_painted_black', a[0] + (b2[0] - a[0]) * i / n, 0.9, 4.4, a[1] + (b2[1] - a[1]) * i / n, 0.36, 0.14, yaw);
    }
    // the ball on its pole at the north end of the roof
    const bx = (ots.minX + dg.xN) / 2, bz = ots.minZ + 3.2;
    put('metal_galvanized', new THREE.CylinderGeometry(0.22, 0.3, 24, 10).translate(bx, top + 13, bz));
    put('@ball', new THREE.SphereGeometry(1.85, 20, 14).translate(bx, top + 10.5, bz));
    light({ type: 'point', pos: [bx, top + 10.5, bz], color: 0xdfe8ff, intensity: 300, distance: 30, halo: true, haloSize: 5 });
    const n = 8, xd = (z) => dg.xN + (dg.xS - dg.xN) * (z - ots.minZ) / (ots.maxZ - ots.minZ);
    for (let i = 0; i < n; i++) { const z0 = ots.minZ + (ots.maxZ - ots.minZ) * i / n, z1 = ots.minZ + (ots.maxZ - ots.minZ) * (i + 1) / n; G.collision.addBox({ minX: ots.minX, maxX: Math.min(xd(z0), xd(z1)), minZ: z0, maxZ: z1, y0: ots.footing ?? 0, y1: base + top, tag: 'building', ref: ots }); }
    light({ type: 'point', pos: [bx, 3, ots.minZ - 3], color: 0xfff0d8, intensity: 260, distance: 16 });
    out.tower = { x: bx, z: (ots.minZ + ots.maxZ) / 2, top, northWidth: dg.xN - ots.minX, southWidth: dg.xS - ots.minX };
  }

  // =============================== the red steps ===================================================
  const RS = level.redSteps;
  if (RS) {
    base = G.gradeY((RS.minX + RS.maxX) / 2, RS.maxZ);
    const n = RS.steps, dz = (RS.maxZ - RS.minZ) / n, dy = RS.rise / n;
    for (let i = 0; i < n; i++) box('@redglass', RS.minX, RS.maxX, H + Math.max(0, i * dy - 0.5), H + (i + 1) * dy, RS.maxZ - (i + 1) * dz, RS.maxZ - i * dz);   // rising to the north
    // glass side walls and the handrails on them
    for (const x of [RS.minX, RS.maxX]) for (let i = 0; i < n; i += 3) box('glass_storefront', x - 0.03, x + 0.03, H + i * dy, H + (i + 3) * dy + 1.0, RS.maxZ - (i + 3) * dz, RS.maxZ - i * dz);
    // the booth under the high end: glass box, lit counters facing north, a glowing red soffit
    const bz0 = RS.minZ, bz1 = RS.minZ + 6.5, yTop = H + RS.rise - 0.5;
    box('@redglass', RS.minX, RS.maxX, yTop - 0.25, yTop, bz0 - 2.2, bz1);                                       // soffit and canopy over the queue
    box('@shopglow', RS.minX + 0.6, RS.maxX - 0.6, H + 1.0, H + 2.5, bz0 - 0.05, bz0 + 0.3);                      // the windows
    box('metal_dark', RS.minX + 0.3, RS.maxX - 0.3, H, H + 1.0, bz0 - 0.1, bz0 + 0.5); box('metal_dark', RS.minX + 0.3, RS.maxX - 0.3, H + 2.5, yTop - 0.25, bz0 - 0.1, bz0 + 0.5);
    for (let i = 0; i <= 7; i++) { const x = RS.minX + 0.6 + (RS.maxX - RS.minX - 1.2) * i / 7; box('metal_painted_black', x - 0.05, x + 0.05, H + 1.0, H + 2.5, bz0 - 0.12, bz0 + 0.32); }
    const tix = region(900, 150, (c, w, h) => { c.fillStyle = '#d0101a'; c.fillRect(0, 0, w, h); c.fillStyle = '#fff'; c.textAlign = 'center'; c.textBaseline = 'middle'; fitText(c, 'TIX  ·  SAME-DAY SEATS  ·  HALF PRICE', '900', HEAVY, w * 0.94, h * 0.6); c.fillText('TIX  ·  SAME-DAY SEATS  ·  HALF PRICE', w / 2, h / 2); });
    sign(tix, [RS.maxX - 0.4, H + 2.62, bz0 - 0.14], [RS.minX + 0.4, H + 2.62, bz0 - 0.14], [RS.minX + 0.4, H + 3.9, bz0 - 0.14], [RS.maxX - 0.4, H + 3.9, bz0 - 0.14], 3.2);
    for (let i = 0; i < 3; i++) { const z0 = RS.minZ + (RS.maxZ - RS.minZ) * i / 3, z1 = RS.minZ + (RS.maxZ - RS.minZ) * (i + 1) / 3; G.collision.addBox({ minX: RS.minX, maxX: RS.maxX, minZ: z0, maxZ: z1, y0: base, y1: base + H + RS.rise * (3 - i) / 3, tag: 'prop' }); }
    light({ type: 'point', pos: [(RS.minX + RS.maxX) / 2, H + 2.4, RS.maxZ + 3], color: 0xff3020, intensity: 520, distance: 22 });
    light({ type: 'point', pos: [(RS.minX + RS.maxX) / 2, H + 2.2, RS.minZ - 3], color: 0xffd0c0, intensity: 300, distance: 14 });
    // the statue in front of the steps: a figure before a tall stone cross
    const sx = (RS.minX + RS.maxX) / 2, sz = RS.maxZ + 13;
    box('stone_granite', sx - 1.3, sx + 1.3, H, H + 1.9, sz - 1.1, sz + 1.1); box('stone_granite', sx - 0.35, sx + 0.35, H + 1.9, H + 6.4, sz - 1.0, sz - 0.5); box('stone_granite', sx - 1.2, sx + 1.2, H + 4.6, H + 5.2, sz - 1.0, sz - 0.5);
    put('metal_dark', new THREE.CapsuleGeometry(0.42, 1.5, 4, 10).translate(sx, H + 3.1, sz + 0.1)); put('metal_dark', new THREE.SphereGeometry(0.26, 10, 8).translate(sx, H + 4.45, sz + 0.1));
    G.collision.addBox({ minX: sx - 1.3, maxX: sx + 1.3, minZ: sz - 1.1, maxZ: sz + 1.1, y0: base, y1: base + 4, tag: 'prop' });
    out.steps = { ...RS, top: H + RS.rise };
  }

  // =============================== the NVIDIA store ===============================================
  const nv = level.lots.find((l) => l.custom === 'nvidia');
  if (nv) {
    base = nv.grade ?? 0;
    const x0 = nv.minX, x1 = nv.maxX, z0 = nv.minZ, z1 = nv.maxZ, yC = 7.4, yT = nv.height, door = nv.door, dzc = door.z, G0 = H + 0.02;
    box('@shopfloor', x0, x1, 0, G0, z0, z1);
    box('@shopwall', x0, x1, G0, yC, z0, z0 + 0.3); box('@shopwall', x1 - 0.3, x1, G0, yC, z0, z1);                 // the two party walls
    box('metal_dark', x0 - 0.35, x1, yC, yT, z0, z1 + 0.35);                                                       // roof slab and black fascia
    box('@nvgreen', x0 - 0.37, x0 - 0.33, yC - 0.02, yC + 0.1, z0, z1 + 0.37); box('@nvgreen', x0 - 0.37, x1, yC - 0.02, yC + 0.1, z1 + 0.33, z1 + 0.37);   // a green line under it
    for (let i = 0; i < 7; i++) for (let j = 0; j < 9; j++) box('@shoplamp', x0 + 1.4 + i * 3.2, x0 + 3.6 + i * 3.2, yC - 0.06, yC - 0.01, z0 + 1.2 + j * 3.1, z0 + 3.4 + j * 3.1);   // ceiling panels
    // glazing: west (the avenue) and south (46th St), with the doorway in the west wall
    const dw = 1.4, mull = (x, z, yaw, y0 = G0, y1 = yC) => obox('metal_painted_black', x, y0, y1, z, 0.1, 0.2, yaw);
    box('glass_storefront', x0 + 0.02, x0 + 0.06, G0, yC, z0, dzc - dw); box('glass_storefront', x0 + 0.02, x0 + 0.06, G0, yC, dzc + dw, z1); box('glass_storefront', x0 + 0.02, x0 + 0.06, 3.0, yC, dzc - dw, dzc + dw);
    box('glass_storefront', x0, x1, G0, yC, z1 - 0.06, z1 - 0.02);
    for (let z = z0; z <= z1 + 0.01; z += (z1 - z0) / 10) if (Math.abs(z - dzc) > dw + 0.3) mull(x0 + 0.04, z, 0);
    for (let x = x0; x <= x1 + 0.01; x += (x1 - x0) / 8) mull(x, z1 - 0.04, Math.PI / 2);
    box('metal_painted_black', x0, x0 + 0.12, 3.9, 4.02, z0, z1); box('metal_painted_black', x0, x1, 3.9, 4.02, z1 - 0.12, z1); box('metal_painted_black', x0 - 0.02, x0 + 0.14, G0, G0 + 0.24, z0, dzc - dw);
    box('metal_painted_black', x0 - 0.02, x0 + 0.14, G0, G0 + 0.24, dzc + dw, z1); box('metal_painted_black', x0, x1, G0, G0 + 0.24, z1 - 0.14, z1 + 0.02);
    // the door: a black portal standing out from the glass, two glass leaves with long steel pulls
    for (const s of [-1, 1]) box('metal_painted_black', x0 - 0.45, x0 + 0.2, G0, 3.0, dzc + s * dw - 0.11, dzc + s * dw + 0.11);
    box('metal_painted_black', x0 - 0.45, x0 + 0.2, 2.8, 3.1, dzc - dw - 0.11, dzc + dw + 0.11);
    for (const s of [-1, 1]) { box('glass_storefront', x0 - 0.06, x0 - 0.02, G0 + 0.05, 2.8, dzc + s * 0.03, dzc + s * (dw - 0.12)); box('chrome', x0 - 0.16, x0 - 0.12, G0 + 0.9, G0 + 1.9, dzc + s * 0.2 - 0.02, dzc + s * 0.2 + 0.02); }
    box('rubber', x0 - 2.0, x0 - 0.5, H, H + 0.012, dzc - 1.3, dzc + 1.3);                                           // mat
    // inside: tables with boxed product, a counter, and a video wall across the back
    for (const tx of [x0 + 5, x0 + 11, x0 + 17]) for (const tz of [z0 + 5, z0 + 11.5, z0 + 18, z0 + 24.5]) {
      box('@shoptable', tx - 1.3, tx + 1.3, G0, G0 + 0.92, tz - 0.6, tz + 0.6);
      for (let k = -1; k <= 1; k++) box(k ? '@nvgreen' : 'plastic_black', tx + k * 0.75 - 0.22, tx + k * 0.75 + 0.22, G0 + 0.92, G0 + 1.3, tz - 0.16, tz + 0.16);
    }
    box('@shoptable', x1 - 3.4, x1 - 2.4, G0, G0 + 1.05, z0 + 3, z0 + 12);
    const wall = region(1700, 420, (c, w, h) => {
      c.fillStyle = '#020502'; c.fillRect(0, 0, w, h);
      c.strokeStyle = 'rgba(118,185,0,.45)'; c.lineWidth = 3; for (let i = 0; i < 24; i++) { c.beginPath(); for (let x = 0; x <= w; x += 20) c.lineTo(x, h * 0.5 + Math.sin(x * 0.006 + i * 0.5) * h * (0.08 + i * 0.016) + (i - 12) * 7); c.stroke(); }
      c.fillStyle = 'rgba(0,0,0,.72)'; c.fillRect(w * 0.03, h * 0.14, w * 0.5, h * 0.72);
      drawNvLogo(c, w * 0.04, h * 0.14, w * 0.48, h * 0.72, NV_GREEN, '#000000', '#ffffff');
      c.fillStyle = '#ffffff'; c.textAlign = 'center'; c.textBaseline = 'middle'; fitText(c, 'THE MORE YOU BUY,', 'italic 900', SANS, w * 0.4, h * 0.17); c.fillText('THE MORE YOU BUY,', w * 0.77, h * 0.36);
      c.fillStyle = NV_GREEN; fitText(c, 'THE MORE YOU SAVE', 'italic 900', SANS, w * 0.4, h * 0.17); c.fillText('THE MORE YOU SAVE', w * 0.77, h * 0.56);
      c.fillStyle = '#b8e860'; fitText(c, 'GRAPHICS  ·  A.I.  ·  LEATHER JACKETS', '700', SANS, w * 0.36, h * 0.07); c.fillText('GRAPHICS  ·  A.I.  ·  LEATHER JACKETS', w * 0.77, h * 0.76);
    });
    sign(wall, [x1 - 0.32, 1.1, z0 + 1.5], [x1 - 0.32, 1.1, z1 - 1.5], [x1 - 0.32, 6.9, z1 - 1.5], [x1 - 0.32, 6.9, z0 + 1.5], 2.8, 'nv');
    // the name: the whole fascia in brand green with the mark in black, on both street faces
    const fascia = region(1900, 118, (c, w, h) => { c.fillStyle = NV_GREEN; c.fillRect(0, 0, w, h); for (const q of [0.18, 0.5, 0.82]) drawNvLogo(c, w * (q - 0.15), 0, w * 0.3, h, '#000000', NV_GREEN, '#000000'); });
    sign(fascia, [x0 - 0.37, yC + 0.12, z0], [x0 - 0.37, yC + 0.12, z1 + 0.35], [x0 - 0.37, yT, z1 + 0.35], [x0 - 0.37, yT, z0], 2.7, 'nv');
    sign(fascia, [x0 - 0.35, yC + 0.12, z1 + 0.37], [x1, yC + 0.12, z1 + 0.37], [x1, yT, z1 + 0.37], [x0 - 0.35, yT, z1 + 0.37], 2.7, 'nv');
    // (the blades that stand out over the pavement at each end are screens: level.screens, drawn by src/world/billboards)
    for (const bz of [z0 + 0.55, z1 + 0.05]) box('metal_dark', x0 - 0.3, x0 + 0.5, yT, 58.2, bz - 0.3, bz + 0.3);
    box('metal_dark', x0 + 2.2, x0 + 2.6, yT, 35.3, z0 + 2.3, z1 - 2.3);   // the rooftop sign's frame (its screen: level.screens)
    G.collision.addBox({ minX: x0, maxX: x1, minZ: z0, maxZ: z1, y0: nv.footing ?? 0, y1: base + yT, tag: 'building', ref: nv });
    // three pooled lights, as before: the room, and brand green on the pavement outside the door and at the corner
    light({ type: 'point', pos: [x0 + 8, 5.2, (z0 + z1) / 2], color: 0xe2ffd0, intensity: 1000, distance: 30 });
    for (const lz of [dzc - 3, z1 - 3]) light({ type: 'point', pos: [x0 - 2.2, 3.2, lz], color: 0xeaffdc, intensity: 200, distance: 9 });   // (the brand green on the pavement in front of the doors, a few metres: it was 1100 over 22 m and flooded the street)
    out.nvidia = { door: new THREE.Vector3(x0 - 0.5, H + base, dzc), inside: new THREE.Vector3(x0 + 3, H + base, dzc), doorWidth: dw * 2, lot: nv, signs: null };
  }

  // =============================== theatre marquees ===============================================
  {
    const cand = level.lots.filter((l) => l.marquee && (l.fronts[0] === 'N' || l.fronts[0] === 'S') && Math.abs((l.minX + l.maxX) / 2) < 215)
      .sort((a, b) => Math.abs((a.minX + a.maxX) / 2) - Math.abs((b.minX + b.maxX) / 2)).slice(0, 10);
    cand.forEach((lot, i) => {
      base = lot.grade ?? 0;
      const L = faceLine(lot, lot.fronts[0]), w = Math.min(13, L.len - 8), u0 = (L.len - w) / 2, u1 = u0 + w, dp = 3.0, y0 = 4.15, y1 = 5.2;
      const P = (u, y, d) => [L.ox + u * L.rx + d * L.nx, y, L.oz + u * L.rz + d * L.nz], yaw = Math.atan2(L.nx, L.nz);
      const c = P((u0 + u1) / 2, 0, dp / 2);
      obox('metal_dark', c[0], y0, y1, c[2], w, dp, yaw);
      const ud = P((u0 + u1) / 2, 0, dp / 2); obox('@bulbs', ud[0], y0 - 0.04, y0, ud[2], w - 0.3, dp - 0.3, yaw);
      const title = SHOWS[(i * 5 + 3) % SHOWS.length], th = THEATRES[i % THEATRES.length], warm = ['#ffe9b0', '#ffd0e8', '#d8f0ff', '#fff'][i % 4];
      const face = region(760, 62, (cc, cw, ch) => { cc.fillStyle = '#fff6dc'; cc.fillRect(0, 0, cw, ch); cc.fillStyle = '#16100a'; cc.textAlign = 'center'; cc.textBaseline = 'middle'; fitText(cc, title, '900', HEAVY, cw * 0.92, ch * 0.72); cc.fillText(title, cw / 2, ch * 0.54); });
      sign(face, P(u0 + 0.15, y0 + 0.08, dp + 0.02), P(u1 - 0.15, y0 + 0.08, dp + 0.02), P(u1 - 0.15, y1 - 0.08, dp + 0.02), P(u0 + 0.15, y1 - 0.08, dp + 0.02), 2.6);
      const side = region(220, 62, (cc, cw, ch) => { cc.fillStyle = '#fff6dc'; cc.fillRect(0, 0, cw, ch); cc.fillStyle = '#b01018'; cc.textAlign = 'center'; cc.textBaseline = 'middle'; fitText(cc, 'TONIGHT 8', '900', HEAVY, cw * 0.86, ch * 0.66); cc.fillText('TONIGHT 8', cw / 2, ch * 0.54); });
      sign(side, P(u1 + 0.02, y0 + 0.08, dp - 0.1), P(u1 + 0.02, y0 + 0.08, 0.1), P(u1 + 0.02, y1 - 0.08, 0.1), P(u1 + 0.02, y1 - 0.08, dp - 0.1), 2.4);
      sign(side, P(u0 - 0.02, y0 + 0.08, 0.1), P(u0 - 0.02, y0 + 0.08, dp - 0.1), P(u0 - 0.02, y1 - 0.08, dp - 0.1), P(u0 - 0.02, y1 - 0.08, 0.1), 2.4);
      // the theatre's name on a blade above, read from both ways along the street
      const bh = 8.5, bw = 1.5, bu = u0 + 0.4, by0 = y1 + 0.6;
      const blade = region(96, 540, (cc, cw, ch) => { cc.fillStyle = '#0c0608'; cc.fillRect(0, 0, cw, ch); cc.strokeStyle = warm; cc.lineWidth = 5; cc.strokeRect(5, 5, cw - 10, ch - 10); cc.fillStyle = warm; cc.textAlign = 'center'; cc.textBaseline = 'middle'; const name = th.replace(' ', ''); const px = Math.min(cw * 0.7, (ch - 40) / name.length * 0.95); cc.font = `700 ${px}px ${SERIF}`; [...name].forEach((chr, k) => cc.fillText(chr, cw / 2, 28 + (k + 0.5) * (ch - 50) / name.length)); });
      const bc = P(bu, 0, bw / 2 + 0.25); obox('metal_dark', bc[0], by0, by0 + bh, bc[2], 0.24, bw, yaw);
      sign(blade, P(bu + 0.13, by0, bw + 0.25), P(bu + 0.13, by0, 0.25), P(bu + 0.13, by0 + bh, 0.25), P(bu + 0.13, by0 + bh, bw + 0.25), 2.8);
      sign(blade, P(bu - 0.13, by0, 0.25), P(bu - 0.13, by0, bw + 0.25), P(bu - 0.13, by0 + bh, bw + 0.25), P(bu - 0.13, by0 + bh, 0.25), 2.8);
      const lp = P((u0 + u1) / 2, y0 - 0.5, dp * 0.55); light({ type: 'point', pos: lp, color: 0xffdca8, intensity: 240, distance: 11 });
      out.marquees.push({ x: c[0], z: c[2], title, theatre: th, lot: lot.id });
    });
  }

  // =============================== subway entrances and plaza benches ============================
  const life = level.life || {};
  for (const s of life.subways || []) {
    base = G.gradeY(s.x, s.z);
    // a stair down through the sidewalk: rail on three sides, open at the end the heading points away from, a globe lamp each side of the mouth
    const sn = Math.sin(s.heading), cs = Math.cos(s.heading), W2 = 0.95, L2 = 2.7, to = (lx, lz) => [s.x + lx * cs + lz * sn, s.z - lx * sn + lz * cs];
    obox('@void', s.x, H - 0.02, H + 0.012, s.z, W2 * 2, L2 * 2, s.heading);
    for (let k = 0; k < 6; k++) { const p = to(0, L2 - 0.45 - k * 0.9); obox('concrete_dirty', p[0], H - 0.25 - k * 0.2, H - 0.05 - k * 0.2 + 0.2, p[1], W2 * 2 - 0.1, 0.9, s.heading); }
    for (const sd of [-1, 1]) { const p = to(sd * W2, 0); obox('metal_painted_green', p[0], H, H + 1.1, p[1], 0.08, L2 * 2, s.heading); G.collision.addBox({ minX: p[0] - (Math.abs(cs) * 0.1 + Math.abs(sn) * L2), maxX: p[0] + (Math.abs(cs) * 0.1 + Math.abs(sn) * L2), minZ: p[1] - (Math.abs(sn) * 0.1 + Math.abs(cs) * L2), maxZ: p[1] + (Math.abs(sn) * 0.1 + Math.abs(cs) * L2), y0: base, y1: base + 1.3, tag: 'prop' }); }
    { const p = to(0, -L2); obox('metal_painted_green', p[0], H, H + 1.1, p[1], W2 * 2, 0.08, s.heading); G.collision.addBox({ minX: p[0] - (Math.abs(cs) * W2 + Math.abs(sn) * 0.1), maxX: p[0] + (Math.abs(cs) * W2 + Math.abs(sn) * 0.1), minZ: p[1] - (Math.abs(sn) * W2 + Math.abs(cs) * 0.1), maxZ: p[1] + (Math.abs(sn) * W2 + Math.abs(cs) * 0.1), y0: base, y1: base + 1.3, tag: 'prop' }); }
    for (const sd of [-1, 1]) {
      const p = to(sd * W2, L2); put('metal_painted_green', new THREE.CylinderGeometry(0.06, 0.08, 2.9, 8).translate(p[0], H + 1.45, p[1])); put(sd < 0 ? '@globe_g' : '@globe_w', new THREE.SphereGeometry(0.24, 12, 9).translate(p[0], H + 3.05, p[1]));
      G.collision.addCircle({ x: p[0], z: p[1], r: 0.1, y0: base, y1: base + 3, tag: 'pole' });
    }
    const sg = region(360, 90, (c, w, h) => { c.fillStyle = '#0a0a0a'; c.fillRect(0, 0, w, h); c.fillStyle = '#fff'; c.textAlign = 'left'; c.textBaseline = 'middle'; fitText(c, s.name || 'SUBWAY', '700', SANS, w * 0.6, h * 0.5); c.fillText(s.name || 'SUBWAY', h * 0.2, h / 2); ['#e03a2c', '#f2c40e', '#2f6fd8'].forEach((col, k) => { c.fillStyle = col; c.beginPath(); c.arc(w - h * 0.42 - k * h * 0.6, h / 2, h * 0.24, 0, 6.3); c.fill(); }); });
    const a = to(-W2, -L2 - 0.06), b2 = to(W2, -L2 - 0.06);
    sign(sg, [b2[0], H + 1.2, b2[1]], [a[0], H + 1.2, a[1]], [a[0], H + 1.68, a[1]], [b2[0], H + 1.68, b2[1]], 1.6);
    const m = to(0, L2 + 0.4); light({ type: 'point', pos: [m[0], H + 2.9, m[1]], color: 0xa8ffc0, intensity: 90, distance: 8 });
    out.subways.push({ x: s.x, z: s.z });
  }
  for (const bn of life.benches || []) {
    base = G.gradeY(bn.x, bn.z);
    obox('stone_granite', bn.x, H, H + 0.52, bn.z, 0.62, bn.len, bn.heading || 0);
    const sn = Math.abs(Math.sin(bn.heading || 0)), cs = Math.abs(Math.cos(bn.heading || 0)), hx = (cs * 0.62 + sn * bn.len) / 2, hz = (sn * 0.62 + cs * bn.len) / 2;
    G.collision.addBox({ minX: bn.x - hx, maxX: bn.x + hx, minZ: bn.z - hz, maxZ: bn.z + hz, y0: base, y1: base + H + 0.52, tag: 'prop' });   // (the stone's own top, so a jump lands on it, not above it)
  }

  // ---- materials and meshes ---------------------------------------------------------------------
  const lit = (hex, k, o = {}) => new THREE.MeshStandardMaterial({ color: o.color ?? hex, emissive: hex, emissiveIntensity: k, roughness: o.rough ?? 0.5, metalness: 0 });
  custom.set('@redglass', lit(0xff1a10, 1.5, { color: 0x8a0a08, rough: 0.2 }));
  custom.set('@shopglow', lit(0xffe0b4, 1.1, { color: 0xb4aea2 }));
  custom.set('@shopdark', new THREE.MeshStandardMaterial({ color: 0x18181a, roughness: 0.8 }));
  custom.set('@shopfloor', lit(0xdfe4e0, 0.5, { rough: 0.25 }));
  custom.set('@shopwall', lit(0xe6ece4, 0.9));
  custom.set('@shoptable', lit(0xf2f2ee, 0.85, { rough: 0.35 }));
  custom.set('@shoplamp', lit(0xf4fff0, 4.0));
  custom.set('@nvgreen', lit(0x76ff1a, 3.2, { color: 0x3a8a00 }));
  custom.set('@bulbs', lit(0xffd9a0, 3.0));
  custom.set('@ball', lit(0xe8f0ff, 3.4));
  custom.set('@globe_g', lit(0x40ff80, 3.0)); custom.set('@globe_w', lit(0xfff4e0, 3.0));
  custom.set('@void', new THREE.MeshBasicMaterial({ color: 0x020202 }));
  // lit things keep their own light by day (dimmer, since a red glass stair in the sun is not a lamp)
  const emission = new Map(); for (const [k, m] of custom) if (m.emissiveIntensity) emission.set(m, m.emissiveIntensity);
  G.tod?.on((p) => { const day = Math.min(1, (p.sky?.gain ?? 0.3) / 1.9); for (const [m, e] of emission) m.emissiveIntensity = e * (1 - 0.72 * day); }, 'landmarks');
  for (const [key, list] of parts) {
    const m = key[0] === '@' ? custom.get(key) : G.mats.get(key); if (!m) { console.warn('[landmarks] no material ' + key); continue; }
    const mesh = new THREE.Mesh(mergeGeometries(list.map((g) => (g.index ? g : g)), false), m);
    mesh.name = 'landmark:' + key; mesh.castShadow = !/^@|glass/.test(key); mesh.receiveShadow = true; mesh.matrixAutoUpdate = false; if (key.startsWith('glass')) mesh.renderOrder = 2;
    group.add(mesh);
  }
  {
    const tex = new THREE.CanvasTexture(cv); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8; tex.name = 'landmark_signs';
    const sm = new THREE.MeshBasicMaterial({ map: tex, vertexColors: true, side: THREE.DoubleSide }); sm.name = 'landmark_signs';
    // lit at night; by day a sign is just a printed panel in the sun
    // the store's signs have their own copy, drawn at under half strength in the wet-road mirror: a whole lit green fascia
    // across the avenue otherwise lays a vivid green patch on the road at the player's feet
    const nvm = sm.clone(); nvm.name = 'landmark_signs_nv'; let signK = 1;
    G.tod?.on((p) => { signK = Math.max(p.glow?.signs ?? 1, 0.35 + 0.65 * Math.min(1, (p.sky?.gain ?? 0.3) / 1.9)); sm.color.setScalar(signK); nvm.color.setScalar(signK); }, 'landmark signs');
    const nvMirror = () => { const d = out.nvidia ? G.camera.position.distanceTo(out.nvidia.door) : 99; nvm.color.setScalar(signK); void d; };   // (wave 3: no longer dimmed in the wet-road mirror near the store; the road's Fresnel and ceiling handle it)
    for (const [name, b] of Object.entries(sBuckets)) {
      if (!b.sIdx.length) continue;
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute(b.sPos, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(b.sUv, 2)); g.setAttribute('color', new THREE.Float32BufferAttribute(b.sCol, 3)); g.setIndex(b.sIdx); g.computeBoundingSphere();
      const mesh = new THREE.Mesh(g, name === 'nv' ? nvm : sm); if (name === 'nv') mesh.onBeforeRender = nvMirror; mesh.name = name === 'main' ? 'landmark_signs' : 'landmark_signs_' + name; mesh.matrixAutoUpdate = false; group.add(mesh);
      if (name === 'nv' && out.nvidia) out.nvidia.signs = mesh;
    }
  }
  addPortAuthority(G, group);
  addElevatedRoadways(G, group);
  G.scene.add(group);
  return out;
}
