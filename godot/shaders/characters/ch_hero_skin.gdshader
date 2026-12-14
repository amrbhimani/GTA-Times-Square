shader_type spatial;
render_mode cull_back, diffuse_lambert, specular_schlick_ggx;
// ch_hero_kofi_head / _body (src/characters/hero_mat.js, 'skin'): physically based, normal and roughness maps; a cheap
// subsurface warmth (light wraps a little past the terminator, reddened; light through thin parts from behind), a sheen
// of oil from the roughness map, pores and lines from the normal map.
#include "res://shaders/characters/ch_common.gdshaderinc"

uniform sampler2D albedo_tex : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform sampler2D normal_tex : hint_normal, filter_linear_mipmap_anisotropic, repeat_disable;
uniform sampler2D rough_tex : hint_default_white, filter_linear_mipmap_anisotropic, repeat_disable;
uniform float normal_scale = 1.4;
uniform float spec = 0.6;
uniform float ao_strength = 0.65;
uniform vec3 sss = vec3(0.32, 0.10, 0.04);
uniform float sat = 0.6;
uniform float amb = 2.3;
uniform float breath = 0.0;
uniform vec3 ch_fill = vec3(0.0);
uniform float fill_k = 1.0;

varying vec3 v_world_n;

void vertex() {
	// breathing: the chest and upper back rise and widen (bind-space position = the character's rest frame; the skinned
	// vertex is near enough at rest for the chest band)
	float hk = exp(-pow((VERTEX.y - 1.29) / 0.12, 2.0)) * (1.0 - smoothstep(0.17, 0.21, abs(VERTEX.x))) * (VERTEX.z > 0.0 ? 1.0 : 0.45);
	VERTEX += NORMAL * (0.0042 * hk * breath);
	VERTEX.y += 0.0018 * smoothstep(1.3, 1.45, VERTEX.y) * (1.0 - smoothstep(0.17, 0.21, abs(VERTEX.x))) * breath;
	v_world_n = normalize((MODEL_MATRIX * vec4(NORMAL, 0.0)).xyz);
}

void fragment() {
	vec4 a = texture(albedo_tex, UV);
	vec4 r = texture(rough_tex, UV);
	vec3 mn = texture(normal_tex, UV).xyz * 2.0 - 1.0;
	// (the exported maps are GL-style with the green channel flipped for three.js normalScale (1.4, -1.4))
	mn.y = -mn.y;
	NORMAL = ch_perturb(normalize(NORMAL), VERTEX, UV, normalize(mn), normal_scale);
	ALBEDO = a.rgb * vec3(.65, .48, .38);
	ROUGHNESS = clamp(r.g, 0.05, 1.0);
	METALLIC = 0.0;
	SPECULAR = spec;
	AO = mix(1.0, r.r, ao_strength);
	AO_LIGHT_AFFECT = 0.5;
	EMISSION += ch_fill_light(ch_fill, normalize(v_world_n)) * ALBEDO * fill_k;
}

void light() {
	float nl = dot(NORMAL, LIGHT);
	float nl0 = max(nl, 0.0);
	vec3 dl = ch_desat(ATTENUATION * LIGHT_COLOR / PI, sat);
	vec3 d = dl * nl0;
	// light wraps a little past the terminator, reddened
	float wr = clamp((nl + 0.5) / 1.5, 0.0, 1.0);
	d += dl * sss * max(wr * wr - nl0, 0.0) * 6.0;
	// light through the thin parts (ears, nostrils) when it comes from behind
	d += dl * sss * 1.6 * pow(clamp(dot(-LIGHT, VIEW), 0.0, 1.0), 2.0) * 0.5;
	vec3 lit = d * ALBEDO;
	float m = max(lit.r, max(lit.g, lit.b));
	float kn = 0.42;
	if (m > kn) {
		float span = 1.0 - kn;
		d *= (kn + span * (1.0 - exp(-(m - kn) / span))) / m;
	}
	DIFFUSE_LIGHT += d;
	// the light's own highlight on the skin (three.js specularIntensity 0.6 -> f0 0.024); the light keeps its colour
	vec3 s = ATTENUATION * LIGHT_COLOR * SPECULAR_AMOUNT * ch_spec_ggx(NORMAL, LIGHT, VIEW, ROUGHNESS, vec3(0.04 * spec));
	SPECULAR_LIGHT += ch_knee(s, CH_SPEC_KNEE, CH_SPEC_MAX);
}
