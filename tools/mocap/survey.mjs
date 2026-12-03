#!/usr/bin/env node
// Survey of the CMU walks in sources.json: every straight, steady gait cycle (left heel strike to the next) of every
// trial described as a walk is baked as a loop and measured like the game's clips (lib/gait.mjs), so the walking clips
// can be chosen by how closely they walk like people. Prints a table per speed band, best first.
//
//   pnpm mocap:survey [-- --trials 07_01,08_02] [--top 12]
import { parseArgs } from 'node:util';
import { P, readJSON } from './lib/paths.mjs';
import { fk } from './lib/acclaim.mjs';
import { loadTrial, bakeLoop } from './lib/loop.mjs';
import { kinematics, heelStrikes, measure, outside } from './lib/gait.mjs';

const { values: opt } = parseArgs({ options: { trials: { type: 'string' }, top: { type: 'string', default: '12' }, json: { type: 'string' } } });
const sources = readJSON(P.sources);
const WALK = /^(slow |brisk )?walk( forward)?(\/stride)?$/;   // straight walks only (no turns, veers, stops)
const trials = opt.trials ? opt.trials.split(',') : Object.keys(sources.trials).filter((t) => WALK.test(sources.trials[t]));
const MAX_TURN = 8;          // degrees of heading change allowed over a cycle (a loop must walk straight)
const CYCLE = [70, 200];     // frames at 120 Hz a walking cycle may last (0.6-1.7 s)

const rows = [];
for (const trial of trials) {
  const { asf, am } = loadTrial(trial);
  const G = am.map((f) => fk(asf, f));
  // Zeni heel strikes of the left foot on the raw capture: the ankle furthest ahead of the pelvis along the local travel
  const W = 30, ahead = G.map((g, i) => {
    const a = G[Math.max(0, i - W)].root.end, b = G[Math.min(G.length - 1, i + W)].root.end;
    const d = b.clone().sub(a).setY(0); if (d.length() < 1e-6) return 0; d.normalize();
    return g.ltibia.end.clone().sub(g.root.end).dot(d);
  });
  const hs = [];
  for (let i = W; i < G.length - W; i++) if (ahead[i] > 0.15 && ahead[i] >= ahead[i - 1] && ahead[i] > ahead[i + 1] && (!hs.length || i - hs[hs.length - 1] > CYCLE[0] / 2)) hs.push(i);
  for (let k = 0; k + 1 < hs.length; k++) {
    const from = hs[k], to = hs[k + 1];
    if (to - from < CYCLE[0] || to - from > CYCLE[1]) continue;
    const heading = (i) => { const a = G[Math.max(0, i - W)].root.end, b = G[Math.min(G.length - 1, i + W)].root.end; return Math.atan2(b.x - a.x, b.z - a.z); };
    const turn = Math.abs(((heading(to) - heading(from)) * 180 / Math.PI + 540) % 360 - 180);
    if (turn > MAX_TURN) continue;
    let c;
    try { c = bakeLoop({ name: `${trial}:${from}`, trial, from, to }); } catch (e) { continue; }
    const K = kinematics(c.frames.concat(c.frames));
    const h = [0, 1].map((s) => heelStrikes(K, s, c.n / 2).find((i) => i < c.n));
    if (h.some((x) => x === undefined)) continue;
    const m = measure(K, 0, c.n, c.n / c.dur, c.speed, h);
    rows.push({ trial, from, to, turn, seamDeg: c.seamDeg, seamCm: c.seamCm, ...m, off: outside({ ...m, cadence: undefined }) });
  }
}

if (opt.json) (await import('node:fs')).writeFileSync(opt.json, JSON.stringify(rows));
const BANDS = [['slow (0.95-1.3 m/s)', 0.95, 1.3], ['normal (1.35-1.9 m/s)', 1.35, 1.9]];
const f = (x, d = 1) => x.toFixed(d).padStart(5);
for (const [label, lo, hi] of BANDS) {
  const list = rows.filter((r) => r.speed >= lo && r.speed < hi).sort((a, b) => a.off - b.off || a.seamDeg - b.seamDeg);
  console.log(`\n${label}: ${list.length} cycles   (off = distance outside the reference ranges; seam = the cycle's end against its start)`);
  console.log('  trial  frames      m/s  steps/min  kneeHS  kneePk  midSt  thighArc  thighPk  armArc  hipRise  list  seam deg/cm   off');
  for (const r of list.slice(0, +opt.top)) {
    console.log(`  ${r.trial}  ${String(r.from).padStart(4)}-${String(r.to).padEnd(4)}  ${f(r.speed, 2)}  ${f(r.cadence, 0)}     ${f(r.kneeHS)}  ${f(r.kneePeak)}  ${f(r.kneeMidStance)}   ${f(r.thighArc)}    ${f(r.thighPeak)}   ${f(r.armArc)}   ${f(r.hipRise)}  ${f(r.list)}  ${f(r.seamDeg)}/${r.seamCm.toFixed(1).padStart(4)}  ${r.off.toFixed(2)}`);
  }
}
