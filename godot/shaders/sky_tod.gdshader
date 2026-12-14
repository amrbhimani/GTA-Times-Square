// Sky dome + image-based light from a CC0 sky HDRI: port of src/core/sky.js (the dome) and buildStreetEnv in
// src/render/index.js (the environment the lit materials reflect).
//
// Godot renders a sky shader twice: the visible background, and the radiance cubemap that feeds ambient light and
// reflections (AT_CUBEMAP_PASS). That maps one to one onto the two JS shaders:
//   background     the dome: image x gain, saturation and contrast about grey, hazy below the horizon
//   radiance       the "street" environment: the same image with everything below about 25 degrees faded toward a dim
//                  city tone, the sun disc clamped (the DirectionalLight3D is the sun) and a dark ground, x env intensity
// The lookup is written out the way sky.js does it, not left to Godot's panorama mapping, so a sun bearing means the
// same thing in both engines: u = (atan2(z, x) - rot) / 2pi + 0.5, v = 0.5 - elevation / pi (HDR files store the zenith in row 0).
//
// Night (night_mix > 0): the HDRI (a sunset image turned down) read as a flat brown-grey sheet. Over Manhattan at night the
// sky is a light-polluted gradient: near black-blue overhead, a warm glow over the roofs, a low cloud deck lit from below by
// the city, the moon, and only the brightest stars in the gaps. That sky is procedural here (no texture, no time: the
// radiance cubemap is only rebuilt when a parameter changes). The colours and levels are art-direction choices, tuned by eye
// against tools/look_shots.gd.
shader_type sky;

uniform sampler2D tPano : filter_linear, repeat_enable;
uniform float rot = 0.0;            // targetAz - srcAz (radians): turns the image so its sun lies at the preset's sun azimuth
uniform float gain = 0.32;          // preset.sky.gain (the dome's intensity)
uniform float sat = 1.0;            // preset.sky.sat
uniform float con = 1.0;            // preset.sky.contrast
uniform vec3 horizon_col = vec3(0.1, 0.09, 0.11);   // below-horizon haze: cool sky patch x preset.sky.horizon
uniform float env_k = 0.42;         // preset.sky.env (scene.environmentIntensity)
uniform vec3 city_col = vec3(0.1);
uniform vec3 ground_col = vec3(0.05);
uniform float env_floor = 0.14;     // preset.sky.envFloor
uniform float sun_clamp = 5.0;      // preset.sky.sunClamp

// ---- procedural night sky (TimeOfDay: TodLook.night_sky)
uniform float night_mix = 0.0;                          // 0: the HDRI only, 1: the procedural night sky only
uniform vec3 night_zenith = vec3(0.004, 0.006, 0.014);  // overhead
uniform vec3 night_glow = vec3(0.30, 0.16, 0.11);       // urban sky glow at the horizon (sodium / LED mix seen through haze)
uniform vec3 cloud_lit = vec3(0.20, 0.12, 0.10);        // cloud base lit from below by the city
uniform float cloud_cover = 0.55;                       // 0 clear .. 1 overcast
uniform float star_k = 1.0;
uniform vec3 moon_dir = vec3(0.28, 0.86, 0.42);
uniform float moon_k = 1.0;
uniform float night_env = 0.6;                          // the night sky's weight in the radiance map (reflections, ambient)

vec3 pano(vec3 d) {
	float u = (atan(d.z, d.x) - rot) / (2.0 * PI) + 0.5;
	float v = 0.5 - asin(clamp(d.y, -1.0, 1.0)) / PI;
	return texture(tPano, vec2(u, clamp(v, 0.0, 1.0))).rgb;
}

float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float h31(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float vnoise(vec2 p) {
	vec2 i = floor(p), f = fract(p);
	vec2 u = f * f * (3.0 - 2.0 * f);
	return mix(mix(h21(i), h21(i + vec2(1, 0)), u.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), u.x), u.y);
}
float fbm(vec2 p) {
	float s = 0.0, a = 0.5;
	for (int i = 0; i < 5; i++) { s += a * vnoise(p); p = mat2(vec2(1.6, 1.2), vec2(-1.2, 1.6)) * p; a *= 0.5; }
	return s;
}

// The procedural night sky toward d (d.y >= -0.1). `detail` = 0 in the radiance pass (no stars, softer clouds).
vec3 night_sky(vec3 d, float detail) {
	float e = max(d.y, 0.0);
	// light pollution: brightest just above the roofs, falling off over ~25 degrees, a faint residue overhead
	float glow = 0.75 * exp(-e * 7.0) + 0.25 * exp(-e * 2.2);
	vec3 c = night_zenith + night_glow * glow;
	// low cloud deck: a plane ~1.5 km up, seen in perspective; lit from below, so brighter toward the horizon (closer to the
	// lit city under it) and darker overhead; thin edges let the glow through
	vec2 cp = d.xz / (e + 0.06) * 0.55;
	float n = fbm(cp + vec2(3.1, 7.7)) * 0.75 + fbm(cp * 2.7 + vec2(11.0, 2.0)) * 0.25 * detail;
	n = clamp((n - 0.48) * 2.4 + 0.5, 0.0, 1.0);                       // fbm sits in ~0.48 +- 0.12: stretch it to 0..1
	float cov = smoothstep(1.0 - cloud_cover - 0.08, 1.0 - cloud_cover + 0.18, n);
	cov *= smoothstep(0.0, 0.06, e);                                   // the deck merges into the haze at the horizon
	vec3 cloud = cloud_lit * (0.35 + 0.9 * exp(-e * 3.5)) * (0.75 + 0.5 * n);
	c = mix(c, cloud, cov * 0.92);
	// moon: a small disc with a wide soft halo in the haze; hidden behind thick cloud
	float md = dot(d, normalize(moon_dir));
	float disc = smoothstep(0.99985, 0.99992, md) * detail;
	float halo = pow(max(md, 0.0), 220.0) * 0.18 + pow(max(md, 0.0), 24.0) * 0.025;
	c += vec3(0.95, 0.97, 1.0) * moon_k * (disc * 3.5 * (1.0 - cov * 0.85) + halo * (1.0 - cov * 0.4));
	// stars: only the brightest survive the light pollution; one per sky cell at most, none near the glowing horizon
	if (detail > 0.0 && star_k > 0.0) {
		vec3 sp = d * 220.0;
		vec3 cell = floor(sp);
		float r = h31(cell);
		if (r > 0.985) {
			vec3 ctr = cell + 0.5 + (vec3(h31(cell + 3.1), h31(cell + 7.3), h31(cell + 1.7)) - 0.5) * 0.6;
			float dd = length(sp - ctr);
			float s = smoothstep(0.32, 0.0, dd) * (r - 0.985) / 0.015;
			c += vec3(0.8, 0.85, 1.0) * s * 0.35 * star_k * smoothstep(0.08, 0.45, e) * (1.0 - cov);
		}
	}
	return c;
}

void sky() {
	vec3 d = normalize(EYEDIR);
	if (AT_CUBEMAP_PASS) {
		// street environment (buildStreetEnv): the image is read at max(y, 0), so the lower hemisphere only fades to ground
		vec3 c = min(pano(vec3(d.x, max(d.y, 0.0), d.z)), vec3(sun_clamp));
		if (night_mix > 0.0) {
			c = mix(c, night_sky(vec3(d.x, max(d.y, 0.0), d.z), 0.0) * night_env / max(env_k, 1e-3), night_mix);
		}
		float open = smoothstep(0.03, 0.45, d.y);
		c = mix(city_col, c, mix(env_floor, 1.0, open));
		c = mix(c, ground_col, 1.0 - smoothstep(-0.08, 0.0, d.y));
		COLOR = c * env_k;
	} else {
		vec3 c = pano(d);
		if (sat != 1.0 || con != 1.0) {
			float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
			c = max(mix(vec3(l), c, sat), 0.0);
			float lc = pow(max(l, 1e-4), con) * pow(0.25, 1.0 - con);      // contrast about a quarter of the sky's white
			c *= lc / max(l, 1e-4);
		}
		c *= gain;
		if (night_mix > 0.0) {
			c = mix(c, night_sky(d, 1.0), night_mix);
		}
		// below the horizon the pure-sky HDRI is a mirrored smear; fade it to haze instead
		float below = 1.0 - smoothstep(-0.12, 0.0, d.y);
		vec3 haze = night_mix > 0.0 ? mix(horizon_col * 0.35 * gain, night_zenith + night_glow * 0.75, night_mix) : horizon_col * 0.35 * gain;
		COLOR = mix(c, haze, below);
	}
}
