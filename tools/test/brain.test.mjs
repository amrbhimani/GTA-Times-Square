// The minds of the crowd (src/game/brain/mind.js): who does what when something happens, with no engine running.
import test from 'node:test';
import assert from 'node:assert/strict';
import { makeTraits, makeMind, feel, fade, choose, weigh, STIMULI, TRAITS } from '../../src/game/brain/mind.js';
import { BARKS } from '../../src/game/brain/barks.js';

const mid = { bold: 0.5, curious: 0.5, social: 0.5, patient: 0.5, temper: 0.5, civic: 0.5 };
const mind = (t = {}) => makeMind({ ...mid, ...t });
const rngOf = (seed) => () => { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; return seed / 4294967296; };
// what a crowd of different people does about one event
function crowd(n, react) { const r = rngOf(7), out = {}; for (let i = 0; i < n; i++) { const g = react(makeMind(makeTraits(r))); out[g] = (out[g] || 0) + 1; } return out; }

test('traits are within 0..1 and the same for the same seed', () => {
  const a = makeTraits(rngOf(3)), b = makeTraits(rngOf(3)); assert.deepEqual(a, b);
  for (const k of TRAITS) assert.ok(a[k] >= 0 && a[k] <= 1);
});
test('with nothing wrong everybody goes about their business', () => {
  assert.deepEqual(crowd(200, (m) => choose(m, 1, {})), { go: 200 });
});
test('a gunshot close by scatters nearly everyone, and nobody goes on as before', () => {
  const g = crowd(400, (m) => { feel(m, 'shot', 4, 1, {}); return choose(m, 1, { dist: 4, armed: true, visible: true }); });
  assert.ok((g.flee || 0) + (g.cower || 0) > 380, JSON.stringify(g)); assert.ok(g.cower > 10, 'some freeze: ' + JSON.stringify(g)); assert.equal(g.go || 0, 0);
  assert.equal((g.fight || 0) + (g.confront || 0), 0);
});
test('a far shot draws a mixed answer: some run, some look or film', () => {
  const g = crowd(400, (m) => { feel(m, 'shot', 50, 1, { crime: true }); return choose(m, 1, { dist: 50, armed: true, visible: true, canReport: true }); });
  assert.ok(Object.keys(g).length >= 3, JSON.stringify(g)); assert.ok((g.film || 0) + (g.gawk || 0) + (g.report || 0) > 60, JSON.stringify(g));
});
test('a gun held on somebody a few metres away puts their hands up, even in the middle of something else', () => {
  const m = mind(); m.goal = 'film'; m.until = 99; feel(m, 'aimed', 4, 1, { crime: true });
  assert.equal(choose(m, 1, { dist: 4, aimed: true, armed: true, visible: true }), 'surrender');
});
test('hit by bare hands: the hot-headed and bold hit back, the timid run', () => {
  const hit = (m) => { feel(m, 'hurt', 1, 1, {}); return choose(m, 1, { dist: 1, armed: false, visible: true }); };
  assert.equal(hit(mind({ bold: 0.95, temper: 0.95 })), 'fight'); assert.ok(['flee', 'cower'].includes(hit(mind({ bold: 0.1, temper: 0.2 }))));
  const m = mind({ bold: 0.95, temper: 0.95 }); feel(m, 'hurt', 1, 1, {}); assert.notEqual(choose(m, 1, { dist: 1, armed: true, visible: true }), 'fight', 'nobody boxes a gun');
});
test('one shove is let go by the patient; again and again makes the hot-headed square up', () => {
  const a = mind({ temper: 0.2 }); feel(a, 'bump', 0.5, 1); assert.equal(choose(a, 1, { dist: 0.5, armed: false }), 'go');
  const b = mind({ temper: 0.9, bold: 0.8 }); for (let i = 0; i < 3; i++) feel(b, 'bump', 0.5, 1 + i); assert.ok(['confront', 'fight'].includes(choose(b, 4, { dist: 0.5, armed: false })));
});
test('the public-spirited ring the police once, from a distance', () => {
  const m = mind({ civic: 1, curious: 0.1 }); feel(m, 'blow', 13, 1, { crime: true }); const see = { dist: 13, visible: true, canReport: true, armed: false };
  assert.equal(choose(m, 1, see), 'report'); m.reported = true; assert.equal(weigh(m, 2, see).report, 0); assert.equal(weigh(mind({ civic: 1 }), 2, see).report, 0, 'no crime, no call');
});
test('people calm down and carry on', () => {
  const m = mind(); feel(m, 'explosion', 5, 1, {}); let t = 1; assert.notEqual(choose(m, t, { dist: 5 }), 'go');
  for (; t < 60; t += 0.5) { fade(m, 0.5); choose(m, t, { dist: 40 }); } assert.equal(m.goal, 'go'); assert.equal(m.threat, null); assert.equal(m.fear, 0);
});
test('fear falls with distance, and past its range an event is not noticed', () => {
  for (const [k, S] of Object.entries(STIMULI)) { const a = mind(), b = mind(); assert.ok(feel(a, k, 0, 1)); assert.ok(feel(b, k, S.range * 0.9, 1)); assert.ok(a.fear + a.anger + a.interest > b.fear + b.anger + b.interest, k); assert.equal(feel(mind(), k, S.range + 1, 1), false, k); }
  assert.throws(() => feel(mind(), 'nonsense', 1, 1));
});
test('every line somebody can say fits a subtitle', () => { for (const [k, l] of Object.entries(BARKS)) { assert.ok(l.length >= 3, k); for (const s of l) assert.ok(s.length <= 48, s); } });
