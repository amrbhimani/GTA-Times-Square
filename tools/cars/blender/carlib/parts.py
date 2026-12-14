"""The parts that go on the cut body: lamps, grille, intake insert, number plates, mirrors, door handles, wipers, the roof sign.

Lamps are built the way real ones are: a lens that continues the body surface across the lamp opening, and behind it a
chrome housing (a tray following the surface 6 to 9 cm deep) with the reflector bowls and the bulbs. The lens and the lit
surfaces carry the game's lamp material slots, so car_model.gd lights them.

Sizes not read from the design module are design choices and say so.
"""
import os

import bmesh
import bpy
import numpy as np

from . import mesh as MS
from . import solids as S
from .panels import FAR, GAP_X0, box, grow, piece, sheet

PLATE = (0.305, 0.152)        # North American number plate, 12 x 6 in


# ---- the body outline at a point ----------------------------------------------------------------------------------------
def end_z(B, x, y, end):
    """z of the body's front (end='front') or rear outline at height y, |x| across"""
    kind = 0 if end == 'front' else 2
    lo, hi = 0.0, np.pi / 2
    for _ in range(50):
        mid = 0.5 * (lo + hi)
        xm, _ = B.outline(kind, mid, y)
        if float(xm) > abs(x):
            lo = mid
        else:
            hi = mid
    return float(B.outline(kind, 0.5 * (lo + hi), y)[1])


def set_material(ob, mat):
    ob.data.materials.clear()
    ob.data.materials.append(mat)
    for p in ob.data.polygons:
        p.material_index = 0
    return ob


def planar_uv(ob, uv_of, facing):
    """uv from game-frame points (uv_of(q) -> (u, v)) on the faces that look along `facing`; the rest get (0, 0)"""
    me = ob.data
    uv = me.uv_layers.new(name='uv') if not me.uv_layers else me.uv_layers[0]
    co = np.array([v.co[:] for v in me.vertices])
    g = np.stack([co[:, 0], co[:, 2], -co[:, 1]], 1)       # Blender -> game frame
    f = np.asarray(facing, float)
    for p in me.polygons:
        n = np.array([p.normal.x, p.normal.z, -p.normal.y])
        ok = float(n @ f) > 0.7
        for li in p.loop_indices:
            uv.data[li].uv = uv_of(g[me.loops[li].vertex_index]) if ok else (0.0, 0.0)


def superquad(name, c, size, e=0.3, n=24, coll=None):
    """a rounded box (superquadric) centred on c with full size (sx, sy, sz); e -> 0 is a box, 1 an ellipsoid"""
    th = np.linspace(-np.pi / 2, np.pi / 2, n // 2 + 1)
    ph = np.linspace(-np.pi, np.pi, n, endpoint=False)
    f = lambda w: np.sign(w) * np.abs(w) ** e
    ct = np.cos(th)
    ct[[0, -1]] = 0.0                  # exact poles, so each pole ring welds to one vertex
    verts = []
    for cc, t in zip(ct, th):
        for p in ph:
            verts.append((f(cc) * f(np.cos(p)) * size[0] / 2, f(np.sin(t)) * size[1] / 2, f(cc) * f(np.sin(p)) * size[2] / 2))
    verts = np.array(verts) + np.asarray(c, float)
    faces = []
    m = len(ph)
    for i in range(len(th) - 1):
        for j in range(m):
            k = (j + 1) % m
            faces.append((i * m + j, i * m + k, (i + 1) * m + k, (i + 1) * m + j))
    return S.solid_from(name, verts, faces, coll)


# ---- lamps --------------------------------------------------------------------------------------------------------------
def _housing(shell, name, outline, x0, depth, M, mirror):
    """chrome tray behind a lamp lens: outer walls 3 mm, back plate from `depth` to depth + 3 cm"""
    def px(poly, g):
        ob = S.prism('k', grow(poly, g), 'x', x0, FAR)
        return _mirror_replace(ob) if mirror else ob
    tray = piece(shell, name, -0.004, depth + 0.03, M['metal'], [px(outline, 0.003)])
    inner = piece(shell, name + '_in', -0.004, depth, M['metal'], [px(outline, -0.001)])
    S.boolean(tray, [inner], 'DIFFERENCE')
    return tray


def headlamps(D, B, C, shell, M):
    out = {}
    for side, sx in (('L', 1), ('R', -1)):
        mir = sx < 0

        def px(poly, g=0.0, x0=D.HEADLAMP_INNER_X):
            ob = S.prism('k', grow(poly, g) if g else poly, 'x', x0, FAR)
            return _mirror_replace(ob) if mir else ob
        lens = piece(shell, f'headlens_{side}', -0.0005, 0.004, M['lens'], [px(C.head, 0.004)])
        amber = S.copy_object(lens, f'headamber_{side}')
        S.boolean(amber, [px(C.amber, 0.0, 0.80)], 'INTERSECT')
        S.boolean(lens, [px(C.amber, 0.0, 0.80)], 'DIFFERENCE')
        set_material(amber, M['lamp_ind'])
        tray = _housing(shell, f'headhousing_{side}', C.head, D.HEADLAMP_INNER_X, 0.05, M, mir)
        # two reflector bowls (low and high beam) cut into the back of the tray, each with a bulb and a chrome bulb shield
        bowls, bulbs = [], []
        y_mid = 0.5 * (float(np.min(C.head[:, 1])) + float(np.max(C.head[:, 1])))
        for x in (D.HEADLAMP_INNER_X + 0.095, D.HEADLAMP_INNER_X + 0.245):
            z = end_z(B, x, y_mid, 'front') - 0.045
            c = (sx * x, y_mid, z)
            bowls.append(superquad('bowl', c, (0.11, 0.10, 0.07), e=1.0, n=32))
            bulbs.append(superquad('bulb', (c[0], c[1], c[2] + 0.004), (0.022, 0.022, 0.03), e=1.0, n=16))
        S.boolean(tray, bowls, 'DIFFERENCE', cut_mat=M['lamp_head'])
        bulb = bulbs[0]
        S.boolean(bulb, bulbs[1:], 'UNION')
        set_material(bulb, M['lamp_head'])
        out.update({lens.name: lens, amber.name: amber, tray.name: tray, bulb.name: bulb})
    return out


def taillamps(D, B, C, shell, M):
    out = {}
    yb = float(np.min(D.zy(D.TAILLAMP_PX)[:, 1]))
    for side, sx in (('L', 1), ('R', -1)):
        mir = sx < 0

        def px(poly, g=0.0):
            ob = S.prism('k', grow(poly, g) if g else poly, 'x', D.TAIL_INNER_X, FAR)
            return _mirror_replace(ob) if mir else ob

        def bx(x0, x1, y0, y1):
            ob = box('k', x0, x1, y0, y1, -D.L, 0.0)
            return _mirror_replace(ob) if mir else ob
        lens = piece(shell, f'taillens_{side}', -0.0005, 0.004, M['lamp_brake'], [px(C.tail, 0.004)])
        # the side wrap glows as a tail / marker lamp, a clear reverse lamp in the lower inner corner (design choice from
        # the reference photos), the rest is the brake / tail lamp
        wrap = S.copy_object(lens, f'tailwrap_{side}')
        S.boolean(wrap, [bx(0.93, FAR, 0.0, 2.0)], 'INTERSECT')
        rev = S.copy_object(lens, f'tailrev_{side}')
        S.boolean(rev, [bx(D.TAIL_INNER_X - 0.01, D.TAIL_INNER_X + 0.11, yb - 0.01, yb + 0.065)], 'INTERSECT')
        S.boolean(lens, [bx(0.93, FAR, 0.0, 2.0), bx(D.TAIL_INNER_X - 0.01, D.TAIL_INNER_X + 0.11, yb - 0.01, yb + 0.065)],
                  'DIFFERENCE')
        set_material(wrap, M['lamp_tail'])
        set_material(rev, M['lamp_rev'])
        tray = _housing(shell, f'tailhousing_{side}', C.tail, D.TAIL_INNER_X, 0.04, M, mir)
        out.update({lens.name: lens, wrap.name: wrap, rev.name: rev, tray.name: tray})
    return out


# ---- grille and intake ----------------------------------------------------------------------------------------------------
HEX = 0.026          # honeycomb cell across the flats (design choice from the photos: about 35 cells across the grille)
HEX_WALL = 0.005


def grille(D, B, shell, M):
    g = D.GRILLE
    rect = S.rounded_rect(-g['half_w'], g['half_w'], g['bottom'], g['top'], g['r'])
    z0, z1 = D.L / 2 - 0.35, D.L / 2 + 0.5
    surround = piece(shell, 'grille_surround', 0.006, 0.016, M['metal'],
                     [S.prism('k', grow(rect, 0.010), 'z', z0, z1)], [S.prism('c', grow(rect, -0.006), 'z', z0, z1)])
    mesh = piece(shell, 'grille_mesh', -0.018, 0.012, M['matte'], [S.prism('k', grow(rect, 0.004), 'z', z0, z1)])
    # honeycomb: hexagonal holes on a staggered grid
    holes = []
    r = (HEX - HEX_WALL) / np.sqrt(3)
    hexa = np.array([(r * np.cos(a), r * np.sin(a)) for a in np.radians([30, 90, 150, 210, 270, 330])])
    dx, dy = HEX, HEX * np.sqrt(3) / 2
    row = 0
    y = g['bottom'] + 0.010
    while y < g['top'] - 0.008:
        x = -g['half_w'] + (0.0 if row % 2 else dx / 2)
        while x < g['half_w']:
            holes.append(hexa + (x, y))
            x += dx
        y += dy
        row += 1
    cut = [S.prism(f'h{i}', h, 'z', z0, z1) for i, h in enumerate(holes)]
    S.boolean(mesh, cut, 'DIFFERENCE')
    # the dark radiator face behind the honeycomb: a flat panel 10 cm behind the opening
    zb = end_z(B, 0.0, 0.5 * (g['bottom'] + g['top']), 'front') - 0.10
    back = S.prism('grille_back', grow(rect, 0.03), 'z', zb - 0.01, zb)
    set_material(back, M['matte'])
    return {surround.name: surround, mesh.name: mesh, back.name: back}


def intake(D, B, shell, M):
    i = D.INTAKE
    rect = S.rounded_rect(-i['half_w'], i['half_w'], i['bottom'], i['top'], i['r'])
    z0, z1 = D.L / 2 - 0.35, D.L / 2 + 0.5
    back = piece(shell, 'intake_back', -0.025, 0.008, M['matte'], [S.prism('k', grow(rect, 0.006), 'z', z0, z1)])
    slats = []
    n = int(round(2 * i['half_w'] / 0.055))
    for k in range(n):
        x = -i['half_w'] + (k + 0.5) * 2 * i['half_w'] / n
        slats.append(S.prism(f's{k}', [(x - 0.004, i['bottom'] - 0.01), (x + 0.004, i['bottom'] - 0.01),
                                       (x + 0.004, i['top'] + 0.01), (x - 0.004, i['top'] + 0.01)], 'z', z0, z1))
    slat = piece(shell, 'intake_slats', -0.003, 0.024, M['matte'], slats)
    return {back.name: back, slat.name: slat}


# ---- number plates ----------------------------------------------------------------------------------------------------
def plates(D, B, M):
    """front plate on the bumper face above the intake, rear plate on the boot applique between the lamps, each on a black
    holder; the plate's face carries uv 0..1 as read by someone facing it (the game picks the plate's cell of its atlas)"""
    out = {}
    w, h = PLATE
    yf = D.INTAKE['top'] + 0.010 + h / 2
    yr = 0.5 * (D.REAR_PLATE_Y[0] + D.REAR_PLATE_Y[1])
    for name, y, end, sg, slot in (('plate_f', yf, 'front', 1.0, 'plate'), ('plate_r', yr, 'rear', -1.0, 'plate_r')):
        zs = [end_z(B, x, y + dy, end) for x in (0.0, w / 2 + 0.01) for dy in (-h / 2, 0.0, h / 2)]
        z_face = max(zs) if sg > 0 else min(zs)          # the outermost point of the body behind the plate
        holder = box(name + '_holder', -w / 2 - 0.008, w / 2 + 0.008, y - h / 2 - 0.008, y + h / 2 + 0.008,
                     z_face - sg * 0.02, z_face + sg * 0.006)
        set_material(holder, M['matte'])
        plate = box(name, -w / 2, w / 2, y - h / 2, y + h / 2, z_face + sg * 0.006, z_face + sg * 0.009)
        set_material(plate, M[slot])
        # facing the front plate, the car's left (+x) is on your right; facing the rear plate, on your left
        planar_uv(plate, lambda q, sg=sg, y=y: ((w / 2 + sg * q[0]) / w, (q[1] - (y - h / 2)) / h), (0.0, 0.0, sg))
        out[name] = plate
        out[name + '_holder'] = holder
    return out


# ---- mirrors, handles, wipers ---------------------------------------------------------------------------------------------
def mirrors(D, B, C, M):
    """door mirrors on the sail at the front of each front door window: a black housing on a short arm, the glass facing back
    (housing 19 x 13 x 9 cm, design choice from the photos)"""
    out = {}
    z = float(D.zmap(352.0))
    y = float(D.ymap(70.0))
    x_skin = float(B.side_half(z, y)) - 0.03
    for side, sx in (('L', 1), ('R', -1)):
        c = (sx * (x_skin + 0.15), y + 0.015, z)
        house = superquad(f'door_{side}_mirror', c, (0.19, 0.13, 0.09), e=0.35, n=32)
        arm = superquad('arm', (sx * (x_skin + 0.035), y - 0.01, z + 0.005), (0.09, 0.05, 0.05), e=0.5, n=16)
        S.boolean(house, [arm], 'UNION')
        set_material(house, M['matte'])
        glass = superquad(f'door_{side}_mirrorglass', (c[0], c[1], c[2] - 0.043), (0.165, 0.105, 0.012), e=0.3, n=24)
        set_material(glass, M['metal'])
        out[house.name] = house
        out[glass.name] = glass
    return out


def handles(D, B, shell, M):
    """pull handles: a black bar standing proud of the door skin, shaped to it (the front pair goes with the doors)"""
    out = {}
    for name, (x0, x1, y0, y1) in (('front', D.HANDLE_FRONT_PX), ('rear', D.HANDLE_REAR_PX)):
        z0, z1 = float(D.zmap(x1)), float(D.zmap(x0))
        ya, yb = float(D.ymap(y1)), float(D.ymap(y0))
        outline = S.rounded_rect(z0, z1, ya, yb, 0.4 * (yb - ya))
        for side, sx in (('L', 1), ('R', -1)):
            cut = S.prism('k', outline, 'x', 0.8, FAR)
            if sx < 0:
                cut = _mirror_replace(cut)
            n = f'door_{side}_handle' if name == 'front' else f'handle_rear_{side}'
            out[n] = piece(shell, n, 0.016, 0.016, M['matte'], [cut])
    return out


def wipers(D, B, C, shell, M):
    """two wipers parked along the foot of the windscreen, both pointing to the right (design choice: the usual tandem
    layout of a left-hand-drive car)"""
    out = {}
    zf = float(D.zmap(306.0))
    for k, (x0, x1) in enumerate(((0.58, -0.04), (0.02, -0.60))):
        blade = [(x0, zf - 0.035), (x1, zf - 0.050), (x1, zf - 0.068), (x0, zf - 0.053)]
        arm = [(x0 + 0.02, zf + 0.03), (x0 + 0.04, zf + 0.012), (0.5 * (x0 + x1), zf - 0.045), (0.5 * (x0 + x1) - 0.03, zf - 0.03)]
        a = piece(shell, f'wiper{k}', 0.024, 0.016, M['matte'], [S.prism('k', blade, 'y', C.ws_y0 - 0.06, FAR + 1)])
        b = piece(shell, f'wiperarm{k}', 0.034, 0.008, M['matte'], [S.prism('k', arm, 'y', C.ws_y0 - 0.1, FAR + 1)])
        out[a.name] = a
        out[b.name] = b
    return out


def _mirror_replace(ob):
    m = S.mirror_x(ob.name + 'R', ob)
    bpy.data.objects.remove(ob)
    return m


# ---- roof sign ----------------------------------------------------------------------------------------------------------
SIGN = dict(w=0.48, h=0.11, d=0.15, base=0.03)   # across, tall, front to back, the feet (design choice from the photos)


def roof_sign(D, B, M):
    """the medallion roof light: a black box across the car on two feet, a black display panel on its front and back
    (the lit letters are sign_text)"""
    z = float(D.zmap(472.0))
    y_roof = float(B.yc(z))
    y0 = y_roof + SIGN['base']
    w, h, d = SIGN['w'], SIGN['h'], SIGN['d']
    body = S.prism('sign', S.rounded_rect(-w / 2, w / 2, z - d / 2, z + d / 2, 0.025), 'y', y0, y0 + h)
    set_material(body, M['trim'])
    feet = []
    for sx in (-1, 1):
        feet.append(S.prism('foot', S.rounded_rect(sx * w * 0.32 - 0.03, sx * w * 0.32 + 0.03, z - d * 0.42, z + d * 0.42, 0.01),
                            'y', y_roof - 0.02, y0 + 0.002))
    S.boolean(feet[0], feet[1:], 'UNION')
    set_material(feet[0], M['matte'])
    feet[0].name = 'sign_feet'
    out = {'sign': body, 'sign_feet': feet[0]}
    for name, sg in (('sign_front', 1.0), ('sign_back', -1.0)):
        zf = z + sg * d / 2
        panel = box(name, -w / 2 + 0.02, w / 2 - 0.02, y0 + 0.012, y0 + h - 0.012, zf - sg * 0.004, zf + sg * 0.003)
        set_material(panel, M['trim'])
        out[name] = panel
    return out, (0.0, y0 + h, z)


# ---- livery ---------------------------------------------------------------------------------------------------------------
# The game's decal atlas (src/vehicles/materials.js decalAtlas) holds the lettering: a decal mesh carries uv 0..1 over its
# cell, and the material's slot 'decal:<cell>' names the cell (tools/godot-export/vehicles.js maps it into the atlas).
# The cab company's name along each front door, under the handle (design choice: the old taxi's livery, our own name).
LIVERY = dict(z0=-0.05, z1=0.85, y=0.66, h=0.18, lift=0.002)


def _decal_patch(name, pts, uv, M, mat):
    """a decal: a grid of game-frame points (nu x nv, u across the lettering, v up) facing outward, uv per point"""
    nu, nv = pts.shape[:2]
    verts = pts.reshape(-1, 3)
    faces = [(i * nv + j, i * nv + j + 1, (i + 1) * nv + j + 1, (i + 1) * nv + j) for i in range(nu - 1) for j in range(nv - 1)]
    ob = MS.mesh_object(name, verts, faces)
    me = ob.data
    lay = me.uv_layers.new(name='uv')
    flat = uv.reshape(-1, 2)
    for li, lp in enumerate(me.loops):
        lay.data[li].uv = tuple(flat[lp.vertex_index])
    set_material(ob, M[mat])
    return ob


def livery(D, B, M):
    L = LIVERY
    out = {}
    nu, nv = 24, 4
    zs = np.linspace(L['z1'], L['z0'], nu)                        # (u runs rearward: left to right seen from the left)
    ys = np.linspace(L['y'] - L['h'] / 2, L['y'] + L['h'] / 2, nv)
    for side, sg in (('L', 1.0), ('R', -1.0)):
        zz = zs if sg > 0 else zs[::-1]                          # (seen from the right, left to right runs forward)
        pts = np.array([[(sg * (B.side_half(z, y) + L['lift']), y, z) for y in ys] for z in zz])
        uv = np.array([[(i / (nu - 1), j / (nv - 1)) for j in range(nv)] for i in range(nu)])
        if sg < 0:
            pts = pts[:, ::-1]                                     # (keep the faces turned outward)
            uv = uv[:, ::-1]
        out[f'door_{side}_decal'] = _decal_patch(f'door_{side}_decal', pts, uv, M, 'decal_cab')
    return out


# The roof sign's display, after the photos: "OFF" over "DUTY" at each end, the medallion number in the middle, as raised
# letters that light at night (the game's taxi_sign lamp) on a black face. The number is our cab's (MERIDIAN CAB 47);
# the letters are Inter (SIL Open Font License 1.1), the font Blender ships in its datafiles.
SIGN_TEXT = dict(number='4M47', number_h=0.046, end_h=0.021, end_x=0.165, lift=0.0015)


def _text_points(text, height):
    """the filled outline of `text` in Inter, centred, letters `height` tall (cap height): game-frame (x right, y up)
    vertices and faces in the plane z = 0"""
    path = os.path.join(bpy.utils.system_resource('DATAFILES'), 'fonts', 'Inter.woff2')
    if not os.path.exists(path):
        raise RuntimeError(f'Inter not found in Blender\'s datafiles ({path!r}): the roof sign needs it (tools/cars/README.md)')
    cu = bpy.data.curves.new('txt', 'FONT')
    cu.font = bpy.data.fonts.load(path, check_existing=True)
    cu.body = text
    cu.align_x, cu.align_y = 'CENTER', 'CENTER'
    cu.fill_mode = 'FRONT'
    cu.resolution_u = 3
    ob = bpy.data.objects.new('txt', cu)
    bpy.context.scene.collection.objects.link(ob)
    me = bpy.data.meshes.new_from_object(ob.evaluated_get(bpy.context.evaluated_depsgraph_get()))
    co = np.array([v.co[:] for v in me.vertices])
    faces = [tuple(p.vertices) for p in me.polygons]
    bpy.data.objects.remove(ob)
    bpy.data.curves.remove(cu)
    bpy.data.meshes.remove(me)
    k = height / (co[:, 1].max() - co[:, 1].min())
    c = 0.5 * (co.min(0) + co.max(0))
    return (co[:, :2] - c[:2]) * k, faces


def sign_text(sign_top, M):
    x0, yt, z = sign_top
    T = SIGN_TEXT
    d, h = SIGN['d'], SIGN['h']
    yc = yt - h / 2
    pieces = [(T['number'], T['number_h'], 0.0, 0.0)]
    for sx in (-1.0, 1.0):
        for word, dy in (('OFF', 0.014), ('DUTY', -0.014)):
            pieces.append((word, T['end_h'], sx * T['end_x'], dy))
    out = {}
    for name, sg in (('sign_text_front', 1.0), ('sign_text_back', -1.0)):
        zf = z + sg * (d / 2 + 0.003 + T['lift'])        # (on the display panel's face)
        verts, faces = [], []
        for text, ht, cx, dy in pieces:
            pts, fs = _text_points(text, ht)
            base = len(verts)
            # seen from that end, left to right runs along +x at the front and -x at the back
            verts += [(sg * (cx + px), yc + dy + py, zf) for px, py in pts]
            faces += [tuple(base + i for i in (f if sg > 0 else f[::-1])) for f in fs]
        ob = MS.mesh_object(name, verts, faces, smooth=False)
        set_material(ob, M['taxi_sign'])
        out[name] = ob
    return out
