// Derives the kerb lines of every block from G.level: a chain of straight kerbs and rounded
// corners per block, the dropped-kerb ramps on it, and the lists other parts of the module
// place things from (corners, alley aprons, free kerb runs).
export const R_CORNER = 3;      // kerb radius at intersections
export const KERB_W = 0.16;     // kerb stone width
export const BAND = 1.45;       // depth of the strip behind the kerb that carries the ramps
export const CW_IN = 1.5, CW_OUT = 4.5; // crosswalk band, measured from the cross street's kerb line

const DIRS = [
  { k: 'N', d: [1, 0], o: [0, -1] }, { k: 'E', d: [0, 1], o: [1, 0] },
  { k: 'S', d: [-1, 0], o: [0, 1] }, { k: 'W', d: [0, -1], o: [-1, 0] },
];

export function buildLayout(level, grid = null) {
  const eps = 0.01, R = R_CORNER;
  const findS = (axis, pred) => level.streets.find((s) => s.axis === axis && pred(s)) || null;
  const out = { blocks: [], corners: [], aprons: [], level };

  for (const b of level.blocks) {
    const st = [
      findS('x', (s) => Math.abs(s.c + s.half + s.sidewalk - b.minZ) < eps),
      findS('z', (s) => Math.abs(s.c - s.half - s.sidewalk - b.maxX) < eps),
      findS('x', (s) => Math.abs(s.c - s.half - s.sidewalk - b.maxZ) < eps),
      findS('z', (s) => Math.abs(s.c + s.half + s.sidewalk - b.minX) < eps),
    ];
    const has = st.map(Boolean);
    const oMinX = st[3] ? st[3].c + st[3].half : b.minX, oMaxX = st[1] ? st[1].c - st[1].half : b.maxX;
    const oMinZ = st[0] ? st[0].c + st[0].half : b.minZ, oMaxZ = st[2] ? st[2].c - st[2].half : b.maxZ;
    const Q = [[oMaxX, oMinZ], [oMaxX, oMaxZ], [oMinX, oMaxZ], [oMinX, oMinZ]]; // corner after side k
    const closed = has.every(Boolean);
    let start = 0;
    if (!closed) { start = -1; for (let k = 0; k < 4; k++) if (has[k] && !has[(k + 3) % 4]) start = k; if (start < 0) continue; }

    const elems = []; let s = 0;
    const breaks = [0];
    const ramps = [];
    for (let j = 0; j < 4; j++) {
      const k = (start + j) % 4; if (!has[k]) break;
      const prevK = (k + 3) % 4, nextK = (k + 1) % 4;
      const hasPrev = closed || j > 0, hasNext = closed || (has[nextK] && j < 3);
      const d = DIRS[k].d, o = DIRS[k].o, qp = Q[prevK], qk = Q[k];
      const p0 = hasPrev ? [qp[0] + d[0] * R, qp[1] + d[1] * R] : [qp[0], qp[1]];
      const p1 = hasNext ? [qk[0] - d[0] * R, qk[1] - d[1] * R] : [qk[0], qk[1]];
      const len = Math.abs((p1[0] - p0[0]) * d[0] + (p1[1] - p0[1]) * d[1]);
      const line = { type: 'line', k, side: DIRS[k].k, street: st[k], p0, p1, d, o, s0: s, len, hasPrev, hasNext };
      elems.push(line);
      // where the corner zone ends: the building corner projected on this kerb
      if (hasPrev) breaks.push(s + (st[prevK].sidewalk - R));
      if (hasNext) breaks.push(s + len - (st[nextK].sidewalk - R));
      // alley aprons on the north and south kerbs of core blocks
      if (b.core && (k === 0 || k === 2)) {
        for (const a of level.alleys) if (a.block === b.id) {
          const sa = s + (a.c - p0[0]) * d[0];
          ramps.push({ s0: sa, hw: a.half + 0.35, fl: 1.0, lip: 0.022, kind: 'apron' });
          breaks.push(sa - a.half, sa + a.half);
          out.aprons.push({ x: a.c, z: p0[1], o, d, alley: a, street: st[k], block: b });
        }
      }
      s += len;
      breaks.push(s);
      if (hasNext) {
        const c = [qk[0] - d[0] * R - o[0] * R, qk[1] - d[1] * R - o[1] * R];
        const arc = { type: 'arc', k, c, d, o, q: qk, s0: s, len: R * Math.PI / 2, streetA: st[k], streetB: st[nextK] };
        elems.push(arc);
        const N = 18; for (let i = 1; i < N; i++) breaks.push(s + arc.len * i / N);
        ramps.push({ s0: s, hw: 0.9, fl: 0.55, lip: 0.012, kind: 'ped', arc, end: 0 });
        ramps.push({ s0: s + arc.len, hw: 0.9, fl: 0.55, lip: 0.012, kind: 'ped', arc, end: 1 });
        // which intersection this corner belongs to
        const it = level.intersections.find((i) => Math.abs(Math.abs(qk[0] - i.x) - i.halfX) < eps && Math.abs(Math.abs(qk[1] - i.z) - i.halfZ) < eps);
        out.corners.push({
          block: b, inter: it, q: qk, c, d, o, sx: Math.sign(qk[0] - it.x), sz: Math.sign(qk[1] - it.z),
          streetA: st[k], streetB: st[nextK], inner: [o[0] + d[0] > 0 ? b.maxX : b.minX, o[1] + d[1] > 0 ? b.maxZ : b.minZ],
        });
        s += arc.len;
        breaks.push(s);
      }
    }
    const total = s;
    for (const r of ramps) for (const t of [-r.hw - r.fl, -r.hw, 0, r.hw, r.hw + r.fl]) {
      let v = r.s0 + t; if (closed) v = ((v % total) + total) % total;
      if (v >= 0 && v <= total) breaks.push(v);
    }
    // Split kerbs at the same survey grid lines as the road. Keep the simpler flat-level layout.
    for (const e of elems) if (e.type === 'line') {
      if (grid) {
        const axis = e.d[0] ? 0 : 1, origin = axis ? grid.z0 : grid.x0;
        const a = Math.min(e.p0[axis], e.p1[axis]), b = Math.max(e.p0[axis], e.p1[axis]);
        for (let i = Math.floor((a - origin) / grid.cellM) + 1; origin + i * grid.cellM < b; i++)
          breaks.push(e.s0 + Math.abs(origin + i * grid.cellM - e.p0[axis]));
      } else {
        const n = Math.ceil(e.len / 12);
        for (let i = 1; i < n; i++) breaks.push(e.s0 + e.len * i / n);
      }
    }
    breaks.sort((a, b2) => a - b2);
    const ss = []; for (const v of breaks) if (!ss.length || v - ss[ss.length - 1] > 1e-4) ss.push(v);

    const chain = { elems, total, closed, ramps };
    const evalAt = (sv) => {
      let e = elems[elems.length - 1];
      for (const c of elems) if (sv <= c.s0 + c.len + 1e-6) { e = c; break; }
      const t = Math.min(Math.max(sv - e.s0, 0), e.len);
      if (e.type === 'line') return { x: e.p0[0] + e.d[0] * t, z: e.p0[1] + e.d[1] * t, nx: e.o[0], nz: e.o[1], e };
      const th = t / R, cs = Math.cos(th), sn = Math.sin(th);
      const nx = cs * e.o[0] + sn * e.d[0], nz = cs * e.o[1] + sn * e.d[1];
      return { x: e.c[0] + R * nx, z: e.c[1] + R * nz, nx, nz, e };
    };
    const lipAt = sv => kerbLip(level.curbH, ramps, sv, closed ? total : 0);
    chain.evalAt = evalAt; chain.lipAt = lipAt;
    chain.stations = ss.map((sv) => {
      const p = evalAt(sv);
      const ax = Math.min(Math.max(p.x, b.minX), b.maxX), az = Math.min(Math.max(p.z, b.minZ), b.maxZ);
      const E = 0.6;
      const ex = Math.min(Math.max(p.x, b.minX + E), b.maxX - E), ez = Math.min(Math.max(p.z, b.minZ + E), b.maxZ - E);
      return { s: sv, x: p.x, z: p.z, nx: p.nx, nz: p.nz, h: lipAt(sv), ax, az, ex, ez, e: p.e };
    });
    out.blocks.push({ b, st, chain });
  }
  return out;
}

// Free kerb runs along one side of a street, between the corners of consecutive cross streets
// (or the level edge). side = +1 (the +z / +x kerb) or -1. Returns [{ a, b }] along-street spans.
export function kerbRuns(level, street, margin = 0) {
  if (street.runs) return margin ? street.runs.map(r=>({ ...r,a:r.a0+margin,b:r.b0-margin })) : street.runs;
  const cross = level.streets.filter((s) => s.axis !== street.axis).sort((a, b) => a.c - b.c);
  const runs = []; let a = street.from;
  for (const c of cross) { const b = c.c - c.half; if (b - a > 1) runs.push({ a: a + (a === street.from ? 0 : margin), b: b - margin, a0: a, b0: b }); a = c.c + c.half; }
  if (street.to - a > 1) runs.push({ a: a + margin, b: street.to, a0: a, b0: street.to });
  return runs;
}

// Distance from (x, z) to the scripted escape path of the robber (G.level.spawn.robberPath), so
// street furniture can keep out of the way of a running character. Infinity if there is no path.
export function distToRobberPath(level, x, z) {
  const p = level.spawn && level.spawn.robberPath; if (!p || p.length < 2) return Infinity;
  let best = Infinity;
  for (let i = 0; i < p.length - 1; i++) {
    const ax = p[i][0], az = p[i][1], bx = p[i + 1][0], bz = p[i + 1][1];
    const dx = bx - ax, dz = bz - az, t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz || 1)));
    best = Math.min(best, Math.hypot(x - ax - dx * t, z - az - dz * t));
  }
  return best;
}

// True if a pole at (x, z) would stand in the middle of one of the level's composed camera shots
// (G.level.shots): close to the camera and near the centre line, or further off but dead centre.
export function inShotLine(level, x, z) {
  for (const k in level.shots) {
    const s = level.shots[k]; if (!s.cam || !s.target || s.cam[1] > 6) continue;
    let vx = s.target[0] - s.cam[0], vz = s.target[2] - s.cam[2]; const vl = Math.hypot(vx, vz) || 1; vx /= vl; vz /= vl;
    const dx = x - s.cam[0], dz = z - s.cam[2], d = Math.hypot(dx, dz);
    if (d < 0.01) return true;
    const along = dx * vx + dz * vz; if (along <= 0) continue;
    const ang = Math.acos(Math.min(1, along / d));
    if ((d < 9 && ang < 0.72) || (d < 45 && ang < 0.085)) return true;
  }
  return false;
}

// Alley mouth centres along a street side (the along-street coordinate), for keeping things clear.
export function alleyMouths(level, street, side) {
  if (street.axis !== 'x') return [];
  const out = [];
  for (const a of level.alleys) {
    const kerb = street.c + side * street.half;
    // the alley reaches this kerb's sidewalk if its end is at the building line on this side
    const line = street.c + side * (street.half + street.sidewalk);
    if (Math.abs(a.from - line) < 0.01 || Math.abs(a.to - line) < 0.01) out.push({ t: a.c, half: a.half, kerb });
  }
  return out;
}

// Only the lowered portions and the asphalt outside a rounded corner differ from
// the road / sidewalk step. Export these few triangles from the same stations as
// the mesh. Each triple is x, z, local height in millimetres. Ignore the tiny
// bevel on the lip so a wheel sees a continuous ramp up to the pavement.
export function kerbTriangles(layout, full = false) {
  const triangles = [], H = layout.level.curbH;
  const point = (x, z, h) => [Math.round(x * 1000), Math.round(z * 1000), Math.round(h * 1000)];
  for (const { chain } of layout.blocks) {
    let prev;
    for (const a of chain.stations) {
      const lip = point(a.x, a.z, a.h);
      const back = point(a.x - a.nx * BAND, a.z - a.nz * BAND, H);
      const edge = full ? point(a.ax,a.az,H) : null;
      if (prev) {
        if (full || a.h < H || prev.h < H) {
          triangles.push([...prev.lip, ...lip, ...back], [...prev.lip, ...back, ...prev.back]);
        }
        if (full) triangles.push([...prev.back,...back,...edge],[...prev.back,...edge,...prev.edge]);
        if (a.e.type === 'arc') {
          triangles.push([...point(...a.e.q, 0), ...point(prev.x, prev.z, 0), ...point(a.x, a.z, 0)]);
        }
      }
      prev = { lip, back, edge, h: a.h, x: a.x, z: a.z };
    }
  }
  return triangles;
}

export function kerbLip(H,ramps,sv,loop = 0) {
  let h = H;
  for (const r of ramps) {
    let t = Math.abs(sv-r.s0);
    if (loop) t = Math.min(t,loop-t);
    if (t<=r.hw) h = Math.min(h,r.lip);
    else if (t<r.hw+r.fl) {
      const u = (t-r.hw)/r.fl;
      h = Math.min(h,r.lip+(H-r.lip)*u*u*(3-2*u));
    }
  }
  return h;
}
