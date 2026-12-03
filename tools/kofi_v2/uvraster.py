"""Triangle rasteriser shared by the Blender scripts here (numpy only, deterministic)."""
import numpy as np


def raster(tri_px, values, size, depth=None):
    """Rasterise triangles given in pixel coordinates (x right, y down). values: per-corner attributes (n, 3, k).
    With depth (n, 3), keeps the largest depth per pixel (nearest the camera) and returns (zbuf, None). Else returns
    (attr image, covered mask)."""
    H, W = size
    if depth is not None:
        zb = np.full((H, W), -np.inf, dtype=np.float32)
    else:
        out = np.zeros((H, W, values.shape[2]), dtype=np.float32)
        cov = np.zeros((H, W), dtype=bool)
    for i in range(len(tri_px)):
        (ax, ay), (bx, by), (cx, cy) = tri_px[i]
        x0, x1 = max(int(np.floor(min(ax, bx, cx))), 0), min(int(np.ceil(max(ax, bx, cx))), W - 1)
        y0, y1 = max(int(np.floor(min(ay, by, cy))), 0), min(int(np.ceil(max(ay, by, cy))), H - 1)
        if x1 < x0 or y1 < y0:
            continue
        den = (by - cy) * (ax - cx) + (cx - bx) * (ay - cy)
        if abs(den) < 1e-12:
            continue
        gx, gy = np.meshgrid(np.arange(x0, x1 + 1) + 0.5, np.arange(y0, y1 + 1) + 0.5)
        w0 = ((by - cy) * (gx - cx) + (cx - bx) * (gy - cy)) / den
        w1 = ((cy - ay) * (gx - cx) + (ax - cx) * (gy - cy)) / den
        w2 = 1.0 - w0 - w1
        ins = (w0 >= -1e-4) & (w1 >= -1e-4) & (w2 >= -1e-4)
        if not ins.any():
            continue
        ty, tx = gy[ins].astype(int), gx[ins].astype(int)
        w = np.stack([w0[ins], w1[ins], w2[ins]], axis=1)
        if depth is not None:
            z = w @ depth[i]
            np.maximum.at(zb, (ty, tx), z.astype(np.float32))
        else:
            out[ty, tx] = w @ values[i]
            cov[ty, tx] = True
    return (zb, None) if depth is not None else (out, cov)
