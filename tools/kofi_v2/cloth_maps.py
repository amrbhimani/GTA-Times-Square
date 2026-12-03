#!/usr/bin/env python3
"""The new outfit's textures, under the names the cloth shader reads (ch_hero_cloth.gdshader via character.gd), rebuilt
per material from the projected albedo (project_views.py) and the material labels (material_ids.py):

  kofi_cloth_albedo.jpg  each material's own colour (the median of its texels in the projection) times the projection's
                         small detail (seams, zips, stitching, wear), with the drawing's painted light taken out:
                         a texel's luminance over the blurred luminance of its material around it (DELIGHT_SIGMA)
                         keeps what is smaller than a few centimetres and drops the broad shading; DETAIL keeps that
                         much of it per material (the drawing's knit pattern on the tee read as lace, so little there)
  kofi_cloth_normal.jpg  flat, until the normal map is baked from the full-detail shape
  kofi_cloth_orm.jpg     R occlusion (none yet), G roughness per material (ROUGHNESS), B leather: the shader gives
                         leather its thin clear coat and no cloth sheen there (the old outfit's maps have B = 0)

Why: lit again by the game, the drawing's highlights on the leather's creases and its shadows read as grey, crumpled
plastic (the jacket came out ~60 luminance in the game against ~40 in the drawing, and orange-streaked).

Deterministic (fixed blur, fixed JPEG settings, as paint_face.py).

  python3 -I tools/kofi_v2/cloth_maps.py tools/kofi_v2/build/hy_albedo.png tools/kofi_v2/build/hy_matid.npy \
      tools/kofi_v2/build
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image
from scipy import ndimage

MATERIALS = ("leather", "tee", "denim", "boot", "skin")   # as material_ids.py (the index order of hy_matid.npy)
NONE = 255
DELIGHT_SIGMA = 12.0     # DESIGN: texels (~3 cm on the jacket's back, 2048 px across the whole outfit)
DETAIL = {"leather": 0.55, "tee": 0.2, "denim": 0.7, "boot": 0.6}           # DESIGN
DETAIL_RANGE = (0.55, 1.6)                                                   # DESIGN: no texel darker or brighter
ROUGHNESS = {"leather": 0.62, "tee": 0.92, "denim": 0.85, "boot": 0.8}      # DESIGN: worn, matte black leather (at
                                                                             # 0.45 under a coat it caught street light
                                                                             # like satin: highlights 2.2x its middle
                                                                             # tone at night), matte knit, denim, nubuck
LUMA = np.array([0.2126, 0.7152, 0.0722])
JPEG = dict(quality=92, subsampling=0, optimize=True)


def to_linear(s):
    return np.where(s <= 0.04045, s / 12.92, ((s + 0.055) / 1.055) ** 2.4)


def to_srgb(x):
    x = np.clip(x, 0.0, 1.0)
    return np.where(x <= 0.0031308, x * 12.92, 1.055 * np.power(x, 1 / 2.4) - 0.055)


def main(albedo: Path, ids_path: Path, out: Path) -> None:
    out.mkdir(parents=True, exist_ok=True)
    lin = to_linear(np.asarray(Image.open(albedo).convert("RGB"), dtype=np.float64) / 255.0)
    ids = np.load(ids_path)
    if ids.shape != lin.shape[:2]:
        sys.exit(f"cloth_maps: {ids_path} is {ids.shape}, the albedo {lin.shape[:2]}: re-run material_ids.py")
    if (ids == MATERIALS.index("skin")).any():
        print("cloth_maps: skin texels on loose pieces (fit_rig.py drops them); treated as leather")
        ids = np.where(ids == MATERIALS.index("skin"), MATERIALS.index("leather"), ids)
    # texels outside the islands take the nearest island texel's material (the padding, and mip levels); colours and
    # the blurred light are measured on the islands only (outside them the projection is black)
    on = ids != NONE
    _, (iy, ix) = ndimage.distance_transform_edt(~on, return_indices=True)
    ids = ids[iy, ix]

    lum = lin @ LUMA
    alb = np.zeros_like(lin)
    rough = np.zeros(ids.shape)
    leather = np.zeros(ids.shape)
    for name in DETAIL:
        m = ids == MATERIALS.index(name)
        if not m.any():
            sys.exit(f"cloth_maps: no {name} texels in {ids_path}")
        base = np.median(lin[m & on], axis=0)
        mf = (m & on).astype(np.float64)
        low = ndimage.gaussian_filter(lum * mf, DELIGHT_SIGMA) / np.maximum(ndimage.gaussian_filter(mf, DELIGHT_SIGMA), 1e-6)
        d = np.clip(1.0 + DETAIL[name] * (lum / np.maximum(low, 1e-4) - 1.0), *DETAIL_RANGE)
        alb[m] = base * d[m, None]
        rough[m] = ROUGHNESS[name]
        leather[m] = 1.0 if name == "leather" else 0.0
        srgb = np.round(to_srgb(base) * 255).astype(int)
        print(f"cloth_maps: {name:8s} {int((m & on).sum()):8d} texels, colour (sRGB) {tuple(int(c) for c in srgb)}, "
              f"roughness {ROUGHNESS[name]}")

    Image.fromarray(np.round(to_srgb(alb) * 255).astype(np.uint8)).save(out / "kofi_cloth_albedo.jpg", **JPEG)
    Image.new("RGB", (8, 8), (128, 128, 255)).save(out / "kofi_cloth_normal.jpg", **JPEG)
    orm = np.stack([np.ones(ids.shape), rough, leather], axis=-1)
    Image.fromarray(np.round(orm * 255).astype(np.uint8)).save(out / "kofi_cloth_orm.jpg", **JPEG)
    print(f"cloth_maps: wrote the kofi_cloth albedo, normal and ORM maps to {out}")


if __name__ == "__main__":
    if len(sys.argv) != 4:
        sys.exit(__doc__)
    main(Path(sys.argv[1]), Path(sys.argv[2]), Path(sys.argv[3]))
