// Shared build context for the props module: textures, kits, the static batch, instanced clutter
// (fallen leaves, litter, scanned models), flashing beacons, colliders and lights.
import * as THREE from 'three';
import { Parts, Batch, xf } from './kit.js';
import { makeAtlas, makeFoliage, makeLeafSheet, makeChainlink } from './atlas.js';
import { makeFurniture } from './furniture.js';
import { makeAlleyKit } from './alley.js';
import { makeClosureKit } from './closure.js';
import { makeClutterKit } from './clutter.js';
import { makeTree } from './tree.js';
import { loadModels, buildInstances } from './models.js';
import { ensureBreakables, mergePrototype } from '../breakables.js';

const PI = Math.PI;
const LEAF_COLS = [0xa07a26, 0xb48a2e, 0x8a5e20, 0x7a4a1e, 0x66562a, 0x986a28, 0x54381c, 0xae923a, 0x603618];
const SCRAP_COLS = [0xb0aca0, 0x9c978a, 0x8a8678, 0xb8b29c, 0x7c786a, 0xa8a288];
const CAN_COLS = [0xb8bcc0, 0xa82820, 0x2a6a3a, 0xd8d4c8, 0x1c4a9a, 0xc8a020, 0xe8e4dc];

export async function makeContext(G) {
  const rng = G.rng.fork('props');
  const atlas = makeAtlas(G,rng), foliage = makeFoliage(G,rng), leafSheet = makeLeafSheet(G,rng), chain = makeChainlink();
  const custom = { '@atlas':atlas.mat, '@atlas_lit':atlas.lit, '@decal':atlas.decal, '@foliage':foliage.mat, '@chain':chain.mat };
  const kit = {atlas,foliage}, F = makeFurniture(kit), A = makeAlleyKit(kit), C = makeClosureKit(kit), K = makeClutterKit(kit,A);
  const models = await loadModels(G), trees = [];
  for (let i=0;i<4;i++) trees.push(makeTree(rng.fork('tree'+i),foliage));
  const assets = {atlas,foliage,leafSheet,custom,F,A,C,K,models,trees,cache:new Map(),protoCache:new Map()};
  const ctx = context(G,assets);
  ctx.fork = (world,target) => context(world,assets,target);
  return ctx;
}

function context(G, assets, target) {
  const rng = G.rng.fork('props'), group = new THREE.Group(); group.name = 'props';
  const {atlas,foliage,leafSheet,custom,F,A,C,K,trees,cache,protoCache} = assets;
  const models = target ? Object.fromEntries(Object.entries(assets.models).map(([id,model])=>[id,{...model,mats:[]}])) : assets.models;
  const batch = new Batch(G,custom);
  const cached = (key, fn) => { let p = cache.get(key); if (!p) { p = fn(); cache.set(key, p); } return p; };
  const protoOf = (parts, name) => {
    let pr = protoCache.get(parts);
    if (!pr) {
      const entries = parts.list.map((p) => ({ geo: p.geo, mat: ctx.batch.material(p.mat) })).filter((e) => e.mat);
      pr = mergePrototype(entries, name);
      protoCache.set(parts, pr);
    }
    return pr;
  };
  const modelProto = (id) => {
    const mod = models[id]; if (!mod) return null;
    let pr = protoCache.get(mod.parts);
    if (!pr) {
      const entries = mod.parts.map((p) => ({ geo: p.geometry.clone().applyMatrix4(p.matrix), mat: p.material }));
      pr = mergePrototype(entries, id);
      protoCache.set(mod.parts, pr);
    }
    return pr;
  };

  const grade = G.gradeY;
  const ctx = {
    G, rng, group, atlas, foliage, batch, F, A, C, K, models, trees, cached, PartsClass: Parts, treeBlock: [],
    steamVents: [], beacons: [], lights: [], occupied: [], stats: { tris: 0, calls: 0 },
    leaves: [], scraps: [], cans: [],

    place(parts, x, y, z, heading = 0, s = 1) { batch.at(parts, x, y + grade(x, z), z, heading, s); return parts; },
    placeM(parts, m) {
      const world = m.clone();
      world.elements[13] += grade(m.elements[12], m.elements[14]);
      batch.place(parts, world);
      return parts;
    },
    // These cables are authored in world x/z and can span several lamp posts.
    wire(parts) { batch.place(parts, new THREE.Matrix4(), grade); },
    circle(x, z, r, y0, y1, tag = 'prop') { const dy = grade(x, z); return G.collision.addCircle({ x, z, r, y0: y0 + dy, y1: y1 + dy, tag }); },
    // footprint w (local X) by d (local Z), turned by heading -> axis-aligned box
    box(x, z, w, d, heading, y0, y1, tag = 'prop') {
      const c = Math.abs(Math.cos(heading)), s = Math.abs(Math.sin(heading)), hx = (c * w + s * d) / 2, hz = (s * w + c * d) / 2;
      const dy = grade(x, z);
      return G.collision.addBox({ minX: x - hx, maxX: x + hx, minZ: z - hz, maxZ: z + hz, y0: y0 + dy, y1: y1 + dy, tag });
    },
    breakable(kind, parts, x, y, z, heading = 0, col = null, opts = {}) {
      const dy = grade(x, z), br = ensureBreakables(G);
      let collider = null;
      if (col) {
        if (col.r) collider = ctx.circle(x, z, col.r, y, y + col.h, col.tag || 'prop');
        else collider = ctx.box(x, z, col.w, col.d, heading, y, y + col.h, col.tag || 'prop');
      }
      const proto = typeof parts === 'string' ? modelProto(parts) : protoOf(parts, opts.protoName || kind);
      if (!proto) return null;
      return br.add(kind, proto, x, y + dy, z, heading, { collider, scale: opts.scale });
    },
    occupy(x, z, r) { ctx.occupied.push(x, z, r); },
    free(x, z, r, pad = 0.35) { const o = ctx.occupied; for (let i = 0; i < o.length; i += 3) { const dx = o[i] - x, dz = o[i + 1] - z, rr = o[i + 2] + r + pad; if (dx * dx + dz * dz < rr * rr) return false; } return true; },

    model(id, x, y, z, heading = 0, s = 1, rx = 0, rz = 0) { const m = models[id]; if (!m) return false; m.mats.push(xf(x, y + grade(x, z), z, rx, heading, rz, s)); return true; },

    // one flashing amber lamp; phase 0..1
    beacon(x, y, z, phase = 0, period = 1.1, withLight = true, size = 1) {
      y += grade(x, z);
      const light = withLight && G.render?.addLight ? G.render.addLight({ type: 'point', pos: [x, y + 0.05, z], color: 0xff9a1a, intensity: 22, distance: 9, on: false, halo: true, haloSize: 0.55 }) : null;
      ctx.beacons.push({ x, y, z, phase, period, light, on: false, size });
    },
    light(o) { if (!G.render?.addLight) return null; o.pos[1] += grade(o.pos[0], o.pos[2]); const h = G.render.addLight(o); ctx.lights.push(h); return h; },

    // fallen leaves: n clusters scattered round (x, z) on ground height y
    leafDrift(r, x, y, z, n, radX, radZ) {
      for (let i = 0; i < n; i++) {
        const a = r() * PI * 2, d = Math.sqrt(r());
        ctx.leaves.push(x + Math.cos(a) * d * radX, y + 0.004 + r() * 0.006, z + Math.sin(a) * d * radZ, r() * PI * 2, r.range(0.2, 0.34), r.pick(LEAF_COLS));
      }
    },
    scrap(r, x, y, z, s) { ctx.scraps.push(x, y + 0.004 + r() * 0.004, z, r() * PI * 2, s ?? r.range(0.09, 0.16), r.pick(SCRAP_COLS)); },
    can(r, x, y, z) { ctx.cans.push(x, y, z, r() * PI * 2, r.range(0.9, 1.4), r.pick(CAN_COLS)); },
    tree(i, x, y, z, heading, s = 1) {
      y += grade(x, z);
      const t = trees[i % trees.length]; batch.at(t, x, y, z, heading, s);
      G.collision.addCircle({ x, z, r: t.trunkR * s + 0.04, y0: y, y1: y + 4, tag: 'tree' });
      return t;
    },

    finish() {
      for (const scatter of [ctx.leaves, ctx.scraps, ctx.cans]) {
        for (let i = 0; i < scatter.length; i += 6) scatter[i + 1] += grade(scatter[i], scatter[i + 2]);
      }
      batch.build(group);
      ctx.stats.tris += batch.triCount;
      G.breakables?.flushToGroup(group, { castShadow: true, receiveShadow: true, mergeBy: G.lod?.on ? G.lod.cellAt : () => 0 });
      const inst = buildInstances(models, group); ctx.stats.tris += inst.tris;
      const m = new THREE.Matrix4(), col = new THREE.Color();
      // leaves: each instance is a loose cluster of four leaves
      if (ctx.leaves.length) {
        const pos = [], uv = [], nor = [], lr = rng.fork('leafgeo');
        for (let k = 0; k < 6; k++) {
          const cx = lr.range(-1, 1), cz = lr.range(-1, 1), a = lr() * PI * 2, s = lr.range(0.17, 0.27), u0 = (k % 2) * 0.5, v0 = k % 4 < 2 ? 0.5 : 0;
          const co = Math.cos(a) * s, si = Math.sin(a) * s, tilt = lr.range(-0.05, 0.05);
          const P4 = [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([px, pz]) => [cx + px * co - pz * si, (px + pz) * tilt * 0.3, cz + px * si + pz * co, u0 + (px + 1) * 0.25, v0 + (pz + 1) * 0.25]);
          for (const i of [0, 2, 1, 0, 3, 2]) { pos.push(P4[i][0], P4[i][1], P4[i][2]); uv.push(P4[i][3], P4[i][4]); nor.push(0, 1, 0); }
        }
        const g = new THREE.BufferGeometry();
        g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3)); g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
        const n = ctx.leaves.length / 6, im = new THREE.InstancedMesh(g, leafSheet.mat, n), L = ctx.leaves;
        for (let i = 0; i < n; i++) { m.copy(xf(L[i * 6], L[i * 6 + 1], L[i * 6 + 2], 0, L[i * 6 + 3], 0, L[i * 6 + 4])); im.setMatrixAt(i, m); im.setColorAt(i, col.setHex(L[i * 6 + 5]).multiplyScalar(0.8)); }
        im.receiveShadow = true; im.name = 'props_leaves'; im.computeBoundingSphere(); group.add(im); ctx.stats.tris += n * 12;
      }
      // paper scraps: each instance is three crumpled flyers
      if (ctx.scraps.length) {
        const sr = rng.fork('scrapgeo'), geos = [];
        const parts = new Parts();
        for (let k = 0; k < 3; k++) {
          const g = new THREE.PlaneGeometry(1, 1.3, 1, 1); g.rotateX(-PI / 2);
          const p = g.attributes.position; for (let i = 0; i < p.count; i++) p.setY(i, sr.range(0, 0.22));
          const uvA = g.attributes.uv, u0 = (k % 2) * 0.5, v0 = k < 2 ? 0.5 : 0, R = atlas.REGIONS.flyer;
          for (let i = 0; i < uvA.count; i++) uvA.setXY(i, (R[0] + (u0 + uvA.getX(i) * 0.5) * R[2]) / 2048, 1 - (R[1] + (1 - (v0 + uvA.getY(i) * 0.5)) * R[3]) / 2048);
          g.computeVertexNormals(); g.applyMatrix4(xf(sr.range(-1.6, 1.6), 0, sr.range(-1.6, 1.6), 0, sr() * PI * 2, 0, sr.range(0.6, 1)));
          geos.push(g.toNonIndexed());
        }
        for (const g of geos) parts.add('@atlas', g);
        const merged = new Batch(G, custom); merged.place(parts, new THREE.Matrix4());
        const tmp = new THREE.Group(); const [mesh] = merged.build(tmp);
        const sm = atlas.mat.clone(); sm.side = THREE.DoubleSide; sm.roughness = 0.5; sm.name = 'props_scraps';
        const n = ctx.scraps.length / 6, im = new THREE.InstancedMesh(mesh.geometry, sm, n), L = ctx.scraps;
        for (let i = 0; i < n; i++) { m.copy(xf(L[i * 6], L[i * 6 + 1], L[i * 6 + 2], 0, L[i * 6 + 3], 0, L[i * 6 + 4])); im.setMatrixAt(i, m); im.setColorAt(i, col.setHex(L[i * 6 + 5])); }
        im.receiveShadow = true; im.name = 'props_scraps'; im.computeBoundingSphere(); group.add(im); ctx.stats.tris += n * 6;
      }
      if (ctx.cans.length) {
        const g = new THREE.CylinderGeometry(0.033, 0.033, 0.12, 8); g.rotateZ(PI / 2); g.translate(0, 0.033, 0);
        const cm = new THREE.MeshStandardMaterial({ roughness: 0.32, metalness: 0.55 }); cm.name = 'props_cans';
        const n = ctx.cans.length / 6, im = new THREE.InstancedMesh(g, cm, n), L = ctx.cans;
        for (let i = 0; i < n; i++) { m.copy(xf(L[i * 6], L[i * 6 + 1], L[i * 6 + 2], 0, L[i * 6 + 3], 0, [L[i * 6 + 4], 1, 1])); im.setMatrixAt(i, m); im.setColorAt(i, col.setHex(L[i * 6 + 5])); }
        im.castShadow = true; im.receiveShadow = true; im.name = 'props_cans'; im.computeBoundingSphere(); group.add(im); ctx.stats.tris += n * 28;
      }
      // beacons: one instanced lens mesh, colour driven per frame
      if (ctx.beacons.length) {
        const g = new THREE.SphereGeometry(0.075, 8, 5); g.scale(1, 1.15, 1);
        const bm = new THREE.MeshBasicMaterial({ color: 0xffffff }); bm.name = 'props_beacon';
        const im = new THREE.InstancedMesh(g, bm, ctx.beacons.length);
        ctx.beacons.forEach((b, i) => { m.copy(xf(b.x, b.y, b.z, 0, 0, 0, b.size)); im.setMatrixAt(i, m); im.setColorAt(i, col.setRGB(0.22, 0.09, 0.01)); });
        im.name = 'props_beacons'; im.computeBoundingSphere(); group.add(im); ctx.beaconMesh = im; ctx.stats.tris += ctx.beacons.length * 64;
      }
      (target ?? G.scene).add(group);
      return group;
    },

    time: 0,
    update(dt) {
      ctx.time += dt;
      const im = ctx.beaconMesh; if (!im) return;
      const arr = im.instanceColor.array, bs = ctx.beacons; let dirty = false;
      for (let i = 0; i < bs.length; i++) {
        const b = bs[i], ph = (ctx.time / b.period + b.phase) % 1, on = ph < 0.4;
        if (on === b.on && ctx.time > dt) continue;
        b.on = on; dirty = true;
        arr[i * 3] = on ? 9 : 0.22; arr[i * 3 + 1] = on ? 3.6 : 0.09; arr[i * 3 + 2] = on ? 0.25 : 0.01;
        if (b.light) b.light.on = on;
      }
      if (dirty) im.instanceColor.needsUpdate = true;
    },
  };
  return ctx;
}
