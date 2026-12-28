// What goes on in one bystander's head, with nothing of the engine in it (tools/test/brain.test.mjs runs it alone).
// Things that happen (STIMULI) raise fear, anger and interest by how near they are and by who this is (makeTraits);
// the three die down with time; choose() weighs what the person could do now and returns the best of it. index.js
// feeds in what somebody can see and hear, and carries out what they decide. Every number here is a design choice.

export const TRAITS = ['bold', 'curious', 'social', 'patient', 'temper', 'civic'];
// two draws averaged: most people are near the middle, a few are extreme
export function makeTraits(rng, { old = false } = {}) {
  const t = {}; for (const k of TRAITS) t[k] = (rng() + rng()) / 2;
  if (old) { t.bold *= 0.75; t.patient = Math.min(1, t.patient + 0.15); }
  return t;
}

// What each event does to somebody right beside it, and how far off it can still be noticed (m). sight: it has to be seen.
export const STIMULI = {
  shot: { fear: 1.05, interest: 0.9, range: 55, threat: true, armed: true },
  explosion: { fear: 1.25, interest: 1, range: 90, threat: true, armed: true },
  death: { fear: 0.85, interest: 0.4, range: 22, threat: true, sight: true },
  blow: { fear: 0.4, interest: 0.7, range: 14, threat: true, sight: true },        // somebody is being beaten
  aimed: { fear: 0.95, range: 30, threat: true, armed: true, sight: true },        // a gun pointed at them
  weapon: { fear: 0.36, interest: 0.25, range: 14, threat: true, armed: true, sight: true },   // a gun or a knife in somebody's hand
  hurt: { fear: 0.6, anger: 0.95, range: 3, threat: true },
  robbed: { fear: 0.45, anger: 0.9, range: 6, threat: true },                      // pulled out of their car
  bump: { anger: 0.38, interest: 0.15, range: 3 },
  car: { fear: 0.3, anger: 0.4, interest: 0.3, range: 8 },                         // a car that nearly had them
  crash: { fear: 0.12, interest: 0.75, range: 32 },
  panic: { fear: 0.42, interest: 0.45, range: 14 },                                // somebody else running and screaming
};
const FAR_SHARE = 0.3;                 // of an event's strength left at the edge of its range
const FADE = { fear: 8, anger: 9, interest: 6 };   // s for a feeling to fall to 1/e in somebody of middling patience
const HOLD = { flee: 5, cower: 4, surrender: 1.5, film: 6, gawk: 3, report: 6, confront: 3, fight: 4 };   // s a decision stands before it is thought over
const FORGET = 25;                     // s after which a threat that has not been seen again is over

export function makeMind(traits) {
  return { traits, fear: 0, anger: 0, interest: 0, goal: 'go', until: 0, threat: null, crime: 0, reported: false, spread: false };
}

const clamp1 = (v) => (v < 0 ? 0 : v > 1.5 ? 1.5 : v);
// something happened `dist` metres away at (x, z). crime: the player did it, and it is a matter for the police
export function feel(m, kind, dist, now, { x = 0, z = 0, crime = false } = {}) {
  const s = STIMULI[kind]; if (!s) throw new Error('brain: no stimulus called ' + kind);
  if (dist > s.range) return false;
  const k = 1 - (1 - FAR_SHARE) * dist / s.range, t = m.traits;
  m.fear = clamp1(m.fear + (s.fear || 0) * k * (1.3 - 0.75 * t.bold));
  m.anger = clamp1(m.anger + (s.anger || 0) * k * (0.45 + 1.0 * t.temper));
  m.interest = clamp1(m.interest + (s.interest || 0) * k * (0.5 + t.curious));
  if (s.threat) m.threat = { x, z, t: now, armed: !!s.armed || !!(m.threat?.armed && now - m.threat.t < FORGET) };
  else if (!m.threat) m.focus = { x, z, t: now };
  if (crime) { m.crime = now; m.reported = false; }
  if (s.fear > 0.3) m.until = Math.min(m.until, now);     // think again at once
  return true;
}

export function fade(m, dt) {
  const p = 1.3 - 0.6 * m.traits.patient;
  for (const k in FADE) { m[k] *= Math.exp(-dt / (FADE[k] * p)); if (m[k] < 0.01) m[k] = 0; }
}

// How much each course appeals. see: { dist: to the threat (m), aimed: a gun is on them now, armed: the threat is armed,
// visible: they can see it, canReport }
export function weigh(m, now, see) {
  const t = m.traits, { fear, anger, interest } = m, live = m.threat && now - m.threat.t < FORGET, d = see.dist ?? 99, near = Math.max(0, 1 - d / 12), armed = see.armed ?? m.threat?.armed;
  const crime = m.crime && now - m.crime < FORGET && !m.reported;
  return {
    go: 0.3,
    flee: live || fear > 0.5 ? fear * (1.15 - 0.35 * t.bold) : 0,
    // frozen on the spot: the least bold, with it right on top of them
    cower: live && fear > 0.7 ? fear * (0.45 + 0.75 * near) * (1.35 - 1.1 * t.bold) : 0,
    surrender: see.aimed && d < 9 ? 0.9 + 0.5 * fear : 0,
    film: (live || m.focus) && see.visible !== false && d > 9 ? (interest * 1.3 * t.curious + 0.05) * (fear < 0.65 ? 1 : 0) : 0,
    gawk: (live || m.focus) && see.visible !== false ? interest * 0.95 * (fear < 0.5 ? 1 : 0) : 0,
    report: crime && see.canReport && d > 10 ? Math.max(0, 1.4 * (t.civic - 0.35)) * (fear < 0.8 ? 1 : 0.4) : 0,
    confront: d < 7 && !armed ? anger * (0.35 + 0.8 * t.bold) : 0,
    fight: d < 9 && !armed ? (anger - 0.45) * (0.4 + 1.5 * t.bold * t.temper) * 1.6 : 0,
  };
}
// -> what to do now. A course already taken is kept until its time is up, unless something new has happened.
export function choose(m, now, see) {
  if (now < m.until && !(see.aimed && m.goal !== 'surrender')) return m.goal;
  const w = weigh(m, now, see); let best = 'go', top = w.go;
  for (const k in w) { const v = w[k] + (k === m.goal && k !== 'go' ? 0.12 : 0); if (v > top) { top = v; best = k; } }
  m.goal = best; m.until = now + (HOLD[best] ? HOLD[best] * (0.75 + 0.5 * m.traits.patient) : 0);
  if (best === 'go' && m.threat && now - m.threat.t > FORGET) m.threat = null;
  if (best === 'go' && m.focus && now - m.focus.t > FORGET / 2) m.focus = null;
  return best;
}
