// characters: people (the lead, the robber, officers, pedestrians, a cameo), what they hold and carry, and their
// animation. Interface: docs/CONTRACT.md section 5.
// The lead is the MakeHuman character driven by his rig (lead_model.js). Nearby pedestrians use skinned painted
// meshes with cloth highlights. The far crowd shares baked geometry (crowd.js).
import * as THREE from 'three';
import { makeRig, BONE_INDEX } from './rig.js';
import { gunMatrixForHand } from './hand.js';
import { HOLDS, makeWeaponModel, weaponOutline, WEAPON_IDS } from './weapons_geo.js';
import { CH_FILL } from './mats.js';
import { PED_UMBRELLAS, PED_BASE, PED_DRY } from './specs.js';
import { RETRO, COPS, RPEDS } from './retro/specs.js';
import { makeFarCrowd, WALK_FRAMES, FRAME_STAND, FRAME_SIT } from './crowd.js';
import { animate, makeAnimState } from './anim.js';
import { makeFirstPersonRig } from './fprig.js';
import { fingerQuats, fingerBoneName } from './fingers.js';
import { buildPerson, mitten, QUALITY } from './retro/body.js';
import { buildJacket, buildSack, buildGpuBoxes } from './retro/props.js';
import { retroMaterial } from './retro/mat.js';
import { retroArm } from './retro/fparms.js';
import { RB } from './retro/build.js';
import { Atlas } from './retro/atlas.js';
import { loadCast, applyRest } from './cast.js';
import { animateNpc, makeStyle } from './npc_anim.js';
import { loadPs2, bakeFingers, ps2Arm } from './ps2.js';
import { loadLead, makeLead, leadArm, leadTris } from './lead_model.js';

// Pedestrians have two levels of detail (?pedlod=0: everybody on the full mesh, the way before run 2):
//   within NEAR_OUT m the body of 8,000 triangles; from there to FAR_IN m the one of 2,300 (cast.js), casting a shadow to MID_SHADOW m and
//                     reflected in the wet road to MID_MIRROR m, re-posed less often with distance
//   to FAR_OUT m      an instance of the far crowd (crowd.js): a baked pose in flat colours, no skeleton in the scene
// and nobody outside the camera's view is posed or drawn at all.
const NEAR_IN = 12, NEAR_OUT = 14, FAR_IN = 46, FAR_BACK = 41, FAR_OUT = 250, MID_SHADOW = 22, MID_MIRROR = 26, FILL = 2.1, FAR_SHADOW_DIST = 44, BLOB_DIST = 34, BLOB_W = 1.0, BLOB_D = 0.78, MIRROR_LAYER = 3;
const PHONE_IN_HAND = [0.03, -0.09, 0.02], PHONE_TURN = [0, 1.4, 1.5];   // a phone in the right palm (a design fit, seen in the pictures)
const hash1 = (n) => { const x = Math.sin(n * 12.9898 + 4.1) * 43758.5453; return x - Math.floor(x); };
const IDENT = new THREE.Matrix4();

export async function create(G) {
  if (G.params && G.params.chars === 'hd') { const hd = await import('./hd.js'); return hd.create(G); }
  const cache = new Map(), list = [], _v = new THREE.Vector3(), HAND_M = gunMatrixForHand(), rng = G.rng.fork('characters');
  let frameNo = 0, serial = 0, crowd = null, phoneGeo = null, phoneMat = null;
  G.camera.layers.enable(MIRROR_LAYER);
  const LOD = !(G.params && G.params.pedlod === '0'), fillOn = !(G.params && G.params.chfill === '0');
  const frustum = new THREE.Frustum(), _pm = new THREE.Matrix4(), _sph = new THREE.Sphere(new THREE.Vector3(), 2.2), _fillT = new THREE.Color(), _fillC = new THREE.Color(0.92, 0.98, 1.12);
  // the guns are the same models as before, in a plainer finish
  const M = (o, n) => { const m = new THREE.MeshStandardMaterial(o); m.name = n; return m; };
  const mats = { gunPoly: M({ color: 0x18191b, roughness: 0.7, metalness: 0.1 }, 'ch_gun_frame'), gunSteel: M({ color: 0x232528, roughness: 0.45, metalness: 0.7 }, 'ch_gun_slide') };
  const farMat = retroMaterial(null, { name: 'ch_retro_far' }); mats.far = farMat;
  // the characters built in Blender (tools/blender/), unless ?chars=retro asks for the code-built ones of wave 2
  // The pedestrians and the officers are the MakeHuman people of cast.js; ?chars=ps2 or retro brings back the ones before them.
  const chars = G.params?.chars, cast = chars === 'ps2' || chars === 'retro' ? null : await loadCast();
  const ps2 = chars === 'retro' ? new Map() : await loadPs2(cast ? (k) => !/^(ped|cop)/.test(k) : undefined);
  if (cast && G.renderer?.initTexture) for (const b of Object.values(cast.bodies)) { G.renderer.initTexture(b.mat.map); G.renderer.initTexture(b.mat.normalMap); }   // (now, not on first sight)
  const PS2KEY = { player: 'kofi' };
  // the lead (lead_model.js), unless ?leads=ps2 (or ?chars=retro) asks for the retro one. Without his model the game still
  // runs, with the retro lead, and says why.
  const lead = G.params && (G.params.leads === 'ps2' || G.params.chars === 'retro') ? null : await loadLead().catch((e) => { console.error('[characters] ' + e.message); return null; });
  const heroOf = (kind) => (kind === 'player' ? lead : null);

  // one geometry, one painted atlas and one material per person (per pedestrian variant), made on first use
  function model(key, spec, quality, tex) {
    let m = cache.get(key);
    const p = !m && ps2.get(PS2KEY[key] || key);
    if (p) {   // Blender-built: everybody's hands but the lead's are posed once (the lead's fingers animate)
      const geo = spec.lead ? p.geometry : bakeFingers(p.geometry, spec.handL || 'relaxed', spec.handR || 'relaxed');
      m = { geometry: geo, tris: p.tris, texture: p.texture, mat: retroMaterial(p.texture, { name: 'ch_ps2_' + key, crisp: false }), spec, ps2: true }; cache.set(key, m);
    }
    if (!m) { const b = buildPerson(spec, { quality, tex }), t = b.atlas.texture(); m = { geometry: b.geometry, tris: b.tris, texture: t, mat: retroMaterial(t, { name: 'ch_retro_' + key }), spec }; cache.set(key, m); }
    return m;
  }
  function specOf(kind, variant) {
    if (kind === 'cop') { const v = ((variant | 0) % COPS.length + COPS.length) % COPS.length; return { spec: COPS[v], key: 'cop' + v, q: 'hero', tex: 256 }; }
    if (RETRO[kind]) return { spec: RETRO[kind], key: kind, q: kind === 'player' ? 'lead' : 'hero', tex: 256 };
    return { spec: RPEDS[variant], key: 'ped' + variant, q: 'ped', tex: 128 };
  }
  // carried props and the jacket, made once and shared
  const shared = {};
  function propMesh(name, side) {
    const k = name + side; let s = shared[k];
    if (!s) { const b = name === 'sack' ? buildSack(side) : buildGpuBoxes(side), tex = b.texture || b.atlas.texture(); s = shared[k] = { geometry: b.geometry, mat: retroMaterial(tex, { name: 'ch_prop_' + name }), tris: b.tris }; }
    const m = new THREE.Mesh(s.geometry, s.mat); m.name = 'prop_' + name; m.castShadow = true; m.receiveShadow = true; m.userData.tris = s.tris; return m;
  }
  function jacketGeo(spec) {
    const pj = ps2.get('kofi_jacket');
    if (!shared.jacket && pj) shared.jacket = { geometry: pj.geometry, mat: retroMaterial(pj.texture, { name: 'ch_ps2_jacket', crisp: false }), tris: pj.tris };
    if (!shared.jacket) { const b = buildJacket(spec); shared.jacket = { geometry: b.geometry, mat: retroMaterial(b.atlas.texture(), { name: 'ch_jacket' }), tris: b.tris }; } return shared.jacket; }

  // soft contact shadow under each person (as before; ?chblob=0 turns it off)
  const useBlob = !(G.params && G.params.chblob === '0');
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
    const isPed = !RETRO[kind] && kind !== 'cop';
    const variant = isPed ? (((o.variant ?? rng.int(0, PED_BASE - 1)) % RPEDS.length) + RPEDS.length) % RPEDS.length : (o.variant ?? 0);
    const so = specOf(isPed ? 'ped' : kind, variant), spec = so.spec, body = !cast ? null : isPed ? cast.get(variant) : kind === 'cop' ? cast.get(((variant % COPS.length) + COPS.length) % COPS.length, true) : null, mdl = body ? { geometry: body.mid, mat: body.mat, tris: body.tris.near } : model(so.key, spec, so.q, so.tex);
    const group = new THREE.Group(); group.name = 'character_' + kind;
    const lodPed = isPed && LOD, sn = serial++, sY = spec.build.height * (lodPed ? 0.965 + 0.07 * hash1(sn) : 1), sXZ = sY * (lodPed ? 0.95 + 0.1 * hash1(sn + 0.5) : 1);
    const mdlG = new THREE.Group(); mdlG.scale.set(sXZ, sY, sXZ); group.add(mdlG);
    const rig = makeRig(!body); mdlG.add(rig.root); if (body) applyRest(rig, body.rest);
    const HR = heroOf(kind);
    let mesh = null;
    if (!HR) { mesh = new THREE.SkinnedMesh(mdl.geometry, mdl.mat); mesh.name = 'body'; mesh.bind(rig.skeleton, IDENT); mesh.castShadow = true; mesh.receiveShadow = true; mdlG.add(mesh); }
    const blob = makeBlob(); blob.visible = false; if (api.contactShadows) group.add(blob);
    const x = o.x ?? 0, z = o.z ?? 0;
    group.position.set(x, o.y ?? (G.groundY ? G.groundY(x, z) : 0), z);
    group.rotation.y = o.heading ?? 0;
    const held = {}, props = {};
    // what a bone carries hangs from the lead's model when he has one (lead_model.js mount), else from the rig
    const mount = (name) => (c.hero ? c.hero.mount(name) : rig.bones[name]);
    const c = {
      kind, variant, group, pos: group.position, heading: o.heading ?? 0, height: 1.8 * sY, lodPed, scaleY: sY, scaleXZ: sXZ, pose: null, _far: false, radius: 0.35,
      state: 'normal', oneHanded: !!(spec.carry && spec.carry.side === 'L'), bones: rig.bones, boneList: rig.list, anim: makeAnimState(list.length * 1.618 + (isPed ? variant : 0)), slide: null, held: null, hold: HOLDS.fists, weaponId: 'fists', heldShown: true,
      near: mesh, far: mesh, farGeometry: mdl.geometry, mesh, blob, tris: { near: mdl.tris, far: body ? body.tris.mid : mdl.tris }, skeleton: rig.skeleton, hasNear: true, spec, retro: true,
      umbrella: spec.carry && spec.carry.type === 'umbrella_open' ? (spec.carry.side === 'R' ? -1 : 1) : 0, jacket: false,
      setMotion(m) { const a = c.anim; if (m.speed !== undefined) a.speed = m.speed; if (m.strafe !== undefined) a.strafe = m.strafe; if (m.aiming !== undefined) a.aiming = !!m.aiming; if (m.pitch !== undefined) a.pitch = m.pitch; if (m.crouch !== undefined) a.crouch = m.crouch === true ? 1 : Number(m.crouch) || 0; },
      play(name, from) {
        const a = c.anim;
        if (name === 'shoot') { a.shootT = 0; a.aimHold = Math.max(a.aimHold, 0.7); a.handsUp = false; }
        else if (name === 'hit') {
          a.hitT = 0; a.hitX = 0; a.hitZ = 1;
          const fp = from && (from.pos || (from.char && from.char.pos) || from);
          if (fp && fp.x !== undefined && fp.z !== undefined) { const ang = Math.atan2(fp.x - group.position.x, fp.z - group.position.z) - group.rotation.y; a.hitX = Math.sin(ang); a.hitZ = Math.cos(ang); }
        }
        else if (name === 'die') { if (a.dieT < 0) { a.dieT = 0; a.settled = false; a.prone = a.hitT < 2 && a.hitZ < -0.35; } c.state = 'dead'; }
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
        const mz = c.held && c.hold.muzzle, src = mz ? c.held : mount('handR');
        src.updateWorldMatrix(true, false);
        return mz ? out.set(mz[0], mz[1], mz[2]).applyMatrix4(src.matrixWorld) : out.set(0, -0.1, 0).applyMatrix4(src.matrixWorld);
      },
      setWeapon(id) {
        if (!HOLDS[id]) return;
        for (const k in held) held[k].visible = false;
        c.weaponId = id; c.hold = HOLDS[id]; c.heldShown = true;
        let m = held[id];
        if (!m && id !== 'fists') { m = makeWeaponModel(id, mats); if (m) { m.matrix.copy(HAND_M); m.matrixAutoUpdate = false; mount('handR').add(m); held[id] = m; } }
        if (m) m.visible = c.anim.lastWeapon === undefined;
        c.held = m || null; c.slide = m ? m.userData.slide || null : null;
      },
      // a pedestrian becomes another variant (the same person without the umbrella, when the rain has stopped)
      setVariant(v) {
        v = ((v % RPEDS.length) + RPEDS.length) % RPEDS.length; if (!isPed || v === c.variant) return;
        const sp = RPEDS[v], k = sp.build.height / c.spec.build.height; c.variant = v; c.spec = sp;
        if (c.cast) { const b2 = cast.get(v); if (b2.rest !== c.cast.rest) applyRest(rig, b2.rest); wear(c, b2); }
        else { const m2 = model('ped' + v, sp, 'ped', 128); mesh.geometry = c.farGeometry = m2.geometry; mesh.material = m2.mat; c.tris.near = c.tris.far = m2.tris; }
        c.umbrella = sp.carry && sp.carry.type === 'umbrella_open' ? (sp.carry.side === 'R' ? -1 : 1) : 0; c.oneHanded = !!(sp.carry && sp.carry.side === 'L');
        mdlG.scale.multiplyScalar(k); c.scaleY *= k; c.scaleXZ *= k; c.height = 1.8 * c.scaleY; c._fg = -1;
      },
      // the lead's black leather jacket, on or off (the wave 3 mission ends with it being handed over)
      setJacket(on) {
        on = !!on; if (on === c.jacket) return; c.jacket = on;
        if (c.hero) { c.hero.setJacket(on); c.tris.near = c.hero.trisAt(0); if (c.kind === 'player') api.leadJacket = on; return; }
        if (on && !c.jacketMesh) { const j = jacketGeo(RETRO.player); const jm = c.jacketMesh = new THREE.SkinnedMesh(j.geometry, j.mat); jm.name = 'jacket'; jm.bind(rig.skeleton, IDENT); jm.castShadow = true; jm.receiveShadow = true; mdlG.add(jm); c.tris.jacket = j.tris; }
        if (c.jacketMesh) c.jacketMesh.visible = on;
        if (c.kind === 'player') api.leadJacket = on;
      },
      // something carried in a hand: 'sack' or 'gpu_boxes' (one at a time per hand; null or false puts it down)
      setProp(name, on = true, side = 'L') {
        const s = side === 'R' ? -1 : 1;
        for (const k in props) if (props[k].userData.side === s && (k !== name || !on)) props[k].visible = false;
        if (!name || !on) return;
        let m = props[name];
        if (!m && name === 'gpu_boxes') {   // the boxes are carried in front of the belly in both arms
          const inner = propMesh(name, 1); inner.position.set(-0.15, 0.225, 0);
          m = props[name] = new THREE.Group(); m.name = 'prop_gpu_boxes_carry'; m.add(inner); m.position.set(0.055, -0.23, 0.235); m.rotation.y = Math.PI / 2; m.userData.side = 0; m.userData.tris = inner.userData.tris; m.geometry = inner.geometry;
          mount('spine3').add(m);
          for (const k in props) if (k !== name) props[k].visible = false;
        }
        if (!m) { m = props[name] = propMesh(name, s); m.userData.side = s; mount('hand' + (s > 0 ? 'L' : 'R')).add(m); }
        m.visible = true; c.prop2 = name;
      },
      props,
      head(out) { const h = mount('head'); h.updateWorldMatrix(true, false); return out.set(0, 0.09, 0.03).applyMatrix4(h.matrixWorld); },
      get hasGun() { return !!c.hold.firearm; },
      set hasGun(v) { if (!!v !== !!c.hold.firearm) c.setWeapon(v ? 'pistol' : 'fists'); },
    };
    c._acc = 0; if (body) wear(c, body);
    if (HR) { c.hero = makeLead(HR, rig, group, sY); c.mesh = c.near = c.far = c.hero.meshes.lead_body; c.tris = { near: c.hero.tris(), mid: c.hero.tris(), far: c.hero.tris() }; c.retro = false;
      // build every shader he will need now, not mid-game on first sight
      if (G.renderer?.compile) { const vis = []; mdlG.traverse((o) => { vis.push([o, o.visible]); o.visible = true; }); try { G.renderer.compile(group, G.camera, G.scene); } catch (e) { /* not fatal */ } for (const [o, v] of vis) o.visible = v; } }
    if (spec.gun) c.setWeapon('pistol');
    if (spec.prop) c.setProp(spec.prop, true, spec.carry?.side || 'L');
    if (spec.lead) { // finger bones and the poses they move between (the mittens are skinned to the middle finger and thumb)
      const F = c.fingers = { L: [], R: [], q: {} };
      for (const n of ['L', 'R']) for (let i = 0; i < 5; i++) for (let k = 0; k < 3; k++) F[n].push(rig.bones[fingerBoneName(n, i, k)]);
      for (const name of ['relaxed', 'grip', 'support', 'wheel', 'open', 'fist']) F.q[name] = { L: fingerQuats(name, 1), R: fingerQuats(name, -1) };
    }
    G.scene.add(group);
    list.push(c);
    G.collision?.addTarget?.({ tag: 'character', ref: c, shape: () => (c._removed || c.state === 'hidden' || c.state === 'dead' ? null : { x: c.pos.x, z: c.pos.z, r: c.radius, y0: c.pos.y, y1: c.pos.y + c.height }) });
    (c.cast ? animateNpc : animate)(c, 0.0001);
    return c;
  }
  // which of the body's two meshes is drawn
  function detail(c, dist) {
    c.camDist = dist; const close = dist < (c._closeUp ? NEAR_OUT : NEAR_IN);
    if (close !== !!c._closeUp) { c._closeUp = close; c.mesh.geometry = close ? c.cast.near : c.cast.mid; }
  }
  // a pedestrian puts on a body (cast.js): its mesh, how that person moves, and the hand that carries something
  function wear(c, body) {
    const w = body.who, carry = c.spec.carry; let k = 0;
    c.cast = body; c.farGeometry = body.mid; c.mesh.material = body.mat; c.mesh.geometry = c._closeUp ? body.near : body.mid; c.tris.near = body.tris.near; c.tris.far = body.tris.mid;
    c.style = makeStyle(() => hash1(w.i * 7.31 + 0.77 * ++k), { old: w.old, female: w.fem, bulky: w.bulky });
    c.carrySide = carry && carry.type !== 'umbrella_open' ? (carry.side === 'R' ? -1 : 1) : 0;
  }
  function remove(c) { const i = list.indexOf(c); if (i >= 0) list.splice(i, 1); c._removed = true; G.scene.remove(c.group); }

  function update(dt) {
    if (!(dt > 0)) return;
    const cam = G.camera.position;
    G.camera.updateMatrixWorld();   // (the game has just moved it: cull the crowd against this frame's view)
    frameNo++;
    if (LOD) {
      if (!crowd) { const mq = spawn('ped', { variant: 0 }); remove(mq); mq.scaleY = 1; crowd = api.crowd = makeFarCrowd(G, farMat, mq); }
      crowd.update();
      frustum.setFromProjectionMatrix(_pm.multiplyMatrices(G.camera.projectionMatrix, G.camera.matrixWorldInverse));
    }
    updateFill(cam);
    for (let i = 0; i < list.length; i++) {
      const c = list[i];
      let dist, every;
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
        const vis = inView && dist < (dead ? 140 : FAR_OUT);
        if (c.group.visible !== vis) { c.group.visible = vis; if (vis) c.group.rotation.y = c.heading; }
        if (!vis) { c._acc = Math.min(0.1, c._acc + dt); continue; }
        every = dist > 30 ? 3 : dist > 16 ? 2 : 1;
        if (c.anim.speed === 0 && c.anim.spdS < 0.05 && c.anim.hitT > 1 && !dead) every = c.act ? (dist < 12 ? 1 : 2) : dist < 8 ? 2 : 4;
        if (c.cast) {
          detail(c, dist);
          const call = c.act === 'phone' && dist < 30; if (call && !c.phone) { c.phone = makePhone(); c.phone.scale.setScalar(0.92); c.phone.position.set(...PHONE_IN_HAND); c.phone.rotation.set(...PHONE_TURN); c.bones.handR.add(c.phone); } if (c.phone) c.phone.visible = call;
        }
        c.mesh.castShadow = dist < MID_SHADOW;
        // beyond MID_MIRROR m a pedestrian is on a layer only the main camera draws: the road's mirror leaves them out
        const mir = dist < MID_MIRROR; if (c._mir !== mir) { c.mesh.layers.set(mir ? 0 : MIRROR_LAYER); c._mir = mir; }
        if (c.pose === 'photo' && !c.prop) c.group.children[0].add(c.prop = makePhone());
        if (c.prop) c.prop.visible = c.pose === 'photo' && dist < 30 && Math.abs(c.anim.speed) < 0.2;
      } else {
        if (!c.group.visible) continue;
        dist = cam.distanceTo(c.pos); every = dist > 75 ? 3 : dist > 38 ? 2 : 1;
        if (c.cast) detail(c, dist);
        const sh = dist < FAR_SHADOW_DIST;
        if (c.hero) { if (c._sh !== sh) { c.hero.setShadow(sh); c._sh = sh; } } else c.mesh.castShadow = sh;
      }
      let d = (c.heading - c.group.rotation.y) % (Math.PI * 2); if (d > Math.PI) d -= Math.PI * 2; if (d < -Math.PI) d += Math.PI * 2;
      let turnBy = d * (1 - Math.exp(-dt * (c.spec.lead ? 19 : 12))); if (c.spec.lead) { const mx = (c.anim.aiming ? 7.5 : Math.abs(c.anim.speed) + Math.abs(c.anim.strafe) > 0.5 ? 7 : 5.5) * dt; turnBy = Math.max(-mx, Math.min(mx, turnBy)); }
      c.group.rotation.y += turnBy; c.anim.turn = turnBy / dt;
      c._acc += dt;
      if (every > 1 && (frameNo + i) % every) continue;
      const p0 = c.anim.phase, adt = c._acc; c._acc = 0;
      (c.cast ? animateNpc : animate)(c, adt);
      if (c.hero) c.hero.update(adt, cam, dist);
      if (c.prop2 === 'gpu_boxes' && c.props.gpu_boxes?.visible && c.state === 'normal') carryPose(c);
      if (c.held) c.held.visible = c.heldShown && !c.drawHide && c.anim.seatW < 0.5 && !c.stowed;
      const hp = c.bones.hips.position, lying = 1 - Math.min(1, Math.max(0, (hp.y - 0.2) / 0.6));
      c.blob.position.x = hp.x; c.blob.position.z = hp.z * (1 - lying * 0.35); c.blob.scale.set(BLOB_W + lying * 0.5, 1, BLOB_D + lying * 1.5); c.blob.visible = api.contactShadows && dist < BLOB_DIST && c.state !== 'driving';
      if (!c.jump && c.state === 'normal' && c.anim.spd !== undefined && Math.abs(c.anim.vz) + Math.abs(c.anim.vx) > 0.6 && dist < 40) {
        for (let s = 0; s < 2; s++) { const f0 = p0 + s * 0.5, f1 = c.anim.phase + s * 0.5; if (Math.floor(f1) !== Math.floor(f0)) G.events?.emit('footstep', { pos: _v.copy(c.pos), wet: true, by: c, run: c.anim.spdS > 5 }); }
      }
    }
  }
  // both arms round the box stack: upper arms forward and in, forearms raised under it (the right arm is left to
  // the gun while he aims)
  const _cq = new THREE.Quaternion(), _ce = new THREE.Euler();
  function carryPose(c) {
    const b = c.bones, aim = c.anim.aiming || c.anim.aimHold > 0;
    for (const [n, sg] of [['L', 1], ['R', -1]]) {
      if (aim && n === 'R') continue;
      b['upperarm' + n].quaternion.slerp(_cq.setFromEuler(_ce.set(-0.5, 0, -sg * 0.12)), 0.9);
      b['forearm' + n].quaternion.slerp(_cq.setFromEuler(_ce.set(-1.05, 0, sg * 0.35)), 0.9);
      b['hand' + n].quaternion.slerp(_cq.setFromEuler(_ce.set(0, 0, sg * 0.3)), 0.9);
    }
  }
  // the screens' glow as a fill on everybody (Times Square at night; see mats.js uChFill). ?chfill=0: off.
  function updateFill(cam) {
    const lv = G.level, tod = G.tod && G.tod.name; let k = 0;
    if (fillOn && lv && (lv.id === 'times_square' || lv.districts?.[0] === 'times_square')) k = (tod === 'night' ? 1 : tod === 'dusk' ? 0.8 : 0) * (1 - THREE.MathUtils.smoothstep(Math.abs(cam.x), 60, 150)) * (1 - THREE.MathUtils.smoothstep(Math.abs(cam.z), 250, 320));
    // Sky and storefront bounce still reach the actor outside the billboard canyon.
    if (fillOn && lv?.todLevel === 'times_square') k = Math.max(k, tod === 'night' ? 0.32 : tod === 'sunset' ? 0.14 : 0);
    if (k > 0 && frameNo % 12 === 1) {
      const ls = G.world && G.world.billboards && G.world.billboards.lights; let r = 0, g = 0, b = 0, w = 0;
      if (ls) for (const l of ls) { if (!l.on) continue; const q = 1 / (1 + cam.distanceToSquared(l.pos) / 1600); r += l.color.r * q; g += l.color.g * q; b += l.color.b * q; w += q; }
      if (w > 0) { const lum = (0.2126 * r + 0.7152 * g + 0.0722 * b) / w || 1; _fillC.setRGB(0.5 + 0.5 * r / w / lum, 0.5 + 0.5 * g / w / lum, 0.5 + 0.5 * b / w / lum); }
    }
    _fillT.copy(_fillC).multiplyScalar(FILL * k); CH_FILL.value.lerp(_fillT, frameNo === 1 ? 1 : 1 - Math.exp(-5 * G.time.dt));
  }
  function makePhone() {
    if (!phoneGeo) {
      phoneGeo = new THREE.BoxGeometry(0.15, 0.074, 0.008); const col = new Float32Array(72).fill(0.012); for (let i = 60; i < 72; i += 3) { col[i] = 0.85; col[i + 1] = 0.95; col[i + 2] = 1.15; }
      phoneGeo.setAttribute('color', new THREE.BufferAttribute(col, 3)); phoneMat = new THREE.MeshBasicMaterial({ vertexColors: true }); phoneMat.name = 'ch_phone';
    }
    const m = new THREE.Mesh(phoneGeo, phoneMat); m.name = 'phone'; m.position.set(0, 1.5, 0.345); m.castShadow = false; if (LOD) m.layers.set(MIRROR_LAYER); return m;
  }
  // side-on outlines for the HUD's weapon icons; the fist from the mitten itself
  function outline(id) {
    if (id !== 'fists') return weaponOutline(id);
    const A = new Atlas(64), B = new RB({ x: 0 });
    mitten(B, A, { side: -1, pose: 'fist', origin: [0, 0, 0], bone: 'x', color: [1, 1, 1], Q: QUALITY.lead });
    const g = B.build(false).geometry, a = g.attributes.position, idx = g.index, out = [];
    for (let i = 0; i < idx.count; i++) { const k = idx.getX(i); out.push(-a.getY(k), a.getZ(k)); }
    return out;
  }
  // first-person arms: cut from the lead's model (lead_model.js leadArm), else from the Blender-built retro lead
  function fpArm(side, dir, pose, jacket) {
    if (lead) return leadArm(lead, makeRig, fingerQuats, side, dir, pose, jacket);
    const k = ps2.get('kofi');
    if (!k) return retroArm(RETRO.player, side, dir, pose, jacket);
    const body = model('player', RETRO.player, 'lead', 256), arm = ps2Arm(k.geometry, side, dir, pose, body.mat, 'fp_arm');
    const jk = jacket && ps2.get('kofi_jacket');
    if (!jk) return arm;
    const g = new THREE.Group(); g.name = 'fp_arm_jacket'; g.add(arm, ps2Arm(jk.geometry, side, dir, pose, jacketGeo(RETRO.player).mat, 'fp_sleeve'));
    g.userData.tris = arm.userData.tris + g.children[1].userData.tris; return g;
  }
  const api = {
    spawn, list, remove, update, contactShadows: useBlob, weaponIds: WEAPON_IDS, weaponOutline: outline,
    weaponModel: (id) => makeWeaponModel(id, mats),
    createFirstPersonRig: () => makeFirstPersonRig(G, mats, RETRO.player, { arm: (side, dir, pose, jacket) => fpArm(side, dir, pose || (side < 0 ? 'grip' : 'support'), jacket), jacket: () => !!api.leadJacket }),
    legacyJacket: () => jacketGeo(RETRO.player),
    kinds: ['player', 'robber', 'cop', 'ped'], pedVariants: PED_BASE, pedUmbrellas: PED_UMBRELLAS, pedDry: PED_DRY, pedSpecs: RPEDS, mats, cast,
    lod: LOD, crowd: null, retro: true, leadJacket: false, ps2: [...ps2.keys()], heroes: lead ? ['lead'] : [],
    // triangles of one character of each kind (for the tools)
    heroJacketTris: () => 0,   // (the lead's jacket is part of his model)
    trisOf: (kind, variant = 0) => { if (heroOf(kind)) return leadTris(heroOf(kind)); if (cast && kind !== 'cop' && !RETRO[kind]) return cast.get(variant).tris.near; const so = specOf(RETRO[kind] || kind === 'cop' ? kind : 'ped', variant); return model(so.key, so.spec, so.q, so.tex).tris; },
  };
  return api;
}
