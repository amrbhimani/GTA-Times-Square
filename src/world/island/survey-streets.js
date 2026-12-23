import { extent, inside } from '../../data/manhattan.js';
import { R_CORNER, kerbLip } from '../street/layout.js';

const cross = ([a,b],[c,d]) => a*d-b*c;
const dot = ([a,b],[c,d]) => a*c+b*d;
const mul = ([a,b],s) => [a*s,b*s];
const add = ([a,b],[c,d]) => [a+c,b+d];
const left = ([x,z]) => [-z,x];
export const junctionKey=(x,z)=>Math.round(x)+','+Math.round(z);

export const isLimited=name=>/PKWY|FDR DRIVE|RAMP|HHR/.test(name);
// The lanes of a surveyed road, as offsets to the right of its drawn direction: the markings are painted between
// them and the traffic drives along them.
export function laneOffsets({width,dir,name}) {
  const n = Math.max(dir==='TW' ? 2 : 1,Math.round((width-(width>=8 && !isLimited(name) ? 3.6 : 0))/3.3));
  const w = Math.min(3.3,width/n);
  return Array.from({length:n},(_,j)=>(j-(n-1)/2)*w);
}

function chain(street,elems,ramps,H,step) {
  const stations = [], breaks = [];
  let total = 0;
  for (const e of elems) {
    e.s0 = total; total += e.len;
    const n = e.type === 'arc' ? 18 : Math.ceil(e.len / step);
    for (let j=0;j<n;j++) breaks.push(e.s0+e.len*j/n);
  }
  for (const r of ramps) for (const d of [-r.hw-r.fl,-r.hw,0,r.hw,r.hw+r.fl]) {
    if (r.s0+d>0 && r.s0+d<total) breaks.push(r.s0+d);
  }
  breaks.push(total); breaks.sort((a,b)=>a-b);
  const lipAt = s => kerbLip(H,ramps,s);
  const evalAt = s => {
    const e = elems.find(e=>s<=e.s0+e.len+1e-6) ?? elems.at(-1);
    const [x,z,nx,nz] = e.at(Math.max(0,Math.min(e.len,s-e.s0)));
    return {x,z,nx,nz,e};
  };
  for (const s of breaks) {
    if (stations.length && s-stations.at(-1).s<1e-5) continue;
    const p = evalAt(s);
    const w = p.e.sidewalk ?? street.sidewalk;
    stations.push({...p,s,h:lipAt(s),ax:p.x-p.nx*w,az:p.z-p.nz*w,ex:p.x-p.nx*(w+.04),ez:p.z-p.nz*(w+.04)});
  }
  return { b:{}, chain:{elems,ramps,total,closed:false,stations,evalAt,lipAt} };
}

// A kerb chain is a station every 2 m and every one is an object: the whole island's at once held 300 MB.
// Keep how to build each chain and its extent, and build a cell's chains when something needs them.
function addChain(cell,make) {
  const box=cell.kerbBounds ??= [];
  for (const p of make().chain.stations) box.push(p.x,p.z,p.ax,p.az);
  if (box.length>4) { const e=extent(box); cell.kerbBounds=[e.minX,e.minZ,e.maxX,e.maxZ]; }
  cell.chains.push(make);
}

function segLine(a,b,o,sidewalk) {
  const len = Math.hypot(a[0]-b[0],a[1]-b[1]);
  return { type:'line', len, sidewalk, at:t=>[a[0]+(b[0]-a[0])*t/len,a[1]+(b[1]-a[1])*t/len,...o] };
}

export function surveyStreets(map,H,own,lotsAt) {
  const nodes = new Map(), junctions = new Map();
  const clear = (x,z,r = 0) => {
    if (map.core(x,z) || (map.roadAt(x,z).d<r) || !inside(map.coast,x,z)) return false;
    return [[x,z],[x+r,z],[x-r,z],[x,z+r],[x,z-r]].every(([a,b])=>!lotsAt(a,b).some(l=>inside(l.p,a,b)));
  };
  function nodeAt(x,z) {
    const id = junctionKey(x,z);
    if (!nodes.has(id)) nodes.set(id,{id,p:[x,z],legs:[]});
    return nodes.get(id);
  }
  const streets = [];
  map.roads.forEach(({p,width,name,dir},id)=>{
    const motor = width>3;
    const limited = isLimited(name);
    for (let i=2;i<p.length;i+=2) {
      const [x,z,bx,bz] = p.slice(i-2,i+2), len = Math.hypot(bx-x,bz-z);
      if (len<.1 || map.core((x+bx)/2,(z+bz)/2)) continue;
      const forward = [(bx-x)/len,(bz-z)/len], lateral = left(forward), half = width/2;
      const lanes = laneOffsets({width,dir,name});
      const point = (t,o) => [x + forward[0]*t+lateral[0]*o,z+forward[1]*t+lateral[1]*o];
      const s = { id:'r'+id+'_'+i,name:name.trim().replace(/\s+/g,' '),axis:'x',c:0,from:0,to:len,half,forward,lateral,point,
        oneway:dir==='TW' ? 0 : dir==='TF' ? -1 : 1,lanes,parking:width>=8 && !limited ? [-half+1,half-1] : [],
        major:width>=13, noParking:limited || width<8, sidewalk:width>=13?4.2:3.0, limited,
        runPhase:(id+i)%2, ...extent([x,z,bx,bz],half+8), legs:[] };
      const cell=own((x+bx)/2,(z+bz)/2);
      if (/^ALLEY$/i.test(s.name) && len>=6) {
        const local=(a,b)=>[(a-x)*lateral[0]+(b-z)*lateral[1],(a-x)*forward[0]+(b-z)*forward[1]];
        cell.alleys.push({...s,point:(o,t)=>point(t,o),local,hero:false});
        continue;
      }
      cell.streets.push(s);
      if (!motor || limited) { s.pathOnly = !motor; continue; }
      const n0=nodeAt(x,z), n1=nodeAt(bx,bz);
      const a={s,n:n0,v:forward,dir:1,cuts:[0,0]}, b={s,n:n1,v:mul(forward,-1),dir:-1,cuts:[0,0]};
      n0.legs.push(a); n1.legs.push(b); s.legs=[a,b]; streets.push(s);
    }
  });

  for (const n of nodes.values()) {
    const legs = n.legs.sort((a,b)=>Math.atan2(a.v[1],a.v[0])-Math.atan2(b.v[1],b.v[0]));
    if (legs.length<2 || map.core(...n.p)) continue;
    for (const a of legs) {
      const crossStreet = legs.find(b=>a.s.name !== b.s.name && Math.abs(cross(a.v,b.v)) > .45);
      if (crossStreet) a.cross = crossStreet.s.half / Math.abs(cross(a.v,crossStreet.v));
    }
    const cell = own(...n.p);
    const corners = [];
    for (let i=0;i<legs.length;i++) {
      const a=legs[i], b=legs[(i+1)%legs.length], den=cross(a.v,b.v);
      if (den<.38 || a.s.name===b.s.name || !a.cross || !b.cross) continue;
      const an=left(a.v), bn=mul(left(b.v),-1);
      const ao=mul(an,a.s.half), bo=mul(bn,b.s.half), diff=add(bo,mul(ao,-1));
      const ta=cross(diff,b.v)/den, tb=cross(diff,a.v)/den;
      const q=add(n.p,add(ao,mul(a.v,ta)));
      const c=add(q,mul(add(an,bn),R_CORNER/(1+dot(an,bn))));
      const da=dot(add(c,mul(n.p,-1)),a.v), db=dot(add(c,mul(n.p,-1)),b.v);
      const reach=6.2;
      if (da<0 || db<0 || da+reach>a.s.to*.55 || db+reach>b.s.to*.55) continue;
      a.cuts[a.dir>0?1:0]=da+reach; b.cuts[b.dir>0?0:1]=db+reach;
      const p0=add(c,mul(an,-R_CORNER)), p1=add(c,mul(bn,-R_CORNER));
      const ar0=Math.atan2(-an[1],-an[0]), angle=Math.acos(Math.max(-1,Math.min(1,dot(an,bn))));
      const arc={type:'arc',q,len:angle*R_CORNER,o:mul(an,-1),d:mul(bn,-1),at:t=>{
        const th=ar0-t/R_CORNER, nx=Math.cos(th), nz=Math.sin(th);
        return [c[0]+R_CORNER*nx,c[1]+R_CORNER*nz,nx,nz];
      }};
      const ramps=[{s0:reach,hw:.9,fl:.55,lip:.012,kind:'ped',end:0},{s0:reach+arc.len,hw:.9,fl:.55,lip:.012,kind:'ped',end:1}];
      addChain(cell,()=>chain(a.s,[segLine(add(p0,mul(a.v,reach)),p0,arc.o,a.s.sidewalk),{...arc},segLine(p1,add(p1,mul(b.v,reach)),arc.d,b.s.sidewalk)],ramps,H,2));
      corners.push({a,b,c,q,nx:(arc.o[0]+arc.d[0]),nz:(arc.o[1]+arc.d[1])});
    }
    if (corners.length && legs.length>=3) {
      const a=legs.reduce((best,l)=>Math.abs(l.v[0])>Math.abs(best.v[0])?l:best,legs[0]);
      const b=legs.find(l=>Math.abs(cross(a.v,l.v))>.68);
      if (b) {
        const u=mul(a.v,a.v[0]<0?-1:1), v=mul(b.v,cross(u,b.v)<0?-1:1);
        const det=cross(u,v);
        const frame={to:(x,z)=>add(n.p,add(mul(u,x),mul(v,z))),
          dir:(x,z)=>add(mul(u,x),mul(v,z)),
          from:(x,z)=>{const p=[x-n.p[0],z-n.p[1]];return [cross(p,v)/det,cross(u,p)/det];}};
        const it={id:n.id,x:0,z:0,halfX:b.s.half/det,halfZ:a.s.half/det,world:n.p,frame};
        cell.intersections.push(it);
        junctions.set(n.id,it);
        for (const p of corners) {
          const local=frame.from(...p.q), sx=Math.sign(local[0]), sz=Math.sign(local[1]);
          const xa=Math.abs(cross(u,p.a.v))<Math.abs(cross(u,p.b.v))?p.a:p.b, za=xa===p.a?p.b:p.a;
          const alias=(l,axis,t)=>({...l.s,axis,oneway:l.s.oneway*Math.sign(dot(l.s.forward,t))});
          cell.corners.push({inter:it,q:local,c:frame.from(...p.c),o:[sx,0],d:[0,sz],sx,sz,
            streetA:alias(xa,'x',u),streetB:alias(za,'z',v)});
        }
      }
    }
  }
  for (const s of streets) {
    const [a,b]=s.legs;
    const a0=Math.min(s.to/2,a.cross??0), b0=Math.max(s.to/2,s.to-(b.cross??0));
    s.runs = b0-a0>2 ? [{a:a0,b:b0,a0,b0}] : [];
    const cell=own(...s.point(s.to/2,0));
    for (const side of [-1,1]) {
      const start=a.cuts[side<0?0:1] || a0, end=s.to-b.cuts[side<0?1:0] || b0;
      const t1=Math.min(b0+4,end);
      if (t1<=start+.1) continue;
      const o=mul(s.lateral,-side), lateral=side*s.half;
      const lo=s.point(start,lateral), hi=s.point(t1,lateral);
      if (map.core(...s.point((start+t1)/2,lateral))) continue;
      addChain(cell,()=>chain(s,[segLine(side>0?lo:hi,side>0?hi:lo,o,s.sidewalk)],[],H,2));
    }
  }
  return {clear,junctions};
}
