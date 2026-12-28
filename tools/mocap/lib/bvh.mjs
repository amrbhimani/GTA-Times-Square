// The 100STYLE recordings (BVH, one actor in an Xsens suit): parsing, forward kinematics, and what lib/retarget.mjs needs
// to know of the skeleton. Its rest pose is a man standing in a T-pose, soles flat, facing +Z with +X on his left, so a
// bone of the rig takes the world rotation of the recording's bone as it is; only the arms, which hang in the rig's rest
// pose and are held out in the recording's, are turned by the angle between the two.
import * as THREE from 'three';
import { BONES, LOCAL, CHILD } from './rig.mjs';

const D2R = Math.PI / 180, CM = 0.01;
export const STYLE_FPS = 60;

// rig bone -> recording's bone (Chest3 folds into Chest4, which carries the shoulders)
const MAP = { hips: 'Hips', spine1: 'Chest', spine2: 'Chest2', spine3: 'Chest4', neck: 'Neck', head: 'Head' };
for (const [n, side] of [['L', 'Left'], ['R', 'Right']]) {
  Object.assign(MAP, { ['clav' + n]: side + 'Collar', ['upperarm' + n]: side + 'Shoulder', ['forearm' + n]: side + 'Elbow', ['hand' + n]: side + 'Wrist',
    ['thigh' + n]: side + 'Hip', ['shin' + n]: side + 'Knee', ['foot' + n]: side + 'Ankle', ['toe' + n]: side + 'Toe' });
}
const ORDER = 'Yrotation Xrotation Zrotation';

// -> { skel, frames }: skel stands in for lib/acclaim.mjs's skeleton (fk, map, align, leg); frames are the rows of numbers
export function parseBVH(text, name) {
  const lines = text.split(/\r?\n/).map((l) => l.trim()), joints = [], stack = [];
  let i = 0, channels = 0;
  for (; lines[i] !== 'MOTION'; i++) {
    if (i >= lines.length) throw new Error(`${name}: no MOTION section`);
    const tok = lines[i].split(/\s+/), top = joints[stack[stack.length - 1]];
    if (tok[0] === 'ROOT' || tok[0] === 'JOINT') { joints.push({ name: tok[1], parent: stack.length ? stack[stack.length - 1] : -1 }); stack.push(joints.length - 1); }
    else if (tok[0] === 'End') { joints.push({ name: `${top.name}End`, parent: stack[stack.length - 1], end: true }); stack.push(joints.length - 1); }
    else if (tok[0] === '}') stack.pop();
    else if (tok[0] === 'OFFSET') top.offset = new THREE.Vector3(+tok[1], +tok[2], +tok[3]).multiplyScalar(CM);
    else if (tok[0] === 'CHANNELS') {
      const want = top.parent < 0 ? `Xposition Yposition Zposition ${ORDER}` : ORDER, got = tok.slice(2).join(' ');
      if (got !== want) throw new Error(`${name}: ${top.name} has channels ${got} (only ${want} is handled)`);
      top.at = channels + (top.parent < 0 ? 3 : 0); channels += +tok[1];
    }
  }
  const count = +lines[i + 1].split(/\s+/)[1], step = +lines[i + 2].split(/\s+/)[2];
  if (Math.abs(step * STYLE_FPS - 1) > 1e-3) throw new Error(`${name}: frame time ${step} (expected 1/${STYLE_FPS} s)`);
  const frames = lines.slice(i + 3).filter(Boolean).map((l) => Float64Array.from(l.split(/\s+/), Number));
  if (frames.length !== count || frames.some((f) => f.length !== channels)) throw new Error(`${name}: expected ${count} frames of ${channels} numbers, got ${frames.length}`);

  const by = Object.fromEntries(joints.map((j, k) => [j.name, k]));
  for (const b of BONES) if (by[MAP[b]] === undefined) throw new Error(`${name} has no joint ${MAP[b]} (for rig bone ${b})`);
  const len = (n) => joints[by[n]].offset.length();
  const skel = {
    map: MAP,
    leg: (len('LeftKnee') + len('LeftAnkle') + len('RightKnee') + len('RightAnkle')) / 2,
    align: BONES.map((b, r) => (/^(upperarm|forearm|hand)/.test(b)
      ? new THREE.Quaternion().setFromUnitVectors(b.startsWith('hand') ? new THREE.Vector3(0, -1, 0) : LOCAL[CHILD[r]].clone().normalize(), new THREE.Vector3(b.endsWith('L') ? 1 : -1, 0, 0))
      : new THREE.Quaternion())),
    fk(v) {
      const q = [], p = [];
      joints.forEach((j, k) => {
        if (j.parent < 0) { p[k] = new THREE.Vector3(v[0], v[1], v[2]).multiplyScalar(CM); } else p[k] = j.offset.clone().applyQuaternion(q[j.parent]).add(p[j.parent]);
        const l = j.end ? new THREE.Quaternion() : new THREE.Quaternion().setFromEuler(new THREE.Euler(v[j.at + 1] * D2R, v[j.at] * D2R, v[j.at + 2] * D2R, 'YXZ'));
        q[k] = j.parent < 0 ? l : q[j.parent].clone().multiply(l);
      });
      const out = Object.fromEntries(BONES.map((b) => { const k = by[MAP[b]]; return [MAP[b], { q: q[k], start: p[k], end: p[k].clone() }]; }));
      // the points lib/acclaim.mjs names, for the code that reads them of either source
      const point = (k) => ({ q: q[k], start: p[k], end: p[k].clone() });
      return Object.assign(out, { root: point(by.Hips), lhipjoint: point(by.LeftHip), rhipjoint: point(by.RightHip), ltibia: point(by.LeftAnkle), rtibia: point(by.RightAnkle) });
    },
  };
  return { skel, frames };
}
