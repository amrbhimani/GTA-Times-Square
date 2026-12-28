// How the lead carries himself: the bake's last stage for every captured clip (tools/mocap/README.md, "Posture").
//
// A capture's joint angles are measured from its subject's own calibration pose, and those poses disagree: the same
// upright man reads as a pelvis pitched 17 degrees forward under a chest pitched 3 back (CMU 39), or 1 back under 7
// forward (CMU 35). On the rig that steady error is a posture: subject 39's is a hollow back with the chest and the seat
// pushed out. So each bone's motion is split in two:
//   steady    its mean orientation (over the cycle of a loop, over STEADY_SMOOTH elsewhere), which is replaced by one
//             posture for all the clips (POSTURE, by speed)
//   motion    its turn away from that mean, which is the capture's, scaled per axis (SWAY) to a level pelvis
// The feet keep the capture's path over the ground, so contacts, speeds and distances are unchanged: the legs are solved
// again (two bones) from the re-posed pelvis to the same ankles.
import { Matrix4, Quaternion, Vector3 } from 'three';
import { IDX, LOCAL, NB, poseFK } from './rig.mjs';

const DEG = Math.PI / 180;
const X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0), Z = new Vector3(0, 0, 1);
const about = (axis, a) => new Quaternion().setFromAxisAngle(axis, a);
const clamp = (x, a, b) => Math.min(b, Math.max(a, x));

const STEADY_SMOOTH = 0.3;   // s, standard deviation: about half a running stride, so a stride's own swing averages out

// DESIGN: the steady pitch (degrees forward of upright) of each trunk bone, by speed in m/s. The pelvis is all but level
// and the spine bends gently forward above it, so the chest is carried over the hips and never lifted ahead of them; at
// speed the whole trunk leans as one. The neck brings the eyes back to the horizon.
const TRUNK = ['hips', 'spine1', 'spine2', 'spine3', 'neck', 'head'];
const POSTURE = [
  { speed: 0, pitch: [1, 1.5, 3, 5, 10, 3] },
  { speed: 1.5, pitch: [2, 3, 5, 7, 13, 4] },
  { speed: 3.45, pitch: [6, 8, 10, 12, 14, 5] },
  { speed: 4.9, pitch: [11, 13.5, 16, 18, 17, 6] },
];
// DESIGN: the arms by speed: the upper arm's steady angle out from the body and ahead of the vertical, the elbow's bend
// and how far the arm swings from front to back (all degrees). Subjects 16 and 35 all but hold their arms still (11 to 16
// degrees; Murray et al. 1967 give 30 to 40), so the swing is scaled to `arc`, its timing the capture's. `flex`: the most
// the elbow opens and closes over a stride.
const ARMS = [
  { speed: 0, out: 7, ahead: -3, elbow: 16, arc: 14, flex: 8 },
  { speed: 1.5, out: 10, ahead: -4, elbow: 22, arc: 28, flex: 16 },
  { speed: 3.45, out: 14, ahead: -12, elbow: 78, arc: 48, flex: 24 },
  { speed: 4.9, out: 15, ahead: -12, elbow: 80, arc: 60, flex: 34 },
];
// DESIGN: the most each part turns or shifts either way of its mean, peak to peak: pelvis list, pelvis turn and chest
// turn in degrees, the hips' sideways path in metres. A capture within them is kept whole, one beyond is scaled down.
const SWAY = { pelvisList: 5, pelvisTurn: 8, chestList: 5, chestTurn: 14, hips: 0.026 };
const LEAD_SWAY = [{ speed: 1.5, ...SWAY }, { speed: 3.45, ...SWAY, chestTurn: 22 }];   // (running, a man's chest turns against his hips)
// The lead's own carriage: standing and walking he is the 100STYLE actor (lib/stride.mjs), so the starts, stops, turns and
// jumps that join those clips take the actor's measured steady angles (pnpm mocap:bake's clips); running, the values above.
export const CROWD = { posture: POSTURE, arms: ARMS, sway: [{ speed: 0, ...SWAY }, { speed: 1, ...SWAY }] };
export const LEAD = {
  posture: [{ speed: 0, pitch: [-3, 1, 2.5, 4.5, 11.5, 3.5] }, { speed: 1.5, pitch: [0.7, 3.5, 4.5, 5.5, 12.5, 4] }, ...POSTURE.slice(2)],
  arms: [{ speed: 0, out: 3, ahead: 4, elbow: 12.5, arc: 14, flex: 8 }, { speed: 1.5, out: 5.5, ahead: 3, elbow: 15, arc: 31, flex: 16 }, ...ARMS.slice(2)],
  sway: LEAD_SWAY,
};
// DESIGN: how far each planted ankle is from the line he walks along, by speed (m)
const STANCE = [{ speed: 0, half: 0.1 }, { speed: 1.5, half: 0.055 }, { speed: 3.45, half: 0.045 }, { speed: 4.9, half: 0.045 }];
const ARC_SCALE = [0.6, 2.2];   // the least and most a captured arm swing is scaled by
const FOOT_OUT = 6 * DEG;       // the planted feet's turn-out (the idle's own: balance.mjs placeLeg)
const LEG_BEND = 6 * DEG;       // DESIGN: the least bend left in a knee, so a leg never locks straight
const RAISE_MAX = 0.07;         // m, the most the hips are raised to straighten a crouched capture's legs
const BRACE = 0.3;              // DESIGN: the share of the lean that would balance his acceleration that he takes
const SHOULDER = { ahead: 0.05, drop: 0.055, keep: 0.6 };   // rad, the collarbones' steady set; the share of their motion kept
// DESIGN: the shares of a captured jump's side lean and of its arm swing kept (CMU 127_25 leans 12 to 20 degrees to one
// side for the whole leap and flings its arms out), and the least the elbow is bent, in radians
const JUMP_BANK = 0.4, JUMP_ARMS = 0.6, JUMP_ELBOW = 0.35;
const TOE_SMOOTH = 0.035;       // s, standard deviation
const WRIST_KEEP = 0.5;
const HAND = { L: about(Y, -0.12).multiply(about(Z, -0.03)), R: about(Y, 0.12).multiply(about(Z, 0.03)) };

export const SIDES = [
  { s: 1, clav: IDX.clavL, up: IDX.upperarmL, fore: IDX.forearmL, hand: IDX.handL, rest: HAND.L, thigh: IDX.thighL, shin: IDX.shinL, foot: IDX.footL, toe: IDX.toeL },
  { s: -1, clav: IDX.clavR, up: IDX.upperarmR, fore: IDX.forearmR, hand: IDX.handR, rest: HAND.R, thigh: IDX.thighR, shin: IDX.shinR, foot: IDX.footR, toe: IDX.toeR },
];

// a table's row at a speed, its numbers interpolated between the rows either side
export function atSpeed(table, speed) {
  let i = 0; while (i < table.length - 2 && speed > table[i + 1].speed) i++;
  const a = table[i], b = table[i + 1], t = clamp((speed - a.speed) / (b.speed - a.speed), 0, 1), mix = (x, y) => x + (y - x) * t;
  return Object.fromEntries(Object.keys(a).map((k) => [k, Array.isArray(a[k]) ? a[k].map((x, j) => mix(x, b[k][j])) : mix(a[k], b[k])]));
}

// The mean of quaternions, signs aligned with the first.
export function meanQ(list, weight) {
  const out = new Quaternion(0, 0, 0, 0), ref = list[0];
  list.forEach((q, i) => { const w = weight(i) * (q.dot(ref) < 0 ? -1 : 1); out.set(out.x + w * q.x, out.y + w * q.y, out.z + w * q.z, out.w + w * q.w); });
  return out.normalize();
}
// the weight of frame j in the steady part at frame k
const window = (cyclic, fps) => (cyclic ? () => () => 1 : (k) => (j) => Math.exp(-0.5 * ((j - k) / (STEADY_SMOOTH * fps)) ** 2));
function steady(track, cyclic, fps) {
  const w = window(cyclic, fps);
  if (cyclic) { const m = meanQ(track, () => 1); return track.map(() => m); }
  return track.map((_, k) => meanQ(track, w(k)));
}
// the mean of the rotations about frame k, weighted by a Gaussian of sd frames
function blur(track, k, sd, cyclic) {
  const n = track.length, w = Math.ceil(2.5 * sd), list = [];
  for (let j = -w; j <= w; j++) list.push(track[cyclic ? (((k + j) % n) + n) % n : clamp(k + j, 0, n - 1)]);
  return meanQ(list, (i) => Math.exp(-0.5 * ((i - w) / sd) ** 2));
}
// The toes flex over their own time: a marker's flick in the swing, or a snap flat at touch-down, is not a toe's.
function easeToes(placed, cyclic, fps) {
  const flex = placed.map((x) => x.foot.clone().invert().multiply(x.toe));
  placed.forEach((x, k) => { x.toe = x.foot.clone().multiply(blur(flex, k, TOE_SMOOTH * fps, cyclic)); });
}
// a rotation as its vector (axis x angle) and back
export function toVec(q) { const s = q.w < 0 ? -1 : 1, l = Math.hypot(q.x, q.y, q.z); if (l < 1e-9) return new Vector3(); const a = 2 * Math.atan2(l, s * q.w); return new Vector3(q.x, q.y, q.z).multiplyScalar(s * a / l); }
export function fromVec(v) { const a = v.length(); return a < 1e-9 ? new Quaternion() : about(v.clone().divideScalar(a), a); }
const span = (a) => Math.max(...a) - Math.min(...a);
export const within = (values, most) => Math.min(1, most / Math.max(span(values), 1e-6));

// c: { frames: [{ q, hips }], contacts, speed: number or per frame }. cyclic: a loop. turning: a clip that turns on the
// spot, whose bones' steady yaw is its content. like: whose carriage (CROWD, LEAD). Changes the frames in place and returns what it measured, for the report.
export function setPosture(c, { cyclic, fps, turning = false, like = CROWD }) {
  const { frames, contacts } = c, n = frames.length;
  const speed = Array.isArray(c.speed) ? c.speed : new Array(n).fill(c.speed || 0);
  const P = frames.map((f) => poseFK(f.q, f.hips));
  const G = Array.from({ length: NB }, (_, b) => P.map((p) => p.G[b]));
  const accel = speed.map((_, k) => { if (cyclic) return 0; const w = Math.round(0.12 * fps), i = Math.max(0, k - w), j = Math.min(n - 1, k + w); return (speed[j] - speed[i]) * fps / (j - i); });

  // the trunk
  const trunk = {}, scale = {}, most = atSpeed(like.sway, speed.reduce((a, b) => a + b, 0) / n);
  for (const name of TRUNK) {
    const M = steady(G[IDX[name]], cyclic, fps);
    trunk[name] = G[IDX[name]].map((g, k) => ({ mean: M[k], v: toVec(g.clone().multiply(M[k].clone().invert())) }));
  }
  const track = (name, axis) => trunk[name].map((x) => x.v[axis]);
  scale.hips = { y: turning ? 1 : within(track('hips', 'y'), most.pelvisTurn * DEG), z: within(track('hips', 'z'), most.pelvisList * DEG) };
  scale.spine3 = { y: turning ? 1 : within(track('spine3', 'y'), most.chestTurn * DEG), z: within(track('spine3', 'z'), most.chestList * DEG) };
  for (const [name, t] of [['spine1', 1 / 3], ['spine2', 2 / 3], ['neck', 1], ['head', 1]]) scale[name] = Object.fromEntries(['y', 'z'].map((a) => [a, scale.hips[a] + (scale.spine3[a] - scale.hips[a]) * t]));
  const world = frames.map((_, k) => {
    const row = atSpeed(like.posture, speed[k]).pitch, brace = Math.atan2(BRACE * accel[k], 9.81);
    return Object.fromEntries(TRUNK.map((name, i) => {
      const { mean, v } = trunk[name][k], S = scale[name];
      const yaw = turning ? Math.atan2(2 * (mean.w * mean.y + mean.x * mean.z), 1 - 2 * (mean.y * mean.y + mean.x * mean.x)) : 0;
      const move = fromVec(new Vector3(v.x, v.y * S.y, v.z * S.z));
      return [name, move.multiply(about(Y, yaw)).multiply(about(X, row[i] * DEG + (name === 'head' ? 0 : brace)))];
    }));
  });

  // the hips' path: the point between the hip joints keeps its travel; its sideways sway is held to SWAY's
  const joints = P.map(midHip);
  const midX = joints.map((_, k) => { const w = window(cyclic, fps)(k); let s = 0, t = 0; joints.forEach((j, i) => { const g = w(i); s += g * j.x; t += g; }); return s / t; });
  const swayK = within(joints.map((j, k) => j.x - midX[k]), most.hips);
  joints.forEach((j, k) => { j.x = (cyclic ? 0 : midX[k]) + (j.x - midX[k]) * swayK; });
  if (cyclic) for (const p of P) p.shiftX = -midX[0];

  // the feet: soles level across and turned out alike while planted, the capture's path otherwise
  const feet = SIDES.map((S, side) => {
    const on = contacts.map((x, k) => (x >> side) & 1 ? k : -1).filter((k) => k >= 0);
    let roll = 0, out = 0;
    for (const k of on) { const g = P[k].G[S.foot]; roll += Math.asin(X.clone().applyQuaternion(g).y); const f = Z.clone().applyQuaternion(g); out += Math.atan2(f.x, f.z); }
    roll /= on.length || 1; out /= on.length || 1;
    const turn = turning ? 0 : S.s * FOOT_OUT - out, fix = about(Z, -roll);
    const placed = P.map((p) => {
      const foot = about(Y, turn).multiply(p.G[S.foot]).multiply(fix), toe = about(Y, turn).multiply(p.G[S.toe]).multiply(fix);
      // the sole stays where it was: the ankle moves round the ball of the foot as the foot is turned
      const ball = p.Pos[S.toe].clone(), ankle = ball.sub(LOCAL[S.toe].clone().applyQuaternion(foot));
      ankle.x += p.shiftX || 0;
      return { foot, toe, ankle };
    });
    easeToes(placed, cyclic, fps);
    if (!turning) stanceShift(placed, contacts, side, S.s, speed, cyclic).forEach((x, k) => { placed[k].ankle.x += x; });
    return placed;
  });

  const { rise, place } = legsTo(joints, world.map((w) => w.hips), feet, { cyclic, fps });

  // the arms
  const arms = SIDES.map((S) => {
    const U = steady(G[S.up], cyclic, fps), C = steady(frames.map((f) => f.q[S.clav]), cyclic, fps), H = steady(frames.map((f) => f.q[S.hand]), cyclic, fps);
    const bend = P.map((p) => p.Pos[S.fore].clone().sub(p.Pos[S.up]).angleTo(p.Pos[S.hand].clone().sub(p.Pos[S.fore])));
    const bendMean = bend.map((_, k) => { const w = window(cyclic, fps)(k); let s = 0, t = 0; bend.forEach((x, i) => { const g = w(i); s += g * x; t += g; }); return s / t; });
    const swing = G[S.up].map((g, k) => toVec(g.clone().multiply(U[k].clone().invert())));
    const arc = swingScale(swing.map((v) => v.x), like.arms, 'arc', ARC_SCALE, speed, cyclic, fps), flex = swingScale(bend, like.arms, 'flex', [0, 1], speed, cyclic, fps);
    return frames.map((f, k) => {
      const A = atSpeed(like.arms, speed[k]), v = swing[k];
      const hang = about(X, -A.ahead * DEG).multiply(about(Z, S.s * A.out * DEG)).multiply(about(Y, -S.s * 0.1));
      const up = fromVec(new Vector3(v.x * arc[k], v.y * 0.5, v.z * 0.5)).multiply(hang);
      const clav = fromVec(toVec(f.q[S.clav].clone().multiply(C[k].clone().invert())).multiplyScalar(SHOULDER.keep)).multiply(about(Y, -S.s * SHOULDER.ahead)).multiply(about(Z, -S.s * SHOULDER.drop));
      const fore = about(Z, -S.s * 0.04).multiply(about(X, -Math.max(0.08, A.elbow * DEG + (bend[k] - bendMean[k]) * flex[k])));
      const hand = fromVec(toVec(f.q[S.hand].clone().multiply(H[k].clone().invert())).multiplyScalar(WRIST_KEEP)).multiply(S.rest);
      return { clav, up, fore, hand };
    });
  });

  frames.forEach((f, k) => {
    const W = world[k], g = new Array(NB);
    TRUNK.forEach((name, i) => { const b0 = IDX[name]; g[b0] = W[name]; f.q[b0] = i ? W[TRUNK[i - 1]].clone().invert().multiply(W[name]).normalize() : W[name].clone(); });
    SIDES.forEach((S, side) => {
      const A = arms[side][k];
      f.q[S.clav] = A.clav; f.q[S.up] = W.spine3.clone().multiply(A.clav).invert().multiply(A.up).normalize(); f.q[S.fore] = A.fore; f.q[S.hand] = A.hand;
    });
    place(f, k);
  });
  sameSigns(frames);
  return { rise: Math.max(...rise), sway: swayK, scale };
}

export const midHip = (p) => p.Pos[IDX.thighL].clone().add(p.Pos[IDX.thighR]).multiplyScalar(0.5);
const ABOVE = LOCAL[IDX.thighL].clone().setX(0).negate();   // from between the hip joints to the hips bone
const THIGH = LOCAL[IDX.shinL].length(), SHIN = LOCAL[IDX.footL].length();
const REACH = Math.sqrt(THIGH ** 2 + SHIN ** 2 + 2 * THIGH * SHIN * Math.cos(LEG_BEND));

// The legs from the re-posed pelvis to the feet's targets. joints: the point between the hip joints per frame; pelvis: its
// orientation; feet: per side and frame { foot, toe, ankle }. The hips are raised as far as the straighter leg allows, by
// `raise` metres at most (0: only lowered, where a leg would not reach).
// Returns the rise per frame and place(frame, k), which writes the hips and the legs.
export function legsTo(joints, pelvis, feet, { cyclic, fps, raise = RAISE_MAX }) {
  const room = joints.map((j, k) => Math.min(...SIDES.map((S, side) => {
    const h = LOCAL[S.thigh].clone().setY(0).setZ(0).applyQuaternion(pelvis[k]).add(j), t = feet[side][k].ankle;
    const d2 = REACH * REACH - (h.x - t.x) ** 2 - (h.z - t.z) ** 2;
    return d2 > 0 ? t.y + Math.sqrt(d2) - h.y : -1;
  })));
  const rise = liftCurve(room, cyclic, fps, raise);
  const place = (f, k) => {
    const P = pelvis[k];
    f.hips = joints[k].clone().setY(joints[k].y + rise[k]).add(ABOVE.clone().applyQuaternion(P));
    SIDES.forEach((S, side) => {
      const T = feet[side][k], hip = f.hips.clone().add(LOCAL[S.thigh].clone().applyQuaternion(P));
      const leg = solveLeg(hip, T.ankle, S, T.foot, P);
      f.q[S.thigh] = P.clone().invert().multiply(leg.thigh).normalize();
      f.q[S.shin] = leg.thigh.clone().invert().multiply(leg.shin).normalize();
      f.q[S.foot] = leg.shin.clone().invert().multiply(T.foot).normalize();
      f.q[S.toe] = T.foot.clone().invert().multiply(T.toe).normalize();
    });
  };
  return { rise, place };
}
export function sameSigns(frames) {
  for (let b = 0; b < NB; b++) for (let k = 1; k < frames.length; k++) { const q = frames[k].q[b]; if (q.dot(frames[k - 1].q[b]) < 0) q.set(-q.x, -q.y, -q.z, -q.w); }
}

// The same posture for a jump, which has no stride to average over and whose crouch and lean are its content: each trunk
// bone keeps the capture's motion whole, and only the difference between the subject standing still (`stand`, frames of
// him standing) and POSTURE's own stand is taken out. The arms keep the directions of the captured ones, each elbow
// folding like a hinge; the feet keep their path.
export function calibrateJump(c, stand, fps, like = CROWD) {
  const { frames, contacts } = c, P = frames.map((f) => poseFK(f.q, f.hips)), S0 = stand.map((f) => poseFK(f.q, f.hips));
  const headingOf = (g) => { const f = Z.clone().applyQuaternion(g); return Math.atan2(f.x, f.z); };
  const facing = about(Y, -headingOf(meanQ(S0.map((p) => p.G[IDX.hips]), () => 1)));
  const pitch = atSpeed(like.posture, 0).pitch;
  const fix = Object.fromEntries(TRUNK.map((name, i) => [name, facing.clone().multiply(meanQ(S0.map((p) => p.G[IDX[name]]), () => 1)).invert().multiply(about(X, pitch[i] * DEG))]));
  // (his side lean and twist cut to JUMP_BANK, the arms turned with the chest)
  const captured = P.map((p) => Object.fromEntries(TRUNK.map((name) => [name, p.G[IDX[name]].clone().multiply(fix[name])])));
  const world = captured.map((W) => Object.fromEntries(TRUNK.map((name) => { const v = toVec(W[name]); return [name, fromVec(new Vector3(v.x, v.y * JUMP_BANK, v.z * JUMP_BANK))]; })));
  const feet = SIDES.map((S, side) => {
    const on = contacts.map((x, k) => ((x >> side) & 1 ? k : -1)).filter((k) => k >= 0);
    const roll = on.reduce((r, k) => r + Math.asin(X.clone().applyQuaternion(P[k].G[S.foot]).y), 0) / (on.length || 1), level = about(Z, -roll);
    const placed = P.map((p) => {
      const foot = p.G[S.foot].clone().multiply(level), toe = p.G[S.toe].clone().multiply(level);
      return { foot, toe, ankle: p.Pos[S.toe].clone().sub(LOCAL[S.toe].clone().applyQuaternion(foot)) };
    });
    easeToes(placed, false, fps);
    return placed;
  });
  const { rise, place } = legsTo(P.map(midHip), world.map((w) => w.hips), feet, { cyclic: false, fps });
  frames.forEach((f, k) => {
    const W = world[k];
    TRUNK.forEach((name, i) => { f.q[IDX[name]] = i ? W[TRUNK[i - 1]].clone().invert().multiply(W[name]).normalize() : W[name].clone(); });
    for (const S of SIDES) {
      const p = P[k].Pos, drawn = p[S.fore].clone().sub(p[S.up]).normalize(), v = p[S.hand].clone().sub(p[S.fore]).normalize(), bend = drawn.angleTo(v);
      const righted = W.spine3.clone().multiply(captured[k].spine3.clone().invert()); drawn.applyQuaternion(righted); v.applyQuaternion(righted);
      // the upper arm is brought part of the way back to hanging, the elbow's fold with it
      const hang = new Vector3(S.s * 0.16, -1, 0).normalize(), lower = new Quaternion().slerp(new Quaternion().setFromUnitVectors(drawn, hang), 1 - JUMP_ARMS);
      const u = drawn.clone().applyQuaternion(lower); v.applyQuaternion(lower);
      // (an arm all but straight has no hinge of its own: it takes the chest's side axis)
      const hinge = v.clone().cross(u).add(X.clone().applyQuaternion(W.spine3).multiplyScalar(0.25));
      const up = hung(u, hinge).multiply(hung(LOCAL[S.fore], X).invert());
      f.q[S.clav] = about(Y, -S.s * SHOULDER.ahead).multiply(about(Z, -S.s * SHOULDER.drop));
      f.q[S.up] = W.spine3.clone().multiply(f.q[S.clav]).invert().multiply(up).normalize();
      f.q[S.fore] = about(X, -JUMP_ELBOW - bend * (1 - JUMP_ELBOW / Math.PI)); f.q[S.hand] = S.rest.clone();
    }
    place(f, k);
  });
  sameSigns(frames);
  return { rise: Math.max(...rise) };
}

// What a captured angle's swing is multiplied by, per frame, to reach the range `arms` gives for the speed (its column
// `key`), within `limits`. The captured range
// is the cycle's, or over half a stride either side in a start or a stop.
function swingScale(angle, arms, key, limits, speed, cyclic, fps) {
  const n = angle.length, w = Math.round(0.55 * fps);
  const raw = angle.map((_, k) => clamp(atSpeed(arms, speed[k])[key] * DEG / Math.max(span(cyclic ? angle : angle.slice(Math.max(0, k - w), k + w + 1)), 4 * DEG), ...limits));
  if (cyclic) return raw;
  return raw.map((_, k) => { const g = window(false, fps)(k); let s = 0, t = 0; raw.forEach((x, j) => { s += g(j) * x; t += g(j); }); return s / t; });
}

// How far to move a foot sideways, per frame, so that each of its contacts stands at STANCE: one shift for the whole of a
// contact (a planted foot must not slide), eased from one to the next through the swing between them.
function stanceShift(placed, contacts, side, s, speed, cyclic) {
  const n = placed.length, on = (k) => (contacts[((k % n) + n) % n] >> side) & 1, runs = [];
  for (let k = 0; k < n; k++) {
    if (!on(k) || (on(k - 1) && (cyclic || k > 0))) continue;
    let len = 1; while (len < n && (cyclic || k + len < n) && on(k + len)) len++;
    let x = 0, v = 0; for (let j = 0; j < len; j++) { x += placed[(k + j) % n].ankle.x; v += speed[(k + j) % n]; }
    runs.push({ from: k, to: k + len - 1, shift: s * atSpeed(STANCE, v / len).half - x / len });
  }
  if (!runs.length) return new Array(n).fill(0);
  if (cyclic) { const first = runs[0], last = runs[runs.length - 1]; runs.push({ ...first, from: first.from + n, to: first.to + n }); runs.unshift({ ...last, from: last.from - n, to: last.to - n }); }
  return placed.map((_, k) => {
    const next = runs.findIndex((r) => r.to >= k);
    if (next < 0) return runs[runs.length - 1].shift;
    const B = runs[next], A = runs[next - 1];
    if (k >= B.from || !A) return B.shift;
    const t = (k - A.to) / (B.from - A.to);
    return A.shift + (B.shift - A.shift) * t * t * (3 - 2 * t);
  });
}

// The hips' rise per frame: as much as there is room for, up to RAISE_MAX, and changing smoothly (a loop by one amount
// with only the short dips where a leg is at full stretch).
function liftCurve(room, cyclic, fps, raise) {
  const n = room.length, w = Math.round(0.1 * fps), at = (k) => room[cyclic ? ((k % n) + n) % n : clamp(k, 0, n - 1)];
  const low = room.map((_, k) => { let m = raise; for (let j = -w; j <= w; j++) m = Math.min(m, at(k + j)); return m; });   // (a running minimum, then smoothed within the same reach: never above the room)
  const lowAt = (k) => low[cyclic ? ((k % n) + n) % n : clamp(k, 0, n - 1)];
  return low.map((_, k) => { let s = 0, t = 0; for (let j = -w; j <= w; j++) { const g = Math.cos(Math.PI * j / (2 * w + 2)) ** 2; s += g * lowAt(k + j); t += g; } return s / t; });
}

// the rotation whose -Y points along `down`, turned about it so that +X is the knee's hinge `hinge` (square to `down`)
function hung(down, hinge) {
  const y = down.clone().normalize().negate(), x = hinge.clone().addScaledVector(y, -y.dot(hinge)).normalize();
  return new Quaternion().setFromRotationMatrix(new Matrix4().makeBasis(x, y, x.clone().cross(y)));
}
// Thigh and shin (in character space) that put the ankle at its target with the knee over the foot.
function solveLeg(hip, ankle, S, foot, pelvis) {
  const a = THIGH, b = SHIN;
  const d = ankle.clone().sub(hip), L = clamp(d.length(), Math.abs(a - b) + 1e-3, REACH); d.normalize();
  // the knee's hinge: the pelvis's own side axis turned part way to the foot's, square to the hip-ankle line
  const hinge = X.clone().applyQuaternion(pelvis).addScaledVector(X.clone().applyQuaternion(foot), 0.5);
  hinge.addScaledVector(d, -hinge.dot(d)).normalize();
  const pole = d.clone().cross(hinge);
  const x = (a * a - b * b + L * L) / (2 * L), h = Math.sqrt(Math.max(0, a * a - x * x));
  const knee = d.clone().multiplyScalar(x).addScaledVector(pole, h), end = d.clone().multiplyScalar(L);
  const aim = (dir, bone) => hung(dir, hinge).multiply(hung(LOCAL[bone], X).invert());
  return { thigh: aim(knee, S.shin), shin: aim(end.sub(knee), S.foot) };
}
