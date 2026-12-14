"""Blender mesh helpers. Geometry is made in the game frame (x left, y up, z forward) and converted here to Blender's
(x, -z, y), which the glTF exporter turns back into (x, y, z) with +Y up."""
import bmesh
import bpy
import numpy as np


def to_bl(p):
    p = np.asarray(p, float)
    return np.stack([p[..., 0], -p[..., 2], p[..., 1]], axis=-1)


def from_bl(p):
    p = np.asarray(p, float)
    return np.stack([p[..., 0], p[..., 2], -p[..., 1]], axis=-1)


def mesh_object(name, verts, faces, collection=None, smooth=True):
    """an object from game-frame verts and faces (lists of vertex indices, any arity)"""
    me = bpy.data.meshes.new(name)
    vb = to_bl(verts)
    me.from_pydata([tuple(v) for v in vb], [], [tuple(int(i) for i in f) for f in faces])
    me.validate(clean_customdata=False)
    if smooth:
        me.shade_smooth()
    ob = bpy.data.objects.new(name, me)
    (collection or bpy.context.scene.collection).objects.link(ob)
    return ob


def mirror_weld(ob, eps=1e-6):
    """mirror a half mesh (x >= 0) across x = 0 and weld the seam"""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    geom = bm.verts[:] + bm.edges[:] + bm.faces[:]
    ret = bmesh.ops.duplicate(bm, geom=geom)
    new_verts = [e for e in ret['geom'] if isinstance(e, bmesh.types.BMVert)]
    new_faces = [e for e in ret['geom'] if isinstance(e, bmesh.types.BMFace)]
    for v in new_verts:
        v.co.x = -v.co.x
    bmesh.ops.reverse_faces(bm, faces=new_faces)
    seam = [v for v in bm.verts if abs(v.co.x) < eps]
    for v in seam:
        v.co.x = 0.0
    bmesh.ops.remove_doubles(bm, verts=seam, dist=eps * 10)
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()


def fill_floor(ob, y_floor, eps=1e-5):
    """close the bottom: the boundary loop lying on y = y_floor becomes one face, triangulated"""
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    zf = y_floor          # (Blender z = game y)
    edges = [e for e in bm.edges if e.is_boundary and abs(e.verts[0].co.z - zf) < eps and abs(e.verts[1].co.z - zf) < eps]
    res = bmesh.ops.triangle_fill(bm, edges=edges, use_beauty=True, use_dissolve=False)
    for f in res['geom']:
        if isinstance(f, bmesh.types.BMFace):
            f.smooth = False
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bm.to_mesh(ob.data)
    bm.free()
    ob.data.update()


def boundary_edge_count(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    n = sum(1 for e in bm.edges if e.is_boundary)
    nm = sum(1 for e in bm.edges if not e.is_manifold)
    bm.free()
    return n, nm
