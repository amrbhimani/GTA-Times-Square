import { makePursuit } from './pursuit.js';
import { turnDistance } from './city.js';
import { snapshot } from './patch.js';

// Keep distant walkers on the pavement graph. Nearby walkers use
// short Detour corridors; a segment ends before a crosswalk or a turn-around.
const RANGE = 40, LOOK = 9, REQUESTS_PER_SECOND = 20;
const distance2 = (a,b) => (a.x - b.x) ** 2 + (a.z - b.z) ** 2;
const pavement = (G,x,z) => {
  const s = G.surfaceAt(x,z);
  return s === 'sidewalk' || s === 'alley';
};

function walkGoal(G, p, latAt) {
  const L = p.line, pos = p.char.pos, ax = L.axis === 'x', s = ax ? pos.x : pos.z;
  if (!pavement(G, pos.x, pos.z)) return null;
  let ahead = Math.min(LOOK, turnDistance(p), p.dir > 0 ? L.max - s : s - L.min);
  for (const cr of L.cross) {
    const d = (cr.at - s) * p.dir;
    if (Math.abs(d) <= cr.half + .6) return null;
    if (d > 0) ahead = Math.min(ahead, d - cr.half - 1);
  }
  if (ahead < 2) return null;
  const next = s + ahead * p.dir;
  // Rejoin the group's own lane on the far side of the obstruction.
  const lat = latAt(L, next) + p.off;
  const x = ax ? next : lat, z = ax ? lat : next;
  if (!pavement(G,x,z)) return null;
  return { x, y:G.groundY(x,z), z };
}

// Short-range separation is independent of pathfinding. Refresh a grid ten
// times a second; neighbours approaching head-on both keep right. Do not
// push anyone out of their queue, through a wall or into a parallel road.
function avoid(G, nearby) {
  const cells = new Map(), size = 2;
  const key = (x,z) => x + ',' + z;
  for (const p of nearby) {
    const a = p.char.pos, id = key(Math.floor(a.x/size),Math.floor(a.z/size));
    if (!cells.has(id)) cells.set(id, []);
    cells.get(id).push(p);
  }
  for (const p of nearby) {
    p.veer = 0;
    p.paceLimit = Infinity;
    if (p.state === 'stand' || p.state === 'act') continue;
    const a = p.char.pos, fx = Math.sin(p.char.heading), fz = Math.cos(p.char.heading);
    const ix = Math.floor(a.x/size), iz = Math.floor(a.z/size);
    for (let x = ix-1; x <= ix+1; x++) for (let z = iz-1; z <= iz+1; z++) {
      const others = cells.get(key(x,z));
      if (!others) continue;
      for (const q of others) {
        if (q === p || q === p.lead || q.lead === p) continue;
        const b = q.char.pos, dx = b.x - a.x, dz = b.z - a.z;
        const forward = dx*fx + dz*fz, side = dz*fx - dx*fz;
        if (forward <= 0 || forward > 1.75 || Math.abs(side) >= .78 || Math.abs(a.y-b.y) > 1) continue;
        // Match the pace of the person directly ahead. Leave a body
        // length at red lights, then let the queue start from the front.
        if (q.state === 'walk' && Math.abs(side)<.54 &&
            Math.cos(p.char.heading-q.char.heading)>.65) {
          const pace = Math.max(0, q.speed+(forward-.95)*1.8);
          p.paceLimit = Math.min(p.paceLimit, pace);
          if (q.waiting || q.speed<.3) continue;
        }
        const sign = side > .10 ? -1 : 1;
        p.veer += sign * (.78 - Math.abs(side)) * (1.75 - forward);
      }
    }
    p.veer = Math.max(-.6, Math.min(.6, p.veer));
    if (p.veer && (!pavement(G,a.x,a.z) || !pavement(G,a.x - fz*p.veer,a.z + fx*p.veer))) p.veer = 0;
  }
}

export function makeWalking(G, peds, latAt, createWorker = () =>
  new Worker(new URL('./worker.js', import.meta.url), { type: 'module' }), graph, roads) {
  const pursuit = makePursuit(G,graph,roads);
  let lastWasOfficer = false;
  const stats = { trips:0, turns:0, arrivals:0, policeRequests:0, policePaths:0, requests:0, paths:0, detours:0, built:0, cached:0, nearby:0, failed:false };
  let worker, pending, cursor = 0, refresh = 0, next = 0;
  const nearby = [];
  function fail(error) {
    stats.failed = true;
    worker?.terminate();
    pending = null;
    console.warn('[walk] Recast unavailable, retaining authored paths:', error);
  }
  function receive({data}) {
    if (data.error) return fail(data.error);
    if (!pending) return;
    const job = pending;
    const { ped, line, dir, state, start } = job;
    pending = null;
    stats.cached = data.cached;
    if (data.rebuilt) stats.built++;
    if (job.officer) {
      if (pursuit.receive(job,data.path)) stats.policePaths++;
      return;
    }
    if (!ped.alive || ped.line !== line || ped.dir !== dir || ped.state !== state ||
        !ped.localWalk || distance2(G.camera.position,ped.char.pos) >= RANGE*RANGE || distance2(start,ped.char.pos) > 1) return;
    if (data.path.length < 2) {
      ped.route = null;
      return;
    }
    stats.paths++;
    if (data.path.length > 2) stats.detours++;
    ped.route = { points:data.path, index:1, dir, line, state, contact:0, until:G.time.t + (state === 'flee' ? 3 : 9) };
  }
  function send(job) {
    lastWasOfficer = !!job.officer;
    try {
      const {start,end} = job;
      const patch = snapshot(G,start,lastWasOfficer);
      if (!worker) {
        worker = createWorker();
        worker.onmessage = receive;
        worker.onerror = event => fail(event.message);
        worker.onmessageerror = () => fail('Cannot read the worker response');
      }
      pending = job;
      worker.postMessage({patch,start,end}, [patch.heights.buffer]);
      stats.requests++;
      if (lastWasOfficer) stats.policeRequests++;
    } catch (e) { fail(e); }
  }
  function update() {
    const now = G.time.t;
    if (now >= refresh) {
      refresh = now + .1;
      nearby.length = 0;
      for (const p of peds) {
        p.localWalk = p.alive && distance2(G.camera.position, p.char.pos) < RANGE*RANGE;
        if (p.localWalk) nearby.push(p);
        else { p.route = null; p.veer = 0; }
      }
      stats.nearby = nearby.length;
      avoid(G, nearby);
    }
    if (pending || stats.failed || now < next) return;
    next = now + 1/REQUESTS_PER_SECOND;
    // Alternate when both queues have work, sharing one worker and limit.
    const urgent = !lastWasOfficer && pursuit.take();
    if (urgent) return send(urgent);
    for (let i = 0; i < nearby.length; i++) {
      cursor %= nearby.length;
      const ped = nearby[cursor++];
      if (!ped.alive || !ped.line || ped.state === 'stand' || ped.state === 'act' || ped.speed < .1 || now < ped.nextRoute) continue;
      if (distance2(G.camera.position, ped.char.pos) >= RANGE*RANGE) continue;
      if (ped.route && ped.route.until > now && ped.route.index < ped.route.points.length) continue;
      ped.nextRoute = now + .75;
      const end = walkGoal(G,ped,latAt);
      if (!end) continue;
      const {x,y,z} = ped.char.pos, start = {x,y,z};
      return send({ped, line:ped.line, dir:ped.dir, state:ped.state, start, end});
    }
    const job = pursuit.take();
    if (job) send(job);
  }
  function heading(p, tx, tz, moving) {
    const r = p.route, pos = p.char.pos;
    if (r) {
      if (r.line !== p.line || r.dir !== p.dir || r.state !== p.state || r.until < G.time.t) p.route = null;
      else {
        while (r.index < r.points.length && distance2(pos, r.points[r.index]) < .14) r.index++;
        const point = r.points[r.index];
        if (!point) p.route = null;
        else { tx = point.x; tz = point.z; }
      }
    }
    return Math.atan2(tx-pos.x,tz-pos.z) - (moving && p.veer ? p.veer : 0);
  }
  return { stats, update, heading, pursuit, graph };
}
