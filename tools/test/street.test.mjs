import assert from 'node:assert/strict';
import test from 'node:test';
import {level} from '../../src/data/city.js';
import {makeRng, angleDelta} from '../../src/core/util.js';
import {buildCity} from '../../src/world/backdrop/city.js';
import {steer, groundMotion, stopRemaining, check, PACE, GRAVITY, JUMP, jumpKind, jumpTakeoff, jumpProgress, jumpTuck} from '../../src/game/locomotion.js';

test('background footprints stay out of modeled lots, including partial perimeter blocks', () => {
  const {boxes} = buildCity({level, rng: makeRng(level.seed)});
  const bases = boxes.filter(b => b.y === 0 && !b.yaw);
  assert.ok(bases.length);
  for (const b of bases) {
    const lot = level.lots.find(l =>
      Math.min(l.maxX, b.x + b.sx/2) - Math.max(l.minX, b.x - b.sx/2) > 0.01 &&
      Math.min(l.maxZ, b.z + b.sz/2) - Math.max(l.minZ, b.z - b.sz/2) > 0.01);
    assert.ok(!lot, `background at ${b.x}, ${b.z} overlaps ${lot?.id}`);
  }
});

test('the jump and start/stop constants match the baked clips', () => {
  assert.deepEqual(check(), []);
});
for (const fps of [30, 60, 120]) {
  const dt = 1/fps;
  // letting go at a sprint: he covers the ground the stop clip is played by, and takes about as long at any frame rate
  test(`a sprint stop covers the stop clip's ground at ${fps} fps`, () => {
    const p = {moveHeading: 0, speed: PACE.sprint};
    let distance = 0, expected = null, time = 0;
    while (p.speed > 0 && time < 4) {
      const before = p.speed;
      steer(p, null, 0, false, dt);
      expected ??= stopRemaining(p) + p.speed * dt;
      assert.ok(p.speed <= before, 'never speeds up while stopping');
      distance += p.speed * dt; time += dt;
    }
    assert.equal(p.speed, 0);
    steer(p, null, 0, false, dt);
    assert.equal(stopRemaining(p), null);   // (stood: no stop left to play)
    assert.ok(Math.abs(distance - expected) < PACE.sprint * dt, `${distance} m against ${expected}`);
    assert.ok(distance > 2.5 && distance < 5, `${distance} m`);   // (the captured stop from 4.7 m/s is 4.4 m; played 1.5 x faster, from 6 m/s)
    assert.ok(time > 0.8 && time < 1.6, `${time} s`);
  });
  // from a stand: along the start clip, reaching the pace in a human time (the captured run start is 0 to 4.7 m/s in 2.3 s)
  test(`a start reaches a jog in a human time at ${fps} fps`, () => {
    const p = {moveHeading: 0, speed: 0};
    let time = 0, hardest = 0;
    while (p.speed < PACE.jog * 0.98 && time < 4) {
      const before = p.speed;
      steer(p, 0, PACE.jog, false, dt);
      if (time > 0) hardest = Math.max(hardest, (p.speed - before) / dt);
      time += dt;
    }
    assert.ok(time > 0.6 && time < 1.6, `${time} s`);
    assert.ok(hardest < 10, `${hardest} m/s2`);
  });
  test(`reversal plants before pivot at ${fps} fps`, () => {
    const p = {moveHeading: 0, speed: PACE.sprint};
    let sideTravel = 0;
    for (let i = 0; i < fps*4; i++) {
      steer(p, Math.PI, PACE.sprint, false, dt);
      sideTravel += Math.abs(Math.sin(p.moveHeading) * p.speed * dt);
    }
    assert.ok(sideTravel < .55, String(sideTravel));
    assert.ok(Math.abs(angleDelta(p.moveHeading, Math.PI)) < .01);
    assert.ok(p.speed > PACE.sprint * 0.97, String(p.speed));
  });
  // a turn while running: sideways acceleration stays what shoes hold (0.8 g)
  test(`a running turn is limited by grip at ${fps} fps`, () => {
    const p = {moveHeading: 0, speed: PACE.sprint};
    steer(p, 1.2, PACE.sprint, false, dt);
    assert.ok(p.moveHeading / dt * PACE.sprint <= 8.0 + 1e-6);
  });
}
test('jump heights and foot clearance match the authored flights under real gravity', () => {
  assert.equal(GRAVITY, 9.81);
  for (const kind of ['stand', 'run']) {
    const vy = jumpTakeoff(kind), rise = vy * vy / (2 * GRAVITY);
    assert.ok(rise > 0.25 && rise < 0.45, `${kind}: the hips rise ${rise} m`);
    assert.ok(Math.abs(jumpProgress(JUMP[kind].flight / 2, 0, rise, false) - 0.5) < 0.01);
    assert.ok(jumpTuck(kind, 0.5) >= 0, `${kind}: the soles are never below the root`);
  }
  assert.ok(jumpTuck('run', 0.5) > 0.2, 'the leap draws the feet up');
  assert.equal(jumpKind(0.5), 'stand');
  assert.equal(jumpKind(PACE.walk), 'run', 'walking, he goes off one foot and keeps his way');
  assert.equal(jumpKind(PACE.jog), 'run');
});
test('a wall stops the gait, a slide follows the tangent and a push cannot boost pace', () => {
  const p = {speed: PACE.sprint, moveHeading: 0};
  assert.equal(groundMotion(p, .025, 0, .025), Math.PI / 2);
  assert.equal(p.speed, 1);
  groundMotion(p, 2, 0, .025);
  assert.equal(p.speed, 1);
  groundMotion(p, 0, 0, .025);
  assert.equal(p.speed, 0);
});
