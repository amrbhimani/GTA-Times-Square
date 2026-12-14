shader_type spatial;
// The shadow a car's body and tyres put on the road under it (ambient occlusion; the sun's own shadow comes from the shadow
// map). Drawn on one flat quad under the car (multiply blend): a soft rounded rectangle the size of the floor pan, darker
// toward its middle, and a dark contact patch under each tyre where it touches the road. `size` = the quad (x width,
// y length, metres); `pan` = the floor pan half extents; `wheels` = the tyre patches' centre (|x|, |z| of the front and
// rear axle) and `tyre` its half width / half length.
render_mode blend_mul, unshaded, cull_back, depth_draw_never, shadows_disabled, fog_disabled;

uniform vec2 size = vec2(2.6, 5.6);
uniform vec2 pan = vec2(0.85, 2.3);
uniform vec4 wheels = vec4(0.8, 1.4, 0.8, -1.45);   // x_f, z_f, x_r, z_r
uniform vec2 tyre = vec2(0.13, 0.16);
uniform float strength = 0.75;

float rbox(vec2 p, vec2 b, float r) { vec2 q = abs(p) - b + r; return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r; }

void fragment() {
	vec2 p = (UV - 0.5) * size;
	p.y = -p.y;
	float d = rbox(p, pan, 0.35);
	float body = 1.0 - smoothstep(-0.55, 0.45, d);
	float t = 0.0;
	for (int i = 0; i < 4; i++) {
		vec2 c = vec2((i % 2 == 0) ? 1.0 : -1.0, 1.0) * ((i < 2) ? wheels.xy : wheels.zw);
		float dt = rbox(p - c, tyre, 0.06);
		t = max(t, 1.0 - smoothstep(-0.05, 0.22, dt));
	}
	float occ = clamp(body * 0.55 + t * 0.6, 0.0, 1.0) * strength;
	ALBEDO = vec3(1.0 - occ);
}
