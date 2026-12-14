import assert from 'node:assert/strict';
import test from 'node:test';
import { Batch, Frame, worldFrame } from '../../src/world/buildings/batch.js';
import { GROUND_H, SEAT_H } from '../../src/world/buildings/styles.js';

// A wall along +x on a street that falls 5% to the east, with its floor datum at the high (west) end.
const SLOPE = -0.05, GRADE = 3, KERB = 0.15;
const wall = () => new Frame(new Batch(new Map(), GRADE, x => GRADE + SLOPE * x), 0, 0, 1, 0, 0, 1, 40, KERB);
const pavement = u => SLOPE * u + KERB;

test('a wall on a slope puts its foot on the pavement and leaves the upper floors level', () => {
  const F = wall();
  for (const u of [0, 7, 40]) {
    assert.ok(Math.abs(F.my(u, KERB) - pavement(u)) < 1e-12);
    assert.ok(Math.abs(F.my(u, 0) - (pavement(u) - KERB)) < 1e-12);
    assert.equal(F.my(u, GROUND_H), GROUND_H);
    assert.equal(F.my(u, GROUND_H + 10), GROUND_H + 10);
    assert.ok(Math.abs(F.world(u, KERB, 0)[1] - (GRADE + pavement(u))) < 1e-12);
  }
});

test('a ground-floor unit stays level, seated at the pavement under its middle', () => {
  const F = wall(), U = F.unit(10, 20), seat = SLOPE * 15;
  for (const u of [10, 15, 20]) {
    for (const y of [1, 2.14, 3.3, SEAT_H]) assert.ok(Math.abs(U.my(u, y) - (y + seat)) < 1e-12);
    assert.ok(Math.abs(U.my(u, KERB) - pavement(u)) < 1e-12);
    assert.equal(U.my(u, GROUND_H), GROUND_H);
  }
  // On the uphill side the pavement climbs past the seat: nothing is pushed under it.
  const steep = new Frame(new Batch(new Map(), 0, x => -0.2 * x), 0, 0, 1, 0, 0, 1, 20, KERB), S = steep.unit(0, 20);
  assert.equal(S.my(0, 0.5), KERB);
  // Heights keep their order all the way up, so no face turns inside out.
  for (const X of [U, S, F]) for (const u of [0, 10, 20]) for (let y = 0, last = -Infinity; y <= GROUND_H + 1; y += 0.01) {
    const v = X.my(u, y); assert.ok(v >= last - 1e-12); last = v;
  }
});

test('flat levels, landmark batches and world frames are left alone', () => {
  const flat = new Frame(new Batch(), 0, 0, 1, 0, 0, 1, 40, KERB);
  assert.equal(flat.unit(0, 10).my(5, 1.2), 1.2);
  assert.equal(worldFrame(wall().B).my(30, 1.2), 1.2);
  assert.equal(wall().raw().my(30, 1.2), 1.2);
});
