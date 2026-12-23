import { signalPlan, signalOffset } from '../world/street/signals.js';
import { islandLanes } from './island-lanes.js';
// Civilian traffic: ordinary cars driving the streets with their lights on.
// Interface used by src/game/index.js:  const traffic = makeTraffic(G, world);  traffic.update(dt);
// traffic.cars is the list of Vehicle objects it controls (read by the playthrough bot and the police AI).
//
// Each car follows a lane (a line along one street, right-hand side), plans a move at every
// intersection (straight, right from the kerb lane, left from the centre lane), obeys the signal at
// the stop bar, keeps a gap to whatever is ahead of it (cars, people, a fixed camera), pulls aside
// and stops for sirens and for the player's car coming up fast, and leaves by the road closures.
//
// The cars are moved on rails by this file rather than by the driving physics: seventeen simulated
// cars cost 1.4 ms a frame in collision tests alone. To the vehicles module they are "parked" cars
// that happen to move (so they are solid, and everything else collides with them); the moment one
// is struck it is handed to the physics and becomes an ordinary car that brakes to a stop.
// URL: ?traffic=N sets the population (0 = none).
import * as THREE from 'three';
import { clamp, angleDelta } from '../core/util.js';

const TYPES0 = ['sedan', 'hatch', 'suv', 'sedan', 'taxi', 'sedan', 'pickup', 'hatch', 'suv', 'taxi', 'sedan'];
const COLORS = [3, 0, 7, 1, 5, 9, 2, 10, 4, 6, 8, 11];
const STOP_BACK = 5.35 + 0.7;      // the stop bar is 5.35 m behind the cross street's kerb line; stop 0.7 m short of it
const R_RIGHT = 5.5, R_LEFT = 8.5; // turn radii
const NEAR2 = 15 * 15;             // beyond this the simpler car model is drawn
const ISLAND_CARS = 56;            // design choice: cars kept round the player out on the surveyed island (?traffic=N overrides)
const stopSpeed = (d) => (d <= 0.15 ? 0 : Math.min(Math.sqrt(4.4 * d), d * 1.4 + 0.3));

export function makeTraffic(G, world) {
  const cars = [], recs = [], wrecks = [];
  // a level may set its own population, mix of cars and opening scene (level.traffic), and mark streets one-way (street.oneway)
  const LT = G.level?.traffic || {}, TYPES = LT.types || TYPES0;
  const want = G.params.traffic !== undefined ? Number(G.params.traffic) : LT.count ?? 15;
  if (!(want > 0) || !G.vehicles?.spawn || !G.level) return { cars, update() {} };
  const level = G.level, P = level.playable, rng = world.rng.fork('traffic');
  const _dir = new THREE.Vector3(), _a = { x: 0, y: 0, z: 0 }, _b = { x: 0, y: 0, z: 0 };
  const TL = G.params.tl !== undefined ? Number(G.params.tl) : 1, LIT2 = 70 * 70, FAR2 = 135 * 135, LAMPCULL = G.params.lampcull !== '0';   // ?tl=0|1|2: headlamps per car that light the road

  // ---- lanes ---------------------------------------------------------------------------------
  const lanes = [];
  const island = level.island, network = island && islandLanes(island);
  for (const st of level.streets) {
    // (a street may end inside the level, at a T-junction: on the city the cross streets end at the riverside highway.
    // A lane that starts there is no place for cars to arrive, and one that ends there must turn.)
    const ax = st.axis, lo0 = (ax === 'x' ? P.minX : P.minZ) + 6, hi0 = (ax === 'x' ? P.maxX : P.maxZ) - 6;
    const deadLo = st.from > lo0, deadHi = st.to < hi0, lo = Math.max(lo0, st.from), hi = Math.min(hi0, st.to);
    const its = level.intersections.filter((I) => Math.abs((ax === 'x' ? I.z : I.x) - st.c) < 0.5)
      .map((I) => ({ I, at: ax === 'x' ? I.x : I.z, half: ax === 'x' ? I.halfX : I.halfZ, sig: null, cross: level.streets.find((o) => o.axis !== ax && Math.abs(o.c - (ax === 'x' ? I.x : I.z)) < 0.5) }));
    const offs = st.lanes.map(Math.abs), maxOff = Math.max(...offs), minOff = Math.min(...offs);
    for (const off of st.lanes) {
      const dir = st.oneway || (ax === 'x' ? Math.sign(off) : -Math.sign(off));
      lanes.push({
        st, ax, dir, off, lat: st.c + off, multi: st.lanes.length > 2, outer: Math.abs(off) === maxOff, inner: Math.abs(off) === minOff,
        heading: ax === 'x' ? (dir > 0 ? Math.PI / 2 : -Math.PI / 2) : (dir > 0 ? 0 : Math.PI),
        ux: ax === 'x' ? dir : 0, uz: ax === 'z' ? dir : 0, start: dir > 0 ? lo : hi, end: dir > 0 ? hi : lo, vmax: st.highway ? 14 : st.major ? 11.5 : 9.5,
        deadStart: dir > 0 ? deadLo : deadHi, deadEnd: dir > 0 ? deadHi : deadLo,
        its: its.map((o) => ({ ...o })).sort((a, b) => (a.at - b.at) * dir),
      });
    }
    // on a one-way street the kerb lane for turning right is the one furthest to the right of travel, whichever side of the centre line it is
    if (st.oneway) {
      const mine = lanes.filter((l) => l.st === st), right = (l) => (ax === 'x' ? l.off * l.dir : -l.off * l.dir), hi = Math.max(...mine.map(right)), lo2 = Math.min(...mine.map(right));
      for (const l of mine) { l.outer = right(l) === hi; l.inner = right(l) === lo2; }
    }
  }
  const laneOf = (id, off) => lanes.find((l) => l.st.id === id && Math.abs(l.off - off) < 0.01);
  const sigState = (it, ax) => {
    if (it.sig === null) it.sig = G.street?.signals?.find((S) => S.id === it.I.id) || false;
    return it.sig ? it.sig.stateFor(ax) : 'green';
  };
  const nextIndex = (ln, s) => { let k = 0; while (k < ln.its.length && (ln.its[k].at - s) * ln.dir < ln.its[k].half + 2) k++; return k; };

  // ---- adding and removing cars ----------------------------------------------------------------
  let serial = 0;
  function add(ln, s, speed, straight = 0, vehicleType) {
    const x = ln.road ? ln.x+ln.ux*s : ln.ax === 'x' ? s : ln.lat;
    const z = ln.road ? ln.z+ln.uz*s : ln.ax === 'x' ? ln.lat : s;
    const zone = LT.taxiZone;
    const nearTerminal = zone && Math.abs(x-zone.x) < zone.range && Math.abs(z-zone.z) < zone.range;
    const type = vehicleType || (nearTerminal && serial % 3 === 1 ? 'taxi' : TYPES[serial % TYPES.length]);
    const v = G.vehicles.spawn(type, { x, z, heading: ln.heading, color: COLORS[(serial * 5 + 2) % COLORS.length] });
    v.lights?.({ head: true, brake: !(speed > 0) });
    v.parked = true;                                              // on rails: solid, but not simulated
    v.group?.traverse((o) => { if (o.isMesh && o.castShadow) { o.castShadow = false; o.userData.trafficCast = true; } });   // the dark patch under the car stays; the sun is behind the buildings
    v.isTraffic = true;
    const t = { v, id: serial, lane: ln, k: nextIndex(ln, s), plan: null, turn: null, u: 0, pull: 0, yieldT: 0, wait: 0, block: 0, ghost: 0, lost: 0, seenT: 0, exitSeen: false,
      vf: 0.86 + 0.22 * rng(), straight, L2: (v.dims?.length || 4.8) / 2, speed: speed || 0, h: ln.heading, brake: !(speed > 0), brakeT: 0, steer: 0, reach: v.handles?.spots?.[0]?.distance || 60, wb: v.dims?.wheelbase || 2.8, wr: v.spec?.wr || 0.34 };
    cars.push(v); recs.push(t); serial++;
    return t;
  }
  function removeAt(i) { const t = recs[i]; recs.splice(i, 1); cars.splice(i, 1); G.vehicles.remove(t.v); }

  // Could the camera see a car here? (Used to keep cars from appearing and vanishing in view.)
  function seen(x, z) {
    const cam = G.camera.position, dx = x - cam.x, dz = z - cam.z, d = Math.hypot(dx, dz);
    if (d > 150) return false;
    if (d < 25) return true;
    G.camera.getWorldDirection(_dir);
    if (dx * _dir.x + dz * _dir.z < d * 0.25) return false;
    _a.x = cam.x; _a.y = Math.max(G.gradeY(cam.x, cam.z) + 2.3, cam.y); _a.z = cam.z; _b.x = x; _b.y = G.gradeY(x, z) + 2.3; _b.z = z;   // over the car roofs
    return G.collision.lineOfSight(_a, _b);
  }

  // (the roaming population: a car may only come or go where the camera cannot see it at any distance, so nothing pops in
  // or out far down a street in view)
  function seenFar(x, z) {
    const cam = G.camera.position, dx = x - cam.x, dz = z - cam.z, d = Math.hypot(dx, dz);
    if (d < 25) return true; if (d > 600) return false;
    G.camera.getWorldDirection(_dir);
    if (dx * _dir.x + dz * _dir.z < d * 0.25) return false;
    _a.x = cam.x; _a.y = Math.max(G.gradeY(cam.x, cam.z) + 2.3, cam.y); _a.z = cam.z; _b.x = x; _b.y = G.gradeY(x, z) + 2.3; _b.z = z;
    return G.collision.lineOfSight(_a, _b);
  }

  // ---- the opening scene ----------------------------------------------------------------------
  // At the start Meridian has a red light at all three crossings, so its cars stand in queues at the
  // stop bars with their brake lights on while 4th St crosses. [street, lane offset, position along,
  // speed, forced-straight count]. Listed in order of importance; trimmed to the population asked for.
  const A = 6 + STOP_BACK + 2.4, M = 9 + STOP_BACK + 2.4;       // a queue leader's centre, measured from the crossing's centre
  const chase = G.params.shot === 'chase';                       // the staged pursuit runs the red light on Meridian at 86 km/h
  const OPENING = LT.opening || [
    ['meridian', -4.95, A, 0], ['meridian', -1.65, A - 0.1, 0], ['meridian', -4.95, A + 6.7, 0], ['meridian', 4.95, -A, 0], ['meridian', 4.95, -A - 6.6, 0],
    ['fourth', 1.75, chase ? M : 8, chase ? 0 : 8, 1], ['fourth', -1.75, chase ? -M : -13, chase ? 0 : 8.5, 1],
    ['meridian', -1.65, A + 6.3, 0], ['meridian', 1.65, 22, 10, 0], ['meridian', 1.65, -52, 10, 0], ['meridian', -1.65, -38, 10.5, 0],
    ['meridian', 1.65, -A + 0.1, 0], ['meridian', -4.95, A + 13.6, 0], ['fourth', 1.75, 40, 9, 1], ['fourth', -1.75, -40, 9, 1],
    ['meridian', 4.95, -66, 10.5, 0], ['meridian', 4.95, 100 - A, 0], ['meridian', -4.95, -100 + A, 0], ['third', 1.75, M, 0, 0], ['fifth', -1.75, -45, 9, 0],
    ['alder', 1.75, -40, 9, 0], ['cask', 1.75, -50, 9, 0],
  ];
  const fixedCam = level.shots?.[G.params.shot]?.cam;
  for (const [id, off, s, speed, straight, vehicleType] of OPENING) {
    if (recs.length >= want) break;
    const ln = laneOf(id, off); if (!ln) continue;
    const x = ln.ax === 'x' ? s : ln.lat, z = ln.ax === 'x' ? ln.lat : s;
    if (chase && id === 'meridian' && ((off < 0 && s > -45 && s < 85) || (off > 0 && s > -45 && s < 60))) continue;   // the lanes the pursuit uses
    if (fixedCam && fixedCam[1] < 2.6 && Math.abs(x - fixedCam[0]) < (ln.ax === 'x' ? 10 : 1.7) && Math.abs(z - fixedCam[2]) < (ln.ax === 'x' ? 1.7 : 10)) continue; // not on top of a fixed camera
    try { add(ln, s, speed, straight || 0, vehicleType); } catch (e) { console.warn('[traffic] spawn failed: ' + (e && e.message || e)); break; }
  }

  // ---- intersections ---------------------------------------------------------------------------
  function choose(t, it) {
    const ln = t.lane; let turn = 'S';
    if (t.straight > 0) t.straight--;
    else {
      const r = rng(), last = t.k === ln.its.length - 1;
      if (ln.multi) turn = ln.outer ? (r < 0.14 ? 'R' : 'S') : ln.inner ? (r < 0.1 ? 'L' : 'S') : 'S';
      else if (it.cross?.major) turn = r < 0.34 ? 'R' : r < 0.56 ? 'L' : 'S';
      else if (last) turn = r < 0.45 ? 'R' : r < 0.7 ? 'L' : 'S';   // mostly stay in the level rather than run out of it
      else turn = r < 0.22 ? 'R' : r < 0.36 ? 'L' : 'S';
    }
    // the street ends at this junction (a T): it has to turn, whichever way there is a lane to take
    const tee = ln.deadEnd && t.k === ln.its.length - 1;
    if (tee && turn === 'S') turn = rng() < 0.6 ? 'R' : 'L';
    if (turn === 'S' || !it.cross) return { it, turn: 'S' };
    // (never onto a street that ends at this very junction: there is no road that way)
    const laneTo = (tn) => { const ux = tn === 'R' ? -ln.uz : ln.uz, uz = tn === 'R' ? ln.ux : -ln.ux; return lanes.find((l) => l.st === it.cross && l.ux === ux && l.uz === uz && (!l.multi || (tn === 'R' ? l.outer : l.inner)) && !(l.deadEnd && l.its.findIndex((o) => o.I === it.I) === l.its.length - 1)); };
    let to = laneTo(turn);
    if (!to && tee) { turn = turn === 'R' ? 'L' : 'R'; to = laneTo(turn); }
    if (!to) return { it, turn: 'S' };
    const ux = turn === 'R' ? -ln.uz : ln.uz, uz = turn === 'R' ? ln.ux : -ln.ux;
    const R = turn === 'R' ? R_RIGHT : R_LEFT;
    const cx = ln.ax === 'x' ? to.lat : ln.lat, cz = ln.ax === 'x' ? ln.lat : to.lat;
    const ax = cx - ln.ux * R, az = cz - ln.uz * R, bx = cx + ux * R, bz = cz + uz * R;
    return { it, turn, to, cx, cz, ax, az, bx, bz, sA: ln.ax === 'x' ? ax : az, vt: turn === 'R' ? 4.2 : 5.2, kTo: to.its.findIndex((o) => o.I === it.I) + 1 };
  }
  // A left turn gives way to traffic coming the other way.
  function oncoming(t, it) {
    const ln = t.lane;
    for (const o of recs) {
      if (o === t || o.lane.st !== ln.st || o.lane.dir === ln.dir) continue;
      if (o.turn) { if (o.turn.it.I === it.I) return true; continue; }   // someone is turning across this junction right now
      const d = (it.at - (ln.ax === 'x' ? o.v.pos.x : o.v.pos.z)) * o.lane.dir;
      if (d < -it.half || d > 32) continue;
      // two left turns facing each other: the paths cross, so they go one at a time, the earlier car first
      if (o.plan && o.plan.it.I === it.I && o.plan.turn === 'L') { if (o.id < t.id && d < it.half + STOP_BACK + 9) return true; continue; }
      if (o.speed > 1.5 || d < it.half + 14) return true;
    }
    return false;
  }

  // ---- per-frame scratch -------------------------------------------------------------------------
  const movers = [], sirens = [], people = [];   // people: x, z, standoff, how far to the side still counts
  const info = { spawned: 0, left: 0, crashed: 0, warn: '', recs };   // for debugging: world.traffic.info
  let pcar = null, spawnT = 1.5;
  const roadBand = (x, z) => {
    if (island && !island.core(x,z)) return island.roadAt(x,z).d < .2;
    for (const s of level.streets) if (Math.abs((s.axis === 'x' ? z : x) - s.c) < s.half + 0.2) return true; return false; };

  function threatened(t, fx, fz) {
    const v = t.v;
    for (const o of sirens) { const dx = o.pos.x - v.pos.x, dz = o.pos.z - v.pos.z; if (dx * dx + dz * dz < 55 * 55) return true; }
    if (pcar) {
      const dx = pcar.pos.x - v.pos.x, dz = pcar.pos.z - v.pos.z, d2 = dx * dx + dz * dz;
      if (d2 < 60 * 60) {
        const d = Math.sqrt(d2) || 1, closing = -(pcar.vel.x * dx + pcar.vel.z * dz) / d + t.speed * (fx * dx + fz * dz) / d;
        if (closing > 6 && Math.abs(dx * fz - dz * fx) < 9) return true;
      }
    }
    return false;
  }

  // A car that stops being traffic (taken by the player, or struck) gets back what this file switched off.
  function release(t) {
    const v = t.v, lm = v.lampMats, sp = v.handles?.spots;
    v.isTraffic = false;
    if (lm) for (const k of ['lamp_head', 'lamp_drl', 'lamp_tail', 'lamp_brake', 'lamp_rev', 'lamp_ind']) if (lm[k]) lm[k].visible = true;
    if (sp) for (const h of sp) if (h) h.distance = t.reach;
    if (v.group) { v.group.visible = true; v.group.traverse((o) => { if (o.isMesh && o.userData.trafficCast) o.castShadow = true; }); }
  }
  // Struck by something: hand the car to the driving physics with the velocity it was given, brakes on.
  // handedOver: Jolt already converted the car to dynamic and solved the hit, so keep its velocity intact.
  function crash(t, handedOver = false) {
    const v = t.v, s = v.shove, sh = Math.sin(t.h), ch = Math.cos(t.h);
    release(t);
    v.shove = null;
    if (!handedOver) {
      const wx = sh * t.speed + (s ? s.vx : 0), wz = ch * t.speed + (s ? s.vz : 0);
      v.parked = false;
      if (v.ph) { v.ph.vx = sh * wx + ch * wz; v.ph.vy = ch * wx - sh * wz; v.ph.r = s ? s.w : 0; }
    }
    v.controls.throttle = 0; v.controls.steer = 0; v.controls.brake = 0.8; v.controls.handbrake = false;
    v.lights?.({ brake: true, hazard: true });
    wrecks.push({ v, t: 0 });
  }

  function drive(t, dt) {
    const v = t.v, pos = v.pos;
    const fx = Math.sin(t.h), fz = Math.cos(t.h), sp = t.speed;
    let ln = t.lane, target = ln.vmax * t.vf, cx = 0, cz = 0, inBox = false, dStop = 1e9, hold = false;
    const look = clamp(2.6 + sp * 0.6, 3.6, 9);

    if (threatened(t, fx, fz)) t.yieldT = 2.5; else if (t.yieldT > 0) t.yieldT -= dt;
    const yielding = t.yieldT > 0;

    if (ln.road) {
      const remaining=ln.length-(pos.x-ln.x)*ln.ux-(pos.z-ln.z)*ln.uz;
      const it=ln.junction;
      if (it && remaining>1) {
        const [x,z]=it.world;
        const [u,v]=it.frame.from(x+ln.ux,z+ln.uz), along=Math.abs(u)>=Math.abs(v)?0:1;
        const state=signalPlan(31+G.time.t+signalOffset(x,z))[along];
        const stop=remaining-(along===0?it.halfX:it.halfZ)-STOP_BACK-t.L2;
        if (stop>-1.5 && (state==='red' || state==='amber' && stop>sp*sp/7)) {
          hold=true;
          target=Math.min(target,stopSpeed(stop));
        }
      }
      if (remaining<1 && ln.next) t.lane=ln.next;
      if (!ln.next) {
        if (remaining<6 && !seen(pos.x,pos.z)) return false;
        target=Math.min(target,stopSpeed(remaining-4));
      }
      let ahead=ln.length-remaining+look;
      for (let i=0;i<12 && ahead>ln.length && ln.next;i++) {
        if (ln.ux*ln.next.ux+ln.uz*ln.next.uz<.8) target=Math.min(target,5);
        ahead-=ln.length; ln=ln.next;
      }
      cx=ln.x+ln.ux*ahead; cz=ln.z+ln.uz*ahead;
      if (G.collision.near(cx,cz,2).some(b=>b._box && b.tag!=='vehicle' &&
          cx>b.minX-1 && cx<b.maxX+1 && cz>b.minZ-1 && cz<b.maxZ+1)) {
        if (!seen(pos.x,pos.z)) return false;
        target=0;
      }
    } else if (t.turn) {
      const p = t.turn, l2 = Math.min(look, 4.2) ** 2;
      let px = p.ax, pz = p.az;
      for (let i = 0; i < 30; i++) {
        const u = t.u, w = 1 - u; px = w * w * p.ax + 2 * u * w * p.cx + u * u * p.bx; pz = w * w * p.az + 2 * u * w * p.cz + u * u * p.bz;
        if (u >= 1 || (px - pos.x) ** 2 + (pz - pos.z) ** 2 > l2) break;
        t.u = Math.min(1, u + 0.04);
      }
      cx = px; cz = pz; target = Math.min(target, p.vt); inBox = true;
      if (t.u >= 1 && (px - pos.x) ** 2 + (pz - pos.z) ** 2 < l2) { t.lane = p.to; t.k = p.kTo; t.turn = null; t.plan = null; t.wait = 0; }
    } else {
      const s = ln.ax === 'x' ? pos.x : pos.z;
      let it = ln.its[t.k];
      if (it && (it.at - s) * ln.dir < -it.half) { t.k++; t.plan = null; t.wait = 0; it = ln.its[t.k]; }
      if (it) {
        dStop = (it.at - s) * ln.dir - it.half - STOP_BACK - t.L2;
        if (!t.plan && dStop < 55) t.plan = choose(t, it);
        const p = t.plan;
        if (dStop > -1.5) {
          const st = sigState(it, ln.ax);
          if (st === 'red') hold = true;
          else if (st === 'amber') hold = dStop > sp * sp / 7;
          else if (p && p.turn === 'L' && dStop < 12 && oncoming(t, it)) { t.wait += dt; hold = t.wait < 9; }
          if (hold) target = Math.min(target, stopSpeed(dStop));
        } else inBox = true;
        if (p && p.turn !== 'S') {
          const dTurn = (p.sA - s) * ln.dir;
          target = Math.min(target, Math.sqrt(p.vt * p.vt + 3.6 * Math.max(0, dTurn)));
          if (dTurn <= 0) { t.turn = p; t.u = 0; }
        }
      } else {
        // the last block: run out to the road closure and leave, unless someone is watching
        const dExit = (ln.end - s) * ln.dir;
        if (dExit < 34) {
          t.seenT -= dt; if (t.seenT <= 0) { t.seenT = 0.4; t.exitSeen = seen(pos.x, pos.z); }
          if (dExit <= 0 && !t.exitSeen) return false;
          if (t.exitSeen) target = Math.min(target, stopSpeed(dExit - 1));
        }
      }
      // aim at a point further along the lane; when giving way, the lane line moves toward the kerb
      // (or, in the centre lane of the avenue, toward the centre line, which opens a corridor between the two)
      const pullTo = yielding && !inBox ? (ln.multi && ln.inner ? -0.65 : 0.95) : 0;
      t.pull += clamp(pullTo - t.pull, -0.9 * dt, 0.9 * dt);
      const sC = s + ln.dir * look;
      if (ln.ax === 'x') { cx = sC; cz = ln.lat + ln.dir * t.pull; } else { cx = ln.lat - ln.dir * t.pull; cz = sC; }
    }
    if (yielding) target = inBox ? Math.min(target, 6) : Math.min(target, Math.max(0, sp - 1.2));

    // ---- whatever is ahead: cars, people, a fixed camera ----
    let gap = 1e9, vl = 0, crossed = false;
    const reach = 10 + sp * 3.2;
    if (t.ghost > 0) t.ghost -= dt;
    else for (let i = 0; i < movers.length; i++) {
      const o = movers[i]; if (o === v) continue;
      const dx = o.pos.x - pos.x, dz = o.pos.z - pos.z, fwd = dx * fx + dz * fz;
      if (fwd < 0.5 || fwd > reach) continue;
      const cosr = Math.sin(o.heading) * fx + Math.cos(o.heading) * fz, across = Math.abs(cosr) < 0.8;
      if (cosr < -0.8 && o.isTraffic) continue;   // a car coming the other way is in its own lane
      if (Math.abs(dx * fz - dz * fx) > (across ? 2.6 : 1.5)) continue;
      const g = fwd - t.L2 - (across ? 1.3 : (o.dims?.length || 4.8) / 2);
      if (g < gap) { gap = g; vl = across ? 0 : Math.max(0, (o.speed || 0) * cosr); crossed = across; }
    }
    for (let i = 0; i < people.length; i += 4) {
      const dx = people[i] - pos.x, dz = people[i + 1] - pos.z, fwd = dx * fx + dz * fz;
      if (fwd < 0 || fwd > reach * 0.7 + 4) continue;
      // anyone on the roadway ahead and near the car's line, not only someone straight in front of the bumper
      const side = Math.abs(dx * fz - dz * fx);
      if (side > people[i + 3] || (side > 1.5 && fwd < t.L2)) continue;
      const g = fwd - t.L2 - people[i + 2] + 1.7;
      if (g < gap) { gap = g; vl = 0; crossed = false; }
    }
    if (gap < 1e8) target = Math.min(target, Math.sqrt(vl * vl + 5 * Math.max(0, gap - 2.2)), Math.max(0, (gap - 2.2) / 0.8));
    // two cars each waiting for the other across a junction: one of them goes
    if (crossed && sp < 0.2 && gap < 4) { t.block += dt; if (t.block > 6 + t.vf * 4) { t.block = 0; t.ghost = 2.5; } } else if (t.block > 0) t.block -= dt;

    // ---- move ----
    const dv = target - sp, acc = dv > 0 ? Math.min(2.3, dv * 2.5) : Math.max(-7.5, dv * 3.2);
    t.speed = Math.max(0, sp + acc * dt);
    if (target < 0.1 && t.speed < 0.3) t.speed = 0;
    const ex = cx - pos.x, ez = cz - pos.z, ed = Math.hypot(ex, ez) || 1;
    const curv = clamp(2 * Math.sin(angleDelta(t.h, Math.atan2(ex, ez))) / ed, -0.21, 0.21);   // pure pursuit, 4.8 m minimum radius
    t.h += curv * t.speed * dt;
    const sh = Math.sin(t.h), ch = Math.cos(t.h);
    pos.x += sh * t.speed * dt; pos.z += ch * t.speed * dt;
    v.heading = t.h; v.speed = t.speed; v.vel?.set(sh * t.speed, 0, ch * t.speed);
    const ph = v.ph;
    if (ph) { // what the car model animates from: wheel spin, steering angle, dive and roll
      ph.vx = t.speed; ph.spin += t.speed * dt / t.wr;
      t.steer += (Math.atan(t.wb * curv) - t.steer) * Math.min(1, dt * 8); ph.steer = t.steer;
      ph.ax += (acc - ph.ax) * Math.min(1, dt * 6); ph.ay += (t.speed * t.speed * curv - ph.ay) * Math.min(1, dt * 6);
    }
    v.updateBox?.();
    // brake lamps: on while slowing and while standing
    const braking = acc < -0.7 || t.speed < 0.15;
    if (braking !== t.brake) { t.brakeT += dt; if (t.brakeT > 0.12) { t.brake = braking; t.brakeT = 0; v.lights?.({ brake: braking }); } } else t.brakeT = 0;
    // level of detail: the full model only close to the camera
    const d2 = G.camera.position.distanceToSquared(pos);
    if (v.hi && v.lo && v.hi.visible && d2 > NEAR2) { v.hi.visible = false; v.lo.visible = true; if (v.wheels) for (const w of v.wheels) w.pivot.visible = false; }
    // headlamps: both always glare, but only one of the pair lights the road, and only near the camera
    // (a lamp with a short reach still draws its glow and costs nothing per pixel)
    const cp = G.camera.position, toward = (cp.x - pos.x) * sh + (cp.z - pos.z) * ch;   // > 0: the car faces the camera
    // on the simpler model, lamps that are never lit on these cars, or are on the end facing away, are not drawn
    const lm = LAMPCULL && v.lampMats;
    if (lm && lm.lamp_head && lm.lamp_tail) {
      const far = d2 > NEAR2, edge = 0.35 * Math.sqrt(d2), nose = !far || toward > -edge, tail = !far || toward < edge;
      if (lm.lamp_rev) lm.lamp_rev.visible = !far; if (lm.lamp_ind) lm.lamp_ind.visible = !far;
      lm.lamp_head.visible = nose; if (lm.lamp_drl) lm.lamp_drl.visible = nose;
      lm.lamp_tail.visible = tail; if (lm.lamp_brake) lm.lamp_brake.visible = tail;
    }
    const sp2 = v.handles?.spots;
    if (sp2 && sp2[0] && sp2[1]) {
      sp2[1].distance = TL > 1 || (TL > 0 && toward > 0 && d2 < 45 * 45) ? t.reach : 1.5;   // both lamps for a car coming at the camera
      sp2[0].distance = TL > 0 && (d2 < 30 * 30 || (d2 < LIT2 && toward > 0)) ? Math.min(t.reach, 46) : 1.5;
    }
    // very far away only the lamps' glow is left
    const shown = d2 < FAR2; if (v.group && v.group.visible !== shown) v.group.visible = shown;
    return true;
  }

  // ---- new arrivals at the road closures -----------------------------------------------------------
  function trySpawn() {
    let e = 0, w = 0;
    for (const t of recs) if (t.lane.multi) { if (t.lane.dir > 0) e++; else w++; }
    const share = Math.max(3, Math.round(want * 0.3));
    const pl = world.player.pos;
    const order = [];
    if (e < share && e <= w) order.push(...lanes.filter((l) => l.multi && l.dir > 0));
    if (w < share) order.push(...lanes.filter((l) => l.multi && l.dir < 0));
    if (order.length > 1 && rng.chance(0.5)) { const o = order[0]; order[0] = order[1]; order[1] = o; }
    const side = lanes.filter((l) => !l.multi), k0 = rng.int(0, side.length - 1);
    for (let i = 0; i < side.length; i++) order.push(side[(k0 + i) % side.length]);
    for (const ln of order) {
      if (ln.deadStart) continue;
      const x = ln.ax === 'x' ? ln.start : ln.lat, z = ln.ax === 'x' ? ln.lat : ln.start;
      if (Math.hypot(x - pl.x, z - pl.z) < 60 || seen(x, z)) continue;
      if (movers.some((o) => (o.pos.x - x) ** 2 + (o.pos.z - z) ** 2 < 18 * 18)) continue;
      add(ln, ln.start, ln.vmax * 0.85); info.spawned++;
      return;
    }
  }

  // A big level (level.traffic.roam): the population is kept round the player. A car far behind him, out of
  // sight, leaves; new ones join a lane part-way along it, 90 to 250 m away and out of sight, rather than only at
  // the road closures at the edge of the map.
  const ROAM = !!LT.roam, FAR_GONE = 330;
  function trySpawnNear() {
    const pl = world.player.pos;
    // (hardly a car about: the player has just been put somewhere new, so they may appear anywhere)
    const bare = recs.filter((t) => Math.hypot(t.v.pos.x - pl.x, t.v.pos.z - pl.z) < 200).length < ISLAND_CARS / 4;
    if (island && !island.core(pl.x,pl.z)) {
      for(let i=0;i<60;i++) {
        const road=rng.pick(island.nearby(pl.x+rng.range(-170,170),pl.z+rng.range(-170,170)));
        const ln=rng.pick(network.get(road) || []);
        if (!ln?.next || ln.length<18) continue;
        const s=rng.range(6,ln.length-6), x=ln.x+ln.ux*s,z=ln.z+ln.uz*s;
        const d=Math.hypot(x-pl.x,z-pl.z);
        if(d<40 || d>170 || (!bare && d<125 && seenFar(x,z)) || movers.some(o=>Math.hypot(o.pos.x-x,o.pos.z-z)<14)) continue;
        if(G.collision.resolveCircle({x,z},2,{y:G.groundY(x,z),height:2}).hit) continue;
        add(ln,s,7); info.spawned++; return true;
      }
      return false;
    }
    for (let tries = 0; tries < 14; tries++) {
      const ln = lanes[rng.int(0, lanes.length - 1)];
      const lat = ln.lat, along = ln.ax === 'x' ? pl.x : pl.z, across = ln.ax === 'x' ? pl.z : pl.x;
      const dLat = Math.abs(lat - across); if (dLat > 250) continue;
      const reach = Math.sqrt(Math.max(0, 250 * 250 - dLat * dLat));
      const s = along + rng.range(-reach, reach), lo = Math.min(ln.start, ln.end) + 20, hi = Math.max(ln.start, ln.end) - 20;
      if (s < lo || s > hi) continue;
      const x = ln.ax === 'x' ? s : lat, z = ln.ax === 'x' ? lat : s, d = Math.hypot(x - pl.x, z - pl.z);
      if (d < 90 || d > 250 || seenFar(x, z)) continue;
      if (ln.its.some((o) => Math.abs(o.at - s) < o.half + 14)) continue;
      if (movers.some((o) => (o.pos.x - x) ** 2 + (o.pos.z - z) ** 2 < 22 * 22)) continue;
      if (G.vehicles.parkedNear?.(x, z)) continue;
      add(ln, s, ln.vmax * 0.8); info.spawned++;
      return true;
    }
    return false;
  }

  return {
    cars,
    update(dt) {
      if (!(dt > 0)) return;
      movers.length = 0; sirens.length = 0; people.length = 0;
      const list = G.vehicles.list, pl = world.player;
      for (let i = 0; i < list.length; i++) { const o = list[i]; if (o.parked) continue; movers.push(o); if (o.isPolice && o.lightState?.siren) sirens.push(o); }
      for (let i = 0; i < cars.length; i++) movers.push(cars[i]);
      for (let i = 0; i < wrecks.length; i++) if (wrecks[i].rest) movers.push(wrecks[i].v);
      pcar = pl.mode === 'car' && pl.vehicle && Math.abs(pl.vehicle.speed) > 12 ? pl.vehicle : null;
      if (pl.mode === 'foot' && pl.alive) people.push(pl.pos.x, pl.pos.z, 1.4, 2.3);
      const peds = world.peds?.peds;
      if (peds) for (let i = 0; i < peds.length; i++) { const p = peds[i]; if (!p.alive) continue; const q = p.char.pos; if (roadBand(q.x, q.z)) people.push(q.x, q.z, 1.2, 2.9); }
      for (const a of world.actors) if (a.kind === 'cop' && a.alive) people.push(a.char.pos.x, a.char.pos.z, 1.2, 2.3);
      // a camera that is not the player's (title screen, fixed shots) standing in the road is given room like a person
      const cam = G.camera.position;
      if ((world.mission?.phase === 'title' || G.shots?.active) && cam.y < G.gradeY(cam.x, cam.z) + 2.6) people.push(cam.x, cam.z, 4.5, 1.6);

      for (let i = recs.length - 1; i >= 0; i--) {
        const t = recs[i], v = t.v;
        // the player has taken this car: it is theirs now
        if (v.driver || pl.vehicle === v) { release(t); recs.splice(i, 1); cars.splice(i, 1); continue; }
        // already handed over by Jolt physics before a collision: release without applying a second push
        if (!v.parked) { crash(t, true); info.crashed++; recs.splice(i, 1); cars.splice(i, 1); continue; }
        // struck: a nudge is shrugged off, anything harder ends the journey
        if (v.shove) { if (Math.hypot(v.shove.vx, v.shove.vz) > 0.5) { crash(t, false); info.crashed++; recs.splice(i, 1); cars.splice(i, 1); continue; } v.shove = null; }
        let keep = true;
        try { keep = drive(t, dt); } catch (e) { info.warn = String(e && e.stack || e); console.warn('[traffic] ' + (e && e.message || e)); keep = false; }
        if (!keep) { removeAt(i); info.left++; }
      }
      // struck cars stand where they stopped with their hazard lights on, and are cleared away unseen
      for (let i = wrecks.length - 1; i >= 0; i--) {
        const w = wrecks[i]; w.t += dt;
        if (w.v.driver || pl.vehicle === w.v) { wrecks.splice(i, 1); continue; }
        const sp = w.v.vel ? Math.hypot(w.v.vel.x, w.v.vel.z) : Math.abs(w.v.speed);
        const yr = Math.abs(w.v.ph?.r || 0);
        if (!w.rest && w.t > 1.5 && sp < 0.15 && yr < 0.15) { w.v.parked = true; w.rest = true; }   // at rest: no longer simulated
        if (w.t > 12 && (w.t * 2 | 0) !== ((w.t - dt) * 2 | 0) && Math.hypot(w.v.pos.x - pl.pos.x, w.v.pos.z - pl.pos.z) > 50 && !seen(w.v.pos.x, w.v.pos.z)) { G.vehicles.remove(w.v); wrecks.splice(i, 1); }
      }
      const outside = island && !island.core(pl.pos.x, pl.pos.z);
      if (ROAM && (G.time.frame % 30) === 11) {
        let gone = 0;
        for (let i = recs.length - 1; i >= 0; i--) {
          const v = recs[i].v; if (recs[i].turn) continue;
          if (Math.hypot(v.pos.x - pl.pos.x, v.pos.z - pl.pos.z) > (outside ? 200 : FAR_GONE) && !seenFar(v.pos.x, v.pos.z)) { removeAt(i); info.left++; if (++gone >= 3) break; }
        }
      }
      spawnT -= dt;
      if (spawnT <= 0) {
        // (out on the island they join round the player only, and faster: the road closures are Midtown's)
        spawnT = outside ? 0.2 : 0.7;
        if (recs.length < (outside ? (G.params.traffic === undefined ? ISLAND_CARS : want) : want)) { try { if (outside) trySpawnNear(); else if (!(ROAM && rng.chance(0.75) && trySpawnNear())) trySpawn(); } catch (e) { info.warn = String(e && e.stack || e); console.warn('[traffic] ' + (e && e.message || e)); } }
      }
    },
    info,
  };
}
