import * as T from 'three';
import { extent, inside } from '../data/manhattan.js';
import { rectangleIndex } from '../core/rectangle_index.js';
import { describeLot, surveyedFacades } from './island/buildings.js';
import { surfaceTile } from './island/streets.js';
import { surveyStreets } from './island/survey-streets.js';
import { makeStreaming, coverage } from './stream.js';
import { tagSmallCasters } from '../render/shadows.js';
import { kerbTriangles } from './street/layout.js';
import { alleyY, kerbHeight } from '../core/ground.js';
import { ensureBreakables } from './breakables.js';

const SIZE=256;
// Survey sectors use the same distance and time fade as Midtown's city cells.
export const STREET_TILE=96;
const SKYLINE_RANGE=1300;
function trace(g,p) {
  g.beginPath(); g.moveTo(p[0],p[1]);
  for (let i=2;i<p.length;i+=2) g.lineTo(p[i],p[i+1]);
}

export function paint(g,map,roads,parks) {
  g.save();
  trace(g,map.coast); g.clip();
  g.fillStyle='#44484a'; g.fill();
  g.fillStyle='#45604e';
  for (const p of parks) { trace(g,p); g.fill(); }
  g.lineJoin=g.lineCap='round';
  for (const road of roads) {
    g.strokeStyle=road.width<=3?'#a39880':'#94999b';
    g.lineWidth=road.width;
    trace(g,road.p); g.stroke();
  }
  g.restore();
}

// Static footprints use the same uniform collision grid as Midtown and the car
// physics patches. Subdivide sloping boundaries to keep boxes out of the road.
function wall(collision,p,tag,top) {
  for (let i=2;i<p.length;i+=2) {
    const x=p[i-2], z=p[i-1], dx=p[i]-x, dz=p[i+1]-z;
    if (tag==='barrier' && x===-1341 && !dx && Math.abs(z)<=490) continue;
    const n=Math.max(1,Math.ceil(Math.min(Math.abs(dx),Math.abs(dz))/2));
    for(let k=0;k<n;k++) {
      const a=x+dx*k/n,b=z+dz*k/n,u=a+dx/n,v=b+dz/n;
      collision.addBox({minX:Math.min(a,u)-.14,maxX:Math.max(a,u)+.14,
        minZ:Math.min(b,v)-.14,maxZ:Math.max(b,v)+.14,y0:-20,y1:top,tag});
    }
  }
}

// Cut out the authored district in geometry. A texture mask alone leaves
// coplanar triangles in depth passes. Every tile shares the same edge samples.
export function groundGeometry(x,z,map,gradeY) {
  const step=map.terrain.cellM/2;
  const axis=(origin,edges)=>{
    const cuts=Array.from({length:SIZE/step+1},(_,i)=>origin+i*step);
    for(const e of edges) if(e>origin && e<origin+SIZE && !cuts.includes(e)) cuts.push(e);
    return cuts.sort((a,b)=>a-b);
  };
  const [minX,minZ,maxX,maxZ]=map.coreBounds;
  const xs=axis(x,[minX,maxX]), zs=axis(z,[minZ,maxZ]);
  const positions=[],uv=[],indices=[],stride=xs.length;
  for(let j=0;j<zs.length;j++) for(let i=0;i<xs.length;i++){
    const a=xs[i], b=zs[j], k=j*stride+i;
    positions.push(a,gradeY(a,b)-.023,b);
    uv.push((a-x)/SIZE,1-(b-z)/SIZE);
    if(!i || !j || map.core((a+xs[i-1])/2,(b+zs[j-1])/2)) continue;
    indices.push(k-stride-1,k-1,k-stride,k-1,k,k-stride);
  }
  const geo=new T.BufferGeometry();
  geo.setAttribute('position',new T.Float32BufferAttribute(positions,3));
  geo.setAttribute('uv',new T.Float32BufferAttribute(uv,2));
  geo.setIndex(indices); geo.computeVertexNormals();
  return geo;
}

function dispose(group) {
  group.removeFromParent();
  group.traverse(o => {
    if (!o.isMesh) return;
    if (o.isInstancedMesh) o.dispose();
    if (o.name.startsWith('props_model_') || o.name.startsWith('breakable_')) return;
    o.geometry.dispose();
    if (o.name==='props_scraps' || o.name==='props_cans' || o.name==='props_beacons') o.material.dispose();
  });
}

const distanceToTile = (x,z,c,size) => Math.hypot(
  Math.max(c.x-x,x-(c.x+size),0), Math.max(c.z-z,z-(c.z+size),0),
);
const bin = (x,size) => Math.floor(x/size)*size;

function parkSites(G,x,z,parks) {
  if (!parks.length) return [];
  const r = G.rng.fork('Manhattan park ' + x + ',' + z), map = G.level.island;
  const sites = [];
  for (let j=0;j<SIZE;j+=18) for (let i=0;i<SIZE;i+=18) {
    const a=x+i+r.range(2,15), b=z+j+r.range(2,15);
    if (a>=x+SIZE || b>=z+SIZE || map.core(a,b) || map.roadAt(a,b).d<3 ||
        !inside(map.coast,a,b) || !parks.some(p=>a>=p.minX && a<=p.maxX && b>=p.minZ && b<=p.maxZ && inside(p.p,a,b))) continue;
    if (r.chance(.13)) continue;
    const y=G.gradeY(a,b), s=r.range(.7,1.4);
    sites.push({x:a,y,z:b,s,rot:r.range(0,Math.PI*2),
      trunk:{minX:a-.23*s,maxX:a+.23*s,minZ:b-.23*s,maxZ:b+.23*s,y0:y,y1:y+6*s,tag:'prop'}});
  }
  return sites;
}

function parkTrees(G,x,z,sites,group) {
  if (!sites.length) return;
  const r=G.rng.fork('Manhattan park crowns ' + x + ',' + z);
  const broadleaf = new T.IcosahedronGeometry(1,1), wood = new T.CylinderGeometry(.14,.27,1,7);
  const p=broadleaf.attributes.position;
  for (let i=0;i<p.count;i++) {
    const a=p.getX(i), b=p.getY(i), c=p.getZ(i);
    const w=1+.085*Math.sin(13*a+11*b)*Math.cos(15*c-8*a);
    p.setXYZ(i,a*w,b*w,c*w);
  }
  const crowns=new T.InstancedMesh(broadleaf,G.mats.get('leaves'),sites.length*4);
  const stems=new T.InstancedMesh(wood,G.mats.get('bark'),sites.length*4);
  const m=new T.Matrix4(), branch=new T.Vector3(), base=new T.Vector3(), up=new T.Vector3(0,1,0);
  const q=new T.Quaternion(), scale=new T.Vector3(), color=new T.Color();
  sites.forEach(({x:a,y,z:b,s,rot},i) => {
    stems.setMatrixAt(i*4,m.makeScale(s,6*s,s).setPosition(a,y+2.98*s,b));
    const height=r.range(5.1,7.2)*s, autumn=r.range(.58,1.18);
    for (let j=0;j<4;j++) {
      const theta=j*2.1+rot, reach=j===3 ? 0 : r.range(1.55,2.5)*s;
      const dx=reach*Math.cos(theta), dz=reach*Math.sin(theta);
      const top=height+(j===3?1.8*s:0);
      m.makeScale(r.range(1.7,2.7)*s,r.range(1.8,2.7)*s,r.range(1.7,2.5)*s).setPosition(a+dx,y+top,b+dz);
      crowns.setMatrixAt(i*4+j,m);
      color.setRGB(autumn,r.range(.6,1),r.range(.45,.78));
      crowns.setColorAt(i*4+j,color);
      if (j<3) {
        branch.set(dx,top-3.65*s,dz);
        scale.set(s*.47,branch.length(),s*.47);
        base.set(a+dx*.5,y+3.65*s+branch.y*.5,b+dz*.5);
        stems.setMatrixAt(i*4+j+1,m.compose(base,q.setFromUnitVectors(up,branch.normalize()),scale));
      }
    }
  });
  crowns.castShadow = stems.castShadow = true;
  crowns.receiveShadow = stems.receiveShadow = true;
  crowns.name = 'Manhattan park canopies'; stems.name = 'Manhattan park trunks';
  group.add(crowns,stems);
}

export function create(G,proxy) {
  const map=G.level.island, cells=new Map(), floors=new Map();
  function getCell(x,z) {
    const key=x+','+z;
    if (!cells.has(key)) {
      const cityRange = G.level.cells?.find(c=>c.id.startsWith('w'))?.range ?? 150;
      cells.set(key,{x,z,minX:x,minZ:z,maxX:x+STREET_TILE,maxZ:z+STREET_TILE,
        range:cityRange,lots:[],streets:[],chains:[],intersections:[],corners:[],alleys:[],objs:[]});
    }
    return cells.get(key);
  }
  const water=new T.Mesh(new T.PlaneGeometry(40000,40000).rotateX(-Math.PI/2),
    new T.MeshStandardMaterial({color:0x274957,roughness:.32}));
  water.position.y=G.level.river.waterY; G.scene.add(water);
  wall(G.collision,map.coast,'barrier',10);
  const footprints=[];
  for (const [h,p] of map.buildings) {
    const e=extent(p), x=(e.minX+e.maxX)/2,z=(e.minZ+e.maxZ)/2,y=G.gradeY(x,z);
    let low=y, high=y;
    for(let i=0;i<p.length;i+=2) {
      const ground=G.gradeY(p[i],p[i+1]);
      low=Math.min(low,ground); high=Math.max(high,ground);
    }
    const top=Math.max(y+h,high+2);
    const lot=describeLot(G,{...e,p,top,y,x,z,h:top-y,foot:low-3,seed:footprints.length+1});
    getCell(bin(x,STREET_TILE),bin(z,STREET_TILE)).lots.push(lot);
    footprints.push(lot);
  }
  const lotsAt=rectangleIndex(footprints,64);
  const facades=surveyedFacades(G,lotsAt), owned = (x,z)=>getCell(bin(x,STREET_TILE),bin(z,STREET_TILE));
  const {clear,junctions}=surveyStreets(map,G.level.curbH,owned,lotsAt);
  map.junctions=junctions;
  const supports=rectangleIndex([...cells.values()].filter(c=>c.chains.length||c.alleys.length).map(c=>{
    const bounds=[c.x-20,c.z-20,c.maxX+20,c.maxZ+20,...c.kerbBounds ?? []];
    for (const a of c.alleys) bounds.push(a.minX,a.minZ,a.maxX,a.maxZ);
    return {c,...extent(bounds)};
  }),128);
  // Kerb height indexes of the cells asked about last. The crowd and the traffic stay within a few blocks of the
  // player, so this many covers them all; an older cell is indexed again if somebody returns to it.
  const KERB_CELLS=96, kerbCells=new Set();
  let kerbClock=0;
  function kerbHeights(c) {
    c.kerbUsed=++kerbClock;
    if (c.kerbY) return c.kerbY;
    if (kerbCells.size>=KERB_CELLS) {
      let old=null;
      for (const o of kerbCells) if (!old || o.kerbUsed<old.kerbUsed) old=o;
      old.kerbY=null; kerbCells.delete(old);
    }
    kerbCells.add(c);
    return c.kerbY=kerbHeight(kerbTriangles({level:G.level,blocks:c.chains.map(make=>make())},true),undefined);
  }
  map.supportAt=(x,z)=>{
    for (const {c} of supports(x,z)) {
      for (const a of c.alleys) {
        const [o,t]=a.local(x,z);
        if(t>=a.from&&t<=a.to&&Math.abs(o)<=a.half) return alleyY(G.level,a,o,t);
      }
      const h=kerbHeights(c)(x,z);
      if (h != null) return h;
    }
    if (map.roadAt(x,z).d>0) return 0;
    return undefined;
  };
  const props = G.props?.buildCell, street = G.street?.buildCell, buildings = G.buildings?.facadeKit?.buildCell;
  const breakables = ensureBreakables(G);
  const parks=rectangleIndex(map.parks.map(p=>({...extent(p),p})),SIZE), treeCells=new Map();
  function treesAt(x,z) {
    const key=x+','+z;
    if (!treeCells.has(key)) treeCells.set(key,parkSites(G,x,z,parks(x,z)));
    return treeCells.get(key);
  }
  G.collision.setStaticCellProvider((x,z,size)=>{
    const found=[];
    for (const lot of lotsAt(x,z)) {
      if (lot.maxX<x || lot.maxZ<z || lot.minX>=x+size || lot.minZ>=z+size) continue;
      if (!lot.walls) {
        const {p,top,minX,minZ,maxX,maxZ}=lot;
        let twiceArea=0;
        for(let i=2;i<p.length;i+=2) twiceArea+=p[i]*p[i-1]-p[i-2]*p[i+1];
        lot.walls=[];
        if (Math.abs(twiceArea)>1.82*(maxX-minX)*(maxZ-minZ))
          lot.walls.push({minX,minZ,maxX,maxZ,y0:-20,y1:top,tag:'building'});
        else wall({addBox:b=>lot.walls.push(b)},p,'building',top);
      }
      for(const b of lot.walls) if(b.maxX>=x && b.maxZ>=z && b.minX<x+size && b.minZ<z+size) found.push(b);
    }
    return found;
  });
  const roads=rectangleIndex(map.roads,SIZE);
  function onLand(x,z,size) {
    for (let i=0;i<map.coast.length;i+=2) {
      if(map.coast[i]>=x && map.coast[i]<=x+size && map.coast[i+1]>=z && map.coast[i+1]<=z+size) return true;
    }
    return inside(map.coast,x+size*.5,z+size*.5);
  }
  function addFloor(c) {
    if (!onLand(c.x,c.z,SIZE)) return;
    const geo=groundGeometry(c.x,c.z,map,G.gradeY);
    if (!geo.index.count) { geo.dispose(); return; }
    const green=parks(c.x,c.z);
    c.floor=surfaceTile(G,c.x,c.z,SIZE,geo,roads(c.x,c.z),green.map(a=>a.p));
    const foliage=new T.Group(), patches=new Map();
    for (const site of treesAt(c.x,c.z)) {
      const cell=owned(site.x,site.z);
      if (!patches.has(cell)) patches.set(cell,[]);
      patches.get(cell).push(site);
    }
    for (const [cell,sites] of patches) {
      const patch=new T.Group();
      parkTrees(G,c.x,c.z,sites,patch);
      cell.parkFoliage ??= new Set();
      cell.parkFoliage.add(patch);
      c.treeGroups ??= [];
      c.treeGroups.push([cell,patch]);
      foliage.add(patch);
    }
    c.foliage=foliage;
    c.floor.group.add(foliage); G.scene.add(c.floor.group);
    shadowGroup(foliage);
  }
  let ready=false;
  function shadowGroup(group) {
    tagSmallCasters(group);
    group.traverse(o=>{ if (o.isMesh && o.castShadow) {
      o.userData.islandShadow=true;
      o.castShadow=(G.tod?.cur.sun?.intensity ?? 1)>=1;
    } });
  }
  let shadowSun=null;
  G.tod?.on(p=>{
    const sun=(p.sun?.intensity ?? 1)>=1;
    if (!ready || sun===shadowSun) return;   // (called often while the clock runs: walk the city only when it changes)
    shadowSun=sun;
    for (const c of stream.active) c.payload?.group.traverse(o=>{
      if (o.userData.islandShadow) o.castShadow=sun;
    });
    for (const c of floors.values()) c.foliage?.traverse(o=>{
      if (o.userData.islandShadow) o.castShadow=sun;
    });
  },'Manhattan shadows');
  function* contents(c) {
    const group = new T.Group(), facadeGroup = new T.Group(), streetGroup = new T.Group(), propGroup = new T.Group();
    group.name = 'Surveyed city '+c.x+','+c.z;
    facadeGroup.name = 'buildings'; streetGroup.name='Street detail'; propGroup.name='Street props';
    group.add(facadeGroup,streetGroup,propGroup);
    const lights = [], colliders = [], items = [];
    const render = Object.create(G.render);
    render.addLight = o => {
      const h=G.render.addLight(o);
      if (h) { lights.push({h,on:h.on}); h.on=false; }
      return h;
    };
    const collision = Object.create(G.collision);
    for (const name of ['addCircle','addBox']) collision[name]=spec=>{
      const item=G.collision[name](spec); colliders.push(item); return item;
    };
    const level = { ...G.level, streets:c.streets, alleys:c.alleys, blocks:[], intersections:c.intersections,
      lots:c.lots, propZone:null, trees:true, life:null, river:null, yards:[], surveyedTrees:[] };
    const rng = G.rng.fork('survey '+c.x+','+c.z);
    const cellBreakables = Object.create(breakables);
    cellBreakables.add = (...args) => { const item=breakables.add(...args); items.push(item); return item; };
    const world = {...G,level,rng,terrain:map.terrain,render,collision,lod:null,breakables:cellBreakables};
    let streetData;
    let assembled=false;
    const disposeCell=()=>{
      for (const {h} of lights) h.remove();
      for (const item of colliders) G.collision.remove(item);
      breakables.removeItems(items);
      dispose(group);
      streetData?.releaseNames();
      for (const patch of c.parkFoliage ?? []) patch.visible=true;
    };
    try {
      streetData=street?.(world,{level,blocks:c.chains.map(make=>make()),corners:c.corners,aprons:[]},streetGroup,clear);
      yield;
      const bld=buildings ? yield* buildings(c.lots,facadeGroup,{...facades,world:{...world,rng:G.rng}}) : null;
      yield;
    const parkSites=[];
    for(let x=bin(c.x,SIZE);x<c.maxX;x+=SIZE) for(let z=bin(c.z,SIZE);z<c.maxZ;z+=SIZE) {
      for (const s of treesAt(x,z)) if(s.x>=c.x&&s.x<c.maxX&&s.z>=c.z&&s.z<c.maxZ) parkSites.push(s);
    }
    const propsData=props?.({...world,street:streetData,level:{...level,streets:c.streets.filter(s=>!s.pathOnly&&!s.limited)}},
      propGroup,{clear,parkSites});
    shadowGroup(group); G.scene.add(group);
    for (const {h,on} of lights) h.on=on;
    const facadeEntries=facadeGroup.children.map(obj=>({obj,mode:'detail',range:c.range,source:obj.material}));
    const objs = [...facadeEntries,{obj:streetGroup,mode:'detail',range:120},{obj:propGroup,mode:'detail',range:100}];
    assembled=true;
    return {group,bld,streetData,propsData,objs,update(dt) {
      streetData?.update(dt); propsData?.update(dt);
      for (const patch of c.parkFoliage ?? []) patch.visible=coverage(c.dist,100,c.ready)<1;
    },dispose() {
      for (const o of objs) o.fade?.dispose();
      disposeCell();
    }};
    } finally { if (!assembled) disposeCell(); }
  }

  // Park foliage can be far from the nearest street. Create cells for the
  // interiors as well as for the roads and buildings around their edges.
  for (const p of map.parks) {
    const e=extent(p);
    for(let x=bin(e.minX,STREET_TILE);x<=e.maxX;x+=STREET_TILE)
      for(let z=bin(e.minZ,STREET_TILE);z<=e.maxZ;z+=STREET_TILE)
        if(!map.core(x+STREET_TILE/2,z+STREET_TILE/2) && inside(p,x+STREET_TILE/2,z+STREET_TILE/2)) getCell(x,z);
  }
  for (const c of cells.values()) c.generate = () => contents(c);
  const stream = makeStreaming(G,[...cells.values()]);
  ready=true;
  let lastX=Infinity,lastZ=Infinity;
  const skyIndex=rectangleIndex([...cells.values()].filter(c=>c.lots.length).map(c=>({c,minX:c.minX-SKYLINE_RANGE,
    minZ:c.minZ-SKYLINE_RANGE,maxX:c.maxX+SKYLINE_RANGE,maxZ:c.maxZ+SKYLINE_RANGE})),256);
  const skyline=new Set();
  function update(dt=G.time?.realDt ?? 1/60) {
    const {x,z}=G.camera.position, displacement=Math.hypot(lastX-x,lastZ-z);
    if (displacement>=22) {
      lastX=x; lastZ=z;
      for(let a=bin(x-560,SIZE);a<=x+560;a+=SIZE) for(let b=bin(z-560,SIZE);b<=z+560;b+=SIZE) {
        const k=a+','+b;
        if (floors.has(k)) continue;
        const c={x:a,z:b};
        if (distanceToTile(x,z,c,SIZE)<560) { floors.set(k,c); addFloor(c); }
      }
      for(const [key,c] of floors) if(distanceToTile(x,z,c,SIZE)>710) {
        for (const [cell,patch] of c.treeGroups ?? []) cell.parkFoliage.delete(patch);
        c.foliage && dispose(c.foliage); c.floor?.dispose(); floors.delete(key);
      }
      const wanted = new Set(skyIndex(x,z).map(o=>o.c).filter(c=>distanceToTile(x,z,c,STREET_TILE)<SKYLINE_RANGE));
      for (const c of skyline) if(!wanted.has(c)) {
        c.far?.fade?.dispose(); dispose(c.mesh); c.mesh=null; c.far=null;
        c.objs=c.payload?.objs ?? []; skyline.delete(c);
      }
      for (const c of wanted) if(!c.mesh) {
        c.mesh=proxy(c.lots); G.scene.add(c.mesh); skyline.add(c);
        if (buildings) {
          c.far={obj:c.mesh,mode:'far',range:c.range,source:c.mesh.material};
          c.objs=[...(c.payload?.objs ?? []),c.far];
        }
      }
    }
    stream.update(x,z,dt);
    for (const c of skyline) {
      const d=distanceToTile(x,z,c,STREET_TILE);
      c.mesh.visible=!buildings || coverage(d,c.range,c.ready??0)<1;
    }
  }
  return {update,stream};
}
