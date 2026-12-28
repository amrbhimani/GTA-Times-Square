// Shared paths and helpers of the mocap pipeline.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ROOT = path.resolve(HERE, '../../..');
export const P = {
  sources: path.join(HERE, '..', 'sources.json'),
  lock: path.join(HERE, '..', 'lock.json'),
  recipe: path.join(HERE, '..', 'recipe.json'),
  legacy: path.join(HERE, '..', 'legacy', 'clips.json'),
  cache: path.join(HERE, '..', 'cache'),
  out: path.join(ROOT, 'src/characters/mocap/clips.json'),
};
export const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
export const stableJSON = (o) => JSON.stringify(o, null, 2) + '\n';

// a 100STYLE recording, "<Style>_<movement>" (Neutral_FW), rather than a CMU trial
export const isStyle = (trial) => /^[A-Z][A-Za-z]+_(FW|FR|ID|BW|BR|SW|SR|TR\d)$/.test(trial);

// "16_21" -> the subject's skeleton and the trial's motion, relative to the cache / the CMU base URL; "Neutral_FW" -> its BVH
export function trialFiles(trial) {
  if (isStyle(trial)) return [`100style/${trial}.bvh`];
  const m = /^(\d+)_(\d+)$/.exec(trial);
  if (!m) throw new Error(`bad CMU trial id "${trial}" (expected <subject>_<trial>, e.g. 16_21, or a 100STYLE recording, e.g. Neutral_FW)`);
  return [`${m[1]}/${m[1]}.asf`, `${m[1]}/${trial}.amc`];
}

export function cached(rel) {
  const f = path.join(P.cache, rel);
  if (!fs.existsSync(f)) throw new Error(`${rel} is not in tools/mocap/cache; run pnpm mocap:fetch`);
  return fs.readFileSync(f, 'utf8');
}
