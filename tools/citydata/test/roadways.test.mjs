// Stage 3, generate: the elevated-roadways asset takes its lines, widths and deck heights from the tiles, joins the
// heights where ramps meet, and stops on data it cannot build from.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { roadwaysAsset, ROADWAYS } from '../lib/roadways.mjs';
import { parseRoadways, ROADWAYS_SCHEMA } from '../../../src/core/roadways.js';

// One 256 m tile of flat ground at y = 0. Ramp 1 runs east along z = 10 and meets ramp 2, which runs south along
// x = 110 and has no width in the survey. MAIN ST lies on the ground under ramp 1.
const frameDef = { tileSize: 256, elevation: { navd88AtY0M: 10 } };
const source = (dataset) => ({ dataset, rowsUpdatedAt: '2024-01-01T00:00:00.000Z', sha256: 'f'.repeat(64) });
const street = (id, name, type, line, widthM) => ({
  id, name, type, widthM, travelLanes: 1, flow: 'forward', level: type === 'ramp' ? { from: 4, to: 4 } : { from: 0, to: 0 },
  lines: [line], bbox: [Math.min(...line.map((p) => p[0])), Math.min(...line.map((p) => p[1])), Math.max(...line.map((p) => p[0])), Math.max(...line.map((p) => p[1]))],
});
const point = (id, kind, x, z, y) => ({ id, kind, position: [x, z], y, navd88M: y + 10 });
const STREETS = [
  street(1, 'TEST RAMP', 'ramp', [[10, 10], [110, 10]], 6),
  street(2, 'TEST RAMP', 'ramp', [[110, 10], [110, 60]], null),
  street(3, 'MAIN ST', 'street', [[10, 10], [110, 10]], 12),
];
const POINTS = [
  point('a', 'bridge', 30, 11, 5),        // on ramp 1, 20 m along
  point('b', 'spot', 90, 10, 8),          // a spot 8 m above the ground: the deck of ramp 1, 80 m along
  point('c', 'spot', 60, 10.5, 0.1),      // a spot on the ground: MAIN ST under the ramp
  point('d', 'bridge', 110, 50, 9),       // on ramp 2, 40 m along
  point('e', 'bridge', 200, 200, 30),     // another structure
  point('f', 'roof', 30, 10, 40),
];
function tile(key, { streets = STREETS, elevation = POINTS } = {}) {
  const [i, j] = key.split('_').map(Number), n = 5, cellM = 64;
  return {
    tile: { key }, streets, elevation,
    sources: { elevation: source('elev'), streets: source('cscl') },
    terrain: { grid: { x0: i * 256, z0: j * 256, cellM, cols: n, rows: n, yCm: new Array(n * n).fill(0) } },
  };
}
const region = (over = {}) => ({ id: 'test', bounds: { minX: 0, maxX: 120, minZ: 0, maxZ: 40 }, elevatedRoadways: [{ id: 'test_ramps', name: 'Test ramps', streetName: '^TEST RAMP$' }], ...over });
const make = (tiles = [tile('0_0')], r = region()) => roadwaysAsset({ region: r, tiles, frameDef, frameHash: 'abc' });

test('lines, widths and heights come from the tiles; ramps share a height where they meet; the region cuts them', () => {
  const doc = make(), [set] = doc.sets, [one, two] = set.ramps;
  assert.equal(doc.schemaVersion, ROADWAYS_SCHEMA);
  assert.equal(doc.frameHash, 'abc');
  assert.deepEqual(doc.sources, { elevation: { dataset: 'elev', rowsUpdatedAt: '2024-01-01T00:00:00.000Z' }, streets: { dataset: 'cscl', rowsUpdatedAt: '2024-01-01T00:00:00.000Z' } });
  assert.deepEqual(set.ramps.map((r) => r.id), [1, 2]);
  // ramp 1: level up to its first point, straight between its two, and on at the node's height (the nearer of b and d)
  assert.deepEqual(one.points, [[10, 5, 10], [30, 5, 10], [90, 8, 10], [110, 8, 10]]);
  assert.deepEqual(one.ends, ['open', 'joint']);
  assert.deepEqual(one.heights.map((h) => [h.point, h.kind, h.alongM, h.y]), [['a', 'bridge', 20, 5], ['b', 'spot', 80, 8]]);
  assert.deepEqual([one.widthM, one.widthFrom], [6, null]);
  // ramp 2: the width of the ramp it continues, the node's height at its start, cut where it leaves the region
  assert.deepEqual([two.widthM, two.widthFrom], [6, 1]);
  assert.deepEqual(two.points, [[110, 8, 10], [110, 8.75, 40]]);
  assert.deepEqual(two.ends, ['joint', 'clipped']);
  assert.deepEqual(set.stats, { ramps: 2, lengthM: 130, minYM: 5, maxYM: 8.75, minClearanceM: 5, deckPoints: 3 });
  assert.equal(parseRoadways(JSON.parse(JSON.stringify(doc))).sets.length, 1);
});

test('the same tiles give the same document, whatever order they come in and however often a feature repeats', () => {
  // whole features are in every tile they touch
  const a = make([tile('0_0'), tile('0_-1')]), b = make([tile('0_-1'), tile('0_0')]);
  assert.equal(JSON.stringify(a), JSON.stringify(b));
  assert.deepEqual(a.sets, make().sets);
});

test('it stops on what it cannot build: no ramp, no height, no width, a point on the wrong deck', () => {
  assert.throws(() => make(undefined, region({ elevatedRoadways: [{ id: 'none', name: 'None', streetName: '^NO SUCH RAMP$' }] })), /set "none" of region test matches no ramp inside the region/);
  assert.throws(() => make([tile('0_0', { elevation: POINTS.filter((q) => q.kind === 'roof' || q.id === 'c') })]), /ramp 1 \(TEST RAMP\) has no deck height/);
  const alone = [street(1, 'TEST RAMP', 'ramp', [[10, 10], [110, 10]], null)];
  assert.throws(() => make([tile('0_0', { streets: alone })]), /ramp 1 \(TEST RAMP\) has no width in the CSCL/);
  // 4 m up in 10 m: a point of a deck above this one
  const steep = [...POINTS, point('g', 'bridge', 40, 10, 9)];
  assert.throws(() => make([tile('0_0', { elevation: steep })]), new RegExp(`ramp 1 \\(TEST RAMP\\) would climb 40\\.0 % .* over ${ROADWAYS.maxGradePct} %`));
  const broken = [{ ...STREETS[0], lines: [[[10, 10], [50, 10]], [[60, 10], [110, 10]]] }];
  assert.throws(() => make([tile('0_0', { streets: broken })]), /pieces of ramp 1 \(TEST RAMP\) do not join/);
});

test('a ramp without a point of its own takes the heights of the ramps at its ends', () => {
  // ramp 2 between ramp 1 (8 m at their node) and ramp 4 (12 m at theirs), with no point on it
  const streets = [STREETS[0], street(2, 'TEST RAMP', 'ramp', [[110, 10], [110, 60]], 6), street(4, 'TEST RAMP', 'ramp', [[110, 60], [110, 160]], 6)];
  const elevation = [POINTS[0], POINTS[1], point('h', 'bridge', 110, 70, 12)];
  const doc = make([tile('0_0', { streets, elevation })], region({ bounds: { minX: 0, maxX: 120, minZ: 0, maxZ: 200 } }));
  assert.deepEqual(doc.sets[0].ramps[1].points, [[110, 8, 10], [110, 12, 60]]);
});
