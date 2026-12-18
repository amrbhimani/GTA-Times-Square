#!/usr/bin/env node
// City data pipeline. See tools/citydata/README.md.
//
//   pnpm city:calibrate [--write] [--update]           fit the game frame to the level's grid, report residuals
//   pnpm city:datum     [--write] [--update]           set the vertical datum only (street grade at the origin)
//   pnpm city:fetch    --region <id> [--only a,b] [--update] [--concurrency n]
//   pnpm city:build    --region <id>                    normalize the cached data into tiles + region report
//   pnpm city:validate --region <id>                    data-quality gates (exit 1 on failure)
//   pnpm city:preview  --region <id>                    plan-view PNG of the region
//   pnpm city:generate --region <id>                    game content from the validated tiles (terrain, playable grid and elevated roadways)
//   pnpm city          --region <id>                    fetch + build + validate + preview + generate
import fs from 'node:fs';
import path from 'node:path';
import { parseArgs } from 'node:util';
import { fileURLToPath } from 'node:url';
import { Frame, parseTileKey } from './lib/frame.mjs';
import { Store, stableStringify, writeFileAtomic } from './lib/store.mjs';
import { fetchTiles, haloOf } from './lib/fetch.mjs';
import { buildTiles, frameHash, TILE_SCHEMA } from './lib/build.mjs';
import { calibrate, verticalDatum, AVENUE_NAMES, streetName } from './lib/calibrate.mjs';
import { validateRegion } from './lib/validate.mjs';
import { regionSvg, terrainSvg, lidarSvg, renderPng } from './lib/preview.mjs';
import { terrainLayers, TERRAIN_INPUTS, HALO, checkTerrainFrame } from './lib/terrain.mjs';
import { terrainAsset } from './lib/generate.mjs';
import { gridExtension } from './lib/grid.mjs';
import { roadwaysAsset } from './lib/roadways.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const P = {
  sources: path.join(HERE, 'sources.json'),
  frame: path.join(HERE, 'frame.json'),
  regions: path.join(HERE, 'regions.json'),
  lock: path.join(HERE, 'lock.json'),
  raw: path.join(ROOT, 'citydata/raw'),
  out: path.join(ROOT, 'citydata/build'),
  terrainAssets: path.join(ROOT, 'public/assets/world/terrain'),
  roadwayAssets: path.join(ROOT, 'src/data/roadways'),   // imported by the level data (src/data/city.js)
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
  const { FRAME, streets } = await import('../../src/data/districts/midtown_grid.js');
  const nameOf = (id) => AVENUE_NAMES[id] ?? (/^w(\d+)$/.test(id) ? streetName(id.slice(1)) : null);
  return { AVE: FRAME.AVE, ST: FRAME.ST, bounds: FRAME.BOUND, streets, nameOf };
}

async function playableGrid(region, tiles, frameDef) {
  if (region.gridExtension.base !== 'midtown_grid') throw new Error('Unknown base grid for '+region.id);
  const { streets: base } = await import('../../src/data/districts/midtown_grid.js');
  const grid = gridExtension({ region, tiles, frameDef, frameHash:frameHash(frameDef), base });
  console.log('grid: '+['streets','blocks','lots','trees','green','cells','skipped'].map(k=>k+' '+grid[k].length).join(', '));
  return grid;
}

/**
 * frameDef with its vertical datum set: game y = 0 is the level's road surface at the origin, so it is the real
 * street grade there (calibrate.mjs verticalDatum). Provenance goes to calibration.data.datum.
 */
async function withDatum(frameDef, registry, store) {
  const vertical = await verticalDatum({ frameDef, registry, store, update: opt.update, log: console.log });
  store.saveLock();
  console.log(`vertical: street grade at the origin is NAVD88 ${vertical.navd88AtY0M} m (surface through the ${vertical.spots} spot elevations within ${vertical.supportM} m) -> y = 0`);
  const calibration = { ...frameDef.calibration, data: { ...frameDef.calibration?.data, datum: vertical.data } };
  return { ...frameDef, elevation: { navd88AtY0M: vertical.navd88AtY0M, spots: vertical.spots }, calibration };
}

function writeFrame(frameDef) {
  if (!opt.write) { console.log(`(dry run: re-run with --write to save the frame to ${rel(P.frame)})`); return; }
  const { calibration, ...rest } = frameDef;
  writeFileAtomic(P.frame, `${JSON.stringify({ ...rest, calibration }, null, 2)}\n`);
  console.log(`wrote ${rel(P.frame)}: rebuild every region (the frame hash changed)`);
}

function requireCalibrated(frameDef) {
  if (!frameDef.calibration) throw new Error(`${rel(P.frame)} is not calibrated yet: run "pnpm city:calibrate --write" first`);
}

const commands = {
  async calibrate() {
    const { registry, frameDef, store } = load();
    const legacy = await legacyLevel();
    const { frameDef: horizontal, report } = await calibrate({
      frameDef, legacy, legacyBounds: legacy.bounds, registry, store, update: opt.update, log: console.log,
      fitAvenues: ['sixth', 'seventh', 'eighth', 'ninth', 'tenth', 'eleventh'],
    });
    const fitted = await withDatum({ ...horizontal, calibration: { ...report, residuals: undefined } }, registry, store);

    console.log(`\nframe origin ${fitted.origin.lat}, ${fitted.origin.lon}   grid bearing ${fitted.gridBearingDeg} deg`);
    console.log(`fit: ${report.usedInFit} intersections, rms ${report.rmsM} m, max ${report.maxM} m, best uniform scale ${report.similarityScale}`);
    console.log('\nreal avenue x minus level x (m; + means the real avenue is east of the level):');
    for (const [k, v] of Object.entries(report.avenueOffsetM)) console.log(`  ${k.padEnd(9)} ${v.toFixed(2).padStart(7)}   straightness rms ${report.straightnessRmsM[k]} m`);
    console.log('real street z minus level z (m; + means the real street is south of the level):');
    for (const [k, v] of Object.entries(report.streetOffsetM)) console.log(`  W ${k} St   ${v.toFixed(2).padStart(7)}   straightness rms ${report.straightnessRmsM[k]} m`);
    const reportFile = path.join(P.out, 'calibration.json');
    writeFileAtomic(reportFile, `${stableStringify({ ...report, frame: fitted }, 2)}\n`);
    console.log(`\nfull report: ${rel(reportFile)}`);
    writeFrame(fitted);
  },

  // the vertical datum alone, in the frame as calibrated: the horizontal fit (origin, bearing) is left as it is
  async datum() {
    const { registry, frameDef, store } = load();
    requireCalibrated(frameDef);
    const before = frameDef.elevation?.navd88AtY0M;
    const fitted = await withDatum(frameDef, registry, store);
    if (before !== undefined) console.log(`  (was ${before} m: every game y changes by ${(before - fitted.elevation.navd88AtY0M).toFixed(2)} m)`);
    writeFrame(fitted);
  },

  async fetch() {
    const { registry, frameDef, frame, regions, store } = load();
    requireCalibrated(frameDef);
    const region = regionOf(regions, frame), only = opt.only?.split(',');
    if (only) for (const id of only) if (!registry.sources[id] && !registry.rasters?.[id]) throw new Error(`--only: unknown source "${id}"`);
    // The terrain filter reads survey and hydrography records beyond each tile edge.
    checkTerrainFrame(frame.tileSize);
    const halo = { tiles: haloOf(region.tiles, HALO), sources: terrainLayers(registry) };
    const extra = halo.sources.filter(id => !only || only.includes(id));
    console.log(`fetching ${region.tiles.length} tiles of ${region.id} (${only?.join(', ') ?? 'all sources'})` +
      (extra.length ? `, and ${halo.tiles.length} around it (${extra.join(', ')})` : ''));
    const t0 = Date.now();
    const stats = await fetchTiles({ frame, registry, store, tiles: region.tiles, halo, only, update: opt.update, concurrency: Number(opt.concurrency) });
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
      datasets: Object.fromEntries(Object.keys({ ...registry.sources, ...registry.rasters }).map((id) => [id, store.lock.datasets[id] ?? null])),
      totals, tiles: index, issues: issues.toJSON(),
    };
    const file = path.join(P.out, 'regions', `${region.id}.json`);
    writeFileAtomic(file, `${stableStringify(doc, 2)}\n`);
    console.log(`built ${index.length} tiles in ${((Date.now() - t0) / 1000).toFixed(1)} s: ${Object.entries(totals).map(([l, c]) => `${l} ${c}`).join(', ')}`);
    const top = Object.entries(issues.toJSON()).sort((a, b) => b[1].count - a[1].count);
    if (top.length) console.log(`issues (see ${rel(file)}):\n${top.map(([c, e]) => `  ${String(e.count).padStart(6)}  ${c}`).join('\n')}`);
  },

  async validate() {
    const { registry, frameDef, frame, regions } = load();
    const region = regionOf(regions, frame);
    const tiles = readTiles(region);
    const legacy = region.legacyCheck ? await legacyLevel() : null;
    const terrain = TERRAIN_INPUTS.every((id) => registry.sources[id]);
    const { failures, known, notes, metrics } = validateRegion({ tiles, frameHash: frameHash(frameDef), legacy, knownDifferences: region.knownDifferences, terrain, lidar: !!registry.rasters?.lidar });
    // metric names say their unit: ...M metres, ...Count a count, anything else a share
    for (const [k, v] of Object.entries(metrics)) {
      if (k === 'legacyFlow') console.log(`  traffic direction agrees with the level on ${v.agree}/${v.checked} streets`);
      else if (v === null) console.log(`  ${k}: none`);
      else if (k.endsWith('M')) console.log(`  ${k}: ${v.toFixed(3)} m`);
      else if (k.endsWith('Count')) console.log(`  ${k}: ${v}`);
      else console.log(`  ${k}: ${(v * 100).toFixed(2)}%`);
    }
    for (const k of known) console.log(`  known difference: ${k}`);
    for (const n of notes) console.log(`  note: ${n}`);
    if (failures.length) { console.error(`\nFAILED (${failures.length}):\n${failures.map((f) => `  - ${f}`).join('\n')}`); process.exitCode = 1; }
    else {
      if (region.gridExtension) await playableGrid(region, tiles, frameDef);
      console.log('all checks passed');
    }
  },

  async preview() {
    const { frame, regions } = load();
    const region = regionOf(regions, frame);
    const tiles = readTiles(region), legacy = region.legacyCheck ? await legacyLevel() : null, metresPerPx = 0.5;
    const b = region.bounds, size = { width: Math.round((b.maxX - b.minX) / metresPerPx), height: Math.round((b.maxZ - b.minZ) / metresPerPx) + 40 };
    const drawings = [[region.id, regionSvg({ tiles, bounds: b, legacy, title: `${region.name} (red: the level's hand-placed grid)`, metresPerPx })]];
    if (tiles.every((t) => t.terrain)) {
      drawings.push([`${region.id}-terrain`, terrainSvg({ tiles, bounds: b, metresPerPx, title: `${region.name}: street grade, game y`
        + ` (${tiles[0].terrain.method}; dots: spots used, red: inconsistent, orange: on a structure, grey: off the centre lines)` })]);
    }
    if (tiles.every(t => t.terrain?.lidar?.deltaCm)) {
      drawings.push([`${region.id}-lidar`, lidarSvg({ tiles, bounds: b, title: region.name, metresPerPx })]);
    }
    for (const [name, svg] of drawings) {
      const svgFile = path.join(P.out, 'preview', `${name}.svg`), pngFile = svgFile.replace(/\.svg$/, '.png');
      writeFileAtomic(svgFile, svg);
      await renderPng(svgFile, pngFile, size);
      console.log(`wrote ${rel(svgFile)} and ${rel(pngFile)}`);
    }
  },

  // game content, from tiles that pass validation only
  async generate() {
    const { registry, frameDef, frame, regions } = load();
    const region = regionOf(regions, frame);
    const tiles = readTiles(region);
    if (!TERRAIN_INPUTS.every((id) => registry.sources[id])) throw new Error(`generate: sources.json lacks the terrain's inputs (${TERRAIN_INPUTS.join(', ')})`);
    const legacy = region.legacyCheck ? await legacyLevel() : null;
    const hash = frameHash(frameDef);
    const { failures } = validateRegion({ tiles, frameHash: hash, legacy, knownDifferences: region.knownDifferences, terrain: true, lidar: !!registry.rasters?.lidar });
    if (failures.length) throw new Error(`generate: ${region.id} fails ${failures.length} validation check(s); run "pnpm city:validate --region ${region.id}" and fix them first`);
    const grid = region.gridExtension ? await playableGrid(region, tiles, frameDef) : null;
    const { header, bin, checked } = terrainAsset({ region, tiles, frameDef, frameHash: hash });
    if (grid) {
      const file = path.join(ROOT, 'src/data/generated', region.id+'.json');
      writeFileAtomic(file, stableStringify(grid, 2)+'\n');
      console.log('wrote '+rel(file));
    }
    fs.mkdirSync(P.terrainAssets, { recursive: true });
    const binFile = path.join(P.terrainAssets, header.bin), headerFile = path.join(P.terrainAssets, `${region.id}.json`);
    writeFileAtomic(binFile, bin);
    writeFileAtomic(headerFile, `${stableStringify(header, 2)}\n`);
    console.log(`terrain: ${header.cols} x ${header.rows} nodes every ${header.cellM} m from (${header.x0}, ${header.z0}), y ${header.stats.minYM} to ${header.stats.maxYM} m, ${header.stats.noDataNodes} nodes without data`);
    console.log(`  read back with the game's reader at ${checked} points: identical to the tiles`);
    console.log(`wrote ${rel(headerFile)} and ${rel(binFile)} (${(bin.length / 1024).toFixed(0)} KB)`);
    if (region.elevatedRoadways?.length) {
      const doc = roadwaysAsset({ region, tiles, frameDef, frameHash: hash }), file = path.join(P.roadwayAssets, `${region.id}.json`);
      fs.mkdirSync(P.roadwayAssets, { recursive: true });
      writeFileAtomic(file, `${stableStringify(doc, 2)}\n`);
      for (const s of doc.sets) console.log(`roadways: ${s.id}: ${s.stats.ramps} ramp parts, ${s.stats.lengthM} m, deck y ${s.stats.minYM} to ${s.stats.maxYM} m from ${s.stats.deckPoints} survey points, at least ${s.stats.minClearanceM} m above the street grade`);
      console.log(`wrote ${rel(file)}`);
    }
  },

  async all() {
    await commands.fetch(); await commands.build(); await commands.validate(); await commands.preview(); await commands.generate();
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
