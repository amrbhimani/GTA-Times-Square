// Painted road markings as thin geometry just above the asphalt: centre lines, lane dashes,
// parking-lane edge lines and bay ticks, stop bars, continental crosswalks, turn arrows.
// Paint is laid in short cells with jittered edges, and cells drop out where it has worn through.
import { kerbRuns, alleyMouths, CW_IN, CW_OUT } from './layout.js';

export function hash2(x, z) {
  let h = (Math.imul(x | 0, 374761393) + Math.imul(z | 0, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
export function vnoise(x, z) {
  const xi = Math.floor(x), zi = Math.floor(z), fx = x - xi, fz = z - zi;
  const u = fx * fx * (3 - 2 * fx), v = fz * fz * (3 - 2 * fz);
  const a = hash2(xi, zi), b = hash2(xi + 1, zi), c = hash2(xi, zi + 1), d = hash2(xi + 1, zi + 1);
  return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
}

const Y = 0.006;

// One painted strip from A to B, width w. wear 0..1: how much of it is gone.
export function paintStrip(buf, ax, az, bx, bz, w, wear = 0.06, cell = 0.9, y = Y) {
  const dx = bx - ax, dz = bz - az, len = Math.hypot(dx, dz); if (len < 1e-4) return;
  const ux = dx / len, uz = dz / len, px = -uz, pz = ux;
  // One continuous ribbon with shared vertices: no gaps, no dropped cells, no per-cell width steps.
  // All the wear (worn-through wheel tracks, crazing, feathered thin areas) is done per pixel by the
  // road-paint material in world space, so a bar reads as one painted shape that has worn unevenly.
  // The edge only wanders by a few millimetres, slowly, the way a hand-guided applicator does.
  const n = Math.max(1, Math.round(len / Math.max(cell, 1.1)));
  const hw = w / 2, wob = Math.min(0.012, w * 0.06);
  let prev = null;
  for (let i = 0; i <= n; i++) {
    const t = i / n * len, cx = ax + ux * t, cz = az + uz * t;
    const end = i === 0 || i === n;
    const l = -hw + (end ? 0 : (vnoise(cx * 0.9 + 3.1, cz * 0.9) - 0.5) * 2 * wob), r = hw + (end ? 0 : (vnoise(cx * 0.9, cz * 0.9 + 7.7) - 0.5) * 2 * wob);
    const a = buf.v(cx + px * l, y, cz + pz * l), b = buf.v(cx + px * r, y, cz + pz * r);
    if (prev) buf.quad(prev[0], prev[1], b, a);
    prev = [a, b];
  }
}

// A point on a street: along-coordinate t, lateral offset o -> world [x, z].
export const onStreet = (s, t, o) => (s.point ? s.point(t,o) : s.axis === 'x' ? [t, s.c + o] : [s.c + o, t]);
export const streetForward = s => s.forward ?? (s.axis === 'x' ? [1,0] : [0,1]);
export const streetLateral = s => s.lateral ?? (s.axis === 'x' ? [0,1] : [1,0]);
// Travel direction (+1 / -1 along the street axis) of a lane at lateral offset o.
// Which way traffic in the lane at offset o travels along the street's axis (+1 or -1). A one-way street says so itself.
export const travelSign = (s, o) => s.oneway || (s.axis === 'x' ? (o > 0 ? 1 : -1) : (o > 0 ? -1 : 1));

function arrow(buf, s, t, o, sign, kind) {
  // local frame: forward f, left l
  const f = streetForward(s).map(v=>v*sign), l = [f[1], -f[0]];
  const [cx, cz] = onStreet(s, t, o);
  const P = (u, v) => [cx + l[0] * u + f[0] * v, cz + l[1] * u + f[1] * v];
  const seg = (u0, v0, u1, v1, w) => { const a = P(u0, v0), b = P(u1, v1); paintStrip(buf, a[0], a[1], b[0], b[1], w, 0.1, 0.45, Y + 0.001); };
  const head = (u0, v0, du, dv, L, hw) => {
    const m = Math.hypot(du, dv); du /= m; dv /= m; const pu = -dv, pv = du;
    const a = P(u0 + pu * hw, v0 + pv * hw), b = P(u0 - pu * hw, v0 - pv * hw), c = P(u0 + du * L, v0 + dv * L);
    const ia = buf.v(a[0], Y + 0.001, a[1]), ib = buf.v(b[0], Y + 0.001, b[1]), ic = buf.v(c[0], Y + 0.001, c[1]);
    buf.tri(ia, ib, ic);
  };
  const side = kind.includes('L') ? 1 : -1;
  if (kind.includes('S')) { seg(0, 0, 0, 1.75, 0.16); head(0, 1.7, 0, 1, 1.15, 0.36); }
  if (kind.includes('L') || kind.includes('R')) {
    const b0 = kind.includes('S') ? 0.5 : 0;
    if (!kind.includes('S')) seg(-side * 0.22, 0, -side * 0.22, 1.0, 0.16);
    const u0 = kind.includes('S') ? 0 : -side * 0.22;
    seg(u0, b0 + 0.85, side * 0.16, b0 + 1.4, 0.16); seg(side * 0.16, b0 + 1.4, side * 0.5, b0 + 1.58, 0.16);
    head(side * 0.46, b0 + 1.56, side * 1, 0.5, 0.8, 0.34);
  }
}

// Yellow no-standing paint on the kerb stone: beside every crosswalk ramp and either side of the
// alley aprons. A thin shell over the kerb's face, rounded edge and top.
export function buildKerbPaint(G, B, L) {
  const yel = B.get('road_paint_yellow'), E = 0.003;
  for (const blk of L.blocks) {
    const ch = blk.chain;
    const spans = [];
    for (const rp of ch.ramps) {
      const edge = rp.hw + rp.fl, len = rp.kind === 'ped' ? 5.2 : 2.6;
      if (rp.kind === 'ped') spans.push(rp.end === 0 ? [rp.s0 - edge - len, rp.s0 - edge] : [rp.s0 + edge, rp.s0 + edge + len]);
      else spans.push([rp.s0 - edge - len, rp.s0 - edge], [rp.s0 + edge, rp.s0 + edge + len]);
    }
    for (const [s0, s1] of spans) {
      let prev = null;
      const n = Math.round((s1 - s0) / 0.65);
      for (let i = 0; i <= n; i++) {
        let sv = s0 + (s1 - s0) * i / n;
        if (ch.closed) sv = ((sv % ch.total) + ch.total) % ch.total; else if (sv < 0 || sv > ch.total) { prev = null; continue; }
        const p = ch.evalAt(sv), h = ch.lipAt(sv);
        if (h < G.level.curbH - 0.002) { prev = null; continue; }
        // paint thins out where tyres scrub the face
        if (vnoise(p.x * 0.8, p.z * 0.8) > 0.83) { prev = null; continue; }
        const r = 0.024, ox = p.x + p.nx * E, oz = p.z + p.nz * E;
        const row = [
          yel.v(ox, 0.012, oz, p.nx, 0, p.nz), yel.v(ox, h - r, oz, p.nx, 0, p.nz),
          yel.v(ox - p.nx * r * 0.3, h - r * 0.3 + E, oz - p.nz * r * 0.3, p.nx * 0.7, 0.71, p.nz * 0.7),
          yel.v(ox - p.nx * r, h + E, oz - p.nz * r, 0, 1, 0), yel.v(p.x - p.nx * 0.155, h + E, p.z - p.nz * 0.155, 0, 1, 0),
        ];
        if (prev) for (let k = 0; k < 4; k++) yel.quad(prev[k], row[k], row[k + 1], prev[k + 1]);
        prev = row;
      }
    }
  }
}

export function buildMarkings(G, B, L) {
  const landmark = G.level.intersections.find(it => it.terminal);
  const level = G.level;
  const white = B.get('road_paint_white'), yellow = B.get('road_paint_yellow');
  const crossings = [], stops = [];
  for (const s of level.streets) {
    const runs = kerbRuns(level, s);
    const edge = s.parking.length ? Math.min(...s.parking.map(Math.abs)) - (s.major ? 1.2 : 1.25) : s.half - 0.6; // parking-lane edge line
    for (const r of runs) {
      const atA = r.a0 !== s.from, atB = r.b0 !== s.to;           // is there an intersection at this end
      const a = atA ? r.a0 + CW_OUT + 1.15 : r.a0, b = atB ? r.b0 - CW_OUT - 1.15 : r.b0;
      // centre: double yellow (a one-way street has none)
      if (!s.oneway && (!s.point || b > a)) for (const o of [-0.115, 0.115]) { const p = onStreet(s, a, o), q = onStreet(s, b, o); paintStrip(yellow, p[0], p[1], q[0], q[1], 0.11, 0.05, 1.2); }
      // lane dashes between same-direction lanes
      const lanes = s.lanes.slice().sort((x, y) => x - y);
      for (let i = 0; i < lanes.length - 1; i++) {
        if (!s.oneway && lanes[i] * lanes[i + 1] < 0) continue;
        const o = (lanes[i] + lanes[i + 1]) / 2;
        for (let t = a + 2.5; t + 3 < b - 1; t += 9) { const p = onStreet(s, t, o), q = onStreet(s, t + 3, o); paintStrip(white, p[0], p[1], q[0], q[1], 0.11, 0.07, 0.75); }
      }
      // parking-lane edge lines with bay ticks
      for (const sd of [-1, 1]) {
        const pa = atA ? r.a0 + 9.5 : r.a0, pb = atB ? r.b0 - 9.5 : r.b0;
        // no parking across an alley mouth: the line breaks there
        const spans = [[pa, pb]];
        for (const m of alleyMouths(level, s, sd)) {
          for (let k = spans.length - 1; k >= 0; k--) {
            const [x0, x1] = spans[k], g0 = m.t - 4.3, g1 = m.t + 4.3;
            if (g1 <= x0 || g0 >= x1) continue;
            spans.splice(k, 1); if (g0 > x0 + 1) spans.push([x0, g0]); if (g1 < x1 - 1) spans.push([g1, x1]);
          }
        }
        for (const [x0, x1] of spans) {
          if (s.point && x1 <= x0) continue;
          const p = onStreet(s, x0, sd * edge), q = onStreet(s, x1, sd * edge);
          paintStrip(white, p[0], p[1], q[0], q[1], 0.1, 0.09, 1.2);
          const nb = Math.max(1, Math.round((x1 - x0) / 6.2));
          if (!s.noParking) for (let i = 0; i <= nb; i++) {   // (bay ticks; a street with no parking has only its edge line)
            const t = x0 + 0.05 + (x1 - x0 - 0.1) * i / nb;
            const u = onStreet(s, t, sd * edge), v = onStreet(s, t, sd * (edge + 1.1));
            paintStrip(white, u[0], u[1], v[0], v[1], 0.1, 0.12, 0.55);
          }
        }
      }
      // intersection ends: crosswalk, stop bar, arrows
      for (const end of [0, 1]) {
        if (!(end ? atB : atA) || (s.point && r.b0-r.a0 < 10)) continue;
        const dir = end ? -1 : 1, k = end ? r.b0 : r.a0;         // dir points from the intersection into the run
        const terminal = landmark && (s.axis === 'x'
          ? s.c === landmark.z && Math.abs(k-landmark.x) <= landmark.halfX+.1
          : s.c === landmark.x && Math.abs(k-landmark.z) <= landmark.halfZ+.1);
        const t0 = k + dir * CW_IN, t1 = k + dir * (CW_OUT + (terminal ? .75 : 0));
        // Continental bars, 0.4 m on a 0.95 m pitch. Every bar has its own age: worn hardest where the
        // tyres cross it, ends ragged, and laid as two half-width passes so it breaks up along its length.
        const PITCH = terminal ? 1.08 : .95, BW = terminal ? .49 : .4;
        const nb = Math.floor((2 * s.half - 0.7) / PITCH) + 1, first = -(nb - 1) * PITCH / 2;
        for (let i = 0; i < nb; i++) {
          const o = first + i * PITCH, hs = hash2(Math.round(k * 7 + o * 31) + (s.axis === 'x' ? 0 : 977), Math.round(s.c * 3 + i * 17));
          let track = 9; for (const ln of s.lanes) for (const w of [-0.82, 0.82]) track = Math.min(track, Math.abs(o - (ln + w)));
          const wear = 0.07 + hs * 0.2 + 0.3 * Math.exp(-(track * track) / 0.16);
          const e0 = (hash2(i * 5 + 1, Math.round(k)) - 0.5) * 0.16, e1 = (hash2(i * 5 + 2, Math.round(k)) - 0.5) * 0.16;
          { // one bar, one piece of geometry
            const p = onStreet(s, t0 + dir * e0, o), q = onStreet(s, t1 + dir * e1, o);
            paintStrip(white, p[0], p[1], q[0], q[1], BW + (hs - 0.5) * 0.03, wear, 1.4);
          }
        }
        crossings.push({ street: s, t0: Math.min(t0, t1), t1: Math.max(t0, t1), end: k });
        // stop bar across the lanes that approach the intersection (travel direction = -dir)
        const tb = k + dir * (CW_OUT + 0.85);
        const os = s.lanes.filter((o) => travelSign(s, o) === -dir);
        if (!os.length) continue;                                 // a one-way street has no stop bar on its leaving side
        const sgn = Math.sign(os[0]);
        // stop bar: 0.3 m, in two passes, scrubbed thin in the wheel tracks (right across a one-way street)
        {
          const p = onStreet(s, tb, s.oneway ? -(s.half - 0.25) : sgn * 0.3), q = onStreet(s, tb, s.oneway ? s.half - 0.25 : sgn * (s.half - 0.25));
          paintStrip(white, p[0], p[1], q[0], q[1], 0.3, 0.2, 1.6);
        }
        stops.push({ street: s, t: tb, sign: -dir, lanes: os });
        if (s.major && (!s.point || r.b0-r.a0 >= 28)) {
          const ta = tb + dir * 11.5; // arrow base, pointing toward the intersection
          // left-turn arrow in the lane furthest left of the direction of travel, right-turn arrow in the one furthest right
          const rs = s.oneway ? (s.axis === 'x' ? -dir : dir) : 0;
          const inner = os.reduce((m, o) => (rs ? (o * rs < m * rs ? o : m) : Math.abs(o) < Math.abs(m) ? o : m)), outer = os.reduce((m, o) => (rs ? (o * rs > m * rs ? o : m) : Math.abs(o) > Math.abs(m) ? o : m));
          arrow(white, s, ta, inner, -dir, 'SL'); arrow(white, s, ta, outer, -dir, 'SR');
        }
      }
    }
  }
  return { crossings, stops };
}
