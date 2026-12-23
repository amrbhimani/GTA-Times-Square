import { parseTerrain } from '../../src/core/terrain.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import { expand, inside } from '../../src/data/manhattan.js';
import { level, surfaceAt, groundY } from '../../src/data/city.js';
import { islandLanes } from '../../src/game/island-lanes.js';
import { laneOffsets } from '../../src/world/island/survey-streets.js';
import { buildNav } from '../../src/game/nav.js';
import { makePolice } from '../../src/game/police.js';
import { makeCamCollide, CAM_R } from '../../src/game/camcol.js';
import { makeCollision } from '../../src/core/collision.js';
import { makeRng } from '../../src/core/util.js';

const data=JSON.parse(gunzipSync(readFileSync('public/assets/world/manhattan.bin')));
const path='public/assets/world/terrain/manhattan';
data.terrain=parseTerrain(JSON.parse(readFileSync(path+'.json')),readFileSync(path+'.bin'));
const base={level,surfaceAt,groundY,gradeY:()=>1};
const city=expand(base,data);
test('island reaches both tips and preserves Midtown and pier queries',()=>{
  assert.ok(city.level.playable.minZ < -14000 && city.level.playable.maxZ > 6700);
  for (const [x,z] of [[0,0],[-274,203],[-1500,0]]) {
    assert.equal(city.surfaceAt(x,z),surfaceAt(x,z));
    assert.equal(city.groundY(x,z),groundY(x,z));
    assert.equal(city.level.districtAt(x,z),level.districtAt(x,z));
  }
  for (const [x,z] of [[0,-490],[0,340],[330,0]]) {
    assert.ok(Math.abs(city.gradeY(x+Math.sign(x)*.1,z+Math.sign(z)*.1)-1)<.01);
  }
});
test('all remote starts place the player and car on land beside a surveyed road',()=>{
  for (const [id,[x,z]] of Object.entries(data.starts)) {
    const {level:L,surfaceAt}=expand(base,data,id);
    const p=L.spawn.player, car=L.parked.find(v=>v.hero);
    assert.ok(inside(data.coast,p.x,p.z),id);
    assert.equal(surfaceAt(x,z),'road',id);
    assert.ok(Math.hypot(p.x-car.x,p.z-car.z)<3.4,id);
    assert.ok(L.districtAt(p.x,p.z).name!=='Manhattan',id);
  }
});
test('traffic follows connected streets and respects survey direction',()=>{
  const network=islandLanes(city.level.island);
  let joined=0;
  for(const [road,lanes] of network) {
    // one lane for each painted lane (a two-way road's middle one is not driven)
    const painted=laneOffsets(road), driven=road.dir==='TW' ? painted.filter(o=>o).length : painted.length;
    assert.equal(lanes.length,(road.p.length/2-1)*driven,road.name);
    for(const lane of lanes) if (lane.next) {
      joined++;
      // no further apart than the two lanes' places across the road can put them
      assert.ok(Math.hypot(lane.x+lane.ux*lane.length-lane.next.x,lane.z+lane.uz*lane.length-lane.next.z)<Math.abs(lane.off)+Math.abs(lane.next.off)+.1,road.name);
    }
  }
  assert.ok(joined>9000);
});

test('main avenues continue across the north and south seams',()=>{
  for(const street of level.streets.filter(s=>s.axis==='z')) {
    for(const z of [street.from-2,street.to+2]) {
      const connected=Array.from({length:15},(_,i)=>street.c+i-7)
        .some(x=>city.surfaceAt(x,z)==='road');
      assert.ok(connected,street.id+' at '+z);
    }
  }
});

test('Manhattan pavement support rises at a surveyed curb and returns to grade',()=>{
  const {level:L,groundY,gradeY}=city;
  const [x,z,heading]=data.starts.soho;
  const {street}=L.island.roadAt(x,z);
  const across=d=>[x+Math.cos(heading)*d,z-Math.sin(heading)*d];
  const verge=across(street.width/2+.5), outside=across(street.width/2+2.5);
  assert.equal(groundY(x,z),gradeY(x,z));
  assert.ok(groundY(...verge)-gradeY(...verge)>.1);
  assert.equal(groundY(...outside),gradeY(...outside));
});

test('streamed walls stop walkers and stay unique across collision cells and rebuilds',async()=>{
  const {makeCollision}=await import('../../src/core/collision.js');
  const collision=makeCollision(()=>-10);
  const wall={minX:-22,maxX:-12,minZ:2,maxZ:20,y0:-20,y1:10,tag:'building'};
  collision.setStaticCellProvider((x,z,n)=>x<=-12 && x+n>=-22 && z<=20 && z+n>=2 ? [wall] : []);
  const pos={x:-11.9,z:12};
  assert.equal(collision.resolveCircle(pos,.35).hit,true);
  assert.ok(pos.x>=-11.651);
  assert.deepEqual(collision.near(-16,16,8),[wall]);
  collision.addCircle({x:32,z:64,r:1});
  assert.deepEqual(collision.near(-16,16,8),[wall]);
});

test('island terrain has real relief and stays above the water along the coast',()=>{
  const {terrain,starts,coast}=data;
  const elevation=id=>terrain.heightAt(...starts[id])+terrain.header.navd88AtY0M;
  assert.ok(elevation('park')>elevation('chelsea')+15);
  assert.ok(elevation('upper-west')>elevation('soho')+12);
  for(let i=0;i<coast.length;i+=2)
    assert.ok(terrain.heightAt(coast[i],coast[i+1])>-terrain.header.navd88AtY0M);
});

test('island triangles stop at all four Midtown edges, including the former W 42 overlap',async()=>{
  const {groundGeometry}=await import('../../src/world/island.js');
  const map=city.level.island;
  for(const [x,z] of [[-768,0],[-256,-512],[-256,256],[256,0],[-2048,0]]){
    const geo=groundGeometry(x,z,map,city.gradeY);
    const p=geo.attributes.position, indices=geo.index.array;
    if(x===-768) assert.equal(indices.length,0);
    else assert.ok(indices.length>0);
    for(let i=0;i<indices.length;i+=3){
      const [a,b,c]=indices.subarray(i,i+3);
      assert.ok(!map.core((p.getX(a)+p.getX(b)+p.getX(c))/3,(p.getZ(a)+p.getZ(b)+p.getZ(c))/3));
      // A centre-point test by itself misses triangles that cross the core boundary.
      const [left,north,right,south]=map.coreBounds;
      for(const id of [a,b,c]) {
        const x=p.getX(id),z=p.getZ(id);
        assert.ok(x<=left || x>=right || z<=north || z>=south);
      }
    }
    geo.dispose();
  }
});

test('surveyed facades face out for concave footprints in either winding',async()=>{
  const {polygonFaces}=await import('../../src/world/island/buildings.js');
  const ring=[[61,57],[66,60],[63,65],[61,63],[59,66],[56,64]];
  for(const points of [ring,ring.slice().reverse()]) {
    const polygon=[...points,points[0]].flat(), faces=polygonFaces(polygon);
    assert.equal(faces.length,ring.length);
    for(const {x,z,rx,rz,nx,nz,len} of faces) {
      const midX=x+len*rx/2,midZ=z+len*rz/2;
      assert.ok(inside(polygon,midX-nx*.04,midZ-nz*.04));
      assert.ok(!inside(polygon,midX+nx*.04,midZ+nz*.04));
    }
  }
});

const nav=buildNav(city.level);
// Follow the aim point the way a cruiser does, without its physics.
function drive(from,goal,limit) {
  const pos={x:from[0],z:from[1]}, memo={}, track=[];
  let d=0;
  for(;d<limit && Math.hypot(goal[0]-pos.x,goal[1]-pos.z)>12;d+=4) {
    const aim=nav.aim(pos,{x:goal[0],z:goal[1]},16,memo), l=Math.hypot(aim.x-pos.x,aim.z-pos.z)||1;
    pos.x+=(aim.x-pos.x)/l*4; pos.z+=(aim.z-pos.z)/l*4;
    track.push([pos.x,pos.z]);
  }
  return {d,track,arrived:d<limit};
}
test('police roads reach every start district from Midtown and stay on the carriageway',()=>{
  for(const [id,[x,z]] of Object.entries(data.starts)) {
    const {arrived,track,d}=drive([0,-40],[x,z],1.8*(Math.abs(x)+Math.abs(z+40))+400);
    assert.ok(arrived,id+' not reached in '+d+' m');
    // Corners are cut a little, so allow for the pavement at a junction.
    const off=track.filter(([a,b])=>!city.level.island.core(a,b) && city.level.island.roadAt(a,b).d>3);
    assert.ok(off.length<track.length*.05,id+' left the road at '+off.slice(0,3).join(' | '));
  }
});
test('police routes cross the Midtown boundary along the avenue instead of detouring',()=>{
  for(const street of level.streets.filter(s=>s.axis==='z')) for(const [z,way] of [[-490,-1],[340,1]]) {
    const {arrived,d}=drive([street.c,z-way*60],[street.c,z+way*60],260);
    assert.ok(arrived,street.id+' at '+z+': '+d);
  }
});
test('police units join from hidden roads round the player in every start district',()=>{
  for(const [id,[x,z]] of Object.entries(data.starts)) {
    const list=[], pos={x,y:city.groundY(x,z),z};
    const G={...city,collision:makeCollision(city.groundY),events:{emit(){}},time:{t:0},
      vehicles:{list,spawn:(type,at)=>{ const v={type,pos:{...at,y:0},heading:at.heading,vel:{x:0,z:0},speed:0,controls:{},lights(){}}; list.push(v); return v; },remove(){}}};
    const wanted={level:3,seen:false,lastKnown:pos,desiredUnits:()=>3};
    const police=makePolice(G,{rng:makeRng(7),nav,wanted,mission:{live:true},player:{pos,mode:'foot',alive:true}});
    for(let i=0;i<20;i++) police.update(1);
    assert.equal(police.units.length,3,id);
    for(const {v} of police.units) {
      const d=Math.hypot(v.pos.x-x,v.pos.z-z);
      assert.ok(d>=70 && d<=215,id+' spawned at '+d);
      if(!city.level.island.core(v.pos.x,v.pos.z)) assert.ok(city.level.island.roadAt(v.pos.x,v.pos.z).d<=0,id);
    }
  }
});
test('the camera is stopped by streamed walls as it is by authored ones',()=>{
  const wall={minX:-20,maxX:-10,minZ:-30,maxZ:30,y0:-20,y1:30,tag:'building'};
  const sweep=streamed=>{
    const collision=makeCollision(()=>0);
    if(streamed) collision.setStaticCellProvider((x,z,n)=>x<=-10 && x+n>=-20 && z<=30 && z+n>=-30 ? [{...wall}] : []);
    else collision.addBox(wall);
    const cam=makeCamCollide({collision,gradeY:()=>0});
    cam.gather(-8,0,null);
    return [1.7,3].map(y=>cam.sweep({x:-8,y,z:0},{x:-1,y:0,z:0},4,CAM_R));
  };
  assert.deepEqual(sweep(true),sweep(false));
  assert.ok(Math.abs(sweep(true)[0]-(2-CAM_R))<1e-9);
  assert.ok(sweep(true)[1]<.5,'the awning band in front of the wall');
});
