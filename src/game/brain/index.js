// The brains of the crowd. Everybody has a character (mind.js makeTraits), notices what they can see or hear, and does
// what suits them: most run from gunfire, some freeze, some film it from across the street, some ring the police,
// and somebody who is shoved may shove back. When nothing is wrong they talk to whoever they are with, take calls,
// stop to look at the screens, and look at a player who stands in their way.
// peds.js walks people along the pavements (state 'walk', 'flee', 'stand'); while a mind has somebody doing something
// else their state is 'act' and they are moved from here.
// Cost: minds are thought through every THINK seconds near the player and less often further off, and at most
// SIGHT_LINES rays a frame are cast for all of them together.
import { angleDelta } from '../../core/util.js';
import { held } from '../bindings.js';
import { makeTraits, makeMind, feel, fade, choose, STIMULI } from './mind.js';
import { BARKS } from './barks.js';

// Design choices, in seconds and metres.
const THINK = 0.25, THINK_MID = 0.6, THINK_FAR = 1.5, NEAR = 25, MID = 60, SIGHT_LINES = 10, SEEN_FOR = 0.6;
const FOV = 1.75;                     // rad to either side of where they face that somebody notices things
const BARK_RANGE = 13, BARK_EVERY = 5, OWN_BARK = 14;
const REPORT_AFTER = 5;               // s on the phone before the police know
const REACH = 1.15, PUNCH_EVERY = 1.15, PUNCH_AT = 0.28, PUNCH_DAMAGE = 5, CHASE = 3.6, GIVE_UP = 16;
const PERSONAL = 1.9;                 // m: closer than this, and facing them, the player is standing in somebody's space
const TALK_RANGE = 2.3, TALK_TIER = 45;
const DODGE_SPEED = 3.4, DODGE_FOR = 0.55, SCREEN_RANGE = 70;
const EYE = 1.6;
const CLEAR = 30, RUN = 4.5, WAYS = [0, 0.6, -0.6, 1.2, -1.2], AHEAD = 6, RETHINK = 0.45;   // running: straight away from it until CLEAR m off, by the most open of these WAYS (rad)

export function makeBrains(G, world, peds, { flee, rejoin }) {
  const rng = world.rng.fork('brains'), pick = (a) => a[Math.floor(rng() * a.length)];
  const stats = { thoughts: 0, rays: 0, goals: {}, reports: 0, barks: 0, talks: 0 };
  let rays = 0, cursor = 0, barkAt = 0, talkAt = 0, shots = 0, shotsAt = -9;
  const A = { x: 0, y: 0, z: 0 }, B = { x: 0, y: 0, z: 0 }, circ = { x: 0, z: 0 }, blows = [];
  const flat = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  const bearing = (from, to) => Math.atan2(to.x - from.x, to.z - from.z);
  const calm = (p) => p.mind.goal === 'go' && p.mind.fear < 0.15 && !p.fixed;

  function join(ped) {
    const old = !!ped.char.cast?.who.old;
    ped.mind = makeMind(makeTraits(rng, { old })); ped.mind.next = G.time.t + rng() * THINK_FAR; ped.mind.idleAt = G.time.t + 4 + rng() * 30; ped.mind.last = G.time.t;
  }

  // ---- senses ----
  // Is there a clear line between them and a point? Remembered for SEEN_FOR; when the frame's rays are spent, the last answer stands.
  function sees(ped, at, eye = EYE) {
    const m = ped.mind, t = G.time.t, p = ped.char.pos;
    if (Math.abs(angleDelta(ped.char.heading, bearing(p, at))) > FOV && flat(p, at) > 2.5) return false;
    if (m.rayT > t - SEEN_FOR || rays >= SIGHT_LINES) return !!m.ray;
    rays++; stats.rays++; m.rayT = t;
    A.x = p.x; A.y = p.y + EYE; A.z = p.z; B.x = at.x; B.y = (at.y ?? p.y) + eye; B.z = at.z;
    return (m.ray = !!G.collision.lineOfSight(A, B));
  }
  // an event everybody near enough may notice. o: { except, crime }
  function happen(kind, at, { except = null, crime = false } = {}) {
    const S = STIMULI[kind], now = G.time.t;
    for (const ped of peds) {
      if (!ped.alive || ped === except || !ped.mind) continue;
      const d = flat(ped.char.pos, at); if (d > S.range || (S.sight && !sees(ped, at, 1))) continue;
      feel(ped.mind, kind, d, now, { x: at.x, z: at.z, crime }); ped.mind.next = Math.min(ped.mind.next, now + 0.05 + 0.3 * rng());   // nobody reacts in the same instant
    }
  }
  // something done to them by somebody at `at`: felt in full from however far
  function toOne(ped, kind, at, crime) { const m = ped.mind; if (!m || !ped.alive) return; feel(m, kind, 0, G.time.t, { x: at.x, z: at.z, crime }); m.next = Math.min(m.next, G.time.t + 0.12); }

  function say(ped, kind, chance = 1) {
    const t = G.time.t, m = ped.mind;
    if (t < barkAt || t < (m.barkAt || 0) || rng() > chance || flat(ped.char.pos, world.player.pos) > BARK_RANGE || world.hud.speaking?.() || (world.mission && !['roam', 'playing', 'complete'].includes(world.mission.phase))) return;
    barkAt = t + BARK_EVERY; m.barkAt = t + OWN_BARK; stats.barks++; world.hud.say('', pick(BARKS[kind]));
  }

  // ---- doing things ----
  function begin(ped, goal) {
    const c = ped.char, m = ped.mind, was = m.doing; m.doing = goal; stats.goals[goal] = (stats.goals[goal] || 0) + 1;
    if (was === 'surrender') c.play('hands_down');
    c.act = null; if (ped.state !== 'act' && ped.state !== 'flee') m.was = { state: ped.state, heading: c.heading, pose: c.pose, x: c.pos.x, z: c.pos.z };
    m.talk = null; m.startAt = G.time.t;
    if (goal === 'go') return finish(ped);
    c.pose = null; ped.lead = null;
    if (goal === 'flee') { const T = m.threat || c.pos; flee(ped, T.x, T.z, 7 + 8 * m.fear); m.run = { at: 0, way: 0, pace: RUN * (0.86 + 0.28 * rng()) * (c.cast?.who.old ? 0.72 : 1) }; if (m.fear > 0.6 && !m.spread) { m.spread = true; happenPanic(ped); } say(ped, 'flee', 0.5); return; }
    ped.state = 'act'; ped.speed = 0;
    if (goal === 'cower') { c.act = 'cower'; say(ped, 'cower', 0.8); }
    else if (goal === 'surrender') { c.play('hands_up'); say(ped, 'surrender'); }
    else if (goal === 'film') { c.pose = 'photo'; say(ped, 'film', 0.5); }
    else if (goal === 'gawk') { if (m.traits.patient > 0.55) c.act = 'fold'; say(ped, 'gawk', 0.4); }
    else if (goal === 'report') { c.act = 'phone'; say(ped, 'report', 0.9); }
    else if (goal === 'confront') { c.act = 'talk'; say(ped, 'confront'); }
    else if (goal === 'fight') { m.punchAt = G.time.t + 0.5; say(ped, 'fight'); }
  }
  // the alarm goes from the ones who saw it to the ones beside them, and no further: those have not `spread` it themselves
  function happenPanic(from) {
    for (const q of peds) if (q !== from && q.alive && q.mind && q.mind.goal !== 'flee') { const d = flat(q.char.pos, from.char.pos); if (d < STIMULI.panic.range) { const T = from.mind.threat || from.char.pos; feel(q.mind, 'panic', d, G.time.t, T); q.mind.threat ||= { x: T.x, z: T.z, t: G.time.t, armed: !!T.armed }; q.mind.spread = true; q.mind.next = Math.min(q.mind.next, G.time.t + 0.3 + 0.5 * rng()); } }
  }
  // back to what they were at: to the spot they stood on if they have not left it, else off along the pavement
  function finish(ped) {
    const c = ped.char, m = ped.mind, w = m.was; m.was = null; m.spread = false; c.look = null; c.pose = null;
    if (ped.state !== 'act') return;
    if (w && w.state === 'stand' && Math.hypot(w.x - c.pos.x, w.z - c.pos.z) < 0.6) { ped.state = 'stand'; c.heading = w.heading; c.pose = w.pose; c.setMotion({ speed: 0 }); } else rejoin(ped, !w || Math.hypot(w.x - c.pos.x, w.z - c.pos.z) > 0.6);
  }
  function move(ped, tx, tz, speed, dt) {
    const c = ped.char, p = c.pos; ped.speed += (speed - ped.speed) * Math.min(1, dt * 6);
    c.heading += angleDelta(c.heading, Math.atan2(tx - p.x, tz - p.z)) * Math.min(1, dt * 7);
    if (ped.speed > 0.05) {
      circ.x = p.x + Math.sin(c.heading) * ped.speed * dt; circ.z = p.z + Math.cos(c.heading) * ped.speed * dt;
      G.collision.resolveCircle(circ, 0.33, { y: p.y, height: 1.8 }); p.x = circ.x; p.z = circ.z; p.y += (G.groundY(p.x, p.z) - p.y) * Math.min(1, dt * 15);
    }
    c.setMotion({ speed: ped.speed, strafe: 0, aiming: false, pitch: 0 });
  }
  // The first seconds of running: away from the threat over open ground, round what is in the way and not into the road.
  // -> false once they are clear (peds.js takes them on along the pavement)
  function run(ped, dt) {
    const m = ped.mind, R = m?.run, T = m?.threat; if (!R || !T) return false;
    const c = ped.char, p = c.pos, t = G.time.t;
    if (flat(p, T) > CLEAR) { m.run = null; flee(ped, T.x, T.z, 1); return false; }
    if (t > R.at) {
      R.at = t + RETHINK * (0.8 + 0.4 * rng()); const away = Math.atan2(p.x - T.x, p.z - T.z), road = G.surfaceAt(p.x, p.z) === 'road'; let best = -9;
      for (const w of WAYS) {
        const h = away + w, x = p.x + Math.sin(h) * AHEAD, z = p.z + Math.cos(h) * AHEAD; let v = Math.cos(w) - 0.12 * Math.abs(angleDelta(h, c.heading));
        if (!road && G.surfaceAt(x, z) === 'road') v -= 0.5;
        if (v <= best) continue;
        A.x = p.x; A.y = p.y + 0.9; A.z = p.z; B.x = x; B.y = G.groundY(x, z) + 0.9; B.z = z; stats.rays++;
        if (!G.collision.lineOfSight(A, B)) v -= 1.2;
        if (v > best) { best = v; R.way = h; }
      }
    }
    const h = R.way - (ped.veer || 0); move(ped, p.x + Math.sin(h) * 3, p.z + Math.cos(h) * 3, R.pace, dt);
    return true;
  }
  const gaze = (ped, at, h) => { const L = ped.mind.gaze || (ped.mind.gaze = { x: 0, y: 0, z: 0 }); L.x = at.x; L.z = at.z; L.y = (at.y ?? ped.char.pos.y) + h; ped.char.look = L; };

  // carried out every frame for somebody in state 'act'
  function act(ped, dt) {
    const m = ped.mind, c = ped.char, pl = world.player, t = G.time.t, T = m.threat || m.focus, d = flat(c.pos, pl.pos);
    if (m.idle) return idleStep(ped, dt);
    if (m.doing === 'confront' || m.doing === 'fight') {
      const fight = m.doing === 'fight', stop = fight ? REACH - 0.2 : 1.5; gaze(ped, pl.pos, 1.55);
      if (pl.mode !== 'foot' || !pl.alive || d > GIVE_UP) { m.anger = 0; m.until = 0; m.next = 0; }
      move(ped, pl.pos.x, pl.pos.z, d > stop ? (fight ? CHASE : 1.5) * Math.min(1, 0.4 + (d - stop)) : 0, dt);
      if (fight && d < REACH && t > m.punchAt) { m.punchAt = t + PUNCH_EVERY * (0.85 + 0.4 * rng()); c.play('punch'); blows.push({ ped, at: t + PUNCH_AT }); }
      return;
    }
    // everybody else stands and faces it; somebody cowering or with their hands up does not turn their back either
    if (T) { gaze(ped, T, 1.2); if (m.doing !== 'cower') c.heading += angleDelta(c.heading, bearing(c.pos, T)) * Math.min(1, dt * 4); }
    ped.speed = 0; c.setMotion({ speed: 0, strafe: 0, aiming: false, pitch: 0 });
    if (m.doing === 'report' && !m.reported && t - m.startAt > REPORT_AFTER) {
      m.reported = true; stats.reports++; const w = world.wanted;
      if (world.mission.live && m.crime) { w.atLeast(1, 'reported'); if (w.level > 0) { w.lastKnown.x = T?.x ?? pl.pos.x; w.lastKnown.z = T?.z ?? pl.pos.z; } }
    }
  }

  // ---- when nothing is wrong ----
  // what somebody stops for: { kind, until, at }
  function idleStep(ped, dt) {
    const m = ped.mind, c = ped.char, I = m.idle;
    if (G.time.t > I.until) { m.idle = null; m.idleAt = G.time.t + 25 + 50 * rng(); c.act = null; m.doing = 'go'; return finish(ped); }
    if (I.at) { gaze(ped, I.at, 0); c.heading += angleDelta(c.heading, bearing(c.pos, I.at)) * Math.min(1, dt * 2.5); }
    ped.speed = Math.max(0, ped.speed - 4 * dt); c.setMotion({ speed: ped.speed, strafe: 0, aiming: false, pitch: 0 });
  }
  function idle(ped, d) {
    const m = ped.mind, c = ped.char, t = G.time.t, tr = m.traits;
    if (m.callUntil) { if (t > m.callUntil) { m.callUntil = 0; if (c.act === 'phone') c.act = null; } return; }
    if (t < m.idleAt || c.umbrella || ped.lead || c.act) return;
    m.idleAt = t + 12 + 40 * rng();
    const r = rng();
    if (ped.state === 'walk' && !ped.waiting && !ped.led && G.surfaceAt(c.pos.x, c.pos.z) === 'sidewalk' && r < 0.25 + 0.35 * tr.curious) {   // stop and look up at a screen
      const S = screenNear(ped); if (S) { stop(ped, S, 3 + 6 * tr.patient); return; }
    }
    if (!c.pose && c.carrySide >= 0 && r > 0.45 && rng() < 0.3 + 0.5 * tr.social) { c.act = 'phone'; m.callUntil = t + 9 + 22 * rng(); }   // (the phone is held in the right hand)
    else if (ped.state === 'stand' && !c.pose && rng() < 0.4) { c.act = 'fold'; m.callUntil = t + 8 + 14 * rng(); }
  }
  function stop(ped, at, seconds) { const m = ped.mind, c = ped.char; m.was = { state: ped.state, heading: c.heading, pose: c.pose, x: c.pos.x, z: c.pos.z }; m.idle = { until: G.time.t + seconds, at }; ped.state = 'act'; m.doing = 'look'; }
  function screenNear(ped) {
    const list = G.world?.billboards?.lights; if (!list?.length) return null;
    const p = ped.char.pos; let best = null, bd = SCREEN_RANGE;
    for (const l of list) { if (!l.on) continue; const d = flat(l.pos, p); if (d > 9 && d < bd && Math.abs(angleDelta(ped.char.heading, bearing(p, l.pos))) < 1.1) { bd = d; best = l.pos; } }
    return best;
  }
  // Conversations: two people who stand or walk together. One talks while the other listens, nods or shakes their head.
  function talk() {
    const cam = G.camera.position;
    for (let i = 0; i < peds.length; i++) {
      const p = peds[i]; if (!p.alive || !p.mind) continue; const m = p.mind;
      if (m.talk) {
        const q = m.talk.with, far = flat(p.char.pos, q.char.pos) > TALK_RANGE * 1.35;
        if (!q.alive || !calm(p) || !calm(q) || q.mind.talk?.with !== p || far) { quiet(p); if (q.mind.talk?.with === p) quiet(q); continue; }
        if (m.talk.first && G.time.t > m.talk.turn) turn(p, q);
        continue;
      }
      if (!calm(p) || m.idle || m.callUntil || p.char.act || p.char.umbrella || flat(p.char.pos, cam) > TALK_TIER) continue;
      for (const q of partners(p)) {
        if (q === p || !q.alive || !q.mind || q.mind.talk || q.mind.idle || q.mind.callUntil || !calm(q) || q.char.umbrella || flat(p.char.pos, q.char.pos) > TALK_RANGE || (m.traits.social + q.mind.traits.social) < 0.6) continue;
        if (p.state === 'stand' && Math.abs(angleDelta(p.char.heading, bearing(p.char.pos, q.char.pos))) > 1.9) continue;
        m.talk = { with: q, first: true, turn: 0 }; q.mind.talk = { with: p }; stats.talks++; break;
      }
    }
  }
  function partners(p) {
    if (p.lead) return [p.lead];
    if (p.state !== 'stand') return [];
    const out = []; for (const q of peds) if (q !== p && q.state === 'stand' && !(q.char.pose === 'photo') && Math.abs(q.char.pos.x - p.char.pos.x) < TALK_RANGE && Math.abs(q.char.pos.z - p.char.pos.z) < TALK_RANGE) out.push(q);
    return out;
  }
  function turn(p, q) {
    const T = p.mind.talk, sit = (x) => x.char.pose === 'sit'; T.speaker = T.speaker === p ? q : p; T.turn = G.time.t + 2.2 + 4.5 * rng();
    const a = T.speaker, b = a === p ? q : p, r = rng();
    a.char.act = sit(a) ? 'sit_talk' : 'talk'; b.char.act = sit(b) ? null : r < 0.4 ? 'yes' : r < 0.52 ? 'no' : r < 0.72 && b.state === 'stand' ? 'fold' : null;
    gaze(a, b.char.pos, 1.6); gaze(b, a.char.pos, 1.6);
  }
  function quiet(p) { p.mind.talk = null; p.char.act = null; p.char.look = null; }

  // The player standing in somebody's way: a look, then a word, then they have had enough
  function manners(ped, d) {
    const m = ped.mind, pl = world.player, c = ped.char, t = G.time.t;
    if (pl.mode !== 'foot' || d > PERSONAL || pl.speed > 1 || Math.abs(angleDelta(pl.yaw, bearing(pl.pos, c.pos))) > 0.7) { if (m.closeT) { m.closeT = 0; if (!m.talk) c.look = null; } return; }
    m.closeT ||= t; const for_ = t - m.closeT; if (!m.talk) gaze(ped, pl.pos, 1.6);
    if (for_ > 1.2 && !(m.greeted > t - 60)) { m.greeted = t; say(ped, 'greet', 0.4 + 0.6 * m.traits.social); if (!c.act && !c.pose) { c.act = 'yes'; m.callUntil = t + 1.4; } }
    else if (for_ > 5 + 6 * m.traits.patient && !(m.annoyed > t - 40)) { m.annoyed = t; m.anger += 0.25 * m.traits.temper; say(ped, 'impatient'); }
  }

  // ---- thinking ----
  const see = {};
  function think(ped) {
    const m = ped.mind, c = ped.char, pl = world.player, t = G.time.t, d = flat(c.pos, pl.pos), W = pl.weapons?.cur, armed = pl.mode === 'foot' && pl.alive && W && W.kind !== 'melee' || W?.id === 'knife';
    fade(m, t - m.last); m.last = t; stats.thoughts++;
    // a weapon in the player's hand, and whether it is pointed at them
    see.aimed = false; see.visible = undefined;
    if (armed && pl.mode === 'foot' && d < STIMULI.aimed.range && sees(ped, pl.pos)) {
      const aim = pl.aiming && W.kind === 'gun' && (!pl.fp || held(G.input, 'aim'));
      see.aimed = aim && Math.abs(angleDelta(pl.yaw, bearing(pl.pos, c.pos))) < 0.03 + 0.45 / Math.max(1, d);
      if (see.aimed) { if (!(m.aimedAt > t - 6)) feel(m, 'aimed', d, t, { x: pl.pos.x, z: pl.pos.z, crime: true }); m.aimedAt = t; if (m.threat) { m.threat.x = pl.pos.x; m.threat.z = pl.pos.z; m.threat.t = t; } }
      else if (d < STIMULI.weapon.range && !(m.weaponAt > t - 20)) { m.weaponAt = t; feel(m, 'weapon', d, t, { x: pl.pos.x, z: pl.pos.z, crime: aim }); }
    }
    const T = m.threat || m.focus;
    see.armed = armed || !!m.threat?.armed; see.dist = T ? flat(c.pos, T) : 99; see.canReport = c.carrySide >= 0 && !c.umbrella;
    if (T && see.dist > 9) see.visible = sees(ped, T, 1);
    if (m.goal === 'confront' || m.goal === 'fight') see.dist = d;
    if (m.idle && (m.fear > 0.15 || m.anger > 0.3 || m.interest > 0.4)) { m.idle = null; m.doing = 'go'; }
    if (m.doing === 'flee' && ped.state !== 'flee') { m.until = 0; m.doing = 'go'; m.fear = Math.min(m.fear, 0.3); m.threat = null; }
    const goal = choose(m, t, see);
    if (goal !== (m.idle ? 'go' : m.doing || 'go')) { if (goal !== 'go') { if (m.talk) quiet(ped); m.callUntil = 0; m.idle = null; } begin(ped, goal); }
    else if (goal === 'go' && !m.idle && ped.state !== 'flee') { if (d < MID) idle(ped, d); manners(ped, d); }
    // slower wits for people further away
    const near = flat(c.pos, G.camera.position); m.next = t + (near < NEAR || goal !== 'go' ? THINK : near < MID ? THINK_MID : THINK_FAR) * (0.8 + 0.4 * rng());
  }

  // ---- what the game tells them ----
  const byPlayer = (from) => from === world.player || from?.driver === world.player;
  G.events.on('shot', (e) => { if (G.time.t - shotsAt > 0.4) { shotsAt = G.time.t; happen('shot', e.pos, { crime: e.by === 'player' }); } });   // (a burst is one fright, not ten)
  G.events.on('explosion', (e) => happen('explosion', e.pos, { crime: e.by === 'player' || e.weapon !== undefined }));
  G.events.on('weapon_hit_person', ({ target, weapon }) => { if (weapon === 'fists' || weapon === 'knife') happen('blow', target.char.pos, { except: target, crime: true }); });
  G.events.on('vehicle_hit', (e) => { if (e.speed > 6 && e.pos) happen('crash', e.pos); });

  return {
    stats, join, act, run, happen,
    // somebody was hurt and lives (peds.js damage)
    hurt(ped, from) { const at = byPlayer(from) ? world.player.pos : from?.pos || from?.char?.pos || ped.char.pos; toOne(ped, 'hurt', at, byPlayer(from)); },
    died(ped, from) { happen('death', ped.char.pos, { except: ped, crime: byPlayer(from) }); if (ped.char.phone) ped.char.phone.visible = false; ped.char.act = null; ped.char.look = null; },
    // dragged out of their car: the bold may come back for it
    robbed(ped) { toOne(ped, 'robbed', world.player.pos, true); },
    // the player ran into them
    bumped(ped) { const m = ped.mind, t = G.time.t; if (!m || m.bumpAt > t - 1.5) return; m.bumpAt = t; ped.char.play('hit', world.player); toOne(ped, 'bump', world.player.pos); if (m.goal === 'go') { gaze(ped, world.player.pos, 1.6); m.closeT ||= t; } say(ped, 'bump', 0.75); },
    // a car is about to reach them: whoever is quick enough, and has seen it, jumps clear
    carComing(ped, v, side, time) {
      const m = ped.mind, t = G.time.t; if (!m || m.dodge || m.carAt > t - 3) return;
      if (!m.carSeen) { m.carSeen = t + 0.18 + 0.45 * rng() + (Math.abs(angleDelta(ped.char.heading, bearing(ped.char.pos, v.pos))) > FOV ? 0.35 : 0); return; }
      if (t < m.carSeen) return;
      m.carSeen = 0; m.carAt = t; const s = side >= 0 ? 1 : -1; m.dodge = { x: Math.cos(v.heading) * s, z: -Math.sin(v.heading) * s, until: t + DODGE_FOR };
      toOne(ped, 'car', v.pos); say(ped, 'car', time < 0.7 ? 0.9 : 0.4);
    },
    // -> true while they are jumping clear
    dodge(ped, dt) {
      const m = ped.mind, D = m?.dodge; if (!D) return false; if (G.time.t > D.until) { m.dodge = null; return false; }
      const p = ped.char.pos; circ.x = p.x + D.x * DODGE_SPEED * dt; circ.z = p.z + D.z * DODGE_SPEED * dt; G.collision.resolveCircle(circ, 0.33, { y: p.y, height: 1.8 });
      p.x = circ.x; p.z = circ.z; p.y += (G.groundY(p.x, p.z) - p.y) * Math.min(1, dt * 15);
      ped.char.heading += angleDelta(ped.char.heading, Math.atan2(D.x, D.z)) * Math.min(1, dt * 12); ped.char.setMotion({ speed: DODGE_SPEED, strafe: 0, aiming: false, pitch: 0 }); ped.speed = DODGE_SPEED * 0.6;
      return true;
    },
    update() {
      const t = G.time.t; rays = 0;
      for (let k = 0; k < peds.length; k++) { const ped = peds[(k + cursor) % peds.length]; if (ped.alive && ped.mind && t >= ped.mind.next) think(ped); }
      cursor = (cursor + 1) % Math.max(1, peds.length);   // (nobody is always first in line for the rays)
      if (t > talkAt) { talkAt = t + 0.5; talk(); }
      for (let i = blows.length - 1; i >= 0; i--) {
        const b = blows[i]; if (t < b.at) continue; blows.splice(i, 1); const pl = world.player;
        if (b.ped.alive && pl.alive && pl.mode === 'foot' && b.ped.state === 'act' && flat(b.ped.char.pos, pl.pos) < REACH + 0.25) pl.damage(PUNCH_DAMAGE, b.ped);
      }
    },
  };
}
