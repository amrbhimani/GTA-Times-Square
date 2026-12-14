"""Review renders of a car while it is being modelled (not part of the build output).

    blender -b --factory-startup --python tools/cars/blender/preview.py -- --car taxi --out <dir> [--views side,front,f34,r34,top]
            [--stage shell|full] [--size 1600x900] [--overlay]

side / front / rear / top are orthographic; with --overlay the traced reference lines are drawn in front of the side view (red), so
the shape can be checked against the blueprint numerically. f34 / r34 are perspective three-quarter views at eye level, set
like the reference photos.
"""
import importlib
import math
import os
import sys

import bpy
import numpy as np
from mathutils import Vector

HERE = os.path.dirname(os.path.abspath(__file__))
sys.path.insert(0, HERE)


def args():
    a = sys.argv[sys.argv.index('--') + 1:] if '--' in sys.argv else []
    o = {'car': 'taxi', 'out': '/tmp/car_preview', 'views': 'side,front,f34,r34,top', 'stage': 'full', 'size': '1600x900',
         'overlay': False, 'samples': '32', 'engine': 'eevee'}
    i = 0
    while i < len(a):
        k = a[i].lstrip('-')
        if i + 1 < len(a) and not a[i + 1].startswith('--'):
            o[k] = a[i + 1]; i += 2
        else:
            o[k] = True; i += 1
    return o


def setup_scene(o):
    sc = bpy.context.scene
    eng = [e.identifier for e in bpy.types.RenderSettings.bl_rna.properties['engine'].enum_items]
    if o['engine'] == 'cycles':
        sc.render.engine = 'CYCLES'
        sc.cycles.samples = int(o['samples'])
        sc.cycles.use_denoising = True
        try:
            prefs = bpy.context.preferences.addons['cycles'].preferences
            prefs.compute_device_type = 'METAL'
            prefs.get_devices()
            for d in prefs.devices:
                d.use = True
            sc.cycles.device = 'GPU'
        except Exception as e:  # noqa: BLE001  (CPU still renders)
            print('cycles gpu:', e)
    else:
        sc.render.engine = 'BLENDER_EEVEE' if 'BLENDER_EEVEE' in eng else eng[0]
    w, h = (int(v) for v in o['size'].split('x'))
    sc.render.resolution_x, sc.render.resolution_y = w, h
    sc.render.film_transparent = False
    sc.view_settings.view_transform = 'AgX'
    world = bpy.data.worlds.new('w')
    sc.world = world
    world.use_nodes = True
    nt = world.node_tree
    env = nt.nodes.new('ShaderNodeTexEnvironment')
    hdr = os.path.join(bpy.utils.system_resource('DATAFILES', path='studiolights/world'), o.get('hdri', 'city.exr'))
    env.image = bpy.data.images.load(hdr)
    bg = nt.nodes['Background']
    bg.inputs['Strength'].default_value = 1.0
    nt.links.new(env.outputs['Color'], bg.inputs['Color'])
    # ground
    bpy.ops.mesh.primitive_plane_add(size=60, location=(0, 0, 0))
    g = bpy.context.object
    gm = bpy.data.materials.new('ground')
    gm.use_nodes = True
    p = gm.node_tree.nodes['Principled BSDF']
    p.inputs['Base Color'].default_value = (0.09, 0.09, 0.09, 1)
    p.inputs['Roughness'].default_value = 0.8
    g.data.materials.append(gm)
    # sun
    sun = bpy.data.lights.new('sun', 'SUN')
    sun.energy = 3.0
    sun.angle = math.radians(2)
    so = bpy.data.objects.new('sun', sun)
    sc.collection.objects.link(so)
    so.rotation_euler = (math.radians(50), math.radians(10), math.radians(140))
    return sc


def camera(sc, loc, target, ortho=None, lens=50):
    cam = bpy.data.cameras.new('cam')
    ob = bpy.data.objects.new('cam', cam)
    sc.collection.objects.link(ob)
    ob.location = Vector(loc)
    d = Vector(target) - ob.location
    if abs(d.normalized().z) > 0.999:
        ob.rotation_euler = (0.0, 0.0, math.pi / 2)    # straight down: the car's length across the frame, nose to the left
    else:
        ob.rotation_euler = d.to_track_quat('-Z', 'Y').to_euler()
    if ortho:
        cam.type = 'ORTHO'
        cam.ortho_scale = ortho
    else:
        cam.lens = lens
    cam.clip_end = 200
    sc.camera = ob
    return ob


def bl(x, y, z):
    """game frame -> Blender"""
    return (x, -z, y)


VIEWS = {
    # name: (camera position (game frame), target, ortho scale or None, lens)
    'side': ((12.0, 0.75, 0.0), (0.0, 0.75, 0.0), 6.2, None),
    'front': ((0.0, 0.75, 12.0), (0.0, 0.75, 0.0), 2.6, None),
    'rear': ((0.0, 0.75, -12.0), (0.0, 0.75, 0.0), 2.6, None),
    'top': ((0.0, 12.0, 0.0), (0.0, 0.0, 0.0), 6.2, None),
    'f34': ((4.6, 1.05, 6.4), (0.0, 0.62, 0.35), None, 45),
    'r34': ((-3.9, 1.35, -6.6), (0.0, 0.7, -0.6), None, 45),
    'front_low': ((0.25, 0.75, 7.2), (0.0, 0.72, 0.0), None, 60),
    'cabin': ((2.4, 1.45, 0.6), (0.0, 0.85, -0.3), None, 32),
    'sign': ((0.5, 1.75, 1.6), (0.0, 1.55, 0.0), None, 40),
    'wheel': ((2.2, 0.45, 2.4), (0.8, 0.34, 1.61), None, 50),
    'lamp': ((1.6, 0.9, 4.2), (0.6, 0.72, 2.55), None, 50),
}


def overlay_objects(sc, D):
    """the traced side-view tables as thin red lines just outside the car's left side (seen by the side camera only)"""
    mat = bpy.data.materials.new('overlay')
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()
    em = nt.nodes.new('ShaderNodeEmission')
    em.inputs['Color'].default_value = (1.0, 0.05, 0.05, 1.0)
    em.inputs['Strength'].default_value = 4.0
    out = nt.nodes.new('ShaderNodeOutputMaterial')
    nt.links.new(em.outputs[0], out.inputs[0])
    x = D.W / 2 + 0.3
    lines = []
    for name in ('TOP_PX', 'NOSE_PX', 'TAIL_PX', 'BELT_PX', 'RAIL_PX', 'DLO_FRONT_PX', 'DLO_REAR_PX', 'DLO_VENT_PX',
                 'GAP_FRONT_DOOR_PX', 'GAP_B_PX', 'GAP_REAR_DOOR_PX', 'HEADLAMP_PX', 'TAILLAMP_PX', 'SAIL_PX'):
        lines.append([(x, y, z) for z, y in D.zy(getattr(D, name))])
    th = np.linspace(0, 2 * np.pi, 97)
    for za in (D.Z_FA, D.Z_RA):
        for r in (D.ARCH_R, D.WR):
            lines.append([(x, D.WR + r * np.sin(t), za + r * np.cos(t)) for t in th])
    obs = []
    for i, pts in enumerate(lines):
        cu = bpy.data.curves.new(f'ov{i}', 'CURVE')
        cu.dimensions = '3D'
        cu.bevel_depth = 0.004
        sp = cu.splines.new('POLY')
        sp.points.add(len(pts) - 1)
        for p, q in zip(sp.points, pts):
            p.co = (*bl(*q), 1.0)
        ob = bpy.data.objects.new(f'ov{i}', cu)
        ob.data.materials.append(mat)
        sc.collection.objects.link(ob)
        obs.append(ob)
    return obs


def main():
    o = args()
    os.makedirs(o['out'], exist_ok=True)
    bpy.ops.wm.read_factory_settings(use_empty=True)
    D = importlib.import_module('designs.' + o['car'])
    import carlib.build as build
    sc = setup_scene(o)
    build.build_car(D, stage=o['stage'], preview=True)   # (everything it builds is in the scene)
    ov = overlay_objects(sc, D) if o['overlay'] else []
    for v in o['views'].split(','):
        loc, tgt, ortho, lens = VIEWS[v]
        camera(sc, bl(*loc), bl(*tgt), ortho, lens or 50)
        path = os.path.join(o['out'], f"{o['car']}_{v}.png")
        sc.render.filepath = path
        for ob in ov:
            ob.hide_render = v != 'side'
        bpy.ops.render.render(write_still=True)
        print('wrote', path)


if __name__ == "__main__":
    main()
