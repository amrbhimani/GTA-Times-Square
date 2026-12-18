// Blender-authored car entry, console-shift, and exit clips (tools/mocap/blender_car_entry.py).
// Decoded once from car_clips.json into compact Float32 buffers and sampled at any time t (s).
import DATA from './car_clips.json' with { type: 'json' };

const dec = (b64, T) => {
  const s = atob(b64), u = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i);
  return new T(u.buffer);
};

export const CAR_BONES = DATA.bones;
export const CAR_NB = CAR_BONES.length;
export const CAR_REF = DATA.carRef;
export const CAR_CLIPS = {};

for (const [name, c] of Object.entries(DATA.clips)) {
  const qi = dec(c.q, Int16Array), q = new Float32Array(qi.length);
  for (let i = 0; i < qi.length; i++) q[i] = qi[i] / 32767;
  const pi = dec(c.p, Int16Array), p = new Float32Array(pi.length);
  for (let i = 0; i < pi.length; i++) p[i] = pi[i] / 1000;
  const ri = dec(c.root, Int16Array), root = new Float32Array(ri.length);
  for (let i = 0; i < ri.length; i += 4) {
    root[i] = ri[i] / 1000;
    root[i + 1] = ri[i + 1] / 1000;
    root[i + 2] = ri[i + 2] / 1000;
    root[i + 3] = ri[i + 3] / 10000;
  }
  CAR_CLIPS[name] = {
    name, kind: c.kind, n: c.n, dur: c.dur, q, p, root,
    c: dec(c.c, Uint8Array), door: c.door, reach: c.reach,
    wheelW: c.wheelW, seatW: c.seatW, feet: c.feet, grip: c.grip,
  };
}

export const makeCarPose = () => ({
  q: new Float32Array(CAR_NB * 4),
  p: new Float32Array(3),
  root: [0, 0, 0, 0],
  door: 0,
  reach: [0, 0],
  wheelW: 0,
  seatW: 0,
  feet: [1, 1],
  grip: [0, 0],
});

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const mix = (a, b, t) => a + (b - a) * t;

/** Sample a Blender-authored car clip at time `sec` (seconds). */
export function sampleCarClip(clip, sec, out) {
  const n = clip.n;
  const u = clamp(sec / Math.max(1e-4, clip.dur), 0, 1) * (n - 1);
  const i0 = Math.floor(u), i1 = Math.min(n - 1, i0 + 1), t = u - i0;
  const q = clip.q, P = clip.p, R = clip.root;

  for (let b = 0; b < CAR_NB; b++) {
    const a = (i0 * CAR_NB + b) * 4, c = (i1 * CAR_NB + b) * 4;
    let x1 = q[c], y1 = q[c + 1], z1 = q[c + 2], w1 = q[c + 3];
    if (q[a] * x1 + q[a + 1] * y1 + q[a + 2] * z1 + q[a + 3] * w1 < 0) {
      x1 = -x1; y1 = -y1; z1 = -z1; w1 = -w1;
    }
    const X = q[a] + (x1 - q[a]) * t, Y = q[a + 1] + (y1 - q[a + 1]) * t;
    const Z = q[a + 2] + (z1 - q[a + 2]) * t, W = q[a + 3] + (w1 - q[a + 3]) * t;
    const l = 1 / Math.hypot(X, Y, Z, W);
    out.q[b * 4] = X * l; out.q[b * 4 + 1] = Y * l; out.q[b * 4 + 2] = Z * l; out.q[b * 4 + 3] = W * l;
  }
  for (let k = 0; k < 3; k++) out.p[k] = mix(P[i0 * 3 + k], P[i1 * 3 + k], t);
  for (let k = 0; k < 4; k++) out.root[k] = mix(R[i0 * 4 + k], R[i1 * 4 + k], t);
  out.door = mix(clip.door[i0], clip.door[i1], t);
  out.reach[0] = mix(clip.reach[i0][0], clip.reach[i1][0], t);
  out.reach[1] = mix(clip.reach[i0][1], clip.reach[i1][1], t);
  out.wheelW = mix(clip.wheelW[i0], clip.wheelW[i1], t);
  out.seatW = mix(clip.seatW[i0], clip.seatW[i1], t);
  out.grip[0] = mix(clip.grip[i0][0], clip.grip[i1][0], t);
  out.grip[1] = mix(clip.grip[i0][1], clip.grip[i1][1], t);
  const near = t < 0.5 ? i0 : i1;
  out.feet[0] = clip.feet[near][0];
  out.feet[1] = clip.feet[near][1];
  return out;
}

/** Blend sampled car clip pose over the current character bones by weight w (0..1). */
export function applyCarPose(b, pose, w, tmpQ) {
  if (w <= 0.001) return;
  if (w >= 0.999) {
    for (let k = 0; k < CAR_NB; k++) b[CAR_BONES[k]].quaternion.fromArray(pose.q, k * 4);
    b.hips.position.fromArray(pose.p);
    return;
  }
  for (let k = 0; k < CAR_NB; k++) {
    tmpQ.fromArray(pose.q, k * 4);
    b[CAR_BONES[k]].quaternion.slerp(tmpQ, w);
  }
  b.hips.position.x = mix(b.hips.position.x, pose.p[0], w);
  b.hips.position.y = mix(b.hips.position.y, pose.p[1], w);
  b.hips.position.z = mix(b.hips.position.z, pose.p[2], w);
}
