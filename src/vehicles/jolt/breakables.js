// Jolt physics for breakable street furniture and poles (G.breakables).
// Intact items near active cars hold a lightweight STATIC Jolt body so slow bumps stop cleanly;
// hits with momentum >= spec.breakImpulse snap the item into a DYNAMIC PROP body before world.step(h),
// transferring mass and off-centre tipping torque cleanly while hiding the intact instance.
import * as THREE from 'three';
import { STATIC, PROP } from './world.js';

const PROXY_RADIUS = 18, PROXY_LOOK = 0.8, RELEASE_EXTRA = 10;
const REST_SPEED = 0.08, REST_TIME = 0.6;
const _hitPos = new THREE.Vector3(), _hitN = new THREE.Vector3();

export function createJoltBreakables(J, world, G) {
  const { bodies } = world;
  const br = G.breakables;
  const recs = new Map();       // item -> { item, body, mode: 'static'|'dynamic', rest, awake }
  const shapes = new Map();     // shapeKey -> Jolt Shape (1 ref)
  let snaps = 0;

  function shapeFor(spec) {
    const k = spec.shape === 'cyl'
      ? `c:${spec.r}:${spec.h}:${spec.comY}`
      : `b:${spec.hx}:${spec.hy}:${spec.hz}:${spec.comY}`;
    let s = shapes.get(k);
    if (!s) {
      const hy = spec.shape === 'cyl' ? spec.h / 2 : spec.hy;
      const base = spec.shape === 'cyl' ? world.cylinder(hy, spec.r) : world.box(spec.hx, hy, spec.hz);
      s = world.withCentreOfMass(base, 0, spec.comY - hy, 0);
      shapes.set(k, s);
    }
    return s;
  }

  function createStatic(item) {
    const s = item.spec, shape = shapeFor(s);
    const settings = new J.BodyCreationSettings(
      shape,
      world.point(item.x, item.y + item.hy, item.z),
      world.yawQuat(item.heading),
      J.EMotionType_Static,
      STATIC,
    );
    settings.mFriction = s.friction;
    settings.mRestitution = s.restitution;
    const body = bodies.CreateBody(settings);
    J.destroy(settings);
    bodies.AddBody(body.GetID(), J.EActivation_DontActivate);
    const rec = { item, body, mode: 'static', rest: 0, awake: false };
    recs.set(item, rec);
    return rec;
  }

  function createDynamic(item, activate = true) {
    const s = item.spec, shape = shapeFor(s), m = s.mass;
    const pose = item.pose;
    const px = pose ? pose.x : item.x, py = pose ? pose.y : item.y + item.hy, pz = pose ? pose.z : item.z;
    const q = pose ? world.quat(pose.qx, pose.qy, pose.qz, pose.qw) : world.yawQuat(item.heading);
    const settings = new J.BodyCreationSettings(shape, world.point(px, py, pz), q, J.EMotionType_Dynamic, PROP);
    settings.mOverrideMassProperties = J.EOverrideMassProperties_MassAndInertiaProvided;
    const mp = settings.mMassPropertiesOverride;
    mp.mMass = m;
    if (s.shape === 'cyl') {
      const iSide = (m * (3 * s.r * s.r + s.h * s.h)) / 12, iYaw = (m * s.r * s.r) / 2;
      mp.mInertia = J.Mat44.prototype.sScaleVec3(world.vec(iSide, iYaw, iSide));
    } else {
      const w = s.hx * 2, h = s.hy * 2, d = s.hz * 2;
      mp.mInertia = J.Mat44.prototype.sScaleVec3(world.vec(
        (m * (h * h + d * d)) / 12,
        (m * (w * w + d * d)) / 12,
        (m * (w * w + h * h)) / 12,
      ));
    }
    settings.mMotionQuality = J.EMotionQuality_LinearCast;
    settings.mFriction = s.friction;
    settings.mRestitution = s.restitution;
    settings.mLinearDamping = 0.25;
    settings.mAngularDamping = 0.35;
    const body = bodies.CreateBody(settings);
    J.destroy(settings);
    bodies.AddBody(body.GetID(), activate ? J.EActivation_Activate : J.EActivation_DontActivate);
    const rec = { item, body, mode: 'dynamic', rest: 0, awake: activate };
    recs.set(item, rec);
    return rec;
  }

  function releaseItem(item) {
    const rec = recs.get(item);
    if (!rec) return;
    if (rec.mode === 'dynamic') {
      const p = rec.body.GetPosition(), q = rec.body.GetRotation();
      item.pose = { x: p.GetX(), y: p.GetY(), z: p.GetZ(), qx: q.GetX(), qy: q.GetY(), qz: q.GetZ(), qw: q.GetW() };
    }
    world.destroyBody(rec.body);
    recs.delete(item);
  }

  function snap(item, hitPos, hitNormal) {
    const old = recs.get(item);
    if (old) { world.destroyBody(old.body); recs.delete(item); }
    br.breakItem(item, hitPos, hitNormal);
    snaps++;
    return createDynamic(item, true);
  }

  function syncNear(liveCars) {
    if (!br || !br.items.length) return;
    const keep = new Set();
    for (const d of liveCars) {
      const r = PROXY_RADIUS + Math.hypot(d.vel.x, d.vel.z) * PROXY_LOOK;
      for (const item of br.near(d.pos.x, d.pos.z, r + RELEASE_EXTRA)) {
        const dist = Math.hypot(item.x - d.pos.x, item.z - d.pos.z);
        if (dist <= r) {
          keep.add(item);
          if (!recs.has(item)) {
            if (item.broken) createDynamic(item, false);
            else createStatic(item);
          }
        } else if (dist <= r + RELEASE_EXTRA) {
          keep.add(item);
        }
      }
    }
    for (const [item, rec] of [...recs]) {
      if (keep.has(item)) continue;
      if (rec.mode === 'dynamic' && rec.body.IsActive()) continue;
      releaseItem(item);
    }
  }

  function carMeetsItem(v, item, ox, oz) {
    const s = item.spec, dx = item.x - v.pos.x - ox, dz = item.z - v.pos.z - oz;
    const sh = Math.sin(v.heading), ch = Math.cos(v.heading);
    const lx = dx * ch - dz * sh, lz = dx * sh + dz * ch;
    const halfX = v.spec.W / 2, halfZ = v.spec.L / 2;
    if (s.shape === 'cyl') {
      const cx = Math.max(-halfX, Math.min(lx, halfX)), cz = Math.max(-halfZ, Math.min(lz, halfZ));
      return (lx - cx) * (lx - cx) + (lz - cz) * (lz - cz) <= (s.r + 0.08) * (s.r + 0.08);
    }
    // Box vs car OBB (conservative local projection including item's heading)
    const ir = Math.abs(Math.sin(item.heading - v.heading)) * s.hz + Math.abs(Math.cos(item.heading - v.heading)) * s.hx;
    const iz = Math.abs(Math.cos(item.heading - v.heading)) * s.hz + Math.abs(Math.sin(item.heading - v.heading)) * s.hx;
    return Math.abs(lx) <= halfX + ir + 0.06 && Math.abs(lz) <= halfZ + iz + 0.06;
  }

  function preStep(carRecs, h) {
    if (!br) return;
    // 1. Check live dynamic cars about to hit intact breakables
    for (const rec of carRecs) {
      if (rec.mode !== 'drive' || !rec.body.IsActive()) continue;
      const v = rec.v, sp = Math.hypot(v.vel.x, v.vel.z);
      if (sp < 0.35) continue;
      const reach = v.spec.L / 2 + sp * h * 4 + 2.2;
      for (const item of br.near(v.pos.x, v.pos.z, reach)) {
        if (item.broken) continue;
        const s = item.spec, topY = item.y + item.hy * 2;
        if (v.pos.y >= topY || v.pos.y + v.spec.H <= item.y) continue;
        const dx = item.x - v.pos.x, dz = item.z - v.pos.z, dist = Math.hypot(dx, dz) || 1;
        const vn = (v.vel.x * dx + v.vel.z * dz) / dist;
        if (vn <= 0.3) continue;
        let meets = false;
        for (let k = 1; k <= 4; k++) {
          if (carMeetsItem(v, item, v.vel.x * h * k, v.vel.z * h * k)) { meets = true; break; }
        }
        if (!meets) continue;
        const impulse = v.ph.m * vn;
        if (impulse < s.breakImpulse) continue;

        _hitPos.set(item.x, Math.min(v.pos.y + 0.6, topY), item.z);
        _hitN.set(-dx / dist, 0.2, -dz / dist).normalize();
        const dyn = snap(item, _hitPos, _hitN);
        // Absorb shear momentum on the hitting car so heavy poles/bollards carry real weight
        const dv = Math.min(vn * 0.45, (s.breakImpulse * s.shearLoss) / v.ph.m);
        if (dv > 0) {
          const lv = rec.body.GetLinearVelocity();
          rec.body.SetLinearVelocity(world.vec(lv.GetX() - (dx / dist) * dv, lv.GetY(), lv.GetZ() - (dz / dist) * dv));
        }
        // Small upward + forward pop on the snapped body so its base clears the kerb cleanly
        const nx = dx / dist, nz = dz / dist;
        bodies.SetLinearVelocity(dyn.body.GetID(), world.vec(nx * vn * 0.25, 0.9, nz * vn * 0.25));
        G.audio?.play?.('crash_light', { pos: _hitPos, gain: Math.min(1, 0.25 + s.mass / 300) });
      }
    }

    // 2. Explosion blasts from weapons.js
    if (br.blasts.length) {
      for (const b of br.blasts) {
        for (const item of br.near(b.x, b.z, b.radius + 1.5)) {
          const dx = item.x - b.x, dz = item.z - b.z, d = Math.hypot(dx, dz);
          if (d > b.radius + 1) continue;
          const k = 1 - d / (b.radius + 1.5);
          const blastImpulse = 18000 * k;
          if (!item.broken && blastImpulse < item.spec.breakImpulse) continue;
          let rec = recs.get(item);
          if (!item.broken) {
            _hitPos.set(item.x, item.y + 0.5, item.z);
            _hitN.set(dx / (d || 1), 0.4, dz / (d || 1)).normalize();
            rec = snap(item, _hitPos, _hitN);
          } else if (!rec) {
            rec = createDynamic(item, true);
          }
          const nx = dx / (d || 1), nz = dz / (d || 1), push = b.force * k;
          bodies.ActivateBody(rec.body.GetID());
          bodies.AddLinearAndAngularVelocity(
            rec.body.GetID(),
            world.vec(nx * push, 3.2 * k, nz * push),
            world.vec2(-nz * push * 0.7, (Math.random() - 0.5) * 2, nx * push * 0.7),
          );
        }
      }
      br.blasts.length = 0;
    }
  }

  function postStep(h) {
    for (const rec of recs.values()) {
      if (rec.mode !== 'dynamic') continue;
      const body = rec.body, item = rec.item;
      const awake = body.IsActive();
      if (awake || rec.awake) {
        const p = body.GetPosition(), q = body.GetRotation();
        if (item.mesh) {
          item.mesh.position.set(p.GetX(), p.GetY(), p.GetZ());
          item.mesh.quaternion.set(q.GetX(), q.GetY(), q.GetZ(), q.GetW());
        }
        item.pose = { x: p.GetX(), y: p.GetY(), z: p.GetZ(), qx: q.GetX(), qy: q.GetY(), qz: q.GetZ(), qw: q.GetW() };
        if (awake) {
          const lv = body.GetLinearVelocity(), av = body.GetAngularVelocity();
          const sp = Math.hypot(lv.GetX(), lv.GetY(), lv.GetZ()), aw = Math.hypot(av.GetX(), av.GetY(), av.GetZ());
          rec.rest = sp < REST_SPEED && aw < REST_SPEED ? rec.rest + h : 0;
          if (rec.rest > REST_TIME) bodies.DeactivateBody(body.GetID());
        }
      }
      rec.awake = awake;
    }
  }

  function dispose() {
    for (const item of [...recs.keys()]) releaseItem(item);
    for (const s of shapes.values()) s.Release();
    shapes.clear();
  }

  return { syncNear, preStep, postStep, dispose, stats: () => ({ bodies: recs.size, snaps }) };
}
