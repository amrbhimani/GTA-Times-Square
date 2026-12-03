#!/usr/bin/env node
// Bake stage of the mocap pipeline (tools/mocap/README.md): reads the pinned CMU files in tools/mocap/cache (pnpm
// mocap:fetch), retargets the trials recipe.json names to the game's rig and writes src/characters/mocap/clips.json, the
// clips the browser game decodes (src/characters/mocap/index.js) and pnpm godot:export turns into
// godot/data/characters/mocap.json. Prints each baked loop's gait measures against the reference values (lib/gait.mjs).
//
//   pnpm mocap:bake            write clips.json
//   pnpm mocap:bake -- --check exit 1 if clips.json is not what the bake makes (it must never be edited by hand)
import fs from 'node:fs';
import crypto from 'node:crypto';
import { parseArgs } from 'node:util';
import { P, readJSON } from './lib/paths.mjs';
import { BONES, NB } from './lib/rig.mjs';
import { bakeLoop } from './lib/loop.mjs';
import { kinematics, heelStrikes, measure, REFERENCE } from './lib/gait.mjs';

const { values: opt } = parseArgs({ options: { check: { type: 'boolean', default: false } } });
const recipe = readJSON(P.recipe), legacy = readJSON(P.legacy);
const lock = readJSON(P.lock);
const LEGACY_BONES = legacy.bones.join();
if (LEGACY_BONES !== BONES.join()) throw new Error(`legacy/clips.json bones (${LEGACY_BONES}) differ from the rig's (${BONES.join()})`);

const b64 = (typed) => Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength).toString('base64');
const r = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

function encodeLoop(c, src) {
  const q = new Int16Array(c.n * NB * 4), p = new Int16Array(c.n * 3);
  c.frames.forEach((f, k) => {
    f.q.forEach((x, b) => { const o = (k * NB + b) * 4; q[o] = Math.round(x.x * 32767); q[o + 1] = Math.round(x.y * 32767); q[o + 2] = Math.round(x.z * 32767); q[o + 3] = Math.round(x.w * 32767); });
    p[k * 3] = Math.round(f.hips.x * 1000); p[k * 3 + 1] = Math.round(f.hips.y * 1000); p[k * 3 + 2] = Math.round(f.hips.z * 1000);
  });
  return { kind: 'loop', n: c.n, dur: r(c.dur, 4), q: b64(q), p: b64(p), c: b64(Uint8Array.from(c.contacts)), src, speed: r(c.speed, 3), rStrike: r(c.rStrike, 3) };
}

const clips = {}, report = [];
for (const e of recipe.clips) {
  if (clips[e.name]) throw new Error(`recipe.json lists ${e.name} twice`);
  if (e.legacy) {
    if (!legacy.clips[e.name]) throw new Error(`recipe.json takes ${e.name} from legacy/clips.json, which has no such clip`);
    clips[e.name] = legacy.clips[e.name];
    continue;
  }
  if (e.kind !== 'loop') throw new Error(`${e.name}: kind ${e.kind} is not baked yet (only loop); take it from legacy/clips.json`);
  for (const f of [`${e.trial.split('_')[0]}/${e.trial.split('_')[0]}.asf`, `${e.trial.split('_')[0]}/${e.trial}.amc`]) {
    if (!lock.files[f]) throw new Error(`${e.name}: ${f} is not pinned in lock.json; add ${e.trial} to sources.json and run pnpm mocap:fetch -- --update`);
  }
  const c = bakeLoop(e);
  const src = `CMU ${e.trial} frames ${e.from}-${e.to} at 120 Hz${e.mirror ? ', mirrored' : ''}`;
  clips[e.name] = encodeLoop(c, src);
  const K = kinematics(c.frames.concat(c.frames));
  const hs = [0, 1].map((s) => heelStrikes(K, s, c.n / 2).find((i) => i < c.n));
  report.push({ name: e.name, src, contacts: c.contacts, footFix: c.footFix, seamDeg: c.seamDeg, ...measure(K, 0, c.n, c.n / c.dur, c.speed, hs) });
}
for (const name of Object.keys(legacy.clips)) if (!clips[name]) throw new Error(`legacy/clips.json has ${name}, which recipe.json does not list`);

const out = JSON.stringify({ source: 'CMU Graphics Lab Motion Capture Database, http://mocap.cs.cmu.edu/ (retargeted by tools/mocap/bake.mjs)', fps: legacy.fps, bones: BONES, clips });
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);

console.log('baked loops (gait measures; reference: ' + Object.entries(REFERENCE).map(([k, [a, b]]) => `${k} ${a}-${b}`).join(', ') + ')');
for (const m of report) {
  const planted = (bit) => m.contacts.filter((c) => c & bit).length / m.contacts.length * 100;
  console.log(`  ${m.name.padEnd(10)} ${m.src}`);
  console.log(`    ${m.speed.toFixed(2)} m/s  ${m.cadence.toFixed(0)} steps/min  step ${m.step.toFixed(2)} m  knee at heel strike ${m.kneeHS.toFixed(1)}  knee peak ${m.kneePeak.toFixed(1)}  mid-stance knee ${m.kneeMidStance.toFixed(1)}`);
  console.log(`    thigh arc ${m.thighArc.toFixed(1)} (forward peak ${m.thighPeak.toFixed(1)})  arm arc ${m.armArc.toFixed(1)}  hips rise ${m.hipRise.toFixed(1)} cm  pelvis list ${m.list.toFixed(1)}  planted L ${planted(1).toFixed(0)} % R ${planted(2).toFixed(0)} %`);
  const ff = m.footFix.map((f) => `${f.footPitch.toFixed(1)}/${f.toePitch.toFixed(1)}`).join(', R ');
  console.log(`    feet levelled at mid-stance from pitch (foot/toes) L ${ff} deg; roll kept L ${m.footFix[0].footRoll.toFixed(1)} R ${m.footFix[1].footRoll.toFixed(1)}  seam ${m.seamDeg.toFixed(1)} deg`);
}
if (opt.check) {
  const cur = fs.readFileSync(P.out, 'utf8');
  if (cur !== out + '\n') { console.error(`clips.json (${hash(cur)}) is not what the bake makes (${hash(out + '\n')}); run pnpm mocap:bake`); process.exit(1); }
  console.log(`clips.json matches the bake (${hash(cur)})`);
} else {
  fs.writeFileSync(P.out, out + '\n');
  console.log(`wrote ${P.out.replace(/.*\/src\//, 'src/')} (${Object.keys(clips).length} clips, ${(out.length / 1024).toFixed(0)} KB, ${hash(out + '\n')})`);
}
