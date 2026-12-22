// Regulation signs on posts along the kerbs: parking rules, loading zones, a speed limit per street.
import { T, mat, Bufs } from './geom.js';
import { kerbRuns, alleyMouths, distToRobberPath, inShotLine } from './layout.js';
import { onStreet, streetForward } from './markings.js';
import { ensureBreakables, protoFromStreetBufs } from '../breakables.js';

export function buildSigns(ctx) {
  const { G } = ctx, level = G.level, uv = ctx.atlas.uv;
  const r = ctx.rng.fork('signs');
  const KINDS = ['two_hour', 'two_hour', 'cleaning', 'no_standing', 'loading'];
  const protos = new Map();
  const protoFor = (kinds) => {
    const key = kinds.join('+');
    let p = protos.get(key);
    if (p) return p;
    const sb = new Bufs({ terrain: null });
    const steel = sb.get('metal_galvanized'), alu = sb.get('@sign_back'), signs = sb.get('@signs', { uv: true });
    const h = 2.75 + (kinds.length > 1 ? 0.35 : 0);
    steel.addGeo(T.box, mat(0, h / 2 - 0.02, 0, 0, 0.048, h, 0.048));
    kinds.forEach((k, i) => {
      const u = uv['sign_' + k], w = k === 'speed' || k === 'noturn' ? 0.46 : 0.3, hh = k === 'speed' || k === 'noturn' ? 0.575 : 0.45;
      const y = h - 0.12 - hh / 2 - i * (hh + 0.03);
      alu.addGeo(T.box, mat(0, y, 0.03, 0, w + 0.006, hh + 0.006, 0.008));
      signs.addGeo(T.plane, mat(0, y, 0.036, 0, w, hh, 1), u);
    });
    p = protoFromStreetBufs(ctx, sb, 'sign_' + key);
    protos.set(key, p);
    return p;
  };

  const post = (x, z, faceX, faceZ, kinds) => {
    const pc = ctx.G.level.anchors?.player_car; if (pc && Math.abs(x - pc.x) < 3.3 && Math.abs(z - pc.z) < 4.7) return;   // (the apron round the lead's car)
    const ry = Math.atan2(faceX, faceZ) + r.range(-0.12, 0.12);
    const H = G.groundY(x, z);
    const col = G.collision.addCircle({ x, z, r: 0.06, y0: H, y1: H + 3, tag: 'pole' });
    ensureBreakables(G).add('sign', protoFor(kinds), x, H, z, ry, { collider: col });
    ctx.taken.push({ x, z });
  };

  for (const s of level.streets) {
    for (const side of [-1, 1]) {
      const mouths = alleyMouths(level, s, side);
      // signs face the traffic on their side of the street
      const tdir = s.axis === 'x' ? side : -side;                 // travel direction along the axis on this side
      const face = streetForward(s).map(v=>-tdir*v);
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
          if (ctx.clear && (t<run.a0 || t>run.b0 || !ctx.clear(px,pz,.08))) continue;
          post(px, pz, fx, fz, kinds, r.range(-0.03, 0.03));
        }
      });
    }
  }
}
