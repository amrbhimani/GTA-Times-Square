// characters: people (player, robber, cop, pedestrians), the pistol, and their animation.
// Interface: docs/CONTRACT.md section 5. Everything is procedural; see body.js, head.js, hand.js, anim.js.
import * as THREE from 'three';
import { Builder } from './geo.js';
import { makeRig, BONE_INDEX, REST } from './rig.js';
import { buildLegs, buildShoes, buildTop, buildHoodUp, buildBelt, buildCarry, buildExtras, TOPS } from './body.js';
import { buildHead, buildHair, buildHeadwear } from './head.js';
import { buildHand, gunMatrixForHand } from './hand.js';
import { HOLDS, makeWeaponModel, weaponOutline, WEAPON_IDS } from './weapons_geo.js';
import { makeMats, CH_FILL } from './mats.js';
import { SPECS, PEDS, PED_UMBRELLAS, PED_BASE, PED_DRY } from './specs.js';
import { makeFarCrowd, WALK_FRAMES, FRAME_STAND, FRAME_SIT } from './crowd.js';
import { animate, makeAnimState } from './anim.js';
import { makeFirstPersonRig } from './fprig.js';
import { buildLead } from './lead.js';
import { fingerQuats, fingerBoneName } from './fingers.js';

// The near mesh is two skinned meshes on one skeleton: the big surfaces cast shadows, the small detail
// (metal fittings, hair, eyes) does not, which halves the draw calls a character costs in every shadow pass.
const SLOTS = ['cloth', 'gloss', 'leather', 'skin', 'rib', 'denim', 'belt', 'shoe'], DETAIL_SLOTS = ['metal', 'hair', 'hairfx', 'eye', 'nail', 'stitch', 'shell', 'lace'];
// The contact-shadow quads (one small draw each, within 34 m) are paid for by ending shadow casting of distant people
// at 44 m instead of 55 m: each of those was a draw in every shadow cascade that covered it.
// Pedestrians have three levels of detail (?pedlod=0 puts them back on the two they had before run 2):
//   within PED_NEAR m   the detailed mesh, in the main picture only; the distant mesh stands in for it in the mirror and the shadow maps
//   to FAR_IN m         the distant skinned mesh (about 2,900 triangles), casting a shadow to MID_SHADOW m and reflected in the road to MID_MIRROR m, re-posed less often with distance
//   to FAR_OUT m        an instance of the far crowd (crowd.js): a baked pose of a few hundred triangles, no skeleton in the scene
// and nobody outside the camera's view is posed or drawn at all.
const PED_NEAR = 10, FAR_IN = 46, FAR_BACK = 41, FAR_OUT = 250, MID_SHADOW = 22, MID_MIRROR = 26, FILL = 0.8;
const hash1 = (n) => { const x = Math.sin(n * 12.9898 + 4.1) * 43758.5453; return x - Math.floor(x); };
const NEAR_DIST = 17, FAR_DETAIL = 0.32, FAR_SHADOW_DIST = 44, BLOB_DIST = 34, BLOB_W = 1.0, BLOB_D = 0.78, IDENT = new THREE.Matrix4();

export function buildGeometry(spec, detail, single) {
  const B = new Builder(BONE_INDEX, detail);
  if (single) { const all = B.slot('all'); B.slot = () => all; } else B.skinMul = true;
  if (spec.lead) { buildLead(B, spec, single); if (single) return B.build(['all']); const a = B.build(SLOTS), b = B.build(DETAIL_SLOTS); return { parts: [a, b], tris: a.tris + b.tris, slots: [...a.slots, ...b.slots] }; }
  buildLegs(B, spec); buildShoes(B, spec); buildTop(B, spec);
  if (spec.top.hoodUp) buildHoodUp(B, spec.top.color, single ? 'cloth' : TOPS[spec.top.type].slot || spec.top.slot || 'cloth');
  buildExtras(B, spec);
  if (spec.belt) buildBelt(B, spec, spec.belt === 'duty');
  buildHead(B, spec); buildHair(B, spec); buildHeadwear(B, spec);
  for (const s of [1, -1]) {
    const n = s > 0 ? 'L' : 'R';
    buildHand(B, { side: s, pose: spec['hand' + n] || 'relaxed', origin: REST['hand' + n].toArray(), bone: 'hand' + n, slot: spec.gloves ? 'leather' : 'skin', color: spec.gloves ?? spec.skin, n: 8, low: detail < 0.6, forearmW: { ['forearm' + n]: 1 } });
  }
  buildCarry(B, spec);
  if (single) return B.build(['all']);
  const a = B.build(SLOTS), b = B.build(DETAIL_SLOTS);
  return { parts: [a, b], tris: a.tris + b.tris, slots: [...a.slots, ...b.slots] };
}

export async function create(G) {
  const mats = makeMats(G);
  const rng = G.rng.fork('characters');
  const geoCache = new Map();
  const HAND_M = gunMatrixForHand();
  const list = [];
  const _v = new THREE.Vector3();
  let frameNo = 0;
  // The lead's stand-in: his distant mesh, which casts his shadow and is what the wet road reflects, but draws nothing
  // in the main view (where the detailed mesh is; that one is on layer 3, which the mirror's camera does not see).
  const LEAD_LAYER = 3, standIn = mats.far.clone(), standU = { value: 1 }; standIn.name = 'ch_lead_stand_in';
  { const prev = standIn.onBeforeCompile, key = mats.far.customProgramCacheKey();
    standIn.onBeforeCompile = (sh, r) => { prev(sh, r); sh.uniforms.uLdMain = standU; sh.fragmentShader = sh.fragmentShader.replace('void main() {', 'uniform float uLdMain;\nvoid main() {\n if ( uLdMain > 0.5 ) discard;'); };
    standIn.customProgramCacheKey = () => key + '|standin'; }
  const shadowOnly = standIn;
  G.camera.layers.enable(LEAD_LAYER);
  const LOD = !(G.params && G.params.pedlod === '0'), fillOn = !(G.params && G.params.chfill === '0');
  const frustum = new THREE.Frustum(), _pm = new THREE.Matrix4(), _sph = new THREE.Sphere(new THREE.Vector3(), 2.2), _fillT = new THREE.Color(), _fillC = new THREE.Color(0.92, 0.98, 1.12);
  let crowd = null, serial = 0, phoneGeo = null, phoneMat = null;
  const leadFar = G.params && G.params.chlead === 'far';   // ?chlead=far : the lead on his distant mesh (to measure what the detailed one costs)

  // The distant mesh is built at once (it is cheap). The detailed mesh of a pedestrian variant is built in the
  // background, one variant per frame in the first frames after it is first spawned, so a crowd of thirty-two
  // different people does not stall the load; until then that person shows the distant mesh.
  const pending = [];
  function getGeo(key, spec, eager) {
    let g = geoCache.get(key);
    if (!g) { g = { near: null, far: buildGeometry(spec, FAR_DETAIL, true), spec, users: [] }; geoCache.set(key, g); if (!eager) pending.push(g); }
    if (eager && !g.near) { g.near = buildGeometry(spec, 1, false); const i = pending.indexOf(g); if (i >= 0) pending.splice(i, 1); for (const c of g.users) attachNear(c, g); }
    return g;
  }
  function attachNear(c, geo) {
    if (c.hasNear || c.spec !== geo.spec) return;
    geo.near.parts.forEach((part, i) => {
      if (!part.slots.length) return;
      const m = new THREE.SkinnedMesh(part.geometry, part.slots.map((s) => slotMat(geo.spec, s)));
      m.bind(c.skeleton, IDENT); m.castShadow = i === 0 && !geo.spec.lead && !c.lodPed; m.receiveShadow = true; if (geo.spec.lead || c.lodPed) m.layers.set(LEAD_LAYER); c.near.add(m);
    });
    c.hasNear = true; c.tris.near = geo.near.tris;
    // The lead's detailed mesh is several times heavier than anyone else's, so it does not go into the shadow passes:
    // his distant mesh stays in the scene drawing nothing, only to cast his shadow.
    if (geo.spec.lead || c.lodPed) { c.shadowProxy = true; c.far.onBeforeRender = () => { const v = G.render && G.render.planar && G.render.planar.rendering ? 0 : 1; if (standU.value !== v) { standU.value = v; standIn.uniformsNeedUpdate = true; } }; }
  }
  function slotMat(spec, slot) {
    if (spec.lead && mats.lead && mats.lead[slot]) return mats.lead[slot](spec);
    if (slot === 'skin') return mats.skin(spec);
    if (slot === 'eye') return mats.eye(spec.eyes);
    return mats[slot];
  }
  // Soft contact shadow under each person: the dusk light is too flat to ground anybody on its own. It is drawn after
  // the opaque world without writing depth, lifted 3 cm and pulled toward the camera with a polygon offset so the wet
  // road and the paving (which sit at the same height) never win the depth test. ?chblob=0 turns it off.
  let useBlob = !(G.params && G.params.chblob === '0');
  let blobMat = null, blobGeo = null;
  function makeBlob() {
    if (!blobMat) {
      const cv = document.createElement('canvas'); cv.width = cv.height = 64; const g = cv.getContext('2d'), gr = g.createRadialGradient(32, 32, 0, 32, 32, 32);
      gr.addColorStop(0, 'rgba(0,0,0,1)'); gr.addColorStop(0.3, 'rgba(0,0,0,0.86)'); gr.addColorStop(0.55, 'rgba(0,0,0,0.45)'); gr.addColorStop(0.8, 'rgba(0,0,0,0.13)'); gr.addColorStop(1, 'rgba(0,0,0,0)'); g.fillStyle = gr; g.fillRect(0, 0, 64, 64);
      blobMat = new THREE.MeshBasicMaterial({ map: new THREE.CanvasTexture(cv), color: 0x000000, transparent: true, opacity: 0.85, depthWrite: false, fog: false, toneMapped: false, polygonOffset: true, polygonOffsetFactor: -6, polygonOffsetUnits: -8 }); blobMat.name = 'ch_contact_shadow';
      blobGeo = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    }
    const m = new THREE.Mesh(blobGeo, blobMat); m.name = 'contact_shadow'; m.position.y = 0.03; m.scale.set(BLOB_W, 1, BLOB_D); m.renderOrder = 2; m.castShadow = false; m.receiveShadow = false;
    return m;
  }
  function spawn(kind = 'ped', o = {}) {
    const isPed = !SPECS[kind];
    const variant = isPed ? (((o.variant ?? rng.int(0, PEDS.length - 1)) % PEDS.length) + PEDS.length) % PEDS.length : 0;
    const spec = isPed ? PEDS[variant] : SPECS[kind];
    const geo = getGeo(isPed ? 'ped' + variant : kind, spec, !isPed);
    const group = new THREE.Group(); group.name = 'character_' + kind;
    // no two people are quite the same size: a pedestrian's height and girth vary a little round the variant's own
    const lodPed = isPed && LOD, sn = serial++, sY = spec.build.height * (lodPed ? 0.965 + 0.07 * hash1(sn) : 1), sXZ = sY * (lodPed ? 0.95 + 0.1 * hash1(sn + 0.5) : 1);
    const model = new THREE.Group(); model.scale.set(sXZ, sY, sXZ); group.add(model);
    const rig = makeRig(); model.add(rig.root);
    const near = new THREE.Group(); near.name = 'near'; model.add(near);
    const far = new THREE.SkinnedMesh(geo.far.geometry, mats.far);
    far.bind(rig.skeleton, IDENT); far.castShadow = true; far.receiveShadow = true; model.add(far);
    const blob = makeBlob(); blob.visible = false; if (api.contactShadows) group.add(blob);
    near.visible = false;
    const x = o.x ?? 0, z = o.z ?? 0;
    group.position.set(x, o.y ?? (G.groundY ? G.groundY(x, z) : 0), z);
    group.rotation.y = o.heading ?? 0;
    const held = {};   // weapon id -> its model on the right hand (made the first time it is drawn)
    const c = {
      kind, variant, group, pos: group.position, heading: o.heading ?? 0, height: 1.8 * sY, lodPed, scaleY: sY, scaleXZ: sXZ, pose: null, _far: false, radius: 0.35,
      state: 'normal', oneHanded: !!(spec.carry && spec.carry.side === 'L'), bones: rig.bones, boneList: rig.list, anim: makeAnimState(list.length * 1.618 + (isPed ? variant : 0)), slide: null, held: null, hold: HOLDS.fists, weaponId: 'fists', heldShown: true,
      near, far, blob, tris: { near: 0, far: geo.far.tris }, skeleton: rig.skeleton, hasNear: false, spec,
      umbrella: spec.carry && spec.carry.type === 'umbrella_open' ? (spec.carry.side === 'R' ? -1 : 1) : 0,
      setMotion(m) { const a = c.anim; if (m.speed !== undefined) a.speed = m.speed; if (m.strafe !== undefined) a.strafe = m.strafe; if (m.aiming !== undefined) a.aiming = !!m.aiming; if (m.pitch !== undefined) a.pitch = m.pitch; if (m.crouch !== undefined) a.crouch = m.crouch === true ? 1 : Number(m.crouch) || 0; },
      play(name, from) {   // from (optional, for 'hit'): where the blow came from, a position or anything with one
        const a = c.anim;
        if (name === 'shoot') { a.shootT = 0; a.aimHold = Math.max(a.aimHold, 0.7); a.handsUp = false; }
        else if (name === 'hit') {
          a.hitT = 0; a.hitX = 0; a.hitZ = 1;
          const fp = from && (from.pos || (from.char && from.char.pos) || from);
          if (fp && fp.x !== undefined && fp.z !== undefined) { const ang = Math.atan2(fp.x - group.position.x, fp.z - group.position.z) - group.rotation.y; a.hitX = Math.sin(ang); a.hitZ = Math.cos(ang); }
        }
        else if (name === 'die') { if (a.dieT < 0) { a.dieT = 0; a.settled = false; a.prone = a.hitT < 2 && a.hitZ < -0.35; } c.state = 'dead'; }   // shot from behind, he falls forward
        else if (name === 'hands_up') a.handsUp = true;
        else if (name === 'enter_car') { a.act = 'enter_car'; a.handsUp = false; }
        else if (name === 'exit_car') { a.act = null; a.seatW = 1; if (c.state === 'driving') c.state = 'normal'; }
        else if (name === 'reload') { a.reloadT = 0; a.reloadDur = typeof from === 'number' ? from : 1.3; if (!c.hold.two) a.aimHold = Math.max(a.aimHold, a.reloadDur); }
        else if (name === 'punch') { a.punchT = 0; a.punchSide = from === 'L' ? 1 : from === 'R' ? 0 : 1 - a.punchSide; a.guardHold = Math.max(a.guardHold, .56); }
        else if (name === 'slash') { a.punchT = 0; a.punchSide = 0; a.guardHold = Math.max(a.guardHold, 1.2); }
        else if (name === 'throw') { a.throwT = 0; }
        else if (name === 'idle' || name === 'hands_down') a.handsUp = false;
      },
      setState(name) {
        const a = c.anim; c.state = name; group.visible = name !== 'hidden'; a.settled = false;
        if (name === 'dead') { if (a.dieT < 0) a.dieT = 5; } else a.dieT = -1;
        if (name === 'driving') a.act = null;
        if (name === 'normal') { a.act = null; }
      },
      muzzle(out) {
        const mz = c.held && c.hold.muzzle, src = mz ? c.held : rig.bones.handR;
        src.updateWorldMatrix(true, false);
        return mz ? out.set(mz[0], mz[1], mz[2]).applyMatrix4(src.matrixWorld) : out.set(0, -0.1, 0).applyMatrix4(src.matrixWorld);
      },
      // what is in the right hand: one of WEAPON_IDS ('fists' puts everything away). The model is made on first use.
      setWeapon(id) {
        if (!HOLDS[id]) return;
        for (const k in held) held[k].visible = false;
        c.weaponId = id; c.hold = HOLDS[id]; c.heldShown = true;
        let m = held[id];
        if (!m && id !== 'fists') { m = makeWeaponModel(id, mats); if (m) { m.matrix.copy(HAND_M); m.matrixAutoUpdate = false; rig.bones.handR.add(m); held[id] = m; } }
        if (m) m.visible = c.anim.lastWeapon === undefined;
        c.held = m || null; c.slide = m ? m.userData.slide || null : null;
      },
      // a pedestrian becomes another variant (the same person without the umbrella, when the rain has stopped)
      setVariant(v) {
        v = ((v % PEDS.length) + PEDS.length) % PEDS.length; if (!isPed || v === c.variant) return;
        const sp = PEDS[v], g2 = getGeo('ped' + v, sp, false), k = sp.build.height / c.spec.build.height;
        c.variant = v; c.spec = sp; far.geometry = g2.far.geometry; c.tris.far = g2.far.tris; near.clear(); c.hasNear = false; c.tris.near = 0;
        c.umbrella = sp.carry && sp.carry.type === 'umbrella_open' ? (sp.carry.side === 'R' ? -1 : 1) : 0; c.oneHanded = !!(sp.carry && sp.carry.side === 'L');
        model.scale.multiplyScalar(k); c.scaleY *= k; c.scaleXZ *= k; c.height = 1.8 * c.scaleY;
        if (g2.near) attachNear(c, g2); else if (!g2.users.includes(c)) g2.users.push(c);
        near.visible = false; far.visible = true; far.material = mats.far; c._fg = -1;
      },
      head(out) { rig.bones.head.updateWorldMatrix(true, false); return out.set(0, 0.09, 0.03).applyMatrix4(rig.bones.head.matrixWorld); },
      get hasGun() { return !!c.hold.firearm; },
      set hasGun(v) { if (!!v !== !!c.hold.firearm) c.setWeapon(v ? 'pistol' : 'fists'); },
    };
    c._acc = 0;
    if (spec.gun) c.setWeapon('pistol');
    if (spec.lead) { // finger bones and the poses they move between
      const F = c.fingers = { L: [], R: [], q: {} };
      for (const n of ['L', 'R']) for (let i = 0; i < 5; i++) for (let k = 0; k < 3; k++) F[n].push(rig.bones[fingerBoneName(n, i, k)]);
      for (const name of ['relaxed', 'grip', 'support', 'wheel', 'open', 'fist']) F.q[name] = { L: fingerQuats(name, 1), R: fingerQuats(name, -1) };
    }
    if (geo.near) attachNear(c, geo); else geo.users.push(c);
    near.visible = c.hasNear; far.visible = !c.hasNear || !!c.shadowProxy; if (c.shadowProxy && c.hasNear) far.material = shadowOnly;
    G.scene.add(group);
    list.push(c);
    G.collision?.addTarget?.({ tag: 'character', ref: c, shape: () => (c._removed || c.state === 'hidden' || c.state === 'dead' ? null : { x: c.pos.x, z: c.pos.z, r: c.radius, y0: c.pos.y, y1: c.pos.y + c.height }) });
    animate(c, 0.0001);
    return c;
  }
  function remove(c) { const i = list.indexOf(c); if (i >= 0) list.splice(i, 1); c._removed = true; G.scene.remove(c.group); }

  function update(dt) {
    if (!(dt > 0)) return;
    const cam = G.camera.position;
    if (pending.length) { // build one waiting pedestrian variant's detailed mesh: the one with somebody nearest the camera first
      let bi = 0, bd = Infinity;
      for (let j = 0; j < pending.length; j++) for (const u of pending[j].users) { const dd = u._removed ? Infinity : cam.distanceToSquared(u.pos); if (dd < bd) { bd = dd; bi = j; } }
      const g = pending.splice(bi, 1)[0]; g.near = buildGeometry(g.spec, 1, false);
      for (const u of g.users) attachNear(u, g); g.users.length = 0;
    }
    frameNo++;
    if (LOD) {
      if (!crowd) { const mq = spawn('ped', { variant: 0 }); remove(mq); mq.scaleY = 1; crowd = api.crowd = makeFarCrowd(G, mats.far, mq); }
      crowd.update();
      frustum.setFromProjectionMatrix(_pm.multiplyMatrices(G.camera.projectionMatrix, G.camera.matrixWorldInverse));
    }
    updateFill(cam);
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      let dist, isNear, every;
      if (c.lodPed) {
        if (c.state === 'hidden') { crowd.hide(c); continue; }
        dist = cam.distanceTo(c.pos); _sph.center.set(c.pos.x, c.pos.y + 0.9, c.pos.z);
        const dead = c.state === 'dead', inView = dist < 6 || frustum.intersectsSphere(_sph);
        let far = c._far; if (dead) far = false; else if (!far && dist > FAR_IN) far = true; else if (far && dist < FAR_BACK) far = false;
        if (far !== c._far) { c._far = far; if (far) G.scene.remove(c.group); else { G.scene.add(c.group); crowd.hide(c); c.group.rotation.y = c.heading; c._acc = Math.min(c._acc, 0.1); } }
        if (far) {   // one of the far crowd: a baked pose, picked from where the stride is
          const ids = dist < FAR_OUT ? crowd.frames(c.variant) : null; if (!ids) { crowd.hide(c); continue; }
          c._acc += dt; if ((frameNo + i) % (!inView ? 8 : dist > 110 ? 3 : dist > 70 ? 2 : 1) && c._fon) continue;
          const a = c.anim, spd = Math.abs(a.speed); a.spdS = spd;
          if (spd > 0.15) a.phase += c._acc * spd / Math.min(3.7, 0.9 + 0.45 * spd);
          c._acc = 0; c.group.rotation.y = c.heading;
          crowd.place(c, ids[spd > 0.15 ? Math.round((a.phase % 1) * WALK_FRAMES) % WALK_FRAMES : c.pose === 'sit' ? FRAME_SIT : FRAME_STAND]);
          continue;
        }
        const vis = inView && dist < (dead ? 140 : FAR_OUT);   // nothing is spent on people the camera cannot see
        if (c.group.visible !== vis) { c.group.visible = vis; if (vis) c.group.rotation.y = c.heading; }
        if (!vis) { c._acc = Math.min(0.1, c._acc + dt); continue; }
        isNear = dist < PED_NEAR && c.hasNear; every = dist > 30 ? 3 : dist > 16 ? 2 : 1;
        // somebody standing still barely moves: a few poses a second are enough (unless they have just been hit)
        if (c.anim.speed === 0 && c.anim.spdS < 0.05 && c.anim.hitT > 1 && !dead) every = dist < 8 ? 2 : 4;
        c.far.castShadow = dist < MID_SHADOW;
        // beyond MID_MIRROR m the distant mesh is on the main camera's own layer: the road's mirror does not draw it
        const mir = dist < MID_MIRROR; if (c._mir !== mir) { const L3 = 1 << LEAD_LAYER; if (mir) c.far.layers.mask = (c._mask ?? 1) | (c.far.layers.mask & ~L3); else { c._mask = c.far.layers.mask; c.far.layers.mask = L3; } c._mir = mir; }
        if (c.pose === 'photo' && !c.prop) c.group.children[0].add(c.prop = makePhone());
        if (c.prop) c.prop.visible = c.pose === 'photo' && dist < 30 && Math.abs(c.anim.speed) < 0.2;
      } else {
        if (!c.group.visible) continue;
        dist = cam.distanceTo(c.pos); isNear = dist < NEAR_DIST && c.hasNear && !(leadFar && c.spec.lead); every = dist > 75 ? 3 : dist > 38 ? 2 : 1;
        c.far.castShadow = dist < FAR_SHADOW_DIST;
      }
      let d = (c.heading - c.group.rotation.y) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2;
      // the lead turns at a rate a body can (his feet step round under him); everyone else follows their heading directly
      let turnBy = d * (1 - Math.exp(-dt * 12)); if (c.spec.lead) { const mx = (c.anim.aiming ? 7.5 : Math.abs(c.anim.speed) + Math.abs(c.anim.strafe) > 0.5 ? 7 : 5.5) * dt; turnBy = Math.max(-mx, Math.min(mx, turnBy)); }
      c.group.rotation.y += turnBy; c.anim.turn = turnBy / dt;
      if (c.near.visible !== isNear) { c.near.visible = isNear; c.far.visible = !isNear || !!c.shadowProxy; }
      if (c.shadowProxy) { const want = isNear ? shadowOnly : mats.far; if (c.far.material !== want) c.far.material = want; }
      // far away, a person is re-posed every second or third frame (staggered), with the time that has passed
      c._acc += dt;
      if (every > 1 && (frameNo + i) % every) continue;
      const p0 = c.anim.phase, adt = c._acc; c._acc = 0;
      animate(c, adt);
      if (c.held) c.held.visible = c.heldShown && !c.drawHide && c.anim.seatW < 0.5 && !c.stowed;   // whatever he holds is put away while both hands are on the wheel
      const hp = c.bones.hips.position, lying = 1 - Math.min(1, Math.max(0, (hp.y - 0.2) / 0.6));
      c.blob.position.x = hp.x; c.blob.position.z = hp.z * (1 - lying * 0.35); c.blob.scale.set(BLOB_W + lying * 0.5, 1, BLOB_D + lying * 1.5); c.blob.visible = api.contactShadows && dist < BLOB_DIST && c.state !== 'driving';
      if (c.anim.spd !== undefined && Math.abs(c.anim.vz) + Math.abs(c.anim.vx) > 0.6 && dist < 40) { // heel strikes
        for (let s = 0; s < 2; s++) { const f0 = p0 + s * 0.5, f1 = c.anim.phase + s * 0.5; if (Math.floor(f1) !== Math.floor(f0)) G.events?.emit('footstep', { pos: _v.copy(c.pos), wet: true, by: c }); }
      }
    }
  }

  // The screens' glow as a fill on everybody (mats.js: uChFill). Times Square only, at night (a little at dusk), fading
  // out away from the square; its colour is that of the pooled lights the nearest big screens throw. ?chfill=0: off.
  function updateFill(cam) {
    const lv = G.level, tod = G.tod && G.tod.name; let k = 0;
    if (fillOn && lv && (lv.id === 'times_square' || lv.districts?.[0] === 'times_square')) k = (tod === 'night' ? 1 : tod === 'dusk' ? 0.8 : 0) * (1 - THREE.MathUtils.smoothstep(Math.abs(cam.x), 60, 150)) * (1 - THREE.MathUtils.smoothstep(Math.abs(cam.z), 250, 320));
    if (k > 0 && frameNo % 12 === 1) {
      const ls = G.world && G.world.billboards && G.world.billboards.lights; let r = 0, g = 0, b = 0, w = 0;
      if (ls) for (const l of ls) { if (!l.on) continue; const q = 1 / (1 + cam.distanceToSquared(l.pos) / 1600); r += l.color.r * q; g += l.color.g * q; b += l.color.b * q; w += q; }
      if (w > 0) { const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / w || 1; _fillC.setRGB(0.5 + 0.5 * r / w / lum, 0.5 + 0.5 * g / w / lum, 0.5 + 0.5 * b / w / lum); }
    }
    _fillT.copy(_fillC).multiplyScalar(FILL * k); CH_FILL.value.lerp(_fillT, 0.08);
  }
  // a phone held up in both hands: dark, its screen (toward the holder) lit
  function makePhone() {
    if (!phoneGeo) {
      phoneGeo = new THREE.BoxGeometry(0.15, 0.074, 0.008); const col = new Float32Array(72).fill(0.012); for (let i = 60; i < 72; i += 3) { col[i] = 0.85; col[i + 1] = 0.95; col[i + 2] = 1.15; }
      phoneGeo.setAttribute('color', new THREE.BufferAttribute(col, 3)); phoneMat = new THREE.MeshBasicMaterial({ vertexColors: true }); phoneMat.name = 'ch_phone';
    }
    const m = new THREE.Mesh(phoneGeo, phoneMat); m.name = 'phone'; m.position.set(0, 1.5, 0.345); m.castShadow = false; if (LOD) m.layers.set(LEAD_LAYER); return m;
  }
  // side-on outlines for the HUD's weapon icons, drawn from the models themselves (the fist from the hand's own geometry)
  function outline(id) {
    if (id !== 'fists') return weaponOutline(id);
    const B = new Builder({}, 1.2); B.skinMul = true;
    buildHand(B, { side: -1, pose: 'fist', origin: [0, 0, 0], bone: 'x', color: 0xffffff, n: 10 });
    const g = B.build(['skin'], false).geometry, a = g.attributes.position, idx = g.index, out = [], n = idx ? idx.count : a.count;
    for (let i = 0; i < n; i++) { const k = idx ? idx.getX(i) : i; out.push(-a.getY(k), a.getZ(k)); }   // seen from the back of the hand: wrist to the left, knuckles to the right, thumb on top
    return out;
  }
  const api = {
    spawn, list, remove, update, contactShadows: useBlob, weaponIds: WEAPON_IDS, weaponOutline: outline,
    weaponModel: (id) => makeWeaponModel(id, mats),
    createFirstPersonRig: () => makeFirstPersonRig(G, mats, SPECS.player),
    // pedVariants: how many different pedestrians spawn('ped', { variant }) offers (the number wraps); pedUmbrellas: the
    // variants that walk under an open umbrella; pedSpecs: what each variant wears and carries (see specs.js)
    kinds: ['player', 'robber', 'cop', 'ped'], pedVariants: PED_BASE, pedUmbrellas: PED_UMBRELLAS, pedDry: PED_DRY, pedSpecs: PEDS, mats,
    lod: LOD, crowd: null,   // lod: pedestrians use the three detail levels; crowd: the far crowd's batch (crowd.js), once it exists
  };
  return api;
}
