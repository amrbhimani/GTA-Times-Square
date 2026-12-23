// The bake's inputs, loaded the way the game loads them (src/main.js): the city level, its ground,
// and the island map.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { level as source, surfaceAt, groundY as flatY } from '../../src/data/city.js';
import { expand } from '../../src/data/manhattan.js';
import { makeGround } from '../../src/core/ground.js';
import { loadTerrain } from '../../src/core/terrain.js';
import { cityOccluders, occluderBytes } from '../../src/world/occluders.js';

export const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const publicFile = (url) => path.join(ROOT, 'public', url);
const readFile = async (url) => {
  const bytes = fs.readFileSync(publicFile(url));
  return { ok: true, json: async () => JSON.parse(bytes), arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.length) };
};

export async function loadInputs() {
  const terrain = await loadTerrain(source.terrain.src, readFile);
  const base = { terrain, ...makeGround(source, terrain, surfaceAt, flatY), surfaceAt };
  const island = { ...JSON.parse(zlib.gunzipSync(fs.readFileSync(publicFile('/assets/world/manhattan.bin')))), terrain: await loadTerrain('/assets/world/terrain/manhattan.json', readFile) };
  const { level, gradeY } = expand(base, island);
  const occluders = cityOccluders(level, gradeY);
  return {
    level, gradeY, occluders,
    occluderSha256: createHash('sha256').update(occluderBytes(occluders)).digest('hex'),
  };
}
