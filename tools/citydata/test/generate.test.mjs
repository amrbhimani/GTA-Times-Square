// Stage 3, generate: the terrain asset merges the tiles' grids exactly, and the game's reader gives back what the
// pipeline sampled.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { terrainAsset, NO_DATA } from '../lib/generate.mjs';
import { sampleTerrain } from '../lib/terrain.mjs';
import { parseTerrain } from '../../../src/core/terrain.js';

// Two 8 m tiles side by side (0_0 and 1_0), cells of 4 m, on a plane; one node of tile 1_0 has no data.
const T = 8, CELL = 4, frameDef = { tileSize: T, elevation: { navd88AtY0M: 10 } };
const params = { cellM: CELL, radiusM: 100 }, height = (x, z) => 100 + 7 * x - 3 * z;
const source = (dataset) => ({ dataset, rowsUpdatedAt: '2024-01-01T00:00:00.000Z', sha256: 'f'.repeat(64) });
function tile(i, j, { hole = null, method = 'grade-mls/1', p = params } = {}) {
  const x0 = i * T, z0 = j * T, n = T / CELL + 1, yCm = [];
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const x = x0 + c * CELL, z = z0 + r * CELL;
    yCm.push(hole && hole[0] === x && hole[1] === z ? null : height(x, z));
  }
  return {
    tile: { key: `${i}_${j}` },
    sources: { elevation: source('elev'), streets: source('cscl') },
    terrain: { method, params: p, grid: { x0, z0, cellM: CELL, cols: n, rows: n, yCm }, inputs: [{ source: 'elevation', tile: `${i}_${j}`, sha256: 'a'.repeat(64) }] },
  };
}
const region = { id: 'test', bounds: { minX: 1, maxX: 15, minZ: 0, maxZ: 7 } };
const make = (tiles = [tile(0, 0), tile(1, 0, { hole: [16, 4] })]) => ({ tiles, ...terrainAsset({ region, tiles, frameDef, frameHash: 'abc' }) });

test('the asset covers the region on the cell grid and copies every node, a shared edge once', () => {
  const { header, bin, tiles } = make();
  assert.deepEqual([header.x0, header.z0, header.cols, header.rows, header.cellM], [0, 0, 5, 3, CELL]);
  assert.equal(bin.length, 5 * 3 * 2);
  for (let r = 0; r < 3; r++) for (let c = 0; c < 5; c++) {
    const x = c * CELL, z = r * CELL, v = bin.readInt16LE(2 * (r * 5 + c));
    assert.equal(v, x === 16 && z === 4 ? NO_DATA : height(x, z), `node (${x}, ${z})`);
  }
  assert.equal(header.stats.noDataNodes, 1);
  assert.equal(header.frameHash, 'abc');
  assert.equal(header.navd88AtY0M, 10);
  // the game's reader agrees with the tiles everywhere, gaps included
  const game = parseTerrain(header, bin);
  for (let x = 0; x <= 16; x += 0.5) for (let z = 0; z <= 8; z += 0.5) {
    const t = tiles[Math.min(Math.floor(x / T), 1)];
    assert.equal(game.heightAt(x, z), sampleTerrain(t.terrain, x, z), `(${x}, ${z})`);
  }
});

test('the same tiles give the same bytes, whatever order they come in', () => {
  const a = make(), b = make([tile(1, 0, { hole: [16, 4] }), tile(0, 0)]);
  assert.deepEqual(a.bin, b.bin);
  assert.deepEqual(a.header, b.header);
});

test('it refuses tiles it cannot merge: no terrain, other parameters, a missing tile, heights int16 cannot hold', () => {
  const noTerrain = { ...tile(1, 0), terrain: null };
  assert.throws(() => make([tile(0, 0), noTerrain]), /tile 1_0 has no terrain/);
  assert.throws(() => make([tile(0, 0), tile(1, 0, { p: { ...params, radiusM: 80 } })]), /other terrain parameters/);
  assert.throws(() => make([tile(0, 0), tile(1, 0, { method: 'grade-mls/2' })]), /other terrain parameters/);
  assert.throws(() => make([tile(0, 0)]), /no built tile holds the terrain node \(12, 0\)/);
  const tall = tile(1, 0);
  tall.terrain.grid.yCm[0] = 40000;
  assert.throws(() => make([tile(0, 0), tall]), /outside what int16 centimetres hold/);
});
