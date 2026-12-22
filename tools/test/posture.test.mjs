// The lead's carriage as the baked clips have it (tools/mocap/lib/posture.mjs), and that each gait's feet move over the
// ground at the speed the clip claims.
import test from 'node:test';
import assert from 'node:assert/strict';
import { Quaternion, Vector3 } from 'three';
import { CLIPS, LOOPS, NB } from '../../src/characters/mocap/index.js';
import { IDX, poseFK } from '../mocap/lib/rig.mjs';

const DEG = Math.PI / 180;
const poses = (c) => Array.from({ length: c.n }, (_, k) => poseFK(Array.from({ length: NB }, (_, b) => new Quaternion().fromArray(c.q, (k * NB + b) * 4)), new Vector3().fromArray(c.p, k * 3)));
const pitch = (P, bone) => { const u = new Vector3(0, 1, 0).applyQuaternion(P.G[IDX[bone]]); return Math.atan2(u.z, u.y) / DEG; };
const across = (P, bone) => new Vector3(1, 0, 0).applyQuaternion(P.G[IDX[bone]]);
const span = (a) => Math.max(...a) - Math.min(...a), mean = (a) => a.reduce((x, y) => x + y, 0) / a.length;

for (const c of LOOPS) {
  test(`${c.name}: the chest is over a level pelvis, not pushed out ahead of a hollow back`, () => {
    const P = poses(c);
    const hips = mean(P.map((p) => pitch(p, 'hips'))), chest = mean(P.map((p) => pitch(p, 'spine3')));
    assert.ok(hips > 0 && hips < 12, `the pelvis is tipped ${hips.toFixed(1)} degrees`);
    assert.ok(chest > hips + 2 && chest < hips + 9, `the back is hollow or stooped: pelvis ${hips.toFixed(1)}, chest ${chest.toFixed(1)}`);
  });
  test(`${c.name}: the hips neither roll nor sway`, () => {
    const P = poses(c);
    const list = span(P.map((p) => Math.asin(across(p, 'hips').y) / DEG)), turn = span(P.map((p) => { const v = across(p, 'hips'); return Math.atan2(-v.z, v.x) / DEG; }));
    const sway = span(P.map((p) => (p.Pos[IDX.thighL].x + p.Pos[IDX.thighR].x) / 2));
    assert.ok(list < 5.5, `list ${list.toFixed(1)} degrees`); assert.ok(turn < 8.5, `turn ${turn.toFixed(1)} degrees`); assert.ok(sway < 0.03, `sway ${(sway * 100).toFixed(1)} cm`);
  });
  test(`${c.name}: a planted foot moves back at the clip's own speed`, () => {
    const P = poses(c), dt = c.dur / c.n, v = [];
    for (const [bit, toe] of [[1, IDX.toeL], [2, IDX.toeR]]) for (let k = 0; k < c.n; k++) {
      const a = (k + c.n - 1) % c.n, b = (k + 1) % c.n;
      if (c.c[a] & c.c[k] & c.c[b] & bit) v.push((P[a].Pos[toe].z - P[b].Pos[toe].z) / (2 * dt));
    }
    v.sort((x, y) => x - y);
    const mid = v[v.length >> 1];
    assert.ok(Math.abs(mid - c.speed) < 0.12 * c.speed, `the feet move at ${mid.toFixed(2)} m/s under a body moving at ${c.speed}`);
  });
}
test('no clip turns a joint further between two frames than a man can', () => {
  for (const c of Object.values(CLIPS)) {
    const loop = c.kind === 'loop' || c.kind === 'idle';
    for (let k = 0; k < c.n - (loop ? 0 : 1); k++) for (let b = 0; b < NB; b++) {
      const i = (k * NB + b) * 4, j = (((k + 1) % c.n) * NB + b) * 4;
      const a = 2 * Math.acos(Math.min(1, Math.abs(c.q[i] * c.q[j] + c.q[i + 1] * c.q[j + 1] + c.q[i + 2] * c.q[j + 2] + c.q[i + 3] * c.q[j + 3]))) / DEG;
      assert.ok(a < 30, `${c.name}: bone ${b} turns ${a.toFixed(0)} degrees after frame ${k}`);
    }
  }
});
