// What years of use leave on the ground: tar-sealed cracks, utility-cut patches, oil under the
// parked cars, silt along the gutters, stains and patches in the alleys. All thin decal geometry.
import * as THREE from 'three';
import { kerbRuns, alleyMouths, BAND } from './layout.js';
import { onStreet, streetForward, vnoise } from './markings.js';
import { alleyY } from '../../core/ground.js';

const Y = 0.0035;

// Standing water for the alley drains: a mirror film that samples the render pipeline's planar
// reflection (G.render.planar, contract section 5), and a dull sky tint when there is none.
export function makeWaterFilm(G) {
  const pu = G.render && G.render.planar ? G.render.planar.uniforms
    : { tPlanar: { value: null }, uPlanarMatrix: { value: new THREE.Matrix4() }, uPlanarOn: { value: 0 } };
  return new THREE.ShaderMaterial({
    uniforms: { tPlanar: pu.tPlanar, uPlanarMatrix: pu.uPlanarMatrix, uPlanarOn: pu.uPlanarOn, uSky: { value: new THREE.Color(0x1d1f29) } },
    transparent: true, depthWrite: false, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6,
    vertexShader: /* glsl */`
      varying vec3 vW;
      void main() { vec4 w = modelMatrix * vec4( position, 1.0 ); vW = w.xyz; gl_Position = projectionMatrix * viewMatrix * w; }`,
    fragmentShader: /* glsl */`
      uniform sampler2D tPlanar; uniform mat4 uPlanarMatrix; uniform float uPlanarOn; uniform vec3 uSky;
      varying vec3 vW;
      void main() {
        vec3 V = normalize( cameraPosition - vW );
        float f = 0.03 + 0.97 * pow( 1.0 - clamp( V.y, 0.0, 1.0 ), 5.0 );
        vec4 pc = uPlanarMatrix * vec4( vW.x, 0.0, vW.z, 1.0 );
        vec3 refl = uSky;
        if ( uPlanarOn > 0.5 ) refl = texture2D( tPlanar, clamp( pc.xy / pc.w, 0.001, 0.999 ) ).rgb;
        vec3 col = refl * f + vec3( 0.012, 0.011, 0.010 ) * ( 1.0 - f );
        gl_FragColor = vec4( col, mix( 0.7, 0.97, f ) );
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`,
  });
}

// Ribbon along a polyline of [x, z] points. wf(i) = width at point i, yf(x, z) = height.
function ribbon(buf, pts, wf, yf) {
  let prev = null;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[Math.min(i + 1, pts.length - 1)], o = pts[Math.max(i - 1, 0)];
    let dx = q[0] - o[0], dz = q[1] - o[1]; const l = Math.hypot(dx, dz) || 1; dx /= l; dz /= l;
    const w = wf(i) / 2;
    const ax = p[0] - dz * w, az = p[1] + dx * w, bx = p[0] + dz * w, bz = p[1] - dx * w;
    const a = buf.v(ax, yf(ax, az), az), b = buf.v(bx, yf(bx, bz), bz);
    if (prev) buf.quad(prev[0], a, b, prev[1]);
    prev = [a, b];
  }
}
// Soft-edged blob: opaque-ish centre fading to nothing at an irregular rim.
function blob(buf, x, z, rx, rz, rot, rgb, alpha, yf, seed) {
  const n = 9, c = Math.cos(rot), s = Math.sin(rot);
  buf.col = [rgb[0], rgb[1], rgb[2], alpha];
  const ctr = buf.v(x, yf(x, z), z);
  const mid = [], rim = [];
  for (let i = 0; i < n; i++) {
    const t = i / n * Math.PI * 2, k = 0.75 + 0.5 * vnoise(seed + i * 1.7, seed * 0.37);
    const lx = Math.cos(t) * rx * k, lz = Math.sin(t) * rz * k;
    const px = x + lx * c - lz * s, pz = z + lx * s + lz * c;
    buf.col[3] = alpha * 0.8; mid.push(buf.v(x + (px - x) * 0.55, yf(x + (px - x) * 0.55, z + (pz - z) * 0.55), z + (pz - z) * 0.55));
    buf.col[3] = 0; rim.push(buf.v(px, yf(px, pz), pz));
  }
  for (let i = 0; i < n; i++) { const j = (i + 1) % n; buf.tri(ctr, mid[i], mid[j]); buf.quad(mid[i], rim[i], rim[j], mid[j]); }
}

export function buildWear(ctx) {
  const { G, B, L } = ctx, level = G.level;
  const tar = B.get('@tar'), patch = B.get('@patch');
  const r = ctx.rng.fork('wear');
  const flat = () => Y;

  for (const s of level.streets) {
    const len = s.to - s.from, lim = s.half - 0.5;
    // ---- sealed cracks running with the street --------------------------------------------------
    for (let k = 0, n = Math.round(len / 13); k < n; k++) {
      let t = r.range(s.from + 2, s.to - 8), o = r.range(-lim, lim); const L2 = r.range(5, 28), w0 = r.range(0.03, 0.065);
      const pts = []; let drift = r.range(-0.03, 0.03);
      for (let d = 0; d < L2 && t < s.to - 1; d += 0.65) {
        pts.push(onStreet(s, t, o));
        t += 0.65; drift = drift * 0.86 + r.range(-0.022, 0.022); o = Math.max(-lim, Math.min(lim, o + drift));
      }
      if (pts.length > 2) ribbon(tar, pts, (i) => w0 * (0.6 + 0.8 * vnoise(i * 0.4 + k, k * 3.1)) * Math.min(1, i / 2, (pts.length - 1 - i) / 2 + 0.2), flat);
    }
    // ---- cracks across the street -------------------------------------------------------------------
    for (let t = s.from + r.range(8, 20); t < s.to - 6; t += r.range(11, 34)) {
      const full = r.chance(0.55), o0 = full ? -lim - 0.3 : r.range(-lim, 0), o1 = full ? lim + 0.3 : o0 + r.range(3, lim);
      const pts = []; let tt = t; const w0 = r.range(0.03, 0.06);
      for (let o = o0; o <= Math.min(o1, lim + 0.3); o += 0.55) { pts.push(onStreet(s, tt, o)); tt += r.range(-0.07, 0.07); }
      if (pts.length > 2) ribbon(tar, pts, (i) => w0 * (0.6 + 0.8 * vnoise(i * 0.5 + t, t * 0.7)), flat);
    }
    // ---- utility cuts: a rectangle of newer asphalt with a tar-sealed edge ----------------------------
    for (let t = s.from + r.range(5, 25); t < s.to - 10; t += r.range(16, 44)) {
      const pl = r.range(1.6, 7.5), pw = r.range(0.8, 2.3), o = r.range(-lim + pw / 2, lim - pw / 2);
      const dark = r.chance(0.6), g = dark ? r.range(0.008, 0.02) : r.range(0.1, 0.17);
      patch.col = [g, g, g * 1.04, dark ? r.range(0.4, 0.62) : r.range(0.2, 0.36)];
      const c = onStreet(s, t + pl / 2, o);
      patch.rectO(c[0], c[1], ...streetForward(s), pl / 2, pw / 2, Y - 0.001);
      const cs = [[t, o - pw / 2], [t + pl, o - pw / 2], [t + pl, o + pw / 2], [t, o + pw / 2], [t, o - pw / 2]];
      for (let e = 0; e < 4; e++) {
        if (r.chance(0.12)) continue;
        const pts = [], n = Math.max(2, Math.round(Math.hypot(cs[e + 1][0] - cs[e][0], cs[e + 1][1] - cs[e][1]) / 0.5));
        for (let i = 0; i <= n; i++) pts.push(onStreet(s, cs[e][0] + (cs[e + 1][0] - cs[e][0]) * i / n + r.range(-0.012, 0.012), cs[e][1] + (cs[e + 1][1] - cs[e][1]) * i / n + r.range(-0.012, 0.012)));
        const w0 = r.range(0.045, 0.075);
        ribbon(tar, pts, (i) => w0 * (0.7 + 0.6 * vnoise(i * 0.6 + t, e)), flat);
      }
    }
    // ---- oil and drip stains in the parking lanes -------------------------------------------------------
    for (const p of s.parking) for (const run of kerbRuns(level, s)) {
      for (let t = run.a0 + 11; t < run.b0 - 11; t += r.range(3.5, 9)) {
        const c = onStreet(s, t, p + r.range(-0.35, 0.35));
        const R0 = r.range(0.18, 0.6);
        blob(patch, c[0], c[1], R0 * r.range(0.8, 1.6), R0, r() * 3.1, [0.012, 0.011, 0.01], r.range(0.3, 0.62), flat, t * 3.3 + p);
        if (r.chance(0.35)) blob(patch, c[0] + r.range(-0.8, 0.8), c[1] + r.range(-0.8, 0.8), 0.1, 0.1, 0, [0.01, 0.01, 0.01], 0.7, flat, t);
      }
    }
  }

  // ---- silt and standing damp along every kerb ------------------------------------------------------------
  for (const blk of L.blocks) {
    let prev = null;
    for (const a of blk.chain.stations) {
      const w = 0.32 + 0.3 * vnoise(a.x * 0.31, a.z * 0.31);
      patch.col = [0.016, 0.014, 0.011, 0.5 + 0.2 * vnoise(a.x * 0.9, a.z * 0.9)];
      const i0 = patch.v(a.x + a.nx * 0.001, Y, a.z + a.nz * 0.001);
      patch.col[3] = 0;
      const i1 = patch.v(a.x + a.nx * w, Y, a.z + a.nz * w);
      if (prev) patch.quad(prev[0], i0, i1, prev[1]);
      prev = [i0, i1];
    }
  }

  // ---- tyre tracks over every alley apron: road, ramp, sidewalk, down into the alley ---------------------------
  for (const ap of L.aprons) {
    const H = level.curbH, oz = ap.o[1], sw = ap.street.sidewalk;
    const yAt = (x, z) => {
      const d = -(z - ap.z) * oz;                       // distance behind the kerb line
      if (d <= 0) return Y + 0.001;
      if (d < BAND) return 0.022 + (H - 0.022) * d / BAND + 0.004;
      if (d <= sw) return H + 0.004;
      return alleyY(level, ap.alley, x, z) + 0.005;
    };
    for (const side of [-1, 1]) {
      const x0 = ap.x + side * r.range(0.72, 0.9), pts = [];
      for (let e = 2.6; e >= -(sw + 5.5); e -= 0.4) pts.push([x0 + 0.05 * Math.sin(e * 0.9 + side), ap.z + oz * e]);
      const n = pts.length; let i = 0;
      // fade in and out along its length: ribbon() reads patch.col per vertex
      const wf = () => { const t = i / (n - 1); patch.col = [0.012, 0.012, 0.013, 0.34 * Math.sin(Math.PI * Math.min(1, t * 1.15)) * (0.7 + 0.3 * vnoise(i * 0.8, side * 3 + ap.x))]; i++; return 0.27; };
      ribbon(patch, pts, wf, yAt);
    }
  }

  // ---- sidewalks: trodden-in gum, drips and spills ----------------------------------------------------------
  const YS = level.curbH + 0.003;
  const gum = (x, z) => {
    const rad = r.range(0.013, 0.03), g = r.range(0.02, 0.07), n = 6, a0 = r() * 6.28;
    patch.col = [g, g, g, r.range(0.55, 0.85)];
    const c = patch.v(x, YS, z); let first = -1, prev = -1;
    for (let i = 0; i < n; i++) {
      const t = a0 + i / n * Math.PI * 2, k = rad * r.range(0.75, 1.25);
      const v = patch.v(x + Math.cos(t) * k, YS, z + Math.sin(t) * k * 1.15);
      if (i === 0) first = v; else patch.tri(c, prev, v);
      prev = v;
    }
    patch.tri(c, prev, first);
  };
  for (const s of level.streets) for (const side of [-1, 1]) {
    const mouths = alleyMouths(level, s, side);
    for (const run of kerbRuns(level, s)) {
      const busy = s.major ? 1 : 0.55;
      for (let t = run.a0 + 3.2; t < run.b0 - 3.2; t += r.range(0.25, 1.5) / busy) {
        const corner = Math.min(t - run.a0, run.b0 - t) < 9;                   // people stand and wait at corners
        if (!corner && r.chance(0.5)) continue;
        const nearMouth = mouths.some((m) => Math.abs(t - m.t) < 5.5);
        const d = (corner || nearMouth || r.chance(0.6)) ? r.range(1.65, s.sidewalk - 0.15) : r.range(0.3, 1.4);
        const p = onStreet(s, t, side * (s.half + d));
        gum(p[0], p[1]);
        if (r.chance(0.45)) gum(p[0] + r.range(-0.3, 0.3), p[1] + r.range(-0.3, 0.3));
      }
      for (let t = run.a0 + r.range(4, 9); t < run.b0 - 4; t += r.range(5, 14)) {
        const d = r.range(1.7, s.sidewalk - 0.5), p = onStreet(s, t, side * (s.half + d));
        const R0 = r.range(0.15, 0.55);
        blob(patch, p[0], p[1], R0 * r.range(0.7, 2.2), R0, r() * 3.1, [0.02, 0.017, 0.013], r.range(0.18, 0.4), () => YS, t * 1.3 + side);
      }
    }
  }

  // ---- wet leaves: drifted into the gutters, round the tree pits, a few plastered on the road ---------------
  const leaves = B.get('@leaves');
  const leaf = (x, z, y) => {
    const k = r.int(0, 15), u0 = (k % 4) / 4, v0 = 1 - (Math.floor(k / 4) + 1) / 4, a = r() * 6.28, sz = r.range(0.035, 0.065);
    leaves.rectO(x, z, Math.cos(a), Math.sin(a), sz, sz, y, [u0, v0, u0 + 0.25, v0 + 0.25]);
  };
  for (const blk of L.blocks) {
    const ch = blk.chain;
    for (let sv = r.range(0, 1); sv < ch.total; sv += r.range(0.3, 2.2)) {
      const p = ch.evalAt(sv);
      const den = vnoise(p.x * 0.11 + 5, p.z * 0.11) * 0.7 + vnoise(p.x * 0.7, p.z * 0.7) * 0.3;
      if (den < 0.42) continue;
      const n = den > 0.62 ? r.int(2, 5) : 1;
      for (let i = 0; i < n; i++) {
        const d = Math.pow(r(), 1.8) * 0.75 + 0.03, t = r.range(-0.4, 0.4);
        leaf(p.x + p.nx * d - p.nz * t, p.z + p.nz * d + p.nx * t, Y + 0.002);
      }
    }
  }
  // matted against every storm grate
  for (const d of ctx.drains || []) for (let i = 0, n = r.int(8, 20); i < n; i++) {
    const a = r() * 6.28, q = Math.pow(r(), 1.5) * 0.9, x = d.x + Math.cos(a) * q * 1.4, z = d.z + Math.sin(a) * q * 1.4;
    if (G.surfaceAt(x, z) === 'road') leaf(x, z, Y + 0.004);
  }
  for (const tp of ctx.treePits) for (let i = 0, n = r.int(7, 16); i < n; i++) {
    const a = r() * 6.28, d = r.range(0.2, 2.1), x = tp.x + Math.cos(a) * d, z = tp.z + Math.sin(a) * d;
    if (G.surfaceAt(x, z) !== 'sidewalk') continue;
    const inPit = Math.abs(x - tp.x) < tp.size / 2 && Math.abs(z - tp.z) < tp.size / 2;
    leaf(x, z, level.curbH + (inPit ? 0.016 : 0.004));
  }
  for (const s of level.streets) for (let t = s.from + r.range(1, 6); t < s.to; t += r.range(2, 9)) {
    const p = onStreet(s, t, r.range(-s.half + 0.8, s.half - 0.8)); leaf(p[0], p[1], Y + 0.002);
  }

  // ---- alleys: wet line down the drain, patches, stains, small grates ---------------------------------------
  const iron = B.get('@iron'), uv = ctx.iron.uv;
  for (const a of level.alleys) {
    const at = a.point ?? ((o,t)=>[a.c+o,t]);
    const profile = (x,z) => a.local ? alleyY(level,a,...a.local(x,z)) : alleyY(level,a,x,z);
    const yf = (x, z) => profile(x,z) + Y + 0.002;
    // the drain line itself: a scored channel that stays wet
    const pts = []; for (let z = a.from + 2.2; z <= a.to - 2.2; z += 0.9) pts.push(at(.03*Math.sin(z*.6),z));
    ribbon(tar, pts, () => 0.045, (x, z) => profile(x,z) + Y + 0.004);
    let prev = null;
    for (let z = a.from + 1.8; z <= a.to - 1.8; z += 1.1) {
      const w = 0.35 + 0.5 * vnoise(z * 0.4, a.c);
      const al = 0.34 + 0.3 * vnoise(z * 0.23, a.c + 9);
      const vertex=(o)=>{const [x,w]=at(o,z);return patch.v(x,yf(x,w),w);};
      patch.col = [.012,.012,.014,0]; const l=vertex(-w);
      patch.col[3]=al; const m=vertex(0);
      patch.col[3]=0; const rr=vertex(w);
      if (prev) { patch.quad(prev[0], l, m, prev[1]); patch.quad(prev[1], m, rr, prev[2]); }
      prev = [l, m, rr];
    }
    for (let z = a.from + r.range(3, 6); z < a.to - 3; z += r.range(2.2, 6)) {
      const x = a.c + r.range(-1.9, 1.9), k = r();
      if (k < 0.3) { // poured concrete patch, paler
        const g = r.range(0.2, 0.3); patch.col = [g, g * 0.98, g * 0.94, r.range(0.25, 0.45)];
        const hw = r.range(0.4, 1.1), hl = r.range(0.5, 1.6);
        const x0 = Math.max(a.c - a.half + 0.05, x - hw), x1 = Math.min(a.c + a.half - 0.05, x + hw);
        const ids = [[x0,z-hl],[x0,z+hl],[x1,z+hl],[x1,z-hl]].map(([o,t])=>{const [x,w]=at(o-a.c,t);return patch.v(x,yf(x,w),w);});
        patch.quad(ids[0], ids[1], ids[2], ids[3]);
      } else if (k < 0.75) blob(patch, ...at(x-a.c,z), r.range(0.3, 1.0), r.range(0.25, 0.7), r() * 3, [0.014, 0.012, 0.01], r.range(0.3, 0.6), yf, z * 1.9);
      else blob(patch, ...at((r.chance(0.5)?1:-1)*(a.half-.25),z), 0.35, r.range(0.6, 1.6), 0, [0.03, 0.02, 0.012], 0.55, yf, z * 2.3); // rust run-off at the wall
    }
    // standing water in the dish: a level film that the sloping concrete cuts into a shoreline
    const wet = B.get('@wet');
    let pw = null;
    for (let z = a.from + 2.5; z <= a.to - 2.5; z += 0.35) {
      const n1 = vnoise(z * 0.16 + a.c, 3.3);
      const lvl = -0.064 + 0.052 * Math.max(0, n1 * 1.5 - 0.42);                 // mostly below the channel bottom: dry
      if (lvl <= -0.049) { pw = null; continue; }
      // where a level surface at lvl meets the dish, then an uneven edge either side of that
      const wn = lvl < -0.034 ? 0.28 * (lvl + 0.05) / 0.016 : lvl < -0.012 ? 0.28 + 0.92 * (lvl + 0.034) / 0.022 : 1.2;
      const wl = wn * (0.6 + 0.9 * vnoise(z * 1.3, a.c + 1.7)) + 0.03, wr = wn * (0.6 + 0.9 * vnoise(z * 1.3, a.c + 8.1)) + 0.03;
      const row = [-wl,-wl*.55,0,wr*.55,wr].map(o=>{
        const [x,w]=at(o,z);
        return wet.v(x,Math.max(lvl,alleyY(level,a,a.c+o,z))+.003,w);
      });
      if (pw) for (let i = 0; i < 4; i++) wet.quad(pw[i], row[i], row[i + 1], pw[i + 1]);
      pw = row;
    }
    for (let z = a.from + 9; z < a.to - 6; z += 17) {
      const y = alleyY(level, a, a.c, z) + 0.012, g = uv.grate;
      const p=(o,t)=>{const [x,w]=at(o,t); return [x,y,w];};
      iron.flat(p(-.2,z-.34),p(-.2,z+.34),p(.2,z+.34),p(.2,z-.34), [0, 1, 0], [[g[0], g[1]], [g[2], g[1]], [g[2], g[3]], [g[0], g[3]]]);
    }
  }
}
