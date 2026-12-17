// A centre line per pavement, connected at corners. Long trips cost one graph
// search per destination. Only the next few metres need collision geometry.
const along = (line, p) => p[line.axis];
const distance = (a,b) => Math.hypot(a.x-b.x, a.z-b.z);
const latAt = (l,s) => l.lat + (l.k || 0) * (s - (l.s0 || 0));

export function buildFootways(level, authored) {
  const nodes = [], lines = [], stops = new Map(), mapped = new Map();
  const bounds = level.playable;
  const park = authored.find(l => l.park);
  for (const s of level.streets) {
    const x = s.axis === 'x';
    const min = Math.max(x ? bounds.minX : bounds.minZ, s.from);
    const max = Math.min(x ? bounds.maxX : bounds.maxZ, s.to);
    const cross = level.streets.filter(t => t.axis !== s.axis && s.c >= t.from && s.c <= t.to &&
      t.c >= s.from && t.c <= s.to).map(t => ({
      at:t.c, half:t.half, x:x ? t.c : s.c, z:x ? s.c : t.c,
    }));
    for (const side of [-1,1]) {
      const w = s.sidewalk / 2;
      // The west ends of the cross streets meet the riverside highway
      // at a T. Continue their crossings to the esplanade on the far side.
      const west = x && park && s.from === park.at ? park.lat : min;
      lines.push({ axis:s.axis, at:s.c, lat:s.c + side*(s.half + w),
        w:Math.max(0,Math.min(1.4, w-.75)), min:west, max, cross });
    }
  }
  for (const l of authored) {
    if (l.stop !== undefined) continue; // short shop-front promenades
    if (l.park || l.k) { lines.push(l); mapped.set(l,l); continue; }
    const match = lines.find(s => s.axis === l.axis && s.at === l.at && Math.abs(s.lat-l.lat)<2);
    if (match) mapped.set(l,match);
  }
  for (const l of lines) stops.set(l,[]);
  for (const h of lines) if (h.axis === 'x') {
    for (const v of lines) if (v.axis === 'z') {
      const z = h.lat, x = latAt(v,z);
      if (x < h.min || x > h.max || z < v.min || z > v.max) continue;
      const corner = { x,z, edges:[] };
      nodes.push(corner);
      stops.get(h).push(corner);
      stops.get(v).push(corner);
    }
  }
  for (const [line,list] of stops) {
    list.sort((a,b) => along(line,a)-along(line,b));
    for (let i=1; i<list.length; i++) {
      const a = list[i-1], b = list[i], length = distance(a,b);
      const crossing = line.cross.some(c => c.at > along(line,a) && c.at < along(line,b));
      const cost = length + (crossing ? 8 : 0);
      a.edges.push({line,dir:1,to:b,cost});
      b.edges.push({line,dir:-1,to:a,cost});
    }
  }

  function nearest(p) {
    let best, d = Infinity;
    for (const n of nodes) {
      const d2 = (p.x-n.x)**2 + (p.z-n.z)**2;
      if (d2 < d) { best=n; d=d2; }
    }
    return best;
  }

  // A* on a few hundred corners. Penalise crossing a road when a route
  // along the same side of the street is available.
  function route(start, goal) {
    if (!start || !goal || start === goal) return [];
    const open = [start], cost = new Map([[start,0]]), prev = new Map();
    while (open.length) {
      let best=0, score=Infinity;
      for (let i=0; i<open.length; i++) {
        const f = cost.get(open[i]) + distance(open[i],goal);
        if (f < score) { best=i; score=f; }
      }
      const n = open.splice(best,1)[0];
      if (n === goal) {
        const path = [];
        for (let p=goal; p!==start;) {
          const step = prev.get(p);
          path.push(step.edge);
          p = step.from;
        }
        return path.reverse();
      }
      for (const edge of n.edges) {
        const d = cost.get(n) + edge.cost;
        if (d >= (cost.get(edge.to) ?? Infinity)) continue;
        prev.set(edge.to,{from:n,edge});
        cost.set(edge.to,d);
        if (!open.includes(edge.to)) open.push(edge.to);
      }
    }
    return [];
  }
  return { nodes, mapped, stops, nearest, route };
}

export function makeTrips(graph, peds, rng, stats) {
  let cursor=0;
  function assign(p) {
    const line = graph.mapped.get(p.line) || p.line, list = graph.stops.get(line);
    if (!list?.length) return;
    const s = along(line,p.char.pos);
    const start = p.dir > 0 ? list.find(n => along(line,n) >= s) : list.findLast(n => along(line,n) <= s);
    if (!start) return;
    // Most trips are local. Some people from the mobile pool travel
    // between districts. Return to the origin so plazas stay populated.
    const range = p.pool && rng()<.35 ? Infinity : 310;
    const candidates = graph.nodes.filter(n => {
      const d = distance(n,start);
      return d > 35 && d <= range && (along(line,n)-along(line,start))*p.dir >= -1;
    });
    const goal = candidates.length ? rng.pick(candidates) : null;
    const path = graph.route(start,goal);
    if (!path.length) return;
    const legs = [{line,dir:p.dir,to:start}, ...path];
    for (let i=path.length-1; i>=0; i--) {
      legs.push({line:path[i].line, dir:-path[i].dir, to:legs[i].to});
    }
    p.trip = {legs,index:0};
    p.line=line;
    p.route=null;
    p.nextRoute=0;
    stats.trips++;
  }

  function plan() {
    // Spread the opening crowd's searches across frames. Followers share
    // the same immutable legs but reach each turn at their own pace.
    for (let i=0; i<Math.min(12,peds.length); i++) {
      const p = peds[cursor++ % peds.length];
      if (!p.alive || p.state !== 'walk' || p.trip || !p.line || p.line.stop !== undefined) continue;
      if (p.lead) continue;
      assign(p);
      if (p.trip) return;
    }
  }

  function advance(p) {
    if (p.state !== 'walk') return;
    if (!p.trip && p.lead?.trip && p.lastLegs !== p.lead.trip.legs) {
      p.trip = {legs:p.lead.trip.legs, index:0};
      p.line = p.trip.legs[0].line;
      p.dir = p.trip.legs[0].dir;
      p.route = null;
    }
    const t = p.trip;
    if (!t) return;
    const leg = t.legs[t.index];
    if ((along(leg.line,leg.to)-along(leg.line,p.char.pos))*leg.dir > .35) return;
    const next = t.legs[++t.index];
    if (!next) {
      if (p.lead) p.lastLegs = t.legs;
      p.trip = null;
      p.dir = -leg.dir;
      p.route = null;
      stats.arrivals++;
      return;
    }
    if (next.line !== p.line || next.dir !== p.dir) {
      p.line = next.line;
      p.dir = next.dir;
      p.off = Math.max(-p.line.w,Math.min(p.line.w,p.off));
      p.route = null;
      p.nextRoute = 0;
      stats.turns++;
    }
  }
  return {plan,advance};
}

// Distance to the next turn, skipping intermediate corners on a straight road.
export function turnDistance(p) {
  const t = p.trip;
  if (!t) return Infinity;
  let i = t.index;
  while (t.legs[i+1]?.line === p.line && t.legs[i+1].dir === p.dir) i++;
  return (along(p.line,t.legs[i].to)-along(p.line,p.char.pos))*p.dir;
}
