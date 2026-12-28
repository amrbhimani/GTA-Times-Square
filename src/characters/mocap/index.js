// Motion-capture clips for the lead (100STYLE and the CMU Graphics Lab Motion Capture Database, retargeted to the game's skeleton by
// tools/mocap/bake.mjs). Decoded once at load; sampled into flat pose buffers (a quaternion per bone + the hips'
// position, in the skeleton's own model space) that are blended and written to the bones by ./lead.js.
import DATA from './clips.json' with { type: 'json' };

const dec = (b64, T) => { const s = atob(b64), u = new Uint8Array(s.length); for (let i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return new T(u.buffer); };
export const BONES = DATA.bones, NB = BONES.length;
// the clips of a bake (clips.json here, npc_clips.json for the crowd) -> name -> decoded tracks
export function decodeClips(data) {
  const out = {};
  for (const [name, c] of Object.entries(data.clips)) {
    const qi = dec(c.q, Int16Array), q = new Float32Array(qi.length); for (let i = 0; i < qi.length; i++) q[i] = qi[i] / 32767;
    const pi = dec(c.p, Int16Array), p = new Float32Array(pi.length); for (let i = 0; i < pi.length; i++) p[i] = pi[i] / 1000;
    const o = { name, kind: c.kind, n: c.n, dur: c.dur, q, p, c: dec(c.c, Uint8Array), speed: c.speed || 0, stride: (c.speed || 0) * c.dur, rStrike: c.rStrike, src: c.src };
    if (c.root) { const ri = dec(c.root, Int16Array), r = new Float32Array(ri.length); for (let i = 0; i < ri.length; i += 3) { r[i] = ri[i] / 1000; r[i + 1] = ri[i + 1] / 1000; r[i + 2] = ri[i + 2] / 10000; } o.root = r; o.phase = c.phase; o.speedCurve = c.speedCurve; o.turn = c.turn; }
    if (c.kind === 'jump') { o.take = c.take; o.land = c.land; o.tuck = c.tuck; }   // frames he leaves the ground and lands at; per frame, how far his soles are above the root in the air
    out[name] = o;
  }
  return out;
}
export const CLIPS = decodeClips(DATA);
// locomotion loops in order of speed (model-space m/s)
export const LOOPS = ['walk_slow', 'walk', 'jog', 'run'].map((k) => CLIPS[k]).filter(Boolean).sort((a, b) => a.speed - b.speed);

// A start clip is entered where it first moves at START_FLOOR, less START_LEAD of its lean-in (the game's speed follows
// the clip from that frame: src/game/locomotion.js).
export const START_FLOOR = 0.3;   // m/s
export const START_LEAD = 0.1;    // s. DESIGN
const startX = {};
export function startFrame(k) {
  if (k in startX) return startX[k];
  const c = CLIPS[k]; let out = 0;
  if (c) { const fps = (c.n - 1) / c.dur, i = Math.max(0, c.speedCurve.findIndex((v) => v > START_FLOOR)); out = Math.max(0, Math.floor(i - START_LEAD * fps)); }
  return (startX[k] = out);
}

export const makePose = () => ({ q: new Float32Array(NB * 4), p: new Float32Array(3), c: new Float32Array(2) });

// pose of a clip at frame x (fractional; loops wrap), contacts as 0..1
export function sample(clip, x, out) {
  const n = clip.n, loop = clip.kind === 'loop' || clip.kind === 'idle';
  if (loop) x = ((x % n) + n) % n; else x = Math.min(Math.max(x, 0), n - 1);
  const i0 = Math.floor(x), i1 = loop ? (i0 + 1) % n : Math.min(n - 1, i0 + 1), t = x - i0, q = clip.q, P = clip.p;
  for (let b = 0; b < NB; b++) {
    const a = (i0 * NB + b) * 4, c = (i1 * NB + b) * 4;
    let x1 = q[c], y1 = q[c + 1], z1 = q[c + 2], w1 = q[c + 3];
    if (q[a] * x1 + q[a + 1] * y1 + q[a + 2] * z1 + q[a + 3] * w1 < 0) { x1 = -x1; y1 = -y1; z1 = -z1; w1 = -w1; }
    const X = q[a] + (x1 - q[a]) * t, Y = q[a + 1] + (y1 - q[a + 1]) * t, Z = q[a + 2] + (z1 - q[a + 2]) * t, W = q[a + 3] + (w1 - q[a + 3]) * t, l = 1 / Math.hypot(X, Y, Z, W);
    out.q[b * 4] = X * l; out.q[b * 4 + 1] = Y * l; out.q[b * 4 + 2] = Z * l; out.q[b * 4 + 3] = W * l;
  }
  for (let k = 0; k < 3; k++) out.p[k] = P[i0 * 3 + k] + (P[i1 * 3 + k] - P[i0 * 3 + k]) * t;
  const ca = clip.c[i0], cb = clip.c[i1];
  out.c[0] = (ca & 1) * (1 - t) + (cb & 1) * t; out.c[1] = ((ca >> 1) & 1) * (1 - t) + ((cb >> 1) & 1) * t;
  return out;
}
// root motion of a travelling clip at frame x: [x, z, yaw] relative to its first frame
export function rootAt(clip, x, out) {
  const n = clip.n; x = Math.min(Math.max(x, 0), n - 1); const i0 = Math.floor(x), i1 = Math.min(n - 1, i0 + 1), t = x - i0, r = clip.root;
  for (let k = 0; k < 3; k++) out[k] = r[i0 * 3 + k] + (r[i1 * 3 + k] - r[i0 * 3 + k]) * t;
  return out;
}
export const curveAt = (arr, x) => { const n = arr.length; x = Math.min(Math.max(x, 0), n - 1); const i = Math.floor(x), j = Math.min(n - 1, i + 1); return arr[i] + (arr[j] - arr[i]) * (x - i); };

// out = a blended toward b by w (nlerp per bone, shortest way round)
export function blend(a, b, w, out) {
  if (w <= 0) { if (out !== a) { out.q.set(a.q); out.p.set(a.p); out.c.set(a.c); } return out; }
  if (w >= 1) { if (out !== b) { out.q.set(b.q); out.p.set(b.p); out.c.set(b.c); } return out; }
  const A = a.q, B = b.q, O = out.q;
  for (let i = 0; i < NB * 4; i += 4) {
    const s = A[i] * B[i] + A[i + 1] * B[i + 1] + A[i + 2] * B[i + 2] + A[i + 3] * B[i + 3] < 0 ? -w : w, u = 1 - w;
    const X = A[i] * u + B[i] * s, Y = A[i + 1] * u + B[i + 1] * s, Z = A[i + 2] * u + B[i + 2] * s, W = A[i + 3] * u + B[i + 3] * s, l = 1 / Math.hypot(X, Y, Z, W);
    O[i] = X * l; O[i + 1] = Y * l; O[i + 2] = Z * l; O[i + 3] = W * l;
  }
  for (let k = 0; k < 3; k++) out.p[k] = a.p[k] + (b.p[k] - a.p[k]) * w;
  for (let k = 0; k < 2; k++) out.c[k] = a.c[k] + (b.c[k] - a.c[k]) * w;
  return out;
}
export const copyPose = (a, out) => { out.q.set(a.q); out.p.set(a.p); out.c.set(a.c); return out; };
