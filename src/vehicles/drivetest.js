// Scripted physics test (showcase flag drive=1). Drives cars through throttle / steer / handbrake
// sequences with the real update loop at 60 Hz, far from the showcase scene, and returns numbers:
// 0-100 km/h time, top speed, braking distance, turning circle, handbrake slide, kerb mount, and
// that a car cannot pass through a collision box or a parked car.
// Handling benchmark (showcase flag handling=1): the figures the two physics backends are compared on.
// Same surface, start pose, frame schedule and control sequence every run, on a dry and a soaked road.
const HANDLING_TYPES = ['sedan', 'pickup', 'supercar'];   // a saloon, the heaviest car and the fastest one
const WET_GRIP = 0.85;                                     // what G.weather.grip reads in full rain (src/core/tod.js)
const KMH100 = 100 / 3.6;

export function runHandlingTest(G, veh) {
  const DT = 1 / 60, out = {}, weather = G.weather;
  const run = (secs, fn) => { const n = Math.round(secs / DT); for (let i = 0; i < n; i++) { if (fn && fn(i * DT) === false) return i * DT; veh.update(DT); } return secs; };
  const r1 = (n) => Math.round(n * 10) / 10, r2 = (n) => Math.round(n * 100) / 100;
  const slipDeg = (v) => Math.abs(Math.atan2(v.ph.vy, Math.abs(v.ph.vx) + 0.01)) * 180 / Math.PI;
  let lane = 0;
  // a car on its own stretch of road, settled, then driven by `fn`
  const drive = (type, fn) => {
    const v = veh.spawn(type, { x: 3000 + 200 * lane++, z: 0, heading: 0 });
    run(1); const result = fn(v); veh.remove(v); return result;
  };
  const upTo = (v, speed) => { v.controls.throttle = 1; return run(30, () => v.speed < speed); };
  const measure = (type) => ({
    ...drive(type, (v) => {
      const zeroTo100 = r2(upTo(v, KMH100));
      let dist = 0, x = v.pos.x, z = v.pos.z;
      v.controls.throttle = 0; v.controls.brake = 1;
      const brakeTime = r2(run(15, () => { dist += Math.hypot(v.pos.x - x, v.pos.z - z); x = v.pos.x; z = v.pos.z; return v.speed > 0.02; }));
      const stopX = v.pos.x, stopZ = v.pos.z; run(3);
      return { zeroTo100, brakeDist100: r2(dist), brakeTime, creep: r2(Math.hypot(v.pos.x - stopX, v.pos.z - stopZ)) };
    }),
    topSpeed: drive(type, (v) => { v.controls.throttle = 1; run(45); return r2(v.speed); }),
    reverseSpeed: drive(type, (v) => { v.controls.throttle = -1; run(8); return r2(v.speed); }),
    turnDia: drive(type, (v) => {
      v.controls.steer = 1; let minX = v.pos.x, maxX = v.pos.x;
      run(40, () => { v.controls.throttle = v.speed < 3.5 ? 0.3 : 0.04; minX = Math.min(minX, v.pos.x); maxX = Math.max(maxX, v.pos.x); });
      return r2(maxX - minX);
    }),
    steerSign: drive(type, (v) => { v.controls.throttle = 0.5; run(2); v.controls.steer = 1; const h = v.heading; run(1); return Math.sign(v.heading - h); }),
    corner: drive(type, (v) => {
      upTo(v, 20); v.controls.steer = 1; v.controls.throttle = 0.5;
      const h = v.heading; let slip = 0, lat = 0;
      run(3, () => { slip = Math.max(slip, slipDeg(v)); lat = Math.max(lat, Math.abs(v.ph.ay)); });
      return { headingChange: r2(v.heading - h), maxSlipDeg: r1(slip), maxLatG: r2(lat / 9.81), exit: r1(v.speed) };
    }),
    handbrake: drive(type, (v) => {
      upTo(v, 25); v.controls.throttle = 0; v.controls.steer = 1; v.controls.handbrake = true;
      const h = v.heading; let slip = 0; run(1.2, () => { slip = Math.max(slip, slipDeg(v)); });
      const headingChange = r2(v.heading - h);
      v.controls.handbrake = false; v.controls.steer = 0; v.controls.throttle = 0.6; run(2.5);
      return { maxSlipDeg: r1(slip), headingChange, slipAfterDeg: r1(slipDeg(v)), speedAfter: r1(v.speed) };
    }),
  });
  for (const [name, grip] of [['dry', 1], ['wet', WET_GRIP]]) {
    G.weather = { ...weather, grip };
    out[name] = Object.fromEntries(HANDLING_TYPES.map((type) => [type, measure(type)]));
  }
  G.weather = weather;
  return out;
}

export function runDriveTest(G, veh) {
  const DT = 1 / 60, out = {};
  const run = (secs, fn) => { const n = Math.round(secs / DT); for (let i = 0; i < n; i++) { if (fn && fn(i * DT) === false) return i * DT; veh.update(DT); } return secs; };
  const fresh = (x, z, heading = 0, type = 'sedan') => veh.spawn(type, { x, z, heading });
  const r1 = (v) => Math.round(v * 10) / 10, r2 = (v) => Math.round(v * 100) / 100;

  // 1. straight line: 0-100 km/h, top speed, then a full stop
  {
    const v = fresh(400, 0); let t100 = null, v10 = 0;
    v.controls.throttle = 1;
    run(40, (t) => { if (t100 === null && v.speed >= 27.78) t100 = t; if (Math.abs(t - 10) < DT / 2) v10 = v.speed; });
    out.zeroTo100 = r2(t100); out.speedAt10s = r1(v10); out.topSpeed = r1(v.speed); out.driftX = r2(v.pos.x - 400);
    const z0 = v.pos.z; v.controls.throttle = 0; v.controls.brake = 1;
    const tb = run(12, () => v.speed > 0.02); out.brakeTime = r2(tb); out.brakeDist = r1(v.pos.z - z0); out.stopped = v.speed === 0 || Math.abs(v.speed) < 0.02;
    run(1); out.staysStopped = Math.abs(v.speed) < 0.01;
    // reverse
    v.controls.brake = 0; v.controls.throttle = -1; run(6); out.reverseSpeed = r1(v.speed);
    veh.remove(v);
  }
  // 2. turning circle at walking pace, full lock
  {
    const v = fresh(600, 0); v.controls.steer = 1;
    let minX = 1e9, maxX = -1e9; run(40, () => { v.controls.throttle = v.speed < 3.5 ? 0.3 : 0.04; minX = Math.min(minX, v.pos.x); maxX = Math.max(maxX, v.pos.x); });
    out.turnCircleDia = r1(maxX - minX); out.turnSpeed = r1(v.speed); veh.remove(v);
  }
  // 3. cornering at speed: full lock at 20 m/s must not spin the car
  {
    const v = fresh(800, 0); v.controls.throttle = 1; run(4.2); const sp0 = v.speed;
    v.controls.steer = 1; v.controls.throttle = 0.5; let maxSlip = 0, maxYaw = 0, maxLat = 0;
    const h0 = v.heading;
    run(3, () => { maxSlip = Math.max(maxSlip, Math.abs(Math.atan2(v.ph.vy, Math.abs(v.ph.vx)))); maxYaw = Math.max(maxYaw, Math.abs(v.ph.r)); maxLat = Math.max(maxLat, Math.abs(v.ph.ay)); });
    out.corner = { entry: r1(sp0), exit: r1(v.speed), headingChange: r2(v.heading - h0), maxSlipDeg: r1(maxSlip * 57.3), maxYawRate: r2(maxYaw), maxLatG: r2(maxLat / 9.81) };
    // one tap of steering at speed: the car must settle, not spin
    v.controls.steer = 0; v.controls.throttle = 1; run(3); v.controls.steer = 1; run(0.25); v.controls.steer = 0; let tapSlip = 0;
    run(2.5, () => { tapSlip = Math.max(tapSlip, Math.abs(Math.atan2(v.ph.vy, Math.abs(v.ph.vx)))); });
    out.tap = { maxSlipDeg: r1(tapSlip * 57.3), yawAfter: r2(v.ph.r), speed: r1(v.speed) };
    veh.remove(v);
  }
  // 4. handbrake: breaks the rear loose, progressive, recoverable
  {
    const v = fresh(1000, 0); v.controls.throttle = 1; run(4); v.controls.throttle = 0; v.controls.steer = 1; v.controls.handbrake = true;
    let slip = 0; const h0 = v.heading; run(1.2, () => { slip = Math.max(slip, Math.abs(Math.atan2(v.ph.vy, Math.abs(v.ph.vx) + 0.01))); });
    const turned = v.heading - h0; v.controls.handbrake = false; v.controls.steer = 0; v.controls.throttle = 0.6; run(2.5);
    out.handbrake = { maxSlipDeg: r1(slip * 57.3), headingChange: r2(turned), slipAfterRecoveryDeg: r1(Math.abs(Math.atan2(v.ph.vy, Math.abs(v.ph.vx) + 0.01)) * 57.3), speedAfter: r1(v.speed) };
    veh.remove(v);
  }
  // 5. a wall: head-on at about 20 m/s, then a glancing hit that should slide along it
  {
    const wall = G.collision.addBox({ minX: 1180, maxX: 1220, minZ: 80, maxZ: 84, tag: 'barrier' });
    const v = fresh(1200, 0); let hits = 0, hitSpeed = 0; v.onHit = (e) => { hits++; hitSpeed = Math.max(hitSpeed, e.speed); };
    let ev = 0; const off = G.events.on('vehicle_hit', () => { ev++; });
    v.controls.throttle = 1; let maxZ = 0; run(8, () => { maxZ = Math.max(maxZ, v.pos.z + v.dims.length / 2); });
    out.wall = { noseMaxZ: r2(maxZ), wallFace: 80, passed: maxZ > 80.3, onHitCalls: hits, events: ev, hitSpeed: r1(hitSpeed), speedAfter: r1(v.speed) };
    veh.remove(v);
    const g = fresh(1195, 60, 0.35); g.controls.throttle = 1; let gz = 0; run(5, () => { gz = Math.max(gz, g.pos.z); });
    out.glance = { maxZ: r2(gz), passed: gz > 80, speedAlongWall: r1(g.speed), headingDeg: r1(g.heading * 57.3) };
    veh.remove(g); G.collision.remove(wall); if (typeof off === 'function') off();
  }
  // 6. a parked car: it stops us and gets shoved a little
  {
    const p = veh.spawn('suv', { x: 1400, z: 40, heading: 0, parked: true });
    const v = fresh(1400, 0); v.controls.throttle = 1; run(4);
    out.parked = { shovedBy: r2(p.pos.z - 40), carNoseZ: r2(v.pos.z + v.dims.length / 2), parkedTailZ: r2(p.pos.z - p.dims.length / 2), stillParked: p.parked, speedAfter: r1(v.speed) };
    veh.remove(v); veh.remove(p);
  }
  // 7. two moving cars, head-on
  {
    const a = fresh(1600, 0, 0), b = fresh(1600, 60, Math.PI); a.controls.throttle = 1; b.controls.throttle = 1; run(5);
    out.headOn = { gap: r2(b.pos.z - a.pos.z), minGapAllowed: r2((a.dims.length + b.dims.length) / 2 - 0.6), aSpeed: r1(a.speed), bSpeed: r1(b.speed) };
    veh.remove(a); veh.remove(b);
  }
  // 9. a 15 cm kerb (the showcase has one along z = -26): mount it at speed, keep going
  {
    const v = fresh(52, -12, Math.PI); v.controls.throttle = 0.6; let yMax = 0, bobMax = 0, spMin = 99, crossed = false;
    run(3.2, () => { yMax = Math.max(yMax, v.pos.y); bobMax = Math.max(bobMax, Math.abs(v.bob)); if (v.pos.z < -26.5) { crossed = true; spMin = Math.min(spMin, v.speed); } });
    out.kerb = { crossed, yOnKerb: r2(v.pos.y), yMax: r2(yMax), bobMax: r2(bobMax), slowestAfter: r1(spMin), endZ: r1(v.pos.z) };
    veh.remove(v);
  }
  // 10. a parked (instanced) car can be woken up and driven, then parked again
  {
    const v = veh.spawn('hatch', { x: 2000, z: 0, heading: 0, parked: true }); const wasBatched = !v.built;
    v.parked = false; v.controls.throttle = 1; run(2); const moved = v.pos.z; v.controls.throttle = 0; v.controls.brake = 1; run(4); v.parked = true;
    out.wake = { wasBatched, builtAfterWake: v.built, movedZ: r1(moved), parkedAgain: v.parked, hasCollider: !!v.box, speed: r1(v.speed) };
    veh.remove(v);
  }
  // 8. determinism: the same inputs twice give the same pose
  {
    const once = () => { const v = fresh(1800, 0); v.controls.throttle = 1; run(2); v.controls.steer = 0.6; run(2); v.controls.handbrake = true; run(0.7); const r = [v.pos.x, v.pos.z, v.heading]; veh.remove(v); return r; };
    const a = once(), b = once(); out.deterministic = a[0] === b[0] && a[1] === b[1] && a[2] === b[2];
  }
  return out;
}

// Repeatable collision and world test suite (showcase flag collisions=1).
// Covers the Phase 3 verification matrix: kerb mount, parked-car impact + corner clip, thin barrier
// at high speed, glancing wall hit, head-on, heavy SUV vs lighter hatch, multi-car pileup, rollover + right().
export function runCollisionTest(G, veh) {
  const DT = 1 / 60, out = {};
  const run = (secs, fn) => { const n = Math.round(secs / DT); for (let i = 0; i < n; i++) { if (fn && fn(i * DT) === false) return i * DT; veh.update(DT); } return secs; };
  const r1 = (v) => Math.round(v * 10) / 10, r2 = (v) => Math.round(v * 100) / 100;
  const finite = (v) => Number.isFinite(v.pos.x) && Number.isFinite(v.pos.y) && Number.isFinite(v.pos.z) && Number.isFinite(v.heading) && Number.isFinite(v.speed);
  const fresh = (x, z, heading = 0, type = 'sedan', extra = {}) => veh.spawn(type, { x, z, heading, ...extra });

  // 1. kerb mount (showcase sidewalk is z in (-34, -26) at height curbH = 0.15 m)
  {
    const v = fresh(52, -14, Math.PI); v.controls.throttle = 0.7;
    let yMax = 0, crossed = false, minSpeed = 99;
    run(4, () => { yMax = Math.max(yMax, v.pos.y); if (v.pos.z < -27.5 && v.pos.z > -33) { crossed = true; minSpeed = Math.min(minSpeed, v.speed); } });
    out.kerb = { crossed, yMax: r2(yMax), endY: r2(v.pos.y), endZ: r1(v.pos.z), minSpeed: r1(minSpeed), valid: finite(v) };
    veh.remove(v);
  }
  // 2. parked-car corner clip: taxi clips parked SUV rear corner
  {
    const p = fresh(1400, 30, 0, 'suv', { parked: true });
    const boxZ0 = p.box ? p.box.minZ : 0;
    const v = fresh(1401.3, 0, 0, 'taxi'); v.controls.throttle = 1;
    let hits = 0, evs = 0, peakHeading = 0;
    v.onHit = () => hits++;
    const off = G.events.on('vehicle_hit', (e) => { if (e.vehicle === v || e.other === v) evs++; });
    run(4.5, () => { if (v.pos.z > 24) v.controls.throttle = 0; peakHeading = Math.max(peakHeading, Math.abs(v.heading)); });
    const moved = Math.hypot(p.pos.x - 1400, p.pos.z - 30);
    const boxDelta = p.box ? Math.abs(p.box.minZ - boxZ0) : 0;
    out.parkedClip = {
      moved: r2(moved), suvHeading: r2(p.heading), taxiPeakHeading: r2(peakHeading),
      boxUpdated: boxDelta > 0.1, stillParked: p.parked, hits, events: evs, valid: finite(v) && finite(p),
    };
    if (typeof off === 'function') off();
    veh.remove(v); veh.remove(p);
  }
  // 3. high-speed supercar into thin 0.25 m barrier
  {
    const wall = G.collision.addBox({ minX: 1180, maxX: 1220, minZ: 120, maxZ: 120.25, y0: 0, y1: 4, tag: 'barrier' });
    const v = fresh(1200, 0, 0, 'supercar'); v.controls.throttle = 1;
    let hits = 0, maxImpact = 0, maxNose = -1e9, evs = 0;
    v.onHit = (e) => { hits++; maxImpact = Math.max(maxImpact, e.speed); };
    const off = G.events.on('vehicle_hit', (e) => { if (e.vehicle === v) evs++; });
    run(5.5, () => { maxNose = Math.max(maxNose, v.pos.z + v.dims.length / 2); });
    out.thinBarrier = { maxNose: r2(maxNose), wallFace: 120, tunnelled: maxNose > 120.4, hits, events: evs, maxImpact: r1(maxImpact), valid: finite(v) };
    if (typeof off === 'function') off();
    veh.remove(v); G.collision.remove(wall);
  }
  // 4. glancing wall hit
  {
    const wall = G.collision.addBox({ minX: 1280, maxX: 1320, minZ: 60, maxZ: 64, y0: 0, y1: 4, tag: 'barrier' });
    const v = fresh(1295, 35, 0.45); v.controls.throttle = 1;
    let maxZ = -1e9;
    run(4, () => { maxZ = Math.max(maxZ, v.pos.z); });
    out.glance = { maxZ: r2(maxZ), passed: maxZ > 60, speedAfter: r1(v.speed), headingDeg: r1(v.heading * 57.3), valid: finite(v) };
    veh.remove(v); G.collision.remove(wall);
  }
  // 5. head-on moving vs moving + heavy SUV vs lighter hatch
  {
    const a = fresh(1600, 0, 0, 'sedan'), b = fresh(1600, 45, Math.PI, 'sedan');
    a.controls.throttle = 1; b.controls.throttle = 1;
    let hitsA = 0, hitsB = 0;
    a.onHit = () => hitsA++; b.onHit = () => hitsB++;
    run(4.5);
    out.headOn = { gap: r2(b.pos.z - a.pos.z), hitsA, hitsB, valid: finite(a) && finite(b) };
    veh.remove(a); veh.remove(b);

    const suv = fresh(1700, 0, 0, 'suv'), hatch = fresh(1700, 28, 0, 'hatch');
    suv.controls.throttle = 1;
    run(4.5);
    out.suvVsHatch = { hatchMoved: r2(hatch.pos.z - 28), suvSpeed: r1(suv.speed), hatchSpeed: r1(hatch.speed), valid: finite(suv) && finite(hatch) };
    veh.remove(suv); veh.remove(hatch);
  }
  // 6. 4-car multi-car pileup
  {
    const cars = [
      fresh(1900, 0, 0, 'sedan'), fresh(1900.4, 16, Math.PI, 'hatch'),
      fresh(1884, 8, Math.PI / 2, 'suv'), fresh(1916, 8, -Math.PI / 2, 'pickup'),
    ];
    for (const c of cars) c.controls.throttle = 1;
    let maxSpeed = 0;
    run(4, () => { for (const c of cars) maxSpeed = Math.max(maxSpeed, c.vel.length()); });
    out.pileup = { allValid: cars.every(finite), maxSpeed: r1(maxSpeed) };
    for (const c of cars) veh.remove(c);
  }
  // 7. rollover + landing + right() recovery
  {
    const victim = fresh(2100, 0, 0, 'suv'), ram = fresh(2055, 0, Math.PI / 2, 'pickup');
    ram.controls.throttle = 1;
    let flipped = false, maxTilt = 0;
    run(5.5, () => {
      if (victim.quat) maxTilt = Math.max(maxTilt, 2 * (victim.quat.x * victim.quat.x + victim.quat.z * victim.quat.z));
      if (victim.overturned) flipped = true;
    });
    const righted = veh.physics.right(victim);
    if (righted) run(1.5);
    out.rollover = { flipped, maxTilt: r2(maxTilt), righted, uprightAfter: !victim.overturned, yAfter: r2(victim.pos.y), valid: finite(victim) && finite(ram) };
    veh.remove(victim); veh.remove(ram);
  }
  run(0.3);
  out.afterCleanup = { listCount: veh.list.length, physics: veh.physics.stats() };
  return out;
}
