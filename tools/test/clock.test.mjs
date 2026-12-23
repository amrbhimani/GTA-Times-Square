import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { PLACE, PARTS, sunAt, lookAt, lightDir, partAt, stepPart, clockText, wrapHour, mixPresets } from '../../src/core/clock.js';
import { todFor } from '../../src/data/tod.js';

const DEG = 180 / Math.PI;
const crossing = (from, to, height) => { for (let h = from; h < to; h += 1 / 600) if ((sunAt(h).elevation * DEG - height) * (sunAt(h + 1 / 600).elevation * DEG - height) <= 0) return h; };

test('the clock uses the city frame', () => {
  const f = JSON.parse(fs.readFileSync(new URL('../citydata/frame.json', import.meta.url)));
  assert.deepEqual(PLACE, { ...f.origin, gridBearingDeg: f.gridBearingDeg });
});

test('the sun rises and sets when it does in New York on 1 October', () => {
  // the almanac's sunrise and sunset are the centre of the sun 0.833 degrees below the horizon
  assert.ok(Math.abs(crossing(5, 9, -0.833) - (6 + 53 / 60)) < 3 / 60);
  assert.ok(Math.abs(crossing(17, 20, -0.833) - (18 + 38 / 60)) < 3 / 60);
});

test('the sun stands south at solar noon, turned by the street grid', () => {
  let best = 0; for (let h = 10; h < 15; h += 1 / 60) if (sunAt(h).elevation > sunAt(best).elevation) best = h;
  const s = sunAt(best), b = PLACE.gridBearingDeg / DEG;
  assert.ok(Math.abs(s.elevation * DEG - (90 - PLACE.lat - 3.3)) < 0.5);
  // true south in the game's axes (tools/citydata/lib/frame.mjs with E = 0, N = -1)
  assert.ok(Math.abs(s.azimuth - Math.atan2(Math.cos(b), Math.sin(b))) < 0.02);
  assert.ok(Math.cos(sunAt(8).azimuth) > 0 && Math.cos(sunAt(17.5).azimuth) < 0, 'morning light from the East River side, evening from the Hudson');
});

test('looks always add up, and change without a step', () => {
  const P = todFor('times_square'), flat = (o, out = []) => { for (const v of Object.values(o)) if (typeof v === 'number') out.push(v); else if (v && typeof v === 'object') flat(v, out); return out; };
  let last = null, lastSun = null;
  for (let m = 0; m <= 1440; m++) {
    const h = wrapHour(m / 60), look = lookAt(sunAt(h).elevation), w = look.weights;
    assert.ok(Math.abs(w.night + w.sunset + w.midday - 1) < 1e-9 && w.sunset > -1e-9);
    const p = mixPresets(P, look);
    assert.ok(flat(p).every(Number.isFinite));
    if (last) {
      assert.ok(Math.abs(p.sky.gain - last.sky.gain) < 0.04, 'sky at ' + clockText(h));
      assert.ok(Math.abs(p.post.exposure - last.post.exposure) < 0.01);
      assert.ok(Math.abs(p.sun.intensity - last.sun.intensity) < 1.5, 'sun at ' + clockText(h));
      if (look.up !== lastSun) assert.ok(p.sun.intensity < 1e-9 && last.sun.intensity < 0.05, 'the light is dark when it changes direction');
    }
    last = p; lastSun = look.up;
  }
});

test('the middle of night and day are the presets themselves', () => {
  const P = todFor('times_square');
  for (const [hour, name] of [[1, 'night'], [12, 'midday']]) {
    const p = mixPresets(P, lookAt(sunAt(hour).elevation)), q = P[name];
    for (const k of ['post', 'lights', 'glow', 'fog']) for (const id in q[k]) assert.deepEqual(p[k][id], q[k][id], name + ' ' + k + '.' + id);
    assert.equal(p.sun.color, q.sun.color); assert.equal(p.sun.intensity, q.sun.intensity);
    assert.equal(p.headlights, q.headlights); assert.equal(p.wetness, q.wetness);
  }
});

test('named hours, skipping and the clock face', () => {
  for (const p of PARTS) assert.equal(partAt(p.hour).id, p.id);
  assert.equal(stepPart(12, 1).id, 'sunset'); assert.equal(stepPart(23, 1).id, 'sunrise');
  assert.equal(stepPart(12, -1).id, 'sunrise'); assert.equal(stepPart(3, -1).id, 'night');
  assert.equal(clockText(18.5), '18:30'); assert.equal(clockText(24), '00:00'); assert.equal(clockText(-0.5), '23:30');
  assert.ok(lightDir({ elevation: -0.1, azimuth: 1 })[1] > 0.06);
});
