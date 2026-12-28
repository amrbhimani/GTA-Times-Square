#!/usr/bin/env node
// Bakes the crowd's clips (npc_recipe.json) onto the game's rig: src/characters/mocap/npc_clips.json, decoded like
// clips.json by src/characters/mocap/index.js. The lead's clips and the running loops stay in clips.json (bake.mjs).
//   pnpm mocap:npc [-- --check]
import fs from 'node:fs';
import path from 'node:path';
import * as THREE from 'three';
import { P, ROOT, readJSON } from './lib/paths.mjs';
import { BONES, NB, PARENT, REST, LOCAL, CHILD, IDX, poseFK } from './lib/rig.mjs';
import { bakeLoop, mirror, soleHeight } from './lib/loop.mjs';
import { standing, FPS } from './lib/travel.mjs';
import { setPosture } from './lib/posture.mjs';
import { readGlb } from '../meshopt/build.mjs';

const recipe = readJSON(path.join(ROOT, 'tools/mocap/npc_recipe.json')), OUT = path.join(ROOT, 'src/characters/mocap/npc_clips.json');
const r = (x, d) => Math.round(x * 10 ** d) / 10 ** d, b64 = (a) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
const Q = THREE.Quaternion, V = THREE.Vector3, Y = new V(0, 1, 0);
const ACT_STEP = 2, SEAM = 0.7;   // acts are kept at half the rate; s over which a standing clip's end is eased into its start

function encode(c, src) {
  const q = new Int16Array(c.n * NB * 4), p = new Int16Array(c.n * 3);
  let prev = null;
  c.frames.forEach((f, k) => {
    f.q.forEach((x, b) => { const s = prev && x.dot(prev[b]) < 0 ? -1 : 1, o = (k * NB + b) * 4; if (s < 0) x.set(-x.x, -x.y, -x.z, -x.w); q[o] = Math.round(x.x * 32767); q[o + 1] = Math.round(x.y * 32767); q[o + 2] = Math.round(x.z * 32767); q[o + 3] = Math.round(x.w * 32767); });
    prev = f.q; p[k * 3] = Math.round(f.hips.x * 1000); p[k * 3 + 1] = Math.round(f.hips.y * 1000); p[k * 3 + 2] = Math.round(f.hips.z * 1000);
  });
  return { kind: c.kind, n: c.n, dur: r(c.dur, 4), q: b64(q), p: b64(p), c: b64(Uint8Array.from(c.contacts)), ...(c.speed ? { speed: r(c.speed, 3), rStrike: r(c.rStrike, 3) } : {}), src };
}

// The recorded legs lean back from the hips (the pelvis is levelled by setPosture) and the weight wanders further than a
// clip on the spot can follow: each leg is swung from the hip until the ankles are where a standing body has them, `apart` m
// from each other on average.
const HIPS_AHEAD = 0.035, SWAY = 0.045, SWAY_Z = 0.015;   // m: hips ahead of the ankles, and how far either way they may move
function balance(frames, apart) {
  const soft = (x, k) => k * Math.tanh(x / k);
  const P0 = frames.map((f) => poseFK(f.q, f.hips)), wide = P0.reduce((a, { Pos }) => a + Pos[IDX.footL].x - Pos[IDX.footR].x, 0) / frames.length;
  frames.forEach((f, i) => {
    const { G, Pos } = P0[i], dx = f.hips.x - (Pos[IDX.footL].x + Pos[IDX.footR].x) / 2, dz = f.hips.z - (Pos[IDX.footL].z + Pos[IDX.footR].z) / 2 - HIPS_AHEAD;
    for (const [n, sg] of [['L', 1], ['R', -1]]) {
      const t = IDX['thigh' + n], k = IDX['shin' + n], a = IDX['foot' + n], leg = Pos[a].clone().sub(Pos[t]), to = leg.clone().add(new V(dx - soft(dx, SWAY) + sg * (apart - wide) / 2, 0, dz - soft(dz, SWAY_Z)));
      const thigh = new Q().setFromUnitVectors(leg.normalize(), to.normalize()).multiply(G[t]);
      f.q[t].copy(G[0]).invert().multiply(thigh); f.q[a].copy(thigh.multiply(f.q[k])).invert().multiply(G[a]);   // (the feet keep their own angle to the ground)
    }
  });
}

// a stretch of somebody waiting, turned to face +Z on average, its end eased into its start so it loops
function stand(e) {
  const frames = standing(e); if (e.mirror) mirror(frames);
  const n0 = frames.length, w = Math.round(SEAM * FPS), n = n0 - w;
  const fw = new V(); for (const f of frames) fw.add(new V(0, 0, 1).applyQuaternion(f.q[0]).setY(0).normalize());
  const turn = new Q().setFromAxisAngle(Y, -Math.atan2(fw.x, fw.z)), mid = new V(); for (const f of frames) mid.add(f.hips); mid.multiplyScalar(1 / n0).setY(0);
  for (const f of frames) { f.q[0].premultiply(turn); f.hips.sub(mid).applyQuaternion(turn); }
  const out = frames.slice(0, n).map((f, k) => {
    if (k >= w) return f;
    const u = k / w, s = u * u * (3 - 2 * u), g = frames[n + k];   // the first frames fade in from the ones past the end
    return { q: f.q.map((x, b) => g.q[b].clone().slerp(x, s)), hips: g.hips.clone().lerp(f.hips, s) };
  });
  const c = { kind: 'idle', n, dur: n / FPS, frames: out, contacts: new Array(n).fill(3), speed: 0 };
  setPosture(c, { cyclic: true, fps: FPS }); balance(out, e.apart);
  // both soles on the ground on average
  let s = 0; for (const f of out) { const { G, Pos } = poseFK(f.q, f.hips); s += (soleHeight(G, Pos, 0) + soleHeight(G, Pos, 1)) / 2; }
  for (const f of out) f.hips.y -= s / n;
  return c;
}

// ---- a glTF clip, retargeted by world rotation: a pack bone's turn from its rest, taken onto the rig's rest ----
const UE = { hips: 'pelvis', spine1: 'spine_01', spine2: 'spine_02', spine3: 'spine_03', neck: 'neck_01', head: 'Head' };
for (const [n, s] of [['L', 'l'], ['R', 'r']]) Object.assign(UE, { ['clav' + n]: 'clavicle_' + s, ['upperarm' + n]: 'upperarm_' + s, ['forearm' + n]: 'lowerarm_' + s, ['hand' + n]: 'hand_' + s, ['thigh' + n]: 'thigh_' + s, ['shin' + n]: 'calf_' + s, ['foot' + n]: 'foot_' + s, ['toe' + n]: 'ball_' + s });
const packs = {};
function pack(name) {
  if (packs[name]) return packs[name];
  const { json, bin } = readGlb(fs.readFileSync(path.join(ROOT, 'public/assets/characters/anim', name + '.glb')));
  const acc = (i) => { const a = json.accessors[i], v = json.bufferViews[a.bufferView], n = { SCALAR: 1, VEC3: 3, VEC4: 4 }[a.type]; if (a.componentType !== 5126 || (v.byteStride && v.byteStride !== n * 4)) throw new Error(name + ': expected packed float accessors'); const o = (v.byteOffset || 0) + (a.byteOffset || 0); return new Float32Array(bin.buffer.slice(bin.byteOffset + o, bin.byteOffset + o + a.count * n * 4)); };
  const parent = json.nodes.map(() => -1); json.nodes.forEach((x, i) => (x.children || []).forEach((c) => { parent[c] = i; }));
  return (packs[name] = { json, acc, parent });
}
function world(P0, local) {
  const G = [], T = [];
  const go = (i) => { if (G[i]) return; const p = P0.parent[i], l = local(i); if (p < 0) { G[i] = l.q.clone(); T[i] = l.t.clone(); return; } go(p); G[i] = G[p].clone().multiply(l.q); T[i] = l.t.clone().applyQuaternion(G[p]).add(T[p]); };
  P0.json.nodes.forEach((_, i) => go(i)); return { G, T };
}
function act(e) {
  const P0 = pack(e.pack), { json, acc } = P0, a = json.animations.find((x) => x.name === e.clip); if (!a) throw new Error(`${e.pack} has no clip ${e.clip}`);
  const at = Object.fromEntries(BONES.map((b) => [b, json.nodes.findIndex((x) => x.name === UE[b])])); for (const b of BONES) if (at[b] < 0) throw new Error(`${e.pack} has no bone ${UE[b]}`);
  const rest = json.nodes.map((x) => ({ q: new Q(...(x.rotation || [0, 0, 0, 1])), t: new V(...(x.translation || [0, 0, 0])) })), R = world(P0, (i) => rest[i]);
  const mid = (n) => json.nodes.findIndex((x) => x.name === 'middle_01_' + n);
  const C = BONES.map((b, i) => {
    const g = R.G[at[b]].clone(), side = b.slice(-1).toLowerCase(), kid = b.startsWith('hand') ? mid(side) : CHILD[i] >= 0 ? at[BONES[CHILD[i]]] : -1;
    if (kid < 0 || i === 0) return g;                                   // (the head, the toes and the pelvis keep their own frame)
    const to = b.startsWith('hand') ? new V(0, -1, 0) : LOCAL[CHILD[i]].clone().normalize();
    return new Q().setFromUnitVectors(R.T[kid].clone().sub(R.T[at[b]]).normalize(), to).multiply(g);
  }).map((q) => q.invert());
  const ch = new Map(); for (const c of a.channels) { const s = a.samplers[c.sampler]; ch.set(c.target.node + c.target.path, { t: acc(s.input), v: acc(s.output) }); }
  const dur = Math.max(...a.samplers.map((s) => json.accessors[s.input].max[0])), n = Math.round(dur * FPS / ACT_STEP), frames = [];
  const legs = (f) => f.T[at.thighL].distanceTo(f.T[at.shinL]) + f.T[at.shinL].distanceTo(f.T[at.footL]), k = (LOCAL[IDX.shinL].length() + LOCAL[IDX.footL].length()) / legs(R);
  for (let f = 0; f < n; f++) {
    const t = f / n * dur;
    const key = (id, w, set) => { const c = ch.get(id); if (!c) return null; let i = 0; while (i < c.t.length - 2 && c.t[i + 1] <= t) i++; const u = Math.min(1, Math.max(0, (t - c.t[i]) / (c.t[i + 1] - c.t[i] || 1))); return set(c.v.subarray(i * w, i * w + w), c.v.subarray((i + 1) * w, (i + 1) * w + w), u); };
    const F = world(P0, (i) => ({ q: key(i + 'rotation', 4, (x, y, u) => new Q(...x).slerp(new Q(...y), u)) || rest[i].q, t: key(i + 'translation', 3, (x, y, u) => new V(...x).lerp(new V(...y), u)) || rest[i].t }));
    const D = BONES.map((b, i) => F.G[at[b]].clone().multiply(C[i]).normalize());
    const q = D.map((d, i) => { return (i ? D[PARENT[i]].clone().invert().multiply(d) : d.clone()).normalize(); });
    frames.push({ q, hips: F.T[at.hips].clone().sub(R.T[at.hips]).multiplyScalar(k).add(REST[0]) });
  }
  if (e.part === 'full') { let low = 0; for (const f of frames) { const { G, Pos } = poseFK(f.q, f.hips); low += Math.min(soleHeight(G, Pos, 0), soleHeight(G, Pos, 1)); } for (const f of frames) f.hips.y -= low / n; }
  return { kind: 'idle', n, dur, frames, contacts: new Array(n).fill(3), speed: 0 };
}


const clips = {};
for (const e of recipe.walks) { const c = bakeLoop(e); setPosture(c, { cyclic: true, fps: FPS }); clips[e.name] = encode(c, `CMU ${e.trial} frames ${e.from}-${e.to} at 120 Hz`); }
for (const e of recipe.stands) clips[e.name] = encode(stand(e), `CMU ${e.trial} frames ${e.from}-${e.to} at 120 Hz`);
for (const e of recipe.acts) clips[e.name] = { ...encode(act(e), `Quaternius Universal Animation Library, ${e.pack} ${e.clip}`), part: e.part };
const text = JSON.stringify({ source: 'CMU Graphics Lab Motion Capture Database, http://mocap.cs.cmu.edu/ and Quaternius Universal Animation Library (CC0), retargeted by tools/mocap/npc.mjs', bones: BONES, clips }) + '\n';
if (process.argv.includes('--check')) { if (fs.readFileSync(OUT, 'utf8') !== text) { console.error('npc_clips.json is not what the bake makes; run pnpm mocap:npc'); process.exit(1); } console.log('npc_clips.json matches the bake'); } else { fs.writeFileSync(OUT, text); console.log(`wrote npc_clips.json (${Object.keys(clips).length} clips, ${(text.length / 1024).toFixed(0)} KB)`); }
for (const [k, c] of Object.entries(clips)) console.log(`  ${k.padEnd(13)} ${c.dur.toFixed(2)} s ${c.speed ? c.speed.toFixed(2) + ' m/s' : ''}`);
