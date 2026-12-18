// The player: on-foot movement, third-person / first-person / chase cameras, shooting, and
// getting in and out of vehicles.
import * as THREE from 'three';
import { clamp, damp, lerp, angleDelta } from '../core/util.js';
import { makeWeapons } from './weapons.js';
import { makeDoors } from './doors.js';
import { held, hit, keysOf, promptCap } from './bindings.js';
import { makeCamCollide, CAM_R } from './camcol.js';
import { makeChaseCam } from './chasecam.js';
import { VCAM } from './vertical_cam.js';
import { PACE, BRAKE_PLANT, GRAVITY, JUMP, JUMP_STEP, JUMP_COOL, steer, groundMotion, stopRemaining, jumpKind, jumpPreTime, jumpTakeoff, jumpSpeed, jumpLandTime, jumpProgress, jumpTuck } from './locomotion.js';
export { PACE };
const UP = new THREE.Vector3(0, 1, 0);

export function makePlayer(G, world) {
  const sp = G.level.spawn.player;
  const char = G.characters.spawn('player', { x: sp.x, z: sp.z, heading: sp.heading });
  const p = {
    kind: 'player', char, pos: char.pos, yaw: sp.heading, pitch: sp.pitch ?? -0.1, health: 100, alive: true,
    mode: 'foot', vehicle: null, aiming: false, lastShot: -9, shotsFired: 0, camSide: 0.55, camUp: 1.72,
    speed: 0, fp: G.params.fp === '1', camDist: 4, enabled: false, orbit: 0, orbitIdle: 9, moveHeading: sp.heading,
    damage(amount, from) {
      if (!p.alive) return; p.health -= amount; world.hud.damageFlash(); G.audio?.play('impact_body', { pos: p.pos, gain: 0.5 });
      if (p.mode === 'foot') char.play('hit', from);
      if (p.health <= 0) { p.alive = false; p.health = 0; if (p.mode === 'foot') char.play('die'); G.events.emit('player_down', {}); }
    },
  };
  const actor = { kind: 'player', char, ref: p, alive: true, damage: (a, from) => p.damage(a, from) };
  p.actor = actor;
  world.register(actor);

  let fpRig = null;
  function setFirstPerson(on) {
    p.fp = on;
    if (on && !fpRig) { fpRig = G.characters.createFirstPersonRig(); G.camera.add(fpRig.group); if (!G.camera.parent) G.scene.add(G.camera); G.camera.layers.enable(2); fpRig.setWeapon?.(W.cur.id);
      if (W.cur.id === 'launcher') fpRig.setLauncherLoaded?.(W.inv.launcher.mag > 0);
      if (W.cur.id === 'grenade') fpRig.setHeldShown?.(W.inv.grenade.mag > 0); }
    if (fpRig) fpRig.group.visible = on && p.mode === 'foot';
    if (p.mode === 'foot') char.setState(on ? 'hidden' : 'normal');
  }
  p.setFirstPerson = setFirstPerson;
  // Weapons: the player starts on fists (everything holstered); magazines refill from an unlimited reserve.
  const W = makeWeapons(G, world, p, char, actor, () => fpRig);
  p.weapons = W;
  Object.defineProperties(p, { ammo: { get: () => W.inv[W.cur.id].mag }, reserve: { get: () => W.inv[W.cur.id].reserve } });
  W.equip('fists', true);
  if (p.fp) setFirstPerson(true);

  const tmp3 = new THREE.Vector3(), f = new THREE.Vector3(), right = new THREE.Vector3(), pivot = new THREE.Vector3(), want = new THREE.Vector3(), tmp = new THREE.Vector3(), tmp2 = new THREE.Vector3(), look = new THREE.Vector3();
  const circ = { x: 0, z: 0 };
  function viewDir(out, yaw, pitch) { const c = Math.cos(pitch); return out.set(Math.sin(yaw) * c, Math.sin(pitch), Math.cos(yaw) * c); }

  function pushOutOfVehicles() {
    for (const v of G.vehicles.list) {
      const fx = Math.sin(v.heading), fz = Math.cos(v.heading), half = v.dims.length / 2 - 0.7;
      for (const off of [half, 0, -half]) {
        const cx = v.pos.x + fx * off, cz = v.pos.z + fz * off, dx = p.pos.x - cx, dz = p.pos.z - cz, d = Math.hypot(dx, dz), rr = v.dims.width / 2 + 0.34;
        if (d < rr && d > 1e-4) { p.pos.x += (dx / d) * (rr - d); p.pos.z += (dz / d) * (rr - d); }
      }
    }
  }

  function nearestEnterable() {
    let best = null, bd = 3.4;
    for (const v of G.vehicles.list) { if (v.crewed || v.wrecked || v.overturned || Math.abs(v.speed) > 2.5) continue; const d = Math.hypot(v.pos.x - p.pos.x, v.pos.z - p.pos.z); if (d < bd) { bd = d; best = v; } }
    return best;
  }

  // Straight into the driver's seat. The door sequence (doors.js) ends here; staged shots and tests call it directly.
  function enterVehicle(v, viaDoor) {
    p.mode = 'car'; p.vehicle = v; p.lastCar = v; v.parked = false; v.driver = p; p.aiming = false; W.scoped = false; char.group.visible = true; world.hud.scope?.(false);
    if (!viaDoor) char.play('enter_car'); char.setState('driving'); if (fpRig) fpRig.group.visible = false;
    v.lights({ head: true });
    if (!viaDoor) G.audio?.play('car_door_close', { pos: v.pos });
    if (!G.audio?.privateSamples) G.audio?.play('engine_start', {pos:v.pos});
    p.yaw = v.heading; p.orbit = 0;
    if (v.isPolice) world.hud.toast(promptCap(G.input, 'siren') + '  Siren', 3);
    G.events.emit('enter_vehicle', { vehicle: v });
  }
  // Out of the car at once, standing by the driver's door (used when there is no time for the door: a restart, a respawn).
  // viaDoor: the door sequence has him step out by himself, so he is left where he sits and only stops being the driver.
  function exitVehicle(viaDoor) {
    const v = p.vehicle; const d = v.doorPos('L');
    if (p.xfer && !viaDoor) doors.cancel();
    v.controls.throttle = 0; v.controls.steer = 0; v.controls.brake = 1; v.controls.handbrake = true; v.driver = null;
    if (!viaDoor) { p.pos.set(d.x, G.groundY(d.x, d.z), d.z); circ.x = p.pos.x; circ.z = p.pos.z; G.collision.resolveCircle(circ, 0.35); p.pos.x = circ.x; p.pos.z = circ.z; }
    p.mode = 'foot'; p.vehicle = null;
    if (viaDoor) { char.setState('normal'); char.seatT = 1; } else { char.setState(p.fp ? 'hidden' : 'normal'); char.play('exit_car'); if (fpRig) fpRig.group.visible = p.fp; G.audio?.play('car_door_open', { pos: v.pos }); }
    p.yaw = v.heading; p.moveHeading = v.heading; p.speed = 0;
    G.events.emit('exit_vehicle', { vehicle: v });
  }
  p.enterVehicle = (v) => enterVehicle(v, false); p.exitVehicle = () => exitVehicle(false);
  // The door sequence: walking to the door, opening it, getting in (and the reverse). See doors.js.
  const doors = makeDoors(G, world, p, char, {
    seat: (v) => enterVehicle(v, true),
    unseat: (v, instant) => exitVehicle(!instant),
    // An occupied car taken in traffic: the driver is turned out and runs, and taking it is a crime (one star, the same
    // as hurting a bystander).
    jacked: (v, side) => { const d = v.toWorld((side === 'L' ? 1 : -1) * (v.dims.width / 2 + 0.75), 0, 0.5); world.peds?.driverOut?.(d.x, d.z, v.heading + Math.PI, p.pos.x, p.pos.z); world.wanted.atLeast(1, 'car taken'); },
  });
  p.doors = doors; world.doors = doors;
  const seatY = (v) => v.pos.y + (v.seatLocal ? v.seatLocal()[1] - 1.17 : 0);

  p.shoot = () => W.update(0, true, true, true);

  // ---- jumping ---------------------------------------------------------------------------------------
  // A two-foot jump from rest or walking, a single-leg leap at speed.
  // The flight carries horizontal momentum. Stepping off a ledge starts at the apex.
  const J = p.jump = { phase: null, kind: 'stand', t: 0, dur: 0, u: 0, vy: 0, vx: 0, vz: 0, run: 0, fall: false, impact: 0, cool: 0, drop: 0, gy: 0, takeoff: null, landed: null };
  const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };
  // The highest thing he could be standing on at (x, z): the ground, or the top of a low solid under his feet that is no
  // higher than `reach` (so a wall beside him is never a floor). Moving things and buildings are not floors.
  function supportY(x, z, reach) {
    let top = G.groundY(x, z);
    const r = 0.14;
    // (the solids near this point only: the collision grid has them; the city holds many thousands)
    const near = G.collision.near ? G.collision.near(x, z, 1) : [...G.collision.boxes, ...G.collision.circles];
    for (const b of near) {
      if (!('minX' in b) || b.y1 > reach || b.y1 <= top || b.tag === 'vehicle' || b.tag === 'building') continue;
      if (x > b.minX - r && x < b.maxX + r && z > b.minZ - r && z < b.maxZ + r) top = b.y1;
    }
    for (const c of near) {
      if ('minX' in c || c.y1 > reach || c.y1 <= top || c.r < 0.25) continue;
      const dx = x - c.x, dz = z - c.z; if (dx * dx + dz * dz < (c.r + r * 0.5) ** 2) top = c.y1;
    }
    return top;
  }
  p.supportY = supportY;
  char.footSupport = supportY;
  const canJump = (I, wheel) => p.alive && p.enabled && !wheel && !p.xfer && p.mode === 'foot' && !held(I, 'aim') && !W.scoped && J.phase === null && G.time.t >= J.cool;
  // the step of the jump state, after the on-foot movement for this frame; returns true if he is in the air
  function updateJump(dt, I, wheel, mh) {
    if (J.phase === null && hit(I, 'jump') && canJump(I, wheel)) {
      J.phase = 'pre'; J.t = 0; J.u = 0; J.kind = jumpKind(p.speed); J.run = clamp(p.speed / PACE.sprint, 0, 1); J.dur = jumpPreTime(J.kind, p.speed); J.fall = false;
    }
    if (J.phase !== null) J.t += dt;
    if (J.phase === 'pre') {
      J.drop = lerp(0.13, 0.07, J.run) * sstep(0, 1, J.t / J.dur);   // (the first-person eye's dip)
      if (J.t >= J.dur) {   // take-off
        const fly = jumpSpeed(J.kind, p.speed);
        J.phase = 'air'; J.t -= J.dur; J.vy = jumpTakeoff(J.kind); J.vx = Math.sin(mh) * fly; J.vz = Math.cos(mh) * fly;
        J.takeoff = { x: p.pos.x, y: p.pos.y, z: p.pos.z, t: G.time.t }; J.drop = 0;
        G.events.emit('jump', { pos: p.pos });
      }
    }
    if (J.phase === 'air') {
      // a little steering in the air (a fifth of what he has on the ground), no speed gained
      const want = p.alive && p.enabled && J.kind === 'run' ? J.want : null, sp = Math.hypot(J.vx, J.vz);
      if (want != null && sp > 0.5) { const k = Math.min(1, dt * 1.2); const nx = J.vx + (Math.sin(want) * sp - J.vx) * k, nz = J.vz + (Math.cos(want) * sp - J.vz) * k, n = Math.hypot(nx, nz) || 1; J.vx = nx / n * sp; J.vz = nz / n * sp; }
      p.pos.x += J.vx * dt; p.pos.z += J.vz * dt;
      circ.x = p.pos.x; circ.z = p.pos.z;
      const tuck = jumpTuck(J.kind, J.u);   // (his feet are drawn up: he clears what they clear)
      const hit = G.collision.resolveCircle(circ, 0.35, { y: p.pos.y + tuck, height: 1.8 - tuck });
      if (hit.hit) { const vn = J.vx * hit.nx + J.vz * hit.nz; if (vn < 0) { J.vx -= vn * hit.nx; J.vz -= vn * hit.nz; } }   // a wall stops what goes into it
      p.pos.x = circ.x; p.pos.z = circ.z; pushOutOfVehicles();
      const pl = G.level.playable; p.pos.x = clamp(p.pos.x, pl.minX, pl.maxX); p.pos.z = clamp(p.pos.z, pl.minZ, pl.maxZ);
      // Only the part of the takeoff frame after the toes leave is airborne.
      const y0 = p.pos.y, airDt = Math.min(dt, J.t);
      p.pos.y += (J.vy - 0.5 * GRAVITY * airDt) * airDt; J.vy -= GRAVITY * airDt;
      // whatever he was above at the start of this step is what he can land on (so a fast fall cannot pass through a top)
      const sup = supportY(p.pos.x, p.pos.z, y0 + 0.02);
      J.gy = Math.min(0, sup - p.pos.y);
      J.u = jumpProgress(J.t, J.vy, p.pos.y - sup, J.fall);
      if (J.vy <= 0 && p.pos.y <= sup + 1e-6) {
        J.impact = -J.vy; p.pos.y = sup; J.phase = 'land'; J.t = 0; J.u = 1; J.gy = 0;
        J.landed = { x: p.pos.x, y: p.pos.y, z: p.pos.z, t: G.time.t };
        const sp = Math.hypot(J.vx, J.vz); p.speed = sp * 0.94; if (sp > 0.2) p.moveHeading = Math.atan2(J.vx, J.vz);
        J.dur = jumpLandTime(J.kind, p.speed);
        G.events.emit('footstep', { pos: p.pos, wet: true, run: true, land: J.impact });
        G.events.emit('land', { pos: p.pos, impact: J.impact });
      }
    }
    if (J.phase === 'land') {
      const k = J.t / J.dur, amp = clamp(0.05 + J.impact * 0.022, 0.06, 0.2) * lerp(1, 0.55, J.run);   // (the first-person eye's dip)
      J.drop = amp * (k < 0.3 ? sstep(0, 0.3, k) : 1 - sstep(0.3, 1, k));
      if (J.t >= J.dur) { J.phase = null; J.drop = 0; J.cool = G.time.t + JUMP_COOL; }
    }
    char.jump = J.phase === null ? null : { phase: J.phase, kind: J.kind, t: J.t, dur: J.dur, u: J.u, vy: J.vy, run: J.run, gy: J.gy, drop: J.drop, fall: J.fall, from: J.fall && J.phase === 'air' ? J.takeoff : null };   // (from: where he walked off an edge, so a foot still over it is not drawn through it)
    return J.phase === 'air';
  }
  // off an edge more than a step high: the back half of the flight, without the take-off
  function startFall(mh) { J.phase = 'air'; J.t = 0; J.u = 0.5; J.kind = jumpKind(p.speed); J.vy = 0; J.vx = Math.sin(mh) * p.speed; J.vz = Math.cos(mh) * p.speed; J.run = clamp(p.speed / PACE.sprint, 0, 1); J.fall = true; J.drop = 0; J.takeoff = { x: p.pos.x, y: p.pos.y, z: p.pos.z, t: G.time.t }; }
  p.cancelJump = () => { J.phase = null; J.drop = 0; char.jump = null; };

  function updateFoot(dt) {
    const I = G.input, wheel = !!world.wheel?.open, sens = 0.0024 * (W.scoped ? 0.2 : 1);
    if (!wheel) { p.yaw -= I.mouse.dx * sens; p.pitch = clamp(p.pitch - I.mouse.dy * sens, -1.1, 1.15); }   // (while the wheel is up the mouse picks a weapon)
    p.aiming = p.alive && (held(I, 'aim') || p.fp) && !wheel;
    // the sniper rifle's sight: aiming with it looks through the scope
    const scoped = !!W.cur.scope && p.alive && p.enabled && held(I, 'aim') && !wheel && !W.reloading;
    if (scoped !== W.scoped || W.scopeShown !== scoped) { W.scoped = W.scopeShown = scoped; world.hud.scope?.(scoped); if (!p.fp) char.group.visible = !scoped; if (fpRig) fpRig.group.visible = p.fp && !scoped; }
    viewDir(f, p.yaw, 0); right.set(-f.z, 0, f.x);
    const MK = keysOf('move');   // forward, left, back, right
    let mf = (I.down(MK[0]) ? 1 : 0) - (I.down(MK[2]) ? 1 : 0), ms = (I.down(MK[3]) ? 1 : 0) - (I.down(MK[1]) ? 1 : 0);
    // the controller's left stick when no key is down: its direction, and how far it is pushed (padTilt) sets the pace
    let padTilt = 0;
    if (!mf && !ms && I.pad?.lmag) { mf = -I.pad.ly; ms = I.pad.lx; padTilt = I.pad.lmag; }
    if (!p.alive || !p.enabled) { mf = 0; ms = 0; padTilt = 0; }
    const moving = mf !== 0 || ms !== 0;
    // Paces: W alone is a relaxed city walk, a tap of Shift toggles a jog (until he stops), Shift held
    // sprints. Aiming he walks slower than his walk.
    const sh = held(I, 'sprint');
    if (sh) p.shiftT = (p.shiftT || 0) + dt; else { if (p.shiftT > 0 && p.shiftT < 0.25 && moving) p.jog = !p.jog; p.shiftT = 0; }
    if (!moving && p.speed < 0.3) p.jog = false;
    // (the stick: a part tilt walks, slower the less it is pushed; pushed all the way he jogs; A sprints, as Shift)
    const walk = padTilt ? (padTilt >= 0.9 ? PACE.jog : PACE.walk * (0.4 + 0.6 * padTilt / 0.9)) : PACE.walk;
    const top0 = !moving ? 0 : p.aiming && !p.fp ? PACE.aim * (padTilt ? Math.max(0.4, Math.min(1, padTilt / 0.9)) : 1) : sh && p.shiftT >= 0.12 ? PACE.sprint : p.jog || sh ? PACE.jog : walk;
    if (moving) { tmp.set(0, 0, 0).addScaledVector(f, mf).addScaledVector(right, ms).normalize(); J.want = Math.atan2(tmp.x, tmp.z); } else J.want = null;
    // Only plant both feet through the recovery when jumping in place.
    const airborne = J.phase === 'air';
    let top = p.speed;
    if (J.phase === 'pre') { if (J.kind === 'stand' && J.want == null) p.speed = Math.max(0, p.speed - BRAKE_PLANT * dt); }
    else if (!airborne) {
      const stood = J.phase === 'land' && J.kind === 'stand' && p.speed < 0.05 && J.t < JUMP.stand.still;
      top = steer(p, stood ? null : J.want, stood ? 0 : top0, J.phase === 'land', dt);
    }
    let mh = p.moveHeading;
    const flying = updateJump(dt, I, wheel, mh);
    if (airborne || flying) mh = flying ? Math.atan2(J.vx, J.vz) : p.moveHeading;
    if (!airborne && !flying && p.speed > 0.02) {
      const x0 = p.pos.x, z0 = p.pos.z;
      p.pos.x += Math.sin(mh) * p.speed * dt; p.pos.z += Math.cos(mh) * p.speed * dt;
      circ.x = p.pos.x; circ.z = p.pos.z; G.collision.resolveCircle(circ, 0.35, { y: p.pos.y, height: 1.8 }); p.pos.x = circ.x; p.pos.z = circ.z;
      pushOutOfVehicles();
      const pl = G.level.playable; p.pos.x = clamp(p.pos.x, pl.minX, pl.maxX); p.pos.z = clamp(p.pos.z, pl.minZ, pl.maxZ);
      mh = groundMotion(p, p.pos.x - x0, p.pos.z - z0, dt);
    }
    if (!flying) {
      // standing on the ground, a kerb or something low; an edge more than a step down starts a fall
      const sup = supportY(p.pos.x, p.pos.z, p.pos.y + JUMP_STEP);
      if (sup < p.pos.y - JUMP_STEP && J.phase === null) { startFall(mh); updateJump(0, I, wheel, mh); }
      else p.pos.y = sup > p.pos.y ? damp(p.pos.y, sup, 18, dt) : Math.max(sup, damp(p.pos.y, sup, 18, dt));
    }
    // The body controller turns once, toward resolved travel. Keep the input
    // separate so holding the stick against a wall cannot wind up a sprint.
    const spNow = flying ? Math.hypot(J.vx, J.vz) : p.speed;
    const facing = spNow > 0.04 ? mh : p.moveHeading;
    char.heading = p.aiming ? p.yaw : facing;
    const rel = angleDelta(char.heading, mh);
    char.moveIntent = flying ? spNow : moving && spNow < 0.02 ? 0 : top;
    char.faceYaw = char.heading;
    char.stopRemain = J.phase === null ? stopRemaining(p) : null;
    char.setMotion({ speed: spNow * Math.cos(rel), strafe: spNow * Math.sin(rel), aiming: p.aiming, pitch: p.pitch });
    const live = p.alive && p.enabled && !wheel, fire = held(I, 'fire'), fired = hit(I, 'fire');
    if (live && (fire || fired) && !p.aiming) char.heading = p.yaw;
    W.update(dt, fire, fired, live);
    if (p.alive && p.enabled) {
      if (hit(I, 'reload') && !wheel) W.reload();
      if (hit(I, 'view')) setFirstPerson(!p.fp);
      const v = nearestEnterable();
      p.nearCar = v && !p.aiming ? v : null;   // (the phone lights its "get in" button from this)
      // (integration, run 3: no "Enter car" prompt while he aims, so it does not sit on screen through a gunfight)
      world.hud.prompt(promptCap(I, 'enter'), v && !p.aiming ? 'Enter car' : null);
      if (v && hit(I, 'enter') && G.time.t > (p.xferCool || 0) && J.phase === null) doors.enter(v);
    } else { world.hud.prompt('', null); p.nearCar = null; }
  }

  function updateCar(dt) {
    const I = G.input, v = p.vehicle, c = v.controls; p.nearCar = null;
    W.update(dt, false, false, false);   // (no weapons from the driver's seat; grenades already thrown still go off)
    // (the triggers are analog: how far each is pulled is how much throttle or brake)
    // (the keys are all or nothing; the triggers are read as how far they are pulled, not as buttons)
    const key = (id) => keysOf(id).some((k) => I.down(k));
    const w = key('throttle') ? 1 : I.pad?.rt || 0, s = key('brake') ? 1 : I.pad?.lt || 0, SK = keysOf('steer');
    c.throttle = 0; c.brake = 0; c.analog = true;
    if (v.isPolice && p.alive && p.enabled && hit(I, 'siren')) v.lights({ siren: !v.lightState.siren });
    // F while still rolling (under 15 km/h): the brake goes on by itself and he gets out once the car has stopped
    // (W or S cancels it)
    if (p.autoStop && (w || s || !p.alive || !p.enabled)) p.autoStop = false;
    if (p.autoStop) {
      c.brake = 1; c.steer = 0; c.handbrake = false;
      if (Math.abs(v.speed) < 0.35) { p.autoStop = false; v.controls.brake = 1; doors.exit(); }
      v.lights({ brake: true, reverse: false });
      world.hud.prompt(promptCap(I, 'exit'), 'Stopping');
      const seat0 = v.seatPos(); p.pos.set(seat0.x, seatY(v), seat0.z); char.heading = v.heading;
      return;
    }
    if (p.alive && p.enabled) {
      if (w) { if (v.speed < -1.5) c.brake = w; else c.throttle = w; }
      if (s) { if (v.speed > 1.5) c.brake = s; else c.throttle = -s; }
      // Keys steer through a rate limit that slows with speed (wave 13): full lock in about 0.17 s at walking pace,
      // 0.2 s at 40 mph, 0.3 s at 95 mph, so steering stays quick at every speed;
      // letting go (or reversing) recentres faster.
      // (The physics then limits the angle with speed and turns the rack at its own rate.)
      // (the left stick, when no steering key is down: how far it is pushed is how much lock, curved so a small push
      // at speed asks for very little)
      // (the phone's tilt, when it steers that way: -1 full left to 1 full right, with its dead zone and full lock already
      // set on the phone, so it is used as it is, without the stick's curve)
      const keySteer = (I.down(SK[0]) ? 1 : 0) - (I.down(SK[1]) ? 1 : 0), lx = I.pad?.lx || 0, tiltS = I.pad?.wheel;
      const want = keySteer || (tiltS != null ? -tiltS : -Math.sign(lx) * Math.abs(lx) ** 1.5), sp = Math.abs(v.speed), cur = p.steerS || 0;
      const back = want * cur < 0 || Math.abs(want) < Math.abs(cur), kTown = 1 + 0.4 * Math.exp(-((sp / 20) ** 2));
      // (up to 40% quicker hands at town speeds, as before by motorway speed; on the handbrake 1.6 -> 1.35
      // now that the tyres grip more)
      // (Tilting, the hands are already the rate limit: a wrist does not snap to full lock the way a key does. The key
      // limit made the wheels trail them: measured at 65 km/h, half lock came 116 ms after the phone turned. So tilt
      // only gets a fast slew, 14 locks a second, to round off the steps between packets. The physics still limits
      // the angle with speed and turns the rack at its own rate.)
      const keyRate = (back ? 8 / (1 + (sp / 55) ** 2) : 6 / (1 + (sp / 45) ** 2)) * kTown * (held(I, 'handbrake') ? 1.35 : 1);
      const rate = !keySteer && tiltS != null ? Math.max(14, keyRate) : keyRate;
      p.steerS = cur + clamp(want - cur, -rate * dt, rate * dt); c.steer = p.steerS;
      c.handbrake = held(I, 'handbrake');
    } else { c.steer = p.steerS = 0; c.brake = 1; }
    v.lights({ brake: c.brake > 0 || c.handbrake, reverse: c.throttle < 0 || v.speed < -0.5 });   // (the white lamps come on with reverse gear, before the car moves)
    const seat = v.seatPos(); p.pos.set(seat.x, seatY(v), seat.z); char.heading = v.heading; // the seated body sits under the driver's head
    if (Math.abs(I.mouse.dx) > 0.5) { p.orbit -= I.mouse.dx * 0.003; p.orbitIdle = 0; } else p.orbitIdle += dt;
    p.pitch = clamp(p.pitch - I.mouse.dy * 0.002, -0.5, 0.6);
    // (the chase camera eases the orbit back behind the car once the mouse is left alone: chasecam.js)
    p.orbit = clamp(p.orbit, -2.8, 2.8);
    const hSpeed = Math.hypot(v.vel.x, v.vel.z);
    const slow = hSpeed < 15 / 3.6;
    if (v.overturned && hSpeed < 2) {
      world.hud.prompt(promptCap(I, 'right'), 'Right car');
      if (p.enabled && hit(I, 'right')) G.vehicles.physics?.right?.(v);
      if (p.enabled && hit(I, 'exit') && G.time.t > (p.xferCool || 0)) exitVehicle(false);
    } else {
      world.hud.prompt(promptCap(I, 'exit'), slow ? 'Exit car' : null);
      if (p.enabled && hit(I, 'exit') && slow && G.time.t > (p.xferCool || 0)) { if (hSpeed < 0.35) doors.exit(); else p.autoStop = true; }   // (a key still being pressed as he sits down does not turn him straight round)
    }
  }

  // ---- crashes (the vehicles module's crash feedback) ---------------------------------------------------------------
  // A hit above 90 km/h of closing speed hurts him in the seat: nothing below, then 1.5 health a km/h over it (120 km/h
  // takes 45, 157 km/h takes everything). The chase camera shakes with the car (vehicle.shake, or the camera_shake event).
  let hitFrame = -1;
  G.events.on('vehicle_hit', (e) => {
    const v = p.vehicle; if (p.mode !== 'car' || !v || (e.vehicle !== v && e.other !== v) || G.time.frame === hitFrame) return;
    hitFrame = G.time.frame; const kmh = Math.abs(e.speed || 0) * 3.6;
    if (kmh > 90) p.damage((kmh - 90) * 1.5, e.pos ? { pos: e.pos } : null);
  });
  G.events.on('camera_shake', (e) => { if (p.mode === 'car' && (e.vehicle === p.vehicle || !e.vehicle)) p.carShake = Math.min(1, Math.max(p.carShake || 0, e.amount || 0)); });
  let camYaw = sp.heading, fov = 55, camMode = null;
  const CC = makeCamCollide(G), chase = makeChaseCam();
  const camP = new THREE.Vector3(), camQ = new THREE.Quaternion(), head = new THREE.Vector3(); let camHas = false;
  // the camera keeps out of the world (camcol.js): pulled in at once when something comes between, eased back out
  function placeOutside(from, dir, len, minD, key, dt) {
    const t = CC.sweep(from, dir, len, CAM_R), free = t < len ? Math.max(minD, t - 0.03) : len;
    const prev = p[key] ?? free; p[key] = free < prev ? free : Math.min(free, damp(prev, free, 2.4, dt));
    return p[key];
  }
  function settle(cam, from) {   // never inside anything: off thin poles, then back toward the lead until clear
    CC.pushThin(cam.position, CAM_R);
    for (let k = 0; k < 8 && CC.inside(cam.position, CAM_R * 0.9); k++) cam.position.lerp(from, 0.3);
  }
  // the direction from the shoulder back to the lens: opposite the view, swung by yo (yaw) and po (pitch)
  function boomDir(out, yaw, pitch, yo, po) { const c = Math.cos(pitch + po); return out.set(-Math.sin(yaw + yo) * c, -Math.sin(pitch + po), -Math.cos(yaw + yo) * c); }
  // would his head be in the picture with the lens at pivot + dir * d, looking along the view (f)?
  const hv = new THREE.Vector3();
  function headInView(camPos) {
    // the head bone itself where the character offers it (motion-captured idles lower and sway the head a few cm)
    if (char.head) char.head(hv); else hv.set(p.pos.x, p.pos.y + 1.62, p.pos.z);
    hv.sub(camPos); const fwd = hv.dot(f); if (fwd < 0.25) return false;
    const up = hv.y - f.y * fwd, sideOff = hv.dot(right);   // (roughly: offsets across and up the picture)
    const tv = Math.tan(((G.camera.userData.vfov ?? G.camera.fov) * Math.PI / 180) / 2) * 0.85;   // (vfov: what a portrait window really shows, src/core/vertical.js)
    return Math.abs(up) < tv * fwd && Math.abs(sideOff) < tv * G.camera.aspect * fwd;
  }
  // Whatever placed the lens (the swept boom, the pull-in floor, the lift, settle() easing it back toward the shoulder),
  // it never ends up closer than HEAD_GAP to his head bone: it is moved out along the line from the head, else raised
  // over the head, else raised and drawn back, taking the first spot that is clear of the world (and, if one is, that
  // also keeps his head in the picture). Closing in further is never an option.
  const HEAD_GAP = 0.5, hb = new THREE.Vector3(), hc = new THREE.Vector3(), hd = new THREE.Vector3();
  function keepHeadGap(cam) {
    if (char.head) char.head(hb); else hb.set(p.pos.x, p.pos.y + 1.62, p.pos.z);
    hd.subVectors(cam.position, hb); const d = hd.length(); if (d >= HEAD_GAP) return;
    if (d < 1e-4) hd.copy(f).multiplyScalar(-1); else hd.multiplyScalar(1 / d);
    const horiz = Math.hypot(cam.position.x - hb.x, cam.position.z - hb.z);
    let fallback = null;
    const tryAt = (x, y, z) => { hc.set(x, y, z); if (CC.inside(hc, CAM_R * 0.9)) return false; if (!fallback) fallback = hc.clone(); if (!headInView(hc)) return false; cam.position.copy(hc); return true; };
    if (tryAt(hb.x + hd.x * HEAD_GAP, hb.y + hd.y * HEAD_GAP, hb.z + hd.z * HEAD_GAP)) return;                         // out along the same line
    if (tryAt(cam.position.x, hb.y + Math.sqrt(Math.max(0, HEAD_GAP * HEAD_GAP - horiz * horiz)) + 0.02, cam.position.z)) return;   // straight up over it
    for (const k of [0.35, 0.6, 0.9]) {                                                                                  // up, and back along the view
      const x = hb.x - f.x * k + right.x * 0.15, z = hb.z - f.z * k + right.z * 0.15, h2 = (x - hb.x) ** 2 + (z - hb.z) ** 2;
      if (tryAt(x, hb.y + Math.sqrt(Math.max(0.01, HEAD_GAP * HEAD_GAP - h2)) + 0.02, z)) return;
    }
    if (fallback) cam.position.copy(fallback);   // (clear of the world, though his head may be at the edge of the picture)
  }
  function headSeen(dir, d) { tmp3.copy(pivot).addScaledVector(dir, d); return headInView(tmp3); }
  function updateCamera(dt) {
    // (vertical mode: a staged shot or the reward camera frames its own picture, centred, with no rise)
    const vert = !!G.vertical?.on;
    if (vert && (G.shots.active || p.rewardCamera) && G.camera.userData.vshift) { G.camera.userData.vshift = p.vshift = 0; G.camera.updateProjectionMatrix(); }
    if (G.shots.active) { camHas = false; CC.unfadeAll(); return; }
    const cam = G.camera;
    if (p.rewardCamera) {
      if (p.rewardCamera(dt)) {
        camP.copy(cam.position); camQ.copy(cam.quaternion); camHas = true;
        return;
      }
      p.rewardCamera = null;
      // Resume the ordinary shoulder camera from the player's current view.
      cam.getWorldDirection(tmp);
      p.yaw = Math.atan2(tmp.x, tmp.z) - G.input.mouse.dx * 0.0024;
      p.pitch = clamp(Math.asin(clamp(tmp.y, -1, 1)) - G.input.mouse.dy * 0.0024, -1.1, 1.15);
      p.camEase = 0.7;
    }
    let wantFov = 55, wantShift = 0;   // (wantShift: the rise in vertical mode, a share of the picture's height)
    // in a car, and all the way through getting in or out of one, the chase camera holds the framing
    const cv = p.mode === 'car' ? p.vehicle : p.xfer ? p.xfer.v : null;
    const mode = cv ? 'car' : p.fp || W.scoped ? 'fp' : 'foot';
    if (mode !== camMode) { if (camMode && camHas) p.camEase = 0.7; if (mode === 'car' && cv) { camYaw = Math.atan2(cv.pos.x - cam.position.x, cv.pos.z - cam.position.z); p.carPull = undefined; chase.reset(cv, camYaw); p.carOff = null; } if (mode === 'foot') p.camPull = undefined; camMode = mode; }
    if (mode === 'car') {
      // the chase camera (chasecam.js): the boom is fixed to the car and every change is sprung, so nothing trails with speed
      const v = cv, C = chase.update(v, dt, p, !!p.xfer);
      viewDir(f, C.yaw, 0);
      pivot.set(v.pos.x, v.pos.y + C.pivotY, v.pos.z);
      // (vertical mode: the boom a little longer and higher, so as much street is seen across as in landscape)
      if (vert) { want.copy(pivot).addScaledVector(f, -C.dist * VCAM.carDist); want.y = C.camY + VCAM.carUp; wantShift = VCAM.carShift; }
      else { want.copy(pivot).addScaledVector(f, -C.dist); want.y = C.camY; }
      tmp.subVectors(want, pivot); const len = tmp.length(); tmp.multiplyScalar(1 / len);
      CC.gather(v.pos.x, v.pos.z, v);
      const d = placeOutside(pivot, tmp, len, 1.6, 'carPull', dt);
      want.copy(pivot).addScaledVector(tmp, d); want.y = Math.max(want.y, v.pos.y + 0.5);
      // a light smoothing in the car's own frame (a pole flicking past the boom), never a lag behind a moving car
      want.sub(v.pos); if (!p.carOff) p.carOff = want.clone(); else p.carOff.lerp(want, Math.min(1, dt * 14));
      cam.position.copy(v.pos).add(p.carOff);
      settle(cam, pivot);
      look.set(C.lx, C.ly, C.lz);
      cam.position.x += C.sx; cam.position.y += C.sy; cam.position.z += C.sz;
      // crash shake: short and small (at most 7 cm of jolt and a degree of look, no roll), fading with the car's own
      p.carShake = Math.max(0, (p.carShake || 0) - dt * 2.2); const shk = Math.max(p.carShake, Math.min(1, v.shake || 0));
      if (shk > 0.01) { const t = G.time.t, a = shk * shk; cam.position.x += 0.07 * a * Math.sin(t * 61); cam.position.y += 0.05 * a * Math.sin(t * 47 + 1.3); cam.position.z += 0.07 * a * Math.sin(t * 53 + 2.1); look.y += 0.05 * a * Math.sin(t * 41 + 0.7); }
      cam.lookAt(look);
      wantFov = C.fov;
      CC.fade(cam.position, char);
    } else if (mode === 'fp') {
      // first person through a jump: the eye rides the arc, sinks a little with the gather and the landing (half of
      // what the hips do, eased, never rolled or tilted), so the horizon stays level
      p.fpDip = damp(p.fpDip || 0, J.drop * 0.5, 22, dt);
      char.head(pivot); pivot.y = p.pos.y + 1.68 - p.fpDip;
      viewDir(f, p.yaw, p.pitch + W.kick);
      cam.position.copy(pivot); look.copy(pivot).add(f); cam.lookAt(look);
      wantFov = W.scoped ? W.cur.scope : p.aiming && held(G.input, 'aim') ? 46 : 62;
      // (vertical mode: first person keeps its own view across, VCAM.fpHfov for the 62 at the hip, every zoom a ratio of it)
      if (vert) wantFov = VCAM.fpFov(wantFov);
      CC.fade(cam.position, char);   // (someone walking into his face is hidden, not seen from inside)
    } else {
      viewDir(f, p.yaw, p.pitch + W.kick); right.set(-f.z, 0, f.x).normalize();
      // Over the shoulder when aiming: the camera sits well out to his right and a little above his head, so he stands
      // low and left of the crosshair and the lens never enters his shoulder or head, whatever he is holding.
      const aimT = p.aiming ? 1 : 0;
      // (vertical mode, src/game/vertical_cam.js: further back and a little higher, and the picture risen so he stands low)
      p.camDist = damp(p.camDist, vert ? (aimT ? VCAM.aimDist : VCAM.footDist) : aimT ? 2.3 : 4.0, 10, dt);
      // (integration, run 3: aimed, the lens goes higher and a little further right, 1.92 m and 0.9 m, was 1.76 and
      // 0.82: at head height his head hid the gun and his hands, so aiming read as "hands at his face" from behind)
      p.camSide = damp(p.camSide, aimT ? 0.9 : 0.55, 12, dt); p.camUp = damp(p.camUp, vert ? (aimT ? VCAM.aimUp : VCAM.footUp) : aimT ? 1.92 : 1.72, 12, dt);
      if (vert) wantShift = aimT ? VCAM.aimShift : VCAM.footShift;
      // the camera follows a jump's height with a little lag (and the landing's give not at all), so the picture does not bounce
      p.camY = p.camY === undefined || J.phase === null && Math.abs(p.camY - p.pos.y) > 1.5 ? p.pos.y : damp(p.camY, p.pos.y, J.phase === null ? 14 : 7, dt);
      head.set(p.pos.x, p.camY + p.camUp, p.pos.z);
      CC.gather(p.pos.x, p.pos.z, null);
      // a wall beside him brings the shoulder offset in, never through it
      // (and with the lens pulled in close, the shoulder offset shrinks with it, so his head stays in the picture)
      const st = CC.sweep(head, right, p.camSide, CAM_R), side = Math.min(p.camSide, Math.max(0, st - 0.03), Math.max(0.1, 0.6 * (p.camPull ?? 9)));
      pivot.copy(head).addScaledVector(right, side);
      // The boom (the line from his shoulder back to the lens) normally runs straight back along the view. When the
      // world stops it short, nearby booms are tried, swung up to 46 degrees to either side and up or down a little,
      // and the one with the most room that still keeps his head in the picture is eased toward; the view direction
      // itself never changes, so aiming is not disturbed.
      const len = p.camDist, bo = p.boom || (p.boom = { yo: 0, po: 0 });
      boomDir(tmp, p.yaw, p.pitch + W.kick, 0, 0);
      const straight = CC.sweep(pivot, tmp, len, CAM_R);
      let ty = 0, tp = 0;
      if (straight < len * 0.85) {
        let bestS = straight - 0.5;
        for (const yo of [0, -0.4, 0.4, -0.8, 0.8]) for (const po of [0, -0.35, 0.3]) {
          if (!yo && !po) continue;
          boomDir(tmp2, p.yaw, p.pitch + W.kick, yo, po);
          const dd = Math.min(len, CC.sweep(pivot, tmp2, len, CAM_R)); if (!headSeen(tmp2, dd)) continue;
          const sc = dd - 0.9 * Math.abs(yo) - 0.9 * Math.abs(po); if (sc > bestS + 0.05) { bestS = sc; ty = yo; tp = po; }
        }
      }
      bo.yo = damp(bo.yo, ty, 5, dt); bo.po = damp(bo.po, tp, 5, dt);
      boomDir(tmp, p.yaw, p.pitch + W.kick, bo.yo, bo.po);
      const d2 = placeOutside(pivot, tmp, len, 0.3, 'camPull', dt);
      cam.position.copy(pivot).addScaledVector(tmp, d2);
      const gY = G.groundY(cam.position.x, cam.position.z); cam.position.y = Math.max(cam.position.y, gY + 0.3, p.pos.y + 0.25);
      // pulled in close: lift over his shoulder instead of sitting inside his head (unless that lifts it into something,
      // or lifts his head out of the picture)
      if (d2 < 1.1) { const y0 = cam.position.y; cam.position.y += (1.1 - d2) * 0.35; if (CC.inside(cam.position, CAM_R) || !headInView(cam.position)) cam.position.y = y0; }
      settle(cam, pivot);
      keepHeadGap(cam);
      look.copy(cam.position).add(f); cam.lookAt(look);
      wantFov = aimT ? 46 : 56 + 5 * sstep(PACE.walk, PACE.sprint, p.speed);
      CC.fade(cam.position, char);
    }
    if (W.shake > 0.01) { const t = G.time.t; cam.position.x += W.shake * 0.07 * Math.sin(t * 83); cam.position.y += W.shake * 0.09 * Math.sin(t * 67 + 1); cam.position.z += W.shake * 0.07 * Math.sin(t * 59 + 2); }
    // getting in or out of a car hands over between two cameras: the picture is eased across for a moment
    if (p.camEase > 0 && camHas) { p.camEase -= G.time.realDt ?? dt; const k = 1 - Math.exp(-dt * 7); tmp.copy(cam.position); tmp2.set(0, 0, 0); const q = cam.quaternion.clone(); cam.position.copy(camP).lerp(tmp, k); cam.quaternion.copy(camQ).slerp(q, k); }
    camP.copy(cam.position); camQ.copy(cam.quaternion); camHas = true;
    fov = damp(fov, wantFov, W.scoped || fov < 30 ? 16 : 8, dt);
    if (vert) {
      // vertical mode: the rise eases between modes; the projection is rebuilt every frame (src/core/vertical.js), and the
      // crosshair goes where the aim ray (the view direction from the lens, as weapons.js fires it) lands in the picture
      p.vshift = p.vshift === undefined ? wantShift : damp(p.vshift, wantShift, 7, dt);
      cam.fov = fov; cam.userData.vshift = p.vshift; cam.updateProjectionMatrix();
      if (mode !== 'car') {
        cam.updateMatrixWorld(); tmp.copy(cam.position).addScaledVector(f, 60).project(cam);
        world.hud.crosshairAt?.((tmp.x + 1) / 2, (1 - tmp.y) / 2); p.crossMoved = true;
      }
    } else {
      if (p.crossMoved) { world.hud.crosshairAt?.(null); p.crossMoved = false; p.vshift = undefined; }
      if (Math.abs(cam.fov - fov) > 1e-4) { cam.fov = fov; cam.updateProjectionMatrix(); }
    }
    if (fpRig && (vert || fpRig._tall)) fpRig.setTall?.(vert);   // (vertical mode: the forearms reach further down, fprig.js)
    fpRig?.setAim(p.aiming && (!p.fp || held(G.input, 'aim'))); fpRig?.setRaised?.(!!p.xfer); fpRig?.update(dt);   // in first person the weapon is at the hip until the aim button raises it
  }

  p.update = (dt) => {
    char.moveIntent = null; char.faceYaw = null; char.stopRemain = null;   // (set again by the on-foot step; a car or a door sequence leaves them unset)
    if (p.xfer) { // getting in or out of a car: the door sequence has the body, the player keeps the view
      const I = G.input; p.yaw -= I.mouse.dx * 0.0024; p.pitch = clamp(p.pitch - I.mouse.dy * 0.0024, -1.1, 1.15); p.aiming = false;
      W.update(dt, false, false, false); world.hud.prompt('', null);
    }
    doors.update(dt);
    if (p.xfer) { /* (the sequence is still running) */ } else if (p.mode === 'car') updateCar(dt); else updateFoot(dt);
    if (p.alive && p.health < 100) p.health = Math.min(100, p.health + dt * 2.5);
    world.hud.crosshair(p.mode === 'foot' && p.aiming && p.enabled && !W.scoped && !world.wheel?.open);
  };
  p.updateCamera = updateCamera; p.camCollide = CC;
  p.snapCamera = () => { camHas = false; p.camY = p.pos.y; p.camPull = p.carPull = undefined; camYaw = p.mode === 'car' ? p.vehicle.heading : p.yaw; if (p.mode === 'car') { chase.reset(p.vehicle, p.vehicle.heading); p.carOff = null; } for (let i = 0; i < 30; i++) updateCamera(1 / 30); };
  return p;
}
