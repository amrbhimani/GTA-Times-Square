// Sync public/assets -> godot/assets (only what Godot needs), then bake the procedural texture sets.
//   pnpm godot:assets            copy changed files, bake procedural textures if missing/outdated
//   pnpm godot:assets --force    re-copy everything
// Idempotent: a file is copied only when its size or mtime differs from the destination.
import fs from 'node:fs';
import path from 'node:path';
import zlib from 'node:zlib';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'public/assets');
const DST = path.join(ROOT, 'godot/assets');
const force = process.argv.includes('--force');

// What Godot needs. A string is a whole folder; { dir, only } copies just the listed sub-folders.
const INCLUDE = ['materials', 'core', 'props', 'world', 'fx', 'characters', 'ui/fonts'];

let copied = 0, skipped = 0, bytes = 0;
function copyTree(from, to) {
  if (!fs.existsSync(from)) return;
  fs.mkdirSync(to, { recursive: true });
  for (const e of fs.readdirSync(from, { withFileTypes: true })) {
    const a = path.join(from, e.name), b = path.join(to, e.name);
    if (e.isDirectory()) { copyTree(a, b); continue; }
    if (!e.isFile() || e.name === '.DS_Store') continue;
    const sa = fs.statSync(a), sb = fs.existsSync(b) ? fs.statSync(b) : null;
    if (!force && sb && sb.size === sa.size && Math.abs(sb.mtimeMs - sa.mtimeMs) < 2000) { skipped++; continue; }
    fs.copyFileSync(a, b); fs.utimesSync(b, sa.atime, sa.mtime); copied++; bytes += sa.size;
  }
}
for (const rel of INCLUDE) copyTree(path.join(SRC, rel), path.join(DST, rel));
console.log(`[godot:assets] copied ${copied} files (${(bytes / 1048576).toFixed(1)} MB), ${skipped} unchanged`);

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
