shader_type spatial;
// Instanced number plates: the plate atlas cell is picked by the per-instance offset aPlate = INSTANCE_CUSTOM.xy (three UV space, v up).
render_mode cull_back;

uniform sampler2D map : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform float rough = 0.42;
uniform float metal = 0.1;
uniform float use_inst = 1.0;
uniform vec3 emit = vec3(0.0);       // plate lamp (per-vehicle rear plate)
uniform float emit_k = 0.0;

varying flat vec2 vOff;
void vertex() { vOff = INSTANCE_CUSTOM.xy * use_inst; }

void fragment() {
	vec2 uv = UV + vOff;
	vec3 c = texture(map, vec2(uv.x, 1.0 - uv.y)).rgb;
	ALBEDO = c; ROUGHNESS = rough; METALLIC = metal;
	EMISSION = c * emit * emit_k;
}
