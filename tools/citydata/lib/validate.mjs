// Stage 2 validation: checks a built region and returns a list of failed checks (empty = pass).
//
// Thresholds are release gates for data quality. They are set from the first full import of Midtown West
// (see the region report) with margin; lowering one is a decision to accept worse data, made in review.
export const GATES = {
  buildingHeightCoverage: 0.98,   // share of buildings with a measured roof height
  buildingLotCoverage: 0.95,      // share of buildings with a valid BBL that joined a PLUTO lot
  streetWidthCoverage: 0.95,      // share of vehicular segments with a paved width
};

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
 * Returns { failures, known, metrics }. `knownDifferences` maps a check key to the reason it was reviewed and
 * accepted (regions.json); a matching failure is reported under `known` instead of failing the gate, and a known
 * difference that no longer occurs is itself a failure, so the list cannot go stale.
 */
export function validateRegion({ tiles, frameHash, legacy, knownDifferences = {} }) {
  const failures = [], metrics = {};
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
  const known = [];
  if (legacy) {
    const r = checkLegacyFlow(streets, legacy.streets, legacy.nameOf);
    for (const f of r.failures) (knownDifferences[f.key] ? known : failures).push(knownDifferences[f.key] ? `${f.message} [known: ${knownDifferences[f.key]}]` : f.message);
    const seen = new Set(r.failures.map((f) => f.key));
    for (const k of Object.keys(knownDifferences)) if (!seen.has(k)) failures.push(`known difference "${k}" no longer occurs: remove it from regions.json`);
    metrics.legacyFlow = { checked: r.checked.length, agree: r.checked.length - r.failures.length };
  }
  return { failures, known, metrics };
}
