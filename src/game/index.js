// Game module: ties player, free roam, wanted level, police, pedestrians and HUD together.
import * as THREE from 'three';
import { buildNav } from './nav.js';
import { makeHud } from './hud.js';
import { makePlayer } from './player.js';
import { makeWanted } from './wanted.js';
import { makeWheel } from './wheel.js';
import { makeDowned } from './downed.js';
import { makePolice } from './police.js';
import { makePeds } from './peds.js';
import { makeTraffic } from './traffic.js';
import { makeMission } from './mission.js';
import { makePause } from './pause.js';
import { makeClockFace } from './clock-face.js';
import { hit } from './bindings.js';
import { makePlaceholderVehicles, makePlaceholderCharacters } from './placeholders.js';
import { mission as freeRoam } from '../data/missions/free_roam.js';
const _mapDir = new THREE.Vector3(); let _mapYaw = 0;

export async function create(G) {
  // Art modules missing or broken? Fall back to boxes and capsules so the game still runs.
  if (!G.vehicles || G.params.placeholders) { G.vehicles = makePlaceholderVehicles(G); G.mods.vehicles = G.vehicles; G.onUpdate((dt) => G.vehicles.update(dt), 60, 'vehicles(placeholder)'); }
  if (!G.characters || G.params.placeholders) { G.characters = makePlaceholderCharacters(G); G.mods.characters = G.characters; G.onUpdate((dt) => G.characters.update(dt), 70, 'characters(placeholder)'); }

  // No buildings module? Then nothing blocks sight or movement: add plain boxes for every lot and
  // close the streets at the playable limit, so the game rules can be exercised without art.
  if (!G.collision.boxes.some((b) => b.tag === 'building')) {
    const mat = new THREE.MeshStandardMaterial({ color: 0x4a4744, roughness: 0.9 });
    for (const l of G.level.lots) {
      G.collision.addBox({ minX: l.minX, maxX: l.maxX, minZ: l.minZ, maxZ: l.maxZ, y1: l.height, tag: 'building' });
      const m = new THREE.Mesh(new THREE.BoxGeometry(l.maxX - l.minX, l.height, l.maxZ - l.minZ), mat);
      m.position.set((l.minX + l.maxX) / 2, l.height / 2, (l.minZ + l.maxZ) / 2); m.castShadow = m.receiveShadow = true; G.scene.add(m);
    }
    const ground = new THREE.Mesh(new THREE.PlaneGeometry(700, 700).rotateX(-Math.PI / 2), G.mats.get('asphalt_wet')); ground.receiveShadow = true; G.scene.add(ground);
  }
  if (!G.collision.boxes.some((b) => b.tag === 'barrier')) {
    const p = G.level.playable, b = G.level.bounds;
    G.collision.addBox({ minX: b.minX - 5, maxX: p.minX, minZ: b.minZ, maxZ: b.maxZ, y1: 3, tag: 'barrier' });
    G.collision.addBox({ minX: p.maxX, maxX: b.maxX + 5, minZ: b.minZ, maxZ: b.maxZ, y1: 3, tag: 'barrier' });
    G.collision.addBox({ minX: b.minX, maxX: b.maxX, minZ: b.minZ - 5, maxZ: p.minZ, y1: 3, tag: 'barrier' });
    G.collision.addBox({ minX: b.minX, maxX: b.maxX, minZ: p.maxZ, maxZ: b.maxZ + 5, y1: 3, tag: 'barrier' });
  }

  const world = { rng: G.rng.fork('game'), nav: buildNav(G.level), actors: [], hud: makeHud(G), byChar: new Map() };
  // Actors (player, robber, officers, pedestrians) wrap a character. The characters module registers
  // its own ray target per character (ref = the character); the placeholder set does not, so then
  // the game registers one. Either way a ray hit is turned back into an actor with actorOf().
  world.register = (actor) => {
    world.actors.push(actor); world.byChar.set(actor.char, actor);
    if (G.characters.isPlaceholder) actor.collider = G.collision.addTarget({ tag: 'person', ref: actor, shape: () => (actor.alive && actor.active !== false && actor.char.group.visible ? { x: actor.char.pos.x, z: actor.char.pos.z, r: 0.35, y0: actor.char.pos.y, y1: actor.char.pos.y + 1.8 } : null) });
    return actor;
  };
  world.unregister = (actor) => { const i = world.actors.indexOf(actor); if (i >= 0) world.actors.splice(i, 1); world.byChar.delete(actor.char); if (actor.collider) G.collision.removeTarget(actor.collider); };
  world.actorOf = (ref) => (!ref ? null : ref.char && ref.damage ? ref : world.byChar.get(ref) || null);
  world.rayIgnore = (actor) => (G.characters.isPlaceholder ? actor : actor.char);
  // Parked cars
  world.parkedCars = [];
  if (!G.params.noparked && G.vehicles.isPlaceholder) for (const pc of G.level.parked) {
    try { world.parkedCars.push(G.vehicles.spawn(pc.type, { x: pc.x, z: pc.z, heading: pc.heading, color: pc.color, parked: true })); } catch (e) { console.error('[game] parked car failed: ' + (e && e.stack || e)); break; }
  }
  world.player = makePlayer(G, world);
  world.wanted = makeWanted(G, world);
  world.mission = makeMission(G, world, freeRoam);
  world.wheel = makeWheel(G, world);
  world.police = makePolice(G, world);
  world.downed = makeDowned(G, world);
  world.peds = makePeds(G, world);
  world.pause = makePause(G, world);
  try { world.traffic = makeTraffic(G, world); } catch (e) { console.error('[game] traffic failed: ' + (e && e.stack || e)); world.traffic = { cars: [], update() {} }; }
  const { player, wanted, mission, police, peds, hud } = world;

  // ---- audio wiring ------------------------------------------------------------------------
  // The audio module voices engines, tyres, sirens, footsteps, the ambience bed and the score by
  // itself from events and from the vehicle and character lists; the game only plays one-shots.

  // ---- start -------------------------------------------------------------------------------
  // The game is free roam: the title screen, then out into the city.
  hud.setVisible(false);
  const begin = () => { G.input.lock(); G.audio?.unlock(); mission.roam(); };
  hud.onStart(() => { begin(); if (G.level.brand) G.audio?.ui?.('menuSelect'); });
  document.getElementById('game').addEventListener('click', () => { if (mission.phase !== 'title') G.input.lock(); });
  if (G.params.autostart || G.testMode) { hud.showTitle(false); if (G.params.autostart) { mission.roam(); G.audio?.unlock(); } }
  G.events.on('tod', (e) => { if (mission.phase !== 'title') hud.toast(e.label); });
  G.events.on('weather', (e) => { if (mission.phase !== 'title' && e) hud.toast(e.label); });   // Rain / Clear (src/core/tod.js, key Y)

  // ---- fixed camera scenarios for comparison shots -------------------------------------------
  // Put a vehicle in motion along its heading (for staged shots).
  const setSpeed = (v, s) => { v.parked = false; v.speed = s; if (v.ph) { v.ph.vx = s; v.ph.vy = 0; v.ph.r = 0; } v.vel.set(Math.sin(v.heading) * s, 0, Math.cos(v.heading) * s); v.group.rotation.y = v.heading; };
  G.shots.register('player', { async setup() {
    if (mission.phase === 'title') mission.roam();
    G.shots.active = null; player.snapCamera?.(); G.shots.active = 'player';
  } });
  G.shots.register('chase', { async setup() {
    if (mission.phase === 'title') mission.roam();
    G.shots.active = null;
    const v = G.vehicles.list.find(c => c.type === 'supercar'), loop = G.level.anchors?.chase_loop;
    if (!v || !loop) return;
    const [x, z] = loop[2];
    v.pos.set(x, G.groundY(x, z), z); v.heading = 0; player.enterVehicle(v);
    setSpeed(v, 11); player.snapCamera?.(); window.__advance?.(18); player.snapCamera?.();
  } });

  // ---- title-screen camera: slow dolly shots around the opening scene ----------------------
  const door = G.level.store.door, gc = G.level.spawn.getawayCar;
  const ATTRACT = G.level.attract || [
    { from: [62, 0.55, -3.2], to: [34, 0.9, -2.2], lookFrom: [-120, 6, 0], lookTo: [-120, 8, 0], fov: 50, dur: 11 },
    { from: [door.x + 7, 1.55, 15], to: [door.x + 2.5, 1.6, 7.5], lookFrom: [door.x, 2.6, -14], lookTo: [door.x, 3, -14], fov: 42, dur: 10 },
    { from: [12, 2.2, 12.5], to: [15, 15, 17], lookFrom: [-20, 5, -20], lookTo: [-24, 9, -24], fov: 55, dur: 11 },
    { from: [gc.x + 5.5, 1.1, gc.z + 3.6], to: [gc.x + 3.2, 1.25, gc.z - 4.2], lookFrom: [gc.x, 0.8, gc.z], lookTo: [gc.x, 0.8, gc.z], fov: 40, dur: 10 },
  ];
  let attractT = 0, attractI = 0;
  const av = new THREE.Vector3(), al = new THREE.Vector3();
  function attract(dt) {
    const sh = ATTRACT[attractI]; attractT += dt;
    const k = Math.min(1, attractT / sh.dur), e = k * k * (3 - 2 * k);
    av.set(...sh.from).lerp(al.set(...sh.to), e); G.camera.position.copy(av);
    av.set(...sh.lookFrom).lerp(al.set(...sh.lookTo), e); G.camera.lookAt(av);
    if (G.camera.fov !== sh.fov) { G.camera.fov = sh.fov; G.camera.updateProjectionMatrix(); }
    if (attractT >= sh.dur) { attractT = 0; attractI = (attractI + 1) % ATTRACT.length; }
  }
  let hudHidden = false;
  const clockFace = makeClockFace(G);

  const eyeTmp = [];
  const api = {
    world,
    start: begin,
    update(dt) {
      // paused (Escape, or the mouse let go): nothing in the game moves or counts down; the screen is pause.js's
      if (world.pause.update()) return;
      // the title screen: A or Menu on a controller starts, like a click (the browser does not count a controller as a
      // gesture, so sound starts at the first click or key)
      if (mission.phase === 'title' && !G.testMode && (G.input.padHit('A') || G.input.padHit('Start'))) { begin(); if (G.level.brand) G.audio?.ui?.('menuSelect'); }
      mission.update(dt);
      world.wheel.update(G.time.realDt ?? dt);   // (before the player: while it is up the mouse belongs to it)
      world.downed.update(G.time.realDt ?? dt);
      player.update(dt);
      peds.update(dt);
      world.traffic.update(dt);
      police.update(dt);
      wanted.update(dt, police.eyes());
      G.audio?.setListener?.(G.camera);
      if (mission.phase === "title" && !G.shots.active) attract(dt); else player.updateCamera(dt);
      if (hit(G.input, "hud")) { hudHidden = !hudHidden; G.hud.style.visibility = hudHidden ? "hidden" : "visible"; }
      // HUD
      const sub = wanted.level === 0 ? '' : wanted.seen ? 'Police have eyes on you' : wanted.evading ? 'Out of sight' : '';
      hud.wanted(wanted.level, wanted.evading && !wanted.seen, sub);
      hud.health(player.health / 100);
      if (player.mode === 'car') { hud.stat(String(Math.round(Math.abs(player.vehicle.speed) * 2.23694)), 'mph'); hud.weapon('', null); } else { const a = player.weapons.ammoText(), w = player.weapons.cur; hud.stat(a[0], a[1]); hud.weapon(w.name, w.id === 'fists' ? null : world.wheel.icons[w.id]); }
      if (G.time.frame % 3 === 0) {
        const blips = police.units.filter((u) => u.state !== 'leave').map((u) => ({ x: u.v.pos.x, z: u.v.pos.z, kind: 'police' }));
        const mp = mission.markedPos(); if (mp) blips.push({ x: mp.x, z: mp.z, kind: 'target' });
        const st = G.level.store?.door; if (st) blips.push({ x: st.x, z: st.z, kind: 'store' });
        const lc = player.lastCar; if (lc && player.mode === 'foot' && !lc.wrecked && !lc.removed) blips.push({ x: lc.pos.x, z: lc.pos.z, heading: lc.heading, kind: 'car' });
        // The map turns with the camera, on foot and in a car alike (following the car's heading in a car made
        // it swing round as he got in): ahead on the map is where the camera looks, read from the camera
        // itself. Looking straight down keeps the last direction.
        G.camera.getWorldDirection(_mapDir); if (Math.hypot(_mapDir.x, _mapDir.z) > 0.05) _mapYaw = Math.atan2(-_mapDir.x, -_mapDir.z);
        hud.radar(player.pos.x, player.pos.z, _mapYaw, blips);
      }
      hud.update(dt); clockFace();
    },
    // What the automated playthrough reads. Positions come straight from the scene objects.
    debugState() {
      const rob = mission.cast.get('robber')?.actor, car = mission.cast.get('getaway')?.vehicle;
      return {
        phase: mission.phase, tod: G.tod?.name, step: mission.step?.id || null, fail: mission.failReason, wanted: wanted.level, peak: wanted.peak, seen: wanted.seen, unseenFor: +wanted.unseenFor.toFixed(2),
        player: { x: +player.pos.x.toFixed(2), y: +player.pos.y.toFixed(2), z: +player.pos.z.toFixed(2), mode: player.mode, health: Math.round(player.health), ammo: player.ammo, yaw: +player.yaw.toFixed(4), pitch: +player.pitch.toFixed(4), alive: player.alive, shots: player.shotsFired, fp: player.fp, weapon: player.weapons.cur.id, reserve: player.reserve === Infinity ? 'unlimited' : player.reserve },
        wheel: world.wheel.open, timeScale: G.timeScale, screen: world.downed.kind, xfer: player.xfer ? player.xfer.kind + ':' + player.xfer.phase : null, respawns: world.downed.S.respawns,
        robber: rob && { x: +rob.char.pos.x.toFixed(2), y: +rob.char.pos.y.toFixed(2), z: +rob.char.pos.z.toFixed(2), alive: rob.alive, active: rob.active },
        car: car && { x: +car.pos.x.toFixed(2), z: +car.pos.z.toFixed(2), speed: +car.speed.toFixed(2), heading: +car.heading.toFixed(3) },
        cops: police.units.map((u) => ({ x: +u.v.pos.x.toFixed(1), z: +u.v.pos.z.toFixed(1), speed: +u.v.speed.toFixed(1), state: u.state })),
        traffic: world.traffic.cars.map((v) => ({ x: +v.pos.x.toFixed(1), z: +v.pos.z.toFixed(1) })),
        officers: police.officers.length, peds: peds.peds.filter((p) => p.alive).length,
        physics: G.vehicles.physics?.stats?.() || null,
        placeholders: { vehicles: !!G.vehicles.isPlaceholder, characters: !!G.characters.isPlaceholder },
      };
    },
  };
  return api;
}
