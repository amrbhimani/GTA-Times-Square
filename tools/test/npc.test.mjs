// The street crowd: the people tools/cast builds, who each pedestrian variant is, and the clips they move on.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import * as THREE from 'three';
import { execFileSync } from 'node:child_process';
import { casting, officer, applyRest } from '../../src/characters/cast.js';
import { makeRig, REST } from '../../src/characters/rig.js';
import { makeAnimState } from '../../src/characters/anim.js';
import { animateNpc, makeStyle } from '../../src/characters/npc_anim.js';
import { WALKS, STANDS, ACTS } from '../../src/characters/mocap/crowd.js';
import { PEDS, PED_BASE, PED_DRY, PED_UMBRELLAS } from '../../src/characters/specs.js';
import { readGlb } from '../meshopt/build.mjs';

const DIR = 'public/assets/characters/cast/', people = JSON.parse(fs.readFileSync(DIR + 'manifest.json', 'utf8')).people, recipe = JSON.parse(fs.readFileSync('tools/cast/recipe.json', 'utf8')), ids = Object.keys(people);
const glb = Object.fromEntries(ids.map((id) => [id, readGlb(fs.readFileSync(DIR + id + '.glb')).json]));

test('everybody in the recipe is built, within the budgets', () => {
  assert.deepEqual(ids, recipe.people.map((p) => p.id));
  for (const id of ids) { const p = people[id]; assert.ok(p.near <= recipe.budgets.tris_near && p.mid <= recipe.budgets.tris_mid && p.bytes <= recipe.budgets.glb_bytes, id); assert.equal(p.bytes, fs.statSync(DIR + id + '.glb').size, id + ': the manifest is out of date'); }
});
test('each body has both meshes, the attributes the game reads and its own joints, feet on the ground', () => {
  for (const id of ids) {
    const j = glb[id]; assert.deepEqual(j.meshes.map((m) => m.name), ['near', 'mid'], id);
    for (const m of j.meshes) for (const a of ['POSITION', 'NORMAL', 'TEXCOORD_0', 'JOINTS_0', 'WEIGHTS_0', '_ZONE']) assert.ok(a in m.primitives[0].attributes, `${id} ${m.name} ${a}`);
    assert.ok('COLOR_0' in j.meshes[1].primitives[0].attributes, id);
    const b = j.accessors[j.meshes[0].primitives[0].attributes.POSITION]; assert.ok(Math.abs(b.min[1]) < 0.02, `${id} stands at ${b.min[1]}`); assert.ok(b.max[1] > 1.6 && b.max[1] < 2, `${id} is ${b.max[1]} m`);
    for (const [k, p] of Object.entries(j.extras.rest)) assert.ok(REST[k] && Math.hypot(p[0] - REST[k].x, p[1] - REST[k].y, p[2] - REST[k].z) < 0.22, `${id} ${k} is ${p}`);
  }
});
test('nobody has a gap in them: there is body or cloth at every height on both sides', () => {
  for (const id of ids) {
    const { json, bin } = readGlb(fs.readFileSync(DIR + id + '.glb')), a = json.accessors[json.meshes[0].primitives[0].attributes.POSITION], v = json.bufferViews[a.bufferView], P = new Float32Array(bin.buffer.slice(bin.byteOffset + v.byteOffset, bin.byteOffset + v.byteOffset + a.count * 12)), S = 0.1;
    for (const sg of [1, -1]) { const seen = new Set(); for (let i = 0; i < a.count; i++) if (P[i * 3] * sg > 0) seen.add(Math.floor(P[i * 3 + 1] / S)); for (let k = 0; k < 16; k++) assert.ok(seen.has(k), `${id} has nothing at ${(k * S).toFixed(1)} m`); }
  }
});
test('variants keep their sex, the road worker a hard hat, the dry twins their umbrella owner, and all bodies are used', () => {
  const used = new Set();
  for (let v = 0; v < PED_BASE; v++) { const c = casting(v, people); used.add(c.id); if (PEDS[v].voiceGroup) assert.equal(people[c.id].sex, PEDS[v].voiceGroup === 'women' ? 'f' : 'm'); if (PEDS[v].headwear === 'hardhat') assert.equal(people[c.id].hat, 'hardhat'); assert.deepEqual(casting(v, people), c); }
  for (const u of PED_UMBRELLAS) { const a = casting(u, people), b = casting(PED_DRY[u], people); assert.equal(a.id, b.id); assert.deepEqual(a.dye, b.dye); }
  const street = ids.filter((id) => !people[id].role); assert.deepEqual([...used].sort(), street.sort());
  for (let v = 0; v < 5; v++) assert.equal(people[officer(v, people).id].role, 'police');
});

// ---- movement ----
function person(id, seed = 1) {
  const rig = makeRig(false); if (id) applyRest(rig, glb[id].extras.rest); const group = new THREE.Group(); group.add(rig.root); let k = seed;
  return { bones: rig.bones, boneList: rig.list, skeleton: rig.skeleton, group, pos: group.position, anim: makeAnimState(1), state: 'normal', scaleY: 1, scaleXZ: 1, camDist: 5, umbrella: 0, carrySide: 0, spec: PEDS[8], style: makeStyle(() => (k = (k * 0.7548777 + 0.137) % 1), {}) };
}
const step = (c, speed, n, each) => { c.anim.speed = speed; for (let i = 0; i < n; i++) { c.group.position.z += speed / 60; c.group.updateMatrixWorld(true); animateNpc(c, 1 / 60); c.group.updateMatrixWorld(true); each?.(i); } };
const at = (b) => b.getWorldPosition(new THREE.Vector3());

test('a body at rest is bound where its bones are', () => {
  const rig = makeRig(false); applyRest(rig, glb.f01.extras.rest); rig.root.updateMatrixWorld(true); rig.skeleton.update();
  const m = rig.skeleton.boneMatrices; for (let i = 0; i < rig.list.length; i++) for (let k = 0; k < 16; k++) assert.ok(Math.abs(m[i * 16 + k] - (k % 5 === 0 ? 1 : 0)) < 1e-5, rig.list[i].name);
});
test('walking, jogging, standing and every gesture give finite, upright poses with the feet near the ground', () => {
  for (const [act, speed] of [[null, 0], [null, 0.6], [null, 1.3], [null, 2.6], [null, 4.6], ...Object.keys(ACTS).filter((a) => a !== 'sit_talk').map((a) => [a, 0]), ['phone', 1.3]]) {
    const c = person('m02'); c.act = act;
    step(c, speed, 150, (i) => { if (i < 60) return; const h = at(c.bones.head), f = Math.min(at(c.bones.toeL).y, at(c.bones.toeR).y); assert.ok(Number.isFinite(h.x + h.y + h.z)); assert.ok(h.y > (act === 'cower' ? 0.6 : 1.3), `${act} at ${speed}: head at ${h.y}`); assert.ok(f > -0.06 && f < 0.2, `${act} at ${speed}: lowest toe at ${f.toFixed(3)}`); });
  }
});
test('a planted foot does not slide when somebody walks', () => {
  const c = person('m02'); step(c, 1.3, 90); const slide = []; let L = null;
  step(c, 1.3, 240, () => { const p = [at(c.bones.toeL), at(c.bones.toeR)]; if (L) { const k = p[0].y < p[1].y ? 0 : 1; slide.push(Math.hypot(p[k].x - L[k].x, p[k].z - L[k].z) * 60); } L = p; });
  slide.sort((a, b) => a - b); assert.ok(slide[slide.length >> 1] < 0.25, `the lower foot moves at ${slide[slide.length >> 1].toFixed(2)} m/s`);
});
test('people who wait stand over their feet', () => {
  for (let k = 0; k < STANDS.length; k++) { const c = person('m02'); c.style.stand = k; step(c, 0, 900, (i) => { if (i < 90) return; const h = at(c.bones.hips), L = at(c.bones.footL), R = at(c.bones.footR), x = h.x - (L.x + R.x) / 2, z = h.z - (L.z + R.z) / 2; assert.ok(Math.abs(x) < 0.09 && z > -0.02 && z < 0.09, `${STANDS[k].name}: hips ${(x * 100).toFixed(0)} cm across, ${(z * 100).toFixed(0)} cm ahead of the ankles`); }); }
});
test('eight different walks and three ways of standing', () => { assert.equal(new Set(WALKS.map((w) => w.speed)).size, 8); assert.equal(STANDS.length, 3); });
test('the clips are the ones the pinned recordings give', { skip: !fs.existsSync('tools/mocap/cache') }, () => { execFileSync(process.execPath, ['tools/mocap/npc.mjs', '--check'], { stdio: 'pipe' }); });
