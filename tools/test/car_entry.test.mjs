import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeRig } from '../../src/characters/rig.js';
import { animate, makeAnimState } from '../../src/characters/anim.js';
import { CAR_CLIPS, makeCarPose, sampleCarClip } from '../../src/characters/mocap/car.js';
import { makeDoors } from '../../src/game/doors.js';

function makeActor() {
  const rig = makeRig(), group = new THREE.Group();
  group.add(rig.root);
  return {
    group,
    bones: rig.bones,
    boneList: rig.list,
    anim: makeAnimState(0),
    spec: { lead: true, build: { height: 1 } },
    state: 'normal',
    heading: 0,
    moveIntent: 0,
    scaleY: 1,
    setMotion(m) { Object.assign(this.anim, m); },
    setState(st) { this.state = st; },
  };
}

function makeMockVehicle() {
  const doorInfo = {
    zRear: -0.03, zHinge: 1.04, xHinge: 0.92, len: 1.07,
    handle: [0.96, 0.82, 0.13], pull: [0.85, 0.72, 0.35],
  };
  const angles = { L: 0, R: 0 };
  const jolts = [];
  return {
    type: 'sedan',
    pos: new THREE.Vector3(0, 0, 0),
    heading: 0,
    speed: 0,
    dims: { width: 1.9, length: 4.8 },
    doorInfo,
    controls: {},
    jolts,
    sys: { model: () => ({ anchors: { W2: 0.95, door: doorInfo, seat: [0.38, 1.17, -0.08] } }) },
    toWorld(x, y, z, out = new THREE.Vector3()) { return out.set(x, y, z); },
    doorAngle(side) { return angles[side]; },
    setDoor(side, a) { angles[side] = a; },
    doorPoint(side, which, out = new THREE.Vector3()) {
      const sg = side === 'L' ? 1 : -1;
      const p = which === 'edge' ? [doorInfo.xHinge + 0.03, doorInfo.handle[1], doorInfo.zRear] : doorInfo[which];
      return out.set(sg * p[0], p[1], p[2]);
    },
    jolt(r, b) { jolts.push([r, b]); },
  };
}

test('Blender-authored car clips decode cleanly and satisfy duck, sill, and seated wheel poses', () => {
  for (const name of ['car_enter_L', 'car_enter_R', 'car_shift_R_to_L', 'car_exit_L', 'car_exit_R']) {
    const clip = CAR_CLIPS[name];
    assert.ok(clip, `missing ${name}`);
    assert.ok(clip.n >= 30 && clip.dur > 0.5);
  }
  const char = makeActor();
  const pose = makeCarPose();
  sampleCarClip(CAR_CLIPS.car_enter_L, 1.24, pose);
  char.carAnim = { clip: 'car_enter_L', t: 1.24, w: 1 };
  animate(char, 1 / 60);
  char.group.updateMatrixWorld(true);
  const headY = char.bones.head.getWorldPosition(new THREE.Vector3()).y;
  const footRY = char.bones.footR.getWorldPosition(new THREE.Vector3()).y;
  assert.ok(headY < 1.38, `head should duck under roofline (got ${headY.toFixed(3)})`);
  assert.ok(footRY > 0.44, `near foot should clear sill (got ${footRY.toFixed(3)})`);

  // End of entry reaches seated pose with hands ahead near steering wheel
  char.carAnim = { clip: 'car_enter_L', t: CAR_CLIPS.car_enter_L.dur, w: 1 };
  animate(char, 1 / 60);
  char.group.updateMatrixWorld(true);
  assert.ok(Math.abs(char.bones.hips.position.y - 0.5) < 0.02);
  assert.ok(char.bones.handL.getWorldPosition(new THREE.Vector3()).z > 0.3);
});

test('entering from passenger side enters R door, shuts it, and shifts across console to driver seat', () => {
  const char = makeActor();
  const v = makeMockVehicle();
  const G = {
    groundY: () => 0,
    level: { playable: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 } },
    collision: { boxes: [], circles: [], resolveCircle() {} },
    vehicles: { list: [v] },
    input: { pressed: () => false },
    time: { t: 0 },
    events: { emit() {} },
  };
  const p = {
    pos: new THREE.Vector3(-1.5, 0, 0),   // standing on the right/passenger side
    mode: 'foot', alive: true, enabled: true, fp: false, speed: 0, moveHeading: 0, stepAcc: 0,
    aiming: false, weapons: { scoped: false },
    setFirstPerson() {},
  };
  let seatedVehicle = null;
  const doors = makeDoors(G, { hud: { toast() {}, prompt() {} } }, p, char, {
    seat(veh) { seatedVehicle = veh; p.mode = 'car'; p.vehicle = veh; },
    unseat() { p.mode = 'foot'; p.vehicle = null; },
    jacked() {},
  });

  assert.equal(doors.enter(v), true);
  assert.equal(p.xfer.side, 'R', 'approaching from passenger side should pick R door');

  let sawOpenR = false, sawShift = false;
  for (let i = 0; i < 300 && p.xfer; i++) {
    G.time.t += 1 / 60;
    doors.update(1 / 60);
    animate(char, 1 / 60);
    if (v.doorAngle('R') > 0.8) sawOpenR = true;
    if (p.xfer?.phase === 'shift') sawShift = true;
  }

  assert.equal(sawOpenR, true, 'passenger door should swing open');
  assert.equal(sawShift, true, 'character should enter shift phase across console');
  assert.equal(seatedVehicle, v, 'character should finish seated as driver');
  assert.equal(v.doorAngle('R'), 0, 'passenger door should shut cleanly');
  assert.ok(p.pos.x > 0.3, `driver should end on driver +X side (got x=${p.pos.x.toFixed(3)})`);
  assert.ok(v.jolts.length >= 2, 'vehicle suspension should react to seat drop and door close');
});

test('entering from driver side enters L door directly without shifting across', () => {
  const char = makeActor();
  const v = makeMockVehicle();
  const G = {
    groundY: () => 0,
    level: { playable: { minX: -100, maxX: 100, minZ: -100, maxZ: 100 } },
    collision: { boxes: [], circles: [], resolveCircle() {} },
    vehicles: { list: [v] },
    input: { pressed: () => false },
    time: { t: 0 },
    events: { emit() {} },
  };
  const p = {
    pos: new THREE.Vector3(1.5, 0, 0),
    mode: 'foot', alive: true, enabled: true, fp: false, speed: 0, moveHeading: 0, stepAcc: 0,
    aiming: false, weapons: { scoped: false },
    setFirstPerson() {},
  };
  let seatedVehicle = null;
  const doors = makeDoors(G, { hud: { toast() {}, prompt() {} } }, p, char, {
    seat(veh) { seatedVehicle = veh; p.mode = 'car'; p.vehicle = veh; },
    unseat() { p.mode = 'foot'; p.vehicle = null; },
    jacked() {},
  });

  assert.equal(doors.enter(v), true);
  assert.equal(p.xfer.side, 'L');
  let sawShift = false;
  for (let i = 0; i < 250 && p.xfer; i++) {
    doors.update(1 / 60);
    animate(char, 1 / 60);
    if (p.xfer?.phase === 'shift') sawShift = true;
  }
  assert.equal(sawShift, false);
  assert.equal(seatedVehicle, v);
  assert.ok(p.pos.x > 0.3);
});
