"""The painted body made real: the shell is thickened into sheet metal, then cut by solids for the window openings, the panel
gaps (doors, bonnet, boot lid, fuel filler door, bumper covers) and the lamp, grille and intake openings. The pieces that
cover openings (glass, the blacked-out window frames, the cowl panel, the boot applique, rubbing strips) are made from thin
sheets of the same surface cut to shape, so they follow the body exactly.

All 2D outlines come from the design module (side-view *_PX tables, front-view fractions); the depths and widths below are
design choices for sheet-metal construction at game scale.
"""
import bmesh
import bpy
import numpy as np

from . import solids as S
from .curves import Pchip

SKIN = 0.008          # body sheet thickness as modelled (real steel is 0.7 mm; this hides the inside at any angle)
GAP_W = 0.0045        # panel gap width (production cars: 3.5 - 5 mm)
GAP_X0 = 0.60         # side-view cutters start this far out from the centreline (clears the wheel well liners at 0.60)
FAR = 1.4             # far enough outside the body for any cutter


def signed_area(p):
    p = np.asarray(p)
    return 0.5 * float(np.sum(p[:, 0] * np.roll(p[:, 1], -1) - np.roll(p[:, 0], -1) * p[:, 1]))


def grow(poly, d):
    """offset a closed outline outward by d (inward when d < 0)"""
    p = S._clean(poly)
    return S._offset_line(p, -d if signed_area(p) > 0 else d, closed=True)


class Cutters:
    """the outlines of the openings and the panel gaps, in metres, for one design"""

    def __init__(self, D, B):
        self.D, self.B = D, B
        zm, ym = D.zmap, D.ymap
        self.zy = lambda pts: D.zy(pts)
        # ---- side glass: one opening per side (the mirror sail, both door windows, the vent glass and the pillars between
        # them are all blacked out on this car), bounded by the belt, the rear edge of the vent glass and the roof rail
        vent = D.zy(D.DLO_VENT_PX)
        zb = np.linspace(float(zm(320.0)), float(zm(657.5)), 60)
        bottom = np.stack([zb, B.belt(zb) + 0.003], 1)
        rear = vent[[1, 2, 3, 4, 5, 6, 7, 8]]                       # (657.5, 83.4) up the C pillar to (584, 19.6)
        zt = np.linspace(float(zm(584.0)), float(zm(323.0)), 80)
        top = np.stack([zt, B.rail(zt) - 0.004], 1)
        front = D.zy([(322, 75.0), (320, 81.6)])
        self.dlo = np.concatenate([bottom, rear, top, front])
        self.win_front = D.zy(D.DLO_FRONT_PX)
        self.win_rear = D.zy(D.DLO_REAR_PX)
        self.win_vent = vent
        self.z_b_split = float(zm(505.0))       # the front door frame ends in the middle of the B pillar
        # ---- windscreen and rear window, in plan, above a level cut at the glass foot
        self.ws = self._plan_glass(float(zm(441.0)), float(zm(298.0)))
        self.ws_y0 = float(B.yc(zm(301.0)))
        self.bl = self._plan_glass(float(zm(744.0)), float(zm(654.0)))
        self.bl_y0 = float(B.yc(zm(744.0)))
        # ---- bonnet: the gap runs across the cowl, along the wing tops and round the front edge
        self.z_cowl_gap = B.z_cowl + 0.09
        self.x_hood = (0.78, 0.84)              # bonnet half-width at the cowl and at the front (design choice from the photos)
        # ---- boot lid: across behind the rear window, along the rear wing tops, down the tail beside the lamps
        self.z_deck_gap = B.z_bl - 0.03
        self.x_deck = 0.74
        # ---- lamps (side-view outlines pushed 7 cm past the body so the cut clears the surface)
        self.head = self._push(D.zy(D.HEADLAMP_PX), +1)
        self.amber = D.zy(D.AMBER_PX)
        self.tail = self._push(D.zy(D.TAILLAMP_PX), -1)
        self.y_lamp_top_r = float(np.max(D.zy(D.TAILLAMP_PX)[:, 1]))
        # ---- bumper cover joints, round the ends of the car
        self.y_joint_f = float(ym(145.3))
        self.y_joint_r = float(ym(129.5))

    def _plan_glass(self, z_top, z_foot):
        """plan outline of a glass opening between two stations, inside the pillars"""
        B = self.B
        zs = np.linspace(z_foot, z_top, 40)
        x = B.x_rail(zs) - 0.060
        left = np.stack([x, zs], 1)
        right = np.stack([-x[::-1], zs[::-1]], 1)
        return np.concatenate([left, right])

    def _push(self, zy, sgn):
        """move the points of a side-view lamp outline that lie on the body's end out past it"""
        zy = zy.copy()
        zs = zy[:, 0]
        end = zs.max() if sgn > 0 else zs.min()
        lim = np.abs(zs - end) < 0.12
        zy[lim, 0] += sgn * 0.07 * (1 - np.abs(zs[lim] - end) / 0.12)
        k = np.argmax(zs) if sgn > 0 else np.argmin(zs)
        zy[k, 0] += sgn * 0.07
        return zy

    def waterline(self, y, end, z_stop):
        """plan polyline (x, z) of the body outline at height y round one end of the car, from the right side at z_stop to
        the left side at z_stop"""
        B = self.B
        kind = 0 if end == 'front' else 2
        zc = B.zcF if end == 'front' else B.zcR
        side_z = np.linspace(z_stop, zc, 30)[:-1]
        side = np.array([B.outline(1, z, y) for z in side_z]).reshape(-1, 2)
        ang = np.linspace(0.0, np.pi / 2, 60)
        quad = np.array([B.outline(kind, a, y) for a in ang]).reshape(-1, 2)
        left = np.concatenate([side, quad])                        # left side to the centre
        right = left * np.array([-1.0, 1.0])                       # right side to the centre
        return np.concatenate([right, left[::-1][1:]])

    # ---- cutting solids ---------------------------------------------------------------------------------------------
    def _both_sides(self, ob):
        return [ob, S.mirror_x(ob.name + '_R', ob)]

    @staticmethod
    def _clip_low(pts, y_min):
        """cut a top-to-bottom side-view polyline off where it drops below y_min"""
        p = np.asarray(pts, float)
        for i in range(1, len(p)):
            if p[i, 1] < y_min:
                t = (p[i - 1, 1] - y_min) / (p[i - 1, 1] - p[i, 1])
                return np.concatenate([p[:i], [p[i - 1] + (p[i] - p[i - 1]) * t]])
        return p

    def openings(self):
        """the solids that cut the openings: side glass, windscreen, rear window, lamps, grille, intake"""
        D, B = self.D, self.B
        obs = self._both_sides(S.prism('cut_dlo', self.dlo, 'x', GAP_X0, FAR))
        obs.append(S.prism('cut_ws', self.ws, 'y', self.ws_y0, FAR + 1))
        obs.append(S.prism('cut_bl', self.bl, 'y', self.bl_y0, FAR + 1))
        obs += self._both_sides(S.prism('cut_head', self.head, 'x', D.HEADLAMP_INNER_X, FAR))
        obs += self._both_sides(S.prism('cut_tail', self.tail, 'x', D.TAIL_INNER_X, FAR))
        g = D.GRILLE
        obs.append(S.prism('cut_grille', S.rounded_rect(-g['half_w'], g['half_w'], g['bottom'], g['top'], g['r']), 'z',
                           D.L / 2 - 0.35, D.L / 2 + 0.5))
        i = D.INTAKE
        obs.append(S.prism('cut_intake', S.rounded_rect(-i['half_w'], i['half_w'], i['bottom'], i['top'], i['r']), 'z',
                           D.L / 2 - 0.35, D.L / 2 + 0.5))
        return obs

    def gaps(self):
        """the panel gap solids"""
        D, B = self.D, self.B
        zm = D.zmap
        y_rk = D.Y_ROCKER + 0.012          # the doors stop 12 mm above the bottom of the body side: the sill shows below
        fd = self._clip_low(np.concatenate([D.zy([(321, 81.4), (305, 82)]), D.zy(D.GAP_FRONT_DOOR_PX[1:])]), y_rk - 0.003)
        bp = self._clip_low(np.concatenate([D.zy([(493.2, 80.5)]), D.zy(D.GAP_B_PX)]), y_rk - 0.003)
        rd = self._clip_low(np.concatenate([D.zy([(655.0, 82.6), (668, 85)]), D.zy(D.GAP_REAR_DOOR_PX[1:])]), y_rk - 0.003)
        rocker = np.array([[fd[-1, 0] + 0.002, y_rk], [rd[-1, 0] - 0.002, y_rk]])
        obs = []
        for name, line in (('gap_fd', fd), ('gap_b', bp), ('gap_rd', rd), ('gap_sill', rocker)):
            obs += self._both_sides(S.slab(name, line, GAP_W, 'x', GAP_X0, FAR))
        # fuel filler door, left rear wing only
        f = D.FUEL_DOOR
        obs.append(S.slab('gap_fuel', S.circle((f['z'], f['y']), f['r']), GAP_W * 0.8, 'x', 0.75, FAR, closed=True))
        # bonnet (the cut reaches only a little below the bonnet's front edge, so it never runs down the nose)
        hood = self.hood_outline()
        obs.append(S.slab('gap_hood', hood, GAP_W, 'y', self.y_hood_edge - 0.03, FAR, closed=True))
        # boot lid: along the wing tops and across behind the rear window; it meets the tail lamp openings and the bumper joint
        z_end = -D.L / 2 - 0.1
        xd = self.x_deck
        deck = [(xd, z_end), (xd, self.z_deck_gap), (-xd, self.z_deck_gap), (-xd, z_end)]
        obs.append(S.slab('gap_deck', deck, GAP_W, 'y', self.y_lamp_top_r - 0.012, FAR))
        # bumper covers
        obs.append(S.slab('gap_bumper_f', self.waterline(self.y_joint_f, 'front', D.Z_FA + 0.25), 0.08, 'y',
                          self.y_joint_f - GAP_W / 2, self.y_joint_f + GAP_W / 2))
        obs.append(S.slab('gap_bumper_r', self.waterline(self.y_joint_r, 'rear', D.Z_RA - 0.12), 0.08, 'y',
                          self.y_joint_r - GAP_W / 2, self.y_joint_r + GAP_W / 2))
        return obs

    def hood_outline(self):
        """the bonnet's gap line in plan, closed: across the cowl, up the left wing top, round the front, down the right"""
        B = self.B
        F = np.array([B.top_outline_point(k, v) for k, v in B.front_params(60, 0)])     # front edge of the top, centre -> 45 deg
        z_front = Pchip(F[:, 0], F[:, 2])
        xr, xf = self.x_hood
        self.y_hood_edge = float(Pchip(F[:, 0], F[:, 1])(xf))
        zf_corner = float(z_front(xf)) - 0.02
        zs = np.linspace(self.z_cowl_gap, zf_corner, 30)
        left = np.stack([xr + (xf - xr) * (zs - zs[0]) / (zs[-1] - zs[0]), zs], 1)
        xs = np.linspace(xf, 0.0, 40)[1:]
        front = np.stack([xs, z_front(xs) - 0.02], 1)
        half = np.concatenate([left, front])
        other = half[::-1][1:] * np.array([-1.0, 1.0])
        return np.concatenate([half, other])


# ---- sheets: thin solids lying on the body surface -------------------------------------------------------------------------
def sheet(shell, name, top, thick, mat, bounds=None):
    """a closed sheet whose outer face lies `top` outside the body surface (inside when negative), `thick` thick. With
    bounds (Blender-space (min, max) corners), only the part of the surface near that box is thickened: offsetting the
    whole closed shell inward by more than the radius of its tightest curves would fold the offset surface onto itself."""
    ob = S.copy_object(shell, name)
    ob.data.materials.clear()
    ob.data.materials.append(mat)
    for p in ob.data.polygons:
        p.material_index = 0
    if bounds is not None:
        lo, hi = bounds
        bm = bmesh.new()
        bm.from_mesh(ob.data)
        far = [f for f in bm.faces if not any(all(lo[i] <= v.co[i] <= hi[i] for i in range(3)) for v in f.verts)]
        bmesh.ops.delete(bm, geom=far, context='FACES')
        bm.to_mesh(ob.data)
        bm.free()
    return S.solidify(ob, thick, shell_from=-top)


def piece(shell, name, top, thick, mat, keep, cut=()):
    """the part of a sheet inside the solids `keep` (their union) and outside the solids `cut`"""
    keep = list(keep)
    if len(keep) > 1:
        S.boolean(keep[0], keep[1:], 'UNION')
    co = np.array([v.co[:] for v in keep[0].data.vertices])
    pad = 0.04 + abs(top) + thick
    ob = sheet(shell, name, top, thick, mat, (co.min(0) - pad, co.max(0) + pad))
    S.boolean(ob, keep[:1], 'INTERSECT')
    S.boolean(ob, cut, 'DIFFERENCE')
    return ob


def box(name, x0, x1, y0, y1, z0, z1):
    return S.prism(name, [(x0, y0), (x1, y0), (x1, y1), (x0, y1)], 'z', z0, z1)


def build_body(D, B, shell, M):
    """the cut body and its trim pieces. M: materials by slot name. Returns {name: object}; the front doors' pieces are
    named door_L_* / door_R_*."""
    C = Cutters(D, B)
    parts = {}
    # ---- the sheet-metal body
    body = S.copy_object(shell, 'body')
    body.data.materials.clear()
    body.data.materials.append(M['paint'])
    body.data.materials.append(M['matte'])          # the inside of the skin, seen through gaps and openings
    S.solidify(body, SKIN, mat_inner=1)
    cutters = C.openings() + C.gaps()
    for c in cutters:
        c.data.materials.append(M['matte'])
    S.boolean(body, cutters, 'DIFFERENCE')
    _blacken_underside(D, B, body, M)
    parts['body'] = body
    # ---- side glass, its blacked-out frame, split at the B pillar between the front door and the body
    for side, sx in (('L', 1.0), ('R', -1.0)):
        def px(name, poly, grow_by):
            ob = S.prism(name, grow(poly, grow_by), 'x', GAP_X0, FAR)
            return ob if sx > 0 else _flip(ob)
        frame = piece(shell, f'frame_{side}', -0.001, 0.003, M['trim'], [px('k', C.dlo, 0.015)],
                      [px('w1', C.win_front, 0.0), px('w2', C.win_rear, 0.0), px('w3', C.win_vent, 0.0)])
        front_half = box('fh', -FAR, FAR, 0.0, 2.0, C.z_b_split, D.L)
        door_frame = S.copy_object(frame, f'door_{side}_frame')
        S.boolean(door_frame, [front_half], 'INTERSECT', keep=True)
        S.boolean(frame, [front_half], 'DIFFERENCE')
        parts[f'door_{side}_frame'] = door_frame
        parts[f'frame_{side}'] = frame
        for name, poly in (('door_%s_glass', C.win_front), ('glass_rear_%s', C.win_rear), ('glass_vent_%s', C.win_vent)):
            n = name % side
            parts[n] = piece(shell, n, -0.005, 0.004, M['glass'], [px('g', poly, 0.008)])
    # ---- windscreen and rear window, each with a rubber surround over the edge of the glass
    for name, poly, y0 in (('windscreen', C.ws, C.ws_y0), ('backlight', C.bl, C.bl_y0)):
        parts[name] = piece(shell, name, -0.004, 0.005, M['glass'], [S.prism('k', grow(poly, 0.012), 'y', y0 - 0.012, FAR + 1)])
        parts[name + '_seal'] = piece(shell, name + '_seal', 0.0015, 0.006, M['matte'],
                                      [S.prism('k', grow(poly, 0.006), 'y', y0 - 0.006, FAR + 1)],
                                      [S.prism('c', grow(poly, -0.012), 'y', y0 + 0.012, FAR + 1)])
    # ---- the black cowl panel between the bonnet and the windscreen
    xc = 0.82
    cowl = [(-xc, C.z_cowl_gap - GAP_W), (xc, C.z_cowl_gap - GAP_W), (xc, float(D.zmap(296.0))), (-xc, float(D.zmap(296.0)))]
    parts['cowl'] = piece(shell, 'cowl', 0.0015, 0.006, M['matte'], [S.prism('k', cowl, 'y', 0.8, C.ws_y0 + 0.004)])
    # ---- the gloss black applique on the boot lid between the tail lamps, and the rear bumper's rubbing strip
    xa = D.TAIL_INNER_X - 0.004
    parts['applique'] = piece(shell, 'applique', 0.0015, 0.005, M['trim'],
                              [box('k', -xa, xa, C.y_joint_r + 0.006, C.y_lamp_top_r, -D.L / 2 - 0.5, -1.5)])
    parts['rub_r'] = piece(shell, 'rub_r', 0.007, 0.012, M['matte'],
                           [box('k', -FAR, FAR, D.Y_RUB_R[0], D.Y_RUB_R[1], -D.L / 2 - 0.5, D.Z_RA - D.ARCH_R - 0.03)])
    return parts, C


def _blacken_underside(D, B, body, M):
    """the floor, the turn-under below the sills and bumpers and the wheel well liners are black (underbody coating), not
    paint: every face below the bottom edge of the body side / nose / tail at its station"""
    from .shell import X_LINER
    me = body.data
    k = list(me.materials).index(M['matte'])
    paint = list(me.materials).index(M['paint'])
    for p in me.polygons:
        if p.material_index != paint:
            continue
        x, y, z = p.center.x, p.center.z, -p.center.y         # Blender -> game frame
        if z > B.zcF:
            y_edge = D.Y_FRONT_BOTTOM
        elif z < B.zcR:
            y_edge = D.Y_REAR_BOTTOM
        else:
            y_edge = B.bottom_y(1, z)
        in_arch = min(abs(z - D.Z_FA), abs(z - D.Z_RA)) < D.ARCH_R + 0.05
        if y < y_edge - 0.003 or (in_arch and abs(x) < max(X_LINER) + 0.02 and y < D.WR + D.ARCH_R + 0.02):
            p.material_index = k


def _flip(ob):
    m = S.mirror_x(ob.name + '_R', ob)
    bpy.data.objects.remove(ob)
    return m
