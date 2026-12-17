// Car types modelled in Blender (tools/cars, listed in public/assets/vehicles/index.json): their meshes replace the
// procedural model (details.js) for that type. The model files have the game's vehicle mesh layout (godot/PORT.md,
// "Vehicles"); this turns them into the same parts buildCar() returns, so index.js and vehicle.js treat both alike.
// Physics, paint, plates and lamp colours stay the game's; the size in SPECS becomes the model's.
import { decodeVehicle } from './meshopt.js';
import { Geo, Parts } from './body.js';
import { DECAL } from './details.js';

const ROOT = '/assets/vehicles/';

async function fetchOk(url, kind) {
  const r = await fetch(url);
  const ct = r.headers.get('content-type') || '';
  if (!r.ok || (kind === 'json' && !/json/.test(ct))) throw new Error(`[vehicles] ${url}: HTTP ${r.status} ${ct} (run pnpm cars:build)`);
  return kind === 'json' ? r.json() : r.arrayBuffer();
}

// every model the manifest lists: type -> { j: model.json, bin: model.bin }
export async function loadAuthored(types) {
  const idx = await fetchOk(ROOT + 'index.json', 'json');
  if (idx.version !== 1) throw new Error(`[vehicles] ${ROOT}index.json: version ${idx.version}, this game reads 1`);
  const out = {};
  for (const [type, e] of Object.entries(idx.models)) {
    if (!types.includes(type)) throw new Error(`[vehicles] ${ROOT}index.json lists '${type}', which is not a vehicle type (specs.js TYPES)`);
    const j = await fetchOk(ROOT + e.json, 'json');
    if (j.version !== 1 || j.type !== type) throw new Error(`[vehicles] ${ROOT}${e.json}: version ${j.version} type ${j.type}, want 1 / ${type}`);
    const data = await fetchOk(ROOT + e.json.replace(/[^/]*$/, j.file), 'bin');
    out[type] = { j, bin: await decodeVehicle(j, data) };
  }
  return out;
}

// the size the game's spec takes from the model (the rest of SPECS[type], physics included, stays)
export function authoredSize(A) {
  const d = A.j.dims, zMax = Math.max(...A.j.wheelPlacements.map((w) => w.z));
  return { L: d.length, W: d.width, H: d.height, wb: d.wheelbase, wr: d.wheelRadius, tw: d.tyreWidth, fo: d.length / 2 - zMax, bPillarZ: A.j.anchors.zBp };
}

// slot 'decal:<cell>': the decal material, its uv (0..1 over the lettering) moved into that cell of the decal atlas
function slotOf(A, slot) {
  if (!slot.startsWith('decal:')) return slot;
  if (!DECAL[slot.slice(6)]) throw new Error(`[vehicles] ${A.j.type}: decal cell '${slot}' is not in DECAL (details.js)`);
  return 'decal';
}
function geoOf(A, i) {
  const m = A.j.meshes[i], g = new Geo(), n = m.vertexCount;
  const at = (name) => { const a = m.attributes.find((x) => x.name === name); return new Float32Array(A.bin, a.offset, n * a.itemSize); };
  // Parts.merge reads these directly. Only remapped decals need writable UVs.
  g.p = at('position'); g.n = at('normal'); g.c = at('color'); g.uv = at('uv');
  if (m.slot.startsWith('decal:')) {
    g.uv = Array.from(g.uv);
    const r = DECAL[m.slot.slice(6)];
    for (let k = 0; k < g.uv.length; k += 2) { g.uv[k] = r[0] + (r[2] - r[0]) * g.uv[k]; g.uv[k + 1] = r[1] + (r[3] - r[1]) * g.uv[k + 1]; }
  }
  g.idx = new (m.index.type === 'u16' ? Uint16Array : Uint32Array)(A.bin, m.index.offset, m.indexCount);
  g.count = n;
  return g;
}

// [hi, mid, lo] in buildCar()'s shape. The near model's doors are 'dL:<slot>' / 'dR:<slot>' parts; its wheel is one model
// for all four corners, each part with its own material ('parts'), the caliper fixed to the hub (it steers, never spins).
// The two LODs already have their wheels in place, so they place none.
export function authoredCars(A, spec) {
  const j = A.j, hi = new Parts();
  j.meshes.forEach((m, i) => {
    if (m.role === 'body') hi.get(slotOf(A, m.slot)).merge(geoOf(A, i));
    else if (m.role === 'door') hi.get(`d${m.door}:${slotOf(A, m.slot)}`).merge(geoOf(A, i));
  });
  const extras = j.extras.map((ex) => { const p = new Parts(); for (const i of ex.meshes) p.get(slotOf(A, j.meshes[i].slot)).merge(geoOf(A, i)); return { name: ex.name, pivot: ex.pivot, parts: p }; });
  const wm = j.wheelMeshes.front;
  if (!wm || j.wheelMeshes.rear) throw new Error(`[vehicles] ${j.type}: this game reads one wheel model (wheelMeshes.front) for all four`);
  const wheel = { parts: Object.entries(wm).map(([part, i]) => ({ part, slot: j.meshes[i].slot, fixed: part === 'caliper', geo: geoOf(A, i) })) };
  const lod = (name) => {
    const L = j.lods.find((l) => l.name === name), p = new Parts();
    if (!L) throw new Error(`[vehicles] ${j.type}: no ${name} in the model`);
    for (const i of L.meshes) p.get(slotOf(A, j.meshes[i].slot)).merge(geoOf(A, i));
    return { parts: p, anchors: { wheels: [] }, spec };
  };
  return [{ parts: hi, wheel, anchors: j.anchors, spec, extras }, lod('lod_mid'), lod('lod_far')];
}
