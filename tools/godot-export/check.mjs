// pnpm godot:export:check: validates godot/data/ against godot/PORT.md and prints totals per group and per cell.
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const DATA = path.join(ROOT, 'godot', 'data'), ASSETS = path.join(ROOT, 'godot', 'assets');
const SIZE = { f32: 4, u8: 1, i8: 1, u16: 2, i16: 2, u32: 4, i32: 4 };
const errors = [], warn = [];
const err = (m) => { if (errors.length < 60) errors.push(m); else if (errors.length === 60) errors.push('... more errors'); };
const json = async (f) => JSON.parse(await fs.readFile(path.join(DATA, f), 'utf8'));
const exists = (f) => fs.access(f).then(() => true, () => false);

const manifest = await json('manifest.json'), materials = await json('materials.json'), textures = await json('textures.json');
for (const f of ['level.json', 'collision.json', 'lights.json']) if (!(await exists(path.join(DATA, f)))) err('missing ' + f);

// every texture id referenced by a material (maps or uniforms, anywhere in the descriptor)
const texRefs = new Map();
const walk = (v, where) => {
  if (!v || typeof v !== 'object') return;
  if (Array.isArray(v)) { v.forEach((x) => walk(x, where)); return; }
  if (typeof v.tex === 'string') texRefs.set(v.tex, where);
  if (typeof v.texture === 'string') texRefs.set(v.texture, where);
  for (const k of Object.keys(v)) walk(v[k], where);
};
for (const [id, m] of Object.entries(materials)) { walk(m.maps, id); walk(m.uniforms, id); }
for (const [t, where] of texRefs) {
  const d = textures[t];
  if (!d) { err(`texture ${t} (used by ${where}) missing from textures.json`); continue; }
  if (d.error) { err(`texture ${t} failed to export: ${d.error}`); continue; }
  const f = d.file ? path.join(DATA, d.file) : d.src ? path.join(ASSETS, d.src.replace(/^\/assets\//, '')) : null;
  if (!f || !(await exists(f))) err(`texture ${t} file not found: ${d.file || d.src}`);
}
for (const [id, m] of Object.entries(materials)) {
  for (const g of Object.values(m.glsl || {})) if (typeof g === 'string' && !(await exists(path.join(DATA, g)))) err(`material ${id}: missing ${g}`);
}

const perGroup = {}, perCell = {};
const bump = (o, k) => (o[k] ||= { chunks: 0, tris: 0, inst: 0, verts: 0, bytes: 0 });
const lodCount = {}, ids = new Set();
let usedMats = new Set();
for (const c of manifest.chunks) {
  if (ids.has(c.id)) err('duplicate chunk id ' + c.id); ids.add(c.id);
  if (!materials[c.material]) err(`chunk ${c.id}: unknown material ${c.material}`); else usedMats.add(c.material);
  if (!manifest.cells.some((x) => x.i === c.cell)) err(`chunk ${c.id}: unknown cell ${c.cell}`);
  if (!['detail', 'ground', 'far', 'always'].includes(c.lod)) err(`chunk ${c.id}: bad lod ${c.lod}`);
  let buf;
  try { buf = await fs.readFile(path.join(DATA, c.file)); } catch { err(`chunk ${c.id}: ${c.file} missing`); continue; }
  const view = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const fits = (what, off, n) => { if (off % 4) err(`chunk ${c.id}: ${what} offset ${off} not 4-aligned`); if (off < 0 || off + n > buf.length) { err(`chunk ${c.id}: ${what} [${off}, ${off + n}) exceeds file size ${buf.length}`); return false; } return true; };
  let pos = null;
  for (const a of c.attributes) {
    const n = c.vertexCount * a.itemSize * SIZE[a.type];
    if (!fits('attribute ' + a.name, a.offset, n)) continue;
    if (a.name === 'position' && a.type === 'f32') {
      pos = a;
      for (let i = 0; i < c.vertexCount * 3; i++) { const v = view.getFloat32(a.offset + i * 4, true); if (!Number.isFinite(v)) { err(`chunk ${c.id}: non-finite position`); break; } if (v < c.bbox[i % 3] - 0.01 && !c.instances || v > c.bbox[3 + i % 3] + 0.01 && !c.instances) { err(`chunk ${c.id}: position outside bbox`); break; } }
    }
  }
  if (!pos) err(`chunk ${c.id}: no f32 position attribute`);
  const isz = SIZE[c.index.type];
  if (fits('index', c.index.offset, c.indexCount * isz)) {
    for (let i = 0; i < c.indexCount; i++) { const v = isz === 2 ? view.getUint16(c.index.offset + i * 2, true) : view.getUint32(c.index.offset + i * 4, true); if (v >= c.vertexCount) { err(`chunk ${c.id}: index ${v} >= vertexCount ${c.vertexCount}`); break; } }
  }
  if (c.indexCount % 3) err(`chunk ${c.id}: indexCount not a multiple of 3`);
  let tris = c.indexCount / 3, inst = 0;
  if (c.instances) {
    const n = c.instances.count;
    fits('matrices', c.instances.matrixOffset, n * 64);
    for (const a of c.instances.attributes) fits('instance attribute ' + a.name, a.offset, n * a.itemSize * SIZE[a.type]);
    inst = tris * n; tris = 0;
    // sanity: the last matrix' bottom row is (0,0,0,1)
    if (c.instances.matrixOffset + n * 64 <= buf.length && n) { const o = c.instances.matrixOffset + (n - 1) * 64; if (Math.abs(view.getFloat32(o + 60, true) - 1) > 1e-4) err(`chunk ${c.id}: last instance matrix looks wrong`); }
  }
  for (const [o, k] of [[perGroup, c.group], [perCell, 'cell ' + c.cell + ' (' + (manifest.cells.find((x) => x.i === c.cell)?.id) + ')']]) { const s = bump(o, k); s.chunks++; s.tris += tris; s.inst += inst; s.verts += c.vertexCount; s.bytes += buf.length; }
  lodCount[c.lod] = (lodCount[c.lod] || 0) + 1;
}

const fmt = (s) => `chunks ${String(s.chunks).padStart(5)}  tris ${(s.tris / 1e6).toFixed(2).padStart(6)}M  instanced ${(s.inst / 1e6).toFixed(2).padStart(5)}M  verts ${(s.verts / 1e6).toFixed(2).padStart(5)}M  ${(s.bytes / 1048576).toFixed(1).padStart(7)} MB`;
console.log('per group');
for (const [k, s] of Object.entries(perGroup)) console.log('  ' + k.padEnd(14) + fmt(s));
console.log('per cell');
for (const [k, s] of Object.entries(perCell).sort()) console.log('  ' + k.padEnd(14) + fmt(s));
console.log('lod modes', JSON.stringify(lodCount));
const T = Object.values(perGroup).reduce((a, s) => ({ chunks: a.chunks + s.chunks, tris: a.tris + s.tris, inst: a.inst + s.inst, verts: a.verts + s.verts, bytes: a.bytes + s.bytes }), { chunks: 0, tris: 0, inst: 0, verts: 0, bytes: 0 });
console.log('TOTAL'.padEnd(16) + fmt(T) + `  => ${((T.tris + T.inst) / 1e6).toFixed(2)}M triangles incl. instances`);
const coll = await json('collision.json'), lights = await json('lights.json');
console.log(`materials ${Object.keys(materials).length}, textures ${Object.keys(textures).length}, collision boxes ${coll.boxes.length} circles ${coll.circles.length}, lights ${lights.length}`);

// ---------------------------------------------------------------------------------------------------------------
// vehicles
const notes = [];
if (await exists(path.join(DATA, 'vehicles', 'index.json'))) {
  const vi = await json('vehicles/index.json');
  for (const t of vi.types) {
    const v = await json(t.json);
    let buf; try { buf = await fs.readFile(path.join(DATA, v.file)); } catch { err(`vehicle ${t.type}: ${v.file} missing`); continue; }
    const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
    let tris = 0;
    v.meshes.forEach((m, mi) => {
      const w = `vehicle ${t.type} mesh ${mi} (${m.role}/${m.slot || m.part})`;
      if (!m.material || !materials[m.material]) err(`${w}: unknown material ${m.material}`); else usedMats.add(m.material);
      for (const a of m.attributes) { const n = m.vertexCount * a.itemSize * SIZE[a.type]; if (a.offset % 4 || a.offset + n > buf.length) err(`${w}: attribute ${a.name} out of range`); }
      const isz = SIZE[m.index.type], io = m.index.offset;
      if (io + m.indexCount * isz > buf.length) { err(`${w}: index out of range`); return; }
      for (let i = 0; i < m.indexCount; i++) { const x = isz === 2 ? dv.getUint16(io + i * 2, true) : dv.getUint32(io + i * 4, true); if (x >= m.vertexCount) { err(`${w}: index ${x} >= ${m.vertexCount}`); break; } }
      if (m.role === 'body' || m.role === 'door' || m.role === 'wheel') tris += m.indexCount / 3;
    });
    if (v.wheelPlacements.length !== 4) err(`vehicle ${t.type}: ${v.wheelPlacements.length} wheel placements`);
    for (const [ax, parts] of Object.entries(v.wheelMeshes)) for (const [pt, mi] of Object.entries(parts)) if (!v.meshes[mi] || v.meshes[mi].role !== 'wheel') err(`vehicle ${t.type}: wheelMeshes.${ax}.${pt} -> ${mi} is not a wheel mesh`);
    for (const l of v.lods) for (const mi of l.meshes) if (!v.meshes[mi]) err(`vehicle ${t.type}: ${l.name} references mesh ${mi}`);
    for (const [slot, mid] of Object.entries(v.lampMaterials)) { if (!materials[mid]) err(`vehicle ${t.type}: lamp material ${slot} -> ${mid} missing`); else usedMats.add(mid); }
    for (const mid of [v.paint.material, v.paint.instancedMaterial, v.plate.litMaterial]) if (mid) usedMats.add(mid);
    if (!v.anchors.head || !v.anchors.tail || !v.anchors.seat || !v.anchors.door) err(`vehicle ${t.type}: anchors incomplete`);
    if (v.isPolice && !v.anchors.bar) err(`vehicle ${t.type}: police car without light-bar anchor`);
    console.log(`vehicle ${t.type.padEnd(9)} meshes ${String(v.meshes.length).padStart(3)}  tris(body+doors+wheels) ${String(tris | 0).padStart(6)}  ${(buf.length / 1048576).toFixed(2)} MB  dims ${v.dims.length}x${v.dims.width}x${v.dims.height}`);
  }
} else notes.push('vehicles not exported (run pnpm godot:export --only=vehicles)');

// characters + mocap
if (await exists(path.join(DATA, 'characters', 'index.json'))) {
  const ci = await json('characters/index.json'), rig = await json('characters/rig.json'), mc = await json('characters/mocap.json');
  const names = new Set(rig.bones.map((b) => b.name));
  rig.bones.forEach((b, i) => { if (b.parent && (!names.has(b.parent) || b.parentIndex >= i)) err(`rig: bone ${b.name} has bad parent ${b.parent}`); });
  for (const b of mc.bones) if (!names.has(b)) err(`mocap bone ${b} not in rig`);
  let frames = 0;
  for (const [name, c] of Object.entries(mc.clips)) {
    const nb = mc.bones.length;
    if (c.quats.length !== c.frames * nb * 4) err(`clip ${name}: quats ${c.quats.length} != ${c.frames}*${nb}*4`);
    if (c.hipsPos.length !== c.frames * 3) err(`clip ${name}: hipsPos length`);
    if (c.contacts.length !== c.frames) err(`clip ${name}: contacts length`);
    if (c.rootMotion && c.rootMotion.length !== c.frames * 3) err(`clip ${name}: rootMotion length`);
    for (let f = 0; f < c.frames; f++) for (let b = 0; b < nb; b++) { const o = (f * nb + b) * 4, l = Math.hypot(c.quats[o], c.quats[o + 1], c.quats[o + 2], c.quats[o + 3]); if (Math.abs(l - 1) > 0.01) { err(`clip ${name}: frame ${f} bone ${b} quaternion length ${l.toFixed(3)}`); f = c.frames; break; } }
    frames += c.frames;
  }
  for (const [k, m] of Object.entries(ci.models)) if (!(await exists(path.join(ASSETS, m.glb)))) err(`character ${k}: ${m.glb} not in godot/assets`);
  for (const [k, h] of Object.entries(ci.hero)) if (!(await exists(path.join(ASSETS, h.glb)))) err(`hero ${k}: ${h.glb} not in godot/assets`);
  for (const [k, id] of Object.entries(ci.materials)) if (!materials[id]) err(`character material ${k} -> ${id} missing`); else usedMats.add(id);
  console.log(`characters: rig ${rig.bones.length} bones, ${Object.keys(mc.clips).length} clips / ${frames} frames, ${Object.keys(ci.models).length} glb models, ${Object.keys(ci.materials).length} materials`);
} else notes.push('characters not exported (run pnpm godot:export --only=mocap)');

// audio
if (await exists(path.join(DATA, 'audio.json'))) {
  const au = await json('audio.json');
  const readWav = async (rel) => {
    const b = await fs.readFile(path.join(DATA, rel)), dv = new DataView(b.buffer, b.byteOffset, b.byteLength);
    if (b.toString('latin1', 0, 4) !== 'RIFF' || b.toString('latin1', 8, 12) !== 'WAVE') throw new Error('not a wav');
    const ch = dv.getUint16(22, true), sr = dv.getUint32(24, true), bits = dv.getUint16(34, true), n = dv.getUint32(40, true) / (ch * 2);
    if (bits !== 16 || sr !== au.sampleRate) throw new Error(`format ${sr} Hz ${bits} bit`);
    const c = Array.from({ length: ch }, () => new Float32Array(n));
    for (let i = 0; i < n; i++) for (let k = 0; k < ch; k++) c[k][i] = dv.getInt16(44 + (i * ch + k) * 2, true) / 32768;
    return { c, ch, n, sr };
  };
  const stat = (c) => { let p = 0, s = 0, d = 0, nn = 0; for (const a of c) for (let i = 0; i < a.length; i++) { const v = Math.abs(a[i]); if (v > p) p = v; s += a[i] * a[i]; if (i) { d += (a[i] - a[i - 1]) ** 2; nn++; } } return { peak: p, rms: Math.sqrt(s / (c.length * c[0].length)), drms: Math.sqrt(d / Math.max(1, nn)) }; };
  let nOne = 0, nLoop = 0, worst = 0;
  const checkFile = async (label, rel, { loop = false, minPeak = 0.02, minRms = 0.002 } = {}) => {
    let w; try { w = await readWav(rel); } catch (e) { err(`${label}: ${rel}: ${e.message}`); return; }
    const s = stat(w.c);
    if (s.peak < minPeak) err(`${label}: peak ${s.peak.toFixed(4)} < ${minPeak} (silent?)`);
    if (s.rms < minRms) err(`${label}: rms ${s.rms.toFixed(5)} < ${minRms} (silent?)`);
    if (s.peak > 1.0001) err(`${label}: clipped`);
    for (const a of w.c) {
      const jump = Math.abs(a[0] - a[a.length - 1]);
      if (loop) { const ratio = jump / (s.drms + 1e-4); worst = Math.max(worst, ratio); if (ratio > 6) err(`${label}: loop seam jump ${jump.toFixed(4)} = ${ratio.toFixed(1)}x the typical sample step`); }
      else if (Math.abs(a[a.length - 1]) > 0.05) err(`${label}: one-shot ends at ${a[a.length - 1].toFixed(3)} (click)`);
    }
    return w;
  };
  for (const [name, o] of Object.entries(au.oneshots)) for (const [i, f] of o.variations.entries()) { await checkFile(`oneshot ${name}_${i}`, f.file); nOne++; }
  for (const [name, l] of Object.entries(au.loops)) {
    const files = l.kind === 'grid' ? Object.values(l.files) : [l];
    for (const f of files) { await checkFile(`loop ${name}`, f.file, { loop: true }); nLoop++; }
  }
  for (const l of au.music.layers) { await checkFile(`music ${l.intensity}`, l.file, { loop: true }); nLoop++; }
  await checkFile('street_ir', au.reverb.file, { minRms: 0.0005 });
  console.log(`audio: ${nOne} one-shot files, ${nLoop} loop/music files checked (non-silent, no clipping, ends quiet / seams continuous: worst seam ${worst.toFixed(2)}x step)`);
} else notes.push('audio not exported (run pnpm godot:export --only=audio)');
for (const n of notes) console.log('note: ' + n);
const unusedMats = Object.keys(materials).filter((m) => !usedMats.has(m));
if (unusedMats.length) warn.push(`${unusedMats.length} materials not used by any chunk, vehicle or character (stale after a partial re-run? run a full pnpm godot:export): ${unusedMats.slice(0, 6).join(', ')}`);

for (const w of warn) console.log('warning: ' + w);
if (errors.length) { console.log(`\n${errors.length} ERRORS`); for (const e of errors) console.log('  ' + e); process.exit(1); }
console.log('\nOK: all chunk offsets/sizes fit, every material and texture reference resolves');
