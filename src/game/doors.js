// Getting into and out of a car through its door.
//
// Getting in: he walks to the nearest usable front door (the driver's if it is clear, otherwise the passenger's, with a
// slide across the seats), puts away what he is carrying, takes the handle (the palm on it), the door swings open on its
// hinge as he steps back out of its way (an upward door rises clear of him), he steps into the opening turned a little in,
// lifts the near leg over the sill into the footwell, lowers himself into the seat ducking under the roof while the other
// foot stays planted outside, brings that leg in, faces ahead and pulls the door shut; only then is he driving.
// Getting out is the same in reverse: the far leg out to the ground first, up out of the seat over it, the other leg out
// beside it, a step back and the door pushed shut. Each takes about 2.6 to 2.9 s from the hand on the handle (or the pull) to driving (or the door shut).
// The feet are sent to points in the world (char.feetT, solved by the animation's leg IK): a planted foot stays where it
// stands, a lifted one clears the sill, measured once per car type by casting rays across the open doorway.
//
// The game moves him along a few points given in the car's own frame (so the motion follows any car, on any heading):
//   A   beside the rear edge of the door, close enough to take the handle
//   A2  a step back and out, clear of the door's swing
//   B   in the pocket between the open door and the car
//   C   in the seat
// and reports to the characters module how far into the seated pose he is, how far he is bent, and where each hand goes.
// A newly pressed movement key cancels until the door starts to open; after that the motion runs to its end.
import * as THREE from 'three';
import { clamp, damp, angleDelta } from '../core/util.js';
import { plantFoot } from '../characters/mocap/lead.js';
import { CAR_CLIPS, CAR_REF, makeCarPose, sampleCarClip } from '../characters/mocap/car.js';

export const DOOR_OPEN = 1.12;                       // radians, fully open
const ease = (t) => { t = clamp(t, 0, 1); return t * t * (3 - 2 * t); };
const seg = (t, a, b) => clamp((t - a) / (b - a), 0, 1);
const mix = (a, b, t) => a + (b - a) * t;
const MOVE_KEYS = ['KeyW', 'KeyA', 'KeyS', 'KeyD'];
const _dp = makeCarPose();

export function makeDoors(G, world, p, char, hooks) {
  const tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3(), circ = { x: 0, z: 0 };
  const swings = [];   // doors nobody is holding, on their way to an angle: { v, side, to, rate }
  const reach = { L: { w: 0, x: 0, y: 0, z: 0 }, R: { w: 0, x: 0, y: 0, z: 0 } };

  // ---- the car's own frame ------------------------------------------------------------------------
  const geom = (v) => { const A = v.sys.model(v.type).anchors, D = A.door; return { W2: A.W2, zR: D.zRear, zH: D.zHinge, xH: D.xHinge, len: D.len, seat: A.seat, L2: v.dims.length / 2 }; };
  const pts = (v, sg) => { const g = geom(v); return { A: [sg * (g.W2 + (v.doorInfo?.hinge === 'up' ? 0.26 : 0.38)), g.zR + 0.02], A2: [sg * (g.W2 + 0.6), g.zR - 0.14], B: [sg * (g.W2 + 0.4), g.zR + 0.38], C: [sg * g.seat[0], g.seat[2]], D: [g.seat[0], g.seat[2]], g }; };
  const toLocal = (v, x, z) => { const dx = x - v.pos.x, dz = z - v.pos.z, sh = Math.sin(v.heading), ch = Math.cos(v.heading); return [dx * ch - dz * sh, dx * sh + dz * ch]; };
  const seatDy = (v) => geom(v).seat[1] - 1.17;      // how much higher than a saloon's this seat is

  // Is there room for a person (radius r) at this point? Walls, poles and every other vehicle count; the car itself does not.
  function clear(x, z, r, self) {
    const y = G.groundY(x, z), pl = G.level.playable;
    if (x < pl.minX + r || x > pl.maxX - r || z < pl.minZ + r || z > pl.maxZ - r) return false;
    const near = G.collision.near ? G.collision.near(x, z, r + 1).slice() : [...G.collision.boxes, ...G.collision.circles];
    for (const b of near) {
      if (!('minX' in b) || b.tag === 'vehicle' || b.y1 <= y + 0.25 || b.y0 >= y + 1.8) continue;
      const cx = Math.max(b.minX, Math.min(x, b.maxX)), cz = Math.max(b.minZ, Math.min(z, b.maxZ));
      if ((x - cx) * (x - cx) + (z - cz) * (z - cz) < r * r) return false;
    }
    for (const c of near) { if ('minX' in c || c.y1 <= y + 0.25 || c.y0 >= y + 1.8) continue; if ((x - c.x) * (x - c.x) + (z - c.z) * (z - c.z) < (r + c.r) * (r + c.r)) return false; }
    for (const o of G.vehicles.list) { if (o === self) continue; const [lx, lz] = toLocal(o, x, z); if (Math.abs(lx) < o.dims.width / 2 + r && Math.abs(lz) < o.dims.length / 2 + r) return false; }
    return true;
  }
  const clearL = (v, q, r = 0.27) => { v.toWorld(q[0], 0, q[1], tmp); return clear(tmp.x, tmp.z, r, v); };
  // A door can be used if there is room to stand at it and room for it to swing.
  function usable(v, side) {
    const sg = side === 'L' ? 1 : -1, P = pts(v, sg), g = P.g;
    if (!clearL(v, P.A) || !clearL(v, P.A2) || !clearL(v, P.B)) return false;
    for (const a of [0.45, 0.8, DOOR_OPEN]) if (!clearL(v, [sg * (g.xH + g.len * Math.sin(a)), g.zH - g.len * Math.cos(a)], 0.08)) return false;
    return true;
  }
  // The way on foot from where he stands to point A of that door, round the nearer end of the car if he is on the wrong side.
  function route(v, side) {
    const sg = side === 'L' ? 1 : -1, P = pts(v, sg), g = P.g, [lx, lz] = toLocal(v, p.pos.x, p.pos.z);
    const lane = g.W2 + 0.62, ze = g.L2 + 0.62, beside = Math.abs(lz) < g.L2 + 0.4, out = [];
    if (lx * sg >= g.W2 + 0.2 || (beside && lx * sg > 0)) return [P.A];
    for (const e of lz >= 0 ? [1, -1] : [-1, 1]) {
      const way = [];
      if (beside) way.push([-sg * lane, e * ze]);
      way.push([sg * lane, e * ze], P.A);
      if (way.every((q, i) => i === way.length - 1 || clearL(v, q, 0.3))) out.push(way);
    }
    if (!out.length) return null;
    const lenOf = (way) => { let d = 0, x = lx, z = lz; for (const q of way) { d += Math.hypot(q[0] - x, q[1] - z); x = q[0]; z = q[1]; } return d; };
    return out.length > 1 && lenOf(out[1]) < lenOf(out[0]) - 0.5 ? out[1] : out[0];
  }

  // ---- doors left to themselves ---------------------------------------------------------------------
  function swing(v, side, to, rate = 3.2) { const i = swings.findIndex((s) => s.v === v && s.side === side); if (i >= 0) swings.splice(i, 1); swings.push({ v, side, to, rate }); }
  function drop(v, side) { const i = swings.findIndex((s) => s.v === v && s.side === side); if (i >= 0) swings.splice(i, 1); }
  function updateSwings(dt) {
    for (let i = swings.length - 1; i >= 0; i--) {
      const s = swings[i];
      if (!G.vehicles.list.includes(s.v)) { swings.splice(i, 1); continue; }
      const a = s.v.doorAngle(s.side), d = s.to - a, st = s.rate * dt;
      if (Math.abs(d) <= st) { s.v.setDoor(s.side, s.to); swings.splice(i, 1); if (s.to === 0 && a > 0.05) G.audio?.play('car_door_close', { pos: s.v.pos, gain: 0.7 }); } else s.v.setDoor(s.side, a + Math.sign(d) * st);
    }
  }

  // ---- what the body is told ------------------------------------------------------------------------
  function clearPose() { char.carAnim = null; char.seatT = null; char.bend = 0; char.bendSide = 0; char.wheelW = 1; char.stowed = false; reach.L.w = reach.R.w = 0; char.reach = null; foot.L.w = foot.R.w = 0; char.feetT = null; }
  function setReach(hand, w, pt) { const r = reach[hand]; r.w = w; if (pt) { r.x = pt.x; r.y = pt.y; r.z = pt.z; } char.reach = reach; }
  // Map reference car coordinates (CAR_REF) to any vehicle's actual door/seat dimensions
  function mapRoot(v, sg, up, rx, rz) {
    const g = geom(v), aX = g.W2 + (up ? 0.26 : 0.38);
    if (sg && rx * sg >= CAR_REF.seatX) {
      const u = (rx * sg - CAR_REF.seatX) / (CAR_REF.W2 + 0.38 - CAR_REF.seatX);
      return [sg * (g.seat[0] + u * (aX - g.seat[0])), g.seat[2] + (rz - CAR_REF.seatZ) * (g.len / 1.07)];
    }
    return [(rx / CAR_REF.seatX) * g.seat[0], g.seat[2] + (rz - CAR_REF.seatZ) * (g.len / 1.07)];
  }
  // Put him at a point of the car's frame, facing `yaw` off the car's heading, `seat` of the way into the seat.
  function place(X, q, yaw, seat, dt) {
    const v = X.v; v.toWorld(q[0], 0, q[1], tmp);
    const gy = G.groundY(tmp.x, tmp.z), y = mix(gy, v.pos.y + seatDy(v), seat);
    // how fast he is really moving over the ground, in his own frame: the legs step to it
    const h = v.heading + yaw, vx = dt > 1e-5 ? (tmp.x - p.pos.x) / dt : 0, vz = dt > 1e-5 ? (tmp.z - p.pos.z) / dt : 0;
    const fwd = clamp(vx * Math.sin(h) + vz * Math.cos(h), -3, 3), lat = clamp(vx * Math.cos(h) - vz * Math.sin(h), -3, 3);
    p.pos.set(tmp.x, y, tmp.z); char.heading = h; p.speed = 0; p.moveHeading = h;
    char.setMotion({ speed: seat > 0.5 ? 0 : fwd, strafe: seat > 0.5 ? 0 : lat, aiming: false, pitch: 0 });
    char.seatT = seat;
  }
  const lerp2 = (a, b, t) => [mix(a[0], b[0], t), mix(a[1], b[1], t)];

  // ---- getting in -----------------------------------------------------------------------------------
  function enter(v) {
    if (p.xfer || !p.alive || !p.enabled || p.mode !== 'foot') return false;
    if (!v.doorInfo) { hooks.seat(v); return true; }   // (a stand-in vehicle with no doors: straight in, as before)
    // Prefer the door on the side the player is approaching from (passenger side enters passenger door & shifts to driver seat)
    const [lx] = toLocal(v, p.pos.x, p.pos.z);
    const order = lx >= 0 ? ['L', 'R'] : ['R', 'L'];
    let side = null, way = null;
    for (const s of order) { if (!usable(v, s)) continue; const w = route(v, s); if (w) { side = s; way = w; break; } }
    if (!side) { world.hud.toast('No room to open a door'); return false; }
    const fpWas = p.fp; if (fpWas) p.setFirstPerson(false);
    p.aiming = false; p.weapons.scoped = false; world.hud.scope?.(false); char.group.visible = true;
    char.stowed = true;                                // whatever he carries is put away before he reaches for the handle
    p.xfer = { kind: 'enter', v, side, sg: side === 'L' ? 1 : -1, phase: 'walk', t: 0, way, wi: 0, stuck: 0, best: 1e9, at: v.pos.clone(), fpWas, age: 0, snd: 0 };
    world.hud.prompt('', null);
    return true;
  }
  function cancel() {
    const X = p.xfer; if (!X) return;
    p.xfer = null; clearPose();
    for (const s of ['L', 'R']) if (X.v.doorAngle?.(s) > 0) swing(X.v, s, 0);
    if (X.v.driver === p && p.mode !== 'car') X.v.driver = null;
    if (X.fpWas && p.mode === 'foot') p.setFirstPerson(true);
    p.moveHeading = char.heading;
  }
  function walk(X, dt) {
    const v = X.v, I = G.input;
    if (MOVE_KEYS.some((k) => I.pressed(k)) || I.padHit?.('LStick') || Math.hypot(v.pos.x - X.at.x, v.pos.z - X.at.z) > 0.6 || Math.abs(v.speed) > 2.5 || X.age > 7) { cancel(); return; }
    const last = X.wi === X.way.length - 1, q = X.way[X.wi]; v.toWorld(q[0], 0, q[1], tmp);
    const dx = tmp.x - p.pos.x, dz = tmp.z - p.pos.z, d = Math.hypot(dx, dz);
    if (d < (last ? 0.08 : 0.4)) {
      if (!last) { X.wi++; X.best = 1e9; return; }
      X.phase = 'door'; X.t = 0; X.from = toLocal(v, p.pos.x, p.pos.z); X.yaw0 = angleDelta(v.heading, char.heading);
      if (v.isTraffic) { v.driver = p; X.jacked = true; }   // somebody else's car: it stops being traffic the moment he has the handle
      else if (v.isPolice) v.driver = p;                    // a police car: police.js lets go of it the moment he has the handle
      X.door0 = v.doorAngle?.(X.side) || 0;                 // (a door left open, as officers leave theirs, opens on from there)
      return;
    }
    if (d < X.best - 0.03) { X.best = d; X.stuck = 0; } else if ((X.stuck += dt) > 0.8) { cancel(); return; }
    let total = d; for (let i = X.wi + 1; i < X.way.length; i++) total += Math.hypot(X.way[i][0] - X.way[i - 1][0], X.way[i][1] - X.way[i - 1][1]);
    const top = Math.min(total > 3.2 ? 5.4 : 3.1, 0.5 + total * 5);
    p.speed = damp(p.speed, top, 10, dt); p.moveHeading = Math.atan2(dx, dz);
    const stepLen = Math.min(d, p.speed * dt);
    p.pos.x += (dx / d) * stepLen; p.pos.z += (dz / d) * stepLen;
    circ.x = p.pos.x; circ.z = p.pos.z; G.collision.resolveCircle(circ, 0.3, { y: p.pos.y, height: 1.8 }); p.pos.x = circ.x; p.pos.z = circ.z;
    p.pos.y = damp(p.pos.y, G.groundY(p.pos.x, p.pos.z), 18, dt);
    const targetYaw = last && d < 0.7 ? v.heading - X.sg * 0.42 : p.moveHeading;
    char.heading += angleDelta(char.heading, targetYaw) * Math.min(1, dt * 10);
    const rel = angleDelta(char.heading, p.moveHeading);
    char.setMotion({ speed: p.speed * Math.cos(rel), strafe: p.speed * Math.sin(rel), aiming: false, pitch: p.pitch });
    p.stepAcc += p.speed * dt; if (p.stepAcc > (p.speed > 5 ? 1.15 : 0.72)) { p.stepAcc = 0; G.events.emit('footstep', { pos: p.pos, wet: true, run: p.speed > 5 }); }
  }
  // ---- the legs over the sill (wave 12) ------------------------------------------------------------
  // Where the sill under an open door is: rays across the opening from outside at rising heights, the highest that
  // still meets the body below the opening (car frame, metres above the car's origin). Measured once per car type.
  const _rc = new THREE.Raycaster(), _ro = new THREE.Vector3(), _rd = new THREE.Vector3(), sills = new Map();
  function sillTop(v, sg) {
    const key = v.type + (v.spec?.v2 ? '2' : '') + sg; if (sills.has(key)) return sills.get(key);
    const g = geom(v), zm = g.zR * 0.6 + g.zH * 0.4; let top = 0.3, hit0 = false;
    if (!v.hi || !(v.doorAngle(sg > 0 ? 'L' : 'R') > DOOR_OPEN * 0.8)) return 0.45;   // (not yet measurable: a safe guess, not kept)
    v.hi.updateMatrixWorld(true);
    for (let y = 0.08; y < 1.0; y += 0.02) {
      v.toWorld(sg * (g.W2 + 0.5), y, zm, _ro); v.toWorld(sg * (g.W2 - 0.35), y, zm, _rd); _rd.sub(_ro); const far = _rd.length(); _rd.normalize();
      _rc.set(_ro, _rd); _rc.far = far;
      const hit = _rc.intersectObject(v.hi, true).some((h) => h.object.visible !== false && h.object.parent?.visible !== false && !/door_/.test(h.object.parent?.parent?.name || ''));
      if (hit) { top = y; hit0 = true; } else if (hit0) break;
    }
    sills.set(key, top); return top;
  }
  // a foot's ankle carried from a to b (world points) over the sill: level and eased, raised so its sole clears the sill
  // top by 6 cm where it crosses the car's side (sx: the side's x in the car frame), pitched toes-down in the air
  const foot = { L: { w: 0, x: 0, y: 0, z: 0, p: 0, yaw: 0 }, R: { w: 0, x: 0, y: 0, z: 0, p: 0, yaw: 0 } };
  const ehOf = (u) => ease((u - 0.15) / 0.7);
  function overSill(v, F, a, b, u, sill, sg, out) {
    const e = ease(u), la = toLocal(v, a.x, a.z), lb = toLocal(v, b.x, b.z), W2 = geom(v).W2, ya = a.y, yb = b.y;
    // the sole clears the sill over its whole width (from its outer face to 24 cm inside it): the lift is what the
    // highest demand along that stretch needs
    let lift = 0.03;
    for (const sx of [W2 + 0.1, W2 + 0.02, W2 - 0.08, W2 - 0.16, W2 - 0.24]) {
      const cross = Math.abs(la[0] - lb[0]) > 1e-3 ? (la[0] - sg * sx) / (la[0] - lb[0]) : 0.5; if (cross <= 0.02 || cross >= 0.98) continue;
      let lo = 0, hi = 1; for (let i = 0; i < 14; i++) { const m = (lo + hi) / 2; if (ehOf(m) < cross) lo = m; else hi = m; }   // (the moment it is over that point)
      const ec = ease(lo), need = v.pos.y + sill + 0.13 + 0.085 - (ya + (yb - ya) * ec); if (need > 0) lift = Math.max(lift, need / Math.sin(Math.PI * ec) + 0.03);
    }
    const eh = ehOf(u);   // (it leaves the ground and lands nearly straight down: it travels across between)
    out.x = a.x + (b.x - a.x) * eh; out.z = a.z + (b.z - a.z) * eh; out.y = ya + (yb - ya) * e + lift * Math.sin(Math.PI * e);
    F.p = 0.35 * Math.sin(Math.PI * e) ** 2; out.h = a.h != null && b.h != null ? lerpA(a.h, b.h, e) : b.h ?? a.h;
    return out;
  }
  const _fq = new THREE.Quaternion(), _fz = new THREE.Vector3();
  const ankleOf = (side, out) => { const b = char.bones['foot' + side]; b.getWorldPosition(out); b.getWorldQuaternion(_fq); _fz.set(0, 0, 1).applyQuaternion(_fq); out.h = Math.atan2(_fz.x, _fz.z); return out; };
  const lerpA = (a, b, t) => a + angleDelta(a, b) * t;
  function setFoot(side, w, pt, yaw = 0, kneeUp = 0) { const F = foot[side]; F.w = w; if (pt) { F.x = pt.x; F.y = pt.y; F.z = pt.z; F.wyaw = pt.h; } F.yaw = yaw; F.up = kneeUp * 2.5; F.out = 0.25 * (1 - kneeUp) + 0.1 * kneeUp; char.feetT = foot; }   // (kneeUp 1: the knee goes up, as it must over a sill or seated, not forward)
  // the footwell's floor under the pedals (car frame, above its origin): a ray down from below the dashboard
  const floors = new Map();
  function floorOf(v, sg) {
    const key = v.type + (v.spec?.v2 ? '2' : '') + sg; if (floors.has(key)) return floors.get(key);
    const g = geom(v); let y = 0.15;
    if (v.hi) { v.hi.updateMatrixWorld(true); v.toWorld(sg * g.seat[0], g.seat[1] - 0.45, g.seat[2] + 0.62, _ro); _rd.set(0, -1, 0); _rc.set(_ro, _rd); _rc.far = 1.2;
      const h = _rc.intersectObject(v.hi, true).find((q) => { let o = q.object; while (o) { if (o.visible === false) return false; o = o.parent; } return true; }); if (h) y = h.point.y - v.pos.y; }
    floors.set(key, y); return y;
  }
  // where each seated ankle rests: on the footwell floor, ahead of the seat, either side of the seat's middle
  const seatedAnkle = (v, sg, near, out) => { const g = geom(v), sc = char.spec?.build?.height ?? 1; v.toWorld(sg * g.seat[0] + (near ? -sg : sg) * 0.12 * sc, floorOf(v, sg) + 0.09 * sc, g.seat[2] + 0.6 * sc, out); out.h = v.heading; return out; };
  // a foot carried from a to b on the ground: a step (lifted a few centimetres, eased)
  function stepTo(F, a, b, u, out, lift = 0.07) {
    const e = ease(u), d = Math.hypot(b.x - a.x, b.z - a.z), l = d < 0.03 ? 0 : lift;   // (a foot that need not move is not lifted)
    const eh = l ? ehOf(u) : e; out.x = a.x + (b.x - a.x) * eh; out.z = a.z + (b.z - a.z) * eh; out.y = a.y + (b.y - a.y) * e + l * Math.sin(Math.PI * e); F.p = 0;   // (no heel lift about the ankle: that would drag the toes)
    out.h = a.h != null && b.h != null ? lerpA(a.h, b.h, e) : b.h ?? a.h; return out; }
  // where the two ankles stand for the root at q (car frame) facing yaw off the car's heading: either side of it
  function stance(v, q, yaw, outer, out) { const sc = char.spec?.build?.height ?? 1, h = v.heading + yaw; v.toWorld(q[0], 0, q[1], out); const k = (outer ? 1 : -1) * 0.105 * sc; out.x += k * Math.cos(h); out.z -= k * Math.sin(h); out.y = G.groundY(out.x, out.z) + 0.085 * sc; out.h = h + (outer ? 1 : -1) * 0.12; return out; }   // (the toes turned out a little)
  const _fa = new THREE.Vector3(), _fb = new THREE.Vector3(), _fc = new THREE.Vector3();

  function doorIn(X, dt) {
    const v = X.v, sg = X.sg, side = X.side, t = (X.t += dt);
    const hand = sg > 0 ? 'R' : 'L', inner = sg > 0 ? 'L' : 'R';
    const hIdx = sg > 0 ? 1 : 0, iIdx = 1 - hIdx;
    const up = v.doorInfo.hinge === 'up';
    if (t < 0.36 && (MOVE_KEYS.some((k) => G.input.pressed(k)) || G.input.padHit?.('LStick'))) { cancel(); return; }

    const clip = CAR_CLIPS['car_enter_' + side];
    sampleCarClip(clip, t, _dp);

    // Door angle follows the Blender curve (upward doors open slightly narrower as he ducks in)
    const dMax = up && t > 1.0 && t < 1.92 ? 0.85 * DOOR_OPEN : DOOR_OPEN;
    const ang = t < 1.92 ? Math.max(X.door0 || 0, _dp.door * dMax) : _dp.door * dMax;
    drop(v, side); v.setDoor(side, ang);

    if (!X.snd && t >= 0.34) { X.snd = 1; G.audio?.play('car_door_open', { pos: v.pos }); }
    if (X.jacked && !X.out && t >= 0.85) { X.out = true; hooks.jacked(v, side); }
    if (!X.joltSeat && t >= 1.62) { X.joltSeat = true; v.jolt?.(sg * 0.18, -0.14); }
    if (X.snd === 1 && t >= 2.38) { X.snd = 2; G.audio?.play('car_door_close', { pos: v.pos }); v.jolt?.(-sg * 0.12, -0.06); }

    // Map Blender clip root from CAR_REF to this vehicle, smoothly blending from X.from/X.yaw0 at entry
    const s0 = ease(seg(t, 0, 0.20));
    const qClip = mapRoot(v, sg, up, _dp.root[0], _dp.root[2]);
    const q = lerp2(X.from, qClip, s0);
    const yaw = X.yaw0 + angleDelta(X.yaw0, _dp.root[3]) * s0;
    place(X, q, yaw, _dp.seatW, dt);

    char.carAnim = { clip: clip.name, t, w: ease(seg(t, 0, 0.16)) };
    char.wheelW = _dp.wheelW;

    // Layer per-car footwell IK so shoes settle on the actual floorpan across sedans, pickups, and supercars
    const nearSide = sg > 0 ? 'R' : 'L', farSide = sg > 0 ? 'L' : 'R';
    if (_dp.feet[hIdx] === 2) {
      seatedAnkle(v, sg, true, _fb);
      setFoot(nearSide, ease(seg(t, 1.56, 1.72)), _fb, 0, 1);
    } else foot[nearSide].w = 0;
    if (_dp.feet[iIdx] === 2) {
      seatedAnkle(v, sg, false, _fb);
      setFoot(farSide, ease(seg(t, 1.92, 2.08)), _fb, 0, 1);
    } else foot[farSide].w = 0;

    // Layer per-car hand IK onto the actual door handle & inner pull
    const rwHandle = _dp.reach[hIdx] * (up ? 1 - ease(seg(ang, 0.22, 0.5)) : 1);
    setReach(hand, rwHandle, v.doorPoint(side, 'handle', tmp2));
    v.doorPoint(side, 'pull', tmp2);
    char.bones['upperarm' + inner].getWorldPosition(_fa);
    const reachable = clamp((0.64 * (char.spec?.build?.height ?? 1) - _fa.distanceTo(tmp2)) / 0.1 + 0.5, 0, 1);
    setReach(inner, _dp.reach[iIdx] * (0.35 + 0.65 * reachable), tmp2);

    if (t >= clip.dur) {
      v.setDoor(side, 0);
      if (side === 'R') {
        // Entered passenger seat: now shift across center console into the driver's seat
        X.phase = 'shift'; X.t = 0; X.joltShift = false;
        reach.L.w = reach.R.w = 0; foot.L.w = foot.R.w = 0;
      } else {
        p.xfer = null; p.xferCool = G.time.t + 0.45; clearPose();
        hooks.seat(v); p.camEase = 0.6; if (X.fpWas) p.fp = true;
      }
    }
  }

  function shiftIn(X, dt) {
    const v = X.v, t = (X.t += dt);
    const clip = CAR_CLIPS.car_shift_R_to_L;
    sampleCarClip(clip, t, _dp);
    v.setDoor('R', 0);

    if (!X.joltShift && t >= 0.64) { X.joltShift = true; v.jolt?.(0.11, -0.07); }

    const q = mapRoot(v, 0, false, _dp.root[0], _dp.root[2]);
    place(X, q, _dp.root[3], 1, dt);
    char.carAnim = { clip: clip.name, t, w: 1 };
    char.wheelW = _dp.wheelW;
    reach.L.w = reach.R.w = 0;

    if (_dp.feet[0] === 2) {
      seatedAnkle(v, 1, false, _fb);
      setFoot('L', ease(seg(t, 0.48, 0.62)), _fb, 0, 1);
    } else foot.L.w = 0;
    if (_dp.feet[1] === 2) {
      seatedAnkle(v, 1, true, _fb);
      setFoot('R', ease(seg(t, 0.70, 0.84)), _fb, 0, 1);
    } else foot.R.w = 0;

    if (t >= clip.dur) {
      p.xfer = null; p.xferCool = G.time.t + 0.45; clearPose();
      hooks.seat(v); p.camEase = 0.6; if (X.fpWas) p.fp = true;
    }
  }

  // ---- getting out ----------------------------------------------------------------------------------
  function exit() {
    const v = p.vehicle; if (p.xfer || !v || p.mode !== 'car') return false;
    if (!v.doorInfo) { hooks.unseat(v, true); return true; }
    const side = usable(v, 'L') ? 'L' : usable(v, 'R') ? 'R' : null;
    if (!side) { world.hud.toast('No room to open a door'); return false; }
    p.xfer = { kind: 'exit', v, side, sg: side === 'L' ? 1 : -1, phase: side === 'R' ? 'shift_out' : 'door', t: 0, fpWas: p.fp, age: 0, snd: 0 };
    world.hud.prompt('', null);
    return true;
  }
  function doorOut(X, dt) {
    const v = X.v, sg = X.sg, side = X.side, up = v.doorInfo.hinge === 'up';
    const c = v.controls;
    if (p.mode === 'car') {
      c.throttle = 0; c.steer = 0; c.brake = 1; c.handbrake = true;
      if (Math.abs(v.speed) > 0.3) return;   // wait for the car to finish rolling before shifting/opening the door
    }
    if (X.phase === 'shift_out') {
      const t = (X.t += dt), clip = CAR_CLIPS.car_shift_R_to_L;
      const sampleT = Math.max(0, clip.dur - t);
      sampleCarClip(clip, sampleT, _dp);
      const q = mapRoot(v, 0, false, _dp.root[0], _dp.root[2]);
      v.toWorld(q[0], 0, q[1], tmp);
      p.pos.set(tmp.x, v.pos.y + seatDy(v), tmp.z);
      char.heading = v.heading + _dp.root[3];
      char.seatT = 1;
      char.carAnim = { clip: clip.name, t: sampleT, w: 1 };
      reach.L.w = reach.R.w = 0; foot.L.w = foot.R.w = 0;
      if (t >= clip.dur) { X.phase = 'door'; X.t = 0; }
      return;
    }

    const t = (X.t += dt), clip = CAR_CLIPS['car_exit_' + side];
    sampleCarClip(clip, t, _dp);

    const hand = sg > 0 ? 'R' : 'L', inner = sg > 0 ? 'L' : 'R';
    const hIdx = sg > 0 ? 1 : 0, iIdx = 1 - hIdx;

    drop(v, side); v.setDoor(side, _dp.door * DOOR_OPEN);
    if (!X.snd && t >= 0.08) { X.snd = 1; G.audio?.play('car_door_open', { pos: v.pos }); }
    if (!X.joltOut && t >= 0.85) { X.joltOut = true; v.jolt?.(-sg * 0.12, 0.08); }
    if (X.snd === 1 && t >= 2.08) { X.snd = 2; G.audio?.play('car_door_close', { pos: v.pos }); v.jolt?.(-sg * 0.10, -0.05); }
    if (p.mode === 'car' && t >= 0.50) { hooks.unseat(v, false); char.stowed = true; if (X.fpWas) p.setFirstPerson(false); p.camEase = 0.6; }

    const q = mapRoot(v, sg, up, _dp.root[0], _dp.root[2]);
    if (p.mode === 'car') {
      v.toWorld(q[0], 0, q[1], tmp);
      p.pos.set(tmp.x, v.pos.y + seatDy(v), tmp.z);
      char.heading = v.heading + _dp.root[3];
      char.seatT = _dp.seatW;
    } else {
      place(X, q, _dp.root[3], _dp.seatW, dt);
    }

    // Fade gently back into idle stance in the final 0.18s
    const wOut = 1 - ease(seg(t, clip.dur - 0.18, clip.dur));
    char.carAnim = { clip: clip.name, t, w: wOut };
    char.wheelW = _dp.wheelW;

    // Layer per-car pull/edge hand IK
    setReach(inner, _dp.reach[iIdx] * wOut, v.doorPoint(side, 'pull', tmp2));
    setReach(hand, _dp.reach[hIdx] * wOut, v.doorPoint(side, up ? 'handle' : 'edge', tmp2).setY(tmp2.y + (up ? 0 : 0.12)));

    if (t >= clip.dur) {
      if (char.anim) {
        const sc = char.spec?.build?.height ?? 1;
        for (const [lg, idx] of [['L', 0], ['R', 1]]) {
          char.bones['foot' + lg].getWorldPosition(_fa);
          plantFoot(char.anim, idx, _fa.x, _fa.z, char.heading, sc);
        }
      }
      p.xfer = null; p.xferCool = G.time.t + 0.45; clearPose(); v.setDoor(side, 0); p.moveHeading = char.heading;
      if (X.fpWas) p.setFirstPerson(true);
    }
  }

  return {
    enter, exit, cancel, usable, clear, swing, points: pts,
    get active() { return !!p.xfer; },
    update(dt) {
      updateSwings(dt);
      const X = p.xfer;
      if (!X && p.mode === 'car' && p.vehicle?.doorInfo && char.anim?.seatW > 0.5) {   // (driving: the feet rest on the footwell floor, not through it)
        const v = p.vehicle, sg = 1; seatedAnkle(v, sg, true, _fc); setFoot('R', 1, _fc, 0, 1); seatedAnkle(v, sg, false, _fc); setFoot('L', 1, _fc, 0, 1); foot.L.p = foot.R.p = -0.15;
      } else if (!X && char.feetT && p.mode !== 'car') { char.feetT = null; foot.L.w = foot.R.w = 0; }
      if (!X) return;
      X.age += dt;
      // cut short: he was killed or taken, or the car is gone
      if (!p.alive || !p.enabled || !G.vehicles.list.includes(X.v)) {
        if (X.kind === 'enter' && (char.seatT || 0) >= 0.5 && p.alive) { p.xfer = null; clearPose(); hooks.seat(X.v); swing(X.v, X.side, 0); } else cancel();
        return;
      }
      if (X.kind === 'enter') {
        if (X.phase === 'walk') walk(X, dt);
        else if (X.phase === 'shift') shiftIn(X, dt);
        else doorIn(X, dt);
      } else doorOut(X, dt);
    },
  };
}
