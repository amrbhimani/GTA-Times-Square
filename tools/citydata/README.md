# City data pipeline

`tools/citydata` turns the City of New York's published survey data into canonical, tiled map data in the game's
frame. The rule it enforces (CLAUDE.md rule 2) is that every real-world number in the map has a source: kerb lines,
footprints, roof heights, street widths, traffic directions, tree positions and the height of the ground come from
here, not from hand-typed coordinates.

```
fetch ──► citydata/raw/      raw API responses and GeoTIFF windows, gzipped, pinned by tools/citydata/lock.json
build ──► citydata/build/    normalized tiles in the game frame (with a terrain grid each) + a per-region report
validate                     data-quality gates and a cross-check against the current level
preview ► citydata/build/preview/<region>.png and <region>-terrain.png
generate ► public/assets/world/terrain/, src/data/roadways/, src/data/generated/
```

`generate` reads only `citydata/build/tiles`, and refuses a region that fails validation. Nothing downstream
may call the city's APIs. The authored grid in `src/data/districts/midtown_grid.js` anchors the cross-check and the playable extension.

## Commands

| Command | What it does |
|---|---|
| `pnpm city --region midtown_west` | fetch + build + validate + preview + generate |
| `pnpm city:fetch --region <id> [--only buildings,streets] [--update] [--concurrency 4]` | download what the cache and lock do not already have, plus elevation, street and water data from the ring of tiles around the region (the terrain reads it) |
| `pnpm city:build --region <id>` | normalize the cached raw data into tiles and `citydata/build/regions/<id>.json` |
| `pnpm city:validate --region <id>` | run the gates; exit code 1 on any failure |
| `pnpm city:generate --region <id>` | write the region's terrain asset (`public/assets/world/terrain/<id>.json` + `.bin`, below) and, when the region lists `elevatedRoadways`, its elevated roadways asset (`src/data/roadways/<id>.json`, below), after checking the tiles pass validation; it reads the asset back with the game's reader and compares it with the tiles |
| `pnpm city:preview --region <id>` | plan-view PNG (land, water, parks, roadbed, sidewalks, buildings by height, kerbs, trees, the level's grid in red), and a terrain PNG (0.5 m bands with survey points) and a LiDAR change map (blue is lower, orange is higher, cream is unchanged) |
| `pnpm city:calibrate [--write] [--update]` | fit the game frame to the real street centre lines and report residuals; also sets the vertical datum |
| `pnpm city:datum [--write] [--update]` | set the vertical datum only, leaving the horizontal fit as it is |
| `pnpm test` | unit tests (no network) |

To upgrade a cached Midtown West build, run `pnpm install`, then run these commands.

```sh
pnpm city:fetch --region midtown_west --only lidar,water
pnpm city:build --region midtown_west
pnpm city:validate --region midtown_west
pnpm city:generate --region midtown_west
pnpm godot:assets
pnpm godot:export --only=world
pnpm godot:build
```

On a fresh checkout use a full fetch. The browser and Godot read the same generated grid.
A change to the heights requires rebuilding the world meshes and collision shapes too.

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
| `inputs` | raw entries for the tile and its neighbours with their SHA-256 |
| `lidar` | applied `deltaCm` in grid order for preview and counts of supported land nodes, DEM returns, rejected samples, protected nodes and changed heights, plus the largest change in cm. Adjacent tiles each count their shared edge |
| `spots[].lidarDifferenceM` | DEM minus the road survey before blending, in metres, for accepted spots |

Sample it with `sampleTerrain(terrain, x, z)` in `lib/terrain.mjs` (bilinear; `null` outside the grid or next to a
gap).

Records the data dictionary says are not physical objects are dropped and counted in the region report. These
include placeholder footprints, demolished buildings, paper streets and ferry routes. A code that is not in the
dictionary throws `SchemaDriftError` and stops the build. The mapping tables are in `lib/layers.mjs`. Each source's
data-dictionary URL is in `sources.json`.

## The lockfile and reproducibility

`lock.json` is committed. For each source and tile it records a hash of the exact request and the SHA-256 and
record count of the response. It also records each vector dataset’s `rowsUpdatedAt` and the NOAA sheet index checksum and overview level.

- A LiDAR fetch with matching cache entries runs offline. Vector fetches still query dataset metadata.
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

### LiDAR between streets

The [2017 NYC bare-earth DEM](https://www.fisheries.noaa.gov/inport/item/64732) has a 1 US survey foot grid.
`sources.json` records the [NOAA sheet index](https://coast.noaa.gov/htdata/raster5/elevation/NYC_topobathy_BE_DEM_2017_9307/),
its SHA-256 and the bounds derived from its VRT. `lib/lidar.mjs` requests only intersecting windows via HTTP ranges.
Overview 2 provides roughly 1.22 m pixels, fine enough for several returns per 4 m terrain cell. The 36 cached
windows for Midtown West take about 11 MB compressed. The game never downloads the DEM.

1. Project each node through the game frame into NAD83(2011) New York Long Island (EPSG 6539). The horizontal
   transformation approximates WGS84 and NAD83(2011) as coincident. Treat the northwest raster origin as a pixel
   corner. Take the median of valid pixel centres within 2.5 m and convert NAVD88 survey feet to metres with
   `1200 / 3937`. Compare on the survey datum before applying the game offset.
2. Compute the difference from the fitted road surface. Exclude water, missing returns and differences of 1.5 m
   or more. Taper differences above 0.75 m. Smooth the remaining corrections with a Gaussian kernel (6 m sigma,
   12 m support in each axis). Rejected pixels contribute zero. A node over water or without a DEM sample keeps
   its original value. A node outside the street fit stays empty.
3. Leave the road fit unchanged within the mapped at-grade roadway plus 6 m, and within one cell diagonal of
   each accepted spot. Ease in the smoothed correction over the following 20 m. Paths use spot protection only.
   These distances are design choices for smooth gameplay. The playable street grid sometimes diverges from
   CSCL, particularly along 12th Avenue, so some rendered roadway also receives a correction.
4. Round the correction to centimetres and store the result in the existing height grid. The 20 m raster margin
   covers the filter and pixel neighbourhood. `city:validate` checks tile seams, source hashes, DEM coverage,
   the independent comparison with the street survey and the final fit. `city:preview` writes the applied differences to `citydata/build/preview/<region>-lidar.png`.
   Only the merged terrain ships in the game.

A tile's terrain reads the elevation, street and water data of its 8 neighbours, which is why `city:fetch` also fetches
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
by the West Side Highway to 5.4 m near Sixth Avenue and 41st Street; over the river, where the surface carries on out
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
| LiDAR coverage on land supported by the street fit | ≥ 99% | 100% |
| Median absolute difference between DEM and accepted road spots | ≤ 0.50 m | 0.23 m at 791 spots |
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

### The elevated roadways asset (`src/data/roadways/<region>.json`, `schemaVersion: 1`)

Ramps and viaducts above the street grade, written by `city:generate` (`lib/roadways.mjs`) for the structures a
region lists as `elevatedRoadways` in `regions.json`: `{ id, name, streetName }`, where `streetName` is a regular
expression matched against the CSCL street name of `ramp` records. Which structures to build is a design choice.
Everything about them is the survey's:

- **Centre line:** the CSCL ramp's line, its pieces joined, cut to the region's bounds.
- **Width:** the CSCL street width (the roadway). A ramp the CSCL gives no width takes the width of the ramp of the
  same name that continues it at an end, and `widthFrom` names that ramp. A ramp with neither stops the stage.
- **Deck height:** the planimetric elevation points on the deck: `bridge` points, and `spot` points at least 3 m
  above the terrain (a spot under a ramp belongs to the street, a spot that high to the deck). A point belongs to
  the nearest ramp whose width covers it. A ramp's profile is the straight line between its points in order along
  it; where ramps meet they share the height of the nearest point along any of them; past its last point a ramp
  runs level. A ramp with no height on it or on a ramp it joins stops the stage, and so does a profile steeper
  than 12 % (a point from a deck above or below).

| Field | Meaning |
|---|---|
| `sets[].ramps[]` | one per CSCL ramp and part (`id` is the CSCL physical id; a ramp that leaves the region and returns has several parts) |
| `points` | the centre line as `[x, y, z]` in the game frame; y is the road surface of the deck. Straight lines between points are the profile |
| `widthM`, `widthFrom`, `travelLanes`, `flow`, `level` | from the CSCL record (`level` is its from/to level code; the heights do not use it) |
| `ends` | for each end: `joint` (another ramp of the set continues there), `open` (nothing does) or `clipped` (cut by the region's bounds) |
| `heights` | the survey points the profile passes through: elevation point id, kind, distance along the part, y |
| `stats` | per set: parts, length, lowest and highest deck, lowest clearance above the terrain, deck points used (over the whole structure, the part outside the region included) |
| `method`, `params`, `frameHash`, `navd88AtY0M`, `sources`, `inputsSha256` | as in the terrain asset |

The level imports the file (`src/data/city.js`, `level.roadways`), so it reaches Godot inside `level.json`. Its
reader and plan geometry are `src/core/roadways.js`; `src/world/landmarks/ramps.js` builds the decks, parapets,
piers and collision boxes, which `pnpm godot:export --only=world` carries to Godot with the rest of the world. The
survey does not say what carries a deck: deck depth, parapets and pier spacing are design choices, labelled in
`ramps.js`. Buildings the level generator put where a deck runs are removed (`clearLotsUnderDecks`): in the survey
that ground is open under the ramps. The street module paves the footprints they leave
(`level.yards`), so there is ground to stand on under the decks.

Midtown West has one set, `port_authority_ramps`: nine CSCL records (five ramps and the four short connectors that end them at Ninth Avenue's centre line), 538 m, over Ninth Avenue south of
W 41st Street. Their decks stand 1.5 to 14.6 m above the datum and at least 8.6 m above the street. The generator imports only the authored grid, so it can rebuild missing assets.

## Extending the playable grid

The `gridExtension` entry in `regions.json` connects the north edge of the original grid to
surveyed cross streets. The shipped `midtown_west` region runs through W 50th. To grow the same strip,
move `bounds.minZ` north (more negative), leaving at least 36 m past the outermost junction for closures.
Keep the calibration fixed. Run `pnpm city --region midtown_west`, review the preview and the generated
`skipped` records, then run `pnpm test` and the Godot refresh commands above. When all overlapping
tiles have already been cached, the fetch stage can be omitted. Check the exported road corridors with
`godot --headless --path godot --script res://tools/extension_probe.gd`. For street views use
`pnpm godot:shot -- --shot w49 --tod midday --out shots/w49.png` or any generated street ID.

The output in `src/data/generated/midtown_west.json` has schema version 1. It replaces the old
perimeter above W 48th. It never rewrites the authored block IDs south of that seam.
The street renderer derives intersections, pavement, ramps, crossings, signals and lamps from these
rows and blocks. The building and props modules create the corresponding collision shapes.

- `lib/streets.mjs` indexes survey features by tile and builds a directed graph from CSCL endpoints
  with level codes. The underlying tiles retain the original lines, footprints and per-segment attributes.
  A grid row uses the median centre, roadway width and lane counts, and sidewalk widths measured at
  segment midpoints. W 49th runs west, W 50th east. The short two-way bridge segment on W 49th shares
  the corridor direction in gameplay. The existing avenues continue on their authored alignments.
- `lib/grid.mjs` clips surveyed footprints against buildable blocks and fits non-overlapping rectangles.
  The facade kit requires at least 5 m per side and quantizes storeys. Taller buildings can use a tower.
  Source IDs, measured heights and rejected footprints remain available for review. Street trees use
  census points with grate, corner and pole clearance. A named playground is represented by open lawn.
- Cell boundaries follow street centres. A larger import creates additional cells automatically.
  The current adapter supports continuous numbered cross streets on the north edge. Irregular streets
  such as Broadway, grade-separated routes and nonrectangular lots need additional render and navigation
  support. A Manhattan-wide build also needs bounded streaming of nearby detail and separate skyline
  geometry. The current runtimes still retain the complete world.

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

The vector sources are NYC Open Data, published by the City of New York under the NYC Open Data Terms of Use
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
| lidar | NOAA Digital Coast `9307` | NYC DoITT bare-earth model, NAVD88 survey feet, May–July 2017. See InPort use constraints and CREDITS.md |
| elevation | NYC Planimetric Database: Elevation Points `9uxf-ng6q` | US survey feet, NAVD88; 2022 capture |

## Known limitations

- MapPLUTO lot polygons are not imported yet. Lots are attributes on buildings, so empty lots and plazas have no
  boundary of their own.
- Building footprints carry one roof height. Setbacks, spires and podiums need a 3D massing source, such as the city's
  3-D Building Model. Its licence and its age must be checked before it is adopted.
- Planimetric feature codes are kept as raw `featCode` values until a generator needs to tell them apart. Map
  them from the dictionary at that point.
- Street furniture, signals, signs, subway entrances and building façades are not covered by these datasets.
- The terrain is the street network at grade. Structures are not in it: their spot elevations are kept in
  `elevation` and marked `off_grade` or `inconsistent`. Inside Midtown West the centre lines above grade (CSCL
  level 4) are the Port Authority Bus Terminal ramps over Ninth Avenue south of W 41st Street, which are built
  (the elevated roadways asset, above), and the Manhattan Cruise Terminal ramp along Twelfth Avenue (z −254 to
  −121) and the W 46th Street pedestrian overpass, which are not built yet. The Lincoln Tunnel approaches and the
  Dyer Avenue cut start near W 39th Street (z ≥ 420), south of this region (z ≤ 340); Dyer Avenue between W 41st
  and W 42nd Street is an ordinary street at grade. Piers more than 100 m from a street spot have no terrain.
- The bus terminal's ramps are decks to look at and drive under. Nothing drives on them: there is no way up inside
  the map (they come from Dyer Avenue and the tunnel, south of z = 340), and traffic and navigation do not know
  them. Their centre lines stop at Ninth Avenue's centre line in the CSCL; the game carries each deck on, level,
  into the terminal's wall (`dockReach` in `ramps.js`). Deck heights are sparse (about one point every 30 to 60 m),
  so short dips and crests between points are not in the profile. Collision is axis-aligned boxes, which
  overstate a deck that runs diagonally by up to its own width.
- The bare-earth survey reflects 2017 conditions and contains interpolated values beneath buildings.
  Filters preserve the general shape of open ground. Small features and grade-separated surfaces need dedicated meshes.
- Streets and collision use the same terrain in the browser and Godot. A procedural building's floor
  datum is the highest pavement on its lot's perimeter. Each ground-floor unit (shopfront, lobby, garage, wall
  section) is level and seated at the pavement under its middle, its foot follows the pavement exactly, and the wall
  band below the first floor takes up the difference (`src/world/buildings/batch.js`, `Frame.my`). Landmarks keep
  their lot-centre height. Foundations reach below the lowest sampled edge. Piers extend the shoreline grade and the water
  plane is provisionally at 0 m NAVD88. Surveyed entrances, pier elevations and tides remain separate work.
  See [Terrain in the Godot port](../../godot/PORT.md#terrain-scriptsworldterraingd) for the export and verification commands.
