// pnpm godot:export: opens the game in headless Chrome, runs tools/godot-export/export.js in the page and
// writes the files it sends to godot/data/. Starts Vite when nothing answers on :5173.
import { chromium } from 'playwright-core';
import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const OUT = path.join(ROOT, 'godot', 'data');
const ASSETS_OUT = path.join(ROOT, 'godot', 'assets');
let PORT = 5173, BASE = `http://localhost:${PORT}`;
const READY_TIMEOUT = 180_000;
const ALL = ['world', 'vehicles', 'mocap', 'audio'];
// --only=world,vehicles,mocap,audio re-runs parts alone (materials.json / textures.json are merged with what is on disk)
const onlyArg = process.argv.find((a) => a.startsWith('--only='));
const ONLY = onlyArg ? onlyArg.slice(7).split(',').map((x) => x.trim()).filter(Boolean) : ALL;
for (const o of ONLY) if (!ALL.includes(o)) { console.error(`unknown part "${o}" (parts: ${ALL.join(', ')})`); process.exit(2); }
const FULL = ONLY.length === ALL.length;
const PART_PATHS = { world: ['world', 'manifest.json', 'collision.json', 'lights.json', 'level.json'], vehicles: ['vehicles'], mocap: ['characters'], audio: ['audio', 'audio.json'] };
const MERGED = new Set(['materials.json', 'textures.json']);

// a server on the port counts only if it serves THIS project's exporter (another checkout may own :5173)
const up = async () => { try { const r = await fetch(BASE + '/tools/godot-export/export.js', { signal: AbortSignal.timeout(2000) }); return r.ok && /javascript/.test(r.headers.get('content-type') || ''); } catch { return false; } };
const portBusy = async (p) => { try { await fetch(`http://localhost:${p}/`, { signal: AbortSignal.timeout(1000) }); return true; } catch { return false; } };

let server = null, browser = null;
async function main() {
  const t0 = Date.now();
  if (!(await up())) {
    while (await portBusy(PORT)) PORT++;   // 5173 taken by something else: next free port
    BASE = `http://localhost:${PORT}`;
    console.log('[run] starting Vite on :' + PORT);
    const { createServer } = await import('vite');
    server = await createServer({ root: ROOT, server: { port: PORT, strictPort: true }, logLevel: 'warn' });
    await server.listen();
  } else console.log('[run] reusing the server on :' + PORT);

  const old = {};
  if (!FULL) for (const f of MERGED) { try { old[f] = JSON.parse(await fs.readFile(path.join(OUT, f), 'utf8')); } catch { old[f] = {}; } }
  if (FULL) await fs.rm(OUT, { recursive: true, force: true });
  else for (const part of ONLY) for (const rel of PART_PATHS[part]) await fs.rm(path.join(OUT, rel), { recursive: true, force: true });
  await fs.mkdir(OUT, { recursive: true });
  console.log('[run] parts: ' + ONLY.join(', '));
  const incoming = new Map();   // merged files are collected here and written at the end
  let files = 0, bytes = 0;
  const pending = new Set();   // chunked uploads in flight: path -> handle
  const handles = new Map();
  const write = async (rel, b64, last) => {
    if (MERGED.has(rel)) { const a = incoming.get(rel) || []; a.push(Buffer.from(b64, 'base64')); incoming.set(rel, a); if (last) { const m = JSON.parse(Buffer.concat(a).toString('utf8')); const merged = { ...(old[rel] || {}), ...m }; await fs.writeFile(path.join(OUT, rel), JSON.stringify(merged)); incoming.delete(rel); files++; } return; }
    const file = path.join(OUT, rel);
    if (!file.startsWith(OUT + path.sep)) throw new Error('bad path ' + rel);
    let h = handles.get(rel);
    if (!h) { await fs.mkdir(path.dirname(file), { recursive: true }); h = await fs.open(file, 'w'); handles.set(rel, h); files++; }
    const buf = Buffer.from(b64, 'base64'); bytes += buf.length;
    await h.write(buf);
    if (last) { await h.close(); handles.delete(rel); }
  };

  browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--enable-gpu', '--ignore-gpu-blocklist'] });
  const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
  const errors = [];
  page.on('console', (m) => { if (m.type() === 'error') { errors.push(m.text()); console.log('[page error] ' + m.text().slice(0, 400)); } else if (m.text().startsWith('[export]')) console.log(m.text()); });
  page.on('pageerror', (e) => { errors.push(String(e)); console.log('[page exception] ' + String(e).slice(0, 400)); });
  await page.exposeFunction('__godotWrite', write);

  console.log('[run] loading the game (20-60 s)');
  await page.goto(`${BASE}/?noaudio=1`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ready === true, null, { timeout: READY_TIMEOUT, polling: 500 });
  console.log(`[run] game ready after ${((Date.now() - t0) / 1000).toFixed(0)} s; exporting`);

  const stats = await page.evaluate(async (only) => {
    const { exportWorld } = await import('/tools/godot-export/export.js');
    const SLICE = 3 * 1024 * 1024;
    const toB64 = (u8) => new Promise((res, rej) => { const r = new FileReader(); r.onload = () => res(String(r.result).slice(String(r.result).indexOf(',') + 1)); r.onerror = rej; r.readAsDataURL(new Blob([u8])); });
    const send = async (path, data) => {
      const u8 = typeof data === 'string' ? new TextEncoder().encode(data) : new Uint8Array(data);
      if (!u8.length) { await window.__godotWrite(path, '', true); return; }
      for (let o = 0; o < u8.length; o += SLICE) await window.__godotWrite(path, await toB64(u8.subarray(o, Math.min(u8.length, o + SLICE))), o + SLICE >= u8.length);
    };
    return await exportWorld(window.__G, send, { only, log: (...a) => console.log('[export] ' + a.join(' ').replace(/^\[export\]\s*/, '')) });
  }, ONLY);

  // textures referenced by /assets path: copy the files next to the data, godot/assets/<path under /assets/>
  const tex = JSON.parse(await fs.readFile(path.join(OUT, 'textures.json'), 'utf8'));
  if (stats.vehicles !== undefined) console.log(`vehicles ${stats.vehicles}`);
  if (stats.mocapClips !== undefined) console.log(`mocap clips ${stats.mocapClips} (${stats.mocapFrames} frames)`);
  if (stats.audio) console.log(`audio: ${stats.audio.oneshots} one-shots, ${stats.audio.loops} loops`);
  let copied = 0;
  for (const t of Object.values(tex)) {
    if (!t.src) continue;
    const rel = t.src.replace(/^\/assets\//, '');
    const from = path.join(ROOT, 'public', 'assets', rel), to = path.join(ASSETS_OUT, rel);
    await fs.mkdir(path.dirname(to), { recursive: true });
    try { await fs.copyFile(from, to); copied++; } catch (e) { console.log('[run] missing asset ' + from); }
  }

  // characters: the game's own skinned .glb files (and the lead's textures) go next to the other copied assets
  if (ONLY.includes('mocap')) await fs.cp(path.join(ROOT, 'public', 'assets', 'characters'), path.join(ASSETS_OUT, 'characters'), { recursive: true });

  // manifest: pointers to the later parts, and the custom shader list from the merged materials
  const mats = JSON.parse(await fs.readFile(path.join(OUT, 'materials.json'), 'utf8'));
  const custom = {};
  for (const [id, m] of Object.entries(mats)) {
    if (!m.shader || m.family === 'rf') continue;
    const c = (custom[m.shader] ||= { family: m.family, materials: [], uniforms: new Set(), glsl: m.glsl });
    c.materials.push(id); for (const k of Object.keys(m.uniforms || {})) c.uniforms.add(k);
  }
  const exists = (f) => fs.access(path.join(OUT, f)).then(() => true, () => false);
  try {
    const man = JSON.parse(await fs.readFile(path.join(OUT, 'manifest.json'), 'utf8'));
    man.customShaders = Object.fromEntries(Object.entries(custom).map(([k, v]) => [k, { family: v.family, materials: v.materials, uniforms: [...v.uniforms], glsl: v.glsl }]));
    for (const [k, f] of [['vehicles', 'vehicles/index.json'], ['characters', 'characters/index.json'], ['audio', 'audio.json'], ['textures', 'textures.json'], ['materials', 'materials.json']]) if (await exists(f)) man[k] = f;
    await fs.writeFile(path.join(OUT, 'manifest.json'), JSON.stringify(man));
  } catch { console.log('[run] no manifest.json to update (run the world part first)'); }

  const mb = (bytes / 1048576).toFixed(1);
  const tris = (stats.triangles || 0) + (stats.instancedTriangles || 0);
  console.log('\n=== godot export summary ===');
  console.log(`chunks ${stats.chunks} (${stats.instancedChunks} instanced), triangles ${(stats.triangles / 1e6).toFixed(2)}M plain + ${(stats.instancedTriangles / 1e6).toFixed(2)}M instanced = ${(tris / 1e6).toFixed(2)}M`);
  console.log(`materials ${stats.materials}, textures ${stats.textures} (${copied} copied from /assets), files ${files}, ${mb} MB written`);
  for (const [g, s] of Object.entries(stats.groups)) console.log(`  ${g.padEnd(12)} chunks ${String(s.chunks).padStart(5)}  tris ${(s.triangles / 1e6).toFixed(2)}M  inst ${(s.instancedTriangles / 1e6).toFixed(2)}M`);
  const live = Object.entries(stats.liveTriangles || {}).map(([k, v]) => `${k} ${(v / 1e6).toFixed(2)}M`).join(', ');
  console.log('live scene triangles by group: ' + live + `; total ${(Object.values(stats.liveTriangles || {}).reduce((a, b) => a + b, 0) / 1e6).toFixed(2)}M`);
  console.log('skipped objects', (stats.skippedNames || []).join(' | '));
  if (stats.collision) console.log('collision', JSON.stringify(stats.collision), 'lights', stats.lights, 'lights by cat', JSON.stringify(stats.lightsByCat));
  console.log('skipped', JSON.stringify(stats.skipped), 'skipped groups', (stats.skippedGroups || []).join(','));
  
  if (stats.unsupportedTextures.length) console.log('unsupported textures', stats.unsupportedTextures.join(', '));
  console.log('custom shaders:'); for (const [k, v] of Object.entries(custom)) console.log(`  ${k} [${v.family}] x${v.materials.length}: ${[...v.uniforms].join(', ')}`);
  console.log(`page errors: ${errors.length}; total ${((Date.now() - t0) / 1000).toFixed(0)} s`);
  await fs.writeFile(path.join(OUT, 'export_stats.json'), JSON.stringify(stats, null, 1));
}

main().then(async () => { await browser?.close(); await server?.close(); process.exit(0); },
  async (e) => { console.error('[run] FAILED: ' + (e && e.stack || e)); try { await browser?.close(); await server?.close(); } catch { /* */ } process.exit(1); });
