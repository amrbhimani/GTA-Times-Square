#!/usr/bin/env python3
"""Build stage for recorded engines: raw/<id>.mp3 (sources.json "engines") -> public/assets/audio/recorded/engines/<fam>_r<ri>_l<li>.wav
+ public/assets/audio/recorded/engines.json, read by src/audio/recorded.js (the browser game and the Godot export).

The game plays a car's engine as a grid of loop cells (src/audio/cars.js, godot/scripts/audio/car_audio.gd): per family, rpm points
from idle to the limiter x two loads (0 = overrun, 1 = on throttle). Every cell holds the same whole number of engine cycles
(720 deg of crank) at exactly `cycleSamples` samples per cycle; the mixer plays all of them together at pitch_scale = rpm / rpmRef
and cross-fades their volumes, so their cycles must line up sample for sample. This stage cuts those cells out of real recordings:

  1. track the engine speed through each listed segment of a recording (enginetrack.py) and integrate it to crank cycles;
  2. label every cycle by its rpm and load: revs rising or held = on throttle, revs falling = overrun; the segments marked
     "idle" (steady idle) set the recordings' idle rpm, and every cycle within IDLE_BAND of it serves both loads;
  3. map the family's rev range onto the recordings' (design choice: free CC0 recordings rev to 3..7 x idle, the game's families
     span ~8 x): the cell at game rpm r takes its cycles from source rpm w(r) = rec_idle * (r / idle) ^ g, with g chosen so the
     limiter lands on the highest on-throttle rpm recorded. The pitch is still exactly r (the cells play at r / rpmRef); the
     timbre is the recording's at w(r), pitched up by r / w(r) (`pitch`, 1 at idle, at most MAX_PITCH at the limiter);
  4. for each cell take the cycles whose rpm is within RPM_TOL of w(r) (and of its load), resample them in the crank-angle
     domain so each cycle is exactly cycleSamples long (order resampling), and join runs of them with one-cycle cross-fades into a
     seamless loop of the cell's length;
  5. rotate every cell so its cycle-averaged waveform lines up with its neighbour's (circular cross-correlation): cross-fading two
     cells then morphs the timbre instead of comb-filtering two offset pulse trains.

Loudness is not set here: the Godot export scales each cell to the RMS the synth's design gives that rpm and load.
Usage: python3 tools/audio-recorded/engines.py [--review DIR]   (--review writes a tracking sheet per recording)
Needs numpy, scipy (and Pillow for --review), ffmpeg and node on the path.
"""
import argparse
import json
import os
import subprocess
import sys
import wave

import numpy as np
from scipy import signal

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
from enginetrack import track  # noqa: E402

DIR = os.path.dirname(os.path.abspath(__file__))
ROOT = os.path.dirname(os.path.dirname(DIR))
OUT = os.path.join(ROOT, "public", "assets", "audio", "recorded")
SR = 44100
UP = 4                   # source oversampling before the angle-domain interpolation
RPM_TOL = (0.06, 0.1, 0.15, 0.25)   # cycles within this share of a cell's rpm, the tightest that yields MIN_CYCLES
MIN_CYCLES = 6           # distinct cycles a cell wants; fewer (down to MIN_RUN, at the widest tolerance) is reported as `sparse`:
                         # the loop then repeats a short stretch, which a cell between two well-covered ones gets away with
MIN_RUN = 3              # shortest run of consecutive cycles used (shorter runs are all cross-fade)
MAX_PITCH = 3.0          # the most a cell may pitch its recording up (r / w(r)); past that a family needs a recording that revs higher
CONF_MIN = 0.3           # tracker confidence a frame needs (enginetrack.py: path salience above the frame's median, / its best)
LOAD_RATE = 250.0        # rpm/s: rising faster is on throttle, falling faster is overrun
IDLE_BAND = 1.15         # x the recordings' idle rpm: idle, usable for both loads
OVERRUN_LP = 900.0       # Hz as heard: a family whose recordings never lift off ("overrun": "derived") gets overrun cells from its
                         # on-throttle cycles through this low-pass (12 dB/oct), the closed-throttle muffle (the synth's lpOff)
ALIGN_ORDERS = 40        # the alignment correlates the cycle average up to this engine order (the pulse shape, not the hiss)


def grid():
    js = ("import {ENGINE_FAMILIES as F, ENGINE_LOADS as L, engineRpms, cycleSamples, engineLoopCycles} from './src/audio/cars.js';"
          "const o={};for(const f in F)o[f]={rpms:engineRpms(f),P:cycleSamples(f),nC:engineLoopCycles(f),"
          "idle:F[f].idle,limiter:F[f].limiter,rpmRef:F[f].rpmRef};console.log(JSON.stringify({loads:L,fam:o}))")
    out = subprocess.run(["node", "--input-type=module", "-e", js], cwd=ROOT, capture_output=True, text=True, check=True).stdout
    g = json.loads(out)
    if g["loads"] != [0, 1]:
        raise SystemExit(f"engines.py expects ENGINE_LOADS [0, 1], cars.js has {g['loads']}")
    return g["fam"]


def decode(path):
    raw = subprocess.run(["ffmpeg", "-v", "error", "-nostdin", "-i", path, "-ac", "1", "-ar", str(SR), "-f", "f32le", "-"],
                         capture_output=True, check=True).stdout
    return np.frombuffer(raw, dtype=np.float32).astype(np.float64)


def cycles_of(src, seg, review):
    """Track one segment; returns a list of dicts per crank cycle: t0, t1 (s in the source), rpm, load ('on'/'off'/'idle')."""
    x = decode(os.path.join(DIR, "raw", src["id"] + ".mp3"))
    t0, t1 = seg["t"]
    a = x[int(t0 * SR):int(t1 * SR)]
    if len(a) < SR:
        raise SystemExit(f"{src['id']} segment {seg['t']}: under 1 s of audio (the file is {len(x) / SR:.1f} s)")
    at, arpm = seg["anchor"]
    lo, hi = seg.get("range", [400, 9500])
    t, rpm, conf = track(a, SR, src.get("comb", src["cyl"]), lo, hi, at - t0, arpm, steady=bool(seg.get("idle")))
    if review is not None:
        os.makedirs(review, exist_ok=True)
        seg["_cyl"] = src.get("comb", src["cyl"])
        review_sheet(os.path.join(review, f"{src['id']}_{t0:g}.png"), (src["id"], seg, a, t, rpm, conf))
    if seg.get("idle"):
        # a marked idle is steady at its measured rpm: the track's own confidence is not needed there (faint combs score low), but
        # it must stay on the measured comb
        off = np.abs(rpm / arpm - 1)
        if np.percentile(off, 90) > 0.1:
            raise SystemExit(f"{src['id']} idle segment {seg['t']}: the track leaves {arpm} rpm by over 10 % (90th percentile "
                             f"{np.percentile(off, 90):.0%}); the stretch is not a steady idle or the anchor rpm is wrong")
    # crank cycles: phase(t) = integral of rpm / 120
    ph = np.concatenate([[0.0], np.cumsum((rpm[1:] + rpm[:-1]) / 2 * np.diff(t) / 120.0)])
    rate = np.gradient(signal.savgol_filter(rpm, 21, 2), t)
    out = []
    for m in range(int(np.floor(ph[-1]))):
        ta, tb = np.interp([m, m + 1], ph, t)
        sel = (t >= ta) & (t <= tb + 1e-9)
        if not sel.any():
            sel = np.abs(t - (ta + tb) / 2) == np.abs(t - (ta + tb) / 2).min()
        if conf[sel].min() < CONF_MIN and not seg.get("idle"):
            out.append(None)          # a break: runs never cross an unsure frame
            continue
        r, d = float(rpm[sel].mean()), float(rate[sel].mean())
        load = "idle" if seg.get("idle") else ("off" if d < -LOAD_RATE else "on")
        out.append({"src": src["id"], "x": a, "ph": ph, "t": t, "m": m, "rpm": r, "load": load, "t0": t0 + ta})
    return out


def runs_for(cyc, rpm, load, tol):
    """Runs of consecutive usable cycles within tol of rpm for this load."""
    ok = lambda c: c is not None and abs(c["rpm"] / rpm - 1) <= tol and (c["load"] == load or c["load"] == "idle")  # noqa: E731
    runs, cur = [], []
    for c in cyc:
        if ok(c) and (not cur or (c["src"] == cur[-1]["src"] and c["m"] == cur[-1]["m"] + 1 and c["x"] is cur[-1]["x"])):
            cur.append(c)
        else:
            if len(cur) >= MIN_RUN:
                runs.append(cur)
            cur = [c] if ok(c) else []
    if len(cur) >= MIN_RUN:
        runs.append(cur)
    return runs


_up = {}


def angle_resample(run, P, real_rpm):
    """The run's cycles as len(run) * P samples, each crank cycle exactly P samples (order resampling)."""
    c0 = run[0]
    key = id(c0["x"])
    if key not in _up:
        _up[key] = signal.resample_poly(c0["x"], UP, 1)
    xu = _up[key]
    m0, n = c0["m"], len(run)
    # band limit: a cycle of 120 * SR / rpm source samples becomes P samples; when that shrinks it, low-pass first
    shrink = P / (120.0 * SR / real_rpm)
    phase = m0 + np.arange(n * P) / P
    ts = np.interp(phase, c0["ph"], c0["t"]) * SR * UP
    if shrink < 1:
        sos = signal.butter(8, 0.45 * shrink * 2 / UP, output="sos")
        seg_lo, seg_hi = int(ts[0]) - 4000, int(ts[-1]) + 4000
        seg_lo = max(seg_lo, 0)
        part = signal.sosfiltfilt(sos, xu[seg_lo:min(seg_hi, len(xu))])
        return np.interp(ts - seg_lo, np.arange(len(part)), part)
    return np.interp(ts, np.arange(len(xu)), xu)


def build_cell(cyc, target, load, P, nC, label, derived=False):
    """Loop of nC cycles from the recorded cycles near source rpm `target`."""
    lk = "on" if load == 1 or derived else "off"
    for tol in RPM_TOL:
        runs = runs_for(cyc, target, lk, tol)
        if sum(len(r) for r in runs) >= MIN_CYCLES:
            break
    if sum(len(r) for r in runs) < MIN_RUN:
        near = sorted(c["rpm"] for c in cyc if c is not None and (c["load"] == lk or c["load"] == "idle"))
        raise SystemExit(f"{label}: {sum(len(r) for r in runs)} {lk} cycles within {RPM_TOL[-1]:.0%} of {target:.0f} rpm (need "
                         f"{MIN_CYCLES} in runs of {MIN_RUN}); the recordings' {lk} cycles span "
                         f"{near[0] if near else 0:.0f}..{near[-1] if near else 0:.0f} rpm: add a segment that covers it")
    # longest runs first, then fill the loop: pieces of whole cycles joined with one-cycle linear cross-fades
    runs.sort(key=len, reverse=True)
    pieces, total = [], 0
    k = 0
    while total < nC:
        r = runs[k % len(runs)]
        take = min(len(r), nC - total + 1)          # +1: the cycle the next join cross-fades over
        sub = r[:max(take, MIN_RUN)]
        pieces.append(angle_resample(sub, P, np.mean([c["rpm"] for c in sub])))
        total += len(sub) - 1
        k += 1
    fade = np.linspace(0.0, 1.0, P, endpoint=False)
    y = pieces[0]
    for p in pieces[1:]:
        y = np.concatenate([y[:-P], y[-P:] * (1 - fade) + p[:P] * fade, p[P:]])
    L = nC * P
    if len(y) < L + P:
        y = np.concatenate([y, y[P:P + (L + P - len(y))]])
    # close the loop: the cycle after L cross-fades into the first
    y = y[:L + P].copy()
    y[:P] = y[L:L + P] * (1 - fade) + y[:P] * fade
    used = sorted({(c["src"], c["m"]) for r in runs for c in r})
    return y[:L], {"cycles": len(used), "sparse": len(used) < MIN_CYCLES,
                   "from": sorted({c["src"] for r in runs for c in r}),
                   "rpmUsed": round(float(np.mean([c["rpm"] for r in runs for c in r])))}


def cycle_avg(y, P, nC):
    a = y.reshape(nC, P).mean(axis=0)
    return a


def align(cells, P, nC, rpm_of):
    """Rotate cells so neighbours' cycle averages correlate best; chain through the on-load cells by rpm, then each overrun cell
    to the on-load cell at its rpm."""
    order = sorted([k for k in cells if k[1] == 1], key=lambda k: k[0]) + sorted([k for k in cells if k[1] == 0], key=lambda k: k[0])
    done = {}
    for k in order:
        ref = (k[0] - 1, 1) if k[1] == 1 else (k[0], 1)
        if ref not in done:
            done[k] = cells[k]
            continue
        b, a = cycle_avg(done[ref], P, nC), cycle_avg(cells[k], P, nC)
        sos = signal.butter(4, min(0.9, 2.0 * ALIGN_ORDERS / P), output="sos")
        bf, af = signal.sosfiltfilt(sos, np.tile(b, 3))[P:2 * P], signal.sosfiltfilt(sos, np.tile(a, 3))[P:2 * P]
        xc = np.fft.irfft(np.fft.rfft(bf) * np.conj(np.fft.rfft(af)), P)
        s = int(np.argmax(xc))
        done[k] = np.roll(cells[k], s)
    return done


def write_wav(path, y):
    pk = np.max(np.abs(y)) or 1.0
    d = (y / pk * 0.9 * 32767).astype("<i2")
    with wave.open(path, "wb") as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(SR)
        w.writeframes(d.tobytes())


def review_sheet(path, item):
    from PIL import Image, ImageDraw
    from enginetrack import spectrogram
    sid, seg, a, t, rpm, conf = item
    f, tt, s = spectrogram(a, SR)
    keep = f <= 1000
    s = s[keep][::-1]
    img = (255 * np.clip(s / max(np.percentile(s, 99.5), 1e-9), 0, 1)).astype(np.uint8)
    im = Image.fromarray(img).convert("RGB").resize((1400, 300))
    d = ImageDraw.Draw(im)
    W, H = im.size
    fire = rpm * seg["_cyl"] / 120
    d.line([(i * W / len(t), H - fire[i] / 1000 * H) for i in range(len(t))], fill=(255, 60, 60), width=1)
    for i in range(len(t)):
        if conf[i] < CONF_MIN:
            d.point((i * W / len(t), 2), fill=(255, 255, 0))
    d.text((4, 4), f"{sid} {seg['t']} rpm {rpm.min():.0f}..{rpm.max():.0f}", fill=(255, 255, 0))
    im.save(path)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--review", help="write a tracking sheet per segment to this directory")
    args = ap.parse_args()
    src = json.load(open(os.path.join(DIR, "sources.json")))
    eng = src.get("engines")
    if not eng:
        raise SystemExit("sources.json has no \"engines\"")
    g = grid()
    os.makedirs(os.path.join(OUT, "engines"), exist_ok=True)
    review = args.review
    index = {"version": 1, "sampleRate": SR, "families": {}}
    for fam, sources in eng.items():
        if fam not in g:
            raise SystemExit(f"sources.json engines: \"{fam}\" is not an engine family in src/audio/cars.js")
        G = g[fam]
        modes = {s.get("overrun", "recorded") for s in sources}
        if len(modes) != 1 or not modes <= {"recorded", "derived"}:
            raise SystemExit(f"{fam}: overrun must be recorded or derived, the same for every source (got {sorted(modes)})")
        overrun = modes.pop()
        cyc = []
        for s in sources:
            for seg in s["segments"]:
                cyc += cycles_of(s, seg, review)
                cyc.append(None)
        real = [c for c in cyc if c is not None]
        idle_c = [c["rpm"] for c in real if c["load"] == "idle"]
        if len(idle_c) < MIN_CYCLES:
            raise SystemExit(f"{fam}: {len(idle_c)} sure cycles in segments marked \"idle\"; mark a steady idle stretch (\"idle\": true)")
        rec_idle = float(np.median(idle_c))
        for c in real:
            if c["rpm"] < rec_idle * IDLE_BAND:
                c["load"] = "idle"
        rec_top = float(np.percentile([c["rpm"] for c in real if c["load"] == "on"], 99))
        gam = np.log(rec_top / rec_idle) / np.log(G["limiter"] / G["idle"])
        w = lambda r: rec_idle * (r / G["idle"]) ** gam  # noqa: E731
        top_pitch = G["limiter"] / w(G["limiter"])
        print(f"[engines] {fam}: recordings idle {rec_idle:.0f} rpm, top on throttle {rec_top:.0f} rpm; game {G['idle']}..{G['limiter']} "
              f"-> pitch x{G['idle'] / w(G['idle']):.2f} at idle .. x{top_pitch:.2f} at the limiter")
        if top_pitch > MAX_PITCH:
            raise SystemExit(f"{fam}: the recordings reach {rec_top:.0f} rpm, so the limiter ({G['limiter']}) would pitch them x{top_pitch:.2f} "
                             f"(> {MAX_PITCH}); add a recording that revs higher")
        cells, info = {}, {}
        for ri, r in enumerate(G["rpms"]):
            for li in (0, 1):
                derived = li == 0 and overrun == "derived"
                y, inf = build_cell(cyc, w(r), li, G["P"], G["nC"], f"{fam} r{ri} ({r} rpm) load {li}", derived)
                if derived:
                    # a file frequency F plays at F * r / rpmRef: put the corner at OVERRUN_LP as heard
                    fc = OVERRUN_LP * G["rpmRef"] / r
                    fr = np.fft.rfftfreq(len(y), 1.0 / SR)
                    y = np.fft.irfft(np.fft.rfft(y) / (1.0 + (fr / fc) ** 2), len(y))
                    inf["overrun"] = "derived"
                inf["pitch"] = round(r / inf["rpmUsed"], 3)
                cells[(ri, li)] = y
                info[(ri, li)] = inf
        cells = align(cells, G["P"], G["nC"], lambda ri: G["rpms"][ri])
        files = {}
        for (ri, li), y in cells.items():
            rel = f"engines/{fam}_r{ri}_l{li}.wav"
            write_wav(os.path.join(OUT, rel), y)
            files[f"{ri}_{li}"] = {"file": rel, "rpm": G["rpms"][ri], "load": li, **info[(ri, li)]}
            print(f"[engines] {fam} r{ri} {G['rpms'][ri]:5d} rpm load {li}: {info[(ri, li)]['cycles']:3d} cycles from "
                  f"{','.join(info[(ri, li)]['from'])} at {info[(ri, li)]['rpmUsed']} rpm, pitch x{info[(ri, li)]['pitch']}"
                  + ("  SPARSE" if info[(ri, li)]["sparse"] else ""))
        cyls = {s["cyl"] for s in sources}
        if len(cyls) != 1:
            raise SystemExit(f"{fam}: recordings of engines with different cylinder counts {sorted(cyls)} cannot share a grid")
        index["families"][fam] = {"cycleSamples": G["P"], "loopSamples": G["P"] * G["nC"], "cylinders": cyls.pop(),
                                  "recordedIdle": round(rec_idle), "recordedTop": round(rec_top), "files": files,
                                  "sources": [{k: v for k, v in s.items() if k != "segments"} for s in sources]}
    with open(os.path.join(OUT, "engines.json"), "w") as fh:
        json.dump(index, fh, indent=1)
        fh.write("\n")
    print(f"[engines] {len(index['families'])} families")


if __name__ == "__main__":
    main()
