shader_type spatial;
// Port of bld_interior (signs.js): the shop interiors seen through the glass, an emissive atlas on a black body. Baked light is not
// even: pools under each row of fittings, falling away between them and towards the floor.
// Vertex data: UV = uv, CUSTOM0.rgb = gain (the vertex colour).
render_mode cull_back;

uniform sampler2D map : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform float emissive_k = 2.3;       // emissiveIntensity before time of day
uniform float glow = 1.0;             // glow.interiors

varying flat vec3 vGain;
varying vec3 vIntW;

void vertex() {
	vGain = CUSTOM0.rgb;
	vIntW = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

#include "res://shaders/city_coverage.gdshaderinc"

void fragment() {
	if (city_hidden(FRAGCOORD.xy)) discard;
	vec3 e = texture(map, vec2(UV.x, 1.0 - UV.y)).rgb;
	float pool = 0.74 + 0.33 * cos(vIntW.x * 2.618) + 0.33 * cos(vIntW.z * 2.618);
	float lum = max(vGain.r, max(vGain.g, vGain.b));
	pool = mix(pool, 1.0, smoothstep(1.6, 2.6, lum));   // light fittings themselves stay full strength
	ALBEDO = vec3(0.0);
	ROUGHNESS = 1.0;
	SPECULAR = 0.0;
	EMISSION = e * emissive_k * glow * vGain * pool;
}
