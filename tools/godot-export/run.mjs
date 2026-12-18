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
// The materials a part owns in the merged materials.json, so that re-running the part alone replaces them instead of
// keeping the ones an earlier run of it wrote (characters.js names every character material ch_*). A part not listed
// here only ever adds; a full export starts from nothing.
const OWNS = { mocap: (id) => id.startsWith('ch_') };
// pnpm godot:export -- --only=mocap also bakes the lead's clips (godot/tools/lead_mocap_bake.gd: mocap.json -> Godot
// Animations on his skeleton, res://data/characters/lead_mocap.res); a headless Godot that hangs is stopped after this long
const BAKE_TIMEOUT_MS = 300_000;

// a server on the port counts only if it serves THIS project's exporter (another checkout may own :5173)
const up = async () => { try { const r = await fetch(BASE + '/tools/godot-export/export.js', { signal: AbortSignal.timeout(2000) }); return r.ok && /javascript/.test(r.headers.get('content-type') || ''); } catch { return false; } };
const portBusy = async (p) => { try { await fetch(`http://localhost:${p}/`, { signal: AbortSignal.timeout(1000) }); return true; } catch { return false; } };

// the entries of a merged file on disk that a partial re-run keeps: not the materials of a re-run part that it no longer
// writes (OWNS), nor the textures that only those dropped materials used
const pruned = { materials: [], textures: [] };
let droppedTex = null;
function keep(rel, before, now) {
  if (rel === 'materials.json') {
    const out = {}, gone = [];
    for (const [id, m] of Object.entries(before)) {
      if (!now[id] && ONLY.some((p) => OWNS[p]?.(id))) { gone.push(m); pruned.materials.push(id); } else out[id] = m;
    }
    const texOf = (m) => { const s = new Set(); const walk = (o) => { if (typeof o === 'string') s.add(o); else if (o && typeof o === 'object') for (const v of Object.values(o)) walk(v); }; walk(m.maps); walk(m.uniforms); return s; };
    const live = new Set();
    for (const m of [...Object.values(out), ...Object.values(now)]) for (const t of texOf(m)) live.add(t);
    droppedTex = new Set();
    for (const m of gone) for (const t of texOf(m)) if (!live.has(t)) droppedTex.add(t);
    return out;
  }
  if (rel === 'textures.json') {
    if (droppedTex === null) throw new Error('textures.json arrived before materials.json: the prune needs the materials first');
    const out = {};
    for (const [id, t] of Object.entries(before)) { if (droppedTex.has(id) && !now[id]) pruned.textures.push(id); else out[id] = t; }
    return out;
  }
  return before;
}

// the lead's clips, baked in Godot from the mocap.json just written; fails the export when the bake fails
async function bakeLead() {
  const { spawn } = await import('node:child_process');
  const args = ['--headless', '--path', path.join(ROOT, 'godot'), '--script', 'res://tools/lead_mocap_bake.gd'];
  console.log('[run] baking the lead\'s clips: godot ' + args.join(' '));
  await new Promise((resolve, reject) => {
    const p = spawn(process.env.GODOT || 'godot', args, { stdio: ['ignore', 'pipe', 'pipe'] });
    let out = '';
    p.stdout.on('data', (d) => { out += d; });
    p.stderr.on('data', (d) => { out += d; });
    const timer = setTimeout(() => { p.kill('SIGKILL'); reject(new Error(`lead bake: no exit after ${BAKE_TIMEOUT_MS / 1000} s\n${out}`)); }, BAKE_TIMEOUT_MS);
    p.on('error', (e) => { clearTimeout(timer); reject(new Error('lead bake: cannot start godot (' + e.message + '); set GODOT to its path')); });
    p.on('exit', (code) => {
      clearTimeout(timer);
      const line = out.split('\n').find((l) => l.startsWith('lead_mocap_bake:'));
      if (code === 0 && line && !/ERROR/.test(out)) { console.log('[run] ' + line); resolve(); } else reject(new Error(`lead bake failed (exit ${code})\n${out}`));
    });
  });
}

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
  const received = {};   // the merged files as this run sent them, written after the export (materials first: see keep())
  const write = async (rel, b64, last) => {
    if (MERGED.has(rel)) { const a = incoming.get(rel) || []; a.push(Buffer.from(b64, 'base64')); incoming.set(rel, a); if (last) { received[rel] = JSON.parse(Buffer.concat(a).toString('utf8')); incoming.delete(rel); files++; } return; }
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
  await page.goto(`${BASE}/?noaudio=1&stream=0`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__ready === true, null, { timeout: READY_TIMEOUT, polling: 500 });
  console.log(`[run] game ready after ${((Date.now() - t0) / 1000).toFixed(0)} s; exporting`);

  const stats = await page.evaluate(async (only) => {
    // Freeze this disposable tab once its assets are ready. A world-only bake
    // needs a stable snapshot during thousands of asynchronous file writes.
    if (only.length === 1 && only[0] === 'world') {
      const frame = window.requestAnimationFrame.bind(window);
      window.requestAnimationFrame = () => 0;
      await new Promise(frame);
    }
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

  for (const rel of ['materials.json', 'textures.json']) {
    if (!received[rel]) throw new Error(`the export sent no ${rel}`);
    await fs.writeFile(path.join(OUT, rel), JSON.stringify({ ...keep(rel, old[rel] || {}, received[rel]), ...received[rel] }));
  }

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

  // (the character .glb files are copied by pnpm godot:assets, which leaves out what only the browser uses)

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

  if (pruned.materials.length || pruned.textures.length) console.log(`[run] dropped ${pruned.materials.length} materials and ${pruned.textures.length} textures an earlier run of ${ONLY.join(', ')} wrote and this one does not`);
  if (ONLY.includes('mocap')) await bakeLead();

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
