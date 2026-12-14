// Upper-body treatments of the bake (recipe.json "upper"; why and the measurements: tools/mocap/README.md, "Arms and
// trunk"). The arms are turned only at the shoulder; the forearm and hand keep their local rotations, so the elbow bend,
// the forearm's twist and the wrist are the capture's.
//
//   carriage  the steady part of the upper arm's angle out from the body, seen from behind, is set to ARM_CARRIAGE on
//             both sides; the swing about it is kept. CMU 09_02 (the jog) carries its right arm 11 degrees wider than
//             its left; the retarget reproduces the capture's arm directions exactly (lib/retarget.mjs), so the bake
//             corrects it. For a loop the steady part is the cycle's mean; for a start or a stop it changes as he
//             speeds up or slows, so it is a Gaussian average over CARRIAGE_SMOOTH.
//   jump      the jumps' arm arcs held to an action game's (the capture swings them overhead, 105_39, or flings them
//             out sideways, 127_25): in the chest's frame, how far the upper arm is raised from hanging is eased into a
//             ceiling that depends on which way it points: JUMP_FWD ahead, JUMP_BACK behind, JUMP_OUT to the side, and
//             in between by the square of the cosine and sine of its heading. An arm raised out to the side comes down
//             towards the side, one raised ahead comes down ahead. Below each knee the capture is untouched, so the
//             run-up, the gather and the landing's ordinary swing are as captured. First, the chest's sideways lean is
//             cut to JUMP_BANK_KEEP of the capture's, spread over the three spine bones (the hips and legs are kept).
import * as THREE from 'three';
import { IDX, poseFK } from './rig.mjs';

const DEG = Math.PI / 180;
// DESIGN: the median per-arm carriage of seven CMU runs (09_02, 127_08, 16_36, 16_45, 127_03, 143_01, 104_37; both arms,
// measured as `carriage` below, in the direction of travel): 6.0 degrees. The runners range from -1.5 to 20.1, and five of
// the seven carry one arm wider than the other by 4 degrees or more.
export const ARM_CARRIAGE = 6 * DEG;
// s, standard deviation of the average that gives a start's or a stop's steady carriage: about half a running stride
// (a stride is 0.63 s at the run clip's 189 steps/min, 0.75 s at the jog's 160), so the swing averages out
const CARRIAGE_SMOOTH = 0.3;
// DESIGN: the jump's ceilings, [knee, ceiling] in degrees of the upper arm raised from hanging along the trunk (chest
// frame), by the way it points. Each knee is above what the running clips reach that way (bake untreated, measured
// 13 Dec 2026), so a run-up or a run-out is untouched: ahead, jog 27, run 13, start_run 24; behind, run 57, start_run 59;
// within 30 degrees of sideways, jog 22, run 13 (the jog's is its wider right arm, which the carriage brings in). At the
// 60 degree ceiling ahead, with the elbow bent as the capture bends it, the fist comes to about shoulder height.
export const JUMP_FWD = [45, 60];
export const JUMP_BACK = [60, 75];
export const JUMP_OUT = [15, 22];
// DESIGN: how far a forearm pointing out to the side may be raised from hanging (chest frame), [knee, ceiling] in degrees.
// Pointing within JUMP_FORE_FREE of straight ahead (or behind) it is not held at all; from there to JUMP_FORE_HELD off it
// the knee comes down smoothly to these. A runner's forearm swings ahead and up, raised to 143 degrees but out of the
// sagittal plane by 9 at most (jog and run); the jumps' are flung out to 74 degrees
// (105_39) and 70 (127_25) and held level, and an upper arm brought down with its forearm still level out to the side read
// as the same airplane.
export const JUMP_FORE_SIDE = [30, 45];
const JUMP_FORE_FREE = 15 * DEG, JUMP_FORE_HELD = 45 * DEG;
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const JUMP_FORE_SMOOTH = 0.05;   // s, standard deviation of the average of the forearm's turn over the frames about each
// how far a forearm pointing within 30 degrees of sideways is raised from hanging (degrees; 0 if it points otherwise)
const foreRaiseOut = (c, sg) => (Math.abs(Math.cos(Math.atan2(sg * c.x, c.z))) < 0.5 ? Math.acos(Math.max(-1, Math.min(1, -c.y))) / DEG : 0);
// DESIGN: the share of the chest's sideways lean (seen from behind, in character space) a jump keeps. CMU 127_25's chest
// leans 12 to 20 degrees towards his left for the whole leap (spine3; 26 at spine2), where the same subject's run
// (127_08) swings within 7 either side; with it the leap looked like a lurch. 0.4 leaves at most 8.
export const JUMP_BANK_KEEP = 0.4;
const SPINE = [IDX.spine1, IDX.spine2, IDX.spine3];
// the most the treatment may add to the arm's turn between two frames, in degrees: more is a jump in the motion, which
// happens if a captured arm crosses straight overhead (its forward angle wraps); the bake stops rather than ship it
const JUMP_STEP = 6;

// A soft ceiling: x below `knee` is kept, above it eased (smoothly, its slope continuous) towards `max`, never reaching it.
export function softCap(x, knee, max) {
  if (!(max > knee)) throw new Error(`softCap: ceiling ${max} must be above the knee ${knee}`);
  return x <= knee ? x : knee + (max - knee) * Math.tanh((x - knee) / (max - knee));
}

const SIDES = [
  { sg: 1, up: IDX.upperarmL, fo: IDX.forearmL, parent: IDX.clavL },
  { sg: -1, up: IDX.upperarmR, fo: IDX.forearmR, parent: IDX.clavR },
];
const Z = new THREE.Vector3(0, 0, 1);

// per frame and side: the upper arm's unit direction, in character space and in the chest's (spine3) frame
function armDirs(frames) {
  return frames.map((f) => {
    const { G, Pos } = poseFK(f.q, f.hips);
    return SIDES.map((S) => {
      const u = Pos[S.fo].clone().sub(Pos[S.up]).normalize();
      return { u, chest: u.clone().applyQuaternion(G[IDX.spine3].clone().invert()), G };
    });
  });
}
// the upper arm turned by R (a rotation in character space) about the shoulder
function turnUpperArm(f, G, S, R) {
  const g = R.clone().multiply(G[S.up]);
  f.q[S.up] = G[S.parent].clone().invert().multiply(g).normalize();
}

// The carriage of one side over frames: the angle out from straight down of the summed projection of the upper arm on
// the frontal plane (+ out from the body). A sum, not a mean of angles, so a frame where the arm points nearly straight
// ahead or back, whose projection is short and its angle unsteady, counts for little.
export function carriage(dirs, side, from = 0, to = dirs.length - 1, weight = () => 1) {
  let x = 0, y = 0;
  for (let k = from; k <= to; k++) { const u = dirs[k][side].u, w = weight(k); x += w * SIDES[side].sg * u.x; y -= w * u.y; }
  return Math.atan2(x, y);
}

// `cyclic`: a loop (one correction per side); otherwise a start or stop (a correction per frame). fps: frames per second.
// Returns the carriage per side before and after, in degrees.
export function armCarriage(frames, cyclic, fps) {
  const dirs = armDirs(frames), n = frames.length, sd = CARRIAGE_SMOOTH * fps, w = Math.ceil(3 * sd);
  const before = [0, 1].map((s) => carriage(dirs, s) / DEG);
  frames.forEach((f, k) => {
    for (const s of [0, 1]) {
      const c = cyclic ? carriage(dirs, s) : carriage(dirs, s, Math.max(0, k - w), Math.min(n - 1, k + w), (j) => Math.exp(-0.5 * ((j - k) / sd) ** 2));
      // (a turn about the forward axis turns the frontal projection by exactly its angle)
      turnUpperArm(f, dirs[k][s].G, SIDES[s], new THREE.Quaternion().setFromAxisAngle(Z, SIDES[s].sg * (ARM_CARRIAGE - c)));
    }
  });
  const after = armDirs(frames);
  return { before, after: [0, 1].map((s) => carriage(after, s) / DEG) };
}

// the ceiling [knee, max] (degrees raised from hanging) for an arm whose heading about the trunk's axis is h (radians,
// 0 ahead, +-pi/2 to the side, pi behind)
export function jumpCeiling(h) {
  const c2 = Math.cos(h) ** 2, s2 = 1 - c2, F = Math.cos(h) >= 0 ? JUMP_FWD : JUMP_BACK;
  return [F[0] * c2 + JUMP_OUT[0] * s2, F[1] * c2 + JUMP_OUT[1] * s2];
}
// one upper arm's direction in the chest's frame (unit; x is out from the body, sg 1 left, -1 right) with its raise capped
export function capArm(c, sg) {
  const e = Math.acos(Math.max(-1, Math.min(1, -c.y))), h = Math.atan2(sg * c.x, c.z);
  const [knee, max] = jumpCeiling(h), e2 = softCap(e / DEG, knee, max) * DEG;
  return new THREE.Vector3(sg * Math.sin(e2) * Math.sin(h), -Math.cos(e2), Math.sin(e2) * Math.cos(h));
}
const outOf = (c, sg) => Math.asin(Math.max(-1, Math.min(1, sg * c.x))) / DEG;

// one forearm's direction in the chest's frame with its raise capped by how far it points to the side (heading kept)
export function capForearm(c, sg) {
  const e = Math.acos(Math.max(-1, Math.min(1, -c.y))), h = Math.atan2(sg * c.x, c.z);
  const side = sstep(Math.sin(JUMP_FORE_FREE), Math.sin(JUMP_FORE_HELD), Math.abs(Math.sin(h)));
  const knee = 180 - (180 - JUMP_FORE_SIDE[0]) * side, e2 = softCap(e / DEG, knee, knee + JUMP_FORE_SIDE[1] - JUMP_FORE_SIDE[0]) * DEG;
  return new THREE.Vector3(sg * Math.sin(e2) * Math.sin(h), -Math.cos(e2), Math.sin(e2) * Math.cos(h));
}

// the chest's sideways lean (radians, + towards his left) in character space
// (a turn of t about the forward axis takes the lean from a to a - t)
const lean = (g) => { const v = new THREE.Vector3(0, 1, 0).applyQuaternion(g); return Math.atan2(v.x, v.y); };
// Cuts the chest's lean to JUMP_BANK_KEEP, a third of the turn at each spine bone; returns the largest lean before and
// after, in degrees.
export function jumpBank(frames) {
  let before = 0, after = 0;
  for (const f of frames) {
    const { G } = poseFK(f.q, f.hips), a = lean(G[IDX.spine3]);
    before = Math.max(before, Math.abs(a));
    const g = SPINE.map((b, i) => new THREE.Quaternion().setFromAxisAngle(Z, (1 - JUMP_BANK_KEEP) * a * (i + 1) / SPINE.length).multiply(G[b]));
    SPINE.forEach((b, i) => { f.q[b] = (i ? g[i - 1] : G[IDX.hips]).clone().invert().multiply(g[i]).normalize(); });
    after = Math.max(after, Math.abs(lean(poseFK(f.q, f.hips).G[IDX.spine3])));
  }
  return { before: before / DEG, after: after / DEG };
}

// Returns per side, before and after: the highest the upper arm is raised (degrees from hanging, in the chest's frame),
// the furthest out it points, and the highest a forearm pointing within 30 degrees of sideways is raised.
export function jumpArms(frames, name, fps) {
  const dirs = armDirs(frames);
  const out = [0, 1].map(() => ({ raise: [0, 0], out: [0, 0], fore: [0, 0] }));
  const prev = [null, null];
  const step = (p, q) => Math.acos(Math.max(-1, Math.min(1, p.dot(q)))) / DEG;
  const check = (what, s, k, a, b) => { if (a > b + JUMP_STEP) throw new Error(`${name}: the jump's arm treatment turns the ${s ? 'right' : 'left'} ${what} ${(a - b).toFixed(1)} degrees more than the capture between frames ${k - 1} and ${k} (the captured arm passes straight overhead or out, where its angles turn fast?); choose other frames or change JUMP_*`); };
  // the upper arms
  frames.forEach((f, k) => {
    for (const s of [0, 1]) {
      const S = SIDES[s], d = dirs[k][s], c = capArm(d.chest, S.sg), u2 = c.clone().applyQuaternion(d.G[IDX.spine3]);
      turnUpperArm(f, d.G, S, new THREE.Quaternion().setFromUnitVectors(d.u, u2));
      const raise = (v) => Math.acos(Math.max(-1, Math.min(1, -v.y))) / DEG, o = out[s];
      o.raise[0] = Math.max(o.raise[0], raise(d.chest)); o.raise[1] = Math.max(o.raise[1], raise(c));
      o.out[0] = Math.max(o.out[0], outOf(d.chest, S.sg)); o.out[1] = Math.max(o.out[1], outOf(c, S.sg));
      if (prev[s]) check('upper arm', s, k, step(prev[s].c, c), step(prev[s].chest, d.chest));
      prev[s] = { c, chest: d.chest };
    }
  });
  // the forearms, from the arms as they now are: each frame's turn (in the chest's frame) averaged over JUMP_FORE_SMOOTH,
  // since where a raised forearm swings out to the side the cap's own turn changes fast
  const fore = frames.map((f) => {
    const { G, Pos } = poseFK(f.q, f.hips), Gi = G[IDX.spine3].clone().invert();
    return SIDES.map((S, s) => {
      const vc = Pos[s ? IDX.handR : IDX.handL].clone().sub(Pos[S.fo]).normalize().applyQuaternion(Gi);
      return { vc, turn: new THREE.Quaternion().setFromUnitVectors(vc, capForearm(vc, S.sg)) };
    });
  });
  const sd = JUMP_FORE_SMOOTH * fps, w = Math.ceil(3 * sd), n = frames.length;
  frames.forEach((f, k) => {
    const { G } = poseFK(f.q, f.hips);
    for (const s of [0, 1]) {
      const S = SIDES[s], t = new THREE.Quaternion(0, 0, 0, 0);
      for (let j = Math.max(0, k - w); j <= Math.min(n - 1, k + w); j++) {
        const q = fore[j][s].turn, g = Math.exp(-0.5 * ((j - k) / sd) ** 2) * (q.w < 0 ? -1 : 1);
        t.set(t.x + g * q.x, t.y + g * q.y, t.z + g * q.z, t.w + g * q.w);
      }
      t.normalize();
      const vc = fore[k][s].vc, fc = vc.clone().applyQuaternion(t);
      // (the turn in the chest's frame, as a turn of the forearm's global rotation: G3 t G3^-1 G)
      const g = G[IDX.spine3].clone().multiply(t).multiply(G[IDX.spine3].clone().invert()).multiply(G[S.fo]);
      f.q[S.fo] = G[S.up].clone().invert().multiply(g).normalize();
      const o = out[s];
      o.fore[0] = Math.max(o.fore[0], foreRaiseOut(vc, S.sg)); o.fore[1] = Math.max(o.fore[1], foreRaiseOut(fc, S.sg));
      if (k) check('forearm', s, k, step(fore[k - 1][s].fc, fc), step(fore[k - 1][s].vc, vc));
      fore[k][s].fc = fc;
    }
  });
  return out;
}
