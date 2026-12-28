# Motion-capture pipeline

`tools/mocap` turns recordings from [100STYLE](https://www.ianxmason.com/100style/) (standing and walking) and the
[CMU Graphics Lab Motion Capture Database](http://mocap.cs.cmu.edu/) (everything else) into the lead's animation clips. Licence and acknowledgement: CREDITS.md, "Motion capture".

```
fetch ──► tools/mocap/cache/                 CMU ASF/AMC and 100STYLE BVH files (git-ignored), pinned by lock.json
bake  ──► src/characters/mocap/clips.json    the clips the browser game decodes (src/characters/mocap/index.js)
          pnpm godot:export -- --only=mocap ──► godot/data/characters/mocap.json (godot/PORT.md, "Characters")
survey                                       gait measures of every walking cycle in sources.json, for choosing clips
```

## Commands

| Command | What it does |
|---|---|
| `pnpm mocap:fetch [-- --update]` | Downloads the trials in `sources.json` that the cache lacks and checks every file against `lock.json`. A hash that differs is an error. `--update` pins trials that are new to `sources.json`. |
| `pnpm mocap:bake [-- --check]` | Writes `clips.json` from `recipe.json` and prints each baked loop's gait measures. `--check` exits 1 if `clips.json` is not exactly what the bake makes. |
| `pnpm mocap:npc [--check]` | Writes the crowd's clips, `src/characters/mocap/npc_clips.json`, from `npc_recipe.json`: eight walks and two ways of standing from CMU trials, and gestures from the Quaternius packs in `public/assets/characters/anim`. `--check` as above. |
| `pnpm mocap:survey [-- --trials 39_14,35_05] [--top 12]` | Bakes and measures every straight, steady gait cycle of the walks in `sources.json`, ranked by distance from the reference values. |

After a bake, run `pnpm godot:export -- --only=mocap` so the Godot port gets the new clips.

## Files

- `sources.json` lists each CMU trial used, with the database's own description, and the base URL.
- `lock.json` holds the SHA-256 and size of each fetched file.
- `recipe.json` lists each clip in output order. Motion capture entries name the trial and range at 120 Hz.
- `lib/balance.mjs` builds the authored standing jump directly on the playable skeleton.
  The leg solver uses the rest lengths and projects the knee toward the toes. It rejects unreachable ankle targets.
  Jump keys use 60 Hz.
- `legacy/clips.json` supplies the four turns on the spot.
- `lib/acclaim.mjs` parses ASF/AMC files and does forward kinematics as the CMU documentation describes.
- `lib/bvh.mjs` does the same for 100STYLE's BVH files.
- `lib/stride.mjs` stands and walks the 100STYLE actor, lengthens his stride and evens the sprint's steps.
- `lib/retarget.mjs` maps each rig bone to a CMU bone and sets its global rotation from that bone's. Lengths are scaled
  by the ratio of leg lengths.
- `lib/loop.mjs` bakes a loop: one gait cycle, travelling along +Z, with the mean travel removed and the seam spread over
  the cycle. It finds the foot contacts, levels the feet and sets the ground (next section). Frame 0 is the left foot's
  touch-down.
- `lib/travel.mjs` bakes the clips that travel: a start or a stop (`move`: the root is the hips' smoothed path, with the
  clip's own speed at every frame) and a jump (`jump`: the frames he leaves the ground and lands at, the root with the
  ballistic arc taken out of the hips so the game can add its own, and how far the soles are drawn up in the air).
- `lib/posture.mjs` gives every captured and legacy clip one posture ("Posture" below).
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

## Posture (21 Dec 2026)

A capture's joint angles are measured from its subject's own calibration pose, and those disagree: subject 39's upright
walk reads as a pelvis pitched 17 degrees forward under a chest pitched 3 back, a hollow back with the chest and the seat
pushed out. `lib/posture.mjs` replaces each bone's steady angle with one posture for all clips, by speed, and keeps the
capture's motion about it, scaled where the pelvis lists, turns or sways more than its limits. The legs are solved again to
the captured feet, so contacts, speeds and distances are unchanged, and the hips are raised as far as the legs allow.
The posture values are DESIGN, set against footage the user supplied for how level a man's hips stay and how upright he
walks; only broad measures were read from it (step rate, about 2.5 to 3 cm of hip sway), no motion was taken.

From 18 to 21 Dec the four loops came from the Quaternius library, retargeted in Blender. That bake tipped the pelvis 20 to
42 degrees forward, and the jog's planted feet moved at 7.4 m/s under a body moving at 3.45, so the foot lock stretched the
legs. The loops are CMU's again. Measured in the browser game's own animation code (pelvis and chest pitch are means):

| | Walk before | Walk now | Jog before | Jog now | Sprint before | Sprint now |
|---|---|---|---|---|---|---|
| Pelvis pitched forward | 8.1 | 2.0 | 12.6 | 6.0 | 29.6 | 10.8 |
| Chest pitched forward | 5.1 | 7.1 | 11.4 | 12.1 | 15.1 | 18.1 |
| Hips side to side | 5.6 cm | 2.0 cm | 2.7 cm | 2.3 cm | 2.7 cm | 2.1 cm |
| Shoulder turn, peak to peak | 14.0 | 7.3 | 83.3 | 13.9 | 60.4 | 13.8 |

`tools/test/posture.test.mjs` holds the clips to this.

## Standing and walking from 100STYLE (26 Dec 2026)

`idle`, `walk_slow` and `walk` are one actor's (Neutral_ID frames 920-1610, Neutral_FW 571-651), chosen from every
straight cycle of Neutral_FW by its seam (9 degrees) and steadiness. He is calibrated by the T-pose he stands in, so his
joint angles are used as recorded, less the fixed angles in `lib/stride.mjs` CARRY; the starts, stops, turns and jumps take
his posture (`posture.mjs` LEAD). The crowd keeps the old one (CROWD).

He walked in a room of about 4 x 5 m, at 0.9 m/s. `walk` is that cycle taken to 1.5 m/s: 1.29 times the stride, the rest
in quicker steps. The set's runs reach 1.9 m/s (Neutral) and 3.0 (Rushed, Angry), so none can be the jog (3.45) or the
sprint (6.0): those are still CMU 09_02 and 127_08. The sprint's two steps are now one step and its mirror image.

| Walk at 1.5 m/s | Before (CMU 39_14) | Now | Reference |
|---|---|---|---|
| Knee at heel strike | 6.0 | 6.0 | 0-5 |
| Mid-stance knee | 13.8 | 14.3 | 0-15 |
| Thigh arc | 50.3 | 45.3 | 40-45 |
| Arm arc | 35.7 | 30.7 | 30-40 |
| Hips rise | 6.5 cm | 3.9 cm | 4-5 |

`lead.js` no longer adds motion of its own (springs on the spine for speed, footfalls and turns, forearm lag, a larger arm
swing in the sprint). The bank and look into a turn in `anim.js` stay.

## Standing and jumping

The standing jump is authored; the leap is CMU 127_25 again, its subject's stance calibrated out, its side lean cut to 0.4
and its arm swing to 0.6 (`calibrateJump`). The controller owns horizontal momentum and gravity. A jump from rest
stays in place. From 0.9 m/s, so from a walk as well, it is the leap: the take-off foot follows the gait phase, both feet
land and he runs on over the take-off foot. (Godot still starts the leap at 2.2 m/s.)
The jump track supplies the pose and the lower sole’s clearance above the ballistic arc.

Run `node --test tools/test/balance.test.mjs` for the decoded idle and jump checks. To inspect side views and
measure planted foot drift in Godot, run the following after exporting.

```
godot --path godot --fixed-fps 60 --resolution 450x600 res://scenes/character_test.tscn -- --bot --seq --view=side --only=idle,jump_stand,jump_walk,jump_jog,jump_sprint --out=shots/balance
```

## Running, starts, stops and jumps (13 Dec 2026)

The notes below describe the original capture experiments. The jump measurements and arm adjustments for
CMU 105_39 and 127_25 refer to those earlier clips. See “Posture” and “Standing and jumping” above for the current implementation.

The jog, run, sprint, starts and stops used to come from the legacy bake. Measured against the trials they were cut from:

- **CMU subject 143 was captured at 60 Hz, not the 120 Hz the database lists.** A free-fall fit to the hips in the
  airborne frames of 143_01 gives 40 to 41 m/s2 read at 120 Hz, which is 4 x gravity: the frames are twice as far apart
  as assumed. The legacy sprint, running start and running stop (all subject 143) therefore played at double speed. Every
  other trial used here fits 9 to 12 m/s2. To repeat the check, fit `y = a + bt - gt2/2` to
  the root height over any run of frames where neither sole is within 3.5 cm of the floor.
- The legacy start and stop clips were 30 fps and their root motion disagreed with their own feet by up to 0.97 m.
- The five locomotion clips came from five different people (subjects 139, 35, 39, 16, 143), so the body changed build
  and carriage between paces.

What the game uses now (`recipe.json`; `pnpm mocap:bake` prints the measures):

| Clip | Trial | Measured |
|---|---|---|
| jog | 09_02 | 3.45 m/s, 160 steps/min, 1.29 m steps |
| run | 127_08 | 4.87 m/s, 189 steps/min, 1.54 m steps |
| start_walk | 16_31 | 0 to 1.35 m/s over 2.44 m, hardest 1.5 m/s2 |
| stop_walk | 16_33 | 1.32 m/s to rest over 1.69 m |
| start_run | 127_03 | 0.1 to 4.71 m/s over 4.25 m, hardest 4.5 m/s2 |
| stop_run | 104_56 | 4.71 m/s to rest over 4.39 m in 2.42 s, hardest 3.5 m/s2 |
| jump_stand | 105_39 | gather 0.217 s (from the bottom of the dip), 0.483 s in the air, hips rise 0.29 m, lands 1.34 m ahead |
| jump_run (and mirrored) | 127_25 | gather 0.217 s over 0.57 m, 0.55 s in the air, hips rise 0.37 m, soles up to 0.37 m above the arc |

There is no sprint clip: the fastest steady run that fits the capture volume is 4.87 m/s. Above it the game plays the run
with shorter ground contacts (see "The game's motion").

Things the data needed:

- **Subject 104's feet flip.** In every running swing the ankle's rotation jumps (lfoot rx 6 to 170 degrees), outside the
  joint limits in the subject's own ASF. `repairFeet` (`lib/acclaim.mjs`) bridges a foot across frames more than 25
  degrees outside its limits (at most 48 frames) and clamps the toes to theirs. 104_37 is bad for the whole trial, so the
  jog is CMU 09_02; 104_56 is used for the running stop with the feet bridged.
- **Runners land on the forefoot.** Ankle height never says a runner's foot is down. For clips marked `run` the contacts
  come from the sole (heel and ball within 3.5 cm of the floor and slower than 1.5 m/s), the floor is the lowest the
  sole gets while slow, and the toes are bent to lie on it.
- **The zip of BVH files** (Bruce Hahne's conversions of the same trials) was compared with CMU's ASF/AMC for 104_37,
  105_39 and 69_16: identical joint angles (0.000 degrees, 0.00 mm). The BVH skeleton drops the thorax and wrist lengths,
  so the bake reads CMU's own files, pinned in `lock.json`.

## The game's motion

`godot/scripts/game/locomotion.gd` and `src/game/locomotion.js` (the same rules twice) move the body the way the clips
move, so the animation and the ground agree:

- **Paces** are the clips' own speeds: walk 1.5, jog 3.45 m/s. The sprint is 6.0 m/s, 1.23 x the run clip (a design
  choice; at the old 6.4 m/s on a 4.08 m/s clip the legs could not keep up and he ran sitting on bent knees).
- **Starts and stops** follow the clip's speed at each metre covered, played faster than captured by a design factor
  (`RATE`: walk start 1.6, run start 1.35, walk stop 2.0, run stop 1.5; a clip played k times faster needs k2 the grip).
  A sprint stop is 2.8 m in about 1 s; it was a fixed 11 m/s2 (1.1 g) before.
- **Turning** is limited to 8 m/s2 sideways (0.8 g): 2.3 rad/s at a jog, 1.3 at a sprint. It was 3.6 rad/s at a sprint,
  2.3 g, which no shoe holds.
- **Jumps** use real gravity (9.81 m/s2; it was 22 to 24) and stay in the air as long as the captured jumps did. From a
  stand or a walk it is the two-footed jump, from 2.2 m/s the leap off one foot. The clip supplies the gather, the pose
  in the air and the landing; the game supplies the arc. His collision box is lifted by the clip's `tuck` while his feet
  are drawn up. Both files check their constants against the clips (`Locomotion.check()`, `check()` in the tests).

A consequence: the hips rise 0.29 to 0.37 m, as a person's do, not 0.9 m. Things he could hop over before and cannot now
(the 0.81 m concrete barriers) need a vault; CMU 141_07 ("step up and over") is a candidate and is not in the game yet.

## Arms and trunk (13 Dec 2026)

History: the treatments below (`lib/upper.mjs`) were replaced by `lib/posture.mjs` on 21 Dec 2026.

Three complaints from play: the right arm held out from the body when running, the standing jump's arms thrown straight
overhead, and the running leap's arms flung out sideways with the chest leaning over. All three are in the captures, not
the retarget: the retarget gives each upper arm exactly its CMU humerus's direction (`lib/retarget.mjs`), and measured on
CMU's own joint positions, with no rig involved, CMU 09_02 (the jog) holds its right humerus 15.4 degrees out from the
thorax's vertical and its left 8.7 (the rig: 15.7 and 6.3 in the direction of travel). Most runners are uneven: of seven
CMU runs (09_02, 127_08, 16_36, 16_45, 127_03, 143_01, 104_37), five carry one arm 4 degrees or more wider than the other.
The pipeline has no better trials to choose from without new ones, so the bake corrects the clips (`lib/upper.mjs`,
recipe.json `upper`):

- **carriage** (jog, run, start_run, stop_run). The steady part of each upper arm's angle out from the body, seen from
  behind, is set to 6 degrees (`ARM_CARRIAGE`, DESIGN: the median of the seven runs' fourteen arms) and the swing about
  it is kept; only the upper arm turns, about the forward axis, so the elbow, forearm and wrist are as captured. The
  steady part is the summed frontal projection of the upper arm (a frame where the arm points nearly straight back, as
  the run's does, counts for little), over the cycle for a loop and over a Gaussian of 0.3 s for a start or stop.

  | Clip | Before (L / R, degrees) | After |
  |---|---|---|
  | jog | 6.3 / 15.7 | 6.0 / 6.0 |
  | run | 7.4 / 7.9 | 6.0 / 6.0 |
  | start_run | 6.3 / 1.3 | 5.8 / 6.2 |
  | stop_run | 13.2 / 15.0 | 5.9 / 6.0 |

- **jump** (jump_stand, jump_run and its mirror). First the chest's sideways lean is cut to 0.4 of the capture's
  (`JUMP_BANK_KEEP`, DESIGN), spread over the three spine bones with the hips and legs kept: 127_25 leans 12 to 20 degrees
  to one side for the whole leap where the same subject's run swings within 7; it now leans 8 at most. Then each upper arm
  is eased, smoothly, into a ceiling on how far it is raised from hanging along the trunk that depends on which way it
  points (DESIGN `JUMP_FWD` 60 ahead, `JUMP_BACK` 75 behind, `JUMP_OUT` 22 to the side; each with a knee above what the
  running clips reach that way, so a run-up is untouched), and each forearm pointing out to the side is eased to 45
  degrees raised at most (`JUMP_FORE_SIDE`; a runner's forearm, swinging ahead and up, is not held). The bake stops if
  the treatment would add more than 6 degrees to an arm's turn between two frames.

  | Clip | Upper arm raised at most (L / R) | Furthest out | Forearm out to the side, raised |
  |---|---|---|---|
  | jump_stand | 142 / 135 -> 57 / 53 | 87 -> 31 | 103 -> 61 |
  | jump_run | 65 / 66 -> 60 / 37 | 64 -> 32 | 77 -> 48 |

  (Raised and out are degrees in the chest's frame; "out" includes arms pointing diagonally ahead and out, whose ceiling
  lies between the ahead and side ones. The forearm figure is the highest a forearm pointing within 30 degrees of
  sideways is raised; after the 0.05 s smoothing of its turn it passes the 45 degree ceiling briefly.)

The earlier standing jump started at the bottom of the subject's dip (frame 136, hips 0.76 m) instead of 12 frames before it,
so the gather the game plays is 0.217 s, not 0.317: the capture's countermovement takes most of a second (the hips are
already 10 cm down 80 frames earlier), and the game blends into the clip from his stance in 0.05 s.

Measured in the character test (`--seq`, side, front and rear): the jog's and sprint's arms swing alike at 6 degrees out;
chest bank in the leap 8.0 (jump_jog) and 9.5 (jump_sprint) degrees, from 20.1 and 21.7. Foot slide is unchanged in
every segment but jump_jog, whose worst contact (2.68 cm, from 1.99) is the start from a stand at the beginning of that
segment, not the jump: it moves with whatever the segment before it left (with jump_jog run on its own, 1.40 cm).

In the previous clips the standing jump landed in a deep crouch (knees 92 degrees, hips 0.70 m) and stood up again over
0.7 s, of which the game shows 0.6 s; and the arms come forward on landing to the 60 degree ceiling.
