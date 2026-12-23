# GTA Times Square

An open-world driving and shooting game set on Manhattan Island, New York, that runs in the browser. It is built with [three.js](https://threejs.org/).

![Driving down 42nd Street](screenshots/driving.jpg)
![Times Square at night](screenshots/times-square-night.jpg)
![42nd Street at sunset](screenshots/42nd-street-sunset.jpg)

## Run it

You need [Node.js](https://nodejs.org/) 22.12 or later and [pnpm](https://pnpm.io/).

```bash
git clone https://github.com/pattssun/GTA-Times-Square.git
cd GTA-Times-Square
pnpm install
pnpm dev
```

Open the address that `pnpm dev` prints, usually http://localhost:5173, and click **Enter Times Square**. The first load takes a few seconds.

## Manhattan in the browser

The default city connects Midtown West to the rest of Manhattan Island. Press **Esc** and use **−** to see the full island. Zoom in with **+** and drag to explore. To start beside your car in a different district, append `?autostart=1&start=inwood` to the game URL. Other starts include `heights`, `harlem`, `upper-west`, `park`, `east`, `chelsea`, `village`, `soho` and `battery`.

The browser loads the compressed survey from `public/assets/world/manhattan.bin`. Outside the authored district it builds nearby 256 m tiles, simplified building shells and streets on an 8 m terrain grid derived from the 2017 NYC lidar survey. The grid blends into Midtown’s detailed street model over 64 m. The game smooths steep changes near roads for driving. Outside Midtown, bridges and elevated roads follow the ground and tunnels are omitted. Outlying islands and mainland neighborhoods are excluded. The Godot level remains separate.

To regenerate the asset, install Shapely 2.2 and pyproj 3.8 in a Python environment and run `python tools/citydata/manhattan.py` from the repository root. The first run fetches five NYC Open Data extracts into `citydata/raw`. If a live dataset has changed, review it against the pinned digests before updating the lock. Run `node tools/citydata/island-height.mjs` after regenerating the map to rebuild the terrain from the NOAA overviews. The terrain header records the input hashes. Both assets ship with the game and play offline.

Vehicle collision damage uses closing speed perpendicular to the impact. Contacts through 5 m/s leave health unchanged. Stronger impacts cost progressively more health, and vehicles share damage according to mass. Collisions below 16 m/s cannot start an engine fire.

## Browser models and geometry

`pnpm build` runs [meshoptimizer](https://github.com/zeux/meshoptimizer) on the character GLBs in
`dist`. It packs the models listed in the character manifest and the lead, preserving triangle
order, geometry, skinning and textures. The crowd's position data stays unpacked because it
compresses better with HTTP gzip that way. The build also packs the binary meshes listed
in the vehicle index and checks that decoding restores every original byte, including all
detail levels. Deploy the built vehicle JSON and binary together. Development uses the
original files in `public`.

Run `pnpm preview` after building to see the packed models. Append
`?show=characters&pose=aim` to the preview URL for a small animated lineup.

With Chrome installed, run `node tools/meshopt/bench.mjs` after building to compare the
original and built GLBs. It alternates three loads of each set in one headless tab and reports
file sizes and median local fetch and parse times. It excludes HTTP compression, GPU upload
and city startup. Servers that gzip GLBs can see much smaller transfer savings.

In the browser, rectangular building surfaces use compact normals and texture coordinates
where the values fit exactly. The skyline uses spatial batches so each camera can skip
offscreen geometry. Distant buildings follow angled street edges through the detail transition.
Use `?show=buildings` or `?show=backdrop&level=city` for isolated views. Add `&stream=0`
to compare against full-float buildings and the original single skyline batch.
Run `node --test tools/test/world_geometry.test.mjs` for the taxi round trip, surface
checks and a 24-view Midtown culling comparison. The comparison counts submitted boxes
and batches, without measuring GPU time.

## Browser effects

[Preview the taxi crash, hydrant and explosion](http://127.0.0.1:5173/?show=fx&demo=street&vfx=1&q=low&planar=0&look=night)
on the local dev server. The preview scripts the collision and explosion. In play, Jolt contacts
drive scrapes and broken hydrants, tyre slip and road wetness control smoke and spray, and
vehicle damage adds leaks and fire. These visuals leave handling, damage and explosion rules unchanged.

Normal browser play loads Effekseer locally for close gunfire, metal hits, crashes and blasts.
The existing particle pool handles sustained effects and stays active if the runtime fails to load.
Low quality limits concurrent Effekseer bursts to three and hydrant jets to two. Other tiers allow
six bursts and four jets. In play the water loses pressure and stops after 24 seconds.

- `?vfx=lite` keeps the new particle effects and skips the Effekseer download.
- `?vfx=0` selects the original effects. Showcases, fixed-step captures and `stream=0` default to this mode.
- `?vfx=1` explicitly enables the new effects in those modes. Use `window.__G.fx.stats()` for counters.

Run `node --test --test-concurrency=1 tools/test/fx.test.mjs tools/test/jolt_physics.test.mjs`
to check emission, limits, fallback, cleanup and the hydrant collision.

## Browser pedestrian navigation

Midtown pedestrians choose destinations on a sidewalk graph connecting Times Square,
Hell’s Kitchen, the northern streets and the Hudson esplanade. A* plans up to one new
round trip per update. Groups share the route and take turns at their own pace.
Walkers respect crossing signals, approaching traffic and nearby sirens. Short terminal
shopfront walks and stationary poses keep their authored routines.

Within 40 metres of the camera, pedestrians queue, steer around one another and use
[Recast and Detour](https://github.com/isaac-mason/recast-navigation-js) to skirt obstacles.
Officers on foot can route from the roadway, follow corners and approach the last
reported position after losing sight. Arrest on foot requires a clear sightline.
The graph covers outdoor street level. Interiors and elevated decks are outside its
scope. Cars and cruisers still use the existing vehicle navigation.

One background worker handles pedestrian and police requests in alternating turns
when both need it. It builds overlapping 32-metre patches from the street grade
and nearby collision shapes, keeps at most 12 patches and handles one request
at a time, up to 20 per second of game time. Distant walkers use the graph alone.

Use `?walknav=0` for comparison. Fixed-step tests, showcases and unstreamed exports keep
the authored routes unless explicitly enabled with `walknav=1`. Inspect
`window.__G.game.world.peds.walking?.stats` during play. Run
`node --test tools/test/walking.test.mjs` for routing, crowd and foot pursuit checks.

## Browser vehicle physics

Ordinary browser play simulates vehicles with [JoltPhysics.js](https://github.com/jrouwe/JoltPhysics.js)
(single-threaded WebAssembly, loaded lazily when needed). It shares the tuned tyre, steering,
wet-grip and handbrake model with the legacy backend while simulating rigid-body impacts,
off-centre corner clips, rollovers, parked-car settling, traffic handoffs, breakable street
furniture and lampposts (with momentum thresholds by weight and anchorage, from traffic cones
and benches up to heavy planters, streetlamps and bollards), and 32-metre static collision
patches (including diagonal building facades, angled piers and elevated deck slabs with parapets).

- **Backend switch and rollback:** Ordinary play defaults to Jolt and falls back to the legacy
  model with a console diagnostic if WebAssembly startup fails. Append `?physics=legacy` to
  force the legacy backend (Jolt is never loaded). Fixed-step tests, showcases and deterministic
  captures stay on legacy unless explicitly started with `?physics=jolt`, which fails visibly if
  Jolt cannot load.
- **Overturned recovery:** Press **R** (or **X** on a controller) when an overturned car comes
  to rest to set it back on its wheels. Officers dismount and continue on foot if their cruiser
  rolls over.
- **Diagnostics and tests:** Inspect `window.__G.vehicles.physics.stats()` or
  `window.__G.game.debugState().physics` for the requested and active backend, load errors,
  step time, body/patch counts, handoffs and WASM memory. Run
  `node --test tools/test/jolt_physics.test.mjs` for unit checks, or open
  `?show=vehicles&handling=1&step=1&physics=jolt` and
  `?show=vehicles&collisions=1&step=1&physics=jolt` for the browser handling and collision suites.
- **Known limits:** None of the nine Port Authority Bus Terminal ramps connect down to street
  level in the map data (all sit 8.5 to 19.5 m above grade), so driving underneath them works in
  normal play, while driving on top of a deck requires spawning a car at deck height. Under
  subpath hosting (`vite build --base=/subpath/`), Jolt's JS and `.wasm` assets resolve under
  the subpath, though some unrelated static assets (such as sky HDRs) still fetch from `/assets/`.

## Graphics

Both versions start on High. For the sharpest browser image, open the game with `?q=ultra`. On a high-density display this starts at native resolution with four sun shadow cascades and a sharper wet-road mirror. The automatic resolution controller can lower resolution under load. To pin the output, use `?q=ultra&pr=2` on a 2× display.

The browser version aims for a steady 60 fps. It draws at most 60 frames a second (`?fps=120` raises the limit, `?fps=0` removes it) and moves the resolution up or down to hold that. A high-density display starts at 1.5×, and the level that held is remembered for the next visit. Key **P** cycles auto, 1×, 1.5× and 2×; `?pr=2` pins it from the address.

For the desktop version with the [Godot data built](godot/PORT.md), run `godot --path godot -- --graphics ultra` from the project directory or choose **Ultra** in the pause menu. Ultra adds indirect lighting and renders at native resolution with the resolution slider at 100%. High uses a pixel budget suited to the M2 Pro. You can set a frame rate limit of 30, 60, 120 or Off. The default is 60.

## Time of day

In the browser game the hour moves. A day lasts 48 real minutes, so a game minute takes 2 seconds. The sun follows its real path over New York on 1 October. The sky, haze, shadows, street lamps, windows and headlights change with it. The clock above the map shows the hour. It starts at 17:00 and stops while the game is paused.

**T** skips to the next part of the day: sunrise, day, sunset or night. To stop the clock, turn off **Time passes** in the pause menu.

- `?hour=6.5` starts at 06:30, and `?daylen=4` makes a day last 4 minutes.
- `?tod=midday`, `sunset` or `night` pins one look, as `?clock=0` does with the default one. Tests, showcases and staged shots are always pinned unless `?clock=1` or `?hour=` is given.

The sun's path and the mix of looks are in `src/core/clock.js`. The looks themselves are the presets in `src/data/tod.js`.

## Controls

| Key | On foot | In a car |
|---|---|---|
| W A S D | Walk | Accelerate, brake and reverse, steer |
| Shift | Sprint (hold) | |
| Space | Jump | Handbrake |
| F | Get in a car | Get out |
| Mouse | Look, left click to fire, right click to aim | Look around |
| R | Reload | Right an overturned car |
| Q (hold) | Weapon wheel | |
| 1–8 | Fists, knife, pistol, rocket launcher, shotgun, rifle, sniper, grenades | |
| V | First or third person | |
| T / Y | Skip to the next part of the day / rain on or off | |
| Esc | Pause menu, with the map, settings and full controls list | |

## Play with your phone

You can use your phone as the controller: tilt it to steer.

1. Connect your phone to the same Wi-Fi network as your computer.
2. In the game, press **K** to show a QR code.
3. Scan the code with your phone's camera.
4. Your phone warns that the connection is not private, because the game makes its own certificate. Accept the warning to continue.

## Credits and licence

The code is released under the [MIT licence](LICENSE). The MIT licence does not cover the assets. Each asset keeps its own licence, listed in [CREDITS.md](CREDITS.md). The title artwork and Port Authority textures are not licensed for reuse.

Some code comments mention build tools and asset sources that are not part of this repository.

This is a fan project. It is not affiliated with or endorsed by Rockstar Games or Take-Two Interactive. Grand Theft Auto is their trademark.
