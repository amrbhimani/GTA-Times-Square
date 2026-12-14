// Run with node tools/kofi_v2/streetwear.mjs. Dimensions below in mm in
// the hero's bind pose. Each export attaches at the corresponding joint.
import {writeFileSync} from 'node:fs';
import * as T from 'three';
import {mergeGeometries, mergeVertices} from 'three/addons/utils/BufferGeometryUtils.js';
import {GLTFExporter} from 'three/addons/exporters/GLTFExporter.js';
import {REST} from '../../src/characters/rig.js';

globalThis.FileReader ??= class {
  async readAsArrayBuffer(blob) { this.result = await blob.arrayBuffer(); this.onloadend(); }
};
const wool = new T.MeshStandardMaterial({roughness: .88, vertexColors: true});
const frame = new T.MeshStandardMaterial({roughness: .29, metalness: .32, vertexColors: true});
const metal = new T.MeshStandardMaterial({color:0xe5b879, roughness:.29, metalness:.76});
const batches = new Map();
const {sin,cos,PI}=Math;
function add(mat,g,color){
  if(!batches.has(mat)) batches.set(mat,[]);
  if(g.index) g=g.toNonIndexed();
  g.deleteAttribute('uv');
  if(color){
    const c=new T.Color(color), a=new Float32Array(g.attributes.position.count*3);
    for(let i=0;i<a.length;i+=3)c.toArray(a,i);
    g.setAttribute('color',new T.BufferAttribute(a,3));
  }
  batches.get(mat).push(g);
}
function pipe(mat,pts,r,color,closed=false){
  const path=new T.CatmullRomCurve3(pts.map(p=>new T.Vector3(...p)),closed);
  add(mat,new T.TubeGeometry(path,Math.max(10,pts.length*2),r,7,closed),color);
}
async function save(bone) {
  const group=new T.Group();
  for(const [mat,parts] of batches){
    const g=mergeVertices(mergeGeometries(parts)), joint=REST[bone];
    g.scale(.001,.001,.001).translate(-joint.x,-joint.y,-joint.z);
    group.add(new T.Mesh(g,mat));
  }
  const bytes=await new GLTFExporter().parseAsync(group,{binary:true});
  writeFileSync(new URL('../../public/assets/characters/hero/'+bone+'_wear.glb',import.meta.url),new Uint8Array(bytes));
  batches.clear();
}
// Ring surface with shared normals and continuous shading round the seam.
function shell(mat,n,m,point) {
  const p=[],cols=[],idx=[],g=new T.BufferGeometry();
  for(let j=0;j<m;j++)for(let i=0;i<n;i++){
    const [x,y,z,c,k=1]=point(i/n*2*PI,j);
    p.push(x,y,z);cols.push(...new T.Color(c).multiplyScalar(k).toArray());
    if(j>0){const a=(j-1)*n+i,b=(j-1)*n+(i+1)%n;idx.push(a,b,a+n,b,b+n,a+n)}
  }
  g.setAttribute('position',new T.Float32BufferAttribute(p,3));
  g.setAttribute('color',new T.Float32BufferAttribute(cols,3));
  g.setIndex(idx);g.computeVertexNormals();add(mat,g);
}
// Cuffed watch cap. The rib spacing contracts over the crown.
const knit=[[1622,77,103],[1621,87,112],[1625,91,116],[1656,91,118],[1662,89,116],[1663,84,112],[1668,87,113],[1688,85,109],[1708,80,100],[1730,69,85],[1747,51,65],[1757,33,44],[1763,14,20],[1764,0,0]];
shell(wool,240,knit.length,(a,j)=>{
  const [y,w,d]=knit[j],c=cos(a),h=w/91,r=.75*cos(80*a)*h;
  return [(w+r)*sin(a),y+h*(30*c+3*sin(a)+2*sin(3*a)),54+(d+r)*c-14*(1-h)-Math.max(0,-c)*h*13,j<6?0x242932:0x20252c,
    (1+.16*cos(80*a))*(j===5?.5:1-.12*Math.pow(cos(3*a),16))];
});
add(wool,new T.BoxGeometry(32,19,3).rotateX(.12).translate(0,1671,172),0x121419);
for(let i=-1;i<=1;i++)add(wool,new T.BoxGeometry(4,10,1).rotateZ(-.39).translate(7*i,1671,174),i===1?0xe3984f:0xf4e8cd);
// Rounded acetate frames with a continuous smoke gradient and brass hinges.
for (const s of [-1,1]) {
  const shape=(a,t)=>{
    const bend=v=>Math.sign(v)*Math.abs(v)**.5;
    const y=bend(sin(a))*t, x=37+28*bend(cos(a))*t*(1+.085*y);
    return [s*x,1627+y*19,168-.0037*x*x+1.5*y-2*t*t];
  }
  const pts=Array.from({length:32},(_,i)=>shape(i*PI/16,1));
  pipe(frame,pts,2.8,0x171518,true);
  shell(frame,40,6,(a,j)=>[...shape(a*s,1-j/5),0x151e27,1+.65*sin(a*s)*(1-j/5)]);
  pipe(frame,[[s*64,1636,151],[s*72,1637,141],[s*78,1633,94],[s*79,1631,49],[s*76,1613,24]],2.9,0x1c1615);
  add(metal,new T.BoxGeometry(2,5,12).rotateY(-s*.28).translate(s*75,1636,135));
  add(metal,new T.SphereGeometry(2,10,8).translate(s*64,1637,154));
}
pipe(frame,[[-11,1634,166],[0,1637,169],[11,1634,166]],2.55,0x171518);
await save('head');
// Folded sweatshirt hood with a rolled lip, a layered lining and two cords.
const fold=[[1332,18,18,-116],[1358,75,38,-120],[1390,107,52,-118],[1414,119,55,-105],[1430,132,51,-128],[1454,136,69,-87],[1481,139,128,-45],[1504,129,148,-7],[1512,119,140,-7],[1508,108,119,-6],[1490,98,107,-10],[1440,83,102,-7]];
shell(wool,84,fold.length,(a,j)=>{
  const [y,w,d,z]=fold[j],c=cos(a),t=sin(a),wave=3*sin(4*a+j*.52)+1.5*cos(7*a-j*.6);
  return [(w+wave)*t,y+wave-(j>5?23*Math.max(0,c)**4:0),z+(d+wave)*c,
    j<9?0x53545a:0x292a30,[.44,.72,1,.68,.88,.77,.92,1,1,.78,.52,.36][j]];
});
for(const s of [-1,1]){
  const z=s===1?1292:1326;
  pipe(wool,[[s*78,1480,89],[s*64,1454,157],[s*55,1406,182],[s*53,1346,191],[s*50,z,197]],3,0xb6ada0);
  add(metal,new T.CylinderGeometry(3.4,3.4,14,10).translate(s*50,z-6,197));
}
await save('spine3');
