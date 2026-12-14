shader_type spatial;
// Car paint: the wet clear-coated paint of src/vehicles/materials.js (hookWet 'paint'), reworked for the Godot cars.
// Layers, bottom to top:
//   base coat   the colour; metallic paints add sparkling flakes and a "flop" (bright face-on, darker toward grazing
//               angles, the way real metallic paint turns darker at the edges of a panel)
//   clear coat  a separate glossy lacquer (Godot CLEARCOAT) with a faint orange-peel ripple, so reflections are sharp
//               but not a perfect mirror
//   dirt        road film thrown up along the sills and behind the wheels, dust on the horizontal panels, both scaled
//               per car (instance uniform `dirt`, 0 clean .. 1 filthy)
//   rain        beads on the lacquer (`wet`)
// Damage: up to four dents (instance uniforms dent0..dent3: xyz = centre in the car frame, w = depth in metres) push the
// panel in around the hit and bend the normals so the crease catches the light; `scrape` darkens and roughens round them.
// One shader for the instanced parked cars (colour in the instance COLOR rgb, flake in its alpha; vertex COLOR
// multiplies, like vertexColors in three) and for individual driven cars (tint = the colour, flake_u = the flake amount).
render_mode cull_back;

#include "res://shaders/custom/common.gdshaderinc"

#include "res://shaders/custom/car_reflection.gdshaderinc"

uniform vec3 tint = vec3(1.0);           // paint colour (linear) for non-instanced cars; white for instanced ones
uniform float flake_u = 0.5;
uniform float use_inst_flake = 0.0;      // 1: flake from COLOR.a (instanced parked cars)
uniform float candy = 0.0;
uniform float spec_k = 0.35;             // specularIntensity of the exported descriptor (kept so the material set stays valid; the shader uses F0 4 %)
uniform float wet = 1.0;                 // rain on the paint (0..1)
instance uniform float dirt = 0.3;
instance uniform vec4 dent0 = vec4(0.0);
instance uniform vec4 dent1 = vec4(0.0);
instance uniform vec4 dent2 = vec4(0.0);
instance uniform vec4 dent3 = vec4(0.0);

// dent radius (m): a crumpled corner is roughly a hand span to a forearm across (design choice)
const float DENT_R = 0.42;

varying vec3 vOPos;
varying vec3 vONrm;
varying float vDent;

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

// one dent: the vertex moves in along its normal, the normal tilts toward the dent's centre; returns the dent weight
float dent(vec4 d, inout vec3 v, inout vec3 n) {
	if (d.w <= 0.0) return 0.0;
	vec3 o = v - d.xyz;
	float l = length(o);
	float k = smoothstep(DENT_R, 0.0, l);
	// a little crumple: the push varies round the dent so it is not a smooth bowl
	float cr = 0.75 + 0.5 * vh21(floor(v.zy * 23.0) + floor(v.x * 23.0));
	v -= n * d.w * k * cr;
	n = normalize(n + o / max(l, 1e-3) * k * d.w * 9.0);
	return k;
}

void vertex() {
	vec3 v = VERTEX, n = NORMAL;
	float k = dent(dent0, v, n) + dent(dent1, v, n) + dent(dent2, v, n) + dent(dent3, v, n);
	VERTEX = v; NORMAL = n;
	vDent = clamp(k, 0.0, 1.0);
	vOPos = VERTEX; vONrm = NORMAL;
}

void fragment() {
	float flake = mix(flake_u, COLOR.a, use_inst_flake);
	vec3 base = COLOR.rgb * tint;
	float n = pnoise(vOPos.zy * vec2(5.0, 9.0) + vOPos.x * 3.0) * 0.6 + pnoise(vOPos.zy * 23.0) * 0.4;
	vec3 on = normalize(vONrm);
	float dist = length(VERTEX);   // view distance (view space)
	float nv = clamp(dot(normalize(NORMAL), normalize(VIEW)), 0.0, 1.0);
	// metallic flop: the flakes face out of the panel, so a metallic paint is brightest face-on and darkens at grazing angles
	base *= mix(1.0, mix(0.45, 1.18, pow(nv, 0.7)), flake);
	// road film thrown up along the sills and behind the wheels (more on a dirty car), dust settled on the flat panels
	float d = clamp(dirt, 0.0, 1.0);
	float sill = smoothstep(0.45 + 0.25 * d, 0.08, vOPos.y + (n - 0.5) * 0.22);
	float grime = sill * (0.3 + 0.7 * n) * (0.55 + 0.9 * d);
	float dust = smoothstep(0.55, 0.9, on.y) * d * (0.35 + 0.65 * pnoise(vOPos.xz * 7.0)) * 0.55;
	grime = clamp(grime + dust, 0.0, 1.0);
	vec3 film = mix(vec3(0.05, 0.044, 0.037), vec3(0.32, 0.29, 0.25), step(0.5, on.y) * 0.6);
	base = mix(base, film, grime * 0.55);
	// a dented panel is scraped: paint scuffed matt and darker toward the middle of the hit
	base *= 1.0 - vDent * 0.35;
	// flake sparkle: a random micro-normal on the nearest metres
	vec3 fl = vh33(floor(vOPos * 800.0)) - 0.5;
	vec3 nrm = normalize(NORMAL + (mat3(VIEW_MATRIX) * mat3(MODEL_MATRIX) * fl) * 0.06 * flake * smoothstep(5.0, 1.0, dist));
	// orange peel: a faint, broad ripple in the lacquer (only up close, where reflections are sharp enough to show it)
	vec2 op = vec2(pnoise(vOPos.zy * 140.0 + vOPos.x * 40.0), pnoise(vOPos.xy * 140.0 + 7.0)) - 0.5;
	nrm = normalize(nrm + (mat3(VIEW_MATRIX) * mat3(MODEL_MATRIX) * vec3(op.x, op.y, op.x * 0.5)) * 0.018 * smoothstep(9.0, 2.0, dist));
	// rain beads on the lacquer (kept gentle: the paint mirrors real shop windows and signs and a strong wobble shreds them)
	float fade = smoothstep(13.0, 4.5, dist) * wet;
	float topK = smoothstep(0.3, 0.75, on.y);
	vec3 b1 = vbead(vOPos.xz * 58.0, 0.3), b2 = vbead(vOPos.xz * 127.0 + 17.0, 0.3);
	vec2 flt = b1.xy * fade + b2.xy * 0.7 * smoothstep(5.0, 2.0, dist) * wet;
	vec2 suv = vec2((vOPos.z + vOPos.x * 0.7) * 64.0, vOPos.y * 5.0 + pnoise(vec2((vOPos.z + vOPos.x) * 64.0, 0.0)) * 5.0);
	vec3 s1 = vbead(suv, 0.2);
	vec3 offTop = mat3(VIEW_MATRIX) * mat3(MODEL_MATRIX) * vec3(flt.x, 0.0, flt.y);
	vec3 tang = normalize(cross(mat3(VIEW_MATRIX) * vec3(0.0, 1.0, 0.0), nrm) + 1e-4);
	vec3 offSide = tang * s1.x;
	nrm = normalize(nrm + (mix(offSide * 0.11 * fade, offTop * 0.42, topK)) * step(-0.25, on.y) * 0.5);
	ALBEDO = base;
	METALLIC = mix(0.05, 0.55, flake) * (1.0 - grime);
	ROUGHNESS = mix(0.34, 0.26, flake) + grime * 0.45 + vDent * 0.3;
	SPECULAR = mix(0.5, 0.6, candy);   // (F0 4 %; the JS specularIntensity 0.35 left the base coat with almost no reflection of its own)
	CLEARCOAT = (1.0 - 0.8 * grime) * (1.0 - 0.7 * vDent);
	CLEARCOAT_ROUGHNESS = max(mix(0.035, 0.025, candy), grime * 0.5 + vDent * 0.4);
	NORMAL = nrm;
	vec3 ray = mat3(INV_VIEW_MATRIX) * reflect(-VIEW, nrm);
	vec3 origin = (INV_VIEW_MATRIX * vec4(VERTEX, 1.0)).xyz;
	float fresnel = 0.047 + 0.62 * pow(1.0 - nv, 5.0);
	EMISSION = sign_reflection(origin, ray, CLEARCOAT_ROUGHNESS, dist) * fresnel * CLEARCOAT;
}
