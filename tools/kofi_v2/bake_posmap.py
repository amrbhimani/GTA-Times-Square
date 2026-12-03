"""Bake a position map of one of Kofi's meshes: for every texel of its texture, the 3D point and normal of the surface
that the texel is painted on (rest pose, level of detail 0). paint_face.py paints the face from it.

Frame of the output: the game's (glTF) frame, Y up, metres, +X the character's left, +Z forward.
Texels outside every UV island take the values of the nearest island texel (a few texels of padding), so painting
does not leave seams where the texture is filtered across an island edge. `cover` is 1 inside an island, 0 elsewhere.

Run (deterministic):
  blender -b --factory-startup --python tools/kofi_v2/bake_posmap.py -- \
      godot/assets/characters/hero/kofi.glb kofi_head 2048 tools/kofi_v2/build/head_posmap.npz
"""
import sys

import bmesh
import bpy
import numpy as np

PAD = 8  # texels of padding grown around each UV island


def fail(msg: str) -> None:
    print(f"bake_posmap: {msg}", file=sys.stderr)
    sys.exit(1)


def main() -> None:
    args = sys.argv[sys.argv.index("--") + 1:]
    if len(args) != 4:
        fail("usage: blender -b --python bake_posmap.py -- <kofi.glb> <mesh name> <size> <out.npz>")
    glb, name, size, out = args[0], args[1], int(args[2]), args[3]
    bpy.ops.wm.read_factory_settings(use_empty=True)
    bpy.ops.import_scene.gltf(filepath=glb)
    ob = bpy.data.objects.get(name)
    if ob is None or ob.type != "MESH":
        fail(f"{name} is not a mesh in {glb}")
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bm.transform(ob.matrix_world)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.normal_update()
    uvl = bm.loops.layers.uv.active
    if uvl is None:
        fail(f"{name} has no UV layer")

    pos = np.zeros((size, size, 3), dtype=np.float32)
    nrm = np.zeros((size, size, 3), dtype=np.float32)
    cover = np.zeros((size, size), dtype=bool)
    for f in bm.faces:
        ls = f.loops
        # Blender's frame is Z up, -Y forward: back to the game's Y up, +Z forward
        P = np.array([[l.vert.co.x, l.vert.co.z, -l.vert.co.y] for l in ls], dtype=np.float64)
        N = np.array([[l.vert.normal.x, l.vert.normal.z, -l.vert.normal.y] for l in ls], dtype=np.float64)
        # texel rows top-down (image order), as the glTF UVs are: v_gltf = 1 - v_blender
        uv = np.array([[l[uvl].uv.x * size, (1.0 - l[uvl].uv.y) * size] for l in ls])
        x0, y0 = np.maximum(np.floor(uv.min(axis=0)).astype(int), 0)
        x1, y1 = np.minimum(np.ceil(uv.max(axis=0)).astype(int), size - 1)
        if x1 < x0 or y1 < y0:
            continue
        (ax, ay), (bx, by), (cx, cy) = uv
        den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
        if abs(den) < 1e-12:
            continue
        gx, gy = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
        w0 = ((by - cy) * (gx - cx) + (cx - bx) * (gy - cy)) / den
        w1 = ((cy - ay) * (gx - cx) + (ax - cx) * (gy - cy)) / den
        w2 = 1.0 - w0 - w1
        inside = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
        if not inside.any():
            continue
        w = np.stack([w0[inside], w1[inside], w2[inside]], axis=1)
        ty, tx = gy[inside].astype(int), gx[inside].astype(int)
        pos[ty, tx] = w @ P
        n = w @ N
        nrm[ty, tx] = n / np.maximum(np.linalg.norm(n, axis=1, keepdims=True), 1e-9)
        cover[ty, tx] = True
    if not cover.any():
        fail(f"{name}: no texels rasterised")

    # padding: grow each island outward, a texel at a time, from its filled neighbours (fixed neighbour order)
    filled = cover.copy()
    for _ in range(PAD):
        grow = np.zeros_like(filled)
        for dy, dx in ((0, 1), (0, -1), (1, 0), (-1, 0)):
            src = np.roll(np.roll(filled, dy, axis=0), dx, axis=1)
            take = src & ~filled & ~grow
            pos[take] = np.roll(np.roll(pos, dy, axis=0), dx, axis=1)[take]
            nrm[take] = np.roll(np.roll(nrm, dy, axis=0), dx, axis=1)[take]
            grow |= take
        filled |= grow

    np.savez_compressed(out, pos=pos, nrm=nrm, cover=cover, filled=filled)
    print(f"bake_posmap: {out}: {name} {size}x{size}, {int(cover.sum())} texels on the surface, {int(filled.sum())} with padding")


main()
