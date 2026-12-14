"""The cabin as seen through the glass: carpet, dashboard with the instrument hood, a split front bench, the taxi partition
(solid lower panel, clear upper screen) and the rear bench, and the steering wheel, which the game turns (an 'extra').

Layout from the design's stations (cowl, B pillar, rear window foot); sizes are design choices for a full-size sedan of
this kind (H-point about 0.55 m above the ground, wheel 38 cm across).
"""
import numpy as np

from . import solids as S
from .parts import set_material, superquad
from .wheel import revolve

STEER_R = 0.19            # rim radius (38 cm wheel)
STEER_RAKE = -0.40        # column angle from the horizontal, running forward and down (anchors.steer[3])
DRIVER_X = 0.40           # the driver sits on the left (+x); Vehicle.seat_local() puts him 0.4 m out in a car this wide


def _rounded(name, x0, x1, side_poly):
    """a cushion or panel: a side-view outline extruded across the car"""
    return S.prism(name, side_poly, 'x', x0, x1)


def cabin(D, B, M):
    out = {}
    z_cowl = B.z_cowl
    z_b = float(D.zmap(493.0))                 # B pillar
    z_bl = B.z_bl                              # rear window foot
    y_belt = float(B.belt(z_b))
    fy = 0.31                                  # cabin floor (body-on-frame: the floor sits well above the frame rails)
    # carpet
    floor = S.prism('cabin_floor', [(z_cowl - 0.05, fy - 0.02), (z_cowl - 0.05, fy), (z_bl + 0.25, fy), (z_bl + 0.25, fy - 0.02)],
                    'x', -0.84, 0.84)
    # dashboard: under the windscreen foot, its face 40 cm behind it, the knee bolster and the footwell below
    zd = z_cowl - 0.40
    dash = S.prism('dash', [(z_cowl + 0.02, y_belt - 0.02), (zd + 0.06, y_belt + 0.03), (zd, y_belt - 0.02), (zd - 0.02, y_belt - 0.20),
                            (zd + 0.05, fy + 0.30), (zd + 0.22, fy + 0.18), (z_cowl + 0.02, fy + 0.18)], 'x', -0.86, 0.86)
    hood = superquad('dash_hood', (DRIVER_X, y_belt + 0.03, zd + 0.06), (0.38, 0.09, 0.20), e=0.3)
    console = S.prism('console', [(zd + 0.02, fy + 0.30), (zd - 0.30, fy + 0.20), (zd - 0.30, fy), (zd + 0.02, fy)], 'x', -0.12, 0.12)
    S.boolean(dash, [hood, console], 'UNION')
    # front bench, split 60/40, and its backrest
    zs = z_b + 0.20
    seats = []
    for x0, x1 in ((0.03, 0.80), (-0.80, -0.03)):
        seats.append(_rounded('cush', x0, x1, [(zs + 0.30, fy + 0.20), (zs + 0.32, fy + 0.27), (zs - 0.18, fy + 0.25),
                                              (zs - 0.20, fy + 0.10), (zs + 0.25, fy + 0.10)]))
        seats.append(_rounded('back', x0, x1, [(zs - 0.14, fy + 0.25), (zs - 0.30, fy + 0.85), (zs - 0.38, fy + 0.86),
                                              (zs - 0.26, fy + 0.22)]))
        xc = 0.5 * (x0 + x1) + (0.07 if x0 > 0 else -0.07)
        seats.append(superquad('headrest', (xc * 1.0, fy + 0.93, zs - 0.36), (0.26, 0.15, 0.09), e=0.4))
    # rear bench
    zr = zs - 0.95
    seats.append(_rounded('rcush', -0.78, 0.78, [(zr + 0.32, fy + 0.18), (zr + 0.34, fy + 0.25), (zr - 0.16, fy + 0.24),
                                                (zr - 0.18, fy + 0.08), (zr + 0.28, fy + 0.08)]))
    seats.append(_rounded('rback', -0.80, 0.80, [(zr - 0.12, fy + 0.24), (zr - 0.30, fy + 0.78), (zr - 0.38, fy + 0.78),
                                                (zr - 0.24, fy + 0.20)]))
    shelf = S.prism('shelf', [(zr - 0.30, fy + 0.74), (z_bl - 0.02, fy + 0.70), (z_bl - 0.02, fy + 0.66), (zr - 0.34, fy + 0.70)],
                    'x', -0.82, 0.82)
    seats.append(shelf)
    S.boolean(seats[0], seats[1:], 'UNION')
    seat = seats[0]
    # the partition behind the front bench: a solid lower panel and a clear screen up to the headliner
    zp = zs - 0.42
    y_roof = float(B.yc(zp)) - 0.06
    lower = S.prism('partition', [(zp, fy), (zp, y_belt + 0.02), (zp - 0.03, y_belt + 0.02), (zp - 0.03, fy)], 'x', -0.84, 0.84)
    frame = S.prism('pframe', [(zp, y_belt), (zp, y_roof), (zp - 0.03, y_roof), (zp - 0.03, y_belt)], 'x', -0.80, 0.80)
    hole = S.prism('phole', [(zp + 0.1, y_belt + 0.04), (zp + 0.1, y_roof - 0.035), (zp - 0.1, y_roof - 0.035),
                             (zp - 0.1, y_belt + 0.04)], 'x', -0.74, 0.74)
    S.boolean(frame, [hole], 'DIFFERENCE')
    S.boolean(lower, [frame], 'UNION')
    screen = S.prism('partition_screen', [(zp - 0.012, y_belt + 0.03), (zp - 0.012, y_roof - 0.03), (zp - 0.018, y_roof - 0.03),
                                         (zp - 0.018, y_belt + 0.03)], 'x', -0.75, 0.75)
    for name, ob, mat in (('cabin_floor', floor, 'carpet'), ('dash', dash, 'dash'), ('seats', seat, 'seat'),
                          ('partition', lower, 'dash'), ('partition_screen', screen, 'screen')):
        ob.name = ob.data.name = name
        set_material(ob, M[mat])
        out[name] = ob
    steer, pivot = steering_wheel(M, (DRIVER_X, y_belt - 0.08, zd - 0.30))
    return out, steer, pivot, (DRIVER_X, fy + 0.84, zs - 0.12)


def steering_wheel(M, centre):
    """rim, three spokes and the hub, about the column axis (0, sin rake, cos rake) through `centre`"""
    ang = np.linspace(0, 2 * np.pi, 40, endpoint=False)
    sec = [(0.016 * np.cos(t), STEER_R + 0.016 * np.sin(t)) for t in np.linspace(0, 2 * np.pi, 10, endpoint=False)]
    v, f = revolve(sec, ang)
    rim = S.solid_from('steer_rim', v, f)
    hub = superquad('hub', (-0.03, 0.0, 0.0), (0.06, 0.13, 0.13), e=0.5)
    spokes = []
    for k, t in enumerate((np.pi / 2, -np.pi / 2, np.pi)):          # 9, 3 and 6 o'clock in the wheel plane
        d, n = np.array([np.cos(t), np.sin(t)]), np.array([-np.sin(t), np.cos(t)])
        quad = [0.04 * d + 0.012 * n, STEER_R * d + 0.012 * n, STEER_R * d - 0.012 * n, 0.04 * d - 0.012 * n]
        spokes.append(S.prism(f'spoke{k}', quad, 'x', -0.026, -0.012))
    S.boolean(rim, [hub] + spokes, 'UNION')
    # orient: the wheel was built about the x axis; turn x onto the column axis
    a = np.array([0.0, np.sin(STEER_RAKE), np.cos(STEER_RAKE)])
    x_new = a
    y_new = np.array([0.0, np.cos(STEER_RAKE), -np.sin(STEER_RAKE)])
    z_new = np.cross(x_new, y_new)
    R = np.stack([x_new, y_new, z_new], 1)          # columns: where local x, y, z go
    me = rim.data
    co = np.array([vv.co[:] for vv in me.vertices])
    g = np.stack([co[:, 0], co[:, 2], -co[:, 1]], 1) @ R.T + np.asarray(centre)
    for vv, p in zip(me.vertices, g):
        vv.co = (p[0], -p[2], p[1])
    me.update()
    rim.name = me.name = 'steer'
    set_material(rim, M['dash'])
    return rim, centre
