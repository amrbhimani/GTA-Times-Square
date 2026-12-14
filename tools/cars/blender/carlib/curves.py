"""Curve helpers for the car builder: monotone interpolation (no overshoot between traced points), smoothstep, Hermite."""
import numpy as np


class Pchip:
    """Monotone piecewise-cubic interpolation (Fritsch-Carlson). Clamps outside the data range."""

    def __init__(self, x, y):
        x = np.asarray(x, float)
        y = np.asarray(y, float)
        o = np.argsort(x)
        x, y = x[o], y[o]
        if np.any(np.diff(x) <= 0):
            raise ValueError("Pchip: x values must be distinct")
        self.x, self.y = x, y
        h = np.diff(x)
        d = np.diff(y) / h
        m = np.zeros_like(y)
        if len(x) == 2:
            m[:] = d[0]
        else:
            for k in range(1, len(x) - 1):
                if d[k - 1] * d[k] <= 0:
                    m[k] = 0.0
                else:
                    w1 = 2 * h[k] + h[k - 1]
                    w2 = h[k] + 2 * h[k - 1]
                    m[k] = (w1 + w2) / (w1 / d[k - 1] + w2 / d[k])
            m[0] = _end_slope(h[0], h[1], d[0], d[1])
            m[-1] = _end_slope(h[-1], h[-2], d[-1], d[-2])
        self.m = m

    def __call__(self, t):
        t = np.asarray(t, float)
        tc = np.clip(t, self.x[0], self.x[-1])
        k = np.clip(np.searchsorted(self.x, tc) - 1, 0, len(self.x) - 2)
        x0, x1 = self.x[k], self.x[k + 1]
        h = x1 - x0
        s = (tc - x0) / h
        h00 = (1 + 2 * s) * (1 - s) ** 2
        h10 = s * (1 - s) ** 2
        h01 = s * s * (3 - 2 * s)
        h11 = s * s * (s - 1)
        return h00 * self.y[k] + h10 * h * self.m[k] + h01 * self.y[k + 1] + h11 * h * self.m[k + 1]


def _end_slope(h0, h1, d0, d1):
    m = ((2 * h0 + h1) * d0 - h0 * d1) / (h0 + h1)
    if np.sign(m) != np.sign(d0):
        return 0.0
    if np.sign(d0) != np.sign(d1) and abs(m) > abs(3 * d0):
        return 3 * d0
    return m


def sst(a, b, x):
    """smoothstep from a to b (a may be greater than b)."""
    t = np.clip((np.asarray(x, float) - a) / (b - a), 0.0, 1.0)
    return t * t * (3 - 2 * t)


def lerp(a, b, t):
    return a + (b - a) * t


def hermite(p0, p1, m0, m1, s):
    """Cubic Hermite between points p0, p1 (arrays (...,2)) with tangents m0, m1, at parameters s (N,)."""
    s = np.asarray(s, float)[:, None]
    h00 = (1 + 2 * s) * (1 - s) ** 2
    h10 = s * (1 - s) ** 2
    h01 = s * s * (3 - 2 * s)
    h11 = s * s * (s - 1)
    return h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1


def resample_polyline(pts, n):
    """n points evenly spaced by arc length along a polyline (pts (M,D))."""
    pts = np.asarray(pts, float)
    seg = np.linalg.norm(np.diff(pts, axis=0), axis=1)
    acc = np.concatenate([[0.0], np.cumsum(seg)])
    t = np.linspace(0.0, acc[-1], n)
    out = np.empty((n, pts.shape[1]))
    for d in range(pts.shape[1]):
        out[:, d] = np.interp(t, acc, pts[:, d])
    return out


def whittaker(y, lam, fixed_ends=True):
    """Whittaker-Eilers smoothing of evenly spaced samples y (second-difference penalty lam); ends held in place."""
    y = np.asarray(y, float)
    n = len(y)
    if n < 4:
        return y.copy()
    Dm = np.diff(np.eye(n), 2, axis=0)
    A = np.eye(n) + lam * Dm.T @ Dm
    b = y.copy()
    if fixed_ends:
        for k in (0, n - 1):
            A[k, :] = 0.0
            A[k, k] = 1.0
    return np.linalg.solve(A, b)


def smooth_profile(pts, breaks, step, lam):
    """A traced (t, v) profile (t increasing) smoothed piece by piece between break values of t (creases kept sharp):
    each piece is resampled every `step` and Whittaker-smoothed. Returns dense (t, v) arrays."""
    pts = np.asarray(sorted(pts, key=lambda p: p[0]), float)
    edges = [pts[0, 0]] + sorted(b for b in breaks if pts[0, 0] < b < pts[-1, 0]) + [pts[-1, 0]]
    T, Vv = [], []
    for a, b in zip(edges[:-1], edges[1:]):
        n = max(4, int(round((b - a) / step)) + 1)
        t = np.linspace(a, b, n)
        v = np.interp(t, pts[:, 0], pts[:, 1])
        v = whittaker(v, lam)
        if T:
            t, v = t[1:], v[1:]
        T.append(t)
        Vv.append(v)
    return np.concatenate(T), np.concatenate(Vv)
