// The hour of the day as numbers: where the sun is over Manhattan at a given hour, and which mix of the
// time-of-day presets (src/data/tod.js) that hour looks like. No rendering and no state, so it can be tested in
// node (tools/test/clock.test.mjs). src/core/tod.js runs the clock and applies the result.

const RAD = Math.PI / 180;

// The origin and grid bearing of the game frame: tools/citydata/frame.json (the test compares them).
export const PLACE = { lat: 40.757662609, lon: -73.985780139, gridBearingDeg: 28.979274 };
// DESIGN: every day in the game is 1 October (the street trees have turned but not dropped), on daylight saving time.
export const DAY_OF_YEAR = 274, UTC_OFFSET_H = -4;
// DESIGN: a game day lasts 48 real minutes, a game minute 2 seconds, the pace of the genre.
export const DAY_REAL_MINUTES = 48;

export const wrapHour = (h) => ((h % 24) + 24) % 24;

// The sun's height and compass bearing at a local clock hour (0..24), from the low-accuracy equations of NOAA's
// Global Monitoring Laboratory (https://gml.noaa.gov/grad/solcalc/solareqns.PDF). Refraction is left out.
//   elevation: radians above the horizon.   azimuth: atan2(z, x) in the game's axes, of the direction toward the sun.
export function sunAt(hour) {
  const g = (2 * Math.PI / 365) * (DAY_OF_YEAR - 1 + (hour - 12) / 24);
  const eqMinutes = 229.18 * (0.000075 + 0.001868 * Math.cos(g) - 0.032077 * Math.sin(g) - 0.014615 * Math.cos(2 * g) - 0.040849 * Math.sin(2 * g));
  const decl = 0.006918 - 0.399912 * Math.cos(g) + 0.070257 * Math.sin(g) - 0.006758 * Math.cos(2 * g) + 0.000907 * Math.sin(2 * g) - 0.002697 * Math.cos(3 * g) + 0.00148 * Math.sin(3 * g);
  const solarMinutes = hour * 60 + eqMinutes + 4 * PLACE.lon - 60 * UTC_OFFSET_H;
  const ha = (solarMinutes / 4 - 180) * RAD, lat = PLACE.lat * RAD;
  // toward the sun in east, north, up
  const e = -Math.cos(decl) * Math.sin(ha), n = Math.cos(lat) * Math.sin(decl) - Math.sin(lat) * Math.cos(decl) * Math.cos(ha);
  const u = Math.sin(lat) * Math.sin(decl) + Math.cos(lat) * Math.cos(decl) * Math.cos(ha);
  // into the game's axes, as tools/citydata/lib/frame.mjs does it
  const b = PLACE.gridBearingDeg * RAD, x = e * Math.cos(b) - n * Math.sin(b), z = -(e * Math.sin(b) + n * Math.cos(b));
  return { elevation: Math.asin(Math.min(1, Math.max(-1, u))), azimuth: Math.atan2(z, x) };
}

const smooth = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };

// DESIGN: how the three looks share the sky, by the sun's height in degrees. Between them they always add up to 1:
// night until the first light, the sunset look (which is also the sunrise) while the sun is near the horizon, then day.
const DAWN = [-9, -1], MORNING = [6, 20];
// The sunlight itself fades out while the sun sinks through the last degrees, and is dark before the light changes
// over to the night preset's faint fill from high up, so the change of direction is never seen.
const SUN_FADE = [-1, 5], MOON_FADE = [-2, -8];
const SUN_LOWEST = 4;   // the light never rakes lower than this: below it shadows run the length of the island
export const SUN_SET = -1.5;

// What the hour looks like: { night, sunset, midday } weights, and the direct light's two strengths (0..1).
export function lookAt(elevation) {
  const d = elevation / RAD, midday = smooth(MORNING[0], MORNING[1], d), night = 1 - smooth(DAWN[0], DAWN[1], d);
  return { weights: { night, sunset: 1 - midday - night, midday }, sun: smooth(SUN_FADE[0], SUN_FADE[1], d), moon: smooth(MOON_FADE[0], MOON_FADE[1], d), up: d > SUN_SET };
}

// The direction light and shadows come from, as [x, y, z] toward the sun.
export function lightDir({ elevation, azimuth }) {
  const el = Math.max(SUN_LOWEST * RAD, elevation);
  return [Math.cos(azimuth) * Math.cos(el), Math.sin(el), Math.sin(azimuth) * Math.cos(el)];
}

// The named parts of the day, in the order the skip key visits them (DESIGN hours; sunrise is 6:53 and sunset 18:38).
export const PARTS = [
  { id: 'sunrise', label: 'Sunrise', hour: 7.25, look: 'sunset' },
  { id: 'midday', label: 'Day', hour: 12, look: 'midday' },
  { id: 'sunset', label: 'Sunset', hour: 18.1, look: 'sunset' },
  { id: 'night', label: 'Night', hour: 21, look: 'night' },
];
// Which of them an hour belongs to: the look that weighs most, and for the low sun whether it is morning.
export function partAt(hour, weights = lookAt(sunAt(hour).elevation).weights) {
  const look = weights.midday >= 0.5 ? 'midday' : weights.night >= 0.5 ? 'night' : 'sunset';
  return PARTS.find((p) => p.look === look && (look !== 'sunset' || (p.id === 'sunrise') === (hour < 12)));
}
// The next (dir 1) or previous (dir -1) named hour from this one, never the one just reached.
export function stepPart(hour, dir) {
  const ahead = (p) => wrapHour(dir * (p.hour - hour));
  return PARTS.filter((p) => ahead(p) > 0.05).sort((a, b) => ahead(a) - ahead(b))[0];
}

// 18.5 -> "18:30"
export function clockText(hour) {
  const m = Math.floor(wrapHour(hour) * 60 + 1e-6) % 1440;
  return String(Math.floor(m / 60)).padStart(2, '0') + ':' + String(m % 60).padStart(2, '0');
}

// ---- mixing presets ------------------------------------------------------------------------------------
// What a preset means when it leaves a number out: the same defaults its readers use.
const ABSENT = { sat: 1, contrast: 1, glow: 1, envGroundWarm: 0, shoulder: 0, glassSky: 1, mist: 1 };
const linear = (c) => { const s = c / 255; return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4; };
const encoded = (l) => Math.round(255 * (l <= 0.0031308 ? l * 12.92 : 1.055 * l ** (1 / 2.4) - 0.055));
function mixColor(list) {
  let out = 0;
  for (const shift of [16, 8, 0]) out |= encoded(list.reduce((a, [c, w]) => a + linear((c >> shift) & 255) * w, 0)) << shift;
  return out;
}
// One level of a preset: numbers and arrays of numbers are averaged, anything else is left to the caller.
function mixNumbers(parts, absent = () => undefined) {
  const out = {};
  for (const k of new Set(parts.flatMap(([o]) => Object.keys(o || {})))) {
    const vals = parts.map(([o, w]) => [o?.[k] ?? absent(k), w]), first = vals.find(([v]) => v !== undefined)[0];
    if (typeof first === 'number') {
      if (vals.some(([v]) => typeof v !== 'number')) throw Error(`time of day: "${k}" is missing from a preset and has no default (src/core/clock.js ABSENT)`);
      out[k] = vals.reduce((a, [v, w]) => a + v * w, 0);
    } else if (Array.isArray(first)) out[k] = first.map((_, i) => vals.reduce((a, [v, w]) => a + v[i] * w, 0));
  }
  return out;
}

// The preset an hour stands for, mixed from the named ones. `look` is lookAt()'s answer.
export function mixPresets(presets, look) {
  const w = look.weights, parts = Object.keys(w).filter((n) => w[n] > 0).map((n) => [presets[n], w[n]]);
  const block = (k, absent) => mixNumbers(parts.map(([p, x]) => [p[k], x]), absent);
  const out = mixNumbers(parts, (k) => ABSENT[k]);
  out.sky = block('sky', (k) => ABSENT[k]);
  out.fog = block('fog');
  out.post = block('post', (k) => ABSENT[k]);
  out.lights = block('lights', () => 1);
  out.glow = block('glow', () => 1);
  if (parts.every(([p]) => p.rainLook)) out.rainLook = block('rainLook');
  // The direct light is the sun's while it is up (the sunset's and the day's share of it), then the night's fill.
  if (look.up) {
    const s = w.sunset + w.midday, k = s > 0 ? w.midday / s : 0, a = presets.sunset.sun, b = presets.midday.sun;
    out.sun = { color: mixColor([[a.color, 1 - k], [b.color, k]]), intensity: (a.intensity * (1 - k) + b.intensity * k) * look.sun };
  } else out.sun = { dir: presets.night.sun.dir, color: presets.night.sun.color, intensity: presets.night.sun.intensity * look.moon };
  out.post.rays *= look.up ? look.sun : look.moon;   // (shafts point at the light: gone while it changes over)
  // Drivers have their lamps on until the sun is well up.
  out.headlights = w.midday < 0.5;
  return out;
}
