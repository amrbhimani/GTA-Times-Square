// How the lead moves on foot (the same module as godot/scripts/game/locomotion.gd): his paces, how his speed and line
// of travel change, and his jump.
//
// The numbers are taken from the motion-capture clips he is animated with (tools/mocap/README.md, "The game's motion";
// `pnpm mocap:bake` prints them), so the body moves over the ground as the captured men moved:
//   paces    the walk, jog and run clips' own speeds;
//   starts   from a stand his speed is the start clip's own speed at each distance covered, so the clip plays evenly
//            and its planted feet stay planted (mocap/lead.js plays it by distance);
//   stops    letting go, his speed is the stop clip's own at each distance still to go;
//   turning  the line of travel turns no faster than a runner's shoes hold (TURN_ACCEL);
//   jumps    real gravity, in the air for as long as the captured jump was, leaving the ground when its feet do.
import { angleDelta, clamp, damp, lerp } from '../core/util.js';
import { CLIPS, START_FLOOR, startFrame, curveAt } from '../characters/mocap/index.js';

// walk: the walk clip's own 1.48 m/s (CMU 39_14). jog: the jog clip's own (CMU 09_02). sprint: DESIGN, 1.23 x the run
// clip's 4.87 m/s (CMU 127_08, the fastest steady run in the capture volume); above the clip's own speed lead.js shortens
// its ground contacts, and much further than this the stride outruns the legs (it was 6.4 on a 4.08 m/s clip).
export const PACE = { walk: 1.5, jog: 3.45, sprint: 6.0, aim: 1.3 };
export const RUN_FROM = 2.6;   // m/s from which a start or a stop is the running clip's (lead.js's own threshold)

// DESIGN: how much faster than captured each start and stop is played. The men in the captures were in no hurry (the
// walk's start takes 2 s to reach 1.35 m/s); a player's are a brisker man's. A clip played k times faster is the same
// steps over the same ground with k x k the acceleration: the running stop's hardest 3.5 m/s2 becomes 7.9, about what
// shoes hold on dry asphalt.
export const RATE = { start_walk: 1.6, start_run: 1.35, stop_walk: 2.0, stop_run: 1.5 };
const ACCEL = 4.5;         // m/s2 gaining pace while already moving: the hardest of the running start (CMU 127_03)
const BRAKE = 4.5;         // m/s2 dropping to a slower pace while moving. DESIGN: as ACCEL
export const BRAKE_PLANT = 7.0;   // m/s2 braking to reverse. DESIGN: 1.5 x the hardest of the captured quick stop (CMU 127_05, 4.7)
const LAND_ACCEL = 8.0;    // m/s2 in the steps after a landing
// DESIGN: 0.8 g sideways. The line of travel turns at TURN_ACCEL / speed: all but at once at a walk, 2.3 rad/s at a
// jog, 1.3 at a sprint (a 4.5 m arc). It was 3.6 rad/s at a sprint, 2.3 g.
const TURN_ACCEL = 8.0;
const TURN_MAX = 9.5;      // rad/s

// ---- the jump ------------------------------------------------------------------------------------------------------
// Two captured jumps (lead.js plays their clips): from a stand or a walk, a two-footed jump forward (CMU 105_39); from a
// jog or faster, a leap off one foot (CMU 127_25). Each number below is the clip's own; check() says which no longer do.
export const GRAVITY = 9.81;
export const JUMP_RUN_FROM = 2.2;   // m/s from which it is the leap. DESIGN: between the walk and the jog
export const JUMP = {
  // pre: s of gather. flight: s in the air (so he leaves the ground at GRAVITY x flight / 2 = 2.37 m/s and his hips rise
  // 0.29 m). travel: m he lands ahead of where he stood. land: s the landing holds him, still: s of it before he can step away.
  stand: { clip: 'jump_stand', pre: 0.217, flight: 0.483, travel: 1.34, land: 0.6, still: 0.3 },
  // pre_d: m he covers from the take-off foot's touch-down to leaving the ground (0.217 s in the capture, at 2.6 m/s;
  // faster, he covers it sooner). flight: 0.55 s, off at 2.70 m/s, the hips rising 0.37 m. land_d: m the landing step covers.
  run: { clip: 'jump_run', pre_d: 0.57, pre_max: 0.217, pre_min: 0.09, flight: 0.55, land_d: 0.57, land_max: 0.267, land_min: 0.12 },
};
export const JUMP_STEP = 0.3;    // m: a drop of more than this is a fall, not a step
export const JUMP_COOL = 0.18;   // s after a landing before the next jump

// A start or stop clip's speed over its own ground: per frame the root's distance (from the entry frame for a start, to
// the end for a stop) and speed, the speed made to fall steadily in a stop (a step's ripple must not speed him up).
const profiles = {};
function profile(name) {
  if (name in profiles) return profiles[name];
  const c = CLIPS[name]; let out = null;
  if (c && c.root) {
    const stop = name.startsWith('stop'), i0 = stop ? 0 : Math.floor(startFrame(name)), zEnd = c.root[(c.n - 1) * 3 + 1], d = [], v = [];
    let low = Infinity;
    for (let i = i0; i < c.n; i++) {
      let s = c.speedCurve[i]; if (stop) { low = Math.min(low, s); s = low; }
      d.push(stop ? zEnd - c.root[i * 3 + 1] : c.root[i * 3 + 1] - c.root[i0 * 3 + 1]); v.push(s);
    }
    out = { d, v, rate: RATE[name] };
  }
  return (profiles[name] = out);
}
// the profile's speed (already RATE times the capture's) at a distance; d runs up through a start and down through a stop
function speedAt(P, dist, rising) {
  const { d, v } = P, n = d.length; let i = 0;
  if (rising) while (i < n - 1 && d[i + 1] < dist) i++; else while (i < n - 1 && d[i + 1] > dist) i++;
  const j = Math.min(n - 1, i + 1), span = d[j] - d[i], u = Math.abs(span) > 1e-6 ? clamp((dist - d[i]) / span, 0, 1) : 0;
  return lerp(v[i], v[j], u) * P.rate;
}

// Metres he still travels if he lets go now (what lead.js plays the stop clip by), null when he is not stopping.
export const stopRemaining = (p) => (p.stopClip ? p.stopRem : null);

// One step of speed and line of travel. p: { speed, moveHeading } (and the start or stop he is following, kept on it).
// want: the heading asked for (null: none). pace: the speed asked for. landing: in the steps after a jump. Returns the
// speed he is heading for (what lead.js takes as his intent).
export function steer(p, want, pace, landing, dt) {
  let target = pace, reversing = false;
  if (want != null) {
    const angle = angleDelta(p.moveHeading, want), error = Math.abs(angle);
    // Brake into a reversal before pivoting. A tight turn from rest takes a
    // step around the supporting leg instead of accelerating backwards.
    if (error > 2.2 && p.speed > 0.45) { target = 0; reversing = true; }
    else {
      const limit = Math.min(TURN_MAX, TURN_ACCEL / Math.max(p.speed, 0.01)) * dt;
      p.moveHeading += clamp(angle, -limit, limit);
      target *= clamp(1.24 - error * 0.53, 0.04, 1);
    }
  }
  if (target <= 0 && !reversing) { stop(p, dt); return 0; }
  p.stopClip = null;
  if (reversing) { p.startClip = null; p.speed = Math.max(0, p.speed - BRAKE_PLANT * dt); return 0; }
  // from a stand: along the start clip, until it has him at his pace
  if (!p.startClip && p.speed < START_FLOOR && pace > p.speed && !landing) {
    const name = pace > RUN_FROM ? 'start_run' : 'start_walk';
    if (profile(name)) { p.startClip = name; p.startD = 0; }
  }
  if (p.startClip) {
    const P = profile(p.startClip), v = speedAt(P, p.startD, true);
    if (v >= pace || p.startD >= P.d[P.d.length - 1] || landing) p.startClip = null;
    else { p.speed = Math.min(target, Math.max(v, START_FLOOR)); p.startD += p.speed * dt; return target; }
  }
  const accel = landing ? LAND_ACCEL : target < p.speed ? BRAKE : ACCEL;
  p.speed += clamp(damp(0, target - p.speed, 16, dt), -accel * dt, accel * dt);
  return target;
}

// letting go: down the stop clip's own speeds
function stop(p, dt) {
  p.startClip = null;
  if (p.speed <= 0) { p.speed = 0; p.stopClip = null; return; }
  if (!p.stopClip) {
    const name = p.speed > RUN_FROM ? 'stop_run' : 'stop_walk', P = profile(name);
    if (!P) { p.speed = Math.max(0, p.speed - BRAKE * dt); return; }   // (no clips: the capsule stand-in)
    // where the clip is going as fast as he is: from there it has stopRem to go
    let i = 0; while (i < P.v.length - 1 && P.v[i] * P.rate > p.speed) i++;
    p.stopClip = name; p.stopRem = P.d[i];
    if (i === 0 && P.v[0] * P.rate < p.speed) p.stopRem += (p.speed * p.speed - (P.v[0] * P.rate) ** 2) / (2 * BRAKE_PLANT);   // faster than the clip ever is: braked down to it first
  }
  const Q = profile(p.stopClip), top = Q.v[0] * Q.rate;
  const want = p.stopRem <= Q.d[0] ? speedAt(Q, p.stopRem, false) : Math.sqrt(top * top + 2 * BRAKE_PLANT * (p.stopRem - Q.d[0]));
  p.speed = Math.min(p.speed, want);
  p.stopRem -= p.speed * dt;
  if (p.stopRem <= 0.004 || p.speed < 0.04) { p.speed = 0; p.stopRem = 0; }
}

// Take the direction and distance the collider actually travelled. External
// pushes (passing cars, depenetration) cannot give the runner extra speed.
export function groundMotion(p, dx, dz, dt) {
  const distance = Math.hypot(dx, dz);
  const speed = Math.min(p.speed, distance / Math.max(dt, 1e-6));
  const heading = speed > 0.04 ? Math.atan2(dx, dz) : p.moveHeading;
  p.speed = speed < 0.02 ? 0 : speed;
  return heading;
}

// ---- the jump's numbers ------------------------------------------------------------------------------------------
export const jumpKind = (speed) => (speed >= JUMP_RUN_FROM ? 'run' : 'stand');
// seconds of gather before he leaves the ground
export const jumpPreTime = (kind, speed) => (kind === 'stand' ? JUMP.stand.pre : clamp(JUMP.run.pre_d / Math.max(speed, 0.1), JUMP.run.pre_min, JUMP.run.pre_max));
// vertical speed he leaves the ground with: free fall brings him back to the height he left after the clip's own flight
export const jumpTakeoff = (kind) => GRAVITY * JUMP[kind].flight / 2;
// speed over the ground he flies with: his own, or from a stand the captured jump's
export const jumpSpeed = (kind, speed) => (kind === 'stand' ? JUMP.stand.travel / JUMP.stand.flight : speed);
// seconds the landing takes
export const jumpLandTime = (kind, speed) => (kind === 'stand' ? JUMP.stand.land : clamp(JUMP.run.land_d / Math.max(speed, 0.1), JUMP.run.land_min, JUMP.run.land_max));
// How far through the flight he is, 0 leaving the ground .. 1 landing, from how long he has flown and how long until he
// reaches the ground under him (h below, falling at vy); a fall off an edge starts at the top of the arc.
export function jumpProgress(t, vy, h, fall) {
  const left = (vy + Math.sqrt(Math.max(0, vy * vy + 2 * GRAVITY * Math.max(h, 0)))) / GRAVITY, u = t / Math.max(t + left, 1e-4);
  return fall ? 0.5 + 0.5 * u : u;
}
// How far his soles are above his root at this point of the flight (m): with it he clears what his feet clear.
export function jumpTuck(kind, u) {
  const c = CLIPS[JUMP[kind].clip];
  return c ? curveAt(c.tuck, c.take + (c.land - c.take) * clamp(u, 0, 1)) : 0;
}

// The constants above against the clips they were read from: a list of what no longer agrees (tools/test checks it is empty).
export function check() {
  const out = [];
  for (const [kind, K] of Object.entries(JUMP)) {
    const c = CLIPS[K.clip];
    if (!c) { out.push(`no clip ${K.clip} in clips.json; run pnpm mocap:bake`); continue; }
    const fps = (c.n - 1) / c.dur, flight = (c.land - c.take) / fps, z = (i) => c.root[i * 3 + 1];
    let bad = Math.abs(flight - K.flight) > 0.02;
    if (kind === 'stand') bad ||= Math.abs(c.take / fps - K.pre) > 0.02 || Math.abs(z(c.land) - z(c.take) - K.travel) > 0.03;
    else bad ||= Math.abs(z(c.take) - K.pre_d) > 0.03 || Math.abs(c.take / fps - K.pre_max) > 0.02 || Math.abs(z(c.n - 1) - z(c.land) - K.land_d) > 0.03;
    if (bad) out.push(`JUMP.${kind} no longer matches clip ${K.clip} (flight ${flight.toFixed(3)} s, gather ${(c.take / fps).toFixed(3)} s over ${z(c.take).toFixed(2)} m, ${(z(c.land) - z(c.take)).toFixed(2)} m in the air, landing over ${(z(c.n - 1) - z(c.land)).toFixed(2)} m): update the constants from pnpm mocap:bake`);
  }
  for (const name of Object.keys(RATE)) if (!CLIPS[name]) out.push(`no clip ${name} in clips.json`);
  return out;
}
