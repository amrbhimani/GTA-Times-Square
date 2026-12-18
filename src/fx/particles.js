// Simulated particle pool: one instanced draw call, fixed memory, nothing allocated per frame.
// Each particle is a row of floats in `S`; update() steps them and writes one interleaved
// instance buffer. Blending is premultiplied, so smoke (alpha) and sparks (additive) share the call.
import * as THREE from 'three';
import { GLSL_LIGHTS, GLSL_FOG_V, GLSL_QUAD, GLSL_PLIT, quadGeometry, fxMaterial } from './shared.js';

// field offsets in the state row
export const F = {
  PX: 0, PY: 1, PZ: 2, VX: 3, VY: 4, VZ: 5, AGE: 6, LIFE: 7, S0: 8, S1: 9, DRAG: 10, GRAV: 11, ROT: 12, ROTV: 13,
  R: 14, G: 15, B: 16, A: 17, CODE: 18, ADD: 19, EMIS: 20, SOFT: 21, ER0: 22, ER1: 23, FLOOR: 24, BOUNCE: 25,
  FADEIN: 26, STRETCH: 27, SEED: 28, PNX: 29, PNY: 30, PNZ: 31, PND: 32, WINDK: 33, COOL: 34, AX: 35, AY: 36, AZ: 37,
  SPOW: 38, AOUT: 39, GLINT: 40, WOB: 41,
};
const STRIDE = 42, OUT = 24;
export const SHAPE = { PUFF: 0, DOT: 1, STAR: 2, RING: 3, CHIP: 4, BEAM: 5, JET: 6 };
export const ORIENT = { FACE: 0, STRETCH: 1, PLANE: 2 };

const VERT = /* glsl */`
  attribute vec4 iPosSize; attribute vec4 iAxis; attribute vec4 iColor; attribute vec4 iMisc; attribute vec4 iPlane; attribute vec4 iExtra;
  varying vec2 vUv; varying vec4 vColor; varying vec4 vMisc; varying vec4 vExtra; varying vec4 vPlane; varying vec3 vWorld; varying vec3 vLit; varying float vFog;
  ${GLSL_LIGHTS} ${GLSL_FOG_V} ${GLSL_QUAD} ${GLSL_PLIT}
  void main() {
    float orient = floor(iMisc.x / 8.0 + 0.01); float shape = iMisc.x - orient * 8.0;
    vec2 q = position.xy; float thin;
    vec3 wp = fxQuad(iPosSize.xyz, iPosSize.w, iAxis.xyz, iAxis.w, orient, q, thin);
    if (shape > 4.5 && shape < 5.5) {                                    // a shaft of light: gone when looked at end-on, and at a distance
      vec3 tc = cameraPosition - iPosSize.xyz; float dc = length(tc);
      thin = (1.0 - smoothstep(0.78, 0.97, abs(dot(normalize(iAxis.xyz), tc / dc)))) * (1.0 - smoothstep(45.0, 70.0, dc));
    }
    vUv = q * 0.5 + 0.5;
    vMisc = vec4(shape, iMisc.y, iMisc.z, iMisc.w); vExtra = iExtra; vPlane = iPlane; vWorld = wp;
    vLit = fxParticleLit(mix(iPosSize.xyz, wp, 0.5), iExtra.x);
    vec4 mv = viewMatrix * vec4(wp, 1.0);
    float dist = length(mv.xyz);
    vFog = fxFog(dist);
    float nearFade = shape < 0.5 ? smoothstep(0.15, 0.3 + iPosSize.w * 1.2, length(cameraPosition - iPosSize.xyz)) : 1.0;
    vColor = vec4(iColor.rgb, iColor.a * thin * nearFade);
    gl_Position = projectionMatrix * mv;
  }
`;

export function makeParticles(G, shared, capacity = 3072) {
  const S = new Float32Array(capacity * STRIDE);
  const out = new Float32Array(capacity * OUT);
  let count = 0;

  const geo = quadGeometry();
  const ib = new THREE.InstancedInterleavedBuffer(out, OUT, 1);
  ib.setUsage(THREE.DynamicDrawUsage);
  ['iPosSize', 'iAxis', 'iColor', 'iMisc', 'iPlane', 'iExtra'].forEach((n, i) => geo.setAttribute(n, new THREE.InterleavedBufferAttribute(ib, 4, i * 4)));
  geo.instanceCount = 0;
  const mat = fxMaterial(shared.uniforms, VERT);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'fx_particles'; mesh.frustumCulled = false; mesh.renderOrder = 20; mesh.visible = false;
  mesh.castShadow = false; mesh.receiveShadow = false;

  // Add one particle; returns its row offset in S (or -1 when the pool is full or the input is bad).
  function add(x, y, z, vx, vy, vz, life, s0, s1, r, g, b, a, shape, orient) {
    if (count >= capacity || !(life > 0) || !Number.isFinite(x + y + z + vx + vy + vz + s0 + s1)) return -1;
    const o = count * STRIDE; count++;
    S[o] = x; S[o + 1] = y; S[o + 2] = z; S[o + 3] = vx; S[o + 4] = vy; S[o + 5] = vz;
    S[o + F.AGE] = 0; S[o + F.LIFE] = life; S[o + F.S0] = s0; S[o + F.S1] = s1; S[o + F.DRAG] = 0; S[o + F.GRAV] = 0;
    S[o + F.ROT] = 0; S[o + F.ROTV] = 0; S[o + F.R] = r; S[o + F.G] = g; S[o + F.B] = b; S[o + F.A] = a;
    S[o + F.CODE] = shape + 8 * (orient || 0); S[o + F.ADD] = 0; S[o + F.EMIS] = 0; S[o + F.SOFT] = 0;
    S[o + F.ER0] = 0.1; S[o + F.ER1] = 0.75; S[o + F.FLOOR] = -1e4; S[o + F.BOUNCE] = -1; S[o + F.FADEIN] = 0.001;
    S[o + F.STRETCH] = 0.02; S[o + F.SEED] = 0; S[o + F.PNX] = 0; S[o + F.PNY] = 0; S[o + F.PNZ] = 0; S[o + F.PND] = 1e4;
    S[o + F.WINDK] = 0; S[o + F.COOL] = 0; S[o + F.AX] = 1; S[o + F.AY] = 1; S[o + F.AZ] = 0; S[o + F.SPOW] = 0.5; S[o + F.AOUT] = 1;
    S[o + F.GLINT] = 0; S[o + F.WOB] = 0;
    return o;
  }

  function update(dt) {
    const wind = shared.uniforms.uWind.value, wx = wind.x, wz = wind.z;
    let i = 0;
    while (i < count) {
      const o = i * STRIDE;
      let age = S[o + F.AGE] + dt; const life = S[o + F.LIFE];
      if (age >= life) {                                   // dead: move the last row into this slot
        count--;
        if (i !== count) S.copyWithin(o, count * STRIDE, count * STRIDE + STRIDE);
        continue;
      }
      S[o + F.AGE] = age;
      const p = i * OUT;
      if (age < 0) { out[p + 11] = 0; out[p + 3] = 0; out[p + 12] = 0; i++; continue; }       // waiting for its delay
      const k = age / life;
      let vx = S[o + 3], vy = S[o + 4], vz = S[o + 5];
      const drag = S[o + F.DRAG];
      if (drag > 0) { const f = Math.exp(-drag * dt); vx *= f; vy *= f; vz *= f; }
      vy -= S[o + F.GRAV] * dt;
      const wk = S[o + F.WINDK];
      if (wk > 0) { const f = Math.min(1, wk * dt); vx += (wx - vx) * f; vz += (wz - vz) * f; }
      const wob = S[o + F.WOB];
      if (wob > 0) { const ph = age * 1.9 + S[o + F.SEED] * 40; vx += Math.sin(ph) * wob * dt; vz += Math.cos(ph * 1.3) * wob * dt; }   // eddies: the column meanders
      let x = S[o] + vx * dt, y = S[o + 1] + vy * dt, z = S[o + 2] + vz * dt;
      const bounce = S[o + F.BOUNCE], floor = S[o + F.FLOOR];
      if (bounce >= 0 && y < floor + 0.006 && vy < 0) {
        y = floor + 0.006;
        if (bounce === 0) { S[o + F.AGE] = life; }           // dies on the ground next step
        else if (vy < -0.5) { vy = -vy * bounce; vx *= 0.62; vz *= 0.62; }
        else { vy = 0; vx *= 0.8; vz *= 0.8; }
      }
      S[o] = x; S[o + 1] = y; S[o + 2] = z; S[o + 3] = vx; S[o + 4] = vy; S[o + 5] = vz;
      const sp = S[o + F.SPOW];
      const ks = sp === 0.5 ? Math.sqrt(k) : sp === 1 ? k : Math.pow(k, sp);
      const size = S[o + F.S0] + (S[o + F.S1] - S[o + F.S0]) * ks;
      const ao = S[o + F.AOUT], inv = 1 - k;
      const alpha = S[o + F.A] * Math.min(1, k / S[o + F.FADEIN]) * (ao === 1 ? inv : ao === 2 ? inv * inv : Math.pow(inv, ao));
      const rot = S[o + F.ROT] + S[o + F.ROTV] * dt; S[o + F.ROT] = rot;
      const code = S[o + F.CODE], orient = (code / 8) | 0;
      out[p] = x; out[p + 1] = y; out[p + 2] = z; out[p + 3] = size;
      if (orient === 1) {
        const st = S[o + F.STRETCH];
        if (st < 0) { out[p + 4] = S[o + F.AX]; out[p + 5] = S[o + F.AY]; out[p + 6] = S[o + F.AZ]; }      // negative: a fixed streak axis (half length), not the velocity
        else { out[p + 4] = vx * st; out[p + 5] = vy * st; out[p + 6] = vz * st; }
      }
      else { out[p + 4] = S[o + F.AX]; out[p + 5] = S[o + F.AY]; out[p + 6] = S[o + F.AZ]; }
      out[p + 7] = rot;
      const cool = S[o + F.COOL];
      if (cool > 0) {
        const c = 1 - k * cool, c1 = c > 0 ? c : 0;
        out[p + 8] = S[o + F.R] * (0.55 + 0.45 * c1); out[p + 9] = S[o + F.G] * c1 * (0.5 + 0.5 * c1); out[p + 10] = S[o + F.B] * c1 * c1 * c1;
      } else { out[p + 8] = S[o + F.R]; out[p + 9] = S[o + F.G]; out[p + 10] = S[o + F.B]; }
      out[p + 11] = alpha;
      out[p + 12] = code; out[p + 13] = k; out[p + 14] = S[o + F.SEED]; out[p + 15] = S[o + F.ADD];
      out[p + 16] = S[o + F.PNX]; out[p + 17] = S[o + F.PNY]; out[p + 18] = S[o + F.PNZ]; out[p + 19] = S[o + F.PND];
      const shape = code - orient * 8;
      out[p + 20] = S[o + F.EMIS]; out[p + 21] = S[o + F.SOFT] * size;
      out[p + 22] = shape === 4 ? S[o + F.GLINT] : S[o + F.ER0] + (S[o + F.ER1] - S[o + F.ER0]) * k;
      out[p + 23] = floor;
      i++;
    }
    geo.instanceCount = count;
    mesh.visible = count > 0;
    if (count > 0) { ib.clearUpdateRanges(); ib.addUpdateRange(0, count * OUT); ib.needsUpdate = true; }
  }

  return { mesh, S, add, update, get count() { return count; }, capacity, clear() { count = 0; } };
}
