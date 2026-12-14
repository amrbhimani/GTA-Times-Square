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
import { ENGINE_FAMILIES, ENGINE_OF_TYPE, ENGINE_LOADS, ENGINE_LOOP, engineRpms, engineCell, engineRefScale, cycleSamples, CAR_ONESHOTS, CAR_LOOPS, SR as CAR_SR } from '/src/audio/cars.js';
import { COMBAT_ONESHOTS } from '/src/audio/combat.js';
import { loadRecorded } from '/src/audio/recorded.js';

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
  // pcm: also write a Godot import stub that keeps the file uncompressed. Loops that are pitch-shifted and looped (engines, tyres,
  // wind, screech, horn) click at the loop point when Godot imports them as QOA (measured); everything else keeps the default.
  const PCM_IMPORT = new TextEncoder().encode('[remap]\n\nimporter="wav"\ntype="AudioStreamWAV"\n\n[params]\n\ncompress/mode=0\n').buffer;
  // loop: the file carries LOOP_PAD samples past the loop end that repeat its start, and `loopSamples` says where the loop ends.
  // Godot interpolates across the loop point from the samples after loop_end (a resampled or pitch-shifted loop reads past it):
  // without them every wrap clicks (measured: a 1.2 s engine loop clicked at each wrap, at pitch 1 and 2.2; with the pad, none).
  const LOOP_PAD = 64;
  const emit = async (rel, chs, meta = {}, { pcm = false, loop = false } = {}) => {
    const L = chs[0].length;
    if (loop) chs = chs.map((a) => { const o = new Float32Array(L + LOOP_PAD); o.set(a); for (let i = 0; i < LOOP_PAD; i++) o[L + i] = a[i % L]; return o; });
    const { buf, channels } = wav(chs);
    await write('audio/' + rel, buf); stats.bytes += buf.byteLength;
    if (pcm) await write('audio/' + rel + '.import', PCM_IMPORT);
    if (loop) meta = { ...meta, loopSamples: L };
    return { file: 'audio/' + rel, channels, samples: chs[0].length, seconds: chs[0].length / SR, peak: +peakOf(chs).toFixed(4), rms: +rmsOf(chs).toFixed(5), ...meta };
  };

  // ---- one-shots. A sound with recorded files (src/audio/recorded.js: voices, crashes, skids) uses them, already scaled to the
  // sound's `peak`, in place of the synth; every variation carries its provenance (`source`).
  const recorded = await loadRecorded();
  for (const [name, def] of Object.entries(ONESHOTS)) {
    const files = [];
    if (recorded.oneshots[name]) {
      for (const [v, r] of recorded.oneshots[name].entries()) files.push(await emit(`oneshots/${name}_${v}.wav`, [r.samples], { source: r.source }));
    } else for (let v = 0; v < def.vars; v++) files.push(await emit(`oneshots/${name}_${v}.wav`, [oneShotData(name, v, SR)]));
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

  // car engines (src/audio/cars.js): per family a grid of rpm x load cells. Every cell of a family has the same length and the same
  // number of samples per engine cycle, so the mixer plays them together (AudioStreamSynchronized) at one pitch_scale = rpm / rpmRef.
  if (CAR_SR !== SR) throw new Error(`cars.js renders at ${CAR_SR} Hz, the export at ${SR} Hz`);
  index.engines = {
    version: 1, ...ENGINE_LOOP, types: ENGINE_OF_TYPE, loads: ENGINE_LOADS, families: {},
    usage: 'per car: one AudioStreamSynchronized of the family\'s cells (all loop, same length), pitch_scale = rpm / rpmRef (x Doppler); volumes: the two rpm cells around log(rpm) and the two loads around load, bilinear weights; in-game level = file x gain x level',
  };
  const REF_RMS = 0.25;   // a family's wide-open cell at about 2/3 of the rev range is set to this RMS (then x 10^(level/20))
  // A family with recorded cells (src/audio/recorded.js, cut from engine recordings, levelled to the same design RMS) uses them.
  for (const [fam, def] of Object.entries(ENGINE_FAMILIES)) {
    const rec = recorded.engines[fam], rpms = engineRpms(fam), cells = [], ref = rec ? 0 : engineRefScale(fam);
    for (let ri = 0; ri < rpms.length; ri++) for (let li = 0; li < ENGINE_LOADS.length; li++)
      cells.push({ ri, li, chs: [rec ? rec.cells[`${ri}_${ENGINE_LOADS[li]}`].slice() : engineCell(fam, rpms[ri], ENGINE_LOADS[li], ref)] });
    const back = normalizeAll(cells.map((c) => c.chs));
    const probe = cells.find((c) => c.ri === Math.round((rpms.length - 1) * 2 / 3) && ENGINE_LOADS[c.li] === 1).chs;
    const gain = REF_RMS / rmsOf(probe) * Math.pow(10, def.level / 20);
    const files = {};
    for (const c of cells) files[`${c.ri}_${c.li}`] = await emit(`engines/${fam}_r${c.ri}_l${c.li}.wav`, c.chs, { rpm: rpms[c.ri], load: ENGINE_LOADS[c.li] }, { pcm: true, loop: true });
    index.engines.families[fam] = {
      cylinders: rec ? rec.cylinders : def.cyl, idle: def.idle, ...(rec ? { recorded: rec.sources } : {}), redline: def.redline, limiter: def.limiter, rpmRef: def.rpmRef, cycleSamples: cycleSamples(fam),
      loopSamples: cells[0].chs[0].length, rpms, gain: +gain.toFixed(5), rawScale: +back.toFixed(5), files,
    };
  }
  log(`[export] audio: ${Object.keys(ENGINE_FAMILIES).length} engine families`);
  // car one-shots (engine start / stop per family, exhaust pops, kerb thumps), weapon / explosion one-shots (src/audio/combat.js),
  // and car loops (dry tyre roar, screech, wind, horn)
  const extra = [...Object.entries(CAR_ONESHOTS).map(([k, d]) => [k, { ...d, render: (v) => d.render(v) }]),
    ...Object.entries(COMBAT_ONESHOTS).map(([k, d]) => [k, { ...d, render: (v) => d.render(SR, v) }])];
  for (const [name, def] of extra) {
    const files = [];
    for (let v = 0; v < def.vars; v++) { const x = def.render(v); let p = 0; for (const s of x) p = Math.max(p, Math.abs(s)); const g = def.peak / (p || 1); files.push(await emit(`oneshots/${name}_${v}.wav`, [x.map((s) => s * g)])); }
    index.oneshots[name] = { variations: files, positional: true, ui: false, peak: def.peak, refDistance: def.ref, reverbSend: def.send, maxVoices: def.cap, rateJitter: 0.035, defaultGain: 1, pickVariation: 'round robin' };
  }
  for (const [name, def] of Object.entries(CAR_LOOPS)) {
    const meta = { bus: 'sfx', level: def.level, refDistance: def.ref, reverbSend: def.send, stereoBed: false, positional: true, loopStart: 0 };
    if (def.grid) {
      const jobs = def.grid.map((k, i) => ({ i, k, chs: [def.render(k)] }));
      const gain = normalizeAll(jobs.map((j) => j.chs)), files = {};
      for (const j of jobs) files[j.i] = await emit(`loops/${name}_r${j.i}.wav`, j.chs, { rate: j.k }, { pcm: true, loop: true });
      index.loops[name] = { ...meta, kind: 'grid', gain, loopEnd: jobs[0].chs[0].length / SR, axes: { rate: def.grid }, files };
    } else {
      const chs = [def.render()], gain = normalizeAll([chs]);
      index.loops[name] = { ...meta, kind: 'static', gain, loopEnd: chs[0].length / SR, ...(await emit(`loops/${name}.wav`, chs, {}, { pcm: true, loop: true })) };
    }
  }
  // tyres on a wet road: grid over speed (setRate 0..1)
  {
    const rates = [0.1, 0.25, 0.5, 0.75, 1], jobs = [];
    for (let i = 0; i < rates.length; i++) jobs.push({ i, chs: await loopRender('tires_wet', { secs: 4, xfade: 0.6, warm: 1, rate: rates[i] }) });
    const gain = normalizeAll(jobs.map((j) => j.chs));
    const files = {};
    for (const j of jobs) files[j.i] = await emit(`loops/tires_wet_r${j.i}.wav`, j.chs, { rate: rates[j.i] }, { pcm: true, loop: true });
    index.loops.tires_wet = { ...loopMeta('tires_wet'), kind: 'grid', gain, loopStart: 0, loopEnd: 4, axes: { rate: rates }, files, usage: 'rate = road speed 0..1; cross-fade the two nearest files (each is already at its level relative to the others: the game fades the loop volume as rate^1.25).' };
  }
  // sirens: exact LFO periods (wail 0.21 Hz, yelp 3.3 Hz)
  for (const [name, secs, period] of [['siren_wail', 2 / 0.21, 1 / 0.21], ['siren_yelp', 20 / 3.3, 1 / 3.3]]) {
    const chs = await loopRender(name, { secs, xfade: 0.25, warm: 0.2 });
    const gain = normalizeAll([chs]);
    index.loops[name] = { ...loopMeta(name), kind: 'static', gain, lfoPeriodSeconds: period, loopStart: 0, loopEnd: chs[0].length / SR, ...(await emit(`loops/${name}.wav`, chs, {}, { pcm: true, loop: true })), setRate: 'pitch multiplier 0.5..2 (Doppler) = pitch_scale' };
  }
  // beds and textures
  for (const [name, secs, xfade, warm] of [['police_radio', 24, 1, 0.5], ['ambience_city', 40, 3, 4], ['rain_bed', 16, 1.5, 1.5], ['steam_hiss', 8, 1, 1], ['rain_drips', 12, 1, 0.5]]) {
    const chs = await loopRender(name, { secs, xfade, warm });
    const gain = normalizeAll([chs]);
    index.loops[name] = { ...loopMeta(name), kind: 'static', gain, loopStart: 0, loopEnd: chs[0].length / SR, ...(await emit(`loops/${name}.wav`, chs, {}, { loop: true })) };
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
    for (const j of jobs) layers.push(await emit(`music/score_i${Math.round(j.I * 100)}.wav`, j.chs, { intensity: j.I }, { loop: true }));
    index.music = {
      bus: 'music', busLevel: 0.5, gain, bpm: BPM, key: 'D minor', loopSeconds: cycle, loopStart: 0, loopEnd: cycle, layers,
      usage: 'start all four layers in sync, looping; set volumes by crossfading neighbouring layers over the intensity value (wanted level -> intensity 0, 0.4, 0.58, 0.72, 0.86, 1; the game ramps intensity at 0.35/s). Layers: always drone + pulse + a sparse pad; from 0.18 kick, from 0.3 hats, from 0.38 the sixteenth ostinato (filter opens with intensity), from 0.55 snare, from 0.7 the tense fifth.',
    };
  }
  await sendText('audio.json', index);
  stats.audio = { oneshots: Object.keys(ONESHOTS).length, loops: Object.keys(index.loops).length };
  log('[export] audio: music done');
}
