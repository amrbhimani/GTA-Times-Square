// Geometry kit for props: a tiny builder for "parts" (material key + geometry in local space,
// modelled facing +Z, origin on the ground) and a batcher that merges every placed part into one
// mesh per material, so the whole level's furniture costs one draw call per material.
//
// Material keys:
//   'metal_dark'            -> G.mats.get('metal_dark')
//   'plastic_orange:#d8d2c4' -> G.mats.get('plastic_orange', { color: 0xd8d2c4 })  (cached colour variant)
//   '@atlas' etc.           -> a material owned by this module (keeps UVs; see atlas.js)
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

const _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();

export function xf(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, s = 1) {
  _e.set(rx, ry, rz, 'YXZ'); _q.setFromEuler(_e); _p.set(x, y, z);
  if (typeof s === 'number') _s.set(s, s, s); else _s.set(s[0], s[1], s[2]);
  return new THREE.Matrix4().compose(_p, _q, _s);
}

// Make a geometry mergeable: non-indexed, position + normal (+ uv for module-owned materials).
function prep(g, keepUV, keepColor) {
  let o = g.index ? g.toNonIndexed() : g;
  for (const k of Object.keys(o.attributes)) {
    if (k === 'position' || k === 'normal' || (keepUV && k === 'uv') || (keepColor && k === 'color')) continue;
    o.deleteAttribute(k);
  }
  if (keepColor && !o.attributes.color) o.setAttribute('color', new THREE.BufferAttribute(new Float32Array(o.attributes.position.count * 3).fill(1), 3));
  if (keepUV && !o.attributes.uv) o.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(o.attributes.position.count * 2), 2));
  o.morphAttributes = {};
  return o;
}

// LatheGeometry / hand-built strips: make the winding agree with the stored normals.
export function fixWinding(g) {
  const p = g.attributes.position.array, n = g.attributes.normal.array, tris = p.length / 9;
  let flip = 0, keep = 0;
  for (let t = 0; t < tris && flip + keep < 24; t++) {
    const i = t * 9;
    const ax = p[i + 3] - p[i], ay = p[i + 4] - p[i + 1], az = p[i + 5] - p[i + 2];
    const bx = p[i + 6] - p[i], by = p[i + 7] - p[i + 1], bz = p[i + 8] - p[i + 2];
    const cx = ay * bz - az * by, cy = az * bx - ax * bz, cz = ax * by - ay * bx;
    if (cx * cx + cy * cy + cz * cz < 1e-12) continue;
    const d = cx * (n[i] + n[i + 3] + n[i + 6]) + cy * (n[i + 1] + n[i + 4] + n[i + 7]) + cz * (n[i + 2] + n[i + 5] + n[i + 8]);
    if (d < 0) flip++; else keep++;
  }
  if (flip > keep) {
    for (const a of [g.attributes.position, g.attributes.normal, g.attributes.uv]) {
      if (!a) continue; const arr = a.array, k = a.itemSize;
      for (let t = 0; t < tris; t++) for (let c = 0; c < k; c++) { const i1 = (t * 3 + 1) * k + c, i2 = (t * 3 + 2) * k + c; const tmp = arr[i1]; arr[i1] = arr[i2]; arr[i2] = tmp; }
    }
  }
  return g;
}

// A tapered tube through a list of points with per-point radii (branches, cables, bent pipe).
export function tubeGeo(pts, radii, sides = 6, capEnd = false) {
  const n = pts.length, pos = [], nor = [];
  const rings = [];
  const up = new THREE.Vector3(0, 1, 0), t = new THREE.Vector3(), a = new THREE.Vector3(), b = new THREE.Vector3();
  let prevA = null;
  for (let i = 0; i < n; i++) {
    const p0 = pts[Math.max(0, i - 1)], p1 = pts[Math.min(n - 1, i + 1)];
    t.subVectors(p1, p0).normalize();
    if (prevA) a.copy(prevA).addScaledVector(t, -prevA.dot(t));
    else { a.crossVectors(t, Math.abs(t.y) > 0.9 ? new THREE.Vector3(1, 0, 0) : up); }
    if (a.lengthSq() < 1e-8) a.crossVectors(t, new THREE.Vector3(1, 0, 0));
    a.normalize(); b.crossVectors(t, a).normalize(); prevA = a.clone();
    const r = typeof radii === 'number' ? radii : radii[i], ring = [];
    for (let s = 0; s < sides; s++) {
      const ang = (s / sides) * Math.PI * 2, c = Math.cos(ang), sn = Math.sin(ang);
      const nx = a.x * c + b.x * sn, ny = a.y * c + b.y * sn, nz = a.z * c + b.z * sn;
      ring.push([pts[i].x + nx * r, pts[i].y + ny * r, pts[i].z + nz * r, nx, ny, nz]);
    }
    rings.push(ring);
  }
  const push = (v) => { pos.push(v[0], v[1], v[2]); nor.push(v[3], v[4], v[5]); };
  for (let i = 0; i < n - 1; i++) for (let s = 0; s < sides; s++) {
    const s1 = (s + 1) % sides, A = rings[i][s], B = rings[i][s1], C = rings[i + 1][s], D = rings[i + 1][s1];
    push(A); push(B); push(C); push(B); push(D); push(C);
  }
  if (capEnd) {
    const last = rings[n - 1], c = pts[n - 1], tn = new THREE.Vector3().subVectors(pts[n - 1], pts[n - 2]).normalize();
    for (let s = 0; s < sides; s++) {
      const s1 = (s + 1) % sides;
      for (const v of [[c.x, c.y, c.z], last[s], last[s1]]) { pos.push(v[0], v[1], v[2]); nor.push(tn.x, tn.y, tn.z); }
    }
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  return fixWinding(g);
}

// Extrude a closed 2D profile (points [x, y], counter-clockwise seen from +Z) along Z, centred.
export function extrudeGeo(profile, depth, bevel = 0) {
  const sh = new THREE.Shape(profile.map((p) => new THREE.Vector2(p[0], p[1])));
  const g = new THREE.ExtrudeGeometry(sh, { depth, bevelEnabled: bevel > 0, bevelSize: bevel, bevelThickness: bevel, bevelSegments: 1, steps: 1, curveSegments: 6 });
  g.translate(0, 0, -depth / 2);
  return g;
}

// module-owned materials whose geometry carries a vertex colour
export const COLOURED = new Set(['@foliage']);

export class Parts {
  constructor() { this.list = []; }
  add(mat, geo, m) { if (m) geo.applyMatrix4(m); this.list.push({ mat, geo: prep(geo, mat[0] === '@', COLOURED.has(mat)) }); return this; }
  box(mat, w, h, d, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) { return this.add(mat, new THREE.BoxGeometry(w, h, d), xf(x, y, z, rx, ry, rz)); }
  // vertical cylinder centred at (x, y, z) unless rotated
  cyl(mat, rTop, rBot, h, seg = 12, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, open = false) {
    return this.add(mat, new THREE.CylinderGeometry(rTop, rBot, h, seg, 1, open), xf(x, y, z, rx, ry, rz));
  }
  sphere(mat, r, ws = 10, hs = 8, x = 0, y = 0, z = 0, sx = 1, sy = 1, sz = 1) {
    return this.add(mat, new THREE.SphereGeometry(r, ws, hs), xf(x, y, z, 0, 0, 0, [sx, sy, sz]));
  }
  // pts: [[radius, y], ...] from bottom to top
  lathe(mat, pts, seg = 16, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0) {
    const g = new THREE.LatheGeometry(pts.map((p) => new THREE.Vector2(Math.max(p[0], 0.0001), p[1])), seg);
    const ng = fixWinding(g.toNonIndexed());
    return this.add(mat, ng, xf(x, y, z, rx, ry, rz));
  }
  // smooth tube through points [[x,y,z],...]
  tube(mat, pts, r, sides = 6, smooth = 0) {
    let v = pts.map((p) => new THREE.Vector3(p[0], p[1], p[2]));
    if (smooth > 0) v = new THREE.CatmullRomCurve3(v, false, 'centripetal').getPoints(smooth);
    return this.add(mat, tubeGeo(v, r, sides));
  }
  rod(mat, a, b, r, sides = 6) { return this.tube(mat, [a, b], r, sides); }
  torus(mat, R, r, rs = 6, ts = 16, x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, arc = Math.PI * 2) {
    return this.add(mat, new THREE.TorusGeometry(R, r, rs, ts, arc), xf(x, y, z, rx, ry, rz));
  }
  extrude(mat, profile, depth, m, bevel = 0) { return this.add(mat, extrudeGeo(profile, depth, bevel), m); }
  // append another Parts, transformed
  sub(parts, m) { for (const p of parts.list) { const g = p.geo.clone(); if (m) g.applyMatrix4(m); this.list.push({ mat: p.mat, geo: g }); } return this; }
  tris() { let n = 0; for (const p of this.list) n += p.geo.attributes.position.count / 3; return n; }
}

export class Batch {
  constructor(G, custom = {}) { this.G = G; this.custom = custom; this.buckets = new Map(); this.triCount = 0; }
  material(key) {
    if (key[0] === '@') return this.custom[key];
    const i = key.indexOf(':#');
    if (i < 0) return this.G.mats.get(key);
    return this.G.mats.get(key.slice(0, i), { color: parseInt(key.slice(i + 2), 16) });
  }
  place(parts, m, grade = null) {
    for (const p of parts.list) {
      const g = p.geo.clone().applyMatrix4(m);
      if (grade) {
        const v = g.attributes.position;
        for (let i = 0; i < v.count; i++) v.setY(i, v.getY(i) + grade(v.getX(i), v.getZ(i)));
      }
      let b = this.buckets.get(p.mat); if (!b) { b = []; this.buckets.set(p.mat, b); }
      b.push(g);
    }
  }
  at(parts, x, y, z, heading = 0, s = 1) { this.place(parts, xf(x, y, z, 0, heading, 0, s)); }
  build(group) {
    const meshes = [];
    for (const [key, list] of this.buckets) {
      if (!list.length) continue;
      const mat = this.material(key);
      if (!mat) { console.warn('[props] no material for ' + key); continue; }
      const merged = list.length === 1 ? list[0] : mergeGeometries(list, false);
      if (!merged) { console.warn('[props] merge failed for ' + key); continue; }
      for (const g of list) if (g !== merged) g.dispose();
      const mesh = new THREE.Mesh(merged, mat);
      mesh.name = 'props_' + key;
      const decal = mat.userData && mat.userData.noShadow;
      mesh.castShadow = !decal; mesh.receiveShadow = !mat.userData?.noReceive;
      this.triCount += merged.attributes.position.count / 3; (this.perKey ||= {})[key] = Math.round(merged.attributes.position.count / 3);
      group.add(mesh); meshes.push(mesh);
    }
    this.buckets.clear();
    return meshes;
  }
}
