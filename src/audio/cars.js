// Car sounds for the Godot port (baked by tools/godot-export/audio.js, played by godot/scripts/audio/audio_mixer.gd).
// Sample-level synthesis, deterministic (seeded), no AudioContext.
//
// The engine is built the way a real one makes its noise: every combustion event (cylinder firing, at its crank angle) puts a
// pressure pulse into the exhaust (a half-sine "blowdown" a fixed number of crank degrees long, plus the ringing of the
// exhaust system's resonances, plus a broadband crack whose strength grows with load), the intake roars in band-passed
// noise gated by the same events, and the valve train ticks. Firing frequency = rpm / 60 * cylinders / 2.
//
// Loops: each family is baked as a grid of rpm x load cells (load 1 = wide-open throttle, 0 = overrun / engine braking).
// Every cell is rendered at its own rpm but at a sample rate chosen so ONE ENGINE CYCLE (720 deg) IS THE SAME NUMBER OF
// SAMPLES IN EVERY FILE (`cycleSamples`), and each file holds a whole number of cycles. So all cells of a family are the
// same length, loop seamlessly with no cross-fade, and played together at one pitch_scale (= rpm / rpmRef) their engine
// cycles stay sample-locked: cross-fading neighbouring cells morphs the timbre without two pitches or comb filtering.
// Resonances are in real Hz in the cell's own render, so a cell played at another rpm moves them by at most one grid step.
import { makeRand, TAU, clamp, smooth, Biquad, noise, normalize, fade } from './dsp.js';

export const SR = 44100;

// ---- engine families (design choices: a believable engine per vehicle class, not any real model) ------------------------------
// cyl / angles: firing order as crank angles over 720 deg. bank: exhaust-bank gain per event (crossplane V8: the left and right
//   banks fire L R R L R L L R, each bank's pipe hears uneven pulses: that unevenness is the V8 burble).
// idle / redline / limiter rpm; rpmRef: the rpm a cell's file sounds at pitch_scale 1 (120 * SR / rpmRef samples per cycle).
// modes: exhaust resonances [Hz, decay s, amplitude]; blowDeg: blowdown pulse length in crank degrees; crack: broadband share
// at full load; lpOn / lpOff: muffler low-pass at full load / overrun; drive: soft saturation of the on-load note (rasp);
// intake: [centre Hz, Q, level]; tick: valve-train level; rough: idle unevenness; level: loudness trim of the family (dB).
const even = (n) => Array.from({ length: n }, (_, k) => (720 / n) * k);
export const ENGINE_FAMILIES = {
  i4_small: {   // hatch: small four, buzzy and thin, revs freely
    cyl: 4, angles: even(4), bank: null, idle: 850, redline: 6500, limiter: 6700, rpmRef: 2400,
    modes: [[105, 0.012, 0.55], [290, 0.007, 0.7], [700, 0.004, 0.5], [1600, 0.0025, 0.4], [3300, 0.0015, 0.22]],
    blowDeg: 80, crack: 0.45, lpOn: 5200, lpOff: 1500, drive: 1.9, intake: [1250, 1.3, 0.55], tick: 0.12, rough: 0.05, level: -1.5, seed: 11,
  },
  i4: {         // sedan / taxi: a 2.5 l four, rounder and lower
    cyl: 4, angles: even(4), bank: null, idle: 750, redline: 6200, limiter: 6400, rpmRef: 2400,
    modes: [[82, 0.016, 0.7], [215, 0.009, 0.65], [500, 0.005, 0.45], [1150, 0.003, 0.3], [2500, 0.0018, 0.16]],
    blowDeg: 95, crack: 0.3, lpOn: 3900, lpOff: 1200, drive: 1.5, intake: [950, 1.2, 0.45], tick: 0.1, rough: 0.04, level: 0, seed: 12,
  },
  v8_truck: {   // SUV / pickup: a big crossplane V8, lazy, deep, low redline
    cyl: 8, angles: even(8), bank: [1, 0.74, 0.74, 1, 0.74, 1, 1, 0.74], bankDelay: 0.00055, idle: 650, redline: 5600, limiter: 5800, rpmRef: 2400,
    modes: [[58, 0.024, 0.8], [135, 0.013, 0.65], [320, 0.007, 0.45], [760, 0.0035, 0.28], [1700, 0.002, 0.12]],
    blowDeg: 100, crack: 0.25, lpOn: 2500, lpOff: 900, drive: 1.6, intake: [700, 1.1, 0.4], tick: 0.07, rough: 0.07, level: 1.5, seed: 13,
  },
  v8_police: {  // police cruiser: a high-output crossplane V8 with a freer exhaust: harder edge, more crack, pops on the overrun
    cyl: 8, angles: even(8), bank: [1, 0.8, 0.8, 1, 0.8, 1, 1, 0.8], bankDelay: 0.0004, idle: 700, redline: 6000, limiter: 6200, rpmRef: 2400,
    modes: [[72, 0.018, 0.7], [165, 0.011, 0.7], [410, 0.006, 0.55], [980, 0.0032, 0.4], [2250, 0.002, 0.22]],
    blowDeg: 85, crack: 0.55, lpOn: 3800, lpOff: 1100, drive: 2.3, intake: [900, 1.2, 0.5], tick: 0.08, rough: 0.06, level: 2.5, seed: 14,
  },
  v12: {        // supercar: a high-revving V12, smooth, hard and shrill at the top
    cyl: 12, angles: even(12), bank: null, idle: 1000, redline: 8800, limiter: 9000, rpmRef: 3000,
    modes: [[190, 0.009, 0.45], [540, 0.0055, 0.65], [1350, 0.0032, 0.6], [2800, 0.002, 0.45], [5400, 0.0012, 0.25]],
    blowDeg: 70, crack: 0.6, lpOn: 9000, lpOff: 2200, drive: 2.6, intake: [1900, 1.4, 0.7], tick: 0.09, rough: 0.03, level: 3, seed: 15,
  },
};
// which family each vehicle type uses (godot VehicleSpecs.TYPES)
export const ENGINE_OF_TYPE = { hatch: 'i4_small', sedan: 'i4', taxi: 'i4', suv: 'v8_truck', pickup: 'v8_truck', cruiser: 'v8_police', supercar: 'v12' };
export const ENGINE_LOOP = { level: 0.42, ref: 5, send: 0.1 };   // bus level, full-level distance (m), reverb send
export const ENGINE_CELLS = 6;            // rpm points per family, geometric from idle to limiter
export const ENGINE_LOADS = [0, 1];       // overrun, wide-open throttle
const LOOP_SECONDS = 1.2;                 // whole cycles nearest this length (24 cycles at rpmRef 2400)
const BAND_LIMIT = 12000;                 // real Hz: a cell is played up to one grid step (x1.5) higher; keeps it below Nyquist
// cell loudness (dB RMS re full scale, before the family normalisation): wide open at idle, the rise to the redline, the overrun
// drop. Design choices: an exterior engine from idle to the redline under load spans about 13 dB here (real cars: ~20 dB, games
// compress it so idle stays audible), and a closed throttle is ~9 dB under the pull at the same revs.
const LEVEL_IDLE_DB = -14, LEVEL_RANGE_DB = 10, OVERRUN_DB = 9;

export function engineRpms(fam) {
  const f = ENGINE_FAMILIES[fam], out = [];
  for (let i = 0; i < ENGINE_CELLS; i++) out.push(Math.round(f.idle * Math.pow(f.limiter / f.idle, i / (ENGINE_CELLS - 1))));
  return out;
}
export const cycleSamples = (fam) => Math.round(120 * SR / ENGINE_FAMILIES[fam].rpmRef);
// whole engine cycles in one loop cell (every cell of a family has this many)
export const engineLoopCycles = (fam) => Math.max(4, Math.round(LOOP_SECONDS * ENGINE_FAMILIES[fam].rpmRef / 120));
// the RMS a cell is set to, by design (see LEVEL_IDLE_DB): recorded cells (src/audio/recorded.js) are levelled the same way
export function engineCellRms(fam, rpm, load) {
  const f = ENGINE_FAMILIES[fam], r = clamp((rpm - f.idle) / (f.redline - f.idle), 0, 1);
  return Math.pow(10, (LEVEL_IDLE_DB + LEVEL_RANGE_DB * Math.pow(r, 0.7) - (load > 0.5 ? 0 : OVERRUN_DB)) / 20);
}

// a filter run over a periodic signal: three passes over the buffer, the last one kept (the filter has settled, the seam is exact)
function circ(x, mk) {
  const b = mk(), n = x.length, out = new Float32Array(n);
  for (let pass = 0; pass < 3; pass++) for (let i = 0; i < n; i++) { const y = b.run(x[i]); if (pass === 2) out[i] = y; }
  return out;
}
function circChain(x, sr, list) { let y = x; for (const [t, f, q, dB] of list) y = circ(y, () => new Biquad(sr, t, f, q, dB || 0)); return y; }

// Pressure events of an engine into `out` (length n samples at sample rate sr), events: [{at (samples, fractional), a}].
// wrap: periodic placement (loop cells); otherwise events past the end are cut.
function placeEvents(out, sr, fam, events, { load, rpm, wrap, rng }) {
  const f = ENGINE_FAMILIES[fam], n = out.length;
  const blowS = f.blowDeg / (6 * Math.max(rpm, 60));     // seconds of the blowdown pulse
  const ringK = 0.35 + 0.65 * load, crackK = f.crack * (0.12 + 0.88 * load * load);
  const maxDecay = Math.max(...f.modes.map((m) => m[1]));
  const kLen = Math.ceil((Math.max(blowS, 5 * maxDecay) + 0.002) * sr);
  const modes = f.modes.filter((m) => m[0] < sr * 0.45).map(([fr, dec, amp]) => ({ w: TAU * fr / sr, d: Math.exp(-1 / (dec * sr)), amp }));
  const crackLen = Math.ceil(0.004 * sr), crackD = Math.exp(-1 / (0.0007 * sr));
  for (const ev of events) {
    const i0 = Math.ceil(ev.at), frac = i0 - ev.at;
    for (let j = 0; j < kLen; j++) {
      let idx = i0 + j;
      if (idx >= n) { if (!wrap) break; idx %= n; }
      if (idx < 0) continue;
      const tau = (j + frac) / sr;
      let s = 0;
      if (tau < blowS) s += Math.sin(Math.PI * tau / blowS) * 1.4;
      let r = 0;
      for (const m of modes) r += m.amp * Math.pow(m.d, j + frac) * Math.sin(m.w * (j + frac));
      s += r * ringK;
      if (j < crackLen) s += rng.bi() * crackK * Math.pow(crackD, j);
      out[idx] += s * ev.a;
    }
  }
}

// One loop cell: rpm (real), load 0..1. Returns Float32Array of nCycles * cycleSamples samples (file at SR, pitch_scale 1 = rpmRef).
export function engineCell(fam, rpm, load, refScale = 0) {
  const f = ENGINE_FAMILIES[fam], P = cycleSamples(fam), nC = engineLoopCycles(fam);
  const sr = P * rpm / 120, n = P * nC, x = new Float32Array(n);
  const rng = makeRand(f.seed * 1000 + Math.round(rpm) + (load > 0.5 ? 7 : 0));
  const r = clamp((rpm - f.idle) / (f.redline - f.idle), 0, 1);
  const idleK = 1 - smooth(0, 0.25, r);                        // idle roughness fades out with revs
  const cylGain = f.angles.map(() => 1 + rng.bi() * 0.06);     // fixed cylinder-to-cylinder differences
  // on load the pulses are big and regular; on the overrun small and ragged (the burble of a closed throttle)
  const base = load > 0.5 ? (0.55 + 0.45 * r) : 0.5 * (0.6 + 0.4 * r);
  const jitA = load > 0.5 ? 0.05 + f.rough * idleK * 2 : 0.3, jitT = (0.004 + f.rough * idleK * 0.25) / f.cyl;
  const events = [], intakeEnv = new Float32Array(n), tickEnv = new Float32Array(n);
  const intakeD = Math.exp(-1 / (0.25 * (120 / rpm / f.cyl) * sr)), tickD = Math.exp(-1 / (0.0006 * sr));
  for (let c = 0; c < nC; c++) for (let k = 0; k < f.cyl; k++) {
    let at = (c + f.angles[k] / 720 + rng.bi() * jitT) * P;
    let a = base * cylGain[k] * (1 + rng.bi() * jitA);
    if (f.bank) { a *= f.bank[k]; if (f.bank[k] < 1) at += f.bankDelay * sr; }
    events.push({ at, a });
    // intake: the cylinder breathes half a cycle before it fires; the valve train ticks as each valve seats
    const ia = (at - P / 2 + n) % n, ti = Math.floor((at + P * 0.31) % n);
    intakeEnv[Math.floor(ia) % n] += a;
    tickEnv[ti] += 0.6 + 0.8 * rng();
  }
  placeEvents(x, sr, fam, events, { load, rpm, wrap: true, rng });
  // intake roar and valve ticks (periodic: the envelope decays around the loop twice so it has wrapped by the second lap)
  const env = (e, d) => { const o = new Float32Array(n); let y = 0; for (let p = 0; p < 2; p++) for (let i = 0; i < n; i++) { y = y * d + e[i]; if (p) o[i] = y; } return o; };
  const ie = env(intakeEnv, intakeD), te = env(tickEnv, tickD);
  const nz = noise(n, rng), bpI = circChain(nz.map((v, i) => v * ie[i]), sr, [['bp', f.intake[0] * (0.8 + 0.5 * r), f.intake[1]]]);
  const tk = circChain(noise(n, rng).map((v, i) => v * te[i]), sr, [['hp', 3500, 0.7]]);
  const iL = f.intake[2] * (load > 0.5 ? 0.25 + 0.75 * r : 0.08) * 0.5, tL = f.tick * (0.5 + 0.5 * r) * (load > 0.5 ? 0.6 : 1);
  for (let i = 0; i < n; i++) x[i] += bpI[i] * iL + tk[i] * tL;
  // the exhaust system: muffler low-pass (opens with revs and load), DC out, then the note's rasp on load
  const lp = load > 0.5 ? f.lpOn * (0.55 + 0.45 * r) : f.lpOff * (0.8 + 0.4 * r);
  let y = circChain(x, sr, [['hp', 28, 0.7], ['lp', lp, 0.6], ['lp', lp * 1.6, 0.5]]);
  if (load > 0.5 && f.drive > 1 && refScale > 0) {
    const k = f.drive, g = refScale * k, nrm = 1 / Math.tanh(k * 0.6);
    for (let i = 0; i < n; i++) y[i] = Math.tanh(y[i] * g) * nrm / refScale;
  }
  y = circChain(y, sr, [['lp', BAND_LIMIT, 0.6], ['lp', BAND_LIMIT * 1.1, 0.6]]);
  if (refScale > 0) {
    // level by design, not by where the resonances happen to fall: RMS rises with revs, the overrun sits OVERRUN_DB under the pull
    let ms = 0; for (let i = 0; i < n; i++) ms += y[i] * y[i];
    const want = engineCellRms(fam, rpm, load);
    const g = want / Math.sqrt(ms / n);
    for (let i = 0; i < n; i++) y[i] *= g;
  }
  return y;
}
// the scale that puts a family's loudest cell (wide open at the limiter) near 1 before the rasp: drive is then the same for every family
export function engineRefScale(fam) {
  const y = engineCell(fam, ENGINE_FAMILIES[fam].limiter, 1, 0);
  let s = 0; for (let i = 0; i < y.length; i++) s += y[i] * y[i];
  return 0.35 / Math.sqrt(s / y.length);
}

// A non-looping engine render with rpm(t) and load(t): start-up, shut-off. Returns Float32Array at SR.
function engineGlide(fam, secs, rpmAt, loadAt, seed) {
  const f = ENGINE_FAMILIES[fam], sr = SR, n = Math.round(secs * sr), x = new Float32Array(n), rng = makeRand(seed);
  let crank = 0, k = 0;     // crank angle (deg), next event index
  const evs = [];
  for (let i = 0; i < n; i++) {
    const t = i / sr, rpm = rpmAt(t);
    crank += rpm * 6 / sr;
    while (crank >= (Math.floor(k / f.cyl) * 720 + f.angles[k % f.cyl])) {
      const L = loadAt(t), r = clamp((rpm - f.idle) / (f.redline - f.idle), 0, 1);
      if (rpm > f.idle * 0.3) evs.push({ at: i, a: (L > 0.5 ? 0.55 + 0.45 * r : 0.22) * (1 + rng.bi() * 0.15) * (f.bank ? f.bank[k % f.cyl] : 1), rpm, L });
      k++;
    }
  }
  // place each event with the kernel of its own moment
  for (const e of evs) placeEvents(x, sr, fam, [{ at: e.at, a: e.a }], { load: e.L, rpm: e.rpm, wrap: false, rng });
  let y = x;
  for (const [t, fr, q] of [['hp', 28, 0.7], ['lp', f.lpOn * 0.7, 0.6]]) { const b = new Biquad(sr, t, fr, q); y = y.map((v) => b.run(v)); }
  return y;
}

function engineStart(fam) {
  const f = ENGINE_FAMILIES[fam], rng = makeRand(f.seed + 500), secs = 1.9, n = Math.round(secs * SR), out = new Float32Array(n);
  // starter motor: a whining pinion, loaded down by each compression stroke (rpm ~200, so cylinders x rpm / 120 bumps a second)
  const catchT = 0.55, bp = new Biquad(SR, 'bp', 1150, 1.4), comp = f.cyl * 200 / 120;
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR; if (t > catchT + 0.12) break;
    const lumpy = 0.75 + 0.25 * Math.sin(TAU * comp * t);
    ph += TAU * (620 + 160 * lumpy) / SR;
    const e = smooth(0, 0.03, t) * (1 - smooth(catchT, catchT + 0.12, t));
    out[i] = (Math.sin(ph) * 0.5 + Math.sin(ph * 2.01) * 0.25 + bp.run(rng.bi()) * 0.8) * e * lumpy * 0.35;
  }
  // the catch: revs flare to ~1.8 x idle and settle back to idle; the loop takes over from 1.5 s (the tail fades for it)
  const rpmAt = (t) => t < catchT ? 200 : f.idle * (1 + 0.85 * Math.exp(-(t - catchT - 0.18) * (t - catchT - 0.18) / 0.03) + 0.2 * Math.exp(-(t - catchT) / 0.5));
  const loadAt = (t) => (t > catchT && t < catchT + 0.3 ? 1 : 0.2);
  const eng = engineGlide(fam, secs, rpmAt, loadAt, f.seed + 501);
  for (let i = 0; i < n; i++) out[i] += eng[i] * smooth(catchT - 0.02, catchT + 0.03, i / SR) * 1.1;
  return fade(normalize(out, 0.9), SR, 0.002, 0.35);
}
function engineStop(fam) {
  const f = ENGINE_FAMILIES[fam], secs = 1.1;
  // key off: idle revs fall away over about half a second, the last compressions rock the engine on its mounts
  const rpmAt = (t) => f.idle * Math.max(0, 1 - t / 0.55) ** 1.4;
  const y = engineGlide(fam, secs, rpmAt, () => 0.2, f.seed + 600);
  const rng = makeRand(f.seed + 601), b = new Biquad(SR, 'lp', 90, 0.9);
  for (let i = Math.round(0.5 * SR); i < y.length; i++) { const t = i / SR - 0.5; y[i] += b.run(rng.bi()) * Math.exp(-t / 0.08) * 1.5; }
  return fade(normalize(y, 0.8), SR, 0.04, 0.2);
}
// Exhaust pop on the overrun: unburnt fuel lighting off in a hot exhaust (a sharp crack and the pipe's ring).
function exhaustPop(v) {
  const rng = makeRand(700 + v), n = Math.round(0.25 * SR), x = new Float32Array(n), fam = v % 2 ? 'v12' : 'v8_police';
  placeEvents(x, SR, fam, [{ at: 10, a: 1 }], { load: 1, rpm: 3000, wrap: false, rng });
  const c = new Float32Array(n), d = Math.exp(-1 / (0.0012 * SR)), hp = new Biquad(SR, 'hp', 700, 0.7);
  for (let i = 10; i < n; i++) c[i] = hp.run(rng.bi()) * Math.pow(d, i - 10) * 3;
  for (let i = 0; i < n; i++) x[i] += c[i];
  return fade(normalize(x, 0.9), SR, 0.0005, 0.05);
}

// ---- tyres, wind, screech, kerb, horn ----------------------------------------------------------------------------------------
// Periodic coloured noise for loops: one lap of white noise run three times through the colouring filter (the dsp.js pink /
// brown recipes), the last lap kept, so the loop seam is exact.
function circColoured(n, rng, kind) {
  const w = noise(n, rng), o = new Float32Array(n);
  let b0 = 0, b1 = 0, b2 = 0, y = 0;
  for (let pass = 0; pass < 3; pass++) for (let i = 0; i < n; i++) {
    let v;
    if (kind === 'pink') { b0 = 0.99765 * b0 + w[i] * 0.0990460; b1 = 0.96300 * b1 + w[i] * 0.2965164; b2 = 0.57000 * b2 + w[i] * 1.0526913; v = (b0 + b1 + b2 + w[i] * 0.1848) * 0.25; }
    else { y = y * 0.995 + w[i] * 0.1; v = y; }
    if (pass === 2) o[i] = v;
  }
  return o;
}
function tyreDry(k) {
  // road roar of tyres on dry asphalt at road speed k (0..1 = 0..144 km/h): low-mid roar from the tread and the cavity, a hiss above
  const n = Math.round(4 * SR), rng = makeRand(900 + Math.round(k * 100));   // 4 s: the same length as the wet grid (one synchronized stream)
  const roar = circChain(circColoured(n, rng, 'brown'), SR, [['hp', 60, 0.7], ['bp', 140 + 260 * k, 0.6], ['lp', 900 + 900 * k, 0.6]]);
  const mid = circChain(circColoured(n, rng, 'pink'), SR, [['bp', 500 + 700 * k, 0.8]]);
  const hiss = circChain(noise(n, rng), SR, [['bp', 1800 + 1600 * k, 0.9], ['lp', 6000, 0.6]]);
  const lvl = 0.25 + 0.75 * Math.pow(k, 1.3);
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) o[i] = (roar[i] * 2.2 + mid[i] * (0.35 + 0.5 * k) + hiss[i] * (0.04 + 0.12 * k)) * lvl;
  return o;
}
function screech() {
  // tyre squeal: rubber stick-slip, a few unstable partials that wander, chattering at 30-60 Hz, over a scrub of band noise
  const n = Math.round(2 * SR), rng = makeRand(950), o = new Float32Array(n), L = n / SR;
  const parts = [[1050, 1], [1630, 0.55], [2380, 0.4], [3350, 0.18]], ph = parts.map(() => rng() * TAU);
  const fm = [[2 / L, 0.03, rng() * TAU], [7 / L, 0.015, rng() * TAU], [19 / L, 0.008, rng() * TAU]];   // whole cycles per lap
  const scrub = circChain(noise(n, rng), SR, [['bp', 2200, 0.7]]), chat = circChain(noise(n, rng), SR, [['lp', 45, 0.7]]);
  let cn = 0; for (let i = 0; i < n; i++) cn = Math.max(cn, Math.abs(chat[i]));
  for (let i = 0; i < n; i++) {
    const t = i / SR; let m = 1; for (const [fr, d, p] of fm) m += d * Math.sin(TAU * fr * t + p);
    let s = 0;
    for (let k = 0; k < parts.length; k++) { ph[k] += TAU * parts[k][0] * m / SR; s += Math.sin(ph[k]) * parts[k][1]; }
    o[i] = s * (0.65 + 0.35 * chat[i] / cn) + scrub[i] * 0.5;
  }
  // (seamless: every partial is a whole number of Hz over a 2 s lap and every wobble a whole number of cycles per lap)
  return o;
}
function windCar() {
  // wind past the body at speed: broadband, buffeting slowly (whole cycles per lap so the loop is seamless)
  const n = Math.round(3 * SR), rng = makeRand(960), L = 3;
  const w = circChain(circColoured(n, rng, 'pink'), SR, [['hp', 180, 0.6], ['bp', 700, 0.5], ['lp', 4500, 0.6]]);
  const o = new Float32Array(n);
  for (let i = 0; i < n; i++) { const t = i / SR; o[i] = w[i] * (1 + 0.18 * Math.sin(TAU * 2 / L * t) + 0.1 * Math.sin(TAU * 5 / L * t + 1)); }
  return o;
}
function kerbThump(v) {
  // a wheel dropping off / hitting a kerb: tyre slap, the suspension bottoming (a dull low thud), a rattle of the body
  const rng = makeRand(980 + v), n = Math.round(0.45 * SR), o = new Float32Array(n), lp = new Biquad(SR, 'lp', 110 + 30 * v, 0.9);
  const slap = new Biquad(SR, 'bp', 900, 0.8), rat = [[310, 0.03], [740, 0.02], [1280, 0.012]].map(([f, d]) => [f * (1 + 0.05 * v), d, rng() * TAU]);
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    let s = lp.run(rng.bi()) * 4.5 * Math.exp(-t / 0.06) * Math.min(1, t / 0.002);
    s += slap.run(rng.bi()) * 0.6 * Math.exp(-t / 0.012);
    for (const [f, d, p] of rat) s += Math.sin(TAU * f * t + p) * 0.12 * Math.exp(-Math.max(0, t - 0.015) / d) * (t > 0.015 ? 1 : 0);
    o[i] = s;
  }
  return fade(normalize(o, 0.9), SR, 0.0005, 0.08);
}
function horn() {
  // a car horn: two electromagnetic diaphragm horns (about a major third apart), strongly buzzy; whole cycles in the lap
  const L = 1, n = SR * L, o = new Float32Array(n), f1 = 415, f2 = 523;
  for (let i = 0; i < n; i++) {
    const t = i / SR; let s = 0;
    for (let k = 1; k <= 14; k++) s += (Math.sin(TAU * f1 * k * t) * (k % 2 ? 1 : 0.6) + Math.sin(TAU * f2 * k * t + k) * (k % 2 ? 0.9 : 0.5)) / Math.pow(k, 0.9);
    o[i] = Math.tanh(s * 0.6);
  }
  return circChain(o, SR, [['hp', 300, 0.7], ['pk', 2200, 1.2, 6], ['lp', 4500, 0.7]]);
}

// one-shots and loops the mixer uses (name -> render); engine grids are baked separately (engineCell)
export const CAR_ONESHOTS = {
  exhaust_pop: { vars: 4, peak: 0.6, ref: 4, send: 0.35, cap: 3, render: exhaustPop },
  kerb_thump: { vars: 3, peak: 0.8, ref: 5, send: 0.15, cap: 3, render: kerbThump },
};
for (const fam of Object.keys(ENGINE_FAMILIES)) {
  CAR_ONESHOTS['engine_start_' + fam] = { vars: 1, peak: 0.8, ref: 5, send: 0.15, cap: 2, render: () => engineStart(fam) };
  CAR_ONESHOTS['engine_stop_' + fam] = { vars: 1, peak: 0.7, ref: 5, send: 0.15, cap: 2, render: () => engineStop(fam) };
}
export const CAR_LOOPS = {
  tires_dry: { grid: [0.12, 0.35, 0.65, 1], level: 0.15, ref: 4, send: 0.08, render: tyreDry },
  tire_screech: { level: 0.32, ref: 6, send: 0.25, render: screech },
  wind_car: { level: 0.1, ref: 1, send: 0, render: windCar },
  horn: { level: 0.3, ref: 6, send: 0.3, render: horn },
};
