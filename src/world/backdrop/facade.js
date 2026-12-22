// One shader for every backdrop building. Geometry is an instanced unit box (optionally tapered
// toward the top); floors, bays, glass, lit windows, shopfronts, grime and roof are all drawn in
// the fragment shader from the fragment's position on the box, so a tower costs ten triangles
// however many windows it has.
//
// Per-instance attributes:
//   iCol: wall colour (linear rgb), style
//         style 0 punched masonry windows, 1 strip windows, 2 glass curtain wall,
//               3 plain (roof plant, tanks, steel), 4 floodlit crown, 5 pavement, 6 self-lit panel
//   iPar: seed, floor height, bay width, fraction of windows lit
//   iExt: ground-floor height (0 = none), top taper (1 = box, 0 = pyramid), height below which the
//         low sun is blocked by the city to the west, spare
import * as THREE from 'three';
import { TOWER_SURFACE, TOWER_MATERIALS, TOWER_ROOMS } from './tower-surface.js';
import { COMMON, HAZE, OUTPUT, TRAVEL, hazeDefines } from './glsl.js';

const VERT = /* glsl */`
#ifdef POLYGON_FACADE
attribute vec3 facadeLocal;
#endif
attribute vec4 iCol; attribute vec4 iPar; attribute vec4 iExt; attribute vec4 iMov;
uniform float uTime;
varying vec3 vW; varying vec3 vL; varying vec3 vNl; varying vec3 vN; varying vec3 vSc;
varying vec4 vCol; varying vec4 vPar; varying vec4 vExt;
${TRAVEL}
#include <fog_pars_vertex>
void main() {
  #ifdef POLYGON_FACADE
  vec4 w = modelMatrix * vec4(position,1.0);
  vL = vec3(facadeLocal.xy,0.0);
  vSc = vec3(iExt.z,iExt.y,1.0);
  vNl = facadeLocal.z > .5 ? vec3(0,1,0) : vec3(0,0,1);
  vN = normalize(mat3(modelMatrix)*normal);
  #else
  vec3 p = position;
  p.xz *= mix(1.0, iExt.y, p.y);
  vSc = vec3(length(instanceMatrix[0].xyz), length(instanceMatrix[1].xyz), length(instanceMatrix[2].xyz));
  // Static lot proxies reuse the unused travel field. Negative w tags
  // north/south offsets (in box widths) and the affected side (-W, +E).
  vec3 wallNormal = normal;
  if (iMov.w < 0.0 && p.x * iMov.z > 0.0) {
    p.x += mix(iMov.x, iMov.y, p.z + 0.5);
    wallNormal.z -= normal.x * (iMov.y - iMov.x) * vSc.x / vSc.z;
  }
  vL = p * vSc; vNl = normal;
  vec4 w = modelMatrix * instanceMatrix * vec4(p, 1.0);
  if (iMov.w > 0.5) {
    // a car body on a run (iMov: velocity x, z, phase, run length); it shrinks away where the run ends
    vec4 t = bdTravel(iMov.xy, iMov.z, iMov.w);
    vec3 c = (modelMatrix * instanceMatrix * vec4(0.0, 0.0, 0.0, 1.0)).xyz;
    w.xyz = c + (w.xyz - c) * smoothstep(1.0, 9.0, t.w) + t.xyz;
  }
  vN = normalize(mat3(modelMatrix) * mat3(instanceMatrix) * (wallNormal / vSc));
  #endif
  vW = w.xyz;
  vCol = iCol; vPar = iPar; vExt = iExt;
  vec4 mvPosition = viewMatrix * w;
  gl_Position = projectionMatrix * mvPosition;
  #include <fog_vertex>
}`;

const FRAG = /* glsl */`
${COMMON}
#include <fog_pars_fragment>
uniform float uWinGain;
varying vec3 vW; varying vec3 vL; varying vec3 vNl; varying vec3 vN; varying vec3 vSc;
varying vec4 vCol; varying vec4 vPar; varying vec4 vExt;

#ifdef TOWER_FACADE
${TOWER_SURFACE}
${TOWER_MATERIALS}
${TOWER_ROOMS}
#endif

// Homes: mostly warm lamps, the odd cool one, a television, an old green-white tube.
vec3 lightColour(float t) {
  return t < 0.30 ? vec3(1.0, 0.58, 0.27) : t < 0.60 ? vec3(1.0, 0.74, 0.46) : t < 0.78 ? vec3(1.0, 0.87, 0.68)
       : t < 0.90 ? vec3(0.82, 0.91, 1.0) : t < 0.96 ? vec3(0.46, 0.63, 1.0) : vec3(0.72, 1.0, 0.84);
}
// Offices: cool and neutral fluorescent floors, some warm ones.
vec3 officeColour(float t) {
  return t < 0.34 ? vec3(0.84, 0.92, 1.0) : t < 0.64 ? vec3(1.0, 0.93, 0.80) : t < 0.92 ? vec3(1.0, 0.77, 0.50) : vec3(0.74, 1.0, 0.88);
}

void main() {
  vec3 toCam = cameraPosition - vW; float d = length(toCam); vec3 V = toCam / d;
  vec3 N = normalize(vN);
  float style = vCol.a, seed = vPar.x;
  bool isRoof = vNl.y > 0.5;
  bool sideX = abs(vNl.x) > abs(vNl.z);
  float along = sideX ? vL.z : vL.x;
  float faceId = sideX ? (vNl.x > 0.0 ? 1.0 : 2.0) : (vNl.z > 0.0 ? 3.0 : 4.0);
  float h = vL.y, yW = vW.y, H = vSc.y;

  // ---- wall: breakup at two scales, damp streaks from the parapet, darker toward the pavement
  vec3 albedo = vCol.rgb;
  float n1 = vnoise(vec2(along * 0.09 + seed * 7.0, h * 0.06 + faceId * 3.0));
  float n2 = vnoise(vec2(along * 0.8 + seed, h * 0.3));
  albedo *= 0.74 + 0.34 * n1 + 0.12 * n2;
  if (h > H - 26.0) {
    float streak = vnoise(vec2(along * 1.7 + seed * 3.0, h * 0.05));
    albedo *= 1.0 - 0.38 * smoothstep(0.45, 0.9, streak) * smoothstep(H - 26.0, H, h);
  }
  albedo *= 0.82 + 0.18 * smoothstep(0.0, 9.0, h + (H < 9.0 ? 9.0 : 0.0));

  #ifdef TOWER_FACADE
    if (!isRoof && style < 1.5) {
      vec2 panel = vec2(along / (style < .5 ? 1.65 : 3.1), yW / (style < .5 ? .82 : 2.1));
      panel.x += .5 * mod(floor(panel.y),2.0) * step(style,.5);
      vec2 delta = .5-abs(fract(panel)-.5), aa = max(fwidth(panel),.005);
      vec2 seam = smoothstep(vec2(.025)-aa,vec2(.025)+aa,delta);
      float resolved = 1.0-smoothstep(.25,.85,max(aa.x,aa.y));
      float grain = h21(floor(panel)+seed);
      albedo *= mix(1.0,(.80+.39*grain)*(.64+.36*seam.x*seam.y),resolved);
    }
  #endif
  vec3 emis = vec3(0.0);
  float win = 0.0, f0 = 0.06, frameMask = 0.0, revealMask = 0.0;
  vec2 cell = vec2(0.0);
  #ifdef TOWER_FACADE
    vec3 opening = vec3(0.0);
  #endif

  if (!isRoof && style < 2.5) {
    float gH = vExt.x, fH = vPar.y, bW = vPar.z, litP = vPar.w;
    vec2 q = vec2(along / bW + 500.0, (h - gH) / fH);
    vec2 fw = fwidth(q);
    cell = floor(q); vec2 uv = q - cell;
    vec2 lo, hi;
    if (style < 0.5) { lo = vec2(0.25, 0.20); hi = vec2(0.75, 0.80); }
    else if (style < 1.5) { lo = vec2(0.035, 0.32); hi = vec2(0.965, 0.86); }
    else { lo = vec2(0.035, 0.045); hi = vec2(0.965, 0.80); f0 = 0.16; }
    #ifdef TOWER_FACADE
      opening = towerOpening(uv,vec2(bW,fH),lo,hi,fw,V,N,sideX,style<.5);
    #endif
    vec2 e = max(fw * 0.75, vec2(0.004));
    vec2 m2 = smoothstep(lo - e, lo + e, uv) * (1.0 - smoothstep(hi - e, hi + e, uv));
    win = m2.x * m2.y * step(gH, h) * (1.0 - smoothstep(H - 1.3, H - 0.9, h));
    // curtain wall: the spandrel between floors is glass too, slightly darker
    if (style > 1.5) { float sp = m2.x * step(hi.y, uv.y) * step(gH, h); albedo = mix(albedo, albedo * 0.55, sp); }
    else {
      // sill and lintel lines on masonry, floor bands on strip-window blocks
      float band = smoothstep(lo.y - 0.07, lo.y - 0.03, uv.y) * (1.0 - smoothstep(lo.y - 0.03, lo.y, uv.y));
      albedo *= 1.0 + 0.16 * band * step(gH, h);
      // up close: coursed masonry / concrete panels, a string course at each floor, a cornice
      float mpp = fwidth(h) + fwidth(along);                       // metres per pixel on the wall
      float nearW = 1.0 - smoothstep(0.02, 0.09, mpp);
      if (nearW > 0.001) {
        vec2 unit = style < 0.5 ? vec2(0.64, 0.30) : vec2(bW, fH * 0.5);
        vec2 bq = vec2(along / unit.x + step(0.5, fract(h / (unit.y * 2.0))) * 0.5 * step(style, 0.5), h / unit.y);
        vec2 bf = fract(bq);
        float bh = h21(floor(bq) + seed * 3.0);
        float joint = 1.0 - smoothstep(0.0, 0.035, min(bf.x, 1.0 - bf.x) * unit.x) * smoothstep(0.0, 0.03, min(bf.y, 1.0 - bf.y) * unit.y);
        albedo *= mix(1.0, (0.84 + 0.32 * bh) * (1.0 - 0.34 * joint), nearW * step(gH, h));
        float course = 1.0 - smoothstep(0.0, 0.05, uv.y * fH) ;
        albedo *= 1.0 + 0.22 * course * nearW * step(gH, h) * step(style, 0.5);
      }
      float cor = smoothstep(H - 1.25, H - 1.15, h);
      albedo = mix(albedo, albedo * 1.3 + 0.012, cor * step(8.0, H));
      albedo *= 1.0 - 0.4 * smoothstep(H - 1.9, H - 1.25, h) * (1.0 - cor) * step(8.0, H);   // shadow under the cornice
    }

    #ifdef TOWER_FACADE
    if (uWinGain > .001) {
      vec2 sight=vec2(sideX ? V.z : V.x,V.y)/max(.25,dot(V,N));
      emis = officeRooms(cell,uv,fw,lo,hi,sight,seed,faceId,vExt.w,litP)
           * win * (1.0-.70*opening.x) * uWinGain;
    }
    #else
    // ---- which windows are lit
    float hw = h21(cell + vec2(seed * 13.7 + faceId * 57.0, seed * 5.3));
    float hfl = h21(vec2(cell.y, seed * 91.7));
    float hc = h21(cell.yx + vec2(seed * 3.1, faceId * 11.0));
    float tB = h11(seed * 1.7 + 0.3);
    float kB = litP / 0.26;                  // how busy this building is tonight
    float p, br, brAvg; vec3 lc, lcAvg;
    if (style > 0.5) {
      // offices: whole floors lit, floors lit in runs of bays (one tenant working late, the cleaners), dark floors
      float a = 0.30 * kB, b = a + 0.34 * kB;
      float run = vnoise(vec2(cell.x * 0.30 + seed * 7.0 + faceId * 9.0, cell.y * 17.3));
      p = hfl < a ? 0.95 : hfl < b ? 0.9 * smoothstep(0.40, 0.56, run) : 0.035;
      float tf = h21(vec2(cell.y * 1.3 + 0.7, seed * 5.1));
      lcAvg = officeColour(tf > 0.5 ? fract(tf * 7.0) : tB);
      lc = lcAvg; brAvg = 0.75 + 0.9 * fract(tf * 13.0);
      br = brAvg * (0.8 + 0.4 * hc);
      // plant floors: a band of louvres with no windows at all
      float every = 11.0 + floor(h11(seed * 4.1) * 9.0);
      if (H > 50.0 && h > gH && mod(cell.y + floor(seed), every) < 1.0) { win = 0.0; p = 0.0; albedo *= 0.42 + 0.2 * step(0.5, fract(uv.y * 7.0)); }
    } else {
      // homes: scattered windows, and a stair or lift lobby lit on every floor
      p = min(litP * 1.7, 0.7) * (hfl > 0.82 ? 0.35 : 1.0);
      float core = step(h21(vec2(cell.x, seed * 7.7 + faceId * 3.0)), 0.05);
      p = mix(p, 0.93, core);
      lcAvg = lightColour(tB * 0.7);
      lc = mix(lightColour(h21(cell + 3.3) > 0.5 ? hc : tB * 0.7), vec3(0.80, 0.95, 0.88), core);
      brAvg = 1.2; br = mix(0.4 + 2.4 * hc * hc, 0.7, core);
    }
    float lit = step(hw, p);
    br *= 1.0 + 3.5 * step(0.955, h21(cell + 77.7));     // a few bare bulbs and floodlit rooms that clip
    float blind = h21(cell + vec2(9.1, seed));
    vec2 wuv = clamp((uv - lo) / (hi - lo), 0.0, 1.0);      // 0..1 inside the window opening
    float nearK = 1.0 - smoothstep(0.015, 0.09, max(fw.x, fw.y));   // 1 when a bay covers many pixels
    // the room behind the glass: ceiling light at the top, darker toward the floor, curtains, clutter
    float room = 0.32 + 0.95 * smoothstep(0.45, 1.0, wuv.y);
    float cur = step(h21(cell + 21.3), 0.45) * (1.0 - smoothstep(0.10, 0.20, min(wuv.x, 1.0 - wuv.x)));
    room = mix(room, 0.85, cur);
    float furn = step(0.5, h21(floor(vec2(wuv.x * 3.0, wuv.y * 2.5)) + cell * 7.0 + seed)) * (1.0 - smoothstep(0.25, 0.5, wuv.y));
    room *= 1.0 - 0.55 * furn;
    float bl = step(0.55, blind) * step(1.0 - (blind - 0.55) * 1.9, wuv.y);
    room = mix(room, 0.72 * (0.86 + 0.14 * step(0.5, fract(wuv.y * 16.0))), bl);
    float simple = (0.55 + 0.5 * smoothstep(0.15, 0.9, wuv.y)) * (wuv.y > 1.0 - blind * 0.7 ? 1.0 : 0.72);
    float iv = mix(simple, room, nearK);
    // frame, sash bars and the shadow of the reveal: only resolved up close
    float edge = min(min(wuv.x, 1.0 - wuv.x) * (hi.x - lo.x) * bW, min(wuv.y, 1.0 - wuv.y) * (hi.y - lo.y) * fH);   // metres to the opening's edge
    float bars = style < 0.5
      ? min(abs(wuv.y - 0.5) * (hi.y - lo.y) * fH, abs(wuv.x - 0.5) * (hi.x - lo.x) * bW + 100.0 * step(bW * (hi.x - lo.x), 1.5))
      : abs(fract(wuv.x * floor(max(bW * (hi.x - lo.x) / 1.4, 1.0)) + 0.5) - 0.5) * 1.4;
    float frame = (1.0 - smoothstep(0.05, 0.08, min(edge, bars + 0.03))) * nearK * win;
    float reveal = (1.0 - smoothstep(0.0, 0.28, (1.0 - wuv.y) * (hi.y - lo.y) * fH)) * nearK;
    float lodK = smoothstep(0.55, 1.5, max(fw.x, fw.y));
    vec3 eDetail = win * lit * lc * br * iv * (1.0 - frame) * (1.0 - 0.5 * reveal);
    vec3 eAvg = (hi.x - lo.x) * (hi.y - lo.y) * p * lcAvg * brAvg * 0.9 * step(gH, h);
    emis += mix(eDetail, eAvg, lodK) * uWinGain;
    frameMask = frame; revealMask = reveal * win;
    #endif

    // ---- ground floor: shopfronts and a sign band
    if (gH > 0.5 && h < gH) {
      float shopW = clamp(bW * 2.4, 5.0, 9.0);
      float sb = along / shopW + 300.0; float sc = floor(sb), su = sb - sc;
      float hs = h21(vec2(sc, seed * 77.0 + faceId));
      // not every building has shops: some have a lobby or a blank base with the odd lit bay
      float shopLit = step(hs, h11(seed * 2.3 + 0.7) < 0.66 ? 0.82 : 0.22);
      float aa = max(fwidth(sb), 0.002), ah = max(fwidth(h), 0.01);
      // piers between shops, a stall riser, glass to 3.05 m, then the fascia with the sign
      float pane = smoothstep(0.035 - aa, 0.035 + aa, su) * (1.0 - smoothstep(0.965 - aa, 0.965 + aa, su))
                 * smoothstep(0.5 - ah, 0.5 + ah, h) * (1.0 - smoothstep(3.05 - ah, 3.05 + ah, h));
      float nP = floor(shopW / 1.5);
      float mu = abs(fract(su * nP + 0.5) - 0.5) / nP * shopW;                      // metres to the nearest mullion
      float glassM = pane * smoothstep(0.03, 0.03 + aa * shopW + 0.01, mu);
      vec3 scol = lightColour(fract(hs * 7.3));
      // inside: ceiling lights high up, stock on shelves lower down, floor in shadow
      float ig = 0.30 + 0.85 * smoothstep(0.6, 3.0, h);
      float shelf = 0.72 + 0.4 * vnoise(vec2(along * 4.5 + seed * 9.0, floor(h / 0.42) * 3.7)) - 0.3 * step(fract(h / 0.42), 0.12);
      float goods = mix(1.0, shelf, step(h, 2.2) * step(0.35, fract(hs * 11.0)) * (1.0 - smoothstep(0.05, 0.3, aa * shopW)));
      float door = step(abs(su - (0.3 + 0.4 * fract(hs * 5.1))), 0.6 / shopW);          // a recessed door, darker
      emis += glassM * shopLit * scol * (0.7 + 1.9 * fract(hs * 3.7) * fract(hs * 3.7)) * ig * goods * (1.0 - 0.45 * door) * uWinGain;
      win = max(win, glassM);
      float hsg = h21(vec2(sc + 0.5, seed * 31.0 + faceId));
      float gx = (su - 0.14) / 0.72;
      float inSign = step(0.0, gx) * step(gx, 1.0) * step(3.4, h) * step(h, 3.95) * step(hsg, 0.62) * shopLit;
      float nG = 9.0 + floor(hsg * 40.0);
      float glyph = step(0.3, h21(vec2(floor(gx * nG), sc * 3.0 + seed))) * step(0.18, fract(gx * nG)) * step(0.12, fract((h - 3.4) / 0.55 * (1.0 + step(0.5, fract(hsg * 13.0))) ));
      vec3 sgc = 0.6 + 0.4 * cos(6.2832 * (hsg * 9.0 + vec3(0.0, 0.33, 0.67)));
      sgc = mix(sgc, vec3(1.0, 0.92, 0.8), step(0.6, fract(hsg * 17.0)));
      emis += inSign * mix(0.9, glyph * 2.6 + 0.12, 1.0 - smoothstep(0.02, 0.2, aa * shopW)) * sgc * uWinGain;
      albedo *= mix(0.55, 0.3, step(3.2, h));
    }
  }

  // ---- light on the wall
  float sunVis = smoothstep(vExt.z, vExt.z + 22.0, yW);
  float ndl = max(dot(N, normalize(uSunDir)), 0.0);
  float occ = isRoof ? 1.0 : mix(0.42, 1.0, smoothstep(0.0, 80.0, yW));
  vec3 irr = bdEnv(N, uEnvP.z) * occ + uAmb;
  vec3 light = uSunCol * ndl * sunVis + irr;
  light += vec3(1.0, 0.56, 0.26) * 0.42 * exp(-max(yW, 0.0) / 6.5) * (isRoof ? 0.0 : 1.0);   // street-lamp wash
  vec3 col = albedo * light;

  if (isRoof) {
    // wet roofing felt: dark, with a sheen of sky
    float fr = 0.03 + 0.97 * pow(1.0 - max(dot(V, N), 0.0), 5.0);
    col = vec3(0.045, 0.045, 0.05) * (0.7 + 0.5 * n1) * light + bdEnv(reflect(-V, N), 3.0) * fr * 0.55;
    if (H > 6.0 && style < 4.5) {
      // a real roof: lighter coping round the parapet, its shadow inside, patched felt, ponding
      vec2 hs = 0.5 * vSc.xz * vExt.y;
      float edge = min(hs.x - abs(vL.x), hs.y - abs(vL.z));
      float cop = 1.0 - smoothstep(0.3, 0.45, edge);
      float patchy = vnoise(vL.xz * 0.16 + seed * 5.0);
      col *= 0.75 + 0.6 * smoothstep(0.35, 0.7, patchy);
      col *= 1.0 - 0.45 * (1.0 - smoothstep(0.45, 1.6, edge)) * (1.0 - cop);
      col += bdEnv(reflect(-V, N), 1.5) * fr * 0.5 * smoothstep(0.62, 0.7, vnoise(vL.xz * 0.07 + seed * 9.0));
      col = mix(col, vCol.rgb * 0.55 * light, cop * step(style, 2.5) + cop * 0.5 * step(2.5, style));
    }
    if (style > 4.5 && style < 5.5) col = albedo * light * 0.55 + bdEnv(reflect(-V, N), 3.0) * fr * 0.22;   // pavement
  } else if (style < 2.5) {
    // glass: each pane tilts a hair, so the sky breaks into panels
    vec3 jit = vec3(h21(cell + 1.7), h21(cell + 4.1), h21(cell + 8.3)) - 0.5;
    vec3 Ng = normalize(N + jit * (style > 1.5 ? 0.07 : 0.035));
    vec3 R = reflect(-V, Ng);
    float fr = f0 + (1.0 - f0) * pow(1.0 - max(dot(V, Ng), 0.0), 5.0);
    vec3 refl = bdEnv(R, style > 1.5 ? 1.0 : 2.0) * mix(0.22, 1.0, smoothstep(-0.2, 0.06, R.y));
    vec3 glassCol = refl * fr * vec3(0.86, 0.93, 1.0) * (1.0 - 0.6 * revealMask) + vec3(0.010, 0.012, 0.016) * light;
    glassCol = mix(glassCol, (style < 0.5 ? vec3(0.16, 0.15, 0.14) : vec3(0.03, 0.032, 0.036)) * light, frameMask);
    #ifdef TOWER_FACADE
      if (uTowerSkyGain > 0.0) {
        // Shallow pane tilt breaks a continuous reflection at structural bays. Larger
        // blue and green bays belong to 1540 Broadway; the Astor curtain is dark bronze.
        vec3 ray = reflect(-V,normalize(N+jit*.019));
        vec3 tint = vExt.w == 1.0 ? mix(vec3(.47,.77,.86),vec3(.29,.49,.72),step(2.0,mod(floor(cell.x/3.0),4.0))) :
                    vExt.w == 2.0 ? vec3(.48,.45,.40) : vec3(.69,.78,.86);
        vec3 response = cityReflection(ray,vW) * tint * (.38+.55*pow(1.0-max(dot(V,N),0.0),3.0));
        glassCol = response + vec3(.010,.014,.018)*light;
        glassCol = mix(glassCol,vec3(.08)*light,frameMask*.70);
      }
      glassCol = mix(glassCol, albedo * light * .27, opening.x * .90);
      glassCol = mix(glassCol, albedo * light * 1.65, opening.y * .75);
      glassCol = mix(glassCol, albedo * light * 1.28, opening.z * .48);
    #endif
    col = mix(col, glassCol, win);
  } else if (style > 3.5 && style < 4.5) {
    // crown lit from below by floodlights
    emis += albedo * vec3(1.0, 0.78, 0.5) * (0.5 + 1.6 * exp(-h / max(H * 0.45, 2.0))) * (0.75 + 0.5 * n2);
  } else if (style > 5.5 && style < 6.5) {
    emis += vCol.rgb * (vPar.z > 50.0 ? 1.0 : 0.7 + 0.6 * step(0.35, fract(along / max(vPar.z, 0.1) + 0.5))) * uWinGain;
  } else if (style > 6.5 && style < 7.5) {
    // advertising screen or lit poster on its two large faces: invented artwork, no words, no marks.
    // iPar.y: seconds per advert (0 = a printed poster), iPar.w: brightness
    float fwid = sideX ? vSc.z : vSc.x;
    col = vec3(0.010, 0.010, 0.012) * light;
    if (fwid > 1.5) {
      vec2 su = vec2(along / fwid + 0.5, h / H);
      float bez = smoothstep(0.18, 0.26, min(min(su.x, 1.0 - su.x) * fwid, min(su.y, 1.0 - su.y) * H));
      float ad = vPar.y > 0.5 ? floor(uTime / vPar.y + seed * 3.0) : 0.0;
      float ha = h11(ad * 7.31 + seed * 17.0 + 1.0), hb = h11(ad * 3.17 + seed * 5.0 + 2.0);
      vec3 c1 = 0.5 + 0.5 * cos(6.2832 * (ha + vec3(0.0, 0.33, 0.67)));
      vec3 c2 = 0.5 + 0.5 * cos(6.2832 * (ha + 0.38 + 0.25 * hb + vec3(0.0, 0.33, 0.67)));
      vec3 c = mix(c1 * 0.12, c1 * 0.9, smoothstep(0.0, 1.0, su.y + 0.25 * sin(su.x * 3.0 + ha * 6.0)));
      vec2 pc = (su - vec2(0.28 + 0.44 * hb, 0.60)) * vec2(fwid / H, 1.0);
      float shape = hb < 0.34 ? 1.0 - smoothstep(0.23, 0.25, length(pc))
                  : hb < 0.67 ? step(abs(pc.x + pc.y * 0.7), 0.11) + step(abs(pc.x + pc.y * 0.7 - 0.3), 0.04)
                  : step(abs(pc.y + 0.08 * sin(pc.x * 9.0)), 0.13);
      c = mix(c, c2 * 1.25 + 0.12, clamp(shape, 0.0, 1.0));
      // two lines of blocks where the lettering would be
      float rowA = step(0.10, su.y) * step(su.y, 0.19), rowB = step(0.24, su.y) * step(su.y, 0.30);
      float gq = su.x * fwid / (H * 0.075);
      float glyph = step(0.22, h21(vec2(floor(gq), ad + seed + rowB * 5.0))) * step(0.18, fract(gq));
      float txt = (rowA * step(0.08, su.x) * step(su.x, 0.50 + 0.3 * ha) + rowB * step(0.08, su.x) * step(su.x, 0.30 + 0.3 * hb)) * glyph;
      c = mix(c, vec3(1.0, 0.98, 0.94), txt);
      emis += c * bez * vPar.w * uWinGain;
    }
  } else if (style > 7.5) {
    // name board: a row (or a stack, on a blade sign) of lit block letters from no alphabet
    float fwid = sideX ? vSc.z : vSc.x;
    col = vec3(0.012, 0.012, 0.014) * light;
    if (fwid > 0.8) {
      bool vert = H > fwid;
      float cw = vert ? fwid : H * 0.74;
      float major = vert ? (H - h) : along + 0.5 * fwid;
      float i = floor(major / cw), fm = fract(major / cw);
      vec2 g = vert ? vec2(along / fwid + 0.5, 1.0 - fm) : vec2(fm, h / H);
      vec2 gg = (g - vec2(0.15, 0.16)) / vec2(0.70, 0.68);
      float inb = step(0.0, gg.x) * step(gg.x, 1.0) * step(0.0, gg.y) * step(gg.y, 1.0);
      vec2 bc = floor(gg * vec2(3.0, 5.0));
      float bit = max(step(0.45, h21(bc + vec2(i * 7.0 + seed * 3.0, seed))), step(bc.x, 0.5));
      float sp = step(0.13, h21(vec2(i, seed * 9.0)));
      emis += vCol.rgb * inb * bit * sp * vPar.w * uWinGain;
    }
  }

  if (!isRoof && style > 8.5 && style < 9.5) {
    vec2 dial = vec2(along, h - H * .5) / (H * .43);
    float radius = length(dial), aa = max(fwidth(radius), .015);
    float disk = 1.0 - smoothstep(.94-aa, .94+aa, radius);
    float rim = 1.0 - smoothstep(1.02-aa, 1.02+aa, radius);
    float marks = smoothstep(.77, .85, radius) * smoothstep(.75, .95, cos(12.0 * atan(dial.x, dial.y)));
    float hands = max(step(abs(dial.x-.55*dial.y),.045)*step(0.0,dial.y)*step(dial.y,.65),
                      step(abs(dial.x+.8*dial.y),.06)*step(0.0,dial.y)*step(dial.y,.40));
    vec3 face = vec3(.72,.68,.50) * (1.0-max(marks,hands)*.94);
    col = mix(mix(col, vec3(.12)*light, rim),face*light,disk);
    emis += disk * face * min(uWinGain,.9);
  }
  vec3 bdLit = col, bdEmis = emis; float bdDist = d, bdY = yW, bdUp = -V.y;
  ${HAZE}
  ${OUTPUT}
}`;

export function makeFacadeMaterial(uniforms, sceneFog, tower = false, polygon = false) {
  return new THREE.ShaderMaterial({
    name: tower ? 'tower_facade' : 'backdrop_facade', uniforms, defines: {...hazeDefines(sceneFog), ...(tower ? {TOWER_FACADE:1} : {}), ...(polygon ? {POLYGON_FACADE:1} : {})},
    vertexShader: VERT, fragmentShader: FRAG,
    transparent: true, premultipliedAlpha: true, depthWrite: true, fog: !!sceneFog,
  });
}

// Unit box, x and z in [-0.5, 0.5], y in [0, 1], no bottom face.
export function makeUnitBox() {
  const g = new THREE.BufferGeometry();
  const P = [], Nn = [], I = [];
  const face = (n, a, b, c, d) => {
    const i = P.length / 3;
    for (const v of [a, b, c, d]) { P.push(...v); Nn.push(...n); }
    I.push(i, i + 1, i + 2, i, i + 2, i + 3);
  };
  const x0 = -0.5, x1 = 0.5, z0 = -0.5, z1 = 0.5;
  face([0, 0, 1], [x0, 0, z1], [x1, 0, z1], [x1, 1, z1], [x0, 1, z1]);
  face([0, 0, -1], [x1, 0, z0], [x0, 0, z0], [x0, 1, z0], [x1, 1, z0]);
  face([1, 0, 0], [x1, 0, z1], [x1, 0, z0], [x1, 1, z0], [x1, 1, z1]);
  face([-1, 0, 0], [x0, 0, z0], [x0, 0, z1], [x0, 1, z1], [x0, 1, z0]);
  face([0, 1, 0], [x0, 1, z1], [x1, 1, z1], [x1, 1, z0], [x0, 1, z0]);
  g.setAttribute('position', new THREE.Float32BufferAttribute(P, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(Nn, 3));
  g.setIndex(I);
  return g;
}
