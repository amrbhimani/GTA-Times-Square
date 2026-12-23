// What stands between the city and its sky: every building as a vertical prism and every elevated
// roadway deck as a slab, in game metres. Built from the same level data the game draws, so the
// light bake (tools/lightbake) and the run-time check of its asset (src/render/bounce.js) agree.
// No three.js here: this runs in Node and in the browser.
import { allRamps } from '../core/roadways.js';

// Design choice: structural depth of a ramp deck. The survey gives its surface height only.
const DECK_DEPTH_M = 1.2;

// Where a surveyed island footprint stands (world/island.js builds the same solid): its roof is its
// surveyed height above the grade at its centre, and at least 2 m above the highest ground it touches.
export function surveyedPrism(p, h, gradeY) {
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity, low = Infinity, high = -Infinity;
  for (let i = 0; i < p.length; i += 2) {
    minX = Math.min(minX, p[i]); maxX = Math.max(maxX, p[i]);
    minZ = Math.min(minZ, p[i + 1]); maxZ = Math.max(maxZ, p[i + 1]);
  }
  const x = (minX + maxX) / 2, z = (minZ + maxZ) / 2, y = gradeY(x, z);
  low = high = y;
  for (let i = 0; i < p.length; i += 2) {
    const ground = gradeY(p[i], p[i + 1]);
    low = Math.min(low, ground); high = Math.max(high, ground);
  }
  return { x, z, y, top: Math.max(y + h, high + 2), foot: low - 3 };
}

// A lot of the authored district as footprint rings: its rectangle (one face slanted for a wedge
// lot), and above it the set-back shaft of a lot that has one.
function lotPrisms(lot) {
  const { minX, maxX, minZ, maxZ, diag, tower } = lot;
  const ring = !diag ? [minX, minZ, maxX, minZ, maxX, maxZ, minX, maxZ]
    : diag.f === 'W' ? [diag.xN, minZ, maxX, minZ, maxX, maxZ, diag.xS, maxZ]
      : [minX, minZ, diag.xN, minZ, diag.xS, maxZ, minX, maxZ];
  const grade = lot.grade ?? 0;
  const out = [{ p: ring, top: grade + (lot.towerH ?? lot.height) }];
  if (tower) {
    const n = tower.inset ?? 0;
    const x0 = (diag?.f === 'W' ? Math.max(diag.xN, diag.xS) : minX) + n;
    const x1 = (diag?.f === 'E' ? Math.min(diag.xN, diag.xS) : maxX) - n;
    if (x1 > x0 && maxZ - n > minZ + n) out.push({ p: [x0, minZ + n, x1, minZ + n, x1, maxZ - n, x0, maxZ - n], top: grade + tower.h });
  }
  return out;
}

// level: the expanded city level (data/manhattan.js expand), which carries the island.
export function cityOccluders(level, gradeY) {
  const prisms = [], decks = [];
  for (const [h, p] of level.island.buildings) prisms.push({ p, top: surveyedPrism(p, h, gradeY).top });
  for (const lot of level.lots) prisms.push(...lotPrisms(lot));
  for (const ramp of allRamps(level.roadways ?? {})) {
    const half = ramp.widthM / 2, pts = ramp.points;
    for (let k = 1; k < pts.length; k++) decks.push({ a: pts[k - 1], b: pts[k], half, depth: DECK_DEPTH_M });
  }
  return { prisms, decks };
}

// Every number the light bake reads from the level, as bytes: centimetres, in input order.
export function occluderBytes({ prisms, decks }) {
  let n = 2;
  for (const s of prisms) n += 2 + s.p.length;
  n += decks.length * 7;
  const out = new Int32Array(n);
  let i = 0;
  const cm = (v) => { out[i++] = Math.round(v * 100); };
  out[i++] = prisms.length; out[i++] = decks.length;
  for (const s of prisms) { out[i++] = s.p.length; cm(s.top); for (const v of s.p) cm(v); }
  for (const d of decks) { for (const v of d.a) cm(v); for (const v of d.b) cm(v); cm(d.half); }
  return new Uint8Array(out.buffer);
}
