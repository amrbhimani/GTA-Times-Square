// Dismounted officers can leave the kerb. Use a short road-enabled mesh
// for obstructions and follow sidewalk corners around larger buildings.
const dist = (a,b) => Math.hypot(a.x-b.x,a.z-b.z);
export function makePursuit(G, graph, roads) {
  const queue = new Set();
  function clear(o) {
    queue.delete(o);
    o.chase = null;
  }
  function visible(a,b) {
    return G.collision.lineOfSight({x:a.x,y:G.groundY(a.x,a.z)+1,z:a.z},
      {x:b.x,y:G.groundY(b.x,b.z)+1,z:b.z});
  }
  function viaCorner(pos,goal) {
    // The pavement graph covers the authored district. Past it, follow the roads.
    const island = G.level.island;
    if (roads && island && !island.core(pos.x,pos.z)) return roads.aim(pos,goal,12);
    if (!graph) return;
    // Only when a long approach is occluded. Joining the nearest visible
    // pavement prevents choosing a corner on the other side of a wall.
    function join(p) {
      const near = graph.nodes.filter(n => dist(n,p)<75).sort((a,b)=>dist(a,p)-dist(b,p));
      return near.slice(0,8).find(n => visible(p,n)) || graph.nearest(p);
    }
    const from = join(pos), to = join(goal);
    const path = graph.route(from,to);
    if (!path.length) return from && dist(pos,from)>2 ? from : null;
    if (dist(pos,from)>2 && !visible(pos,path[0].to)) return from;
    return path[0].to;
  }

  function aim(o,goal,seen) {
    const now = G.time.t, pos = o.char.pos;
    let c = o.chase;
    if (!c || c.seen !== seen || dist(c.goal,goal)>3) {
      c = o.chase = {goal:{x:goal.x,z:goal.z}, seen, next:0, points:[], index:0};
    }
    if (now >= c.next) {
      c.next = now+.6;
      c.goal.x = goal.x;
      c.goal.z = goal.z;
      c.via = (dist(pos,goal)>10 || c.blocked) && !visible(pos,goal) ? viaCorner(pos,goal) : null;
      queue.add(o);
    }
    while (c.index < c.points.length && dist(pos,c.points[c.index]) < .65) c.index++;
    if (c.via && dist(pos,c.via)<1) { c.via=null; c.next=0; }
    return (now < c.until && c.points[c.index]) || c.via || goal;
  }

  function take() {
    for (const o of queue) {
      queue.delete(o);
      const chase = o.chase;
      if (!o.alive || !chase) continue;
      const {x,y,z} = o.char.pos, start={x,y,z};
      const target = chase.via || chase.goal;
      const d = dist(start,target);
      if (d < .65) continue;
      const scale = Math.min(1,10/d);
      const end = {x:x+(target.x-x)*scale,z:z+(target.z-z)*scale};
      end.y = G.groundY(end.x,end.z);
      return {start,end,officer:o,chase};
    }
  }

  function receive({officer:o,chase,start}, path) {
    if (!o.alive || o.chase !== chase || dist(start,o.char.pos)>1.5) return false;
    if (path.length<2) {
      chase.blocked = true;
      chase.points = [];
      return false;
    }
    if (!chase.via) chase.blocked = false;
    chase.points=path;
    chase.index=1;
    chase.until=G.time.t+2.5;
    return true;
  }
  return {aim,take,receive,clear};
}
