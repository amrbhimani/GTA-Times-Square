// The Jolt backend: one physics owner for every car near the action. vehicles/index.js calls step() once per fixed
// tick in place of the legacy stepVehicle and collidePair. A car is here in one of three ways:
//   drive    not parked: a dynamic body on sprung wheels, driven by the tyre model
//   parked   parked and near a live car: a sleeping dynamic body that a hit wakes (the car stays "parked")
//   traffic  on rails (game/traffic.js) and near a live car: a kinematic body that follows the lane pose; a hit that
//            is coming hands the car to "drive" before the world steps, so the hit moves it
// A car far from everything has no body.
//
// The Vehicle object stays the game's view of the car. After each step its pose, speed and velocity are written from
// the body; a value the game changed since then (a teleport, a staged speed, a blast) is written back to the body.
import * as THREE from 'three';
import { angleDelta } from '../../core/util.js';
import { reportHit, crashDamage } from '../physics.js';
import { createWorld, VEHICLE, PARKED, TRAFFIC, PROP } from './world.js';
import { createPatches } from './patches.js';
import { createJoltBreakables } from './breakables.js';
import { driveBody, wheelLayout } from './drive.js';

// design choices
const NEAR_EVERY = 6;                       // ticks between looks for parked and traffic cars that need a body (20 Hz)
const PROXY_RADIUS = 14, PROXY_LOOK = 0.8;  // metres round a live car, plus this many seconds of its travel
const RELEASE_EXTRA = 8;                    // how much further off a body is let go
const PATCH_RADIUS = 14, PATCH_URGENT = 6;  // metres of static world kept round a car, and built at once
const HANDOFF_SPEED = 1;                    // m/s of closing speed that takes a traffic car off its rails
const REPORT_SPEED = 1.2;                   // slower contacts are resting or brushing (reportHit's own threshold)
const HIT_COOL = 0.22;                      // seconds between two reports from one car, as in the legacy model
const TRIP_SPEED = 5, TRIP_TIME = 0.8;      // a side hit this hard puts the tyre forces at the road for a moment
const REST_SPEED = 0.06, REST_TIME = 0.75;  // an idle car this still for this long is put to sleep
const STEP_UP = 0.6;                        // a deck this far above a wheel is still the surface it is on
const RIGHT_DROP = 0.3;                     // a righted car is set down from this height
const CHASSIS = { chamfer: 0.3, roofIn: 0.22, waist: 0.62, floorMin: 0.22, floorOverSill: 0.08, friction: 0.3, restitution: 0.15 };
const PARKED_CONTROLS = Object.freeze({ throttle: 0, brake: 0.6, steer: 0, handbrake: true });
const Y = new THREE.Vector3(0, 1, 0);
const upOf = (q) => 1 - 2 * (q.x * q.x + q.z * q.z);

export function createJoltBackend(J, sys) {
  const G = sys.G, world = createWorld(J), { bodies, system } = world;
  const recs = new Map(), byId = new Map(), contacts = new Map(), live = [], needs = [];
  const patches = createPatches(world, G, (x, z) => sys.groundY(x, z), sys.bounds);
  const brk = G.breakables ? createJoltBreakables(J, world, G) : null;
  const ground = (x, z, y) => Math.max(sys.groundY(x, z), patches.deckHeight(x, z, y + STEP_UP));
  let nextId = 1, tick = 0, steps = 0, handoffs = 0, reports = 0, peakBodies = 0, peakActive = 0;

  // ---- contacts ---------------------------------------------------------------------------------
  const pointVelocity = (body, x, y, z, out) => {
    if (body.IsStatic()) return out.set(0, 0, 0);
    const c = body.GetCenterOfMassPosition(), rx = x - c.GetX(), ry = y - c.GetY(), rz = z - c.GetZ();
    const w = body.GetAngularVelocity(), wx = w.GetX(), wy = w.GetY(), wz = w.GetZ(), v = body.GetLinearVelocity();
    return out.set(v.GetX() + wy * rz - wz * ry, v.GetY() + wz * rx - wx * rz, v.GetZ() + wx * ry - wy * rx);
  };
  const _va = new THREE.Vector3(), _vb = new THREE.Vector3();
  // keeps the hardest contact of each pair of bodies in this step; they are answered after the step
  // Save at most one glancing contact per vehicle per step. Particle
  // emission happens after stepping, independently of damage thresholds.
  const brushes = new Map();
  const onContact = (ptr1, ptr2, manifoldPtr) => {
    const b1 = J.wrapPointer(ptr1, J.Body), b2 = J.wrapPointer(ptr2, J.Body), a = b1.GetUserData(), b = b2.GetUserData();
    if (!a && !b) return;
    // Snapped street furniture is loose debris: Jolt still pushes it (and the car) by mass, but it is not a crash.
    // Without this it has no car id and would be scored like a wall at the full closing speed.
    if (b1.GetObjectLayer() === PROP || b2.GetObjectLayer() === PROP) return;
    const m = J.wrapPointer(manifoldPtr, J.ContactManifold), count = m.mRelativeContactPointsOn1.size();
    if (!count) return;
    let x = 0, y = 0, z = 0;
    for (let i = 0; i < count; i++) { const p = m.GetWorldSpaceContactPointOn1(i); x += p.GetX() / count; y += p.GetY() / count; z += p.GetZ() / count; }
    const n = m.mWorldSpaceNormal, nx = n.GetX(), ny = n.GetY(), nz = n.GetZ();
    pointVelocity(b1, x, y, z, _va); pointVelocity(b2, x, y, z, _vb);
    const speed = (_va.x - _vb.x) * nx + (_va.y - _vb.y) * ny + (_va.z - _vb.z) * nz;
    if (speed < REPORT_SPEED) {
      if (G.fx?.scrape && Math.abs(ny)<.55 && speed>-.2) {
        const vx=_va.x-_vb.x, vz=_va.z-_vb.z;
        const tangent=vx*nz-vz*nx;
        if (Math.abs(tangent)>6) {
          const sign=byId.has(a) ? 1 : -1;
          const rec=byId.get(sign>0 ? a : b);
          if (rec) brushes.set(rec.v,{x,y,z,vx:sign*tangent*nz,vz:-sign*tangent*nx});
        }
      }
      return;
    }
    const key = a * 0x100000 + b, old = contacts.get(key);
    if (!old || speed > old.speed) contacts.set(key, { a, b, speed, x, y, z, nx, ny, nz });
  };
  const listener = new J.ContactListenerJS();
  listener.OnContactValidate = () => J.ValidateResult_AcceptAllContactsForThisBodyPair;
  listener.OnContactAdded = onContact;
  listener.OnContactPersisted = onContact;
  listener.OnContactRemoved = () => {};
  system.SetContactListener(listener);

  // one car's side of a contact: (nx, ny, nz) is the way it is pushed, away from what it met
  function answer(rec, other, c, sign) {
    const v = rec.v, p = v.ph;
    let nx = c.nx * sign, ny = c.ny * sign, nz = c.nz * sign;
    if (Math.abs(ny) < 0.7) { const l = Math.hypot(nx, nz); nx /= l; nz /= l; ny = 0; } else { nx = 0; nz = 0; ny = Math.sign(ny); }
    if (c.speed > TRIP_SPEED && Math.abs(nx * rec.ahead.z - nz * rec.ahead.x) > 0.7) rec.trip = TRIP_TIME;
    // a parked car only takes the damage (what struck it reports the hit), as in the legacy model
    if (v._parked) { if (p.hitCool <= 0) { p.hitCool = HIT_COOL; crashDamage(v, other?.v, c.speed, null); } return; }
    if (p.hitCool > 0) return;
    reports++;
    reportHit(v, sys, c.speed, nx, nz, c.x, c.z, other ? other.v : null, ny, c.y);
  }
  function dispatch() {
    // Multiple manifolds may arrive together. Don't let a curb tap consume
    // the cooldown before a harder collision in the same step.
    for (const c of [...contacts.values()].sort((a,b) => b.speed - a.speed)) {
      const a = byId.get(c.a), b = byId.get(c.b);   // (the normal points from a to b)
      if (a) answer(a, b, c, -1);
      if (b) answer(b, a, c, 1);
    }
    contacts.clear();
    for (const [v,c] of brushes) G.fx?.scrape?.(v,c.x,c.y,c.z,c.vx,c.vz);
    brushes.clear();
  }

  // ---- bodies -----------------------------------------------------------------------------------
  function chassisShape(v) {
    const s = v.spec, w = s.W / 2, l = s.L / 2, { chamfer, roofIn, waist } = CHASSIS;
    const floor = Math.max(CHASSIS.floorMin, s.yb + CHASSIS.floorOverSill), points = [];
    for (const y of [floor, s.H * waist]) for (const sx of [-1, 1]) for (const sz of [-1, 1]) points.push([sx * (w - chamfer), y, sz * l], [sx * w, y, sz * (l - chamfer)]);
    for (const sx of [-1, 1]) points.push([sx * (w - roofIn), s.H, -l * 0.45], [sx * (w - roofIn), s.H, l * 0.1]);   // the cabin: narrower, set back
    return world.withCentreOfMass(world.hull(points, `the ${v.type} chassis`), 0, v.ph.hcg, 0);
  }

  function create(v, mode) {
    const s = v.spec, m = v.ph.m, shape = chassisShape(v), id = nextId++;
    const q = v.quat ? v.quat.clone() : new THREE.Quaternion().setFromAxisAngle(Y, v.heading);
    const settings = new J.BodyCreationSettings(shape, world.point(v.pos.x, v.pos.y, v.pos.z), world.quat(q.x, q.y, q.z, q.w),
      mode === 'traffic' ? J.EMotionType_Kinematic : J.EMotionType_Dynamic, mode === 'traffic' ? TRAFFIC : mode === 'parked' ? PARKED : VEHICLE);
    settings.mOverrideMassProperties = J.EOverrideMassProperties_MassAndInertiaProvided;
    const mass = settings.mMassPropertiesOverride;
    mass.mMass = m;
    // pitch, yaw (the tyre model's own) and roll
    mass.mInertia = J.Mat44.prototype.sScaleVec3(world.vec(m * (s.L * s.L + s.H * s.H) / 12, v.ph.izz, m * (s.W * s.W + s.H * s.H) / 12));
    settings.mAllowDynamicOrKinematic = true;
    settings.mMotionQuality = J.EMotionQuality_LinearCast;   // a car at speed must not pass through a railing
    settings.mFriction = CHASSIS.friction; settings.mRestitution = CHASSIS.restitution;
    settings.mLinearDamping = 0; settings.mAngularDamping = 0;
    const body = bodies.CreateBody(settings);
    J.destroy(settings); shape.Release();
    body.SetUserData(id);
    bodies.AddBody(body.GetID(), mode === 'parked' ? J.EActivation_DontActivate : J.EActivation_Activate);
    const rec = { v, id, body, mode, q, ahead: new THREE.Vector3(Math.sin(v.heading), 0, Math.cos(v.heading)), wheels: wheelLayout(v), susp: [0, 0, 0, 0], grounded: 1, trip: 0, rest: 0, awake: false, last: {} };
    recs.set(v, rec); byId.set(id, rec);
    if (mode !== 'traffic') { v.quat = q; v.susp = rec.susp; }
    snapshot(rec);
    return rec;
  }
  function release(v) {
    const rec = recs.get(v);
    if (!rec) return;
    world.destroyBody(rec.body);
    recs.delete(v); byId.delete(rec.id);
    // an upright car needs no more than its heading; one on its side keeps the pose it was left in
    if (v.quat && upOf(v.quat) > 0.999) v.quat = null;
    v.susp = null;
  }
  function snapshot(rec) {
    const { v, last } = rec, p = v.ph;
    last.x = v.pos.x; last.y = v.pos.y; last.z = v.pos.z; last.h = v.heading; last.vx = p.vx; last.vy = p.vy; last.r = p.r;
  }
  const changed = ({ v, last }) => v.pos.x !== last.x || v.pos.y !== last.y || v.pos.z !== last.z || v.heading !== last.h || v.ph.vx !== last.vx || v.ph.vy !== last.vy || v.ph.r !== last.r;

  // the game moved the car or changed its speed: tell the body
  function write(rec) {
    const { v, body, q, last } = rec, p = v.ph;
    const moved = v.pos.x !== last.x || v.pos.y !== last.y || v.pos.z !== last.z;
    if (v.heading !== last.h || !v.quat) { q.setFromAxisAngle(Y, v.heading); rec.ahead.set(Math.sin(v.heading), 0, Math.cos(v.heading)); v.quat = q; }
    if ((v.pos.x !== last.x || v.pos.z !== last.z) && v.pos.y === last.y) v.pos.y = ground(v.pos.x, v.pos.z, v.pos.y);
    const s = Math.sin(v.heading), c = Math.cos(v.heading);
    bodies.SetPositionRotationAndVelocity(body.GetID(), world.point(v.pos.x, v.pos.y, v.pos.z), world.quat(q.x, q.y, q.z, q.w),
      world.vec(s * p.vx + c * p.vy, moved ? 0 : (rec.vertical || 0), c * p.vx - s * p.vy), world.vec2(0, p.r, 0));
    bodies.ActivateBody(body.GetID());
    rec.rest = 0;
    snapshot(rec);
  }

  // the body's state, written to the game's car
  const _fwd = new THREE.Vector3(), _up = new THREE.Vector3();
  function publish(rec) {
    const { v, body, q } = rec, p = v.ph;
    const at = body.GetPosition(); v.pos.set(at.GetX(), at.GetY(), at.GetZ());
    const r = body.GetRotation(); q.set(r.GetX(), r.GetY(), r.GetZ(), r.GetW());
    _fwd.set(0, 0, 1).applyQuaternion(q); _up.set(0, 1, 0).applyQuaternion(q);
    const flat = Math.hypot(_fwd.x, _fwd.z);
    if (flat > 0.3) { rec.ahead.set(_fwd.x / flat, 0, _fwd.z / flat); v.heading += angleDelta(v.heading, Math.atan2(_fwd.x, _fwd.z)); }
    const lv = body.GetLinearVelocity(), vx = lv.GetX(), vy = lv.GetY(), vz = lv.GetZ(), av = body.GetAngularVelocity();
    p.vx = vx * rec.ahead.x + vz * rec.ahead.z; p.vy = vx * rec.ahead.z - vz * rec.ahead.x;
    p.r = av.GetX() * _up.x + av.GetY() * _up.y + av.GetZ() * _up.z;
    rec.vertical = vy;
    v.speed = p.vx; v.vel.set(vx, 0, vz);
    v.overturned = _up.y < 0.3;
    v.quat = q;
    snapshot(rec);
  }

  function setMode(rec, mode) {
    const id = rec.body.GetID(), v = rec.v;
    if (mode === 'traffic') { bodies.SetMotionType(id, J.EMotionType_Kinematic, J.EActivation_Activate); bodies.SetObjectLayer(id, TRAFFIC); v.quat = null; v.susp = null; }
    else {
      if (rec.mode === 'traffic') bodies.SetMotionType(id, J.EMotionType_Dynamic, J.EActivation_Activate);
      bodies.SetObjectLayer(id, mode === 'drive' ? VEHICLE : PARKED);
      if (mode === 'drive') bodies.ActivateBody(id);
      else { bodies.SetLinearAndAngularVelocity(id, world.vec(0, 0, 0), world.vec2(0, 0, 0)); bodies.DeactivateBody(id); }
      v.quat = rec.q; v.susp = rec.susp;
    }
    rec.mode = mode; rec.rest = 0;
    snapshot(rec);
  }

  // which parked and traffic cars are close enough to a moving one to need a body
  function nearPass() {
    live.length = 0;
    for (const v of sys.list) if (!v._parked || recs.get(v)?.body.IsActive() && recs.get(v).mode === 'parked') live.push(v);
    for (const v of sys.list) {
      if (!v._parked) continue;
      let gap = Infinity;   // how far outside the nearest live car's reach this one is
      for (const d of live) {
        if (d === v) continue;
        gap = Math.min(gap, Math.hypot(v.pos.x - d.pos.x, v.pos.z - d.pos.z) - PROXY_RADIUS - Math.hypot(d.vel.x, d.vel.z) * PROXY_LOOK);
        if (gap < 0) break;
      }
      const rec = recs.get(v);
      if (!rec) { if (gap < 0) create(v, v.isTraffic ? 'traffic' : 'parked'); continue; }
      if (rec.mode === 'traffic' && !v.isTraffic) setMode(rec, 'parked');
      if (gap > RELEASE_EXTRA && !(rec.mode === 'parked' && rec.body.IsActive())) release(v);
    }
    brk?.syncNear(live);
  }

  // ---- handing a traffic car over -----------------------------------------------------------------
  // do two cars' footprints overlap with `a` moved by (ox, oz)? (separating axes)
  function footprintsMeet(a, b, ox, oz) {
    const dx = b.pos.x - a.pos.x - ox, dz = b.pos.z - a.pos.z - oz;
    for (const h of [a.heading, b.heading]) for (const [ux, uz] of [[Math.sin(h), Math.cos(h)], [Math.cos(h), -Math.sin(h)]]) {
      const half = (v) => Math.abs(Math.sin(v.heading) * ux + Math.cos(v.heading) * uz) * v.spec.L / 2 + Math.abs(Math.cos(v.heading) * ux - Math.sin(v.heading) * uz) * v.spec.W / 2;
      if (Math.abs(dx * ux + dz * uz) > half(a) + half(b)) return false;
    }
    return true;
  }
  function aboutToHit(a, b, h) {
    const dx = b.pos.x - a.pos.x, dz = b.pos.z - a.pos.z, d = Math.hypot(dx, dz);
    if (d > (a.spec.L + b.spec.L) / 2 + 1.5) return false;
    const rx = a.vel.x - b.vel.x, rz = a.vel.z - b.vel.z;
    if ((rx * dx + rz * dz) / (d || 1) < HANDOFF_SPEED) return false;
    for (let k = 1; k <= 3; k++) if (footprintsMeet(a, b, rx * h * k, rz * h * k)) return true;
    return false;
  }
  function handOver(rec) {
    const v = rec.v, speed = v.speed, vx = v.vel.x, vz = v.vel.z;
    setMode(rec, 'drive');
    v.parked = false;   // (traffic.js sees this and lets the car go)
    bodies.SetLinearVelocity(rec.body.GetID(), world.vec(vx, 0, vz));
    v.ph.vx = speed; v.ph.vy = 0; v.ph.r = 0; v.speed = speed; v.vel.set(vx, 0, vz);
    rec.ahead.set(Math.sin(v.heading), 0, Math.cos(v.heading));
    snapshot(rec);
    handoffs++;
  }

  // ---- one fixed tick -----------------------------------------------------------------------------
  function step(h) {
    if (tick++ % NEAR_EVERY === 0) nearPass();
    for (const v of sys.list) {
      let rec = recs.get(v);
      if (!v._parked) { if (!rec) rec = create(v, 'drive'); else if (rec.mode !== 'drive') setMode(rec, 'drive'); }
      else if (rec?.mode === 'drive') setMode(rec, v.isTraffic ? 'traffic' : 'parked');
      else if (!rec && v.shove && !v.isTraffic) rec = create(v, 'parked');
      if (!rec || rec.mode === 'traffic') continue;
      if (changed(rec)) write(rec);
      // a blast or a shove on a parked car: the same push, given to its body
      if (v.shove && v._parked) {
        bodies.ActivateBody(rec.body.GetID());
        bodies.AddLinearAndAngularVelocity(rec.body.GetID(), world.vec(v.shove.vx, 0, v.shove.vz), world.vec2(0, v.shove.w, 0));
        v.shove = null;
      }
    }

    needs.length = 0;
    for (const rec of recs.values()) {
      if (rec.mode === 'traffic' || (rec.mode === 'parked' && !rec.body.IsActive())) continue;
      const v = rec.v;
      needs.push({ x: v.pos.x, z: v.pos.z, vx: v.vel.x, vz: v.vel.z, radius: PATCH_RADIUS, urgent: PATCH_URGENT + Math.abs(v.speed) * 0.05 });
    }
    patches.update(needs);

    const grip = G.weather?.grip ?? 1;
    for (const rec of recs.values()) {
      const v = rec.v, body = rec.body;
      if (rec.trip > 0) rec.trip -= h;
      v.ph.hitCool -= h;
      if (rec.mode === 'traffic') {
        const s = Math.sin(v.heading / 2), c = Math.cos(v.heading / 2);
        bodies.SetPositionRotationAndVelocity(body.GetID(), world.point(v.pos.x - v.vel.x * h, v.pos.y, v.pos.z - v.vel.z * h), world.quat(0, s, 0, c), world.vec(v.vel.x, 0, v.vel.z), world.vec2(0, 0, 0));
      } else if (rec.mode === 'parked') {
        if (!body.IsActive()) continue;
        const still = (rec.grounded > 0 || v.overturned) && Math.hypot(v.vel.x, v.vel.z) < REST_SPEED && Math.abs(v.ph.r) < REST_SPEED && Math.abs(rec.vertical || 0) < REST_SPEED;
        rec.rest = still ? rec.rest + h : 0;
        if (rec.rest > REST_TIME) { bodies.DeactivateBody(body.GetID()); continue; }
        driveBody(rec, world, ground, PARKED_CONTROLS, grip, h);
      } else {
        const c = v.controls, wanted = !!(c.throttle || c.steer || v.driver);
        if (!body.IsActive()) { if (!wanted) continue; bodies.ActivateBody(body.GetID()); }
        const still = !wanted && (rec.grounded > 0 || v.overturned) && Math.hypot(v.vel.x, v.vel.z) < REST_SPEED && Math.abs(v.ph.r) < REST_SPEED && Math.abs(rec.vertical || 0) < REST_SPEED;
        rec.rest = still ? rec.rest + h : 0;
        if (rec.rest > REST_TIME) { bodies.DeactivateBody(body.GetID()); continue; }
        driveBody(rec, world, ground, c, grip, h);
      }
    }

    // (collected first: handing a car over changes what is in the loop)
    for (const rec of [...recs.values()]) {
      if (rec.mode !== 'traffic') continue;
      for (const other of recs.values()) {
        if (other.mode !== 'traffic' && other.body.IsActive() && aboutToHit(other.v, rec.v, h)) { handOver(rec); break; }
      }
    }
    brk?.preStep(recs.values(), h);

    world.step(h);
    steps++;
    brk?.postStep(h);

    for (const rec of recs.values()) {
      if (rec.mode === 'traffic') continue;
      const awake = rec.body.IsActive();
      if (awake || rec.awake) {
        publish(rec);
        // walkers, the camera and bullets meet a parked car as the box it always was
        if (rec.mode === 'parked') { rec.v.updateBox(); if (rec.v.batch) rec.v.batch.dirty = true; }
      }
      rec.awake = awake;
    }
    dispatch();
    peakBodies = Math.max(peakBodies, system.GetNumBodies());
    peakActive = Math.max(peakActive, system.GetNumActiveBodies(J.EBodyType_RigidBody));
  }

  return {
    step, release,
    // set an overturned car back on its wheels where it lies
    right(v) {
      const rec = recs.get(v);
      if (!rec || rec.mode !== 'drive') return false;
      rec.q.setFromAxisAngle(Y, v.heading); v.quat = rec.q; v.overturned = false;
      v.pos.y = ground(v.pos.x, v.pos.z, v.pos.y + STEP_UP) + RIGHT_DROP;
      v.ph.vx = v.ph.vy = v.ph.r = 0;
      rec.last.h = v.heading;
      write(rec);
      return true;
    },
    // is the car's surface at (x, z, y) a deck rather than the street?
    onDeck: (v) => patches.deckHeight(v.pos.x, v.pos.z, v.pos.y + STEP_UP) > sys.groundY(v.pos.x, v.pos.z),
    stats() {
      const cars = { drive: 0, parked: 0, traffic: 0 };
      for (const rec of recs.values()) cars[rec.mode]++;
      return {
        steps, handoffs, reports, cars, bodies: system.GetNumBodies(), activeBodies: system.GetNumActiveBodies(J.EBodyType_RigidBody),
        peakBodies, peakActive, ...patches.stats(), ...(brk ? { breakables: brk.stats() } : {}), memory: world.memory(),
      };
    },
    dispose() {
      for (const v of [...recs.keys()]) release(v);
      brk?.dispose();
      patches.clear();
      J.destroy(listener);
      world.dispose();
    },
  };
}
