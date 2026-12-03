# Motion-capture pipeline

`tools/mocap` turns recordings from the [CMU Graphics Lab Motion Capture Database](http://mocap.cs.cmu.edu/) into the
lead's animation clips. Licence and acknowledgement: CREDITS.md, "Motion capture".

```
fetch ──► tools/mocap/cache/                 CMU ASF/AMC files (git-ignored), pinned by lock.json
bake  ──► src/characters/mocap/clips.json    the clips the browser game decodes (src/characters/mocap/index.js)
          pnpm godot:export -- --only=mocap ──► godot/data/characters/mocap.json (godot/PORT.md, "Characters")
survey                                       gait measures of every walking cycle in sources.json, for choosing clips
```

## Commands

| Command | What it does |
|---|---|
| `pnpm mocap:fetch [-- --update]` | Downloads the trials in `sources.json` that the cache lacks and checks every file against `lock.json`. A hash that differs is an error. `--update` pins trials that are new to `sources.json`. |
| `pnpm mocap:bake [-- --check]` | Writes `clips.json` from `recipe.json` and prints each baked loop's gait measures. `--check` exits 1 if `clips.json` is not exactly what the bake makes. |
| `pnpm mocap:survey [-- --trials 39_14,35_05] [--top 12]` | Bakes and measures every straight, steady gait cycle of the walks in `sources.json`, ranked by distance from the reference values. |

After a bake, run `pnpm godot:export -- --only=mocap` so the Godot port gets the new clips.

## Files

- `sources.json` lists each CMU trial used, with the database's own description, and the base URL.
- `lock.json` holds the SHA-256 and size of each fetched file.
- `recipe.json` lists the game's clips in output order. Each is either baked from a trial (frames `from`–`to` at 120 Hz)
  or copied from `legacy/clips.json`.
- `legacy/clips.json` holds the clips made by the original bake script. That script was never committed, so these clips
  cannot be rebuilt. A clip moves out of this file once its kind is ported to the bake and the bake reproduces it.
  Today only the `loop` kind is ported, and only the two walking loops use it. The jog, run, sprint, idle, starts,
  stops and turns are still legacy.
- `lib/acclaim.mjs` parses ASF/AMC files and does forward kinematics as the CMU documentation describes.
- `lib/retarget.mjs` maps each rig bone to a CMU bone and sets its global rotation from that bone's. Lengths are scaled
  by the ratio of leg lengths.
- `lib/loop.mjs` bakes a loop: one gait cycle, travelling along +Z, with the mean travel removed and the seam spread over
  the cycle. It finds the foot contacts, levels the feet and sets the ground (next section). Frame 0 is the left foot's
  touch-down.
- `lib/gait.mjs` holds the gait measures. They use the same definitions as the in-game GAIT report
  (`godot/scripts/characters/character_test.gd`), with heel strikes found by Zeni et al. (2008).

## Retargeting, and what the bake reproduces

Each rig bone takes the world rotation of its CMU bone, times a fixed rest alignment. The rig's thigh, shin and upper
arm therefore point exactly where the captured femur, tibia and humerus point.

This was checked against the clips the original script made from the same sources (CMU 16_21 frames 103-216 and 16_15
frames 69-206):

- Spine and arm directions agree within 1-2° on average, and the shins within 3°.
- Clavicles and hands agree within 1.5°, and the neck and head within 4°, once each bone is aligned as the original
  script aligned it (`REST_DIR` in `lib/retarget.mjs`). Without that, they carry constant offsets.
- Speed, stride, cadence, arm arc, hip rise and pelvis list agree to the reported precision.
- The thighs agree within 3-5° on average, but up to 9° through the cycle, for the reason below.

The thighs do not agree. The original clips have a thigh arc of 56-66° and a knee bend at heel strike of 31-33°. The
capture itself, measured on the CMU joint positions with no rig involved, has 45-56° and 11-19°. The rebuilt bake gives
46-54° and 16-17°, which matches the capture. The original script added about 10° of thigh swing and 15° of knee bend at
landing that the recordings do not have.

## Feet and ground

The game holds a planted foot still by its sole: the heel, ball or toe tip, whichever is lowest
(`lead_feet` in `godot/scripts/characters/char_mocap.gd`, and `src/characters/mocap/lead.js`). A loop has to stand that
sole on the ground, or the foot lock bends the leg to make up the difference. The bake does three things for this:

1. **Contacts.** A foot is planted while its ankle is slow and low. A gap shorter than 0.1 s inside a contact is filled,
   so a heel that touches, lifts slightly and settles counts as one landing.
2. **Foot pitch.** Each foot and its toes are turned about their own side-to-side axis until they are level, on average,
   over the middle half of each stance. Before this, CMU 39_14's feet were pitched toes-up by 9-11°, and its planted sole
   rose 3 cm from heel to toe. The old clips' soles stayed within 0.6 cm. The feet's roll is kept as captured: every CMU
   clip here, legacy ones included, stands with the soles rolled about 22°, and the clips blend into one another. The
   bake prints the pitch it removed.
3. **Ground.** The sole is at y = 0 on average over the planted frames. The first version of this bake put the lowest
   toe joint at the rig's rest toe height. That left 39_14's planted sole 2.5 cm under the ground. In the game, the hips
   then sat low, the knee bent about 10° more at landing and the thigh swung 15° further than in the clip.

## Choosing the walking clips (2 Dec 2026)

`pnpm mocap:survey` measured 99 steady cycles from subjects 02, 07, 08, 16, 35, 39 and 69. The reference values are
Perry & Burnfield 2010 for ordinary walking at about 1.4 m/s, and Murray et al. 1967 for the arms. Every CMU subject
walks with more knee bend than the reference:

| Subject | Cycles | m/s | Knee at heel strike | Knee peak | Mid-stance knee | Thigh arc | Arm arc | Pelvis list |
|---|---|---|---|---|---|---|---|---|
| reference | | 1.4 | 0-5 | about 60 | 0-15 | 40-45 | 30-40 | about 8 |
| 16 (old clips) | 13 | 1.30 | 14.9 | 69.4 | 23.3 | 50.1 | 15.3 | 12.5 |
| 35 | 36 | 1.18 | 12.1 | 72.2 | 25.0 | 44.4 | 14.3 | 10.8 |
| 39 | 19 | 1.56 | 12.8 | 74.8 | 32.2 | 54.0 | 42.6 | 7.7 |
| 07 | 13 | 1.31 | 22.4 | 70.0 | 27.6 | 67.7 | 40.7 | 13.8 |
| 08 | 11 | 1.59 | 19.0 | 68.9 | 34.3 | 65.0 | 55.0 | 13.0 |

The values are subject means. No CMU walk reaches the reference knee values, so the clips were chosen as the closest
whole gait:

- **walk** is 39_14 frames 149-275 (1.48 m/s, close to the player's 1.5 m/s walking pace). It has 114 steps/min, a 32.8°
  arm arc, a 7.3° pelvis list and a 51.1° thigh arc. Its seam is 9° at most, in the left hand.
- **walk_slow** is 35_05 frames 64-201 (1.17 m/s). It has the lowest heel-strike knee of any cycle (8.8°), a 43.0° thigh
  arc and a 4.7° seam.

### In the game

The new clips were measured with the character test (`godot --path godot res://scenes/character_test.tscn -- --bot
--tod=sunset --out=shots/<dir>`), walk segment at 1.48 m/s. The old clips were run twice and the new ones four times
(two of them with the corrections below turned off through their constants, before the code was removed), then once more
with the final code and the window on screen so the screenshots drew (24 fps, where the hidden window's runs had no
frames drawn). That run gave the walk's worst foot slide, 0.21 / 0.50 cm. The test steps by frame time, so runs differ.
Ranges are across runs: each segment has only 5-12 foot contacts, so p95 is close to the single worst one.

| | Old clips (16_15, 16_21) | New clips (35_05, 39_14) | Reference |
|---|---|---|---|
| Foot slide, mean / p95 | 0.22-0.26 / 0.38-0.50 cm | 0.12-0.21 / 0.36-0.50 cm | |
| Steps per minute, step length | 119-120, 0.74-0.75 m | 120, 0.74 m | 105-120, about 0.7 m |
| Knee peak (swing) | 70 | 75 | about 60 |
| Thigh arc | 64-65 | 62 | 40-45 |
| Arm arc | 30-31 (with ×1.8 in `char_mocap.gd`) | 33.5 (no correction) | 30-40 |
| Pelvis list | 8.0 (with ×0.65) | 7.3 (no correction) | about 8 |
| Hips rise | 5.4 cm | 3.7 cm | 4-5 cm |
| Planted knee, mean | 14.6 (hips raised 2 cm) | 27.9 (no raise) | about 12-15 |

The game's thigh arc is the range over the whole segment, so it runs about 10° above the clip's per-cycle 51°.

`char_mocap.gd` no longer scales the arm swing or the pelvis list when walking, and no longer raises the hips to
straighten the supporting knee. With these clips, raising the hips dragged the planted foot: 1 cm of lift took the
walk's foot slide p95 to 0.62 cm, and 2 cm took it to 0.53-0.67 cm and made the foot lock let go and grab again at
landing (136-163 steps/min). Two other test segments are worse at p95 than with the old clips:

- walk2: 0.25-0.38 / 0.87-1.17 cm, against 0.29-0.43 / 0.58-0.86;
- turn90_walk: 0.33-0.41 / 1.19-1.51 cm, against 0.31-0.42 / 0.59-0.98.

The jog clip and the code at jogging speed are unchanged (the old corrections were already off above 2.7 m/s). But
the new walk is slower than the old (1.48 m/s against 1.74), so speeding up from a walk now blends the walk into the
jog from 1.48 m/s instead of 1.74. The jog test segment starts with that speed-up. It now counts 170 steps/min of
1.18 m (before, 153-155 of 1.30), and its foot slide was 0.13 / 0.86 and 0.41 / 1.90 cm in two runs (before,
0.07-0.09 / 0.82-0.89).

Still outside the reference: the knee peak, the thigh arc and the planted knee. All the CMU subjects surveyed walk with
more knee bend than Perry & Burnfield's values (table above), so meeting these needs either a correction at bake time
or another source of motion.
