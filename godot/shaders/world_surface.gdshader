// World-space surface model: port of src/materials/shader.js (GLSL injected into three's MeshStandard/Physical).
// Godot's own PBR (lights, shadows, fog, SSAO, SSR, sky IBL) does the lighting; this file only produces
// ALBEDO / ROUGHNESS / METALLIC / SPECULAR / AO / NORMAL, exactly as rfSurface() produced them.
//
// Variants are compile-time #defines, prepended by MaterialLibrary (it builds one Shader per variant):
//   RF_KIND   0 generic triplanar   1 asphalt   2 sidewalk slabs   3 kerb   4 road paint over asphalt   5 generic ground   6 glass
//   RF_OBJECT   map in object space (things that move)         RF_GLASS_T   see-through glass       RF_DOUBLE   two-sided
//   RF_TERMINAL_X / RF_TERMINAL_Z   resurfaced junction centre (kinds 1, 4)
//   RF_SPECAA   specular anti-aliasing floor (kinds 1,2,4,5): see below
// The file also compiles on its own (kind 0) so it can be opened in the editor.
//
// Differences from the three.js version, all deliberate:
//  - SSR and sky radiance cover the environment. A reflected camera limited to signs and shop interiors
//    supplies the off-screen highlights on wet streets (ScreenLights, rf_sign_map).
//  - rfFilmSpec / the highlight knee in opaque_fragment are not ported (they patched three's light loop).
//  - uRfMip (upscaler derivative scale) dropped: Godot has no such upscaler path.
//  - global uniforms: rf_wetness, rf_time, rf_rain (project.godot [shader_globals]).
shader_type spatial;

#ifndef RF_KIND
#define RF_KIND 0
#endif

#ifdef RF_GLASS_T
	#ifdef RF_DOUBLE
render_mode blend_premul_alpha, depth_draw_never, cull_disabled, diffuse_burley, specular_schlick_ggx;
	#else
render_mode blend_premul_alpha, depth_draw_never, cull_back, diffuse_burley, specular_schlick_ggx;
	#endif
#else
	#ifdef RF_DOUBLE
render_mode blend_mix, depth_draw_opaque, cull_disabled, diffuse_burley, specular_schlick_ggx;
	#else
render_mode blend_mix, depth_draw_opaque, cull_back, diffuse_burley, specular_schlick_ggx;
	#endif
#endif

global uniform float rf_wetness;
global uniform float rf_time;
global uniform float rf_rain;
global uniform sampler2D rf_sign_map : source_color, filter_linear, repeat_disable;
global uniform float rf_sign_gain;
// street grade under a point (MaterialLibrary.set_grade): heights above the ground, not above y = 0
global uniform sampler2D rf_grade : filter_linear, repeat_disable;
global uniform vec4 rf_grade_rect;   // x, z of the texture's corner; 1 / its size in metres (0 = no terrain)

uniform sampler2D tAlb : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D tNor : filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D tArm : filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D tNoise : filter_linear_mipmap_anisotropic, repeat_enable;
uniform sampler2D tFeat : filter_linear_mipmap_anisotropic, repeat_enable;
uniform float rfScale = 1.0;
uniform vec3 rfTint = vec3(1.0);   // linear
uniform vec3 rfTint2 = vec3(1.0);  // paint colour, linear
uniform vec4 rfP0 = vec4(1.0, 0.0, 0.0, 1.0);   // roughMul, roughAdd, metal, normal strength
uniform vec4 rfP1 = vec4(0.5, 0.25, 0.4, 0.0);  // porosity, macro variation, grime, paint cover (ground kinds: detail normal strength)
uniform vec4 rfP2 = vec4(0.5, 0.14, 0.4, 0.5);  // wet roughness (high points), wet roughness (pits), micro relief at puddle rims, paint roughness
uniform vec4 rfP3 = vec4(0.0, 1.0, 0.0, 1.0);   // arm mode (1 = roughness-only map), opacity, metal-from-texture, wetness scale

varying vec3 vWp;
varying vec3 vWn;
#ifdef RF_OBJECT
varying vec3 vOp;
varying vec3 vOn;
varying vec3 vO2W0;
varying vec3 vO2W1;
varying vec3 vO2W2;
#endif

void vertex() {
#ifdef RF_OFFSET
	// three's polygonOffset for decals laid on the road (paint lines): Godot has no polygon offset, so nudge clip depth
	// toward the camera (reversed-Z: larger = nearer).
	POSITION = PROJECTION_MATRIX * (VIEW_MATRIX * (MODEL_MATRIX * vec4(VERTEX, 1.0)));
	POSITION.z += POSITION.w * 2e-6;
#endif
	vWp = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
	vWn = normalize(MODEL_NORMAL_MATRIX * NORMAL);
#ifdef RF_OBJECT
	vOp = VERTEX;
	vOn = NORMAL;
	mat3 m = mat3(MODEL_MATRIX);
	vO2W0 = m[0]; vO2W1 = m[1]; vO2W2 = m[2];
#endif
}

// smoothstep that is defined for any edge order (the GLSL spec leaves edge0 >= edge1 undefined; Metal agrees)
float ss(float a, float b, float x) {
	float t = clamp((x - a) / (b - a), 0.0, 1.0);
	return t * t * (3.0 - 2.0 * t);
}

// integer hash: identical to hash2() in noise.js / MaterialLibrary.hash2, so the CPU sees the same puddles
float rfHash(ivec2 p) {
	p += 8192;
	uint h = uint(p.x) * 374761393u + uint(p.y) * 668265263u;
	h = (h ^ (h >> 13u)) * 1274126177u;
	h = h ^ (h >> 16u);
	return float(h & 65535u) / 65535.0;
}
float rfVNoise(vec2 p) {
	ivec2 i = ivec2(floor(p)); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
	float a = rfHash(i), b = rfHash(i + ivec2(1, 0)), c = rfHash(i + ivec2(0, 1)), d = rfHash(i + ivec2(1, 1));
	return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}

//@STREETS_BEGIN
// (replaced by MaterialLibrary.set_streets(): one line per street of the level, like makeStreetLookup in noise.js)
void rfStreet(vec2 xz, out float e, out float d, out float axis) {
	e = 1000.0; d = 0.0; axis = 0.0; float dd; float ee;
	dd = abs(xz.y - (0.000)); ee = dd - 10.000; if (ee < e) { e = ee; d = dd; axis = 0.0; }
}
//@STREETS_END

float rfPuddleNoise(vec2 xz) {
	return rfVNoise(xz * 0.13 + vec2(3.7, 9.1)) * 0.5 + rfVNoise(xz * 0.41 + vec2(17.3, 4.9)) * 0.32 + rfVNoise(xz * 1.27 + vec2(31.0, 8.0)) * 0.18;
}
// Water stands where the road is low: along the kerb and in the wheel ruts. The open carriageway only
// ponds in its deepest hollows. (CPU twin: MaterialLibrary.puddle_raw.)
float rfPuddleRaw(vec2 xz, float e, float d) {
	float gut = e < 0.0 ? ss(-0.9, -0.1, e) : 0.0;
	float lane = abs(mod(d, 3.3) - 1.65);
	float q = (lane - 0.8) / 0.25;
	float rut = e < -2.4 ? exp(-q * q) : 0.0;
	return rfPuddleNoise(xz) * 0.62 + 0.14 + gut * 0.30 + rut * 0.11;
}
vec4 rfN(vec2 uv) { return texture(tNoise, uv); }

// Triplanar lookup of the texture set with explicit gradients, so a face that looks along one
// axis only pays for one projection.
void rfTri(vec3 p, vec3 n, vec3 w, float scale, out vec4 alb, out vec3 nrm, out vec3 arm) {
	vec3 q = p / scale; vec3 gx = dFdx(q), gy = dFdy(q);
	alb = vec4(0.0); arm = vec3(0.0); nrm = vec3(0.0);
	float ns = rfP0.w;
	if (w.x > 0.003) {
		vec2 uv = q.zy; alb += textureGrad(tAlb, uv, gx.zy, gy.zy) * w.x;
		vec3 t = textureGrad(tNor, uv, gx.zy, gy.zy).xyz * 2.0 - 1.0; t.xy *= ns;
		vec3 tn = vec3(t.xy + n.zy, abs(t.z) * n.x);
		nrm += tn.zyx * w.x; arm += textureGrad(tArm, uv, gx.zy, gy.zy).rgb * w.x;
	}
	if (w.y > 0.003) {
		vec2 uv = q.xz; alb += textureGrad(tAlb, uv, gx.xz, gy.xz) * w.y;
		vec3 t = textureGrad(tNor, uv, gx.xz, gy.xz).xyz * 2.0 - 1.0; t.xy *= ns;
		vec3 tn = vec3(t.xy + n.xz, abs(t.z) * n.y);
		nrm += tn.xzy * w.y; arm += textureGrad(tArm, uv, gx.xz, gy.xz).rgb * w.y;
	}
	if (w.z > 0.003) {
		vec2 uv = q.xy; alb += textureGrad(tAlb, uv, gx.xy, gy.xy) * w.z;
		vec3 t = textureGrad(tNor, uv, gx.xy, gy.xy).xyz * 2.0 - 1.0; t.xy *= ns;
		vec3 tn = vec3(t.xy + n.xy, abs(t.z) * n.z);
		nrm += tn * w.z; arm += textureGrad(tArm, uv, gx.xy, gy.xy).rgb * w.z;
	}
	nrm = normalize(nrm); arm = mix(arm, vec3(1.0, arm.g, 0.0), rfP3.x);
}

// Two staggered grids of brief impact rings. A ring expires inside its cell,
// leaving no cut at a cell boundary. The normal returns to rest as it spreads.
vec2 rain_impact(vec2 coord, float clock) {
	ivec2 id = ivec2(floor(coord));
	float seed = rfHash(id);
	vec2 delta = fract(coord) - vec2(0.37) - 0.26 * vec2(seed, rfHash(id + ivec2(3, 7)));
	float age = fract(clock * (0.83 + 0.58 * seed) + seed * 27.0);
	float radius = length(delta);
	float wave = clamp((radius - age * 0.305) * 47.0, -3.14159, 3.14159);
	return delta / max(0.001, radius) * sin(wave) * (1.0 - age) * (1.0 - age);
}

#include "res://shaders/city_coverage.gdshaderinc"

void fragment() {
	if (city_hidden(FRAGCOORD.xy)) discard;
	vec3 wp = vWp;
	vec3 ng = normalize(vWn);
#ifdef RF_DOUBLE
	if (!FRONT_FACING) ng = -ng;
#endif
	vec3 rfAlb; vec3 rfNW; float rfRough; float rfMetal; float rfAO; float rfWater = 0.0; float rfAlpha = 1.0;
	float wetG = rf_wetness;
	float wet = wetG * rfP3.w;
	float camD = distance(CAMERA_POSITION_WORLD, wp);
	float wy = ss(0.45, 0.8, abs(ng.y));
	vec2 ht = normalize(vec2(-ng.z, ng.x) + vec2(1e-5, 0.0));
	// side-face coordinate: continuous on any orientation (no seams on columns), exact on axis-aligned walls
	float hy = wp.y - (rf_grade_rect.z > 0.0 ? texture(rf_grade, (wp.xz - rf_grade_rect.xy) * rf_grade_rect.zw).r : 0.0);   // height above the street grade here
	vec2 uvS = vec2(wp.x * 0.9 + wp.z * 0.7, wp.y);
	vec2 uvT = wp.xz;
	vec3 tanT = vec3(ht.x, 0.0, ht.y);
	vec2 uvN = wy > 0.5 ? uvT : uvS;

#if RF_KIND == 0 || RF_KIND == 3 || RF_KIND == 6
	// ============================ triplanar surfaces ============================
	#ifdef RF_OBJECT
	vec3 mp = vOp; vec3 mn = normalize(vOn);
		#ifdef RF_DOUBLE
	if (!FRONT_FACING) mn = -mn;
		#endif
	#else
	vec3 mp = wp; vec3 mn = ng;
	#endif
	vec3 tw = pow(abs(mn), vec3(8.0)); tw /= (tw.x + tw.y + tw.z);
	vec4 alb4; vec3 nrm; vec3 arm;
	rfTri(mp, mn, tw, rfScale, alb4, nrm, arm);
	#ifdef RF_OBJECT
	nrm = normalize(mat3(vO2W0, vO2W1, vO2W2) * nrm);
	#endif
	vec4 nzL = rfN(uvN / 23.0); vec4 nzM = rfN(uvN / 4.7); vec4 nzS = rfN(uvN / 0.83);
	vec3 base = mix(alb4.rgb, alb4.rgb * rfTint, alb4.a);
	float rough = arm.g * rfP0.x + rfP0.y;
	float metal = rfP0.z * mix(1.0, arm.b, rfP3.z);
	float por = rfP1.x; float mv = rfP1.y;

	#if RF_KIND == 6
	// ---- glass: a nearly flat pane that is never quite flat
	vec2 wv = (rfN(uvS / 1.9).rg - 0.5) * 0.034 + (rfN(uvS / 0.41 + 0.3).gb - 0.5) * 0.007;
	vec3 tanB = cross(ng, tanT);
	nrm = normalize(ng + tanT * wv.x + tanB * wv.y);
	float film = rfP1.z * (0.3 + 0.7 * nzS.b) * (0.6 + 0.6 * ss(2.4, 0.2, hy));
	float beads = ss(0.70, 0.82, rfN(vec2(uvS.x * 5.1, uvS.y * 0.09)).b) * ss(0.4, 0.7, nzM.g) * wet;
	vec4 dz = rfN(uvS * 5.7 + 0.13);
	float drops = ss(0.13, 0.06, dz.a) * ss(0.55, 0.8, nzM.r) * wet;
	nrm = normalize(nrm + (tanT * (dz.r - 0.5) + tanB * (dz.g - 0.5)) * 0.16 * drops + tanT * (dz.b - 0.5) * 0.04 * beads);
	base = mix(base, vec3(0.32, 0.30, 0.27), film * 0.22);
	rough = rfP0.y + film * 0.16 + beads * 0.03;
	rfAlpha = clamp(rfP3.y + film * 0.25, 0.0, 1.0);
	ALBEDO = base;
	NORMAL = normalize((VIEW_MATRIX * vec4(nrm, 0.0)).xyz);
	ROUGHNESS = clamp(rough, 0.02, 1.0);
	METALLIC = metal;
		#ifdef RF_GLASS_T
	// premultiplied: diffuse is attenuated by alpha, reflections are not (three: totalDiffuse * a + totalSpecular)
	ALBEDO = base * rfAlpha;
	float rfNV = clamp(dot(NORMAL, normalize(VIEW)), 0.0, 1.0);
	float rfF = 0.045 + 0.955 * pow(1.0 - rfNV, 5.0);
	ALPHA = clamp(rfAlpha + rfF * 0.85, 0.0, 1.0);
		#endif
	#else
	// ---- large-scale variation so no repeat reads down a street or up a wall
	base *= 1.0 + mv * ((nzL.r - 0.5) * 1.3 + (nzM.g - 0.5) * 0.8);
	base = mix(base, base * vec3(1.07, 1.0, 0.92), clamp((nzL.g - 0.5) * 2.0 * mv, -1.0, 1.0));
	rough *= 1.0 + mv * (nzM.r - 0.5) * 0.5;

	// ---- optional paint layer over the base (painted brick, painted metal, painted wood)
	if (rfP1.w > 0.0) {
		float lowWear = ss(1.6, 0.1, hy - 0.15) * 0.16;      // paint fails first near the ground
		float q = clamp(0.55 + (nzM.b - 0.5) * 0.62 + (nzS.r - 0.5) * 0.42 + (nzS.b - 0.5) * 0.22 + (nzL.r - 0.5) * 0.3 - lowWear - (1.0 - arm.r) * 0.25, 0.0, 1.0);
		float t = 1.0 - rfP1.w;
		float cover = ss(t - 0.035, t + 0.035, q);
		vec3 pc = rfTint2 * (1.0 + mv * ((nzM.r - 0.5) * 0.5 + (nzL.g - 0.5) * 0.4));
		pc *= mix(0.55, 1.0, ss(0.35, 0.9, arm.r)) * (0.92 + 0.16 * alb4.g);   // paint follows the relief underneath
		float edge = cover * (1.0 - ss(t + 0.035, t + 0.12, q));  // lifted rim of each chip
		base = mix(base, pc, cover); base *= 1.0 - 0.25 * edge;
		rough = mix(rough, rfP2.w * (0.85 + 0.3 * nzS.g), cover);
		metal *= 1.0 - cover;
		por = mix(por, 0.15, cover);
		nrm = normalize(mix(nrm, mix(nrm, mn, 0.2), cover));
	}

	// ---- close range: relief and speckle finer than the scan resolves (features of 2 to 7 mm).
	#ifndef RF_OBJECT
	{
		float dK = ss(7.0, 1.0, camD) * clamp(rfP0.w, 0.0, 1.5);
		vec2 uvD = uvN / 0.23; vec2 dDx = dFdx(uvD), dDy = dFdy(uvD);
		if (dK > 0.001) {
			float de = 1.5 / 256.0;
			float h0 = textureGrad(tNoise, uvD, dDx, dDy).b;
			float hx = textureGrad(tNoise, uvD + vec2(de, 0.0), dDx, dDy).b - h0;
			float hy = textureGrad(tNoise, uvD + vec2(0.0, de), dDx, dDy).b - h0;
			vec3 dT = wy > 0.5 ? vec3(1.0, 0.0, 0.0) : tanT * sign(dot(vec2(tanT.x, tanT.z), vec2(0.9, 0.7)));
			vec3 dB = wy > 0.5 ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
			nrm = normalize(nrm - (dT * hx + dB * hy) * (2.0 * dK));
			base *= 1.0 + (h0 - 0.5) * 0.20 * dK;
			rough = clamp(rough + (0.5 - h0) * 0.10 * dK, 0.0, 1.0);
		}
	}
	#endif

	// ---- grime: splash zone at the foot of walls, streaks under ledges, dirt in crevices
	float side = 1.0 - wy;
	float splash = ss(1.4, 0.05, hy - 0.15) * side;
	float ledge = hy > 4.6 ? fract((hy - 4.6) / 3.5) : hy / 4.6;
	float drip = ss(0.2, 1.0, ledge);
	float shelter = ss(0.93, 0.985, ledge);                 // just under an overhang stays dry
	// narrow runs a few centimetres wide and a metre or two long, gathered into wetter zones
	float sFine = rfN(vec2(uvS.x * 1.1, uvS.y * 0.021)).b * 0.6 + rfN(vec2(uvS.x * 2.7 + 0.3, uvS.y * 0.05)).b * 0.4;
	float sZone = nzM.r * 0.6 + nzL.a * 0.4;
	float streak = ss(0.58, 0.80, sFine) * ss(0.35, 0.7, sZone + drip * 0.3) * side;
	float dirt = rfP1.z * clamp(splash * 0.6 + streak * 0.22 + (1.0 - arm.r) * 0.45 + (nzL.b - 0.5) * 0.3, 0.0, 1.0);
	base = mix(base, base * vec3(0.34, 0.31, 0.28), dirt);
	rough = mix(rough, max(rough, 0.75), dirt * 0.6);

		#if RF_KIND == 3
	// ---- kerb: dark and wet at the gutter, scuffed arris, a joint every 2.4 m
	float sE; float sD; float sAx; rfStreet(wp.xz, sE, sD, sAx);
	float gut = ss(0.14, 0.0, hy) * side;
	base *= mix(1.0, 0.42, gut);
	float arris = ss(0.085, 0.15, hy) * side + wy * ss(0.06, 0.0, abs(sE));
	float scuff = ss(0.55, 0.8, rfN(vec2(uvS.x * 0.31, 0.37)).g + (nzS.b - 0.5) * 0.4) * arris;
	base = mix(base, vec3(0.03), scuff * 0.55);
	base *= 1.0 + 0.18 * arris * (1.0 - scuff) * nzS.g;
	float run = mix(abs(ng.x) > abs(ng.z) ? wp.z : wp.x, sAx < 0.5 ? wp.x : wp.z, wy);
	float jt = abs(fract(run / 2.4) - 0.5) * 2.4;
	float joint = 1.0 - ss(0.003, 0.008, jt);
	base *= 1.0 - 0.8 * joint; rough = mix(rough, 0.95, joint);
	splash = max(splash, gut);
		#endif

	// ---- rain: vertical faces streak, horizontal faces soak and pool
	float rainV = clamp(streak * 0.8 + splash * 0.8 + ss(0.55, 0.9, sZone) * 0.3, 0.0, 1.0) * (1.0 - shelter * 0.8);
	rainV *= ss(-0.35, 0.05, ng.y);                         // undersides stay dry
	float rainH = 0.8 + 0.2 * nzM.r;
	float w = wet * mix(rainV * mix(0.45, 1.0, ss(0.1, 0.5, por)), rainH, ss(0.3, 0.75, ng.y));
	float pool = wet * ss(0.75, 0.95, ng.y) * ss(0.5, 0.7, nzM.a * 0.6 + nzS.r * 0.4);
	base *= mix(1.0, mix(0.94, mix(0.66, 0.5, ss(0.3, 0.75, ng.y)), por), w);
	rough = mix(rough, mix(max(rough * 0.6, 0.07), rough * 0.74, por), w);
	rough = mix(rough, 0.05, pool * 0.85);
	nrm = normalize(mix(nrm, ng, pool * 0.85));
	rfWater = pool;
	rfAlb = base; rfNW = nrm; rfRough = clamp(rough, 0.03, 1.0); rfMetal = clamp(metal, 0.0, 1.0);
	rfAO = mix(1.0, arm.r, 0.85 * (1.0 - pool));
	ALBEDO = rfAlb;
	NORMAL = normalize((VIEW_MATRIX * vec4(rfNW, 0.0)).xyz);
	ROUGHNESS = rfRough;
	METALLIC = rfMetal;
	AO = rfAO; AO_LIGHT_AFFECT = 0.0;
	#endif

#else
	// ============================ ground: top-down planar mapping ============================
	bool top = ng.y > 0.5;
	vec2 xz = top ? wp.xz : uvS + vec2(733.0, 0.0);              // side faces: unwrap, away from any street
	vec3 tanB = top ? vec3(0.0, 0.0, 1.0) : vec3(0.0, 1.0, 0.0);
	vec3 tanA = top ? vec3(1.0, 0.0, 0.0) : tanT;
	float sE; float sD; float sAx; rfStreet(xz, sE, sD, sAx);
	vec4 nzL = rfN(xz / 37.0); vec4 nzM = rfN(xz / 6.3 + 0.21); vec4 nzS = rfN(xz / 1.07 + 0.57);

	// two copies of the scan at different scale and rotation, blended by noise: no visible tile
	const float RC = 0.7986; const float RS = 0.6018;
	vec2 uvA = xz / rfScale;
	vec2 uvB = vec2(RC * xz.x - RS * xz.y, RS * xz.x + RC * xz.y) / (rfScale * 1.31) + vec2(0.37, 0.71);
	float bm = ss(0.38, 0.62, rfN(xz / 11.3 + 0.4).g + (nzS.b - 0.5) * 0.25);
	vec2 gAx = dFdx(uvA), gAy = dFdy(uvA), gBx = dFdx(uvB), gBy = dFdy(uvB);
	vec3 alb = vec3(0.0); vec3 nt = vec3(0.0); vec3 arm = vec3(0.0);
	if (bm < 0.999) {
		float wA = 1.0 - bm;
		alb += textureGrad(tAlb, uvA, gAx, gAy).rgb * wA; nt += (textureGrad(tNor, uvA, gAx, gAy).xyz * 2.0 - 1.0) * wA; arm += textureGrad(tArm, uvA, gAx, gAy).rgb * wA;
	}
	if (bm > 0.001) {
		vec3 nB = textureGrad(tNor, uvB, gBx, gBy).xyz * 2.0 - 1.0;
		nB.xy = vec2(RC * nB.x + RS * nB.y, -RS * nB.x + RC * nB.y);
		alb += textureGrad(tAlb, uvB, gBx, gBy).rgb * bm; nt += nB * bm; arm += textureGrad(tArm, uvB, gBx, gBy).rgb * bm;
	}
	arm = mix(arm, vec3(1.0, arm.g, 0.0), rfP3.x);
	// the same normal map again, much finer, for the first few metres in front of the camera
	float nearK = ss(14.0, 1.5, camD);
	vec2 uvD = xz / (rfScale * 0.19) + 0.5; vec2 gDx = dFdx(uvD), gDy = dFdy(uvD);
	if (nearK > 0.0) {
		vec4 dnt = textureGrad(tNor, uvD, gDx, gDy);
		float dAO = textureGrad(tArm, uvD, gDx, gDy).r;
		nt.xy += (dnt.xy * 2.0 - 1.0) * rfP1.w * nearK;
		alb *= mix(1.0, 0.55 + 0.62 * dAO, nearK * (1.0 - rfP3.x));
		arm.r = mix(arm.r, arm.r * (0.5 + 0.62 * dAO), nearK * (1.0 - rfP3.x));
	}

	float hgt = arm.r;                                            // AO stands in for height: 1 on stone tops, 0 in pits
	float rough = arm.g * rfP0.x + rfP0.y;
	vec3 base = alb * rfTint;
	float por = rfP1.x; float normK = rfP0.w; float metal = rfP0.z;
	float extraDamp = 0.0; float pbias = 0.0; float oil = 0.0; float gloss = 0.0; float crownDry = 0.0;

	#if RF_KIND == 1 || RF_KIND == 4
	// ---- asphalt: age, wheel tracks, oil, trench repairs, cracks and tar seals
	base *= 0.74 + 0.52 * nzL.r;
	base = mix(base, base * vec3(1.10, 1.03, 0.90), nzM.g * 0.45);
	float lane = abs(mod(sD, 3.3) - 1.65);
	float trackZone = ss(-2.3, -2.7, sE);
	float tq = (lane - 0.80) / 0.30;
	float track = exp(-tq * tq) * trackZone * (0.55 + 0.45 * nzM.r);
	// wheel tracks: polished, a little lower, so they hold the water longest and read darker and glossier
	base *= 1.0 - 0.16 * track; rough -= 0.08 * track; normK *= 1.0 - 0.3 * track; gloss += track * 0.4;
	float centre = exp(-(lane / 0.30) * (lane / 0.30)) * trackZone;
	// the crown between the tracks (and the strip between lanes) drains and dries first: lighter, rougher
	float lq = (lane - 1.65) / 0.42;
	crownDry = max(exp(-(lane / 0.42) * (lane / 0.42)), exp(-lq * lq)) * trackZone * (0.45 + 0.55 * nzM.g);
	float park = ss(-2.35, -2.0, sE) * ss(-0.25, -0.7, sE);
	float blot = ss(0.50, 0.74, nzS.r * 0.55 + nzM.b * 0.5);
	float blot2 = ss(0.55, 0.8, nzS.a * 0.5 + nzM.a * 0.6);
	oil = clamp(centre * (0.2 + 0.6 * blot) + park * (blot * 0.6 + blot2 * 0.7), 0.0, 1.0);
	base *= 1.0 - 0.6 * oil; rough = mix(rough, rough * 0.72, oil);
	// the gutter: silt and grit washed against the kerb, always the last place to dry
	float gutz = ss(-0.6, -0.04, sE) * step(sE, 0.0) * (0.45 + 0.55 * nzS.r);
	base = mix(base, base * vec3(0.62, 0.56, 0.48), gutz * 0.7);
	rough += 0.08 * gutz;
	vec4 ft = texture(tFeat, xz / 16.0);
	vec4 ft2 = texture(tFeat, vec2(xz.y, -xz.x) / 21.7 + 0.31);
	vec4 nzG = rfN(xz / 47.0 + 0.3);
	float pgate = ss(0.56, 0.60, nzG.g);
	float psd = (ft.g - 0.5) * 0.625;
	float patch_ = (1.0 - ss(-0.012, 0.012, psd + (nzS.b - 0.5) * 0.02)) * pgate;
	base = mix(base, alb * rfTint * mix(0.38, 0.6, ft.b) * (0.9 + 0.2 * nzM.r), patch_);
	rough = mix(rough, rough * 0.88, patch_); normK *= 1.0 - 0.3 * patch_; oil *= 1.0 - 0.7 * patch_;
	float seam = (1.0 - ss(0.010, 0.022, abs(psd) + (nzS.g - 0.5) * 0.012)) * pgate;
	float cgate = ss(0.48, 0.60, nzL.g) * (1.0 - patch_);
	float cgate2 = ss(0.62, 0.72, nzL.a) * (1.0 - patch_);
	float cd = min(ft.r * 0.3125 + (1.0 - cgate) * 9.0, ft2.r * 0.424 + (1.0 - cgate2) * 9.0);
	float cw = 0.0022 + 0.0045 * nzS.g;
	float crack = 1.0 - ss(cw, cw + 0.0035, cd);
	float sealGate = ss(0.60, 0.68, nzG.r * 0.6 + nzM.g * 0.4);
	float tar = max(seam, (1.0 - ss(0.014, 0.022, cd + (nzS.b - 0.5) * 0.014)) * sealGate);
	float alli = ss(0.70, 0.78, nzL.b * 0.5 + nzM.r * 0.5) * (1.0 - patch_);      // fatigue (alligator) cracking in places
	if (alli > 0.0) {
		vec2 uvC = xz / 3.7 + 0.13;
		float cdA = textureGrad(tFeat, uvC, dFdx(xz) / 3.7, dFdy(xz) / 3.7).a * 0.0723;
		crack = max(crack, (1.0 - ss(0.0012, 0.0035, cdA)) * alli);
	}
	base = mix(base, vec3(0.011, 0.011, 0.012), tar); rough = mix(rough, 0.34, tar); normK *= 1.0 - 0.8 * tar;
	base *= 1.0 - 0.8 * crack; rough = mix(rough, 0.95, crack); hgt = mix(hgt, 0.0, crack);
	extraDamp = (1.0 - ss(0.0, 0.05, cd)) * 0.4 + alli * 0.2 + gutz * 0.35;
	gloss += tar * 0.5 + oil * 0.35;
		#ifdef RF_TERMINAL_X
	// Resurfaced intersection and its four approaches. Blend back into the older avenue paving.
	vec2 junction = abs(xz - vec2(RF_TERMINAL_X, RF_TERMINAL_Z));
	float resurfaced = 1.0 - ss(41.0, 83.0, max(junction.x, junction.y));
	float aggregate = dot(base, vec3(.299, .587, .114));
	base = mix(base, vec3(.43, .44, .48) * aggregate * .43, resurfaced);
	rough = mix(rough, max(rough, .86), resurfaced * (1.0 - ss(.25, .75, wetG)));
		#endif
		#if RF_KIND == 4
	// ---- thermoplastic road paint: worn off the stone tops and the wheel tracks, crazed, beaded
	float lum = dot(alb, vec3(0.333));
	// wear differs from stripe to stripe and along each one: a noise a couple of metres across decides how much of this stretch is left at all
	vec4 nzW = rfN(xz / 2.9 + 0.43); vec4 nzW2 = rfN(vec2(xz.y, xz.x) / 0.71 + 0.17);
	float wearZ = (nzW.r - 0.5) * 0.75 + (nzW.b - 0.5) * 0.4 + (nzL.a - 0.5) * 0.3;
	float pq = clamp(0.60 + wearZ + (nzM.b - 0.5) * 0.4 + (nzW2.g - 0.5) * 0.3 + (nzS.r - 0.5) * 0.2 - (hgt - 0.7) * 1.7 - (lum - 0.1) * 1.8 - track * 0.5, 0.0, 1.0);
	float cover = ss(0.30, 0.56, pq) * (1.0 - crack) * (1.0 - tar);
	float craze = texture(tFeat, xz / 2.3 + 0.61).a;
	cover *= 0.4 + 0.6 * ss(0.0, 0.05, craze);
			#ifdef RF_TERMINAL_X
	cover = mix(cover, max(cover, .78 + .13 * nzS.g), resurfaced);
			#endif
	cover *= 0.82;                                             // old thermoplastic is thin: the road shows through it
	// wet, dirty road paint is a mid grey, not white
	vec3 pcol = rfTint2 * (0.42 + 0.16 * nzS.g) * (0.75 + 0.5 * nzW.g);
	pcol = mix(pcol, pcol * vec3(0.5, 0.47, 0.43), ss(0.3, 0.8, nzM.r * 0.6 + nzS.a * 0.4) * 0.75);
	pcol *= 0.8 + 0.3 * hgt;
	base = mix(base, pcol, cover); rough = mix(rough, 0.42, cover); normK *= mix(1.0, 0.5, cover);
	por = mix(por, 0.42, cover);
	gloss += cover * 0.3;                                    // it holds a water film like the road around it, so reflections run across it
		#endif
	#elif RF_KIND == 2
	// ---- sidewalk: poured slabs 1.5 m square, each a little different, with gum and stains
	vec2 sl = xz / 1.5; vec2 sc = floor(sl); vec2 sf = sl - sc;
	float sh1 = rfHash(ivec2(sc)); float sh2 = rfHash(ivec2(sc) + ivec2(57, 113)); float sh3 = rfHash(ivec2(sc) + ivec2(211, 19));
	vec2 jv = min(sf, 1.0 - sf) * 1.5; float jd = min(jv.x, jv.y);
	base *= 0.74 + 0.44 * sh1;
	base = mix(base, base * vec3(1.16, 1.14, 1.10), step(0.88, sh2));
	base *= 0.84 + 0.32 * nzL.r;
	float stain = ss(0.50, 0.78, nzM.r * 0.6 + nzS.g * 0.45);
	base *= 1.0 - 0.38 * stain;
	base = mix(base, base * vec3(1.05, 0.98, 0.86), ss(0.5, 0.9, nzM.a) * 0.5);
	// the strip along the kerb takes the splash, the tyre scuffs and the dirt
	float kerbWear = ss(0.75, 0.05, sE) * step(0.0, sE) * (0.45 + 0.55 * nzS.r);
	base *= 1.0 - 0.34 * kerbWear;
	// dirt gathers along the joints and darkens a hand's width either side
	base *= 1.0 - 0.22 * (1.0 - ss(0.0, 0.11, jd)) * (0.5 + 0.5 * nzS.a);
	nt.xy += (vec2(sh1, sh2) - 0.5) * 0.04;
	// the joint is a 2 cm tooled groove; further off it is kept at least a pixel wide (and fainter) so the slab grid still reads
	float jpx = max(fwidth(xz.x), fwidth(xz.y));
	float jw = max(0.011, jpx * 0.75);
	float groove = (1.0 - ss(jw * 0.55, jw, jd)) * min(1.0, 0.03 / jw);
	float margin = 1.0 - ss(0.03, 0.055, jd);
	base *= 1.0 + 0.07 * margin * (1.0 - groove); rough -= 0.06 * margin; normK *= 1.0 - 0.5 * margin;
	base = mix(base, vec3(0.022, 0.021, 0.02), groove * 0.92);
	vec2 jdir = jv.x < jv.y ? vec2(sign(sf.x - 0.5), 0.0) : vec2(0.0, sign(sf.y - 0.5));
	nt.xy += jdir * (1.0 - ss(0.003, 0.022, jd)) * 0.55;
	hgt = mix(hgt, 0.0, groove);
	vec2 gc = floor(xz / 0.37); ivec2 gi = ivec2(gc);
	float gh = rfHash(gi + ivec2(5, 71));
	vec2 gp = (gc + 0.22 + 0.56 * vec2(rfHash(gi + ivec2(13, 7)), rfHash(gi + ivec2(29, 43)))) * 0.37;
	float gumR = 0.010 + 0.013 * rfHash(gi + ivec2(91, 3));
	float gum = gh < 0.20 ? 1.0 - ss(gumR * 0.75, gumR, distance(xz, gp) * (1.0 + 0.3 * (nzS.b - 0.5))) : 0.0;
	base = mix(base, vec3(0.045, 0.043, 0.04) * (0.6 + 1.2 * gh * 5.0 * 0.2), gum * 0.88);
	rough = mix(rough, 0.55, gum); normK *= 1.0 - 0.7 * gum;
	vec2 cuv = xz / 9.0; vec2 cgx = dFdx(cuv); vec2 cgy = dFdy(cuv);
	float cdS = textureGrad(tFeat, cuv + sc * 0.37, cgx, cgy).a * 0.1758;
	float crack = sh3 < 0.34 ? 1.0 - ss(0.0012, 0.0032, cdS) : 0.0;
	base *= 1.0 - 0.75 * crack; hgt = mix(hgt, 0.0, crack);
	extraDamp = (sh3 < 0.34 ? (1.0 - ss(0.0, 0.05, cdS)) * 0.4 : 0.0) + (1.0 - ss(0.0, 0.06, jd)) * 0.35;
	pbias = (1.0 - ss(0.0, 0.16, jd)) * 0.07 + dot(vec2(sh1, sh2) - 0.5, sf - 0.5) * 0.30 - 0.13;
	#else
	// ---- generic ground (alley slab, roof, gravel, dirt)
	base *= 0.80 + 0.40 * nzL.r;
	base *= 1.0 - 0.35 * ss(0.5, 0.8, nzM.r * 0.6 + nzS.g * 0.45);
	base = mix(base, base * vec3(1.08, 1.0, 0.88), nzM.a * 0.4);
	float cdG = texture(tFeat, xz / 13.0 + 0.2).r * 0.254;
	float crack = (1.0 - ss(0.002, 0.006, cdG)) * ss(0.35, 0.5, nzL.g) * rfP1.z;
	base *= 1.0 - 0.8 * crack; hgt = mix(hgt, 0.0, crack);
	extraDamp = (1.0 - ss(0.0, 0.08, cdG)) * 0.4 * rfP1.z;
	pbias = 0.02;
	#endif

	// ---- water: damp everywhere, a glossy film in the pits, standing water in the low spots
	float waterK = top ? 1.0 : 0.0;
	#if RF_KIND == 2
	float pf = rfPuddleNoise(xz * 2.1 + vec2(40.0, 11.0)) + pbias;
	#elif RF_KIND == 5
	float pf = rfPuddleNoise(xz * 1.3 + vec2(7.0, 90.0)) + pbias;
	#else
	float pf = rfPuddleRaw(xz, sE, sD);
	#endif
	float level = mix(0.86, 0.60, clamp(wet, 0.0, 1.0));
	float pd = (pf - level) / 0.10;
	float hn = ss(0.35, 0.92, hgt);
	// open water fades into damp ground over a wide soft margin (a hard edge reads as a cut-out mirror)
	float water = ss(-0.35, 0.75, pd - (hn - 0.5) * rfP2.z); water *= water * waterK * step(0.001, wet);
	float sat = ss(-1.1, 0.2, pd) * waterK;
	float dry = ss(0.35, 0.75, nzM.a * 0.55 + nzL.b * 0.45);        // patches that have started to dry
	#if RF_KIND == 2
	// pavement dries in patches: the damp ones are clearly darker and glossier than the ones that have begun to dry
	float damp = clamp(wet * (1.0 - 0.5 * dry) + (sat * 0.5 + extraDamp) * wet, 0.0, 1.0);
	gloss += (1.0 - dry) * 0.6;
	#else
	float damp = clamp(wet * (1.0 - 0.3 * dry) * (1.0 - 0.16 * crownDry) + (sat * 0.5 + extraDamp) * wet, 0.0, 1.0);
	gloss -= crownDry * 0.25;
	#endif
	base *= mix(1.0, mix(0.9, 0.36, por), damp);
	float pit = clamp((1.0 - hn) * 1.1 + sat * 0.3 + gloss - dry * 0.3, 0.0, 1.0);
	rough = mix(rough, mix(rfP2.x, rfP2.y, pit), damp);
	// meniscus: the wetted rim of a puddle is the darkest thing on the road
	float rim = ss(-0.9, 0.1, pd) * (1.0 - ss(0.1, 0.8, pd)) * waterK * step(0.001, wet);
	base *= 1.0 - 0.22 * rim;
	base = mix(base, base * 0.5 + vec3(0.0025, 0.003, 0.003), water);
	// the film thickens toward the puddle: roughness falls steadily across the damp margin, no step at the waterline
	rough = mix(rough, min(rough, rfP2.y), sat * 0.6 * damp);
	rough = mix(rough, 0.022, water);
	// a water film fills the fine texture of the stone, so wet ground has a calmer normal than dry
	nt = normalize(vec3(nt.xy * normK * (1.0 - water) * (1.0 - 0.34 * damp * (0.35 + 0.65 * pit)), nt.z));
	// the meniscus also bends the mirror at the waterline
	vec2 jx = dFdx(xz), jy = dFdy(xz); float det = jx.x * jy.y - jx.y * jy.x;
	vec2 dp = vec2(dFdx(pd), dFdy(pd));
	vec2 grad = abs(det) > 1e-9 ? vec2(jy.y * dp.x - jx.y * dp.y, -jy.x * dp.x + jx.x * dp.y) / det : vec2(0.0);
	grad = grad / (length(grad) + 1e-4);
	float lip = ss(0.0, 0.08, pd) * (1.0 - ss(0.08, 0.3, pd)) * waterK;
	nt.xy -= grad * lip * 0.05;
	// a breath of wind on the open water; rain (global rf_rain, not in the three.js shader) adds ripple amplitude
	if (water > 0.01) {
		vec2 rx = dFdx(xz), ry = dFdy(xz);
		vec2 rip = textureGrad(tNoise, xz * 0.55 + vec2(rf_time * 0.021, rf_time * 0.013), rx * 0.55, ry * 0.55).rg + textureGrad(tNoise, xz * 1.9 - vec2(rf_time * 0.017, rf_time * 0.03), rx * 1.9, ry * 1.9).gb - 1.0;
		nt.xy += rip * (0.006 + 0.012 * rf_rain) * water;
		if (rf_rain > 0.001 && camD < 17.0) {
			vec2 drops = rain_impact(xz * 1.7, rf_time) + rain_impact(xz * 2.34 + 0.45, rf_time + 0.31);
			nt.xy += drops * (0.135 * rf_rain * water * ss(17.0, 6.0, camD));
		}
	}
	rfNW = normalize(tanA * nt.x + tanB * nt.y + ng * nt.z);
	rfWater = water;
	// where the bumps get smaller than a pixel, fold them into roughness instead of letting them sparkle
	vec3 vx = dFdx(rfNW), vy = dFdy(rfNW);
	float rfNVar = sqrt(max(dot(vx, vx), dot(vy, vy)));
	rough += min(rfNVar * 0.9, 0.34) * (1.0 - water);
	#ifdef RF_SPECAA
	// Specular anti-aliasing for lamps and headlights (see the long comment in shader.js): where a pixel covers more road
	// than the relief resolves, the light loop is given the roughness of the whole patch instead. Godot also has the
	// project-wide screen_space_roughness_limiter; this adds the footprint-based floor on top, same constants.
	float rfFoot = max(length(jx), length(jy));                  // metres of ground under this pixel
	float rfAA = ss(RF_SPECAA_NEAR, RF_SPECAA_FAR, rfFoot);
	rfRough = clamp(max(rough, mix(mix(0.16, RF_SPECAA, rfAA), mix(0.035, RF_SPECAA_WATER, rfAA), water)), 0.02, 1.0);
	#else
	rfRough = clamp(max(rough, mix(0.16, 0.035, water)), 0.02, 1.0);
	#endif
	// A thin water layer between stones is smoother than the underlying aggregate.
	// Keep the grain and normal variation most visible on the raised, drying crown.
	float film = waterK * ss(0.22, 0.93, damp) * (0.36 + 0.64 * pit);
	rfRough = mix(rfRough, min(rfRough, 0.22), film * 0.86);
	base *= 1.0 - 0.26 * film;
	if (rf_sign_gain > 0.0 && top && camD < 65.0) {
		vec2 uv = vec2(SCREEN_UV.x, 1.0 - SCREEN_UV.y);
		vec2 slope = (mat3(VIEW_MATRIX) * (rfNW - ng)).xy;
		float broken = (1.0 - water) * (1.0 - 0.7 * pit);
		uv += vec2(slope.x, -slope.y) * (0.055 + broken * 0.15);
		uv.y += (nzS.r - 0.5) * broken * 0.09;
		// Five vertical taps stretch bright signs on the rough film, narrowing in pools.
		float spread = 0.001 + 0.044 * broken;
		vec2 dy = vec2(0.0, spread);
		vec3 led = texture(rf_sign_map, uv).rgb * 0.36;
		led += (texture(rf_sign_map, uv + dy).rgb + texture(rf_sign_map, uv - dy).rgb) * 0.22;
		led += (texture(rf_sign_map, uv + 2.2 * dy).rgb + texture(rf_sign_map, uv - 2.2 * dy).rgb) * 0.10;
		float fresnel = 0.055 + 0.945 * pow(1.0 - clamp(dot(ng, normalize(CAMERA_POSITION_WORLD - wp)), 0.0, 1.0), 4.0);
		float edge = ss(0.0, 0.045, min(min(uv.x, 1.0 - uv.x), min(uv.y, 1.0 - uv.y)));
		EMISSION = led * (rf_sign_gain * edge * ss(65.0, 30.0, camD) * fresnel * mix(1.38 * film, 2.0, water));
	}
	rfAlb = base; rfMetal = metal;
	rfAO = mix(mix(1.0, arm.r, 0.9), 1.0, water);
	ALBEDO = rfAlb;
	NORMAL = normalize((VIEW_MATRIX * vec4(rfNW, 0.0)).xyz);
	ROUGHNESS = rfRough;
	METALLIC = rfMetal;
	AO = rfAO; AO_LIGHT_AFFECT = 0.0;
	// standing water reflects as water (F0 0.02, n 1.33), not as stone or lacquer (0.04)
	SPECULAR = mix(0.5, 0.25, rfWater);
	#ifdef RF_DEBUG
		#if RF_DEBUG == 1
	ALBEDO = base; ROUGHNESS = 1.0; SPECULAR = 0.0;
		#elif RF_DEBUG == 2
	ALBEDO = vec3(0.3); ROUGHNESS = 0.6;
		#elif RF_DEBUG == 3
	ALBEDO = vec3(0.0); EMISSION = vec3(ROUGHNESS); ROUGHNESS = 1.0; SPECULAR = 0.0;
		#endif
	#endif
#endif
}
