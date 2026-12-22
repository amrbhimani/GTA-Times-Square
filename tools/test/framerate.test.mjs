import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeGovernor } from '../../src/render/governor.js';
import { ensureBreakables, mergePrototype } from '../../src/world/breakables.js';
import { kerbHeight } from '../../src/core/ground.js';

const TARGET = 1000 / 60;
// Play `seconds` of frames whose length depends on the level; returns the levels visited and the time spent at each.
function play(governor, seconds, cost, clock = { now: 0 }) {
  const visited = [governor.level], spent = {}, end = clock.now + seconds * 1000;
  while (clock.now < end) {
    const ms = Math.max(TARGET, cost(governor.level, clock.now));
    clock.now += ms; spent[governor.level] = (spent[governor.level] || 0) + ms;
    const next = governor.frame(ms, clock.now);
    if (next !== null) visited.push(next);
  }
  return { visited, spent };
}

test('governor: steps down until the frame rate holds, and up when there is room', () => {
  const slow = makeGovernor({ levels: 6, start: 0, targetMs: TARGET });
  const { visited } = play(slow, 20, (level) => [30, 25, 20, 15, 12, 10][level]);
  assert.equal(slow.level, 3, `ended on ${slow.level} by way of ${visited}`);

  const quick = makeGovernor({ levels: 6, start: 4, targetMs: TARGET });
  play(quick, 90, () => 9);
  assert.equal(quick.level, 0);
});

test('governor: a level that cannot hold is retried less and less often', () => {
  const g = makeGovernor({ levels: 6, start: 2, targetMs: TARGET });
  const { visited, spent } = play(g, 600, (level) => (level < 2 ? 22 : 12));
  assert.ok(visited.length < 20, `changed ${visited.length} times in ten minutes`);
  assert.ok(spent[2] > 0.93 * 600e3, `only ${(spent[2] / 6e3).toFixed(0)}% of the time at the level that holds`);
});

test('governor: when fewer pixels do not help, the picture stays sharp', () => {
  const g = makeGovernor({ levels: 6, start: 1, targetMs: TARGET });
  const { spent } = play(g, 60, () => 24);   // limited by the processor
  assert.ok(spent[1] > 0.85 * 60e3, JSON.stringify(spent));
});

test('governor: one hitch or a hidden tab changes nothing', () => {
  const g = makeGovernor({ levels: 6, start: 2, targetMs: TARGET });
  let n = 0;
  play(g, 60, () => { n++; return n === 400 ? 180 : n === 900 ? 9000 : n > 3000 ? 17 : 17.5; });
  assert.equal(g.level, 2);
});

test('breakables: light furniture of a cell becomes one mesh and still breaks one item at a time', () => {
  const G = { scene: new THREE.Scene(), events: { emit() {} }, collision: { remove() {} } };
  const br = ensureBreakables(G), pole = new THREE.MeshBasicMaterial(), face = new THREE.MeshBasicMaterial();
  const sign = (name) => mergePrototype([{ geo: new THREE.BoxGeometry(0.1, 2.4, 0.1).translate(0, 1.2, 0), mat: pole }, { geo: new THREE.BoxGeometry(0.4, 0.5, 0.02).translate(0, 2.1, 0), mat: face }], name);
  const a = sign('no_standing'), b = sign('loading'), lamp = sign('streetLamp');
  const items = [br.add('sign', a, 10, 1, 0, 0.5), br.add('sign', b, 20, 2, 5, 1), br.add('sign', a, 500, 0, 0), br.add('streetLamp', lamp, 12, 0, 0)];
  const group = new THREE.Group();
  br.flushToGroup(group, { mergeBy: (x) => (x < 100 ? 0 : 1) });
  const merged = group.children.filter((m) => m.name === 'merged_breakables');
  assert.deepEqual(merged.map((m) => m.userData.items.length), [2, 1]);
  assert.equal(merged[0].material.length, 2, 'one draw per material, not per kind of sign');
  assert.ok(group.children.some((m) => m.isInstancedMesh && m.name.startsWith('breakable_')), 'lamps stay instanced');

  // each baked sign stands exactly where its instance would have
  const p = merged[0].geometry.attributes.position, box = (ranges) => { const o = new THREE.Box3(), v = new THREE.Vector3(); for (const [s, c] of ranges) for (let i = s; i < s + c; i++) o.expandByPoint(v.fromBufferAttribute(p, i)); return o; };
  for (const it of items.slice(0, 2)) {
    const m = new THREE.Mesh(it.proto.geometry); m.position.set(it.x, it.y, it.z); m.rotation.y = it.heading; m.updateMatrixWorld();
    const want = new THREE.Box3().setFromObject(m, true), got = box(it._ranges);
    assert.ok(want.min.distanceTo(got.min) < 1e-4 && want.max.distanceTo(got.max) < 1e-4);
  }
  const before = box(items[1]._ranges);
  br.breakItem(items[0]);
  assert.ok(box(items[0]._ranges).getSize(new THREE.Vector3()).length() === 0, 'the broken one is gone');
  assert.ok(box(items[1]._ranges).equals(before), 'its neighbour is untouched');
});

test('kerb heights: packed triangles interpolate and fall back to the kerb', () => {
  const h = kerbHeight([[0, 0, 0, 4000, 0, 0, 0, 4000, 150]], 0.15);
  assert.ok(Math.abs(h(1, 2) - 0.075) < 1e-9);
  assert.equal(h(3.9, 3.9), 0.15);
  assert.equal(h(50, 50), 0.15);
});
