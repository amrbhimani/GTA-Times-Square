import { alleyY, DISH_X, RAMP } from '../../core/ground.js';
// Road surfaces, kerbs, sidewalks and alleys.
import { gridSurface } from './geom.js';
import { KERB_W, BAND } from './layout.js';

export function buildGround(G, B, L) {
  const level = G.level, H = level.curbH;
  const road = B.get('asphalt_wet'), curb = B.get('curb'), sw = B.get('sidewalk_concrete'), alleyB = B.get('alley_concrete');

  // ---- roads: north-south strips whole, east-west streets in the pieces between them --------
  for (const s of level.streets) if (s.point) {
    const step = (G.terrain?.cellM ?? 4)/2, n = Math.ceil(s.to/step), cross = Math.ceil(2*s.half/step);
    const buf = s.pathOnly ? alleyB : road;
    gridSurface(buf, Array.from({length:n+1},(_,i)=>Array.from({length:cross+1},(_,j)=>{
      const [x,z]=s.point(s.to*i/n,-s.half+2*s.half*j/cross);
      return [x,s.pathOnly ? .003 : 0,z];
    })));
  }
  const zs = level.streets.filter((s) => !s.point && s.axis === 'z').sort((a, b) => a.c - b.c);
  const xs = level.streets.filter((s) => !s.point && s.axis === 'x').sort((a, b) => a.c - b.c);
  for (const s of zs) {
    const cuts = [s.from]; for (const x of xs) cuts.push(x.c - x.half, x.c + x.half); cuts.push(s.to);
    for (let i = 0; i < cuts.length - 1; i++) road.rectY(s.c - s.half, cuts[i], s.c + s.half, cuts[i + 1], 0);
  }
  for (const s of xs) {
    let a = s.from;
    for (const z of zs) {
      if (z.c + z.half <= a || z.c - z.half >= s.to) continue;
      if (a < z.c - z.half) road.rectY(a, s.c - s.half, z.c - z.half, s.c + s.half, 0);
      a = z.c + z.half;
    }
    if (a < s.to) road.rectY(a, s.c - s.half, s.to, s.c + s.half, 0);
  }

  // ---- kerbs and sidewalks, one chain per block ----------------------------------------------
  const mouths = level.alleys.map((a) => ({ c: a.c, half: a.half, block: a.block }));
  for (const blk of L.blocks) {
    const st = blk.chain.stations; let prev = null;
    for (const a of st) {
      const h = a.h, r = Math.min(0.024, h * 0.45);
      const hb = h + (H - h) * (KERB_W / BAND);
      const cur = {
        k0: curb.v(a.x, -0.08, a.z, a.nx, 0, a.nz),
        k1: curb.v(a.x, h - r, a.z, a.nx, 0, a.nz),
        k2: curb.v(a.x - a.nx * r * 0.3, h - r * 0.3, a.z - a.nz * r * 0.3, a.nx * 0.7, 0.71, a.nz * 0.7),
        k3: curb.v(a.x - a.nx * r, h, a.z - a.nz * r, 0, 1, 0),
        k4: curb.v(a.x - a.nx * KERB_W, hb, a.z - a.nz * KERB_W, 0, 1, 0),
        s4: sw.v(a.x - a.nx * KERB_W, hb, a.z - a.nz * KERB_W, 0, 1, 0),
        s5: sw.v(a.x - a.nx * BAND, H, a.z - a.nz * BAND, 0, 1, 0),
        // Wide walks also need a sample between the ramp band and the building line.
        mid: G.terrain ? sw.v((a.x - a.nx * BAND + a.ax) / 2, H, (a.z - a.nz * BAND + a.az) / 2) : null,
        s6: sw.v(a.ax, H, a.az, 0, 1, 0),
        s7: sw.v(a.ex, H, a.ez, 0, 1, 0),
        a,
      };
      if (prev) {
        curb.quad(prev.k0, cur.k0, cur.k1, prev.k1); curb.quad(prev.k1, cur.k1, cur.k2, prev.k2);
        curb.quad(prev.k2, cur.k2, cur.k3, prev.k3); curb.quad(prev.k3, cur.k3, cur.k4, prev.k4);
        sw.quad(prev.s4, cur.s4, cur.s5, prev.s5);
        if (G.terrain) {
          sw.quad(prev.s5, cur.s5, cur.mid, prev.mid);
          sw.quad(prev.mid, cur.mid, cur.s6, prev.s6);
        } else sw.quad(prev.s5, cur.s5, cur.s6, prev.s6);
        // strip under the building line, except across alley mouths
        const mx = (prev.a.ax + a.ax) / 2;
        const inMouth = blk.b.core && a.e.type === 'line' && (a.e.k === 0 || a.e.k === 2) && mouths.some((m) => m.block === blk.b.id && Math.abs(mx - m.c) < m.half);
        if (!inMouth) sw.quad(prev.s6, cur.s6, cur.s7, prev.s7);
      }
      prev = cur;
    }
    // road-level fillet between each rounded kerb and the square corner of the two kerb lines
    for (const e of blk.chain.elems) if (e.type === 'arc') {
      const qx = e.q[0] + (e.o[0] + e.d[0]) * 0.05, qz = e.q[1] + (e.o[1] + e.d[1]) * 0.05;
      const q = road.v(qx, 0, qz, 0, 1, 0);
      let pv = -1;
      for (const a of st) if (a.s >= e.s0 - 1e-5 && a.s <= e.s0 + e.len + 1e-5) {
        const v = road.v(a.x, 0, a.z, 0, 1, 0);
        if (pv >= 0) road.tri(q, pv, v);
        pv = v;
      }
    }
  }

  // ---- paved block interiors: where a level leaves part of a block open (a plaza), the ground there is
  // stone paving at sidewalk height. Buildings stand on top of it.
  for (const b of level.blocks) if (b.paved) B.get('@plaza').rectY(b.minX + 0.6, b.minZ + 0.6, b.maxX - 0.6, b.maxZ - 0.6, H);

  // ---- yards: open ground under elevated roadways (level.yards), concrete at sidewalk height. It lies just under
  // the sidewalk strip that already reaches a little way inside the old building line.
  const YARD_DROP = 0.005;
  for (const y of level.yards ?? []) alleyB.rectY(y.minX, y.minZ, y.maxX, y.maxZ, H - YARD_DROP);

  // ---- alleys: dished toward a central drain line, ramping up to the sidewalk at each mouth ---
  for (const a of level.alleys) {
    const cols = DISH_X.map((c) => c * a.half / 2.5);
    const rows = [a.from, a.from + RAMP * 0.25, a.from + RAMP * 0.5, a.from + RAMP * 0.75, a.from + RAMP];
    const n = Math.round((a.to - a.from - 2 * RAMP) / 4);
    for (let i = 1; i < n; i++) rows.push(a.from + RAMP + (a.to - a.from - 2 * RAMP) * i / n);
    rows.push(a.to - RAMP, a.to - RAMP * 0.75, a.to - RAMP * 0.5, a.to - RAMP * 0.25, a.to);
    // Keep both the drain profile and every bend in the underlying bilinear grid.
    if (G.terrain && !a.point) {
      const { x0, z0, cellM } = G.terrain;
      const split = (cuts, origin) => {
        const first = Math.floor((cuts[0] - origin) / cellM) + 1, last = cuts.at(-1);
        for (let i = first; origin + i * cellM < last; i++) {
          const v = origin + i * cellM;
          if (!cuts.some(c => Math.abs(c - v) < 1e-5)) cuts.push(v);
        }
        cuts.sort((a, b) => a - b);
      };
      split(rows, z0);
      split(cols, x0 - a.c);
    }
    if (a.point) {
      const n = Math.ceil((a.to-a.from)/2);
      for(let j=1;j<n;j++) rows.push(a.from+(a.to-a.from)*j/n);
      rows.sort((a,b)=>a-b);
    }
    gridSurface(alleyB, rows.map((t) => cols.map((c) => {
      const [x,z] = a.point ? a.point(c,t) : [a.c+c,t];
      return [x,alleyY(level,a,a.c+c,t),z];
    })));
  }
}
