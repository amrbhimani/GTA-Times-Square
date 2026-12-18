// Spatial index over canonical tiles. Whole features can extend far outside their owner tile.
// Keep the original curves and segment attributes here, independent of any district's renderer.
import { round } from './geo.mjs';
import { tileKey } from './frame.mjs';

export function featureIndex(tiles, layer, tileSize) {
  const bins = new Map();
  function visit([x0,z0,x1,z1], fn) {
    for (let i = Math.floor(x0 / tileSize); i <= Math.floor(x1 / tileSize); i++)
      for (let j = Math.floor(z0 / tileSize); j <= Math.floor(z1 / tileSize); j++) fn(tileKey(i, j));
  }
  const box = f => f.bbox ?? [...f.position, ...f.position];
  for (const t of tiles) for (const f of t[layer]) visit(box(f), key => {
    if (!bins.has(key)) bins.set(key, []);
    bins.get(key).push(f);
  });
  return ({minX, minZ, maxX, maxZ}) => {
    const result = new Set();
    visit([minX,minZ,maxX,maxZ], key => {
      for (const f of bins.get(key) ?? []) {
        const [x0,z0,x1,z1] = box(f);
        if (x0 < maxX && x1 >= minX && z0 < maxZ && z1 >= minZ) result.add(f);
      }
    });
    return [...result].sort((a,b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  };
}

// Only shared survey endpoints at the same elevation level connect. A bridge crossing a road
// in plan, a bend and a tile boundary must never introduce a turn.
export function streetGraph(records) {
  const nodes = new Map(), edges = [];
  function node([x,z], level) {
    const id = [x,z,level].join('/');
    if (!nodes.has(id)) nodes.set(id, { x, z, level, outgoing: [] });
    return id;
  }
  for (const s of records) {
    if (!['street','bridge','tunnel','highway','ramp'].includes(s.type)) continue;
    for (const [part, points] of s.lines.entries()) {
      const from = node(points[0], s.level.from), to = node(points.at(-1), s.level.to);
      const id = s.id + '_' + part;
      edges.push({ id, from, to, points, source: s });
      if (['forward','both'].includes(s.flow)) nodes.get(from).outgoing.push(id);
      if (['backward','both'].includes(s.flow)) nodes.get(to).outgoing.push(id);
    }
  }
  return { nodes, edges };
}

function median(values, label) {
  if (!values.length) throw new Error('No survey samples for ' + label);
  const a = values.sort((a,b) => a-b);
  return round((a[Math.floor((a.length-1)/2)] + a[Math.floor(a.length/2)]) / 2);
}

// Slice sidewalk polygons at mid-block. Pair crossings by parity, excluding islands and
// partial widths cut by a tile seam. The legacy road kit accepts one width per street.
function walkWidths(sidewalks, x, z, half) {
  const result = [];
  for (const f of sidewalks({minX:x, maxX:x+0.01, minZ:z-2*half, maxZ:z+2*half})) {
    for (const p of f.polygons) {
      const cuts = [];
      for (const ring of [p.outer,...p.holes]) for (let i=0; i<ring.length; i++) {
        const [a,b] = ring[i], [c,d] = ring[(i+1)%ring.length];
        if ((a <= x) !== (c <= x)) cuts.push(b+(x-a)*(d-b)/(c-a));
      }
      cuts.sort((a,b) => a-b);
      for (let i=1; i<cuts.length; i+=2) {
        const near = Math.min(Math.abs(cuts[i]-z), Math.abs(cuts[i-1]-z));
        if (Math.abs(near-half) < 1.5 && cuts[i]-cuts[i-1] >= 3) result.push(cuts[i]-cuts[i-1]);
      }
    }
  }
  return result;
}

const ordinal = n => n + (n%100 >= 11 && n%100 <= 13 ? 'th' : ['th','st','nd','rd'][n%10] ?? 'th');

// Adapter for an existing rectilinear grid. Only continuous numbered through streets can
// be represented as full rows. Preserve irregular roads in the graph for other adapters.
export function crossStreets(graph, sidewalks, bounds) {
  const groups = new Map();
  for (const e of graph.edges) {
    const s = e.source;
    if (s.level.from || s.level.to || !/^([WE]) (\d+) ST$/.test(s.name)) continue;
    if (!groups.has(s.name)) groups.set(s.name, []);
    groups.get(s.name).push(e);
  }
  const rows = [];
  for (const [name, edges] of groups) {
    const [side, num] = name.split(' ');
    const centres = [], widths = [], walks = [], lanes = [], parking = [], directions = new Set();
    const segments = [];
    for (const edge of edges) {
      const {points, source:s} = edge;
      const [x,z] = points[0], [u,v] = points.at(-1);
      if (Math.max(x,u) <= bounds.minX || Math.min(x,u) >= bounds.maxX) continue;
      segments.push(edge);
      centres.push(z,v);
      if (s.widthM > 0) {
        widths.push(s.widthM);
        walks.push(...walkWidths(sidewalks, (x+u)/2, (z+v)/2, s.widthM/2));
      }
      if (s.travelLanes > 0) lanes.push(s.travelLanes);
      if (s.parkingLanes != null) parking.push(s.parkingLanes);
      if (s.flow === 'forward' || s.flow === 'backward') directions.add(Math.sign(u-x)*(s.flow === 'forward' ? 1 : -1));
    }
    if (!centres.length) continue;
    const c = median(centres, name);
    if (c < bounds.minZ || c >= bounds.maxZ) continue;
    if (directions.size > 1 || segments.some(e => e.points.some(([,z]) => Math.abs(z-c)>3)))
      throw new Error(name+' is not a straight corridor with consistent flow');
    // A continuous x projection can still be two disconnected stubs. Follow the actual
    // directed CSCL endpoints, including short connectors and bridge sections.
    const edgesById = new Map(segments.map(e=>[e.id,e]));
    const endpoints = new Set(segments.flatMap(e=>[e.from,e.to]));
    function traversable(sign) {
      const pending = [...endpoints].filter(k=>sign>0 ? graph.nodes.get(k).x <= bounds.minX : graph.nodes.get(k).x >= bounds.maxX);
      const seen = new Set(pending);
      for (const id of pending) {
        const node = graph.nodes.get(id);
        if (sign>0 ? node.x >= bounds.maxX : node.x <= bounds.minX) return true;
        for (const key of node.outgoing) {
          const edge = edgesById.get(key);
          if (!edge) continue;
          const next = edge.from===id ? edge.to : edge.from;
          if (!seen.has(next)) { seen.add(next); pending.push(next); }
        }
      }
      return false;
    }
    const oneway = [...directions][0];
    if (!(oneway ? traversable(oneway) : traversable(1) && traversable(-1)))
      throw new Error(name+' has a gap in its traffic network, use a segmented road adapter');
    const half = median(widths, name+' width')/2, sidewalk = median(walks, name+' sidewalk');
    const count = Math.round(median(lanes, name+' lanes')), spaces = Math.round(median(parking, name+' parking'));
    // Lane centres and parked vehicle clearance are design choices within the surveyed width.
    if (!oneway && (count < 2 || count%2)) throw new Error(name+' has no usable traffic direction');
    const pitch = (2*half - spaces*2.2)/count;
    if (pitch < 2.4) throw new Error(name+' lane layout too narrow for vehicles');
    const offsets = Array.from({length: count}, (_,i) => round((i-(count-1)/2)*pitch));
    rows.push({ id:side.toLowerCase()+num, number:Number(num), name:side+' '+ordinal(Number(num))+' St',
      axis:'x', c, half, sidewalk, from:bounds.minX, to:bounds.maxX, lanes:offsets,
      parking:spaces ? [1.1-half,half-1.1].slice(0,spaces) : [], major:count>2, oneway,
      sourceIds:segments.map(e=>e.source.id) });
  }
  return rows.sort((a,b) => a.c-b.c);
}
