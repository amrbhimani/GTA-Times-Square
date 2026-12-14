// Street steam stacks: the orange-and-white striped chimneys Con Ed stands over a leaking steam main, about
// 3 m tall and 0.4 m across, in the roadway over a manhole inside a small ring of cones; and a few plain
// manholes that only breathe a low wisp. The plume itself is drawn by fx (src/fx/index.js reads
// G.props.stacks and puts its emitters on these positions); this file builds the hardware, places it, gives
// it colliders and knocks it over when a car hits it at speed (the plume then rises from the open hole).
//
// Placement is data keyed by level id (SPOTS): a street, a distance along it and a kerb side; each stack goes
// into that side's parking lane and is slid along the kerb until it is clear of parked cars, intersections,
// spawn points, the store kerb and the chase route. ?stacks=0 leaves them all out (for A/B timing).
//
//   G.props.stacks = { list: [{ x, z, down, plume }], manholes: [{ x, z }], knock(i, dirX, dirZ, speed) }
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { Parts, xf } from './kit.js';

const PI = Math.PI;
const H = 3.0, R = 0.2, CONES = 5, CONE_R = 1.15;
// { s: street id, t: metres along it, side: -1 | 1 (which parking lane) }
export const SPOTS = {
  times_square: {
    stacks: [
      { s: 'seventh', t: -176, side: -1 }, { s: 'seventh', t: -95, side: -1 }, { s: 'seventh', t: -66, side: -1 },
      { s: 'seventh', t: 66, side: -1 }, { s: 'seventh', t: 96, side: 1 }, { s: 'seventh', t: 160, side: -1 },
      { s: 'w45', t: -64, side: 1 }, { s: 'w45', t: 78, side: -1 }, { s: 'w44', t: -86, side: 1 },
      { s: 'w44', t: 104, side: -1 }, { s: 'w46', t: -62, side: -1 }, { s: 'w42', t: 64, side: -1 },
    ],
    manholes: [{ s: 'seventh', t: -140, lane: 1 }, { s: 'w45', t: 30, lane: 0 }, { s: 'seventh', t: 128, lane: 3 }, { s: 'w43', t: -60, lane: 0 }],
  },
  downtown: {
    stacks: [{ s: 'meridian', t: -56, side: 1 }, { s: 'meridian', t: 62, side: -1 }, { s: 'fourth', t: 40, side: 1 }],
    manholes: [{ s: 'meridian', t: 28, lane: 1 }, { s: 'fourth', t: -36, lane: 0 }],
  },
};

function stackParts() {
  const P = new Parts(), n = 7, seg = (H - 0.22) / n;
  P.cyl('cast_iron', 0.44, 0.46, 0.04, 18, 0, 0.02, 0);                                   // the manhole frame it stands in
  P.cyl('plastic_orange', R * 1.25, R * 1.55, 0.22, 14, 0, 0.13, 0, 0, 0, 0, true);      // flared foot
  for (let i = 0; i < n; i++) P.cyl(i % 2 ? 'plastic_white' : 'plastic_orange', R, R, seg, 14, 0, 0.22 + seg * (i + 0.5), 0, 0, 0, 0, true);
  P.torus('plastic_black', R, 0.018, 5, 14, 0, H, 0, PI / 2);                              // rolled lip at the mouth
  P.cyl('plastic_black', R * 0.98, R * 0.98, 0.3, 14, 0, H - 0.15, 0, 0, 0, 0, true);    // the inside, seen over the lip
  return P;
}
function coneParts() {
  const P = new Parts(), r = (y) => 0.135 - (y - 0.03) * (0.1 / 0.69);
  P.box('rubber', 0.36, 0.03, 0.36, 0, 0.015, 0);
  P.lathe('plastic_orange', [[0.135, 0.03], [r(0.36), 0.36]], 10); P.lathe('plastic_white', [[r(0.36), 0.36], [r(0.5), 0.5]], 10);
  P.lathe('plastic_orange', [[r(0.5), 0.5], [r(0.56), 0.56]], 10); P.lathe('plastic_white', [[r(0.56), 0.56], [r(0.63), 0.63]], 10);
  P.lathe('plastic_orange', [[r(0.63), 0.63], [0.035, 0.72], [0, 0.722]], 10);
  return P;
}
// one InstancedMesh per material of a Parts, in object-space materials (they move)
function instanced(G, parts, count, name) {
  const by = new Map();
  for (const p of parts.list) { let l = by.get(p.mat); if (!l) by.set(p.mat, l = []); l.push(p.geo); }
  const meshes = [];
  for (const [key, list] of by) {
    const geo = list.length > 1 ? mergeGeometries(list, false) : list[0];
    const mat = G.mats.objectSpace ? G.mats.objectSpace(G.mats.get(key)) : G.mats.get(key);
    const m = new THREE.InstancedMesh(geo, mat, count); m.name = name + '_' + key; m.castShadow = true; m.receiveShadow = true;
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage); meshes.push(m);
  }
  return meshes;
}

export function makeSteamStacks(G, group) {
  const L = G.level, spec = SPOTS[L.id] || (L.id === 'city' ? SPOTS.times_square : null);   // (the city: Times Square's own)
  const api = { list: [], manholes: [], knock() {}, update() {} };
  if (!spec || G.params.stacks === '0') return api;
  const street = (id) => L.streets.find((s) => s.id === id);
  // what a stack must keep clear of
  const parked = (L.parked || []).map((p) => [p.x, p.z]);
  const pts = []; const scan = (o, d) => { if (!o || d > 3) return; if (Array.isArray(o)) { for (const v of o) scan(v, d + 1); return; } if (typeof o === 'object') { if (Number.isFinite(o.x) && Number.isFinite(o.z)) pts.push([o.x, o.z]); for (const k in o) if (typeof o[k] === 'object' && k !== 'chase_loop') scan(o[k], d + 1); } };
  scan(L.spawn, 0); scan(L.anchors, 0);
  const route = (L.anchors && L.anchors.chase_loop) || [];
  const segD = (x, z, a, b) => { const dx = b[0] - a[0], dz = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1))); return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t); };
  const clear = (x, z) => {
    for (const it of L.intersections || []) if (Math.abs(x - it.x) < (it.halfX || 9) + 4 && Math.abs(z - it.z) < (it.halfZ || 9) + 4) return false;
    for (const [px, pz] of parked) if (Math.hypot(x - px, z - pz) < 4.4) return false;
    for (const [px, pz] of pts) if (Math.hypot(x - px, z - pz) < 7) return false;
    for (let i = 0; i + 1 < route.length; i++) if (segD(x, z, route[i], route[i + 1]) < 3.2) return false;
    if (L.store && L.store.door && Math.abs(z - L.store.door.z) < 12 && Math.abs(x - L.store.door.x) < 16) return false;
    return true;
  };
  const at = (s, t, off) => (s.axis === 'x' ? [t, s.c + off] : [s.c + off, t]);
  const place = (s, t0, off) => {
    for (const d of [0, 2, -2, 4, -4, 6, -6, 8, -8, 11, -11, 14, -14]) { const [x, z] = at(s, t0 + d, off); if (clear(x, z) && !api.list.some((o) => Math.hypot(o.x - x, o.z - z) < 8)) return [x, z]; }
    return null;
  };
  for (const sp of spec.stacks) {
    const s = street(sp.s); if (!s || !s.parking || !s.parking.length) continue;
    const off = sp.side > 0 ? Math.max(...s.parking) : Math.min(...s.parking);
    const p = place(s, sp.t, off); if (!p) continue;
    // the ring of cones opens toward the kerb side a little, so they read as set out by a crew
    api.list.push({ x: p[0], z: p[1], axis: s.axis, side: sp.side, down: false, theta: 0, omega: 0, dir: [1, 0], slide: [0, 0], col: null, plume: null, cones: [] });
  }
  for (const m of spec.manholes) {
    const s = street(m.s); if (!s) continue;
    const off = s.lanes[Math.min(m.lane, s.lanes.length - 1)];
    const [x, z] = at(s, m.t, off); api.manholes.push({ x, y: G.gradeY(x, z), z });
  }
  const N = api.list.length; if (!N) return api;

  // ---- hardware --------------------------------------------------------------------------------
  const stackMeshes = instanced(G, stackParts(), N, 'steamstack');
  const coneMeshes = instanced(G, coneParts(), N * CONES, 'stackcone');
  const holeMat = new THREE.MeshBasicMaterial({ color: 0x020202 });
  const hole = new THREE.InstancedMesh(new THREE.CircleGeometry(0.31, 16).rotateX(-PI / 2), holeMat, N); hole.name = 'stack_hole';
  // plain covers for the wisping manholes (static)
  const coverGeo = new THREE.CylinderGeometry(0.33, 0.33, 0.02, 18).translate(0, 0.006, 0);
  const covers = new THREE.InstancedMesh(coverGeo, G.mats.get('cast_iron'), Math.max(1, api.manholes.length)); covers.name = 'manhole_covers'; covers.receiveShadow = true;
  const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), qy = new THREE.Quaternion(), e = new THREE.Euler(), v = new THREE.Vector3(), one = new THREE.Vector3(1, 1, 1), ax = new THREE.Vector3();
  api.manholes.forEach((m, i) => covers.setMatrixAt(i, m4.makeTranslation(m.x, m.y, m.z)));
  covers.count = api.manholes.length;
  for (const m of [...stackMeshes, ...coneMeshes, covers, hole]) { m.frustumCulled = false; group.add(m); }
  const ring = (st, k) => { const a = (k / CONES) * PI * 2 + (st.axis === 'x' ? 0.3 : 0.9); return [st.x + Math.cos(a) * CONE_R, st.z + Math.sin(a) * CONE_R]; };
  api.list.forEach((st, i) => {
    st.y = G.gradeY(st.x, st.z);
    st.col = G.collision.addCircle({ x: st.x, z: st.z, r: R + 0.06, y0: st.y, y1: st.y + H, tag: 'stack', ref: st });
    for (let k = 0; k < CONES; k++) { const [x, z] = ring(st, k); st.cones.push({ x, z, h: k * 1.3, vx: 0, vz: 0, tilt: 0, tiltV: 0, ax: 1, az: 0, moving: false }); }
    hole.setMatrixAt(i, m4.makeScale(0, 0, 0));
  });

  function writeStack(i) {
    const st = api.list[i];
    if (st.theta <= 0) m4.makeTranslation(st.x, st.y, st.z);
    else {
      // tipped about a horizontal axis across the fall direction, pivoting on the rim of the foot
      ax.set(st.dir[1], 0, -st.dir[0]); q.setFromAxisAngle(ax, -st.theta);
      v.set(st.x + st.slide[0] + st.dir[0] * R * Math.sin(st.theta), R * Math.sin(st.theta) * 0.9, st.z + st.slide[1] + st.dir[1] * R * Math.sin(st.theta));
      v.y += G.gradeY(v.x, v.z);
      m4.compose(v, q, one);
    }
    for (const m of stackMeshes) { m.setMatrixAt(i, m4); m.instanceMatrix.needsUpdate = true; }
  }
  function writeCone(i, k) {
    const c = api.list[i].cones[k];
    ax.set(c.az, 0, -c.ax); q.setFromAxisAngle(ax, -c.tilt); e.set(0, c.h, 0); qy.setFromEuler(e);
    q.multiply(qy); v.set(c.x, G.gradeY(c.x, c.z) + 0.13 * Math.sin(Math.min(c.tilt, PI / 2)), c.z);
    m4.compose(v, q, one);
    for (const m of coneMeshes) { m.setMatrixAt(i * CONES + k, m4); m.instanceMatrix.needsUpdate = true; }
  }
  for (let i = 0; i < N; i++) { writeStack(i); for (let k = 0; k < CONES; k++) writeCone(i, k); }
  hole.instanceMatrix.needsUpdate = true;

  // ---- knocked over --------------------------------------------------------------------------
  api.knock = (i, dx, dz, speed = 10) => {
    const st = api.list[i]; if (!st || st.down) return;
    const l = Math.hypot(dx, dz) || 1; st.down = true; st.dir = [dx / l, dz / l]; st.omega = 0.6 + speed * 0.12; st.theta = 0.001;
    st.slideV = [st.dir[0] * speed * 0.25, st.dir[1] * speed * 0.25]; st.slide = [0, 0];
    if (st.col) { G.collision.remove(st.col); st.col = null; }
    hole.setMatrixAt(i, m4.makeTranslation(st.x, st.y + 0.012, st.z)); hole.instanceMatrix.needsUpdate = true;
    st.plume?.(true);
    G.events?.emit('impact', { pos: new THREE.Vector3(st.x, st.y + 0.8, st.z), normal: new THREE.Vector3(-st.dir[0], 0, -st.dir[1]), surface: 'metal' });
  };
  const kick = (c, vx, vz) => {
    c.vx = vx; c.vz = vz; const l = Math.hypot(vx, vz) || 1; c.ax = vx / l; c.az = vz / l; c.tiltV = 4 + l * 0.6; c.moving = true;
  };

  // per frame: cars against stacks and cones; tipping and sliding
  const inCar = (veh, x, z, pad) => {
    const h = veh.heading || 0, s = Math.sin(h), c = Math.cos(h), dx = x - veh.pos.x, dz = z - veh.pos.z;
    const along = dx * s + dz * c, across = dx * c - dz * s, d = veh.dims || { length: 4.8, width: 1.9 };
    return Math.abs(along) < d.length / 2 + pad && Math.abs(across) < d.width / 2 + pad;
  };
  api.update = (dt) => {
    if (!(dt > 0)) return; if (dt > 0.05) dt = 0.05;
    const vs = G.vehicles?.list || [];
    for (let i = 0; i < N; i++) {
      const st = api.list[i];
      for (const veh of vs) {
        if (!veh || veh.parked || !veh.pos || Math.abs(veh.pos.x - st.x) > 9 || Math.abs(veh.pos.z - st.z) > 9) continue;
        const sp = Math.abs(veh.speed || 0), vx = veh.vel ? veh.vel.x : Math.sin(veh.heading) * veh.speed, vz = veh.vel ? veh.vel.z : Math.cos(veh.heading) * veh.speed;
        // look a little ahead, so the car meets a falling stack instead of the collider stopping it dead
        if (!st.down && sp > 6 && inCar(veh, st.x - vx * dt * 2, st.z - vz * dt * 2, R + 0.15)) { api.knock(i, vx, vz, sp); veh.speed *= 0.86; }
        for (let k = 0; k < CONES; k++) { const c = st.cones[k]; if (sp > 1.2 && inCar(veh, c.x, c.z, 0.25) && Math.hypot(c.vx, c.vz) < sp * 0.5) kick(c, vx * 0.8 + (c.x - veh.pos.x) * 0.6, vz * 0.8 + (c.z - veh.pos.z) * 0.6); }
      }
      let moved = false;
      if (st.down && st.theta < PI / 2) {
        st.omega += 6.5 * Math.sin(st.theta + 0.12) * dt; st.theta = Math.min(PI / 2, st.theta + st.omega * dt); moved = true;
      }
      if (st.down && st.slideV) {
        const sv = Math.hypot(st.slideV[0], st.slideV[1]);
        if (sv > 0.01) { st.slide[0] += st.slideV[0] * dt; st.slide[1] += st.slideV[1] * dt; const k = Math.max(0, sv - 4 * dt) / sv; st.slideV[0] *= k; st.slideV[1] *= k; moved = true; }
      }
      if (moved) writeStack(i);
      for (let k = 0; k < CONES; k++) {
        const c = st.cones[k]; if (!c.moving) continue;
        c.x += c.vx * dt; c.z += c.vz * dt; const sv = Math.hypot(c.vx, c.vz), f = Math.max(0, sv - 7 * dt) / (sv || 1); c.vx *= f; c.vz *= f;
        c.tilt = Math.min(PI / 2 - 0.25, c.tilt + c.tiltV * dt); c.h += sv * dt * 1.5;
        if (sv < 0.02 && c.tilt >= PI / 2 - 0.26) c.moving = false;
        writeCone(i, k);
      }
    }
  };
  api.meshes = { stacks: stackMeshes, cones: coneMeshes, hole, covers };
  api.tris = [...stackMeshes, ...coneMeshes].reduce((n, m) => n + m.geometry.attributes.position.count / 3 * m.count, 0);
  return api;
}
