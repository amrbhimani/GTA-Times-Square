// Police: cruisers that respond, pursue and search, and officers who get out to arrest or shoot.
// A cruiser whose officers are out can be taken (the player gets in like any car): the unit lets go of it, it becomes a
// car like any other, and its officers carry on on foot until the player is far away or the stars are gone.
import * as THREE from 'three';
import { clamp, angleDelta } from '../core/util.js';

export function makePolice(G, world) {
  const units = [];     // { v, state, node, officers: [], stuck, reverse, searchNode, sirenLoop, age }
  const officers = [];  // actor-like { char, unit, alive, health, state, fireAt, arrestT }
  const rng = world.rng.fork('police');
  const o3 = new THREE.Vector3(), d3 = new THREE.Vector3(), tmp = new THREE.Vector3();
  let spawnCooldown = 0, arrestCar = 0;
  const circ = { x: 0, z: 0 };
  // design choices: how far out a unit may join the chase on the island, and how far behind one is replaced by a nearer one
  const SPAWN_MAX = 210, LOST = 350;

  // Out on the surveyed island nobody has placed police spawns: draw some on the roads round the player, facing him.
  function roadSpawns(p) {
    const out = [];
    for (let i = 0; i < 40; i++) {
      const near = world.nav.segmentsNear(p.x + rng.range(-SPAWN_MAX, SPAWN_MAX), p.z + rng.range(-SPAWN_MAX, SPAWN_MAX));
      if (!near.length) continue;
      const { a, ux, uz, len, street } = rng.pick(near), s = rng.range(0, len);
      let x = a.x + ux * s, z = a.z + uz * s;
      if (Math.hypot(x - p.x, z - p.z) > SPAWN_MAX) continue;
      const way = ux * (p.x - x) + uz * (p.z - z) < 0 ? -1 : 1, off = way * Math.min(1.7, street.half - 1.4);
      x -= uz * off; z += ux * off;
      if (G.vehicles.list.some((v) => Math.hypot(v.pos.x - x, v.pos.z - z) < 9)) continue;
      if (G.collision.resolveCircle({ x, z }, 2, { height: 2 }).hit) continue;
      out.push({ x, z, heading: Math.atan2(ux * way, uz * way) });
    }
    return out;
  }
  function pickSpawn() {
    const p = world.player.pos, island = G.level.island; let best = null, bs = -Infinity;
    for (const s of island && !island.core(p.x, p.z) ? [...G.level.spawn.police, ...roadSpawns(p)] : G.level.spawn.police) {
      const d = Math.hypot(s.x - p.x, s.z - p.z);
      if (d < 70) continue;
      const taken = units.some((u) => Math.hypot(u.v.pos.x - s.x, u.v.pos.z - s.z) < 14);
      if (taken) continue;
      const hidden = !G.collision.lineOfSight({ x: s.x, y: G.groundY(s.x, s.z) + 1.4, z: s.z }, { x: p.x, y: p.y + 1.4, z: p.z });
      const score = (hidden ? 60 : 0) - Math.abs(d - 130) + rng() * 20;
      if (score > bs) { bs = score; best = s; }
    }
    return best;
  }
  function spawnUnit() {
    const s = pickSpawn(); if (!s) return null;
    const v = G.vehicles.spawn('cruiser', { x: s.x, z: s.z, heading: s.heading });
    v.lights({ head: true, siren: true }); v.parked = false; v.crewed = true;
    const u = { v, state: 'respond', officers: [], stuck: 0, reverse: 0, searchNode: null, way: {}, age: 0, avoid: 0, sirenLoop: null, dismounted: false };
    units.push(u);
    return u;
  }
  function removeUnit(u) {
    u.sirenLoop?.stop(); for (const o of [...u.officers]) removeOfficer(o);
    G.vehicles.remove(u.v); units.splice(units.indexOf(u), 1);
  }
  // The player has the handle of this unit's empty cruiser (doors.js makes him its driver then): the unit lets go of it.
  // The car stays where it is as an ordinary car, siren off, its other door swung shut. Its officers stay on foot.
  // Taking a police car is a crime: at least one star (DESIGN: the same as taking a car from its driver).
  function stolen(u) {
    const v = u.v, side = world.player.xfer?.side;
    units.splice(units.indexOf(u), 1); u.sirenLoop?.stop(); u.sirenLoop = null;
    v.crewed = false; v.lights({ siren: false });
    for (const s of ['L', 'R']) if (s !== side && v.doorAngle?.(s) > 0) world.doors?.swing(v, s, 0, 3.6);
    world.wanted.atLeast(1, 'police car taken');
  }
  // Officers whose cruiser was taken have no car to get back into: they go when the stars do, or once the player is
  // further off than a unit lets its officers be before they mount up and follow (45 m, updateUnit).
  const carless = (o) => !units.includes(o.unit);
  function removeOfficer(o) {
    world.peds?.walking?.pursuit.clear(o);
    world.unregister(o); G.characters.remove(o.char);
    officers.splice(officers.indexOf(o), 1); const i = o.unit.officers.indexOf(o); if (i >= 0) o.unit.officers.splice(i, 1);
  }
  // Officers getting out: both front doors swing open on their hinges (the same doors the player uses), and the two
  // officers are on their feet in the gap behind each door a moment later. The doors stay open while they are out.
  // (They do not play the climbing-out motion the player has: they appear standing behind the opened door.)
  function dismount(u) {
    u.dismounted = true; u.outT = 0; u.out = false;
    for (const side of ['L', 'R']) world.doors?.swing(u.v, side, 1.12, 3.6);
    G.audio?.play('car_door_open', { pos: u.v.pos });
  }
  function shutDoors(u) { for (const side of ['L', 'R']) if (u.v.doorAngle?.(side) > 0) world.doors?.swing(u.v, side, 0, 3.6); }
  function officersOut(u) {
    u.out = true; u.v.crewed = false;
    for (const side of ['L', 'R']) {
      const P = world.doors && u.v.doorInfo ? world.doors.points(u.v, side === 'L' ? 1 : -1).B : null;
      const d = P ? u.v.toWorld(P[0], 0, P[1]) : u.v.doorPos(side); circ.x = d.x; circ.z = d.z; G.collision.resolveCircle(circ, 0.35);
      const char = G.characters.spawn('cop', { x: circ.x, z: circ.z, heading: u.v.heading, variant: officers.length });
      const o = { kind: 'cop', char, unit: u, alive: true, health: 100, fireAt: G.time.t + 1.2 + rng(), arrestT: 0, speed: 0,
        damage(a) { if (!o.alive) return; o.health -= a; if (o.health <= 0) { o.alive = false; char.play('die'); char.setState('dead'); world.wanted.atLeast(4, 'officer down'); } else { char.play('hit'); world.wanted.atLeast(3, 'shot at police'); } } };
      officers.push(o); u.officers.push(o); world.register(o);
    }
    G.audio?.play('police_shout', { pos: u.v.pos });
  }

  function driveToward(u, goal, dt, vmax, stopDist) {
    const v = u.v, c = v.controls, nav = world.nav;
    let aim = goal;
    const distGoal = Math.hypot(goal.x - v.pos.x, goal.z - v.pos.z);
    const direct = distGoal < 55 && G.collision.lineOfSight({ x: v.pos.x, y: v.pos.y + 0.7, z: v.pos.z }, { x: goal.x, y: G.groundY(goal.x, goal.z) + 0.7, z: goal.z });
    if (!direct) aim = nav.aim(v.pos, goal, 16, u.way);
    const want = Math.atan2(aim.x - v.pos.x, aim.z - v.pos.z);
    let err = angleDelta(v.heading, want);
    let steer = clamp(err * 2.2, -1, 1);
    let target = vmax * (1 - 0.72 * clamp(Math.abs(err) / 0.9, 0, 1));
    if (stopDist && distGoal < stopDist + 14) target = Math.min(target, Math.max(0, (distGoal - stopDist) * 1.2));
    // Feelers: brake and steer around solid things ahead.
    const fx = Math.sin(v.heading), fz = Math.cos(v.heading);
    o3.set(v.pos.x + fx * 1.8, v.pos.y + 0.7, v.pos.z + fz * 1.8);
    const ray = (ang, len) => { d3.set(Math.sin(v.heading + ang), 0, Math.cos(v.heading + ang)); const h = G.collision.raycast(o3, d3, len, { staticOnly: true, noGround: true }); return h ? h.dist : len; };
    const reach = 5 + Math.abs(v.speed) * 0.6;
    const ahead = ray(0, reach), left = ray(0.45, reach), rightD = ray(-0.45, reach);
    if (ahead < reach * 0.9 || left < reach * 0.6 || rightD < reach * 0.6) {
      steer = clamp(steer + (left > rightD ? 0.9 : -0.9), -1, 1);
      target = Math.min(target, 4 + ahead * 1.2);
    }
    // Other cars in the way (parked, other units, and the player unless we mean to ram).
    const ram = world.wanted.level >= 3;
    for (const o of G.vehicles.list) {
      if (o === v || (ram && o === world.player.vehicle)) continue;
      const dx = o.pos.x - v.pos.x, dz = o.pos.z - v.pos.z;
      const fwd = dx * fx + dz * fz; if (fwd < 0.5 || fwd > reach + 6) continue;
      const side = dx * fz - dz * fx; // + = to our left
      if (Math.abs(side) > 2.3) continue;
      steer = clamp(steer + (side > 0 ? -1 : 1) * (1.2 - Math.abs(side) / 2.3), -1, 1);
      target = Math.min(target, Math.max(2, (fwd - 4) * 1.5 + Math.max(0, (o.speed || 0) * (o.parked ? 0 : Math.cos(angleDelta(o.heading, v.heading))))));
    }
    // Stuck: back out.
    if (u.reverse > 0) { u.reverse -= dt; c.throttle = -1; c.brake = 0; c.steer = -steer; c.handbrake = false; return distGoal; }
    if (Math.abs(v.speed) < 0.8 && target > 3) { u.stuck += dt; if (u.stuck > 1.4) { u.stuck = 0; u.reverse = 1.3; } } else u.stuck = 0;
    c.steer = steer; c.handbrake = false;
    if (v.speed < target) { c.throttle = clamp((target - v.speed) * 0.5, 0.25, 1); c.brake = 0; }
    else { c.throttle = 0; c.brake = v.speed > target + 2.5 ? clamp((v.speed - target) * 0.25, 0.2, 1) : 0; }
    return distGoal;
  }

  function updateUnit(u, dt) {
    const v = u.v, w = world.wanted, pl = world.player; u.age += dt;
    u.sirenLoop?.setPos(v.pos);
    if (w.level === 0) {
      // Stand down: lights off, drift away, disappear once out of the way.
      if (u.state !== 'leave') { u.state = 'leave'; v.crewed = true; shutDoors(u); v.lights({ siren: false }); u.sirenLoop?.stop(); u.sirenLoop = null; u.leaveT = 0; for (const o of [...u.officers]) removeOfficer(o); }
      u.leaveT += dt; v.controls.throttle = 0; v.controls.brake = 0.5; v.controls.steer = 0;
      const d = Math.hypot(v.pos.x - pl.pos.x, v.pos.z - pl.pos.z);
      if (u.leaveT > 25 || (d > 70 && !G.collision.lineOfSight({ x: v.pos.x, y: v.pos.y + 1.3, z: v.pos.z }, { x: pl.pos.x, y: pl.pos.y + 1.3, z: pl.pos.z }))) removeUnit(u);
      return;
    }
    const onFoot = pl.mode === 'foot';
    const goal = w.seen ? { x: pl.pos.x + (pl.vehicle ? pl.vehicle.vel.x * 0.5 : 0), z: pl.pos.z + (pl.vehicle ? pl.vehicle.vel.z * 0.5 : 0) } : w.lastKnown;
    const dPlayer = Math.hypot(v.pos.x - pl.pos.x, v.pos.z - pl.pos.z);
    if (w.seen && dPlayer > LOST && !G.collision.lineOfSight({ x: v.pos.x, y: v.pos.y + 1.3, z: v.pos.z }, { x: pl.pos.x, y: pl.pos.y + 1.3, z: pl.pos.z })) { removeUnit(u); return; }
    if (u.dismounted) {
      // Officers are out. If the player drives away, mount up again (unless the cruiser is overturned).
      v.controls.throttle = 0; v.controls.brake = 1; v.controls.handbrake = true; v.controls.steer = 0;
      if (!u.out) { u.outT += dt; if (u.outT > 0.32) officersOut(u); return; }
      if (v.overturned) { if (dPlayer > 65) removeUnit(u); return; }
      if (dPlayer > 45 || (!onFoot && dPlayer > 22)) { for (const o of [...u.officers]) if (o.alive) removeOfficer(o); u.dismounted = false; u.state = 'pursue'; u.v.crewed = true; shutDoors(u); }
      return;
    }
    if (v.overturned) {
      v.controls.throttle = 0; v.controls.brake = 1; v.controls.handbrake = true; v.controls.steer = 0;
      if (Math.hypot(v.vel.x, v.vel.z) < 2) dismount(u);
      return;
    }
    if (w.seen) {
      u.state = 'pursue';
      let tail = goal;
      if (!onFoot && pl.vehicle && w.level <= 2) {
        // At low heat police shadow the car rather than ram it: fall in behind; if they meet it
        // head-on they pass alongside and come around.
        const ph = pl.vehicle.heading, pfx = Math.sin(ph), pfz = Math.cos(ph);
        const rel = (v.pos.x - pl.pos.x) * pfx + (v.pos.z - pl.pos.z) * pfz;
        if (rel > 4 && Math.abs(pl.vehicle.speed) > 3) tail = { x: pl.pos.x - Math.cos(v.heading) * 3.8, z: pl.pos.z + Math.sin(v.heading) * 3.8 };
        else tail = { x: goal.x - pfx * 7, z: goal.z - pfz * 7 };
      }
      const d = driveToward(u, tail, dt, onFoot ? 20 : 24 + w.level * 2.5, onFoot ? 9 : 0);
      if (onFoot && d < 13 && Math.abs(v.speed) < 5) dismount(u);
    } else {
      // Search: go to the last known position, then prowl nearby intersections.
      const dl = Math.hypot(v.pos.x - w.lastKnown.x, v.pos.z - w.lastKnown.z);
      if (u.state !== 'search' && dl < 22) { u.state = 'search'; u.searchNode = null; }
      if (u.state === 'search') {
        if (!u.searchNode || Math.hypot(v.pos.x - u.searchNode.x, v.pos.z - u.searchNode.z) < 12) {
          // on to a junction at least a short block away, without doubling back unless the road ends
          let from = null, n = world.nav.nearestNode(v.pos.x, v.pos.z);
          for (let i = 0; i < 20 && (!from || Math.hypot(n.x - v.pos.x, n.z - v.pos.z) < 60); i++) {
            const onward = n.edges.filter((e) => e.to !== from);
            [from, n] = [n, rng.pick(onward.length ? onward : n.edges).to];
          }
          u.searchNode = n;
        }
        driveToward(u, u.searchNode, dt, 13, 0);
      } else driveToward(u, w.lastKnown, dt, 24, 0);
    }
  }

  function updateOfficer(o, dt) {
    if (!o.alive) return;
    const pl = world.player, c = o.char, w = world.wanted;
    const dx = pl.pos.x - c.pos.x, dz = pl.pos.z - c.pos.z, d = Math.hypot(dx, dz);
    const pursuit = world.peds?.walking?.pursuit;
    const los = d < 60 && G.collision.lineOfSight({ x: c.pos.x, y: c.pos.y + 1.65, z: c.pos.z }, { x: pl.pos.x, y: pl.pos.y + 1.55, z: pl.pos.z });
    const hostile = w.level >= 3 || G.time.t - pl.lastShot < 6;
    const stopAt = hostile ? 10 : 1.6;
    const seen = !pursuit || los || w.seen;
    // Shared sightings are updated after the police tick. Use the reported
    // position until this officer actually regains sight of the player.
    const goal = !pursuit || los ? pl.pos : w.lastKnown;
    const remaining = goal === pl.pos ? d : Math.hypot(goal.x-c.pos.x,goal.z-c.pos.z);
    const moving = pl.alive && (seen ? d > stopAt || !los : remaining > .85);
    let aim = goal;
    if (pursuit && moving) aim = pursuit.aim(o,goal,seen);
    else if (pursuit) pursuit.clear(o);
    const face = Math.atan2(aim.x-c.pos.x, aim.z-c.pos.z);
    c.heading += angleDelta(c.heading, face) * Math.min(1, dt * 8);
    const speed = moving ? (remaining > 6 ? 4.8 : 2.4) : 0;
    o.speed += (speed - o.speed) * Math.min(1, dt * 8);
    if (o.speed > 0.05) {
      circ.x = c.pos.x + Math.sin(c.heading) * o.speed * dt; circ.z = c.pos.z + Math.cos(c.heading) * o.speed * dt;
      G.collision.resolveCircle(circ, 0.35, { y: c.pos.y, height: 1.8 }); c.pos.x = circ.x; c.pos.z = circ.z;
    }
    c.pos.y += (G.groundY(c.pos.x, c.pos.z) - c.pos.y) * Math.min(1, dt * 15);
    const aiming = los && d < 30;
    c.setMotion({ speed: o.speed, strafe: 0, aiming, pitch: Math.atan2(pl.pos.y + 1.2 - (c.pos.y + 1.5), Math.max(1, d)) });
    if (!pl.alive) return;
    if (hostile && aiming && G.time.t > o.fireAt) {
      o.fireAt = G.time.t + 0.7 + rng() * 0.7;
      const m = c.muzzle(new THREE.Vector3()); tmp.set(pl.pos.x, pl.pos.y + 1.2, pl.pos.z);
      const hitChance = pl.mode === 'car' ? 0.12 : clamp(0.5 - d * 0.012, 0.12, 0.45);
      const hit = rng() < hitChance;
      if (!hit) tmp.x += (rng() - 0.5) * 2.4, tmp.y += (rng() - 0.3) * 1.6, tmp.z += (rng() - 0.5) * 2.4;
      const dir = new THREE.Vector3().subVectors(tmp, m).normalize();
      c.play('shoot'); G.fx?.muzzleFlash(m, dir); G.fx?.tracer(m, tmp.clone());
      G.events.emit('shot', { pos: m, dir, by: 'cop' });
      if (hit) pl.damage(14, o);
    }
    // Arrest: an officer right beside a player who is on foot and not fighting.
    if (pl.mode === 'foot' && !hostile && d < 2.3 && (!pursuit || (los && Math.abs(c.pos.y-pl.pos.y)<1.5))) { o.arrestT += dt; if (o.arrestT > 1.2) world.mission.fail('arrested'); } else o.arrestT = Math.max(0, o.arrestT - dt);
  }

  return {
    units, officers,
    eyes() {
      const e = [];
      for (const u of units) if (u.state !== 'leave' && (!world.peds?.walking || !u.out || !u.dismounted)) e.push({ x: u.v.pos.x, y: u.v.pos.y + 1.7, z: u.v.pos.z });   // (a driver's eyes above the car, on any ground height)
      for (const o of officers) if (o.alive) e.push({ x: o.char.pos.x, y: o.char.pos.y + 1.6, z: o.char.pos.z });
      return e;
    },
    update(dt) {
      const w = world.wanted;
      if (w.level > 0 && world.mission.live) {
        spawnCooldown -= dt;
        if (units.filter((u) => u.state !== 'leave').length < w.desiredUnits() && spawnCooldown <= 0) { if (spawnUnit()) spawnCooldown = units.length <= 1 ? 2.5 : 7; else spawnCooldown = 1; }
      } else spawnCooldown = 5;
      for (const u of [...units]) if (u.v.driver === world.player) stolen(u);
      for (const u of [...units]) updateUnit(u, dt);
      for (const o of [...officers]) if (carless(o) && (w.level === 0 || Math.hypot(o.char.pos.x - world.player.pos.x, o.char.pos.z - world.player.pos.z) > 45)) removeOfficer(o);
      for (const o of [...officers]) updateOfficer(o, dt);
      // Boxed in: stopped in a car with police right on top of you.
      const pl = world.player;
      if (w.level > 0 && pl.mode === 'car' && Math.abs(pl.vehicle.speed) < 1.2) {
        const close = units.some((u) => u.state !== 'leave' && !u.v.overturned && Math.hypot(u.v.pos.x - pl.pos.x, u.v.pos.z - pl.pos.z) < 5.5 && Math.abs(u.v.speed) < 2);
        arrestCar = close && w.seen ? arrestCar + dt : Math.max(0, arrestCar - dt * 2);
        if (arrestCar > 3.5) world.mission.fail('arrested');
      } else arrestCar = 0;
    },
    clear() { for (const u of [...units]) removeUnit(u); for (const o of [...officers]) removeOfficer(o); },
  };
}
