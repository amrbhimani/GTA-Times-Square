// Ambient weather for "just after rain": steam, alley mist, drips and a little leftover drizzle.
// Every instance moves by a closed-form function of time in the vertex shader, so the whole
// level's weather is one static buffer and one draw call: no per-frame CPU work, nothing to
// pre-warm, and the picture at time t is the same on every run.
import * as THREE from 'three';
import { GLSL_LIGHTS, GLSL_FOG_V, GLSL_QUAD, GLSL_PLIT, quadGeometry, fxMaterial } from './shared.js';

export const T = { STEAM: 0, MIST: 1, DROP: 2, RING: 3, CROWN: 4, DRIZZLE: 5, CONE: 6, GUTTER: 7 };
const OUT = 24;

const VERT = /* glsl */`
  attribute vec4 aOrigin; attribute vec4 aMotion; attribute vec4 aTime; attribute vec4 aColor; attribute vec4 aParam; attribute vec4 aPlane;
  uniform float uTime; uniform vec3 uWind;
  varying vec2 vUv; varying vec4 vColor; varying vec4 vMisc; varying vec4 vExtra; varying vec4 vPlane; varying vec3 vWorld; varying vec3 vLit; varying float vFog;
  ${GLSL_LIGHTS} ${GLSL_FOG_V} ${GLSL_QUAD} ${GLSL_PLIT}
  float hash1(float n) { return fract(sin(n * 127.1) * 43758.5453); }
  void main() {
    float type = aTime.z, seed = aTime.w, period = aTime.y;
    float TT = uTime + aTime.x;
    float cyc = floor(TT / period);
    float t = TT - cyc * period;
    float k = t / period;
    float h1 = hash1(seed * 91.7 + cyc * 1.37), h2 = hash1(seed * 53.3 + cyc * 2.11);
    vec3 c = aOrigin.xyz; float size = aOrigin.w; vec3 axis = vec3(1.0, 1.0, 0.0); float rot = 0.0;
    float shape = 0.0, orient = 0.0, alpha = aColor.a, addMix = 0.0, erode = 0.3, soft = 0.0, maxDist = 140.0, nearK = 1.2, emis = 0.0;
    float floorY = aParam.w;
    if (type < 0.5) {                                   // steam puff
      float tau = 0.8;
      float te = uTime - t;                                             // when this parcel left the vent
      float ph = floor(aOrigin.x * 0.5) * 1.7 + floor(aOrigin.z * 0.5) * 2.3;   // one phase per vent
      float ang = h1 * 6.2832; vec3 lat = vec3(cos(ang), 0.0, sin(ang)) * aParam.x * (0.3 + 0.7 * h2);
      vec3 jet = (aMotion.xyz + lat * 0.45) * tau * (1.0 - exp(-t / tau));
      float gust = 0.75 + 0.5 * sin(te * 0.37 + ph);
      vec3 drift = uWind * (t * (0.25 + 0.75 * k)) * gust;
      // The eddy field. Every parcel keeps the eddy it left the vent in, and parcels that left
      // together share it, so the column snakes and breaks into separate small billows instead
      // of filling a cone.
      float a1 = 2.2 * sin(te * 0.83 + ph) + 1.4 * sin(te * 2.1 + ph * 2.7);
      float reach = aParam.y * (0.5 + 1.7 * k) * k;
      vec3 eddy = vec3(cos(a1), 0.0, sin(a1)) * reach + vec3(sin(te * 3.2 + ph + t * 1.3), 0.0, cos(te * 2.3 + ph + t * 1.1)) * (0.35 * reach);
      vec3 wob = vec3(sin(t * 1.3 + seed * 20.0), 0.25 * sin(t * 0.9 + seed * 7.0), cos(t * 1.1 + seed * 31.0)) * (aParam.y * 0.3 * k);
      c += jet + vec3(0.0, aParam.z * t, 0.0) + drift + eddy + wob;
      size = mix(aOrigin.w, aMotion.w, pow(k, 0.7)) * (0.75 + 0.5 * h2);
      axis = vec3(1.0 - 0.15 * k, 1.0 + 0.9 * k, 0.0);                  // stretches as it rises
      float bb = sin(te * 1.3 + ph) * sin(te * 0.37 + ph * 0.6) + 0.4 * sin(te * 3.1 + ph * 1.9);
      float breath = 0.4 + 0.6 * smoothstep(-0.45, 0.4, bb);            // the vent puffs: gaps between billows
      alpha *= smoothstep(0.0, 0.03, k) * pow(1.0 - k, 1.3) * breath;
      rot = (h1 - 0.5) * 0.9 + t * 0.1 * (h2 - 0.5);
      erode = mix(0.3, 1.05, pow(k, 0.8)); soft = 0.3; emis = -2.0;    // thins to wisps; lit as vapour, in the colour of the lamps near it
      nearK = 3.2;                                                     // a plume thins out as the camera drives into it, never a wall of fog
    } else if (type < 1.5) {                            // ground mist
      c += aMotion.xyz * (t - period * 0.5);
      c.y += sin(TT * 0.21 + seed * 9.0) * aParam.y;
      axis = vec3(aParam.x, 1.0, 0.0);
      alpha *= sin(k * 3.14159); erode = -aParam.z; soft = 1.0; nearK = 2.5; maxDist = 110.0;
    } else if (type < 2.5) {                            // falling drop
      float g = aParam.x; float tf = sqrt(2.0 * (aOrigin.y - floorY) / g);
      c.y -= 0.5 * g * t * t;
      float v = g * t;
      orient = 1.0; axis = vec3(0.0, -1.0, 0.0) * max(v * 0.007, 0.01);
      shape = 1.0; addMix = 1.0; alpha *= step(t, tf) * step(aParam.y, h1); maxDist = 40.0;
    } else if (type < 3.5) {                            // splash ring where the drop lands
      float g = aParam.x; float tf = sqrt(2.0 * (aOrigin.y - floorY) / g);
      float tt = (t - tf) / 0.5;
      c.y = floorY + 0.008; size = mix(0.012, aMotion.w, sqrt(clamp(tt, 0.0, 1.0)));
      orient = 2.0; axis = vec3(0.0, 1.0, 0.0); shape = 3.0; addMix = 0.75;
      alpha *= step(0.0, tt) * step(tt, 1.0) * (1.0 - tt) * step(aParam.y, h1); k = clamp(tt, 0.0, 1.0); maxDist = 30.0;
    } else if (type < 4.5) {                            // crown droplets thrown up by the drop
      float g = aParam.x; float tf = sqrt(2.0 * (aOrigin.y - floorY) / g);
      float tt = t - tf; float dur = 2.0 * aMotion.y / 9.8;
      vec3 vel = aMotion.xyz + vec3(0.0, -9.8 * tt, 0.0);
      c = vec3(aOrigin.x, floorY + 0.01, aOrigin.z) + aMotion.xyz * tt + vec3(0.0, -4.9 * tt * tt, 0.0);
      orient = 1.0; axis = vel * 0.014; shape = 1.0; addMix = 1.0;
      alpha *= step(0.0, tt) * step(tt, dur) * step(aParam.y, h1); maxDist = 25.0;
    } else if (type < 5.5) {                            // drizzle streak under a lamp
      c += aMotion.xyz * t;
      orient = 1.0; axis = normalize(aMotion.xyz) * aParam.x; shape = 1.0; addMix = 1.0;
      float gust = smoothstep(0.35, 0.8, 0.5 + 0.5 * sin(uTime * 0.13 + aParam.y * 6.2832));
      alpha *= gust * smoothstep(0.0, 0.08, k) * (1.0 - smoothstep(0.9, 1.0, k)) * step(0.3, h1); maxDist = 70.0;
    } else if (type < 6.5) {                            // the shaft of lit air under a lamp (aOrigin = the lamp, aMotion = its reach)
      c = aOrigin.xyz + aMotion.xyz * 0.5;
      orient = 1.0; axis = aMotion.xyz * 0.5; shape = 5.0; addMix = 1.0; erode = aParam.x; emis = 1.0; maxDist = aParam.y;
      alpha *= 1.0 - smoothstep(0.8, 0.975, abs(dot(normalize(aMotion.xyz), normalize(cameraPosition - c))));
    } else {                                            // water creeping along the gutter: a glint that slides toward the drain
      c += aMotion.xyz * (t - period * 0.5);
      c.y = floorY + 0.012;
      orient = 1.0; axis = normalize(aMotion.xyz) * aParam.x; shape = 1.0; addMix = 1.0;
      alpha *= sin(k * 3.14159) * (0.55 + 0.45 * sin(TT * 2.3 + seed * 50.0)); maxDist = 26.0;
    }
    float camDist = length(cameraPosition - c);
    if (alpha <= 0.0005 || camDist > maxDist) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vColor = vec4(0.0); vFog = 0.0; vLit = vec3(0.0); vUv = vec2(0.0); vMisc = vec4(0.0); vExtra = vec4(0.0); vPlane = vec4(0.0); vWorld = vec3(0.0); return; }
    alpha *= 1.0 - smoothstep(maxDist * 0.75, maxDist, camDist);
    vec2 q = position.xy; float thin;
    vec3 wp = fxQuad(c, size, axis, rot, orient, q, thin);
    vUv = q * 0.5 + 0.5;
    vMisc = vec4(shape, k, seed, addMix); vExtra = vec4(0.0, soft * size, erode, floorY); vPlane = aPlane; vWorld = wp;
    vLit = fxParticleLit(mix(c, wp, 0.5), emis);
    vec4 mv = viewMatrix * vec4(wp, 1.0);
    vFog = fxFog(length(mv.xyz));
    float nearFade = shape < 0.5 ? smoothstep(0.2, 0.4 + size * nearK, camDist) : 1.0;
    vColor = vec4(aColor.rgb, alpha * thin * nearFade);
    gl_Position = projectionMatrix * mv;
  }
`;

export function makeAmbient(G, shared, capacity = 8192, opts = {}) {
  const out = new Float32Array(capacity * OUT), baseA = new Float32Array(capacity);
  let count = 0, dirty = false;
  const geo = quadGeometry();
  const ib = new THREE.InstancedInterleavedBuffer(out, OUT, 1);
  ['aOrigin', 'aMotion', 'aTime', 'aColor', 'aParam', 'aPlane'].forEach((n, i) => geo.setAttribute(n, new THREE.InterleavedBufferAttribute(ib, 4, i * 4)));
  geo.instanceCount = 0;
  const mesh = new THREE.Mesh(geo, fxMaterial(shared.uniforms, VERT));
  mesh.name = 'fx_ambient'; mesh.frustumCulled = false; mesh.renderOrder = 19; mesh.visible = false;
  const rng = G.rng.fork('fx-ambient');

  function put(type, x, y, z, s0, vx, vy, vz, s1, phase, period, seed, r, g, b, a, p0, p1, p2, floorY, plane) {
    if (count >= capacity || !Number.isFinite(x + y + z)) return -1;
    const p = count * OUT; count++;
    out[p] = x; out[p + 1] = y; out[p + 2] = z; out[p + 3] = s0;
    out[p + 4] = vx; out[p + 5] = vy; out[p + 6] = vz; out[p + 7] = s1;
    out[p + 8] = phase; out[p + 9] = period; out[p + 10] = type; out[p + 11] = seed;
    out[p + 12] = r; out[p + 13] = g; out[p + 14] = b; out[p + 15] = a; baseA[count - 1] = a;
    out[p + 16] = p0; out[p + 17] = p1; out[p + 18] = p2; out[p + 19] = floorY;
    if (plane) { out[p + 20] = plane[0]; out[p + 21] = plane[1]; out[p + 22] = plane[2]; out[p + 23] = plane[3]; }
    else { out[p + 20] = 0; out[p + 21] = 0; out[p + 22] = 0; out[p + 23] = 1e4; }
    dirty = true;
    return p;
  }

  // A vent or a leaking manhole. strength 0.3 (wisp) .. 1.5 (a proper plume).
  function steamVent(x, y, z, o = {}) {
    const strength = o.strength ?? 1, n = Math.max(4, Math.round((o.puffs ?? 34) * Math.min(1.4, 0.6 + 0.4 * strength)));
    const life = (o.life ?? 5.2) * (0.9 + 0.2 * rng()), up = o.up ?? 1.1 * Math.sqrt(strength);
    const dir = o.dir || [0, 1, 0], floorY = o.floorY ?? (G.groundY ? G.groundY(x, z) : 0);
    const radius = o.radius ?? 0.22, from = count;
    for (let i = 0; i < n; i++) {
      const a = rng() * Math.PI * 2, rr = Math.sqrt(rng()) * radius;
      put(T.STEAM, x + Math.cos(a) * rr, y + 0.02, z + Math.sin(a) * rr, (o.size0 ?? 0.2) * 0.7 * (0.8 + 0.5 * rng()),
        dir[0] * up, dir[1] * up * (0.8 + 0.4 * rng()), dir[2] * up, (o.size1 ?? 1.3) * 0.56 * Math.sqrt(strength) * (0.8 + 0.5 * rng()),
        (i + rng() * 0.8) / n * life, life, rng(), 0.92, 0.94, 0.97, (o.alpha ?? 1.0) * 0.95 * (0.7 + 0.5 * rng()),
        o.spread ?? 0.35, o.wobble ?? 0.35, (o.rise ?? 0.42) * (0.7 + 0.6 * rng()), floorY, o.plane);
    }
    const range = [from, count];
    if (o.on === false) fade(range, 0);
    return range;
  }
  // scale the opacity of a range of instances (a plume switched on or off): 1 = as placed
  function fade(range, k) {
    if (!range) return;
    for (let i = range[0]; i < range[1]; i++) out[i * OUT + 15] = baseA[i] * k;
    dirty = true;
  }

  // Thin mist lying in a rectangle of ground (an alley): density in puffs per square metre.
  function mist(minX, maxX, minZ, maxZ, o = {}) {
    const area = (maxX - minX) * (maxZ - minZ), n = Math.min(400, Math.round(area * (o.density ?? 0.09)));
    const alongZ = (maxZ - minZ) > (maxX - minX);
    for (let i = 0; i < n; i++) {
      const x = minX + rng() * (maxX - minX), z = minZ + rng() * (maxZ - minZ);
      const floorY = o.floorY ?? (G.groundY ? G.groundY(x, z) : 0);
      const size = (o.size ?? 0.75) * (0.7 + 0.7 * rng()), sp = (0.05 + 0.1 * rng()) * (rng() < 0.5 ? -1 : 1);
      const period = 26 + 30 * rng();
      put(T.MIST, x, floorY + size * (0.45 + 0.5 * rng()), z, size, alongZ ? 0.01 : sp, 0, alongZ ? sp : 0.01, size,
        rng() * period, period, rng(), 0.8, 0.82, 0.88, (o.alpha ?? 0.085) * (0.6 + 0.8 * rng()),
        2.2 + 2.2 * rng(), 0.06, 0.2 + 0.25 * rng(), floorY, null);
    }
  }

  // Water dripping off an edge at height y onto the ground below.
  function drip(x, y, z, o = {}) {
    const floorY = o.floorY ?? (G.groundY ? G.groundY(x, z) : 0);
    if (!(y > floorY + 0.3)) return;
    const seed = rng(), period = o.period ?? (0.9 + 2.6 * rng()), phase = rng() * period, g = 9.8, skip = o.skip ?? 0.3;
    put(T.DROP, x, y, z, 0.004, 0, 0, 0, 0, phase, period, seed, 0.85, 0.9, 1.0, 0.45, g, skip, 0, floorY, null);
    put(T.RING, x, y, z, 0.01, 0, 0, 0, 0.05 + 0.04 * rng(), phase, period, seed, 0.85, 0.9, 1.0, 0.55, g, skip, 0, floorY, null);
    for (let i = 0; i < 2; i++) {
      const a = rng() * Math.PI * 2, sp = 0.25 + 0.4 * rng();
      put(T.CROWN, x, y, z, 0.0035, Math.cos(a) * sp, 0.7 + 0.7 * rng(), Math.sin(a) * sp, 0, phase, period, seed, 0.85, 0.9, 1.0, 0.6, g, skip, 0, floorY, null);
    }
  }

  // The last of the rain, visible only where a lamp lights it: a few streaks under (x, y, z).
  function drizzle(x, y, z, o = {}) {
    const n = o.count ?? 14, radius = o.radius ?? 3.2, gustSeed = rng();
    const wind = shared.uniforms.uWind.value;
    for (let i = 0; i < n; i++) {
      const a = rng() * Math.PI * 2, rr = Math.sqrt(rng()) * radius;
      const px = x + Math.cos(a) * rr, pz = z + Math.sin(a) * rr;
      const floorY = o.floorY ?? (G.groundY ? G.groundY(px, pz) : 0);
      const top = y + 0.6 - rng() * 1.5, speed = 6.5 + 2.5 * rng(), period = (top - floorY) / speed;
      if (!(period > 0.1)) continue;
      put(T.DRIZZLE, px, top, pz, 0.0028, wind.x * 1.6, -speed, wind.z * 1.6, 0, rng() * period, period, rng(),
        0.8, 0.86, 1.0, (o.alpha ?? 0.22) * (0.5 + rng()), 0.1 + 0.08 * rng(), gustSeed, 0, floorY, null);
    }
  }

  // The air under a lamp: a faint shaft from (x, y, z) along `dir` for `length` metres, `width`
  // metres across at the far end, in the lamp's colour (linear r, g, b, already scaled to taste).
  function cone(x, y, z, dir, length, width, r, g, b, o = {}) {
    const dl = Math.hypot(dir[0], dir[1], dir[2]) || 1, k = length / dl;
    put(T.CONE, x, y, z, width * 0.5, dir[0] * k, dir[1] * k, dir[2] * k, 0, 0, 1, rng(), r, g, b, o.alpha ?? 1, o.neck ?? 0.08, o.maxDist ?? 130, 0, 0, null);
  }

  // A ring that opens now and then at one spot on standing water: the last drops off a wire or a branch.
  function puddleRing(x, z, o = {}) {
    const floorY = o.floorY ?? (G.groundY ? G.groundY(x, z) : 0), period = o.period ?? (2.2 + 5 * rng());
    put(T.RING, x, floorY, z, 0.01, 0, 0, 0, o.size ?? (0.06 + 0.1 * rng()), rng() * period, period, rng(), 0.85, 0.9, 1.0, o.alpha ?? 0.5, 9.8, o.skip ?? 0.35, 0, floorY, null);
  }

  // Water still draining along a kerb: glints sliding from (x0, z0) toward (x1, z1), the drain.
  function gutter(x0, z0, x1, z1, o = {}) {
    const len = Math.hypot(x1 - x0, z1 - z0); if (!(len > 0.5)) return;
    const n = Math.min(40, Math.max(2, Math.round(len * (o.density ?? 1.2)))), ux = (x1 - x0) / len, uz = (z1 - z0) / len;
    for (let i = 0; i < n; i++) {
      const f = rng(), speed = 0.25 + 0.35 * rng(), period = 2.5 + 3 * rng(), side = (rng() - 0.5) * (o.width ?? 0.16);
      const gx = x0 + ux * len * f - uz * side, gz = z0 + uz * len * f + ux * side, floorY = o.floorY ?? (G.gradeY ? G.gradeY(gx, gz) : 0);   // (in the gutter: road level)
      put(T.GUTTER, gx, floorY, gz, 0.004 + 0.004 * rng(), ux * speed, 0, uz * speed, 0,
        rng() * period, period, rng(), 0.8, 0.86, 0.96, (o.alpha ?? 0.5) * (0.5 + rng()), 0.05 + 0.09 * rng(), 0, 0, floorY, null);
    }
  }

  function update() {
    if (dirty) { dirty = false; geo.instanceCount = count; ib.needsUpdate = true; }
    mesh.visible = count > 0 && (shown || opts.always === true);
  }
  // time of day: the mist, drips and last drizzle belong to wet weather; a dry midday has none
  // (opts.always: a buffer that is shown at every hour, such as the steam stacks' plumes)
  let shown = true;
  G.tod?.on((p) => { shown = (p.mist ?? 1) > 0.01; }, 'fx weather');
  return { mesh, steamVent, fade, mist, drip, drizzle, cone, puddleRing, gutter, update, get count() { return count; } };
}
