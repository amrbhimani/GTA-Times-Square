// Level of detail for a city bigger than one view: the level is cut into cells (G.level.cells: rectangles with a
// `range`), and every static mesh a world module merged for the whole level is split along them. A cell's
// modelled detail (facades, kerbside furniture, lamp posts) is drawn while the camera is within `range` of the
// cell; further away it is hidden and the backdrop's facade shader draws the cell's buildings instead (one
// instanced box per lot, src/world/backdrop/city.js `proxies`). Ground surfaces (roads, pavements, plazas) are
// split too but always drawn, so the frustum still culls them cell by cell.
// A level without cells (downtown, Times Square on its own) gets none of this: every call is a no-op.
import * as THREE from 'three';
import { makeStreaming } from './stream.js';
import { rectangleIndex } from '../core/rectangle_index.js';

const HYST = 24;   // metres of hysteresis, so a camera standing on a cell's range does not flip it every frame

export function makeLod(G) {
  const cells = (G.level.cells || []).map((c, i) => ({ ...c, i, near: true, dist: 0, objs: [] }));
  const on = cells.length > 1 && G.params.lod !== '0';
  const nearby = rectangleIndex(cells, 128);
  const cellAt = (x, z) => {
    for (const c of nearby(x,z)) if (x >= c.minX && x < c.maxX && z >= c.minZ && z < c.maxZ) return c.i;
    let best = 0, bd = Infinity;   // outside every cell: the nearest one
    for (const c of cells) { const d = Math.max(c.minX - x, x - c.maxX, 0) + Math.max(c.minZ - z, z - c.maxZ, 0); if (d < bd) { bd = d; best = c.i; } }
    return best;
  };

  // Use the same centre for a complete building and its distant facade, including
  // wedge-shaped lots where one edge follows a diagonal street.
  function lotCell(lot) {
    let {minX,maxX,diag} = lot;
    if (diag) {
      const mid = (diag.xN + diag.xS)/2;
      if (diag.f === 'W') minX = mid;
      else maxX = mid;
    }
    return cellAt((minX+maxX)/2, (lot.minZ+lot.maxZ)/2);
  }

  // Split a merged mesh into one mesh per cell, by triangle centroid. Returns the new meshes (or [mesh] when the
  // whole mesh lies in one cell); the caller puts them where the original was.
  function splitGeometry(geo) {
    const pos = geo.attributes.position, idx = geo.index, nTri = (idx ? idx.count : pos.count) / 3;
    // Chain triangle indices in encounter order per cell. Visit each triangle and each
    // referenced vertex once per output, without scanning the whole city for every cell.
    const next = new Int32Array(nTri), groups = new Map();
    for (let t = 0; t < nTri; t++) {
      const a = idx ? idx.getX(t * 3) : t * 3, b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1, c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
      const x = (pos.getX(a) + pos.getX(b) + pos.getX(c)) / 3, z = (pos.getZ(a) + pos.getZ(b) + pos.getZ(c)) / 3;
      const k = cellAt(x, z);
      let group = groups.get(k);
      if (!group) {
        group = { first:t, last:t, count:0 };
        groups.set(k, group);
      } else next[group.last] = t;
      group.last = t;
      group.count++;
    }
    if (groups.size < 2) return [{ cell: groups.keys().next().value ?? 0, geo }];
    const out = [], remap = new Int32Array(pos.count).fill(-1);
    for (const [k, group] of groups) {
      const newIdx = new Uint32Array(group.count * 3);
      const originals = new Uint32Array(Math.min(pos.count, newIdx.length));
      let nv = 0, w = 0;
      for (let t = group.first; w < newIdx.length; t = next[t]) {
        for (let j = 0; j < 3; j++) {
          const v = idx ? idx.getX(t * 3 + j) : t * 3 + j;
          if (remap[v] < 0) { originals[nv] = v; remap[v] = nv++; }
          newIdx[w++] = remap[v];
        }
      }
      for (let m = 0; m < nv; m++) remap[originals[m]] = -1;
      const g = new THREE.BufferGeometry();
      for (const name in geo.attributes) {
        const A = geo.attributes[name], s = A.itemSize, src = A.array, dst = new src.constructor(nv * s);
        for (let m = 0; m < nv; m++) {
          const v = originals[m];
          for (let q = 0; q < s; q++) dst[m * s + q] = src[v * s + q];
        }
        g.setAttribute(name, new THREE.BufferAttribute(dst, s, A.normalized));
      }
      g.setIndex(new THREE.BufferAttribute(nv > 65535 ? newIdx : Uint16Array.from(newIdx), 1));
      g.computeBoundingSphere(); g.computeBoundingBox();
      out.push({ cell: k, geo: g });
    }
    return out;
  }

  // mode: 'detail' (drawn near only) | 'ground' (always drawn; split only for culling) | 'far' (drawn far only)
  function split(mesh, mode = 'detail', range) {
    if (!on || !mesh.isMesh || mesh.isInstancedMesh || mesh.isSkinnedMesh || !mesh.geometry?.attributes?.position) return [mesh];
    if (mesh.userData.cell !== undefined) { track(mesh, mesh.userData.cell, mode, range); return [mesh]; }   // (built for one cell)
    const parts = splitGeometry(mesh.geometry);
    if (parts.length === 1) { track(mesh, parts[0].cell, mode, range); return [mesh]; }
    const meshes = parts.map(({ cell, geo }) => {
      const m = new THREE.Mesh(geo, mesh.material);
      m.name = cell === 0 ? mesh.name : mesh.name + '@' + cells[cell].id;   // (the first cell's part keeps the name: tools find meshes by it)
      m.castShadow = mesh.castShadow; m.receiveShadow = mesh.receiveShadow; m.renderOrder = mesh.renderOrder;
      m.layers.mask = mesh.layers.mask; m.frustumCulled = mesh.frustumCulled; m.userData = { ...mesh.userData, lodCell: cells[cell].id };
      m.position.copy(mesh.position); m.quaternion.copy(mesh.quaternion); m.scale.copy(mesh.scale);
      if (mesh.onBeforeRender !== THREE.Object3D.prototype.onBeforeRender) m.onBeforeRender = mesh.onBeforeRender;
      track(m, cell, mode, range);
      return m;
    });
    mesh.geometry.dispose();
    return meshes;
  }
  // An instanced mesh of static things (litter, bags, crates): one instanced mesh per cell, by instance position.
  function splitInstanced(im, mode = 'detail', range) {
    if (!on || !im.isInstancedMesh) return [im];
    const n = im.count, by = new Map(), m4 = new THREE.Matrix4(), p = new THREE.Vector3();
    for (let i = 0; i < n; i++) { im.getMatrixAt(i, m4); p.setFromMatrixPosition(m4).applyMatrix4(im.matrixWorld); const k = cellAt(p.x, p.z); if (!by.has(k)) by.set(k, []); by.get(k).push(i); }
    if (by.size < 2) { track(im, by.size ? by.keys().next().value : 0, mode, range); return [im]; }
    const out = [], col = new THREE.Color();
    for (const [k, list] of by) {
      const o = new THREE.InstancedMesh(im.geometry, im.material, list.length);
      list.forEach((i, j) => { im.getMatrixAt(i, m4); o.setMatrixAt(j, m4); if (im.instanceColor) { im.getColorAt(i, col); o.setColorAt(j, col); } });
      if (im.userData.items) {
        for (let j = 0; j < list.length; j++) {
          const it = im.userData.items[list[j]];
          if (it) { it._im = o; it._idx = j; }
        }
      }
      o.instanceMatrix.needsUpdate = true; if (o.instanceColor) o.instanceColor.needsUpdate = true;
      o.name = im.name + '@' + cells[k].id; o.castShadow = im.castShadow; o.receiveShadow = im.receiveShadow; o.renderOrder = im.renderOrder;
      o.layers.mask = im.layers.mask; o.frustumCulled = im.frustumCulled; o.userData = { ...im.userData };
      o.position.copy(im.position); o.quaternion.copy(im.quaternion); o.scale.copy(im.scale);
      o.computeBoundingSphere(); track(o, k, mode, range); out.push(o);
    }
    return out;
  }
  // Split every direct mesh child of a group in place. modeOf(mesh) picks each one's mode (null: leave it whole).
  function splitGroup(group, modeOf = () => 'detail', range) {
    if (!on) return;
    group.updateMatrixWorld(true);
    for (const m of [...group.children]) {
      if (!m.isMesh) continue;
      const mode = modeOf(m); if (!mode) continue;
      const parts = m.isInstancedMesh ? splitInstanced(m, mode, range) : split(m, mode, range);
      if (parts.length > 1 || parts[0] !== m) { const i = group.children.indexOf(m); group.remove(m); for (const p of parts) group.add(p); void i; }
    }
  }
  // range: this object's own detail distance (small things, kerbside furniture, go sooner than buildings), else the cell's
  function track(obj, cell, mode = 'detail', range) {
    if (!on) return;
    const c = cells[typeof cell === 'number' ? cell : cells.findIndex((q) => q.id === cell)];
    if (!c) return;
    obj.userData.lodCell = c.id;
    if (mode !== 'ground') c.objs.push({ obj, mode, range: Math.min(range ?? c.range, c.range), near: null });
  }

  const cp = new THREE.Vector3();
  // Exporters and deterministic captures need the complete scene graph.
  const stream = G.params.stream === '1' || (!G.testMode && G.params.stream !== '0' && !G.params.only && !G.params.skip);
  function update() {
    if (!on) return;
    if (stream && G.scene) {
      api.stream ??= makeStreaming(G, cells);
      api.stream.update(G.camera.position.x, G.camera.position.z, G.time?.realDt ?? 1/60);
      return;
    }
    cp.copy(G.camera.position);
    for (const c of cells) {
      const d = Math.hypot(Math.max(c.minX - cp.x, cp.x - c.maxX, 0), Math.max(c.minZ - cp.z, cp.z - c.maxZ, 0));
      c.dist = d;
      c.near = c.near ? d < c.range + HYST : d < c.range;
      for (const e of c.objs) {
        const near = e.near ? d < e.range + HYST : d < e.range;
        if (near === e.near) continue;
        e.near = near; e.obj.visible = e.mode === 'far' ? !near : near;
      }
    }
  }
  const api = {
    on, cells, cellAt, lotCell, split, splitInstanced, splitGroup, track, update,
    // (for the checks) which cells are drawn in detail right now
    nearCells() { return cells.filter((c) => c.near).map((c) => c.id); },
  };
  return api;
}
