# Credits

## Browser effects

Nearby bursts use [EffekseerForWebGL](https://github.com/effekseer/EffekseerForWebGL/tree/accb827e32e60d3986fe9924237ebe81d98b55f0)
by the Effekseer Project. The browser build includes the JavaScript and WebAssembly runtime,
the sample effect `Blow1.efkefc`, its `Texture/Particle01.png` and the [MIT licence](public/vendor/effekseer/LICENSE).

## Browser navigation

Pedestrian routing uses [Recast Navigation and Detour](https://github.com/recastnavigation/recastnavigation)
through [recast-navigation-js](https://github.com/isaac-mason/recast-navigation-js) by Isaac Mason.
The [MIT licence](public/licenses/recast-navigation.txt) ships with the browser build.

## Browser vehicle physics

Vehicle contacts and rigid bodies use [Jolt Physics](https://github.com/jrouwe/JoltPhysics) by Jorrit Rouwe,
through [JoltPhysics.js](https://github.com/jrouwe/JoltPhysics.js) (`jolt-physics` 1.1.2, single-threaded WebAssembly).
The [MIT licence](public/licenses/jolt-physics.txt) ships with the browser build.

## Port Authority intersection

Patrick supplied the street photograph of West 42nd Street and Eighth Avenue used for the terminal’s printed signs, bakery awning and façade details. The Grand Theft Auto VI campaign artwork is Rockstar Games’ work. The game textures show the two photographed prints corrected for perspective. Branded Cities publishes their dimensions and a view of the installation. [Production drawing](https://brandedcities.com/wp-assets/specsheets/ny/ny_landmark_spec.pdf) · [Installation photosheet](https://brandedcities.com/wp-assets/photosheets/ny/ny_landmark_ps.pdf)

The corner buildings also draw on the city’s street plan, the property owner’s listing and the city’s landmark presentation. [NYC DOT street plan](https://www.nyc.gov/html/dot/downloads/pdf/42-st-7th-ave-8th-ave-jan2025.pdf) · [661 Eighth Avenue](https://www.meqs.com/661-8th-ave) · [330 West 42nd Street](https://www.nyc.gov/assets/lpc/downloads/pdf/presentation-materials/20230214/330-West-42nd-Street.pdf)

The code's MIT licence does not cover these assets. The CC0 and OFL assets keep their own licences, listed below. The title artwork and the Port Authority textures are all rights reserved. The Grand Theft Auto VI campaign artwork belongs to Rockstar Games.

## City map data

The real-world map data (building footprints and heights, tax lots, street centre lines, kerbs, sidewalks, roadbed, shoreline, hydrography, parks, street trees and surveyed ground elevations) comes from [NYC Open Data](https://opendata.cityofnewyork.us/), published by the City of New York under the [NYC Open Data Terms of Use](https://opendata.cityofnewyork.us/overview/#termsofuse). `tools/citydata/sources.json` lists each dataset with its id and data dictionary. `tools/citydata/lock.json` records the exact version used. The terrain in `public/assets/world/terrain/` combines street centre lines, survey points, hydrography and the City's bare-earth model. The elevated roadways in `src/data/roadways/` (the Port Authority Bus Terminal ramps) take their centre lines and widths from the street centre lines (CSCL) and their deck heights from the planimetric elevation points on bridge decks.

**LiDAR** — OCM Partners, accessed December 14, 2026. [2017 NYC Topobathy Lidar DEM, New York City](https://www.fisheries.noaa.gov/inport/item/64732), May 3–July 26, 2017. Credit to the New York City Department of Information Technology and Telecommunications. [NOAA Digital Coast](https://coast.noaa.gov/htdata/raster5/elevation/NYC_topobathy_BE_DEM_2017_9307/) distributes the raster and lists no access constraints. Conditions may have changed since the survey. The game adapts and filters the elevations for play. NOAA and its partners are not responsible for this interpretation.

[GeoTIFF.js](https://github.com/geotiffjs/geotiff.js) (MIT) decodes the elevation windows during the city data build.

## Other assets

- **Font** (`public/assets/ui/fonts/ChangaOne-Regular.ttf`): Changa One by Eduardo Tunni, under the SIL Open Font License 1.1 ([licence text](public/assets/ui/fonts/ChangaOne-OFL.txt)).
- **Title artwork** (`public/assets/ui/times-square-title.webp`): made for this game, in the style of the Grand Theft Auto logo. Grand Theft Auto is a trademark of Take-Two Interactive.

## Recorded sounds

Most of the game's sound is synthesized (`src/audio/`). These sounds replace the synth with recordings and generated voices. `tools/audio-recorded/sources.json` lists every file with its source, and `tools/audio-recorded/raw/` keeps the downloaded and generated originals.

- **Police shouts** (`police_shout`, 6 lines) were generated with [ElevenLabs](https://elevenlabs.io) text-to-speech (eleven_v3) in the premade voices Callum, Christopher, Roger and Sarah. **Hurt voices** (`person_hit_voice`, 5) and **screams** (`scream`, 3) come from ElevenLabs sound generation. They were made on a paid ElevenLabs plan, which permits commercial use.
- **Crashes and tyre squeals** come from [Freesound](https://freesound.org), all under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). Each file is the sound's high-quality preview, trimmed.
  - `crash_heavy`: [Car Crash](https://freesound.org/s/237375/) by squareal, [Car Crash_EXT.wav](https://freesound.org/s/346299/) by PauliusI, [Crash.wav](https://freesound.org/s/420356/) by CogFireStudios
  - `crash_light`: [Clank Car Crash Collision](https://freesound.org/s/151624/) by qubodup, [Car_Door_Hit.wav](https://freesound.org/s/340539/) by mickyman5000
  - `tire_skid`: [Tires Squeaking.aif](https://freesound.org/s/104026/) by RutgerMuller, [Tire.ogg](https://freesound.org/s/536769/) by egomassive
- **Car engines** are cut from Freesound recordings, all under [CC0 1.0](https://creativecommons.org/publicdomain/zero/1.0/). `tools/audio-recorded/engines.py` turns each recording into the game's engine loops.
  - hatch, sedan and taxi: [Vehicle_Car_Peugeot_308_Acceleration_Idle_Mono.wav](https://freesound.org/s/522221/) by Nox_Sound
  - SUV and pickup: [auto5.wav](https://freesound.org/s/141459/) by escortmarius
  - police cruiser: [G13.2-12-Bullitt Revs.wav](https://freesound.org/s/438069/) by craigsmith
  - supercar: [Ferrari 360 Spider - engine sound](https://freesound.org/s/241083/) by PritzProductions

The built files in `public/assets/audio/recorded/` are used by both the browser game and the Godot export.

## Car models

The taxi (`public/assets/vehicles/taxi/`) is modelled in Blender by `tools/cars` for this game. It copies the shape of the full-size sedan New York ran as its yellow cab in the 2000s, with no maker's name, badge or logo; its livery is the game's own. `tools/cars/refs/sources.json` lists every reference.

- **Blueprint** traced for the body's profile: [2004 sedan blueprint](https://getoutlines.com/blueprints/5906/2004-ford-crown-victoria-sedan-blueprints). Image source: Outlines (getoutlines.com), under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). The drawing itself is not shipped.
- **Dimensions** from published specifications ([auto-data.net](https://www.auto-data.net/en/ford-crown-victoria-p7-facelift-2003-generation-7218), [Edmunds](https://www.edmunds.com/ford/crown-victoria/2003/features-specs/?sub=sedan), [Kelley Blue Book](https://www.kbb.com/ford/crown-victoria/2003/specs/)) and the tyre size from [Goodyear](https://www.goodyear.com/en-us/vehicles/Ford/Crown-Victoria/2003/Police-Interceptor).
- **Roof-sign lettering** is meshed from Inter by Rasmus Andersson, the font Blender ships, under the [SIL Open Font License 1.1](https://github.com/rsms/inter/blob/master/LICENSE.txt).

Ford and Crown Victoria are trademarks of Ford Motor Company, named here only to identify the references; the game does not use them.

## The lead

The playable lead (`public/assets/characters/hero/lead.glb`) and his animation clips (`public/assets/characters/anim/ual1.glb`, `ual2.glb`) are built by `tools/lead` from the files pinned in `tools/lead/lock.json`. Licences come from each asset's own file header (tools/lead/README.md, "Licences").

- **Body, skin, eyes, eyebrows, eyelashes, shoes and rig:** MakeHuman base mesh, targets and `game_engine` rig through MPFB 2.0.18, and the MakeHuman system assets `young_african_male`, `high-poly` eyes (`brown`), `eyebrow001`, `eyelashes01` and `shoes04` (shoes darkened). CC0 1.0.
- **Jacket:** "Motorcycle Jacket" by punkduck, from the [MakeHuman Community](http://www.makehumancommunity.org/node/835), licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Fitted to the lead, textures re-encoded.
- **Jeans:** "male classic jeans" by punkduck, from the MakeHuman Community asset pack pants02 ([source](http://www.makehumancommunity.org/node/1655)), licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Fitted to the lead, textures re-encoded.
- **Hair:** "Low Taper Fade" by WojackOWL, from the [MakeHuman Community](http://www.makehumancommunity.org/node/3662), licensed under CC BY (the asset states no version). Texture reduced, roughness changed.
- **Beard:** "Beard" (Beard_Short) by WojackOWL, from the [MakeHuman Community](http://www.makehumancommunity.org/node/3658), licensed under CC BY (the asset states no version). Roughness changed.
- **Animations:** [Universal Animation Library](https://quaternius.itch.io/universal-animation-library) and [Universal Animation Library 2](https://quaternius.itch.io/universal-animation-library-2) by Quaternius, Standard editions. CC0 1.0. The mannequin and the fantasy, farming and zombie clips are removed.

## The street crowd

The pedestrians and police officers (`public/assets/characters/cast/*.glb`) are built by `tools/cast` from the files pinned in `tools/lead/lock.json`. Licences come from each asset's own file header.

- **Bodies, skins, eyes, eyebrows, hair, shoes, the fedora and most clothes:** MakeHuman base mesh and targets through MPFB 2.0.18, and the MakeHuman system assets named in `tools/cast/recipe.json`. CC0 1.0. The MakeHuman logo printed on some shirts is painted out.
- **Trousers** (`mindfront_female_trousers_1`, `mindfront_male_trousers_1`): by Mindfront, from the MakeHuman Community asset pack pants02, licensed under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). Fitted, recoloured, textures re-baked.
- **Trousers and jeans** (`elvs_male_trouser`, `elvs_jeans_straight_leg`, `elvs_jeans_bootcut`): by Elvaerwyn, from the same pack, licensed under CC BY (the asset states no version). Fitted, recoloured, textures re-baked.
- **Motorcycle jacket:** "Motorcycle Jacket" by punkduck, from the [MakeHuman Community](http://www.makehumancommunity.org/node/835), licensed under [CC BY 3.0](https://creativecommons.org/licenses/by/3.0/). Fitted, textures re-baked.
- **Beanie, cap and hard hat:** made by `tools/cast/build_cast.py`.

The original asset inventory lists the source and licence for each item. The Port Authority photograph and campaign art have separate credits above.

**Asset inventory**

| Used by | Asset | Source | Licence | Files | Size |
|---|---|---|---|---|---|
| characters | [makehuman-base-mesh](http://www.makehumancommunity.org/) | MakeHuman (through MPFB 2.0.18) | CC0 1.0 | 83 | 22.1 MB |
| characters | [lead-makehuman-base](http://www.makehumancommunity.org/) | MakeHuman (through MPFB 2.0.18) | CC0 1.0 | 1 | 10.2 MB |
| characters | [lead-motorcycle-jacket](http://www.makehumancommunity.org/node/835) | MakeHuman Community, punkduck | CC BY 3.0 | 1 | 10.2 MB |
| characters | [lead-male-classic-jeans](http://www.makehumancommunity.org/node/1655) | MakeHuman Community, punkduck | CC BY 4.0 | 1 | 10.2 MB |
| characters | [lead-low-taper-fade](http://www.makehumancommunity.org/node/3662) | MakeHuman Community, WojackOWL | CC BY | 1 | 10.2 MB |
| characters | [lead-beard-short](http://www.makehumancommunity.org/node/3658) | MakeHuman Community, WojackOWL | CC BY | 1 | 10.2 MB |
| characters | [quaternius-ual1](https://quaternius.itch.io/universal-animation-library) | Quaternius | CC0 1.0 | 1 | 5.9 MB |
| characters | [quaternius-ual2](https://quaternius.itch.io/universal-animation-library-2) | Quaternius | CC0 1.0 | 1 | 3.7 MB |
| core | [belfast_sunset_puresky](https://polyhaven.com/a/belfast_sunset_puresky) | Poly Haven | CC0 1.0 | 1 | 4.4 MB |
| core | [kloofendal_48d_partly_cloudy_puresky](https://polyhaven.com/a/kloofendal_48d_partly_cloudy_puresky) | Poly Haven | CC0 1.0 | 1 | 5.2 MB |
| fx | [qwantani_dusk_2_puresky](https://polyhaven.com/a/qwantani_dusk_2_puresky) | Poly Haven | CC0 1.0 | 1 | 4.4 MB |
| materials | [asphalt_02](https://polyhaven.com/a/asphalt_02) | Poly Haven | CC0 1.0 | 3 | 8.9 MB |
| materials | [bark_brown_02](https://polyhaven.com/a/bark_brown_02) | Poly Haven | CC0 1.0 | 3 | 1.8 MB |
| materials | [brick_wall_001](https://polyhaven.com/a/brick_wall_001) | Poly Haven | CC0 1.0 | 3 | 0.9 MB |
| materials | [brown_brick_02](https://polyhaven.com/a/brown_brick_02) | Poly Haven | CC0 1.0 | 3 | 0.8 MB |
| materials | [brushed_concrete](https://polyhaven.com/a/brushed_concrete) | Poly Haven | CC0 1.0 | 3 | 10.3 MB |
| materials | [concrete_floor_02](https://polyhaven.com/a/concrete_floor_02) | Poly Haven | CC0 1.0 | 3 | 4.2 MB |
| materials | [concrete_wall_008](https://polyhaven.com/a/concrete_wall_008) | Poly Haven | CC0 1.0 | 3 | 5.4 MB |
| materials | [Metal009](https://ambientcg.com/a/Metal009) | ambientCG | CC0 1.0 | 3 | 1.9 MB |
| materials | [painted_plaster_wall](https://polyhaven.com/a/painted_plaster_wall) | Poly Haven | CC0 1.0 | 3 | 7.3 MB |
| materials | [plywood](https://polyhaven.com/a/plywood) | Poly Haven | CC0 1.0 | 3 | 2.3 MB |
| materials | [red_brick_03](https://polyhaven.com/a/red_brick_03) | Poly Haven | CC0 1.0 | 3 | 1.7 MB |
| materials | [rusty_metal_04](https://polyhaven.com/a/rusty_metal_04) | Poly Haven | CC0 1.0 | 3 | 2.5 MB |
| materials | [sandstone_blocks_08](https://polyhaven.com/a/sandstone_blocks_08) | Poly Haven | CC0 1.0 | 3 | 2.0 MB |
| materials | [weathered_brown_planks](https://polyhaven.com/a/weathered_brown_planks) | Poly Haven | CC0 1.0 | 3 | 0.6 MB |
| props | [barrel_03](https://polyhaven.com/a/barrel_03) | Poly Haven | CC0 1.0 | 5 | 0.5 MB |
| props | [cement_bag](https://polyhaven.com/a/cement_bag) | Poly Haven | CC0 1.0 | 5 | 1.4 MB |
| props | [metal_trash_can](https://polyhaven.com/a/metal_trash_can) | Poly Haven | CC0 1.0 | 8 | 4.8 MB |
| props | [old_tyre](https://polyhaven.com/a/old_tyre) | Poly Haven | CC0 1.0 | 5 | 2.1 MB |
| props | [trashbag](https://polyhaven.com/a/trashbag) | Poly Haven | CC0 1.0 | 5 | 1.6 MB |
| props | [utility_box_01](https://polyhaven.com/a/utility_box_01) | Poly Haven | CC0 1.0 | 5 | 1.9 MB |
| props | [wooden_crate_02](https://polyhaven.com/a/wooden_crate_02) | Poly Haven | CC0 1.0 | 5 | 2.1 MB |
| world | [kloofendal_overcast_puresky](https://polyhaven.com/a/kloofendal_overcast_puresky) | Poly Haven | CC0 1.0 | 1 | 4.1 MB |

`lead.glb` holds the MakeHuman body and the four community assets (jacket, jeans, hair, beard), so it is counted in each of the five `lead-` rows (`public/assets/characters/_credits.json` lists the files of each row).

Poly Haven: https://polyhaven.com/license · ambientCG: https://docs.ambientcg.com/license/

**Software:** three.js (MIT), Vite (MIT), Jolt Physics (MIT), Socket.IO (MIT), node-qrcode (MIT).

**Motion capture (the lead's idle and walks):** [100STYLE dataset](https://www.ianxmason.com/100style/) by Ian Mason, Sebastian Starke and Taku Komura, [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/) (https://zenodo.org/records/8127870, read 26 Dec 2026). Files Neutral_ID and Neutral_FW, pinned in `tools/mocap/lock.json`. Changed: cut to loops, retargeted to the game's skeleton, neck, head, pelvis and elbows adjusted, the walk's stride lengthened (`tools/mocap/lib/stride.mjs`). Paper: Mason, Starke and Komura, "Real-Time Style Modelling of Human Locomotion via Feature-Wise Transformations and Local Motion Phases", 2022.

**Motion capture (the lead's jog, run, starts, stops, turns and running jump):** the [CMU Graphics Lab Motion Capture Database](http://mocap.cs.cmu.edu/), official ASF/AMC files from http://mocap.cs.cmu.edu/subjects/, retargeted to the game's skeleton into `src/characters/mocap/clips.json` (370 KB). Every clip's posture (trunk pitch, arm carriage, hip and chest sway) is modified at bake time (`tools/mocap/lib/posture.mjs`; tools/mocap/README.md, "Posture"). The standing jump is not captured: it is authored in this repository (`tools/mocap/lib/balance.mjs`). The loops, starts, stops and running jump are baked by `tools/mocap` (`pnpm mocap:bake`) from files pinned by SHA-256 in `tools/mocap/lock.json`; the turns come from the original bake, kept in `tools/mocap/legacy/clips.json`. The trials were chosen with the help of a set of BVH conversions of the same database (by Bruce Hahne); the game reads CMU's own files, not the conversions. Not public domain. Terms as stated on the site (read 19 Nov 2026): "This dataset of motions is free for all uses." "This data is free for use in research projects. You may include this data in commercially-sold products, but you may not resell this data directly, even in converted form." FAQ: "The motion capture data may be copied, modified, or redistributed without permission." Acknowledgement the site asks for: *The data used in this project was obtained from mocap.cs.cmu.edu. The database was created with funding from NSF EIA-0196217.*

| Game clip | CMU trial and frames (120 Hz) |
|---|---|
| idle | 100STYLE Neutral_ID frames 920-1610 at 60 Hz |
| walk_slow, walk | 100STYLE Neutral_FW frames 571-651 at 60 Hz |
| jog | 09_02 frames 7-97 at 120 Hz |
| run | 127_08 frames 59-135 at 120 Hz |
| start_walk | 16_31 frames 0-330 at 120 Hz |
| stop_walk | 16_33 frames 0-284 at 120 Hz |
| start_run | 127_03 frames 100-331 at 120 Hz |
| stop_run | 104_56 frames 10-300 at 120 Hz |
| jump_run | 127_25 frames 40-164 at 120 Hz (and mirrored) |
| turn_l90 | 69_14 frames 440-600 at 120 Hz |
| turn_r180 | 69_14 frames 905-1160 at 120 Hz |
| turn_r90 | 69_14 frames 440-600 at 120 Hz, mirrored |
| turn_l180 | 69_14 frames 905-1160 at 120 Hz, mirrored |

**The street crowd's clips** (`src/characters/mocap/npc_clips.json`, baked by `tools/mocap/npc.mjs`) come from the same database and from Quaternius's two CC0 packs:

| Game clip | Source |
|---|---|
| npc_walk_a | 35_28 frames 212-348 at 120 Hz |
| npc_walk_b | 07_01 frames 54-185 at 120 Hz |
| npc_walk_c | 16_15 frames 132-270 at 120 Hz |
| npc_walk_d | 16_32 frames 303-428 at 120 Hz |
| npc_walk_e | 02_01 frames 133-264 at 120 Hz |
| npc_walk_f | 39_01 frames 140-264 at 120 Hz |
| npc_walk_g | 69_01 frames 182-336 at 120 Hz |
| npc_walk_h | 08_08 frames 113-220 at 120 Hz |
| npc_stand_a | 139_02 frames 60-900 at 120 Hz |
| npc_stand_b | 139_02 frames 60-900 at 120 Hz, mirrored |
| npc_talk | Universal Animation Library, Idle_Talking_Loop |
| npc_phone | Universal Animation Library 2, Idle_TalkingPhone_Loop |
| npc_fold | Universal Animation Library 2, Idle_FoldArms_Loop |
| npc_no | Universal Animation Library 2, Idle_No_Loop |
| npc_yes | Universal Animation Library 2, Yes |
| npc_cower | Universal Animation Library, Crouch_Idle_Loop |
| npc_sit_talk | Universal Animation Library, Sitting_Talking_Loop |
| npc_push | Universal Animation Library, Push_Loop |

The browser map also uses NYC Open Data [Borough Boundaries](https://data.cityofnewyork.us/d/gthc-hcne) and [2020 Neighborhood Tabulation Areas](https://data.cityofnewyork.us/d/9nt8-h7nd), alongside Building Footprints, CSCL and planimetric parks. The browser island import records its queries in `tools/citydata/manhattan.py` and SHA-256 digests in `tools/citydata/manhattan.lock.json`.
