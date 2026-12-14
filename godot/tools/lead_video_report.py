#!/usr/bin/env python3
"""The numbers behind the lead's locomotion videos: reads the per-frame CSVs that
   godot --path godot --fixed-fps 60 res://scenes/character_test.tscn -- --bot --seq --video --out=DIR
writes (DIR/<motion>_<view>.csv, one row per 1/60 s frame) and prints, per motion:

  spikes   the fastest body joint turn (deg/s) and its change (deg/s^2), hands, feet and toes left out, in the frames
           around each event (a start, stop or turn clip beginning or ending, a jump phase changing, the gait's cycle
           wrapping: its loop seam) against the same numbers over the steady frames; an event whose numbers are well
           above steady is a pop the eye catches
  hips     the largest change of the hips' height from one frame to the next, and of that change (m/s^2), at events and
           steady
  head     the head's height range and its pitch and roll range (deg) while moving steadily, and the largest pitch or
           roll change in one frame

  python3 godot/tools/lead_video_report.py DIR
"""
import csv
import glob
import os
import sys

WINDOW = 4          # frames either side of an event that count as the event
FPS = 60.0


def rows(path):
    with open(path) as f:
        return list(csv.DictReader(f))


def events(r):
    """frame indices where something changes: a transition clip, a jump phase, the gait's cycle wrapping"""
    out = []
    for i in range(1, len(r)):
        a, b = r[i - 1], r[i]
        if a["trans"] != b["trans"]:
            out.append((i, "trans " + (b["trans"] or "end " + a["trans"])))
        if a["jump"] != b["jump"]:
            out.append((i, "jump " + (b["jump"] or "end")))
        pa, pb = float(a["phase"]), float(b["phase"])
        if pa >= 0.0 and pb >= 0.0 and pb < pa - 0.5:
            out.append((i, "loop seam"))
    return out


def report(path):
    r = rows(path)[1:-1]   # (the first frame has no velocity yet; the last is taken as the next motion resets him)
    if len(r) < 10:
        return
    ev = events(r)
    near = set()
    for i, _ in ev:
        near.update(range(max(0, i - WINDOW), min(len(r), i + WINDOW + 1)))
    steady = [i for i in range(len(r)) if i not in near]
    wb = [float(x["wb_max"]) for x in r]
    ab = [float(x["ab_max"]) for x in r]
    hy = [float(x["hips_y"]) for x in r]
    dh = [0.0] + [(hy[i] - hy[i - 1]) * FPS for i in range(1, len(hy))]
    ddh = [0.0] + [(dh[i] - dh[i - 1]) * FPS for i in range(1, len(dh))]

    def p(vals, idx, q):
        v = sorted(vals[i] for i in idx)
        return v[min(len(v) - 1, int(q * len(v)))] if v else 0.0

    name = os.path.basename(path)[:-4]
    print(f"\n{name}: {len(r)} frames, {len(ev)} events")
    print(f"  steady    body turn p99 {p(wb, steady, 0.99):6.0f} deg/s, its change p99 {p(ab, steady, 0.99):7.0f} deg/s2;"
          f" hips rate p99 {p([abs(x) for x in dh], steady, 0.99):.2f} m/s, its change p99 {p([abs(x) for x in ddh], steady, 0.99):5.1f} m/s2")
    seen = {}
    for i, what in ev:
        win = range(max(0, i - WINDOW), min(len(r), i + WINDOW + 1))
        k = max(win, key=lambda j: ab[j])
        row = (what, max(wb[j] for j in win), ab[k], r[k]["ab_bone"], max(abs(dh[j]) for j in win), max(abs(ddh[j]) for j in win))
        if what == "loop seam":   # (seams repeat: the worst one)
            if what in seen and seen[what][2] >= row[2]:
                continue
            seen[what] = row
            continue
        print(f"  {'@%4d' % i} {what:22s} body turn {row[1]:6.0f} deg/s, change {row[2]:7.0f} deg/s2 ({row[3]}); hips rate {row[4]:.2f} m/s, change {row[5]:5.1f} m/s2")
    for what, row in seen.items():
        print(f"  worst {what:22s} body turn {row[1]:6.0f} deg/s, change {row[2]:7.0f} deg/s2 ({row[3]}); hips rate {row[4]:.2f} m/s, change {row[5]:5.1f} m/s2")
    mv = [i for i in steady if float(r[i]["speed"]) > 0.5 and r[i]["jump"] == "" and r[i]["trans"] == ""]
    if mv:
        hy_ = [float(r[i]["head_y"]) for i in mv]
        pi_ = [float(r[i]["head_pitch"]) for i in mv]
        ro_ = [float(r[i]["head_roll"]) for i in mv]
        dp = max(abs(float(r[i]["head_pitch"]) - float(r[i - 1]["head_pitch"])) for i in mv if i > 0)
        dr = max(abs(float(r[i]["head_roll"]) - float(r[i - 1]["head_roll"])) for i in mv if i > 0)
        print(f"  head (moving steadily) height range {100 * (max(hy_) - min(hy_)):4.1f} cm, pitch {min(pi_):5.1f}..{max(pi_):5.1f} deg,"
              f" roll {min(ro_):5.1f}..{max(ro_):5.1f} deg; largest change in a frame: pitch {dp:.2f} deg, roll {dr:.2f} deg")


def main():
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    files = sorted(glob.glob(os.path.join(sys.argv[1], "*.csv")))
    if not files:
        sys.exit(f"no CSVs in {sys.argv[1]}: run the --video capture first (see this file's header)")
    for f in files:
        report(f)


if __name__ == "__main__":
    main()
