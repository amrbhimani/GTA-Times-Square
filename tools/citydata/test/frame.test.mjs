import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Frame, tileKey, parseTileKey } from '../lib/frame.mjs';

const def = { origin: { lat: 40.757662609, lon: -73.985780139 }, gridBearingDeg: 28.979274, tileSize: 256 };
const frame = new Frame(def);

test('origin maps to (0, 0)', () => {
  const [x, z] = frame.toGame(def.origin.lon, def.origin.lat);
  assert.ok(Math.abs(x) < 1e-6 && Math.abs(z) < 1e-6);
});

test('game -> lon/lat -> game round trip is exact to 1 mm across 10 km', () => {
  for (const [x, z] of [[0, 0], [1234.5, -987.6], [-5000, 5000], [9000, -9000]]) {
    const [lon, lat] = frame.toLonLat(x, z);
    const [x2, z2] = frame.toGame(lon, lat);
    assert.ok(Math.hypot(x2 - x, z2 - z) < 1e-3, `(${x}, ${z}) -> (${x2}, ${z2})`);
  }
});

test('uptown along the grid bearing is -z, and crosstown east is +x', () => {
  // walk 100 m from the origin along the bearing in the local plane
  const b = (def.gridBearingDeg * Math.PI) / 180;
  const [lonU, latU] = frame.fromEN(100 * Math.sin(b), 100 * Math.cos(b));
  const [xu, zu] = frame.toGame(lonU, latU);
  assert.ok(Math.abs(xu) < 1e-6 && Math.abs(zu + 100) < 1e-6, `uptown -> (${xu}, ${zu})`);
  const [lonE, latE] = frame.fromEN(100 * Math.cos(b), -100 * Math.sin(b));
  const [xe, ze] = frame.toGame(lonE, latE);
  assert.ok(Math.abs(xe - 100) < 1e-6 && Math.abs(ze) < 1e-6, `crosstown -> (${xe}, ${ze})`);
});

test('scale is true: 1 km on the ground is 1 km in the game', () => {
  // two points 1 km apart along a meridian near the origin: geodesic length from the WGS84 meridian arc
  // metres per degree of latitude on the WGS84 ellipsoid (standard series, accurate to ~1 cm per degree)
  const lat0 = def.origin.lat, phi = (lat0 * Math.PI) / 180;
  const perDeg = 111_132.954 - 559.822 * Math.cos(2 * phi) + 1.175 * Math.cos(4 * phi);
  const a = frame.toGame(def.origin.lon, lat0), b = frame.toGame(def.origin.lon, lat0 + 1000 / perDeg);
  assert.ok(Math.abs(Math.hypot(b[0] - a[0], b[1] - a[1]) - 1000) < 0.01);
});

test('tiles are half-open and cover a rectangle exactly', () => {
  assert.deepEqual(frame.tileOf(0, 0), [0, 0]);
  assert.deepEqual(frame.tileOf(-0.01, 255.99), [-1, 0]);
  assert.deepEqual(frame.tileOf(256, -256), [1, -1]);
  assert.deepEqual(frame.tilesIn({ minX: -10, maxX: 300, minZ: 0, maxZ: 10 }), [[-1, 0], [0, 0], [1, 0]]);
  assert.deepEqual(frame.tileBounds(-1, 2), { minX: -256, maxX: 0, minZ: 512, maxZ: 768 });
  assert.throws(() => frame.tilesIn({ minX: 5, maxX: 5, minZ: 0, maxZ: 1 }));
});

test('tile keys round-trip and reject garbage', () => {
  assert.deepEqual(parseTileKey(tileKey(-7, 12)), [-7, 12]);
  assert.throws(() => parseTileKey('7-12'));
});

test('a rectangle becomes a closed counter-clockwise lon/lat ring', () => {
  const ring = frame.rectToLonLatRing({ minX: 0, maxX: 100, minZ: 0, maxZ: 100 });
  assert.equal(ring.length, 5);
  assert.deepEqual(ring[0], ring[4]);
  let a = 0;
  for (let k = 0; k < 4; k++) a += ring[k][0] * ring[k + 1][1] - ring[k + 1][0] * ring[k][1];
  assert.ok(a > 0);
});

test('invalid definitions fail loudly', () => {
  assert.throws(() => new Frame({ ...def, gridBearingDeg: undefined }), /gridBearingDeg/);
  assert.throws(() => new Frame({ ...def, tileSize: 0 }), /tileSize/);
});
