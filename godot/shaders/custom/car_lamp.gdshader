shader_type spatial;
// Lamp lenses and light bars (materials.js lampSet 'lens'): glossy lacquer; the vertex colour shapes the light inside a lamp (a hot
// core, a dimmer reflector round it): emission = emissive colour x intensity x vertex colour.
render_mode cull_back;

uniform vec3 base_color = vec3(0.5);
uniform vec3 emit = vec3(1.0);
uniform float emit_k = 0.0;          // emissiveIntensity (the vehicle sets it per lamp state)
uniform float rough = 0.1;

void fragment() {
	ALBEDO = base_color * COLOR.rgb;
	ROUGHNESS = rough;
	SPECULAR = 0.5;
	CLEARCOAT = 1.0; CLEARCOAT_ROUGHNESS = 0.04;
	EMISSION = emit * emit_k * COLOR.rgb;
}
