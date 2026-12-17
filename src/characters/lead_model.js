// The lead: the MakeHuman character built by tools/lead (public/assets/characters/hero/lead.glb, its own 53-bone
// skeleton), driven every frame by the game's skeleton (rig.js), which the rest of the game animates as it does
// everyone else (anim.js, and the motion capture in mocap/lead.js). The Godot build does the same conversion
// (godot/scripts/characters/lead_pose.gd, godot/tools/lead_mocap_bake.gd):
//   rotations  a rig bone's rotation in character space, D (its rest rotation is identity, so D is the product of the
//              local rotations down the chain), becomes the lead bone's rotation D * A * R: R its rest rotation, A the
//              turn that takes its rest direction onto the rig's rest direction for the same bone (the rig stands in an
//              A-pose, the lead in a T-pose). Each bone's local rotation is taken against its parent's as posed.
//   hips       the rig's hips move by their offset from rest scaled by LEG_K, the ratio of the two skeletons' leg lengths,
//              so a crouch or a bounce is as deep for the lead's longer legs.
//   legs       the lead's legs are longer and his hips wider than the rig's, so copying rotations alone would let a planted
//              foot drift by LEG_K - 1 of the distance from hip to ankle. Each leg is solved (two bones, in the plane its
//              copied pose bends in) to put the ankle where the rig's is, moved out by the difference in hip width, and
//              the lowest point of his sole level with the lowest point of the rig's; the foot keeps its copied rotation.
//   mounts     what the rig's bones carry (the weapon, carried props, the camera's head point) hangs from the lead's
//              bones in the rig bone's frame: mount(name).
// Materials are the model's own with the characters' lighting contract (mats.js: the screens' night fill, the rain's
// damp sheen, the ceiling on reflected light); the cut-out cards (hair, beard, brows, lashes) are alpha-hashed, which the
// temporal filter smooths, as in the Godot build.
import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { clone as cloneSkinned } from 'three/examples/jsm/utils/SkeletonUtils.js';
import { BONES, REST } from './rig.js';
import { fingerBoneName } from './fingers.js';
import { wetPatch } from './mats.js';

const BASE = (import.meta.env && import.meta.env.BASE_URL) || '/';
export const LEAD_URL = BASE + 'assets/characters/hero/lead.glb';

// rig bone -> lead bone (tools/lead/recipe.json names the lead's)
const LEAD_FINGERS = ['index', 'middle', 'ring', 'pinky', 'thumb'];
export const BONE_MAP = (() => {
  const m = { hips: 'pelvis', spine1: 'spine_01', spine2: 'spine_02', spine3: 'spine_03', neck: 'neck_01', head: 'head' };
  for (const [n, s] of [['L', 'l'], ['R', 'r']]) {
    Object.assign(m, { ['clav' + n]: 'clavicle_' + s, ['upperarm' + n]: 'upperarm_' + s, ['forearm' + n]: 'lowerarm_' + s, ['hand' + n]: 'hand_' + s,
      ['thigh' + n]: 'thigh_' + s, ['shin' + n]: 'calf_' + s, ['foot' + n]: 'foot_' + s, ['toe' + n]: 'ball_' + s });
    for (let i = 0; i < 5; i++) for (let k = 0; k < 3; k++) m[fingerBoneName(n, i, k)] = `${LEAD_FINGERS[i]}_0${k + 1}_${s}`;
  }
  return m;
})();
// the rig bone whose joint gives a bone's rest direction (none: the end of a chain)
const RIG_CHILD = { hips: 'spine1', spine1: 'spine2', spine2: 'spine3', spine3: 'neck', neck: 'head' };
for (const n of ['L', 'R']) {
  Object.assign(RIG_CHILD, { ['clav' + n]: 'upperarm' + n, ['upperarm' + n]: 'forearm' + n, ['forearm' + n]: 'hand' + n, ['hand' + n]: fingerBoneName(n, 1, 0),
    ['thigh' + n]: 'shin' + n, ['shin' + n]: 'foot' + n, ['foot' + n]: 'toe' + n });
  for (let i = 0; i < 5; i++) for (let k = 0; k < 2; k++) RIG_CHILD[fingerBoneName(n, i, k)] = fingerBoneName(n, i, k + 1);
}
const RIG_PARENT = Object.fromEntries(BONES.map((b) => [b[0], b[1]]));
// the rig's rest direction of a bone (character space)
function rigDir(o, out) {
  const c = RIG_CHILD[o];
  if (c) return out.subVectors(REST[c], REST[o]).normalize();
  if (o === 'head') return out.set(0, 1, 0);
  if (o === 'toeL' || o === 'toeR') return out.set(0, 0, 1);   // (the toes point forward)
  return out.subVectors(REST[o], REST[RIG_PARENT[o]]).normalize();   // a finger's last joint
}
// trunk bones: the two skeletons put these joints at different heights up the spine, so what the rig carries on one sits
// where the rig's joint is (a box held against the belly stays at the belly); everywhere else a mount is the lead's joint
const TRUNK = new Set(['hips', 'spine1', 'spine2', 'spine3']);
const CARDS = new Set(['lead_hair', 'lead_beard', 'lead_brows', 'lead_lashes']);
const NO_SHADOW = new Set(['lead_eyes', 'lead_brows', 'lead_lashes']);
// the lighting contract per surface: [damp amount, roughness when soaked, darkening when soaked] (mats.js wetPatch). DESIGN,
// matched to the code-built characters' materials of the same kind (mats.js: skin 0, cloth, leather, hair)
const WET = { lead_body: [0, 0.3, 1], lead_eyes: [0, 0.3, 1], lead_jeans: [0.75, 0.3, 0.7], lead_jacket: [0.85, 0.17, 0.8], lead_shoes: [0.6, 0.24, 0.82],
  lead_hair: [0.5, 0.3, 0.85], lead_beard: [0.5, 0.3, 0.85], lead_brows: [0, 0.3, 1], lead_lashes: [0, 0.3, 1] };
// The contract's ceiling is on the light a surface sends back, which suits the painted characters' light clothes. His are
// dark and nearly grey (the jacket's albedo is 25 / 255, the jeans' 73 / 255): in a car's headlights at 5 m (3000 cd
// spots, about 80 units of light) the black leather and the denim both reach that ceiling and come out the same pale
// grey (most of it the lights' specular glare, which is the same on any colour). So before it, the light falling on him
// (diffuse light over albedo, by luminance) rolls off from LIGHT_KNEE to at most LIGHT_MAX, and the direct light's
// glare with it, and the leather stays darker than the denim and the skin under any light. DESIGN: a white surface
// (albedo 0.8) under LIGHT_MAX sends back 3.2, past the ceiling, so in ordinary light nothing changes.
const LIGHT_KNEE = 1.5, LIGHT_MAX = 4.0;
const LIGHT_ROLLOFF = `
  { vec3 ldA = max( diffuseColor.rgb, vec3( 0.015 ) ), ldL = ( reflectedLight.directDiffuse + reflectedLight.indirectDiffuse ) / ldA;
    float ldM = dot( ldL, vec3( 0.2126, 0.7152, 0.0722 ) );
    if ( ldM > ${LIGHT_KNEE.toFixed(3)} ) { float ldK = ( ${LIGHT_KNEE.toFixed(3)} + ${(LIGHT_MAX - LIGHT_KNEE).toFixed(3)} * ( 1.0 - exp( -( ldM - ${LIGHT_KNEE.toFixed(3)} ) / ${(LIGHT_MAX - LIGHT_KNEE).toFixed(3)} ) ) ) / ldM;
      reflectedLight.directDiffuse *= ldK; reflectedLight.indirectDiffuse *= ldK; reflectedLight.directSpecular *= ldK; } }`;
function leadContract(m, wet) {
  wetPatch(m, ...wet);
  const base = m.onBeforeCompile, key = m.customProgramCacheKey;
  m.onBeforeCompile = (sh, r) => { base(sh, r); sh.fragmentShader = sh.fragmentShader.replace('#include <aomap_fragment>', '#include <aomap_fragment>' + LIGHT_ROLLOFF); };   // (first: before the fill and the ceiling)
  m.customProgramCacheKey = () => key() + '_lead';
}

// Loads the model. Throws (with the fix) when it is missing or not the skeleton this file maps.
export async function loadLead() {
  let gltf;
  try { gltf = await new GLTFLoader().setMeshoptDecoder(MeshoptDecoder).loadAsync(LEAD_URL); } catch (e) { throw new Error(`lead: could not load ${LEAD_URL} (${e.message}); build it with pnpm lead:fetch && pnpm lead:build`); }
  return prepareLead(gltf);
}
// The parsed model, checked and given the lighting contract (separate from the loading for the tests)
export function prepareLead(gltf) {
  const missing = Object.values(BONE_MAP).filter((n) => !gltf.scene.getObjectByName(n));
  if (missing.length) throw new Error(`lead: ${LEAD_URL} has no bone ${missing.join(', ')}: rebuild it with pnpm lead:build`);
  const mats = new Map();
  gltf.scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    const m = o.material, w = WET[o.name];
    if (!w) throw new Error(`lead: ${LEAD_URL} has a surface this file does not know: ${o.name}`);
    if (CARDS.has(o.name)) { m.alphaHash = true; m.alphaTest = 0; m.transparent = false; }
    leadContract(m, w); m.name = 'ch_' + o.name; mats.set(o.name, m);
  });
  return { gltf, mats };
}

const tris = (g) => (g.index ? g.index.count : g.attributes.position.count) / 3;
const _qa = new THREE.Quaternion(), _qb = new THREE.Quaternion(), _qc = new THREE.Quaternion(), _vf = new THREE.Vector3(), _va = new THREE.Vector3(), _vb = new THREE.Vector3(), _vc = new THREE.Vector3(), _vd = new THREE.Vector3(), _ve = new THREE.Vector3();

// Builds the lead in a character's group, driven by its rig (makeRig), whose bones sit in a group scaled by rigScale.
// Returns the controller index.js keeps as c.hero.
export function makeLead(L, rig, group, rigScale) {
  const scene = cloneSkinned(L.gltf.scene); scene.name = 'lead';
  scene.updateMatrixWorld(true);
  const meshes = {}; let triCount = 0;
  scene.traverse((o) => {
    if (!o.isSkinnedMesh) return;
    meshes[o.name] = o; triCount += tris(o.geometry);
    o.castShadow = !NO_SHADOW.has(o.name); o.receiveShadow = true;
    o.frustumCulled = false;   // (the bind-pose bounds do not follow the pose; the player is always near the camera)
  });
  // the lead's bones, parents first, and per bone: its parent's index, the rig bone driving it, A * R, its rest pose
  const byName = {}; scene.traverse((o) => { if (o.isBone) byName[o.name] = o; });
  const toRig = Object.fromEntries(Object.entries(BONE_MAP).map(([o, l]) => [l, o]));
  const list = [], idx = new Map();
  (function walk(b) { if (b.isBone) { idx.set(b, list.length); list.push(b); } for (const ch of b.children) walk(ch); })(scene);
  const n = list.length, parent = new Int16Array(n), rigOf = list.map((b) => toRig[b.name] || null);
  const C = list.map(() => new THREE.Quaternion()), restQ = list.map((b) => b.quaternion.clone()), restP = list.map((b) => b.getWorldPosition(new THREE.Vector3()));
  for (let i = 0; i < n; i++) {
    parent[i] = idx.has(list[i].parent) ? idx.get(list[i].parent) : -1;
    const R = list[i].getWorldQuaternion(new THREE.Quaternion()), o = rigOf[i];
    if (!o) { C[i].copy(R); continue; }
    const oc = RIG_CHILD[o], lc = oc && byName[BONE_MAP[oc]];
    const nd = lc ? _va.copy(lc.getWorldPosition(_vb)).sub(restP[i]).normalize() : _va.set(0, 1, 0).applyQuaternion(R);
    C[i].setFromUnitVectors(nd, rigDir(o, _vc)).multiply(R);
  }
  const top = list[0].parent, topQ = top.getWorldQuaternion(new THREE.Quaternion()), topP = top.getWorldPosition(new THREE.Vector3());
  const I = (name) => idx.get(byName[BONE_MAP[name]]);
  const hips = I('hips');
  // the legs: lengths and hip width against the rig's (rig units times rigScale), and the soles: every vertex of each
  // shoe within SOLE_BAND of its bottom standing at rest (the tread and the bottom of the rim, round the heel and the toe),
  // kept with its skin weights as offsets in its bones' frames, so the lowest point of the posed sole is known exactly
  const SOLE_BAND = 0.012;   // m
  const rigLeg = (REST.shinL.distanceTo(REST.thighL) + REST.footL.distanceTo(REST.shinL)) * rigScale;
  const shoes = meshes.lead_shoes; if (!shoes) throw new Error('lead: the model has no lead_shoes surface: rebuild it with pnpm lead:build');
  const restR = list.map((b) => b.getWorldQuaternion(new THREE.Quaternion()).invert());
  const legs = ['L', 'R'].map((s) => {
    const t = I('thigh' + s), k = I('shin' + s), f = I('foot' + s), ball = I('toe' + s), sg = s === 'L' ? 1 : -1;
    const SP = shoes.geometry.attributes.position, SI = shoes.geometry.attributes.skinIndex, SW = shoes.geometry.attributes.skinWeight, v = new THREE.Vector3();
    const all = []; let minY = Infinity;
    for (let i = 0; i < SP.count; i++) { shoes.getVertexPosition(i, v).applyMatrix4(shoes.matrixWorld); if (v.x * sg > 0) { all.push([i, v.clone()]); minY = Math.min(minY, v.y); } }
    const sole = all.filter(([, p]) => p.y < minY + SOLE_BAND).map(([i, p]) => {
      const parts = [];
      for (let j = 0; j < 4; j++) { const w = SW.getComponent(i, j); if (w < 1e-3) continue; const bi = idx.get(shoes.skeleton.bones[SI.getComponent(i, j)]); parts.push([bi, w, p.clone().sub(restP[bi]).applyQuaternion(restR[bi])]); }
      return parts;
    });
    if (!sole.length) throw new Error('lead: no sole found on the ' + s + ' shoe');
    return { s, t, k, f, ball, sole, len: restP[k].distanceTo(restP[t]) + restP[f].distanceTo(restP[k]), wide: restP[t].x - REST['thigh' + s].x * rigScale };
  });
  const LEG_K = (legs[0].len + legs[1].len) / 2 / rigLeg;
  const rigHipsRest = REST.hips.clone().multiplyScalar(rigScale);
  group.add(scene);

  // per frame: the rig's rotations in character space (D) and joints (Dp), the lead's rotations (G) and joints (Gp)
  const rigBones = BONES.map((b) => rig.bones[b[0]]), rigIdx = Object.fromEntries(BONES.map((b, i) => [b[0], i])), rigParent = BONES.map((b) => (b[1] ? rigIdx[b[1]] : -1));
  const D = rigBones.map(() => new THREE.Quaternion()), Dp = rigBones.map(() => new THREE.Vector3());
  const G = list.map(() => new THREE.Quaternion()), Gp = list.map(() => new THREE.Vector3());
  const rigOfI = rigOf.map((o) => (o ? rigIdx[o] : -1));

  function pose() {
    for (let o = 0; o < rigBones.length; o++) {
      const b = rigBones[o], p = rigParent[o];
      if (p < 0) { D[o].copy(b.quaternion); Dp[o].copy(b.position).multiplyScalar(rigScale); }
      else { D[o].multiplyQuaternions(D[p], b.quaternion); Dp[o].copy(b.position).multiplyScalar(rigScale).applyQuaternion(D[p]).add(Dp[p]); }
    }
    for (let i = 0; i < n; i++) {
      const b = list[i], p = parent[i], gp = p < 0 ? topQ : G[p];
      if (rigOfI[i] >= 0) b.quaternion.copy(_qa.copy(gp).invert().multiply(_qb.multiplyQuaternions(D[rigOfI[i]], C[i]))).normalize();
      else b.quaternion.copy(restQ[i]);
      const pp = p < 0 ? topP : Gp[p];
      if (i === hips) b.position.copy(_va.copy(Dp[rigIdx.hips]).sub(rigHipsRest).multiplyScalar(LEG_K).add(restP[hips]).sub(pp).applyQuaternion(_qa.copy(gp).invert()));
      G[i].multiplyQuaternions(gp, b.quaternion);
      Gp[i].copy(b.position).applyQuaternion(gp).add(pp);
    }
    for (const g of legs) solveLeg(g);
  }
  // The ankle goes where the rig's is, moved out by the difference in hip width; then up or down by as much as the
  // lowest point of his sole is off the lowest point of the rig's (mocap/lead.js stands the rig on its heel, 8.5 cm under
  // the ankle and 7 cm behind it, its ball, 3 cm under the toe joint, or its toe tip, 7.5 cm ahead of that), so he stands
  // and rolls over his foot on the ground where the rig does.
  const RIG_SOLE = [[0, -0.085, -0.07], [0, -0.03, 0], [0, -0.03, 0.075]].map((p) => new THREE.Vector3(...p).multiplyScalar(rigScale));
  function solveLeg(g) {
    const fo = rigIdx['foot' + g.s], to = rigIdx['toe' + g.s];
    twoBone(g, _vf.set(g.wide, 0, 0).applyQuaternion(D[rigIdx.hips]).add(Dp[fo]));
    const rigLow = Math.min(_va.copy(RIG_SOLE[0]).applyQuaternion(D[fo]).add(Dp[fo]).y, _va.copy(RIG_SOLE[1]).applyQuaternion(D[to]).add(Dp[to]).y, _va.copy(RIG_SOLE[2]).applyQuaternion(D[to]).add(Dp[to]).y);
    Gp[g.ball].copy(list[g.ball].position).applyQuaternion(G[g.f]).add(Gp[g.f]);   // (the foot has moved; its rotation, and so the ball's, has not)
    let low = Infinity;
    for (const parts of g.sole) { let y = 0; for (const [bi, w, l] of parts) y += w * (_va.copy(l).applyQuaternion(G[bi]).y + Gp[bi].y); if (y < low) low = y; }
    if (Math.abs(rigLow - low) > 1e-4) twoBone(g, _vf.copy(Gp[g.f]).setY(Gp[g.f].y + rigLow - low));
  }
  // two bones: the knee stays on the side it bends to in the pose so far; the foot keeps its rotation
  function twoBone(g, target) {
    const a = Gp[g.t], b = Gp[g.k], c = Gp[g.f], l1 = a.distanceTo(b), l2 = b.distanceTo(c);
    const toT = _vc.subVectors(target, a), d = THREE.MathUtils.clamp(toT.length(), Math.abs(l1 - l2) + 1e-4, (l1 + l2) * 0.9999); toT.normalize();
    const bend = _vd.subVectors(b, a); bend.addScaledVector(toT, -bend.dot(toT));
    if (bend.lengthSq() < 1e-8) { bend.set(0, 0, 1).applyQuaternion(D[rigIdx.hips]); bend.addScaledVector(toT, -bend.dot(toT)); }   // (a straight leg: the knee goes forward)
    bend.normalize();
    const cosA = THREE.MathUtils.clamp((l1 * l1 + d * d - l2 * l2) / (2 * l1 * d), -1, 1), sinA = Math.sqrt(1 - cosA * cosA);
    const knee = _ve.copy(a).addScaledVector(toT, l1 * cosA).addScaledVector(bend, l1 * sinA);
    const foot = _qc.copy(G[g.f]);   // the foot keeps its copied rotation
    const q1 = _qa.setFromUnitVectors(_vd.subVectors(b, a).normalize(), _vb.subVectors(knee, a).normalize());
    G[g.t].premultiply(q1); G[g.k].premultiply(q1);
    const shin = _vd.subVectors(c, b).applyQuaternion(q1).normalize(), endAt = _vb.copy(a).addScaledVector(toT, d);
    G[g.k].premultiply(_qb.setFromUnitVectors(shin, endAt.sub(knee).normalize()));
    list[g.t].quaternion.copy(_qb.copy(G[parent[g.t]]).invert().multiply(G[g.t]));
    list[g.k].quaternion.copy(_qb.copy(G[g.t]).invert().multiply(G[g.k]));
    list[g.f].quaternion.copy(_qb.copy(G[g.k]).invert().multiply(foot));
    G[g.f].copy(foot); b.copy(knee); c.copy(a).addScaledVector(toT, d);
  }

  const mounts = {};
  const api = {
    meshes, scene, lod: 0, legK: LEG_K,
    tris: () => triCount, trisAt: () => triCount,
    setJacket() { /* he always wears it: the jacket is part of the model (tools/lead/recipe.json) */ },
    setShadow(on) { for (const [k, m] of Object.entries(meshes)) m.castShadow = on && !NO_SHADOW.has(k); },
    // where something the rig's bone `name` carries hangs, in that bone's frame (see the top of the file)
    mount(name) {
      let m = mounts[name]; if (m) return m;
      const i = I(name); if (i === undefined) throw new Error('lead: no bone for the rig bone ' + name);
      m = mounts[name] = new THREE.Group(); m.name = 'mount_' + name;
      m.quaternion.copy(C[i]).invert(); m.scale.setScalar(rigScale);
      if (TRUNK.has(name)) m.position.copy(_va.copy(REST[name]).multiplyScalar(rigScale).sub(restP[i]).applyQuaternion(m.quaternion));   // (the bone turns by D * C: this offset turns by D, as on the rig)
      list[i].add(m);
      return m;
    },
    update() { pose(); },
  };
  pose();
  return api;
}

// The first-person arm (fprig.js): the lead's hand and jacket sleeve, cut from the model posed on the rig's rest with the
// fingers in `pose`, in the rig's character frame with the wrist at the origin and the forearm turned to point at
// elbowDir, like ps2.js's ps2Arm for the code-built leads. The sleeve is part of the model, so the jacket layer is empty.
const _armCache = new Map();
export function leadArm(L, makeRig, fingerQuats, side, elbowDir, pose, jacket) {
  const g = new THREE.Group(); g.name = jacket ? 'fp_arm_jacket' : 'fp_arm'; g.userData.tris = 0;
  if (jacket) return g;
  const n = side > 0 ? 'L' : 'R', s = side > 0 ? 'l' : 'r', key = n + pose + elbowDir.join(',');
  let parts = _armCache.get(key);
  if (!parts) {
    const rig = makeRig(), q = fingerQuats(pose, side);
    for (let i = 0; i < 5; i++) for (let k = 0; k < 3; k++) rig.bones[fingerBoneName(n, i, k)].quaternion.copy(q[i * 3 + k]);
    const holder = new THREE.Group(), lead = makeLead(L, rig, holder, 1);
    holder.updateMatrixWorld(true); lead.update(); holder.updateMatrixWorld(true);   // (posed on the rig: the fingers closed, the hand in the rig's frame)
    const bone = (name) => lead.scene.getObjectByName(name), wrist = bone('hand_' + s).getWorldPosition(new THREE.Vector3()), elbow = bone('lowerarm_' + s).getWorldPosition(new THREE.Vector3());
    const turn = new THREE.Quaternion().setFromUnitVectors(elbow.sub(wrist).normalize(), new THREE.Vector3(...elbowDir).normalize());
    const handBones = new Set(['hand_' + s, ...LEAD_FINGERS.flatMap((f) => [1, 2, 3].map((k) => `${f}_0${k}_${s}`))]);
    parts = [];
    for (const [name, keepFrom] of [['lead_body', 'hand'], ['lead_jacket', 'forearm']]) {
      const m = lead.meshes[name], src = m.geometry, bones = m.skeleton.bones;
      const isHand = bones.map((b) => handBones.has(b.name)), isFore = bones.map((b) => b.name === 'lowerarm_' + s);
      const P = src.attributes.position, N = src.attributes.normal, SI = src.attributes.skinIndex, SW = src.attributes.skinWeight;
      const pos = new Float32Array(P.count * 3), nor = new Float32Array(P.count * 3), keep = new Uint8Array(P.count), v = new THREE.Vector3(), nm = new THREE.Matrix3();
      for (let i = 0; i < P.count; i++) {
        let h = 0, f = 0; for (let k = 0; k < 4; k++) { const b = SI.getComponent(i, k), w = SW.getComponent(i, k); if (isHand[b]) h += w; else if (isFore[b]) f += w; }
        keep[i] = keepFrom === 'hand' ? h > 0.5 : h + f > 0.6;
        if (!keep[i]) continue;
        m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld).sub(wrist); if (f > h) v.applyQuaternion(turn); v.toArray(pos, i * 3);
        // (the normal by the same bones: the vertex's skinning matrix, from its position change, is not exposed, so the
        // rest normal turns with the bone that weighs most)
        let best = 0, bw = -1; for (let k = 0; k < 4; k++) if (SW.getComponent(i, k) > bw) { bw = SW.getComponent(i, k); best = SI.getComponent(i, k); }
        nm.getNormalMatrix(_m4.multiplyMatrices(bones[best].matrixWorld, m.skeleton.boneInverses[best]).multiply(m.bindMatrix));
        v.fromBufferAttribute(N, i).applyMatrix3(nm).normalize(); if (f > h) v.applyQuaternion(turn); v.toArray(nor, i * 3);
      }
      const idx = src.index.array, tri = [];
      for (let t = 0; t < idx.length; t += 3) if (keep[idx[t]] && keep[idx[t + 1]] && keep[idx[t + 2]]) tri.push(idx[t], idx[t + 1], idx[t + 2]);
      if (!tri.length) continue;
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.BufferAttribute(pos, 3)); geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
      geo.setAttribute('uv', src.attributes.uv);   // (no tangents: the normal map's frame comes from the derivatives, as for the model)
      geo.setIndex(tri); geo.computeBoundingSphere();
      parts.push({ name: name === 'lead_body' ? 'fp_body' : 'fp_jacket', geo, mat: fpMat(L, name) });
    }
    _armCache.set(key, parts);
  }
  for (const p of parts) { const m = new THREE.Mesh(p.geo, p.mat); m.name = p.name; m.userData.tris = p.geo.index.count / 3; g.add(m); g.userData.tris += m.userData.tris; }
  return g;
}
const _m4 = new THREE.Matrix4();
// The first-person arms' materials: the model's, without the rain's sheen (DESIGN). Seen from the shoulder, a forearm is
// looked at along its length, so most of the sleeve faces the eye at a grazing angle, where the wet surface reflects
// nearly all of the night sky and the screens: the black leather read as a flat pale grey sheet (first-person captures,
// 2026-12-14). Dry, it reads as the jacket he wears in third person.
function fpMat(L, name) {
  const fp = L.fpMats || (L.fpMats = new Map());
  if (!fp.has(name)) { const m = L.mats.get(name).clone(); leadContract(m, [0, WET[name][1], 1]); m.name = L.mats.get(name).name + '_fp'; fp.set(name, m); }
  return fp.get(name);
}

// triangles of the model (for the tools)
export function leadTris(L) { let t = 0; L.gltf.scene.traverse((o) => { if (o.isSkinnedMesh) t += tris(o.geometry); }); return t; }
