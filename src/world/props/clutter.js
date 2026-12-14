// Round-two street clutter: the overhead and vertical mess real streets have (span wires, service
// drops, string lights, banners and signs on lamp posts, utility poles with transformers), a sidewalk
// shed with scaffolding, a lit food cart, bin bags and cardboard at the kerb, crates outside shops.
import { Parts, xf } from './kit.js';
import { frame } from './place.js';

const PI = Math.PI;

// sagging wire between two points
function cable(a, b, sag, r = 0.014, n = 6, sides = 3, mat = 'rubber') {
  const P = new Parts(), pts = [];
  for (let i = 0; i <= n; i++) { const t = i / n; pts.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t - sag * 4 * t * (1 - t), a[2] + (b[2] - a[2]) * t]); }
  P.tube(mat, pts, r, sides); P.pts = pts;
  return P;
}

export function makeClutterKit(kit, A) {
  const { atlas } = kit, K = {};
  const aq = (P, mat, name, w, h, x, y, z, rx = 0, ry = 0, rz = 0, crop) => P.add(mat, atlas.quad(name, w, h, crop), xf(x, y, z, rx, ry, rz));
  // one of the 16 stickers on the sheet
  const sticker = (i) => [(i % 4) / 4, 1 - ((Math.floor(i / 4) % 4) + 1) / 4, (i % 4 + 1) / 4, 1 - (Math.floor(i / 4) % 4) / 4];
  K.sticker = sticker; K.cable = cable;

  // Vertical banner on a lamp post: origin on the pole axis at the lower bracket, banner toward local +X.
  K.banner = (name) => {
    const P = new Parts();
    for (const y of [0, 1.62]) { P.rod('metal_dark', [0.05, y, 0], [0.84, y, 0], 0.014, 5); P.cyl('metal_dark', 0.125, 0.125, 0.05, 8, 0, y, 0); }
    aq(P, '@atlas', name, 0.66, 1.5, 0.48, 0.81, 0.004); aq(P, '@atlas', name, 0.66, 1.5, 0.48, 0.81, -0.004, 0, PI);
    return P;
  };
  // Regulation sign strapped to a pole: origin on the pole axis at the sign's centre, facing local +Z.
  K.poleSign = (name) => {
    const P = new Parts();
    P.box('metal_galvanized', 0.31, 0.61, 0.004, 0, 0, 0.127); aq(P, '@atlas', name, 0.3, 0.6, 0, 0, 0.1295);
    for (const y of [-0.2, 0.2]) P.box('metal_galvanized', 0.04, 0.025, 0.25, 0, y, 0);
    return P;
  };

  // Wooden utility pole: crossarms along local X, lines run along local Z.
  K.utilityPole = (withTransformer) => {
    const P = new Parts(), H = 10.4, W = 'wood_dark';
    P.cyl(W, 0.105, 0.17, H, 9, 0, H / 2, 0);
    P.box(W, 2.5, 0.11, 0.13, 0, 9.55, 0.12); P.box(W, 1.7, 0.1, 0.12, 0, 8.7, 0.12);
    P.wires = [[-1.12, 9.82], [-0.38, 9.82], [1.12, 9.82], [-0.75, 8.96], [0.75, 8.96]];
    for (const [x, y] of P.wires) { P.cyl('metal_dark', 0.012, 0.012, 0.14, 5, x, y - 0.16, 0.12); P.cyl('plastic_white:#b9b6ac', 0.035, 0.05, 0.1, 7, x, y - 0.06, 0.12); }
    for (const s of [-1, 1]) P.rod('metal_galvanized', [s * 0.75, 9.5, 0.12], [0, 8.95, 0.06], 0.012, 4);
    if (withTransformer) {
      P.cyl('metal_galvanized', 0.27, 0.27, 0.86, 12, 0, 7.55, -0.42); P.cyl('metal_galvanized', 0.29, 0.29, 0.03, 12, 0, 7.99, -0.42);
      P.box('metal_dark', 0.1, 0.5, 0.2, 0, 7.6, -0.2);
      for (const s of [-1, 1]) P.cyl('plastic_white:#b9b6ac', 0.025, 0.035, 0.16, 6, s * 0.12, 8.08, -0.42);
      P.tube('rubber', [[-0.12, 8.16, -0.42], [-0.3, 8.6, -0.2], [-0.38, 9.2, 0.05], [-0.38, 9.76, 0.12]], 0.009, 4, 8);
      P.box('plastic_white:#b9b6ac', 0.04, 0.26, 0.04, 0.22, 8.35, 0.1, 0.4);
      aq(P, '@decal', 'streaks', 0.5, 0.8, 0, 7.55, -0.695, 0, PI);
    }
    // comms bundle with a splice case, riser conduit, ground wire, tag, stapled flyers
    P.comms = [0.14, 6.2];
    P.box('metal_dark', 0.36, 0.1, 0.1, 0.1, 6.2, 0.16); P.cyl('plastic_black', 0.07, 0.07, 0.6, 8, 0.14, 6.05, -0.5, PI / 2);
    P.cyl('metal_galvanized', 0.035, 0.035, 3.2, 6, 0, 1.6, -0.2); P.rod('metal_dark', [0.165, 0.2, 0.03], [0.125, 6, 0.03], 0.006, 3);
    P.box('aluminium', 0.1, 0.14, 0.004, 0, 2.1, 0.168);
    aq(P, '@atlas', 'flyer', 0.2, 0.26, 0.03, 1.45, 0.172, 0, 0.1, 0.05, [0, 0.5, 0.5, 1]); aq(P, '@atlas', 'flyer', 0.2, 0.26, -0.14, 1.3, 0.1, 0, -1.0, -0.06, [0.5, 0, 1, 0.5]);
    return P;
  };

  // Sidewalk shed with two lifts of scaffold over it. Local X along the facade, +Z out toward the road,
  // origin on the wall line. Returns Parts with .posts ([[x, z]]) and .lamps ([[x, y, z]]).
  K.shed = (len, depth) => {
    const P = new Parts(), zo = depth - 0.3, zi = 0.3, H = 2.75, n = Math.max(2, Math.round(len / 2.4)), dx = len / n, st = 'metal_galvanized', green = 'wood_painted:#1f3b2c';
    P.posts = []; P.lamps = [];
    for (let i = 0; i <= n; i++) {
      const x = -len / 2 + i * dx;
      for (const z of [zi, zo]) { P.box(st, 0.09, H, 0.09, x, H / 2, z); P.box('wood_plank', 0.3, 0.05, 0.3, x, 0.025, z); P.posts.push([x, z]); }
      P.box(st, 0.08, 0.14, zo - zi + 0.3, x, H - 0.07, (zi + zo) / 2);
      for (const z of [zi, zo]) P.rod(st, [x, H - 0.75, z], [x, H - 0.14, z + (z === zi ? 0.6 : -0.6)], 0.02, 4);
      if (i < n && i % 2 === 0) { P.rod(st, [x, 0.45, zo + 0.05], [x + dx, H - 0.3, zo + 0.05], 0.02, 4); P.rod(st, [x, H - 0.3, zo + 0.07], [x + dx, 0.45, zo + 0.07], 0.02, 4); }
      if (i < n) { // caged work lamp under the deck in every bay
        const lx = x + dx / 2, lz = (zi + zo) / 2;
        P.sphere('emissive_warm', 0.05, 6, 4, lx, H - 0.3, lz); P.cyl('metal_dark', 0.03, 0.03, 0.12, 5, lx, H - 0.2, lz); P.lamps.push([lx, H - 0.42, lz]);
      }
    }
    P.tube('rubber', P.lamps.map((l, i) => [l[0], H - 0.16 - (i % 2) * 0.05, l[2]]), 0.008, 3);
    for (const z of [zi, zo]) P.box(st, len + 0.2, 0.16, 0.08, 0, H + 0.08, z);
    P.box('plywood', len + 0.3, 0.05, depth + 0.1, 0, H + 0.185, depth / 2 - 0.05);
    const ph = 1.15, py = H + 0.21 + ph / 2;
    P.box(green, len + 0.3, ph, 0.04, 0, py, depth - 0.02);
    for (const s of [-1, 1]) P.box(green, 0.04, ph, depth, s * (len / 2 + 0.13), py, depth / 2);
    const m = Math.max(1, Math.round(len / 4.6));
    for (let i = 0; i < m; i++) aq(P, '@atlas', 'shed', len / m, ph, -len / 2 + (i + 0.5) * len / m, py, depth + 0.002);
    aq(P, '@decal', 'streaks', len, ph, 0, py, depth + 0.004, 0, 0, 0, [0, 0, 1, 1]);
    aq(P, '@atlas', 'bills', 1.6, 0.8, -len / 2 + 1.4, py - 0.1, depth + 0.006); aq(P, '@atlas', 'permit', 0.4, 0.2, len / 2 - 0.25, 1.6, zo + 0.047);
    // scaffold: standards, ledgers, plank decks, guard rails, face bracing, debris netting, a loose tarp
    const s0 = 0.25, s1 = 1.35, y0 = H + 0.21;
    for (let i = 0; i <= n; i++) { const x = -len / 2 + i * dx; for (const z of [s0, s1]) P.cyl(st, 0.024, 0.024, 5.1, 5, x, y0 + 2.55, z); for (const k of [2, 4]) P.rod(st, [x, y0 + k, s0], [x, y0 + k, s1], 0.02, 4); }
    for (const k of [2, 4]) {
      for (const z of [s0, s1]) P.rod(st, [-len / 2, y0 + k, z], [len / 2, y0 + k, z], 0.02, 4);
      P.box('wood_plank', len, 0.04, 0.95, 0, y0 + k + 0.04, (s0 + s1) / 2); P.rod(st, [-len / 2, y0 + k + 1, s1], [len / 2, y0 + k + 1, s1], 0.018, 4);
    }
    for (let i = 0; i < n; i += 2) { const x = -len / 2 + i * dx; P.rod(st, [x, y0, s1 + 0.03], [x + dx, y0 + 2, s1 + 0.03], 0.018, 4); P.rod(st, [x + dx, y0 + 2, s1 + 0.03], [x, y0 + 4, s1 + 0.03], 0.018, 4); }
    P.box('fabric_canvas:#2c4034', len * 0.56, 3.7, 0.012, -len * 0.2, y0 + 3.0, s1 + 0.07);
    P.box('tarp_blue', 2.3, 0.012, 1.5, len / 2 - 1.5, y0 + 1.5, s1 + 0.1, 1.35, 0, 0.06);
    return P;
  };

  // Hot-dog cart with a striped canopy, lit menu boards and a string of bulbs. Serving side local +Z.
  K.cart = () => {
    const P = new Parts(), al = 'aluminium';
    P.box(al, 1.9, 0.62, 0.95, 0, 0.71, 0); P.box('metal_dark', 1.94, 0.04, 0.99, 0, 0.4, 0); P.box(al, 2.0, 0.03, 1.05, 0, 1.035, 0);
    P.box(al, 1.9, 0.02, 0.28, 0, 0.98, 0.66);
    for (const s of [-1, 1]) {
      P.rod(al, [s * 0.8, 0.975, 0.78], [s * 0.8, 0.7, 0.48], 0.012, 4);
      P.cyl('rubber', 0.27, 0.27, 0.1, 14, 0.3, 0.27, s * 0.53, PI / 2); P.cyl(al, 0.1, 0.1, 0.11, 8, 0.3, 0.27, s * 0.535, PI / 2);
    }
    P.box('metal_dark', 0.05, 0.4, 0.05, -0.8, 0.2, 0); P.rod('metal_dark', [-0.95, 0.42, 0], [-1.5, 0.52, 0], 0.02, 5);
    // on the counter: steam trays, a pot, sauce bottles, napkins, a warming case with a heat lamp
    for (const x of [-0.62, -0.08]) { P.box(al, 0.5, 0.05, 0.34, x, 1.075, -0.12); P.cyl('plastic_black', 0.015, 0.015, 0.03, 5, x, 1.115, -0.12); }
    P.cyl(al, 0.13, 0.13, 0.2, 10, -0.7, 1.15, 0.3);
    ['plastic_red', 'metal_painted_yellow', 'plastic_red', 'plastic_white:#b9b6ac'].forEach((mt, i) => P.cyl(mt, 0.012, 0.03, 0.17, 7, 0.02 + i * 0.085, 1.135, 0.36));
    P.box('plastic_black', 0.14, 0.1, 0.12, -0.34, 1.1, 0.36);
    P.box('glass_storefront', 0.56, 0.42, 0.4, 0.62, 1.26, -0.16); P.box('emissive_warm', 0.4, 0.02, 0.05, 0.62, 1.44, -0.16);
    for (let i = 0; i < 4; i++) P.torus('cardboard', 0.05, 0.016, 4, 8, 0.48 + (i % 2) * 0.24, 1.09 + Math.floor(i / 2) * 0.04, -0.2 + (i % 3) * 0.06, PI / 2);
    // canopy
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) P.cyl(al, 0.016, 0.016, 1.16, 5, sx * 0.96, 1.62, sz * 0.49);
    const a = Math.atan2(0.25, 0.85), sl = Math.hypot(0.25, 0.85);
    for (const ry of [0, PI]) {
      aq(P, '@atlas', 'canopy', 2.5, sl, 0, 2.325, ry ? -0.425 : 0.425, -(PI / 2 - a), ry); aq(P, '@atlas', 'canopy', 2.5, sl, 0, 2.321, ry ? -0.425 : 0.425, PI / 2 + a, ry);
      const z = ry ? -0.855 : 0.855;
      aq(P, '@atlas', 'canopy', 2.5, 0.16, 0, 2.12, z, 0, ry, 0, [0, 0, 1, 0.3]); aq(P, '@atlas', 'canopy', 2.5, 0.16, 0, 2.12, z, 0, ry + PI, 0, [0, 0, 1, 0.3]);
      P.box('metal_dark', 1.76, 0.44, 0.02, 0, 1.82, ry ? -0.87 : 0.87); aq(P, '@atlas_lit', 'cart_menu', 1.72, 0.4, 0, 1.82, ry ? -0.882 : 0.882, 0, ry);
      for (let i = 0; i < 10; i++) P.sphere('emissive_warm', 0.032, 6, 4, -1.17 + i * 0.26, 2.03 - 0.03 * Math.sin((i / 9) * PI), z + (ry ? -0.02 : 0.02));
    }
    for (const s of [-1, 1]) P.box('metal_painted_red', 0.03, 0.06, 1.72, s * 1.24, 2.2, 0);
    P.box(al, 2.5, 0.03, 0.03, 0, 2.44, 0); P.box('emissive_warm', 1.3, 0.025, 0.05, 0, 2.39, 0);
    // beside it: a cooler, a gas bottle, a stack of soda crates
    P.box('plastic_blue', 0.62, 0.36, 0.4, 1.45, 0.18, 0.1, 0, 0.2); P.box('plastic_white:#b9b6ac', 0.64, 0.05, 0.42, 1.45, 0.385, 0.1, 0, 0.2);
    P.cyl('metal_painted_red', 0.15, 0.15, 0.5, 10, -1.25, 0.25, -0.3); P.sphere('metal_painted_red', 0.15, 10, 5, -1.25, 0.5, -0.3, 1, 0.7, 1); P.cyl('metal_dark', 0.04, 0.04, 0.1, 6, -1.25, 0.63, -0.3);
    P.lamps = [[0, 2.05, 0.2], [0, 1.7, -1.3]];
    return P;
  };

  // Bin bags put out at the kerb, with flattened cardboard and the odd box.
  K.bagPile = (rng, n = 5) => {
    const P = new Parts(), bag = A.sub.trashbag();
    for (let i = 0; i < n; i++) {
      const top = i >= 3 && rng.chance(0.6), x = rng.range(-0.75, 0.75) * (top ? 0.4 : 1), z = rng.range(-0.28, 0.28) * (top ? 0.4 : 1), s = rng.range(0.8, 1.25);
      P.sub(bag, xf(x, top ? 0.36 : 0, z, 0, rng() * 6.28, rng.range(-0.12, 0.12), [s * rng.range(0.9, 1.15), s * rng.range(0.8, 1.1), s]));
    }
    if (rng.chance(0.7)) P.sub(A.cardboardPile(rng.fork('cb'), rng.int(3, 6)), xf(rng.range(0.9, 1.3), 0, rng.range(-0.1, 0.15), 0, rng.range(-0.3, 0.3), 0, 0.85));
    if (rng.chance(0.5)) P.sub(A.cardboardBox(rng.fork('bx'), rng.range(0.8, 1.1)), xf(-rng.range(1.0, 1.3), 0, rng.range(-0.1, 0.1), 0, rng.range(-0.5, 0.5), 0));
    return P;
  };

  // Produce and bottle crates stacked by a shop front (local +Z out from the wall).
  K.crateStack = (rng) => {
    const P = new Parts(), cols = ['plastic_green:#24452c', 'plastic_red:#5a211a', 'plastic_blue:#22324c', 'plastic_black'];
    const cols2 = rng.int(1, 2);
    for (let c = 0; c < cols2; c++) {
      const n = rng.int(2, 4), cx = c * 0.66 - (cols2 - 1) * 0.33;
      for (let i = 0; i < n; i++) P.sub(A.crate(rng.pick(cols)), xf(cx + rng.range(-0.02, 0.02), i * 0.3, rng.range(-0.02, 0.02), 0, rng.range(-0.06, 0.06), 0));
      if (rng.chance(0.6)) P.sub(A.cardboardBox(rng.fork('b' + c), 0.9), xf(cx, n * 0.3, 0, 0, rng.range(-0.3, 0.3), 0));
    }
    aq(P, '@atlas', 'crate_label', 0.3, 0.15, -(cols2 - 1) * 0.33, 0.16, 0.203);
    return P;
  };

  return K;
}

// ---- placement: things that must claim their ground before the trees and kerb furniture -----------
export function clutterEarly(ctx, env) {
  const { G, K, cached } = ctx, L = G.level, CH = L.curbH, { clear } = env;
  const mer = L.streets.find((s) => s.major); if (!mer) return;
  const kerbS = mer.c + mer.half, wallS = kerbS + mer.sidewalk, kerbN = mer.c - mer.half;

  // sidewalk shed on a mid-block building, south side of the avenue west of 4th
  const cands = L.lots.filter((l) => !l.outer && !l.hero && l.minZ === wallS && l.fronts[0] === 'N' && l.maxX < -14 && l.minX > -88)
    .map((l) => {
      let x0 = l.minX + 0.5, x1 = l.maxX - 0.5;
      for (const a of L.alleys) { if (Math.abs(a.c - x0) < a.half + 7) x0 = Math.max(x0, a.c + a.half + 7); if (Math.abs(a.c - x1) < a.half + 7) x1 = Math.min(x1, a.c - a.half - 7); }
      return { l, x0, x1 };
    }).filter((c) => c.x1 - c.x0 > 7).sort((a, b) => Math.abs((a.x0 + a.x1) / 2 + 30) - Math.abs((b.x0 + b.x1) / 2 + 30));
  if (cands.length) {
    const { x0, x1 } = cands[0], len = Math.min(16, x1 - x0), cx = (x0 + x1) / 2, depth = 3.35;   // (2.5 m clear between its posts and the wall)
    const S = cached('shed', () => K.shed(len, depth)), fr = frame(cx, wallS, PI);
    ctx.place(S, cx, CH, wallS, PI);
    for (const [lx, lz] of S.posts) { const [x, z] = fr.p(lx, lz); ctx.circle(x, z, 0.07, CH, CH + 2.8); ctx.occupy(x, z, 0.12); }
    S.lamps.forEach(([lx, ly, lz], i) => { if (i % 2) return; const [x, z] = fr.p(lx, lz); ctx.light({ type: 'point', pos: [x, CH + ly, z], color: 0xffc58a, intensity: 55, distance: 8 }); });
    ctx.treeBlock.push([cx - len / 2 - 2.5, cx + len / 2 + 2.5, kerbS, wallS]);
    ctx.shed = { x: cx, z: wallS, len, depth };
  }

  // food cart on the north sidewalk east of 4th, serving toward the shops
  const cz = kerbN - 1.15;   // (at the kerb, so the pavement behind it stays 2.5 m clear)
  for (let x = 19.5, i = 0; i < 22; i++, x = 19.5 + (i % 2 ? 1 : -1) * Math.ceil(i / 2) * 0.6) {
    if (x < 15.5 || !clear(x, cz, 0.75) || !clear(x - 0.9, cz, 0.75) || !clear(x + 0.9, cz, 0.75)) continue;
    const C = cached('cart', K.cart);
    ctx.place(C, x, CH, cz, PI); ctx.box(x, cz, 2.0, 1.0, 0, CH, CH + 1.1); ctx.occupy(x, cz, 1.45);
    ctx.light({ type: 'point', pos: [x, CH + 2.05, cz - 0.2], color: 0xffc890, intensity: 75, distance: 9 });
    ctx.light({ type: 'point', pos: [x, CH + 1.7, cz + 1.3], color: 0xffb060, intensity: 30, distance: 6 });
    ctx.treeBlock.push([x - 2.6, x + 2.6, kerbN - 4, kerbN]);
    ctx.cart = { x, z: cz };
    break;
  }
}

// ---- placement: everything else, after the kerb furniture -------------------------------------------
export function clutterLate(ctx, env) {
  const { G, K, cached, rng } = ctx, L = G.level, CH = L.curbH, { clear, sides, spot } = env;
  const r = rng.fork('clutter');
  const lotAt = (x, z) => L.lots.find((l) => x >= l.minX && x <= l.maxX && z >= l.minZ && z <= l.maxZ);
  const plain = !!L.plainPoles;   // a level whose lamp posts carry no banners and no overhead wires
  const wire = (a, b, sag, rad, n) => { if (!plain) ctx.wire(cable(a, b, sag, rad, n)); };

  // ---- lamp posts: banners, regulation signs, span wires, service drops ---------------------------------
  const poles = (G.street?.poles || []).filter((p) => p && p.street && Number.isFinite(p.t));
  const banners = [cached('banner_a', () => K.banner('banner_a')), cached('banner_b', () => K.banner('banner_b'))];
  const psigns = [cached('psign_a', () => K.poleSign('polesign_a')), cached('psign_b', () => K.poleSign('polesign_b'))];
  const byStreet = new Map();
  poles.forEach((p, i) => {
    const s = p.street, ax = s.axis === 'x', away = ax ? [0, p.side] : [p.side, 0];
    if (!plain && (s.major || s.id === 'fourth')) ctx.place(banners[i % 3 === 0 ? 1 : 0], p.x, CH + 4.55, p.z, Math.atan2(-away[1], away[0]));
    if (i % 2 === 0 || s.major) ctx.place(psigns[i % 2], p.x, CH + 2.45 + (i % 3) * 0.08, p.z, ax ? (i % 4 < 2 ? PI / 2 : -PI / 2) : (i % 4 < 2 ? 0 : PI));
    // service drop to the building behind the pole
    const wall = s.half + s.sidewalk, bx = ax ? p.x + r.range(-2.5, 2.5) : s.c + p.side * wall, bz = ax ? s.c + p.side * wall : p.z + r.range(-2.5, 2.5);
    const lot = lotAt(bx + away[0] * 0.5, bz + away[1] * 0.5);
    if (lot && lot.height > 9 && r.chance(0.8)) wire([p.x, CH + 7.7, p.z], [bx, r.range(6.2, 8.4), bz], r.range(0.12, 0.3), 0.011, 4);
    if (!byStreet.has(s.id)) byStreet.set(s.id, []);
    byStreet.get(s.id).push(p);
  });
  // span wire from pole to pole (they alternate sides, so the run zigzags over the roadway)
  for (const list of byStreet.values()) {
    list.sort((a, b) => a.t - b.t);
    for (let i = 0; i < list.length - 1; i++) {
      const a = list[i], b = list[i + 1], d = Math.hypot(a.x - b.x, a.z - b.z); if (d > 46 || d < 6) continue;
      wire([a.x, CH + 7.82, a.z], [b.x, CH + 7.82, b.z], d * r.range(0.018, 0.03), 0.014, 7);
      if (a.street.major && r.chance(0.6)) wire([a.x, CH + 7.2, a.z], [b.x, CH + 7.2, b.z], d * r.range(0.03, 0.042), 0.011, 7);
    }
  }

  // ---- strings of bulbs across 4th St either side of the avenue ----------------------------------------------
  const fourth = L.streets.find((s) => s.id === 'fourth');
  if (fourth) {
    const wall = fourth.half + fourth.sidewalk;
    for (const z of [-23, -31.5, -40, 24, 33]) {
      const la = lotAt(fourth.c - wall - 0.5, z), lb = lotAt(fourth.c + wall + 0.5, z); if (!la || !lb) continue;
      const a = [fourth.c - wall, 7.4 + r.range(-0.4, 0.5), z + r.range(-0.6, 0.6)], b = [fourth.c + wall, 7.4 + r.range(-0.4, 0.5), z + r.range(-0.6, 0.6)];
      const C = cable(a, b, 0.85, 0.009, 24, 3), bulbs = new Parts();
      for (let i = 1; i < 24; i++) { const p = C.pts[i]; bulbs.sphere('emissive_warm', 0.045, 6, 4, p[0], p[1] - 0.07, p[2]); }
      ctx.wire(C); ctx.wire(bulbs);
      const mid = C.pts[12];
      ctx.light({ type: 'point', pos: [mid[0], mid[1] - 0.3, mid[2]], color: 0xffc27a, intensity: 60, distance: 13 });
    }
  }

  // ---- wooden utility poles with transformers along the ring streets ----------------------------------------------
  for (const id of ['alder', 'cask', 'third', 'fifth']) {
    const side = sides.find((s) => s.s.id === id && s.sg === (id === 'alder' || id === 'third' ? 1 : -1)); if (!side) continue;
    const ax = side.s.axis === 'x', placed = [];
    let n = 0;
    for (const face of side.faces) for (let t = face[0] + 5.5; t < face[1] - 4; t += 31) {
      const p = spot(side, face, t, 0.5, 0.75); if (!p || (G.surfaceAt && G.surfaceAt(p[0], p[1]) !== 'sidewalk')) continue;   // (a face's last metres can run into the crossing street)
      const tf = n++ % 3 === 0, U = cached('upole' + tf, () => K.utilityPole(tf)), h = ax ? PI / 2 : 0;
      ctx.place(U, p[0], CH, p[1], h); ctx.circle(p[0], p[1], 0.2, CH, CH + 10); ctx.occupy(p[0], p[1], 0.3);
      placed.push({ x: p[0], z: p[1], U, t: p[2] });
    }
    placed.sort((a, b) => a.t - b.t);
    const at = (q, lx, y) => (ax ? [q.x, CH + y, q.z - lx] : [q.x + lx, CH + y, q.z]);
    for (let i = 0; i < placed.length - 1; i++) {
      const a = placed[i], b = placed[i + 1], d = Math.hypot(a.x - b.x, a.z - b.z); if (d > 60) continue;
      for (const [lx, y] of a.U.wires) wire(at(a, lx, y), at(b, lx, y), d * 0.022, 0.009, 6);
      wire(at(a, a.U.comms[0], a.U.comms[1]), at(b, b.U.comms[0], b.U.comms[1]), d * 0.03, 0.022, 6);
    }
  }

  // ---- bin bags and cardboard waiting at the kerb ----------------------------------------------------------------
  const piles = [0, 1, 2, 3, 4].map((i) => cached('bagpile' + i, () => K.bagPile(rng.fork('bagpile' + i), 3 + i % 4)));
  for (const side of sides) for (const face of side.faces) {
    const major = !!side.s.major, core = Math.abs((face[0] + face[1]) / 2) < 95, fr = rng.fork('bags' + side.key + face[0]);
    const ts = major ? [face[0] + 4.6, face[0] + (face[1] - face[0]) * fr.range(0.35, 0.65), face[1] - 4.8] : core && fr.chance(0.7) ? [face[0] + (face[1] - face[0]) * fr.range(0.2, 0.8)] : [];
    for (const t of ts) {
      if (t < face[0] + 3.4 || t > face[1] - 3.4) continue;
      const p = spot(side, face, t, 0.42, 0.75); if (!p) continue;
      ctx.place(fr.pick(piles), p[0], CH, p[1], side.faceRoad + fr.range(-0.12, 0.12) + (fr.chance(0.5) ? PI : 0)); ctx.occupy(p[0], p[1], 0.9);
      for (let i = 0; i < 4; i++) ctx.scrap(fr, p[0] + fr.range(-1.4, 1.4), CH, p[1] + fr.range(-0.7, 0.7));
    }
  }

  // ---- crates stacked outside the shops ---------------------------------------------------------------------------
  const stacks = [0, 1, 2, 3].map((i) => cached('crates' + i, () => K.crateStack(rng.fork('crates' + i))));
  for (const lot of L.lots) {
    if (lot.outer || lot.hero || lot.groundFloor !== 'retail') continue;
    const f = lot.fronts[0]; if (f !== 'S' && f !== 'N') continue;
    const lr = rng.fork('crate' + lot.id); if (!lr.chance(0.6)) continue;
    const out = f === 'S' ? 1 : -1, wz = f === 'S' ? lot.maxZ : lot.minZ, x = lr.chance(0.5) ? lot.minX + lr.range(0.9, 1.5) : lot.maxX - lr.range(0.9, 1.5), z = wz + out * 0.4;
    if (!clear(x, z, 0.75)) continue;
    ctx.place(lr.pick(stacks), x, CH, z, out > 0 ? 0 : PI); ctx.box(x, z, 1.0, 0.45, 0, CH, CH + 0.9); ctx.occupy(x, z, 0.7);
  }
}
