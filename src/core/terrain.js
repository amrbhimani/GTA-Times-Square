// The street-grade terrain at run time: the height of the real ground anywhere in a level's region.
//
// tools/citydata fits a surface through the city's surveyed street heights, and `pnpm city:generate` writes it for a
// region as public/assets/world/terrain/<region>.json (the header) and .bin (the heights); the format is in
// tools/citydata/README.md ("The terrain asset"). Heights are game y in metres, in the frame the rest of the level
// uses: y = 0 is the road on Seventh Avenue midway between 44th and 45th Street, where Broadway crosses it.
//
// One sampler, gridHeight, for the pipeline (tools/citydata/lib/terrain.mjs sampleTerrain) and the browser game
// (parseTerrain); godot/scripts/world/terrain.gd is the same arithmetic in GDScript, and tools/test/terrain.test.mjs
// checks that it gives the same heights as this file.

export const TERRAIN_SCHEMA = 1;

/**
 * Bilinear height in metres at (x, z) on a grid { x0, z0, cellM, cols, rows } whose node k (row-major, x fastest)
 * is cmAt(k) centimetres, or null where the grid has no data. Null outside the grid and in any cell with a node
 * without data. A point on the last row or column belongs to the cell before it, so the far edge is inside.
 */
export function gridHeight(g, cmAt, x, z) {
  const fx = (x - g.x0) / g.cellM, fz = (z - g.z0) / g.cellM;
  if (!(fx >= 0 && fz >= 0 && fx <= g.cols - 1 && fz <= g.rows - 1)) return null;
  const c = Math.min(Math.floor(fx), g.cols - 2), r = Math.min(Math.floor(fz), g.rows - 2), u = fx - c, v = fz - r;
  const y00 = cmAt(r * g.cols + c), y10 = cmAt(r * g.cols + c + 1), y01 = cmAt((r + 1) * g.cols + c), y11 = cmAt((r + 1) * g.cols + c + 1);
  if (y00 === null || y10 === null || y01 === null || y11 === null) return null;
  return ((1 - v) * ((1 - u) * y00 + u * y10) + v * ((1 - u) * y01 + u * y11)) / 100;
}

/**
 * A terrain from its header (the parsed .json) and its heights (the .bin's bytes). Throws on anything that does not
 * match the format. heightAt(x, z) is the game y of the ground in metres, or null where the survey does not reach.
 */
export function parseTerrain(header, bytes) {
  const where = `terrain ${header?.region ?? '?'}`;
  if (header?.schemaVersion !== TERRAIN_SCHEMA) throw new Error(`${where}: schema ${header?.schemaVersion}, this game reads ${TERRAIN_SCHEMA} (regenerate it with "pnpm city:generate")`);
  if (header.encoding !== 'int16le-cm') throw new Error(`${where}: unknown encoding "${header.encoding}"`);
  const { x0, z0, cellM, cols, rows, noData } = header;
  if (![x0, z0, cellM].every(Number.isFinite) || !(cellM > 0) || !(Number.isInteger(cols) && cols >= 2 && Number.isInteger(rows) && rows >= 2) || !Number.isInteger(noData)) {
    throw new Error(`${where}: bad grid ${JSON.stringify({ x0, z0, cellM, cols, rows, noData })}`);
  }
  if (bytes.byteLength !== cols * rows * 2) throw new Error(`${where}: ${bytes.byteLength} bytes of heights, the header needs ${cols * rows * 2}`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength), cm = new Int16Array(cols * rows);
  for (let k = 0; k < cm.length; k++) cm[k] = view.getInt16(2 * k, true);
  const cmAt = (k) => (cm[k] === noData ? null : cm[k]), grid = { x0, z0, cellM, cols, rows };
  return { header, ...grid, maxX: x0 + (cols - 1) * cellM, maxZ: z0 + (rows - 1) * cellM, heightAt: (x, z) => gridHeight(grid, cmAt, x, z) };
}

/**
 * Loads a terrain by the URL of its header (a level's `terrain.src`), checking the heights against the header's
 * SHA-256 so a header and a .bin from different runs are never paired. Throws when either is missing or wrong.
 */
export async function loadTerrain(src, fetchImpl = fetch) {
  const get = async (url) => {
    const res = await fetchImpl(url);
    if (!res.ok) throw new Error(`terrain: ${url} answered HTTP ${res.status} (generate it with "pnpm city:generate --region <id>")`);
    return res;
  };
  const header = await (await get(src)).json();
  const binUrl = src.replace(/[^/]*$/, header.bin), bytes = new Uint8Array(await (await get(binUrl)).arrayBuffer());
  const sha = [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');
  if (sha !== header.binSha256) throw new Error(`terrain: ${binUrl} does not match its header ${src} (regenerate both with "pnpm city:generate --region ${header.region}")`);
  return parseTerrain(header, bytes);
}
