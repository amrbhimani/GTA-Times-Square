import test from 'node:test';
import assert from 'node:assert/strict';
import { Vector3, PerspectiveCamera } from 'three';
import { makeEvents, makeRng } from '../../src/core/util.js';
import { makeParticles } from '../../src/fx/particles.js';
import { makeStreetFX } from '../../src/fx/street.js';
import { makeAccents } from '../../src/fx/effekseer.js';

function scene() {
  const G = { rng:makeRng(23), events:makeEvents(), time:{t:0}, vehicles:{list:[]}, quality:{name:'low'}, weather:{wet:0} };
  const pool = makeParticles(G, {uniforms:{uWind:{value:new Vector3()}}});
  const street = makeStreetFX(G,pool,{
    puff:(...args)=>pool.add(...args,0,0), spark:()=>-1, droplet:()=>-1, chip:()=>-1,
    ground:()=>0, tooFar:(x,y,z,d)=>Math.abs(x)>d, noWall(){}, ring(){}, flashLight(){},
  });
  function advance(seconds) {
    for (let i=0;i<Math.round(seconds*60);i++) {
      G.time.t+=1/60;
      street.update(1/60);
      pool.update(1/60);
    }
  }
  return {G,pool,street,advance};
}

test('low quality caps, culls and retires hydrant jets and unsubscribes', () => {
  const {G,pool,street,advance}=scene();
  const rupture=x=>G.events.emit('hydrant_break',{x,y:0,z:1});
  for (const x of [3,4,5,999]) rupture(x);
  advance(1);
  assert.equal(street.stats.ruptures,3);
  assert.equal(street.stats.jets,2);
  assert.ok(pool.count>0 && pool.count<pool.capacity);
  advance(25);
  assert.equal(street.stats.jets,0);
  assert.equal(pool.count,0);
  street.dispose();
  rupture(3);
  assert.equal(street.stats.ruptures,3);
});

test('dry slip needs rear wheel contact, damage and scrapes stay visual', () => {
  const {G,street,advance}=scene();
  const v={pos:new Vector3(),heading:0,quat:{},health:100,speed:12,driver:true,
    ph:{slipR:.6,rearContact:0},wheels:[{},{},{x:1,z:-1},{x:-1,z:-1}]};
  G.vehicles.list.push(v);
  advance(1);
  assert.equal(street.stats.drift,0);
  v.ph.rearContact=3;
  G.weather.wet=1;
  advance(1);
  assert.equal(street.stats.drift,0);
  G.weather.wet=0;
  advance(1);
  assert.ok(street.stats.drift>0);
  v.speed=0;
  v.health=4;
  advance(3);
  assert.ok(street.stats.exhaust>0 && street.stats.leaks>0 && street.stats.flames>0);
  for (let i=0;i<10;i++) street.scrape(v,1,1,1,0,12);
  assert.equal(street.stats.scrapes,1);
  assert.equal(v.health,4);
});

test('ground pressure rings skip airbursts and distant explosions', () => {
  const {street,pool}=scene();
  street.blast(0,5,0,1,true);
  street.blast(200,0,0,1,false);
  assert.equal(pool.count,0);
  street.blast(0,0,0,1,false);
  assert.equal(pool.count,2);
});

test('Effekseer caps concurrent handles, restores renderer state and releases resources', async () => {
  let resets=0, releases=0;
  const G={render:{renderer:{getContext(){},resetState(){resets++;}}}};
  const h={exists:true,setScale(){},setAllColor(){},setSpeed(){},setRandomSeed(seed){assert.equal(seed,5);}};
  const ctx={init(){},loadEffect(path,scale,done){done();return {isLoaded:true};},
    play:()=>h,update(){h.exists=false;},setProjectionMatrix(){},setCameraMatrix(){},draw(){},
    releaseEffect(){releases++;}};
  const fx=makeAccents(G,1,async()=>({createContext:()=>ctx,releaseContext(){releases++;}}));
  await fx.ready;
  for(let i=0;i<4;i++) fx.burst(0,1,0,1,5);
  assert.equal(fx.stats.played,1);
  assert.ok(fx.draw(new PerspectiveCamera()));
  assert.equal(resets,2);
  fx.update(1/60);
  assert.equal(fx.stats.active,0);
  fx.dispose();
  assert.equal(releases,2);
});

test('unavailable runtime leaves bursts and draws safely disabled', async () => {
  const fx=makeAccents({render:{}},1,async()=>{throw Error('offline');});
  await fx.ready;
  fx.burst(1,2,3,1,4);
  assert.equal(fx.stats.state,'fallback');
  assert.equal(fx.draw(),false);
  fx.dispose();
});
