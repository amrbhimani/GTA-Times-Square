// What holds a Jolt car up and pushes it along: four sprung wheels standing on the ground query, then the same tyre
// model the legacy backend drives with (physics.js). The tyre forces act at the centre of mass, so cornering does not
// roll the body (the visible lean stays the cosmetic spring in vehicle.js); for a moment after a hard side hit they act
// at the road instead, which lets a struck car trip over its tyres.
import * as THREE from 'three';
import { driveForces, settleDrive } from '../physics.js';

// Suspension, design choices: a 1.8 Hz ride (about 8 cm of sag at rest), lightly damped, with a stiff stop.
const SPRING_HZ = 1.8, DAMPING = 0.45, BUMP_TRAVEL = 0.12, BUMP_STIFFNESS = 8;
const OMEGA = 2 * Math.PI * SPRING_HZ;
export const SAG = 9.81 / OMEGA ** 2;
const UPRIGHT = 0.5;                       // wheels carry the car while it is within 60 degrees of upright
const ENVELOPE = [-0.2, 0, 0.2];           // metres fore and aft of the hub: the wheel rolls up a kerb, not into it
const HOLD_SPEED = 0.3;                    // below this with no throttle the car stands on any slope

const _fwd = new THREE.Vector3(), _left = new THREE.Vector3(), _up = new THREE.Vector3(), _w = new THREE.Vector3();
const _n = new THREE.Vector3(), _vel = new THREE.Vector3(), _ang = new THREE.Vector3(), _com = new THREE.Vector3(), _r = new THREE.Vector3();
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

// Wheel positions in the car's frame (left front, right front, left rear, right rear; +x is the car's left) with each
// one's spring and damper. The axles sit where the tyre model puts them, and share the weight accordingly.
export function wheelLayout(v) {
  const s = v.spec, { m, a, b } = v.ph, half = (s.W - s.tw) / 2 - 0.05;
  return [[half, a, b], [-half, a, b], [half, -b, a], [-half, -b, a]].map(([x, z, lever]) => {
    const mass = m * lever / (a + b) / 2;
    return { x, z, r: s.wr, k: mass * OMEGA ** 2, c: 2 * DAMPING * mass * OMEGA };
  });
}

const _contact = [0, 0, 0, 0], _height = [0, 0, 0, 0], _force = [0, 0, 0, 0], _at = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];

// One fixed step, before the world's. ground(x, z, y): the drivable height under a wheel at height y.
export function driveBody(rec, world, ground, controls, grip, h) {
  const v = rec.v, p = v.ph, body = rec.body;
  const at = body.GetPosition(), px = at.GetX(), py = at.GetY(), pz = at.GetZ();
  const rq = body.GetRotation(); rec.q.set(rq.GetX(), rq.GetY(), rq.GetZ(), rq.GetW());
  const lv = body.GetLinearVelocity(); _vel.set(lv.GetX(), lv.GetY(), lv.GetZ());
  const av = body.GetAngularVelocity(); _ang.set(av.GetX(), av.GetY(), av.GetZ());
  const cm = body.GetCenterOfMassPosition(); _com.set(cm.GetX(), cm.GetY(), cm.GetZ());
  _fwd.set(0, 0, 1).applyQuaternion(rec.q); _left.set(1, 0, 0).applyQuaternion(rec.q); _up.set(0, 1, 0).applyQuaternion(rec.q);
  // the car's heading axes in the ground plane (kept from the last step while it stands on its nose or tail)
  const flat = Math.hypot(_fwd.x, _fwd.z);
  if (flat > 0.3) rec.ahead.set(_fwd.x / flat, 0, _fwd.z / flat);
  const fx = rec.ahead.x, fz = rec.ahead.z, lx = fz, lz = -fx;

  // ---- wheels -------------------------------------------------------------------------------------
  for (let i = 0; i < 4; i++) {
    const w = rec.wheels[i];
    _contact[i] = 0; _force[i] = 0;
    _w.set(w.x, 0, w.z).applyQuaternion(rec.q); _at[i].set(px + _w.x, py + _w.y, pz + _w.z);
    let height = -Infinity;
    for (const s of ENVELOPE) height = Math.max(height, ground(_at[i].x + fx * s, _at[i].z + fz * s, _at[i].y) - (w.r - Math.sqrt(w.r * w.r - s * s)));
    _height[i] = height;
    rec.susp[i] = clamp(height - _at[i].y, -SAG, BUMP_TRAVEL);
    if (_up.y > UPRIGHT && height - _at[i].y + SAG > 0) _contact[i] = 1;
  }
  const front = (_contact[0] + _contact[1]) / 2, rear = (_contact[2] + _contact[3]) / 2, onRoad = (front + rear) / 2;
  // the road's normal, from the four heights
  _n.set(0, 1, 0);
  const vx0 = _vel.x * fx + _vel.z * fz, vy0 = _vel.x * lx + _vel.z * lz;
  if (onRoad === 1 && (Math.abs(vx0) > HOLD_SPEED || controls.throttle)) {
    const along = (_height[0] + _height[1] - _height[2] - _height[3]) / 2 / (p.a + p.b);
    const across = (_height[0] + _height[2] - _height[1] - _height[3]) / 2 / (rec.wheels[0].x * 2);
    _n.set(-fx * along - lx * across, 1, -fz * along - lz * across).normalize();
  }
  for (let i = 0; i < 4; i++) {
    if (!_contact[i]) continue;
    const w = rec.wheels[i], depth = _height[i] - _at[i].y + SAG;
    _r.copy(_at[i]).sub(_com);
    const closing = _w.copy(_ang).cross(_r).add(_vel).dot(_n);
    let f = w.k * depth - w.c * closing;
    const past = depth - SAG - BUMP_TRAVEL; if (past > 0) f += BUMP_STIFFNESS * w.k * past;
    _force[i] = Math.max(0, f);
  }

  // ---- tyres --------------------------------------------------------------------------------------
  p.vx = vx0; p.vy = vy0; p.r = _ang.dot(_up);
  const r0 = p.r;
  const f = driveForces(p, controls, grip, h, front, rear);
  p.vx += f.axB * h; p.vy += f.ayB * h; p.r += f.rdot * h;
  settleDrive(p, f, h, onRoad);
  const dvx = p.vx - vx0, dvy = p.vy - vy0, dr = p.r - r0;
  const tripping = rec.trip > 0 && onRoad > 0;
  const side = tripping ? 0 : dvy;
  body.SetLinearVelocity(world.vec(_vel.x + fx * dvx + lx * side, _vel.y, _vel.z + fz * dvx + lz * side));
  body.SetAngularVelocity(world.vec(_ang.x + _up.x * dr, _ang.y + _up.y * dr, _ang.z + _up.z * dr));
  if (tripping) body.AddImpulse(world.vec(lx * dvy * p.m, 0, lz * dvy * p.m), world.point(_com.x - _up.x * p.hcg, _com.y - _up.y * p.hcg, _com.z - _up.z * p.hcg));
  for (let i = 0; i < 4; i++) {
    if (!_force[i]) continue;
    const j = _force[i] * h;
    body.AddImpulse(world.vec(_n.x * j, _n.y * j, _n.z * j), world.point(_at[i].x, _at[i].y, _at[i].z));
  }
  rec.grounded = onRoad;
  // The visual effects follow the same rear-wheel support as the tyre model.
  p.rearContact = _contact[2] | (_contact[3] << 1);
  p.spin += (p.vx * h) / v.spec.wr;
}
