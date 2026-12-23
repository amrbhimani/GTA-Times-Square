// Rain: falling streaks in three depth layers, splashes on the road, rings on the puddles and a mist band
// near the ground, all one instanced draw whose motion is a closed-form function of time in the vertex
// shader (nothing per drop on the CPU). Plus the look of a rainy hour (overcast sky, thicker haze, lower
// contrast, cooler grade, more bloom off the lamps at night), the ground's wetness, headlights, and splashes
// on car roofs and pavements near the camera. Everything follows G.weather (src/core/tod.js), which eases.
//
//   Y toggles rain in play; G.weather.set('rain' | 'clear') does the same from anywhere.
import * as THREE from 'three';
import { GLSL_LIGHTS, GLSL_FOG_V, GLSL_QUAD, GLSL_PLIT, quadGeometry, fxMaterial } from './shared.js';
import { installRainRipples } from '../render/wetground.js';

// kinds: 0 near streaks, 1 mid, 2 far, 3 road splashes, 4 ground mist, 5 rings on puddles (fixed in the world)
const COUNTS = [600, 10000, 9000, 2600, 160];
const OVERCAST = '/assets/world/kloofendal_overcast_puresky/kloofendal_overcast_puresky_2k.hdr';

const VERT = /* glsl */`
  attribute vec4 aSeed; attribute vec4 aKind;
  uniform vec3 uGround;   // the street under the camera as a plane: its height there, and its slope along x and z
  float groundAt(vec2 xz) { return uGround.x + dot(uGround.yz, xz - cameraPosition.xz); }
  uniform float uTime; uniform vec3 uWind; uniform float uRain; uniform float uWet; uniform vec3 uFall; uniform float uStreaksOnly;
  varying vec2 vUv; varying vec4 vColor; varying vec4 vMisc; varying vec4 vExtra; varying vec4 vPlane; varying vec3 vWorld; varying vec3 vLit; varying float vFog;
  ${GLSL_LIGHTS} ${GLSL_FOG_V} ${GLSL_QUAD} ${GLSL_PLIT}
  float rh(float n) { return fract(sin(n * 127.1) * 43758.5453); }
  void hideIt() { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vColor = vec4(0.0); vLit = vec3(0.0); vUv = vec2(0.0); vMisc = vec4(0.0); vExtra = vec4(0.0); vPlane = vec4(0.0, 0.0, 0.0, 1e4); vWorld = vec3(0.0); vFog = 0.0; }
  // a world-locked position that wraps round the camera in a square of half-size R
  vec2 wrapXZ(vec2 p, float R) { vec2 d = p - cameraPosition.xz; d -= 2.0 * R * floor(d / (2.0 * R) + 0.5); return cameraPosition.xz + d; }
  void main() {
    float kind = aKind.x;
    vec3 c; float size, alpha, shape = 1.0, orient = 1.0, addMix = 1.0, emis = 0.0, soft = 0.0, erode = 0.0, k = 0.0, R = 1.0, rot = 0.0;
    vec3 axis = vec3(0.0, 1.0, 0.0); vec3 col = vec3(0.78, 0.84, 0.95);
    float dens = kind > 4.5 ? uWet * step(0.02, uRain) * uRain : uRain;
    if (aSeed.w > dens || (uStreaksOnly > 0.5 && kind > 2.5)) { hideIt(); return; }   // (uStreaksOnly: tools/weather.mjs measures the drops alone)
    if (kind < 2.5) {
      // falling drops: near, mid and far layers. Longer streaks further out (more of them blur into one).
      R = kind < 0.5 ? 5.0 : kind < 1.5 ? 15.0 : 42.0;
      float Hh = kind < 0.5 ? 7.0 : kind < 1.5 ? 14.0 : 30.0;
      vec2 xz = wrapXZ(aSeed.xy * 2.0 * R + uFall.xz * uTime, R);
      float y0 = max(groundAt(xz), cameraPosition.y - Hh * 0.3);
      // height above the bottom of the column, falling: uFall.y is negative, so the phase must DECREASE with time
      // (it used to add the fall speed, and every drop rose from the ground into the sky)
      float y = y0 + Hh * fract(aSeed.z + uTime * uFall.y / Hh);
      c = vec3(xz.x, y, xz.y);
      axis = uFall * (kind < 0.5 ? 0.009 : kind < 1.5 ? 0.016 : 0.024);   // the blur of a 1/60 s exposure: short dashes
      size = kind < 0.5 ? 0.0008 : kind < 1.5 ? 0.0012 : 0.002;          // under a pixel: the floor in fxQuad widens them to one and fades them to match
      alpha = kind < 0.5 ? 0.3 : kind < 1.5 ? 0.3 : 0.24;
      float dd = length(xz - cameraPosition.xz);
      alpha *= 1.0 - smoothstep(0.75 * R, R, dd);
      if (kind < 0.5) alpha *= smoothstep(2.0, 3.5, length(c - cameraPosition));   // nothing right in front of the lens (or through the player)
    } else if (kind < 3.5) {
      // a drop hitting the road: a small ring that opens in a fifth of a second, somewhere new every cycle
      float period = 0.45 + 0.3 * aSeed.z, TT = uTime / period + aSeed.z * 7.0, cyc = floor(TT); k = TT - cyc;
      R = 16.0;
      vec2 xz = wrapXZ((aSeed.xy + vec2(rh(cyc + aSeed.x * 91.0), rh(cyc * 1.7 + aSeed.y * 53.0))) * 2.0 * R, R);
      c = vec3(xz.x, groundAt(xz) + 0.014, xz.y);
      orient = 2.0; shape = 3.0; addMix = 0.85; size = mix(0.012, 0.075, sqrt(k)); alpha = (1.0 - k) * 0.55 * step(k, 0.6) * (1.0 - smoothstep(0.7 * R, R, length(xz - cameraPosition.xz)));
      k = clamp(k / 0.6, 0.0, 1.0);
    } else if (kind < 4.5) {
      // the mist band heavy rain throws up off the ground, lit like steam by the lamps and screens
      R = 45.0;
      vec2 xz = wrapXZ(aSeed.xy * 2.0 * R + uWind.xz * uTime * 1.5, R);
      c = vec3(xz.x, groundAt(xz) + 0.35 + 0.9 * aSeed.z, xz.y);
      shape = 0.0; orient = 0.0; addMix = 0.0; emis = -2.0; soft = 1.0; erode = -0.25; size = 3.5 + 3.0 * aSeed.z;
      axis = vec3(1.6, 0.55, 0.0); rot = aSeed.x * 0.3;
      float dd = length(xz - cameraPosition.xz);
      alpha = 0.025 * smoothstep(0.5, 1.0, uRain) * (1.0 - smoothstep(0.6 * R, R, dd)) * smoothstep(3.0, 9.0, dd);
      k = fract(uTime * 0.02 + aSeed.z); col = vec3(0.92, 0.94, 0.97);
    } else {
      // rings on standing water (positions sampled from the puddle field when the level loaded)
      float period = 0.7 + 0.5 * aKind.w, TT = uTime / period + aSeed.z * 13.0, cyc = floor(TT); k = TT - cyc;
      vec2 jit = (vec2(rh(cyc + aSeed.z * 77.0), rh(cyc * 1.3 + aSeed.z * 31.0)) - 0.5) * 0.9;
      c = vec3(aSeed.x + jit.x, aKind.z + 0.006, aSeed.y + jit.y);
      orient = 2.0; shape = 3.0; addMix = 0.7; size = mix(0.02, 0.2, sqrt(k));
      alpha = (1.0 - k) * 0.5 * smoothstep(0.0, 0.15, uWet - aKind.y);
      R = 32.0; if (length(c - cameraPosition) > R) { hideIt(); return; }
      alpha *= 1.0 - smoothstep(0.7 * R, R, length(c - cameraPosition));
    }
    if (alpha < 0.002) { hideIt(); return; }
    if (kind < 2.5) size = max(size, length(c - cameraPosition) * uPixel * 0.75);   // a drop is drawn at the one-pixel floor, not faded below it
    float thin; vec2 q = position.xy;
    vec3 wp = fxQuad(c, size, axis, rot, orient, q, thin);
    vUv = q * 0.5 + 0.5;
    vMisc = vec4(shape, k, aSeed.w, addMix); vExtra = vec4(0.0, soft * size, erode, 0.0); vPlane = vec4(0.0, 0.0, 0.0, 1e4); vWorld = wp;
    if (kind < 2.5 || kind > 2.5 && kind < 3.5 || kind > 4.5) {
      // water lit by the lamps, screens and headlights near it, and by the grey air
      // a drop is a tiny lens: against a dark wall it is next to invisible, crossing a lamp, a screen or a headlight it lights up
      vLit = kind < 2.5 ? uAmbient * 0.9 + vec3(0.03, 0.032, 0.036) + fxLight(c) * 0.42 + uSunCol * 0.004
                       : uAmbient * 1.4 + vec3(0.1, 0.11, 0.12) + fxLight(c) * 0.16 + uSunCol * 0.006;
    } else vLit = fxParticleLit(c, emis);
    vec4 mv = viewMatrix * vec4(wp, 1.0);
    vFog = fxFog(length(mv.xyz));
    vColor = vec4(col, alpha * thin);
    gl_Position = projectionMatrix * mv;
  }
`;

export function makeRain(G, shared, hooks = {}) {
  const W = G.weather; if (!W) return { update() {} };
  // ---- instances -----------------------------------------------------------------------------------
  const rng = G.rng.fork('fx-rain');
  const rings = [];
  // rings on the puddles: sample the puddle field at full wetness (and note how wet it must be for each spot to hold water)
  if (G.mats?.puddleAt && G.surfaceAt && G.params.rain !== 'lite') {
    const u = G.mats.uniforms.uWetness, keep = u.value, Lp = G.level.island?.midtown || G.level.playable || { minX: -150, maxX: 150, minZ: -130, maxZ: 130 };
    // (On the island only Midtown gets them: a ring is drawn within 32 m of the camera, so a fixed number spread over
    // all of Manhattan is never seen, and asking the ground height there indexed every kerb on the island.)
    // (as dense as on Times Square, whatever the size of the level: the city is three times its area)
    const k = Math.min(3.2, Math.max(1, (Lp.maxX - Lp.minX) * (Lp.maxZ - Lp.minZ) / (624 * 634))), want = Math.round(22000 * k);
    for (let i = 0; i < 160000 * k && rings.length < want; i++) {
      const x = Lp.minX + rng() * (Lp.maxX - Lp.minX), z = Lp.minZ + rng() * (Lp.maxZ - Lp.minZ), surf = G.surfaceAt(x, z);
      if (surf !== 'road' && surf !== 'sidewalk' && surf !== 'alley') continue;
      u.value = 1; const d1 = G.mats.puddleAt(x, z); if (d1 < 0.35) continue;
      u.value = 0.75; const d2 = G.mats.puddleAt(x, z);
      // the wetness at which this spot fills: 1 if only at full wetness, lower if it is a deep hollow
      rings.push(x, z, d2 > 0.3 ? 0.6 : 0.85, G.groundY(x, z));
    }
    u.value = keep;
  }
  const nRings = rings.length / 4, total = COUNTS.reduce((a, b) => a + b, 0) + nRings;
  const seed = new Float32Array(total * 4), kind = new Float32Array(total * 4);
  let n = 0;
  COUNTS.forEach((cnt, kd) => { for (let i = 0; i < cnt; i++, n++) { seed.set([rng(), rng(), rng(), (i + rng()) / cnt], n * 4); kind.set([kd, 0, 0, rng()], n * 4); } });
  for (let i = 0; i < nRings; i++, n++) { seed.set([rings[i * 4], rings[i * 4 + 1], rng(), (i + rng()) / nRings], n * 4); kind.set([5, rings[i * 4 + 2], rings[i * 4 + 3], rng()], n * 4); }
  const qg = quadGeometry(), geo = new THREE.InstancedBufferGeometry();
  geo.index = qg.index; geo.setAttribute('position', qg.attributes.position);
  geo.setAttribute('aSeed', new THREE.InstancedBufferAttribute(seed, 4)); geo.setAttribute('aKind', new THREE.InstancedBufferAttribute(kind, 4));
  geo.instanceCount = total;
  const uStreaksOnly = { value: 0 }, uRain = { value: 0 }, uWet = { value: 0 }, uFall = { value: new THREE.Vector3(0.6, -8.5, 0.3) }, uGround = { value: new THREE.Vector3() };
  const mat = fxMaterial({ ...shared.uniforms, uRain, uWet, uFall, uGround, uStreaksOnly }, VERT);
  const ripples = installRainRipples(G);   // rings in the puddles' own mirror (the road material, patched)
  const mesh = new THREE.Mesh(geo, mat); mesh.name = 'fx_rain'; mesh.frustumCulled = false; mesh.renderOrder = 20; mesh.visible = false;
  mesh.layers.set(0);
  G.render?.setPassMask?.(mesh, { mirror: false, shadow: false });   // falling rain is not mirrored in the road (the rings and splashes lie on it)

  // ---- the look of a rainy hour --------------------------------------------------------------------
  // Blended every frame from the hour's own preset toward its rain version by G.weather.rain. By day an overcast
  // sky image is crossfaded over the hour's own sky on the dome (core/sky.js overlay) as the rain eases in and out.
  // Golden hour keeps some of itself: the cloud lets a band of the low gold sky through at the horizon, the sun
  // still breaks under it (warm, lower, softer) and lays long streaks on the wet road toward it.
  const R = G.render, P = R?.post, sun = R?.cascades;
  let lastK = -1, lastTod = '', overcast = null;
  if (R?.sky?.load) R.sky.load(OVERCAST).then((e) => { overcast = e; lastK = -1; }).catch((e) => console.warn('[rain] overcast sky: ' + (e && e.message)));
  const lerp = (a, b, t) => a + (b - a) * t, ss = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
  function applyLook(k) {
    const p = G.tod.cur, w = G.tod.weights;
    if (!p || !P?.setLook) return;
    // each hour takes rain in its own way: a value for night, sunset and day, by how much of each this hour is
    const by = (night, gold, day) => night * (w.night ?? 0) + gold * (w.sunset ?? 0) + day * (w.midday ?? 0);
    const b = p.post, t = k, tk = by(0.8, 0.35, 0.8);
    const rainLook = p.rainLook;
    const tone = b.tone.map((v, i) => lerp(v, [0.94, 1.0, 1.1, 0.97, 1.0, 1.04][i], t * tk));
    P.setLook({ ...b, exposure: b.exposure * lerp(1, rainLook?.exposure ?? by(1.0, 1.12, 1.08), t), bloom: b.bloom * lerp(1, rainLook?.bloom ?? by(1.6, 1.25, 1.25), t), bloomThresh: b.bloomThresh * lerp(1, by(0.82, 0.95, 0.95), t),
      contrast: lerp(b.contrast, 1.0 + (b.contrast - 1) * by(0.55, 0.8, 0.55), t), sat: lerp(b.sat, b.sat * by(0.82, 0.95, 0.82), t), rays: b.rays * (1 - t * by(0.9, 0.55, 0.9)), vignette: b.vignette, tone });
    if (G.scene.fog) G.scene.fog.density = p.fog.density * lerp(1, rainLook?.fog ?? by(2.1, 1.35, 2.6), t);
    const I = p.sun.intensity, wetSun = by(I * 0.5, Math.min(I * 0.3, 10), Math.min(I * 0.12, 1.3));
    if (sun?.setLight) sun.setLight(p.sun.color, lerp(I, wetSun, t));
    G.scene.environmentIntensity = (p.sky.env ?? 1) * lerp(1, by(1, 0.8, 0.8), t);
    if (R.sky?.uniforms?.uSat) { R.sky.uniforms.uSat.value = p.sky.sat ?? 1; R.sky.uniforms.uCon.value = p.sky.contrast ?? 1; }
    if (R.sky?.overlay) {
      if ((!rainLook && w.night === 1) || !overcast) R.sky.overlay(null, 0, 0);
      else R.sky.overlay(overcast, R.skyAzimuth, ss(0.05, 0.95, t) * (rainLook?.skyMix ?? by(0, .72, 1)), rainLook?.skyGain ?? by(.75, .8, .45));
    }
    if (R.renderer) R.renderer.toneMappingExposure = P.exposure;
  }
  G.tod?.on(() => { lastK = -1; }, 'rain look');   // a new hour: blend again from its own preset (render.setTod ran first)

  // ---- per frame -------------------------------------------------------------------------------------
  let roofT = 0; const _v = new THREE.Vector3();
  function update(dt) {
    if (G.input?.pressed?.('KeyY')) W.toggle();
    const rain = W.rain, wet = W.wet;
    if (ripples) ripples.value = rain;
    uRain.value = rain; uWet.value = Math.max(wet, G.tod?.cur?.wetness ?? 0);
    mesh.visible = rain > 0.003;
    { const c = G.camera.position, e = 8; uGround.value.set(G.gradeY(c.x, c.z), (G.gradeY(c.x + e, c.z) - G.gradeY(c.x - e, c.z)) / (2 * e), (G.gradeY(c.x, c.z + e) - G.gradeY(c.x, c.z - e)) / (2 * e)); }
    uFall.value.set(0.22, -8.5, 0.12);   // straight down: a lean of under two degrees, the same for every layer
    // the ground: as wet as the hour or the weather makes it (?wet= still overrides)
    if (G.mats?.uniforms?.uWetness && G.params.wet === undefined) G.mats.uniforms.uWetness.value = Math.max(G.tod?.cur?.wetness ?? 0, wet);
    // headlights on in the rain, whatever the hour
    if (G.tod?.cur) G.tod.cur.headlights = G.tod.lampsOn();
    // look
    const kq = Math.round(rain * 200) / 200;
    if (kq !== lastK || G.tod.name !== lastTod) { lastK = kq; lastTod = G.tod.name; applyLook(kq); }
    // splashes the GPU field cannot draw: on car roofs and bonnets, and on the raised pavement, near the camera
    if (rain > 0.05 && hooks.splash) {
      roofT += dt * rain * 26;
      const cam = G.camera.position;
      while (roofT > 1) {
        roofT -= 1;
        const a = rng() * 6.283, d = 1.5 + 13 * Math.sqrt(rng()), x = cam.x + Math.cos(a) * d, z = cam.z + Math.sin(a) * d;
        let y = G.groundY ? G.groundY(x, z) : 0, onCar = false;
        for (const v of G.vehicles?.list || []) {
          if (!v.pos || Math.abs(v.pos.x - x) > 3 || Math.abs(v.pos.z - z) > 3) continue;
          const h = v.heading || 0, s = Math.sin(h), cc = Math.cos(h), dx = x - v.pos.x, dz = z - v.pos.z, dm = v.dims || { length: 4.6, width: 1.8, height: 1.4 };
          if (Math.abs(dx * s + dz * cc) < dm.length * 0.32 && Math.abs(dx * cc - dz * s) < dm.width * 0.42) { y = v.pos.y + dm.height; onCar = true; break; }
        }
        if (onCar || y > 0.05) hooks.splash(_v.set(x, y, z), onCar);
      }
    }
  }
  return { mesh, update, rings: nRings, instances: total };
}
