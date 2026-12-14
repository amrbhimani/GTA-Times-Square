# Kofi v2 tools

The lead's hero model (`public/assets/characters/hero/`): his face paint, and his outfit, fitted to his rig. The
original hero export (`kofi.glb` and its textures, MakeHuman base mesh through MPFB, CC0) comes from a generator that
is not in this repository; these scripts take it as input (`src/kofi_base.*`) and are deterministic (same inputs,
same bytes).

| Script | Runs in | Reads | Writes |
|---|---|---|---|
| `bake_posmap.py` | Blender | `src/kofi_base.glb` | `build/head_posmap.npz`: the 3D point of every head-texture texel |
| `paint_face.py` | Python 3 (numpy, Pillow) | `src/kofi_head_albedo.jpg` (the export's original, kept unchanged), `build/head_posmap.npz` | `public/assets/characters/hero/kofi_head_albedo.jpg`: lips, short beard and moustache, shade around the eyes |
| `prep_views.py` | Python 3 | the concept turnaround (`concept-art/lead-v2/02_turnaround.png`) | single front / three-quarter / side / back views for image-to-3D |
| `project_views.py` | Blender | `src/hunyuan21_shape.glb`, the views | `build/hy_uv.glb` (the shape reduced to 40k triangles and unwrapped), `build/hy_albedo.png` (the front, back and side views projected onto it), `build/hy_align_*.png` (placement checks) |
| `material_ids.py` | Blender | `build/hy_uv.glb`, `build/hy_albedo.png` | `build/hy_matid.npy` (the material of every texel: denim, leather, tee, boots), `build/hy_skin.npy` (the texels the drawing shows as skin), `build/hy_materials.png` (review) |
| `fit_rig.py` | Blender | `src/kofi_base.glb`, `src/kofi_base.json`, `build/hy_uv.glb`, `build/hy_skin.npy` | `build/kofi.glb`: the outfit fitted to Kofi's rig with his own head, hands, hair and eyes. Joints are found on the shape (forearms through the middles of the sleeves' own sections, shoulders and the base of the neck measured against kofi_base's jacket), the shape is skinned and posed onto the rig's rest pose, brought to the build (shoulders and hips), its shoulders re-skinned (see below), cut at the hands and neck; Kofi's body is cut to his hands, the neck opening is fitted and a neck is built from his head into it. `build/hero.json` (the game's record of the model: triangle counts per part and level of detail, file size), `build/fit_report.json`, `build/fit_joints.png` (review) |
| `cloth_maps.py` | Python 3 (numpy, Pillow) | `build/hy_albedo.png`, `build/hy_matid.npy` | `build/kofi_cloth_{albedo,normal,orm}.jpg`: per-material colour with the drawing's painted light taken out, roughness and a leather mask (normal flat for now) |

### What the fit guarantees (`fit_rig.py`)

The rig's joints are never moved: the outfit is fitted to them. The shape is near symmetric (90 % of its vertices lie
within 1.2 cm of the mirror image of another), so the joints found on its two arms must mirror each other within 3 cm
(`ARM_MIRROR_TOL`), and each arm keeps its own so that posing takes each sleeve onto the rig round its own bones. The
forearm line goes through the middles of the sleeve's closed loops in horizontal sections, from 4 cm above the wrist
(the cuff) to where the sleeve joins the body; it used to be fitted to the vertex means of a 12 cm stretch over the
cuff, which put the elbows 4-5 cm behind the sleeve and 2.7 cm apart from side to side, so the posed arms came out
asymmetric and off their bones.

Skinning: Blender's automatic weights are taken in the shape's A pose, where its upper arm is joined to its body down
to the elbow; they bound the top of the shoulder 57 % to the upper arm and the chest 15-40 % to it, so a raised arm
lifted the shoulder into a hump and dragged the chest. `arm_weights` sets each arm's share again, in the rest pose,
from the top of the shoulder to the wrist: a share along the arm (`SHOULDER_RAMP`: under a tenth on the top of the
shoulder, which follows the clavicle like a yoke, rising to full a little past the middle of the upper arm) times a
share across from the body to the sleeve by distance over the surface (`ARM_CORE_U`, `BODY_CORE_U`: the body more than
12 cm inside the bones' line carries nothing on the arm). The arm's own bones and the trunk's keep their automatic
split of their shares. Each vertex carries up to four normalized weights. The jacket’s broad front and back panels
also act as anchors for the distance calculation. This keeps the ribcage with the torso as the sleeves lift.
`tools/test/balance.test.mjs` measures how far the back panels move relative to the ribs during guard and
both punches at every detail level.

`fit_checks` measures every level of detail in the rest pose and the stage fails unless: the upper sleeves' outer reach
agrees left to right within 6 mm and the forearm sleeves' widths within 15 mm (the shape's own left forearm is 5-8 mm
wider); every arm bone lies within 1.2 cm of its sleeve's middle in x and front to back (forearm: the sleeve's own
loop; upper arm, below the deltoid: the half of the section outside the bone); the top of the shoulder (more than 3 cm
above the joint) averages at most 15 % on the arm and the body beside the arm at most 10 %. The numbers are in
`build/fit_report.json` (`checks`, `shoulder_weights`, `arm_mirror_m`).

`src/hunyuan21_shape.glb` is the outfit's shape: Tencent Hunyuan3D 2.1 from `kofi_front.png`, untextured (its
settings and licence are in `src/hunyuan21_shape.json`; the licence does not cover the EU, the UK or South Korea; see
CREDITS.md). `src/kofi_base.glb` (md5 `8321f371cfef09519a6200ada37ba58d`) and `src/kofi_base.json`
(md5 `c75d2f6e4903c513b836b7a3fe3379ed`) are the original hero export and its record, kept as the fitting input so
the fit never reads its own output. The cloth exports its sleeve mask in COLOR_0.r at all three detail levels.
The web and Godot materials use this with the unposed coordinates for the short sleeves and the shirt hem.
The hem shares hip and thigh weights, and the upper back follows spine2. `src/kofi_base_maps/` keeps the original export's cloth and jacket textures, which
the shipped outfit replaced.

```bash
blender -b --factory-startup --python tools/kofi_v2/project_views.py -- tools/kofi_v2/src/hunyuan21_shape.glb ../concept-art/lead-v2/views tools/kofi_v2/build
blender -b --factory-startup --python tools/kofi_v2/material_ids.py -- tools/kofi_v2/build/hy_uv.glb tools/kofi_v2/build/hy_albedo.png tools/kofi_v2/build
blender -b --factory-startup --python tools/kofi_v2/fit_rig.py -- tools/kofi_v2/src/kofi_base.glb tools/kofi_v2/src/kofi_base.json tools/kofi_v2/build/hy_uv.glb tools/kofi_v2/build/hy_skin.npy tools/kofi_v2/build
python3 -I tools/kofi_v2/cloth_maps.py tools/kofi_v2/build/hy_albedo.png tools/kofi_v2/build/hy_matid.npy tools/kofi_v2/build
```

Ship a rebuilt outfit into the game (the web build reads `public/assets`; `pnpm godot:assets` copies it into the
Godot project, which then re-imports it):

```bash
cp tools/kofi_v2/build/kofi.glb tools/kofi_v2/build/hero.json tools/kofi_v2/build/kofi_cloth_*.jpg public/assets/characters/hero/
pnpm godot:assets
(cd godot && godot --headless --path . --import)
```

Copy into `public/assets`, not straight into `godot/assets`: `pnpm godot:assets` and `pnpm godot:export` (which
copies `public/assets/characters` with the mocap clips) put `public/assets` back over the Godot copy.

Rebuild the face (then `pnpm godot:assets` to copy it into the Godot project):

```bash
blender -b --factory-startup --python tools/kofi_v2/bake_posmap.py -- tools/kofi_v2/src/kofi_base.glb kofi_head 2048 tools/kofi_v2/build/head_posmap.npz
python3 -I tools/kofi_v2/paint_face.py tools/kofi_v2/src/kofi_head_albedo.jpg tools/kofi_v2/build/head_posmap.npz public/assets/characters/hero/kofi_head_albedo.jpg
```

If the hero export is regenerated, replace `src/kofi_base.*` and `src/kofi_head_albedo.jpg` with the new export's
files and re-run everything: the fit measures the shoulders and neck against its jacket, and the face paint depends on
its head UV layout.
