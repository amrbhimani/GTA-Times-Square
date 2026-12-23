// node tools/lightbake/bake.mjs [--tiles=tx,tz:tx,tz:...] [--minutes N] [--out FILE]
//
// Bakes every tile not yet in the cache, then writes public/assets/world/lightbake.bin. With --minutes
// it stops early (exit status 3) and the next run carries on. --tiles writes an asset of those only.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { parseArgs } from 'node:util';
import { ROOT, loadInputs } from './inputs.mjs';
import { PARAMS, bakeTile, makeScene, tilesOf } from './trace.mjs';
import { COLS, LEVELS, LEVEL_A, LEVEL_B, LEVEL_C, PROBE_M, TILE_M, encodeShade, encodeSky, encodeWalls, packTile, writeAsset } from '../../src/render/bounce_format.js';

const { values: args } = parseArgs({ options: { tiles: { type: 'string' }, minutes: { type: 'string' }, out: { type: 'string' } } });

const inputs = await loadInputs();
const scene = makeScene(inputs.occluders);
const all = tilesOf(scene);
const wanted = args.tiles ? args.tiles.split(':').map((s) => s.split(',').map(Number)) : all;
if (!wanted.every((t) => t.length === 2 && t.every(Number.isInteger))) throw new Error('lightbake: --tiles wants names such as --tiles=-2,0:-1,0');

// a cached tile is only good for the same level data and code
const code = ['trace.mjs', 'bake.mjs', '../../src/render/bounce_format.js'].map((f) => fs.readFileSync(path.join(ROOT, 'tools/lightbake', f)));
const key = createHash('sha256').update(JSON.stringify([inputs.occluderSha256, PARAMS])).update(Buffer.concat(code)).digest('hex').slice(0, 16);
const cache = path.join(ROOT, 'tools/lightbake/cache', key);
fs.mkdirSync(cache, { recursive: true });

const until = args.minutes ? Date.now() + Number(args.minutes) * 60000 : Infinity;
let baked = 0;
const started = Date.now();
for (const [tx, tz] of wanted) {
  const file = path.join(cache, `${tx}_${tz}.bin`);
  if (fs.existsSync(file)) continue;
  if (Date.now() > until) {
    console.log(`lightbake: baked ${baked}, ${wanted.filter(([a, b]) => !fs.existsSync(path.join(cache, `${a}_${b}.bin`))).length} tiles left; run again`);
    process.exit(3);
  }
  const tile = bakeTile(scene, inputs.gradeY, tx, tz);
  const data = zlib.deflateSync(packTile([encodeSky(tile.sky), encodeWalls(tile.walls), encodeShade(tile.shade)], tile.unused), { level: 9 });
  fs.writeFileSync(file + '.part', data);
  fs.renameSync(file + '.part', file);
  baked++;
  if (baked % 25 === 0 || wanted.length < 25) console.log(`lightbake: tile ${tx},${tz} ${data.length} bytes (${((Date.now() - started) / baked / 1000).toFixed(2)} s a tile)`);
}

const header = {
  occluderSha256: inputs.occluderSha256, tileM: TILE_M, probeM: PROBE_M, columns: COLS, levels: LEVELS, levelHeight: [LEVEL_A, LEVEL_B, LEVEL_C],
  wallAlbedo: PARAMS.wallAlbedo, params: PARAMS,
};
const asset = writeAsset(header, wanted.map(([tx, tz]) => ({ tx, tz, data: fs.readFileSync(path.join(cache, `${tx}_${tz}.bin`)) })));
const out = args.out ?? path.join(ROOT, 'public/assets/world/lightbake.bin');
fs.writeFileSync(out, asset);
console.log(`lightbake: ${wanted.length} of ${all.length} tiles, ${(asset.length / 1e6).toFixed(2)} MB -> ${path.relative(ROOT, out)}`);
