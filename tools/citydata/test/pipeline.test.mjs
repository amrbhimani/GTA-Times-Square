// The lock contract, calibration math and validation logic, without the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../lib/store.mjs';
import { getEntry, haloOf } from '../lib/fetch.mjs';
import { fitRigid } from '../lib/calibrate.mjs';
import { checkLegacyFlow, validateRegion, TERRAIN_GATES } from '../lib/validate.mjs';

const source = { domain: 'data.example', dataset: 'abcd-1234', format: 'json', spatial: { type: 'latlon', lat: 'lat', lon: 'lon' }, id: 'id', select: ['id'] };
const serve = (rows) => ({ fetchImpl: async () => ({ ok: true, status: 200, json: async () => rows }) });

function tempStore() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'citydata-test-'));
  return { dir, make: () => new Store({ rawDir: path.join(dir, 'raw'), lockFile: path.join(dir, 'lock.json') }) };
}

test('lock: a first fetch pins, a cached entry is reused, upstream drift stops the run until --update', async (t) => {
  const { dir, make } = tempStore();
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const args = { sourceId: 'trees', source, key: '0_0', wheres: ['true'], log: () => {} };

  let store = make();
  const first = await getEntry({ ...args, store, update: false, net: serve([{ id: 1 }]) });
  assert.equal(first.fetched, true);
  store.saveLock();

  // cached and matching the lock: no network at all
  store = make();
  const second = await getEntry({ ...args, store, update: false, net: { fetchImpl: () => assert.fail('must not fetch') } });
  assert.equal(second.fetched, false);

  // cache lost and upstream changed: refuse
  fs.rmSync(path.join(dir, 'raw'), { recursive: true });
  await assert.rejects(getEntry({ ...args, store: make(), update: false, net: serve([{ id: 1 }, { id: 2 }]) }), /upstream data changed/);

  // accepted explicitly
  store = make();
  const third = await getEntry({ ...args, store, update: true, net: serve([{ id: 1 }, { id: 2 }]) });
  assert.equal(third.entry.records.length, 2);
  assert.equal(store.lockEntry('trees', '0_0').count, 2);

  // a changed request (sources.json edited) also needs --update
  await assert.rejects(getEntry({ ...args, wheres: ['false'], store, update: false, net: serve([]) }), /request changed/);
});

test('fitRigid recovers a known rotation and translation', () => {
  const theta = 0.3, t = [12, -7], c = Math.cos(theta), s = Math.sin(theta);
  const P = [[0, 0], [100, 0], [0, 80], [250, 300], [-40, 10]];
  const Q = P.map(([x, y]) => [c * x - s * y + t[0], s * x + c * y + t[1]]);
  const fit = fitRigid(P, Q);
  assert.ok(Math.abs(fit.theta - theta) < 1e-12);
  assert.ok(Math.abs(fit.t[0] - t[0]) < 1e-9 && Math.abs(fit.t[1] - t[1]) < 1e-9);
  assert.ok(Math.abs(fit.scale - 1) < 1e-12);
});

const seg = (name, flow, from, to) => ({ name, type: 'street', flow, level: { from: 0, to: 0 }, lines: [[from, to]] });

test('traffic direction cross-check against the level', () => {
  const streets = [
    seg('8 AVE', 'forward', [0, 100], [0, 0]), seg('8 AVE', 'backward', [0, -100], [0, 0]),    // both run uptown (-z)
    seg('W 42 ST', 'both', [0, 0], [100, 0]),
  ];
  const legacy = [{ id: 'eighth', axis: 'z', oneway: -1 }, { id: 'w42', axis: 'x' }, { id: 'w43', axis: 'x', oneway: 1 }];
  const nameOf = (id) => ({ eighth: '8 AVE', w42: 'W 42 ST', w43: 'W 43 ST' })[id];
  const ok = checkLegacyFlow(streets, legacy, nameOf);
  assert.equal(ok.failures.length, 0);
  assert.equal(ok.checked.length, 2);                                                       // 43rd is not in the data
  const wrong = checkLegacyFlow(streets, [{ id: 'eighth', axis: 'z', oneway: 1 }], nameOf);
  assert.equal(wrong.failures[0].key, 'traffic:8 AVE');
});

test('known differences are reported, and a stale one fails', () => {
  const tile = (streets) => [{ tile: { key: '0_0' }, frame: 'h', buildings: [], streets, trees: [] }];
  const legacy = { streets: [{ id: 'eighth', axis: 'z', oneway: 1 }], nameOf: () => '8 AVE' };
  const streets = [seg('8 AVE', 'forward', [0, 100], [0, 0])];
  const r = validateRegion({ tiles: tile(streets), frameHash: 'h', legacy, knownDifferences: { 'traffic:8 AVE': 'reviewed' } });
  assert.deepEqual(r.failures, []);
  assert.equal(r.known.length, 1);
  const stale = validateRegion({ tiles: tile([seg('8 AVE', 'backward', [0, 100], [0, 0])]), frameHash: 'h', legacy, knownDifferences: { 'traffic:8 AVE': 'reviewed' } });
  assert.match(stale.failures[0], /no longer occurs/);
  const otherFrame = validateRegion({ tiles: tile([]), frameHash: 'other' });
  assert.match(otherFrame.failures[0], /different frame/);
});

test('the halo is the ring of tiles around a region, row-major, without the region', () => {
  assert.deepEqual(haloOf([[0, 0], [1, 0]], 1), [[-1, -1], [0, -1], [1, -1], [2, -1], [-1, 0], [2, 0], [-1, 1], [0, 1], [1, 1], [2, 1]]);
  assert.equal(haloOf([[0, 0]], 2).length, 24);
  assert.deepEqual(haloOf([], 1), []);
});

// Two 8 m tiles side by side with 4 m terrain cells (3 x 3 nodes, the middle column shared), an accepted spot, and
// a building on each; the east one stands on a pier over water.
const flat = () => [0, 0, 0, 0, 0, 0, 0, 0, 0];
function terrainTiles({ west = flat(), east = flat(), spots = [{ id: 'e1', use: 'grade', looM: 0.1 }] } = {}) {
  const square = (x, z, d) => [[x, z], [x + d, z], [x + d, z + d], [x, z + d]];
  const tile = (i, yCm, extra) => ({
    tile: { key: `${i}_0`, i, j: 0, minX: 8 * i, maxX: 8 * i + 8, minZ: 0, maxZ: 8 }, frame: 'h', streets: [], trees: [],
    terrain: { grid: { x0: 8 * i, z0: 0, cellM: 4, cols: 3, rows: 3, yCm }, spots: [] },
    elevation: [], roadbed: [], sidewalks: [], curbs: [], buildings: [], water: [], ...extra,
  });
  return [
    tile(0, west, {
      terrain: { grid: { x0: 0, z0: 0, cellM: 4, cols: 3, rows: 3, yCm: west }, spots },
      elevation: [{ id: 'e1', position: [2, 2], y: 0.05 }, { id: 'e2', position: [6, 6], y: 3 }],
      buildings: [{ id: 1, footprint: [{ outer: square(1, 1, 2), holes: [] }] }],
    }),
    tile(1, east, {
      buildings: [{ id: 2, footprint: [{ outer: square(13, 5, 2), holes: [] }] }],
      water: [{ polygons: [{ outer: square(12, 4, 4), holes: [] }] }],
    }),
  ];
}
const terrainCheck = (o) => validateRegion({ tiles: terrainTiles(o), frameHash: 'h', terrain: true });

test('terrain validation: the stored grid against the spots, coverage, seams and the datum', () => {
  const ok = terrainCheck();
  assert.deepEqual([ok.failures, ok.notes], [[], []]);
  assert.equal(ok.metrics.terrainSpotAcceptance, 1);
  assert.equal(Math.round(ok.metrics.terrainFitRmsM * 1000), 50);
  assert.equal(ok.metrics.terrainLooRmsM, 0.1);
  assert.deepEqual([ok.metrics.terrainCoverage, ok.metrics.terrainSeamMismatchCount, ok.metrics.terrainOriginYM], [1, 0, 0]);
  // the inconsistent spot is counted against acceptance and not measured
  const rejected = terrainCheck({ spots: [{ id: 'e1', use: 'grade', looM: 0.1 }, { id: 'e2', use: 'inconsistent' }] });
  assert.equal(rejected.metrics.terrainSpotAcceptance, 0.5);
  assert.equal(Math.round(rejected.metrics.terrainFitRmsM * 1000), 50);
  assert.match(rejected.failures.join('\n'), /terrainSpotAcceptance/);
});

test('terrain validation fails on a seam, a moved datum or a grid far from the spots', () => {
  const seam = flat(); seam[3] = 1;                                 // the east tile's first node of row 1
  assert.match(terrainCheck({ east: seam }).failures.join('\n'), /1 nodes differ between neighbouring tiles \(0_0\/1_0 node 1: 0 vs 1 cm\)/);
  assert.equal(terrainCheck({ east: seam }).metrics.terrainSeamMismatchCount, 1);
  const raised = flat().map(() => 5);                               // the whole west tile 5 cm up: y = 0.05 at the origin
  assert.match(terrainCheck({ west: raised }).failures.join('\n'), /terrainOriginYM/);
  const off = flat().map(() => -100);                               // 1 m under the spot
  assert.match(terrainCheck({ west: off }).failures.join('\n'), /terrainFitMaxM/);
});

test('terrain validation lists what has no height, and fails when too much has none', () => {
  const hole = flat(); hole[8] = null;                              // the east tile's far corner node
  const r = terrainCheck({ east: hole });
  assert.equal(r.metrics.terrainCoverage, 4 / 8);                  // every vertex of the cell next to the gap
  assert.deepEqual(r.notes, ['no terrain height at 4 vertices of buildings 2 (4 over water), e.g. (13, 5)']);
  assert.match(r.failures.join('\n'), /terrainCoverage/);
  assert.match(validateRegion({ tiles: [{ ...terrainTiles()[0], terrain: undefined }], frameHash: 'h', terrain: true }).failures[0], /without terrain/);
});
