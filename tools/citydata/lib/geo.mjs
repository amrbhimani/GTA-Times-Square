import { intersection as polyclipIntersection } from 'polyclip-ts';

// Geometry helpers for the game frame's ground plane. Points are [x, z] in metres.
//
// Ring winding convention: signedArea(ring) = 1/2 * sum(x_k z_(k+1) - x_(k+1) z_k). Outer rings have a positive
// signed area and holes a negative one. (Seen from above with +x to the right and +z toward the viewer's bottom,
// as on the game's map, a positive ring runs clockwise.) Rings are stored open: the first point is not repeated.

/** Output precision: 1 cm. The source data is accurate to about +/- 0.6 m (2 ft), so nothing is lost. */
export const PRECISION = 100;
export const round = (v) => Math.round(v * PRECISION) / PRECISION;
const MIN_SEG = 1 / PRECISION;

export function signedArea(ring) {
  let a = 0;
  for (let k = 0, n = ring.length; k < n; k++) {
    const [x0, z0] = ring[k], [x1, z1] = ring[(k + 1) % n];
    a += x0 * z1 - x1 * z0;
  }
  return a / 2;
}

/** Drops the closing point and consecutive duplicates (closer than 1 cm). */
export function cleanPath(points, closed) {
  const out = [];
  for (const p of points) {
    const q = out[out.length - 1];
    if (!q || Math.hypot(p[0] - q[0], p[1] - q[1]) >= MIN_SEG) out.push(p);
  }
  if (closed) while (out.length > 1 && Math.hypot(out[0][0] - out.at(-1)[0], out[0][1] - out.at(-1)[1]) < MIN_SEG) out.pop();
  return out;
}

const projectPoints = (frame, coords) => coords.map(([lon, lat]) => frame.toGame(lon, lat).map(round));

/**
 * A GeoJSON Polygon's coordinates -> { outer, holes } in the game frame, wound by the convention above.
 * Returns null for a degenerate outer ring (fewer than 3 points or under 0.01 m2); degenerate holes are dropped.
 */
export function projectPolygon(frame, rings) {
  const out = [];
  for (let r = 0; r < rings.length; r++) {
    const ring = cleanPath(projectPoints(frame, rings[r]), true);
    const a = signedArea(ring);
    if (ring.length < 3 || Math.abs(a) < 0.01) { if (r === 0) return null; continue; }
    if ((r === 0) !== (a > 0)) ring.reverse();
    out.push(ring);
  }
  return { outer: out[0], holes: out.slice(1) };
}

/** A GeoJSON geometry -> list of polygons ({ outer, holes }). Accepts Polygon and MultiPolygon. */
export function polygonsOf(frame, geometry) {
  if (!geometry) return [];
  const list = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.type === 'MultiPolygon' ? geometry.coordinates : null;
  if (!list) throw new Error(`expected Polygon or MultiPolygon, got ${geometry.type}`);
  return list.map((p) => projectPolygon(frame, p)).filter(Boolean);
}

/** A GeoJSON geometry -> list of polylines. Accepts LineString and MultiLineString. Lines under 2 points are dropped. */
export function linesOf(frame, geometry) {
  if (!geometry) return [];
  const list = geometry.type === 'LineString' ? [geometry.coordinates] : geometry.type === 'MultiLineString' ? geometry.coordinates : null;
  if (!list) throw new Error(`expected LineString or MultiLineString, got ${geometry.type}`);
  return list.map((l) => cleanPath(projectPoints(frame, l), false)).filter((l) => l.length >= 2);
}

/** Area-weighted centroid of a ring (falls back to the vertex mean for a near-zero area). */
export function ringCentroid(ring) {
  let a = 0, cx = 0, cz = 0;
  const [ox, oz] = ring[0];           // relative to the first vertex for precision
  for (let k = 0, n = ring.length; k < n; k++) {
    const x0 = ring[k][0] - ox, z0 = ring[k][1] - oz, x1 = ring[(k + 1) % n][0] - ox, z1 = ring[(k + 1) % n][1] - oz;
    const c = x0 * z1 - x1 * z0;
    a += c; cx += (x0 + x1) * c; cz += (z0 + z1) * c;
  }
  if (Math.abs(a) < 1e-9) return [ring.reduce((s, p) => s + p[0], 0) / ring.length, ring.reduce((s, p) => s + p[1], 0) / ring.length];
  return [ox + cx / (3 * a), oz + cz / (3 * a)];
}

export const lineLength = (l) => l.reduce((s, p, k) => (k ? s + Math.hypot(p[0] - l[k - 1][0], p[1] - l[k - 1][1]) : 0), 0);

/** The point halfway along a set of polylines (by total length). */
export function linesMidpoint(lines) {
  const total = lines.reduce((s, l) => s + lineLength(l), 0);
  let left = total / 2;
  for (const l of lines) {
    for (let k = 1; k < l.length; k++) {
      const [x0, z0] = l[k - 1], [x1, z1] = l[k], d = Math.hypot(x1 - x0, z1 - z0);
      if (d >= left && d > 0) return [x0 + ((x1 - x0) * left) / d, z0 + ((z1 - z0) * left) / d];
      left -= d;
    }
  }
  return lines[0][0];
}

export function bboxOf(pointLists) {
  let minX = Infinity, minZ = Infinity, maxX = -Infinity, maxZ = -Infinity;
  for (const pts of pointLists) for (const [x, z] of pts) {
    if (x < minX) minX = x; if (x > maxX) maxX = x; if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }
  return [round(minX), round(minZ), round(maxX), round(maxZ)];
}

/** Least-squares line through points (principal axis): { point, dir } with |dir| = 1. */
export function fitLine(points) {
  if (points.length < 2) throw new Error('fitLine needs at least 2 points');
  const n = points.length, mx = points.reduce((s, p) => s + p[0], 0) / n, mz = points.reduce((s, p) => s + p[1], 0) / n;
  let sxx = 0, sxz = 0, szz = 0;
  for (const [x, z] of points) { const dx = x - mx, dz = z - mz; sxx += dx * dx; sxz += dx * dz; szz += dz * dz; }
  const angle = 0.5 * Math.atan2(2 * sxz, sxx - szz);
  return { point: [mx, mz], dir: [Math.cos(angle), Math.sin(angle)] };
}

/** Intersection of two infinite lines; null when they are parallel (within 1e-9). */
export function intersectLines(a, b) {
  const den = a.dir[0] * b.dir[1] - a.dir[1] * b.dir[0];
  if (Math.abs(den) < 1e-9) return null;
  const dx = b.point[0] - a.point[0], dz = b.point[1] - a.point[1];
  const t = (dx * b.dir[1] - dz * b.dir[0]) / den;
  return [a.point[0] + t * a.dir[0], a.point[1] + t * a.dir[1]];
}

/** Perpendicular distance from a point to an infinite line. */
export const distanceToLine = (p, line) => Math.abs((p[0] - line.point[0]) * line.dir[1] - (p[1] - line.point[1]) * line.dir[0]);

/** Even-odd point-in-ring test. */
export function pointInRing([x, z], ring) {
  let inside = false;
  for (let k = 0, m = ring.length - 1; k < ring.length; m = k++) {
    const [xk, zk] = ring[k], [xm, zm] = ring[m];
    if ((zk > z) !== (zm > z) && x < ((xm - xk) * (z - zk)) / (zm - zk) + xk) inside = !inside;
  }
  return inside;
}

/**
 * A point that lies on a feature, used to give every feature exactly one owning tile. Polygons: the centroid of
 * the largest outer ring when it falls inside that ring, else that ring's first vertex. Lines: the midpoint by
 * length. Because the point is on the feature, the owning tile's spatial query always returns the feature.
 */
export function anchorOf({ polygons, lines, point }) {
  if (point) return point;
  if (polygons?.length) {
    const ring = polygons.reduce((a, p) => (signedArea(p.outer) > signedArea(a.outer) ? p : a)).outer;
    const c = ringCentroid(ring);
    return pointInRing(c, ring) ? c : ring[0];
  }
  if (lines?.length) return linesMidpoint(lines);
  throw new Error('anchorOf: feature has no geometry');
}

// ---- clipping to a tile (axis-aligned rectangle { minX, maxX, minZ, maxZ }) -----------------------------------

/** Polygons ({ outer, holes }) intersected with a rectangle, with the winding convention restored. */
export function clipPolygonsToRect(polygons, { minX, maxX, minZ, maxZ }) {
  const close = (r) => [...r, r[0]];
  const subject = polygons.map((p) => [p.outer, ...p.holes].map(close));
  const rect = [[[minX, minZ], [maxX, minZ], [maxX, maxZ], [minX, maxZ], [minX, minZ]]];
  const out = [];
  for (const poly of polyclipIntersection(subject, rect)) {
    const [outer, ...holes] = poly.map((r) => cleanPath(r.map(([x, z]) => [round(x), round(z)]), true));
    if (outer.length < 3 || Math.abs(signedArea(outer)) < 0.01) continue;     // a sliver: its holes cannot stand alone
    if (signedArea(outer) < 0) outer.reverse();
    const kept = holes.filter((h) => h.length >= 3 && Math.abs(signedArea(h)) >= 0.01);
    for (const h of kept) if (signedArea(h) > 0) h.reverse();
    out.push({ outer, holes: kept });
  }
  return out;
}

/** Polylines cut to a rectangle (Liang-Barsky per segment); pieces that leave and re-enter become separate lines. */
export function clipLinesToRect(lines, { minX, maxX, minZ, maxZ }) {
  const out = [];
  for (const line of lines) {
    let cur = null;
    for (let k = 1; k < line.length; k++) {
      const seg = clipSegment(line[k - 1], line[k], minX, maxX, minZ, maxZ);
      if (!seg) { if (cur) { out.push(cur); cur = null; } continue; }
      const [a, b] = seg.map(([x, z]) => [round(x), round(z)]);
      if (cur && cur.at(-1)[0] === a[0] && cur.at(-1)[1] === a[1]) cur.push(b);
      else { if (cur) out.push(cur); cur = [a, b]; }
    }
    if (cur) out.push(cur);
  }
  return out.map((l) => cleanPath(l, false)).filter((l) => l.length >= 2);
}

function clipSegment([x0, z0], [x1, z1], minX, maxX, minZ, maxZ) {
  const dx = x1 - x0, dz = z1 - z0;
  let t0 = 0, t1 = 1;
  for (const [p, q] of [[-dx, x0 - minX], [dx, maxX - x0], [-dz, z0 - minZ], [dz, maxZ - z0]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const t = q / p;
    if (p < 0) { if (t > t1) return null; if (t > t0) t0 = t; } else { if (t < t0) return null; if (t < t1) t1 = t; }
  }
  return [[x0 + t0 * dx, z0 + t0 * dz], [x0 + t1 * dx, z0 + t1 * dz]];
}
