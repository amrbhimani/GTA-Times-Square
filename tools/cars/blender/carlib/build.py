"""Assemble a car in the current Blender scene from a design module."""
import time

import bpy

from . import mesh as M
from . import panels
from . import parts as P
from . import interior as I
from . import wheel as WH
from .shell import BodyShape, build_half, Y_FLOOR


def srgb_to_linear(c):
    return tuple(x / 12.92 if x <= 0.04045 else ((x + 0.055) / 1.055) ** 2.4 for x in c)


def material(name, color, rough=0.4, metal=0.0, coat=0.0, alpha=1.0, slot=None, vc=False, far=None, ao=True):
    """a material of the car: a preview look for Blender, and how the game draws it.

    slot  the game's material slot (car_model.gd / src/vehicles/materials.js); default: the name
    vc    True: the game material is white and takes its colour from the vertex colours (matte, metal, lampsOff), so
          the export writes this colour (linear) times the baked occlusion; False: the game material has its own colour
          and the vertex colour is the occlusion alone
    far   the slot in the far level of detail ('lampsOff' for lamps, None: as `slot`, '' : left out)
    ao    whether the baked occlusion darkens it (not glass, lamps and chrome: their few large faces have their vertices
          at the edges, tucked under the body, so per-vertex occlusion would blacken the whole part)
    """
    m = bpy.data.materials.get(name) or bpy.data.materials.new(name)
    m.use_nodes = True
    p = m.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = (*color, 1)
    p.inputs['Roughness'].default_value = rough
    p.inputs['Metallic'].default_value = metal
    p.inputs['Coat Weight'].default_value = coat
    p.inputs['Coat Roughness'].default_value = 0.03
    if alpha < 1.0:
        p.inputs['Alpha'].default_value = alpha
        m.surface_render_method = 'BLENDED'
    m['slot'] = slot or name
    m['vc'] = list(color) if vc else [1.0, 1.0, 1.0]
    m['far'] = (slot or name) if far is None else far
    m['mid'] = '' if far == '' else (slot or name)        # (lod_mid: the near slots, less what the far level leaves out)
    m['base'] = list(color)
    m['ao'] = ao
    return m


def materials(D):
    lamp = dict(rough=0.08, far='lampsOff', ao=False)
    return {
        'paint': material('paint', srgb_to_linear(D.PAINT_SRGB), rough=0.32, coat=1.0),
        'matte': material('matte', (0.012, 0.012, 0.012), rough=0.75, vc=True),
        'trim': material('trim', (0.006, 0.006, 0.006), rough=0.12, coat=0.6),
        'glass': material('glass', (0.02, 0.025, 0.025), rough=0.02, alpha=0.45, ao=False),
        'metal': material('metal', (0.85, 0.85, 0.85), rough=0.06, metal=1.0, vc=True, ao=False),
        'rubber': material('rubber', (0.022, 0.022, 0.022), rough=0.88, slot='matte', vc=True),
        'steel_black': material('steel_black', (0.010, 0.010, 0.010), rough=0.35, coat=0.3, slot='trim'),
        'iron': material('iron', (0.30, 0.29, 0.28), rough=0.45, metal=1.0, slot='metal', vc=True),
        'caliper': material('caliper', (0.05, 0.05, 0.05), rough=0.6, metal=0.5, slot='matte', vc=True),
        # (the clear headlamp cover: the game's near-invisible 'clear' glass; nothing at the far level of detail)
        'lens': material('lens', (0.9, 0.9, 0.9), rough=0.02, alpha=0.12, slot='clear', far='', ao=False),
        'lamp_head': material('lamp_head', (0.9, 0.9, 0.88), metal=1.0, **lamp),
        'lamp_ind': material('lamp_ind', (0.9, 0.38, 0.02), alpha=0.85, **lamp),
        'lamp_tail': material('lamp_tail', (0.45, 0.01, 0.01), alpha=0.85, **lamp),
        'lamp_brake': material('lamp_brake', (0.50, 0.01, 0.012), alpha=0.85, **lamp),
        'lamp_rev': material('lamp_rev', (0.85, 0.85, 0.85), alpha=0.3, **lamp),
        'plate': material('plate', (0.85, 0.75, 0.25), rough=0.4, ao=False),
        'plate_r': material('plate_r', (0.85, 0.75, 0.25), rough=0.4, far='plate', ao=False),
        'taxi_sign': material('taxi_sign', (0.95, 0.62, 0.12), rough=0.2, far='lampsOff', ao=False),
        # lettering from the game's decal atlas (the cell is named after the colon)
        'decal_cab': material('decal_cab', (0.01, 0.01, 0.01), rough=0.4, slot='decal:cab', ao=False),
        # the cabin (only seen through the glass, so left out of the lower levels of detail)
        'seat': material('seat', (0.035, 0.034, 0.032), rough=0.9, slot='matte', vc=True, far=''),
        'dash': material('dash', (0.016, 0.016, 0.017), rough=0.6, slot='matte', vc=True, far=''),
        'carpet': material('carpet', (0.02, 0.02, 0.02), rough=0.95, slot='matte', vc=True, far=''),
        'screen': material('screen', (0.6, 0.62, 0.62), rough=0.05, alpha=0.15, slot='glass', far='', ao=False),
    }


def build_wheel(D, M):
    """one wheel's parts at the wheel origin (outer face +x), each with its material"""
    parts = {'tyre': (WH.tyre(D), 'rubber'), 'rim': (WH.rim(), 'steel_black'), 'cap': (WH.nuts_and_cap(), 'metal')}
    disc, cal = WH.brake()
    parts['disc'] = (disc, 'iron')
    parts['caliper'] = (cal, 'caliper')
    out = {}
    for name, (ob, m) in parts.items():
        ob.name = ob.data.name = 'wheel_' + name
        ob.data.materials.clear()
        ob.data.materials.append(M[m])
        for p in ob.data.polygons:
            p.use_smooth = True
        ob.data.set_sharp_from_angle(angle=0.6)
        out[name] = ob
    return out


def place_wheels(D, wheel):
    """preview: the wheel's parts at the four corners (the game places them itself from wheelPlacements)"""
    import math
    for side in (1, -1):
        for z, track in ((D.Z_FA, D.TRACK_F), (D.Z_RA, D.TRACK_R)):
            for name, ob in wheel.items():
                c = ob.copy()
                bpy.context.scene.collection.objects.link(c)
                c.location = tuple(M.to_bl((side * track / 2, D.WR, z)))
                c.rotation_euler = (0.0, 0.0, 0.0 if side > 0 else math.pi)
    for ob in wheel.values():
        ob.hide_render = True


def build_shell(D, res=1.0):
    B = BodyShape(D, res=res)
    V, Q, regions, floor, info = build_half(B)
    ob = M.mesh_object('shell', V, Q)
    M.mirror_weld(ob)
    M.fill_floor(ob, Y_FLOOR)
    nb, nm = M.boundary_edge_count(ob)
    if nb or nm:
        raise RuntimeError(f'body shell is not closed: {nb} boundary edges, {nm} non-manifold edges')
    return ob, B, info


def check_envelope(D, parts):
    """every part lies inside the car's envelope (the mirrors and the roof sign stick out of the body's box by design)"""
    import numpy as np
    lo = np.array([-D.W / 2 - 0.22, -0.01, -D.L / 2 - 0.03])
    hi = np.array([D.W / 2 + 0.22, D.H + 0.20, D.L / 2 + 0.03])
    bad = []
    for name, ob in parts.items():
        if not ob.data.vertices:
            bad.append(f'{name}: empty')
            continue
        co = M.from_bl(np.array([v.co[:] for v in ob.data.vertices]))
        a, b = co.min(0), co.max(0)
        if (a < lo).any() or (b > hi).any():
            bad.append(f'{name}: {np.round(a, 3).tolist()} .. {np.round(b, 3).tolist()}')
    if bad:
        raise RuntimeError('parts outside the car envelope (a boolean went wrong?):\n  ' + '\n  '.join(bad))


def build_car(D, stage='full', preview=False):
    t0 = time.time()
    shell, B, info = build_shell(D)
    mats = materials(D)
    print(f'[car] shell: {len(shell.data.vertices)} verts, {len(shell.data.polygons)} faces ({time.time() - t0:.1f} s)')
    if stage == 'shell':
        shell.data.materials.append(mats['paint'])
        return dict(parts={'shell': shell})
    wheel = build_wheel(D, mats)
    if preview:
        place_wheels(D, wheel)
    wt = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in wheel.values())
    print(f'[car] wheel: {wt} triangles ({time.time() - t0:.1f} s)')
    parts, C = panels.build_body(D, B, shell, mats)
    parts.update(P.headlamps(D, B, C, shell, mats))
    parts.update(P.taillamps(D, B, C, shell, mats))
    parts.update(P.grille(D, B, shell, mats))
    parts.update(P.intake(D, B, shell, mats))
    parts.update(P.plates(D, B, mats))
    parts.update(P.mirrors(D, B, C, mats))
    parts.update(P.handles(D, B, shell, mats))
    parts.update(P.wipers(D, B, C, shell, mats))
    sign, sign_top = P.roof_sign(D, B, mats)
    parts.update(sign)
    parts.update(P.sign_text(sign_top, mats))
    parts.update(P.livery(D, B, mats))
    cab, steer, steer_pivot, seat = I.cabin(D, B, mats)
    parts.update(cab)
    parts['steer'] = steer
    shell.hide_render = True
    shell.hide_viewport = True
    check_envelope(D, parts)
    tris = sum(sum(len(p.vertices) - 2 for p in o.data.polygons) for o in parts.values())
    print(f'[car] body: {len(parts)} parts, {tris} triangles ({time.time() - t0:.1f} s)')
    return dict(parts=parts, wheel=wheel, shell=shell, B=B, C=C, mats=mats, steer_pivot=steer_pivot, seat=seat,
                sign_top=sign_top)
