// Sync public/assets -> godot/assets (only what Godot needs), then bake the procedural texture sets.
//   pnpm godot:assets            copy changed files, bake procedural textures if missing/outdated
//   pnpm godot:assets --force    re-copy everything
//   pnpm godot:assets --project <dir>   sync into another Godot project folder (default: godot), e.g. a scratch copy
// Idempotent: a file is copied only when its size or mtime differs from the destination.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'public/assets');
const projArg = process.argv.indexOf('--project');
const PROJECT = projArg > 0 ? path.resolve(process.argv[projArg + 1] ?? '') : path.join(ROOT, 'godot');
if (!fs.existsSync(path.join(PROJECT, 'project.godot'))) { console.error(`[godot:assets] ${PROJECT} has no project.godot`); process.exit(1); }
const DST = path.join(PROJECT, 'assets');
const force = process.argv.includes('--force');

// What Godot needs: these folders of public/assets, less SKIP.
const INCLUDE = ['materials', 'core', 'props', 'world', 'fx', 'characters', 'ui/fonts'];
// Only the browser build uses these (paths relative to public/assets): its lead, kofi (the retro model, the detailed
// model with its textures and wardrobe); Godot's lead is characters/hero/lead.glb. A copy an earlier sync left in
// godot/assets is removed, with its .import.
const SKIP = [/^characters\/kofi\.glb$/, /^characters\/hero\/(kofi[^/]*|head_wear\.glb|spine3_wear\.glb|hero\.json)$/];
const skip = (rel) => SKIP.some((re) => re.test(rel));

let copied = 0, skipped = 0, bytes = 0, removed = 0;
function copyTree(from, to, rel) {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name), r = rel + '/' + e.name;
    if (e.isDirectory()) { copyTree(a, b, r); continue; }
    if (!e.isFile() || e.name === '.DS_Store') continue;
    if (skip(r)) {
      for (const f of [b, b + '.import']) if (fs.existsSync(f)) { fs.rmSync(f); removed++; }
      continue;
    }
    const sa = fs.statSync(a), sb = fs.existsSync(b) ? fs.statSync(b) : null;
    if (!force && sb && sb.size === sa.size && Math.abs(sb.mtimeMs - sa.mtimeMs) < 2000) { skipped++; continue; }
    fs.copyFileSync(a, b); fs.utimesSync(b, sa.atime, sa.mtime); copied++; bytes += sa.size;
  }
}
for (const rel of INCLUDE) copyTree(path.join(SRC, rel), path.join(DST, rel), rel);
console.log(`[godot:assets] copied ${copied} files (${(bytes / 1048576).toFixed(1)} MB), ${skipped} unchanged${removed ? `, removed ${removed} the browser alone uses` : ''}`);

// ---- import settings for the material scans -------------------------------------------------------
// The world shader samples them with explicit gradients at grazing angles: they need mipmaps (Godot's default for a
// 2D texture import has none, and only the colour map, which carries a source_color hint, is detected as a 3D texture),
// and VRAM compression to keep 2k sets affordable. Patch an existing .import, or write a minimal one for Godot to complete.
function patchImports(dir) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const f = path.join(dir, e.name);
    if (e.isDirectory()) { if (e.name !== '_proc') patchImports(f); continue; }
    if (!/\.(jpg|jpeg|png)$/i.test(e.name)) continue;
    const imp = f + '.import';
    if (fs.existsSync(imp)) {
      let t = fs.readFileSync(imp, 'utf8'); const o = t;
      t = t.replace(/^mipmaps\/generate=.*$/m, 'mipmaps/generate=true').replace(/^compress\/mode=.*$/m, 'compress/mode=2');
      if (t !== o) fs.writeFileSync(imp, t);
    } else {
      fs.writeFileSync(imp, '[remap]\n\nimporter="texture"\ntype="CompressedTexture2D"\n\n[params]\n\ncompress/mode=2\nmipmaps/generate=true\ndetect_3d/compress_to=0\n');
    }
  }
}
patchImports(path.join(DST, 'materials'));

// ---- humanoid retargeting for the lead and the animation packs (tools/lead/README.md) --------------------------------
// Each glb's skeleton gets a BoneMap onto SkeletonProfileHumanoid (godot/anim/*.tres, written by
// godot/tools/lead_bonemaps.gd). The importer then renames the bones to the profile's names, makes the skeleton the
// unique node %GeneralSkeleton and keeps only tracks of mapped bones, so the packs' clips play on the lead. The lead's
// rest pose is fixed to the profile's silhouette. That turns its feet about 24 degrees toe-up, so the packs' feet are
// fixed the same way (fixOnly: every other bone of the map is excluded): with the lead's feet fixed alone the toe floated
// about 9 cm at rest and the heel skidded in the walk, while fixing the packs' whole bodies bent the idle's head 13 cm
// forward (measured 15 Dec 2026, tools/lead/README.md). Only the _subresources entry of the .import is written; Godot
// completes a new .import and re-imports a changed one on its next import.
const PACK_FEET = ['LeftFoot', 'LeftToes', 'RightFoot', 'RightToes'];
const RETARGET = [
  { file: 'characters/hero/lead.glb', skeleton: 'lead_rig/Skeleton3D', boneMap: 'anim/lead_bonemap.tres', fixOnly: null },
  { file: 'characters/anim/ual1.glb', skeleton: 'Armature/Skeleton3D', boneMap: 'anim/ual_bonemap.tres', fixOnly: PACK_FEET },
  { file: 'characters/anim/ual2.glb', skeleton: 'Armature/Skeleton3D', boneMap: 'anim/ual_bonemap.tres', fixOnly: PACK_FEET },
];
let retargeted = 0, absent = 0;
for (const r of RETARGET) {
  const glb = path.join(DST, r.file);
  if (!fs.existsSync(glb)) { absent++; continue; }
  if (!fs.existsSync(path.join(PROJECT, r.boneMap))) { console.error(`[godot:assets] ${r.boneMap} is missing from ${PROJECT}; run godot/tools/lead_bonemaps.gd (tools/lead/README.md)`); process.exit(1); }
  // The silhouette fixer's filter lists the profile bones it leaves alone: here every bone the map names but fixOnly's.
  const mapped = [...fs.readFileSync(path.join(PROJECT, r.boneMap), 'utf8').matchAll(/^bone_map\/(\w+) = /gm)].map((m) => m[1]);
  if (r.fixOnly && !r.fixOnly.every((b) => mapped.includes(b))) { console.error(`[godot:assets] ${r.boneMap} does not map all of ${r.fixOnly}`); process.exit(1); }
  const filter = r.fixOnly ? mapped.filter((b) => !r.fixOnly.includes(b)) : [];
  const sub = ['_subresources={', '"nodes": {', `"PATH:${r.skeleton}": {`,
    `"retarget/bone_map": Resource("res://${r.boneMap}"),`,
    '"retarget/bone_renamer/unique_node/make_unique": true,',
    '"retarget/bone_renamer/unique_node/skeleton_name": "GeneralSkeleton",',
    '"retarget/remove_tracks/unmapped_bones": true,',
    '"retarget/rest_fixer/fix_silhouette/enable": true,',
    `"retarget/rest_fixer/fix_silhouette/filter": [${filter.map((b) => `&"${b}"`).join(', ')}]`, '}', '}', '}'].join('\n');
  const imp = glb + '.import';
  let text;
  if (!fs.existsSync(imp)) {
    text = `[remap]\n\nimporter="scene"\nimporter_version=1\ntype="PackedScene"\n\n[params]\n\n${sub}\n`;
  } else {
    const lines = fs.readFileSync(imp, 'utf8').split('\n');
    const start = lines.findIndex((l) => l.startsWith('_subresources='));
    if (start >= 0) {
      // The value runs until its braces balance.
      let depth = 0, end = start;
      for (; end < lines.length; end++) { for (const c of lines[end]) depth += c === '{' ? 1 : c === '}' ? -1 : 0; if (depth === 0) break; }
      lines.splice(start, end - start + 1, sub);
    } else {
      const params = lines.indexOf('[params]');
      if (params < 0) { console.error(`[godot:assets] ${imp} has no [params] section; delete it and run again`); process.exit(1); }
      lines.splice(params + 1, 0, '', sub);
    }
    text = lines.join('\n');
  }
  if (!fs.existsSync(imp) || fs.readFileSync(imp, 'utf8') !== text) { fs.writeFileSync(imp, text); retargeted++; }
}
console.log(`[godot:assets] humanoid retarget import settings: ${retargeted} written, ${RETARGET.length - retargeted - absent} unchanged, ${absent} not synced`);

// ---- procedural textures --------------------------------------------------------------------
// src/materials/noise.js generates the noise / crack-field textures and the procedural sets (grain, brushed,
// weave, tile, speckle, flat) at run time. Rather than port ~200 lines of noise code, run the real thing here
// and write the results as PNGs: bit-identical to the browser's textures.
const OUT = path.join(DST, 'materials/_proc');
const noiseSrc = path.join(ROOT, 'src/materials/noise.js');
const stamp = path.join(OUT, '.stamp');
const stampVal = String(fs.statSync(noiseSrc).mtimeMs);
if (!force && fs.existsSync(stamp) && fs.readFileSync(stamp, 'utf8') === stampVal) {
  console.log('[godot:assets] procedural textures up to date');
} else {
  const THREE = await import('three');
  const noise = await import(noiseSrc);
  fs.mkdirSync(OUT, { recursive: true });
  const crcT = new Int32Array(256).map((_, n) => { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; return c; });
  const crc = (buf) => { let c = -1; for (const b of buf) c = crcT[(c ^ b) & 255] ^ (c >>> 8); return (c ^ -1) >>> 0; };
  const chunk = (type, data) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); const td = Buffer.concat([Buffer.from(type), data]); const c = Buffer.alloc(4); c.writeUInt32BE(crc(td)); return Buffer.concat([len, td, c]); };
  function png(file, tex) {
    const { data, width: w, height: h } = tex.image;
    const raw = Buffer.alloc((w * 4 + 1) * h);
    for (let y = 0; y < h; y++) { raw[y * (w * 4 + 1)] = 0; Buffer.from(data.buffer, data.byteOffset + y * w * 4, w * 4).copy(raw, y * (w * 4 + 1) + 1); }
    const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 6;
    fs.writeFileSync(path.join(OUT, file), Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', zlib.deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]));
  }
  png('noise.png', noise.makeNoiseTexture());
  png('feat.png', noise.makeFeatureTexture());
  const sets = noise.makeProcSets();
  for (const [id, s] of Object.entries(sets)) { png(`${id}_alb.png`, s.alb); png(`${id}_nor.png`, s.nor); png(`${id}_arm.png`, s.arm); }
  fs.writeFileSync(stamp, stampVal);
  console.log(`[godot:assets] baked procedural textures -> godot/assets/materials/_proc (${Object.keys(sets).join(', ')}, noise, feat)`);
}
