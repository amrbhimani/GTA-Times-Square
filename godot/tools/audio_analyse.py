#!/usr/bin/env python3
"""Measure recordings of the game's audio mix (tools/audio_rec.gd + Godot's movie writer).

  python3 godot/tools/audio_analyse.py <name.wav> [--csv name.csv] [--png out.png] [--title text] [--segments a-b,c-d,...]

Prints, per recording: peak / true peak (4x oversampled) dBFS, clipped samples, integrated loudness (ITU-R BS.1770 K-weighting,
gated), short-term loudness per segment, click candidates, and, when the drive log (csv) is given, how the engine's measured
tonal peak follows the firing frequency the mixer asked for:
  - err_med / err_p90: |measured - wanted| / wanted, in percent, over frames where the engine plays
  - double: share of frames where a second tonal peak within +-35 % of the wanted firing frequency is within 6 dB of the first
    (two pitches at once: neighbouring grid cells cross-faded at their own pitches)
--png writes a spectrogram sheet (0..1 kHz, log magnitude) with the wanted firing frequency drawn over it, plus the speed and
level traces. Needs numpy, scipy and Pillow only.
"""
import argparse
import csv
import sys

import numpy as np
from scipy import signal
from scipy.io import wavfile
from PIL import Image, ImageDraw


def load(path):
    sr, x = wavfile.read(path)
    x = x.astype(np.float64)
    if x.dtype.kind in 'iu' or np.abs(x).max() > 2.0:
        x /= 32768.0
    if x.ndim == 2:
        return sr, x, x.mean(axis=1)
    return sr, x[:, None], x


def k_weight(x, sr):
    # ITU-R BS.1770-4 pre-filter (high shelf) + RLB high-pass, designed for sr by the bilinear transform of the published analog stages
    f0, g, q = 1681.974450955533, 3.999843853973347, 0.7071752369554196
    k = np.tan(np.pi * f0 / sr)
    vh = 10 ** (g / 20)
    vb = vh ** 0.4996667741545416
    a0 = 1 + k / q + k * k
    b1 = [(vh + vb * k / q + k * k) / a0, 2 * (k * k - vh) / a0, (vh - vb * k / q + k * k) / a0]
    a1 = [1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0]
    f0, q = 38.13547087602444, 0.5003270373238773
    k = np.tan(np.pi * f0 / sr)
    a0 = 1 + k / q + k * k
    b2 = [1, -2, 1]
    a2 = [1, 2 * (k * k - 1) / a0, (1 - k / q + k * k) / a0]
    return signal.lfilter(b2, a2, signal.lfilter(b1, a1, x, axis=0), axis=0)


def loudness_blocks(xs, sr, block=0.4, hop=0.1):
    y = k_weight(xs, sr)
    n, h = int(block * sr), int(hop * sr)
    out = []
    for i in range(0, max(1, len(y) - n + 1), h):
        ms = (y[i:i + n] ** 2).mean(axis=0).sum()
        out.append(-0.691 + 10 * np.log10(ms + 1e-12))
    return np.array(out)


def integrated(xs, sr):
    lb = loudness_blocks(xs, sr)
    lb = lb[lb > -70]
    if len(lb) == 0:
        return -70.0
    rel = 10 * np.log10(np.mean(10 ** (lb / 10))) - 10
    lb = lb[lb > rel]
    return 10 * np.log10(np.mean(10 ** (lb / 10)))


def true_peak(xs):
    up = signal.resample_poly(xs, 4, 1, axis=0)
    return 20 * np.log10(np.abs(up).max() + 1e-12)


def clicks(m, sr):
    # a click is a second difference far outside what the surrounding 20 ms carries
    d2 = np.abs(np.diff(m, 2))
    w = int(0.02 * sr)
    loc = np.sqrt(signal.convolve(d2 ** 2, np.ones(w) / w, mode='same')) + 1e-6
    z = d2 / loc
    idx = np.where((z > 9.0) & (d2 > 0.02))[0]
    times = []
    for i in idx:
        t = i / sr
        if not times or t - times[-1] > 0.05:
            times.append(t)
    return times


def read_log(path):
    rows = list(csv.DictReader(open(path)))
    t = np.array([float(r['t']) for r in rows])
    sp = np.array([float(r['speed']) for r in rows])
    hz = np.array([float(r['firing_hz']) for r in rows])
    rate = np.array([float(r['rate']) for r in rows])
    if (hz <= 0).all() and (rate >= 0).any():
        hz = np.where(rate >= 0, 27 + 165 * rate, -1)   # the old mixer: firing Hz = 27 + 165 rate
    return t, sp, hz


def stft(m, sr, n=8192, hop=1024):
    f, tt, Z = signal.stft(m, sr, window='hann', nperseg=n, noverlap=n - hop, boundary=None, padded=False)
    return f, tt, np.abs(Z)


def track(m, sr, t, hz):
    f, tt, A = stft(m, sr)
    want = np.interp(tt, t, hz, left=-1, right=-1)
    meas, errs, dbl = [], [], 0
    used = 0
    for j, w in enumerate(want):
        if w < 15:
            meas.append(np.nan)
            continue
        band = (f > w * 0.65) & (f < w * 1.35)
        mag = A[band, j]
        fb = f[band]
        if len(mag) < 3:
            meas.append(np.nan)
            continue
        pk, _ = signal.find_peaks(mag)
        if len(pk) == 0:
            meas.append(np.nan)
            continue
        order = pk[np.argsort(mag[pk])[::-1]]
        i0 = order[0]
        # parabolic interpolation of the strongest peak
        if 0 < i0 < len(mag) - 1:
            a, b, c = np.log(mag[i0 - 1] + 1e-12), np.log(mag[i0] + 1e-12), np.log(mag[i0 + 1] + 1e-12)
            off = 0.5 * (a - c) / (a - 2 * b + c) if (a - 2 * b + c) != 0 else 0
        else:
            off = 0
        fm = fb[i0] + off * (f[1] - f[0])
        meas.append(fm)
        errs.append(abs(fm - w) / w)
        used += 1
        if len(order) > 1 and 20 * np.log10(mag[order[1]] / mag[i0]) > -6 and abs(fb[order[1]] - fb[i0]) > 8:
            dbl += 1
    errs = np.array(errs) * 100
    return tt, want, np.array(meas), {
        'frames': used, 'err_med_pct': float(np.median(errs)) if used else None, 'err_p90_pct': float(np.percentile(errs, 90)) if used else None,
        'double_pct': 100.0 * dbl / max(1, used)}


def colormap(v):
    # v 0..1 -> dark blue .. yellow (an inferno-like ramp, enough to read)
    stops = np.array([[0, 0, 4], [40, 11, 84], [101, 21, 110], [159, 42, 99], [212, 72, 66], [245, 125, 21], [250, 193, 39], [252, 255, 164]], float)
    x = np.clip(v, 0, 1) * (len(stops) - 1)
    i = np.minimum(x.astype(int), len(stops) - 2)
    fr = (x - i)[..., None]
    return (stops[i] * (1 - fr) + stops[i + 1] * fr).astype(np.uint8)


def sheet(m, sr, out, title, log=None, fmax=1000.0, width=1200):
    f, tt, A = stft(m, sr, n=8192, hop=512)
    keep = f <= fmax
    S = 20 * np.log10(A[keep] + 1e-9)
    S = (S - (S.max() - 70)) / 70
    img = colormap(S[::-1])
    H = 360
    im = Image.fromarray(img).resize((width, H), Image.BILINEAR)
    dur = len(m) / sr
    canvas = Image.new('RGB', (width + 60, H + 170), (255, 255, 255))
    canvas.paste(im, (50, 20))
    d = ImageDraw.Draw(canvas)
    d.text((50, 3), title, fill=(0, 0, 0))
    for fz in range(0, int(fmax) + 1, 200):
        y = 20 + H - fz / fmax * H
        d.line([(45, y), (50, y)], fill=(0, 0, 0))
        d.text((5, y - 6), '%d' % fz, fill=(0, 0, 0))
    for s in range(0, int(dur) + 1, 5):
        x = 50 + s / dur * width
        d.text((x - 4, H + 22), '%d' % s, fill=(0, 0, 0))
    if log is not None:
        t, sp, hz = log
        pts = [(50 + ti / dur * width, 20 + H - h / fmax * H) for ti, h in zip(t, hz) if h > 0]
        for p in pts[::3]:
            d.point(p, fill=(0, 255, 255))
        # speed (km/h, 0..250) panel
        y0 = H + 40
        d.rectangle([50, y0, 50 + width, y0 + 60], outline=(180, 180, 180))
        d.text((5, y0), 'km/h', fill=(0, 0, 0))
        sp_pts = [(50 + ti / dur * width, y0 + 60 - min(250, abs(s) * 3.6) / 250 * 60) for ti, s in zip(t, sp)]
        d.line(sp_pts, fill=(0, 0, 200))
    # short-term level panel (dBFS RMS, 100 ms)
    y0 = H + 105
    n = int(0.1 * sr)
    rms = [20 * np.log10(np.sqrt(np.mean(m[i:i + n] ** 2)) + 1e-9) for i in range(0, len(m) - n, n)]
    d.rectangle([50, y0, 50 + width, y0 + 60], outline=(180, 180, 180))
    d.text((5, y0), 'dBFS', fill=(0, 0, 0))
    lv = [(50 + (k * 0.1) / dur * width, y0 + 60 - (max(-60, r) + 60) / 60 * 60) for k, r in enumerate(rms)]
    d.line(lv, fill=(200, 0, 0))
    canvas.save(out)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument('wav')
    ap.add_argument('--csv')
    ap.add_argument('--png')
    ap.add_argument('--title', default='')
    ap.add_argument('--segments', default='')
    a = ap.parse_args()
    sr, xs, m = load(a.wav)
    print('file %s  %.1f s  %d Hz' % (a.wav, len(m) / sr, sr))
    pk = 20 * np.log10(np.abs(xs).max() + 1e-12)
    print('peak %.2f dBFS  true peak %.2f dBTP  clipped samples %d  integrated %.1f LUFS' % (
        pk, true_peak(xs), int((np.abs(xs) > 0.999).sum()), integrated(xs, sr)))
    if a.segments:
        print('segment            LUFS(int)  max-ST LUFS  RMS dBFS  peak dBFS')
        for seg in a.segments.split(','):
            name, rng = seg.split(':') if ':' in seg else (seg, seg)
            s0, s1 = [float(v) for v in rng.split('-')]
            part = xs[int(s0 * sr):int(s1 * sr)]
            st = loudness_blocks(part, sr, block=3.0 if s1 - s0 >= 3 else s1 - s0, hop=0.1)
            print('%-18s %8.1f  %10.1f  %8.1f  %8.1f' % (name, integrated(part, sr) if s1 - s0 >= 0.4 else float('nan'), st.max(),
                  20 * np.log10(np.sqrt((part ** 2).mean()) + 1e-12), 20 * np.log10(np.abs(part).max() + 1e-12)))
    ck = clicks(m, sr)
    print('click candidates %d %s' % (len(ck), ' '.join('%.2f' % c for c in ck[:20])))
    log = None
    if a.csv:
        log = read_log(a.csv)
        tt, want, meas, st = track(m, sr, log[0], log[2])
        print('engine pitch: frames %d  err median %.1f %%  p90 %.1f %%  two pitches at once %.0f %% of frames' % (
            st['frames'], st['err_med_pct'] or -1, st['err_p90_pct'] or -1, st['double_pct']))
        print('  t     want Hz  measured Hz')
        for j in range(0, len(tt), max(1, len(tt) // 40)):
            if want[j] > 0:
                print('  %5.1f  %6.1f  %6.1f' % (tt[j], want[j], meas[j]))
    if a.png:
        sheet(m, sr, a.png, a.title or a.wav, log)
        print('wrote', a.png)


if __name__ == '__main__':
    sys.exit(main())
