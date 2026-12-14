// Elevated roadways at run time: the ramps and viaducts that cross above the street grade.
//
// tools/citydata writes them for a region as src/data/roadways/<region>.json (`pnpm city:generate`), the level data
// imports it (src/data/city.js), and the format is in tools/citydata/README.md ("The elevated roadways asset").
// Every centre line, width and deck height in it is the city's survey; this file reads it and derives the plan
// geometry the game needs (deck edges, the lots a deck crosses). It has no three.js in it, so the pipeline and the
// unit tests use the same code.

export const ROADWAYS_SCHEMA = 1;
const END_KINDS = ['joint', 'open', 'clipped'];

/** The asset's document, checked. Throws on anything that does not match the format. */
export function parseRoadways(doc) {
  const where = `roadways ${doc?.region ?? '?'}`, fix = '(regenerate it with "pnpm city:generate")';
  if (doc?.schemaVersion !== ROADWAYS_SCHEMA) throw new Error(`${where}: schema ${doc?.schemaVersion}, this game reads ${ROADWAYS_SCHEMA} ${fix}`);
  if (doc.kind !== 'elevated-roadways' || !Array.isArray(doc.sets)) throw new Error(`${where}: not an elevated-roadways asset ${fix}`);
  for (const set of doc.sets) {
    if (typeof set.id !== 'string' || !Array.isArray(set.ramps) || !set.ramps.length) throw new Error(`${where}: set ${set.id} has no ramps ${fix}`);
    for (const r of set.ramps) {
      const name = `${where}: ramp ${r.id}.${r.part} of ${set.id}`;
      if (!(r.widthM > 0)) throw new Error(`${name} has no width ${fix}`);
      if (!Array.isArray(r.points) || r.points.length < 2 || !r.points.every((p) => p.length === 3 && p.every(Number.isFinite))) throw new Error(`${name} has a bad centre line ${fix}`);
      if (!Array.isArray(r.ends) || r.ends.length !== 2 || !r.ends.every((e) => END_KINDS.includes(e))) throw new Error(`${name} has bad ends ${fix}`);
    }
  }
  return doc;
}

/** Every ramp of every set, in the asset's order. */
export const allRamps = (roadways) => (roadways.sets ?? []).flatMap((s) => s.ramps ?? []);

/**
 * The two edges of a deck: for each centre-line point [x, y, z], the points `half` metres to its left and right
 * (left of the direction of travel along the line, seen from above with -z up), mitred at bends so the edges stay
 * parallel to the centre line. A mitre is capped at twice the half width, which a bend sharper than 120° would pass.
 */
export function deckEdges(points, half) {
  const n = points.length, dirs = [];
  for (let k = 1; k < n; k++) {
    const dx = points[k][0] - points[k - 1][0], dz = points[k][2] - points[k - 1][2], l = Math.hypot(dx, dz);
    if (!(l > 0)) throw new Error(`deckEdges: points ${k - 1} and ${k} coincide at (${points[k][0]}, ${points[k][2]})`);
    dirs.push([dx / l, dz / l]);
  }
  const left = [], right = [];
  for (let k = 0; k < n; k++) {
    const a = dirs[Math.max(0, k - 1)], b = dirs[Math.min(n - 2, k)];
    // the normals of the two segments at this point, and the mitre between them
    let mx = a[1] + b[1], mz = -a[0] - b[0];
    const ml = Math.hypot(mx, mz) || 1; mx /= ml; mz /= ml;
    const scale = Math.min(2, 1 / Math.max(1e-6, mx * a[1] - mz * a[0])) * half, [x, y, z] = points[k];
    left.push([x + mx * scale, y, z + mz * scale]); right.push([x - mx * scale, y, z - mz * scale]);
  }
  return { left, right, dirs };
}

/** Distance in plan from (x, z) to the polyline `points` ([x, y, z] each). */
export function distanceToLine(points, x, z) {
  let best = Infinity;
  for (let k = 1; k < points.length; k++) {
    const ax = points[k - 1][0], az = points[k - 1][2], dx = points[k][0] - ax, dz = points[k][2] - az;
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz)));
    best = Math.min(best, Math.hypot(x - ax - t * dx, z - az - t * dz));
  }
  return best;
}

/** True when the deck of `ramp` (its centre line widened by half its width plus `margin`) reaches the rectangle. */
export function deckCrossesRect(ramp, rect, margin = 0) {
  const reach = ramp.widthM / 2 + margin, { minX, maxX, minZ, maxZ } = rect, pts = ramp.points;
  for (let k = 1; k < pts.length; k++) {
    // the distance between a segment and a rectangle is zero when they meet, otherwise it is reached at a segment
    // end (measured to the rectangle) or at a rectangle corner (measured to the segment)
    const a = pts[k - 1], b = pts[k], seg = [a, b];
    const toRect = (p) => Math.hypot(Math.max(minX - p[0], 0, p[0] - maxX), Math.max(minZ - p[2], 0, p[2] - maxZ));
    if (toRect(a) <= reach || toRect(b) <= reach) return true;
    for (const [cx, cz] of [[minX, minZ], [maxX, minZ], [maxX, maxZ], [minX, maxZ]]) if (distanceToLine(seg, cx, cz) <= reach) return true;
    if (segmentCrossesRect(a, b, rect)) return true;
  }
  return false;
}

function segmentCrossesRect(a, b, { minX, maxX, minZ, maxZ }) {
  let t0 = 0, t1 = 1;
  const dx = b[0] - a[0], dz = b[2] - a[2];
  for (const [p, q] of [[-dx, a[0] - minX], [dx, maxX - a[0]], [-dz, a[2] - minZ], [dz, maxZ - a[2]]]) {
    if (p === 0) { if (q < 0) return false; continue; }
    const t = q / p;
    if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    if (t0 > t1) return false;
  }
  return true;
}

/**
 * The level without the buildings that stand where a deck runs. In the survey the ground under these ramps is open
 * (the decks cross above a yard), so a filler building there (`outer: true`, generated only to close the view at the
 * map's edge) is removed. A deck over any other lot is a conflict someone has to decide, so it throws.
 * Returns { lots, removed, yards } (removed: the ids, in the level's order; yards: the footprints left open,
 * which the street module paves).
 */
export function clearLotsUnderDecks(lots, roadways) {
  const ramps = allRamps(roadways), removed = [], yards = [];
  const kept = lots.filter((lot) => {
    const ramp = ramps.find((r) => deckCrossesRect(r, lot));
    if (!ramp) return true;
    if (!lot.outer || lot.custom) throw new Error(`roadways: the deck of ramp ${ramp.id} (${ramp.name}) crosses lot ${lot.id}, which is not a filler building at the map's edge. Decide what stands there in the level data.`);
    removed.push(lot.id);
    yards.push({ id: lot.id, minX: lot.minX, maxX: lot.maxX, minZ: lot.minZ, maxZ: lot.maxZ });
    return false;
  });
  return { lots: kept, removed, yards };
}
