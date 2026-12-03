// The game's skeleton as the mocap clips see it: the first 22 bones of src/characters/rig.js (every rest rotation is
// identity; character space: +X left, +Y up, +Z forward, feet on y = 0), and forward kinematics of a clip's pose.
import * as THREE from 'three';
import { BONES as RIG_BONES } from '../../../src/characters/rig.js';

export const BONES = ['hips', 'spine1', 'spine2', 'spine3', 'neck', 'head', 'clavL', 'upperarmL', 'forearmL', 'handL', 'thighL', 'shinL', 'footL', 'toeL',
  'clavR', 'upperarmR', 'forearmR', 'handR', 'thighR', 'shinR', 'footR', 'toeR'];
export const NB = BONES.length;
export const IDX = Object.fromEntries(BONES.map((b, i) => [b, i]));

const def = Object.fromEntries(RIG_BONES.map(([name, parent, x, y, z]) => [name, { name, parent, rest: new THREE.Vector3(x, y, z) }]));
BONES.forEach((b, i) => {
  const d = def[b];
  if (!d) throw new Error(`rig.js has no bone ${b}`);
  if (i > 0 && IDX[d.parent] === undefined) throw new Error(`rig bone ${b}'s parent ${d.parent} is not a mocap bone`);
  if (i > 0 && IDX[d.parent] > i) throw new Error(`rig bone ${b} comes before its parent ${d.parent}`);
});
export const PARENT = BONES.map((b) => (def[b].parent ? IDX[def[b].parent] : -1));
export const REST = BONES.map((b) => def[b].rest.clone());                                   // character space
export const LOCAL = BONES.map((b, i) => (i ? REST[i].clone().sub(REST[PARENT[i]]) : REST[i].clone()));
export const CHILD = BONES.map((_, i) => PARENT.indexOf(i));                                // first child, -1 for a leaf
export const MIRROR = BONES.map((b) => IDX[b.replace(/L$/, '#').replace(/R$/, 'L').replace(/#$/, 'R')]);

// global rotations and joint positions of one pose (q: NB local quaternions, hips: position)
export function poseFK(q, hips) {
  const G = new Array(NB), Pos = new Array(NB);
  for (let i = 0; i < NB; i++) {
    const p = PARENT[i];
    if (p < 0) { G[i] = q[i].clone(); Pos[i] = hips.clone(); continue; }
    Pos[i] = Pos[p].clone().add(LOCAL[i].clone().applyQuaternion(G[p]));
    G[i] = G[p].clone().multiply(q[i]);
  }
  return { G, Pos };
}
