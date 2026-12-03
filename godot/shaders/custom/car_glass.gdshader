shader_type spatial;
// Port of the vehicle glass (materials.js 'glass' hook): tinted, glossy; see-through where it is dark, but a bright reflection covers
// what is behind it (here: the opacity rises toward grazing angles, where the mirror takes over).
render_mode cull_back, depth_draw_never;

uniform vec3 tint = vec3(0.0073, 0.0113, 0.0137);   // linear
uniform float opacity = 0.8;
uniform float rough = 0.03;
uniform float spec = 1.0;
uniform float grime_k = 0.3;

void fragment() {
	float nv = clamp(dot(normalize(NORMAL), normalize(VIEW)), 0.0, 1.0);
	float fr = pow(1.0 - nv, 5.0);
	ALBEDO = tint;
	METALLIC = 0.0;
	ROUGHNESS = rough;
	SPECULAR = 0.5 * spec;
	ALPHA = clamp(opacity + (1.0 - opacity) * 0.0 + fr * 0.7, 0.0, 1.0);
}
