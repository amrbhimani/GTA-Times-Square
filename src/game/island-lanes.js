import { junctionKey, laneOffsets } from '../world/island/survey-streets.js';

// Directed CSCL segments share rounded endpoints, with one lane for each painted lane. Prefer continuing along
// the same street, then the smallest turn, then the same place across the road. Never reverse into oncoming traffic.
export function islandLanes(map) {
  const exits=new Map(), byRoad=new Map();
  function link(road,off,x,z,u,v) {
    const length=Math.hypot(u-x,v-z);
    if (length<.01) return;
    const ux=(u-x)/length,uz=(v-z)/length;
    const lane={road,off,x:x-uz*off,z:z+ux*off,ux,uz,length,heading:Math.atan2(ux,uz),
      nextKey:u+','+v,junction:map.junctions?.get(junctionKey(u,v)),vmax:road.width>14?11:8,its:[]};
    const key=x+','+z;
    if (!exits.has(key)) exits.set(key,[]);
    exits.get(key).push(lane);
    byRoad.get(road).push(lane);
  }
  for (const road of map.roads) {
    if (road.width<7 || !['FT','TF','TW'].includes(road.dir)) continue;
    byRoad.set(road,[]);
    const {p,dir}=road, lanes=laneOffsets(road);
    // each lane's offset to the right of its own direction of travel (a two-way road's middle lane is left empty)
    const forward=dir==='TW' ? lanes.filter(o=>o>0) : dir==='FT' ? lanes : [];
    const backward=dir==='TW' ? lanes.filter(o=>o<0).map(o=>-o) : dir==='TF' ? lanes.map(o=>-o) : [];
    for(let i=2;i<p.length;i+=2) {
      for(const off of forward) link(road,off,p[i-2],p[i-1],p[i],p[i+1]);
      for(const off of backward) link(road,off,p[i],p[i+1],p[i-2],p[i-1]);
    }
  }
  for(const list of byRoad.values()) for(const lane of list) {
    let best=-Infinity;
    for(const next of exits.get(lane.nextKey) || []) {
      const dot=lane.ux*next.ux+lane.uz*next.uz;
      if(dot<-.35) continue;
      const score=dot+(lane.road.name === next.road.name ? .4 : 0)-.005*Math.abs(next.off-lane.off);
      if(score>best) { best=score; lane.next=next; }
    }
  }
  return byRoad;
}
