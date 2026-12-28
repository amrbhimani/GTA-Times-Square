// Retargeting a captured skeleton's motion (CMU: lib/acclaim.mjs; 100STYLE: lib/bvh.mjs, which brings its own bone map and
// alignment) to the game's rig (lib/rig.mjs) by global orientation: each rig bone takes the
// world rotation of the CMU bone it maps to, times a fixed rest alignment (the shortest rotation that turns the rig
// bone's rest direction, REST_DIR, into the CMU bone's rest direction; the CMU rest pose and the rig's share axes: +X left, +Y up,
// +Z forward). Local rotations follow as parent^-1 * global. Lengths are scaled by the ratio of the rig's leg (hip
// joint to ankle) to the CMU subject's (femur + tibia), so strides and hip heights keep their proportion to the leg.
import * as THREE from 'three';
import { fk } from './acclaim.mjs';
import { BONES, NB, PARENT, LOCAL, CHILD, IDX } from './rig.mjs';

// rig bone -> CMU bone (the CMU skeleton's upperneck folds into the neck and head, lwrist/lhand into the hand)
export const MAP = {
  hips: 'root', spine1: 'lowerback', spine2: 'upperback', spine3: 'thorax', neck: 'lowerneck', head: 'head',
  clavL: 'lclavicle', upperarmL: 'lhumerus', forearmL: 'lradius', handL: 'lhand', thighL: 'lfemur', shinL: 'ltibia', footL: 'lfoot', toeL: 'ltoes',
  clavR: 'rclavicle', upperarmR: 'rhumerus', forearmR: 'rradius', handR: 'rhand', thighR: 'rfemur', shinR: 'rtibia', footR: 'rfoot', toeR: 'rtoes',
};

// Rest direction of each rig bone for the alignment: towards its child, except where the original bake (whose clips are
// in tools/mocap/legacy) made another choice, kept so the baked loops sit with the legacy clips they blend with
// (measured against its CMU 16_21 walk: clavicles and hands agree within 1.5 degrees, neck and head within 4):
// the hands are aligned from straight down and the neck from straight up; the clavicles, head and toes take the CMU
// bone's rotation unaligned (null).
const REST_DIR = {
  handL: new THREE.Vector3(0, -1, 0), handR: new THREE.Vector3(0, -1, 0), neck: new THREE.Vector3(0, 1, 0),
  clavL: null, clavR: null, head: null, toeL: null, toeR: null,
};
function rigRestDir(i) {
  const name = BONES[i];
  if (name in REST_DIR) return REST_DIR[name] && REST_DIR[name].clone();
  if (CHILD[i] < 0) throw new Error(`rig bone ${name} has no child; give it a rest direction in REST_DIR`);
  return LOCAL[CHILD[i]].clone().normalize();
}

export function legScale(asf) {
  if (asf.leg) return (LOCAL[IDX.shinL].length() + LOCAL[IDX.footL].length()) / asf.leg;
  const b = asf.bones, cmu = (b.lfemur.length + b.ltibia.length + b.rfemur.length + b.rtibia.length) / 2 * asf.metres;
  const rig = (LOCAL[IDX.shinL].length() + LOCAL[IDX.footL].length());
  return rig / cmu;
}

// alignment per rig bone: O such that O * rigRestDir = CMU rest dir
export function alignments(asf) {
  if (asf.align) return asf.align;
  return BONES.map((b, i) => {
    const cb = asf.bones[MAP[b]];
    if (!cb) throw new Error(`CMU skeleton has no bone ${MAP[b]} (for rig bone ${b})`);
    const d = i === 0 ? null : rigRestDir(i);
    return d ? new THREE.Quaternion().setFromUnitVectors(d, cb.dir.clone().normalize()) : new THREE.Quaternion();
  });
}

// One CMU frame -> rig globals (character space of the capture: CMU world axes) and the CMU joint positions we need.
export function frameGlobals(asf, frame, O) {
  const g = asf.fk ? asf.fk(frame) : fk(asf, frame), map = asf.map || MAP;
  const G = BONES.map((b, i) => g[map[b]].q.clone().multiply(O[i]));
  const hipMid = g.lhipjoint.end.clone().add(g.rhipjoint.end).multiplyScalar(0.5);
  return { G, root: g.root.end.clone(), hipMid, g };
}

// globals -> locals (parent^-1 * global), hemisphere kept continuous with prev (if given)
export function toLocals(G, prev) {
  const q = new Array(NB);
  for (let i = 0; i < NB; i++) {
    q[i] = PARENT[i] < 0 ? G[i].clone() : G[PARENT[i]].clone().invert().multiply(G[i]);
    q[i].normalize();
    if (prev && q[i].dot(prev[i]) < 0) q[i].set(-q[i].x, -q[i].y, -q[i].z, -q[i].w);
  }
  return q;
}

// frameGlobals at a fractional CMU frame t: the neighbouring frames' rotations slerped, positions lerped
export function sampleGlobals(asf, am, t, O, cache = new Map()) {
  const get = (f) => { if (!cache.has(f)) cache.set(f, frameGlobals(asf, am[f], O)); return cache.get(f); };
  const f0 = Math.floor(t), u = t - f0;
  if (f0 < 0 || f0 >= am.length) throw new Error(`frame ${t} outside the trial (0..${am.length - 1})`);
  const A = get(f0);
  if (u < 1e-9 || f0 + 1 >= am.length) return A;
  const B = get(f0 + 1);
  return {
    G: A.G.map((g, i) => g.clone().slerp(B.G[i], u)),
    root: A.root.clone().lerp(B.root, u), hipMid: A.hipMid.clone().lerp(B.hipMid, u),
    g: Object.fromEntries(Object.keys(A.g).map((k) => [k, { q: A.g[k].q.clone().slerp(B.g[k].q, u), start: A.g[k].start.clone().lerp(B.g[k].start, u), end: A.g[k].end.clone().lerp(B.g[k].end, u) }])),
  };
}
