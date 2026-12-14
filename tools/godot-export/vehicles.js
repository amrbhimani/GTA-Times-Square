// Vehicle exporter (godot/PORT.md "vehicles/<type>.json"). Spawns one driven car of each type, takes the game's own
// built models (src/vehicles/index.js sys.model(type): body geometry per material slot, doors split off, wheels,
// extras, lower levels of detail) and writes them in the car's LOCAL frame: origin on the ground at the footprint
// centre, car faces +Z, heading 0, chassis at rest.
import { SPECS, COLORS } from '/src/vehicles/specs.js';
import { DECAL } from '/src/vehicles/details.js';

// Cars built in Blender (tools/cars/README.md) are listed in public/assets/vehicles/index.json. Such a type takes its
// meshes, anchors, wheels, extras and levels of detail from that model (same layout as this exporter writes); the spec,
// physics, paint, plates and lamp materials stay the game's own, and each mesh's slot picks the game material.
const AUTHORED = '/assets/vehicles/';
async function fetchOk(url, kind) {
  const r = await fetch(url);
  const ct = r.headers.get('content-type') || '';
  if (!r.ok || (kind === 'json' && !/json/.test(ct))) throw new Error(`[export] ${url}: HTTP ${r.status} ${ct} (run pnpm cars:build)`);
  return kind === 'json' ? r.json() : r.arrayBuffer();
}
async function loadAuthored() {
  const idx = await fetchOk(AUTHORED + 'index.json', 'json');
  if (idx.version !== 1) throw new Error(`[export] ${AUTHORED}index.json: version ${idx.version}, this exporter reads 1`);
  const out = {};
  for (const [type, e] of Object.entries(idx.models)) {
    const j = await fetchOk(AUTHORED + e.json, 'json');
    if (j.version !== 1 || j.type !== type) throw new Error(`[export] ${AUTHORED}${e.json}: version ${j.version} type ${j.type}, want 1 / ${type}`);
    out[type] = { j, bin: await fetchOk(AUTHORED + e.json.replace(/[^/]*$/, j.file), 'bin') };
  }
  return out;
}
// one mesh entry of an authored model as a BufferGeometry; a decal's uv (0..1 over its lettering, slot 'decal:<cell>')
// goes into that cell of the decal atlas (DECAL, src/vehicles/details.js)
function authoredGeometry(THREE, A, i) {
  const m = A.j.meshes[i], g = new THREE.BufferGeometry();
  for (const a of m.attributes) g.setAttribute(a.name, new THREE.BufferAttribute(new Float32Array(A.bin, a.offset, m.vertexCount * a.itemSize).slice(), a.itemSize));
  if (m.slot.startsWith('decal:')) {
    const r = DECAL[m.slot.slice(6)], uv = g.attributes.uv;
    if (!r) throw new Error(`[export] ${A.j.type}: decal cell '${m.slot}' is not in DECAL (src/vehicles/details.js)`);
    for (let k = 0; k < uv.count; k++) uv.setXY(k, r[0] + (r[2] - r[0]) * uv.getX(k), r[1] + (r[3] - r[1]) * uv.getY(k));
  }
  const I = m.index.type === 'u16' ? Uint16Array : Uint32Array;
  g.setIndex(new THREE.BufferAttribute(new I(A.bin, m.index.offset, m.indexCount), 1));
  return g;
}

// emissive intensities applyLights() (src/vehicles/vehicle.js) sets on the lamp materials, per state
const LAMP_STATES = {
  lamp_head: { head: 36 }, lamp_drl: { head: 4.5, driving_day: 2.2, driving_night: 4.5, park: 3 }, lamp_tail: { tail_or_head_or_park: 5.5 },
  lamp_brake: { brake: 30, tail_or_head_or_park: 1.3 }, lamp_rev: { reverse: 26 }, lamp_plate: { tail_or_head_or_park: 8, plate_material: 0.8 },
  lamp_ind: { hazard_blink_on: 14, blink_period_s: 0.9, blink_on_s: 0.45 }, taxi_sign: { awake_night: 2.2 },
  lb_red: { siren_a: 70 }, lb_red2: { siren_b: 70 }, lb_blue: { siren_a: 90 }, lb_blue2: { siren_b: 90 }, lb_white: { takedown_strobe: 50 },
  glow: { color_awake_night: 0.3, color_off: 0.02 }, hot: { note: 'heat 0..1 under hard throttle at speed; emissiveIntensity = heat * (see vehicle.js)' },
};
// light handles ensureHandles() creates (positions are car-local; head / tail positions come from anchors.head / anchors.tail)
const LIGHTS = {
  headSpots: { count: 2, type: 'spot', color: 0xfff0dc, defaultBeam: { intensity: 3000, angle: 0.55, penumbra: 0.7 }, distance: 70, halo: true, haloSize: 0.4, posFromAnchor: 'head[i] * (x 0.9, z + 0.05)' },
  parkHalo: { count: 2, type: 'point', color: 0xf4f0ff, intensity: 10, distance: 3, haloOnly: true, haloSize: 0.4, posFromAnchor: 'head[i] (y + 0.04)' },
  tailHalo: { count: 2, type: 'point', color: 0xff2410, intensity: 6, brakeIntensity: 60, distance: 3, haloOnly: true, haloSize: 0.6, posFromAnchor: 'tail[i]' },
  tailSpot: { type: 'spot', color: 0xff1c0c, intensity: 7, brakeIntensity: 45, distance: 7, angle: 0.95, penumbra: 0.9, dirLocal: [0, -1.1, -1], pos: 'x 0, y tail[0].y, z zR - 0.12' },
  reverseSpot: { type: 'spot', color: 0xf2f4ff, intensity: 90, distance: 11, angle: 0.9, penumbra: 0.85, dirLocal: [0, -0.75, -1], pos: 'x 0, y tail[0].y, z zR - 0.15' },
  cabin: { type: 'point', color: 0xffd9a8, intensity: 5, distance: 2.4, pos: 'x 0, y 1.12, z zBp' },
  bay: { type: 'point', color: 0xffc9a0, intensity: 9, distance: 1.7, pos: [0, 0.98, -1.55], onlyIfSpec: 'bay' },
  lightBarRed: { type: 'point', color: 0xff1408, intensity: 520, distance: 38, halo: true, haloSize: 2.0, pos: 'x 0.45, y bar.y + 0.09, z bar.z', onlyIfSpec: 'police' },
  lightBarBlue: { type: 'point', color: 0x1438ff, intensity: 700, distance: 38, halo: true, haloSize: 2.0, pos: 'x -0.45, y bar.y + 0.09, z bar.z', onlyIfSpec: 'police' },
  glare: { head: { color: 0xfff2e0, size: 1.5 }, tail: { color: 0xff2a12, size: 0.9 }, bar: { red: 0xff1818, blue: 0x2040ff, size: 2.2 } },
};

export async function exportVehicles(ctx) {
  const { G, THREE, log, stats, plain, materialId, packGeometry, layout, sendText, write, r6 } = ctx;
  const V = G.vehicles;
  if (!V) { log('[export] no vehicles module'); return; }
  const types = V.types.filter((t) => SPECS[t] && !SPECS[t].meshy);
  const index = { version: 1, types: [], colors: plain(COLORS), lampStates: LAMP_STATES, lights: LIGHTS };
  const authored = await loadAuthored();
  for (const t of Object.keys(authored)) if (!types.includes(t)) throw new Error(`[export] ${AUTHORED}index.json lists '${t}', not a vehicle type of the game`);
  for (const type of types) {
    const v = V.spawn(type, { x: 0, z: 0, heading: 0, color: 1, parked: false });
    try {
      const sys = v.sys, M = sys.mats, mdl = sys.model(type);
      if (authored[type]) { await exportAuthored(ctx, { v, type, A: authored[type], index }); continue; }
      const spec = v.spec;
      const sp = mdl.split();
      const meshes = [], secs = [], span = [];
      const addMesh = (info, geo, range) => {
        if (!geo || !geo.attributes?.position) return;
        const pk = packGeometry([{ geo, range: range || null }], false);
        const start = secs.length;
        secs.push(...pk.blobs, { array: pk.index });
        span.push({ start, n: pk.blobs.length, pk });
        meshes.push({ ...info, vertexCount: pk.vertexCount, indexCount: pk.indexCount, bbox: pk.bbox.map(r6) });
      };
      const mid = (mat, hint) => (mat ? materialId(mat, hint) : null);
      const hiMat = (name) => v.hi.children.find((m) => m.isMesh && m.name === name)?.material;

      // ---- body: one mesh per material slot, doors cut out (they come separately below)
      for (const slot of Object.keys(mdl.hiParts)) addMesh({ role: 'body', slot, material: mid(hiMat(slot) || M[slot] || M.matte, 'veh_' + slot) }, sp.body[slot] || mdl.hiParts[slot]);
      // ---- doors (hinge data in anchors.door)
      for (const side of ['L', 'R']) for (const slot of Object.keys(sp[side])) addMesh({ role: 'door', door: side, slot, material: mid(hiMat(slot) || M[slot] || M.matte, 'veh_' + slot) }, sp[side][slot]);
      // ---- wheels: one model for the front axle, one for the rear (supercar: staggered); placements below
      const wheelModels = { front: mdl.wheel, rear: mdl.wheelR || mdl.wheel };
      const wheelMeshes = {};
      const w0 = v.wheels[0].pivot.children;
      const caliperMat = w0.find((c) => c.name === 'caliper')?.material || null;
      const tyreMat = w0[0].children[0].material, rimMat = w0[0].children[1].material;
      for (const [axle, wm] of Object.entries(wheelModels)) {
        if (axle === 'rear' && !mdl.wheelR) continue;
        wheelMeshes[axle] = {};
        for (const [part, geo, mat] of [['tyre', wm.tyre, tyreMat], ['rim', wm.rim, rimMat], ['caliper', wm.fixed, caliperMat || hiMat('paint')]]) {
          if (!geo) continue;
          wheelMeshes[axle][part] = meshes.length;
          addMesh({ role: 'wheel', axle, part, material: mid(mat, 'veh_wheel_' + part) }, geo);
        }
      }
      // ---- parts that move on their own (the supercar's engine and wing): geometry is in the car frame, pivot in anchors of the entry
      const extras = [];
      for (const ex of mdl.extras || []) {
        const grp = v.ex[ex.name], e = { name: ex.name, pivot: ex.pivot, meshes: [] };
        for (const name of Object.keys(ex.geoms)) { e.meshes.push(meshes.length); addMesh({ role: 'extra', extra: ex.name, slot: name, material: mid(grp.children.find((m) => m.name === name)?.material || M[name] || M.matte, 'veh_' + name) }, ex.geoms[name]); }
        extras.push(e);
      }
      // ---- lower levels of detail: mid = what a driven car shows beyond 38 m (wheels merged in), far = the parked-car far model
      const lods = [];
      const lodMeshes = (key, info, matOf) => {
        const idx = [];
        info.slots.forEach((slot, gi) => {
          const g = info.geometry.groups[gi]; if (!g) return;
          idx.push(meshes.length);
          addMesh({ role: key, slot, material: mid(matOf(slot, gi), 'veh_' + key + '_' + slot) }, info.geometry, { start: g.start, count: g.count });
        });
        lods.push({ name: key, meshes: idx, tris: info.tris });
      };
      lodMeshes('lod_mid', mdl.dynLo, (slot, gi) => (Array.isArray(v.lo.material) ? v.lo.material[gi] : v.lo.material));
      const instMat = (slot) => (slot === 'paint' ? M.paintInstanced : slot === 'plate' ? M.plateInstanced : slot === 'glass' ? M.glass : M[slot] || M.matte);
      lodMeshes('lod_far', mdl.instLo, instMat);

      // ---- bin
      const L = layout(secs);
      for (const sp2 of span) {
        const m = meshes[span.indexOf(sp2)];
        m.attributes = sp2.pk.blobs.map((b, i) => ({ name: b.name, itemSize: b.itemSize, type: b.type, offset: L.pos[sp2.start + i], normalized: b.normalized }));
        m.index = { type: sp2.pk.itype, offset: L.pos[sp2.start + sp2.n] };
      }
      await write(`vehicles/${type}.bin`, L.buf);
      stats.bytes += L.buf.byteLength;

      const A = mdl.anchors;
      const out = {
        version: 1, type, file: `vehicles/${type}.bin`,
        frame: 'local: origin on the ground at the footprint centre, car faces +Z, +X is the car\'s left, chassis at rest, doors shut',
        dims: plain(v.dims), spec: plain(spec), ...gameRecord(ctx, v, type, mid, hiMat),
        anchors: plain(A), wheelPlacements: A.wheels.map((a) => ({ x: a.x, z: a.z, front: !!a.front, radius: a.r || spec.wr, axle: a.front || !mdl.wheelR ? 'front' : 'rear', baseYaw: a.x < 0 ? Math.PI : 0, spinSign: a.x < 0 ? -1 : 1 })),
        wheelMeshes, extras, lods, meshes,
      };
      await sendText(`vehicles/${type}.json`, out);
      index.types.push({ type, json: `vehicles/${type}.json`, bin: `vehicles/${type}.bin`, meshes: meshes.length, tris: (meshes.filter((m) => m.role === 'body' || m.role === 'wheel').reduce((a, m) => a + m.indexCount, 0) / 3) | 0, police: !!v.isPolice });
      log(`[export] vehicle ${type}: ${meshes.length} meshes, ${(L.buf.byteLength / 1024).toFixed(0)} KB`);
    } finally { V.remove(v); }
  }
  await sendText('vehicles/index.json', index);
  stats.vehicles = index.types.length;
}

// the parts of the vehicle record that come from the game whatever built the model
function gameRecord(ctx, v, type, mid, hiMat) {
  const { plain } = ctx, M = v.sys.mats, spec = v.spec;
  return {
    physics: plain(v.ph), isPolice: !!v.isPolice, colorIndex: v.colorIndex, fixedColor: spec.fixedColor ?? null,
    paint: { palette: 'index.json colors; the paint material of this export is colour ' + COLORS[v.colorIndex].name, material: mid(hiMat('paint'), 'veh_paint'), instancedMaterial: mid(M.paintInstanced, 'veh_paint_instanced') },
    plate: { atlas: '8x8 plates; the plate meshes carry 0..1 uv for one plate, a car uses cell (plateIndex % 8, plateIndex / 8 % 8)', litMaterial: mid(v.plateMat, 'veh_plate_lit') },
    steer: { visLock: spec.visLock ?? 1 },
    lampMaterials: Object.fromEntries(Object.entries(v.lampMats).filter(([, m]) => m && m.isMaterial).map(([k, m]) => [k, mid(m, 'veh_lamp_' + k)])),
  };
}

// a type built in Blender: its meshes from the model, each slot drawn with the game material of that slot
async function exportAuthored(ctx, { v, type, A, index }) {
  const { THREE, log, stats, plain, materialId, packGeometry, layout, sendText, write, r6 } = ctx;
  const M = v.sys.mats, j = A.j;
  const meshes = [], secs = [], span = [];
  const mid = (mat, hint) => (mat ? materialId(mat, hint) : null);
  const hiMat = (name) => v.hi.children.find((m) => m.isMesh && m.name === name)?.material;
  const slotOf = (slot) => (slot.startsWith('decal:') ? 'decal' : slot);
  const matFor = (s0) => {
    const slot = slotOf(s0), m = hiMat(slot) || v.lampMats[slot] || M[slot];
    if (!m || !m.isMaterial) throw new Error(`[export] ${type}: the model's slot '${slot}' is not a material of the game (src/vehicles/materials.js)`);
    return m;
  };
  // (the levels of detail have no cabin: their glass is the darker one, as the procedural cars' are)
  const lodMat = (slot, far) => (slot === 'glass' ? M.glass : far && slot === 'paint' ? M.paintInstanced : far && slot === 'plate' ? M.plateInstanced : matFor(slot));
  const remap = new Map();          // model mesh index -> exported mesh index
  const add = (i, info) => {
    const m = j.meshes[i], pk = packGeometry([{ geo: authoredGeometry(THREE, A, i), range: null }], false);
    const start = secs.length;
    secs.push(...pk.blobs, { array: pk.index });
    span.push({ start, n: pk.blobs.length, pk });
    remap.set(i, meshes.length);
    meshes.push({ ...info, slot: slotOf(m.slot), vertexCount: pk.vertexCount, indexCount: pk.indexCount, bbox: pk.bbox.map(r6) });
  };
  j.meshes.forEach((m, i) => {
    if (m.role === 'body') add(i, { role: 'body', material: mid(matFor(m.slot), 'veh_' + slotOf(m.slot)) });
    else if (m.role === 'door') add(i, { role: 'door', door: m.door, material: mid(matFor(m.slot), 'veh_' + slotOf(m.slot)) });
  });
  const wheelMeshes = {};
  for (const [axle, parts] of Object.entries(j.wheelMeshes)) {
    wheelMeshes[axle] = {};
    for (const [part, i] of Object.entries(parts)) {
      wheelMeshes[axle][part] = meshes.length;
      add(i, { role: 'wheel', axle, part, material: mid(matFor(j.meshes[i].slot), 'veh_wheel_' + part) });
    }
  }
  const extras = j.extras.map((ex) => ({ name: ex.name, pivot: ex.pivot, meshes: ex.meshes.map((i) => { add(i, { role: 'extra', extra: ex.name, material: mid(matFor(j.meshes[i].slot), 'veh_' + j.meshes[i].slot) }); return remap.get(i); }) }));
  const lods = j.lods.map((lod) => ({ name: lod.name, tris: lod.tris, meshes: lod.meshes.map((i) => {
    const slot = j.meshes[i].slot;
    add(i, { role: lod.name, material: mid(lodMat(slot, lod.name === 'lod_far'), 'veh_' + lod.name + '_' + slotOf(slot)) });
    return remap.get(i);
  }) }));
  const L = layout(secs);
  span.forEach((sp, k) => {
    meshes[k].attributes = sp.pk.blobs.map((b, q) => ({ name: b.name, itemSize: b.itemSize, type: b.type, offset: L.pos[sp.start + q], normalized: b.normalized }));
    meshes[k].index = { type: sp.pk.itype, offset: L.pos[sp.start + sp.n] };
  });
  await write(`vehicles/${type}.bin`, L.buf);
  stats.bytes += L.buf.byteLength;
  // the spec's size follows the model (Godot's vehicle_specs.gd carries the same numbers for physics)
  const d = j.dims, an = j.anchors, zF = Math.max(...j.wheelPlacements.map((w) => w.z));
  const spec = { ...plain(v.spec), L: d.length, W: d.width, H: d.height, wb: d.wheelbase, wr: d.wheelRadius, tw: d.tyreWidth, fo: r6(d.length / 2 - zF), bPillarZ: an.zBp };
  const out = {
    version: 1, type, file: `vehicles/${type}.bin`, source: j.source, lampsModelled: true,
    frame: j.frame + ', chassis at rest',
    dims: { length: d.length, width: d.width, height: d.height, wheelbase: d.wheelbase }, spec,
    ...gameRecord(ctx, v, type, mid, hiMat),
    anchors: an, wheelPlacements: j.wheelPlacements, wheelMeshes, extras, lods, meshes,
  };
  await sendText(`vehicles/${type}.json`, out);
  index.types.push({ type, json: `vehicles/${type}.json`, bin: `vehicles/${type}.bin`, meshes: meshes.length, tris: (meshes.filter((m) => m.role === 'body' || m.role === 'wheel').reduce((a, m) => a + m.indexCount, 0) / 3) | 0, police: !!v.isPolice, authored: true });
  log(`[export] vehicle ${type} (built in Blender): ${meshes.length} meshes, ${(L.buf.byteLength / 1024).toFixed(0)} KB`);
}
