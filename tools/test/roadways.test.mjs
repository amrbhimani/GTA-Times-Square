// Elevated roadways at run time: the reader and plan geometry (src/core/roadways.js), the asset the city level
// imports, and the decks, piers and collision built from it (src/world/landmarks/ramps.js).
import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import * as THREE from 'three';
import { parseRoadways, allRamps, deckEdges, deckCrossesRect, clearLotsUnderDecks, ROADWAYS_SCHEMA } from '../../src/core/roadways.js';
import { makeCollision } from '../../src/core/collision.js';
import { makeGround } from '../../src/core/ground.js';
import { parseTerrain } from '../../src/core/terrain.js';
import { level, surfaceAt, groundY } from '../../src/data/city.js';
import { addElevatedRoadways, SHAPE } from '../../src/world/landmarks/ramps.js';

const ramp = (points, widthM = 6, ends = ['open', 'open']) => ({ id: 1, part: 0, name: 'TEST', widthM, ends, points });
const doc = (ramps) => ({ schemaVersion: ROADWAYS_SCHEMA, kind: 'elevated-roadways', region: 'test', sets: [{ id: 'set', ramps }] });

test('parseRoadways refuses what is not this format', () => {
  assert.equal(parseRoadways(doc([ramp([[0, 5, 0], [10, 5, 0]])])).sets.length, 1);
  assert.throws(() => parseRoadways({ ...doc([]), schemaVersion: 99 }), /schema 99, this game reads 1/);
  assert.throws(() => parseRoadways(doc([])), /set set has no ramps/);
  assert.throws(() => parseRoadways(doc([ramp([[0, 5, 0], [10, 5, 0]], null)])), /has no width/);
  assert.throws(() => parseRoadways(doc([ramp([[0, 5, 0]])])), /bad centre line/);
  assert.throws(() => parseRoadways(doc([ramp([[0, 5, 0], [10, 5, 0]], 6, ['open', 'loose'])])), /bad ends/);
});

test('deck edges run parallel to the centre line, left of travel first, and meet in a mitre at a bend', () => {
  // east, then south: left of travel is -z, then +x
  const { left, right } = deckEdges([[0, 5, 0], [10, 6, 0], [10, 7, 10]], 2);
  assert.deepEqual(left[0], [0, 5, -2]);
  assert.deepEqual(right[0], [0, 5, 2]);
  for (const [got, want] of [[left[1], [12, 6, -2]], [right[1], [8, 6, 2]], [left[2], [12, 7, 10]], [right[2], [8, 7, 10]]]) {
    got.forEach((v, k) => assert.ok(Math.abs(v - want[k]) < 1e-9, `${got} is not ${want}`));
  }
  assert.throws(() => deckEdges([[0, 0, 0], [0, 1, 0]], 2), /coincide/);
});

test('a deck crosses a rectangle it runs over, touches or passes within half its width of', () => {
  const r = ramp([[0, 5, 0], [100, 5, 0]]), rect = (minX, maxX, minZ, maxZ) => ({ minX, maxX, minZ, maxZ });
  assert.equal(deckCrossesRect(r, rect(40, 60, -20, 20)), true);     // the line goes through it
  assert.equal(deckCrossesRect(r, rect(40, 60, 2.5, 20)), true);     // only the deck's edge does
  assert.equal(deckCrossesRect(r, rect(40, 60, 3.5, 20)), false);
  assert.equal(deckCrossesRect(r, rect(103.5, 120, -1, 1)), false);
  assert.equal(deckCrossesRect(ramp([[0, 5, 0], [100, 5, 100]]), rect(60, 70, 30, 55)), false);   // its corner is 3.5 m from the line
  assert.equal(deckCrossesRect(ramp([[0, 5, 0], [100, 5, 100]]), rect(60, 70, 30, 57)), true);    // and here 2.1 m
});

test('filler buildings under a deck are removed, anything else there stops the level', () => {
  const roadways = doc([ramp([[0, 5, 0], [100, 5, 0]])]), box = (id, minX, over = {}) => ({ id, minX, maxX: minX + 10, minZ: -5, maxZ: 5, outer: true, ...over });
  const { lots, removed, yards } = clearLotsUnderDecks([box('a', 10), box('b', 200), box('c', 50)], roadways);
  assert.deepEqual([lots.map((l) => l.id), removed, yards.map((y) => y.id)], [['b'], ['a', 'c'], ['a', 'c']]);
  assert.deepEqual(yards[0], (({ id, minX, maxX, minZ, maxZ }) => ({ id, minX, maxX, minZ, maxZ }))(box('a', 10)));
  assert.throws(() => clearLotsUnderDecks([box('core', 10, { outer: false })], roadways), /crosses lot core, which is not a filler building/);
  assert.throws(() => clearLotsUnderDecks([box('mark', 10, { custom: 'mark' })], roadways), /crosses lot mark/);
});

// ---- the city level ----
const file = new URL('../../public' + level.terrain.src, import.meta.url), header = JSON.parse(fs.readFileSync(file));
const terrain = parseTerrain(header, fs.readFileSync(new URL(header.bin, file)));
const world = makeGround(level, terrain, surfaceAt, groundY);

test('the city level has the bus terminal\'s ramps, in the terrain\'s frame, and no building where they run', () => {
  const roadways = parseRoadways(level.roadways), ramps = allRamps(roadways), b = level.bounds;
  assert.equal(roadways.frameHash, header.frameHash, 'the roadways and the terrain were generated in different frames');
  assert.deepEqual(roadways.sets.map((s) => s.id), ['port_authority_ramps']);
  for (const r of ramps) for (const [x, , z] of r.points) assert.ok(x >= b.minX && x <= b.maxX && z >= b.minZ && z <= b.maxZ, `ramp ${r.id} leaves the map at (${x}, ${z})`);
  for (const l of level.lots) assert.ok(l.custom || !ramps.some((r) => deckCrossesRect(r, l)), `lot ${l.id} stands under a deck`);
  // the avenue they cross
  const ninth = level.streets.find((s) => s.id === 'ninth');
  assert.ok(ramps.filter((r) => r.points.some((p) => Math.abs(p[0] - ninth.c) < ninth.half)).length >= 4);
});

test('the built ramps leave every street clear for traffic and stand their piers off the roadway', () => {
  const group = new THREE.Group(), collision = makeCollision(world.groundY);
  const before = collision.boxes.length;
  addElevatedRoadways({ level: world.level, surfaceAt, groundY: world.groundY, gradeY: world.gradeY, collision }, group);
  const [set] = group.children;
  assert.equal(set.name, 'port_authority_ramps');
  assert.deepEqual(set.children.map((m) => m.material.name).sort(), ['ramp_asphalt', 'ramp_concrete', 'ramp_girder', 'ramp_soffit']);
  for (const m of set.children) for (const v of m.geometry.attributes.position.array) assert.ok(Number.isFinite(v));
  const boxes = collision.boxes.slice(before), piers = boxes.filter((bx) => bx.y0 < world.gradeY(bx.minX, bx.minZ));
  assert.ok(piers.length >= 12, `${piers.length} piers`);
  for (const p of piers) for (const [x, z] of [[p.minX, p.minZ], [p.maxX, p.minZ], [p.maxX, p.maxZ], [p.minX, p.maxZ]]) assert.equal(surfaceAt(x, z), 'sidewalk', `a pier stands on ${surfaceAt(x, z)} at (${x}, ${z})`);
  // 4.42 m is the 14 ft 6 in legal clearance of a New York City street; the decks are far above it
  const CLEAR = 4.42;
  for (const bx of boxes) {
    if (piers.includes(bx)) continue;
    for (const [x, z] of [[bx.minX, bx.minZ], [bx.maxX, bx.minZ], [bx.maxX, bx.maxZ], [bx.minX, bx.maxZ]]) {
      assert.ok(bx.y0 - world.groundY(x, z) >= CLEAR, `the deck is ${(bx.y0 - world.groundY(x, z)).toFixed(2)} m over the ground at (${x}, ${z})`);
    }
  }
  // a truck-sized body driven down every lane of Ninth Avenue under the decks touches nothing
  const ninth = level.streets.find((s) => s.id === 'ninth');
  for (const lane of ninth.lanes) for (let z = level.bounds.maxZ - 80; z <= level.bounds.maxZ; z += 0.5) {
    const pos = { x: ninth.c + lane, z }, hit = collision.resolveCircle(pos, 1.3, { y: world.groundY(pos.x, z), height: 4.1 });
    assert.equal(hit.hit, false, `a truck in lane ${lane} of Ninth Avenue hits a ${hit.tag} at z = ${z}`);
  }
  // and the decks are solid: a point on a deck is inside a box
  const r = allRamps(level.roadways)[0], [x, y, z] = r.points[1];
  assert.ok(boxes.some((bx) => x >= bx.minX && x <= bx.maxX && z >= bx.minZ && z <= bx.maxZ && y - 0.1 > bx.y0 && y - 0.1 < bx.y1));
  assert.ok(SHAPE.deckDepth > 0);
});
