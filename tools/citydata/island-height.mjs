// NYC bare earth, 16 US survey foot overview. Same datum and frame as Midtown.
import { fromUrl } from 'geotiff';
import { readFileSync, writeFileSync, existsSync, mkdirSync } from 'node:fs';
import { gunzipSync } from 'node:zlib';
import sources from './sources.json' with {type:'json'};
import frame from './frame.json' with {type:'json'};
import { Frame } from './lib/frame.mjs';
import { windowsFor, toFeet, FOOT } from './lib/lidar.mjs';
import { sha256 } from './lib/store.mjs';

const src=sources.rasters.lidar, f=new Frame(frame);
const map=JSON.parse(gunzipSync(readFileSync('public/assets/world/manhattan.bin')));
const files=new Set();
for(let i=0;i<map.coast.length;i+=2)
  for(const r of windowsFor(f,src,...f.tileOf(map.coast[i],map.coast[i+1]))) files.add(r.file);
const sheets=[];
mkdirSync("citydata/raw/lidar",{recursive:true});
for(const file of [...files].sort()) {
  const [west,north,w,h]=src.sheets[file], cols=Math.ceil(w/16), rows=Math.ceil(h/16);
  const path='citydata/raw/lidar/'+file+'.overview4';
  if(!existsSync(path)) {
    const t=await fromUrl(src.base+file,{allowFullFile:false});
    const full=await t.getImage(), img=await t.getImage(Math.min(4,(await t.getImageCount())-1));
    if(full.getGeoKeys().VerticalCSTypeGeoKey!==6360 || full.getGeoKeys().ProjectedCSTypeGeoKey!==6539 ||
       img.getWidth()<cols || img.getHeight()<rows) throw Error(file+' changed');
    const [samples]=await img.readRasters({width:cols,height:rows,resampleMethod:"bilinear"});
    writeFileSync(path,samples);
  }
  const bytes=readFileSync(path);
  if(bytes.length!==cols*rows*4) throw Error('Bad lidar cache '+path);
  sheets.push({file,west,north,w,h,cols,rows,samples:new Float32Array(bytes.buffer,bytes.byteOffset,cols*rows),hash:sha256(bytes)});
  console.log(file,cols,rows);
}

// Average neighboring bare-earth samples to remove isolated lidar spikes.
// Preserve hills and cuts, soften sub-block steps where driveways meet roads.
const cellM=8, pad=512;
const [left,top,right,bottom]=map.bounds;
const x0=Math.floor(left/256)*256-pad,z0=Math.floor(top/256)*256-pad;
const cols=Math.ceil((right+pad-x0)/cellM)+1,rows=Math.ceil((bottom+pad-z0)/cellM)+1;
const cm=new Int16Array(cols*rows);
function sample(x,z) {
  const [e,n]=toFeet(f,x,z);
  const sheet=sheets.find(s=>e>=s.west && e<s.west+s.w && n<=s.north && n>s.north-s.h);
  if(!sheet) return 0;
  const i=Math.floor((e-sheet.west)*sheet.cols/sheet.w);
  const j=Math.floor((sheet.north-n)*sheet.rows/sheet.h);
  const height=sheet.samples[j*sheet.cols+i]*FOOT;
  return height>0 ? height : 0;
}
const raw=new Float32Array(cols*rows);
for(let j=0;j<rows;j++) for(let i=0;i<cols;i++) raw[j*cols+i]=sample(x0+i*cellM,z0+j*cellM);
const kernel=[1,4,6,4,1];
for(let j=0;j<rows;j++) for(let i=0;i<cols;i++){
  let sum=0,weight=0;
  for(let dz=-2;dz<=2;dz++) for(let dx=-2;dx<=2;dx++){
    const y=raw[(j+dz)*cols+i+dx];
    if(i+dx<0 || i+dx>=cols || !(y>0)) continue;
    const k=kernel[dx+2]*kernel[dz+2];
    sum+=y*k; weight+=k;
  }
  // Extend dry land slightly above the waterline at piers and survey gaps.
  cm[j*cols+i]=Math.round(f.elevationToY(Math.max(1,weight?sum/weight:0))*100);
}
// The bare-earth survey sees the bottom of cuts under viaducts and
// retaining walls alongside roads. The island uses one surface. Relax
// excessive steps only in grid cells crossed by vehicle lanes. A 17%
// component limit is a gameplay choice, not a measured street grade.
const lanes=new Set();
for(const [,width,p,dir] of map.roads) {
  if(!dir || dir==='NV' || width<6) continue;
  for(let i=2;i<p.length;i+=2) {
    const x=p[i-2],z=p[i-1],dx=p[i]-x,dz=p[i+1]-z;
    const steps=Math.ceil(Math.hypot(dx,dz)/2);
    for(let k=0;k<steps;k++){
      const a=Math.floor((x+dx*k/steps-x0)/cellM),b=Math.floor((z+dz*k/steps-z0)/cellM);
      lanes.add(b*cols+a);
    }
  }
}
const maxStep=Math.round(cellM*17);
function relax(a,b){
  const delta=cm[b]-cm[a];
  if(Math.abs(delta)<=maxStep) return;
  const shift=Math.sign(delta)*Math.ceil((Math.abs(delta)-maxStep)/2);
  cm[a]+=shift; cm[b]-=shift;
}
for(let pass=0;pass<32;pass++) for(const k of lanes){
  relax(k,k+1); relax(k,k+cols);
  relax(k+cols,k+cols+1); relax(k+1,k+cols+1);
}
const bytes=Buffer.from(cm.buffer);
const header={schemaVersion:1,region:'manhattan',kind:'terrain',encoding:'int16le-cm',
  bin:'manhattan.bin',binSha256:sha256(bytes),x0,z0,cols,rows,cellM,noData:-32768,
  navd88AtY0M:f.navd88AtY0M,dataset:src.dataset,
  inputs:Object.fromEntries(sheets.map(s=>[s.file,s.hash]))};
const dir='public/assets/world/terrain/';
if(existsSync(dir+'manhattan.json') && JSON.stringify(JSON.parse(readFileSync(dir+'manhattan.json')).inputs)!==JSON.stringify(header.inputs))
  throw Error('NOAA inputs changed. Review sheet hashes before replacing Manhattan terrain.');
writeFileSync(dir+header.bin,bytes);
writeFileSync(dir+'manhattan.json',JSON.stringify(header,null,2)+'\n');
console.log({cols,rows,highest:cm.reduce((a,b)=>Math.max(a,b))/100+f.navd88AtY0M});
