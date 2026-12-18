// The eight weapons: what each one does, the ammunition the player carries, firing, blows, the thrown
// grenade and its explosion, reloading, and the crimes that come with using them in public.
// Selection (the wheel, number keys, mouse wheel) lives in wheel.js; the poses live in the characters module.
import * as THREE from 'three';
import { GRENADE_RELEASE } from '../characters/throw_motion.js';
import { makeRockets } from './rockets.js';
import { clamp } from '../core/util.js';

// Distances in metres, times in seconds, angles in radians.
//   interval: least time between attacks.  spread / spreadAim: half-angle of the cone, from the hip and aimed.
//   falloff: [full damage out to, least damage from, that least as a fraction].  range: the round goes no further.
//   climb: how far each shot lifts the view for good; kick: the part of the recoil that settles back.
//   sound: [one-shot, playback rate, gain] on the existing synthesised sounds.
export const WEAPONS = [
  { id: 'fists', name: 'Fists', kind: 'melee', damage: 20, reach: 1.2, arc: 0.95, interval: 0.64, hitAt: 0.28, knock: 6 },
  { id: 'knife', name: 'Knife', kind: 'melee', damage: 45, reach: 1.35, arc: 0.95, interval: 0.3, hitAt: 0.13, knock: 1.5 },
  { id: 'pistol', name: 'Pistol', kind: 'gun', auto: false, interval: 0.17, damage: 50, head: 2, pellets: 1, spread: 0.012, spreadAim: 0, range: 160, falloff: null, mag: 12, reload: 1.3, climb: 0.014, kick: 0, sound: ['pistol_shot', 1, 1] },
  { id: 'launcher', name: 'Rocket launcher', kind: 'gun', interval: 1.2, mag: 1, reload: 1.55, speed: 39, range: 165, radius: 8, damage: 240 },
  { id: 'shotgun', name: 'Pump shotgun', kind: 'gun', auto: false, interval: 0.9, damage: 15, head: 1, pellets: 8, spread: 0.075, spreadAim: 0.06, range: 45, falloff: [7, 32, 0.2], mag: 6, reload: 2.0, climb: 0.02, kick: 0.06, sound: ['pistol_shot', 0.58, 1.35] },
  { id: 'rifle', name: 'Assault rifle', kind: 'gun', auto: true, interval: 0.1, damage: 34, head: 1.8, pellets: 1, spread: 0.024, spreadAim: 0.006, range: 220, falloff: [60, 200, 0.6], mag: 30, reload: 1.9, climb: 0.005, kick: 0.01, sound: ['pistol_shot', 0.85, 1.05] },
  { id: 'sniper', name: 'Sniper rifle', kind: 'gun', auto: false, interval: 1.3, damage: 220, head: 2, pellets: 1, spread: 0.06, spreadAim: 0.06, range: 420, falloff: null, mag: 5, reload: 2.4, climb: 0.012, kick: 0.07, scope: 11, sound: ['pistol_shot', 0.46, 1.6] },
  { id: 'grenade', name: 'Grenades', kind: 'thrown', interval: 1.0, mag: 1, fuse: 2.6, radius: 7.5, damage: 240, speed: 15, releaseAt: GRENADE_RELEASE },
];
const UP = new THREE.Vector3(0, 1, 0);
const SURFACE_BY_TAG = { character: 'body', building: 'concrete', barrier: 'concrete', prop: 'metal', pole: 'metal', vehicle: 'metal', ground: 'asphalt', person: 'body', tree: 'concrete' };

export function makeWeapons(G, world, p, char, actor, getRig) {
  const byId = Object.fromEntries(WEAPONS.map((w) => [w.id, w]));
  const inv = {}; for (const w of WEAPONS) inv[w.id] = { mag: w.mag || 0, reserve: w.kind === 'melee' ? 0 : Infinity };
  const f = new THREE.Vector3(), start = new THREE.Vector3(), dir = new THREE.Vector3(), mz = new THREE.Vector3(), t1 = new THREE.Vector3(), t2 = new THREE.Vector3();
  const pending = [], knocks = [], grenades = [], circ = { x: 0, z: 0 };
  const viewDir = (out, yaw, pitch) => { const c = Math.cos(pitch); return out.set(Math.sin(yaw) * c, Math.sin(pitch), Math.cos(yaw) * c); };

  const flight = makeRockets(G, world.rayIgnore(actor), explode);
  const W = {
    list: WEAPONS, inv, cur: WEAPONS[0], reloadUntil: 0, reloading: null, lastAttack: -9, drawUntil: 0, scoped: false, kick: 0, shake: 0, grenades, rockets: flight.active,
    get(id) { return byId[id]; },
    // Put a weapon in the hands (and put the last one away). Cancels a reload in progress.
    equip(id, quiet) {
      const def = byId[id]; if (!def || (def === W.cur && W.ready)) return false;
      for (let i = pending.length - 1; i >= 0; i--) {
        if (['release', 'launch', 'reloadLauncher'].includes(pending[i].kind)) pending.splice(i, 1);
      }
      if (W.cur.id === 'grenade' && char.anim) char.anim.throwT = 9;
      W.cur = def; W.ready = true; W.reloading = null; W.reloadUntil = 0; W.drawUntil = G.time.t + 0.22; W.scoped = false;
      char.setWeapon?.(id); getRig()?.setWeapon?.(id);
      if (id === 'grenade') { char.heldShown = inv.grenade.mag > 0; getRig()?.setHeldShown?.(char.heldShown); }
      if (id === 'launcher') setLauncherLoaded(inv.launcher.mag > 0);
      if (!quiet && !G.audio?.privateSamples) G.audio?.play('pistol_dry', { pos: p.pos, gain: 0.35, rate: def.kind === 'gun' ? 0.8 : 1.5 });
      G.events.emit('weapon', { id });
      return true;
    },
    cycle(n) { const i = WEAPONS.indexOf(W.cur); W.equip(WEAPONS[(i + n + WEAPONS.length * 8) % WEAPONS.length].id); },
    // text for the HUD: [main, small]
    ammoText(d = W.cur) {
      if (d.kind === 'gun') return [String(inv[d.id].mag), '/ ∞'];
      return [d.kind === 'thrown' ? '∞' : '', ''];
    },
    reload() {
      const d = W.cur, a = inv[d.id], t = G.time.t;
      if (d.kind !== 'gun' || a.mag >= d.mag || W.reloading) return false;
      W.reloading = d; W.reloadUntil = t + d.reload; W.scoped = false;
      char.play('reload', d.reload); getRig()?.reload?.(d.reload);
      G.audio?.play('pistol_dry', { pos: p.pos, sample:'reload', sampleGain:.6, gain: 0.5, rate: G.audio?.privateSamples ? .9 : .7 }); if (!G.audio?.privateSamples) G.audio?.play('pistol_dry', { pos: p.pos, gain: 0.6, rate: 0.9, delay: d.reload * 0.7 });
      return true;
    },
  };

  // ---- crimes: what using a weapon in public does to the wanted level -----------------------------
  // The existing rules stay (a bystander killed adds a star; hurting an officer makes it three, killing one four).
  // Added here: gunfire heard by anybody is one star; hurting a bystander with anything is one star; an
  // explosion heard by anybody is two.
  function witness(pos, radius) {   // a bystander or an officer near enough to hear it
    for (const a of world.actors) { if (!a.alive || a.active === false || (a.kind !== 'ped' && a.kind !== 'cop')) continue; const c = a.char.pos; if (Math.hypot(c.x - pos.x, c.z - pos.z) < radius) return true; }
    return false;
  }
  function crime(kind, pos) {
    if (!world.mission.live) return;
    if (kind === 'gunfire') { if (witness(pos, 45)) world.wanted.atLeast(1, 'shots fired'); }
    else if (kind === 'assault') world.wanted.atLeast(1, 'assault');
    else if (kind === 'explosion') { if (witness(pos, 70)) world.wanted.atLeast(2, 'explosion'); }
  }

  function jitter(d, s) { // turn d by up to s radians, evenly over the cone
    const th = s * Math.sqrt(world.rng()), ph = world.rng() * 6.2832, st = Math.sin(th);
    t1.set(-d.z, 0, d.x); if (t1.lengthSq() < 1e-8) t1.set(1, 0, 0); t1.normalize(); t2.crossVectors(d, t1);
    d.multiplyScalar(Math.cos(th)).addScaledVector(t1, Math.cos(ph) * st).addScaledVector(t2, Math.sin(ph) * st).normalize();
  }
  const falloff = (d, dist) => (!d.falloff ? 1 : dist <= d.falloff[0] ? 1 : dist >= d.falloff[1] ? d.falloff[2] : 1 - (1 - d.falloff[2]) * (dist - d.falloff[0]) / (d.falloff[1] - d.falloff[0]));

  function damagePerson(target, amount, weapon) {
    const health = target.health;
    target.damage(amount, p);
    if (target.health < health) G.events.emit('weapon_hit_person', {target, weapon});
  }

  // ---- firearms ---------------------------------------------------------------------------------
  function fireGun(d) {
    const t = G.time.t, a = inv[d.id], rig = getRig(), fpView = p.fp || W.scoped;
    if (a.mag <= 0) { G.audio?.play('pistol_dry', { pos: p.pos }); W.lastAttack = t; W.reload(); return; }
    W.lastAttack = t; p.lastShot = t; a.mag--; p.shotsFired++;
    viewDir(f, p.yaw, p.pitch + W.kick);
    // Aim ray from the camera, starting past the player's own body.
    start.copy(G.camera.position).addScaledVector(f, fpView ? 0.3 : p.camDist + 0.4);
    if (W.scoped || !rig || !p.fp) char.muzzle(mz); else rig.muzzle(mz);
    if (W.scoped) mz.copy(G.camera.position).addScaledVector(f, 0.9).addScaledVector(UP, -0.09);
    else if (p.fp && !rig) mz.copy(G.camera.position).addScaledVector(f, 0.6).addScaledVector(UP, -0.1);
    const spread = W.scoped ? 0 : p.aiming ? d.spreadAim : d.spread;
    let shown = 0, hurtPed = false, firedOnlyAtAttackers = true;
    for (let i = 0; i < d.pellets; i++) {
      dir.copy(f); if (spread > 0) jitter(dir, spread);
      const hit = G.collision.raycast(start, dir, d.range, { ignoreRef: world.rayIgnore(actor) });
      const end = hit ? hit.point : new THREE.Vector3().copy(start).addScaledVector(dir, Math.min(d.range, 160));
      if (i % 3 === 0) G.fx?.tracer(mz, end);
      if (!hit) { firedOnlyAtAttackers = false; continue; }
      const victim = hit.kind === 'target' ? world.actorOf(hit.ref) : null;
      if (!victim?.alive || !world.mission.isDefensiveHit?.(victim)) firedOnlyAtAttackers = false;
      const surface = victim ? 'body' : SURFACE_BY_TAG[hit.tag] || 'concrete';
      if (shown++ < 4) G.events.emit('impact', { pos: hit.point, normal: hit.normal, surface });
      let dmg = d.damage * falloff(d, hit.dist);
      if (victim) {
        if (hit.point.y - victim.char.pos.y > 1.5) dmg *= d.head;
        damagePerson(victim, dmg, d.id); if (victim.kind === 'ped') hurtPed = true;
        if (shown < 5) G.fx?.bloodPuff(hit.point, dir); world.hud.hitMarker();
      } else { if (shown < 5) G.fx?.impact(hit.point, hit.normal, surface); if (hit.ref && hit.ref.damage) hit.ref.damage(dmg * 0.16, hit.point); }
    }
    dir.subVectors(start, mz).addScaledVector(f, 30).normalize();
    char.play('shoot'); rig?.fire();
    G.fx?.muzzleFlash(mz, dir);
    G.events.emit('shot', { pos: mz.clone(), dir: dir.clone(), by: 'player', weapon: d.id, rate: d.sound[1], gain: d.sound[2] });
    if (!G.audio?.privateSamples && d.pellets > 1) G.audio?.play('crash_light', { pos: p.pos, gain: 0.5, rate: 0.7 });
    if (d.id === 'shotgun' || d.id === 'sniper') G.audio?.play('pistol_dry', { pos: p.pos, gain: 0.7, rate: 0.6, delay: d.id === 'shotgun' ? 0.3 : 0.45 });   // the pump, the bolt
    p.pitch = clamp(p.pitch + d.climb, -1.1, 1.15); W.kick += d.kick; p.yaw += (world.rng() - 0.5) * (0.008 + d.kick * 0.25);
    if (!firedOnlyAtAttackers) crime('gunfire', p.pos);
    if (hurtPed) crime('assault', p.pos);
    if (a.mag === 0) W.reload();
  }

  function setLauncherLoaded(loaded) {
    char.launcherLoaded = loaded;
    getRig()?.setLauncherLoaded?.(loaded);
  }
  function prepareLaunch(d) {
    W.lastAttack = G.time.t;
    if (!inv.launcher.mag) {
      if (!W.reload()) G.audio?.play('pistol_dry', {pos: p.pos});
      return;
    }
    if (!p.aiming && !p.fp && char.anim) {
      char.anim.aimHold = Math.max(char.anim.aimHold, .85);
      pending.push({kind: 'launch', d, at: G.time.t + .16});
    } else fireRocket(d);
  }
  function fireRocket(d) {
    const rig = p.fp && getRig();
    if (rig) rig.muzzle(mz); else char.muzzle(mz);
    viewDir(f, p.yaw, p.pitch);
    start.copy(G.camera.position).addScaledVector(f, p.fp ? .16 : p.camDist + .25);
    const sight = G.collision.raycast(start, f, d.range, {ignoreRef: world.rayIgnore(actor)});
    const aim = sight ? t2.copy(sight.point) : t2.copy(start).addScaledVector(f, d.range);
    flight.launch(mz, t1.copy(p.pos).addScaledVector(UP, 1.38), aim, d);
    inv.launcher.mag--;
    setLauncherLoaded(false);
    p.lastShot = G.time.t; p.shotsFired++;
    W.kick += .055; W.shake = Math.max(W.shake, .23);
    char.play('shoot'); if (rig) rig.fire?.();
    G.audio?.play('rocket_launch', {pos: mz, sample: 'rocketLaunch', naturalPitch: true, gain: 1.2});
    G.events.emit('shot', {pos: mz.clone(), dir: f.clone(), by: 'player', weapon: d.id, sound: false});
    crime('gunfire', p.pos);
    pending.push({kind: 'reloadLauncher', d, at: G.time.t + .36});
  }

  // ---- fists and knife ---------------------------------------------------------------------------
  function swing(d) {
    W.lastAttack = G.time.t;
    if (d.id === 'knife') char.play('slash'); else char.play('punch');
    getRig()?.punch?.();
    pending.push({ at: G.time.t + d.hitAt, kind: 'blow', d });
  }
  // The blow lands on the nearest living person within reach, in the arc in front of the view.
  function land(d) {
    const fx = Math.sin(p.yaw), fz = Math.cos(p.yaw); let best = null, bd = d.reach, bx = 0, bz = 1;
    for (const a of world.actors) {
      if (a === actor || !a.alive || a.active === false || !a.char.group.visible) continue;
      const dx = a.char.pos.x - p.pos.x, dz = a.char.pos.z - p.pos.z, dist = Math.hypot(dx, dz);
      if (dist > bd || Math.abs(a.char.pos.y - p.pos.y) > 1) continue;
      if (dist > 0.25 && (dx * fx + dz * fz) / dist < Math.cos(d.arc)) continue;
      bd = dist; best = a; bx = dist > 0.01 ? dx / dist : fx; bz = dist > 0.01 ? dz / dist : fz;
    }
    if (!best) return;
    const c = best.char.pos; t1.set(c.x - bx * 0.3, c.y + 1.35, c.z - bz * 0.3);
    damagePerson(best, d.damage, d.id);
    knocks.push({ a: best, vx: bx * d.knock, vz: bz * d.knock });
    G.audio?.play('impact_body', { pos: t1, sample:d.id === 'fists' ? 'punch' : 'body', gain: 0.9, rate: d.id === 'knife' ? 1.35 : 0.95 });
    if (d.id === 'knife') G.fx?.bloodPuff(t1, t2.set(bx, 0, bz));
    world.hud.hitMarker();
    if (best.kind === 'ped') crime('assault', p.pos);
  }

  // ---- grenades ----------------------------------------------------------------------------------
  let grenadeGeo = null;
  function grenadeMesh() {
    const g = new THREE.Group(); g.name = 'grenade_thrown';
    const m = G.characters.weaponModel?.('grenade');
    if (m) { m.position.set(-0.004, 0.062, 0.04); g.add(m); }
    else { grenadeGeo = grenadeGeo || new THREE.SphereGeometry(0.035, 10, 8); g.add(new THREE.Mesh(grenadeGeo, G.mats.get('metal_painted_green'))); }
    g.scale.setScalar(1.45);
    G.scene.add(g); return g;
  }
  function throwGrenade(d) {
    const a = inv.grenade; if (a.mag <= 0) return;
    W.lastAttack = G.time.t; G.audio?.play('grenade_handle', {pos:p.pos, gain:1}); char.play('throw'); getRig()?.throwing?.();
    pending.push({ at: G.time.t + d.releaseAt, kind: 'release', d });
  }
  function release(d) {
    const a = inv.grenade; if (a.mag <= 0) return;
    const rig = p.fp && getRig();
    if (rig) rig.throwOrigin(mz);
    else if (char.held) char.held.getWorldPosition(mz);
    else char.muzzle(mz);
    a.mag = 0; char.heldShown = false; getRig()?.setHeldShown?.(false);
    pending.push({ at: G.time.t + 0.60, kind: 'rearm', d });
    viewDir(f, p.yaw, p.pitch + 0.19);
    const g = {mesh: grenadeMesh(), pos: mz.clone(), vel: f.clone().multiplyScalar(d.speed), t: 0, d,
      spin: new THREE.Vector3(7 + world.rng() * 6, world.rng() * 4, 3)};
    G.audio?.play('grenade_release', {pos: g.pos, sample: 'grenadeRelease', naturalPitch: true, gain: 1.14});
    g.vel.x += Math.sin(p.moveHeading) * p.speed; g.vel.z += Math.cos(p.moveHeading) * p.speed;
    g.mesh.position.copy(g.pos); grenades.push(g);
    p.lastShot = G.time.t;
  }
  const R = 0.04;
  function stepGrenade(g, dt) {
    g.t += dt;
    const n = Math.max(1, Math.ceil(dt / (1 / 120))), h = dt / n;
    for (let i = 0; i < n; i++) {
      g.vel.y -= 9.81 * h;
      const len = g.vel.length() * h;
      if (len > 1e-6) {
        dir.copy(g.vel).normalize();
        const hit = G.collision.raycast(g.pos, dir, len + R, { noGround: true, ignoreRef: world.rayIgnore(actor) });
        if (hit) { // bounce off walls, cars and people
          const vn = g.vel.dot(hit.normal);
          if (vn < 0) { g.vel.addScaledVector(hit.normal, -(1 + (hit.kind === 'target' ? 0.1 : 0.4)) * vn).multiplyScalar(0.72); if (-vn > 2) G.audio?.play('impact_metal', { pos: g.pos, gain: 0.25, rate: 1.7 }); }
          g.pos.addScaledVector(dir, Math.max(0, hit.dist - R));
        } else g.pos.addScaledVector(dir, len);
      }
      const gy = G.groundY(g.pos.x, g.pos.z) + R;
      if (g.pos.y < gy) {
        g.pos.y = gy;
        if (g.vel.y < 0) { if (g.vel.y < -1.5) G.audio?.play('impact_metal', { pos: g.pos, gain: 0.3, rate: 1.5 }); g.vel.y = g.vel.y < -1.1 ? -g.vel.y * 0.36 : 0; g.vel.x *= 0.72; g.vel.z *= 0.72; g.spin.multiplyScalar(0.6); }
        const k = Math.exp(-h * 1.6); g.vel.x *= k; g.vel.z *= k;   // rolling to rest
      }
    }
    g.mesh.position.copy(g.pos); g.mesh.rotation.x += g.spin.x * dt; g.mesh.rotation.y += g.spin.y * dt; g.mesh.rotation.z += g.spin.z * dt;
    return g.t >= g.d.fuse;
  }
  function explode(pos, d) {
    const rocket = d.id === 'launcher';
    G.fx?.explosion?.(pos, {size: rocket ? 1.25 : 1, airborne: rocket && pos.y - G.groundY(pos.x, pos.z) > 3});
    const sample = rocket ? 'blastOutdoor' : 'explosion';
    const recorded = G.audio?.hasSample?.(sample);
    // The GTA V rocket recording is about 14 LU quieter than the grenade recording before mixing.
    const gain = rocket && recorded ? 7.5 : 1.5;
    G.audio?.play('crash_heavy', {pos, sample, gain, rate: recorded ? 1 : .6, naturalPitch: recorded});
    if (!recorded) G.audio?.play('pistol_shot', {pos, gain: 1.7, rate: .36});
    G.events.emit('shot', { pos: pos.clone(), dir: UP, by: 'player', sound: false });      // people run from it as from gunfire
    G.events.emit('explosion', { pos: pos.clone(), radius: d.radius, weapon: d.id });
    let hurtPed = false;
    for (const a of [...world.actors]) {
      if (!a.alive || a.active === false) continue;
      const c = a.char.pos, dist = Math.hypot(c.x - pos.x, c.y + 1 - pos.y, c.z - pos.z);
      if (dist >= d.radius) continue;
      if (dist > 1.5 && !G.collision.lineOfSight({ x: pos.x, y: pos.y + 0.4, z: pos.z }, { x: c.x, y: c.y + 1.2, z: c.z })) continue;   // behind a wall
      const dmg = d.damage * (1 - dist / d.radius), h = Math.hypot(c.x - pos.x, c.z - pos.z) || 1;
      if (a === actor) p.damage(dmg * 0.7, { pos });
      else { damagePerson(a, dmg, d.id); if (a.kind === 'ped') hurtPed = true; knocks.push({ a, vx: (c.x - pos.x) / h * 9 * (1 - dist / d.radius), vz: (c.z - pos.z) / h * 9 * (1 - dist / d.radius) }); }
    }
    for (const v of G.vehicles.list) { // cars are damaged and shoved away
      const dx = v.pos.x - pos.x, dz = v.pos.z - pos.z, dist = Math.hypot(dx, dz), reach = d.radius + 1.5;
      if (dist >= reach) continue;
      const k = 1 - dist / reach, nx = dx / (dist || 1), nz = dz / (dist || 1);
      v.damage?.(150 * k, pos);
      if (v.parked) { const s = v.shove || (v.shove = { vx: 0, vz: 0, w: 0 }); s.vx += nx * 5 * k; s.vz += nz * 5 * k; s.w += (world.rng() - 0.5) * 1.6 * k; }
      else if (v.vel && v.ph) { v.vel.x += nx * 6 * k; v.vel.z += nz * 6 * k; const sh = Math.sin(v.heading), ch = Math.cos(v.heading); v.ph.vx = sh * v.vel.x + ch * v.vel.z; v.ph.vy = ch * v.vel.x - sh * v.vel.z; v.ph.r = (v.ph.r || 0) + (world.rng() - 0.5) * 2 * k; }
    }
    G.breakables?.blast?.(pos, d.radius, 7);
    W.shake = Math.max(W.shake, clamp(1 - G.camera.position.distanceTo(pos) / 45, 0, 1));
    crime('explosion', pos); if (hurtPed) crime('assault', pos);
  }
  W.explode = (pos) => explode(pos, byId.grenade);

  // ---- every frame -------------------------------------------------------------------------------
  // trigger: the fire button is down; pressed: it went down this frame; live: the player may act
  W.update = (dt, trigger, pressed, live) => {
    const t = G.time.t, d = W.cur;
    W.kick *= Math.exp(-dt * 9); W.shake *= Math.exp(-dt * 5);
    if (W.reloading && t >= W.reloadUntil) {
      const r = W.reloading, ammo = inv[r.id];
      ammo.mag = r.mag;
      W.reloading = null;
      if (r.id === 'launcher') setLauncherLoaded(ammo.mag > 0);
    }
    for (let i = pending.length - 1; i >= 0; i--) {
      const q = pending[i]; if (t < q.at) continue; pending.splice(i, 1);
      if (!p.alive && q.kind !== 'rearm') continue;
      if (q.kind === 'blow') land(q.d); else if (q.kind === 'release' && live) release(q.d);
      else if (q.kind === 'launch' && live) fireRocket(q.d);
      else if (q.kind === 'reloadLauncher' && d === q.d) W.reload();
      else if (q.kind === 'rearm') {
        inv.grenade.mag = 1;
        if (W.cur.id === 'grenade') { char.heldShown = true; getRig()?.setHeldShown?.(true); }
      }
    }
    for (let i = knocks.length - 1; i >= 0; i--) { // people shoved by a blow or a blast slide to rest
      const k = knocks[i], c = k.a.char;
      circ.x = c.pos.x + k.vx * dt; circ.z = c.pos.z + k.vz * dt; G.collision.resolveCircle(circ, 0.33, { y: c.pos.y, height: 1.8 }); c.pos.x = circ.x; c.pos.z = circ.z;
      const e = Math.exp(-dt * 7); k.vx *= e; k.vz *= e; if (Math.hypot(k.vx, k.vz) < 0.25 || c._removed) knocks.splice(i, 1);
    }
    for (let i = grenades.length - 1; i >= 0; i--) { const g = grenades[i]; if (stepGrenade(g, dt)) { grenades.splice(i, 1); G.scene.remove(g.mesh); explode(g.pos, g.d); } }
    flight.update(dt);
    if (!live) return;
    const canAct = t >= W.drawUntil && !W.reloading && t - W.lastAttack >= d.interval;
    const want = pressed || (trigger && (d.auto || t - W.lastAttack >= d.interval + 0.05));
    if (!want || !canAct) return;
    if (d.id === 'launcher') {
      if (pressed) prepareLaunch(d);
    } else if (d.kind === 'gun') fireGun(d);
    else if (d.kind === 'melee') swing(d);
    else throwGrenade(d);
  };
  return W;
}
