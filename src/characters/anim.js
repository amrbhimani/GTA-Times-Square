// Procedural animation. Every frame the pose is rebuilt from scratch: locomotion (gait with leg
// IK so a planted foot never slides), idle, then layers for aiming, one-shots and states.
import * as THREE from 'three';
import { throwWeight, throwWind, throwCast, throwFollow } from './throw_motion.js';

import { gunMatrixForHand } from './hand.js';
import { HOLDS, LEFT_IN_GUN, buttOf } from './weapons_geo.js';
export { LEFT_IN_GUN };
import { UMB } from './body.js';
import { leadPose, leadFeet, leadGround, MOCAP_READY } from './mocap/lead.js';
import { CAR_CLIPS, makeCarPose, sampleCarClip, applyCarPose } from './mocap/car.js';
const _carPose = makeCarPose();
// ?mocap=0 brings back the procedural gait for the lead (before / after pictures)
const MOCAP_ON = MOCAP_READY && !(typeof location !== 'undefined' && /[?&]mocap=0\b/.test(location.search));
const MOCAP_FEET = !(typeof location !== 'undefined' && /[?&]mocapfeet=0\b/.test(location.search));   // (?mocapfeet=0: the clips' own legs, no foot holding)

const V = () => new THREE.Vector3(), Q = () => new THREE.Quaternion();
const _a = V(), _b = V(), _c = V(), _d = V(), _e = V(), _f = V(), _t = V(), _p = V(), _x = V(), _y = V(), _z = V();
const _qp = Q(), _qu = Q(), _ql = Q(), _q1 = Q(), _q2 = Q(), _q3 = Q(), _qs = Q(), _qa = Q();
const _m = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _eu = new THREE.Euler();
const XA = new THREE.Vector3(1, 0, 0), YA = new THREE.Vector3(0, 1, 0), ZA = new THREE.Vector3(0, 0, 1);
const stack = [];
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const lerp = (a, b, t) => a + (b - a) * t, clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const frac = (x) => x - Math.floor(x);
const TAU = Math.PI * 2;

// position and orientation of a bone in character space (the space of the model group)
export function fk(bone, pos, quat) {
  let n = 0; for (let x = bone; x && x.isBone; x = x.parent) stack[n++] = x;
  pos.set(0, 0, 0); quat.identity();
  for (let i = n - 1; i >= 0; i--) { const x = stack[i]; pos.add(_t.copy(x.position).applyQuaternion(quat)); quat.multiply(x.quaternion); }
}
// quaternion whose -Y axis lies along d and whose X axis is as close to x as possible
function frame(d, x, out) {
  _y.copy(d).negate(); _x.copy(x).addScaledVector(_y, -x.dot(_y));
  if (_x.lengthSq() < 1e-8) _x.set(1, 0, 0).addScaledVector(_y, -_y.x); _x.normalize();
  _z.crossVectors(_x, _y);
  return out.setFromRotationMatrix(_m.makeBasis(_x, _y, _z));
}
// two-bone IK in character space. Leaves the lower bone's character-space orientation in _ql.
export function ik2(upper, lower, end, target, pole, hingeSign, soft = 0.965) {
  fk(upper.parent, _a, _qp);
  _a.add(_t.copy(upper.position).applyQuaternion(_qp));
  const a = lower.position.length(), b = end.position.length();
  _b.copy(target).sub(_a); let dist = Math.max(_b.length(), Math.abs(a - b) + 1e-3); const full = a + b, r0 = full * soft;
  if (dist > r0) dist = r0 + (full * 0.9995 - r0) * (1 - Math.exp(-(dist - r0) / (full - r0)));   // the last few percent of reach are approached, never hit: a limb coming straight does not snap
  _b.normalize();
  const angA = Math.acos(clamp((a * a + dist * dist - b * b) / (2 * a * dist), -1, 1));
  _c.crossVectors(_b, pole); if (_c.lengthSq() < 1e-8) _c.set(1, 0, 0); _c.normalize();
  _d.copy(_b).applyAxisAngle(_c, angA);                                   // upper direction
  _e.copy(_a).addScaledVector(_d, a);                                     // elbow / knee
  _f.copy(_a).addScaledVector(_b, dist).sub(_e).normalize();              // lower direction
  _c.multiplyScalar(hingeSign);
  frame(_d, _c, _qu).multiply(frame(_p.copy(lower.position).normalize(), XA, _q1).invert());
  frame(_f, _c, _ql).multiply(frame(_p.copy(end.position).normalize(), XA, _q1).invert());
  upper.quaternion.copy(_qp).invert().multiply(_qu);
  lower.quaternion.copy(_qu).invert().multiply(_ql);
}
const setE = (bone, x, y, z, order = 'XYZ') => bone.quaternion.setFromEuler(_eu.set(x, y, z, order));
const addE = (bone, x, y, z) => bone.quaternion.multiply(_q1.setFromEuler(_eu.set(x, y, z, 'XYZ')));
const blendE = (bone, x, y, z, w, order = 'XYZ') => bone.quaternion.slerp(_q1.setFromEuler(_eu.set(x, y, z, order)), w);

// s from the punch to the fist's arrival: the fists' hitAt (src/game/weapons.js, godot weapons.gd), when the blow lands
export const PUNCH_HIT = 0.28;
// Holding aim retains a raised guard. A free swing starts and ends low.
const GUARD_LEAD = new THREE.Vector3(0.115, 0.195, 0.33), GUARD_REAR = new THREE.Vector3(-0.105, 0.19, 0.27);
const GUARD_POLE = new THREE.Vector3(0.08, -1, 0.1);
const GUARD_BLADE = -0.14, GUARD_SHRUG = 0.01;   // rad
const HAND_IN_GUN = gunMatrixForHand().clone().invert(), MAG_DOWN = [0, -1, 0];
const _gunM = new THREE.Matrix4(), _hm = new THREE.Matrix4(), _hp = V(), _hq = Q(), _hs = V(), _gq = Q(), _gp = V();
const _lm = new THREE.Matrix4(), _cp = V(), _cq = Q(), _cq2 = Q(), _cx = V(), _cy = V(), _cz = V(), ONE = new THREE.Vector3(1, 1, 1);

export function makeAnimState(seed) {
  return { speed: 0, strafe: 0, aiming: false, pitch: 0, crouch: 0, spd: 0, vx: 0, vz: 0, phase: seed * 0.37, t: seed * 10, seed, aimW: 0, aimHold: 0,
    act: null, actT: 0, shootT: 9, hitT: 9, handsW: 0, handsUp: false, seatW: 0, dieT: -1, turn: 0, lastHeading: null, settled: false,
    // feet: where each is planted in the world (lock), a step in progress (step 0..1), and the offset it left the ground with
    feet: [0, 1].map(() => ({ lock: false, wx: 0, wz: 0, wyaw: 0, step: -1, sx: 0, sz: 0, syaw: 0, ox: 0, oz: 0, oyaw: 0, lx: 0, lz: 0, lyaw: 0 })),
    ws: 0, lean: 0, lookTarget: 0, glance: 0, glanceChest: 0, gripW: 0, hitX: 0, hitZ: 1, lastX: null, lastZ: 0, stepCool: 0, prone: false,
    // weapons: two-handed carry, the last firearm held (the arms blend down from it), reload, melee guard and blows, a throw
    carryW: 0, gunHold: null, reloadT: 9, reloadDur: 1, guardW: 0, guardReady: 0, guardHold: 0, punchT: 9, punchSide: 1, throwT: 9 };
}

export function animate(ch, dt) {
  const s = ch.anim, b = ch.bones, H = ch.stowed ? HOLDS.fists : ch.hold || HOLDS.fists,   // (stowed: whatever he carries is put away, as when he gets into a car)
    gun = !!H.firearm, armed = !!(ch.spec && ch.spec.gun), holding = gun || !!H.blade || (!!H.thrown && ch.heldShown !== false);
  if (gun) s.gunHold = H;
  if (s.settled) return;
  s.t += dt;
  // ---- smoothed inputs -------------------------------------------------------------------
  // The game gives speed along the heading it has asked for; the body is still turning toward that heading, so the
  // travel direction is carried into the body's own frame (otherwise the legs stride one way while he moves another).
  const k = 1 - Math.exp(-dt * 13), g = ch.group || null;
  let hlag = g ? (ch.heading - g.rotation.y) % TAU : 0; if (hlag > Math.PI) hlag -= TAU; if (hlag < -Math.PI) hlag += TAU;
  const cl = Math.cos(hlag), sl = Math.sin(hlag);
  // speed and direction are eased separately: easing the vector would pass through a slower speed on every change of
  // direction, and the stride would shorten and lengthen again within a few frames
  const tvz = s.speed * cl - s.strafe * sl, tvx = s.speed * sl + s.strafe * cl, tm = Math.hypot(tvz, tvx);
  s.spdS = (s.spdS || 0) + (tm - (s.spdS || 0)) * k;
  if (tm > 0.05) { let da = (Math.atan2(tvx, tvz) - (s.dirA || 0)) % TAU; if (da > Math.PI) da -= TAU; if (da < -Math.PI) da += TAU; s.dirA = (s.spdS < 0.3 ? Math.atan2(tvx, tvz) : (s.dirA || 0) + da * (1 - Math.exp(-dt * 11))); }
  s.vz = s.spdS * Math.cos(s.dirA || 0); s.vx = s.spdS * Math.sin(s.dirA || 0);
  const spd = s.spdS, stopping = tm < 0.3 && spd > 0.12, signT = s.vz < -0.05 && Math.abs(s.vz) > Math.abs(s.vx) ? -1 : 1;
  s.signS = (s.signS || 1) + (signT - (s.signS || 1)) * (1 - Math.exp(-dt * 8)); const sign = s.signS;
  const move = sstep(0.05, 0.7, spd), run = sstep(2.6, 4.6, spd);
  const L = clamp(0.9 + 0.45 * spd, 0.9, 3.7), D = clamp(lerp(0.95, 0.8, Math.min(1, run * 1.6)) / L, 0.2, 0.6);   // a foot stays down for at most 95 cm of travel: what a leg can cover without being dragged
  const mo = MOCAP_ON && !!(ch.spec && ch.spec.lead);   // the lead walks, runs and stands from motion capture (mocap/lead.js)
  if (!mo) s.phase += dt * spd / L;
  if (!mo && spd < 0.12 && s.dieT < 0) s.phase = Math.floor(s.phase) + (s.ws > 0 ? 0.12 : 0.62);   // standing: ready to set off, the free leg just about to swing
  const ph = s.phase, dead = s.dieT >= 0;
  s.aimHold = Math.max(0, s.aimHold - dt);
  const wantAim = (s.aiming || s.aimHold > 0) && gun && !dead && ch.state === 'normal';
  s.aimW += ((wantAim ? 1 : 0) - s.aimW) * (1 - Math.exp(-dt * 8.5));
  s.handsW += ((s.handsUp && !dead ? 1 : 0) - s.handsW) * (1 - Math.exp(-dt * 7));
  // (ch.seatT, when set, is how far into the seated pose he is: the game drives it while he gets in or out of a car)
  const seatTarget = ch.state === 'driving' || s.act === 'enter_car' || ch.seatT > 0.5 ? 1 : 0;
  if (ch.seatT != null) s.seatW = ch.seatT; else s.seatW += (seatTarget - s.seatW) * (1 - Math.exp(-dt * 6));
  const aimW = s.aimW, seat = s.seatW;
  s.carryW += ((gun && H.two && !dead && ch.state === 'normal' && !seatTarget ? 1 : 0) - s.carryW) * (1 - Math.exp(-dt * 9));
  s.guardHold = Math.max(0, s.guardHold - dt);
  s.guardW += ((H.melee && (s.aiming || s.guardHold > 0) && !dead && ch.state === 'normal' && !seatTarget ? 1 : 0) - s.guardW) * (1 - Math.exp(-dt * 11));
  s.shootT += dt; s.hitT += dt; s.stepCool -= dt; s.reloadT += dt; s.punchT += dt; s.throwT += dt;
  // The pelvis and shoulders use the same swing clock. Weight moves
  // off the trailing leg just ahead of the hand reaching full extension.
  s.guardReady += ((s.aiming ? 1 : 0) - s.guardReady) * (1-Math.exp(-dt*16));
  const punch = H.melee && !H.blade && s.guardW > .001;
  const tPunch = s.punchT;
  s.coil = punch ? sstep(0,.15,tPunch) * (1-sstep(.15,PUNCH_HIT,tPunch)) : 0;
  s.drive = punch ? sstep(.13,PUNCH_HIT,tPunch) * (1-sstep(.31,.55,tPunch)) : 0;
  s.sweep = punch ? sstep(PUNCH_HIT,.41,tPunch) * (1-sstep(.41,.63,tPunch)) : 0;
  s.pivot = 0;
  // flinch: how hard (0..1.5), and from where in the body's own frame (hx to his left, hz in front)
  const hq = s.hitT / 0.55, hitH = hq < 1 && !dead ? Math.sin(Math.PI * Math.pow(hq, 0.6)) * (1 - hq) * 1.5 : 0, hx = s.hitX, hz = s.hitZ;
  // is he really moving over the ground, or walking on the spot (a showcase)? Only real movement can plant a foot in the world
  let tread = false;
  if (g) { if (s.lastX !== null && dt > 1e-3) s.treadT = spd > 0.5 && Math.hypot(g.position.x - s.lastX, g.position.z - s.lastZ) / dt < 0.05 ? (s.treadT || 0) + dt : 0; tread = s.tread = s.treadT > 0.2; s.lastX = g.position.x; s.lastZ = g.position.z; }
  // ---- reset to the rest pose ------------------------------------------------------------
  for (let i = 0; i < ch.boneList.length; i++) { const x = ch.boneList[i]; x.quaternion.identity(); x.position.copy(x.userData.rest); }
  // ---- pelvis ----------------------------------------------------------------------------
  // Standing is a contrapposto, not attention: the weight is on one leg (ws: +1 left, -1 right), that hip is high and
  // pushed out over its foot, the chest tilts back the other way, the free knee is bent with the heel just off the ground.
  // the weight rests on one leg and is moved to the other every fifteen seconds or so
  const idle = 1 - move, t = s.t, sd = s.seed, wsT = (Math.floor(sd * 7.3) % 2 ? 1 : -1) * (Math.sin(t * 0.21 + sd * 3) > -0.25 ? 1 : -1);
  if (!s.ws) s.ws = wsT; s.ws += (wsT - s.ws) * (1 - Math.exp(-dt * 1.3));
  const ws = s.ws, stand = idle * (1 - aimW * 0.65) * (1 - Math.min(1, s.crouch)), lz = ws * stand;
  const sway = Math.sin(t * 0.45 + sd);
  const off = lerp(0.05, D / 2, run), swingK = 1 - aimW * 0.6;
  const drop0 = lerp(0.046, 0.08, Math.min(1, run * 1.6)) * move, drop = drop0 + s.crouch * 0.28 + 0.004 * idle + aimW * 0.03 * idle + 0.012 * aimW * move;
  const bob = lerp(0.03, 0.045, run) * move * Math.cos(2 * TAU * (ph - off));
  const yaw = -lerp(0.1, 0.17, run) * move * Math.cos(TAU * ph) * swingK * sign;
  const rollI = 0.115 * lz + 0.014 * idle * sway;                                  // pelvis tilt while standing
  const rollW = lerp(0.055, 0.04, run) * move * Math.cos(TAU * (ph - D / 2));      // pelvis drops toward the swinging leg
  // Posture is personal. Nobody with a gun in hand slouches; everybody else walks with their own forward lean, and
  // people under an umbrella or a hood, or out in the wet with their hands in their pockets, round their backs and duck.
  const civ = armed || gun ? 0 : 1, h1 = frac(sd * 3.71 + 0.13), h2 = frac(sd * 5.37 + 0.41), h3 = frac(sd * 7.93 + 0.27);
  const pockets = civ && !ch.umbrella && h2 < 0.55 ? 1 : 0;
  const hunch = civ * (1 - seatTarget) * (dead ? 0 : 1) * Math.min(1.1, 0.25 + 0.5 * h1 + (ch.umbrella ? 0.4 : 0) + (ch.spec && ch.spec.top && ch.spec.top.hoodUp ? 0.35 : 0) + pockets * 0.25);
  const lean = (lerp(0.06 + 0.07 * h1 * civ, 0.26, run) * move * sign + s.crouch * 0.25) + 0.035 * hunch * idle;
  // going into a turn the body banks toward the inside of it and the chest and head lead
  s.lean += (clamp(-s.turn * 0.05, -0.26, 0.26) * Math.min(1, spd / 3.2) - s.lean) * (1 - Math.exp(-dt * 6));
  const lead = clamp(s.turn * 0.04, -0.3, 0.3) * (0.4 + 0.6 * move) * (1 - aimW);
  s.stepDrop = (s.stepDrop || 0) + ((s.stepDropT || 0) - (s.stepDrop || 0)) * (1 - Math.exp(-dt * 18)); s.stepDropT = 0;   // a long step needs the hips lower to reach it
  // Walking, the hips ride over the supporting leg like an inverted pendulum: their height is what the stance leg (or
  // the lower of the two in double support) reaches with the knee just off straight, so the pelvis is highest at
  // mid-stance and lowest as the heel strikes (two peaks a cycle) and a planted foot is never lifted off the ground by
  // a hip set too high. The run keeps its own bob (it has a flight phase, no inverted pendulum).
  const wv = move * (1 - sstep(1.9, 2.9, spd));
  let gait = drop0 + bob;
  if (wv > 0.001) {
    const LEG = (s.legLen || (s.legLen = b.shinL.userData.rest.length() + b.footL.userData.rest.length())) * 0.986, St0 = D * L, zf0 = lerp(0.35, 0.27, run) * St0;
    let hj = 9;
    for (let side = 0; side < 2; side++) {
      const f = frac(ph + side * 0.5); if (f >= D) continue;
      const u = f / D, pp = (u < 0.14 ? -0.32 * (1 - u / 0.14) * (1 - run) : lerp(1.0, 1.15, run) * Math.pow(sstep(lerp(0.55, 0.2, run), 1, u), 1.3)) * move;
      const ay = pp >= 0 ? 0.127 * Math.sin(pp) - 0.055 * (1 - Math.cos(pp)) : -0.07 * Math.sin(pp) - 0.085 * (1 - Math.cos(pp));
      const zp = pp >= 0 ? 0.127 * (1 - Math.cos(pp)) + 0.055 * Math.sin(pp) : 0.07 * (Math.cos(pp) - 1) + 0.085 * Math.sin(pp), z = (zf0 - u * St0) * move + zp - 0.012;
      hj = Math.min(hj, 0.085 + ay + Math.sqrt(Math.max(0, LEG * LEG - z * z)) + 0.12 * sstep(0.74, 1, u));   // (pushing off, the trailing knee bends: that leg lets go of the hips gradually)
    }
    const hipJ = b.thighL.userData.rest.y;   // (the hip joint sits this far below the hips bone)
    if (hj < 9) s.gY = s.gY == null || wv < 0.05 ? hj - hipJ : s.gY + (hj - hipJ - s.gY) * (1 - Math.exp(-dt * 30)); gait = lerp(gait, Math.max(0, b.hips.userData.rest.y - (s.gY ?? b.hips.userData.rest.y)), wv);
  }
  b.hips.position.y -= gait + drop - drop0 + s.stepDrop;
  if (hitH) { b.hips.position.x -= 0.035 * hitH * hx; b.hips.position.z -= 0.05 * hitH * hz; }
  b.hips.position.x += 0.022 * move * (1 - run * 0.6) * Math.cos(TAU * (ph - D / 2)) + 0.012 * idle * sway + 0.062 * lz;
  setE(b.hips, lean * 0.3, yaw + 0.16 * lz, rollW + rollI + s.lean);
  const breath = Math.sin(t * 1.55 + sd * 3);
  // the trunk leans over the supporting leg and the shoulders counter the pelvis (more in a walk than a rigid mannequin would)
  setE(b.spine1, lean * 0.25 + 0.03 * hunch, -yaw * 0.55 - 0.07 * lz, -rollW * 0.5 - rollI * 0.55);
  setE(b.spine2, lean * 0.25 + 0.01 * breath * idle + 0.03 * stand + 0.07 * hunch, -yaw * 0.65 - 0.07 * lz, -rollW * 0.55 - rollI * 0.55);
  setE(b.spine3, lean * 0.2 - 0.024 * breath + 0.035 * stand + 0.1 * hunch, -yaw * 0.7 - 0.06 * lz, -rollW * 0.45 - rollI * 0.5);
  setE(b.neck, -lean * 0.3 + 0.01 * breath - 0.03 * stand + 0.1 * hunch, yaw * 0.4, rollW * 0.25 + rollI * 0.35);
  setE(b.head, -lean * 0.4 - 0.03 * idle - 0.1 * hunch + 0.22 * civ * sstep(0.72, 0.9, h3), yaw * 0.45 + (0.14 * Math.sin(t * 0.23 + sd * 2) - 0.24 * ws) * idle * (1 - aimW) + 0.16 * (h3 - 0.5) * move * civ, rollW * 0.2 + rollI * 0.3 + 0.02 * idle * Math.sin(t * 0.31 + sd) + 0.05 * ws * stand);
  addE(b.spine2, 0, lead * 0.5, 0.3 * s.lean); addE(b.neck, 0, lead * 0.5, -0.5 * s.lean);
  addE(b.head, -clamp(s.pitch, -0.6, 0.6) * 0.3 * (1 - aimW) * (armed || gun ? 1 : 0), lead, -0.4 * s.lean);   // and he looks where the view looks, up or down
  // shoulders: the one over the free leg hangs lower; in a walk each rises a little as its arm comes forward
  const cs = Math.cos(TAU * ph);
  setE(b.clavL, 0, 0.05 * move * cs * sign, 0.025 * breath + 0.02 - 0.03 * lz); setE(b.clavR, 0, 0.05 * move * cs * sign, -0.025 * breath - 0.02 - 0.03 * lz);
  // ---- arms (swing from the shoulder, elbow bends more on the forward swing; arms hang by gravity, so they undo the chest tilt) ----
  const S = lerp(0.27, 0.8, run) * move * sign, elb = lerp(0.24, 1.5, sstep(1.6, 3.6, spd)) * move, hang = (rollI * 0.6 + rollW * 0.5) * (1 - run);
  const gk = holding ? 0.6 : 1, lag = Math.cos(TAU * (ph - 0.04 + 0.27 * sstep(1.6, 5.2, spd)));   // (a running thigh peaks earlier in the cycle than a walking one; the opposite arm keeps time with the thigh, measured from the bones by tools/anim.mjs)
  // standing, the two arms are never mirror images: the one over the supporting leg hangs straight and a little behind
  // the hip, the other is bent with the hand forward of the thigh
  const out = ch.spec && ch.spec.armOut ? ch.spec.armOut : 0;   // bare muscular arms hang a little clear of the ribs
  setE(b.upperarmL, S * lag + (0.1 + 0.15 * ws + 0.03 * Math.sin(t * 0.5 + sd)) * idle, 0.05, -0.035 * idle + 0.02 * move + 0.07 * run * move + hang + 0.05 * Math.max(0, lz) + out, 'ZXY');
  setE(b.upperarmR, -S * lag * gk + (0.1 - 0.15 * ws + 0.03 * Math.sin(t * 0.5 + sd + 2)) * idle + (holding ? 0.06 * move * (1 - run) : 0), -0.05, 0.035 * idle - 0.02 * move - 0.07 * run * move + hang - 0.05 * Math.max(0, -lz) - out, 'ZXY');
  setE(b.forearmL, -(elb + (0.36 + 0.26 * ws) * idle + lerp(0.34, 0.35, run) * move * Math.max(0, -lag)), 0, 0);
  setE(b.forearmR, -(elb * (holding ? 0.8 : 1) + (holding ? 0.3 - 0.12 * ws : 0.36 - 0.26 * ws) * idle + (holding ? 0.22 * move * (1 - run) : 0) + lerp(0.34, 0.35, run) * move * Math.max(0, lag) * gk), 0, 0);
  setE(b.handL, 0, -0.25, 0); setE(b.handR, holding ? -0.12 : 0, holding ? 0.1 : 0.25, 0);
  // civilians: a free hand goes into a coat pocket (elbow back and out, shoulder raised, hardly any swing); a hand
  // that carries a bag or a case holds it at its own height, from a straight arm to the crook of a bent one
  if (civ && !dead && seat < 0.5 && s.handsW < 0.5) {
    const cs0 = ch.spec && ch.spec.carry ? (ch.spec.carry.side === 'R' ? -1 : 1) : 0, open = ch.umbrella;
    for (let side = 0; side < 2; side++) {
      const sg = side ? -1 : 1, up = side ? b.upperarmR : b.upperarmL, fo = side ? b.forearmR : b.forearmL, cl = side ? b.clavR : b.clavL;
      if (sg === open) continue;
      if (sg === cs0) { blendE(up, 0.05, sg * 0.05, sg * -0.03, 0.55, 'ZXY'); addE(fo, -(0.08 + 0.62 * h3 * h3), 0, 0); continue; }
      if (!pockets || (h2 > 0.3 && side === (h1 < 0.5 ? 0 : 1))) continue;       // some keep only one hand in a pocket
      blendE(up, 0.24, sg * -0.3, sg * 0.03, 0.85, 'ZXY'); setE(fo, -0.6, 0, 0); addE(cl, 0, 0, sg * 0.07);
    }
  }
  // ---- seated / dying root motion before the legs are solved -----------------------------
  let dk1 = 0, dk2 = 0;
  if (dead) { s.dieT += dt; dk1 = sstep(0, 0.42, s.dieT); dk2 = sstep(0.28, 1.05, s.dieT); }
  rootStates(b, s, sd, dk1, dk2, seat, ch.bend, dead);
  if (dead && s.dieT > 1.5) s.settled = true;
  // ---- legs ------------------------------------------------------------------------------
  const St = D * L, zf = lerp(0.35, 0.27, run) * St, piv = lerp(0.15, 0.19, run), pEnd = lerp(1.0, 1.15, run);
  const dirx = spd > 0.05 ? s.vx / spd : 0, dirz = spd > 0.05 ? s.vz / spd : 1;
  s.mvS = (s.mvS || 0) + (move - (s.mvS || 0)) * (1 - Math.exp(-dt * 10)); const mv = move;   // the stride grows into a walk over a few frames; it does not snap to full length
  for (let side = 0; side < 2; side++) {
    const sg = side ? -1 : 1, thigh = side ? b.thighR : b.thighL, shin = side ? b.shinR : b.shinL, foot = side ? b.footR : b.footL, toe = side ? b.toeR : b.toeL;
    const f = frac(ph + side * 0.5), Fs = s.feet[side];
    // a foot that has left the ground stays in its swing until that swing ends, however the stride's timing changes
    // meanwhile (slowing down lengthens the time a foot spends on the ground; without this a foot in mid-air would
    // suddenly count as planted)
    if (Fs.sw && f < Fs.pf - 0.3) Fs.sw = false;
    if (Fs.force) { if (!Fs.sw && (!s.feet[1 - side].sw || Fs.force > 1)) { Fs.sw = true; Fs.sD = Math.min(f, 0.9); } Fs.force = 0; }   // (it could not stay where it was: see below)
    if (!Fs.sw && f >= D) { Fs.sw = true; Fs.sD = Math.min(f, 0.9); Fs.z0 = zf - St; }
    Fs.pf = f;
    // where this foot would stand with no stride at all, and (the frame it leaves the ground) how far along the line
    // of travel it actually is: the swing starts from there, not from where a full stride would have left it
    const free = Math.max(0, -lz * sg), aimS = aimW * idle, lat = sg * (lerp(0.105, 0.075, move) + 0.035 * free + 0.025 * aimS), lz0 = idle * sg * 0.012 + 0.07 * free - 0.03 * Math.max(0, lz * sg) + aimS * (sg > 0 ? 0.07 : -0.09);
    if (Fs.sw && Fs.lock && move >= 0.3 && !stopping && g) {
      const ry = g.rotation.y, cy = Math.cos(ry), sy = Math.sin(ry), sc = ch.spec && ch.spec.build ? ch.spec.build.height : 1, dx = (Fs.wx - g.position.x) / sc, dz = (Fs.wz - g.position.z) / sc;
      Fs.z0 = clamp(((dx * cy - dz * sy - lat) * dirx + (dx * sy + dz * cy - lz0) * dirz) / Math.max(move, 0.3), zf - St - 0.15, zf - 0.05); Fs.sD = Math.min(f, 0.9);
    }
    let z, y, p, toeBend = 0, zpv = 0, st = true, su = 0;
    if (!Fs.sw) {
      const u = Math.min(1, f / D), kk = Math.pow(sstep(lerp(0.55, 0.2, run), 1, u), 1.3); p = pEnd * kk;
      z = zf - u * St; y = 0;
      if (u < 0.14) p = -0.32 * (1 - u / 0.14) * (1 - run);
      Fs.p0 = p;   // (a foot picked up early, to step round a turn, starts its swing from the pitch it had, not from a toe-off)
    } else {
      const u = clamp((f - Fs.sD) / (1 - Fs.sD), 0, 1), z0 = Fs.z0 ?? zf - St;
      // the swing leaves the ground and meets it again at the ground's own speed (the foot is drawn back just before it lands), so it neither skids on landing nor snatches away
      const gs = St * (1 - Fs.sD) / D, m0 = -Math.min(gs, lerp(1.7, 1.0, run)), m1 = -Math.min(gs, 2.7), u2 = u * u, u3 = u2 * u;
      z = (2 * u3 - 3 * u2 + 1) * z0 + (u3 - 2 * u2 + u) * m0 + (-2 * u3 + 3 * u2) * zf + (u3 - u2) * m1; y = 0.045 * Math.pow(Math.sin(Math.PI * u), 0.6) + lerp(0.06, 0.3, run) * Math.pow(Math.sin(Math.PI * Math.pow(u, lerp(1, 0.8, run))), 1.2);
      const p0 = Fs.p0 ?? pEnd; p = lerp(p0, -0.32 * (1 - run), sstep(0, 1, u)) + run * 0.7 * Math.sin(Math.PI * u);
      st = false; su = u; toeBend = -Math.max(0, p0) * 0.9 * (1 - sstep(0, 0.3, u));   // the toes uncurl through the first of the swing
    }
    z *= mv; y *= mv; p *= mv;
    if (stopping) { z = 0; y = 0; p = 0; }   // told to stop: the feet go straight for where he will stand
    // standing: the free leg (the one that is not carrying the weight) is set a little forward and out, knee eased, heel barely raised
    const pf = 0.16 * free;   // (aiming, he stands like a boxer: left foot forward, right foot back)
    p += pf;
    // the foot turns about whatever part of it is on the ground: the heel while the toes are up, the ball once the heel is
    if (p >= 0) { zpv = 0.127 * (1 - Math.cos(p)) + 0.055 * Math.sin(p); y += 0.127 * Math.sin(p) - 0.055 * (1 - Math.cos(p)); }
    else { zpv = 0.07 * (Math.cos(p) - 1) + 0.085 * Math.sin(p); y += -0.07 * Math.sin(p) - 0.085 * (1 - Math.cos(p)); }
    toeBend = st ? -Math.max(0, p) : toeBend * move - pf;   // toes stay flat on the ground while the heel rises
    let bx = lat + dirx * z, bz = lz0 + dirz * z;
    const legIK = (1 - dk2) * (1 - seat), F = s.feet[side]; let lift = 0, fyaw = 0, pAdd = 0;
    // A foot on the ground stays where it was put down, in the world, whatever the body above it does (turn, speed up,
    // stop). If it is left too far from where it should be: standing, it takes a step; moving, it is dragged, but no
    // further than it must be. A foot leaving the ground starts from where it actually was.
    if (legIK > 0.5 && g && !tread && dt > 2e-4) {
      const ry = g.rotation.y, cy = Math.cos(ry), sy = Math.sin(ry), sc = ch.spec && ch.spec.build ? ch.spec.build.height : 1, wr = (a) => { a %= TAU; return a > Math.PI ? a - TAU : a < -Math.PI ? a + TAU : a; };
      const wx = g.position.x + (bx * cy + bz * sy) * sc, wz = g.position.z + (-bx * sy + bz * cy) * sc;
      if (st || move < 0.3 || stopping) {
        let tx = wx, tz = wz, ty = ry;
        if (!F.lock && F.step < 0 && F.air && !st) { F.sy = F.ly || 0; F.sp = F.lp || 0; F.step = 0; F.sx = g.position.x + (F.lx * cy + F.lz * sy) * sc; F.sz = g.position.z + (-F.lx * sy + F.lz * cy) * sc; F.syaw = ry + F.lyaw; }   // stopping with a foot in the air: it comes down as a step
        F.air = false;
        if (F.step >= 0) { // mid-step
          F.step += dt / 0.24; const q = Math.min(1, F.step), e = q * q * (3 - 2 * q);
          const sd2 = Math.hypot(F.sx - wx, F.sz - wz) / sc, hump = Math.sin(Math.PI * q);
          tx = lerp(F.sx, wx, e); tz = lerp(F.sz, wz, e); ty = ry + wr(F.syaw - ry) * (1 - e); lift = (0.04 + 0.1 * sd2) * hump + (F.sy || 0) * (1 - e); pAdd = (F.sp || 0) * (1 - e); s.stepDropT = Math.max(s.stepDropT, 0.14 * sd2 * hump);   // (it comes down from whatever height and pitch it had)
          if (q >= 1) { F.step = -1; F.lock = true; F.wx = wx; F.wz = wz; F.wyaw = ry; s.stepCool = 0.1; F.sy = F.sp = 0; }
        } else if (!F.lock) { F.lock = true; F.wx = wx; F.wz = wz; F.wyaw = ry; } else {
          const dev = Math.hypot(F.wx - wx, F.wz - wz), dy = Math.abs(wr(ry - F.wyaw));
          if (dev > 0.7) { F.wx = wx; F.wz = wz; F.wyaw = ry; }                                 // he was put somewhere else
          else if ((move < 0.3 && tm < 0.3) || stopping) {
            const far = Math.hypot(F.wx - g.position.x - (sg * 0.092 * cy) * sc, F.wz - g.position.z + (sg * 0.092 * sy) * sc) > 0.56 * sc;   // the body has run on past it
            if ((dev > 0.085 || dy > 0.5) && ((s.feet[1 - side].step < 0 && s.stepCool <= 0) || far)) { F.step = 0; F.sx = F.wx; F.sz = F.wz; F.syaw = F.wyaw; F.sy = F.sp = 0; }
          }
          else { // moving: it stays put for as long as the leg can reach it and the ankle can take the twist
            const hx0 = g.position.x + ((sg * 0.092 + b.hips.position.x) * cy + b.hips.position.z * sy) * sc, hz0 = g.position.z + (-(sg * 0.092 + b.hips.position.x) * sy + b.hips.position.z * cy) * sc, rr = Math.hypot(F.wx - hx0, F.wz - hz0), mx = 0.66 * sc;
            if (rr > mx || dy > 0.6) F.force = rr > mx * 1.04 || dy > 0.85 ? 2 : 1;                                   // about to be out of reach, or twisted too far: pick it up and step, do not drag it
            if (rr > mx) { F.wx = hx0 + (F.wx - hx0) * mx / rr; F.wz = hz0 + (F.wz - hz0) * mx / rr; }
            if (dy > 0.9) F.wyaw = ry - Math.sign(wr(ry - F.wyaw)) * 0.9;
          }
          tx = F.wx; tz = F.wz; ty = F.wyaw;
        }
        const dx = (tx - g.position.x) / sc, dz = (tz - g.position.z) / sc; bx = dx * cy - dz * sy; bz = dx * sy + dz * cy; fyaw = wr(ty - ry);
      } else {
        F.air = true;
        if (F.lock) { const dx = (F.wx - g.position.x) / sc, dz = (F.wz - g.position.z) / sc; F.ox = dx * cy - dz * sy - bx; F.oz = dx * sy + dz * cy - bz; F.oyaw = wr(F.wyaw - ry); F.lock = false; }   // it leaves from exactly where it stood
        else if (F.step >= 0) { F.step = -1; F.ox = F.lx - (bx + dirx * zpv); F.oz = F.lz - (bz + dirz * zpv); F.oyaw = F.lyaw; }
        const fade = 1 - sstep(0, 0.55, su); bx += F.ox * fade; bz += F.oz * fade; fyaw = F.oyaw * fade;
      }
    } else { F.lock = false; F.step = -1; F.ox = F.oz = F.oyaw = 0; }
    const tx = bx + dirx * zpv, tz = bz + dirz * zpv; F.lx = tx; F.lz = tz; F.lyaw = fyaw; F.ly = y + lift; F.lp = p + pAdd;
    F.tb = st && F.lock ? toeBend : (F.tb || 0) + (toeBend - (F.tb || 0)) * (1 - Math.exp(-dt * 28));   // the toes follow, they do not flick
    _p.set(tx, 0.085 + y + lift, tz - 0.012);
    if (legIK > 0.001) {
      ik2(thigh, shin, foot, _p, _f.set(sg * (0.14 + 0.3 * free), 0, 1).normalize(), -1, lerp(0.965, 0.993, wv));
      foot.quaternion.copy(_ql).invert().multiply(_q2.setFromEuler(_eu.set(p + pAdd, sg * (0.16 + 0.2 * free) * (1 - move * 0.6) + fyaw, 0, 'YXZ')));
      setE(toe, F.tb, 0, 0);
    }
    legStates(b, s, side, dk2, seat);
  }
  const carC = ch.carAnim && CAR_CLIPS[ch.carAnim.clip];
  const carW = carC ? clamp(ch.carAnim.w ?? 1, 0, 1) : 0;
  // ---- the lead: motion capture over the procedural pose (which then only feeds the layers below) ----
  if (mo) {
    const t0 = performance.now();
    leadPose(ch, s, b, { dt, g, sc: ch.spec.build ? ch.spec.build.height : 1, spd, aimW, guardW: s.guardW, dirA: s.dirA, intent: ch.moveIntent ?? (tm > 0.05 ? spd : 0) });
    rootStates(b, s, sd, dk1, dk2, seat * (1 - carW), ch.bend * (1 - carW), dead, ch.bendSide * (1 - carW));
    if (MOCAP_FEET) leadFeet(ch, s, b, g, dt, (1 - dk2) * (1 - seat) * (1 - carW), MOCAP_IK);
    for (let side = 0; side < 2; side++) legStates(b, s, side, dk2, seat * (1 - carW));
    s.moMs = (s.moMs || 0) + performance.now() - t0; s.moN = (s.moN || 0) + 1;   // (its cost, read by the CPU measurement)
  }
  if (carW > 0.001) {
    sampleCarClip(carC, ch.carAnim.t || 0, _carPose);
    applyCarPose(b, _carPose, carW, _q1);
  }
  // Bank and look into turns after the spine pitch has been set.
  if (mo) {
    const free = dead || ch.jump || ch.bend || ch.reach || carW > 0.01 ? 0 : (1 - seat) * (1 - aimW) * (1 - s.guardW);
    const bank = 0.78 * s.lean * free, anticipate = lead * free;
    addE(b.spine1, 0, 0, bank * 0.6);
    addE(b.spine2, 0, anticipate * 0.35, bank * 0.4);
    addE(b.neck, 0, anticipate * 0.35, -0.43 * bank);
    addE(b.head, 0, anticipate * 0.65, -0.37 * bank);
  } else if (!dead && (s.lookTarget || Math.abs(s.glance) + Math.abs(s.glanceChest) > 0.001)) {
    s.glance += (s.lookTarget - s.glance) * (1 - Math.exp(-dt * (s.lookTarget ? 11 : 5)));
    s.glanceChest += (s.glance - s.glanceChest) * (1 - Math.exp(-dt * 4));
    addE(b.spine3, 0, 0.16 * s.glanceChest, 0);
    addE(b.neck, 0, 0.32 * s.glance, -0.045 * s.glance);
    addE(b.head, 0, 0.52 * s.glance, 0);
  }
  // ---- feet sent to points in the world (ch.feetT: getting into and out of a car, a foot lifted over the sill into the
  // footwell while the other stands where it was put) ----
  // ch.feetT.L / .R: { w 0..1, x, y, z: the ankle in the world, p: the foot's pitch (+ = heel up), yaw: the foot's turn off the body's }
  if (ch.feetT && g) {
    const ry = g.rotation.y, cy = Math.cos(ry), sy = Math.sin(ry), sc = ch.spec && ch.spec.build ? ch.spec.build.height : 1;
    for (let side = 0; side < 2; side++) {
      const T = side ? ch.feetT.R : ch.feetT.L; if (!T || !(T.w > 0.001)) continue;
      const sg = side ? -1 : 1, thigh = side ? b.thighR : b.thighL, shin = side ? b.shinR : b.shinL, foot = side ? b.footR : b.footL, toe = side ? b.toeR : b.toeL;
      const dx = (T.x - g.position.x) / sc, dz = (T.z - g.position.z) / sc;
      _ft.set(dx * cy - dz * sy, (T.y - g.position.y) / sc, dx * sy + dz * cy);
      _q2.copy(thigh.quaternion); _q3.copy(shin.quaternion); _qs.copy(foot.quaternion); _qa.copy(toe.quaternion);
      ik2(thigh, shin, foot, _ft, _fp.set(sg * (T.out ?? 0.25), T.up ?? 0, 1).normalize(), -1, 0.99);
      foot.quaternion.copy(_ql).invert().multiply(_q1.setFromEuler(_eu.set(T.p || 0, T.wyaw != null ? T.wyaw - ry : T.yaw || 0, 0, 'YXZ')));   // (wyaw: its heading in the world, so a planted foot does not turn under a turning body)
      setE(toe, -Math.max(0, T.p || 0) * 0.6, 0, 0);
      const w = Math.min(1, T.w);
      if (w < 0.999) { _qu.copy(thigh.quaternion); thigh.quaternion.copy(_q2).slerp(_qu, w); _qu.copy(shin.quaternion); shin.quaternion.copy(_q3).slerp(_qu, w); _qu.copy(foot.quaternion); foot.quaternion.copy(_qs).slerp(_qu, w); _qu.copy(toe.quaternion); toe.quaternion.copy(_qa).slerp(_qu, w); }
    }
  }
  // ---- jump (the game sets ch.jump while he gathers, flies and lands; see jumpLayer below) ----
  if (ch.jump && !dead && seat < 0.5) {
    if (!mo) jumpLayer(ch, s, b, g, dt);   // (the lead uses the authored track: mocap/lead.js)
    else if (ch.jump.phase === 'air') {
      leadGround(ch, b, MOCAP_IK, Math.min(0, ch.jump.gy || 0) / (ch.scaleY || 1) + 0.002, g, ch.jump.from);
    }
  }
  else if (s.jump) s.jump = null;
  // ---- hands up --------------------------------------------------------------------------
  if (s.handsW > 0.001) {
    const w = s.handsW, sw = 0.04 * Math.sin(t * 2.1);
    blendE(b.upperarmL, 0, Math.PI / 2, 1.75 + sw, w, 'ZYX'); blendE(b.upperarmR, 0, -Math.PI / 2, -1.75 + sw, w, 'ZYX');
    blendE(b.forearmL, -1.35, 0, 0, w); blendE(b.forearmR, -1.35, 0, 0, w);
    blendE(b.handL, 0, 0.2, 0, w); blendE(b.handR, 0, -0.2, 0, w);
    blendE(b.clavL, 0, 0, 0.25, w); blendE(b.clavR, 0, 0, -0.25, w);
  }
  // ---- a firearm in the hands: aimed (both hands, upper body follows the pitch), or a long gun carried at the ready ----
  const armW = Math.max(aimW, s.carryW);
  if (armW > 0.001) {
    const HG = gun ? H : s.gunHold || HOLDS.pistol, two = HG.two ? 1 : 0, kick = HG.kick ?? 1;
    const pitch = clamp(s.pitch, -1.1, 1.1);
    // (with a long gun he stands bladed: the left shoulder forward, the head turned back over the stock)
    addE(b.spine2, -pitch * 0.25 * aimW, 0, 0); addE(b.spine3, -pitch * 0.25 * aimW + 0.06 * aimW, 0, 0);
    // (review rifle arm) A long gun is held bladed to a set angle, not by a fixed twist on top of the idle: the idle
    // swings the shoulders by +-6 degrees, which moved the left shoulder 4 cm to and from the fore-end, and at 20
    // degrees of blade the support arm could not reach it at all (elbow straight). The shoulder line is measured
    // after the pose below and the trunk turned until the left shoulder is the set angle ahead of the right.
    blendE(b.clavL, 0, -0.18, 0.12, aimW); blendE(b.clavR, 0, 0.18, -0.12, aimW);
    let tw = 0;
    if (two && aimW > 0.001) {
      const want = (HG.bladed ?? 0.66) * aimW;
      for (let it = 0; it < 2; it++) {
        fk(b.upperarmL, _a, _q1); fk(b.upperarmR, _b, _q1);
        const dy = clamp(Math.atan2(_a.z - _b.z, _a.x - _b.x) - want, -0.8, 0.8);
        addE(b.spine2, 0, dy * 0.45, 0); addE(b.spine3, 0, dy * 0.55, 0); tw += dy;
      }
    }
    // (and the head comes down and over to the stock, turned back by as much as the trunk turned)
    addE(b.neck, -pitch * 0.2 * aimW + 0.12 * aimW * two, -tw * 0.47, -0.08 * aimW * two); addE(b.head, -pitch * 0.2 * aimW - 0.05 * aimW + 0.1 * aimW * two, -tw * 0.47, -0.2 * aimW * two);
    const rk = s.shootT < 0.3 ? Math.exp(-s.shootT * 16) * Math.min(1, s.shootT * 60) : 0, rkA = rk * Math.min(kick, 1.7);
    const rkP = rkA * 0.16 * (two ? 0.55 : 1), cp = Math.cos(pitch + rkP), sp = Math.sin(pitch + rkP);
    _d.set(0, sp, cp); _e.set(0, cp, -sp);                                          // gun forward, gun up
    if (two && !ch.oneHanded) {
      // A long gun is built into the shoulder, not hung from the eye: the middle of its butt plate (found on the model)
      // sits in the pocket inside and in front of the right shoulder joint, and the gun points from there. Recoil
      // drives it straight back into the shoulder and lifts the muzzle about the butt.
      const bt = HG.butt || (HG.butt = buttOf(HG.id));
      fk(b.spine3, _a, _q3); fk(b.upperarmR, _gp, _qa);
      _gp.add(_t.set(0.05, 0.005, 0.085).applyQuaternion(_q3));
      _gp.addScaledVector(_d, -bt[2] - rkA * 0.022).addScaledVector(_e, -bt[1] + rkA * 0.006); _gp.x -= bt[0];
    } else {
      fk(b.head, _a, _q3);
      _a.add(_t.set(-0.012, 0.09, 0.07).applyQuaternion(_q3));                      // eye
      _gp.copy(_a).addScaledVector(_d, HG.aim[0] - rkA * 0.05).addScaledVector(_e, HG.aim[1] + rkA * 0.02); _gp.x = ch.oneHanded ? _gp.x - 0.1 : two ? _gp.x + HG.aim[2] : lerp(_gp.x, 0, 0.5);
    }
    _gq.setFromRotationMatrix(_gunM.makeBasis(XA, _e, _d));
    if (two && aimW < 0.999) {
      // carried: the grip at the right of the waist, the gun across the body to the left, muzzle low when he stands or walks (low ready), up across the chest at a run
      fk(b.spine3, _cp, _cq);
      _cz.set(lerp(0.5, 0.56, run), lerp(-0.36, 0.36, run), 0.84).normalize(); _cx.set(-0.25, 1, 0.1).cross(_cz).normalize(); _cy.crossVectors(_cz, _cx);
      _cq2.setFromRotationMatrix(_m2.makeBasis(_cx, _cy, _cz)).premultiply(_cq);
      _cp.add(_t.set(-0.18 + 0.012 * move * Math.sin(TAU * ph), -0.21 + 0.04 * run + 0.012 * move * Math.cos(2 * TAU * ph), 0.14).applyQuaternion(_cq));
      _gp.lerpVectors(_cp, _gp, aimW); _gq.copy(_cq2.slerp(_gq, aimW));
    }
    // reloading: the gun tips up and rolls its magazine toward the left hand, which leaves it for the magazine and comes back
    const ru = s.reloadT / s.reloadDur, rw = ru < 1 ? sstep(0, 0.16, ru) * (1 - sstep(0.84, 1, ru)) : 0;
    if (rw) { _gq.multiply(_q1.setFromEuler(_eu.set(-0.32 * rw, 0, 0.42 * rw))); _gp.y -= 0.045 * rw * aimW; }
    // the magazine leaves the gun along its well, is changed out of sight, and goes back (the shotgun: a shell goes in)
    const magO = gun && ch.held ? ch.held.userData.mag : null, md = (gun && ch.held && ch.held.userData.magDir) || MAG_DOWN, mo = rw ? sstep(0.16, 0.36, ru) * (1 - sstep(0.6, 0.8, ru)) * (HG.pump ? 0.15 : 0.22) : 0;
    if (magO) { magO.position.set(md[0] * mo, md[1] * mo, md[2] * mo); magO.visible = HG.id === 'launcher' ? ch.launcherLoaded !== false || (rw && ru > .52) : !rw || (HG.pump ? ru > 0.42 : !(ru > 0.42 && ru < 0.54)); }
    _gunM.compose(_gp, _gq, ONE);
    const sl = HG.slide, sv = sl && s.shootT > sl[0] && s.shootT < sl[0] + sl[1] ? Math.sin((s.shootT - sl[0]) / sl[1] * Math.PI) : 0;
    for (let side = 0; side < (ch.oneHanded ? 1 : 2); side++) {
      const up = side ? b.upperarmL : b.upperarmR, fo = side ? b.forearmL : b.forearmR, ha = side ? b.handL : b.handR;
      if (side) {
        _lm.copy(HG.left || LEFT_IN_GUN);
        if (HG.pump && sv) _lm.elements[14] -= sl[2] * sv;                             // the left hand works the pump
        if (rw && HG.mag) { const m1 = sstep(0.04, 0.16, ru) * (1 - sstep(0.82, 0.97, ru)), e = _lm.elements; e[12] = lerp(e[12], HG.mag[0], m1) + md[0] * mo; e[13] = lerp(e[13], HG.mag[1], m1) + md[1] * mo; e[14] = lerp(e[14], HG.mag[2], m1) + md[2] * mo; }
        _hm.multiplyMatrices(_gunM, _lm);
      } else _hm.multiplyMatrices(_gunM, HAND_IN_GUN);
      _hm.decompose(_hp, _hq, _hs);
      _q2.copy(up.quaternion); _q3.copy(fo.quaternion); _qs.copy(ha.quaternion);
      if (side) _f.set(0.75, -1, -0.15); else _f.set(-0.7, -1, -0.15).lerp(_t.set(-0.22, -0.25, -1), two * (1 - aimW));   // carried, the right elbow is back and out
      ik2(up, fo, ha, _hp, _f.normalize(), 1);
      ha.quaternion.copy(_ql).invert().multiply(_hq);
      // (slerpQuaternions(a, this, t) would overwrite its own second argument, which is why raising the gun used to pop)
      if (armW < 0.999) { _qa.copy(up.quaternion); up.quaternion.copy(_q2).slerp(_qa, armW); _qa.copy(fo.quaternion); fo.quaternion.copy(_q3).slerp(_qa, armW); _qa.copy(ha.quaternion); ha.quaternion.copy(_qs).slerp(_qa, armW); }
    }
    if (rk) { addE(b.spine3, -0.03 * rkA, 0, 0); addE(b.head, 0.02 * rkA, 0, 0); addE(b.clavR, 0, 0, -0.05 * rkA); }   // the kick runs up the arms into the shoulders
    if (ch.slide && gun && sl) ch.slide.position.z = -sl[2] * sv;
  }
  // ---- fists and knife: a guard, a sweeping punch from either hand, a slash; and the overarm throw of a grenade ----
  const gw = s.guardW, thw = H.thrown && !dead ? throwWeight(s.throwT) : 0;
  if ((gw > 0.001 || thw > 0.001) && seat < 0.5) {
    const pt = s.punchT, knife = !!H.blade, psg = s.punchSide ? -1 : 1;
    const { coil, drive: pe, sweep } = s;
    const sq = knife ? sstep(0, 0.22, pt) : 0, sa = knife ? (pt < 0.24 ? sstep(0, 0.05, pt) : 1 - sstep(0.24, 0.46, pt)) : 0;
    const tt = s.throwT, wind = throwWind(tt), cast = throwCast(tt), follow = throwFollow(tt);
    // the shoulders go with the blow: the punching side comes forward (a cross further than a jab); a throw winds back, then through
    const turn = psg * (-.63*coil + .76*pe + .45*sweep);
    const tw = gw * (GUARD_BLADE * (1-Math.max(coil,pe,sweep)) + turn + 0.3 * sa * (sq - 0.35)) + thw * lerp(-0.66 * wind, 0.64, cast);
    addE(b.spine1, gw*(.064*coil+.085*pe+.05*sweep), 0, -psg*gw*(.095*pe+.07*sweep-.035*coil));
    const spineTurn = tw - s.pivot;
    addE(b.spine1, thw * (-.14 * wind + .35 * follow), spineTurn * 0.25, thw * (.09 * wind - .14 * follow)); addE(b.spine2, 0, spineTurn * 0.35, 0); addE(b.spine3, 0, spineTurn * 0.4, 0); addE(b.neck, 0, -tw * 0.5, 0); addE(b.head, 0, -tw * 0.5, 0);
    addE(b.clavL, 0, 0, -GUARD_SHRUG * gw); addE(b.clavR, 0, 0, GUARD_SHRUG * gw);
    fk(b.spine3, _cp, _cq);
    for (let side = 0; side < 2; side++) {       // 0 right, 1 left
      const sg = side ? 1 : -1, up = side ? b.upperarmL : b.upperarmR, fo = side ? b.forearmL : b.forearmR, ha = side ? b.handL : b.handR;
      let w = gw;
      if (knife) { if (side) _hp.set(0.1, 0.0, 0.23); else _hp.set(-0.12, -0.07, 0.3); } else _hp.copy(side ? GUARD_LEAD : GUARD_REAR);
      const active = s.punchSide === side;
      const mine = active ? pe : 0;
      if (!knife && !H.thrown) {
        _hp.lerp(_t.set(sg*.265,-.345,.13), 1-s.guardReady);
        if (active) {
          _hp.lerp(_t.set(sg*.59,.075,.24),coil);
          // Follow a curved path in character space as the chest turns under it.
          _t.set(sg*(.065+.38*(1-pe)), .265, .705).applyAxisAngle(YA,-tw);
          _hp.lerp(_t,pe);
          _hp.lerp(_t.set(-sg*.22,.008,.47).applyAxisAngle(YA,-tw),sweep);
        } else {
          _hp.lerp(_t.set(sg*.34,.095,.39),coil);
          _hp.lerp(_t.set(sg*.485,-.225,.055),Math.max(pe,sweep));
        }
      }
      if (knife && !side && sa > 0) { _t.set(lerp(-0.36, 0.2, sq), lerp(0.13, -0.15, sq), 0.3 + 0.2 * Math.sin(Math.PI * sq)); _hp.lerp(_t, sa); }
      if (!side && thw > 0.001) { // the throwing arm: back and up behind the shoulder, then over the top
        _t.set(lerp(-.22, -.38, wind), lerp(.08, .38, wind), lerp(.21, -.27, wind));
        _b.set(-.12 + .22 * follow, .49 - .55 * follow, .46 - .10 * follow);
        _t.lerp(_b, cast);
        if (gw > 0.001) _hp.lerp(_t, thw / Math.max(thw, gw)); else _hp.copy(_t); w = Math.max(w, thw);
      }
      if (side && thw > .001) {
        _t.set(.19 + .13 * wind, .06 + .1 * wind - .21 * cast, .23 + .23 * wind - .47 * cast);
        _hp.lerp(_t, thw / Math.max(thw, gw)); w = Math.max(w, thw);
      }
      if (w < 0.001) continue;
      _hp.applyQuaternion(_cq).add(_cp);
      _q2.copy(up.quaternion); _q3.copy(fo.quaternion); _qs.copy(ha.quaternion);
      const flare = active ? Math.max(coil,mine,sweep) : .36*coil;
      if (knife) _f.set(sg*.62,-1,-.25);
      else _f.set(sg*(GUARD_POLE.x+flare),GUARD_POLE.y+.82*flare,GUARD_POLE.z-.49*flare);
      ik2(up, fo, ha, _hp, _f.normalize(), 1);
      setE(ha, 0, sg * (knife && !side ? 0.5 : 0.2 - (knife ? 0 : 1.3 * mine)), 0);   // the fist in line with the forearm, palm in; punching, it turns palm down
      if (w < 0.999) { _qa.copy(up.quaternion); up.quaternion.copy(_q2).slerp(_qa, w); _qa.copy(fo.quaternion); fo.quaternion.copy(_q3).slerp(_qa, w); _qa.copy(ha.quaternion); ha.quaternion.copy(_qs).slerp(_qa, w); }
    }
  }
  if (!dead && seat < 0.5) holdUmbrella(ch, b);
  // ---- seated arms on the wheel ----------------------------------------------------------
  if (seat > 0.001 && carW < 0.999) {
    for (let side = 0; side < 2; side++) {
      const sg = side ? -1 : 1, up = side ? b.upperarmR : b.upperarmL, fo = side ? b.forearmR : b.forearmL, ha = side ? b.handR : b.handL;
      _q2.copy(up.quaternion); _q3.copy(fo.quaternion);
      ik2(up, fo, ha, _p.set(sg * 0.17, 0.9, 0.42), _f.set(sg * 0.6, -1, -0.2).normalize(), 1);
      const ww = seat * (1 - carW) * (ch.wheelW ?? 1);
      _qa.copy(up.quaternion); up.quaternion.copy(_q2).slerp(_qa, ww); _qa.copy(fo.quaternion); fo.quaternion.copy(_q3).slerp(_qa, ww);
      blendE(ha, -0.5, sg * 0.3, 0, ww);
    }
  }
  // ---- a hand sent to a point in the world (a door handle, the pull inside a door) -------------
  if (ch.reach && g) {
    const ry = g.rotation.y, cy = Math.cos(ry), sy = Math.sin(ry), sc = ch.spec && ch.spec.build ? ch.spec.build.height : 1;
    for (let side = 0; side < 2; side++) {
      const R = side ? ch.reach.R : ch.reach.L; if (!R || !(R.w > 0.001)) continue;
      const sg = side ? -1 : 1, up = side ? b.upperarmR : b.upperarmL, fo = side ? b.forearmR : b.forearmL, ha = side ? b.handR : b.handL;
      const dx = (R.x - g.position.x) / sc, dz = (R.z - g.position.z) / sc;
      _hp.set(dx * cy - dz * sy, (R.y - g.position.y) / sc, dx * sy + dz * cy);
      // (the point is for the palm, 7 cm past the wrist along the hand: solved twice, the second time with the wrist
      // moved by however far the palm landed from the point)
      _gp.copy(_hp); fk(up, _cp, _cq); _t.copy(_hp).sub(_cp).normalize(); _hp.addScaledVector(_t, -0.07);
      _q2.copy(up.quaternion); _q3.copy(fo.quaternion); _qs.copy(ha.quaternion);
      for (let it = 0; it < 2; it++) {
        ik2(up, fo, ha, _hp, _f.set(sg * 0.7, -0.6, -0.5).normalize(), 1);
        setE(ha, 0, sg * 0.35, 0);
        if (it === 0) { fk(ha, _cp, _cq); _cp.add(_t.set(0, -0.07, 0).applyQuaternion(_cq)); _hp.add(_t.copy(_gp).sub(_cp)); }
      }
      const w = Math.min(1, R.w);
      if (w < 0.999) { _qa.copy(up.quaternion); up.quaternion.copy(_q2).slerp(_qa, w); _qa.copy(fo.quaternion); fo.quaternion.copy(_q3).slerp(_qa, w); _qa.copy(ha.quaternion); ha.quaternion.copy(_qs).slerp(_qa, w); }
    }
  }
  // ---- drawing a weapon: the right hand goes back to the hip for it and comes up with it in the hand ----
  if (ch.weaponId !== s.lastWeapon) { if (s.lastWeapon !== undefined) s.drawT = 0; s.lastWeapon = ch.weaponId; }
  if (s.drawT < 0.45 && !dead && seat < 0.5 && ch.state === 'normal') {
    s.drawT += dt; const u = s.drawT / 0.45, w = Math.sin(Math.PI * Math.min(1, u)) ** 0.8;
    ch.drawHide = u < 0.42;
    fk(b.hips, _cp, _cq); _hp.copy(_cp).add(_t.set(-0.21, 0.02, -0.1).applyQuaternion(_cq));
    _q2.copy(b.upperarmR.quaternion); _q3.copy(b.forearmR.quaternion);
    ik2(b.upperarmR, b.forearmR, b.handR, _hp, _f.set(-0.5, 0.1, -1).normalize(), 1);
    _qa.copy(b.upperarmR.quaternion); b.upperarmR.quaternion.copy(_q2).slerp(_qa, w); _qa.copy(b.forearmR.quaternion); b.forearmR.quaternion.copy(_q3).slerp(_qa, w);
  } else ch.drawHide = false;
  // ---- fingers (only the lead has finger bones): relaxed, round the pistol, the other hand supporting it, on the wheel ----
  if (ch.fingers) {
    s.gripW += ((holding && !dead ? 1 : 0) - s.gripW) * (1 - Math.exp(-dt * 9));
    const F = ch.fingers, rcR = Math.max(ch.reach?.R?.w || 0, carW ? _carPose.grip[1] * carW : 0), rcL = Math.max(ch.reach?.L?.w || 0, carW ? _carPose.grip[0] * carW : 0);
    const wheelFinger = carW ? Math.max(seat * (1 - carW), _carPose.wheelW * carW) : seat;
    const gr = Math.max(s.gripW * (1 - seat), rcR), su = !ch.oneHanded ? Math.max(gun ? aimW : 0, s.carryW) * (1 - seat) : 0, fi = s.guardW * (1 - seat), fiR = H.blade ? 0 : fi;
    const curl = !holding && !dead && !ch.reach && !carW ? (0.06 + 0.52 * run) * (1 - seat) * (1 - s.handsW) : 0;
    for (let i = 0; i < 15; i++) {
      F.R[i].quaternion.copy(F.q.relaxed.R[i]).slerp(F.q.fist.R[i], curl); if (gr > 0.001) F.R[i].quaternion.slerp(F.q.grip.R[i], gr); if (fiR > 0.001) F.R[i].quaternion.slerp(F.q.fist.R[i], fiR); if (wheelFinger > 0.001) F.R[i].quaternion.slerp(F.q.wheel.R[i], wheelFinger);
      F.L[i].quaternion.copy(F.q.relaxed.L[i]).slerp(F.q.fist.L[i], curl); if (su > 0.001) F.L[i].quaternion.slerp(F.q.support.L[i], su); if (rcL > 0.001) F.L[i].quaternion.slerp(F.q.grip.L[i], rcL); if (fi > 0.001) F.L[i].quaternion.slerp(F.q.fist.L[i], fi); if (wheelFinger > 0.001) F.L[i].quaternion.slerp(F.q.wheel.L[i], wheelFinger);
    }
  }
  if (ch.pose && !dead) standingPose(ch, s, b, dt, move);
  if (hitH) flinch(b, hitH, hx, hz);
  // ---- collapse --------------------------------------------------------------------------
  if (dead) {
    const e1 = dk1 * (1 - dk2), e2 = dk2;
    blendE(b.spine1, 0.25, 0, 0, e1); blendE(b.spine2, 0.25, 0, 0, e1); blendE(b.head, 0.4, 0, 0, e1);
    blendE(b.spine1, -0.04, 0.05, 0.04, e2); blendE(b.spine2, -0.05, 0.1, 0.06, e2); blendE(b.spine3, -0.05, 0.08, 0.03, e2);
    if (s.prone) { blendE(b.neck, 0.12, 0.35, 0, e2); blendE(b.head, 0.1, 0.75, 0, e2); } else { blendE(b.neck, -0.1, 0.25, 0, e2); blendE(b.head, -0.12, 0.6, 0.1, e2); }
    blendE(b.clavL, 0, 0, 0.1, e2); blendE(b.clavR, 0, 0, -0.05, e2);
    blendE(b.upperarmL, 0.16, Math.PI / 2, 1.15, e2, 'ZYX'); blendE(b.forearmL, -1.25, 0, 0, e2); blendE(b.handL, 0.2, 0.3, 0, e2);
    blendE(b.upperarmR, 0.2, -0.5, -0.62, e2, 'ZYX'); blendE(b.forearmR, -0.45, 0, 0, e2); blendE(b.handR, 0, -0.9, 0.2, e2);
    if (e1 > 0) { blendE(b.upperarmL, -0.4, 0, 0.5, e1 * 0.8, 'ZXY'); blendE(b.upperarmR, -0.3, 0, -0.5, e1 * 0.8, 'ZXY'); }
  }
}

// ---- open umbrella: it rides on the chest, the hand goes to its handle (fist, thumb up, forearm raised) ----
export function holdUmbrella(ch, b) {
  if (!ch.umbrella) return;
  const sg = ch.umbrella, up = sg > 0 ? b.upperarmL : b.upperarmR, fo = sg > 0 ? b.forearmL : b.forearmR, ha = sg > 0 ? b.handL : b.handR;
  fk(b.spine3, _a, _q3);
  const chest = b.spine3.userData.at;   // the umbrella hangs from the chest bone, wherever this body has it
  _hp.set(sg * (UMB.x - 0.01), UMB.y - chest.y, UMB.z - 0.08 - chest.z).applyQuaternion(_q3).add(_a);
  _hq.copy(_q3).multiply(_q1.setFromEuler(_eu.set(-Math.PI / 2, 0, 0)));
  ik2(up, fo, ha, _hp, _f.set(sg * 0.45, -1, -0.35).normalize(), 1);
  ha.quaternion.copy(_ql).invert().multiply(_hq);
}
// ---- somebody standing about (ch.pose): looking up at the screens, taking a photograph, sitting on a bench --------
// The pose lets go as soon as they move (a gunshot sends them running). ch.seatH: the seat's height above their feet.
export function standingPose(ch, s, b, dt, move) {
  const pw = s.poseW = (s.poseW ?? 1) + ((move < 0.15 ? 1 : 0) - (s.poseW ?? 1)) * (1 - Math.exp(-dt * 7)), sd = s.seed;
  if (pw > 0.01 && ch.pose === 'sit') {
    b.hips.position.set(lerp(b.hips.position.x, 0, pw), lerp(b.hips.position.y, ((ch.seatH ?? 0.5) + 0.095) / (ch.scaleY || 1), pw), lerp(b.hips.position.z, -0.03, pw));
    b.hips.quaternion.slerp(_q1.setFromEuler(_eu.set(0.05, 0, 0)), pw);
    const lean = 0.1 + 0.16 * frac(sd * 3.7);
    blendE(b.spine1, lean, 0, 0, pw); blendE(b.spine2, lean * 0.8, 0, 0, pw); blendE(b.spine3, lean * 0.5, 0, 0, pw); blendE(b.neck, -0.1, 0, 0, pw); blendE(b.head, -0.12, 0.25 * Math.sin(s.t * 0.13 + sd), 0, pw);
    for (let side = 0; side < 2; side++) {
      const sg = side ? -1 : 1, n = side ? 'R' : 'L', k = frac(sd * (side ? 5.3 : 2.9));
      blendE(b['thigh' + n], -1.4 + 0.06 * k, 0, sg * (0.07 + 0.1 * k), pw, 'ZXY'); blendE(b['shin' + n], 1.32 - 0.3 * k, 0, 0, pw); blendE(b['foot' + n], 0.08 + 0.2 * k, 0, 0, pw); blendE(b['toe' + n], 0, 0, 0, pw);
      if (!(ch.umbrella === sg)) { blendE(b['upperarm' + n], -0.42 - 0.2 * k, 0, sg * 0.1, pw); blendE(b['forearm' + n], -0.85 - 0.3 * k, 0, -sg * 0.25, pw); blendE(b['hand' + n], -0.2, 0, 0, pw); }
    }
  } else if (pw > 0.01) {
    const ph2 = ch.pose === 'photo', up = (ph2 ? 0.22 : 0.4 + 0.25 * frac(sd * 1.7)) * pw, yw = (ph2 ? 0 : 0.3 * Math.sin(s.t * 0.11 + sd * 5)) * pw;
    addE(b.spine2, -0.05 * up, 0, 0); addE(b.spine3, -0.14 * up, yw * 0.3, 0); addE(b.neck, -0.42 * up, yw * 0.4, 0); addE(b.head, -0.5 * up, yw * 0.5, 0);
    if (ph2) for (let side = 0; side < 2; side++) {   // both hands bring the phone up in front of the face
      const sg = side ? -1 : 1, ua = side ? b.upperarmR : b.upperarmL, fo = side ? b.forearmR : b.forearmL, ha = side ? b.handR : b.handL;
      if (ch.umbrella === sg) continue;
      _q2.copy(ua.quaternion); _q3.copy(fo.quaternion); _qs.copy(ha.quaternion);
      ik2(ua, fo, ha, _hp.set(sg * 0.085, 1.5, 0.33), _f.set(sg * 0.8, -0.6, -0.2).normalize(), 1); setE(ha, 0, sg * 0.5, 0);
      if (pw < 0.999) { _qa.copy(ua.quaternion); ua.quaternion.copy(_q2).slerp(_qa, pw); _qa.copy(fo.quaternion); fo.quaternion.copy(_q3).slerp(_qa, pw); _qa.copy(ha.quaternion); ha.quaternion.copy(_qs).slerp(_qa, pw); }
    }
  }
}
// ---- flinch: the body gives away from the blow, back from one in front, forward from one behind, and twists away from the side
export function flinch(b, h, hx, hz) {
  const sdn = hx >= 0 ? 1 : -1;
  addE(b.spine1, -0.1 * h * hz, 0.08 * h * hx, 0.07 * h * hx); addE(b.spine2, -0.13 * h * hz, 0.12 * h * hx, 0.09 * h * hx); addE(b.spine3, -0.1 * h * hz, 0.14 * h * hx, 0.06 * h * hx);
  addE(b.neck, 0.1 * h * hz, 0, -0.05 * h * hx); addE(b.head, 0.24 * h * hz, -0.1 * h * hx, -0.08 * h * hx);
  addE(b.clavL, 0, 0, 0.14 * h); addE(b.clavR, 0, 0, -0.14 * h); addE(sdn > 0 ? b.upperarmL : b.upperarmR, -0.22 * h, 0, 0.18 * h * sdn);
}
// the hips and trunk while dying, seated (blend seat) or bent forward (ch.bend): laid over whatever the gait posed
function rootStates(b, s, sd, dk1, dk2, seat, bend, dead, bendSide = 0) {
  if (bendSide) { addE(b.spine1, 0, 0, -bendSide * 0.25); addE(b.spine2, 0, 0, -bendSide * 0.35); addE(b.spine3, 0, 0, -bendSide * 0.35); addE(b.neck, 0, 0, bendSide * 0.3); }   // (leaning to his left, + , or right)
  if (dead) {
    const e2 = dk2 * dk2 * (3 - 2 * dk2);
    const pr = s.prone ? -1 : 1;
    b.hips.position.y = lerp(lerp(b.hips.position.y, 0.62, dk1), s.prone ? 0.125 : 0.118, e2);
    b.hips.position.z = lerp(-0.1 * dk1 * pr, -0.8 * pr, e2);
    b.hips.position.x += 0.05 * e2;
    b.hips.quaternion.slerp(_q1.setFromEuler(_eu.set(-0.2 * pr, 0, 0.05)), dk1).slerp(_q1.setFromEuler(_eu.set((-Math.PI / 2 + 0.03) * pr, 0.1 + 0.4 * Math.sin(sd * 4.1) + 0.35 * s.hitX, 0.06, 'YXZ')), e2);
  }
  if (seat > 0.001) {
    b.hips.position.y = lerp(b.hips.position.y, 0.5, seat); b.hips.position.z = lerp(b.hips.position.z, -0.06, seat);
    b.hips.quaternion.slerp(_q1.setFromEuler(_eu.set(-0.26, 0, 0)), seat);
    blendE(b.spine1, 0.06, 0, 0, seat); blendE(b.spine2, 0.08, 0, 0, seat); blendE(b.spine3, 0.06, 0, 0, seat); blendE(b.neck, 0.06, 0, 0, seat); blendE(b.head, 0.0, 0, 0, seat);
  }
  if (bend) { const bd = bend; addE(b.spine1, bd * 0.3, 0, 0); addE(b.spine2, bd * 0.35, 0, 0); addE(b.spine3, bd * 0.35, 0, 0); addE(b.neck, -bd * 0.3, 0, 0); b.hips.position.y -= Math.min(0.2, 0.18 * Math.abs(bd)) * (1 - seat); }   // leaning forward from the hips, the knees eased (reaching for a door handle at hip height, ducking under a roof)
}
// the legs lying (dying) or seated
function legStates(b, s, side, dk2, seat) {
  const sg = side ? -1 : 1, thigh = side ? b.thighR : b.thighL, shin = side ? b.shinR : b.shinL, foot = side ? b.footR : b.footL, toe = side ? b.toeR : b.toeL;
  if (dk2 > 0) { // lying: one knee fallen outward, the other leg nearly straight
    if (s.prone) { blendE(thigh, 0.04, sg * 0.3, sg * (side ? 0.1 : 0.22), dk2, 'ZXY'); blendE(shin, side ? 0.1 : 0.34, 0, 0, dk2); blendE(foot, 0.95, sg * 0.25, 0, dk2); }
    else if (side === 0) { blendE(thigh, 0.1, 1.25, 0.62, dk2, 'ZXY'); blendE(shin, 1.35, 0, 0, dk2); blendE(foot, 0.5, 0, 0, dk2); } else { blendE(thigh, 0.06, -0.35, -0.2, dk2, 'ZXY'); blendE(shin, 0.12, 0, 0, dk2); blendE(foot, 0.55, -0.3, 0, dk2); }
    blendE(toe, 0, 0, 0, dk2);
  }
  if (seat > 0.001) { blendE(thigh, -1.38, 0, sg * 0.12, seat, 'ZXY'); blendE(shin, side ? 1.0 : 1.15, 0, 0, seat); blendE(foot, side ? -0.5 : -0.25, 0, 0, seat); blendE(toe, 0, 0, 0, seat); }
}
const MOCAP_IK = { fk, ik2 };

// ---- the jump clip ------------------------------------------------------------------------
// Laid over the gait after the legs are solved. The game drives it through ch.jump (src/game/player.js):
//   { phase: 'pre' | 'air' | 'land', t: seconds in the phase, dur: length of 'pre' / 'land', vy: vertical speed m/s,
//     run: 0 standing .. 1 sprinting, gy: the ground under him relative to his feet' origin (metres, 0 or below),
//     drop: how far the hips sink this frame (metres: the gather before take-off and the give on landing), fall: no take-off }
//   pre   the gather: hips sink with the feet planted, chest forward, arms drawn back
//   air   standing: both knees come up, arms rise; moving: a stride in the air, left knee leading, right arm forward;
//         coming down, the legs reach for the ground (never through it) and the arms open for balance
//   land  the feet that touched are held where they touched in the world, the knees take the drop, and the pose hands
//         back to the gait (from a run the gait is set to put the left foot down first, so it runs straight on)
const _jp = [V(), V()], _jq = [Q(), Q()], _jt = V(), _jo = V();   // (scratch)
const _ft = V(), _fp = V();
function jumpLayer(ch, s, b, g, dt) {
  const J = ch.jump, sc = ch.spec && ch.spec.build ? ch.spec.build.height : 1, run = clamp(J.run || 0, 0, 1);
  const gy = Math.min(0, J.gy || 0) / sc, legs = [[b.thighL, b.shinL, b.footL, b.toeL], [b.thighR, b.shinR, b.footR, b.toeR]];
  const st = s.jump || (s.jump = { ph: null, lock: [false, false], last: [V(), V()], n: 0 });
  const enter = st.ph !== J.phase; st.ph = J.phase;
  for (let i = 0; i < 2; i++) fk(legs[i][2], _jp[i], _jq[i]);   // the ankles where the gait put them, in character space
  const drop = (J.drop || 0) / sc, hp = b.hips.position;
  hp.y -= drop;
  let lean = drop * 1.6, armX = 0, armOut = 0, armW = 0, wantX = [0, 0], forearm = 0;
  if (J.phase === 'pre') {
    const e = sstep(0, 1, J.t / Math.max(0.01, J.dur || 0.1));
    armW = e * 0.8; wantX = [0.55, 0.55 - 0.25 * run]; forearm = -0.5;
    for (let i = 0; i < 2; i++) { _jt.copy(_jp[i]); _jt.y = Math.max(_jt.y, gy + 0.085); legIK(legs[i], _jt, _jq[i], i, 0); }
  } else if (J.phase === 'air') {
    const h = Math.max(0, -gy), ta = J.fall ? sstep(0, 0.25, J.t) : sstep(0, 0.12, J.t);
    // reach: the legs open toward the ground as it comes up under him (and on the way down from any height)
    const reach = J.vy < 0 ? Math.max(1 - sstep(0.12, 0.75, h), sstep(0, -5, J.vy) * 0.6) : 0;
    for (let i = 0; i < 2; i++) {
      const sg = i ? -1 : 1, lead = i === 0;
      // tucked (rising, apex) and reaching (coming down) targets for this ankle, relative to the hips
      const tz = lerp(0.04, lead ? 0.34 : -0.4, run), ty = lerp(0.6, lead ? 0.48 : 0.7, run);
      const rz = lerp(0.03, lead ? 0.22 : -0.16, run), ryy = lerp(0.84, lead ? 0.86 : 0.74, run);
      _jo.set(sg * 0.105 + hp.x, hp.y - lerp(ty, ryy, reach), hp.z + lerp(tz, rz, reach));
      if (run < 0.3) { const k = reach * (1 - run / 0.3); _jo.x = lerp(_jo.x, _jp[i].x, k); _jo.z = lerp(_jo.z, _jp[i].z, k); }   // a hop comes down where the feet stand
      _jt.copy(_jp[i]).lerp(_jo, ta);
      _jt.y = Math.max(_jt.y, gy + 0.085 + 0.04 * (1 - reach));
      st.last[i].copy(_jt);
      legIK(legs[i], _jt, null, i, 0.42 * ta * (1 - reach));            // toes pointed in flight, flat again to land
    }
    // the gait waits in the air with the left foot about to come down, so on landing it runs on from that step
    if (run > 0.3) { if (enter) st.n = Math.floor(s.phase); s.phase = st.n + 0.96; }
    lean += (0.06 + 0.12 * run) * ta;
    armW = ta; forearm = run > 0.3 ? -0.55 : -0.95;
    const up = 1 - reach;
    wantX = run > 0.3 ? [lerp(0.55, 0.15, reach), lerp(-1.0, -0.55, reach)] : [lerp(-0.45, -0.2, reach), lerp(-0.5, -0.2, reach)];
    armOut = 0.15 + 0.45 * reach * (1 - run * 0.5); armX = up;
  } else if (J.phase === 'land') {
    if (enter) {
      // the feet that are down (within a few centimetres of the ground) are held there in the world
      // standing, both feet are down; from a run, the leading (left) one. A foot that is down goes exactly where the gait
      // plants it (the gait holds a planted foot still in the world); only the hips above it sink, so it cannot slide
      for (let i = 0; i < 2; i++) st.lock[i] = run < 0.3 || i === 0;
    }
    const k = J.t / Math.max(0.01, J.dur || 0.25);
    for (let i = 0; i < 2; i++) {
      const L = st.lock[i];
      _jt.copy(_jp[i]);
      if (!L) _jt.lerp(st.last[i], (1 - sstep(0, 0.35, k)));
      _jt.y = Math.max(_jt.y, _jp[i].y, gy + 0.085);   // (the foot keeps the gait's own tilt, so it keeps the gait's height too)
      legIK(legs[i], _jt, _jq[i], i, 0);
    }
    armW = (1 - sstep(0.3, 1, k)) * 0.7; wantX = [-0.25, -0.25 + 0.3 * run]; armOut = 0.3 * (1 - run); forearm = -0.4;
  }
  addE(b.spine1, lean * 0.35, 0, 0); addE(b.spine2, lean * 0.35, 0, 0); addE(b.spine3, lean * 0.2, 0, 0); addE(b.neck, -lean * 0.4, 0, 0); addE(b.head, -lean * 0.3, 0, 0);
  if (armW > 0.001) {
    blendE(b.upperarmL, wantX[0], 0.05, 0.08 + armOut, armW, 'ZXY'); blendE(b.upperarmR, wantX[1], -0.05, -0.08 - armOut, armW, 'ZXY');
    blendE(b.forearmL, forearm - 0.2 * armX, 0, 0, armW); blendE(b.forearmR, forearm - 0.2 * armX, 0, 0, armW);
  }
}
// one leg to an ankle target in character space; footQ: keep that character-space orientation of the foot, else the
// foot follows the hips' facing with its toes pointed down by `point` radians
function legIK(leg, target, footQ, side, point) {
  const sg = side ? -1 : 1;
  ik2(leg[0], leg[1], leg[2], target, _jo.set(sg * 0.14, 0, 1).normalize(), -1);
  if (footQ) leg[2].quaternion.copy(_ql).invert().multiply(footQ);
  else leg[2].quaternion.copy(_ql).invert().multiply(_q2.setFromEuler(_eu.set(point, sg * 0.1, 0, 'YXZ')));
  if (!footQ) leg[3].quaternion.identity();
}
