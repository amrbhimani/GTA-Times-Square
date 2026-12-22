// Cast iron and concrete hardware set into the ground: manhole covers, storm-drain grates and
// kerb inlets, utility covers on the sidewalk, tactile pads on the kerb ramps, tree pits.
import { T, mat } from './geom.js';
import { kerbRuns, alleyMouths, BAND, inShotLine } from './layout.js';
import { onStreet, streetForward } from './markings.js';

const YR = 0.005;      // above the road
export function buildIronwork(ctx) {
  const { G, B, L } = ctx, level = G.level, H = level.curbH, uv = ctx.iron.uv;
  const iron = B.get('@iron'), tar = B.get('@tar');
  const r = ctx.rng.fork('iron');
  const manholes = [];

  const ring = (x, z, r0, r1, y, n = 20) => {
    let pa = -1, pb = -1, fa = -1, fb = -1;
    for (let i = 0; i <= n; i++) {
      const t = i / n * Math.PI * 2, c = Math.cos(t), s = Math.sin(t), w = 1 + 0.25 * Math.sin(t * 3 + x);
      const a = i === n ? fa : tar.v(x + c * r0, y, z + s * r0), b = i === n ? fb : tar.v(x + c * (r0 + (r1 - r0) * w), y, z + s * (r0 + (r1 - r0) * w));
      if (i === 0) { fa = a; fb = b; } else tar.quad(pa, a, b, pb);
      pa = a; pb = b;
    }
  };
  const manhole = (x, z, kind) => {
    iron.addGeo(T.disc24, mat(x, YR, z, r() * 6.28, 0.39, 1, 0.39), uv[kind ? 'manhole_b' : 'manhole_a']);
    ring(x, z, 0.385, 0.45, YR - 0.001);
    manholes.push({ x, z });
  };

  // ---- manholes: a few in every intersection, then along the lanes --------------------------------
  for (const it of level.intersections) {
    const [x,z] = it.world ?? [it.x,it.z];
    manhole(x + r.range(-2.5, 2.5), z + r.range(-2.5, 2.5), 0);
    if (r.chance(0.7)) manhole(x + r.range(-0.8, 0.8) * it.halfX, z + r.range(-0.8, 0.8) * it.halfZ, 1);
  }
  for (const s of level.streets) {
    for (const run of kerbRuns(level, s)) {
      for (let t = run.a0 + r.range(12, 24); t < run.b0 - 10; t += r.range(26, 46)) {
        const o = r.pick(s.lanes) + r.range(-0.5, 0.5);
        const [x, z] = onStreet(s, t, o); manhole(x, z, r.chance(0.35) ? 1 : 0);
        if (r.chance(0.3)) { const [x2, z2] = onStreet(s, t + r.range(2.5, 5), -o * 0.6 + r.range(-0.6, 0.6)); manhole(x2, z2, 1); }
      }
    }
  }

  // ---- storm drains: a grate in the gutter and an inlet in the kerb face, either side of a corner ---
  const drains = [];
  for (const blk of L.blocks) {
    const ch = blk.chain;
    for (const e of ch.elems) if (e.type === 'arc') {
      for (const sv of [e.s0 - 3.1, e.s0 + e.len + 3.1]) {
        let s2 = sv; if (ch.closed) s2 = ((sv % ch.total) + ch.total) % ch.total;
        if (s2 < 0.6 || s2 > ch.total - 0.6) continue;
        const p = ch.evalAt(s2); if (p.e.type !== 'line') continue;
        const ax = -p.nz, az = p.nx;                                 // along the kerb
        const cx = p.x + p.nx * 0.27, cz = p.z + p.nz * 0.27;
        // grate (uv long axis along the kerb)
        iron.flat(
          [cx - ax * 0.45 - p.nx * 0.25, YR, cz - az * 0.45 - p.nz * 0.25], [cx + ax * 0.45 - p.nx * 0.25, YR, cz + az * 0.45 - p.nz * 0.25],
          [cx + ax * 0.45 + p.nx * 0.25, YR, cz + az * 0.45 + p.nz * 0.25], [cx - ax * 0.45 + p.nx * 0.25, YR, cz - az * 0.45 + p.nz * 0.25],
          [0, 1, 0], [[uv.grate[0], uv.grate[1]], [uv.grate[2], uv.grate[1]], [uv.grate[2], uv.grate[3]], [uv.grate[0], uv.grate[3]]]);
        // inlet slot in the kerb face
        const fx = p.x + p.nx * 0.004, fz = p.z + p.nz * 0.004;
        B.get('@void').flat([fx - ax * 0.5, 0.012, fz - az * 0.5], [fx + ax * 0.5, 0.012, fz + az * 0.5], [fx + ax * 0.5, 0.1, fz + az * 0.5], [fx - ax * 0.5, 0.1, fz - az * 0.5], [p.nx, 0, p.nz]);
        // cast-iron hood over the opening
        const hx = p.x + p.nx * 0.012, hz = p.z + p.nz * 0.012;
        B.get('cast_iron').flat([hx - ax * 0.56, 0.1, hz - az * 0.56], [hx + ax * 0.56, 0.1, hz + az * 0.56], [hx + ax * 0.56, 0.135, hz + az * 0.56], [hx - ax * 0.56, 0.135, hz - az * 0.56], [p.nx, 0, p.nz]);
        drains.push({ x: cx, z: cz });
      }
    }
  }

  // ---- tactile pads on the pedestrian ramps -------------------------------------------------------------
  for (const blk of L.blocks) {
    const ch = blk.chain;
    for (const rp of ch.ramps) if (rp.kind === 'ped') {
      const N = 4, half = 0.78, d0 = 0.24, d1 = 0.86, u = uv.tactile;
      let prev = null;
      for (let i = 0; i <= N; i++) {
        let sv = rp.s0 - half + 2 * half * i / N; if (ch.closed) sv = ((sv % ch.total) + ch.total) % ch.total;
        if (sv < 0 || sv > ch.total) { prev = null; continue; }
        const p = ch.evalAt(sv), lip = ch.lipAt(sv);
        const y0 = lip + (H - lip) * (d0 / BAND) + 0.006, y1 = lip + (H - lip) * (d1 / BAND) + 0.006;
        const uu = u[0] + (u[2] - u[0]) * i / N;
        const a = iron.v(p.x - p.nx * d0, y0, p.z - p.nz * d0, 0, 1, 0, uu, u[1]), b = iron.v(p.x - p.nx * d1, y1, p.z - p.nz * d1, 0, 1, 0, uu, u[3]);
        if (prev) iron.quad(prev[0], a, b, prev[1]);
        prev = [a, b];
      }
    }
  }

  // ---- utility covers on the sidewalks -----------------------------------------------------------------
  const YS = H + 0.004;
  for (const s of level.streets) for (const side of [-1, 1]) {
    const mouths = alleyMouths(level, s, side);
    for (const run of kerbRuns(level, s)) {
      for (let t = run.a0 + r.range(7, 12); t < run.b0 - 7; t += r.range(7, 17)) {
        if (mouths.some((m) => Math.abs(t - m.t) < 5.5)) continue;
        const d = r.range(1.75, s.sidewalk - 0.7), lat = side * (s.half + d);
        const [x, z] = onStreet(s, t, lat);
        const k = r(), ry = s.axis === 'x' ? 0 : Math.PI / 2;
        if (k < 0.4) iron.addGeo(T.disc16, mat(x, YS, z, r() * 6.28, 0.11, 1, 0.11), uv.valve);
        else if (k < 0.8) { iron.rectO(x, z, ...streetForward(s), 0.25, 0.18, YS, [uv.cover_small[0], uv.cover_small[3], uv.cover_small[2], uv.cover_small[1]]); }
        else { const [x2, z2] = onStreet(s, t, side * (s.half + Math.min(d, s.sidewalk - 1.1))); iron.rectO(x2, z2, ...streetForward(s), 0.6, 0.375, YS, uv.vault); }
        void ry;
      }
    }
  }
  return { manholes, drains };
}

// Tree pits with iron grates along the kerb. Returns their positions for the props module.
export function buildTreePits(ctx) {
  const { G, B } = ctx, level = G.level, H = level.curbH, uv = ctx.iron.uv;
  const iron = B.get('@iron'), soil = B.get('soil_planter');
  const SIZE = 1.5, HOLE = 0.33;
  const pit = (x, z) => {
    if (ctx.clear && !ctx.clear(x,z,.73)) return;
    if (ctx.taken.some((p) => Math.abs(p.x - x) < 1.5 && Math.abs(p.z - z) < 1.5)) return;
    if (inShotLine(level, x, z)) return;                 // a tree here would stand in a composed camera shot
    // square grate with a round hole: a ring of quads from the hole to the square's edge
    const n = 32, u = uv.tree_grate, y = H + 0.012;
    let pa = -1, pb = -1, fa = -1, fb = -1;
    for (let i = 0; i <= n; i++) {
      const t = i / n * Math.PI * 2, c = Math.cos(t), s = Math.sin(t), m = Math.max(Math.abs(c), Math.abs(s));
      const ox = c / m * SIZE / 2, oz = s / m * SIZE / 2, ix = c * HOLE, iz = s * HOLE;
      const U = (px) => u[0] + (u[2] - u[0]) * (px / SIZE + 0.5), V = (pz) => u[1] + (u[3] - u[1]) * (pz / SIZE + 0.5);
      const a = i === n ? fa : iron.v(x + ix, y, z + iz, 0, 1, 0, U(ix), V(iz)), b = i === n ? fb : iron.v(x + ox, y, z + oz, 0, 1, 0, U(ox), V(oz));
      if (i === 0) { fa = a; fb = b; } else iron.quad(pa, a, b, pb);
      pa = a; pb = b;
    }
    // grate edge (it stands 12 mm proud) and soil in the hole
    for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
      const ex = x + dx * SIZE / 2, ez = z + dz * SIZE / 2, px = -dz * SIZE / 2, pz = dx * SIZE / 2;
      iron.flat([ex - px, H, ez - pz], [ex + px, H, ez + pz], [ex + px, y, ez + pz], [ex - px, y, ez - pz], [dx, 0, dz],
        [[u[0], u[1]], [u[2], u[1]], [u[2], u[1] + 0.004], [u[0], u[1] + 0.004]]);
    }
    soil.addGeo(T.disc16, mat(x, H + 0.008, z, 0, HOLE + 0.01, 1, HOLE + 0.01));
    ctx.treePits.push({ x, y: G.gradeY(x, z) + H, z, size: SIZE, hole: HOLE });
    ctx.taken.push({ x, z, r: 0.8 });
  };
  for (const { x, z } of level.surveyedTrees ?? []) pit(x, z);
  for (const s of level.streets) {
    if (level.trees === false || !(s.major || s.id === 'fourth' || s.id === 'alder' || s.id === 'cask')) continue;
    const gap = s.major ? 14.5 : 21;
    for (const side of [-1, 1]) {
      const mouths = alleyMouths(level, s, side);
      kerbRuns(level, s).forEach((run, ri) => {
        const a = run.a0 === s.from ? run.a0 + 6 : run.a0 + 13, b = run.b0 === s.to ? run.b0 - 6 : run.b0 - 13;
        const n = Math.max(1, Math.round((b - a) / gap));
        for (let i = 0; i <= n; i++) {
          const t = a + (b - a) * i / n + (side > 0 ? 2.2 : -2.2);
          if (mouths.some((m) => Math.abs(t - m.t) < 5.2)) continue;
          const [x, z] = onStreet(s, t, side * (s.half + 1.22));
          if (!s.point || t>=run.a0+2 && t<=run.b0-2) pit(x, z);
        }
        void ri;
      });
    }
  }
}
