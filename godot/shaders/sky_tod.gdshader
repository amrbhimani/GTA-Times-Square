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


vec3 pano(vec3 d) {
	float u = (atan(d.z, d.x) - rot) / (2.0 * PI) + 0.5;
	float v = 0.5 - asin(clamp(d.y, -1.0, 1.0)) / PI;
	return texture(tPano, vec2(u, clamp(v, 0.0, 1.0))).rgb;
}

void sky() {
	vec3 d = normalize(EYEDIR);
	if (AT_CUBEMAP_PASS) {
		// street environment (buildStreetEnv): the image is read at max(y, 0), so the lower hemisphere only fades to ground
		vec3 c = min(pano(vec3(d.x, max(d.y, 0.0), d.z)), vec3(sun_clamp));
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
		// below the horizon the pure-sky HDRI is a mirrored smear; fade it to haze instead
		float below = 1.0 - smoothstep(-0.12, 0.0, d.y);
		c = mix(c, horizon_col * 0.35, below);
		COLOR = c * gain;
	}
}
