// vehicles module: car models, lamps and driving physics (docs/CONTRACT.md section 5).
//   create(G) -> { types, spawn(type, { x, z, heading, color, parked }), list, remove(v), update(dt) }
// Parked cars are drawn from instanced batches (one per type and level of detail) and are not
// simulated until something hits them; driven cars own their meshes, lamps and light handles.
import * as THREE from 'three';
import { SPECS, TYPES, COLORS } from './specs.js';
import { buildCar as buildPlain } from './details.js';
import { buildSupercar } from './supercar.js';
import { buildSupercarV2 } from './supercar_v2.js';
import { SUPERCAR_V2 } from './specs_v2.js';
import { Geo, xf } from './body.js';
import { makeMaterials, LAMP_OFF } from './materials.js';
import { Vehicle } from './vehicle.js';
import { createProbe } from './probe.js';
import { stepVehicle, collidePair, H_STEP, crashDamage } from './physics.js';
import { installCrash } from './crash.js';
import { loadMeshy, meshyModel, meshySpec, meshyLod, MESHY_CARS } from './meshy.js';
import { loadAuthored, authoredCars, authoredSize } from './authored.js';

// Default physics backend for ordinary browser play; captures, showcases and tests (G.testMode)
// stay 'legacy' unless ?physics=jolt is set, and ?physics=legacy always rolls back without loading Jolt.
const DEFAULT_PLAY_BACKEND = 'jolt';
const buildCar = (spec, lvl) => (spec.style === 'supercar' ? (spec.v2 ? buildSupercarV2 : buildSupercar)(spec, lvl) : buildPlain(spec, lvl));
// ?car=v2 drives the wave 4/5 rebuild of the supercar instead of the design the level ships with (kept, not lost)
const SUPERCAR_V1 = SPECS.supercar;
const DYN_SLOTS = ['paint', 'glass', 'clear', 'badge', 'hot', 'trim', 'carbon', 'roof', 'tint', 'matte', 'metal', 'plate', 'plate_r', 'decal', 'lamp_head', 'lamp_drl', 'lamp_tail', 'lamp_brake', 'lamp_rev', 'lamp_ind', 'lamp_plate', 'lb_red', 'lb_blue', 'lb_red2', 'lb_blue2', 'lb_white', 'taxi_sign', 'glow', 'lens'];
const INST_SLOTS = ['paint', 'glass', 'tint', 'trim', 'matte', 'metal', 'plate', 'decal', 'lampsOff', 'badge', 'clear'];
const HI_RANGE = 20, MID_RANGE = 66, PARK_FAR = 240; // metres: parked cars nearer than these use the detailed / middle model

// Merge a built car (and its four wheels) into one geometry with a material group per slot.
function mergeCar(car, slots, instanced) {
  const by = new Map();
  const get = (slot) => { let g = by.get(slot); if (!g) { g = new Geo(); by.set(slot, g); } return g; };
  for (const [full, geo] of car.parts.map) {
    const name = full.replace(/^d[LR]:/, '');   // (a door's parts are part of the car here)
    put(name, geo);
  }
  // (parts that are their own group on a driven car, the supercar's engine and wing, are part of the car here too)
  for (const ex of car.extras || []) for (const [name, geo] of ex.parts.map) put(name, geo);
  function put(name, geo) {
    if (instanced && name === 'plate_r') get('plate').merge(geo);
    else if (instanced && name === 'lens') get('lampsOff').merge(geo);
    else if (instanced && name === 'roof') get('trim').merge(geo);
    else if (instanced && name === 'carbon') get('matte').merge(geo, null, [0.035, 0.035, 0.04]);   // (parked cars: satin black, so it never mirrors the screens)
    else if (instanced && LAMP_OFF[name]) get('lampsOff').merge(geo, null, LAMP_OFF[name]);
    else get(slots.includes(name) ? name : 'matte').merge(geo);
  }
  for (const a of car.anchors.wheels) {
    const m = xf(a.x, a.r || car.spec.wr, a.z, 0, a.x < 0 ? Math.PI : 0, 0), w = (!a.front && car.wheelR) || car.wheel;
    if (w.parts) { for (const p of w.parts) get(slots.includes(p.slot) ? p.slot : 'matte').merge(p.geo, m); continue; }   // (a Blender-built wheel: authored.js)
    get('matte').merge(w.tyre, m); get('metal').merge(w.rim, m); if (w.fixed) get('paint').merge(w.fixed, m);
  }
  for (const plate of [by.get('plate'), by.get('plate_r')]) {
    if (plate) for (let i = 0; i < plate.uv.length; i += 2) { plate.uv[i] = plate.uv[i] / 8; plate.uv[i + 1] = 7 / 8 + plate.uv[i + 1] / 8; }
  }
  const all = new Geo(), groups = [], used = [];
  for (const slot of slots) { const g = by.get(slot); if (!g || !g.idx.length) continue; groups.push([all.idx.length, g.idx.length, used.length]); used.push(slot); all.merge(g); }
  const geometry = all.build();
  for (const [s, c, mi] of groups) geometry.addGroup(s, c, mi);
  return { geometry, slots: used, tris: all.tris, deepGlass: car.spec.style === 'supercar' };
}

export async function create(G, opts = {}) {
  const mats = makeMaterials(G);
  // The type 'supercar' the levels park by the player is the Orsini Furia (built in code), or with ?car=v2 its rebuild.
  // The loader for imported car models (meshy.js) stays, but this edition ships none.
  const want = G.params?.car;
  const meshy = new Map();
  // the types modelled in Blender (authored.js): their size comes from the model, before any car of theirs exists
  const authored = await loadAuthored(TYPES);
  for (const [type, A] of Object.entries(authored)) Object.assign(SPECS[type], authoredSize(A));
  for (const [key, m] of meshy) { SPECS[key] = meshySpec(m); m.spec = SPECS[key]; }
  const hero = SPECS[want]?.meshy ? want : null;
  SPECS.supercar = want === 'v2' ? { ...SUPERCAR_V2, v2: true } : hero ? { ...SPECS[hero], type: 'supercar' } : SUPERCAR_V1;
  const list = [];
  const models = new Map(), batches = new Map();
  const sys = {
    G, mats, list, plateRng: G.rng.fork('veh-plate-pick'), aoGeometry: new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2),
    groundY: opts.groundY || ((x, z) => G.groundY(x, z)),
    bounds: opts.bounds !== undefined ? opts.bounds : G.level.playable,
    model(type) {
      let m = models.get(type);
      if (m) return m;
      if (SPECS[type]?.meshy) { m = { ...meshy.get(SPECS[type].meshy), spec: SPECS[type] }; models.set(type, m); return m; }
      const t0 = performance.now();
      const spec = SPECS[type], [hi, mid, lo] = authored[type] ? authoredCars(authored[type], spec) : [buildCar(spec, 2), buildCar(spec, 1), buildCar(spec, 0)];
      const t1 = performance.now();
      // The detailed model with its doors shut is one geometry per material, doors included. The same car with the two
      // front doors as separate pieces (so they can swing) is built the first time a door of that type opens: split().
      const hiParts = {}; let hiTris = 0; const groups = new Map();
      for (const [full, geo] of hi.parts.map) { if (!geo.idx.length) continue; const name = full.replace(/^d[LR]:/, ''); if (!groups.has(name)) groups.set(name, []); groups.get(name).push([full, geo]); }
      for (const [name, parts] of groups) {
        let g = parts[0][1]; if (parts.length > 1) { g = new Geo(); for (const [, p] of parts) g.merge(p); }
        hiParts[name] = g.build(); hiTris += g.tris;
      }
      let split = null;
      const getSplit = () => {
        if (split) return split;
        split = { body: {}, L: {}, R: {} };
        for (const [name, parts] of groups) {
          if (parts.length === 1 && parts[0][0] === name) continue;   // nothing of this material is on a door
          for (const [full, geo] of parts) { const d = full.startsWith('dL:') ? 'L' : full.startsWith('dR:') ? 'R' : 'body'; split[d][name] = geo.build(); }
        }
        return split;
      };
      const wheelOf = (w) => (w.parts ? { parts: w.parts.map((p) => ({ ...p, geo: p.geo.build() })) } : { tyre: w.tyre.build(), rim: w.rim.build(), fixed: w.fixed ? w.fixed.build() : null, fixedMat: w.fixedMat });
      const wTris = (w) => (w.parts ? w.parts.reduce((t, p) => t + p.geo.tris, 0) : w.tyre.tris + w.rim.tris + (w.fixed ? w.fixed.tris : 0));
      // parts that move on their own (the supercar's engine and wing): one group each, a geometry per material
      const extras = (hi.extras || []).map((ex) => { const geoms = {}; for (const [name, geo] of ex.parts.map) if (geo.idx.length) { geoms[name] = geo.build(); hiTris += geo.tris; } return { name: ex.name, pivot: ex.pivot, geoms }; });
      m = {
        spec, anchors: hi.anchors, hiParts, split: getSplit, extras, hiTris: hiTris + 2 * (wTris(hi.wheel) + wTris(hi.wheelR || hi.wheel)),
        wheel: wheelOf(hi.wheel), wheelR: hi.wheelR ? wheelOf(hi.wheelR) : null,
        dynLo: mergeCar(mid, DYN_SLOTS, false), instHi: mergeCar(hi, INST_SLOTS, true), instMid: mergeCar(mid, INST_SLOTS, true), instLo: mergeCar(lo, INST_SLOTS, true),
      };
      m.buildMs = [Math.round(t1 - t0), Math.round(performance.now() - t1)];
      models.set(type, m); return m;
    },
    plateGeometry(geom, index) {
      const g = geom.clone(), uv = g.attributes.uv, col = index % 8, row = Math.floor(index / 8) % 8;
      for (let i = 0; i < uv.count; i++) uv.setXY(i, (col + uv.getX(i)) / 8, 1 - (row + 1 - uv.getY(i)) / 8);
      return g;
    },
    // ---- instanced parked cars ----
    batchAdd(v) {
      let b = batches.get(v.type);
      if (!b) { b = { type: v.type, cars: [], cap: 0, hi: null, mid: null, lo: null, sig: '', dirty: true }; batches.set(v.type, b); }
      b.cars.push(v); v.batch = b; b.dirty = true;
    },
    batchRemove(v) { const b = v.batch; if (!b) return; const i = b.cars.indexOf(v); if (i >= 0) b.cars.splice(i, 1); v.batch = null; b.dirty = true; },
    parkedNear(x, z, not) {
      let best = null, bd = 1e9;
      for (const v of list) { if (!v._parked || v === not) continue; const d = (v.pos.x - x) ** 2 + (v.pos.z - z) ** 2; if (d < bd && d < (v.spec.L / 2 + 1.3) ** 2) { bd = d; best = v; } }
      return best;
    },
    // a parked car is heavy: a hit only shoves it a little, and it slides to rest
    shoveParked(by, x, z, nx, nz, impact) {
      const o = sys.parkedNear(x, z, by); if (!o) return;
      const k = Math.min(2.6, impact * 0.34 * (by.ph.m / o.ph.m));
      const s = o.shove || (o.shove = { vx: 0, vz: 0, w: 0 });
      s.vx -= nx * k; s.vz -= nz * k;
      const rx = x - o.pos.x, rz = z - o.pos.z; s.w += (rz * -nx - rx * -nz) * k * 0.12;
      if (o.ph.hitCool <= 0 && impact > 5) {
        crashDamage(o, by, impact, null);
        o.ph.hitCool = .22;
      }
    },
  };

  // ---- physics backend selection (?physics=jolt|legacy) -----------------------------------------
  const rawPhys = G.params?.physics;
  const explicitPhys = rawPhys === 'jolt' || rawPhys === 'legacy';
  if (rawPhys && !explicitPhys) console.warn('[vehicles] unknown physics "' + rawPhys + '", using default');
  const requested = explicitPhys ? rawPhys : (G.testMode ? 'legacy' : DEFAULT_PLAY_BACKEND);
  let active = 'legacy', backend = null, loadError = null, legacySteps = 0, lastStepMs = 0;
  if (requested === 'jolt') {
    try {
      const [{ loadJolt }, { createJoltBackend }] = await Promise.all([
        import('./jolt/load.js'),
        import('./jolt/index.js'),
      ]);
      const J = await loadJolt();
      backend = createJoltBackend(J, sys);
      active = 'jolt';
    } catch (e) {
      loadError = String(e && e.message || e);
      if (explicitPhys) {
        const err = new Error('Jolt physics failed to start: ' + loadError);
        err.fatal = true;
        err.cause = e;
        throw err;
      }
      console.error('[vehicles] Jolt failed to start, falling back to legacy physics: ' + (e && e.stack || e));
      active = 'legacy';
    }
  }

  function makeInst(geomInfo, cap, hi) {
    const geometry = geomInfo.geometry.clone();
    geometry.setAttribute('aColor', new THREE.InstancedBufferAttribute(new Float32Array(cap * 3), 3));
    geometry.setAttribute('aFlake', new THREE.InstancedBufferAttribute(new Float32Array(cap), 1));
    geometry.setAttribute('aPlate', new THREE.InstancedBufferAttribute(new Float32Array(cap * 2), 2));
    const m = geomInfo.slots.map((s) => (s === 'paint' ? mats.paintInstanced : s === 'plate' ? mats.plateInstanced : s === 'glass' && hi ? (geomInfo.deepGlass ? mats.glassDeep : mats.glassHi) : mats[s]));
    const mesh = new THREE.InstancedMesh(geometry, m, cap);
    mesh.count = 0; mesh.frustumCulled = false; mesh.castShadow = true; mesh.receiveShadow = true; mesh.name = 'parked_cars';
    G.scene.add(mesh); return mesh;
  }
  // one instanced quad per parked car: the dark contact shadow under it
  const ao = { mesh: null, cap: 0, dirty: true };
  function updateAO() {
    let n = 0; for (const b of batches.values()) n += b.cars.length * (SPECS[b.type].style === 'supercar' ? 2 : 1);
    if (n > ao.cap) {
      if (ao.mesh) { G.scene.remove(ao.mesh); ao.mesh.dispose?.(); }
      ao.cap = Math.max(16, Math.ceil(n * 1.5));
      ao.mesh = new THREE.InstancedMesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), mats.ao, ao.cap);
      ao.mesh.frustumCulled = false; ao.mesh.renderOrder = -5; ao.mesh.name = 'parked_contact_shadows'; G.scene.add(ao.mesh);
    }
    if (!ao.mesh) return;
    let k = 0; const sc = new THREE.Vector3(), ps = new THREE.Vector3();
    for (const b of batches.values()) for (const v of b.cars) {
      parkedRotation(v, false); sc.set(v.spec.W + 0.75, 1, v.spec.L + 0.75); ps.set(v.pos.x, v.pos.y + 0.012, v.pos.z);
      ao.mesh.setMatrixAt(k++, _m.compose(ps, _q, sc));
      // a car this low sits in its own shadow: a second, tighter pool right under the body
      if (v.spec.style === 'supercar') { sc.set(v.spec.W + 0.12, 1, v.spec.L + 0.1); ps.y += 0.002; ao.mesh.setMatrixAt(k++, _m.compose(ps, _q, sc)); }
    }
    ao.mesh.count = k; ao.mesh.visible = k > 0; ao.mesh.instanceMatrix.needsUpdate = true; ao.dirty = false;
  }
  const frustum = new THREE.Frustum(), _pm = new THREE.Matrix4(), _sph = new THREE.Sphere(); let cull = true;
  const _shTip = new THREE.Vector3(), _shOff = new THREE.Vector3(); let _shLen = 0;   // where a car's shadow falls, from the sun of the moment
  const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _s = new THREE.Vector3(1, 1, 1), _tilt = new THREE.Euler(), _c = new THREE.Color();
  // Batched cars have no live wheel suspension. Sample the grade in the car's
  // forward and right directions when rebuilding its instance and contact shadow.
  // Tipped parked cars from Jolt keep their pose in v.quat.
  function parkedRotation(v, usePose = true) {
    if (usePose && v.quat) { _q.copy(v.quat); return; }
    const { x, z } = v.pos, s = Math.sin(v.heading), c = Math.cos(v.heading);
    const pitch = Math.atan2(G.gradeY(x - s, z - c) - G.gradeY(x + s, z + c), 2);
    const roll = Math.atan2(G.gradeY(x + c, z - s) - G.gradeY(x - c, z + s), 2);
    _q.setFromEuler(_tilt.set(pitch, v.heading, roll, 'YXZ'));
  }
  function updateBatch(b, cam) {
    const n = b.cars.length;
    if (n > b.cap) {
      for (const k of ['hi', 'mid', 'lo']) if (b[k]) { G.scene.remove(b[k]); b[k].geometry.dispose(); b[k].dispose?.(); }
      const mdl = sys.model(b.type); if (!mdl?.instHi) { if (!b.warned) { b.warned = true; console.warn('[vehicles] no instanced model for ' + b.type + ': its batch is not drawn'); } return; }
      b.cap = Math.max(8, Math.ceil(n * 1.5));
      b.hi = makeInst(mdl.instHi, b.cap, true); b.mid = makeInst(mdl.instMid, b.cap); b.lo = makeInst(mdl.instLo, b.cap); b.lo.castShadow = false; b.dirty = true;
    }
    if (!b.hi) return;
    let changed = b.dirty;
    for (let i = 0; i < n; i++) {
      const v = b.cars[i], d = Math.sqrt(cam.position.distanceToSquared(v.pos)), was = v._lod ?? 0;
      const oldSlot = v._seen ? was : -1;
      // Cars the camera cannot see are left out of the instance buffers (they used to be drawn, all of them, every frame).
      // Kept: anything within 30 m (it may show in a mirror, the reflection probe or throw a shadow into view) and anything
      // whose 9 m sphere touches the view frustum.
      // whose 9 m sphere touches the view frustum, or whose shadow does: a sphere round the stretch of ground from the car
      // to the tip of its shadow (a low sun throws it far), and the car's mirror image under the wet road.
      // And nothing beyond PARK_FAR: on the city several hundred far cars stood in view, a few pixels each.
      v._seen = !cull || d < 30 || (d < PARK_FAR && frustum.intersectsSphere(_sph.set(v.pos, 9))) || (d < PARK_FAR && frustum.intersectsSphere(_sph.set(_shTip.copy(v.pos).addScaledVector(_shOff, 0.5), 9 + _shLen / 2)))
        || (d < PARK_FAR && frustum.intersectsSphere(_sph.set(_shTip.set(v.pos.x, 2 * G.gradeY(v.pos.x, v.pos.z) - v.pos.y - 1, v.pos.z), 9)));
      // hysteresis so a car on the boundary does not flicker between models
      v._lod = d < HI_RANGE * (was === 2 ? 1.12 : 1) ? 2 : d < MID_RANGE * (was >= 1 ? 1.08 : 1) ? 1 : 0;
      if ((v._seen ? v._lod : -1) !== oldSlot) changed = true;
    }
    if (b.dirty) ao.dirty = true;
    if (!changed) return;
    b.dirty = false;
    const cnt = [0, 0, 0], meshes = [b.lo, b.mid, b.hi];
    for (let i = 0; i < n; i++) {
      const v = b.cars[i]; if (!v._seen) continue;
      const mesh = meshes[v._lod], k = cnt[v._lod]++;
      parkedRotation(v); mesh.setMatrixAt(k, _m.compose(v.pos, _q, _s));
      const c = COLORS[v.colorIndex], g = mesh.geometry; _c.setHex(c.hex);
      g.attributes.aColor.setXYZ(k, _c.r, _c.g, _c.b); g.attributes.aFlake.setX(k, c.flake);
      g.attributes.aPlate.setXY(k, (v.plateIndex % 8) / 8, -Math.floor(v.plateIndex / 8) / 8);
    }
    for (let q = 0; q < 3; q++) {
      const mesh = meshes[q];
      mesh.count = cnt[q]; mesh.visible = cnt[q] > 0; mesh.instanceMatrix.needsUpdate = true;
      const g = mesh.geometry; g.attributes.aColor.needsUpdate = true; g.attributes.aFlake.needsUpdate = true; g.attributes.aPlate.needsUpdate = true;
    }
  }

  // The second Meshy car (car6) is rare on the streets: now and then one of the saloons and hatchbacks in traffic is one, and
  // a few of those parked along the kerbs (the same ones on every load). Cars a mission places are never swapped.
  const rare = G.rng.fork('veh-meshy-rare'), RARE = { traffic: 1 / 8, parked: 1 / 10 };
  function spawn(type, o = {}) {
    if (!SPECS[type]) { console.warn('[vehicles] unknown type ' + type + ', using sedan'); type = 'sedan'; }
    if (SPECS.car6 && G.params.rare !== '0' && !G.params.show && !opts.noRare && (type === 'sedan' || type === 'hatch') && (!o.parked || o.rareOK) && rare() < (o.parked ? RARE.parked : RARE.traffic)) type = 'car6';
    const v = new Vehicle(sys, type, o);
    list.push(v); return v;
  }
  function remove(v) {
    const i = list.indexOf(v); if (i < 0) return;
    list.splice(i, 1); backend?.release(v); sys.batchRemove(v); v.dispose();
  }

  const probe = createProbe(G, mats, list);
  let acc = 0;
  function update(dt) {
    const tPhys = performance.now();
    acc += Math.min(dt, 0.1);
    let steps = 0;
    while (acc >= H_STEP - 1e-9 && steps < 16) {
      acc -= H_STEP; steps++;
      if (backend) {
        backend.step(H_STEP);
      } else {
        legacySteps++;
        for (let i = 0; i < list.length; i++) if (!list[i]._parked) stepVehicle(list[i], H_STEP, sys);
        for (let i = 0; i < list.length; i++) { if (list[i]._parked) continue; for (let j = i + 1; j < list.length; j++) if (!list[j]._parked) collidePair(list[i], list[j], sys); }
      }
    }
    lastStepMs = performance.now() - tPhys;
    const cam = G.camera;
    if (!sys.crash) sys.crash = installCrash(sys);   // (crash feedback: shake, rock, flicker, scuffs; see crash.js)
    sys.crash.update(dt);
    for (let i = 0; i < list.length; i++) {
      const v = list[i];
      if (!backend && v._parked && v.ph.hitCool > 0) v.ph.hitCool -= dt;
      if (!backend && v._parked && v.shove) { // a shoved parked car slides to rest (legacy only; Jolt shoves its body)
        const s = v.shove, sp = Math.hypot(s.vx, s.vz);
        v.pos.x += s.vx * dt; v.pos.z += s.vz * dt; v.heading += s.w * dt;
        const f = Math.max(0, 1 - (7 * dt) / Math.max(sp, 0.2)); s.vx *= f; s.vz *= f; s.w *= Math.max(0, 1 - 6 * dt);
        v.pos.y = sys.groundY(v.pos.x, v.pos.z);
        v.updateBox(); if (v.batch) v.batch.dirty = true;
        if (sp < 0.03 && Math.abs(s.w) < 0.01) v.shove = null;
      }
      if (v.built || !v._parked) v.updateVisual(dt, cam);
      // a parked car with its own model (one left with its lamps on) is not drawn far away: its lamps still shine
      // (each such car is a dozen draw calls in every pass; on the city a hundred of them stood in view a kilometre off)
      if (v._parked && v.built && v.group && !v.driver && !v.isTraffic) {
        const d2 = (v.pos.x - cam.position.x) ** 2 + (v.pos.z - cam.position.z) ** 2, show = d2 < (v.group.visible ? 175 * 175 : 160 * 160);
        // (far away it goes back into the instanced batch of its type: the shape stays, drawn with the others)
        // (a car with no instanced model, a Meshy one, has its own far model instead and is simply left out past PARK_FAR)
        const inst = !!sys.model(v.type)?.instHi, vis = inst ? show : d2 < PARK_FAR * PARK_FAR;
        if (vis !== v.group.visible) { v.group.visible = vis; if (inst) { if (vis) sys.batchRemove(v); else sys.batchAdd(v); } }
      }
    }
    cull = G.params.vehcull !== '0' && api.cull; cam.updateMatrixWorld();
    { const sd = G.render?.sunDir, sy = sd ? Math.max(0.06, sd.y) : 1, h = sd ? Math.hypot(sd.x, sd.z) : 0; _shLen = Math.min(40, (1.8 * h) / sy); if (h > 1e-4) _shOff.set(-sd.x / h * _shLen, 0, -sd.z / h * _shLen); else _shOff.set(0, 0, 0); } frustum.setFromProjectionMatrix(_pm.multiplyMatrices(cam.projectionMatrix, _pm.copy(cam.matrixWorld).invert()));
    for (const b of batches.values()) updateBatch(b, cam);
    if (ao.dirty) updateAO();
    probe.update(cam);
  }

  const api = {
    types: TYPES.concat([...meshy.keys()]), list, spawn, remove, update,
    physics: {
      requested, active, error: loadError,
      right: (v) => (backend ? backend.right(v) : false),
      onDeck: (v) => (backend ? backend.onDeck(v) : false),
      stats: () => ({ requested, active, error: loadError, stepMs: +lastStepMs.toFixed(3), ...(backend ? backend.stats() : { steps: legacySteps }) }),
    },
    dispose() { backend?.dispose(); backend = null; },
    // extras beyond the contract
    colors: COLORS, specs: SPECS, probe, cull: true,   // cull: leave parked cars the camera cannot see out of the instanced draws
    // triangles the parked-car batches submit this frame (instances drawn x triangles per instance)
    parkedTris() { let t = 0, c = 0; for (const b of batches.values()) for (const k of ['hi', 'mid', 'lo']) if (b[k] && b[k].visible) { t += b[k].count * b[k].geometry.index.count / 3; c += b[k].count; } return { tris: Math.round(t), cars: c }; },
    info(type) {
      const m = sys.model(type);
      if (m.meshy) return { meshy: m.meshy, hiTris: m.tris.hi, midTris: m.tris.mid, loTris: m.tris.far, hiDrawCalls: Object.keys(m.geo.hi).length, midDrawCalls: Object.keys(m.geo.mid).length, loDrawCalls: 1 };
      return { buildMs: m.buildMs, hiTris: m.hiTris, midTris: m.instMid.tris, loTris: m.instLo.tris, hiInstTris: m.instHi.tris, hiDrawCalls: Object.keys(m.hiParts).length + 8, instDrawCalls: m.instHi.slots.length }; },
    counts() { let batched = 0; const lod = [0, 0, 0]; for (const b of batches.values()) { batched += b.cars.length; for (const v of b.cars) lod[v._lod ?? 0]++; } return { total: list.length, batched, batches: batches.size, far: lod[0], mid: lod[1], near: lod[2] }; },
  };

  // paint shader: instanced colour
  {
    const base = mats.paintInstanced.onBeforeCompile;
    mats.paintInstanced.onBeforeCompile = (sh, r) => {
      base(sh, r);
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\n#ifdef USE_INSTANCING\nattribute vec3 aColor;\n#endif')
        .replace('#include <color_vertex>', '#include <color_vertex>\n#ifdef USE_INSTANCING\nvColor.rgb *= aColor;\n#endif');
    };
    mats.paintInstanced.customProgramCacheKey = () => 'runoff-veh-paint-inst';
  }

  // the level's parked cars (not in a showcase); a few have been left with their lights on
  if (opts.level !== false && !G.params.show) {
    const r = G.rng.fork('veh-parked');
    for (const p of G.level.parked) {
      const v = spawn(p.type, { x: p.x, z: p.z, heading: p.heading, color: p.color, parked: true, rareOK: !p.hero });
      // most are dark; a few have been left with headlights, parking lights or the cabin light on
      // (p.fewLit: a level's long kerbs, the city's west side, where each lit car costs a model of its own: a fifth as many)
      const u = r() / (p.fewLit ? 0.2 : 1);
      if (u < 0.04) v.lights({ head: true }); else if (u < 0.08) v.lights({ park: true }); else if (u < 0.095) v.lights({ park: true, cabin: true });
    }
  }
  // the Meshy cars' levels of detail again after everything else has run this frame (the traffic code swaps hi and lo
  // models on its own cars by distance; a Meshy car has three levels and keeps its own)
  G.onUpdate?.(() => { const cam = G.camera; for (const v of list) if (v.meshy && v.built) meshyLod(v, cam.position.distanceToSquared(v.pos)); }, 500, 'meshy lod');
  // time of day: parked cars are not stepped, so refresh their lamps when the preset changes
  let lampsOn = null;
  G.tod?.on((p) => { if (p.headlights === lampsOn) return; lampsOn = p.headlights; for (const v of list) if (v.built) v.applyLights(0); }, 'vehicle lamps');
  // test hook: ?vehdbg=1 (with no game module loaded) reports batch counts in the shot tool stats
  if (G.params.vehdbg && !G.game) G.game = { debugState: () => ({ counts: api.counts(), info: TYPES.map((t) => [t, api.info(t)]) }) };
  return api;
}
