// Exercise the decoded tracks on the real player skeleton, including foot planting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Group, Vector3 } from 'three';
import { makeRig } from '../../src/characters/rig.js';
import { animate, makeAnimState } from '../../src/characters/anim.js';
import { CLIPS } from '../../src/characters/mocap/index.js';
import { GRAVITY, JUMP, jumpSpeed, jumpTakeoff, jumpTuck } from '../../src/game/locomotion.js';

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
