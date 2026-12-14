// The lead's model follows the game's skeleton (src/characters/lead_model.js): rotations copied, soles on the ground
// where the rig's are, what the rig's hands carry in the rig's frame.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { Group, Quaternion, Vector3 } from 'three';
import { makeRig } from '../../src/characters/rig.js';
import { animate, makeAnimState } from '../../src/characters/anim.js';
import { prepareLead, makeLead } from '../../src/characters/lead_model.js';

// lead.glb without its images (Node has no image decoder; the test needs only the meshes and the skeleton)
async function loadModel() {
  const glb = await readFile(new URL('../../public/assets/characters/hero/lead.glb', import.meta.url));
  const jsonLen = glb.readUInt32LE(12), json = JSON.parse(glb.subarray(20, 20 + jsonLen).toString('utf8')), bin = glb.subarray(20 + jsonLen);
  delete json.images; delete json.textures; delete json.samplers;
  for (const m of json.materials) { for (const k of ['normalTexture', 'occlusionTexture', 'emissiveTexture']) delete m[k]; if (m.pbrMetallicRoughness) { delete m.pbrMetallicRoughness.baseColorTexture; delete m.pbrMetallicRoughness.metallicRoughnessTexture; } }
  let j = Buffer.from(JSON.stringify(json), 'utf8'); j = Buffer.concat([j, Buffer.alloc((4 - (j.length % 4)) % 4, 0x20)]);
  const head = Buffer.alloc(20); head.writeUInt32LE(0x46546c67, 0); head.writeUInt32LE(2, 4); head.writeUInt32LE(20 + j.length + bin.length, 8); head.writeUInt32LE(j.length, 12); head.writeUInt32LE(0x4e4f534a, 16);
  const out = Buffer.concat([head, j, bin]);
  return prepareLead(await new GLTFLoader().parseAsync(out.buffer.slice(out.byteOffset, out.byteOffset + out.byteLength), ''));
}
function actor() {
  const rig = makeRig(), group = new Group();
  group.add(rig.root);
  return { group, bones: rig.bones, boneList: rig.list, anim: makeAnimState(0),
    spec: { lead: true, build: { height: 1 } }, state: 'normal', heading: 0, moveIntent: 0, scaleY: 1 };
}
const point = (ch, name, x = 0, y = 0, z = 0) => ch.bones[name].localToWorld(new Vector3(x, y, z));
const rigSole = (ch, side) => Math.min(point(ch, 'foot' + side, 0, -.085, -.07).y, point(ch, 'toe' + side, 0, -.03, 0).y, point(ch, 'toe' + side, 0, -.03, .075).y);
function shoeSole(lead, sign) {
  const m = lead.meshes.lead_shoes, P = m.geometry.attributes.position, v = new Vector3(); let low = Infinity;
  for (let i = 0; i < P.count; i++) if (P.getX(i) * sign > 0) low = Math.min(low, m.getVertexPosition(i, v).applyMatrix4(m.matrixWorld).y);
  return low;
}

test('the lead stands on his soles where the rig does, and copies its arms, through the idle and a punch', async () => {
  const L = await loadModel(), ch = actor(), lead = makeLead(L, { bones: ch.bones }, ch.group, 1);
  const byName = (n) => lead.scene.getObjectByName(n), dir = (a, b) => b.getWorldPosition(new Vector3()).sub(a.getWorldPosition(new Vector3())).normalize();
  for (let frame = 0; frame < 150; frame++) {
    if (frame === 70) { ch.anim.punchT = 0; ch.anim.punchSide = 0; }
    animate(ch, 1 / 60); lead.update(); ch.group.updateMatrixWorld(true);
    if (frame % 10) continue;
    for (const [side, sign] of [['L', 1], ['R', -1]]) assert.ok(Math.abs(shoeSole(lead, sign) - rigSole(ch, side)) < 0.006, `${side} sole ${shoeSole(lead, sign).toFixed(4)} m against the rig's ${rigSole(ch, side).toFixed(4)} m at frame ${frame}`);
    for (const [rigA, rigB, a, b] of [['upperarmR', 'forearmR', 'upperarm_r', 'lowerarm_r'], ['forearmL', 'handL', 'lowerarm_l', 'hand_l'], ['spine3', 'neck', 'spine_03', 'neck_01']]) {
      const deg = dir(ch.bones[rigA], ch.bones[rigB]).angleTo(dir(byName(a), byName(b))) * 180 / Math.PI;
      assert.ok(deg < 0.5, `${a} points ${deg.toFixed(2)} degrees off the rig's ${rigA} at frame ${frame}`);
    }
    const mq = lead.mount('handR').getWorldQuaternion(new Quaternion()), rq = ch.bones.handR.getWorldQuaternion(new Quaternion());
    assert.ok(mq.angleTo(rq) < 1e-4, 'the right hand carries in the rig hand\'s frame');
    assert.ok(lead.mount('handR').getWorldPosition(new Vector3()).distanceTo(byName('hand_r').getWorldPosition(new Vector3())) < 1e-6);
  }
});
