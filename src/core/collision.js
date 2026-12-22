// Static world collision and ray queries. The city is axis-aligned, so static solids are
// AABBs (buildings, barriers) and vertical cylinders (poles, hydrants, trees).
// Dynamic things (people, cars) register as targets so bullets and line-of-sight can find them.
//
// Static solids are kept in a uniform grid (CELL metres), so a query only looks at the solids near it:
// the city has many thousands of them. Boxes tagged 'vehicle' move every frame (cars on rails update
// their box in place), so they stay out of the grid and are tested every time. `boxes` and `circles`
// still hold everything in the order it was added, for code that walks them itself.
import * as THREE from 'three';

const CELL = 16;
const key = (ix, iz) => (ix + 32768) * 65536 + (iz + 32768);

// Bracket the first ground crossing in steps of at most a metre horizontally,
// then bisect that interval to sub-millimetre precision. See CollisionWorld.
function groundDistance(groundY, o, d, limit) {
  if (!groundY) return d.y < -1e-6 ? -o.y / d.y : -1;
  const h = Math.hypot(d.x, d.z);
  if (h < 1e-6) return d.y < 0 ? (groundY(o.x, o.z) - o.y) / d.y : -1;
  const above = t => o.y + t * d.y > groundY(o.x + t * d.x, o.z + t * d.z);
  if (!above(0)) return -1;
  const stride = Math.min(2, 1 / h);
  for (let lo = 0; lo < limit; lo += stride) {
    let hi = Math.min(limit, lo + stride);
    if (above(hi)) continue;
    for (let i = 0; i < 12; i++) {
      const t = (lo + hi) / 2;
      if (above(t)) lo = t; else hi = t;
    }
    return hi;
  }
  return -1;
}

export function makeCollision(groundY = null) {
  const boxes = [];   // { minX, maxX, minZ, maxZ, y0, y1, tag, ref }
  const circles = []; // { x, z, r, y0, y1, tag, ref }
  const targets = []; // { tag, ref, shape: () => ({ x, z, r, y0, y1 }) | null }
  const moving = [];  // the boxes tagged 'vehicle'
  let seq = 0, stamp = 0, revision = 0, grid = null;   // grid: Map cell -> [solid], rebuilt after any add or remove
  const cand = [];
  // the moving boxes go into a coarser grid of their own, rebuilt once a frame (tick()); a box may have moved a
  // frame's worth since, so their queries are widened by MPAD
  const MCELL = 32, MPAD = 3;
  let mgrid = new Map(), mFrame = -1, frameNo = 0;
  function buildMoving() {
    mgrid = new Map(); mFrame = frameNo;
    for (const b of moving) for (let ix = Math.floor(b.minX / MCELL); ix <= Math.floor(b.maxX / MCELL); ix++) for (let iz = Math.floor(b.minZ / MCELL); iz <= Math.floor(b.maxZ / MCELL); iz++) {
      const k = key(ix, iz); let a = mgrid.get(k); if (!a) { a = []; mgrid.set(k, a); } a.push(b);
    }
  }
  function gatherMoving(x0, x1, z0, z1) {
    if (mFrame !== frameNo) buildMoving();
    for (let ix = Math.floor((x0 - MPAD) / MCELL); ix <= Math.floor((x1 + MPAD) / MCELL); ix++) for (let iz = Math.floor((z0 - MPAD) / MCELL); iz <= Math.floor((z1 + MPAD) / MCELL); iz++) {
      const a = mgrid.get(key(ix, iz)); if (!a) continue;
      for (let i = 0; i < a.length; i++) { const o = a[i]; if (o._st !== stamp) { o._st = stamp; cand.push(o); } }
    }
  }

  // Synthesize immutable island walls only in cells visited by a query.
  // Each provider returns stable objects shared by adjacent cells so the
  // query stamp and the vehicle physics body's reference count still work.
  let staticCell;
  function cellAt(ix,iz) {
    const k=key(ix,iz);
    let bucket=grid.get(k);
    if (staticCell && !bucket?.loaded) {
      const walls=staticCell(ix*CELL,iz*CELL,CELL);
      if (!bucket) grid.set(k,bucket=[]);
      for (const wall of walls) {
        if (wall._id===undefined) { wall._id=seq++; wall._box=true; }
        bucket.push(wall);
      }
      bucket.loaded=true;
    }
    return bucket;
  }
  function build() {
    grid = new Map();
    const put = (o, x0, x1, z0, z1) => {
      for (let ix = Math.floor(x0 / CELL); ix <= Math.floor(x1 / CELL); ix++) for (let iz = Math.floor(z0 / CELL); iz <= Math.floor(z1 / CELL); iz++) {
        const k = key(ix, iz); let a = grid.get(k); if (!a) { a = []; grid.set(k, a); } a.push(o);
      }
    };
    for (const b of boxes) if (b.tag !== 'vehicle') put(b, b.minX, b.maxX, b.minZ, b.maxZ);
    for (const c of circles) put(c, c.x - c.r, c.x + c.r, c.z - c.r, c.z + c.r);
  }
  // every solid whose footprint may reach the rectangle, each once, in the order it was added
  function gather(x0, x1, z0, z1, withMoving = true) {
    if (!grid) build();
    stamp++; cand.length = 0;
    for (let ix = Math.floor(x0 / CELL); ix <= Math.floor(x1 / CELL); ix++) for (let iz = Math.floor(z0 / CELL); iz <= Math.floor(z1 / CELL); iz++) {
      const a = cellAt(ix,iz); if (!a) continue;
      for (let i = 0; i < a.length; i++) { const o = a[i]; if (o._st !== stamp) { o._st = stamp; cand.push(o); } }
    }
    if (withMoving) gatherMoving(x0, x1, z0, z1);
    if (cand.length > 1) cand.sort((a, b) => a._id - b._id);
    return cand;
  }
  // the cells a ray crosses in plan (a 2D walk), gathering their solids
  function gatherRay(ox, oz, dx, dz, len) {
    if (!grid) build();
    stamp++; cand.length = 0;
    let ix = Math.floor(ox / CELL), iz = Math.floor(oz / CELL);
    const ex = Math.floor((ox + dx * len) / CELL), ez = Math.floor((oz + dz * len) / CELL);
    const sx = dx > 0 ? 1 : -1, sz = dz > 0 ? 1 : -1;
    const tdx = Math.abs(dx) > 1e-9 ? CELL / Math.abs(dx) : Infinity, tdz = Math.abs(dz) > 1e-9 ? CELL / Math.abs(dz) : Infinity;
    let tx = Math.abs(dx) > 1e-9 ? ((dx > 0 ? (ix + 1) * CELL - ox : ox - ix * CELL) / Math.abs(dx)) : Infinity;
    let tz = Math.abs(dz) > 1e-9 ? ((dz > 0 ? (iz + 1) * CELL - oz : oz - iz * CELL) / Math.abs(dz)) : Infinity;
    for (let n = 0; n < 100000; n++) {
      const a = cellAt(ix,iz);
      if (a) for (let i = 0; i < a.length; i++) { const o = a[i]; if (o._st !== stamp) { o._st = stamp; cand.push(o); } }
      if (ix === ex && iz === ez) break;
      if (tx < tz) { if (tx > len) break; tx += tdx; ix += sx; } else { if (tz > len) break; tz += tdz; iz += sz; }
    }
    // moving boxes: the box round the whole ray (rays are short: bullets, sight lines)
    gatherMoving(Math.min(ox, ox + dx * len), Math.max(ox, ox + dx * len), Math.min(oz, oz + dz * len), Math.max(oz, oz + dz * len));
    return cand;
  }

  const api = {
    boxes, circles, targets,
    setStaticCellProvider(provider) { staticCell=provider; grid=null; revision++; },
    get revision() { return revision; },
    // tag: 'building' | 'barrier' | 'prop' | 'pole' | ... ; ref: anything you want back from a hit.
    addBox(b) { const o = { y0: 0, y1: 100, tag: 'building', ref: null, ...b, _id: seq++, _box: true }; boxes.push(o); if (o.tag === 'vehicle') { moving.push(o); mFrame = -1; } else { grid = null; revision++; } return o; },
    // once a frame (src/main.js): the moving boxes are re-filed
    tick() { frameNo++; },
    addCircle(c) { const o = { y0: 0, y1: 4, tag: 'pole', ref: null, ...c, _id: seq++ }; circles.push(o); grid = null; revision++; return o; },
    addTarget(t) { targets.push(t); return t; },
    removeTarget(t) { const i = targets.indexOf(t); if (i >= 0) targets.splice(i, 1); },
    remove(o) {
      let i = boxes.indexOf(o), removed = false;
      if (i >= 0) { boxes.splice(i, 1); removed = true; }
      i = circles.indexOf(o);
      if (i >= 0) { circles.splice(i, 1); removed = true; }
      i = moving.indexOf(o);
      if (i >= 0) { moving.splice(i, 1); mFrame = -1; } else if (removed) { grid = null; revision++; }
    },
    // The static solids (and moving boxes) whose footprint may reach within r of (x, z), in the order they were added.
    // The array is reused by the next query: copy it to keep it.
    near(x, z, r) { return gather(x - r, x + r, z - r, z + r); },

    // Push a circle (pos.x, pos.z, radius) out of all static solids that overlap its height span.
    // Mutates pos. Returns { hit, nx, nz, tag, depth } for the deepest contact.
    resolveCircle(pos, radius, opts = {}) {
      const y = opts.y ?? groundY?.(pos.x, pos.z) ?? 0, h = opts.height ?? 1.8;
      let hit = false, nx = 0, nz = 0, tag = null, depth = 0;
      for (let iter = 0; iter < 2; iter++) {
        const list = gather(pos.x - radius - 0.5, pos.x + radius + 0.5, pos.z - radius - 0.5, pos.z + radius + 0.5);
        for (let k = 0; k < list.length; k++) {
          const b = list[k];
          if (b.y1 <= y + 0.25 || b.y0 >= y + h) continue;
          if (b._box) {
            const cx = Math.max(b.minX, Math.min(pos.x, b.maxX)), cz = Math.max(b.minZ, Math.min(pos.z, b.maxZ));
            const dx = pos.x - cx, dz = pos.z - cz, d2 = dx * dx + dz * dz;
            if (d2 >= radius * radius) continue;
            let pen, ux, uz;
            if (d2 > 1e-9) { const d = Math.sqrt(d2); pen = radius - d; ux = dx / d; uz = dz / d; } else {
              // centre is inside the box: leave by the nearest face
              const l = pos.x - b.minX, r = b.maxX - pos.x, t = pos.z - b.minZ, bt = b.maxZ - pos.z, m = Math.min(l, r, t, bt);
              if (m === l) { ux = -1; uz = 0; } else if (m === r) { ux = 1; uz = 0; } else if (m === t) { ux = 0; uz = -1; } else { ux = 0; uz = 1; }
              pen = m + radius;
            }
            pos.x += ux * pen; pos.z += uz * pen; hit = true;
            if (pen > depth) { depth = pen; nx = ux; nz = uz; tag = b.tag; }
          }
        }
        // (circles after boxes, as before: a pole is pushed out of after the walls)
        for (let k = 0; k < list.length; k++) {
          const c = list[k];
          if (c._box || c.y1 <= y + 0.25 || c.y0 >= y + h) continue;
          const dx = pos.x - c.x, dz = pos.z - c.z, rr = radius + c.r, d2 = dx * dx + dz * dz;
          if (d2 >= rr * rr) continue;
          const d = Math.sqrt(d2) || 1e-4, pen = rr - d;
          pos.x += (dx / d) * pen; pos.z += (dz / d) * pen; hit = true;
          if (pen > depth) { depth = pen; nx = dx / d; nz = dz / d; tag = c.tag; }
        }
      }
      return { hit, nx, nz, tag, depth };
    },

    // Ray against the ground, static solids and dynamic targets.
    // origin, dir: THREE.Vector3 (dir normalised). Returns null or
    // { dist, point: Vector3, normal: Vector3, tag, ref, kind: 'ground' | 'box' | 'circle' | 'target' }.
    // opts: { staticOnly, noGround, ignoreRef, ignore(solid) }
    raycast(origin, dir, maxDist = 200, opts = {}) {
      let best = maxDist, out = null;
      const set = (dist, nx, ny, nz, tag, ref, kind) => { best = dist; out = { nx, ny, nz, tag, ref, kind }; };
      if (!opts.noGround) { const t = groundDistance(groundY, origin, dir, best); if (t > 0 && t < best) set(t, 0, 1, 0, 'ground', null, 'ground'); }
      const o = [origin.x, origin.y, origin.z], d = [dir.x, dir.y, dir.z];
      const hl = Math.hypot(dir.x, dir.z), list = gatherRay(origin.x, origin.z, hl > 1e-9 ? dir.x / hl : 0, hl > 1e-9 ? dir.z / hl : 0, best * hl + 1);
      const cyl = (c, tag, ref, kind) => {
        const ox = origin.x - c.x, oz = origin.z - c.z;
        const a = dir.x * dir.x + dir.z * dir.z; if (a < 1e-9) return;
        const bq = 2 * (ox * dir.x + oz * dir.z), cq = ox * ox + oz * oz - c.r * c.r;
        const disc = bq * bq - 4 * a * cq; if (disc < 0) return;
        const t = (-bq - Math.sqrt(disc)) / (2 * a); if (t <= 0 || t >= best) return;
        const y = origin.y + dir.y * t; if (y < c.y0 || y > c.y1) return;
        const px = ox + dir.x * t, pz = oz + dir.z * t, l = Math.hypot(px, pz) || 1;
        set(t, px / l, 0, pz / l, tag, ref, kind);
      };
      for (let k = 0; k < list.length; k++) {
        const b = list[k];
        if (opts.ignore && opts.ignore(b)) continue;
        if (!b._box) { cyl(b, b.tag, b.ref, 'circle'); continue; }
        const mins = [b.minX, b.y0, b.minZ], maxs = [b.maxX, b.y1, b.maxZ];
        let t0 = 0, t1 = best, axis = -1, sign = 0, miss = false;
        for (let a = 0; a < 3; a++) {
          if (Math.abs(d[a]) < 1e-9) { if (o[a] < mins[a] || o[a] > maxs[a]) { miss = true; break; } continue; }
          let ta = (mins[a] - o[a]) / d[a], tb = (maxs[a] - o[a]) / d[a], s = -1;
          if (ta > tb) { const tmp = ta; ta = tb; tb = tmp; s = 1; }
          if (ta > t0) { t0 = ta; axis = a; sign = s; }
          if (tb < t1) t1 = tb;
          if (t0 > t1) { miss = true; break; }
        }
        if (miss || axis < 0 || t0 <= 0 || t0 >= best) continue;
        set(t0, axis === 0 ? sign : 0, axis === 1 ? sign : 0, axis === 2 ? sign : 0, b.tag, b.ref, 'box');
      }
      if (!opts.staticOnly) for (const t of targets) {
        if (opts.ignoreRef && t.ref === opts.ignoreRef) continue;
        const s = t.shape(); if (s) cyl(s, t.tag, t.ref, 'target');
      }
      if (!out) return null;
      return { dist: best, point: new THREE.Vector3().copy(origin).addScaledVector(dir, best), normal: new THREE.Vector3(out.nx, out.ny, out.nz), tag: out.tag, ref: out.ref, kind: out.kind };
    },

    // True if nothing static blocks the straight segment a -> b ({x, y, z}).
    lineOfSight(a, b) {
      const o = new THREE.Vector3(a.x, a.y, a.z), d = new THREE.Vector3(b.x - a.x, b.y - a.y, b.z - a.z);
      const len = d.length(); if (len < 1e-6) return true; d.multiplyScalar(1 / len);
      return api.raycast(o, d, len, { staticOnly: true, noGround: true }) === null;
    },
  };
  return api;
}
