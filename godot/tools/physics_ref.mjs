// Reference numbers from the browser game's driving model, for the same scenarios godot/tools/drive_bot.gd runs on the
// GDScript port (--phys). Imports src/vehicles/physics.js directly (it needs only three.js, no browser) and the real
// collision module. Usage:  node godot/tools/physics_ref.mjs > godot/tools/physics_ref.json
import * as THREE from 'three';
import { SPECS } from '../../src/vehicles/specs.js';
import { initPhysics, stepVehicle, H_STEP } from '../../src/vehicles/physics.js';
import { makeCollision } from '../../src/core/collision.js';

const H = H_STEP, r2 = (x) => Math.round(x * 100) / 100;

function fresh(type, x, z, heading = 0, col = makeCollision()) {
  const spec = SPECS[type];
  const v = { spec, type, pos: new THREE.Vector3(x, 0, z), heading, speed: 0, vel: new THREE.Vector3(), controls: { throttle: 0, brake: 0, steer: 0, handbrake: false }, onHit: null, health: 100,
    damage() {} };
  initPhysics(v);
  v.sys = { G: { weather: { grip: 1 }, events: { emit() {} }, collision: col }, bounds: null, shoveParked() {}, parkedNear() { return null; } };
  return v;
}
const step = (v) => stepVehicle(v, H, v.sys);

function straight(type) {
  const v = fresh(type, 400, 0), out = {};
  v.controls.throttle = 1;
  let t100 = -1, v10 = 0;
  for (let i = 0; i < 4800; i++) { const t = i * H; if (t100 < 0 && v.speed >= 27.78) t100 = t; if (i === 1200) v10 = v.speed; step(v); }
  out.zeroTo100 = r2(t100); out.speedAt10s = r2(v10); out.topSpeed = r2(v.speed);
  const z0 = v.pos.z; v.controls.throttle = 0; v.controls.brake = 1;
  let tb = 12;
  for (let i = 0; i < 1440; i++) { if (v.speed <= 0.02) { tb = i * H; break; } step(v); }
  out.brakeTime = r2(tb); out.brakeDist = r2(v.pos.z - z0);
  v.controls.brake = 0; v.controls.throttle = -1;
  for (let i = 0; i < 720; i++) step(v);
  out.reverseSpeed = r2(v.speed);
  return out;
}
function brake100(type) {
  const v = fresh(type, 400, 0); v.controls.throttle = 1;
  for (let i = 0; i < 6000; i++) { if (v.speed >= 27.78) break; step(v); }
  const z0 = v.pos.z; v.controls.throttle = 0; v.controls.brake = 1;
  let n = 0;
  for (let i = 0; i < 1440; i++) { if (v.speed <= 0.02) break; step(v); n++; }
  return { dist: r2(v.pos.z - z0), time: r2(n * H) };
}
function corner() {
  const v = fresh('sedan', 800, 0); v.controls.throttle = 1;
  for (let i = 0, n = Math.round(4.2 / H); i < n; i++) step(v);
  const sp0 = v.speed; v.controls.steer = 1; v.controls.throttle = 0.5;
  let ms = 0, my = 0, ml = 0; const h0 = v.heading;
  for (let i = 0, n = Math.round(3 / H); i < n; i++) { ms = Math.max(ms, Math.abs(Math.atan2(v.ph.vy, Math.abs(v.ph.vx)))); my = Math.max(my, Math.abs(v.ph.r)); ml = Math.max(ml, Math.abs(v.ph.ay)); step(v); }
  return { entry: r2(sp0), exit: r2(v.speed), headingChange: r2(v.heading - h0), maxSlipDeg: r2(ms * 180 / Math.PI), maxYawRate: r2(my), maxLatG: r2(ml / 9.81) };
}
function handbrake() {
  const v = fresh('sedan', 1000, 0); v.controls.throttle = 1;
  for (let i = 0, n = Math.round(4 / H); i < n; i++) step(v);
  v.controls.throttle = 0; v.controls.steer = 1; v.controls.handbrake = true;
  let slip = 0; const h0 = v.heading;
  for (let i = 0, n = Math.round(1.2 / H); i < n; i++) { slip = Math.max(slip, Math.abs(Math.atan2(v.ph.vy, Math.abs(v.ph.vx) + 0.01))); step(v); }
  const turned = v.heading - h0; v.controls.handbrake = false; v.controls.steer = 0; v.controls.throttle = 0.6;
  for (let i = 0, n = Math.round(2.5 / H); i < n; i++) step(v);
  return { maxSlipDeg: r2(slip * 180 / Math.PI), headingChange: r2(turned), slipAfterRecoveryDeg: r2(Math.abs(Math.atan2(v.ph.vy, Math.abs(v.ph.vx) + 0.01)) * 180 / Math.PI), speedAfter: r2(v.speed) };
}
function wall() {
  const col = makeCollision(); col.addBox({ minX: 1180, maxX: 1220, minZ: 80, maxZ: 84, tag: 'barrier' });
  const v = fresh('sedan', 1200, 0, 0, col); let hits = 0, hs = 0;
  v.onHit = (e) => { hits++; hs = Math.max(hs, e.speed); };
  v.controls.throttle = 1; let mz = 0;
  for (let i = 0, n = Math.round(8 / H); i < n; i++) { mz = Math.max(mz, v.pos.z + v.spec.L / 2); step(v); }
  return { noseMaxZ: r2(mz), onHitCalls: hits, hitSpeed: r2(hs), speedAfter: r2(v.speed) };
}

const res = {};
for (const t of ['sedan', 'hatch', 'suv', 'pickup', 'cruiser', 'supercar']) { res['straight_' + t] = straight(t); res['brake100_' + t] = brake100(t); }
res.corner = corner(); res.handbrake = handbrake(); res.wall = wall();
console.log(JSON.stringify(res, null, 2));
