import { roofPolygon } from './footprint.js';
// The things that sell it: fire escapes, downpipes, grime streaks, roofs (tar, bulkheads, water
// tanks, AC plant, vents, masts) and the painted wall advert.
import * as THREE from 'three';
import { GROUND_H, FLOOR_H } from './styles.js';
import { worldFrame } from './batch.js';

const _m = new THREE.Matrix4(), _v = new THREE.Vector3();
let geoCache = null;
function geos() {
  if (!geoCache) geoCache = {
    tank: new THREE.CylinderGeometry(1.45, 1.5, 3.1, 16, 1, false), cone: new THREE.ConeGeometry(1.62, 0.9, 16), band: new THREE.CylinderGeometry(1.53, 1.53, 0.07, 16, 1, true),
    vent: new THREE.CylinderGeometry(0.17, 0.17, 0.75, 8), cap: new THREE.CylinderGeometry(0.3, 0.3, 0.1, 8), fan: new THREE.CylinderGeometry(0.42, 0.42, 0.14, 12),
    dish: new THREE.ConeGeometry(0.55, 0.22, 14, 1, true), puddle: new THREE.CircleGeometry(1, 14).rotateX(-Math.PI / 2),
  };
  return geoCache;
}

export function makeExtras(ctx) {
  const { B, r, lot, S, P, lod, state, atl } = ctx;

  function fireEscape(F, up) {
    const nUp = lot.floors - 1; if (!up.bays || up.bays.length < 3 || nUp < 2) return;
    const k = r.pick(['metal_painted_black', 'cast_iron', 'metal_rusty', 'metal_painted_black']);
    const b0 = r.int(0, up.bays.length - 2), pu0 = up.bays[b0].u0 - 0.35, pu1 = up.bays[b0 + 1].u1 + 0.35, dO = 1.15;
    for (let f = 0; f < nUp; f++) {
      const yp = GROUND_H + f * FLOOR_H + 0.42;
      F.box(k, pu0, pu1, yp - 0.05, yp, 0.02, dO, '');
      for (const d of [0.3, 0.75]) F.box(k, pu0 + 0.2, pu1 - 0.2, yp - 0.34, yp - 0.05, d, d + 0.03, 'tb');
      for (const h of [0.5, 0.95]) {
        F.box(k, pu0, pu1, yp + h - 0.02, yp + h + 0.02, dO - 0.04, dO, '');
        F.box(k, pu0, pu0 + 0.04, yp + h - 0.02, yp + h + 0.02, 0.02, dO - 0.04, ''); F.box(k, pu1 - 0.04, pu1, yp + h - 0.02, yp + h + 0.02, 0.02, dO - 0.04, '');
      }
      for (let u = pu0 + 0.02; u < pu1; u += 0.38) F.box(k, u - 0.012, u + 0.012, yp, yp + 0.95, dO - 0.03, dO - 0.008, 'tb');
      for (const u of [pu0 + 0.02, pu1 - 0.02]) for (let d = 0.3; d < dO - 0.1; d += 0.36) F.box(k, u - 0.012, u + 0.012, yp, yp + 0.95, d, d + 0.024, 'tb');
      if (f < nUp - 1) {
        // stair up to the next landing, alternating direction
        const dir = f % 2 ? -1 : 1, mid = (pu0 + pu1) / 2, s0 = mid - dir * 1.35, s1 = mid + dir * 1.35;
        for (const d of [0.32, 0.86]) {
          F.quadN(k, [s0, yp - 0.09, d], [s1, yp + FLOOR_H - 0.09, d], [s1, yp + FLOOR_H + 0.09, d], [s0, yp + 0.09, d]);
          F.quadN(k, [s1, yp + FLOOR_H - 0.09, d], [s0, yp - 0.09, d], [s0, yp + 0.09, d], [s1, yp + FLOOR_H + 0.09, d]);
          F.quadN(k, [s0, yp + 0.86, d], [s1, yp + FLOOR_H + 0.86, d], [s1, yp + FLOOR_H + 0.9, d], [s0, yp + 0.9, d]);
          F.quadN(k, [s1, yp + FLOOR_H + 0.86, d], [s0, yp + 0.86, d], [s0, yp + 0.9, d], [s1, yp + FLOOR_H + 0.9, d]);
        }
        for (let i = 1; i < 12; i++) { const t = i / 12, u = s0 + (s1 - s0) * t, y = yp + FLOOR_H * t; F.box(k, u - 0.11, u + 0.11, y - 0.012, y + 0.012, 0.32, 0.86, 'lr'); }
      }
    }
    // drop ladder
    const yl = GROUND_H + 0.42, lu = pu0 + 0.5;
    for (const u of [lu, lu + 0.42]) F.box(k, u - 0.015, u + 0.015, yl - 0.75, yl + 1.0, dO - 0.12, dO - 0.09, '');
    for (let y = yl - 0.6; y < yl + 0.95; y += 0.3) F.box(k, lu, lu + 0.42, y - 0.01, y + 0.01, dO - 0.115, dO - 0.095, 'lr');
  }

  function grimeStreaks(F, up, opt) {
    if (S.curtain || !up.bays || !up.bays.length) return;
    const yR = up.yR, n = up.bays.length;
    // from the cornice down the piers
    for (let i = 0; i <= n; i++) {
      if (!r.chance(0.55)) continue;
      const u0 = i === 0 ? 0.05 : up.bays[i - 1].u1 + 0.03, u1 = i === n ? F.len - 0.05 : up.bays[i].u0 - 0.03; if (u1 - u0 < 0.25) continue;
      const len = r.range(2, 7), s = r() * 3, top = yR - (opt.service ? 0 : 1.0);
      F.faceD('@grime', 0.007, u0, u1, Math.max(GROUND_H + 0.3, top - len), top, 1, [s, 0, s + (u1 - u0) / 5, 1]);
    }
    // under sills
    if (lod === 0) for (const bay of up.bays) for (let f = 1; f < lot.floors - 1; f++) {
      if (!r.chance(0.4)) continue;
      const sy = GROUND_H + f * FLOOR_H + (opt.service ? 1.1 : S.sill) - 0.1, s = r() * 3;
      F.faceD('@grime', 0.007 - (opt.service ? 0 : S.spRec), bay.u0, bay.u1, sy - r.range(0.5, 1.0), sy, 1, [s, 0, s + (bay.u1 - bay.u0) / 5, 1]);
    }
  }

  function downpipe(F, up) {
    const k = r.pick(['cast_iron', 'metal_galvanized', 'metal_painted_black']), u = r.chance(0.5) ? 0.22 : F.len - 0.22;
    F.box(k, u - 0.055, u + 0.055, F.gy + 0.25, up.yR - 1.1, 0.03, 0.14, 'kb');
    for (let y = 3; y < up.yR - 1.5; y += 3.5) F.box(k, u - 0.09, u + 0.09, y, y + 0.05, 0, 0.15, 'k');
    F.box(k, u - 0.14, u + 0.14, up.yR - 1.1, up.yR - 0.8, 0.0, 0.2, 'k');
  }

  return {
    streetFace(F, opt, up) {
      if ((lod === 0 || S.fireEscapeFar) && S.fireEscape && (lot.hero ? opt.face === 'E' : (opt.isMain || r.chance(0.6)))) fireEscape(F, up);
      if (lod === 0 && !S.curtain && r.chance(0.55)) downpipe(F, up);
      grimeStreaks(F, up, opt);
    },
    serviceFace(F, opt, up) {
      grimeStreaks(F, up, { ...opt, service: true });
      if (lot.style === 'brick_tenement' && r.chance(0.5)) fireEscape(F, up);
    },
    // The part of a party wall that stands above the neighbour's roof: flashing, streaks, flues, the odd lot-line window.
    partyFace(F, nh) {
      const L = F.len, top = lot.height, y0 = nh - 1.1;
      F.faceD('roof_tar', 0.012, 0, L, y0, y0 + 0.4);
      // the concrete frame showing through the infill: floor bands and column lines
      for (let y = GROUND_H; y < top - 1.5; y += FLOOR_H) if (y > y0 + 0.6) F.box('concrete_dirty', 0, L, y - 0.14, y + 0.14, 0, 0.025, 'klr');
      const nc = Math.max(1, Math.round(L / 6.5));
      for (let i = 1; i < nc; i++) { const u = i * L / nc; F.box('concrete_dirty', u - 0.2, u + 0.2, y0 + 0.4, top, 0, 0.025, 'ktb'); }
      const n = Math.round(L / 3);
      for (let i = 0; i < n; i++) { if (!r.chance(0.7)) continue; const u = r() * (L - 2.5), w = r.range(0.8, 2.5), len = Math.min(top - nh, r.range(2, 9)), s = r() * 3; F.faceD('@grime', 0.008, u, u + w, top - len, top, 1, [s, 0, s + w / 5, 1]); }
      if (r.chance(0.6)) { const u = r.range(1, L - 1), k = r.pick(['metal_galvanized', 'metal_rusty', 'cast_iron']); F.box(k, u - 0.12, u + 0.12, y0, top + 0.9, 0.02, 0.26, 'k'); for (let y = y0 + 1.5; y < top; y += 3) F.box(k, u - 0.16, u + 0.16, y, y + 0.05, 0, 0.28, 'k'); }
      // Round 2 (independent stream, so nothing else moves): a lit billboard on the big blank walls,
      // and many more lot-line windows, most of them lit.
      const rb = r.fork('party_' + Math.round(F.ox) + '_' + Math.round(F.oz) + '_' + Math.round(nh));
      let bb = null;
      if (!lot.outer && top - nh > 6.5 && L > 11 && atl && rb.chance(0.8)) {
        const h = Math.min(5.2, top - nh - 3.2), w = Math.min(h * 2, L - 3), hh = w / 2, u0 = rb.range(1.2, L - w - 1.2), by = nh + 1.4 + rb() * Math.max(0, top - nh - hh - 3.4) * 0.5;
        bb = [u0 - 0.6, u0 + w + 0.6, by - 0.8, by + hh + 0.8];
        F.box('metal_dark', u0 - 0.14, u0 + w + 0.14, by - 0.14, by + hh + 0.14, 0, 0.3, 'k');
        F.faceD('@bill', 0.305, u0, u0 + w, by, by + hh, 1, atl.billUv(rb.int(0, 3)));
        F.box('metal_dark', u0, u0 + w, by - 0.42, by - 0.37, 0.3, 1.05, '');
        for (let i = 0, n = Math.max(2, Math.round(w / 2.2)); i < n; i++) {
          const u = u0 + (i + 0.5) * w / n;
          F.box('metal_dark', u - 0.02, u + 0.02, by + hh + 0.2, by + hh + 0.24, 0, 1.1, 'k');
          F.box('metal_dark', u - 0.13, u + 0.13, by + hh + 0.1, by + hh + 0.2, 0.9, 1.2, 'b'); F.faceY('emissive_warm', by + hh + 0.1, u - 0.11, u + 0.11, 0.92, 1.18, -1);
        }
      }
      if (!lot.outer && top - nh > 4.5) {
        const f0 = Math.ceil((nh + 0.4 - GROUND_H) / FLOOR_H), f1 = Math.floor((top - 1.1 - 2.6 - GROUND_H) / FLOOR_H);
        for (let f = f0; f <= f1; f++) for (let u = 1.6 + rb() * 2.5; u < L - 2.2; u += rb.range(2.8, 6.5)) {
          if (!rb.chance(0.55)) continue;
          const y = GROUND_H + f * FLOOR_H + 1.0, w = rb.pick([0.8, 0.9, 1.3]);
          if (bb && u + w > bb[0] && u < bb[1] && y + 1.3 > bb[2] && y < bb[3]) continue;
          const lit = rb.chance(0.6), I_ = rb.range(0.5, 1.6), c = rb.pick([[1, 0.6, 0.27], [1, 0.78, 0.52], [0.72, 0.88, 1], [1, 0.44, 0.13]]);
          F.card(u, u + w, y, y + 1.3, 0.012, lit ? [c[0] * I_, c[1] * I_, c[2] * I_, 0] : [0, 0, 0, 0], [w, 1.3, rb.pick([0, 0.3, 0.6, 1]), rb() * 90 + 1], [1, 0, 1.0, 0.5]);
          F.box('concrete_dirty', u - 0.06, u + w + 0.06, y - 0.08, y, 0, 0.06, 'k'); F.box('concrete_dirty', u - 0.1, u + w + 0.1, y + 1.3, y + 1.46, 0, 0.03, 'k');
        }
      }
      if (!lot.outer && top - nh > 7) {
        const k = r.int(0, 3);
        for (let i = 0; i < k; i++) {
          const u = r.range(1.5, L - 2.5), fl = r.int(0, Math.max(0, Math.floor((top - nh - 4) / FLOOR_H))), y = nh + 0.6 + fl * FLOOR_H, lit = r.chance(0.4), I_ = r.range(0.8, 1.3);
          F.card(u, u + 0.9, y, y + 1.3, 0.012, lit ? [I_, 0.62 * I_, 0.3 * I_, 0] : [0, 0, 0, 0], [0.9, 1.3, r.pick([0, 0.4, 1]), r() * 90 + 1], [1, 0, 1.1, 0.5]);
          F.box('concrete_dirty', u - 0.06, u + 0.96, y - 0.08, y, 0, 0.06, 'k'); F.box('concrete_dirty', u - 0.1, u + 1.0, y + 1.3, y + 1.48, 0, 0.03, 'k');
        }
      }
    },
    roof(frames, kinds, main) {
      const W = worldFrame(B), yR = Math.max(0, lot.height - 1.1), G = geos();
      if (lot.p && (lot.maxX - lot.minX < 6 || lot.maxZ - lot.minZ < 7)) {
        roofPolygon(B, 'roof_tar', lot.p, yR);
        return;
      }
      // Round 2 (independent stream): a lit billboard on a steel frame at the street parapet of some
      // lower buildings, a red obstruction light on the tall ones, satellite dishes, a standing puddle or two.
      if (frames && kinds && atl) {
        const rs = r.fork('roof2'), mf = lot.p ? (kinds[main] === 'street' ? main : null) : ['S', 'N', 'E', 'W'].find((f) => kinds[f] === 'street');
        if (mf && !lot.outer && !lot.hero && lot.floors <= 9 && frames[mf].len > 12 && rs.chance(0.45)) {
          const F = frames[mf], L = F.len, w = Math.min(9, L - 4), hh = w / 2, u0 = rs.range(1.5, L - w - 1.5), by = lot.height + 1.3;
          for (const u of [u0 + 0.5, u0 + w / 2, u0 + w - 0.5]) {
            F.box('metal_dark', u - 0.08, u + 0.08, yR, by + hh, -1.0, -0.86, '');
            F.quadN('metal_dark', [u - 0.05, yR, -3.2], [u + 0.05, yR, -3.2], [u + 0.05, by + hh * 0.7, -1.0], [u - 0.05, by + hh * 0.7, -1.0]);
            F.quadN('metal_dark', [u + 0.05, yR, -3.2], [u - 0.05, yR, -3.2], [u - 0.05, by + hh * 0.7, -1.0], [u + 0.05, by + hh * 0.7, -1.0]);
          }
          F.box('metal_dark', u0 - 0.12, u0 + w + 0.12, by - 0.12, by + hh + 0.12, -0.86, -0.62, '');
          F.faceD('@bill', -0.615, u0, u0 + w, by, by + hh, 1, atl.billUv(rs.int(0, 3)));
          F.box('metal_dark', u0, u0 + w, by - 0.4, by - 0.35, -0.62, 0.1, '');
          for (let i = 0, n = Math.max(2, Math.round(w / 2.2)); i < n; i++) { const u = u0 + (i + 0.5) * w / n; F.box('metal_dark', u - 0.12, u + 0.12, by - 0.35, by - 0.25, -0.2, 0.08, 't'); F.faceY('emissive_warm', by - 0.25, u - 0.1, u + 0.1, -0.18, 0.06, 1); }
        }
        if (lot.floors >= 9) {
          const px = lot.minX + 1.2 + rs() * (lot.maxX - lot.minX - 2.4), pz = lot.minZ + 1.2 + rs() * (lot.maxZ - lot.minZ - 2.4), h = rs.range(3.5, 6);
          W.box('metal_dark', px - 0.04, px + 0.04, yR, yR + h, pz - 0.04, pz + 0.04, 'b');
          W.box('@em:0xff1a0c:14', px - 0.11, px + 0.11, yR + h, yR + h + 0.24, pz - 0.11, pz + 0.11, 'b');
        }
        if (!lot.outer) {
          for (let i = 0, n = rs.int(1, 3); i < n; i++) {
            const px = lot.minX + 1 + rs() * (lot.maxX - lot.minX - 2), pz = lot.minZ + 0.7 + rs() * 0.5 + (rs.chance(0.5) ? 0 : lot.maxZ - lot.minZ - 2), s = rs.range(0.5, 0.9);
            W.box('metal_galvanized', px - 0.03, px + 0.03, yR, yR + 1.0 + s, pz - 0.03, pz + 0.03, 'b');
            B.addGeom('plastic_white', G.dish, _m.makeRotationX(rs.chance(0.5) ? 1.1 : -1.1).scale(_v.set(s, s, s)).setPosition(px, yR + 1.0 + s, pz));
          }
          for (let i = 0, n = rs.int(1, 3); i < n; i++) {
            const sx = rs.range(1.6, 4.5), sz = rs.range(1.2, 3.5), px = lot.minX + 0.8 + rs() * Math.max(0.1, lot.maxX - lot.minX - sx - 1.6), pz = lot.minZ + 0.8 + rs() * Math.max(0.1, lot.maxZ - lot.minZ - sz - 1.6);
            B.addGeom('glass_dark', G.puddle, _m.makeScale(sx / 2, 1, sz / 2).setPosition(px + sx / 2, yR + 0.02 + i * 0.003, pz + sz / 2));
          }
        }
      }
      const x0 = lot.minX + 0.3, x1 = lot.maxX - 0.3, z0 = lot.minZ + 0.3, z1 = lot.maxZ - 0.3, w = x1 - x0, d = z1 - z0;
      const covering = r.chance(0.3) ? 'gravel' : 'roof_tar';
      if (lot.p) roofPolygon(B, covering, lot.p, yR);
      else W.faceY(covering, yR, lot.minX, lot.maxX, lot.minZ, lot.maxZ, 1);
      const rr = r.fork('roof');
      // membrane seams across the roof
      for (let x = x0 + 1.2 + rr() * 1.5; x < x1 - 0.5; x += rr.range(2.2, 3.4)) W.faceY('gravel', yR + 0.006, x, x + 0.1, lot.minZ + 0.3, lot.maxZ - 0.3, 1);
      // stair bulkhead
      const bx = x0 + 1.2 + rr() * Math.max(0, w - 6), bz = z0 + 1.2 + rr() * Math.max(0, d - 7);
      W.box(P.sideWall, bx, bx + 3.2, yR, yR + 2.7, bz, bz + 4.2, 'b'); W.faceD(P.sideWall, bz, bx, bx + 3.2, yR, yR + 2.7, -1);
      W.box('roof_tar', bx - 0.12, bx + 3.32, yR + 2.7, yR + 2.84, bz - 0.12, bz + 4.32, '');
      W.faceD(rr.pick(['metal_painted_green', 'metal_rusty', 'metal_galvanized', 'metal_painted_black']), bz + 4.215, bx + 0.6, bx + 1.55, yR + 0.06, yR + 2.1, 1);
      if (lod === 0 && ctx.G.render?.addLight) {
        // caged lamp over the bulkhead door: a small pool of light on the roof
        const lx = bx + 1.07, ly = yR + 2.35, lz = bz + 4.2, sod = rr.chance(0.6);
        W.box('metal_dark', lx - 0.07, lx + 0.07, ly, ly + 0.1, lz, lz + 0.13, 'k');
        W.box(sod ? 'emissive_sodium' : 'emissive_cool', lx - 0.06, lx + 0.06, ly - 0.15, ly, lz + 0.02, lz + 0.14, 'k');
        const h = ctx.G.render.addLight({ type: 'point', pos: [lx, B.grade + ly - 0.1, lz + 0.4], color: sod ? 0xffa850 : 0xd4e6ff, intensity: 26, distance: 11, halo: true, haloSize: 0.4 });
        if (h) state.lights.push(h);
      }
      // keep roof objects clear of each other (and of the path from the bulkhead door)
      const occ = [[bx - 0.5, bz - 0.5, bx + 3.7, bz + 8.5]];
      const place = (sx, sz) => {
        for (let t = 0; t < 10; t++) {
          const px = x0 + 0.8 + rr() * Math.max(0.1, w - sx - 1.6), pz = z0 + 0.8 + rr() * Math.max(0.1, d - sz - 1.6);
          if (px + sx > x1 - 0.3 || pz + sz > z1 - 0.3) continue;
          if (occ.every((o) => px + sx < o[0] || px > o[2] || pz + sz < o[1] || pz > o[3])) { occ.push([px - 0.4, pz - 0.4, px + sx + 0.4, pz + sz + 0.4]); return [px, pz]; }
        }
        return null;
      };
      // lift overrun on taller buildings
      if (lot.floors >= 7 && w > 9 && d > 9) {
        const q = place(3.6, 3.6);
        if (q) { W.box(P.sideWall, q[0], q[0] + 3.6, yR, yR + 3.9, q[1], q[1] + 3.6, 'b'); W.box('roof_tar', q[0] - 0.1, q[0] + 3.7, yR + 3.9, yR + 4.02, q[1] - 0.1, q[1] + 3.7, ''); W.faceD('metal_dark', q[1] + 3.61, q[0] + 0.8, q[0] + 2.8, yR + 2.5, yR + 3.3, 1); for (let y = yR + 2.55; y < yR + 3.25; y += 0.12) W.box('metal_galvanized', q[0] + 0.8, q[0] + 2.8, y, y + 0.05, q[1] + 3.6, q[1] + 3.66, 'klr'); }
      }
      if (S.roof === 'tank' && lot.floors <= 10 && rr.chance(0.8) && w > 7 && d > 7) {
        const p = place(3.4, 3.4);
        if (p) {
          const cx = p[0] + 1.7, cz = p[1] + 1.7, legH = 2.4 + rr() * 1.2, k = rr.pick(['metal_rusty', 'metal_dark', 'cast_iron']);
          for (const [dx, dz] of [[-1.2, -1.2], [1.2, -1.2], [-1.2, 1.2], [1.2, 1.2]]) W.box(k, cx + dx - 0.07, cx + dx + 0.07, yR, yR + legH, cz + dz - 0.07, cz + dz + 0.07, 'tb' + '');
          W.box(k, cx - 1.35, cx + 1.35, yR + legH * 0.5, yR + legH * 0.5 + 0.08, cz - 1.27, cz - 1.19, ''); W.box(k, cx - 1.35, cx + 1.35, yR + legH * 0.5, yR + legH * 0.5 + 0.08, cz + 1.19, cz + 1.27, '');
          W.box(k, cx - 1.5, cx + 1.5, yR + legH, yR + legH + 0.14, cz - 1.5, cz + 1.5, '');
          B.addGeom(rr.chance(0.75) ? 'wood_plank' : 'metal_rusty', G.tank, _m.makeTranslation(cx, yR + legH + 0.14 + 1.55, cz));
          B.addGeom('metal_dark', G.cone, _m.makeTranslation(cx, yR + legH + 0.14 + 3.1 + 0.45, cz));
          for (const h of [0.5, 1.5, 2.6]) B.addGeom('metal_rusty', G.band, _m.makeTranslation(cx, yR + legH + 0.14 + h, cz));
        }
      }
      if (S.roof === 'plant' || rr.chance(0.4)) {
        const n = S.roof === 'plant' ? Math.max(1, Math.min(5, Math.round(w * d / 120) + rr.int(0, 1))) : 1;
        for (let i = 0; i < n; i++) {
          const sx = rr.range(1.8, 3.2), sz = rr.range(1.2, 2.0), p = place(sx, sz); if (!p) continue;
          const h = rr.range(1.1, 1.8);
          W.box('metal_galvanized', p[0], p[0] + sx, yR + 0.15, yR + 0.15 + h, p[1], p[1] + sz, '');
          for (let fx = 0.55; fx < sx - 0.4; fx += 1.0) B.addGeom('metal_dark', G.fan, _m.makeTranslation(p[0] + fx, yR + 0.15 + h + 0.07, p[1] + sz / 2));
          W.box('metal_dark', p[0] + 0.1, p[0] + 0.25, yR, yR + 0.15, p[1] + 0.1, p[1] + sz - 0.1, 'tb'); W.box('metal_dark', p[0] + sx - 0.25, p[0] + sx - 0.1, yR, yR + 0.15, p[1] + 0.1, p[1] + sz - 0.1, 'tb');
          if (rr.chance(0.6)) W.box('metal_galvanized', p[0] + sx, Math.min(x1 - 0.3, p[0] + sx + rr.range(2, 6)), yR + 0.3, yR + 0.75, p[1] + 0.3, p[1] + 0.8, 'l');
        }
      }
      // pavers from the bulkhead door, stains, conduit, small pipe stubs
      for (let i = 0, n = rr.int(3, 7); i < n; i++) { const pz = bz + 4.4 + i * 0.75; if (pz + 0.6 > z1) break; W.box('concrete_dirty', bx + 0.75, bx + 1.4, yR, yR + 0.05, pz, pz + 0.62, 'b'); }
      for (let i = 0, n = rr.int(3, 6); i < n; i++) { const sx = rr.range(1.5, 5), sz = rr.range(2, 7), px = x0 + rr() * Math.max(0.1, w - sx), pz = z0 + rr() * Math.max(0.1, d - sz), q = rr() * 3; W.faceY('@grime', yR + 0.012 + i * 0.002, px, px + sx, pz, pz + sz, 1, [q, 0, q + sx / 4, 1]); }
      if (rr.chance(0.7)) { const cz = bz + rr.range(0.5, 3.5); W.box('metal_galvanized', bx + 3.2, x1 - 0.1, yR + 0.07, yR + 0.11, cz, cz + 0.04, 'b'); W.box('metal_galvanized', bx + 3.2, x1 - 0.1, yR + 0.07, yR + 0.11, cz + 0.12, cz + 0.16, 'b'); }
      for (let i = 0, n = rr.int(2, 6); i < n; i++) { const p = place(0.3, 0.3); if (p) B.addGeom(rr.chance(0.5) ? 'cast_iron' : 'metal_galvanized', G.vent, _m.makeScale(0.35, rr.range(0.5, 1.4), 0.35).setPosition(p[0], yR + 0.2, p[1])); }
      const nv = rr.int(1, 4);
      for (let i = 0; i < nv; i++) {
        const p = place(0.6, 0.6); if (!p) continue;
        B.addGeom('metal_galvanized', G.vent, _m.makeTranslation(p[0], yR + 0.375, p[1])); B.addGeom('metal_galvanized', G.cap, _m.makeTranslation(p[0], yR + 0.82, p[1]));
        if (!lot.outer && rr.chance(0.35)) state.steamVents.push({ x: p[0], y: B.grade + yR + 0.9, z: p[1], lot: lot.id });
      }
      if (rr.chance(0.5)) { const p = place(0.3, 0.3); if (p) { const h = rr.range(2.5, 5); W.box('metal_dark', p[0], p[0] + 0.05, yR, yR + h, p[1], p[1] + 0.05, 'b'); for (const q of [0.7, 0.85]) W.box('metal_dark', p[0] - 0.5, p[0] + 0.55, yR + h * q, yR + h * q + 0.025, p[1] + 0.01, p[1] + 0.035, ''); } }
      // skylights: some are lit from the room below
      for (let i = 0, n = rr.chance(0.65) ? rr.int(1, 2) : 0; i < n; i++) {
        const p = place(2.2, 1.4); if (!p) continue;
        W.box('concrete_dirty', p[0], p[0] + 2.2, yR, yR + 0.4, p[1], p[1] + 1.4, 'bt');
        if (rr.chance(0.5)) { W.faceY('@int', yR + 0.4, p[0] + 0.06, p[0] + 2.14, p[1] + 0.06, p[1] + 1.34, 1, atl.interior.lamp); W.tint('@int', 0.9, 0.62, 0.3); for (const fx of [0.73, 1.47]) W.box('metal_dark', p[0] + fx - 0.02, p[0] + fx + 0.02, yR + 0.4, yR + 0.43, p[1], p[1] + 1.4, 'b'); }
        else W.faceY('glass_dark', yR + 0.4, p[0], p[0] + 2.2, p[1], p[1] + 1.4, 1);
      }
    },
    // One faded painted advert on the tallest blank side wall that stands clear of its neighbour.
    wallAdvert(cands) {
      const good = cands.filter((c) => c.F.len >= 13).sort((a, b) => (b.lot.height - b.nh) - (a.lot.height - a.nh)).slice(0, 2);
      for (const c of good) {
        const F = c.F, h = Math.min(6.4, c.lot.height - c.nh - 2.4), w = h * 1.6, u0 = c.atStart ? 1.4 : F.len - 1.4 - w, y0 = c.lot.height - 1.9 - h;
        F.faceD('@advert', 0.012, u0, u0 + w, y0, y0 + h, 1, [0, 0, 1, 1]);
        state.advert = state.advert || []; state.advert.push({ lot: c.lot.id, face: c.f, pos: F.world(F.len / 2, y0 + h / 2, 0.5) });
      }
    },
  };
}
