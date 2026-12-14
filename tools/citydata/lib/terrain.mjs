// Stage 2, terrain: the street-grade surface, one height grid per tile, from the city's road spot elevations.
//
// WHAT IT IS. The height of the street network at grade (roadways, plazas and paths that the centreline (CSCL) maps
// at level 0) as one smooth surface y(x, z) in the game frame. It is what roads, sidewalks, building bases and props
// stand on. Structures are not part of it: ramps, viaducts, tunnels, the rail cut and raised parks have their own
// heights (the elevation layer's bridge points, CSCL level codes) and are built on top of it later.
//
// HOW. From the elevation layer's spot points (road surface at the roadbed centre: at intersections, mid-block and
// every 200 ft; Capture_Rules.md):
//   1. classify  A spot belongs to its nearest centreline within SNAP. It is a grade candidate when that centreline
//                is at grade at both ends; otherwise it is `off_grade` (on a ramp or deck) or `off_centreline`.
//   2. screen    Each candidate is compared with a robust plane fitted to the other candidates within RADIUS
//                (Wendland weights, Tukey biweight). Farther than BLUNDER from it, it is `inconsistent`: a spot on a
//                structure that the level codes do not show (Dyer Avenue under the bus-terminal ramps), on the
//                roadbed beside a street rather than of it, or a data error. Every rejection is listed in the report.
//   3. surface   At each grid node: the weighted least-squares plane through the accepted (`grade`) spots near it
//                (moving least squares with Wendland C2 weights; fitPlane). The support adapts to the survey: SCALE
//                times the distance to the NEIGHBOURS-th nearest accepted spot, kept between MIN_RADIUS and RADIUS,
//                so dense surveys keep their detail and sparse ones are still bridged. No accepted spot within
//                RADIUS: no value.
//
// WHY THIS METHOD. Measured on Midtown West: the screen accepts 1357 of the 1390 candidates of the region and its
// halo, and each of the 791 accepted spots inside the region is predicted from all the others (leave-one-out):
//   this surface                                 RMS 0.201 m, worst 1.03 m
//   a thin-plate spline (60 neighbours)          RMS 0.234 m, worst 3.20 m
//   a triangulated (TIN) surface                 RMS 0.248 m, worst 3.30 m
//   this surface with a fixed 100 m support      RMS 0.263 m, worst 2.54 m
//   any of them without the screen               RMS 0.98-1.20 m, worst 13 m
// The spots are ASPRS vertical Class 2 at 1"=100' (Capture_Rules.md), so about 0.2 m is what the survey itself
// supports. The surface also reproduces a uniform grade to 0.04 cm (test/terrain.test.mjs), so a straight street
// gets no bumps from the method. It is a small numeric routine with no suitable maintained library in this
// toolchain, so it is written here and tested.
//
// Where configured, the last step blends bare-earth residuals off the road (fusion.mjs).
// LOCALITY. The survey fit reads within 2 RADIUS + SNAP, plus the LiDAR smoothing halo. Every sum runs over
// points in id order. A tile is built from its own raw data and its 8 neighbours' (HALO), so a tile is the same
// whichever region builds it, and the nodes two tiles share are bit-identical (validation checks both).
import { FUSION, fuseTerrain } from './fusion.mjs';
import { gridHeight } from '../../../src/core/terrain.js';   // (the game's sampler: the pipeline samples as the game does)

/**
 * Parameters: method choices, each measured on Midtown West by the leave-one-out RMS above (791 spots; 0.201 m
 * with these values). `method` names the algorithm version.
 */
export const TERRAIN = Object.freeze({
  method: 'grade-mls/1',
  // grid spacing. The surface has no detail shorter than minRadiusM (40 m), so bilinear sampling of a 4 m grid
  // differs from it by millimetres; validation measures the stored grid against the spots end to end
  cellM: 4,
  // the screen's radius, and the surface's largest support: no value farther than this from every accepted spot.
  // 80 m: RMS 0.234 m, 99.30% of land nodes have a value; 100 m: 0.201 m, 99.54%; 120 m: 0.214 m, 99.62%. The
  // land 100 m leaves out is waterfront more than 100 m from the nearest street spot
  radiusM: 100,
  // the surface's support: scale x the distance to the n-th nearest accepted spot, at least minRadiusM.
  // RMS (worst) by n and scale: (6, 1) 0.220 (1.55); (8, 1) 0.209 (1.33); (12, 1) 0.203 (1.21); (6, 1.25) 0.203
  // (1.36); (8, 1.25) 0.201 (1.03); (10, 1.25) 0.204 (1.28); (8, 1.5) 0.220 (2.47); a support that reaches fewer
  // spots follows a uniform grade less closely (2 cm off with (6, 1)). The floor: 15 m 0.198, 40 m 0.201, 60 m
  // 0.203; 40 m keeps survey noise (about 0.2 m) from becoming bumps shorter than that
  supportNeighbours: 8,
  supportScale: 1.25,
  minRadiusM: 40,
  // a spot belongs to a centreline within this distance. The capture rules put spots on the centreline; consistent
  // spots in Midtown West sit up to 4.9 m off it (Broadway plaza, the greenway), and the tunnel-approach spots beside
  // W 41st St 5.7 m and more. RMS 0.199-0.201 m for 3 to 8 m
  snapM: 5,
  // a candidate farther than this from the robust fit of its neighbours is rejected: 5 times the leave-one-out RMS.
  // Of 1390 candidates, 0.75 m rejects 42 (RMS 0.196 m: 9 more spots for 0.005 m), 1 m 33 (0.201), 1.5 m 25
  // (0.232 m: it lets the W 41st St spots beside the bus terminal through), 2 m 23 (0.263)
  blunderM: 1,
  // Tukey biweight cut-off of the screening fit: a neighbour this far off its plane has no say. RMS 0.239 m with
  // 1 m (too few neighbours keep a say), 0.199-0.203 m from 1.5 to 3 m
  tukeyM: 2,
  // iterations of the reweighted screening fit, fixed for determinism: 3 and 5 differ from 10 by one spot, 20 by none
  irlsIterations: 10,
  // a candidate with fewer neighbours than this within RADIUS cannot be checked: kept, and reported as unscreened
  minNeighbours: 3,
  // slope regularisation, as a share of the spread of the spots (the trace of their weighted position covariance),
  // added to both slope directions. Where spots surround a node it changes the slope by about 1% and the height by
  // well under a millimetre; where they nearly line up, as along the shore or one street, it stops the plane tilting
  // on noise across the line. Over the Hudson, up to RADIUS from the shore spots, the surface stays within -1.7 to
  // 4.1 m NAVD88 with 0.01 (RMS 0.201 m); without it it swings from -43 to 25 m (RMS 0.199 m); with 0.03 the RMS
  // is 0.244 m and the worst spot 3.96 m off
  slopeRidge: 0.01,
});

/** The layers the terrain reads, from the tile and from its neighbours within HALO tiles. */
export const TERRAIN_INPUTS = ['elevation', 'streets'];
// Calibration uses the survey only. The fusion kernel also needs water polygons across tile boundaries.
export const terrainLayers = registry => registry.rasters?.lidar ? [...TERRAIN_INPUTS, 'water'] : TERRAIN_INPUTS;
export const HALO = 1;

/** Throws unless the terrain of a tile can be built from the tile and its HALO neighbours (see LOCALITY). */
export function checkTerrainFrame(tileSize, p = TERRAIN) {
  const reach = 2 * p.radiusM + p.snapM + Math.ceil(2 * FUSION.smoothM / p.cellM) * p.cellM;
  if (reach > HALO * tileSize) throw new Error(`terrain: data within ${reach} m of a node is needed, more than ${HALO} tile(s) of ${tileSize} m: raise HALO or lower radiusM`);
  if (tileSize % p.cellM !== 0) throw new Error(`terrain: cellM ${p.cellM} does not divide tileSize ${tileSize}`);
}

const wendland = (d, R) => {
  if (d >= R) return 0;
  const r = d / R, u = 1 - r;
  return u * u * u * u * (4 * r + 1);
};

function segmentDistance(px, pz, [ax, az], [bx, bz]) {
  const dx = bx - ax, dz = bz - az, L = dx * dx + dz * dz;
  const t = L === 0 ? 0 : Math.max(0, Math.min(1, ((px - ax) * dx + (pz - az) * dz) / L));
  return Math.hypot(px - ax - t * dx, pz - az - t * dz);
}

function linesDistance(px, pz, lines) {
  let d = Infinity;
  for (const l of lines) for (let k = 1; k < l.length; k++) d = Math.min(d, segmentDistance(px, pz, l[k - 1], l[k]));
  return d;
}

/**
 * Weighted least-squares plane through points { x, z, h } with weights w, fitted about their weighted centre: the
 * height there is their weighted mean, and the slopes come from their weighted covariance, with `ridge` times its
 * trace added to both slope directions (terrain.mjs, slopeRidge). Returns { a, bx, bz } with a the plane's height at
 * (px, pz), or null when every weight is zero.
 */
export function fitPlane(px, pz, pts, w, ridge) {
  let S = 0, X = 0, Z = 0, H = 0;
  for (let k = 0; k < pts.length; k++) {
    const wk = w[k];
    if (wk > 0) { S += wk; X += wk * pts[k].x; Z += wk * pts[k].z; H += wk * pts[k].h; }
  }
  if (S === 0) return null;
  const mx = X / S, mz = Z / S, mh = H / S;
  let Cxx = 0, Cxz = 0, Czz = 0, Cxh = 0, Czh = 0;
  for (let k = 0; k < pts.length; k++) {
    const wk = w[k];
    if (!(wk > 0)) continue;
    const u = pts[k].x - mx, v = pts[k].z - mz, e = pts[k].h - mh;
    Cxx += wk * u * u; Cxz += wk * u * v; Czz += wk * v * v; Cxh += wk * u * e; Czh += wk * v * e;
  }
  const r = ridge * (Cxx + Czz), A = Cxx + r, C = Czz + r, det = A * C - Cxz * Cxz;
  // one point, or several at one place: no slope can be fitted, the plane is level
  const bx = det > 0 ? (C * Cxh - Cxz * Czh) / det : 0, bz = det > 0 ? (A * Czh - Cxz * Cxh) / det : 0;
  return { a: mh + bx * (px - mx) + bz * (pz - mz), bx, bz };
}

/** The points of `pts` (id order) within R of (x, z), excluding `skip`, and their Wendland weights. */
function near(pts, x, z, R, skip) {
  const out = [], w = [];
  for (const q of pts) {
    if (q === skip) continue;
    const d = Math.hypot(q.x - x, q.z - z);
    if (d < R) { out.push(q); w.push(wendland(d, R)); }
  }
  return { pts: out, w };
}

/**
 * The surface's support radius at a point, from the distances to the accepted spots within RADIUS: SCALE x the
 * NEIGHBOURS-th smallest, kept between MIN_RADIUS and RADIUS. It is continuous in the point, so the surface is.
 */
export function supportRadius(distances, p = TERRAIN) {
  if (distances.length < p.supportNeighbours) return p.radiusM;
  const kth = distances.slice().sort((a, b) => a - b)[p.supportNeighbours - 1];
  return Math.min(p.radiusM, Math.max(p.minRadiusM, p.supportScale * kth));
}

/** Surface height (NAVD88 m) at (x, z) from the accepted spots, or null when none is within RADIUS. */
export function surfaceAt(accepted, x, z, p = TERRAIN, skip = null) {
  const pts = [], d = [];
  for (const q of accepted) {
    if (q === skip) continue;
    const dq = Math.hypot(q.x - x, q.z - z);
    if (dq < p.radiusM) { pts.push(q); d.push(dq); }
  }
  const R = supportRadius(d, p);
  const f = fitPlane(x, z, pts, d.map((dq) => wendland(dq, R)), p.slopeRidge);
  return f ? f.a : null;
}

/**
 * Steps 1 and 2 for the spots that matter to an area. `spots` are elevation features of kind 'spot' and `streets`
 * street features, each in id order and complete within 2 RADIUS + SNAP of `area` ({ minX, maxX, minZ, maxZ }).
 * Returns { accepted, verdicts } where accepted are { x, z, h, id } (h = NAVD88 m) for every grade spot within
 * RADIUS of the area, and verdicts maps the id of every spot inside the area to { use, streetId, screened }.
 */
export function classifySpots(spots, streets, area, p = TERRAIN) {
  const R = p.radiusM, within = (x, z, m) => x >= area.minX - m && x <= area.maxX + m && z >= area.minZ - m && z <= area.maxZ + m;
  // step 1, for every spot the screen of a needed spot can see
  const candidates = [], verdicts = new Map();
  for (const s of spots) {
    const [x, z] = s.position;
    if (!within(x, z, 2 * R)) continue;
    let best = null;
    for (const st of streets) {
      const [x0, z0, x1, z1] = st.bbox;
      if (x < x0 - p.snapM || x > x1 + p.snapM || z < z0 - p.snapM || z > z1 + p.snapM) continue;
      const d = linesDistance(x, z, st.lines);
      if (d <= p.snapM && (!best || d < best.d)) best = { d, st };       // ties: the lower id, which comes first
    }
    const use = !best ? 'off_centreline' : best.st.level.from === 0 && best.st.level.to === 0 ? 'candidate' : 'off_grade';
    const v = { use, streetId: best ? best.st.id : null, screened: false };
    if (use === 'candidate') candidates.push({ x, z, h: s.navd88M, id: s.id, v });
    else if (within(x, z, 0)) verdicts.set(s.id, v);
  }
  // step 2, for the candidates the surface over the area can see
  const accepted = [];
  for (const c of candidates) {
    if (!within(c.x, c.z, R)) continue;
    const n = near(candidates, c.x, c.z, R, c);
    let fit = null;
    if (n.pts.length >= p.minNeighbours) {
      const rw = n.w.slice();
      for (let it = 0; it < p.irlsIterations; it++) {
        const f = fitPlane(c.x, c.z, n.pts, rw, p.slopeRidge);
        if (!f) break;                                             // every neighbour is off the plane: keep the last fit
        fit = f;
        for (let k = 0; k < n.pts.length; k++) {
          const r = (n.pts[k].h - (f.a + f.bx * (n.pts[k].x - c.x) + f.bz * (n.pts[k].z - c.z))) / p.tukeyM;
          rw[k] = Math.abs(r) < 1 ? n.w[k] * (1 - r * r) ** 2 : 0;
        }
      }
    }
    c.v.screened = fit !== null;
    c.v.use = fit && Math.abs(c.h - fit.a) > p.blunderM ? 'inconsistent' : 'grade';
    if (c.v.use === 'grade') accepted.push({ x: c.x, z: c.z, h: c.h, id: c.id });
    if (within(c.x, c.z, 0)) verdicts.set(c.id, c.v);
  }
  return { accepted, verdicts };
}

const cm = (m) => Math.round(m * 100) / 100;

/**
 * The terrain of tile (i, j). `elevation` and `streets` are the features of the tile and its HALO neighbours (id
 * order, no duplicates); `frame` converts NAVD88 to game y. Returns { terrain, issues } where terrain is the tile's
 * `terrain` document and issues lists [code, id] for the spots anchored in the tile that were not used.
 */
export function buildTerrain({ frame, i, j, elevation, streets, lidar, water = [], p = TERRAIN }) {
  checkTerrainFrame(frame.tileSize, p);
  const area = frame.tileBounds(i, j);
  const spots = elevation.filter((e) => e.kind === 'spot');
  const halo = lidar ? Math.ceil(2 * FUSION.smoothM / p.cellM) * p.cellM : 0;
  const { accepted, verdicts } = classifySpots(spots, streets, {
    minX: area.minX - halo, maxX: area.maxX + halo, minZ: area.minZ - halo, maxZ: area.maxZ + halo,
  }, p);

  const n = frame.tileSize / p.cellM + 1, yCm = new Array(n * n);
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) {
    const h = surfaceAt(accepted, area.minX + c * p.cellM, area.minZ + r * p.cellM, p);
    yCm[r * n + c] = h === null ? null : Math.round(frame.elevationToY(h) * 100);
  }

  const grid = { x0: area.minX, z0: area.minZ, cellM: p.cellM, cols: n, rows: n, yCm };
  const stats = lidar && fuseTerrain({
    grid, sample: lidar, streets, accepted, water, distance: linesDistance,
    base: (x, z) => surfaceAt(accepted, x, z, p),
  });
  const issues = [], points = [];
  const owned = spots.filter((s) => frame.tileOf(s.position[0], s.position[1]).join('_') === `${i}_${j}`);
  for (const s of owned) {
    const v = verdicts.get(s.id);
    const [x, z] = s.position, h = surfaceAt(accepted, x, z, p);
    const pt = { id: s.id, use: v.use, streetId: v.streetId, residualM: h === null ? null : cm(s.navd88M - h) };
    if (v.use === 'grade') {
      if (lidar) {
        const dem = lidar(x, z);
        pt.lidarDifferenceM = dem === null ? null : cm(dem - s.navd88M);
      }
      const loo = surfaceAt(accepted, x, z, p, accepted.find((q) => q.id === s.id));
      pt.looM = loo === null ? null : cm(s.navd88M - loo);
      if (!v.screened) issues.push(['terrain.spot_unscreened', s.id]);
    } else {
      issues.push([`terrain.spot_${v.use}`, s.id]);
    }
    points.push(pt);
  }
  return {
    terrain: {
      method: lidar ? p.method + '+lidar/1' : p.method,
      params: { ...Object.fromEntries(Object.entries(p).filter(([k]) => k !== 'method')), ...(lidar && { lidar: FUSION }) },
      ...(stats && { lidar: stats }),
      grid,
      spots: points,
    },
    issues,
  };
}

/** Game y (metres) at (x, z) by bilinear interpolation of a tile's terrain grid (gridHeight); null outside it or next to a gap. */
export function sampleTerrain(terrain, x, z) {
  const g = terrain.grid;
  return gridHeight(g, (k) => g.yCm[k], x, z);
}
