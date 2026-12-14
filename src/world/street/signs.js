// Regulation signs on posts along the kerbs: parking rules, loading zones, a speed limit per street.
import { T, mat } from './geom.js';
import { kerbRuns, alleyMouths, distToRobberPath, inShotLine } from './layout.js';
import { onStreet } from './markings.js';

export function buildSigns(ctx) {
  const { G, B } = ctx, level = G.level, uv = ctx.atlas.uv;
  const steel = B.get('metal_galvanized'), alu = B.get('@sign_back'), signs = B.get('@signs');
  const r = ctx.rng.fork('signs');
  const KINDS = ['two_hour', 'two_hour', 'cleaning', 'no_standing', 'loading'];

  const post = (x, z, faceX, faceZ, kinds, lean) => {
    const pc = ctx.G.level.anchors?.player_car; if (pc && Math.abs(x - pc.x) < 3.3 && Math.abs(z - pc.z) < 4.7) return;   // (the apron round the lead's car)
    const ry = Math.atan2(faceX, faceZ) + r.range(-0.12, 0.12);
    const H = G.groundY(x, z);
    const h = 2.75 + (kinds.length > 1 ? 0.35 : 0);
    // square perforated post, very slightly out of plumb
    steel.addGeo(T.box, mat(x, H + h / 2 - 0.02, z, ry, 0.048, h, 0.048, lean, lean * 0.6));
    const fx = Math.sin(ry), fz = Math.cos(ry);
    kinds.forEach((k, i) => {
      const u = uv['sign_' + k], w = k === 'speed' || k === 'noturn' ? 0.46 : 0.3, hh = k === 'speed' || k === 'noturn' ? 0.575 : 0.45;
      const y = H + h - 0.12 - hh / 2 - i * (hh + 0.03);
      alu.addGeo(T.box, mat(x + fx * 0.03, y, z + fz * 0.03, ry, w + 0.006, hh + 0.006, 0.008, lean));
      signs.addGeo(T.plane, mat(x + fx * 0.036, y, z + fz * 0.036, ry, w, hh, 1, lean), u);
    });
    G.collision.addCircle({ x, z, r: 0.06, y0: H, y1: H + 3, tag: 'pole' });
    ctx.taken.push({ x, z });
  };

  for (const s of level.streets) {
    for (const side of [-1, 1]) {
      const mouths = alleyMouths(level, s, side);
      // signs face the traffic on their side of the street
      const tdir = s.axis === 'x' ? side : -side;                 // travel direction along the axis on this side
      const face = s.axis === 'x' ? [-tdir, 0] : [0, -tdir];
      kerbRuns(level, s).forEach((run, ri) => {
        const a = run.a0 === s.from ? run.a0 + 8 : run.a0 + 12.5, b = run.b0 === s.to ? run.b0 - 8 : run.b0 - 12.5;
        const n = Math.max(1, Math.round((b - a) / 23));
        for (let i = 0; i <= n; i++) {
          let t = a + (b - a) * i / n + r.range(-1.5, 1.5);
          if (mouths.some((m) => Math.abs(t - m.t) < 4.4)) t += 5.5;
          const [x, z] = onStreet(s, t, side * (s.half + 0.42));
          let tries = 0, px = x, pz = z;
          while (ctx.taken.some((p) => Math.abs(p.x - px) < 1.1 && Math.abs(p.z - pz) < 1.1) && tries++ < 4) { t += 1.7; [px, pz] = onStreet(s, t, side * (s.half + 0.42)); }
          // rotate toward the road by about 25 degrees so drivers and walkers can both read it
          const ang = 0.45 * (s.axis === 'x' ? side * tdir : -side * tdir);
          const c = Math.cos(ang), sn = Math.sin(ang);
          const fx = face[0] * c - face[1] * sn, fz = face[0] * sn + face[1] * c;
          if (distToRobberPath(level, px, pz) < 0.9) continue;       // keep the robber's escape line clear
          if (inShotLine(level, px, pz)) continue;                   // and the level's composed shots
          const first = (i === 0 && ri === 0) || (i === n && ri === 3);
          const kinds = first && tdir > 0 === (i === 0) ? ['speed'] : (r.chance(0.3) ? [r.pick(KINDS), r.pick(KINDS)] : [r.pick(KINDS)]);
          post(px, pz, fx, fz, kinds, r.range(-0.03, 0.03));
        }
      });
    }
  }
}
