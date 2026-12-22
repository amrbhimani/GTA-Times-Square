// Overlapping ground-level patches in game metres. A walker can start up to 4 m
// from the patch centre and look 9 m ahead, leaving room to turn at the seam.
export const HALF = 16, SNAP = 8, STEP = 2, SIDE = 2 * HALF / STEP + 1;
export const RADIUS = 0.33;

// Copy only planar footprints, never scene nodes, actors or the shared near() array.
export function snapshot(G, start, pursuit = false) {
  const x = Math.round(start.x / SNAP) * SNAP, z = Math.round(start.z / SNAP) * SNAP;
  const x0 = x - HALF, z0 = z - HALF, x1 = x + HALF, z1 = z + HALF;
  const obstacles = [];
  const add = (left, right, north, south, r = 0) => {
    if (right < x0 || left > x1 || south < z0 || north > z1) return;
    obstacles.push([left, right, north, south, r]);
  };
  // A signal-controlled crossing is traversed by the original crosswalk logic.
  // No shortcut through the neighbouring carriageway is legal in this mesh.
  if (!pursuit) for (const s of G.level.streets) {
    if (s.axis === 'x') add(s.from, s.to, s.c - s.half, s.c + s.half);
    else add(s.c - s.half, s.c + s.half, s.from, s.to);
  }
  for (const b of G.collision.near(x, z, HALF)) {
    const bx = b._box ? Math.max(b.minX, Math.min(x, b.maxX)) : b.x;
    const bz = b._box ? Math.max(b.minZ, Math.min(z, b.maxZ)) : b.z;
    if (Math.abs(bx - x) > HALF + (b.r || 0) || Math.abs(bz - z) > HALF + (b.r || 0)) continue;
    const y = G.groundY(bx, bz);
    if (b.y1 <= y + .25 || b.y0 >= y + 1.8) continue;
    if (b._box) add(b.minX, b.maxX, b.minZ, b.maxZ);
    else add(b.x - b.r, b.x + b.r, b.z - b.r, b.z + b.r, b.r);
  }
  const heights = new Float32Array(SIDE * SIDE);
  for (let j = 0; j < SIDE; j++) for (let i = 0; i < SIDE; i++) {
    heights[j * SIDE + i] = G.gradeY(x0 + i * STEP, z0 + j * STEP);
  }
  const river = G.level.island && !G.level.island.core(x,z) ? null : G.level.river;
  const piers = x0 < river?.shore ? river.piers.map(p => [p.minX, p.maxX, p.minZ, p.maxZ]) : [];
  return { x0, z0, pursuit, obstacles, heights, bounds: G.level.playable, shore: river?.shore, piers };
}
