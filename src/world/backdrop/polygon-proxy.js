import * as THREE from 'three';
import { polygonFaces, roofPolygon } from '../buildings/footprint.js';
import { FLOOR_H, GROUND_H, STYLES } from '../buildings/styles.js';
import { Batch, Frame } from '../buildings/batch.js';

export function polygonProxy(lots, material) {
  const batch = new Batch(), key = 'shell', out = batch.buf(key);
  const locals = [], colors = [], windows = [], ext = [], c = new THREE.Color();
  for (const lot of lots) {
    const P = new Batch(batch.map,lot.grade);
    const profile = STYLES[lot.style], style = profile.curtain ? 2 : profile.ribbon ? 1 : 0;
    c.setHex(lot.wallTint);
    const attach = (count, w, roof, u = 0) => {
      for (let i=0;i<count;i++) {
        locals.push(roof ? 0 : i===1 || i===2 ? w : 0, out.pos[(out.n-count+i)*3+1]-lot.grade, roof ? 1 : u);
        colors.push(c.r,c.g,c.b,style);
        windows.push(lot.seed%4096,FLOOR_H,(profile.bay[0]+profile.bay[1])/2,profile.litP);
        ext.push(GROUND_H,lot.height,w,30);
      }
    };
    for (const {x,z,rx,rz,nx,nz,len} of polygonFaces(lot.p)) {
      const F = new Frame(P,x,z,rx,rz,nx,nz,len);
      F.faceD(key,0,0,len,lot.footing-lot.grade,lot.height);
      attach(4,len,false,0);
    }
    const first = out.n;
    roofPolygon(P,key,lot.p,lot.height);
    attach(out.n-first,1,true);
  }
  const geometry = new THREE.BufferGeometry();
  for (const [name, values, width] of [['position',out.pos,3],['normal',out.nor,3],['facadeLocal',locals,3],['iCol',colors,4],['iPar',windows,4],['iExt',ext,4]]) {
    geometry.setAttribute(name,new THREE.Float32BufferAttribute(values,width));
  }
  geometry.setIndex(out.n>65535 ? new THREE.Uint32BufferAttribute(out.idx,1) : new THREE.Uint16BufferAttribute(out.idx,1));
  geometry.computeBoundingSphere();
  const mesh = new THREE.Mesh(geometry,material);
  mesh.name = 'backdrop_proxies@survey'; mesh.renderOrder = -12;
  return mesh;
}
