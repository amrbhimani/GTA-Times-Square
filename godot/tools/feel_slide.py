"""Foot slide per step from the bot's feel probe CSV (scripts/game/main_bot.gd --feel=PATH).

For each steady part of a gait (the phase minus its first SETTLE seconds, while he speeds up), every run of frames in which
a foot is on the ground counts as one step; its slide is how far the sole's contact point moved over the ground during
it: per frame, the movement of the sole point that was lowest the frame before (column lslip / rslip), summed. On the
ground is judged two ways:
  flag    the character's own is_foot_planted() (plant_l / plant_r);
  height  the sole within CONTACT m of its lowest height in that phase (columns ly / ry), the same test for any
          animation system.

    python3 godot/tools/feel_slide.py godot/shots/lead_anim/feel_after.csv

With --sweep, the CSV of tools/lead_slide_sweep.gd (one straight walk per speed, columns speed,t,side,y,dx,dz): per speed,
steps by the height criterion with SWEEP_CONTACT, their slide and its signed part along the travel (+: the planted foot
creeps forward, the cycle plays too slowly for the ground speed).

    python3 godot/tools/feel_slide.py --sweep godot/shots/lead_anim/sweep.csv
"""
import csv
import sys

SETTLE = 1.0     # s at the start of a phase that are skipped (still changing pace)
CONTACT = 0.02   # m
SWEEP_CONTACT = 0.01   # m: the sweep's soles are measured at 60 Hz with no camera noise, so a tighter contact test


def steps(rows, foot, on):
    out = []
    run = []
    for r in rows + [None]:
        if r is not None and on(r):
            run.append(r)
            continue
        if len(run) >= 2:
            out.append(sum(float(r[foot + "slip"]) for r in run[1:]))
        run = []
    return out


def main(path):
    with open(path) as f:
        rows = list(csv.DictReader(f))
    for phase in ["walk", "jog", "sprint"]:
        ph = [r for r in rows if r["phase"] == phase]
        if not ph:
            continue
        t0 = float(ph[0]["t"]) + SETTLE
        ph = [r for r in ph if float(r["t"]) >= t0]
        speed = sum(float(r["speed"]) for r in ph) / len(ph)
        line = f"{phase:7s} {speed:4.2f} m/s"
        for name in ["flag", "height"]:
            if name == "height" and "ly" not in ph[0]:
                continue
            all_steps = []
            for foot in ["l", "r"]:
                if name == "flag":
                    on = lambda r, foot=foot: r["plant_" + foot] == "1"
                else:
                    lo = min(float(r[foot + "y"]) for r in ph)
                    on = lambda r, foot=foot, lo=lo: float(r[foot + "y"]) < lo + CONTACT
                all_steps += steps(ph, foot, on)
            if all_steps:
                all_steps.sort()
                mean = sum(all_steps) / len(all_steps)
                line += f" | {name}: {len(all_steps)} steps, slide mean {mean * 100:.1f} cm, median {all_steps[len(all_steps) // 2] * 100:.1f} cm, max {all_steps[-1] * 100:.1f} cm"
            else:
                line += f" | {name}: no planted steps"
        print(line)


def sweep(path):
    with open(path) as f:
        rows = list(csv.DictReader(f))
    for speed in sorted({r["speed"] for r in rows}, key=float):
        slides = []
        along = []
        for side in "01":
            run_rows = [r for r in rows if r["speed"] == speed and r["side"] == side]
            lo = min(float(r["y"]) for r in run_rows)
            run = []
            for r in run_rows + [None]:
                if r is not None and float(r["y"]) < lo + SWEEP_CONTACT:
                    run.append(r)
                    continue
                if len(run) >= 2:
                    slides.append(sum((float(x["dx"]) ** 2 + float(x["dz"]) ** 2) ** 0.5 for x in run[1:]))
                    along.append(sum(float(x["dz"]) for x in run[1:]))
                run = []
        if slides:
            print(f"{float(speed):5.2f} m/s: {len(slides):2d} steps, slide mean {100 * sum(slides) / len(slides):4.1f} cm, "
                  f"along the travel {100 * sum(along) / len(along):+5.1f} cm")
        else:
            print(f"{float(speed):5.2f} m/s: no planted steps")


if __name__ == "__main__":
    if sys.argv[1] == "--sweep":
        sweep(sys.argv[2])
    else:
        main(sys.argv[1])
