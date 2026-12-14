// Stage 2, normalize: raw cache -> one canonical JSON file per tile, in the game frame.
//
// Each layer splits features between tiles in one of two ways (layers.LAYERS): `whole` features belong to the one
// tile containing their anchor (a point on the feature, geo.anchorOf) and are stored unclipped there; `clip`
// features are cut at the tile edges and stored, piece by piece, in every tile they overlap. The tile's `terrain`
// (terrain.mjs) is derived from the elevation and street records of the tile and its neighbours.
import path from 'node:path';
import { tileKey } from './frame.mjs';
import { LAYERS, normalizeLot } from './layers.mjs';
import { stableStringify, writeFileAtomic, sha256 } from './store.mjs';
import { clipPolygonsToRect, clipLinesToRect, bboxOf } from './geo.mjs';
import { lidarSampler, readLidar, PAD_M } from './lidar.mjs';
import { FUSION } from './fusion.mjs';
import { buildTerrain, terrainLayers, TERRAIN, TERRAIN_INPUTS, HALO } from './terrain.mjs';

export const TILE_SCHEMA = 1;
const EXAMPLES = 8;

/**
 * Data-quality issues: for each code, the set of record ids it applies to. A record seen by several tiles (it
 * straddles a tile edge) is counted once.
 */
export class Issues {
  constructor() { this.byCode = new Map(); }
  add(code, id) {
    if (!this.byCode.has(code)) this.byCode.set(code, new Set());
    this.byCode.get(code).add(id ?? `(no id #${this.byCode.get(code).size})`);
    return null;
  }
  merge(other) { for (const [code, ids] of other.byCode) for (const id of ids) this.add(code, id); }
  toJSON() {
    return Object.fromEntries([...this.byCode].sort(([a], [b]) => a.localeCompare(b))
      .map(([code, ids]) => [code, { count: ids.size, examples: [...ids].slice(0, EXAMPLES) }]));
  }
}

export function frameHash(frameDef) {
  const { origin, gridBearingDeg, tileSize, elevation } = frameDef;
  return sha256(stableStringify({ origin, gridBearingDeg, tileSize, elevation })).slice(0, 16);
}

/** Normalizes one tile. Returns the tile document and its issues. */
export function buildTile({ frame, frameDef, registry, store, i, j }) {
  const key = tileKey(i, j), issues = new Issues(), sources = {};
  const raw = (id) => {
    const e = store.readRaw(id, key);
    if (!e) throw new Error(`${id}/${key} is not in the cache: run "pnpm city:fetch" for this region first`);
    sources[id] = { dataset: e.dataset, sha256: e.sha256, rowsUpdatedAt: store.lock.datasets[id]?.rowsUpdatedAt ?? null };
    return e.records;
  };
  const lots = new Map();
  if (registry.sources.pluto) for (const r of raw('pluto')) { const l = normalizeLot(r); if (l.bbl) lots.set(l.bbl, l); }

  const bounds = frame.tileBounds(i, j), layers = {};
  for (const [layer, { normalize, split }] of Object.entries(LAYERS)) {
    if (!registry.sources[layer]) continue;
    const seen = new Set(), out = [];
    for (const rec of raw(layer)) {
      // issues raised for an accepted feature are kept only by a tile that stores it; a rejected record is stored
      // nowhere, and the id-keyed Issues set counts it once however many tiles saw it
      const pending = [];
      const n = normalize(rec, frame, { issue: (code, id) => { pending.push([code, id]); return null; }, lot: (bbl) => lots.get(bbl) ?? null });
      const feature = !n ? null : split === 'whole' ? (frame.tileOf(n.anchor[0], n.anchor[1]).join('_') === key ? n.feature : null) : clipFeature(n.feature, bounds);
      if (!n || feature) for (const [code, id] of pending) issues.add(code, id);
      if (!feature) continue;
      if (seen.has(feature.id)) { issues.add(`${layer}.duplicate_record`, feature.id); continue; }   // the same record twice in one response
      seen.add(feature.id);
      out.push(feature);
    }
    out.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    layers[layer] = out;
  }
  let terrain;
  if (TERRAIN_INPUTS.every((id) => registry.sources[id])) {
    const { features, inputs } = neighbourhood({ frame, store, i, j, registry });
    let lidar;
    if (registry.rasters?.lidar) {
      const radius = Math.ceil(2 * FUSION.smoothM / TERRAIN.cellM) * TERRAIN.cellM + FUSION.sampleM;
      if (radius > PAD_M) throw new Error(`LiDAR filter needs ${radius} m of context. Increase PAD_M and fetch again.`);
      const raster = registry.rasters.lidar;
      const entry = readLidar(frame, i, j, raster, store);
      sources.lidar = { ...store.lock.datasets.lidar, sha256: entry.sha256 };
      inputs.push({ source: 'lidar', tile: key, sha256: entry.sha256 });
      lidar = lidarSampler(frame, entry.records, FUSION.sampleM);
    }
    const t = buildTerrain({ frame, i, j, elevation: features.elevation, streets: features.streets, lidar, water: features.water });
    for (const [code, id] of t.issues) issues.add(code, id);
    terrain = { ...t.terrain, inputs };
  }
  return {
    doc: { schemaVersion: TILE_SCHEMA, tile: { key, i, j, ...frame.tileBounds(i, j) }, frame: frameHash(frameDef), sources, ...layers, ...(terrain && { terrain }) },
    issues,
  };
}

/**
 * The terrain inputs of tile (i, j) and its HALO neighbours, normalized, without duplicates (a feature that crosses
 * a tile edge is in both raw responses) and in id order. `inputs` records which raw entries they came from.
 * Issues of these features are left to the tiles that store them.
 */
function neighbourhood({ frame, store, i, j, registry }) {
  const ctx = { issue: () => null, lot: () => null }, features = {}, inputs = [];
  for (const id of terrainLayers(registry)) {
    const byId = new Map();
    for (let dj = -HALO; dj <= HALO; dj++) for (let di = -HALO; di <= HALO; di++) {
      const k = tileKey(i + di, j + dj), e = store.readRaw(id, k);
      if (!e) throw new Error(`${id}/${k} is not in the cache, and the terrain of tile ${tileKey(i, j)} reads its neighbours: run "pnpm city:fetch" for this region first`);
      inputs.push({ source: id, tile: k, sha256: e.sha256 });
      for (const rec of e.records) {
        const n = LAYERS[id].normalize(rec, frame, ctx);
        if (n && !byId.has(n.feature.id)) byId.set(n.feature.id, n.feature);
      }
    }
    features[id] = [...byId.values()].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  }
  return { features, inputs };
}

/** The part of a feature inside the tile, or null when nothing of it is. */
function clipFeature(f, bounds) {
  if (f.polygons) {
    const polygons = clipPolygonsToRect(f.polygons, bounds);
    return polygons.length ? { ...f, polygons, bbox: bboxOf(polygons.map((p) => p.outer)) } : null;
  }
  const lines = clipLinesToRect(f.lines, bounds);
  return lines.length ? { ...f, lines, bbox: bboxOf(lines) } : null;
}

/** Normalizes every tile of a region and writes the tiles. Returns the per-tile counts and all issues. */
export function buildTiles({ frame, frameDef, registry, store, tiles, outDir, log = console.log }) {
  const all = new Issues(), index = [];
  for (const [i, j] of tiles) {
    const { doc, issues } = buildTile({ frame, frameDef, registry, store, i, j });
    writeFileAtomic(path.join(outDir, 'tiles', `${doc.tile.key}.json`), stableStringify(doc));
    all.merge(issues);
    const counts = Object.fromEntries(Object.keys(LAYERS).filter((l) => doc[l]).map((l) => [l, doc[l].length]));
    index.push({ key: doc.tile.key, i, j, counts });
    log(`  tile ${doc.tile.key}: ${Object.entries(counts).map(([l, c]) => `${l} ${c}`).join(', ')}`);
  }
  return { index, issues: all };
}
