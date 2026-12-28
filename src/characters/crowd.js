// The far crowd. Beyond about 45 m a pedestrian is not a skinned character: it is one instance in a single batched
// mesh (one draw call for everybody), showing one of ten poses of that same person: eight frames of the walk cycle,
// standing, sitting. Each pose is baked once per variant: the distant mesh is skinned on the CPU in that pose and
// then simplified by vertex clustering (cells finer across than up, so limbs keep their thickness) to a few hundred
// triangles. No skeleton, no bones in the scene graph, no animation code runs for these people; they are drawn in
// the main picture only (not in the wet-road mirror, not in the shadow maps).
import * as THREE from 'three';
import { animate as animateRetro, makeAnimState } from './anim.js';
import { animateNpc } from './npc_anim.js';

export const WALK_FRAMES = 8, FRAME_STAND = WALK_FRAMES, FRAME_SIT = WALK_FRAMES + 1;
const CELL_XZ = 0.075, CELL_Y = 0.165, MAX_INST = 640, MAX_VERT = 300000, MAX_INDEX = 1500000;
const _m = new THREE.Matrix4(), _v = new THREE.Vector3();

// the mesh as the skeleton holds it now, simplified: -> BufferGeometry { position, normal, color }, indexed
function bake(src, skeleton) {
  const P = src.attributes.position, C = src.attributes.farColor || src.attributes.color, SI = src.attributes.skinIndex, SW = src.attributes.skinWeight, idx = src.index.array, n = P.count, bm = skeleton.boneMatrices;
  const cl = new Int32Array(n), cells = new Map(), acc = [];   // acc: x, y, z, r, g, b, count per cluster
  for (let i = 0; i < n; i++) {
    const x = P.getX(i), y = P.getY(i), z = P.getZ(i); let px = 0, py = 0, pz = 0;
    for (let k = 0; k < 4; k++) {
      const w = SW.getComponent(i, k); if (!w) continue; const o = SI.getComponent(i, k) * 16;
      px += w * (bm[o] * x + bm[o + 4] * y + bm[o + 8] * z + bm[o + 12]); py += w * (bm[o + 1] * x + bm[o + 5] * y + bm[o + 9] * z + bm[o + 13]); pz += w * (bm[o + 2] * x + bm[o + 6] * y + bm[o + 10] * z + bm[o + 14]);
    }
    const key = ((Math.floor(px / CELL_XZ) + 512) * 1024 + Math.floor(py / CELL_Y) + 64) * 1024 + Math.floor(pz / CELL_XZ) + 512;
    let c = cells.get(key); if (c === undefined) { c = acc.length / 7; cells.set(key, c); acc.push(0, 0, 0, 0, 0, 0, 0); }
    const a = c * 7; acc[a] += px; acc[a + 1] += py; acc[a + 2] += pz; acc[a + 3] += C.getX(i); acc[a + 4] += C.getY(i); acc[a + 5] += C.getZ(i); acc[a + 6]++; cl[i] = c;
  }
  const nc = acc.length / 7, pos = new Float32Array(nc * 3), col = new Float32Array(nc * 3), nrm = new Float32Array(nc * 3);
  for (let c = 0; c < nc; c++) { const a = c * 7, k = 1 / acc[a + 6]; pos[c * 3] = acc[a] * k; pos[c * 3 + 1] = acc[a + 1] * k; pos[c * 3 + 2] = acc[a + 2] * k; col[c * 3] = acc[a + 3] * k; col[c * 3 + 1] = acc[a + 4] * k; col[c * 3 + 2] = acc[a + 5] * k; }
  const seen = new Set(), tri = [];
  for (let t = 0; t < idx.length; t += 3) {
    const a = cl[idx[t]], b = cl[idx[t + 1]], c = cl[idx[t + 2]]; if (a === b || b === c || a === c) continue;
    const lo = Math.min(a, b, c), hi = Math.max(a, b, c), key = (lo * 8192 + (a + b + c - lo - hi)) * 8192 + hi; if (seen.has(key)) continue; seen.add(key);
    tri.push(a, b, c);
    const ax = pos[a * 3], ay = pos[a * 3 + 1], az = pos[a * 3 + 2], ux = pos[b * 3] - ax, uy = pos[b * 3 + 1] - ay, uz = pos[b * 3 + 2] - az, vx = pos[c * 3] - ax, vy = pos[c * 3 + 1] - ay, vz = pos[c * 3 + 2] - az;
    const nx = uy * vz - uz * vy, ny = uz * vx - ux * vz, nz = ux * vy - uy * vx;
    for (const q of [a, b, c]) { nrm[q * 3] += nx; nrm[q * 3 + 1] += ny; nrm[q * 3 + 2] += nz; }
  }
  for (let c = 0; c < nc; c++) { const l = Math.hypot(nrm[c * 3], nrm[c * 3 + 1], nrm[c * 3 + 2]) || 1; nrm[c * 3] /= l; nrm[c * 3 + 1] /= l; nrm[c * 3 + 2] /= l; }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.BufferAttribute(nrm, 3)); g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setIndex(new THREE.BufferAttribute(new Uint16Array(tri), 1));
  g.boundingBox = new THREE.Box3(new THREE.Vector3(-1.1, -0.1, -1.1), new THREE.Vector3(1.1, 2.4, 1.1)); g.boundingSphere = new THREE.Sphere(new THREE.Vector3(0, 1.0, 0), 1.6);
  return g;
}

// mq: a pedestrian character kept out of the scene, used as the mannequin every pose is baked on.
export function makeFarCrowd(G, material, mq) {
  const mesh = new THREE.BatchedMesh(MAX_INST, MAX_VERT, MAX_INDEX, material);
  mesh.name = 'crowd_far'; mesh.castShadow = false; mesh.receiveShadow = true; mesh.sortObjects = false; mesh.frustumCulled = false; mesh.perObjectFrustumCulled = true;
  // out of the mirror and the shadow maps: through the renderer's pass mask when it has one, otherwise on the layer
  // only the main camera sees (the lead's detailed mesh is kept out of the mirror the same way)
  if (G.render && G.render.setPassMask) G.render.setPassMask(mesh, { mirror: false, shadow: false }); else mesh.layers.set(3);
  mesh.visible = false; G.scene.add(mesh);   // (shown once it holds a geometry: an empty batch has no normals, and would compile a flat-shaded program)
  const baked = new Map(), queue = [];   // variant -> geometry ids by frame (null while it waits its turn)
  let used = 0, full = false, tris = 0, nGeo = 0;
  function bakeVariant(v) {
    if (full) return;
    const g = mq.group, model = g.children[0], keep = model.scale.clone();
    mq.setVariant(v); model.scale.setScalar(1); g.position.set(0, 0, 0); g.rotation.y = 0; mq.heading = 0; mq.pose = null; mq.state = 'normal';
    const s = mq.anim = makeAnimState(v * 1.618), ids = [], src = mq.farGeometry, animate = mq.cast ? animateNpc : animateRetro; mq.baking = true;
    const grab = (f) => { g.updateMatrixWorld(true); mq.skeleton.update(); const geo = bake(src, mq.skeleton); try { ids[f] = mesh.addGeometry(geo); tris += geo.index.count / 3; nGeo++; } catch (e) { full = true; } geo.dispose(); };
    s.speed = 0; for (let i = 0; i < 4; i++) animate(mq, 0.4); grab(FRAME_STAND);
    mq.pose = 'sit'; for (let i = 0; i < 3; i++) animate(mq, 0.4); grab(FRAME_SIT); mq.pose = null;
    s.speed = 1.35; for (let i = 0; i < 6; i++) animate(mq, 0.25);
    for (let f = 0; f < WALK_FRAMES; f++) { s.phase = f / WALK_FRAMES; animate(mq, 0.002); grab(f); }
    model.scale.copy(keep);
    if (!full) { baked.set(v, ids); mesh.visible = true; }
  }
  return {
    mesh,
    // the baked frames of a variant, or null if they are not made yet (one variant is baked per frame)
    frames(v) { const b = baked.get(v); if (b === undefined) { baked.set(v, null); queue.push(v); } return b || null; },
    update() { if (queue.length) bakeVariant(queue.shift()); },
    place(c, geoId) {
      let id = c._fi; if (id === undefined) { if (used >= MAX_INST) return; id = c._fi = mesh.addInstance(geoId); used++; c._fg = geoId; c._fon = true; }
      if (c._fg !== geoId) { mesh.setGeometryIdAt(id, geoId); c._fg = geoId; }
      if (!c._fon) { mesh.setVisibleAt(id, true); c._fon = true; }
      const sn = Math.sin(c.heading), cs = Math.cos(c.heading), a = c.scaleXZ, e = _m.elements;
      e[0] = cs * a; e[1] = 0; e[2] = -sn * a; e[3] = 0; e[4] = 0; e[5] = c.scaleY; e[6] = 0; e[7] = 0; e[8] = sn * a; e[9] = 0; e[10] = cs * a; e[11] = 0; e[12] = c.pos.x; e[13] = c.pos.y; e[14] = c.pos.z; e[15] = 1;
      mesh.setMatrixAt(id, _m);
    },
    hide(c) { if (c._fon) { mesh.setVisibleAt(c._fi, false); c._fon = false; } },
    stats: () => ({ variants: baked.size, geometries: nGeo, trisPerPose: nGeo ? Math.round(tris / nGeo) : 0, instances: used, full }),
  };
}
