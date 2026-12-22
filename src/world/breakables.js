// Breakable street furniture and poles: shared prototype merger, per-type instancing, spatial lookup,
// and intact -> dynamic visual swap. Used by street/ and props/; Jolt physics (vehicles/jolt/breakables.js)
// breaks items above their momentum threshold and drives their 3D pose while falling.
// In legacy mode, items stay intact and register normal G.collision blockers.
import * as THREE from 'three';

const _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _p = new THREE.Vector3(), _s = new THREE.Vector3();
const _zero = new THREE.Matrix4().makeScale(0, 0, 0);
const CELL = 16;
const keyOf = (ix, iz) => (ix + 32768) * 65536 + (iz + 32768);

// Physical properties and break difficulty (breakImpulse in N*s = carMass * closingSpeed).
// Lighter street clutter breaks on a tap; benches/signs need a real bump; hydrants, planters,
// streetlamps and security bollards take significant speed or a heavier vehicle.
export const BREAKABLE_SPECS = {
  cone:       { shape: 'cyl', r: 0.16, h: 0.70, mass: 5,   breakImpulse: 220,   shearLoss: 0.05, comY: 0.22, restitution: 0.30, friction: 0.55 },
  aframe:     { shape: 'box', hx: 0.30, hy: 0.50, hz: 0.25, mass: 14,  breakImpulse: 900,   shearLoss: 0.10, comY: 0.45, restitution: 0.25, friction: 0.55 },
  cafe:       { shape: 'box', hx: 1.00, hy: 0.48, hz: 0.06, mass: 24,  breakImpulse: 1800,  shearLoss: 0.15, comY: 0.48, restitution: 0.20, friction: 0.55 },
  can:        { shape: 'cyl', r: 0.29, h: 0.90, mass: 25,  breakImpulse: 1800,  shearLoss: 0.15, comY: 0.45, restitution: 0.25, friction: 0.55 },
  crate:      { shape: 'box', hx: 0.35, hy: 0.30, hz: 0.35, mass: 30,  breakImpulse: 2100,  shearLoss: 0.18, comY: 0.30, restitution: 0.20, friction: 0.60 },
  bin:        { shape: 'cyl', r: 0.29, h: 1.08, mass: 35,  breakImpulse: 2200,  shearLoss: 0.18, comY: 0.52, restitution: 0.20, friction: 0.55 },
  meter:      { shape: 'cyl', r: 0.07, h: 1.40, mass: 28,  breakImpulse: 2400,  shearLoss: 0.20, comY: 0.75, restitution: 0.20, friction: 0.50, sparks: true },
  barricade:  { shape: 'box', hx: 0.95, hy: 0.72, hz: 0.16, mass: 40,  breakImpulse: 2500,  shearLoss: 0.20, comY: 0.65, restitution: 0.20, friction: 0.55 },
  papers:     { shape: 'box', hx: 0.25, hy: 0.60, hz: 0.22, mass: 42,  breakImpulse: 2600,  shearLoss: 0.20, comY: 0.58, restitution: 0.15, friction: 0.60 },
  barrel:     { shape: 'cyl', r: 0.31, h: 0.90, mass: 45,  breakImpulse: 2800,  shearLoss: 0.22, comY: 0.45, restitution: 0.20, friction: 0.55 },
  sign:       { shape: 'cyl', r: 0.07, h: 2.75, mass: 45,  breakImpulse: 4400,  shearLoss: 0.26, comY: 1.45, restitution: 0.20, friction: 0.50, sparks: true },
  rack:       { shape: 'box', hx: 0.40, hy: 0.42, hz: 0.06, mass: 55,  breakImpulse: 4500,  shearLoss: 0.28, comY: 0.42, restitution: 0.20, friction: 0.55, sparks: true },
  bench:      { shape: 'box', hx: 0.92, hy: 0.45, hz: 0.31, mass: 115, breakImpulse: 5500,  shearLoss: 0.30, comY: 0.42, restitution: 0.15, friction: 0.60 },
  pay:        { shape: 'box', hx: 0.21, hy: 0.72, hz: 0.16, mass: 110, breakImpulse: 6800,  shearLoss: 0.32, comY: 0.72, restitution: 0.15, friction: 0.55, sparks: true },
  pedLamp:    { shape: 'cyl', r: 0.16, h: 4.60, mass: 130, breakImpulse: 7200,  shearLoss: 0.34, comY: 2.10, restitution: 0.20, friction: 0.50, sparks: true },
  post:       { shape: 'box', hx: 0.28, hy: 0.62, hz: 0.27, mass: 140, breakImpulse: 7800,  shearLoss: 0.35, comY: 0.60, restitution: 0.15, friction: 0.55, sparks: true },
  hydrant:    { shape: 'cyl', r: 0.17, h: 0.80, mass: 180, breakImpulse: 10500, shearLoss: 0.40, comY: 0.40, restitution: 0.15, friction: 0.55, sparks: true },
  cabinet:    { shape: 'box', hx: 0.45, hy: 0.72, hz: 0.28, mass: 220, breakImpulse: 11500, shearLoss: 0.40, comY: 0.72, restitution: 0.15, friction: 0.55, sparks: true },
  streetLamp: { shape: 'cyl', r: 0.19, h: 8.50, mass: 280, breakImpulse: 13500, shearLoss: 0.42, comY: 3.40, restitution: 0.18, friction: 0.50, sparks: true },
  planter:    { shape: 'box', hx: 0.75, hy: 0.30, hz: 0.31, mass: 380, breakImpulse: 15000, shearLoss: 0.45, comY: 0.30, restitution: 0.10, friction: 0.70 },
  bollard:    { shape: 'cyl', r: 0.09, h: 0.90, mass: 160, breakImpulse: 16500, shearLoss: 0.50, comY: 0.45, restitution: 0.15, friction: 0.55, sparks: true },
};

// Merge a list of { geo, mat } (all non-indexed) into one multi-material BufferGeometry.
export function mergePrototype(entries, name = 'breakable') {
  const byMat = new Map();
  for (const e of entries) {
    if (!e.geo || !e.mat) continue;
    const g = e.geo.index ? e.geo.toNonIndexed() : e.geo;
    let bucket = byMat.get(e.mat);
    if (!bucket) { bucket = []; byMat.set(e.mat, bucket); }
    bucket.push(g);
  }
  const materials = [];
  const matsIn = [...byMat.entries()];
  const hasUV = matsIn.some(([, list]) => list.some((g) => g.attributes.uv));
  const hasCol = matsIn.some(([, list]) => list.some((g) => g.attributes.color));
  let totalVerts = 0;
  for (const [, list] of matsIn) for (const g of list) totalVerts += g.attributes.position.count;

  const pos = new Float32Array(totalVerts * 3);
  const nor = new Float32Array(totalVerts * 3);
  const uv = hasUV ? new Float32Array(totalVerts * 2) : null;
  const col = hasCol ? new Float32Array(totalVerts * 3).fill(1) : null;
  const groups = [];
  let offset = 0;

  for (const [mat, list] of matsIn) {
    const start = offset;
    for (const g of list) {
      const p = g.attributes.position, n = g.attributes.normal, u = g.attributes.uv, c = g.attributes.color;
      const count = p.count;
      for (let i = 0; i < count; i++) {
        const vi = offset + i;
        pos[vi * 3] = p.getX(i); pos[vi * 3 + 1] = p.getY(i); pos[vi * 3 + 2] = p.getZ(i);
        if (n) { nor[vi * 3] = n.getX(i); nor[vi * 3 + 1] = n.getY(i); nor[vi * 3 + 2] = n.getZ(i); }
        if (uv && u) { uv[vi * 2] = u.getX(i); uv[vi * 2 + 1] = u.getY(i); }
        if (col && c) { col[vi * 3] = c.getX(i); col[vi * 3 + 1] = c.getY(i); col[vi * 3 + 2] = c.getZ(i); }
      }
      offset += count;
    }
    if (offset > start) {
      groups.push([start, offset - start, materials.length]);
      materials.push(mat);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
  if (uv) geometry.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  if (col) geometry.setAttribute('color', new THREE.BufferAttribute(col, 3));
  for (const [start, count, mi] of groups) geometry.addGroup(start, count, mi);
  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return { name, geometry, materials: materials.length === 1 ? materials[0] : materials };
}

export function protoFromStreetBufs(ctx, bufs, name) {
  if (ctx.prototypes?.has(name)) return ctx.prototypes.get(name);
  const entries = [];
  for (const [key, buf] of bufs.map) {
    if (!buf.count) continue;
    const mat = key[0] === '@' ? ctx.custom.get(key) : ctx.G.mats.get(key);
    if (!mat) continue;
    entries.push({ geo: buf.build(), mat });
  }
  const proto=mergePrototype(entries,name);
  ctx.prototypes?.set(name,proto);
  return proto;
}

export function makeBreakables(G) {
  const items = [];
  const grid = new Map();
  const pendingBatches = [];
  const blasts = [];
  const dynamicGroup = new THREE.Group();
  dynamicGroup.name = 'breakables_dynamic';
  G.scene?.add(dynamicGroup);

  let nextId = 1;
  const cand = [];
  let stamp = 0;

  function visit(item,fn) {
    const reach = item.spec.shape === 'cyl' ? item.spec.r : Math.hypot(item.spec.hx, item.spec.hz);
    for (let ix = Math.floor((item.x - reach) / CELL); ix <= Math.floor((item.x + reach) / CELL); ix++) {
      for (let iz = Math.floor((item.z - reach) / CELL); iz <= Math.floor((item.z + reach) / CELL); iz++) {
        const k = keyOf(ix, iz);
        fn(k);
      }
    }
  }

  function file(item) {
    visit(item,k=>{
      if (!grid.has(k)) grid.set(k,[]);
      grid.get(k).push(item);
    });
  }

  function removeItems(list) {
    for (const item of list) {
      visit(item,k=>{
        const bucket=grid.get(k), i=bucket?.indexOf(item) ?? -1;
        if (i>=0) bucket.splice(i,1);
        if (!bucket?.length) grid.delete(k);
      });
      const i=items.indexOf(item);
      if (i>=0) items.splice(i,1);
      item._im=null;
    }
  }

  function add(kind, proto, x, y, z, heading = 0, opts = {}) {
    const spec = BREAKABLE_SPECS[kind];
    if (!spec) throw new Error(`breakables: unknown kind "${kind}"`);
    const item = {
      id: nextId++, kind, spec, proto,
      x, y, z, heading,
      hy: spec.shape === 'cyl' ? spec.h / 2 : spec.hy,
      scale: opts.scale ?? 1,
      collider: opts.collider || null,
      light: opts.light || null,
      onBreak: opts.onBreak || null,
      broken: false,
      pose: null,
      _im: null, _idx: -1, mesh: null,
    };
    if (item.collider) item.collider.breakable = item;
    items.push(item);
    file(item);
    pendingBatches.push(item);
    return item;
  }

  function near(x, z, r) {
    stamp++; cand.length = 0;
    for (let ix = Math.floor((x - r) / CELL); ix <= Math.floor((x + r) / CELL); ix++) {
      for (let iz = Math.floor((z - r) / CELL); iz <= Math.floor((z + r) / CELL); iz++) {
        const a = grid.get(keyOf(ix, iz));
        if (!a) continue;
        for (let i = 0; i < a.length; i++) {
          const o = a[i];
          if (o._st !== stamp) { o._st = stamp; cand.push(o); }
        }
      }
    }
    return cand;
  }

  // The kerb carries some 60 kinds of small thing (20 of them parking signs) with a few of each to a cell, and an
  // instanced mesh each came to 200 draws a frame for about 30 materials. `mergeBy` (x, z -> cell) bakes the light
  // prototypes of a cell into one mesh, a draw per material; breaking an item then collapses its own vertices.
  // Heavy prototypes stay instanced: baked copies of those would cost more memory than their draws are worth.
  // Lamps too: their lit heads belong in the wet-road mirror, which leaves the merged furniture out.
  const MERGE_MAX_VERTS = 1600, LAMPS = new Set(['streetLamp', 'pedLamp']);
  function bakeCell(list) {
    const slots = new Map();   // material -> the vertex ranges that use it
    let total = 0;
    for (const it of list) {
      const { geometry: g, materials } = it.proto, n = g.attributes.position.count;
      it._ranges = [];
      for (const part of g.groups.length ? g.groups : [{ start: 0, count: n, materialIndex: 0 }]) {
        const mat = Array.isArray(materials) ? materials[part.materialIndex] : materials;
        if (!slots.has(mat)) slots.set(mat, []);
        slots.get(mat).push({ it, start: part.start, count: part.count });
        total += part.count;
      }
    }
    const first = list[0].proto.geometry.attributes, names = ['position', 'normal', 'uv', 'color'].filter((k) => first[k]);
    const out = Object.fromEntries(names.map((k) => [k, new Float32Array(total * first[k].itemSize)]));
    const geometry = new THREE.BufferGeometry(), mats = [], normal = new THREE.Matrix3();
    let o = 0;
    for (const [mat, uses] of slots) {
      geometry.addGroup(o, uses.reduce((n, u) => n + u.count, 0), mats.length); mats.push(mat);
      for (const { it, start, count } of uses) {
        const src = it.proto.geometry.attributes;
        placement(it); normal.getNormalMatrix(_m);
        it._ranges.push([o, count]);
        for (const k of names) {
          const size = src[k].itemSize, a = src[k].array, to = out[k];
          if (k === 'position' || k === 'normal') for (let i = 0; i < count; i++) {
            _p.fromArray(a, (start + i) * 3);
            if (k === 'position') _p.applyMatrix4(_m); else _p.applyMatrix3(normal).normalize();
            _p.toArray(to, (o + i) * 3);
          } else to.set(a.subarray(start * size, (start + count) * size), o * size);
        }
        o += count;
      }
    }
    for (const k of names) geometry.setAttribute(k, new THREE.BufferAttribute(out[k], first[k].itemSize));
    geometry.computeBoundingBox(); geometry.computeBoundingSphere();
    return new THREE.Mesh(geometry, mats.length === 1 ? mats[0] : mats);
  }
  function placement(it) {
    _q.setFromEuler(_e.set(0, it.heading, 0, 'YXZ'));
    return _m.compose(_p.set(it.x, it.y, it.z), _q, _s.setScalar(it.scale));
  }
  function hideIntact(item) {
    if (!item._im) return;
    if (item._ranges) {
      const p = item._im.geometry.attributes.position;
      for (const [start, count] of item._ranges) { p.array.fill(0, start * 3, (start + count) * 3); p.addUpdateRange(start * 3, count * 3); }
      p.needsUpdate = true;
    } else if (item._idx >= 0) {
      item._im.setMatrixAt(item._idx, _zero);
      item._im.instanceMatrix.needsUpdate = true;
    }
  }

  // Turn all pending items from a module (street or props) into one InstancedMesh per prototype
  // inside `group`, ready for G.lod.splitGroup.
  function flushToGroup(group, { castShadow = true, receiveShadow = true, onMesh = null, mergeBy = null } = {}) {
    if (!pendingBatches.length) return;
    const byProto = new Map();
    for (const item of pendingBatches) {
      let arr = byProto.get(item.proto);
      if (!arr) { arr = []; byProto.set(item.proto, arr); }
      arr.push(item);
    }
    pendingBatches.length = 0;
    const baked = new Map();
    for (const [proto, list] of byProto) {
      if (!proto || !proto.geometry) continue;
      const attrs = proto.geometry.attributes;
      if (mergeBy && attrs.position.count <= MERGE_MAX_VERTS && !LAMPS.has(list[0].kind)) {
        for (const it of list) {
          const cell = mergeBy(it.x, it.z), key = cell + (attrs.uv ? ':uv' : '') + (attrs.color ? ':color' : '');
          if (!baked.has(key)) baked.set(key, { cell, list: [] });
          baked.get(key).list.push(it);
        }
        continue;
      }
      const im = new THREE.InstancedMesh(proto.geometry, proto.materials, list.length);
      im.name = 'breakable_' + proto.name;
      im.castShadow = castShadow;
      im.receiveShadow = receiveShadow;
      im.userData.items = list;
      for (let i = 0; i < list.length; i++) {
        const it = list[i];
        im.setMatrixAt(i, placement(it));
        it._im = im;
        it._idx = i;
      }
      im.instanceMatrix.needsUpdate = true;
      im.computeBoundingSphere();
      onMesh?.(im);
      group.add(im);
    }
    for (const { cell, list } of baked.values()) {
      const mesh = bakeCell(list);
      mesh.name = 'merged_breakables';
      mesh.castShadow = castShadow; mesh.receiveShadow = receiveShadow;
      mesh.userData.items = list; mesh.userData.cell = cell;   // (cell: src/world/lod.js keeps the mesh whole)
      for (const it of list) it._im = mesh;
      onMesh?.(mesh);
      group.add(mesh);
    }
  }

  // Hide the intact instance, remove its static collision blocker, turn off any attached light,
  // and spawn a movable Three.js mesh aligned to its Jolt body center (offset down by hy).
  function breakItem(item, hitPos, hitNormal) {
    if (item.broken) return;
    item.broken = true;
    // Emit at the fixed pipe base before the detached body starts moving.
    if (item.kind === 'hydrant') G.events?.emit('hydrant_break', { x:item.x, y:item.y, z:item.z });
    hideIntact(item);
    if (item.collider) {
      G.collision.remove(item.collider);
      item.collider = null;
    }
    if (item.light) {
      item.light.on = false;
      item.light.intensity = 0;
      item.light.remove?.();
      item.light = null;
    }
    if (item.onBreak) { try { item.onBreak(item); } catch {} }
    if (item.proto && item.proto.geometry && G.scene) {
      const holder = new THREE.Group();
      holder.name = 'fallen_' + item.kind;
      const m = new THREE.Mesh(item.proto.geometry, item.proto.materials);
      m.position.y = -item.hy;
      m.scale.setScalar(item.scale);
      m.castShadow = true; m.receiveShadow = true;
      holder.add(m);
      holder.position.set(item.x, item.y + item.hy, item.z);
      holder.rotation.set(0, item.heading, 0, 'YXZ');
      dynamicGroup.add(holder);
      item.mesh = holder;
    }
    if (hitPos && item.spec.sparks) {
      G.fx?.sparks?.(hitPos.clone(), (hitNormal || new THREE.Vector3(0, 1, 0)).clone(), 12);
    }
  }

  function blast(pos, radius, force = 6) {
    blasts.push({ x: pos.x, y: pos.y, z: pos.z, radius, force });
  }

  return {
    items,
    add,
    near,
    flushToGroup,
    removeItems,
    breakItem,
    blast,
    blasts,
    stats: () => {
      let broken = 0;
      for (const it of items) if (it.broken) broken++;
      return { total: items.length, broken };
    },
  };
}

export function ensureBreakables(G) {
  if (!G.breakables) G.breakables = makeBreakables(G);
  return G.breakables;
}
