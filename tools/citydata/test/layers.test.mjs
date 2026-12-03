import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeBuilding, normalizeStreet, normalizeTree, normalizeLot, LAYERS, SchemaDriftError, FT_TO_M } from '../lib/layers.mjs';
import { Issues } from '../lib/build.mjs';
import { parseBbl } from '../lib/fetch.mjs';

const frame = { toGame: (lon, lat) => [lon, lat], elevationToY: (m) => m - 15 };
const sq = { type: 'MultiPolygon', coordinates: [[[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]]]] };
function ctxWith(lots = {}) {
  const issues = new Issues();
  return { issues, ctx: { issue: (c, id) => issues.add(c, id), lot: (bbl) => lots[bbl] ?? null } };
}
const building = (props) => ({ type: 'Feature', geometry: sq, properties: { doitt_id: '42', bin: '1000001', feature_code: '2100', last_status_type: 'Constructed', height_roof: '100', ground_elevation: '50', mappluto_bbl: '1009970010', ...props } });

test('buildings: units, kind, lot join and vertical datum', () => {
  const lot = normalizeLot({ bbl: '1009970010.00000000', numfloors: '48.0000000', bldgclass: 'H1', landuse: '5', yearbuilt: '1988', version: '26v3' });
  const { ctx, issues } = ctxWith({ 1009970010: lot });
  const { feature: b } = normalizeBuilding(building({}), frame, ctx);
  assert.equal(b.id, 42);
  assert.equal(b.kind, 'building');
  assert.equal(b.heightM, Math.round(100 * FT_TO_M * 100) / 100);
  assert.equal(b.groundNavd88M, 15.24);
  assert.equal(b.groundY, 0.24);
  assert.equal(b.lot.lotFloors, 48);
  assert.equal(b.footprint[0].outer.length, 4);
  assert.equal(issues.byCode.size, 0);
});

test('buildings: placeholders and demolitions are rejected, missing data is reported', () => {
  const { ctx, issues } = ctxWith();
  assert.equal(normalizeBuilding(building({ feature_code: '1003' }), frame, ctx), null);
  assert.equal(normalizeBuilding(building({ last_status_type: 'Demolition' }), frame, ctx), null);
  const { feature } = normalizeBuilding(building({ height_roof: '0' }), frame, ctx);
  assert.equal(feature.heightM, null);
  assert.deepEqual([...issues.byCode.keys()].sort(), ['building.demolished', 'building.no_height', 'building.no_pluto_lot', 'building.placeholder']);
});

test('buildings: a code outside the data dictionary stops the build', () => {
  const { ctx } = ctxWith();
  assert.throws(() => normalizeBuilding(building({ feature_code: '9999' }), frame, ctx), SchemaDriftError);
  assert.throws(() => normalizeBuilding(building({ height_roof: '-3' }), frame, ctx), SchemaDriftError);
});

const street = (props) => ({ type: 'Feature', geometry: { type: 'MultiLineString', coordinates: [[[0, 0], [0, 100]]] }, properties: { physicalid: '7', full_street_name: 'W  42 ST', status: '2', rw_type: '1', trafdir: 'FT', streetwidth: '60', number_travel_lanes: '4', from_level_code: '13', to_level_code: '14', ...props } });

test('streets: names, flow, width and levels', () => {
  const { ctx } = ctxWith();
  const { feature: s } = normalizeStreet(street({}), frame, ctx);
  assert.equal(s.name, 'W 42 ST');
  assert.equal(s.flow, 'forward');
  assert.equal(s.widthM, 18.29);
  assert.deepEqual(s.level, { from: 0, to: 1 });
  assert.equal(normalizeStreet(street({ trafdir: 'TF' }), frame, ctx).feature.flow, 'backward');
  assert.equal(normalizeStreet(street({ status: '3' }), frame, ctx), null);              // paper street
  assert.equal(normalizeStreet(street({ rw_type: '14' }), frame, ctx), null);            // ferry route
  assert.throws(() => normalizeStreet(street({ trafdir: 'XX' }), frame, ctx), SchemaDriftError);
});

test('planimetric ids are derived from geometry: stable and shared by every tile', () => {
  const { ctx } = ctxWith();
  const rec = { type: 'Feature', geometry: sq, properties: { source_id: '0.0', feat_code: '2200' } };
  const a = LAYERS.sidewalks.normalize(rec, frame, ctx), b = LAYERS.sidewalks.normalize(structuredClone(rec), frame, ctx);
  assert.equal(a.feature.id, b.feature.id);
  assert.equal(a.feature.sourceId, null);
  const moved = { ...rec, geometry: { ...sq, coordinates: [[[[0, 0], [11, 0], [11, 10], [0, 10], [0, 0]]]] } };
  assert.notEqual(LAYERS.sidewalks.normalize(moved, frame, ctx).feature.id, a.feature.id);
});

test('trees: inches to centimetres', () => {
  const { ctx } = ctxWith();
  const { feature } = normalizeTree({ tree_id: '5', latitude: '3', longitude: '4', tree_dbh: '10', status: 'Alive' }, frame, ctx);
  assert.deepEqual(feature.position, [4, 3]);
  assert.equal(feature.trunkDiameterCm, 25.4);
});

test('BBL parsing', () => {
  assert.equal(parseBbl('1009970010.00000000'), '1009970010');
  assert.equal(parseBbl(1009970010), '1009970010');
  assert.equal(parseBbl('0'), null);
  assert.equal(parseBbl(null), null);
});
