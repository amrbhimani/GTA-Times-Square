// The chase camera. Where the lens wants to be behind a driven car, and how fast it may get there.
//
// The old camera chased a point behind the car with a world-space lerp, so its distance grew in proportion to speed
// (a lerp at rate 12 trails v / 12 m: 6.7 m at 290 km/h), and its FOV grew linearly to +16 degrees by 137 km/h: at full
// throttle the picture zoomed out in a few seconds. Here the boom is fixed to the car and every change runs through a
// critically damped spring, so nothing can move faster than its spring allows, whatever the car does:
//   - distance and FOV follow an eased, capped curve of speed (an S-curve: almost nothing at town speeds, most of the
//     change between about 80 and 180 km/h, flat beyond), from a speed that is itself smoothed, so a speed that swings
//     a few km/h does not pump the picture
//   - acceleration lets the car pull away a little (up to +0.3 m), braking lets the lens close in (up to -0.5 m) and
//     dip (up to 10 cm, the look point too), all through the same springs
//   - the boom swings after the car's heading on a spring (so in a turn you see a little of the car's flank), leans
//     toward the way the car is actually travelling in a slide, and the look point leads into the corner
//   - the lens follows the car's height on a slightly under-damped spring: a kerb or a landing gives a small drop and
//     settle
//   - a faint shake only near top speed (above about 190 km/h, full at 300)
//   - the mouse swings the boom round; once it is let go for a second (and the car is moving) it eases back behind
// Everything that depends on the car comes from its dimensions (v.dims), so any model (and any future hero car) frames
// the same way.
import { angleDelta } from '../core/util.js';

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const sstep = (a, b, x) => { const t = clamp((x - a) / (b - a), 0, 1); return t * t * (3 - 2 * t); };

// the eased, capped share of the speed effect: 0 at rest, 0.12 at 60 km/h, 0.5 at 115 km/h, 0.84 at 200, 0.95 at 300
export const speedEase = (s) => { const x = Math.max(0, s) / 32, x3 = x * x * x; return x3 / (1 + x3); };

export const CHASE = {
  fov: 57, fovGain: 7,          // degrees at rest, and added at the top of the curve
  distGain: 1.1, hGain: -0.1,   // metres added to the boom and to the height at the top of the curve
  accelLag: 0.045, lagMax: 0.3, brakeIn: 0.5, brakeDip: 0.1,
  wDist: 2.0, wFov: 1.6, wYaw: 4.6, wYawXfer: 2.4, wH: 7.5, zH: 0.6,
  recentreHold: 1.0, wRecentre: 2.2,
};

export function makeChaseCam() {
  const st = { on: false };
  // one critically damped (or, with z < 1, under-damped) spring step, semi-implicit, sub-stepped for long frames
  function spring(k, target, w, z, dt) {
    const n = Math.max(1, Math.ceil(dt * w / 0.25)), h = dt / n;
    for (let i = 0; i < n; i++) { st[k + 'V'] += (-w * w * (st[k] - target) - 2 * z * w * st[k + 'V']) * h; st[k] += st[k + 'V'] * h; }
    return st[k];
  }
  const geo = (v) => {
    const L = v.dims?.length ?? 4.6, H = v.dims?.height ?? 1.45;
    return { dist: 1.95 + 0.9 * L, h: H + 0.92, look: 0.35 + 0.62 * H, pivot: 0.8 * H, ahead: 0.55 * L };
  };
  function targets(v, g, sS, aS, xfer) {
    const k = speedEase(sS), lag = clamp(aS * CHASE.accelLag, -CHASE.brakeIn, CHASE.lagMax), brk = clamp(-aS / 9, 0, 1);
    const xf = xfer ? 1 : 0;
    return { dist: g.dist + CHASE.distGain * k + lag - 0.85 * xf, fov: CHASE.fov + CHASE.fovGain * k, h: CHASE.hGain * k - CHASE.brakeDip * brk - 0.18 * xf, brk };
  }
  const out = { yaw: 0, dist: 0, camY: 0, fov: 57, pivotY: 1, lx: 0, ly: 0, lz: 0, sx: 0, sy: 0, sz: 0, orbit: 0, pitch: 0 };

  // put every spring at rest on its target (entering a car, a restart, a staged shot)
  function reset(v, camYaw) {
    const g = geo(v), s = Math.abs(v.speed || 0), t = targets(v, g, s, 0, false);
    Object.assign(st, { on: true, v, sS: s, aS: 0, lastSp: v.speed || 0, lastHead: v.heading, rS: 0,
      yaw: camYaw ?? v.heading, yawV: 0, dist: t.dist, distV: 0, fov: t.fov, fovV: 0, hOff: t.h, hOffV: 0, brk: 0, brkV: 0,
      camY: v.pos.y, camYV: 0, lead: 0, leadV: 0, orbitV: 0, idle: 9, t: 0 });
  }

  // p: the player (orbit, pitch, orbitIdle are its fields, set by the mouse); xfer: getting in or out
  function update(v, dt, p, xfer) {
    if (!st.on || st.v !== v) reset(v, v.heading);
    const g = geo(v); st.t += dt;
    const spd = v.speed || 0, s = Math.abs(spd);
    if (dt > 0) {
      // speed smoothed (0.6 s), and the car's own longitudinal acceleration (0.25 s), heading rate (0.15 s)
      st.sS += (s - st.sS) * (1 - Math.exp(-dt / 0.6));
      const a = (spd - st.lastSp) / dt * Math.sign(spd || 1); st.lastSp = spd;
      st.aS += (clamp(a, -25, 25) - st.aS) * (1 - Math.exp(-dt / 0.25));
      const r = angleDelta(st.lastHead, v.heading) / dt; st.lastHead = v.heading;
      st.rS += (clamp(r, -3, 3) - st.rS) * (1 - Math.exp(-dt / 0.15));
    }
    const t = targets(v, g, st.sS, xfer ? 0 : st.aS, xfer);

    // the boom's heading: behind the car, leaning toward the way it is really going in a slide (forward only),
    // and angled subtly toward the entry door while boarding so the character stays clearly framed
    let want = v.heading;
    if (xfer && p?.xfer?.sg) {
      const X = p.xfer;
      const bias = X.phase === 'shift' ? 0 : X.sg * 0.24 * (X.kind === 'enter' && X.t > 1.8 ? clamp(1 - (X.t - 1.8) / 0.6, 0, 1) : 1);
      want += bias;
    } else if (spd > 4 && v.vel) { const vy = Math.atan2(v.vel.x, v.vel.z), slip = angleDelta(v.heading, vy); if (Math.abs(slip) < 1.4) want += clamp(slip, -0.6, 0.6) * 0.55; }
    // (stiffer at a crawl, where turns are tight: a U-turn keeps the car nearly square in the picture)
    spring('yaw', st.yaw + angleDelta(st.yaw, want), xfer ? CHASE.wYawXfer : CHASE.wYaw + 3 * (1 - sstep(5, 20, s)), 1, dt);

    // the mouse: p.orbit swings the boom; let go for a second while moving, it eases back (and the pitch with it)
    if (p && !xfer) {
      if (p.orbitIdle < 0.05) st.orbitV = 0;
      const ready = p.orbitIdle > CHASE.recentreHold && (s > 2 || p.orbitIdle > 4);
      if (ready) {
        const w = CHASE.wRecentre * sstep(CHASE.recentreHold, CHASE.recentreHold + 0.6, p.orbitIdle);   // (eased in, never a jolt)
        st.orbitV += (-w * w * p.orbit - 2 * w * st.orbitV) * dt; p.orbit += st.orbitV * dt;
        p.pitch += (0 - p.pitch) * (1 - Math.exp(-dt * w * 0.8));
        if (Math.abs(p.orbit) < 1e-4 && Math.abs(st.orbitV) < 1e-4) p.orbit = st.orbitV = 0;
      }
    }

    spring('dist', t.dist, CHASE.wDist, 1, dt);
    spring('fov', t.fov, CHASE.wFov, 1, dt);
    spring('hOff', t.h, 3.2, 1, dt);
    spring('brk', t.brk, 3.2, 1, dt);
    spring('camY', v.pos.y, CHASE.wH, CHASE.zH, dt);
    spring('lead', clamp(st.rS * 0.2, -0.13, 0.13) * sstep(1, 6, s), 4, 1, dt);

    const pitch = xfer || !p ? 0 : p.pitch;
    out.yaw = st.yaw + (xfer || !p ? 0 : p.orbit); out.dist = st.dist; out.fov = st.fov; out.pivotY = g.pivot;
    out.camY = st.camY + g.h + st.hOff - pitch * 2;
    const la = v.heading + st.lead;
    out.lx = v.pos.x + Math.sin(la) * g.ahead; out.lz = v.pos.z + Math.cos(la) * g.ahead;
    out.ly = st.camY + g.look - 0.12 * st.brk;
    // a faint shake near top speed: slow, smooth, a centimetre or so, mostly up and down
    const sh = sstep(52, 84, st.sS), tt = st.t;
    out.sx = sh * 0.006 * (Math.sin(tt * 31.7) + 0.6 * Math.sin(tt * 47.3 + 1.1));
    out.sy = sh * 0.009 * (Math.sin(tt * 37.9 + 0.4) + 0.5 * Math.sin(tt * 59.1 + 2.3));
    out.sz = sh * 0.004 * Math.sin(tt * 27.3 + 0.9);
    return out;
  }
  return { update, reset, state: st, out };
}
