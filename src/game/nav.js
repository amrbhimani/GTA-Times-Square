// Navigation derived from level data: a road graph for vehicles and a sidewalk loop set for
// pedestrians. Nothing here is specific to one level; a new level file yields a new graph.
// A level inside the surveyed island (src/data/manhattan.js) gets one graph for both: the level's own grid, and the
// survey's motor roads joined to it where an avenue or a cross street runs over the boundary.
import { rectangleIndex } from '../core/rectangle_index.js';

const SEAM = 15;    // m: a survey road ending on the boundary this near a level street's line is that street carried on
const REACH = 64;   // m: how far off a road a car is still filed under it without searching the whole graph

export function buildNav(level) {
  const xs = level.streets.filter((s) => s.axis === 'z');
  const zs = level.streets.filter((s) => s.axis === 'x');
  const nodes = []; // intersections
  const key = (sx, sz) => sx.id + '|' + sz.id;
  const byKey = new Map();
  for (const sx of xs) for (const sz of zs) {
    const n = { id: nodes.length, x: sx.c, z: sz.c, sx, sz, edges: [] };
    nodes.push(n); byKey.set(key(sx, sz), n);
  }
  // connect neighbours along each street
  const sortedX = [...xs].sort((a, b) => a.c - b.c), sortedZ = [...zs].sort((a, b) => a.c - b.c);
  for (const sz of sortedZ) for (let i = 0; i + 1 < sortedX.length; i++) link(byKey.get(key(sortedX[i], sz)), byKey.get(key(sortedX[i + 1], sz)), sz);
  for (const sx of sortedX) for (let i = 0; i + 1 < sortedZ.length; i++) link(byKey.get(key(sx, sortedZ[i])), byKey.get(key(sx, sortedZ[i + 1])), sx);
  function link(a, b, street) { const len = Math.hypot(a.x - b.x, a.z - b.z); a.edges.push({ to: b, street, len }); b.edges.push({ to: a, street, len }); }

  if (level.island) joinSurvey();
  const segments = [];
  for (const a of nodes) for (const { to: b, street, len } of a.edges) if (a.id < b.id) {
    segments.push({ a, b, street, len, ux: (b.x - a.x) / len, uz: (b.z - a.z) / len,
      minX: Math.min(a.x, b.x) - REACH, maxX: Math.max(a.x, b.x) + REACH, minZ: Math.min(a.z, b.z) - REACH, maxZ: Math.max(a.z, b.z) + REACH });
  }
  const segmentsNear = rectangleIndex(segments, REACH);

  function joinSurvey() {
    const { roads, coreBounds: [, north, east, south] } = level.island, at = new Map();
    const vertex = (x, z) => {
      const k = x + ',' + z; let n = at.get(k);
      if (!n) at.set(k, n = { id: nodes.length + at.size, x, z, edges: [] });
      return n;
    };
    const near = (v, edge) => Math.abs(v - edge) < 0.2, onSeam = (x, z) => near(z, north) || near(z, south) || near(x, east);
    const drivable = roads.filter(({ width, dir }) => width > 3 && ['FT', 'TF', 'TW'].includes(dir));   // (the survey gives these a direction of traffic)
    const add = ({ width, p }) => {
      const street = { half: width / 2 };
      for (let i = 2; i < p.length; i += 2) {
        const a = vertex(p[i - 2], p[i - 1]), b = vertex(p[i], p[i + 1]);
        if (a !== b) link(a, b, street);
      }
    };
    drivable.forEach(add);
    // The avenue-wide link that tools/citydata/manhattan.py adds at the boundary has no direction, and meets the street
    // it runs to between two of that street's survey points.
    for (const road of roads) {
      if (road.dir || road.width < 13 || !onSeam(road.p[0], road.p[1])) continue;
      const end = vertex(...road.p.slice(-2)); add(road);
      for (const { width, p } of drivable) for (let i = 2; i < p.length; i += 2) {
        const a = vertex(p[i - 2], p[i - 1]), b = vertex(p[i], p[i + 1]);
        if (a === end || b === end) continue;
        if (Math.hypot(end.x - a.x, end.z - a.z) + Math.hypot(end.x - b.x, end.z - b.z) - Math.hypot(b.x - a.x, b.z - a.z) > 0.05) continue;
        link(end, a, { half: width / 2 }); link(end, b, { half: width / 2 });
      }
    }
    const joined = new Set();
    const join = (n, lines, across, end) => {
      const s = lines.reduce((best, l) => Math.abs(l.c - across) < Math.abs(best.c - across) ? l : best);
      if (Math.abs(s.c - across) > SEAM) return;
      link(n, end(s), s); joined.add(n);
    };
    for (const n of at.values()) {
      if (near(n.z, north)) join(n, sortedX, n.x, (s) => byKey.get(key(s, sortedZ[0])));
      else if (near(n.z, south)) join(n, sortedX, n.x, (s) => byKey.get(key(s, sortedZ.at(-1))));
      else if (near(n.x, east)) join(n, sortedZ, n.z, (s) => byKey.get(key(sortedX.at(-1), s)));
    }
    if (!joined.size) throw Error('No surveyed road meets the level: rebuild the Manhattan map');
    // Only what can be driven to from the level: a few stubs in the survey touch nothing.
    for (const n of joined) for (const { to } of n.edges) if (at.get(to.x + ',' + to.z) === to) joined.add(to);
    for (const n of joined) { n.id = nodes.length; nodes.push(n); }
  }

  function nearestNode(x, z) { let best = null, bd = Infinity; for (const n of nodes) { const d = (n.x - x) ** 2 + (n.z - z) ** 2; if (d < bd) { bd = d; best = n; } } return best; }

  // The road under or nearest to a point: { seg, s: metres along it from seg.a }.
  function locate({ x, z }) {
    const near = segmentsNear(x, z); let seg = null, s = 0, best = Infinity;
    for (const q of near.length ? near : segments) {
      const t = Math.max(0, Math.min(q.len, (x - q.a.x) * q.ux + (z - q.a.z) * q.uz));
      const d = (q.a.x + q.ux * t - x) ** 2 + (q.a.z + q.uz * t - z) ** 2;
      if (d < best) { best = d; seg = q; s = t; }
    }
    return { seg, s };
  }

  // Shortest node path (A*). starts and ends: [node, metres already needed to reach it, or still to go from it].
  function search(starts, ends, goal) {
    const cost = new Map(starts), last = new Map(ends), prev = new Map(), open = new Set(cost.keys()), done = new Set();
    let found = null, total = Infinity;
    while (open.size) {
      let n = null, f = Infinity;
      for (const o of open) { const g = cost.get(o) + Math.hypot(o.x - goal.x, o.z - goal.z); if (g < f) { f = g; n = o; } }
      if (f >= total) break;
      open.delete(n); done.add(n);
      if (last.has(n) && cost.get(n) + last.get(n) < total) { found = n; total = cost.get(n) + last.get(n); }
      for (const e of n.edges) {
        const d = cost.get(n) + e.len;
        if (done.has(e.to) || d >= (cost.get(e.to) ?? Infinity)) continue;
        cost.set(e.to, d); prev.set(e.to, n); open.add(e.to);
      }
    }
    const path = []; for (let n = found; n; n = prev.get(n)) path.unshift(n);
    return path;
  }
  const route = (from, to) => search([[from, 0]], [[to, 0]], to);

  // The point to steer for to drive from one place to another: `ahead` metres further along the way there, in the
  // right-hand lane, and the goal itself once the way is shorter than that. `memo` (an object of the caller's) keeps the
  // route between calls for as long as both ends stay on the same two roads.
  function aim(from, goal, ahead, memo = {}) {
    const A = locate(from), B = locate(goal), a = A.seg, b = B.seg;
    if (memo.from !== a || memo.to !== b) {
      memo.from = a; memo.to = b;
      memo.path = a === b ? [] : search([[a.a, A.s], [a.b, a.len - A.s]], [[b.a, B.s], [b.b, b.len - B.s]], goal);
    }
    const on = ({ seg, s }) => ({ x: seg.a.x + seg.ux * s, z: seg.a.z + seg.uz * s });
    let p = on(A), left = ahead, street = a.street;
    const legs = [...memo.path, on(B)];
    for (let i = 0; i < legs.length; i++) {
      const q = legs[i], dx = q.x - p.x, dz = q.z - p.z, len = Math.hypot(dx, dz);
      if (len > left) {
        // right-hand side of travel direction (dx, dz) is (-dz, dx) in x/z with +Z south
        const off = Math.min(1.7, street.half - 1.4) / len, t = left / len;
        return { x: p.x + dx * t - dz * off, z: p.z + dz * t + dx * off };
      }
      left -= len; p = q;
      street = legs[i + 1] && q.edges.find((e) => e.to === legs[i + 1])?.street || b.street;
    }
    return { x: goal.x, z: goal.z };
  }

  // Sidewalk centre-line loops around each block, for pedestrians.
  const loops = [];
  for (const b of level.blocks) {
    const m = 2.2; // metres out from the building line
    const x0 = b.minX - m, x1 = b.maxX + m, z0 = b.minZ - m, z1 = b.maxZ + m;
    const inside = (x, z) => x > level.playable.minX + 4 && x < level.playable.maxX - 4 && z > level.playable.minZ + 4 && z < level.playable.maxZ - 4;
    const pts = [[x0, z0], [x1, z0], [x1, z1], [x0, z1]];
    if (pts.every(([x, z]) => inside(x, z))) loops.push({ block: b.id, pts });
  }

  return { nodes, segmentsNear, nearestNode, route, aim, loops };
}
