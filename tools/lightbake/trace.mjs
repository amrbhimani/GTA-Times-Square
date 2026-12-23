// The ray work of the light bake, on a height field of the city: no files, no game modules.
//
// Buildings stand on the ground, so along one compass direction the rays of a probe can be settled
// in a single march outwards: each time the skyline rises, the rays under it have found what they
// hit. Elevated decks do not stand on the ground and are tested separately, as slabs in the air.
import { COARSE, COLS, LEVELS, PROBE_M, TILE_M, levelHeight, probeIndex } from '../../src/render/bounce_format.js';

// Design choices of the bake. Albedos are typical of the materials, not measured per building.
export const PARAMS = {
  azimuths: 32, elevations: 24, reachM: 320, cellM: 1,
  firstPass: { azimuths: 16, elevations: 16, reachM: 240, marginProbes: 8 },
  wallAlbedo: 0.35, deckLight: 0.1,
};
const FIELD_PAD_M = PARAMS.reachM;
const FILL_PROBES = 2;   // probes worked out past the tile's edge, so both tiles treat a shared column alike

// ---- the city as a height field ------------------------------------------------------------------

// A 2D grid of what stands at each cell: its top, which prism owns it, and any deck passing over.
export function makeField(scene, gradeY, minX, minZ, maxX, maxZ, cellM) {
  const x0 = Math.floor(minX / cellM) * cellM, z0 = Math.floor(minZ / cellM) * cellM;
  const nx = Math.ceil((maxX - x0) / cellM), nz = Math.ceil((maxZ - z0) / cellM);
  const top = new Float32Array(nx * nz), owner = new Int32Array(nx * nz).fill(-1);
  // the grade changes slowly (8 m terrain), so it is sampled every 4 m and interpolated
  const G = 4, gx = Math.ceil(nx * cellM / G) + 2, gz = Math.ceil(nz * cellM / G) + 2;
  const grade = new Float32Array(gx * gz);
  for (let j = 0; j < gz; j++) for (let i = 0; i < gx; i++) grade[j * gx + i] = gradeY(x0 + i * G, z0 + j * G);
  for (let j = 0; j < nz; j++) {
    const v = (j + 0.5) * cellM / G, b = Math.floor(v), t = v - b;
    for (let i = 0; i < nx; i++) {
      const u = (i + 0.5) * cellM / G, a = Math.floor(u), s = u - a, k = b * gx + a;
      top[j * nx + i] = (grade[k] * (1 - s) + grade[k + 1] * s) * (1 - t) + (grade[k + gx] * (1 - s) + grade[k + gx + 1] * s) * t;
    }
  }
  const field = { x0, z0, nx, nz, cellM, top, owner, prisms: scene.prisms, deckLo: null, deckHi: null, maxTop: -Infinity };

  // prisms: every cell whose centre is inside the footprint
  const hits = [];
  for (const n of scene.near(x0, z0, x0 + nx * cellM, z0 + nz * cellM)) {
    const { p, top: height } = scene.prisms[n];
    const box = scene.boxes[n];
    const ja = Math.max(0, Math.ceil((box[1] - z0) / cellM - 0.5)), jb = Math.min(nz - 1, Math.floor((box[3] - z0) / cellM - 0.5));
    for (let j = ja; j <= jb; j++) {
      const z = z0 + (j + 0.5) * cellM;
      hits.length = 0;
      for (let e = 0, m = p.length; e < m; e += 2) {
        const ax = p[e], az = p[e + 1], bx = p[(e + 2) % m], bz = p[(e + 3) % m];
        if ((az > z) !== (bz > z)) hits.push(ax + (z - az) * (bx - ax) / (bz - az));
      }
      hits.sort((a, b) => a - b);
      for (let h = 0; h + 1 < hits.length; h += 2) {
        const ia = Math.max(0, Math.ceil((hits[h] - x0) / cellM - 0.5)), ib = Math.min(nx - 1, Math.floor((hits[h + 1] - x0) / cellM - 0.5));
        for (let i = ia; i <= ib; i++) { const k = j * nx + i; if (height > top[k]) { top[k] = height; owner[k] = n; } }
      }
    }
  }
  for (const d of scene.decks) {
    const [ax, ay, az] = d.a, [bx, by, bz] = d.b, dx = bx - ax, dz = bz - az, len2 = dx * dx + dz * dz || 1;
    const ia = Math.max(0, Math.floor((Math.min(ax, bx) - d.half - x0) / cellM)), ib = Math.min(nx - 1, Math.ceil((Math.max(ax, bx) + d.half - x0) / cellM));
    const ja = Math.max(0, Math.floor((Math.min(az, bz) - d.half - z0) / cellM)), jb = Math.min(nz - 1, Math.ceil((Math.max(az, bz) + d.half - z0) / cellM));
    for (let j = ja; j <= jb; j++) for (let i = ia; i <= ib; i++) {
      const x = x0 + (i + 0.5) * cellM, z = z0 + (j + 0.5) * cellM;
      const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2));
      if (Math.hypot(x - ax - t * dx, z - az - t * dz) > d.half) continue;
      if (!field.deckLo) { field.deckLo = new Float32Array(nx * nz).fill(Infinity); field.deckHi = new Float32Array(nx * nz).fill(-Infinity); }
      const y = ay + (by - ay) * t, k = j * nx + i;
      field.deckLo[k] = Math.min(field.deckLo[k], y - d.depth); field.deckHi[k] = Math.max(field.deckHi[k], y);
    }
  }
  for (let k = 0; k < top.length; k++) if (top[k] > field.maxTop) field.maxTop = top[k];
  return field;
}

// The occluders with a lookup by area, so a tile only visits what stands near it.
export function makeScene({ prisms, decks }) {
  const boxes = prisms.map(({ p }) => {
    let a = Infinity, b = Infinity, c = -Infinity, d = -Infinity;
    for (let i = 0; i < p.length; i += 2) { a = Math.min(a, p[i]); c = Math.max(c, p[i]); b = Math.min(b, p[i + 1]); d = Math.max(d, p[i + 1]); }
    return [a, b, c, d];
  });
  const BIN = 256, bins = new Map();
  boxes.forEach(([a, b, c, d], n) => {
    for (let i = Math.floor(a / BIN); i <= Math.floor(c / BIN); i++) for (let j = Math.floor(b / BIN); j <= Math.floor(d / BIN); j++) {
      const key = i + ',' + j;
      if (!bins.has(key)) bins.set(key, []);
      bins.get(key).push(n);
    }
  });
  const near = (minX, minZ, maxX, maxZ) => {
    const found = new Set();
    for (let i = Math.floor(minX / BIN); i <= Math.floor(maxX / BIN); i++) for (let j = Math.floor(minZ / BIN); j <= Math.floor(maxZ / BIN); j++) {
      for (const n of bins.get(i + ',' + j) ?? []) {
        const b = boxes[n];
        if (b[2] >= minX && b[0] <= maxX && b[3] >= minZ && b[1] <= maxZ) found.add(n);
      }
    }
    return [...found].sort((a, b) => a - b);
  };
  return { prisms, decks, boxes, near };
}

const cellAt = (f, x, z) => {
  const i = Math.max(0, Math.min(f.nx - 1, Math.floor((x - f.x0) / f.cellM))), j = Math.max(0, Math.min(f.nz - 1, Math.floor((z - f.z0) / f.cellM)));
  return j * f.nx + i;
};

// The outward direction of the wall of prism `n` nearest to (x, z).
function wallNormal(field, k, x, z, out) {
  const { p } = field.prisms[field.owner[k]];
  let best = Infinity, nx = 0, nz = 0;
  for (let e = 0, m = p.length; e < m; e += 2) {
    const ax = p[e], az = p[e + 1], dx = p[(e + 2) % m] - ax, dz = p[(e + 3) % m] - az, len2 = dx * dx + dz * dz;
    if (!len2) continue;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / len2)), u = x - ax - t * dx, v = z - az - t * dz, d = u * u + v * v;
    if (d < best) {
      // (x, z) is inside the footprint, so outward is the edge normal pointing away from it
      const len = Math.sqrt(len2), flip = (u * -dz + v * dx) > 0 ? -1 : 1;
      best = d; nx = -dz / len * flip; nz = dx / len * flip;
    }
  }
  out[0] = nx; out[1] = nz;
}

// ---- probes --------------------------------------------------------------------------------------

function rays(azimuths, elevations) {
  const az = Array.from({ length: azimuths }, (_, a) => { const t = (a + 0.5) / azimuths * Math.PI * 2; return [Math.cos(t), Math.sin(t)]; });
  // evenly spaced in the sine of the elevation: every ray then stands for the same solid angle
  const up = new Float64Array(elevations), flat = new Float64Array(elevations), slope = new Float64Array(elevations);
  for (let e = 0; e < elevations; e++) { up[e] = -1 + 2 * (e + 0.5) / elevations; flat[e] = Math.sqrt(1 - up[e] * up[e]); slope[e] = up[e] / flat[e]; }
  return { az, up, flat, slope, count: azimuths * elevations };
}
function steps(reach, cell) {
  const out = [];
  for (let d = cell; d <= reach; d += d < 32 ? cell : d < 96 ? cell * 2 : cell * 4) out.push(d);
  return out;
}

// Marches one column of probes. y: the probe heights (ascending). hit(level, ray direction, kind,
// distance, x, y, z, cell) is called once for every ray; kind: 0 sky, 1 ground or roof, 2 wall, 3 deck.
function marchColumn(field, x, z, y, set, dist, hit) {
  const { az, up, flat, slope } = set, E = up.length, { top, owner, deckLo, deckHi, maxTop } = field;
  const next = new Int32Array(y.length), decked = deckLo ? y.map(() => new Uint8Array(E)) : null;
  for (const [cx, cz] of az) {
    next.fill(0);
    if (decked) for (const d of decked) d.fill(0);
    let last = 0;
    for (const d of dist) {
      const px = x + cx * d, pz = z + cz * d, k = cellAt(field, px, pz), h = top[k];
      for (let l = 0; l < y.length; l++) {
        const y0 = y[l];
        let e = next[l];
        const limit = (h - y0) / d;
        while (e < E && slope[e] < limit) {
          if (!decked || !decked[l][e]) {
            const yHit = y0 + last * slope[e];
            // a ray that was still above this cell's top a step ago comes down onto it; otherwise it
            // runs into its side
            const kind = owner[k] < 0 || yHit >= h ? 1 : 2;
            if (kind === 2) hit(l, cx * flat[e], up[e], cz * flat[e], 2, x + cx * last, yHit, z + cz * last, k);
            else hit(l, cx * flat[e], up[e], cz * flat[e], 1, px, h, pz, k);
          }
          e++;
        }
        next[l] = e;
        if (deckLo && deckLo[k] < Infinity) for (let r = e; r < E; r++) {
          if (decked[l][r]) continue;
          const a = y0 + last * slope[r], b = y0 + d * slope[r];
          if (Math.max(a, b) >= deckLo[k] && Math.min(a, b) <= deckHi[k]) { decked[l][r] = 1; hit(l, cx * flat[r], up[r], cz * flat[r], 3, px, deckLo[k], pz, k); }
        }
      }
      last = d;
      // everything left climbs out above the tallest thing there is: it is sky
      let done = true;
      for (let l = 0; l < y.length; l++) {
        const e = next[l];
        if (e < E && !(slope[e] > 0 && y[l] + d * slope[e] > maxTop)) { done = false; break; }
      }
      if (done) break;
    }
    for (let l = 0; l < y.length; l++) for (let e = next[l]; e < E; e++) {
      if (decked && decked[l][e]) continue;
      // nothing within reach: sky above the horizon, open ground below it
      hit(l, cx * flat[e], up[e], cz * flat[e], up[e] > 0 ? 0 : 1, x + cx * last, y[l], z + cz * last, -1);
    }
  }
}

// The sky alone, seen from the points y above (x, z): (a, b) per point, 1 = the whole sky. horizon
// (optional, four per point) takes the share of each quadrant's upward rays that end on a wall.
export function skyColumn(field, x, z, y, { azimuths, elevations, reachM }, horizon) {
  const set = rays(azimuths, elevations), sum = new Float32Array(y.length * 4), perQuadrant = azimuths / 4 * (elevations / 2);
  marchColumn(field, x, z, y, set, steps(reachM, field.cellM), (l, dx, dy, dz, kind) => {
    if (kind === 0) add(sum, l * 4, 1, dx, dy, dz);
    else if (horizon && kind === 2 && dy > 0) horizon[l * 4 + quadrant(dx, dz)] += 1 / perQuadrant;
  });
  normalise(sum, set.count);
  return sum;
}

// ---- one tile ------------------------------------------------------------------------------------

// Probes over the tile and `margin` probes around it, as sums of (f, f * direction) per probe.
function probeGrid(margin) {
  const n = COLS + margin * 2;
  return { n, margin, sum: new Float32Array(n * n * LEVELS * 4), inside: new Uint8Array(n * n * LEVELS), ground: new Float32Array(n * n) };
}
const slot = (g, i, j, l) => (l * g.n + j) * g.n + i;

function columnsOf(grid, field, gradeY, tileX, tileZ, visit) {
  const { n, margin } = grid;
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const x = tileX + (i - margin + 0.5) * PROBE_M, z = tileZ + (j - margin + 0.5) * PROBE_M;
    const ground = gradeY(x, z), k = cellAt(field, x, z);
    grid.ground[j * n + i] = ground;
    const y = Array.from({ length: LEVELS }, (_, l) => ground + levelHeight(l));
    y.forEach((h, l) => { if (field.owner[k] >= 0 && field.top[k] > h) grid.inside[slot(grid, i, j, l)] = 1; });
    visit(i, j, x, z, y);
  }
}

// The probe of the grid nearest to a point, moved up out of any building.
function probeAt(grid, tileX, tileZ, x, y, z) {
  const { n, margin, ground } = grid;
  const i = Math.max(0, Math.min(n - 1, Math.round((x - tileX) / PROBE_M - 0.5) + margin));
  const j = Math.max(0, Math.min(n - 1, Math.round((z - tileZ) / PROBE_M - 0.5) + margin));
  const h = y - ground[j * n + i];
  let l = 0;
  while (l < LEVELS - 1 && Math.abs(levelHeight(l + 1) - h) < Math.abs(levelHeight(l) - h)) l++;
  while (l < LEVELS - 1 && grid.inside[slot(grid, i, j, l)]) l++;
  return slot(grid, i, j, l);
}
// f(n) = a + b . n there, from the first pass.
function lookup(grid, tileX, tileZ, x, y, z, nx, ny, nz) {
  const o = probeAt(grid, tileX, tileZ, x, y, z) * 4, { sum } = grid;
  return Math.max(0, Math.min(1, sum[o] + sum[o + 1] * nx + sum[o + 2] * ny + sum[o + 3] * nz));
}

// sum[o..o+3] collect f and f * direction; over N rays, a = mean f and b = 2 mean(f d), which is the
// cosine-weighted average over the half sphere around n of any f that is linear in the direction.
function add(sum, o, v, dx, dy, dz) { sum[o] += v; sum[o + 1] += v * dx; sum[o + 2] += v * dy; sum[o + 3] += v * dz; }
function normalise(sum, rayCount) {
  for (let o = 0; o < sum.length; o += 4) { sum[o] /= rayCount; sum[o + 1] *= 2 / rayCount; sum[o + 2] *= 2 / rayCount; sum[o + 3] *= 2 / rayCount; }
}

// Probes inside a building take the mean of the neighbours outside it, at their own height first
// (what a wall of that building sees), then from above, then from whatever has been filled.
function fillInside(grid, values) {
  const { n } = grid, todo = [];
  const done = new Uint8Array(grid.inside.length);
  for (let p = 0; p < done.length; p++) done[p] = grid.inside[p] ? 0 : 1;
  for (let l = 0; l < LEVELS; l++) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) if (!done[slot(grid, i, j, l)]) todo.push([i, j, l]);
  const average = (i, j, l, from) => {
    const acc = [0, 0, 0, 0];
    let count = 0;
    for (let b = Math.max(0, j - 1); b <= Math.min(n - 1, j + 1); b++) for (let a = Math.max(0, i - 1); a <= Math.min(n - 1, i + 1); a++) {
      const p = slot(grid, a, b, l);
      if (!from[p]) continue;
      count++;
    }
    if (!count) return false;
    for (const v of values) {
      acc.fill(0);
      for (let b = Math.max(0, j - 1); b <= Math.min(n - 1, j + 1); b++) for (let a = Math.max(0, i - 1); a <= Math.min(n - 1, i + 1); a++) {
        const p = slot(grid, a, b, l);
        if (from[p]) for (let c = 0; c < 4; c++) acc[c] += v[p * 4 + c];
      }
      for (let c = 0; c < 4; c++) v[slot(grid, i, j, l) * 4 + c] = acc[c] / count;
    }
    return true;
  };
  const outside = done.slice();
  for (const [i, j, l] of todo) if (average(i, j, l, outside)) done[slot(grid, i, j, l)] = 1;
  for (let l = LEVELS - 2; l >= 0; l--) for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const p = slot(grid, i, j, l), above = slot(grid, i, j, l + 1);
    if (!done[p] && done[above]) { for (const v of values) for (let c = 0; c < 4; c++) v[p * 4 + c] = v[above * 4 + c]; done[p] = 1; }
  }
  for (let pass = 0; pass < n; pass++) {
    const from = done.slice();
    let left = 0;
    for (const [i, j, l] of todo) {
      const p = slot(grid, i, j, l);
      if (done[p]) continue;
      if (average(i, j, l, from)) done[p] = 1; else left++;
    }
    if (!left) break;
  }
}

// The quadrant of the street grid a horizontal direction falls in: 0 +x, 1 +z, 2 -x, 3 -z.
const quadrant = (dx, dz) => Math.abs(dx) >= Math.abs(dz) ? (dx > 0 ? 0 : 2) : (dz > 0 ? 1 : 3);

// scene: makeScene(). Returns float values per probe of the tile: { sky: [a, b.x, b.y, b.z] each,
// walls, shade (as bounce_format.js describes them), unused }.
// (FILL_PROBES columns are worked out around the tile: walls and shade average one past its far edge.)
export function bakeTile(scene, gradeY, tx, tz, params = PARAMS) {
  const tileX = tx * TILE_M, tileZ = tz * TILE_M, pad = FIELD_PAD_M;
  const field = makeField(scene, gradeY, tileX - pad, tileZ - pad, tileX + TILE_M + pad, tileZ + TILE_M + pad, params.cellM);

  // first pass: plain sky visibility, coarse, over a wider area, to tell how lit a hit surface is
  const first = probeGrid(params.firstPass.marginProbes), horizon = new Float32Array(first.sum.length);
  columnsOf(first, field, gradeY, tileX, tileZ, (i, j, x, z, y) => {
    const around = new Float32Array(LEVELS * 4), sky = skyColumn(field, x, z, y, params.firstPass, around);
    for (let l = 0; l < LEVELS; l++) {
      first.sum.set(sky.subarray(l * 4, l * 4 + 4), slot(first, i, j, l) * 4);
      horizon.set(around.subarray(l * 4, l * 4 + 4), slot(first, i, j, l) * 4);
    }
  });

  // second pass: what reaches each probe
  const set = rays(params.azimuths, params.elevations), dist = steps(params.reachM, params.cellM);
  const grid = probeGrid(FILL_PROBES);
  const walls = new Float32Array(grid.sum.length), shade = new Float32Array(grid.sum.length);
  const n = [0, 0];
  columnsOf(grid, field, gradeY, tileX, tileZ, (i, j, x, z, y) => {
    marchColumn(field, x, z, y, set, dist, (l, dx, dy, dz, kind, hx, hy, hz, k) => {
      const o = slot(grid, i, j, l) * 4;
      if (kind === 0) add(grid.sum, o, 1, dx, dy, dz);
      else if (kind === 1) {
        // ground: as much light as reaches the ground there; a roof is taken as open
        add(grid.sum, o, k >= 0 && field.owner[k] < 0 ? lookup(first, tileX, tileZ, hx, hy + 1, hz, 0, 1, 0) : 1, dx, dy, dz);
      } else if (kind === 3) add(grid.sum, o, params.deckLight, dx, dy, dz);
      else {
        wallNormal(field, k, field.x0 + (k % field.nx + 0.5) * field.cellM, field.z0 + (Math.floor(k / field.nx) + 0.5) * field.cellM, n);
        const wx = hx + n[0] * 3, wz = hz + n[1] * 3, facing = quadrant(-n[0], -n[1]);
        walls[o + facing]++;
        // how high the buildings stand in front of the point hit: the sun must be above that to light it
        shade[o + facing] += horizon[probeAt(first, tileX, tileZ, wx, hy, wz) * 4 + quadrant(n[0], n[1])];
        // (an open wall sees half the sky, so twice its value is how lit it is against open ground)
        add(grid.sum, o, params.wallAlbedo * Math.min(1, 2 * lookup(first, tileX, tileZ, wx, hy, wz, n[0], 0, n[1])), dx, dy, dz);
      }
    });
  });
  normalise(grid.sum, set.count);
  // hits become shares of the upper half sphere; the few probes hemmed in past a whole one are capped
  for (let p = 0; p < walls.length; p++) {
    const share = walls[p] / (set.count / 2), cap = share > 1 ? 1 / share : 1;
    walls[p] = share * cap;
    shade[p] = shade[p] / (set.count / 2) * cap;
  }
  fillInside(grid, [grid.sum, walls, shade]);

  const crop = (values) => {
    const out = new Float32Array(COLS * COLS * LEVELS * 4);
    for (let l = 0; l < LEVELS; l++) for (let j = 0; j < COLS; j++) for (let i = 0; i < COLS; i++) {
      const from = slot(grid, i + FILL_PROBES, j + FILL_PROBES, l) * 4;
      out.set(values.subarray(from, from + 4), probeIndex(i, j, l) * 4);
    }
    return out;
  };
  // walls and shade: every second column, each the [1 2 1] average of its neighbourhood, and the shade
  // of the four quadrants as one number
  const thin = (values) => {
    const out = new Float32Array(COARSE * COARSE * LEVELS * 4);
    for (let l = 0; l < LEVELS; l++) for (let j = 0; j < COARSE; j++) for (let i = 0; i < COARSE; i++) {
      const to = ((l * COARSE + j) * COARSE + i) * 4;
      for (let b = -1; b <= 1; b++) for (let a = -1; a <= 1; a++) {
        const from = slot(grid, i * 2 + a + FILL_PROBES, j * 2 + b + FILL_PROBES, l) * 4, weight = (a ? 1 : 2) * (b ? 1 : 2) / 16;
        for (let c = 0; c < 4; c++) out[to + c] += values[from + c] * weight;
      }
    }
    return out;
  };
  const summed = new Float32Array(shade.length);
  for (let p = 0; p < shade.length; p += 4) summed[p] = (shade[p] + shade[p + 1] + shade[p + 2] + shade[p + 3]) / 2;
  return { sky: crop(grid.sum), walls: thin(walls), shade: thin(summed), unused: unusedProbes(grid) };
}

// Probes no surface ever reads: inside a building, with every neighbour around and above inside too.
// The asset stores them as whatever costs nothing.
function unusedProbes(grid) {
  const out = new Uint8Array(COLS * COLS * LEVELS);
  for (let l = 0; l < LEVELS; l++) for (let j = 0; j < COLS; j++) for (let i = 0; i < COLS; i++) {
    let used = 0;
    for (let c = l; c <= Math.min(LEVELS - 1, l + 1) && !used; c++) for (let b = -1; b <= 1 && !used; b++) for (let a = -1; a <= 1; a++) {
      if (!grid.inside[slot(grid, i + FILL_PROBES + a, j + FILL_PROBES + b, c)]) { used = 1; break; }
    }
    out[probeIndex(i, j, l)] = used ? 0 : 1;
  }
  return out;
}

// Every tile with a building or a deck in or just outside it, in a fixed order.
export function tilesOf(scene, margin = 32) {
  const found = new Map();
  const mark = (a, b, c, d) => {
    for (let x = Math.floor((a - margin) / TILE_M); x <= Math.floor((c + margin) / TILE_M); x++)
      for (let z = Math.floor((b - margin) / TILE_M); z <= Math.floor((d + margin) / TILE_M); z++) found.set(x + ',' + z, [x, z]);
  };
  for (const box of scene.boxes) mark(...box);
  for (const d of scene.decks) mark(Math.min(d.a[0], d.b[0]) - d.half, Math.min(d.a[2], d.b[2]) - d.half, Math.max(d.a[0], d.b[0]) + d.half, Math.max(d.a[2], d.b[2]) + d.half);
  return [...found.values()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}
