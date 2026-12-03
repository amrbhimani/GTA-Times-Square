// A locomotion loop from one gait cycle of a CMU trial: frames [from, to) at 120 Hz, where frame `to` is the same
// point of the next cycle. Output: the clip in the game's sampling (n frames over the cycle, 60 per second), turned so
// it travels along +Z, the hips' travel at the cycle's mean speed taken out (the game moves the body), the small
// mismatch between the cycle's two ends spread evenly over it so it loops without a jump, foot contacts, and its
// phase set so frame 0 is the left foot's touch-down (the game's gait phase: 0 = left contact, see char_mocap.gd).
import * as THREE from 'three';
import { parseASF, parseAMC } from './acclaim.mjs';
import { cached, trialFiles } from './paths.mjs';
import { NB, IDX, MIRROR, REST, poseFK } from './rig.mjs';
import { alignments, sampleGlobals, toLocals, legScale } from './retarget.mjs';

const CMU_FPS = 120;
const SAMPLE_EVERY = 2;      // CMU frames per clip frame: 60 Hz, as the original bake sampled its loops
const HIP_ABOVE_JOINTS = REST[IDX.hips].y - REST[IDX.thighL].y;   // the rig's hips bone sits 5 cm above its hip joints
// Contact: a foot is planted while its ankle moves slower than CONTACT_SPEED over the ground (the clip's travel added
// back) and is within CONTACT_HEIGHT of its lowest height in the cycle. DESIGN: chosen so the walking clips' contacts
// cover their stance (Perry & Burnfield: stance is about 60 % of the cycle, single support about 40 %), measured by
// pnpm mocap:bake's report.
const CONTACT_SPEED = 0.35;  // m/s
const CONTACT_HEIGHT = 0.03; // m
// A gap in a foot's contact shorter than this is filled (a heel that touches, lifts a hair and settles is one landing,
// and the game's foot lock would otherwise let go and grab it again). A swing lasts about 0.4 s at walking speeds
// (Perry & Burnfield: 40 % of a 1 s cycle), so no real one is this short.
const CONTACT_GAP = 0.1;     // s

export function loadTrial(trial) {
  const [asfRel, amcRel] = trialFiles(trial);
  const asf = parseASF(cached(asfRel), asfRel);
  return { asf, am: parseAMC(cached(amcRel), asf, amcRel) };
}

const Y_AXIS = new THREE.Vector3(0, 1, 0);

export function bakeLoop(entry) {
  const { trial, from, to } = entry;
  const { asf, am } = loadTrial(trial);
  if (!(from >= 0 && to > from && to < am.length)) throw new Error(`${entry.name}: frames ${from}-${to} outside ${trial} (0-${am.length - 1})`);
  const O = alignments(asf), s = legScale(asf), cache = new Map();
  const period = to - from, n = Math.round(period / SAMPLE_EVERY), dur = period / CMU_FPS;
  const A = sampleGlobals(asf, am, from, O, cache), B = sampleGlobals(asf, am, to, O, cache);
  const travel = B.hipMid.clone().sub(A.hipMid).setY(0);
  const yaw = Math.atan2(travel.x, travel.z), Y = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, -yaw);
  const speed = travel.length() * s / dur;
  // samples k = 0..n (k = n is frame `to`, for the seam)
  const raw = [];
  for (let k = 0; k <= n; k++) {
    const F = sampleGlobals(asf, am, from + k * period / n, O, cache);
    const G = F.G.map((g) => Y.clone().multiply(g));
    const hm = F.hipMid.clone().sub(A.hipMid).applyQuaternion(Y).multiplyScalar(s);
    hm.z -= speed * dur * k / n;                                    // the cycle's mean travel taken out
    hm.y += A.hipMid.y * s;                                          // heights stay absolute (ground is set below)
    raw.push({ q: toLocals(G, raw.length ? raw[raw.length - 1].q : null), hips: hm.add(new THREE.Vector3(0, HIP_ABOVE_JOINTS, 0).applyQuaternion(G[0])) });
  }
  // seam: spread the end's mismatch with the start over the cycle (its size is reported: a clean cycle has a small one)
  let seamDeg = 0;
  for (let b = 0; b < NB; b++) seamDeg = Math.max(seamDeg, 2 * Math.acos(Math.min(1, Math.abs(raw[0].q[b].dot(raw[n].q[b])))) * 180 / Math.PI);
  const seamCm = raw[0].hips.distanceTo(raw[n].hips) * 100;
  const frames = [];
  for (let k = 0; k < n; k++) {
    const u = k / n, q = [];
    for (let b = 0; b < NB; b++) {
      const end = raw[n].q[b].clone(); if (end.dot(raw[0].q[b]) < 0) end.set(-end.x, -end.y, -end.z, -end.w);
      const delta = raw[0].q[b].clone().multiply(end.invert());
      q.push(new THREE.Quaternion().slerp(delta, u).multiply(raw[k].q[b]).normalize());
    }
    frames.push({ q, hips: raw[k].hips.clone().add(raw[0].hips.clone().sub(raw[n].hips).multiplyScalar(u)) });
  }
  if (entry.mirror) mirror(frames);
  center(frames);
  const contacts = footContacts(frames, speed, dur);
  const footFix = footFlat(frames, contacts);
  ground(frames, contacts);
  // rephase: frame 0 = the left foot's touch-down
  const k0 = touchDowns(contacts, 0)[0];
  if (k0 === undefined) throw new Error(`${entry.name}: the left foot never touches down in ${trial} ${from}-${to}; check the frame range`);
  const rot = (a) => a.slice(k0).concat(a.slice(0, k0));
  const F2 = rot(frames), C2 = rot(contacts);
  const rk = touchDowns(C2, 1)[0];
  if (rk === undefined) throw new Error(`${entry.name}: the right foot never touches down`);
  return { name: entry.name, kind: 'loop', n, dur, frames: F2, contacts: C2, speed, rStrike: rk / n, scale: s, yaw, seamDeg, seamCm, footFix };
}

// left/right swapped across the body's mid-plane (x -> -x)
export function mirror(frames) {
  for (const f of frames) {
    const q = f.q.map((x) => new THREE.Quaternion(x.x, -x.y, -x.z, x.w));
    f.q = q.map((_, i) => q[MIRROR[i]]);
    f.hips.x = -f.hips.x;
  }
}

// the hips' mean position over the cycle under the origin (x, z)
function center(frames) {
  const m = new THREE.Vector3();
  for (const f of frames) m.add(f.hips);
  m.multiplyScalar(1 / frames.length).setY(0);
  for (const f of frames) f.hips.sub(m);
}

// Foot-flat calibration (pitch). The rig's foot and toes are flat on the ground in its rest pose; a captured foot,
// mapped bone for bone, is tipped heel to toe by however the subject's foot markers sat (CMU 39_14's planted sole rose 3
// cm heel to toe through stance where the original clips' stayed within 0.6 cm, so the game's foot lock caught the heel
// early and the foot drifted). Each foot and then its toes are pitched, about their own side-to-side axis, by the fixed
// angle that levels them heel to toe, on average, over the middle half of each stance; the toes keep their world rotation
// through the foot's turn. Their roll is left as captured: every CMU clip here, the legacy ones included, stands with the
// soles rolled about 22 degrees (measured at mid-stance), and the clips blend into one another. Returns each foot's and
// toe's pitch and roll before, in degrees, for the report.
const MID_STANCE = [0.25, 0.75];
const X_AXIS = new THREE.Vector3(1, 0, 0);
function footFlat(frames, contacts) {
  const n = frames.length, out = [];
  for (const side of [0, 1]) {
    const bit = 1 << side, mids = [];
    for (const k0 of touchDowns(contacts, side)) {
      let len = 0; while (len < n && (contacts[(k0 + len) % n] & bit)) len++;
      for (let j = Math.ceil(len * MID_STANCE[0]); j < len * MID_STANCE[1]; j++) mids.push((k0 + j) % n);
    }
    if (mids.length < 3) throw new Error(`foot-flat calibration: the ${side ? 'right' : 'left'} foot has ${mids.length} mid-stance frames`);
    const foot = side ? IDX.footR : IDX.footL, toe = side ? IDX.toeR : IDX.toeL;
    const tilt = (bone) => {   // mean pitch (forward axis above level) and roll (side axis above level), radians
      let p = 0, r = 0;
      for (const k of mids) {
        const g = poseFK(frames[k].q, frames[k].hips).G[bone];
        p += Math.asin(new THREE.Vector3(0, 0, 1).applyQuaternion(g).y);
        r += Math.asin(new THREE.Vector3(1, 0, 0).applyQuaternion(g).y);
      }
      return { p: p / mids.length, r: r / mids.length };
    };
    const before = { foot: tilt(foot), toe: tilt(toe) };
    for (let it = 0; it < 3; it++) {   // (with the sole rolled, a turn about the bone's own axis levels it in a few passes)
      const C = new THREE.Quaternion().setFromAxisAngle(X_AXIS, tilt(foot).p), Ci = C.clone().invert();
      for (const f of frames) { f.q[foot] = f.q[foot].clone().multiply(C); f.q[toe] = Ci.clone().multiply(f.q[toe]); }
      const T = new THREE.Quaternion().setFromAxisAngle(X_AXIS, tilt(toe).p);
      for (const f of frames) f.q[toe] = f.q[toe].clone().multiply(T);
    }
    const deg = (x) => x * 180 / Math.PI, after = tilt(foot);
    if (Math.abs(deg(after.p)) > 0.5) throw new Error(`foot-flat calibration left the ${side ? 'right' : 'left'} foot pitched ${deg(after.p).toFixed(1)} degrees`);
    out.push({ footPitch: deg(before.foot.p), footRoll: deg(before.foot.r), toePitch: deg(before.toe.p), toeRoll: deg(before.toe.r) });
  }
  return out;
}

// The sole as the game stands it on the ground (src/characters/mocap/lead.js and godot/scripts/characters/char_mocap.gd,
// lead_feet): the heel, in the foot's frame, and the ball and toe tip, in the toes' frame. Whichever is lowest is the
// point the foot stands on.
const SOLE = [['foot', new THREE.Vector3(0, -0.085, -0.07)], ['toe', new THREE.Vector3(0, -0.03, 0)], ['toe', new THREE.Vector3(0, -0.03, 0.075)]];
export function soleHeight(G, Pos, side) {
  const bone = { foot: side ? IDX.footR : IDX.footL, toe: side ? IDX.toeR : IDX.toeL };
  return Math.min(...SOLE.map(([b, v]) => v.clone().applyQuaternion(G[bone[b]]).add(Pos[bone[b]]).y));
}

// heights: while a foot is planted, its sole is on the ground (y = 0) on average over the cycle. (Setting the ground by a
// joint instead leaves the sole above or below it by however the subject's foot is pitched: for CMU 39_14 the lowest toe
// joint at the rig's rest toe height put the planted sole 2.5 cm under the ground, which the game's foot lock then lifts
// by bending the knee and hip.)
function ground(frames, contacts) {
  let sum = 0, cnt = 0;
  frames.forEach((f, k) => {
    const { G, Pos } = poseFK(f.q, f.hips);
    for (const side of [0, 1]) if (contacts[k] & (1 << side)) { sum += soleHeight(G, Pos, side); cnt++; }
  });
  if (!cnt) throw new Error('no planted frames to set the ground by');
  const dy = -sum / cnt;
  for (const f of frames) f.hips.y += dy;
}

// per frame: bit 0 left foot planted, bit 1 right
export function footContacts(frames, speed, dur) {
  const n = frames.length, dt = dur / n, P = frames.map((f) => poseFK(f.q, f.hips).Pos);
  const out = new Array(n).fill(0);
  [IDX.footL, IDX.footR].forEach((foot, side) => {
    const low = Math.min(...P.map((p) => p[foot].y));
    for (let k = 0; k < n; k++) {
      const a = P[(k + n - 1) % n][foot], b = P[(k + 1) % n][foot];
      const v = Math.hypot((b.x - a.x) / (2 * dt), (b.z - a.z) / (2 * dt) + speed);
      if (v < CONTACT_SPEED && P[k][foot].y < low + CONTACT_HEIGHT) out[k] |= 1 << side;
    }
    const bit = 1 << side, maxGap = Math.round(CONTACT_GAP / dt);
    if (!out.some((x) => x & bit)) return;
    for (let k = 0; k < n; k++) {   // each gap that starts after frame k (planted): its length, and filled if short
      if (!(out[k] & bit) || (out[(k + 1) % n] & bit)) continue;
      let len = 1; while (len <= maxGap && !(out[(k + 1 + len) % n] & bit)) len++;
      if (len <= maxGap) for (let j = 1; j <= len; j++) out[(k + j) % n] |= bit;
    }
  });
  return out;
}

export function touchDowns(contacts, side) {
  const n = contacts.length, bit = 1 << side, out = [];
  for (let k = 0; k < n; k++) if ((contacts[k] & bit) && !(contacts[(k + n - 1) % n] & bit)) out.push(k);
  return out;
}
