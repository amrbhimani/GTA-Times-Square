// How the crowd moves. A pedestrian with a MakeHuman body (cast.js) plays recorded motion: a walk of their own out of
// eight, sped up through the jog into the run when they flee, one of three ways of standing, gestures laid over the top
// (a phone call, a conversation, folded arms), and a head that looks at what has their attention. Planted feet are held
// to the ground near the camera (mocap/lead.js leadFeet). What the recordings do not hold (dying, fighting, hands up,
// a car seat) is still anim.js; going from one to the other is eased over FADE.
import * as THREE from 'three';
import { animate, fk, ik2, holdUmbrella, standingPose, flinch } from './anim.js';
import { sample, blend, makePose } from './mocap/index.js';
import { WALKS, STANDS, ACTS, JOG, RUN, BONES, NB, blendUpper } from './mocap/crowd.js';
import { leadFeet } from './mocap/lead.js';

const FADE = 0.28;         // s
const FEET_NEAR = 24;      // m from the camera within which planted feet are held (a slide of centimetres cannot be seen beyond)
const GAZE_MAX = 1.15;     // rad the head and neck turn to look at something
const GAZE_DROP = 2.0;     // rad: further round than this it is not looked at
const IK = { fk, ik2 };
const _q = new THREE.Quaternion(), _e = new THREE.Euler();
const pA = makePose(), pB = makePose(), pL = makePose(), pI = makePose();
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v), wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a)), frac = (x) => x - Math.floor(x);
const smooth = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
const add = (bone, x, y, z) => bone.quaternion.multiply(_q.setFromEuler(_e.set(x, y, z)));

// the way somebody moves: which walk, which stance, and how they hold themselves. r: a function giving 0..1
export function makeStyle(r, { old = false, female = false, bulky = false } = {}) {
  const slow = WALKS.slice(0, 3);
  return {
    walk: old ? slow[Math.floor(r() * slow.length)] : WALKS[Math.floor(r() * WALKS.length)], stand: Math.floor(r() * STANDS.length), t0: r() * 20,
    hunch: (old ? 0.09 : 0) + (r() - 0.35) * 0.07, chin: (r() - 0.5) * 0.09, hips: female ? 0.035 + 0.03 * r() : 0, arms: 0.8 + 0.4 * r(), out: bulky ? 0.075 : female ? 0.03 : 0.045, lean: (r() - 0.5) * 0.03,
  };
}

function state() {
  return { act: null, actT: 0, actW: 0, idleT: 0, yaw: 0, pitch: 0, from: Array.from({ length: NB }, () => new THREE.Quaternion()), fade: 1, old: false,
    // what leadFeet reads and keeps
    feet: [0, 1].map(() => ({ pin: 0, lock: false, wx: 0, wz: 0, ox: 0, oz: 0, step: -1, sx: 0, sz: 0, tx: 0, tz: 0 })), cw: [1, 1], standing: true, guard: 0, drop: 0, shift: 0, advance: 0, wide: 0 };
}

export function animateNpc(ch, dt) {
  const s = ch.anim, b = ch.bones, M = s.mo || (s.mo = state()), st = ch.style, sc = ch.scaleY || 1;
  const old = s.dieT >= 0 || ch.state !== 'normal' || s.handsUp || s.handsW > 0.02 || s.aiming || s.aimHold > 0 || s.guardHold > 0 || s.guardW > 0.02;
  if (old !== M.old) { M.old = old; if (!ch.baking) { M.fade = 0; for (let i = 0; i < NB; i++) M.from[i].copy(b[BONES[i]].quaternion); M.fromY = b.hips.position.y; } }
  if (old) { animate(ch, dt); for (const F of M.feet) { F.lock = false; F.step = -1; } M.ikW = 0; return ease(b, M, dt); }
  s.t += dt; s.hitT += dt; s.punchT += dt; s.shootT += dt; s.reloadT += dt; s.throwT += dt;

  // ---- pace ----
  const want = Math.abs(s.speed); s.spdS = (s.spdS || 0) + (want - (s.spdS || 0)) * (1 - Math.exp(-dt * 11)); if (ch.baking) s.spdS = want;
  const v = s.spdS / sc, W = st.walk;
  s.vz = s.spdS; s.vx = 0; s.spd = s.spdS;
  const top = W.speed * 1.2, still = 1 - smooth(0.12, 0.62 * W.speed, v);
  let A = W, B = JOG, w = 0;
  if (v > top) { if (v < JOG.speed) w = (v - top) / (JOG.speed - top); else { A = JOG; B = RUN; w = clamp((v - JOG.speed) / (RUN.speed - JOG.speed), 0, 1); } }
  // slower than the recording, both the steps and the stride get shorter
  const stride = (A.stride + (B.stride - A.stride) * w) * (v < W.speed ? 0.45 + 0.55 * Math.max(0.2, v / W.speed) : 1);
  if (!ch.baking) s.phase += dt * v / stride;
  if (still >= 1) s.phase = Math.floor(s.phase) + (frac(s.phase) < 0.5 ? 0.12 : 0.62);
  const ph = frac(s.phase);
  sample(A, ph * A.n, pL); if (w > 0.001) { sample(B, ph * B.n, pB); blend(pL, pB, w, pL); }
  M.idleT += dt;
  if (still > 0.001) { const c = STANDS[st.stand]; sample(c, (M.idleT + st.t0) / c.dur * c.n, pI); blend(pL, pI, still, pL); }

  // ---- gesture ----
  const run = smooth(2.2, 3.2, v), ask = run > 0.5 && ch.act !== 'cower' ? null : ch.act || null;
  if (ask !== M.act && M.actW < 0.02) { M.act = ask; M.actT = st.t0; }
  M.actW += ((ask && ask === M.act ? 1 : 0) - M.actW) * (1 - Math.exp(-dt * (ask === 'cower' ? 9 : 5)));
  if (ch.baking) M.actW = 0;
  const skip = ch.umbrella || (ch.carrySide || 0);
  if (M.act && M.actW > 0.01) {
    const a = ACTS[M.act]; M.actT += dt; sample(a.clip, M.actT / a.clip.dur * a.clip.n, pA);
    if (a.full) blend(pL, pA, M.actW, pL); else blendUpper(pL, pA, M.actW * (M.act === 'phone' ? 1 : 1 - run), M.act === 'phone' ? 0 : skip);
  }

  // ---- the bones ----
  for (let i = 0; i < NB; i++) b[BONES[i]].quaternion.fromArray(pL.q, i * 4);
  b.hips.position.fromArray(pL.p);
  const mv = 1 - still, sw = Math.sin(ph * Math.PI * 2);
  if (st.hips) { b.hips.quaternion.multiply(_q.setFromEuler(_e.set(0, 0, st.hips * sw * mv * (1 - run)))); add(b.spine1, 0, 0, -st.hips * sw * mv * (1 - run)); }
  add(b.spine2, st.hunch * 0.5 + st.lean, 0, 0); add(b.spine3, st.hunch * 0.6, 0, 0); add(b.neck, st.hunch * 0.3, 0, 0); add(b.head, st.chin - st.hunch * 0.9, 0, 0);
  add(b.spine3, 0.012 * Math.sin(s.t * 1.6 + st.t0), 0, 0);                                     // breath
  const full = M.act === 'cower' ? M.actW : 0, gest = M.act ? M.actW : 0;
  b.upperarmL.quaternion.premultiply(_q.setFromEuler(_e.set(0, 0, st.out * (1 - gest)))); b.upperarmR.quaternion.premultiply(_q.setFromEuler(_e.set(0, 0, -st.out * (1 - gest))));
  // a hand that carries something hangs under its weight and hardly swings
  if (ch.carrySide && !(M.act === 'phone' && M.actW > 0.5 && ch.carrySide < 0)) {
    const L = ch.carrySide > 0, up = L ? b.upperarmL : b.upperarmR, fo = L ? b.forearmL : b.forearmR, k = 0.7 * (1 - run * 0.7) * (1 - full);
    up.quaternion.slerp(_q.setFromEuler(_e.set(0.03, 0, ch.carrySide * (st.out + 0.03))), k); fo.quaternion.slerp(_q.setFromEuler(_e.set(-0.1, 0, 0)), k);
  }
  if (ch.pose) standingPose(ch, s, b, dt, mv);
  if (ch.pose === 'sit' && gest > 0.01) { for (const n of ['upperarmL', 'forearmL', 'handL', 'upperarmR', 'forearmR', 'handR']) b[n].quaternion.slerp(_q.fromArray(pL.q, BONES.indexOf(n) * 4), gest); }
  gaze(ch, s, b, M, dt, full, run);
  if (s.hitT < 0.55) { const q = s.hitT / 0.55; flinch(b, Math.sin(Math.PI * Math.pow(q, 0.6)) * (1 - q) * 1.5, s.hitX, s.hitZ); }

  // ---- the feet ----
  const g = ch.group;
  if (g && !ch.baking && ch.pose !== 'sit' && ch.camDist < FEET_NEAR) {
    // walking on the spot (a showcase) plants no foot; being put somewhere else lets go of both
    const moved = M.px === undefined ? 0 : Math.hypot(g.position.x - M.px, g.position.z - M.pz);
    s.tread = v > 0.4 && moved < 0.05 * dt; if (moved > 1.2) for (const F of M.feet) { F.lock = false; F.step = -1; F.ppx = undefined; }
    M.cw[0] = pL.c[0]; M.cw[1] = pL.c[1]; M.standing = still > 0.6;
    leadFeet(ch, s, b, g, dt, 1, IK);
  } else { M.ikW = 0; for (const F of M.feet) { F.lock = false; F.step = -1; } }
  if (g) { M.px = g.position.x; M.pz = g.position.z; }
  if (ch.umbrella) holdUmbrella(ch, b);
  ease(b, M, dt);
}

// ch.look: a world position worth looking at (the brain's: game/brain), or s.lookTarget: a yaw in the body's frame
function gaze(ch, s, b, M, dt, full, run) {
  let yaw = s.lookTarget || 0, pitch = 0;
  if (ch.look && ch.group) {
    const p = ch.group.position, dx = ch.look.x - p.x, dz = ch.look.z - p.z, d = Math.hypot(dx, dz);
    yaw = wrap(Math.atan2(dx, dz) - ch.group.rotation.y);
    if (d < 0.2 || Math.abs(yaw) > GAZE_DROP) yaw = 0; else pitch = clamp(Math.atan2(p.y + 1.62 * (ch.scaleY || 1) - ch.look.y, d), -0.6, 0.5);
  } else if (!yaw) yaw = 0.16 * Math.sin(s.t * 0.37 + ch.style.t0) * Math.sin(s.t * 0.13 + ch.style.t0 * 2) * 2;   // eyes wander
  yaw = clamp(yaw, -GAZE_MAX, GAZE_MAX) * (1 - 0.8 * full); pitch *= 1 - full;
  const k = 1 - Math.exp(-dt * 5.5); M.yaw += (yaw - M.yaw) * k; M.pitch += (pitch - M.pitch) * k;
  add(b.spine3, 0, M.yaw * 0.14, 0); add(b.neck, M.pitch * 0.35, M.yaw * 0.34, 0); add(b.head, M.pitch * 0.6, M.yaw * 0.52, 0);
}

function ease(b, M, dt) {
  if (M.fade >= 1) return;
  M.fade = Math.min(1, M.fade + dt / FADE); const w = M.fade * M.fade * (3 - 2 * M.fade);
  for (let i = 0; i < NB; i++) { const q = b[BONES[i]].quaternion; _q.copy(M.from[i]).slerp(q, w); q.copy(_q); }
  b.hips.position.y = M.fromY + (b.hips.position.y - M.fromY) * w;
}
