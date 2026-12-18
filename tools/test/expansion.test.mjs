import test from 'node:test';
import assert from 'node:assert/strict';
import { level, surfaceAt } from '../../src/data/city.js';
import { buildLayout } from '../../src/world/street/layout.js';
import grid from '../../src/data/generated/midtown_west.json' with { type:'json' };
import * as THREE from 'three';
import { makeLod } from '../../src/world/lod.js';
import { buildNav } from '../../src/game/nav.js';

test('survey streets, kerbs and avenues join across the old north boundary', () => {
  const layout=buildLayout(level);
  const avenues=level.streets.filter(s=>s.axis==='z');
  for (const [id,dir] of [['w49',-1],['w50',1]]) {
    const s=level.streets.find(s=>s.id===id);
    assert.equal(s.oneway,dir);
    assert.ok(s.c-s.half-s.sidewalk>level.playable.minZ);
    for (let x=s.from;x<level.playable.maxX;x+=2) assert.equal(surfaceAt(x,s.c),'road');
    for (const a of avenues) {
      const junction=level.intersections.find(i=>i.id===id+'_'+a.id);
      assert.equal(junction.signals,true);
      assert.equal(layout.corners.filter(c=>c.inter===junction).length,a.highway?2:4);
      for (let z=s.c;z<level.grid.ST[48];z+=1) assert.equal(surfaceAt(a.c,z),'road');
    }
    assert.ok(level.peds.lines.some(l=>l.at===s.c && l.pool));
  }
});

test('generated lots occupy one block and one cell without blocking streets, trees or parks', () => {
  for (const set of [level.blocks,level.lots,level.streets,level.cells,level.intersections])
    assert.equal(new Set(set.map(x=>x.id)).size,set.length);
  assert.ok(grid.lots.length && grid.trees.length && grid.green.length);
  for (const l of grid.lots) {
    const inside=b=>b.minX<=l.minX && b.minZ<=l.minZ && b.maxX>=l.maxX && b.maxZ>=l.maxZ;
    assert.ok(inside(level.blocks.find(b=>b.id===l.block)));
    assert.equal(level.cells.filter(inside).length,1);
    assert.equal(surfaceAt((l.minX+l.maxX)/2,(l.minZ+l.maxZ)/2),'lot');
    const overlap=b=>l.minX<b.maxX && l.maxX>b.minX && l.minZ<b.maxZ && l.maxZ>b.minZ;
    assert.ok(!level.lots.some(b=>b.id!==l.id && overlap(b)),l.id);
    assert.ok(!grid.green.some(overlap));
  }
  for (const t of grid.trees) assert.equal(surfaceAt(t.x,t.z),'sidewalk');
  for (const l of ['one_ts','marquis']) assert.ok(level.lots.some(b=>b.id===l));
});


test('navigation follows adjacent junctions across the old boundary', () => {
  const nav = buildNav(level);
  const nodes = [48,49,50].map(n=>nav.nearestNode(level.grid.AVE.eighth,level.grid.ST[n]));
  assert.deepEqual(nav.route(nodes[0],nodes[2]).map(n=>n.id),nodes.map(n=>n.id));
});

test('mesh splitting preserves triangle order, vertex reuse and attributes across cell boundaries', () => {
  const cells = [-1,0,1].map(i=>({id:'c'+i,minX:i*128,maxX:(i+1)*128,minZ:-128,maxZ:128,range:150}));
  const lod = makeLod({level:{cells},params:{}});
  assert.equal(lod.cellAt(0,0),1);
  assert.equal(lod.cellAt(-128,0),0);
  assert.equal(lod.cellAt(1000,0),2);
  const mesh = new THREE.Mesh(new THREE.BufferGeometry(),new THREE.MeshBasicMaterial());
  const g=mesh.geometry;
  g.setAttribute('position',new THREE.Float32BufferAttribute([-5,0,0,0,0,5,0,0,-5,5,0,0,-4,0,5],3));
  g.setAttribute('color',new THREE.Uint8BufferAttribute([0,1,2,3,4],1,true));
  g.setIndex([0,1,2, 1,3,2, 0,4,1]);
  const split=lod.split(mesh);
  assert.equal(split.length,2);
  const triangles = split.map(({geometry:g}) => {
    const c=g.getAttribute('color');
    assert.ok(c.normalized);
    return [...g.index.array].map(i=>c.array[i]);
  });
  assert.deepEqual(triangles,[[0,1,2,0,4,1],[1,3,2]]);
  assert.equal(split[0].geometry.getAttribute('position').count,4);
});
