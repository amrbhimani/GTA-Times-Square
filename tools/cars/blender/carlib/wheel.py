"""A road wheel: tyre, steel wheel, wheel nuts and centre cap, brake disc and caliper.

Wheel frame (the game's): the axle is the x axis, the outer face looks along +x (the car's left side; the game turns the right
wheels round), y up, z forward, origin at the wheel centre. Every part is a surface of revolution of a cross-section given as
(x, r) points: x across the wheel, r the radius.

Sizes: the tyre is the design's ISO size (section width, aspect ratio, rim diameter); the wheel is a 16 x 7 pressed-steel
wheel of the fleet package. The sections' shapes (sidewall bulge, shoulder round, rim flange, disc dish, vent holes) are
design choices drawn to standard tyre and wheel construction.
"""
import numpy as np

from . import solids as S

SEG = 128               # segments round the wheel
PITCHES = 32            # tread blocks round the tyre's shoulders


def revolve(prof, angles, closed=True):
    """surface of revolution of the (x, r) section about the x axis at the given angles (a full turn, not repeated)"""
    p = np.asarray(prof, float)
    nP, nA = len(p), len(angles)
    ca, sa = np.cos(angles), np.sin(angles)
    v = np.zeros((nA, nP, 3))
    v[:, :, 0] = p[None, :, 0]
    v[:, :, 1] = p[None, :, 1] * ca[:, None]
    v[:, :, 2] = p[None, :, 1] * sa[:, None]
    faces = []
    rows = nP if closed else nP - 1
    for a in range(nA):
        b = (a + 1) % nA
        for i in range(rows):
            j = (i + 1) % nP
            faces.append((a * nP + i, b * nP + i, b * nP + j, a * nP + j))
    return v.reshape(-1, 3), faces


def tyre_section(D):
    """closed (x, r) section of the tyre: inner bead, over the tread, outer bead, back across under the beads"""
    w, ar, rim = D.TYRE
    R = D.WR
    hw = w / 2000
    bead_r = rim * 0.0254 / 2 + 0.0063          # where the bead sits on the rim's seat, tucked behind the flange
    side_h = R - bead_r
    # half section, tread centre to outer bead: (x, r)
    half = [(0.000, R), (0.016, R), (0.017, R - 0.008), (0.027, R - 0.008), (0.028, R - 0.0005), (0.050, R - 0.0012),
            (0.051, R - 0.009), (0.061, R - 0.009), (0.062, R - 0.0018), (0.078, R - 0.0035),
            (hw - 0.020, R - 0.0080), (hw - 0.010, R - 0.0150), (hw - 0.004, R - 0.0260),
            (hw - 0.0005, R - 0.42 * side_h), (hw, R - 0.55 * side_h), (hw - 0.003, R - 0.72 * side_h),
            (hw - 0.010, R - 0.86 * side_h), (hw - 0.017, bead_r + 0.006), (hw - 0.020, bead_r)]
    half = np.array(half)
    outer = half
    inner = half[::-1] * np.array([-1.0, 1.0])
    return np.concatenate([inner, outer[1:]])


def tyre(D, coll=None):
    sec = tyre_section(D)
    # angles: per pitch a narrow groove across the shoulders, then the block
    per = 2 * np.pi / PITCHES
    a = []
    for k in range(PITCHES):
        a += [k * per, k * per + 0.16 * per, k * per + 0.24 * per, k * per + 0.62 * per]
    a = np.array(a)
    groove = np.tile([1.0, 1.0, 0.0, 0.0], PITCHES)
    v, f = revolve(sec, a)
    nP = len(sec)
    v = v.reshape(len(a), nP, 3)
    # sink the shoulder blocks' grooves (lateral grooves 3 mm deep from the outer circumferential groove to the shoulder)
    hw = D.TYRE[0] / 2000
    x = sec[:, 0]
    sh = (np.abs(x) > 0.064) & (np.abs(x) < hw - 0.003) & (sec[:, 1] > D.WR - 0.03)
    r = np.linalg.norm(v[:, :, 1:], axis=2)
    dr = -0.003 * groove[:, None] * sh[None, :]
    v[:, :, 1:] *= ((r + dr) / r)[:, :, None]
    return S.solid_from('tyre', v.reshape(-1, 3), f, coll)


# steel wheel section (x, r), a closed loop round the welded rim and disc
RIM_SECTION = [
    (0.0985, 0.2165), (0.0965, 0.2200), (0.0925, 0.2195), (0.0905, 0.2150), (0.0890, 0.2040), (0.0700, 0.2032),
    (0.0560, 0.1880), (-0.0300, 0.1880), (-0.0560, 0.2032), (-0.0890, 0.2040), (-0.0905, 0.2150), (-0.0925, 0.2195),
    (-0.0965, 0.2200), (-0.0985, 0.2165), (-0.0950, 0.2120), (-0.0875, 0.2010), (-0.0560, 0.2002), (-0.0300, 0.1850),
    (0.0500, 0.1850), (0.0560, 0.1855), (0.0600, 0.1700), (0.0560, 0.1300), (0.0480, 0.1000), (0.0470, 0.0400),
    (0.0470, 0.0353), (0.0520, 0.0353), (0.0525, 0.0420), (0.0530, 0.0950), (0.0610, 0.1300), (0.0660, 0.1700),
    (0.0680, 0.1950), (0.0870, 0.1985), (0.0950, 0.2090)]
VENTS = dict(n=8, r=0.150, hole=0.017)          # round vent holes in the disc's cone
PCD, NUTS = 0.1143, 5                          # 5 x 114.3 mm bolt circle
HUB_FACE_X = 0.0525


def rim(coll=None):
    ang = np.linspace(0, 2 * np.pi, SEG, endpoint=False)
    v, f = revolve(RIM_SECTION, ang)
    ob = S.solid_from('rim', v, f, coll)
    holes = []
    for k in range(VENTS['n']):
        t = (k + 0.5) * 2 * np.pi / VENTS['n']
        c = (VENTS['r'] * np.cos(t), VENTS['r'] * np.sin(t))
        holes.append(S.prism(f'vent{k}', S.circle(c, VENTS['hole'], 24), 'x', 0.0, 0.12, coll))
    return S.boolean(ob, holes, 'DIFFERENCE')


def nuts_and_cap(coll=None):
    """chrome wheel nuts (19 mm hex, a cone on top) and a domed centre cap"""
    parts = []
    hexa = np.array([(0.011 * np.cos(a), 0.011 * np.sin(a)) for a in np.linspace(0, 2 * np.pi, 6, endpoint=False)])
    for k in range(NUTS):
        t = k * 2 * np.pi / NUTS + np.pi / 2
        c = np.array([PCD / 2 * np.cos(t), PCD / 2 * np.sin(t)])
        parts.append(S.prism(f'nut{k}', hexa + c, 'x', HUB_FACE_X - 0.002, HUB_FACE_X + 0.013, coll))
        sec = [(HUB_FACE_X + 0.012, 0.0), (HUB_FACE_X + 0.012, 0.0085), (HUB_FACE_X + 0.019, 0.0060), (HUB_FACE_X + 0.021, 0.0)]
        v, f = revolve(sec, np.linspace(0, 2 * np.pi, 16, endpoint=False), closed=False)   # (axis to axis)
        v[:, 1] += c[1]
        v[:, 2] += c[0]
        parts.append(S.solid_from(f'cone{k}', v, f, coll))
    cap = [(HUB_FACE_X - 0.004, 0.0), (HUB_FACE_X - 0.004, 0.044), (HUB_FACE_X + 0.004, 0.044), (HUB_FACE_X + 0.010, 0.040),
           (HUB_FACE_X + 0.016, 0.030), (HUB_FACE_X + 0.020, 0.016), (HUB_FACE_X + 0.021, 0.0)]
    v, f = revolve(cap, np.linspace(0, 2 * np.pi, 48, endpoint=False), closed=False)
    parts.append(S.solid_from('cap', v, f, coll))
    S.boolean(parts[0], parts[1:], 'UNION')
    return parts[0]


def brake(coll=None):
    """ventilated disc (spins) and a single-piston caliper behind the axle (steers, does not spin)"""
    disc_sec = [(-0.036, 0.085), (-0.036, 0.155), (-0.008, 0.155), (-0.008, 0.085)]
    v, f = revolve(disc_sec, np.linspace(0, 2 * np.pi, 64, endpoint=False))
    disc = S.solid_from('disc', v, f, coll)
    hat = [(-0.008, 0.035), (-0.008, 0.090), (0.046, 0.090), (0.046, 0.035)]
    v, f = revolve(hat, np.linspace(0, 2 * np.pi, 32, endpoint=False))
    S.boolean(disc, [S.solid_from('hat', v, f, coll)], 'UNION')
    # caliper: an arc block over the disc's rim, behind the axle (angle from straight up, toward -z)
    a = np.linspace(np.radians(245), np.radians(300), 10)
    outer = np.stack([0.172 * np.sin(a), 0.172 * np.cos(a)], 1)        # (u, v) = (z, y) in the side view
    inner = np.stack([0.112 * np.sin(a[::-1]), 0.112 * np.cos(a[::-1])], 1)
    cal = S.prism('caliper', np.concatenate([outer, inner]), 'x', -0.058, 0.028, coll)
    return disc, cal
