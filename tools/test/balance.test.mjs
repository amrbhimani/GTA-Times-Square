// Exercise the decoded tracks on the real player skeleton, including foot planting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Group, Skeleton, Vector3 } from 'three';
import { makeRig, REST } from '../../src/characters/rig.js';
import { animate, makeAnimState, PUNCH_HIT } from '../../src/characters/anim.js';
import { CLIPS } from '../../src/characters/mocap/index.js';
import { PACE, steer, stopRemaining, GRAVITY, JUMP, jumpSpeed, jumpTakeoff, jumpTuck } from '../../src/game/locomotion.js';

function actor() {
  const rig = makeRig(), group = new Group();
  group.add(rig.root);
  return { group, bones: rig.bones, boneList: rig.list, anim: makeAnimState(0),
    spec: { lead: true, build: { height: 1 } }, state: 'normal', heading: 0, moveIntent: 0, scaleY: 1 };
}
const point = (ch, name, x = 0, y = 0, z = 0) => ch.bones[name].localToWorld(new Vector3(x, y, z));
const sole = (ch, side) => Math.min(point(ch, 'foot' + side, 0, -.085, -.07).y,
  point(ch, 'toe' + side, 0, -.03, 0).y, point(ch, 'toe' + side, 0, -.03, .075).y);

for (const fps of [30, 60, 120]) {
  test('idle keeps knees over boots and hands beside the thighs at ' + fps + ' fps', () => {
    const ch = actor();
    for (let i = 0; i <= CLIPS.idle.dur * fps; i++) {
      animate(ch, 1 / fps);
      for (const side of ['L', 'R']) {
        const hip = point(ch, 'thigh' + side), knee = point(ch, 'shin' + side), foot = point(ch, 'foot' + side);
        const shoulder = point(ch, 'upperarm' + side), elbow = point(ch, 'forearm' + side), wrist = point(ch, 'hand' + side);
        const line = hip.lerp(foot, .5);
        assert.ok(Math.abs(knee.x - line.x) < .016 && knee.z > line.z, 'knee tracks the hip and toe');
        assert.ok(foot.x * (side === 'L' ? 1 : -1) > .10 && Math.abs(sole(ch, side)) < .002);
        assert.ok(elbow.z < shoulder.z && wrist.z > elbow.z && wrist.z - shoulder.z < .08);
        assert.ok(wrist.y > .83 && wrist.y < .95);
      }
    }
  });
}

test('a jump in place loads, lifts both shoes with the arc and absorbs touchdown', () => {
  assert.equal(jumpSpeed('stand', 0), 0);
  assert.equal(jumpSpeed('stand', 1.5), 1.5);
  assert.equal(jumpSpeed('run', 6), 6);
  const ch = actor();
  animate(ch, 1 / 60);
  const rest = point(ch, 'hips').y;
  for (const phase of ['pre', 'air', 'land']) {
    const dur = JUMP.stand[phase === 'air' ? 'flight' : phase];
    let low = Infinity;
    for (let i = 0; i <= Math.round(dur * 60); i++) {
      const t = i / 60, u = t / dur;
      const h = phase === 'air' ? (jumpTakeoff('stand') - .5 * GRAVITY * t) * t : 0;
      ch.jump = { phase, kind: 'stand', t, u, dur, gy: -h };
      ch.group.position.y = h;
      animate(ch, 1 / 60);
      low = Math.min(low, point(ch, 'hips').y);
      const clear = Math.min(sole(ch, 'L'), sole(ch, 'R'));
      if (phase === 'air') assert.ok(Math.abs(clear - h - jumpTuck('stand', u)) < .005, 'collision follows the lower sole');
      else assert.ok(Math.abs(clear) < .005, 'contact with the floor');
    }
    if (phase !== 'air') assert.ok(low < rest - .10);
  }
  assert.ok(Math.abs(point(ch, 'hips').y - rest) < .005);
});

test('the running leap pushes off one foot and catches on the other, either way round', () => {
  for (const [clip, push, catchFoot] of [[CLIPS.jump_run, 1, 2], [CLIPS.jump_run_m, 2, 1]]) {
    assert.equal(clip.c[clip.take], push);
    assert.equal(clip.c[clip.land], catchFoot);
    assert.ok(clip.c.slice(clip.take + 1, clip.land).every(c => c === 0));
  }
});

for (const fps of [30, 60, 120]) {
  test('the chest stays over the pelvis when starting, accelerating and stopping at ' + fps + ' fps', () => {
    const ch = actor(), dt = 1 / fps;
    const p = { speed: 0, moveHeading: 0 };
    for (const pace of [0, PACE.walk, PACE.jog, PACE.sprint, 0]) {
      for (let i = 0; i < 2 * fps; i++) {
        ch.moveIntent = steer(p, pace ? 0 : null, pace, false, dt);
        ch.anim.speed = p.speed;
        ch.stopRemain = stopRemaining(p);
        ch.group.position.z += dt * p.speed;
        animate(ch, dt);
        const hips = point(ch, 'hips'), chest = point(ch, 'spine3'), neck = point(ch, 'neck');
        const offset = chest.z - hips.z;
        assert.ok(offset > -.045 && offset < .11, 'excess torso pitch at ' + p.speed + ' m/s');
        if (pace === PACE.walk) assert.ok(offset < .035, 'chest pushed out at walking speed');
        if (pace === PACE.sprint && i > fps) assert.ok(offset > .05, 'retain the forward lean of the sprint');
        assert.ok(neck.y - hips.y > .48, 'spine folded forward');
      }
    }
  });
}

test('the gait swings opposite limbs and raises the wrists from walk to run', () => {
  for (const pace of [PACE.walk, PACE.jog, PACE.sprint]) {
    const ch = actor();
    ch.anim.speed = ch.moveIntent = pace;
    let opposed = 0, samples = 0, peak = 0;
    for (let i = 0; i < 240; i++) {
      ch.group.position.z += pace / 60;
      animate(ch, 1 / 60);
      if (i < 120) continue;
      const legs = point(ch, 'shinL').z - point(ch, 'shinR').z;
      const arms = point(ch, 'forearmL').z - point(ch, 'forearmR').z;
      if (Math.abs(legs) > .17) {
        samples++;
        if (legs * arms < 0) opposed++;
      }
      peak = Math.max(peak, point(ch, 'handL').y, point(ch, 'handR').y);
    }
    assert.ok(samples > 45 && opposed / samples > .82);
    assert.ok(pace === PACE.walk ? peak < 1 : peak > 1.08);
  }
});

for (const fps of [30, 60, 120]) {
  test('free punches step, sweep across and return to rest at ' + fps + ' fps', () => {
    for (const side of ['L', 'R']) {
      const ch = actor(), sign = side === 'L' ? 1 : -1;
      for (let i = 0; i < fps; i++) animate(ch, 1 / fps);
      ch.anim.punchSide = side === 'L' ? 1 : 0;
      ch.anim.guardHold = .56;
      ch.anim.punchT = 0;
      let width = 0;
      for (let i = 1; i <= 1.3 * fps; i++) {
        animate(ch, 1 / fps);
        const hand = point(ch, 'hand' + side);
        width = Math.max(width, point(ch, 'footL').x - point(ch, 'footR').x);
        assert.ok(Math.abs(Math.min(sole(ch, 'L'), sole(ch, 'R'))) < .003, 'keep a supporting foot');
        assert.ok(point(ch, 'neck').y - point(ch, 'hips').y > .48);
        if (i === Math.round(.15 * fps)) assert.ok(hand.x * sign > .52);
        if (i === Math.round(PUNCH_HIT * fps)) assert.ok(hand.z > .68 && Math.abs(hand.x) < .11);
        if (i === Math.round(.41 * fps)) assert.ok(hand.x * sign < -.2);
        if (i === fps) assert.ok(hand.y < .97 && Math.abs(hand.z) < .1);
      }
      assert.ok(width > .34 && width < .43);
    }
  });
}

test('the shirt back follows the ribs through guard and both punches at every detail level', async () => {
  const data = await readFile(new URL('../../public/assets/characters/hero/kofi.glb', import.meta.url));
  const { scene } = await new GLTFLoader().parseAsync(data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength), '');
  const ch = actor(), panels = [];
  scene.traverse(mesh => {
    if (!mesh.isSkinnedMesh || !mesh.name.startsWith('kofi_cloth')) return;
    const { position } = mesh.geometry.attributes, samples = [];
    // Use the same bind pose as the game. Sample the panels behind both arms.
    mesh.skeleton = new Skeleton(mesh.skeleton.bones.map(b => ch.bones[b.name]));
    for (let i = 0; i < position.count; i++) {
      const v = new Vector3().fromBufferAttribute(position, i);
      if (v.y > 1.17 && v.y < 1.35 && v.z < -.085 && Math.abs(v.x) > .09 && Math.abs(v.x) < .132) samples.push(i);
    }
    assert.ok(samples.length > 5);
    panels.push({ mesh, samples });
  });
  assert.equal(panels.length, 3);
  ch.anim.aiming = true;
  for (let frame = 0; frame < 155; frame++) {
    if (frame === 54 || frame === 99) {
      ch.anim.punchT = 0;
      ch.anim.punchSide = frame === 54 ? 1 : 0;
    }
    animate(ch, 1 / 60);
    ch.group.updateMatrixWorld(true);
    const ribs = ch.bones.spine2.matrixWorld.clone().invert();
    for (const { mesh, samples } of panels) {
      let total = 0;
      for (const i of samples) {
        const v = new Vector3().fromBufferAttribute(mesh.geometry.attributes.position, i);
        const restZ = v.z - REST.spine2.z;
        mesh.applyBoneTransform(i, v).applyMatrix4(ribs);
        total += Math.abs(v.z - restZ);
      }
      assert.ok(total / samples.length < .018, mesh.name + ' back pulled forward at frame ' + frame);
    }
  }
});
