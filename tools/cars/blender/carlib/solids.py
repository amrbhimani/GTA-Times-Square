"""Closed solids for cutting the body and for making parts, and the boolean / modifier plumbing.

Every solid here is a closed 2-manifold (Blender's Manifold boolean solver needs that of every operand). 2D outlines are given
in one of three views and extruded along the view axis, in the game frame:

    axis 'x'  side view   (u, v) = (z, y), extruded along x
    axis 'y'  plan view   (u, v) = (x, z), extruded along y
    axis 'z'  front view  (u, v) = (x, y), extruded along z
"""
import bmesh
import bpy
import numpy as np

from .mesh import to_bl


def _lift(uv, axis, a):
    uv = np.asarray(uv, float)
    a = np.full(len(uv), float(a))
    if axis == 'x':
        return np.stack([a, uv[:, 1], uv[:, 0]], 1)
    if axis == 'y':
        return np.stack([uv[:, 0], a, uv[:, 1]], 1)
    if axis == 'z':
        return np.stack([uv[:, 0], uv[:, 1], a], 1)
    raise ValueError(f'axis must be x, y or z, not {axis!r}')


def _object(name, verts, faces, collection=None):
    me = bpy.data.meshes.new(name)
    me.from_pydata([tuple(v) for v in to_bl(verts)], [], [tuple(int(i) for i in f) for f in faces])
    bm = bmesh.new()
    bm.from_mesh(me)
    bmesh.ops.remove_doubles(bm, verts=bm.verts[:], dist=1e-7)      # (sections that touch the axis repeat their axis point)
    bmesh.ops.triangulate(bm, faces=[f for f in bm.faces if len(f.verts) > 4], quad_method='BEAUTY', ngon_method='BEAUTY')
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces[:])
    bad = sum(1 for e in bm.edges if not e.is_manifold)
    bm.to_mesh(me)
    bm.free()
    if bad:
        raise ValueError(f'solid {name!r} is not closed: {bad} non-manifold edges (self-intersecting or degenerate outline?)')
    ob = bpy.data.objects.new(name, me)
    (collection or bpy.context.scene.collection).objects.link(ob)
    return ob


def solid_from(name, verts, faces, collection=None):
    """a closed solid from game-frame vertices and faces"""
    return _object(name, verts, faces, collection)


def _clean(poly, eps=1e-6):
    """drop repeated points (and a closing point equal to the first)"""
    p = np.asarray(poly, float)
    keep = np.r_[True, np.linalg.norm(np.diff(p, axis=0), axis=1) > eps]
    p = p[keep]
    if np.linalg.norm(p[0] - p[-1]) < eps:
        p = p[:-1]
    return p


def prism(name, poly, axis, a0, a1, collection=None):
    """the closed outline poly (N, 2) extruded from a0 to a1 along axis"""
    p = _clean(poly)
    n = len(p)
    v = np.concatenate([_lift(p, axis, a0), _lift(p, axis, a1)])
    faces = [list(range(n))[::-1], list(range(n, 2 * n))]
    faces += [(i, (i + 1) % n, n + (i + 1) % n, n + i) for i in range(n)]
    return _object(name, v, faces, collection)


def _offset_line(line, d, closed):
    """offset a 2D polyline sideways by d (left of the direction of travel), mitred, the mitre capped at 3 d"""
    p = np.asarray(line, float)
    n = len(p)
    if closed:
        t_in = p - np.roll(p, 1, axis=0)
        t_out = np.roll(p, -1, axis=0) - p
    else:
        t = np.diff(p, axis=0)
        t_in = np.concatenate([t[:1], t])
        t_out = np.concatenate([t, t[-1:]])
    t_in /= np.linalg.norm(t_in, axis=1, keepdims=True)
    t_out /= np.linalg.norm(t_out, axis=1, keepdims=True)
    nrm = lambda t: np.stack([-t[:, 1], t[:, 0]], 1)
    m = nrm(t_in) + nrm(t_out)
    m /= np.linalg.norm(m, axis=1, keepdims=True)
    k = 1.0 / np.maximum((m * nrm(t_out)).sum(1), 1.0 / 3.0)
    return p + m * (d * k)[:, None]


def slab(name, line, width, axis, a0, a1, closed=False, collection=None):
    """a thin wall of the given width centred on the 2D polyline (a closed loop when closed), extruded from a0 to a1"""
    p = _clean(line)
    lft = _offset_line(p, width / 2, closed)
    rgt = _offset_line(p, -width / 2, closed)
    if not closed:
        return prism(name, np.concatenate([lft, rgt[::-1]]), axis, a0, a1, collection)
    n = len(p)
    v = np.concatenate([_lift(lft, axis, a0), _lift(rgt, axis, a0), _lift(lft, axis, a1), _lift(rgt, axis, a1)])
    L0, R0, L1, R1 = 0, n, 2 * n, 3 * n
    faces = []
    for i in range(n):
        j = (i + 1) % n
        faces += [(L0 + i, L0 + j, R0 + j, R0 + i), (L1 + i, R1 + i, R1 + j, L1 + j),
                  (L0 + i, L1 + i, L1 + j, L0 + j), (R0 + i, R0 + j, R1 + j, R1 + i)]
    return _object(name, v, faces, collection)


def circle(c, r, n=48):
    t = np.linspace(0, 2 * np.pi, n, endpoint=False)
    return np.stack([c[0] + r * np.cos(t), c[1] + r * np.sin(t)], 1)


def rounded_rect(u0, u1, v0, v1, r, n=8):
    """a rectangle with round corners of radius r, counter-clockwise"""
    pts = []
    for cu, cv, a0 in ((u1 - r, v0 + r, -np.pi / 2), (u1 - r, v1 - r, 0.0), (u0 + r, v1 - r, np.pi / 2), (u0 + r, v0 + r, np.pi)):
        for a in np.linspace(a0, a0 + np.pi / 2, n):
            pts.append((cu + r * np.cos(a), cv + r * np.sin(a)))
    return np.array(pts)


def mirror_x(name, ob, collection=None):
    """a mirrored copy (x -> -x) of a solid"""
    me = ob.data.copy()
    me.name = name
    me.transform(((-1, 0, 0, 0), (0, 1, 0, 0), (0, 0, 1, 0), (0, 0, 0, 1)))
    me.flip_normals()
    c = bpy.data.objects.new(name, me)
    (collection or bpy.context.scene.collection).objects.link(c)
    return c


# ---- modifiers ---------------------------------------------------------------------------------------------------------
def apply_modifiers(ob):
    """bake the object's modifier stack into its mesh"""
    dg = bpy.context.evaluated_depsgraph_get()
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(dg), preserve_all_data_layers=True, depsgraph=dg)
    old = ob.data
    ob.modifiers.clear()
    ob.data = me
    me.name = old.name
    bpy.data.meshes.remove(old)


def boolean(target, operands, op='DIFFERENCE', keep=False, cut_mat=None):
    """target op= (union of) operands, with the Manifold solver; operands are deleted unless keep. cut_mat: the material
    given to the new faces the operands made (the Manifold solver keeps no operand materials, so they are found by being
    off the target's old surface)"""
    operands = list(operands)
    if not operands:
        return target
    tree = None
    if cut_mat is not None:
        from mathutils.bvhtree import BVHTree
        import bmesh as _bm
        bm = _bm.new()
        bm.from_mesh(target.data)
        tree = BVHTree.FromBMesh(bm)
        bm.free()
    coll = bpy.data.collections.new('_ops')
    bpy.context.scene.collection.children.link(coll)
    for o in operands:
        for c in o.users_collection:
            c.objects.unlink(o)
        coll.objects.link(o)
        o.hide_render = True
    mod = target.modifiers.new('bool', 'BOOLEAN')
    mod.solver = 'MANIFOLD'
    mod.operation = op
    mod.operand_type = 'COLLECTION'
    mod.collection = coll
    apply_modifiers(target)
    if keep:
        for o in operands:
            coll.objects.unlink(o)
            bpy.context.scene.collection.objects.link(o)
            o.hide_render = False
    else:
        for o in operands:
            bpy.data.objects.remove(o)
    bpy.data.collections.remove(coll)
    if len(target.data.polygons) == 0 and op != 'INTERSECT':
        raise RuntimeError(f'boolean {op} on {target.name!r} produced an empty mesh (an operand is not closed?)')
    if tree is not None:
        me = target.data
        if cut_mat.name not in me.materials:
            me.materials.append(cut_mat)
        k = list(me.materials).index(cut_mat)
        for p in me.polygons:
            hit = tree.find_nearest(p.center)
            if hit[0] is None or hit[3] > 2e-5:
                p.material_index = k
    return target


def solidify(ob, thickness, offset=-1.0, shell_from=0.0, mat_inner=0, mat_rim=0):
    """thicken a closed surface inward (offset -1) by thickness, starting shell_from inside the surface"""
    if shell_from:
        me = ob.data
        n = len(me.vertices)
        co = np.empty(n * 3)
        nr = np.empty(n * 3)
        me.vertices.foreach_get('co', co)
        me.vertices.foreach_get('normal', nr)
        me.vertices.foreach_set('co', co - nr * shell_from)
        me.update()
    m = ob.modifiers.new('solid', 'SOLIDIFY')
    m.thickness = thickness
    m.offset = offset
    m.use_even_offset = True
    m.use_quality_normals = True
    m.material_offset = mat_inner
    m.material_offset_rim = mat_rim
    apply_modifiers(ob)
    return ob


def copy_object(ob, name, collection=None):
    c = ob.copy()
    c.data = ob.data.copy()
    c.name = name
    c.data.name = name
    c.modifiers.clear()
    (collection or bpy.context.scene.collection).objects.link(c)
    return c
