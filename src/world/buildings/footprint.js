import * as THREE from 'three';
import { inside } from '../../data/manhattan.js';

export function polygonFaces(p) {
  let area = 0;
  for (let i = 2; i < p.length; i += 2) area += p[i - 2] * p[i + 1] - p[i] * p[i - 1];
  // Clockwise in scene XZ, viewed from above. Keep adjacent faces in ring order.
  const ring = [];
  for (let i = 0; i < p.length - 2; i += 2) ring.push([p[i], p[i + 1]]);
  if (area > 0) ring.reverse();
  return ring.flatMap(([x,z], i) => {
    const [bx,bz] = ring[(i + 1) % ring.length], dx = bx - x, dz = bz - z;
    const len = Math.hypot(dx, dz);
    if (!len) return [];
    const rx = dx / len, rz = dz / len;
    return [{ x, z, rx, rz, nx: -rz, nz: rx, len }];
  });
}

export function roofPolygon(B, key, p, y) {
  const ring = [];
  for (let i = 0; i < p.length - 2; i += 2) ring.push(new THREE.Vector2(p[i], p[i + 1]));
  const triangles = THREE.ShapeUtils.triangulateShape(ring, []);
  const buf = B.buf(key), start = buf.n;
  for (const v of ring) {
    buf.pos.push(v.x, B.grade + y, v.y); buf.nor.push(0,1,0); buf.uv.push(v.x,v.y); buf.n++;
  }
  for (const [a,b,c] of triangles) {
    const ab = ring[b].clone().sub(ring[a]), ac = ring[c].clone().sub(ring[a]);
    if (ab.cross(ac) > 0) buf.idx.push(start+a,start+c,start+b);
    else buf.idx.push(start+a,start+b,start+c);
  }
}

// Largest rectangle in a sampled occupancy grid. The roof deck itself uses
// the footprint, and the clear rectangle hosts the standard rooftop equipment.
export function roofInterior(p, {minX,minZ,maxX,maxZ}) {
  const nx = Math.min(24, Math.max(1, Math.ceil(maxX-minX)));
  const nz = Math.min(24, Math.max(1, Math.ceil(maxZ-minZ)));
  const dx = (maxX-minX)/nx, dz = (maxZ-minZ)/nz, heights = new Uint8Array(nx);
  let best = 0, rect = {minX,maxX:minX,minZ,maxZ:minZ};
  for (let row = 0; row < nz; row++) {
    for (let col = 0; col < nx; col++) {
      const x = minX + col*dx, z = minZ + row*dz;
      const valid = [[.05,.05],[.95,.05],[.05,.95],[.95,.95],[.5,.5]]
        .every(([u,v]) => inside(p,x+u*dx,z+v*dz));
      heights[col] = valid ? heights[col]+1 : 0;
    }
    for (let a = 0; a < nx; a++) {
      let h = heights[a];
      for (let b = a; b < nx && h; b++) {
        h = Math.min(h,heights[b]);
        if ((b-a+1)*h <= best) continue;
        best = (b-a+1)*h;
        rect = {minX:minX+a*dx,maxX:minX+(b+1)*dx,minZ:minZ+(row-h+1)*dz,maxZ:minZ+(row+1)*dz};
      }
    }
  }
  return rect;
}
