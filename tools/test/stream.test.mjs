import test from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';
import { makeLod } from '../../src/world/lod.js';
import { coverage, makeStreaming } from '../../src/world/stream.js';
import { describeBuffers, readBuffers, saveBuffers } from '../../src/world/cell_store.js';

function district(n, shared=false) {
  const scene = new THREE.Scene(), buildings = new THREE.Group();
  buildings.name = 'buildings';
  scene.add(buildings);
  const sharedGeometry = new THREE.BoxGeometry();
  const material = new THREE.MeshStandardMaterial();
  const cells = Array.from({length:n}, (_,i) => {
    const near = new THREE.Mesh(shared ? sharedGeometry : new THREE.BoxGeometry(), material);
    const far = new THREE.Mesh(sharedGeometry, material);
    scene.add(far);
    buildings.add(near);
    return { i, id:String(i), minX:200*i, maxX:200*i+200, minZ:-100, maxZ:100, range:150,
      objs:[{mode:'detail',obj:near,range:150},{mode:'far',obj:far,range:150}] };
  });
  return {scene, cells};
}

test('full detail is preserved through the old limit and both sides overlap beyond it', () => {
  assert.equal(coverage(150,150,1),1);
  assert.equal(coverage(170,150,1),0.5);
  assert.equal(coverage(190,150,1),0);
  const g = district(2), s = makeStreaming(g,g.cells);
  const [near,far] = g.cells[0].objs.map(e=>e.obj);
  const original = near.material;
  s.update(370,0,0.05);
  assert.ok(near.visible && far.visible);
  for (const [obj,op] of [[near,'>='],[far,'<']]) {
    const shader={uniforms:{},fragmentShader:'void main() {}'};
    obj.material.onBeforeCompile(shader);
    assert.equal(shader.uniforms.cityCoverage.value,0.5);
    assert.ok(shader.fragmentShader.includes('hCity '+op+' cityCoverage'));
  }
  s.update(350,0,0.05);
  assert.equal(near.material,original);
  assert.equal(far.visible,false);
});

test('late loads, reversals and re-entry retain a facade and release only unshared geometry', () => {
  for (const shared of [false,true]) {
    const g = district(10,shared), calls = [];
    const s = makeStreaming(g,g.cells,{
      save(){}, release(c){ c.cold = c.buffers.length>0; }, load(c){calls.push(c.i);}
    });
    const c=g.cells[0], [near,far]=c.objs.map(e=>e.obj);
    let disposed=0;
    near.geometry.addEventListener('dispose',()=>disposed++);
    s.update(10,0,0.05);
    s.update(1650,0,0.05);
    assert.equal(near.parent,null);
    assert.equal(disposed,shared ? 0 : 1);
    s.update(10,0,0.05);
    assert.ok(far.visible);
    if (!shared) {
      assert.ok(calls.includes(0));
      assert.equal(near.parent,null);
      s.update(1650,0,0.05);
      c.cold=false;
      s.update(10,0,0.05);
      assert.ok(far.visible);
    }
    s.update(10,0,0.05);
    assert.ok(near.visible && far.visible && near.parent);
    for(let i=0;i<10;i++)s.update(10,0,0.05);
    assert.ok(near.visible && !far.visible);
  }
});

test('a long district keeps a bounded local set, prefetches ahead and retains a buffer on reversal', () => {
  const g = district(2200,true);
  const s = makeStreaming(g,g.cells);
  const dt=1/30;
  let peak=0;
  for(let i=0;i<=500;i++){
    s.update(i*2,0,dt);
    peak=Math.max(peak,s.stats.active);
  }
  assert.ok(peak<=6);
  assert.ok(g.cells[7].active); // 400 m ahead, outside stationary prefetch
  assert.ok(g.cells[4].active); // behind
  const retained = g.cells.slice(3,6);
  for(let i=1;i<=20;i++)s.update(1000-i*2,0,dt);
  assert.ok(retained.every(c=>c.active));
  s.update(439900,0,dt);
  assert.ok(g.cells.at(-1).active && s.stats.active<=3);
});

test('a diagonal lot and its proxy agree on ownership at a cell boundary', () => {
  const {cells} = district(2);
  const lod = makeLod({level:{cells},params:{}});
  assert.equal(lod.lotCell({minX:170,maxX:220,minZ:0,maxZ:8,diag:{f:'W',xN:170,xS:200}}),1);
});

test('cache preserves mixed, offset and block-spanning typed arrays and rejects short files',async()=>{
  const data = new Uint8Array(1048578).fill(7).subarray(1);
  const g = new THREE.BufferGeometry();
  g.setAttribute('color',new THREE.BufferAttribute(data,1));
  g.setAttribute('position',new THREE.Float32BufferAttribute([-0,1.25,-42],3));
  g.setIndex([2,0,1]);
  const layout=describeBuffers([g]);
  const parts=[];
  const file={createWritable:async()=>({write:async b=>parts.push(b.slice()),close:async()=>{}}),
    getFile:async()=>new Blob(parts)};
  await saveBuffers(file,layout);
  for (const {attr} of layout.views)attr.array=null;
  await readBuffers(file,layout);
  assert.deepEqual(g.attributes.color.array,data);
  assert.deepEqual(g.attributes.position.array,new Float32Array([-0,1.25,-42]));
  assert.deepEqual(g.index.array,new Uint16Array([2,0,1]));
  parts.pop();
  await assert.rejects(readBuffers(file,layout),/Short cell read/);
});
