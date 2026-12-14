// Stage 2 validation: checks a built region and returns a list of failed checks (empty = pass).
//
// Thresholds are release gates for data quality. They are set from the first full import of Midtown West
// (see the region report) with margin; lowering one is a decision to accept worse data, made in review.
import { sampleTerrain } from './terrain.mjs';
import { pointInRing } from './geo.mjs';

export const GATES = {
  buildingHeightCoverage: 0.98,   // share of buildings with a measured roof height
  buildingLotCoverage: 0.95,      // share of buildings with a valid BBL that joined a PLUTO lot
  streetWidthCoverage: 0.95,      // share of vehicular segments with a paved width
};

/**
 * Gates on the terrain (terrain.mjs), with the Midtown West values they were set from. `min` and `max` are bounds on
 * the metric of the same name in validateRegion's metrics.
 */
// measured on Midtown West in parentheses
export const TERRAIN_GATES = {
  lidarLandCoverage: { min: 0.99 },         // DEM returns on supported land, before screening
  lidarMedianAbsDifferenceM: { max: 0.5 }, // raw DEM against the independent street survey, before blending
  terrainSpotAcceptance: { min: 0.95 },     // grade / (grade + inconsistent) candidate spots (97.1%)
  terrainCoverage: { min: 0.998 },          // vertices of roadbed, sidewalks, kerbs and buildings with a height
                                            // (99.91%: every gap is a pier or pier shed on the Hudson, see notes)
  terrainFitRmsM: { max: 0.12 },            // stored grid vs the accepted spots it was fitted to (0.085 m)
  terrainFitMaxM: { max: 0.6 },             // (0.42 m)
  terrainLooRmsM: { max: 0.25 },            // each accepted spot predicted from the others: the honest accuracy
                                            // (0.201 m; the survey is ASPRS vertical Class 2 at 1"=100')
  terrainSeamMismatchCount: { max: 0 },     // nodes two tiles share must be identical (0)
  terrainOriginYM: { maxAbs: 0.01 },        // the datum: y = 0 at the origin, checked when a tile covers it (0.000)
};

/**
 * Terrain metrics of a region: how the stored grids meet the survey, whether they cover what will stand on them,
 * whether neighbouring tiles agree, and whether the frame's datum holds. Returns { metrics, failures, notes }: notes
 * are expected gaps, reported but not failures.
 */
export function terrainMetrics(tiles, requireLidar = false) {
  const failures = [], metrics = {}, notes = [];
  const without = tiles.filter((t) => !t.terrain).map((t) => t.tile.key);
  if (without.length) return { metrics, notes, failures: [`tiles without terrain (re-run build): ${without.join(', ')}`] };
  const rms = (a) => (a.length ? Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length) : 0);
  const maxAbs = (a) => a.reduce((m, v) => Math.max(m, Math.abs(v)), 0);

  const verdicts = tiles.flatMap((t) => t.terrain.spots);
  if (requireLidar || tiles.some(t => t.terrain.lidar)) {
    let land = 0, sampled = 0, changed = 0, rejected = 0;
    for (const t of tiles) {
      const stats = t.terrain.lidar;
      if (!stats || !t.sources?.lidar?.sha256 || !t.terrain.inputs?.some(e => e.source === 'lidar' && e.sha256 === t.sources.lidar.sha256)) {
        failures.push(`missing LiDAR provenance for tile ${t.tile.key} (fetch and rebuild)`);
        continue;
      }
      if (stats.deltaCm?.length !== t.terrain.grid.yCm.length ||
          stats.deltaCm.filter(d => d !== 0).length !== stats.changed ||
          ![stats.land, stats.sampled, stats.rejected, stats.changed].every(n => Number.isInteger(n) && n >= 0) ||
          stats.sampled > stats.land || stats.rejected > stats.sampled || stats.changed > stats.sampled) {
        failures.push(`invalid LiDAR counts or offsets for tile ${t.tile.key} (rebuild)`);
        continue;
      }
      land += stats.land;
      sampled += stats.sampled;
      changed += stats.changed;
      rejected += stats.rejected;
    }
    metrics.lidarLandCoverage = land ? sampled / land : 1;
    metrics.lidarRejectedCount = rejected;
    metrics.lidarChangedCount = changed;
    const gradeSpots = verdicts.filter(s => s.use === 'grade');
    const errors = gradeSpots.filter(s => Number.isFinite(s.lidarDifferenceM)).map(s => Math.abs(s.lidarDifferenceM)).sort((a, b) => a - b);
    if (gradeSpots.length && !errors.length) failures.push('LiDAR has no returns at accepted street spots');
    metrics.lidarSpotCount = errors.length;
    if (errors.length) metrics.lidarMedianAbsDifferenceM = (errors[errors.length >> 1] + errors[(errors.length - 1) >> 1]) / 2;
  }
  const grade = verdicts.filter((s) => s.use === 'grade').length, inconsistent = verdicts.filter((s) => s.use === 'inconsistent').length;
  metrics.terrainSpotAcceptance = grade + inconsistent ? grade / (grade + inconsistent) : 1;

  // the stored product end to end: bilinear samples of the cm grid against the spots, in game y
  const fit = [], loo = [];
  for (const t of tiles) {
    const byId = new Map((t.elevation ?? []).map((e) => [e.id, e]));
    for (const s of t.terrain.spots) {
      if (s.use !== 'grade') continue;
      const e = byId.get(s.id);
      if (!e) { failures.push(`terrain of tile ${t.tile.key}: spot ${s.id} is not in its elevation layer`); continue; }
      const y = sampleTerrain(t.terrain, e.position[0], e.position[1]);
      if (y === null) failures.push(`terrain of tile ${t.tile.key} has no height at accepted spot ${s.id}`);
      else fit.push(e.y - y);
      if (s.looM !== null) loo.push(s.looM);
    }
  }
  metrics.terrainFitRmsM = rms(fit); metrics.terrainFitMaxM = maxAbs(fit);
  metrics.terrainLooRmsM = rms(loo); metrics.terrainLooMaxM = maxAbs(loo);

  // coverage: the vertices of what the generators will place on the surface that have a height. The surface ends
  // RADIUS from the last street spot, so piers and pier sheds out on the water have none (their decks are
  // structures); each feature with a gap is listed, with how many of its missing vertices are over water
  const water = tiles.flatMap((t) => (t.water ?? []).flatMap((w) => w.polygons));
  const overWater = (v) => water.some((p) => pointInRing(v, p.outer) && !p.holes.some((h) => pointInRing(v, h)));
  let vertices = 0, covered = 0;
  const gaps = new Map();
  for (const t of tiles) {
    const features = [
      ...['roadbed', 'sidewalks'].flatMap((l) => (t[l] ?? []).map((f) => [l, f.id, f.polygons.flatMap((p) => [p.outer, ...p.holes])])),
      ...(t.curbs ?? []).map((f) => ['curbs', f.id, f.lines]),
      ...(t.buildings ?? []).map((b) => ['buildings', b.id, b.footprint.map((p) => p.outer)]),
    ];
    for (const [layer, id, rings] of features) for (const r of rings) for (const v of r) {
      // a building stored whole in this tile can reach past its edge: sample the tile that contains the vertex
      const owner = tiles.find((u) => v[0] >= u.tile.minX && v[0] <= u.tile.maxX && v[1] >= u.tile.minZ && v[1] <= u.tile.maxZ);
      if (!owner) continue;                                          // outside the region: its tile is not built
      vertices++;
      if (sampleTerrain(owner.terrain, v[0], v[1]) !== null) { covered++; continue; }
      const key = `${layer} ${id}`, g = gaps.get(key) ?? { missing: 0, overWater: 0, at: v };
      g.missing++; if (overWater(v)) g.overWater++;
      gaps.set(key, g);
    }
  }
  metrics.terrainCoverage = vertices ? covered / vertices : 1;
  for (const [key, g] of gaps) notes.push(`no terrain height at ${g.missing} vertices of ${key} (${g.overWater} over water), e.g. (${g.at.join(', ')})`);

  // seams: the last column (row) of a tile and the first of its east (south) neighbour are the same nodes
  const byKey = new Map(tiles.map((t) => [t.tile.key, t]));
  let mismatches = 0;
  const firstMismatch = [];
  for (const a of tiles) {
    const g = a.terrain.grid;
    for (const [di, dj] of [[1, 0], [0, 1]]) {
      const b = byKey.get(`${a.tile.i + di}_${a.tile.j + dj}`);
      if (!b) continue;
      const h = b.terrain.grid;
      for (let k = 0; k < g.cols; k++) {
        const ya = di ? g.yCm[k * g.cols + g.cols - 1] : g.yCm[(g.rows - 1) * g.cols + k];
        const yb = di ? h.yCm[k * h.cols] : h.yCm[k];
        if (ya !== yb) { mismatches++; if (!firstMismatch.length) firstMismatch.push(`${a.tile.key}/${b.tile.key} node ${k}: ${ya} vs ${yb} cm`); }
      }
    }
  }
  metrics.terrainSeamMismatchCount = mismatches;
  if (mismatches) failures.push(`terrain: ${mismatches} nodes differ between neighbouring tiles (${firstMismatch[0]}): the build is not local`);

  const origin = tiles.find((t) => t.tile.minX <= 0 && t.tile.maxX >= 0 && t.tile.minZ <= 0 && t.tile.maxZ >= 0);
  if (origin) metrics.terrainOriginYM = sampleTerrain(origin.terrain, 0, 0);

  for (const [k, g] of Object.entries(TERRAIN_GATES)) {
    const v = metrics[k];
    if (v === undefined) continue;
    if (v === null) failures.push(`${k}: no value`);
    else if (g.min !== undefined && v < g.min) failures.push(`${k} ${v} is under the gate of ${g.min}`);
    else if (g.max !== undefined && v > g.max) failures.push(`${k} ${v} is over the gate of ${g.max}`);
    else if (g.maxAbs !== undefined && Math.abs(v) > g.maxAbs) failures.push(`${k} ${v} is outside the gate of ±${g.maxAbs}`);
  }
  return { metrics, failures, notes };
}

const VEHICULAR = new Set(['street', 'highway', 'bridge', 'tunnel', 'ramp']);

/** Sum of unit vectors along each segment's direction of travel, for one-way segments of a named street. */
export function flowVector(streets, name) {
  let x = 0, z = 0, n = 0, twoWay = 0;
  for (const s of streets) {
    if (s.name !== name || s.type !== 'street' || s.level.from !== 0 || s.level.to !== 0) continue;
    if (s.flow === 'both') { twoWay++; continue; }
    if (s.flow !== 'forward' && s.flow !== 'backward') continue;
    for (const l of s.lines) {
      const a = l[0], b = l.at(-1), d = Math.hypot(b[0] - a[0], b[1] - a[1]), sign = s.flow === 'forward' ? 1 : -1;
      if (d > 0) { x += (sign * (b[0] - a[0])) / d; z += (sign * (b[1] - a[1])) / d; n++; }
    }
  }
  return { x, z, oneWaySegments: n, twoWaySegments: twoWay };
}

/**
 * Cross-checks traffic directions against the legacy level's streets. The two are independent sources (the level
 * was laid out by hand), so agreement verifies the frame's orientation and the meaning of the TRAFDIR codes.
 * Legacy `oneway`: +1 = toward +axis (south on an avenue, east on a street), -1 the other way, absent = two-way.
 */
export function checkLegacyFlow(streets, legacyStreets, nameOf) {
  const failures = [], checked = [];
  for (const ls of legacyStreets) {
    const name = nameOf(ls.id);
    if (!name) continue;
    const f = flowVector(streets, name);
    if (!f.oneWaySegments && !f.twoWaySegments) continue;                    // not in this region
    const along = ls.axis === 'z' ? f.z : f.x;
    const real = f.oneWaySegments > f.twoWaySegments ? Math.sign(along) : 0;
    const want = ls.oneway ? Math.sign(ls.oneway) : 0;
    checked.push({ street: ls.id, name, real, legacy: want });
    if (real !== want) failures.push({ key: `traffic:${name}`, message: `traffic direction of ${name}: data says ${real}, the level says ${want} (+1 = toward +${ls.axis})` });
  }
  return { failures, checked };
}

/**
 * Returns { failures, known, metrics }. `terrain` adds the terrain checks (terrainMetrics). `knownDifferences` maps a check key to the reason it was reviewed and
 * accepted (regions.json); a matching failure is reported under `known` instead of failing the gate, and a known
 * difference that no longer occurs is itself a failure, so the list cannot go stale.
 */
export function validateRegion({ tiles, frameHash, legacy, knownDifferences = {}, terrain = false, lidar = false }) {
  const failures = [], metrics = {}, notes = [];
  const all = (layer) => tiles.flatMap((t) => t[layer] ?? []);
  const stale = tiles.filter((t) => t.frame !== frameHash).map((t) => t.tile.key);
  if (stale.length) failures.push(`tiles built with a different frame (re-run build): ${stale.join(', ')}`);

  const buildings = all('buildings'), streets = all('streets');
  const ratio = (a, b) => (b ? a / b : 1);
  metrics.buildingHeightCoverage = ratio(buildings.filter((b) => b.heightM !== null).length, buildings.length);
  const withBbl = buildings.filter((b) => b.bbl);
  metrics.buildingLotCoverage = ratio(withBbl.filter((b) => b.lot).length, withBbl.length);
  const vehicular = streets.filter((s) => VEHICULAR.has(s.type));
  metrics.streetWidthCoverage = ratio(vehicular.filter((s) => s.widthM !== null).length, vehicular.length);
  for (const [k, min] of Object.entries(GATES)) {
    if (metrics[k] < min) failures.push(`${k} ${(metrics[k] * 100).toFixed(1)}% is under the gate of ${min * 100}%`);
  }
  for (const layer of ['buildings', 'streets', 'trees']) {
    const ids = all(layer).map((f) => f.id);
    if (new Set(ids).size !== ids.length) failures.push(`${layer}: an id appears in more than one tile`);
  }
  if (terrain) {
    const t = terrainMetrics(tiles, lidar);
    Object.assign(metrics, t.metrics);
    failures.push(...t.failures);
    notes.push(...t.notes);
  }
  const known = [];
  if (legacy) {
    const r = checkLegacyFlow(streets, legacy.streets, legacy.nameOf);
    for (const f of r.failures) (knownDifferences[f.key] ? known : failures).push(knownDifferences[f.key] ? `${f.message} [known: ${knownDifferences[f.key]}]` : f.message);
    const seen = new Set(r.failures.map((f) => f.key));
    for (const k of Object.keys(knownDifferences)) if (!seen.has(k)) failures.push(`known difference "${k}" no longer occurs: remove it from regions.json`);
    metrics.legacyFlow = { checked: r.checked.length, agree: r.checked.length - r.failures.length };
  }
  return { failures, known, notes, metrics };
}
