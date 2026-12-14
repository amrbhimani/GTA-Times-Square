// The ground outside the level and the far-street light points.
//  - Ground: one ring of four quads at y = -0.02 (never fights the real road). The street grid,
//    pavements, centre lines, puddled sheen and pools of lamp light are drawn in the shader from
//    world position, so the wet streets run on for a kilometre for eight triangles.
//  - Lights: one THREE.Points for every lamp, signal, aircraft beacon, train window and every
//    head / tail lamp of the far traffic. Cars are moved in the vertex shader.
import * as THREE from 'three';
import { COMMON, HAZE, OUTPUT, TRAVEL, hazeDefines } from './glsl.js';
import { EXTENT } from './city.js';

const GROUND_FRAG = /* glsl */`
${COMMON}
#include <fog_pars_fragment>
uniform sampler2D tPlanar; uniform mat4 uPlanarMatrix; uniform float uPlanarOn;
uniform vec4 uGrid; uniform vec4 uRoad; uniform vec4 uMajor;
uniform vec4 uRiver;   // a level on a river: x the bulkhead (water west of it), y the riverside highway's centre, z its half width, w the far shore (0: no river)
varying vec3 vW;
// The river: dark green-grey water roughened by the wind, mirroring the sky and the city (the renderer's planar
// mirror when it has one). Returns premultiplied, hazed colour like the ground.
vec4 riverColour(vec3 V, float d) {
  vec2 p = vW.xz;
  float t = uTime;
  // wind ripples at three scales, drifting downstream (+z) and with the wind (+x)
  vec2 g = vec2(0.0);
  for (int i = 0; i < 3; i++) {
    float sc = i == 0 ? 0.045 : i == 1 ? 0.21 : 0.9, sp = i == 0 ? 0.35 : i == 1 ? 0.9 : 1.6, a = i == 0 ? 0.55 : i == 1 ? 0.3 : 0.15;
    vec2 q = p * sc + vec2(t * sp * 0.11, t * sp * 0.07);
    float e = 0.15, n0 = vnoise(q), nx = vnoise(q + vec2(e, 0.0)), nz = vnoise(q + vec2(0.0, e));
    g += vec2(nx - n0, nz - n0) / e * a;
  }
  float fade = 1.0 / (1.0 + d * 0.004);                    // far away the ripples average out into a smoother sheen
  vec3 Nn = normalize(vec3(-g.x * 0.09 * fade, 1.0, -g.y * 0.09 * fade));
  float fr = 0.02 + 0.98 * pow(1.0 - max(dot(V, Nn), 0.0), 5.0);
  vec3 refl;
  if (uPlanarOn > 0.5) {
    vec4 pc = uPlanarMatrix * vec4(vW.x, 0.0, vW.z, 1.0);
    vec2 uv = pc.xy / pc.w + Nn.xz * vec2(0.35, 1.2) * 0.5;
    float lod = clamp(1.5 + 2.0 * fade, 0.0, 6.0);
    refl = textureLod(tPlanar, clamp(uv, 0.001, 0.999), lod).rgb * 0.85;
  } else refl = bdEnv(reflect(-V, Nn), 1.5);
  vec3 body = vec3(0.010, 0.014, 0.013) * (bdEnv(vec3(0.0, 1.0, 0.0), uEnvP.z) * 0.6 + uAmb);
  vec3 col = body * (1.0 - fr) + refl * fr;
  vec3 bdLit = col, bdEmis = vec3(0.0); float bdDist = d, bdY = 0.0, bdUp = -V.y;
  ${HAZE}
  return bdOut;
}
float lampPool(vec2 p, vec2 lamp) { vec2 q = p - lamp; return pow(1.0 + dot(q, q) / 60.0, -1.6); }
void main() {
  vec3 toCam = cameraPosition - vW; float d = length(toCam); vec3 V = toCam / d;
  // the street grid: uGrid = spacing in x and z, then the offset of the lines; uRoad = half road width and
  // half corridor (to the building line) of the N-S streets, then of the E-W streets; uMajor.x = 1 when the
  // E-W street through the origin is the wide one (downtown's avenue)
  float x = vW.x - uGrid.z, z = vW.z - uGrid.w;
  bool river = uRiver.w < -1.0;
  if (river && vW.x < uRiver.x && vW.x > uRiver.w) {
    vec4 bdOut = riverColour(V, d);
    ${OUTPUT}
    return;
  }
  float cx = floor(x / uGrid.x + 0.5) * uGrid.x, cz = floor(z / uGrid.y + 0.5) * uGrid.y;
  float dx = abs(x - cx), dz = abs(z - cz);
  bool major = uMajor.x > 0.5 && abs(cz) < 1.0;
  float hx = uRoad.x, wx = uRoad.y;
  // west of the riverside highway's east pavement: the highway, then the park (no cross streets); the far shore has none
  if (river && vW.x < uRiver.y + uRiver.z + 5.5) { dx = abs(vW.x - uRiver.y); hx = uRiver.z; wx = uRiver.z + 5.0; if (vW.x < uRiver.y) dz = 1e4; }
  if (river && vW.x <= uRiver.w) { dx = 1e4; dz = 1e4; }
  float hz = major ? 9.0 : uRoad.z, wz = major ? 14.0 : uRoad.w;
  float ax = max(fwidth(x), 0.02), az = max(fwidth(z), 0.02);
  float roadX = 1.0 - smoothstep(hx - ax, hx + ax, dx);
  float roadZ = 1.0 - smoothstep(hz - az, hz + az, dz);
  float road = max(roadX, roadZ);
  float walk = max(1.0 - smoothstep(wx - ax, wx + ax, dx), 1.0 - smoothstep(wz - az, wz + az, dz)) * (1.0 - road);

  float n = vnoise(vW.xz * 0.13), n2 = vnoise(vW.xz * 0.8 + 7.0), n3 = vnoise(vW.xz * 0.031 + 3.0);
  vec3 alb = mix(vec3(0.05, 0.048, 0.046), vec3(0.10, 0.097, 0.09), walk);
  alb = mix(alb, vec3(0.018, 0.018, 0.02), road);
  alb *= 0.62 + 0.5 * n + 0.25 * n2;
  // close to the level the surface needs grain, patches and cracks like the real road next to it
  float nearG = 1.0 - smoothstep(0.02, 0.12, max(ax, az));
  vec2 fineTilt = vec2(0.0);
  if (nearG > 0.001) {
    float grain = vnoise(vW.xz * 6.0) * 0.6 + vnoise(vW.xz * 19.0) * 0.4;
    float crack = smoothstep(0.035, 0.0, abs(vnoise(vW.xz * 0.45 + 11.0) - 0.5)) * step(0.45, vnoise(vW.xz * 0.12 + 5.0));
    alb *= mix(1.0, (0.72 + 0.56 * grain) * (1.0 - 0.6 * crack), nearG);
    float patch_ = step(0.72, vnoise(floor(vW.xz / vec2(3.5, 2.2)) * 1.7)) * road;
    alb *= 1.0 - 0.28 * patch_ * nearG;
    fineTilt = (vec2(vnoise(vW.xz * 7.0 + 3.0), vnoise(vW.xz * 7.0 + 17.0)) - 0.5) * 0.09 * nearG;
  }
  // paving joints on the pavement, patches and seams on the road (fade out with distance)
  float near = 1.0 - smoothstep(0.15, 0.6, max(ax, az));
  alb *= 1.0 - 0.25 * walk * near * step(0.94, fract(max(dx, dz) / 1.5));
  // centre lines and kerb
  float cl = (1.0 - smoothstep(0.06, 0.06 + az, abs(dz - 0.2))) * roadZ * (1.0 - roadX) + (1.0 - smoothstep(0.06, 0.06 + ax, abs(dx - 0.2))) * roadX * (1.0 - roadZ);
  alb = mix(alb, vec3(0.42, 0.30, 0.05), clamp(cl, 0.0, 1.0) * 0.7 * (0.5 + 0.5 * n2));
  float lane = (1.0 - smoothstep(0.07, 0.07 + az, abs(dz - 3.3))) * step(0.5, fract(x / 9.0)) * step(8.0, hz) * roadZ * (1.0 - roadX);
  alb = mix(alb, vec3(0.5), lane * 0.6);
  float kerb = (1.0 - smoothstep(0.0, 0.25 + az, abs(dz - hz))) * (1.0 - roadX) + (1.0 - smoothstep(0.0, 0.25 + ax, abs(dx - hx))) * (1.0 - roadZ);
  alb = mix(alb, vec3(0.2, 0.195, 0.185), clamp(kerb, 0.0, 1.0) * 0.6);

  // pools of light under the street lamps (same positions as the lamp points)
  float lxa = floor((x - 27.0) / 30.0 + 0.5) * 30.0 + 27.0, lxb = floor((x - 12.0) / 30.0 + 0.5) * 30.0 + 12.0;
  float lza = floor((z - 1.0) / 30.0 + 0.5) * 30.0 + 1.0, lzb = floor((z - 16.0) / 30.0 + 0.5) * 30.0 + 16.0;
  float pe = lampPool(vec2(x, z), vec2(lxa, cz - hz + 0.4)) * step(9.0, abs(lxa - floor(lxa / uGrid.x + 0.5) * uGrid.x))
           + lampPool(vec2(x, z), vec2(lxb, cz + hz - 0.4)) * step(9.0, abs(lxb - floor(lxb / uGrid.x + 0.5) * uGrid.x));
  float pn = lampPool(vec2(x, z), vec2(cx - 5.6, lza)) * step(12.0, abs(lza - floor(lza / uGrid.y + 0.5) * uGrid.y))
           + lampPool(vec2(x, z), vec2(cx + 5.6, lzb)) * step(12.0, abs(lzb - floor(lzb / uGrid.y + 0.5) * uGrid.y));
  vec3 lampCol = vec3(1.0, 0.64, 0.30);
  vec3 lamp = lampCol * pe * 1.5 + vec3(1.0, 0.76, 0.5) * pn * 1.5;
  // spill from shop windows along the building lines
  float spill = (1.0 - smoothstep(0.0, 7.0, abs(dz - wz))) + (1.0 - smoothstep(0.0, 7.0, abs(dx - wx)));
  lamp += vec3(1.0, 0.74, 0.46) * 0.22 * clamp(spill, 0.0, 1.0) * (0.4 + 0.6 * vnoise(vW.xz * 0.07));

  vec3 light = bdEnv(vec3(0.0, 1.0, 0.0), uEnvP.z) * mix(0.35, 0.8, road) + uAmb + lamp;
  vec3 col = alb * light;

  // wet: water film everywhere, standing water where the noise is high
  float puddle = smoothstep(0.52, 0.7, n3 * 0.6 + n * 0.4);
  vec2 tilt = vec2(n2 - 0.5, vnoise(vW.xz * 0.8 + 31.0) - 0.5) * 0.05
            + fineTilt;
  vec3 Nn = normalize(vec3(tilt.x * (1.0 - puddle), 1.0, tilt.y * (1.0 - puddle)));
  vec3 R = reflect(-V, Nn);
  float fr = 0.025 + 0.975 * pow(1.0 - max(dot(V, Nn), 0.0), 5.0);
  vec3 mirror;
  if (uPlanarOn > 0.5) {
    // the renderer's planar mirror of the scene about y = 0: the far road reflects the towers, the
    // lamps and the head lamps exactly as the level's own road does. Smeared along the line of sight.
    vec4 pc = uPlanarMatrix * vec4(vW.x, 0.0, vW.z, 1.0);
    vec2 uv = pc.xy / pc.w + Nn.xz * vec2(0.25, 1.0) * 0.6;
    float rough = mix(0.30, 0.05, puddle);
    float streak = 0.004 + pow(rough, 1.35) * 0.62;
    float lod = clamp(max(rough * 6.0, log2(max(streak * float(textureSize(tPlanar, 0).y) / 7.0, 1.0)) + 0.3), 0.0, 6.5);
    vec3 acc = vec3(0.0); float ws = 0.0;
    for (int i = 0; i < 5; i++) {
      float t = (float(i) + 0.5) / 5.0 * 2.0 - 1.0; float wgt = exp(-t * t * 2.2);
      acc += textureLod(tPlanar, clamp(uv + vec2(t * streak * 0.035, t * streak), 0.001, 0.999), lod).rgb * wgt; ws += wgt;
    }
    mirror = acc / ws;
  } else {
    float open = mix(0.3, 1.0, road);               // between buildings a mirror mostly shows dark walls
    mirror = bdEnv(R, mix(2.5, 0.5, puddle)) * open;
  }
  vec3 refl = mirror * fr * mix(0.3, 1.0, puddle);
  refl += lamp * 0.05 * mix(0.6, 2.0, puddle);       // lamp glare smeared in the film
  col = col * (1.0 - 0.5 * fr) + refl;

  vec3 bdLit = col, bdEmis = vec3(0.0); float bdDist = d, bdY = 0.0, bdUp = -V.y;
  ${HAZE}
  ${OUTPUT}
}`;

function gridUniforms(level) {
  const c = level.backdrop;
  if (!c) return { uGrid: { value: new THREE.Vector4(100, 80, 0, 0) }, uRoad: { value: new THREE.Vector4(6, 10, 6, 10) }, uMajor: { value: new THREE.Vector4(1, 0, 0, 0) }, uRiver: { value: new THREE.Vector4(0, 0, 0, 0) } };
  const rv = c.west != null && c.highway ? new THREE.Vector4(c.west, c.highway.c, c.highway.half, c.farShore ?? -1e5) : new THREE.Vector4(0, 0, 0, 0);
  return { uGrid: { value: new THREE.Vector4(c.gridX, c.gridZ, 0, c.offZ || 0) }, uRoad: { value: new THREE.Vector4(c.halfX, c.walkX, c.halfZ, c.walkZ) }, uMajor: { value: new THREE.Vector4(0, 0, 0, 0) }, uRiver: { value: rv } };
}

export function makeGround(G, uniforms, sceneFog) {
  const B = G.level.bounds, E = EXTENT + 500, y = -0.02, c = G.level.backdrop, wy = c?.waterY ?? y;
  const quads = [
    [-E, B.minX, -E, E], [B.maxX, E, -E, E],               // west, east
    [B.minX, B.maxX, -E, B.minZ], [B.minX, B.maxX, B.maxZ, E], // north, south
  ];
  // a level on a river: the water lies lower than the street (the bulkhead drops to it; src/world/river builds that wall)
  if (c?.west != null) { quads[0].push(wy); }
  const P = [], I = [];
  for (const [x0, x1, z0, z1, y = -0.02] of quads) {
    const water = x1 === B.minX && c?.west != null;
    const vertical = x0 === B.maxX || x1 === B.minX;
    const a = vertical ? z0 : x0, b = vertical ? z1 : x1;
    const step = !water && G.terrain ? G.terrain.cellM : b - a;
    const vertex = (x, z) => P.push(x, water ? y : y + G.gradeY(x, z), z);
    for (let t = a; t < b; t += step) {
      const next = Math.min(t + step, b), i = P.length / 3;
      const left = vertical ? x0 : t, right = vertical ? x1 : next;
      const near = vertical ? t : z0, far = vertical ? next : z1;
      vertex(left, near); vertex(left, far); vertex(right, far); vertex(right, near);
      I.push(i, i + 1, i + 2, i, i + 2, i + 3);
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setIndex(I); g.computeVertexNormals();
  // the renderer's wet-road mirror, when it has one (the same uniform objects the road material uses)
  const pu = G.render?.planar?.uniforms;
  uniforms = {
    ...uniforms,
    tPlanar: pu?.tPlanar || { value: null },
    uPlanarMatrix: pu?.uPlanarMatrix || { value: new THREE.Matrix4() },
    uPlanarOn: pu?.uPlanarOn || { value: 0 },
    ...gridUniforms(G.level),
  };
  const m = new THREE.ShaderMaterial({
    name: 'backdrop_ground', uniforms, defines: hazeDefines(sceneFog),
    vertexShader: /* glsl */`
      varying vec3 vW;
      #include <fog_pars_vertex>
      void main() {
        vec4 w = modelMatrix * vec4(position, 1.0); vW = w.xyz;
        vec4 mvPosition = viewMatrix * w;
        gl_Position = projectionMatrix * mvPosition;
        #include <fog_vertex>
      }`,
    fragmentShader: GROUND_FRAG, transparent: true, premultipliedAlpha: true, depthWrite: true, fog: !!sceneFog,
  });
  const mesh = new THREE.Mesh(g, m);
  mesh.name = 'backdrop_ground'; mesh.frustumCulled = false; mesh.renderOrder = -11;
  return mesh;
}

const POINT_VERT = /* glsl */`
${COMMON}
${TRAVEL}
attribute vec3 aVel; attribute vec4 aInfo; attribute vec3 aCol;
uniform float uViewH; uniform float uLightGain;
uniform vec3 uCarGain;     // head lamp, tail lamp, road-reflection gains
uniform vec4 uBounds;      // the level: min x, max x, min z, max z
varying vec3 vCol; varying float vSoft; varying float vStreak; varying float vPeak; varying vec2 vDz;
void main() {
  vSoft = 0.0; vStreak = 0.0; vPeak = 0.5; vDz = vec2(0.0);
  vec3 p = position; float type = aInfo.x; vec3 col = aCol; float I = 3.4; float size = aInfo.w;
  // types 10 and up: not the lamp itself but the smear of its reflection on the wet road
  bool streak = type > 9.5; if (streak) type -= 10.0;
  if ((type > 0.5 && type < 1.5) || (type > 3.5 && type < 4.5)) {
    vec4 tr = bdTravel(aVel.xz, aInfo.y, aInfo.z);
    p += tr.xyz;
    if (type < 1.5) {
      float facing = dot(normalize(aVel), normalize(cameraPosition - p));
      bool head = facing > 0.0;
      col = head ? vec3(1.0, 0.94, 0.82) : vec3(1.0, 0.045, 0.02);
      I = (head ? uCarGain.x : uCarGain.y) * smoothstep(0.0, 0.2, abs(facing)); size *= head ? 1.35 : 1.0;
      p += normalize(aVel) * (head ? 2.5 : -2.5);   // lamps at the nose when it comes toward you, at the tail when it goes
      I *= smoothstep(1.0, 12.0, tr.w);   // turns in from a side street, turns off into one
    } else I = 1.3;
  } else if (type > 5.5) {
    // steam: rises, spreads, fades
    float k = fract(aInfo.y + uTime * 0.06);
    p += vec3(aVel.x * k * aInfo.z + sin(k * 5.0 + aInfo.y * 40.0) * 0.5, k * aInfo.z, aVel.z * k * aInfo.z);
    size = aInfo.w * (0.45 + 1.5 * k);
    I = 0.16 * sin(k * 3.14159) * (1.0 - 0.5 * k); vSoft = 1.0;
    #ifndef BD_SCENE_FOG
      I *= 0.3;
    #endif
  } else if (type > 4.5) {
    // a lamp that shines one way (the head and tail lamps of standing cars)
    I = aInfo.y * smoothstep(0.02, 0.45, dot(normalize(aVel), normalize(cameraPosition - p)));
  } else if (type > 1.5 && type < 2.5) {
    float ph = fract(aInfo.y + uTime / 46.0);
    col = ph < 0.44 ? vec3(0.08, 1.0, 0.42) : ph < 0.5 ? vec3(1.0, 0.55, 0.04) : vec3(1.0, 0.06, 0.03);
    I = 5.0;
  } else if (type > 2.5 && type < 3.5) {
    float ph = fract(aInfo.y + uTime / 2.8);
    I = 0.3 + 3.0 * smoothstep(0.0, 0.2, ph) * (1.0 - smoothstep(0.4, 0.75, ph));
    col = vec3(1.0, 0.045, 0.02);
  }
  vec4 mv = viewMatrix * vec4(p, 1.0);
  float dist = length(mv.xyz);
  float want = size * 4.0 * uViewH * projectionMatrix[1][1] * 0.5 / dist;
  float ps = clamp(want, 2.4, vSoft > 0.5 ? 220.0 : 64.0);
  I *= max(pow(clamp(want / ps, 0.0, 1.0), 1.6), 0.1);
  #ifdef BD_SCENE_FOG
    I *= mix(exp(-uFog.x * dist * (0.4 + 0.6 * exp(-max(p.y, 0.0) / 60.0))), 1.0, 0.55);
  #else
    I *= 1.0 - 0.6 * bdHaze(dist, p.y);
  #endif
  vCol = col * I * uLightGain;
  gl_PointSize = ps;
  gl_Position = projectionMatrix * mv;
  if (streak) {
    // The mirror image of the lamp lies on the road at G; wet asphalt smears it toward the viewer as
    // far as K. The sprite spans G..K on screen and takes K's depth, so the road never cuts it off
    // while anything standing nearer still hides it.
    float camY = cameraPosition.y;
    vec2 toG = (p.xz - cameraPosition.xz) * (camY / max(camY + p.y, 0.01));
    float dg = length(toG);
    float len = min(4.0 + 0.085 * dg, dg * 0.5);
    vec4 cG = projectionMatrix * viewMatrix * vec4(cameraPosition.x + toG.x, 0.06,cameraPosition.z + toG.y, 1.0);
    vec2 toK = toG * (1.0 - len / max(dg, 0.01));
    vec4 cK = projectionMatrix * viewMatrix * vec4(cameraPosition.x + toK.x, 0.06,cameraPosition.z + toK.y, 1.0);
    // only on the backdrop's own road: the level's road has the renderer's mirror for this
    vec2 gW = cameraPosition.xz + toG, kW = cameraPosition.xz + toK;
    float outG = max(max(uBounds.x - gW.x, gW.x - uBounds.y), max(uBounds.z - gW.y, gW.y - uBounds.w));
    float outK = max(max(uBounds.x - kW.x, kW.x - uBounds.y), max(uBounds.z - kW.y, kW.y - uBounds.w));
    vCol *= smoothstep(0.0, 6.0, outG) * smoothstep(-2.0, 10.0, outK);
    if (camY < 0.4 || cG.w < 0.5 || cK.w < 0.5 || outG < 0.0) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); vCol = vec3(0.0); }
    else {
      // on screen the smear runs from the road under the lamp (B), through the mirror image (G), to K
      vec4 cB = projectionMatrix * viewMatrix * vec4(p.x, 0.06,p.z, 1.0);
      vec2 nB = cB.xy / max(cB.w, 0.5), nG = cG.xy / cG.w, nK = cK.xy / cK.w;
      float hpx = abs(nB.y - nK.y) * 0.5 * uViewH;
      float sps = clamp(hpx * 1.1, 3.0, 64.0);
      gl_Position = vec4(0.5 * (nB + nK) * cK.w, cK.z, cK.w);
      gl_PointSize = sps;
      vStreak = clamp(max(want * 0.17, 1.1) / sps, 0.02, 0.32);
      vPeak = clamp((nB.y - nG.y) / max(nB.y - nK.y, 1e-5), 0.1, 0.8);
      // depth of the road itself under every pixel of the sprite (a plane is linear in screen space),
      // so a car or kerb standing on the smear hides it
      float zB = cB.z / max(cB.w, 0.5) * 0.5 + 0.5, zK = cK.z / cK.w * 0.5 + 0.5;
      float slope = abs(nB.y - nK.y) > 1e-4 ? (zB - zK) / (nB.y - nK.y) : 0.0;
      vDz = vec2(zK + (0.5 * (nB.y + nK.y) - nK.y) * slope, -2.0 * sps / uViewH * slope);
      vCol *= uCarGain.z * min(hpx / 3.0, 1.0);
    }
  }
}`;
const POINT_FRAG = /* glsl */`
varying vec3 vCol; varying float vSoft; varying float vStreak; varying float vPeak; varying vec2 vDz;
void main() {
  vec2 q = gl_PointCoord - 0.5; float r2 = dot(q, q) * 4.0;
  float a = (exp(-r2 * 15.0) + 0.10 * exp(-r2 * 3.0)) * (1.0 - smoothstep(0.7, 1.0, r2));
  a = mix(a, exp(-r2 * 3.2) * (1.0 - smoothstep(0.55, 1.0, r2)), vSoft);
  if (vStreak > 0.0) {
    float y = gl_PointCoord.y;
    float t = (y - vPeak) / (y < vPeak ? vPeak : 1.0 - vPeak);
    a = exp(-q.x * q.x / (vStreak * vStreak)) * exp(-t * t * 2.2) * smoothstep(0.0, 0.08, y) * (1.0 - smoothstep(0.85, 1.0, y));
    gl_FragDepth = clamp(vDz.x + (y - 0.5) * vDz.y, 0.0, 1.0);
  } else gl_FragDepth = gl_FragCoord.z;
  gl_FragColor = vec4(vCol * a, 1.0);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;

export function makeLightPoints(src, uniforms, sceneFog) {
  // a point with `streak` set also gets a twin that draws its reflection on the wet road
  const points = [];
  for (const p of src) { points.push(p); if (p.streak) points.push({ ...p, type: p.type + 10, size: p.size * p.streak }); }
  const n = points.length;
  const pos = new Float32Array(n * 3), vel = new Float32Array(n * 3), info = new Float32Array(n * 4), col = new Float32Array(n * 3);
  points.forEach((p, i) => {
    pos.set([p.x, p.y, p.z], i * 3); vel.set([p.vx, p.vy, p.vz], i * 3);
    info.set([p.type, p.phase, p.range, p.size], i * 4); col.set([p.r, p.g, p.b], i * 3);
  });
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  g.setAttribute('aVel', new THREE.BufferAttribute(vel, 3));
  g.setAttribute('aInfo', new THREE.BufferAttribute(info, 4));
  g.setAttribute('aCol', new THREE.BufferAttribute(col, 3));
  const m = new THREE.ShaderMaterial({
    name: 'backdrop_lights', uniforms, defines: hazeDefines(sceneFog), vertexShader: POINT_VERT, fragmentShader: POINT_FRAG,
    transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, fog: false,
  });
  const pts = new THREE.Points(g, m);
  pts.name = 'backdrop_lights'; pts.frustumCulled = false; pts.renderOrder = -8;
  // point sizes are in pixels of whatever is being drawn into (the screen, the mirror, a scaled target)
  const sz = new THREE.Vector2();
  pts.onBeforeRender = (renderer) => {
    const rt = renderer.getRenderTarget();
    uniforms.uViewH.value = rt ? rt.height : renderer.getDrawingBufferSize(sz).y;
    m.uniformsNeedUpdate = true;
  };
  return pts;
}
