// The lead at modern detail (Kofi Barrow, a MakeHuman-based model built in Blender: public/assets/characters/hero/).
// Everyone else stays in the retro style. ?leads=ps2 brings back the retro lead for before / after pictures.
// Each hero is several skinned meshes bound to the game's own skeleton (rig.js): the skin of the head (blink and
// breath morphs), the skin of the body, the clothes (and the leather jacket), hair cards with lashes and brows,
// fur shells for short hair and a beard, the eyes; at three levels of detail (about 30k, 8k and 2.5k triangles).
// Life: blinks at irregular intervals, eyes that look at the camera when it is near and in front (with small
// saccades) or straight ahead, and breathing that quickens after a sprint.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { BONE_INDEX, REST } from './rig.js';
import { fitLeadFingerBind } from './lead_finger_bind.js';
import { heroMaterials, eyeMaterial } from './hero_mat.js';
import { attachLeadSurface, finishLeadMaterials, fittedEyeMaterial } from './lead_surface.js';

const BASE = (import.meta.env && import.meta.env.BASE_URL) || '/';
const URL0 = BASE + 'assets/characters/hero/';
export const DEFAULT_LEAD = 'v1';
export const HERO_KEYS = { player: 'kofi' };
const LOD_IN = [9, 24], LOD_HYST = 1.5;     // metres: full detail within 9 m, the middle model to 24 m, then the far one

// -> Map key -> { lods: [{ part: geometry }], mats, info }
export async function loadHeroes(keys = ['kofi'], opts = {}) {
  let man = {};
  try { const r = await fetch(URL0 + 'hero.json'); if (!r.ok) return new Map(); man = await r.json(); } catch (e) { return new Map(); }
  for (const k in man) man[k].dir = URL0, man[k].file = k + '.glb';
  const loader = new GLTFLoader(), tl = new THREE.TextureLoader(), out = new Map();
  await Promise.all(keys.filter((k) => man[k]).map(async (k) => {
    try {
      const info = man[k], T = {}, cache = {};   // (a file named twice, the body's maps worn by the cloth too, is loaded once)
      const upgraded = !!info.lead3 && !info.lead4;
      const surfaceRequest = upgraded ? fetch(info.dir + 'surface.bin').then(async r => {
        if (!r.ok) throw new Error('lead3 surface HTTP ' + r.status);
        return r.arrayBuffer();
      }) : null;
      const wear = (info.wardrobe || []).map(async bone => {
        try {
          const { scene } = await loader.loadAsync(info.dir + bone + '_wear.glb');
          return { bone, scene };
        } catch (e) {
          console.warn('characters: missing accessory', bone, e.message);
          return null;
        }
      });
      const [g, surface, wardrobe] = await Promise.all([loader.loadAsync(info.dir + info.file), surfaceRequest, Promise.all(wear), ...Object.entries(info.tex).map(async ([n, f]) => { T[n] = await (cache[f] ??= tl.loadAsync(info.dir + f)); })]);
      const lods = [{}, {}, {}];
      g.scene.traverse((o) => {
        if (!o.isSkinnedMesh) return;
        const m = /^([a-z0-9]+)_([a-z]+)(?:_(\d))?/.exec(o.name.replace(/\.\d+$/, '')); if (!m) return;
        const geo = o.geometry, bones = o.skeleton.bones, map = bones.map((b) => BONE_INDEX[b.name] ?? 0);
        const si = geo.attributes.skinIndex, n = si.count, arr = new Uint16Array(n * 4);
        for (let i = 0; i < n; i++) for (let j = 0; j < 4; j++) arr[i * 4 + j] = map[si.getComponent(i, j)];
        geo.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(arr, 4));
        geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 2.2);
        geo.boundingBox = new THREE.Box3(new THREE.Vector3(-2, -0.2, -2), new THREE.Vector3(2, 2.4, 2));
        geo.userData.morphs = o.morphTargetDictionary ? { ...o.morphTargetDictionary } : null;
        if (!geo.attributes.normal) geo.computeVertexNormals();
        lods[m[3] ? +m[3] : 0][m[2]] = geo;
      });
      const mats = heroMaterials(T, k, info);
      if (surface) {
        attachLeadSurface(surface, lods);
        finishLeadMaterials(mats);
      }
      out.set(k, { key: k, lods, tex: T, mats, info, wardrobe });
    } catch (e) { console.warn('characters: could not load hero', k, e.message); }
  }));
  return out;
}

const tri = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;
export function heroTris(H, lod = 0, jacket = false) {
  let s = 0; for (const [k, g] of Object.entries(H.lods[lod])) if (k !== 'jacket' || jacket || H.info.always_jacket) s += tri(g); return s;
}

// Builds the meshes of one hero on a character's skeleton (inside mdlG) and returns its controller.
export function makeHero(H, c, mdlG, skeleton, IDENT) {
  fitLeadFingerBind(c.bones,skeleton,H.lods[0].body?.userData.fingerRest);
  const eyeMat = eyeMaterial(H.tex, H.key, Object.assign(H.info.eyes.map((e) => e.slice()), { r: H.info.eye_r }));
  const optics = H.lods[0].optics ? fittedEyeMaterial(eyeMat.userData.eye) : null;
  const levels = H.lods.map((parts, li) => {
    const g = new THREE.Group(); g.name = 'hero_lod' + li; const meshes = {};
    for (const [part, geo] of Object.entries(parts)) {
      const mat = part === 'optics' ? optics : part === 'eyes' ? eyeMat : H.mats[part]; if (!mat) continue;
      const m = new THREE.SkinnedMesh(geo, mat); m.name = 'hero_' + part; m.bind(skeleton, IDENT);
      m.castShadow = !['eyes','optics','lids','curls','brows','lashes','lens'].includes(part) && !(part === 'hair' && H.key === 'kofi'); m.receiveShadow = part !== 'lens';
      if (part === 'lens') m.renderOrder = 3;
      if (part === 'jacket' && !H.info.always_jacket) m.visible = false;
      meshes[part] = m; g.add(m);
    }
    g.visible = li === 0; mdlG.add(g);
    return { g, meshes };
  });
  const attachments = H.wardrobe.filter(Boolean).map(({ bone, scene }) => {
    const part = scene.clone();
    part.traverse(m => { if (m.isMesh) m.castShadow = m.receiveShadow = true; });
    c.bones[bone].add(part);
    return part;
  });
  const morphMeshes = Object.values(levels[0].meshes).filter((m) => m.geometry.userData.morphs);
  const head = c.bones.head, eyeC = H.info.eyes.map((e) => new THREE.Vector3(...e));
  const st = { lod: 0, blinkT: 2 + Math.random() * 2, blink: 0, sacT: 0.6, sac: new THREE.Vector2(), gz: [new THREE.Vector2(), new THREE.Vector2()], breathP: Math.random() * 6, breathRate: 0.24, jacket: !!H.info.always_jacket, expression: 0, t: 0 };
  const _v = new THREE.Vector3(), _q = new THREE.Quaternion(), _m4 = new THREE.Matrix4(), _e = new THREE.Euler(), _cam = new THREE.Vector3(), _hp = new THREE.Vector3();
  const rnd = (() => { let s = H.key === 'kofi' ? 7 : 13; return () => { s = (s * 16807) % 2147483647; return s / 2147483647; }; })();
  const api = {
    levels, meshes: levels[0].meshes, eyeMat,
    tris: () => heroTris(H, st.lod, st.jacket),
    trisAt: (li, jk = st.jacket) => heroTris(H, li, jk),
    setJacket(on) { st.jacket = !!on || !!H.info.always_jacket; for (const L of levels) if (L.meshes.jacket) L.meshes.jacket.visible = st.jacket; },
    setShadow(on) { for (const L of levels) for (const [k, m] of Object.entries(L.meshes)) m.castShadow = on && !['eyes','optics','lids','curls','brows','lashes','lens'].includes(k) && !(k === 'hair' && H.key === 'kofi'); },
    get lod() { return st.lod; },
    update(dt, cam, dist) {
      st.t += dt;
      // level of detail
      let li = st.lod; const want = dist < LOD_IN[0] ? 0 : dist < LOD_IN[1] ? 1 : 2;
      if (want < li && dist < LOD_IN[want] - LOD_HYST) li = want; else if (want > li) li = want;
      if (li !== st.lod) { for (const m of attachments) m.visible = li < 2; levels[st.lod].g.visible = false; levels[li].g.visible = true; st.lod = li; }
      if (li > 0 || c.state === 'hidden') return;
      // blink: every 2 to 6 s, now and then a double blink; dead men do not blink
      st.blinkT -= dt;
      if (st.blinkT <= 0 && st.blink <= 0) { st.blink = 0.0001; st.blinkT = 1.8 + rnd() * 4.2; if (rnd() < 0.12) st.blinkT = 0.32; }
      let bw = 0;
      if (st.blink > 0) { st.blink += dt; const b = st.blink; bw = b < 0.06 ? b / 0.06 : b < 0.1 ? 1 : b < 0.22 ? 1 - (b - 0.1) / 0.12 : 0; if (b >= 0.22) st.blink = 0; }
      if (c.state === 'dead') bw = 0.85;
      // breathing: slower at rest, quicker and deeper after running
      const spd = Math.abs(c.anim?.spdS ?? 0); st.breathRate += ((spd > 3 ? 0.55 : spd > 1 ? 0.33 : 0.24) - st.breathRate) * (1 - Math.exp(-dt * 0.4));
      st.breathP += dt * st.breathRate * Math.PI * 2;
      const br = c.state === 'dead' ? 0 : (0.5 + 0.5 * Math.sin(st.breathP)) * (0.75 + 1.1 * (st.breathRate - 0.24));
      if (optics) {
        const engaged = c.anim?.aiming || spd > 3;
        const interested = 0.16 + 0.29 * Math.sin(st.t * 0.78) + 0.14 * Math.sin(st.t * 1.63 + 1.2);
        const target = c.state === 'dead' ? 0 : engaged ? 0.96 : Math.max(0, interested);
        st.expression = THREE.MathUtils.damp(st.expression, target, engaged ? 5 : 2.3, dt);
      }
      for (const m of morphMeshes) {
        const d = m.geometry.userData.morphs;
        if (d.blink !== undefined) m.morphTargetInfluences[d.blink] = bw;
        if (d.expression !== undefined) m.morphTargetInfluences[d.expression] = st.expression;
      }
      H.mats.breath.value = br;
      // gaze: at the camera when it is near and in front of the face, otherwise ahead; small saccades
      st.sacT -= dt; if (st.sacT <= 0) { st.sacT = 0.35 + rnd() * 1.9; st.sac.set((rnd() - 0.5) * 0.09, (rnd() - 0.5) * 0.05); }
      head.updateWorldMatrix(true, false); _m4.copy(head.matrixWorld).invert();
      _cam.copy(cam).applyMatrix4(_m4);                        // the camera in the head's frame (rest: +Z forward)
      _hp.set(0, 0.04, 0.08);
      const toCam = _v.copy(_cam).sub(_hp), dcam = toCam.length(); toCam.normalize();
      const look = c.state !== 'dead' && dcam < 4.5 && toCam.z > 0.55;
      for (let i = 0; i < 2; i++) {
        let yaw = st.sac.x, pitch = st.sac.y;
        if (look) { _v.copy(_cam).sub(_hp.set(eyeC[i].x - REST.head.x, eyeC[i].y - REST.head.y, eyeC[i].z - REST.head.z)).normalize(); yaw += Math.atan2(_v.x, _v.z); pitch += Math.asin(THREE.MathUtils.clamp(_v.y, -1, 1)); }
        yaw = THREE.MathUtils.clamp(yaw, -0.45, 0.45); pitch = THREE.MathUtils.clamp(pitch, -0.3, 0.25);
        const k = 1 - Math.exp(-dt * 28); st.gz[i].x += (yaw - st.gz[i].x) * k; st.gz[i].y += (pitch - st.gz[i].y) * k;
        _q.setFromEuler(_e.set(-st.gz[i].y, st.gz[i].x, 0, 'YXZ')); _m4.makeRotationFromQuaternion(_q);
        (i === 0 ? eyeMat.userData.eye.uGazeL : eyeMat.userData.eye.uGazeR).value.setFromMatrix4(_m4);
      }
    },
  };
  return api;
}
