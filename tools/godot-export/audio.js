// Audio exporter (godot/PORT.md "audio/"): bakes the game's synthesized sound (src/audio/) to 16-bit PCM wav files.
//  - one-shots: the synth's own sample buffers (oneShotData), every variation, mono, normalised to the sound's `peak`
//  - loops: the loop node graphs (src/audio/loops.js) rendered in an OfflineAudioContext, dry (no bus, no reverb),
//    cut to a length and cross-faded into themselves so the seam is continuous; engine and tyres as a rate x load grid
//  - music: the adaptive score (src/audio/music.js) at four intensities, 4 bars each, looping
// The mixer (src/audio/engine.js) is not touched: a small adapter below stands in for AudioEngine where the loop builders
// ask for `ctx / now / dataBuffer / noiseBuffer / rand / revIn`.
import { ONESHOTS, oneShotData } from '/src/audio/oneshots.js';
import { LOOPS } from '/src/audio/loops.js';
import { cachedBuffer, makeStreetIR } from '/src/audio/engine.js';
import { Music } from '/src/audio/music.js';
import { makeRand, N, pinkNoise, brownNoise, noise } from '/src/audio/dsp.js';

const SR = 44100;
const DEFAULT_MIX = { master: 1, music: 0.5, sfx: 1, ambience: 0.7 };

function makeE(ctx) {
  const sink = ctx.createGain();   // the reverb send goes nowhere: loops are exported dry
  const E = { ctx, sr: SR, rand: makeRand(777), offline: true, privateMix: null, revIn: sink, bus: { sfx: ctx.destination, ambience: ctx.destination, music: ctx.destination } };
  E.now = () => ctx.currentTime;
  E.dataBuffer = (key, make) => cachedBuffer(key, SR, make);
  E.noiseBuffer = (kind, sec, seed) => cachedBuffer(`noise_${kind}_${sec}_${seed}`, SR, (s) => { const r = makeRand(seed), n = N(s, sec); return kind === 'pink' ? pinkNoise(n, r) : kind === 'brown' ? brownNoise(n, r) : noise(n, r); });
  return E;
}
async function render(seconds, setup) {
  const ctx = new OfflineAudioContext(2, Math.ceil(seconds * SR), SR);
  setup(makeE(ctx), ctx.destination);
  const b = await ctx.startRendering();
  return [b.getChannelData(0).slice(), b.getChannelData(1).slice()];
}
// a[0..L+X) -> L samples whose end runs on into their start (equal-power cross-fade of the first X samples with the X that follow L)
function loopify(chans, L, X) {
  return chans.map((a) => {
    const o = a.slice(0, L);
    for (let i = 0; i < X; i++) { const t = (i + 0.5) / X, w1 = Math.sin(t * Math.PI / 2), w0 = Math.cos(t * Math.PI / 2); o[i] = a[i] * w1 + a[L + i] * w0; }
    return o;
  });
}
const peakOf = (chs) => { let p = 0; for (const c of chs) for (let i = 0; i < c.length; i++) { const v = Math.abs(c[i]); if (v > p) p = v; } return p; };
const rmsOf = (chs) => { let s = 0, n = 0; for (const c of chs) for (let i = 0; i < c.length; i++) { s += c[i] * c[i]; n++; } return Math.sqrt(s / Math.max(1, n)); };
function wav(chs) {
  // identical channels are written as mono
  let stereo = chs.length > 1;
  if (stereo) { let same = true; for (let i = 0; i < chs[0].length && same; i++) if (chs[0][i] !== chs[1][i]) same = false; if (same) stereo = false; }
  const nc = stereo ? 2 : 1, n = chs[0].length, buf = new ArrayBuffer(44 + n * nc * 2), v = new DataView(buf);
  const str = (o, s) => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + n * nc * 2, true); str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true);
  v.setUint32(24, SR, true); v.setUint32(28, SR * nc * 2, true); v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true); str(36, 'data'); v.setUint32(40, n * nc * 2, true);
  let o = 44;
  for (let i = 0; i < n; i++) for (let c = 0; c < nc; c++) { const x = Math.max(-1, Math.min(1, chs[c][i])); v.setInt16(o, x < 0 ? x * 32768 : x * 32767, true); o += 2; }
  return { buf, channels: nc };
}

export async function exportAudio(ctx) {
  const { write, sendText, log, stats } = ctx;
  const index = {
    version: 1, sampleRate: SR, bitDepth: 16,
    note: 'one-shots are mono, 1.0 = the game\'s dry buffer (peak = `peak`); loops / music are dry renders with their own `gain` (file peak 0.9 -> multiply by `gain` to get the in-game level) and a continuous seam',
    mix: { defaults: DEFAULT_MIX, busLevels: { sfx: 1, ambience: 0.7, music: 0.5 }, master: 0.685, trim: 0.85, speedOfSound: 343,
      spatial: 'att = d <= ref ? 1 : ref / (ref + 0.85 (d - ref)); beyond 60 m att *= exp(-(d - 60) / 70); pan = dot(dir, listener right) * 0.85 * min(1, d / 1.5); beyond 12 m delay d/343 s (max 0.6); beyond 20 m lowpass 17000 exp(-d/75) (min 1400 Hz); one-shot rate jitter +-3.5% (not ui); reverb send per sound, send / sqrt(att) (max 2.5)' },
    reverb: { impulse: 'audio/street_ir.wav', note: 'stereo street-canyon impulse response (src/audio/engine.js makeStreetIR); dry/wet send per sound in `send`; revOut gain 0.42' },
    oneshots: {}, loops: {}, music: null,
  };
  const emit = async (rel, chs, meta = {}) => {
    const { buf, channels } = wav(chs);
    await write('audio/' + rel, buf); stats.bytes += buf.byteLength;
    return { file: 'audio/' + rel, channels, samples: chs[0].length, seconds: chs[0].length / SR, peak: +peakOf(chs).toFixed(4), rms: +rmsOf(chs).toFixed(5), ...meta };
  };

  // ---- one-shots
  for (const [name, def] of Object.entries(ONESHOTS)) {
    const files = [];
    for (let v = 0; v < def.vars; v++) files.push(await emit(`oneshots/${name}_${v}.wav`, [oneShotData(name, v, SR)]));
    index.oneshots[name] = {
      variations: files, positional: !def.ui, ui: !!def.ui, peak: def.peak, refDistance: def.ref, reverbSend: def.send, maxVoices: def.cap,
      ...(def.gap ? { minGapSeconds: def.gap } : {}), rateJitter: def.ui ? 0 : 0.035, defaultGain: 1, pickVariation: 'round robin',
    };
  }
  log(`[export] audio: ${Object.keys(ONESHOTS).length} one-shots`);

  // ---- street impulse response
  { const ir = makeStreetIR(SR); const e = await emit('street_ir.wav', ir); index.reverb.file = e.file; index.reverb.seconds = e.seconds; }

  // ---- loops
  // a steady loop: warm up (filters settle), render L + X, cross-fade the seam. Returns the loopified channels.
  async function loopRender(name, { secs, xfade, warm = 1, rate, load }) {
    const def = LOOPS[name], total = warm + secs + xfade + 0.1;
    const full = await render(total, (E, dest) => {
      const inst = def.build(E); inst.out.connect(dest);
      if (rate !== undefined && inst.setRate) inst.setRate(rate);
      if (load !== undefined && inst.setLoad) inst.setLoad(load);
      if (inst.schedule) inst.schedule(total + 1);
    });
    const o = Math.round(warm * SR), L = Math.round(secs * SR), X = Math.round(xfade * SR);
    return loopify(full.map((a) => a.slice(o, o + L + X)), L, X);
  }
  const loopMeta = (name) => { const d = LOOPS[name]; return { bus: d.bus, level: d.level, refDistance: d.ref, reverbSend: d.send || 0, stereoBed: !!d.stereo, positional: !d.stereo }; };
  const normalizeAll = (list, target = 0.9) => { const p = Math.max(...list.map(peakOf)) || 1, g = target / p; for (const c of list) for (const a of c) for (let i = 0; i < a.length; i++) a[i] *= g; return 1 / g; };

  // engine: a grid over revs (setRate 0..1) x load (setLoad 0..1). One file per grid point at its natural pitch.
  {
    const rates = [0, 0.125, 0.25, 0.375, 0.5, 0.625, 0.75, 0.875, 1], loads = [0, 0.5, 1], jobs = [];
    for (let ri = 0; ri < rates.length; ri++) for (let li = 0; li < loads.length; li++) jobs.push({ ri, li, chs: await loopRender('engine', { secs: 2, xfade: 0.4, warm: 1.5, rate: rates[ri], load: loads[li] }) });
    const gain = normalizeAll(jobs.map((j) => j.chs));
    const files = {};
    for (const j of jobs) files[`${j.ri}_${j.li}`] = await emit(`loops/engine_r${j.ri}_l${j.li}.wav`, j.chs, { rate: rates[j.ri], load: loads[j.li] });
    index.loops.engine = {
      ...loopMeta('engine'), kind: 'grid', gain, loopStart: 0, loopEnd: 2,
      axes: { rate: rates, load: loads }, files,
      usage: 'rate = revs 0..1 (G.audio setRate), load = throttle 0..1 (setLoad). Play the 4 grid files around (rate, load) together, looping, volume = bilinear weights, and set pitch_scale 1 (the files already carry their pitch). All files share one `gain` so levels stay relative. Firing frequency = 27 + 165 * rate Hz (the idle lope is baked in). Cross-fade between rates over ~70 ms like the game (time constant 0.07 s).',
      firingHz: '27 + 165 * rate',
    };
  }
  // tyres on a wet road: grid over speed (setRate 0..1)
  {
    const rates = [0.1, 0.25, 0.5, 0.75, 1], jobs = [];
    for (let i = 0; i < rates.length; i++) jobs.push({ i, chs: await loopRender('tires_wet', { secs: 4, xfade: 0.6, warm: 1, rate: rates[i] }) });
    const gain = normalizeAll(jobs.map((j) => j.chs));
    const files = {};
    for (const j of jobs) files[j.i] = await emit(`loops/tires_wet_r${j.i}.wav`, j.chs, { rate: rates[j.i] });
    index.loops.tires_wet = { ...loopMeta('tires_wet'), kind: 'grid', gain, loopStart: 0, loopEnd: 4, axes: { rate: rates }, files, usage: 'rate = road speed 0..1; cross-fade the two nearest files (each is already at its level relative to the others: the game fades the loop volume as rate^1.25).' };
  }
  // sirens: exact LFO periods (wail 0.21 Hz, yelp 3.3 Hz)
  for (const [name, secs, period] of [['siren_wail', 2 / 0.21, 1 / 0.21], ['siren_yelp', 20 / 3.3, 1 / 3.3]]) {
    const chs = await loopRender(name, { secs, xfade: 0.25, warm: 0.2 });
    const gain = normalizeAll([chs]);
    index.loops[name] = { ...loopMeta(name), kind: 'static', gain, lfoPeriodSeconds: period, loopStart: 0, loopEnd: chs[0].length / SR, ...(await emit(`loops/${name}.wav`, chs)), setRate: 'pitch multiplier 0.5..2 (Doppler) = pitch_scale' };
  }
  // beds and textures
  for (const [name, secs, xfade, warm] of [['police_radio', 24, 1, 0.5], ['ambience_city', 40, 3, 4], ['rain_bed', 16, 1.5, 1.5], ['steam_hiss', 8, 1, 1], ['rain_drips', 12, 1, 0.5]]) {
    const chs = await loopRender(name, { secs, xfade, warm });
    const gain = normalizeAll([chs]);
    index.loops[name] = { ...loopMeta(name), kind: 'static', gain, loopStart: 0, loopEnd: chs[0].length / SR, ...(await emit(`loops/${name}.wav`, chs)) };
  }
  index.loops.ambience_city.note = 'the city bed also fires random horns / far sirens / passes in the original (scheduled events); here they are baked into the 40 s loop';
  index.loops.rain_bed.usage = 'setRate(1) = standing in rain (this render); inside a car the game closes the low-pass and adds a roof drumming layer: do that with an AudioEffectLowPassFilter + a gain';
  log('[export] audio: loops done');

  // ---- music: the score at four intensities, 4 bars (one full cycle of the ostinato) each
  {
    const BPM = 96, STEP = 60 / BPM / 4, cycle = 64 * STEP, intensities = [0, 0.45, 0.75, 1], jobs = [], X = 0.6, lead = 0.05;
    for (const I of intensities) {
      const total = lead + cycle * 3 + X + 0.5;
      const full = await render(total, (E, dest) => { const m = new Music(E); m.setIntensity(I, true); m.start(0); m.schedule(total + 1); });
      const o = Math.round((lead + cycle) * SR), L = Math.round(cycle * SR), Xs = Math.round(X * SR);
      jobs.push({ I, chs: loopify(full.map((a) => a.slice(o, o + L + Xs)), L, Xs) });
    }
    const gain = normalizeAll(jobs.map((j) => j.chs));
    const layers = [];
    for (const j of jobs) layers.push(await emit(`music/score_i${Math.round(j.I * 100)}.wav`, j.chs, { intensity: j.I }));
    index.music = {
      bus: 'music', busLevel: 0.5, gain, bpm: BPM, key: 'D minor', loopSeconds: cycle, loopStart: 0, loopEnd: cycle, layers,
      usage: 'start all four layers in sync, looping; set volumes by crossfading neighbouring layers over the intensity value (wanted level -> intensity 0, 0.4, 0.58, 0.72, 0.86, 1; the game ramps intensity at 0.35/s). Layers: always drone + pulse + a sparse pad; from 0.18 kick, from 0.3 hats, from 0.38 the sixteenth ostinato (filter opens with intensity), from 0.55 snare, from 0.7 the tense fifth.',
    };
  }
  await sendText('audio.json', index);
  stats.audio = { oneshots: Object.keys(ONESHOTS).length, loops: Object.keys(index.loops).length };
  log('[export] audio: music done');
}
