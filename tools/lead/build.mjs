// Stage 2 (build) of the lead pipeline: from the inputs pinned in lock.json (fetched by pnpm lead:fetch) to
//   public/assets/characters/hero/lead.glb      the playable lead (Blender + MPFB, build_character.py)
//   public/assets/characters/anim/ual1.glb      Quaternius Universal Animation Library 1, clips the game can use
//   public/assets/characters/anim/ual2.glb      Quaternius Universal Animation Library 2, clips the game can use
// and tools/lead/build/report.json (triangles, textures, sizes, clips). Every output is checked against the budgets and
// the contract in recipe.json; any failure stops the build and nothing is copied to public/assets.
//   pnpm lead:build
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { readGlb, writeGlb, removeNodes, prune, measure, setBufferView, stripJpegSegments } from './lib/glb.mjs';
import { inputPath, unpackedPath } from './fetch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const BUILD = path.join(HERE, 'build');
const PUBLIC = path.join(ROOT, 'public/assets/characters');
const lock = JSON.parse(fs.readFileSync(path.join(HERE, 'lock.json'), 'utf8'));
const recipe = JSON.parse(fs.readFileSync(path.join(HERE, 'recipe.json'), 'utf8'));
const rel = (p) => path.relative(ROOT, p);
const fail = (msg) => { console.error(`[lead:build] ERROR: ${msg}`); process.exit(1); };

// ---- inputs ---------------------------------------------------------------------------------------------------------
for (const e of lock.inputs) {
  const f = inputPath(e);
  if (!fs.existsSync(f)) fail(`${rel(f)} is missing. Run pnpm lead:fetch${e.manual ? ` (manual download: ${e.url})` : ''}.`);
  const h = crypto.createHash('sha256').update(fs.readFileSync(f)).digest('hex');
  if (h !== e.sha256) fail(`${rel(f)} has sha256 ${h}, lock.json says ${e.sha256}. Delete it and run pnpm lead:fetch.`);
  if (e.unpack) {
    const stamp = path.join(unpackedPath(e), '.sha256');
    if (!fs.existsSync(stamp) || fs.readFileSync(stamp, 'utf8') !== e.sha256) fail(`${rel(unpackedPath(e))} is not unpacked from the pinned zip. Run pnpm lead:fetch.`);
  }
}
fs.rmSync(BUILD, { recursive: true, force: true });
fs.mkdirSync(BUILD, { recursive: true });

// ---- character ------------------------------------------------------------------------------------------------------
const blender = process.env.BLENDER || 'blender';
try {
  execFileSync(blender, ['-b', '--factory-startup', '--python-exit-code', '1', '--python', path.join(HERE, 'build_character.py'), '--',
    path.join(HERE, 'recipe.json'), path.join(HERE, 'cache/unpacked'), path.join(HERE, 'cache/inputs'), BUILD],
  { stdio: ['ignore', fs.openSync(path.join(BUILD, 'blender.log'), 'w'), 'inherit'] });
} catch {
  const log = fs.existsSync(path.join(BUILD, 'blender.log')) ? fs.readFileSync(path.join(BUILD, 'blender.log'), 'utf8') : '';
  fail(`Blender failed: ${(log.match(/BUILD ERROR: .*/) ?? ['see ' + rel(path.join(BUILD, 'blender.log'))])[0]}`);
}
const ch = recipe.character, budget = recipe.budgets;
const lead = readGlb(fs.readFileSync(path.join(BUILD, 'lead.glb')), 'lead.glb');

// Hair, beard, brows and lashes are alpha-tested cards, and the eyes' cornea shell is mapped to a transparent patch of
// the eye texture: glTF MASK, which Godot imports as alpha scissor. Blender writes BLEND for any material that reads
// alpha, so the mode is set here. Everything else is opaque.
const parts = Object.fromEntries(ch.parts.map((p) => [`lead_${p.name}`, p]));
for (const m of lead.json.materials) {
  const p = parts[m.name];
  if (!p) fail(`lead.glb material ${m.name} is not a part in recipe.json`);
  delete m.alphaMode; delete m.alphaCutoff;
  if (p.surface === 'alpha_tested') { m.alphaMode = 'MASK'; m.alphaCutoff = p.alpha_cutoff ?? ch.alpha_cutoff; }
}

// Blender writes an sRGB ICC profile (APP2) and its own APP1 block into JPEGs; Godot 4.7.2 fails to load a JPEG
// that carries that profile ("_jpeg_turbo_mem_loader_func" error), and glTF colour textures are sRGB by definition.
const APP1 = 0xe1, APP2 = 0xe2;
for (const im of lead.json.images) {
  if (im.mimeType !== 'image/jpeg') continue;
  const bv = lead.json.bufferViews[im.bufferView];
  setBufferView(lead, im.bufferView, stripJpegSegments(lead.bin.subarray(bv.byteOffset ?? 0, (bv.byteOffset ?? 0) + bv.byteLength), [APP1, APP2]));
}
Object.assign(lead, prune(lead));

// Contract: one skin with the rig's bones, every part present, budgets met.
const errors = [];
if ((lead.json.skins ?? []).length !== 1) errors.push(`lead.glb has ${(lead.json.skins ?? []).length} skins, expected 1`);
else if (lead.json.skins[0].joints.length !== ch.rig_bones) errors.push(`lead.glb skin has ${lead.json.skins[0].joints.length} joints, expected ${ch.rig_bones}`);
const leadOut = writeGlb(lead);
const m = measure(lead);
for (const p of ch.parts) if (!m.meshes.some((x) => x.name === `lead_${p.name}`)) errors.push(`lead.glb has no mesh lead_${p.name}`);
const foot = m.meshes.find((x) => x.name === `lead_${budget.footwear_part}`)?.triangles ?? 0;
if (m.triangles > budget.triangles_total) errors.push(`lead.glb has ${m.triangles} triangles, budget ${budget.triangles_total}`);
if (foot > budget.triangles_footwear) errors.push(`footwear has ${foot} triangles, budget ${budget.triangles_footwear}`);
for (const im of m.images) {
  if (Math.max(im.width, im.height) > budget.texture_max) errors.push(`texture ${im.name} is ${im.width}x${im.height}, budget ${budget.texture_max}`);
  if (!im.alpha && im.format !== 'jpeg') errors.push(`texture ${im.name} has no alpha but is ${im.format}, expected JPEG`);
}
if (leadOut.length > budget.glb_bytes) errors.push(`lead.glb is ${leadOut.length} bytes, budget ${budget.glb_bytes}`);
if (errors.length) fail(`lead.glb breaks the contract or a budget:\n- ${errors.join('\n- ')}`);

// ---- animations -----------------------------------------------------------------------------------------------------
const anims = [];
for (const a of recipe.animations) {
  const [group, inner] = [a.source.split('/')[0], a.source.slice(a.source.indexOf('/') + 1)];
  const src = path.join(HERE, 'cache/unpacked', group, inner);
  if (!fs.existsSync(src)) fail(`${rel(src)} not found in the unpacked ${group} zip`);
  const g = readGlb(fs.readFileSync(src), a.source);
  const names = g.json.animations.map((x) => x.name);
  if (names.length !== a.clips) fail(`${a.source} has ${names.length} clips, recipe.json expects ${a.clips}`);
  const missing = a.drop.filter((d) => !names.includes(d));
  if (missing.length) fail(`${a.source}: clips to drop not found: ${missing.join(', ')}`);
  // The mannequin mesh is not needed: the importer builds the skeleton from the skin, which stays.
  removeNodes(g.json, g.json.nodes.flatMap((n, i) => (n.mesh !== undefined ? [i] : [])));
  g.json.animations = g.json.animations.filter((x) => !a.drop.includes(x.name));
  const out = writeGlb(prune(g));
  fs.writeFileSync(path.join(BUILD, a.out), out);
  anims.push({ out: a.out, source: a.source, bytes_in: fs.statSync(src).size, bytes: out.length, clips: g.json.animations.map((x) => x.name) });
}

// ---- publish --------------------------------------------------------------------------------------------------------
fs.writeFileSync(path.join(BUILD, 'lead.glb'), leadOut);
fs.mkdirSync(path.join(PUBLIC, 'hero'), { recursive: true });
fs.mkdirSync(path.join(PUBLIC, 'anim'), { recursive: true });
fs.copyFileSync(path.join(BUILD, 'lead.glb'), path.join(PUBLIC, 'hero/lead.glb'));
for (const a of anims) fs.copyFileSync(path.join(BUILD, a.out), path.join(PUBLIC, 'anim', a.out));

const info = JSON.parse(fs.readFileSync(path.join(BUILD, 'character.json'), 'utf8'));
const sha = (b) => crypto.createHash('sha256').update(b).digest('hex');
const report = {
  lead: { bytes: leadOut.length, sha256: sha(leadOut), triangles: m.triangles, meshes: m.meshes, images: m.images, ...info },
  animations: anims.map((a) => ({ ...a, sha256: sha(fs.readFileSync(path.join(BUILD, a.out))) })),
};
fs.writeFileSync(path.join(BUILD, 'report.json'), JSON.stringify(report, null, 1) + '\n');
console.log(`[lead:build] lead.glb ${(leadOut.length / 1048576).toFixed(2)} MB, ${m.triangles} triangles (${m.meshes.map((x) => `${x.name.slice(5)} ${x.triangles}`).join(', ')})`);
for (const a of anims) console.log(`[lead:build] ${a.out} ${(a.bytes / 1048576).toFixed(2)} MB, ${a.clips.length} clips`);
console.log(`[lead:build] wrote ${rel(path.join(PUBLIC, 'hero/lead.glb'))}, ${rel(path.join(PUBLIC, 'anim'))}/, report ${rel(path.join(BUILD, 'report.json'))}`);
