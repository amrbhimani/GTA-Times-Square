// Light halos: port of the halo quads in src/render/lights.js. One camera-facing quad per lamp (MultiMesh, quad -1..1).
// Per instance: COLOR.rgb = colour * 0.13 * intensity^0.62, COLOR.a = size (negative: no hot core);
// INSTANCE_CUSTOM = (spot direction xyz, cone half-angle; 0 for a point). The occlusion test of the JS (depth texture) is the
// ordinary depth test here: the quad is pulled a little toward the camera so a lamp on a wall does not cut itself off.
shader_type spatial;
render_mode blend_add, unshaded, depth_draw_never, cull_disabled, fog_disabled;

uniform float gain = 1.0;
uniform float max_dist = 450.0;

varying vec2 vUv;
varying vec3 vCol;
varying float vCore;

void vertex() {
	vec3 c = MODEL_MATRIX[3].xyz;
	vec4 mv = VIEW_MATRIX * vec4(c, 1.0);
	float dist = length(mv.xyz);
	float asz = abs(COLOR.a);
	vCore = COLOR.a < 0.0 ? 0.0 : 1.0;
	float size = asz * (1.0 + dist * 0.012);
	vUv = VERTEX.xy;
	vec3 toCam = normalize(INV_VIEW_MATRIX[3].xyz - c);
	float facing = 1.0;
	float ang = INSTANCE_CUSTOM.w;
	if (ang > 0.0) {
		float dc = dot(INSTANCE_CUSTOM.xyz, toCam);
		facing = 0.04 + 0.96 * smoothstep(cos(min(ang * 1.25 + 0.25, 3.1)), cos(ang * 0.6), dc);
	}
	vCol = COLOR.rgb * facing * gain * (1.0 - smoothstep(max_dist * 0.7, max_dist, dist));
	mv.xyz *= 1.0 - (0.3 + 0.012 * dist + asz * 0.12) / max(dist, 0.5);
	mv.xy += VERTEX.xy * size;
	POSITION = PROJECTION_MATRIX * mv;
}

void fragment() {
	float r2 = dot(vUv, vUv);
	float r = sqrt(r2);
	float core = exp(-r2 * 420.0) * 1.5 * vCore;
	float mid = exp(-r2 * 60.0) * 0.16;
	float wide = pow(max(1.0 - r, 0.0), 4.0) * 0.012;
	float star = 0.0;
	float sk = vCore * smoothstep(3.5, 14.0, max(vCol.r, max(vCol.g, vCol.b)));
	if (sk > 0.0) {
		vec2 p0 = vec2(0.9659 * vUv.x - 0.2588 * vUv.y, 0.2588 * vUv.x + 0.9659 * vUv.y);
		vec2 p1 = vec2(0.5 * p0.x - 0.866 * p0.y, 0.866 * p0.x + 0.5 * p0.y);
		vec2 p2 = vec2(0.5 * p0.x + 0.866 * p0.y, -0.866 * p0.x + 0.5 * p0.y);
		float fall = exp(-r * 4.5) * (1.0 - smoothstep(0.7, 1.0, r));
		star = (exp(-abs(p0.y) * 220.0) + exp(-abs(p1.y) * 220.0) + exp(-abs(p2.y) * 220.0)) * fall * 0.22 * sk;
	}
	ALBEDO = vCol * (core + mid + wide + star);
}
