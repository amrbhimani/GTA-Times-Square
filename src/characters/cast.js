// The street's people: MakeHuman bodies built by tools/cast (public/assets/characters/cast), each one atlas and two
// meshes, already in the game rig's rest pose. A pedestrian variant (specs.js) is a body plus its own colours of
// clothes and hair, and the things that variant carries: the dye is a vertex colour, so every variant of a body shares
// its textures, its material and its vertex data.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { BONES, BONE_INDEX, REST } from './rig.js';
import { PEDS, PED_BASE, PED_DRY } from './specs.js';
import { Builder } from './geo.js';
import { buildBelt, buildCarry, buildExtras } from './body.js';
import { wetPatch } from './mats.js';

const BASE = (import.meta.env && import.meta.env.BASE_URL) || '/', URL0 = BASE + 'assets/characters/cast/';
// tools/cast/build_cast.py ZONES
const SKIN = 0, TOP = 1, BOTTOM = 2, HAIR = 3, SHOES = 4, HAT = 5, EYE = 6, INNER = 7;
const ROUGH = [0.56, 0.88, 0.86, 0.62, 0.5, 0.9, 0.22, 0.86];
const DARK_HAIR = 3;         // exponent on the draw from PAL.hair: mostly the black and dark brown end
const SKIN_TONE = 0.74;     // MakeHuman's light skins are painted paler than skin is
const LOADS = 6;             // files fetched at once
const GREY = 0.5;            // the linear value dyed garments are baked at (build_cast.py dyed): a dye over it gives the colour asked for

// Colours, sRGB. DESIGN: a New York street in the cool half of the year: mostly dark and neutral, some strong ones.
const PAL = {
  top: [0x23262d, 0x1c2636, 0x3d4148, 0x5b2a2c, 0x34432f, 0x6b5a45, 0x8a8c8e, 0x2f4a6b, 0x7a3b22, 0xc9c4b8, 0x47324f, 0x24504e, 0xb08a32, 0x15161a, 0x93484a, 0x55687c],
  light: [0xe6e3dc, 0xcfd6df, 0xd9cdb8, 0xb7c7d4, 0x9fb09a, 0xd8b7b0, 0x8d99a6, 0x2b2e35],
  bottom: [0x2a3a55, 0x1d2a40, 0x3f5474, 0x22242a, 0x17181c, 0x4a4f55, 0x5d5444, 0x33373f, 0x2b3322],
  hair: [0x16110e, 0x241810, 0x3a2617, 0x553821, 0x7c5a34, 0xa8834f, 0x5a2a17], grey: [0x9b9890, 0xc4c1ba, 0x74716c],
  hat: [0x7c2f1d, 0x1d2944, 0x23262c, 0x3a4630, 0x8a8c90, 0xb08a1e, 0x5a2040], hardhat: [0xe0b21c, 0xe8e6df, 0xd8611a],
  work: [0x2a3a55, 0x5d5444, 0x3f5474],
};
const hash = (i, k) => { const x = Math.sin(i * 127.1 + k * 311.7 + 17.3) * 43758.5453; return x - Math.floor(x); };
const pick = (a, r) => a[Math.min(a.length - 1, Math.floor(r * a.length))];
const lin = (hex, k = 1 / GREY) => { const c = new THREE.Color(hex); return [Math.min(1, c.r * k), Math.min(1, c.g * k), Math.min(1, c.b * k)]; };

const isFemale = (s) => (s.voiceGroup ? s.voiceGroup === 'women' : (s.face?.nose ?? 1) < 0.9);   // (the hand-made variants name no voice; the women are drawn with the smaller nose)
// Who each pedestrian variant is: a body of the same sex, and colours. The dry twin of somebody with an umbrella is the
// same person (specs.js PED_DRY).
export function casting(variant, people) {
  const twin = variant < PED_BASE ? variant : PED_DRY.indexOf(variant), i = twin < 0 ? variant : twin;
  const spec = PEDS[variant], fem = isFemale(spec);
  const worker = spec.headwear === 'hardhat';
  const street = Object.keys(people).filter((k) => !people[k].role);
  let pool = street.filter((k) => (people[k].sex === 'f') === fem && (people[k].hat === 'hardhat') === worker);
  if (!pool.length) pool = street.filter((k) => people[k].hat !== 'hardhat');
  // walk the pool in turn, so no body is used twice before every one has been used once
  let nth = 0; for (let k = 0; k < i; k++) { const s = PEDS[k]; if (isFemale(s) === fem && (s.headwear === 'hardhat') === worker) nth++; }
  const id = pool[nth % pool.length], P = people[id], old = P.old, h = (k) => hash(i, k), dark = h(1) < 0.72;
  const top = worker ? pick(PAL.work, h(2)) : pick(dark ? PAL.top : PAL.light, h(2));
  return { id, i, fem, old, deep: P.deep, bulky: P.bulky, dyeTop: P.dyeTop, dyeBottom: P.dyeBottom, dye: {
    [TOP]: top, [BOTTOM]: worker ? top : pick(PAL.bottom, h(3)), [INNER]: pick(PAL.light, h(4)),
    [HAIR]: old ? pick(PAL.grey, h(5)) : pick(PAL.hair, Math.pow(h(5), P.fair ? 1 : DARK_HAIR)),
    [HAT]: P.hat === 'hardhat' ? pick(PAL.hardhat, h(6)) : pick(PAL.hat, h(6)),
  } };
}

// An officer: one of the police bodies, in uniform navy with a duty belt and a badge
const UNIFORM = 0x141a29, UNIFORM_LEGS = 0x10141f, BLACK_HAIR = 0x1a120d;
export function officer(variant, people) {
  const force = Object.keys(people).filter((k) => people[k].role === 'police'); if (!force.length) throw new Error('cast: nobody in the manifest is a police officer; run pnpm cast:build');
  const id = force[variant % force.length], P = people[id];
  return { id, i: 900 + variant, fem: P.sex === 'f', old: false, deep: P.deep, bulky: true, dyeTop: true, dyeBottom: true, dye: { [TOP]: UNIFORM, [BOTTOM]: UNIFORM_LEGS, [INNER]: 0xe6e3dc, [HAIR]: BLACK_HAIR, [HAT]: UNIFORM } };
}

export async function loadCast() {
  const res = await fetch(URL0 + 'manifest.json'); if (!res.ok) throw new Error(`cast: ${URL0}manifest.json: HTTP ${res.status}; build it with pnpm cast:build`);
  const people = (await res.json()).people, ids = Object.keys(people), bodies = {}, loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder);
  await Promise.all(Array.from({ length: LOADS }, async (_, w) => { for (let k = w; k < ids.length; k += LOADS) bodies[ids[k]] = prepare(await loader.loadAsync(URL0 + ids[k] + '.glb'), ids[k]); }));
  return makeCast(people, bodies);
}

function prepare(gltf, id) {
  const near = gltf.scene.getObjectByName('near'), mid = gltf.scene.getObjectByName('mid'), rest = gltf.parser.json.extras?.rest;
  if (!near || !mid || !rest) throw new Error(`cast: ${id}.glb is not a cast body; rebuild it with pnpm cast:build`);
  const m = near.material, map = m.map, normalMap = m.normalMap; map.anisotropy = 4;
  const mat = wetPatch(new THREE.MeshStandardMaterial({ map, normalMap, normalScale: new THREE.Vector2(0.8, 0.8), vertexColors: true, roughness: 1, metalness: 0, alphaTest: 0.5, side: THREE.DoubleSide }), 0.3, 0.42, 0.88, false);
  mat.name = 'ch_cast_' + id;
  const base = mat.onBeforeCompile, key = mat.customProgramCacheKey();
  mat.onBeforeCompile = (sh, r) => {
    base(sh, r);
    sh.vertexShader = sh.vertexShader.replace('void main() {', 'attribute vec4 surf;\nvarying vec3 vSurf;\nvoid main() {\n vSurf = surf.xyz;');
    sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'varying vec3 vSurf;\nvoid main() {')
      // what they carry has no place in the atlas (surf.z = 1): its own plain colour
      .replace('#include <map_fragment>', 'diffuseColor *= mix( texture2D( map, vMapUv ), vec4( 1.0 ), vSurf.z );')
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n normal = normalize( mix( normal, nonPerturbedNormal, vSurf.z ) );')
      .replace('#include <roughnessmap_fragment>', '#include <roughnessmap_fragment>\n roughnessFactor *= vSurf.x;')
      // light carried through skin: the shaded side of a face is warm, not grey
      .replace('#include <aomap_fragment>', '#include <aomap_fragment>\n reflectedLight.indirectDiffuse *= mix( vec3( 1.0 ), vec3( 1.16, 0.98, 0.92 ), vSurf.y );\n' +
        // coloured light (a red screen, a green shop front) tints people only half as much as it would a wall, as in
        // retro/mat.js: under neon a face and a coat keep their own colours; the light's brightness is kept
        ' { vec3 csA = max( diffuseColor.rgb, vec3( 0.015 ) ), csL = reflectedLight.directDiffuse / csA; reflectedLight.directDiffuse = diffuseColor.rgb * mix( vec3( dot( csL, vec3( 0.2126, 0.7152, 0.0722 ) ) ), csL, 0.5 ); }\n' +
        // the light is rolled off before it meets the skin, not after: a face in full sun keeps its features
        // (the glare with it, or a dark coat in the sun is grey)
        ' { vec3 csB = ( reflectedLight.directDiffuse + reflectedLight.indirectDiffuse ) / max( diffuseColor.rgb, vec3( 0.015 ) ); float csM = max( csB.r, max( csB.g, csB.b ) ), csK = 0.8; if ( csM > csK ) { float k = ( csK + 1.0 - exp( csK - csM ) ) / csM; reflectedLight.directDiffuse *= k; reflectedLight.indirectDiffuse *= k; reflectedLight.directSpecular *= k; } }');
  };
  mat.customProgramCacheKey = () => key + '_cast';
  return { id, near: near.geometry, mid: mid.geometry, rest, mat };
}

// what the variant carries, built by the code that builds it for everybody else, with a colour of its own
function props(spec, body, police) {
  const B = new Builder(BONE_INDEX, 0.7), all = B.slot('all'); B.slot = () => all;
  if (spec.carry) buildCarry(B, spec);
  if (spec.pack) buildExtras(B, { ...spec, scarf: undefined, build: { girth: 1.04, height: 1, shoulder: 1 }, top: { type: 'hoodie' } });
  if (police) {
    buildBelt(B, { build: { girth: 1.12 } }, true);
    B.box('metal', [0.085, 1.33, 0.152], [0.032, 0.042, 0.008], { color: [0.4, 0.31, 0.11], w: { spine3: 1 } });   // the badge, on the left breast
  }
  if (!all.idx.length) return null;
  const g = B.build(['all']).geometry; g.clearGroups(); g.deleteAttribute('aux');
  // a bag hangs from this body's hand, not from the rig's
  const d = {}; for (const n of ['handL', 'handR']) d[BONE_INDEX[n]] = body.rest[n] ? new THREE.Vector3(...body.rest[n]).sub(REST[n]) : new THREE.Vector3();
  const P = g.attributes.position, SI = g.attributes.skinIndex, SW = g.attributes.skinWeight;
  for (let i = 0; i < P.count; i++) { let x = 0, y = 0, z = 0; for (let k = 0; k < 4; k++) { const o = d[SI.getComponent(i, k)], w = SW.getComponent(i, k); if (o) { x += o.x * w; y += o.y * w; z += o.z * w; } } P.setXYZ(i, P.getX(i) + x, P.getY(i) + y, P.getZ(i) + z); }
  return g;
}
const u8 = (a, n, norm) => new THREE.BufferAttribute(a, n, norm);

export function makeCast(people, bodies) {
  const variants = new Map();
  // the vertex data of one level of detail of a variant: the body's own, plus its colours (and what it carries)
  function dress(body, lod, who, prop) {
    const src = body[lod], zone = src.attributes._zone, n = zone.count, col = new Uint8Array(n * 4), surf = new Uint8Array(n * 4), far = lod === 'mid' ? new Float32Array(n * 3) : null;
    const tint = {}; for (const z of [SKIN, SHOES, EYE]) tint[z] = [1, 1, 1];
    for (const z of [TOP, BOTTOM, INNER, HAIR, HAT]) tint[z] = lin(who.dye[z]);
    // garments that keep their own colours (recipe.json "dye": false) get only a slight shade of difference
    if (!who.dyeTop) { const k = 0.8 + 0.2 * hash(who.i, 9); tint[TOP] = [k, k * (0.94 + 0.06 * hash(who.i, 10)), k]; }
    if (!who.dyeBottom) tint[BOTTOM] = tint[TOP];
    const sk = (who.deep ? 0.88 : SKIN_TONE) + 0.12 * hash(who.i, 11); tint[SKIN] = [sk, sk * (0.93 + 0.05 * hash(who.i, 12)), sk * 0.92];
    for (let i = 0; i < n; i++) {
      const z = zone.getX(i), t = tint[z]; for (let k = 0; k < 3; k++) { col[i * 4 + k] = Math.round(t[k] * 255); if (far) far[i * 3 + k] = src.attributes.color.getComponent(i, k) * t[k]; }
      surf[i * 4] = Math.round(ROUGH[z] * 255); surf[i * 4 + 1] = z === SKIN ? 255 : 0;
    }
    const g = new THREE.BufferGeometry();
    for (const k of ['position', 'normal', 'uv', 'skinIndex', 'skinWeight']) g.setAttribute(k, src.attributes[k]);
    g.setIndex(src.index); g.setAttribute('surf', u8(surf, 4, true));
    // (three takes a four-component colour for one with alpha: three components in a four-byte stride)
    g.setAttribute('color', new THREE.InterleavedBufferAttribute(new THREE.InterleavedBuffer(col, 4), 3, 0, true)); if (far) g.setAttribute('farColor', new THREE.BufferAttribute(far, 3));
    return prop ? join(g, prop, body) : g;
  }
  function join(g, prop, body) {
    const n = prop.attributes.position.count, plain = (a, T, size, norm) => { const out = new T(a.count * size); for (let i = 0; i < a.count; i++) for (let k = 0; k < size; k++) out[i * size + k] = a.getComponent(i, k); return new THREE.BufferAttribute(out, size, norm); };
    const a = new THREE.BufferGeometry(), b = new THREE.BufferGeometry();
    for (const [k, s] of [['position', 3], ['normal', 3], ['uv', 2], ['skinWeight', 4], ['color', 3], ['surf', 4], ['farColor', 3]]) if (g.attributes[k]) a.setAttribute(k, plain(g.attributes[k], Float32Array, s));
    a.setAttribute('skinIndex', plain(g.attributes.skinIndex, Uint16Array, 4)); a.setIndex(new THREE.BufferAttribute(new Uint16Array(g.index.array), 1));
    const uv = new Float32Array(n * 2), surf = new Float32Array(n * 4); for (let i = 0; i < n; i++) { surf[i * 4] = 0.7; surf[i * 4 + 2] = 1; }
    b.setAttribute('position', prop.attributes.position); b.setAttribute('normal', prop.attributes.normal); b.setAttribute('uv', new THREE.BufferAttribute(uv, 2)); b.setAttribute('skinWeight', prop.attributes.skinWeight); b.setAttribute('color', prop.attributes.color);
    b.setAttribute('surf', new THREE.BufferAttribute(surf, 4)); if (g.attributes.farColor) b.setAttribute('farColor', prop.attributes.color); b.setAttribute('skinIndex', prop.attributes.skinIndex); b.setIndex(prop.index);
    const m = mergeGeometries([a, b]); if (!m) throw new Error('cast: could not join what ' + body.id + ' carries'); return m;
  }
  return {
    people, bodies,
    // -> { near, mid, mat, rest, who, tris } for a pedestrian variant (or an officer), made on first use
    get(variant, police = false) {
      const key = (police ? 'police' : 'ped') + variant; let v = variants.get(key); if (v) return v;
      const who = police ? officer(variant, people) : casting(variant, people), body = bodies[who.id], prop = props(police ? {} : PEDS[variant], body, police);
      const near = dress(body, 'near', who, prop), mid = dress(body, 'mid', who, prop);
      for (const g of [near, mid]) { g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 2.2); g.boundingBox = new THREE.Box3(new THREE.Vector3(-2, -0.2, -2), new THREE.Vector3(2, 2.4, 2)); }
      v = { near, mid, mat: body.mat, rest: body.rest, who, tris: { near: near.index.count / 3, mid: mid.index.count / 3 } }; variants.set(key, v); return v;
    },
  };
}

// gives a rig a body's own joints: where each bone sits, and the pose the mesh is bound in
const _p = new THREE.Vector3();
export function applyRest(rig, rest) {
  const at = {};
  BONES.forEach(([name, parent], i) => {
    const b = rig.list[i]; if (!b) return;
    const own = rest[name], p = own ? new THREE.Vector3(...own) : at[parent].clone().add(_p.subVectors(REST[name], REST[parent]));
    at[name] = p; b.position.copy(p); if (parent) b.position.sub(at[parent]); b.userData.rest.copy(b.position); b.userData.at.copy(p);
    rig.skeleton.boneInverses[i].makeTranslation(-p.x, -p.y, -p.z);
  });
}
