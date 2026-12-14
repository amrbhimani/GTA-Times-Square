shader_type spatial;
render_mode cull_disabled, diffuse_lambert, specular_schlick_ggx;
// Layered cotton, denim and shoes. Bind-space cut and vertex sleeve mask
// match the cloth material in src/characters/hero_mat.js.
#include "res://shaders/characters/ch_common.gdshaderinc"

uniform sampler2D albedo_tex : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform sampler2D normal_tex : hint_normal, filter_linear_mipmap_anisotropic, repeat_disable;
uniform sampler2D orm_tex : hint_default_white, filter_linear_mipmap_anisotropic, repeat_disable;
uniform float normal_scale = 1.0;
uniform float sat = 0.95;
uniform float sheen = 0.12;
uniform float clearcoat = 0.0;
uniform float breath = 0.0;
uniform vec3 ch_fill = vec3(0.0);

varying vec3 v_world_n;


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
	vec2 cut = UV2;
	float sleeve = COLOR.r;
	vec3 baseDye = a.rgb;
	float hem = cut.y - 0.842 + 0.009*sin(22.0*cut.x+0.4);
	float cuff = cut.y - 1.138 + 0.18*(abs(cut.x)-0.235);
	float edge = mix(hem, cuff, sleeve);
	float aa = clamp(fwidth(edge),0.001,0.018);
	float grain = clamp(dot(baseDye,vec3(0.3,0.56,0.14))*1.3,0.0,0.36);
	float stitch = 1.0-smoothstep(0.001,0.001+aa,abs(edge-0.014));
	float shadow = exp(-abs(edge+0.004)*72.0);
	vec3 cotton = vec3(0.66,0.633,0.59)*(0.82+grain-0.19*stitch);
	// Low folds at the waist and a rolled edge over the undershirt.
	float pleat = sin(cut.x*94.0 + 2.4*sin(cut.y*12.0+cut.x*9.0));
	cotton *= 1.0 + 0.042*pleat*(1.0-smoothstep(0.87,1.22,cut.y));
	cotton *= 1.0 - 0.13*exp(-abs(edge-0.008)*100.0);
	vec3 jersey = vec3(0.114,0.133,0.15)*(0.69+grain*1.8);
	vec3 jeans = baseDye*vec3(0.58,0.52,0.45);
	vec3 shoe = mix(vec3(0.49,0.46,0.41),baseDye*vec3(0.105,0.16,0.22),smoothstep(0.029,0.036,cut.y));
	vec3 under = mix(mix(shoe,jeans,smoothstep(0.11,0.14,cut.y)),jersey,sleeve);
	vec3 outfit = mix(under,cotton,smoothstep(-aa,aa,edge))*(1.0-0.34*shadow);
	ALBEDO = outfit;
	ROUGHNESS = max(o.g, 0.74);
	METALLIC = 0.0;
	SPECULAR = 0.5 + sheen;
	AO = o.r;
	AO_LIGHT_AFFECT = 0.5;
	CLEARCOAT = clearcoat;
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
	s += ch_sheen(NORMAL, LIGHT, VIEW, 0.85, vec3(0.3, 0.3, 0.31)) * sheen;
	s += ch_spec_ggx(NORMAL, LIGHT, VIEW, 0.5, vec3(0.04)) * clearcoat;
	SPECULAR_LIGHT += ch_knee(lc * s, CH_SPEC_KNEE, CH_SPEC_MAX);
}
