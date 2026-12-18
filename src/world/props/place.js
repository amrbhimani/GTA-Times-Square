// Composite set-pieces (road closure, alley clusters, tree with leaf fall, works area) shared by
// the level placement and the showcase. Everything is positioned through a local frame:
// local +Z is "out" (toward the viewer / the playable side), local X runs along the line or wall.
import { xf } from './kit.js';

const PI = Math.PI;

export function frame(ox, oz, h) {
  const c = Math.cos(h), s = Math.sin(h);
  return { h, ox, oz, p: (lx, lz) => [ox + lx * c + lz * s, oz - lx * s + lz * c] };
}

function beaconsOf(ctx, r, P, x, y, z, h) {
  if (!P.beacons && !P.arrow) return;
  const c = Math.cos(h), s = Math.sin(h), period = r.range(0.95, 1.3), ph = r();
  if (P.arrow) { const pa = r(); P.arrow.forEach((b, i) => ctx.beacon(x + b[0] * c + b[2] * s, y + b[1], z - b[0] * s + b[2] * c, pa, 1.5, i === 5, 0.62)); }
  if (P.beacons) P.beacons.forEach((b, i) => ctx.beacon(x + b[0] * c + b[2] * s, y + b[1], z - b[0] * s + b[2] * c, ph + i * 0.5, period, i === 0));
}

// A complete closure across a roadway (2 * half wide) and both sidewalks (sw wide each).
// fr: frame on the street centreline at the closure line; +Z points back into the playable area.
export function addClosure(ctx, r, fr, half, sw, yAt, variant = 0) {
  const { F, C, cached } = ctx, v3 = variant % 3;
  const put = (parts, lx, lz, dh = 0, yOff = 0) => { const [x, z] = fr.p(lx, lz); const y = yAt(x, z) + yOff; ctx.place(parts, x, y, z, fr.h + dh); return [x, y, z]; };
  const putBr = (kind, parts, lx, lz, dh = 0, yOff = 0, col = null) => { const [x, z] = fr.p(lx, lz); const y = yAt(x, z) + yOff; ctx.breakable(kind, parts, x, y, z, fr.h + dh, col); return [x, y, z]; };
  const water = (i) => cached('water' + (i % 2), () => C.water(i % 2 ? 'plastic_white' : 'plastic_orange'));
  // roadway line
  if (v3 === 2) { const n = Math.round((2 * half) / 2.0); for (let i = 0; i < n; i++) put(water(i), -half + (i + 0.5) * (2 * half / n), r.range(-0.06, 0.06), r.range(-0.03, 0.03)); }
  else {
    const edge = v3 === 1 ? 2.0 : 0, M = 2 * half - 2 * edge, n = Math.round(M / 3.0), len = M / n;
    const J = cached('jersey' + len.toFixed(2), () => C.jersey(len));
    for (let i = 0; i < n; i++) put(J, -half + edge + (i + 0.5) * len, r.range(-0.05, 0.05), r.range(-0.02, 0.02));
    if (edge) { put(water(0), -half + 1.0, r.range(-0.05, 0.05), r.range(-0.04, 0.04)); put(water(1), half - 1.0, r.range(-0.05, 0.05), r.range(-0.04, 0.04)); }
  }
  // sidewalks
  const bSide = cached('barricade_sw', () => C.barricade('sidewalk_closed', 2));
  for (const s of [-1, 1]) {
    put(water(s > 0 ? 1 : 0), s * (half + 1.08), r.range(-0.05, 0.05), r.range(-0.03, 0.03));
    const [x, y, z] = put(bSide, s * (half + 3.12), r.range(-0.05, 0.1), r.range(-0.05, 0.05)); beaconsOf(ctx, r, bSide, x, y, z, fr.h);
    if (sw > 4.4) { put(cached('cone', F.cone), s * (half + sw - 0.4), 0.1, r() * 3); }
  }
  // boards and cones on the public side
  const bMain = cached('barricade_rc', () => C.barricade('road_closed', 3));
  for (const s of [-1, 1]) { const dh = r.range(-0.08, 0.08), [x, y, z] = put(bMain, s * half * 0.45 + r.range(-0.3, 0.3), 1.5 + r.range(-0.15, 0.2), dh); beaconsOf(ctx, r, bMain, x, y, z, fr.h + dh); }
  const bDet = cached('barricade_det', () => C.barricade('detour', 2));
  { const s = variant % 2 ? -1 : 1, dh = s * -0.35, [x, y, z] = put(bDet, s * (half - 1.5), 2.5, dh); beaconsOf(ctx, r, bDet, x, y, z, fr.h + dh); }
  const nc = Math.round(half * 0.8);
  for (let i = 0; i < nc; i++) {
    const lx = -half + 0.8 + (i / (nc - 1)) * (2 * half - 1.6) + r.range(-0.25, 0.25), lz = 3.2 + r.range(-0.25, 0.35);
    if (i === 2 && variant % 2 === 0) { const [x, z] = fr.p(lx, lz + 0.5); ctx.placeM(cached('cone', F.cone), xf(x, 0.14, z, PI / 2 - 0.08, r() * 6, 0)); }
    else putBr('cone', cached('cone', F.cone), lx, lz, r() * 3);
  }
  { const AB = cached('arrow' + (variant % 2), () => C.arrowBoard(variant % 2 ? -1 : 1)), dh = r.range(-0.12, 0.12), [x, y, z] = put(AB, (variant % 2 ? 1 : -1) * half * 0.12, -2.0, dh); beaconsOf(ctx, r, AB, x, y, z, fr.h + dh); }
  // behind the line: plant and stores
  const v4 = variant % 4;
  if (v4 === 0 || v4 === 2) { const dh = PI / 2 + r.range(-0.12, 0.2), T = cached('truck', C.truck), [x, y, z] = put(T, -half * 0.3, -5.2, dh); beaconsOf(ctx, r, T, x, y, z, fr.h + dh); }
  if (v4 === 1 || v4 === 2) put(cached('skip' + (variant % 2), () => C.skip(r.fork('skip'))), half * 0.45, -4.6 - (v4 === 2 ? 4.5 : 0), PI / 2 + r.range(-0.2, 0.2));
  if (v4 === 3) { const J = cached('jersey3.00', () => C.jersey(3)); put(J, -3.7, -4.4, 0.5); put(J, -3.4, -5.3, 0.42); put(J, -3.6, -4.8, 0.47, 0.82); put(water(0), 3.4, -4.4, -0.3); }
  for (let i = 0; i < 1; i++) ctx.model('barrel_03', ...put0(fr, yAt, half * 0.7 + r.range(-0.6, 0.6), -1.6 - i * 0.75 + r.range(-0.1, 0.1)), r() * 6, 1);
  for (let i = 0; i < 1; i++) { const [x, y, z] = put0(fr, yAt, -half * 0.75 + r.range(-0.3, 0.3), -1.5 + r.range(-0.2, 0.2)); ctx.model('cement_bag', x, y + i * 0.13, z, fr.h + r.range(-0.3, 0.3), 1); }
  // nothing gets through
  const pts = [fr.p(-half - sw, -0.45), fr.p(half + sw, -0.45), fr.p(-half - sw, 0.45), fr.p(half + sw, 0.45)];
  const base = ctx.G.gradeY(fr.ox, fr.oz);
  ctx.G.collision.addBox({ minX: Math.min(...pts.map((p) => p[0])), maxX: Math.max(...pts.map((p) => p[0])), minZ: Math.min(...pts.map((p) => p[1])), maxZ: Math.max(...pts.map((p) => p[1])), y0: base, y1: base + 3, tag: 'barrier' });
}
function put0(fr, yAt, lx, lz) { const [x, z] = fr.p(lx, lz); return [x, yAt(x, z), z]; }

// Alley clusters against a wall. fr: frame on the wall line, +Z out from the wall. y: ground height.
export function alleyCluster(ctx, r, fr, y, kind, hi = true) {
  const { A, cached } = ctx;
  // scanned models in the hero spots, light procedural stand-ins elsewhere (triangle budget)
  const M = (id, x, yy, z, h, s) => (hi && ctx.models[id] ? ctx.model(id, x, yy, z, h, s) : (ctx.place(cached('sub_' + id, A.sub[id]), x, yy, z, h, s), true));
  const put = (parts, lx, lz, dh = 0, yOff = 0) => { const [x, z] = fr.p(lx, lz); ctx.place(parts, x, y + yOff, z, fr.h + dh); return [x, z]; };
  const bag = (lx, lz, s = 1, yOff = 0) => { const [x, z] = fr.p(lx, lz); M('trashbag', x, y + yOff, z, r() * 6, s * r.range(0.85, 1.2)); };
  const litter = (n, w) => { for (let i = 0; i < n; i++) { const [x, z] = fr.p(r.range(-w, w), r.range(0.1, 1.9)); if (r.chance(0.3)) ctx.can(r, x, y, z); else ctx.scrap(r, x, y, z); } };
  if (kind === 'dumpsters') {
    const cols = ['metal_painted_green', 'metal_painted_blue'], c0 = r.pick(cols), a0 = r.pick([0, 0.4, 1.9]), a1 = r.pick([0.25, 1.9, 2.3]);
    const [x1, z1] = put(cached(`dump_${c0}_${a0}_${a1}`, () => A.dumpster(c0, [a0, a1])), -1.2, 0.68, r.range(-0.05, 0.05)); ctx.box(x1, z1, 1.95, 1.15, fr.h, y, y + 1.3);
    if (hi || r.chance(0.7)) { const [x2, z2] = put(cached('dump_b', () => A.dumpster('metal_painted_blue', [2.2, 0.1])), 1.05, 0.72, r.range(-0.12, 0.04)); ctx.box(x2, z2, 1.95, 1.15, fr.h, y, y + 1.3); }
    bag(-2.55, 0.5); bag(-2.75, 1.05, 0.9); bag(-2.4, 0.95, 1, 0.0); bag(-2.6, 0.7, 0.8, 0.42); bag(2.35, 0.5); bag(-0.1, 1.5, 0.9);
    put(cached('cb_pile' + r.int(0, 2), () => A.cardboardPile(r.fork('cb'), 5)), 2.7, 1.2, r() * 3);
    litter(9, 3.2);
  } else if (kind === 'pallets') {
    const n = r.int(4, 7), [x, z] = put(cached('pstack' + n, () => A.palletStack(r.fork('ps'), n)), -0.9, 0.62, r.range(-0.1, 0.1)); ctx.box(x, z, 1.25, 1.05, fr.h, y, y + n * 0.146);
    { const [lx, lz] = [0.55, 0.26], [wx, wz] = fr.p(lx, lz); ctx.placeM(cached('pallet', A.pallet), xf(wx, y + 0.5, wz, -PI / 2 - 0.2, fr.h, 0)); }
    const cc = ['plastic_blue:#22324c', 'plastic_red:#5a211a', 'plastic_blue:#22324c'];
    for (let i = 0; i < 4; i++) put(cached('crate' + (i % 3), () => A.crate(cc[i % 3])), 1.9 + r.range(-0.03, 0.03), 0.35 + r.range(-0.03, 0.03), r.range(-0.1, 0.1), i * 0.3);
    for (let i = 0; i < 2; i++) put(cached('crate' + ((i + 1) % 3), () => A.crate(cc[(i + 1) % 3])), 2.55, 0.4, r.range(-0.2, 0.2), i * 0.3);
    { const [wx, wz] = fr.p(-2.3, 0.5); if (ctx.models.wooden_crate_02) ctx.breakable('crate', 'wooden_crate_02', wx, y, wz, fr.h + r.range(-0.3, 0.3), { w: 0.7, d: 0.7, h: 0.6 }); else if (M('wooden_crate_02', wx, y, wz, fr.h + r.range(-0.3, 0.3), 1)) ctx.box(wx, wz, 0.7, 0.7, fr.h, y, y + 0.6); }
    litter(5, 2.5);
  } else if (kind === 'bins') {
    for (const lx of [-0.9, -0.15]) { const [wx, wz] = fr.p(lx, 0.42 + r.range(0, 0.08)); if (ctx.models.metal_trash_can) ctx.breakable('can', 'metal_trash_can', wx, y, wz, r() * 6, { r: 0.3, h: 0.9 }); else if (M('metal_trash_can', wx, y, wz, r() * 6, 1)) ctx.circle(wx, wz, 0.3, y, y + 0.9); }
    bag(0.7, 0.45); bag(1.25, 0.5, 0.9); bag(0.95, 0.95, 1.05); bag(1.0, 0.6, 0.8, 0.4);
    { const [wx, wz] = fr.p(-1.9, 0.5); M('old_tyre', wx, y, wz, r() * 6, 1); M('old_tyre', wx + 0.04, y + 0.2, wz - 0.03, r() * 6, 1); }
    put(cached('cb_box0', () => A.cardboardBox(r.fork('cbx'), 1)), 2.2, 0.45, r.range(-0.4, 0.4));
    litter(7, 2.4);
  } else { // 'boxes'
    put(cached('cb_box0', () => A.cardboardBox(r.fork('cbx'), 1)), -1.1, 0.4, r.range(-0.3, 0.3)); put(cached('cb_box1', () => A.cardboardBox(r.fork('cbx1'), 1.25)), -0.4, 0.5, r.range(-0.3, 0.3));
    put(cached('cb_box0', () => A.cardboardBox(r.fork('cbx'), 1)), -0.8, 0.42, 0.4, 0.4);
    put(cached('cb_pile' + r.int(0, 2), () => A.cardboardPile(r.fork('cb'), 6)), 0.8, 0.8, r() * 3);
    { const [wx, wz] = fr.p(1.9, 0.45); if (ctx.models.barrel_03) ctx.breakable('barrel', 'barrel_03', wx, y, wz, r() * 6, { r: 0.32, h: 0.9 }); else if (M('barrel_03', wx, y, wz, r() * 6, 1)) ctx.circle(wx, wz, 0.32, y, y + 0.9); }
    bag(2.6, 0.5); bag(-1.9, 0.5, 0.9);
    litter(8, 2.6);
  }
}

// Street tree with its pit, wet leaf fall on the pavement and a drift in the gutter.
// gutter: [dx, dz] unit vector from the tree toward the kerb, kerbDist: metres to the kerb line.
export function addTree(ctx, r, i, x, y, z, gutter, kerbDist, pit = true) {
  const { F, cached } = ctx;
  if (pit) ctx.place(cached('treePit', F.treePit), x, y, z, 0);
  ctx.tree(i, x, y, z, r() * PI * 2, r.range(0.9, 1.12));
  ctx.leafDrift(r, x, y, z, 22, 4.0, 4.0);
  if (gutter) {
    const gx = x + gutter[0] * (kerbDist + 0.22), gz = z + gutter[1] * (kerbDist + 0.22);
    // long thin drift lying against the kerb face, on the road
    ctx.leafDrift(r, gx, y - 0.15, gz, 16, Math.abs(gutter[1]) * 5 + 0.2, Math.abs(gutter[0]) * 5 + 0.2);
  }
}

// Taped-off works area with a steam standpipe: fr on its centre, +Z toward the traffic lane.
export function addWorksArea(ctx, r, fr, y) {
  const { F, A, C, cached, atlas } = ctx;
  const put = (parts, lx, lz, dh = 0) => { const [x, z] = fr.p(lx, lz); ctx.place(parts, x, y, z, fr.h + dh); return [x, z]; };
  const corners = [[-1.7, -0.75], [1.7, -0.75], [1.7, 0.85], [-1.7, 0.85]];
  corners.forEach(([lx, lz]) => { const [x, z] = fr.p(lx, lz); ctx.breakable('cone', cached('cone', F.cone), x, y, z, fr.h + r() * 3); });
  // caution tape strung round the cone tips
  for (let i = 0; i < 4; i++) {
    const a = fr.p(...corners[i]), b = fr.p(...corners[(i + 1) % 4]), len = Math.hypot(b[0] - a[0], b[1] - a[1]), h = Math.atan2(b[0] - a[0], b[1] - a[1]) - PI / 2;
    for (const side of [0, PI]) {
      const g = atlas.quad('tape', len, 0.07, [0, 0, Math.min(1, len / 4.4), 1]);
      const p = g.attributes.position; for (let k = 0; k < p.count; k++) { const t = p.getX(k) / len + 0.5; p.setY(k, p.getY(k) - 0.12 * 4 * t * (1 - t)); }
      const P = { list: [{ mat: '@atlas', geo: g.toNonIndexed() }] };
      ctx.placeM(P, xf((a[0] + b[0]) / 2, y + 0.69, (a[1] + b[1]) / 2, 0, h + side, 0));
    }
  }
  const [sx, sz] = put(cached('steamStack', A.steamStack), 0.5, 0.0); ctx.circle(sx, sz, 0.2, y, y + 2.4);
  ctx.steamVents.push({ x: sx, y: y + 2.38, z: sz });
  const B = cached('barricade_plain', () => C.barricade(null, 2)), dh = r.range(-0.1, 0.1), [bx, bz] = fr.p(-0.7, 1.15);
  ctx.breakable('barricade', B, bx, y, bz, fr.h + dh, { w: 1.9, d: 0.3, h: 1.5 });
  beaconsOf(ctx, r, B, bx, y, bz, fr.h + dh);
  for (let i = 0; i < 7; i++) { const [x, z] = fr.p(r.range(-1.2, 0.1), r.range(-0.5, 0.5)); ctx.placeM({ list: cached('rubble' + (i % 3), () => { const Q = new (ctx.PartsClass)(); Q.box('concrete_dirty', 0.3, 0.09, 0.22); return Q; }).list }, xf(x, y + 0.04, z, r.range(-0.3, 0.3), r() * 6, r.range(-0.3, 0.3), r.range(0.6, 1.5))); }
  for (let i = 0; i < 3; i++) { const [x, z] = fr.p(-1.1 + r.range(-0.2, 0.2), -0.3 + r.range(-0.15, 0.15)); ctx.model('cement_bag', x, y + i * 0.13, z, fr.h + r.range(-0.4, 0.4), 1); }
}
