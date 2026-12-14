shader_type spatial;
render_mode cull_disabled, diffuse_lambert, specular_schlick_ggx;
// ch_hero_kofi_cloth / _jacket (src/characters/hero_mat.js, 'cloth' / 'leather'): cotton, denim and leather from their
// maps (the ORM texture: R = occlusion, G = roughness, B = leather), a soft sheen, leather with a thin clear coat; two-sided.
// B marks leather inside one outfit texture (tools/kofi_v2/cloth_maps.py): it gets leather_coat and no cloth sheen there.
// (The old outfit's maps have B = 0, and the old jacket has its own material with clearcoat set, so neither changes.)
#include "res://shaders/characters/ch_common.gdshaderinc"

uniform sampler2D albedo_tex : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform sampler2D normal_tex : hint_normal, filter_linear_mipmap_anisotropic, repeat_disable;
uniform sampler2D orm_tex : hint_default_white, filter_linear_mipmap_anisotropic, repeat_disable;
uniform float normal_scale = 1.0;
uniform float sat = 0.95;
uniform float sheen = 0.12;
uniform float clearcoat = 0.0;
uniform float leather_coat = 0.05;   // DESIGN: a faint finish on worn leather (the old jacket's 0.15 read as satin)
uniform float breath = 0.0;
uniform vec3 ch_fill = vec3(0.0);

varying vec3 v_world_n;
varying float v_leather;

void vertex() {
	float hk = exp(-pow((VERTEX.y - 1.29) / 0.12, 2.0)) * (1.0 - smoothstep(0.17, 0.21, abs(VERTEX.x))) * (VERTEX.z > 0.0 ? 1.0 : 0.45);
	VERTEX += NORMAL * (0.0042 * hk * breath);
	VERTEX.y += 0.0018 * smoothstep(1.3, 1.45, VERTEX.y) * (1.0 - smoothstep(0.17, 0.21, abs(VERTEX.x))) * breath;
	v_world_n = normalize((MODEL_MATRIX * vec4(NORMAL, 0.0)).xyz);
}

void fragment() {
	vec4 a = texture(albedo_tex, UV);
	vec4 o = texture(orm_tex, UV);
	vec3 mn = texture(normal_tex, UV).xyz * 2.0 - 1.0;
	mn.y = -mn.y;
	vec3 n = NORMAL;
	if (!FRONT_FACING) {
		n = -n;
	}
	NORMAL = ch_perturb(normalize(n), VERTEX, UV, normalize(mn), normal_scale);
	// UV2 carries the bind-space pattern coordinates (as vTailor on the web).
	float yoke = UV2.y - 1.33 + 0.30 * abs(UV2.x);
	float seam = max(fwidth(yoke), 0.0007);
	float tape = 1.0 - smoothstep(0.003, 0.003 + seam, abs(yoke));
	float band = smoothstep(0.987, 1.0, UV2.y);
	vec3 leather = mix(vec3(0.20,0.24,0.31), vec3(3.8,0.39,0.29), band * (1.0 - smoothstep(-seam,seam,yoke)));
	vec3 dyed = mix(a.rgb * leather,vec3(0.44,0.32,0.18),tape * 0.83);
	vec3 denim = mix(vec3(0.40,0.45,0.41),vec3(0.29,0.32,0.33),smoothstep(0.8,0.98,UV2.y));
	vec3 sole = mix(vec3(0.10,0.09,0.09),vec3(0.64,0.44,0.27),smoothstep(0.026,0.031,UV2.y));
	ALBEDO = mix(a.rgb * mix(sole,denim,smoothstep(0.11,0.16,UV2.y)),dyed,smoothstep(0.22,0.78,o.b));
	ROUGHNESS = clamp(o.g, 0.05, 1.0);
	v_leather = o.b;
	METALLIC = 0.0;
	SPECULAR = 0.5 + sheen * (1.0 - v_leather);
	AO = o.r;
	AO_LIGHT_AFFECT = 0.5;
	CLEARCOAT = clearcoat + leather_coat * v_leather;
	CLEARCOAT_ROUGHNESS = 0.5;
	EMISSION += ch_fill_light(ch_fill, normalize(v_world_n)) * ALBEDO;
}

void light() {
	float nl = max(dot(NORMAL, LIGHT), 0.0);
	vec3 dl = ch_desat(ATTENUATION * LIGHT_COLOR / PI * nl, sat);
	vec3 lit = dl * ALBEDO;
	float m = max(lit.r, max(lit.g, lit.b));
	float kn = 0.42;
	if (m > kn) {
		float span = 1.0 - kn;
		dl *= (kn + span * (1.0 - exp(-(m - kn) / span))) / m;
	}
	DIFFUSE_LIGHT += dl;
	// the light's own highlight (three.js: f0 0.04), the fabric's soft sheen and the leather's thin clear coat
	vec3 lc = ATTENUATION * LIGHT_COLOR * SPECULAR_AMOUNT;
	vec3 s = ch_spec_ggx(NORMAL, LIGHT, VIEW, ROUGHNESS, vec3(0.04));
	s += ch_sheen(NORMAL, LIGHT, VIEW, 0.85, vec3(0.3, 0.3, 0.31)) * sheen * (1.0 - v_leather);
	s += ch_spec_ggx(NORMAL, LIGHT, VIEW, 0.5, vec3(0.04)) * (clearcoat + leather_coat * v_leather);
	SPECULAR_LIGHT += ch_knee(lc * s, CH_SPEC_KNEE, CH_SPEC_MAX);
}
