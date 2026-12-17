// Worker only. Rasterize the collision snapshot, then let Recast build a
// connected polygon mesh. Rows split at grade samples to follow sloped streets.
import { init, NavMeshQuery, Raw } from 'recast-navigation';
import { generateSoloNavMesh } from 'recast-navigation/generators';
import { HALF, STEP, SIDE, RADIUS } from './patch.js';

const CELL = .25, N = 2 * HALF / CELL, STRIP = STEP / CELL;
const CACHE_LIMIT = 12;
const grid = v => Math.min(N, Math.max(0, Math.floor(v / CELL)));
const dist = (a,b) => Math.hypot(a.x - b.x, a.z - b.z);

function bake({ x0, z0, obstacles, heights, bounds, shore, piers }) {
  const blocked = new Uint8Array(N * N);
  for (const [l,r,n,s,radius] of obstacles) {
    const endX = grid(r - x0), endZ = grid(s - z0);
    for (let j = grid(n - z0); j <= endZ && j < N; j++) {
      for (let i = grid(l - x0); i <= endX && i < N; i++) {
        if (radius && Math.hypot(x0 + (i+.5)*CELL - l - radius, z0 + (j+.5)*CELL - n - radius) > radius + CELL*.71) continue;
        blocked[j*N + i] = 1;
      }
    }
  }
  const vertices = [], indices = [];
  function vertex(i, j) {
    const u = Math.min(SIDE - 2, Math.floor(i / STRIP)), v = Math.min(SIDE - 2, Math.floor(j / STRIP));
    const dx = i / STRIP - u, dz = j / STRIP - v, k = v * SIDE + u;
    const north = heights[k] * (1-dx) + heights[k+1] * dx;
    const south = heights[k+SIDE] * (1-dx) + heights[k+SIDE+1] * dx;
    vertices.push(x0 + i*CELL, north * (1-dz) + south * dz, z0 + j*CELL);
  }
  for (let j = 0; j < N; j++) {
    const z = z0 + (j+.5)*CELL;
    if (z < bounds.minZ || z > bounds.maxZ) continue;
    let left = 0;
    for (let i = 0; i < N; i++) {
      const x = x0 + (i+.5)*CELL;
      if (blocked[j*N+i] || x < bounds.minX || x > bounds.maxX ||
          (x < shore && !piers.some(([a,b,c,d]) => x>=a && x<=b && z>=c && z<=d))) {
        left = i + 1;
        continue;
      }
      if ((i+1) % STRIP && !blocked[j*N+i+1] && x + CELL <= bounds.maxX && !(x < shore)) continue;
      const k = vertices.length / 3;
      vertex(left,j); vertex(left,j+1); vertex(i+1,j+1); vertex(i+1,j);
      indices.push(k,k+1,k+2, k,k+2,k+3);
      left = i+1;
    }
  }
  if (!indices.length) return null;
  const result = generateSoloNavMesh(vertices, indices, {
    cs: CELL, ch: .1, walkableHeight: 18, walkableRadius: Math.ceil(RADIUS / CELL),
    walkableClimb: 3, walkableSlopeAngle: 42, minRegionArea: 2, maxSimplificationError: .5,
  });
  if (!result.success) {
    // Erosion can remove every strip in an alley. The 0.44 generator uses
    // this error when no polygons remain. Cache it only for this footprint.
    if (result.error === 'Failed to create Detour navmesh data') return null;
    throw new Error(result.error);
  }
  const mesh = result.navMesh, query = new NavMeshQuery(mesh);
  return {
    route(start, end) {
      const options = { halfExtents: { x: 1.2, y: 1.5, z: 1.2 } };
      const from = query.findNearestPoly(start, options), to = query.findNearestPoly(end, options);
      if (!from.success || !to.success || !from.nearestRef || !to.nearestRef || dist(from.nearestPoint,start) > .9 || dist(to.nearestPoint,end) > 1.2) return [];
      const { success, path } = query.computePath(from.nearestPoint, to.nearestPoint, options);
      // Detour can return a partial corridor to a disconnected goal.
      if (!success || path.length < 2 || dist(path.at(-1), to.nearestPoint) > .15) return [];
      return path;
    },
    dispose() { query.destroy(); Raw.destroy(query.defaultFilter.raw); mesh.destroy(); },
  };
}

export async function createPlanner() {
  await init();
  const cache = new Map();
  return {
    plan({ patch, start, end }) {
      const key = (patch.pursuit ? 'cop:' : '') + patch.x0 + ',' + patch.z0;
      // Grade and streets are immutable in a session. Parked cars can move.
      const signature = JSON.stringify(patch.obstacles);
      let entry = cache.get(key);
      cache.delete(key);
      const rebuilt = entry?.signature !== signature;
      if (rebuilt) {
        entry?.mesh?.dispose();
        entry = { signature, mesh: bake(patch) };
      }
      cache.set(key, entry);
      if (cache.size > CACHE_LIMIT) {
        const first = cache.keys().next().value;
        cache.get(first).mesh?.dispose();
        cache.delete(first);
      }
      return { path: entry.mesh?.route(start, end) ?? [], rebuilt, cached: cache.size };
    },
    dispose() { for (const e of cache.values()) e.mesh?.dispose(); cache.clear(); },
  };
}
