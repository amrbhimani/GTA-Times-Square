// The lead's locomotion from motion capture. Replaces the procedural gait for him only:
//  - loops (walk_slow, walk, jog, run) blended by speed, all on one gait phase (0 = left heel strike,
//    0.5 = right), so the feet of the clips being mixed are always at the same point of the stride; the phase runs at
//    speed / blended stride through the run. Above it only ground contact shortens.
//  - idle (time-driven) mixed in below the slowest walk
//  - transitions laid over the loops: a start (walk or run) from standing, a stop (walk or run), a turn on the spot
//    (90 or 180 degrees, either way); each plays at a rate that keeps its own speed near the game's, and hands its
//    gait phase to the loops so they cross-fade in step
//  - travelling in another direction than he faces (aiming): the legs and hips turn toward the travel up to 90
//    degrees (beyond that the clip plays backwards), the chest stays to the front; aiming, the upper body is held
//    near the idle pose for the arms to aim from
//  - feet: each clip says when a foot is down; the lowest point of a planted sole (heel, then ball, then toe tip as the
//    weight rolls over it) is held where it touched the world and stood on the ground (two-bone IK) until the clip
//    lifts the foot, then the foot eases back onto the clip; a foot still swinging fast is kept just clear of the
//    ground until it slows to land; standing, a foot left too far from where the clip has it takes a step
import * as THREE from 'three';
import { CLIPS, LOOPS, BONES, NB, makePose, sample, blend, rootAt, curveAt, startFrame } from './index.js';

export const MOCAP_READY = LOOPS.length >= 3 && !!CLIPS.idle;
const TAU = Math.PI * 2, clamp = (v, a, b) => (v < a ? a : v > b ? b : v), wrap = (a) => { a %= TAU; return a > Math.PI ? a - TAU : a < -Math.PI ? a + TAU : a; };
const frac = (x) => x - Math.floor(x);
const pA = makePose(), pB = makePose(), pL = makePose(), pT = makePose(), pI = makePose(), pJ = makePose();
const BI = Object.fromEntries(BONES.map((n, i) => [n, i]));
const UPPER = ['spine1', 'spine2', 'spine3', 'neck', 'head', 'clavL', 'clavR', 'upperarmL', 'upperarmR', 'forearmL', 'forearmR', 'handL', 'handR'].map((n) => BI[n]);
const _t = new THREE.Vector3(), _qt = new THREE.Quaternion(), _s = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const _x = new THREE.Vector3(1, 0, 0), _q = new THREE.Quaternion(), _q2 = new THREE.Quaternion(), _y = new THREE.Vector3(0, 1, 0), _v = new THREE.Vector3(), _k = new THREE.Vector3(), _h = new THREE.Vector3(), _a = new THREE.Vector3(), _qf = new THREE.Quaternion(), _qs = new THREE.Quaternion(), _pole = new THREE.Vector3();
// The jump clips over the gait (godot/scripts/characters/char_mocap.gd has the same):
const JUMP_IN = 0.05;          // s, blend into a fall from a ledge
const JUMP_OUT_STAND = 0.25;   // s at the end of a standing landing over which the clip is let go. DESIGN
const JUMP_OUT_RUN = 0.45;     // the share of a running landing over which it is. DESIGN
const JUMP_LAND_PHASE = 0.5; // left push, right touchdown
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

function newState(s, g) {
  return {
    idleT: s.seed * 2.3, still: 0, tr: null, legYaw: 0, back: 0, standYaw: g ? g.rotation.y : 0, yawOff: 0, tilt: .04,
    jumpW: 0, jumpPh: null, jumpClip: null, jumpX: 0, jumpMirror: false, cw: [1, 1],
    feet: [0, 1].map(() => ({ pin: 0, lock: false, wx: 0, wz: 0, ox: 0, oz: 0, step: -1, sx: 0, sz: 0, tx: 0, tz: 0 })), lead: 0,
    // Secondary weight/inertia springs (GTA V flexibility layer)
    prevV: 0, accS: 0, accV: 0, prevG: g ? g.rotation.y : 0, turnS: 0, turnV: 0,
    prevCw: [1, 1], impS: 0, impV: 0, impSide: 1, armPrev: [0, 0], armLag: [0, 0],
  };
}
// clip frame where a transition should begin: the speed and the gait phase closest to now
function entryFrame(c, v, ph, upTo) {
  let best = 0, bc = 1e9; const n = Math.floor(c.n * upTo);
  for (let i = 0; i < n; i++) { const p = c.phase[i], dp = p < 0 ? 0.5 : Math.abs(wrap((p - ph) * TAU)) / TAU, cost = Math.abs(c.speedCurve[i] - v) / Math.max(v, 1) + 2 * dp; if (cost < bc) { bc = cost; best = i; } }
  return best;
}

// Poses the body (hips, spine, neck, head, arms, legs) for this frame. ctx: { spd, sc, aimW, dirA, intent, g, dt }
export function leadPose(ch, s, b, ctx) {
  const { dt, sc, g } = ctx;
  // Use actual travel for cadence. The filtered speed still drives posture.
  const v = (ch.moveIntent == null ? ctx.spd : Math.hypot(s.speed, s.strafe)) / sc, intent = ctx.intent / sc, aimW = ctx.aimW;
  let M = s.mo || (s.mo = newState(s, g));
  if (g && M.prevX != null && Math.hypot(g.position.x - M.prevX, g.position.z - M.prevZ) > 1.2) {
    M = s.mo = newState(s, g);
  }
  if (g) { M.prevX = g.position.x; M.prevZ = g.position.z; }
  M.idleT += dt;
  const wasStill = M.still > 0.2;
  if (v < 0.12) M.still += dt; else M.still = 0;
  // ---- travel direction against facing: the legs turn toward it, or run backwards ----
  const moving = v > 0.15, da = wrap(ctx.dirA || 0), backT = moving && Math.abs(da) > 1.9 ? 1 : 0;
  M.back += (backT - M.back) * (1 - Math.exp(-dt * 10));
  const free = aimW < 0.1 && ch.moveIntent != null;
  const back = !free && M.back > 0.5;
  const lyT = !moving ? 0 : free ? clamp(da, -.46, .46) :
    back ? wrap(da - Math.PI) : clamp(da, -1.6, 1.6);
  M.legYaw += (lyT - M.legYaw) * (1 - Math.exp(-dt * 9));
  // ---- loops by speed, one phase ----
  const L = LOOPS, L0 = L[0];
  let i = 0; while (i < L.length - 1 && v > L[i + 1].speed) i++;
  let wIdle = 0, w = 0, stride;
  if (v <= L0.speed) { wIdle = 1 - v / L0.speed; wIdle = wIdle * wIdle * (3 - 2 * wIdle); stride = L0.stride; i = 0; w = 0; }
  else if (i >= L.length - 1) { i = L.length - 2; w = 1; stride = L[i + 1].stride; }   // (beyond the fastest clip the cadence rises, the stride does not)
  else { w = (v - L[i].speed) / (L[i + 1].speed - L[i].speed); stride = L[i].stride + (L[i + 1].stride - L[i].stride) * w; }
  // Preserve flight time above the captured run speed. Only accelerate
  // during stance, when the foot has to keep pace with ground speed.
  const fastest = L[L.length - 1];
  const contact = M.feet[0].lock || M.feet[1].lock ? 1 : Math.min(1, Math.max(...M.cw) * 2);
  const rate = 1 + Math.max(0, v / fastest.speed - 1) * contact;
  M.over = (M.over ?? 1) + (rate - (M.over ?? 1)) * (1 - Math.exp(-dt * 40));
  const cadence = v > fastest.speed ? M.over / fastest.dur : v / stride;
  s.phase += dt * cadence * (back ? -1 : 1);
  const ph = frac(s.phase);
  sample(L[i], ph * L[i].n, pA); sample(L[i + 1], ph * L[i + 1].n, pB); blend(pA, pB, w, pL);
  sample(CLIPS.idle, M.idleT / CLIPS.idle.dur * CLIPS.idle.n, pI);
  if (wIdle > 0) blend(pL, pI, wIdle, pL);
  // ---- transitions ----
  let T = M.tr;
  const stillYaw = !moving && aimW < 0.3 && g;
  // a turn on the spot is asked for when the way he should face jumps (a key pressed in a new direction while he stands);
  // a heading set from outside (a respawn, a car door) moves the body with it and asks for nothing
  const face = ch.faceYaw ?? ch.heading, jump = Math.abs(wrap(face - (M.prevFace ?? face))) > 0.3; M.prevFace = face;
  if ((!T || T.want === 0) && g && !ch.jump) {
    const dY = wrap(face - g.rotation.y - (T && T.kind === 'turn' ? M.yawOffLast || 0 : 0));
    if (stillYaw && jump && Math.abs(dY) > 0.6 && v < 0.5) {
      const big = Math.abs(dY) > 2.0, c = CLIPS[(dY > 0 ? 'turn_l' : 'turn_r') + (big ? '180' : '90')];
      if (c) T = M.tr = { c, kind: 'turn', x: 0, w: T ? T.w : 0, want: 1, y0: g.rotation.y + (T && T.kind === 'turn' ? M.yawOffLast || 0 : 0), dY };
    } else if (wasStill && intent > 0.3 && aimW < 0.3 && v < 0.55) {
      const k = intent > 2.6 ? 'start_run' : 'start_walk', c = CLIPS[k];
      if (c) T = M.tr = { c, kind: 'start', x: startFrame(k), w: T ? T.w : 0, want: 1 };
    } else if (intent < 0.05 && v > 0.6 && aimW < 0.3 && !back && Math.abs(M.legYaw) < 0.5) {
      const c = CLIPS[v > 2.6 ? 'stop_run' : 'stop_walk'];
      if (c) { let x0 = entryFrame(c, v, ph, 0.7); const R = c.root, zE = R[(c.n - 1) * 3 + 1], rem = ch.stopRemain != null ? ch.stopRemain / sc : null; if (rem != null) { x0 = 0; while (x0 < c.n - 1 && zE - R[x0 * 3 + 1] > rem) x0++; } T = M.tr = { c, kind: 'stop', x: x0, w: T ? T.w : 0, want: 1 }; }
    }
  }
  M.yawOffLast = M.yawOff; M.yawOff = 0;
  if (T) {
    const c = T.c, fps = (c.n - 1) / c.dur;
    if (T.kind === 'turn') {
      const rate = v > 0.3 ? 1.8 : Math.abs(T.dY) > 2 ? 1.35 : 1.25;   // a quick turn: the game has already swung the view round
      T.x += dt * fps * rate;
      if (T.x >= c.n - 1 || v > 0.9 || aimW > 0.3) T.want = 0;
      const r = rootAt(c, T.x, _turnR), f = c.turn ? r[2] / c.turn : 1;
      if (g) M.yawOff = wrap(T.y0 + T.dY * clamp(f, 0, 1) - g.rotation.y) * (T.want ? 1 : T.w);   // (the body is held to the clip's turn from the first frame; the game has already swung the heading)
    } else {
      // played by distance: the clip is at the frame where its own root has travelled as far as he has since the start
      // (or, stopping, where it has as far still to go as he has), so its planted feet stay planted under him; never
      // backwards, at most 2.5 times its own pace. With no distance to go by, its speed is matched instead.
      const R = c.root, z0 = T.z0 ?? (T.z0 = R[Math.floor(T.x) * 3 + 1]), zEnd = R[(c.n - 1) * 3 + 1];
      T.dist = (T.dist || 0) + v * dt;
      const remain = ch.stopRemain != null ? ch.stopRemain / sc : null;
      let x2 = Math.floor(T.x);
      if (T.kind === 'start') while (x2 < c.n - 1 && R[x2 * 3 + 1] - z0 < T.dist) x2++;
      else if (remain != null) while (x2 < c.n - 1 && zEnd - R[x2 * 3 + 1] > remain) x2++;
      else while (x2 < c.n - 1 && c.speedCurve[x2] > v) x2++;
      T.x = clamp(Math.max(T.x + dt * fps * (T.kind === 'stop' ? 0.5 : 0), x2), T.x, T.x + dt * fps * 2.5);
      if (T.x >= c.n - 1) T.want = 0;
      // a start ends when he lets go, or is up to the pace he asked for (or to the clip's own, at its end)
      if (T.kind === 'start' && (intent < 0.05 || (v > curveAt(c.speedCurve, c.n - 1) * 0.92 && T.x > c.n * 0.6) || (v >= intent * 0.97 && T.x > c.n * 0.3))) T.want = 0;
      if (T.kind === 'stop' && (intent > 0.3 || (!moving && ctx.guardW > .05))) T.want = 0;
      // the loops follow the clip's stride (its phase), so the hand-over is in step
      const cp = T.want ? c.phase[Math.min(c.n - 1, Math.round(T.x))] : -1;
      if (cp >= 0 && T.kind === 'start') {
        const correction = wrap((cp - frac(s.phase)) * TAU) / TAU;
        s.phase += clamp(correction * T.w, -dt * cadence * .65, dt * .9);
      }
    }
    T.w += ((T.want ? 1 : 0) - T.w) * (1 - Math.exp(-dt * (T.want ? 9 : 7)));
    sample(c, T.x, pT);
    blend(pL, pT, T.w, pL);
    if (!T.want && T.w < 0.01) M.tr = null;
  }
  // ---- jump clip over the gait ----
  const J = ch.jump;
  if (J) {
    if (M.jumpPh == null) {   // it begins: the leap goes off the foot that is coming down
      const leap = J.kind === 'run';
      M.jumpMirror = leap && Math.abs(frac(s.phase) - 0.5) < 0.25;
      M.jumpClip = CLIPS[leap ? (M.jumpMirror ? 'jump_run_m' : 'jump_run') : 'jump_stand'] || null;
      if (M.tr) M.tr.want = 0;
    }
    const jc = M.jumpClip; let wT = 0;
    if (jc) {
      const jd = Math.max(0.01, J.dur), k = clamp(J.t / jd, 0, 1), leap = jc.name !== 'jump_stand';
      wT = 1;
      if (J.phase === 'pre') M.jumpX = jc.take * k;
      else if (J.phase === 'air') M.jumpX = jc.take + (jc.land - jc.take) * clamp(J.u || 0, 0, 1);
      else {
        // the landing: the leap's step by the share of it he has covered, the stand's by the clock
        const tail = jc.n - 1 - jc.land;
        M.jumpX = jc.land + (leap ? tail * k : Math.min(tail, J.t * (jc.n - 1) / jc.dur));
        wT = 1 - sstep(leap ? jd * (1 - JUMP_OUT_RUN) : jd - JUMP_OUT_STAND, jd, J.t);
        if (M.jumpPh !== 'land' && leap) s.phase = JUMP_LAND_PHASE + (M.jumpMirror ? 0.5 : 0);
      }
    }
    M.jumpPh = J.phase;
    // Reach the authored pose by toe-off and release it fully at the end
    // of the landing. Falls have no gather, so ease into those separately.
    if (J.fall && J.phase === 'air') M.jumpW += (wT - M.jumpW) * (1 - Math.exp(-dt / JUMP_IN));
    else M.jumpW = J.phase === 'pre' ? wT * sstep(0, Math.min(.13, J.dur), J.t) : wT;
  } else { M.jumpPh = null; M.jumpW += (0 - M.jumpW) * (1 - Math.exp(-dt * 8)); }
  if (M.jumpW > 0.005 && M.jumpClip) { sample(M.jumpClip, M.jumpX, pJ); blend(pL, pJ, M.jumpW, pL); } else M.jumpW = 0;
  // ---- aiming: the upper body is held near the idle pose (the aim layer then raises the arms) ----
  const holdW = Math.max(aimW, ctx.guardW || 0);   // (a raised guard too: fists and knife)
  if (holdW > 0.001) {
    const k = 0.85 * holdW, Q = pL.q, I = pI.q;
    for (const bi of UPPER) { const o = bi * 4, sg = Q[o] * I[o] + Q[o + 1] * I[o + 1] + Q[o + 2] * I[o + 2] + Q[o + 3] * I[o + 3] < 0 ? -k : k, u = 1 - k; let X = Q[o] * u + I[o] * sg, Y = Q[o + 1] * u + I[o + 1] * sg, Z = Q[o + 2] * u + I[o + 2] * sg, W = Q[o + 3] * u + I[o + 3] * sg; const l = 1 / Math.hypot(X, Y, Z, W); Q[o] = X * l; Q[o + 1] = Y * l; Q[o + 2] = Z * l; Q[o + 3] = W * l; }
  }
  // ---- write the bones ----
  for (let k = 0; k < NB; k++) b[BONES[k]].quaternion.fromArray(pL.q, k * 4);
  b.hips.position.fromArray(pL.p);
  alignTorso(M, b, dt, v, holdW, ctx.guardW || 0);
  const sprint = Math.max(0, v - fastest.speed) * (1 - holdW) * (1 - M.jumpW);
  if (sprint > 0) {
    const sFac = clamp(sprint, 0, 1.3);
    for (const [arm, fore] of [[b.upperarmL, b.forearmL], [b.upperarmR, b.forearmR]]) {
      const swing = clamp(arm.quaternion.x * .42, -.19, .19);
      arm.rotateX(swing * sFac * .45);
      fore.rotateX(-clamp(Math.abs(swing) * .65, 0, .12) * sFac);
    }
  }
  bodyDynamics(M, b, dt, v, g, s, holdW, wIdle);
  gaze(M, b, dt, wIdle, v, holdW);
  const yb = M.yawOff + M.legYaw;
  if (Math.abs(yb) > 1e-4) {
    b.hips.quaternion.premultiply(_q.setFromAxisAngle(_y, yb)); b.hips.position.applyAxisAngle(_y, yb);
    if (Math.abs(M.legYaw) > 1e-4) { const l = M.legYaw; b.spine1.quaternion.premultiply(_q.setFromAxisAngle(_y, -0.45 * l)); b.spine2.quaternion.premultiply(_q.setFromAxisAngle(_y, -0.3 * l)); b.spine3.quaternion.premultiply(_q.setFromAxisAngle(_y, -0.25 * l)); }
  }
  // Settle into a staggered guard through the legs, keeping the spine long.
  M.guard = (ctx.guardW || 0) * wIdle * (1 - M.jumpW) * (1 - (M.tr?.w || 0));
  const weight = (ctx.guardW || 0) * (1 - M.jumpW);
  const side = s.punchSide ? -1 : 1;
  const transfer = weight * (s.drive + .55*s.sweep);
  M.shift = side * (.065*transfer - .038*s.coil*weight);
  // Stay low until the trailing leg has stepped back under the body.
  M.brace = Math.max(M.guard, (M.brace || 0) - dt*1.75) * (1-M.jumpW);
  M.drop = .043*M.brace + .042*s.coil*weight + .023*transfer;
  M.wide = .077*M.guard + .128*(weight-M.guard)*Math.max(s.coil,s.drive,s.sweep);
  M.advance = -.02*M.guard + .077*transfer;
  b.hips.position.add(_v.set(M.shift, -M.drop, M.advance));
  // Turn the pelvis below the spine, keeping the stride in travel space.
  s.pivot = side * (.31*transfer - .235*s.coil*weight);
  if (s.pivot) {
    _q.setFromAxisAngle(_y, s.pivot);
    b.hips.quaternion.multiply(_q);
    _q.invert();
    b.thighL.quaternion.premultiply(_q);
    b.thighR.quaternion.premultiply(_q);
  }
  M.cw[0] = pL.c[0]; M.cw[1] = pL.c[1];
  M.standing = !ch.jump && !moving && (!T || T.kind !== 'start');
  return M;
}
const _turnR = [0, 0, 0];

// Retarget forward pitch in character space. A local offset at each vertebra
// would stack on the pitch already in the pelvis and arch the lower back.
// Keep the clip's shoulder rotation, side bend and a small amount of stride motion.
const _qc = new THREE.Quaternion(), _qn = new THREE.Quaternion(), _ax = new THREE.Vector3(), _fw = new THREE.Vector3();
const CHAIN = ['hips', 'spine1', 'spine2', 'spine3'];
const TORSO = ['spine1', 'spine2', 'spine3', 'neck'];
function alignTorso(M, b, dt, v, hold, guard) {
  const pace = .04 + .025 * sstep(0, 1.5, v) + .165 * sstep(1.5, 6, v);
  const target = pace * (1 - hold) + .04 * hold + .045 * guard;
  M.tilt += (target - M.tilt) * (1 - Math.exp(-dt * 10));
  const weight = (1 - M.jumpW) * Math.max(sstep(0, .28, v), M.tr?.w || 0, hold);
  if (weight < .001) return;
  // Rotate around the line through the two hip sockets. Undo that rotation
  // on each thigh so the world-space legs keep the original stride.
  const pelvis = b.hips.quaternion;
  _fw.set(0, 1, 0).applyQuaternion(pelvis);
  const excess = Math.atan2(_fw.z, _fw.y) - M.tilt;
  const angle = clamp(-.72 * excess, -.22, .22) * weight * sstep(0, .65, v);
  const pivot = b.thighL.position;
  b.hips.position.add(_fw.copy(pivot).applyQuaternion(pelvis));
  pelvis.multiply(_q.setFromAxisAngle(_x, angle));
  b.hips.position.sub(_fw.copy(pivot).applyQuaternion(pelvis));
  _q.invert();
  b.thighL.quaternion.premultiply(_q);
  b.thighR.quaternion.premultiply(_q);
  b.spine1.quaternion.premultiply(_q);

  _qc.copy(pelvis);
  for (const name of TORSO) {
    const joint = b[name].quaternion;
    _fw.set(0, 1, 0).applyQuaternion(_qn.copy(_qc).multiply(joint));
    const pitch = Math.atan2(_fw.z, _fw.y);
    const goal = name === 'neck' ? .045 + .32 * M.tilt : M.tilt;
    const delta = pitch - goal;
    // Preserve organic lumbar/thoracic flex & bounce while keeping chest balanced over pelvis
    const keep = name === 'spine3' ? .14 : name === 'neck' ? .18 : .30;
    const correction = (keep * delta + (1 - keep) * .035 * Math.tanh(delta * 4) - delta) * weight;
    _ax.copy(_x).applyQuaternion(_q2.copy(_qc).invert());
    joint.premultiply(_q.setFromAxisAngle(_ax, correction));
    _qc.multiply(joint);
  }
}

// Critically-damped spring step (frame-rate independent across 30/60/120 Hz)
function stepSpring(x, v, target, wn, zeta, dt) {
  const h = Math.min(dt, 0.05);
  const f = 1 + 2 * h * zeta * wn, oo = h * wn * wn, hoo = h * oo, det = f + hoo;
  const nx = (f * x + h * v + hoo * target) / det;
  const nv = (v + oo * (target - x)) / det;
  return [nx, nv];
}
const _z = new THREE.Vector3(0, 0, 1);
// GTA V-style weight, inertia, and secondary flexibility:
//  1) Acceleration / braking spine lag across spine1..3 + neck counterbalance
//  2) Footstep touchdown impact wave (pelvis give, subtle lumbar dip, clavicle drop, head bob)
//  3) Head-leads-shoulders-leads-hips steering + centripetal turn banking
//  4) Forearm & wrist pendulum follow-through
function bodyDynamics(M, b, dt, v, g, s, holdW, wIdle) {
  if (dt < 1e-4) return;
  const free = (1 - holdW) * (1 - M.jumpW);
  const dtSafe = Math.max(dt, 1 / 240);

  // 1. Longitudinal acceleration / braking inertia
  const rawAcc = clamp((v - (M.prevV ?? v)) / dtSafe, -7, 7);
  M.prevV = v;
  [M.accS, M.accV] = stepSpring(M.accS || 0, M.accV || 0, rawAcc * free, 10, 0.85, dt);
  const accPitch = clamp(M.accS * 0.0065, -0.032, 0.032);

  // 2. Footstep impact wave on heel strike (cw rising across 0.5 while moving)
  const cw = M.cw || [1, 1], pcw = M.prevCw || [1, 1];
  if (v > 0.35 && free > 0.2) {
    for (let side = 0; side < 2; side++) {
      if (cw[side] >= 0.5 && pcw[side] < 0.5) {
        const kick = clamp(0.32 + v / 6.0, 0.32, 1.15);
        M.impV = (M.impV || 0) + kick * 12.0;
        M.impSide = side === 0 ? 1 : -1; // +1 left plant, -1 right plant
      }
    }
  }
  pcw[0] = cw[0]; pcw[1] = cw[1]; M.prevCw = pcw;
  [M.impS, M.impV] = stepSpring(M.impS || 0, M.impV || 0, 0, 20, 0.72, dt);
  const imp = clamp(M.impS, -0.35, 1.1) * free * (1 - wIdle);

  // 3. Steering yaw anticipation & turn banking (head -> shoulders -> torso)
  const gy = g ? g.rotation.y : 0;
  const rawTurn = g ? clamp(wrap(gy - (M.prevG ?? gy)) / dtSafe, -3.5, 3.5) : clamp(s.turn || 0, -3.5, 3.5);
  M.prevG = gy;
  [M.turnS, M.turnV] = stepSpring(M.turnS || 0, M.turnV || 0, rawTurn * free, 9.5, 0.88, dt);
  const tYaw = clamp(M.turnS, -2.5, 2.5);
  const bank = clamp(tYaw * clamp(v, 0, 6) * 0.024, -0.14, 0.14);

  if (free > 0.01) {
    // Pelvis subtle impact compression
    b.hips.position.y -= 0.0065 * imp;
    // Spine flex (accel/brake + impact give + turn twist + centripetal bank)
    const sp1X = accPitch * 0.35 + 0.014 * imp;
    const sp2X = accPitch * 0.40 + 0.012 * imp;
    const sp3X = accPitch * 0.25 + 0.008 * imp;
    const spZ = -bank + (M.impSide || 1) * 0.016 * imp;
    b.spine1.quaternion.multiply(_q.setFromAxisAngle(_x, sp1X)).multiply(_q2.setFromAxisAngle(_z, spZ * 0.38)).multiply(_q.setFromAxisAngle(_y, tYaw * 0.028));
    b.spine2.quaternion.multiply(_q.setFromAxisAngle(_x, sp2X)).multiply(_q2.setFromAxisAngle(_z, spZ * 0.36)).multiply(_q.setFromAxisAngle(_y, tYaw * 0.042));
    b.spine3.quaternion.multiply(_q.setFromAxisAngle(_x, sp3X)).multiply(_q2.setFromAxisAngle(_z, spZ * 0.26)).multiply(_q.setFromAxisAngle(_y, tYaw * 0.055));
    // Clavicle drop on footstep landing + slight opposing roll during turns
    const clDrop = 0.032 * imp;
    b.clavL.quaternion.multiply(_q.setFromAxisAngle(_z, -clDrop - bank * 0.12));
    b.clavR.quaternion.multiply(_q.setFromAxisAngle(_z, clDrop - bank * 0.12));
    // Head-leads-shoulders steering anticipation + level horizon counter-bank + step bob
    b.neck.quaternion.multiply(_q.setFromAxisAngle(_y, tYaw * 0.075)).multiply(_q2.setFromAxisAngle(_z, bank * 0.45)).multiply(_q.setFromAxisAngle(_x, -accPitch * 0.35 + 0.018 * imp));
    b.head.quaternion.multiply(_q.setFromAxisAngle(_y, tYaw * 0.11)).multiply(_q2.setFromAxisAngle(_z, bank * 0.35));

    // 4. Forearm & wrist pendulum follow-through from upper-arm swing velocity
    const aPrev = M.armPrev || (M.armPrev = [0, 0]), aLag = M.armLag || (M.armLag = [0, 0]);
    const arms = [[b.upperarmL, b.forearmL, b.handL], [b.upperarmR, b.forearmR, b.handR]];
    const kLag = 1 - Math.exp(-dt * 12);
    for (let i = 0; i < 2; i++) {
      const [ua, fa, ha] = arms[i];
      // Approximate upperarm forward/back pitch via local quaternion x*w
      const pitch = 2 * Math.atan2(ua.quaternion.x, Math.max(1e-4, Math.abs(ua.quaternion.w)));
      const vel = clamp((pitch - aPrev[i]) / dtSafe, -6, 6);
      aPrev[i] = pitch;
      aLag[i] += (vel - aLag[i]) * kLag;
      const lag = clamp(aLag[i] * 0.015, -0.075, 0.075) * free * (1 - wIdle);
      fa.quaternion.multiply(_q.setFromAxisAngle(_x, -lag));
      ha.quaternion.multiply(_q.setFromAxisAngle(_x, -lag * 1.45));
    }
  }
}

// Level gaze with slight nods and occasional glances while idle.
function gaze(M, b, dt, wIdle, v, holdW) {
  _qc.identity(); for (const n of CHAIN) _qc.multiply(b[n].quaternion);       // the neck's parent, in the body's frame
  _qn.copy(_qc).multiply(b.neck.quaternion).multiply(b.head.quaternion);
  _fw.set(0, 0, 1).applyQuaternion(_qn); const pitch = Math.atan2(-_fw.y, Math.hypot(_fw.x, _fw.z));   // (+ = chin down)
  M.gzP = M.gzP == null ? pitch : M.gzP + (pitch - M.gzP) * (1 - Math.exp(-dt / 1.1));
  // standing: now and then a look to one side or the other, held, then back (the head turns, the eyes lead it)
  M.gzT = (M.gzT ?? 3) - dt;
  if (M.gzT <= 0) { const r = Math.sin(M.idleT * 12.9898) * 43758.5453, u = r - Math.floor(r); M.gzY = Math.abs(M.gzY || 0) > 0.05 ? 0 : (u - 0.5) * 0.9; M.gzT = M.gzY ? 1.2 + 1.5 * u : 2.5 + 3 * u; }
  M.gzYs = (M.gzYs || 0) + ((M.gzY || 0) * wIdle * (1 - holdW) - (M.gzYs || 0)) * (1 - Math.exp(-dt * 3.5));
  const want = 0.07 * wIdle + 0.10 * (1 - wIdle) * Math.min(1, v / 1.5) + 0.04 * (1 - wIdle) * (1 - Math.min(1, v / 1.5));
  const c = clamp(want * (1 - holdW) + 0.02 * holdW - M.gzP - 0.38 * (1 - holdW) * (pitch - M.gzP), -0.8, 0.8) + 0.015 * (1 - holdW) * Math.sin(M.idleT * 0.37) * wIdle;   // (and a slight drift of its own)
  // about the body's left-right axis, in each bone's parent frame
  _ax.set(1, 0, 0).applyQuaternion(_q2.copy(_qc).invert()); b.neck.quaternion.premultiply(_q.setFromAxisAngle(_ax, 0.4 * c));
  _qc.multiply(b.neck.quaternion); _ax.set(1, 0, 0).applyQuaternion(_q2.copy(_qc).invert()); b.head.quaternion.premultiply(_q.setFromAxisAngle(_ax, 0.6 * c));
  if (Math.abs(M.gzYs) > 1e-4) { _ax.set(0, 1, 0).applyQuaternion(_q2.copy(_qc).invert()); b.head.quaternion.premultiply(_q.setFromAxisAngle(_ax, 0.7 * M.gzYs)); b.neck.quaternion.premultiply(_q.setFromAxisAngle(_ax.set(0, 1, 0).applyQuaternion(_q2.copy(_qc).multiply(_qs.copy(b.neck.quaternion).invert()).invert()), 0.3 * M.gzYs)); }
}

// Hands a foot that something else has been placing (getting out of a car: src/game/doors.js) back to the foot holding
// below, planted where it stands: its heel at the ankle's point less the heel's reach behind it (side 0 left, 1 right;
// x, z: the ankle in the world; h: the foot's heading in the world)
export function plantFoot(s, side, x, z, h, sc = 1) {
  const M = s.mo; if (!M) return;
  const F = M.feet[side]; F.lock = true; F.step = -1; F.k = 0; F.ox = F.oz = F.ox0 = F.oz0 = 0; F.rt = 1;
  F.wx = x - 0.07 * sc * Math.sin(h); F.wz = z - 0.07 * sc * Math.cos(h);
}
// Holds planted feet in the world (called after the hips have been finally placed). H: { fk, ik2 } from anim.js.
export function leadFeet(ch, s, b, g, dt, legIK, H) {
  const M = s.mo; if (!M) return;
  const sc = ch.spec && ch.spec.build ? ch.spec.build.height : 1, on = legIK > 0.02 && g && !(ch.jump && ch.jump.phase === 'air') && dt > 2e-4 && !s.tread;   // (in the air the jump clip has the legs)
  // how much the feet are held at all: eased in and out (a fall, a car seat, a jump take the legs over gradually)
  const hold = on ? Math.min(1, legIK * 1.5) : 0;
  if (on && ch.jump && ch.jump.phase === 'land') M.ikW = hold;   // touchdown: the feet take the ground where they meet it, at once (eased in, they slid 2 to 4 cm)
  else M.ikW = (M.ikW ?? 0) + (hold - (M.ikW ?? 0)) * (1 - Math.exp(-dt * 14));
  const W = M.ikW;
  const ry = g ? g.rotation.y : 0, cy = Math.cos(ry), sy = Math.sin(ry);
  for (let side = 0; side < 2; side++) {
    const F = M.feet[side], sgn = side ? -1 : 1, thigh = side ? b.thighR : b.thighL, shin = side ? b.shinR : b.shinL, foot = side ? b.footR : b.footL;
    if (!on && W < 0.02) { F.lock = false; F.step = -1; F.ox = F.oz = 0; F.dy = 0; continue; }
    if (!g) continue;
    H.fk(foot, _a, _qf);
    if ((M.guard > .001 || M.drop > .001) && on) {
      // The existing step solver moves one planted shoe at a time.
      // Undo the pelvis displacement at the ankle, including the hip socket's arc.
      _k.copy(thigh.position).applyAxisAngle(_y,-s.pivot).sub(thigh.position).applyQuaternion(b.hips.quaternion);
      const target = _v.set(_a.x + sgn*M.wide - M.shift, _a.y + M.drop,
        _a.z + sgn*.155*M.guard - M.advance).add(_k);
      legSwing(thigh, shin, foot, target, sgn, b, H);
      H.fk(foot, _a, _qf);
    }
    H.fk(side ? b.toeR : b.toeL, _t, _qt);   // the clip's ankle, foot and toes, in character space
    // the sole: heel, ball and toe tip; whichever is lowest is the point the foot stands on (it pivots heel, then ball, then tip)
    _s[0].set(0, -0.085, -0.07).applyQuaternion(_qf).add(_a); _s[1].set(0, -0.03, 0).applyQuaternion(_qt).add(_t); _s[2].set(0, -0.03, 0.075).applyQuaternion(_qt).add(_t);
    let k = 0; for (let j = 1; j < 3; j++) if (_s[j].y < _s[k].y) k = j;
    const P = _s[k], pwx = g.position.x + (P.x * cy + P.z * sy) * sc, pwz = g.position.z + (-P.x * sy + P.z * cy) * sc;
    // down when the clips say so and the sole is at the ground (a foot the blend still holds in the air waits), or
    // while a held foot is still on it
    const awx = g.position.x + (_a.x * cy + _a.z * sy) * sc, awz = g.position.z + (-_a.x * sy + _a.z * cy) * sc;
    const fv = F.ppx === undefined ? 0 : Math.hypot(awx - F.ppx, awz - F.ppz) / Math.max(dt, 1e-3); F.ppx = awx; F.ppz = awz;
    const descending = _a.y < (F.pay ?? _a.y); F.pay = _a.y;   // (only a foot coming down to land, never one just lifted off)
    // (a heel that touches and has all but stopped is down from that moment, even a frame or two before the clip says so)
    const down = on && ((M.cw[side] >= 0.5 && (F.lock || P.y < 0.03)) || (F.lock && P.y < 0.012) || (!F.lock && P.y < 0.012 && descending && fv < 1.2 && (F.rt ?? 1) > 0.25));
    let tx = _a.x, tz = _a.z, lift = 0;
    if (down) {
      if (!F.lock) {   // put down where it is shown now (the clip's place plus whatever offset it is still easing off)
        F.lock = true; F.wx = pwx + (F.ox * cy + F.oz * sy) * sc; F.wz = pwz + (-F.ox * sy + F.oz * cy) * sc; F.ox = F.oz = F.ox0 = F.oz0 = 0; F.k = k; F.step = -1;
      }
      else if (F.step >= 0) F.k = k;   // (mid-step the anchor is being carried anyway)
      else if (k !== F.k) {   // the weight rolls onto another point of the sole: the anchor moves by the distance between them
        const ox = P.x - _s[F.k].x, oz = P.z - _s[F.k].z; F.wx += (ox * cy + oz * sy) * sc; F.wz += (-ox * sy + oz * cy) * sc; F.k = k;
      }
      let dx = (F.wx - g.position.x) / sc, dz = (F.wz - g.position.z) / sc; tx = dx * cy - dz * sy - (P.x - _a.x); tz = dx * sy + dz * cy - (P.z - _a.z);
      if (F.step >= 0) {   // standing: a step, the ankle carried from where it stood to where the clip has it now
        F.step += dt / (M.guard > .1 ? .18 : .26); const q = Math.min(1, F.step), e = q * q * (3 - 2 * q), awx0 = g.position.x + (_a.x * cy + _a.z * sy) * sc, awz0 = g.position.z + (-_a.x * sy + _a.z * cy) * sc;
        dx = (F.sx + (awx0 - F.sx) * e - g.position.x) / sc; dz = (F.sz + (awz0 - F.sz) * e - g.position.z) / sc; tx = dx * cy - dz * sy; tz = dx * sy + dz * cy;
        lift = 0.05 * Math.sin(Math.PI * q) / sc;
        if (q >= 1) { F.step = -1; F.wx = pwx; F.wz = pwz; F.k = k; }
      }
      const dev = Math.hypot(tx - _a.x, tz - _a.z);
      if (F.step < 0 && M.standing && dev > 0.045 && !M.feet[1 - side].lift && (M.feet[1 - side].step < 0)) { F.step = 0; F.sx = g.position.x + (tx * cy + tz * sy) * sc; F.sz = g.position.z + (-tx * sy + tz * cy) * sc; }
      else if (F.step < 0 && (dev > 0.24 || (!M.standing && Math.abs(tx - _a.x) > 0.13))) { F.lock = false; F.ox0 = F.ox = tx - _a.x; F.oz0 = F.oz = tz - _a.z; F.rt = 0; }   // too far to hold (esp. laterally on turns): release so legs never straddle wide
    } else if (F.lock) { F.lock = false; F.step = -1; const dx = (F.wx - g.position.x) / sc, dz = (F.wz - g.position.z) / sc; const Pk = _s[F.k ?? k]; F.ox0 = F.ox = dx * cy - dz * sy - Pk.x; F.oz0 = F.oz = dx * sy + dz * cy - Pk.z; F.rt = 0; }   // (the anchor is of the point it last stood on)
    F.lift = lift > 0;
    // a foot let go eases back onto the clip over 0.22 s, starting gently (an abrupt start reads as a kick at the knee)
    if (!F.lock) { F.rt = (F.rt ?? 1) + dt; const q = Math.min(1, F.rt / 0.22), kk = 1 - q * q * (3 - 2 * q); F.ox = (F.ox0 || 0) * kk; F.oz = (F.oz0 || 0) * kk; tx = _a.x + F.ox; tz = _a.z + F.oz; }
    // the ground: a planted foot stands on it (eased on over a few frames), and no foot goes into it
    F.pin = F.lock && F.step < 0 ? 1 : 0;
    // and a foot still swinging fast over the ground is held a little clear of it until it slows to land
    const clear = F.lock || !descending || (F.rt ?? 1) < 0.15 ? 0 : Math.min(0.02, Math.max(0, fv - 0.8) * 0.01) / sc;
    // (eased: near full stretch a centimetre of ankle height is many degrees of knee)
    // A curb can be under just one boot. Probe the planted contact point
    // instead of raising both feet when the centre of the body crosses it.
    let floor = 0;
    if (on && ch.footSupport && !ch.feetT && P.y < .28) {
      const x = F.pin ? F.wx : pwx, z = F.pin ? F.wz : pwz;
      const height = ch.footSupport(x, z, g.position.y + .22) - g.position.y;
      if (Math.abs(height) < .23) floor = height / sc;
    }
    const dyT = (F.pin ? floor - P.y : Math.max(0, floor + clear - P.y)) + lift; F.dy = F.lock ? dyT : (F.dy || 0) + (dyT - (F.dy || 0)) * (1 - Math.exp(-dt * 30));   // (planted: on the ground at once)
    const ex = (tx - _a.x) * W, ez = (tz - _a.z) * W, ey = F.dy * W; F.e = [ex, ez, ey];
    if (Math.hypot(ex, ez, ey) < 1e-5) continue;   // the clip's own leg
    legSwing(thigh, shin, foot, _v.set(_a.x + ex, _a.y + ey, _a.z + ez), sgn, b, H);
  }
}
// Two-bone IK that only swings the thigh and the shin (their twist stays the clip's, so the correction fades to nothing
// as the target comes back to the clip's ankle, with no jump when it is switched off); the knee stays on the side of the
// hip-ankle line the clip has it, the foot keeps its angle to the ground.
const _H = new THREE.Vector3(), _K0 = new THREE.Vector3(), _A0 = new THREE.Vector3(), _K = new THREE.Vector3(), _u = new THREE.Vector3(), _d1 = new THREE.Vector3(), _d2 = new THREE.Vector3();
const _qp = new THREE.Quaternion(), _qth = new THREE.Quaternion(), _qsh = new THREE.Quaternion(), _qft = new THREE.Quaternion(), _D1 = new THREE.Quaternion(), _D2 = new THREE.Quaternion(), _qtmp = new THREE.Quaternion();
function legSwing(thigh, shin, foot, T, sgn, b, H) {
  H.fk(thigh, _H, _qth); H.fk(shin, _K0, _qsh); H.fk(foot, _A0, _qft); _qp.copy(_qth).multiply(_qtmp.copy(thigh.quaternion).invert());   // (the hips' orientation)
  const a = _K0.distanceTo(_H), c = _A0.distanceTo(_K0);
  _u.copy(T).sub(_H); let L = _u.length(); _u.multiplyScalar(1 / Math.max(L, 1e-6)); L = clamp(L, Math.abs(a - c) + 1e-3, (a + c) * 0.9995);
  // the knee's side: off the clip's own hip-ankle line (and a little forward, so a straight leg has one), then off the new line
  _d1.copy(_A0).sub(_H).normalize(); _pole.copy(_K0).sub(_H); _pole.addScaledVector(_d1, -_pole.dot(_d1));
  _d2.set(sgn * 0.14, 0, 1).applyQuaternion(_qp).normalize(); _pole.addScaledVector(_d2, 0.02);
  _pole.addScaledVector(_u, -_pole.dot(_u)); if (_pole.lengthSq() < 1e-10) _pole.copy(_d2).addScaledVector(_u, -_u.dot(_d2));
  _pole.normalize();
  const x = (a * a - c * c + L * L) / (2 * L), h = Math.sqrt(Math.max(0, a * a - x * x));
  _K.copy(_H).addScaledVector(_u, x).addScaledVector(_pole, h);
  _D1.setFromUnitVectors(_d1.copy(_K0).sub(_H).normalize(), _d2.copy(_K).sub(_H).normalize());
  thigh.quaternion.copy(_qtmp.copy(_qp).invert().multiply(_D1).multiply(_qth));   // local = hips^-1 * D1 * thigh
  const qth2 = _qth.premultiply(_D1);   // the thigh's new orientation
  _d1.copy(_A0).sub(_K0).applyQuaternion(_D1).normalize(); _d2.copy(_H).addScaledVector(_u, L).sub(_K).normalize();
  _D2.setFromUnitVectors(_d1, _d2);
  shin.quaternion.copy(_qtmp.copy(qth2).invert().multiply(_D2).multiply(_D1).multiply(_qsh));
  _qsh.premultiply(_D1).premultiply(_D2);
  foot.quaternion.copy(_qtmp.copy(_qsh).invert().multiply(_qft));   // the foot keeps the clip's angle to the ground
}

// In the air the jump clip has the legs; the captured feet are pitched (toes down in flight, a heel or toe low on
// landing), so after it no sole point may be below the ground under him (gy: the ground's height in character space).
export function leadGround(ch, b, H, gy, g, from) {
  const sc = ch.spec && ch.spec.build ? ch.spec.build.height : 1;
  for (let side = 0; side < 2; side++) {
    const thigh = side ? b.thighR : b.thighL, shin = side ? b.shinR : b.shinL, foot = side ? b.footR : b.footL;
    H.fk(foot, _a, _qf); H.fk(side ? b.toeR : b.toeL, _t, _qt);
    _s[0].set(0, -0.085, -0.07).applyQuaternion(_qf).add(_a); _s[1].set(0, -0.03, 0).applyQuaternion(_qt).add(_t); _s[2].set(0, -0.03, 0.075).applyQuaternion(_qt).add(_t);
    // each sole point over its own ground: walked off an edge, a point still behind it is over the top he left
    let need = 0;
    const ry = g ? g.rotation.y : 0, cy = Math.cos(ry), sy = Math.sin(ry), dxF = from && g ? g.position.x - from.x : 0, dzF = from && g ? g.position.z - from.z : 0, dl = Math.hypot(dxF, dzF) || 1;
    for (let j = 0; j < 3; j++) {
      let gj = gy;
      if (from && g) { const wx = g.position.x + (_s[j].x * cy + _s[j].z * sy) * sc, wz = g.position.z + (-_s[j].x * sy + _s[j].z * cy) * sc; if (((wx - from.x) * dxF + (wz - from.z) * dzF) / dl < 0.06) gj = Math.max(gj, (from.y - g.position.y) / sc + 0.002); }
      need = Math.max(need, gj - _s[j].y);
    }
    if (need > 0) legSwing(thigh, shin, foot, _v.set(_a.x, _a.y + need, _a.z), side ? -1 : 1, b, H);
  }
}
