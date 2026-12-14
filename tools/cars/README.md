# Car models

`tools/cars` builds car models in Blender from a design file, so a car's shape comes from measured references
instead of the game's procedural box-and-curve generator (`src/vehicles/`). Only the taxi is built this way so far.

```
designs/<car>.py ──► carlib (Blender, headless) ──► public/assets/vehicles/<car>/model.json + model.bin
                                                     public/assets/vehicles/index.json   which cars are built here
pnpm godot:export ──► godot/data/vehicles/<car>.json/.bin   (tools/godot-export/vehicles.js uses the built model in
                                                             place of the procedural one; physics, paint, plates and
                                                             lamp colours stay the game's)
```

`model.bin` has the same mesh layout as the game's vehicle files (godot/PORT.md, "Vehicles").

## Commands

```bash
# Blender 5.3 on the PATH as `blender`. Build the taxi (about 40 s) and export it to the Godot project:
pnpm cars:build
pnpm godot:export -- --only=vehicles
# Look at it in the showroom (godot/shots/<dir>/):
(cd godot && godot --path . --fixed-fps 30 res://scenes/car_showroom.tscn -- --capture shots/taxi --tod midday --cars taxi --views)
# Quick Blender renders while working on the shape (views: side front rear top f34 r34 front_low cabin sign wheel lamp):
blender -b --factory-startup --python tools/cars/blender/preview.py -- --car taxi --out <dir> --views side,front
```

The build is deterministic: two runs give the same bytes (checked 14 Dec 2026). It stops with a message naming the
part when something is wrong (a door it cannot find, a wheel part with two materials, a material without a game
slot, a missing font).

## How a car is made

- **`designs/<car>.py`**: the numbers. Published dimensions (length, width, height, wheelbase, tracks, tyre size), and
  the side profile, glass line, arches, lamps and grille traced off an orthographic blueprint in image pixels, turned
  into metres by the wheelbase. Every value cites `refs/sources.json` or says it is a design choice.
- **`carlib/`**: the generic builder. `shell.py` lofts the body from the profiles, `panels.py` cuts the panel gaps
  (doors, hood, deck lid) and darkens the underside, `parts.py` adds lamps (real reflectors, bulbs and lenses), grille,
  plates, mirrors, handles, wipers, the roof sign and the door livery, `interior.py` the cabin (seats, dash,
  partition, steering wheel), `wheel.py` the tyre, steel rim, hub cap, brake disc and caliper.
- **`export.py`**: decimates each part to a size budget (the body to 12 % of its faces, other parts to a measured
  error in millimetres), mirrors right-hand parts from the left so the car is symmetric, bakes ambient occlusion
  into vertex colours with Cycles, splits out the front doors so they open, builds two distance LODs (1 cm and 4 cm
  error) and writes the model with its anchors (lamp centres, door hinges, seat, steering column, wheel placements).

Materials carry the game slot they map to (`paint trim glass matte metal lamp_* plate decal:<cell> …`) as custom
properties in `carlib/build.py`. The game's own materials are used in play; the Blender colours only serve preview.

The taxi, as exported: 65 k triangles near (body 45 k, each wheel 5 k), LODs 20 k and 7 k, 4.9 MB. The procedural
taxi was 63 k / 14 k / 5 k.

## No brands

The car copies a real car's shape, as the brief asks, but shows no maker's name, badge, emblem or model name, and none is modelled. Its livery is the game's own cab company (MERIDIAN CAB 47, roof number 4M47).
Do not add real taxi-authority logos or wording.

## Sources and licences

`refs/sources.json` lists every reference with its URL, licence and what it was used for. The blueprint is CC BY 4.0
and needs the credit in CREDITS.md. Reference files are not stored in the repository: none of them ships.
