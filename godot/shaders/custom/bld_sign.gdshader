shader_type spatial;
// Port of bld_sign (src/world/buildings/signs.js): the sign atlas is both the painted surface and the emission. The vertex colour is a
// per-quad emission gain (lit boxes and neon are many times brighter than a painted board) and does not tint the painted surface.
// Vertex data: UV = uv, CUSTOM0.rgb = gain.
render_mode cull_back;

uniform sampler2D map : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform float emissive_k = 1.25;      // emissiveIntensity before time of day
uniform float glow = 1.0;             // glow.signs
uniform float roughness_k = 0.55;

varying flat vec3 vGain;

void vertex() { vGain = CUSTOM0.rgb; }

#include "res://shaders/city_coverage.gdshaderinc"

void fragment() {
	if (city_hidden(FRAGCOORD.xy)) discard;
	vec3 c = texture(map, vec2(UV.x, 1.0 - UV.y)).rgb;
	ALBEDO = c;
	ROUGHNESS = roughness_k;
	EMISSION = c * emissive_k * glow * vGain;
}
