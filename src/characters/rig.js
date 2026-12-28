// The skeleton. Every bone has identity rest rotation (axes = character axes: +X left, +Y up,
// +Z forward), so animation is plain rotations: about X = swing forward/back (negative = forward
// for a limb that hangs down), about Z = out to the side, about Y = twist.
import * as THREE from 'three';
import { fingerBoneDefs } from './fingers.js';

const side = (s, n) => [
  ['clav' + n, 'spine3', 0.03 * s, 1.455, -0.01], ['upperarm' + n, 'clav' + n, 0.19 * s, 1.445, -0.02],
  ['forearm' + n, 'upperarm' + n, 0.212 * s, 1.155, -0.025], ['hand' + n, 'forearm' + n, 0.228 * s, 0.895, 0.0],
  ['thigh' + n, 'hips', 0.092 * s, 0.93, 0], ['shin' + n, 'thigh' + n, 0.098 * s, 0.5, 0.004],
  ['foot' + n, 'shin' + n, 0.1 * s, 0.085, -0.012], ['toe' + n, 'foot' + n, 0.104 * s, 0.03, 0.115],
];
const BODY = [
  ['hips', null, 0, 0.98, 0], ['spine1', 'hips', 0, 1.07, -0.008], ['spine2', 'spine1', 0, 1.2, -0.012],
  ['spine3', 'spine2', 0, 1.34, -0.018], ['neck', 'spine3', 0, 1.495, -0.018], ['head', 'neck', 0, 1.585, -0.005],
  ...side(1, 'L'), ...side(-1, 'R'),
];
export const BONES = [
  ...BODY,
  // finger bones (only the lead's hands are skinned to them; everyone else's fingers are rigid with the hand)
  ...fingerBoneDefs(1, 'L', [0.228, 0.895, 0]), ...fingerBoneDefs(-1, 'R', [-0.228, 0.895, 0]),
];
export const BONE_INDEX = Object.fromEntries(BONES.map((b, i) => [b[0], i]));
export const REST = Object.fromEntries(BONES.map((b) => [b[0], new THREE.Vector3(b[2], b[3], b[4])]));


// fingers: false leaves out the finger bones (nobody but the lead moves theirs)
export function makeRig(fingers = true) {
  const bones = {}, list = [];
  for (const [name, parent, x, y, z] of fingers ? BONES : BODY) {
    const b = new THREE.Bone(); b.name = name;
    if (parent) { const p = REST[parent]; b.position.set(x - p.x, y - p.y, z - p.z); bones[parent].add(b); } else b.position.set(x, y, z);
    b.userData.rest = b.position.clone(); b.userData.at = new THREE.Vector3(x, y, z);   // (from the parent, and from the ground)
    bones[name] = b; list.push(b);
  }
  bones.hips.updateMatrixWorld(true);
  const skeleton = new THREE.Skeleton(list);
  return { bones, list, skeleton, root: bones.hips };
}
