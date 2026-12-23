# Light bake: sky visibility and the walls that bounce sunlight

```sh
node tools/lightbake/bake.mjs                 # bake what is missing, write public/assets/world/lightbake.bin
node tools/lightbake/bake.mjs --minutes 3     # in turns: exit status 3 means tiles are left, run again
node tools/lightbake/bake.mjs --tiles=-1,0:0,-31 --out /tmp/sample.bin
node --test tools/test/lightbake.test.mjs
```

Re-run it whenever a building, a ramp deck, the ground or the bake itself changes. The sun is not an
input. The game refuses an asset baked from other data (`src/render/bounce.js` hashes the
buildings it draws and compares), and the last test fails for the same reason. Finished tiles are kept
in `tools/lightbake/cache/`, keyed by everything they depend on; the folder is safe to delete.

## What it computes

For every 256 m tile with a building in or within 32 m of it: 32 x 32 columns of probes 8 m apart,
six probes up each (1.5, 6, 14.5, 27, 43.5 and 64 m above the ground). Rays are traced on the CPU
against the solids the game draws (`src/world/occluders.js`): surveyed island footprints, the lots of
the authored district with their set-back towers, the elevated ramp decks, and the ground.

A probe holds:

- **sky**, a directional value `f(n) = a + b . n` for a surface facing `n`: 1 for open ground under
  open sky. A ray that hits a wall counts `0.35 x` how lit that wall is by the sky; one that hits the
  ground counts how much sky the ground there sees.
- **walls**, four numbers, every 16 m: how much of the probe's surroundings is wall facing back from
  each direction of the street grid.
- **shade**, one number, every 16 m: how high the buildings stand in front of those walls.

Sunlight off the walls is worked out in the shader from walls, shade and wherever the sun is
(`wallBounce` in `src/render/bounce_format.js`), so it works at any hour. It is an estimate: it treats
each street as having constant width with the probe in the middle. Against sunlight traced exactly off
the same walls it correlates at 0.7 to 0.8 while the sun is well up (RMS error about half the signal),
and worse at a low sun, when little bounces at all.

Probes inside buildings are filled from their neighbours outside, so walls do not leak darkness.

The albedos, ray counts and reach are design choices, in `PARAMS` at the top of `trace.mjs`. The
file layout is described in `src/render/bounce_format.js`; the same inputs give the same bytes.

## In the game

`src/render/bounce.js` keeps the 8 x 8 tiles around the camera in one 3D texture (256 x 256 x 13) and
patches three's light chunks, so every lit material gets it: environment light and reflections are
scaled by the sky a surface sees, and the bounce is added. Two design constants there shape the look
(`SKY_FLOOR`, `BOUNCE_GAIN`).

| URL parameter | |
|---|---|
| `bounce=0` | the game without any of this |
| `view=bounce` | the indirect light alone |
| `skyfloor=`, `bouncegain=` | try other values of the two constants above |

## Not covered

Trees, bridges, billboards, street furniture and setbacks of island buildings (the survey gives one
height per footprint) do not block light in the bake. The distant stand-in buildings use their own
shader and are not affected. Level `downtown` and `times_square_only` have no bake and run without it.
