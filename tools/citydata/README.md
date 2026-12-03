# City data pipeline

`tools/citydata` turns the City of New York's published survey data into canonical, tiled map data in the game's
frame. The rule it enforces (CLAUDE.md rule 2) is that every real-world number in the map has a source: kerb lines,
footprints, roof heights, street widths, traffic directions and tree positions come from here, not from
hand-typed coordinates.

```
fetch ──► citydata/raw/      raw API responses, gzipped, pinned by tools/citydata/lock.json
build ──► citydata/build/    normalized tiles in the game frame + a per-region report
validate                     data-quality gates and a cross-check against the current level
preview ► citydata/build/preview/<region>.png
```

`generate` (map data → level content in the JS generators) and the Godot build come next and read
only `citydata/build/tiles`. Nothing downstream may call the city's APIs.

## Commands

| Command | What it does |
|---|---|
| `pnpm city --region midtown_west` | fetch + build + validate + preview |
| `pnpm city:fetch --region <id> [--only buildings,streets] [--update] [--concurrency 4]` | download what the cache and lock do not already have |
| `pnpm city:build --region <id>` | normalize the cached raw data into tiles and `citydata/build/regions/<id>.json` |
| `pnpm city:validate --region <id>` | run the gates; exit code 1 on any failure |
| `pnpm city:preview --region <id>` | plan-view PNG (land, water, parks, roadbed, sidewalks, buildings by height, kerbs, trees, the level's grid in red) |
| `pnpm city:calibrate [--write] [--update]` | fit the game frame to the real street centre lines and report residuals |
| `pnpm test` | unit tests (no network) |

Set `SOCRATA_APP_TOKEN` to raise the API's rate limit. The pipeline runs without one.

## The game frame (`frame.json`)

Right-handed, Y up, metres. +x runs crosstown east, −z runs uptown along the Manhattan grid, and 7th Avenue is
x = 0. This frame is shared with `src/data/city.js` and `godot/PORT.md`.

- **Projection:** a local transverse Mercator (scale factor 1, WGS84) centred on `origin`, rotated by
  `gridBearingDeg` (the grid's bearing east of true north). Over 10 km, distortion is below 1 mm per km, and the
  round trip is exact to 1 mm (tested).
- **Calibration:** `city:calibrate` intersects the city's centre lines (CSCL) for 7th–11th Avenue × 41st–48th
  Street and fits a rigid transform to the level's hand-placed grid. The current fit has an RMS of 1.24 m over
  48 intersections, with a worst case of 4.09 m. Per-avenue offsets are within ±1.5 m. 12th Avenue (the curved
  West Side Highway, which the level places 27.8 m off) is reported but kept out of the fit. Re-running with
  `--write` changes every tile's frame hash, so all tiles must be rebuilt (validation enforces this).
- **Elevation:** `y = NAVD88 metres − elevation.navd88AtY0M`, so y = 0 is the level's road surface at the origin.
- **Tiles:** `tileSize` metres, half-open `[i·T, (i+1)·T)` on x and z. Key `"i_j"`.

## Tile schema (`citydata/build/tiles/<i_j>.json`, `schemaVersion: 1`)

Every tile records the frame hash and the source datasets it was built from, including `rowsUpdatedAt` and the
SHA-256 of each raw input. Coordinates are game metres rounded to 1 cm. Polygons are `{outer, holes}` with open
rings: outer rings are counter-clockwise in (x, z) (positive signed area) and holes are clockwise. Lines are
arrays of `[x, z]`.

| Layer | Split | Key fields |
|---|---|---|
| `buildings` | whole | `id` (DOITT_ID), `bin`, `bbl`, `kind`, `heightM` (roof above ground), `groundY`, `groundNavd88M`, `yearBuilt`, `footprint`, `lot` (PLUTO: `lotFloors`, `bldgClass`, `landUse`, …) |
| `streets` | whole | `id` (physical id), `name`, `type`, `flow` (`forward`/`backward`/`both`/`none` relative to line order), `widthM`, `travelLanes`, `parkingLanes`, `bikeLane`, `speedLimitMph`, `level` (from/to relative to grade), `lines` |
| `trees` | whole | `id`, `position`, `trunkDiameterCm`, `species`, `health`, `curbLocation` |
| `curbs`, `shoreline` | clip | `id`, `featCode`, `lines` |
| `sidewalks`, `roadbed`, `parks`, `water` | clip | `id`, `featCode` / `name`, `polygons` |

- **whole:** the feature is stored in exactly one tile, the one containing a point that lies on the feature
  (its anchor). A building that straddles a tile edge is stored whole in one tile.
- **clip:** the feature is cut at tile edges (polyclip-ts for polygons, Liang–Barsky for lines). Each piece keeps
  the same `id`, so the pieces can be joined back up.
- Planimetric layers have no stable upstream key (`SOURCE_ID` repeats and is often 0). Their `id` is therefore a
  hash of the geometry, which is stable across runs and the same in every tile.

Records the data dictionary says are not physical objects are dropped and counted in the region report. These
include placeholder footprints, demolished buildings, paper streets and ferry routes. A code that is not in the
dictionary throws `SchemaDriftError` and stops the build. The mapping tables are in `lib/layers.mjs`. Each source's
data-dictionary URL is in `sources.json`.

## The lockfile and reproducibility

`lock.json` is committed. For each source and tile it records a hash of the exact request and the SHA-256 and
record count of the response. It also records each dataset's `rowsUpdatedAt`.

- A fetch whose cached file matches the lock touches no network. A full re-fetch of `midtown_west` takes about
  2 seconds.
- If the request changed (because `sources.json` or `regions.json` were edited) or the city republished the data,
  the run stops with the source, the tile and both hashes. Re-run with `--update` to accept the change, then
  review the diff in `lock.json` and the region report the way you would review code.
- Building twice from the same raw data produces byte-identical tiles. This was verified by hashing all 37 output
  files before and after a rebuild. There are no timestamps in the output, and every collection is sorted by `id`.

**Limitation:** Socrata serves only the current version of each dataset. The lock *detects* upstream change but
cannot *restore* old data, so a lost `citydata/raw` on a machine after the city republishes can't be reproduced
exactly. Before production, archive `citydata/raw` per lock revision (Git LFS or a versioned bucket keyed by the
lock's hashes). Until then, keep the raw cache when you upgrade machines.

## Validation (`city:validate`)

| Gate | Threshold | midtown_west now |
|---|---|---|
| Buildings with a roof height | ≥ 98% | 99.64% |
| Buildings joined to a PLUTO lot | ≥ 95% | 99.76% |
| Street segments with a width | ≥ 95% | 97.01% |
| Feature ids unique per layer | 100% | ok |
| Every tile built in the current frame | all | ok |
| Traffic direction vs. the level (regions with `legacyCheck`) | all agree or documented | 13/14, 11th Ave documented |

`knownDifferences` in `regions.json` records reviewed disagreements and the reason for each. A known difference
that no longer occurs is itself a failure, so stale entries can't build up. Expected data gaps that are not
failures go in the region report under `issues`, by code, with a count and example ids.

## Adding a region

1. Add an entry to `regions.json`: game-frame `bounds`, a `note` describing the area, and `legacyCheck: false`
   unless the level already covers it.
2. Run `pnpm city --region <id>`. New tiles are fetched and added to `lock.json`.
3. Read the validation output and the preview PNG. Fix gaps at the source (mapping tables, new dictionary codes)
   rather than lowering a threshold. If you must change a threshold, record the reason next to it in
   `lib/validate.mjs`.
4. Commit `regions.json` and `lock.json` together.

Regions may overlap. A tile is built once from all the data that touches it, so the same tile key always contains
the same content whichever region requested it.

## Adding a source

Add it to `sources.json` with the dataset id, its data-dictionary URL, `terms`, the spatial filter type
(`geometry`, `latlon` or `join`), a total-order `id` column and the exact `select` list. Add a normalizer to
`LAYERS` in `lib/layers.mjs` with units converted and codes mapped from the dictionary, plus a test in
`test/layers.test.mjs`. Record the licence in `CREDITS.md`.

## Sources and licences

All current sources are NYC Open Data, published by the City of New York under the NYC Open Data Terms of Use
(https://opendata.cityofnewyork.us/overview/#termsofuse). They are credited in `CREDITS.md`. Have the terms
reviewed before release, as with every other licence in this project. OpenStreetMap is not used. If it is added,
it brings the ODbL share-alike and attribution obligations, which must be reviewed before it is mixed into
shipped data.

| Layer | Dataset | Notes |
|---|---|---|
| buildings | Building Footprints `5zhs-2jue` | heights in feet above ground, ground elevation in feet NAVD88 |
| lots | Primary Land Use Tax Lot Output (PLUTO) `64uk-42ks` | `numfloors` is for the tallest building on the lot, hence `lotFloors` |
| streets | Centerline (CSCL) `inkn-q76z` | width in feet, TRAFDIR relative to digitization direction |
| curbs, sidewalks, roadbed, shoreline, parks | NYC Planimetric Database `5xvt-8cbk`, `52n9-sdep`, `i36f-5ih7`, `59xk-wagz`, `y6ja-fw4f` | planimetric capture from aerial imagery |
| water | Hydrography `pjs3-c3z5` | |
| trees | 2015 Street Tree Census `uvpi-gqnh` | ten years old; species and positions are right, sizes have grown |

## Known limitations

- MapPLUTO lot polygons are not imported yet. Lots are attributes on buildings, so empty lots and plazas have no
  boundary of their own.
- Building footprints carry one roof height. Setbacks, spires and podiums need a 3D massing source, such as the city's
  3-D Building Model. Its licence and its age must be checked before it is adopted.
- Planimetric feature codes are kept as raw `featCode` values until a generator needs to tell them apart. Map
  them from the dictionary at that point.
- Street furniture, signals, signs, subway entrances and building façades are not covered by these datasets.
