// The light bake (tools/lightbake) and its asset format (src/render/bounce_format.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { bakeTile, makeField, makeScene, skyColumn, tilesOf } from '../lightbake/trace.mjs';
import { ROOT, loadInputs } from '../lightbake/inputs.mjs';
import { COLS, LEVELS, TILE_M, encodeShade, encodeSky, encodeWalls, wallBounce, widen, SET_COLS, packTile, unpackTile, readAsset, writeAsset, probeIndex } from '../../src/render/bounce_format.js';

const flat = () => 0;
const box = (minX, minZ, maxX, maxZ, top) => ({ p: [minX, minZ, maxX, minZ, maxX, maxZ, minX, maxZ], top });
const probe = (values, x, z, level) => [...values.subarray(probeIndex(Math.floor(x / 8), Math.floor(z / 8), level) * 4).slice(0, 4)];
const towards = ([a, bx, by, bz], nx, ny, nz) => a + bx * nx + by * ny + bz * nz;
const near = (actual, expected, tolerance, what) => assert.ok(Math.abs(actual - expected) <= tolerance, `${what}: ${actual.toFixed(3)}, expected ${expected.toFixed(3)} ± ${tolerance}`);
// a street along z, `width` wide between two walls `height` high, its middle at x = 132
const canyon = (width, height) => makeScene({ prisms: [box(-600, -600, 132 - width / 2, 900, height), box(132 + width / 2, -600, 900, 900, height)], decks: [] });
// a probe's walls and shade, and a sun at a height (radians) from a compass direction in the game's axes
const around = (tile, x, z, level) => [probe(widen(encodeWalls(tile.walls)), x, z, level).map((v) => v / 255), probe(widen(encodeShade(tile.shade)), x, z, level)[0] / 255];
const sunAt = (dx, dz, height) => [dx * Math.cos(height), Math.sin(height), dz * Math.cos(height)];
const west = sunAt(-1, 0, Math.PI / 4), east = sunAt(1, 0, Math.PI / 4);

test('an open plain sees all of the sky and has no walls to bounce off', () => {
  const t = bakeTile(makeScene({ prisms: [], decks: [] }), flat, 0, 0);
  for (const level of [0, LEVELS - 1]) {
    const p = probe(t.sky, 132, 132, level);
    near(towards(p, 0, 1, 0), 1, 0.01, 'up');
    near(towards(p, 1, 0, 0), 1, 0.01, 'a wall in the open');
  }
  assert.ok(t.walls.every((v) => v === 0) && t.shade.every((v) => v === 0));
  assert.equal(t.walls.length, t.sky.length / 1024 * 289);
});

test('the floor of a long street canyon sees the analytic strip of sky', () => {
  // Over a floor between two walls the sky is a lune of half angle A = atan(half width / height):
  // it covers A / PI of the sphere, and the mean of its upward component is sin(A) / 4. A probe
  // stores (a, b) = (mean, 2 x mean x direction), so its upward value is A / PI + sin(A) / 2.
  for (const [width, height] of [[40, 20], [20, 40], [30, 90]]) {
    const scene = canyon(width, height);
    const field = makeField(scene, flat, 32, -300, 232, 500, 0.25);
    const [a, , by] = skyColumn(field, 132, 100, [0.01], { azimuths: 128, elevations: 96, reachM: 250 });
    const angle = Math.atan(width / 2 / height);
    near(a, angle / Math.PI, 0.012, `mean for ${width} x ${height}`);
    near(a + by, angle / Math.PI + Math.sin(angle) / 2, 0.02, `upward for ${width} x ${height}`);
  }
});

test('a canyon darkens toward its floor, and the sunlit wall lights the one opposite', () => {
  const t = bakeTile(canyon(24, 40), flat, 0, 0);
  const low = probe(t.sky, 132, 132, 0), high = probe(t.sky, 132, 132, 3);
  assert.ok(towards(low, 0, 1, 0) < towards(high, 0, 1, 0) - 0.1, 'darker at street level than at 27 m');
  // two walls facing each other: one in front of the probe toward +x, one toward -x, none along the street
  const [walls, shade] = around(t, 132, 132, 1);
  assert.ok(walls[0] > 0.2 && walls[2] > 0.2 && walls[1] < 0.02 && walls[3] < 0.02, `walls ${walls}`);
  // the sun in the west lights the east wall, so a surface facing it receives and its back does not
  const on = (n, s) => wallBounce(walls, shade, n, s);
  assert.ok(on([1, 0, 0], west) > 0.03, `onto the shaded side: ${on([1, 0, 0], west)}`);
  assert.ok(on([-1, 0, 0], west) < 0.2 * on([1, 0, 0], west), 'next to none onto the sunlit side');
  near(on([1, 0, 0], west), on([-1, 0, 0], east), 0.01, 'the mirror image with the sun in the east');
});

test('the bounce follows the sun: a low one reaches less far down a street, none comes from below', () => {
  const t = bakeTile(canyon(24, 40), flat, 0, 0);
  const [walls, shade] = around(t, 132, 132, 0), at = (height) => wallBounce(walls, shade, [1, 0, 0], sunAt(-1, 0, height));
  assert.ok(at(0.15) < 0.3 * at(0.9), `low ${at(0.15)}, high ${at(0.9)}`);
  // sun along the street: it grazes both walls
  assert.ok(wallBounce(walls, shade, [1, 0, 0], sunAt(0, 1, 0.7)) < 0.2 * at(0.9));
});

test('probes inside a building take the street outside, not darkness', () => {
  const { sky, unused } = bakeTile(makeScene({ prisms: [box(128, 128, 152, 152, 30)], decks: [] }), flat, 0, 0);
  const inside = probe(sky, 132, 140, 0), outside = probe(sky, 124, 140, 0);
  near(inside[0], outside[0], 0.15, 'beside the wall');
  assert.equal(unused[probeIndex(17, 17, 0)], 1, 'the middle of the block is read by nothing');
  assert.equal(unused[probeIndex(16, 17, 0)], 0, 'a column beside the wall is read');
});

test('a deck overhead shades what is under it', () => {
  const decks = [{ a: [60, 8, 132], b: [200, 8, 132], half: 10, depth: 1.2 }];
  const { sky } = bakeTile(makeScene({ prisms: [], decks }), flat, 0, 0);
  assert.ok(towards(probe(sky, 132, 132, 0), 0, 1, 0) < 0.5);
  near(towards(probe(sky, 132, 180, 0), 0, 1, 0), 1, 0.1, 'beside the deck');
});

test('the same inputs bake to the same bytes', () => {
  const run = () => {
    const t = bakeTile(canyon(24, 40), flat, 0, 0);
    return packTile([encodeSky(t.sky), encodeWalls(t.walls), encodeShade(t.shade)], t.unused);
  };
  assert.deepEqual(run(), run());
});

test('tiles survive packing, and the asset refuses what it cannot read', () => {
  const t = bakeTile(canyon(24, 40), flat, 0, 0);
  const sets = [encodeSky(t.sky), encodeWalls(t.walls), encodeShade(t.shade)];
  assert.deepEqual(unpackTile(packTile(sets), SET_COLS), sets);
  const read = unpackTile(packTile(sets, t.unused), SET_COLS);
  assert.deepEqual(read.slice(1), sets.slice(1));
  for (let p = 0; p < COLS * COLS * LEVELS; p++) if (!t.unused[p]) assert.deepEqual(read[0].subarray(p * 4, p * 4 + 4), sets[0].subarray(p * 4, p * 4 + 4));
  near(sets[0][0] / 255, Math.max(0, Math.min(1, t.sky[0])), 0.01, 'a decoded value');

  const asset = writeAsset({ note: 'x' }, [{ tx: -2, tz: 3, data: Uint8Array.of(1, 2, 3) }]);
  assert.deepEqual([...readAsset(asset).tiles.get('-2,3')], [1, 2, 3]);
  assert.throws(() => readAsset(asset.subarray(0, asset.length - 1)), /cut short/);
  const newer = asset.slice(); newer[4] = 99;
  assert.throws(() => readAsset(newer), /version 99/);
  assert.throws(() => unpackTile(new Uint8Array(10), [32]), /re-run/);
});

test('the committed asset was baked from the city as it is', async () => {
  const { header, tiles } = readAsset(fs.readFileSync(path.join(ROOT, 'public/assets/world/lightbake.bin')));
  const inputs = await loadInputs();
  assert.equal(header.occluderSha256, inputs.occluderSha256, 're-run node tools/lightbake/bake.mjs');
  assert.deepEqual([...tiles.keys()], tilesOf(makeScene(inputs.occluders)).map(([x, z]) => x + ',' + z));
  assert.equal(header.tileM, TILE_M);
});
