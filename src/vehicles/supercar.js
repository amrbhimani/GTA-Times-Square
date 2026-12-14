// The Orsini Furia (type 'supercar'), third design: a current-generation mid-engined wedge of our own (invented make,
// no real badge, not a copy of any production body, lamp or wheel). The shell is the shared loft (body.js) bent by the
// spec's hooks, with openings cut in the detailed fascias (spec.capHole); this file adds everything else:
//   - creased surfacing (normals rebuilt so every edge sharper than about 25 degrees stays hard)
//   - nose: a low pointed fascia with two real intake ducts (inner walls, a finned cooler at the back, a mesh across the
//     mouth, a carbon bezel), a carbon splitter with end fences and strakes, a recessed emblem plate, a bonnet exit vent
//   - headlamps: slim slots with two square projector modules and a Y of light blades of our own under a clear cover
//   - flanks: a floating body-colour blade across the deep intake behind the door, carbon sills with an aero step
//   - tail: cut away at both corners (mesh over open cavities that show the rear tyres), a recessed light blade under a
//     body-colour brow ending in a Y at each end, a carbon-framed central exhaust pair, a body-colour-framed diffuser with
//     carbon fins and a centre rain light
//   - a carbon wing on two carbon swan-neck mounts with carbon end plates (its own group: it tips up as an air brake)
//   - the engine, open to the sky between the two buttress fins: a V12 with red cam covers carrying the Furia script,
//     twelve polished trumpets, braided lines with coloured fittings, headers (their own material: they glow after hard
//     driving), a finned gearbox with pushrod rockers and dampers on top, carbon bay walls, gold heat shielding (its own
//     group: it trembles at idle)
//   - staggered centre-lock wheels of our own ten-blade turbine design, drilled discs, yellow calipers that do not turn
//   - a cabin made to be seen: two bolstered bucket seats, a deep dash with lit displays, wheel, centre spine
//   - doors hinged at the front top corner that swing upward (anchors.door.hinge = 'up', see vehicle.js)
import * as THREE from 'three';
import { buildBody, creaseNormals, Geo, Parts, xf, lerp } from './body.js';
import { buildWheel } from './details.js';

const W = [1, 1, 1], CHROME = [0.84, 0.85, 0.87], BLACK = [0.012, 0.012, 0.013], GRAPHITE = [0.13, 0.13, 0.145], ALLOY = [0.62, 0.63, 0.65];
const TAN = [0.46, 0.27, 0.14], TAN_D = [0.3, 0.17, 0.09], DASH = [0.06, 0.058, 0.06], CARPET = [0.05, 0.046, 0.046], REDL = [0.42, 0.03, 0.035], GOLD = [1.0, 0.72, 0.28];
const DUCT = [0.022, 0.022, 0.024], MESH = [0.045, 0.045, 0.048], BRAID = [0.26, 0.26, 0.28], BLUEA = [0.08, 0.2, 0.7];
const V3 = (x, y, z) => new THREE.Vector3(x, y, z);
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const cyl = (r0, r1, h, seg = 16, ...a) => new THREE.CylinderGeometry(r0, r1, h, seg, ...a);
const caps = (r, len, seg = 10) => new THREE.CapsuleGeometry(r, len, 3, seg);
const pipe = (pts, r, tub = 8, rad = 7) => new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts.map((q) => V3(q[0], q[1], q[2]))), tub, r, rad);
// a flat outline drawn in the car's side view (z, y), given thickness across the car from x0
const SIDE = (x0) => new THREE.Matrix4().makeBasis(V3(0, 0, 1), V3(0, 1, 0), V3(1, 0, 0)).setPosition(x0, 0, 0);
const slab = (pts, t) => new THREE.ExtrudeGeometry(new THREE.Shape(pts.map((q) => new THREE.Vector2(q[0], q[1]))), { depth: t, bevelEnabled: false });
// regions of the badge texture [u0, v0, u1, v1]: the wordmark (lower half), the shield, the Furia script and the V12 plate
const WORD = [0, 0, 1, 0.5], SHIELD = [0.375, 0.5, 0.625, 1], SCRIPT = [0.02, 0.56, 0.36, 0.94], V12 = [0.64, 0.6, 0.985, 0.9];
// a box from point a to point b (w across, h up)
const bar = (geo, a, b, w, h, col, up = [0, 1, 0]) => {
  const A = V3(...a), B = V3(...b), z = B.clone().sub(A), L = z.length(); z.normalize();
  let x = V3(...up).cross(z); if (x.lengthSq() < 1e-8) x = V3(1, 0, 0); x.normalize();
  geo.add(box(w, h, L), new THREE.Matrix4().makeBasis(x, z.clone().cross(x), z).setPosition(A.add(B).multiplyScalar(0.5)), col);
};
// a quad seen from both sides
const quad2 = (geo, P, col) => {
  const a = V3(...P[0]), n = V3(...P[1]).sub(a).cross(V3(...P[2]).sub(a)).normalize();
  const f = P.map((q) => geo.v(q[0], q[1], q[2], n.x, n.y, n.z, col)), b = P.map((q) => geo.v(q[0], q[1], q[2], -n.x, -n.y, -n.z, col));
  geo.quad(f[0], f[1], f[2], f[3]); geo.quad(b[0], b[3], b[2], b[1]);
};
// a plane showing one region of the badge texture
const uvPlane = (w, h, r) => { const g = new THREE.PlaneGeometry(w, h), uv = g.attributes.uv; for (let i = 0; i < uv.count; i++) uv.setXY(i, lerp(r[0], r[2], uv.getX(i)), lerp(r[1], r[3], uv.getY(i))); return g; };

// Black trim on this car is satin carbon, never gloss: gloss black mirrors a lit screen as a bright coloured patch at night.
function trimToCarbon(...sets) {
  for (const ps of sets) for (const [name, g] of [...ps.map]) {
    if (!name.endsWith('trim')) continue;
    ps.get(name.slice(0, -4) + 'carbon').merge(g); ps.map.delete(name);
  }
}

function superWheel(s, lvl, o) {
  const ws = { ...s, ...o }, w = buildWheel(ws, lvl), hi = lvl === 2, fixed = new Geo();
  if (!lvl) return w;
  const Rr = ws.wr * ws.rimK, face = ws.tw / 2 - 0.03, xd = face - 0.095;
  // ten turbine blades: each spoke is twisted about its own length and dished back toward the hub
  for (let q = 0; q < 10; q++) {
    const ang = (q / 10) * Math.PI * 2, R0 = 0.07, R1 = Rr - 0.014, rot = new THREE.Matrix4().makeRotationX(ang);
    w.rim.add(box(0.03, R1 - R0, 0.026), rot.clone().multiply(xf(face - 0.03, (R0 + R1) / 2, 0, 0.0, 0.5, 0)).multiply(new THREE.Matrix4().makeRotationZ(-0.12)), q % 2 ? GRAPHITE : [0.2, 0.2, 0.22]);
  }
  w.rim.add(new THREE.TorusGeometry(Rr - 0.006, 0.007, 6, hi ? 48 : 24), xf(face - 0.004, 0, 0, 0, Math.PI / 2, 0), [0.32, 0.32, 0.34]);   // satin lip
  w.rim.add(cyl(0.075, 0.085, 0.05, 20), xf(face - 0.03, 0, 0, 0, 0, -Math.PI / 2), GRAPHITE);
  w.rim.add(cyl(0.032, 0.04, 0.03, 6), xf(face - 0.002, 0, 0, 0, 0, -Math.PI / 2), [0.3, 0.3, 0.32]);                                      // centre-lock nut
  // the brake: a big drilled carbon-ceramic disc on a dark bell
  const rd = Rr * 0.86;
  w.rim.add(cyl(rd, rd, 0.034, 40), xf(xd, 0, 0, 0, 0, -Math.PI / 2), [0.3, 0.3, 0.31]);
  w.tyre.add(cyl(rd * 0.5, rd * 0.52, 0.052, 24), xf(xd + 0.012, 0, 0, 0, 0, -Math.PI / 2), [0.06, 0.06, 0.065]);
  if (hi) for (let q = 0; q < 36; q++) {
    const a = (q / 36) * Math.PI * 2, r = rd * (q % 3 === 0 ? 0.62 : q % 3 === 1 ? 0.74 : 0.86);
    w.tyre.add(new THREE.CircleGeometry(0.0065, 6), xf(xd + 0.0178, Math.cos(a) * r, Math.sin(a) * r, 0, Math.PI / 2, 0), [0.01, 0.01, 0.01]);
  }
  // the caliper: a long six-piston body round the leading upper edge of the disc; it stays put while the wheel turns
  for (const da of [-0.42, -0.14, 0.14, 0.42]) fixed.add(box(0.095, 0.075, 0.08), new THREE.Matrix4().makeRotationX(1.05 + da).multiply(xf(xd + 0.004, rd - 0.035, 0)), W);
  if (hi) fixed.add(box(0.004, 0.024, 0.14), new THREE.Matrix4().makeRotationX(1.05).multiply(xf(xd + 0.053, rd - 0.03, 0)), [0.1, 0.1, 0.1]);
  return { tyre: w.tyre, rim: w.rim, fixed };
}

export function buildSupercar(s, lvl) {
  const hi = lvl === 2, k = buildBody(s, lvl), { parts, zF, zR, jC0, jBelt, jRail, jTop, NS, zD0, zBp, W2 } = k;
  creaseNormals(['paint', 'dL:paint', 'dR:paint'].map((n) => parts.get(n)), 0.9);
  const P = (n) => parts.get(n), p = V3(0, 0, 0), n = V3(0, 0, 0);
  // the engine and the wing are their own groups on the detailed car (so they can move); merged in on the others
  const eng = hi ? new Parts() : parts, wing = hi ? new Parts() : parts, E = (nm) => eng.get(nm), Wg = (nm) => wing.get(nm);
  const anchors = { head: [], tail: [] };
  const sx = (a, b, side) => (side > 0 ? [a, b] : [-b, -a]);
  const f = k.caps[1], r = k.caps[-1];
  // the rows of an end cap whose middles fall inside (a, b): the openings cut by spec.capHole follow them exactly
  const rowsIn = (c, a, b) => { let y0 = null, y1 = null; for (let j = 2; j < c.Y.length - 1; j++) { if (Math.abs(c.Y[j + 1] - c.Y[j]) < 1e-5) continue; const m = (c.Y[j] + c.Y[j + 1]) / 2; if (m > a && m < b) { if (y0 === null) y0 = c.Y[j]; y1 = c.Y[j + 1]; } } return [y0, y1]; };
  // a point on an end cap at fraction q of its half-width
  const capPt = (c, q, y, side, off = 0) => { const x = side * q * c.xe(y); return [x, y, c.zAt(x, y) + c.dir * off]; };

  // ---- headlamps: slim slots open through the shell (spec.partAt); what shows under the clear cover is modelled ----
  const [HL0, HL1] = s.critZ.slice(2), rS = jC0 + NS - 1, rT = jTop + (hi ? 2 : 1), dOff = hi ? -0.012 : 0.004;
  for (const side of [1, -1]) {
    if (hi) {
      k.patch(P('trim'), HL0 - 0.03, HL1 + 0.02, rS - 0.5, jBelt - 0.02, 6, 3, -0.045, W, side);
      k.patch(P('trim'), HL0 - 0.03, HL1 + 0.02, jTop + 0.02, rT + 0.5, 6, 3, -0.045, W, side);
      // two square projector modules, a dark bezel round each
      for (const z of [1.8, 1.92]) {
        k.surf(z, jTop + 1.0, p, side); k.surfN(z, jTop + 1.0, n, side); p.addScaledVector(n, -0.03);
        P('metal').add(box(0.062, 0.03, 0.05), xf(p.x, p.y - 0.004, p.z, 0.4, 0, 0), [0.08, 0.08, 0.085]);
        P('lamp_head').add(box(0.05, 0.02, 0.012), xf(p.x, p.y + 0.004, p.z + 0.02, 0.4, 0, 0), W);
      }
    }
    // a Y of light blades: one along the inboard edge on top, one along the lower edge on the flank, a third cutting
    // diagonally between them; they meet at the nose end
    k.patch(P('lamp_drl'), HL0 + 0.02, HL1 - 0.015, rT - 0.32, rT - 0.16, 6, 1, dOff, W, side);
    k.patch(P('lamp_drl'), HL0 + 0.1, HL1 - 0.015, rS + 0.12, rS + 0.3, 6, 1, dOff, W, side);
    if (lvl) k.patch(P('lamp_drl'), HL0 + 0.06, HL0 + 0.2, (t) => lerp(rS + 0.3, rT - 0.32, t), (t) => lerp(rS + 0.46, rT - 0.16, t), 4, 1, dOff, W, side);
    k.patch(P('lamp_ind'), HL0 + 0.02, HL0 + 0.1, rS + 0.12, rS + 0.3, 2, 1, dOff, W, side);
    k.surf(1.9, jTop + 1.0, p, side); anchors.head.push([p.x, p.y + 0.02, 1.97]);
  }

  // ---- nose: two intake ducts either side of a body-colour keel, a carbon splitter with fences, the emblem plate ----
  const FI = s.capHoles.front, [iy0, iy1] = rowsIn(f, FI.y[0], FI.y[1]), Q0 = FI.q[0], Q1 = FI.q[1];
  for (const side of [1, -1]) {
    if (!hi) {   // (the simpler cars: a black mouth with two blades)
      const [a0, a1] = sx(Q0 * f.xe(iy1), Q1 * f.xe(iy1), side);
      k.capPatch(P('matte'), 1, a0, a1, iy0, iy1, 6, 2, 0.004, BLACK);
      if (lvl) for (const t of [0.35, 0.7]) k.capPatch(P('carbon'), 1, a0 + 0.02, a1 - 0.02, lerp(iy0, iy1, t) - 0.005, lerp(iy0, iy1, t) + 0.005, 6, 1, 0.012, W);
      continue;
    }
    const mouth = [[Q0, iy0], [Q1, iy0], [Q1, iy1], [Q0, iy1]].map(([q, y]) => capPt(f, q, y, side));
    const yc = (iy0 + iy1) / 2, back = mouth.map(([x, y, z]) => [x * 0.9 + side * 0.02, lerp(y, yc, 0.12), z - 0.34]);
    const d = P('matte');
    for (let e = 0; e < 4; e++) quad2(d, [mouth[e], mouth[(e + 1) % 4], back[(e + 1) % 4], back[e]], e === 2 ? [0.03, 0.03, 0.033] : DUCT);
    quad2(P('matte'), back, [0.07, 0.07, 0.075]);                                                                                // the cooler core
    for (let i = 1; i < 9; i++) { const t = i / 9; bar(P('matte'), [lerp(back[0][0], back[1][0], 0), lerp(back[0][1], back[3][1], t), back[0][2] + 0.006], [back[1][0], lerp(back[1][1], back[2][1], t), back[1][2] + 0.006], 0.004, 0.006, [0.22, 0.22, 0.23]); }
    // the mesh across the mouth, a little behind the lip: diagonal strands both ways make a diamond weave
    const mz = (x, y) => f.zAt(x, y) - 0.03, xa = Math.min(mouth[0][0], mouth[1][0]) + 0.006, xb = Math.max(mouth[0][0], mouth[1][0]) - 0.006, ya = iy0 + 0.006, yb = iy1 - 0.006, pitch = 0.03;
    for (let c = -Math.ceil((yb - ya) / pitch); c < Math.ceil((xb - xa) / pitch); c++) for (const sg of [1, -1]) {
      // strand: x = xa + c*pitch + t, y = ya + t (sg>0) or yb - t (sg<0), clipped to the mouth
      const x0 = xa + c * pitch, t0 = Math.max(0, xa - x0), t1 = Math.min(yb - ya, xb - x0); if (t1 - t0 < 0.01) continue;
      const A = [x0 + t0, sg > 0 ? ya + t0 : yb - t0], B = [x0 + t1, sg > 0 ? ya + t1 : yb - t1];
      bar(P('matte'), [A[0], A[1], mz(A[0], A[1])], [B[0], B[1], mz(B[0], B[1])], 0.0045, 0.006, MESH, [0, 0, 1]);
    }
    // carbon bezel round the mouth (it also hides the stepped edge of the opening)
    for (let e = 0; e < 4; e++) { const a = mouth[e], b = mouth[(e + 1) % 4], o = 0.012; bar(P('carbon'), [a[0], a[1], a[2] + o], [b[0], b[1], b[2] + o], e % 2 ? 0.028 : 0.022, 0.02, W, [0, 0, 1]); }
    // a body-colour blade across the upper third of each intake
    { const y = lerp(iy0, iy1, 0.68), a = capPt(f, Q0 + 0.03, y, side, 0.01), b = capPt(f, Q1 - 0.03, y, side, 0.01); bar(P('paint'), a, b, 0.014, 0.05, W, [0, 0, 1]); }
    // splitter end fence and two strakes under the nose
    P('carbon').add(box(0.012, 0.09, 0.36), xf(side * 0.7, s.yb + 0.07, zF - 0.26), W);
    for (const x of [0.25, 0.45]) P('carbon').add(box(0.01, 0.05, 0.42), xf(side * x, s.yb + 0.005, zF - 0.2), W);
  }
  P('carbon').add(box(1.42, 0.018, 0.56), xf(0, s.yb + 0.03, zF - 0.24), W);                      // splitter
  // the emblem plate: recessed carbon in a polished frame on the nose lip, the shield on it
  { const ey0 = iy1 + 0.012, ey1 = f.yBelt - 0.012;
    k.capPatch(P('carbon'), 1, -0.05, 0.05, ey0, ey1, 2, 2, 0.003, W);
    if (hi) for (const [a, b] of [[[-0.055, ey0], [0.055, ey0]], [[0.055, ey0], [0.055, ey1]], [[0.055, ey1], [-0.055, ey1]], [[-0.055, ey1], [-0.055, ey0]]]) bar(P('metal'), [a[0], a[1], f.zAt(a[0], a[1]) + 0.008], [b[0], b[1], f.zAt(b[0], b[1]) + 0.008], 0.006, 0.006, CHROME, [0, 0, 1]);
    k.capPatch(P('badge'), 1, -0.035, 0.035, ey0 + 0.004, ey1 - 0.004, 1, 1, 0.006, W, SHIELD); }
  // the corner intakes: a deep black opening wrapping round each front corner under the lamp, mesh across it, a carbon
  // lip along its top edge and a body-colour fin standing in it
  if (lvl) for (const side of [1, -1]) {
    const c0 = 1.86, c1 = zF - 0.07, ra = (t) => jC0 + 0.4, rb = (t) => jC0 + lerp(NS * 0.72, NS * 0.5, t);
    k.patch(P('matte'), c0, c1, ra, rb, 6, 3, 0.003, BLACK, side);
    if (hi) for (let i = 1; i < 6; i++) k.patch(P('matte'), lerp(c0, c1, i / 6) - 0.003, lerp(c0, c1, i / 6) + 0.003, (t) => ra(t) + 0.2, (t) => rb(t) - 0.2, 1, 3, 0.006, MESH, side);
    k.ribbon(P('carbon'), k.linePts(c0, jC0 + NS * 0.74, c1, jC0 + NS * 0.52, 10, side), 0.012, 0.012, W);
    k.ribbon(P('paint'), k.linePts(lerp(c0, c1, 0.45), jC0 + 0.6, lerp(c0, c1, 0.6), jC0 + NS * 0.62, 6, side).map((q) => ({ p: q.p.clone().addScaledVector(q.n, 0.02), n: V3(0, 0, side > 0 ? 1 : 1) })), 0.01, 0, W);
  }

  // ---- flanks: carbon sills with an aero step, a floating blade across the deep intake behind the door ----
  { const z0 = k.zFA - k.Ra - 0.02, z1 = k.zRA + k.Ra + 0.02;
    for (const side of [1, -1]) {
      k.surf((z0 + z1) / 2, jC0 + 0.6, p, side);
      P('carbon').add(box(0.05, 0.05, z0 - z1), xf(side * (p.x - 0.02), s.yb + 0.055, (z0 + z1) / 2), [0.4, 0.4, 0.4]);
      P('carbon').add(box(0.07, 0.012, z0 - z1 - 0.1), xf(side * (p.x + 0.025), s.yb + 0.02, (z0 + z1) / 2), [0.35, 0.35, 0.35]);       // the step
      if (lvl) {
        const pts = []; const N = 10;
        for (let i = 0; i <= N; i++) {
          const z = lerp(0.3, -0.62, i / N), rr = jC0 + NS * 0.52; const pp = V3(), nn = V3(); k.surf(z, rr, pp, side); k.surfN(z, rr, nn, side);
          const u = Math.min(1, Math.max(0, (0.72 - z) / 1.22)), lift = 0.012 + 0.55 * 0.15 * u * u * (3 - 2 * u);   // (just inside the line the hollow was cut from) pp.addScaledVector(nn, lift); pts.push({ p: pp, n: nn });
        }
        k.ribbon(P('paint'), pts, 0.026, 0, W);
      }
    }
  }

  // ---- tail ----
  const RC = s.capHoles.rear, [cy0, cy1] = rowsIn(r, RC.y[0], RC.y[1]), tyT = r.yBelt - 0.03;
  const ly = tyT - 0.045, xo = r.xe(ly) - 0.03;
  // the light blade sits in a black channel under a body-colour brow; at each end it splits into a Y
  k.capPatch(P('trim'), -1, -xo, xo, ly - 0.03, ly + 0.024, 12, 2, 0.003, W);
  k.capPatch(P('lamp_tail'), -1, -xo + 0.12, xo - 0.12, ly - 0.009, ly + 0.009, 12, 1, 0.008, W);
  if (lvl) P('paint').add(box(xo * 2 + 0.04, 0.02, 0.035), xf(0, ly + 0.036, r.zAt(0, ly) + 0.0), W);
  for (const side of [1, -1]) {
    const xe = side * (xo - 0.12), zt = r.zAt(xe, ly) - 0.012;
    bar(P('lamp_tail'), [xe, ly, zt], [side * (xo - 0.005), ly + 0.02, zt], 0.016, 0.014, W);
    bar(P('lamp_tail'), [xe, ly, zt], [side * (xo - 0.005), ly - 0.026, zt], 0.016, 0.014, W);
    bar(P('lamp_brake'), [side * 0.2, ly - 0.016, zt], [xe, ly - 0.016, zt], 0.01, 0.012, W);   // the brake lamp under the blade
    { const zc = r.zAt(side * 0.11, ly) - 0.012; bar(P('lamp_rev'), [side * 0.04, ly - 0.016, zc], [side * 0.17, ly - 0.016, zc], 0.012, 0.012, [0.6, 0.6, 0.6]); }   // the reversing lamp, inboard of it
    k.capPatch(P('lamp_ind'), -1, ...sx(xo - 0.1, xo - 0.04, side), ly - 0.026, ly - 0.012, 1, 1, 0.006, W);
    anchors.tail.push([side * (xo - 0.1), ly, zR - 0.1]);
  }
  anchors.tailY = [cy0, tyT];
  // the corners are cut away: a mesh over an open cavity, the back of the rear tyre inside it
  for (const side of [1, -1]) {
    const qa = RC.q[0];
    if (!hi) { k.capPatch(P('matte'), -1, ...sx(qa * r.xe(cy1), r.xe(cy1) - 0.01, side), cy0, cy1, 4, 2, 0.003, BLACK); continue; }
    const xi = qa * r.xe(cy1) - 0.01, xw = W2 - 0.04, zb = k.zRA - k.Ra * 0.7, zc = zR + 0.02;
    const d = P('matte'), C = (x, y, z) => [side * x, y, z];
    quad2(d, [C(xi, cy0, zc), C(xi, cy1, zc), C(xi, cy1, zb), C(xi, cy0, zb)], DUCT);             // inner wall
    quad2(d, [C(xw, cy0, zc), C(xw, cy1 + 0.04, zc), C(xw, cy1 + 0.04, zb), C(xw, cy0, zb)], DUCT);   // outer wall
    quad2(d, [C(xi, cy1, zc), C(xw, cy1 + 0.04, zc), C(xw, cy1 + 0.04, zb), C(xi, cy1, zb)], [0.03, 0.03, 0.033]);   // roof
    quad2(d, [C(xi, cy0, zc), C(xw, cy0, zc), C(xw, cy0, zb), C(xi, cy0, zb)], [0.03, 0.03, 0.033]);   // floor
    const xa = xi + 0.004, xb = r.xe((cy0 + cy1) / 2) - 0.01, pitch = 0.032;
    for (let c = -Math.ceil((cy1 - cy0) / pitch); c < Math.ceil((xb - xa) / pitch); c++) for (const sg of [1, -1]) {
      const x0 = xa + c * pitch, t0 = Math.max(0, xa - x0), t1 = Math.min(cy1 - cy0, xb - x0); if (t1 - t0 < 0.01) continue;
      const A = [x0 + t0, sg > 0 ? cy0 + t0 : cy1 - t0], B = [x0 + t1, sg > 0 ? cy0 + t1 : cy1 - t1];
      bar(P('matte'), [side * A[0], A[1], r.zAt(side * A[0], A[1]) + 0.012], [side * B[0], B[1], r.zAt(side * B[0], B[1]) + 0.012], 0.0045, 0.006, MESH, [0, 0, 1]);
    }
    for (const [a, b] of [[[xi, cy0], [xi, cy1]], [[xi, cy1], [xb + 0.01, cy1]], [[xi, cy0], [xb + 0.01, cy0]]]) bar(P('carbon'), [side * a[0], a[1], r.zAt(side * a[0], a[1]) - 0.008], [side * b[0], b[1], r.zAt(side * b[0], b[1]) - 0.008], 0.024, 0.02, W, [0, 0, 1]);
  }
  // the centre: the number plate in a black panel, a carbon-framed pair of exhausts under it
  const py = ly - 0.13, ex0 = cy0 + 0.02, ex1 = py - 0.1, ey = (ex0 + ex1) / 2, exw = 0.3;
  k.capPatch(P('trim'), -1, -0.42, 0.42, ex1 + 0.012, ly - 0.034, 8, 2, 0.003, W);
  k.capPatch(P('plate_r'), -1, -0.152, 0.152, py - 0.076, py + 0.076, 2, 1, 0.012, W, [0, 0, 1, 1]);
  k.capPatch(P('lamp_plate'), -1, -0.11, 0.11, py + 0.082, py + 0.094, 2, 1, 0.013, W);
  k.capPatch(P('matte'), -1, -exw, exw, ex0, ex1, 6, 2, 0.003, BLACK);
  { const zc = r.zAt(0, ey) - 0.02;
    for (const [a, b, w] of [[[-exw, ex1], [exw, ex1], 0.03], [[-exw, ex0], [exw, ex0], 0.03], [[-exw, ex0], [-exw, ex1], 0.034], [[exw, ex0], [exw, ex1], 0.034]]) bar(P('carbon'), [a[0], a[1], zc], [b[0], b[1], zc], w, 0.06, W, [0, 0, 1]);
    for (const side of [1, -1]) {
      const x = side * 0.13, rr = Math.min(0.085, (ex1 - ex0) / 2 - 0.022);
      P('metal').add(cyl(rr + 0.008, rr + 0.012, 0.05, 6, 1, true), xf(x, ey, zc + 0.0, Math.PI / 2, 0, 0), [0.25, 0.25, 0.27]);   // hexagonal tip
      P('metal').add(cyl(rr - 0.004, rr - 0.004, 0.2, 22, 1, true), xf(x, ey, zc + 0.08, Math.PI / 2, 0, 0), CHROME);
      P('hot').add(cyl(rr - 0.012, rr - 0.012, 0.21, 18, 1, true), xf(x, ey, zc + 0.08, Math.PI / 2, 0, 0, -1, 1, 1), [0.5, 0.5, 0.5]);
      P('matte').add(new THREE.CircleGeometry(rr - 0.012, 16), xf(x, ey, zc + 0.17, 0, Math.PI, 0), [0.004, 0.004, 0.004]);
    }
  }
  // the diffuser: a ramp under the tail, carbon fins standing out of it, a body-colour frame, the rain light in the middle
  { const dz0 = zR + 0.62, dz1 = zR - 0.03, dy0 = s.yb + 0.01, dy1 = cy0 - 0.005, dw = 0.78;
    P('matte').add(box(dw * 2, 0.012, Math.hypot(dz0 - dz1, dy1 - dy0)), xf(0, (dy0 + dy1) / 2, (dz0 + dz1) / 2, -Math.atan2(dy1 - dy0, dz0 - dz1), 0, 0), [0.02, 0.02, 0.022]);
    if (lvl) for (let i = 0; i < 7; i++) { const x = -0.66 + i * 0.22; if (Math.abs(x) < 0.05) continue; P('carbon').add(slab([[dz0, dy0], [dz1, dy1 - 0.01], [dz1 - 0.01, dy0 - 0.03], [dz0 - 0.1, dy0 - 0.03]], 0.014), SIDE(x - 0.007), W); }
    P('paint').add(box(dw * 2 + 0.06, 0.03, 0.06), xf(0, dy1 + 0.01, dz1 + 0.01), W);
    for (const side of [1, -1]) P('paint').add(box(0.04, dy1 - dy0 + 0.02, 0.07), xf(side * (dw + 0.01), (dy0 + dy1) / 2, dz1 + 0.02), W);
    P('lamp_brake').add(box(0.05, 0.06, 0.012), xf(0, (dy0 + dy1) / 2 - 0.01, dz1 - 0.005), W);   // rain light
  }

  // ---- the wing: a carbon inverted aerofoil across the tail on two carbon swan-neck mounts, with carbon end plates ----
  const wz = zR + 0.17, wy = s.H + 0.09, span = W2 * 1.86, deckY = k.belt(wz + 0.33);
  const foil = [[0.19, 0.012], [0.12, 0.03], [0, 0.034], [-0.12, 0.022], [-0.19, 0.002], [-0.195, 0.03], [-0.2, 0.03], [-0.2, -0.012], [-0.1, -0.022], [0.05, -0.02], [0.17, -0.004]].map(([z, y]) => [wz + z, wy + y]);
  Wg('carbon').add(slab(foil, span), SIDE(-span / 2), W);
  for (const side of [1, -1]) {
    const plate = [[0.25, 0.05], [-0.24, 0.075], [-0.26, -0.13], [0.02, -0.13], [0.25, -0.03]].map(([z, y]) => [wz + z, wy + y]);
    Wg('carbon').add(slab(plate, 0.016), SIDE(side * span / 2 - 0.008), W);
    Wg('paint').add(slab([[0.22, 0.042], [-0.22, 0.066], [-0.22, 0.05], [0.22, 0.026]].map(([z, y]) => [wz + z, wy + y]), 0.004), SIDE(side * (span / 2 + 0.008) - 0.002), W);   // body-colour stripe
    // swan neck: up from the deck ahead of the wing, over its leading edge and down onto its top face
    const neck = [[0.3, -9], [0.36, -9], [0.34, 0.0], [0.27, 0.085], [0.0, 0.1], [-0.08, 0.075], [-0.08, 0.034], [0.0, 0.05], [0.22, 0.05], [0.27, -0.02]].map(([z, y]) => [wz + z, Math.max(deckY - 0.02, wy + y)]);
    Wg('carbon').add(slab(neck, 0.03), SIDE(side * 0.72 - 0.015), W);
  }
  anchors.wing = [0, wy, wz];

  // ---- engine bay (every level of detail gets the bay floor, the block and the cam covers, so the far car is not hollow) ----
  const zb = zBp - 0.34, [, B1] = s.bay, ez = -1.3, y0 = 0.36, bw = 0.6;
  { const m = P('matte'), id = [[-bw - 0.06, B1 - 0.02], [-bw - 0.06, zb], [bw + 0.06, zb], [bw + 0.06, B1 - 0.02]].map(([x, z]) => m.v(x, y0, z, 0, 1, 0, [0.02, 0.02, 0.022])); m.quad(id[0], id[1], id[2], id[3]); }
  // (the engine is modelled low and then lifted LIFT, so that it stands proud of the deck and shows from behind)
  const LIFT = 0.09, L0 = hi ? 0 : LIFT;
  E('metal').add(box(0.46, 0.24, 0.74), xf(0, y0 + 0.12 + L0, ez), [0.2, 0.2, 0.22]);
  for (const sd of [1, -1]) E('paint').add(box(0.19, 0.085, 0.74), xf(sd * 0.2, 0.665 + L0, ez, 0, 0, -sd * 0.52), W);
  E('carbon').add(box(0.16, 0.05, 0.66), xf(0, 0.79 + L0, ez), W);                                                        // carbon intake spine
  for (const sd of [1, -1]) P('carbon').add(box(0.02, 0.46, B1 - zb), xf(sd * (bw + 0.05), y0 + 0.23, (zb + B1) / 2, 0, 0, 0), W);   // carbon bay walls

  // staggered wheels, pulled in to fill the arches of the pinched body
  const wf = { ...s, ...s.wheelF }, wr = { ...s, ...s.wheelR };
  // (the tyres fill their arches as on a modern supercar, the outer face 3 cm (front)
  // and 2 cm (rear) inside the flared arch lip. Until then they sat 9 to 12 cm in from the body's widest, which measured
  // 21 and 13 cm inside the lips: from above and from the quarters the wheels could not be seen.)
  const txF = W2 + (s.flareF ?? 0.02) - wf.tw / 2 - 0.03, txR = W2 + (s.flareR ?? 0.02) - wr.tw / 2 - 0.02;
  anchors.wheels = [{ x: txF, z: k.zFA, front: true, r: wf.wr }, { x: -txF, z: k.zFA, front: true, r: wf.wr }, { x: txR, z: k.zRA, front: false, r: wr.wr }, { x: -txR, z: k.zRA, front: false, r: wr.wr }];
  Object.assign(anchors, { zF, zR, W2, zBp, beltY: k.belt(zBp) });
  const fy = s.yb + 0.05, zs = zBp + 0.14;
  anchors.seat = [0.37, fy + 0.74, zs - 0.12];
  {
    const zh = zBp + 0.17; k.surf(zh, k.rowAtY(zh, k.belt(zh) - 0.19), p, 1); const handle = [p.x + 0.02, p.y, p.z];
    k.surf(zD0, k.rowAtY(zD0, k.belt(zD0) - 0.14), p, 1);
    anchors.door = { hinge: 'up', zHinge: zD0, zRear: zBp, xHinge: p.x - 0.04, yHinge: p.y, handle, pull: [handle[0] - k.doorT - 0.06, handle[1] - 0.1, handle[2] + 0.22], len: zD0 - zBp };
  }
  const out = { parts, wheel: superWheel(s, lvl, s.wheelF), wheelR: superWheel(s, lvl, s.wheelR), anchors, spec: s, hi, lvl };
  if (!hi) { trimToCarbon(parts); return out; }
  out.extras = [{ name: 'engine', pivot: [0, 0, 0], parts: eng }, { name: 'wing', pivot: [0, wy, wz], parts: wing }];

  // ---- the rest of the engine (full detail) ----------------------------------------------------------------------------
  for (const sd of [1, -1]) {
    const head = xf(sd * 0.2, 0.665, ez, 0, 0, -sd * 0.52);
    E('metal').add(box(0.03, 0.006, 0.7), head.clone().multiply(xf(sd * 0.07, 0.045, 0)), CHROME);
    E('badge').add(uvPlane(0.24, 0.07, SCRIPT), head.clone().multiply(xf(-sd * 0.02, 0.0435, -0.18, -Math.PI / 2, 0, 0)), W);   // the Furia script
    E('badge').add(uvPlane(0.1, 0.045, V12), head.clone().multiply(xf(-sd * 0.02, 0.0435, 0.16, -Math.PI / 2, 0, 0)), W);
    for (let q = 0; q < 6; q++) {
      const zc = ez - 0.3 + q * 0.12;
      E('trim').add(box(0.05, 0.034, 0.06), head.clone().multiply(xf(sd * 0.05, 0.058, zc - ez)), W);                                       // coil pack
      E('metal').add(cyl(0.01, 0.01, 0.012, 6), head.clone().multiply(xf(sd * 0.05, 0.08, zc - ez)), GOLD);
      // an individual throttle body rising out of the vee to a polished trumpet
      E('metal').add(pipe([[sd * 0.15, 0.7, zc], [sd * 0.12, 0.78, zc], [sd * 0.105, 0.86, zc]], 0.021, 5, 10), new THREE.Matrix4(), ALLOY);
      E('metal').add(cyl(0.036, 0.022, 0.07, 16, 1, true), xf(sd * 0.1, 0.9, zc, 0, 0, sd * 0.25), CHROME);
      E('metal').add(new THREE.TorusGeometry(0.036, 0.006, 6, 16), xf(sd * 0.091, 0.934, zc, Math.PI / 2, 0, sd * 0.25), CHROME);
      E('matte').add(new THREE.CircleGeometry(0.02, 12), xf(sd * 0.103, 0.89, zc, -Math.PI / 2, 0, sd * 0.25), [0.01, 0.01, 0.01]);
      E('hot').add(pipe([[sd * 0.3, 0.62, zc], [sd * 0.39, 0.635, zc - 0.02], [sd * 0.465, 0.57, zc - 0.07], [sd * 0.47, 0.5, zc - 0.16]], 0.018, 7, 6), new THREE.Matrix4(), W);   // header primary
    }
    E('hot').add(pipe([[sd * 0.47, 0.5, ez + 0.14], [sd * 0.47, 0.5, -1.72], [sd * 0.4, 0.5, -1.93], [sd * 0.2, ey - LIFT, -2.05], [sd * 0.13, ey - LIFT, zR + 0.2], [sd * 0.13, ey - LIFT, zR + 0.05]], 0.04, 18, 8), new THREE.Matrix4(), W);
    // the fuel rail along each bank and braided lines from it to the bulkhead, with blue and red fittings
    E('metal').add(cyl(0.012, 0.012, 0.66, 8), xf(sd * 0.155, 0.77, ez, Math.PI / 2, 0, 0), [0.75, 0.2, 0.16]);
    E('metal').add(pipe([[sd * 0.155, 0.77, ez + 0.33], [sd * 0.2, 0.82, ez + 0.42], [sd * 0.33, 0.8, ez + 0.5], [sd * 0.45, 0.7, zb + 0.015]], 0.009, 14, 6), new THREE.Matrix4(), BRAID);
    E('metal').add(pipe([[sd * 0.3, 0.7, ez - 0.36], [sd * 0.36, 0.78, ez - 0.2], [sd * 0.38, 0.8, ez + 0.2], [sd * 0.52, 0.66, zb + 0.015]], 0.008, 16, 6), new THREE.Matrix4(), BRAID);
    for (const [x, y, z, c] of [[0.155, 0.77, ez + 0.33, BLUEA], [0.45, 0.7, zb + 0.02, [0.75, 0.08, 0.06]], [0.52, 0.66, zb + 0.02, BLUEA], [0.3, 0.7, ez - 0.36, [0.75, 0.08, 0.06]]]) E('metal').add(cyl(0.016, 0.016, 0.03, 6), xf(sd * x, y, z, Math.PI / 2, 0, 0), c);
    // gold heat shielding on the bay walls, a brace from each rear corner to the bulkhead
    P('metal').add(box(0.006, 0.3, 0.95), xf(sd * (bw + 0.036), y0 + 0.2, ez - 0.12), GOLD);
    P('carbon').add(pipe([[sd * (bw - 0.02), 0.85, B1 + 0.02], [sd * 0.34, 0.91, ez], [sd * 0.1, 0.93, zb - 0.03]], 0.016, 6, 7), new THREE.Matrix4(), W);
    // on the gearbox: a pushrod rocker each side driving a damper laid across the car, a red spring round it
    const rk = xf(sd * 0.3, 0.72, -1.86, 0, 0, sd * 0.4);
    P('metal').add(slab([[-0.05, -0.03], [0.05, -0.03], [0.0, 0.06]], 0.03), rk.clone().multiply(new THREE.Matrix4().makeBasis(V3(1, 0, 0), V3(0, 1, 0), V3(0, 0, 1)).setPosition(0, 0, -0.015)), [0.75, 0.2, 0.16]);
    P('metal').add(pipe([[sd * 0.3, 0.7, -1.86], [sd * 0.55, 0.45, -1.62], [sd * 0.78, 0.26, -1.4]], 0.011, 6, 6), new THREE.Matrix4(), ALLOY);     // pushrod down to the upright
    P('metal').add(cyl(0.026, 0.026, 0.24, 12), xf(sd * 0.15, 0.72, -1.86, 0, 0, Math.PI / 2), [0.14, 0.14, 0.15]);
    for (let q = 0; q < 6; q++) P('paint').add(new THREE.TorusGeometry(0.038, 0.008, 6, 14), xf(sd * (0.06 + q * 0.03), 0.72, -1.86, 0, Math.PI / 2, 0), [1.4, 1.1, 1.1]);
    P('metal').add(cyl(0.02, 0.02, 0.1, 10), xf(sd * 0.26, 0.72, -1.86, 0, 0, Math.PI / 2), GOLD);
    // the upper wishbone it works against
    P('metal').add(pipe([[sd * 0.35, 0.5, -1.2], [sd * 0.8, 0.5, -1.37], [sd * 0.35, 0.5, -1.6]], 0.014, 8, 6), new THREE.Matrix4(), [0.2, 0.2, 0.21]);
  }
  // the gearbox: a finned cast case behind the engine, under the rockers
  E('metal').add(box(0.36, 0.24, 0.42), xf(0, y0 + 0.13, -1.86), [0.36, 0.36, 0.38]);
  for (let q = 0; q < 6; q++) E('metal').add(box(0.38, 0.012, 0.012), xf(0, y0 + 0.04 + q * 0.035, -2.08), [0.3, 0.3, 0.32]);
  P('metal').add(box(bw * 2 + 0.1, 0.34, 0.006), xf(0, y0 + 0.19, zb - 0.012), GOLD);                                                       // foil on the bulkhead
  E('badge').add(uvPlane(0.24, 0.06, WORD), xf(0, 0.817, ez + 0.1, -Math.PI / 2, 0, Math.PI), W);
  P('glow').add(box(0.012, 0.012, 0.9), xf(bw + 0.03, 0.8, ez - 0.1), [1, 0.5, 0.3]); P('glow').add(box(0.012, 0.012, 0.9), xf(-bw - 0.03, 0.8, ez - 0.1), [1, 0.5, 0.3]);   // bay light strips

  for (const g of eng.map.values()) for (let i = 1; i < g.p.length; i += 3) g.p[i] += LIFT;

  // ---- rear of the cabin: an upright window behind the seats, a black roof edge above it ----
  { const zq = s.bay[0] - 0.012, g = P('glass'); k.surf(zq, jTop + 2, p, 1); const xw = p.x, yt = k.centre(zq) - 0.03, yq = k.belt(zq) - 0.04;
    for (const d of [1, -1]) { const id = [[-xw, yq], [xw, yq], [xw * 0.9, yt], [-xw * 0.9, yt]].map(([x, y]) => g.v(x, y, zq, 0, 0, -d, W)); if (d > 0) g.quad(id[0], id[3], id[2], id[1]); else g.quad(id[0], id[1], id[2], id[3]); }
    P('trim').add(box(xw * 2 + 0.06, 0.03, 0.07), xf(0, yt + 0.02, zq + 0.02), W); P('trim').add(box(xw * 2 + 0.2, 0.05, 0.03), xf(0, yq - 0.02, zq), W);
  }

  // ---- lines, mirrors, handles, wiper, vents ------------------------------------------------------------------------------
  const LINE = [0.004, 0.004, 0.005], matte = P('matte');
  for (const side of [1, -1]) {
    const dp = side > 0 ? 'dL:' : 'dR:';
    k.ribbon(P(dp + 'matte'), k.linePts(zBp, 5.6, zD0, 5.6, 30, side), 0.006, 0.0015, LINE);                         // door bottom
    k.ribbon(matte, k.linePts(s.cowlZ + 0.09, jTop + 3, 1.92, jTop + 3, 18, side), 0.0055, 0.0015, LINE);            // front lid
    k.ribbon(P(dp + 'trim'), k.linePts(zBp, jBelt + 0.1, zD0, jBelt + 0.1, 18, side), 0.01, 0.004, W);
    k.ribbon(P(dp + 'trim'), k.linePts(zBp, jRail - 0.08, zD0 - 0.1, jRail - 0.08, 18, side), 0.011, 0.004, W);
    // flush handle under the shoulder, armrest and release inside the door
    const zh = zBp + 0.17, rh = k.rowAtY(zh, k.belt(zh) - 0.19); k.surf(zh, rh, p, side); k.surfN(zh, rh, n, side);
    P(dp + 'matte').add(box(0.008, 0.034, 0.17), xf(p.x - n.x * 0.001, p.y, p.z), LINE);
    P(dp + 'metal').add(box(0.01, 0.014, 0.14), xf(p.x + n.x * 0.003, p.y + 0.004, p.z), CHROME);
    k.surf(zh + 0.3, k.rowAtY(zh + 0.3, k.belt(zh) - 0.36), n, side); const xi = (side > 0 ? Math.min(p.x, n.x) : Math.max(p.x, n.x)) - side * (k.doorT + 0.035);
    P(dp + 'matte').add(box(0.055, 0.05, 0.5), xf(xi, p.y - 0.12, p.z + 0.26), TAN_D);
    P(dp + 'metal').add(box(0.012, 0.022, 0.09), xf(xi - side * 0.006, p.y + 0.05, p.z + 0.3), CHROME);
    // mirror: a wedge housing on a blade stalk, on the door
    const zm = zD0 - 0.1; k.surf(zm, jBelt + 0.5, p, side);
    const mx = p.x + side * 0.19, my = p.y + 0.07;
    P(dp + 'trim').add(box(0.2, 0.014, 0.045), xf(p.x + side * 0.08, p.y + 0.035, zm, 0, 0, side * 0.36), W);
    { const g = box(0.15, 0.062, 0.085), q = g.attributes.position;   // a wedge: the housing tapers to a thin leading edge
      for (let i = 0; i < q.count; i++) if (q.getZ(i) > 0) { q.setY(i, q.getY(i) * 0.3 - 0.008); q.setX(i, q.getX(i) * 0.7); }
      g.computeVertexNormals(); P(dp + 'paint').add(g, xf(mx, my, zm + 0.008, 0, side * 0.2, 0), W); }
    P(dp + 'metal').add(box(0.13, 0.046, 0.004), xf(mx, my, zm - 0.037, 0, side * 0.2, 0), [0.22, 0.23, 0.25]);
    P(dp + 'trim').add(box(0.14, 0.056, 0.006), xf(mx, my, zm - 0.033, 0, side * 0.2, 0), W);
  }
  // black band round the windscreen (so the glass reads as glass in daylight) and a single wiper
  for (const side of [1, -1]) k.ribbon(P('trim'), k.linePts(s.cowlZ - 0.02, jTop + 0.35, s.wsTopZ + 0.02, jTop + 0.35, 16, side), 0.028, 0.003, W);
  for (const [z, hw] of [[s.wsTopZ + 0.045, 0.04], [s.cowlZ - 0.05, 0.045]]) for (const side of [1, -1]) k.ribbon(P('trim'), k.linePts(z, jTop + 0.3, z, k.NR - 1, 10, side), hw, 0.003, W);
  P('trim').add(box(0.6, 0.012, 0.018), xf(0.05, k.centre(s.cowlZ - 0.1) + 0.012, s.cowlZ - 0.1, 0, 0, 0.02), W);
  Wg('lamp_brake').add(box(0.34, 0.01, 0.012), xf(0, wy + 0.012, wz - 0.202), W);                                       // third brake light in the wing's trailing edge

  // ---- cabin -------------------------------------------------------------------------------------------------------------
  const wx = W2 - 0.2, by = k.belt(s.cowlZ), zf = s.cowlZ + 0.2, cz = 0.72;
  const quad = (pts, nn, col) => { const id = pts.map((q) => matte.v(q[0], q[1], q[2], nn[0], nn[1], nn[2], col)); matte.quad(id[0], id[1], id[2], id[3]); };
  quad([[-wx, fy, zb], [-wx, fy, zf], [wx, fy, zf], [wx, fy, zb]], [0, 1, 0], CARPET);
  quad([[-wx, fy, zf], [-wx, by + 0.02, zf], [wx, by + 0.02, zf], [wx, fy, zf]], [0, 0, -1], DASH);
  quad([[wx, fy, zb], [wx, k.belt(zb) + 0.02, zb], [-wx, k.belt(zb) + 0.02, zb], [-wx, fy, zb]], [0, 0, 1], TAN_D);     // rear bulkhead
  matte.add(box(wx * 2, 0.12, 0.6), xf(0, by - 0.1, cz + 0.05, 0.2, 0, 0), DASH);                                       // deep dash under the screen
  matte.add(caps(0.05, wx * 2 - 0.2, 8), xf(0, by - 0.07, cz - 0.22, 0, 0, Math.PI / 2), TAN_D);                        // padded leading edge
  matte.add(cyl(0.2, 0.2, 0.2, 14, 1, false, 0, Math.PI), xf(0.37, by - 0.07, cz - 0.2, 0, Math.PI / 2, Math.PI / 2, 1, 1, 0.5), DASH);   // binnacle hood
  P('glow').add(new THREE.PlaneGeometry(0.26, 0.075), xf(0.37, by - 0.06, cz - 0.305, 0.15, Math.PI, 0), [0.95, 0.5, 0.25]);
  P('glow').add(new THREE.PlaneGeometry(0.17, 0.2), xf(0, by - 0.16, cz - 0.3, 0.5, Math.PI, 0), [0.6, 0.8, 1]);
  // the steering wheel is its own group (extra 'steer', turned by a driven car about its column: anchors.steer)
  const wh = xf(0.37, by - 0.1, cz - 0.42, -0.34, 0, 0), WHL = [0.05, 0.05, 0.052], steer = new Parts();
  steer.get('matte').add(new THREE.TorusGeometry(0.16, 0.017, 8, 28), wh, WHL);
  for (const a of [0, 2.3, -2.3]) steer.get('matte').add(box(0.026, 0.15, 0.02), wh.clone().multiply(xf(0, 0, 0, 0, 0, a)).multiply(xf(0, 0.08, 0)), WHL);
  steer.get('metal').add(cyl(0.035, 0.035, 0.014, 14), wh.clone().multiply(xf(0, 0, -0.012, Math.PI / 2, 0, 0)), CHROME);
  out.extras.push({ name: 'steer', pivot: [0.37, by - 0.1, cz - 0.42], parts: steer });
  anchors.steer = [0.37, by - 0.1, cz - 0.42, 0.34];
  matte.add(cyl(0.026, 0.03, 0.22, 8), xf(0.37, by - 0.12, cz - 0.31, 1.2, 0, 0), DASH);
  matte.add(box(0.2, 0.2, zf - zb - 0.5), xf(0, fy + 0.1, (zb + zf - 0.5) / 2), DASH);                                  // centre spine
  matte.add(box(0.15, 0.012, 0.5), xf(0, fy + 0.205, zs + 0.2), TAN_D);
  P('metal').add(box(0.06, 0.03, 0.1), xf(0, fy + 0.225, zs + 0.34), CHROME);
  P('lamp_brake').add(box(0.03, 0.014, 0.03), xf(0, fy + 0.222, zs + 0.2), [0.3, 0.3, 0.3]);                            // start button
  const seat = (x) => {
    matte.add(box(0.34, 0.1, 0.46), xf(x, fy + 0.1, zs + 0.07, -0.1, 0, 0), TAN);
    matte.add(box(0.18, 0.012, 0.4), xf(x, fy + 0.156, zs + 0.07, -0.1, 0, 0), REDL);
    const back = xf(x, fy + 0.46, zs - 0.27, -0.33, 0, 0);
    matte.add(box(0.34, 0.62, 0.07), back, TAN);
    matte.add(box(0.17, 0.5, 0.012), back.clone().multiply(xf(0, 0, 0.04)), REDL);
    P('trim').add(box(0.42, 0.7, 0.02), back.clone().multiply(xf(0, 0.02, -0.045)), W);                                 // carbon shell
    matte.add(caps(0.075, 0.1, 10), back.clone().multiply(xf(0, 0.39, 0.01, 0, 0, Math.PI / 2)), TAN);                  // headrest
    for (const sd of [1, -1]) {
      matte.add(caps(0.052, 0.4, 8), xf(x + sd * 0.19, fy + 0.15, zs + 0.06, Math.PI / 2 - 0.1, 0, 0), TAN_D);         // cushion bolster
      matte.add(caps(0.055, 0.46, 8), back.clone().multiply(xf(sd * 0.19, -0.03, 0.035)), TAN_D);                      // back bolster
    }
  };
  seat(0.37); seat(-0.37);
  trimToCarbon(parts, eng, wing);
  return out;
}
