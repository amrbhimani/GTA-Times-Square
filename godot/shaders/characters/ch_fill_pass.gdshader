shader_type spatial;
render_mode unshaded, blend_add, depth_draw_never, cull_back, shadows_disabled, fog_disabled;
// The city screens' fill light on the lead, as a second pass over his own materials (LeadAnim._add_fill): the same term the
// other characters' shaders add to EMISSION (ch_fill_light in ch_common), drawn additively over the surface.
#include "res://shaders/characters/ch_common.gdshaderinc"

uniform sampler2D albedo_tex : source_color, hint_default_white, filter_linear_mipmap;
uniform vec4 albedo_color : source_color = vec4(1.0);
// an alpha-hashed surface (hair, beard, brows, lashes): the fill is weighted by its alpha, which is on average what the
// hash lets through (an additive pass cannot repeat the engine's hash pattern)
uniform bool coverage = false;
uniform vec3 ch_fill = vec3(0.0);  // set by GameCharacter.set_fill

varying vec3 v_world_n;

void vertex() {
	v_world_n = normalize((MODEL_MATRIX * vec4(NORMAL, 0.0)).xyz);
}

void fragment() {
	vec4 a = texture(albedo_tex, UV) * albedo_color;
	ALBEDO = ch_fill_light(ch_fill, normalize(v_world_n)) * a.rgb * (coverage ? a.a : 1.0);
}
