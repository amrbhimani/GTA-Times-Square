import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import * as THREE from 'three';
import { packVehicle } from '../meshopt/vehicles.mjs';
import { decodeVehicle } from '../../src/vehicles/meshopt.js';
import { authoredCars } from '../../src/vehicles/authored.js';
import { Batch, worldFrame, buildMeshes } from '../../src/world/buildings/batch.js';
import { skylineBatches } from '../../src/world/backdrop/skyline.js';
import { create as backdrop } from '../../src/world/backdrop/index.js';
import { level, surfaceAt, groundY } from '../../src/data/city.js';
import { makeRng } from '../../src/core/util.js';
import { makeLod } from '../../src/world/lod.js';
import { makeGround } from '../../src/core/ground.js';
import { parseTerrain } from '../../src/core/terrain.js';

const asset = file => readFile(new URL('../../public/assets/' + file, import.meta.url));

test('vehicle pack preserves body, doors, wheels, decals and both distant models', async () => {
  const dir = 'vehicles/taxi/';
  const j = JSON.parse(await asset(dir + 'model.json'));
  const original = await asset(dir + j.file);
  const { model, bin } = await packVehicle(j, original);
  assert.ok(bin.length < original.length);
  const data = Uint8Array.from(bin).buffer;
  const raw = await decodeVehicle(model, data);
  assert.ok(original.equals(new Uint8Array(raw)));
  assert.equal(await decodeVehicle(j, raw), raw);
  const [near, mid, far] = authoredCars({ j: model, bin: raw }, {});
  assert.ok(near.wheel.parts.length && mid.parts.map.size && far.parts.map.size);
  for (const side of ['dL:', 'dR:']) assert.ok([...near.parts.map.keys()].some(k => k.startsWith(side)));
  assert.ok(original.equals(new Uint8Array(raw)), 'decal remapping must leave the source bytes unchanged');
  await assert.rejects(decodeVehicle(model, data.slice(0, -1)), /Invalid vehicle stream/);
});

test('simple surfaces use exact normalized bytes, angled walls and atlas UVs retain floats', () => {
  const batch = new Batch(), F = worldFrame(batch);
  F.box('wall', 0, 2, 1, 4, 0, 1);
  F.quadN('slope', [0,0,0], [1,0,0], [1,1,1], [0,1,1], [.2,.3,.4,.5]);
  const material = new THREE.MeshBasicMaterial();
  const build = compact => buildMeshes(batch, () => ({material}), new THREE.Group(), 'test', compact).map(m => m.geometry);
  const original = build(false), packed = build(true);
  const bytes = geometries => geometries.reduce((total, g) => total +
    g.attributes.uv.array.byteLength + g.attributes.normal.array.byteLength, 0);
  assert.ok(bytes(packed) < bytes(original));
  for (const key of ['uv', 'normal']) {
    assert.ok(packed[0].attributes[key].normalized);
    assert.ok(packed[1].attributes[key].array instanceof Float32Array);
    for (const [i, g] of packed.entries()) {
      const a = g.attributes[key], b = original[i].attributes[key];
      for (let v = 0; v < a.count; v++) for (let k = 0; k < a.itemSize; k++) {
        assert.ok(a.getComponent(v,k) === b.getComponent(v,k));
      }
    }
  }
});

test('shader-driven vehicles stay visible across skyline batch boundaries', () => {
  const traffic = {x:1,z:0,mov:[2,0,0,500]}, wall = {x:1,z:0};
  const batches = skylineBatches([traffic,wall], true);
  assert.deepEqual(batches.find(b => b.cull).list, [wall]);
  assert.deepEqual(batches.find(b => !b.cull).list, [traffic]);
});

test('Midtown skyline culls complete batches while preserving visible boxes and diagonal lots', async t => {
  const header = JSON.parse(await asset('world/terrain/midtown_west.json'));
  const terrain = parseTerrain(header, await asset('world/terrain/' + header.bin));
  const ground = makeGround(level, terrain, surfaceAt, groundY);
  const G = { ...ground, terrain, scene: new THREE.Scene(), rng: makeRng(level.seed), params: {} };
  G.lod = makeLod(G);
  const { group } = await backdrop(G);
  const meshes = group.children.filter(m => m.name.startsWith('backdrop_city'));
  const matrix = new THREE.Matrix4(), box = new THREE.Box3();
  let total = 0;
  for (const m of meshes) {
    total += m.count;
    if (!m.frustumCulled) continue;
    for (let i = 0; i < m.count; i++) {
      m.getMatrixAt(i, matrix);
      box.copy(m.geometry.boundingBox).applyMatrix4(matrix);
      assert.ok(m.boundingBox.containsBox(box));
    }
  }
  // Survey three positions across the grid, looking along eight headings each.
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, .1, 2500);
  let views = 0, submitted = 0, calls = 0;
  for (const x of [0, -450, -1000]) for (let i = 0; i < 8; i++) {
    camera.position.set(x, 2 + G.gradeY(x,0), 0);
    camera.rotation.y = i * Math.PI / 4;
    camera.updateMatrixWorld();
    const f = new THREE.Frustum().setFromProjectionMatrix(matrix.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const m of meshes) if (!m.frustumCulled || f.intersectsObject(m)) {
      submitted += m.count;
      calls++;
    }
    views++;
  }
  t.diagnostic('skyline: ' + total + ' boxes, mean ' + Math.round(submitted/views) + ' submitted in ' + (calls/views).toFixed(1) + ' batches');
  assert.ok(submitted < total * views);
  const diagonals = G.level.lots.filter(l => l.diag && !l.custom);
  const matched = new Set();
  for (const m of group.children.filter(m => m.name.startsWith('backdrop_proxies@'))) {
    const a = m.geometry.attributes.iMov;
    for (let i = 0; i < a.count; i++) {
      if (a.getW(i) >= 0) continue;
      m.getMatrixAt(i, matrix);
      const [cx,,cz] = matrix.elements.slice(12);
      const lot = diagonals.find(l => Math.abs((l.minX+l.maxX)/2-cx) < .001 && Math.abs((l.minZ+l.maxZ)/2-cz) < .001);
      assert.ok(lot);
      const edge = cx + a.getZ(i) * matrix.elements[0] / 2;
      assert.ok(Math.abs(edge + a.getX(i) * matrix.elements[0] - lot.diag.xN) < .001);
      assert.ok(Math.abs(edge + a.getY(i) * matrix.elements[0] - lot.diag.xS) < .001);
      matched.add(lot.id);
    }
  }
  assert.equal(matched.size, diagonals.length);
});
