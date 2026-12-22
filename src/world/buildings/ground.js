import { makeRng } from '../../core/util.js';
// Ground floors: shopfronts with lit interiors, lobbies, garages, plain street walls, service
// (alley) walls, and the hero corner store. Everything is built per "unit" along a face.
import * as THREE from 'three';
import { GROUND_H } from './styles.js';
import { frameBars } from './facade.js';

const TOP = 3.3, FAS = 4.05, GD = -0.17;
const EXTRA_NAMES = ['SUNRISE NAILS', 'HARBOR LOANS', 'GOLDEN WOK', 'COPPER KETTLE', 'ATLAS TRAVEL', 'JADE GARDEN', 'NORTHSIDE HARDWARE', 'LUCKY STAR DELI', 'PRISM OPTICAL',
  'RIVERBEND REALTY', 'MAPLE DRY CLEANERS', 'CITY NEWS & SMOKE', 'TWO BROTHERS SHOE REPAIR', 'VELVET ROOM', 'QUICK COPY PRINT', 'EASTSIDE VACUUM', 'MOON PALACE', 'STAR DISCOUNT',
  'UNION CHECK CASHING', 'OLIVE & THYME', 'RED DOOR THRIFT', 'KEYS CUT HERE', 'PIONEER FURNITURE', 'SILVER SPOON BAKERY', 'DOMINO BILLIARDS', 'WESTGATE LIQUOR', 'PAPER LANTERN TEA', 'CRESCENT JEWELERS'];
const WARM = [1.12, 0.86, 0.58], WW = [1.05, 0.95, 0.8], COOL = [0.84, 0.97, 1.1];
const THEMES = [
  [/PAWN/, { back: 'pawn', floor: 'wood', ceil: 'tube', gondola: false, counter: true, cases: true, T: [0.98, 0.84, 0.64], light: 0xffd9a8, spillK: 1.6 }],
  [/LOANS|JEWEL|CHECK/, { back: 'market', floor: 'wood', ceil: 'tube', gondola: false, counter: true, T: WW, light: 0xffe6c4 }],
  [/LAUNDRY|CLEANERS/, { back: 'laundry', floor: 'tile', ceil: 'tube', counter: false, T: COOL, light: 0xd8ecff }],
  [/NOODLE|DINER|PIZZA|CAFE|RYE|WOK|GARDEN|KETTLE|PALACE|OLIVE|BAKERY|TEA|ROOM|BILLIARDS/, { back: 'bar', floor: 'checker', ceil: 'spots', tables: true, T: WARM, light: 0xffc88a, neon: ['OPEN', 'PIZZA', 'NOODLES', 'COFFEE', 'BAR'] }],
  [/RECORDS|BOOKS|NEWS|COPY|THRIFT/, { back: 'books', floor: 'wood', ceil: 'spots', gondola: true, low: true, T: WARM, light: 0xffd2a0 }],
  [/TAILOR|FLOWERS|NAILS|SHOE|FURNITURE/, { back: 'clothes', floor: 'wood', ceil: 'panel', counter: true, T: WW, light: 0xffe2c0 }],
  [/BARBER|TATTOO|GYM|TRAVEL|REALTY|OPTICAL|KEYS/, { back: 'generic', floor: 'checker', ceil: 'panel', counter: true, T: WW, light: 0xfff0dc, neon: ['OPEN', 'TATTOO'] }],
  [/BANK|HOTEL|THEATRE/, { back: 'lobby', floor: 'terrazzo', ceil: 'spots', desk: true, T: WARM, light: 0xffd2a0 }],
  [/PHARMACY/, { back: 'pharmacy', floor: 'tile', ceil: 'panel', gondola: true, counter: true, T: COOL, light: 0xe2f0ff }],
  [/LIQUOR|DELI|MARKET|DISCOUNT/, { back: 'fridge', floor: 'tile', ceil: 'tube', gondola: true, counter: true, T: COOL, light: 0xe6f1ff, neon: ['OPEN', 'COLD BEER', 'LOTTO', 'ATM'] }],
  [/./, { back: 'market', floor: 'tile', ceil: 'tube', gondola: true, counter: true, T: COOL, light: 0xdcecff }],
];

export function wallWithOpenings(F, key, a, b, y0, y1, ops, d = 0) {
  const s = ops.slice().sort((p, q) => p.u0 - q.u0); let u = a;
  for (const o of s) {
    if (o.u0 > u + 1e-3) F.faceD(key, d, u, o.u0, y0, y1);
    if (o.y0 > y0 + 1e-3) F.faceD(key, d, o.u0, o.u1, y0, o.y0);
    if (o.y1 < y1 - 1e-3) F.faceD(key, d, o.u0, o.u1, o.y1, y1);
    u = o.u1;
  }
  if (u < b - 1e-3) F.faceD(key, d, u, b, y0, y1);
}

export function makeGround(ctx) {
  const { G, r, lot, P, lod, atl, state } = ctx;
  // one look per shop name and kind (lit or painted): its own seeded choice of lit box, neon or letters, palette, font
  const brandSign = (name, bright) => { const seed = [...(name + (bright ? '*' : ''))].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 7); const rr = () => makeRng(seed);
    return { key: 'brand|' + name + '|' + (bright ? 1 : 0), type: bright ? ['lit', 'neon', 'channel', 'lit'][seed % 4] : 'goose', rr }; };
  // The extra shop names on a lot start from its own id, not from a counter run across the whole level: adding or
  // dropping a district (src/data/city.js) leaves every other lot's names as they were (previously one
  // counter ran across all lots in order, and the city's dropped strip west of 8th Ave reshuffled Times Square).
  let extraI = [...String(lot.id)].reduce((h, ch) => (h * 31 + ch.charCodeAt(0)) >>> 0, 17);
  const I = atl.interior;
  const light = (o) => { const h = G.render?.addLight ? G.render.addLight(o) : null; if (h) state.lights.push(h); return h; };

  // A strip lying on the street outside the wall, y above the real grade there rather than on the building's
  // floor datum. Cut along the wall so it follows the same half-cell drape as the pavement.
  function lay(F, key, y, u0, u1, d0, d1, v0, v1, each) {
    const R = F.raw(), n = G.terrain ? Math.ceil((u1 - u0) / (G.terrain.cellM / 2)) : 1;
    const point = (u, d) => [u, y + G.gradeY(F.wx(u, d), F.wz(u, d)) - F.B.grade, d];
    for (let i = 0; i < n; i++) {
      const lo = u0 + (u1 - u0) * i / n, hi = u0 + (u1 - u0) * (i + 1) / n;
      R.quad(key, point(lo, d1), point(hi, d1), point(hi, d0), point(lo, d0), [0, 1, 0], [i / n, v0, (i + 1) / n, v1]);
      each?.();
    }
  }

  // Light thrown out through the glass onto the pavement and the road beyond the kerb (additive decal; costs no light slot).
  const _sc = new THREE.Color(), _sg = new THREE.Color();
  function spill(F, a, b, hex, k, glow) {
    if (!(F.gy > 0) || k <= 0) return;
    const swk = F.sidewalk ?? (Math.abs(Math.abs(F.oz) - 14) < 0.01 && F.rz === 0 ? 5 : 4), tot = swk + 4.2;
    _sc.set(hex); if (glow) { _sg.set(glow); _sc.lerp(_sg, 0.28); }
    const cr = _sc.r * k, cg = _sc.g * k, cb = _sc.b * k;
    const strip = (y, d0, d1, v0, v1, gain) => lay(F, '@spill', y, a - 0.5, b + 0.5, d0, d1, v0, v1, () => F.tint('@spill', cr * gain, cg * gain, cb * gain));
    strip(F.gy + 0.016, 0.03, swk - 0.03, swk / tot, 0, 1);
    strip(0.022, swk + 0.03, tot, 1, swk / tot, 0.75);
  }

  // ---- lit interior room behind a shopfront ----------------------------------------------------
  function tiles(F, y, a, b, dNear, dFar, c, sign, cn, cf) {
    for (let u = a; u < b - 0.01; u += 4) for (let d = dNear; d > dFar + 0.01; d -= 4) {
      const u1 = Math.min(b, u + 4), dd = Math.max(dFar, d - 4), fu = (u1 - u) / 4, fd = (d - dd) / 4;
      F.faceY('@int', y, u, u1, dd, d, sign, [c[0], c[1], c[0] + (c[2] - c[0]) * fu, c[1] + (c[3] - c[1]) * fd]);
      const t0 = (dNear - d) / (dNear - dFar), t1 = (dNear - dd) / (dNear - dFar);
      const n = cn.map((v, i) => v + (cf[i] - v) * t0), f = cn.map((v, i) => v + (cf[i] - v) * t1);
      if (sign > 0) F.tint('@int', n[0], n[1], n[2], f[0], f[1], f[2]); else F.tint('@int', f[0], f[1], f[2], n[0], n[1], n[2]);
    }
  }
  function ibox(F, u0, u1, y0, y1, d0, d1, uvSide, uvFront, T, k = 1) {
    F.faceU('@int', u0, y0, y1, d0, d1, -1, uvSide); F.tint('@int', T[0] * k * 0.6, T[1] * k * 0.6, T[2] * k * 0.6, T[0] * k, T[1] * k, T[2] * k);
    F.faceU('@int', u1, y0, y1, d0, d1, 1, uvSide); F.tint('@int', T[0] * k * 0.6, T[1] * k * 0.6, T[2] * k * 0.6, T[0] * k, T[1] * k, T[2] * k);
    F.faceD('@int', d1, u0, u1, y0, y1, 1, uvFront); F.tint('@int', T[0] * k * 0.5, T[1] * k * 0.5, T[2] * k * 0.5, T[0] * k * 0.85, T[1] * k * 0.85, T[2] * k * 0.85);
    F.faceY('@int', y1, u0, u1, d0, d1, 1, I.wall); F.tint('@int', T[0] * k * 0.5, T[1] * k * 0.5, T[2] * k * 0.5);
  }
  function room(F, a, b, depth, th, k, o = {}) {
    const gy = F.gy, ceil = 3.55, dn = -0.27, df = -depth, T = th.T.map((v) => v * k);
    { const bk = o.back || th.back, c = I.backs[bk], tw = bk === 'lobby' ? b - a : 6.4;
      for (let u = a; u < b - 0.01; u += tw) { const u1 = Math.min(b, u + tw), f = (u1 - u) / tw; F.faceD('@int', df, u, u1, gy, ceil, 1, [c[0], c[1], c[0] + (c[2] - c[0]) * f, c[3]]); F.tint('@int', T[0] * 0.8, T[1] * 0.8, T[2] * 0.8, T[0] * 1.05, T[1] * 1.05, T[2] * 1.05); } }
    tiles(F, gy + 0.006, a, b, dn, df, I.floors[th.floor], 1, T.map((v) => v * 0.42), T.map((v) => v * 0.8));
    tiles(F, ceil, a, b, dn, df, I.ceils[th.ceil], -1, T.map((v) => v * 1.0), T.map((v) => v * 1.0));
    const sideC = th.gondola || th.back === 'pawn' || th.back === 'books' || th.back === 'pharmacy' || th.back === 'lobby' || th.back === 'generic' ? I.backs[th.back === 'fridge' ? 'market' : th.back] : I.wall, sf = Math.min(1, (depth - 0.27) / 6.4), sUv = [sideC[0], sideC[1], sideC[0] + (sideC[2] - sideC[0]) * sf, sideC[3]];
    if (!o.openL) { F.faceU('@int', a, gy, ceil, df, dn, 1, sUv); F.tint('@int', T[0] * 0.55, T[1] * 0.55, T[2] * 0.55, T[0] * 0.9, T[1] * 0.9, T[2] * 0.9); }
    if (!o.openR) { F.faceU('@int', b, gy, ceil, df, dn, -1, sUv); F.tint('@int', T[0] * 0.55, T[1] * 0.55, T[2] * 0.55, T[0] * 0.9, T[1] * 0.9, T[2] * 0.9); }
    // header above the glass line, so the room is closed behind the fascia
    F.faceD('@int', dn, a, b, TOP, ceil, -1, I.dark); F.tint('@int', 0.3, 0.3, 0.3);
    // light fittings hanging under the ceiling: the bright lines you always see through a shop window
    if (k > 0.5) {
      const L3 = [4.2 * th.T[0], 4.2 * th.T[1], 4.2 * th.T[2]];
      if (th.ceil === 'tube') { for (let u = a + 1.2; u < b - 1.2; u += 2.4) for (let d = dn - 0.9; d > df + 0.6; d -= 2.1) ibox(F, u - 0.6, u + 0.6, ceil - 0.2, ceil - 0.14, d - 0.07, d + 0.07, I.lamp, I.lamp, L3, 1); }
      else if (th.ceil === 'panel') { for (let u = a + 1.3; u < b - 1.0; u += 2.6) for (let d = dn - 1.0; d > df + 0.8; d -= 2.4) ibox(F, u - 0.3, u + 0.3, ceil - 0.06, ceil - 0.02, d - 0.6, d + 0.6, I.lamp, I.lamp, L3, 1); }
      else { for (let u = a + 1.1; u < b - 0.9; u += 2.0) { const d = dn - 1.0 - ((u * 7.3) % 1) * Math.max(0.5, depth - 2.6); ibox(F, u - 0.012, u + 0.012, ceil - 0.9, ceil, d - 0.012, d + 0.012, I.dark, I.dark, th.T, 0.6); ibox(F, u - 0.085, u + 0.085, ceil - 1.02, ceil - 0.9, d - 0.085, d + 0.085, I.lamp, I.lamp, [5.0, 3.3, 1.7], 1); } }
    }
    const doorC = o.doorC ?? -99;
    const hsh = (n) => { const s = Math.sin(n * 12.9898 + a * 3.17) * 43758.5453; return s - Math.floor(s); };
    const subUv = (c, x0, y0, x1, y1) => [c[0] + (c[2] - c[0]) * x0, c[3] - (c[3] - c[1]) * y1, c[0] + (c[2] - c[0]) * x1, c[3] - (c[3] - c[1]) * y0];
    const cu = doorC > -50 ? (doorC > (a + b) / 2 ? doorC - 4.6 : doorC + 1.4) : a + 0.8;
    const c0 = Math.max(a + 0.3, Math.min(b - 3.5, cu)), rich = lod === 0 && k > 0.5 && depth > 4.5;
    // a sign hanging from the ceiling on two wires
    const hangSign = (u, d, uv, w = 1.5) => {
      for (const s of [-1, 1]) ibox(F, u + s * w * 0.4 - 0.006, u + s * w * 0.4 + 0.006, ceil - 0.62, ceil, d - 0.006, d + 0.006, I.dark, I.dark, T, 0.5);
      ibox(F, u - w / 2, u + w / 2, ceil - 1.05, ceil - 0.62, d - 0.02, d + 0.02, I.dark, uv, T, 1.15);
    };
    if (th.gondola && depth > 4.5) {
      const h = th.low ? 1.0 : 1.5;
      for (let u = a + 2.0, i = 0; u < b - 1.6; u += 2.5, i++) {
        if (Math.abs(u - doorC) < 1.25) continue;
        const s = I.strips[(i + 1) % 2], near = rich && th.counter && u > c0 - 0.7 && u < c0 + 3.9 ? -3.9 : -2.3;
        if (df + 1.5 > near - 1) continue;
        ibox(F, u - 0.42, u + 0.42, gy, gy + h, df + 1.5, near, I.strips[i % 2], [s[0], s[1], s[0] + (s[2] - s[0]) * 0.2, s[3]], T, 0.95);
        if (!rich) continue;
        // stock stacked on top of the unit, an end cap facing the window, and an aisle marker overhead
        for (let d = df + 1.7, j = 0; d < near - 0.5; d += 0.34 + hsh(i * 9 + j) * 0.5, j++) {
          if (hsh(i * 31 + j * 7) < 0.3) continue;
          const bw = 0.2 + hsh(i * 5 + j * 3) * 0.3, bh2 = 0.14 + hsh(i * 13 + j) * 0.34, f0 = hsh(i * 17 + j * 11) * 0.8, uo = (hsh(i + j * 19) - 0.5) * 0.3;
          const uv = subUv(I.strips[j % 2], f0, 0.2, f0 + 0.06, 0.36);
          ibox(F, u + uo - bw / 2, u + uo + bw / 2, gy + h, gy + h + bh2, d, d + 0.3, uv, uv, T, 0.85);
        }
        ibox(F, u - 0.5, u + 0.5, gy, gy + h * 0.72, near, near + 0.32, subUv(s, 0.3, 0.4, 0.34, 1), subUv(s, 0.4, 0.4, 0.6, 1), T, 1.0);
        if (!th.low && i % 2 === 0) hangSign(u, near - 0.6, I.hang[2 + ((i >> 1) % 2)]);
      }
    }
    if (th.counter) {
      ibox(F, c0, c0 + 3.2, gy, gy + 1.02, -Math.min(depth - 0.6, 2.4), -1.55, I.counter, I.counter, T, 0.9);
      // till and a lit display on the counter
      ibox(F, c0 + 0.4, c0 + 0.9, gy + 1.02, gy + 1.42, -2.1, -1.75, I.dark, I.dark, T, 0.7);
      if (rich) {
        // till screen, a rack of small goods on the counter, and the wall of cigarettes and lottery tickets behind it
        ibox(F, c0 + 0.5, c0 + 0.8, gy + 1.42, gy + 1.66, -1.95, -1.9, I.dark, I.lamp, [0.5, 0.9, 1.3], 1);
        for (let j = 0; j < 5; j++) { const u = c0 + 1.2 + j * 0.36, hh = 0.16 + hsh(j * 3.3) * 0.26, f0 = hsh(j * 7.1) * 0.85, uv = subUv(I.strips[j % 2], f0, 0.42, f0 + 0.05, 0.58); ibox(F, u, u + 0.28, gy + 1.02, gy + 1.02 + hh, -2.0, -1.72, uv, uv, T, 0.95); }
        if (th.gondola) { const s = I.strips[1]; ibox(F, c0 - 0.1, c0 + 3.3, gy + 1.0, gy + 2.5, -3.75, -3.45, subUv(s, 0, 0, 0.1, 1), subUv(s, 0.1, 0, 0.72, 1), T, 1.05); ibox(F, c0 - 0.1, c0 + 3.3, gy, gy + 1.0, -3.75, -3.3, I.counter, I.counter, T, 0.7); }
      }
    }
    if (th.cases && rich) {
      const P_ = I.backs.pawn, m = (a + b) / 2, side = c0 > m ? -1 : 1;
      // glass display cases with lit tops, running back from the counter
      for (let j = 0; j < 3; j++) {
        const d1 = -2.75 - j * 1.45, d0 = d1 - 1.3, u0 = side > 0 ? c0 + 2.3 : c0, u1 = u0 + 0.9;
        if (d0 < df + 0.8) break;
        ibox(F, u0, u1, gy, gy + 0.62, d0, d1, I.counter, I.counter, T, 0.75);
        ibox(F, u0 + 0.02, u1 - 0.02, gy + 0.62, gy + 0.96, d0 + 0.02, d1 - 0.02, subUv(P_, 0.02, 0.79, 0.19, 0.885), subUv(P_, 0.02, 0.79, 0.14, 0.885), [1.5, 1.32, 1.0], 1);
      }
      // amplifiers, speakers and televisions stacked on the floor at different depths
      const lo = side > 0 ? a + 0.7 : m + 0.4, hi = side > 0 ? m - 0.4 : b - 0.7;
      for (let j = 0; j < 7; j++) {
        const u = lo + hsh(j * 5.1) * Math.max(0.5, Math.min(hi, side > 0 ? c0 - 0.6 : hi) - lo - 0.9), d1 = -2.6 - hsh(j * 2.3) * Math.max(0.4, depth - 4.4), w = 0.55 + hsh(j * 9.7) * 0.5, hh = 0.5 + hsh(j * 4.9) * 1.0, f0 = hsh(j * 6.3) * 0.82;
        if (Math.abs(u + w / 2 - doorC) < 1.0 && d1 > -3.4) continue;
        const uv = subUv(P_, f0, 0.52, f0 + 0.12, 0.75);
        ibox(F, u, u + w, gy, gy + hh, d1 - 0.5, d1, subUv(P_, f0, 0.52, f0 + 0.07, 0.75), uv, T, 0.9);
        if (hsh(j * 8.8) > 0.45) { const w2 = w * 0.7, uv2 = subUv(P_, 1 - f0 * 0.9 - 0.1, 0.55, 1 - f0 * 0.9, 0.75); ibox(F, u + 0.05, u + 0.05 + w2, gy + hh, gy + hh + 0.42, d1 - 0.45, d1 - 0.05, uv2, uv2, T, 0.9); }
      }
      // guitars on floor stands near the window side
      for (let j = 0; j < 3; j++) { const u = (side > 0 ? a + 0.9 : b - 2.4) + j * 0.62, f0 = 0.03 + hsh(j * 3.7) * 0.6; ibox(F, u, u + 0.42, gy + 0.12, gy + 1.22, -1.72, -1.7, I.dark, subUv(P_, f0, 0.02, f0 + 0.075, 0.42), T, 1.0); }
      hangSign(m - (b - a) * 0.2, -2.2, I.hang[0], 1.7); hangSign(m + (b - a) * 0.22, -3.4, I.hang[1], 1.7);
    }
    if (th.tables) for (let u = a + 1.5; u < b - 1.2; u += 2.1) {
      if (Math.abs(u - doorC) < 1.1) continue;
      ibox(F, u - 0.4, u + 0.4, gy + 0.68, gy + 0.76, -2.3, -1.3, I.dark, I.dark, T, 1.2);
      ibox(F, u - 0.05, u + 0.05, gy, gy + 0.68, -1.85, -1.75, I.dark, I.dark, T, 0.6);
      ibox(F, u - 0.09, u + 0.09, gy + 2.2, gy + 2.33, -1.89, -1.71, I.lamp, I.lamp, [5.0, 3.3, 1.7], 1);
    }
    if (th.back === 'generic' || th.back === 'clothes' || th.back === 'laundry') for (let u = a + 1.3; u < b - 1.0; u += 1.9) {
      if (Math.abs(u - doorC) < 1.1) continue;
      ibox(F, u - 0.32, u + 0.32, gy, gy + 0.55, -3.0, -2.35, I.dark, I.dark, T, 0.9); ibox(F, u - 0.32, u + 0.32, gy + 0.55, gy + 1.2, -3.0, -2.86, I.dark, I.dark, T, 0.8);
    }
    if (th.desk) ibox(F, (a + b) / 2 - 1.6, (a + b) / 2 + 1.6, gy, gy + 1.1, df + 1.3, df + 2.0, I.counter, I.counter, T, 1);
  }

  // Merchandise standing in the shop window: a plinth behind the glass with a row of objects.
  function windowDisplay(F, p0, p1, bh, T) {
    const gy = F.gy, y0 = gy + bh + 0.04;
    ibox(F, p0 + 0.04, p1 - 0.04, gy, y0, -1.0, -0.3, I.dark, I.dark, T, 0.9);
    // small goods in two rows, with the odd taller piece
    for (const [dz, hk] of [[-0.85, 1.6], [-0.52, 1]]) {
      let u = p0 + 0.12 + r() * 0.25;
      while (u < p1 - 0.35) {
        const tall = false, w = tall ? r.range(0.3, 0.5) : r.range(0.1, 0.26), h = (tall ? r.range(0.7, 1.2) : r.range(0.12, 0.36)) * hk, sc = I.strips[r.int(0, 1)], f0 = r() * 0.92, v0 = r() * 0.6;
        const uv = [sc[0] + (sc[2] - sc[0]) * f0, sc[1] + (sc[3] - sc[1]) * v0, sc[0] + (sc[2] - sc[0]) * (f0 + w / 5), sc[1] + (sc[3] - sc[1]) * Math.min(1, v0 + h / 1.5)];
        const n = tall ? 1 : r.int(1, 4);
        for (let i = 0; i < n && u < p1 - 0.3; i++) { ibox(F, u, u + w - 0.012, y0, y0 + h, dz - 0.1, dz + 0.1, uv, uv, T, 0.9); u += w; }
        u += r.range(0.03, 0.3);
      }
    }
  }

  // ---- one shop -------------------------------------------------------------------------------
  function shop(F, a, b, o = {}) {
    const gy = F.gy, c = (a + b) / 2, hp = o.hp ?? 0.3, top = o.top ?? TOP, fas = o.fas ?? FAS;
    const name = o.name || 'SHOP';
    const th = { ...(THEMES.find(([re]) => re.test(name))[1]), ...(o.theme || {}) };
    const baseKey = o.pier || P.base;
    const fasKey = o.fascia || r.pick(['metal_painted_black', 'wood_painted', 'metal_dark', P.trim, 'metal_painted_green', 'metal_painted_red', 'metal_painted_blue', 'wood_dark']);
    const frameKey = o.frame || r.pick(['aluminium', 'metal_painted_black', 'aluminium', 'wood_painted', 'metal_dark', 'chrome']);
    const bulkKey = o.bulk || r.pick(['tile_green', 'tile_black', 'stone_granite', 'wood_painted', 'metal_painted_black', 'tile_white', 'brick_painted', 'metal_painted_red', 'wood_dark']);
    const bh = o.bh ?? r.range(0.42, 0.72);
    const closed = o.closed ?? r.chance(0.13), half = closed && r.chance(0.55), shutFull = closed && !half;
    const depth = o.depth || 5;
    // piers, fascia
    for (const [q0, q1, no] of [[a, a + hp, o.noPierL], [b - hp, b, o.noPierR]]) {
      if (no) continue;
      F.box(baseKey, q0, q1, 0, top, -0.25, 0.05, 'kb');
      F.box(baseKey, q0, q1, 0, gy + 0.28, 0.05, 0.09, 'kb'); F.box(baseKey, q0, q1, top - 0.16, top, 0.05, 0.09, 'k');
      if (lod === 0) F.faceD('@grime', 0.056, q0, q1, gy + 0.28, gy + 1.2, 1, [q0, 1, q0 + 0.1, 0.2]);
    }
    const oa = a + (o.noPierL ? 0 : hp), ob = b - (o.noPierR ? 0 : hp), W = ob - oa;
    F.box(fasKey, a, b, top, fas, 0, 0.12, 'k');
    F.faceY(fasKey, top, oa, ob, -0.25, 0, -1);
    // sign
    // A shop on a lot that asks for it (lot.neonP: the west side of the city) wears its name's own sign, the same
    // wherever the name recurs, lit or painted (neonP: the share that are lit); the sign atlas draws each look once.
    const brand = lot.neonP !== undefined && !o.hero ? brandSign(name, r() < lot.neonP) : null;
    let signType = o.signType || (brand ? brand.type : r.pick(['lit', 'lit', 'goose', 'goose', 'neon', 'channel']));
    const band = fas - top, shh = Math.min(band - 0.1, (b - a - 0.7) / 8), sw = shh * 8, sy = (top + fas) / 2;
    const lamps = Math.max(2, Math.round(sw / 1.7));
    const sg = atl.fascia(name, brand ? brand.rr() : r, { type: signType, sub: o.sub, lamps: brand ? 4 : lamps, pal: o.pal, font: o.font, small: lod === 1, hero: o.hero, cacheKey: brand ? brand.key + (lod === 1 ? '|s' : '') : undefined });
    const signMaterial = sg.material || '@sign';
    signType = sg.type;
    if (signType === 'lit') { F.box('metal_dark', c - sw / 2 - 0.03, c + sw / 2 + 0.03, sy - shh / 2 - 0.03, sy + shh / 2 + 0.03, 0.12, 0.2, 'kf'); F.faceD(signMaterial, 0.2, c - sw / 2, c + sw / 2, sy - shh / 2, sy + shh / 2, 1, sg.uv); }
    else F.faceD(signMaterial, 0.125, c - sw / 2, c + sw / 2, sy - shh / 2, sy + shh / 2, 1, sg.uv);
    const signGain = signType === 'goose' ? 1 : (closed ? 0.5 : (o.signGain ?? (signType === 'lit' ? 2.3 : signType === 'neon' ? 3.2 : 2.6)));
    if (signGain !== 1) F.tint(signMaterial, signGain, signGain, signGain);
    // the sign's own colour washing up the wall above it
    if (!closed && lod === 0 && signType !== 'goose') { _sc.set(sg.glow); const q = o.hero ? 2.0 : 1.0; F.faceD('@spill', 0.016, c - sw / 2 - 0.9, c + sw / 2 + 0.9, fas, fas + 2.6, 1, [0, 0, 1, 1]); F.tint('@spill', _sc.r * q, _sc.g * q, _sc.b * q); }
    if (!closed && lod === 0 && signType !== 'goose' && G.render?.kind === 'full') light({ type: 'point', pos: F.world(c, sy, 0.45), color: sg.glow, intensity: o.hero ? 110 : 45, distance: 1, haloOnly: true, haloSize: Math.max(1.2, sw * 0.4), haloCore: 0 });
    if (signType === 'goose') for (let i = 0; i < lamps; i++) {
      const u = c - sw / 2 + (i + 0.5) * sw / lamps, ya = sy + shh / 2 + 0.3;
      F.box('metal_painted_black', u - 0.015, u + 0.015, ya, ya + 0.03, 0, 0.56, 'k');
      F.box('metal_painted_black', u - 0.1, u + 0.1, ya - 0.14, ya, 0.42, 0.66, 'b');
      F.faceY('emissive_warm', ya - 0.135, u - 0.08, u + 0.08, 0.44, 0.64, -1);
    }
    // glazing
    const hasDoor = o.door !== false, dw = o.doorW ?? 1.5;
    const mm = Math.max(1, Math.round((W - (hasDoor ? dw : 0)) / 2.7)), pw0 = (W - (hasDoor ? dw : 0)) / mm;
    const doorC = hasDoor ? (o.doorU ?? (oa + r.int(0, mm) * pw0 + dw / 2)) : null;
    const segs = hasDoor ? [[oa, doorC - dw / 2], [doorC + dw / 2, ob]] : [[oa, ob]];
    const panes = [];
    for (const [s0, s1] of segs) { const w = s1 - s0; if (w < 0.3) continue; const k = Math.max(1, Math.round(w / 2.8)); for (let i = 0; i < k; i++) panes.push([s0 + i * w / k, s0 + (i + 1) * w / k]); }
    const transom = o.transom ?? r.chance(0.45);
    const shCol = r.pick([[0.8, 0.8, 0.8], [0.45, 0.55, 0.5], [0.5, 0.55, 0.7], [0.75, 0.62, 0.5], [0.35, 0.36, 0.38]]);
    for (const [p0, p1] of panes) {
      F.box(bulkKey, p0, p1, 0, gy + bh, -0.25, -0.08, 'klrb');
      if (!shutFull) F.faceD('glass_storefront', GD, p0, p1, gy + bh, top);
      if (!closed && lod === 0) F.faceD('@refl', GD + 0.008, p0 + 0.03, p1 - 0.03, gy + bh + 0.05, top - 0.06, 1, [p0 / 6.5 + a * 0.37, 0, p1 / 6.5 + a * 0.37, 1]);
      F.box(frameKey, p0, p1, gy + bh, gy + bh + 0.05, -0.2, -0.13, 'klrb');
      F.box(frameKey, p0, p1, top - 0.06, top, -0.2, -0.13, 'klrt');
      F.box(frameKey, p0 - 0.03, p0 + 0.03, gy + bh, top, -0.21, -0.12, 'ktb');
      F.box(frameKey, p1 - 0.03, p1 + 0.03, gy + bh, top, -0.21, -0.12, 'ktb');
      if (transom) F.box(frameKey, p0, p1, top - 0.62, top - 0.57, -0.2, -0.13, 'klr');
    }
    if (closed) {
      const y0 = half ? gy + r.range(1.3, 1.9) : gy + 0.02;
      F.faceD('@shutter', -0.1, oa, ob, y0, top - 0.25, 1, [0, 0, W / 0.6, (top - 0.25 - y0) / 0.6]); F.tint('@shutter', shCol[0], shCol[1], shCol[2]);
      if (half) F.box('metal_galvanized', oa, ob, y0 - 0.07, y0, -0.12, -0.07, 'klr');
    }
    if (closed || o.grille) F.box('metal_galvanized', oa, ob, top - 0.28, top, -0.12, 0.03, 'klrt');
    if (o.grille) for (const [s0, s1] of segs) { F.faceD('@shutter', -0.05, s0, s1, top - 0.5, top - 0.28, 1, [0, 0, (s1 - s0) / 0.6, 0.36]); F.tint('@shutter', 0.6, 0.62, 0.64); }
    if (!closed && !o.hero && !o.noRoom && !th.tables && th.back !== 'laundry' && th.back !== 'lobby' && th.back !== 'generic') for (const [p0, p1] of panes) if (p1 - p0 > 1.2) windowDisplay(F, p0, p1, bh, th.T);
    // door
    if (hasDoor) {
      const p0 = doorC - dw / 2, p1 = doorC + dw / 2, dd = -(o.recess ?? 0.9);
      F.faceU(bulkKey, p0, 0, gy + bh, dd, -0.08, 1); F.faceU(bulkKey, p1, 0, gy + bh, dd, -0.08, -1);
      if (!shutFull) { F.faceU('glass_storefront', p0, gy + bh, top, dd, GD, 1); F.faceU('glass_storefront', p1, gy + bh, top, dd, GD, -1); }
      F.faceY(o.floorKey || r.pick(['tile_black', 'tile_white', 'tile_green', 'stone_granite']), gy + 0.012, p0, p1, dd, 0.0, 1);
      F.faceY(fasKey, top, p0, p1, dd, -0.25, -1);
      const leaf = o.doorW > 1.8 ? dw - 0.3 : 1.0, jw = (dw - leaf) / 2, l0 = p0 + jw, l1 = p1 - jw, dt = gy + 2.14;
      F.box(frameKey, p0, l0, gy, top, dd - 0.03, dd + 0.04, 'kb'); F.box(frameKey, l1, p1, gy, top, dd - 0.03, dd + 0.04, 'kb');
      F.faceD('glass_storefront', dd, l0, l1, gy + 0.02, top);
      frameBars(F, frameKey, l0, l1, gy + 0.02, dt, dd, 0.08, 0.04);
      F.box(frameKey, l0, l1, gy + 0.02, gy + 0.3, dd, dd + 0.04, 'k');
      F.box(frameKey, l0, l1, dt, dt + 0.08, dd, dd + 0.05, 'k');
      if (leaf > 1.4) F.box(frameKey, (l0 + l1) / 2 - 0.05, (l0 + l1) / 2 + 0.05, gy + 0.02, dt, dd, dd + 0.045, 'k');
      F.box('chrome', l0 + 0.12, l1 - 0.12, gy + 1.02, gy + 1.07, dd + 0.06, dd + 0.1, '');
      const np = atl.number(100 + ((lot.seed + Math.round(a * 7)) % 880));
      F.faceD('@sign', dd + 0.055, doorC - 0.19, doorC + 0.19, dt + 0.2, dt + 0.39, 1, np.uv);
      if (o.hero && !o.side) state.store = { door: new THREE.Vector3(...F.world(doorC, gy, 0.2)), inside: new THREE.Vector3(...F.world(doorC, gy, -3.2)), doorWidth: leaf, lot };
      state.doors.push({ pos: F.world(doorC, gy, 0), lot: lot.id, name });
    }
    // dressing on the glass
    if (!closed && lod === 0) {
      const words = o.neon || (th.neon && r.chance(0.7) ? [r.pick(th.neon)] : []);
      const ps = panes.slice(); let wi = 0;
      for (const [p0, p1] of ps) {
        const pc = (p0 + p1) / 2, pwid = p1 - p0;
        if (wi < words.length && pwid > 1.3 && (o.neon || r.chance(0.8))) { const n = atl.neon[words[wi++]]; if (n) F.faceD('@neon', -0.3, pc - 0.55, pc + 0.55, gy + 1.9, gy + 2.45, 1, n.uv); }
        if (o.posters || r.chance(0.3)) {
          const k = o.posters ? Math.max(1, Math.floor(pwid / 1.1)) : r.int(1, 2);
          for (let i = 0; i < k; i++) {
            if (o.posters && r.chance(0.4)) continue; const u = p0 + 0.14 + (i + r() * 0.3) * (pwid - 0.7) / k, y = gy + bh + 0.1 + r() * 0.5, s = r.range(0.75, 1.05), pu = atl.posters[o.posters ? r.int(0, 7) : r.int(8, 12)].uv;
            // paper taped inside the glass: seen from the street it is backlit and dull, and only some of it survives
            if (th.cases || (o.posters && (i + Math.round(p0)) % 2)) continue;
            F.faceD('@sign', -0.19, u, u + 0.46 * s, y, y + 0.58 * s, 1, pu); F.tint('@sign', 0.5, 0.5, 0.5);
          }
        }
      }
    }
    // awning
    if (o.awning ?? (!closed && r.chance(0.3))) {
      const row = atl.awningRow(o.awnRow ?? r.int(0, 7)), yt = top + 0.06, yb = top - 0.62, d0 = 0.13, d1 = o.awnOut ?? 1.4, u0 = a + 0.08, u1 = b - 0.08, rep = (u1 - u0) / 1.28;
      F.quadN('@awning', [u0, yb, d1], [u1, yb, d1], [u1, yt, d0], [u0, yt, d0], [0, row[0], rep, row[1]]);
      F.faceD('@awning', d1, u0, u1, yb - 0.2, yb, 1, [0, row[0], rep, row[0] + (row[1] - row[0]) * 0.3]);
      for (const u of [u0, u1]) { F.quadN('@awning', [u, yt, d0], [u, yb, d0], [u, yb, d1], [u, yb, d1], [0, row[0], 0.1, row[1]]); F.box('metal_dark', u - 0.015, u + 0.015, yb - 0.02, yb + 0.01, 0, d1, ''); }
    }
    // blade sign
    if (lod === 0 && (o.blade ?? r.chance(0.3))) {
      const bu = a + 0.16, bl = atl.blade(name, r, sg.pal);
      if (bl) { F.box('metal_dark', bu - 0.035, bu + 0.035, 2.8, 3.78, 0.3, 1.0, 'lr');
      const key = bl.material || '@sign';
      F.faceU(key, bu + 0.036, 2.83, 3.75, 0.33, 0.97, 1, bl.uv); F.tint(key, 2.2, 2.2, 2.2); F.faceU(key, bu - 0.036, 2.83, 3.75, 0.33, 0.97, -1, bl.uv); F.tint(key, 2.2, 2.2, 2.2);
      F.box('metal_dark', bu - 0.02, bu + 0.02, 3.8, 3.84, 0, 1.03, ''); }
    }
    // interior + light spill
    if (!shutFull && !o.noRoom) room(F, a + 0.02, b - 0.02, depth, th, half ? 0.22 : 1, { openL: o.openL, openR: o.openR, doorC: doorC ?? undefined, back: o.back });
    if (!closed && !o.noLight) {
      const k = W > 11 ? 2 : 1;
      for (let i = 0; i < k; i++) light({ type: 'spot', pos: F.world(a + (i + 0.5) * (b - a) / k, top - 0.2, 0.25), dir: [F.nx * 0.5, -0.86, F.nz * 0.5], color: th.light, intensity: o.intensity ?? 520, distance: 18, angle: 1.12, penumbra: 0.9 });
      spill(F, a, b, th.light, o.spillK ?? (half ? 0.35 : (th.spillK ?? 0.95)), sg.glow);
    }
    return { doorC, panes };
  }

  // ---- lobby ----------------------------------------------------------------------------------
  function lobby(F, a, b, o = {}) {
    const gy = F.gy, c = (a + b) / 2, hp = 0.55, bk = P.base, fk = r.pick(['aluminium', 'metal_dark', 'chrome']);
    F.box(bk, a, a + hp, 0, TOP, -0.25, 0.06, 'kb'); F.box(bk, b - hp, b, 0, TOP, -0.25, 0.06, 'kb');
    F.box(P.trim, a, b, TOP, FAS, 0, 0.08, 'k'); F.faceY(P.trim, TOP, a + hp, b - hp, -0.25, 0, -1);
    const oa = a + hp, ob = b - hp, dh = 1.0;
    for (const [s0, s1] of [[oa, c - dh], [c + dh, ob]]) {
      const w = s1 - s0; if (w < 0.3) continue; const k = Math.max(1, Math.round(w / 2.4));
      for (let i = 0; i < k; i++) {
        const p0 = s0 + i * w / k, p1 = s0 + (i + 1) * w / k;
        F.box(bk, p0, p1, 0, gy + 0.16, -0.25, -0.1, 'klrb'); F.faceD('glass_storefront', GD, p0, p1, gy + 0.16, TOP);
        F.box(fk, p0 - 0.03, p0 + 0.03, gy + 0.16, TOP, -0.21, -0.12, 'ktb'); F.box(fk, p1 - 0.03, p1 + 0.03, gy + 0.16, TOP, -0.21, -0.12, 'ktb');
        F.box(fk, p0, p1, TOP - 0.06, TOP, -0.2, -0.13, 'klrt');
      }
    }
    const dd = -0.55, dt = gy + 2.3;
    F.faceU('glass_storefront', c - dh, gy, TOP, dd, GD, 1); F.faceU('glass_storefront', c + dh, gy, TOP, dd, GD, -1);
    F.faceY('stone_granite', gy + 0.012, c - dh, c + dh, dd, 0, 1); F.faceY(P.trim, TOP, c - dh, c + dh, dd, -0.25, -1);
    F.faceD('glass_storefront', dd, c - dh, c + dh, gy + 0.02, TOP);
    frameBars(F, fk, c - dh, c + dh, gy + 0.02, dt, dd, 0.07, 0.04);
    F.box(fk, c - 0.04, c + 0.04, gy + 0.02, dt, dd, dd + 0.045, 'k'); F.box(fk, c - dh, c + dh, dt, dt + 0.08, dd, dd + 0.05, 'k');
    for (const s of [-1, 1]) F.box('chrome', c + s * 0.12 - 0.02, c + s * 0.12 + 0.02, gy + 0.8, gy + 1.5, dd + 0.06, dd + 0.1, '');
    // canopy with downlights
    const cw = Math.min(2.6, (b - a) / 2 - 0.2);
    F.box('metal_dark', c - cw, c + cw, TOP + 0.02, TOP + 0.24, 0, 2.1, 'k');
    for (let i = -1; i <= 1; i++) for (const d of [0.55, 1.45]) { F.faceY('@sign', TOP + 0.018, c + i * cw * 0.6 - 0.09, c + i * cw * 0.6 + 0.09, d, d + 0.18, -1, atl.swatches.white.uv); F.tint('@sign', 7, 6, 4.6); }
    const np = atl.number(100 + (lot.seed % 880));
    F.faceD('@sign', 0.085, c - 0.42, c + 0.42, (TOP + FAS) / 2 - 0.05, (TOP + FAS) / 2 + 0.37, 1, np.uv);
    const th = { back: 'lobby', floor: 'terrazzo', ceil: 'spots', desk: true, T: WARM };
    room(F, a + 0.02, b - 0.02, o.depth || 5, th, 1, {});
    light({ type: 'spot', pos: F.world(c, TOP - 0.1, 1.0), dir: [F.nx * 0.3, -0.95, F.nz * 0.3], color: 0xffd6a0, intensity: 520, distance: 15, angle: 1.15, penumbra: 0.9 });
    spill(F, a, b, 0xffd6a0, 0.8);
    state.doors.push({ pos: F.world(c, gy, 0), lot: lot.id, name: 'lobby' });
  }

  // ---- garage ---------------------------------------------------------------------------------
  function garage(F, a, b) {
    const gy = F.gy, c = (a + b) / 2, dw = Math.min(5.4, b - a - 1.6), h = 3.05, u0 = c - dw / 2, u1 = c + dw / 2;
    F.box(P.base, a, u0 - 0.14, 0, gy + 0.7, 0, 0.05, 'k'); F.box(P.base, u1 + 0.14, b, 0, gy + 0.7, 0, 0.05, 'k');
    wallWithOpenings(F, P.wall, a, b, 0, FAS, [{ u0, u1, y0: 0, y1: gy + h }]);
    F.hole(P.wall, u0, u1, 0, gy + h, 0, -0.4, 'b');
    const open = r.chance(0.45) ? r.range(0.9, 1.6) : 0, col = r.pick([[0.75, 0.75, 0.76], [0.4, 0.5, 0.45], [0.6, 0.58, 0.5], [0.34, 0.4, 0.55]]);
    F.faceD('@shutter', -0.4, u0, u1, gy + open, gy + h, 1, [0, 0, dw / 0.6, (h - open) / 0.6]); F.tint('@shutter', col[0], col[1], col[2]);
    if (open) { F.faceD('@int', -5, u0 - 1, u1 + 1, gy - 0.2, gy + h, 1, I.wall); F.tint('@int', 0.05, 0.05, 0.06, 0.16, 0.17, 0.2); F.faceY('alley_concrete', gy + 0.004, u0, u1, -5, -0.4, 1); }
    F.faceY('alley_concrete', gy + 0.004, u0, u1, -0.4, 0, 1);
    for (const u of [u0 - 0.14, u1]) F.box('metal_painted_yellow', u, u + 0.14, gy, gy + 1.15, 0, 0.12, 'k');
    F.box('metal_rusty', u0 - 0.2, u1 + 0.2, gy + h, gy + h + 0.22, 0, 0.04, 'k');
    const gText = r.pick(['PARKING', 'PUBLIC PARKING', 'GARAGE ENTRANCE', 'PARK & LOCK · 24 HR']), gPi = r.int(0, 2);
    const sg = atl.fascia(gText, r, { type: 'lit', small: lod === 1, pal: [['#184f8a', '#ffffff'], ['#101010', '#ffd23a'], ['#0d5a34', '#ffffff']][gPi], cacheKey: lot.neonP !== undefined ? 'garage|' + gText + '|' + gPi + (lod === 1 ? '|s' : '') : undefined });
    F.faceD(sg.material || '@sign', 0.045, c - 1.7, c + 1.7, gy + h + 0.32, gy + h + 0.745, 1, sg.uv); F.tint(sg.material || '@sign', 2.2, 2.2, 2.2);
    const swk = F.sidewalk ?? (Math.abs(Math.abs(F.oz) - 14) < 0.01 && F.rz === 0 ? 5 : 4);
    lay(F, 'alley_concrete', gy + 0.014, u0 - 0.25, u1 + 0.25, 0, swk - 0.05, 0, 1);
    light({ type: 'spot', pos: F.world(c, gy + h + 0.2, 0.3), dir: [F.nx * 0.4, -0.9, F.nz * 0.4], color: 0xdfeaff, intensity: 200, distance: 12, angle: 1.0, penumbra: 0.9 });
  }

  // ---- plain street-level wall with windows (and an optional residential door) -------------------
  function wallUnit(F, a, b, o = {}) {
    const gy = F.gy, ops = [], yb = gy + 0.85;
    if (o.door) { F.box(P.base, a, o.door - 0.77, 0, yb, 0, 0.06, 'k'); F.box(P.base, o.door + 0.77, b, 0, yb, 0, 0.06, 'k'); }
    else F.box(P.base, a, b, 0, yb, 0, 0.06, 'k');
    const n = o.windows === false ? 0 : Math.floor((b - a) / 3.3);
    for (let i = 0; i < n; i++) { const c = a + (i + 0.5) * (b - a) / n; if (o.skip && Math.abs(c - o.skip) < 1.6) continue; if (r.chance(0.82)) ops.push({ u0: c - 0.72, u1: c + 0.72, y0: gy + 1.3, y1: gy + 3.05 }); }
    const door = o.door ? { u0: o.door - 0.55, u1: o.door + 0.55, y0: yb, y1: gy + 2.45, door: true } : null;
    if (door) ops.push(door);
    wallWithOpenings(F, P.wall, a, b, yb, FAS, ops);
    { const q = r() * 3; F.faceD('@grime', 0.067, a, b, gy, yb, 1, [q, 1, q + (b - a) / 5, 0.1]); }
    if (lod === 0 && !o.door && r.chance(0.35)) { const u = a + r.range(0.5, 1.2), k = r.pick(['metal_painted_red', 'chrome', 'metal_painted_red']); F.box(k, u - 0.2, u + 0.2, gy + 0.5, gy + 0.78, 0.06, 0.085, 'k'); for (const q of [-0.1, 0.1]) F.box(k, u + q - 0.05, u + q + 0.05, gy + 0.57, gy + 0.69, 0.085, 0.2, 'k'); }
    for (const w of ops) {
      if (w.door) continue;
      F.hole(P.wall, w.u0, w.u1, w.y0, w.y1, 0, -0.2, 'b');
      const lit = r.chance(o.lit ? 0.5 : 0.2), I_ = r.range(1.2, 2);
      F.card(w.u0, w.u1, w.y0, w.y1, -0.2, lit ? [1.0 * I_, 0.8 * I_, 0.55 * I_, 0] : [0, 0, 0, 0], [1.44, 1.75, r.pick([0.4, 0.7, 1, 1]), r() * 90 + 1], [2, 0, 1.3, 0.5]);
      F.box(P.trim, w.u0 - 0.07, w.u1 + 0.07, w.y0 - 0.09, w.y0, -0.2, 0.07, 'k');
      frameBars(F, P.frame, w.u0, w.u1, w.y0, w.y1, -0.2, 0.055, 0.05);
      if (lod === 0) for (let u = w.u0 + 0.12; u < w.u1 - 0.05; u += 0.16) F.box('metal_painted_black', u - 0.01, u + 0.01, w.y0, w.y1, -0.06, -0.04, 'tb');
    }
    if (door) {
      const c = o.door, y1 = door.y1;
      F.box(P.trim, door.u0 - 0.22, door.u0, 0, y1 + 0.3, 0, 0.09, 'kb'); F.box(P.trim, door.u1, door.u1 + 0.22, 0, y1 + 0.3, 0, 0.09, 'kb');
      F.box(P.trim, door.u0, door.u1, y1, y1 + 0.3, 0, 0.09, 'klr');
      F.hole(P.trim, door.u0, door.u1, gy, y1, 0.09, -0.25, 'b');
      F.faceD(r.pick(['metal_painted_green', 'wood_painted', 'metal_painted_red', 'metal_painted_blue']), -0.25, door.u0, door.u1, gy + 0.02, gy + 2.1);
      F.card(door.u0, door.u1, gy + 2.1, y1, -0.25, [1.5, 1.05, 0.55, 0], [1.1, 0.35, 0, 7], [2, 0, 2.2, -1]);
      F.box('stone_granite', door.u0 - 0.3, door.u1 + 0.3, 0, gy + 0.02, 0, 0.5, 'k');
      F.faceD('@sign', 0.095, c - 0.2, c + 0.2, y1 + 0.04, y1 + 0.24, 1, atl.number(100 + (lot.seed % 700) + 2).uv);
      F.box('metal_painted_black', door.u1 + 0.3, door.u1 + 0.42, gy + 2.3, gy + 2.5, 0, 0.16, 'k');
      F.faceY('emissive_warm', gy + 2.3, door.u1 + 0.31, door.u1 + 0.41, 0.02, 0.15, -1);
      light({ type: 'point', pos: F.world(door.u1 + 0.36, gy + 2.25, 0.3), color: 0xffc98a, intensity: 22, distance: 8 });
      state.doors.push({ pos: F.world(c, gy, 0), lot: lot.id, name: 'residential' });
    }
  }

  // ---- hero corner store -----------------------------------------------------------------------
  function hero(F, opt) {
    const L = F.len, D = 9.0, common = { hero: true, top: 3.25, fas: 4.32, signType: 'lit', pal: ['#a8141c', '#fff1cf'], font: '900 %px Impact, "Arial Narrow", sans-serif', awning: true, awnRow: 0, awnOut: 1.25,
      posters: true, grille: true, pier: 'cast_iron', bulk: 'tile_green', frame: 'aluminium', fascia: 'metal_painted_black', closed: false, hp: 0.5, bh: 0.6, transom: false, floorKey: 'tile_black', blade: false,
      signGain: 3.3, spillK: 3.3,
      theme: { back: 'fridge', floor: 'tile', ceil: 'tube', gondola: true, counter: true, T: [1.2, 1.27, 1.32], light: 0xe8f0ff } };
    if (opt.isMain) {
      F = F.unit(0, L);
      shop(F, 0, L, { ...common, name: lot.sign, depth: D, doorU: lot.door.x - lot.minX, doorW: 2.0, neon: ['OPEN', 'ATM', 'LOTTO', 'DELI'], openR: true, intensity: 1000 });
      F.faceD(P.wall, 0, 0, L, 4.32, GROUND_H);
    } else {
      const gEnd = D + 0.3, W = F.unit(gEnd, L);
      F = F.unit(0, gEnd);
      shop(F, 0, gEnd, { ...common, name: lot.subSign || lot.sign, door: false, noRoom: true, neon: ['24 HRS', 'COLD BEER', 'COFFEE'], intensity: 850 });
      F.faceD(P.wall, 0, 0, gEnd, 4.32, GROUND_H);
      wallUnit(W, gEnd, L, { door: gEnd + 3.2, skip: gEnd + 3.2, lit: true });
      W.faceD(P.wall, 0, gEnd, L, FAS, GROUND_H);
    }
  }

  function adjoinEnd(F, M) {
    if (!M || M === F) return null;
    const d0 = (F.ox - M.ox) * M.nx + (F.oz - M.oz) * M.nz, x1 = F.wx(F.len, 0), z1 = F.wz(F.len, 0), d1 = (x1 - M.ox) * M.nx + (z1 - M.oz) * M.nz;
    return Math.abs(d0) < 0.01 ? 'L' : Math.abs(d1) < 0.01 ? 'R' : null;
  }

  return {
    street(F, opt) {
      const L = F.len;
      if (lot.hero) return hero(F, opt);
      const fd = (opt.face === 'N' || opt.face === 'S') ? lot.maxZ - lot.minZ : lot.maxX - lot.minX;
      const depth = Math.min(5.4, (opt.depth ?? fd) * 0.42);
      let a = 0, b = L;
      if (!opt.isMain) {
        const adj = adjoinEnd(F, opt.mainFrame), res = Math.min(L * 0.5, Math.min(6.5, L * 0.42) + 0.5);
        if (adj === 'L') { const U = F.unit(0, res); wallUnit(U, 0, res, { windows: false }); U.faceD(P.wall, 0, 0, res, FAS, GROUND_H); a = res; }
        else if (adj === 'R') { const U = F.unit(L - res, L); wallUnit(U, L - res, L, { windows: false }); U.faceD(P.wall, 0, L - res, L, FAS, GROUND_H); b = L - res; }
      }
      const span = b - a, k = Math.max(1, Math.round(span / 10)), w = span / k, mainIdx = opt.isMain ? Math.floor(k / 2) : -1;
      for (let i = 0; i < k; i++) {
        const u0 = a + i * w, u1 = u0 + w; let type;
        if (i === mainIdx) type = lot.groundFloor;
        else if (lot.groundFloor === 'garage') type = r.chance(0.35) ? 'retail' : 'wall';
        else if (lot.groundFloor === 'lobby') type = r.chance(0.6) ? 'retail' : 'office';
        else type = opt.isMain ? 'retail' : (r.chance(0.65) ? 'retail' : 'wall');
        const U = F.unit(u0, u1);
        const names = lot.extraSigns ?? EXTRA_NAMES;
        if (type === 'retail') shop(U, u0, u1, { name: i === mainIdx && lot.sign ? lot.sign : names[extraI++ % names.length], depth });
        else if (type === 'lobby') lobby(U, u0, u1, { depth });
        else if (type === 'garage') garage(U, u0, u1);
        else if (type === 'residential') wallUnit(U, u0, u1, { windows: true, door: (u0 + u1) / 2, skip: (u0 + u1) / 2 });
        else wallUnit(U, u0, u1, { windows: true, lit: type === 'office' });
        U.faceD(P.wall, 0, u0, u1, FAS, GROUND_H);
      }
    },
    // Alley side: plain wall, steel doors, roll-up doors, vents, meter boxes, pipes, caged lights.
    service(F, opt, up) {
      const L = F.len, w = P.sideWall, gy = F.gy, ops = [];
      const ns = Math.max(2, Math.floor(L / 3.6)), sw = L / ns, items = [];
      let haveDoor = false;
      for (let i = 0; i < ns; i++) { const q = r(); const t = q < 0.25 ? 'door' : q < 0.45 ? 'vent' : q < 0.6 ? 'meter' : q < 0.72 ? 'roll' : q < 0.86 ? 'lamp' : 'blank'; if (t === 'door') haveDoor = true; items.push(t); }
      if (!haveDoor) items[Math.min(1, ns - 1)] = 'door';
      items.forEach((t, i) => {
        const c = (i + 0.5) * sw;
        if (t === 'door') ops.push({ t, u0: c - 0.5, u1: c + 0.5, y0: gy + 0.14, y1: gy + 2.24 });
        else if (t === 'roll') ops.push({ t, u0: c - 1.3, u1: c + 1.3, y0: gy + 0.02, y1: gy + 2.9 });
        else if (t === 'vent') ops.push({ t, u0: c - 0.5, u1: c + 0.5, y0: gy + 2.7, y1: gy + 3.35 });
      });
      wallWithOpenings(F, w, 0, L, 0, GROUND_H, ops);
      for (const o of ops) {
        const c = (o.u0 + o.u1) / 2;
        if (o.t === 'door') {
          F.hole(w, o.u0, o.u1, o.y0, o.y1, 0, -0.14);
          F.faceD(r.pick(['metal_painted_green', 'metal_painted_blue', 'metal_painted_red', 'metal_rusty', 'metal_galvanized', 'metal_painted_black']), -0.14, o.u0, o.u1, o.y0, o.y1);
          F.box('chrome', o.u1 - 0.16, o.u1 - 0.1, o.y0 + 0.95, o.y0 + 1.1, -0.14, -0.09, 'k');
          F.box('concrete_dirty', o.u0 - 0.12, o.u1 + 0.12, 0, o.y0, 0, 0.4, 'k');
          F.box('concrete_dirty', o.u0 - 0.15, o.u1 + 0.15, o.y1, o.y1 + 0.2, 0, 0.03, 'k');
          // caged light
          const ly = o.y1 + 0.5, sod = r.chance(0.6);
          F.box('metal_dark', c - 0.07, c + 0.07, ly, ly + 0.1, 0, 0.12, 'k');
          F.box(sod ? 'emissive_sodium' : 'emissive_cool', c - 0.06, c + 0.06, ly - 0.16, ly, 0.02, 0.14, 'k');
          for (const s of [-0.075, 0, 0.075]) F.box('metal_dark', c + s - 0.006, c + s + 0.006, ly - 0.19, ly, 0.0, 0.17, 'k');
          light({ type: 'point', pos: F.world(c, ly - 0.1, 0.35), color: sod ? 0xffa850 : 0xd4e6ff, intensity: sod ? 45 : 32, distance: 12, halo: true, haloSize: 0.45 });
        } else if (o.t === 'roll') {
          F.hole(w, o.u0, o.u1, o.y0, o.y1, 0, -0.22, 'b');
          const col = r.pick([[0.7, 0.7, 0.72], [0.42, 0.5, 0.46], [0.55, 0.45, 0.36], [0.36, 0.4, 0.5]]);
          F.faceD('@shutter', -0.22, o.u0, o.u1, o.y0, o.y1, 1, [0, 0, 2.6 / 0.6, 2.88 / 0.6]); F.tint('@shutter', col[0], col[1], col[2]);
          F.box('metal_rusty', o.u0 - 0.2, o.u1 + 0.2, o.y1, o.y1 + 0.2, 0, 0.05, 'k');
        } else {
          F.hole(w, o.u0, o.u1, o.y0, o.y1, 0, -0.1);
          F.faceD('metal_dark', -0.1, o.u0, o.u1, o.y0, o.y1);
          for (let y = o.y0 + 0.05; y < o.y1 - 0.04; y += 0.1) F.box('metal_galvanized', o.u0, o.u1, y, y + 0.045, -0.09, 0.0, 'klr');
          F.faceD('@grime', 0.006, o.u0 - 0.1, o.u1 + 0.1, 0.3, o.y0, 1, [c * 0.3, 0, c * 0.3 + 0.35, 1]);
        }
      }
      items.forEach((t, i) => {
        const c = (i + 0.5) * sw;
        if (t !== 'door' && t !== 'roll') { const q = r() * 3; F.faceD('@grime', 0.007, i * sw, (i + 1) * sw, 0, r.range(0.7, 1.5), 1, [q, 1, q + sw / 5, 0.1]); }
        if (t === 'lamp') {
          const ly = gy + 3.3, sod = r.chance(0.65);
          F.box('metal_dark', c - 0.07, c + 0.07, ly, ly + 0.1, 0, 0.12, 'k');
          F.box(sod ? 'emissive_sodium' : 'emissive_cool', c - 0.06, c + 0.06, ly - 0.16, ly, 0.02, 0.14, 'k');
          for (const q of [-0.075, 0, 0.075]) F.box('metal_dark', c + q - 0.006, c + q + 0.006, ly - 0.19, ly, 0.0, 0.17, 'k');
          F.box('metal_galvanized', c - 0.015, c + 0.015, ly + 0.1, gy + 3.74, 0, 0.03, 'k');
          light({ type: 'point', pos: F.world(c, ly - 0.1, 0.4), color: sod ? 0xffa850 : 0xd4e6ff, intensity: sod ? 55 : 38, distance: 13, halo: true, haloSize: 0.45 });
          F.faceD('@grime', 0.006, c - 0.6, c + 0.6, 0.4, ly - 0.2, 1, [c * 0.3, 0, c * 0.3 + 0.3, 1]);
        }
        if (t === 'meter') {
          F.box('metal_galvanized', c - 0.28, c + 0.28, gy + 1.15, gy + 1.9, 0, 0.2, 'k'); F.box('metal_dark', c + 0.36, c + 0.66, gy + 1.3, gy + 1.75, 0, 0.14, 'k');
          F.box('metal_galvanized', c - 0.02, c + 0.02, gy + 1.9, GROUND_H + 2, 0, 0.04, 'kb');
        }
        if (r.chance(0.55)) { const u = i * sw + 0.25, k = r.pick(['cast_iron', 'metal_galvanized', 'metal_rusty']); F.box(k, u - 0.055, u + 0.055, 0.1, up.yR, 0.03, 0.14, 'kb'); for (let y = 2; y < up.yR; y += 3.2) F.box(k, u - 0.09, u + 0.09, y, y + 0.05, 0, 0.15, 'k'); }
      });
      if (r.chance(0.7)) F.box('metal_galvanized', 0.4, L - 0.4, gy + 3.72, gy + 3.76, 0, 0.04, 'k');
    },
  };
}
