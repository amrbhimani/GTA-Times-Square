// Stage 3, generate: the elevated roadways of a region (src/data/roadways/<region>.json), which the game
// reads with src/core/roadways.js. It reads only the built tiles.
//
// A region lists the structures to build as `elevatedRoadways` in regions.json: sets of CSCL ramps chosen by street
// name. Which structures to build is a design choice; everything about them is the survey's:
//
//   centre line  the CSCL ramp's line (`streets`, type `ramp`), its pieces joined end to end
//   width        the CSCL street width. A ramp the CSCL gives no width takes the width of the ramp of the same name
//                that continues it at an end (`widthFrom` names it)
//   deck height  the planimetric elevation points on the deck: `bridge` points, and `spot` points that stand at least
//                ROADWAYS.minClearanceM above the street-grade terrain (a spot under a ramp is the street's, a spot
//                that high is the deck's). A point belongs to the nearest ramp whose width covers it.
//
// Heights are sparse (a point every 30 to 60 m), so a ramp's profile is the straight line between its points, in
// order along it. Where ramps meet they share one height: that of the nearest deck point along any of them. Past its
// last point a ramp runs level. A ramp with no height anywhere stops the stage.
import { createHash } from 'node:crypto';
import { ROADWAYS_SCHEMA, parseRoadways } from '../../../src/core/roadways.js';
import { sampleTerrain } from './terrain.mjs';
import { tileKey } from './frame.mjs';
import { round } from './geo.mjs';

export const ROADWAYS = Object.freeze({
  // a `spot` this far above the street grade, inside a ramp's width, is on the deck and not on the street under it.
  // Half the lowest clearance a deck over a street can have (about 4.3 m), and over twice the terrain's own error.
  minClearanceM: 3,
  // a sanity gate, not a design value: no bus ramp is steeper, so a steeper profile means a point was given to the
  // wrong deck (two decks one above the other)
  maxGradePct: 12,
});
const METHOD = 'spot-profile/1';
const sha256 = (b) => createHash('sha256').update(b).digest('hex');
const nodeKey = (p) => `${p[0]},${p[1]}`;

/** The pieces of a CSCL line joined into one polyline. Throws when they do not connect in order. */
function joinPieces(st) {
  const out = [];
  for (const piece of st.lines) {
    if (out.length && nodeKey(out.at(-1)) !== nodeKey(piece[0])) throw new Error(`generate: the pieces of ramp ${st.id} (${st.name}) do not join end to end at (${piece[0]}); rebuild the streets layer`);
    for (const p of out.length ? piece.slice(1) : piece) if (!out.length || nodeKey(out.at(-1)) !== nodeKey(p)) out.push(p);
  }
  if (out.length < 2) throw new Error(`generate: ramp ${st.id} (${st.name}) has no line`);
  return out;
}

/** Where (x, z) projects onto a polyline: { d: distance to it, s: distance along it }. */
function project(line, cum, x, z) {
  let best = { d: Infinity, s: 0 };
  for (let k = 1; k < line.length; k++) {
    const [ax, az] = line[k - 1], dx = line[k][0] - ax, dz = line[k][1] - az, len = cum[k] - cum[k - 1];
    const t = Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / (len * len)));
    const d = Math.hypot(x - ax - t * dx, z - az - t * dz);
    if (d < best.d) best = { d, s: cum[k - 1] + t * len };
  }
  return best;
}

/**
 * The elevated-roadways asset of a region, as a document. `region` is { id, bounds, elevatedRoadways }, `tiles` every
 * built tile overlapping the bounds. Throws when a set matches nothing, a ramp inside the region has no width or no
 * deck height, or a profile is steeper than ROADWAYS.maxGradePct.
 */
export function roadwaysAsset({ region, tiles, frameDef, frameHash, p = ROADWAYS }) {
  const T = frameDef.tileSize, byKey = new Map(tiles.map((t) => [t.tile.key, t]));
  const ordered = [...tiles].sort((a, b) => (a.tile.key < b.tile.key ? -1 : 1));
  // whole features are written to every tile they touch: one copy each
  const streets = new Map(), elevation = new Map();
  for (const t of ordered) {
    for (const s of t.streets) if (!streets.has(s.id)) streets.set(s.id, s);
    for (const e of t.elevation) if (!elevation.has(e.id)) elevation.set(e.id, e);
  }
  const gradeAt = (x, z) => {
    const t = byKey.get(tileKey(Math.floor(x / T), Math.floor(z / T)));
    return t?.terrain ? sampleTerrain(t.terrain, x, z) : null;
  };
  const b = region.bounds, inside = (q) => q[0] >= b.minX && q[0] <= b.maxX && q[1] >= b.minZ && q[1] <= b.maxZ;

  const sets = [];
  for (const def of region.elevatedRoadways ?? []) {
    const pattern = new RegExp(def.streetName);
    const ramps = [...streets.values()].filter((s) => s.type === 'ramp' && pattern.test(s.name)).sort((x, y) => x.id - y.id).map((st) => {
      const line = joinPieces(st), cum = [0];
      for (let k = 1; k < line.length; k++) cum.push(cum[k - 1] + Math.hypot(line[k][0] - line[k - 1][0], line[k][1] - line[k - 1][1]));
      return { st, line, cum, length: cum.at(-1), widthM: st.widthM, widthFrom: null, controls: [], inRegion: line.some(inside) || crosses(line, b) };
    });
    if (!ramps.some((r) => r.inRegion)) throw new Error(`generate: the elevated roadway set "${def.id}" of region ${region.id} matches no ramp inside the region (streetName ${def.streetName}); check regions.json, or fetch and build the streets layer`);

    // the ramps at each end point
    const nodes = new Map();
    for (const r of ramps) for (const end of [0, 1]) {
      const key = nodeKey(end ? r.line.at(-1) : r.line[0]);
      if (!nodes.has(key)) nodes.set(key, { key, y: null, ends: [] });
      nodes.get(key).ends.push({ r, end });
    }
    const nodeOf = (r, end) => nodes.get(nodeKey(end ? r.line.at(-1) : r.line[0]));

    // widths the CSCL leaves out: the carriageway continues from the ramp of the same name at an end
    for (let changed = true; changed;) {
      changed = false;
      for (const r of ramps) {
        if (r.widthM !== null) continue;
        const from = [0, 1].flatMap((end) => nodeOf(r, end).ends.map((e) => e.r)).filter((o) => o !== r && o.widthM !== null && o.st.name === r.st.name).sort((x, y) => x.st.id - y.st.id)[0];
        if (from) { r.widthM = from.widthM; r.widthFrom = from.widthFrom ?? from.st.id; changed = true; }
      }
    }
    for (const r of ramps) if (r.inRegion && r.widthM === null) throw new Error(`generate: ramp ${r.st.id} (${r.st.name}) has no width in the CSCL and no ramp of the same name continues it; record a decision for it before it can be built`);

    // deck points: each to the nearest ramp whose width covers it
    let deckPoints = 0;
    for (const e of [...elevation.values()].sort((x, y) => (x.id < y.id ? -1 : 1))) {
      if (e.kind !== 'bridge' && e.kind !== 'spot') continue;
      const [x, z] = e.position;
      let best = null;
      for (const r of ramps) {
        if (r.widthM === null) continue;
        const [x0, z0, x1, z1] = r.st.bbox, half = r.widthM / 2;
        if (x < x0 - half || x > x1 + half || z < z0 - half || z > z1 + half) continue;
        const at = project(r.line, r.cum, x, z);
        if (at.d <= half && (!best || at.d < best.at.d)) best = { r, at };       // ties: the lower id, which comes first
      }
      if (!best) continue;
      if (e.kind === 'spot') { const g = gradeAt(x, z); if (g === null || e.y - g < p.minClearanceM) continue; }
      best.r.controls.push({ s: best.at.s, y: e.y, point: e.id, kind: e.kind });
      deckPoints++;
    }
    for (const r of ramps) r.controls.sort((x, y) => x.s - y.s || (x.point < y.point ? -1 : 1));

    // one height where ramps meet: the nearest known height along any ramp at the node. Rounds, so that a height
    // carried through a ramp with no point of its own never depends on the order the ramps are visited in.
    for (let round_ = 0; ; round_++) {
      const found = [];
      for (const node of nodes.values()) {
        if (node.y !== null) continue;
        let best = null;
        for (const { r, end } of node.ends) {
          const c = end ? r.controls.at(-1) : r.controls[0];
          if (!c) continue;
          const d = end ? r.length - c.s : c.s;
          if (!best || d < best.d || (d === best.d && r.st.id < best.id)) best = { d, y: c.y, id: r.st.id };
        }
        if (best) found.push([node, best.y]);
      }
      if (!found.length) break;
      for (const [node, y] of found) {
        node.y = y;
        for (const { r, end } of node.ends) {
          const s = end ? r.length : 0, at = r.controls.findIndex((c) => c.s === s);
          const c = { s, y, point: null, kind: 'node' };
          if (at >= 0) r.controls[at] = c; else if (end) r.controls.push(c); else r.controls.unshift(c);
        }
      }
    }

    const out = [];
    for (const r of ramps) {
      if (!r.inRegion) continue;
      const who = `ramp ${r.st.id} (${r.st.name})`;
      if (!r.controls.length) throw new Error(`generate: ${who} has no deck height: no bridge or deck spot of the elevation layer lies on it or on a ramp it joins; fetch and build the elevation layer for its tiles`);
      for (let k = 1; k < r.controls.length; k++) {
        const a = r.controls[k - 1], c = r.controls[k], run = c.s - a.s, grade = run > 0 ? (100 * Math.abs(c.y - a.y)) / run : Infinity;
        if (c.y !== a.y && grade > p.maxGradePct) throw new Error(`generate: ${who} would climb ${grade.toFixed(1)} % between ${a.s.toFixed(1)} m (y ${a.y}, ${a.point ?? 'node'}) and ${c.s.toFixed(1)} m (y ${c.y}, ${c.point ?? 'node'}): over ${p.maxGradePct} %, so a point belongs to another deck`);
      }
      const yAt = (s) => {
        const c = r.controls;
        if (s <= c[0].s) return c[0].y;
        for (let k = 1; k < c.length; k++) if (s <= c[k].s) return c[k - 1].y + ((c[k].y - c[k - 1].y) * (s - c[k - 1].s)) / (c[k].s - c[k - 1].s);
        return c.at(-1).y;
      };
      // the line with a point wherever the slope changes, so straight lines between its points are the profile
      const stations = [...new Set([...r.cum, ...r.controls.map((c) => c.s)])].sort((x, y) => x - y);
      const path = stations.map((s) => {
        let k = 1; while (k < r.cum.length - 1 && r.cum[k] < s) k++;
        const t = (s - r.cum[k - 1]) / (r.cum[k] - r.cum[k - 1]), a = r.line[k - 1], c = r.line[k];
        return { x: a[0] + t * (c[0] - a[0]), z: a[1] + t * (c[1] - a[1]), y: yAt(s), s };
      });
      const parts = clipPath(path, b);
      parts.forEach((part, k) => {
        const endKind = (station, end) => (Math.abs(station - (end ? r.length : 0)) > 1e-9 ? 'clipped' : nodeOf(r, end).ends.length > 1 ? 'joint' : 'open');
        const points = [];
        for (const q of part) {
          const pt = [round(q.x), round(q.y), round(q.z)];
          if (!points.length || points.at(-1)[0] !== pt[0] || points.at(-1)[2] !== pt[2]) points.push(pt);
        }
        if (points.length < 2) return;
        out.push({
          id: r.st.id, part: k, name: r.st.name,
          widthM: r.widthM, widthFrom: r.widthFrom,
          travelLanes: r.st.travelLanes, flow: r.st.flow, level: r.st.level,
          ends: [endKind(part[0].s, 0), endKind(part.at(-1).s, 1)],
          points,
          heights: r.controls.filter((c) => c.point && c.s >= part[0].s && c.s <= part.at(-1).s).map((c) => ({ point: c.point, kind: c.kind, alongM: round(c.s - part[0].s), y: c.y })),
        });
      });
    }
    if (!out.length) throw new Error(`generate: the elevated roadway set "${def.id}" has nothing inside region ${region.id}`);
    let minClear = Infinity, lengthM = 0, minY = Infinity, maxY = -Infinity;
    for (const r of out) r.points.forEach((q, k) => {
      const g = gradeAt(q[0], q[2]);
      if (g !== null) minClear = Math.min(minClear, q[1] - g);
      minY = Math.min(minY, q[1]); maxY = Math.max(maxY, q[1]);
      if (k) lengthM += Math.hypot(q[0] - r.points[k - 1][0], q[2] - r.points[k - 1][2]);
    });
    sets.push({
      id: def.id, name: def.name, streetName: def.streetName, ramps: out,
      stats: { ramps: out.length, lengthM: round(lengthM), minYM: minY, maxYM: maxY, minClearanceM: round(minClear), deckPoints },
    });
  }

  const inputs = ordered.flatMap((t) => ['elevation', 'streets'].map((id) => `${id}/${t.tile.key}:${t.sources[id].sha256}`)).sort();
  const sources = {};
  for (const id of ['elevation', 'streets']) { const { sha256: hash, ...metadata } = ordered[0].sources[id]; sources[id] = metadata; }
  return parseRoadways({
    schemaVersion: ROADWAYS_SCHEMA,
    kind: 'elevated-roadways',
    region: region.id,
    method: METHOD, params: { ...p },
    frameHash, navd88AtY0M: frameDef.elevation.navd88AtY0M,
    sources,
    inputsSha256: sha256(inputs.join('\n')),
    sets,
  });
}

function clipT(a, c, { minX, maxX, minZ, maxZ }) {
  let t0 = 0, t1 = 1;
  const dx = c.x - a.x, dz = c.z - a.z;
  for (const [pp, q] of [[-dx, a.x - minX], [dx, maxX - a.x], [-dz, a.z - minZ], [dz, maxZ - a.z]]) {
    if (pp === 0) { if (q < 0) return null; continue; }
    const t = q / pp;
    if (pp < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    if (t0 > t1) return null;
  }
  return [t0, t1];
}
const crosses = (line, rect) => line.some((q, k) => k && clipT({ x: line[k - 1][0], z: line[k - 1][1] }, { x: q[0], z: q[1] }, rect));

/** A path of { x, y, z, s } cut to a rectangle in plan; a path that leaves and comes back gives several parts. */
function clipPath(path, rect) {
  const parts = [], lerp = (a, c, t) => ({ x: a.x + t * (c.x - a.x), y: a.y + t * (c.y - a.y), z: a.z + t * (c.z - a.z), s: a.s + t * (c.s - a.s) });
  let cur = null;
  for (let k = 1; k < path.length; k++) {
    const a = path[k - 1], c = path[k], t = clipT(a, c, rect);
    if (!t || t[0] === t[1]) { if (cur) { parts.push(cur); cur = null; } continue; }
    const from = t[0] === 0 ? a : lerp(a, c, t[0]), to = t[1] === 1 ? c : lerp(a, c, t[1]);
    if (!cur) cur = [from];
    cur.push(to);
    if (t[1] < 1) { parts.push(cur); cur = null; }
  }
  if (cur) parts.push(cur);
  return parts;
}
