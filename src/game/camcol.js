// Camera collision (polish round 4). The third-person and chase cameras are kept out of the world with a swept sphere
// (radius CAM_R, larger than the corner of the near plane, so the near plane can never cut a surface), tested against
// the colliders the world already registers plus camera-only volumes for what has none:
//   awnings, marquees and shop signs  a band 1.5 m deep along every building face, 2.3 to 3.6 m up (the storefront
//                                     awnings in world/buildings/ground.js hang from about 2.4 m and stand out 1.4 m)
//   hedges and low clutter            props lower than a metre count 0.9 m taller for the camera (a planter's box
//                                     collider is 0.6 m; the hedge in it is about 1.4 m)
// Poles, hydrants and other thin uprights (radius under 0.3 m) do not pull the camera in when they pass between it and
// the lead (a camera that jumps in at every lamp post is worse); the camera is only pushed off them if it would end up
// inside one. Characters within FADE_D of the lens are hidden for that frame instead of drawn from inside.
// Everything here works on axis-aligned boxes and vertical cylinders, so it costs a few thousand comparisons a frame at most.
import * as THREE from 'three';

export const CAM_R = 0.24, FADE_D = 0.6;
const THIN = 0.3, NEAR_R = 14;

export function makeCamCollide(G) {
  const C = G.collision;
  // the camera-only bands in front of a building's faces, made the first time the lens comes near it
  const AWNING_D = 1.5, bands = new WeakMap();
  function bandsOf(b) {
    let list = bands.get(b);
    if (list) return list;
    const base = G.gradeY((b.minX + b.maxX) / 2, (b.minZ + b.maxZ) / 2), D = AWNING_D, { minX, maxX, minZ, maxZ } = b;
    const y0 = base + 2.3, y1 = base + 3.6;
    list = b.y1 - Math.max(b.y0, base) < 5 ? [] : [
      { minX, maxX, minZ: minZ - D, maxZ: minZ, y0, y1 }, { minX, maxX, minZ: maxZ, maxZ: maxZ + D, y0, y1 },
      { minX: minX - D, maxX: minX, minZ, maxZ, y0, y1 }, { minX: maxX, maxX: maxX + D, minZ, maxZ, y0, y1 }];
    bands.set(b, list);
    return list;
  }
  const boxes = [], cyl = [], thin = [];
  // the solids within NEAR_R of a point, as the camera sees them
  function gather(x, z, ignoreRef) {
    boxes.length = 0; cyl.length = 0; thin.length = 0;
    const near = (b) => x > b.minX - NEAR_R && x < b.maxX + NEAR_R && z > b.minZ - NEAR_R && z < b.maxZ + NEAR_R;
    // (through the collision grid, not C.boxes: the island's walls exist only in the grid's cells)
    for (const b of C.near(x, z, NEAR_R + AWNING_D)) {
      if (!b._box) {
        if (Math.abs(b.x - x) <= NEAR_R && Math.abs(b.z - z) <= NEAR_R) (b.r < THIN ? thin : cyl).push(b);
        continue;
      }
      if (b.tag === 'building') for (const band of bandsOf(b)) if (near(band)) boxes.push(band);
      if (!near(b) || (ignoreRef && b.ref === ignoreRef)) continue;
      const low = b.y1 - b.y0 < 1.0 && b.maxX - b.minX < 3.2 && b.maxZ - b.minZ < 3.2 && b.tag !== 'vehicle';
      boxes.push(low ? { minX: b.minX, maxX: b.maxX, minZ: b.minZ, maxZ: b.maxZ, y0: b.y0, y1: b.y1 + 0.9 } : b);
    }
  }
  // first contact of a sphere of radius r moving from o along unit d, within len (Infinity if none). A box or cylinder
  // that already holds the start is ignored (the start is the lead's head or shoulder, which is outside by construction).
  const o3 = [0, 0, 0], d3 = [0, 0, 0];
  function sweep(o, d, len, r) {
    let best = len;
    o3[0] = o.x; o3[1] = o.y; o3[2] = o.z; d3[0] = d.x; d3[1] = d.y; d3[2] = d.z;
    for (const b of boxes) {
      const mn = [b.minX - r, b.y0 - r, b.minZ - r], mx = [b.maxX + r, b.y1 + r, b.maxZ + r];
      let t0 = 0, t1 = best, axis = -1, miss = false;
      for (let a = 0; a < 3; a++) {
        if (Math.abs(d3[a]) < 1e-9) { if (o3[a] < mn[a] || o3[a] > mx[a]) { miss = true; break; } continue; }
        let ta = (mn[a] - o3[a]) / d3[a], tb = (mx[a] - o3[a]) / d3[a]; if (ta > tb) { const q = ta; ta = tb; tb = q; }
        if (ta > t0) { t0 = ta; axis = a; } if (tb < t1) t1 = tb; if (t0 > t1) { miss = true; break; }
      }
      if (!miss && axis >= 0 && t0 > 0 && t0 < best) best = t0;
    }
    for (const c of cyl) {
      const ox = o.x - c.x, oz = o.z - c.z, a = d.x * d.x + d.z * d.z, rr = c.r + r; if (a < 1e-9) continue;
      const bq = 2 * (ox * d.x + oz * d.z), cq = ox * ox + oz * oz - rr * rr; if (cq < 0) continue;
      const disc = bq * bq - 4 * a * cq; if (disc < 0) continue;
      const t = (-bq - Math.sqrt(disc)) / (2 * a); if (t <= 0 || t >= best) continue;
      const y = o.y + d.y * t; if (y < c.y0 - r || y > c.y1 + r) continue;
      best = t;
    }
    return best;
  }
  // push a camera position off thin uprights it would sit inside (horizontally)
  function pushThin(p, r) {
    for (const c of thin) {
      if (p.y < c.y0 - r || p.y > c.y1 + r) continue;
      const dx = p.x - c.x, dz = p.z - c.z, d = Math.hypot(dx, dz), rr = c.r + r;
      if (d < rr) { const k = d > 1e-4 ? rr / d : 0; p.x = c.x + (d > 1e-4 ? dx * k : rr); p.z = c.z + (d > 1e-4 ? dz * k : 0); }
    }
  }
  // is a point inside any gathered solid (inflated by r)?
  function inside(p, r) {
    for (const b of boxes) if (p.x > b.minX - r && p.x < b.maxX + r && p.z > b.minZ - r && p.z < b.maxZ + r && p.y > b.y0 - r && p.y < b.y1 + r) return true;
    for (const c of cyl) if (p.y > c.y0 - r && p.y < c.y1 + r && Math.hypot(p.x - c.x, p.z - c.z) < c.r + r) return true;
    return false;
  }
  // hide people the lens is about to enter (their model, not the character: game logic still sees them)
  const hidden = new Set();
  function fade(cam, except) {
    for (const c of hidden) { const m = c.group.children[0]; if (m && !m.visible && !tooClose(c, cam)) m.visible = true; if (!m || m.visible) hidden.delete(c); }
    for (const c of G.characters?.list || []) {
      if (c === except || !c.group.visible) continue;
      if (tooClose(c, cam)) { const m = c.group.children[0]; if (m && m.visible) { m.visible = false; hidden.add(c); } }
    }
  }
  const tooClose = (c, cam) => { const p = c.group.position, dy = cam.y - p.y; if (dy < -0.3 || dy > (c.height || 1.8) + 0.3) return false; return Math.hypot(cam.x - p.x, cam.z - p.z) < (c.radius || 0.35) + FADE_D; };
  function unfadeAll() { for (const c of hidden) { const m = c.group.children[0]; if (m) m.visible = true; } hidden.clear(); }
  return { gather, sweep, pushThin, inside, fade, unfadeAll, hidden, get boxes() { return boxes; } };
}
