// Stage 1: range-read the NYC bare-earth model on its native grid. The raw cache holds
// unmodified float32 pixels, not the derived game heights. Each window has a margin
// so the same filter can run independently on both sides of every game tile.
import proj4 from 'proj4';
import { fromUrl } from 'geotiff';
import { sha256, stableStringify } from './store.mjs';
import { tileKey } from './frame.mjs';

export const FOOT = 1200 / 3937; // US survey foot, EPSG:9003
// EPSG:6539 parameters from NOAA's VRT. Treat WGS84 and NAD83(2011) geographic
// coordinates as coincident (the same approximation used by the city GIS layers).
const statePlane = proj4('WGS84', '+proj=lcc +lat_0=40.16666666666667 +lon_0=-74 +lat_1=41.03333333333333 +lat_2=40.66666666666667 +x_0=300000 +y_0=0 +ellps=GRS80 +units=us-ft +no_defs');
export const toFeet = (frame, x, z) => statePlane.forward(frame.toLonLat(x, z));
export const PAD_M = 20; // space for the smoothing kernel and the pixel footprint at the tile edge

export function windowsFor(frame, source, i, j) {
  const corners = frame.rectToLonLatRing(frame.tileBounds(i, j), PAD_M).map(p => statePlane.forward(p));
  const xs = corners.map(p => p[0]), ys = corners.map(p => p[1]);
  const requests = [];
  for (const [file, bounds] of Object.entries(source.sheets)) {
    const [west, north, width, height] = bounds;
    // Odd-sized raster overviews span the original extent, including the last partial pixel.
    const cols = Math.ceil(width / 2 ** source.overview), rows = Math.ceil(height / 2 ** source.overview);
    const dx = width / cols, dy = height / rows;
    const x0 = Math.max(0, Math.floor((Math.min(...xs) - west) / dx));
    const y0 = Math.max(0, Math.floor((north - Math.max(...ys)) / dy));
    const x1 = Math.min(cols, Math.ceil((Math.max(...xs) - west) / dx));
    const y1 = Math.min(rows, Math.ceil((north - Math.min(...ys)) / dy));
    if (x1 > x0 && y1 > y0) requests.push({ file, bounds, cols, rows, dx, dy, window: [x0, y0, x1, y1] });
  }
  if (!requests.length) throw new Error(`lidar/${tileKey(i, j)}: outside the NOAA sheet index, check region and frame`);
  return requests;
}

async function openSheet(source, request) {
  const { file, bounds: [west, north, width, height] } = request;
  const tiff = await fromUrl(source.base + file, { allowFullFile: false, cache: true });
  const full = await tiff.getImage(), k = full.getGeoKeys();
  const [x, y] = full.getOrigin(), [dx, dy] = full.getResolution();
  if (k.ProjectedCSTypeGeoKey !== 6539 || k.VerticalCSTypeGeoKey !== 6360 || k.VerticalUnitsGeoKey !== 9003 ||
      k.GTRasterTypeGeoKey !== 1 || Math.abs(x - west) > 0.01 || Math.abs(y - north) > 0.01 ||
      dx !== 1 || dy !== -1 || width !== full.getWidth() || height !== full.getHeight())
    throw new Error(`${file}: expected a 1 ftUS area grid in EPSG:6539 + 6360 matching the NOAA index`);
  const image = await tiff.getImage(source.overview);
  if (image.getWidth() !== request.cols || image.getHeight() !== request.rows || image.getSamplesPerPixel() !== 1 ||
      !Number.isFinite(image.getGDALNoData())) throw new Error(`${file}: invalid overview ${source.overview} or missing NoData`);
  return image;
}

function identity(source, requests) {
  const { dataset, base, overview } = source;
  return sha256(stableStringify({ dataset, base, overview, requests })).slice(0, 16);
}

// Share the TIFF directory and decoded blocks for overlapping requests within one fetch.
export function lidarFetcher(source, store, update, log) {
  const opened = new Map();
  return async (frame, i, j) => {
    const key = tileKey(i, j), locked = store.lockEntry('lidar', key);
    const requests = windowsFor(frame, source, i, j), request = identity(source, requests);
    if (!update && locked) {
      if (locked.request !== request) throw new Error(`lidar/${key}: window changed, review and fetch with --only lidar --update`);
      const cached = store.readRaw('lidar', key);
      if (cached?.requestHash === request && cached.sha256 === locked.sha256) return { fetched: false };
    }
    const records = [];
    for (const r of requests) {
      try {
        if (!opened.has(r.file)) opened.set(r.file, openSheet(source, r));
        const image = await opened.get(r.file);
        const [pixels] = await image.readRasters({ window: r.window, signal: AbortSignal.timeout(60000) });
        if (!(pixels instanceof Float32Array)) throw new Error('expected Float32 data');
        const bytes = Buffer.alloc(pixels.length * 4);
        for (let k = 0; k < pixels.length; k++) bytes.writeFloatLE(pixels[k], k * 4);
        records.push({ ...r, noData: Math.fround(image.getGDALNoData()), f32le: bytes.toString('base64') });
      } catch (err) {
        throw new Error(`lidar/${key} ${r.file}: ${err.message}. Check the NOAA source and retry city:fetch --only lidar`, { cause: err });
      }
    }
    const hash = sha256(JSON.stringify(records));
    if (!update && locked && locked.sha256 !== hash) throw new Error(`lidar/${key}: NOAA pixels changed. Review before fetching with --only lidar --update`);
    store.writeRaw('lidar', key, { source: 'lidar', dataset: source.dataset, key, requestHash: request, sha256: hash, records });
    store.setLockEntry('lidar', key, { request, sha256: hash, count: records.length });
    log(`  lidar/${key}: ${records.map(r => r.file).join(', ')}`);
    return { fetched: true };
  };
}

export function readLidar(frame, i, j, source, store) {
  const key = tileKey(i, j), entry = store.readRaw('lidar', key), locked = store.lockEntry('lidar', key);
  const req = identity(source, windowsFor(frame, source, i, j));
  if (!entry || entry.requestHash !== req || locked?.request !== req || entry.sha256 !== locked.sha256)
    throw new Error(`lidar/${key}: missing, stale or unlocked data. Run pnpm city:fetch --only lidar for this region`);
  return entry;
}

// Stage 2. The TIFF origin is the NW *corner* of pixel (0,0). Query a disc around
// each node using source pixel centres, even when the disc straddles two sheets.
// A median suppresses narrow artefacts at walls and isolated bathymetric returns.
export function lidarSampler(frame, records, radiusM) {
  if (!(radiusM > 0 && radiusM <= PAD_M)) throw new Error('lidar: sampling radius exceeds the cached margin');
  const windows = records.map(r => {
    const [x0, y0, x1, y1] = r.window;
    const data = Buffer.from(r.f32le, 'base64');
    if (data.length !== (x1 - x0) * (y1 - y0) * 4) throw new Error(`lidar: truncated window in ${r.file}`);
    return { ...r, x0, y0, x1, y1, data };
  });
  const radius = radiusM / FOOT;
  return (x, z) => {
    const [east, north] = toFeet(frame, x, z), values = [];
    for (const { bounds, x0, y0, x1, y1, dx, dy, noData, data } of windows) {
      const col = (east - bounds[0]) / dx - 0.5, row = (bounds[1] - north) / dy - 0.5;
      for (let j = Math.max(y0, Math.ceil(row - radius / dy)); j <= Math.min(y1 - 1, row + radius / dy); j++) {
        for (let i = Math.max(x0, Math.ceil(col - radius / dx)); i <= Math.min(x1 - 1, col + radius / dx); i++) {
          if (((i - col) * dx) ** 2 + ((j - row) * dy) ** 2 > radius ** 2) continue;
          const h = data.readFloatLE(4 * ((j - y0) * (x1 - x0) + i - x0));
          if (h !== noData && Number.isFinite(h)) values.push(h);
        }
      }
    }
    if (!values.length) return null;
    values.sort((a, b) => a - b);
    const mid = values.length >> 1;
    return FOOT * (values[mid] + values[(values.length - 1) >> 1]) / 2;
  };
}
