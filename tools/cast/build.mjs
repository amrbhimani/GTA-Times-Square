#!/usr/bin/env node
// Builds the street crowd (tools/cast/README.md): recipe.json + the assets tools/lead/lock.json pins ->
// public/assets/characters/cast/<id>.glb and cast/manifest.json. Blender does the work (build_cast.py); this checks the
// inputs and the budgets, and copies nothing to public/ unless every person passes.
//   pnpm cast:build [--only m01,f02]   (--only rebuilds some people and keeps the rest)
//   pnpm cast:build --manifest         (only checks the people that are built and writes the manifest again)
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { BONES } from '../../src/characters/rig.js';
import { readGlb } from '../meshopt/build.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url)), ROOT = path.resolve(HERE, '../..');
const { values: opt } = parseArgs({ options: { only: { type: 'string', default: '' }, manifest: { type: 'boolean', default: false } }, allowPositionals: true });
const recipe = JSON.parse(fs.readFileSync(path.join(HERE, 'recipe.json'), 'utf8'));
const cache = path.join(ROOT, 'tools/lead/cache'), build = path.join(HERE, 'build'), out = path.join(ROOT, 'public/assets/characters/cast');
const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'tools/lead/lock.json'), 'utf8'));
const fail = (m) => { console.error('[cast] ERROR: ' + m); process.exit(1); };

for (const e of lock.inputs.filter((e) => e.unpack)) {
  const stamp = path.join(cache, 'unpacked', e.group, '.sha256');
  if (!fs.existsSync(stamp) || fs.readFileSync(stamp, 'utf8') !== e.sha256) fail(`${e.group} is not unpacked from its pinned zip; run pnpm lead:fetch`);
}
const want = recipe.people.map((p) => p.id).filter((id) => !opt.only || opt.only.split(',').includes(id));
if (!want.length) fail('no such people: ' + opt.only);
if (!opt.manifest) {
  fs.rmSync(build, { recursive: true, force: true }); fs.mkdirSync(build, { recursive: true });
  const withRig = path.join(build, 'recipe.json');
  fs.writeFileSync(withRig, JSON.stringify({ ...recipe, rig: BONES.filter((b) => !/^[ft][LR]\d/.test(b[0])) }));
  const log = path.join(build, 'blender.log');
  try {
    execFileSync(process.env.BLENDER || 'blender', ['-b', '--factory-startup', '--python-exit-code', '1', '--python', path.join(HERE, 'build_cast.py'), '--', withRig, path.join(cache, 'unpacked'), path.join(cache, 'inputs'), build, want.join(',')],
      { stdio: ['ignore', fs.openSync(log, 'w'), fs.openSync(log, 'a')] });
  } catch { fail(fs.readFileSync(log, 'utf8').split('\n').filter((l) => /ERROR|Error|File "/.test(l)).slice(-6).join('\n') || 'see ' + log); }
}

const OLD_AGE = 0.7, BULKY = 0.62;   // of MakeHuman's age and weight sliders: who walks like an old person, whose arms hang further out
const bad = [], people = [];
for (const id of want) {
  const f = path.join(opt.manifest ? out : build, id + '.glb'), P = recipe.people.find((p) => p.id === id), dye = (g) => recipe.assets[P[g]].dye; if (!fs.existsSync(f)) { bad.push(id + ': not built'); continue; }
  const bytes = fs.readFileSync(f), { json } = readGlb(bytes), tris = Object.fromEntries(json.meshes.map((m) => [m.name, json.accessors[m.primitives[0].indices].count / 3]));
  if (bytes.length > recipe.budgets.glb_bytes) bad.push(`${id}: ${bytes.length} bytes, budget ${recipe.budgets.glb_bytes}`);
  if (tris.near > recipe.budgets.tris_near) bad.push(`${id}: ${tris.near} near triangles, budget ${recipe.budgets.tris_near}`);
  if (tris.mid > recipe.budgets.tris_mid) bad.push(`${id}: ${tris.mid} mid triangles, budget ${recipe.budgets.tris_mid}`);
  // what the game has to know to dress them (src/characters/cast.js)
  people.push([id, { sex: P.sex, ...(P.role ? { role: P.role } : {}), hat: P.hat || null, old: P.age > OLD_AGE, bulky: P.weight >= BULKY || !dye('top'), fair: P.race[1] >= 0.5, deep: P.race[2] >= 0.5, dyeTop: dye('top'), dyeBottom: dye('bottom'), near: tris.near, mid: tris.mid, bytes: bytes.length }]);
}
if (bad.length) fail('\n  ' + bad.join('\n  '));
fs.mkdirSync(out, { recursive: true });
const mf = path.join(out, 'manifest.json'), old = opt.only && fs.existsSync(mf) ? JSON.parse(fs.readFileSync(mf, 'utf8')).people : {};
if (!opt.manifest) for (const [id] of people) fs.copyFileSync(path.join(build, id + '.glb'), path.join(out, id + '.glb'));
const all = { ...old, ...Object.fromEntries(people) };
fs.writeFileSync(mf, JSON.stringify({ version: 1, people: Object.fromEntries(recipe.people.filter((p) => all[p.id]).map((p) => [p.id, all[p.id]])) }, null, 1) + '\n');
console.log(`[cast] ${people.length} people, ${(people.reduce((a, [, p]) => a + p.bytes, 0) / 1e6).toFixed(1)} MB, near ${Math.max(...people.map(([, p]) => p.near))} / mid ${Math.max(...people.map(([, p]) => p.mid))} triangles at most`);
