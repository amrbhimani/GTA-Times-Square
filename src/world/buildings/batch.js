// Geometry batching for the buildings module.
// Everything static is appended to per-material buffers and turned into one mesh per material.
// A Frame maps facade-local coordinates (u along the wall left-to-right as seen from outside,
// y up, d out of the wall) to world space, so facade code never thinks about N/S/E/W.
import * as THREE from 'three';
import { GROUND_H, SEAT_H } from './styles.js';

// Design choice: the height above the pavement over which a wall's foot bends from the true
// ground line to its unit's level seat. It is below every ground-floor feature edge except door bottoms.
const FOOT = 0.15;

export class Batch {
  // grade is the building's floor datum. gradeY(x, z), when given, is the street grade its walls stand on.
  constructor(map = new Map(), grade = 0, gradeY = null) { this.map = map; this.grade = grade; this.gradeY = gradeY; }
  buf(key) {
    let b = this.map.get(key);
    if (!b) { b = { pos: [], nor: [], uv: [], idx: [], c1: [], c2: [], c3: [], col: [], n: 0 }; this.map.set(key, b); }
    return b;
  }
  tris() { let t = 0; for (const b of this.map.values()) t += b.idx.length / 3; return t; }
  // Append an arbitrary BufferGeometry transformed by a Matrix4.
  addGeom(key, g, m) {
    const b = this.buf(key), p = g.attributes.position, n = g.attributes.normal, base = b.n;
    const nm = new THREE.Matrix3().getNormalMatrix(m), v = new THREE.Vector3();
    for (let i = 0; i < p.count; i++) {
      v.fromBufferAttribute(p, i).applyMatrix4(m); b.pos.push(v.x, v.y + this.grade, v.z);
      v.fromBufferAttribute(n, i).applyMatrix3(nm).normalize(); b.nor.push(v.x, v.y, v.z);
      b.uv.push(0, 0);
    }
    b.n += p.count;
    if (g.index) { const ix = g.index; for (let i = 0; i < ix.count; i++) b.idx.push(base + ix.getX(i)); }
    else for (let i = 0; i < p.count; i++) b.idx.push(base + i);
  }
}

const UV0 = [0, 0, 1, 1];

export class Frame {
  // (ox, oz) is the wall's left end at ground level, (rx, rz) the unit vector along the wall,
  // (nx, nz) the outward normal. len is the wall length, gy the ground height outside it.
  constructor(B, ox, oz, rx, rz, nx, nz, len, gy = 0) {
    this.B = B; this.ox = ox; this.oz = oz; this.rx = rx; this.rz = rz; this.nx = nx; this.nz = nz; this.len = len; this.gy = gy;
  }
  wx(u, d) { return this.ox + u * this.rx + d * this.nx; }
  wz(u, d) { return this.oz + u * this.rz + d * this.nz; }
  // Pavement height where the wall meets it at u, relative to the floor datum.
  drop(u) { const g = this.B.gradeY; return g && !this.flat ? g(this.wx(u, 0), this.wz(u, 0)) - this.B.grade : 0; }
  // Seat the ground floor on a sloping street. The storey above GROUND_H stays on the datum. Below SEAT_H
  // everything moves with the pavement: by a unit's one level seat when this frame is a unit, otherwise
  // continuously along the wall. The band between stretches. The foot always lands on the true ground line,
  // and nothing above the pavement is pushed under it.
  my(u, y) {
    if (y >= GROUND_H || this.flat || !this.B.gradeY) return y;
    const p = this.drop(u), s = this.seat ?? p;
    if (y <= this.gy) return y + p;
    const body = y + (y <= SEAT_H ? s : s * (GROUND_H - y) / (GROUND_H - SEAT_H));
    const t = (y - this.gy) / FOOT;
    return Math.max(this.gy + p, t < 1 ? (1 - t) * (y + p) + t * body : body);
  }
  // One level shopfront, lobby or wall section from u0 to u1, seated at the pavement under its middle.
  unit(u0, u1) { const U = Object.create(this); U.seat = this.drop((u0 + u1) / 2); return U; }
  // The same wall with heights taken as given (for things that work out their own ground height).
  raw() { const R = Object.create(this); R.flat = true; return R; }
  world(u, y, d) { return [this.wx(u, d), this.my(u, y) + this.B.grade, this.wz(u, d)]; }
  // p0..p3 counter-clockwise seen from the side the local normal nl = [nu, ny, nd] points to.
  // uv = [s0, t0, s1, t1] is mapped p0=(s0,t0) p1=(s1,t0) p2=(s1,t1) p3=(s0,t1). Returns the buffer.
  quad(key, p0, p1, p2, p3, nl, uv = UV0) {
    const b = this.B.buf(key), i = b.n;
    const nx = nl[0] * this.rx + nl[2] * this.nx, ny = nl[1], nz = nl[0] * this.rz + nl[2] * this.nz;
    for (const p of [p0, p1, p2, p3]) { b.pos.push(this.wx(p[0], p[2]), this.my(p[0], p[1]) + this.B.grade, this.wz(p[0], p[2])); b.nor.push(nx, ny, nz); }
    b.uv.push(uv[0], uv[1], uv[2], uv[1], uv[2], uv[3], uv[0], uv[3]);
    b.idx.push(i, i + 1, i + 2, i, i + 2, i + 3); b.n += 4;
    return b;
  }
  // A quad with an explicitly computed normal (for sloped things: awnings, stair stringers).
  quadN(key, p0, p1, p2, p3, uv = UV0) {
    const ax = p1[0] - p0[0], ay = p1[1] - p0[1], az = p1[2] - p0[2], bx = p3[0] - p0[0], by = p3[1] - p0[1], bz = p3[2] - p0[2];
    let nu = ay * bz - az * by, ny = az * bx - ax * bz, nd = ax * by - ay * bx; const l = Math.hypot(nu, ny, nd) || 1;
    return this.quad(key, p0, p1, p2, p3, [nu / l, ny / l, nd / l], uv);
  }
  faceD(key, d, u0, u1, y0, y1, sign = 1, uv) {
    if (sign > 0) return this.quad(key, [u0, y0, d], [u1, y0, d], [u1, y1, d], [u0, y1, d], [0, 0, 1], uv);
    return this.quad(key, [u1, y0, d], [u0, y0, d], [u0, y1, d], [u1, y1, d], [0, 0, -1], uv);
  }
  faceU(key, u, y0, y1, d0, d1, sign = 1, uv) {
    if (sign > 0) return this.quad(key, [u, y0, d1], [u, y0, d0], [u, y1, d0], [u, y1, d1], [1, 0, 0], uv);
    return this.quad(key, [u, y0, d0], [u, y0, d1], [u, y1, d1], [u, y1, d0], [-1, 0, 0], uv);
  }
  faceY(key, y, u0, u1, d0, d1, sign = 1, uv) {
    if (sign > 0) return this.quad(key, [u0, y, d1], [u1, y, d1], [u1, y, d0], [u0, y, d0], [0, 1, 0], uv);
    return this.quad(key, [u0, y, d0], [u1, y, d0], [u1, y, d1], [u0, y, d1], [0, -1, 0], uv);
  }
  // Solid box. skip: any of f(ront) k(back) l(eft) r(ight) t(op) b(ottom). The back is skipped by default.
  box(key, u0, u1, y0, y1, d0, d1, skip = 'k') {
    if (!skip.includes('f')) this.faceD(key, d1, u0, u1, y0, y1, 1);
    if (!skip.includes('k')) this.faceD(key, d0, u0, u1, y0, y1, -1);
    if (!skip.includes('l')) this.faceU(key, u0, y0, y1, d0, d1, -1);
    if (!skip.includes('r')) this.faceU(key, u1, y0, y1, d0, d1, 1);
    if (!skip.includes('t')) this.faceY(key, y1, u0, u1, d0, d1, 1);
    if (!skip.includes('b')) this.faceY(key, y0, u0, u1, d0, d1, -1);
  }
  // The four inward-facing sides of an opening cut from depth dF back to dB.
  hole(key, u0, u1, y0, y1, dF, dB, skip = '') {
    if (!skip.includes('l')) this.faceU(key, u0, y0, y1, dB, dF, 1);
    if (!skip.includes('r')) this.faceU(key, u1, y0, y1, dB, dF, -1);
    if (!skip.includes('t')) this.faceY(key, y1, u0, u1, dB, dF, -1);
    if (!skip.includes('b')) this.faceY(key, y0, u0, u1, dB, dF, 1);
  }
  // Per-vertex colour for the last quad pushed into key (4 vertices).
  tint(key, r, g, b_, r2 = r, g2 = g, b2 = b_) {
    const b = this.B.buf(key); while (b.col.length < (b.n - 4) * 3) b.col.push(1, 1, 1);
    b.col.push(r, g, b_, r, g, b_, r2, g2, b2, r2, g2, b2);
  }
  // A window card: uv 0..1 across the pane plus three vec4 parameter sets (see windows.js).
  card(u0, u1, y0, y1, d, c1, c2, c3) {
    const b = this.faceD('@card', d, u0, u1, y0, y1, 1);
    for (let i = 0; i < 4; i++) { b.c1.push(c1[0], c1[1], c1[2], c1[3]); b.c2.push(c2[0], c2[1], c2[2], c2[3]); b.c3.push(c3[0], c3[1], c3[2], c3[3]); }
  }
}

// Frames for the four faces of a footprint. right x up = outward normal.
// The footprint is an axis-aligned rectangle; a lot with `diag: { f: 'W' | 'E', xN, xS }` has that one face
// running from x = xN at its north edge to x = xS at its south edge instead (a trapezoid), and its north
// and south faces are shortened to meet it.
export function faceFrame(B, lot, f, gy = 0) {
  const { minX, maxX, minZ, maxZ } = lot, dg = lot.diag;
  const wN = dg && dg.f === 'W' ? dg.xN : minX, wS = dg && dg.f === 'W' ? dg.xS : minX;   // west face: x at the north and south ends
  const eN = dg && dg.f === 'E' ? dg.xN : maxX, eS = dg && dg.f === 'E' ? dg.xS : maxX;   // east face
  if (f === 'S') return new Frame(B, wS, maxZ, 1, 0, 0, 1, eS - wS, gy);
  if (f === 'N') return new Frame(B, eN, minZ, -1, 0, 0, -1, eN - wN, gy);
  if (f === 'E') { const dx = eN - eS, dz = minZ - maxZ, len = Math.hypot(dx, dz); return new Frame(B, eS, maxZ, dx / len, dz / len, -dz / len, dx / len, len, gy); }
  const dx = wS - wN, dz = maxZ - minZ, len = Math.hypot(dx, dz);
  return new Frame(B, wN, minZ, dx / len, dz / len, -dz / len, dx / len, len, gy);
}
// The same four faces as plain data (no batch): { ox, oz, rx, rz, nx, nz, len }.
export function faceLine(lot, f) { const F = faceFrame(null, lot, f); return { ox: F.ox, oz: F.oz, rx: F.rx, rz: F.rz, nx: F.nx, nz: F.nz, len: F.len }; }
// A frame whose (u, y, d) are plain world (x, y, z): for roofs and free-standing things.
export function worldFrame(B) { const W = new Frame(B, 0, 0, 1, 0, 0, 1, 0, 0); W.flat = true; return W; }

// Most rectangular walls have cardinal normals and UVs at texture corners. These
// values are exact even in a single byte. Keep a whole stream in float format
// if it contains any angled normal, atlas coordinate or tiled UV outside that set.
function surfaceAttribute(values, size, compact) {
  if (compact) {
    let i = 0;
    for (; i < values.length; i++) {
      const v = values[i];
      if (v !== 0 && v !== 1 && v !== -1) break;
    }
    if (i === values.length) {
      const data = new Int8Array(i);
      for (let j = 0; j < i; j++) data[j] = values[j] * 127;
      return new THREE.BufferAttribute(data, size, true);
    }
  }
  return new THREE.Float32BufferAttribute(values, size);
}

// Turn a batch into meshes. resolve(key) -> { material, cast, receive, attrs: ['c1',...], order }.
export function buildMeshes(batch, resolve, group, label, compact = false) {
  const out = [];
  for (const [key, b] of batch.map) {
    if (!b.idx.length) continue;
    const r = resolve(key); if (!r || !r.material) continue;
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(b.pos, 3));
    g.setAttribute('normal', surfaceAttribute(b.nor, 3, compact));
    g.setAttribute('uv', surfaceAttribute(b.uv, 2, compact));
    if (r.attrs) for (const a of r.attrs) g.setAttribute(a, new THREE.Float32BufferAttribute(b[a], 4));
    if (r.colors) { while (b.col.length < b.n * 3) b.col.push(1, 1, 1); g.setAttribute('color', new THREE.Float32BufferAttribute(b.col, 3)); }
    g.setIndex(b.n > 65535 ? new THREE.Uint32BufferAttribute(b.idx, 1) : new THREE.Uint16BufferAttribute(b.idx, 1));
    g.computeBoundingSphere(); g.computeBoundingBox();
    const m = new THREE.Mesh(g, r.material);
    m.name = `bld_${label}_${key}`; m.castShadow = !!r.cast; m.receiveShadow = r.receive !== false;
    if (r.order) m.renderOrder = r.order;
    m.matrixAutoUpdate = false; m.updateMatrix();
    group.add(m); out.push(m);
  }
  return out;
}
