import { buildTimesSquareTower } from './times-square-towers.js';
// Layout of the city beyond the level: a street grid that continues the level's six streets,
// blocks of buildings in three tiers of detail, a handful of landmark towers, cranes and an
// elevated railway. Produces flat arrays of box instances and light points; index.js draws them.
import * as THREE from 'three';
import { buildStreetLife, buildStreetLifeGrid } from './streetlife.js';

export const GRID_X = 100;   // north-south streets every 100 m (the level's are at -100, 0, 100)
export const GRID_Z = 80;    // east-west streets every 80 m (the level's are at -80, 0, 80)
export const EXTENT = 1300;  // the city runs this far from the origin

const lin = (hex) => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const WALLS = {
  brick: [0x6e3a2c, 0x5a3f33, 0x7b4a36, 0x8a6a52, 0x4d362e, 0x93755c],
  stone: [0x9a917f, 0x857d6f, 0xa89f8c, 0x77736b, 0x8d8474],
  concrete: [0x73726e, 0x5f5e5b, 0x86837c, 0x696863, 0x7c7a75],
  glass: [0x1c2630, 0x18222a, 0x232c33, 0x16202a, 0x263038, 0x1e2a2e],
  dark: [0x202226, 0x2a2b2e, 0x1a1c20],
};

// lit signs: red, amber, warm white, cyan, magenta, green, blue, cold white (linear, before the gain)
const SIGN_COLS = [[1.0, 0.10, 0.06], [1.0, 0.55, 0.14], [1.0, 0.88, 0.68], [0.15, 0.85, 1.0], [1.0, 0.16, 0.62], [0.2, 1.0, 0.4], [0.22, 0.42, 1.0], [0.88, 0.94, 1.0], [1.0, 0.10, 0.06], [1.0, 0.88, 0.68]];

export function buildCity(G) {
  const L = G.level, B = L.bounds;
  const rng = G.rng.fork('backdrop-city');
  const boxes = [];   // { x, y, z, sx, sy, sz, yaw, col, style, seed, fH, bW, lit, gH, taper, shadowH }
  const points = [];  // { x, y, z, vx, vy, vz, type, phase, range, size, r, g, b }
  const stats = { buildings: 0 };

  // half-width of the street corridor (kerb to building line) for each grid line
  // A level other than downtown describes its own grid in level.backdrop: { gridX, gridZ, offZ, walkX, walkZ, tall }.
  const cfg = L.backdrop || null;
  const GX = cfg ? cfg.gridX : GRID_X, GZ = cfg ? cfg.gridZ : GRID_Z, OZ = cfg ? cfg.offZ || 0 : 0;
  const lvlZ = cfg ? L.streets.filter((s) => s.axis === 'x') : [], lvlX = cfg ? L.streets.filter((s) => s.axis === 'z') : [];
  const corridorZ = (c) => { if (!cfg) return c === 0 ? 14 : 10; const s = lvlZ.find((q) => q.c === c); return s ? s.half + s.sidewalk : cfg.walkZ; };
  const corridorX = (c) => { if (!cfg) return 10; const s = lvlX.find((q) => q.c === c); return s ? s.half + s.sidewalk : cfg.walkX; };
  const ringDist = (x, z) => Math.max(Math.max(B.minX - x, x - B.maxX, 0), Math.max(B.minZ - z, z - B.maxZ, 0));

  // yBase lifts everything built while it is set: a level's own tower shaft stands on its modelled floors
  let yBase = 0, shaft = false, towerProfile = 0;
  function box(o) {
    const b = { yaw: 0, style: 3, seed: rng() * 100, fH: 3.5, bW: 3, lit: 0.3, gH: 0, taper: 1, shadowH: 40, col: [0.1, 0.1, 0.1], ...o };
    if (yBase) { b.y += yBase; b.gH = 0; b.shadowH = 0; }
    if (towerProfile && b.style < 2.5) b.towerProfile = towerProfile;
    boxes.push(b);
  }
  function point(o) { const q = { vx: 0, vy: 0, vz: 0, type: 0, phase: rng(), range: 1, size: 1, r: 1, g: 1, b: 1, ...o }; if (yBase) q.y += yBase; points.push(q); }

  // A plume of steam: a few soft sprites that rise, spread and fade (type 6 points).
  function steam(x, y, z, height, size, col) {
    const dx = rng.range(-0.25, 0.25), dz = rng.range(-0.25, 0.25), ph = rng();
    for (let i = 0; i < 7; i++) point({ x, y, z, vx: dx, vy: 1, vz: dz, type: 6, phase: ph + i / 7, range: height, size, r: col[0], g: col[1], b: col[2] });
  }

  // Which way a building has to look to face the level: [x, z] axis direction.
  function towardLevel(x, z) {
    const dx = x < B.minX ? 1 : x > B.maxX ? -1 : 0, dz = z < B.minZ ? 1 : z > B.maxZ ? -1 : 0;
    if (dx && (!dz || Math.abs(x) - B.maxX > Math.abs(z) - B.maxZ)) return [dx, 0];
    return [0, dz || 1];
  }
  // A thin panel standing `off` metres out from the centre (ox, oz) on the side that faces (fx, fz).
  function panel(ox, oz, fx, fz, off, y, wide, high, o) {
    box({ x: ox + fx * off, y, z: oz + fz * off, sx: fx ? 0.5 : wide, sy: high, sz: fx ? wide : 0.5, ...o });
  }

  // How tall the city wants to be at (x, z): taller and denser toward the west and north.
  function district(x, z) {
    const wf = THREE.MathUtils.clamp(-x / 700, -0.6, 1), nf = THREE.MathUtils.clamp(-z / 700, -0.6, 1);
    const k = Math.max(wf, 0) * 0.9 + Math.max(nf, 0) * 0.75 - Math.max(-wf, 0) * 0.25 - Math.max(-nf, 0) * 0.35;
    // (a level on a river: the city gets lower toward the water, as Manhattan's west side does)
    // (within 1100 m of the water; east of that, the city is as it always was)
    if (cfg?.west != null && x - cfg.west < 1100) { const rv = THREE.MathUtils.clamp((x - cfg.west) / 1100, 0, 1); const kk = k * rv - (1 - rv) * 0.5, t = cfg.tall || 1;
      return { base: (40 + 14 * kk) * t * (0.55 + 0.45 * rv), tallP: THREE.MathUtils.clamp(0.3 + 0.12 * kk, 0.15, 0.5) * (0.3 + 0.7 * rv), tallMax: (150 + 60 * t + 40 * Math.max(kk, 0)) * (0.6 + 0.4 * rv) }; }
    if (cfg) { const t = cfg.tall || 1; return { base: (40 + 14 * k) * t, tallP: THREE.MathUtils.clamp(0.3 + 0.12 * k, 0.15, 0.5), tallMax: 150 + 60 * t + 40 * Math.max(k, 0) }; }
    return { base: 36 + 26 * k, tallP: THREE.MathUtils.clamp(0.13 + 0.2 * k, 0.04, 0.42), tallMax: 150 + 110 * Math.max(k, 0) };
  }
  // Keep the view from the high southern review camera and the afterglow down Meridian open.
  function heightCap(x, z) {
    let cap = 400;
    if (!cfg && z > B.maxZ && z < 430 && Math.abs(x) < 260) cap = Math.min(cap, 78);
    // Between the bus terminal and the approach ramps, the low blocks keep the terminal roof visible from 42nd.
    if (L.terminalJunction && x < L.grid.AVE.eighth && x > L.grid.AVE.tenth &&
        z > L.grid.ST[41] && z < L.grid.ST[41] + 330) cap = Math.min(cap, 55);
    return cap;
  }

  // ---- one building on a lot --------------------------------------------------------------
  function building(r, x0, x1, z0, z1, H, tier, force) {
    const w = x1 - x0, dp = z1 - z0, cx = (x0 + x1) / 2, cz = (z0 + z1) / 2;
    if (w < 4 || dp < 4) return;
    stats.buildings++;
    const seed = r() * 97 + 1;
    const kind = force ? force : H > 95 ? r.pick(['glass', 'glass', 'deco', 'modern', 'glass'])
      : H > 48 ? r.pick(['glass', 'modern', 'masonry', 'deco', 'modern', 'glass'])
        : r.pick(['masonry', 'masonry', 'masonry', 'modern', 'glass']);
    let col, style, fH, bW, lit;
    if (kind === 'masonry') { col = lin(r.pick(r.chance(0.65) ? WALLS.brick : WALLS.stone)); style = 0; fH = r.range(3.3, 3.8); bW = r.range(2.3, 3.4); lit = r.range(0.16, 0.32); }
    else if (kind === 'deco') { col = lin(r.pick(WALLS.stone)); style = 0; fH = r.range(3.5, 4.0); bW = r.range(2.2, 3.0); lit = r.range(0.14, 0.28); }
    else if (kind === 'modern') { col = lin(r.pick(WALLS.concrete)); style = 1; fH = r.range(3.4, 3.9); bW = r.range(3.2, 6.0); lit = r.range(0.16, 0.38); }
    else { col = lin(r.pick(WALLS.glass)); style = 2; fH = r.range(3.7, 4.2); bW = r.range(1.5, 3.0); lit = r.range(0.10, 0.32); }
    if (r.chance(0.07)) lit *= 0.25;           // a dark building: vacant, or everyone has gone home
    if (r.chance(0.06)) lit = Math.min(0.8, lit * 2.2);
    const shadowH = r.range(22, 58);
    const common = { col, style, seed, fH, bW, lit, shadowH };
    const gH = 4.6;
    let topY = H, tx = w, tz = dp, ox = cx, oz = cz;
    // signs, screens and roofscape draw from their own stream, so adding them never moves the skyline
    const d = r.fork(`d${Math.round(x0)},${Math.round(z0)}`);
    let flatTop = true, signOK = true, shaftY = 0;

    const steps = tier === 2 ? 0 : (kind === 'deco' ? r.int(2, 3) : H > 60 && r.chance(0.55) ? r.int(1, 2) : H > 30 && r.chance(0.25) ? 1 : 0);
    if (steps === 0) {
      // tall plain shafts get a plan that is not just a rectangle
      const shape = H > 62 ? r() : 1;
      if (shape < 0.2) {                         // cruciform
        box({ ...common, x: cx, y: 0, z: cz, sx: w * 0.68, sy: H, sz: dp, gH });
        box({ ...common, x: cx, y: 0, z: cz, sx: w, sy: H * r.range(0.84, 0.96), sz: dp * 0.68, gH });
        tx = w * 0.68; tz = dp * 0.68; signOK = false;
      } else if (shape < 0.33) {                 // square turned 45 degrees on a low podium
        const s = Math.min(w, dp) * 0.7;
        box({ ...common, x: cx, y: 0, z: cz, sx: w, sy: Math.min(14, H * 0.2), sz: dp, gH });
        box({ ...common, x: cx, y: Math.min(14, H * 0.2), z: cz, sx: s, sy: H - Math.min(14, H * 0.2), sz: s, yaw: Math.PI / 4 });
        tx = tz = s * 0.62; flatTop = false;
      } else if (shape < 0.5) {                  // slab with a lower wing
        const k = r.range(0.52, 0.66), side = r.chance(0.5) ? -1 : 1, hw = H * r.range(0.45, 0.72);
        if (w >= dp) {
          box({ ...common, x: cx + side * w * (1 - k) / 2, y: 0, z: cz, sx: w * k, sy: H, sz: dp, gH });
          box({ ...common, x: cx - side * w * k / 2, y: 0, z: cz, sx: w * (1 - k), sy: hw, sz: dp * 0.9, gH });
          ox = cx + side * w * (1 - k) / 2; tx = w * k;
        } else {
          box({ ...common, x: cx, y: 0, z: cz + side * dp * (1 - k) / 2, sx: w, sy: H, sz: dp * k, gH });
          box({ ...common, x: cx, y: 0, z: cz - side * dp * k / 2, sx: w * 0.9, sy: hw, sz: dp * (1 - k), gH });
          oz = cz + side * dp * (1 - k) / 2; tz = dp * k;
        }
      } else if (tier === 0 && H > 30 && w > 14 && dp > 14 && d.chance(0.5)) {
        // right behind the level a plain box is the first thing the eye catches: a podium to the
        // building line and the upper floors set back from it, off-centre
        const py = Math.max(8.1, Math.round(H * d.range(0.22, 0.55) / fH) * fH);
        const inx = Math.min(w * 0.22, d.range(2.2, 5.5)), inz = Math.min(dp * 0.22, d.range(2.2, 5.5));
        box({ ...common, x: cx, y: 0, z: cz, sx: w, sy: py, sz: dp, gH });
        ox = cx + d.range(-0.5, 0.5) * inx; oz = cz + d.range(-0.5, 0.5) * inz; tx = w - inx; tz = dp - inz; shaftY = py;
        box({ ...common, x: ox, y: py, z: oz, sx: tx, sy: H - py, sz: tz });
      } else box({ ...common, x: cx, y: 0, z: cz, sx: w, sy: H, sz: dp, gH });
    } else {
      // podium, then one or more shafts stepping in
      let y = 0, cw = w, cd = dp;
      const cuts = [];
      for (let i = 0; i < steps; i++) cuts.push(H * (kind === 'deco' ? [0.42, 0.7, 0.86][i] : [r.range(0.14, 0.4), r.range(0.7, 0.85)][i]));
      cuts.push(H);
      for (let i = 0; i < cuts.length; i++) {
        box({ ...common, x: ox, y, z: oz, sx: cw, sy: cuts[i] - y, sz: cd, gH: i === 0 ? gH : 0 });
        shaftY = y; y = cuts[i]; tx = cw; tz = cd;
        if (i === cuts.length - 1) break;
        const inx = cw * r.range(0.1, 0.24), inz = cd * r.range(0.1, 0.24);
        if (kind !== 'deco') { ox += r.range(-0.4, 0.4) * inx; oz += r.range(-0.4, 0.4) * inz; }
        cw -= inx; cd -= inz;
      }
    }

    // a line of light round the top of some towers
    if (H > 70 && kind !== 'deco' && r.chance(0.22)) {
      const bc = r.pick([[1.0, 0.92, 0.78], [0.75, 0.88, 1.0], [1.0, 0.66, 0.3], [1.0, 0.2, 0.12], [0.5, 1.0, 0.9]]);
      box({ x: ox, y: H - 1.5, z: oz, sx: tx + 0.3, sy: 0.9, sz: tz + 0.3, style: 6, col: bc.map((c) => c * 1.3), bW: 100 });
    }

    // ---- what stands on the roof
    if (tier === 2) { if (H > 95) point({ x: ox, y: H + 1.5, z: oz, type: 3, size: 2.2 }); return; }
    const dark = lin(r.pick(WALLS.dark));
    if (kind === 'deco' && H > 60) {
      // stepped crown, pyramid and needle, floodlit
      const cwid = Math.min(tx, tz) * 0.62;
      box({ x: ox, y: topY, z: oz, sx: cwid, sy: cwid * 0.5, sz: cwid, style: 4, col });
      box({ x: ox, y: topY + cwid * 0.5, z: oz, sx: cwid * 0.7, sy: cwid * 1.1, sz: cwid * 0.7, taper: 0.12, style: 4, col });
      const sp = r.range(14, 34);
      box({ x: ox, y: topY + cwid * 1.6, z: oz, sx: 0.9, sy: sp, sz: 0.9, taper: 0.2, col: dark });
      topY += cwid * 1.6 + sp;
    } else if (kind === 'glass' && H > 80 && r.chance(0.5)) {
      // tapered glass crown
      const ch = r.range(10, 26);
      box({ ...common, x: ox, y: topY, z: oz, sx: tx * 0.85, sy: ch, sz: tz * 0.85, taper: r.range(0.35, 0.7), gH: 0, lit: 0.05 });
      topY += ch;
      if (r.chance(0.6)) { const m = r.range(12, 30); box({ x: ox, y: topY, z: oz, sx: 0.7, sy: m, sz: 0.7, taper: 0.3, col: dark }); topY += m; }
    } else {
      // mechanical penthouse, a few units, maybe a water tank or mast
      const n = tier === 0 ? r.int(1, 3) : r.int(0, 1);
      for (let i = 0; i < n; i++) {
        const pw = Math.min(tx, 30) * r.range(0.18, 0.5), pd = Math.min(tz, 30) * r.range(0.18, 0.5), ph = r.range(2.2, 6.5);
        box({ x: ox + r.range(-0.25, 0.25) * tx * 0.8, y: topY, z: oz + r.range(-0.25, 0.25) * tz * 0.8, sx: pw, sy: ph, sz: pd, col: r.chance(0.5) ? dark : col.map((c) => c * 0.7) });
      }
      if (kind === 'masonry' && H < 60 && r.chance(0.4)) {
        // timber water tank on a steel frame
        const tx0 = ox + r.range(-0.3, 0.3) * tx * 0.8, tz0 = oz + r.range(-0.3, 0.3) * tz * 0.8;
        box({ x: tx0, y: topY, z: tz0, sx: 2.6, sy: 3.2, sz: 2.6, col: dark });
        box({ x: tx0, y: topY + 3.2, z: tz0, sx: 3.4, sy: 3.6, sz: 3.4, col: lin(0x3a2c22), yaw: 0.78 });
        box({ x: tx0, y: topY + 6.8, z: tz0, sx: 3.6, sy: 1.3, sz: 3.6, col: dark, taper: 0.1, yaw: 0.78 });
      }
      if (tier === 0 && H < 70 && r.chance(0.1)) steam(ox + r.range(-0.2, 0.2) * tx, topY + 1, oz + r.range(-0.2, 0.2) * tz, r.range(14, 24), r.range(3.5, 6), [0.55, 0.58, 0.68]);
      if (H > 70 && r.chance(0.5)) { const m = r.range(8, 26); box({ x: ox + r.range(-0.2, 0.2) * tx, y: topY, z: oz, sx: 0.6, sy: m, sz: 0.6, taper: 0.35, col: dark }); topY += m; }
    }

    // ---- signs and screens on the side that looks at the level
    const [fx, fz] = towardLevel(cx, cz);
    const faceW = fx ? tz : tx, sideOff = (fx ? tx : tz) / 2 + 0.3;
    if (flatTop && signOK && kind !== 'deco') {
      if (H > 84 && d.chance(0.34)) {
        // name board under the parapet: block letters, no alphabet
        const bw = faceW * d.range(0.4, 0.7), lh = Math.min(bw / d.int(5, 9) / 0.74, 4.8);
        panel(ox, oz, fx, fz, sideOff, H - lh - 2.4, bw, lh, { style: 8, col: d.pick(SIGN_COLS), lit: d.range(1.8, 2.8), seed: d() * 90 });
      } else if (H > 70 && d.chance(0.2)) {
        // a second kind of lit top: a band of light right round
        const bc = d.pick(SIGN_COLS);
        box({ x: ox, y: H - 1.3, z: oz, sx: tx + 0.3, sy: 0.8, sz: tz + 0.3, style: 6, col: bc.map((c) => c * 1.4), bW: 100 });
      }
      if (!shaft && H > 44 && kind !== 'masonry' && d.chance(tier === 0 ? 0.16 : 0.09)) {
        // advertising screen high on the shaft
        const bw = Math.min(faceW * 0.84, d.range(12, 24)), bh = bw * d.range(0.5, 0.78);
        const y0 = Math.max(shaftY + 2, H - bh - d.range(7, 26));
        if (y0 + bh < H - 3) panel(ox, oz, fx, fz, sideOff, y0, bw, bh, { style: 7, fH: d.chance(0.65) ? d.range(6, 11) : 0, lit: d.range(2.0, 3.0), seed: d() * 90 });
      }
      if (!shaft && tier === 0 && H < 56 && d.chance(0.2)) {
        // billboard on the roof, on two legs, lit from its own gantry
        const bw = Math.min(faceW * 0.8, d.range(9, 15)), bh = bw * d.range(0.36, 0.5), in_ = sideOff - 1.6;
        for (const s of [-0.32, 0.32]) box({ x: ox + fx * (in_ - 0.5) + (fx ? 0 : s * bw), y: H, z: oz + fz * (in_ - 0.5) + (fx ? s * bw : 0), sx: 0.3, sy: 2.2 + bh, sz: 0.3, col: dark });
        panel(ox, oz, fx, fz, in_, H + 2.2, bw, bh, { style: 7, fH: d.chance(0.3) ? d.range(7, 12) : 0, lit: d.range(1.2, 2.0), seed: d() * 90 });
      }
    }
    // ---- roofscape right behind the level: coping, stair bulkhead, condensers, an aerial
    if (tier === 0 && flatTop && kind !== 'deco' && !(kind === 'glass' && H > 80)) {
      if (kind === 'masonry') box({ x: ox, y: H - 0.5, z: oz, sx: tx + 0.7, sy: 0.5, sz: tz + 0.7, col: col.map((c) => Math.min(c * 1.25 + 0.01, 1)) });
      const bx = ox + d.range(-0.28, 0.28) * tx, bz = oz + d.range(-0.28, 0.28) * tz;
      box({ x: bx, y: H, z: bz, sx: 3.2, sy: d.range(2.6, 3.6), sz: 4.4, col: col.map((c) => c * 0.75) });
      const alongX = tx > tz, span = (alongX ? tx : tz) * 0.6, n = Math.min(d.int(2, 6), Math.floor(span / 2.3));
      const u0 = (alongX ? ox : oz) - span / 2, v0 = (alongX ? oz : ox) + d.range(-0.3, 0.3) * (alongX ? tz : tx);
      for (let i = 0; i < n; i++) box({ x: alongX ? u0 + i * 2.3 : v0, y: H, z: alongX ? v0 : u0 + i * 2.3, sx: 1.7, sy: d.range(1.1, 1.7), sz: 1.7, col: lin(0x45474a) });
      if (d.chance(0.4)) box({ x: bx + 0.8, y: H, z: bz + 1.2, sx: 0.14, sy: d.range(6, 14), sz: 0.14, col: dark });
    }
    if (topY > 88) {
      point({ x: ox, y: topY + 0.8, z: oz, type: 3, size: 2.4 });
      if (H > 150) { point({ x: ox - tx * 0.4, y: H + 1, z: oz - tz * 0.4, type: 3, size: 1.8 }); point({ x: ox + tx * 0.4, y: H + 1, z: oz + tz * 0.4, type: 3, size: 1.8 }); }
    }
  }

  function lotHeight(r, x, z, tier) {
    const d = district(x, z);
    let H = d.base * r.range(0.5, 1.45);
    if (r.chance(d.tallP)) H = r.range(80, d.tallMax);
    if (tier === 0) H = Math.max(H, 26);          // right behind the level: tall enough to close the gaps
    return Math.min(H, heightCap(x, z));
  }

  // ---- fill one block ------------------------------------------------------------------------
  function fillBlock(x0, x1, z0, z1, reserved) {
    const cx = (x0 + x1) / 2, cz = (z0 + z1) / 2, D = ringDist(cx, cz);
    const tier = D < 240 ? 0 : D < 640 ? 1 : 2;
    const r = rng.fork(`b${x0},${z0}`);
    const w = x1 - x0, dp = z1 - z0;
    const free = (ax0, ax1, az0, az1) => !reserved.some((q) => ax0 < q.x1 && ax1 > q.x0 && az0 < q.z1 && az1 > q.z0);
    if (tier === 2) {
      // far: one low mass for the block and now and then a tower
      const d = district(cx, cz);
      if (free(x0, x1, z0, z1)) box({ x: cx, y: 0, z: cz, sx: w - 2, sy: d.base * r.range(0.3, 0.75), sz: dp - 2, style: r.chance(0.5) ? 0 : 1, col: lin(r.pick(r.chance(0.5) ? WALLS.brick : WALLS.concrete)), fH: 3.6, bW: 3.2, lit: r.range(0.12, 0.28), gH: 4.6, seed: r() * 97 });
      const n = r.chance(d.tallP * 2.2) ? (r.chance(0.3) ? 2 : 1) : 0;
      for (let i = 0; i < n; i++) {
        const tw = r.range(26, 44), td = r.range(24, 40);
        const bx = r.range(x0 + tw / 2, x1 - tw / 2), bz = r.range(z0 + td / 2, z1 - td / 2);
        if (free(bx - tw / 2, bx + tw / 2, bz - td / 2, bz + td / 2)) building(r, bx - tw / 2, bx + tw / 2, bz - td / 2, bz + td / 2, r.range(80, d.tallMax), 2);
      }
      return;
    }
    // near and mid: rows of lots. Long side decides the direction of the rows.
    const minW = tier === 0 ? 15 : 24, maxW = tier === 0 ? 32 : 46;
    const alongX = w >= dp;
    const span = alongX ? [x0, x1] : [z0, z1], depth = alongX ? [z0, z1] : [x0, x1];
    const dlen = depth[1] - depth[0];
    const rows = dlen >= 44 ? [[depth[0], depth[0] + dlen / 2], [depth[0] + dlen / 2, depth[1]]] : [depth];
    for (const [d0, d1] of rows) {
      let a = span[0];
      while (a < span[1] - 0.5) {
        let lw = r.range(minW, maxW);
        if (span[1] - (a + lw) < minW) lw = span[1] - a;
        const b = a + lw;
        const bx0 = alongX ? a : d0, bx1 = alongX ? b : d1, bz0 = alongX ? d0 : a, bz1 = alongX ? d1 : b;
        const H = lotHeight(r, (bx0 + bx1) / 2, (bz0 + bz1) / 2, tier);
        // low buildings do not run the full depth of the lot: leaves light wells and back yards
        const shrink = H < 40 && rows.length > 1 && r.chance(0.5) ? r.range(3, 9) : 0;
        const inner = d0 === depth[0] ? 1 : 0;   // which end of the depth is the block interior
        let c0 = bx0, c1 = bx1, e0 = bz0, e1 = bz1;
        if (alongX) { if (inner) e1 -= shrink; else e0 += shrink; } else { if (inner) c1 -= shrink; else c0 += shrink; }
        if (free(c0, c1, e0, e1) && !r.chance(tier === 0 ? 0.03 : 0.06)) building(r, c0, c1, e0, e1, H, tier);
        a = b;
      }
    }
  }

  if (L.island) return buildCore();

  // ---- landmark towers: a few silhouettes you could draw from memory ---------------------------
  const reserved = [];
  function reserve(x, z, w, d) { reserved.push({ x0: x - w / 2 - 3, x1: x + w / 2 + 3, z0: z - d / 2 - 3, z1: z + d / 2 + 3 }); }
  function decoTower(x, z, w, H, seed) {
    reserve(x, z, w, w);
    const col = lin(0x91897a), c = { col, style: 0, seed, fH: 3.8, bW: 2.6, lit: 0.3, shadowH: 30 };
    const cuts = [0.3, 0.55, 0.74, 0.88, 1].map((k) => k * H); let y = 0, cw = w;
    cuts.forEach((t, i) => { box({ ...c, x, y, z, sx: cw, sy: t - y, sz: cw, gH: i ? 0 : 4.6 }); y = t; cw *= 0.8; });
    box({ x, y: H, z, sx: cw, sy: cw * 0.6, sz: cw, style: 4, col });
    box({ x, y: H + cw * 0.6, z, sx: cw * 0.8, sy: cw * 1.9, sz: cw * 0.8, taper: 0.08, style: 4, col });
    box({ x, y: H + cw * 2.5, z, sx: 1.2, sy: 46, sz: 1.2, taper: 0.15, col: lin(0x202226) });
    point({ x, y: H + cw * 2.5 + 47, z, type: 3, size: 3 });
    point({ x, y: H + cw * 2.5 + 20, z, type: 3, size: 2, phase: 0.5 });
  }
  function slabTower(x, z, w, d, H, seed, masts, screen) {
    reserve(x, z, w, d);
    {
      // its name in lights under the crown, and on some a screen the size of a tennis court
      const [fx, fz] = towardLevel(x, z), fw = fx ? d : w, off = (fx ? w : d) / 2 + 0.3;
      panel(x, z, fx, fz, off, H - 7.6, fw * 0.62, 4.4, { style: 8, col: SIGN_COLS[Math.floor(seed) % SIGN_COLS.length], lit: 2.4, seed });
      if (screen) panel(x, z, fx, fz, off, H * 0.6, fw * 0.82, fw * 0.5, { style: 7, fH: 9, lit: 2.8, seed: seed + 3 });
    }
    const col = lin(0x1a242c), c = { col, style: 2, seed, fH: 4.0, bW: 1.8, lit: 0.34, shadowH: 30 };
    box({ ...c, x, y: 0, z, sx: w + 14, sy: 22, sz: d + 10, gH: 4.6 });
    box({ ...c, x, y: 22, z, sx: w, sy: H - 22, sz: d });
    box({ x, y: H, z, sx: w * 0.8, sy: 5, sz: d * 0.6, col: lin(0x1c1e22) });
    box({ x, y: H + 5, z, sx: w * 0.8, sy: 2.4, sz: d * 0.6 + 0.4, style: 6, col: [1.0, 0.9, 0.75], bW: 100 });   // lit crown band
    for (let i = 0; i < masts; i++) {
      const mx = x + (masts === 1 ? 0 : (i - 0.5) * w * 0.45);
      box({ x: mx, y: H + 5, z, sx: 1.0, sy: 38, sz: 1.0, taper: 0.2, col: lin(0x202226) });
      point({ x: mx, y: H + 44, z, type: 3, size: 2.6, phase: i * 0.5 });
    }
  }
  function needleTower(x, z, w, H, seed) {
    reserve(x, z, w, w);
    const col = lin(0x1e2a30), c = { col, style: 2, seed, fH: 4.0, bW: 2.0, lit: 0.3, shadowH: 30 };
    box({ ...c, x, y: 0, z, sx: w, sy: H * 0.72, sz: w, gH: 4.6 });
    box({ ...c, x, y: H * 0.72, z, sx: w, sy: H * 0.28, sz: w, taper: 0.45 });
    box({ x, y: H, z, sx: w * 0.4, sy: 30, sz: w * 0.4, taper: 0.05, style: 4, col: lin(0x8a8f96) });
    point({ x, y: H + 31, z, type: 3, size: 3 });
  }
  function twinTowers(x, z, H, seed) {
    reserve(x, z, 80, 34);
    for (const s of [-1, 1]) {
      const c = { col: lin(0x6b6a66), style: 1, seed: seed + s, fH: 3.7, bW: 3.6, lit: 0.4, shadowH: 30 };
      box({ ...c, x: x + s * 24, y: 0, z, sx: 28, sy: H + s * 9, sz: 28, gH: 4.6 });
      box({ x: x + s * 24, y: H + s * 9, z, sx: 14, sy: 6, sz: 14, col: lin(0x202226) });
      point({ x: x + s * 24, y: H + s * 9 + 7, z, type: 3, size: 2.4, phase: s * 0.25 });
    }
    box({ col: lin(0x6b6a66), style: 1, seed, fH: 3.7, bW: 3.6, lit: 0.5, x, y: 0, z, sx: 78, sy: 18, sz: 34, gH: 4.6 });
  }
  // West: flank Meridian without standing in the afterglow. North: up 4th St. Others around the ring.
  // (every footprint sits inside one block of the grid)
  if (!cfg) {
  decoTower(-545, -46, 42, 190, 11.3);
  slabTower(-350, 42, 44, 30, 168, 23.1, 2, true);
  needleTower(-760, 42, 46, 250, 31.7);
  twinTowers(-650, -205, 150, 41.9);
  needleTower(52, -520, 40, 225, 52.3);
  decoTower(-62, -440, 36, 150, 63.7);
  slabTower(-350, -360, 56, 30, 205, 71.1, 1);
  slabTower(455, -42, 40, 30, 138, 83.9, 1, true);
  decoTower(560, 280, 34, 120, 91.3);
  twinTowers(-150, 610, 105, 97.7);
  needleTower(350, -440, 38, 180, 17.9);
  slabTower(-850, -440, 60, 34, 230, 29.3, 2);
  crane(-262, -196, 118, 2.2);
  crane(238, -212, 104, -0.9);
  crane(-428, 196, 126, 0.6);

  }

  // ---- cranes ---------------------------------------------------------------------------------
  function crane(x, z, H, yaw) {
    const steel = lin(0x8a6a1c), dk = lin(0x202226);
    box({ x, y: 0, z, sx: 30, sy: H * 0.7, sz: 26, style: 1, col: lin(0x5c5b58), lit: 0.04, gH: 0, fH: 3.8, bW: 4 });   // the unfinished frame it serves
    reserve(x, z, 30, 26);
    box({ x: x + 12, y: 0, z: z + 10, sx: 1.8, sy: H, sz: 1.8, col: steel });
    const jib = 52, cj = 16, c = Math.cos(yaw), s = Math.sin(yaw);
    const mx = x + 12, mz = z + 10;
    box({ x: mx + s * (jib / 2 - cj / 2), y: H, z: mz + c * (jib / 2 - cj / 2), sx: 1.3, sy: 1.5, sz: jib + cj, yaw, col: steel });
    box({ x: mx, y: H + 1.5, z: mz, sx: 1.2, sy: 8, sz: 1.2, taper: 0.3, col: steel });
    box({ x: mx - s * (cj - 2), y: H - 3, z: mz - c * (cj - 2), sx: 2.2, sy: 3, sz: 4.5, yaw, col: dk });
    box({ x: mx + s * 2.5, y: H - 2.6, z: mz + c * 2.5, sx: 1.9, sy: 2.4, sz: 2.2, yaw, col: dk });
    point({ x: mx, y: H + 10, z: mz, type: 3, size: 2.2 });
    point({ x: mx + s * jib, y: H + 2, z: mz + c * jib, type: 3, size: 1.8, phase: 0.4 });
    point({ x: mx + s * jib * 0.5, y: H + 0.2, z: mz + c * jib * 0.5, type: 0, size: 1.6, r: 1, g: 0.95, b: 0.85 });
  }

  // ---- every block of the grid outside the level ---------------------------------------------
  const xs = [], zs = [];
  if (!cfg) {
    for (let x = -EXTENT; x <= EXTENT; x += GRID_X) xs.push(x);
    for (let z = -Math.floor(EXTENT / GRID_Z) * GRID_Z; z <= EXTENT; z += GRID_Z) zs.push(z);
  } else if (cfg.avenues) {
    // a level that lists its avenues (the city): those, the regular grid east of them, and nothing west of the
    // westernmost (the riverside highway: beyond it are the park and the river)
    const av = cfg.avenues, last = av[av.length - 1];
    xs.push(...av);
    for (let x = last + GX; x <= EXTENT + GX; x += GX) xs.push(x);
    for (const s of lvlZ) zs.push(s.c);
    for (let z = OZ - Math.floor((EXTENT + OZ) / GZ) * GZ; z <= EXTENT; z += GZ) if (z < B.minZ || z > B.maxZ) zs.push(z);
    zs.sort((a, b) => a - b);
  } else {
    // the level's own streets where they leave it, and a regular grid beyond
    for (let x = -Math.floor(EXTENT / GX) * GX; x <= EXTENT; x += GX) xs.push(x);
    for (const s of lvlZ) zs.push(s.c);
    for (let z = OZ - Math.floor((EXTENT + OZ) / GZ) * GZ; z <= EXTENT; z += GZ) if (z < B.minZ || z > B.maxZ) zs.push(z);
    zs.sort((a, b) => a - b);
  }
  for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < zs.length - 1; j++) {
    let x0 = xs[i] + corridorX(xs[i]), x1 = xs[i + 1] - corridorX(xs[i + 1]);
    let z0 = zs[j] + corridorZ(zs[j]), z1 = zs[j + 1] - corridorZ(zs[j + 1]);
    // The outermost playable lots end halfway through a grid block. Clip the
    // background row before subdividing it, otherwise both facades share the
    // same street plane. Keep whole blocks outside the east/west edges.
    if (x0 < B.maxX && x1 > B.minX && z0 < B.maxZ && z1 > B.minZ) {
      if (z0 < B.minZ) z1 = B.minZ;
      else if (z1 > B.maxZ) z0 = B.maxZ;
      else if (x0 < B.minX) x1 = B.minX;
      else if (x1 > B.maxX) x0 = B.maxX;
      else continue;
    }
    if (x1 - x0 < 6 || z1 - z0 < 6) continue;
    // The non-playable strip beyond 41st continues the low South Wing to 40th.
    // Without this footprint the perimeter generator builds office towers through the bus terminal.
    const terminal=L.terminalJunction;
    if (terminal && x1 <= terminal.x && x0 >= L.grid.AVE.ninth && z0 >= L.grid.ST[41] && z0 < L.grid.ST[41]+85) {
      if(z1>B.maxZ) box({x:(x0+x1)/2,y:0,z:(Math.max(B.maxZ,z0)+z1)/2,sx:x1-x0,sy:20,
        sz:z1-Math.max(B.maxZ,z0),style:3,col:[.14,.16,.16],seed:21,lit:.13});
      continue;
    }
    fillBlock(x0, x1, z0, z1, reserved);
  }

  // ---- the far shore, across the river from a level on a river (cfg.farShore) -------------------------------
  // Low waterfront blocks at the water's edge, a dark wooded cliff behind them, and a ridge town on top with the
  // odd tower: what the far bank of the Hudson looks like from the west side, a mile and a half away.
  if (cfg?.farShore != null) {
    const r = rng.fork('far-shore'), X0 = cfg.farShore, Z0 = -1700, Z1 = 1700, CLIFF = 52;
    // the cliff face and the slope at its foot
    box({ x: X0 - 150, y: 0, z: 0, sx: 90, sy: CLIFF, sz: Z1 - Z0, style: 3, col: [0.035, 0.042, 0.03], seed: 3, lit: 0 });
    box({ x: X0 - 92, y: 0, z: 0, sx: 40, sy: CLIFF * 0.45, sz: Z1 - Z0, style: 3, col: [0.04, 0.046, 0.034], seed: 5, lit: 0, taper: 0.4 });
    // waterfront: rows of mid-rise blocks with gaps, ferry sheds
    for (let z = Z0; z < Z1;) {
      const w = r.range(40, 110), gap = r.range(20, 70);
      if (r.chance(0.75)) building(r, X0 - r.range(55, 75), X0 - r.range(6, 14), z, z + w, r.range(14, 48), 1);
      z += w + gap;
    }
    // the ridge town: low blocks, now and then a tower
    yBase = CLIFF;
    for (let z = Z0; z < Z1; z += r.range(30, 70)) {
      const x1 = X0 - 200 - r.range(0, 20), x0 = x1 - r.range(40, 90), dz = r.range(24, 50);
      building(r, x0, x1, z, z + dz, r.chance(0.08) ? r.range(70, 120) : r.range(9, 26), 2);
    }
    yBase = 0;
    for (const p of [[X0 - 30, -900], [X0 - 30, -300], [X0 - 30, 420], [X0 - 30, 1100]]) point({ x: p[0], y: 1.2, z: p[1], type: 0, size: 1.4, r: 1.0, g: 0.8, b: 0.55 });
  }

  // ---- blade signs over the pavements of the six streets that leave the level: tall, thin, lit,
  // lettered top to bottom, and square to the street so they face anyone looking along it
  {
    const d = rng.fork('blades');
    for (const s of L.streets) for (const out of [-1, 1]) {
      const edge = s.axis === 'x' ? (out < 0 ? B.minX : B.maxX) : (out < 0 ? B.minZ : B.maxZ);
      if ((out < 0 ? s.from > edge + 1 : s.to < edge - 1) || (cfg?.west != null && s.axis === 'x' && out < 0)) continue;   // (an arm that ends inside the level, or runs into the river)
      const line = s.half + s.sidewalk, k = s.axis === 'x' ? GRID_X : GRID_Z;
      for (let t = d.range(34, 50); t < 560; t += d.range(14, 44)) {
        const pos = edge + out * t, side = d.chance(0.5) ? -1 : 1;
        const hgt = d.range(4.5, 12.5), y = d.range(5.2, 9.5), wid = d.range(1.2, 1.9);
        const col = d.pick(SIGN_COLS), lit = d.range(1.8, 3.2), seed = d() * 90;
        if (!cfg && Math.abs(pos - Math.round(pos / k) * k) < 15) continue;          // a crossing
        if (cfg && (s.axis === 'x' ? xs : zs).some((c) => Math.abs(pos - c) < 19)) continue;
        const off = s.c + side * (line - wid / 2 - 0.25);
        const px = s.axis === 'x' ? pos : off, pz = s.axis === 'x' ? off : pos;
        const wx = s.axis === 'x' ? pos : s.c + side * (line + 4), wz = s.axis === 'x' ? s.c + side * (line + 4) : pos;
        if (!cfg && Math.abs(px - 300) < 14) continue;                                  // the elevated railway
        if (reserved.some((q) => wx > q.x0 - 8 && wx < q.x1 + 8 && wz > q.z0 - 8 && wz < q.z1 + 8)) continue;
        box({ x: px, y, z: pz, sx: s.axis === 'x' ? 0.3 : wid, sy: hgt, sz: s.axis === 'x' ? wid : 0.3, style: 8, col, lit, seed });
      }
    }
  }

  // ---- elevated railway east of the level, crossing Meridian, Alder and Cask -----------------
  const EL_X = 300, EL_Y = 8.6;
  if (!cfg) {
    const steel = lin(0x23282a);
    box({ x: EL_X, y: EL_Y, z: 0, sx: 8.4, sy: 1.5, sz: 1500, col: steel });
    box({ x: EL_X - 4.1, y: EL_Y + 1.5, z: 0, sx: 0.25, sy: 1.1, sz: 1500, col: steel });
    box({ x: EL_X + 4.1, y: EL_Y + 1.5, z: 0, sx: 0.25, sy: 1.1, sz: 1500, col: steel });
    for (let z = -730; z <= 730; z += 20) {
      for (const s of [-1, 1]) box({ x: EL_X + s * 3.4, y: 0, z, sx: 0.7, sy: EL_Y, sz: 0.7, col: steel });
      box({ x: EL_X, y: EL_Y - 0.9, z, sx: 8.2, sy: 0.9, sz: 0.8, col: steel });
    }
    // station canopy over Meridian
    box({ x: EL_X, y: EL_Y + 1.5, z: 0, sx: 10.5, sy: 0.4, sz: 46, col: steel });
    box({ x: EL_X, y: EL_Y + 5.0, z: 0, sx: 11.5, sy: 0.5, sz: 46, col: lin(0x2c3a36) });
    box({ x: EL_X - 5.4, y: EL_Y + 2.5, z: 0, sx: 0.3, sy: 1.7, sz: 46, style: 6, col: [0.5, 0.56, 0.5], bW: 2.2 });
    box({ x: EL_X + 5.4, y: EL_Y + 2.5, z: 0, sx: 0.3, sy: 1.7, sz: 46, style: 6, col: [0.5, 0.56, 0.5], bW: 2.2 });
    // two trains: rows of lit windows running north and south
    for (const [dir, ph, off] of [[1, 0.0, -1.9], [-1, 0.55, 1.9]]) {
      for (let c = 0; c < 6; c++) for (let w = 0; w < 7; w++) {
        point({ x: EL_X + off, y: EL_Y + 3.4, z: -700, vz: dir * 16, type: 4, phase: ph + (dir * -(c * 17 + w * 2.1)) / 1400, range: 1400, size: 0.5, r: 1.0, g: 0.93, b: 0.74 });
      }
    }
  }

  // ---- pavements for the first stretch of every arm, so the kerb does not just stop -------------
  const pave = lin(0x55524d);
  for (const s of L.streets) {
    for (const dir of [-1, 1]) {
      const from = s.axis === 'x' ? (dir < 0 ? B.minX : B.maxX) : (dir < 0 ? B.minZ : B.maxZ);
      if ((dir < 0 ? s.from > from + 1 : s.to < from - 1) || (cfg?.west != null && s.axis === 'x' && dir < 0)) continue;
      const len = 190, mid = from + dir * len / 2;
      for (const side of [-1, 1]) {
        const off = s.c + side * (s.half + s.sidewalk / 2);
        if (s.axis === 'x') box({ x: mid, y: 0, z: off, sx: len, sy: L.curbH, sz: s.sidewalk, style: 5, col: pave });
        else box({ x: off, y: 0, z: mid, sx: s.sidewalk, sy: L.curbH, sz: len, style: 5, col: pave });
      }
    }
  }

  if (!cfg) buildStreetLife(G, rng.fork('lights'), { point, box, steam, ringDist, lin, EXTENT, GRID_X, GRID_Z });
  else buildStreetLifeGrid(G, rng.fork('lights'), { point, xs, zs, ringDist, EXTENT, GX, GZ, OZ });

  // Continue the boundary grade outside the playable city. The far bank has
  // no surveyed land in this region and retains its authored height.
  if (G.terrain) {
    for (const b of boxes) if (b.x >= B.minX) b.y += G.gradeY(b.x, b.z);
    for (const q of points) if (q.x >= B.minX) q.y += G.gradeY(q.x, q.z);
  }

  return { ...buildCore(), EL_X };

  function buildCore() {
    // ---- the level's own towers: a lot with a tower goes on up above its modelled floors as a plain shaft ----
    for (const l of L.lots) if (l.tower) {
      const t = l.tower, r = rng.fork('tower' + l.id), dg = l.diag;
      let x0 = l.minX, x1 = l.maxX, yaw = 0;
      if (dg) { const a = (dg.xN + dg.xS) / 2; if (dg.f === 'W') x0 = a; else x1 = a; yaw = Math.atan2(dg.xS - dg.xN, l.maxZ - l.minZ) * 0.5; }
      if (dg) { if (dg.f === 'W') x0 = Math.max(dg.xN, dg.xS); else x1 = Math.min(dg.xN, dg.xS); }
      const y0 = l.height - 0.4, H = t.h - y0;
      if (x1 - x0 - 2 * t.inset < 8 || l.maxZ - l.minZ - 2 * t.inset < 8 || H < 10) continue;
      // the same builder as the towers beyond the level (setbacks, wings, crowns, tanks, plant), in the archetype's material
      yBase = y0 + (l.grade ?? 0); shaft = true;
      const inSquare = L.grid && Math.abs(l.minX) < 340 && Math.abs(l.minZ) < 340;
      if (inSquare) towerProfile = ({bertelsmann:1, astor:2, paramount:3})[l.id] || 4;
      const footprint = [x0 + t.inset, x1 - t.inset, l.minZ + t.inset, l.maxZ - t.inset, H];
      if (!buildTimesSquareTower(l.id, box, ...footprint)) building(r, ...footprint, 0, t.kind || 'glass');
      yBase = 0; shaft = false; towerProfile = 0;
      stats.buildings++;
    }

    // ---- stand-ins for the level's own buildings, for a level cut into cells (src/world/lod.js) -----------------
    // A cell the camera is far from has its modelled buildings hidden; these boxes take their place, one per lot,
    // in the lot's own family of facade (masonry, strip windows, glass), height and roughly its wall colour.
    const proxies = new Map();   // cell index -> boxes
    if (G.lod?.on) {
      const pr = rng.fork('proxies');
      const fam = (s) => (/curtain|glass/.test(s) ? 'glass' : /modern|slab|concrete/.test(s) ? 'concrete' : /stone|lime|deco/.test(s) ? 'stone' : 'brick');
      for (const l of L.lots) {
        if (l.custom) continue;
        let x0 = l.minX, x1 = l.maxX; const dg = l.diag;
        if (dg) { const a = (dg.xN + dg.xS) / 2; if (dg.f === 'W') x0 = a; else x1 = a; }
        const k = G.lod.lotCell(l), r = pr.fork(l.id), f = fam(l.style || '');
        const col = lin(r.pick(f === 'glass' ? WALLS.glass : f === 'concrete' ? WALLS.concrete : f === 'stone' ? WALLS.stone : WALLS.brick));
        const b = { x: (x0 + x1) / 2, y: 0, z: (l.minZ + l.maxZ) / 2, sx: x1 - x0, sy: l.height, sz: l.maxZ - l.minZ, yaw: 0, col, style: f === 'glass' ? 2 : f === 'concrete' ? 1 : 0,
          seed: r() * 97 + 1, fH: 3.5, bW: f === 'glass' ? 2.2 : f === 'concrete' ? 3.8 : r.range(2.6, 3.4), lit: r.range(0.18, 0.32) * (l.litK || 1), gH: 4.6, taper: 1, shadowH: 30 };
        // Match the slanted street wall during the detail fade. Use the full
        // rectangle for culling and move just the two corners on the diagonal.
        if (dg && G.params?.stream !== '0') {
          const west = dg.f === 'W', edge = west ? l.minX : l.maxX;
          b.x = (l.minX + l.maxX) / 2;
          b.sx = l.maxX - l.minX;
          b.diagonal = [(dg.xN - edge) / b.sx, (dg.xS - edge) / b.sx, west ? -1 : 1, -1];
        }
        if (l.footing != null) { b.y = l.footing; b.sy += l.grade - l.footing; }
        if (!proxies.has(k)) proxies.set(k, []);
        proxies.get(k).push(b);
      }
    }
    return { boxes, points, stats, proxies };
  }
}
