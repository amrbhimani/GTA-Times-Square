// Shared pieces for the fx module: the light approximation every effect is lit by, the fog
// handling, the tileable noise texture, and the GLSL that turns one instance into a quad.
import * as THREE from 'three';

export const MAXL = 12;

// ---- uniforms shared by particles, ambient weather and decals --------------------------------
export function makeShared(G) {
  const u = {
    uLPos: { value: [] }, uLCol: { value: [] }, uLDir: { value: [] },
    uAmbient: { value: new THREE.Color(0.17, 0.15, 0.2) },
    uSunDir: { value: new THREE.Vector3(...G.level.sun.dir).normalize() },
    uSunCol: { value: new THREE.Color(G.level.sun.color).multiplyScalar(G.level.sun.intensity) },
    uFogCol: { value: new THREE.Color(0x6e6478) },
    uFogParams: { value: new THREE.Vector4(0, 0, 0, 0) },     // density, near, far, mode (0 none, 1 exp2, 2 linear)
    uTime: { value: 0 },
    uPixel: { value: 0.001 },                                 // world size of one pixel at 1 m
    uWind: { value: new THREE.Vector3(0.32, 0, 0.14) },
    uNoise: { value: makeNoiseTexture(G) },
  };
  for (let i = 0; i < MAXL; i++) { u.uLPos.value.push(new THREE.Vector4(0, -999, 0, 1)); u.uLCol.value.push(new THREE.Vector4(0, 0, 0, -2)); u.uLDir.value.push(new THREE.Vector4(0, -1, 0, 1)); }

  const best = new Array(MAXL).fill(null), bestScore = new Float32Array(MAXL);
  const focus = new THREE.Vector3(), fwd = new THREE.Vector3();
  const fogDefault = new THREE.Color(0x6e6478), tmpC = new THREE.Color();

  // Pick the lights that matter most around the camera and copy them into the uniform arrays.
  function update() {
    const cam = G.camera;
    cam.getWorldDirection(fwd);
    focus.copy(cam.position).addScaledVector(fwd, 7);
    const list = G.render && G.render.lights;
    let n = 0;
    if (list && list.length) {
      for (let i = 0; i < MAXL; i++) { best[i] = null; bestScore[i] = 0; }
      for (let k = 0; k < list.length; k++) {
        const h = list[k];
        if (!h || !h.on || !((h._i ?? h.intensity) > 0) || !h.pos) continue;
        const dx = h.pos.x - focus.x, dy = h.pos.y - focus.y, dz = h.pos.z - focus.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        const cut = h.distance > 0 ? h.distance : 40;
        if (d2 > (cut + 30) * (cut + 30)) continue;
        const s = Math.sqrt(h._i ?? h.intensity) / (d2 + 40);
        // insertion into the short sorted list
        let j = n < MAXL ? n : MAXL - 1;
        if (n >= MAXL && s <= bestScore[j]) continue;
        while (j > 0 && bestScore[j - 1] < s) { best[j] = best[j - 1]; bestScore[j] = bestScore[j - 1]; j--; }
        best[j] = h; bestScore[j] = s; if (n < MAXL) n++;
      }
    }
    for (let i = 0; i < MAXL; i++) {
      const h = i < n ? best[i] : null, P = u.uLPos.value[i], C = u.uLCol.value[i], D = u.uLDir.value[i];
      if (!h) { C.set(0, 0, 0, -2); P.set(0, -999, 0, 1); continue; }
      P.set(h.pos.x, h.pos.y, h.pos.z, h.distance > 0 ? h.distance : 40);
      const c = h.color, I = h._i ?? h.intensity;   // _i: after the time-of-day gain (render/lights.js)
      const spot = h.type === 'spot' && h.dir;
      const ang = h.angle ?? 0.6, pen = h.penumbra ?? 0.5;
      C.set(c.r * I, c.g * I, c.b * I, spot ? Math.cos(ang) : -2);
      if (spot) D.set(h.dir.x, h.dir.y, h.dir.z, Math.cos(ang * (1 - pen)));
    }
    // sun and fog: follow whatever the render pipeline put on the scene (they change with the time of day)
    if (G.render?.sunDir) u.uSunDir.value.copy(G.render.sunDir);
    if (G.render?.sun?.isLight) u.uSunCol.value.copy(G.render.sun.color).multiplyScalar(G.render.sun.intensity);
    const fog = G.scene.fog;
    if (fog && fog.isFogExp2) { u.uFogCol.value.copy(fog.color); u.uFogParams.value.set(fog.density, 0, 0, 1); }
    else if (fog && fog.isFog) { u.uFogCol.value.copy(fog.color); u.uFogParams.value.set(0, fog.near, fog.far, 2); }
    else { u.uFogCol.value.copy(fogDefault); u.uFogParams.value.set(0, 0, 0, 0); }
    // what a white scatterer looks like in this air: the fog colour, a little lifted
    tmpC.copy(u.uFogCol.value).multiplyScalar(1.25);
    u.uAmbient.value.copy(tmpC);
    u.uTime.value = G.time.t;
    const h = (G.renderer && G.renderer.domElement && G.renderer.domElement.height) || 1080;
    // (vfov: the vertical fov a portrait window really renders, src/core/vertical.js; absent in landscape)
    u.uPixel.value = 2 * Math.tan(((cam.userData.vfov ?? cam.fov) * Math.PI / 180) / 2) / h;
  }
  // Light arriving at a point (CPU copy of fxLight, for effects that need a number at spawn).
  return { uniforms: u, update };
}

// ---- tileable noise --------------------------------------------------------------------------
function makeNoiseTexture(G) {
  const N = 128, r = G.rng.fork('fx-noise');
  const data = new Uint8Array(N * N * 4);
  for (let ch = 0; ch < 3; ch++) {
    const octs = ch === 2 ? [[16, 0.6], [32, 0.4]] : [[4, 0.5], [8, 0.27], [16, 0.15], [32, 0.08]];
    const acc = new Float32Array(N * N);
    for (const [cells, amp] of octs) {
      const lat = new Float32Array(cells * cells);
      for (let i = 0; i < lat.length; i++) lat[i] = r();
      for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
        const fx = x / N * cells, fy = y / N * cells;
        const x0 = Math.floor(fx), y0 = Math.floor(fy);
        let tx = fx - x0, ty = fy - y0; tx = tx * tx * (3 - 2 * tx); ty = ty * ty * (3 - 2 * ty);
        const x1 = (x0 + 1) % cells, y1 = (y0 + 1) % cells;
        const a = lat[y0 * cells + x0], b = lat[y0 * cells + x1], c = lat[y1 * cells + x0], d = lat[y1 * cells + x1];
        acc[y * N + x] += amp * (a + (b - a) * tx + (c - a) * ty + (a - b - c + d) * tx * ty);
      }
    }
    // stretch to use the whole range
    let lo = 1e9, hi = -1e9; for (let i = 0; i < acc.length; i++) { lo = Math.min(lo, acc[i]); hi = Math.max(hi, acc[i]); }
    for (let i = 0; i < acc.length; i++) data[i * 4 + ch] = Math.round(255 * (acc[i] - lo) / (hi - lo));
  }
  for (let i = 0; i < N * N; i++) data[i * 4 + 3] = 255;
  const t = new THREE.DataTexture(data, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping; t.magFilter = THREE.LinearFilter; t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true; t.colorSpace = THREE.NoColorSpace; t.needsUpdate = true;
  return t;
}

// ---- GLSL ------------------------------------------------------------------------------------
export const GLSL_LIGHTS = /* glsl */`
  #define FX_MAXL ${MAXL}
  uniform vec4 uLPos[FX_MAXL]; uniform vec4 uLCol[FX_MAXL]; uniform vec4 uLDir[FX_MAXL];
  uniform vec3 uAmbient; uniform vec3 uSunDir; uniform vec3 uSunCol;
  // Candela arriving at wp from the nearby lamps (inverse square, windowed to the cut-off).
  vec3 fxLight(vec3 wp) {
    vec3 sum = vec3(0.0);
    for (int i = 0; i < FX_MAXL; i++) {
      vec3 d = uLPos[i].xyz - wp; float d2 = dot(d, d);
      float cut = uLPos[i].w; float q = d2 / (cut * cut);
      float att = clamp(1.0 - q * q, 0.0, 1.0); att = att * att / (d2 + 2.0);
      float sc = uLCol[i].w;
      if (sc > -1.5) att *= smoothstep(sc, uLDir[i].w, dot(normalize(-d), uLDir[i].xyz));
      sum += uLCol[i].rgb * att;
    }
    return sum;
  }
  // Same, for fine water droplets, which throw most of the light onward: a lamp behind the
  // mist (seen from v, the direction to the eye) lights it several times more than one beside the eye.
  vec3 fxLightMist(vec3 wp, vec3 v) {
    vec3 sum = vec3(0.0);
    for (int i = 0; i < FX_MAXL; i++) {
      vec3 d = uLPos[i].xyz - wp; float d2 = dot(d, d);
      float cut = uLPos[i].w; float q = d2 / (cut * cut);
      float att = clamp(1.0 - q * q, 0.0, 1.0); att = att * att / (d2 + 1.0);
      float sc = uLCol[i].w; vec3 l = d * inversesqrt(d2 + 1e-6);
      if (sc > -1.5) att *= smoothstep(sc, uLDir[i].w, dot(-l, uLDir[i].xyz));
      float f = max(dot(-l, v), 0.0); f *= f;
      sum += uLCol[i].rgb * att * (0.35 + 2.4 * f * f);
    }
    return sum;
  }
  // Same, for a surface with a normal.
  vec3 fxLightN(vec3 wp, vec3 n) {
    vec3 sum = vec3(0.0);
    for (int i = 0; i < FX_MAXL; i++) {
      vec3 d = uLPos[i].xyz - wp; float d2 = dot(d, d);
      float cut = uLPos[i].w; float q = d2 / (cut * cut);
      float att = clamp(1.0 - q * q, 0.0, 1.0); att = att * att / (d2 + 0.05);
      float sc = uLCol[i].w; vec3 l = d * inversesqrt(d2 + 1e-6);
      if (sc > -1.5) att *= smoothstep(sc, uLDir[i].w, dot(-l, uLDir[i].xyz));
      sum += uLCol[i].rgb * att * max(dot(n, l), 0.0);
    }
    return sum;
  }
`;

export const GLSL_FOG_V = /* glsl */`
  uniform vec4 uFogParams;
  float fxFog(float dist) {
    if (uFogParams.w < 0.5) return 0.0;
    if (uFogParams.w < 1.5) return 1.0 - exp(-uFogParams.x * uFogParams.x * dist * dist);
    return smoothstep(uFogParams.y, uFogParams.z, dist);
  }
`;

// Instance -> quad corner. shape/orient are packed as code = shape + 8 * orient.
//   orient 0: faces the camera; axis.xy scale the quad (x wide, y tall), rot spins it
//   orient 1: stretched along the world vector `axis` (half length), `size` is the half width
//   orient 2: lies in the plane whose normal is `axis`
export const GLSL_QUAD = /* glsl */`
  uniform float uPixel;
  // returns world position; q is the corner in -1..1; thin streaks never get narrower than a pixel
  vec3 fxQuad(vec3 c, float size, vec3 axis, float rot, float orient, vec2 q, out float thinFade) {
    thinFade = 1.0;
    vec3 toCam = cameraPosition - c; float dist = length(toCam);
    if (orient < 0.5) {
      vec3 right = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
      vec3 up = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
      float cs = cos(rot), sn = sin(rot);
      vec2 p = vec2(q.x * axis.x, q.y * axis.y);
      p = vec2(p.x * cs - p.y * sn, p.x * sn + p.y * cs);
      return c + (right * p.x + up * p.y) * size;
    } else if (orient < 1.5) {
      float len = length(axis);
      vec3 a = len > 1e-5 ? axis / len : vec3(0.0, 1.0, 0.0);
      vec3 side = cross(a, toCam); float sl = length(side);
      side = sl > 1e-5 ? side / sl : vec3(1.0, 0.0, 0.0);
      float minW = dist * uPixel * 0.7; float w = size;
      if (w < minW) { thinFade = w / minW; w = minW; }
      return c + a * (max(len, w) * q.y) + side * (w * q.x);
    } else {
      vec3 n = normalize(axis);
      vec3 t = normalize(abs(n.y) > 0.99 ? cross(n, vec3(1.0, 0.0, 0.0)) : cross(vec3(0.0, 1.0, 0.0), n));
      vec3 b = cross(n, t);
      float cs = cos(rot), sn = sin(rot);
      vec2 p = vec2(q.x * cs - q.y * sn, q.x * sn + q.y * cs);
      return c + (t * p.x + b * p.y) * size;
    }
  }
`;

// The fragment shader shared by the simulated particles and the ambient weather.
//   shape 0 puff (noise-eroded), 1 soft dot / streak, 2 star flash, 3 ring, 4 chip / glint
export const FRAG = /* glsl */`
  precision highp float;
  uniform sampler2D uNoise; uniform vec3 uFogCol; uniform float uTime;
  varying vec2 vUv; varying vec4 vColor; varying vec4 vMisc; varying vec4 vExtra; varying vec4 vPlane; varying vec3 vWorld; varying vec3 vLit; varying float vFog;
  void main() {
    vec2 q = vUv * 2.0 - 1.0; float r = length(q);
    float shape = vMisc.x, age = vMisc.y, seed = vMisc.z, addMix = vMisc.w;
    float a = 0.0; vec3 c = vColor.rgb * vLit;
    if (shape < 0.5) {
      vec2 nu = q * 0.21 + vec2(seed * 13.7, seed * 7.3);
      float n1 = texture2D(uNoise, nu + vec2(0.0, -age * 0.10)).r;
      float n2 = texture2D(uNoise, nu * 2.7 + vec2(age * 0.13, 0.0)).g;
      float n = smoothstep(0.22, 0.78, n1 * 0.62 + n2 * 0.38);
      float body = (1.0 - smoothstep(0.15, 1.0, r + (0.5 - n) * 0.75)) * (1.0 - smoothstep(0.72, 0.98, r));
      float er = vExtra.z;
      a = er >= 0.0 ? smoothstep(0.02, 0.5, body * (0.5 + 1.0 * n) - er * 0.5)        // billows with a defined edge that erode into wisps
                    : body * smoothstep(-er - 0.2, -er + 0.3, n + body * 0.25);         // negative erosion: soft mist with no edge
      c *= 0.7 + 0.6 * n;
    } else if (shape < 1.5) {
      float gx = exp(-q.x * q.x * 5.0), gy = 1.0 - q.y * q.y;
      a = gx * gy * gy * (1.0 - smoothstep(0.7, 1.0, abs(q.x)));
      c *= 0.55 + 1.5 * gx * gx;                       // hot core
    } else if (shape < 2.5) {
      float th = atan(q.y, q.x);
      float n = texture2D(uNoise, vec2(th * 0.159 + seed * 3.0, seed * 5.1)).r;
      float n2 = texture2D(uNoise, vec2(th * 0.477 + seed, 0.3 + seed * 2.0)).g;
      float reach = 0.25 + 0.75 * pow(n, 1.6) * (0.6 + 0.4 * n2);     // irregular petals
      float core = exp(-r * r * 22.0);
      float petals = (1.0 - smoothstep(reach * 0.25, reach, r)) * (0.35 + 0.65 * n2);
      a = clamp(core * 1.4 + petals, 0.0, 1.6) * (1.0 - smoothstep(0.85, 1.0, r));
      c *= vec3(1.0, mix(1.0, 0.5, smoothstep(0.08, 0.7, r)), mix(1.0, 0.22, smoothstep(0.05, 0.6, r)));
      c = mix(c, c * vec3(1.6, 1.5, 1.3) + vec3(1.0), core);            // white-hot centre, orange ragged edge
    } else if (shape < 3.5) {
      float w = mix(0.4, 0.14, age);
      float ring = 1.0 - smoothstep(0.0, w, abs(r - (1.0 - w))); ring *= ring;
      float n = texture2D(uNoise, q * 0.3 + seed).r;
      a = ring * (0.25 + 0.75 * smoothstep(0.25, 0.7, n));
    } else if (shape < 4.5) {
      float tw = 0.5 + 0.5 * sin(age * 60.0 + seed * 40.0);              // tumbling: catches light and loses it
      vec2 p = abs(q); float d = max(p.x * 1.0 + p.y * 0.55, p.y);
      a = 1.0 - smoothstep(0.7, 0.95, d);
      c *= mix(1.0, 0.25 + 2.2 * tw * tw, vExtra.z);
    } else if (shape > 5.5) {
      // A coherent stem opens into turbulent ribbons, disappearing into
      // individually simulated droplets near the top of the jet.
      float h = vUv.y;
      vec2 coord = vec2(q.x * 0.9 + seed, h * 1.45 - uTime * 3.6);
      float n = texture2D(uNoise, coord).r;
      float fine = texture2D(uNoise, coord * vec2(3.4, 2.1)).g;
      float width = 0.26 + h * (0.4 + n * 0.6);
      float d = abs(q.x + (n - 0.5) * h * 0.4) / width;
      a = (1.0 - smoothstep(0.42, 1.0, d)) * (1.0 - smoothstep(0.62, 1.0, h));
      a *= clamp(0.58 + fine - h * 0.45, 0.0, 1.0);
      c *= 0.44 + n * 0.77 + 0.78 * smoothstep(0.54, 0.78, fine);
    } else {
      // A shaft of light in damp air, seen from the side: the lamp is at the q.y = -1 end, the
      // shaft widens and thins toward the other, and the mist drifting through it is uneven.
      float s = clamp(vUv.y, 0.0, 1.0), w0 = max(vExtra.z, 0.01);
      float w = mix(w0, 1.0, s), x = q.x / w;
      float prof = exp(-x * x * 2.8) * (1.0 - smoothstep(0.7, 1.0, abs(x)));
      float along = smoothstep(0.0, 0.035, s) * pow(1.0 - s, 1.2) * (0.36 + 0.64 * pow(w0 / w, 0.8));
      vec2 nu = vWorld.xz * 0.045 + vec2(vWorld.y * 0.06, seed * 3.0);
      float n = texture2D(uNoise, nu + vec2(uTime * 0.011, uTime * 0.004)).r * 0.6 + texture2D(uNoise, nu * 2.9 - vec2(uTime * 0.017, 0.0)).g * 0.4;
      a = prof * along * (0.62 + 0.76 * smoothstep(0.15, 0.85, n));
    }
    a *= vColor.a;
    // soft meeting with the ground and with one wall plane
    float soft = vExtra.y;
    if (soft > 0.0) {
      a *= smoothstep(0.0, soft, vWorld.y - vExtra.w);
      a *= clamp((dot(vWorld, vPlane.xyz) + vPlane.w) / soft, 0.0, 1.0);
    }
    if (a < 0.003) discard;
    c = mix(c, uFogCol * (1.0 - addMix), vFog);
    a *= 1.0 - vFog * addMix;
    gl_FragColor = vec4(c, 1.0);
    #include <tonemapping_fragment>
    #include <colorspace_fragment>
    gl_FragColor = vec4(gl_FragColor.rgb * a, a * (1.0 - addMix));
  }
`;

// Lighting of a particle at world position wp: emis 1 = self-lit, 0 = lit by the air and the lamps.
export const GLSL_PLIT = /* glsl */`
  vec3 fxParticleLit(vec3 wp, float emis) {
    if (emis > 0.999) return vec3(1.0);
    vec3 v = normalize(cameraPosition - wp);
    float fwdScatter = pow(max(dot(-v, uSunDir), 0.0), 6.0);      // looking toward the afterglow
    if (emis < 0.0) {
      // Fine water mist (emis = -gain): close to invisible in flat light, it glows in the colour
      // of whatever lamp is behind it, and never burns out to a white card.
      // emis <= -1.5 is steam: denser than spray, so it carries more of the lamp's colour. Spray
      // takes only a trace of it: most of what reaches the eye off fine droplets is the grey air.
      float steam = step(emis, -1.5);
      vec3 lamps = fxLightMist(wp, v) * mix(0.045, 0.13, steam);
      float lum = dot(lamps, vec3(0.3, 0.55, 0.15));
      lamps = mix(vec3(lum), lamps, mix(0.4, 0.8, steam));
      // water in the air is lit by the whole dusk sky, which the fog colour alone undersells
      if (steam > 0.5) {
        // steam is a dense white cloud: lit by the sky and the haze, by the sun (strongly forward, so a plume
        // between the eye and a low sun glows gold) and by every lamp and screen near it, in their colours
        vec3 ms = uAmbient * 1.5 + vec3(0.15, 0.155, 0.17) + lamps * 0.75 + uSunCol * (0.022 + 0.11 * fwdScatter);
        return ms / (1.0 + 0.6 * max(ms.r, max(ms.g, ms.b)));
      }
      vec3 m = uAmbient * 0.9 + vec3(0.2, 0.21, 0.25) + lamps + uSunCol * (0.008 + 0.05 * fwdScatter);
      // spray is held to a narrow band of brightness: it never burns out under a headlamp, and
      // never drops to nothing between the lamps
      return m / (0.4 + 2.0 * max(m.r, max(m.g, m.b))) * -emis;
    }
    vec3 lit = uAmbient + fxLight(wp) * 0.085 + uSunCol * (0.012 + 0.05 * fwdScatter);
    return mix(lit, vec3(1.0), emis);
  }
`;

export function quadGeometry() {
  const g = new THREE.InstancedBufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  g.setIndex([0, 1, 2, 0, 2, 3]);
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  return g;
}

export function fxMaterial(uniforms, vertexShader, fragmentShader = FRAG) {
  const m = new THREE.ShaderMaterial({
    uniforms, vertexShader, fragmentShader, transparent: true, depthWrite: false, depthTest: true, side: THREE.DoubleSide,
    blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    blendSrcAlpha: THREE.OneFactor, blendDstAlpha: THREE.OneMinusSrcAlphaFactor, toneMapped: true, fog: false,
  });
  return m;
}
