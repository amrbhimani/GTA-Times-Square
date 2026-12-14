// Calibration: finds the frame origin and grid bearing that put the real street grid on the game's existing grid.
//
// The existing level (src/data/city.js) defines avenues by x and streets by z. Their real centre lines come from the
// city's street centreline (CSCL). A least-squares line is fitted through each named avenue and street, the
// lines are intersected, and a rigid 2D transform (rotation + translation, scale fixed at 1, because the game is in
// real metres) maps the real intersections onto the game's. The residuals at each intersection measure how far
// the hand-placed grid is from the real one. The vertical datum (verticalDatum) puts y = 0 on the real street grade
// at the origin, where the level has its road surface.
import { Frame } from './frame.mjs';
import { linesOf, fitLine, intersectLines, distanceToLine } from './geo.mjs';
import { whereFor } from './socrata.mjs';
import { getEntry } from './fetch.mjs';
import { LAYERS } from './layers.mjs';
import { TERRAIN, TERRAIN_INPUTS, classifySpots, surfaceAt, supportRadius } from './terrain.mjs';

const DEG = Math.PI / 180;

/** CSCL full_street_name (spaces collapsed) of each avenue the level names. */
export const AVENUE_NAMES = {
  sixth: 'AVE OF THE AMERICAS', seventh: '7 AVE', eighth: '8 AVE', ninth: '9 AVE', tenth: '10 AVE', eleventh: '11 AVE', twelfth: '12 AVE',
};
export const streetName = (n) => `W ${n} ST`;
export const collapse = (s) => String(s ?? '').replace(/\s+/g, ' ').trim();

/**
 * Rigid 2D least-squares fit (Kabsch): rotation angle and translation minimising sum |R p + t - q|^2.
 * Also returns the best similarity scale, as a diagnostic of whether the targets are uniformly scaled.
 */
export function fitRigid(P, Q) {
  const n = P.length;
  if (n < 2 || n !== Q.length) throw new Error(`fitRigid needs >= 2 matching points (got ${P.length}, ${Q.length})`);
  const mean = (A) => [A.reduce((s, a) => s + a[0], 0) / n, A.reduce((s, a) => s + a[1], 0) / n];
  const pm = mean(P), qm = mean(Q);
  let sdot = 0, scross = 0, spp = 0;
  for (let k = 0; k < n; k++) {
    const px = P[k][0] - pm[0], py = P[k][1] - pm[1], qx = Q[k][0] - qm[0], qy = Q[k][1] - qm[1];
    sdot += px * qx + py * qy; scross += px * qy - py * qx; spp += px * px + py * py;
  }
  const theta = Math.atan2(scross, sdot), c = Math.cos(theta), s = Math.sin(theta);
  const t = [qm[0] - (c * pm[0] - s * pm[1]), qm[1] - (s * pm[0] + c * pm[1])];
  return { theta, t, scale: Math.hypot(sdot, scross) / spp };
}

/** Fitted centre lines (in a frame's game coordinates) for each named road, from CSCL records. */
export function fitRoadLines(frame, records, names) {
  const lines = {};
  for (const [key, name] of Object.entries(names)) {
    const pts = [];
    for (const f of records) {
      const p = f.properties;
      // constructed (2), at grade (13), ordinary streets (1) or highways (2) only: no ramps, paths or tunnels
      if (collapse(p.full_street_name) !== name || p.status !== '2' || !['1', '2'].includes(p.rw_type)) continue;
      if (p.from_level_code !== '13' || p.to_level_code !== '13') continue;
      for (const l of linesOf(frame, f.geometry)) pts.push(...l);
    }
    if (pts.length < 2) continue;
    const line = fitLine(pts);
    const rms = Math.sqrt(pts.reduce((s, q) => s + distanceToLine(q, line) ** 2, 0) / pts.length);
    lines[key] = { line, points: pts.length, straightnessRmsM: rms };
  }
  return lines;
}

/**
 * Runs the calibration. `legacy` is { AVE: {name: x}, ST: {number: z} } from the level; `fitAvenues` are the avenues
 * used for the fit (the rest are only reported).
 */
export async function calibrate({ frameDef, legacy, legacyBounds, registry, store, update, log, fitAvenues, net }) {
  const source = registry.sources.streets;
  let frame = new Frame(frameDef);
  const ring = frame.rectToLonLatRing(legacyBounds, 60);
  const { entry } = await getEntry({ store, sourceId: 'streets', source, key: 'calibration', wheres: [whereFor(source, { ring })], update, log, net });
  store.saveLock();

  const avenueNames = Object.fromEntries(Object.keys(legacy.AVE).filter((k) => AVENUE_NAMES[k]).map((k) => [k, AVENUE_NAMES[k]]));
  const streetNames = Object.fromEntries(Object.keys(legacy.ST).map((n) => [n, streetName(n)]));

  // Two passes: the first from the provisional frame, the second re-centred on the fitted origin so the transverse
  // Mercator projection is centred exactly where the game's (0, 0) is.
  let fit, pairs;
  for (let pass = 0; pass < 2; pass++) {
    const aves = fitRoadLines(frame, entry.records, avenueNames), sts = fitRoadLines(frame, entry.records, streetNames);
    pairs = [];
    for (const [a, A] of Object.entries(aves)) for (const [n, S] of Object.entries(sts)) {
      const p = intersectLines(A.line, S.line);
      if (p) pairs.push({ avenue: a, street: n, real: p, legacy: [legacy.AVE[a], legacy.ST[n]] });
    }
    const used = pairs.filter((q) => fitAvenues.includes(q.avenue));
    if (used.length < 6) throw new Error(`calibration: only ${used.length} usable intersections (are the street names in CSCL still ${JSON.stringify(avenueNames)}?)`);
    // fit in (x, -z), where the frame's map is a proper rotation
    fit = fitRigid(used.map((q) => [q.real[0], -q.real[1]]), used.map((q) => [q.legacy[0], -q.legacy[1]]));
    // the game point that lands on the legacy origin, then the new frame definition
    const c = Math.cos(fit.theta), s = Math.sin(fit.theta);
    const ox = -(c * fit.t[0] + s * fit.t[1]), oNegZ = -(-s * fit.t[0] + c * fit.t[1]);
    const [lon, lat] = frame.toLonLat(ox, -oNegZ);
    // a rotation by theta in (x, -z) is a change of bearing by theta (see frame.mjs)
    frameDef = { ...frameDef, origin: { lat: round(lat, 9), lon: round(lon, 9) }, gridBearingDeg: round(frameDef.gridBearingDeg + fit.theta / DEG, 6) };
    frame = new Frame(frameDef);
    pairs.lines = { aves, sts };
  }

  // residuals in the final frame
  const residuals = pairs.map((q) => ({
    avenue: q.avenue, street: q.street, usedInFit: fitAvenues.includes(q.avenue),
    real: q.real.map((v) => round(v, 2)), legacy: q.legacy, dx: round(q.real[0] - q.legacy[0], 2), dz: round(q.real[1] - q.legacy[1], 2),
  }));
  const fitted = residuals.filter((r) => r.usedInFit), err = (r) => Math.hypot(r.dx, r.dz);
  const byAvenue = {}, byStreet = {};
  for (const r of residuals) {
    (byAvenue[r.avenue] ??= []).push(r.dx);
    (byStreet[r.street] ??= []).push(r.dz);
  }
  const mean = (a) => round(a.reduce((s, v) => s + v, 0) / a.length, 2);
  return {
    frameDef,
    report: {
      intersections: residuals.length,
      usedInFit: fitted.length,
      rmsM: round(Math.sqrt(fitted.reduce((s, r) => s + err(r) ** 2, 0) / fitted.length), 2),
      maxM: round(Math.max(...fitted.map(err)), 2),
      similarityScale: round(fit.scale, 6),
      avenueOffsetM: Object.fromEntries(Object.entries(byAvenue).map(([k, v]) => [k, mean(v)])),
      streetOffsetM: Object.fromEntries(Object.entries(byStreet).map(([k, v]) => [k, mean(v)])),
      straightnessRmsM: Object.fromEntries([...Object.entries(pairs.lines.aves), ...Object.entries(pairs.lines.sts)].map(([k, v]) => [k, round(v.straightnessRmsM, 2)])),
      residuals,
      data: { streets: { dataset: source.dataset, sha256: entry.sha256, fetchedAt: entry.fetchedAt } },
    },
  };
}

/**
 * The vertical datum: the NAVD88 height of the street-grade surface (terrain.mjs) at the game origin, which the
 * level treats as road surface (y = 0 there). Fetches the terrain's inputs for the square of 2 RADIUS + SNAP around
 * the origin (cache key "datum"), the data the surface at one point depends on, so the value equals the one the
 * tile build computes from the same data. Returns { navd88AtY0M, spots, supportM, data }: `spots` is the number of
 * accepted spots within the surface's support radius `supportM` of the origin, the ones that set the value.
 */
export async function verticalDatum({ frameDef, registry, store, update, log, net }) {
  const frame = new Frame(frameDef), reach = 2 * TERRAIN.radiusM + TERRAIN.snapM;
  const ring = frame.rectToLonLatRing({ minX: -reach, maxX: reach, minZ: -reach, maxZ: reach });
  const ctx = { issue: () => null, lot: () => null }, features = {}, data = {};
  for (const id of TERRAIN_INPUTS) {
    const source = registry.sources[id];
    const { entry } = await getEntry({ store, sourceId: id, source, key: 'datum', wheres: [whereFor(source, { ring })], update, log, net });
    const byId = new Map();
    for (const rec of entry.records) { const n = LAYERS[id].normalize(rec, frame, ctx); if (n) byId.set(n.feature.id, n.feature); }
    features[id] = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    data[id] = { dataset: source.dataset, sha256: entry.sha256, fetchedAt: entry.fetchedAt };
  }
  const spots = features.elevation.filter((e) => e.kind === 'spot');
  const { accepted } = classifySpots(spots, features.streets, { minX: 0, maxX: 0, minZ: 0, maxZ: 0 });
  const h = surfaceAt(accepted, 0, 0);
  if (h === null) throw new Error(`vertical datum: no grade spot elevation within ${TERRAIN.radiusM} m of the origin`);
  const d = accepted.map((q) => Math.hypot(q.x, q.z)).filter((v) => v < TERRAIN.radiusM), supportM = supportRadius(d);
  return { navd88AtY0M: round(h, 2), spots: d.filter((v) => v < supportM).length, supportM: round(supportM, 1), data };
}

const round = (v, d) => Math.round(v * 10 ** d) / 10 ** d;
