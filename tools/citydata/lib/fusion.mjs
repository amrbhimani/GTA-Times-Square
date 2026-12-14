// Stage 2. Keep the survey fit on roads. Between them, approach the measured
// bare-earth heights as a smooth correction to the fit. Neither a tunnel nor a
// pier deck is described by this single-valued surface.
import { pointInRing } from './geo.mjs';

export const FUSION = Object.freeze({
  sampleM: 2.5,       // median of about 13 pixels on NOAA's ~1.22 m overview
  smoothM: 6,         // Gaussian sigma, truncated at 2 sigma in each direction
  roadMarginM: 6,     // cover a 4 m cell diagonal beyond the CSCL pavement
  blendM: 20,         // ease in across five grid cells after the protected area
  rejectM: 1.5,       // more than the largest DEM discrepancy at the 791 accepted Midtown spots
});

const ease = t => t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t);

// Distance to a paved centreline corridor or the support of a surveyed spot.
// Addresses on greenways and plazas have spot constraints but no vehicular width.
function influence(x, z, streets, accepted, cellM, distance) {
  let gap = FUSION.blendM;
  for (const s of streets) {
    if (s.type === 'path' || s.level.from !== 0 || s.level.to !== 0) continue;
    const width = (s.widthM ?? 0) / 2 + FUSION.roadMarginM;
    const [x0, z0, x1, z1] = s.bbox;
    if (x < x0 - gap - width || x > x1 + gap + width || z < z0 - gap - width || z > z1 + gap + width) continue;
    gap = Math.min(gap, distance(x, z, s.lines) - width);
    if (gap <= 0) return 0;
  }
  for (const q of accepted) {
    gap = Math.min(gap, Math.hypot(x - q.x, z - q.z) - Math.SQRT2 * cellM);
    if (gap <= 0) return 0;
  }
  return ease(gap / FUSION.blendM);
}

export function fuseTerrain({ grid, sample, base, streets, accepted, distance, water }) {
  const { x0, z0, cols, rows, cellM, yCm } = grid;
  const { smoothM, rejectM } = FUSION;
  const pad = Math.ceil(2 * smoothM / cellM), stride = cols + 2 * pad;
  const residual = new Float64Array(stride * (rows + 2 * pad));
  const eligible = new Uint8Array(cols * rows);
  const stats = { land: 0, sampled: 0, rejected: 0, protected: 0, changed: 0, maxDeltaCm: 0, deltaCm: new Array(cols * rows).fill(0) };
  const polygons = water.flatMap(w => w.polygons);
  // A fixed-size halo, sampled at absolute grid coordinates, makes shared nodes
  // identical even if two tiles were built in different runs. Zero residual at
  // a void means the survey still controls the approach to it.
  for (let r = -pad; r < rows + pad; r++) for (let c = -pad; c < cols + pad; c++) {
    const x = x0 + c * cellM, z = z0 + r * cellM;
    const inside = r >= 0 && r < rows && c >= 0 && c < cols;
    const k = r * cols + c;
    const h = base(x, z);
    if (h === null || polygons.some(p => pointInRing([x, z], p.outer) && !p.holes.some(a => pointInRing([x, z], a)))) continue;
    const dem = sample(x, z);
    if (inside) stats.land++;
    if (dem === null) continue;
    if (inside) { stats.sampled++; eligible[k] = 1; }
    const d = dem - h;
    if (Math.abs(d) >= rejectM) {
      if (inside) stats.rejected++;
      continue;
    }
    // Gradually reduce support for extreme differences (cuts, walls, overpasses).
    residual[(r + pad) * stride + c + pad] = d * ease(2 * (1 - Math.abs(d) / rejectM));
  }
  const kernel = [];
  let sum = 0;
  for (let j = -pad; j <= pad; j++) for (let i = -pad; i <= pad; i++) {
    const w = Math.exp(-(i * i + j * j) * cellM ** 2 / (2 * smoothM ** 2));
    kernel.push([j * stride + i, w]);
    sum += w;
  }
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const k = r * cols + c;
    if (!eligible[k]) continue;
    const x = x0 + c * cellM, z = z0 + r * cellM;
    const weight = influence(x, z, streets, accepted, cellM, distance);
    if (!weight) { stats.protected++; continue; }
    const centre = (r + pad) * stride + c + pad;
    let d = 0;
    for (const [offset, w] of kernel) d += w * residual[centre + offset];
    const delta = Math.round(100 * weight * d / sum);
    if (!delta) continue;
    stats.changed++;
    stats.maxDeltaCm = Math.max(stats.maxDeltaCm, Math.abs(delta));
    stats.deltaCm[k] = delta;
    yCm[k] += delta;
  }
  return stats;
}
