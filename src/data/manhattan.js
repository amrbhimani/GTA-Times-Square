import { loadTerrain } from '../core/terrain.js';
import { rectangleIndex } from '../core/rectangle_index.js';

export const ISLAND_CURB = { width:.18, height:.15, apron:2.1 };

export function extent(points, pad = 0) {
  let minX=Infinity, minZ=Infinity, maxX=-Infinity, maxZ=-Infinity;
  for (let i=0; i<points.length; i+=2) {
    minX=Math.min(minX, points[i]); maxX=Math.max(maxX, points[i]);
    minZ=Math.min(minZ, points[i+1]); maxZ=Math.max(maxZ, points[i+1]);
  }
  return { minX:minX-pad, minZ:minZ-pad, maxX:maxX+pad, maxZ:maxZ+pad };
}

export function inside(p,x,z) {
  let hit=false;
  for (let i=2; i<p.length; i+=2) {
    const a=p[i-1], b=p[i+1];
    if ((a>z)!==(b>z) && x<p[i-2]+(z-a)*(p[i]-p[i-2])/(b-a)) hit=!hit;
  }
  return hit;
}

function distance(p,x,z) {
  let best=Infinity;
  for (let i=2;i<p.length;i+=2) {
    const dx=p[i]-p[i-2], dz=p[i+1]-p[i-1], u=x-p[i-2], v=z-p[i-1];
    const t=Math.max(0,Math.min(1,(dx*u+dz*v)/(dx*dx+dz*dz || 1)));
    best=Math.min(best,(u-t*dx)**2+(v-t*dz)**2);
  }
  return Math.sqrt(best);
}

export async function loadIsland() {
  const [response,terrain]=await Promise.all([
    fetch('/assets/world/manhattan.bin'),loadTerrain('/assets/world/terrain/manhattan.json'),
  ]);
  if (!response.ok) throw Error('Missing Manhattan map');
  const map=await new Response(response.body.pipeThrough(new DecompressionStream('gzip'))).json();
  return {...map,terrain};
}

export function expand(base,data,start) {
  const {level:L}=base, b=L.bounds;
  if (data.version!==1 || String(data.core)!==String([b.minX,b.minZ,b.maxX,b.maxZ]))
    throw Error('Rebuild the Manhattan map for the current Midtown boundary');
  const coreBounds=[-1800,b.minZ,b.maxX,b.maxZ];
  const core=(x,z)=>x>=coreBounds[0] && x<=coreBounds[2] && z>=coreBounds[1] && z<=coreBounds[3];
  const roads=data.roads.map(([name,width,p,dir])=>({name,width,p,dir,...extent(p,width/2+40)}));
  const nearby=rectangleIndex(roads,64);
  const areas=data.areas.map(([name,p])=>({name,p,...extent(p)}));
  const districts=rectangleIndex(areas,256);
  const districtAt=(x,z)=>core(x,z) ? L.districtAt(x,z) :
    districts(x,z).find(a=>inside(a.p,x,z)) ?? {name:'Manhattan'};
  function roadAt(x,z) {
    let best=Infinity, street;
    for (const road of nearby(x,z)) {
      const d=distance(road.p,x,z)-road.width/2;
      if (d<best) { best=d; street=road; }
    }
    return {street,d:best};
  }
  // Both surveys use NAVD88. Blend only at the edges of the higher detail
  // street model. Keep the piers on their existing bulkhead datum.
  const terrain=data.terrain;
  if (base.terrain && terrain.header.navd88AtY0M!==base.terrain.header.navd88AtY0M)
    throw Error('Incompatible Manhattan terrain datum');
  const sampleGrade=(x,z)=>{
    if (core(x,z)) return base.gradeY(x,z);
    const y=terrain.heightAt(Math.max(terrain.x0,Math.min(terrain.maxX,x)),
      Math.max(terrain.z0,Math.min(terrain.maxZ,z)));
    const d=Math.hypot(Math.max(-1800-x,0,x-b.maxX),Math.max(b.minZ-z,0,z-b.maxZ));
    if (d>=64) return y;
    const t=d/64, edge=base.gradeY(x,z);
    return edge+(y-edge)*t*t*(3-2*t);
  };
  // All generated road, paving, decal and support geometry shares the
  // same half-cell grade and diagonal, including non-cardinal streets.
  const gradeY = (x,z) => {
    if (core(x,z)) return base.gradeY(x,z);
    const step=terrain.cellM/2, a=Math.floor(x/step)*step, b=Math.floor(z/step)*step;
    const s=(x-a)/step, t=(z-b)/step;
    const h0=sampleGrade(a+step,b), h1=sampleGrade(a,b+step);
    return s+t<=1 ? sampleGrade(a,b)*(1-s-t)+h0*s+h1*t : sampleGrade(a+step,b+step)*(s+t-1)+h0*(1-t)+h1*(1-s);
  };
  const surfaceAt=(x,z)=>core(x,z) ? base.surfaceAt(x,z) : roadAt(x,z).d<=0 ? (/^ALLEY$/.test(roadAt(x,z).street.name) ? 'alley' : 'road') : 'sidewalk';
  const groundY=(x,z)=>{
    if (core(x,z)) return base.groundY(x,z);
    const y=gradeY(x,z);
    const supported=island.supportAt?.(x,z);
    if (supported != null) return y + supported;
    const {d,street}=roadAt(x,z);
    const {width,height,apron}=ISLAND_CURB;
    if (d<=0 || d>=apron || !street || street.width<=3) return y;
    return y+height*Math.min(1,(apron-d)/(apron-width));
  };
  const island={...data,midtown:L.playable,roads,areas,core,coreBounds,roadAt,nearby};
  const level={...L,island,name:'Manhattan',districtAt,playable:extent(data.bounds,5)};
  if (Object.hasOwn(data.starts,start)) {
    const [x,z,heading]=data.starts[start];
    const car={x,z,heading};
    level.parked=L.parked.map(p=>p.hero ? {...p,...car} : p);
    level.anchors={...L.anchors,player_car:{...L.anchors.player_car,...car}};
    const px=x+Math.cos(heading)*2.6, pz=z-Math.sin(heading)*2.6;
    level.spawn={...L.spawn,player:{x:px,z:pz,y:groundY(px,pz),heading,pitch:.1}};
  }
  return {...base,level,gradeY,groundY,surfaceAt};
}
