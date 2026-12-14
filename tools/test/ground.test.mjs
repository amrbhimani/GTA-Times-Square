import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import { Vector3 } from 'three';
import { makeCollision } from '../../src/core/collision.js';
import { makeGround } from '../../src/core/ground.js';
import { parseTerrain } from '../../src/core/terrain.js';
import { level, surfaceAt, groundY } from '../../src/data/city.js';
import { Bufs } from '../../src/world/street/geom.js';
import { buildGround } from '../../src/world/street/ground.js';
import { buildLayout, R_CORNER } from '../../src/world/street/layout.js';

const file = new URL('../../public' + level.terrain.src, import.meta.url);
const header = JSON.parse(fs.readFileSync(file));
const terrain = parseTerrain(header, fs.readFileSync(new URL(header.bin, file)));
const G = { ...makeGround(level, terrain, surfaceAt, groundY), terrain };

test('city ground follows real grade, including kerbs, alley dishes and pier transitions', () => {
  const { AVE, ST } = level.grid, z = ST[44];
  for (const x of Object.values(AVE)) assert.equal(G.groundY(x, z), terrain.heightAt(x, z));
  assert.ok(G.groundY(AVE.sixth, z) - G.groundY(AVE.twelfth, z) > 15);
  const { shore, piers, waterY } = G.level.river;
  for (const p of piers) {
    const mid = (p.minZ + p.maxZ) / 2;
    assert.equal(G.groundY(p.minX + 1, mid), G.gradeY(shore, mid) + level.curbH);
    assert.ok(G.groundY(shore, mid) > waterY);
  }
  assert.equal(G.groundY(shore - 1, 0), waterY);
  for (const a of level.alleys) {
    const mid = (a.from + a.to) / 2;
    assert.equal(G.groundY(a.c, mid), G.gradeY(a.c, mid) - 0.05);
    assert.equal(G.groundY(a.c, a.from), G.gradeY(a.c, a.from) + level.curbH);
  }
});

test('a crossing slopes up from the rounded asphalt corner to the sidewalk', () => {
  const { c, o, q } = G.layout.corners[0];
  const rise = (x, z) => G.groundY(x, z) - G.gradeY(x, z);
  assert.equal(rise(q[0] * 0.9 + c[0] * 0.1, q[1] * 0.9 + c[1] * 0.1), 0);
  const ramp = rise(c[0] + o[0] * (R_CORNER - 0.4), c[1] + o[1] * (R_CORNER - 0.4));
  assert.ok(Math.abs(ramp - 0.05) < 0.001);
  assert.ok(Math.abs(rise(...c) - level.curbH) < 1e-9);
});

test('terrain placement is repeatable, keeps buildings upright and leaves flat levels alone', () => {
  assert.deepEqual(G.level.shots, makeGround(level, terrain, surfaceAt, groundY).level.shots);
  const { cam } = G.level.shots.west_44;
  assert.equal(cam[1], G.gradeY(cam[0], cam[2]) + level.shots.west_44.cam[1]);
  for (const l of G.level.lots) {
    assert.ok(l.footing < l.grade);
    for (const x of [l.minX, l.maxX]) for (const z of [l.minZ, l.maxZ]) {
      assert.ok(l.footing <= G.gradeY(x, z));
      // A kit building's floor is never below the street at its corners.
      if (!l.custom) assert.ok(l.grade >= G.gradeY(x, z));
    }
  }
  const flat = makeGround(level, null, surfaceAt, groundY);
  assert.equal(flat.level, level);
  assert.equal(flat.gradeY(-800, 40), 0);
  assert.equal(flat.groundY, groundY);
  assert.throws(() => makeGround(level, { ...terrain, heightAt: () => null }, surfaceAt, groundY), /No street grade/);
});

test('every asphalt triangle follows the survey within the paint clearance', () => {
  const bufs = new Bufs(G);
  buildGround(G, bufs, buildLayout(G.level, terrain));
  const { p, i, n } = bufs.get('asphalt_wet');
  let worst = 0;
  for (let k = 0; k < i.length; k += 3) {
    let x = 0, y = 0, z = 0;
    for (let j = k; j < k + 3; j++) {
      const a = i[j] * 3;
      x += p[a]; y += p[a + 1]; z += p[a + 2];
      assert.ok(n[a + 1] > 0.95);
    }
    worst = Math.max(worst, Math.abs(y / 3 - G.gradeY(x / 3, z / 3)));
  }
  assert.ok(i.length && worst < 0.006, 'worst centroid error in metres: ' + worst);
});

test('alleys follow both the LiDAR bends and the drain profile between grid lines', () => {
  assert.equal(header.sources.lidar.dataset, '9307');
  const bufs = new Bufs(G);
  buildGround(G, bufs, G.layout);
  const { p, i } = bufs.get('alley_concrete');
  let worst = 0;
  for (let k = 0; k < i.length; k += 3) {
    const centre = axis => (p[i[k] * 3 + axis] + p[i[k + 1] * 3 + axis] + p[i[k + 2] * 3 + axis]) / 3;
    worst = Math.max(worst, Math.abs(centre(1) - G.groundY(centre(0), centre(2))));
  }
  assert.ok(i.length && worst < 0.01, 'worst alley error in metres: ' + worst);
});

test('ground rays and solids work below zero, uphill and with ground ignored', () => {
  const collision = makeCollision((x, z) => -10 + x / 10);
  const start = new Vector3(0, -9, 0), down = new Vector3(0, -1, 0);
  assert.equal(collision.raycast(start, down).dist, 1);
  assert.equal(collision.raycast(start, down, 10, { noGround: true }), null);
  assert.ok(Math.abs(collision.raycast(start, new Vector3(1, 0, 0)).dist - 10) < 0.001);
  collision.addCircle({ x: 2, z: 0, r: 0.2, y0: -10, y1: -8, tag: 'pole' });
  assert.equal(collision.raycast(start, new Vector3(1, 0, 0)).tag, 'pole');
  assert.ok(collision.resolveCircle({ x: 2.1, z: 0 }, 0.4).hit);
});
