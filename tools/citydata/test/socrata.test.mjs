import { test } from 'node:test';
import assert from 'node:assert/strict';
import { wktPolygon, whereFor, pageRequest, fetchAll } from '../lib/socrata.mjs';

const geo = { domain: 'data.example', dataset: 'abcd-1234', format: 'geojson', spatial: { type: 'geometry', column: 'the_geom' }, id: 'oid', select: ['the_geom', 'oid'] };
const ring = [[-74, 40], [-73.9, 40], [-73.9, 40.1], [-74, 40]];

test('WKT polygons use lon lat order with 7 decimals', () => {
  assert.equal(wktPolygon(ring), 'POLYGON((-74.0000000 40.0000000, -73.9000000 40.0000000, -73.9000000 40.1000000, -74.0000000 40.0000000))');
});

test('where clauses for each spatial type', () => {
  assert.match(whereFor(geo, { ring }), /^intersects\(the_geom, 'POLYGON\(\(/);
  const ll = { ...geo, spatial: { type: 'latlon', lat: 'latitude', lon: 'longitude' } };
  assert.equal(whereFor(ll, { ring }), 'latitude between 40.0000000 and 40.1000000 and longitude between -74.0000000 and -73.9000000');
  const join = { ...geo, spatial: { type: 'join', on: 'bbl' } };
  assert.equal(whereFor(join, { keys: ['1', "o'k"] }), "bbl in ('1', 'o''k')");
  assert.throws(() => whereFor(join, { keys: [] }));
  assert.equal(whereFor({ ...geo, where: "x = 'y'" }, { ring }).endsWith(" and (x = 'y')"), true);
});

test('pages are totally ordered', () => {
  const { params } = pageRequest(geo, 'true', 5000);
  assert.equal(params.$order, 'oid, :id');
  assert.equal(params.$offset, '5000');
});

const json = (body, status = 200) => ({ ok: status < 400, status, json: async () => body, text: async () => JSON.stringify(body) });

test('fetchAll follows pages until a short one', async () => {
  const urls = [];
  const fetchImpl = async (url) => {
    urls.push(url);
    const offset = Number(new URL(url).searchParams.get('$offset'));
    const n = offset === 0 ? 5000 : 3;
    return json({ type: 'FeatureCollection', features: Array.from({ length: n }, (_, k) => ({ id: offset + k })) });
  };
  const { records, requests } = await fetchAll(geo, 'true', { fetchImpl });
  assert.equal(records.length, 5003);
  assert.equal(requests.length, 2);
});

test('transient errors are retried, bad requests are not', async () => {
  let calls = 0;
  const flaky = async () => (++calls < 3 ? json({ error: 'busy' }, 503) : json({ features: [] }));
  await fetchAll(geo, 'true', { fetchImpl: flaky, sleep: async () => {} });
  assert.equal(calls, 3);
  calls = 0;
  const bad = async () => { calls++; return json({ message: 'no such column' }, 400); };
  await assert.rejects(fetchAll(geo, 'true', { fetchImpl: bad, sleep: async () => {} }), /HTTP 400[\s\S]*no such column/);
  assert.equal(calls, 1);
});
