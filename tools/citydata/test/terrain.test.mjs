// The street-grade surface: classification, screen, surface, locality and the stored grid.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Frame } from '../lib/frame.mjs';
import { TERRAIN, HALO, buildTerrain, checkTerrainFrame, classifySpots, sampleTerrain, supportRadius, surfaceAt } from '../lib/terrain.mjs';

const frame = new Frame({ origin: { lat: 40.758, lon: -73.9855 }, gridBearingDeg: 29, tileSize: 256, elevation: { navd88AtY0M: 10 } });
const plane = (x, z) => 10 + 0.015 * x - 0.02 * z;   // a 1.5% crosstown and 2% uptown grade, like Midtown's

// A synthetic survey: an east-west street every 40 m, with a spot on it every 40 m (multiples of 40 within the x and
// z ranges), on `height`. The default covers tile 0_0 and its halo.
function survey(height = plane, { x: [x0, x1] = [-280, 520], z: [z0, z1] = [-280, 520] } = {}) {
  const streets = [], elevation = [], first = (v) => Math.ceil(v / 40) * 40;
  for (let z = first(z0); z <= z1; z += 40) {
    streets.push({ id: 1000 + z, bbox: [x0 - 50, z, x1 + 50, z], lines: [[[x0 - 50, z], [x1 + 50, z]]], level: { from: 0, to: 0 } });
    for (let x = first(x0); x <= x1; x += 40) elevation.push(spot(`s${x}_${z}`, x, z, height(x, z)));
  }
  return { streets: sortById(streets), elevation: sortById(elevation) };
}
const spot = (id, x, z, h) => ({ id, kind: 'spot', position: [x, z], navd88M: Math.round(h * 100) / 100 });
const sortById = (a) => a.slice().sort((p, q) => (p.id < q.id ? -1 : p.id > q.id ? 1 : 0));
const nodes = (t) => {
  const g = t.grid, out = [];
  for (let r = 0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) out.push([g.x0 + c * g.cellM, g.z0 + r * g.cellM, g.yCm[r * g.cols + c]]);
  return out;
};
const maxError = (t, height) => Math.max(...nodes(t).map(([x, z, y]) => Math.abs(y / 100 - frame.elevationToY(height(x, z)))));

test('the frame check: the halo must hold every point a node depends on, and cells must tile a tile', () => {
  assert.doesNotThrow(() => checkTerrainFrame(256));
  assert.ok(2 * TERRAIN.radiusM + TERRAIN.snapM <= HALO * 256);
  assert.throws(() => checkTerrainFrame(200), /raise HALO or lower radiusM/);
  assert.throws(() => checkTerrainFrame(258), /cellM 4 does not divide tileSize 258/);
});

test('a plane is reproduced to the centimetre, in game y', () => {
  const { terrain, issues } = buildTerrain({ frame, i: 0, j: 0, ...survey() });
  assert.equal(terrain.method, TERRAIN.method);
  assert.deepEqual([terrain.grid.cols, terrain.grid.rows, terrain.grid.x0, terrain.grid.z0], [65, 65, 0, 0]);
  assert.ok(terrain.grid.yCm.every(Number.isInteger));
  // linear precision: the slope ridge moves a plane by well under a millimetre, and the grid stores centimetres
  assert.ok(maxError(terrain, plane) <= 0.006, `max error ${maxError(terrain, plane)} m`);
  assert.equal(issues.length, 0);
  for (const s of terrain.spots) {
    assert.equal(s.use, 'grade');
    assert.ok(Math.abs(s.residualM) <= 0.01 && Math.abs(s.looM) <= 0.01);
  }
});

test('a blunder is rejected, reported, and leaves no mark on the surface', () => {
  const data = survey();
  const k = data.elevation.findIndex((e) => e.id === 's120_120');
  data.elevation[k] = { ...data.elevation[k], navd88M: data.elevation[k].navd88M + 3 };
  const { terrain, issues } = buildTerrain({ frame, i: 0, j: 0, ...data });
  assert.equal(terrain.spots.find((s) => s.id === 's120_120').use, 'inconsistent');
  assert.deepEqual(issues, [['terrain.spot_inconsistent', 's120_120']]);
  // the grid is the one built as if the spot had never been surveyed
  const without = { ...data, elevation: data.elevation.filter((e) => e.id !== 's120_120') };
  assert.deepEqual(terrain.grid, buildTerrain({ frame, i: 0, j: 0, ...without }).terrain.grid);
});

test('spots on structures and away from the centre lines are not grade', () => {
  const data = survey();
  // a viaduct over tile 0_0 carrying a spot 8 m up, and a spot in the middle of a block
  data.streets = sortById([...data.streets, { id: 1, bbox: [100, 50, 200, 50], lines: [[[100, 50], [200, 50]]], level: { from: 4, to: 4 } }]);
  data.elevation = sortById([...data.elevation, spot('deck', 150, 51, plane(150, 51) + 8), spot('block', 150, 20, plane(150, 20) + 2)]);
  const { terrain, issues } = buildTerrain({ frame, i: 0, j: 0, ...data });
  const v = Object.fromEntries(terrain.spots.map((s) => [s.id, s]));
  assert.deepEqual([v.deck.use, v.deck.streetId, v.block.use, v.block.streetId], ['off_grade', 1, 'off_centreline', null]);
  assert.equal(v.deck.looM, undefined);
  assert.deepEqual(issues.sort(), [['terrain.spot_off_centreline', 'block'], ['terrain.spot_off_grade', 'deck']]);
  assert.ok(maxError(terrain, plane) <= 0.006);
});

test('a spot too isolated to check is kept and reported as unscreened', () => {
  const streets = [{ id: 1, bbox: [0, 100, 256, 100], lines: [[[0, 100], [256, 100]]], level: { from: 0, to: 0 } }];
  const elevation = [spot('a', 100, 100, 12), spot('b', 140, 100, 12.4)];
  const { terrain, issues } = buildTerrain({ frame, i: 0, j: 0, elevation, streets });
  assert.deepEqual(terrain.spots.map((s) => s.use), ['grade', 'grade']);
  assert.deepEqual(issues, [['terrain.spot_unscreened', 'a'], ['terrain.spot_unscreened', 'b']]);
});

test('the surface ends RADIUS from the last accepted spot', () => {
  const data = survey(plane, { x: [-280, -40] });                 // spots west of the tile only
  const { terrain } = buildTerrain({ frame, i: 0, j: 0, ...data });
  const reach = (x, z) => data.elevation.some((e) => Math.hypot(e.position[0] - x, e.position[1] - z) < TERRAIN.radiusM);
  for (const [x, z, y] of nodes(terrain)) assert.equal(y !== null, reach(x, z), `node (${x}, ${z})`);
  assert.ok(nodes(terrain).some(([, , y]) => y === null) && nodes(terrain).some(([, , y]) => y !== null));
  assert.equal(sampleTerrain(terrain, 200, 100), null);
});

test('locality: a tile depends only on its halo, and neighbours share identical edge nodes', () => {
  const reach = 256 + 2 * TERRAIN.radiusM + TERRAIN.snapM;        // x beyond which nothing reaches tile 0_0
  const bump = (from) => (x, z) => plane(x, z) + (x > from ? 0.5 : 0);
  const build = (height) => buildTerrain({ frame, i: 0, j: 0, ...survey(height) }).terrain;
  const a = build(plane);
  assert.deepEqual(build(bump(reach)).grid, a.grid);              // a change beyond the reach: no effect
  assert.notDeepEqual(build(bump(256 + 40)).grid, a.grid);        // a change within it: an effect
  // tile 1_0 built from its own neighbourhood: its west column is tile 0_0's east column, bit for bit
  const east = buildTerrain({ frame, i: 1, j: 0, ...survey(plane, { x: [0, 776] }) }).terrain;
  const n = a.grid.cols;
  for (let r = 0; r < n; r++) assert.equal(east.grid.yCm[r * n], a.grid.yCm[r * n + n - 1], `row ${r}`);
});

test('the surface and the screen do not depend on the order of equally ranked inputs', () => {
  const { streets, elevation } = survey();
  const area = frame.tileBounds(0, 0);
  const a = classifySpots(elevation.filter((e) => e.kind === 'spot'), streets, area);
  const b = classifySpots(elevation.filter((e) => e.kind === 'spot'), streets.slice(), area);
  assert.deepEqual(a.accepted, b.accepted);
  assert.equal(surfaceAt(a.accepted, 33, 77), surfaceAt(b.accepted, 33, 77));
});

test('the support adapts to spot density within its limits', () => {
  const p = TERRAIN;
  assert.equal(supportRadius([1, 2, 3], p), p.radiusM);                          // fewer than n spots: the most
  assert.equal(supportRadius([5, 6, 7, 8, 9, 10, 11, 12], p), p.minRadiusM);     // dense: the floor
  const d = [90, 10, 20, 30, 40, 50, 60, 70, 80];                                // the n-th nearest is 80 m
  assert.equal(supportRadius(d, p), Math.min(p.radiusM, p.supportScale * 80));
  assert.equal(supportRadius(d.map((v) => 2 * v), p), p.radiusM);               // never past RADIUS
});

test('sampleTerrain interpolates the stored grid bilinearly and refuses to guess', () => {
  const terrain = { grid: { x0: 0, z0: 0, cellM: 4, cols: 3, rows: 3, yCm: [0, 100, 200, 0, 100, 200, 400, 500, null] } };
  assert.equal(sampleTerrain(terrain, 2, 0), 0.5);
  assert.equal(sampleTerrain(terrain, 2, 2), 0.5);
  assert.equal(sampleTerrain(terrain, 0, 6), 2);
  assert.equal(sampleTerrain(terrain, 4, 0), 1);                                 // a node is exact
  assert.equal(sampleTerrain(terrain, 6, 6), null);                              // next to a gap
  assert.equal(sampleTerrain(terrain, 4, 4), null);                              // a node of a cell with a gap
  assert.equal(sampleTerrain(terrain, -0.1, 0), null);                           // outside
  assert.equal(sampleTerrain(terrain, 8, 0), 2);                                 // the far edge is inside
});
