// river: the edge of a level that lies on a river (G.level.river; the city's west side on the Hudson).
// The water itself is the backdrop's ground west of the bulkhead (src/world/backdrop/ground.js, lower than the
// street); this module builds what stands at the edge: the bulkhead wall and its coping, the railing along the
// esplanade, the paths and lawns of the park, its lamps, and the piers with their railings and sheds.
// The carrier museum moored at the pier off 46th St is built by carrier.js (when the level asks for it).
// Everything a person or a car could fall off has a collider: the river cannot be reached.
// Returns { group, update(dt), stats }.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { followSun } from '../sunshadow.js';

export async function create(G) {
  const R = G.level.river; if (!R) return null;
  const group = new THREE.Group(); group.name = 'river';
  const H = G.level.curbH, WY = R.waterY, park = R.park, S = R.shore;
  const rng = G.rng.fork('river');
  const parts = new Map();   // material key -> [geometry]
  const grade = G.gradeY, step = G.terrain ? G.terrain.cellM / 2 : Infinity;
  // Decks continue the bulkhead grade west. Only the upper vertices of piles
  // and seawalls follow land. Their submerged ends and weed bands stay level.
  const segments = len => Math.max(1, Math.ceil(len / step));
  function add(key, geo, waterline = false, submergedBase = false) {
    if (!waterline && G.terrain) {
      const p = geo.attributes.position;
      for (let i = 0; i < p.count; i++) {
        if (submergedBase && p.getY(i) < 0) continue;
        p.setY(i, p.getY(i) + grade(p.getX(i), p.getZ(i)));
      }
      geo.computeVertexNormals();
    }
    if (!parts.has(key)) parts.set(key, []);
    parts.get(key).push(geo);
  }
  const box = (key, x0, x1, y0, y1, z0, z1) => {
    const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0, x1 <= S ? 1 : segments(x1 - x0), 1, segments(z1 - z0));
    g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2);
    add(key, g, y1 < 0, y0 < 0);
  };
  const cyl = (key, x, z, y0, y1, r, n = 8) => {
    const g = new THREE.CylinderGeometry(r, r, y1 - y0, n);
    g.translate(x, (y0 + y1) / 2, z);
    add(key, g, false, y0 < 0);
  };
  function col(x0, x1, z0, z1, y1 = H + 1.15, tag = 'barrier') {
    // Split long railings so they remain blocking on the full length of a slope.
    const n = segments(z1 - z0);
    for (let i = 0; i < n; i++) {
      const a = z0 + (z1 - z0) * i / n, b = z0 + (z1 - z0) * (i + 1) / n;
      const base = grade((x0 + x1) / 2, (a + b) / 2);
      G.collision.addBox({ minX: x0, maxX: x1, minZ: a, maxZ: b, y0: base, y1: base + y1, tag });
    }
  }
  const lights = [];

  // ---- the bulkhead: a concrete wall down to the water, a granite coping on top -------------------------
  // (it runs on past both ends of the level, as the real shore does, so the edge never just stops)
  const extra = G.level.island ? 0 : 900;
  const Z0 = G.level.bounds.minZ - extra, Z1 = G.level.bounds.maxZ + extra;
  box('concrete_dirty', S - 0.9, S, WY - 1.2, H - 0.02, Z0, Z1);
  box('stone_granite', S - 0.35, S + 0.55, H - 0.02, H + 0.06, Z0, Z1);
  // a dark band of weed and wet at the waterline
  box('metal_dark', S - 0.94, S - 0.88, WY - 0.2, WY + 0.55, Z0, Z1);

  // ---- railing along the esplanade: posts every 2.4 m, a top rail and a mid rail; open where a pier begins -------
  const piers = R.piers.slice().sort((a, b) => a.minZ - b.minZ);
  const gaps = piers.map((p) => [p.minZ + 0.6, p.maxZ - 0.6]);
  const runs = []; let z = park.minZ - 200;
  for (const [g0, g1] of gaps) { runs.push([z, g0]); z = g1; }
  runs.push([z, park.maxZ + 200]);
  const RX = S + 0.25;   // the railing stands on the coping
  const railing = (axis, c, a, b, inward) => {
    const len = b - a; if (len < 0.5) return;
    const n = Math.max(1, Math.round(len / 2.4));
    for (let i = 0; i <= n; i++) { const t = a + len * i / n; if (axis === 'z') cyl('metal_painted_black', c, t, H, H + 1.1, 0.035, 6); else cyl('metal_painted_black', t, c, H, H + 1.1, 0.035, 6); }
    for (const [y, r] of [[H + 1.08, 0.04], [H + 0.55, 0.022]]) {
      const g = new THREE.CylinderGeometry(r, r, len, 6, axis === 'z' ? segments(len) : 1); if (axis === 'z') g.rotateX(Math.PI / 2); else g.rotateZ(Math.PI / 2);
      g.translate(axis === 'z' ? c : (a + b) / 2, y, axis === 'z' ? (a + b) / 2 : c); add('metal_painted_black', g);
    }
    if (axis === 'z') col(c - 0.12, c + 0.12, a, b); else col(a, b, c - 0.12, c + 0.12);
    void inward;
  };
  for (const [a, b] of runs) railing('z', RX, Math.max(a, G.level.bounds.minZ - 60), Math.min(b, G.level.bounds.maxZ + 60));

  // ---- the park: the greenway (a bike path), a strip of lawn, the esplanade along the water -------------------
  // (the block is paved as a plaza by the street module; these lie a centimetre or two above it)
  // grass: a small painted texture of blades and bare patches, laid by world position (src/world/river: the one new surface)
  const grassTex = (() => {
    const c = document.createElement('canvas'); c.width = c.height = 256; const g = c.getContext('2d'), gr = G.rng.fork('grass');
    g.fillStyle = '#4b5531'; g.fillRect(0, 0, 256, 256);
    for (let i = 0; i < 2600; i++) { const x = gr() * 256, y = gr() * 256, l = 2 + gr() * 6, a = gr() * 0.6 - 0.3, v = gr(); g.strokeStyle = v < 0.25 ? '#2f3a1e' : v < 0.55 ? '#5a6a38' : v < 0.85 ? '#6b7a41' : '#80794e'; g.lineWidth = 1 + gr(); g.beginPath(); g.moveTo(x, y); g.lineTo(x + Math.sin(a) * l, y - Math.cos(a) * l); g.stroke(); }
    for (let i = 0; i < 14; i++) { const x = gr() * 256, y = gr() * 256, r = 6 + gr() * 18, gd = g.createRadialGradient(x, y, 0, x, y, r); gd.addColorStop(0, 'rgba(94,82,56,0.55)'); gd.addColorStop(1, 'rgba(94,82,56,0)'); g.fillStyle = gd; g.fillRect(x - r, y - r, 2 * r, 2 * r); }
    const t = new THREE.CanvasTexture(c); t.wrapS = t.wrapT = THREE.RepeatWrapping; t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t;
  })();
  const lawn = new THREE.MeshStandardMaterial({ map: grassTex, color: 0xb8b8b0, roughness: 0.95, metalness: 0 }); lawn.name = 'river_lawn';
  // (a lawn bed: its top is a quad whose texture coordinates are its world position, 3 m to a tile)
  const lawnBed = (x0, x1, z0, z1) => { const g = new THREE.PlaneGeometry(x1 - x0, z1 - z0, segments(x1 - x0), segments(z1 - z0)); g.rotateX(-Math.PI / 2); g.translate((x0 + x1) / 2, H + 0.05, (z0 + z1) / 2); const p = g.attributes.position, uv = g.attributes.uv; for (let i = 0; i < p.count; i++) uv.setXY(i, p.getX(i) / 3, p.getZ(i) / 3); add('@lawn', g); box('soil_planter', x0, x1, H - 0.02, H + 0.045, z0, z1); };
  const paint = G.mats.get('road_paint_white');
  for (const p of G.level.parks ?? []) lawnBed(p.minX, p.maxX, p.minZ, p.maxZ);
  const pz0 = park.minZ + 4, pz1 = park.maxZ - 4, gw = park.paths.greenway, lw = park.paths.lawn, es = park.paths.esplanade;
  box('asphalt_wet', gw.x0, gw.x1, H - 0.02, H + 0.012, pz0, pz1);
  box('@paint', (gw.x0 + gw.x1) / 2 - 0.06, (gw.x0 + gw.x1) / 2 + 0.06, H + 0.012, H + 0.016, pz0, pz1);
  box('sidewalk_concrete', es.x0, es.x1, H - 0.02, H + 0.01, pz0, pz1);
  // lawn beds between the paths, broken by cross paths every so often (and where each pier begins)
  const beds = []; let bz = pz0;
  while (bz < pz1 - 10) {
    const len = rng.range(36, 70); let b1 = Math.min(pz1, bz + len);
    for (const p of piers) if (b1 > p.minZ - 6 && bz < p.maxZ + 6) b1 = Math.min(b1, p.minZ - 6);
    if (b1 - bz > 8) { beds.push([bz, b1]); lawnBed(lw.x0, lw.x1, bz, b1); box('stone_granite', lw.x0 - 0.12, lw.x0, H - 0.02, H + 0.12, bz, b1); box('stone_granite', lw.x1, lw.x1 + 0.12, H - 0.02, H + 0.12, bz, b1); }
    bz = Math.max(b1 + rng.range(5, 8), bz + 10);
    for (const p of piers) if (bz > p.minZ - 6 && bz < p.maxZ + 6) bz = p.maxZ + 6;
  }
  // lamps along the esplanade: a post-top lantern every 24 m, lit by night
  for (let lz = pz0 + 6; lz < pz1; lz += 24) {
    const x = es.x1 + 0.5;
    if (piers.some((p) => lz > p.minZ - 4 && lz < p.maxZ + 4)) continue;   // (the way onto a pier stays open)
    cyl('metal_painted_black', x, lz, H, H + 0.5, 0.12, 8); cyl('metal_painted_black', x, lz, H + 0.5, H + 3.9, 0.055, 8);
    cyl('@globe', x, lz, H + 3.9, H + 4.35, 0.17, 10);
    lights.push(G.render?.addLight?.({ type: 'point', pos: [x, grade(x, lz) + H + 4.15, lz], color: 0xffc98a, intensity: 120, distance: 15, halo: true, haloSize: 0.9, cat: 'street' }));
    G.collision.addCircle({ x, z: lz, r: 0.14, y0: grade(x, lz), y1: grade(x, lz) + 4.4, tag: 'pole' });
  }

  // ---- the piers: a concrete deck on piles at the esplanade's level, railings on three sides, a shed on some ------
  for (const p of piers) {
    const x0 = p.minX, x1 = p.maxX;
    box('concrete_panel', x0, x1, WY - 0.4, H - 0.03, p.minZ, p.maxZ);       // the deck slab, down to the water
    box('sidewalk_concrete', x0, x1, H - 0.03, H + 0.005, p.minZ, p.maxZ);   // its walking surface
    box('metal_dark', x0 - 0.02, x1, WY - 0.6, WY + 0.4, p.minZ - 0.02, p.maxZ + 0.02);   // weed and wet at the waterline
    // fender piles along the long sides
    for (let x = x0 + 3; x < x1 - 2; x += 9) for (const zz of [p.minZ - 0.35, p.maxZ + 0.35]) cyl('wood_dark', x, zz, WY - 1, H + 0.6, 0.22, 7);
    railing('x', p.minZ + 0.25, x0 + 0.3, x1 - 0.6, 1); railing('x', p.maxZ - 0.25, x0 + 0.3, x1 - 0.6, -1); railing('z', x0 + 0.25, p.minZ + 0.25, p.maxZ - 0.25, 1);
    if (p.shed) {
      const s = p.shed;
      box('metal_galvanized', s.x0, s.x1, H, H + s.h, s.z0, s.z1); box('roof_tar', s.x0 - 0.4, s.x1 + 0.4, H + s.h, H + s.h + 0.5, s.z0 - 0.4, s.z1 + 0.4);
      for (let x = s.x0 + 8; x < s.x1 - 6; x += 16) for (const zz of [s.z0 - 0.06, s.z1 + 0.06]) box('@window', x - 2.5, x + 2.5, H + 2, H + 4.4, zz - 0.02, zz + 0.02);
      col(s.x0, s.x1, s.z0, s.z1, H + s.h, 'building');
    }
    // lamps down the pier
    for (let x = x1 - 20; x > x0 + 10; x -= 32) for (const zz of [p.minZ + 1.2, p.maxZ - 1.2]) {
      cyl('metal_painted_black', x, zz, H, H + 4.2, 0.06, 8); cyl('@globe', x, zz, H + 4.2, H + 4.6, 0.16, 10);
      lights.push(G.render?.addLight?.({ type: 'point', pos: [x, grade(x, zz) + H + 4.4, zz], color: 0xffd2a0, intensity: 95, distance: 14, halo: true, haloSize: 0.8, cat: 'street' }));
      G.collision.addCircle({ x, z: zz, r: 0.12, y0: grade(x, zz), y1: grade(x, zz) + 4.6, tag: 'pole' });
    }
  }

  // ---- materials and meshes ---------------------------------------------------------------------------------
  const globe = new THREE.MeshStandardMaterial({ color: 0x101010, emissive: 0xffd6a4, emissiveIntensity: 2.4, roughness: 0.4 }); globe.name = 'river_globe';
  const win = new THREE.MeshStandardMaterial({ color: 0x101214, emissive: 0xbfd2e0, emissiveIntensity: 0.9, roughness: 0.3 }); win.name = 'river_window';
  G.tod?.bindEmissive?.(globe, 'fixtures'); G.tod?.bindEmissive?.(win, 'windows');
  const custom = { '@lawn': lawn, '@globe': globe, '@window': win, '@paint': paint };
  let tris = 0;
  for (const [key, list] of parts) {
    const geo = mergeGeometries(list.map((g) => (g.index ? g.toNonIndexed() : g)), false); for (const g of list) g.dispose();
    const mat = custom[key] || G.mats.get(key);
    const m = new THREE.Mesh(geo, mat); m.name = 'river:' + key;
    m.receiveShadow = true; m.castShadow = !/^@|asphalt|sidewalk|stone_granite/.test(key);
    group.add(m); tris += geo.attributes.position.count / 3;
  }
  G.lod?.splitGroup(group, (m) => (/asphalt|sidewalk|concrete_dirty|stone_granite|lawn/.test(m.name) ? 'ground' : 'detail'));
  G.scene.add(group);
  followSun(G, group);

  // ---- the carrier museum ---------------------------------------------------------------------------------
  let carrier = null;
  if (R.carrier && G.params.carrier !== '0') {
    try { const mod = await import('./carrier.js'); carrier = mod.buildCarrier(G, R.carrier, group); } catch (e) { console.error('[river] carrier failed: ' + (e && e.stack || e)); }
  }
  G.world = G.world || {}; G.world.river = { group, carrier };
  return { group, carrier, lights, stats: { tris: Math.round(tris), meshes: group.children.length, lights: lights.length }, update(dt) { carrier?.update?.(dt); } };
}
