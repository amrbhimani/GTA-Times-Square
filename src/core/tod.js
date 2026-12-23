// Time of day at run time. The presets are data (src/data/tod.js); this applies one.
//
//   G.tod.name / G.tod.cur          the active preset's name and data
//   await G.tod.set('midday')       switch (no page reload); G.tod.next() cycles TOD_ORDER
//                                   ('dusk' is an alias: night, and it asks G.weather for rain)
//   G.tod.on(fn)                    fn(preset, name) now and after every switch
//   G.tod.bindEmissive(mat, key)    material.emissiveIntensity follows preset.glow[key]
//   G.tod.bindColor(mat, key)       an additive/unlit material's colour follows preset.glow[key]
//   G.tod.bindUniform(u, key)       a float uniform follows preset.glow[key]
//
// The running clock. In ordinary play the hour moves (src/core/clock.js: the sun's path and the mix of presets each
// hour looks like). A preset asked for by name in the address, tests, showcases and staged shots stay still.
//   ?hour=18.5 starts there, ?daylen=4 makes a day last 4 real minutes, ?clock=0 | 1 forces it off or on
//   G.tod.clock                     null while a preset is pinned, else { hour, running, text }
//   G.tod.weights                   { night, sunset, midday } adding up to 1: what to blend by, instead of the name
//   G.tod.base                      the preset as mixed or named, before the weather touches it
//   While it runs, G.tod.cur is a mix, G.tod.name the preset that weighs most, and subscribers are called again
//   (up to LOOK_HZ times a second) whenever the mix has changed, so they must be cheap and set values outright.
//   set(name), next() and prev() move the clock to that part of the day. Only those emit the 'tod' event.
//
//   G.weather = { name: 'clear' | 'rain', rain, wet, grip, set(name, { instant }) }   (separate from the hour)
//     rain  0..1 how hard it is falling now (eases over about 6 s)
//     wet   0..1 how wet the ground is from the weather (builds over about 25 s of rain, dries over a minute)
//     grip  tyre grip factor for the vehicle physics: 1 dry, 0.85 on a soaked road
//   ?rain=1 starts in rain, ?rain=0 forbids an alias from starting it. The rain itself (streaks, splashes,
//   the look, the wet ground) is drawn by src/fx/rain.js and src/render/wetground.js from these numbers.
//
// The render pipeline goes first on a switch (sky, sun, haze, exposure, light gains), then every
// subscriber in the order it subscribed, so a module can read the new sun from G.render.
import { TOD as TOD_TABLE, TOD_ORDER, TOD_DEFAULT, TOD_ALIAS, todFor } from '../data/tod.js';
import { DAY_REAL_MINUTES, PARTS, sunAt, lookAt, mixPresets, partAt, stepPart, clockText, wrapHour } from './clock.js';

const LOOK_HZ = 2;        // how often a changing light is applied; at the pace of a day each step is under one percent
const START_HOUR = 17;    // DESIGN: an hour and a half before sunset, so the first minutes of play see the light turn
const HEADLIGHT_RAIN = 0.25;

function playSettingClick(G) {
  if (!G.level?.brand) return;
  if (G.audio?.ui) G.audio.ui('menuSelect');
  else G.audio?.play('ui_objective');
}

export function makeTod(G) {
  const subs = [];
  // (the table, with this level's own looks merged in, src/data/tod.js; a level may borrow another's: the city has Times Square's)
  const TOD = todFor(G.level?.todLevel || G.level?.id, G.level?.terminalJunction && G.params.sky === 'overcast') || TOD_TABLE;
  // a level may name its own default hour and cycle order (level.tod); downtown uses the table's
  // (an alias in a level's order, such as the retired 'dusk', is dropped from the cycle)
  const lt = G.level?.tod || {}, order = (lt.order || TOD_ORDER).filter((n) => TOD[n] && !TOD_ALIAS[n]);
  const fallback = TOD[lt.default] && !TOD_ALIAS[lt.default] ? lt.default : (TOD_ALIAS[lt.default] && TOD[TOD_ALIAS[lt.default].tod] ? TOD_ALIAS[lt.default].tod : TOD_DEFAULT);
  // ?tod=dusk (retired) and any other alias: the hour it stands for, plus the weather it asks for. The weather
  // module reads tod.aliasWeather when it starts; a live set('dusk') calls G.weather.set itself.
  const alias = TOD_ALIAS[G.params.tod];
  const start = alias ? alias.tod : TOD[G.params.tod] ? G.params.tod : fallback;
  if (G.params.tod && !TOD[G.params.tod] && !alias) console.warn('[tod] unknown preset "' + G.params.tod + '", using ' + fallback);
  const run = (s) => { try { s.fn(tod.cur, tod.name); } catch (e) { console.error('[tod] ' + s.label + ' threw: ' + (e && e.stack || e)); } };
  // ---- the running clock ----
  const dayMinutes = Number(G.params.daylen) > 0 ? Number(G.params.daylen) : DAY_REAL_MINUTES;
  let since = 0, applied = null;
  const lookNow = () => { const sun = sunAt(tod.clock.hour); return { sun, look: lookAt(sun.elevation) }; };
  function applyHour(look) {
    applied = look; since = 0;
    const base = mixPresets(TOD, look), part = partAt(tod.clock.hour, look.weights);
    base.label = part.label;
    tod.base = base; tod.weights = look.weights; tod.name = part.look;
    tod.cur = { ...base, headlights: tod.lampsOn() };
    G.render.setHour(tod.cur, look);
    for (const s of subs) run(s);
  }
  function jump(hour) {
    tod.clock.hour = wrapHour(hour);
    const { sun, look } = lookNow();
    G.render.setSun(sun, look, true); applyHour(look);
    G.events?.emit('tod', { name: tod.name, label: tod.cur.label });
    return true;
  }
  const changed = (a, b) => Math.abs(a.sun - b.sun) + Math.abs(a.moon - b.moon) + Math.abs(a.weights.night - b.weights.night) + Math.abs(a.weights.midday - b.weights.midday) > 1e-4;

  const tod = {
    clock: null, base: TOD[start], weights: { [start]: 1 },
    // Whether vehicles drive with their lamps on: at the hours the preset says, and in the rain at any hour.
    lampsOn: () => !!tod.base.headlights || G.weather.rain > HEADLIGHT_RAIN,
    // Called once the render pipeline exists (src/main.js). false: this session keeps its preset.
    async startClock() {
      const P = G.params, wanted = P.clock === '0' ? false : P.clock === '1' || P.hour !== undefined || (!G.testMode && !P.tod);
      if (!wanted || !G.render.startClock || !PARTS.every((p) => TOD[p.look])) return false;
      const hour = Number(P.hour ?? START_HOUR);
      if (!Number.isFinite(hour)) throw Error('?hour= must be a number of hours, such as 18.5');
      await G.render.startClock(TOD);
      tod.clock = { hour: wrapHour(hour), running: true, get text() { return clockText(this.hour); } };
      const { sun, look } = lookNow();
      G.render.setSun(sun, look, true); applyHour(look);
      return true;
    },
    // Every frame, before anything else moves. dt is game time: it stands still in the pause menu.
    tick(dt) {
      if (!tod.clock?.running) return;
      tod.clock.hour = wrapHour(tod.clock.hour + dt * 24 / (dayMinutes * 60)); since += dt;
      const { sun, look } = lookNow();
      G.render.setSun(sun, look, false);
      if (look.up !== applied.up || (since >= 1 / LOOK_HZ && changed(look, applied))) applyHour(look);
    },
    name: start, cur: { ...TOD[start] }, presets: TOD, order, busy: false, aliasWeather: alias ? alias.weather : null,
    on(fn, label = 'anon') { const s = { fn, label }; subs.push(s); run(s); return fn; },
    async set(name) {
      const al = TOD_ALIAS[name];
      if (al) { const ok = await tod.set(al.tod); if (ok && al.weather) G.weather?.set(al.weather, { instant: true }); return ok; }
      if (tod.clock) { const part = PARTS.find((p) => p.id === name); return part ? jump(part.hour) : false; }
      if (!TOD[name] || tod.busy) return false;
      if (name === tod.name) return true;
      tod.busy = true;
      try {
        if (G.render?.setTod) await G.render.setTod(TOD[name], name);
        tod.name = name; tod.base = TOD[name]; tod.weights = { [name]: 1 }; tod.cur = { ...TOD[name] };   // (a copy: the weather may switch headlights on in it)
        for (const s of subs) run(s);
        G.events?.emit('tod', { name, label: tod.cur.label });
      } finally { tod.busy = false; }
      return true;
    },
    next() {
      if (tod.clock) { playSettingClick(G); return tod.set(stepPart(tod.clock.hour, 1).id); }
      const name = order[(order.indexOf(tod.name) + 1) % order.length];
      if (name && name !== tod.name && !tod.busy) playSettingClick(G);
      return tod.set(name);
    },
    // the hour before, in the same cycle (the pause menu's left arrow)
    prev() {
      if (tod.clock) { playSettingClick(G); return tod.set(stepPart(tod.clock.hour, -1).id); }
      const name = order[(order.indexOf(tod.name) + order.length - 1) % order.length];
      if (name && name !== tod.name && !tod.busy) playSettingClick(G);
      return tod.set(name);
    },
    glow(key) { const g = tod.cur.glow || {}; return g[key] ?? 1; },
    bindEmissive(mat, key, base = mat.emissiveIntensity) { tod.on(() => { mat.emissiveIntensity = base * tod.glow(key); }, 'emissive:' + key); return mat; },
    bindColor(mat, key) { const base = mat.color.clone(); tod.on(() => { mat.color.copy(base).multiplyScalar(tod.glow(key)); mat.visible = tod.glow(key) > 0.001; }, 'color:' + key); return mat; },
    bindUniform(u, key, base = u.value) { tod.on(() => { u.value = base * tod.glow(key); }, 'uniform:' + key); return u; },
  };
  G.weather = makeWeather(G, G.params.rain === '1' || (alias && alias.weather === 'rain' && G.params.rain !== '0') ? 'rain' : 'clear');
  return tod;
}

// Weather state. Values ease with the simulation clock (G.time.t), so they are read, never stepped.
export function makeWeather(G, start = 'clear') {
  const now = () => (G.time && Number.isFinite(G.time.t) ? G.time.t : 0);
  const RAIN_IN = 6, RAIN_OUT = 5, WET_IN = 25, WET_OUT = 60;
  const ramp = (v) => ({ from: v, to: v, t0: -1e9, dur: 1 });
  const val = (k) => { const x = Math.min(1, Math.max(0, (now() - k.t0) / k.dur)), e = x * x * (3 - 2 * x); return k.from + (k.to - k.from) * e; };
  const on0 = start === 'rain' ? 1 : 0;
  const R = ramp(on0), W = ramp(on0);
  const go = (k, to, full, instant) => { const v = val(k); k.from = instant ? to : v; k.to = to; k.t0 = now(); k.dur = Math.max(0.01, full * Math.abs(to - v) + 0.01); };
  const w = {
    name: start,
    get rain() { return val(R); },
    get wet() { return val(W); },
    get grip() { return 1 - 0.15 * val(W); },
    set(name, o = {}) {
      if (name !== 'rain' && name !== 'clear') return false;
      const on = name === 'rain' ? 1 : 0, inst = !!o.instant;
      go(R, on, on ? RAIN_IN : RAIN_OUT, inst); go(W, on, on ? WET_IN : WET_OUT, inst);
      const changed = w.name !== name; w.name = name;
      if (changed) G.events?.emit('weather', { name, label: name === 'rain' ? 'Rain' : 'Clear' });
      return true;
    },
    toggle() {
      playSettingClick(G);
      return w.set(w.name === 'rain' ? 'clear' : 'rain');
    },
  };
  return w;
}
