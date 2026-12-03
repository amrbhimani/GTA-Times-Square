// Godot exporter. Runs IN the game page (headless Chrome, see run.mjs): walks the built three.js scene and level
// data and sends the files described in godot/PORT.md to Node through write(path, stringOrArrayBuffer).
//
//   const { exportWorld } = await import('/tools/godot-export/export.js');
//   await exportWorld(window.__G, write, { log });
//
// Layout of this file: helpers -> texture/material registries -> scene collection -> chunk packing -> the
// smaller files (collision, lights, level) -> exportWorld(). Vehicles, characters and audio are a later phase:
// add them as further steps at the end of exportWorld() and reuse materialId() / the writers here.
import * as THREE from 'three';
import { DEFS, SETS } from '/src/materials/defs.js';
import { DISTRICTS } from '/src/data/city.js';

// groups exported as world geometry (top-level children of G.scene, by name)
export const STATIC_GROUPS = ['street', 'buildings', 'props', 'backdrop', 'river', 'billboards', 'landmarks', 'parked_cars'];
// light categories (the module that registered the light) that belong to the static world
// ('signal' = traffic signals, 'screens' = billboard screens: static positions, the Godot side drives their state)
const STATIC_LIGHT_CATS = new Set(['street', 'buildings', 'props', 'backdrop', 'river', 'billboards', 'landmarks', 'signal', 'screens']);

const sanitize = (s) => String(s).replace(/[^A-Za-z0-9_.-]+/g, '_').replace(/^_+|_+$/g, '') || 'x';
const r6 = (n) => (Number.isFinite(n) ? Math.round(n * 1e6) / 1e6 : n);
const hash = (s) => { let h = 2166136261; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); };

const TYPES = new Map([
  [Float32Array, 'f32'], [Uint8Array, 'u8'], [Uint8ClampedArray, 'u8'], [Int8Array, 'i8'],
  [Uint16Array, 'u16'], [Int16Array, 'i16'], [Uint32Array, 'u32'], [Int32Array, 'i32'],
]);
const CTORS = { f32: Float32Array, u8: Uint8Array, i8: Int8Array, u16: Uint16Array, i16: Int16Array, u32: Uint32Array, i32: Int32Array };

// ---------------------------------------------------------------------------------------------------------------
// JSON-safe copy of arbitrary game data (functions dropped, vectors to arrays, cycles cut)
export function plain(v, seen = new Set(), depth = 0) {
  if (v === null || v === undefined) return null;
  const t = typeof v;
  if (t === 'number') return Number.isFinite(v) ? v : null;
  if (t === 'string' || t === 'boolean') return v;
  if (t === 'function' || t === 'symbol') return undefined;
  if (depth > 24) return undefined;
  if (v.isVector2 || v.isVector3 || v.isVector4 || v.isQuaternion) return v.toArray().map(r6);
  if (v.isColor) return [r6(v.r), r6(v.g), r6(v.b)];
  if (v.isEuler) return [v.x, v.y, v.z].map(r6);
  if (v.isMatrix3 || v.isMatrix4) return v.elements.map(r6);
  if (v.isTexture || v.isObject3D || v.isMaterial || v.isBufferGeometry) return undefined;
  if (ArrayBuffer.isView(v)) return v.length <= 65536 ? Array.from(v, r6) : undefined;
  if (seen.has(v)) return undefined;
  seen.add(v);
  let out;
  if (v instanceof Map) out = [...v].map(([k, x]) => [plain(k, seen, depth + 1), plain(x, seen, depth + 1)]);
  else if (v instanceof Set) out = [...v].map((x) => plain(x, seen, depth + 1));
  else if (Array.isArray(v)) out = v.map((x) => { const p = plain(x, seen, depth + 1); return p === undefined ? null : p; });
  else {
    out = {};
    for (const k of Object.keys(v)) { if (k.startsWith('_')) continue; const p = plain(v[k], seen, depth + 1); if (p !== undefined) out[k] = p; }
  }
  seen.delete(v);
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
const ALL_PARTS = ['world', 'vehicles', 'mocap', 'audio'];

// opts.only: which parts to export (default all): 'world' | 'vehicles' | 'mocap' (rig, clips, characters) | 'audio'
export async function exportWorld(G, write, opts = {}) {
  const only = new Set(opts.only && opts.only.length ? opts.only : ALL_PARTS), WORLD = only.has('world');
  const log = opts.log || ((...a) => console.log(...a));
  const THREE_ = THREE;
  const stats = {
    chunks: 0, instancedChunks: 0, triangles: 0, instancedTriangles: 0, vertices: 0, bytes: 0,
    meshes: 0, instancedMeshes: 0, skipped: {}, skippedNames: [], liveTriangles: {}, groups: {}, lightsByCat: {}, collisionTags: {},
  };
  const skip = (why, n = 1) => { stats.skipped[why] = (stats.skipped[why] || 0) + n; };
  const sendText = async (path, obj) => { const s = typeof obj === 'string' ? obj : JSON.stringify(obj); stats.bytes += s.length; await write(path, s); };

  const renderer = G.renderer;
  const lodApi = G.lod;
  const cells = (lodApi?.cells || []).map((c) => ({ id: c.id, i: c.i, minX: c.minX, maxX: c.maxX, minZ: c.minZ, maxZ: c.maxZ, range: c.range }));
  const cellIndexById = new Map(cells.map((c) => [c.id, c.i]));
  const cellAt = (x, z) => (lodApi?.cellAt ? lodApi.cellAt(x, z) : 0);
  // every mesh that lod.js tracks, with its mode and own range ('ground' meshes are only marked by userData.lodCell)
  const lodInfo = new Map();
  for (const c of lodApi?.cells || []) for (const e of c.objs) lodInfo.set(e.obj, { cell: c.i, mode: e.mode, range: e.range });

  // =============================================================================================================
  // Textures
  const texBySource = new Map();   // three Source uuid -> record
  const texRecords = [];           // { id, tex, src|null }
  const texIds = new Set();
  function contentHash(img) {
    try {
      let h = 2166136261;
      if (img.data && ArrayBuffer.isView(img.data)) {
        const d = img.data, step = Math.max(1, Math.floor(d.length / 4096));
        for (let i = 0; i < d.length; i += step) { h ^= Math.round(d[i] * 255) & 255; h = Math.imul(h, 16777619); }
      } else {
        const c = new OffscreenCanvas(64, 64), g = c.getContext('2d', { willReadFrequently: true });
        g.drawImage(img, 0, 0, 64, 64);
        const px = g.getImageData(0, 0, 64, 64).data;
        for (let i = 0; i < px.length; i++) { h ^= px[i]; h = Math.imul(h, 16777619); }
      }
      return (h >>> 0).toString(36) + (img.naturalWidth || img.width || 0);
    } catch { return 'u' + texRecords.length; }
  }
  const unsupportedTex = [];
  const WRAP = { [THREE.RepeatWrapping]: 'repeat', [THREE.ClampToEdgeWrapping]: 'clamp', [THREE.MirroredRepeatWrapping]: 'mirror' };
  function imageUrlPath(img) {
    if (typeof HTMLImageElement !== 'undefined' && img instanceof HTMLImageElement && img.complete && img.naturalWidth > 0) {
      try { const u = new URL(img.currentSrc || img.src, location.href); if (u.origin === location.origin && u.pathname.startsWith('/assets/')) return decodeURIComponent(u.pathname); } catch { /* not a URL */ }
    }
    return null;
  }
  // the sampler description for one use of a texture; registers the image on first sight
  function samplerOf(tex) {
    if (!tex || !tex.isTexture) return null;
    const img = tex.image || tex.source?.data;
    if (tex.isRenderTargetTexture || tex.isCubeTexture || tex.isData3DTexture || tex.isDataArrayTexture || !img) {
      const kind = tex.isRenderTargetTexture || !img ? 'rendertarget' : tex.isCubeTexture ? 'cube' : 'array';
      unsupportedTex.push(kind + ':' + (tex.name || tex.uuid));
      return { tex: null, unsupported: kind };
    }
    const key = tex.source?.uuid || tex.uuid;
    let rec = texBySource.get(key);
    if (!rec) {
      const src = imageUrlPath(img);
      const hint = sanitize(tex.name || (src ? src.split('/').pop().replace(/\.[^.]+$/, '') : 'tex')).slice(0, 40);
      // ids are content-derived (not counters) so a partial re-run (--only=vehicles) agrees with the files already on disk
      let id = `${hint}_${src ? hash(src) : contentHash(img)}`;
      if (texIds.has(id)) id += '_' + texRecords.length;
      texIds.add(id);
      rec = { id, tex, img, src };
      texBySource.set(key, rec); texRecords.push(rec);
    }
    return {
      tex: rec.id,
      colorSpace: tex.colorSpace === THREE.SRGBColorSpace ? 'srgb' : 'linear',
      repeat: [tex.repeat.x, tex.repeat.y], offset: [tex.offset.x, tex.offset.y],
      wrap: [WRAP[tex.wrapS] || 'repeat', WRAP[tex.wrapT] || 'repeat'],
      flipY: !!tex.flipY, filter: tex.magFilter === THREE.NearestFilter ? 'nearest' : 'linear', mipmaps: !!tex.generateMipmaps,
      ...(tex.rotation ? { rotation: tex.rotation, center: [tex.center.x, tex.center.y] } : {}),
      ...(tex.channel ? { channel: tex.channel } : {}),
    };
  }
  async function encodePng(rec) {
    const img = rec.img;
    let w = img.naturalWidth || img.videoWidth || img.width, h = img.naturalHeight || img.videoHeight || img.height;
    if (!w || !h) throw new Error('empty image');
    const c = new OffscreenCanvas(w, h), g = c.getContext('2d');
    if (img.data && ArrayBuffer.isView(img.data)) {   // DataTexture
      const n = w * h, ch = Math.round(img.data.length / n), px = new Uint8ClampedArray(n * 4);
      const f = img.data instanceof Float32Array ? 255 : 1;
      for (let i = 0; i < n; i++) {
        const r = img.data[i * ch] * f, gg = ch > 1 ? img.data[i * ch + 1] * f : r, b = ch > 2 ? img.data[i * ch + 2] * f : r, a = ch > 3 ? img.data[i * ch + 3] * f : 255;
        px[i * 4] = r; px[i * 4 + 1] = ch > 1 ? gg : r; px[i * 4 + 2] = ch > 2 ? b : (ch > 1 ? 0 : r); px[i * 4 + 3] = a;
      }
      g.putImageData(new ImageData(px, w, h), 0, 0);
    } else g.drawImage(img, 0, 0, w, h);
    const blob = await c.convertToBlob({ type: 'image/png' });
    return { buf: await blob.arrayBuffer(), w, h };
  }

  // ---- uniform / value serialiser (materials)
  function ser(v, depth = 0) {
    if (v === null || v === undefined) return null;
    const t = typeof v;
    if (t === 'number') return Number.isFinite(v) ? r6(v) : null;
    if (t === 'boolean' || t === 'string') return v;
    if (t === 'function') return undefined;
    if (v.isTexture) { const s = samplerOf(v); return s ? { texture: s.tex, ...s, tex: undefined } : null; }
    if (v.isColor) return [r6(v.r), r6(v.g), r6(v.b)];
    if (v.isVector2 || v.isVector3 || v.isVector4 || v.isQuaternion) return v.toArray().map(r6);
    if (v.isMatrix3 || v.isMatrix4) return v.elements.map(r6);
    if (v.isEuler) return [v.x, v.y, v.z].map(r6);
    if (ArrayBuffer.isView(v)) return v.length <= 4096 ? Array.from(v, r6) : { skipped: 'array', length: v.length };
    if (Array.isArray(v)) return v.length <= 512 ? v.map((x) => { const s = ser(x, depth + 1); return s === undefined ? null : s; }) : { skipped: 'array', length: v.length };
    if (depth < 4 && t === 'object') {
      const o = {};
      for (const k of Object.keys(v)) { const s = ser(v[k], depth + 1); if (s !== undefined) o[k] = s; }
      return o;
    }
    return undefined;
  }
  const stripUndef = (o) => JSON.parse(JSON.stringify(o));   // drops the `tex: undefined` helper keys

  // =============================================================================================================
  // Materials
  const materials = {};            // id -> descriptor
  const matIdByObj = new Map();    // THREE.Material -> id
  const idByDescKey = new Map();   // descriptor JSON -> id
  const shaderSources = new Map(); // shader id -> { vert, frag }
  const customShaders = {};        // shader id -> { materials:[ids], uniforms:[names], attributes:[...] }
  const baseUniformKeys = new Set();
  for (const k of ['standard', 'physical', 'basic', 'lambert', 'phong']) for (const u of Object.keys(THREE.ShaderLib[k].uniforms)) baseUniformKeys.add(u);
  const LIGHT_UNIFORM = /^(directional|point|spot|rectArea|hemisphere|ambient|lightProbe|ltc_|fog|clipping|toneMapping|runoff|ptSampler|envMap|flipEnvMap|reflectivity|ior$|refractionRatio|boxProjection|cubeMapSize|backgroundBlurriness|backgroundIntensity|backgroundRotation)/;
  const RF_OWN = new Set(['tRfAlb', 'tRfNor', 'tRfArm', 'uRfScale', 'uRfTint', 'uRfTint2', 'uRfP0', 'uRfP1', 'uRfP2', 'uRfP3']);
  let rfShared = null;

  const matFamily = (m) => (m.userData?.rfName ? 'rf' : (m.isShaderMaterial ? 'shader' : m.isMeshPhysicalMaterial ? 'physical' : m.isMeshStandardMaterial ? 'standard' : m.isMeshBasicMaterial ? 'basic' : m.isMeshLambertMaterial ? 'lambert' : m.isMeshPhongMaterial ? 'phong' : (m.type || 'unknown')));
  const sideOf = (m) => (m.side === THREE.BackSide ? 'back' : m.side === THREE.DoubleSide ? 'double' : 'front');
  const blendOf = (m) => (m.blending === THREE.AdditiveBlending ? 'additive' : m.blending === THREE.NoBlending ? 'none' : m.blending === THREE.MultiplyBlending ? 'multiply' : m.blending === THREE.CustomBlending ? 'custom' : 'normal');
  const MAP_KEYS = ['map', 'normalMap', 'roughnessMap', 'metalnessMap', 'aoMap', 'emissiveMap', 'alphaMap', 'bumpMap', 'displacementMap', 'lightMap', 'clearcoatMap', 'clearcoatRoughnessMap', 'clearcoatNormalMap', 'transmissionMap', 'thicknessMap', 'specularIntensityMap', 'specularColorMap', 'sheenColorMap', 'sheenRoughnessMap', 'iridescenceMap', 'anisotropyMap', 'gradientMap'];

  // run the material's onBeforeCompile on a stock shader to learn what it adds (uniforms, GLSL), without side effects on the real program
  function probeCompile(m) {
    const kind = m.isMeshPhysicalMaterial ? 'physical' : m.isMeshStandardMaterial ? 'standard' : m.isMeshBasicMaterial ? 'basic' : m.isMeshLambertMaterial ? 'lambert' : m.isMeshPhongMaterial ? 'phong' : null;
    if (!kind) return null;
    const lib = THREE.ShaderLib[kind];
    const shader = { uniforms: THREE.UniformsUtils.clone(lib.uniforms), vertexShader: lib.vertexShader, fragmentShader: lib.fragmentShader, defines: {} };
    const before = new Set(Object.keys(shader.uniforms));
    const keepUD = m.userData; m.userData = { ...keepUD };
    try { m.onBeforeCompile(shader, renderer); } catch (e) { m.userData = keepUD; return { error: String(e && e.message || e) }; }
    m.userData = keepUD;
    const added = {};
    for (const k of Object.keys(shader.uniforms)) if (!before.has(k)) added[k] = shader.uniforms[k];
    return { shader, added };
  }
  const hasCustomCompile = (m) => m.onBeforeCompile !== THREE.Material.prototype.onBeforeCompile && !m.isShaderMaterial;

  // A shader id: the material's own name when it has a distinctive one; otherwise (unnamed, or one of the per-colour car paints)
  // materials with identical GLSL share an id, named after the first mesh / slot that used it.
  const shaderByGlsl = new Map();
  function shaderIdFor(m, hint, glslKey) {
    if (m.name && !/^carpaint_/.test(m.name)) return sanitize(m.name);
    let id = shaderByGlsl.get(glslKey);
    if (!id) {
      const base = /^carpaint_/.test(m.name || '') ? 'carpaint' : sanitize(hint || 'anon').replace(/^veh_/, 'car_');
      id = `${base}_${hash(glslKey).slice(-4)}`; shaderByGlsl.set(glslKey, id);
    }
    return id;
  }
  function buildDescriptor(m, hint) {
    const family = matFamily(m);
    const d = { family };
    d.name = m.name || '';
    d.color = m.color ? [r6(m.color.r), r6(m.color.g), r6(m.color.b)] : [1, 1, 1];
    d.opacity = m.opacity; d.transparent = !!m.transparent; d.side = sideOf(m);
    d.alphaTest = m.alphaTest || 0; d.depthWrite = m.depthWrite; d.depthTest = m.depthTest; d.blending = blendOf(m);
    d.vertexColors = !!m.vertexColors; d.toneMapped = m.toneMapped !== false; d.fog = m.fog !== false;
    if (m.polygonOffset) d.polygonOffset = [m.polygonOffsetFactor, m.polygonOffsetUnits];
    if (m.colorWrite === false) d.colorWrite = false;
    if (m.flatShading) d.flatShading = true;
    if (m.blending === THREE.CustomBlending) d.customBlend = { src: m.blendSrc, dst: m.blendDst, eq: m.blendEquation };
    if (m.isMeshStandardMaterial) {
      d.roughness = m.roughness; d.metalness = m.metalness;
      d.emissive = [r6(m.emissive.r), r6(m.emissive.g), r6(m.emissive.b)]; d.emissiveIntensity = m.emissiveIntensity;
      d.envMapIntensity = m.envMapIntensity; d.normalScale = [m.normalScale.x, m.normalScale.y];
      d.aoMapIntensity = m.aoMapIntensity;
    } else if (m.isMeshBasicMaterial) { /* colour only */ }
    if (m.isMeshPhysicalMaterial) {
      d.clearcoat = m.clearcoat; d.clearcoatRoughness = m.clearcoatRoughness; d.transmission = m.transmission; d.ior = m.ior;
      d.thickness = m.thickness; d.sheen = m.sheen; d.iridescence = m.iridescence; d.specularIntensity = m.specularIntensity;
      d.attenuationColor = m.attenuationColor ? [m.attenuationColor.r, m.attenuationColor.g, m.attenuationColor.b] : undefined; d.attenuationDistance = m.attenuationDistance;
    }
    const maps = {};
    for (const k of MAP_KEYS) if (m[k] && m[k].isTexture) { const s = samplerOf(m[k]); if (s) maps[k] = s; }
    if (Object.keys(maps).length) d.maps = maps;
    if (m.defines && Object.keys(m.defines).length) d.defines = plain(m.defines);
    const ud = {}; for (const k of Object.keys(m.userData || {})) if (k !== 'rf') { const p = plain(m.userData[k]); if (p !== undefined) ud[k] = p; }
    d.userData = ud;

    if (family === 'rf') {
      const name = m.userData.rfName, def = DEFS[name] || {};
      d.rf = { name, kind: m.userData.rfKind, opts: plain(m.userData.rfOpts) };
      d.def = { ...plain(def), ...(def.set ? { setPaths: plain(SETS[def.set]) } : {}) };
      const u = m.userData.rf || {};
      d.uniforms = {};
      for (const k of Object.keys(u)) {
        if (RF_OWN.has(k)) { const s = ser(u[k].value); if (s !== undefined) d.uniforms[k] = s; }
        else if (!rfShared) { /* collected below once */ }
      }
      if (!rfShared) {
        rfShared = {};
        for (const k of Object.keys(u)) if (!RF_OWN.has(k)) { const s = ser(u[k].value); if (s !== undefined) rfShared[k] = s; }
      }
      d.shader = 'rf';
    } else if (family === 'shader') {
      d.uniforms = {};
      for (const k of Object.keys(m.uniforms || {})) { const s = ser(m.uniforms[k]?.value); if (s !== undefined) d.uniforms[k] = s; }
      d.shader = shaderIdFor(m, hint, (m.vertexShader || '') + '\0' + (m.fragmentShader || ''));
      d.glsl = { vertex: m.vertexShader, fragment: m.fragmentShader };
      d.shaderType = m.isRawShaderMaterial ? 'raw' : 'shader';
      if (m.lights) d.lights = true;
    } else if (hasCustomCompile(m)) {
      const probe = probeCompile(m);
      const live = renderer?.properties?.get(m)?.uniforms || null;
      const src = (probe && probe.added) || {};
      const names = new Set([...Object.keys(src), ...(live ? Object.keys(live).filter((k) => !baseUniformKeys.has(k) && !LIGHT_UNIFORM.test(k)) : [])]);
      d.uniforms = {};
      for (const k of names) { const v = (live && live[k]) || src[k]; const s = ser(v && v.value !== undefined ? v.value : v); if (s !== undefined) d.uniforms[k] = s; }
      d.shader = shaderIdFor(m, hint, probe && probe.shader ? probe.shader.vertexShader + '\0' + probe.shader.fragmentShader : String(m.customProgramCacheKey?.() || ''));
      if (probe?.shader) d.glsl = { vertex: probe.shader.vertexShader, fragment: probe.shader.fragmentShader, note: 'stock three.js shader with this material\'s onBeforeCompile patches applied; #include <chunks> left unresolved' };
      if (probe?.error) d.probeError = probe.error;
      d.onBeforeCompile = true;
    }
    // GLSL goes to its own files (once per shader id), the descriptor keeps only the path
    if (d.glsl && d.shader) {
      const sid = sanitize(d.shader);
      const entry = shaderSources.get(sid);
      if (!entry) shaderSources.set(sid, { vertex: d.glsl.vertex, fragment: d.glsl.fragment, note: d.glsl.note });
      else if (entry.fragment !== d.glsl.fragment) { d.shaderVariantOf = sid; }
      d.glsl = { vertex: `shaders/${sid}.vert.glsl`, fragment: `shaders/${sid}.frag.glsl` };
    }
    return d;
  }

  function materialId(m, hint) {
    let id = matIdByObj.get(m);
    if (id) return id;
    const d = stripUndef(buildDescriptor(m, hint));
    const key = JSON.stringify(d);
    id = idByDescKey.get(key);
    if (!id) {
      let base = d.rf ? d.rf.name : (m.name || (hint ? sanitize(hint) : d.family));
      if (d.rf?.opts?.color !== undefined) base += '_' + new THREE.Color(d.rf.opts.color).getHexString();
      if (d.rf?.opts?.object) base += '_obj';
      base = sanitize(base);
      // deterministic ids (a partial re-run must agree with materials.json on disk): the rf name is already unique per variant,
      // everything else gets a short hash of its descriptor
      id = d.family === 'rf' ? base : base + '_' + hash(key).slice(-5);
      if (materials[id]) id += '_' + hash(key).slice(-4);
      let n = 2; const id0 = id;
      while (materials[id]) id = id0 + '_' + n++;
      materials[id] = { id, ...d };
      idByDescKey.set(key, id);
      const sid = d.shader;
      if (sid && d.family !== 'rf') {
        const c = customShaders[sid] || (customShaders[sid] = { family: d.family, materials: [], uniforms: new Set(), glsl: d.glsl });
        c.materials.push(id); for (const k of Object.keys(d.uniforms || {})) c.uniforms.add(k);
      }
    }
    matIdByObj.set(m, id);
    return id;
  }

  // =============================================================================================================
  // Collect parts
  G.scene.updateMatrixWorld(true);
  const groups = [];
  const groupNames = new Set(G.scene.children.map((c) => c.name));
  for (const name of STATIC_GROUPS) { const g = G.scene.children.find((c) => c.name === name); if (g) groups.push(g); }
  log(`[export] scene groups: ${[...groupNames].join(', ')}`);
  log(`[export] exporting: ${groups.map((g) => g.name).join(', ')}; lod cells: ${cells.length}, tracked objects: ${lodInfo.size}`);
  stats.skippedGroups = [...groupNames].filter((n) => !STATIC_GROUPS.includes(n));

  // the live scene's triangle count per group (visibility ignored), to compare with what is exported
  for (const g of G.scene.children) {
    let t = 0;
    g.traverse((o) => { if (!o.isMesh || !o.geometry?.attributes?.position) return; const n = (o.geometry.index ? o.geometry.index.count : o.geometry.attributes.position.count) / 3; t += o.isInstancedMesh ? n * o.count : n; });
    stats.liveTriangles[g.name] = Math.round(t);
  }
  const buckets = new Map();   // chunk key -> { meta, parts[] }
  const v3 = new THREE.Vector3(), box = new THREE.Box3(), m4 = new THREE.Matrix4(), m4b = new THREE.Matrix4();
  const attrSig = (geo) => Object.keys(geo.attributes).filter((k) => !isInstAttr(geo.attributes[k])).sort().map((k) => { const a = geo.attributes[k]; return `${k}:${a.itemSize}:${attrType(k, a)}`; }).join(',');
  const isInstAttr = (a) => !!(a.isInstancedBufferAttribute || a.data?.isInstancedInterleavedBuffer);
  const rawArray = (a) => (a.isInterleavedBufferAttribute ? a.data.array : a.array);
  const XFORM_ATTRS = new Set(['position', 'normal', 'tangent']);
  const attrType = (name, a) => (XFORM_ATTRS.has(name) ? 'f32' : (TYPES.get(rawArray(a).constructor) || 'f32'));

  function addPart(meta, part) {
    const key = JSON.stringify(meta);
    let b = buckets.get(key);
    if (!b) { b = { meta, parts: [] }; buckets.set(key, b); }
    b.parts.push(part);
  }

  function walk(o, groupName) {
    const tracked = lodInfo.has(o) || o.userData?.lodCell !== undefined;
    if (!o.visible && !tracked) { skip('hidden object'); stats.skippedNames.push('hidden:' + o.name); return; }
    if (o.isMesh) {
      if (o.isSkinnedMesh) skip('SkinnedMesh');
      else addMesh(o, groupName);
    } else if (o.isPoints || o.isLine || o.isSprite || o.isLineSegments) { skip(o.type); stats.skippedNames.push(o.type + ':' + o.name); }
    for (const c of o.children) walk(c, groupName);
  }

  function addMesh(mesh, groupName) {
    const geo = mesh.geometry;
    if (!geo || !geo.attributes?.position) { skip('mesh without position'); return; }
    const multi = Array.isArray(mesh.material);
    const mats = multi ? mesh.material : [mesh.material];
    const ranges = multi ? geo.groups.map((g) => ({ start: g.start, count: g.count, mi: g.materialIndex })) : [{ start: 0, count: Infinity, mi: 0 }];
    if (multi && !ranges.length) ranges.push({ start: 0, count: Infinity, mi: 0 });
    if (geo.morphAttributes && Object.keys(geo.morphAttributes).length) skip('morph targets ignored');
    const info = lodInfo.get(mesh);
    let cell = info ? info.cell : (mesh.userData.lodCell !== undefined ? cellIndexById.get(mesh.userData.lodCell) : null);
    if (cell === undefined) cell = null;
    const lod = info ? info.mode : (cell !== null ? 'ground' : 'always');
    const range = info && info.mode !== 'ground' ? Math.round(info.range * 100) / 100 : null;
    const isInst = !!mesh.isInstancedMesh, ibg = !!geo.isInstancedBufferGeometry && !isInst;
    for (const r of ranges) {
      const mat = mats[r.mi];
      if (!mat) continue;
      if (mat.visible === false) { skip('material.visible=false'); continue; }
      const mid = materialId(mat, mesh.name);
      const base = { group: groupName, lod, range, material: mid, cs: !!mesh.castShadow, rs: !!mesh.receiveShadow, ro: mesh.renderOrder | 0 };
      if (isInst || ibg) {
        const count = isInst ? mesh.count : (geo.instanceCount === Infinity ? 0 : geo.instanceCount);
        if (!count) { skip('empty instanced'); continue; }
        const instAttrs = Object.keys(geo.attributes).filter((k) => isInstAttr(geo.attributes[k])).sort();
        const meta = {
          ...base, inst: true, geo: geo.uuid, g: [r.start, r.count === Infinity ? -1 : r.count],
          ia: instAttrs.map((k) => k + ':' + geo.attributes[k].itemSize).join(','), ic: !!mesh.instanceColor,
          ...(ibg ? { wm: Array.from(mesh.matrixWorld.elements, r6) } : {}),
        };
        // cell: tracked, else the cell of the instances' centre
        let c = cell;
        if (c === null) {
          if (isInst) {
            box.makeEmpty();
            const step = Math.max(1, Math.floor(count / 512));
            for (let i = 0; i < count; i += step) { v3.set(mesh.instanceMatrix.array[i * 16 + 12], mesh.instanceMatrix.array[i * 16 + 13], mesh.instanceMatrix.array[i * 16 + 14]).applyMatrix4(mesh.matrixWorld); box.expandByPoint(v3); }
            box.getCenter(v3); c = cellAt(v3.x, v3.z);
          } else { geo.boundingBox || geo.computeBoundingBox(); box.copy(geo.boundingBox).applyMatrix4(mesh.matrixWorld).getCenter(v3); c = cellAt(v3.x, v3.z); }
        }
        meta.cell = c;
        addPart(meta, { mesh, geo, range: r, count, instanced: isInst });
        stats.instancedMeshes++;
        continue;
      }
      stats.meshes++;
      // plain mesh
      if (cell !== null || cells.length < 2) { addPart({ ...base, cell: cell ?? 0, ia: '', sig: attrSig(geo) }, { mesh, geo, range: r }); continue; }
      geo.boundingBox || geo.computeBoundingBox();
      box.copy(geo.boundingBox).applyMatrix4(mesh.matrixWorld);
      const seen = new Set();
      for (const [x, z] of [[box.min.x, box.min.z], [box.max.x, box.min.z], [box.min.x, box.max.z], [box.max.x, box.max.z]]) seen.add(cellAt(x, z));
      box.getCenter(v3); seen.add(cellAt(v3.x, v3.z));
      if (seen.size < 2) { addPart({ ...base, cell: cellAt(v3.x, v3.z), ia: '', sig: attrSig(geo) }, { mesh, geo, range: r }); continue; }
      // an untracked mesh spanning several cells: split its triangles by centroid, like lod.js does for the meshes it tracks
      for (const [c, ids] of splitTriangles(mesh, geo, r)) addPart({ ...base, cell: c, ia: '', sig: attrSig(geo) }, { mesh, geo, corner: ids });
    }
  }

  function splitTriangles(mesh, geo, r) {
    const idx = geo.index, pos = geo.attributes.position, total = idx ? idx.count : pos.count;
    const s = r.start, n = Math.min(r.count, total - s), nt = Math.floor(n / 3), e = mesh.matrixWorld.elements;
    const cellOf = new Int16Array(nt), counts = new Map();
    const px = (i) => pos.getX(i), py = (i) => pos.getY(i), pz = (i) => pos.getZ(i);
    for (let t = 0; t < nt; t++) {
      const a = idx ? idx.getX(s + t * 3) : s + t * 3, b = idx ? idx.getX(s + t * 3 + 1) : s + t * 3 + 1, c = idx ? idx.getX(s + t * 3 + 2) : s + t * 3 + 2;
      const x = (px(a) + px(b) + px(c)) / 3, y = (py(a) + py(b) + py(c)) / 3, z = (pz(a) + pz(b) + pz(c)) / 3;
      const wx = e[0] * x + e[4] * y + e[8] * z + e[12], wz = e[2] * x + e[6] * y + e[10] * z + e[14];
      const k = cellAt(wx, wz); cellOf[t] = k; counts.set(k, (counts.get(k) || 0) + 1);
    }
    const out = new Map(), fill = new Map();
    for (const [k, c] of counts) { out.set(k, new Uint32Array(c * 3)); fill.set(k, 0); }
    for (let t = 0; t < nt; t++) {
      const k = cellOf[t], arr = out.get(k); let w = fill.get(k);
      for (let j = 0; j < 3; j++) arr[w++] = idx ? idx.getX(s + t * 3 + j) : s + t * 3 + j;
      fill.set(k, w);
    }
    return out;
  }

  const t0 = performance.now();
  if (WORLD) for (const g of groups) { g.updateMatrixWorld(true); walk(g, g.name); }
  log(`[export] collected ${buckets.size} chunk buckets from ${stats.meshes} meshes + ${stats.instancedMeshes} instanced meshes in ${((performance.now() - t0) / 1000).toFixed(1)}s; ${Object.keys(materials).length} materials`);

  // =============================================================================================================
  // Packing
  // Which source vertices / indices does a part contribute?
  function prepPart(p) {
    const geo = p.geo, pc = geo.attributes.position.count, idx = geo.index;
    const total = idx ? idx.count : pc;
    let ids = p.corner || null;
    if (!ids && p.range && (p.range.start > 0 || p.range.count < total)) {
      const s = p.range.start, n = Math.floor(Math.min(p.range.count, total - s) / 3) * 3;
      ids = new Uint32Array(n);
      for (let i = 0; i < n; i++) ids[i] = idx ? idx.getX(s + i) : s + i;
    }
    if (!ids) return { nv: pc, srcOf: null, nIdx: total, ids: null };
    const remap = new Int32Array(pc).fill(-1), srcList = [], local = new Uint32Array(ids.length);
    for (let i = 0; i < ids.length; i++) { const s = ids[i]; let r = remap[s]; if (r < 0) { r = remap[s] = srcList.length; srcList.push(s); } local[i] = r; }
    return { nv: srcList.length, srcOf: Uint32Array.from(srcList), nIdx: ids.length, local };
  }

  // copy one attribute of a part into out (a typed array of the chunk), world-transformed when asked
  function copyAttr(name, a, prep, out, vb, tf) {
    const is = a.itemSize, nv = prep.nv, srcOf = prep.srcOf;
    const raw = rawArray(a), stride = a.isInterleavedBufferAttribute ? a.data.stride : is, off = a.isInterleavedBufferAttribute ? a.offset : 0;
    if (!XFORM_ATTRS.has(name)) {
      for (let i = 0; i < nv; i++) { const o = (srcOf ? srcOf[i] : i) * stride + off, d = (vb + i) * is; for (let q = 0; q < is; q++) out[d + q] = raw[o + q]; }
      return;
    }
    const fast = raw instanceof Float32Array;
    const read = fast ? null : [(i) => a.getX(i), (i) => a.getY(i), (i) => a.getZ(i), (i) => a.getW(i)];
    const e = tf ? tf.m.elements : null, ne = tf ? tf.n.elements : null;   // m: matrixWorld, n: normal matrix (3x3)
    for (let i = 0; i < nv; i++) {
      const s = srcOf ? srcOf[i] : i, o = s * stride + off, d = (vb + i) * is;
      let x, y, z;
      if (fast) { x = raw[o]; y = raw[o + 1]; z = raw[o + 2]; } else { x = read[0](s); y = read[1](s); z = read[2](s); }
      if (!tf) { out[d] = x; out[d + 1] = y; out[d + 2] = z; }
      else if (name === 'position') {
        out[d] = e[0] * x + e[4] * y + e[8] * z + e[12]; out[d + 1] = e[1] * x + e[5] * y + e[9] * z + e[13]; out[d + 2] = e[2] * x + e[6] * y + e[10] * z + e[14];
      } else {
        const nx = ne[0] * x + ne[3] * y + ne[6] * z, ny = ne[1] * x + ne[4] * y + ne[7] * z, nz = ne[2] * x + ne[5] * y + ne[8] * z;
        if (name === 'normal') { const l = Math.hypot(nx, ny, nz) || 1; out[d] = nx / l; out[d + 1] = ny / l; out[d + 2] = nz / l; }
        else { // tangent: direction by the upper 3x3 of the world matrix
          const tx = e[0] * x + e[4] * y + e[8] * z, ty = e[1] * x + e[5] * y + e[9] * z, tz = e[2] * x + e[6] * y + e[10] * z, l = Math.hypot(tx, ty, tz) || 1;
          out[d] = tx / l; out[d + 1] = ty / l; out[d + 2] = tz / l;
          if (is > 3) out[d + 3] = fast ? raw[o + 3] : read[3](s);
        }
      }
      if (is > 3 && name !== 'tangent') out[d + 3] = fast ? raw[o + 3] : read[3](s);
    }
  }

  // Pack geometry from parts (world space for plain meshes, local for instanced). Returns { blobs[], vertexCount, indexCount, bbox }
  function packGeometry(parts, world) {
    const preps = parts.map(prepPart);
    const first = parts[0].geo;
    const names = Object.keys(first.attributes).filter((k) => !isInstAttr(first.attributes[k])).sort();
    let nv = 0, ni = 0; for (const p of preps) { nv += p.nv; ni += p.nIdx; }
    const blobs = [], bbox = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
    for (const name of names) {
      const a0 = first.attributes[name], type = attrType(name, a0), out = new CTORS[type](nv * a0.itemSize);
      let vb = 0;
      for (let k = 0; k < parts.length; k++) {
        const a = parts[k].geo.attributes[name];
        let tf = null;
        if (world && XFORM_ATTRS.has(name)) { const mw = parts[k].mesh.matrixWorld; tf = { m: mw, n: new THREE.Matrix3().getNormalMatrix(mw) }; }
        copyAttr(name, a, preps[k], out, vb, tf);
        vb += preps[k].nv;
      }
      if (name === 'position') for (let i = 0; i < nv; i++) for (let q = 0; q < 3; q++) { const v = out[i * 3 + q]; if (v < bbox[q]) bbox[q] = v; if (v > bbox[q + 3]) bbox[q + 3] = v; }
      blobs.push({ name, itemSize: a0.itemSize, type, normalized: !!a0.normalized, array: out });
    }
    const itype = nv > 65535 ? 'u32' : 'u16', index = new CTORS[itype](ni);
    let w = 0, vb = 0;
    for (let k = 0; k < parts.length; k++) {
      const p = preps[k], geo = parts[k].geo, flip = world && parts[k].mesh.matrixWorld.determinant() < 0;
      const tri = p.nIdx / 3;
      for (let t = 0; t < tri; t++) {
        let a, b, c;
        if (p.srcOf) { a = p.local ? p.local[t * 3] : 0; b = p.local[t * 3 + 1]; c = p.local[t * 3 + 2]; }
        else if (geo.index) { a = geo.index.getX(t * 3); b = geo.index.getX(t * 3 + 1); c = geo.index.getX(t * 3 + 2); }
        else { a = t * 3; b = a + 1; c = a + 2; }
        index[w++] = a + vb; index[w++] = flip ? c + vb : b + vb; index[w++] = flip ? b + vb : c + vb;
      }
      vb += p.nv;
    }
    return { blobs, index, itype, vertexCount: nv, indexCount: ni, bbox };
  }

  // lay blobs out in one ArrayBuffer, 4-byte aligned; returns { buf, descs }
  function layout(sections) {
    let off = 0; const pos = sections.map((s) => { off = (off + 3) & ~3; const o = off; off += s.array.byteLength; return o; });
    const buf = new ArrayBuffer((off + 3) & ~3), u8 = new Uint8Array(buf);
    sections.forEach((s, i) => u8.set(new Uint8Array(s.array.buffer, s.array.byteOffset, s.array.byteLength), pos[i]));
    return { buf, pos };
  }

  const chunkEntries = [];
  const perId = new Map();
  const chunkIdFor = (meta) => {
    const base = sanitize(`${meta.group}_c${meta.cell}_${meta.lod}_${meta.material}`);
    const n = (perId.get(base) || 0); perId.set(base, n + 1);
    return n ? `${base}_${n}` : base;
  };

  async function writeChunk(b) {
    const { meta, parts } = b;
    const id = chunkIdFor(meta);
    const entry = {
      id, file: `world/${id}.bin`, group: meta.group, cell: meta.cell, lod: meta.lod, ...(meta.range !== null ? { range: meta.range } : {}),
      material: meta.material, castShadow: meta.cs, receiveShadow: meta.rs, renderOrder: meta.ro,
    };
    let buf, tris;
    if (!meta.inst) {
      const pk = packGeometry(parts, true);
      const secs = [...pk.blobs, { array: pk.index }];
      const L = layout(secs);
      entry.vertexCount = pk.vertexCount; entry.indexCount = pk.indexCount;
      entry.attributes = pk.blobs.map((s, i) => ({ name: s.name, itemSize: s.itemSize, type: s.type, offset: L.pos[i], normalized: s.normalized }));
      entry.index = { type: pk.itype, offset: L.pos[pk.blobs.length] };
      entry.instances = null; entry.bbox = pk.bbox.map(r6);
      buf = L.buf; tris = pk.indexCount / 3; stats.triangles += tris; stats.vertices += pk.vertexCount;
    } else {
      // base geometry once (parts share the geometry), then matrices and per-instance attributes of every part
      const pk = packGeometry([parts[0]], false);
      let count = 0; for (const p of parts) count += p.count;
      const mats = new Float32Array(count * 16);
      const first = parts[0].geo;
      const instNames = Object.keys(first.attributes).filter((k) => isInstAttr(first.attributes[k])).sort();
      const instBlobs = instNames.map((k) => { const a = first.attributes[k]; return { name: k, itemSize: a.itemSize, type: attrType(k, a), array: new CTORS[attrType(k, a)](count * a.itemSize) }; });
      const hasCol = parts[0].mesh.instanceColor; const colBlob = hasCol ? { name: 'instanceColor', itemSize: hasCol.itemSize, type: 'f32', array: new Float32Array(count * hasCol.itemSize) } : null;
      const rad = (first.boundingSphere || (first.computeBoundingSphere(), first.boundingSphere)).radius;
      const bb = [Infinity, Infinity, Infinity, -Infinity, -Infinity, -Infinity];
      let w = 0;
      for (const p of parts) {
        const mw = p.mesh.matrixWorld;
        for (let i = 0; i < p.count; i++) {
          if (p.instanced) m4.fromArray(p.mesh.instanceMatrix.array, i * 16).premultiply(mw); else m4.copy(mw);
          m4.toArray(mats, (w + i) * 16);
          const e = m4.elements, s = Math.max(Math.hypot(e[0], e[1], e[2]), Math.hypot(e[4], e[5], e[6]), Math.hypot(e[8], e[9], e[10])) * rad;
          const tx = e[12], ty = e[13], tz = e[14];
          if (tx - s < bb[0]) bb[0] = tx - s; if (ty - s < bb[1]) bb[1] = ty - s; if (tz - s < bb[2]) bb[2] = tz - s;
          if (tx + s > bb[3]) bb[3] = tx + s; if (ty + s > bb[4]) bb[4] = ty + s; if (tz + s > bb[5]) bb[5] = tz + s;
        }
        instBlobs.forEach((bl) => { const a = p.geo.attributes[bl.name], is = a.itemSize, src = rawArray(a); for (let i = 0; i < p.count * is; i++) bl.array[w * is + i] = src[i]; });
        if (colBlob) { const src = p.mesh.instanceColor; for (let i = 0; i < p.count * 3; i++) colBlob.array[w * 3 + i] = src ? src.array[i] : 1; }
        w += p.count;
      }
      const secs = [...pk.blobs, { array: pk.index }, { array: mats }, ...instBlobs, ...(colBlob ? [colBlob] : [])];
      const L = layout(secs), nb = pk.blobs.length;
      entry.vertexCount = pk.vertexCount; entry.indexCount = pk.indexCount;
      entry.attributes = pk.blobs.map((s, i) => ({ name: s.name, itemSize: s.itemSize, type: s.type, offset: L.pos[i], normalized: s.normalized }));
      entry.index = { type: pk.itype, offset: L.pos[nb] };
      const ia = [...instBlobs, ...(colBlob ? [colBlob] : [])];
      entry.instances = { count, matrixOffset: L.pos[nb + 1], attributes: ia.map((s, i) => ({ name: s.name, itemSize: s.itemSize, type: s.type, offset: L.pos[nb + 2 + i], normalized: false })) };
      entry.bbox = bb.map(r6);
      buf = L.buf; tris = (pk.indexCount / 3) * count; stats.instancedTriangles += tris; stats.instancedChunks++; stats.vertices += pk.vertexCount;
    }
    stats.chunks++;
    const g = stats.groups[meta.group] || (stats.groups[meta.group] = { chunks: 0, triangles: 0, instancedTriangles: 0 });
    g.chunks++; if (meta.inst) g.instancedTriangles += tris; else g.triangles += tris;
    stats.bytes += buf.byteLength;
    await write(entry.file, buf);
    chunkEntries.push(entry);
  }

  // ---- shared with the vehicle / character exporters (tools/godot-export/vehicles.js, characters.js)
  const ctx = { G, THREE, write, log, stats, plain, ser, materialId, samplerOf, packGeometry, layout, sendText, r6, sanitize, hash, only };
  let done = 0; const total = buckets.size, tp = performance.now();
  for (const [key, b] of buckets) {
    await writeChunk(b);
    buckets.delete(key);
    if (++done % 200 === 0) log(`[export] chunks ${done}/${total} (${((stats.bytes) / 1048576).toFixed(0)} MB)`);
  }
  log(`[export] ${done} chunks written in ${((performance.now() - tp) / 1000).toFixed(1)}s`);

  // =============================================================================================================
  // Vehicles, characters (materials of the later phases are registered here, before textures / materials are written)
  if (only.has('vehicles')) { const { exportVehicles } = await import('/tools/godot-export/vehicles.js'); await exportVehicles(ctx); }
  if (only.has('mocap')) { const { exportCharacters } = await import('/tools/godot-export/characters.js'); await exportCharacters(ctx); }

  // =============================================================================================================
  // Textures: write PNGs (or reference /assets paths), record descriptors
  const texturesJson = {};
  for (const rec of texRecords) {
    const base = { colorSpace: rec.tex.colorSpace === THREE.SRGBColorSpace ? 'srgb' : 'linear' };
    if (rec.src) { texturesJson[rec.id] = { ...base, src: rec.src, width: rec.img.naturalWidth, height: rec.img.naturalHeight }; continue; }
    try {
      const { buf, w, h } = await encodePng(rec);
      stats.bytes += buf.byteLength;
      await write(`textures/${rec.id}.png`, buf);
      texturesJson[rec.id] = { ...base, file: `textures/${rec.id}.png`, width: w, height: h, kind: rec.tex.isCanvasTexture ? 'canvas' : rec.tex.isDataTexture ? 'data' : 'image' };
    } catch (e) {
      texturesJson[rec.id] = { ...base, error: String(e && e.message || e) };
      log(`[export] texture ${rec.id} failed: ${e && e.message}`);
    }
  }
  await sendText('textures.json', texturesJson);
  log(`[export] textures: ${texRecords.length} (${texRecords.filter((r) => r.src).length} by /assets path)`);

  // shader sources
  for (const [sid, s] of shaderSources) {
    await sendText(`shaders/${sid}.vert.glsl`, (s.note ? `// ${s.note}\n` : '') + (s.vertex || ''));
    await sendText(`shaders/${sid}.frag.glsl`, (s.note ? `// ${s.note}\n` : '') + (s.fragment || ''));
  }
  await sendText('materials.json', materials);

  // =============================================================================================================
  // Collision (static only)
  if (WORLD) {
    const C = G.collision;
    const boxes = [], circles = [];
    for (const b of C.boxes) { stats.collisionTags[b.tag] = (stats.collisionTags[b.tag] || 0) + 1; if (b.tag === 'vehicle') continue; boxes.push({ minX: r6(b.minX), minY: r6(b.y0), minZ: r6(b.minZ), maxX: r6(b.maxX), maxY: r6(b.y1), maxZ: r6(b.maxZ), tag: b.tag }); }
    for (const c of C.circles) { stats.collisionTags['circle:' + c.tag] = (stats.collisionTags['circle:' + c.tag] || 0) + 1; if (c.tag === 'vehicle') continue; circles.push({ x: r6(c.x), z: r6(c.z), r: r6(c.r), y0: r6(c.y0), y1: r6(c.y1), tag: c.tag }); }
    await sendText('collision.json', { boxes, circles });
    stats.collision = { boxes: boxes.length, circles: circles.length };
  }

  // Lights (static categories)
  if (WORLD) {
    const R = G.render, handles = R.lights || [], gains = R.gains || {}, out = [];
    for (const h of handles) {
      stats.lightsByCat[h.cat] = (stats.lightsByCat[h.cat] || 0) + 1;
      if (!STATIC_LIGHT_CATS.has(h.cat)) continue;
      const o = {
        type: h.type, pos: h.pos.toArray().map(r6), color: [r6(h.color.r), r6(h.color.g), r6(h.color.b)], intensity: h.intensity,
        distance: h.distance, decay: 2, cat: h.cat, halo: !!h.halo, haloSize: h.haloSize, haloCore: h.haloCore, haloOnly: !!h.haloOnly, on: !!h.on, tod: gains[h.cat] ?? 1,
      };
      if (h.type === 'spot') { o.dir = h.dir.toArray().map(r6); o.angle = r6(h.angle); o.penumbra = r6(h.penumbra); }
      out.push(o);
    }
    await sendText('lights.json', out);
    stats.lights = out.length;
  }

  // Level
  if (WORLD) {
    const L = plain(G.level);
    L.districts = plain(DISTRICTS);
    await sendText('level.json', L);
  }

  // Manifest
  chunkEntries.sort((a, b) => (a.id < b.id ? -1 : 1));
  const customOut = {};
  for (const [k, v] of Object.entries(customShaders)) customOut[k] = { family: v.family, materials: v.materials, uniforms: [...v.uniforms], glsl: v.glsl };
  const manifest = {
    version: 1, exportedAt: new Date().toISOString(), level: G.level.id || 'city', cells,
    rfShared: rfShared || {}, lightGains: plain(G.render.gains || {}), customShaders: customOut,
    chunks: chunkEntries,
  };
  if (WORLD) await sendText('manifest.json', manifest);

  if (only.has('audio')) { const { exportAudio } = await import('/tools/godot-export/audio.js'); await exportAudio(ctx); }

  stats.materials = Object.keys(materials).length;
  stats.textures = texRecords.length;
  stats.unsupportedTextures = [...new Set(unsupportedTex)];
  stats.customShaders = Object.fromEntries(Object.entries(customOut).map(([k, v]) => [k, { family: v.family, materials: v.materials.length, uniforms: v.uniforms }]));
  return stats;
}
