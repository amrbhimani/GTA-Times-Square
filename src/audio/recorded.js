// Recorded and generated sounds (tools/audio-recorded), shared by the browser mixer (engine.js) and the Godot export
// (tools/godot-export/audio.js), so both versions of the game play the same files at the same levels.
//  - one-shots (index.json): voices, crashes, skids. They replace the synth's variations of the same one-shot names, in order;
//    each is scaled to the sound's `peak` (src/audio/oneshots.js), the level the synth's own buffers have.
//  - engines (engines.json): per engine family, the rpm x load grid of loop cells cut from engine recordings (engines.py). Each
//    cell is set to the RMS the synth's design gives its rpm and load (cars.js engineCellRms), so the cars keep their mix.
// The files are 16-bit mono PCM at SR (build.mjs / engines.py write a canonical 44-byte header), parsed here so every platform
// reads exactly the same samples.
import { ONESHOTS } from './oneshots.js';
import { ENGINE_FAMILIES, engineRpms, cycleSamples, engineLoopCycles, engineCellRms, SR as CAR_SR } from './cars.js';

export const RECORDED_BASE = '/assets/audio/recorded/';
export const SR = 44100;

export function parseWav(buf, name) {
  const v = new DataView(buf);
  if (v.getUint32(0, false) !== 0x52494646 || v.getUint32(8, false) !== 0x57415645) throw new Error(`audio: ${name} is not a wav file`);
  if (v.getUint16(20, true) !== 1 || v.getUint16(22, true) !== 1 || v.getUint16(34, true) !== 16 || v.getUint32(24, true) !== SR || v.getUint32(36, false) !== 0x64617461)
    throw new Error(`audio: ${name} is not mono 16-bit PCM at ${SR} Hz with a 44-byte header; rebuild it (tools/audio-recorded)`);
  const n = v.getUint32(40, true) / 2, out = new Float32Array(n);
  for (let i = 0; i < n; i++) out[i] = v.getInt16(44 + i * 2, true) / 32768;
  return out;
}

const peakOf = (a) => { let p = 0; for (let i = 0; i < a.length; i++) { const x = Math.abs(a[i]); if (x > p) p = x; } return p; };
const rmsOf = (a) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * a[i]; return Math.sqrt(s / Math.max(1, a.length)); };

async function getFile(base, rel, as) {
  const r = await fetch(base + rel);
  if (!r.ok) throw new Error(`audio: ${base}${rel} is missing (HTTP ${r.status}); run pnpm audio:recorded`);
  return as === 'json' ? r.json() : r.arrayBuffer();
}

// -> { oneshots: { name: [{ samples, source }] }, engines: { fam: { cylinders, rpms, cycleSamples, loopSamples, cells: { 'ri_li': Float32Array }, sources } } }
export async function loadRecorded(base = RECORDED_BASE) {
  if (CAR_SR !== SR) throw new Error(`audio: cars.js runs at ${CAR_SR} Hz, the recorded files at ${SR} Hz`);
  const [idx, eng] = await Promise.all([getFile(base, 'index.json', 'json'), getFile(base, 'engines.json', 'json')]);
  for (const [k, x] of [['index.json', idx], ['engines.json', eng]]) if (x.version !== 1 || x.sampleRate !== SR) throw new Error(`audio: ${base}${k} is version ${x.version} at ${x.sampleRate} Hz; this code reads version 1 at ${SR} Hz`);
  const out = { oneshots: {}, engines: {} };
  const jobs = [];
  for (const [name, list] of Object.entries(idx.sounds)) {
    const def = ONESHOTS[name];
    if (!def) throw new Error(`audio: ${base}index.json lists "${name}", which is not a one-shot in src/audio/oneshots.js`);
    out.oneshots[name] = list.map(() => null);
    list.forEach((e, i) => jobs.push(getFile(base, e.file).then((b) => {
      const x = parseWav(b, e.file), g = def.peak / (peakOf(x) || 1);
      for (let j = 0; j < x.length; j++) x[j] *= g;
      const { file, seconds, trim, ...source } = e;
      out.oneshots[name][i] = { samples: x, source };
    })));
  }
  for (const [fam, f] of Object.entries(eng.families)) {
    if (!ENGINE_FAMILIES[fam]) throw new Error(`audio: ${base}engines.json has family "${fam}", which is not in src/audio/cars.js`);
    const rpms = engineRpms(fam), P = cycleSamples(fam), L = P * engineLoopCycles(fam);
    if (f.cycleSamples !== P || f.loopSamples !== L) throw new Error(`audio: engines.json ${fam} cells are ${f.cycleSamples} x ${f.loopSamples / f.cycleSamples} samples, cars.js wants ${P} x ${L / P}; rebuild them (engines.py)`);
    const fe = out.engines[fam] = { cylinders: f.cylinders, rpms, cycleSamples: P, loopSamples: L, cells: {}, sources: f.sources };
    for (let ri = 0; ri < rpms.length; ri++) for (const li of [0, 1]) {
      const e = f.files[`${ri}_${li}`];
      if (!e || e.rpm !== rpms[ri] || e.load !== li) throw new Error(`audio: engines.json ${fam} has no cell ${ri}_${li} at ${rpms[ri]} rpm; rebuild it (engines.py)`);
      jobs.push(getFile(base, e.file).then((b) => {
        const x = parseWav(b, e.file);
        if (x.length !== L) throw new Error(`audio: ${e.file} is ${x.length} samples, not ${L}`);
        const g = engineCellRms(fam, rpms[ri], li) / (rmsOf(x) || 1);
        for (let j = 0; j < x.length; j++) x[j] *= g;
        fe.cells[`${ri}_${li}`] = x;
      }));
    }
  }
  await Promise.all(jobs);
  return out;
}

// ---- the browser's recorded engine: the same cells the Godot mixer plays (godot/scripts/audio/car_audio.gd), as a loop instance for
// AudioEngine.loop('engine'). All cells start together and share one playbackRate (rpm / rpmRef), so their cycles stay sample-locked;
// the four cells around (log rpm, load) get bilinear weights. rate 0..1 (index.js engineRate: revs within the gear) maps linearly
// onto idle..redline; the browser has no gearbox model of its own.
const IDLE_LOAD = 0.5;   // godot/scripts/audio/car_audio.gd IDLE_LOAD
const REF_RMS = 0.25;   // tools/godot-export/audio.js: a family's on-throttle cell at 2/3 of its rpm points sits at this RMS x 10^(level/20)
export function engineFamilyGain(fam) {
  const rpms = engineRpms(fam), probe = rpms[Math.round((rpms.length - 1) * 2 / 3)];
  return REF_RMS / engineCellRms(fam, probe, 1) * Math.pow(10, ENGINE_FAMILIES[fam].level / 20);
}
// one AudioBuffer per cell, at the files' own rate (a buffer made with the constructor works in any context)
const cellBuffers = new Map();
function cellBuffer(fam, key, samples) {
  const k = fam + '_' + key;
  let b = cellBuffers.get(k);
  if (!b) { b = new AudioBuffer({ length: samples.length, sampleRate: SR, numberOfChannels: 1 }); b.copyToChannel(samples, 0); cellBuffers.set(k, b); }
  return b;
}
export function buildRecordedEngine(E, fam, cells, levelScale) {
  const ctx = E.ctx, f = ENGINE_FAMILIES[fam], rpms = engineRpms(fam), t0 = ctx.currentTime + 0.02;
  const out = ctx.createGain(); out.gain.value = engineFamilyGain(fam) * levelScale;
  const srcs = [], gains = {};
  for (let ri = 0; ri < rpms.length; ri++) for (const li of [0, 1]) {
    const key = `${ri}_${li}`, buf = cellBuffer(fam, key, cells[key]);
    const s = ctx.createBufferSource(); s.buffer = buf; s.loop = true;
    const g = ctx.createGain(); g.gain.value = 0;
    s.connect(g); g.connect(out); s.start(t0); srcs.push(s); gains[key] = g;
  }
  let rate = 0.06, load = 0.5, first = true;
  function apply() {
    const t = ctx.currentTime, rpm = f.idle + (f.redline - f.idle) * rate;
    const set = (p, v) => { if (first) p.value = v; else p.setTargetAtTime(v, t, 0.05); };
    for (const s of srcs) set(s.playbackRate, rpm / f.rpmRef);
    // at idle the Godot mixer holds the cells at IDLE_LOAD (car_audio.gd: a light load, not the overrun); fade that out by rate 0.15
    const L = Math.max(load, IDLE_LOAD * (1 - Math.min(1, rate / 0.15)));
    const lr = Math.log(rpm), lrs = rpms.map(Math.log);
    let i = 0; while (i < rpms.length - 2 && lr > lrs[i + 1]) i++;
    const a = Math.min(1, Math.max(0, (lr - lrs[i]) / (lrs[i + 1] - lrs[i])));
    for (let ri = 0; ri < rpms.length; ri++) for (const li of [0, 1]) {
      const wr = ri === i ? 1 - a : ri === i + 1 ? a : 0, wl = li === 1 ? L : 1 - L;
      set(gains[`${ri}_${li}`].gain, wr * wl);
    }
    first = false;
  }
  apply();
  return {
    out,
    setRate(r) { r = Math.min(1, Math.max(0, r)); if (Math.abs(r - rate) < 0.0015) return; rate = r; apply(); },
    setLoad(l) { l = Math.min(1, Math.max(0, l)); if (Math.abs(l - load) < 0.01) return; load = l; apply(); },
    stop(at) { for (const s of srcs) { try { s.stop(at); } catch { /* stopped */ } } },
    firingHz: (r) => (f.idle + (f.redline - f.idle) * r) / 60 * f.cyl / 2,
  };
}
