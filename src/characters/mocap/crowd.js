// The crowd's clips (tools/mocap/npc.mjs): eight recorded walks, two recordings of people waiting, and gestures. The
// jog and the run are the lead's own loops.
import DATA from './npc_clips.json' with { type: 'json' };
import { CLIPS, BONES, NB, decodeClips } from './index.js';

export const NPC = decodeClips(DATA);
export const WALKS = Object.values(NPC).filter((c) => c.name.startsWith('npc_walk')).sort((a, b) => a.speed - b.speed);
export const STANDS = [CLIPS.idle, NPC.npc_stand_a, NPC.npc_stand_b];
// what somebody can be doing with the upper body, or (cower) with all of it
export const ACTS = Object.fromEntries(['talk', 'phone', 'fold', 'yes', 'no', 'cower', 'push', 'sit_talk'].map((k) => [k, { clip: NPC['npc_' + k], full: DATA.clips['npc_' + k].part === 'full' }]));
export const JOG = CLIPS.jog, RUN = CLIPS.run;
const UP = new Set(['spine1', 'spine2', 'spine3', 'neck', 'head', 'clavL', 'clavR', 'upperarmL', 'upperarmR', 'forearmL', 'forearmR', 'handL', 'handR']);
const UPPER = BONES.map((b, i) => (UP.has(b) ? i : -1)).filter((i) => i >= 0);

// a toward b by w for the trunk and arms only; `skip`: +1 leaves the left arm to what it carries, -1 the right
const ARM = { 1: new Set(['clavL', 'upperarmL', 'forearmL', 'handL'].map((n) => BONES.indexOf(n))), [-1]: new Set(['clavR', 'upperarmR', 'forearmR', 'handR'].map((n) => BONES.indexOf(n))) };
export function blendUpper(a, b, w, skip) {
  const A = a.q, B = b.q;
  for (const i of UPPER) {
    if (skip && ARM[skip].has(i)) continue;
    const o = i * 4, s = A[o] * B[o] + A[o + 1] * B[o + 1] + A[o + 2] * B[o + 2] + A[o + 3] * B[o + 3] < 0 ? -w : w, u = 1 - w;
    const X = A[o] * u + B[o] * s, Y = A[o + 1] * u + B[o + 1] * s, Z = A[o + 2] * u + B[o + 2] * s, W = A[o + 3] * u + B[o + 3] * s, l = 1 / Math.hypot(X, Y, Z, W);
    A[o] = X * l; A[o + 1] = Y * l; A[o + 2] = Z * l; A[o + 3] = W * l;
  }
}
export { NB, BONES };
