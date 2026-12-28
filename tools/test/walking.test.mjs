import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { makeCollision } from '../../src/core/collision.js';
import { makeGround } from '../../src/core/ground.js';
import { parseTerrain } from '../../src/core/terrain.js';
import { makeRng, makeEvents } from '../../src/core/util.js';
import { level, surfaceAt, groundY } from '../../src/data/city.js';
import { makePeds } from '../../src/game/peds.js';
import { makePolice } from '../../src/game/police.js';
import { makeWanted } from '../../src/game/wanted.js';
import { makePlaceholderCharacters } from '../../src/game/placeholders.js';
import { createPlanner } from '../../src/game/walking/recast.js';
import { snapshot } from '../../src/game/walking/patch.js';
import { makeWalking } from '../../src/game/walking/index.js';

const bounds = { minX:-300, maxX:300, minZ:-100, maxZ:100 };
function flat() {
  return { collision:makeCollision(), groundY:()=>0, gradeY:()=>0, surfaceAt:()=>'sidewalk',
    level:{streets:[], playable:bounds}, camera:new THREE.PerspectiveCamera(), time:{t:0} };
}
const point = (x,z=0,y=0) => ({x,y,z});

test('Recast takes a sidewalk detour, invalidates moved obstacles and refuses a shortcut across traffic', async t => {
  const G = flat(), planner = await createPlanner();
  t.after(()=>planner.dispose());
  const start = point(-4), end = point(5);
  const route = () => planner.plan({patch:snapshot(G,start), start, end});
  const car = G.collision.addBox({ minX:-2,maxX:2,minZ:-1,maxZ:1,y1:1.5,tag:'vehicle' });
  G.level.streets.push({axis:'x',c:-4,half:2,from:-50,to:50});
  const detour = route();
  assert.ok(detour.path.some(p=>p.z>1.33));
  assert.equal(route().rebuilt,false);
  G.collision.remove(car);
  G.collision.addBox({ minX:-2,maxX:2,minZ:-1,maxZ:1,y0:4,y1:6 });
  const free = route();
  assert.ok(free.rebuilt);
  assert.equal(free.path.length,2);
  G.collision.addBox({ minX:-1,maxX:1,minZ:-10,maxZ:25 });
  assert.deepEqual(route().path,[]);
  for (let i=0; i<16; i++) {
    const a = point(8*i,6);
    const result = planner.plan({patch:snapshot(G,a), start:a, end:point(a.x+4,6)});
    assert.ok(result.cached<=12);
  }
});

test('a diagonal Broadway plaza on the survey grade has a route around a pole', async t => {
  const read = file => readFileSync(new URL('../../public/assets/world/terrain/'+file, import.meta.url));
  const h = JSON.parse(read('midtown_west.json'));
  const G = { ...makeGround(level,parseTerrain(h,read(h.bin)),surfaceAt,groundY), collision:makeCollision() };
  const planner = await createPlanner();
  t.after(()=>planner.dispose());
  const line = level.peds.lines.find(l=>l.k);
  const at = z => {
    const x = line.lat + line.k*(z-line.s0);
    assert.equal(surfaceAt(x,z),'sidewalk');
    return point(x,z,G.groundY(x,z));
  };
  const start = at(line.min+12), end = at(start.z+8), pole = at(start.z+4);
  G.collision.addCircle({...pole,r:.35,y0:pole.y,y1:pole.y+2});
  const { path } = planner.plan({ patch:snapshot(G,start), start, end });
  assert.ok(path.length>2);
  for (const p of path) {
    assert.ok(Math.abs(p.y - G.groundY(p.x,p.z)) < .4);
    assert.equal(surfaceAt(p.x,p.z),'sidewalk');
  }
});

// (brains '0': these tests are about the walking. What people make of a gunshot is brain.test.mjs and the last test here)
function simulation(worker, brains = '0') {
  const G = flat();
  Object.assign(G, { params:{walknav:'1',brains}, events:makeEvents(), scene:new THREE.Scene(), vehicles:{list:[]},
    street:{signals:[{x:10,z:-6,walkEW:0}]} });
  Object.assign(G.level, { spawn:{player:point(50)}, store:{door:point(80)}, streets:[
    {axis:'x', c:-6, half:3, sidewalk:5, from:-300,to:300},
    {axis:'z', c:10, half:2, sidewalk:5, from:-100,to:100}],
    peds:{lines:[{axis:'x',lat:0,at:-6,min:-20,max:30,w:0}],walkers:[[0,-5,1]],standers:[]} });
  G.surfaceAt = (x,z) => Math.abs(x-10)<=2 || Math.abs(z+6)<=3 ? 'road' : 'sidewalk';
  G.characters = makePlaceholderCharacters(G);
  const world = {rng:makeRng(1),player:{mode:'foot',pos:point(50),speed:0,yaw:0,alive:true,damage(n){ this.hurt=(this.hurt||0)+n; }},register(){},
    hud:{lines:[],say(who,line){ this.lines.push(line); }},mission:{phase:'roam',live:true},
    wanted:{level:0,lastKnown:{},atLeast(n){ this.level=Math.max(this.level,n); }}};
  const api = makePeds(G,world,()=>worker);
  const ped = api.peds[0];
  function step() { G.time.t += 1/30; G.collision.tick(); api.update(1/30); }
  return {G,api,ped,step,world};
}

test('actual walker clears a parked car, waits for WALK, then crosses', async t => {
  const planner = await createPlanner();
  t.after(()=>planner.dispose());
  const {G,api,ped,step} = simulation({postMessage(data){ this.onmessage({data:planner.plan(data)}); }});
  G.collision.addBox({minX:-2,maxX:2,minZ:-1,maxZ:1,tag:'vehicle'});
  const pos = ped.char.pos;
  for (let i=0;i<480;i++) {
    step();
    if (Math.abs(pos.x)<2) assert.ok(pos.z >= 1.32 || pos.z <= -1.32);
    assert.ok(pos.x<8 && pos.z>-3);
  }
  assert.ok(api.walking.stats.detours>0);
  assert.ok(pos.x>5 && ped.speed<.05,'waiting at signal: '+pos.x);
  G.street.signals[0].walkEW = 1;
  for (let i=0;i<180;i++) step();
  assert.ok(pos.x>12);
});

test('late worker replies cannot redirect a fleeing pedestrian, distant agents issue no queries', () => {
  const worker = {postMessage(){}};
  const {G,api,ped,step} = simulation(worker);
  step();
  G.events.emit('shot',{pos:point(1)});
  worker.onmessage({data:{path:[point(-5),point(4)],cached:1}});
  assert.equal(ped.state,'flee');
  assert.equal(ped.dir,-1);
  assert.ok(!ped.route);
  G.camera.position.x=200;
  for(let i=0;i<120;i++)step();
  assert.equal(api.walking.stats.requests,1);
});

test('nearby head-on walkers turn away from one another', () => {
  const G = flat();
  const peds = [0,1].map(i=>({char:{pos:point(0,i),heading:i*Math.PI},alive:true,speed:1,state:'walk'}));
  const nav = makeWalking(G,peds);
  nav.update();
  assert.ok(peds[0].veer>0 && peds[1].veer>0);
});

test('a fully eroded strip leaves other patches operational', async t => {
  const G = flat(), planner = await createPlanner();
  t.after(()=>planner.dispose());
  const start = point(-3), end = point(4);
  const route = () => planner.plan({patch:snapshot(G,start),start,end});
  G.collision.addBox({minX:-20,maxX:20,minZ:-20,maxZ:-.4});
  const wall = G.collision.addBox({minX:-20,maxX:20,minZ:.4,maxZ:20});
  assert.deepEqual(route().path,[]);
  G.collision.remove(wall);
  assert.equal(route().path.length,2);
});

test('a walker already touching a parked car can turn away after the worker warms up', async t => {
  const planner = await createPlanner();
  t.after(()=>planner.dispose());
  let release;
  const worker = {postMessage(data) {
    const reply = () => this.onmessage({data:planner.plan(data)});
    if (!release) release = reply;
    else reply();
  }};
  const {G,ped,step} = simulation(worker);
  G.collision.addBox({minX:-2,maxX:2,minZ:-1,maxZ:1,tag:'vehicle'});
  for(let i=0;i<90;i++)step();
  assert.ok(Math.abs(ped.char.pos.x+2.33)<.01);
  release();
  for(let i=0;i<220;i++)step();
  assert.ok(ped.char.pos.x>2.33,'stuck at '+ped.char.pos.x);
});

test('Midtown footways link Broadway, the northern streets, terminal and Hudson without entering lots or water', () => {
  const G = flat();
  Object.assign(G,{level, surfaceAt, params:{walknav:'1',peds:0}, events:makeEvents(), characters:{}});
  const {walking:{graph:g}} = makePeds(G,{rng:makeRng(1)});
  const sights = [point(-1338,33),point(-286,217),point(-32,-113),point(286,level.playable.minZ+28)];
  for (let i=1; i<sights.length; i++) {
    const from = g.nearest(sights[i-1]), to = g.nearest(sights[i]);
    assert.equal(g.route(from,to).at(-1)?.to,to);
  }
  assert.ok(g.nodes.some(n=>n.edges.some(e=>e.line.k)));
  const seen = new Set([g.nodes[0]]);
  for (const n of seen) for (const {to,line} of n.edges) {
    seen.add(to);
    if (to[line.axis]<=n[line.axis]) continue;
    const length = Math.ceil(Math.hypot(to.x-n.x,to.z-n.z));
    for(let i=0;i<=length;i++){
      const x=n.x+(to.x-n.x)*i/length, z=n.z+(to.z-n.z)*i/length;
      const s = surfaceAt(x,z);
      assert.ok(s!=='lot' && s!=='water',s+' at '+x+','+z);
      if (s==='road') assert.ok(line.cross.some(c=>Math.abs(c.at-(line.axis==='x'?x:z))<=c.half+.01));
    }
  }
  assert.equal(seen.size,g.nodes.length);
});

test('a group turns onto a new pavement together, obeys the next crossing and drops the trip on panic', () => {
  const G=flat();
  const signal={x:0,z:60,walkNS:0};
  Object.assign(G,{params:{walknav:'1',brains:'0'}, events:makeEvents(), scene:new THREE.Scene(), vehicles:{list:[]}, street:{signals:[signal]}});
  G.camera.position.x=150; // low-cost distant movement, no Recast worker required
  G.level = {...G.level,spawn:{player:point(90)}, store:{door:point(100)}, intersections:[signal],
    streets:[{axis:'z',c:0,half:3,sidewalk:4,from:-100,to:100},
      ...[0,60].map(c=>({axis:'x',c,half:3,sidewalk:4,from:-250,to:250}))],
    peds:{lines:[{axis:'x',lat:5,at:0,min:-200,max:200,w:1}],walkers:[],standers:[],groups:[[0,-10,1,2]]}};
  G.characters = makePlaceholderCharacters(G);
  const world={rng:makeRng(1),player:{mode:'foot',pos:point(90)},register(){}};
  const api=makePeds(G,world), [a,b]=api.peds;
  const tick=()=>{G.time.t+=.1; api.update(.1)};
  tick();
  assert.equal(a.trip.legs,b.trip.legs);
  // Select the far kerb on this route to exercise both the turn and the signal.
  const g=api.walking.graph, start=a.trip.legs[0];
  const legs=[start,...g.route(start.to,g.nearest(point(-5,65)))];
  for (const p of [a,b]) p.trip={legs,index:0};
  for(let i=0;i<670;i++)tick();
  for(const p of [a,b]) {
    assert.equal(p.line.axis,'z');
    assert.ok(p.waiting && p.char.pos.z>53 && p.char.pos.z<57);
  }
  assert.equal(b.lead,a);
  signal.walkNS=1;
  for(let i=0;i<65;i++)tick();
  assert.ok(a.char.pos.z>60 && b.char.pos.z>60);
  G.events.emit('shot',{pos:point(-5,52)});
  assert.equal(a.state,'flee');
  assert.equal(a.trip,null);
  assert.equal(b.lead,null);
});

test('pedestrians queue behind a stopped walker and resume when space opens up', () => {
  const G=flat();
  const peds=[0,.8].map(z=>({char:{pos:point(0,z),heading:0},alive:true,speed:z?0:1,state:'walk',waiting:!!z}));
  const nav=makeWalking(G,peds);
  nav.update();
  assert.equal(peds[0].paceLimit,0);
  assert.equal(peds[0].veer,0);
  peds[1].char.pos.z=3;
  G.time.t+=.2;
  nav.update();
  assert.ok(peds[0].paceLimit>1);
});

test('a nearby siren and approaching traffic hold a green crossing, a distant siren does not', () => {
  const {G,ped,step} = simulation({postMessage(){}});
  G.street.signals[0].walkEW=1;
  const cruiser={pos:point(10,20),speed:0,isPolice:true,lightState:{siren:true}};
  G.vehicles.list.push(cruiser);
  for(let i=0;i<320;i++)step();
  assert.ok(ped.waiting && ped.char.pos.x<8);
  cruiser.pos.z=90;
  const taxi={pos:point(10,-13),speed:9,heading:0};
  G.vehicles.list.push(taxi);
  for(let i=0;i<30;i++)step();
  assert.ok(ped.waiting);
  taxi.heading=Math.PI;
  for(let i=0;i<190;i++)step();
  assert.ok(ped.char.pos.x>12);
});

function pursuitScene(worker) {
  const G=flat();
  Object.assign(G,{events:makeEvents(), scene:new THREE.Scene(),vehicles:{list:[]}});
  G.characters=makePlaceholderCharacters(G);
  const walking=makeWalking(G,[],null,()=>worker);
  const player={alive:true,mode:'foot',pos:point(4),lastShot:-100};
  const world={rng:makeRng(2),player,peds:{walking},mission:{live:false,fail(reason){this.failed=reason}}};
  const wanted=world.wanted=makeWanted(G,world);
  wanted.set(1);
  const police=makePolice(G,world);
  const o={alive:true,unit:{},char:G.characters.spawn('cop',{x:-4,z:0,heading:Math.PI/2}),speed:0,arrestT:0};
  police.officers.push(o);
  function tick(){
    G.time.t+=1/30;
    G.collision.tick();
    walking.update();
    police.update(1/30);
    wanted.update(1/30,police.eyes());
  }
  return {G,world,walking,player,wanted,o,tick};
}

test('an officer routes from the road around a wall to the last sighting and reacquires the player',async t=>{
  const planner=await createPlanner();
  t.after(()=>planner.dispose());
  const {G,walking,player,wanted,o,tick}=pursuitScene({postMessage(data){
    assert.ok(data.patch.pursuit);
    this.onmessage({data:planner.plan(data)});
  }});
  G.level.streets.push({axis:'z',c:-4,half:2,from:-100,to:100});
  G.collision.addBox({minX:-1,maxX:1,minZ:-2,maxZ:2,y1:4});
  player.pos.x=5;
  tick();
  assert.ok(!wanted.seen);
  assert.equal(o.chase.goal.x,4);
  let passed=false;
  for(let i=0;i<150;i++) {
    tick();
    if (Math.abs(o.char.pos.x)<1) {
      assert.ok(Math.abs(o.char.pos.z)>=2.34);
      passed=true;
    }
  }
  assert.ok(passed && wanted.seen && o.char.pos.x>2.5,JSON.stringify(o.char.pos));
  assert.ok(walking.stats.policePaths>0);
  assert.ok(walking.stats.requests<=20*G.time.t);
});

test('a wall prevents proximity detection and arrest, and stale police paths are discarded',()=>{
  const worker={postMessage(){}};
  const {G,player,wanted,world,o,tick}=pursuitScene(worker);
  o.char.pos.x=-.8;
  player.pos.x=.8;
  G.collision.addBox({minX:-.1,maxX:.1,minZ:-5,maxZ:5,y1:4});
  for(let i=0;i<60;i++)tick();
  assert.ok(!wanted.seen && !world.mission.failed);
  wanted.lastKnown.x=-6;
  tick();
  worker.onmessage({data:{path:[point(-.5),point(4)],cached:1}});
  assert.equal(o.chase.points.length,0);
});

test('a distant walker completes a trip from the Hudson to Seventh Avenue without local mesh requests',()=>{
  const G=flat();
  const esplanade=level.peds.lines.findIndex(l=>l.park);
  Object.assign(G,{surfaceAt,level:{...level,cameos:[],peds:{...level.peds,walkers:[[esplanade,20,1]],standers:[],groups:[],pool:[]}},
    params:{walknav:'1'},events:makeEvents(),scene:new THREE.Scene(),vehicles:{list:[]}});
  G.camera.position.z=400;
  G.characters=makePlaceholderCharacters(G);
  const world={rng:makeRng(1),player:{mode:'foot',pos:point(300)},register(){}};
  const api=makePeds(G,world), p=api.peds[0], g=api.walking.graph;
  const tick=()=>{G.time.t+=.1;api.update(.1)};
  tick();
  const start=p.trip.legs[0], goal=g.nearest(point(12,-285));
  p.trip={legs:[start,...g.route(start.to,goal)],index:0};
  const pos=p.char.pos;
  for(let i=0;i<18000 && p.trip;i++){
    tick();
    if(i%5===0) assert.ok(!['water','lot'].includes(surfaceAt(pos.x,pos.z)),JSON.stringify(pos));
  }
  assert.equal(api.walking.stats.arrivals,1);
  assert.ok(Math.hypot(goal.x-pos.x,goal.z-pos.z)<2);
  assert.equal(api.walking.stats.requests,0);
});

test('somebody with a brain runs from a shot, away from it, and is back on their way when it has been quiet', () => {
  const {G,ped,step} = simulation({postMessage(){}},'1');
  step(); Object.assign(ped.mind.traits,{bold:.6,curious:.2,civic:.1,patient:.5});
  const at=ped.char.pos.x+4, before=ped.char.pos.x;
  G.events.emit('shot',{pos:point(at),by:'player'});
  for(let i=0;i<20;i++)step();
  assert.equal(ped.state,'flee');
  for(let i=0;i<60;i++)step();
  assert.ok(ped.char.pos.x<before-4,'ran to '+ped.char.pos.x);
  for(let i=0;i<30*50;i++)step();
  assert.equal(ped.state,'walk'); assert.equal(ped.mind.goal,'go'); assert.ok(ped.line);
});

test('a bold and angry person hits back, once within reach, and gives up when the player is gone', () => {
  const {G,ped,step,world} = simulation({postMessage(){}},'1'), pl=world.player;
  step(); Object.assign(ped.mind.traits,{bold:.95,temper:.95});
  Object.assign(pl.pos,point(ped.char.pos.x+2,ped.char.pos.z));
  ped.damage(10,pl);
  let fought=false; for(let i=0;i<150;i++){step(); fought||=ped.mind.goal==='fight';}
  assert.ok(fought); assert.ok(pl.hurt>0,'the player was hit'); assert.ok(world.hud.lines.length>0);
  Object.assign(pl.pos,point(500,500));
  for(let i=0;i<30*30;i++)step();
  assert.equal(ped.mind.goal,'go'); assert.equal(ped.state,'walk');
});

test('a witness who rings the police is heard: the player is wanted', () => {
  const {ped,step,world,api} = simulation({postMessage(){}},'1');
  step(); Object.assign(ped.mind.traits,{civic:1,curious:.1,bold:.6}); ped.char.carrySide=0;
  const p=ped.char.pos, dir=ped.char.heading; Object.assign(world.player.pos,point(p.x+Math.sin(dir)*13,p.z+Math.cos(dir)*13));
  api.brains.happen('blow',world.player.pos,{crime:true});
  for(let i=0;i<60;i++)step();
  assert.equal(ped.mind.goal,'report'); assert.equal(world.wanted.level,0,'not before the call is through');
  for(let i=0;i<150;i++)step();
  assert.equal(world.wanted.level,1);
});
