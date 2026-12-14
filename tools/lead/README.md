# Lead pipeline

`tools/lead` builds the playable lead and the animation packs he uses, from pinned downloads:

```
fetch ──► tools/lead/cache/inputs/<group>/<file>    every input in lock.json, checked by size and SHA-256 (git-ignored)
          tools/lead/cache/unpacked/<group>/         the zips, unpacked
build ──► public/assets/characters/hero/lead.glb     MakeHuman character (MPFB in Blender, build_character.py)
          public/assets/characters/anim/ual1.glb     Quaternius Universal Animation Library 1, mannequin and unused clips removed
          public/assets/characters/anim/ual2.glb     Quaternius Universal Animation Library 2, the same
          tools/lead/build/report.json               triangles, textures, sizes, bounds, clip lists (git-ignored)
pnpm godot:assets ──► godot/assets/... + .import    humanoid retarget import settings (tools/godot-sync-assets.mjs)
```

The character is "B: human base + library clothes", the look approved on 14 Dec 2026: a MakeHuman African male
(MPFB 2.0.18, `game_engine` rig, 53 bones), short fade, short beard, black motorcycle jacket, dark classic jeans, black
leather lace-up shoes (MakeHuman `shoes04`). Body settings, outfit, tints, roughness overrides, alpha cutoffs and texture sizes are design choices in
`recipe.json`. The budgets there are design constraints.

## Commands

From a clean checkout to a working import in the Godot project:

```bash
# 1. Tools: Blender 5.3 with the MPFB 2.0.18 extension (Preferences > Get Extensions, or Install from Disk with
#    tools/lead/cache/inputs/mpfb/add-on-mpfb-v2.0.18.zip after step 2). Node 22+, unzip, Godot 4.7.2.
# 2. Inputs. The two Quaternius zips need a browser (itch.io): download the free Standard editions from the pages in
#    lock.json and save them as tools/lead/cache/inputs/ual1/ual1-standard.zip and .../ual2/ual2-standard.zip.
pnpm lead:fetch          # downloads the rest (about 480 MB), checks every file, unpacks; names anything missing
# 3. Build (about 10 s) into public/assets
pnpm lead:build
# 4. Copy into godot/assets and write the retarget import settings, then import without opening the editor
pnpm godot:assets
(cd godot && godot --headless --path . --import)
```

`pnpm lead:build` checks every input against `lock.json` first, and the installed MPFB extension file by file against
the pinned zip. Any mismatch, missing file, Blender error or broken budget stops it before anything is written to
`public/assets`, with a message naming the file or the number.

## Godot import (the contract the game code uses)

`pnpm godot:assets` writes the `_subresources` entry of each glb's `.import` (`RETARGET` in
`tools/godot-sync-assets.mjs`), keeping the rest of the file and its uid. Godot re-imports a file when its `.import`
changes. The BoneMaps are tracked files, `godot/anim/lead_bonemap.tres` (lead, bones `Root`, `head`, ...) and
`godot/anim/ual_bonemap.tres` (both packs, bones `root`, `Head`, ...). `godot/tools/lead_bonemaps.gd` writes them from
the glb files themselves. It fails unless every lead bone and every non-leaf pack bone is mapped. Re-run it only when a
skeleton changes:

```bash
godot --headless --path <any Godot project> --script <repo>/godot/tools/lead_bonemaps.gd -- \
  <repo>/godot/anim <repo>/public/assets/characters/hero/lead.glb \
  <repo>/public/assets/characters/anim/ual1.glb <repo>/public/assets/characters/anim/ual2.glb
```

After import:

- `res://assets/characters/hero/lead.glb` has one Skeleton3D, unique name `%GeneralSkeleton`, its 53 bones renamed to
  SkeletonProfileHumanoid names (all but LeftEye, RightEye and Jaw, which the rig lacks). He faces +Z, and the rest
  pose is fixed to the profile's silhouette.
- The packs' feet and toes are fixed to the profile's silhouette too, and nothing else of theirs (the importer's
  `fix_silhouette/filter` lists every other mapped bone). Fixing the lead alone turns its feet about 24 degrees toe-up
  against the clips: at rest the shoe's toe is 9.9 cm above its heel. With the lead alone fixed, the old boots in Idle
  had the heel at -0.034 m and the toe tip at +0.089 m, and the walk's planted foot rolled on its heel. With the packs'
  feet fixed as well (the current shoes): Idle heel -0.002, ball -0.013, toe tip -0.009 m; the walk's planted foot heel
  +0.018, ball -0.007 m. Fixing the packs' whole bodies flattens the feet the same way but moves the Idle head 13 cm
  forward and 6 cm down. Fixing only the feet leaves the hips, head and hands exactly where they were (Idle hips
  (0.001, 0.930, -0.094), head (-0.028, 1.611, 0.026)). Measured 15 Dec 2026 on skinned vertices in Godot 4.7.2.
- `ual1.glb` (37 clips) and `ual2.glb` (23 clips) each have an AnimationPlayer whose default library holds the clips
  under Godot's import names (`Idle_Loop` becomes `Idle`, looping). Every track is `%GeneralSkeleton:<HumanoidBone>`.
  Unmapped bones (finger and toe tips) are removed.

Clips removed (`recipe.json`): UAL1 spells and swords. UAL2 farming, tree chopping, shields, swords and zombies.

## Budgets and measured results (build of 15 Dec 2026)

| | Budget | Measured |
|---|---|---|
| Triangles, total | 45,000 | 40,340 |
| Footwear triangles | 8,000 | 3,320 |
| Largest texture | 2048² | 2048² (body, jacket, jeans) |
| Colour textures without alpha | JPEG | JPEG (quality 90); normal maps JPEG too |
| lead.glb | 12 MB (12,582,912 bytes) | 10,745,808 bytes |
| Footwear sole at rest, lowest point | within 5 mm of y = 0 | -2.4 mm |
| Sole heel against ball | within 5 mm | 3.9 mm (heel +1.5 mm, ball -2.4 mm) |
| Toe spring (toe tip above the ball) | at most 15 mm | 14.3 mm |

Per mesh: body 15,452, beard 8,932, jacket 4,726, jeans 4,590, shoes 3,320, eyes 2,040, hair 720, lashes 368,
brows 192. No part needed decimation. The working copy this replaces had 92,792 triangles: its combat boots had
51,244 and a 4096² texture. The shoes delete the feet under them, so the body dropped from 19,980 to 15,452.

Soles: `build_character.py` measures the footwear's underside at rest on both feet. It casts seven rays up through
the footwear in each 5 mm slice along the foot and keeps the lowest hit. It reads the heel (the rear 3 cm), the ball
(1.5 cm either side of the ball joint) and the toe tip (the front slice). The build fails if the lowest point is more
than `budgets.sole.ground_max_m` off y = 0, or the heel and ball differ by more than `heel_to_ball_max_m`, or the toe
tip is more than `toe_spring_max_m` above the ball. The numbers go to `report.json` (`lead.soles`). The shoes also
have a 9 mm waist recess under the arch, between the heel and the ball. It is not a contact point and is reported, not
checked. The ankle boots this replaced failed the check: lowest point -17.8 mm.
The face and hands are the MakeHuman originals.

Textures: body, jacket and jeans colour and the jacket and jeans normal maps 2048². Shoes colour and normal 1024².
Eyes, hair and beard 1024², brows and lashes 512². The alpha-tested ones (hair, beard, brows, lashes and eyes) are PNG
(1.86, 1.06, 0.10, 0.11 and 0.82 MB).

Animation files: ual1.glb 6,222,676 bytes (pack 7,618,436) and ual2.glb 3,887,592 bytes (pack 8,091,444).

Surfaces: hair, beard, brows and lashes are alpha-tested cards. The eyes are alpha-tested too: their cornea shell maps
to a fully transparent patch of the eye texture. All five are glTF `MASK`, so Godot imports alpha scissor. The cutoff
is 0.5, but 0.12 for the beard and 0.2 for the brows: those textures are mostly faint strands (median alpha 0.28 and
0.33), and at 0.5 most of the beard disappears. Everything else is opaque. Body, eyes and shoes cull back faces.
Roughness comes from MakeHuman's material except where the recipe overrides it: beard 0.9, and hair 1.0 with glTF
specular 0 (`KHR_materials_specular`). Godot 4.7.2 does not import that extension, so the hair keeps Godot's default
specular 0.5. At roughness 1.0 that spreads into a dim, even sheen, and the shiny highlight on the cap is gone
(before/after head renders, 15 Dec 2026).

Reproducible: two builds, and a build after deleting and re-unpacking every zip, gave byte-identical `lead.glb`,
`ual1.glb`, `ual2.glb` and `report.json`. Only `build/blender.log` differs, because it has timestamps.

## Licences

Every input, from its own file headers. Attribution text is in CREDITS.md, "The lead".

| Part | Asset | Author | Licence | Evidence |
|---|---|---|---|---|
| Base mesh, targets, `game_engine` rig and weights | MPFB 2.0.18 data | MakeHuman (Data Collection AB, Joel Palmius, Jonas Hauquier) | CC0 1.0 | `data/3dobjs/base.obj` header. The rig JSON has no header, and the MakeHuman licence page puts all core assets under CC0 |
| Skin `young_african_male`, eyes `high-poly` with `brown`, `eyebrow001`, `eyelashes01` | makehuman_system_assets | MakeHuman | CC0 1.0 | each `.mhmat`/`.mhclo` header ("explicitly released as CC0 in september 2020") and the pack JSON |
| Jacket | Motorcycle Jacket | punkduck | CC BY 3.0 | `.mhclo` header "license CC BY 3.0". The community index says CC-BY |
| Jeans | male classic jeans (pants02) | punkduck | CC BY 4.0 | `.mhclo` header "license CC-BY 4.0". The pack JSON says CC-BY |
| Hair | Low Taper Fade (`Low_Fade`) | WojackOWL | CC BY (no version given) | `.mhclo` header "license: CC-BY". The community index says CC-BY |
| Beard | Beard (`Beard_Short`) | WojackOWL | CC BY (no version given) | `.mhclo` header "license: CC-BY". The community index says CC-BY |
| Shoes | `shoes04` (makehuman_system_assets) | MakeHuman | CC0 1.0 | `.mhclo` and `.mhmat` headers ("explicitly released as CC0 in september 2020", copyright Data Collection AB, Joel Palmius, Jonas Hauquier) |
| Animations | Universal Animation Library 1 and 2, Standard | Quaternius | CC0 1.0 | `License.txt` in each zip |

The combat boots in the working copy are not used. Their `.mhclo` names "author test" and "license AGPL3", the
unedited MakeClothes 1 template header. The community index (`assets.json`, node 11, uploader "learning") says CC0
and describes them as an adaptation of a CC0 Blend Swap model. The asset page no longer resolves. The asset's own file
and its listing disagree, so the licence is not clearly CC0, and the boots were replaced.

The CC0 "Ankle Boots Male" (shoes01, MargaretToigo) replaced them first. In game their heel block and upturned toe
read as floating and skidding. In Blender their sole is level from heel to ball, within 1.2 mm. The float came mostly
from the silhouette fix (see "Godot import"). Their soles still sit 17.8 mm below y = 0, so they fail the sole check.
They were replaced by `shoes04` on 15 Dec 2026, and the shoes01 pack is no longer an input. Of the other CC0 footwear
in the pinned packs, `shoes01`-`06` and three shoes01 pack models were measured on this character. `shoes02`, `03`,
`05`, `06` and the cloth shoes sit 14-27 mm below the ground. The CulturaLibre boots have 30,768 triangles. The pack's
other boots are knee-high costume boots.

## Known limits

- The soles sit 2.4 mm below y = 0 in the rest pose. MPFB stands the bare feet on the ground. The skeleton is
  unchanged. In the clips the feet still sink about 1-1.5 cm in Idle, from the retarget's hips height. That is not an
  asset error.
- `godot/scripts/characters/lead_anim.gd` has sole constants measured on the old boots. Running
  `godot/tools/lead_sole_measure.gd` on this build gives SOLE_HEEL 0.069, SOLE_TIP 0.063 and
  SOLE_Y (0.0199, 0.0416, 0.0700). Those numbers are taken in the lead's silhouette-fixed rest, which is still toe-up.
- Alpha scissor gives the beard a harder, more broken edge than the blended working copy at close range. GlTF cannot
  ask Godot for alpha hash or alpha-to-coverage. That would take a material override in the game.
- The hair is now matte, but it is still a close cap mesh with a low-detail texture. Up close it reads as a painted
  cap more than as individual cropped hair. Better hair needs a different asset.
- The shoes are low black leather lace-ups, not the approved combat boots. Their texture also holds the socks, so the
  recipe turns the whole texture neutral grey and darker (`tint`). Where the hem lifts, the socks would show dark grey. No render so far has shown them.
- The jacket keeps its own texture's light ring at the hem buckle, as in the working copy.
- The Quaternius zips cannot be fetched by script. `pnpm lead:fetch` names the page and the path, and checks the file
  once saved.
- `blender_version` pins Blender 5.3 (major.minor). A different patch release could change exporter bytes; the report
  records the exact version.
