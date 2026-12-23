// Mission runner. Interprets the data in src/data/missions/*.js: steps with entry actions,
// a completion condition and failure conditions. New condition and action names are added to
// the two tables below; missions themselves stay pure data.
//
// The game opens in free roam (phase 'roam'): the player is live, there is no objective and the
// mission's steps have not begun. start() begins the mission from the title or from free roam.
//   title -> roam -> playing -> complete        (failed from roam, playing or complete)
import { angleDelta } from '../core/util.js';
import { hit } from './bindings.js';

export function makeMission(G, world, data, makeRuntime) {
  const cast = new Map(); // id -> { actor } | { vehicle }
  const circ = { x: 0, z: 0 };
  const m = {
    data, phase: 'title', stepIndex: -1, stepT: 0, marked: null, failReason: null, log: [],
    get step() { return data.steps[m.stepIndex] || null; },
    cast,
    used: false, failedIn: null,
    // true while the player is out in the world: free roam, during the mission, or after it
    get live() { return m.phase === 'roam' || m.phase === 'playing' || m.phase === 'complete'; },
    roam() { if (m.phase !== 'title') return; m.phase = 'roam'; world.player.enabled = true; world.hud.showTitle(false); world.hud.setVisible(true); world.hud.objective(''); G.events.emit('mission', { phase: 'roam' }); },
    start() { if (m.phase !== 'title' && m.phase !== 'roam') return; m.phase = 'playing'; m.used = true; for (const c of data.cast) if (c.onStart) spawnCast(c); world.player.enabled = true; world.hud.showTitle(false); world.hud.setVisible(true); goto(0); G.events.emit('mission', { phase: 'playing', id: data.id }); },
    fail(kind) {
      if (!m.live) return;
      m.failedIn = m.phase === 'playing' ? 'mission' : 'roam'; m.failedFrom = m.phase;
      m.phase = 'failed'; m.failReason = kind; world.player.enabled = false;
      const again = m.failedIn === 'mission' ? 'Press Enter to try again' : 'Press Enter to continue';
      // killed or arrested: the DOWN / BOOKED screen (downed.js) takes it from here; in free roam it ends in a respawn
      if ((kind === 'killed' || kind === 'arrested') && world.downed) world.downed.start(kind === 'killed' ? 'down' : 'booked', m.failedIn === 'mission');
      else world.hud.banner(data.failOn[kind] || 'MISSION FAILED', typeof kind === 'string' && !data.failOn[kind] ? kind : again, 0);
      G.events.emit('mission', { phase: 'failed', reason: kind });
    },
    // Back out in the world after a DOWN or BOOKED in free roam (he has been put back on his feet somewhere else).
    resume() { if (m.phase !== 'failed' || m.failedIn !== 'roam') return; m.phase = m.failedFrom === 'complete' ? 'complete' : 'roam'; m.failReason = null; G.events.emit('mission', { phase: m.phase }); },
    // Reload into a clean world: back into the mission if that is where it went wrong (or when asked), otherwise free roam.
    restart(intoMission = m.failedIn === 'mission') {
      const u = new URL(location.href); u.searchParams.set('autostart', '1');
      if (intoMission) u.searchParams.set('mission', data.id); else u.searchParams.delete('mission');
      if (G.tod?.clock) { u.searchParams.set('hour', G.tod.clock.hour.toFixed(2)); u.searchParams.delete('tod'); } else if (G.tod) u.searchParams.set('tod', G.tod.name);
      location.href = u.toString();
    },
  };

  // ---- cast ------------------------------------------------------------------------------
  function spawnCast(c) {
    const at = typeof c.at === 'string' ? (G.level.spawn[c.at] || G.level.anchors?.[c.at]) : c.at;
    if (c.vehicle) { const v = G.vehicles.spawn(c.vehicle, { x: at.x, z: at.z, heading: at.heading, color: c.color, parked: true }); cast.set(c.id, { vehicle: v }); }
    else {
      const char = G.characters.spawn(c.model || c.kind, { x: at.x, z: at.z, heading: at.heading, variant: c.variant });
      const actor = { kind: c.kind, id: c.id, char, alive: true, health: 100, path: null, pathI: 0, speed: 0, runSpeed: 5, escaped: false, active: !c.hidden, fireAt: 0,
        damage(a, from) { if (!actor.alive || c.ally) return; actor.health -= a; if (actor.health <= 0) { actor.alive = false; char.play('die'); char.setState('dead'); if (!G.level.brand || from !== world.player) G.audio?.play('scream', { pos: char.pos, gain: 0.5 }); } else { char.play('hit'); actor.runSpeed *= 0.7; } } };
      if (c.hidden) char.setState('hidden');
      cast.set(c.id, { actor }); world.register(actor);
    }
  }

  for (const c of data.cast) if (!c.onStart) spawnCast(c);
  const runtime = makeRuntime?.(G, world, m);

  // ---- conditions ------------------------------------------------------------------------
  const COND = {
    ...runtime?.conditions,
    after: (s) => m.stepT >= s,
    down: (id) => !cast.get(id).actor.alive,
    escaped: (id) => cast.get(id).actor.escaped,
    driving: () => world.player.mode === 'car',
    wanted: (n) => world.wanted.level === n,
    near: (o) => { const e = cast.get(o.id), p = (e.actor ? e.actor.char.pos : e.vehicle.pos); return Math.hypot(p.x - world.player.pos.x, p.z - world.player.pos.z) < o.dist; },
  };
  const test = (c) => Object.entries(c).every(([k, v]) => COND[k](v));

  // ---- actions ---------------------------------------------------------------------------
  const ACT = {
    ...runtime?.actions,
    cue: (a) => G.events.emit('mission_cue', { name: a.name }),
    show: (a) => { const ac = cast.get(a.id).actor; ac.active = true; ac.char.setState('normal'); },
    run_path: (a) => { const ac = cast.get(a.id).actor; ac.path = G.level.spawn[a.path]; ac.pathI = 0; ac.runSpeed = a.speed || 5; },
    mark: (a) => { m.marked = a.id; },
    wanted: (a) => world.wanted.atLeast(a.atLeast, 'mission'),
    banner: (a) => world.hud.banner(a.title, a.sub, a.seconds || 3.5),
    sound: (a) => G.audio?.play(a.name, { pos: world.player.pos }),
  };

  function goto(i) {
    m.stepIndex = i; m.stepT = 0;
    const s = data.steps[i];
    if (!s) { m.phase = 'complete'; m.marked = null; world.hud.objective(''); world.hud.banner(data.complete.title, data.complete.sub, 7); G.events.emit('mission', { phase: 'complete', id: data.id }); return; }
    world.hud.objective(s.objective);
    for (const a of s.enter || []) ACT[a.do](a);
    m.log.push({ step: s.id, t: G.time.t });
    G.events.emit('mission', { phase: 'step', step: s.id });
  }

  function updateActor(ac, dt) {
    if (!ac.alive || !ac.active) return;
    const c = ac.char;
    let top = 0;
    if (ac.path && ac.pathI < ac.path.length) {
      const [tx, tz] = ac.path[ac.pathI]; const dx = tx - c.pos.x, dz = tz - c.pos.z, d = Math.hypot(dx, dz);
      if (d < 1) { ac.pathI++; if (ac.pathI >= ac.path.length) ac.escaped = true; }
      else { c.heading += angleDelta(c.heading, Math.atan2(dx, dz)) * Math.min(1, dt * 9); top = ac.runSpeed; }
    }
    ac.speed += (top - ac.speed) * Math.min(1, dt * 5);
    if (ac.speed > 0.05) {
      circ.x = c.pos.x + Math.sin(c.heading) * ac.speed * dt; circ.z = c.pos.z + Math.cos(c.heading) * ac.speed * dt;
      G.collision.resolveCircle(circ, 0.34, { y: c.pos.y, height: 1.8 }); c.pos.x = circ.x; c.pos.z = circ.z;
    }
    c.pos.y += (G.groundY(c.pos.x, c.pos.z) - c.pos.y) * Math.min(1, dt * 15);
    c.setMotion({ speed: ac.speed, strafe: 0, aiming: false, pitch: 0 });
    // An armed runner snaps off the odd wild shot over the shoulder at whoever is chasing.
    if (c.hasGun && ac.path && world.player.alive && G.time.t > ac.fireAt) {
      const pl = world.player, d = Math.hypot(pl.pos.x - c.pos.x, pl.pos.z - c.pos.z);
      ac.fireAt = G.time.t + 1.8 + world.rng() * 1.6;
      if (d < 34 && d > 3 && m.stepT > 1.5 && G.collision.lineOfSight({ x: c.pos.x, y: c.pos.y + 1.5, z: c.pos.z }, { x: pl.pos.x, y: pl.pos.y + 1.2, z: pl.pos.z })) {
        const from = c.muzzle(new G.THREE.Vector3()), hit = world.rng() < 0.12;
        const to = new G.THREE.Vector3(pl.pos.x + (hit ? 0 : (world.rng() - 0.5) * 4), pl.pos.y + 1.2 + (hit ? 0 : world.rng() * 1.5), pl.pos.z + (hit ? 0 : (world.rng() - 0.5) * 4));
        const dir = to.clone().sub(from).normalize();
        c.play('shoot'); G.fx?.muzzleFlash(from, dir); G.fx?.tracer(from, to);
        G.events.emit('shot', { pos: from, dir, by: 'robber' });
        if (hit) pl.damage(10, ac);
      }
    }
  }

  m.update = (dt) => {
    if (runtime) runtime.update(dt);
    else for (const e of cast.values()) if (e.actor) updateActor(e.actor, dt);
    if (m.phase === 'failed') { // Enter: try again (once the DOWN / BOOKED screen has had a moment; in free roam that screen ends by itself)
      const d = world.downed; if (hit(G.input, 'retry') && (!d || !d.active || (m.failedIn === 'mission' && d.t > 1.2))) m.restart(); return;
    }
    if (m.phase === 'roam' || m.phase === 'complete') { if (!world.player.alive) m.fail('killed'); return; }
    if (m.phase !== 'playing') return;
    m.stepT += dt;
    const s = m.step;
    for (const f of s.fail || []) if (test(f.when)) { m.fail(f.reason); return; }
    if (!world.player.alive) { m.fail('killed'); return; }
    if (test(s.until)) goto(m.stepIndex + 1);
  };
  m.markedPos = runtime?.markedPos || (() => { if (!m.marked) return null; const e = cast.get(m.marked); if (!e) return null; if (e.actor && !e.actor.alive) return null; return e.actor ? e.actor.char.pos : e.vehicle.pos; });
  return m;
}
