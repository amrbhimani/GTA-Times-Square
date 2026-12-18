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
import { Quaternion, Vector3 } from 'three';
import { P, readJSON } from './lib/paths.mjs';
import { idle, stride, verticalJump, runningJump } from './lib/balance.mjs';
import { BONES, NB } from './lib/rig.mjs';
import { bakeLoop } from './lib/loop.mjs';
import { bakeMove, bakeJump, footCal, FPS } from './lib/travel.mjs';
import { kinematics, heelStrikes, measure, REFERENCE } from './lib/gait.mjs';
import { armCarriage, jumpBank, jumpArms, JUMP_FWD, JUMP_BACK, JUMP_OUT, JUMP_FORE_SIDE, JUMP_BANK_KEEP, ARM_CARRIAGE } from './lib/upper.mjs';

const { values: opt } = parseArgs({ options: { check: { type: 'boolean', default: false } } });
const recipe = readJSON(P.recipe), legacy = readJSON(P.legacy);
const lock = readJSON(P.lock);
const authoredLoco = fs.existsSync(P.authoredLoco) ? readJSON(P.authoredLoco) : null;
const LEGACY_BONES = legacy.bones.join();
if (LEGACY_BONES !== BONES.join()) throw new Error(`legacy/clips.json bones (${LEGACY_BONES}) differ from the rig's (${BONES.join()})`);

const b64 = (typed) => Buffer.from(typed.buffer, typed.byteOffset, typed.byteLength).toString('base64');
const r = (x, d) => Math.round(x * 10 ** d) / 10 ** d;

// the pose tracks every kind shares: quaternions x 32767, hips in mm, contact bits
function encodePose(c, src) {
  const q = new Int16Array(c.n * NB * 4), p = new Int16Array(c.n * 3);
  c.frames.forEach((f, k) => {
    f.q.forEach((x, b) => { const o = (k * NB + b) * 4; q[o] = Math.round(x.x * 32767); q[o + 1] = Math.round(x.y * 32767); q[o + 2] = Math.round(x.z * 32767); q[o + 3] = Math.round(x.w * 32767); });
    p[k * 3] = Math.round(f.hips.x * 1000); p[k * 3 + 1] = Math.round(f.hips.y * 1000); p[k * 3 + 2] = Math.round(f.hips.z * 1000);
  });
  return { kind: c.kind, n: c.n, dur: r(c.dur, 4), q: b64(q), p: b64(p), c: b64(Uint8Array.from(c.contacts)), src };
}
const encodeLoop = (c, src) => ({ ...encodePose(c, src), speed: r(c.speed, 3), rStrike: r(c.rStrike, 3) });
// the root of a travelling clip: [x mm, z mm, yaw 1e-4 rad] per frame, as the legacy clips have it (these travel straight: x and yaw are 0)
function encodeRoot(c) {
  const root = new Int16Array(c.n * 3);
  c.rootZ.forEach((z, k) => { root[k * 3 + 1] = Math.round(z * 1000); });
  return b64(root);
}
const encodeMove = (c, src) => ({ ...encodePose(c, src), root: encodeRoot(c), phase: c.phase.map((x) => r(x, 3)), speedCurve: c.speed.map((x) => r(x, 2)), turn: 0 });
const encodeJump = (c, src) => ({ ...encodePose(c, src), root: encodeRoot(c), speedCurve: c.speed.map((x) => r(x, 2)), take: c.take, land: c.land, tuck: c.tuck.map((x) => r(x, 2)) });

const clips = {}, report = [], moves = [], jumps = [], arms = [];
// the upper-body treatment recipe.json names for a clip (lib/upper.mjs), applied to its finished frames
const UPPER = ['carriage', 'jump'];
function shapeUpper(e, c) {
  if (e.upper === undefined) return;
  if (!UPPER.includes(e.upper)) throw new Error(`${e.name}: upper "${e.upper}" is not a treatment (${UPPER.join(', ')})`);
  if (e.upper === 'jump' && e.kind !== 'jump') throw new Error(`${e.name}: upper "jump" is for jump clips`);
  if (e.upper === 'carriage' && e.kind === 'jump') throw new Error(`${e.name}: upper "carriage" is for loops, starts and stops`);
  arms.push({ name: e.name, kind: e.upper, ...(e.upper === 'carriage' ? armCarriage(c.frames, e.kind === 'loop', FPS) : { bank: jumpBank(c.frames), jump: jumpArms(c.frames, e.name, FPS) }) });
}
for (const e of recipe.clips) {
  if (clips[e.name]) throw new Error(`recipe.json lists ${e.name} twice`);
  if (e.authored) {
    const src = 'Authored on the lead rig (tools/mocap/lib/balance.mjs)';
    if (e.name === 'idle') clips[e.name] = encodePose(idle(FPS), src);
    else if (e.name === 'jump_stand') clips[e.name] = encodeJump(verticalJump(), src);
    else if (e.name === 'jump_run' || e.name === 'jump_run_m') clips[e.name] = encodeJump(runningJump(e.mirror), src);
    else throw new Error('Unknown authored track ' + e.name);
    const clip = clips[e.name];
    if (clip.kind === 'jump') {
      const flight = (clip.land - clip.take) * clip.dur / (clip.n - 1);
      console.log(`  ${e.name} (authored)  takeoff ${clip.take}  landing ${clip.land}  flight ${flight.toFixed(3)} s  sole lift ${Math.max(...clip.tuck).toFixed(2)} m`);
    }
    continue;
  }
  if (e.legacy) {
    if (!legacy.clips[e.name]) throw new Error(`recipe.json takes ${e.name} from legacy/clips.json, which has no such clip`);
    clips[e.name] = legacy.clips[e.name];
    continue;
  }
  if (e.blender) {
    if (!authoredLoco?.clips?.[e.name]) throw new Error(`recipe.json takes ${e.name} from authored_loco.json; run pnpm loco:anim`);
    const bc = authoredLoco.clips[e.name], src = 'Authored in Blender 5.3 (tools/mocap/blender_locomotion.py)';
    const frames = [];
    for (let k = 0; k < bc.n; k++) {
      const q = [];
      for (let b = 0; b < NB; b++) { const v = bc.q[k * NB + b]; q.push(new Quaternion(v[0], v[1], v[2], v[3])); }
      frames.push({ q, hips: new Vector3(bc.p[k][0], bc.p[k][1], bc.p[k][2]) });
    }
    if (bc.kind === 'move') {
      const c = { name: e.name, kind: 'move', n: bc.n, dur: bc.dur, frames, contacts: bc.c, rootZ: bc.rootZ, speed: bc.speedCurve, phase: bc.phase };
      clips[e.name] = encodeMove(c, src); moves.push({ src, ...c });
    } else {
      const c = { name: e.name, kind: 'loop', n: bc.n, dur: bc.dur, speed: bc.speed, rStrike: bc.rStrike, frames, contacts: bc.c };
      clips[e.name] = encodeLoop(c, src);
      const K = kinematics(c.frames.concat(c.frames));
      const hs = [0, 1].map((s) => { const f = heelStrikes(K, s, c.n / 2).find((i) => i <= c.n); return f != null ? f % c.n : 0; });
      report.push({ name: e.name, src, contacts: c.contacts, footFix: null, seamDeg: 0, ...measure(K, 0, c.n, c.n / c.dur, c.speed, hs) });
    }
    continue;
  }
  for (const trial of [e.trial, e.feet && e.feet.trial].filter(Boolean)) {
    for (const f of [`${trial.split('_')[0]}/${trial.split('_')[0]}.asf`, `${trial.split('_')[0]}/${trial}.amc`]) {
      if (!lock.files[f]) throw new Error(`${e.name}: ${f} is not pinned in lock.json; add ${trial} to sources.json and run pnpm mocap:fetch -- --update`);
    }
  }
  const src = `CMU ${e.trial} frames ${e.from}-${e.to} at 120 Hz${e.mirror ? ', mirrored' : ''}`;
  if (e.kind === 'move') { const c = bakeMove(e); shapeUpper(e, c); if (!e.rawUpper) stride(c); clips[e.name] = encodeMove(c, src); moves.push({ src, ...c }); continue; }
  if (e.kind === 'jump') { const c = bakeJump(e); shapeUpper(e, c); clips[e.name] = encodeJump(c, src); jumps.push({ src, ...c }); continue; }
  if (e.kind !== 'loop') throw new Error(`${e.name}: kind ${e.kind} is not baked (loop, move, jump); take it from legacy/clips.json`);
  const c = bakeLoop(e, e.feet ? footCal(e.feet) : null);
  shapeUpper(e, c);
  stride(c);
  clips[e.name] = encodeLoop(c, src);
  const K = kinematics(c.frames.concat(c.frames));
  const hs = [0, 1].map((s) => heelStrikes(K, s, c.n / 2).find((i) => i < c.n));
  report.push({ name: e.name, src, contacts: c.contacts, footFix: c.footFix, seamDeg: c.seamDeg, ...measure(K, 0, c.n, c.n / c.dur, c.speed, hs) });
}
for (const name of Object.keys(legacy.clips)) if (!clips[name]) throw new Error(`legacy/clips.json has ${name}, which recipe.json does not list`);

const out = JSON.stringify({ source: 'Original rig animation and CMU Graphics Lab Motion Capture Database, http://mocap.cs.cmu.edu/ (retargeted by tools/mocap/bake.mjs)', fps: legacy.fps, bones: BONES, clips });
const hash = (s) => crypto.createHash('sha256').update(s).digest('hex').slice(0, 12);

console.log('baked loops (gait measures; reference: ' + Object.entries(REFERENCE).map(([k, [a, b]]) => `${k} ${a}-${b}`).join(', ') + ')');
for (const m of report) {
  const planted = (bit) => m.contacts.filter((c) => c & bit).length / m.contacts.length * 100;
  console.log(`  ${m.name.padEnd(10)} ${m.src}`);
  console.log(`    ${m.speed.toFixed(2)} m/s  ${m.cadence.toFixed(0)} steps/min  step ${m.step.toFixed(2)} m  knee at heel strike ${m.kneeHS.toFixed(1)}  knee peak ${m.kneePeak.toFixed(1)}  mid-stance knee ${m.kneeMidStance.toFixed(1)}`);
  console.log(`    thigh arc ${m.thighArc.toFixed(1)} (forward peak ${m.thighPeak.toFixed(1)})  arm arc ${m.armArc.toFixed(1)}  hips rise ${m.hipRise.toFixed(1)} cm  pelvis list ${m.list.toFixed(1)}  planted L ${planted(1).toFixed(0)} % R ${planted(2).toFixed(0)} %`);
    if (m.footFix) {
    const ff = m.footFix.map((f) => `${f.footPitch.toFixed(1)}/${f.toePitch.toFixed(1)}`).join(', R ');
    console.log(`    feet levelled at mid-stance from pitch (foot/toes) L ${ff} deg; roll kept L ${m.footFix[0].footRoll.toFixed(1)} R ${m.footFix[1].footRoll.toFixed(1)}  seam ${m.seamDeg.toFixed(1)} deg`);
  } else console.log(`    feet calibrated on the subject standing  seam ${m.seamDeg.toFixed(1)} deg`);
}
const planted = (c, bit) => (c.contacts.filter((x) => x & bit).length / c.n * 100).toFixed(0);
if (moves.length) console.log('baked starts and stops (the root: distance covered, the speed at each end, the hardest change of speed over 0.25 s)');
for (const m of moves) {
  const w = Math.round(0.25 * FPS);
  let acc = 0; for (let k = 0; k + w < m.n; k++) { const a = (m.speed[k + w] - m.speed[k]) / 0.25; if (Math.abs(a) > Math.abs(acc)) acc = a; }
  console.log(`  ${m.name.padEnd(10)} ${m.src}`);
  console.log(`    ${m.dur.toFixed(2)} s  ${m.rootZ[m.n - 1].toFixed(2)} m  ${m.speed[0].toFixed(2)} -> ${m.speed[m.n - 1].toFixed(2)} m/s (peak ${Math.max(...m.speed).toFixed(2)})  hardest ${acc.toFixed(1)} m/s2  stepping ${m.phase.filter((x) => x >= 0).length} of ${m.n} frames  planted L ${planted(m, 1)} % R ${planted(m, 2)} %  hips off the root ${Math.max(...m.frames.map((f) => Math.abs(f.hips.z))).toFixed(2)} m at most`);
}
if (jumps.length) console.log('baked jumps (what Player takes its jump from: the flight is free fall at 9.81 m/s2 for the capture\'s own time in the air)');
for (const j of jumps) {
  console.log(`  ${j.name.padEnd(10)} ${j.src}`);
  console.log(`    gather ${(j.take / FPS).toFixed(3)} s over ${j.rootZ[j.take].toFixed(2)} m  flight ${j.flight.toFixed(3)} s (rise ${j.apex.toFixed(2)} m, lift-off ${(9.81 * j.flight / 2).toFixed(2)} m/s, ${j.travel.toFixed(2)} m at ${(j.travel / j.flight).toFixed(2)} m/s)  landing ${((j.n - 1 - j.land) / FPS).toFixed(3)} s over ${(j.rootZ[j.n - 1] - j.rootZ[j.land]).toFixed(2)} m  run-in ${j.runIn.toFixed(2)} m/s  soles clear ${Math.max(...j.tuck).toFixed(2)} m above the arc at most`);
  console.log(`    feet leave at frames L ${j.footOff[0]} R ${j.footOff[1]} (take-off ${j.take}), land at L ${j.footOn[0]} R ${j.footOn[1]} (landing ${j.land})  hips ${j.frames[0].hips.y.toFixed(2)} > ${Math.min(...j.frames.slice(0, j.take).map((f) => f.hips.y)).toFixed(2)} > ${j.frames[j.take].hips.y.toFixed(2)} at take-off, ${j.frames[j.land].hips.y.toFixed(2)} at landing > ${Math.min(...j.frames.slice(j.land).map((f) => f.hips.y)).toFixed(2)} > ${j.frames[j.n - 1].hips.y.toFixed(2)}`);
}
if (arms.length) console.log(`upper-body treatments (lib/upper.mjs): carriage = upper arm out from straight down seen from behind, set to ${(ARM_CARRIAGE * 180 / Math.PI).toFixed(0)} deg; jump = chest lean x ${JUMP_BANK_KEEP}, arms raised ahead/behind/out eased into ${JUMP_FWD[1]}/${JUMP_BACK[1]}/${JUMP_OUT[1]} deg (knees ${JUMP_FWD[0]}/${JUMP_BACK[0]}/${JUMP_OUT[0]}), forearms pointing sideways raised at most ${JUMP_FORE_SIDE[1]} (knee ${JUMP_FORE_SIDE[0]})`);
for (const a of arms) {
  if (a.kind === 'carriage') console.log(`  ${a.name.padEnd(10)} carriage L ${a.before[0].toFixed(1)} R ${a.before[1].toFixed(1)} -> L ${a.after[0].toFixed(1)} R ${a.after[1].toFixed(1)} deg`);
  else console.log(`  ${a.name.padEnd(10)} chest lean at most ${a.bank.before.toFixed(0)} -> ${a.bank.after.toFixed(0)} deg, arms highest raised L ${a.jump[0].raise[0].toFixed(0)} R ${a.jump[1].raise[0].toFixed(0)} -> L ${a.jump[0].raise[1].toFixed(0)} R ${a.jump[1].raise[1].toFixed(0)} deg, furthest out L ${a.jump[0].out[0].toFixed(0)} R ${a.jump[1].out[0].toFixed(0)} -> L ${a.jump[0].out[1].toFixed(0)} R ${a.jump[1].out[1].toFixed(0)} deg, sideways forearms raised L ${a.jump[0].fore[0].toFixed(0)} R ${a.jump[1].fore[0].toFixed(0)} -> L ${a.jump[0].fore[1].toFixed(0)} R ${a.jump[1].fore[1].toFixed(0)} deg`);
}
if (opt.check) {
  const cur = fs.readFileSync(P.out, 'utf8');
  if (cur !== out + '\n') { console.error(`clips.json (${hash(cur)}) is not what the bake makes (${hash(out + '\n')}); run pnpm mocap:bake`); process.exit(1); }
  console.log(`clips.json matches the bake (${hash(cur)})`);
} else {
  fs.writeFileSync(P.out, out + '\n');
  console.log(`wrote ${P.out.replace(/.*\/src\//, 'src/')} (${Object.keys(clips).length} clips, ${(out.length / 1024).toFixed(0)} KB, ${hash(out + '\n')})`);
}
