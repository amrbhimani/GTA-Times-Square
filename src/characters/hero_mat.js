// Materials of the two hero characters (the lead and the Jensen cameo, hero.js): physically based, with normal and
// roughness maps, in the same lighting contract as the retro characters around them (retro/mat.js): the screens'
// night fill (uChFill), coloured light tinting a person only part of the way, and the same soft ceiling on diffuse and
// specular light so a white tank top under twenty lamps does not bloom. On top of that, per kind:
//   skin    a cheap subsurface warmth (light wraps a little past the terminator, reddened), a sheen of oil from the
//           roughness map, pores and lines from the normal map
//   cloth   cotton, denim and leather from their maps (leather gets a thin clear coat for its sheen), two-sided
//   hair    hair cards and lashes: hashed alpha (smoothed by the temporal filter), an anisotropic highlight along the
//           strand, vertex-coloured; fur: stacked shells of short coiled hair
//   eye     the eyeball turned to where it looks in the vertex shader (the cornea bulge goes with it), a wet clear coat,
//           the lids' shadow over its top, a small catch-light so the eyes are never dead
//   lens    the glasses' lenses: a faint tint and a reflection
import * as THREE from 'three';
import { CH_FILL } from './mats.js';

const DIFF_KNEE = 0.42, DIFF_MAX = 1.0, SPEC_KNEE = 0.55, SPEC_MAX = 1.4;   // a softer ceiling than the retro one: the shading of a white top survives
// The cloth maps' B marks leather inside one outfit texture (tools/kofi_v2/cloth_maps.py; the old outfit's maps have
// B = 0): it gets LEATHER_COAT and no cloth sheen there, as in ch_hero_cloth.gdshader. (B is not metalness: the
// outfit has no metal.)
const LEATHER_COAT = 0.024;   // DESIGN: a faint finish on worn leather (the old jacket's 0.15 read as satin)
// Cut the panels in bind space so the seams follow the skinned sleeves.
const TAILOR = `
  vec3 sew = vTailor;
  float coat = smoothstep(.22,.78,texture2D(roughnessMap,vRoughnessMapUv).b);
  float yoke = sew.y - 1.33 + .30*abs(sew.x);
  float seam = max(fwidth(yoke), .0007);
  float tape = 1. - smoothstep(.003,.003+seam,abs(yoke));
  float band = smoothstep(.987,1.,sew.y);
  vec3 leatherDye = mix(vec3(.20,.24,.31),vec3(3.8,.39,.29),
                       band*(1.-smoothstep(-seam,seam,yoke)));
  vec3 dyed = mix(diffuseColor.rgb * leatherDye, vec3(.44,.32,.18), tape*.83);
  // Ribbing on the knitted sleeve cuffs, filtered at distance.
  float rib = sin(sew.x * 940.) * (1. - smoothstep(.001,.004,fwidth(sew.x)));
  dyed *= 1. + .16 * rib * (1. - band);
  vec3 denim = mix(vec3(.40,.45,.41),vec3(.29,.32,.33),smoothstep(.8,.98,sew.y));
  vec3 sole = mix(vec3(.10,.09,.09),vec3(.64,.44,.27),smoothstep(.026,.031,sew.y));
  diffuseColor.rgb = mix(diffuseColor.rgb * mix(sole,denim,smoothstep(.11,.16,sew.y)),dyed,coat);
`;
const CLOTH_LEATHER = `#ifdef USE_ROUGHNESSMAP
  { float hLeather = texture2D( roughnessMap, vRoughnessMapUv ).b;
  #ifdef USE_CLEARCOAT
    material.clearcoat *= hLeather;
  #endif
  #ifdef USE_SHEEN
    material.sheenColor *= 1.0 - hLeather;
  #endif
  }
#endif`;
const f3 = (v) => v.toFixed(3);
// The lead3 skin (an earlier lead model, not shipped here), set by measurement against its source model with its own glTF material standing in
// the same place in the same light (tools/lead_motion.mjs face --ref: per skin pixel, lit colour over albedo colour;
// hue shift, saturation, value and the 10-90% value spread must agree within 6 degrees, x0.85-1.15 and x0.8-1.25 at
// midday, sunset and night). The source's look in daylight is its sky reflection on the skin (a standard material sees
// the whole sky at specular 1; this one is specular 0.6, so env 1.6), which the old chroma factor (0.66) imitated by
// greying the light, and that greyed the night too; and at night the screens' flat fill and the 1.3 shade fill lit the
// face evenly (pale, orange, flat: value x1.5, contrast x0.6 of the source's). Now: no chroma factor, the sky reflected
// as the source reflects it, no flat fill, a plain shade fill, a light wrap, and the diffuse ceiling raised so the lit
// side keeps its modelling. Before -> after against the source: night value x1.50 -> x0.99, contrast x0.61 -> x0.96,
// saturation x0.62 -> x1.02; midday and sunset stay within the limits.
let LEAD3_AMB = 0.9, LEAD3_CHROMA = 1.0, LEAD3_SSS = 0.06, LEAD3_ENV = 1.6, LEAD3_FILL = 0.42, LEAD3_KNEE = 0.3;
{ const m = typeof location !== 'undefined' && /[?&]skinq=([\d.,]+)/.exec(location.search); if (m) [LEAD3_AMB, LEAD3_CHROMA, LEAD3_SSS, LEAD3_ENV, LEAD3_FILL = 1, LEAD3_KNEE = 0] = m[1].split(',').map(Number); }   // (?skinq=amb,chroma,sss,env,fill,knee: for tuning against tools/lead_motion.mjs face --ref)
const COMMON = `
  reflectedLight.indirectDiffuse *= uHeroAmb;     // the sky and the street's bounce light in shade (more on skin: it is lit through, and dark skin is otherwise a silhouette)
  reflectedLight.indirectSpecular *= uHeroEnv;   // the sky's reflection, occluded by the street (the environment map has no buildings in it)
  { vec3 chFn = inverseTransformDirection( normalize( vNormal ), viewMatrix );
    reflectedLight.indirectDiffuse += uHeroFill * uChFill * diffuseColor.rgb * ( 0.42 + 0.58 * clamp( 0.5 + 0.5 * chFn.y, 0.0, 1.0 ) ) * ( vec3( 1.0 ) + 0.22 * chFn.x * vec3( 1.0, -0.15, -1.0 ) ); }
  // Soft shop-window edge light. Directional and view-dependent, so the folds
  // crossing a silhouette pick up different highlights as the shoulder turns.
  { float side = max(0.0, dot(normal, normalize(vec3(-0.75, 0.65, -0.18))));
    float rim = pow(1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0), 2.6);
    reflectedLight.indirectSpecular += uChFill * vec3(0.115,0.17,0.235) * rim * side;
  }
  { vec3 chW = vec3( 0.2126, 0.7152, 0.0722 );
    #ifdef HERO_LIGHT_SAT
    // (the light's colour only is held back: the skin keeps its own; desaturating the product greys brown skin)
    vec3 chA = max( diffuseColor.rgb, vec3( 0.02 ) ), chL = reflectedLight.directDiffuse / chA;
    reflectedLight.directDiffuse = mix( vec3( dot( chL, chW ) ), chL, uHeroSat ) * chA;
    #else
    reflectedLight.directDiffuse = mix( vec3( dot( reflectedLight.directDiffuse, chW ) ), reflectedLight.directDiffuse, uHeroSat );
    #endif
  }
  #ifdef HERO_CHROMA
  // (lead3) the skin as the source's own render shows it: its colour's strength against its brightness held to the
  // measured share (the hue kept: no tint); the albedo itself is the source's, unchanged
  { vec3 chW = vec3( 0.2126, 0.7152, 0.0722 );
    reflectedLight.directDiffuse = mix( vec3( dot( reflectedLight.directDiffuse, chW ) ), reflectedLight.directDiffuse, uHeroChroma );
    reflectedLight.indirectDiffuse = mix( vec3( dot( reflectedLight.indirectDiffuse, chW ) ), reflectedLight.indirectDiffuse, uHeroChroma ); }
  #endif
  { vec3 chD = reflectedLight.directDiffuse + reflectedLight.indirectDiffuse; float chM = max( chD.r, max( chD.g, chD.b ) );
    float chKn = ${f3(DIFF_KNEE)} + uHeroKnee;
    if ( chM > chKn ) { float chK = ( chKn + ${f3(DIFF_MAX - DIFF_KNEE)} * ( 1.0 - exp( -( chM - chKn ) / ${f3(DIFF_MAX - DIFF_KNEE)} ) ) ) / chM;
      reflectedLight.directDiffuse *= chK; reflectedLight.indirectDiffuse *= chK; }
    vec3 chSp = reflectedLight.directSpecular + reflectedLight.indirectSpecular; float chN = max( chSp.r, max( chSp.g, chSp.b ) );
    if ( chN > ${f3(SPEC_KNEE)} ) { float chK2 = ( ${f3(SPEC_KNEE)} + ${f3(SPEC_MAX - SPEC_KNEE)} * ( 1.0 - exp( -( chN - ${f3(SPEC_KNEE)} ) / ${f3(SPEC_MAX - SPEC_KNEE)} ) ) ) / chN;
      reflectedLight.directSpecular *= chK2; reflectedLight.indirectSpecular *= chK2; } }`;
const SSS = `reflectedLight.directDiffuse += irradiance * diffuseBRDF * ( 1.0 - F );
  #ifdef HERO_SSS
  { float hN = dot( geometryNormal, directLight.direction ); float hWr = saturate( ( hN + 0.5 ) / 1.5 );
    reflectedLight.directDiffuse += directLight.color * BRDF_Lambert( material.diffuseContribution ) * uHeroSss * max( hWr * hWr - dotNL, 0.0 );
    // light through the thin parts (ears, nostrils) when it comes from behind
    reflectedLight.directDiffuse += directLight.color * material.diffuseContribution * uHeroSss * 1.6 * hThinG * pow( saturate( dot( -directLight.direction, geometryViewDir ) ), 2.0 );
  }
  #endif`;

// A normalized, channel-dependent diffuse terminator for the curved transition under the jaw.
// Longer-wavelength light travels farther in skin. The geometry and incoming light direction
// still determine where the terminator falls.
const JAW_DIFFUSION = `
  if (hJawG > 0.) {
    float nDotL = dot(geometryNormal, directLight.direction);
    vec3 spread = vec3(.40, .29, .22);
    vec3 diffuseWrap = (nDotL + sqrt(nDotL*nDotL + spread*spread))
                     / (1. + sqrt(1. + spread*spread));
    reflectedLight.directDiffuse += hJawG * smoothstep(-.70, -.40, nDotL)
             * directLight.color * diffuseBRDF * (1. - F) * (diffuseWrap - dotNL);
  }`;

function hook(m, kind, extra = {}) {
  const uni = { uHeroFill: { value: extra.fill ?? 1.0 }, uHeroKnee: { value: extra.knee ?? 0.0 }, uHeroAmb: { value: extra.amb ?? 1.0 }, uHeroEnv: { value: extra.env ?? 0.4 }, uHeroSat: { value: extra.sat ?? 0.6 }, uHeroSss: { value: new THREE.Color(...(extra.sss || [0.55, 0.16, 0.07])) } };
  m.userData.hero = uni;
  m.onBeforeCompile = (sh) => {
    sh.uniforms.uChFill = CH_FILL; Object.assign(sh.uniforms, uni, extra.uniforms || {});
    if (extra.chroma !== undefined) sh.uniforms.uHeroChroma = { value: extra.chroma };
    let fs = (extra.lightSat ? '#define HERO_LIGHT_SAT\n' : '') + (extra.chroma !== undefined ? '#define HERO_CHROMA\nuniform float uHeroChroma;\n' : '') + 'uniform vec3 uChFill;\nuniform float uHeroFill;\nuniform float uHeroKnee;\nuniform float uHeroSat;\nuniform float uHeroEnv;\nuniform float uHeroAmb;\nuniform vec3 uHeroSss;\n' + sh.fragmentShader;
    if (kind === 'skin') {
      const chunk = THREE.ShaderChunk.lights_physical_pars_fragment.replace('reflectedLight.directDiffuse += irradiance * diffuseBRDF * ( 1.0 - F );', SSS + (extra.jawDiffusion ? JAW_DIFFUSION : ''));
      if (extra.jawDiffusion) {
        // The city normally skips lights behind a surface normal. Admit precisely the
        // extra angles used by this material's diffuse lobe, including their shadows.
        const lightChunk = THREE.ShaderChunk.lights_fragment_begin.replaceAll(
          'dot( geometryNormal, directLight.direction ) > 0.0',
          'dot( geometryNormal, directLight.direction ) > (hJawG > 0. ? -.70 : 0.)');
        fs = 'float hJawG = 0.;\n' + fs.replace('#include <lights_fragment_begin>', lightChunk);
      }
      fs = '#define HERO_SSS\nfloat hThinG = 0.0;\n' + fs.replace('#include <lights_physical_pars_fragment>', chunk)
        .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n#ifdef USE_ROUGHNESSMAP\n hThinG = texture2D( roughnessMap, vRoughnessMapUv ).b;\n#endif');
    }
    fs = fs.replace('#include <aomap_fragment>', '#include <aomap_fragment>\n' + (extra.frag || '') + COMMON);
    if (extra.fragPars) fs = fs.replace('void main() {', extra.fragPars + '\nvoid main() {');
    if (extra.fragMap) fs = fs.replace('#include <map_fragment>', '#include <map_fragment>\n' + extra.fragMap);
    if (extra.fragPhysical) fs = fs.replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n' + extra.fragPhysical);
    sh.fragmentShader = fs;
    let vert = extra.vert || '', vertPars = extra.vertPars || '';
    if (extra.breath) {   // breathing: the chest and upper back rise and widen (bind-space position = the character's rest frame)
      sh.uniforms.uBreath = extra.breath; vertPars += '\nuniform float uBreath;';
      vert += `{ float hk = exp( -pow( ( position.y - 1.29 ) / 0.12, 2.0 ) ) * ( 1.0 - smoothstep( 0.17, 0.21, abs( position.x ) ) ) * ( position.z > 0.0 ? 1.0 : 0.45 );
        transformed += objectNormal * ( 0.0042 * hk * uBreath ); transformed.y += 0.0018 * smoothstep( 1.3, 1.45, position.y ) * ( 1.0 - smoothstep( 0.17, 0.21, abs( position.x ) ) ) * uBreath; }`;
    }
    if (vert) {
      let vs = sh.vertexShader.replace('void main() {', vertPars + '\nvoid main() {');
      vs = vs.replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\n' + (extra.vertNormal || '')).replace('#include <begin_vertex>', '#include <begin_vertex>\n' + vert);
      sh.vertexShader = vs;
    }
  };
  m.customProgramCacheKey = () => 'hero2_' + kind + (extra.lightSat ? '_ls' : '') + (extra.jawDiffusion ? '_jd' : '') + (extra.chroma !== undefined ? '_ch' : '');
  return m;
}

function tex(t, srgb) { if (!t) return null; t.flipY = false; t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace; t.anisotropy = 8; t.needsUpdate = true; return t; }

// T: the textures of one hero (hero.js loads them): head_albedo, head_normal, head_rough, body_*, cloth_*, jacket_*, hair, fur, eye
export function heroMaterials(T, key, info = {}) {
  // deep brown skin: no grey sheen lobe and less of the (blue) sky in its reflection, which read as an ashy cast
  const dark = key === 'kofi', lead2 = !!info.lead2, lead3 = !!info.lead3;
  const sss = [0.32, 0.1, 0.04];
  const N = (n) => { n.name = 'ch_hero_' + key + '_' + n.name; return n; };
  const breath = { value: 0 };
  // lead3: the source's own maps as they are (glTF normal map, its roughness in G); the light keeps its colour (uHeroSat 1); see LEAD3_* above
  const skin = (a, n, r, name) => hook(N(Object.assign(new THREE.MeshPhysicalMaterial({
    color: dark ? 0xe0c9bb : 0xffffff, map: tex(a, true), normalMap: tex(n), normalScale: lead3 ? new THREE.Vector2(1, -1) : new THREE.Vector2(1.4, -1.4), roughnessMap: tex(r), aoMap: lead3 ? null : r, aoMapIntensity: 0.65, roughness: 1, metalness: 0,
    side: lead2 ? THREE.DoubleSide : THREE.FrontSide,   // (lead2's scanned mesh has a few triangles wound the wrong way; lead3's are turned outward in the build)
    specularIntensity: 0.6, sheen: dark ? 0 : 0.12, sheenRoughness: 0.45, sheenColor: new THREE.Color(0.25, 0.22, 0.2),
  }), { name })), 'skin', lead3 ? { breath, env: LEAD3_ENV, sss: [LEAD3_SSS, LEAD3_SSS, LEAD3_SSS], amb: LEAD3_AMB, sat: 1.0, jawDiffusion: !info.lead4 && (name === 'head' || name === 'body'), chroma: LEAD3_CHROMA, fill: LEAD3_FILL, knee: LEAD3_KNEE }
    : { breath, env: dark ? 0.28 : 0.45, sss: lead2 ? [0.22, 0.07, 0.03] : sss, amb: dark ? 1.8 : 1.5, fill: 1.16, lightSat: true,
        // Cool reflected shop light on the cheek facing the street.
        frag: `{
          float bounce = max(dot(normal,normalize(vec3(.65,.38,.68))),0.);
          reflectedLight.indirectDiffuse += uChFill * diffuseColor.rgb * vec3(.29,.41,.53) * bounce;
        }` });
  const cloth = (a, n, orm, name, leather) => hook(N(Object.assign(new THREE.MeshPhysicalMaterial({
    map: tex(a, true), normalMap: tex(n), normalScale: new THREE.Vector2(1, -1), roughnessMap: tex(orm), aoMap: orm, aoMapIntensity: 1, roughness: 1, metalness: 0,
    side: THREE.DoubleSide, sheen: leather ? 0 : 0.12, sheenRoughness: 0.85, sheenColor: new THREE.Color(0.3, 0.3, 0.31), clearcoat: leather ? 0.15 : LEATHER_COAT, clearcoatRoughness: 0.5,
  }), { name })), leather ? 'leather' : 'cloth', { breath, env: 0.2, sat: 0.95,
    vertPars: 'varying vec3 vTailor;', vert: 'vTailor = position;',
    fragPars: 'varying vec3 vTailor;',
    fragMap: leather ? '' : TAILOR, fragPhysical: leather ? '' : CLOTH_LEATHER });
  const mats = {
    head: skin(T.head_albedo, T.head_normal, T.head_rough, 'head'),
    body: skin(T.body_albedo, T.body_normal, T.body_rough, 'body'),
    cloth: cloth(T.cloth_albedo, T.cloth_normal, T.cloth_orm, 'cloth', false),
    jacket: T.jacket_albedo ? cloth(T.jacket_albedo, T.jacket_normal, T.jacket_orm, 'jacket', true) : null,
    hair: hook(N(Object.assign(new THREE.MeshPhysicalMaterial({
      map: tex(T.hair, true), vertexColors: true, alphaHash: true, alphaTest: 0.42, side: THREE.DoubleSide, roughness: 0.42, metalness: 0,
      anisotropy: 0.75, anisotropyRotation: Math.PI / 2, specularIntensity: 0.7,
    }), { name: 'hair' })), 'hair', { sat: 0.6, env: 0.35 }),
    fur: T.fur ? hook(N(Object.assign(new THREE.MeshPhysicalMaterial({
      color: 0xffffff, alphaMap: (() => { const t = tex(T.fur); t.wrapS = t.wrapT = THREE.RepeatWrapping; return t; })(), vertexColors: true, alphaHash: true, alphaTest: 0.25,
      roughness: 0.8, metalness: 0, specularIntensity: 0.18, side: THREE.FrontSide,
    }), { name: 'fur' })), 'fur') : null,
    lens: N(Object.assign(new THREE.MeshPhysicalMaterial({ color: 0x9aa0a8, transparent: true, opacity: 0.06, roughness: 0.03, metalness: 0, depthWrite: false, specularIntensity: 0.6 }), { name: 'lens' })),
  };
  if (lead3 && !info.lead4) {
    mats.lids = skin(null, null, null, 'lids');
    mats.lids.vertexColors = true;
    mats.lids.roughness = .56;
  }
  if (mats.fur) mats.fur.userData.furColor = true;
  mats.breath = breath;
  return mats;
}

// one per character instance: the gaze is set per character every frame
export function eyeMaterial(T, key, eyes) {
  const u = { uEyeL: { value: new THREE.Vector3(...eyes[0]) }, uEyeR: { value: new THREE.Vector3(...eyes[1]) }, uGazeL: { value: new THREE.Matrix3() }, uGazeR: { value: new THREE.Matrix3() }, uEyeR0: { value: eyes.r || 0.0125 } };
  const m = new THREE.MeshPhysicalMaterial({ map: tex(T.eye, true), roughness: 0.3, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, specularIntensity: 0.6 });
  m.name = 'ch_hero_' + key + '_eye';
  hook(m, 'eye', {
    uniforms: u, sat: 0.6, env: 0.18,
    vertPars: 'uniform vec3 uEyeL;\nuniform vec3 uEyeR;\nuniform mat3 uGazeL;\nuniform mat3 uGazeR;\nvarying vec3 vHeroEye;',
    vertNormal: 'objectNormal = ( position.x > 0.0 ? uGazeL : uGazeR ) * objectNormal;',
    vert: '{ vec3 hEc = position.x > 0.0 ? uEyeL : uEyeR; vHeroEye = position - hEc; transformed = hEc + ( position.x > 0.0 ? uGazeL : uGazeR ) * ( transformed - hEc ); }',
    fragPars: 'varying vec3 vHeroEye;\nuniform float uEyeR0;',
    // the lids shade the top of the eye and its corners
    fragMap: '{ vec3 e = vHeroEye / uEyeR0; diffuseColor.rgb *= 0.85 * ( 1.0 - 0.6 * smoothstep( 0.0, 0.55, e.y ) ) * ( 1.0 - 0.35 * smoothstep( 0.5, 0.85, abs( e.x ) ) ) * ( 1.0 - 0.25 * smoothstep( -0.2, -0.6, e.y ) ); }',
    frag: '{ vec3 hR = reflect( -geometryViewDir, normal ); reflectedLight.directSpecular += vec3( 1.6 ) * pow( max( dot( hR, normalize( vec3( 0.28, 0.42, 1.0 ) ) ), 0.0 ), 1400.0 ) * smoothstep( -0.1, 0.4, vHeroEye.z / uEyeR0 ); }',
  });
  m.customProgramCacheKey = () => 'hero2_eye';
  m.userData.eye = u;
  return m;
}
