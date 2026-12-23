// Time-of-day presets. Everything that depends on the hour is set here and nowhere else:
// sky image, sun, haze, exposure and grade, how wet the ground is, and which artificial lights
// and lit surfaces are on. src/core/tod.js applies a preset at run time (key T, or ?tod=<name>).
//
// Units follow the rest of the game: sun intensity is a three.js DirectionalLight intensity,
// local lights are candela, and the composite pre-exposes by 0.32 x `post.exposure`.
// Every gain is a multiplier on the value the module was built with at dusk, so `dusk` is all
// ones and reproduces the delivered look exactly.
//
// The sky images are CC0 from Poly Haven (see CREDITS.md). `sun.azimuth` is the compass bearing
// the light comes FROM in the level's axes: atan2(z, x), so -X (west) is PI and +Z (south) is PI/2.
// When `sun.dir` is absent the elevation is measured from the sky image itself, so the sun disc
// in the sky and the shadows on the ground always agree.

const HDR = (id) => `/assets/core/${id}/${id}_2k.hdr`;

// Three hours: midday, sunset and night. 'dusk' left the cycle in wave 2 (it could not be told
// from night); it survives as an ALIAS so old links and tools keep running: ?tod=dusk is night in the rain
// (src/core/tod.js resolves it and asks G.weather for rain). Its table entry below is kept only as the
// source of downtown's night look, which is the delivered dusk picture unchanged.
export const TOD_ORDER = ['night', 'sunset', 'midday'];
export const TOD_DEFAULT = 'night';
// (the bright hour is called "day": the label reads Day and ?tod=day names it; the preset's own
// key stays 'midday', which ?tod=midday, the tools and the proof files go on using)
export const TOD_ALIAS = { dusk: { tod: 'night', weather: 'rain' }, day: { tod: 'midday' } };

export const TOD = {
  // ---- dusk (alias, not in the cycle): just after sunset, just after rain. The delivered look, kept as
  // downtown's night (TOD_LEVEL below). ?tod=dusk resolves to night in the rain (TOD_ALIAS).
  dusk: {
    label: 'Night',
    sky: { hdr: HDR('belfast_sunset_puresky'), gain: 0.32, env: 0.42, horizon: 2.2, envCity: 1.5, envCityWarm: 0.05, envGround: 0.8, envFloor: 0.14, sunClamp: 5, glow: 1 },
    sun: { dir: [-0.975, 0.105, 0.195], color: 0xffb27a, intensity: 3.2 },
    fog: { density: 0.0021, cool: 1.1, warm: 0.5 },
    post: { exposure: 1.0, bloom: 0.34, bloomThresh: 1.35, vignette: 0.42, black: 0.002, pivot: 0.42, contrast: 1.2, sat: 1.3, white: 1.1, rays: 0.55, tone: [0.95, 1.0, 1.07, 1.04, 1.0, 0.95] },
    wetness: 0.85,
    glassSky: 1,        // how strongly upper-floor window glass mirrors the sky
    // local lights registered through G.render.addLight, by the module that registered them
    lights: { street: 1, buildings: 1, props: 1, vehicle: 1 },
    // emissive surfaces
    glow: {
      fixtures: 1,      // lamp lenses, light fittings, obstruction lights (G.mats.emissive and emissive_*)
      windows: 1,       // lit rooms behind upper-floor windows: brightness
      windowsOn: 1,     // ... and the fraction of the dusk-lit rooms that are on
      signs: 1,         // internally lit shop signs and billboards
      neon: 1,          // neon tubes and their glow cards
      interiors: 1,     // shop interiors seen through the glass
      spill: 1,         // light thrown onto the pavement from shopfronts and lamps
      shopGlass: 1,     // the night street mirrored in shop glass
      props: 1,         // lit panels on street furniture (shelter adverts, vending fronts)
      skyline: 1,       // windows and signs of the distant city
      skylineLamps: 1,  // its street lamps
      skylineCars: 1,   // its head and tail lamps
    },
    headlights: true,   // vehicles drive with lamps on
    mist: 1,            // ground mist, steam and drizzle in the air
  },

  // ---- sunset (soft, pink and purple, not a blown gold haze) ----------
  sunset: {
    label: 'Sunset',
    // The sky carries it: a CC0 dusk sky (Poly Haven qwantani_dusk_2: peach-pink at the horizon, rose and lavender
    // above, soft blue overhead). The sun sits on the skyline straight down the cross streets, so only upper floors
    // and what faces it catch a soft pink-orange light; the streets are in cool purple shade, the screens,
    // signs and lamps are on. Light haze only, exposure held so nothing blows out.
    sky: { hdr: '/assets/fx/qwantani_dusk_2_puresky/qwantani_dusk_2_puresky_2k.hdr', gain: 0.82, sat: 1.9, contrast: 1.25, env: 1.45, horizon: 1.3, envCity: 1.4, envCityWarm: 0.6, envGround: 0.85, envFloor: 0.2, sunClamp: 5, glow: 1.0 },
    // the sun low at the end of 7th Ave (the avenue runs north-south; the player starts walking south), so the
    // canyon ends in the glow, tower tops and south faces catch it, and cross streets cast long shadows
    sun: { azimuth: Math.PI / 2 + 0.05, minElevation: 0.07, maxElevation: 0.1, color: 0xff8458, intensity: 28 },
    fog: { density: 0.0012, cool: 0.85, warm: 0.9 },
    post: { exposure: 1.12, bloom: 0.34, bloomThresh: 1.4, vignette: 0.36, black: 0.003, pivot: 0.42, contrast: 1.12, sat: 1.25, white: 1.04, rays: 0.7, tone: [0.98, 0.95, 1.1, 1.08, 0.97, 0.97] },
    wetness: 0.15,
    glassSky: 1.0,
    lights: { street: 0.8, buildings: 0.85, props: 0.8, vehicle: 0.8, billboards: 0.9 },
    glow: { fixtures: 0.85, windows: 0.75, windowsOn: 0.6, signs: 0.95, neon: 1.0, interiors: 0.95, spill: 0.6, shopGlass: 0.6, props: 0.85, skyline: 0.7, skylineLamps: 0.8, skylineCars: 0.8, screens: 0.95 },
    headlights: true,
    mist: 0.3,
  },

  // ---- midday: clear daylight, dry streets with a few puddles left. --------------------------
  midday: {
    label: 'Day',
    // (wave 5: a photographic daylight, not a bright game one: exposure held down so pale stone and white shirts stay
    // off white, a deeper sky, cooler darker shade, pale grey haze down the street, muted true colour, warm highlights)
    sky: { hdr: HDR('kloofendal_48d_partly_cloudy_puresky'), gain: 1.6, sat: 0.9, env: 2.3, horizon: 1.0, envCity: 1.2, envCityWarm: 0.5, envGround: 0.9, envGroundWarm: 0.9, envFloor: 0.4, sunClamp: 8, glow: 0 },
    sun: { azimuth: Math.PI * 0.75, minElevation: 1.1, maxElevation: 1.18, color: 0xffe9cf, intensity: 17 },
    fog: { density: 0.0017, cool: 0.95, warm: 0.3 },
    post: { exposure: 1.12, bloom: 0.12, bloomThresh: 2.6, vignette: 0.34, black: 0.006, pivot: 0.44, contrast: 1.26, sat: 1.08, white: 0.97, rays: 0.12, tone: [0.95, 0.99, 1.07, 1.05, 1.0, 0.93] },
    wetness: 0.22,
    glassSky: 0.55,
    lights: { street: 0, buildings: 0, props: 0, vehicle: 0.12 },
    glow: { fixtures: 0, windows: 0, windowsOn: 0, signs: 0.12, neon: 0.1, interiors: 0.6, spill: 0, shopGlass: 0, props: 0.1, skyline: 0, skylineLamps: 0, skylineCars: 0 },
    headlights: false,
    mist: 0,
  },

  // ---- night: full dark, the sky lit only from below. Lit screens and signs carry the picture. --
  // (The sky image is the dusk one turned right down: its dim band at the horizon reads as the glow a
  // city throws into haze. The "sun" is a faint cool fill from high up, so nothing is pitch black.)
  night: {
    label: 'Night',
    sky: { hdr: HDR('belfast_sunset_puresky'), gain: 0.02, env: 0.45, horizon: 1.6, envCity: 5.0, envCityWarm: 0.3, envGround: 2.4, envFloor: 0.1, sunClamp: 2, glow: 0 },
    sun: { dir: [0.28, 0.86, 0.42], color: 0x9fb4e6, intensity: 0.22 },
    fog: { density: 0.0017, cool: 2.6, warm: 1.4 },
    post: { exposure: 1.0, bloom: 0.46, bloomThresh: 1.25, vignette: 0.44, black: 0.002, pivot: 0.4, contrast: 1.22, sat: 1.32, white: 1.12, rays: 0.2, tone: [0.96, 1.0, 1.08, 1.03, 1.0, 0.97] },
    wetness: 0.85,
    glassSky: 0.6,
    lights: { street: 1, buildings: 1, props: 1, vehicle: 1, billboards: 1 },
    glow: { fixtures: 1, windows: 1.05, windowsOn: 0.9, signs: 1.15, neon: 1.1, interiors: 1.05, spill: 1.1, shopGlass: 1, props: 1, skyline: 1.15, skylineLamps: 1, skylineCars: 1, screens: 1 },
    headlights: true,
    mist: 0.7,
  },
};

// ---- per-level looks ---------------------------------------------------------------------------
// A level may restate parts of a preset (src/core/tod.js merges them in, one level deep: sky, sun, fog,
// post, lights, glow).
// Times Square: each hour is its own weather.
//   midday  a clear blue day with broken cloud: the sun high in the south-south-west so it reaches down
//           the avenue, hard short shadows, paving nearly dry
//   sunset  a cinematic sunset: pink-orange horizon, purple sky, the sun on the skyline down the cross streets,
//           cool purple shade in the streets, the screens and signs on
//   night   the base table's night (tuned here)
// Downtown: its night is the delivered dusk picture (sun just set, sky glow in the west, everything wet), so the
// level's default look is unchanged; only the name moved.
const DUSK_AS_NIGHT = { sky: TOD.dusk.sky, sun: TOD.dusk.sun, fog: TOD.dusk.fog, post: TOD.dusk.post, wetness: TOD.dusk.wetness, glassSky: TOD.dusk.glassSky, lights: TOD.dusk.lights, glow: TOD.dusk.glow, mist: TOD.dusk.mist };
const SKY_WORLD = (id) => '/assets/world/' + id + '/' + id + '_2k.hdr';
export const TOD_LEVEL = {
  downtown: {
    night: { ...DUSK_AS_NIGHT },
    // downtown's main street (Meridian Ave) runs east-west: the sunset goes down at its western end
    sunset: { sun: { azimuth: Math.PI - 0.06, minElevation: 0.07, maxElevation: 0.1, color: 0xff8458, intensity: 28 }, sky: { gain: 0.6 }, post: { exposure: 0.95 } },
  },
  times_square: {
    midday: {
      // A lower afternoon key gives projecting frames a shadow; the sky fills the shaded avenue.
      sky: { gain: 1.74, sat: 1.08, env: 2.8, envCity: 1.4, envFloor: .60 },
      sun: { azimuth: Math.PI * .64, minElevation: .70, maxElevation: .76, color: 0xffe5c5, intensity: 36 },
      fog: { density: .00094, cool: .92, warm: .34 },
      post: { exposure: 1.21, bloom: .16, bloomThresh: 2.35, vignette: .17, black: .0006, pivot: .40, contrast: 1.14, sat: 1.055, white: 1.02, rays: .25, shoulder: .44, tone: [.94,1,1.065,1.045,1,.95] },
      rainLook: { exposure: 1.09, bloom: 1.20, fog: 1.95, skyMix: 1, skyGain: .54 },
      wetness: .10, glassSky: .70,
    },
    sunset: {
      sky: { gain: .97, sat: 1.43, contrast: 1.13, env: 1.55 },
      fog: { density: .00128 },
      wetness: .33,
      post: { exposure: 1.13, bloom: .28, bloomThresh: 1.60, vignette: .23, black: .0008, contrast: 1.10, sat: 1.12, white: 1.04, shoulder: .46, tone: [.94,.97,1.095,1.095,1.01,.905] },
      rainLook: { exposure: 1.09, bloom: 1.20, fog: 1.32, skyMix: .62, skyGain: .68 },
    },
    night: {
      // Leave a little blue in the sky behind the rooflines; street lamps still carry the exposure.
      // All design choices, tuned by eye: the street lamps and shopfront lights are raised so they throw warm
      // pools, a modest cool fill (sun and sky) keeps faces and cars readable, and the ground is only damp, so
      // lamp light shows on it and is not all mirrored away.
      sky: { gain: .095, env: 1.0, sat: .85, horizon: 1.75 },
      sun: { intensity: .7 },
      fog: { density: .00140 },
      post: { exposure: 1.12, bloom: .39, bloomThresh: 1.48, vignette: .26, black: .00045, contrast: 1.07, sat: 1.16, white: 1.06, shoulder: .54, tone: [.88,1.01,1.155,1.02,1,.94] },
      rainLook: { exposure: 1.04, bloom: 1.30, fog: 1.68, skyMix: .78, skyGain: .49 },
      lights: { street: 3.2, buildings: 1.7, props: 1, vehicle: 1, billboards: 1 },
      wetness: .55,
    },
  },
};
export function todFor(levelId, overcastDay = false) {
  const over = TOD_LEVEL[levelId] || {};
  const out = {};
  for (const name in TOD) {
    if (TOD_ALIAS[name]) continue;
    const base = TOD[name], o = over[name]; if (!o) { out[name] = base; continue; }
    const p = { ...base, ...o };
    for (const k of ['sky', 'sun', 'fog', 'post', 'lights', 'glow']) if (o[k]) p[k] = { ...base[k], ...o[k] };
    if (o.sun && o.sun.dir) p.sun = { ...o.sun };
    if (o.lights) p.lights = { ...o.lights };
    if (o.sun && o.sun.dir) { delete p.sun.azimuth; delete p.sun.minElevation; delete p.sun.maxElevation; } else if (o.sun && o.sun.azimuth !== undefined) delete p.sun.dir;
    out[name] = p;
  }
  if (overcastDay) {
    const day = out.midday;
    out.midday = { ...day,
      sky: { ...day.sky, hdr: '/assets/world/kloofendal_overcast_puresky/kloofendal_overcast_puresky_2k.hdr',
        gain: 1.45, sat: .76, env: 2.4, envFloor: .65, envCityWarm: .22 },
      sun: { dir: [-.16,.42,.89], color:0xffeedb, intensity:7.4 },
      post: { ...day.post, exposure:1.1, sat:1.04, contrast:1.05, vignette:.12, rays:0 },
      glow: { ...day.glow, windows:.25, windowsOn:.34, fixtures:.22, interiors:.92 },
    };
  }
  return out;
}
