#!/usr/bin/env node
// City data pipeline. See tools/citydata/README.md.
//
//   pnpm city:calibrate [--write] [--update]           fit the game frame to the level's grid, report residuals
//   pnpm city:fetch    --region <id> [--only a,b] [--update] [--concurrency n]
//   pnpm city:build    --region <id>                    normalize the cached data into tiles + region report
//   pnpm city:validate --region <id>                    data-quality gates (exit 1 on failure)
//   pnpm city:preview  --region <id>                    plan-view PNG of the region
//   pnpm city          --region <id>                    fetch + build + validate + preview
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Frame, parseTileKey } from './lib/frame.mjs';
import { Store, stableStringify, writeFileAtomic } from './lib/store.mjs';
import { fetchTiles, getEntry } from './lib/fetch.mjs';
import { buildTiles, frameHash, TILE_SCHEMA } from './lib/build.mjs';
import { calibrate, AVENUE_NAMES, streetName } from './lib/calibrate.mjs';
import { validateRegion } from './lib/validate.mjs';
import { regionSvg, renderPng } from './lib/preview.mjs';
import { whereFor } from './lib/socrata.mjs';
import { FT_TO_M } from './lib/layers.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const P = {
  sources: path.join(HERE, 'sources.json'),
  frame: path.join(HERE, 'frame.json'),
  regions: path.join(HERE, 'regions.json'),
  lock: path.join(HERE, 'lock.json'),
  raw: path.join(ROOT, 'citydata/raw'),
  out: path.join(ROOT, 'citydata/build'),
};
const REGION_SCHEMA = 1;
const readJSON = (f) => JSON.parse(fs.readFileSync(f, 'utf8'));
const rel = (f) => path.relative(ROOT, f);

const { positionals, values: opt } = parseArgs({
  allowPositionals: true,
  options: {
    region: { type: 'string' }, only: { type: 'string' }, update: { type: 'boolean', default: false },
    write: { type: 'boolean', default: false }, concurrency: { type: 'string', default: '4' },
  },
});

function load() {
  const registry = readJSON(P.sources), frameDef = readJSON(P.frame), regions = readJSON(P.regions);
  return { registry, frameDef, frame: new Frame(frameDef), regions, store: new Store({ rawDir: P.raw, lockFile: P.lock }) };
}

function regionOf(regions, frame) {
  if (!opt.region) throw new Error(`--region is required (one of: ${Object.keys(regions.regions).join(', ')})`);
  const region = regions.regions[opt.region];
  if (!region) throw new Error(`unknown region "${opt.region}" (one of: ${Object.keys(regions.regions).join(', ')})`);
  return { id: opt.region, ...region, tiles: frame.tilesIn(region.bounds) };
}

async function legacyLevel() {
  const { level, CURB_H } = await import(path.join(ROOT, 'src/data/city.js'));
  const nameOf = (id) => AVENUE_NAMES[id] ?? (/^w(\d+)$/.test(id) ? streetName(id.slice(1)) : null);
  return { AVE: level.grid.AVE, ST: level.grid.ST, bounds: level.bounds, streets: level.streets, curbH: CURB_H, nameOf };
}

function requireCalibrated(frameDef) {
  if (!frameDef.calibration) throw new Error(`${rel(P.frame)} is not calibrated yet: run "pnpm city:calibrate --write" first`);
}

const commands = {
  async calibrate() {
    const { registry, frameDef, store } = load();
    const legacy = await legacyLevel();
    const { frameDef: fitted, report } = await calibrate({
      frameDef, legacy, legacyBounds: legacy.bounds, registry, store, update: opt.update, log: console.log,
      fitAvenues: ['sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh'],
    });
    // vertical datum: game y = 0 is the roadway; the level puts sidewalks at CURB_H. The ground elevation of the
    // buildings within 150 m of the origin (lowest ground at each building, i.e. sidewalk level) sets it.
    const frame = new Frame(fitted), src = registry.sources.buildings;
    const ring = frame.rectToLonLatRing({ minX: -150, maxX: 150, minZ: -150, maxZ: 150 });
    const { entry } = await getEntry({ store, sourceId: 'buildings', source: src, key: 'calibration', wheres: [whereFor(src, { ring })], update: opt.update, log: console.log });
    store.saveLock();
    const ground = entry.records.map((f) => Number(f.properties.ground_elevation)).filter((g) => Number.isFinite(g) && g > 0).sort((a, b) => a - b);
    if (ground.length < 10) throw new Error(`calibration: only ${ground.length} building ground elevations near the origin`);
    const median = ground[Math.floor(ground.length / 2)] * FT_TO_M;
    fitted.elevation = { navd88AtY0M: Math.round((median - legacy.curbH) * 100) / 100, sidewalkNavd88M: Math.round(median * 100) / 100, samples: ground.length };
    fitted.calibration = { ...report, residuals: undefined };

    console.log(`\nframe origin ${fitted.origin.lat}, ${fitted.origin.lon}   grid bearing ${fitted.gridBearingDeg} deg`);
    console.log(`fit: ${report.usedInFit} intersections, rms ${report.rmsM} m, max ${report.maxM} m, best uniform scale ${report.similarityScale}`);
    console.log(`vertical: sidewalk at origin NAVD88 ${fitted.elevation.sidewalkNavd88M} m (median of ${ground.length} buildings) -> y=0 at ${fitted.elevation.navd88AtY0M} m`);
    console.log('\nreal avenue x minus level x (m; + means the real avenue is east of the level):');
    for (const [k, v] of Object.entries(report.avenueOffsetM)) console.log(`  ${k.padEnd(9)} ${v.toFixed(2).padStart(7)}   straightness rms ${report.straightnessRmsM[k]} m`);
    console.log('real street z minus level z (m; + means the real street is south of the level):');
    for (const [k, v] of Object.entries(report.streetOffsetM)) console.log(`  W ${k} St   ${v.toFixed(2).padStart(7)}   straightness rms ${report.straightnessRmsM[k]} m`);
    const reportFile = path.join(P.out, 'calibration.json');
    writeFileAtomic(reportFile, `${stableStringify({ ...report, frame: fitted }, 2)}\n`);
    console.log(`\nfull report: ${rel(reportFile)}`);
    if (opt.write) {
      const { calibration, ...rest } = fitted;
      writeFileAtomic(P.frame, `${JSON.stringify({ ...rest, calibration }, null, 2)}\n`);
      console.log(`wrote ${rel(P.frame)}`);
    } else {
      console.log(`(dry run: re-run with --write to save the frame to ${rel(P.frame)})`);
    }
  },

  async fetch() {
    const { registry, frameDef, frame, regions, store } = load();
    requireCalibrated(frameDef);
    const region = regionOf(regions, frame), only = opt.only?.split(',');
    if (only) for (const id of only) if (!registry.sources[id]) throw new Error(`--only: unknown source "${id}"`);
    console.log(`fetching ${region.tiles.length} tiles of ${region.id} (${only?.join(', ') ?? 'all sources'})`);
    const t0 = Date.now();
    const stats = await fetchTiles({ frame, registry, store, tiles: region.tiles, only, update: opt.update, concurrency: Number(opt.concurrency) });
    console.log(`done in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${stats.fetched} fetched, ${stats.cached} from cache; lock: ${rel(P.lock)}`);
  },

  async build() {
    const { registry, frameDef, frame, regions, store } = load();
    requireCalibrated(frameDef);
    const region = regionOf(regions, frame);
    const t0 = Date.now();
    const { index, issues } = buildTiles({ frame, frameDef, registry, store, tiles: region.tiles, outDir: P.out });
    const totals = {};
    for (const t of index) for (const [l, c] of Object.entries(t.counts)) totals[l] = (totals[l] ?? 0) + c;
    const doc = {
      schemaVersion: REGION_SCHEMA, tileSchemaVersion: TILE_SCHEMA, region: region.id, name: region.name, bounds: region.bounds,
      frame: { hash: frameHash(frameDef), origin: frameDef.origin, gridBearingDeg: frameDef.gridBearingDeg, tileSize: frameDef.tileSize, elevation: frameDef.elevation },
      datasets: Object.fromEntries(Object.keys(registry.sources).map((id) => [id, store.lock.datasets[id] ?? null])),
      totals, tiles: index, issues: issues.toJSON(),
    };
    const file = path.join(P.out, 'regions', `${region.id}.json`);
    writeFileAtomic(file, `${stableStringify(doc, 2)}\n`);
    console.log(`built ${index.length} tiles in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${Object.entries(totals).map(([l, c]) => `${l} ${c}`).join(', ')}`);
    const top = Object.entries(issues.toJSON()).sort((a, b) => b[1].count - a[1].count);
    if (top.length) console.log(`issues (see ${rel(file)}):\n${top.map(([c, e]) => `  ${String(e.count).padStart(6)}  ${c}`).join('\n')}`);
  },

  async validate() {
    const { frameDef, frame, regions } = load();
    const region = regionOf(regions, frame);
    const tiles = readTiles(region);
    const legacy = region.legacyCheck ? await legacyLevel() : null;
    const { failures, known, metrics } = validateRegion({ tiles, frameHash: frameHash(frameDef), legacy, knownDifferences: region.knownDifferences });
    for (const [k, v] of Object.entries(metrics)) {
      if (k === 'legacyFlow') console.log(`  traffic direction agrees with the level on ${v.agree}/${v.checked} streets`);
      else console.log(`  ${k}: ${(v * 100).toFixed(2)}%`);
    }
    for (const k of known) console.log(`  known difference: ${k}`);
    if (failures.length) { console.error(`\nFAILED (${failures.length}):\n${failures.map((f) => `  - ${f}`).join('\n')}`); process.exitCode = 1; }
    else console.log('all checks passed');
  },

  async preview() {
    const { frame, regions } = load();
    const region = regionOf(regions, frame);
    const tiles = readTiles(region), legacy = region.legacyCheck ? await legacyLevel() : null, metresPerPx = 0.5;
    const svg = regionSvg({ tiles, bounds: region.bounds, legacy, title: `${region.name} (red: the level's hand-placed grid)`, metresPerPx });
    const svgFile = path.join(P.out, 'preview', `${region.id}.svg`), pngFile = svgFile.replace(/\.svg$/, '.png');
    writeFileAtomic(svgFile, svg);
    const b = region.bounds;
    await renderPng(svgFile, pngFile, { width: Math.round((b.maxX - b.minX) / metresPerPx), height: Math.round((b.maxZ - b.minZ) / metresPerPx) + 40 });
    console.log(`wrote ${rel(svgFile)} and ${rel(pngFile)}`);
  },

  async all() {
    await commands.fetch(); await commands.build(); await commands.validate(); await commands.preview();
  },
};

function readTiles(region) {
  return region.tiles.map(([i, j]) => {
    const file = path.join(P.out, 'tiles', `${i}_${j}.json`);
    if (!fs.existsSync(file)) throw new Error(`${rel(file)} missing: run "pnpm city:build --region ${region.id}"`);
    const t = readJSON(file);
    if (t.schemaVersion !== TILE_SCHEMA) throw new Error(`${rel(file)}: tile schema ${t.schemaVersion}, expected ${TILE_SCHEMA} (rebuild)`);
    parseTileKey(t.tile.key);
    return t;
  });
}

const cmd = positionals[0] ?? 'all';
if (!commands[cmd]) {
  console.error(`unknown command "${cmd}" (${Object.keys(commands).join(', ')})`);
  process.exit(2);
}
commands[cmd]().catch((e) => { console.error(`\n${e.stack ?? e}`); process.exit(1); });
