// props: street furniture and clutter for the whole level, placed by rule from G.level with a
// seeded RNG. Returns { group, steamVents, update(dt), stats }.
//
// Kerb-zone furniture sits 0.45 to 1.25 m in from the kerb and never in: an intersection corner
// zone (bollards only), an alley mouth, the store door zone, a spawn point, or the robber's path.
import { makeContext } from './context.js';
import { frame, addClosure, alleyCluster, addTree, addWorksArea } from './place.js';
import { xf } from './kit.js';
import { clutterEarly, clutterLate } from './clutter.js';
import { followSun, offMirror } from '../sunshadow.js';
import { kerbRuns } from '../street/layout.js';
import { onStreet, streetLateral } from '../street/markings.js';
import { makeSteamStacks } from './steamstacks.js';

const PI = Math.PI;
// Police spawn points sit on (4th St: 1 m beyond) the playable line, so the closures stand this far outside it.
const CLOSURE_OUT = 6.5;

function build(ctx, options = {}) {
  const { G, F, A, cached, rng } = ctx, L = G.level, CH = L.curbH;
  // Kits take local offsets. The placement context applies grade exactly once.
  const yAt = (x, z) => G.groundY(x, z) - G.gradeY(x, z);

  // ---- where nothing may stand ----------------------------------------------------------------
  const avoid = [];
  for (const list of [G.street?.lamps, G.street?.signals, G.street?.poles]) if (Array.isArray(list)) for (const o of list) if (o && Number.isFinite(o.x) && Number.isFinite(o.z)) avoid.push(o.x, o.z);
  // every pole, mast and post the street module already registered as a collider
  for (const c of G.collision.circles) if (Number.isFinite(c.x) && Number.isFinite(c.z)) avoid.push(c.x, c.z);
  const hasPits = Array.isArray(G.street?.treePits) && G.street.treePits.length > 0;
  const sp = L.spawn, door = L.store.door, path = sp.robberPath || [];
  const segDist = (x, z, a, b) => { const dx = b[0] - a[0], dz = b[1] - a[1], t = Math.max(0, Math.min(1, ((x - a[0]) * dx + (z - a[1]) * dz) / (dx * dx + dz * dz || 1))); return Math.hypot(x - a[0] - dx * t, z - a[1] - dz * t); };
  function clear(x, z, r) {
    if (!ctx.free(x, z, r) || (options.clear && !options.clear(x,z,r))) return false;
    { const c = L.anchors?.player_car; if (c && Math.abs(x - c.x) < 3.1 + r && Math.abs(z - c.z) < 4.5 + r) return false; }   // (a 2 m apron round the lead's car: both doors open onto clear ground)
    for (const a of L.alleys) {
      const [o,t] = a.local ? a.local(x,z) : [x-a.c,z];
      if (Math.abs(o)<a.half+1.1+r && (Math.abs(t-a.from)<6.5 || Math.abs(t-a.to)<6.5)) return false;
    }
    if (Math.abs(x - door.x) < 2.3 + r && Math.abs(z - door.z) < 6) return false;
    if (Math.hypot(x - sp.player.x, z - sp.player.z) < 2.2 + r || Math.hypot(x - sp.robber.x, z - sp.robber.z) < 2 + r) return false;
    if (sp.getawayCar && Math.hypot(x - sp.getawayCar.x, z - sp.getawayCar.z) < 2.6 + r) return false;
    for (let i = 0; i < path.length - 1; i++) if (segDist(x, z, path[i], path[i + 1]) < 0.8 + r) return false;
    for (let i = 0; i < avoid.length; i += 2) if (Math.hypot(x - avoid[i], z - avoid[i + 1]) < 0.9 + r) return false;
    return true;
  }

  // ---- kerb sides and block faces -------------------------------------------------------------
  const sides = [];
  for (const s of L.streets) for (const sg of [-1, 1]) {
    // (along the street, within the playable area and the street's own length: on the city the cross streets end at the highway)
    if (s.point) {
      const toRoad = streetLateral(s).map(v=>-sg*v), faceRoad = Math.atan2(...toRoad);
      const at = (t,inset) => onStreet(s,t,sg*(s.half+inset));
      const faces = kerbRuns(L,s).map(r=>[r.a0+3,r.b0-3]).filter(([a,b])=>b-a>8);
      sides.push({s,sg,faceRoad,at,faces,toRoad,key:s.id+sg});
      continue;
    }
    const kerb = s.c + sg * s.half, lim = Math.min(s.axis === 'x' ? L.playable.maxX - 3 : L.playable.maxZ - 3, s.to - 3), lim0 = Math.max((s.axis === 'x' ? L.playable.minX : L.playable.minZ) + 3, s.from + 3);
    const faceRoad = s.axis === 'x' ? (sg < 0 ? 0 : PI) : (sg < 0 ? PI / 2 : -PI / 2);
    const at = (t, inset) => (s.axis === 'x' ? [t, kerb + sg * inset] : [kerb + sg * inset, t]);
    const cross = L.streets.filter((o) => o.axis !== s.axis).map((o) => [o.c - o.half - o.sidewalk, o.c + o.half + o.sidewalk]).sort((a, b) => a[0] - b[0]);
    const faces = []; let t0 = lim0;
    for (const [c0, c1] of cross) { if (c0 - t0 > 8) faces.push([t0, c0]); t0 = c1; }
    if (lim - t0 > 8) faces.push([t0, lim]);
    // a level may keep furniture and litter to the part of it people walk (level.propZone); the rest has bare pavements
    // (a list of zones on the city: Times Square's own, and the west side)
    const Zs = L.propZone ? (Array.isArray(L.propZone) ? L.propZone : [L.propZone]) : null;
    if (Zs) for (let i = faces.length - 1; i >= 0; i--) { const m = (faces[i][0] + faces[i][1]) / 2, x = s.axis === 'x' ? m : kerb, z = s.axis === 'x' ? kerb : m; if (!Zs.some((Z) => x >= Z.minX && x <= Z.maxX && z >= Z.minZ && z <= Z.maxZ)) faces.splice(i, 1); }
    // unit vector from the sidewalk toward the road
    const toRoad = s.axis === 'x' ? [0, -sg] : [-sg, 0];
    sides.push({ s, sg, kerb, faceRoad, at, faces, toRoad, key: s.id + sg });
  }
  // try a spot, then nudge along the kerb
  function spot(side, face, t, inset, r) {
    for (const d of [0, 1.7, -1.7, 3.4, -3.4]) {
      const tt = t + d; if (tt < face[0] + 1.2 || tt > face[1] - 1.2) continue;
      const [x, z] = side.at(tt, inset);
      const terminal = L.terminalJunction;
      // The 42nd Street approach to the northeast crosswalk is a clear pedestrian landing.
      if (terminal && x>terminal.x+9 && x<terminal.x+29 && z>terminal.z-16 && z<terminal.z-8) continue;
      if (clear(x, z, r)) return [x, z, tt];
    }
    return null;
  }
  const add = (side, face, t, inset, r, parts, heading, col, kind = null) => {
    const p = spot(side, face, t, inset, r); if (!p) return null;
    if (kind) ctx.breakable(kind, parts, p[0], CH, p[1], heading, col);
    else {
      ctx.place(parts, p[0], CH, p[1], heading);
      if (col) { if (col.r) ctx.circle(p[0], p[1], col.r, CH, CH + col.h); else ctx.box(p[0], p[1], col.w, col.d, heading, CH, CH + col.h); }
    }
    ctx.occupy(p[0], p[1], r);
    return p;
  };
  const P = {
    hydrant: cached('hydrant', F.hydrant), bin: cached('bin', F.bin), meter: cached('meter', F.meter), pay: cached('pay', F.payStation),
    rack: cached('rack', F.bikeRack), bench: cached('bench', F.bench), bollard: cached('bollard', F.bollard), cabinet: cached('cabinet', F.cabinet),
    post: cached('post', F.postBox), cone: cached('cone', F.cone), cafe: cached('cafe', F.cafeBarrier), shelter: cached('shelter', F.busShelter),
    papers: [['metal_painted_blue', 'paper_a'], ['metal_painted_red', 'paper_b'], ['metal_painted_green', 'paper_c'], ['metal_painted_yellow', 'paper_b']].map(([c, l]) => cached('pb' + c, () => F.paperBox(c, l))),
    bikes: ['metal_painted_red', 'metal_dark', 'metal_painted_blue', 'metal_painted_green'].map((c, i) => cached('bike' + i, () => F.bike(c, { noFront: i === 1 }))),
    planters: [0, 1, 2].map((i) => cached('planter' + i, () => F.planter(rng.fork('planter' + i)))),
    aframes: [cached('af0', () => F.aFrame('chalk_a', 'chalk_b')), cached('af1', () => F.aFrame('chalk_b', 'chalk_a'))],
    news: [0, 1, 2].map((i) => cached('news' + i, () => F.newspapers(rng.fork('news' + i)))),
  };

  // ---- bus shelter on Meridian (north side, east of 4th): placed first so everything else avoids it
  const downtown = sides.some((s) => s.key === 'meridian-1');   // the hand-placed pieces below belong to that level
  if (downtown) {
    const side = sides.find((s) => s.key === 'meridian-1');
    // slide along the kerb until the footprint is clear of tree pits, lamp posts and signal masts
    let bx = 28;
    const blocked = (c) => { const [sx, sz] = side.at(c, 1.35); for (let i = 0; i < avoid.length; i += 2) if (Math.abs(avoid[i] - sx + 0.3) < 3.9 && Math.abs(avoid[i + 1] - sz) < 1.5) return true; return (G.street?.treePits || []).some((p) => Math.abs(p.x - sx + 0.3) < 4.2 && Math.abs(p.z - sz) < 2.2); };
    for (let c = 28; c > 16; c -= 0.5) if (!blocked(c)) { bx = c; break; }
    if (blocked(bx)) for (let c = 28; c < 42; c += 0.5) if (!blocked(c)) { bx = c; break; }
    const [x, z] = side.at(bx, 1.35);
    ctx.place(P.shelter, x, CH, z, side.faceRoad);
    for (const dx of [-2.9, -1.5, 0, 1.5, 2.6]) ctx.occupy(x + dx, z, 1.0);
    ctx.box(x, z - 0.6, 4.3, 0.12, 0, CH, CH + 2.4); ctx.box(x + 2.16, z + 0.05, 0.22, 1.36, 0, CH, CH + 2.3); ctx.circle(x - 2.9, z + 0.45, 0.05, CH, CH + 3);
    ctx.light({ type: 'point', pos: [x + 2.95, CH + 1.4, z + 0.05], color: 0xffd9b0, intensity: 45, distance: 9 });
    ctx.light({ type: 'point', pos: [x + 1.4, CH + 1.4, z + 0.05], color: 0xbfe8e0, intensity: 28, distance: 7 });
    ctx.light({ type: 'point', pos: [x - 0.4, CH + 2.3, z + 0.1], color: 0xcfe0ff, intensity: 32, distance: 7 });
  }

  // ---- a level's own street life (level.life): vendors' carts and sidewalk sheds where it says ------
  if (L.life) {
    const { K } = ctx;
    for (const c0 of L.life.carts || []) {
      // a cart the level puts in the carriageway is wheeled onto the nearest pavement (a metre past the kerb)
      let c = c0;
      if (G.surfaceAt && G.surfaceAt(c.x, c.z) === 'road') {
        let best = null;
        for (const [dx, dz] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) for (let d = 0.5; d < 14; d += 0.5) if (G.surfaceAt(c.x + dx * d, c.z + dz * d) !== 'road') { if (!best || d < best.d) best = { d, dx, dz }; break; }
        if (best) c = { ...c0, x: c.x + best.dx * (best.d + 1.0), z: c.z + best.dz * (best.d + 1.0) };
      }
      const C = cached('cart', K.cart), fr = frame(c.x, c.z, c.heading), [lx, lz] = fr.p(0, 1.3);
      ctx.place(C, c.x, CH, c.z, c.heading); ctx.box(c.x, c.z, 2.0, 1.0, c.heading, CH, CH + 1.1); ctx.occupy(c.x, c.z, 1.6);
      ctx.light({ type: 'point', pos: [c.x, CH + 2.05, c.z], color: 0xffc890, intensity: 75, distance: 9 });
      ctx.light({ type: 'point', pos: [lx, CH + 1.7, lz], color: 0xffb060, intensity: 30, distance: 6 });
    }
    for (const sd of L.life.sheds || []) {
      const lot = L.lots.find((l) => l.id === sd.lot); if (!lot) continue;
      // the middle of that face and the way it looks out
      const mx = (lot.minX + lot.maxX) / 2, mz = (lot.minZ + lot.maxZ) / 2;
      const [x, z, h] = sd.f === 'S' ? [mx, lot.maxZ, 0] : sd.f === 'N' ? [mx, lot.minZ, PI] : sd.f === 'E' ? [lot.maxX, mz, PI / 2] : [lot.minX, mz, -PI / 2];
      const S = cached('shed' + sd.len, () => K.shed(sd.len, 3.35))   /* (deep enough to walk 2.5 m clear between its posts and the wall) */, fr = frame(x, z, h);
      ctx.place(S, x, CH, z, h);
      for (const [px, pz] of S.posts) { const [wx, wz] = fr.p(px, pz); ctx.circle(wx, wz, 0.07, CH, CH + 2.8); ctx.occupy(wx, wz, 0.12); }
      S.lamps.forEach(([px, py, pz], i) => { if (i % 2) return; const [wx, wz] = fr.p(px, pz); ctx.light({ type: 'point', pos: [wx, CH + py, wz], color: 0xffc58a, intensity: 55, distance: 8 }); });
    }
  }

  // ---- sidewalk shed and food cart claim their ground before trees and furniture ---------------
  const env = { clear, sides, spot, add, P, yAt };
  const noClutter = !!G.params.noclutter;   // ?noclutter=1 leaves the round-two clutter out (for A/B timing)
  try { if (!noClutter) clutterEarly(ctx, env); } catch (e) { console.warn('[props] early clutter skipped: ' + (e && e.stack || e)); }
  const treeOk = (x, z) => !ctx.treeBlock.some((b) => x > b[0] && x < b[1] && z > b[2] && z < b[3]);

  // ---- street trees along Meridian -------------------------------------------------------------
  const mer = sides.filter((s) => s.s.major);
  let treeN = 0;
  const pits = Array.isArray(G.street?.treePits) ? G.street.treePits.filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.z) && treeOk(p.x, p.z)) : null;
  if (L.trees === false && !pits?.length) { /* a level without street trees */ } else if (pits && pits.length) {
    for (const p of pits) {
      if (!ctx.free(p.x, p.z, 0.6, 0)) continue;
      const distance = side => {
        if (!side.s.point) return Math.abs((side.s.axis === 'x' ? p.z : p.x) - side.kerb);
        const [x,z]=side.s.point(0,0), [dx,dz]=side.s.forward;
        const t=Math.max(side.s.from,Math.min(side.s.to,(p.x-x)*dx+(p.z-z)*dz));
        const q=side.at(t,0); return Math.hypot(p.x-q[0],p.z-q[1]);
      };
      if (!sides.length) continue;
      const side = sides.reduce((a,b) => distance(a) < distance(b) ? a : b);
      addTree(ctx, rng.fork('tree' + treeN), treeN++, p.x, yAt(p.x, p.z), p.z, side.toRoad, distance(side), false);
      ctx.occupy(p.x, p.z, 0.8);
    }
  } else {
    for (const side of mer) for (const face of side.faces) for (let t = face[0] + 5.5 + (side.sg > 0 ? 4 : 0); t < face[1] - 4; t += 14) {
      const p = spot(side, face, t, 1.0, 0.8); if (!p) continue;
      addTree(ctx, rng.fork('tree' + treeN), treeN++, p[0], CH, p[1], side.toRoad, 1.0); ctx.occupy(p[0], p[1], 0.8);
    }
  }

  for (const s of options.parkSites ?? []) {
    addTree(ctx,rng.fork('park tree '+treeN),treeN++,s.x,s.y-G.gradeY(s.x,s.z),s.z,null,0,false);
  }

  // ---- a level's riverside park (level.river.park): trees down the lawn, benches facing the water, bins -----------
  // (downtown's own trees and furniture; src/world/river builds the paths, the lawn beds and the railing)
  const PK = L.river?.park;
  if (PK) {
    const r = rng.fork('park'), lw = PK.paths.lawn, es = PK.paths.esplanade, piersZ = (L.river.piers || []).map((p) => [p.minZ - 7, p.maxZ + 7]);
    const free = (z) => !piersZ.some(([a, b]) => z > a && z < b);
    for (let z = PK.minZ + 12; z < PK.maxZ - 10; z += r.range(9, 14)) {
      if (!free(z)) continue;
      const x = r.chance(0.5) ? lw.x0 + r.range(1.4, 2.2) : lw.x1 - r.range(1.4, 2.2);
      if (!ctx.free(x, z, 0.8, 0)) continue;
      addTree(ctx, rng.fork('ptree' + treeN), treeN++, x, CH + 0.05, z, null, 0, false); ctx.occupy(x, z, 0.8);
    }
    for (let z = PK.minZ + 20; z < PK.maxZ - 14; z += r.range(15, 22)) {
      if (!free(z)) continue;
      const x = es.x1 - 0.55; ctx.breakable('bench', P.bench, x, CH, z, -PI / 2, { w: 1.85, d: 0.62, h: 0.9 }); ctx.occupy(x, z, 1.0);
      if (r.chance(0.3)) { const bx = es.x1 - 0.5, bzz = z + 1.8; ctx.breakable('bin', P.bin, bx, CH, bzz, r() * 6, { r: 0.3, h: 1.1 }); ctx.occupy(bx, bzz, 0.4); }
    }
  }

  // ---- kerb-zone furniture, face by face -------------------------------------------------------
  let faceN = 0;
  for (const side of sides) for (const face of side.faces) {
    const r = rng.fork('face' + side.key + face[0]), len = face[1] - face[0], major = !!side.s.major, fr = side.faceRoad, fs = fr + PI, along = fr + PI / 2;
    const core = Math.abs((face[0] + face[1]) / 2) < 95;
    faceN++;
    if (faceN % 2 === 0) add(side, face, face[0] + 8 + r.range(0, 3), 0.55, 0.3, P.hydrant, fr + r.range(-0.3, 0.3), { r: 0.17, h: 0.8 }, 'hydrant');
    if (major || r.chance(0.6)) add(side, face, face[0] + 2.6, 0.75, 0.42, P.bin, r() * 6, { r: 0.3, h: 1.1 }, 'bin');
    if (major) add(side, face, face[1] - 2.8, 0.75, 0.42, P.bin, r() * 6, { r: 0.3, h: 1.1 }, 'bin');
    if (r.chance(major ? 0.75 : 0.35)) add(side, face, face[1] - 5.2, 0.9, 0.7, P.cabinet, fs, { w: 0.9, d: 0.56, h: 1.45 }, 'cabinet');
    if (major || (core && r.chance(0.5))) { // a huddle of paper boxes
      const n = r.int(2, 3), t = face[0] + 5 + r.range(0, 1);
      for (let i = 0; i < n; i++) add(side, face, t + i * 0.58, 0.8 + r.range(-0.04, 0.04), 0.27, r.pick(P.papers), fs + r.range(-0.06, 0.06), { w: 0.5, d: 0.44, h: 1.2 }, 'papers');
    }
    if (side.s.parking && side.s.parking.length && !side.s.noParking) {
      if (major && core) { for (let t = face[0] + 7.5; t < face[1] - 6; t += 6.6) add(side, face, t, 0.45, 0.12, P.meter, fs, { r: 0.05, h: 1.4 }, 'meter'); }
      else add(side, face, face[0] + len * 0.5 + r.range(-4, 4), 0.7, 0.4, P.pay, fs, { w: 0.42, d: 0.32, h: 1.45 }, 'pay');
    }
    if (major || r.chance(0.4)) { const n = major ? 2 : 1; for (let i = 0; i < n; i++) add(side, face, face[0] + len * (n === 2 ? 0.3 + i * 0.4 : 0.6) + r.range(-2, 2), 0.95, 0.95, P.bench, fs, { w: 1.85, d: 0.62, h: 0.9 }, 'bench'); }
    if (r.chance(major ? 0.7 : 0.4)) { // bike racks with a locked bike or two
      const t = face[0] + len * r.range(0.15, 0.85), n = r.int(2, 3);
      for (let i = 0; i < n; i++) {
        const hasBike = r.chance(0.42);
        if (!hasBike) { add(side, face, t + i * 1.15, 0.85, 0.45, P.rack, along, { w: 0.8, d: 0.08, h: 0.85 }, 'rack'); continue; }
        const p = spot(side, face, t + i * 1.15, 0.85, 0.45);
        if (p) {
          const bi = r.int(0, P.bikes.length - 1), sg = r.pick([-1, 1]), flip = r.chance(0.5) ? 1 : -1;
          const bParts = cached(`rack_b_${bi}_${sg}_${flip}`, () => {
            const C = new ctx.PartsClass();
            C.sub(P.rack);
            C.sub(P.bikes[bi], xf(0, 0, sg * 0.12, 0, flip * PI / 2, 0.09 * sg));
            return C;
          });
          ctx.breakable('rack', bParts, p[0], CH, p[1], along, { w: 0.8, d: 0.08, h: 0.85 });
          ctx.occupy(p[0], p[1], 0.45);
        }
      }
    }
    if (major) for (const f of [0.5, 0.52]) { const p = add(side, face, face[0] + len * f + (f > 0.5 ? 1.75 : 0), 0.85, 0.8, r.pick(P.planters), fr, { w: 1.5, d: 0.62, h: 0.6 }, 'planter'); if (p) ctx.leafDrift(r, p[0], CH, p[1], 6, 1.4, 1.0); }
  }

  // ---- one-offs ---------------------------------------------------------------------------------
  if (downtown) { const side = sides.find((s) => s.key === 'meridian-1'), face = side.faces.find((f) => f[0] === 10) || side.faces[2]; add(side, face, 13.2, 0.8, 0.4, P.post, side.faceRoad + PI, { w: 0.56, d: 0.54, h: 1.25 }, 'post'); }
  if (downtown) { const side = sides.find((s) => s.key === 'cask-1'), face = side.faces[1]; if (face) add(side, face, face[1] - 9, 0.8, 0.4, P.post, side.faceRoad + PI, { w: 0.56, d: 0.54, h: 1.25 }, 'post'); }
  // by the store door: bundled papers against the wall, a sandwich board out of the doorway
  if (downtown) { ctx.place(P.news[0], door.x + 1.55, CH, door.z + 0.34, 0.15); ctx.place(P.news[1], door.x + 2.05, CH, door.z + 0.3, -0.2); }
  if (downtown) ctx.breakable('aframe', P.aframes[0], door.x - 2.9, CH, door.z + 1.25, PI / 2 + 0.2, { r: 0.3, h: 1 });   // (clear of the bus shelter: 2.5 m to walk past both)

  // ---- bollards on the corners -----------------------------------------------------------------
  for (const it of L.intersections) for (const sx of [-1, 1]) for (const sz of [-1, 1]) for (const [a, b] of [[1.15, 1.15], [0.62, 2.75], [2.75, 0.62]]) {
    const x0=it.x+sx*(it.halfX+a), z0=it.z+sz*(it.halfZ+b);
    const [x,z]=it.frame ? it.frame.to(x0,z0) : [x0,z0];
    if (options.clear && !options.clear(x,z,.09)) continue;
    let ok = true; for (let i = 0; i < path.length - 1; i++) if (segDist(x, z, path[i], path[i + 1]) < 0.75) ok = false;
    for (let i = 0; i < avoid.length; i += 2) if (Math.hypot(x - avoid[i], z - avoid[i + 1]) < 0.7) ok = false;
    if (!ok) continue;
    ctx.breakable('bollard', P.bollard, x, CH, z, 0, { r: 0.09, h: 0.9 });
  }

  // ---- outside the shops: cafe barriers and sandwich boards ------------------------------------
  let lotN = 0;
  for (const lot of L.lots) {
    if (lot.outer || lot.hero || lot.groundFloor !== 'retail') continue;
    const f = lot.fronts[0]; if (f !== 'S' && f !== 'N') continue;
    const r = rng.fork('lot' + lot.id), out = f === 'S' ? 1 : -1, wz = f === 'S' ? lot.maxZ : lot.minZ, cx = (lot.minX + lot.maxX) / 2; lotN++;
    if (Math.abs(wz) === 14 && lotN % 3 === 0) { // a fenced cafe pitch on Meridian
      const z = wz + out * 1.95; let ok = true;
      for (const dx of [-2.1, 0, 2.1]) if (!clear(cx + dx, z, 0.9)) ok = false;
      if (ok) {
        for (const dx of [-1.05, 1.05]) { ctx.breakable('cafe', P.cafe, cx + dx + 1.2, CH, z, out > 0 ? 0 : PI, { w: 2.0, d: 0.1, h: 0.95 }); ctx.occupy(cx + dx + 1.2, z, 1.0); }
        ctx.breakable('cafe', P.cafe, cx - 0.85, CH, z - out * 0.95, PI / 2, { w: 2.0, d: 0.1, h: 0.95 });
        ctx.breakable('planter', r.pick(P.planters), cx + 3.4, CH, wz + out * 0.5, out > 0 ? 0 : PI, { w: 1.5, d: 0.62, h: 0.6 });
      }
    } else if (r.chance(0.55)) {
      // (on the west side's 4 m pavements the board stands closer to the shop, so 2.5 m stay clear beside the kerb furniture)
      const x = cx + r.pick([-1, 1]) * r.range(1.8, 2.6), z = wz + out * r.range(0.8, 1.2) * (lot.district === 'west_side' ? 0.62 : 1);
      if (clear(x, z, 2.9)) { ctx.breakable('aframe', r.pick(P.aframes), x, CH, z, PI / 2 + r.range(-0.4, 0.4), { r: 0.3, h: 1 }); ctx.occupy(x, z, 0.5); }
    }
  }

  // ---- overhead wires, banners, utility poles, bags at the kerb, crates by the shops ------------
  try { if (!noClutter) clutterLate(ctx, env); } catch (e) { console.warn('[props] late clutter skipped: ' + (e && e.stack || e)); }

  // ---- gutter litter, the odd cone by a puddle ---------------------------------------------------
  for (const side of sides) for (const face of side.faces) {
    const r = rng.fork('gutter' + side.key + face[0]);
    for (let t = face[0] + 1; t < face[1] - 1; t += r.range(1.2, 4.5)) {
      const n = r.chance(0.25) ? r.int(2, 4) : 1;
      for (let i = 0; i < n; i++) { const [x, z] = side.at(t + r.range(-0.6, 0.6), -r.range(0.05, 0.45)); if (r.chance(0.2)) ctx.can(r, x, 0, z); else ctx.scrap(r, x, 0, z); }
      if (r.chance(0.12)) { const [x, z] = side.at(t, r.range(0.2, 3)); ctx.scrap(r, x, CH, z); }
    }
    if (r.chance(0.35)) { // a cone someone left where the gutter floods
      const t = face[0] + r.range(6, face[1] - face[0] - 6), [x, z] = side.at(t, -r.range(0.3, 0.7));
      const wet = G.mats?.puddleAt ? G.mats.puddleAt(x, z) : 0;
      if (wet > 0.15 || r.chance(0.5)) ctx.breakable('cone', P.cone, x, 0, z, r() * 6);
    }
  }

  // ---- works area with a steam standpipe: Meridian, north parking lane just east of 4th ---------
  if (downtown) { let wx = 12.8; while (wx < 44 && L.parked.some((c) => Math.abs(c.z + 7.8) < 1.6 && Math.abs(c.x - wx) < 5.4)) wx += 0.8; addWorksArea(ctx, rng.fork("works"), frame(wx, -7.95, 0), 0); }

  // ---- alleys -----------------------------------------------------------------------------------
  L.alleys.forEach((a, ai) => {
    const r = rng.fork('alley' + a.id), dir = a.from < 0 ? -1 : 1; // walk from the Meridian mouth toward the ring street
    const z0 = a.from < 0 ? a.to : a.from, alen = a.to - a.from, hero = a.hero ?? (a.c < 0 && a.from < 0);
    const at = a.point ?? ((o,t)=>[a.c+o,t]), localAngle=a.point ? Math.atan2(a.forward[0],a.forward[1]) : 0;   // (a level may say which alleys get the scanned models)
    const kinds = hero ? ['dumpsters', 'pallets', 'bins', 'boxes', 'dumpsters', 'pallets'] : ['dumpsters', 'boxes', 'pallets', 'bins', 'dumpsters', 'boxes'].sort(() => r() - 0.5);
    const stations = [8, 15.5, 22, 34, 42, 50];
    stations.forEach((d, i) => {
      if (d > alen - 5) return;
      const west = (i + ai) % 2 === 0, z = z0 + dir * (d + r.range(-0.8, 0.8));
      const [wx,wz]=at(west?-a.half:a.half,z), heading=(west?PI/2:-PI/2)*(a.point?-1:1)+localAngle;
      alleyCluster(ctx,r,frame(wx,wz,heading),0,kinds[i],hero&&i<3);
    });
    // steam grate and cables overhead
    if (alen>=24) {
      const [gx,gz]=at(r.range(-.5,.5),z0+dir*19);
      ctx.place(cached('ventGrate',A.ventGrate),gx,0,gz,localAngle+r.range(-.1,.1));
      ctx.steamVents.push({x:gx,y:.05,z:gz});
    }
    if (alen>=13) for (let i=0;i<4;i++) {
      const t=z0+dir*r.range(6,alen-6), h=r.range(5.5,10);
      const [x0,z0a]=at(-a.half,t), [x1,z1]=at(a.half,t+r.range(-3,3));
      ctx.wire(A.cable([x0,h,z0a],[x1,h+r.range(-1,1),z1],r.range(.3,.9),r.range(.01,.02)));
    }
    if ((hero||ai===1)&&alen>=20) {
      const [x,z]=at(-a.half+.13,z0+dir*17.5);
      ctx.model('utility_box_01',x,1.25,z,localAngle+(a.point?-PI/2:PI/2),1);
    }
    if (hero) { // chain-link gate part-way down, one leaf standing open
      const z = z0 + dir * 28.5;
      ctx.place(cached('gate', () => A.gate(1.25)), a.c, 0, z, PI);
      ctx.circle(a.c - 2.42, z, 0.07, 0, 2.5); ctx.circle(a.c + 2.42, z, 0.07, 0, 2.5); ctx.box(a.c + 1.2, z, 2.36, 0.08, 0, 0, 2.3);
      ctx.place(cached('trolley', A.trolley), a.c + 1.5, 0, z0 + dir * 11.5, 0.5);
    } else if (ai === 2 && alen>=30) {
      const [x,z]=at(-1.4,z0+dir*26);
      ctx.place(cached('trolley',A.trolley),x,0,z,2.2+localAngle);
    }
    for (let d = 3; d < alen - 2; d += r.range(1.5, 4)) { const [x,z] = at(r.pick([-1,1])*r.range(1.2,2.35),z0+dir*d); if (r.chance(0.25)) ctx.can(r, x, 0, z); else ctx.scrap(r, x, 0, z); if (r.chance(0.3)) ctx.leafDrift(r, x, 0, z, 3, 0.5, 0.8); }
  });

  // ---- road closures where the streets leave the playable area ----------------------------------
  let cn = 0;
  for (const s of L.streets.filter(s=>!s.point)) for (const sg of [-1, 1]) {
    const r = rng.fork('closure' + s.id + sg);
    const pl = L.playable, edge = s.axis === 'x' ? (sg > 0 ? pl.maxX + CLOSURE_OUT : pl.minX - CLOSURE_OUT) : (sg > 0 ? pl.maxZ + CLOSURE_OUT : pl.minZ - CLOSURE_OUT);
    if (sg > 0 ? s.to < edge - 1 : s.from > edge + 1) continue;   // (the street ends inside the level, at a cross street: no closure)
    const fr = s.axis === 'x' ? frame(edge, s.c, sg > 0 ? -PI / 2 : PI / 2) : frame(s.c, edge, sg > 0 ? PI : 0);
    addClosure(ctx, r, fr, s.half, s.sidewalk, yAt, s.major ? (sg < 0 ? 0 : 2) : cn++);
  }

  for (const vent of ctx.steamVents) vent.y += G.gradeY(vent.x, vent.z);
  ctx.finish();
  // a city cut into cells (src/world/lod.js): the kerbside furniture and litter of a far cell is not drawn
  // (the road-works beacons stay one mesh: their lamps are recoloured by instance every frame)
  G.lod?.splitGroup(ctx.group, (m) => (m === ctx.beaconMesh ? null : 'detail'), 100);   // (within 100 m of their cell)
  // steam stacks over manholes in the roadway (steamstacks.js; fx draws their plumes)
  const stacks = options.streamed ? null : makeSteamStacks(G,ctx.group);
  if (!options.streamed) followSun(G,ctx.group);
  // (level.leanMirror) street furniture and litter are not drawn a second time for the road's mirror, except what is lit
  if (L.leanMirror) ctx.group.traverse((o) => { if (o.isMesh && !/lit|emissive|beacon|lamp|glow/i.test(o.name + ' ' + (o.material?.name || ''))) offMirror(G, o); });
  if (G.params.propstats) console.log('[props] ' + JSON.stringify(ctx.batch.perKey));
  if (G.params.propstats) console.log('[props] models ' + Object.values(ctx.models).map((m) => m.id + ':' + m.mats.length + 'x' + m.tris).join(' ') + ' leaves ' + ctx.leaves.length / 6 + ' scraps ' + ctx.scraps.length / 6 + ' tree0 ' + ctx.trees[0].tris() + ' [props] tris ' + Math.round(ctx.stats.tris) + ', meshes ' + ctx.group.children.length + ', trees ' + treeN + ', lights ' + (ctx.lights.length + ctx.beacons.length) + ', beacons ' + ctx.beacons.length);
  return {
    group: ctx.group, steamVents: ctx.steamVents, stacks,
    streetKit: { furniture: F, trees: ctx.trees, materials: ctx.batch.custom },
    stats: { tris: Math.round(ctx.stats.tris), drawCalls: ctx.group.children.length, trees: treeN, beacons: ctx.beacons.length },
    update(dt) { ctx.update(dt); stacks?.update(dt); },
  };
}

export async function create(G) {
  const ctx = await makeContext(G), api = build(ctx);
  api.buildCell = (world,target,options) => build(ctx.fork(world,target),{...options,streamed:true});
  return api;
}
