// Street lamps: 8.5 m cobra-head lamps staggered along every street, luminaires on some signal
// poles, shorter post-top lamps on Meridian's sidewalks, and wall packs in the alleys.
// Every lamp registers a managed light with a halo through G.render.addLight.
import * as THREE from 'three';
import { T, mat, taper, tubeAlong, V3, Bufs } from './geom.js';
import { kerbRuns, alleyMouths, distToRobberPath, inShotLine } from './layout.js';
import { ensureBreakables, protoFromStreetBufs } from '../breakables.js';

export const LAMP_COLOR = 0xffb469;      // about 2600 K: warm LED retrofit in an old sodium head
const POLE = 'metal_galvanized';

// Curved arm + cobra head + light. (px, pz) pole axis, y0 where the arm leaves the pole,
// (dx, dz) unit direction over the road, reach in metres. Returns the lamp record.
export function luminaire(ctx, px, pz, y0, dx, dz, reach, rise = 0.75, targetB = ctx.B, withLight = true) {
  const { G } = ctx;
  const steel = targetB.get(POLE), lens = targetB.get('@lamp_lens');
  const P = (u, y) => V3(px + dx * u, y, pz + dz * u);
  const yt = y0 + rise;
  steel.addGeo(tubeAlong([P(0, y0), P(reach * 0.16, y0 + rise * 0.62), P(reach * 0.5, yt - 0.04), P(reach, yt)], [0.055, 0.036], 7, 12), null);
  // brace under the arm
  steel.addGeo(tubeAlong([P(0, y0 - 0.55), P(reach * 0.3, y0 + rise * 0.78)], 0.018, 5, 1), null);
  const ry = Math.atan2(dx, dz);
  const hx = px + dx * (reach + 0.33), hz = pz + dz * (reach + 0.33), hy = yt + 0.01;
  // cobra head: a flattened teardrop with a drop lens underneath
  steel.addGeo(T.sphereLo, mat(hx, hy, hz, ry, 0.17, 0.085, 0.4));
  steel.addGeo(T.box, mat(px + dx * (reach + 0.02), yt, pz + dz * (reach + 0.02), ry, 0.1, 0.09, 0.2));
  lens.addGeo(T.sphereLo, mat(hx + dx * 0.03, hy - 0.055, hz + dz * 0.03, ry, 0.115, 0.05, 0.25));
  if (!withLight) return null;
  const ly = hy - 0.12;
  const light = G.render?.addLight?.({
    type: 'spot', pos: [hx, ly, hz], dir: [dx * 0.12, -1, dz * 0.12], color: LAMP_COLOR, intensity: 560, distance: 32,
    angle: 1.2, penumbra: 0.9, halo: true, haloSize: 1.5,
  }) || null;
  const rec = { x: hx, y: ly, z: hz, light, kind: 'street', pole: [px, pz] };
  ctx.lamps.push(rec);
  return rec;
}

export function buildLamps(ctx) {
  const { G, B } = ctx, level = G.level;
  const steel = B.get(POLE);
  const poles = [];
  const canBreak = !!level.plainPoles;
  let lampProto = null;
  if (canBreak) {
    const lb = new Bufs({ terrain: null });
    const ls = lb.get(POLE);
    ls.addGeo(T.cyl8c, mat(0, 0, 0, 0, 0.27, 0.035, 0.27));
    ls.addGeo(taper(0.2, 0.165, 0.95, 8, true), mat(0, 0.03, 0));
    ls.addGeo(T.box, mat(0, 0.5, -0.17, 0, 0.16, 0.26, 0.03));
    ls.addGeo(taper(0.118, 0.068, 7.35, 10), mat(0, 0.98, 0));
    ls.addGeo(T.cyl8c, mat(0, 8.33, 0, 0, 0.075, 0.05, 0.075));
    luminaire(ctx, 0, 0, 7.95, 0, 1, 2.65, 0.75, lb, false);
    lampProto = protoFromStreetBufs(ctx, lb, 'streetLamp');
  }

  // ---- cobra-head street lamps -----------------------------------------------------------------
  level.streets.forEach((s, si) => {
    kerbRuns(level, s).forEach((r, ri) => {
      const a = r.a0 === s.from ? r.a0 + 5 : r.a0 + 9.5, b = r.b0 === s.to ? r.b0 - 5 : r.b0 - 9.5;
      const n = Math.max(2, Math.round((b - a) / 27) + 1);
      for (let i = 0; i < n; i++) {
        let t = a + (b - a) * i / (n - 1);
        let side = ((i + ri + si + (s.runPhase || 0)) & 1) ? 1 : -1;
        // A pole may not stand in the robber's scripted escape line or in the centre of one of the
        // level's composed camera shots: try the other side of the street, then along the kerb.
        const at = (sd, tt) => (s.axis === 'x' ? [tt, s.c + sd * (s.half + 0.62)] : [s.c + sd * (s.half + 0.62), tt]);
        const bad = (sd, tt) => tt < a - 0.01 || tt > b + 0.01 || distToRobberPath(level, ...at(sd, tt)) < 1.0 || inShotLine(level, ...at(sd, tt));
        if (bad(side, t)) {
          const tries = [[-side, 0], [side, 6], [side, -6], [-side, 6], [-side, -6], [side, 11], [side, -11], [-side, 11], [-side, -11]];
          const ok = tries.find(([sd, dt]) => !bad(sd, t + dt));
          if (!ok) continue;
          side = ok[0]; t += ok[1];
        }
        for (const m of alleyMouths(level, s, side)) if (Math.abs(t - m.t) < 4.8) t = m.t + (t >= m.t ? 1 : -1) * 5.4;
        const lat = side * (s.half + 0.62);
        const px = s.axis === 'x' ? t : s.c + lat, pz = s.axis === 'x' ? s.c + lat : t;
        const dx = s.axis === 'x' ? 0 : -side, dz = s.axis === 'x' ? -side : 0;
        const H = G.groundY(px, pz);
        poles.push({ x: px, z: pz, r: 0.2, street: s, t, side });
        const col = G.collision.addCircle({ x: px, z: pz, r: 0.2, y0: H, y1: H + 9, tag: 'pole' });
        if (canBreak) {
          const hx = px + dx * 2.98, hz = pz + dz * 2.98, ly = H + 8.59;
          const light = G.render?.addLight?.({
            type: 'spot', pos: [hx, ly, hz], dir: [dx * 0.12, -1, dz * 0.12], color: LAMP_COLOR, intensity: 560, distance: 32,
            angle: 1.2, penumbra: 0.9, halo: true, haloSize: 1.5,
          }) || null;
          ctx.lamps.push({ x: hx, y: ly, z: hz, light, kind: 'street', pole: [px, pz] });
          ensureBreakables(G).add('streetLamp', lampProto, px, H, pz, Math.atan2(dx, dz), { collider: col, light });
        } else {
          const ry = (si * 7 + i * 3) * 0.37;
          steel.addGeo(T.cyl8c, mat(px, H, pz, ry, 0.27, 0.035, 0.27));                    // flange
          steel.addGeo(taper(0.2, 0.165, 0.95, 8, true), mat(px, H + 0.03, pz, ry));        // transformer base
          steel.addGeo(T.box, mat(px - dx * 0.17, H + 0.5, pz - dz * 0.17, Math.atan2(dx, dz), 0.16, 0.26, 0.03)); // access door
          steel.addGeo(taper(0.118, 0.068, 7.35, 10), mat(px, H + 0.98, pz));              // shaft
          steel.addGeo(T.cyl8c, mat(px, H + 8.33, pz, 0, 0.075, 0.05, 0.075));              // cap
          luminaire(ctx, px, pz, H + 7.95, dx, dz, 2.65);
        }
      }
    });
  });

  // ---- wall packs in the alleys ------------------------------------------------------------------
  const dark = B.get('metal_dark'), lens = B.get('@lamp_lens');
  level.alleys.forEach((a, ai) => {
    const n = Math.max(2, Math.round((a.to - a.from - 10) / 15));
    for (let i = 0; i <= n; i++) {
      const z = a.from + 5 + (a.to - a.from - 10) * i / n;
      const side = ((i + ai) & 1) ? 1 : -1, wx = a.c + side * a.half, y = G.gradeY(wx, z) + 3.7 + ((i * 5 + ai) % 3) * 0.25;
      const ry = side > 0 ? -Math.PI / 2 : Math.PI / 2;    // facing into the alley
      dark.addGeo(T.box, mat(wx - side * 0.03, y, z, ry, 0.34, 0.3, 0.06));               // back plate
      dark.addGeo(T.box, mat(wx - side * 0.13, y + 0.03, z, ry, 0.3, 0.2, 0.2, -0.5));    // hooded body
      dark.addGeo(T.cyl8, mat(wx - side * 0.02, y + 0.15, z, 0, 0.014, 0.9, 0.014));      // conduit up the wall
      lens.addGeo(T.box, mat(wx - side * 0.15, y - 0.07, z, ry, 0.24, 0.02, 0.15, -0.5));
      const light = G.render.addLight({
        type: 'point', pos: [wx - side * 0.3, y - 0.2, z], color: i % 3 === 1 ? 0xd9e6ff : 0xffa95c, intensity: i % 3 === 1 ? 70 : 95,
        distance: 15, halo: true, haloSize: 0.8,
      });
      ctx.lamps.push({ x: wx - side * 0.3, y: y - 0.2, z, light, kind: 'alley' });
    }
  });
  return { poles };
}

// Post-top lamps at pedestrian scale along Meridian's sidewalks.
export function buildPedLamps(ctx, taken) {
  const { G } = ctx, level = G.level;
  const s = level.streets.find((x) => x.major); if (!s) return;
  const pb = new Bufs({ terrain: null });
  const iron = pb.get('metal_painted_black'), lens = pb.get('@lamp_lens'), glass = pb.get('@lamp_globe');
  iron.addGeo(taper(0.17, 0.11, 0.55, 8, true), mat(0, 0, 0));
  iron.addGeo(taper(0.11, 0.075, 0.3, 8), mat(0, 0.55, 0));
  iron.addGeo(taper(0.062, 0.045, 3.05, 8), mat(0, 0.85, 0));
  iron.addGeo(taper(0.05, 0.13, 0.16, 8), mat(0, 3.9, 0));          // lantern seat
  glass.addGeo(taper(0.13, 0.19, 0.42, 8), mat(0, 4.06, 0));         // frosted lantern
  lens.addGeo(T.cyl8c, mat(0, 4.1, 0, 0, 0.05, 0.3, 0.05));           // the lamp inside
  iron.addGeo(taper(0.23, 0.03, 0.2, 8, true), mat(0, 4.48, 0));     // cap
  iron.addGeo(T.sphere, mat(0, 4.72, 0, 0, 0.03, 0.045, 0.03));
  const pedProto = protoFromStreetBufs(ctx, pb, 'pedLamp');

  kerbRuns(level, s).forEach((r, ri) => {
    const a = r.a0 === s.from ? r.a0 + 12 : r.a0 + 16, b = r.b0 === s.to ? r.b0 - 12 : r.b0 - 16;
    const n = Math.max(1, Math.round((b - a) / 19));
    for (const side of [-1, 1]) for (let i = 0; i <= n; i++) {
      let t = a + (b - a) * i / n + side * 4.5;
      for (const m of alleyMouths(level, s, side)) if (Math.abs(t - m.t) < 4.6) t = m.t + (t >= m.t ? 1 : -1) * 5.0;
      // (t runs along the street, the post stands 0.7 m onto the pavement: x and z swap for a street that runs north-south,
      // which on Times Square had put a row of these across the avenue and two of them in its carriageway)
      const off = s.c + side * (s.half + 0.45), X = s.axis === 'x';
      const near = (p) => X ? Math.abs(p.x - t) < 2.2 && Math.abs(p.z - off) < 1.5 : Math.abs(p.z - t) < 2.2 && Math.abs(p.x - off) < 1.5;
      if (taken.some(near)) t += 3.2;
      const px = X ? t : off, pz = X ? off : t;
      const pc = level.anchors?.player_car;
      if ((pc && Math.abs(px - pc.x) < 3.3 && Math.abs(pz - pc.z) < 4.7) || inShotLine(level, px, pz) || (G.surfaceAt && G.surfaceAt(px, pz) !== 'sidewalk')) continue;
      const H = G.groundY(px, pz);
      const light = G.render?.addLight?.({ type: 'point', pos: [px, H + 4.25, pz], color: 0xffc27d, intensity: 110, distance: 14, halo: true, haloSize: 0.9 }) || null;
      ctx.lamps.push({ x: px, y: H + 4.25, z: pz, light, kind: 'ped' });
      taken.push({ x: px, z: pz });
      const col = G.collision.addCircle({ x: px, z: pz, r: 0.17, y0: H, y1: H + 4.6, tag: 'pole' });
      ensureBreakables(G).add('pedLamp', pedProto, px, H, pz, 0, { collider: col, light });
    }
  });
}
