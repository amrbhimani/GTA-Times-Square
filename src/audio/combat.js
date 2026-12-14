// Weapon and explosion one-shots for the Godot port (baked by tools/godot-export/audio.js). The web game played its rifle,
// shotgun, sniper and explosion sounds from a private sample bank that is not shipped; these are synthesised in the style of
// oneshots.js pistol(): a muzzle crack, the body of the blast, a low thump, slap-backs off the facades, a diffuse tail.
import { makeRand, N, filt, filtSweep, noise, envExp, burst, sweepTone, ring, put, drive, fade, dcBlock } from './dsp.js';

// [crack Hz, crack tau s, body Hz, body tau, body amp, thump Hz from -> to, thump amp, drive, tail s, tail amp, slap gain]
// Design choices per weapon: the rifle is supersonic (a hard, bright crack, short body), the shotgun is all body and thump,
// the sniper rifle is the loudest crack and the longest roll down the street.
const GUNS = {
  rifle: { crack: [2600, 0.0035, 2.6], body: [1100, 0.016, 2.0], thump: [140, 55, 0.6], drive: 1.9, tail: [1.6, 0.26], slap: 1.0, len: 1.9 },
  shotgun: { crack: [1300, 0.006, 1.6], body: [480, 0.045, 3.0], thump: [110, 38, 1.3], drive: 1.6, tail: [1.9, 0.3], slap: 1.15, len: 2.2 },
  sniper: { crack: [3200, 0.003, 3.2], body: [850, 0.03, 2.6], thump: [120, 40, 1.1], drive: 2.2, tail: [2.6, 0.34], slap: 1.25, len: 3.0 },
};
function gun(sr, v, kind) {
  const g = GUNS[kind], rng = makeRand(3000 + v * 41 + kind.length * 7);
  const dry = new Float32Array(N(sr, 0.5));
  put(dry, burst(sr, rng, 0.06, { type: 'hp', f: g.crack[0] * (1 + 0.06 * v), q: 0.7, tau: g.crack[1], att: 0.00004, amp: g.crack[2] }), sr);
  put(dry, burst(sr, rng, 0.35, { type: 'bp', f: g.body[0] * (1 - 0.05 * v), q: 0.5, tau: g.body[1], att: 0.0002, amp: g.body[2] }), sr);
  put(dry, burst(sr, rng, 0.2, { type: 'bp', f: 2400 + 200 * v, q: 0.7, tau: g.body[1] * 0.6, att: 0.0001, amp: g.body[2] * 0.5 }), sr);
  put(dry, sweepTone(sr, 0.35, g.thump[0], g.thump[1], 0.025, 0.05, g.thump[2], 0.0004), sr);
  drive(dry, g.drive);
  const out = new Float32Array(N(sr, g.len));
  put(out, dry, sr);
  const slaps = [[0.083 + 0.007 * v, 0.3, 2800], [0.161 - 0.005 * v, 0.22, 2000], [0.252 + 0.01 * v, 0.15, 1500], [0.36, 0.1, 1100], [0.52 + 0.02 * v, 0.065, 850], [0.74, 0.04, 650]];
  for (const [t, gg, fc] of slaps) {
    const c = dry.slice(); filt(c, sr, 'lp', fc, 0.6); filt(c, sr, 'hp', 120, 0.7);
    put(out, c, sr, t, gg * g.slap);
  }
  const tail = noise(N(sr, g.tail[0]), rng); filtSweep(tail, sr, 'lp', 3200, 380, 0.6); filt(tail, sr, 'hp', 110, 0.7);
  envExp(tail, sr, g.tail[0] * 0.16, 0.03, g.tail[1]); put(out, tail, sr, 0.02);
  dcBlock(out, sr, 25);
  return fade(out, sr, 0.00005, 0.25);
}

// An explosion in a street: the shock (a broadband crack), the boom (a pressure wave falling to ~25 Hz), the fireball's roar
// darkening over a second and a half, debris and glass falling, and a long rumble rolling back off the buildings.
function explosion(sr, v, big) {
  const rng = makeRand(5000 + v * 13 + (big ? 100 : 0)), len = big ? 4.5 : 3.6, out = new Float32Array(N(sr, len));
  put(out, burst(sr, rng, 0.08, { type: 'hp', f: 900, tau: 0.008, att: 0.00005, amp: 2.2 }), sr);
  put(out, sweepTone(sr, 1.2, 75, 24, 0.12, big ? 0.32 : 0.24, big ? 3.0 : 2.4, 0.002), sr);
  const roar = noise(N(sr, 2.2), rng); filtSweep(roar, sr, 'lp', 2600, 160, 0.7); filt(roar, sr, 'hp', 30, 0.7);
  envExp(roar, sr, big ? 0.5 : 0.38, 0.01, 2.4); put(out, roar, sr, 0.005);
  const low = noise(N(sr, 2.5), rng); filt(low, sr, 'lp', 90, 0.8); envExp(low, sr, 0.6, 0.03, 6); put(out, low, sr);
  for (let i = 0; i < (big ? 34 : 24); i++) {
    const t = 0.25 + Math.pow(rng(), 1.6) * (len - 1.2), glass = rng() < 0.35;
    const b = glass ? ring(sr, 0.12, rng, [[rng.range(2500, 6000), 0.02, 0.5], [rng.range(6000, 9000), 0.012, 0.3]])
      : burst(sr, rng, 0.06, { type: 'bp', f: rng.range(500, 2500), q: 0.9, tau: 0.01, amp: 0.6 });
    put(out, b, sr, t, rng.range(0.06, 0.25) * Math.exp(-(t - 0.25) / 1.5));
  }
  const rumble = noise(N(sr, len - 0.3), rng); filtSweep(rumble, sr, 'lp', 700, 120, 0.6); filt(rumble, sr, 'hp', 35, 0.7);
  envExp(rumble, sr, big ? 1.1 : 0.85, 0.25, 0.5); put(out, rumble, sr, 0.15);
  drive(out, 1.3);
  dcBlock(out, sr, 20);
  return fade(out, sr, 0.00005, 0.6);
}

// Reloading: the magazine catch, the magazine out, a new one seated, the bolt / slide released.
function reload(sr, v) {
  const rng = makeRand(6000 + v), out = new Float32Array(N(sr, 0.5));
  const click = (at, f, amp) => { put(out, ring(sr, 0.06, rng, [[f, 0.006, 0.6], [f * 1.9, 0.004, 0.4], [f * 0.45, 0.01, 0.3]]), sr, at, amp); put(out, burst(sr, rng, 0.02, { type: 'hp', f: 2500, tau: 0.002, amp: amp * 0.7 }), sr, at); };
  if (v === 0) { click(0, 2100, 0.5); click(0.09, 1500, 0.7); } else { click(0, 1800, 0.8); click(0.12, 2600, 0.9); }
  return fade(out, sr, 0.0001, 0.03);
}

// name -> {vars, peak, ref, send, cap, render(sr, v)} (the ONESHOTS fields of oneshots.js)
export const COMBAT_ONESHOTS = {
  rifle_shot: { vars: 3, peak: 0.97, ref: 12, send: 0.6, cap: 8, render: (sr, v) => gun(sr, v, 'rifle') },
  shotgun_shot: { vars: 2, peak: 0.98, ref: 12, send: 0.6, cap: 4, render: (sr, v) => gun(sr, v, 'shotgun') },
  sniper_shot: { vars: 2, peak: 0.99, ref: 18, send: 0.7, cap: 3, render: (sr, v) => gun(sr, v, 'sniper') },
  explosion: { vars: 2, peak: 0.99, ref: 25, send: 0.8, cap: 3, render: (sr, v) => explosion(sr, v, false) },
  blast_outdoor: { vars: 2, peak: 0.99, ref: 30, send: 0.8, cap: 3, render: (sr, v) => explosion(sr, v, true) },
  reload: { vars: 2, peak: 0.35, ref: 1.5, send: 0.08, cap: 2, render: reload },
};
