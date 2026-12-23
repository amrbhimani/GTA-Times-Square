// The baked indirect light asset (public/assets/world/lightbake.bin): what tools/lightbake writes and
// src/render/bounce.js reads. No three.js and no Node imports.
//
//   'GTSL' | u32 version | u32 header length | header (JSON) | one zlib stream per baked tile
//
// A tile is 32 x 32 columns of probes, 8 m apart, with six probes up each column. It holds three sets
// of values, none of which depends on the sun:
//   sky    per probe, a directional value f(n) = a + b . n for a surface facing n, as
//          (a, b.x, b.y, b.z): how much of the environment light reaches it (1 = open ground and sky)
//   walls  how much wall a probe sees, by the way the wall faces: shares of the half sphere, for the
//          walls that face back from +x, +z, -x and -z of the probe
//   shade  (one channel of four used) half the sum of those shares, each times the mean sine of how
//          high the buildings stand in front of its walls
// walls and shade are kept at every second column, 16 m apart, plus the first column of the next tile
// (17 x 17), so widen() can interpolate them back without a seam. wallBounce() turns them into bounced
// sunlight for wherever the sun is. Tiles that are not in the file are open: sky 1, no walls.
export const VERSION = 2;
export const TILE_M = 256, PROBE_M = 8, COLS = TILE_M / PROBE_M, LEVELS = 6;
export const COARSE = COLS / 2 + 1;
export const SET_COLS = [COLS, COARSE, COARSE];   // columns across each set: sky, walls, shade
// Height of probe level k above the ground: close together at street level (1.5, 6, 14.5, 27, 43.5, 64 m).
export const LEVEL_A = 1.5, LEVEL_B = 2.5, LEVEL_C = 2;
export const levelHeight = (k) => LEVEL_A + LEVEL_B * k + LEVEL_C * k * k;

const PROBES = COLS * COLS * LEVELS;
// Byte steps kept, as [a, b]. Coarser values compress far better; chosen to keep all of Manhattan
// under the 12 MB download budget.
const STEP = { sky: [4, 10], walls: 10, shade: 8 };
const ZERO = 128, SPAN = 254;   // b = (byte - 128) / 254 * scale

export const probeIndex = (i, j, k) => (k * COLS + j) * COLS + i;

// Full scale stays exact (255 = open sky), whatever the step.
function quantize(v, step) { return v >= 255 - step / 2 ? 255 : Math.max(0, Math.round(v / step) * step); }

// Float32Array of four values a probe -> RGBA bytes.
export function encodeSky(values) {
  const out = new Uint8Array(values.length), [a, b] = STEP.sky;
  for (let p = 0; p < values.length; p += 4) {
    out[p] = quantize(values[p] * 255, a);
    for (let c = 1; c < 4; c++) out[p + c] = quantize(ZERO + values[p + c] * SPAN, b);
  }
  return out;
}
const encodeShares = (values, step) => Uint8Array.from(values, (v) => quantize(v * 255, step));
export const encodeWalls = (values) => encodeShares(values, STEP.walls);
export const encodeShade = (values) => encodeShares(values, STEP.shade);

// A 17 x 17 set -> the 32 x 32 columns it was thinned from, by linear interpolation.
export function widen(set) {
  const out = new Uint8Array(PROBES * 4);
  for (let k = 0; k < LEVELS; k++) for (let j = 0; j < COLS; j++) for (let i = 0; i < COLS; i++) {
    const u = (i & 1) / 2, v = (j & 1) / 2, o = ((k * COARSE + (j >> 1)) * COARSE + (i >> 1)) * 4, to = probeIndex(i, j, k) * 4;
    for (let c = 0; c < 4; c++) {
      out[to + c] = Math.round((set[o + c] * (1 - u) + set[o + 4 + c] * u) * (1 - v) + (set[o + COARSE * 4 + c] * (1 - u) + set[o + COARSE * 4 + 4 + c] * u) * v);
    }
  }
  return out;
}

// ---- sunlight off the walls, for any sun ---------------------------------------------------------
// The constants of the model, fitted to sunlight traced exactly off the same walls (five dense tiles,
// nine sun positions; correlation 0.7 to 0.8 while the sun is well up, weaker at a low sun).
export const BOUNCE_MODEL = {
  out: 0.5, up: 0.2,     // the mean direction toward the walls of one facing: out from the probe, and up
  soft: 0.55,            // the range of sine of the sun's profile angle over which a wall comes out of shade
  gain: 0.8,
};

// Sunlight reflected once onto a surface facing n, as a fraction of the sun's irradiance over the
// wall albedo. walls: a probe's four shares; shaded: its value of the shade set; s: unit vector toward
// the sun. The shader in bounce.js computes the same thing; keep the two alike.
export function wallBounce(walls, shaded, n, s) {
  const { out, up, soft, gain } = BOUNCE_MODEL;
  const facing = [-s[0], -s[2], s[0], s[2]], toward = [[1, 0], [0, 1], [-1, 0], [0, -1]];
  // the mean sine of how high the buildings stand in front of the walls the probe sees
  const horizon = 2 * shaded / Math.max(walls[0] + walls[1] + walls[2] + walls[3], 1e-3);
  let sum = 0;
  for (let k = 0; k < 4; k++) {
    if (facing[k] <= 0 || walls[k] <= 0) continue;
    // lit where the sun, seen across the street, stands above the buildings in front of the wall
    const sun = s[1] / Math.hypot(s[1], facing[k]);
    const lit = Math.max(0, Math.min(1, 0.5 + (sun - horizon) / soft));
    const shape = Math.max(0, 1 + 2 * (out * (toward[k][0] * n[0] + toward[k][1] * n[2]) + up * n[1]));
    sum += facing[k] * lit * walls[k] / 2 * shape;
  }
  return sum * gain;
}

// Before compression the channels are pulled apart and each value stored as its difference from a
// prediction out of its west and north neighbours (the median predictor of lossless image coding).
function predict(set, o, i, j, cols, none) {
  const west = i ? set[o - 4] : -1, north = j ? set[o - cols * 4] : -1;
  if (!i) return j ? north : none;
  if (!j) return west;
  const corner = set[o - cols * 4 - 4];
  if (corner >= Math.max(west, north)) return Math.min(west, north);
  if (corner <= Math.min(west, north)) return Math.max(west, north);
  return west + north - corner;
}
// unused (optional): probes of the 32 x 32 set nothing reads. They are overwritten with the
// prediction, which packs to nothing.
export function packTile(sets, unused) {
  const out = new Uint8Array(sets.reduce((a, s) => a + s.length, 0));
  let o = 0;
  for (const source of sets) {
    const set = source.slice(), probes = set.length / 4, cols = Math.sqrt(probes / LEVELS);
    for (let c = 0; c < 4; c++) for (let p = 0; p < probes; p++) {
      const at = p * 4 + c, guess = predict(set, at, p % cols, Math.floor(p / cols) % cols, cols, c ? ZERO : 0);
      if (cols === COLS && unused?.[p]) set[at] = guess;
      out[o++] = (set[at] - guess) & 255;
    }
  }
  return out;
}
// setCols: columns across each set (SET_COLS in the asset).
export function unpackTile(bytes, setCols) {
  const expected = setCols.reduce((a, c) => a + c * c * LEVELS * 4, 0);
  if (bytes.length !== expected) throw new Error(`lightbake: a tile holds ${bytes.length} bytes, ${expected} expected (re-run tools/lightbake)`);
  let o = 0;
  return setCols.map((cols) => {
    const probes = cols * cols * LEVELS, set = new Uint8Array(probes * 4);
    for (let c = 0; c < 4; c++) for (let p = 0; p < probes; p++) {
      const at = p * 4 + c;
      set[at] = (predict(set, at, p % cols, Math.floor(p / cols) % cols, cols, c ? ZERO : 0) + bytes[o++]) & 255;
    }
    return set;
  });
}

const MAGIC = 0x4c535447;   // 'GTSL'
// tiles: [{ tx, tz, data }] with data already compressed; header: everything else the asset records.
export function writeAsset(header, tiles) {
  let offset = 0;
  const index = tiles.map(({ tx, tz, data }) => { const e = [tx, tz, offset, data.length]; offset += data.length; return e; });
  const json = new TextEncoder().encode(JSON.stringify({ ...header, tiles: index }));
  const out = new Uint8Array(12 + json.length + offset), view = new DataView(out.buffer);
  view.setUint32(0, MAGIC, true); view.setUint32(4, VERSION, true); view.setUint32(8, json.length, true);
  out.set(json, 12);
  let at = 12 + json.length;
  for (const { data } of tiles) { out.set(data, at); at += data.length; }
  return out;
}

export function readAsset(bytes) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 12 || view.getUint32(0, true) !== MAGIC) throw new Error('lightbake: not a light bake asset');
  const version = view.getUint32(4, true), length = view.getUint32(8, true);
  if (version !== VERSION) throw new Error(`lightbake: asset version ${version}, this game reads ${VERSION} (re-run tools/lightbake)`);
  const header = JSON.parse(new TextDecoder().decode(bytes.subarray(12, 12 + length)));
  const base = 12 + length;
  const tiles = new Map(header.tiles.map(([tx, tz, offset, size]) => {
    if (base + offset + size > bytes.byteLength) throw new Error(`lightbake: the asset is cut short at tile ${tx},${tz}`);
    return [tx + ',' + tz, bytes.subarray(base + offset, base + offset + size)];
  }));
  return { header, tiles };
}
