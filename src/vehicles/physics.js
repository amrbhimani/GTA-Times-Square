// Arcade driving physics on a wet road: a bicycle model with separate front and rear tyre grip,
// load transfer, speed-sensitive steering, a handbrake that breaks rear grip, and collision of
// three circles along the car against the static world (G.collision), parked cars and other cars.
// Fixed sub-steps, no randomness: the same inputs always give the same motion.
//
// Wave 13 (weight and stability, every number from the spec's style, mass and size, so any model drives the same way):
//   - the engine is power limited: full thrust (a0, what the tyres and gearing allow) at low speed, then power / speed,
//     so a car pulls hard off the line and the shove fades with speed instead of staying flat to the top (pw, W/kg),
//     and a soft limiter over the last 8% below vtop
//   - aero drag per style (cdA, per kg), so the top speed comes out of power against drag
//   - at speed, driving force eats less of the rear tyres' cornering grip (a traction/stability aid that fades in from
//     36 to 108 km/h), and a slide the driver is not asking for (no handbrake) is eased back toward the direction of
//     travel once the body slip passes 5 degrees: forgiving, never a snap
//   - the supercar's brakes are strong but not superhuman (about 31 m from 100 km/h; saloons about 35 m)
import * as THREE from 'three';

export const H_STEP = 1 / 120;
const G_ACC = 9.81;
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const tyre = (alpha, peak) => peak * Math.sin(1.4 * Math.atan(14 * alpha));
const _q = { x: 0, z: 0 }, _n = new THREE.Vector3(), _p = new THREE.Vector3();

export function initPhysics(v) {
  const s = v.spec, sc = s.style === 'supercar';
  v.ph = {
    // the supercar: engine behind the cabin, about twice the thrust, wide tyres and big brakes
    gripK: sc ? 1.5 : 1.12, brakeK: sc ? 1.2 : 1,   // (more tyre, 1.34 / 1 before, so the cars turn harder at town speeds)
    m: s.mass, a: s.wb * (sc ? 0.53 : 0.47), b: s.wb * (sc ? 0.47 : 0.53), izz: s.mass * (s.L * s.L + s.W * s.W) / 12 * 1.05, hcg: 0.52 + (s.H - 1.45) * 0.5,
    a0: sc ? 9.4 : s.style === 'suv' ? 4.3 : s.style === 'pickup' ? 4.1 : s.style === 'hatch' ? 4.5 : s.police ? 5.6 : 4.6,
    pw: s.pw ?? (sc ? 330 : s.style === 'suv' ? 100 : s.style === 'pickup' ? 98 : s.style === 'hatch' ? 92 : s.police ? 128 : 100),
    cdA: s.cdA ?? (sc ? 0.00045 : s.style === 'suv' || s.style === 'pickup' ? 0.00068 : 0.0006),
    vtop: s.vtop ?? (sc ? 88 : s.style === 'pickup' ? 44 : s.style === 'suv' ? 45.5 : s.style === 'hatch' ? 47 : s.police ? 55 : 49.5), vrev: 11,
    rad: s.W / 2 + 0.03, offs: [s.L / 2 - s.W / 2 - 0.03, 0, -(s.L / 2 - s.W / 2 - 0.03)],
    vx: 0, vy: 0, r: 0, steer: 0, ax: 0, ay: 0, spin: 0, slipR: 0, slipF: 0, hitCool: 0, lastImpact: 0, wheelspin: 0,
  };
}

const _f = { axB: 0, ayB: 0, rdot: 0, thr: 0, hb: false, sp: 0, dirx: 0, fDrive: 0 };

// Steering, load transfer and tyre forces for one step, from the car's velocity in its own frame (p.vx forward,
// p.vy to the left, p.r yaw rate). Both backends drive with this: stepVehicle below and jolt/drive.js.
// front / rear: the share of each axle's wheels that are on the ground (0..1); the legacy model is always 1.
// Returns a scratch object: accelerations in the car's frame and the yaw acceleration.
export function driveForces(p, c, weatherGrip, h, front = 1, rear = 1) {
  let thr = clamp(+c.throttle || 0, -1, 1), brk = clamp(+c.brake || 0, 0, 1);
  const steerIn = clamp(+c.steer || 0, -1, 1), hb = !!c.handbrake;
  const sp = Math.abs(p.vx), onRoad = (front + rear) / 2;
  // throttle against the direction of travel is braking first
  if (thr * p.vx < 0 && sp > 0.6) { brk = Math.max(brk, Math.abs(thr)); thr = 0; }

  // speed-sensitive steering with a finite rack rate
  // (up to a third more lock at town speeds, fading out by motorway speed; was 0.58 / (1 + v2/150))
  // The player's car (c.analog) is arcade-sharp, as in GTA: it keeps much more lock at speed, turns the rack faster and
  // (below) has extra cornering grip. Traffic and police drive as before.
  const arc = c.analog ? 1 : 0;
  const dmax = hb ? 0.58 / (1 + (sp * sp) / 300) : 0.6 / (1 + (sp * sp) / (arc ? 600 : 150)) * (1 + 0.35 * Math.exp(-((sp / 24) ** 2)));   // (on the handbrake the wheel may turn further at speed: the flick into a slide)
  const target = steerIn * dmax, rate = (Math.abs(target) < Math.abs(p.steer) ? 4.2 : 2.8) * (0.45 + 0.55 / (1 + sp / 25)) * (1 + 0.9 * arc);
  p.steer += clamp(target - p.steer, -rate * h, rate * h);
  const cd = Math.cos(p.steer), sd = Math.sin(p.steer);

  // axle loads with longitudinal transfer
  const L = p.a + p.b, dF = clamp((p.m * p.ax * p.hcg) / L, -0.35 * p.m * G_ACC, 0.35 * p.m * G_ACC);
  const fzf = ((p.m * G_ACC * p.b) / L - dF) * front, fzr = ((p.m * G_ACC * p.a) / L + dF) * rear;
  // a soaked road in the rain gives less grip (G.weather.grip: 1 dry, 0.85 fully wet; src/core/tod.js)
  const wg = weatherGrip;
  const muF = 1.16 * p.gripK * wg, muR = hb ? (arc ? 0.7 : 0.4) * p.gripK * wg : 1.24 * p.gripK * wg;

  // longitudinal forces
  let fDrive = 0;
  if (thr > 0 && p.vx < p.vtop) { const vf = Math.max(0, p.vx); fDrive = thr * p.m * Math.min(p.a0, p.pw / Math.max(1, vf)) * Math.min(1, (p.vtop - vf) / (0.08 * p.vtop)); }
  else if (thr < 0 && p.vx > -p.vrev) fDrive = thr * p.m * 3.6 * (1 - (Math.max(0, -p.vx) / p.vrev) ** 2);
  const grip = muR * fzr * 0.97;
  p.wheelspin = Math.max(0, Math.abs(fDrive) - grip) / (p.m * 4);
  // (controls.analog, set for the player's car: the throttle is a share of what the tyres can take, so half a trigger
  // pulls away at half the grip-limited push instead of spinning up to the same limit as a full one; traffic, which
  // does not set it, drives as before)
  const share = c.analog ? Math.abs(thr) : 1;
  fDrive = clamp(fDrive, -grip * share, grip * share);
  // traction control while sliding (no handbrake): power is cut back as the body slip grows past 7 degrees, so throttle
  // out of a slide straightens the car instead of spinning it
  if (!hb && sp > 2) { const b0 = Math.abs(Math.atan2(p.vy, Math.max(Math.abs(p.vx), 2))); fDrive *= 1 - 0.65 * clamp((b0 - 0.12) / 0.3, 0, 1); }
  const dirx = p.vx > 0.05 ? 1 : p.vx < -0.05 ? -1 : 0;
  // (brakes about 40% stronger, 9.6 -> 13.5 m/s2 asked for and the tyres' limit under
  // braking raised by a quarter; the handbrake now slows the car as well as loosening the rear: locked rear wheels drag
  // at the tyres' full friction and the front brakes take a share)
  let fBrakeF = Math.min(brk * p.m * 13.5 * p.brakeK * 0.64, muF * fzf * 1.22), fBrakeR = Math.min(brk * p.m * 13.5 * p.brakeK * 0.36, muR * fzr * 1.22);
  if (hb) { fBrakeR = Math.max(fBrakeR, (arc ? 0.5 : 0.95) * p.gripK * wg * fzr); fBrakeF = Math.max(fBrakeF, (arc ? 0.1 : 0.3) * muF * fzf); }
  const fRes = p.m * ((0.22 + (thr === 0 ? 1.1 : 0)) * onRoad + p.cdA * p.vx * p.vx);   // (engine braking off the throttle: 0.55 -> 1.1 m/s2, polish round 4, so a car left to roll stops in a few seconds)
  let fx = fDrive - dirx * (fBrakeF + fBrakeR + fRes);

  // slip angles (valid forward and in reverse) and lateral tyre forces
  const vmin = 2.5;
  const vfl = p.vy + p.a * p.r, vlongF = p.vx * cd + vfl * sd, vlatF = -p.vx * sd + vfl * cd;
  const af = Math.atan2(vlatF, Math.max(Math.abs(vlongF), vmin));
  const ar = Math.atan2(p.vy - p.b * p.r, Math.max(sp, vmin));
  // the rear shares its grip between driving/braking and cornering
  const assist = hb ? 0 : clamp((sp - 10) / 20, 0, 1);   // (the stability aid: 0 below 36 km/h, all of it from 108 km/h)
  // (anti-lock brakes: braking takes only 30% as much of the rear tyres' cornering grip as it would locked, so braking into a
  // corner turns the car in a little more, never round; the handbrake still locks them)
  const usedR = hb ? 0.6 : clamp(Math.abs(fDrive - dirx * fBrakeR * 0.3) / Math.max(1, muR * fzr), 0, 0.92) * (1 - 0.55 * assist);   // (on the handbrake: the share it took before its braking was raised)
  // (the front tyres share their grip too: braking at the limit leaves them less to turn with, so hard braking into a
  // corner pushes wide rather than swapping ends)
  const usedF = clamp(fBrakeF / Math.max(1, muF * fzf * 1.22), 0, 1);
  let fyf = -tyre(af, muF * fzf) * Math.sqrt(1 - 0.55 * usedF * usedF), fyr = -tyre(ar, muR * fzr) * Math.sqrt(1 - usedR * usedR * 0.8);
  // arcade cornering grip for the player: up to 2.2 times the sideways force, faded in from walking pace (on top of the
  // tyres, so acceleration and braking distances do not change)
  const corner = 1 + (hb ? 0.4 : 1.2) * arc * clamp((sp - 4) / 14, 0, 1);
  fyf *= corner; fyr *= corner;
  // at walking pace the tyres just hold the car
  const lowK = clamp(sp / 4, 0.25, 1);
  p.slipF = Math.abs(af) * lowK; p.slipR = Math.abs(ar) * lowK;

  const axB = (fx - fyf * sd) / p.m, ayB = (fyf * cd + fyr) / p.m;
  let rdot = (p.a * fyf * cd - p.b * fyr) / p.izz;
  // stability: yaw damping, stronger when the driver is not asking for a slide
  rdot -= p.r * (hb ? (arc ? 1.1 : 0.3) : 1.2) * onRoad;
  // a slide nobody is asking for is eased back toward the way the car is going (body slip beyond 5 degrees)
  if (!hb && sp > 3) { const beta = Math.atan2(p.vy, Math.max(Math.abs(p.vx), 3)), ex = Math.sign(beta) * Math.max(0, Math.abs(beta) - 0.09); rdot += 5 * ex * clamp(sp / 10, 0, 1) * Math.sign(p.vx || 1) * onRoad; }
  _f.axB = axB; _f.ayB = ayB; _f.rdot = rdot; _f.thr = thr; _f.hb = hb; _f.sp = sp; _f.dirx = dirx; _f.fDrive = fDrive;
  return _f;
}

// What follows the integration of the velocities: the rear's self-straightening, the yaw limit, braking that must
// stop the car, the hold at walking pace and the smoothed accelerations the body leans on.
export function settleDrive(p, f, h, onRoad = 1) {
  if (!f.hb) p.vy -= p.vy * Math.min(1, 0.9 * h) * onRoad;
  p.r = clamp(p.r, -2.6, 2.6);
  // braking must stop the car, never reverse it
  if (f.dirx !== 0 && f.fDrive === 0 && p.vx * f.dirx < 0) p.vx = 0;
  if (f.sp < 0.25 && f.thr === 0 && onRoad > 0) { p.vx *= 1 - Math.min(1, 6 * h); p.vy *= 1 - Math.min(1, 10 * h); p.r *= 1 - Math.min(1, 10 * h); if (Math.abs(p.vx) < 0.03) p.vx = 0; }
  p.ax += (f.axB - p.ax) * Math.min(1, 12 * h); p.ay += (f.ayB - p.ay) * Math.min(1, 12 * h);
}

// One fixed step of the legacy model.
export function stepVehicle(v, h, sys) {
  const p = v.ph;
  const f = driveForces(p, v.controls, sys.G.weather?.grip ?? 1, h);
  p.vx += (f.axB + p.vy * p.r) * h;
  p.vy += (f.ayB - p.vx * p.r) * h;
  p.r += f.rdot * h;
  settleDrive(p, f, h);

  // integrate pose
  v.heading += p.r * h;
  const sh = Math.sin(v.heading), ch = Math.cos(v.heading);
  let wx = sh * p.vx + ch * p.vy, wz = ch * p.vx - sh * p.vy;
  v.pos.x += wx * h; v.pos.z += wz * h;
  p.spin += (p.vx * h) / v.spec.wr;

  // ---- collisions: static world and parked cars -------------------------------------------------
  const col = sys.G.collision;
  let impact = 0, hitTag = null, hnx = 0, hnz = 0, hx = 0, hz = 0;
  for (let pass = 0; pass < 2; pass++) for (let k = 0; k < 3; k++) {
    const off = p.offs[k], cx = v.pos.x + sh * off, cz = v.pos.z + ch * off;
    _q.x = cx; _q.z = cz;
    const res = col.resolveCircle(_q, p.rad, { y: v.pos.y, height: 1.3 });
    let nx = res.nx, nz = res.nz, hit = res.hit, tag = res.tag;
    const B = sys.bounds;
    if (B) { // the closed-off ends of the streets
      if (_q.x > B.maxX - p.rad) { _q.x = B.maxX - p.rad; nx = -1; nz = 0; hit = true; tag = 'barrier'; }
      if (_q.x < B.minX + p.rad) { _q.x = B.minX + p.rad; nx = 1; nz = 0; hit = true; tag = 'barrier'; }
      if (_q.z > B.maxZ - p.rad) { _q.z = B.maxZ - p.rad; nx = 0; nz = -1; hit = true; tag = 'barrier'; }
      if (_q.z < B.minZ + p.rad) { _q.z = B.minZ + p.rad; nx = 0; nz = 1; hit = true; tag = 'barrier'; }
    }
    if (!hit) continue;
    const dx = _q.x - cx, dz = _q.z - cz;
    v.pos.x += dx; v.pos.z += dz;
    // velocity of the contact point, and an impulse with the yaw lever arm
    const rx = sh * off, rz = ch * off;
    const vcx = wx + p.r * off * ch, vcz = wz - p.r * off * sh;
    const vn = vcx * nx + vcz * nz;
    if (vn < 0) {
      const rn = rz * nx - rx * nz, e = 0.12;
      const J = (-(1 + e) * vn) / (1 / p.m + (rn * rn) / p.izz);
      wx += (J / p.m) * nx; wz += (J / p.m) * nz; p.r += (J * rn) / p.izz;
      // scrape along the wall: lose a little speed along it, in proportion to how hard we hit
      const tx = -nz, tz = nx, vt = wx * tx + wz * tz, dv = Math.min(Math.abs(vt), (0.12 * J) / p.m) * Math.sign(vt);
      wx -= tx * dv; wz -= tz * dv;
      if (-vn > impact) { impact = -vn; hitTag = tag; hnx = nx; hnz = nz; hx = _q.x - nx * p.rad; hz = _q.z - nz * p.rad; }
    }
  }
  if (impact > 0) {
    p.vx = sh * wx + ch * wz; p.vy = ch * wx - sh * wz;
    if (hitTag === 'vehicle') sys.shoveParked(v, hx, hz, hnx, hnz, impact);
    reportHit(v, sys, impact, hnx, hnz, hx, hz, hitTag === 'vehicle' ? sys.parkedNear(hx, hz, v) : null);
  }
  p.hitCool -= h;
  v.speed = p.vx; v.vel.set(sh * p.vx + ch * p.vy, 0, ch * p.vx - sh * p.vy);
}

// Game tuning in m/s of normal closing speed. Bodywork absorbs parking
// knocks. Above that, energy grows quadratically. A movable target shares
// the impact, with the lighter vehicle taking more of it.
export function crashDamage(v, other, speed, point) {
  const excess = Math.max(0, speed - 5);
  if (!excess) return;
  const m = v.ph.m || 1500, target = other?.ph?.m || m;
  const share = other ? 0.25 + 0.75 * target / (m + target) : 1;
  const loss = excess * excess * .085 * share;
  // Flames start below 15 health. A minor collision cannot ignite a car
  // even if previous crashes have already left it smoking.
  const floor = speed < 16 ? 16 : 0;
  const amount = Math.min(loss, v.health - floor);
  if (amount > 0) v.damage(amount, point);
}

// A qualifying hit: cooldown, damage, the car's callback, the 'vehicle_hit' event and sparks. (nx, nz) points away
// from what was hit; ny is only set by the Jolt backend, for a landing.
export function reportHit(v, sys, impact, nx, nz, x, z, other, ny = 0, y = v.pos.y + 0.5) {
  const p = v.ph;
  if (impact < 1.2 || p.hitCool > 0) return;
  p.hitCool = 0.22; p.lastImpact = impact;
  _p.set(x, y, z);
  crashDamage(v, other, impact, _p);
  _n.set(nx, ny, nz);
  if (v.onHit) { try { v.onHit({ speed: impact, normal: _n.clone(), other }); } catch (e) { console.error('[vehicles] onHit threw: ' + (e && e.stack || e)); } }
  sys.G.events.emit('vehicle_hit', { vehicle: v, speed: impact, other, pos: _p.clone(), normal: _n.clone() });
  if (impact > 3) sys.G.fx?.sparks?.(_p.clone(), _n.clone(), Math.min(24, Math.round(impact * 2)));
}

// Moving car against moving car: circles against circles, pushed apart by mass share.
export function collidePair(a, b, sys) {
  const pa = a.ph, pb = b.ph;
  const dx0 = b.pos.x - a.pos.x, dz0 = b.pos.z - a.pos.z, reach = (a.spec.L + b.spec.L) / 2 + 0.2;
  if (dx0 * dx0 + dz0 * dz0 > reach * reach) return;
  const sa = Math.sin(a.heading), ca = Math.cos(a.heading), sb = Math.sin(b.heading), cb = Math.cos(b.heading);
  const wa = pb.m / (pa.m + pb.m), wb = 1 - wa;
  let impact = 0, nxm = 0, nzm = 0, hx = 0, hz = 0;
  for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) {
    const ax = a.pos.x + sa * pa.offs[i], az = a.pos.z + ca * pa.offs[i], bx = b.pos.x + sb * pb.offs[j], bz = b.pos.z + cb * pb.offs[j];
    const dx = bx - ax, dz = bz - az, rr = pa.rad + pb.rad, d2 = dx * dx + dz * dz;
    if (d2 >= rr * rr) continue;
    const d = Math.sqrt(d2) || 1e-3, nx = dx / d, nz = dz / d, pen = rr - d;
    a.pos.x -= nx * pen * wa; a.pos.z -= nz * pen * wa; b.pos.x += nx * pen * wb; b.pos.z += nz * pen * wb;
    const rel = (b.vel.x - a.vel.x) * nx + (b.vel.z - a.vel.z) * nz;
    if (rel < 0) {
      const J = (-(1.2) * rel) / (1 / pa.m + 1 / pb.m);
      a.vel.x -= (J / pa.m) * nx; a.vel.z -= (J / pa.m) * nz; b.vel.x += (J / pb.m) * nx; b.vel.z += (J / pb.m) * nz;
      pa.r -= (J * (ca * pa.offs[i] * nx - sa * pa.offs[i] * nz)) / pa.izz * 0.6; pb.r += (J * (cb * pb.offs[j] * nx - sb * pb.offs[j] * nz)) / pb.izz * 0.6;
      pa.vx = sa * a.vel.x + ca * a.vel.z; pa.vy = ca * a.vel.x - sa * a.vel.z; pb.vx = sb * b.vel.x + cb * b.vel.z; pb.vy = cb * b.vel.x - sb * b.vel.z;
      if (-rel > impact) { impact = -rel; nxm = nx; nzm = nz; hx = ax + nx * pa.rad; hz = az + nz * pa.rad; }
    }
  }
  if (impact > 0) { reportHit(a, sys, impact, -nxm, -nzm, hx, hz, b); reportHit(b, sys, impact, nxm, nzm, hx, hz, a); }
}
