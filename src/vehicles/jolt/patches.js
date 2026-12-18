// The static world near the live cars. The city is far too big to hand to Jolt whole, so it is cut into square tiles:
// a tile holds a coarse ground sheet and a body for every wall, pole, pier and deck piece that reaches it. Tiles are
// built around the cars that need them (ahead of them in the direction they travel) and dropped when none is near.
//
// The sources are the game's own: G.collision's solids, the ground query the wheels stand on, and G.decks, the built
// lines of the elevated roadways (world/landmarks/ramps.js). Where a solid is only an approximation (the staircase of
// boxes along a diagonal facade, the coarse boxes over a deck) the precise shape is used instead.
import { deckEdges } from '../../core/roadways.js';

const TILE = 32, GROUND_SPACING = 2, GROUND_SAMPLES = TILE / GROUND_SPACING + 1;
// design choices
const SINK = 0.03;              // the ground sheet lies this far under the road: the wheels carry a car, not the sheet
const LOOKAHEAD = 0.75;         // seconds of travel that are loaded in advance
const RELEASE_MARGIN = 16;      // metres beyond a car's radius before a tile is let go
const LOADS_PER_STEP = 1;       // tiles built ahead of need per step (a tile a car is about to touch is built at once)
const SOLID_FRICTION = 0.1, GROUND_FRICTION = 0.8;
const WALL = 2;                 // thickness of the walls that close the ends of the streets
const keyOf = (ix, iz) => (ix + 32768) * 65536 + (iz + 32768);
const overlaps = (s, x0, z0) => s.maxX >= x0 && s.minX <= x0 + TILE && s.maxZ >= z0 && s.minZ <= z0 + TILE;

export function createPatches(world, G, ground, bounds) {
  const tiles = new Map(), solids = new Map();   // solids: what the shape stands for -> { bodies, refs }
  const urgent = new Set(), wanted = new Set(), keep = new Set();
  let revision = -1, peakTiles = 0, peakSolids = 0, loads = 0, decks = null, decksSrc = null, decksLen = -1;

  const fixed = (shape, x, y, z, yaw) => world.addStatic(shape, x, y, z, SOLID_FRICTION, yaw);
  const hullAt = (points, what) => {
    const c = [0, 1, 2].map((i) => points.reduce((a, p) => a + p[i], 0) / points.length);
    return fixed(world.hull(points.map((p) => [p[0] - c[0], p[1] - c[1], p[2] - c[2]]), what), c[0], c[1], c[2]);
  };
  const boxAt = (s) => fixed(world.box(Math.max(0.02, (s.maxX - s.minX) / 2), (s.y1 - s.y0) / 2, Math.max(0.02, (s.maxZ - s.minZ) / 2)), (s.minX + s.maxX) / 2, (s.y0 + s.y1) / 2, (s.minZ + s.maxZ) / 2);

  // a lot with one slanted face, as the prism it is
  function lotPrism(lot, s) {
    const { minX, maxX, minZ, maxZ } = lot, d = lot.diag;
    const plan = d.f === 'W' ? [[d.xN, minZ], [maxX, minZ], [maxX, maxZ], [d.xS, maxZ]] : [[minX, minZ], [d.xN, minZ], [d.xS, maxZ], [minX, maxZ]];
    return hullAt([s.y0, s.y1].flatMap((y) => plan.map(([x, z]) => [x, y, z])), `lot ${lot.id}`);
  }

  // one record per straight piece of a deck: what its slab and two parapets are made of, and where its road surface is
  function deckPieces() {
    const src = G.decks || [];
    if (decks && decksSrc === src && decksLen === src.length) return decks;
    decksSrc = src; decksLen = src.length;
    decks = [];
    for (const deck of src) {
      const { pts, widthM, deckDepth, parapetH, parapetT } = deck, half = widthM / 2;
      const inner = deckEdges(pts, half), outer = deckEdges(pts, half + parapetT);
      for (let k = 0; k + 1 < pts.length; k++) {
        const two = (edge) => [edge[k], edge[k + 1]], lift = (list, dy) => list.map((p) => [p[0], p[1] + dy, p[2]]);
        const slab = [...two(outer.left), ...two(outer.right)];
        const sides = [['left', two(outer.left), two(inner.left)], ['right', two(outer.right), two(inner.right)]];
        const all = [...slab, pts[k], pts[k + 1]];
        decks.push({
          minX: Math.min(...all.map((p) => p[0])), maxX: Math.max(...all.map((p) => p[0])),
          minZ: Math.min(...all.map((p) => p[2])), maxZ: Math.max(...all.map((p) => p[2])),
          a: pts[k], b: pts[k + 1], half,
          make: () => [
            hullAt([...slab, ...lift(slab, -deckDepth)], 'a deck slab'),
            ...sides.map(([side, out, into]) => hullAt([...out, ...into, ...lift(out, parapetH), ...lift(into, parapetH)], `a ${side} parapet`)),
          ],
        });
      }
    }
    return decks;
  }

  // what a tile holds: a Map from each thing to the function that builds its bodies
  function contents(x0, z0) {
    const out = new Map();
    for (const s of G.collision.near(x0 + TILE / 2, z0 + TILE / 2, TILE / 2)) {
      if (s.tag === 'vehicle' || s.coarse || s.breakable) continue;
      if (s._box) {
        if (!overlaps(s, x0, z0) || !(s.y1 > s.y0)) continue;
        if (s.tag === 'building' && s.ref?.diag) { if (!out.has(s.ref)) out.set(s.ref, () => [lotPrism(s.ref, s)]); }
        else if (s.turned) { const t = s.turned; out.set(s, () => [fixed(world.box(t.along, (s.y1 - s.y0) / 2, t.across), t.x, (s.y0 + s.y1) / 2, t.z, Math.atan2(-t.uz, t.ux))]); }
        else out.set(s, () => [boxAt(s)]);
      } else {
        if (s.x + s.r < x0 || s.x - s.r > x0 + TILE || s.z + s.r < z0 || s.z - s.r > z0 + TILE || !(s.y1 > s.y0)) continue;
        out.set(s, () => [fixed(world.cylinder((s.y1 - s.y0) / 2, s.r), s.x, (s.y0 + s.y1) / 2, s.z)]);
      }
    }
    for (const d of deckPieces()) if (overlaps(d, x0, z0)) out.set(d, d.make);
    return out;
  }

  function hold(key, make) {
    let e = solids.get(key);
    if (!e) solids.set(key, e = { bodies: make(), refs: 0 });
    e.refs++;
  }
  function let_go(key) {
    const e = solids.get(key);
    if (--e.refs > 0) return;
    for (const b of e.bodies) world.destroyBody(b);
    solids.delete(key);
  }

  function load(key) {
    const x0 = (Math.floor(key / 65536) - 32768) * TILE, z0 = ((key % 65536) - 32768) * TILE;
    const sheet = world.heightField(x0, z0, GROUND_SPACING, GROUND_SAMPLES, (x, z) => ground(x, z) - SINK);
    const tile = { x0, z0, ground: world.addStatic(sheet, 0, 0, 0, GROUND_FRICTION), keys: new Set() };
    for (const [k, make] of contents(x0, z0)) { hold(k, make); tile.keys.add(k); }
    tiles.set(key, tile); loads++;
    peakTiles = Math.max(peakTiles, tiles.size); peakSolids = Math.max(peakSolids, solids.size);
  }
  function unload(key) {
    const tile = tiles.get(key);
    world.destroyBody(tile.ground);
    for (const k of tile.keys) let_go(k);
    tiles.delete(key);
  }
  // solids were added to or removed from the world since the tiles were built
  function refresh() {
    for (const tile of tiles.values()) {
      const now = contents(tile.x0, tile.z0);
      for (const [k, make] of now) if (!tile.keys.has(k)) { hold(k, make); tile.keys.add(k); }
      for (const k of tile.keys) if (!now.has(k)) { let_go(k); tile.keys.delete(k); }
    }
  }

  const cover = (set, x, z, r) => {
    for (let ix = Math.floor((x - r) / TILE); ix <= Math.floor((x + r) / TILE); ix++) for (let iz = Math.floor((z - r) / TILE); iz <= Math.floor((z + r) / TILE); iz++) set.add(keyOf(ix, iz));
  };

  if (bounds) {
    const { minX, maxX, minZ, maxZ } = bounds, y0 = -50, y1 = 200;
    for (const s of [{ minX: minX - WALL, maxX: minX, minZ, maxZ }, { minX: maxX, maxX: maxX + WALL, minZ, maxZ },
      { minX, maxX, minZ: minZ - WALL, maxZ: minZ }, { minX, maxX, minZ: maxZ, maxZ: maxZ + WALL }]) boxAt({ ...s, y0, y1 });
  }

  return {
    // the highest deck surface under (x, z) that is not above maxY, or -Infinity
    deckHeight(x, z, maxY) {
      let best = -Infinity;
      for (const d of deckPieces()) {
        if (x < d.minX || x > d.maxX || z < d.minZ || z > d.maxZ) continue;
        const dx = d.b[0] - d.a[0], dz = d.b[2] - d.a[2], l2 = dx * dx + dz * dz, slack = 0.5 / Math.sqrt(l2);
        const t = ((x - d.a[0]) * dx + (z - d.a[2]) * dz) / l2;
        if (t < -slack || t > 1 + slack || Math.abs((x - d.a[0]) * dz - (z - d.a[2]) * dx) > d.half * Math.sqrt(l2)) continue;
        const y = d.a[1] + Math.max(0, Math.min(1, t)) * (d.b[1] - d.a[1]);
        if (y <= maxY && y > best) best = y;
      }
      return best;
    },
    // needs: one { x, z, vx, vz, radius, urgent } per car that must have the world around it
    update(needs) {
      if (G.collision.revision !== revision) { refresh(); revision = G.collision.revision; }
      urgent.clear(); wanted.clear(); keep.clear();
      for (const n of needs) {
        const ax = n.x + n.vx * LOOKAHEAD, az = n.z + n.vz * LOOKAHEAD;
        cover(urgent, n.x, n.z, n.urgent);
        cover(wanted, n.x, n.z, n.radius); cover(wanted, ax, az, n.radius);
        cover(keep, n.x, n.z, n.radius + RELEASE_MARGIN);
      }
      for (const k of urgent) if (!tiles.has(k)) load(k);
      let budget = LOADS_PER_STEP;
      for (const k of wanted) { if (!budget) break; if (!tiles.has(k)) { load(k); budget--; } }
      for (const k of tiles.keys()) if (!wanted.has(k) && !keep.has(k)) unload(k);
    },
    stats: () => ({ tiles: tiles.size, peakTiles, solids: solids.size, peakSolids, loads }),
    clear() { for (const k of [...tiles.keys()]) unload(k); },
  };
}
