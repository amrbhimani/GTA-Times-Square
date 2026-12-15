// RUNOFF Web Audio mixer. Every sound is synthesized in code.
//
//   G.audio.unlock()                                 first user gesture: creates / resumes the AudioContext
//                                                    (the module also does this itself on the first key or click)
//   G.audio.play(name, { pos, gain, rate, delay })   one-shot; positional if pos (Vector3 or [x, y, z]) is given
//   G.audio.loop(name, { pos, gain, rate })          -> { setGain(g), setRate(r), setPos(v3), setLoad(l), stop() }
//   G.audio.setListener(camera)                      the camera is read every update(); G.camera is the default
//   G.audio.setMix({ master, music, sfx, ambience }) bus levels 0..1
//   G.audio.setIntensity(0..1)                       music intensity; without it the 'wanted' event drives the score
//   G.audio.suspend() / resume(), update(dt), stats(), sounds, loopNames
//
// One-shots: pistol_shot pistol_dry shell_casing impact_concrete impact_metal impact_glass impact_body glass_break
//   footstep_wet footstep_dry car_door_open car_door_close engine_start crash_light crash_heavy tire_skid splash
//   scream police_shout ui_objective ui_star_up ui_star_down mission_complete mission_failed
// Loops: engine (setRate = revs 0..1, setLoad = throttle 0..1), tires_wet (setRate = speed 0..1),
//   siren_wail / siren_yelp (setRate = pitch multiplier, 1 = normal), police_radio, ambience_city (one stereo bed),
//   steam_hiss, rain_drips. Common other spellings (gunshot, siren, ambience ...) are accepted; unknown names warn once.
//
// Safe before unlock: play() is skipped, loop() returns a handle that starts once audio is unlocked.
//
// What the module does by itself (G.audio.auto.<name> = false switches one off):
//   ambience   the city bed starts on unlock; loop('ambience_city') returns that same bed, never a second one
//   music      the score starts on unlock and follows 'wanted' { level } (0 -> 0, 1 -> 0.4 ... 5 -> 1)
//   drips      a few rain_drips emitters under the store's awning and in the alleys
//   vehicles   engine + tyre loops for the nearest six moving cars in G.vehicles.list (revs from speed through
//              five gears, load from throttle), a splash on entering a puddle, a skid on handbrake / hard braking.
//              The first outside call to loop('engine') or loop('tires_wet') hands engines over to the caller.
//   sirens     police cars get a siren (with Doppler) while 'siren' { on: true }, or while wanted > 0 if that event
//              is never sent, and radio chatter when standing nearby. An outside loop('siren_*') call takes over.
//   footsteps  made from character movement in G.characters.list until the first 'footstep' event arrives
//   events     shot -> pistol_shot + shell_casing, impact -> impact_<surface> (asphalt = concrete, water = splash),
//              footstep, vehicle_hit -> crash_light / crash_heavy by speed, wanted -> star up / down,
//              mission { phase } -> objective / complete / failed by name, enter_vehicle / exit_vehicle -> doors, start
import { makeHitReactions } from './hit-reactions.js';
// This edition plays the game's own synthesized mix: no sample bank is loaded.
const loadPrivateMix = async () => null;
const makeTimesSquareMix = () => null;
import { AudioEngine, prewarmJobs } from './engine.js';
import { ONESHOTS, ONESHOT_NAMES } from './oneshots.js';
import { LOOPS, LOOP_NAMES } from './loops.js';
import { loadRecorded } from './recorded.js';
import { ENGINE_OF_TYPE } from './cars.js';

const ALIAS = {
  gunshot: 'pistol_shot', shot: 'pistol_shot', pistol: 'pistol_shot', dry_fire: 'pistol_dry', casing: 'shell_casing', shell: 'shell_casing',
  footstep: 'footstep_wet', step: 'footstep_wet', door_open: 'car_door_open', door_close: 'car_door_close', crash: 'crash_light',
  skid: 'tire_skid', objective: 'ui_objective', star_up: 'ui_star_up', star_down: 'ui_star_down', complete: 'mission_complete', failed: 'mission_failed',
  impact: 'impact_concrete', impact_asphalt: 'impact_concrete', impact_water: 'splash', impact_wood: 'impact_concrete',
  siren: 'siren_wail', ambience: 'ambience_city', ambient: 'ambience_city', city: 'ambience_city', tires: 'tires_wet', tyres: 'tires_wet',
  radio: 'police_radio', steam: 'steam_hiss', drips: 'rain_drips', rain: 'rain_drips', engine_loop: 'engine',
};
const WANTED_INTENSITY = [0, 0.4, 0.58, 0.72, 0.86, 1];

export async function create(G) {
  const sampleBank = G.level.brand ? await loadPrivateMix(G.params) : null;
  const privateMix = sampleBank?.has('shot') ? sampleBank : null;
  const recorded = await loadRecorded();   // voices, crashes, skids and engine cells (shared with the Godot export)
  let stage = null, hitReaction = null, engine = null, camera = G.camera || null, manualIntensity = false, intensity = 0, wanted = 0, sirenEvent = null;
  const mix = { master: 1, music: 0.5, sfx: 1, ambience: 0.7 };
  const handles = [];           // every live loop handle, attached to the engine once it exists
  const warned = new Set();
  const auto = { ambience: true, music: true, vehicles: true, sirens: true, drips: true, footsteps: true };
  const resolve = (name, table) => (table[name] ? name : (ALIAS[name] && table[ALIAS[name]] ? ALIAS[name] : null));
  const warn = (name) => { if (!warned.has(name)) { warned.add(name); console.warn('[audio] unknown sound: ' + name); } };

  function unlock() {
    if (engine) { if (engine.ctx.state === 'suspended') engine.ctx.resume().catch(() => {}); return true; }
    const AC = window.AudioContext || window.webkitAudioContext; if (!AC) return false;
    let ctx = null;
    try { ctx = new AC({ sampleRate: 48000, latencyHint: 'interactive' }); } catch { try { ctx = new AC(); } catch { return false; } }
    try {
      engine = new AudioEngine(ctx); engine.privateMix = sampleBank; engine.recorded = recorded; engine.camera = camera;
      if (privateMix) stage = makeTimesSquareMix(G,engine,privateMix);
      engine.setMix(mix);
      if (G.level.brand) hitReaction = makeHitReactions(engine);
      api.engine = engine; api.ctx = ctx;
      for (const h of handles) attach(h);
      if (auto.music && engine.music) { engine.music.setIntensity(intensity, true); engine.music.start(); }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
    } catch (e) { console.warn('[audio] could not start: ' + (e && e.message || e)); engine = null; return false; }
    return true;
  }
  function attach(h) {
    if (h._stopped || h._real || !engine) return;
    h._real = engine.loop(h.name, { pos: h._pos, gain: h._gain, rate: h._rate, sample: h._sample, family: h._family });
  }
  function makeHandle(name, o) {
    const h = {
      name, _sample:o?.sample, _family:o?.family, _real: null, _stopped: false, _gain: o && o.gain !== undefined ? o.gain : 1, _rate: o && o.rate, _pos: null,
      setGain(g) { h._gain = g; if (h._real) h._real.setGain(g); return h; },
      setRate(r) { h._rate = r; if (h._real) h._real.setRate(r); return h; },
      setLoad(l) { if (h._real) h._real.setLoad(l); return h; },   // engine only: throttle 0..1
      setPos(p) {
        if (!p) return h;
        if (!h._pos) h._pos = { x: 0, y: 0, z: 0 };
        h._pos.x = p.x !== undefined ? p.x : p[0]; h._pos.y = p.y !== undefined ? p.y : p[1]; h._pos.z = p.z !== undefined ? p.z : p[2];
        if (h._real) h._real.setPos(h._pos);
        return h;
      },
      stop() { if (h._stopped) return; h._stopped = true; if (h._real) h._real.stop(); const i = handles.indexOf(h); if (i >= 0) handles.splice(i, 1); },
    };
    if (o && o.pos) h.setPos(o.pos);
    handles.push(h); attach(h);
    return h;
  }
  const NOOP = { setGain() { return NOOP; }, setRate() { return NOOP; }, setLoad() { return NOOP; }, setPos() { return NOOP; }, stop() {} };

  function play(name, opts) {
    if (!engine || engine.ctx.state !== 'running') return null;
    const n = resolve(name, ONESHOTS); if (!n) { warn(name); return null; }
    try { return engine.play(n, opts); } catch (e) { if (!warned.has('!' + n)) { warned.add('!' + n); console.warn('[audio] play ' + n + ': ' + (e && e.message || e)); } return null; }
  }
  let bed = null;
  function loop(name, opts, internal) {
    const n = resolve(name, LOOPS); if (!n) { warn(name); return NOOP; }
    if (n === 'ambience_city') { // one bed only: the caller gets the one already running
      if (!bed || bed._stopped) bed = makeHandle(n, opts); else if (opts && opts.gain !== undefined) bed.setGain(opts.gain);
      return bed;
    }
    // Whoever starts engine or siren loops themselves takes over from the automatic vehicle audio.
    if (!internal) { if (n === 'engine' || n === 'tires_wet') { auto.vehicles = false; dropCars(false); } if (n.startsWith('siren')) { auto.sirens = false; dropCars(true); } }
    return makeHandle(n, opts);
  }

  // ---- automatic vehicle audio: engine + tyres for the nearest moving cars, sirens on police ----
  const cars = new Map(); let stamp = 0;
  const GEARS = [9, 17, 27, 39, 60];
  function engineRate(v) {
    const s = Math.abs(v.speed || 0), th = Math.abs((v.controls && v.controls.throttle) || 0);
    if (s < 0.4) return 0.05 + 0.3 * th;
    let i = 0; while (i < GEARS.length - 1 && s > GEARS[i] * 0.93) i++;
    return Math.min(1, 0.12 + 0.72 * (s / GEARS[i]) + 0.12 * th);
  }
  // Audio gearing uses road speed. Separate downshift points keep a held speed in one gear.
  const supercarGearTops = [15, 26, 39, 51, 64, 77, 88];
  function updateSupercarMotor(c, vehicle, speed, throttle) {
    const now = engine.now(), previous = c.gear ?? 0;
    let gear = vehicle.speed < 0 ? 0 : previous;
    while (vehicle.speed > 0 && gear < supercarGearTops.length - 1 && speed >= supercarGearTops[gear]) gear++;
    while (gear > 0 && speed < supercarGearTops[gear - 1] * .78) gear--;
    if (gear > previous && throttle > .35) c.shiftUntil = now + .085;
    c.gear = gear;
    const launch = throttle * .15 * Math.max(0, 1 - speed / 8);
    const revs = Math.min(1, speed / supercarGearTops[gear] + launch);
    c.eng.setRate(revs);
    c.eng.setLoad(now < c.shiftUntil ? 0 : throttle);
  }
  function dropCars(sirensOnly) {
    cars.forEach((c) => { if (c.siren) { c.siren.stop(); c.siren = null; } if (!sirensOnly && c.eng) { c.eng.stop(); c.tires.stop(); c.eng = c.tires = null; } });
    if (!sirensOnly && !auto.sirens) cars.clear();
  }
  const sweep = (c, v) => { if (c.stamp !== stamp) { if (c.eng) { c.eng.stop(); c.tires.stop(); } if (c.siren) c.siren.stop(); if (c.radio) c.radio.stop(); cars.delete(v); } };
  let nextCall = 0, callIndex = 0, transmitting = null;
  function dispatch(unit) {
    const now = engine.now();
    const canTransmit = wanted > 0 && !G.game?.world?.downed?.active && G.game?.world?.mission?.phase !== 'failed';
    if (transmitting) {
      const { v, voice } = transmitting;
      if (now >= voice.end) transmitting = null;
      else if (!v.lightState?.siren || !canTransmit || !cars.has(v) || cars.get(v).lastD > 51) {
        engine._steal(voice, now); transmitting = null;
      } else {
        engine.spatial(v.pos.x,v.pos.y,v.pos.z,16);
        voice.pan.pan.setTargetAtTime(engine._pan,now,.05);
        voice.g.gain.setTargetAtTime(.82*engine._att,now,.07);
      }
    }
    if (!canTransmit || !unit || transmitting || now < nextCall) return;
    const inCar = !!G.game?.world?.player?.vehicle;
    const sample = callIndex % 3 === 0 ? 'callArmed' : callIndex % 3 === 1 && inCar ? 'callCar' : 'callRoute';
    const voice=play('police_shout',{pos:unit.pos,sample,sampleGain:.82});
    if (voice) { transmitting = {v:unit,voice}; nextCall=now+8+(callIndex++%3); }
  }
  let puddleOk = true;
  function puddleAt(x, z) {
    if (!puddleOk || !G.mats || !G.mats.puddleAt) return 0;
    try { return G.mats.puddleAt(x, z) || 0; } catch { puddleOk = false; return 0; }
  }
  let shortlistAt=-1;
  const nearestMotors=new Set();
  const startingMotors = new WeakMap();
  function updateCars(dt) {
    const list = G.vehicles && G.vehicles.list; if (!list || !engine || (!auto.vehicles && !auto.sirens)) return;
    if (privateMix && engine.now()>=shortlistAt) {
      shortlistAt=engine.now()+.25; nearestMotors.clear();
      const distance2=v=>(v.pos.x-engine.lx)**2+(v.pos.z-engine.lz)**2;
      const moving=list.filter(v=>v?.pos && (!v.parked || Math.abs(v.speed)>0.15) && distance2(v)<80**2);
      moving.sort((a,b)=>distance2(a)-distance2(b)).slice(0,6).forEach(v=>nearestMotors.add(v));
    }
    stamp++;
    const sirensOn = auto.sirens && (sirenEvent === null ? wanted > 0 : sirenEvent);
    let nEng = 0, caller = null, nearest = 46 * 46;
    for (let i = 0; i < list.length; i++) {
      const v = list[i]; if (!v?.pos || (v.parked && !nearestMotors.has(v))) continue;
      const dx = v.pos.x - engine.lx, dz = v.pos.z - engine.lz, d2 = dx * dx + dz * dz;
      const ownVehicle = privateMix && v === G.game?.world?.player?.vehicle;
      const wantEng = auto.vehicles && d2 < 80 * 80 && (privateMix ? nearestMotors.has(v) || ownVehicle : nEng < 6), wantSiren = auto.sirens && v.isPolice && v.lightState?.siren && (sirensOn || v === G.game?.world?.player?.vehicle) && d2 < 260 * 260;
      if (privateMix && wantSiren && v.lightState?.siren && d2 < nearest) { caller=v; nearest=d2; }
      const wantRadio = !privateMix && auto.sirens && v.isPolice && d2 < 28 * 28 && Math.abs(v.speed || 0) < 3;
      let c = cars.get(v);
      if (!c) { if (!wantEng && !wantSiren && !wantRadio) continue; c = { eng: null, tires: null, siren: null, radio: null, rate: 0.06, load: 0.3, stamp: 0, idx: cars.size, lastD: -1, dop: 1, puddle: 0, tg: 1 }; cars.set(v, c); }
      c.stamp = stamp;
      // Doppler for the siren: pitch follows how fast the car is closing on or leaving the listener
      const d = Math.sqrt(d2), vr = c.lastD >= 0 && dt > 1e-4 ? (d - c.lastD) / dt : 0; c.lastD = d;
      c.dop += (Math.max(0.88, Math.min(1.12, 343 / (343 + Math.max(-60, Math.min(60, vr))))) - c.dop) * 0.12;
      if (wantEng) {
        nEng++;
        const startSound = startingMotors.get(v);
        // The recording contains the first idle beats. Fade in the running motor at its tail.
        const motorGain = startSound ? Math.min(1,Math.max(0,1+(engine.now()-startSound.end)/.36)) : 1;
        if (startSound && motorGain===1) startingMotors.delete(v);
        if (!c.eng) {
          c.eng = makeHandle('engine', {pos:v.pos, gain:motorGain, sample:v.type==='supercar' ? 'superMotor' : 'motor', family:ENGINE_OF_TYPE[v.type]});
          c.tires = makeHandle('tires_wet', {pos:v.pos, gain:1, rate:0});
        } else if (motorGain!==c.eng._gain) c.eng.setGain(motorGain);
        const sp = Math.abs(v.speed || 0), ct = v.controls || {}, th = Math.abs(ct.throttle || 0);
        c.eng.setPos(v.pos);
        if (privateMix && v.type === 'supercar') {
          updateSupercarMotor(c, v, sp, th);
        } else {
          c.rate += (engineRate(v) - c.rate) * .18;
          c.load += (th - c.load) * .2;
          c.eng.setRate(c.rate);
          c.eng.setLoad(.15 + .85 * c.load);
        }
        // standing water makes the tyres louder; hitting a puddle at speed throws a splash
        const pud = sp > 1 ? puddleAt(v.pos.x, v.pos.z) : 0;
        if (pud > 0.45 && c.puddle <= 0.45 && sp > 5) play('splash', { pos: v.pos, gain: Math.min(1, 0.4 + sp / 25) });
        c.puddle = pud;
        c.tires.setPos(v.pos); c.tires.setRate(Math.min(1, sp / 32));
        const tg = 1 + 0.6 * pud; if (Math.abs(tg - c.tg) > 0.03) { c.tg = tg; c.tires.setGain(tg); }
        // locked or sliding wheels
        if (sp > 8 && (ct.handbrake || (ct.brake || 0) > 0.85)) play('tire_skid', { pos: v.pos, gain: Math.min(1, 0.5 + sp / 40) });
      } else if (c.eng) { c.eng.stop(); c.tires.stop(); c.eng = c.tires = null; }
      if (wantSiren) { if (!c.siren) c.siren = makeHandle(c.idx % 2 ? 'siren_yelp' : 'siren_wail', { pos: v.pos, gain: 1 }); c.siren.setPos(v.pos); c.siren.setRate(c.dop); }
      else if (c.siren) { c.siren.stop(); c.siren = null; }
      if (wantRadio) { if (!c.radio) c.radio = makeHandle('police_radio', { pos: v.pos, gain: 1 }); c.radio.setPos(v.pos); }
      else if (c.radio) { c.radio.stop(); c.radio = null; }
    }
    cars.forEach(sweep);
    if (privateMix) dispatch(caller);
  }

  // ---- automatic footsteps: only until the game (or the character module) emits its own ------
  const walkers = new Map(); let footEvents = false;
  function updateWalkers(dt) {
    const list = G.characters && G.characters.list; if (footEvents || !auto.footsteps || !list || !engine) return;
    const vl = G.vehicles && G.vehicles.list;
    if (walkers.size > 96) walkers.clear();               // characters that were removed long ago
    for (let i = 0; i < list.length; i++) {
      const ch = list[i]; if (!ch || !ch.pos || (ch.group && ch.group.visible === false)) continue;
      const dx = ch.pos.x - engine.lx, dz = ch.pos.z - engine.lz; if (dx * dx + dz * dz > 30 * 30) continue;
      let w = walkers.get(ch); if (!w) { w = { x: ch.pos.x, z: ch.pos.z, acc: 0.4 }; walkers.set(ch, w); continue; }
      const mx = ch.pos.x - w.x, mz = ch.pos.z - w.z, step = Math.sqrt(mx * mx + mz * mz), speed = dt > 1e-4 ? step / dt : 0; w.x = ch.pos.x; w.z = ch.pos.z;
      if (speed < 0.3 || speed > 9) continue;             // standing, or carried along by something
      let riding = false;                                  // seated in a moving car is not walking
      if (vl) for (let k = 0; k < vl.length && !riding; k++) { const v = vl[k]; if (v && !v.parked && v.pos && Math.abs(v.pos.x - ch.pos.x) < 1.6 && Math.abs(v.pos.z - ch.pos.z) < 1.6) riding = true; }
      if (riding) continue;
      w.acc += step;
      const stride = speed > 3.2 ? 1.15 : 0.72;
      if (w.acc >= stride) {
        w.acc = 0;
        const wet = !G.surfaceAt || G.surfaceAt(ch.pos.x, ch.pos.z) !== 'lot';
        play(wet ? 'footstep_wet' : 'footstep_dry', { pos: ch.pos, gain: speed > 3.2 ? 1 : 0.6 });
      }
    }
  }

  const api = {
    engine: null, ctx: null, privateSamples: !!privateMix, hasSample: key => !!sampleBank?.has(key), auto, warmed: false, sounds: ONESHOT_NAMES, loopNames: LOOP_NAMES,
    ...(privateMix && {ui: key=>stage?.ui(key), wheel:on=>stage?.wheel(on), menuPause:on=>stage?.pause(on),
      sceneLevel:value=>stage?.scene(value), getPerspective:()=>stage?.state}),
    get unlocked() { return !!engine && engine.ctx.state === 'running'; },
    unlock, play, loop: (name, opts) => loop(name, opts, false),
    setListener(cam) { camera = cam; if (engine) engine.camera = cam; },
    setMix(m) { if (!m) return; Object.assign(mix, m); if (engine) engine.setMix(m); },
    // Music intensity 0..1. Once called, the automatic 'wanted' mapping stops driving the score.
    setIntensity(v) { manualIntensity = true; intensity = v; if (engine && engine.music) engine.music.setIntensity(v); },
    update(dt) {
      if (!engine || engine.ctx.state !== 'running') return;
      engine.updateListener();
      stage?.neighborhood(); updateCars(dt); updateWalkers(dt); updateRain();
      engine.update(dt);
    },
    // Pause / resume everything (pause menu, tab hidden). Loops and the score pick up where they were.
    suspend() { if (engine && engine.ctx.state === 'running') engine.ctx.suspend().catch(() => {}); },
    resume() { if (engine && engine.ctx.state === 'suspended') engine.ctx.resume().catch(() => {}); },
    stats() { return engine ? { voices: engine.voices.length, loops: engine.loops.length, ...engine.stats, state: engine.ctx.state, samples: sampleBank ? {...sampleBank.counts} : null } : { state: 'locked' }; },
  };

  // Rain (G.weather): one stereo bed that follows how hard it falls, muffled to a drumming on the roof while
  // the player sits in a car. Started the first time it rains, kept at zero gain after.
  const weatherDrips = [];
  let rainBed = null, rainIn = 0, lastWet = -1;
  function addDrips(pos, gain) {
    const loop = makeHandle('rain_drips', { pos, gain: privateMix ? 0 : gain });
    if (privateMix) weatherDrips.push({loop, gain});
  }
  function updateRain() {
    const r = G.weather ? G.weather.rain : 0;
    if (privateMix) {
      const wet = Math.min(1, r + .25 * (G.weather?.wet || 0));
      if (Math.abs(wet-lastWet)>.005 || (wet===0 && lastWet!==0)) {
        lastWet=wet;
        bed?.setLoad(wet);
        for (const drip of weatherDrips) drip.loop.setGain(wet * drip.gain);
      }
    }
    if (!rainBed && r > 0.01) rainBed = makeHandle('rain_bed', { gain: 0 });
    if (!rainBed) return;
    const inCar = !!(G.game && G.game.world && G.game.world.player && G.game.world.player.vehicle);
    rainIn += ((inCar ? 1 : 0) - rainIn) * 0.08;
    rainBed.setGain(r * (1 - 0.45 * rainIn)); rainBed.setRate(1 - rainIn);
  }

  // The first key or click anywhere unlocks audio, whether or not the game calls unlock().
  const gesture = () => { unlock(); if (engine && engine.ctx.state === 'running') { window.removeEventListener('pointerdown', gesture, true); window.removeEventListener('keydown', gesture, true); } };
  window.addEventListener('pointerdown', gesture, true); window.addEventListener('keydown', gesture, true);

  // The bed and a few dripping awnings start by themselves (they wait for unlock like any loop).
  if (!G.params || !G.params.show) {
    if (auto.ambience) bed = makeHandle('ambience_city', { gain: 1 });
    const st = G.level && G.level.store;
    if (auto.drips && st) {
      addDrips([st.door.x + 3, 3.2, st.maxZ + 0.8], 1);
      addDrips([st.maxX + 0.8, 4, (st.minZ + st.maxZ) / 2], 0.8);
      for (const a of (G.level.alleys || [])) addDrips([a.c + 1.6, 5, a.from < 0 ? a.to - 6 : a.from + 6], 0.9);
    }
  }

  // ---- game events --------------------------------------------------------------------------
  let footIndex = 0, lastSurface;
  const ev = G.events;
  if (ev) {
    // The private mix selects the weapon recording. The original mix varies shot pitch.
    ev.on('shot', (e) => { if (e && e.sound === false) return; const p = e && e.pos; play('pistol_shot', { pos: p, sample: ({rifle:'rifle',sniper:'sniper',shotgun:'shotgun'})[e?.weapon], rate: privateMix ? 1 : (e && e.rate) || 1, gain: (e && e.gain) || 1 }); if (p) play('shell_casing', { pos: p, delay: 0.38, gain: 0.9 }); });
    // a person hit by a weapon cries out (as the Godot mixer does: person_hit_voice at gain 1.2); the branded mix has its own reactions
    ev.on('weapon_hit_person', ({target, weapon}) => {
      if (hitReaction) hitReaction(target, weapon);
      else if (target?.char?.pos) play('person_hit_voice', { pos: target.char.pos, gain: 1.2 });
    });
    ev.on('impact', (e) => {
      if (!e) return; const s = e.surface;
      const n = s === 'metal' ? 'impact_metal' : s === 'glass' ? 'impact_glass' : s === 'body' ? 'impact_body' : s === 'water' ? 'splash' : 'impact_concrete';
      play(n, { pos: e.pos, gain: s === 'water' ? 0.6 : 1 });
    });
    ev.on('footstep', e => {
      footEvents = true;
      if (!e?.pos) return;
      const name = e.wet === false ? 'footstep_dry' : 'footstep_wet';
      if (!privateMix) { play(name,{pos:e.pos,gain:e.gain});return; }
      const player = G.game?.world?.player;
      if (e.by && (e.by === player?.char || !engine || Math.hypot(e.pos.x-engine.lx,e.pos.z-engine.lz)>14)) return; // player movement emits a surface contact as well
      const surface=G.surfaceAt?.(e.pos.x,e.pos.z), road=surface==='road' || surface==='alley';
      const curb=!e.by && lastSurface && lastSurface!==surface && road;
      if (!e.by) lastSurface=surface;
      const sample=road ? (e.run ? 'roadStep2':'roadStep1') : 'step'+(1+(footIndex++%3));
      const gain=e.by ? .33 : e.land || curb ? 1.18 : e.run ? .96 : .72;
      play(name,{pos:e.pos,gain,sample,rate:curb ? .90 : 1});
    });
    ev.on('vehicle_hit', (e) => {
      if (!e) return; const sp = Math.abs(e.speed || 0), p = e.vehicle && e.vehicle.pos; if (sp < 1) return;
      if (sp > 9) play('crash_heavy', { pos: p, gain: Math.min(1, 0.6 + sp / 40) }); else play('crash_light', { pos: p, gain: Math.min(1, 0.35 + sp / 12) });
    });
    ev.on('wanted', (e) => {
      if (!e) return; const lv = Math.max(0, Math.min(5, e.level | 0)), prev = e.prev === undefined ? wanted : e.prev;
      if (!privateMix) {if (lv > prev) play('ui_star_up'); else if (lv < prev) play('ui_star_down');}
      wanted = lv;
      if (!manualIntensity) { intensity = WANTED_INTENSITY[lv]; if (engine && engine.music) engine.music.setIntensity(intensity); }
    });
    ev.on('siren', (e) => { sirenEvent = !!(e && e.on); });
    ev.on('mission', (e) => {
      const ph = String((e && e.phase) || '');
      if (privateMix) {
        if (/complete|success|passed|win|won|done/i.test(ph)) play('mission_complete');
        else if(ph==='playing') stage?.ui('menuSelect');
        return;
      }
      if (/fail|dead|busted|wasted/i.test(ph)) play('mission_failed'); else if (/complete|success|passed|win|won|done/i.test(ph)) play('mission_complete'); else if (ph) play('ui_objective');
    });
    ev.on('screen', e => {
      if (!privateMix) return;
      if (e.kind === 'booked') play('mission_failed',{sample:'cuffs',sampleGain:.85});
      if (e.kind === 'down') {
        stage?.result('deathFlash');
        stage?.result('deathBed');
      }
    });
    ev.on('result_word', e => {
      if (privateMix) stage?.result(e.kind === 'down' ? 'deathTitle' : 'bustedTitle');
    });
  }

  if (ev && privateMix) {
    ev.on('enter_vehicle', ({vehicle}) => {
      if (vehicle.type!=='supercar') { play('engine_start',{pos:vehicle.pos}); return; }
      const start = play('engine_start',{pos:vehicle.pos,sample:'superStart',sampleGain:1.13,naturalPitch:true});
      if (start) startingMotors.set(vehicle,start);
    });
  }
  if (ev && !privateMix) {
    const later = (ms, fn) => setTimeout(fn, ms);
    ev.on('enter_vehicle', (e) => { const p = e && e.vehicle && e.vehicle.pos; play('car_door_open', { pos: p }); later(550, () => play('car_door_close', { pos: p })); later(800, () => play('engine_start', { pos: p })); });
    ev.on('exit_vehicle', (e) => { const p = e && e.vehicle && e.vehicle.pos; play('car_door_open', { pos: p }); later(700, () => play('car_door_close', { pos: p })); });
  }

  // Synthesise every buffer in small idle slices (each job is 1 to 20 ms), so neither the first
  // click nor the first gunshot hitches. No AudioContext is needed for this.
  const jobs = G.testMode ? [] : prewarmJobs(48000); let ji = 0;
  const warmNext = () => {
    if (ji >= jobs.length) { api.warmed = true; return; }
    try { jobs[ji](); } catch (e) { console.warn('[audio] prewarm: ' + (e && e.message || e)); }
    ji++; setTimeout(warmNext, 12);
  };
  if (jobs.length) setTimeout(warmNext, 600);

  return api;
}
