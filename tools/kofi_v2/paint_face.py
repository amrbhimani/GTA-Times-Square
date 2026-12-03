#!/usr/bin/env python3
"""Paint the detail Kofi's head texture lacks: lip colour, a short beard and moustache (as in the concept art,
concept-art/lead-v2), and darker skin around the eyes. The original texture is one flat brown with only the brows on
it, which reads as a mannequin at the close camera.

Every stroke is placed in 3D on the head, not in texture space: bake_posmap.py gives each texel its point on the
head (rest pose, game frame: Y up, +X his left, +Z forward), and the regions below are defined against landmarks of
the head mesh. Measured landmarks (midline profile of kofi_head, level of detail 0, by ray casting):
  mouth line y 1.560 (the dip between the lips), lips y 1.545 - 1.571, nose tip y 1.585, chin y 1.52 - 1.54;
  eye centres from public/assets/characters/hero/hero.json.
Sizes and colours marked DESIGN are art-direction choices, not measurements.

Input: tools/kofi_v2/src/kofi_head_albedo.jpg (the export's original, kept unchanged) and the position map.
Output: the painted albedo, written to the shipped path. Deterministic (fixed noise seed, fixed JPEG settings).

  python3 -I tools/kofi_v2/paint_face.py tools/kofi_v2/src/kofi_head_albedo.jpg tools/kofi_v2/build/head_posmap.npz \
      public/assets/characters/hero/kofi_head_albedo.jpg
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

# measured landmarks (see above), metres in the game frame
MOUTH_Y = 1.560
LIP_TOP_Y = 1.571
LIP_BOTTOM_Y = 1.545
EYES = np.array([[0.0302, 1.6293, 0.1339], [-0.0302, 1.6293, 0.1339]])

# DESIGN: shapes
LIP_HALF_WIDTH = 0.024     # half the mouth width (an adult male mouth is about 5 cm wide)
LIP_EDGE = 0.003           # soft edge of the lips
BEARD_TOP_MID = 1.581      # the moustache reaches up to the base of the nose (tip at 1.585)
BEARD_TOP_CHEEK = 1.598    # a low cheek line: the beard stays on the jaw, below the cheekbones
BEARD_TOP_SIDE = 1.630     # the sideburns reach up to about eye height just in front of the ears
BEARD_EDGE = 0.007         # soft edge of the beard (a hard edge reads as a painted mask in game)
BEARD_FRONT_OF_EAR = 0.02  # z: the beard stops in front of the ears
EYE_SHADE_R = (0.016, 0.034)  # m from the eye centre: full darkening inside, none outside

# DESIGN: colours (sRGB multipliers / colours, applied to the 8-bit texture)
UPPER_LIP = np.array([0.72, 0.58, 0.60])
LOWER_LIP = np.array([0.82, 0.68, 0.70])
MOUTH_LINE = 0.55
BEARD_RGB = np.array([30.0, 20.0, 15.0])
BEARD_DENSITY = (0.52, 0.34)  # opacity on the chin and moustache, and on the cheeks
MOUTH_INSIDE = 0.45          # the inside of the mouth (surfaces facing back into the head) is darkened
EYE_SHADE = 0.86
NOISE_SEED = 20261202


def smoothstep(e0, e1, x):
    t = np.clip((x - e0) / (e1 - e0), 0.0, 1.0)
    return t * t * (3.0 - 2.0 * t)


def blur3(a):
    out = a.copy()
    for dy in (-1, 0, 1):
        for dx in (-1, 0, 1):
            if dy or dx:
                out += np.roll(np.roll(a, dy, axis=0), dx, axis=1)
    return out / 9.0


def main(src: Path, posmap: Path, out: Path) -> None:
    img = np.asarray(Image.open(src).convert("RGB")).astype(np.float32)
    d = np.load(posmap)
    pos, nrm, filled = d["pos"], d["nrm"], d["filled"]
    if pos.shape[:2] != img.shape[:2]:
        sys.exit(f"paint_face: position map {pos.shape[:2]} does not match the texture {img.shape[:2]}; "
                 "re-run bake_posmap.py at the texture's size")
    x, y, z = pos[..., 0], pos[..., 1], pos[..., 2]
    ax = np.abs(x)
    on = filled & (z > -0.2)  # every texel that is on the head (the padding included)

    # lips: an ellipse on the front of the face, split at the mouth line
    lip_cy = 0.5 * (LIP_TOP_Y + LIP_BOTTOM_Y)
    lip_ry = 0.5 * (LIP_TOP_Y - LIP_BOTTOM_Y)
    r = np.sqrt((x / LIP_HALF_WIDTH) ** 2 + ((y - lip_cy) / lip_ry) ** 2)
    mouth = (1.0 - smoothstep(1.0 - LIP_EDGE / lip_ry, 1.0 + LIP_EDGE / lip_ry, r)) * smoothstep(0.12, 0.14, z) * on
    # the lips face forward; the folded surfaces facing back are the inside of the mouth
    lips = mouth * smoothstep(0.1, 0.35, nrm[..., 2])
    inside = mouth * (1.0 - smoothstep(-0.1, 0.1, nrm[..., 2]))
    lip_tint = np.where((y > MOUTH_Y)[..., None], UPPER_LIP, LOWER_LIP)
    line = (1.0 - smoothstep(0.0006, 0.0016, np.abs(y - MOUTH_Y))) * mouth

    # beard: below a line that rises from under the nose to the sideburns, in front of the ears, not on the lips
    top = (BEARD_TOP_MID + (BEARD_TOP_CHEEK - BEARD_TOP_MID) * smoothstep(0.025, 0.06, ax)
           + (BEARD_TOP_SIDE - BEARD_TOP_CHEEK) * smoothstep(0.065, 0.08, ax))
    beard = (1.0 - smoothstep(top - BEARD_EDGE, top + BEARD_EDGE, y))
    beard *= smoothstep(BEARD_FRONT_OF_EAR - 0.01, BEARD_FRONT_OF_EAR + 0.01, z)
    beard *= (1.0 - lips) * (1.0 - inside)  # not on the lips or inside the mouth
    beard *= on
    density = BEARD_DENSITY[0] + (BEARD_DENSITY[1] - BEARD_DENSITY[0]) * smoothstep(0.03, 0.06, ax)
    rng = np.random.default_rng(NOISE_SEED)
    grain = blur3(rng.random(beard.shape, dtype=np.float32))  # short hairs: fine, slightly clumped speckle
    grain = np.clip(0.5 + (grain - 0.5) * 3.0, 0.0, 1.0)
    beard_a = np.clip(beard * density * (0.55 + 0.6 * grain), 0.0, 1.0)

    # darker skin around the eyes
    de = np.min(np.stack([np.linalg.norm(pos - e, axis=-1) for e in EYES]), axis=0)
    eye_shade = 1.0 - (1.0 - EYE_SHADE) * (1.0 - smoothstep(EYE_SHADE_R[0], EYE_SHADE_R[1], de)) * on

    out_img = img * eye_shade[..., None]
    out_img = out_img * (1.0 - lips[..., None] + lips[..., None] * lip_tint)
    out_img = out_img * (1.0 - line[..., None] * (1.0 - MOUTH_LINE))
    out_img = out_img * (1.0 - inside[..., None] * (1.0 - MOUTH_INSIDE))
    out_img = out_img * (1.0 - beard_a[..., None]) + BEARD_RGB * beard_a[..., None]

    out.parent.mkdir(parents=True, exist_ok=True)
    Image.fromarray(np.clip(np.round(out_img), 0, 255).astype(np.uint8)).save(out, quality=92, subsampling=0, optimize=True)
    print(f"paint_face: {out}: lips {int((lips > 0.5).sum())} texels, beard {int((beard > 0.5).sum())}, "
          f"eye shading {int((eye_shade < 0.99).sum())}")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]))
