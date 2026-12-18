import assert from 'node:assert/strict';
import test from 'node:test';
import { featureIndex, streetGraph } from '../lib/streets.mjs';
import { gridExtension } from '../lib/grid.mjs';

function segment(id, name, points, flow='forward', level=0) {
  const xs=points.map(p=>p[0]), zs=points.map(p=>p[1]);
  return { id, name, lines:[points], flow, level:{from:level,to:level}, type:'street',
    widthM:10, travelLanes:1, parkingLanes:2,
    bbox:[Math.min(...xs),Math.min(...zs),Math.max(...xs),Math.max(...zs)] };
}

test('a feature crossing several tiles is found once, including across zero', () => {
  const s = segment(1,'Canal', [[-610,12],[410,33]]);
  const query = featureIndex([{streets:[s]}], 'streets', 256);
  assert.deepEqual(query({minX:325,maxX:350,minZ:0,maxZ:40}), [s]);
  assert.deepEqual(query({minX:-500,maxX:355,minZ:0,maxZ:40}), [s]);
  assert.deepEqual(query({minX:-100,maxX:200,minZ:34,maxZ:40}), []);
});

test('street graph preserves bends, direction, branches and grade separation', () => {
  const roads = [
    segment(5,'A',[[-20,1],[5,1],[8,6]],'backward'),
    segment(6,'B',[[8,6],[17,9]],'both'),
    segment(7,'C',[[8,6],[8,22]]),
    segment(8,'D',[[8,6],[8,-22]],'forward',4),
  ];
  const {nodes,edges} = streetGraph(roads);
  assert.deepEqual(nodes.get('8/6/0').outgoing,['5_0','6_0','7_0']);
  assert.deepEqual(nodes.get('8/6/4').outgoing,['8_0']);
  assert.equal(nodes.get('-20/1/0').outgoing.length,0);
  assert.equal(edges[0].points.length,3);
});

function strip(n) {
  const region={id:'fixture',bounds:{minX:0,maxX:240,minZ:-n*80-50},gridExtension:{edge:'north'}};
  const base=[{axis:'x',from:0,to:240,c:0,half:5,sidewalk:4,id:'w100'},
    ...[0,100,200].map(c=>({id:'av'+c,axis:'z',c,half:8,sidewalk:5,from:-50}))];
  const t={tile:{key:'0_0'},sources:{},streets:[],sidewalks:[],buildings:[],parks:[],trees:[]};
  for (let i=1;i<=n;i++) {
    const z=-80*i;
    t.streets.push(segment(i,'W '+(100+i)+' ST',[[0,z],[240,z]],i%2?'backward':'forward'));
    t.sidewalks.push({id:i,bbox:[0,z+5,240,z+9],polygons:[{
      outer:[[0,z+5],[240,z+5],[240,z+9],[0,z+9]],holes:[],
    }]});
  }
  return {region,base,tiles:[t],frameDef:{tileSize:256},frameHash:'test'};
}

test('additional rows need no new street names, junction tables or cell definitions', () => {
  const args=strip(12), g=gridExtension(args);
  assert.equal(g.streets.length,12);
  assert.equal(g.streets[0].name,'W 112th St');
  assert.equal(g.streets.at(-1).name,'W 101st St');
  assert.equal(g.blocks.length,39);
  assert.ok(g.cells.length>3);
  for (const b of g.blocks) assert.equal(g.cells.filter(c=>b.minX>=c.minX && b.maxX<=c.maxX &&
    b.minZ>=c.minZ && b.maxZ<=c.maxZ).length,1);
  args.tiles[0].streets.reverse();
  assert.deepEqual(gridExtension(args),g);
});

test('a gap in the survey cannot turn into a through street', () => {
  const args=strip(1);
  args.tiles[0].streets=[segment(1,'W 101 ST',[[0,-80],[100,-80]]),
    segment(2,'W 101 ST',[[130,-80],[240,-80]])];
  assert.throws(()=>gridExtension(args),/gap/);
  args.tiles[0].streets[1]=segment(2,'W 101 ST',[[100,-81],[240,-81]]);
  assert.throws(()=>gridExtension(args),/gap/);
});

test('large synthetic grid partitions 200 streets and 14 avenues into bounded cells', () => {
  const args = strip(200);
  const t = args.tiles[0];
  const east = 2800;
  args.region.bounds.maxX = east;
  args.base[0].to = east;
  args.base = [args.base[0], ...Array.from({length:14}, (_,i) =>
    ({...args.base[1],id:'avenue'+i,c:i*200}))];
  for (const s of t.streets) {
    s.lines[0][1][0] = east;
    s.bbox[2] = east;
    const z = s.bbox[1];
    for (let i=0; i<14; i++) {
      const x = i*200+20;
      const outer = [[x,z-40],[x+16,z-40],[x+16,z-15],[x,z-15]];
      t.buildings.push({id:t.buildings.length+1,kind:'building',heightM:30,
        bbox:[x,z-40,x+16,z-15],footprint:[{outer,holes:[]}]});
    }
  }
  for (const s of t.sidewalks) {
    s.bbox[2] = east;
    for (const p of s.polygons[0].outer) if (p[0] > 0) p[0] = east;
  }
  const g=gridExtension(args);
  assert.equal(g.streets.length,200);
  assert.equal(g.blocks.length,201*14);
  assert.equal(g.lots.length,200*14);
  assert.ok(g.cells.every(c=>c.maxZ-c.minZ<=args.frameDef.tileSize));
  assert.equal(new Set(g.cells.map(c=>c.id)).size,g.cells.length);
});
