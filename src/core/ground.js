import { buildLayout, kerbTriangles } from '../world/street/layout.js';

// Index the sparse ramp triangles by 4 m cell. Only a query on the pavement
// needs to check this index. Coordinates and offsets are millimetres in level.json.
export function kerbHeight(triangles, curbH) {
  const cells = new Map();
  const cell = mm => Math.floor(mm / 4000);
  const key = (i, j) => i * 65536 + j;
  for (const t of triangles) {
    const x0 = cell(Math.min(t[0], t[3], t[6])), x1 = cell(Math.max(t[0], t[3], t[6]));
    const z0 = cell(Math.min(t[1], t[4], t[7])), z1 = cell(Math.max(t[1], t[4], t[7]));
    for (let i = x0; i <= x1; i++) for (let j = z0; j <= z1; j++) {
      const k = key(i, j);
      if (!cells.has(k)) cells.set(k, []);
      cells.get(k).push(t);
    }
  }
  return (x, z) => {
    x *= 1000; z *= 1000;
    const list = cells.get(key(cell(x), cell(z)));
    if (!list) return curbH;
    for (const t of list) {
      const ax = t[3] - t[0], az = t[4] - t[1], bx = t[6] - t[0], bz = t[7] - t[1];
      const det = ax * bz - az * bx;
      if (!det) continue;
      const u = ((x - t[0]) * bz - (z - t[1]) * bx) / det;
      const v = ((z - t[1]) * ax - (x - t[0]) * az) / det;
      if (u >= 0 && v >= 0 && u + v <= 1) return ((1 - u - v) * t[2] + u * t[5] + v * t[8]) / 1000;
    }
    return curbH;
  };
}

// World-space ground for a running level. Generators use gradeY plus their own local offsets
// (paint, kerb lips, etc.). Characters and vehicles need the finished walking surface instead.
export function makeGround(level, terrain, surfaceAt, flatY) {
  if (!terrain) return { level, gradeY: () => 0, groundY: flatY };
  const { minX, maxX, minZ, maxZ } = level.bounds;
  const layout = buildLayout(level, terrain);
  const kerbs = kerbTriangles(layout), kerbY = kerbHeight(kerbs, level.curbH);
  // Continue the last surveyed land height onto the piers and beyond the map edges.
  // An interior hole is a data error. Never insert a cliff back to the old zero plane.
  function gradeY(x, z) {
    const y = terrain.heightAt(Math.max(minX, Math.min(maxX, x)), Math.max(minZ, Math.min(maxZ, z)));
    if (y == null) throw new Error(`No street grade at (${x}, ${z}) in ${terrain.header.region}. Check city:validate and regenerate the terrain.`);
    return y;
  }
  // Design water plane at zero on the survey datum until tidal data is available.
  const waterY = -terrain.header.navd88AtY0M;
  if (level.river && !Number.isFinite(waterY)) throw new Error('Missing terrain datum for the river. Run pnpm city:generate.');
  function groundY(x, z) {
    const surface = surfaceAt(x, z);
    if (surface === 'water') return waterY;
    const y = gradeY(x, z);
    if (surface === 'road') return y;
    if (surface === 'alley') {
      const a = level.alleys.find(a => Math.abs(x - a.c) <= a.half && z >= a.from && z <= a.to);
      return y + alleyY(level, a, x, z);
    }
    return y + kerbY(x, z);
  }

  // Shots, title fly-throughs and spawn heights are authored relative to the old plane.
  // Copy the affected data once so the Godot export gets world coordinates too.
  const lift = ([x, y, z]) => [x, y + gradeY(x, z), z];
  const shots = Object.fromEntries(Object.entries(level.shots).map(([id, s]) => [id, {
    ...s, cam: lift(s.cam), target: lift(s.target),
  }]));
  const attract = level.attract.map(s => ({
    ...s, from: lift(s.from), to: lift(s.to), lookFrom: lift(s.lookFrom), lookTo: lift(s.lookTo),
  }));
  const spawn = { ...level.spawn };
  for (const id of ['player', 'robber']) {
    const p = spawn[id];
    if (p) spawn[id] = { ...p, y: groundY(p.x, p.z) };
  }
  // The current procedural lots do not correspond 1:1 to surveyed footprints. A kit building's floor
  // datum is the highest pavement on its perimeter, so no doorway is ever below the street; each
  // ground-floor unit then seats itself down to its own stretch of pavement (buildings/batch.js).
  // A landmark places its own entrances and keeps the grade at its centre. Both get a plinth down
  // past the lowest perimeter sample. Detail meshes and distant stand-ins use these datums.
  const lots = level.lots.map(lot => {
    const { minX, maxX, minZ, maxZ } = lot;
    const centre = gradeY((minX + maxX) / 2, (minZ + maxZ) / 2);
    let low = Math.min(centre, gradeY(maxX, maxZ)), high = Math.max(centre, gradeY(maxX, maxZ));
    const step = terrain.cellM / 2, edge = (x, z) => { const y = gradeY(x, z); low = Math.min(low, y); high = Math.max(high, y); };
    for (let x = minX; x < maxX; x += step) { edge(x, minZ); edge(x, maxZ); }
    for (let z = minZ; z < maxZ; z += step) { edge(minX, z); edge(maxX, z); }
    return { ...lot, grade: lot.custom ? centre : high, footing: low - level.curbH };
  });
  const anchors = { ...level.anchors };
  for (const [id, a] of Object.entries(anchors)) {
    if (!Number.isFinite(a.y)) continue;
    const base = a.relativeToWater ? waterY : gradeY(a.x, a.z);
    anchors[id] = { ...a, y: base + a.y };
  }
  const world = { ...level, shots, attract, spawn, lots, kerbs, anchors };
  if (level.river) {
    world.river = { ...level.river, waterY };
    world.backdrop = { ...level.backdrop, waterY };
  }
  return { level: world, gradeY, groundY, layout };
}

// Alley surface profile: a shallow dish toward the central drain line, lifting to sidewalk
// height over the last RAMP metres at each mouth.
export const RAMP = 1.7;
export const DISH_X = [-2.5, -1.2, -0.28, 0, 0.28, 1.2, 2.5], DISH_Y = [0, -0.012, -0.034, -0.05, -0.034, -0.012, 0];
export function alleyY(level, a, x, z) {
  const o = Math.min(2.5, Math.max(-2.5, (x - a.c) * 2.5 / a.half));
  let d = 0;
  for (let i = 0; i < DISH_X.length - 1; i++) if (o >= DISH_X[i] && o <= DISH_X[i + 1]) { d = DISH_Y[i] + (DISH_Y[i + 1] - DISH_Y[i]) * (o - DISH_X[i]) / (DISH_X[i + 1] - DISH_X[i]); break; }
  const e = Math.min(z - a.from, a.to - z);
  const up = e >= RAMP ? 0 : Math.max(0, 1 - e / RAMP);
  return level.curbH * (up * up * (3 - 2 * up)) + d * (1 - up);
}
