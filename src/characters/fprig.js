// First-person rig: both forearms, hands and whatever is held (any of the eight weapons), for the first-person camera.
// The group's frame is the camera's frame (looks down -Z, +Y up): add it to G.camera, or copy the
// camera's world transform onto it every frame. Everything is on layer 2 (kept out of the wet-road
// mirror), so the camera must have layer 2 enabled.
import * as THREE from 'three';
import { throwWeight, throwWind, throwCast, throwFollow } from './throw_motion.js';

import { Builder, resample, fbm, col, mulc } from './geo.js';
import { buildHand, gunMatrixForHand } from './hand.js';
import { HOLDS, LEFT_IN_GUN, makeWeaponModel } from './weapons_geo.js';

function hdArm(mats, spec, side, elbowDir, pose) {
  const B = new Builder({}, 1.6); B.skinMul = true;
  buildHand(B, { side, pose: pose || (side < 0 ? 'grip' : 'support'), origin: [0, 0, 0], bone: 'x', color: spec.skin, n: 12 });
  // forearm in a jacket sleeve with a ribbed cuff, from the wrist toward the elbow
  const d = new THREE.Vector3(...elbowDir).normalize(), u = new THREE.Vector3(1, 0, 0).addScaledVector(d, -d.x).normalize(), v = new THREE.Vector3().crossVectors(d, u).normalize();
  const base = col(spec.top.color), trim = col(spec.top.trim ?? spec.top.color), skin = [1, 1, 1];
  const r = (t, rx, rz) => ({ c: [d.x * t, d.y * t + 0.006, d.z * t], rx, rz, bx: u.toArray(), bz: v.toArray(), w: {} });
  B.loft('skin', resample([r(-0.012, 0.02, 0.027), r(0.03, 0.022, 0.028), r(0.08, 0.027, 0.03)], 0.02), { n: 16, uvFn: () => [0.04, 0.04], colorFn: () => skin });
  const cuff0 = r(0.04, 0.033, 0.036);
  const rings = resample([{ ...cuff0, rx: 0.027, rz: 0.03, hardIn: true }, { ...cuff0, hard: true }, r(0.085, 0.034, 0.037), { ...r(0.09, 0.042, 0.045) }, r(0.16, 0.05, 0.052), r(0.3, 0.056, 0.058), r(0.46, 0.058, 0.06)], 0.012);
  if (spec.lead) B.loft('skin', resample([r(0.07, 0.027, 0.03), r(0.16, 0.036, 0.04), r(0.3, 0.043, 0.047), r(0.46, 0.045, 0.048)], 0.02), { n: 20, uvFn: () => [0.04, 0.04], colorFn: () => skin });
  else B.loft('cloth', rings, {
    n: 28, uv: [2, 5],
    disp: (p, a, k) => { const t = p[0] * d.x + p[1] * d.y + p[2] * d.z; return t < 0.088 ? 0.0012 * Math.sin(a * 34) : 0.01 * fbm(p[0] * 14, p[1] * 14, p[2] * 14, 3) + 0.004 * Math.sin(t * 150 + 3 * fbm(p[0] * 8, p[1] * 8, p[2] * 8)) * (t < 0.2 ? 1 : 0.4); },
    colorFn: (p) => { const t = p[0] * d.x + p[1] * d.y + p[2] * d.z; return mulc(t < 0.088 ? trim : base, 1 + 0.24 * fbm(p[0] * 9, p[1] * 9, p[2] * 9)); },
  });
  const g = B.build(['cloth', 'skin'], false);
  const m = new THREE.Mesh(g.geometry, g.slots.map((s) => (s === 'skin' ? mats.skin(spec) : mats.cloth)));
  m.userData.tris = g.tris;
  return m;
}

// Where the grip sits in the camera's frame for each weapon: at the hip, and raised to the eye when aimed.
// (the hip holds come closer and up, so the gun fills the lower right of the view)
const FP = {
  fists: { hip: [0.15, -0.15, -0.42], aim: [0.15, -0.12, -0.42] },
  knife: { hip: [0.13, -0.19, -0.4], aim: [0.11, -0.16, -0.4] },
  pistol: { hip: [0.07, -0.118, -0.43], aim: [0, -0.0535, -0.46] },
  launcher: { hip: [0.20, -0.18, -0.34], aim: [0.055, -0.16, -0.38] },
  shotgun: { hip: [0.11, -0.155, -0.34], aim: [0, -0.062, -0.52] },
  rifle: { hip: [0.11, -0.155, -0.33], aim: [0, -0.098, -0.48] },
  sniper: { hip: [0.12, -0.16, -0.35], aim: [0.12, -0.16, -0.35] },
  grenade: { hip: [0.12, -0.09, -0.38], aim: [0.12, -0.08, -0.38] },
};
function armTail(arm, elbowDir) {
  let src = null; arm.traverse((o) => { if (!src && o.isMesh && o.geometry?.attributes?.position && (o.name === 'fp_body' || o.name === 'fp_arm' || /arm/.test(o.name))) src = o; });
  if (!src) return;
  const g = src.geometry, P = g.attributes.position, UV = g.attributes.uv, d = new THREE.Vector3(...elbowDir).normalize(), v = new THREE.Vector3();
  // (only the vertices the arm's triangles use: an arm cut from the whole body keeps the body's other vertices unused)
  const used = new Uint8Array(P.count); if (g.index) { for (const k of g.index.array) used[k] = 1; } else used.fill(1);
  let tmax = 0; for (let i = 0; i < P.count; i++) if (used[i]) tmax = Math.max(tmax, v.fromBufferAttribute(P, i).dot(d));
  // the last 5 cm of the forearm: where its axis runs, how thick it is, and the colour there
  const c = new THREE.Vector3(); let n = 0; const rim = [];
  for (let i = 0; i < P.count; i++) { if (!used[i]) continue; v.fromBufferAttribute(P, i); const t = v.dot(d); if (t > tmax - 0.05) { c.add(v); n++; rim.push(i); } }
  if (n < 6) return;
  c.multiplyScalar(1 / n); let r = 0; for (let i = 0; i < P.count; i++) { if (!used[i]) continue; v.fromBufferAttribute(P, i); if (v.dot(d) > tmax - 0.05) r += v.clone().sub(c).projectOnPlane(d).length(); }
  r = r / n * 0.97;
  const len = 0.6, geo = new THREE.CylinderGeometry(r * 1.3, r * 1.08, len, 16, 1, true);
  geo.translate(0, len / 2 - 0.02, 0); geo.applyQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), d)); geo.translate(c.x, c.y, c.z);
  // Copy the skin from the same side of the forearm. Averaging atlas coordinates can land on clothing.
  const edge = rim.map(i => v.fromBufferAttribute(P, i).sub(c).projectOnPlane(d).normalize().clone());
  const vertexColour = g.attributes.color;
  const colours = vertexColour && new THREE.Float32BufferAttribute(new Float32Array(geo.attributes.position.count * 3), 3);
  for (let j = 0; j < geo.attributes.position.count; j++) {
    v.fromBufferAttribute(geo.attributes.position, j).sub(c).projectOnPlane(d).normalize();
    let nearest = 0;
    for (let k = 1; k < edge.length; k++) if (edge[k].dot(v) > edge[nearest].dot(v)) nearest = k;
    const i = rim[nearest];
    if (UV) geo.attributes.uv.setXY(j, UV.getX(i), UV.getY(i));
    if (colours) colours.setXYZ(j, vertexColour.getX(i), vertexColour.getY(i), vertexColour.getZ(i));
  }
  if (colours) geo.setAttribute('color', colours);
  const tail = new THREE.Mesh(geo, Array.isArray(src.material) ? src.material[0] : src.material); tail.name = 'fp_arm_ext'; tail.visible = false;
  src.add(tail);
}
const FP_ROLL = 0.5, _m1 = new THREE.Matrix4(), _m2 = new THREE.Matrix4(), _m3 = new THREE.Matrix4();
const sstep = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// opts (optional): { arm(side, elbowDir, pose, jacket) -> Mesh: another way to build the arms (the retro characters),
//                    jacket() -> bool: whether the arms wear the lead's jacket sleeves now }
export function makeFirstPersonRig(G, mats, spec, opts = {}) {
  const group = new THREE.Group(); group.name = 'first_person_rig';
  const gunRoot = new THREE.Group(); group.add(gunRoot);         // gun frame: +Z forward, +Y up, +X left
  // (the arms named below and, from run 3, the gun take the shadows of the street like his body does: unshadowed they were lit as if in the open while he stood in shade)
  const onLayer = (o, gun = false) => o.traverse((x) => { x.layers.set(2); x.frustumCulled = false; if (x.isMesh) { x.castShadow = false; x.receiveShadow = gun || x.name === 'fp_body' || x.name === 'fp_cloth' || x.name === 'fp_jacket'; } });
  const arm = !opts.arm ? hdArm : (m, sp, side, dir, pose) => {
    const g = new THREE.Group(), bare = opts.arm(side, dir, pose, false); g.add(bare); g.userData.tris = bare.userData.tris; g.userData.bare = bare;
    g.userData.wear = () => { if (!g.userData.jm) { g.userData.jm = opts.arm(side, dir, pose, true); onLayer(g.userData.jm); g.add(g.userData.jm); } return g.userData.jm; };
    return g;
  };
  let jacketOn = false;
  const right = arm(mats, spec, -1, [-0.535, 0.88, -0.4]), RIGHT_M = gunMatrixForHand().clone().invert();
  right.matrix.copy(RIGHT_M); right.matrixAutoUpdate = false;
  const left = arm(mats, spec, 1, [0.58, 0.76, -0.5]), LEFT_FIST = RIGHT_M.clone(); LEFT_FIST.elements[12] += 0.3; LEFT_FIST.elements[14] += 0.04;
  left.matrix.copy(LEFT_IN_GUN); left.matrixAutoUpdate = false;
  // bare fists get their own pair of arms with the hands closed
  const fistR = arm(mats, spec, -1, [-0.535, 0.88, -0.4], 'fist'), fistL = arm(mats, spec, 1, [0.535, 0.88, -0.4], 'fist');
  fistR.matrixAutoUpdate = fistL.matrixAutoUpdate = false; fistR.visible = fistL.visible = false;
  // Vertical mode (src/core/vertical.js): a tall picture sees further down the forearms than landscape does, down to where
  // the arm cut from his body ends. Each arm gets a plain continuation of the forearm toward the elbow (a tapered tube in
  // the skin's own material and colour, from the arm's last few centimetres), shown only while the picture is tall.
  for (const [a, dir] of [[right, [-0.535, 0.88, -0.4]], [left, [0.58, 0.76, -0.5]], [fistR, [-0.535, 0.88, -0.4]], [fistL, [0.535, 0.88, -0.4]]]) armTail(a, dir);
  gunRoot.add(right, left, fistR, fistL); onLayer(group);
  const models = {}; let model = null, slide = null, hold = HOLDS.pistol, id = 'pistol', shown = true;
  const HIP = new THREE.Vector3(), AIM = new THREE.Vector3(), leftBase = new THREE.Matrix4();
  // In a throw the wrist travels independently of the elbow. Keep the forearm entering from the shoulder.
  const forearmAxis = new THREE.Vector3(-.535, .88, -.4).transformDirection(RIGHT_M);
  const elbow = new THREE.Vector3(.36, -.34, .035);
  const fromWrist = new THREE.Vector3(), towardElbow = new THREE.Vector3(), wrist = new THREE.Vector3();
  const elbowTurn = new THREE.Quaternion(), restTurn = new THREE.Quaternion();
  const forearmTail = right.getObjectByName('fp_arm_ext');
  let launcherLoaded = true;
  let lhAxis = 0.03, aim = false, raised = false, upW = 0, aimW = 0, kick = 9, t = 0, reloadT = 9, reloadDur = 1, punchT = 9, punchSide = 1, throwT = 9, drawT = 9;
  const api = {
    group, tris: right.userData.tris + left.userData.tris,
    setAim(v) { aim = !!v; },
    // empty hands are kept out of view and come up only to punch, to guard (the aim button), or when the game raises
    // them (a door, climbing in): setRaised(true) while that lasts (polish round 6)
    setRaised(v) { raised = !!v; },
    // vertical mode: the forearms' continuations (armTail) come on with a tall picture; called again while tall, so a sleeve
    // put on later is covered too
    setTall(v) { v = !!v; if (v === api._tall && !v) return; api._tall = v; group.traverse((o) => { if (o.name === 'fp_arm_ext') o.visible = v; }); },
    setWeapon(w) {
      if (!HOLDS[w]) return;
      if (model) model.visible = false;
      if (w !== id) drawT = 0;
      id = w; hold = HOLDS[w]; shown = true; kick = 9; reloadT = 9; punchT = 9; throwT = 9;
      model = models[w] || null;
      if (!model && w !== 'fists') { model = makeWeaponModel(w, mats); if (model) { onLayer(model, true); gunRoot.add(model); models[w] = model; } }
      if (model) model.visible = true;
      slide = model ? model.userData.slide || null : null;
      HIP.fromArray(FP[w].hip); AIM.fromArray(FP[w].aim);
      // aimed, the eye lies along the sights: the grip sits as far under the eye as the top of the front sight stands above it
      const fs = model && model.getObjectByName('front_sight');
      if (fs && w !== 'launcher') { fs.geometry.computeBoundingBox(); AIM.x = 0; AIM.y = -fs.geometry.boundingBox.max.y; }
      // a long gun comes back to the shoulder: its rear sight a hand's breadth from the eye, its butt behind the view
      const rs = model && hold.two && model.getObjectByName('rear_sight');
      if (rs && w !== 'launcher') { rs.geometry.computeBoundingBox(); AIM.z = -(0.2 - (rs.geometry.boundingBox.min.z + rs.geometry.boundingBox.max.z) / 2); }
      leftBase.copy(w === 'fists' ? LEFT_FIST : hold.left || LEFT_IN_GUN); left.matrix.copy(leftBase);
      // in first person a long gun's support hand is turned round the fore-end toward its left side,
      // as he aims, so the hand and forearm come into the picture from the lower left instead of hiding under the gun
      lhAxis = hold.muzzle ? hold.muzzle[1] : 0.03;
      left.visible = !!hold.firearm; right.visible = w !== 'fists'; fistR.visible = fistL.visible = w === 'fists';
    },
    fire() { kick = 0; },
    setLauncherLoaded(value) { launcherLoaded = value; },
    reload(dur) { reloadT = 0; reloadDur = dur || 1.3; },
    punch(side) { punchT = 0; punchSide = side === 'L' ? 1 : side === 'R' ? 0 : 1 - punchSide; },
    throwing() { throwT = 0; },
    setHeldShown(v) { shown = !!v; },
    // world position of the muzzle (for tracers and the flash)
    throwOrigin(out) { return gunRoot.localToWorld(out.set(0, -.035, .04)); },
    muzzle(out) { gunRoot.updateWorldMatrix(true, false); const m = hold.muzzle || [0, 0.027, 0.118]; return out.set(m[0], m[1], m[2]).applyMatrix4(gunRoot.matrixWorld); },
    update(dt) {
      if (opts.jacket && opts.jacket() !== jacketOn) { jacketOn = opts.jacket(); for (const a of [right, left, fistR, fistL]) { if (jacketOn) a.userData.wear(); a.userData.bare.visible = !jacketOn; if (a.userData.jm) a.userData.jm.visible = jacketOn; } }
      t += dt; kick += dt; reloadT += dt; punchT += dt; throwT += dt; drawT += dt;
      aimW += ((aim ? 1 : 0) - aimW) * (1 - Math.exp(-dt * 12));
      const kk = Math.min(hold.kick ?? 1, 1.8), k = (kick < 0.4 ? Math.exp(-kick * 13) * Math.min(1, kick * 70) : 0) * (hold.firearm ? kk : 0), sway = 1 - aimW * 0.75;
      gunRoot.position.lerpVectors(HIP, AIM, aimW);
      gunRoot.position.x += 0.004 * Math.sin(t * 1.1) * sway; gunRoot.position.y += 0.005 * Math.sin(t * 1.7) * sway + k * 0.012; gunRoot.position.z += k * 0.05;
      // the gun frame is the camera frame turned half a turn about Y; hip position is canted inward a little
      const cant = hold.firearm ? 1 - aimW : 0;
      const long = hold.two ? 1 : 0;   // a long gun at the hip is turned in and rolled, so its side and top are seen and not its butt
      let rx = -k * 0.16 + cant * 0.03, ry = Math.PI + cant * (0.07 + 0.3 * long), rz = cant * (-0.06 - 0.1 * long);
      // drawn: it comes up from below the view, muzzle low
      const dw = id === 'fists' ? 0 : 1 - sstep(0, 0.3, drawT);
      if (dw) { gunRoot.position.y -= 0.34 * dw; gunRoot.position.z += 0.06 * dw; rx += 0.8 * dw; }
      const ru = reloadT / reloadDur, rw = ru < 1 ? sstep(0, 0.16, ru) * (1 - sstep(0.84, 1, ru)) : 0;
      if (rw) { rx -= 0.35 * rw; rz += 0.45 * rw; gunRoot.position.y -= 0.07 * rw; }
      if (id === 'fists') {
        rx -= 0.5;                                                     // forearms up: a guard
        const up = aim || raised || punchT < 0.55 ? 1 : 0;
        upW += (up - upW) * (1 - Math.exp(-dt * (up ? 16 : 5)));
        gunRoot.position.y -= 0.5 * (1 - upW); gunRoot.position.z += 0.12 * (1 - upW); rx += 0.9 * (1 - upW);   // lowered: down and out of the bottom of the view
        fistR.visible = fistL.visible = upW > 0.03;
      } else upW = 1;
      if (id === 'knife') { // the slash: across the view from the right, the blade leading
        const sq = sstep(0, 0.22, punchT), sa = punchT < 0.24 ? sstep(0, 0.05, punchT) : 1 - sstep(0.24, 0.46, punchT);
        rx -= 0.35; ry += (0.55 - 1.2 * sq) * sa; rz += (-0.5 + 1.1 * sq) * sa; gunRoot.position.x += (0.1 - 0.42 * sq) * sa; gunRoot.position.z -= 0.14 * Math.sin(Math.PI * sq) * sa;
      }
      if (id === 'grenade') {
        const w = throwWeight(throwT), wind = throwWind(throwT), cast = throwCast(throwT), follow = throwFollow(throwT);
        gunRoot.position.x += (.095 * wind - .22 * cast) * w;
        gunRoot.position.y += (.115 * wind + .035 * cast - .19 * follow) * w;
        gunRoot.position.z += (.09 * wind - .24 * cast + .08 * follow) * w;
        rx += (-1.03 * wind + 1.38 * cast) * w; rz += (.48 * wind - .94 * cast) * w;
      }
      gunRoot.rotation.set(rx, ry, rz, 'YXZ');
      if (id === 'grenade' && throwT < .87) {
        const weight = throwWeight(throwT);
        wrist.setFromMatrixPosition(RIGHT_M).applyQuaternion(gunRoot.quaternion).add(gunRoot.position);
        fromWrist.copy(forearmAxis).applyQuaternion(gunRoot.quaternion);
        towardElbow.subVectors(elbow, wrist).normalize();
        elbowTurn.setFromUnitVectors(fromWrist, towardElbow);
        gunRoot.quaternion.premultiply(restTurn.identity().slerp(elbowTurn, weight));
        if (forearmTail) forearmTail.visible = true;
      } else if (forearmTail) forearmTail.visible = !!api._tall;
      const sl = hold.slide, sv = sl && kick > sl[0] && kick < sl[0] + sl[1] ? Math.sin((kick - sl[0]) / sl[1] * Math.PI) : 0;
      if (slide && sl) slide.position.z = -sl[2] * sv;
      if (model) model.visible = shown;
      // the magazine leaves the gun along its well, is changed out of sight, and goes back (the shotgun: a shell goes in)
      const mag = model ? model.userData.mag : null, md = (model && model.userData.magDir) || [0, -1, 0], mo = rw ? sstep(0.16, 0.36, ru) * (1 - sstep(0.6, 0.8, ru)) * (hold.pump ? 0.15 : 0.22) : 0;
      if (mag) { mag.position.set(md[0] * mo, md[1] * mo, md[2] * mo); mag.visible = id === 'launcher' ? launcherLoaded || (rw && ru > .52) : !rw || (hold.pump ? ru > 0.42 : !(ru > 0.42 && ru < 0.54)); }
      // arms: the right hand on the grip, the left where this weapon wants it; a punch drives one fist out and back
      right.matrix.copy(RIGHT_M); left.matrix.copy(leftBase);
      if (hold.two && FP_ROLL && aimW > 0.001) { const z = leftBase.elements[14]; left.matrix.premultiply(_m1.makeTranslation(0, lhAxis, z).multiply(_m2.makeRotationZ(FP_ROLL * aimW)).multiply(_m3.makeTranslation(0, -lhAxis, -z))); }
      if (hold.pump && sv) left.matrix.elements[14] -= sl[2] * sv;
      if (rw && hold.mag) { const m1 = sstep(0.04, 0.16, ru) * (1 - sstep(0.82, 0.97, ru)), e = left.matrix.elements; e[12] += (hold.mag[0] - e[12]) * m1 + md[0] * mo; e[13] += (hold.mag[1] - e[13]) * m1 + md[1] * mo; e[14] += (hold.mag[2] - e[14]) * m1 + md[2] * mo; }
      if (id === 'fists') {
        fistR.matrix.copy(RIGHT_M); fistL.matrix.copy(LEFT_FIST);
        const pe = sstep(.13, .28, punchT) * (1 - sstep(.29, .59, punchT)), m = punchSide ? fistL.matrix : fistR.matrix;
        m.elements[12] += (punchSide ? -0.1 : 0.1) * pe; m.elements[13] += 0.1 * pe; m.elements[14] += 0.34 * pe;
      }
    },
  };
  api.setWeapon('pistol'); api.update(0.0001);
  return api;
}
