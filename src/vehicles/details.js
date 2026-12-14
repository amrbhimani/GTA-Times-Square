// Everything that sits on the body shell: lamps, fascia, shut-lines, mirrors, handles, wipers,
// interior, police and taxi equipment, and the wheels. buildCar() assembles one car type at one
// level of detail and returns its geometry parts.
import * as THREE from 'three';
import { buildBody, Geo, Parts, xf, lerp, clamp } from './body.js';

const W = [1, 1, 1];
const DARK = [0.03, 0.03, 0.032], RUBBER = [0.028, 0.028, 0.03], CHROME = [0.84, 0.85, 0.87], ALLOY = [0.6, 0.61, 0.63], STEEL = [0.035, 0.035, 0.04];
// (the cabin is seen through tinted glass, so its tones are lighter than real trim to survive the tint)
const SEAT = [0.2, 0.165, 0.13], DASH = [0.045, 0.045, 0.05], DISC = [0.34, 0.33, 0.32];
// cloth seats in two greys (bolsters darker than the centre panels), a light headliner (as in most cars: it gives the cabin
// its shape when seen through the glass), a soft-touch dash top darker than its lower half
const FAB = [0.075, 0.072, 0.07], FAB_IN = [0.13, 0.125, 0.118], FAB_D = [0.05, 0.048, 0.047], HEADL = [0.3, 0.29, 0.27];
const DASH_T = [0.028, 0.028, 0.03], RIM = [0.032, 0.032, 0.034], CAST = [0.09, 0.09, 0.095];
// the steering wheel's column rake (radians back from upright) and the rim radius: a typical saloon wheel (design choice)
export const STEER_RAKE = 0.42, STEER_R = 0.185;
const box = (w, h, d) => new THREE.BoxGeometry(w, h, d);
const cyl = (r0, r1, h, seg = 16) => new THREE.CylinderGeometry(r0, r1, h, seg);

// Decal atlas regions [u0, v0, u1, v1] (see materials.js makeDecalTexture)
export const DECAL = { police: [0, 0.5, 1, 1], city: [0, 0.25, 0.62, 0.5], unit: [0.62, 0.25, 1, 0.5], cab: [0, 0, 0.62, 0.25], taxi: [0.62, 0, 1, 0.25] };

// ---- wheels: axis along X, outer face toward +X, centred on the origin ---------------------------
export function buildWheel(s, lvl) {
  const hi = lvl === 2;
  const tyre = new Geo(), rim = new Geo();
  const R = s.wr, tw = s.tw, Rr = R * (s.rimK || (s.rim === 'alloy' ? 0.66 : 0.6)), sw = R - Rr, h = tw / 2;
  const seg = [10, 24, 80][lvl];
  // tyre section (radius, axial): bead, bulged sidewall, shoulder, grooved tread, and back
  const prof = [];
  const side = (sg) => [[Rr - 0.004, sg * (h - 0.022)], [Rr + 0.012, sg * (h - 0.004)], [Rr + sw * 0.2, sg * (h + 0.001)], [Rr + sw * 0.24, sg * (h + 0.006)], [Rr + sw * 0.34, sg * (h + 0.007)], [Rr + sw * 0.38, sg * (h + 0.004)], [Rr + sw * 0.62, sg * (h + 0.005)], [R - 0.022, sg * (h - 0.003)], [R - 0.006, sg * (h - 0.018)]];
  const a = lvl ? side(-1) : [[Rr, -h + 0.01], [R - 0.02, -h]]; for (const p of a) prof.push(p);
  if (hi) {
    const ng = 4, tread = (h - 0.03) * 2;
    for (let g = 0; g <= ng; g++) {
      const x0 = -(h - 0.03) + (tread * g) / ng - 0.004, x1 = x0 + 0.008;
      if (g > 0 && g < ng) { prof.push([R, x0 - 0.0005], [R - 0.007, x0 + 0.001], [R - 0.007, x1 - 0.001], [R, x1 + 0.0005]); }
      else prof.push([R, clamp(x0 + 0.004, -(h - 0.03), h - 0.03)]);
    }
  } else { prof.push([R, -(h - 0.03)], [R, h - 0.03]); }
  const b = lvl ? side(1).reverse() : [[R - 0.02, h], [Rr, h - 0.01]]; for (const p of b) prof.push(p);
  // LatheGeometry spins (x=radius, y=axis) about Y; rotate so the axis is X.
  const lathe = (pts, sg = seg) => new THREE.LatheGeometry(pts.map(([r, x]) => new THREE.Vector2(r, x)), sg);
  const toX = xf(0, 0, 0, 0, 0, -Math.PI / 2);
  tyre.add(lathe(prof), toX, RUBBER);
  if (hi) { // shoulder tread blocks: notch every other step round the edge of the tread
    const P = tyre.p, blocks = seg / 2;
    for (let i = 0; i < tyre.count; i++) {
      const x = P[i * 3], y = P[i * 3 + 1], z = P[i * 3 + 2], r = Math.hypot(y, z);
      if (r < R - 0.01 || Math.abs(x) < h - 0.07) continue;
      const a = Math.atan2(z, y) / (Math.PI * 2) * blocks + (x > 0 ? 0.5 : 0), fr = a - Math.floor(a);
      if (fr < 0.3 || fr > 0.95) { const k = (r - 0.008) / r; P[i * 3 + 1] = y * k; P[i * 3 + 2] = z * k; }
    }
  }
  // rim barrel with outer lip
  const steel = s.rim !== 'alloy';
  const rc = steel ? (s.rim === 'steel' ? STEEL : [0.5, 0.51, 0.53]) : ALLOY;
  const face = h - 0.035; // axial position of the wheel face
  rim.add(lathe([[Rr - 0.004, h - 0.02], [Rr + 0.002, h - 0.012], [Rr - 0.012, h - 0.03], [Rr - 0.02, face - 0.01], [Rr - 0.03, -h + 0.03], [Rr - 0.004, -h + 0.02]]), toX, rc);
  // dark back plate so the wheel is not see-through, and the brake disc in front of it
  tyre.add(new THREE.CircleGeometry(Rr - 0.02, [8, 14, 24][lvl]), xf(-0.02, 0, 0, 0, Math.PI / 2, 0), [0.012, 0.012, 0.013]);
  rim.add(new THREE.TorusGeometry(Rr - 0.003, 0.0065, 6, [8, 20, 48][lvl]), xf(h - 0.017, 0, 0, 0, Math.PI / 2, 0), steel ? rc : [0.78, 0.79, 0.81]);
  let fixed = null;
  if (hi) {
    rim.add(cyl(Rr * 0.8, Rr * 0.8, 0.024, 28), xf(face - 0.075, 0, 0, 0, 0, -Math.PI / 2), DISC);
    rim.add(cyl(Rr * 0.34, Rr * 0.36, 0.05, 20), xf(face - 0.06, 0, 0, 0, 0, -Math.PI / 2), [0.2, 0.2, 0.21]);
    // the disc's friction ring (bright, machined) round a darker hat, and a cast-iron caliper gripping its rear edge: it
    // steers with the wheel but does not spin (the exporter's 'caliper' part, src/vehicles/vehicle.js 'fixed')
    rim.add(new THREE.RingGeometry(Rr * 0.48, Rr * 0.79, 28), xf(face - 0.062, 0, 0, 0, Math.PI / 2, 0), [0.52, 0.51, 0.5]);
    fixed = new Geo();
    const rc = Rr * 0.66;
    for (const da of [-0.22, 0, 0.22]) fixed.add(box(0.05, 0.07, 0.075), new THREE.Matrix4().makeRotationX(Math.PI * 0.3 + da).multiply(xf(face - 0.072, rc, 0)), CAST);
    fixed.add(box(0.022, 0.05, 0.2), new THREE.Matrix4().makeRotationX(Math.PI * 0.3).multiply(xf(face - 0.04, rc - 0.01, 0)), CAST);
  }
  if (!steel) {
    const n = s.spokes, twin = n >= 10;
    for (let k = 0; k < n; k++) {
      const ang = (k / n) * Math.PI * 2 + (twin ? (k % 2 ? 0.1 : -0.1) : 0);
      const len = Rr - 0.045, g = box(0.022, len, twin ? 0.026 : 0.05);
      // taper the spoke toward the rim
      const p = g.attributes.position; for (let i = 0; i < p.count; i++) { if (p.getY(i) > 0) { p.setZ(i, p.getZ(i) * 0.62); p.setX(i, p.getX(i) + 0.012); } else p.setX(i, p.getX(i) - 0.006); }
      g.computeVertexNormals();
      const m = new THREE.Matrix4().makeRotationX(ang).multiply(xf(face - 0.012, 0.035 + len / 2, 0));
      rim.add(g, m, rc);
    }
    rim.add(cyl(0.062, 0.07, 0.03, [6, 10, 20][lvl]), xf(face - 0.002, 0, 0, 0, 0, -Math.PI / 2), rc);
    if (lvl) rim.add(cyl(0.028, 0.03, 0.012, 12), xf(face + 0.016, 0, 0, 0, 0, -Math.PI / 2), [0.1, 0.1, 0.11]);
    if (hi) for (let k = 0; k < 5; k++) { const a2 = (k / 5) * Math.PI * 2 + 0.3; rim.add(cyl(0.008, 0.008, 0.012, 6), xf(face + 0.014, Math.cos(a2) * 0.047, Math.sin(a2) * 0.047, 0, 0, -Math.PI / 2), [0.25, 0.25, 0.26]); }
  } else {
    // pressed steel wheel / wheel cover: a dished disc with a ring of vent slots and a centre cap
    rim.add(lathe([[0.001, face + 0.02], [0.07, face + 0.02], [0.085, face - 0.005], [Rr * 0.55, face - 0.03], [Rr * 0.8, face - 0.012], [Rr - 0.02, face - 0.018]].reverse(), [8, 16, 32][lvl]), toX, rc);
    const nv = s.rim === 'steel' ? 10 : 14;
    if (hi) for (let k = 0; k < nv; k++) {
      const m = new THREE.Matrix4().makeRotationX((k / nv) * Math.PI * 2).multiply(xf(face - 0.016, Rr * 0.68, 0, 0, 0, 0.12));
      tyre.add(box(0.012, s.rim === 'steel' ? 0.03 : 0.07, s.rim === 'steel' ? 0.045 : 0.014), m, [0.01, 0.01, 0.01]);
    }
    rim.add(cyl(0.052, 0.06, 0.02, 16), xf(face + 0.03, 0, 0, 0, 0, -Math.PI / 2), s.rim === 'steel' ? CHROME : rc);
  }
  return fixed ? { tyre, rim, fixed, fixedMat: 'metal' } : { tyre, rim };   // (cast iron: the shared metal under CAST vertex colour; the supercar's own wheel keeps its yellow lacquer)
}

// ---- lamps ----------------------------------------------------------------------------------------
function addLamps(k) {
  const { s, hi, parts, zF, zR, jC0, jS1, NS } = k;
  const p = new THREE.Vector3(), nz = [2, 5, 10][k.lvl];
  const anchors = { head: [], tail: [] };
  const LENSR = [0.3, 0.01, 0.016], HOUSE = [0.34, 0.35, 0.37], HOUSE_D = [0.02, 0.02, 0.023];
  const lens = parts.get('lens');
  const tall = s.style === 'pickup' || s.style === 'suv', seg = [6, 10, 20][k.lvl];
  // light inside a projector: a hot core, then the dimmer bowl of the reflector out to the bezel
  const EYE = [[0, W], [0.36, W], [0.62, [0.42, 0.42, 0.44]], [0.86, [0.13, 0.13, 0.14]], [1, [0.03, 0.03, 0.035]]];
  const BEZEL = [[0.84, [0.5, 0.51, 0.53]], [1.0, CHROME], [1.16, [0.3, 0.3, 0.32]]];
  for (const side of [1, -1]) {
    // front: a smoked unit wrapping the corner, with two round projector lenses in chrome bezels behind
    // the cover, a running-light blade along the top that hooks down inboard, and an amber indicator
    const rT = jS1 + 0.3, z0 = zF - 0.36, z1 = zF - 0.003;
    k.surf(z1, rT, p); const y1 = p.y, y0 = y1 - (tall ? 0.165 : 0.135), fy = (f) => lerp(y0, y1, f);
    const rB = k.rowAtY(z1, y0), fr = (f) => lerp(rB, rT, f);
    const low = (t) => lerp(fr(0.5), rB, Math.min(1, t * 1.5));
    // the unit is a clear cover over a bright, silvered housing (HOUSE) set in a black surround, so it
    // reads as a lamp with something inside it and not as a dark patch with a strip floating on it
    if (hi) k.patch(parts.get('trim'), z0 - 0.012, z1, (t) => low(t) - 0.12, rT + 0.1, nz, 3, 0.0018, W, side);
    k.patch(lens, z0, z1, low, rT, nz, 3, 0.003, HOUSE, side);
    if (hi) k.patch(lens, z0 + 0.015, z1, (t) => lerp(low(t), rT, 0.12), (t) => lerp(low(t), rT, 0.5), nz, 1, 0.004, HOUSE_D, side);
    k.patch(parts.get('lamp_drl'), z0 + 0.02, z1, fr(0.84), fr(0.94), nz, 1, 0.0045, W, side);
    k.patch(parts.get('lamp_ind'), z0 + 0.02, z0 + 0.12, fr(0.58), fr(0.72), 2, 1, 0.0045, W, side);
    const cap = k.caps[1], xo = Math.min(cap.xe(y0), cap.xe(y1)) - 0.004, xi = xo - (s.style === 'pickup' ? 0.25 : 0.3);
    const sx = (a, b) => (side > 0 ? [a, b] : [-b, -a]);
    if (hi) k.capPatch(parts.get('trim'), 1, ...sx(xi - 0.012, xo), y0 - 0.012, y1 + 0.006, 3, 2, 0.0028, W);
    k.capPatch(lens, 1, ...sx(xi, xo), y0, y1, 3, 2, 0.004, HOUSE);
    // the floor of the housing: a dark shelf under the lamp units gives the unit depth
    if (hi) k.capPatch(lens, 1, ...sx(xi + 0.006, xo), fy(0.03), fy(0.14), 3, 1, 0.0048, HOUSE_D);
    k.capPatch(parts.get('lamp_drl'), 1, ...sx(xi + 0.012, xo), fy(0.84), fy(0.94), 3, 1, 0.0055, W);
    k.capPatch(parts.get('lamp_drl'), 1, ...sx(xi + 0.012, xi + 0.026), fy(0.16), fy(0.84), 1, 2, 0.0055, W);
    // two projector units in deep bowls with chrome bezels, and a smaller side lamp inboard of them
    const er = Math.min(0.056, (y1 - y0) * 0.37), cyL = fy(0.46);
    for (const cx of [xo - er - 0.016, xo - er * 3.25 - 0.016]) {
      if (hi) k.capDisc(parts.get('matte'), 1, side * cx, cyL, er * 1.2, seg, 0.0049, 0, [[0, HOUSE_D], [1, HOUSE_D]]);
      k.capDisc(parts.get('metal'), 1, side * cx, cyL, er, seg, 0.0054, 0, BEZEL);
      k.capDisc(parts.get('lamp_head'), 1, side * cx, cyL, er * 0.86, seg, 0.006, er * 0.3, EYE);
    }
    if (s.style !== 'pickup') {
      const cx = xo - er * 4.9 - 0.016, r3 = er * 0.5;
      if (cx - r3 > xi + 0.03) {
        k.capDisc(parts.get('metal'), 1, side * cx, cyL, r3, seg, 0.0054, 0, BEZEL);
        k.capDisc(parts.get('lamp_drl'), 1, side * cx, cyL, r3 * 0.8, seg, 0.006, r3 * 0.3, [[0, [0.7, 0.7, 0.7]], [0.4, [0.5, 0.5, 0.5]], [0.8, [0.1, 0.1, 0.1]], [1, [0.02, 0.02, 0.02]]]);
      }
    }
    anchors.head.push([side * (xo - 0.12), fy(0.4), zF + 0.16]);
    // rear: a deep red lens wrapping the corner. Lit signature: a blade along the top and one along the
    // bottom; between them the brake lamp (which also glows faintly with the tail lamps), indicator, reversing lamp.
    const tT = jS1 + 0.6, zr0 = zR + 0.003, zr1 = zR + (s.bed ? 0.09 : 0.34);
    k.surf(zr0, tT, p); const ty1 = p.y;
    let tB = jC0 + NS * 0.4; if (!s.bed) tB = k.rowAtY(zr0, ty1 - (tall ? 0.21 : 0.175));
    k.surf(zr0, tB, p); const ty0 = p.y, ty = (f) => lerp(ty0, ty1, f), tr = (f) => lerp(tB, tT, f);
    k.patch(lens, zr0, zr1, (t) => lerp(tB, tr(0.45), s.bed ? 0 : t * t), tT, hi ? 8 : 2, 3, 0.003, LENSR, side);
    k.patch(parts.get('lamp_tail'), zr0, zr1 - 0.02, tr(0.74), tr(0.9), hi ? 8 : 2, 1, 0.0045, W, side);
    k.patch(parts.get('lamp_tail'), zr0, zr0 + (s.bed ? 0.07 : 0.11), tr(0.1), tr(0.25), 2, 1, 0.0045, W, side);
    const rc = k.caps[-1], rxo = Math.min(rc.xe(ty0), rc.xe(ty1)) - 0.004, rxi = rxo - (s.bed ? 0.1 : 0.34), rw = rxo - rxi;
    // black surround behind the lens, then the lens; the lit signature is a closed loop (top blade,
    // bottom blade, an upright joining them at the inboard end) round the darker brake optic
    if (hi) k.capPatch(parts.get('trim'), -1, ...sx(rxi - 0.012, rxo), ty0 - 0.012, ty1 + 0.006, 3, 2, 0.0028, W);
    k.capPatch(parts.get('lamp_tail'), -1, ...sx(rxi + 0.01, rxi + 0.03), ty(0.25), ty(0.74), 1, 2, 0.0055, W);
    k.capPatch(lens, -1, ...sx(rxi, rxo), ty0, ty1, 3, 2, 0.004, LENSR);
    k.capPatch(parts.get('lamp_tail'), -1, ...sx(rxi + 0.01, rxo), ty(0.74), ty(0.9), 3, 1, 0.0055, W);
    k.capPatch(parts.get('lamp_tail'), -1, ...sx(rxi + 0.01, rxo), ty(0.1), ty(0.25), 3, 1, 0.0055, W);
    if (s.bed) k.capPatch(parts.get('lamp_brake'), -1, ...sx(rxi + 0.012, rxo - 0.012), ty(0.34), ty(0.64), 1, 2, 0.0055, W);
    else {
      k.capPatch(parts.get('lamp_brake'), -1, ...sx(rxi + rw * 0.36, rxo - 0.014), ty(0.36), ty(0.63), 2, 1, 0.0055, W);
      k.capPatch(parts.get('lamp_ind'), -1, ...sx(rxi + rw * 0.17, rxi + rw * 0.32), ty(0.36), ty(0.63), 1, 1, 0.0055, W);
      k.capPatch(parts.get('lamp_rev'), -1, ...sx(rxi + 0.012, rxi + rw * 0.13), ty(0.36), ty(0.63), 1, 1, 0.0055, W);
    }
    anchors.tail.push([side * (rxi + rxo) / 2, (ty0 + ty1) / 2, zR - 0.1]);
    anchors.tailY = [ty0, ty1]; anchors.tailXi = rxi;
  }
  // an unlit dark-red garnish joining the tail lamps on cars with a boot lid or hatch
  if (!s.bed) {
    const [ty0, ty1] = anchors.tailY, ym = lerp(ty0, ty1, 0.82);
    k.capPatch(lens, -1, -anchors.tailXi, anchors.tailXi, ym - 0.02, ym + 0.02, hi ? 12 : 3, 1, 0.004, LENSR);
  }
  // high-mounted brake light at the top of the rear window
  parts.get('lamp_brake').add(box(0.26, 0.016, 0.022), xf(0, k.centre(s.roofEndZ - 0.06) - 0.012, s.roofEndZ - 0.07, -0.5, 0, 0), W);
  return anchors;
}

// ---- fascia: grille, intake, plates, exhausts -------------------------------------------------------
function addFascia(k, anchors) {
  const { s, hi, parts } = k;
  const f = k.caps[1], r = k.caps[-1];
  const matte = parts.get('matte'), trim = parts.get('trim'), metal = parts.get('metal');
  // front: upper grille between the lamps, lower intake, plate
  const hy = anchors.head[0][1], gx = Math.abs(anchors.head[0][0]) - 0.2;
  const tall = s.style === 'pickup' || s.style === 'suv';
  const gy0 = tall ? hy - 0.24 : hy - 0.14, gy1 = hy + 0.045;
  k.capPatch(matte, 1, -gx, gx, gy0, gy1, hi ? 8 : 2, 1, 0.004, [0.012, 0.012, 0.013]);
  if (hi) {
    const ns = tall ? 6 : 4;
    for (let i = 0; i < ns; i++) { const y = lerp(gy0, gy1, (i + 0.5) / ns); k.capPatch(trim, 1, -gx + 0.012, gx - 0.012, y - 0.007, y + 0.007, 8, 1, 0.012, W); }
    k.capPatch(metal, 1, -gx - 0.006, gx + 0.006, gy1 - 0.002, gy1 + 0.01, 8, 1, 0.012, CHROME);
    k.capPatch(metal, 1, -gx - 0.006, gx + 0.006, gy0 - 0.01, gy0 + 0.002, 8, 1, 0.012, CHROME);
  }
  const iy0 = f.yBot + 0.035, iy1 = Math.min(gy0 - 0.11, f.yBot + 0.15);
  if (iy1 > iy0 + 0.03) {
    const ix = Math.min(0.5, f.xe(iy1) - 0.1);
    k.capPatch(matte, 1, -ix, ix, iy0, iy1, hi ? 8 : 2, 1, 0.004, [0.01, 0.01, 0.011]);
    if (hi) for (let i = 1; i < 3; i++) { const y = lerp(iy0, iy1, i / 3); k.capPatch(trim, 1, -ix + 0.01, ix - 0.01, y - 0.004, y + 0.004, 8, 1, 0.01, W); }
  }
  const pyF = clamp((gy0 + iy1) / 2, f.yBot + 0.14, gy0 - 0.085);
  k.capPatch(parts.get('plate'), 1, -0.152, 0.152, pyF - 0.076, pyF + 0.076, 2, 1, 0.014, W, [0, 0, 1, 1]);
  if (hi) k.capPatch(trim, 1, -0.162, 0.162, pyF - 0.086, pyF + 0.086, 2, 1, 0.009, W);
  // rear: plate in a recess, black lower valance, exhausts, reflectors
  const [ty0, ty1] = anchors.tailY;
  const pyR = s.bed ? r.yBot + 0.2 : lerp(ty0, ty1, 0.25) - 0.13;
  if (hi) k.capPatch(trim, -1, -0.26, 0.26, pyR - 0.1, pyR + 0.1, 3, 1, 0.003, W);
  // the rear plate is its own part: a driven car lights it (the licence-plate lamp)
  k.capPatch(parts.get('plate_r'), -1, -0.152, 0.152, pyR - 0.076, pyR + 0.076, 2, 1, 0.012, W, [0, 0, 1, 1]);
  // the licence-plate lamp: a short lit bar under the lip above the plate
  k.capPatch(parts.get('lamp_plate'), -1, -0.11, 0.11, pyR + 0.084, pyR + 0.097, 2, 1, 0.013, W);
  if (hi) {
    const vy1 = r.yBot + 0.13, vx = r.xe(vy1) - 0.08;
    k.capPatch(matte, -1, -vx, vx, r.yBot + 0.02, vy1, 6, 1, 0.004, [0.014, 0.014, 0.015]);
    for (const sd of [1, -1]) {
      metal.add(cyl(0.036, 0.04, 0.09, 14), xf(sd * (vx - 0.12), r.yBot + 0.07, r.z0 - 0.0, Math.PI / 2, 0, 0, 1.5, 1, 1), CHROME);
      matte.add(cyl(0.03, 0.03, 0.092, 12), xf(sd * (vx - 0.12), r.yBot + 0.07, r.z0 - 0.002, Math.PI / 2, 0, 0, 1.5, 1, 1), [0.004, 0.004, 0.004]);
      k.capPatch(parts.get('lamp_tail'), -1, sd > 0 ? vx - 0.02 : -vx - 0.1, sd > 0 ? vx + 0.1 : -vx + 0.02, vy1 + 0.02, vy1 + 0.045, 1, 1, 0.004, [0.55, 0.55, 0.55]);
    }
  }
  if (s.bed && hi) { // tailgate handle and stamped panel line
    k.capPatch(trim, -1, -0.1, 0.1, r.yBelt - 0.17, r.yBelt - 0.13, 1, 1, 0.012, W);
    k.capPatch(matte, -1, -r.xmax + 0.14, r.xmax - 0.14, r.yBelt - 0.06, r.yBelt - 0.052, 4, 1, 0.003, DARK);
  }
  anchors.plateF = pyF; anchors.plateR = pyR;
}

// ---- shut-lines, mouldings, handles, mirrors, wipers -------------------------------------------------
function addLines(k) {
  const { s, parts, jC0, jS1, jBelt, jRail, jTop, NT, NR, zD0, zD2, zBp, zF, zR, sgR } = k;
  const matte = parts.get('matte'), LINE = [0.004, 0.004, 0.005], hw = 0.0062, lift = 0.0015;
  const paint = parts.get('paint');
  for (const side of [1, -1]) {
    for (const z of [zD0, zBp, zD2]) k.ribbon(matte, k.linePts(z, 5.3, z, jBelt - 0.05, 22, side), hw, lift, LINE);
    k.ribbon(matte, k.linePts(zD2, 5.6, zD0, 5.6, 40, side), hw, lift, LINE);
    // bonnet: along the wing top and across the nose
    const rb = jTop + 0.8;
    k.ribbon(matte, k.linePts(s.cowlZ + 0.075, rb, zF - 0.17, rb, 26, side), hw, lift, LINE);
    k.ribbon(matte, k.linePts(zF - 0.17, rb, zF - 0.17, NR - 1, 12, side), hw, lift, LINE);
    if (k.trunk) {
      k.ribbon(matte, k.linePts(zR + 0.09, rb, s.rwBaseZ - 0.02, rb, 14, side), hw, lift, LINE);
      k.ribbon(matte, k.linePts(s.rwBaseZ - 0.02, rb, s.rwBaseZ - 0.02, NR - 1, 10, side), hw, lift, LINE);
    } else if (!s.bed) {
      k.ribbon(matte, k.linePts(s.roofEndZ + 0.06, jTop - 1.5, s.roofEndZ + 0.06, NR - 1, 14, side), hw, lift, LINE);
      k.ribbon(matte, k.linePts(zR + 0.12, jC0 + 1, s.roofEndZ + 0.06, jTop - 1.5, 26, side), hw, lift, LINE);
    } else {
      k.ribbon(matte, k.linePts(s.rwBaseZ - 0.1, 5.5, s.rwBaseZ - 0.1, jBelt, 16, side), 0.006, lift, LINE);
    }
    // belt moulding and upper window surround
    const dp = side > 0 ? 'dL:' : 'dR:', mould = k.police || s.cladding ? 'trim' : 'metal', mcol = k.police || s.cladding ? W : CHROME;
    k.ribbon(parts.get(mould), k.linePts(sgR, jBelt + 0.1, zBp, jBelt + 0.1, 24, side), 0.009, 0.004, mcol);
    k.ribbon(parts.get(dp + mould), k.linePts(zBp, jBelt + 0.1, s.cowlZ - 0.21, jBelt + 0.1, 18, side), 0.009, 0.004, mcol);
    k.ribbon(parts.get('trim'), k.linePts(sgR, jRail - 0.08, zBp, jRail - 0.08, 24, side), 0.012, 0.004, W);
    k.ribbon(parts.get(dp + 'trim'), k.linePts(zBp, jRail - 0.08, s.cowlZ - 0.3, jRail - 0.08, 18, side), 0.012, 0.004, W);
    k.ribbon(parts.get('trim'), k.linePts(sgR, jBelt + 0.1, sgR, jRail - 0.08, 6, side), 0.012, 0.004, W);
    // door handles
    const p = new THREE.Vector3(), n = new THREE.Vector3();
    for (const z of [zBp + 0.17, zD2 + 0.15]) {
      const r = k.rowAtY(z, k.belt(z) - 0.15); k.surf(z, r, p, side); k.surfN(z, r, n, side);
      const col = k.liv ? k.liv(z, jC0 + 2) : W;
      const hp = k.doorPre(z, side);
      parts.get(hp + 'paint').add(box(0.024, 0.03, 0.15), xf(p.x + n.x * 0.008, p.y, p.z, 0, 0, 0), col);
      parts.get(hp + 'matte').add(box(0.008, 0.05, 0.19), xf(p.x - n.x * 0.001, p.y, p.z, 0, 0, 0), LINE);
      if (hp) { // inside the door: an armrest with a pull, and the release lever
        const xi = p.x - side * (k.doorT + 0.025);
        parts.get(hp + 'matte').add(box(0.05, 0.045, 0.42), xf(xi, p.y - 0.1, p.z + 0.22, 0, 0, 0), DASH);
        parts.get(hp + 'metal').add(box(0.012, 0.022, 0.09), xf(xi - side * 0.005, p.y + 0.06, p.z + 0.3, 0, 0, 0), CHROME);
      }
    }
    // mirror: sail mount, stalk and housing, mirror glass facing back
    const zm = s.cowlZ - 0.2; k.surf(zm, jBelt + 0.6, p, side);
    const mx = p.x + side * 0.11, my = p.y + 0.05;
    const mp = k.doorPre(zm, side);   // (the mirror is on the door)
    parts.get(mp + 'trim').add(box(0.12, 0.03, 0.06), xf(p.x + side * 0.04, p.y + 0.01, zm), W);
    const hg = new THREE.SphereGeometry(1, 14, 10);
    parts.get(mp + 'paint').add(hg, xf(mx, my, zm + 0.005, 0, 0, 0, 0.1, 0.066, 0.05), k.police ? k.BLACK : W);
    parts.get(mp + 'metal').add(box(0.16, 0.095, 0.004), xf(mx, my, zm - 0.036, 0, 0, 0), [0.5, 0.52, 0.55]);
    parts.get(mp + 'trim').add(box(0.175, 0.11, 0.02), xf(mx, my, zm - 0.026, 0, 0, 0), W);
  }
  // wipers parked along the base of the windscreen
  const p = new THREE.Vector3();
  for (const [x0, len] of [[0.36, 0.56], [-0.2, 0.5]]) {
    k.surf(s.cowlZ - 0.06, jTop + NT * (1 - Math.abs(x0 - len / 2 + 0.1) / Math.max(0.3, k.W2)), p);
    const y = k.centre(s.cowlZ - 0.06) - 0.012;
    parts.get('trim').add(box(len, 0.012, 0.018), xf(x0 - len / 2, y + 0.006, s.cowlZ - 0.055, 0, 0, 0.02), W);
    parts.get('trim').add(box(0.03, 0.02, 0.05), xf(x0, y, s.cowlZ - 0.02), W);
  }
  // roof aerial fin
  if (!s.bed) parts.get('trim').add(box(0.04, 0.05, 0.16), xf(0, k.centre(s.roofEndZ + 0.18) + 0.015, s.roofEndZ + 0.18, 0.25, 0, 0), W);
  if (s.rails) for (const side of [1, -1]) {
    k.surf(s.peakZ, jTop + 0.4, p, side);
    parts.get('metal').add(box(0.035, 0.03, s.wsTopZ - s.roofEndZ - 0.4), xf(p.x, p.y + 0.04, (s.wsTopZ + s.roofEndZ) / 2, 0, 0, 0), [0.55, 0.56, 0.58]);
  }
}

// ---- interior: tub, headliner, dashboard, steering wheel, seats ----------------------------------------------------------
// Seen through the glass from outside and from the chase camera, so it is about shapes that read: seats with bolsters and
// headrests on stalks (the gap under a headrest is what says "seat"), a dash with a padded top, vents and a lit cluster, a
// light headliner, a rear-view mirror and sun visors. The steering wheel is its own group (an extra, 'steer') so a driven
// car can turn it; anchors.steer = [x, y, z, rake] is its hub and column rake.
function addInterior(k, anchors) {
  const { s, parts, W2, zBp } = k;
  const m = parts.get('matte'), metal = parts.get('metal');
  const zf = s.cowlZ + 0.02, zr = k.trunk || s.bed ? s.rwBaseZ - 0.02 : k.zR + 0.12;
  const fy = s.yb + 0.16, wx = W2 - 0.1, by = k.belt(s.cowlZ);
  const quad = (pts, n, col) => { const id = pts.map((q) => m.v(q[0], q[1], q[2], n[0], n[1], n[2], col)); m.quad(id[0], id[1], id[2], id[3]); };
  quad([[-wx, fy, zr], [-wx, fy, zf], [wx, fy, zf], [wx, fy, zr]], [0, 1, 0], [0.025, 0.025, 0.027]);
  quad([[-wx, fy, zf], [-wx, by + 0.1, zf], [wx, by + 0.1, zf], [wx, fy, zf]], [0, 0, -1], DASH);
  quad([[wx, fy, zr], [wx, k.belt(zr) + 0.02, zr], [-wx, k.belt(zr) + 0.02, zr], [-wx, fy, zr]], [0, 0, 1], DASH);
  if (k.trunk) quad([[-wx, k.belt(zr) + 0.02, zr], [-wx, k.belt(zr) + 0.02, zr + 0.5], [wx, k.belt(zr) + 0.02, zr + 0.5], [wx, k.belt(zr) + 0.02, zr]], [0, 1, 0], DASH);
  // headliner: a strip of quads 4 cm under the roof from the windscreen header to the rear header
  {
    const hx = W2 - 0.2, n = 8, z0 = s.wsTopZ - 0.05, z1 = s.roofEndZ + 0.08;
    for (let i = 0; i < n; i++) {
      const za = lerp(z0, z1, i / n), zb = lerp(z0, z1, (i + 1) / n), ya = k.centre(za) - 0.045, yb = k.centre(zb) - 0.045;
      quad([[-hx, ya, za], [hx, ya, za], [hx, yb, zb], [-hx, yb, zb]], [0, -1, 0], HEADL);
    }
    // sun visors folded up against the headliner, and the rear-view mirror on its stalk
    const yv = k.centre(z0 - 0.1) - 0.065;
    for (const sd of [1, -1]) m.add(box(0.36, 0.018, 0.16), xf(sd * 0.32, yv, z0 - 0.12, 0.12, 0, 0), HEADL);
    const ym = k.centre(z0) - 0.12;
    m.add(box(0.02, 0.06, 0.02), xf(0, ym + 0.05, z0 - 0.02), DASH);
    m.add(box(0.25, 0.07, 0.035), xf(0, ym, z0 - 0.05, 0.1, 0, 0), DASH);
    metal.add(box(0.23, 0.055, 0.004), xf(0, ym, z0 - 0.07, 0.1, 0, 0), [0.5, 0.52, 0.55]);
  }
  // dashboard: the body, a padded top with a rounded leading edge, the cluster hood, vents and the centre stack
  const dz = s.cowlZ - 0.24;
  m.add(box(wx * 2, 0.22, 0.5), xf(0, by - 0.14, dz), DASH);
  m.add(box(wx * 2, 0.05, 0.46), xf(0, by - 0.01, dz + 0.02, 0.06, 0, 0), DASH_T);
  m.add(cyl(0.04, 0.04, wx * 2, 10), xf(0, by - 0.03, dz - 0.23, 0, 0, Math.PI / 2), DASH_T);
  m.add(box(0.36, 0.08, 0.2), xf(0.37, by + 0.035, dz - 0.14), DASH_T);
  parts.get('glow').add(new THREE.PlaneGeometry(0.26, 0.075), xf(0.37, by - 0.03, dz - 0.252, 0, Math.PI, 0), [0.55, 0.75, 1]);
  parts.get('glow').add(new THREE.PlaneGeometry(0.23, 0.13), xf(0, by - 0.06, dz - 0.252, 0, Math.PI, 0), [0.7, 0.85, 1]);
  for (const vx of [wx - 0.12, 0.13, -0.13, -wx + 0.12]) {
    m.add(box(0.13, 0.055, 0.02), xf(vx, by - 0.09, dz - 0.25), [0.012, 0.012, 0.013]);
    for (let i = 0; i < 3; i++) metal.add(box(0.12, 0.004, 0.012), xf(vx, by - 0.108 + i * 0.018, dz - 0.258), [0.3, 0.3, 0.32]);
  }
  m.add(box(0.3, 0.3, 0.12), xf(0, by - 0.3, dz - 0.2, -0.25, 0, 0), DASH);
  m.add(cyl(0.025, 0.03, 0.26, 8), xf(0.37, by - 0.06, dz - 0.25, 1.15, 0, 0), DASH);             // steering column shroud
  // the steering wheel (its own group): rim, three spokes, the airbag boss, a thin bright trim on the spokes
  const sp = [0.37, by - 0.04, dz - 0.36];
  anchors.steer = [sp[0], sp[1], sp[2], STEER_RAKE];
  const steer = new Parts(), wm = xf(sp[0], sp[1], sp[2], -STEER_RAKE, 0, 0), at = (mm) => wm.clone().multiply(mm);
  steer.get('matte').add(new THREE.TorusGeometry(STEER_R, 0.017, 10, 36), wm, RIM);
  for (const a of [Math.PI / 2, -Math.PI / 2, Math.PI]) {
    steer.get('matte').add(box(0.13, 0.04, 0.02), at(xf(0, 0, -0.012, 0, 0, a)).multiply(xf(0.1, 0, 0)), RIM);
    steer.get('metal').add(box(0.08, 0.006, 0.004), at(xf(0, 0, -0.001, 0, 0, a)).multiply(xf(0.11, 0, 0)), [0.55, 0.56, 0.58]);
  }
  steer.get('matte').add(box(0.13, 0.1, 0.06), at(xf(0, -0.005, -0.025)), RIM);
  steer.get('matte').add(cyl(0.05, 0.05, 0.03, 12), at(xf(0, -0.005, 0.005, Math.PI / 2, 0, 0)), [0.045, 0.045, 0.048]);
  // seats: cushion and back with side bolsters, a lighter centre panel, the headrest on two stalks
  const seat = (x, z, w, rear) => {
    const cush = xf(x, fy + 0.2, z + 0.05, -0.06, 0, 0), back = xf(x, fy + 0.54, z - 0.25, -0.2, 0, 0);
    m.add(box(w - 0.12, 0.12, 0.48), cush, FAB_IN);
    m.add(box(w - 0.12, 0.56, 0.1), back, FAB_IN);
    for (const sd of [1, -1]) {
      m.add(box(0.07, 0.16, 0.5), cush.clone().multiply(xf(sd * (w / 2 - 0.035), 0.03, 0)), FAB_D);
      m.add(box(0.07, 0.58, rear ? 0.12 : 0.17), back.clone().multiply(xf(sd * (w / 2 - 0.035), 0, rear ? 0.0 : 0.03)), FAB_D);
    }
    m.add(box(w - 0.02, 0.06, 0.12), back.clone().multiply(xf(0, 0.3, 0)), FAB);
    if (rear) return;
    const hr = back.clone().multiply(xf(0, 0.43, -0.02));
    m.add(box(0.25, 0.15, 0.09), hr, FAB);
    for (const sd of [1, -1]) metal.add(cyl(0.006, 0.006, 0.1, 6), back.clone().multiply(xf(sd * 0.07, 0.33, -0.02)), [0.5, 0.5, 0.52]);
  };
  const zs = zBp + 0.2;
  seat(0.37, zs, 0.5, false); seat(-0.37, zs, 0.5, false);
  const zrs = zs - 0.86;
  if (zrs - 0.4 > zr) {
    for (const sd of [1, -1]) seat(sd * 0.38, zrs, 0.62, true);
    m.add(box(0.2, 0.5, 0.12), xf(0, fy + 0.5, zrs - 0.25, -0.2, 0, 0), FAB_IN);
    for (const sd of [1, -1]) {   // rear headrests
      const hr = xf(sd * 0.4, fy + 0.95, zrs - 0.33, -0.2, 0, 0);
      m.add(box(0.24, 0.13, 0.08), hr, FAB);
      metal.add(cyl(0.006, 0.006, 0.08, 6), hr.clone().multiply(xf(0.06, -0.1, 0)), [0.5, 0.5, 0.52]);
      metal.add(cyl(0.006, 0.006, 0.08, 6), hr.clone().multiply(xf(-0.06, -0.1, 0)), [0.5, 0.5, 0.52]);
    }
  }
  m.add(box(0.2, 0.16, 0.6), xf(0, fy + 0.17, zs + 0.15), DASH); // centre console
  m.add(cyl(0.012, 0.016, 0.1, 8), xf(0, fy + 0.3, zs + 0.3, -0.25, 0, 0), DASH);    // gear selector
  m.add(new THREE.SphereGeometry(0.028, 10, 8), xf(0, fy + 0.355, zs + 0.315), RIM);
  return { seat: [0.37, fy + 0.84, zs - 0.12], extra: { name: 'steer', pivot: sp, parts: steer } };
}

// A patch on the body side that may run across a front door: at full detail it is cut at the B pillar and the
// forward piece goes into the door's own part, with the picture split to match.
function sidePatch(k, name, z0, z1, r0, r1, nz, nr, off, col, side, uv) {
  const zc = k.zBp, parts = k.parts;
  if (!k.hi || z1 <= zc || z0 >= zc) { k.patch(parts.get(k.doorPre((z0 + z1) / 2, side) + name), z0, z1, r0, r1, nz, nr, off, col, side, uv); return; }
  const a = (zc - z0) / (z1 - z0), U = (t) => lerp(uv[0], uv[2], t), n0 = Math.max(1, Math.round(nz * a)), n1 = Math.max(1, nz - n0);
  const rear = side > 0 ? [U(1 - a), uv[1], U(1), uv[3]] : [U(0), uv[1], U(a), uv[3]], front = side > 0 ? [U(0), uv[1], U(1 - a), uv[3]] : [U(a), uv[1], U(1), uv[3]];
  k.patch(parts.get(name), z0, zc, r0, r1, n0, nr, off, col, side, rear);
  k.patch(parts.get((side > 0 ? 'dL:' : 'dR:') + name), zc, z1, r0, r1, n1, nr, off, col, side, front);
}

// ---- police and taxi equipment -----------------------------------------------------------------------------
function addPolice(k, anchors) {
  const { s, hi, parts, jC0, NS, zD0, zD2, zF } = k;
  const trim = parts.get('trim');
  const zb = s.peakZ + 0.12, ry = k.centre(zb);
  // Low-profile LED light bar: a smoked housing on two feet, with separate LED modules round it.
  // Driver's side red, the other side blue, each side in two groups (A, B) that flash alternately;
  // the inner pair facing forward are white takedown lamps; one module on each end faces sideways.
  trim.add(box(1.2, 0.02, 0.3), xf(0, ry + 0.032, zb), W);
  for (const sd of [1, -1]) trim.add(box(0.05, 0.07, 0.06), xf(sd * 0.5, ry - 0.0, zb), W);
  parts.get('lens').add(box(1.18, 0.066, 0.27), xf(0, ry + 0.075, zb), [0.06, 0.062, 0.07]);
  const mod = box(0.118, 0.04, 0.014), modE = box(0.014, 0.04, 0.2);
  for (const face of [1, -1]) for (let q = 0; q < 8; q++) {
    const x = -0.49 + q * 0.14, sd = x > 0 ? 1 : -1, inner = q === 3 || q === 4, grp = (q + (face > 0 ? 0 : 1)) % 2;
    const slot = inner && face > 0 ? 'lb_white' : (sd > 0 ? 'lb_red' : 'lb_blue') + (grp ? '2' : '');
    parts.get(slot).add(mod, xf(x, ry + 0.076, zb + face * 0.139), W);
  }
  for (const sd of [1, -1]) parts.get(sd > 0 ? 'lb_red' : 'lb_blue').add(modE, xf(sd * 0.594, ry + 0.076, zb), W);
  anchors.bar = [0.36, ry + 0.11, zb];
  // push bar
  const f = k.caps[1], y0 = f.yBot + 0.02, y1 = f.yBelt + 0.1, zp = zF + 0.23;
  for (const sd of [1, -1]) {
    trim.add(box(0.05, y1 - y0, 0.045), xf(sd * 0.3, (y0 + y1) / 2, zp), W);
    trim.add(box(0.045, 0.045, 0.16), xf(sd * 0.3, y0 + 0.1, zp - 0.08), W);
    trim.add(box(0.045, 0.045, 0.16), xf(sd * 0.3, y1 - 0.2, zp - 0.08), W);
  }
  for (const y of [y1 - 0.03, (y0 + y1) / 2 + 0.03, y0 + 0.12]) trim.add(cyl(0.022, 0.022, 0.64, 10), xf(0, y, zp, 0, 0, Math.PI / 2), W);
  // pillar spotlight on the driver's side
  const p = new THREE.Vector3(); k.surf(s.cowlZ - 0.3, k.jBelt + 1.6, p);
  parts.get('metal').add(cyl(0.055, 0.045, 0.09, 14), xf(p.x + 0.07, p.y + 0.03, s.cowlZ - 0.26, Math.PI / 2, 0, 0), CHROME);
  parts.get('lamp_rev').add(new THREE.CircleGeometry(0.05, 14), xf(p.x + 0.07, p.y + 0.03, s.cowlZ - 0.214, 0, 0, 0), [0.6, 0.6, 0.6]);
  trim.add(cyl(0.012, 0.012, 0.09, 6), xf(p.x + 0.03, p.y + 0.01, s.cowlZ - 0.27, 0, 0, Math.PI / 2), W);
  // aerials on the boot lid
  for (const x of [0.3, -0.25]) trim.add(cyl(0.004, 0.006, 0.5, 5), xf(x, k.belt(s.rwBaseZ - 0.3) + 0.27, s.rwBaseZ - 0.3 - 0.05, -0.2, 0, 0), W);
  // lettering on the doors and the roof number
  const dec = parts.get('decal'), nzp = hi ? 14 : 4;
  for (const side of [1, -1]) {
    sidePatch(k, 'decal', zD2 + 0.2, zD0 - 0.3, jC0 + NS * 0.42, jC0 + NS * 0.84, nzp, 3, 0.0025, W, side, DECAL.police);
    sidePatch(k, 'decal', zD2 + 0.42, zD0 - 0.5, jC0 + NS * 0.2, jC0 + NS * 0.36, nzp, 2, 0.0025, W, side, DECAL.city);
    k.patch(dec, zD0 + 0.16, zD0 + 0.5, jC0 + NS * 0.55, jC0 + NS * 0.85, 4, 2, 0.0025, W, side, DECAL.unit);
  }
  const rz = s.roofEndZ + 0.35, yy = k.centre(rz) + 0.004;
  const id = [[-0.3, rz - 0.2, 0, 0], [0.3, rz - 0.2, 1, 0], [0.3, rz + 0.2, 1, 1], [-0.3, rz + 0.2, 0, 1]].map(([x, z, u, v]) =>
    dec.v(x, yy - 0.012 * (x / 0.3) ** 2, z, 0, 1, 0, W, lerp(DECAL.unit[0], DECAL.unit[2], 1 - u), lerp(DECAL.unit[1], DECAL.unit[3], v)));
  dec.quad(id[0], id[3], id[2], id[1]);
}
function addTaxi(k, anchors) {
  const { s, hi, parts, jC0, NS, zD0, zD2 } = k;
  const zb = s.wsTopZ - 0.28, ry = k.centre(zb);
  parts.get('trim').add(box(0.4, 0.03, 0.16), xf(0, ry + 0.012, zb), W);
  parts.get('taxi_sign').add(box(0.36, 0.12, 0.13), xf(0, ry + 0.085, zb), W);
  const dec = parts.get('decal');
  for (const [zz, flip] of [[zb + 0.067, 1], [zb - 0.067, -1]]) {
    const u0 = DECAL.taxi[0], u1 = DECAL.taxi[2], v0 = DECAL.taxi[1], v1 = DECAL.taxi[3];
    const id = [[-0.15, 0.04, 0, 0], [0.15, 0.04, 1, 0], [0.15, 0.13, 1, 1], [-0.15, 0.13, 0, 1]].map(([x, y, u, v]) => dec.v(x * flip, ry + y, zz, 0, 0, flip, W, lerp(u0, u1, u), lerp(v0, v1, v)));
    dec.quad(id[0], id[1], id[2], id[3]);
  }
  anchors.sign = [0, ry + 0.09, zb];
  for (const side of [1, -1]) sidePatch(k, 'decal', zD2 + 0.3, zD0 - 0.45, jC0 + NS * 0.45, jC0 + NS * 0.74, hi ? 12 : 4, 3, 0.0025, W, side, DECAL.cab);
}

// ---- assemble ------------------------------------------------------------------------------------------------
export function buildCar(spec, lvl) {
  const hi = lvl === 2, k = buildBody(spec, lvl);
  const anchors = addLamps(k);
  addFascia(k, anchors);
  let extras;
  if (hi) { addLines(k); const cab = addInterior(k, anchors); anchors.seat = cab.seat; extras = [cab.extra]; }
  else anchors.seat = [0.37, spec.yb + 1.0, k.zBp + 0.08];
  if (spec.police) addPolice(k, anchors);
  if (spec.style === 'taxi') addTaxi(k, anchors);
  const tx = k.W2 - spec.tw / 2 - 0.03;
  anchors.wheels = [{ x: tx, z: k.zFA, front: true }, { x: -tx, z: k.zFA, front: true }, { x: tx, z: k.zRA, front: false }, { x: -tx, z: k.zRA, front: false }];
  anchors.zF = k.zF; anchors.zR = k.zR; anchors.W2 = k.W2; anchors.zBp = k.zBp; anchors.beltY = k.belt(k.zBp);
  {
    const p = new THREE.Vector3(), zh = k.zBp + 0.17, yh = k.belt(zh) - 0.15;
    k.surf(zh, k.rowAtY(zh, yh), p, 1); const handle = [p.x + 0.02, p.y, p.z];
    k.surf(k.zD0, k.rowAtY(k.zD0, k.belt(k.zD0) - 0.3), p, 1);
    anchors.door = { zHinge: k.zD0, zRear: k.zBp, xHinge: p.x - 0.03, handle, pull: [handle[0] - k.doorT - 0.05, handle[1] - 0.08, handle[2] + 0.22], len: k.zD0 - k.zBp };
  }
  return { parts: k.parts, wheel: buildWheel(spec, lvl), anchors, spec, hi, lvl, extras };
}
