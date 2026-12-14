"""Build a car and write it for the game: public/assets/vehicles/<car>/model.json + model.bin.

    blender -b --factory-startup --python tools/cars/blender/export.py -- --car taxi [--out public/assets/vehicles]

The vehicle exporter (tools/godot-export/vehicles.js) takes the meshes, anchors, wheel parts, extras and levels of detail
from this model instead of the procedural car for a type that has one, and keeps the game's own spec, physics and
materials (a mesh names its material slot; the exporter maps the slot to the game's material). Mesh entries use the same
binary layout as godot/data/vehicles/*.bin: f32 position / normal (game frame: +Z forward, +X the car's left, Y up),
f32 uv (v up), f32 rgb color (ambient occlusion), u16 or u32 triangle indices wound counter-clockwise.

Levels of detail: the near model is every part decimated to the fewest triangles that stay within a set distance of
the built surface (TOL_*; the body's paint keeps the smooth normals of the undecimated surface); lod_mid and lod_far
are the whole car without its cabin decimated to LOD_MID_TRIS / LOD_FAR_TRIS. Ambient occlusion is baked into the
vertex colours with the wheels in place.
"""
import importlib
import json
import math
import os
import sys
import time

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

import bmesh  # noqa: E402
import bpy  # noqa: E402
import numpy as np  # noqa: E402
from mathutils import Vector  # noqa: E402
from mathutils.bvhtree import BVHTree  # noqa: E402

from carlib import build, mesh as MS, solids as S  # noqa: E402
from carlib.interior import STEER_RAKE  # noqa: E402
from carlib.parts import end_z  # noqa: E402

# Decimation: every part keeps the fewest triangles whose surface stays within TOL_* of the built one (design choices:
# about a pixel at 2 m on a 1440p screen for the exterior parts, coarser in the cabin, behind tinted glass). The body
# is the exception: BODY_RATIO of its triangles, with the smooth normals of the undecimated surface on its paint
# (measured: renders the same as the built body in a side by side; its error measure barely changes from 4 % to 12 %
# because the panel gaps' corners dominate it, so it cannot pick the ratio).
BODY_RATIO = 0.12
TOL_PART = 0.0015
TOL_HIDDEN = 0.008          # the lamp housings, seen through the lens
TOL_CABIN = 0.004
TOL_WHEEL = 0.0015
# Levels of detail: the same per part, coarser. One pixel of a 1440p screen with a 70 degree view is about 3.7 cm at
# 38 m (where lod_mid starts, car_model.gd FAR_MID) and 13 cm at 140 m (lod_far, FAR_FAR).
TOL_MID = 0.01
TOL_FAR = 0.04
AO_SAMPLES = 64
AO_DISTANCE = 0.25          # m: occluders further than this do not darken (design choice: contact shading only;
                            # Godot's SSAO, radius 1.2 m, does the large scale)
AS_BUILT = {'door_L_decal', 'door_R_decal', 'sign_text_front', 'sign_text_back'}   # (lettering: never decimated or mirrored)
CABIN = {'cabin_floor', 'dash', 'seats', 'partition', 'partition_screen', 'steer'}
SCHEMA = 1


def args():
    a = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    o = {'car': 'taxi', 'out': os.path.join(os.path.dirname(__file__), '..', '..', '..', 'public', 'assets', 'vehicles')}
    for i in range(0, len(a) - 1, 2):
        o[a[i].lstrip('-')] = a[i + 1]
    return o


def tris_of(ob):
    return sum(len(p.vertices) - 2 for p in ob.data.polygons)


# ---- mesh preparation ---------------------------------------------------------------------------------------------------
def triangulate(ob):
    bm = bmesh.new()
    bm.from_mesh(ob.data)
    bmesh.ops.triangulate(bm, faces=bm.faces[:])
    bm.to_mesh(ob.data)
    bm.free()


def decimate(ob, target):
    n = tris_of(ob)
    if n <= target:
        return
    m = ob.modifiers.new('dec', 'DECIMATE')
    m.ratio = max(target / n, 0.0)
    m.use_collapse_triangulate = True
    S.apply_modifiers(ob)


def _deviation(src_pts, ob):
    """how far the sampled points of the original surface are from `ob`: the 99.9th percentile (a lone sliver at a
    panel gap's corner should not hold the whole part at full detail). Measured on the body: ratio 0.12 (45k
    triangles, which renders the same as the built body) gives 2.0 mm here and 0.2 mm at the 99.5th percentile."""
    me = ob.data
    tree = BVHTree.FromPolygons([v.co for v in me.vertices], [p.vertices for p in me.polygons])
    d = [(hit[3] if hit[0] is not None else 1e9) for hit in map(tree.find_nearest, src_pts)]
    return float(np.percentile(d, 99.9))


def decimate_to_error(ob, tol, min_tris=12, samples=20000):
    """the fewest triangles (to within 15 %) whose surface stays within `tol` metres of every sampled vertex of the
    built part: a bisection on the Decimate ratio"""
    n = tris_of(ob)
    co = np.array([v.co[:] for v in ob.data.vertices])
    pts = [Vector(p) for p in co[np.linspace(0, len(co) - 1, min(samples, len(co))).astype(int)]]
    lo, hi = min(1.0, min_tris / n), 1.0          # (ratio lo may fail, hi always passes)
    best = None
    while hi / lo > 1.15:
        r = math.sqrt(lo * hi)
        c = S.copy_object(ob, ob.name + '_try')
        m = c.modifiers.new('dec', 'DECIMATE')
        m.ratio = r
        m.use_collapse_triangulate = True
        S.apply_modifiers(c)
        if _deviation(pts, c) <= tol:
            hi = r
            if best is not None:
                bpy.data.objects.remove(best, do_unlink=True)
            best = c
        else:
            lo = r
            bpy.data.objects.remove(c, do_unlink=True)
    if best is None:
        return n, n
    ob.data, old = best.data, ob.data
    bpy.data.objects.remove(best, do_unlink=True)
    bpy.data.meshes.remove(old)
    return n, tris_of(ob)


def smooth_by_angle(ob, deg=35.0):
    for p in ob.data.polygons:
        p.use_smooth = True
    ob.data.set_sharp_from_angle(angle=math.radians(deg))


def transfer_normals(ob, src, mat_name):
    """smooth shading of the decimated body from the undecimated surface, on the faces of one material only"""
    me = ob.data
    k = [m.name for m in me.materials].index(mat_name)
    vg = ob.vertex_groups.new(name='skin')
    idx = {v for p in me.polygons if p.material_index == k for v in p.vertices}
    vg.add(sorted(idx), 1.0, 'REPLACE')
    dt = ob.modifiers.new('dt', 'DATA_TRANSFER')
    dt.object = src
    dt.use_loop_data = True
    dt.data_types_loops = {'CUSTOM_NORMAL'}
    dt.loop_mapping = 'POLYINTERP_NEAREST'
    dt.vertex_group = 'skin'
    S.apply_modifiers(ob)
    ob.vertex_groups.clear()


def islands(ob):
    """face indices of each connected piece of a mesh"""
    me = ob.data
    nv = len(me.vertices)
    parent = np.arange(nv)

    def find(a):
        while parent[a] != a:
            parent[a] = parent[parent[a]]
            a = parent[a]
        return a
    ev = np.empty(len(me.edges) * 2, int)
    me.edges.foreach_get('vertices', ev)
    for a, b in ev.reshape(-1, 2):
        ra, rb = find(a), find(b)
        if ra != rb:
            parent[ra] = rb
    root = np.array([find(v) for v in range(nv)])
    groups = {}
    for p in me.polygons:
        groups.setdefault(root[p.vertices[0]], []).append(p.index)
    return list(groups.values())


def split_faces(ob, faces, name):
    """move the given faces of ob into a new object"""
    new = S.copy_object(ob, name)
    keep = set(faces)
    for o, inside in ((new, True), (ob, False)):
        bm = bmesh.new()
        bm.from_mesh(o.data)
        bm.faces.ensure_lookup_table()
        drop = [f for f in bm.faces if (f.index in keep) != inside]
        bmesh.ops.delete(bm, geom=drop, context='FACES')
        bm.to_mesh(o.data)
        bm.free()
    return new


# ---- ambient occlusion ----------------------------------------------------------------------------------------------------
def bake_ao(obs):
    """bake ambient occlusion into a per-vertex 'ao' colour on every object (Cycles); these objects occlude each other
    and nothing else in the scene does"""
    sc = bpy.context.scene
    keep = set(obs)
    hidden = [o for o in sc.objects if o not in keep and not o.hide_render]
    for o in hidden:
        o.hide_render = True
    sc.render.engine = 'CYCLES'
    sc.cycles.samples = AO_SAMPLES
    sc.cycles.device = 'CPU'
    if sc.world is None:
        sc.world = bpy.data.worlds.new('w')
    sc.world.light_settings.distance = AO_DISTANCE
    for ob in obs:
        if 'ao' not in ob.data.color_attributes:
            # (per face corner: across a sharp edge, a door's outer skin and its gap wall keep their own values)
            ob.data.color_attributes.new('ao', 'FLOAT_COLOR', 'CORNER')
        ob.data.color_attributes.active_color = ob.data.color_attributes['ao']
    bpy.ops.object.select_all(action='DESELECT')
    for ob in obs:
        ob.select_set(True)
    bpy.context.view_layer.objects.active = obs[0]
    sc.render.bake.target = 'VERTEX_COLORS'
    bpy.ops.object.bake(type='AO')
    for o in hidden:
        o.hide_render = False


# ---- writing ----------------------------------------------------------------------------------------------------------
class Writer:
    def __init__(self):
        self.chunks = []
        self.size = 0
        self.meshes = []

    def _add(self, arr):
        a = np.ascontiguousarray(arr)
        pad = (-self.size) % 4
        if pad:
            self.chunks.append(b'\0' * pad)
            self.size += pad
        off = self.size
        self.chunks.append(a.tobytes())
        self.size += a.nbytes
        return off

    def add(self, obs, info, slot_key='slot'):
        """one mesh entry per game slot of the objects `obs` (materials whose slot is '' are left out); the vertex colour
        is the material's 'vc' colour times the baked occlusion. Returns {slot: entry index}"""
        corners = []
        for ob in obs:
            me = ob.data
            me.calc_loop_triangles()
            nt = len(me.loop_triangles)
            if nt == 0:
                continue
            loops = np.empty(nt * 3, int)
            me.loop_triangles.foreach_get('loops', loops)
            mi = np.empty(nt, int)
            me.loop_triangles.foreach_get('material_index', mi)
            lv = np.empty(len(me.loops), int)
            me.loops.foreach_get('vertex_index', lv)
            cn = np.empty(len(me.loops) * 3)
            me.corner_normals.foreach_get('vector', cn)
            co = np.empty(len(me.vertices) * 3)
            me.vertices.foreach_get('co', co)
            co = co.reshape(-1, 3)
            uv = np.zeros(len(me.loops) * 2)
            if me.uv_layers:
                me.uv_layers[0].data.foreach_get('uv', uv)
            ao = np.ones((len(me.loops), 3))
            if 'ao' in me.color_attributes:
                ca = me.color_attributes['ao']
                c4 = np.empty(len(ca.data) * 4)
                ca.data.foreach_get('color', c4)
                c4 = c4.reshape(-1, 4)[:, :3]
                ao = c4[lv] if ca.domain == 'POINT' else c4
            slots = [m[slot_key] if m is not None else '' for m in me.materials]
            vcs = np.array([m['vc'] if m is not None else [1, 1, 1] for m in me.materials])
            use_ao = np.array([bool(m['ao']) if m is not None else True for m in me.materials])
            tmat = np.repeat(mi, 3)
            occ = np.where(use_ao[tmat][:, None], ao[loops], 1.0)
            corners.append(dict(slot=np.array(slots, dtype=object)[tmat], pos=co[lv[loops]], nor=cn.reshape(-1, 3)[loops],
                                uv=uv.reshape(-1, 2)[loops], col=np.clip(vcs[tmat] * occ, 0, 1)))
        out = {}
        if not corners:
            return out
        C = {k: np.concatenate([c[k] for c in corners]) for k in corners[0]}
        for slot in sorted(set(C['slot'].tolist()) - {''}):
            sel = C['slot'] == slot
            pos = MS.from_bl(C['pos'][sel]).astype(np.float32)
            nor = MS.from_bl(C['nor'][sel]).astype(np.float32)
            nor /= np.maximum(np.linalg.norm(nor, axis=1, keepdims=True), 1e-9)
            uv = C['uv'][sel].astype(np.float32)
            col = C['col'][sel].astype(np.float32)
            key = np.concatenate([np.round(pos, 5), np.round(nor, 3), np.round(uv, 5), np.round(col, 3)], 1)
            _, first, inv = np.unique(key, axis=0, return_index=True, return_inverse=True)
            idx = inv.reshape(-1).astype(np.uint32)
            nv = len(first)
            itype = 'u16' if nv < 65536 else 'u32'
            attrs = []
            for name, arr, k in (('color', col[first], 3), ('normal', nor[first], 3), ('position', pos[first], 3), ('uv', uv[first], 2)):
                attrs.append({'name': name, 'itemSize': k, 'type': 'f32', 'offset': self._add(arr), 'normalized': False})
            ioff = self._add(idx.astype(np.uint16 if itype == 'u16' else np.uint32))
            p = pos[first]
            out[slot] = len(self.meshes)
            self.meshes.append(dict(info, slot=slot, vertexCount=int(nv), indexCount=int(len(idx)),
                                    bbox=[round(float(x), 6) for x in np.concatenate([p.min(0), p.max(0)])],
                                    attributes=attrs, index={'type': itype, 'offset': ioff}))
        return out

    def bytes(self):
        return b''.join(self.chunks)


# ---- the car --------------------------------------------------------------------------------------------------------------
def main():
    o = args()
    t0 = time.time()
    bpy.ops.wm.read_factory_settings(use_empty=True)
    D = importlib.import_module('designs.' + o['car'])
    car = build.build_car(D)
    parts, wheel, B, C, shell = car['parts'], car['wheel'], car['B'], car['C'], car['shell']

    # ---- near model: each part decimated to its error bound, shaded smooth by angle; the body's paint takes its
    # normals from the undecimated surface
    report = []
    t = time.time()
    for name, ob in list(parts.items()) + [('wheel_' + k, v) for k, v in wheel.items()]:
        if _left_twin(name, parts):
            continue                        # (a right-hand part becomes the mirror of its decimated left twin below)
        triangulate(ob)
        if name in AS_BUILT:
            continue                        # (lettering: decimation would wreck the glyphs or lift them off the paint)
        if name == 'body':
            n = tris_of(ob)
            decimate(ob, int(n * BODY_RATIO))
            report.append((name, n, tris_of(ob)))
        else:
            tol = (TOL_CABIN if name in CABIN else TOL_WHEEL if name.startswith('wheel_')
                   else TOL_HIDDEN if 'housing' in name else TOL_PART)
            report.append((name, *decimate_to_error(ob, tol)))
        smooth_by_angle(ob, 40.0 if name.startswith('wheel_') else 35.0)
    for name in [n for n in parts if _left_twin(n, parts)]:
        parts[name] = _mirrored(parts[_left_twin(name, parts)], parts[name])
    transfer_normals(parts['body'], shell, 'paint')
    print(f'[export] decimated {len(report)} parts ({time.time() - t:.0f} s):')
    for name, n0, n1 in sorted(report, key=lambda r: -r[2]):
        print(f'    {name:24s} {n0:8d} -> {n1:6d}')

    # ---- the front doors come off the body: the body's loose pieces inside each door's outline
    z_hinge = float(D.zmap(298.0))
    z_b = float(D.zmap(493.0))
    body = parts['body']
    door_skin = {}
    for side in ('L', 'R'):        # (one door at a time: the body's face indices change after each split)
        found = [f for f in islands(body) if _is_door(body, f, side, z_b, z_hinge)]
        if len(found) != 1:
            raise RuntimeError(f'{len(found)} body pieces look like the {side} front door (want 1): is a door gap open?')
        door_skin[side] = split_faces(body, found[0], f'door_{side}_skin')

    # ---- ambient occlusion: the car's own contact shading (gaps, sills, lamp cavities, the cabin); the wheels' on the
    # arches is left to the renderer's screen-space occlusion (time_of_day.gd), and a wheel turns, so it is baked alone
    t = time.time()
    bake_ao([ob for n, ob in parts.items() if n not in AS_BUILT] + list(door_skin.values()))
    bake_ao(list(wheel.values()))
    print(f'[export] occlusion baked ({time.time() - t:.0f} s)')

    # ---- the near model
    W = Writer()
    groups = {'body': [], 'L': [door_skin['L']], 'R': [door_skin['R']], 'steer': []}
    for name, ob in parts.items():
        key = 'steer' if name == 'steer' else name[5] if name[:7] in ('door_L_', 'door_R_') else 'body'
        groups[key].append(ob)
    W.add(groups['body'], {'role': 'body'})
    for side in ('L', 'R'):
        W.add(groups[side], {'role': 'door', 'door': side})
    steer_ids = list(W.add(groups['steer'], {'role': 'extra', 'extra': 'steer'}).values())
    wheel_meshes = {}
    for part, ob in wheel.items():
        ids = W.add([ob], {'role': 'wheel', 'axle': 'front', 'part': part})
        if len(ids) != 1:
            raise RuntimeError(f'wheel part {part} has {len(ids)} material slots (want 1): the game puts one mesh per part')
        wheel_meshes[part] = next(iter(ids.values()))
    near_tris = sum(m['indexCount'] for m in W.meshes) // 3
    wheel_tris = sum(W.meshes[i]['indexCount'] for i in wheel_meshes.values()) // 3

    # ---- levels of detail: each part of the car (no cabin, no clear lamp covers) decimated to the level's error bound,
    # the wheels decimated once and put on at the four corners, doors shut
    lods = []
    outside = [(n, ob) for n, ob in parts.items() if n not in CABIN] + [('door_' + k, ob) for k, ob in door_skin.items()]
    for lod_name, tol, key in (('lod_mid', TOL_MID, 'mid'), ('lod_far', TOL_FAR, 'far')):
        pieces = []
        for name, ob in outside:
            c = S.copy_object(ob, f'{name}_{lod_name}')
            decimate_to_error(c, tol)
            pieces.append(c)
        for name, ob in wheel.items():
            c = S.copy_object(ob, f'wheel_{name}_{lod_name}')
            decimate_to_error(c, tol)
            for sx in (1, -1):
                for z, tr in ((D.Z_FA, D.TRACK_F), (D.Z_RA, D.TRACK_R)):
                    w = S.copy_object(c, f'{c.name}_{sx}_{z:.2f}')
                    w.data.transform(_wheel_matrix(sx, tr, z, D.WR))
                    pieces.append(w)
            bpy.data.objects.remove(c, do_unlink=True)
        ids = W.add(pieces, {'role': lod_name}, slot_key=key)
        lods.append({'name': lod_name, 'meshes': list(ids.values()), 'tris': sum(W.meshes[i]['indexCount'] for i in ids.values()) // 3})

    # ---- anchors (the car frame; see godot/PORT.md "Vehicles")
    model = {
        'version': SCHEMA, 'type': o['car'], 'file': 'model.bin',
        'source': f'tools/cars/blender/designs/{o["car"]}.py, built by tools/cars/blender/export.py',
        'frame': "local: origin on the ground at the footprint centre, car faces +Z, +X is the car's left, doors shut",
        'dims': {'length': D.L, 'width': D.W, 'height': D.H, 'wheelbase': D.WB, 'trackF': D.TRACK_F, 'trackR': D.TRACK_R,
                 'wheelRadius': round(D.WR, 4), 'tyreWidth': D.TW},
        'anchors': make_anchors(D, B, C, car),
        'wheelPlacements': [{'x': sx * tr / 2, 'z': z, 'front': z > 0, 'radius': round(D.WR, 4), 'axle': 'front',
                             'baseYaw': 0.0 if sx > 0 else math.pi, 'spinSign': sx}
                            for z, tr in ((D.Z_FA, D.TRACK_F), (D.Z_RA, D.TRACK_R)) for sx in (1, -1)],
        'wheelMeshes': {'front': wheel_meshes},
        'extras': [{'name': 'steer', 'pivot': [round(float(x), 5) for x in car['steer_pivot']], 'meshes': steer_ids}],
        'lods': lods,
        'stats': {'nearTris': near_tris - sum(l['tris'] for l in lods), 'wheelTris': wheel_tris,
                  'nearTrisFourWheels': near_tris - sum(l['tris'] for l in lods) + 3 * wheel_tris},
        'meshes': W.meshes,
    }
    out = os.path.join(os.path.abspath(o['out']), o['car'])
    os.makedirs(out, exist_ok=True)
    with open(os.path.join(out, 'model.bin'), 'wb') as f:
        f.write(W.bytes())
    with open(os.path.join(out, 'model.json'), 'w') as f:
        json.dump(model, f, indent=1)
        f.write('\n')
    write_manifest(os.path.abspath(o['out']), o['car'])
    st = model['stats']
    print(f'[export] {out}: {len(W.meshes)} meshes, near {st["nearTrisFourWheels"]} tris with four wheels '
          f'(wheel {wheel_tris}), lods {[l["tris"] for l in lods]}, {W.size / 1e6:.1f} MB ({time.time() - t0:.0f} s)')


def write_manifest(root, car):
    """public/assets/vehicles/index.json: the cars built here (tools/godot-export/vehicles.js reads it)"""
    path = os.path.join(root, 'index.json')
    idx = {'version': 1, 'models': {}}
    if os.path.exists(path):
        with open(path) as f:
            idx = json.load(f)
    idx['models'][car] = {'json': f'{car}/model.json'}
    idx['models'] = dict(sorted(idx['models'].items()))
    with open(path, 'w') as f:
        json.dump(idx, f, indent=1)
        f.write('\n')


def _left_twin(name, parts):
    """the left-hand twin of a right-hand part ('door_R_frame' -> 'door_L_frame', 'headlens_R' -> 'headlens_L'); none
    for a decal (its mirror image would read backwards)"""
    if name in AS_BUILT:
        return None
    for a, b in (('_R_', '_L_'),):
        if a in name and name.replace(a, b) in parts:
            return name.replace(a, b)
    if name.endswith('_R') and name[:-2] + '_L' in parts:
        return name[:-2] + '_L'
    return None


def _mirrored(left, right):
    """the right-hand part as the mirror image of the decimated left one (the car is symmetric; decimating each side on
    its own gives different triangles and a lopsided look)"""
    from mathutils import Matrix
    name = right.name
    bpy.data.objects.remove(right, do_unlink=True)
    m = S.copy_object(left, name)
    m.data.transform(Matrix.Scale(-1.0, 4, (1.0, 0.0, 0.0)))
    m.data.flip_normals()
    smooth_by_angle(m)
    return m


def _is_door(body, faces, side, z_b, z_hinge):
    """a loose piece of the body that is a front door skin: over 0.5 m^2 (both faces of the skin), centred on the
    car's side between the B pillar and the hinge line"""
    polys = body.data.polygons
    area = sum(polys[f].area for f in faces)
    if area < 0.5:
        return False
    cen = sum((polys[f].center * polys[f].area for f in faces), Vector()) / area
    x, y, z = MS.from_bl(np.array(cen[:]))
    return (x > 0.5 if side == 'L' else x < -0.5) and z_b < z < z_hinge and 0.2 < y < 1.05


def _wheel_matrix(sx, track, z, wr):
    """Blender-space transform of the wheel model to a corner (right wheels turned half round about the vertical)"""
    from mathutils import Matrix
    rot = Matrix.Rotation(0.0 if sx > 0 else math.pi, 4, 'Z')
    return Matrix.Translation(tuple(MS.to_bl((sx * track / 2, wr, z)))) @ rot


def make_anchors(D, B, C, car):
    r = lambda v: [round(float(x), 5) for x in v]
    y_head = 0.5 * (float(np.min(C.head[:, 1])) + float(np.max(C.head[:, 1])))
    xh = D.HEADLAMP_INNER_X + 0.17
    tail = D.zy(D.TAILLAMP_PX)
    ty0, ty1 = float(np.min(tail[:, 1])), float(np.max(tail[:, 1]))
    xt = D.TAIL_INNER_X + 0.15
    yt = 0.5 * (ty0 + ty1)
    z_b = float(D.zmap(493.0))
    z_hinge = float(D.zmap(298.0))
    hx0, hx1, hy0, hy1 = D.HANDLE_FRONT_PX
    hz = float(D.zmap(0.5 * (hx0 + hx1)))
    hy = float(D.ymap(0.5 * (hy0 + hy1)))
    handle = [float(B.side_half(hz, hy)) + 0.02, hy, hz]
    door_t = 0.10                                    # door thickness, skin to trim (design choice)
    plates = car['parts']
    pf = plates['plate_f'].data.vertices
    pr = plates['plate_r'].data.vertices
    y_pf = float(np.mean([v.co.z for v in pf]))
    y_pr = float(np.mean([v.co.z for v in pr]))
    sp = car['steer_pivot']
    return {
        'head': [r((sx * xh, y_head, end_z(B, xh, y_head, 'front'))) for sx in (1, -1)],
        'tail': [r((sx * xt, yt, end_z(B, xt, yt, 'rear'))) for sx in (1, -1)],
        'tailY': r((ty0, ty1)), 'tailXi': round(D.TAIL_INNER_X, 5),
        'plateF': round(y_pf, 5), 'plateR': round(y_pr, 5),
        'steer': r((sp[0], sp[1], sp[2], STEER_RAKE)),
        'seat': r(car['seat']),
        'sign': r(car['sign_top']),
        'wheels': [{'x': round(sx * tr / 2, 5), 'z': round(z, 5), 'front': z > 0}
                   for z, tr in ((D.Z_FA, D.TRACK_F), (D.Z_RA, D.TRACK_R)) for sx in (1, -1)],
        'zF': round(D.L / 2, 5), 'zR': round(-D.L / 2, 5), 'W2': round(D.W / 2, 5), 'zBp': round(z_b, 5),
        'beltY': round(float(B.belt(z_b)), 5),
        'door': {'zHinge': round(z_hinge, 5), 'zRear': round(z_b, 5), 'yHinge': 0.0,
                 'xHinge': round(float(B.side_half(z_hinge, 0.6)) - 0.03, 5), 'handle': r(handle),
                 'pull': r((handle[0] - door_t - 0.05, handle[1] - 0.08, handle[2] + 0.22)), 'len': round(z_hinge - z_b, 5)},
    }


if __name__ == '__main__':
    main()
