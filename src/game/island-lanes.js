import { junctionKey } from '../world/island/survey-streets.js';

// Directed CSCL segments share rounded endpoints. Prefer continuing along the
// same street, then the smallest turn. Never reverse into oncoming traffic.
export function islandLanes(map) {
  const exits=new Map(), byRoad=new Map();
  function link(road,x,z,u,v) {
    const length=Math.hypot(u-x,v-z);
    if (length<.01) return;
    const ux=(u-x)/length,uz=(v-z)/length,off=road.dir==='TW'?1.55:0;
    const lane={road,x:x-uz*off,z:z+ux*off,ux,uz,length,heading:Math.atan2(ux,uz),
      nextKey:u+','+v,junction:map.junctions?.get(junctionKey(u,v)),vmax:road.width>14?11:8,its:[]};
    const key=x+','+z;
    if (!exits.has(key)) exits.set(key,[]);
    exits.get(key).push(lane);
    byRoad.get(road).push(lane);
  }
  for (const road of map.roads) {
    if (road.width<7 || !['FT','TF','TW'].includes(road.dir)) continue;
    byRoad.set(road,[]);
    const {p,dir}=road;
    for(let i=2;i<p.length;i+=2) {
      if(dir!=='TF') link(road,p[i-2],p[i-1],p[i],p[i+1]);
      if(dir!=='FT') link(road,p[i],p[i+1],p[i-2],p[i-1]);
    }
  }
  for(const list of byRoad.values()) for(const lane of list) {
    let best=-Infinity;
    for(const next of exits.get(lane.nextKey) || []) {
      const dot=lane.ux*next.ux+lane.uz*next.uz;
      if(dot<-.35) continue;
      const score=dot+(lane.road.name === next.road.name ? .4 : 0);
      if(score>best) { best=score; lane.next=next; }
    }
  }
  return byRoad;
}
