shader_type spatial;
render_mode cull_disabled, diffuse_lambert, specular_schlick_ggx, alpha_to_coverage;
// ch_hero_kofi_hair / _fur (src/characters/hero_mat.js, 'hair' / 'fur'): hair cards and lashes with alpha (scissored; the
// JS hashes it and lets the temporal filter smooth it), an anisotropic highlight along the strand; fur: stacked shells of
// short coiled hair cut by an alpha map in tiled UVs.
#include "res://shaders/characters/ch_common.gdshaderinc"

uniform sampler2D hair_tex : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform float use_vertex_color = 1.0;
uniform float alpha_cut = 0.42;
uniform float fur = 0.0;                // 1: the texture is an alpha map (grey), colour from the vertex colour
uniform float fur_tile = 1.0;
uniform float sat = 0.6;
uniform float spec = 0.7;
uniform vec3 ch_fill = vec3(0.0);

varying vec3 v_world_n;

void vertex() {
	v_world_n = normalize((MODEL_MATRIX * vec4(NORMAL, 0.0)).xyz);
}

void fragment() {
	vec2 tuv = UV * (fur > 0.5 ? fur_tile : 1.0);
	vec4 t = texture(hair_tex, tuv);
	vec3 col = vec3(1.0);
	float al = fur > 0.5 ? t.r : t.a;
	if (use_vertex_color > 0.5) {
		col = COLOR.rgb;
		// the vertex alpha is the density: the fade of the haircut and the hairline (three.js multiplies it in)
		al *= COLOR.a;
	}
	if (fur < 0.5) {
		col *= t.rgb;
	}
	ALBEDO = col;
	ALPHA = al;
	ALPHA_SCISSOR_THRESHOLD = alpha_cut;
	// alpha to coverage on the MSAA samples, sharpened per texel, in place of the web build's hashed alpha + TAA:
	// the strands keep their coverage at a distance instead of breaking into sparkling dots
	ALPHA_ANTIALIASING_EDGE = alpha_cut;
	ALPHA_TEXTURE_COORDINATE = tuv * vec2(textureSize(hair_tex, 0));
	ROUGHNESS = fur > 0.5 ? 0.8 : 0.42;
	SPECULAR = fur > 0.5 ? 0.18 : spec;
	METALLIC = 0.0;
	if (!FRONT_FACING) {
		NORMAL = -NORMAL;
	}
	EMISSION += ch_fill_light(ch_fill, normalize(v_world_n)) * ALBEDO;
}

void light() {
	float nl = max(dot(NORMAL, LIGHT), 0.0);
	vec3 dl = ch_desat(ATTENUATION * LIGHT_COLOR / PI * nl, sat);
	DIFFUSE_LIGHT += dl;
	// a highlight that runs along the strand (Kajiya-Kay without a tangent: a tight band across the view-light half vector)
	vec3 hv = normalize(LIGHT + VIEW);
	float sp = pow(max(dot(NORMAL, hv), 0.0), 24.0) * 0.12;
	SPECULAR_LIGHT += ATTENUATION * LIGHT_COLOR * sp * step(0.001, nl);
}
