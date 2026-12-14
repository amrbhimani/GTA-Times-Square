shader_type spatial;
// Skid marks (VehicleFx marks): flat strips of rubber laid on the road. Instance colour alpha = darkness, custom.x = the time the
// segment was laid; the mark fades over its last third of `life`. The rubber is darker and a little glossier than the road, with
// the tread's lengthwise stripes and ragged edges.
render_mode cull_back, depth_draw_never, specular_schlick_ggx;

uniform float now = 0.0;
uniform float life = 45.0;

varying float vK;

float h21(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

void vertex() {
	float age = now - INSTANCE_CUSTOM.x;
	vK = COLOR.a * (1.0 - smoothstep(life * 0.66, life, age));
}

void fragment() {
	float across = UV.x;
	float stripes = 0.7 + 0.3 * step(0.5, fract(across * 5.0));
	float edge = smoothstep(0.0, 0.18, across) * smoothstep(1.0, 0.82, across);
	float grit = 0.75 + 0.25 * h21(floor(UV * vec2(12.0, 30.0)));
	ALBEDO = vec3(0.012, 0.012, 0.013);
	ROUGHNESS = 0.6;
	ALPHA = clamp(vK * 0.75 * stripes * edge * grit, 0.0, 1.0);
}
