#!/usr/bin/env python3
"""Cut the Kofi v2 turnaround sheet into single views for Meshy multi-image-to-3D.

Input: the concept turnaround (four figures left to right: front, three-quarter, side, back) on a flat grey
backdrop. Output: one square PNG per view, the figure centred with a fixed margin, on the sheet's own grey.

The figures are found, not hand-placed: a pixel is foreground when it differs from the backdrop (sampled from the
sheet's top corners) by more than BG_TOL; figures are the column runs of foreground separated by gaps of at least
MIN_GAP columns. The sheet must yield exactly four figures or the script stops.

Usage: python3 -I tools/kofi_v2/prep_views.py <turnaround.png> <out_dir>
"""
import sys
from pathlib import Path

import numpy as np
from PIL import Image

BG_TOL = 28          # colour distance (0-255 per channel, Euclidean) above which a pixel is figure, not backdrop
MIN_GAP = 8          # columns of pure backdrop that separate two figures
MIN_COL_PIXELS = 6   # foreground pixels a column needs to count as figure (ignores specks and soft shadow)
MARGIN = 0.06        # empty border around the figure, as a fraction of the output side
OUT_SIZE = 1024      # output side in pixels
VIEWS = ["front", "three_quarter", "side_right", "back"]   # side_right: turned to his right, so it shows his LEFT side (the
                                                             # watch on his left wrist is on the near arm)


def main(src: Path, out_dir: Path) -> None:
    img = np.asarray(Image.open(src).convert("RGB")).astype(np.float32)
    h, w, _ = img.shape
    corners = np.concatenate([img[:24, :24].reshape(-1, 3), img[:24, -24:].reshape(-1, 3)])
    bg = corners.mean(axis=0)
    fg = np.linalg.norm(img - bg, axis=2) > BG_TOL
    # the floor shadow under the feet is darker than the backdrop; ignore the bottom rows' faint shadow by requiring
    # a column to carry real figure pixels
    cols = fg.sum(axis=0) >= MIN_COL_PIXELS

    runs, start, gap = [], None, 0
    for x in range(w):
        if cols[x]:
            if start is None:
                start = x
            gap = 0
        elif start is not None:
            gap += 1
            if gap >= MIN_GAP:
                runs.append((start, x - gap + 1))
                start, gap = None, 0
    if start is not None:
        runs.append((start, w - gap))
    if len(runs) != len(VIEWS):
        sys.exit(f"prep_views: found {len(runs)} figures in {src}, expected {len(VIEWS)}: {runs}. "
                 "Adjust BG_TOL / MIN_GAP or check the sheet.")

    out_dir.mkdir(parents=True, exist_ok=True)
    fill = tuple(int(round(c)) for c in bg)
    for name, (x0, x1) in zip(VIEWS, runs):
        rows = np.where(fg[:, x0:x1].sum(axis=1) >= 2)[0]
        y0, y1 = int(rows[0]), int(rows[-1]) + 1
        crop = Image.fromarray(img[y0:y1, x0:x1].astype(np.uint8))
        inner = int(OUT_SIZE * (1 - 2 * MARGIN))
        s = inner / max(crop.width, crop.height)
        crop = crop.resize((max(1, round(crop.width * s)), max(1, round(crop.height * s))), Image.LANCZOS)
        canvas = Image.new("RGB", (OUT_SIZE, OUT_SIZE), fill)
        canvas.paste(crop, ((OUT_SIZE - crop.width) // 2, (OUT_SIZE - crop.height) // 2))
        path = out_dir / f"kofi_{name}.png"
        canvas.save(path, optimize=True)
        print(f"{path}  figure x {x0}-{x1}, y {y0}-{y1}")


if __name__ == "__main__":
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(Path(sys.argv[1]), Path(sys.argv[2]))
