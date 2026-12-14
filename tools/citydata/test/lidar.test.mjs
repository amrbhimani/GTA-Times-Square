import assert from 'node:assert/strict';
import { test } from 'node:test';
import fs from 'node:fs';
import { Frame } from '../lib/frame.mjs';
import { FOOT, lidarSampler, readLidar, toFeet, windowsFor } from '../lib/lidar.mjs';
import { buildTerrain, sampleTerrain } from '../lib/terrain.mjs';
import { terrainMetrics } from '../lib/validate.mjs';

const json = name => JSON.parse(fs.readFileSync(new URL('../' + name, import.meta.url)));
const frame = new Frame(json('frame.json')), source = json('sources.json').rasters.lidar;

test('NYC origin projects into the expected NOAA pixel window and all region tiles are covered', () => {
  const [e, n] = toFeet(frame, 0, 0);
  assert.ok(Math.abs(e - 988189.48) < 0.01 && Math.abs(n - 215313.94) < 0.01);
  for (const [i, j] of frame.tilesIn(json('regions.json').regions.midtown_west.bounds)) {
    const windows = windowsFor(frame, source, i, j);
    assert.deepEqual(windows.map(w => w.file), ['be_NYC_025.tif']);
    const { window: [a, b, c, d], cols, rows } = windows[0];
    assert.ok(a >= 0 && c <= cols && b >= 0 && d <= rows && c > a && d > b);
  }
  assert.throws(() => windowsFor(frame, source, 500, 500), /outside/);
  assert.throws(() => readLidar(frame, 0, 0, source, { readRaw: () => null, lockEntry: () => null }), /city:fetch/);
});

test('LiDAR uses area pixel centres, NW row order, survey feet, finite returns and the median', () => {
  const [e, n] = toFeet(frame, 0, 0);
  const record = values => {
    const bytes = Buffer.alloc(values.length * 4);
    values.forEach((v, k) => bytes.writeFloatLE(v, 4 * k));
    return { bounds: [e - 5, n + 7], dx: 2, dy: 2, window: [1, 2, 4, 5], noData: -9999, f32le: bytes.toString('base64') };
  };
  const r = record([-9999, 1, 2, NaN, 3, 4, 999, 5, -9999]);
  assert.equal(lidarSampler(frame, [r], 0.1)(0, 0), 3 * FOOT);
  assert.equal(lidarSampler(frame, [r], 1)(0, 0), 3.5 * FOOT);
  assert.equal(lidarSampler(frame, [record(Array(9).fill(-9999))], 1)(0, 0), null);
  assert.throws(() => lidarSampler(frame, [record([1])], 1), /truncated/);
});

// Synthetic at-grade road with a level reference surface, crossing a tile boundary.
function build(i, sample, water = []) {
  const x = i * frame.tileSize;
  const streets = [{ id: 1, type: 'street', level: { from: 0, to: 0 }, widthM: 12,
    bbox: [-512, 0, 1024, 0], lines: [[[-512, 0], [1024, 0]]] }];
  const elevation = Array.from({ length: 22 }, (_, id) => ({
    id, kind: 'spot', navd88M: frame.navd88AtY0M, y: 0, position: [id * 32 - 64, 0],
  }));
  const lidar = sample && ((x, z) => {
    const d = sample(x, z);
    return d === null ? null : frame.navd88AtY0M + d;
  });
  const { terrain } = buildTerrain({ frame, i, j: 0, streets, elevation, lidar, water });
  return { terrain, elevation, tile: { key: i + '_0', i, j: 0, minX: x, maxX: x + 256, minZ: 0, maxZ: 256 } };
}

test('bare earth affects block interiors, eases in beyond the road and agrees at the tile seam', () => {
  const sample = (x, z) => 0.4 + Math.sin(x / 40 + z / 40) * 0.1;
  const a = build(0, sample).terrain, b = build(1, sample).terrain;
  for (let z = 0; z <= 256; z += 4) assert.equal(sampleTerrain(a, 256, z), sampleTerrain(b, 256, z));
  assert.equal(sampleTerrain(a, 120, 0), 0);
  assert.equal(sampleTerrain(a, 120, 12), 0);
  assert.ok(sampleTerrain(a, 120, 20) > 0 && sampleTerrain(a, 120, 20) < 0.2);
  assert.ok(Math.abs(sampleTerrain(a, 120, 44) - sample(120, 44)) <= 0.01);
  assert.equal(sampleTerrain(a, 120, 140), null);
  assert.deepEqual(build(0, sample).terrain, a);
});

test('water, voids and large discrepancies cannot substitute a riverbed or tunnel for land', () => {
  const base = build(0).terrain.grid;
  for (const v of [null, -6, 10]) assert.deepEqual(build(0, () => v).terrain.grid, base);
  const water = [{ polygons: [{ outer: [[40, 32], [80, 32], [80, 72], [40, 72]], holes: [] }] }];
  const t = build(0, () => 0.5, water).terrain;
  assert.equal(sampleTerrain(t, 60, 48), 0);
  assert.equal(sampleTerrain(t, 120, 48), 0.5);
});

test('validation flags stale builds, missing coverage and a displaced vertical datum', () => {
  assert.ok(terrainMetrics([build(0)], true).failures.some(s => s.includes('provenance')));
  for (const [v, gate] of [[null, 'lidarLandCoverage'], [1, 'lidarMedianAbsDifferenceM']]) {
    const tile = build(0, () => v);
    tile.sources = { lidar: { sha256: 'xyz' } };
    tile.terrain.inputs = [{ source: 'lidar', sha256: 'xyz' }];
    assert.ok(terrainMetrics([tile], true).failures.some(s => s.includes(gate)));
  }
});
