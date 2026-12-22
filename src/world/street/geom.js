// Geometry accumulation helpers for the street module. Everything static is appended into a
// handful of buffers (one per material) and turned into one mesh each, so the whole street
// network costs a couple of dozen draw calls.
import * as THREE from 'three';

const _v = new THREE.Vector3(), _n = new THREE.Vector3(), _nm = new THREE.Matrix3();

export class Buf {
  constructor({ uv = false, color = false, gradeY = null, grid = null } = {}) {
    this.gradeY = gradeY;
    this.grid = grid;
    this.p = []; this.n = []; this.i = [];
    this.uv = uv ? [] : null; this.c = color ? [] : null;
    this.count = 0;
    // current vertex colour / uv transform used by add helpers
    this.col = [1, 1, 1, 1];
  }
  v(x, y, z, nx = 0, ny = 1, nz = 0, u = 0, w = 0) {
    const frame = this.frame?.();
    if (frame) {
      [x,z] = frame.to(x,z);
      // Inverse transpose of the horizontal change of basis.
      if (nx || nz) {
        const [a,b]=frame.dir(1,0), [c,d]=frame.dir(0,1), det=a*d-b*c;
        [nx,nz]=[(d*nx-b*nz)/det,(a*nz-c*nx)/det];
        const m = Math.hypot(nx,ny,nz); nx/=m; ny/=m; nz/=m;
      }
    }
    if (this.gradeY) {
      const grade = this.gradeY;
      y += grade(x, z);
      // Inverse transpose of the local shear, including the rolled edge of a kerb.
      if (ny) {
        nx -= ny * (grade(x + 0.5, z) - grade(x - 0.5, z));
        nz -= ny * (grade(x, z + 0.5) - grade(x, z - 0.5));
        const inv = 1 / Math.sqrt(nx * nx + ny * ny + nz * nz);
        nx *= inv; ny *= inv; nz *= inv;
      }
    }
    this.p.push(x, y, z); this.n.push(nx, ny, nz);
    if (this.uv) this.uv.push(u, w);
    if (this.c) this.c.push(this.col[0], this.col[1], this.col[2], this.col[3]);
    return this.count++;
  }
  // Triangle, wound so that its face agrees with the stored normal of its first vertex.
  tri(a, b, c) {
    const p = this.p, n = this.n;
    const ax = p[a * 3], ay = p[a * 3 + 1], az = p[a * 3 + 2];
    const ux = p[b * 3] - ax, uy = p[b * 3 + 1] - ay, uz = p[b * 3 + 2] - az;
    const vx = p[c * 3] - ax, vy = p[c * 3 + 1] - ay, vz = p[c * 3 + 2] - az;
    const cx = uy * vz - uz * vy, cy = uz * vx - ux * vz, cz = ux * vy - uy * vx;
    if (cx * cx + cy * cy + cz * cz < 1e-14) return; // degenerate
    const nx = n[a * 3] + n[b * 3] + n[c * 3], ny = n[a * 3 + 1] + n[b * 3 + 1] + n[c * 3 + 1], nz = n[a * 3 + 2] + n[b * 3 + 2] + n[c * 3 + 2];
    if (cx * nx + cy * ny + cz * nz >= 0) this.i.push(a, b, c); else this.i.push(a, c, b);
  }
  quad(a, b, c, d) { this.tri(a, b, c); this.tri(a, c, d); }
  // Flat quad from four points [x,y,z] in ring order, with one normal. uvs optional [[u,v] x4].
  flat(p0, p1, p2, p3, n = [0, 1, 0], uvs = null) {
    const P = [p0, p1, p2, p3], id = [];
    for (let k = 0; k < 4; k++) id.push(this.v(P[k][0], P[k][1], P[k][2], n[0], n[1], n[2], uvs ? uvs[k][0] : 0, uvs ? uvs[k][1] : 0));
    this.quad(id[0], id[1], id[2], id[3]);
  }
  // Axis-aligned horizontal rectangle at height y (normal up). uv maps to the rect [u0,v0,u1,v1].
  rectY(x0, z0, x1, z1, y, uvr = null) {
    const u = uvr || [0, 0, 1, 1];
    if (this.grid) {
      if (x0 >= x1 || z0 >= z1) return;
      // Shared grid lines across adjacent strips. Half cells limit the error between
      // the two planar triangles and the bilinear surface under millimetre-thick paint.
      const { x0: ox, z0: oz, cellM } = this.grid, step = cellM / 2;
      const axis = (a, b, origin) => {
        const cuts = [a];
        for (let i = Math.floor((a - origin) / step) + 1; origin + i * step < b; i++) cuts.push(origin + i * step);
        cuts.push(b);
        return cuts;
      };
      const xs = axis(x0, x1, ox), zs = axis(z0, z1, oz), stride = xs.length;
      for (const z of zs) for (const x of xs) {
        const i = this.v(x, y, z, 0, 1, 0, u[0] + (x - x0) / (x1 - x0) * (u[2] - u[0]), u[1] + (z - z0) / (z1 - z0) * (u[3] - u[1]));
        if (x > x0 && z > z0) this.quad(i - stride - 1, i - 1, i, i - stride);
      }
      return;
    }
    this.flat([x0, y, z0], [x0, y, z1], [x1, y, z1], [x1, y, z0], [0, 1, 0], [[u[0], u[1]], [u[0], u[3]], [u[2], u[3]], [u[2], u[1]]]);
  }
  // Oriented horizontal rectangle: centre (cx, cz), half-extent a along direction (dx, dz), half-extent b across.
  rectO(cx, cz, dx, dz, a, b, y, uvr = null) {
    const px = -dz, pz = dx, u = uvr || [0, 0, 1, 1];
    this.flat(
      [cx - dx * a - px * b, y, cz - dz * a - pz * b], [cx - dx * a + px * b, y, cz - dz * a + pz * b],
      [cx + dx * a + px * b, y, cz + dz * a + pz * b], [cx + dx * a - px * b, y, cz + dz * a - pz * b],
      [0, 1, 0], [[u[0], u[1]], [u[0], u[3]], [u[2], u[3]], [u[2], u[1]]]);
  }
  // Append a THREE.BufferGeometry transformed by a Matrix4. uvr remaps the geometry's 0..1 uvs.
  addGeo(geo, m, uvr = null) {
    const pos = geo.attributes.position, nor = geo.attributes.normal, uv = geo.attributes.uv, idx = geo.index;
    const base = this.count;
    if (m) _nm.getNormalMatrix(m);
    for (let k = 0; k < pos.count; k++) {
      _v.fromBufferAttribute(pos, k); _n.fromBufferAttribute(nor, k);
      if (m) { _v.applyMatrix4(m); _n.applyMatrix3(_nm).normalize(); }
      let u = 0, w = 0;
      if (this.uv && uv) { u = uv.getX(k); w = uv.getY(k); if (uvr) { u = uvr[0] + (uvr[2] - uvr[0]) * u; w = uvr[1] + (uvr[3] - uvr[1]) * w; } }
      this.v(_v.x, _v.y, _v.z, _n.x, _n.y, _n.z, u, w);
    }
    const flip = m ? m.determinant() < 0 : false;
    const push = (a, b, c) => { if (flip) this.i.push(base + a, base + c, base + b); else this.i.push(base + a, base + b, base + c); };
    if (idx) for (let k = 0; k < idx.count; k += 3) push(idx.getX(k), idx.getX(k + 1), idx.getX(k + 2));
    else for (let k = 0; k < pos.count; k += 3) push(k, k + 1, k + 2);
  }
  get tris() { return this.i.length / 3; }
  build() {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.p, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.n, 3));
    if (this.uv) g.setAttribute('uv', new THREE.Float32BufferAttribute(this.uv, 2));
    if (this.c) g.setAttribute('color', new THREE.Float32BufferAttribute(this.c, 4));
    g.setIndex(this.count > 65535 ? new THREE.Uint32BufferAttribute(this.i, 1) : new THREE.Uint16BufferAttribute(this.i, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    return g;
  }
}

const SURFACES = new Set(['asphalt_wet', 'curb', 'sidewalk_concrete', 'alley_concrete', '@plaza',
  'road_paint_white', 'road_paint_yellow', '@tar', '@patch', '@iron', '@wet', '@leaves', '@void', 'cast_iron', 'soil_planter']);

// A set of named buffers, one per material.
export class Bufs {
  constructor(G) { this.map = new Map(); this.G = G; }
  get(name, opts) {
    if (!this.map.has(name)) {
      // Furniture is rigid and positioned at its foot. Surface layers follow every vertex.
      const grid = this.G?.terrain && SURFACES.has(name) ? this.G.terrain : null;
      const buf = new Buf({ ...opts, grid, gradeY: grid ? this.G.gradeY : null });
      buf.frame = () => this.frame;
      this.map.set(name,buf);
    }
    return this.map.get(name);
  }
}

// Surface from a grid of points pts[row][col] = [x,y,z]; smooth normals from neighbours.
export function gridSurface(buf, pts) {
  const R = pts.length, C = pts[0].length, ids = [];
  const a = new THREE.Vector3(), b = new THREE.Vector3(), n = new THREE.Vector3();
  for (let r = 0; r < R; r++) {
    ids.push([]);
    for (let c = 0; c < C; c++) {
      const p0 = pts[Math.max(0, r - 1)][c], p1 = pts[Math.min(R - 1, r + 1)][c];
      const q0 = pts[r][Math.max(0, c - 1)], q1 = pts[r][Math.min(C - 1, c + 1)];
      a.set(p1[0] - p0[0], p1[1] - p0[1], p1[2] - p0[2]); b.set(q1[0] - q0[0], q1[1] - q0[1], q1[2] - q0[2]);
      n.crossVectors(a, b); if (n.y < 0) n.negate(); n.normalize();
      const p = pts[r][c];
      ids[r].push(buf.v(p[0], p[1], p[2], n.x, n.y, n.z));
    }
  }
  for (let r = 0; r < R - 1; r++) for (let c = 0; c < C - 1; c++) buf.quad(ids[r][c], ids[r + 1][c], ids[r + 1][c + 1], ids[r][c + 1]);
}

// Reusable matrix composer: position, rotation about Y (heading), then optional X tilt and scale.
const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _s = new THREE.Vector3(), _p = new THREE.Vector3();
export function mat(x, y, z, ry = 0, sx = 1, sy = 1, sz = 1, rx = 0, rz = 0) {
  _e.set(rx, ry, rz, 'YXZ'); _q.setFromEuler(_e); _p.set(x, y, z); _s.set(sx, sy, sz);
  return new THREE.Matrix4().compose(_p, _q, _s);
}

// Unit template geometries (created once, appended many times with a matrix).
export const T = {
  box: new THREE.BoxGeometry(1, 1, 1),                                   // centred unit cube
  cyl8: new THREE.CylinderGeometry(1, 1, 1, 8, 1, true).translate(0, 0.5, 0),   // open, base at y = 0, r = 1, h = 1
  cyl12: new THREE.CylinderGeometry(1, 1, 1, 12, 1, true).translate(0, 0.5, 0),
  cyl8c: new THREE.CylinderGeometry(1, 1, 1, 8, 1, false).translate(0, 0.5, 0), // capped
  cyl16c: new THREE.CylinderGeometry(1, 1, 1, 16, 1, false).translate(0, 0.5, 0),
  disc16: new THREE.CircleGeometry(1, 16).rotateX(-Math.PI / 2),        // faces +Y, r = 1
  disc24: new THREE.CircleGeometry(1, 24).rotateX(-Math.PI / 2),
  discZ: new THREE.CircleGeometry(1, 20),                               // faces +Z
  sphere: new THREE.SphereGeometry(1, 12, 8),
  sphereLo: new THREE.SphereGeometry(1, 9, 5),
  plane: new THREE.PlaneGeometry(1, 1),                                 // faces +Z, centred
};

// Tapered open tube (frustum) with base radius r0 and top radius r1, height h, base at y = 0.
const _taperCache = new Map();
export function taper(r0, r1, h, seg = 10, capped = false) {
  const key = [r0, r1, h, seg, capped].join(',');
  let g = _taperCache.get(key);
  if (!g) { g = new THREE.CylinderGeometry(r1, r0, h, seg, 1, !capped).translate(0, h / 2, 0); _taperCache.set(key, g); }
  return g;
}

// Tube along a list of points (THREE.Vector3[]), radius r (or [r0, r1] tapering), as a geometry in world space.
export function tubeAlong(points, r, seg = 8, tubular = null) {
  const curve = points.length === 2 ? new THREE.LineCurve3(points[0], points[1]) : new THREE.CatmullRomCurve3(points, false, 'centripetal');
  const tub = tubular ?? Math.max(1, (points.length - 1) * 4);
  const g = new THREE.TubeGeometry(curve, tub, Array.isArray(r) ? r[0] : r, seg, false);
  if (Array.isArray(r)) {
    // taper: scale each ring toward its centre
    const pos = g.attributes.position, c = new THREE.Vector3(), p = new THREE.Vector3();
    for (let i = 0; i <= tub; i++) {
      const t = i / tub, k = (r[0] + (r[1] - r[0]) * t) / r[0];
      curve.getPointAt(t, c);
      for (let j = 0; j <= seg; j++) { const id = i * (seg + 1) + j; p.fromBufferAttribute(pos, id).sub(c).multiplyScalar(k).add(c); pos.setXYZ(id, p.x, p.y, p.z); }
    }
  }
  return g;
}

export const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
