// The 100STYLE actor's walk and stand as the lead's (recipe.json, "style"), and strides taken longer than captured.
//
// Unlike the CMU subjects he is calibrated by the T-pose he stands in, so his joint angles are used as recorded: his
// pelvis, spine and chest are his own, and lib/posture.mjs does not touch them. What is changed is listed in CARRY.
// He had a room of about 4 x 5 m and walks in it at 0.9 m/s, slower than the lead (locomotion.js PACE), so the walk is
// also baked at the lead's pace: strideTo.
import { Quaternion, Vector3 } from 'three';
import { IDX, LOCAL, NB, PARENT, poseFK } from './rig.mjs';
import { alignments, legScale, sampleGlobals, toLocals } from './retarget.mjs';
import { FPS, loadTrial, fpsOf, mirror, soleHeight, HIP_ABOVE_JOINTS } from './loop.mjs';
import { SIDES, legsTo, midHip, sameSigns, within, toVec, fromVec, meanQ } from './posture.mjs';

const DEG = Math.PI / 180, X = new Vector3(1, 0, 0), Y = new Vector3(0, 1, 0);
const pitchBy = (a) => new Quaternion().setFromAxisAngle(X, a);
// DESIGN: he looks at the floor ahead of him with his neck stretched forward (22 degrees, the head 20), which over the
// lead's shoulders reads as a stoop: the neck and head are brought back by a fixed angle. His elbows hang all but
// straight (5 to 8 degrees): bent by a fixed angle. The hips' sideways path is held to `sway` metres.
// The pelvis he calibrated reads as tucked under him, 4 degrees back walking and 7 standing: it is tipped forward by a
// fixed angle and the spine follows it part of the way, his chest staying as it is.
const CARRY = { hips: 4.7 * DEG, spine1: 3 * DEG, spine2: 1.8 * DEG, neck: -11 * DEG, head: -16 * DEG, elbow: 9 * DEG, sway: 0.028 };

const worldOf = (frames) => frames.map((f) => poseFK(f.q, f.hips));
function carry(frames) {
  worldOf(frames).forEach((P, k) => {
    const { G } = P;
    const f = frames[k], joint = midHip(P);
    let up = null;
    for (const name of ['hips', 'spine1', 'spine2', 'spine3', 'neck', 'head']) {
      const g = CARRY[name] ? pitchBy(CARRY[name]).multiply(G[IDX[name]]) : G[IDX[name]];
      f.q[IDX[name]] = up ? up.clone().invert().multiply(g).normalize() : g.clone(); up = g;
    }
    f.hips.copy(joint).add(new Vector3(0, HIP_ABOVE_JOINTS, 0).applyQuaternion(f.q[0]));   // (the hip joints stay where they were)
    for (const S of SIDES) f.q[S.fore] = f.q[S.fore].clone().multiply(pitchBy(-CARRY.elbow));
  });
}

const HEEL = new Vector3(0, -0.085, -0.07);   // the heel in the foot's frame (lib/loop.mjs SOLE)

// Solves the legs again to the feet of the poses P: each foot's path along the travel `reach` times as long and its pitch `rock` times as
// great, the heel lifting about the ball of the foot and the toes about the heel, so the sole's point on the ground is the
// same one. The hips are lowered where a leg would still not reach.
function step(frames, joints, reach = 1, rock = 1, P = worldOf(frames)) {
  const pelvis = frames.map((f) => f.q[0].clone());
  const feet = SIDES.map((S) => P.map(({ G, Pos }) => {
    const down = -Math.asin(new Vector3(0, 0, 1).applyQuaternion(G[S.foot]).y), more = new Quaternion().setFromAxisAngle(X, down * (rock - 1));   // (down: the toes' way)
    const foot = G[S.foot].clone().multiply(more), pivot = down > 0 ? LOCAL[S.toe] : HEEL;
    const at = pivot.clone().applyQuaternion(G[S.foot]).add(Pos[S.foot]); at.z *= reach;
    return { foot, toe: down > 0 ? G[S.toe] : G[S.toe].clone().multiply(more), ankle: at.sub(pivot.clone().applyQuaternion(foot)) };
  }));
  const { place } = legsTo(joints, pelvis, feet, { cyclic: true, fps: FPS, raise: 0 });
  frames.forEach(place); sameSigns(frames);
}

export function carryLoop(c) {
  const P = worldOf(c.frames);   // (as captured: his feet stay where they were)
  carry(c.frames);
  const joints = worldOf(c.frames).map(midHip), k = within(joints.map((j) => j.x), CARRY.sway);
  joints.forEach((j) => { j.x *= k; });
  step(c.frames, joints, 1, 1, P);
}

// A walk at another speed: its stride longer by `reach`, its steps quicker by the rest (people walk faster by about equal
// shares of both), the feet rolling `rock` times as far and the arms swinging `swing` times as far about their mean. Not
// for a run, which gains speed in the air: its legs do not reach further on the ground, and stretched they fold.
export function strideTo(c, { speed, reach, rock = 1, swing = 1 }) {
  const joints = worldOf(c.frames).map(midHip), quicker = speed / c.speed / reach;
  if (quicker < 0.9 || quicker > 1.4) throw new Error(`${c.name}: ${speed} m/s with a stride ${reach} times as long needs steps ${quicker.toFixed(2)} times as quick`);
  step(c.frames, joints, reach, rock);
  if (swing !== 1) {
    const P = worldOf(c.frames);
    for (const S of SIDES) {
      const mean = meanQ(P.map((p) => p.G[S.up]), () => 1);
      P.forEach((p, k) => {
        const v = toVec(p.G[S.up].clone().multiply(mean.clone().invert()));
        c.frames[k].q[S.up] = p.G[PARENT[S.up]].clone().invert().multiply(fromVec(new Vector3(v.x * swing, v.y, v.z)).multiply(mean)).normalize();
      });
    }
  }
  c.dur /= quicker; c.speed = speed;
}

// A run with both its steps alike: the step that starts at frame `from` (of the loop's own frames), then the same step
// mirrored, the small mismatch where they join spread over the step. (The sprinter of CMU 127_08 sets his left foot under
// him and his right 9 cm further out and swings his left thigh 11 degrees further; on every stride of a loop that reads as
// a limp.)
export function evenSteps(c, from) {
  if (c.n % 2) throw new Error(`${c.name}: ${c.n} frames do not halve; take a cycle one frame longer or shorter`);
  const half = c.n / 2, at = (k) => ({ q: c.frames[(from + k) % c.n].q.map((q) => q.clone()), hips: c.frames[(from + k) % c.n].hips.clone() });
  const swapped = (f) => { const m = { q: f.q, hips: f.hips.clone() }; mirror([m]); return m; };
  const next = swapped(at(0)), end = at(half);
  const one = Array.from({ length: half }, (_, k) => {
    const f = at(k), u = k / half;
    return {
      q: f.q.map((q, b) => { const e = end.q[b].clone(); if (e.dot(next.q[b]) < 0) e.set(-e.x, -e.y, -e.z, -e.w); return new Quaternion().slerp(next.q[b].clone().multiply(e.invert()), u).multiply(q).normalize(); }),
      hips: f.hips.clone().add(next.hips.clone().sub(end.hips).multiplyScalar(u)),
    };
  });
  const on = one.map((_, k) => c.contacts[(from + k) % c.n]), cross = (x) => (x & 1) << 1 | (x & 2) >> 1;
  const frames = [...one, ...one.map(swapped)], contacts = [...on, ...on.map(cross)], back = (c.n - from) % c.n;
  c.frames = frames.map((_, k) => frames[(k + back) % c.n]); c.contacts = contacts.map((_, k) => contacts[(k + back) % c.n]);
  sameSigns(c.frames);
}

// He stands: frames [from, to) of a trial in which neither foot moves, at `fps`, the ends brought together, turned so his
// pelvis faces +Z, both soles on the ground and held where they are on average.
export function bakeStand(e, fps) {
  const { asf, am } = loadTrial(e.trial), O = alignments(asf), s = legScale(asf), rate = fpsOf(e.trial), every = rate / fps;
  const n = Math.round((e.to - e.from) / every), raw = [];
  for (let k = 0; k <= n; k++) { const F = sampleGlobals(asf, am, Math.min(e.to, e.from + k * every), O); raw.push(F); }
  const front = new Vector3(0, 0, 1).applyQuaternion(meanQ(raw.map((F) => F.G[0]), () => 1)), turn = new Quaternion().setFromAxisAngle(Y, -Math.atan2(front.x, front.z));
  const mid = raw.reduce((a, F) => a.add(F.hipMid), new Vector3()).multiplyScalar(1 / raw.length);
  const all = [];
  for (const F of raw) {
    const G = F.G.map((g) => turn.clone().multiply(g)), hips = F.hipMid.clone().sub(mid).applyQuaternion(turn).multiplyScalar(s).setY(F.hipMid.y * s);
    all.push({ q: toLocals(G, all.length ? all[all.length - 1].q : null), hips: hips.add(new Vector3(0, HIP_ABOVE_JOINTS, 0).applyQuaternion(G[0])) });
  }
  const last = all[n], frames = all.slice(0, n).map((f, k) => ({   // the small difference between the ends, spread over the loop
    q: f.q.map((q, b) => { const end = last.q[b].clone(); if (end.dot(all[0].q[b]) < 0) end.set(-end.x, -end.y, -end.z, -end.w); return new Quaternion().slerp(all[0].q[b].clone().multiply(end.invert()), k / n).multiply(q).normalize(); }),
    hips: f.hips.clone().add(all[0].hips.clone().sub(last.hips).multiplyScalar(k / n)),
  }));
  let P = worldOf(frames);
  carry(frames);
  // the feet: one place and one flat sole each
  const feet = SIDES.map((S) => {
    const g = meanQ(P.map((p) => p.G[S.foot]), () => 1), fwd = new Vector3(0, 0, 1).applyQuaternion(g), flat = new Quaternion().setFromAxisAngle(Y, Math.atan2(fwd.x, fwd.z));
    const ankle = P.reduce((a, p) => a.add(p.Pos[S.foot]), new Vector3()).multiplyScalar(1 / n).setY(-LOCAL_SOLE);
    return { foot: flat, toe: flat, ankle };
  });
  const joints = P.map(midHip), under = SIDES.reduce((a, S) => a + P.reduce((t, p) => t + p.Pos[S.foot].y, 0) / n / 2, 0);
  joints.forEach((j) => { j.y += feet[0].ankle.y - under; });
  const { place } = legsTo(joints, frames.map((f) => f.q[0].clone()), feet.map((f) => frames.map(() => f)), { cyclic: true, fps, raise: 0 });
  frames.forEach(place); sameSigns(frames);
  P = worldOf(frames);
  for (const side of [0, 1]) { const h = P.map(({ G, Pos }) => soleHeight(G, Pos, side)); if (Math.max(...h.map(Math.abs)) > 0.01) throw new Error(`${e.name}: a sole is ${(Math.max(...h.map(Math.abs)) * 100).toFixed(1)} cm off the ground`); }
  return { name: e.name, kind: 'idle', n, dur: n / fps, frames, contacts: new Array(n).fill(3) };
}
const LOCAL_SOLE = -0.085;   // the rig's ankle over its flat sole (src/characters/rig.js)
