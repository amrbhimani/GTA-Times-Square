// The bake's upper-body treatments (tools/mocap/lib/upper.mjs) and the punch's timing against the weapon's.
import assert from 'node:assert/strict';
import test from 'node:test';
import * as THREE from 'three';
import { softCap, jumpCeiling, capArm, capForearm, JUMP_FORE_SIDE, carriage, armCarriage, jumpBank, ARM_CARRIAGE, JUMP_FWD, JUMP_BACK, JUMP_OUT, JUMP_BANK_KEEP } from '../mocap/lib/upper.mjs';
import { NB, IDX, poseFK } from '../mocap/lib/rig.mjs';
import { PUNCH_HIT } from '../../src/characters/anim.js';
import { WEAPONS } from '../../src/game/weapons.js';

const DEG = Math.PI / 180;

test('softCap keeps values below the knee, eases above it towards the ceiling, and is smooth and increasing', () => {
  assert.equal(softCap(30, 45, 60), 30);
  assert.equal(softCap(45, 45, 60), 45);
  let prev = -Infinity;
  for (let x = 0; x <= 180; x += 0.5) {
    const y = softCap(x, 45, 60);
    assert.ok(y < 60 && y >= prev, `softCap(${x}) = ${y}`);
    prev = y;
  }
  const slope = (x) => (softCap(x + 1e-4, 45, 60) - softCap(x - 1e-4, 45, 60)) / 2e-4;
  assert.ok(Math.abs(slope(45) - 1) < 1e-3, 'slope 1 at the knee');
  assert.throws(() => softCap(10, 20, 20));
});

test('the jump ceiling is JUMP_FWD ahead, JUMP_BACK behind and JUMP_OUT to the side', () => {
  assert.deepEqual(jumpCeiling(0), JUMP_FWD);
  assert.deepEqual(jumpCeiling(Math.PI).map((x) => Math.round(x * 1e9) / 1e9), JUMP_BACK);
  assert.deepEqual(jumpCeiling(Math.PI / 2).map((x) => Math.round(x * 1e9) / 1e9), JUMP_OUT);
});

test('capArm leaves a hanging arm alone and brings a raised one down without changing its heading', () => {
  const hang = new THREE.Vector3(0.05, -1, 0.1).normalize();
  assert.ok(capArm(hang, 1).distanceTo(hang) < 1e-12);
  for (const [sg, v] of [[1, new THREE.Vector3(0, 1, 0.2)], [-1, new THREE.Vector3(-1, 0.2, 0)], [1, new THREE.Vector3(0.3, 0.6, -0.8)]]) {
    const u = v.clone().normalize(), c = capArm(u, sg);
    const raise = Math.acos(-c.y) / DEG, h = Math.atan2(sg * u.x, u.z), [, max] = jumpCeiling(h);
    assert.ok(raise < max, `raised ${raise.toFixed(1)} against a ceiling of ${max.toFixed(1)}`);
    assert.ok(Math.abs(Math.atan2(sg * c.x, c.z) - h) < 1e-9, 'heading kept');
    assert.ok(Math.abs(c.length() - 1) < 1e-12);
  }
});

test('capForearm leaves a runner\'s forearm (ahead and up) alone and brings one held level out to the side down', () => {
  const ahead = new THREE.Vector3(0.05, 0.6, 0.8).normalize();
  assert.ok(capForearm(ahead, 1).distanceTo(ahead) < 1e-12);
  const side = new THREE.Vector3(-1, 0.05, 0.1).normalize(), c = capForearm(side, -1);
  assert.ok(Math.acos(-c.y) / DEG < JUMP_FORE_SIDE[1], `raised ${(Math.acos(-c.y) / DEG).toFixed(1)}`);
  assert.ok(Math.abs(Math.atan2(-c.x, c.z) - Math.atan2(-side.x, side.z)) < 1e-9, 'heading kept');
});

// frames of the rig's rest pose with the upper arms held out by the given angles (radians, + out from the body)
function armsOut(list) {
  return list.map(([l, r]) => {
    const q = Array.from({ length: NB }, () => new THREE.Quaternion());
    q[IDX.upperarmL] = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), l);
    q[IDX.upperarmR] = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -r);
    q[IDX.upperarmL].multiply(new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), 0.4));   // (a swing forward too)
    return { q, hips: new THREE.Vector3(0, 0.98, 0) };
  });
}

test('the carriage treatment sets both arms to ARM_CARRIAGE, keeps the swing about it and leaves the forearms alone', () => {
  const frames = armsOut([[0.05, 0.3], [0.15, 0.4], [0.1, 0.2]]);
  frames.forEach((f) => { f.q[IDX.forearmL] = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -1.2); });
  const fore = frames.map((f) => f.q[IDX.forearmL].clone());
  const { before, after } = armCarriage(frames, true, 60);
  assert.ok(before[1] > before[0] + 5, 'the right arm starts wider');
  for (const a of after) assert.ok(Math.abs(a - ARM_CARRIAGE / DEG) < 1e-6, `carriage after ${a}`);
  frames.forEach((f, k) => assert.ok(f.q[IDX.forearmL].angleTo(fore[k]) < 1e-9));
  // the swing about the carriage: the frontal angle's spread is kept (here the arm only turns about the forward axis)
  const right = frames.map((f) => { const { Pos } = poseFK(f.q, f.hips), u = Pos[IDX.forearmR].clone().sub(Pos[IDX.upperarmR]); return Math.atan2(-u.x, -u.y); });
  assert.ok(Math.abs((right[1] - right[2]) - 0.2) < 1e-6);
});

test('carriage() sums projections, so an arm pointing straight back hardly counts', () => {
  const dirs = [[{ u: new THREE.Vector3(0.1, -1, 0).normalize() }, { u: new THREE.Vector3(-0.1, -1, 0).normalize() }],
    [{ u: new THREE.Vector3(-0.02, -0.01, -1).normalize() }, { u: new THREE.Vector3(0.02, -0.01, -1).normalize() }]];
  // (a mean of the two frames' angles would be (5.7 - 63) / 2 = -29 degrees)
  for (const side of [0, 1]) { const c = carriage(dirs, side) / DEG; assert.ok(c > 4 && c < 5.7, `carriage ${c}`); }
});

test('the jump bank treatment keeps JUMP_BANK_KEEP of the chest\'s lean and the hips as they were', () => {
  const q = Array.from({ length: NB }, () => new THREE.Quaternion());
  q[IDX.hips] = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -0.1);
  q[IDX.spine2] = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), -0.3);
  const f = { q, hips: new THREE.Vector3(0, 0.98, 0) }, hips = q[IDX.hips].clone();
  const { before, after } = jumpBank([f]);
  assert.ok(Math.abs(after - JUMP_BANK_KEEP * before) < 0.05, `${before} -> ${after}`);
  assert.ok(f.q[IDX.hips].angleTo(hips) < 1e-12);
});

test('the punch\'s fist arrives when the fists\' blow lands', () => {
  assert.equal(PUNCH_HIT, WEAPONS.find((w) => w.id === 'fists').hitAt);
});
