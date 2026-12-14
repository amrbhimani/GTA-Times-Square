// The carrier museum: a retired aircraft carrier moored along the north side of the pier off 46th St, as a
// harbour museum. An original ship: its name (MERIDIAN) is the game's own, it carries no hull number, no real
// ship's markings and no real museum's branding; the shapes are the generic ones every carrier of its era has
// (a long hull with a flared bow, an overhanging flight deck with an angled landing strip, an island on the
// starboard side, a few aircraft parked on deck).
// Everything is a handful of merged meshes in shared materials; the hull has one collider so nobody walks into it.
import * as THREE from 'three';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

export function buildCarrier(G, K, parent) {
  const WY = G.level.river.waterY, group = new THREE.Group(); group.name = 'carrier';
  const L = K.length, B = K.beam, DW = K.deck, DY = WY + K.deckY;      // deck height above the water
  const parts = new Map(); const add = (k, g) => {
    // (every piece as plain triangles with a position and a normal: the materials need nothing more, and they merge)
    let q = g.index ? g.toNonIndexed() : g; if (!q.attributes.normal) q.computeVertexNormals();
    for (const n of Object.keys(q.attributes)) if (n !== 'position' && n !== 'normal') q.deleteAttribute(n);
    if (!parts.has(k)) parts.set(k, []); parts.get(k).push(q); };
  const r = G.rng.fork('carrier');
  // local frame: +x toward the stern, the ship's centre line on z = 0, the waterline at y = 0. Placed bow to the river.
  const box = (k, x0, x1, y0, y1, z0, z1) => { const g = new THREE.BoxGeometry(x1 - x0, y1 - y0, z1 - z0); g.translate((x0 + x1) / 2, (y0 + y1) / 2, (z0 + z1) / 2); add(k, g); return g; };
  const cyl = (k, x, y0, y1, z, r0, r1 = r0, n = 10) => { const g = new THREE.CylinderGeometry(r1, r0, y1 - y0, n); g.translate(x, (y0 + y1) / 2, z); add(k, g); };

  // ---- the hull: lofted from cross-sections. A fine entry at the waterline that flares out, concave, to a broad
  // enclosed ("hurricane") bow under the flight deck; a raked stem; a rounded bilge; a parallel middle body whose upper
  // band (the hangar) is set in behind a ledge at the hangar deck; a transom stern.
  const DT = 1.0, dy = DY - WY, ytop = dy - DT;
  const sm = (a, b, v) => { const t = Math.min(1, Math.max(0, (v - a) / (b - a))); return t * t * (3 - 2 * t); };
  const LEV = [-8, -5, -2.2, -0.6, 0.6, 2.2, 4.4, 6.8, 9.0, 10.3, 10.45, 12.4, 14.0, ytop];
  const xBow = (y) => -L / 2 + 10 * Math.pow(1 - (y + 8) / (ytop + 8), 1.5);      // the stem: its foot 10 m aft of its head
  const xStern = (y) => L / 2 - (y < 3 ? 5 * (3 - y) / 11 : 0);                    // the transom, undercut below the waterline
  const wl = (x) => { const a = (x + L / 2) / (L * 0.32); if (a < 1) return B / 2 * Math.max(0.03, Math.sin(a * Math.PI / 2) ** 0.85); const s = (x - L * 0.36) / (L * 0.14); return B / 2 * (s > 0 ? 1 - 0.2 * s * s : 1); };
  const topW = (x) => { const a = Math.min(1, (x + L / 2) / 40), mid = B / 2 * 1.05; return DW * 0.25 + (mid - DW * 0.25) * a * a * (3 - 2 * a); };
  const recess = (x) => { const u = (x + L / 2) / L; return sm(0.19, 0.24, u) * (1 - sm(0.9, 0.94, u)); };
  const half = (x, y) => {
    if (y <= 0) return wl(x) * (1 - 0.42 * (y / -8) ** 2);
    let w = wl(x) + (topW(x) - wl(x)) * Math.pow(y / ytop, 1.8);
    if (y > 10.4) w += (B / 2 * 0.94 - w) * recess(x);
    return w;
  };
  const halfAt = (x, y) => half(x, y);
  const stations = 96;
  const pos = [], idx = [];
  for (let i = 0; i <= stations; i++) {
    const u = i / stations;
    for (let j = 0; j < LEV.length; j++) {
      const y = LEV[j], x = xBow(y) + (xStern(y) - xBow(y)) * u;
      let w = half(x, y);
      if (i === 0) w *= y > 0 ? Math.max(0.03, Math.pow(y / ytop, 2.4)) : 0.03;     // the stem's knife edge, opening to the bow's flat head
      pos.push(x, y, -w, x, y, w);
    }
  }
  const per = LEV.length * 2, vi = (i, j, s) => i * per + j * 2 + s;
  for (let i = 0; i < stations; i++) for (let j = 0; j < LEV.length - 1; j++) {
    idx.push(vi(i, j, 0), vi(i + 1, j, 0), vi(i + 1, j + 1, 0), vi(i, j, 0), vi(i + 1, j + 1, 0), vi(i, j + 1, 0));
    idx.push(vi(i, j, 1), vi(i + 1, j + 1, 1), vi(i + 1, j, 1), vi(i, j, 1), vi(i, j + 1, 1), vi(i + 1, j + 1, 1));
  }
  // transom and the bow's head (both flat plates across the two sides)
  for (const i of [0, stations]) for (let j = 0; j < LEV.length - 1; j++) {
    if (i === stations) idx.push(vi(i, j, 0), vi(i, j + 1, 0), vi(i, j + 1, 1), vi(i, j, 0), vi(i, j + 1, 1), vi(i, j, 1));
    else idx.push(vi(i, j, 0), vi(i, j + 1, 1), vi(i, j + 1, 0), vi(i, j, 0), vi(i, j, 1), vi(i, j + 1, 1));
  }
  const hull = new THREE.BufferGeometry(); hull.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3)); hull.setIndex(idx);
  // (flat-shaded across the hangar ledge and the stem, smooth elsewhere: split by toNonIndexed and recomputed normals per face would facet
  // the flare, so the loft keeps shared vertices and the ledge is two rings 15 cm apart)
  hull.computeVertexNormals();
  add('hull', hull);
  // boot-top: the dark band at the waterline (and below it, seen only through the water's surface)
  // (drawn by the hull's own shader, plateTone below: the boot-top, the plating, the streaks)

  // ---- the hangar band: big openings in the set-in side, with roller doors part-way down -------------------------------------
  const hy0 = 10.45;
  for (const s of [-1, 1]) for (const [x0, x1] of [[-L * 0.22, -L * 0.15], [-L * 0.04, L * 0.03], [L * 0.24, L * 0.31]]) {
    const z = s * (B / 2 * 0.94 + 0.02);
    box('dark', x0, x1, hy0 + 0.1, ytop - 0.3, z - 0.05, z + 0.05);
    box('island', x0, x1, ytop - 1.8, ytop - 0.3, z - 0.09, z + 0.09);                   // the roller door, rolled most of the way up
    for (let x = x0 + 4; x < x1 - 1; x += 4) box('seam', x - 0.2, x + 0.2, hy0 + 0.1, ytop - 1.8, z - 0.12, z + 0.12);   // door posts
  }
  // scattered portholes in the flare (a few, irregular, as on the real ships), and the anchors in their hawse pipes high on the bow
  for (const s of [-1, 1]) for (let x = -L / 2 + 22; x < L / 2 - 20; x += r.range(7, 16)) {
    const y = r.pick([5.2, 7.6, 7.6, 8.4]); if (r() < 0.35) continue;
    const z = s * (halfAt(x, y) + 0.04); cyl('dark', x, y, y + 0.06, z, 0.28, 0.28, 8);
    const g = new THREE.CylinderGeometry(0.28, 0.28, 0.12, 10); g.rotateX(Math.PI / 2); g.translate(x, y + 0.3, z); add('dark', g);
  }
  for (const s of [-1, 1]) {
    const x = -L / 2 + 13, y = 8.2, z = s * (halfAt(x, y) + 0.05);
    const g = new THREE.CylinderGeometry(1.0, 1.0, 0.5, 14); g.rotateX(Math.PI / 2); g.translate(x, y, z); add('dark', g);     // the hawse pipe
    box('mast', x - 0.25, x + 0.25, y - 3.2, y - 0.4, z - 0.25 * s, z + 0.35 * s);                                             // the anchor's shank
    box('mast', x - 1.6, x + 1.6, y - 3.6, y - 3.0, z - 0.2 * s, z + 0.4 * s);                                                // its crown and flukes
  }

  // ---- the flight deck: a slab overhanging the hull on both sides, square across the bow, with the angled deck to port -----
  const deck = new THREE.Shape();
  const DP = [[-L / 2 - 2, -DW * 0.235], [-L / 2 - 2, DW * 0.235], [-L / 2 + 10, DW * 0.31], [-L / 2 + 36, DW * 0.4], [-L * 0.08, DW * 0.42], [L * 0.04, DW * 0.6], [L * 0.2, DW * 0.63],
    [L * 0.28, DW * 0.5], [L / 2 - 8, DW * 0.46], [L / 2 + 3, DW * 0.4], [L / 2 + 3, -DW * 0.38], [L / 2 - 8, -DW * 0.42], [L * 0.25, -DW * 0.44], [-L * 0.25, -DW * 0.42], [-L / 2 + 36, -DW * 0.4], [-L / 2 + 10, -DW * 0.31]];
  deck.moveTo(DP[0][0], DP[0][1]); for (const [x, z] of DP.slice(1)) deck.lineTo(x, z); deck.lineTo(DP[0][0], DP[0][1]);
  const dg = new THREE.ExtrudeGeometry(deck, { depth: DT, bevelEnabled: false }); dg.rotateX(Math.PI / 2); dg.translate(0, dy + DT, 0);
  add('deck', dg);
  // the deck edge: a thick fascia all round, and the catwalk a metre below it, sticking out past the edge
  { const g = new THREE.ExtrudeGeometry(deck, { depth: 0.5, bevelEnabled: false }); g.rotateX(Math.PI / 2); g.translate(0, dy + 0.02, 0); add('hull', g); }
  {
    // the catwalk: the deck outline grown outward by 1.4 m (each edge pushed out along its normal), a thin slab
    const n = DP.length, grow = [];
    for (let i = 0; i < n; i++) {
      const p = DP[i], a = DP[(i + n - 1) % n], b = DP[(i + 1) % n];
      const e1 = [p[0] - a[0], p[1] - a[1]], e2 = [b[0] - p[0], b[1] - p[1]], l1 = Math.hypot(...e1), l2 = Math.hypot(...e2);
      const n1 = [e1[1] / l1, -e1[0] / l1], n2 = [e2[1] / l2, -e2[0] / l2], nx = n1[0] + n2[0], nz = n1[1] + n2[1], nl = Math.hypot(nx, nz) || 1;
      const k = 1.4 / Math.max(0.5, (n1[0] * nx + n1[1] * nz) / nl);
      grow.push([p[0] - nx / nl * k, p[1] - nz / nl * k]);
    }
    const cs = new THREE.Shape(); cs.moveTo(grow[0][0], grow[0][1]); for (const [x, z] of grow.slice(1)) cs.lineTo(x, z); cs.lineTo(grow[0][0], grow[0][1]);
    const hole = new THREE.Path(); hole.moveTo(DP[0][0], DP[0][1]); for (const [x, z] of DP.slice(1)) hole.lineTo(x, z); hole.lineTo(DP[0][0], DP[0][1]); cs.holes.push(hole);
    const g = new THREE.ExtrudeGeometry(cs, { depth: 0.18, bevelEnabled: false }); g.rotateX(Math.PI / 2); g.translate(0, dy - 1.0, 0); add('seam', g);
  }
  // ---- under the overhang: sponsons and braces, each a wedge whose underside slopes back in to the hull side ---------------
  // wedge(x0, x1, s, zIn, zOut, depth): a profile across the ship (inner edge on the hull, outer edge under the deck's edge)
  // extruded along it; its top at the deck's underside, its underside sloping from depth below the deck at the hull up to the edge
  const wedge = (k, x0, x1, s, zIn, zOut, depth, edge = 1.2) => {
    const sh = new THREE.Shape(); const yT = dy - 0.02;
    sh.moveTo(-s * zIn, yT); sh.lineTo(-s * zOut, yT); sh.lineTo(-s * zOut, yT - edge); sh.lineTo(-s * zIn, yT - depth); sh.lineTo(-s * zIn, yT);
    const g = new THREE.ExtrudeGeometry(sh, { depth: x1 - x0, bevelEnabled: false }); g.rotateY(Math.PI / 2); g.translate(x0, 0, 0);
    add(k, g);
  };
  // the deck-edge outline's half width at x on each side (port +1, starboard -1), from DP
  const edgeAt = (x, s) => { const side = s > 0 ? DP.filter((p) => p[1] > 0) : DP.filter((p) => p[1] < 0); side.sort((a, b) => a[0] - b[0]); for (let i = 0; i < side.length - 1; i++) if (x >= side[i][0] && x <= side[i + 1][0]) { const t = (x - side[i][0]) / (side[i + 1][0] - side[i][0]); return Math.abs(side[i][1] + (side[i + 1][1] - side[i][1]) * t); } return Math.abs(side[s > 0 ? side.length - 1 : 0][1]); };
  for (const s of [-1, 1]) {
    // a continuous gallery band under the edge along the middle body (shallow), and deeper sponsons at intervals
    for (let x = -L / 2 + 40; x < L / 2 - 10; x += 6) { const x1 = Math.min(x + 6, L / 2 - 10), xm = (x + x1) / 2; wedge('hull', x, x1 + 0.01, s, halfAt(xm, ytop) - 0.3, edgeAt(xm, s) - 0.15, 2.6, 0.9); }
    for (const [x0, x1] of s > 0 ? [[-L * 0.3, -L * 0.2], [-L * 0.05, L * 0.02], [L * 0.04, L * 0.12], [L * 0.13, L * 0.21], [L * 0.32, L * 0.42]] : [[-L * 0.33, -L * 0.24], [-L * 0.14, -L * 0.06], [L * 0.22, L * 0.3], [L * 0.34, L * 0.44]]) {
      // (each sponson broken into a run of smaller stepped pieces of differing depth with gaps between,
      // braced underneath, instead of one long wedge that read as a blank slab)
      const rsp = G.rng.fork('sponson' + s + '_' + Math.round(x0));
      for (let a = x0; a < x1 - 1.5; ) {
        const b = Math.min(x1, a + rsp.range(4.5, 8.5)), xm = (a + b) / 2, wall = halfAt(xm, ytop) - 0.3, edge = edgeAt(xm, s) - 0.1;
        const deep = (edge - wall > 6 ? 8.5 : 5.5) * rsp.range(0.55, 1.0), out = wall + (edge - wall) * rsp.range(0.75, 1.0);
        wedge('hull', a, b, s, wall, out, deep, rsp.range(1.2, 2.6));
        // a brace from the hull up to the piece's outer lip, and a ledge along its foot
        const g = new THREE.BoxGeometry(0.3, 0.3, Math.hypot(out - wall, deep)); g.rotateX(s * Math.atan2(deep - 1.2, out - wall) * -1 + 0); g.rotateX(s * Math.PI / 2 * 0); g.translate((a + b) / 2, dy - deep * 0.55, s * (wall + out) / 2); add('seam', g);
        box('seam', a, b, dy - deep - 0.25, dy - deep, Math.min(s * wall, s * (wall + 0.8)), Math.max(s * wall, s * (wall + 0.8)));
        a = b + rsp.range(0.6, 2.0);
      }
    }
    // braces under the bow's overhang: the flare carries the deck there, so only the knuckle plate along the head
  }
  const top = dy + DT;
  // markings: the landing strip's centre line and edges (angled), the axial centre line, the elevator outlines
  const ang = Math.atan2(DW * 0.62 - DW * 0.1, L * 0.18 - (-L * 0.12)) * 0.5;
  const paint = (k, x0, x1, z, w, a = 0) => { const g = new THREE.BoxGeometry(x1 - x0, 0.05, w); g.rotateY(-a); g.translate((x0 + x1) / 2, dy + DT + 0.03, z); add(k, g); };
  paint('white', -L * 0.48, L * 0.46, 0, 0.5);
  for (let x = -L * 0.12; x < L * 0.44; x += 9) paint('white', x, x + 5, DW * 0.18 + (x + L * 0.12) * Math.tan(ang) * 0.4, 0.45, ang * 0.4);
  paint('yellow', -L * 0.2, L * 0.44, DW * 0.05, 0.25, ang * 0.4);
  for (const [x, z] of [[-L * 0.3, -DW * 0.3], [L * 0.05, -DW * 0.33], [L * 0.32, DW * 0.38]]) { paint('yellow', x - 9, x + 9, z - 7, 0.25); paint('yellow', x - 9, x + 9, z + 7, 0.25); }
  // the name on the deck at the stern, big enough to read from the park
  // (and on the transom, below; both drawn from one canvas)
  const nameTex = (() => { const c = document.createElement('canvas'); c.width = 1024; c.height = 160; const g = c.getContext('2d'); g.fillStyle = '#000'; g.fillRect(0, 0, 1024, 160); g.fillStyle = '#e8e6df'; g.font = '700 120px "Helvetica Neue", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(K.name, 512, 86); const t = new THREE.CanvasTexture(c); t.colorSpace = THREE.SRGBColorSpace; t.anisotropy = 8; return t; })();
  const nameMat = new THREE.MeshStandardMaterial({ map: nameTex, alphaMap: nameTex, transparent: true, roughness: 0.7, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2 });
  { const g = new THREE.PlaneGeometry(26, 4); g.rotateX(-Math.PI / 2); g.rotateY(Math.PI / 2); g.translate(L * 0.42, dy + DT + 0.06, -DW * 0.1); const m = new THREE.Mesh(g, nameMat); m.name = 'carrier:name_deck'; group.add(m); }
  { const g = new THREE.PlaneGeometry(20, 3.1); g.rotateY(Math.PI / 2); g.translate(L / 2 + 0.25, hy0 - 2.5, 0); const m = new THREE.Mesh(g, nameMat); m.name = 'carrier:name_stern'; group.add(m); }

  // ---- the island: starboard (the side away from the pier), aft of midships. Long, narrow and tall, as the class was:
  // a deckhouse with chamfered ends, open bridge wings and catwalks with railings at every level, the navigating bridge
  // with its window band leaning out, the flag bridge and primary flight control above it, the raked funnel aft with its
  // cap, and a tall lattice mast carrying yards, a radar array, a dish and domes.
  // (the island's levels and its mast 1.35 times as tall, as the class's island stood over its deck)
  const IS = 1.35;
  const ix = L * 0.12, iz = -DW * 0.33;
  // prism(k, outline [[x, z]...], y0, y1, topScale): an upright prism on an outline in plan, its top scaled about its middle
  const prism = (k, pts, y0, y1, ts = 1) => {
    const sh = new THREE.Shape(); sh.moveTo(pts[0][0], -pts[0][1]); for (const [x, z] of pts.slice(1)) sh.lineTo(x, -z); sh.lineTo(pts[0][0], -pts[0][1]);
    const g = new THREE.ExtrudeGeometry(sh, { depth: y1 - y0, bevelEnabled: false }); g.rotateX(-Math.PI / 2);
    if (ts !== 1) { let cx = 0, cz = 0; for (const [x, z] of pts) { cx += x; cz += z; } cx /= pts.length; cz /= pts.length; const p = g.attributes.position; for (let i = 0; i < p.count; i++) if (p.getY(i) > (y1 - y0) * 0.5) { p.setX(i, cx + (p.getX(i) - cx) * ts); p.setZ(i, cz + (p.getZ(i) - cz) * ts); } }
    g.translate(0, y0, 0); g.computeVertexNormals(); add(k, g);
  };
  // a chamfered rectangle in plan: x0..x1 along the ship, half width w about zc, the ends' corners cut by c
  const cham = (x0, x1, zc, w, c) => [[x0 + c, zc - w], [x1 - c, zc - w], [x1, zc - w + c], [x1, zc + w - c], [x1 - c, zc + w], [x0 + c, zc + w], [x0, zc + w - c], [x0, zc - w + c]];
  // a railing along an axis-aligned run: posts every 1.6 m, a top rail and a knee rail
  const rail = (x0, z0, x1, z1, y) => {
    const len = Math.hypot(x1 - x0, z1 - z0), n = Math.max(1, Math.round(len / 1.6)), ax = Math.abs(x1 - x0) > Math.abs(z1 - z0);
    for (let i = 0; i <= n; i++) { const x = x0 + (x1 - x0) * i / n, z = z0 + (z1 - z0) * i / n; box('rail', x - 0.035, x + 0.035, y, y + 1.05, z - 0.035, z + 0.035); }
    for (const h of [1.0, 0.5]) { if (ax) box('rail', Math.min(x0, x1), Math.max(x0, x1), y + h, y + h + 0.05, z0 - 0.03, z0 + 0.03); else box('rail', x0 - 0.03, x0 + 0.03, y + h, y + h + 0.05, Math.min(z0, z1), Math.max(z0, z1)); }
  };
  // a platform (a grating slab) with railing on its three open sides; side s: +1 sticks out toward +z
  const platform = (x0, x1, zIn, zOut, y) => {
    box('seam', x0, x1, y - 0.25, y, Math.min(zIn, zOut), Math.max(zIn, zOut));
    rail(x0, zOut, x1, zOut, y); rail(x0, zIn, x0, zOut, y); rail(x1, zIn, x1, zOut, y);
    // two brackets under it
    for (const x of [x0 + 0.6, x1 - 0.6]) box('island', x - 0.12, x + 0.12, y - 1.4, y - 0.25, Math.min(zIn, zOut), Math.max(zIn, zOut));
  };
  const zi = iz + 3.8, zo = iz - 3.8;          // the island's inboard (deck side) and outboard faces at its base
  // the deckhouse: two tiers to 9 m, the lower one long
  prism('island', cham(ix - 24, ix + 22, iz, 3.8, 2.2), top, top + 5.2 * IS);
  prism('island', cham(ix - 21, ix + 20, iz, 3.6, 2.0), top + 5.2 * IS, top + 9.4 * IS);
  // doors and portholes on its inboard face, a dark stripe of the open 03 level gallery
  for (let x = ix - 19; x < ix + 18; x += 7.5) box('dark', x, x + 1.0, top, top + 2.1, zi - 0.05, zi + 0.04);
  for (let x = ix - 20; x < ix + 18; x += 2.6) box('dark', x, x + 0.5, top + 6.8 * IS, top + 7.3 * IS, iz + 3.6 - 0.05, iz + 3.6 + 0.04);
  // the 04 level: open wings and catwalks all round it
  prism('island', cham(ix - 17, ix + 14, iz, 3.4, 1.6), top + 9.4 * IS, top + 12.4 * IS);
  platform(ix - 19, ix + 15, iz + 3.4, iz + 5.6, top + 9.4 * IS);
  platform(ix - 19, ix - 6, iz - 3.4, iz - 5.0, top + 9.4 * IS);
  for (let x = ix - 16; x < ix + 13; x += 2.4) box('dark', x, x + 0.9, top + 10.6 * IS, top + 11.6 * IS, iz + 3.4 - 0.05, iz + 3.4 + 0.04);
  // the navigating bridge: its window band leaning out, mullions, a visor over it, bridge wings to both sides
  prism('island', cham(ix - 15, ix + 3, iz, 3.5, 1.6), top + 12.4 * IS, top + 13.3 * IS);
  prism('dark', cham(ix - 15.1, ix + 3.1, iz, 3.5, 1.6), top + 13.3 * IS, top + 15.0 * IS, 1.06);
  for (let x = ix - 13.5; x < ix + 2.5; x += 1.25) for (const z of [iz + 3.62, iz - 3.62]) box('island', x - 0.06, x + 0.06, top + 13.3 * IS, top + 15.0 * IS, z - 0.08, z + 0.08);
  prism('island', cham(ix - 15.6, ix + 3.6, iz, 3.95, 1.8), top + 15.0 * IS, top + 15.4 * IS);
  platform(ix - 13, ix - 7, iz + 3.5, iz + 7.5, top + 12.4 * IS);
  platform(ix - 13, ix - 7, iz - 3.5, iz - 6.0, top + 12.4 * IS);
  // the flag bridge and primary flight control above it, set back, with its own windows
  prism('island', cham(ix - 12, ix + 4, iz, 3.1, 1.4), top + 15.4 * IS, top + 17.0 * IS);
  prism('dark', cham(ix - 12.05, ix + 4.05, iz, 3.1, 1.4), top + 17.0 * IS, top + 18.3 * IS, 1.05);
  prism('island', cham(ix - 12.4, ix + 4.4, iz, 3.35, 1.5), top + 18.3 * IS, top + 18.7 * IS);
  platform(ix - 11, ix + 4, iz + 3.1, iz + 4.6, top + 18.7 * IS);
  // the funnel: aft, raked back, tapering, its cap dark with the uptakes' ends showing
  {
    const fx = ix + 13, rake = 2.6, H = 12;
    const g = new THREE.CylinderGeometry(1, 1, H, 8, 1); const p = g.attributes.position;
    for (let i = 0; i < p.count; i++) { const t = (p.getY(i) + H / 2) / H, sx = 5.2 - 1.2 * t, sz = 3.0 - 0.5 * t; p.setX(i, p.getX(i) * sx + rake * t); p.setZ(i, p.getZ(i) * sz); }
    g.computeVertexNormals(); g.translate(fx, top + 9.4 * IS + H / 2, iz); add('island', g);
    const c = new THREE.CylinderGeometry(1, 1, 1.0, 8); const q = c.attributes.position; for (let i = 0; i < q.count; i++) { q.setX(i, q.getX(i) * 4.15 + rake); q.setZ(i, q.getZ(i) * 2.55); }
    c.translate(fx, top + 9.4 * IS + H + 0.5, iz); add('dark', c);
    for (const dz of [-1.0, 1.0]) cyl('dark', fx + rake + 0.6, top + 9.4 * IS + H + 1.0, top + 9.4 * IS + H + 2.4, iz + dz, 0.5, 0.45, 8);
    platform(fx - 4, fx + 4, iz + 2.7, iz + 4.2, top + 17.5 * IS);
  }
  // searchlights and a pair of small directors on the wings
  for (const [x, z, y] of [[ix - 12, iz + 6.8, top + 12.4 * IS], [ix - 12, iz - 5.4, top + 12.4 * IS], [ix + 1, iz + 4.2, top + 18.7 * IS], [ix - 9, iz + 4.2, top + 18.7 * IS]]) { cyl('mast', x, y, y + 0.8, z, 0.12, 0.12, 6); cyl('dark', x, y + 0.8, y + 1.4, z, 0.38, 0.38, 10); }
  // ---- the lattice mast: four legs tapering to the top, braced in X every few metres, from the flag bridge's roof
  {
    const mx = ix - 4, mz = iz, y0 = top + 18.7 * IS, y1 = top + 44 * IS, w0 = 2.3, w1 = 0.5;
    const legAt = (y, sx, sz) => { const t = (y - y0) / (y1 - y0), w = w0 + (w1 - w0) * t; return [mx + sx * w, y, mz + sz * w]; };
    const strut = (a, b, r0 = 0.09) => { const v = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), len = v.length(); const g = new THREE.CylinderGeometry(r0, r0, len, 5, 1, true); g.translate(0, len / 2, 0); g.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.normalize()))); g.translate(a[0], a[1], a[2]); add('mast', g); };
    // (a tripod pole mast, as the class had: a heavy main pole and two raked legs to the bridge roof's
    // corners, in place of the four-legged lattice tower, which read as an electricity pylon)
    void legAt; void w0;
    strut([mx, y0, mz], [mx, y1, mz], 0.42);
    strut([mx, y1, mz], [mx, y1 + 7, mz], 0.2);
    for (const [dx, dz] of [[5.5, -2.6], [5.5, 2.6]]) strut([mx + dx, top + 18.7 * IS, mz + dz], [mx + 0.3, top + 33 * IS, mz], 0.26);
    // the main yard (wide), a lower yard, platforms with railings round the mast at two heights, arrays hung off the yards
    for (const [y, w] of [[top + 31 * IS, 19], [top + 37.5 * IS, 11]]) {
      box('mast', mx - 0.2, mx + 0.2, y, y + 0.35, mz - w / 2, mz + w / 2);
      for (const s of [-1, 1]) { cyl('mast', mx, y - 1.4, y, mz + s * w / 2, 0.05, 0.05, 4); for (const f of [0.3, 0.55, 0.8]) box('mast', mx - 0.25, mx + 0.25, y - 0.9, y, mz + s * w / 2 * f - 0.05, mz + s * w / 2 * f + 0.05); }
    }
    for (const [y, w] of [[top + 26 * IS, 3.4], [top + 34 * IS, 2.4]]) { box('seam', mx - w, mx + w, y - 0.2, y, mz - w, mz + w); rail(mx - w, mz - w, mx + w, mz - w, y); rail(mx - w, mz + w, mx + w, mz + w, y); rail(mx - w, mz - w, mx - w, mz + w, y); rail(mx + w, mz - w, mx + w, mz + w, y); }
    // the air-search radar: a big rectangular "bedspring" of bars on a frame, out in front of the mast on its platform
    { const ry = top + 26.4 * IS, rx = mx - 4.2, hw = 4.6, hh = 5.6; box('mast', rx - 0.15, rx + 0.15, ry - 0.2, ry + 0.2, mz - 0.15, mz + 0.15); box('mast', rx - 0.12, rx + 0.12, ry, ry + hh + 0.3, mz - 0.12, mz + 0.12);
      for (let y = ry + 0.3; y <= ry + hh; y += 0.5) box('mast', rx - 0.06, rx + 0.06, y, y + 0.08, mz - hw, mz + hw);
      for (let z = mz - hw; z <= mz + hw + 0.01; z += 0.7) box('mast', rx - 0.06, rx + 0.06, ry + 0.3, ry + hh, z - 0.04, z + 0.04);
      strut([mx - 0.4, top + 26 * IS, mz], [rx, ry, mz], 0.12); }
    // the dish at the top and the masthead whip
    { const d = new THREE.SphereGeometry(2.2, 14, 6, 0, Math.PI * 2, 0, 0.75); d.rotateZ(Math.PI / 2 + 0.25); d.translate(mx + 1.2, y1 + 1.4, mz); add('mast', d); cyl('mast', mx, y1, y1 + 1.4, mz, 0.15, 0.15, 6); cyl('mast', mx, y1 + 1.4, y1 + 8, mz, 0.06, 0.03, 4); }
    // radomes on the platforms and on the bridge roof
    for (const [x, y, z, r] of [[mx + 2.4, top + 34 * IS, mz + 1.6, 0.9], [ix - 9, top + 18.7 * IS, iz - 1.8, 1.4], [mx - 2.2, top + 26 * IS, mz - 2.0, 1.1]]) { const s = new THREE.SphereGeometry(r, 12, 8, 0, Math.PI * 2, 0, Math.PI * 0.6); s.translate(x, y + r * 0.35, z); add('white', s); cyl('island', x, y, y + r * 0.4, z, r * 0.7, r * 0.7, 10); }
    // whip antennas along the island's outboard edge
    for (const x of [ix - 20, ix - 10, ix + 6, ix + 18]) cyl('mast', x, top + 9.4 * IS, top + 22 * IS, iz - 3.9, 0.05, 0.03, 4);
  }

  // ---- the island, denser: the funnel's casing built into the island, a sponson carrying the island's outboard side
  // over the water, railed walkways on every roof, stairs between the levels, a heavier mast top with crossed yards and
  // antenna panels, and a dish on an outrigger --------------------------------------------------------------------------------
  {
    const railRunZ = (x0, x1, z, y) => { const n = Math.max(1, Math.round((x1 - x0) / 1.6)); for (let i = 0; i <= n; i++) { const x = x0 + (x1 - x0) * i / n; box('rail', x - 0.04, x + 0.04, y, y + 1.0, z - 0.04, z + 0.04); } for (const h of [1.0, 0.5]) box('rail', x0, x1, y + h, y + h + 0.05, z - 0.03, z + 0.03); };
    // the casing that carries the uptakes from the deckhouse into the funnel (so the funnel grows out of the island)
    prism('island', cham(ix + 6, ix + 19, iz, 3.3, 1.8), top + 9.4 * IS, top + 15.5 * IS, 0.94);
    for (let x = ix + 7; x < ix + 18; x += 1.8) box('dark', x, x + 0.7, top + 11 * IS, top + 14.5 * IS, iz + 3.12, iz + 3.18);   // louvres
    // the sponson under the island's outboard side, with brackets down the hull
    const zs = -(edgeAt(ix, -1) + 0.2);
    box('hull', ix - 22, ix + 20, dy - 0.6, dy + 0.02, zs - 1.8, zs + 0.2);
    for (let x = ix - 20; x <= ix + 18; x += 6) { const g = new THREE.BoxGeometry(0.35, 0.35, 5.2); g.rotateX(-0.7); g.translate(x, dy - 2.5, zs + 1.2); add('hull', g); }
    railRunZ(ix - 22, ix + 20, zs - 1.8, dy + 0.02);
    // walkways round the roofs, railed on the open side
    for (const [y, x0, x1, w] of [[top + 9.4 * IS, ix - 21, ix + 6, 3.6], [top + 12.4 * IS, ix - 17, ix + 14, 3.4], [top + 15.4 * IS, ix - 15.6, ix + 3.6, 3.95], [top + 18.7 * IS, ix - 12.4, ix + 4.4, 3.35]]) {
      railRunZ(x0, x1, iz - w, y); railRunZ(x0, x1, iz + w, y);
    }
    // stairs (inclined ladders) up the inboard face between the levels
    for (const [x, y0, y1] of [[ix - 20, top, top + 5.2 * IS], [ix - 3, top + 5.2 * IS, top + 9.4 * IS], [ix + 10, top + 9.4 * IS, top + 12.4 * IS], [ix - 16, top + 12.4 * IS, top + 15.4 * IS]]) {
      const h = y1 - y0, len = Math.hypot(h, 2.6), g = new THREE.BoxGeometry(0.8, len, 0.12); g.rotateZ(Math.atan2(2.6, h)); g.translate(x + 1.3, (y0 + y1) / 2, iz + 4.0); add('rail', g);
      const r2 = new THREE.BoxGeometry(0.05, len, 0.05); r2.rotateZ(Math.atan2(2.6, h)); r2.translate(x + 1.3, (y0 + y1) / 2 + 0.9, iz + 4.4); add('rail', r2);
    }
    // the mast top: a crossed yard with antenna panels hanging from it, a dish on an outrigger, more whips
    const mx = ix - 4, yy = top + 40 * IS;
    box('mast', mx - 3.5, mx + 3.5, yy, yy + 0.25, iz - 0.12, iz + 0.12);
    box('mast', mx - 0.12, mx + 0.12, yy, yy + 0.25, iz - 5, iz + 5);
    for (const dz of [-4.2, -2.4, 2.4, 4.2]) box('mast', mx - 0.3, mx + 0.3, yy - 1.6, yy, iz + dz - 0.04, iz + dz + 0.04);
    for (const dx of [-3, 3]) box('white', mx + dx - 0.25, mx + dx + 0.25, yy - 1.2, yy, iz - 0.3, iz + 0.3);
    { const ox = mx - 1, oy = top + 29 * IS, oz = iz + 3.2; box('mast', ox - 0.1, ox + 0.1, oy - 0.1, oy + 0.1, iz, oz); const d = new THREE.SphereGeometry(1.6, 12, 5, 0, Math.PI * 2, 0, 0.8); d.rotateX(-Math.PI / 2 + 0.3); d.translate(ox, oy + 0.6, oz + 0.3); add('mast', d); }
    for (const [x, z] of [[mx - 2, iz - 4.5], [mx + 2, iz + 4.5], [mx, iz - 3]]) cyl('mast', x, yy + 0.25, yy + 5, z, 0.04, 0.02, 3);
  }
  // ---- the deck edge's fine detail: the railing round the catwalk below the flight deck's edge, gun tubs and platforms
  // hung off the sides, signal halyards from the yards, a pole mast on the funnel --------------------------------------------
  {
    // railAlong: posts every 2.2 m and two rails, along any direction in plan
    const railAlong = (x0, z0, x1, z1, y, h = 1.05) => {
      const len = Math.hypot(x1 - x0, z1 - z0); if (len < 0.5) return;
      const a = Math.atan2(z1 - z0, x1 - x0), n = Math.max(1, Math.round(len / 2.2));
      for (let i = 0; i <= n; i++) { const x = x0 + (x1 - x0) * i / n, z = z0 + (z1 - z0) * i / n; box('rail', x - 0.04, x + 0.04, y, y + h, z - 0.04, z + 0.04); }
      for (const k of [h, h * 0.5]) { const g = new THREE.BoxGeometry(len, 0.06, 0.06); g.rotateY(-a); g.translate((x0 + x1) / 2, y + k, (z0 + z1) / 2); add('rail', g); }
    };
    // the catwalk's outer edge: the deck outline grown by 1.4 m (as built above), its railing just reaching the deck's level
    const n = DP.length, grown = [];
    for (let i = 0; i < n; i++) {
      const p = DP[i], a = DP[(i + n - 1) % n], b = DP[(i + 1) % n];
      const e1 = [p[0] - a[0], p[1] - a[1]], e2 = [b[0] - p[0], b[1] - p[1]], l1 = Math.hypot(...e1), l2 = Math.hypot(...e2);
      const n1 = [e1[1] / l1, -e1[0] / l1], n2 = [e2[1] / l2, -e2[0] / l2], nx = n1[0] + n2[0], nz = n1[1] + n2[1], nl = Math.hypot(nx, nz) || 1;
      const k = 1.35 / Math.max(0.5, (n1[0] * nx + n1[1] * nz) / nl);
      grown.push([p[0] - nx / nl * k, p[1] - nz / nl * k]);
    }
    for (let i = 0; i < n; i++) { const p = grown[i], q = grown[(i + 1) % n]; railAlong(p[0], p[1], q[0], q[1], dy - 0.82); }
    // gun tubs: round open platforms on brackets under the deck edge, each with its rail, at the bow and quarter
    for (const [x, s] of [[-L / 2 + 30, 1], [-L / 2 + 30, -1], [L * 0.36, 1], [L * 0.43, -1], [-L * 0.18, -1]]) {
      const ze = s * (edgeAt(x, s) + 2.6), y = dy - 3.2, r = 2.4;
      const tub = new THREE.CylinderGeometry(r, r * 0.92, 1.1, 16, 1, true); tub.translate(x, y + 0.55, ze); add('hull', tub);
      cyl('seam', x, y - 0.2, y, ze, r, r, 16);
      const br = new THREE.CylinderGeometry(0.25, 0.25, 4.2, 6); br.rotateX(s * 0.75); br.translate(x, y - 1.6, ze - s * 1.8); add('hull', br);
      for (let k = 0; k < 14; k++) { const t = k / 14 * Math.PI * 2, px = x + Math.cos(t) * r, pz = ze + Math.sin(t) * r; box('rail', px - 0.04, px + 0.04, y + 1.1, y + 1.9, pz - 0.04, pz + 0.04); }
      const ring = new THREE.TorusGeometry(r, 0.035, 4, 24); ring.rotateX(Math.PI / 2); ring.translate(x, y + 1.9, ze); add('rail', ring);
    }
    // signal halyards: from the main yard's ends down to the island's wings and forward to the deck edge
    const yardY = top + 31 * IS, mx = ix - 4;
    const line = (a, b) => { const v = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]), len = v.length(); const g = new THREE.CylinderGeometry(0.03, 0.03, len, 3, 1, true); g.translate(0, len / 2, 0); g.applyMatrix4(new THREE.Matrix4().makeRotationFromQuaternion(new THREE.Quaternion().setFromUnitVectors(new THREE.Vector3(0, 1, 0), v.normalize()))); g.translate(a[0], a[1], a[2]); add('mast', g); };
    for (const s of [-1, 1]) { line([mx, yardY, iz + s * 7], [ix - 19, top + 10.4 * IS, iz + s * 4.5]); line([mx, yardY, iz + s * 7], [ix + 22, top + 10.4 * IS, iz + s * 4.2]); }
    line([mx, top + 44 * IS, iz], [-L / 2 + 6, top + 1.2, -DW * 0.2]);
    line([mx, top + 44 * IS, iz], [L / 2 - 4, top + 1.2, -DW * 0.36]);
    // a pole mast on the funnel's after side, with a small yard and whips
    { const px = ix + 21, py = top + 18 * IS; cyl('mast', px, py, py + 14, iz, 0.18, 0.1, 6); box('mast', px - 0.1, px + 0.1, py + 10, py + 10.2, iz - 3, iz + 3); for (const s of [-1, 1]) cyl('mast', px, py + 10.2, py + 13, iz + s * 2.8, 0.03, 0.02, 3); }
  }
  // ---- clutter along both sides at the gallery level: small platforms on brackets with railings, ladders between them,
  // pipes running down the hull, boat pockets, vents and louvres, more portholes; irregular, as the real ships grew them
  {
    const rs = G.rng.fork('carrier_sides');
    const railRun = (x0, x1, z, y) => { const n = Math.max(1, Math.round((x1 - x0) / 1.6)); for (let i = 0; i <= n; i++) { const x = x0 + (x1 - x0) * i / n; box('rail', x - 0.04, x + 0.04, y, y + 1.0, z - 0.04, z + 0.04); } for (const h of [1.0, 0.5]) box('rail', x0, x1, y + h, y + h + 0.05, z - 0.03, z + 0.03); };
    for (const s of [-1, 1]) {
      for (let x = -L / 2 + 44; x < L / 2 - 16; x += rs.range(6, 13)) {
        const kind = rs(), wall = halfAt(x, ytop - 2), z = s * wall;
        if (kind < 0.3) {
          // a small platform hung off the side under the gallery, its railing, two brackets
          const w = rs.range(3, 6), d = rs.range(1.4, 2.4), y = ytop - rs.range(3.5, 6.0), zo = s * (wall + d);
          box('hull', x, x + w, y - 0.25, y, Math.min(z, zo), Math.max(z, zo));
          railRun(x, x + w, zo, y);
          for (const bx of [x + 0.4, x + w - 0.4]) { const g = new THREE.BoxGeometry(0.2, 0.2, Math.hypot(d, 1.6)); g.rotateX(s * Math.atan2(1.6, d)); g.translate(bx, y - 0.9, (z + zo) / 2); add('hull', g); }
          // a ladder down from it toward the next one
          if (rs() < 0.5) { const g = new THREE.BoxGeometry(0.7, 4.2, 0.1); g.rotateZ(0.55); g.translate(x + w + 1.2, y - 1.6, s * (wall + 0.35)); add('rail', g); }
        } else if (kind < 0.5) {
          // a pipe running down the side from the gallery, with a flange near the top
          const y0 = rs.range(2.5, 6), y1 = ytop - 0.5, zp = s * (halfAt(x, (y0 + y1) / 2) + 0.25);
          cyl('seam', x, y0, y1, zp, 0.18, 0.18, 6); cyl('seam', x, y1 - 1.2, y1 - 1.0, zp, 0.3, 0.3, 8);
        } else if (kind < 0.65) {
          // a boat pocket: a dark recess with a davit arm over it
          const y = ytop - rs.range(4.5, 6.5), w = rs.range(5, 7), zz = s * (halfAt(x, y + 1) + 0.03);
          box('dark', x, x + w, y, y + 2.4, zz - 0.04, zz + 0.04);
          box('mast', x + 0.4, x + 0.7, y + 2.4, y + 3.4, zz - s * 0.1, zz + s * 1.2);
          box('mast', x + w - 0.7, x + w - 0.4, y + 2.4, y + 3.4, zz - s * 0.1, zz + s * 1.2);
        } else if (kind < 0.8) {
          // a vent louvre and a pair of portholes
          const y = rs.range(5.5, 9), zz = s * (halfAt(x, y) + 0.03);
          for (let k = 0; k < 5; k++) box('dark', x, x + 1.6, y + k * 0.22, y + k * 0.22 + 0.1, zz - 0.04, zz + 0.04);
          for (const dx of [2.6, 4.2]) { const g = new THREE.CylinderGeometry(0.26, 0.26, 0.12, 10); g.rotateX(Math.PI / 2); g.translate(x + dx, y + 0.6, s * (halfAt(x + dx, y + 0.6) + 0.04)); add('dark', g); }
        } else {
          // a closed door in the side with a short landing
          const y = ytop - 3.2, zz = s * (halfAt(x, y) + 0.03);
          box('seam', x, x + 1.1, y, y + 2.0, zz - 0.05, zz + 0.05);
          box('hull', x - 0.5, x + 1.6, y - 0.2, y, zz, zz + s * 1.0); railRun(x - 0.5, x + 1.6, zz + s * 1.0, y);
        }
      }
    }
  }
  // ---- aircraft on deck: generic jets of the era and a helicopter, original shapes ----------------------------------------
  const jet = (x, z, a) => {
    const m = new THREE.Matrix4().makeRotationY(a).setPosition(x, top + 1.6, z);
    const put = (g) => { g.applyMatrix4(m); add('plane', g); };
    { const g = new THREE.CylinderGeometry(0.75, 0.9, 15, 10); g.rotateZ(Math.PI / 2); put(g); }
    { const g = new THREE.ConeGeometry(0.75, 4, 10); g.rotateZ(Math.PI / 2); g.translate(-9.5, 0, 0); put(g); }
    { const s = new THREE.Shape(); s.moveTo(-2, 0); s.lineTo(3.5, 5.2); s.lineTo(5.2, 5.2); s.lineTo(4, 0); s.lineTo(5.2, -5.2); s.lineTo(3.5, -5.2); s.lineTo(-2, 0); const g = new THREE.ExtrudeGeometry(s, { depth: 0.25, bevelEnabled: false }); g.rotateX(Math.PI / 2); g.translate(0, 0.1, 0); put(g); }
    { const s = new THREE.Shape(); s.moveTo(5, 0); s.lineTo(7.4, 0); s.lineTo(7.6, 3.4); s.lineTo(6.6, 3.4); s.lineTo(5, 0); const g = new THREE.ExtrudeGeometry(s, { depth: 0.2, bevelEnabled: false }); g.translate(0, 0.6, -0.1); put(g); }
    { const g = new THREE.SphereGeometry(0.6, 8, 6); g.scale(2.2, 0.8, 0.9); g.translate(-5.2, 0.75, 0); const m2 = m.clone(); g.applyMatrix4(m2); add('canopy', g); }
    for (const dz of [-1.6, 1.6, 0]) { const g = new THREE.CylinderGeometry(0.3, 0.3, 0.25, 8); g.rotateX(Math.PI / 2); g.translate(dz === 0 ? -5 : 1.5, -1.25, dz); put(g); const s2 = new THREE.CylinderGeometry(0.07, 0.07, 1.1, 5); s2.translate(dz === 0 ? -5 : 1.5, -0.7, dz); put(s2); }
  };
  for (const [x, z, a] of [[-L * 0.38, DW * 0.12, 0.6], [-L * 0.33, DW * 0.2, 0.55], [-L * 0.28, DW * 0.12, 0.6], [L * 0.3, -DW * 0.05, 2.6], [L * 0.36, DW * 0.05, 2.5], [-L * 0.05, DW * 0.3, 1.2], [L * 0.02, DW * 0.38, 1.25]]) jet(x, z, a);
  { // the helicopter
    const x = -L * 0.18, z = -DW * 0.18, y = top;
    const b = new THREE.SphereGeometry(1.4, 10, 8); b.scale(2.0, 1.1, 1.0); b.translate(x, y + 1.9, z); add('plane', b);
    const t = new THREE.CylinderGeometry(0.25, 0.45, 8, 6); t.rotateZ(Math.PI / 2); t.translate(x + 6, y + 2.2, z); add('plane', t);
    for (const a of [0, Math.PI / 2]) { const g = new THREE.BoxGeometry(15, 0.08, 0.4); g.rotateY(a + 0.3); g.translate(x, y + 3.4, z); add('dark', g); }
  }

  // ---- materials, meshes -------------------------------------------------------------------------------------------------
  const M = (o, n) => { const m = new THREE.MeshStandardMaterial(o); m.name = 'carrier_' + n; return m; };
  const mats = {
    hull: M({ color: 0x4a4540, roughness: 0.85, metalness: 0.03, side: THREE.DoubleSide }, 'grey'), island: M({ color: 0x4d4843, roughness: 0.82, metalness: 0.03 }, 'island'),
    deck: M({ color: 0x2f3134, roughness: 0.82, metalness: 0.05 }, 'deck'), dark: M({ color: 0x15171a, roughness: 0.5, metalness: 0.3 }, 'dark'),
    boot: M({ color: 0x1b1c1d, roughness: 0.7, metalness: 0.1 }, 'boot'), seam: M({ color: 0x3e4247, roughness: 0.7, metalness: 0.2 }, 'seam'), white: M({ color: 0xd8d6cf, roughness: 0.7 }, 'white'), yellow: M({ color: 0xc9a227, roughness: 0.7 }, 'yellow'),
    mast: M({ color: 0x5a5f64, roughness: 0.55, metalness: 0.4 }, 'mast'), rail: M({ color: 0x8a8580, roughness: 0.7, metalness: 0.2 }, 'rail'), plane: M({ color: 0x8d9298, roughness: 0.5, metalness: 0.3 }, 'plane'), canopy: M({ color: 0x1c2228, roughness: 0.15, metalness: 0.6 }, 'canopy'),
  };
  for (const k of ['hull', 'island', 'deck', 'seam', 'dark', 'mast']) mats[k].envMapIntensity = 0.6;   // (matt painted steel, a warm grey: under the sky's full light the ship read as blue plaster)
  plateTone(mats.hull, { plate: [7.5, 2.3], boot: 1, streaks: 1, key: 'hull' });
  plateTone(mats.island, { plate: [3.2, 2.6], boot: 0, streaks: 0.6, key: 'island' });
  plateTone(mats.deck, { plate: [6.0, 4.0], boot: 0, streaks: 0, deck: 1, key: 'deck' });
  let tris = 0;
  for (const [k, list] of parts) {
    const geo = mergeGeometries(list, false); for (const g of list) if (g !== geo) g.dispose();
    const m = new THREE.Mesh(geo, mats[k]); m.name = 'carrier:' + k; m.castShadow = k !== 'white' && k !== 'yellow' && k !== 'boot' && k !== 'rail'; m.receiveShadow = true;
    group.add(m); tris += geo.attributes.position.count / 3;
  }
  // placed: the ship's centre at (K.x, K.z), bow to the river (heading -PI/2: local -x is the bow, pointing west)
  group.position.set(K.x, WY, K.z); group.rotation.y = (K.heading ?? -Math.PI / 2) + Math.PI / 2;
  parent.add(group); group.updateMatrixWorld(true);
  // one collider for the hull and one for the island (the hull lies beside the pier's railing; nobody gets aboard)
  // (the hull at its widest, not the flight deck, which overhangs the pier 16 m up)
  G.collision.addBox({ minX: K.x - L / 2, maxX: K.x + L / 2, minZ: K.z - B * 0.6, maxZ: K.z + B * 0.6, y0: WY - 1.4, y1: DY + 22, tag: 'building' });
  // ---- on the pier: the museum's gateway at the pier's root and two covered gangways up to the hangar deck ------------
  const pier = G.level.river.piers.find((p) => p.id === K.pier);
  if (pier) {
    const H0 = G.gradeY(pier.maxX, (pier.minZ + pier.maxZ) / 2) + G.level.curbH, gx = pier.maxX - 6, z0 = pier.minZ + 4, z1 = pier.maxZ - 4, sign = new THREE.Group(); sign.name = 'carrier:gateway';
    const steel = mats.dark, grey = mats.island;
    const post = (z) => { const m = new THREE.Mesh(new THREE.BoxGeometry(0.6, 6.2, 0.6), grey); m.position.set(gx, H0 + 3.1, z); m.castShadow = true; sign.add(m); };
    post(z0); post(z1);
    const beam = new THREE.Mesh(new THREE.BoxGeometry(0.8, 1.9, z1 - z0 + 0.6), steel); beam.position.set(gx, H0 + 6.6, (z0 + z1) / 2); beam.castShadow = true; sign.add(beam);
    const c = document.createElement('canvas'); c.width = 2048; c.height = 160; const g = c.getContext('2d');
    g.fillStyle = '#0d1a2a'; g.fillRect(0, 0, 2048, 160); g.fillStyle = '#f2ead6'; g.font = '700 92px "Helvetica Neue", Arial, sans-serif'; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText(K.museum || K.name, 1024, 84);
    g.strokeStyle = '#c9a227'; g.lineWidth = 6; g.strokeRect(10, 10, 2028, 140);
    const tex = new THREE.CanvasTexture(c); tex.colorSpace = THREE.SRGBColorSpace; tex.anisotropy = 8;
    const sm = new THREE.MeshStandardMaterial({ map: tex, emissiveMap: tex, emissive: 0xffffff, emissiveIntensity: 0.55, roughness: 0.6 }); sm.name = 'carrier_sign';
    G.tod?.bindEmissive?.(sm, 'signs');
    for (const s of [1, -1]) { const p = new THREE.Mesh(new THREE.PlaneGeometry(z1 - z0 - 1, (z1 - z0 - 1) * 160 / 2048), sm); p.rotation.y = s * Math.PI / 2; p.position.set(gx + s * 0.42, H0 + 6.6, (z0 + z1) / 2); sign.add(p); }
    parent.add(sign);
    // gangways: from the pier's deck over its railing to openings in the hull's side
    const hz = K.z + B * 0.59;
    for (const lx of [-30, 40]) {
      const gw = new THREE.Group(), len = Math.hypot(pier.minZ - hz, 9.5), a = Math.atan2(9.5, pier.minZ - hz);
      const tube = new THREE.Mesh(new THREE.BoxGeometry(2.6, 2.6, len), grey); tube.castShadow = true; gw.add(tube);
      const win = new THREE.Mesh(new THREE.BoxGeometry(2.64, 0.7, len - 1), mats.dark); win.position.y = 0.4; gw.add(win);
      gw.position.set(K.x + lx, H0 + 1.4 + 9.5 / 2, (pier.minZ + 1.5 + hz) / 2); gw.rotation.x = -a; parent.add(gw);
      const leg = new THREE.Mesh(new THREE.BoxGeometry(0.5, 6, 0.5), grey); leg.position.set(K.x + lx, H0 + 3, pier.minZ + 3); parent.add(leg);
    }
  }

  // lights: floodlights on the island, a row of deck-edge lights, red beacons on the mast (by night)
  const lights = [], w = (lx, ly, lz) => new THREE.Vector3(lx, ly, lz).applyMatrix4(group.matrixWorld).toArray();
  if (G.render?.addLight) {
    lights.push(G.render.addLight({ cat: 'street', type: 'spot', pos: w(ix - 10, top + 21 * IS, iz + 4), dir: [0.2, -0.7, 0.5], color: 0xffe2b8, intensity: 2200, distance: 90, angle: 0.9, penumbra: 0.6, halo: true, haloSize: 1.4 }));
    for (let x = -L * 0.45; x < L * 0.48; x += 22) for (const s of [-1, 1]) lights.push(G.render.addLight({ cat: 'street', type: 'point', pos: w(x, top + 0.6, s * DW * 0.36), color: 0xfff0d6, intensity: 18, distance: 6, halo: true, haloSize: 0.5 }));
    lights.push(G.render.addLight({ cat: 'signal', type: 'point', pos: w(ix - 4, top + 52.3 * IS, iz), color: 0xff2a1a, intensity: 40, distance: 4, halo: true, haloSize: 1.0 }));
  }
  return { group, tris: Math.round(tris), lights, update() {} };
}

// The plating of a steel ship in its material's shader, from the mesh's own (the carrier's local) position: plates in
// strakes with dark weld seams between them, each plate a shade off its neighbours; rust and grime streaks running down
// from fittings and scuppers; at the waterline the black boot-top, with a rusty, weedy fringe at its foot.
function plateTone(mat, o) {
  const GLSL = `
varying vec3 vShipP;
float shH1(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float shH2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float shNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(shH2(i), shH2(i + vec2(1, 0)), f.x), mix(shH2(i + vec2(0, 1)), shH2(i + vec2(1, 1)), f.x), f.y); }
vec3 shipTone(vec3 p) {
  vec2 pl = vec2(${o.plate[0].toFixed(2)}, ${o.plate[1].toFixed(2)});
  // along the hull use x; on faces square to it (bow head, transom, island ends) use z
  float u = p.x + p.z * 0.6;
  vec2 q = vec2(u / pl.x + floor(p.y / pl.y) * 0.37, p.y / pl.y), c = floor(q), f = fract(q);
  float tone = 1.0 + (shH2(c) - 0.5) * 0.10;
  float d = min(min(f.x, 1.0 - f.x) * pl.x, min(f.y, 1.0 - f.y) * pl.y);
  tone *= mix(0.80, 1.0, smoothstep(0.015, 0.06, d));
  // large soft blotches of repaint and weathering
  tone *= 0.9 + 0.2 * shNoise(vec2(u, p.y) * 0.07);
  vec3 col = vec3(tone);
  // streaks running down: rust under some fittings, dark grime under others
  float sx = floor(u / 2.6), sh = shH1(sx + floor(p.y / 9.0) * 17.0), fx = abs(fract(u / 2.6) - 0.5) * 2.6;
  float len = 2.0 + 7.0 * shH1(sx * 3.1), top = (floor(p.y / 9.0) + 1.0) * 9.0 - 0.6;
  float st = step(0.62, sh) * (1.0 - smoothstep(0.05, 0.25 + 0.2 * shH1(sx + 5.0), fx)) * smoothstep(top - len, top, p.y) * step(p.y, top);
  st *= 0.6 + 0.4 * shNoise(vec2(u * 3.0, p.y * 0.6));
  vec3 streak = shH1(sx + 2.0) > 0.5 ? vec3(0.78, 0.55, 0.40) : vec3(0.62, 0.63, 0.64);
  col = mix(col, col * streak, st * ${(o.streaks ?? 1).toFixed(2)});
  ${o.deck ? `
  // the deck: non-skid in panels, tyre-darkened down the middle and the landing area, tie-down dots
  col *= 0.92 + 0.16 * shNoise(p.xz * 0.15);
  col *= 1.0 - 0.18 * exp(-pow(p.z / 6.0, 2.0)) * (0.6 + 0.4 * shNoise(p.xz * vec2(0.05, 0.8)));
  vec2 td = fract(p.xz / 4.5) - 0.5; col *= 1.0 - 0.35 * (1.0 - smoothstep(0.03, 0.06, length(td)));
  ` : ''}
  ${o.boot ? `
  // boot-top: black from below the waterline to 3.2 m (a museum ship rides high), its lower edge fouled with rust and weed
  float bt = 1.0 - smoothstep(3.1, 3.2, p.y + (shNoise(vec2(u * 0.5, 0.0)) - 0.5) * 0.06);
  col = mix(col, vec3(0.16, 0.16, 0.17), bt);
  float foul = (1.0 - smoothstep(0.0, 0.55 + 0.5 * shNoise(vec2(u * 0.4, 3.0)), p.y)) * step(-0.4, p.y);
  col = mix(col, vec3(0.30, 0.26, 0.15), foul * 0.7);
  float rust = smoothstep(0.55, 0.8, shNoise(vec2(u * 0.9, p.y * 2.0))) * bt * (1.0 - smoothstep(0.3, 2.4, p.y));
  col = mix(col, vec3(0.42, 0.20, 0.10), rust * 0.8);
  ` : ''}
  return col;
}
`;
  mat.onBeforeCompile = (sh) => {
    sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vShipP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvShipP = position;');
    sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\n' + GLSL).replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= shipTone(vShipP);');
  };
  mat.customProgramCacheKey = () => 'carrier_plates_' + o.key;
}
