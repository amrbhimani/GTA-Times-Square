// Clips that travel: a start, a stop (kind "move") and a jump (kind "jump"), from frames [from, to] of a CMU trial at
// 120 Hz, sampled at 60. The game moves the body itself, so each clip is stored about a root that the game's own
// position stands for, and the pose's hips are given relative to it:
//   move  the root is the hips' path along the direction of travel with the gait's surge within each step smoothed out
//         (ROOT_SMOOTH). The game plays the clip by distance: it shows the frame whose root has come as far as the
//         body has, so planted feet stay planted (godot/scripts/characters/char_mocap.gd, "played by distance").
//   jump  the root is where the game's position is through a jump: on the ground it is the smoothed path, as above,
//         or for a jump from standing (`standing`) the spot he stands on before it and the spot he stands on after; in
//         the air it goes straight from one to the other, and its height is the parabola of a body in free fall for
//         the flight's own duration. The pose's hips carry what is left: the lean into the jump, the legs' reach at
//         take-off and landing. Played over a flight of the same duration at the same gravity, the capture is
//         reproduced exactly; Player takes its jump's take-off speed from the clip so that it is.
// Feet: the subject's foot markers are calibrated on frames where he stands (`feet`: trial, from, to; lib/loop.mjs
// levelFeet), since a runner's foot is not level in stance as a walker's is.
import * as THREE from 'three';
import { IDX, poseFK } from './rig.mjs';
import { alignments, sampleGlobals, toLocals, legScale } from './retarget.mjs';
import { loadTrial, cleanRange, levelFeet, applyFeet, soleHeight, toesOnGround, mirror, CMU_FPS, SAMPLE_EVERY, HIP_ABOVE_JOINTS, SOLE_DOWN, SOLE_SPEED, HEEL_BALL } from './loop.mjs';

export const FPS = CMU_FPS / SAMPLE_EVERY;
export const GRAVITY = 9.81;
const ROOT_SMOOTH = 0.12;      // s, standard deviation of the Gaussian that takes the within-step surge out of the root's path
const CONTACT_GAP = 0.1;       // s: a shorter gap in a contact (the sole test of lib/loop.mjs soleContacts) is filled, as there
const CONTACT_MIN = 0.05;      // s: a shorter contact is dropped
const AIR_CLEAR = 0.03;        // m both soles are off the ground by in flight
const Y_AXIS = new THREE.Vector3(0, 1, 0);

const calCache = new Map();
// the subject's foot calibration, from frames where he stands
export function footCal(feet) {
  const key = `${feet.trial}:${feet.from}-${feet.to}`;
  if (!calCache.has(key)) {
    const frames = sample(feet.trial, feet.from, feet.to, 0).frames;
    const all = frames.map((_, k) => k);
    calCache.set(key, levelFeet(frames, [all, all]).cal);
  }
  return calCache.get(key);
}

// the subject standing still: the frames his feet are calibrated on, as captured
export const standing = (feet) => sample(feet.trial, feet.from, feet.to, 0).frames;

// frames [from, to] of a trial on the rig, turned by -yaw about the vertical (so a travel along `yaw` runs along +Z),
// positions relative to the first frame's hip mid-point on the ground plane, heights absolute, lengths in rig metres
function sample(trial, from, to, yaw) {
  const { asf, am } = loadTrial(trial);
  if (!(from >= 0 && to > from && to < am.length)) throw new Error(`frames ${from}-${to} are outside ${trial} (0-${am.length - 1})`);
  const bridged = cleanRange(trial, from, to, `${trial} ${from}-${to}`);
  const O = alignments(asf), s = legScale(asf), cache = new Map(), Y = new THREE.Quaternion().setFromAxisAngle(Y_AXIS, -yaw);
  const n = Math.floor((to - from) / SAMPLE_EVERY) + 1, frames = [];
  const A = sampleGlobals(asf, am, from, O, cache);
  for (let k = 0; k < n; k++) {
    const F = sampleGlobals(asf, am, from + k * SAMPLE_EVERY, O, cache);
    const G = F.G.map((g) => Y.clone().multiply(g));
    const hm = F.hipMid.clone().sub(A.hipMid).applyQuaternion(Y).multiplyScalar(s);
    hm.y = F.hipMid.y * s;
    frames.push({ q: toLocals(G, frames.length ? frames[frames.length - 1].q : null), hips: hm.add(new THREE.Vector3(0, HIP_ABOVE_JOINTS, 0).applyQuaternion(G[0])) });
  }
  return { frames, n, scale: s, bridged };
}

// the heading of the travel from frame `from` to frame `to` of a trial (radians about +Y from +Z)
function travelYaw(trial, from, to) {
  const { asf, am } = loadTrial(trial), O = alignments(asf);
  const d = sampleGlobals(asf, am, to, O).hipMid.sub(sampleGlobals(asf, am, from, O).hipMid);
  if (Math.hypot(d.x, d.z) < 0.3) throw new Error(`${trial} ${from}-${to}: he travels ${Math.hypot(d.x, d.z).toFixed(2)} m, too little to take a heading from`);
  return Math.atan2(d.x, d.z);
}

// per frame and side: the height of the sole's lowest point (heel and ball, or `points`) and the speed of the ball of the
// foot over the ground
function soles(frames, points = HEEL_BALL) {
  const P = frames.map((f) => poseFK(f.q, f.hips));
  const h = [0, 1].map((side) => P.map(({ G, Pos }) => soleHeight(G, Pos, side, points)));
  const v = [0, 1].map((side) => {
    const a = P.map(({ Pos }) => Pos[side ? IDX.toeR : IDX.toeL]);
    return a.map((_, k) => { const i = Math.max(0, k - 1), j = Math.min(a.length - 1, k + 1); return Math.hypot(a[j].x - a[i].x, a[j].z - a[i].z) * FPS / (j - i); });
  });
  return { h, v };
}

// stands the planted soles on y = 0, bends the toes that are under it and returns the contacts (bit 0 left, bit 1
// right) and, per frame, whether he is in the air
function groundAndContacts(frames, name) {
  let S = soles(frames);
  // the ground, first by the lowest the soles get, then by the planted frames' mean
  const slow = S.h[0].filter((_, k) => S.v[0][k] < SOLE_SPEED).concat(S.h[1].filter((_, k) => S.v[1][k] < SOLE_SPEED)).sort((a, b) => a - b);
  if (!slow.length) throw new Error(`${name}: neither foot is ever slow enough to be on the ground`);
  let floor = slow[Math.floor(slow.length * 0.1)];
  let contacts;
  for (let pass = 0; pass < 2; pass++) {
    contacts = new Array(frames.length).fill(0);
    for (const side of [0, 1]) {
      const bit = 1 << side, on = S.h[side].map((y, k) => y < floor + SOLE_DOWN && S.v[side][k] < SOLE_SPEED);
      const runs = () => { const r = []; for (let k = 0; k < on.length; k++) if (on[k] !== on[k - 1]) r.push([k, 1, on[k]]); else r[r.length - 1][1]++; return r; };
      for (const [k0, len, val] of runs()) if (!val && k0 > 0 && k0 + len < on.length && len / FPS < CONTACT_GAP) on.fill(true, k0, k0 + len);
      for (const [k0, len, val] of runs()) if (val && len / FPS < CONTACT_MIN) on.fill(false, k0, k0 + len);
      on.forEach((x, k) => { if (x) contacts[k] |= bit; });
    }
    let sum = 0, cnt = 0;
    for (const side of [0, 1]) contacts.forEach((c, k) => { if (c & (1 << side)) { sum += S.h[side][k]; cnt++; } });
    if (!cnt) throw new Error(`${name}: no planted frames to set the ground by`);
    floor = sum / cnt;
  }
  for (const f of frames) f.hips.y -= floor;
  toesOnGround(frames, false);
  const air = frames.map((_, k) => S.h[0][k] - floor > AIR_CLEAR && S.h[1][k] - floor > AIR_CLEAR && !contacts[k]);
  return { contacts, air };
}

// a Gaussian smoothing of a path that leaves both its ends where they are (the ends are continued at their own slope)
function smooth(z, sigma) {
  const n = z.length, w = Math.ceil(sigma * FPS * 3), sd = sigma * FPS;
  const slope0 = (z[Math.min(n - 1, 6)] - z[0]) / Math.min(n - 1, 6), slope1 = (z[n - 1] - z[Math.max(0, n - 7)]) / Math.min(n - 1, 6);
  const at = (i) => (i < 0 ? z[0] + slope0 * i : i >= n ? z[n - 1] + slope1 * (i - n + 1) : z[i]);
  return z.map((_, k) => { let s = 0, c = 0; for (let j = -w; j <= w; j++) { const g = Math.exp(-0.5 * (j / sd) ** 2); s += at(k + j) * g; c += g; } return s / c; });
}

// gait phase per frame from the touch-downs (0 at a left one, 0.5 at a right one), -1 where he is not stepping. Beyond
// the first and last touch-down it runs on at the neighbouring step's rate for at most half a cycle, if he is moving.
function gaitPhase(contacts, speed) {
  const n = contacts.length, ev = [];
  for (let k = 1; k < n; k++) for (const side of [0, 1]) if ((contacts[k] & (1 << side)) && !(contacts[k - 1] & (1 << side))) ev.push({ k, ph: side ? 0.5 : 0 });
  ev.sort((a, b) => a.k - b.k);
  const steps = ev.filter((e, i) => i === 0 || e.ph !== ev[i - 1].ph);   // (alternating feet only)
  const out = new Array(n).fill(-1);
  for (let i = 0; i + 1 < steps.length; i++) for (let k = steps[i].k; k <= steps[i + 1].k; k++) out[k] = (steps[i].ph + 0.5 * (k - steps[i].k) / (steps[i + 1].k - steps[i].k)) % 1;
  if (steps.length >= 2) {
    const a = steps[0], b = steps[1], y = steps[steps.length - 2], z = steps[steps.length - 1];
    for (let k = a.k - 1; k >= 0 && k >= a.k - (b.k - a.k) && speed[k] > 0.5; k--) out[k] = (((a.ph - 0.5 * (a.k - k) / (b.k - a.k)) % 1) + 1) % 1;
    for (let k = z.k + 1; k < n && k <= z.k + (z.k - y.k) && speed[k] > 0.5; k++) out[k] = (z.ph + 0.5 * (k - z.k) / (z.k - y.k)) % 1;
  }
  return out;
}

function prepare(entry) {
  const { trial, from, to, feet } = entry;
  if (!feet) throw new Error(`${entry.name}: recipe.json gives no "feet" (frames of the subject standing, for the foot calibration)`);
  const yaw = travelYaw(trial, from, to);
  const S = sample(trial, from, to, yaw);
  applyFeet(S.frames, footCal(feet));
  if (entry.mirror) mirror(S.frames);
  const { contacts, air } = groundAndContacts(S.frames, entry.name);
  return { ...S, contacts, air, yaw };
}

// the root taken out of the hips (z along the travel)
function rootOut(frames, rootZ) { frames.forEach((f, k) => { f.hips.z -= rootZ[k]; }); }
const speedOf = (rootZ) => rootZ.map((_, k) => { const i = Math.max(0, k - 1), j = Math.min(rootZ.length - 1, k + 1); return (rootZ[j] - rootZ[i]) * FPS / (j - i); });

export function bakeMove(entry) {
  const { frames, n, contacts } = prepare(entry);
  const rootZ = smooth(frames.map((f) => f.hips.z), ROOT_SMOOTH).map((z, _, a) => z - a[0]);
  const z0 = frames[0].hips.z;
  frames.forEach((f) => { f.hips.z -= z0; });
  rootOut(frames, rootZ);
  const speed = speedOf(rootZ);
  return { name: entry.name, kind: 'move', n, dur: (n - 1) / FPS, frames, contacts, rootZ, speed, phase: gaitPhase(contacts, speed) };
}

export function bakeJump(entry) {
  const { frames, n, contacts, air } = prepare(entry);
  // the flight: the longest run of frames in the air
  let take = -1, land = -1;
  for (let k = 0, s = -1; k <= n; k++) {
    if (k < n && air[k]) { if (s < 0) s = k; } else if (s >= 0) { if (k - s > land - take) { take = s; land = k; } s = -1; }
  }
  if (take < 2 || land > n - 3 || (land - take) / FPS < 0.25) throw new Error(`${entry.name}: no flight of 0.25 s or more inside frames ${entry.from}-${entry.to} of ${entry.trial} (found ${take}-${land} of ${n})`);
  const T = (land - take) / FPS;
  const z = frames.map((f) => f.hips.z - frames[0].hips.z);
  let rootZ;
  if (entry.standing) {
    // he stands on one spot, flies, stands on another: the root is under his hips at the first frame and at the last
    const z1 = z[n - 1];
    rootZ = z.map((_, k) => (k <= take ? 0 : k >= land ? z1 : z1 * (k - take) / (land - take)));
  } else {
    rootZ = smooth(z, ROOT_SMOOTH).map((v, _, a) => v - a[0]);
    const a = rootZ[take], b = rootZ[land];
    for (let k = take; k <= land; k++) rootZ[k] = a + (b - a) * (k - take) / (land - take);   // (no force acts on him in the air)
  }
  const z0 = frames[0].hips.z;
  frames.forEach((f) => { f.hips.z -= z0; });
  rootOut(frames, rootZ);
  // the free fall taken out of the hips' height through the flight
  const rise = (k) => (k <= take || k >= land ? 0 : 0.5 * GRAVITY * ((k - take) / FPS) * ((land - k) / FPS));
  frames.forEach((f, k) => { f.hips.y -= rise(k); });
  // how far the lowest sole is above where the root is, through the flight (what he clears is the root's height plus this)
  const S = soles(frames, undefined);
  const tuck = frames.map((_, k) => Math.min(S.h[0][k], S.h[1][k]));
  const speed = speedOf(rootZ);
  return {
    name: entry.name, kind: 'jump', n, dur: (n - 1) / FPS, frames, contacts, rootZ, speed, take, land, flight: T,
    apex: GRAVITY * T * T / 8, tuck: tuck.map((y, k) => (k > take && k < land ? Math.max(0, y) : 0)), travel: rootZ[land] - rootZ[take], runIn: speed[Math.max(0, take - 1)],
    footOff: [0, 1].map((s) => { let k = take; while (k > 0 && !(contacts[k - 1] & (1 << s))) k--; return k; }),
    footOn: [0, 1].map((s) => { let k = land; while (k < n - 1 && !(contacts[k] & (1 << s))) k++; return k; }),
  };
}

