import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  signedArea, cleanPath, projectPolygon, ringCentroid, anchorOf, fitLine, intersectLines, linesMidpoint,
  clipLinesToRect, clipPolygonsToRect, pointInRing, round,
} from '../lib/geo.mjs';

// A frame stand-in that treats lon/lat as game metres: the geometry code is tested on its own.
const identity = { toGame: (lon, lat) => [lon, lat] };
const square = [[0, 0], [10, 0], [10, 10], [0, 10]];

test('signed area follows the documented convention', () => {
  assert.equal(signedArea(square), 100);
  assert.equal(signedArea([...square].reverse()), -100);
});

test('cleanPath drops sub-centimetre repeats and the closing point', () => {
  assert.deepEqual(cleanPath([[0, 0], [0, 0.001], [1, 0], [1, 0], [0, 0]], true), [[0, 0], [1, 0]]);
  assert.deepEqual(cleanPath([[0, 0], [1, 0], [0, 0]], false), [[0, 0], [1, 0], [0, 0]]);
});

test('projectPolygon winds outer rings positive and holes negative, whatever the input', () => {
  const hole = [[2, 2], [4, 2], [4, 4], [2, 4]];
  for (const outer of [square, [...square].reverse()]) for (const h of [hole, [...hole].reverse()]) {
    const p = projectPolygon(identity, [[...outer, outer[0]], [...h, h[0]]]);
    assert.ok(signedArea(p.outer) > 0);
    assert.equal(p.holes.length, 1);
    assert.ok(signedArea(p.holes[0]) < 0);
  }
});

test('projectPolygon rejects degenerate outer rings and drops degenerate holes', () => {
  assert.equal(projectPolygon(identity, [[[0, 0], [1, 0], [2, 0], [0, 0]]]), null);
  const p = projectPolygon(identity, [[...square, square[0]], [[1, 1], [1.001, 1], [1, 1]]]);
  assert.equal(p.holes.length, 0);
});

test('centroid and anchors', () => {
  assert.deepEqual(ringCentroid(square).map(round), [5, 5]);
  // an L whose centroid falls outside it: the anchor must still lie on the shape
  const L = [[0, 0], [10, 0], [10, 1], [1, 1], [1, 10], [0, 10]];
  assert.equal(pointInRing(ringCentroid(L), L), false);
  const a = anchorOf({ polygons: [{ outer: L, holes: [] }] });
  assert.deepEqual(a, L[0]);
  assert.deepEqual(anchorOf({ lines: [[[0, 0], [10, 0]]] }), [5, 0]);
  assert.deepEqual(linesMidpoint([[[0, 0], [2, 0]], [[0, 5], [0, 7]]]), [2, 0]);
});

test('fitLine and intersectLines recover a grid crossing', () => {
  const a = fitLine([[0, -5], [0.01, 0], [-0.01, 5]]), b = fitLine([[-5, 3], [0, 3], [5, 3]]);
  const p = intersectLines(a, b);
  assert.ok(Math.abs(p[0]) < 0.01 && Math.abs(p[1] - 3) < 1e-9);
  assert.equal(intersectLines(b, fitLine([[0, 7], [9, 7]])), null);
});

test('clipLinesToRect cuts at the edges and splits on re-entry', () => {
  const rect = { minX: 0, maxX: 10, minZ: 0, maxZ: 10 };
  assert.deepEqual(clipLinesToRect([[[-5, 5], [15, 5]]], rect), [[[0, 5], [10, 5]]]);
  // in, out, back in: two pieces
  assert.deepEqual(clipLinesToRect([[[5, 5], [5, 15], [8, 15], [8, 5]]], rect), [[[5, 5], [5, 10]], [[8, 10], [8, 5]]]);
  assert.deepEqual(clipLinesToRect([[[20, 20], [30, 30]]], rect), []);
});

test('clipPolygonsToRect keeps holes and the winding convention', () => {
  const big = { outer: [[-10, -10], [20, -10], [20, 20], [-10, 20]], holes: [[[2, 2], [2, 4], [4, 4], [4, 2]]] };
  const [p, ...rest] = clipPolygonsToRect([big], { minX: 0, maxX: 10, minZ: 0, maxZ: 10 });
  assert.equal(rest.length, 0);
  assert.equal(signedArea(p.outer), 100);
  assert.equal(p.holes.length, 1);
  assert.equal(signedArea(p.holes[0]), -4);
  assert.deepEqual(clipPolygonsToRect([big], { minX: 50, maxX: 60, minZ: 50, maxZ: 60 }), []);
});
