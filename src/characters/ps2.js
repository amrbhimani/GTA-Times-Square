// The characters built in Blender (tools/blender/: MakeHuman base meshes fitted to this skeleton, modelled hands,
// shoes, hair and gear, painted 256 / 512 px atlases with baked occlusion and cloth folds), loaded once from
// public/assets/characters/*.glb. Each file holds one skinned mesh whose joints carry the names of rig.js; here the
// skin indices are renumbered onto BONE_INDEX so the mesh binds to the game's own skeleton (makeRig), exactly
// like the code-built characters. Characters without a file stay on the code-built retro look.
import * as THREE from 'three';
import { fitLeadFingerBind, relaxFittedFingers } from './lead_finger_bind.js';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { makeRig, BONE_INDEX } from './rig.js';
import { fingerQuats, fingerBoneName } from './fingers.js';

const BASE = (import.meta.env && import.meta.env.BASE_URL) || '/';
const URL0 = BASE + 'assets/characters/';

// keep: a filter on the names in the manifest
// -> Map key -> { geometry, texture, tris } (and 'kofi_jacket', 'kofi_fp' extras when present)
export async function loadPs2(keep = () => true) {
  let man = {};
  try { man = await (await fetch(URL0 + 'manifest.json')).json(); } catch (e) { return new Map(); }
  const loader = new GLTFLoader().setMeshoptDecoder(MeshoptDecoder), out = new Map();
  await Promise.all(Object.keys(man).filter(keep).map(async (k) => {
    try { const g = await loader.loadAsync(URL0 + k + '.glb'); for (const [name, m] of meshesOf(g)) out.set(name === k || name === 'body' ? k : name, m); } catch (e) { console.warn('characters: could not load', k, e.message); }
  }));
  return out;
}

function meshesOf(gltf) {
  const res = [];
  gltf.scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    const g = o.geometry, bones = o.skeleton.bones, map = bones.map((b) => BONE_INDEX[b.name] ?? 0);
    const si = g.attributes.skinIndex, n = si.count, arr = new Uint16Array(n * 4);
    for (let i = 0; i < n; i++) for (let k = 0; k < 4; k++) arr[i * 4 + k] = map[si.getComponent(i, k)];
    g.setAttribute('skinIndex', new THREE.Uint16BufferAttribute(arr, 4));
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 0.9, 0), 2.2);
    g.boundingBox = new THREE.Box3(new THREE.Vector3(-2, -0.2, -2), new THREE.Vector3(2, 2.4, 2));
    const tex = o.material.map || null;
    if (tex) { tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 4; tex.userData.texSize = tex.image.width; }
    res.push([o.name.replace(/\.\d+$/, ''), { geometry: g, texture: tex, tris: (g.index ? g.index.count : g.attributes.position.count) / 3 }]);
  });
  return res;
}

// First-person arms cut from the lead's own mesh (and his jacket's): the hand posed for the weapon, the forearm
// turned from its rest direction to elbowDir about the wrist, in the hand frame fprig.js places them in (origin at
// the wrist, character axes). side +1 left, -1 right.
const _armCache = new Map();
export function ps2Arm(src, side, elbowDir, pose, mat, name) {
  const n = side > 0 ? 'L' : 'R', key = src.uuid + n + pose + elbowDir.join(',');
  let g = _armCache.get(key);
  if (!g) {
    const posed = bakeFingers(src, side > 0 ? pose : 'relaxed', side < 0 ? pose : 'relaxed');
    const P = posed.attributes.position, SI = posed.attributes.skinIndex, SW = posed.attributes.skinWeight, idx = posed.index.array;
    const H = BONE_INDEX['hand' + n], F = BONE_INDEX['forearm' + n], rest = makeRig().bones, wrist = new THREE.Vector3(), elbow = new THREE.Vector3();
    rest['hand' + n].getWorldPosition(wrist); rest['forearm' + n].getWorldPosition(elbow);
    const q = new THREE.Quaternion().setFromUnitVectors(elbow.sub(wrist).normalize(), new THREE.Vector3(...elbowDir).normalize());
    const keep = new Uint8Array(P.count), fw = new Float32Array(P.count);
    for (let i = 0; i < P.count; i++) {
      let h = 0, f = 0; for (let k = 0; k < 4; k++) { const b = SI.getComponent(i, k), w = SW.getComponent(i, k); if (b === H) h += w; else if (b === F) f += w; }
      keep[i] = h + f > 0.6 && P.getY(i) < wrist.y + 0.3 ? 1 : 0; fw[i] = f;
    }
    const tri = []; for (let t = 0; t < idx.length; t += 3) if (keep[idx[t]] && keep[idx[t + 1]] && keep[idx[t + 2]]) tri.push(idx[t], idx[t + 1], idx[t + 2]);
    g = posed; g.setIndex(tri); const v = new THREE.Vector3(), N = posed.attributes.normal;
    for (let i = 0; i < P.count; i++) {
      v.fromBufferAttribute(P, i).sub(wrist); if (fw[i] > 0.5) v.applyQuaternion(q); P.setXYZ(i, v.x, v.y, v.z);
      if (fw[i] > 0.5) { v.fromBufferAttribute(N, i).applyQuaternion(q); N.setXYZ(i, v.x, v.y, v.z); }
    }
    g.deleteAttribute('skinIndex'); g.deleteAttribute('skinWeight'); g.computeBoundingSphere();
    _armCache.set(key, g);
  }
  const m = new THREE.Mesh(g, mat); m.name = name || 'fp_arm'; m.userData.tris = g.index.count / 3;
  return m;
}

// Hands of everybody but the lead are posed once and made rigid to the hand (only the lead's fingers animate):
// the finger bones of rig.js are turned into the named pose and every vertex skinned to a finger is moved with it.
export function bakeFingers(src, poseL = 'relaxed', poseR = 'relaxed') {
  const g = src.clone(), rig = makeRig(), inv = rig.skeleton.boneInverses;
  fitLeadFingerBind(rig.bones,rig.skeleton,src.userData.fingerRest);
  for (const [n, pose, s] of [['L', poseL, 1], ['R', poseR, -1]]) {
    const q = fingerQuats(pose, s);
    if(pose==='relaxed')relaxFittedFingers(q,s,src.userData.fingerRest);
    for (let i = 0; i < 5; i++) for (let k = 0; k < 3; k++) rig.bones[fingerBoneName(n, i, k)].quaternion.copy(q[i * 3 + k]);
  }
  rig.root.updateMatrixWorld(true);
  const M = rig.list.map((b, i) => new THREE.Matrix4().multiplyMatrices(b.matrixWorld, inv[i]));
  const finger = rig.list.map((b) => /^[ft][LR]/.test(b.name)), handOf = rig.list.map((b) => (/^[ft]L/.test(b.name) ? BONE_INDEX.handL : /^[ft]R/.test(b.name) ? BONE_INDEX.handR : -1));
  const P = g.attributes.position, N = g.attributes.normal, SI = g.attributes.skinIndex, SW = g.attributes.skinWeight;
  const p = new THREE.Vector3(), nn = new THREE.Vector3(), acc = new THREE.Vector3(), accN = new THREE.Vector3(), t = new THREE.Vector3(), m3 = new THREE.Matrix3();
  for (let i = 0; i < P.count; i++) {
    let any = false; for (let k = 0; k < 4; k++) if (SW.getComponent(i, k) > 0 && finger[SI.getComponent(i, k)]) any = true;
    if (!any) continue;
    p.fromBufferAttribute(P, i); nn.fromBufferAttribute(N, i); acc.set(0, 0, 0); accN.set(0, 0, 0);
    for (let k = 0; k < 4; k++) {
      const w = SW.getComponent(i, k); if (!w) continue; const b = SI.getComponent(i, k);
      acc.addScaledVector(t.copy(p).applyMatrix4(M[b]), w); accN.addScaledVector(t.copy(nn).applyMatrix3(m3.setFromMatrix4(M[b])), w);
      if (finger[b]) SI.setComponent(i, k, handOf[b]);
    }
    P.setXYZ(i, acc.x, acc.y, acc.z); accN.normalize(); N.setXYZ(i, accN.x, accN.y, accN.z);
  }
  // merge duplicate bone slots after the renumbering (two slots on the same hand)
  for (let i = 0; i < SI.count; i++) for (let a = 0; a < 4; a++) for (let b = a + 1; b < 4; b++) if (SW.getComponent(i, b) > 0 && SI.getComponent(i, a) === SI.getComponent(i, b)) { SW.setComponent(i, a, SW.getComponent(i, a) + SW.getComponent(i, b)); SW.setComponent(i, b, 0); }
  P.needsUpdate = N.needsUpdate = SI.needsUpdate = SW.needsUpdate = true;
  return g;
}
