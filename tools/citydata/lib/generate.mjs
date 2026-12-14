// Stage 3, generate: game content from the built tiles. It reads only citydata/build/tiles, and writes only what
// passes validation.
//
// Today it writes one thing: the terrain asset of a region (public/assets/world/terrain/<region>.json + .bin), which
// the game loads at run time (src/core/terrain.js in the browser, godot/scripts/world/terrain.gd in Godot). The tiles'
// grids are merged into one grid covering the region's bounds, and the result is read back with the game's own
// reader and compared with the pipeline's sampling before it is returned. Same tiles, same bytes.
import { createHash } from 'node:crypto';
import { parseTerrain, TERRAIN_SCHEMA } from '../../../src/core/terrain.js';
import { sampleTerrain } from './terrain.mjs';
import { tileKey } from './frame.mjs';

/** The asset's marker for a node with no data (the survey does not reach it). Heights are int16 centimetres. */
export const NO_DATA = -32768;
const sha256 = (b) => createHash('sha256').update(b).digest('hex');

/**
 * The terrain asset of a region: { header, bin } (bin a Buffer). `region` is { id, bounds }, `tiles` every built
 * tile overlapping the bounds, `frameDef` the frame they were built in and `frameHash` its hash. Throws when a tile
 * is missing or has no terrain, when tiles disagree on the method, or when a height does not fit the encoding.
 */
export function terrainAsset({ region, tiles, frameDef, frameHash }) {
  const T = frameDef.tileSize, byKey = new Map(tiles.map((t) => [t.tile.key, t]));
  for (const t of tiles) if (!t.terrain) throw new Error(`generate: tile ${t.tile.key} has no terrain (rebuild)`);
  const { method, params } = tiles[0].terrain, cellM = tiles[0].terrain.grid.cellM;
  for (const t of tiles) {
    if (t.terrain.method !== method || JSON.stringify(t.terrain.params) !== JSON.stringify(params)) throw new Error(`generate: tile ${t.tile.key} was built with other terrain parameters than ${tiles[0].tile.key} (rebuild the region)`);
  }

  // the region's bounds, out to the cell grid (tile corners are multiples of the cell, so nodes line up with theirs)
  const b = region.bounds;
  const x0 = Math.floor(b.minX / cellM) * cellM, z0 = Math.floor(b.minZ / cellM) * cellM;
  const cols = Math.ceil(b.maxX / cellM) - x0 / cellM + 1, rows = Math.ceil(b.maxZ / cellM) - z0 / cellM + 1;

  // a node on a tile edge is in the tiles on both sides (identical: validation checks the seams); take the first built
  const owners = (v) => (v % T === 0 ? [v / T, v / T - 1] : [Math.floor(v / T)]);
  const nodeOf = (x, z) => {
    for (const i of owners(x)) for (const j of owners(z)) {
      const t = byKey.get(tileKey(i, j));
      if (!t) continue;
      const g = t.terrain.grid;
      return g.yCm[((z - g.z0) / cellM) * g.cols + (x - g.x0) / cellM];
    }
    throw new Error(`generate: no built tile holds the terrain node (${x}, ${z}) of region ${region.id} (build the region)`);
  };
  const cm = new Int16Array(cols * rows);
  let noData = 0, min = Infinity, max = -Infinity;
  for (let r = 0; r < rows; r++) for (let c = 0; c < cols; c++) {
    const x = x0 + c * cellM, z = z0 + r * cellM, v = nodeOf(x, z);
    if (v === null) { cm[r * cols + c] = NO_DATA; noData++; continue; }
    if (!Number.isInteger(v) || v <= NO_DATA || v > 32767) throw new Error(`generate: terrain node (${x}, ${z}) is ${v} cm, outside what int16 centimetres hold`);
    cm[r * cols + c] = v; min = Math.min(min, v); max = Math.max(max, v);
  }
  const bin = Buffer.alloc(cm.length * 2);
  for (let k = 0; k < cm.length; k++) bin.writeInt16LE(cm[k], 2 * k);

  const inputs = [...new Set(tiles.flatMap((t) => t.terrain.inputs.map((e) => `${e.source}/${e.tile}:${e.sha256}`)))].sort();
  const sources = {};
  for (const id of [...new Set(tiles.flatMap(t => t.terrain.inputs.map(e => e.source)))].sort()) {
    const { sha256: hash, ...metadata } = tiles[0].sources[id];
    sources[id] = metadata;
  }
  const header = {
    schemaVersion: TERRAIN_SCHEMA,
    kind: 'terrain',
    region: region.id,
    method, params,
    frameHash, navd88AtY0M: frameDef.elevation.navd88AtY0M,
    x0, z0, cellM, cols, rows,
    encoding: 'int16le-cm', noData: NO_DATA,
    bin: `${region.id}.bin`,
    binSha256: sha256(bin),
    sources,
    inputsSha256: sha256(inputs.join('\n')),
    stats: { minYM: min / 100, maxYM: max / 100, noDataNodes: noData },
  };
  const checked = verifyAsset({ header, bin, tiles, frameDef });
  return { header, bin, checked };
}

/**
 * Reads the asset back with the game's reader and compares it with the tiles: the height at points spread evenly over
 * the region (a 2D Halton sequence) against sampleTerrain on the tile that owns each point. They must agree to
 * 1e-9 m (the same arithmetic about a different grid origin). Returns the number of points compared.
 */
function verifyAsset({ header, bin, tiles, frameDef }) {
  const game = parseTerrain(header, bin), T = frameDef.tileSize, byKey = new Map(tiles.map((t) => [t.tile.key, t]));
  const halton = (k, base) => { let f = 1, r = 0; for (let n = k; n > 0; n = Math.floor(n / base)) { f /= base; r += f * (n % base); } return r; };
  const n = 20000;
  for (let k = 1; k <= n; k++) {
    const x = game.x0 + halton(k, 2) * (game.maxX - game.x0), z = game.z0 + halton(k, 3) * (game.maxZ - game.z0);
    const t = byKey.get(tileKey(Math.floor(x / T), Math.floor(z / T)));
    if (!t) throw new Error(`generate: no built tile holds (${x}, ${z}) of region ${header.region} (build the region)`);
    const want = sampleTerrain(t.terrain, x, z), got = game.heightAt(x, z);
    if ((want === null) !== (got === null) || (want !== null && Math.abs(want - got) > 1e-9)) {
      throw new Error(`generate: the asset gives ${got} at (${x}, ${z}), the tile ${t.tile.key} ${want}`);
    }
  }
  return n;
}
