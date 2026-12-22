// Holds the frame rate by choosing how many pixels are drawn.
//
// Give it a list of quality levels, best first, and the time each frame took. It answers with a new level when the
// picture should change. Every change reallocates the render targets (one long frame) and alters how sharp the
// picture is, so changes are rare: it takes a second and a half of missed frames to step down, ten good seconds
// to try a step up, and a step up that had to be taken back is not tried again for a while (twice as long each time).
//
// Pixels are not always the limit. If two steps down in a row did not make frames any shorter, the processor is
// what is slow, and a blurred picture buys nothing: it goes back to the level it came from and stays there a minute.
const WINDOW = 45;          // frames in one measurement
const SETTLE = 30;          // frames ignored after a change (new targets, a restarted temporal history)
const TRIM = 2;             // longest frames of a window left out: a street streaming in is not a slow picture
const SLOW = 1.09, VERY_SLOW = 1.5, GOOD = 1.03;   // against the target frame time (1.09: under 55 of 60 fps)
const SLOW_WINDOWS = 2, GOOD_WINDOWS = 14;
const HELPED = 0.96;        // a step down that leaves frames above this share of their old length did not help
const RETRY_MS = 30e3, RETRY_MAX_MS = 480e3, REGRET_MS = 20e3, STUCK_MS = 60e3;
const PAUSE_MS = 250;       // a gap this long is a hidden tab or a menu, not a frame

export function makeGovernor({ levels, start = 0, targetMs }) {
  let level = Math.max(0, Math.min(levels - 1, start));
  let times = [], skip = SETTLE * 4, slow = 0, good = 0;
  let noUpUntil = 0, stuckUntil = 0, retry = RETRY_MS, upAt = -Infinity;
  let trial = null;      // the last step down, until the next window tells whether it helped: { from, ms }
  let useless = null;    // steps down in a row that did not: { from: the level before the first, count }
  const go = (to) => { level = to; times = []; skip = SETTLE; slow = good = 0; return level; };

  function judge(mean, now) {
    const over = mean / targetMs;
    if (trial) {
      const helped = over <= SLOW || mean <= trial.ms * HELPED;
      useless = helped ? null : { from: useless?.from ?? trial.from, count: (useless?.count ?? 0) + 1 };
      trial = null;
      if (useless?.count >= 2) {
        const back = useless.from; useless = null; stuckUntil = now + STUCK_MS;
        return go(back);
      }
    }
    if (over > SLOW) {
      good = 0; slow++;
      if (level === levels - 1 || now < stuckUntil || (slow < SLOW_WINDOWS && over < VERY_SLOW)) return null;
      retry = now - upAt < REGRET_MS ? Math.min(RETRY_MAX_MS, retry * 2) : RETRY_MS;
      upAt = -Infinity; noUpUntil = now + retry;
      trial = { from: level, ms: mean };
      return go(Math.min(levels - 1, level + (over >= VERY_SLOW ? 2 : 1)));
    }
    slow = 0;
    if (over > GOOD || level === 0 || now < noUpUntil) { good = 0; return null; }
    if (++good < GOOD_WINDOWS) return null;
    upAt = now;
    return go(level - 1);
  }

  return {
    get level() { return level; },
    // One frame: its length and the time now, in milliseconds. Returns the new level, or null for no change.
    frame(ms, now) {
      if (ms > PAUSE_MS) { times = []; skip = SETTLE; return null; }
      if (skip > 0) { skip--; return null; }
      times.push(ms);
      if (times.length < WINDOW) return null;
      const kept = times.sort((a, b) => a - b).slice(0, WINDOW - TRIM);
      times = [];
      return judge(kept.reduce((a, b) => a + b, 0) / kept.length, now);
    },
  };
}
