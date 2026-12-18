// Elevated roadways: the bus terminal's ramps over Ninth Avenue, and any other deck the level's roadways asset holds.
//
// Where the decks run, how wide the roadway is and how high it stands are the city's survey (level.roadways, written
// by tools/citydata; src/core/roadways.js). The survey says nothing about what carries a deck, so everything in SHAPE
// is a design choice, sized like the plate-girder ramps they stand for.
import * as THREE from 'three';
import { Batch, worldFrame, buildMeshes } from '../buildings/batch.js';
import { parseRoadways, allRamps, deckEdges, distanceToLine } from '../../core/roadways.js';

export const SHAPE = {
  deckDepth: 1.5,      // road surface to the underside of the girders
  parapetH: 1.07,      // a 42 inch bridge barrier
  parapetT: 0.35,      // its thickness; the deck is the surveyed roadway plus one each side
  pierSpacing: 21,     // target span between piers along a ramp
  pier: 1.3,           // a pier's square section
  capDepth: 1.1,       // the cross beam on top of a pier
  capLength: 1.6,      // its size along the ramp
  footing: 0.4,        // how far a pier goes into the ground, so a slope never shows its foot
  dockReach: 10,       // an open end this close to a building along its line is carried on, level, into the wall
  boxLength: 6,        // longest piece of deck one axis-aligned collision box covers
};
const skins = { concrete: 0x8b8a84, girder: 0x3f4a46, asphalt: 0x2f3034, soffit: 0x5d5c58 };

const lerp3 = (a, b, t) => [a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1]), a[2] + t * (b[2] - a[2])];

// Where the ray from (x, z) along (dx, dz) first meets a building's footprint within `reach`, or null.
function wallAhead(lots, x, z, dx, dz, reach) {
  let best = null;
  for (const l of lots) {
    let t0 = 0, t1 = reach, hit = true;
    for (const [p, q] of [[-dx, x - l.minX], [dx, l.maxX - x], [-dz, z - l.minZ], [dz, l.maxZ - z]]) {
      if (p === 0) { if (q < 0) hit = false; continue; }
      const t = q / p;
      if (p < 0) t0 = Math.max(t0, t); else t1 = Math.min(t1, t);
    }
    if (hit && t0 <= t1 && (best === null || t0 < best)) best = t0;
  }
  return best;
}

// A ramp's centre line as built: an open end near a building is carried into its wall (the survey's centre lines
// stop at the avenue's centre line, the real decks go on into the terminal).
function builtLine(ramp, lots) {
  const pts = ramp.points.map((p) => [...p]), docked = [false, false];
  for (const end of [0, 1]) {
    if (ramp.ends[end] !== 'open') continue;
    const a = end ? pts.at(-1) : pts[0], b = end ? pts.at(-2) : pts[1];
    const l = Math.hypot(a[0] - b[0], a[2] - b[2]), dx = (a[0] - b[0]) / l, dz = (a[2] - b[2]) / l;
    const t = wallAhead(lots, a[0], a[2], dx, dz, SHAPE.dockReach);
    if (t === null) continue;
    // a little past the wall face, so the deck's end is inside the building
    const q = [a[0] + dx * (t + 0.5), a[1], a[2] + dz * (t + 0.5)];
    if (end) pts.push(q); else pts.unshift(q);
    docked[end] = true;
  }
  return { pts, docked };
}

function deck(W, ramp, line) {
  const { pts, docked } = line, half = ramp.widthM / 2, { deckDepth: D, parapetH: H, parapetT: T } = SHAPE;
  const inner = deckEdges(pts, half), outer = deckEdges(pts, half + T);
  const at = (p, dy) => [p[0], p[1] + dy, p[2]];
  for (let k = 0; k + 1 < pts.length; k++) {
    const LI = [inner.left[k], inner.left[k + 1]], RI = [inner.right[k], inner.right[k + 1]];
    const LO = [outer.left[k], outer.left[k + 1]], RO = [outer.right[k], outer.right[k + 1]];
    W.quadN('asphalt', LI[0], RI[0], RI[1], LI[1]);
    W.quadN('soffit', at(LO[0], -D), at(LO[1], -D), at(RO[1], -D), at(RO[0], -D));
    // each side: the girder's face below the road, the parapet's outer face above it, its top and its inner face
    W.quadN('girder', at(LO[1], -D), at(LO[0], -D), LO[0], LO[1]);
    W.quadN('concrete', LO[1], LO[0], at(LO[0], H), at(LO[1], H));
    W.quadN('concrete', at(LO[0], H), at(LI[0], H), at(LI[1], H), at(LO[1], H));
    W.quadN('concrete', LI[0], LI[1], at(LI[1], H), at(LI[0], H));
    W.quadN('girder', at(RO[0], -D), at(RO[1], -D), RO[1], RO[0]);
    W.quadN('concrete', RO[0], RO[1], at(RO[1], H), at(RO[0], H));
    W.quadN('concrete', at(RI[0], H), at(RO[0], H), at(RO[1], H), at(RI[1], H));
    W.quadN('concrete', RI[1], RI[0], at(RI[0], H), at(RI[1], H));
  }
  // an end nothing continues and no building takes: closed with a wall across it
  for (const end of [0, 1]) {
    if (ramp.ends[end] !== 'open' || docked[end]) continue;
    const k = end ? pts.length - 1 : 0, l = outer.left[k], r = outer.right[k];
    if (end) W.quadN('concrete', at(l, -D), at(r, -D), at(r, H), at(l, H));
    else W.quadN('concrete', at(r, -D), at(l, -D), at(l, H), at(r, H));
  }
}

// A box standing on the ground plane, turned to the unit direction (ux, uz): `along` and `across` are half sizes.
function turnedBox(W, key, cx, cz, ux, uz, along, across, y0, y1) {
  const c = (a, b, y) => [cx + ux * a - uz * b, y, cz + uz * a + ux * b];
  const A = [c(-along, -across, y0), c(along, -across, y0), c(along, across, y0), c(-along, across, y0)];
  const B = [c(-along, -across, y1), c(along, -across, y1), c(along, across, y1), c(-along, across, y1)];
  for (let k = 0; k < 4; k++) { const n = (k + 1) % 4; W.quadN(key, A[k], A[n], B[n], B[k]); }
  W.quadN(key, B[0], B[1], B[2], B[3]);
  W.quadN(key, A[3], A[2], A[1], A[0]);
  return [...A];
}

// The piers of one ramp: evenly along it, each under the centre line, except where one would stand in a roadway,
// in a building, outside the map or through a lower deck.
function piers(G, W, ramp, line, others) {
  const { pts } = line, { pier, capDepth, capLength, deckDepth, footing, parapetT, pierSpacing } = SHAPE, b = G.level.bounds;
  const cum = [0];
  for (let k = 1; k < pts.length; k++) cum.push(cum[k - 1] + Math.hypot(pts[k][0] - pts[k - 1][0], pts[k][2] - pts[k - 1][2]));
  const total = cum.at(-1), n = Math.max(1, Math.round(total / pierSpacing)), h = pier / 2;
  for (let i = 0; i < n; i++) {
    const s = ((i + 0.5) * total) / n;
    let k = 1; while (k < cum.length - 1 && cum[k] < s) k++;
    const p = lerp3(pts[k - 1], pts[k], (s - cum[k - 1]) / (cum[k] - cum[k - 1]));
    const l = cum[k] - cum[k - 1], ux = (pts[k][0] - pts[k - 1][0]) / l, uz = (pts[k][2] - pts[k - 1][2]) / l;
    const [x, y, z] = p, reach = h * Math.SQRT2;
    const corners = [[x, z], [x - reach, z - reach], [x + reach, z - reach], [x + reach, z + reach], [x - reach, z + reach]];
    if (corners.some(([cx, cz]) => cx < b.minX || cx > b.maxX || cz < b.minZ || cz > b.maxZ || G.surfaceAt(cx, cz) !== 'sidewalk')) continue;
    if (others.some((o) => o.ramp !== ramp && distanceToLine(o.pts, x, z) < o.ramp.widthM / 2 + parapetT + reach && lowestY(o.pts) < y - deckDepth)) continue;
    const ground = Math.min(...corners.map(([cx, cz]) => G.groundY(cx, cz))) - footing, under = y - deckDepth;
    turnedBox(W, 'concrete', x, z, ux, uz, capLength / 2, ramp.widthM / 2 + parapetT, under - capDepth, under);
    turnedBox(W, 'concrete', x, z, ux, uz, h, h, ground, under - capDepth);
    G.collision.addBox({ minX: x - reach, maxX: x + reach, minZ: z - reach, maxZ: z + reach, y0: ground, y1: under, tag: 'barrier', ref: ramp, turned: { x, z, ux, uz, along: h, across: h } });
  }
}
const lowestY = (pts) => Math.min(...pts.map((p) => p[1]));

// The deck as axis-aligned boxes, each over a short piece, from the girders' underside to the parapets' top.
function deckCollision(G, ramp, line) {
  const { pts } = line, { deckDepth, parapetH, parapetT, boxLength } = SHAPE, outer = deckEdges(pts, ramp.widthM / 2 + parapetT);
  for (let k = 0; k + 1 < pts.length; k++) {
    const pieces = Math.max(1, Math.ceil(Math.hypot(pts[k + 1][0] - pts[k][0], pts[k + 1][2] - pts[k][2]) / boxLength));
    for (let i = 0; i < pieces; i++) {
      const c = [i / pieces, (i + 1) / pieces].flatMap((t) => [lerp3(outer.left[k], outer.left[k + 1], t), lerp3(outer.right[k], outer.right[k + 1], t)]);
      G.collision.addBox({
        minX: Math.min(...c.map((p) => p[0])), maxX: Math.max(...c.map((p) => p[0])),
        minZ: Math.min(...c.map((p) => p[2])), maxZ: Math.max(...c.map((p) => p[2])),
        y0: Math.min(...c.map((p) => p[1])) - deckDepth, y1: Math.max(...c.map((p) => p[1])) + parapetH,
        tag: 'barrier', ref: ramp, coarse: 'deck',
      });
    }
  }
}

export function addElevatedRoadways(G, parent) {
  if (!G.level.roadways) return;
  const roadways = parseRoadways(G.level.roadways);
  const mats = new Map(Object.entries(skins).map(([name, color]) => {
    const m = new THREE.MeshStandardMaterial({ color, roughness: name === 'girder' ? 0.6 : 0.9, metalness: name === 'girder' ? 0.35 : 0 });
    m.name = 'ramp_' + name;
    return [name, m];
  }));
  G.decks = [];
  for (const set of roadways.sets) {
    const batch = new Batch(), W = worldFrame(batch), group = new THREE.Group();
    group.name = set.id;
    const built = set.ramps.map((ramp) => ({ ramp, ...builtLine(ramp, G.level.lots) }));
    const everyDeck = allRamps(roadways).map((ramp) => built.find((o) => o.ramp === ramp) ?? { ramp, pts: ramp.points });
    for (const line of built) {
      deck(W, line.ramp, line);
      piers(G, W, line.ramp, line, everyDeck);
      deckCollision(G, line.ramp, line);
      G.decks.push({ pts: line.pts, widthM: line.ramp.widthM, deckDepth: SHAPE.deckDepth, parapetH: SHAPE.parapetH, parapetT: SHAPE.parapetT });
    }
    buildMeshes(batch, (key) => ({ material: mats.get(key), cast: true, receive: true }), group, set.id);
    parent.add(group);
  }
}
