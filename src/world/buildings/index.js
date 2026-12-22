// Buildings: every lot in G.level.lots, as a procedural facade system.
// See styles.js (what each style is), facade.js (upper floors), ground.js (shopfronts, lobbies,
// garages, service walls), extras.js (fire escapes, roofs, pipes), signs.js (canvas atlases).
import * as THREE from 'three';
import { Batch, Frame, faceFrame, worldFrame, buildMeshes } from './batch.js';
import { STYLES, lotParams, varyStyle, GROUND_H, PARAPET } from './styles.js';
import { makeCardMaterial } from './windows.js';
import { buildUpper, buildBlank } from './facade.js';
import { makeGround } from './ground.js';
import { makeExtras } from './extras.js';
import { makeAtlases } from './signs.js';
import { createBillboards } from '../billboards/index.js';
import { createLandmarks } from '../landmarks/index.js';
import { rectangleIndex } from '../../core/rectangle_index.js';
import { polygonFaces, roofInterior } from './footprint.js';
import { followSun } from '../sunshadow.js';

const FACES = ['S', 'E', 'N', 'W'];

export async function create(G) {
  const group = new THREE.Group(); group.name = 'buildings';
  const level = G.level, uniforms = { uTime: { value: 0 }, uLit: { value: new THREE.Vector2(1, 1) } };
  G.tod?.on((p) => uniforms.uLit.value.set(p.glow.windows, p.glow.windowsOn), 'building windows');
  const atl = makeAtlases(G);
  const state = { lights: [], steamVents: [], ac: [], store: null, doors: [], stats: {}, lots: [] };

  // What is outside a face: 'street', 'alley', 'party' (another lot) or 'edge' (end of the map).
  function classify(lot, f) {
    let x = (lot.minX + lot.maxX) / 2, z = (lot.minZ + lot.maxZ) / 2;
    if (f === 'N') z = lot.minZ - 1.2; else if (f === 'S') z = lot.maxZ + 1.2; else if (f === 'W') x = lot.minX - 1.2; else x = lot.maxX + 1.2;
    const b = level.bounds; if (x < b.minX || x > b.maxX || z < b.minZ || z > b.maxZ) return 'edge';
    const s = G.surfaceAt(x, z); return s === 'lot' ? 'party' : s === 'alley' ? 'alley' : 'street';
  }
  const nearbyLots = rectangleIndex(level.lots, 40);
  function neighbourHeight(lot, f) {
    let x = (lot.minX + lot.maxX) / 2, z = (lot.minZ + lot.maxZ) / 2;
    if (f === 'N') z = lot.minZ - 1.2; else if (f === 'S') z = lot.maxZ + 1.2; else if (f === 'W') x = lot.minX - 1.2; else x = lot.maxX + 1.2;
    let h = 0; for (const l of nearbyLots(x,z)) if (l !== lot && x >= l.minX && x <= l.maxX && z >= l.minZ && z <= l.maxZ) h = Math.max(h, l.height);
    return h;
  }

  // ---- materials -----------------------------------------------------------------------------
  const cardMat = makeCardMaterial(uniforms);
  G.tod?.on((p) => { cardMat.envMapIntensity = p.glassSky ?? 1; }, 'window glass');
  const special = atl.materials;
  function resolve(key) {
    if (key === '@card') return { material: cardMat, attrs: ['c1', 'c2', 'c3'], cast: true };
    if (key.startsWith('@em:')) { const q = key.split(':'); return G.mats.emissive ? { material: G.mats.emissive(Number(q[1]), Number(q[2])), cast: false } : null; }
    if (key[0] === '@') { const s = special[key]; return s ? { material: s.material, cast: !!s.cast, colors: !!s.colors, order: s.order || 0 } : null; }
    const [name, color] = key.split('|');
    const m = color ? G.mats.get(name, { color: Number(color) }) : G.mats.get(name);
    const noCast = /^(glass|emissive|chrome|tile_|plastic_|aluminium|wood_painted|wood_dark|alley_)/.test(name);
    return { material: m, cast: !noCast, order: name.startsWith('glass') ? 2 : 0 };
  }

  const makeState = () => ({ lights: [], steamVents: [], ac: [], store: null, doors: [], stats: {}, lots: [] });

  function buildLot(lot, batch, state, builtByBlock, advertCandidates, options = {}) {
    const world = options.world ?? G;
    const B = new Batch(batch.map, lot.grade, world.gradeY), W0 = worldFrame(B);
    const lod = lot.outer || (G.params.wslod && lot.district === 'west_side') ? 1 : 0;
    const r = G.rng.fork('bld_' + lot.id + '_' + lot.seed);
    const S0 = STYLES[lot.style] || STYLES.brick_commercial, S1 = level.variety ? varyStyle(S0, G.rng.fork('vary_' + lot.id + '_' + lot.seed)) : S0;
    // (lot.litK: a lot may have fewer windows lit than its style, as the west side does toward the river)
    const S = lot.litK && lot.litK !== 1 ? { ...S1, litP: S1.litP * lot.litK } : S1;
    const P = lotParams(lot, S, r);
    if (!builtByBlock.has(lot.block)) builtByBlock.set(lot.block, []);
    const neighbours = builtByBlock.get(lot.block);
    if (level.variety) {
      // never the wall its neighbour already has: pick again from the archetype's own, then fall back to a tint of it
      const touch = (o) => o.block === lot.block && (((Math.abs(o.maxX - lot.minX) < 0.1 || Math.abs(lot.maxX - o.minX) < 0.1) && Math.min(o.maxZ, lot.maxZ) - Math.max(o.minZ, lot.minZ) > 1)
        || ((Math.abs(o.maxZ - lot.minZ) < 0.1 || Math.abs(lot.maxZ - o.minZ) < 0.1) && Math.min(o.maxX, lot.maxX) - Math.max(o.minX, lot.minX) > 1));
      const taken = new Set(neighbours.filter(touch).map((o) => o.wall)), rv = G.rng.fork('wall_' + lot.id), key = S.curtain ? 'spandrel' : 'wall';
      const cur = () => (S.curtain ? S.spandrel || 'glass_dark' : P.wall);
      for (let i = 0; i < 8 && taken.has(cur()) && !S.curtain; i++) P.wall = rv.pick(S.walls);
      if (taken.has(cur())) { const tint = cur().split('|')[0] + '|' + rv.pick(['0x8f8676', '0x6f6a62', '0xa5957d', '0x7d6a5a', '0x5c6470', '0x9a8f86']); if (S.curtain) S.spandrel = tint.replace(/\|.*/, '|' + rv.pick(['0x243a4e', '0x3a3326', '0x2a4038', '0x33303c'])); else P.wall = tint; }
      // nor its window grid
      for (const o of neighbours.filter(touch)) if (Math.abs(o.bayW - P.bayW) < 0.16 && Math.abs(o.winH - (S.winH || 0)) < 0.08) P.bayW += 0.42;
      void key;
    }
    state.lots.push({ id: lot.id, block: lot.block, style: lot.style, wall: S.curtain ? S.spandrel || 'glass_dark' : P.wall, trim: P.trim, bayW: +P.bayW.toFixed(2), winH: +(S.winH || 0).toFixed(2), divX: S.divX, minX: lot.minX, maxX: lot.maxX, minZ: lot.minZ, maxZ: lot.maxZ, signs: !!lot.signs });
    neighbours.push(state.lots.at(-1));
    const ctx = { G: world, B, r, lot, S, P, lod, atl: options.atlas ?? atl, state, ac: state.ac, uniforms };
    const sides = lot.p ? polygonFaces(lot.p) : FACES;
    const faces = lot.p ? sides.map((_,i) => String(i)) : sides;
    const surface = options.faceAt ?? classify;
    const frames = {};
    const kinds = {};
    faces.forEach((f,i) => {
      const side = sides[i];
      const face = lot.p ? new Frame(B, side.x, side.z, side.rx, side.rz, side.nx, side.nz, side.len) : side;
      const result = surface(lot, face);
      kinds[f] = typeof result === 'string' ? result : result.kind;
      const curb = kinds[f] === 'street' ? level.curbH : 0;
      if (lot.p) {
        face.gy = curb;
        face.sidewalk = result.sidewalk;
        frames[f] = face;
      } else frames[f] = faceFrame(B, lot, f, curb);
    });
    // main face: the first listed front that really is on a street, else any street face
    const main = [...lot.fronts, ...faces].find((f) => kinds[f] === 'street') || lot.fronts[0] || faces[0];
    // a lot with a diagonal face: roof furniture keeps to the rectangle that lies wholly inside the footprint
    const dg = lot.diag, lotR = !dg ? lot : dg.f === 'W' ? { ...lot, minX: Math.max(dg.xN, dg.xS) } : { ...lot, maxX: Math.min(dg.xN, dg.xS) };
    const ground = makeGround(ctx);
    const roof = lot.p ? { ...lot, ...roofInterior(lot.p, lot) } : lotR;
    const extras = makeExtras(roof === lot ? ctx : { ...ctx, lot: roof });
    const exposed = (f) => kinds[f] === 'street' || kinds[f] === 'alley';
    for (let i = 0; i < faces.length; i++) {
      const f = faces[i], F = frames[f], kind = kinds[f];
      // Foundation from the lot's lowest ground up to the grade under the wall, cut to the pavement's
      // half-cell drape. It shows only where the ground dips below a wall's straight foot.
      if (lot.footing != null) {
        const R = F.raw(), n = Math.ceil(F.len / ((options.terrain ?? G.terrain).cellM / 2)), lo = lot.footing - B.grade;
        for (let j = 0; j < n; j++) { const u0 = F.len * j / n, u1 = F.len * (j + 1) / n; R.quad('concrete_dirty', [u0, lo, 0], [u1, lo, 0], [u1, F.drop(u1), 0], [u0, F.drop(u0), 0], [0, 0, 1]); }
      }
      // Seen from outside, the face to the left of this one is the next in S,E,N,W order reversed.
      if (lot.p && (lot.height < GROUND_H + PARAPET || F.len < 2.6)) {
        buildBlank(F, lot, P.wall);
        continue;
      }
      const left = faces[(i + faces.length - 1) % faces.length], right = faces[(i + 1) % faces.length];
      const opt = { lod, extL: exposed(left), extR: exposed(right), kind, isMain: f === main, face: f, mainFrame: frames[main], main, depth: lot.p ? Math.min(roof.maxX - roof.minX, roof.maxZ - roof.minZ) : undefined };
      if (kind === 'street') {
        const up = buildUpper(ctx, F, lot, S, P, opt);
        ground.street(F, opt, up);
        extras.streetFace(F, opt, up);
      } else if (kind === 'alley') {
        const up = buildUpper(ctx, F, lot, STYLES.service, P, { ...opt, service: true });
        ground.service(F, opt, up);
        extras.serviceFace(F, opt, up);
      } else {
        buildBlank(F, lot, P.sideWall);
        if (kind === 'party') {
          const nh = (options.neighbourHeight ?? neighbourHeight)(lot, lot.p ? F : f);
          if (lot.height - nh > 4 && nh > 0) extras.partyFace(F, nh);
          if (!lot.outer && (lot.p || f === 'E' || f === 'W') && lot.height - nh > 9.5 && nh > 0) advertCandidates.push({ lot, F, nh, f, atStart: (f === 'W') === (main === 'N') });
        }
      }
    }
    const yRoof = lot.height - PARAPET;
    if (lot.tower) W0.faceY('roof_tar', yRoof, lotR.minX, lotR.maxX, lot.minZ, lot.maxZ, 1);   // the shaft stands on it: no roof furniture
    else extras.roof(frames, kinds, main);
    if (dg) {
      // the wedge of roof between that rectangle and the diagonal face
      const xa = dg.f === 'W' ? lotR.minX : lotR.maxX, pN = [dg.xN, yRoof, lot.minZ], pS = [dg.xS, yRoof, lot.maxZ], qN = [xa, yRoof, lot.minZ], qS = [xa, yRoof, lot.maxZ];
      if (dg.f === 'W') W0.quad('roof_tar', pN, pS, qS, qN, [0, 1, 0]); else W0.quad('roof_tar', qN, qS, pS, pN, [0, 1, 0]);
    }
    if (lot.p) return; // Surveyed lots provide collision independently of visible cells.
    if (dg) {
      // collision: a staircase of boxes that never stands proud of the facade
      const n = Math.max(2, Math.ceil((lot.maxZ - lot.minZ) / 5)), xd = (z) => dg.xN + (dg.xS - dg.xN) * (z - lot.minZ) / (lot.maxZ - lot.minZ);
      for (let i = 0; i < n; i++) {
        const z0 = lot.minZ + (lot.maxZ - lot.minZ) * i / n, z1 = lot.minZ + (lot.maxZ - lot.minZ) * (i + 1) / n;
        const box = { minX: lot.minX, maxX: lot.maxX, minZ: z0, maxZ: z1, y0: lot.footing ?? 0, y1: B.grade + lot.height, tag: 'building', ref: lot };
        if (dg.f === 'W') box.minX = Math.max(xd(z0), xd(z1)); else box.maxX = Math.min(xd(z0), xd(z1));
        G.collision.addBox(box);
      }
    } else G.collision.addBox({ minX: lot.minX, maxX: lot.maxX, minZ: lot.minZ, maxZ: lot.maxZ, y0: lot.footing ?? 0, y1: B.grade + lot.height, tag: 'building', ref: lot });
  }

  function addAC(state, target) {
    if (!state.ac.length) return null;
    const geo = atl.acGeometry();
    const im = new THREE.InstancedMesh(geo, atl.acMaterial, state.ac.length);
    const m4 = new THREE.Matrix4(), col = new THREE.Color();
    state.ac.forEach((a, i) => {
      const F = a.F; const p = F.world(a.u, a.y, a.d);
      m4.set(F.rx, 0, F.nx, p[0], 0, 1, 0, p[1], F.rz, 0, F.nz, p[2], 0, 0, 0, 1);
      im.setMatrixAt(i, m4); const v = 0.55 + a.s * 0.4; col.setRGB(v, v * 0.98, v * 0.93); im.setColorAt(i, col);
    });
    im.instanceMatrix.needsUpdate = true; im.castShadow = true; im.receiveShadow = true; im.name = 'bld_ac_units';
    im.computeBoundingSphere(); target.add(im);
    return im;
  }

  function* buildCell(lots, target, options) {
    const batch = new Batch(), state = makeState(), builtByBlock = new Map(), adverts = [];
    const cellOptions={...options,atlas:{...atl,...atl.streamed}};
    for (const lot of lots) {
      buildLot(lot,batch,state,builtByBlock,adverts,cellOptions);
      yield;
    }
    makeExtras({ G, r: G.rng.fork('bld_advert'), atl, state }).wallAdvert(adverts);
    buildMeshes(batch, resolve, target, 'all', G.params.stream !== '0');
    addAC(state, target);
    batch.map.clear();
    return state;
  }

  // Build whole lots in their proxy's cell. Flush the raw arrays after its last
  // lot, preserving the original order for neighbours, collision and lights.
  const batches = new Map(), remaining = new Map();
  const owner = lot => G.lod?.on ? G.lod.lotCell(lot) : 0;
  let triangles = 0;
  function flush(i, batch) {
    triangles += batch.tris();
    // Keep the full-float scene for the unstreamed export/comparison path.
    for (const mesh of buildMeshes(batch, resolve, group, 'all', G.params.stream !== '0')) {
      if (i) mesh.name += '@' + G.lod.cells[i].id;
      G.lod?.track(mesh, i, 'detail');
    }
    batch.map.clear();
  }
  for (const lot of level.lots) {
    if (lot.custom) continue;
    const i = owner(lot);
    remaining.set(i, (remaining.get(i) || 0) + 1);
  }
  const advertCandidates = [], builtByBlock = new Map();
  for (const lot of level.lots) {
    if (lot.custom) continue;
    const cell = owner(lot);
    if (!batches.has(cell)) batches.set(cell, new Batch());
    const batch = batches.get(cell);
    buildLot(lot, batch, state, builtByBlock, advertCandidates);
    remaining.set(cell, remaining.get(cell) - 1);
    if (remaining.get(cell) === 0) flush(cell, batch);
  }
  // The selected wall frames still point at their original cell's cleared map.
  makeExtras({ G, r: G.rng.fork('bld_advert'), atl, state }).wallAdvert(advertCandidates);
  for (const [i,batch] of batches) if (batch.map.size) flush(i, batch);
  const meshes = group.children.filter((o) => o.isMesh && !o.isInstancedMesh);

  const im = addAC(state, group);
  if (im) G.lod?.splitGroup(group, (m) => (m === im ? 'detail' : null));

  G.scene.add(group);
  // One-off buildings (lots marked `custom`) and the screens on the walls (lots with `signs`): a level
  // that has neither gets neither. G.world is where the game finds them.
  G.world = G.world || {};
  const part = async (label, fn) => { try { return await fn(); } catch (e) { console.error('[buildings] ' + label + ' failed: ' + (e && e.stack || e)); return null; } };
  if (level.lots.some((l) => l.custom) || level.redSteps) G.world.landmarks = await part('landmarks', () => createLandmarks(G));
  if (level.lots.some((l) => l.signs)) G.world.billboards = await part('billboards', () => createBillboards(G));
  for (const g of [group, G.world.landmarks?.group, G.world.billboards?.group]) followSun(G, g);
  const tris = triangles + state.ac.length * 12;
  const api = {
    group, meshes, lots: state.lots, lights: state.lights, steamVents: state.steamVents, doors: state.doors, adverts: state.advert || [],
    facadeKit: { buildCell },
    store: state.store || { door: new THREE.Vector3(level.store.door.x, G.gradeY(level.store.door.x, level.store.door.z) + level.curbH, level.store.door.z), inside: new THREE.Vector3(level.store.door.x, G.gradeY(level.store.door.x, level.store.door.z) + level.curbH, level.store.door.z - 4) },
    stats: { triangles: tris, meshes: meshes.length + (state.ac.length ? 1 : 0), lots: level.lots.length, acUnits: state.ac.length, lights: state.lights.length },
    update(dt) { uniforms.uTime.value += dt; G.world.billboards?.update(dt); G.world.landmarks?.update?.(dt); },
  };
  return api;
}
