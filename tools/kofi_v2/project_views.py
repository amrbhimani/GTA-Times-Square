"""Texture the Hunyuan3D 2.1 shape of Kofi (src/hunyuan21_shape.glb, untextured) by projecting the concept views onto it.

Stages, in one Blender run:
  1. prepare: join the shape's meshes, reduce it to TARGET_FACES triangles (collapse decimation), unwrap it (Smart UV
     Project with fixed settings). The full-detail shape is kept for the normal-map bake later.
  2. place each view: an orthographic camera looks at the shape from the front, back, his left and his right. The figure
     in each picture (pixels away from the backdrop grey) is matched to the shape's silhouette from that camera by height
     and horizontal centre. (A search over scale and offset for the best overlap moved it by under 0.5% and 6 px: the
     silhouettes differ, about 12%, because the shape is a little fuller than the drawing, not because it is misplaced.)
     His right side has no picture: it is the left side's picture mirrored.
  3. project: every texel of the texture gets its 3D point and normal (rasterised in UV space). For each view the texel
     takes that picture's colour where it is visible from the camera (an orthographic depth buffer of the shape) and
     faces it and lands on the figure (not the backdrop), weighted by how squarely it faces it (the front, which the shape
     was made from, counts FRONT_WEIGHT times). Texels no camera sees (under the arms, the soles, the top of the head)
     take the best-facing view that lands on the figure, unless another part of the body hides them from it by more
     than OCCLUDER_GAP (a crease is fine; a hand in front of the thigh would paint the thigh skin-coloured), and failing
     that their neighbours' colour; texels outside the UV islands are padded from their neighbours.

Frames: Blender's (Z up, front -Y, +X his left), the shape as imported. Output (deterministic: fixed decimation, unwrap
and sampling, no randomness):
  <out_dir>/hy_uv.glb          the reduced, unwrapped shape
  <out_dir>/hy_albedo.png      its albedo (TEX x TEX)
  <out_dir>/hy_align_<view>.png  the shape's silhouette (red) over each picture, to check the placement

  blender -b --factory-startup --python tools/kofi_v2/project_views.py -- \
      tools/kofi_v2/src/hunyuan21_shape.glb ../concept-art/lead-v2/views tools/kofi_v2/build
"""
import os
import sys

import bmesh
import bpy
import numpy as np

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from uvraster import raster  # noqa: E402

TARGET_FACES = 40000   # DESIGN: the outfit's level-of-detail 0 budget is set when it is fitted; this is a working mesh
TEX = 2048
UV_ANGLE = 66.0        # Smart UV Project angle limit, degrees (Blender's default)
UV_MARGIN = 0.003
BG_TOL = 28            # as prep_views.py: colour distance from the backdrop above which a pixel is figure
FRONT_WEIGHT = 1.5     # DESIGN: the shape was generated from the front picture, so it fits it best
FACING_POWER = 4       # DESIGN: weight = facing^this: the view a surface faces most squarely dominates (blending two
                       # pictures that do not line up exactly doubles the detail; 2 left a visible double face)
FIG_ERODE = 3          # picture pixels: a texel samples a picture only this far inside its figure (the shape is a
                       # little fuller than the drawing, and its rim would otherwise take the backdrop grey)
DEPTH_EPS = 0.012      # shape units (the shape is ~2 tall): a texel this close to the nearest surface is visible
OCCLUDER_GAP = 0.03    # shape units (2.6 cm on Kofi): see stage 3
PAD = 8                # texels of padding around UV islands

# view: (direction toward the camera, screen-right axis, picture file, mirrored)
VIEWS = {
    "front": ((0, -1, 0), (1, 0, 0), "kofi_front.png", False),
    "back": ((0, 1, 0), (-1, 0, 0), "kofi_back.png", False),
    "left": ((1, 0, 0), (0, 1, 0), "kofi_side_right.png", False),    # (the picture shows his left side)
    "right": ((-1, 0, 0), (0, -1, 0), "kofi_side_right.png", True),
}


def fail(msg):
    print(f"project_views: {msg}", file=sys.stderr)
    sys.exit(1)


def load_rgb(path):
    img = bpy.data.images.load(path)
    w, h = img.size
    a = np.array(img.pixels[:], dtype=np.float32).reshape(h, w, 4)[::-1, :, :3]   # top row first
    bpy.data.images.remove(img)
    return a   # (Blender gives these in linear light; they are written back the same way, so it round-trips)


def figure_box(rgb):
    bg = np.concatenate([rgb[:24, :24].reshape(-1, 3), rgb[:24, -24:].reshape(-1, 3)]).mean(axis=0)
    # compare in sRGB 0-255 like prep_views.py
    srgb = lambda x: np.where(x <= 0.0031308, 12.92 * x, 1.055 * np.power(np.clip(x, 0, None), 1 / 2.4) - 0.055) * 255.0
    fg = np.linalg.norm(srgb(rgb) - srgb(bg), axis=2) > BG_TOL
    rows = np.where(fg.sum(axis=1) >= 2)[0]
    cols = np.where(fg.sum(axis=0) >= 6)[0]
    if len(rows) == 0 or len(cols) == 0:
        fail("no figure found in a view")
    return fg, rows[0], rows[-1] + 1, cols[0], cols[-1] + 1


def main():
    args = sys.argv[sys.argv.index("--") + 1:]
    if len(args) != 3:
        fail("usage: blender -b --python project_views.py -- <shape.glb> <views dir> <out dir>")
    glb, views_dir, out_dir = args
    os.makedirs(out_dir, exist_ok=True)

    # ---- 1. prepare
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=glb)
    meshes = [o for o in bpy.data.objects if o.type == "MESH"]
    if not meshes:
        fail(f"no mesh in {glb}")
    bpy.ops.object.select_all(action="DESELECT")
    for o in meshes:
        o.select_set(True)
    bpy.context.view_layer.objects.active = meshes[0]
    if len(meshes) > 1:
        bpy.ops.object.join()
    ob = bpy.context.view_layer.objects.active
    bpy.ops.object.transform_apply(location=True, rotation=True, scale=True)
    ob.name = "kofi_hy"
    n0 = len(ob.data.polygons)
    mod = ob.modifiers.new("dec", "DECIMATE")
    mod.ratio = min(1.0, TARGET_FACES / max(1, n0))
    bpy.ops.object.modifier_apply(modifier=mod.name)
    bpy.ops.object.mode_set(mode="EDIT")
    bpy.ops.mesh.select_all(action="SELECT")
    bpy.ops.mesh.quads_convert_to_tris()
    bpy.ops.uv.smart_project(angle_limit=np.radians(UV_ANGLE), island_margin=UV_MARGIN, area_weight=0.0,
                             correct_aspect=True, scale_to_bounds=False)
    bpy.ops.object.mode_set(mode="OBJECT")
    me = ob.data
    print(f"project_views: {n0} faces reduced to {len(me.polygons)}")

    bm = bmesh.new()
    bm.from_mesh(me)
    bm.normal_update()
    uvl = bm.loops.layers.uv.active
    faces = [f for f in bm.faces if len(f.loops) == 3]
    P = np.array([[tuple(l.vert.co) for l in f.loops] for f in faces], dtype=np.float64)        # (n, 3, 3)
    N = np.array([[tuple(l.vert.normal) for l in f.loops] for f in faces], dtype=np.float64)
    UV = np.array([[(l[uvl].uv.x * TEX, (1.0 - l[uvl].uv.y) * TEX) for l in f.loops] for f in faces])
    V = np.array([tuple(v.co) for v in bm.verts])
    lo, hi = V.min(axis=0), V.max(axis=0)

    # ---- texel positions and normals
    attr, cover = raster(UV, np.concatenate([P, N], axis=2), (TEX, TEX))
    tpos = attr[..., :3]
    tnrm = attr[..., 3:]
    tnrm /= np.maximum(np.linalg.norm(tnrm, axis=-1, keepdims=True), 1e-9)
    print(f"project_views: {int(cover.sum())} texels on the surface")

    # ---- 2 and 3: place each view, project
    acc = np.zeros((TEX, TEX, 3), dtype=np.float64)
    wsum = np.zeros((TEX, TEX), dtype=np.float64)
    best = np.full((TEX, TEX), -2.0)
    best_col = np.zeros((TEX, TEX, 3), dtype=np.float64)
    for name, (d, r, fname, mirror) in VIEWS.items():
        d = np.array(d, dtype=np.float64)
        r = np.array(r, dtype=np.float64)
        rgb = load_rgb(os.path.join(views_dir, fname))
        if mirror:
            rgb = rgb[:, ::-1].copy()
        H, W, _ = rgb.shape
        fg, iy0, iy1, ix0, ix1 = figure_box(rgb)
        inner = fg.copy()
        for _ in range(FIG_ERODE):
            inner &= np.roll(inner, 1, 0) & np.roll(inner, -1, 0) & np.roll(inner, 1, 1) & np.roll(inner, -1, 1)
        # the shape's silhouette on this camera: screen x along r, screen y down along -Z
        sx_v = V @ r
        s = (iy1 - iy0) / (hi[2] - lo[2])                    # pixels per shape unit, from the heights
        cx_img = 0.5 * (ix0 + ix1)
        cx_shape = 0.5 * (sx_v.min() + sx_v.max())
        to_px = lambda X: np.stack([cx_img + (X @ r - cx_shape) * s, iy0 + (hi[2] - X[..., 2]) * s], axis=-1)
        zb, _ = raster(to_px(P), None, (H, W), depth=P @ d)
        # check picture: silhouette over the picture
        chk = np.clip(rgb, 0, 1).copy()
        sil = np.isfinite(zb)
        chk[sil] = chk[sil] * 0.5 + np.array([0.5, 0.0, 0.0])
        save_rgb(chk, os.path.join(out_dir, f"hy_align_{name}.png"))
        iou = (sil & fg).sum() / max(1, (sil | fg).sum())
        print(f"project_views: {name}: figure {ix1 - ix0}x{iy1 - iy0} px, silhouette overlap (IoU) {iou:.3f}")
        # project the texels
        px = to_px(tpos)
        xi = np.clip(px[..., 0].astype(int), 0, W - 1)
        yi = np.clip(px[..., 1].astype(int), 0, H - 1)
        facing = tnrm @ d
        on_fig = inner[yi, xi]
        vis = cover & on_fig & (tpos @ d >= zb[yi, xi] - DEPTH_EPS) & (facing > 0.05)
        col = bilinear(rgb, px[..., 0] - 0.5, px[..., 1] - 0.5)
        w = np.where(vis, np.clip(facing, 0, 1) ** FACING_POWER, 0.0) * (FRONT_WEIGHT if name == "front" else 1.0)
        acc += col * w[..., None]
        wsum += w
        better = cover & on_fig & (facing > best) & (tpos @ d >= zb[yi, xi] - OCCLUDER_GAP)
        best = np.where(better, facing, best)
        best_col[better] = col[better]
    seen = wsum > 1e-6
    got = best > -2.0
    out = np.where(seen[..., None], acc / np.maximum(wsum, 1e-9)[..., None], best_col)
    known = seen | got
    print(f"project_views: {int((cover & ~seen).sum())} texels seen by no camera: {int((cover & ~seen & got).sum())} "
          f"filled from the best-facing view, {int((cover & ~known).sum())} from their neighbours")
    while (cover & ~known).any():   # (fixed neighbour order: deterministic)
        grow = np.zeros_like(known)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            src = np.roll(np.roll(known, dy, axis=0), dx, axis=1)
            take = src & cover & ~known & ~grow
            out[take] = np.roll(np.roll(out, dy, axis=0), dx, axis=1)[take]
            grow |= take
        if not grow.any():
            break
        known |= grow

    # ---- padding outside the islands
    filled = cover.copy()
    for _ in range(PAD):
        grow = np.zeros_like(filled)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            src = np.roll(np.roll(filled, dy, axis=0), dx, axis=1)
            take = src & ~filled & ~grow
            out[take] = np.roll(np.roll(out, dy, axis=0), dx, axis=1)[take]
            grow |= take
        filled |= grow
    alb = os.path.join(out_dir, "hy_albedo.png")
    save_rgb(out, alb)

    # ---- the reduced, unwrapped shape, with the albedo as its material
    mat = bpy.data.materials.new("kofi_hy")
    tex = mat.node_tree.nodes.new("ShaderNodeTexImage")
    tex.image = bpy.data.images.load(alb)
    bsdf = mat.node_tree.nodes["Principled BSDF"]
    mat.node_tree.links.new(tex.outputs["Color"], bsdf.inputs["Base Color"])
    bsdf.inputs["Roughness"].default_value = 0.8
    me.materials.clear()
    me.materials.append(mat)
    bpy.ops.object.select_all(action="DESELECT")
    ob.select_set(True)
    bpy.ops.export_scene.gltf(filepath=os.path.join(out_dir, "hy_uv.glb"), use_selection=True, export_format="GLB")
    print(f"project_views: wrote {alb} and hy_uv.glb")


def bilinear(img, x, y):
    H, W, _ = img.shape
    x = np.clip(x, 0, W - 1.001)
    y = np.clip(y, 0, H - 1.001)
    x0 = np.floor(x).astype(int)
    y0 = np.floor(y).astype(int)
    fx = (x - x0)[..., None]
    fy = (y - y0)[..., None]
    return (img[y0, x0] * (1 - fx) * (1 - fy) + img[y0, x0 + 1] * fx * (1 - fy)
            + img[y0 + 1, x0] * (1 - fx) * fy + img[y0 + 1, x0 + 1] * fx * fy)


def save_rgb(rgb, path):
    h, w, _ = rgb.shape
    img = bpy.data.images.new(os.path.basename(path), w, h, alpha=False)
    px = np.ones((h, w, 4), dtype=np.float32)
    px[..., :3] = np.clip(rgb, 0, 1)[::-1]
    img.pixels.foreach_set(px.ravel())
    img.filepath_raw = path
    img.file_format = "PNG"
    img.save()
    bpy.data.images.remove(img)


main()
