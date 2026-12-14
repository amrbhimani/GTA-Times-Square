# City data pipeline

`tools/citydata` turns the City of New York's published survey data into canonical, tiled map data in the game's
frame. The rule it enforces (CLAUDE.md rule 2) is that every real-world number in the map has a source: kerb lines,
footprints, roof heights, street widths, traffic directions, tree positions and the height of the ground come from
here, not from hand-typed coordinates.

```
fetch ──► citydata/raw/      raw API responses, gzipped, pinned by tools/citydata/lock.json
build ──► citydata/build/    normalized tiles in the game frame (with a terrain grid each) + a per-region report
validate                     data-quality gates and a cross-check against the current level
preview ► citydata/build/preview/<region>.png and <region>-terrain.png
generate ► public/assets/     game content from tiles that pass validation: today the terrain asset
```

`generate` reads only `citydata/build/tiles`, and refuses a region that fails validation. Nothing downstream
may call the city's APIs. More of the level (streets, lots, buildings) is to be generated from the tiles the same way.

## Commands

| Command | What it does |
|---|---|
| `pnpm city --region midtown_west` | fetch + build + validate + preview + generate |
| `pnpm city:fetch --region <id> [--only buildings,streets] [--update] [--concurrency 4]` | download what the cache and lock do not already have, plus the elevation and street data of the ring of tiles around the region (the terrain reads it) |
| `pnpm city:build --region <id>` | normalize the cached raw data into tiles and `citydata/build/regions/<id>.json` |
| `pnpm city:validate --region <id>` | run the gates; exit code 1 on any failure |
| `pnpm city:generate --region <id>` | write the region's terrain asset (`public/assets/world/terrain/<id>.json` + `.bin`, below), after checking the tiles pass validation; it reads the asset back with the game's reader and compares it with the tiles |
| `pnpm city:preview --region <id>` | plan-view PNG (land, water, parks, roadbed, sidewalks, buildings by height, kerbs, trees, the level's grid in red), and a terrain PNG (street grade in 0.5 m bands, with every spot elevation marked by how it was used) |
| `pnpm city:calibrate [--write] [--update]` | fit the game frame to the real street centre lines and report residuals; also sets the vertical datum |
| `pnpm city:datum [--write] [--update]` | set the vertical datum only, leaving the horizontal fit as it is |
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
- **Elevation:** `y = NAVD88 metres − elevation.navd88AtY0M`, so y = 0 is the level's road surface at the origin
  (7th Avenue midway between 44th and 45th Street, where Broadway crosses it). `navd88AtY0M` is the terrain
  surface (below) evaluated at the origin: 14.74 m, from the 11 street spot elevations within 53 m. It used to be the median ground elevation of nearby building
  footprints (15.39 m), which is the ground at the building line, about 0.65 m above the roadway. Changing the
  datum changes the frame hash, so every tile must be rebuilt.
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
| `elevation` | whole | `id`, `kind` (`spot`: road surface; `bridge`, `water`, `roof`), `position`, `navd88M`, `y`, `sourceId`, `status` |
| `curbs`, `shoreline` | clip | `id`, `featCode`, `lines` |
| `sidewalks`, `roadbed`, `parks`, `water` | clip | `id`, `featCode` / `name`, `polygons` |

- **whole:** the feature is stored in exactly one tile, the one containing a point that lies on the feature
  (its anchor). A building that straddles a tile edge is stored whole in one tile.
- **clip:** the feature is cut at tile edges (polyclip-ts for polygons, Liang–Barsky for lines). Each piece keeps
  the same `id`, so the pieces can be joined back up.
- Planimetric layers have no stable upstream key (`SOURCE_ID` repeats and is often 0). Their `id` is therefore a
  hash of the geometry, which is stable across runs and the same in every tile. Elevation points hash their
  position with their subtype and value, because a few points citywide share a position.

Each tile also has a `terrain` object: the street-grade height grid of the tile.

| Field | Meaning |
|---|---|
| `grid` | `x0`, `z0` (the tile's corner), `cellM` (4), `cols` × `rows` (65 × 65, the far edges included, so neighbours share their edge nodes), `yCm`: game y in integer centimetres, row-major from `z0`, `null` where there is no survey within reach |
| `spots` | every spot elevation anchored in the tile: `use` (`grade`, `inconsistent`, `off_grade`, `off_centreline`), `streetId`, `residualM` (spot minus surface), and for `grade` spots `looM` (spot minus the surface built without it) |
| `method`, `params` | the algorithm version and every parameter it ran with |
| `inputs` | the raw entries it read (the tile and its 8 neighbours) with their SHA-256 |

Sample it with `sampleTerrain(terrain, x, z)` in `lib/terrain.mjs` (bilinear; `null` outside the grid or next to a
gap).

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
- Building twice from the same raw data produces byte-identical tiles. This was verified by rebuilding
  `midtown_west` from scratch and comparing every tile byte for byte. There are no timestamps in the output, and
  every collection is sorted by `id`. The terrain sums its inputs in `id` order, so its floating point is
  deterministic too.

**Limitation:** Socrata serves only the current version of each dataset. The lock *detects* upstream change but
cannot *restore* old data, so a lost `citydata/raw` on a machine after the city republishes can't be reproduced
exactly. Before production, archive `citydata/raw` per lock revision (Git LFS or a versioned bucket keyed by the
lock's hashes). Until then, keep the raw cache when you upgrade machines.

## Terrain: the street-grade surface

The city's planimetric survey records the road surface height at the centre of the roadbed at every intersection,
mid-block, and every 200 ft (`9uxf-ng6q`, ASPRS vertical Class 2 at 1"=100'). The build turns those spots into one
height grid per tile (`lib/terrain.mjs` documents the method and the measurements behind every parameter):

1. **Classify.** A spot belongs to its nearest centre line within 5 m. It is a grade candidate only if that line is
   at grade (CSCL level 0) at both ends. Spots on ramps, viaducts and tunnels (`off_grade`) and spots away from any
   centre line (`off_centreline`) are left out.
2. **Screen.** Each candidate is compared with a robust plane through the other candidates within 100 m. More
   than 1 m off, it is rejected as `inconsistent`. These are mostly spots on structures the level codes do not
   show, such as W 41st Street and Dyer Avenue under the bus-terminal ramps.
3. **Surface.** At every 4 m node, a weighted plane through the accepted spots nearby (moving least squares), with
   a support that adapts to how dense the survey is.

On Midtown West, each accepted spot is predicted from the others to 0.20 m RMS. That is about the survey's own
accuracy, and better than a spline (0.23 m) or a triangulated surface (0.25 m). The accepted street grade rises
from 1.7–3.2 m NAVD88 along 12th Avenue to 16–19 m along 6th Avenue and 22 m towards 5th Avenue; 7th Avenue stays
within 13.7–16.8 m.

A tile's terrain reads the elevation and street data of its 8 neighbours, which is why `city:fetch` also fetches
that ring around the region. Every input sum is local and ordered, so a tile is identical whichever region builds
it, and the nodes on a shared edge are identical in both tiles.

### The terrain asset (`public/assets/world/terrain/<region>.json` + `.bin`, `schemaVersion: 1`)

`city:generate` merges the tiles' grids into one grid over the region's bounds, the form the game loads. It is
committed with the other assets, so the game runs without the pipeline's cache. The browser reads it with
`src/core/terrain.js` (the level's `terrain.src`, loaded at boot into `G.terrain`) and Godot with
`godot/scripts/world/terrain.gd` (copied by `pnpm godot:assets`). The pipeline samples its tiles with the same
function as the browser (`gridHeight`), and `tools/test/terrain.test.mjs` checks that Godot gives the same heights
to 1e-9 m.

| Header field | Meaning |
|---|---|
| `x0`, `z0`, `cellM`, `cols`, `rows` | node (c, r) is at (x0 + c·cellM, z0 + r·cellM); nodes are stored row by row, x fastest |
| `encoding`, `noData` | `int16le-cm`: each node is a little-endian int16 of game y in centimetres; `noData` (−32768) where the survey does not reach |
| `bin`, `binSha256` | the heights file beside the header, and its SHA-256: both readers refuse a pair from different runs |
| `method`, `params`, `frameHash`, `navd88AtY0M` | how the tiles were built and in which frame and datum |
| `sources`, `inputsSha256` | the datasets, and a hash of every raw input entry the region's terrain read |
| `stats` | lowest and highest y, nodes without data |

A height is bilinear between the four nodes around the point, and there is none (null in JS, NAN in Godot) outside
the grid or in a cell with a node without data. Midtown West: 532 × 169 nodes, 176 KB. On land, y runs from −13.1 m
by the West Side Highway to 4.8 m by Sixth Avenue and 41st Street; over the river, where the surface carries on out
to the piers, it reaches −16.5 m. The 14,334 nodes without data are all over the Hudson, west of the bulkhead.
Loading takes about 16 ms in the browser and a height about 30 ns.

## Validation (`city:validate`)

| Gate | Threshold | midtown_west now |
|---|---|---|
| Buildings with a roof height | ≥ 98% | 99.64% |
| Buildings joined to a PLUTO lot | ≥ 95% | 99.76% |
| Street segments with a width | ≥ 95% | 97.01% |
| Feature ids unique per layer | 100% | ok |
| Every tile built in the current frame | all | ok |
| Traffic direction vs. the level (regions with `legacyCheck`) | all agree or documented | 13/14, 11th Ave documented |
| Candidate spot elevations accepted by the screen | ≥ 95% | 97.1% |
| Terrain grid vs. the accepted spots, RMS / worst | ≤ 0.12 m / ≤ 0.6 m | 0.085 m / 0.42 m |
| Each accepted spot predicted from the others, RMS | ≤ 0.25 m | 0.201 m |
| Vertices of roadbed, sidewalks, kerbs and buildings with a terrain height | ≥ 99.8% | 99.91% (the rest are piers, listed as notes) |
| Terrain nodes that differ between neighbouring tiles | 0 | 0 |
| Terrain y at the origin | 0 ± 0.01 m | 0.000 m |

`knownDifferences` in `regions.json` records reviewed disagreements and the reason for each. A known difference
that no longer occurs is itself a failure, so stale entries can't build up. Expected data gaps that are not
failures go in the region report under `issues`, by code, with a count and example ids. Validation prints the
features with no terrain height as `note:` lines.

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
| elevation | NYC Planimetric Database: Elevation Points `9uxf-ng6q` | US survey feet, NAVD88; 2022 capture |

## Known limitations

- MapPLUTO lot polygons are not imported yet. Lots are attributes on buildings, so empty lots and plazas have no
  boundary of their own.
- Building footprints carry one roof height. Setbacks, spires and podiums need a 3D massing source, such as the city's
  3-D Building Model. Its licence and its age must be checked before it is adopted.
- Planimetric feature codes are kept as raw `featCode` values until a generator needs to tell them apart. Map
  them from the dictionary at that point.
- Street furniture, signals, signs, subway entrances and building façades are not covered by these datasets.
- The terrain is the street network at grade. Structures are not in it yet: ramps, viaducts, the bus-terminal
  ramps, the Lincoln Tunnel approaches and the piers. Their spot elevations are kept in `elevation` and marked
  `off_grade` or `inconsistent`, ready for that step. Where a structure's road is coded at grade, as the Lincoln
  Tunnel exit in the Dyer Avenue cut, the surface follows its spots down (to 0.4 m NAVD88) as a smooth dip about
  40 m across rather than a walled cut. Piers more than 100 m from a street spot have no terrain at all.
- Between streets (inside blocks, parks and plazas) the surface is interpolated from the streets around it. The
  city's 2017 LiDAR bare-earth model (hosted by NOAA as `NYC_topobathy_BE_DEM_2017_9307`, with no access constraints listed; licence to be confirmed) would measure those
  areas directly and is the next source to evaluate.
- Streets and collision use the same terrain in the browser and Godot. Procedural buildings use their lot centre
  heights and foundations that reach below the lowest sampled edge. Piers extend the shoreline grade and the water
  plane is provisionally at 0 m NAVD88. Surveyed entrances, pier elevations and tides remain separate work.
  See [Terrain in the Godot port](../../godot/PORT.md#terrain-scriptsworldterraingd) for the export and verification commands.
