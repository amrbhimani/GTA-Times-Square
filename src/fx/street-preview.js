// Scripted visual reference for ?show=fx&demo=street&vfx=1.
// The demonstration controls the taxi pose and damage, never live gameplay.
import * as THREE from 'three';
import { create as createVehicles } from '../vehicles/index.js';
import { makeFurniture } from '../world/props/furniture.js';
import { mergePrototype } from '../world/breakables.js';

export async function streetPreview(G,fx) {
  const vehicles = G.vehicles = await createVehicles(G,{level:false,groundY:()=>0,bounds:null});
  const taxi = vehicles.spawn('taxi',{x:-15.5,z:-11,heading:Math.PI/2});
  taxi.driver = true;
  const parts = makeFurniture({}).hydrant().list.map(({mat,geo})=>({mat:G.mats.get(mat),geo}));
  const proto = mergePrototype(parts,'hydrant');
  const hydrant = new THREE.Mesh(proto.geometry,proto.materials);
  hydrant.castShadow = true;
  G.scene.add(hydrant);
  const pipe = new THREE.Vector3(2.4,0,-11);
  const hit = new THREE.Vector3(2.14,.57,-11);
  const normal = new THREE.Vector3(-1,0,0);
  let frame = 0, previous = -1;
  function update(dt) {
    const f = Math.floor(frame + 1e-6);
    frame = (frame + dt*60) % 780;
    taxi.speed = taxi.ph.vx = f<92 ? 10 : 0;
    taxi.pos.x = -15.5 + Math.min(92,f)/6;
    taxi.vel.set(taxi.speed,0,0);
    taxi.ph.spin += taxi.speed*dt/taxi.spec.wr;
    taxi.ph.slipR = taxi.speed ? .38 : 0;
    taxi.health = f<92 ? 100 : f<202 ? 30 : f<300 ? 11 : 2;
    taxi.lights({head:f<300, brake:f>=92 && f<300, hazard:f>=92});
    taxi.updateVisual(dt,G.camera);
    const t=Math.max(0,(f-92)/60);
    hydrant.position.copy(pipe);
    hydrant.position.x+=Math.min(2.4,3.8*t);
    hydrant.position.y+=Math.max(.16*Math.min(1,t*3),2.6*t-4.9*t*t);
    hydrant.rotation.z=-Math.min(Math.PI/2,t*3.4);
    if (previous<92 && f>=92) {
      G.events.emit('hydrant_break',pipe);
      G.events.emit('vehicle_hit',{vehicle:taxi,pos:hit,normal,speed:17});
    }
    if (previous<300 && f>=300) fx.explosion([1.35,.68,-11],{size:.82});
    previous = f;
    fx.update(dt);
  }
  return {cam:[5.8,2.35,-3.7],target:[.2,1.68,-11],fov:43,update};
}
