// fx showcase: a wet stage with a sodium lamp, a wall of four surfaces, a leaking manhole and a
// wall vent, and a timeline that fires every effect at a known frame.
//
// TIMELINE (the tick an effect starts on; `--frames N` shows the picture after tick N + 1,
// so use the --frames value in the right-hand column). It loops every 660 ticks.
//   always      steam (manhole + wall vent), mist, awning drips, drizzle     shot=fx_steam   --frames 12
//   tick  61    muzzle flash + tracer + concrete impact                      shot=fx_flash   --frames 60
//   tick  76    glass impact          tick 88  body puff
//   tick  96    concrete (sidewalk)   tick 110 metal     tick 118 asphalt    tick 121 metal
//                                                                            shot=fx_impacts --frames 124
//   ticks 181-215  sparks along the kerb (a car scrape)                      shot=fx_sparks  --frames 200
//   ticks 241-360  car passes at 20 m/s throwing tyre spray                  shot=fx_spray   --frames 300
//   tick  391, 399 puddle splashes                                           shot=fx_splash  --frames 398
//   ticks 421-620  engine smoke from the parked car                          shot=fx_smoke   --frames 540
// Close-ups of the decals (any --frames from 124 to about 2500, before they fade):
//   shot=fx_concrete, shot=fx_decals (the steel shutter), shot=fx_glass.   shot=fx_wall: the wall vent.
// Example:  node tools/shot.mjs --out .scratch/fx/flash.png --q "show=fx&shot=fx_flash" --frames 60
import * as THREE from 'three';
import { create } from './index.js';

export async function showcase(G) {
  G.util.stage({ size: 80, sidewalk: true });           // sidewalk strip: z -24..-16, top y 0.15
  const fx = await create(G, { ambient: false });
  G.fx = fx; G.mods.fx = fx;
  fx.setGround((x, z) => (z <= -16 && z >= -24 ? 0.15 : 0));
  const M = (n, o) => G.mats.get(n, o);
  const add = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; m.receiveShadow = true; G.scene.add(m); return m; };
  const box = (w, h, d, mat, x, y, z) => add(new THREE.BoxGeometry(w, h, d), mat, x, y, z);

  // ---- the wall: brick, concrete, a steel shutter, a shop window under an awning ---------------
  const SW = 0.15, WZ = -19;                              // sidewalk top, wall face
  box(12.4, 4.2, 0.5, M('concrete_dirty'), 0, SW + 2.1, WZ - 0.35);
  // dark upper storeys and neighbours, so the effects are seen against a street wall, not open sky
  box(44, 16, 3, M('brick_brown'), 0, SW + 8, WZ - 2.1);
  box(3, 14, 12, M('concrete_dirty'), -17, SW + 7, WZ + 4.5);
  box(3, 18, 12, M('brick_brown'), 29, SW + 9, WZ + 4.5);
  box(4.4, 3.7, 0.1, M('brick_red'), -3.8, SW + 1.85, WZ - 0.05);
  box(2.6, 3.7, 0.1, M('concrete_panel'), -0.3, SW + 1.85, WZ - 0.05);
  box(2.0, 2.7, 0.1, M('metal_painted_green'), 2.0, SW + 1.35, WZ - 0.05);
  box(2.0, 1.0, 0.1, M('concrete_panel'), 2.0, SW + 3.2, WZ - 0.05);
  box(2.6, 0.55, 0.1, M('stone_granite'), 4.3, SW + 0.275, WZ - 0.05);
  box(2.6, 2.3, 0.04, M('plastic_black'), 4.3, SW + 1.7, WZ - 0.08);
  const glass = box(2.6, 2.3, 0.02, M('glass_storefront'), 4.3, SW + 1.7, WZ - 0.01); glass.castShadow = false;
  box(2.6, 0.85, 0.1, M('concrete_panel'), 4.3, SW + 3.275, WZ - 0.05);
  box(2.9, 0.07, 1.15, M('fabric_awning'), 4.3, SW + 2.93, WZ + 0.57);
  for (let i = 0; i < 6; i++) fx.addDrip([3.05 + i * 0.5, SW + 2.9, WZ + 1.16], { floorY: SW, period: 1.1 + 0.37 * i, skip: 0.15 });

  // ---- the lamp --------------------------------------------------------------------------------
  const LX = -3.4, LZ = -15.2, LY = 8.2;
  add(new THREE.CylinderGeometry(0.07, 0.1, 8.4, 12), M('metal_dark'), LX, SW + 4.2, -16.9);
  box(0.07, 0.07, 1.8, M('metal_dark'), LX, SW + 8.35, -16.05);
  box(0.24, 0.1, 0.55, M('metal_dark'), LX, LY + 0.08, LZ);
  box(0.16, 0.02, 0.4, M('emissive_sodium'), LX, LY + 0.02, LZ).castShadow = false;
  G.render.addLight({ type: 'point', pos: [LX, LY - 0.15, LZ], color: 0xffb066, intensity: 520, distance: 30, halo: true, haloSize: 1.3 });
  G.render.addLight({ type: 'point', pos: [4.3, 2.6, WZ + 1.7], color: 0xbfdcff, intensity: 40, distance: 9 });
  fx.addDrizzle([LX, LY, LZ], { count: 26, radius: 3.4, floorY: 0 });
  // the lamp on the far kerb (out of frame): lights whatever passes down the road
  G.render.addLight({ type: 'point', pos: [-10.5, 8.2, -3.2], color: 0xffb066, intensity: 520, distance: 30 });
  G.render.addLight({ type: 'point', pos: [17.5, 8.2, -12.5], color: 0xffb066, intensity: 520, distance: 30 });

  // ---- steam: a leaking manhole under the lamp, a pipe vent on the brick ------------------------
  add(new THREE.CylinderGeometry(0.33, 0.33, 0.014, 28), M('cast_iron'), -2.3, 0.007, -13.6).castShadow = false;
  fx.addSteamVent([-2.3, 0.0, -13.6], { strength: 1.25, floorY: 0 });
  const pipe = add(new THREE.CylinderGeometry(0.06, 0.06, 0.3, 12), M('metal_galvanized'), -5.1, SW + 2.5, WZ + 0.12); pipe.rotation.x = Math.PI / 2;
  fx.addSteamVent([-5.1, SW + 2.5, WZ + 0.28], { strength: 0.6, dir: [0.1, 0.5, 0.8], up: 1.2, plane: [0, 0, 1, -WZ], floorY: SW });
  fx.addMist(-6, 6, WZ + 0.2, -16.3, { density: 0.22, floorY: SW });
  fx.addMist(-8, 8, -15.5, -10, { density: 0.05, floorY: 0, alpha: 0.05 });

  if (G.params.demo === 'street') {
    const { streetPreview } = await import('./street-preview.js');
    return streetPreview(G,fx);
  }

  // ---- stand-ins: a pistol, a figure, a car -----------------------------------------------------
  const MUZ = new THREE.Vector3(2.2, 1.5, -12.75);
  box(0.03, 0.035, 0.2, M('metal_dark'), 2.2, 1.5, -12.64);
  box(0.03, 0.11, 0.045, M('plastic_black'), 2.2, 1.43, -12.56);
  const dummy = add(new THREE.CapsuleGeometry(0.2, 1.1, 6, 14), M('fabric_canvas', { color: 0x2a2c30 }), -5.4, SW + 0.75, -17.5);
  const car = new THREE.Group();
  const cm = (geo, mat, x, y, z) => { const m = new THREE.Mesh(geo, mat); m.position.set(x, y, z); m.castShadow = true; car.add(m); return m; };
  cm(new THREE.BoxGeometry(4.6, 0.62, 1.8), M('metal_painted_black'), 0, 0.62, 0);
  cm(new THREE.BoxGeometry(2.3, 0.52, 1.6), M('glass_dark'), -0.25, 1.17, 0);
  for (const [wx, wz] of [[1.4, 0.82], [1.4, -0.82], [-1.35, 0.82], [-1.35, -0.82]]) { const w = cm(new THREE.CylinderGeometry(0.33, 0.33, 0.24, 20), M('rubber'), wx, 0.33, wz); w.rotation.x = Math.PI / 2; }
  cm(new THREE.BoxGeometry(0.03, 0.1, 0.34), M('emissive_warm'), -2.31, 0.72, 0.62).material = G.mats.emissive(0xff1808, 6);
  cm(new THREE.BoxGeometry(0.03, 0.1, 0.34), G.mats.emissive(0xff1808, 6), -2.31, 0.72, -0.62);
  cm(new THREE.BoxGeometry(0.03, 0.1, 0.3), G.mats.emissive(0xfff2dc, 9), 2.31, 0.66, 0.6);
  cm(new THREE.BoxGeometry(0.03, 0.1, 0.3), G.mats.emissive(0xfff2dc, 9), 2.31, 0.66, -0.6);
  car.visible = false; G.scene.add(car);
  const CZ = -6.0;
  const tail = G.render.addLight({ type: 'point', pos: [0, 0.75, CZ], color: 0xff2010, intensity: 9, distance: 9, on: false });
  const head = G.render.addLight({ type: 'spot', pos: [0, 0.7, CZ], dir: [1, -0.12, 0], color: 0xfff0d8, intensity: 2200, distance: 45, angle: 0.5, penumbra: 0.6, on: false });

  // ---- targets ----------------------------------------------------------------------------------
  const Z1 = new THREE.Vector3(0, 0, 1), UP = new THREE.Vector3(0, 1, 0), tmp = new THREE.Vector3(), dir = new THREE.Vector3(), vel = new THREE.Vector3();
  const SHOTS = [
    [61, [-0.5, 1.75, WZ], Z1, 'concrete'], [76, [3.9, 1.8, WZ], Z1, 'glass'], [96, [0.7, SW, -17.4], UP, 'concrete'],
    [110, [1.75, 1.45, WZ], Z1, 'metal'], [118, [0.1, 0, -15.5], UP, 'asphalt'], [121, [2.45, 1.0, WZ], Z1, 'metal'],
    [70, [-2.9, 1.5, WZ], Z1, 'concrete'], [84, [4.9, 1.2, WZ], Z1, 'glass'],
  ];
  function fire(target, normal, surface) {
    tmp.set(target[0], target[1], target[2]); dir.subVectors(tmp, MUZ).normalize();
    fx.muzzleFlash(MUZ, dir); fx.tracer(MUZ, tmp); fx.impact(tmp, normal, surface);
  }

  // the splash goes where the wet-road material has its deepest puddle near the camera
  const PUD = [1.0, -13.0];
  if (G.mats.puddleAt) {
    let best = 0.05;
    for (let x = -1.5; x <= 4; x += 0.25) for (let z = -14.5; z <= -10.5; z += 0.25) { const d = G.mats.puddleAt(x, z); if (d > best) { best = d; PUD[0] = x; PUD[1] = z; } }
  }
  const LOOP = 660;
  function update(dt) {
    const f = ((G.time.frame - 1) % LOOP) + 1;
    for (const s of SHOTS) if (s[0] === f) fire(s[1], s[2], s[3]);
    if (f === 88) { tmp.set(-5.4, SW + 1.25, -17.29); fx.impact(tmp, Z1, 'body'); }
    if (f >= 181 && f <= 215) {
      const x = -1 + (f - 181) * (7 / 60);
      tmp.set(x, SW + 0.02, -15.98); dir.set(-1, 0.45, 0.35);
      fx.sparks(tmp, dir, 5);
    }
    // the car: drives through, then stays parked at x = 18
    const driving = f >= 241 && f <= 360, parked = f > 360;
    car.visible = driving || parked;
    const cx = driving ? -22 + 20 * (f - 241) / 60 : 18;
    car.position.set(cx, 0, CZ);
    tail.on = head.on = car.visible;
    tail.pos.set(cx - 2.45, 0.75, CZ); head.pos.set(cx + 2.35, 0.68, CZ);
    if (driving) {
      vel.set(20, 0, 0);
      for (const wx of [1.4, -1.35]) for (const wz of [0.82, -0.82]) { tmp.set(cx + wx - 0.3, 0.02, CZ + wz); fx.tireSpray(tmp, vel, wx < 0 ? 1 : 0.6); }
    }
    if (f === 391) { tmp.set(PUD[0], 0, PUD[1]); fx.splash(tmp, 1); }
    if (f === 399) { tmp.set(PUD[0] - 0.75, 0, PUD[1] + 0.5); fx.splash(tmp, 0.4); }
    if (f >= 421 && f <= 620) { tmp.set(19.7, 0.95, CZ + 0.2); fx.smoke(tmp, {}); }
    fx.update(dt);
  }

  const views = {
    fx_steam: { cam: [2.4, 1.5, -6.6], target: [-2.9, 4.2, -15.3], fov: 55 },
    fx_flash: { cam: [3.5, 1.56, -11.75], target: [1.9, 1.5, -13.6], fov: 40 },
    fx_impacts: { cam: [0.9, 1.3, -12.9], target: [1.3, 0.85, -19], fov: 40 },
    fx_decals: { cam: [1.9, 1.5, -17.3], target: [2.0, 1.4, -19], fov: 50 },
    fx_glass: { cam: [3.7, 1.6, -17.6], target: [4.3, 1.5, -19], fov: 50 },
    fx_sparks: { cam: [3.6, 0.8, -13.7], target: [1.3, 0.45, -16], fov: 45 },
    fx_spray: { cam: [-9.6, 0.85, -2.6], target: [-3.6, 0.6, -6.1], fov: 45 },
    fx_splash: { cam: [PUD[0] + 1.7, 0.62, PUD[1] + 1.9], target: [PUD[0] - 0.2, 0.22, PUD[1] + 0.1], fov: 40 },
    fx_smoke: { cam: [25.2, 1.2, -4.4], target: [19.6, 2.3, -6.0], fov: 45 },
    fx_concrete: { cam: [-0.2, 1.72, -18.0], target: [-0.5, 1.75, -19], fov: 40 },
    fx_wall: { cam: [-2.5, 1.6, -13.0], target: [-5.0, 2.6, -19], fov: 50 },
  };
  for (const k in views) G.shots.register(k, views[k]);
  return { ...views.fx_steam, update };
}
