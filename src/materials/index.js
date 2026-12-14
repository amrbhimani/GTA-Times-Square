// RUNOFF material library: physically based, world-space mapped, rain-soaked.
// See docs/CONTRACT.md section 5. Every material maps from world position (1 unit = 1 m), so
// geometry needs positions and normals only.
//
//   G.mats.get('brick_red')                        shared material
//   G.mats.get('metal_painted_red', { color })     cached colour variant
//   G.mats.get('rubber', { object: true })         same, mapped in object space (for things that move)
//   G.mats.objectSpace(material)                   the object-space twin of a material obtained from get()
//   G.mats.emissive(0xff8040, 6)                   lamp / sign / lit window
//   G.mats.uniforms.uWetness.value = 0..1          global rain state (default 0.85)
//   G.mats.puddleAt(x, z)                          standing water 0..1 (same field the shader draws)
import * as THREE from 'three';
import { makeNoiseTexture, makeFeatureTexture, makeProcSets, makeStreetLookup, puddleRaw, sidewalkRaw, puddleLevel, PUDDLE_SPAN } from './noise.js';
import { fragPars, patchShader } from './shader.js';
import { SETS, DEFS } from './defs.js';

const GROUND_KINDS = new Set([1, 2, 4, 5]);

function averageColor(img) {
  try {
    const c = document.createElement('canvas'); c.width = c.height = 16;
    const g = c.getContext('2d', { willReadFrequently: true }); g.drawImage(img, 0, 0, 16, 16);
    const d = g.getImageData(0, 0, 16, 16).data; const acc = new THREE.Color(0, 0, 0), t = new THREE.Color();
    for (let i = 0; i < d.length; i += 4) { t.setRGB(d[i] / 255, d[i + 1] / 255, d[i + 2] / 255, THREE.SRGBColorSpace); acc.r += t.r; acc.g += t.g; acc.b += t.b; }
    const n = d.length / 4; return acc.setRGB(acc.r / n, acc.g / n, acc.b / n);
  } catch { return new THREE.Color(0.2, 0.2, 0.2); }
}

// The street grade as a texture, for the surface shader's height-above-ground effects (kerb gutters, splash zones, ledge
// streaks): one texel per terrain node, G.gradeY there (which carries the edge heights on past the survey), bilinear
// like the terrain itself. Half floats resolve 8 mm at these heights. No terrain: a zero rectangle turns the lookup off.
function makeGradeTexture(G) {
  const t = G.terrain;
  if (!t) return { tRfGrade: { value: null }, uRfGradeRect: { value: new THREE.Vector4(0, 0, 0, 0) } };
  const data = new Uint16Array(t.cols * t.rows);
  for (let r = 0; r < t.rows; r++) for (let c = 0; c < t.cols; c++) data[r * t.cols + c] = THREE.DataUtils.toHalfFloat(G.gradeY(t.x0 + c * t.cellM, t.z0 + r * t.cellM));
  const tex = new THREE.DataTexture(data, t.cols, t.rows, THREE.RedFormat, THREE.HalfFloatType);
  tex.magFilter = tex.minFilter = THREE.LinearFilter; tex.needsUpdate = true;
  return { tRfGrade: { value: tex }, uRfGradeRect: { value: new THREE.Vector4(t.x0 - t.cellM / 2, t.z0 - t.cellM / 2, 1 / (t.cols * t.cellM), 1 / (t.rows * t.cellM)) } };
}

export async function create(G) {
  const uniforms = { uWetness: { value: G.params.wet !== undefined ? Number(G.params.wet) : 0.85 }, uTime: { value: 0 } };
  const specAA = G.params.specaa === '0' ? null : (() => { const a = (G.params.specaa || '').split(',').map(Number), d = [0.34, 0.12, 0.003, 0.03]; return d.map((v, i) => (a[i] > 0 ? a[i] : v)); })();
  const street = makeStreetLookup(G.level);
  const pars = fragPars(street.glsl);
  const planar = G.render && G.render.planar && G.render.planar.uniforms ? G.render.planar.uniforms : null;
  const shared = { tRfNoise: { value: makeNoiseTexture() }, tRfFeat: { value: makeFeatureTexture() }, uWetness: uniforms.uWetness, uTime: uniforms.uTime, uRfLow: { value: 0 }, uRfMip: (G.render && G.render.mipScale) || { value: 1 }, uRfCeil: { value: 1.3 }, ...makeGradeTexture(G) };
  // The wet ground's soft ceiling on mirrored light (shader.js rfPlanarRadiance) sits about at paper white for the
  // hour: low at night, where a screen is the brightest thing in the street, high by day, where the sky is.
  G.tod?.on?.((p) => { shared.uRfCeil.value = 1.2 + 6.0 * (p.sky?.gain ?? 0.3); }, 'mirror ceiling');
  const planarApi = G.render && G.render.planar ? G.render.planar : null;
  // Flag the mirror pass, so walls seen only as a blurred reflection skip their normal / roughness maps.
  const markPass = planarApi ? () => { shared.uRfLow.value = planarApi.rendering ? 1 : 0; } : null;
  if (planar) { shared.tPlanar = planar.tPlanar; shared.uPlanarMatrix = planar.uPlanarMatrix; shared.uPlanarOn = planar.uPlanarOn; }

  // ---- texture sets ------------------------------------------------------------------------
  const sets = makeProcSets();
  for (const k in sets) sets[k].avg = new THREE.Color(1, 1, 1);
  const pending = [];
  for (const [id, s] of Object.entries(SETS)) {
    // Full anisotropic filtering on colour and normal maps: streets and walls are seen at grazing angles
    // almost all the time, and without it they turn to mush a few metres out. (The GPU caps the value.)
    const o = { aniso: s.aniso || 16 };
    const set = { alb: G.assets.texture(s.alb, { ...o, srgb: true }), nor: G.assets.texture(s.nor, o), arm: G.assets.texture(s.arm, { aniso: 4 }), roughOnly: !!s.roughOnly, avg: new THREE.Color(0.2, 0.2, 0.2) };
    sets[id] = set; pending.push(set.alb, set.nor, set.arm);
  }
  // Wait for the scans (they are local files) so the first frame is already textured and the
  // average colours used for recolouring are known before any material is handed out.
  const t0 = performance.now();
  const loaded = (t) => t.image && (t.image.width > 0 || t.image.naturalWidth > 0);
  while (!pending.every(loaded) && performance.now() - t0 < 20000) await new Promise((r) => setTimeout(r, 25));
  for (const id of Object.keys(SETS)) if (loaded(sets[id].alb)) sets[id].avg = averageColor(sets[id].alb.image);

  // ---- material factory --------------------------------------------------------------------
  const cache = new Map();
  const col = (hex) => new THREE.Color(hex);
  function tintFor(def, set, override) {
    const t = new THREE.Vector3(1, 1, 1);
    if (set.proc) { const c = col(override ?? def.color ?? 0xffffff); t.set(c.r, c.g, c.b); }
    else {
      const a = set.avg, e = 1e-3;
      if (override !== undefined && override !== null && !def.paint) { const c = col(override); t.set(c.r / (a.r + e), c.g / (a.g + e), c.b / (a.b + e)); }
      else if (def.recolor && def.color !== undefined) {
        const c = col(def.color), k = def.recolor;
        t.set(1 + (c.r / (a.r + e) - 1) * k, 1 + (c.g / (a.g + e) - 1) * k, 1 + (c.b / (a.b + e) - 1) * k);
      }
    }
    return t.multiplyScalar(def.mul ?? 1).clampScalar(0, 6);
  }
  function build(name, opts) {
    const def = DEFS[name];
    if (def.emissive !== undefined) return api.emissive(opts && opts.color !== undefined ? opts.color : def.emissive, def.intensity);
    const set = sets[def.set], kind = def.kind || 0;
    const m = def.physical
      ? new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 1, metalness: 0, ior: def.ior || 1.5 })
      : new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
    m.name = name;
    const defines = { RF_KIND: kind };
    const terminal=G.level?.terminalJunction;
    if(terminal && (kind===1 || kind===4)) {
      defines.RF_TERMINAL_X = terminal.x.toFixed(1);
      defines.RF_TERMINAL_Z = terminal.z.toFixed(1);
    }
    if (planar && (GROUND_KINDS.has(kind) || kind === 3)) { defines.RF_PLANAR = ''; if (G.params.mirrorjit === '1') defines.RF_MIRROR_JITTER = ''; }
    // specular anti-aliasing on the ground (shader.js); ?specaa=0 switches it off, ?specaa=<floor>,<water floor>,<near m>,<far m> tunes it
    if (GROUND_KINDS.has(kind) && specAA) { defines.RF_SPECAA = specAA[0].toFixed(3); defines.RF_SPECAA_WATER = specAA[1].toFixed(3); defines.RF_SPECAA_NEAR = specAA[2].toFixed(4); defines.RF_SPECAA_FAR = specAA[3].toFixed(4); }
    if (opts && opts.object) defines.RF_OBJECT = '';
    if (def.see) {
      defines.RF_GLASS_T = '';
      m.transparent = true; m.depthWrite = false; m.blending = THREE.CustomBlending;
      m.blendSrc = THREE.OneFactor; m.blendDst = THREE.OneMinusSrcAlphaFactor; m.blendEquation = THREE.AddEquation;
    }
    if (def.offset) { m.polygonOffset = true; m.polygonOffsetFactor = -2; m.polygonOffsetUnits = -4; }
    m.defines = { ...(m.defines || {}), ...defines };
    const paintHex = opts && opts.color !== undefined && (def.paint || kind === 4) ? opts.color : def.paintColor;
    const pc = col(paintHex ?? 0xffffff);
    const rough = def.rough || [1, 0];
    const u = {
      ...shared,
      tRfAlb: { value: set.alb }, tRfNor: { value: set.nor }, tRfArm: { value: set.arm },
      uRfScale: { value: def.scale || 1 },
      uRfTint: { value: tintFor(def, set, kind === 4 ? undefined : opts && opts.color) },
      uRfTint2: { value: new THREE.Vector3(pc.r, pc.g, pc.b) },
      uRfP0: { value: new THREE.Vector4(rough[0], rough[1], def.metal || 0, def.nor ?? 1) },
      uRfP1: { value: new THREE.Vector4(def.por ?? 0.5, def.macro ?? 0.25, def.grime ?? 0.4, GROUND_KINDS.has(kind) ? (def.detail ?? 0.7) : (def.paint || 0)) },
      uRfP2: { value: new THREE.Vector4(def.wetHi ?? 0.5, def.wetLo ?? 0.14, def.relief ?? 0.4, def.paintRough ?? 0.5) },
      uRfP3: { value: new THREE.Vector4(set.roughOnly ? 1 : 0, def.opacity ?? 1, def.texMetal || 0, def.wet ?? 1) },
    };
    m.userData.rf = u; m.userData.rfKind = kind; m.userData.rfName = name; m.userData.rfOpts = opts || null;
    m.onBeforeCompile = (shader) => { Object.assign(shader.uniforms, u); patchShader(shader, pars); };
    m.customProgramCacheKey = () => 'rf1';
    if (markPass) m.onBeforeRender = markPass;
    // three's Material.clone() drops onBeforeCompile and the defines, which would leave a plain white
    // material. A clone of a library material is a fresh library material with the render state copied.
    m.clone = function () {
      const c = build(name, opts);
      for (const k of ['side', 'transparent', 'opacity', 'depthWrite', 'depthTest', 'alphaTest', 'visible', 'polygonOffset', 'polygonOffsetFactor', 'polygonOffsetUnits', 'shadowSide', 'colorWrite', 'envMapIntensity', 'flatShading']) c[k] = this[k];
      c.color.copy(this.color);
      return c;
    };
    return m;
  }

  const emissiveCache = new Map();
  let fixtureGain = 1;   // time of day: lamp lenses and light fittings (preset.glow.fixtures)
  const api = {
    isStub: false,
    names: Object.keys(DEFS),
    uniforms,
    // get(name) -> shared material; get(name, { color, object }) -> cached variant.
    get(name, opts) {
      if (!DEFS[name]) { console.warn('[mats] unknown material: ' + name); name = 'concrete_panel'; }
      const o = opts && (opts.color !== undefined || opts.object) ? opts : null;
      const key = name + (o ? '|' + (o.color !== undefined ? new THREE.Color(o.color).getHexString() : '') + (o.object ? '|o' : '') : '');
      let m = cache.get(key);
      if (!m) { m = build(name, o); cache.set(key, m); }
      return m;
    },
    // Emissive material for lamps, signs and lit windows. intensity is the HDR multiplier:
    // 2..4 a lit window, 6..10 a sign or lamp lens (blooms), 20+ a bare bulb.
    emissive(color, intensity = 6) {
      const key = new THREE.Color(color).getHexString() + ':' + intensity;
      let m = emissiveCache.get(key);
      if (!m) {
        m = new THREE.MeshStandardMaterial({ color: 0x000000, emissive: color, emissiveIntensity: intensity, roughness: 0.4, metalness: 0 });
        m.name = 'emissive'; m.userData.todBase = intensity; m.emissiveIntensity = intensity * fixtureGain; emissiveCache.set(key, m);
      }
      return m;
    },
    // Standing water 0..1 at a ground position (0 = none, about 0.5 and up = open water).
    puddleAt(x, z) {
      const wet = uniforms.uWetness.value; if (wet <= 0.001) return 0;
      const sw = G.surfaceAt ? G.surfaceAt(x, z) === 'sidewalk' : false;
      const raw = sw ? sidewalkRaw(x, z) : puddleRaw(x, z, street.js(x, z));
      return Math.min(1, Math.max(0, (raw - puddleLevel(wet)) / PUDDLE_SPAN));
    },
    // The object-space twin of a library material, for anything that moves (wheels, car trim, props that
    // get knocked over): its texture, grime and droplets then travel with the object instead of sliding over it.
    objectSpace(mat) {
      const n = mat && mat.userData && mat.userData.rfName; if (!n) return mat;
      return api.get(n, { ...(mat.userData.rfOpts || {}), object: true });
    },
    update(dt) { uniforms.uTime.value += dt; },
    // diagnostics
    sets, defs: DEFS,
  };
  // Time of day: how wet the ground is, and whether lamps and fittings glow (src/data/tod.js).
  G.tod?.on((p) => {
    if (G.params.wet === undefined) uniforms.uWetness.value = p.wetness;
    fixtureGain = p.glow.fixtures;
    for (const m of emissiveCache.values()) m.emissiveIntensity = m.userData.todBase * fixtureGain;
  }, 'materials');
  return api;
}
