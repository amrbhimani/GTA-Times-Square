// The terrain at run time: the browser's reader (src/core/terrain.js), the asset the city level loads, and Godot's
// reader (godot/scripts/world/terrain.gd) giving the same heights as the browser's.
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { parseTerrain, loadTerrain, TERRAIN_SCHEMA } from '../../src/core/terrain.js';
import { makeGround } from '../../src/core/ground.js';
import { level, surfaceAt, groundY } from '../../src/data/city.js';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const PUBLIC = path.join(ROOT, 'public');

// A 4 x 3 grid of 2 m cells from (10, -4): node (c, r) is 100 c + 10 r cm, and node (3, 2) has no data.
const NO_DATA = -32768;
function small({ hole = true } = {}) {
  const cols = 4, rows = 3, bin = Buffer.alloc(cols * rows * 2);
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) bin.writeInt16LE(hole && c === 3 && r === 2 ? NO_DATA : 100 * c + 10 * r, 2 * (r * cols + c));
  const header = { schemaVersion: TERRAIN_SCHEMA, region: 'small', encoding: 'int16le-cm', x0: 10, z0: -4, cellM: 2, cols, rows, noData: NO_DATA,
    bin: 'small.bin', binSha256: createHash('sha256').update(bin).digest('hex') };
  return { header, bin };
}
// fetch for files under a folder, as the dev server serves public/
const fileFetch = (dir) => async (url) => {
  const f = path.join(dir, url);
  return fs.existsSync(f) ? new Response(fs.readFileSync(f)) : new Response('', { status: 404 });
};

test('heights: exact at the nodes, bilinear between them, the far edge inside, null outside and next to a gap', () => {
  const { header, bin } = small(), t = parseTerrain(header, bin);
  assert.deepEqual([t.maxX, t.maxZ], [16, 0]);
  assert.equal(t.heightAt(10, -4), 0);
  assert.equal(t.heightAt(12, -2), 1.1);
  assert.equal(t.heightAt(11, -4), 0.5);
  assert.equal(t.heightAt(11, -3), 0.55);
  assert.equal(t.heightAt(12, 0), 1.2);                        // the last row (z = maxZ) is inside
  assert.equal(t.heightAt(14, 0), null);                       // (in the gap's cell, though the gap's weight there is 0)
  assert.equal(t.heightAt(16, -4), 3);                         // the last column (x = maxX) is inside
  assert.equal(t.heightAt(15, -3), 2.55);                      // a cell whose nodes all have data
  assert.equal(t.heightAt(15, -1), null);                      // the cell with the gap
  assert.equal(t.heightAt(16, 0), null);                       // the gap itself
  for (const [x, z] of [[9.99, -2], [16.01, -2], [12, -4.01], [12, 0.01], [NaN, -2], [12, Infinity]]) assert.equal(t.heightAt(x, z), null, `(${x}, ${z})`);
  // with no gap, the corner cell is filled
  assert.equal(parseTerrain(small({ hole: false }).header, small({ hole: false }).bin).heightAt(16, 0), 3.2);
});

test('parseTerrain refuses what is not this format', () => {
  const { header, bin } = small();
  assert.throws(() => parseTerrain({ ...header, schemaVersion: 2 }, bin), /schema 2, this game reads 1/);
  assert.throws(() => parseTerrain({ ...header, encoding: 'float32' }, bin), /unknown encoding "float32"/);
  assert.throws(() => parseTerrain({ ...header, cols: 1 }, bin), /bad grid/);
  assert.throws(() => parseTerrain({ ...header, cellM: 0 }, bin), /bad grid/);
  assert.throws(() => parseTerrain(header, bin.subarray(2)), /22 bytes of heights, the header needs 24/);
});

test('loadTerrain fetches the heights beside the header and refuses a pair from different runs', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'terrain-'));
  const { header, bin } = small();
  fs.mkdirSync(path.join(dir, 't'));
  fs.writeFileSync(path.join(dir, 't/small.json'), JSON.stringify(header));
  fs.writeFileSync(path.join(dir, 't/small.bin'), bin);
  assert.equal((await loadTerrain('/t/small.json', fileFetch(dir))).heightAt(12, -2), 1.1);
  await assert.rejects(loadTerrain('/t/none.json', fileFetch(dir)), /\/t\/none.json answered HTTP 404/);
  fs.writeFileSync(path.join(dir, 't/small.bin'), small({ hole: false }).bin);
  await assert.rejects(loadTerrain('/t/small.json', fileFetch(dir)), /does not match its header/);
  fs.rmSync(dir, { recursive: true });
});

test('the city level\'s terrain covers its map, puts y = 0 at the origin and has a height on every street and lot', async () => {
  assert.ok(level.terrain?.src, 'src/data/city.js names no terrain');
  const t = await loadTerrain(level.terrain.src, fileFetch(PUBLIC));
  const b = level.bounds;
  assert.ok(t.x0 <= b.minX && t.maxX >= b.maxX && t.z0 <= b.minZ && t.maxZ >= b.maxZ, `terrain ${[t.x0, t.maxX, t.z0, t.maxZ]} does not cover the level ${JSON.stringify(b)}`);
  assert.ok(Math.abs(t.heightAt(0, 0)) <= 0.01, `the origin is at y = ${t.heightAt(0, 0)}`);   // the datum (tools/citydata/README.md)
  const p = level.playable, missing = [];
  const at = (what, x, z) => { if (x >= p.minX && x <= p.maxX && z >= p.minZ && z <= p.maxZ && t.heightAt(x, z) === null) missing.push(`${what} (${x}, ${z})`); };
  for (const s of level.streets) for (let a = s.from; a <= s.to; a += 4) at(s.id, s.axis === 'x' ? a : s.c, s.axis === 'x' ? s.c : a);
  for (const l of level.lots) for (const [x, z] of [[l.minX, l.minZ], [l.maxX, l.minZ], [l.minX, l.maxZ], [l.maxX, l.maxZ]]) at(`lot ${l.id}`, x, z);
  assert.deepEqual(missing, []);
});

// Godot: run godot/tools/terrain_probe.gd on the same points and compare. Needs `godot` on the PATH (or $GODOT) and its
// class names registered (`godot --headless --path godot --import`, as for every Godot tool in godot/PORT.md).
const GODOT = process.env.GODOT || 'godot';
const hasGodot = spawnSync(GODOT, ['--version'], { encoding: 'utf8' }).status === 0;
test('Godot\'s reader gives the same heights as the browser\'s', { skip: !hasGodot && `no Godot (${GODOT}) on this machine` }, async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'terrain-godot-'));
  const { header, bin } = small();
  fs.writeFileSync(path.join(dir, 'small.json'), JSON.stringify(header));
  fs.writeFileSync(path.join(dir, 'small.bin'), bin);
  const city = await loadTerrain(level.terrain.src, fileFetch(PUBLIC));
  // points in 1/256 m, so both sides start from the same doubles: the small grid every 1/8 m and a little beyond it,
  // and 4000 pseudo-random points over the city's terrain and just outside it
  const smallPts = [];
  for (let x = 9.5 * 256; x <= 16.5 * 256; x += 32) for (let z = -4.5 * 256; z <= 0.5 * 256; z += 32) smallPts.push([x, z]);
  const cityPts = [];
  let s = 12345;
  const rand = () => (s = (Math.imul(s, 1103515245) + 12345) >>> 0) / 2 ** 32;
  for (let k = 0; k < 4000; k++) cityPts.push([Math.round((city.x0 - 8 + rand() * (city.maxX - city.x0 + 16)) * 256), Math.round((city.z0 - 8 + rand() * (city.maxZ - city.z0 + 16)) * 256)]);
  const game = makeGround(level, city, surfaceAt, groundY);
  const { streets, alleys, bounds, curbH, river } = game.level;
  const probe = { streets, alleys, bounds, curbH, river, kerbs: game.level.kerbs };
  const groundPts = cityPts.slice();
  for (const t of probe.kerbs.filter((_, i) => i % 17 === 0)) {
    groundPts.push([0, 1].map(axis => Math.round((t[axis] + t[axis + 3] + t[axis + 6]) * 256 / 3000)));
  }
  for (const a of alleys) for (const x of [a.c, a.c + a.half / 2]) for (const z of [a.from, a.from + 0.5, a.to - 5])
    groundPts.push([Math.round(x * 256), Math.round(z * 256)]);
  const cases = [
    { terrain: path.join(dir, 'small.json'), points: smallPts, js: parseTerrain(header, bin) },
    { terrain: path.join(PUBLIC, level.terrain.src), points: cityPts, js: city },
    { terrain: path.join(PUBLIC, level.terrain.src), points: groundPts, level: probe, js: { heightAt: game.groundY } },
  ];
  fs.writeFileSync(path.join(dir, 'cases.json'), JSON.stringify(cases.map(({ terrain, points, level }) => ({ terrain, points, level }))));
  const run = spawnSync(GODOT, ['--headless', '--path', path.join(ROOT, 'godot'), '--script', 'res://tools/terrain_probe.gd', '--', path.join(dir, 'cases.json'), path.join(dir, 'out.json')], { encoding: 'utf8' });
  const out = path.join(dir, 'out.json');
  assert.ok(run.status === 0 && fs.existsSync(out), `terrain_probe.gd failed (if "Terrain" is not declared, run: godot --headless --path godot --import):\n${(run.stdout + run.stderr).slice(-1500)}`);
  const got = JSON.parse(fs.readFileSync(out, 'utf8'));
  let compared = 0, nulls = 0;
  cases.forEach((c, i) => {
    assert.ok(Array.isArray(got[i]), `Godot could not load ${c.terrain}:\n${run.stderr.slice(-800)}`);
    c.points.forEach(([xi, zi], k) => {
      const want = c.js.heightAt(xi / 256, zi / 256), have = got[i][k];
      assert.ok(want === null ? have === null : have !== null && Math.abs(have - want) <= 1e-9, `${c.terrain} at (${xi / 256}, ${zi / 256}): browser ${want}, Godot ${have}`);
      compared++; if (want === null) nulls++;
    });
  });
  assert.ok(compared > 4000 && nulls > 100 && compared - nulls > 3000, `${compared} points, ${nulls} without data`);
  fs.rmSync(dir, { recursive: true });
});
