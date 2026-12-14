// The mixer: master bus with compressor / limiter / safety clipper, sfx / ambience / music buses,
// a street-canyon convolution reverb, positional one-shots and loops, voice limiting.
// It is built against any BaseAudioContext, so the same code runs live and in an
// OfflineAudioContext for the self-test.
import { makeRand, N, TAU, smooth, filt, noise, pinkNoise, brownNoise, clamp } from './dsp.js';
import { ONESHOTS, oneShotData } from './oneshots.js';
import { LOOPS, loopBufferJobs } from './loops.js';
import { Music } from './music.js';
import { buildRecordedEngine, SR as REC_SR } from './recorded.js';
import { ENGINE_LOOP } from './cars.js';

const MAX_VOICES = 28;
// The two DynamicsCompressor stages add automatic make-up gain: measured small-signal gain of the
// chain is 1.717 (dev/probe_trim.js). TRIM * 1.717 * MASTER = 1, so quiet material passes at unity
// and a full-scale bus signal settles near 0.6, with fast transients reaching about 0.8.
const MASTER = 0.685;
const TRIM = 0.85;
const SPEED_OF_SOUND = 343;

// ---- shared caches (context-free: an AudioBuffer made with the constructor works in any context) --
const bufCache = new Map();
export function cachedBuffer(key, sr, make) {
  const k = key + '@' + sr;
  let b = bufCache.get(k);
  if (!b) {
    const data = make(sr), chans = Array.isArray(data) ? data : [data];
    b = new AudioBuffer({ length: chans[0].length, sampleRate: sr, numberOfChannels: chans.length });
    chans.forEach((c, i) => b.copyToChannel(c, i));
    bufCache.set(k, b);
  }
  return b;
}

// Jobs that synthesise every buffer ahead of time (no AudioContext needed). Run one per idle
// slice; whatever has not been done by the time a sound is asked for is simply made on demand.
export function prewarmJobs(sr = 48000) {
  const E = {
    sr, dataBuffer: (key, make) => cachedBuffer(key, sr, make),
    noiseBuffer: (kind, sec, seed) => cachedBuffer(`noise_${kind}_${sec}_${seed}`, sr, (r0) => { const r = makeRand(seed), n = N(r0, sec); return kind === 'pink' ? pinkNoise(n, r) : kind === 'brown' ? brownNoise(n, r) : noise(n, r); }),
  };
  const jobs = [() => cachedBuffer('street_ir', sr, makeStreetIR), ...loopBufferJobs(E)];
  for (const name in ONESHOTS) for (let v = 0; v < ONESHOTS[name].vars; v++) jobs.push(() => cachedBuffer('os_' + name + '_' + v, sr, (s) => oneShotData(name, v, s)));
  return jobs;
}

// Impulse response of a wet street between tall facades about 28 m apart: discrete slap-backs
// that ping-pong between the two walls (left and right ears hear different walls first), under a
// diffuse tail that darkens as it dies. The sky is open, so it is not a long hall tail.
export function makeStreetIR(sr) {
  const len = N(sr, 2.4), L = new Float32Array(len), R = new Float32Array(len), rng = makeRand(4207);
  const chans = [L, R];
  const taps = [
    [[0.029, 0.55], [0.105, 0.36], [0.134, 0.27], [0.211, 0.2], [0.24, 0.15], [0.316, 0.11], [0.42, 0.07], [0.53, 0.045]],
    [[0.052, 0.5], [0.082, 0.4], [0.158, 0.26], [0.187, 0.21], [0.263, 0.14], [0.292, 0.11], [0.37, 0.08], [0.48, 0.05]],
  ];
  for (let c = 0; c < 2; c++) {
    // (two cascaded one-pole low-passes whose cutoff falls with time: wet brick and glass return
    //  the mids, the air and the rough surfaces eat the top, more so on every further bounce)
    const a = chans[c]; let lp = 0, lp2 = 0;
    for (let i = 0; i < len; i++) {
      const t = i / sr, e = smooth(0.012, 0.13, t) * Math.exp(-t / 0.26);
      const k = 1 - Math.exp(-TAU * (650 + 4200 * Math.exp(-t / 0.4)) / sr);
      lp += (rng.bi() - lp) * k; lp2 += (lp - lp2) * k; a[i] = lp2 * e * 0.6;
    }
  }
  for (let c = 0; c < 2; c++) {
    for (const [t, g] of taps[c]) {
      const b = noise(N(sr, 0.004), rng); const fc = 1000 + 4500 * Math.exp(-t / 0.18); filt(b, sr, 'lp', fc, 0.6); filt(b, sr, 'lp', fc * 1.4, 0.6);
      const o = Math.round(t * sr);
      for (let i = 0; i < b.length; i++) {
        const w = Math.exp(-i / (0.0012 * sr)) * g * 3;
        chans[c][o + i] += b[i] * w; chans[1 - c][o + i + 19] += b[i] * w * 0.3;
      }
    }
  }
  filt(L, sr, 'hp', 110, 0.7); filt(R, sr, 'hp', 110, 0.7);
  let e = 0; for (let i = 0; i < len; i++) e += L[i] * L[i] + R[i] * R[i];
  const s = 1 / Math.sqrt(e / 2);
  for (let i = 0; i < len; i++) { L[i] *= s; R[i] *= s; }
  return [L, R];
}

// Safety clipper: linear to 0.7, then bends smoothly and can never exceed 0.98. The curve spans
// an input range of +-4 (a 0.25 gain sits in front of the shaper).
function clipCurve() {
  const n = 8193, c = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    const x = (i / (n - 1) * 2 - 1) * 4, ax = Math.abs(x);
    const y = ax <= 0.7 ? ax : 0.7 + 0.28 * Math.tanh((ax - 0.7) / 0.28);
    c[i] = x < 0 ? -y : y;
  }
  return c;
}

export class AudioEngine {
  constructor(ctx, { seed = 9731, music = true } = {}) {
    this.ctx = ctx; this.sr = ctx.sampleRate; this.rand = makeRand(seed);
    this.voices = []; this.loops = []; this.rr = {}; this.lastStart = {}; this.lastPlay = {};
    this.camera = null; this.lx = 0; this.ly = 1.7; this.lz = 0; this.rx = 1; this.ry = 0; this.rz = 0;
    this._att = 1; this._pan = 0; this._dist = 0; this.stats = { played: 0, stolen: 0, skipped: 0, capped: 0, full: 0, far: 0 };

    // master chain
    const g = (v) => { const n = ctx.createGain(); n.gain.value = v; return n; };
    this.master = g(MASTER);
    this.comp = ctx.createDynamicsCompressor();
    this.comp.threshold.value = -14; this.comp.knee.value = 10; this.comp.ratio.value = 2.5; this.comp.attack.value = 0.03; this.comp.release.value = 0.25;
    this.limiter = ctx.createDynamicsCompressor();
    this.limiter.threshold.value = -2.5; this.limiter.knee.value = 0; this.limiter.ratio.value = 20; this.limiter.attack.value = 0.001; this.limiter.release.value = 0.08;
    this.trim = g(TRIM); // takes back the compressors' automatic make-up gain (measured, see dev/probe_trim.js)
    this.clipPre = g(0.25);
    this.clip = ctx.createWaveShaper(); this.clip.curve = clipCurve(); this.clip.oversample = 'none';
    this.master.connect(this.comp); this.comp.connect(this.limiter); this.limiter.connect(this.trim);
    this.trim.connect(this.clipPre); this.clipPre.connect(this.clip); this.clip.connect(ctx.destination);

    this.bus = { sfx: g(1), ambience: g(0.7), music: g(0.5) };
    for (const k in this.bus) this.bus[k].connect(this.master);

    // street reverb
    // Sends arrive already panned, and are narrowed here (each side leaks into the other), so the
    // reflections of a sound on the right still lean right without collapsing to one ear.
    this.revIn = g(1); this.revIn.channelCount = 2; this.revIn.channelCountMode = 'explicit';
    this.convolver = ctx.createConvolver(); this.convolver.normalize = false;
    this.convolver.buffer = cachedBuffer('street_ir', this.sr, makeStreetIR);
    this.revOut = g(0.42);
    const sp = ctx.createChannelSplitter(2), mg = ctx.createChannelMerger(2);
    this.revIn.connect(sp);
    for (const [from, to, v] of [[0, 0, 0.85], [0, 1, 0.4], [1, 0, 0.4], [1, 1, 0.85]]) { const x = g(v); sp.connect(x, from); x.connect(mg, 0, to); }
    mg.connect(this.convolver); this.convolver.connect(this.revOut); this.revOut.connect(this.master);

    this.music = music ? new Music(this) : null;
  }

  now() { return this.ctx.currentTime; }
  noiseBuffer(kind, sec, seed) {
    return cachedBuffer(`noise_${kind}_${sec}_${seed}`, this.sr, (sr) => {
      const r = makeRand(seed), n = N(sr, sec);
      return kind === 'pink' ? pinkNoise(n, r) : kind === 'brown' ? brownNoise(n, r) : noise(n, r);
    });
  }
  dataBuffer(key, make) { return cachedBuffer(key, this.sr, make); }
  // recorded files (src/audio/recorded.js, set as this.recorded by index.js) replace the synth's variations of the same one-shot
  oneShotBuffer(name, v) {
    const rec = this.recorded?.oneshots[name];
    if (rec) return cachedBuffer('rec_os_' + name + '_' + v, REC_SR, () => rec[v].samples);   // at the files' own rate
    return cachedBuffer('os_' + name + '_' + v, this.sr, (sr) => oneShotData(name, v, sr));
  }
  variations(name) { return this.recorded?.oneshots[name]?.length || ONESHOTS[name].vars; }

  setMix(m) {
    const t = this.now();
    if (m.master !== undefined) this.master.gain.setTargetAtTime(MASTER * m.master, t, 0.05);
    if (m.sfx !== undefined) {
      this.bus.sfx.gain.setTargetAtTime(m.sfx, t, 0.05);
      this.exhaustBus?.gain.setTargetAtTime(m.sfx, t, 0.05);
    }
    if (m.music !== undefined) this.bus.music.gain.setTargetAtTime(m.music, t, 0.05);
    if (m.ambience !== undefined) this.bus.ambience.gain.setTargetAtTime(m.ambience, t, 0.05);
  }

  // Listener pose from the camera, without allocating.
  updateListener() {
    const c = this.camera; if (!c) return;
    const p = c.position, q = c.quaternion;
    this.lx = p.x; this.ly = p.y; this.lz = p.z;
    this.rx = 1 - 2 * (q.y * q.y + q.z * q.z); this.ry = 2 * (q.x * q.y + q.w * q.z); this.rz = 2 * (q.x * q.z - q.w * q.y);
  }
  // Distance attenuation and pan for a world position. Results in this._att / _pan / _dist.
  spatial(x, y, z, ref) {
    const dx = x - this.lx, dy = y - this.ly, dz = z - this.lz, d = Math.sqrt(dx * dx + dy * dy + dz * dz);
    this._dist = d;
    this._att = d <= ref ? 1 : ref / (ref + 0.85 * (d - ref));
    // beyond 60 m sounds fall away faster than the inverse law: walls, traffic, air
    if (d > 60) this._att *= Math.exp(-(d - 60) / 70);
    const pan = d > 1e-4 ? (dx * this.rx + dy * this.ry + dz * this.rz) / d : 0;
    this._pan = clamp(pan, -1, 1) * 0.85 * Math.min(1, d / 1.5);
  }

  _prune(now) {
    const v = this.voices;
    for (let i = v.length - 1; i >= 0; i--) if (v[i].end <= now) { v[i] = v[v.length - 1]; v.pop(); }
  }
  _steal(voice, now) {
    voice.g.gain.cancelScheduledValues(now); voice.g.gain.setTargetAtTime(0, now, 0.004);
    try { voice.src.stop(now + 0.03); } catch { /* already stopped */ }
    voice.end = now; this.stats.stolen++;
  }

  // One-shot. opts: { pos: Vector3 | [x,y,z], gain, rate, delay }.
  play(name, opts) {
    const def = ONESHOTS[name]; if (!def) return null;
    const ctx = this.ctx, now = ctx.currentTime, o = opts || {};
    // some sounds must not machine-gun (a scraping car reports a hit every frame)
    if (def.gap) { const lp0 = this.lastPlay[name]; if (lp0 !== undefined && now - lp0 < def.gap) { this.stats.skipped++; return null; } this.lastPlay[name] = now; }
    this._prune(now);
    // voice limiting: per-sound cap, then a global cap (oldest goes first)
    let same = 0, oldestSame = null, oldest = null;
    for (const v of this.voices) {
      if (!oldest || v.t0 < oldest.t0) oldest = v;
      if (v.name === name) { same++; if (!oldestSame || v.t0 < oldestSame.t0) oldestSame = v; }
    }
    // (a burst of the same sound inside 80 ms keeps its first, loudest copies and drops the rest)
    if (same >= def.cap && oldestSame) { if (now - oldestSame.t0 < 0.08) { this.stats.skipped++; this.stats.capped++; return null; } this._steal(oldestSame, now); }
    else if (this.voices.length >= MAX_VOICES && oldest) { if (now - oldest.t0 < 0.08) { this.stats.skipped++; this.stats.full++; return null; } this._steal(oldest, now); }

    let gain = o.gain === undefined ? 1 : o.gain, pan = 0, wet = def.send, delay = o.delay || 0, lp = 0;
    const p = o.pos;
    if (p && !def.ui) {
      const px = p.x !== undefined ? p.x : p[0], py = p.y !== undefined ? p.y : p[1], pz = p.z !== undefined ? p.z : p[2];
      this.spatial(px, py, pz, def.ref);
      if (this._att < 0.004) { this.stats.skipped++; this.stats.far++; return null; }
      gain *= this._att; pan = this._pan;
      wet = Math.min(2.5, def.send / Math.sqrt(this._att));   // far sounds are mostly reflection
      if (this._dist > 12) delay += Math.min(0.6, this._dist / SPEED_OF_SOUND);
      if (this._dist > 20) lp = Math.max(1400, 17000 * Math.exp(-this._dist / 75));
    }
    // identical sounds landing within a few hundredths of a second stack up: turn each extra one down
    const last = this.lastStart[name];
    if (last && now + delay - last.t < 0.03) { last.n++; gain *= Math.pow(0.6, last.n); }
    else this.lastStart[name] = { t: now + delay, n: 0 };

    const v = this.rr[name] = ((this.rr[name] === undefined ? -1 : this.rr[name]) + 1) % this.variations(name);
    const src = ctx.createBufferSource(); const sample = this.privateMix?.shot(name, v, o.sample);
    src.buffer = sample || this.oneShotBuffer(name, v);
    if (sample) gain *= (o.sampleGain ?? def.peak) / .763;
    const rate = (o.rate || 1) * (def.ui || o.naturalPitch ? 1 : 1 + this.rand.bi() * 0.035);
    src.playbackRate.value = rate;
    const g = ctx.createGain(); g.gain.value = gain;
    const pn = ctx.createStereoPanner(); pn.pan.value = pan;
    const send = ctx.createGain(); send.gain.value = wet;
    let head = src;
    if (lp) { const f = ctx.createBiquadFilter(); f.type = 'lowpass'; f.frequency.value = lp; f.Q.value = 0.5; src.connect(f); head = f; }
    head.connect(g); g.connect(pn); pn.connect(o.sample === 'superStart' && this.exhaustBus ? this.exhaustBus : this.bus.sfx); pn.connect(send); send.connect(this.revIn);
    const t0 = now + delay; src.start(t0);
    const voice = { name, src, g, pan: pn, t0, end: t0 + src.buffer.duration / rate + 0.02 };
    src.onended = () => { try { src.disconnect(); g.disconnect(); pn.disconnect(); send.disconnect(); if (head !== src) head.disconnect(); } catch { /* gone */ } };
    this.voices.push(voice); this.stats.played++;
    return voice;
  }

  // Loop. Returns { setGain, setRate, setPos, stop }.
  loop(name, opts) {
    const def = LOOPS[name]; if (!def) return null;
    const ctx = this.ctx, o = opts || {}, E = this;
    // a car engine whose family has recorded cells plays them (levelled like the Godot export: ENGINE_LOOP.level, not this loop's)
    const rec = name === 'engine' && o.family && this.recorded?.engines[o.family];
    const inst = this.privateMix?.loop(this, name, o.sample)
      || (rec ? buildRecordedEngine(this, o.family, rec.cells, ENGINE_LOOP.level / def.level) : def.build(this));
    const user = ctx.createGain(); user.gain.value = 0;
    const pos = ctx.createGain(), pn = ctx.createStereoPanner(), send = ctx.createGain(); send.gain.value = def.send || 0;
    inst.out.connect(user); user.connect(pos);
    const bus = o.sample === 'superMotor' && this.exhaustBus ? this.exhaustBus : this.bus[def.bus];
    if (def.stereo) { pos.connect(bus); pos.connect(send); } else { pos.connect(pn); pn.connect(bus); pn.connect(send); }
    send.connect(this.revIn);
    const h = {
      name, inst, def, user, posGain: pos, panner: pn, send, hasPos: false, x: 0, y: 0, z: 0, stopped: false, gain: 1, lastAtt: -1, lastPan: -9, dist: 0,
      setGain(v) { h.gain = v; user.gain.setTargetAtTime(v * def.level, ctx.currentTime, 0.06); return h; },
      setRate(r) { if (inst.setRate) inst.setRate(r); return h; },
      setLoad(l) { if (inst.setLoad) inst.setLoad(l); return h; },
      setPos(p) {
        if (!p) { h.hasPos = false; return h; }
        h.x = p.x !== undefined ? p.x : p[0]; h.y = p.y !== undefined ? p.y : p[1]; h.z = p.z !== undefined ? p.z : p[2];
        if (!h.hasPos) { h.hasPos = true; E._placeLoop(h, 0.001); }
        return h;
      },
      stop() {
        if (h.stopped) return; h.stopped = true;
        const t = ctx.currentTime; user.gain.cancelScheduledValues(t); user.gain.setTargetAtTime(0, t, 0.05);
        if (inst.stop) inst.stop(t + 0.3);
        const i = E.loops.indexOf(h); if (i >= 0) E.loops.splice(i, 1);
        if (ctx.state === 'running' && typeof setTimeout === 'function' && !E.offline) {
          setTimeout(() => { try { user.disconnect(); pos.disconnect(); pn.disconnect(); send.disconnect(); } catch { /* gone */ } }, 500);
        }
      },
    };
    const g0 = o.gain === undefined ? 1 : o.gain; h.gain = g0;
    user.gain.setTargetAtTime(g0 * def.level, ctx.currentTime, o.fade === undefined ? 0.08 : o.fade);
    if (o.pos && !def.stereo) h.setPos(o.pos);
    if (o.rate !== undefined) h.setRate(o.rate);
    this.loops.push(h);
    return h;
  }
  _placeLoop(h, tc) {
    this.spatial(h.x, h.y, h.z, h.def.ref);
    // only touch the audio params when something audibly changed (a parked emitter costs nothing)
    if (Math.abs(this._att - h.lastAtt) < 0.003 * (this._att + 0.01) + 1e-4 && Math.abs(this._pan - h.lastPan) < 0.004) return;
    h.lastAtt = this._att; h.lastPan = this._pan; h.dist = this._dist;
    const t = this.ctx.currentTime;
    h.posGain.gain.setTargetAtTime(this._att, t, tc);
    h.panner.pan.setTargetAtTime(this._pan, t, tc);
    h.send.gain.setTargetAtTime(Math.min(2, (h.def.send || 0) / Math.sqrt(Math.max(this._att, 0.02))), t, tc);
  }

  // Run the schedulers (ambience events, radio bursts, drips, music) up to `horizon` seconds.
  pump(horizon) {
    // (an emitter too far away to hear does not get its drips or bursts scheduled at all)
    for (const h of this.loops) if (h.inst.schedule && !(h.hasPos && h.lastAtt >= 0 && h.lastAtt < 0.05)) h.inst.schedule(horizon);
    if (this.music) this.music.schedule(horizon);
  }

  update(dt) {
    this.updateListener();
    for (const h of this.loops) if (h.hasPos) this._placeLoop(h, 0.05);
    if (this.music) this.music.tick(dt);
    this.pump(this.ctx.currentTime + 0.3);
  }
}
