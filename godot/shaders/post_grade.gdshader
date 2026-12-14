// Screen-space finish, the part of src/render/post.js that Godot has no built-in for. Godot already provides (see
// TimeOfDay): bloom (Environment glow), AO (SSAO), tone mapping (AgX), fog, exposure. What is left, and lives here:
//   - the grade: tone tint lo/hi, black point, contrast about a pivot, saturation, white point, bright-end shoulder
//   - vignette, film grain, an optional contrast-adaptive sharpen and chromatic aberration (all off or tiny by default)
// It runs on a full-screen CanvasLayer, i.e. on the already tone-mapped picture; the JS ran the grade right after its AgX
// curve too (display-linear), so the maths is the same. Vignette sits after the curve here (before it in JS): same look,
// slightly different falloff in the highlights.
shader_type canvas_item;
render_mode unshaded;

uniform sampler2D screen_tex : hint_screen_texture, filter_linear_mipmap, repeat_disable;

uniform float vignette = 0.42;
uniform float black = 0.002;
uniform float pivot = 0.42;
uniform float contrast = 1.2;
uniform float sat = 1.3;
uniform float white = 1.1;
uniform float shoulder = 0.0;
uniform vec3 tone_lo = vec3(0.95, 1.0, 1.07);
uniform vec3 tone_hi = vec3(1.04, 1.0, 0.95);
uniform vec3 wb = vec3(1.0);        // white balance gains (TodLook "wb"), applied with the tone tint
uniform float agx_punch = 1.0;   // 1 = apply the JS AgX variant's extra punch (pow 1.12, saturation 1.22) on top of Godot's stock AgX
uniform float grade_mix = 1.0;      // ?grade= in the JS: 0 shows the plain tone-mapped picture
uniform float grain = 0.014;
uniform float sharpen = 0.0;
uniform float ca = 0.0;
uniform float aspect = 1.7778;
uniform float seed = 0.0;

float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 to_lin(vec3 c) { return mix(c / 12.92, pow((c + 0.055) / 1.055, vec3(2.4)), step(0.04045, c)); }
vec3 to_srgb(vec3 c) { return mix(c * 12.92, 1.055 * pow(max(c, vec3(1e-6)), vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c)); }

void fragment() {
	vec2 uv = SCREEN_UV;
	vec2 px = SCREEN_PIXEL_SIZE;
	vec2 cc = uv - 0.5;
	float r2 = dot(cc * vec2(aspect, 1.0), cc * vec2(aspect, 1.0));
	vec3 s = textureLod(screen_tex, uv, 0.0).rgb;
	if (ca > 0.0) {
		vec2 off = cc * r2 * ca;
		s.r = textureLod(screen_tex, uv + off, 0.0).r;
		s.b = textureLod(screen_tex, uv - off, 0.0).b;
	}
	// contrast-adaptive sharpen on the display picture (cross neighbours, clamped to the neighbourhood: no ringing)
	if (sharpen > 0.0) {
		vec3 sN = textureLod(screen_tex, uv + vec2(0.0, px.y), 0.0).rgb, sS = textureLod(screen_tex, uv - vec2(0.0, px.y), 0.0).rgb;
		vec3 sE = textureLod(screen_tex, uv + vec2(px.x, 0.0), 0.0).rgb, sW = textureLod(screen_tex, uv - vec2(px.x, 0.0), 0.0).rgb;
		vec3 mn = min(s, min(min(sN, sS), min(sE, sW))), mx = max(s, max(max(sN, sS), max(sE, sW)));
		vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, vec3(1e-3)), 0.0, 1.0));
		vec3 wgt = -amp * (sharpen * 0.2);
		s = clamp((s + (sN + sS + sE + sW) * wgt) / (1.0 + 4.0 * wgt), mn, mx);
	}
	vec3 c = to_lin(s);
	// src/render/post.js agx(): 'a slightly punchier look than base AgX'. Godot's AgX has no such knob, so the same two
	// operations are applied here to the tone-mapped picture (approximation: the JS did them inside the AgX curve).
	if (agx_punch > 0.0) {
		vec3 p = pow(max(c, vec3(0.0)), vec3(1.12));
		p = mix(vec3(luma(p)), p, 1.22);
		c = mix(c, p, agx_punch);
	}
	c *= 1.0 - vignette * smoothstep(0.18, 1.25, r2);
	// ---- grade, in display-linear (post.js composite)
	float l = luma(c);
	vec3 graded = c;
	graded *= mix(tone_lo, tone_hi, smoothstep(0.02, 0.6, l)) * wb;
	graded = max(graded - black, 0.0) / (1.0 - black);
	float gl = sqrt(clamp(luma(graded), 0.0, 1.0));
	float gp = pivot;
	float gc = gl < gp ? gp * pow(gl / gp, contrast) : 1.0 - (1.0 - gp) * pow((1.0 - gl) / (1.0 - gp), 1.0 + (contrast - 1.0) * 0.35);
	graded *= (gc * gc) / max(gl * gl, 1e-5);
	float gs = luma(graded);
	graded = max(mix(vec3(gs), graded, sat), 0.0);
	graded *= white;
	float peak = max(graded.r, max(graded.g, graded.b));
	float excess = max(peak - 0.68, 0.0);
	graded *= 1.0 - shoulder * excess * excess / max(0.01, peak * (0.40 + excess));
	c = clamp(mix(c, graded, grade_mix), 0.0, 1.0);
	// ---- film grain, strongest in the mid-shadows, plus sub-LSB dither against banding
	vec2 gp0 = FRAGCOORD.xy + seed * vec2(37.0, 17.0);
	float n = fract(sin(dot(gp0, vec2(12.9898, 78.233))) * 43758.5453) + fract(sin(dot(gp0, vec2(39.346, 11.135))) * 24634.6345) - 1.0;
	vec2 gq = floor(FRAGCOORD.xy * 0.5) + seed * vec2(13.0, 53.0);
	n = n * 0.7 + (fract(sin(dot(gq, vec2(12.9898, 78.233))) * 43758.5453) + fract(sin(dot(gq, vec2(39.346, 11.135))) * 24634.6345) - 1.0) * 0.7;
	vec3 o = to_srgb(clamp(c, 0.0, 1.0));      // (the JS grains the encoded picture)
	float lg = luma(o);
	o += n * grain * (0.35 + 0.65 * (1.0 - lg)) * smoothstep(0.0, 0.06, lg + 0.02);
	COLOR = vec4(o, 1.0);
}
