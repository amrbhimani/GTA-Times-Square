// Materials private to the characters: cloth, leather, skin, hair, eyes. Textures are drawn
// procedurally (deterministically) on canvases; nothing is downloaded.
import * as THREE from 'three';
import { makeLeadMats } from './lead_mats.js';

function h2(x, y, s) { let n = (Math.imul(x, 374761393) + Math.imul(y, 668265263) + Math.imul(s, 1274126177)) | 0; n = Math.imul(n ^ (n >>> 13), 1274126177); return ((n ^ (n >>> 16)) >>> 0) / 4294967296; }
// periodic value noise on a P x P lattice
function pnoise(x, y, P, s) {
  const xi = Math.floor(x), yi = Math.floor(y); let fx = x - xi, fy = y - yi; fx = fx * fx * (3 - 2 * fx); fy = fy * fy * (3 - 2 * fy);
  const m = (v) => ((v % P) + P) % P;
  const a = h2(m(xi), m(yi), s), b = h2(m(xi + 1), m(yi), s), c = h2(m(xi), m(yi + 1), s), d = h2(m(xi + 1), m(yi + 1), s);
  return a + (b - a) * fx + (c - a) * fy + (a - b - c + d) * fx * fy;
}
function normalFromHeight(N, hf, strength) {
  const c = document.createElement('canvas'); c.width = c.height = N; const ctx = c.getContext('2d'), img = ctx.createImageData(N, N), d = img.data;
  const H = new Float32Array(N * N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) H[y * N + x] = hf(x / N, y / N);
  for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
    const l = H[y * N + ((x + N - 1) % N)], r = H[y * N + ((x + 1) % N)], u = H[((y + N - 1) % N) * N + x], dn = H[((y + 1) % N) * N + x];
    let nx = (l - r) * strength, ny = (u - dn) * strength, nz = 1; const k = 1 / Math.hypot(nx, ny, nz); nx *= k; ny *= k; nz *= k;
    const i = (y * N + x) * 4; d[i] = (nx * 0.5 + 0.5) * 255; d[i + 1] = (ny * 0.5 + 0.5) * 255; d[i + 2] = (nz * 0.5 + 0.5) * 255; d[i + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.anisotropy = 8; t.colorSpace = THREE.NoColorSpace;
  return t;
}
// damp sheen: surfaces that face the sky are darker and glossier, because it has just rained
// (breakup: false for a normal map that is an atlas, where a texel's neighbours are somebody's shoe)
export function wetPatch(m, amount, rough, dark, breakup = true) {
  m.onBeforeCompile = (sh) => {
    sh.fragmentShader = sh.fragmentShader.replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
      { vec3 chWn = inverseTransformDirection( normalize( vNormal ), viewMatrix );
        float chWet = smoothstep( 0.05, 0.85, chWn.y ) * ${amount.toFixed(3)};
        #if defined( USE_NORMALMAP ) && ${breakup ? 1 : 0}
          // the sheen is never even: worn, creased and soaked patches break it up at the scale of a hand
          vec4 chBr = texture2D( normalMap, vNormalMapUv * 0.23 + 0.37 );
          roughnessFactor *= 0.72 + 0.62 * smoothstep( 0.3, 0.7, chBr.r * 0.6 + chBr.g * 0.4 );
          chWet *= 0.55 + 0.9 * smoothstep( 0.35, 0.65, chBr.g );
        #endif
        roughnessFactor = mix( roughnessFactor, ${rough.toFixed(3)}, chWet );
        diffuseColor.rgb *= mix( 1.0, ${dark.toFixed(3)}, chWet ); }`);
    // Nothing a person wears may out-shine the light that falls on it. Dozens of unshadowed pool lights (lamps, headlights,
    // shop windows) add up on a coat or an umbrella and push it past paper white, where it blooms and reads as self-lit.
    // The diffuse and the specular return each roll off smoothly to a ceiling that stays under the bloom threshold
    // (about 3.1 in scene units), and the brightest returns lose some saturation the way an exposed photograph does.
    sh.uniforms.uChFill = CH_FILL;
    sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'uniform vec3 uChFill;\nvoid main() {').replace('#include <aomap_fragment>', `#include <aomap_fragment>
      { // the glow of the screens round the square: a soft fill from above and from the sides (redder from the east
        // faces, bluer from the west), so that somebody standing against a wall of screens is not a black cut-out
        vec3 chFn = inverseTransformDirection( normalize( vNormal ), viewMatrix );
        reflectedLight.indirectDiffuse += uChFill * diffuseColor.rgb * ( 0.42 + 0.58 * clamp( 0.5 + 0.5 * chFn.y, 0.0, 1.0 ) ) * ( vec3( 1.0 ) + 0.22 * chFn.x * vec3( 1.0, -0.15, -1.0 ) ); }
      { vec3 chD = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse;
        float chM = max( chD.r, max( chD.g, chD.b ) );
        if ( chM > ${DIFF_KNEE} ) {
          float chK = ( ${DIFF_KNEE} + ${(DIFF_MAX - DIFF_KNEE).toFixed(3)} * ( 1.0 - exp( -( chM - ${DIFF_KNEE} ) / ${(DIFF_MAX - DIFF_KNEE).toFixed(3)} ) ) ) / chM;
          float chS = mix( 1.0, 0.82, clamp( 1.0 - chK, 0.0, 1.0 ) );
          vec3 chW = vec3( 0.2126, 0.7152, 0.0722 );
          reflectedLight.directDiffuse = mix( vec3( dot( reflectedLight.directDiffuse, chW ) ), reflectedLight.directDiffuse, chS ) * chK;
          reflectedLight.indirectDiffuse = mix( vec3( dot( reflectedLight.indirectDiffuse, chW ) ), reflectedLight.indirectDiffuse, chS ) * chK;
        }
        vec3 chSp = reflectedLight.directSpecular + reflectedLight.indirectSpecular;
        float chN = max( chSp.r, max( chSp.g, chSp.b ) );
        if ( chN > ${SPEC_KNEE} ) {
          float chK2 = ( ${SPEC_KNEE} + ${(SPEC_MAX - SPEC_KNEE).toFixed(3)} * ( 1.0 - exp( -( chN - ${SPEC_KNEE} ) / ${(SPEC_MAX - SPEC_KNEE).toFixed(3)} ) ) ) / chN;
          reflectedLight.directSpecular *= chK2; reflectedLight.indirectSpecular *= chK2;
        } }`);
  };
  m.customProgramCacheKey = () => 'chwet4_' + amount + '_' + rough + '_' + dark + (breakup ? '' : '_atlas');
  return m;
}
// uChFill: the fill colour (scene units of reflected light for a white surface); characters/index.js sets it every frame
export const CH_FILL = { value: new THREE.Color(0, 0, 0) };
const DIFF_KNEE = '0.350', DIFF_MAX = 0.8, SPEC_KNEE = '0.500', SPEC_MAX = 1.3;

export function makeMats(G) {
  const tex = {};
  tex.fabric = normalFromHeight(512, (u, v) => {
    let h = 0.55 * pnoise(u * 5, v * 5, 5, 1) + 0.3 * pnoise(u * 11, v * 11, 11, 2) + 0.16 * pnoise(u * 24, v * 24, 24, 3);
    h += 0.035 * Math.sin(u * Math.PI * 2 * 90) * Math.sin(v * Math.PI * 2 * 90);
    return h;
  }, 5.5);
  tex.grain = normalFromHeight(256, (u, v) => 0.5 * pnoise(u * 40, v * 40, 40, 5) + 0.5 * pnoise(u * 90, v * 90, 90, 6), 1.6);
  tex.hairN = normalFromHeight(256, (u, v) => 0.7 * pnoise(u * 70, v * 3, 70, 7) + 0.3 * pnoise(u * 128, v * 6, 128, 8), 3.5);
  { // hair strand alpha / tint
    const N = 256, c = document.createElement('canvas'); c.width = c.height = N; const ctx = c.getContext('2d'), img = ctx.createImageData(N, N), d = img.data;
    for (let y = 0; y < N; y++) for (let x = 0; x < N; x++) {
      const s = 0.65 * pnoise(x / N * 96, y / N * 4, 96, 9) + 0.35 * pnoise(x / N * 128, y / N * 9 + 3, 128, 10), i = (y * N + x) * 4;
      const a = s > 0.5 ? 255 : 0, g = 150 + 105 * s;
      d[i] = g; d[i + 1] = a; d[i + 2] = g; d[i + 3] = 255;
    }
    ctx.putImageData(img, 0, 0); tex.hairA = new THREE.CanvasTexture(c); tex.hairA.wrapS = tex.hairA.wrapT = THREE.RepeatWrapping; tex.hairA.colorSpace = THREE.NoColorSpace;
  }
  const cloth = wetPatch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0, normalMap: tex.fabric, normalScale: new THREE.Vector2(0.9, 0.9) }), 0.75, 0.3, 0.7);
  cloth.name = 'ch_cloth';
  // coated nylon (raincoats, umbrella canopies): a sheen, not a mirror
  const gloss = wetPatch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.46, metalness: 0, normalMap: tex.fabric, normalScale: new THREE.Vector2(0.45, 0.45), envMapIntensity: 0.7 }), 0.6, 0.24, 0.82);
  gloss.name = 'ch_gloss';
  const leather = wetPatch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, metalness: 0, normalMap: tex.grain, normalScale: new THREE.Vector2(0.5, 0.5) }), 0.85, 0.17, 0.8);   // rain beads on the shoulders: a clear damp sheen there
  leather.name = 'ch_leather';
  const metal = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.34, metalness: 0.9 }); metal.name = 'ch_metal';
  const hair = wetPatch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.55, normalMap: tex.hairN, normalScale: new THREE.Vector2(1.2, 1.2) }), 0.5, 0.3, 0.85); hair.name = 'ch_hair';
  const hairfx = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.5, alphaMap: tex.hairA, alphaTest: 0.5, normalMap: tex.hairN, side: THREE.DoubleSide }); hairfx.name = 'ch_hairfx';
  const far = wetPatch(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.8, metalness: 0 }), 0.6, 0.45, 0.78); far.name = 'ch_far';
  const gunPoly = new THREE.MeshStandardMaterial({ color: 0x141517, roughness: 0.55, metalness: 0.1, normalMap: tex.grain, normalScale: new THREE.Vector2(0.4, 0.4) }); gunPoly.name = 'ch_gun_frame';
  const gunSteel = new THREE.MeshStandardMaterial({ color: 0x1d1f22, roughness: 0.33, metalness: 0.85 }); gunSteel.name = 'ch_gun_slide';

  // ---- eyes --------------------------------------------------------------------------------
  const eyeCache = new Map();
  function eye(iris = 0x4a3220) {
    if (eyeCache.has(iris)) return eyeCache.get(iris);
    const N = 128, c = document.createElement('canvas'); c.width = c.height = N; const g = c.getContext('2d');
    const gr = g.createRadialGradient(64, 64, 20, 64, 64, 64); gr.addColorStop(0, '#d2ccc3'); gr.addColorStop(0.7, '#bdb3a9'); gr.addColorStop(1, '#9a837c');
    g.fillStyle = gr; g.fillRect(0, 0, N, N);
    const col = new THREE.Color(iris).convertLinearToSRGB(), css = (k) => `rgb(${Math.round(Math.min(255, col.r * 255 * k))},${Math.round(Math.min(255, col.g * 255 * k))},${Math.round(Math.min(255, col.b * 255 * k))})`;
    g.fillStyle = '#1a120c'; g.beginPath(); g.arc(64, 64, 30, 0, 7); g.fill();
    const ig = g.createRadialGradient(64, 64, 8, 64, 64, 28); ig.addColorStop(0, css(1.5)); ig.addColorStop(1, css(0.7));
    g.fillStyle = ig; g.beginPath(); g.arc(64, 64, 28, 0, 7); g.fill();
    g.strokeStyle = css(0.45); g.lineWidth = 1; for (let i = 0; i < 40; i++) { const a = i / 40 * Math.PI * 2; g.beginPath(); g.moveTo(64 + Math.cos(a) * 12, 64 + Math.sin(a) * 12); g.lineTo(64 + Math.cos(a) * 27, 64 + Math.sin(a) * 27); g.stroke(); }
    g.fillStyle = '#050505'; g.beginPath(); g.arc(64, 64, 10, 0, 7); g.fill();
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace;
    const m = new THREE.MeshPhysicalMaterial({ map: t, roughness: 0.22, clearcoat: 0.7, clearcoatRoughness: 0.06, envMapIntensity: 0.55 }); m.name = 'ch_eye';
    eyeCache.set(iris, m); return m;
  }

  // ---- skin: a front-projected face texture (u = 0.5 + x/0.24, v = (y - 1.44)/0.4) ---------
  const skinCache = new Map();
  function skin(spec) {
    const key = [spec.skin, spec.hair?.color, spec.face?.stubble, spec.face?.brow].join('_');
    if (skinCache.has(key)) return skinCache.get(key);
    const N = 512, c = document.createElement('canvas'); c.width = c.height = N; const g = c.getContext('2d');   // 512 is 0.47 mm per texel across the face
    const X = (x) => (0.5 + x / 0.24) * N, Y = (y) => (1 - (y - 1.44) / 0.4) * N, S = (m) => m / 0.24 * N;
    const base = new THREE.Color(spec.skin), hsl = {}; base.getHSL(hsl);
    const _s = new THREE.Color(), css = (cc, a = 1) => { _s.copy(cc).convertLinearToSRGB(); return `rgba(${Math.round(_s.r * 255)},${Math.round(_s.g * 255)},${Math.round(_s.b * 255)},${a})`; };
    const tone = (dh, ds, dl) => new THREE.Color().setHSL((hsl.h + dh + 1) % 1, Math.min(1, Math.max(0, hsl.s + ds)), Math.min(1, Math.max(0, hsl.l + dl)));
    g.fillStyle = css(base); g.fillRect(0, 0, N, N);
    const blob = (x, y, r, cc, a, ry = r) => { g.save(); g.translate(X(x), Y(y)); g.scale(1, ry / r); const gr = g.createRadialGradient(0, 0, 0, 0, 0, S(r)); gr.addColorStop(0, css(cc, a)); gr.addColorStop(1, css(cc, 0)); g.fillStyle = gr; g.beginPath(); g.arc(0, 0, S(r), 0, 7); g.fill(); g.restore(); };
    // mottling
    for (let i = 0; i < 500; i++) { const x = (h2(i, 1, 3) - 0.5) * 0.2, y = 1.5 + h2(i, 2, 3) * 0.3; blob(x, y, 0.004 + 0.01 * h2(i, 3, 3), tone(h2(i, 4, 3) * 0.04 - 0.02, 0.08, (h2(i, 5, 3) - 0.55) * 0.09), 0.2); }
    const red = tone(-0.025, 0.14, -0.05), dark = tone(-0.01, 0.02, -0.16);
    for (const s of [1, -1]) {
      blob(0.044 * s, 1.638, 0.03, red, 0.3); blob(0.0325 * s, 1.68, 0.024, dark, 0.42, 0.014); blob(0.034 * s, 1.664, 0.02, tone(0.0, -0.05, -0.09), 0.3, 0.008);
      blob(0.0135 * s, 1.628, 0.01, dark, 0.35); blob(0.0075 * s, 1.6235, 0.0046, new THREE.Color(0x120805), 0.85, 0.003);   // nostrils
      blob(0.03 * s, 1.614, 0.014, dark, 0.2);                                                                              // fold beside the mouth
    }
    blob(0, 1.636, 0.014, red, 0.3); blob(0, 1.572, 0.03, dark, 0.3, 0.012); blob(0, 1.72, 0.05, tone(0, 0, 0.03), 0.25, 0.02);
    // contour: the sides of the face fall away from the light; shadow under the jaw
    { const gr = g.createLinearGradient(X(-0.085), 0, X(0.085), 0); const sh = css(tone(-0.01, 0.03, -0.14), 0.42), cl = css(tone(0, 0, 0), 0); gr.addColorStop(0, sh); gr.addColorStop(0.24, cl); gr.addColorStop(0.76, cl); gr.addColorStop(1, sh); g.fillStyle = gr; g.fillRect(0, Y(1.82), N, Y(1.555) - Y(1.82)); }
    blob(0, 1.553, 0.06, dark, 0.45, 0.012);
    // creases: upper lids, lines from the nose to the mouth, forehead, under the eyes
    g.save(); g.filter = 'blur(1.3px)'; g.lineCap = 'round';
    const crease = (pts, a, wd) => { g.strokeStyle = css(tone(-0.015, 0.06, -0.24), a); g.lineWidth = S(wd); g.beginPath(); g.moveTo(X(pts[0][0]), Y(pts[0][1])); g.quadraticCurveTo(X(pts[1][0]), Y(pts[1][1]), X(pts[2][0]), Y(pts[2][1])); g.stroke(); };
    for (const s of [1, -1]) {
      crease([[0.017 * s, 1.6835], [0.033 * s, 1.6895], [0.05 * s, 1.681]], 0.5, 0.0022);
      crease([[0.019 * s, 1.668], [0.033 * s, 1.6625], [0.047 * s, 1.668]], 0.3, 0.002);
      crease([[0.017 * s, 1.631], [0.027 * s, 1.62], [0.031 * s, 1.6]], 0.34, 0.0022);
      crease([[0.003 * s, 1.7], [0.008 * s, 1.692], [0.009 * s, 1.68]], 0.22, 0.003);
    }
    crease([[-0.04, 1.727], [0, 1.73], [0.04, 1.727]], 0.13, 0.0016); crease([[-0.036, 1.74], [0, 1.743], [0.036, 1.74]], 0.1, 0.0016);
    g.restore();
    for (let i = 0; i < 2600; i++) { const x = (h2(i, 11, 31) - 0.5) * 0.15, y = 1.56 + h2(i, 12, 31) * 0.2; g.fillStyle = css(tone(-0.01, 0.05, -0.2), 0.1 + 0.1 * h2(i, 13, 31)); g.fillRect(X(x), Y(y), 0.9, 0.9); }
    // lips
    const lip = tone(-0.03, 0.12, -0.1);
    g.fillStyle = css(lip, 0.8); g.beginPath();
    g.moveTo(X(-0.024), Y(1.6025)); g.quadraticCurveTo(X(-0.012), Y(1.6105), X(-0.004), Y(1.6095)); g.quadraticCurveTo(X(0), Y(1.6075), X(0.004), Y(1.6095)); g.quadraticCurveTo(X(0.012), Y(1.6105), X(0.024), Y(1.6025));
    g.quadraticCurveTo(X(0.01), Y(1.591), X(0), Y(1.591)); g.quadraticCurveTo(X(-0.01), Y(1.591), X(-0.024), Y(1.6025)); g.fill();
    g.strokeStyle = css(tone(-0.02, 0.05, -0.3), 0.9); g.lineWidth = S(0.0012); g.beginPath(); g.moveTo(X(-0.0245), Y(1.6025)); g.quadraticCurveTo(X(0), Y(1.6005), X(0.0245), Y(1.6025)); g.stroke();
    // eyebrows: short hairs along an arch
    const hc = new THREE.Color(spec.hair?.color ?? 0x241a12).multiplyScalar(0.8), bw = spec.face?.brow ?? 1;
    g.lineCap = 'round';
    for (const s of [1, -1]) for (let i = 0; i < 150; i++) {
      const t = h2(i, 7, 11), x = lerp(0.011, 0.056, t), y = 1.6975 + 0.0058 * Math.sin(t * 2.6) + (h2(i, 8, 11) - 0.5) * 0.0062 * bw * (1 - t * 0.6);
      g.strokeStyle = css(hc, 0.55 + 0.3 * h2(i, 9, 11)); g.lineWidth = S(0.0009);
      g.beginPath(); g.moveTo(X(x * s), Y(y)); g.lineTo(X((x + 0.0045) * s), Y(y + 0.0018 - t * 0.0026)); g.stroke();
    }
    // lash line along the lower edge of the socket, stubble
    if (spec.face?.stubble) for (let i = 0; i < 5200; i++) {
      const x = (h2(i, 1, 21) - 0.5) * 0.16, y = 1.535 + h2(i, 2, 21) * 0.095;
      const inMouth = Math.abs(x) < 0.028 && y > 1.59 && y < 1.6115; if (inMouth || (y > 1.613 + Math.abs(x) * 0.25 && Math.abs(x) < 0.045)) continue;
      g.fillStyle = css(hc, 0.2 * spec.face.stubble); g.fillRect(X(x), Y(y), 1.1, 1.3);
    }
    const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8;
    const m = wetPatch(new THREE.MeshPhysicalMaterial({ map: t, vertexColors: true, roughness: 0.56, metalness: 0, sheen: 0.25, sheenRoughness: 0.45, sheenColor: tone(-0.01, -0.1, 0.05).multiplyScalar(0.5), specularIntensity: 0.55, normalMap: tex.grain, normalScale: new THREE.Vector2(0.18, 0.18) }), 0.35, 0.36, 0.95);
    m.name = 'ch_skin'; skinCache.set(key, m); return m;
  }
  const lerp = (a, b, t) => a + (b - a) * t;
  const lead = makeLeadMats({ wetPatch, uWet: G?.mats?.uniforms?.uWetness ?? { value: 0.85 } });
  return { cloth, gloss, leather, metal, hair, hairfx, far, gunPoly, gunSteel, eye, skin, tex, lead };
}
