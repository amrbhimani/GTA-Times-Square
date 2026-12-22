import { makeTowerHeights } from './tower-reflections.js';
// backdrop: everything beyond the level bounds, so that no view ends in emptiness.
//
// Four layers per pass, in this order (all in the transparent queue, renderOrder -12 .. -8,
// so they draw after the level's opaque geometry and before its glass):
//   1  every building, tower, crane, viaduct, lamp post, parked car and pavement slab:
//      instanced unit boxes, sorted near-to-far within spatial batches; floors, glass, lit windows,
//      shopfronts and roofs are drawn by the facade shader (facade.js)
//   2  the ground outside the level: street grid, pavements, wet sheen, lamp pools, and the
//      renderer's planar mirror when it has one (ground.js)
//   3  the afterglow haze at the west end of Meridian Ave (one quad)
//   4  every far light: lamps, signals, traffic, aircraft beacons, train windows, steam (one Points)
//
// Nothing here has a collider, casts a shadow, or enters the level bounds.
// Haze (glsl.js): with the full render pipeline the backdrop runs the renderer's own fog shader, so
// it joins the level's buildings exactly; with the baseline renderer it uses its own model. In both,
// geometry far away and above the horizon fades into the sky that is actually behind it.
//
// URL parameters: bdhaze=scene|own, bdfog=density,d0,tail,mist (own haze), bdwin= window gain,
// bdlights= light point gain, bdglow= afterglow strength, bdenv=0 (ignore the environment map),
// bdstreak= strength of the lamp reflections smeared on the far road (0 = off).
//
// Round 2: office floors lit whole or in runs, plant-floor bands, several lamp colours, name boards,
// blade signs and advertising screens (facade styles 7 and 8), far traffic in platoons with bodies
// that move in the vertex shader (iMov), and a reflection smear under every car lamp and signal.
import * as THREE from 'three';
import { skylineBatches, boundSkyline } from './skyline.js';
import { polygonProxy } from './polygon-proxy.js';
import { buildCity } from './city.js';
import { makeFacadeMaterial, makeUnitBox } from './facade.js';
import { makeGround, makeLightPoints } from './ground.js';

export async function create(G) {
  const group = new THREE.Group(); group.name = 'backdrop';
  const P = G.params || {};

  // ---- shared uniforms ---------------------------------------------------------------------
  const U = {
    uFogCol: { value: new THREE.Color(0x6e6478) },
    uFog: { value: new THREE.Vector4(0.0042, 200, 760, 1.6) },
    uSkyFade: { value: new THREE.Vector2(260, 1250) },
    uSunDir: { value: new THREE.Vector3(...G.level.sun.dir).normalize() },
    uSunCol: { value: new THREE.Color(G.level.sun.color).multiplyScalar(G.level.sun.intensity / Math.PI) },
    uAmb: { value: new THREE.Color(0.035, 0.035, 0.045) },
    uEnv: { value: null },
    uEnvP: { value: new THREE.Vector3(0, 1, 8) },
    uTime: { value: 0 },
    uWinGain: { value: Number(P.bdwin || 1.0) },
    uLightGain: { value: Number(P.bdlights || 1.0) },
    uCarGain: { value: new THREE.Vector3(9.0, 4.2, Number(P.bdstreak ?? 0.4)) },   // head lamps, tail lamps, their reflections on the road
    uViewH: { value: 1080 },
    uBounds: { value: new THREE.Vector4(G.level.bounds.minX, G.level.bounds.maxX, G.level.bounds.minZ, G.level.bounds.maxZ) },
    // three's fog uniforms (filled in by the renderer each frame when a material has fog: true)
    fogColor: { value: new THREE.Color(0x6e6478) }, fogDensity: { value: 0.0034 }, fogNear: { value: 1 }, fogFar: { value: 2000 },
    // the pipeline's time-of-day fog uniforms (sun direction, warm in-scatter colour)
    ...(G.render?.fogUniforms || { fogSun: { value: new THREE.Vector3(...G.level.sun.dir).normalize() }, fogWarm: { value: new THREE.Color(0.3, 0.2, 0.15) } }),
  };
  // Haze source. 'scene': run the renderer's own fog shader (the full pipeline's fog is built for
  // long range and matches its sky). 'own': the backdrop's haze model in glsl.js (the baseline
  // renderer's exp2 fog would erase everything past 500 m).
  const sceneFog = P.bdhaze ? P.bdhaze === 'scene' : G.render?.kind === 'full';

  // ---- city ------------------------------------------------------------------------------------
  const city = buildCity(G);
  // Draw near-to-far from the level, so the depth test rejects the towers hidden behind nearer ones
  // before their (not cheap) facade shader runs. Cameras are always in or near the level.
  const LB = G.level.bounds;
  const out = (b) => Math.max(LB.minX - b.x, b.x - LB.maxX, 0) + Math.max(LB.minZ - b.z, b.z - LB.maxZ, 0);
  city.boxes.forEach((b, i) => { b._d = out(b); b._i = i; });
  city.boxes.sort((a, b) => a._d - b._d || a._i - b._i);
  const n = city.boxes.length;
  const facadeMat = makeFacadeMaterial(U, sceneFog);
  const polygonMat = G.level.island && makeFacadeMaterial(U,sceneFog,false,true);
  const island = G.level.island && (await import('../island.js')).create(G, lots => polygonProxy(lots,polygonMat));
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), up = new THREE.Vector3(0, 1, 0), pos = new THREE.Vector3(), scl = new THREE.Vector3();
  const boxMesh = (list, geo = makeUnitBox(), material = facadeMat) => {
    const n = list.length;
    const iCol = new Float32Array(n * 4), iPar = new Float32Array(n * 4), iExt = new Float32Array(n * 4), iMov = new Float32Array(n * 4);
    const mesh = new THREE.InstancedMesh(geo, material, n);
    list.forEach((b, i) => {
      if (b.leanX) q.setFromAxisAngle(new THREE.Vector3(0, 0, 1), -Math.atan(b.leanX));
      else q.setFromAxisAngle(up, b.yaw);
      pos.set(b.x, b.y, b.z); scl.set(b.sx, b.sy, b.sz);
      mesh.setMatrixAt(i, m4.compose(pos, q, scl));
      iCol.set([b.col[0], b.col[1], b.col[2], b.style], i * 4);
      iPar.set([b.seed, b.fH, b.bW, b.lit], i * 4);
      iExt.set([b.gH, b.taper, b.shadowH, b.towerProfile || 0], i * 4);
      if (b.mov) iMov.set(b.mov, i * 4);
      else if (b.diagonal) iMov.set(b.diagonal, i * 4);
    });
    geo.setAttribute('iMov', new THREE.InstancedBufferAttribute(iMov, 4));
    geo.setAttribute('iCol', new THREE.InstancedBufferAttribute(iCol, 4));
    geo.setAttribute('iPar', new THREE.InstancedBufferAttribute(iPar, 4));
    geo.setAttribute('iExt', new THREE.InstancedBufferAttribute(iExt, 4));
    mesh.instanceMatrix.needsUpdate = true;
    mesh.castShadow = false; mesh.receiveShadow = false;
    return mesh;
  };
  const spatial = P.stream !== '0';
  const batches = skylineBatches(city.boxes.filter(b => !b.round && !b.towerProfile), spatial);
  const skyline = batches.map(({ list, cull }, i) => {
    const mesh = boxMesh(list);
    mesh.name = i ? 'backdrop_city@' + i : 'backdrop_city';
    mesh.renderOrder = -12;
    mesh.frustumCulled = cull;
    if (cull) boundSkyline(mesh);
    return mesh;
  });
  const upperWalls = city.boxes.filter(b => b.towerProfile);
  if (upperWalls.length) {
    const sky = G.render?.sky?.uniforms;
    const towerUniforms = {...U, uCityHeights:{value:makeTowerHeights(city.boxes,G.level.lots)},
      uTowerSky:sky?.uMap ?? {value:null}, uTowerRot:sky?.uRot ?? {value:0}, uTowerFlip:sky?.uFlipV ?? {value:0},
      uTowerSkyGain:sky?.uIntensity ?? {value:0}, uTowerOvercast:sky?.uMap2 ?? {value:null},
      uTowerRot2:sky?.uRot2 ?? {value:0}, uTowerFlip2:sky?.uFlipV2 ?? {value:0},
      uTowerCloud:sky?.uMix ?? {value:0}, uTowerOvercastGain:sky?.uK2 ?? {value:1}};
    const towers = boxMesh(upperWalls, makeUnitBox(), makeFacadeMaterial(towerUniforms, sceneFog, true));
    towers.name = 'times_square_tower_walls';
    towers.renderOrder = -12;
    group.add(towers);
  }
  const globes = city.boxes.filter(b => b.round);
  if (globes.length) {
    const sphere = new THREE.SphereGeometry(.5,16,10).translate(0,.5,0);
    group.add(boxMesh(globes,sphere));
  }
  // the stand-ins for a far cell's buildings (drawn only while that cell's own are not)
  for (const [k, list] of city.proxies || []) {
    list.sort((a, b) => (a.x - b.x) || (a.z - b.z));
    const pm = boxMesh(list); pm.name = 'backdrop_proxies@' + G.lod.cells[k].id; pm.renderOrder = -12;
    if (spatial) boundSkyline(pm); else pm.computeBoundingSphere();
    pm.visible = false;
    G.lod.track(pm, k, 'far'); group.add(pm);
  }

  const lights = makeLightPoints(city.points, U, sceneFog);
  if (!island) group.add(makeGround(G, U, sceneFog));
  group.add(...skyline, lights);

  // ---- afterglow at the west end of Meridian: the sun has just gone down behind the far towers,
  // and the damp air down the avenue still holds its light.
  const glow = new THREE.Mesh(
    new THREE.PlaneGeometry(1, 1),
    new THREE.ShaderMaterial({
      name: 'backdrop_glow', uniforms: { uGlow: { value: Number(P.bdglow ?? 0.55) } },
      vertexShader: /* glsl */`varying vec2 vUv; void main() { vUv = uv; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`,
      fragmentShader: /* glsl */`
        uniform float uGlow; varying vec2 vUv;
        void main() {
          vec2 p = (vUv - vec2(0.5, 0.0)) * vec2(2.0, 1.0);
          float a = exp(-p.x * p.x * 4.0) * exp(-p.y * 3.0) * smoothstep(0.0, 0.03, vUv.y) * (1.0 - smoothstep(0.75, 1.0, vUv.y)) * (1.0 - smoothstep(0.7, 1.0, abs(p.x)));
          gl_FragColor = vec4(mix(vec3(1.0, 0.50, 0.20), vec3(1.0, 0.72, 0.46), p.y * 1.5) * a * uGlow, 1.0);
          #include <tonemapping_fragment>
          #include <colorspace_fragment>
        }`,
      transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
    }),
  );
  // (on a level on a river the glow stands over the far shore, beyond the water)
  const sd = G.level.sun.dir, gx = G.level.backdrop?.farShore != null ? G.level.backdrop.farShore + 260 : -1180;
  glow.position.set(gx, 0, (sd[2] / -sd[0]) * -gx * 0.35);
  glow.rotation.y = Math.PI / 2; glow.scale.set(900, 330, 1); glow.position.y = 165;
  glow.name = 'backdrop_glow'; glow.frustumCulled = false; glow.renderOrder = -9;
  if (!island) group.add(glow);

  G.scene.add(group);

  // ---- follow the renderer: fog, environment map, sun ------------------------------------------
  const size = new THREE.Vector2();
  let lastEnv = undefined;
  function sync() {
    const fog = G.scene.fog;
    if (fog && !P.bdfog) {
      U.uFogCol.value.copy(fog.color);
      if (fog.isFogExp2) U.uFog.value.x = fog.density;
      else if (fog.isFog) U.uFog.value.x = 1.0 / Math.max(fog.far, 50);
    }
    const env = G.scene.environment;
    if (env !== lastEnv) {
      lastEnv = env;
      const ok = !!(env && env.isCubeTexture) && P.bdenv !== '0';
      U.uEnv.value = ok ? env : null;
      const w = ok ? (env.image?.width || env.image?.[0]?.width || 256) : 256;
      U.uEnvP.value.set(ok ? 1 : 0, 1, Math.max(0, Math.log2(w) - 0.5));
    }
    U.uEnvP.value.y = U.uEnvP.value.x > 0.5 ? (G.scene.environmentIntensity ?? 1) : 1;
    const sun = G.render?.sun;
    if (sun && sun.isLight) U.uSunCol.value.copy(sun.color).multiplyScalar(sun.intensity / Math.PI);
    if (G.render?.sunDir) U.uSunDir.value.copy(G.render.sunDir);
    if (G.renderer) { G.renderer.getDrawingBufferSize(size); U.uViewH.value = size.y; }
  }
  // Time of day: the distant city's windows, lamps and traffic, and the afterglow behind it.
  {
    const win0 = U.uWinGain.value, light0 = U.uLightGain.value, car0 = U.uCarGain.value.clone(), glow0 = glow.material.uniforms.uGlow.value;
    G.tod?.on((p) => {
      const g = p.glow;
      U.uWinGain.value = win0 * g.skyline; U.uLightGain.value = light0 * g.skylineLamps;
      const k = g.skylineLamps > 0.001 ? g.skylineCars / g.skylineLamps : 0;
      U.uCarGain.value.set(car0.x * k, car0.y * k, car0.z);
      glow.material.uniforms.uGlow.value = glow0 * (p.sky.glow ?? 1); glow.visible = (p.sky.glow ?? 1) > 0.001;
    }, 'backdrop');
  }
  if (P.bdfog) { const v = String(P.bdfog).split(',').map(Number); U.uFog.value.set(v[0] ?? 0.0042, v[1] ?? 200, v[2] ?? 760, v[3] ?? 1.6); }
  sync();

  const tris = (n - globes.length) * 10 + globes.length * (16 * 2 * 9) + 8 + 2;
  return {
    group, island,
    uniforms: U,                       // tune haze / window gain / light gain from outside if needed
    counts: { instances: n, buildings: city.stats.buildings, points: city.points.length, triangles: tris, drawCalls: 3 + skyline.length + Number(upperWalls.length > 0) + Number(globes.length > 0) },
    haze: sceneFog ? 'scene' : 'own',
    update(dt) {
      U.uTime.value = G.time ? G.time.t : U.uTime.value + dt;
      sync();
      island?.update(dt);
    },
  };
}
