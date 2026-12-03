// A minimal, strict client for the Socrata (SODA 2) API that NYC Open Data runs on.
// https://dev.socrata.com/docs/queries/
//
// - Results are paged with a total order (`$order=<id>, :id`) so no row is skipped or repeated between pages.
// - Transient failures (network errors, HTTP 429 and 5xx) are retried with exponential backoff; anything else fails
//   immediately with the response body, which names the problem.
// - Set SOCRATA_APP_TOKEN to lift the anonymous rate limit (https://dev.socrata.com/docs/app-tokens).

const PAGE = 5000;
const RETRIES = 5;
const TIMEOUT_MS = 90_000;

/** WKT for a closed lon/lat ring, 7 decimals (about 1 cm). */
export function wktPolygon(ring) {
  return `POLYGON((${ring.map(([lon, lat]) => `${lon.toFixed(7)} ${lat.toFixed(7)}`).join(', ')}))`;
}

const quote = (s) => `'${String(s).replace(/'/g, "''")}'`;

/**
 * The SoQL `$where` clause that selects a source's records for an area.
 * @param {object} source  an entry of sources.json
 * @param {{ ring?: number[][], keys?: string[] }} area  a lon/lat ring (spatial sources) or join keys (join sources)
 */
export function whereFor(source, area) {
  const s = source.spatial;
  const parts = [];
  if (s.type === 'geometry') {
    parts.push(`intersects(${s.column}, ${quote(wktPolygon(area.ring))})`);
  } else if (s.type === 'latlon') {
    const lons = area.ring.map((p) => p[0]), lats = area.ring.map((p) => p[1]);
    parts.push(`${s.lat} between ${Math.min(...lats).toFixed(7)} and ${Math.max(...lats).toFixed(7)}`);
    parts.push(`${s.lon} between ${Math.min(...lons).toFixed(7)} and ${Math.max(...lons).toFixed(7)}`);
  } else if (s.type === 'join') {
    if (!area.keys?.length) throw new Error(`whereFor(${source.dataset}): join query needs keys`);
    parts.push(`${s.on} in (${area.keys.map(quote).join(', ')})`);
  } else {
    throw new Error(`unknown spatial type "${s.type}" for dataset ${source.dataset}`);
  }
  if (source.where) parts.push(`(${source.where})`);
  return parts.join(' and ');
}

/** The request for one page, as a URL plus the exact parameters (recorded in the cache for provenance). */
export function pageRequest(source, where, offset) {
  const params = {
    $select: source.select.join(', '),
    $where: where,
    $order: `${source.id}, :id`,
    $limit: String(PAGE),
    $offset: String(offset),
  };
  const url = new URL(`https://${source.domain}/resource/${source.dataset}.${source.format}`);
  for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
  return { url: url.toString(), params };
}

async function getJSON(url, { fetchImpl = fetch, log = () => {}, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
  const headers = { Accept: 'application/json' };
  if (process.env.SOCRATA_APP_TOKEN) headers['X-App-Token'] = process.env.SOCRATA_APP_TOKEN;
  let lastErr;
  for (let attempt = 0; attempt <= RETRIES; attempt++) {
    if (attempt) {
      const wait = Math.min(30_000, 1000 * 2 ** (attempt - 1)) * (0.75 + Math.random() * 0.5);
      log(`  retry ${attempt}/${RETRIES} in ${(wait / 1000).toFixed(1)} s (${lastErr.message})`);
      await sleep(wait);
    }
    let res;
    try {
      res = await fetchImpl(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    } catch (e) {
      lastErr = e; continue;                                        // network error or timeout: transient
    }
    if (res.ok) return res.json();
    const body = (await res.text()).slice(0, 2000);
    lastErr = new Error(`HTTP ${res.status} from ${url}\n${body}`);
    if (res.status !== 429 && res.status < 500) throw lastErr;     // a bad query will not get better
  }
  throw lastErr;
}

/**
 * Every record matching `where`, across pages. Returns { records, requests } where records are GeoJSON features
 * (format geojson) or plain rows (format json).
 */
export async function fetchAll(source, where, opts = {}) {
  const records = [], requests = [];
  for (let offset = 0; ; offset += PAGE) {
    const req = pageRequest(source, where, offset);
    requests.push(req.params);
    const body = await getJSON(req.url, opts);
    const page = source.format === 'geojson' ? body.features : body;
    if (!Array.isArray(page)) throw new Error(`unexpected response from ${req.url}: ${JSON.stringify(body).slice(0, 500)}`);
    records.push(...page);
    if (page.length < PAGE) break;
  }
  return { records, requests };
}

/** Dataset metadata: when its rows were last updated (ISO), from the views API. */
export async function datasetInfo(source, opts = {}) {
  const v = await getJSON(`https://${source.domain}/api/views/${source.dataset}.json`, opts);
  if (!v.rowsUpdatedAt) throw new Error(`dataset ${source.dataset}: metadata has no rowsUpdatedAt`);
  return { name: v.name, rowsUpdatedAt: new Date(v.rowsUpdatedAt * 1000).toISOString() };
}
