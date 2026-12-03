// The lock contract, calibration math and validation logic, without the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Store } from '../lib/store.mjs';
import { getEntry } from '../lib/fetch.mjs';
import { fitRigid } from '../lib/calibrate.mjs';
import { checkLegacyFlow, validateRegion } from '../lib/validate.mjs';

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
