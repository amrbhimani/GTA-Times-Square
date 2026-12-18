// Vehicles showcase: ?show=vehicles
//   The getaway sedan three-quarter front with its headlights on, a cruiser behind it with the
//   light bar flashing, one of each other type in a row, and a short line of instanced parked cars.
// Flags:  drive=1   run the scripted physics test (numbers appear in the shot tool's stats.state)
//         handling=1  run the handling benchmark instead (same place)
//         color=N   sedan paint colour 0..11        types=1  only the row      t=secs  light-bar phase
import * as THREE from 'three';
import { create } from './index.js';
import { runDriveTest, runHandlingTest, runCollisionTest } from './drivetest.js';

export async function showcase(G) {
  G.util.stage({ size: 120, sidewalk: true });
  const veh = await create(G, { level: false, groundY: (x, z) => (z < -26 && z > -34 ? G.level.curbH : 0), bounds: null });
  G.vehicles = veh;
  const sedan = veh.spawn('sedan', { x: 0, z: 0, heading: 0, color: Number(G.params.color ?? 4) });
  sedan.lights({ head: true });
  const cruiser = veh.spawn('cruiser', { x: 4.2, z: -9, heading: 0.42 });
  cruiser.lights({ head: true, siren: true });
  cruiser.sirenT = Number(G.params.t ?? 0.8);
  // the row, nose to tail along z, seen side-on from the east
  const row = [['hatch', 5], ['suv', 9], ['pickup', 2], ['taxi', 0], ['sedan', 8], ['sedan', 1]];
  let z = 12;
  for (const [type, color] of row) { const L = veh.specs[type].L; z -= L / 2; veh.spawn(type, { x: -17, z, heading: 0, color }); z -= L / 2 + 1.1; }
  // instanced parked cars along the kerb, to check the batches and the far level of detail
  const types = ['sedan', 'hatch', 'suv', 'pickup', 'taxi', 'sedan'];
  for (let i = 0; i < 14; i++) veh.spawn(types[i % types.length], { x: -52 + i * 7.2, z: -24.6, heading: Math.PI / 2, color: (i * 5 + 2) % 12, parked: true });

  // the supercar, on its own to the west of the sedan (scdoor=angle opens its driver's door, schead=1 lights it)
  const sc = veh.spawn('supercar', { x: -8, z: 2, heading: 0 });
  if (G.params.scdoor) sc.setDoor('L', Number(G.params.scdoor));
  if (G.params.schead) sc.lights({ head: true });
  // street lamps out of frame, so the bodywork has something to reflect besides the sky
  if (!G.params.nolamps) {
    for (const [x, y, z, i] of [[-4.5, 8.5, 5.5, 520], [2.5, 7.5, 9.5, 380], [7, 8.5, -14, 420], [-24, 8.5, 6, 480], [-24, 8.5, -8, 480], [-10.5, 8.5, -1, 300]]) {
      G.render.addLight({ type: 'point', pos: [x, y, z], color: 0xffb46a, intensity: i, distance: 26, halo: false });
    }
  }
  let test = null;
  if (G.params.handling) test = runHandlingTest(G, veh);
  else if (G.params.collisions) test = runCollisionTest(G, veh);
  else if (G.params.drive) test = runDriveTest(G, veh);
  if (test || G.params.dbg) {
    const r = (n) => Math.round(n * 100) / 100;
    G.game = { debugState: () => (G.params.dbg ? { lights: (G.render.lights || []).map((l) => [l.type, l.on, l.intensity, l.pos.toArray().map(r), l.dir.toArray().map(r)]), info: veh.types.map((t) => [t, veh.info(t)]), counts: veh.counts(), physics: veh.physics.stats() } : { ...test, physics: veh.physics.stats() }) };
  }
  G.shots.register('veh_front', { cam: [3.2, 1.3, 4.2], target: [0, 0.7, 0], fov: 45 });
  G.shots.register('veh_chase', { cam: [0, 2.2, -6], target: [0, 0.9, 3], fov: 55 });
  G.shots.register('veh_cruiser', { cam: [9.6, 1.3, -6.4], target: [4.4, 0.75, -9], fov: 45 });
  G.shots.register('veh_row', { cam: [-33, 1.45, -1.5], target: [-17, 1.0, -1.5], fov: 52 });
  G.shots.register('veh_wheel', { cam: [1.75, 0.5, 2.45], target: [0.85, 0.38, 1.45], fov: 40 });
  return { cam: [3.2, 1.3, 4.2], target: [0, 0.7, 0], fov: 45, update(dt) { veh.update(dt); } };
}
