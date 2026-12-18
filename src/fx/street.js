import * as THREE from 'three';
import { F, SHAPE, ORIENT } from './particles.js';

const clamp = x => Math.max(0, Math.min(1, x));
const TAU = Math.PI * 2;

// All continuous sources draw through the existing particle buffer. Leave
// space for muzzle flashes and other short-lived gameplay cues in a pileup.
export function makeStreetFX(G, pool, recipes, accents) {
  const { puff, spark, chip, droplet, ring, ground, noWall, flashLight, tooFar } = recipes;
  const random = G.rng.fork('street-effects'), S = pool.S;
  const low = G.quality.name === 'low', maxJets = low ? 2 : 4;
  const jetLife = G.params?.show === 'fx' && G.params.demo === 'street' ? 9 : 24;
  const softLimit = pool.capacity * (low ? .52 : .72);
  const sites = [], scrapeAt = new WeakMap(), anchor = new THREE.Vector3();
  const stats = { jets:0, ruptures:0, flames:0, leaks:0, exhaust:0, drift:0, scrapes:0, blasts:0, hits:0 };
  const emit = rate => Math.floor(rate + random());
  const removeListener = G.events.on('hydrant_break', p => {
    if (!p || !Number.isFinite(p.x+p.y+p.z) || tooFar(p.x,p.y,p.z,85)) return;
    const old = sites.findIndex(s => s.x===p.x && s.z===p.z);
    if (old>=0) sites.splice(old,1);
    if (sites.length >= maxJets) sites.shift();
    sites.push({ x:p.x, y:p.y, z:p.z, age:0, phase:random()*TAU, drops:0, mist:0, splash:0 });
    stats.ruptures++;
  });

  function water(dt) {
    for (let i=sites.length-1; i>=0; i--) {
      const s = sites[i], {x,y,z} = s;
      s.age += dt;
      if (s.age >= jetLife) { sites.splice(i,1); continue; }
      if (tooFar(x,y,z,65) || pool.count >= softLimit) continue;
      const pressure = clamp((jetLife-s.age)/Math.min(6,jetLife/4)) * (s.age < .35 ? 1.25 : 1);
      const angle = s.phase + .24*Math.sin(s.age*3);
      const dx = Math.cos(angle), dz = Math.sin(angle);
      // Scrolling water streaks describe the continuous pipe jet.
      // The short lifetime avoids allocating a separate mesh per hydrant.
      const height = Math.min(s.age*10,3.55*pressure*pressure);
      if (height>.04) {
        const o=pool.add(x+dx*height*.035,y+height*.5,z+dz*height*.035,
          0,0,0,dt*1.5,.41*pressure,.41*pressure,1.9,2.26,2.55,1,SHAPE.JET,ORIENT.STRETCH);
        if (o>=0) {
          S[o+F.STRETCH]=-1; S[o+F.AX]=dx*height*.035; S[o+F.AY]=height*.5;
          S[o+F.AZ]=dz*height*.035; S[o+F.SEED]=s.phase; S[o+F.EMIS]=-1;
          S[o+F.AOUT]=0; S[o+F.ADD]=.1;
        }
      }
      // A compact core, then individual ballistic drops that open into a fan.
      s.drops += (low ? 114 : 166)*pressure*dt;
      while (s.drops >= 1) {
        s.drops--;
        const core = random()<.27, a = random()*TAU, r = random()*(core ? .24 : 2.2);
        const up = (core ? 10.8 : 6+random()*5.6)*pressure;
        const o = droplet(x+.055*Math.cos(a),y+.07,z+.055*Math.sin(a),
          (dx*.55+Math.cos(a)*r)*pressure,up,(dz*.55+Math.sin(a)*r)*pressure,
          core ? .44 : 2.5,core ? .08 : .014+random()*.024,y,core ? .64 : .76);
        if (o>=0) {
          S[o+F.EMIS]=-1; S[o+F.STRETCH]=core ? .047 : .018;
          S[o+F.DRAG]=.32; S[o+F.ADD]=.16; S[o+F.AOUT]=.35;
          S[o+F.R]=1.35; S[o+F.G]=1.58; S[o+F.B]=1.8;
        }
      }
      s.mist += dt*pressure*32;
      while (s.mist>=1) {
        s.mist--;
        const o = puff(x,y+.08,z,dx*.6,8*pressure,dz*.6,.85,.13,.93,1.55,1.71,1.9,.55);
        if (o>=0) {
          S[o+F.EMIS]=-1; S[o+F.DRAG]=.95; S[o+F.GRAV]=5;
          S[o+F.ER0]=-.18; S[o+F.ER1]=-.72; S[o+F.WOB]=1.5;
        }
      }
      s.splash -= dt;
      if (s.splash<=0) {
        s.splash = .12;
        const a = random()*TAU, r = random()*1.65*pressure;
        const px = x+Math.cos(a)*r, pz = z+Math.sin(a)*r, floor = ground(px,pz);
        if (Math.abs(y-floor)<.45) {
          ring(px,floor+.018,pz,0,1,0,.57,.06,.58,.56,0);
          const o = puff(px,floor+.08,pz,dx*.4,.55,dz*.4,.75,.2,.75,.8,.9,1,.2);
          if (o>=0) S[o+F.EMIS]=-1;
        }
      }
    }
    stats.jets=sites.length;
  }

  function point(v,x,y,z) {
    if (v.toWorld) return v.toWorld(x,y,z,anchor);
    const c=Math.cos(v.heading || 0), s=Math.sin(v.heading || 0);
    return anchor.set(x*c+z*s,y,z*c-x*s).add(v.pos);
  }

  function vehicle(v,dt) {
    const h=v.health, speed=Math.abs(v.speed || 0), p=v.ph;
    const length=v.dims?.length ?? 4.6, height=v.dims?.height ?? 1.45;
    const vx=v.vel?.x || 0, vz=v.vel?.z || 0;
    if (h<32) {
      const damage=clamp((32-h)/32);
      const {x,y,z}=point(v,0,height*.68,length*(v.spec?.style==='supercar' ? -.31 : .34));
      if (h<15) {
        const burn=(15-h)/15;
        for (let n=emit((low ? 27 : 46)*burn*dt);n>0;n--) {
          const o=puff(x+(random()-.5)*.83,y,z+(random()-.5)*.47,vx*.65,2.3+random()*2,vz*.65,
            .25+random()*.32,.15,.23+burn*.39,8,2.6,.34,.91);
          if (o<0) break;
          S[o+F.EMIS]=1; S[o+F.ADD]=.93; S[o+F.COOL]=1;
          S[o+F.ER0]=.4; S[o+F.ER1]=1.25; S[o+F.AY]=1.42; S[o+F.ROT]=(random()-.5)*.6; S[o+F.WOB]=1.1;
          S[o+F.AOUT]=.72; stats.flames++;
          if (random()<.18) spark(x,y,z,random()-.5,2+random()*2,random()-.5,.48,.008,y-.5,.65);
        }
        if (random()<dt*6) flashLight(x,y+.22,z,0xff792c,85*burn,.23);
      }
      if (!v.overturned && emit(3*damage*dt)) {
        const fy=ground(x,z);
        if (Math.abs(v.pos.y-fy)<.5) {
          const o=pool.add(x,fy+.015,z,0,0,0,5,.025,speed>1 ? .095 : .32,.023,.018,.012,.7,SHAPE.PUFF,ORIENT.PLANE);
          if (o>=0) {
            S[o+F.AX]=0; S[o+F.AY]=1; S[o+F.SEED]=random();
            S[o+F.FADEIN]=.03; stats.leaks++;
          }
        }
      }
    }
    if (v.overturned || (v.parked && !v.isTraffic) || h<=0) return;
    if (speed<9 && (v.driver || v.isTraffic || v.crewed) && emit(dt*(low ? 4 : 7))) {
      const {x,y,z}=point(v,.32,.23,-length*.5);
      const o=puff(x,y,z,vx*.35-Math.sin(v.heading)*1.3,.35,vz*.35-Math.cos(v.heading)*1.3,
        .85,.065,.45,.72,.74,.78,.18);
      if (o>=0) { S[o+F.ER0]=-.17; S[o+F.ER1]=-.63; stats.exhaust++; }
    }
    if (!p || !v.wheels?.length || v.isTraffic) return;
    const slide=clamp(((p.slipR || 0)-.105)*3)*clamp(speed/6);
    const spin=clamp(p.wheelspin || 0);
    const amount=Math.max(slide,spin)*(1-clamp(G.weather?.wet ?? 0));
    if (amount<.04) return;
    for (let i=2;i<4;i++) {
      if (v.quat && !(p.rearContact & (1 << (i-2)))) continue;
      const w=v.wheels[i];
      const {x,y,z}=point(v,w.x,.09+(v.susp?.[i] || 0),w.z);
      for (let n=emit(amount*dt*(low ? 14 : 25));n>0;n--) {
        const o=puff(x,y,z,vx*.32,.7+random()*.6,vz*.32,1.1+random()*.6,.12,.76+amount*.55,.61,.63,.66,.35);
        if (o>=0) { S[o+F.FLOOR]=y-.09; S[o+F.DRAG]=2.8; S[o+F.WOB]=.6; stats.drift++; }
      }
    }
  }

  function scrape(v,x,y,z,vx,vz) {
    if (tooFar(x,y,z,48) || G.time.t < (scrapeAt.get(v) ?? -1) || pool.count>=softLimit) return;
    scrapeAt.set(v,G.time.t+.065);
    for (let i=0;i<5;i++) {
      const carry=.14+.32*random();
      spark(x,y,z,vx*carry+random()-.5,.4+random()*2,vz*carry+random()-.5,.16+random()*.32,.006,y-.6,1.1);
    }
    stats.scrapes++;
  }

  function crash(v,x,y,z,normal,speed) {
    stats.hits++;
    if (speed<6 || tooFar(x,y,z,55)) return;
    const scale=clamp(speed/22);
    accents?.burst(x,y,z,.14+.22*scale,stats.hits);
    for (let i=0;i<Math.ceil(12*scale);i++) {
      const k=2+5*random(), glass=i%3===0;
      chip(x,y,z,(v?.vel?.x || 0)*.19+normal.x*k+random()*3-1.5,1+random()*4,
        (v?.vel?.z || 0)*.19+normal.z*k+random()*3-1.5,.7+random(),
        .018+random()*.028,glass ? .64 : .12,glass ? .81 : .09,glass ? .92 : .08,Math.max(y-1,ground(x,z)),glass?1:0);
    }
  }

  function blast(x,y,z,k,airborne) {
    if (tooFar(x,y,z,100)) return;
    stats.blasts++;
    accents?.burst(x,y+.45,z,k*.74,stats.blasts);
    if (!airborne) {
      const fy=ground(x,z);
      for (let i=0;i<2;i++) {
        const o=pool.add(x,fy+.09,z,0,0,0,.34+i*.09,.58,k*(6.2+i*1.4),1.8,1.22,.68,.38,SHAPE.RING,ORIENT.PLANE);
        if (o>=0) {
          S[o+F.AX]=0; S[o+F.AY]=1; S[o+F.ADD]=.85; S[o+F.EMIS]=1;
          S[o+F.SEED]=random(); S[o+F.AGE]=-i*.045;
        }
      }
    }
    for (let i=0;i<(low?12:28);i++) {
      const a=random()*TAU, speed=1+random()*5;
      const o=spark(x,y+.6,z,Math.cos(a)*speed,2+random()*7,Math.sin(a)*speed,1.3+random()*1.5,.012,y-.5,1);
      if (o>=0) {
        S[o+F.GRAV]=2.8; S[o+F.WINDK]=1.1; S[o+F.DRAG]=.87;
        S[o+F.AGE]=-random()*.55; S[o+F.WOB]=1.5;
      }
    }
  }
  function update(dt) {
    noWall();
    water(dt);
    for (const v of G.vehicles?.list ?? []) {
      if (pool.count>=softLimit) break;
      if (!v?.pos || (v.parked && !v.isTraffic && v.health>=32) || tooFar(v.pos.x,v.pos.y,v.pos.z,48)) continue;
      vehicle(v,dt);
    }
  }
  return { stats, blast, crash, scrape, update, dispose:removeListener };
}
