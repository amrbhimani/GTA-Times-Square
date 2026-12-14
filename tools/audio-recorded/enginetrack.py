"""Engine-speed tracking for recorded engines (used by engines.py).

An engine's sound is periodic in crank angle: its spectrum is a comb of lines at multiples of the firing frequency
f = rpm * cylinders / 120 (plus weaker half orders). The tracker scores every candidate firing frequency on a log grid by how much
energy sits on its first harmonics (harmonic summation on a log-magnitude spectrogram), then takes the smoothest high-scoring path
through time (Viterbi: a jump costs in proportion to how far the frequency moves per frame beyond a rev-rate limit). An anchor
(a time and the rpm the engine runs at then, e.g. its idle) pins the path to the right comb, so it cannot lock to half or double
the firing frequency. The path is then refined frame by frame to the energy-weighted centre of its strongest harmonics.

Needs numpy and scipy only.
"""
import numpy as np
from scipy import signal

HOP = 0.01            # s between frames
WIN = 0.08            # s analysis window (resolves lines ~12 Hz apart; idle firing is 40..120 Hz)
GRID_STEP = 0.004     # log2 step of the candidate grid (0.28 % per step)
HARMONICS = 6         # firing harmonics scored per candidate
MAX_RATE = 2.2        # octaves per second the path may move for free (a free rev climbs ~1.5 oct/s)
MOVE_COST = 12.0      # salience units per octave of any movement (a path does not glide off a comb for free)
JUMP_COST = 60.0      # salience units per octave beyond the free rate in one frame (an octave jump must never pay)


def spectrogram(x, sr):
    nper = int(WIN * sr)
    hop = int(HOP * sr)
    f, t, z = signal.stft(x, sr, window="hann", nperseg=nper, noverlap=nper - hop, nfft=4 * nper, boundary=None, padded=False)
    mag = np.log1p(np.abs(z) * 300.0)
    # whiten each frame: remove the broadband floor so salience is about lines, not loudness
    floor = signal.medfilt(mag, kernel_size=[31, 1])
    return f, t, np.maximum(mag - floor, 0.0)


def track(x, sr, cyl, rpm_lo, rpm_hi, anchor_t, anchor_rpm, steady=False):
    """rpm per frame (array) and frame times; x mono float. cyl: the comb followed, in lines per rpm / 120 (the cylinder count
    tracks the firing frequency; some engines are dominated by another order: engines.py sources give it as "comb").
    steady: the whole stretch idles at anchor_rpm (every frame is held within ~9 % of it)."""
    f, t, s = spectrogram(x, sr)
    df = f[1] - f[0]
    fire_lo, fire_hi = rpm_lo * cyl / 120.0, rpm_hi * cyl / 120.0
    grid = 2.0 ** np.arange(np.log2(fire_lo), np.log2(fire_hi), GRID_STEP)
    # salience[cand, frame]: sum of the spectrum at k * cand (linear interpolation between bins), harmonic weights 1/sqrt(k);
    # minus what sits half way between lines (a candidate an octave too low collects every line but also the empty gaps)
    sal = np.zeros((len(grid), s.shape[1]))
    for k in range(1, HARMONICS + 1):
        for fk, w in ((k * grid, 1.0 / np.sqrt(k)), ((k - 0.5) * grid, -0.8 / np.sqrt(k))):
            idx = fk / df
            i0 = np.clip(idx.astype(int), 0, len(f) - 2)
            a = (idx - i0)[:, None]
            sal += w * ((1 - a) * s[i0] + a * s[i0 + 1])
    # Viterbi on the log grid
    free = MAX_RATE * HOP / GRID_STEP                     # grid steps per frame that cost nothing
    span = int(free * 3) + 2
    n_c, n_t = sal.shape
    ai = int(np.argmin(np.abs(t - anchor_t)))
    want = np.log2(anchor_rpm * cyl / 120.0)
    pin = np.abs(np.log2(grid) - want) < 0.12            # the anchor frame keeps candidates within ~9 % of the anchor rpm
    if not pin.any():
        raise ValueError(f"anchor rpm {anchor_rpm} is outside the tracked range {rpm_lo}..{rpm_hi}")
    score = sal[:, 0].copy()
    if steady:
        score[~pin] = -np.inf
    back = np.zeros((n_c, n_t), dtype=np.int32)
    offs = np.arange(-span, span + 1)
    cost = GRID_STEP * (MOVE_COST * np.abs(offs) + JUMP_COST * np.maximum(np.abs(offs) - free, 0.0))
    for j in range(1, n_t):
        best = np.full(n_c, -np.inf)
        arg = np.zeros(n_c, dtype=np.int32)
        for o, c in zip(offs, cost):
            src = np.arange(n_c) - o
            ok = (src >= 0) & (src < n_c)
            cand = np.full(n_c, -np.inf)
            cand[ok] = score[src[ok]] - c
            better = cand > best
            best[better] = cand[better]
            arg[better] = src[better]
        score = best + sal[:, j]
        if j == ai or steady:
            score[~pin] = -np.inf
        back[:, j] = arg
    path = np.zeros(n_t, dtype=np.int32)
    path[-1] = int(np.argmax(score))
    for j in range(n_t - 1, 0, -1):
        path[j - 1] = back[path[j], j]
    fire = grid[path]
    # refine: energy-weighted centre of each of the first harmonics within +-1.5 % of the path
    ref = np.empty(n_t)
    for j in range(n_t):
        num = den = 0.0
        for k in range(1, 5):
            lo, hi = int(k * fire[j] * 0.985 / df), int(np.ceil(k * fire[j] * 1.015 / df)) + 1
            seg = s[lo:hi, j]
            if seg.sum() > 0:
                c = (seg * f[lo:hi]).sum() / seg.sum() / k
                num += seg.sum() * c
                den += seg.sum()
        ref[j] = num / den if den > 0 else fire[j]
    # confidence: how far the path's salience stands above the frame's typical candidate, as a share of the frame's best
    # (a faint idle comb is still sure when nothing else in the frame scores like it)
    med = np.median(sal, axis=0)
    conf = (sal[path, np.arange(n_t)] - med) / np.maximum(sal.max(axis=0) - med, 1e-9)
    return t, ref * 120.0 / cyl, conf
