// Pedestrians: people walking the sidewalks of Meridian Ave and 4th St in both directions, waiting at the
// kerb for the walk signal and crossing with it, standing in the bus shelter, in doorways, under awnings
// and at shop windows. They can be hit, and what each of them makes of
// what happens round them is in brain/ (?brains=0: they only run from gunfire).
// A level may lay out its own crowd (level.peds, see times_square.js): lines to walk, single walkers, groups of two
// to four who keep together, and people standing about: looking up at the screens, taking photographs, sitting on
// the benches, queueing. People far from the camera are stepped every second or fourth frame (with the time that
// has passed), so a crowd of several hundred costs about what a hundred did. Umbrellas are up only in the looks the
// level names as wet (level.peds.umbrellas); in the others the same people walk without them.
// URL: ?peds=N caps the population (the N are taken evenly from the whole layout).
import { buildFootways, makeTrips, turnDistance } from './walking/city.js';
import { makeWalking } from './walking/index.js';
import { angleDelta } from '../core/util.js';
import { makeBrains } from './brain/index.js';

// Out on the surveyed island (design choices): how many people are kept within KEEP metres of the camera. They are the
// level's own crowd, borrowed while the player is away from it and put back when he returns, so nobody new is built.
const ISLAND_CROWD = 170, KEEP = 130;
// Beyond this somebody may appear in view: a small far figure, and otherwise a long street stays empty while he stands.
const IN_VIEW = 80;

export function makePeds(G, world, createWalkWorker) {
  const peds = [];
  const rng = world.rng.fork('peds');
  const circ = { x: 0, z: 0 };
  const level = G.level, P = level.playable, start = level.spawn.player, door = level.store.door, path = level.spawn.robberPath || [];
  const LP = level.peds || null;   // a level may lay out its own crowd: lines to walk (which may slant), walkers and standers
  const count = Number(G.params.peds ?? LP?.count ?? 50);
  const nVar = G.characters.pedVariants || 8, umbrellas = Array.isArray(G.characters.pedUmbrellas) ? G.characters.pedUmbrellas : [];
  const dry = G.characters.pedDry || null, lod = !!G.characters.lod;
  const wetLook = (name) => !LP || !LP.umbrellas || LP.umbrellas.includes(name);
  // umbrellas are up while it rains (G.weather, when it exists), otherwise in the looks the level names as wet
  const rainy = () => (G.weather && typeof G.weather.rain === 'number' ? G.weather.rain > 0.2 : wetLook(G.tod?.name));
  const chase = G.params.shot === 'chase';   // the staged pursuit: nobody is left in the road

  // ---- where people walk: a line along a sidewalk, crossing the side streets at the crosswalks ----
  const zStreets = level.streets.filter((s) => s.axis === 'z'), xStreets = level.streets.filter((s) => s.axis === 'x');
  const mer = xStreets.find((s) => s.major) || xStreets[0];
  const fourth = zStreets.reduce((b, s) => (Math.abs(s.c - door.x) < Math.abs(b.c - door.x) ? s : b), zStreets[0]);
  const signalAt = (x, z) => G.street?.signals?.find((S) => Math.abs(S.x - x) < 1 && Math.abs(S.z - z) < 1) || null;
  const line = (axis, st, lat, w) => ({
    axis, lat, w, min: (axis === 'x' ? P.minX : P.minZ) + 14, max: (axis === 'x' ? P.maxX : P.maxZ) - 14,
    cross: (axis === 'x' ? zStreets : xStreets).map((s) => ({ at: s.c, half: s.half, S: undefined, x: axis === 'x' ? s.c : st.c, z: axis === 'x' ? st.c : s.c })),
  });
  // the north sidewalk line keeps to the kerb side, clear of the robber's run along the shopfronts
  const LN = line('x', mer, mer.c - mer.half - 2.0, 0.45), LS = line('x', mer, mer.c + mer.half + 2.6, 0.8);
  const LW = line('z', fourth, fourth.c - fourth.half - 2.4, 0.55), LE = line('z', fourth, fourth.c + fourth.half + 2.4, 0.55);
  const latAt = (L, s) => L.lat + (L.k ? L.k * (s - (L.s0 || 0)) : 0);   // where the line is, s metres along it
  // Unstreamed exports and deterministic captures retain the authored routes.
  const useWalking = G.params.walknav === '1' || (!G.testMode && G.params.stream !== '0' && G.params.walknav !== '0');
  const lines = !LP ? [LN, LS, LW, LE] : LP.lines.map((l) => ({
    axis: l.axis, at:l.at, park:l.park, lat: l.lat, k: l.k || 0, s0: l.s0 || 0, w: l.w, stop: l.stop, min: l.min, max: l.max, pool: !!l.pool,
    // (a path in a park crosses no street; a line only crosses the streets that reach it)
    cross: l.park ? [] : (l.axis === 'x' ? zStreets : xStreets).filter((s) => l.at >= s.from - 1 && l.at <= s.to + 1).map((s) => ({ at: s.c, half: s.half, S: undefined, x: l.axis === 'x' ? s.c : l.at, z: l.axis === 'x' ? l.at : s.c })),
  }));
  const graph = useWalking && LP && level.intersections?.length ? buildFootways(level,lines) : null;
  const walking = useWalking ? makeWalking(G, peds, latAt, createWalkWorker, graph, world.nav) : null;
  const trips = graph ? makeTrips(graph, peds, world.rng.fork('footways'), walking.stats) : null;
  const inRoad = (x, z) => { for (const s of level.streets) if (Math.abs((s.axis === 'x' ? z : x) - s.c) <= s.half) return true; return false; };
  const groundY = G.groundY;
  const nearPath = (x, z) => { // distance to the robber's escape route
    let best = 1e9;
    for (let i = 0; i + 1 < path.length; i++) {
      const ax = path[i][0], az = path[i][1], bx = path[i + 1][0] - ax, bz = path[i + 1][1] - az, t = Math.max(0, Math.min(1, ((x - ax) * bx + (z - az) * bz) / (bx * bx + bz * bz || 1)));
      best = Math.min(best, Math.hypot(x - ax - bx * t, z - az - bz * t));
    }
    return best;
  };
  const openingClear = (x, z) => Math.hypot(x - start.x, z - start.z) > 6.5 && Math.hypot(x - door.x, z - door.z) > 6.5;

  const brains = G.params.brains === '0' ? null : makeBrains(G, world, peds, { flee, rejoin });
  function kill(ped, from) { ped.alive = false; ped.state = 'dead'; ped.char.play('die'); ped.char.setState('dead'); brains?.died(ped, from); if (!level.brand || from !== world.player) G.audio?.play('scream', { pos: ped.char.pos, gain: 0.6 }); }
  let serial = 0;
  function spawn(x, z, heading, more) {
    if (!more?.force && (peds.length >= count || !openingClear(x, z))) return null;
    circ.x = x; circ.z = z; if (!more?.fixed) G.collision.resolveCircle(circ, 0.33, { y: groundY(x, z), height: 1.8 });
    const i = serial++;
    const vWet = umbrellas.length && i % 3 === 1 ? umbrellas[(i / 3 | 0) % umbrellas.length] : (i * 7 + 3) % nVar, vDry = dry ? dry[vWet] ?? vWet : vWet;
    const char = G.characters.spawn('ped', { x: circ.x, z: circ.z, heading, variant: rainy() ? vWet : vDry });
    const ped = { kind: 'ped', char, vWet, vDry, tier: 1, acc: 0, lead: null, lag: 0, state: 'walk', speed: 0, walk: 1.2 + 0.45 * rng(), fleeUntil: 0, alive: true, health: 60, line: null, dir: 1, off: 0, wo: 1.5 * rng(), blocked: 0, ghost: 0, i, ...more,
      damage(a2, from) { if (!ped.alive) return; ped.health -= a2; if (ped.health <= 0) { kill(ped, from); if (from === world.player || from?.driver === world.player) world.wanted.add(1, 'bystander hit'); } else if (brains) brains.hurt(ped, from); else flee(ped, char.pos.x - Math.sin(char.heading), char.pos.z - Math.cos(char.heading), 14); } };
    brains?.join(ped); peds.push(ped); world.register(ped);
    return ped;
  }
  // a walker on line L at s metres along it, going in direction dir (+1 east / south, -1 west / north)
  function walker(L, s, dir, off) {
    const o = off === undefined ? (rng() * 2 - 1) * L.w : off;
    const x = L.axis === 'x' ? s : latAt(L, s) + o, z = L.axis === 'x' ? latAt(L, s) + o : s;
    const ped = spawn(x, z, L.axis === 'x' ? dir * Math.PI / 2 : dir > 0 ? 0 : Math.PI, { line: L, dir, off: o });
    if (ped) { ped.speed = ped.walk; ped.char.setMotion({ speed: ped.walk, strafe: 0, aiming: false, pitch: 0 }); }
    return ped;
  }
  const pair = (L, s, dir) => { const a = walker(L, s, dir, -0.38 * (L.w / 0.45 > 1.5 ? 1.4 : 1)), b = walker(L, s + 0.35, dir, 0.38 * (L.w / 0.45 > 1.5 ? 1.4 : 1)); if (a && b) b.walk = a.walk; };
  // someone standing still, facing `heading`
  // pose (optional): 'look' (up at the screens), 'photo', 'sit' (seatH: the seat's height above the pavement)
  function stander(x, z, heading, pose, seatH) {
    if (nearPath(x, z) < 0.95) return null;
    const ped = spawn(x, z, heading, { state: 'stand', fixed: pose === 'sit' });
    if (ped) { ped.char.setMotion({ speed: 0, strafe: 0, aiming: false, pitch: 0 }); ped.char.pose = pose || null; if (seatH) ped.char.seatH = seatH; }
    return ped;
  }
  // one of a group of n walking together: two abreast, the third and fourth a pace behind; they keep to the first one's pace
  function member(L, s, dir, n, j, st) {
    const lag = (j >> 1) * 0.95, o = Math.max(-L.w, Math.min(L.w, st.go + (n === 3 && j === 2 ? 0.06 : j & 1 ? 0.36 : -0.36)));
    const ped = walker(L, s - dir * lag, dir, o); if (!ped) return;
    ped.walk = ped.speed = st.walk; if (st.lead) { ped.lead = st.lead; ped.lag = lag; } else st.lead = ped;
  }

  // ---- the opening scene, most important first -------------------------------------------------
  if (LP) {
    const plan = [];
    for (const [li, s, dir] of LP.walkers) plan.push(() => walker(lines[li], s, dir));
    for (const [li, s, dir, n] of LP.groups || []) { const L = lines[li], st = { lead: null, walk: 1.0 + 0.3 * rng(), go: (rng() * 2 - 1) * Math.max(0, L.w - 0.5) }; for (let j = 0; j < n; j++) plan.push(() => member(L, s, dir, n, j, st)); }
    for (const [x, z, h, pose, seatH] of LP.standers) plan.push(() => stander(x, z, h, pose, seatH));
    // a smaller population (?peds=N) is the same layout thinned evenly, not its first N entries
    const n = plan.length, keep = Math.min(count, n);
    for (let i = 0; i < n; i++) if (Math.floor((i + 1) * keep / n) > Math.floor(i * keep / n)) plan[i]();
    // a big level's pool (level.peds.pool): walkers who keep near the player (see update)
    for (const [li, s, dir] of LP.pool || []) { const p = walker(lines[li], s, dir); if (p) p.pool = true; }
  } else {
  const N = Math.PI, E = Math.PI / 2, W = -Math.PI / 2, S = 0, f = fourth.c, m = mer.c;
  const kerbN = m - mer.half, kerbS = m + mer.half, wallN = kerbN - mer.sidewalk, wallS = kerbS + mer.sidewalk;
  // at the corners of Meridian & 4th, waiting to cross 4th (Meridian's traffic has a red light at the start)
  walker(LN, f - 7.4, 1); walker(LN, f - 8.3, 1); walker(LS, f - 7.5, 1); walker(LN, f + 7.5, -1); walker(LS, f + 7.4, -1); walker(LS, f + 8.3, -1);
  // crossing Meridian on 4th's crosswalks, which have the walk signal at the start
  if (!chase) { walker(LW, m - 3, 1); pair(LW, m + 4, -1); walker(LE, m + 1, -1); walker(LE, m - 5, 1); }
  // around the market: a couple walking past, someone at the window, someone at the record shop next door
  pair(LN, door.x - 8.6, -1); stander(door.x + 6.6, wallN + 0.8, N); stander(door.x - 12.5, wallN + 0.7, N);
  stander(door.x + 5.3, kerbN - 1.0, S - 0.6); walker(LN, door.x - 14.5, 1);
  // the bus shelter (north side, east of 4th): found from its back wall
  {
    const wall = G.collision.boxes.find((b) => Math.abs(b.maxX - b.minX - 4.3) < 0.08 && Math.abs(b.maxZ - b.minZ - 0.12) < 0.08 && b.maxZ < m && b.minX > f);
    const bx = wall ? (wall.minX + wall.maxX) / 2 : f + 26, bz = wall ? wall.maxZ + 0.85 : kerbN - 1.1;
    stander(bx - 0.9, bz, S + 0.25); stander(bx + 0.7, bz + 0.1, S - 0.5);
  }
  // both sidewalks of the avenue, both directions, some in pairs
  walker(LN, f + 14, -1); walker(LS, f - 24, 1); walker(LN, f + 22, 1); pair(LS, f + 33, 1); walker(LN, f - 38, 1); pair(LN, f + 36, -1);
  walker(LS, f - 13, -1); pair(LS, f - 40, -1); walker(LS, f + 48, -1); pair(LN, f - 52, -1); walker(LN, f + 55, 1); walker(LS, f - 55, 1);
  // doorways, awnings and shop windows
  stander(f + 17.5, wallN + 0.8, S); stander(f - 16, wallS - 0.8, N); stander(f + 34.5, wallS - 0.8, N + 0.4); stander(f - 31, wallS - 0.85, S);
  stander(f + 41, wallN + 1.4, E); stander(f + 41.9, wallN + 1.2, W); stander(f + 47, wallS - 1.4, E); stander(f + 47.9, wallS - 1.1, W);
  stander(f - 44, wallN + 0.7, S + 0.3); stander(f + 58, wallN + 0.8, N); stander(f - 48, wallS - 1.3, E); stander(f - 47.1, wallS - 1.1, W); stander(f + 62, wallS - 0.8, S);
  // 4th St's sidewalks
  walker(LW, m - 35, -1); walker(LE, m - 28, -1); walker(LW, m + 28, -1); walker(LE, m + 30, -1); walker(LE, m - 50, 1); walker(LW, m - 60, 1); walker(LW, m + 52, 1); walker(LE, m + 58, 1);
  // the far ends of the avenue
  walker(LN, f - 70, 1); walker(LS, f - 75, -1); walker(LS, f + 66, 1); walker(LN, f + 75, -1); walker(LN, f - 84, -1); walker(LS, f + 84, 1);
  }

  // ---- running away -------------------------------------------------------------------------------
  function flee(ped, fromX, fromZ, seconds) {
    const c = ped.char;
    c.pose = null; ped.lead = null;   // whatever they were doing, and whoever they were with
    if (!ped.line || ped.state === 'stand' || ped.state === 'act') joinLine(ped);   // someone who was standing joins the nearest sidewalk line and runs along it
    const L = ped.line, s = L.axis === 'x' ? c.pos.x : c.pos.z, from = L.axis === 'x' ? fromX : fromZ;
    if (Math.abs(s - from) > 0.5) ped.dir = s > from ? 1 : -1;
    ped.trip = null; ped.route = null; ped.nextRoute = 0;
    ped.state = 'flee'; ped.fleeUntil = Math.max(ped.fleeUntil, G.time.t + seconds);
  }
  function joinLine(ped) {
    const c = ped.char; let best = lines[0], bd = 1e9;
    for (const L of lines) { const sL = L.axis === 'x' ? c.pos.x : c.pos.z, d = Math.abs((L.axis === 'x' ? c.pos.z : c.pos.x) - latAt(L, sL)) + Math.max(0, L.min - sL, sL - L.max); if (d < bd) { bd = d; best = L; } }
    ped.line = best; ped.off = Math.max(-best.w, Math.min(best.w, (best.axis === 'x' ? c.pos.z : c.pos.x) - latAt(best, best.axis === 'x' ? c.pos.x : c.pos.z)));
  }
  // back on their way along the pavement; moved: they have left the one they were on
  function rejoin(ped, moved = true) { if (moved || !ped.line) { joinLine(ped); ped.trip = null; } ped.route = null; ped.nextRoute = 0; ped.state = 'walk'; }
  // the rain stops or starts (the time of day is switched): umbrellas go down or up
  let wasWet = rainy();
  const umbrellasUp = (wet) => { wasWet = wet; for (const ped of peds) if (ped.alive) ped.char.setVariant?.(wet ? ped.vWet : ped.vDry); };
  G.tod?.on?.(() => { if (rainy() !== wasWet) umbrellasUp(rainy()); });
  // Cameos (level.cameos): somebody standing at an anchor to be seen, nothing more. Only kinds the characters module has.
  const cameos = [];
  for (const cm of level.cameos || []) {
    const a = level.anchors?.[cm.anchor]; if (!a || !(G.characters.kinds || []).includes(cm.who)) continue;
    const char = G.characters.spawn(cm.who, { x: a.x + (cm.dx || 0), z: a.z + (cm.dz || 0), heading: cm.heading ?? a.heading });
    char.setMotion({ speed: 0, strafe: 0, aiming: false, pitch: 0 }); cameos.push({ id: cm.id, char });
  }
  G.events.on('weapon_hit_person', ({target, weapon}) => {
    if (brains || !level.brand || (weapon !== 'fists' && weapon !== 'knife')) return;
    const at = target.char.pos;
    for (const ped of peds) {
      if (ped !== target && ped.alive && !ped.driver && Math.hypot(ped.char.pos.x-at.x, ped.char.pos.z-at.z)<9)
        flee(ped, at.x, at.z, 8);
    }
  });
  G.events.on('shot', (e) => {
    let screams = 0;
    for (const ped of peds) {
      if (!ped.alive) continue;
      const d = Math.hypot(ped.char.pos.x - e.pos.x, ped.char.pos.z - e.pos.z);
      if (d < 55) {
        if (!level.brand && ped.state !== 'flee' && d < 30 && screams++ < 6) G.audio?.play('scream', {pos:ped.char.pos, gain:.35});
        if (!brains) flee(ped, e.pos.x, e.pos.z, 10 + rng() * 6);
      }
    }
  });

  const emergency = [];
  function unsafeCrossing(axis, cr, pos) {
    for (const v of emergency) {
      if ((v.pos.x-pos.x)**2 + (v.pos.z-pos.z)**2 < 35*35) return true;
    }
    // Predict traffic through the crosswalk over the next two seconds.
    const side = axis === 'x' ? 'z' : 'x';
    for (const v of fast) {
      if (Math.abs(v.pos[axis]-cr.at) > cr.half+1 || Math.abs(v.pos.y-pos.y)>2) continue;
      const delta = pos[side]-v.pos[side];
      const speed = v.speed * (side === 'z' ? Math.cos(v.heading) : Math.sin(v.heading));
      if (Math.abs(delta)<3 || (delta*speed>0 && Math.abs(delta)<2*Math.abs(speed)+3)) return true;
    }
    return false;
  }
  const fast = [];   // vehicles moving fast enough to hurt
  let sirens = false, frame = 0;
  // ---- the pool: someone far behind the camera, out of sight, is moved to a pavement ahead of it, out of sight ----
  const poolLines = lines.filter((L) => L.pool), _fw = { x: 0, y: 0, z: 0 }, _a = { x: 0, y: 0, z: 0 }, _b = { x: 0, y: 0, z: 0 };
  const inSight = (x, z) => {
    const cam = G.camera.position, dx = x - cam.x, dz = z - cam.z, d = Math.hypot(dx, dz);
    if (d < 40) return true;
    const e = G.camera.matrixWorld.elements; _fw.x = -e[8]; _fw.z = -e[10];
    if (dx * _fw.x + dz * _fw.z < d * 0.3) return false;
    _a.x = cam.x; _a.y = Math.max(groundY(cam.x, cam.z) + 1.7, cam.y); _a.z = cam.z; _b.x = x; _b.y = groundY(x, z) + 1.6; _b.z = z;
    return G.collision.lineOfSight(_a, _b);
  };
  // Walk a straight portion of a surveyed block, offset to either pavement.
  function islandWalk(cam) {
    const map=level.island;
    const roads=map.nearby(cam.x+rng.range(-KEEP,KEEP),cam.z+rng.range(-KEEP,KEEP));
    if (!roads.length) return;
    const {p,width}=rng.pick(roads), i=2*rng.int(1,p.length/2-1);
    const dx=p[i]-p[i-2], dz=p[i+1]-p[i-1], length=Math.hypot(dx,dz);
    if (length<20) return;
    const horizontal=Math.abs(dx)>Math.abs(dz), along=horizontal?dx:dz;
    const s0=p[i-(horizontal?2:1)], k=(horizontal?dz:dx)/along;
    const offset=(rng()<.5?1:-1)*(width <= 3 ? .4 : width/2+1.6)*Math.hypot(1,k);
    return {axis:horizontal?'x':'z',lat:p[i-(horizontal?1:2)]+offset,
      s0,k,min:Math.min(s0,s0+along)+4,max:Math.max(s0,s0+along)-4,w:.45,cross:[]};
  }
  function place(ped, x, z, heading) {
    ped.char.pos.set(x, groundY(x, z), z); ped.char.heading = heading; ped.lead = null; ped.speed = ped.state === 'stand' ? 0 : ped.walk;
    ped.trip = null; ped.route = null; ped.nextRoute = 0;
  }
  function relocate(ped, bare) {
    const cam = G.camera.position, outside = level.island && !level.island.core(cam.x, cam.z);
    for (let tries = 0; tries < 10; tries++) {
      const L = outside ? islandWalk(cam) : rng.pick(poolLines);
      if (!L) continue;
      const along = L.axis === 'x' ? cam.x : cam.z, across = L.axis === 'x' ? cam.z : cam.x;
      if (!outside && Math.abs(L.lat - across) > 200) continue;
      const s = outside ? rng.range(L.min,L.max) : along + (rng() < 0.5 ? -1 : 1) * (60 + rng() * 150); if (s < L.min || s > L.max) continue;
      const o = (rng() * 2 - 1) * L.w, x = L.axis === 'x' ? s : latAt(L, s) + o, z = L.axis === 'x' ? latAt(L, s) + o : s, d = Math.hypot(x - cam.x, z - cam.z);
      if (d < (outside ? 45 : 70) || d > (outside ? KEEP : 230) || (!bare && !(outside && d > IN_VIEW) && inSight(x, z))) continue;
      if (outside && G.collision.resolveCircle({x,z},.5,{y:groundY(x,z),height:1.8}).hit) continue;
      // one of the level's own people: remember where they belong
      if (!ped.pool && !ped.home) ped.home = { x: ped.char.pos.x, z: ped.char.pos.z, heading: ped.char.heading, line: ped.line, dir: ped.dir, off: ped.off, state: ped.state, pose: ped.char.pose };
      ped.line = L; ped.off = o; ped.dir = rng() < 0.5 ? 1 : -1; ped.state = 'walk'; ped.char.pose = null;
      place(ped, x, z, L.axis === 'x' ? ped.dir * Math.PI / 2 : ped.dir > 0 ? 0 : Math.PI);
      return true;
    }
    return false;
  }
  function sendHome(ped) {
    const { x, z, heading, pose, ...was } = ped.home;
    if (inSight(x, z)) return false;
    Object.assign(ped, was); ped.char.pose = pose; ped.home = null;
    place(ped, x, z, heading);
    if (ped.state === 'stand') ped.char.setMotion({ speed: 0, strafe: 0, aiming: false, pitch: 0 });
    return true;
  }
  // A few people each time, the far ones, out of sight.
  function recirculate(first) {
    const cam = G.camera.position, outside = level.island && !level.island.core(cam.x, cam.z);
    const d2 = (p) => (p.char.pos.x - cam.x) ** 2 + (p.char.pos.z - cam.z) ** 2;
    let near = 0, moved = 0;
    if (outside) for (const p of peds) if (p.alive && d2(p) < KEEP * KEEP) near++;
    // (nobody about at all: the player has just been put somewhere new, so they may appear anywhere)
    const bare = outside && near < ISLAND_CROWD / 4;
    for (let k = first; k < peds.length && moved < 6; k += 4) {
      const p = peds[k]; if (!p.alive || p.driver || p.fixed || p.state === 'flee' || p.state === 'act') continue;
      if (outside) { if (near < ISLAND_CROWD && d2(p) > KEEP * KEEP && !inSight(p.char.pos.x, p.char.pos.z) && relocate(p, bare)) { near++; moved++; } }
      else if (d2(p) > 260 * 260 && (p.pool || p.home) && !inSight(p.char.pos.x, p.char.pos.z) && (p.home ? sendHome(p) : relocate(p))) moved++;
    }
  }
  return {
    peds, cameos, walking, brains,
    // The driver of a car the player has just taken: put out beside it, screams, and runs for it along the nearest sidewalk.
    driverOut(x, z, heading, fromX, fromZ) {
      const ped = spawn(x, z, heading, { force: true, state: 'stand', driver: true }); if (!ped) return null;
      G.audio?.play('scream', { pos: ped.char.pos, gain: 0.5 }); if (brains) brains.robbed(ped); else flee(ped, fromX, fromZ, 16);
      return ped;
    },
    update(dt) {
      frame++;
      if (frame % 30 === 7 && rainy() !== wasWet) umbrellasUp(!wasWet);
      if (poolLines.length && frame % 6 === 3) recirculate((frame / 6 | 0) % 4);
      trips?.plan();
      walking?.update();
      brains?.update();
      const dt0 = dt, list = G.vehicles.list, pl = world.player, cam = G.camera.position;
      emergency.length = fast.length = 0;
      for (const v of list) {
        if (!v.parked && Math.abs(v.speed) >= 4.5) fast.push(v);
        if (walking && v.isPolice && (v.lightState?.siren || v.siren)) emergency.push(v);
      }
      if (!walking && frame % 20 === 1) { sirens = false; for (let i = 0; i < list.length; i++) if (list[i].isPolice && list[i].lightState?.siren) { sirens = true; break; } }
      const onFoot = pl.mode === 'foot';
      for (let k = 0; k < peds.length; k++) {
        const ped = peds[k]; if (!ped.alive) continue;
        const c = ped.char, pos = c.pos;
        // too far away to be seen: not drawn, not animated
        // (with the detail levels the characters module decides what is drawn; here, how often somebody is stepped)
        if ((frame + k) % 16 === 0 && c.group) {
          const d2 = cam.distanceToSquared(pos);
          if (lod) ped.tier = d2 < 1600 || (ped.state === 'flee' && d2 < 8100) ? 1 : d2 < 10000 ? 2 : 4;
          else { const far = d2 > 140 * 140; if (c.group.visible === far) c.group.visible = !far; }
        }
        if (ped.tier > 1) { ped.acc += dt0; if ((frame + k) % ped.tier) continue; dt = ped.acc; ped.acc = 0; } else dt = dt0;
        // One glance per encounter, with a wider release radius to prevent repeated
        // triggers as somebody walks alongside us. Leave posed and fleeing actors alone.
        if (c.anim) {
          const a = c.anim, dx = pl.pos.x - pos.x, dz = pl.pos.z - pos.z, d2 = dx * dx + dz * dz;
          a.lookTarget = 0;
          if (d2 > 49) a.noticed = false;
          if (!c.pose && !c.look && ped.state !== 'flee' && d2 > 0.16 && d2 < (onFoot ? 16 : 36)) {
            const yaw = Math.atan2(dx, dz) - c.heading;
            const angle = Math.atan2(Math.sin(yaw), Math.cos(yaw));
            if (!a.noticed && Math.abs(angle) < 1.45) {
              a.noticed = true;
              a.glanceEnd = G.time.t + 0.6 + (k % 6) * 0.13;
            }
            if (a.glanceEnd > G.time.t && Math.abs(angle) < 1.95) a.lookTarget = Math.max(-0.89, Math.min(0.89, angle));
          }
        }
        if (ped.state === 'flee' && G.time.t > ped.fleeUntil) ped.state = 'walk';
        if (brains?.dodge(ped, dt)) { /* out of the way of a car */ }
        else if (ped.state === 'act') brains.act(ped, dt);
        else if (ped.state !== 'stand' && !(ped.state === 'flee' && brains?.run(ped, dt))) {
          trips?.advance(ped);
          const L = ped.line, ax = L.axis === 'x', s = ax ? pos.x : pos.z, running = ped.state === 'flee';
          if (!ped.trip) {
            if (s > L.max && ped.dir > 0) ped.dir = -1; else if (s < L.min && ped.dir < 0) ped.dir = 1;
          }
          let top = running ? 4.6 : ped.walk;
          if (!running && L.stop !== undefined && !ped.lead && ped.i % 3 !== 0) {
            const atDoor = Math.abs(s - L.stop - ped.off * 2.5) < 0.85;
            if (atDoor && !ped.atDoor) ped.shopUntil = G.time.t + 2 + (ped.i % 6);
            ped.atDoor = atDoor;
            if (atDoor && G.time.t < ped.shopUntil) top = 0;
          }
          const ld = ped.lead;   // walking with somebody: their direction, their pace, a place beside or just behind them
          if (ld && !running) {
            if (!ld.alive || ld.state !== 'walk') ped.lead = null;
            else if (ld.line !== L || ped.trip?.legs !== ld.trip?.legs || ped.trip?.index !== ld.trip?.index) {
              if (!ped.trip && !ld.trip) ped.lead = null;
            } else { ped.dir = ld.dir; top = Math.max(0, Math.min(ped.walk * 1.6, ld.speed + ((ax ? ld.char.pos.x : ld.char.pos.z) - ped.dir * ped.lag - s) * ped.dir * 1.5)); }
          }
          const turn = turnDistance(ped);
          ped.waiting = false;
          for (let j = 0; j < L.cross.length; j++) {
            const cr = L.cross[j], d = (cr.at - s) * ped.dir;      // to the middle of the street ahead
            if (d > turn || d < -cr.half - 0.5 || d > cr.half + 0.9 + ped.wo) continue;
            if (cr.S === undefined) cr.S = signalAt(cr.x, cr.z);
            const walk = cr.S ? (ax ? cr.S.walkEW : cr.S.walkNS) : 1;
            // at the kerb: wait for the walk signal (someone running from gunfire stops there too, rather than run out under the cars)
            if (d > cr.half + 0.25) {
              if (walk !== 1 || (walking ? unsafeCrossing(L.axis,cr,pos) : sirens)) {
                top = 0;
                ped.waiting = true;
              }
            }
            else if (walk !== 1 && !running) top = ped.walk * 1.35;          // caught in the road as it changes: hurry
            break;
          }
          if (ped.localWalk && !running && ped.paceLimit < top) top = ped.paceLimit;
          ped.speed += (top - ped.speed) * Math.min(1, dt * (top === 0 ? 7 : 4));
          const la = latAt(L, s + ped.dir * 2.5) + ped.off, tx = ax ? s + ped.dir * 2.5 : la, tz = ax ? la : s + ped.dir * 2.5;
          const target = ped.localWalk ? walking.heading(ped, tx, tz, top > 0) : Math.atan2(tx - pos.x, tz - pos.z);
          c.heading += angleDelta(c.heading, target) * Math.min(1, dt * (ped.speed > 0.2 ? 6 : 2));
          if (ped.speed > 0.03) {
            circ.x = pos.x + Math.sin(c.heading) * ped.speed * dt; circ.z = pos.z + Math.cos(c.heading) * ped.speed * dt;
            if (G.time.t < ped.ghost) { /* squeezing past a car that stopped across the way */ }
            else if (ped.localWalk || running || (ped.tier < 4 && (frame + k) % (ped.tier * 3) === 0)) {   // (beyond 100 m nobody is tested against the street furniture)
              const hit = G.collision.resolveCircle(circ, 0.33, { y: pos.y, height: 1.8 });
              // A delayed route may arrive after the walker reaches the obstacle.
              // Allow time to turn and slide along it before requesting a new path.
              if (ped.route) {
                ped.route.contact = hit.hit ? ped.route.contact + dt : 0;
                if (ped.route.contact > .75) { ped.route = null; ped.nextRoute = 0; }
              }
              if (hit.hit && hit.tag === 'vehicle' && (ped.localWalk ? G.surfaceAt(pos.x, pos.z) === 'road' : inRoad(pos.x, pos.z))) {
                ped.blocked += running || ped.localWalk ? dt : 3 * dt;
                if (ped.blocked > 0.9) { ped.blocked = 0; ped.ghost = G.time.t + 2.5; }
              } else ped.blocked = 0;
            }
            if (onFoot) { const dx = circ.x - pl.pos.x, dz = circ.z - pl.pos.z, d2 = dx * dx + dz * dz; if (d2 < 0.72 && d2 > 1e-4) { const d = Math.sqrt(d2), p = (0.85 - d) / d; if (pl.speed > 2.2) brains?.bumped(ped); circ.x += dx * p; circ.z += dz * p; } }
            pos.x = circ.x; pos.z = circ.z;
            pos.y += (groundY(pos.x, pos.z) - pos.y) * Math.min(1, dt * 15);
          }
          c.setMotion({ speed: ped.speed, strafe: 0, aiming: false, pitch: 0 });
        }
        // run over?
        for (let i = 0; i < fast.length; i++) {
          const v = fast[i], ddx = pos.x - v.pos.x, ddz = pos.z - v.pos.z;
          if (ddx * ddx + ddz * ddz > (brains ? 400 : 16)) continue;
          const sh = Math.sin(v.heading), ch = Math.cos(v.heading), fwd = ddx * sh + ddz * ch, side = ddx * ch - ddz * sh, way = Math.sign(v.speed) || 1;
          if (brains && fwd * way > 0 && Math.abs(side) < v.dims.width / 2 + 0.9 && fwd * way < v.dims.length / 2 + 1.4 * Math.abs(v.speed)) brains.carComing(ped, v, side, fwd * way / Math.abs(v.speed));
          if (Math.abs(fwd) < v.dims.length / 2 + 0.2 && Math.abs(side) < v.dims.width / 2 + 0.2) { ped.damage(100, v); G.audio?.play('crash_light', { pos }); break; }
        }
      }
    },
  };
}
