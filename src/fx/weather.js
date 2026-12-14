// Where the "just after rain" weather goes in the level: steam at vents and manholes, mist lying
// in the alleys, drips off awnings and ledges, and the last drizzle under street lamps.
// Uses what other modules publish when they are loaded and falls back to the level data.

const CONE_GAIN = 0.6;     // how bright the shaft of air under a street lamp is, against the lamp's colour at 1

function xyz(v) {
  if (!v) return null;
  if (typeof v.x === 'number') return [v.x, v.y ?? 0, v.z ?? 0];
  if (v.pos) return xyz(v.pos);
  if (typeof v[0] === 'number') return [v[0], v[1] ?? 0, v[2] ?? 0];
  return null;
}

// Nearest building face to (x, z): outward normal, the point on the face, and the distance.
export function nearestWall(L, x, z) {
  let best = null, bd = 1e9;
  for (const l of L.lots || []) {
    const cx = Math.max(l.minX, Math.min(l.maxX, x)), cz = Math.max(l.minZ, Math.min(l.maxZ, z));
    const dx = x - cx, dz = z - cz; let d = Math.hypot(dx, dz), nx, nz, wx = cx, wz = cz, inside = false;
    if (d < 1e-4) {                                       // inside the footprint: use the closest face
      const a = x - l.minX, b = l.maxX - x, c = z - l.minZ, e = l.maxZ - z; d = Math.min(a, b, c, e); inside = true;
      if (d === a) { nx = -1; nz = 0; wx = l.minX; } else if (d === b) { nx = 1; nz = 0; wx = l.maxX; } else if (d === c) { nx = 0; nz = -1; wz = l.minZ; } else { nx = 0; nz = 1; wz = l.maxZ; }
    } else { nx = dx / d; nz = dz / d; }
    if (d < bd) { bd = d; best = { nx, nz, wx, wz, d, inside }; }
  }
  return best;
}

// The street module sets a manhole cover or two into every intersection but does not publish
// where. Its positions come from G.rng.fork('street').fork('iron'), drawn in a fixed order
// (src/world/street/ironwork.js), so the same draws here land on the same covers. If that code
// changes, the steam ends up a few metres from a cover but still inside the intersection.
function guessIntersectionManholes(G) {
  const r = G.rng.fork('street').fork('iron'), out = [];
  for (const it of G.level.intersections || []) {
    const x = it.x + r.range(-2.5, 2.5), z = it.z + r.range(-2.5, 2.5); r();
    out.push({ x, z });
    if (r.chance(0.7)) { r.range(-0.8, 0.8); r.range(-0.8, 0.8); r(); }
  }
  return out;
}

export function placeLevelWeather(G, A) {
  const L = G.level, r = G.rng.fork('fx-weather');
  const out = { vents: 0, drips: 0, lamps: 0, mist: 0 };
  const inPlay = (x, z) => Math.abs(x) < 160 && Math.abs(z) < 142;

  // ---- steam ----------------------------------------------------------------------------------
  const published = [];
  for (const m of [G.props, G.buildings]) if (m && Array.isArray(m.steamVents)) for (const v of m.steamVents) { const p = xyz(v); if (p) published.push({ p, v }); }
  for (const { p, v } of published) {
    // A published vent is only a point. Work out which wall it sits on, so a wall vent blows out
    // of the wall instead of up through it, and the steam fades where it meets the brick.
    const w = nearestWall(L, p[0], p[2]);
    let dir = Array.isArray(v.dir) ? v.dir : undefined, plane = Array.isArray(v.plane) ? v.plane : undefined, x = p[0], z = p[2], up;
    if (w && w.d < 2.4) {
      if (!plane) plane = [w.nx, 0, w.nz, -(w.nx * w.wx + w.nz * w.wz)];
      if (p[1] - G.gradeY(p[0], p[2]) > 1) {
        if (!dir) { dir = [w.nx * 0.78, 0.5, w.nz * 0.78]; up = 1.3; }
        if (w.inside || w.d < 0.15) { x = w.wx + w.nx * 0.15; z = w.wz + w.nz * 0.15; }
      }
    }
    A.steamVent(x, p[1], z, { strength: v.strength ?? (p[1] - G.gradeY(p[0], p[2]) > 1 ? 0.8 : 1.2), dir, plane, up });
    out.vents++;
  }
  {
    // Alleys nobody put a vent in: ground grates and wall vents on alternating sides.
    for (const a of L.alleys || []) {
      if (published.some(({ p }) => Math.abs(p[0] - a.c) <= a.half + 0.5 && p[2] >= a.from && p[2] <= a.to)) continue;
      const len = a.to - a.from;
      const spots = [[0.12, 0.0, 1.2], [0.3, 2.7, 0.8], [0.5, 0.0, 1.4], [0.68, 3.1, 0.8], [0.86, 0.0, 1.3]];
      spots.forEach(([f, y, strength], i) => {
        const side = (i % 2 ? 1 : -1) * (r() < 0.5 ? 1 : -1), z = a.from + len * (f + (r() - 0.5) * 0.08);
        if (y > 0) {
          const x = a.c + side * (a.half - 0.05);
          A.steamVent(x, G.gradeY(x, z) + y, z, { strength, dir: [-side * 0.75, 0.55, 0], up: 1.3, plane: [-side, 0, 0, side * x] });
        } else {
          const xw = a.c + side * a.half;
          const x = a.c + side * (a.half - 1.0);
          A.steamVent(x, G.groundY(x, z), z, { strength, plane: [-side, 0, 0, side * xw] });
        }
        out.vents++;
      });
    }
  }
  // Manholes in the road. Best: the street module's own list (G.street.manholes, not published at
  // the time of writing). Next best: the covers the street module puts in every intersection,
  // re-derived from its seeded stream (see guessIntersectionManholes). Without a street module
  // there are no covers to match, so a fixed few spots in the lanes.
  const holes = G.street && Array.isArray(G.street.manholes) ? G.street.manholes : null;
  if (holes && holes.length) {
    holes.forEach((h, i) => { const p = xyz(h); if (p && (i % 3 === 1) && inPlay(p[0], p[2])) { A.steamVent(p[0], p[1], p[2], { strength: 0.6 + 0.6 * r() }); out.vents++; } });
  } else if (G.street) {
    for (const h of guessIntersectionManholes(G)) {
      if (!r.chance(0.62) || !inPlay(h.x, h.z)) continue;
      A.steamVent(h.x, G.gradeY(h.x, h.z) + 0.01, h.z, { strength: 0.9 + 0.6 * r(), radius: 0.3 }); out.vents++;
    }
  } else {
    for (const [x, z] of [[-63, 1.65], [-21, -4.95], [33, 4.95], [71, -1.65], [1.75, -47], [-1.75, 43], [-98.25, -22], [101.75, 26]]) {
      A.steamVent(x, G.gradeY(x, z) + 0.01, z, { strength: 0.6 + 0.6 * r() }); out.vents++;
    }
  }

  // ---- mist in the alleys ---------------------------------------------------------------------
  for (const a of L.alleys || []) { A.mist(a.c - a.half + 0.3, a.c + a.half - 0.3, a.from + 1, a.to - 1, { density: 0.3, alpha: 0.15, size: 0.9 }); out.mist++; }

  // ---- drips ----------------------------------------------------------------------------------
  // Awning edges and first-floor ledges along shop fronts; pipes and fire escapes in the alleys.
  for (const lot of L.lots || []) {
    if (lot.outer) continue;
    for (const face of lot.fronts || []) {
      const alongX = face === 'N' || face === 'S';
      const lo = alongX ? lot.minX : lot.minZ, hi = alongX ? lot.maxX : lot.maxZ;
      const wall = face === 'N' ? lot.minZ : face === 'S' ? lot.maxZ : face === 'W' ? lot.minX : lot.maxX;
      const sign = face === 'N' || face === 'W' ? -1 : 1;
      const n = Math.max(1, Math.round((hi - lo) / 4.5));
      for (let i = 0; i < n; i++) {
        const t = lo + 0.8 + r() * Math.max(0.1, hi - lo - 1.6);
        const retail = lot.groundFloor === 'retail' && face === lot.fronts[0];
        const outD = retail && r() < 0.6 ? 1.0 + 0.5 * r() : 0.12 + 0.3 * r();
        const y = outD > 0.9 ? 2.75 + 0.3 * r() : (r() < 0.5 ? 4.6 : 3.2 + 4 * r());
        const x = alongX ? t : wall + sign * outD, z = alongX ? wall + sign * outD : t;
        A.drip(x, y + (lot.grade ?? 0), z, {}); out.drips++;
      }
    }
  }

  // ---- drizzle under the street lamps ---------------------------------------------------------
  let lamps = G.street && Array.isArray(G.street.lamps) ? G.street.lamps : null;
  if (!lamps && G.render && Array.isArray(G.render.lights)) lamps = G.render.lights.filter((h) => h && h.pos && h.pos.y - G.gradeY(h.pos.x, h.pos.z) > 5 && h.intensity > 150);
  if (lamps) {
    let k = 0;
    for (const l of lamps) {
      const p = xyz(l); if (!p || !inPlay(p[0], p[2]) || !(p[1] - G.gradeY(p[0], p[2]) > 3)) continue;
      if (k++ > 170) break;
      A.drizzle(p[0], p[1], p[2], { count: 12 }); out.lamps++;
    }
  }

  // ---- the lit air under every street lamp ----------------------------------------------------
  // One faint card per lamp, in the lamp's own colour, standing in the direction the lamp points.
  out.cones = 0;
  if (lamps && A.cone) {
    for (const l of lamps) {
      const p = xyz(l); if (!p || !inPlay(p[0], p[2]) || !(p[1] - G.gradeY(p[0], p[2]) > 2.5)) continue;
      const h = l.light || l, col = h.color && typeof h.color.r === 'number' ? h.color : null;
      if (h.on === false) continue;
      let cr = 1, cg = 0.48, cb = 0.16; if (col) { cr = col.r; cg = col.g; cb = col.b; }
      const floorY = G.groundY(p[0], p[2]), tall = p[1] - floorY > 6;
      let d = h.type === 'spot' && h.dir && h.dir.y < -0.3 ? [h.dir.x, h.dir.y, h.dir.z] : [0, -1, 0];
      const len = (p[1] - floorY) / -d[1] * 1.04, gain = tall ? CONE_GAIN : CONE_GAIN * 0.6;
      A.cone(p[0], p[1] - 0.05, p[2], d, len, tall ? len * 0.95 : len * 1.25, cr * gain, cg * gain, cb * gain, { neck: tall ? 0.07 : 0.12, maxDist: tall ? 150 : 80 });
      out.cones++;
    }
  }

  // ---- the last drops: rings opening now and then on standing water ----------------------------
  out.rings = 0;
  const depth = G.mats && typeof G.mats.puddleAt === 'function' ? (x, z) => { const v = G.mats.puddleAt(x, z); return Number.isFinite(v) ? v : 0; } : null;
  if (depth && A.puddleRing) {
    for (let i = 0; i < 9000 && out.rings < 1100; i++) {
      const x = r.range(-150, 150), z = r.range(-132, 132);
      if (G.surfaceAt && G.surfaceAt(x, z) !== 'road') continue;
      if (depth(x, z) < 0.5) continue;
      A.puddleRing(x, z, { floorY: G.groundY(x, z) + 0.004 }); out.rings++;
    }
  }
  // Branches go on dripping long after the rain: drops under every street tree.
  out.treeDrips = 0;
  const pits = G.street && Array.isArray(G.street.treePits) ? G.street.treePits : null;
  if (pits) {
    for (const t of pits) {
      const p = xyz(t); if (!p || !inPlay(p[0], p[2])) continue;
      for (let i = 0; i < 4; i++) {
        const a = r() * 6.2832, rr = 0.5 + 2.1 * Math.sqrt(r());
        A.drip(p[0] + Math.cos(a) * rr, 3.2 + 2.2 * r(), p[2] + Math.sin(a) * rr, { period: 1.6 + 3.5 * r(), skip: 0.4 }); out.treeDrips++;
      }
    }
  }

  // ---- water still running along the gutters toward the corners --------------------------------
  out.gutters = 0;
  if (A.gutter) {
    for (const s of L.streets || []) {
      const alongX = s.axis === 'x';
      const cuts = (L.intersections || []).filter((it) => Math.abs((alongX ? it.z : it.x) - s.c) < 1).map((it) => [(alongX ? it.x : it.z), (alongX ? it.halfX : it.halfZ) || 8]).sort((a, b) => a[0] - b[0]);
      for (let i = 0; i + 1 < cuts.length; i++) {
        const a = cuts[i][0] + cuts[i][1] + 1.5, b = cuts[i + 1][0] - cuts[i + 1][1] - 1.5, mid = (a + b) / 2; if (!(b - a > 6)) continue;
        for (const side of [-1, 1]) {
          const k = s.c + side * (s.half - 0.14);
          for (const [from, to] of [[mid, a], [mid, b]]) {
            if (alongX) A.gutter(from, k, to, k, { density: 0.42 }); else A.gutter(k, from, k, to, { density: 0.42 });
            out.gutters++;
          }
        }
      }
    }
  }
  return out;
}
