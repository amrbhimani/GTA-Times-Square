// Boot, module loading, the frame loop, and the test harness hooks.
// See docs/CONTRACT.md for the interface every module implements.
import * as THREE from 'three';
import { brandImage } from './core/brand.js';
import { readParams, makeRng, makeEvents, pickQuality } from './core/util.js';
import { makeAssets } from './core/assets.js';
import { makeCollision } from './core/collision.js';
import { expand, loadIsland } from './data/manhattan.js';
import { makeGround } from './core/ground.js';
import { loadTerrain } from './core/terrain.js';
import { makeInput } from './core/input.js';
import { makeStubMats } from './core/stub_mats.js';
import { makeTod } from './core/tod.js';
import { makeVertical } from './core/vertical.js';
import { keyOf } from './game/bindings.js';   // (the one table of controls)
import { makeLod } from './world/lod.js';
import { makePhone } from './phone/link.js';
import { makeGovernor } from './render/governor.js';
// Levels. ?level=<id> picks one; the city (src/data/city.js: Times Square, the west side and the riverfront as one
// map) is the default, and ?level=times_square is the same city. ?level=times_square_only is the square on its own as
// it was before the city (for comparisons). Showcases were built on downtown and keep it.
const LEVELS = { city: () => import('./data/city.js'), times_square: () => import('./data/city.js'), times_square_only: () => import('./data/levels/times_square.js'), downtown: () => import('./data/levels/downtown.js') };
const LEVEL_DEFAULT = 'city';

// ---- harness globals (read by tools/shot.mjs and tools/proof.mjs) ----------------------------
window.__frames = 0; window.__ready = false; window.__fatal = null; window.__errors = [];
window.addEventListener('error', (e) => window.__errors.push(String(e.message)));
window.addEventListener('unhandledrejection', (e) => window.__errors.push('unhandled: ' + String(e.reason && e.reason.stack || e.reason)));
{
  const orig = console.error.bind(console);
  console.error = (...a) => { try { window.__errors.push(a.map((x) => (x && x.stack) || String(x)).join(' ').slice(0, 600)); } catch {} orig(...a); };
}
const bootEl = document.getElementById('boot'), bootMsg = document.getElementById('boot-msg'), bootFill = document.getElementById('boot-fill');
const yieldFrame = () => new Promise((r) => setTimeout(r, 0));
async function bootStep(msg, frac) { if (bootMsg) bootMsg.textContent = msg; if (bootFill) bootFill.style.width = Math.round(frac * 100) + '%'; await yieldFrame(); }
function fatal(msg) {
  window.__fatal = String(msg); console.error('[fatal] ' + msg);
  let el = document.getElementById('fatal'); if (!el) { el = document.createElement('div'); el.id = 'fatal'; document.body.appendChild(el); }
  el.textContent = 'Could not start: ' + msg;
}

// Every module lives at one of these paths and exports `async function create(G)`.
const MODULE_PATHS = {
  materials: './materials/index.js', street: './world/street/index.js', buildings: './world/buildings/index.js',
  props: './world/props/index.js', backdrop: './world/backdrop/index.js', river: './world/river/index.js', vehicles: './vehicles/index.js',
  characters: './characters/index.js', fx: './fx/index.js', audio: './audio/index.js', game: './game/index.js',
};
const WORLD_ORDER = ['street', 'buildings', 'props', 'backdrop', 'river', 'vehicles', 'characters', 'fx', 'audio', 'game'];
// Modules are discovered at run time (a HEAD request per path), so a module that appears while the
// dev server is running is picked up on the next page load without restarting anything.
const packagedModules = import.meta.env.PROD
  ? import.meta.glob(['./*/index.js', './world/*/index.js', './*/showcase.js', './world/*/showcase.js'])
  : {};
async function findModule(rel) {
  if (import.meta.env.PROD) return packagedModules[rel] || null;
  const url = new URL(rel, import.meta.url).href;
  try { const r = await fetch(url, { method: "HEAD", cache: "no-store" }); if (!r.ok || !/javascript/.test(r.headers.get("content-type") || "")) return null; } catch { return null; }
  return () => import(/* @vite-ignore */ url);
}
const moduleLoaders = {}, showcaseLoaders = {};

async function main() {
  const params = readParams();
  const levelId = LEVELS[params.level] ? params.level : params.show ? 'downtown' : LEVEL_DEFAULT;
  if (params.level && !LEVELS[params.level]) console.warn('[boot] unknown level "' + params.level + '", using ' + levelId);
  const { level: source, surfaceAt: originalSurface, groundY: flatY } = await LEVELS[levelId]();
  // the real ground of the level's region (src/core/terrain.js), when the level has one: G.terrain.heightAt(x, z)
  const terrain = source.terrain ? await loadTerrain(source.terrain.src) : null;
  const base = { terrain, ...makeGround(source, terrain, originalSurface, flatY), surfaceAt: originalSurface };
  const { level, gradeY, groundY, layout, surfaceAt } = source.id === 'city' && !params.show
    ? expand(base, await loadIsland(), params.start) : base;
  const bootTitle = document.querySelector('#boot h1');
  if (level.brand) {
    document.title = level.brand.name;
    bootTitle.innerHTML = brandImage(level.brand);
  } else {
    bootTitle.textContent = document.title;
  }
  for (const rel of ["./render/index.js", ...Object.values(MODULE_PATHS)]) { const l = await findModule(rel); if (l) moduleLoaders[rel] = l; }
  if (params.show) for (const rel of [`./${params.show}/showcase.js`, `./world/${params.show}/showcase.js`]) { const l = await findModule(rel); if (l) showcaseLoaders[rel] = l; }
  const canvas = document.getElementById('game');
  const testMode = !!(params.shot || params.show || params.step || params.q === 'test');
  const G = {
    THREE, params, level, surfaceAt, gradeY, groundY, terrain, layout,
    rng: makeRng(Number(params.seed || level.seed)),
    events: makeEvents(),
    time: { t: 0, dt: 0, frame: 0 },
    quality: pickQuality(params.q || (testMode ? 'test' : 'high')),
    assets: makeAssets(),
    collision: makeCollision(terrain ? groundY : null),
    input: makeInput(canvas, { padLook: params.padlook, phoneSpread: params.phonespread }),
    scene: new THREE.Scene(),
    camera: new THREE.PerspectiveCamera(55, 16 / 9, 0.1, 2500),
    renderer: null, render: null, mats: null,
    mods: {}, testMode,
    hud: document.getElementById('hud'),
  };
  window.__G = G;
  // vertical (portrait) mode: the camera's lens and the layout follow a window taller than wide (src/core/vertical.js)
  G.vertical = makeVertical(G);
  G.tod = makeTod(G);   // time of day: a running clock, or ?tod=midday|sunset|night pinned; key T (src/core/tod.js)
  { const s0 = level.shots.street_wide; G.camera.position.set(...s0.cam); G.camera.lookAt(...s0.target); }

  // -- update list ---------------------------------------------------------------------------
  const updaters = [];
  G.onUpdate = (fn, order = 0, label = 'anon') => { updaters.push({ fn, order, label, failed: false }); updaters.sort((a, b) => a.order - b.order); };
  // level of detail by cell, for a level that is cut into cells (src/world/lod.js; ?lod=0 draws everything)
  G.lod = makeLod(G);
  G.onUpdate(() => G.lod.update(), 950, 'lod');

  // -- named camera shots --------------------------------------------------------------------
  const shotDefs = new Map(Object.entries(level.shots));
  G.shots = {
    active: null,
    register(name, def) { shotDefs.set(name, def); },
    names() { return [...shotDefs.keys()]; },
    async apply(name) {
      const def = typeof name === 'string' ? shotDefs.get(name) : name;
      if (!def) { console.error('[shots] unknown shot: ' + name); return false; }
      G.shots.active = typeof name === 'string' ? name : 'custom';
      if (def.setup) await def.setup(G);
      if (def.cam) { G.camera.position.set(...def.cam); G.camera.lookAt(...(def.target || [0, 0, 0])); }
      if (def.fov) { G.camera.fov = def.fov; G.camera.updateProjectionMatrix(); }
      return true;
    },
    clear() { G.shots.active = null; },
  };

  // -- render pipeline -----------------------------------------------------------------------
  await bootStep('Light', 0.1);
  const wantFull = params.pipe !== 'base' && moduleLoaders['./render/index.js'];
  if (wantFull) {
    try { G.render = await (await moduleLoaders['./render/index.js']()).create(G, canvas); }
    catch (e) { console.error('[boot] render pipeline failed, using baseline: ' + (e && e.stack || e)); }
  }
  if (!G.render) G.render = await (await import('./core/baseline_render.js')).create(G, canvas);
  await G.tod.startClock();   // the hour moves in ordinary play (src/core/tod.js)
  // How many pixels are drawn. In auto a governor (src/render/governor.js) moves along these levels to hold 60 fps:
  // [output pixels per CSS pixel, the temporal upscaler's internal share of that]. A dense display starts at 1.5: the
  // full 2x is four times the window's pixels, more than a laptop holds at 60 fps here. `?pr=1.5` pins the output,
  // key P cycles auto / 1x / 1.5x / 2x. The level that held is remembered for the next visit.
  const prCap = () => Math.min(window.devicePixelRatio || 1, 2);
  const LEVELS_DENSE = [[2, 0.7], [1.75, 0.67], [1.5, 0.67], [1.5, 0.58], [1.25, 0.67], [1, 0.7]], LEVELS_PLAIN = [[1, 0.7], [0.85, 0.7], [0.75, 0.7]];
  const prLevels = prCap() >= 1.5 ? LEVELS_DENSE : LEVELS_PLAIN, LEVEL_KEY = 'gts.quality.' + prLevels.length;
  let prLevel = prCap() >= 1.5 ? 2 : 0;
  try { const saved = localStorage.getItem(LEVEL_KEY); if (saved !== null && prLevels[saved]) prLevel = Number(saved); } catch { /* storage is off: start from the default */ }
  let prMode = params.pr || testMode ? 'pinned' : 'auto';
  let dynPr = params.pr ? Number(params.pr) : testMode ? prCap() : prLevels[prLevel][0];
  const resize = () => {
    const w = Number(params.w) || window.innerWidth, h = Number(params.h) || window.innerHeight;
    const pr = prMode === 'auto' ? Math.min(prCap(), prLevels[prLevel][0]) : dynPr;   // (the cap: the window may have moved to a plainer display)
    dynPr = pr;
    G.render.resize(w, h, pr * (testMode ? 1 : G.quality.scale), prMode === 'auto' ? prLevels[prLevel][1] : 0.7);
  };
  // A short on-screen note (resolution changes). Lives outside the HUD so it also works in showcases.
  let noteEl = null, noteTimer = 0;
  const note = (text) => {
    if (!noteEl) {
      noteEl = document.createElement('div');
      noteEl.style.cssText = 'position:fixed;left:50%;top:18px;transform:translateX(-50%);z-index:40;pointer-events:none;padding:6px 12px;border-radius:3px;background:rgba(8,10,14,.72);color:#f1ede4;font:12px/1.3 ui-monospace,Menlo,monospace;letter-spacing:.08em;text-transform:uppercase;transition:opacity .35s;opacity:0';
      document.body.appendChild(noteEl);
    }
    noteEl.textContent = text; noteEl.style.opacity = '1';
    clearTimeout(noteTimer); noteTimer = setTimeout(() => { noteEl.style.opacity = '0'; }, 2200);
  };
  const prLabel = () => {
    const [w, h] = G.render.stats ? (G.render.stats().size || [0, 0]) : [0, 0];
    return `Resolution ${prMode === 'auto' ? 'auto ' : ''}${+dynPr.toFixed(2)}x · ${w} x ${h}`;
  };
  // Pin the internal resolution (a number) or hand it back to the adaptive scaler ('auto').
  G.setResolution = (v) => {
    if (v === 'auto') prMode = 'auto'; else { prMode = 'pinned'; dynPr = Math.max(0.5, Math.min(3, Number(v) || 1)); }
    resize(); note(prLabel());
    return dynPr;
  };
  const PR_CYCLE = ['auto', 1, 1.5, 2];
  let prIndex = params.pr ? Math.max(0, PR_CYCLE.indexOf(Number(params.pr))) : 0;
  G.resolution = () => dynPr;
  G.resolutionMode = () => prMode;
  resize(); window.addEventListener('resize', resize);

  // -- materials -----------------------------------------------------------------------------
  await bootStep('Materials', 0.2);
  if (moduleLoaders[MODULE_PATHS.materials] && params.mats !== 'stub') {
    try { G.mats = await (await moduleLoaders[MODULE_PATHS.materials]()).create(G); }
    catch (e) { console.error('[boot] materials failed, using stub: ' + (e && e.stack || e)); }
  }
  if (!G.mats) G.mats = makeStubMats();
  G.mods.materials = G.mats;
  if (G.mats.update) G.onUpdate((dt) => G.mats.update(dt), -100, 'materials');

  // -- helpers for showcases -----------------------------------------------------------------
  G.util = {
    // A flat wet-asphalt stage with a kerb and a strip of sidewalk, for showing one module alone.
    stage({ size = 80, sidewalk = true } = {}) {
      const g = new THREE.Group(); g.name = 'stage';
      const road = new THREE.Mesh(new THREE.PlaneGeometry(size, size).rotateX(-Math.PI / 2), G.mats.get('asphalt_wet'));
      road.receiveShadow = true; g.add(road);
      if (sidewalk) {
        const sw = new THREE.Mesh(new THREE.BoxGeometry(size, level.curbH, 8).translate(0, level.curbH / 2, -size / 4), G.mats.get('sidewalk_concrete'));
        sw.receiveShadow = true; sw.castShadow = true; g.add(sw);
      }
      G.scene.add(g); return g;
    },
  };

  // -- content -------------------------------------------------------------------------------
  let view = null;
  if (params.show) {
    await bootStep('Showcase: ' + params.show, 0.5);
    const key = Object.keys(showcaseLoaders).find((k) => k === `./${params.show}/showcase.js` || k === `./world/${params.show}/showcase.js`);
    if (!key) fatal('no showcase for ' + params.show);
    else {
      try { view = await (await showcaseLoaders[key]()).showcase(G); if (view && view.update) G.onUpdate((dt) => view.update(dt), 0, 'showcase'); }
      catch (e) { fatal('showcase ' + params.show + ' threw: ' + (e && e.stack || e)); }
    }
  } else {
    const only = params.only ? params.only.split(',') : null, skip = params.skip ? params.skip.split(',') : [];
    if (params.noaudio) skip.push('audio');
    let i = 0;
    for (const name of WORLD_ORDER) {
      i++;
      const path = MODULE_PATHS[name];
      if (!moduleLoaders[path] || (only && !only.includes(name)) || skip.includes(name)) continue;
      await bootStep(name, 0.2 + 0.7 * (i / WORLD_ORDER.length));
      const t0 = performance.now();
      try {
        if (G.render.lightState) G.render.lightState.cat = name;   // lights registered while this module builds belong to it
        const mod = await (await moduleLoaders[path]()).create(G);
        G.mods[name] = mod; G[name] = mod;
        // The game moves the player, the crowd and the officers; pose them after it, or planted feet trail by a frame.
        const order = name === 'characters' ? (WORLD_ORDER.length + 1) * 10 : i * 10;
        if (mod && mod.update) G.onUpdate((dt) => mod.update(dt), order, name);
        if (params.bench) console.log(`[boot] ${name} ${(performance.now() - t0).toFixed(0)} ms`);
      } catch (e) { if (e && e.fatal) throw e; console.error(`[boot] module ${name} failed: ` + (e && e.stack || e)); }
    }
  }

  if (G.render.lightState) G.render.lightState.cat = 'dynamic';

  // the phone as a controller (src/phone/link.js): the QR code on K, and the link to the phone's page
  G.phone = makePhone(G);
  G.onUpdate((dt) => G.phone.update(dt), 990, 'phone');

  // Fixed-step control for tests (defined before the camera shots, which may run frames to stage a scene).
  window.__advance = (n = 1, dt = 1 / 60) => { for (let i = 0; i < n; i++) tick(dt); return window.__frames; };

  // -- camera --------------------------------------------------------------------------------
  if (params.shot) await G.shots.apply(params.shot);
  else if (view && view.cam) await G.shots.apply({ cam: view.cam, target: view.target, fov: view.fov });
  else if (!G.mods.game) await G.shots.apply('street_wide');
  if (params.cam) {
    const c = params.cam.split(',').map(Number);
    await G.shots.apply({ cam: [c[0], c[1], c[2]], target: [c[3] ?? 0, c[4] ?? 1, c[5] ?? 0] });
  }
  if (params.fov) { G.camera.fov = Number(params.fov); G.camera.updateProjectionMatrix(); }
  if ((params.show || !G.mods.game) && !params.step && !params.shot) {
    const { OrbitControls } = await import('three/examples/jsm/controls/OrbitControls.js');
    const oc = new OrbitControls(G.camera, canvas);
    const t = view && view.target ? view.target : level.shots.street_wide.target; oc.target.set(t[0], t[1], t[2]); oc.update();
    G.onUpdate(() => oc.update(), 1000, 'orbit');
  }

  // -- frame loop ----------------------------------------------------------------------------
  let fpsAvg = 0;
  // G.timeScale slows the whole simulation (the weapon wheel sets it); G.time.realDt is the unscaled step.
  G.timeScale = 1;
  function tick(realDt, presentationDt = realDt) {
    G.time.presentationDt = presentationDt;
    const dt = realDt * G.timeScale;
    G.time.realDt = realDt; G.time.dt = dt; G.time.t += dt; G.time.frame++;
    G.tod.tick(dt);
    G.collision.tick?.();   // (moving solids are re-filed in the collision grid once a frame)
    G.input.beginFrame(realDt);
    if (G.input.pressed(keyOf('tod'))) G.tod.next();
    if (G.input.pressed(keyOf('resolution'))) { prIndex = (prIndex + 1) % PR_CYCLE.length; G.setResolution(PR_CYCLE[prIndex]); }
    // (tools/perf.mjs sets window.__prof to collect where each frame's CPU time went; otherwise this costs nothing)
    const prof = window.__prof;
    for (const u of updaters) {
      const t0 = prof ? performance.now() : 0;
      try { u.fn(dt); } catch (e) { if (!u.failed) { u.failed = true; console.error(`[loop] ${u.label} threw: ` + (e && e.stack || e)); } }
      if (prof) prof.mark(u.label, performance.now() - t0);
    }
    const tr = prof ? performance.now() : 0;
    try { G.render.frame(dt); } catch (e) { if (!tick.renderFailed) { tick.renderFailed = true; console.error('[loop] render.frame threw: ' + (e && e.stack || e)); } }
    if (prof) prof.mark('render', performance.now() - tr);
    G.input.endFrame();
    window.__frames++;
  }
  // Wait until every asset has arrived, then run a few frames so the picture is settled.
  const settle = async (frames = 8) => {
    const t0 = performance.now();
    while (G.assets.pending > 0 && performance.now() - t0 < 30000) await new Promise((r) => setTimeout(r, 50));
    if (G.assets.pending > 0) console.error('[settle] assets still pending: ' + G.assets.pending);
    window.__advance(frames);
    window.__ready = true;
    return true;
  };
  window.__shot = (name) => G.shots.apply(name);
  window.__stats = () => ({
    ...(G.render.stats ? G.render.stats() : {}), pipeline: G.render.kind || 'full', mats: G.mats.isStub ? 'stub' : 'real',
    fps: fpsAvg ? +(1 / fpsAvg).toFixed(1) : 0, frames: window.__frames, mods: Object.keys(G.mods),
    state: G.game && G.game.debugState ? G.game.debugState() : null, errors: window.__errors.length, tod: G.tod.name, clock: G.tod.clock?.text ?? null,
  });

  window.__tod = (name) => G.tod.set(name);
  if (testMode) {
    bootEl.style.display = 'none';
    window.__settle = settle;
    if (params.step) { tick(1 / 60); return; }
  }
  G.render.preloadSkies?.();
  // The display's refresh rate, from a few empty animation frames before the game starts drawing.
  // The frame cap below is a whole number of refreshes.
  const refreshHz = await new Promise((done) => {
    const ts = []; const step = (t) => { ts.push(t); if (ts.length < 12) requestAnimationFrame(step); else { const d = ts.slice(1).map((v, i) => v - ts[i]).sort((a, b) => a - b); done(Math.min(240, 1000 / Math.max(1, d[d.length >> 2]))); } };   // (a quarter up, not the middle: some of these are late while the page is still busy)
    requestAnimationFrame(step); setTimeout(() => done(60), 1500);
  });
  G.refreshHz = refreshHz;
  if (!testMode) {
    await bootStep('Preparing streets', 0.96);
    if (G.render.warmed === false) {
      // These are the normal first frames: cells upload their geometry, the first vehicle probe
      // captures the street and the renderer prepares materials that are initially out of view.
      const warmStart = performance.now();
      while (!G.render.warmed && performance.now() - warmStart < 30000) {
        await new Promise(requestAnimationFrame);
        tick(1 / 60);
        if (tick.renderFailed) throw Error('The city renderer failed during loading');
      }
      if (G.render.warmed) await G.render.finishWarmup();
    }
    window.__settle = settle;
    window.__ready = G.assets.pending === 0 && G.render.warmed !== false;
    await bootStep('Ready', 1);
    bootEl.classList.add('done');
    setTimeout(() => { bootEl.hidden = true; }, 700);
  }
  // A 120 Hz display would otherwise have the game drawn as often as the machine can manage: unevenly, and with the
  // graphics chip flat out. Draw on every second refresh there (a steady 60). ?fps=120 raises the cap, ?fps=0 lifts it.
  const cap = params.fps === undefined ? 60 : Math.max(0, Number(params.fps) || 0);
  const refreshMs = 1000 / refreshHz, every = cap ? Math.max(1, Math.floor(refreshHz / cap + 0.1)) : 1;
  const governor = makeGovernor({ levels: prLevels.length, start: prLevel, targetMs: Math.max(every * refreshMs, 1000 / (cap || 60)) });
  G.frameCap = { refreshHz, every };
  let last = performance.now();
  const loop = (now) => {
    if (every > 1 && now - last < (every - 0.5) * refreshMs) { requestAnimationFrame(loop); return; }
    const elapsed = Math.max(.0005, (now - last) / 1000); last = now;
    const real = Math.min(.05, elapsed);
    fpsAvg = fpsAvg ? fpsAvg * 0.95 + real * 0.05 : real;
    tick(real, Math.min(.25, elapsed));
    if (!window.__ready && window.__frames >= 3 && G.assets.pending === 0 && G.render?.warmed !== false) window.__ready = true;   // (warmed: the render's load-time prime has run)
    if (prMode === 'auto') {
      const next = governor.frame(elapsed * 1000, now);
      if (next !== null) { prLevel = next; resize(); try { localStorage.setItem(LEVEL_KEY, String(next)); } catch { /* not remembered */ } }
    }
    requestAnimationFrame(loop);
  };
  requestAnimationFrame(loop);
}

main().catch((e) => fatal(e && e.stack || e));
