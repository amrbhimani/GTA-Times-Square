# Phase 3 — Jolt vehicle physics for the browser

**Status, 2026-12-17: paused part-way. Jolt is not yet in the game. See [Progress](#progress-as-of-2026-12-17) at the end.**

## Assignment for Claude Sonnet 5.5

Implement this phase in the existing Three.js game. Read `CLAUDE.md`, inspect the current checkout and run the baseline before changing physics. Work through the milestones in order, verify each one and deliver working code. Keep this brief as the reference for scope. Do not commit, push or deploy unless the owner asks.

**The driving experience comes first.** Leave Port Authority in a taxi, squeeze past a parked SUV and clip its rear corner. The hit should turn the taxi and shift the SUV according to speed, mass and contact point. The player should still recognize the steering, wet-road grip, braking and handbrake slide. A cruiser should be able to join the chase, collide with traffic and recover. Driving underneath a ramp must feel as ordinary as driving on the next block.

## Boundaries

- Browser only. Leave Godot, exporters, survey inputs, generated map assets and unrelated work alone. Check `git status --short` first. Preserve local edits, especially map expansion and streaming work. Use the map available in the checkout without requiring unpublished files.
- Keep Phase 1 model compression, vehicle detail levels, building batches and skyline culling intact. Keep Phase 2 pedestrian routing, the Recast worker, crossing behavior and police foot pursuits intact.
- Keep it light on the owner's Mac. Work sequentially, use prebuilt single-threaded WebAssembly, one small browser tab and short scripted runs. Reuse an existing dev server when available. Close only processes you started. Avoid a native Jolt build, parallel agents, whole-city collision baking and prolonged stress tests.
- Scope covers vehicles, their contact with the city and the gameplay consequences of impacts. Leave character controllers, ragdolls, structural destruction, new missions and Effekseer for separate work.

## 1. Capture handling and add a reversible switch

1. Read [vehicle stepping](src/vehicles/index.js), [tyre forces and impacts](src/vehicles/physics.js), [vehicle transforms](src/vehicles/vehicle.js), [specs](src/vehicles/specs.js), [traffic](src/game/traffic.js) and [crash feedback](src/vehicles/crash.js). Trace spawn, ownership, update order, collision callbacks and removal.
2. Run [the existing drive test](src/vehicles/drivetest.js) at `?show=vehicles&drive=1`. Record the output from `G.game.debugState()`. Save the input sequence and results for comparison. Include the sedan, a heavier vehicle and the supercar in handling checks. Keep the same surface, weather, frame schedule, spawn and controls across runs.
3. Follow the [official JoltPhysics.js installation and WASM instructions](https://github.com/jrouwe/JoltPhysics.js#installation). Verify the exposed APIs and licence of the version selected. Pin `jolt-physics` with pnpm, update the lockfile and include the required notices. Use a lazy local import and verify Vite resolves the WASM in development and production, including subpath hosting.
4. Add `?physics=jolt` and `?physics=legacy`. The explicit Jolt setting must work in the vehicle showcase and fixed-step tests. Expose the requested and active backend, load errors and counters. A failed explicit Jolt test must fail visibly. For normal play, recover from startup failure with a diagnostic and the existing physics. Legacy mode must avoid loading Jolt.

## 2. Give each vehicle one physics owner

- Keep the public vehicle API stable. Isolate Jolt initialization, body mapping, fixed stepping, contact processing and cleanup in a small browser module. Keep one world per running game. Use the existing accumulator and `H_STEP = 1/120` as the starting point. Advance the world once per physics tick, never once per car. Preserve pause and bounded catch-up.
- Separate the tuned force calculations from legacy pose integration and collision response. Retain power limits, load transfer, tyre slip, grip, weather, speed-sensitive steering, reverse, analog input, braking and stability assists. Apply forces and torque to the rigid body using actual wheel support. Limit traction in the air. Avoid counting tyre friction twice.
- Use vehicle dimensions, mass, wheelbase and centre of mass from the current specs. Start with simple oriented convex chassis shapes and wheel support queries. Keep the mesh independent of the collision shape. Enable fast-moving collision protection where tests show it is needed.
- In this game heading zero faces +Z. Forward is `(sin(h), 0, cos(h))`. The existing `ph.vy` is lateral speed. World Y is elevation. Test both steering signs, reverse and the transform between body centre and vehicle origin. Publish pose, signed speed, velocity, yaw rate, wheel spin and slip back to existing consumers.
- Bypass legacy pose integration, circle response and `collidePair` for Jolt-owned contacts. Audit `Vehicle.updateVisual` because it currently adjusts `pos.y` and `ph.vx`. Keep suspension, wheels, lights and camera aligned with the simulated pose, including pitch and roll. Prevent visual smoothing from feeding impulses back into the simulation.
- Prove a single sedan drives, brakes, reverses and stays still on level ground before adding traffic. Confirm the test actually uses Jolt. The showcase supplies a custom ground function and spawns cars away from the camera.

## 3. Build collision geometry near active vehicles

Use [ground sampling](src/core/ground.js), [collision queries](src/core/collision.js), [roadway data](src/core/roadways.js) and [rendered ramps](src/world/landmarks/ramps.js) as the sources of truth.

- Build bounded nearby patches around active vehicles, with speed-based lookahead and a release margin. Share overlapping patches. Load the next surface before releasing the current one. Keep support under sleeping vehicles and handle teleports, restarts and removals. Limit work per frame and track peak counts.
- Derive street slopes, kerbs and alleys from the game surface. Use actual diagonal lot boundaries where available. Respect obstacle heights and avoid duplicate bodies for the same wall, pole or parked car. Preserve the existing collision API for pedestrians, camera, raycasts, sightlines and Recast snapshots.
- Keep deck surfaces, parapets, undersides and piers distinct. Reuse the same adjusted deck edges and elevations as the renderer. Exclude coarse overlapping deck boxes from Jolt where precise shapes replace them. Test above and below the same span. Only connect drivable entrances supported by the level data. Use a test spawn on a deck if there is no connected approach, and report that limitation.
- Normal cornering should remain stable. A severe side impact can tip or roll a car. Verify landing, settling, camera behavior and a safe recovery path for an overturned player vehicle. Avoid snapping airborne or tipped cars back onto the street.

## 4. Integrate traffic, police and collision feedback

| Vehicle state | Required behavior |
| --- | --- |
| Player and pursuing cruisers | Keep current controls and AI. Simulate nearby physical contacts, including off-centre hits. |
| Traffic following lanes | Traffic sets `parked = true` while `isTraffic` is true. Use nearby kinematic proxies. On a meaningful hit, transfer ownership once, retaining momentum and releasing the lane controller. |
| Parked vehicles | Preserve instancing and cheap distant storage. Wake nearby struck cars, then let them settle. Sync the original collision representation used by walkers and camera queries. |
| Wrecks and removed cars | Preserve hazard lights and rest behavior. Release bodies, listeners and owned WASM allocations. Check repeated spawn, crash, sleep and removal cycles. |

Audit `traffic.js` handling of `shove`, `crash` and `release`. Avoid applying a second shove after a solved impact. Check car theft, entering and exiting, taking an empty cruiser, police dismounts, scripted speed changes and explosion impulses in `src/game/weapons.js`.

Preserve the existing `vehicle_hit` payload of vehicle, other, speed, position and normal using the field names in `reportHit`. Measure closing speed along the contact normal in metres per second. Aggregate contact points and dispatch after the physics step. Respect the existing per-vehicle cooldown and damage semantics. Verify damage, audio, sparks, camera shake, wanted level and callbacks fire once per qualifying impact per affected vehicle. Resting contacts and ordinary tyre support must stay quiet.

## 5. Verify before enabling by default

The thresholds below are proposed gameplay and performance targets for this phase. Record actual results and explain misses. Leave Jolt opt-in if a critical check fails or remains unverified.

- **Handling.** On flat ground, compare acceleration time, top speed, braking distance and low-speed turning diameter to the recorded legacy baseline. Target at most 5% deviation per metric. Report wet grip, handbrake slide and recovery separately. Preserve steering direction, reverse and stationary braking.
- **Collisions.** Add repeatable tests for glancing and head-on hits, a heavy SUV against a lighter car, high-speed impact with a thin barrier, a parked-car impact, a traffic handoff, a multi-car pileup, rollover and landing. Check for tunnelling, duplicate events, exploding velocities, invalid transforms and bodies left behind.
- **World and gameplay.** Drive across a patch boundary, up a kerb, along a slope and beneath the Port Authority ramps. Test a deck separately. Verify that moving a parked car updates pedestrian detours and that a cruiser can transition to a foot pursuit. Exercise pause, restart and both backend flags.
- **Cost.** Compare the same short low-quality browser run with both backends, using real vehicle models and a modest recorded traffic count. After warm-up, report median and p95 physics time per rendered frame including bridge and patch work, total frame time, peak active and sleeping bodies, patch count, WASM memory and added download bytes. Aim for p95 physics under 3 ms per frame at 60 Hz on the tested Mac. Check that repeated trips release unused bodies and memory stabilizes. Describe the tested load accurately.
- **Regression.** Run focused physics tests, the browser suite and a production build sequentially. The terrain suite can launch Godot automatically, so disable that probe for this task. Verify the production preview actually loads Jolt and the legacy path still works.

```sh
GODOT=/nonexistent/browser-only node --test --test-concurrency=1 "tools/citydata/test/*.test.mjs" "tools/test/*.test.mjs"
RAYON_NUM_THREADS=2 pnpm build
```

When the checks pass, enable Jolt for ordinary browser play. Keep deterministic captures, exports and unrelated showcases on legacy unless explicitly opted in. Preserve the rollback switch.

## Final handoff

Update the browser README with launch instructions, backend diagnostics, rollback and known limits. Report changed files, test totals, a compact legacy versus Jolt measurement table, the default backend and any remaining issues. Give the owner a short drive to try in Times Square. Distinguish observed gameplay from synthetic test results. Do not claim completion based on a successful build alone.

---

## Progress as of 2026-12-17

Paused at the owner's request. **The game still drives exactly as before**: the new Jolt code is not imported anywhere, and `?physics=` does nothing yet. Nothing is committed.

| Milestone | State |
| --- | --- |
| Checkout check and baseline | Done |
| 1. Capture handling, add the switch | Handling captured, Jolt installed. **Switch and WASM loader not written** |
| 2. One physics owner per car | Tyre model split out (verified). Jolt code written, **never run** |
| 3. Collision geometry near cars | Written, **never run**; the game-side data it needs is not added |
| 4. Traffic, police, crash feedback | Partly inside the Jolt code; **game files untouched** |
| 5. Verification | Not started |
| Handoff (README, table, test drive) | Not started |

### Done and verified

- Baseline before any change: 152 tests, 151 pass, 0 fail, 1 skipped. Production build succeeded (JavaScript and WASM in `dist`: 3,681,743 bytes).
- `jolt-physics` 1.1.2 (MIT) pinned with pnpm. Licence in `public/licenses/jolt-physics.txt`, credit in `CREDITS.md`.
- `src/vehicles/physics.js`: the force calculations are now `driveForces` and `settleDrive`, shared by both backends, and `reportHit` is exported. Legacy drive-test and handling figures are **identical** before and after.
- New handling benchmark: `?show=vehicles&handling=1&step=1` (`runHandlingTest` in `src/vehicles/drivetest.js`).
- The Jolt calls the backend relies on were tried in a throwaway Node script: world, convex hull, moved centre of mass, mass override, heightfield creation, contact listener, kinematic to dynamic, removal. Note that `Mat44.sScale` takes a number; use `sScaleVec3` for a vector.

The full test suite and the build have **not** been re-run since these changes.

### Written but never run (syntax check only)

- `src/vehicles/jolt/world.js`: Jolt world, layers, shapes, static bodies.
- `src/vehicles/jolt/drive.js`: four sprung wheels on the ground query, then the shared tyre model.
- `src/vehicles/jolt/patches.js`: 32 m collision tiles; diagonal lots, piers and decks as precise shapes.
- `src/vehicles/jolt/index.js`: body per car (driven, parked, traffic), traffic hand-over, contacts into `reportHit`, recovery of an overturned car.

Known cleanup: `jolt/index.js` imports and re-exports `SAG`, which nothing uses.

### Still to do

1. **Switch and loading:** `?physics=jolt|legacy` selection, a lazy loader for `jolt-physics/wasm` with its `.wasm` URL, visible failure for an explicit `jolt` (needs a small change in `src/main.js`), fallback in normal play, counters. Check the WASM in development, production and a subpath.
2. **`src/vehicles/index.js`:** call the backend's `step` in place of `stepVehicle`/`collidePair`, release bodies on `remove`, draw tipped parked cars from their pose.
3. **`src/vehicles/vehicle.js`:** use the pose (`quat`) and wheel travel (`susp`) in `toWorld`, `updateBox` and `updateVisual`; allow a spawn height for a deck test.
4. **Data `patches.js` expects and nothing provides yet:** `revision` on `G.collision`; `G.decks` published by `ramps.js`; `coarse` on the approximate deck boxes; `turned` on pier boxes.
5. **Game code:** hand-over and wreck rest in `traffic.js`; overturned cruisers in `police.js`; a recovery key for the player (`player.js`, `bindings.js`); counters in `game/index.js`.
6. **Verification** (section 5), then decide the default.
7. **README** section and the final handoff.

### Decisions already made

- Wheel support is computed from the game's ground and deck data, not by ray casts. Jolt's static geometry is for the body: walls, poles, rollovers and landings.
- Tyre forces act at the centre of mass, so cornering does not roll a car. After a hard side hit they act at road level for a moment so it can tip. Needs tuning by test.
- Traffic cars near a live car get kinematic bodies and are handed to Jolt just before a predicted hit. Nearby parked cars get sleeping dynamic bodies.
- When enabled, Jolt is the default for ordinary play only; captures, showcases and tests stay legacy unless `?physics=jolt`.

### Findings

- **No Port Authority ramp can be driven onto from the street.** All nine decks are 8.5 to 19.5 m above grade, including the ends cut off at the map edge. Deck driving needs a test spawn and must be reported as a limitation.
- The existing drive test's `kerb` and `parked` scenarios never reach the kerb or the parked car, so they prove nothing. New scenarios are needed.
- The checkout has other uncommitted work (Godot, map expansion, streaming) that is not part of this phase. Keep it.

### Legacy baseline to compare against

Each cell is dry / wet (grip 0.85).

| Measure | Sedan | Pickup | Supercar |
| --- | --- | --- | --- |
| 0 to 100 km/h (s) | 6.83 / 6.83 | 7.63 / 7.63 | 3.07 / 3.08 |
| Braking from 100 km/h (m) | 27.61 / 28.56 | 28.36 / 29.24 | 21.84 / 22.34 |
| Braking time (s) | 2.02 / 2.08 | 2.08 / 2.13 | 1.58 / 1.62 |
| Top speed (m/s) | 46.68 / 46.68 | 41.88 / 41.88 | 82.27 / 82.27 |
| Reverse speed (m/s) | 10.29 / 10.29 | 10.27 / 10.27 | 10.31 / 10.31 |
| Turning diameter, walking pace (m) | 6.59 / 6.62 | 7.90 / 7.93 | 6.08 / 6.11 |
| Cornering, peak lateral g | 1.16 / 0.99 | 1.16 / 0.99 | 1.44 / 1.23 |
| Cornering, heading change in 3 s (rad) | 1.60 / 1.36 | 1.60 / 1.36 | 1.69 / 1.45 |
| Handbrake, peak slip (deg) | 89.8 / 90.0 | 88.6 / 88.7 | 88.6 / 89.9 |
| Handbrake, heading change (rad) | 2.20 / 1.97 | 2.19 / 1.96 | 2.42 / 2.26 |
| Handbrake, speed after recovery (m/s) | 3.5 / 3.3 | 3.1 / 2.8 | 9.9 / 9.1 |

All runs: steering sign positive for left, slip after handbrake recovery 0 degrees, no creep once stopped.

Existing drive test (`drive=1`, sedan): 0 to 100 in 6.83 s, top speed 46.7 m/s, braking from top speed 76.6 m in 3.38 s, turning circle 6.6 m, wall hit at 25.2 m/s with no pass-through, head-on gap 4.8 m, deterministic.
