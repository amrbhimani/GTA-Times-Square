"""Label every face of the textured shape (build/hy_uv.glb) with the material it is made of, so the outfit's maps can be
rebuilt from clean colours (cloth_maps.py) instead of the drawing's painted light.

The projected albedo (build/hy_albedo.png) carries the concept drawing's shading: highlights painted on the leather's
creases, the knit pattern of the tee, shadows between the legs. Lit again by the game, that reads as grey, crumpled
plastic. The materials themselves are easy to tell apart in it (measured on the 2026-12-02 build, 0-255 sRGB):

  denim    blue over red, median +6 to +11 in every height band from the boots to the hips
  leather  neutral to warm, blue minus red -1 to -3 on the torso and arms
  tee      the light neutral strip down the front, luminance ~90 against the leather's ~40
  boots    strongly warm (red minus blue > 40) at the feet; skin (hands, face) is as warm higher up

Stages:
  1. each face's colour: the median of SAMPLES points on it, read from the albedo
  2. first label by the rules above (thresholds below), with the face's height on the shape and, for the tee, the way
     it faces
  3. smoothing: SMOOTH_PASSES majority votes over each face and its edge neighbours (a highlight on the leather or a
     shadow on the tee flips single faces, not regions)
  4. small regions: every connected region of one label under MIN_REGION of the faces takes the label most common
     around its edge, smallest first (painted highlights on the jeans, shadows on the tee, the grey spine on the back)
  5. skin: the shape's hands and face are replaced by Kofi's own when it is fitted (fit_rig.py); what is left of them
     (the cuffs) takes the label of the nearest non-skin face, spreading out from the skin's edge

Outputs (deterministic: fixed sample points, ordered traversal, no randomness):
  <out_dir>/hy_matid.npy        uint8 TEX x TEX, the material index of every texel (top row first; NONE outside the
                                UV islands), MATERIALS order
  <out_dir>/hy_skin.npy         bool TEX x TEX: the texels the drawing shows as skin (after stage 4, before stage 5);
                                fit_rig.py cuts the shape's neck there, so Kofi's own neck shows down to the collar
  <out_dir>/hy_materials.png    review: the labels seen from the front and the back

  blender -b --factory-startup --python tools/kofi_v2/material_ids.py -- tools/kofi_v2/build/hy_uv.glb \
      tools/kofi_v2/build/hy_albedo.png tools/kofi_v2/build
"""
import os
import sys
from collections import deque

import bmesh
import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from uvraster import raster  # noqa: E402

MATERIALS = ("leather", "tee", "denim", "boot", "skin")   # index order of hy_matid.npy (cloth_maps.py reads it)
LEATHER, TEE, DENIM, BOOT, SKIN = range(len(MATERIALS))
NONE = 255
TEX = 2048                 # as project_views.py
# barycentric sample points per face (the centre and six around it)
SAMPLES = np.array([[1 / 3, 1 / 3, 1 / 3], [.6, .2, .2], [.2, .6, .2], [.2, .2, .6],
                    [.45, .45, .1], [.45, .1, .45], [.1, .45, .45]])
WARM = 30                  # red minus blue (sRGB 0-255) above which a face is boot or skin (boots and skin: > 40;
                           # leather highlights, the warmest of the rest: ~20)
BOOT_TOP = 0.12            # height on the shape (0 soles, 1 top of the head) below which warm is boot: the boots end
                           # at ~0.10 (the warm share falls from 0.32 in the 0.05-0.10 band to 0 above 0.10)
DENIM_BLUE = 3             # blue minus red above which a face is denim (denim +6 to +11, leather -1 to -3)
DENIM_TOP = 0.62           # denim only below this height (the jeans' waist is at ~0.53; above, blue casts are shadow)
TEE_LUM = 62               # mean of R, G, B above which a neutral face is the tee (tee ~90, leather ~40 and its
TEE_CHROMA = 22            # highlights warm); max minus min channel below this is neutral
TEE_BAND = (0.40, 0.90)    # the tee is only on the torso,
TEE_FACING = 0.3           # and only where the face looks forward (normal toward the front, -Y, above this): the open
                           # jacket shows it down the chest; light faces on the back and the shoulder tops are highlights
LEATHER_LOW = 0.45         # no leather below this height: the jacket's hem is at ~0.53 and the hands (cut) reach ~0.43;
                           # dark faces lower down are shadows on the jeans (or the boots, below BOOT_TOP)
SMOOTH_PASSES = 3
WELD = 1e-6               # shape units: as fit_rig.py
MIN_REGION = 0.012         # DESIGN: fraction of the faces (~480 of 40k); each boot is ~1000, the tee's front ~2500


def fail(msg):
    print(f"material_ids: {msg}", file=sys.stderr)
    sys.exit(1)


def load_srgb255(path):
    img = bpy.data.images.load(path)
    w, h = img.size
    a = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(a)
    bpy.data.images.remove(img)
    return a.reshape(h, w, 4)[::-1, :, :3] * 255.0   # top row first; the stored (sRGB) values, as project_views wrote


def first_labels(col, h, front):
    lum = col.mean(axis=1)
    warm = col[:, 0] - col[:, 2]
    chroma = col.max(axis=1) - col.min(axis=1)
    lab = np.full(len(col), LEATHER, dtype=np.int64)
    lab[(col[:, 2] - col[:, 0] > DENIM_BLUE) & (h < DENIM_TOP)] = DENIM
    lab[(lum > TEE_LUM) & (chroma < TEE_CHROMA) & (h > TEE_BAND[0]) & (h < TEE_BAND[1]) & (front > TEE_FACING)] = TEE
    low = (lab == LEATHER) & (h < LEATHER_LOW)
    lab[low] = np.where(h[low] < BOOT_TOP, BOOT, DENIM)
    lab[(warm > WARM) & (h < BOOT_TOP)] = BOOT
    lab[(warm > WARM) & (h >= BOOT_TOP)] = SKIN
    return lab


def smooth(lab, nbrs):
    for _ in range(SMOOTH_PASSES):
        new = lab.copy()
        for i, nb in enumerate(nbrs):
            votes = np.bincount(lab[[i] + nb], minlength=len(MATERIALS))
            if votes.max() > votes[lab[i]]:
                new[i] = int(np.argmax(votes))   # (ties keep the face's own label; argmax takes the lowest index)
        lab = new
    return lab


def regions(lab, nbrs):
    """Connected regions of one label: (label per region, list of faces per region), in order of their first face."""
    reg = np.full(len(lab), -1, dtype=np.int64)
    out = []
    for s in range(len(lab)):
        if reg[s] >= 0:
            continue
        reg[s] = len(out)
        faces, q = [s], deque([s])
        while q:
            f = q.popleft()
            for g in nbrs[f]:
                if reg[g] < 0 and lab[g] == lab[s]:
                    reg[g] = reg[s]
                    faces.append(g)
                    q.append(g)
        out.append(faces)
    return reg, out


def merge_small(lab, nbrs):
    """Loose pieces of the shape (no neighbours outside themselves) keep their label; fit_rig.py drops the small ones."""
    lim = MIN_REGION * len(lab)
    merged = 0
    loose = set()
    while True:
        reg, faces = regions(lab, nbrs)
        small = [r for r in range(len(faces)) if len(faces[r]) < lim and faces[r][0] not in loose]
        if not small:
            return lab, merged
        r = min(small, key=lambda r: (len(faces[r]), r))
        around = np.zeros(len(MATERIALS), dtype=np.int64)
        for f in faces[r]:
            for g in nbrs[f]:
                if reg[g] != r:
                    around[lab[g]] += 1
        if around.sum() == 0:
            loose.add(faces[r][0])
            continue
        lab[faces[r]] = int(np.argmax(around))
        merged += 1


def spread_over_skin(lab, nbrs):
    """Skin faces take the label of the nearest non-skin face (breadth first from the skin's edge, in face order)."""
    q = deque(i for i in range(len(lab)) if lab[i] != SKIN and any(lab[g] == SKIN for g in nbrs[i]))
    while q:
        f = q.popleft()
        for g in nbrs[f]:
            if lab[g] == SKIN:
                lab[g] = lab[f]
                q.append(g)
    return lab   # (skin left on loose pieces: fit_rig.py drops those with the hands and head, or as small islands)


def review(P, lab, path):
    """Front and back views of the face centres, coloured by label (far faces drawn first)."""
    pal = np.array([[0.05, 0.04, 0.04], [0.75, 0.75, 0.75], [0.10, 0.18, 0.55], [0.85, 0.55, 0.20], [1, 0, 1]])
    S = 1000
    img = np.full((S, 2 * S, 3), 0.3, dtype=np.float32)
    lo, hi = P.min(axis=0), P.max(axis=0)
    s = 0.94 * S / (hi[2] - lo[2])
    cx = 0.5 * (lo[0] + hi[0])
    for k, sign in enumerate((1.0, -1.0)):              # front: camera on -Y looking +Y; back: the mirror
        order = np.argsort(sign * P[:, 1], kind="stable")[::-1]
        for i in order:
            x = int(k * S + S / 2 + sign * (P[i, 0] - cx) * s)
            y = int(0.97 * S - (P[i, 2] - lo[2]) * s)
            img[max(y - 3, 0):y + 4, max(x - 3, 0):x + 4] = pal[lab[i]]   # (big enough to hide the far side)
    out = bpy.data.images.new(os.path.basename(path), 2 * S, S, alpha=False)
    px = np.ones((S, 2 * S, 4), dtype=np.float32)
    px[..., :3] = img[::-1]
    out.pixels.foreach_set(px.ravel())
    out.filepath_raw = path
    out.file_format = "PNG"
    out.save()


def main():
    args = sys.argv[sys.argv.index("--") + 1:]
    if len(args) != 3:
        fail("usage: blender -b --python material_ids.py -- <hy_uv.glb> <hy_albedo.png> <out dir>")
    glb, albedo, out_dir = args
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=glb)
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    if len(meshes) != 1:
        fail(f"expected one mesh in {glb}, found {len(meshes)}")
    bm = bmesh.new()
    bm.from_mesh(meshes[0].data)
    bm.transform(meshes[0].matrix_world)
    # the glTF import splits vertices along UV seams; weld them (as fit_rig.py does) so neighbours cross the seams
    bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=WELD)
    bm.faces.ensure_lookup_table()
    uvl = bm.loops.layers.uv.active
    if uvl is None or any(len(f.loops) != 3 for f in bm.faces):
        fail(f"{glb} must be the triangulated, unwrapped shape project_views.py writes")
    img = load_srgb255(albedo)
    if img.shape[:2] != (TEX, TEX):
        fail(f"{albedo} is {img.shape[1]}x{img.shape[0]}, expected {TEX}")

    UV = np.array([[(l[uvl].uv.x * TEX, (1.0 - l[uvl].uv.y) * TEX) for l in f.loops] for f in bm.faces])
    P = np.array([np.mean([tuple(v.co) for v in f.verts], axis=0) for f in bm.faces])
    bm.normal_update()
    front = -np.array([f.normal.y for f in bm.faces])
    nbrs = [sorted({g.index for e in f.edges for g in e.link_faces if g.index != f.index}) for f in bm.faces]

    # 1-2. colour and first label
    pts = np.einsum("sk,fkd->fsd", SAMPLES, UV)
    xi = np.clip(pts[..., 0].astype(int), 0, TEX - 1)
    yi = np.clip(pts[..., 1].astype(int), 0, TEX - 1)
    col = np.median(img[yi, xi], axis=1)
    z0, z1 = P[:, 2].min(), P[:, 2].max()
    lab = first_labels(col, (P[:, 2] - z0) / (z1 - z0), front)
    first = np.bincount(lab, minlength=len(MATERIALS))
    # 3-5
    lab = smooth(lab, nbrs)
    lab, merged = merge_small(lab, nbrs)
    drawn_skin = lab == SKIN
    lab = spread_over_skin(lab, nbrs)
    counts = np.bincount(lab, minlength=len(MATERIALS))
    print("material_ids: first " + ", ".join(f"{m} {n}" for m, n in zip(MATERIALS, first)))
    print(f"material_ids: {merged} small regions merged; final " + ", ".join(f"{m} {n}" for m, n in zip(MATERIALS, counts)))
    for m in (LEATHER, TEE, DENIM, BOOT):
        if counts[m] == 0:
            fail(f"no {MATERIALS[m]} faces: the thresholds no longer fit this albedo")

    # texels: the label of the face that covers them
    fid, cover = raster(UV, np.repeat(np.arange(len(lab), dtype=np.float64)[:, None, None], 3, axis=1), (TEX, TEX))
    ids = np.full((TEX, TEX), NONE, dtype=np.uint8)
    ids[cover] = lab[np.rint(fid[cover, 0]).astype(np.int64)]
    np.save(os.path.join(out_dir, "hy_matid.npy"), ids)
    skin = np.zeros((TEX, TEX), dtype=bool)
    skin[cover] = drawn_skin[np.rint(fid[cover, 0]).astype(np.int64)]
    np.save(os.path.join(out_dir, "hy_skin.npy"), skin)
    review(P, lab, os.path.join(out_dir, "hy_materials.png"))
    print(f"material_ids: wrote hy_matid.npy ({int(cover.sum())} texels), hy_skin.npy ({int(skin.sum())}) and "
          "hy_materials.png")


main()
