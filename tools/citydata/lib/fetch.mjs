// Stage 1, fetch: download the raw records of every source for a set of tiles into the cache, pinned by the lock.
import { lidarFetcher } from './lidar.mjs';
import { tileKey } from './frame.mjs';
import { whereFor, fetchAll, datasetInfo } from './socrata.mjs';
import { requestHash, sha256 } from './store.mjs';

const JOIN_BATCH = 150;   // keys per `in (...)` clause: keeps each URL well under the 8 KB server limit

/** Runs async jobs with at most `n` in flight; rejects on the first failure after in-flight jobs settle. */
export async function pool(jobs, n) {
  const results = new Array(jobs.length);
  let next = 0, failed = null;
  const worker = async () => {
    while (next < jobs.length && !failed) {
      const k = next++;
      try { results[k] = await jobs[k](); } catch (e) { failed ??= e; }
    }
  };
  await Promise.all(Array.from({ length: Math.min(n, jobs.length) }, worker));
  if (failed) throw failed;
  return results;
}

/**
 * Gets one cache entry: from the cache when it matches the lock, otherwise from the API. `wheres` is one SoQL
 * clause per request (several for a batched join); together they form one logical request and one cache entry,
 * so an entry is always complete or absent. Throws when the API's answer differs from the lock and `update` is off.
 */
export async function getEntry({ store, sourceId, source, key, wheres, update, log, net }) {
  const reqHash = requestHash(source, wheres);
  const locked = store.lockEntry(sourceId, key);
  const cached = store.readRaw(sourceId, key);
  if (!update && cached && cached.requestHash === reqHash && (!locked || (locked.request === reqHash && locked.sha256 === cached.sha256))) {
    if (!locked) store.setLockEntry(sourceId, key, { request: reqHash, sha256: cached.sha256, count: cached.records.length });
    return { entry: cached, fetched: false };
  }
  if (!update && locked && locked.request !== reqHash) {
    throw new Error(`${sourceId}/${key}: the request changed since it was locked (sources.json, or the join keys after an ` +
      'accepted upstream change). Run with --update to fetch and re-pin it.');
  }
  const records = [], requests = [];
  for (const where of wheres) {
    const r = await fetchAll(source, where, net);
    records.push(...r.records); requests.push(...r.requests);
  }
  const hash = sha256(JSON.stringify(records));
  if (!update && locked && locked.sha256 !== hash) {
    throw new Error(`${sourceId}/${key}: upstream data changed since it was locked (${locked.count} -> ${records.length} records). ` +
      'Review the change and run with --update to accept it.');
  }
  const entry = { source: sourceId, key, dataset: source.dataset, requestHash: reqHash, requests, fetchedAt: new Date().toISOString(), sha256: hash, records };
  store.writeRaw(sourceId, key, entry);
  store.setLockEntry(sourceId, key, { request: reqHash, sha256: hash, count: records.length });
  log(`  ${sourceId}/${key}: ${records.length} records${locked ? ' (re-pinned)' : ''}`);
  return { entry, fetched: true };
}

/** The tiles within `rings` tiles of any of `tiles` that are not in it, in row-major order (j, then i). */
export function haloOf(tiles, rings) {
  const have = new Set(tiles.map(([i, j]) => tileKey(i, j))), out = new Map();
  for (const [i, j] of tiles) for (let dj = -rings; dj <= rings; dj++) for (let di = -rings; di <= rings; di++) {
    const k = tileKey(i + di, j + dj);
    if (!have.has(k)) out.set(k, [i + di, j + dj]);
  }
  return [...out.values()].sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

/**
 * Fetches every source for every tile. Spatial sources are fetched per tile; join sources (PLUTO) per tile with
 * the keys found in that tile's raw records of the source they join from. `halo` ({ tiles, sources }) adds tiles
 * around the region for the sources a tile's build also reads from its neighbours (the terrain's inputs).
 */
export async function fetchTiles({ frame, registry, store, tiles, halo = { tiles: [], sources: [] }, only, update = false, concurrency = 4, log = console.log, net = {} }) {
  const ids = Object.keys(registry.sources).filter((id) => !only || only.includes(id));
  const spatial = ids.filter((id) => registry.sources[id].spatial.type !== 'join');
  const joins = ids.filter((id) => registry.sources[id].spatial.type === 'join');
  const stats = { fetched: 0, cached: 0 };
  const count = ({ fetched }) => { stats[fetched ? 'fetched' : 'cached']++; };
  const netOpts = { ...net, log };

  // dataset versions, for the lock and for provenance in the built tiles
  for (const id of ids) store.setDataset(id, { dataset: registry.sources[id].dataset, ...(await datasetInfo(registry.sources[id], netOpts)) });

  const spatialJob = (i, j, id) => async () => {
    const source = registry.sources[id], ring = frame.rectToLonLatRing(frame.tileBounds(i, j));
    count(await getEntry({ store, sourceId: id, source, key: tileKey(i, j), wheres: [whereFor(source, { ring })], update, log, net: netOpts }));
  };
  const haloSpatial = spatial.filter((id) => halo.sources.includes(id));
  await pool([
    ...tiles.flatMap(([i, j]) => spatial.map((id) => spatialJob(i, j, id))),
    ...halo.tiles.flatMap(([i, j]) => haloSpatial.map((id) => spatialJob(i, j, id))),
  ], concurrency);

  await pool(tiles.flatMap(([i, j]) => joins.map((id) => async () => {
    const source = registry.sources[id], [fromSource, fromField] = source.spatial.from.split('.');
    const parent = store.readRaw(fromSource, tileKey(i, j));
    if (!parent) throw new Error(`${id}/${tileKey(i, j)}: joins ${fromSource}, which has not been fetched for this tile (fetch it in the same run)`);
    // invalid keys are skipped here and listed by the build's validation report
    const keys = [...new Set(parent.records.map((r) => parseBbl((r.properties ?? r)[fromField])).filter(Boolean))].sort();
    const wheres = [];
    for (let k = 0; k < keys.length; k += JOIN_BATCH) wheres.push(whereFor(source, { keys: keys.slice(k, k + JOIN_BATCH) }));
    count(await getEntry({ store, sourceId: id, source, key: tileKey(i, j), wheres, update, log, net: netOpts }));
  })), concurrency);

  const lidar = registry.rasters?.lidar;
  if (lidar && (!only || only.includes('lidar'))) {
    const read = lidarFetcher(lidar, store, update, log);
    await pool(tiles.map(([i, j]) => async () => count(await read(frame, i, j))), concurrency);
    store.setDataset('lidar', { dataset: lidar.dataset, name: lidar.title, overview: lidar.overview, indexSha256: lidar.indexSha256 });
  }
  store.saveLock();
  return stats;
}

/**
 * A tax lot's BBL (borough, block, lot) as its 10-digit string: "1009970010.00000000" or 1009970010 ->
 * "1009970010". Returns null for anything that is not a valid BBL (empty, or not borough 1-5 + 9 digits).
 */
export function parseBbl(v) {
  if (v === null || v === undefined) return null;
  const s = String(v).trim().replace(/\.0*$/, '');
  return /^[1-5]\d{9}$/.test(s) ? s : null;
}
