shader_type spatial;
// Port of props_foliage (src/world/props/atlas.js): hard cut-out crown cards, double sided, the shading normal is the crown's outward
// direction on BOTH faces so the side toward a street lamp lights up and the far side stays a dark wet mass.
// Vertex data: UV = uv, COLOR = vertex colour, NORMAL = the crown normal.
render_mode cull_disabled;

uniform sampler2D map : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform vec3 tint = vec3(0.686685, 0.630757, 0.57758);   // material colour, linear
uniform float alpha_cut = 0.22;
uniform float rough_wet = 0.42;       // time of day: 0.95 - 0.53 * min(1, wetness / 0.85)
uniform float env_k = 0.3;

void fragment() {
	vec4 t = texture(map, vec2(UV.x, 1.0 - UV.y));
	if (t.a < alpha_cut) discard;
	ALBEDO = t.rgb * COLOR.rgb * tint;
	ROUGHNESS = rough_wet;
	METALLIC = 0.0;
	SPECULAR = 0.5 * clamp(env_k + 0.3, 0.0, 1.0);
	// the crown's outward normal on both faces (a back face gets the normal flipped by the rasteriser: flip it back)
	NORMAL = FRONT_FACING ? NORMAL : -NORMAL;
}
