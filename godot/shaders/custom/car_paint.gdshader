shader_type spatial;
// Port of the wet clear-coated car paint (src/vehicles/materials.js hookWet 'paint'): metallic flake, road film thrown up along the
// sills and behind the wheels, rain beads on the lacquer, a clear coat over it. One shader for the instanced parked cars (colour in
// the instance COLOR rgb, flake in its alpha; vertex COLOR multiplies, like vertexColors in three) and for individual driven cars
// (tint = the colour, flake_u = the flake amount).
render_mode cull_back;

#include "res://shaders/custom/common.gdshaderinc"

uniform vec3 tint = vec3(1.0);           // paint colour (linear) for non-instanced cars; white for instanced ones
uniform float flake_u = 0.5;
uniform float use_inst_flake = 0.0;      // 1: flake from COLOR.a (instanced parked cars)
uniform float candy = 0.0;
uniform float spec_k = 0.35;             // specularIntensity
uniform float wet = 1.0;                 // rain on the paint (0..1)

varying vec3 vOPos;
varying vec3 vONrm;
varying vec3 vWPos;

float vh21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float pnoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
	return mix(mix(vh21(i), vh21(i + vec2(1.0, 0.0)), f.x), mix(vh21(i + vec2(0.0, 1.0)), vh21(i + vec2(1.0, 1.0)), f.x), f.y); }
vec3 vh33(vec3 p) { p = fract(p * vec3(0.1031, 0.1030, 0.0973)); p += dot(p, p.yxz + 33.33); return fract((p.xxy + p.yxx) * p.zyx); }
// one cell layer of water beads: xy = slope across the bead, z = coverage
vec3 vbead(vec2 uv, float density) {
	vec2 id = floor(uv), f = fract(uv) - 0.5;
	float rnd = vh21(id);
	vec2 o = (vec2(vh21(id + 7.1), vh21(id + 3.7)) - 0.5) * 0.5;
	float r = 0.15 + 0.24 * vh21(id + 1.3);
	vec2 d = f - o; float l = length(d);
	float m = step(rnd, density) * smoothstep(r, r * 0.7, l);
	return vec3(d / r * m, m);
}

void vertex() {
	vOPos = VERTEX; vONrm = NORMAL;
	vWPos = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

void fragment() {
	float flake = mix(flake_u, COLOR.a, use_inst_flake);
	vec3 base = COLOR.rgb * tint;
	float n = pnoise(vOPos.zy * vec2(5.0, 9.0) + vOPos.x * 3.0) * 0.6 + pnoise(vOPos.zy * 23.0) * 0.4;
	// road film thrown up along the sills and behind the wheels
	float grime = smoothstep(0.5, 0.1, vWPos.y + (n - 0.5) * 0.22) * (0.3 + 0.7 * n);
	base = mix(base, vec3(0.05, 0.044, 0.037), grime * 0.5);
	float dist = length(VERTEX);   // view distance (view space)
	// flake sparkle: a random micro-normal on the nearest metres
	vec3 fl = vh33(floor(vOPos * 800.0)) - 0.5;
	vec3 nrm = normalize(NORMAL + (mat3(VIEW_MATRIX) * mat3(MODEL_MATRIX) * fl) * 0.06 * flake * smoothstep(5.0, 1.0, dist));
	// rain beads on the lacquer (kept gentle: the paint mirrors real shop windows and signs and a strong wobble shreds them)
	float fade = smoothstep(13.0, 4.5, dist) * wet;
	float topK = smoothstep(0.3, 0.75, normalize(vONrm).y);
	vec3 b1 = vbead(vOPos.xz * 58.0, 0.3), b2 = vbead(vOPos.xz * 127.0 + 17.0, 0.3);
	vec2 flt = b1.xy * fade + b2.xy * 0.7 * smoothstep(5.0, 2.0, dist) * wet;
	vec2 suv = vec2((vOPos.z + vOPos.x * 0.7) * 64.0, vOPos.y * 5.0 + pnoise(vec2((vOPos.z + vOPos.x) * 64.0, 0.0)) * 5.0);
	vec3 s1 = vbead(suv, 0.2);
	vec3 offTop = mat3(VIEW_MATRIX) * mat3(MODEL_MATRIX) * vec3(flt.x, 0.0, flt.y);
	vec3 tang = normalize(cross(mat3(VIEW_MATRIX) * vec3(0.0, 1.0, 0.0), nrm) + 1e-4);
	vec3 offSide = tang * s1.x;
	nrm = normalize(nrm + (mix(offSide * 0.11 * fade, offTop * 0.42, topK)) * step(-0.25, normalize(vONrm).y) * 0.5);
	ALBEDO = base;
	METALLIC = 0.35 * flake * (1.0 - grime);
	ROUGHNESS = mix(0.44, 0.3, flake) + grime * 0.35;
	SPECULAR = 0.5 * mix(spec_k, 0.6, candy);
	CLEARCOAT = 1.0 * (1.0 - 0.75 * grime);
	CLEARCOAT_ROUGHNESS = max(mix(0.07, 0.055, candy), grime * 0.45);
	NORMAL = nrm;
}
