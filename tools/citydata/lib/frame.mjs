// The game frame: how a point on the Earth (WGS84 longitude, latitude) becomes a game position (x, z) in metres.
//
//   1. A transverse Mercator projection centred on the frame origin (scale 1, WGS84 ellipsoid) gives local
//      easting E and northing N in metres. Scale distortion is below 1e-6 within 10 km of the origin, so the
//      whole of New York City is true to scale at well under a millimetre per metre.
//   2. A rotation by the grid bearing lines the Manhattan street grid up with the game axes:
//        +x = crosstown toward the East Side, -z = uptown along the avenues, +y = up.
//
// x = E cos b - N sin b,   z = -(E sin b + N cos b),   b = the avenues' uptown bearing (clockwise from true north).
// The map has determinant -1 (a rotation and the -z flip), because the game frame's -z is "north".
import proj4 from 'proj4';

const DEG = Math.PI / 180;

export class Frame {
  /** @param {{ origin: { lat: number, lon: number }, gridBearingDeg: number, tileSize: number, elevation?: { navd88AtY0M: number } }} def */
  constructor(def) {
    const { origin, gridBearingDeg, tileSize } = def;
    for (const [k, v] of Object.entries({ 'origin.lat': origin?.lat, 'origin.lon': origin?.lon, gridBearingDeg, tileSize })) {
      if (!Number.isFinite(v)) throw new Error(`frame: ${k} must be a finite number, got ${v}`);
    }
    if (tileSize <= 0) throw new Error(`frame: tileSize must be positive, got ${tileSize}`);
    this.def = def;
    this.origin = origin;
    this.bearing = gridBearingDeg * DEG;
    this.tileSize = tileSize;
    this.navd88AtY0M = def.elevation?.navd88AtY0M ?? 0;
    this._cos = Math.cos(this.bearing);
    this._sin = Math.sin(this.bearing);
    this._proj = proj4('WGS84', localTM(origin));
  }

  /** WGS84 lon/lat (degrees) -> local easting/northing (metres). */
  toEN(lon, lat) { return this._proj.forward([lon, lat]); }
  fromEN(e, n) { return this._proj.inverse([e, n]); }

  /** WGS84 lon/lat (degrees) -> game [x, z] (metres). */
  toGame(lon, lat) {
    const [e, n] = this._proj.forward([lon, lat]);
    return [e * this._cos - n * this._sin, -(e * this._sin + n * this._cos)];
  }

  /** game [x, z] -> WGS84 [lon, lat]. */
  toLonLat(x, z) {
    // inverse of the orthonormal map above: E = x cos b - z sin b, N = -x sin b - z cos b
    const e = x * this._cos - z * this._sin, n = -x * this._sin - z * this._cos;
    return this._proj.inverse([e, n]);
  }

  /** NAVD88 elevation in metres -> game y. */
  elevationToY(navd88M) { return navd88M - this.navd88AtY0M; }

  /** The tile [i, j] that owns game point (x, z). Tiles are half-open: [i*T, (i+1)*T) x [j*T, (j+1)*T). */
  tileOf(x, z) { return [Math.floor(x / this.tileSize), Math.floor(z / this.tileSize)]; }

  tileBounds(i, j) {
    const T = this.tileSize;
    return { minX: i * T, maxX: (i + 1) * T, minZ: j * T, maxZ: (j + 1) * T };
  }

  /** Every tile overlapping a game-space rectangle, in row-major order (j, then i). */
  tilesIn({ minX, maxX, minZ, maxZ }) {
    if (!(maxX > minX && maxZ > minZ)) throw new Error(`frame: empty rectangle ${JSON.stringify({ minX, maxX, minZ, maxZ })}`);
    const T = this.tileSize, out = [];
    for (let j = Math.floor(minZ / T); j < Math.ceil(maxZ / T); j++) {
      for (let i = Math.floor(minX / T); i < Math.ceil(maxX / T); i++) out.push([i, j]);
    }
    return out;
  }

  /** A game-space rectangle as a closed lon/lat ring (counter-clockwise on the map), grown by `pad` metres. */
  rectToLonLatRing({ minX, maxX, minZ, maxZ }, pad = 0) {
    const c = [[minX - pad, maxZ + pad], [maxX + pad, maxZ + pad], [maxX + pad, minZ - pad], [minX - pad, minZ - pad]];
    const ring = c.map(([x, z]) => this.toLonLat(x, z));
    if (ringAreaLonLat(ring) < 0) ring.reverse();
    ring.push(ring[0]);
    return ring;
  }
}

export const tileKey = (i, j) => `${i}_${j}`;

export function parseTileKey(key) {
  const m = /^(-?\d+)_(-?\d+)$/.exec(key);
  if (!m) throw new Error(`bad tile key "${key}" (expected "<i>_<j>")`);
  return [Number(m[1]), Number(m[2])];
}

function localTM({ lat, lon }) {
  return `+proj=tmerc +lat_0=${lat} +lon_0=${lon} +k=1 +x_0=0 +y_0=0 +ellps=WGS84 +units=m +no_defs`;
}

function ringAreaLonLat(r) {
  let a = 0;
  for (let k = 0; k < r.length; k++) { const [x0, y0] = r[k], [x1, y1] = r[(k + 1) % r.length]; a += x0 * y1 - x1 * y0; }
  return a / 2;
}
