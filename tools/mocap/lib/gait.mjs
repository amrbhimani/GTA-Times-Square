// Gait-lab measures of a walking cycle on the game's rig (character space: +Z forward, +Y up), defined as the in-game
// character test measures them (godot/scripts/characters/character_test.gd _gait / _posture), plus the events a gait lab
// reports. Reference values for ordinary adult walking at about 1.4 m/s are in REFERENCE.
//
// Gait events: Zeni, Richards & Higginson (2008), "Two simple methods for determining gait events during treadmill and
// overground walking using kinematic data", Gait & Posture 27(4) 710-714: heel strike is when the foot is furthest
// ahead of the pelvis, toe-off when it is furthest behind. The rig has no heel joint, so the ankle stands in for it.
import { IDX, poseFK } from './rig.mjs';

const DEG = 180 / Math.PI;

// Perry & Burnfield, Gait Analysis: Normal and Pathological Function, 2nd ed. (2010), ch. 4-5 (knee, hip), ch. 2 (cadence,
// step); Murray, Sepic & Barnard (1967), "Patterns of sagittal rotation of the upper limbs in walking" (arm arc).
export const REFERENCE = {
  kneeHS: [0, 5], kneePeak: [55, 65], thighArc: [40, 45], kneeMidStance: [0, 15], hipRise: [4, 5], armArc: [30, 40], cadence: [105, 120],
};

const SIDES = [
  { thigh: IDX.thighL, shin: IDX.shinL, foot: IDX.footL, arm: IDX.upperarmL, fore: IDX.forearmL },
  { thigh: IDX.thighR, shin: IDX.shinR, foot: IDX.footR, arm: IDX.upperarmR, fore: IDX.forearmR },
];

// per frame: knee flexion, thigh and upper-arm angle from the vertical (forward positive), ankle ahead of the hips, hips height
export function kinematics(frames) {
  return frames.map(({ q, hips }) => {
    const { Pos } = poseFK(q, hips);
    const side = SIDES.map((s) => {
      const h = Pos[s.thigh], k = Pos[s.shin], a = Pos[s.foot], sh = Pos[s.arm], el = Pos[s.fore];
      const th = k.clone().sub(h), ar = el.clone().sub(sh);
      return {
        knee: 180 - h.clone().sub(k).angleTo(a.clone().sub(k)) * DEG,
        thigh: Math.atan2(th.z, -th.y) * DEG,
        arm: Math.atan2(ar.z, -ar.y) * DEG,
        ahead: a.z - hips.z,
      };
    });
    const across = Pos[IDX.thighL].clone().sub(Pos[IDX.thighR]);
    return { side, hipsY: hips.y, list: Math.atan2(across.y, Math.hypot(across.x, across.z)) * DEG };
  });
}

// heel strikes of one side (frame indices, local maxima of ankle-ahead-of-hips that stand out from the cycle)
export function heelStrikes(K, s, minGap) {
  const v = K.map((k) => k.side[s].ahead), out = [];
  const range = Math.max(...v) - Math.min(...v), mid = (Math.max(...v) + Math.min(...v)) / 2;
  for (let i = 1; i < v.length - 1; i++) {
    if (v[i] < mid + 0.25 * range || v[i] < v[i - 1] || v[i] < v[i + 1]) continue;
    if (out.length && i - out[out.length - 1] < minGap) { if (v[i] > v[out[out.length - 1]]) out[out.length - 1] = i; continue; }
    out.push(i);
  }
  return out;
}

const span = (a) => Math.max(...a) - Math.min(...a);
const mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

// measures over one cycle of frames [i0, i1) (a loop: the whole clip), fps the frames' rate, speed in m/s.
// hs: the frame of each side's heel strike within the cycle (from heelStrikes, or for a loop, from its phase).
export function measure(K, i0, i1, fps, speed, hs) {
  const n = i1 - i0, C = K.slice(i0, i1);
  const at = (s, f) => C[((f - i0) % n + n) % n].side[s];
  const r = { speed, cycle: n / fps };
  r.cadence = 2 * 60 / r.cycle;
  r.step = speed * r.cycle / 2;
  r.kneePeak = mean([0, 1].map((s) => Math.max(...C.map((k) => k.side[s].knee))));
  r.kneeHS = mean([0, 1].map((s) => at(s, hs[s]).knee));
  // mid-stance is 10-30 % of the cycle after the side's heel strike (Perry & Burnfield ch. 1); its least knee bend
  r.kneeMidStance = mean([0, 1].map((s) => Math.min(...Array.from({ length: Math.round(0.2 * n) + 1 }, (_, j) => at(s, hs[s] + Math.round(0.1 * n) + j).knee))));
  r.thighArc = mean([0, 1].map((s) => span(C.map((k) => k.side[s].thigh))));
  r.thighPeak = mean([0, 1].map((s) => Math.max(...C.map((k) => k.side[s].thigh))));
  r.armArc = mean([0, 1].map((s) => span(C.map((k) => k.side[s].arm))));
  r.hipRise = span(C.map((k) => k.hipsY)) * 100;
  r.list = span(C.map((k) => k.list));
  return r;
}

// how far a measure lies outside its reference range, in units of the range's width (0 inside)
export function outside(r) {
  let sum = 0;
  for (const [k, [lo, hi]] of Object.entries(REFERENCE)) {
    if (r[k] === undefined) continue;
    const w = Math.max(hi - lo, 5);
    sum += r[k] < lo ? (lo - r[k]) / w : r[k] > hi ? (r[k] - hi) / w : 0;
  }
  return sum;
}
