# Engineering standards

This is a production game built to studio standards, not a prototype. Every change and every piece of advice
follows these rules. The Godot port also has its own contract in [godot/PORT.md](godot/PORT.md), and the real-world
map pipeline is documented in [tools/citydata/README.md](tools/citydata/README.md).

## Decisions

1. **Ground decisions in this repository and in measurements.** Read the code, data and docs before proposing
   anything, and cite the files involved. Advice is a recommendation with its trade-offs and the evidence behind it,
   not a list of generic options. When something is unknown, say so and say how to measure it.
2. **Every number about the real city has a source.** Real-world geometry (streets, kerbs, buildings, heights,
   trees, shoreline) comes from authoritative datasets through `tools/citydata`, never from hand-typed coordinates.
   Values chosen for gameplay or art direction are labelled as design choices where they are defined.
3. **Assume the whole of Manhattan.** Systems that depend on the map (streaming, LOD, spawns, traffic, navigation,
   the minimap) must work for any area the pipeline can import. No hard-coded street lists, bounds or cell tables
   inside systems; they read the map data.
4. **Performance budgets are design constraints.** Frame time, draw calls, memory and streaming I/O have budgets
   set up front and are measured on target hardware. A feature that breaks a budget needs an explicit decision.

## Pipelines and code

5. **Stages with explicit contracts.** fetch (raw, cached, pinned) → normalize (canonical schema in the game
   frame) → generate (game content) → build (Godot resources). Each stage reads only the previous stage's
   output. Schemas carry a version; a breaking change bumps it.
6. **Deterministic and reproducible.** Inputs are pinned in a lockfile, output ordering is stable, random choices
   use fixed seeds, and every stage can be re-run from scratch to the same bytes. Generated files are never edited
   by hand; change the generator.
7. **Fail loudly.** Bad or missing data stops the pipeline with a message that names the record and the fix. No
   silent fallbacks that hide data errors. Data quality issues that are expected go in a validation report.
8. **Prefer proven libraries and engine features** over bespoke code. A new dependency needs a reason, an
   acceptable licence and active maintenance.
9. **Small, reviewable changes** that leave the code better: no dead code, no unexplained magic numbers, no TODO
   without context.

## Verification

10. **Nothing is done until it is verified.** Unit tests for logic (`pnpm test`), validation reports for data,
    screenshots (`pnpm godot:shot`) for visuals, frame-time and memory numbers for performance. Report what was
    verified and what was not.

## Legal

11. **Provenance and licences are recorded** for every asset and dataset (CREDITS.md, `tools/citydata/sources.json`).
    No Rockstar or Take-Two IP or trademarks in shipped content. No imagery or 3D data copied from services whose
    terms forbid it (Google Street View, Google 3D Tiles). OpenStreetMap data requires ODbL attribution.
