# Godot port: the contract

The browser game (three.js, `src/`) is ported to Godot 4.7 (`godot/`). This file is the one place that says how
the two halves fit together. Every agent working on the port reads it first and keeps to it.

## Principle

The JavaScript city is the **level authoring tool**. Its generators (`src/world/*`, `src/vehicles/*`, `src/data/*`)
already build the whole city procedurally and exactly; re-writing ~15,000 lines of generators in GDScript would lose
fidelity. So:

1. **Export** (JS, runs in the real game in headless Chrome): walk the built three.js scene and level data, and
   write geometry, material descriptors, textures, lights, collision and level data to `godot/data/`.
2. **Build** (GDScript, `godot --headless`): read `godot/data/` and write Godot resources/scenes
   (`godot/data/built/`).
3. **Runtime** (GDScript + Godot shaders): everything that moves or reacts (player, vehicles, traffic,
   pedestrians, police, weapons, HUD, audio, time of day) is ported to GDScript. Materials and special effects
   are re-implemented as Godot shaders (`godot/shaders/`), ported from the GLSL in `src/`.

`godot/data/` and `godot/assets/` are generated (git-ignored). Regenerate with the commands below.

## Commands (`package.json`)

| Command | What it does |
|---|---|
| `pnpm godot:export` | Starts Vite if needed (a server on :5173 is reused only if it serves this checkout; otherwise Vite starts on the next free port), opens the game in headless Chrome, runs the exporter (`tools/godot-export/export.js`), writes `godot/data/` and copies the `/assets/...` textures into `godot/assets/` (same path with the leading `/assets/` removed, e.g. `/assets/materials/x/x.jpg` -> `godot/assets/materials/x/x.jpg`) |
| `pnpm godot:export -- --only=world,vehicles,mocap,audio` | Re-runs only the named parts (any subset). `materials.json` / `textures.json` are merged with what is on disk (ids are deterministic: textures by content hash, materials by name + descriptor hash). After vehicles/mocap changes run the check; after a long series of partial runs do one full export to drop stale materials |
| `pnpm godot:export:check` | Validates `godot/data/` (offsets fit, materials/textures resolve) and prints totals per group and per cell |
| `pnpm godot:build` | `godot --headless --path godot --script res://tools/build_world.gd` → `godot/data/built/` |
| `pnpm godot:run` | Runs the game in Godot |
| `pnpm godot:shot -- <name>` | Runs Godot windowed, renders named camera shot(s), saves PNGs to `godot/shots/`, quits |
| `pnpm godot:edit` | Opens the project in the Godot editor |

## Coordinates and units

three.js and Godot are both right-handed, Y up, metres. **No axis conversion**: a point (x, y, z) in the JS game
is (x, y, z) in Godot. Rotations: three.js `heading` (rotation about +Y) is Godot `rotation.y` with the same value.
Colours in the export are **linear** floats (three.js working space is linear sRGB). Textures: colour maps are
sRGB, normal / roughness / ARM maps are linear; the descriptor says which.

## Export format (`godot/data/`)

```
godot/data/
  manifest.json          index of everything below
  level.json             G.level with functions dropped (streets, lanes, intersections, lots, blocks, spawn,
                         anchors, shots, peds, traffic, parked, cells, bounds, river, ...) + districts
  collision.json         { boxes: [{minX,minY,minZ,maxX,maxY,maxZ,tag}], circles: [{x,z,r,y0,y1,tag}] }
                         (minY/maxY = the game's y0/y1; tag 'vehicle' boxes are not exported)
  lights.json            [{ type:'point'|'spot', pos:[x,y,z], dir:[x,y,z]?, color:[r,g,b] (linear),
                            intensity (candela), distance, decay (2), angle?, penumbra?, cat, halo, haloSize, haloCore,
                            haloOnly, on, tod (= the category's time-of-day gain at export time) }]
                         cats exported: street buildings props backdrop river billboards landmarks signal screens
                         (signal = traffic signals, screens = billboard screens; vehicle/fx/dynamic lights are not exported)
  materials.json         { "<matId>": descriptor }   (see below)
  textures.json          { "<texId>": { colorSpace, width, height, file: "textures/<texId>.png" | src: "/assets/..." } }
  textures/<texId>.png   canvas / data / non-URL textures (one per three.js image source, not per texture object)
  shaders/<shaderId>.vert.glsl / .frag.glsl   GLSL of every custom material (see "Custom shaders")
  world/<chunk>.bin      geometry chunks (see below)
  vehicles/<type>.json + .bin   one per car type (+ vehicles/index.json) -- see "Vehicles"
  characters/rig.json, mocap.json, index.json   skeleton, decoded mocap clips, model index -- see "Characters"
  audio.json + audio/**.wav   baked sounds -- see "Audio"
```

### manifest.json

```json
{ "version": 1, "exportedAt": "...", "level": "city",
  "cells": [{ "id": "ts", "i": 0, "minX": -268.5, "maxX": 330, "minZ": -330, "maxZ": 340, "range": 170 }],
  "rfShared": { "<uniform>": value },        // uniforms shared by every rf material (uWetness, uTime, uRfLow, ...); textures as {texture:id}
  "lightGains": { "street": 1, ... },       // time-of-day gain per light category at export time
  "customShaders": { "<shaderId>": { "family", "materials": [matId], "uniforms": [names], "glsl": {...} } },
  "chunks": [ <chunk> ... ] }
```

A **chunk** is one draw: one geometry, one material, in one cell, with one LOD mode.

```json
{ "id": "street_c3_asphalt_wet_0", "file": "world/street_c3_asphalt_wet_0.bin",
  "group": "street", "cell": 3, "lod": "detail" | "ground" | "far" | "always", "range": 120,
  "material": "<matId>", "castShadow": true, "receiveShadow": true, "renderOrder": 0,
  "vertexCount": 1234, "indexCount": 3456,
  "attributes": [ { "name": "position", "itemSize": 3, "type": "f32", "offset": 0, "normalized": false }, ... ],
  "index": { "type": "u32", "offset": 98765 },
  "instances": null | { "count": 40, "matrixOffset": 0, "attributes": [ { "name": "iCol", "itemSize": 4, "type": "f32", "offset": 640 } ] },
  "bbox": [minX, minY, minZ, maxX, maxY, maxZ] }
```

- `lod` comes from `src/world/lod.js`: `detail` = drawn while the camera is within `range` of the cell (`range` is that
  object's own distance, falls back to the cell's `range` when absent), `far` = drawn only beyond it, `ground` = always
  drawn (split by cell only for culling), `always` = never tracked by lod.js. An untracked mesh spanning several cells
  is split by triangle centroid into one chunk per cell (so `always` chunks are cell-sized too).
- `group` is the name of the top-level scene group (`street`, `buildings`, `props`, `backdrop`, `river`, `billboards`,
  `landmarks`, `parked_cars`).
- Non-instanced chunks are **pre-transformed to world space** (positions and normals). Meshes of the same
  group + cell + lod + material are merged into one chunk (split if over 2^32 indices, never in practice).
- Instanced chunks keep the base geometry in local space; `matrixOffset` points at `count` column-major 4x4
  float32 matrices (three.js `instanceMatrix` order, **already multiplied by the mesh's world matrix**, so they are
  world transforms). InstancedMeshes sharing geometry + material + cell + lod are merged into one chunk (matrices
  concatenated). `instances.attributes` holds per-instance data: the geometry's InstancedBufferAttributes under their
  three.js names (`aCell`, `aColor`, `aFlake`, ...) plus `instanceColor` (3 x f32, linear) when the mesh had one.
  `bbox` of an instanced chunk is conservative (instance centres grown by the base geometry's bounding radius).
- Attribute `type` is one of `f32 u8 i8 u16 i16 u32 i32`; `normalized` marks integer attributes that are 0..1 / -1..1.
  `position`, `normal` and `tangent` are always f32. `index.type` is `u16` when vertexCount <= 65535, else `u32`.
  Winding is already corrected for mirrored world matrices.
- Triangle counts the checker reports: non-instanced = indexCount/3, instanced = indexCount/3 * instances.count.
- All offsets are byte offsets into the chunk's `.bin`. All data little-endian. Attribute names are the
  three.js names (`position`, `normal`, `uv`, `uv1`, `color`, `c1`, `iCol`, ...). `color` is linear.

### Material descriptor (`materials.json`)

```json
{ "id": "brick_red", "family": "rf" | "standard" | "physical" | "basic" | "shader",
  "rf": { "name": "brick_red", "kind": 0, "opts": {...} },      // family rf: G.mats material; Godot builds it from src/materials/defs.js data, exported as "def"
  "def": { ... the defs.js entry, resolved ... },
  "shader": "backdrop_facade",                                 // family shader / custom onBeforeCompile: which Godot shader to use
  "color": [r,g,b], "opacity": 1, "transparent": false, "side": "front"|"back"|"double",
  "roughness": 0.5, "metalness": 0, "emissive": [r,g,b], "emissiveIntensity": 1,
  "clearcoat": 0, "clearcoatRoughness": 0, "transmission": 0, "ior": 1.5, "envMapIntensity": 1,
  "vertexColors": false, "alphaTest": 0, "depthWrite": true, "blending": "normal"|"additive",
  "maps": { "map": { "tex": "<texId>", "colorSpace": "srgb"|"linear", "repeat": [1,1], "offset": [0,0], "wrap": ["repeat"|"clamp"|"mirror", ...],
                     "flipY": true, "filter": "linear"|"nearest", "mipmaps": true, "rotation"?, "center"?, "channel"? }, "normalMap": {...}, ... },
  "uniforms": { "<name>": value | { "texture": "<texId>", "colorSpace", "repeat", "offset", "wrap", "flipY", ... } },
  "defines": { ... }, "userData": { ... } }
```

Notes on the descriptor (extensions made by the exporter):

- `family` is `rf | standard | physical | basic | shader` (plus `lambert`/`phong` if a material of that type ever appears).
  Other keys: `name`, `normalScale`, `aoMapIntensity`, `depthTest`, `toneMapped`, `fog`, `polygonOffset: [factor, units]`,
  `colorWrite`, `flatShading`, `customBlend: {src,dst,eq}` (three.js enum ints) when `blending` is `custom`
  (the see-through glass: ONE / ONE_MINUS_SRC_ALPHA), and for physical: `thickness sheen iridescence specularIntensity attenuation*`.
  `blending` may also be `none` or `multiply`.
- `family: "rf"`: `rf = { name, kind, opts }` (`opts.color` is an sRGB hex int, `opts.object` = object-space mapping),
  `def` = the `src/materials/defs.js` entry (colour fields such as `color`, `paintColor`, `emissive` are **sRGB hex
  ints**, like three's `Color(hex)`) plus `setPaths` = that texture set's file paths when it is a scan,
  `uniforms` = only the per-material rf uniforms `tRfAlb tRfNor tRfArm` (textures), `uRfScale`, `uRfTint`/`uRfTint2`
  (linear vec3), `uRfP0..uRfP3` (vec4; layout in `src/materials/index.js` `build()`), `defines` = `RF_KIND` etc.
  Procedural sets (grain, flat, tile, weave, ...) arrive as PNG textures. Shared rf uniforms are in `manifest.rfShared`.
  `emissive` defs are plain `standard` materials named `emissive` (`userData.todBase` = emissive intensity before time of day).
- `shader` is set for `family: "shader"` and for any `standard/physical/basic` material with a custom `onBeforeCompile`
  (`onBeforeCompile: true`). Unnamed ones take the name of the first mesh using them, prefixed `mesh_`.
- `glsl: { vertex, fragment }` are paths under `data/` (see "Custom shaders").

### Custom shaders

`shaders/<shaderId>.vert.glsl` / `.frag.glsl`: for `ShaderMaterial` the material's own GLSL; for `onBeforeCompile`
materials the stock three.js shader (standard / physical / basic) with the material's patches applied, `#include <chunk>`
lines unresolved (the first lines are a `//` note saying so). `uniforms` lists the uniforms the material adds on top of the
stock ones, with their value at export time. Per-instance / per-vertex attributes a shader reads are the chunk attribute
names (`c1 c2 c3`, `aCell aAnim aFx aLed`, `aColor aFlake aPlate`, ...).

## Godot project layout

```
godot/
  project.godot
  scenes/main.tscn            boots the world + game
  scripts/
    world/                    loader for built world, LOD cells, lights pool
    materials/                material library (rf materials from defs), special-material factory
    env/                      sky, sun, fog, tonemap, time of day (port of src/data/tod.js, src/core/tod.js)
    game/                     player, cameras, weapons, wanted, police, peds, traffic, HUD, missions
    vehicles/                 vehicle physics (port of src/vehicles/physics.js), lamps, doors
    characters/               characters and animation
    audio/                    audio mixer using baked wavs
  shaders/                    .gdshader ports of src GLSL (world_surface, backdrop_facade, window_card, billboard, ...)
  tools/                      build_world.gd, shot.gd (CLI tools, run with --headless / --script)
```

## Rules for agents

- Port behaviour faithfully: read the JS source you are porting, keep its constants and comments' intent.
  When Godot already provides something better (e.g. SSAO, glow, SSR, volumetric fog, shadow cascades), use the
  built-in feature and say so in a comment instead of re-implementing it.
- GDScript 4.7, static types where practical, `snake_case` files. No C#, no GDExtension.
- Every script must parse: check with `godot --headless --path godot --check-only --script <file>` or by running
  the relevant CLI tool; fix all errors and warnings you introduce.
- Do not edit `src/` (the JS game) except where the task explicitly says so; the exporter lives in
  `tools/godot-export/`.
- Do not commit. Report what you built, how you verified it, and what is not done.

## Custom attribute mapping (custom shaders)

Written by the shader-port agent; the world builder follows it. `CustomMaterials.make(desc, ctx)` (scripts/materials/custom_materials.gd)
returns the Godot `ShaderMaterial` for every descriptor with `family != "rf"` whose `shader` id it knows (null otherwise); the
shaders live in `res://shaders/custom/<id>.gdshader`. Variants of one id (`shaderVariantOf`, e.g. the three `parked_cars_*`
materials = glass / plate / clear cover) are told apart by `CustomMaterials`, not by the builder.

**UVs.** The custom shaders expect the exported three.js UVs unchanged (v up). Atlas lookups flip v inside the shader
(`texture(tex, vec2(u, 1.0 - v))`), because Godot images are top-down; so do not flip `uv` for these meshes.
**Vertex colour.** `ARRAY_COLOR` is 8-bit unorm in Godot, so any per-vertex gain that can exceed 1 travels in a CUSTOM channel
(`ARRAY_CUSTOM*`, format `ARRAY_CUSTOM_RGBA_FLOAT`) as below. Attributes not listed are not read.
**Non-instanced chunks** (world-space geometry, MODEL_MATRIX = identity): `position`, `normal` as usual. **Winding**: three.js front faces are counter-clockwise, Godot clockwise: swap two indices of every triangle (shader_preview.gd does; with the raw winding `cull_back` shows the inside, text appears mirrored).

| shader id | exported attribute -> Godot slot |
|---|---|
| `bld_window_card` | `uv` -> UV; `c1` -> CUSTOM0, `c2` -> CUSTOM1, `c3` -> CUSTOM2 (RGBA_FLOAT) |
| `bld_sign` | `uv` -> UV; `color` (rgb emission gain, may be > 1) -> CUSTOM0 (RGBA_FLOAT, a = 1) |
| `bld_interior` | `uv` -> UV; `color` (rgb gain, may be > 1) -> CUSTOM0 (RGBA_FLOAT, a = 1) |
| `props_foliage` | `uv` -> UV; `color` -> COLOR; `normal` -> NORMAL |
| `billboard_screens` | `uv` -> UV; `color` (r = screen gain) -> UV2.x (UV2.y = 0); `aCell` -> CUSTOM0, `aAnim` -> CUSTOM1, `aFx` -> CUSTOM2, `aLed` -> CUSTOM3 |
| `billboard_feature` | `uv` -> UV; `aLed` -> CUSTOM0 |
| `billboard_veil*` | `aP` -> UV; CUSTOM0 = (aHalf.xyz, aAnim.x), CUSTOM1 = (aM0.rgb, aAnim.y), CUSTOM2 = (aM1.rgb, aAnim.z), CUSTOM3 = (aM2.rgb, aAnim.w) |
| `sky_glow*`, `street_wet_w1n*`, `backdrop_ground`, `carrier_*` | `position` (+ `normal`) only |

**Instanced chunks** (`instances != null`): `MultiMesh` with `TRANSFORM_3D`; the base geometry is `position` + `normal`.

| shader id | per-instance data -> Godot slot |
|---|---|
| `carpaint_z9hh`, `car_metal`, `parked_cars_*` (parked cars) | MultiMesh `use_colors`: instance COLOR = (aColor.r, aColor.g, aColor.b, aFlake); `use_custom_data`: INSTANCE_CUSTOM = (aPlate.x, aPlate.y, 0, 0). Vertex `color` -> COLOR as usual (the shader multiplies by the instance colour) |
| `backdrop_facade`, `tower_facade` | **data texture**, no INSTANCE_COLOR / CUSTOM needed: an RGBA32F `ImageTexture`, four texels per instance in MultiMesh order, packed row-major in a 2048-wide image: texel `t = INSTANCE_ID*4 + k` is at (t % 2048, t / 2048), k = 0 iCol, 1 iPar, 2 iExt, 3 iMov. Build it with `CustomMaterials.instance_data_texture({iCol: PackedFloat32Array, iPar: ..., iExt: ..., iMov: ...})` (each array count*4 floats, straight from the chunk) and bind it with `CustomMaterials.with_instance_data(mat, tex)` (returns a per-chunk duplicate; a texture cannot be an instance uniform, so each facade chunk needs its own material copy) |

Time of day: every custom material registers itself with `CustomMaterials` and `CustomGlobals` (scripts/materials/custom_globals.gd,
a Node: add one to the scene next to `TimeOfDay`, or pass `tod` to `CustomGlobals.attach(tod)`) which pushes the preset's glow gains,
the LED wall level and the sky glow into the registered materials whenever `TimeOfDay.changed` fires. Time comes from the existing
shader global `rf_time`; wetness from `rf_wetness`. `CustomMaterials` adds no project-level shader globals.

Vehicles phase: `CustomMaterials.car_paint(color: Color, flake: float = 0.5, candy: bool = false) -> ShaderMaterial` is the non-instanced
clear-coat paint (vertex COLOR multiplies, like vertexColors in three); `car_glass()`, `car_metal()`, `car_lamp(color: Color, emission: Color)`.

## Phase 2 formats

`manifest.json` also carries `vehicles`, `characters`, `audio`, `materials`, `textures` (paths of the index files) and
`customShaders` (every non-rf material shader with its materials and uniforms, rebuilt from the merged `materials.json`).
Shader ids: a material's own `name` when it has a distinctive one; unnamed materials and the per-colour car paints are
grouped by identical GLSL and named `<first user>_<hash>` (e.g. `carpaint_orid`, `car_lamp_drl_b7vb`); GLSL in `shaders/`.

### Vehicles: `vehicles/index.json`, `vehicles/<type>.json` + `<type>.bin`

Types: `sedan hatch suv pickup taxi cruiser supercar` (cruiser = the police car; no Meshy cars ship). `index.json`:
`{ types: [{type, json, bin, meshes, tris, police}], colors: [{name, hex (sRGB int), flake, candy?}], lampStates, lights }`.

`<type>.json` (all geometry in the **car's local frame**: origin on the ground at the footprint centre, faces +Z, +X is the car's
left, heading 0, chassis at rest, doors shut, wheels at ride height; same bin layout as world chunks, one `.bin` per type):

- `dims {length,width,height,wheelbase}`, `spec` (src/vehicles/specs.js entry, functions dropped: the supercar's `archHump`,
  `sideX`, `partAt`, ... only matter to the model builder), `physics` (the `ph` block from `initPhysics`: mass, a, b, izz, hcg,
  a0, pw, cdA, vtop, ... at rest), `isPolice`, `colorIndex`, `fixedColor`.
- `meshes[]`: `{ role, slot, material, vertexCount, indexCount, attributes[], index:{type,offset}, bbox }` with offsets into the bin.
  `role`: `body` (one per material slot, door pieces removed), `door` (`door: 'L'|'R'`, the front doors, same slots), `wheel`
  (`axle: 'front'|'rear'`, `part: tyre|rim|caliper`, centred on the wheel axle, un-rotated), `extra` (`extra: 'engine'|'wing'`, supercar parts
  that move on their own, geometry in the car frame, pivot in `extras[]`), `lod_mid` (what a driven car shows beyond 38 m, wheels merged in)
  and `lod_far` (the parked-car far model). `slot` is the JS material slot name: `paint glass clear tint trim matte metal carbon roof
  plate plate_r decal badge lens glow hot lamp_head lamp_drl lamp_tail lamp_brake lamp_rev lamp_ind lamp_plate taxi_sign lb_red lb_red2
  lb_blue lb_blue2 lb_white` (lamp_* / lb_* / taxi_sign / glow / hot are the emitters). Slots use `material` ids from `materials.json`.
- `wheelPlacements[4]`: `{x, z, front, radius, axle, baseYaw, spinSign}`: the wheel mesh `wheelMeshes[axle]` is placed at `(x, radius, z)`,
  yaw = `baseYaw` (+ steer for `front` wheels, steer x `steer.visLock`), spin about X = `spinSign * rotation`. Left-side wheels are the same
  mesh turned by PI (`baseYaw`), which is why `spinSign` is -1 there. The caliper steers but does not spin.
- `anchors`: `head[2]`, `tail[2]` (lamp positions), `seat` [x,y,z] (driver, left; the passenger mirrors x), `door {xHinge,yHinge?,zHinge,zRear,
  handle[3],pull[3],len,hinge?}` (door pivot: the door pieces turn about the line through (xHinge, yHinge, zHinge); `hinge:'up'` = supercar,
  mostly up about the cross axis, see `Vehicle.doorRot`), `bar` [x,y,z] (police light bar), `sign` (taxi), `plateF`, `plateR`, `zF zR zBp W2
  beltY tailY tailXi`, `wheels` (same as placements).
- `lampMaterials {slot: matId}`; `lampStates` (index.json) lists the emissive intensity each lamp material takes per state (from
  `Vehicle.applyLights`); the materials' own `emissiveIntensity` in `materials.json` is the state at export time (mostly off).
  `lights` (index.json) lists the light handles a car creates (head spots with `spec.beam`, tail/reverse spots, halos, cabin, bay, the police
  bar's red/blue points) in car-local terms.
- `paint {material, instancedMaterial}`: the paint material is `carpaint_*` (a MeshPhysical with the wet-paint hook; `userData.uFlake.value` =
  flake amount; `colors` in index.json is the palette). `carpaint_inst` (instanced parked cars) takes colour from the per-instance attributes
  `aColor` (linear rgb) / `aFlake` / `aPlate`. `plate`: the plate meshes' uv cover one plate; the plate atlas is 8x8, a car uses cell
  (plateIndex % 8, plateIndex / 8 % 8) (`Vehicle`/`plateGeometry`).
- `extras[]`: `{name, pivot, meshes: [mesh index]}`; `lods[]`: `{name, meshes, tris}`.

### Characters: `characters/`

- `rig.json`: `bones[]` `{index, name, parent, parentIndex, rest [x,y,z] (model space), local [dx,dy,dz]}`: 52 bones (the 22 body bones of
  mocap + fingers). Every rest rotation is identity; axes = character axes (+X left, +Y up, +Z forward), feet on y = 0.
- `mocap.json`: `{fps, bones[22] (names, = the first bones of the rig), clips: {name: {kind: idle|loop|move|turn, fps, frames, duration, loop, quats
  [frames*22*4] (local x y z w per bone, written straight to the bone), hipsPos [frames*3], contacts [frames] (bit0 left foot planted, bit1 right),
  speed, stride, rightStrikePhase (loops), rootMotion [frames*3] (x, z, yaw relative to frame 0; moves and turns), phase, speedCurve, turn}}}`.
  Sampling: nlerp the two neighbouring frames per bone (shortest way round), loops wrap, others clamp (`src/characters/mocap/index.js sample()`).
  Quaternions rounded to 5 decimals.
- `index.json`: `models {key: {glb, tris, atlas, kind}}` (cop0-4, ped0-N, kofi), `hero {kofi: {glb, info}}`, `kinds`, `specs` (the retro specs: colours,
  clothes, carried props per character), `materials {name: matId}` (the lead's skin/cloth/hair/fur/jacket materials with their shader uniforms,
  and `retro`, the one material every other character uses with the glb's atlas as `map`).
- The meshes are **not re-exported**: they already exist as skinned `.glb` files (built in Blender; joints named after rig.json) in
  `public/assets/characters/`, which `pnpm godot:export` copies to `godot/assets/characters/` (paths in index.json are relative to `godot/assets/`).
  The lead's textures are in `godot/assets/characters/hero/`. Not exported: weapon models (`weapons_geo.js`), the far crowd (`crowd.js`).

### Audio: `audio.json` + `audio/`

44.1 kHz 16-bit PCM. Mono unless the render differs between channels (then stereo).

- `oneshots[name]`: `{variations: [{file, seconds, peak, rms, channels}], positional, ui, peak, refDistance, reverbSend, maxVoices, minGapSeconds?, rateJitter,
  pickVariation: 'round robin'}` - the synth's own dry sample buffers, normalised to `peak`. 28 sounds (see `src/audio/oneshots.js`).
- `loops[name]`: `{kind: static|grid, bus, level, refDistance, reverbSend, stereoBed, positional, gain, loopStart, loopEnd, file | files}`. Loop files are dry renders
  of the node graphs (src/audio/loops.js) cut to `loopEnd` seconds and cross-faded into themselves so the seam is continuous; each is normalised to peak 0.9, so
  in-game level = file x `gain` x `level` (bus gain, then master chain `0.685 * 0.85`). Loops: `siren_wail` (exactly 2 LFO periods), `siren_yelp`,
  `police_radio`, `ambience_city` (stereo, 40 s, the random horns/passes baked in), `rain_bed` (stereo), `steam_hiss`, `rain_drips`.
  - `engine` is a **grid** over revs `rate` 0..1 (9 values) x `load` 0..1 (3 values): `files["<ri>_<li>"]` (`engine_r<ri>_l<li>.wav`, 2 s). Play the four grid
    files around (rate, load) together with bilinear volume weights (files are at their natural pitch; firing frequency = 27 + 165 * rate Hz, so no pitch shift
    needed); smooth rate/load with a ~70 ms time constant like the game. All engine files share one `gain`.
  - `tires_wet` is a grid over road speed `rate` (5 values, `files[i]`): cross-fade the two nearest.
  - Sirens: `setRate(m)` (Doppler multiplier 0.5..2) = `pitch_scale`.
- `music`: four 10 s looping renders of the D-minor score (96 bpm, 4 bars) at intensity 0, 0.45, 0.75, 1 (`layers[]`); play all in sync and cross-fade by the
  intensity value (wanted 0..5 -> 0, 0.4, 0.58, 0.72, 0.86, 1). Mono.
- `reverb`: `audio/street_ir.wav`, the stereo street-canyon impulse response the mixer convolves with; `mix` has the bus / master constants and the
  distance/pan/doppler rules of `src/audio/engine.js` (`spatial()`).

## World build (tools/build_world.gd, scripts/world/)

`pnpm godot:build` (about 5 s after a `godot --headless --path godot --import` that registers the class names and imports the
textures; both are needed once after a fresh export) writes `godot/data/built/`: `meshes/<chunk>.res` (ArrayMesh, no material),
`mm/<chunk>.res` (MultiMesh, instanced chunks and light halos), `inst/<chunk>.res` (facade instance data textures) and
`cell_<id>.tscn` (one per level cell, root script `cell_root.gd`). `godot/data/shaders/.gdignore` stops the editor importing the
exported GLSL as Godot shaders.

- **Winding** reversed per triangle (three CCW front -> Godot CW). Positions / normals unchanged (same axes, world space).
- **UV**: v flipped (1 - v) for ordinary materials. Chunks whose material has a custom shader (`shader` key, family not rf) keep
  the three.js uv; the shader flips (and `WorldMaterials` flips in its fallback StandardMaterial3D).
- **COLOR** is the exported linear `color`, stored as is; `vertex_color_is_srgb = false` in fallback materials. Godot stores
  ARRAY_COLOR as 8-bit unorm, so gains above 1 travel in CUSTOM channels (table "Custom attribute mapping" above, which the builder
  implements: `_layout_for()` for vertex data, `_build_multimesh()` for instances).
- Anything else not in that table: non-standard attributes alphabetically into CUSTOM0..3 (padded to vec4), max 4.
- Decals with `polygonOffset` on non-rf materials are pushed out along their normal by 3 mm x |factor| (Godot has no polygon offset).
- **Materials** at load, `WorldMaterials.get_material(id, render_order)`: rf -> `MaterialLibrary.get_material(rf.name, {color, object,
  double_sided})`; emissive -> `MaterialLibrary.emissive`; `shader` key -> `CustomMaterials.make()`, else a StandardMaterial3D from the
  descriptor. `renderOrder` -> `render_priority` (a duplicate of the material per order).
- **LOD**: `CellRoot.update_lod(camera)` ports src/world/lod.js (distance to the cell rectangle, 24 m hysteresis; `detail` shown near,
  `far` shown beyond; `ground` / `always` untouched). `CellStreamer` loads cells with threaded ResourceLoader nearest first.
  Godot visibility ranges were not used: they measure to the node's AABB centre, which does not match the cell-rectangle rule
  and would leave gaps between detail and the backdrop proxies.
- **Lights**: one Omni/SpotLight3D per exported light (shadows off, distance fade from `35 + 2 * range` m, max 110), energy =
  intensity / PI x `TimeOfDay.light_gain(cat)` (signal -> street, screens -> billboards) x `CellRoot.light_scale` (0.35, `--lightscale`).
  haloOnly and `on: false` lights get no light node. Halos: one MultiMesh of additive camera-facing quads per cell and category
  (`shaders/halo.gdshader`, port of the JS halo shader without the screen-space occlusion test; the depth test does that).
- **Main scene**: `scripts/main.gd` (args after `--`: `--tod`, `--fly`, `--noplayer`, `--nocars`, `--sync`, `--lightscale`; T = next
  time of day, Y = rain). `--shot` / `--cam` load all cells synchronously and skip the player. Parked cars: level.parked spawned as
  physics `Vehicle`s within 130 m of the player (removed beyond 200 m); the `hero` one is the exported visual only.
- `tools/verify_ground.gd`: downward rays onto the street meshes vs `CollisionWorld.ground_height`.

## Car visuals (CarModel)

`scripts/vehicles/car_model.gd` (`CarModel`, a Node3D) is the visual `Vehicle.setup` now installs (`Vehicle.use_car_model = false` or missing
`data/vehicles/<type>.*` keeps the `VehicleVisual` boxes). `CarModel.create(type, color_index, plate_index = -1)` builds from the export: one
single-surface `ArrayMesh` per exported mesh (cached per type, winding swapped for Godot, uv.v flipped), body + the two front doors on hinge
pivots (`door_rot` is `Vehicle.doorRot`: upright hinge, or the supercar's mostly-upward `hinge: up`), wheels from `wheelPlacements` (steer on
fronts x `visLock`, spin x `spinSign`, caliper steers but does not spin), the supercar's engine (idle tremble) and wing (air brake), LODs by
visibility range (near < 38 m, `lod_mid` to 140 m, `lod_far` beyond). Materials: static ones through `WorldMaterials.get_material`, per car:
paint (`CustomMaterials.car_paint`, palette colour), lamps (`CustomMaterials.car_lamp`, `emit_k` set per lamp state, the `lampStates` table of
vehicles/index.json = `applyLights` of vehicle.js), number plate (atlas cell from `plate_index`), glow, headers. Lights (created the first
time a lamp is needed, no shadows, `cd / PI`): head spots, tail / reverse spots, tail and park omnis, cabin, engine bay, the police bar's red
and blue omnis; glare cards (additive billboards) for heads, tails and the bar. `CarModel.add_scuff(world_pos, k)` is the crash.js scrape
(VehicleSys `_jolt` calls it, max 6 per car). Daylight switches headlamps off like the JS (reads `TimeOfDay.preset.headlights` and
`lights.vehicle`). Not ported: the show-car "greet" lights, `fx` tyre spray / smoke, body-hugging scuffs on Meshy cars (none ship).
Test: `scenes/car_showroom.tscn` (all types; `--cars a,b`, `--rev`); `godot/tools/ref_cars.mjs` renders the JS showcase to `shots/ref_cars_*.png`.

## Audio API

`scripts/audio/audio_mixer.gd` (`AudioMixer`, a Node; add one to the scene, it creates the buses and listens through the active Camera3D).

```
mixer.play(name, {pos: Vector3, gain: 1.0, rate: 1.0, delay: 0.0})   one-shot; positional (inverse distance, ref per sound, delay > 12 m,
                                                                     low-pass > 20 m) only when pos is given; round-robin variations, +-3.5 %
                                                                     pitch, per-sound voice cap + minGapSeconds, 28 voices overall; returns the player or null
var h := mixer.loop(name, {pos, gain, rate})   -> AudioMixer.Loop  { set_gain(g), set_rate(r), set_pos(p), set_load(l), stop() }
mixer.set_mix({master, music, sfx, ambience})  linear bus levels (defaults 1 / 0.5 / 1 / 0.7)
mixer.set_intensity(0..1)   score intensity (4 synced layers cross-faded, ramps 0.35/s); mixer.on_wanted(level, prev = -1)  0..5 -> 0, .4, .58, .72, .86, 1 + star sounds
mixer.set_rain(r) / force_rain(r)   rain bed (default: follows MaterialLibrary.rain_amount); in a car (bind_player) the Rain bus low-pass closes
mixer.bind_sys(VehicleSys)  bind_player(Player)  bind_events(GameEvents)  bind_tod(TimeOfDay)
mixer.describe() / bus_peaks() / engine_loops()   what plays (for tests)
```
One-shot names (`mixer.sounds`): rocket_launch grenade_release grenade_handle pistol_shot pistol_dry shell_casing impact_concrete impact_metal
impact_glass impact_body glass_break footstep_wet footstep_dry car_door_open car_door_close engine_start crash_light crash_heavy tire_skid splash
person_hit_voice scream police_shout ui_objective ui_star_up ui_star_down mission_complete mission_failed (aliases as in index.js: gunshot, footstep,
crash, skid, ...). Loops (`loop(name)`): engine (rate = revs 0..1, load = throttle; 9 x 3 grid, the four neighbours play with bilinear weights summing to 1,
70 ms smoothing), tires_wet (rate = road speed 0..1, two nearest files, volume rate^1.25), siren_wail / siren_yelp (rate = pitch multiplier),
police_radio, ambience_city (one shared bed, stereo), rain_bed, steam_hiss, rain_drips. Weapons / HUD code just calls `mixer.play("pistol_shot", {pos = p})`;
bound to a GameEvents bus the mixer also answers shot, impact, vehicle_hit, wanted, enter/exit_vehicle, footstep, jump, land, weapon_hit_person, mission, sound(name, pos).
With `bind_sys` it runs engine + tyre loops for the nearest six moving cars, sirens (Doppler 0.88..1.12) for police while wanted > 0 or their bar is on, radio when
a cruiser stands near, tyre skid on handbrake / hard braking. Buses: Master (compressor + hard limiter) <- Music, Ambience (<- Rain), SFX and SFXWet (reverb
approximating street_ir.wav; Godot has no convolution reverb; sounds with reverbSend >= 0.3 use SFXWet).

## Integration (main scene)

`scenes/main.tscn` + `scripts/main.gd` is the game. `Main` builds the world (cells, materials, TimeOfDay, CollisionWorld, VehicleSys, parked
cars within 130 m) and the Player at `level.spawn.player` (on foot, chase camera); `scripts/game/game_session.gd` (`GameSession`) wires everything
else, in the order of src/game/index.js + src/main.js:

```
GameCtx (own GameEvents node in the tree; attach, build_systems: signals, nav, wanted, traffic, police, downed)   Peds (ctx.peds / ctx.actors)
Weapons(+Rockets, ctx = the GameCtx: shots / hits / crimes go to ctx.events) + WeaponFx     Hud (hud.tscn, minimap CityMap from level.json) + WeaponWheel
MissionRunner (data_missions/free_roam.json; events.fail_requested -> mission.fail; downed.finished -> mission.resume)
AudioMixer (bind_sys / bind_player / bind_events / bind_tod; weapons.sfx -> mixer.play)     PauseMenu     SignalLamps
per frame (GameSession.step, dt = engine dt x ctx.time_scale):  mission, downed (real dt), player, peds, ctx.update (signals, traffic, police,
wanted), vehicle physics, weapons, camera, lamps.flush()
```
- Player signals are forwarded to `ctx.events` (enter / exit_vehicle, footstep, jump, land, player_down). Taking a traffic car out of its lane
  puts its driver out (`Peds.driver_out`) and emits `car_jacked` (player.js `jacked`).
- Keys: T next time of day, Y rain (both also reach `PauseMenu.settings`; the pause menu's tod / rain / volume / mouse sensitivity / resolution scale
  (`Viewport.scaling_3d_scale`) / frame counter all apply, G toggles the counter, H hides the HUD), Esc pause (the tree is paused; the world clock stands
  still), F enter / exit, Q wheel (Engine.time_scale), Enter on the DOWN screen. A rain change sets MaterialLibrary rain + wetness, `Peds.rain`, and the
  mixer follows `MaterialLibrary.rain_amount`.
- `SignalLamps` (scripts/world/signal_lamps.gd): the exporter bakes one lamp state into the `street_signal_lights_*` meshes, so each cell scene is
  analysed when it loads: triangles are grouped into lens shapes (discs in threes = red / amber / green of a head, quads in pairs = hand / walk of a
  pedestrian head, in the order signals.js adds them), a head belongs to the nearest intersection of `Signals` and serves the axis it faces. On
  `Signals.changed` the lens vertex colours (an ArrayMesh with `ARRAY_FLAG_USE_DYNAMIC_UPDATE`, `surface_update_attribute_region`, one upload per cell per
  frame), the `signal` glow lights (Light3D colour) and their halo instances (MultiMesh colour, derived from lights.json because a MultiMesh keeps no CPU copy)
  are recoloured. Vertex colours are 8 bit: lit lamps use the hue of the HDR lamp colour, the glow comes from the lights and the halos.
- Command line (after `--`): `--freecam` (no player, no systems, a fly camera; tools/shot.gd's `--shot` / `--cam` imply it, so `pnpm godot:shot` is unchanged),
  `--nogame` (player + parked cars only, the old default), `--noplayer`, `--fly`, `--tod`, `--nocars`, `--sync`, `--perf` (frame breakdown in GameSession.prof),
  `--bot`, `--shots`.
- Bot: `godot --headless --path godot --fixed-fps 60 res://scenes/main.tscn -- --bot` (windowed with `--shots`: godot/shots/main_*.png;
  `-- --bot --perf=30` measures instead, run it windowed with `--disable-vsync --resolution 1600x900`). `scripts/game/main_bot.gd` plays through the real inputs and
  checks spawn on the ground, walking, pedestrians and traffic moving, signal lamp analysis and colours, T / Y, pause menu and its settings, the minimap from the real
  level.json, a rifle kill -> wanted, police spawn / pursue / booking / respawn, entering a parked car, driving 100 m, exiting, traffic stopping at red lights without
  running one, and an error-free log (`OS.add_logger`).
- Teardown: GameCtx.dispose, Nav.dispose, Peds._exit_tree, SignalLamps.dispose cut the reference cycles (system <-> ctx, nav node edges, Ped <-> ray target
  lambda) and free the pooled bodies, so the bot's exit prints no "still in use" / ObjectDB leak lines (0 to ~55 `AudioStreamPlaybackWAV` held by the audio thread at
  exit can still show in a run that quits while sounds play).
- Fixes found by running the whole game: `Peds` used `bool(level.brand)` (a Dictionary: script error on the first shot), the audio mixer's delayed one-shot lambda captured a
  player node that could be freed (error spam), `CamCollision` rebuilt its awning bands (36 ms) whenever any car was added to the CollisionWorld (now keyed on
  `CollisionWorld.building_count`).
- Not wired / different from the JS: the hero supercar at the spawn is the exported visual only (not drivable); the "Police have eyes on you" sub line of the wanted stars; the
  phone controller (K) and the picture-resolution key (P); `WeaponFx` is still the placeholder fx; the title screen / story missions (free roam only); the signal glow
  light does not move up and down the head with the lamp (JS `g.light.pos.y`).
