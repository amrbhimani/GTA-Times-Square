"""The body shell of a car as one closed, smooth surface, built from the design's traced profiles.

Topology (half car, x >= 0; mirrored and welded on x = 0 afterwards):

    top patch   stations (front to rear) x rows (centreline to the shoulder): bonnet, windscreen, roof, rear window, boot.
                In the middle of the car each station is a section at constant z made of five bands (centre panel, roof roll,
                side glass, belt top, shoulder roll). At both ends the grid is a generalised Coons patch in plan so that its
                front and rear boundaries follow the rounded bonnet and boot edges instead of collapsing to a pole.
    skirt       one column under every point of the top patch's outer boundary (front edge, side, rear edge), running down
                the body side / the nose / the tail to the bottom edge, which follows the wheel openings.
    closure     two rows per column turning the bottom edge under the car (into the wheel wells over the wheels), and a flat
                floor polygon.

Every point of the plan outline at any height comes from one waterline function: a superellipse round each end quadrant
(fuller at the bumper, rounder at the lamps) and the slab side between them. The skirt's columns keep one outline parameter
from top to bottom, so they run straight down the sides and fan evenly round the corners.

Frame: game frame, metres, +Z forward, +X the car's left, Y up.
"""
import numpy as np

from .curves import Pchip, sst, lerp, smooth_profile

R_ROLL = 0.028          # shoulder roll radius in plan (design choice: a crisp but not sharp shoulder)
Y_FLOOR = 0.19
X_LINER = (0.60, 0.645)  # wheel well inner walls, front and rear (track / 2 - tyre / 2 - steering and bump clearance)


class BodyShape:
    def __init__(self, D, res=1.0):
        self.D = D
        self.res = res
        # traced tables are pixel-quantised: smoothed piece by piece (creases kept) before they shape any surface
        top = D.zy(D.TOP_PX)
        zt, yt = smooth_profile(top, [float(D.zmap(300.0)), float(D.zmap(748.0))], 0.01, 300.0)
        self.yc_f = Pchip(zt, yt)
        self.z_top_f, self.z_top_r = zt.max(), zt.min()
        nose = D.zy(D.NOSE_PX)
        yn, zn = smooth_profile(nose[:, ::-1], [float(D.ymap(137.0)), float(D.ymap(145.5)), float(D.ymap(195.6))], 0.004, 3.0)
        self.z_nose = Pchip(yn, zn)
        self.y_nose_top = yn.max()
        tail = D.zy(D.TAIL_PX)
        yt2, zt2 = smooth_profile(tail[:, ::-1], [float(D.ymap(127.5)), float(D.ymap(137.0)), float(D.ymap(191.5))], 0.004, 3.0)
        self.z_tail = Pchip(yt2, zt2)
        self.y_tail_top = yt2.max()
        b = D.zy(D.BELT_PX)
        zb, yb = smooth_profile(b, [], 0.01, 400.0)
        self.belt = Pchip(zb, yb)
        r = D.zy(D.RAIL_PX)
        zr, yr = smooth_profile(r, [], 0.01, 60.0)
        self.rail = Pchip(zr, yr)
        sr = np.array(D.SIDE_R)
        self.side_r = Pchip(sr[:, 0], sr[:, 1])
        nf, nr = np.array(D.N_FRONT), np.array(D.N_REAR)
        self.n_front = Pchip(nf[:, 0], nf[:, 1])
        self.n_rear = Pchip(nr[:, 0], nr[:, 1])
        self.zcF, self.zcR = D.FRONT_CORNER_Z, D.REAR_CORNER_Z
        self.z_cowl = float(D.zmap(300.0))        # windscreen foot on the centreline
        self.z_bl = float(D.zmap(748.0))          # rear window foot
        self.z_header = float(D.zmap(445.0))      # windscreen top
        self.z_roof_rear = float(D.zmap(650.0))   # rear window top
        self.z_mid = float(D.zmap(495.0))         # B pillar: widest point in plan

    # ---- basic curves -----------------------------------------------------------------------------------------------
    def yc(self, z):
        return self.yc_f(np.clip(z, self.z_top_r, self.z_top_f))

    def plan(self, z):
        D = self.D
        return 1.0 - D.PLAN_BARREL * ((np.asarray(z) - self.z_mid) / (D.L / 2)) ** 2

    def side_half(self, z, y):
        return self.D.W / 2 * self.plan(z) * self.side_r(y)

    def x_rail(self, z):
        D = self.D
        z = np.asarray(z, float)
        zA = float(D.zmap(305.0))
        a = lerp(D.X_RAIL_APILLAR_FOOT, D.X_RAIL_ROOF, sst(zA, self.z_header, z) ** 0.8)
        c = lerp(D.X_RAIL_ROOF, 0.745, sst(-0.86, self.z_roof_rear, z))
        c = lerp(c, 0.705, sst(self.z_roof_rear, self.z_bl, z))
        return np.where(z > self.z_header, a, c)

    # ---- top surface ------------------------------------------------------------------------------------------------
    def hood_base(self, x, z):
        D = self.D
        x = np.asarray(x, float)
        t = sst(self.z_top_f, self.z_cowl, z)
        xr = lerp(D.HOOD_RIDGE_X[0], D.HOOD_RIDGE_X[1], t)
        return self.yc(z) - D.HOOD_CROWN * (x / 0.95) ** 2 - D.HOOD_RIDGE_H * sst(xr - 0.012, xr + 0.05, x)

    def deck_base(self, x, z):
        D = self.D
        return self.yc(z) - D.DECK_CROWN * (np.asarray(x, float) / 0.95) ** 2

    def top_base(self, x, z):
        """height of the bonnet / boot surface before the shoulder roll (only meaningful ahead of the cowl or behind the
        rear window)"""
        z = np.asarray(z, float)
        return np.where(z > 0, self.hood_base(x, z), self.deck_base(x, z))

    @staticmethod
    def roll(d, drop):
        u = np.clip(1.0 - np.asarray(d, float) / R_ROLL, 0.0, 1.0)
        return drop * (1.0 - np.sqrt(np.maximum(0.0, 1.0 - u * u)))

    def w_green(self, z):
        """0 = bonnet / boot section, 1 = glasshouse section"""
        return sst(self.z_cowl + 0.05, self.z_cowl - 0.03, z) * sst(self.z_bl - 0.06, self.z_bl + 0.02, z)

    def belt_top(self, z):
        """height of the flat top of the body at the outer edge, before the shoulder roll"""
        z = np.asarray(z, float)
        x_ref = self.D.W / 2 * 0.95
        tb = self.top_base(x_ref - R_ROLL, z)
        return lerp(tb, self.belt(z) - 0.006, self.w_green(z))

    def shoulder(self, z):
        """outer edge of the top patch on the side (x, y): the shoulder, where the side begins"""
        D = self.D
        y = self.belt_top(z) - D.SHOULDER_DROP
        for _ in range(3):
            x = self.side_half(z, y)
            y = self._top_y_at(x - R_ROLL, z) - D.SHOULDER_DROP
        return self.side_half(z, y), y

    def _top_y_at(self, x, z):
        """the flat top at the outer edge, blended between bonnet / boot and the belt"""
        w = self.w_green(z)
        return lerp(self.top_base(x, z), self.belt(z) - 0.006, w)

    # ---- waterlines -------------------------------------------------------------------------------------------------
    def outline(self, kind, val, y):
        """plan point (x, z) of the waterline at height y; kind 0 = front quadrant (val = angle, pi/2 at the centre),
        1 = side (val = z), 2 = rear quadrant (val = angle, pi/2 at the centre)"""
        y = np.asarray(y, float)
        if kind == 1:
            return self.side_half(val, y), np.full_like(y, val)
        if kind == 0:
            zc = self.zcF
            b = self.z_nose(np.minimum(y, self.y_nose_top)) - zc
            n = self.n_front(y)
            sg = 1.0
        else:
            zc = self.zcR
            b = zc - self.z_tail(np.minimum(y, self.y_tail_top))
            n = self.n_rear(y)
            sg = -1.0
        a = self.side_half(zc, y)
        # polar parametrisation of the superellipse |x/a|^n + |dz/b|^n = 1: val is the angle of the ray in the normalised
        # plane, so the outline speed stays finite everywhere (the angle form of a superellipse races near the axes)
        c, s = np.cos(val), np.sin(val)
        r = (np.abs(c) ** n + np.abs(s) ** n) ** (-1.0 / n)
        return a * r * c, zc + sg * b * r * s

    def top_outline_point(self, kind, val):
        """(x, y, z) of the top patch's outer boundary (the shoulder line) at outline parameter (kind, val)"""
        D = self.D
        if kind == 1:
            x, y = self.shoulder(val)
            return float(x), float(y), float(val)
        y = 0.84
        for _ in range(4):
            x, z = self.outline(kind, val, y)
            # (the roll takes the surface down from the top level, R_ROLL inside the outline)
            zin = z - R_ROLL * np.sin(val) * (1 if kind == 0 else -1)
            xin = x - R_ROLL * np.cos(val)
            y = float(self._top_y_at(max(float(xin), 0.0), float(zin)) - D.SHOULDER_DROP)
        x, z = self.outline(kind, val, y)
        return float(x), y, float(z)

    def bottom_y(self, kind, val):
        D = self.D
        if kind == 0:
            return D.Y_FRONT_BOTTOM
        if kind == 2:
            return D.Y_REAR_BOTTOM
        z = val
        y = D.Y_ROCKER
        for za, ze in ((D.Z_FA, None), (D.Z_RA, None)):
            dz = z - za
            if abs(dz) < D.ARCH_R:
                y = max(y, D.WR + np.sqrt(D.ARCH_R ** 2 - dz * dz))
        # behind the rear wheel opening the bottom rises to the rear bumper's
        y = max(y, lerp(D.Y_ROCKER, D.Y_REAR_BOTTOM, float(sst(self.zcR + 0.25, self.zcR, z))) if z < D.Z_RA - D.ARCH_R else y)
        y = max(y, lerp(D.Y_ROCKER, D.Y_FRONT_BOTTOM, float(sst(self.zcF - 0.02, self.zcF, z))) if z > D.Z_FA + D.ARCH_R else y)
        return y

    def in_arch(self, kind, val):
        if kind != 1:
            return 0
        D = self.D
        if abs(val - D.Z_FA) < D.ARCH_R - 0.004:
            return 1
        if abs(val - D.Z_RA) < D.ARCH_R - 0.004:
            return 2
        return 0

    # ---- outline parameter list -------------------------------------------------------------------------------------
    def side_params(self, step):
        """outline parameters (kind, val) of the top patch's side boundary, 45 degrees round the front corner to 45 degrees
        round the rear corner, evenly spaced along the shoulder line"""
        dense = []
        for a in np.linspace(np.pi / 4, 0, 400)[:-1]:
            dense.append((0, float(a)))
        for z in np.linspace(self.zcF, self.zcR, 1200):
            dense.append((1, float(z)))
        for a in np.linspace(0, np.pi / 4, 400)[1:]:
            dense.append((2, float(a)))
        pts = np.array([self.top_outline_point(k, v) for k, v in dense])
        return self._even(dense, pts, step)

    def front_params(self, n, kind):
        """n outline parameters along the front (kind 0) or rear (kind 2) arc, centre to 45 degrees, even along the arc"""
        dense = [(kind, float(a)) for a in np.linspace(np.pi / 2, np.pi / 4, 400)]
        pts = np.array([self.top_outline_point(k, v) for k, v in dense])
        seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
        acc = np.concatenate([[0], np.cumsum(seg)])
        t = np.linspace(0, acc[-1], n)
        vals = np.interp(t, acc, [v for _, v in dense])
        return [(kind, float(v)) for v in vals]

    @staticmethod
    def _even(dense, pts, step):
        seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
        acc = np.concatenate([[0], np.cumsum(seg)])
        n = max(2, int(round(acc[-1] / step)) + 1)
        t = np.linspace(0, acc[-1], n)
        idx = np.arange(len(dense))
        fi = np.interp(t, acc, idx)
        out = []
        for f in fi:
            i = int(np.floor(f))
            i = min(i, len(dense) - 2)
            k0, v0 = dense[i]
            k1, v1 = dense[i + 1]
            u = f - i
            if k0 == k1:
                out.append((k0, v0 + (v1 - v0) * u))
            else:
                out.append((k0, v0) if u < 0.5 else (k1, v1))     # (across a kind change: the nearer one)
        return out

    # ---- the glasshouse / bonnet section at a station ---------------------------------------------------------------
    BANDS = (30, 6, 12, 4, 7)     # rows in: centre panel, roof roll, side glass, belt top, shoulder roll

    def section(self, z):
        """(NJ, 2) section points (x, y), centreline to the shoulder, at a station in the middle of the car"""
        D = self.D
        n0, n1, n2, n3, n4 = (max(2, int(round(b * self.res))) for b in self.BANDS)
        x_sh, y_sh = self.shoulder(z)
        x_sh, y_sh = float(x_sh), float(y_sh)
        w = float(self.w_green(z))
        yc = float(self.yc(z))
        # glasshouse keys
        yb = float(self.belt(z))
        yr = max(float(self.rail(z)), yb + 0.004)
        xr = float(self.x_rail(z))
        x_gb = x_sh - D.GLASS_IN
        roll_h = lerp(0.018, 0.030, float(sst(self.z_cowl - 0.3, self.z_header, z)) * float(sst(self.z_bl + 0.1, self.z_roof_rear, z)))
        r1 = np.array([xr - 0.045, yr + roll_h])
        r2 = np.array([xr, yr])
        g = np.array([x_gb, yb])
        s1 = np.array([x_sh - R_ROLL, yb - 0.006])
        crown_top = min(yc, max(yc, r1[1]))
        # centre band: crown parabola down to the roof roll
        xs0 = np.linspace(0, r1[0], n0 + 1)[:-1]
        ys0 = yc - (yc - r1[1]) * (xs0 / r1[0]) ** 2
        # roof roll: Hermite from the roof slope into the side glass direction
        slope = -2 * (yc - r1[1]) / r1[0]
        t0 = np.array([1.0, slope]); t0 /= np.linalg.norm(t0)
        t1 = g - r2; t1 /= np.linalg.norm(t1)
        k = np.linalg.norm(r2 - r1) * 1.2
        s = np.linspace(0, 1, n1 + 1)[:-1]
        from .curves import hermite
        roll = hermite(r1, r2, t0 * k, t1 * k, s)
        # side glass, bowed out a little
        s = np.linspace(0, 1, n2 + 1)[:-1]
        nrm = np.array([t1[1], -t1[0]])
        if nrm[0] < 0:
            nrm = -nrm
        glass = r2[None] + (g - r2)[None] * s[:, None] + nrm[None] * (0.006 * 4 * s * (1 - s))[:, None]
        # belt top
        s = np.linspace(0, 1, n3 + 1)[:-1]
        belt = g[None] + (s1 - g)[None] * s[:, None]
        # shoulder roll
        th = np.linspace(0, np.pi / 2, n4 + 1)
        sh = np.stack([s1[0] + R_ROLL * np.sin(th), s1[1] - D.SHOULDER_DROP * (1 - np.cos(th))], axis=1)
        green = np.concatenate([np.stack([xs0, ys0], 1), roll, glass, belt, sh])
        if w >= 1.0:
            return green
        # bonnet / boot: the same rows at the same x, heights from the top surface, then the roll
        xs = green[:, 0].copy()
        xs[-(n4 + 1):] = s1[0] + R_ROLL * np.sin(th)
        ys = self.top_base(xs, np.full_like(xs, z))
        d = x_sh - xs
        ys = ys - self.roll(d, D.SHOULDER_DROP)
        flat = np.stack([xs, ys], 1)
        if w <= 0.0:
            return flat
        return lerp(flat, green, w)

    def section_x_fraction(self, z):
        sec = self.section(z)
        return sec[:, 0] / sec[-1, 0]


def build_half(B, step=0.016, rows_skirt=72):
    """vertices (N, 3) and quads (M, 4) of the half body, plus the floor polygon (vertex indices) and region tags"""
    D = B.D
    side = B.side_params(step)
    NJ = sum(max(2, int(round(b * B.res))) for b in B.BANDS) + 1
    fr = B.front_params(NJ, 0)
    rr = B.front_params(NJ, 2)
    NI = len(side)
    # ---- top patch -----------------------------------------------------------------------------------------------
    S = np.array([B.top_outline_point(k, v) for k, v in side])          # (NI, 3) x y z
    F = np.array([B.top_outline_point(k, v) for k, v in fr])            # (NJ, 3) centre -> 45 deg
    R = np.array([B.top_outline_point(k, v) for k, v in rr])
    zS = S[:, 2]
    dzF = zS[0] - zS
    dzR = zS - zS[-1]
    f0 = 1 - sst(0.0, 0.6, dzF)
    f1 = 1 - sst(0.0, 0.6, dzR)
    zC = zS + f0 * (F[0, 2] - zS[0]) + f1 * (R[0, 2] - zS[-1])
    top = np.zeros((NI, NJ, 3))
    # the top patch's outer outline in plan, for the roll near the bonnet / boot edges
    ol = np.concatenate([F[:, [0, 2]], S[:, [0, 2]], R[::-1][:, [0, 2]]])
    for i in range(NI):
        z = zS[i]
        if f0[i] <= 0 and f1[i] <= 0:
            sec = B.section(z)
            top[i, :, 0] = sec[:, 0]
            top[i, :, 1] = sec[:, 1]
            top[i, :, 2] = z
            continue
        g1 = B.section_x_fraction(z)
        g0 = 1 - g1
        px = f0[i] * F[:, 0] + f1[i] * R[:, 0] + g0 * 0.0 + g1 * S[i, 0] - (f0[i] * g1 * F[-1, 0] + f1[i] * g1 * R[-1, 0])
        pz = (f0[i] * F[:, 2] + f1[i] * R[:, 2] + g0 * zC[i] + g1 * S[i, 2]
              - (f0[i] * g0 * F[0, 2] + f0[i] * g1 * F[-1, 2] + f1[i] * g0 * R[0, 2] + f1[i] * g1 * R[-1, 2]))
        d = _dist_to_polyline(np.stack([px, pz], 1), ol)
        py = B.top_base(px, pz) - B.roll(d, D.SHOULDER_DROP)
        top[i, :, 0], top[i, :, 1], top[i, :, 2] = px, py, pz
    top[0] = F
    top[-1] = R
    top[:, -1] = S
    top[:, 0, 0] = 0.0
    # ---- skirt -----------------------------------------------------------------------------------------------------
    cols = [fr[j] for j in range(NJ - 1)] + list(side) + [rr[j] for j in range(NJ - 2, -1, -1)]
    tops = np.concatenate([top[0, :NJ - 1], top[:, -1], top[-1, NJ - 2::-1]])
    NC = len(cols)
    K = rows_skirt
    skirt = np.zeros((NC, K, 3))
    tag = np.zeros(NC, int)
    for c, (kind, val) in enumerate(cols):
        yt = tops[c, 1]
        yb = B.bottom_y(kind, val)
        tag[c] = B.in_arch(kind, val)
        ys = yt - (yt - yb) * np.linspace(0, 1, K)
        x, z = B.outline(kind, val, ys)
        skirt[c, :, 0], skirt[c, :, 1], skirt[c, :, 2] = x, ys, z
        skirt[c, 0] = tops[c]
    skirt[:, :, 0] = np.maximum(skirt[:, :, 0], 0.0)
    skirt[0, :, 0] = 0.0
    skirt[-1, :, 0] = 0.0
    # ---- closure: turn under the bottom edge ---------------------------------------------------------------------------
    bot = skirt[:, -1]
    nrm = np.zeros((NC, 2))          # inward plan normal (x, z)
    pl = bot[:, [0, 2]]
    for c in range(NC):
        a = pl[max(c - 1, 0)]
        b = pl[min(c + 1, NC - 1)]
        t = b - a
        t /= np.linalg.norm(t) + 1e-12
        n = np.array([-t[1], t[0]])       # (rotate the tangent; the outline runs front -> rear on the +x side)
        if n[0] > 1e-6 or (abs(n[0]) < 1e-6 and n[1] * pl[c, 1] > 0):
            n = -n
        nrm[c] = n
    nrm[0] = [0, -1]
    nrm[-1] = [0, 1]
    M = np.zeros((NC, 3))
    I = np.zeros((NC, 3))
    for c in range(NC):
        kind, val = cols[c]
        p = bot[c]
        if tag[c]:
            xl = X_LINER[tag[c] - 1]
            M[c] = [xl, p[1], p[2]]
            I[c] = [xl, Y_FLOOR, p[2]]
        else:
            M[c] = [p[0] + nrm[c, 0] * 0.03, p[1] - 0.012, p[2] + nrm[c, 1] * 0.03]
            I[c] = [p[0] + nrm[c, 0] * 0.075, Y_FLOOR, p[2] + nrm[c, 1] * 0.075]
    M[:, 0] = np.maximum(M[:, 0], 0)
    I[:, 0] = np.maximum(I[:, 0], 0)
    M[0, 0] = M[-1, 0] = I[0, 0] = I[-1, 0] = 0.0
    # ---- assemble --------------------------------------------------------------------------------------------------
    verts = []
    def add(a):
        base = sum(len(v) for v in verts)
        verts.append(a.reshape(-1, 3))
        return base
    b_top = add(top)
    tid = lambda i, j: b_top + i * NJ + j
    # skirt rows 1.. (row 0 is the top patch boundary)
    b_sk = add(skirt[:, 1:])
    def sid(c, k):
        if k == 0:
            if c < NJ - 1:
                return tid(0, c)
            if c < NJ - 1 + NI:
                return tid(c - (NJ - 1), NJ - 1)
            j = NJ - 2 - (c - (NJ - 1 + NI))
            return tid(NI - 1, j)
        return b_sk + c * (K - 1) + (k - 1)
    b_m = add(M)
    b_i = add(I)
    V = np.concatenate(verts)
    quads = []
    regions = []
    for i in range(NI - 1):
        for j in range(NJ - 1):
            quads.append((tid(i, j), tid(i, j + 1), tid(i + 1, j + 1), tid(i + 1, j)))
            regions.append(('top', i, j))
    for c in range(NC - 1):
        for k in range(K - 1):
            quads.append((sid(c, k), sid(c + 1, k), sid(c + 1, k + 1), sid(c, k + 1)))
            regions.append(('skirt', c, k))
        quads.append((sid(c, K - 1), sid(c + 1, K - 1), b_m + c + 1, b_m + c))
        regions.append(('under', c, 0))
        quads.append((b_m + c, b_m + c + 1, b_i + c + 1, b_i + c))
        regions.append(('under', c, 1))
    floor = [b_i + c for c in range(NC)]
    info = dict(NI=NI, NJ=NJ, NC=NC, K=K, cols=cols, tag=tag, side=side, top=top, skirt=skirt)
    return V, np.array(quads), regions, floor, info


def _dist_to_polyline(p, poly):
    """distance from points p (N,2) to the polyline poly (M,2)"""
    a = poly[:-1][None]
    b = poly[1:][None]
    q = p[:, None]
    ab = b - a
    t = np.clip(((q - a) * ab).sum(-1) / np.maximum((ab * ab).sum(-1), 1e-12), 0, 1)
    c = a + ab * t[..., None]
    return np.sqrt(((q - c) ** 2).sum(-1)).min(1)
