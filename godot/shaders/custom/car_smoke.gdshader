shader_type spatial;
// Tyre smoke and exhaust vapour (VehicleFx puffs): one MultiMesh of camera-facing quads. The instance colour carries the grey
// level (rgb) and the opacity (a). The puff is lit like a soft volume: the sun and lamps light it with a wrapped diffuse
// term, so it is bright in daylight, dark at night and glows in headlights. The edge is a soft noisy disc, and it fades out
// where it meets the road or a wall (soft particles, from the depth buffer) so the quads never show a hard line.
render_mode cull_disabled, depth_draw_never, diffuse_lambert_wrap, specular_disabled, shadows_disabled;

uniform sampler2D depth_tex : hint_depth_texture, filter_linear;

varying float vAlpha;
varying vec3 vGrey;
varying float vSeed;

float h21(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
	return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }

void vertex() {
	vAlpha = COLOR.a;
	vGrey = COLOR.rgb;
	vSeed = fract(MODEL_MATRIX[3].x * 1.37 + MODEL_MATRIX[3].z * 2.11);
	// billboard keeping the instance's scale (what BaseMaterial3D generates for billboard + keep scale)
	MODELVIEW_MATRIX = VIEW_MATRIX * mat4(INV_VIEW_MATRIX[0], INV_VIEW_MATRIX[1], INV_VIEW_MATRIX[2], MODEL_MATRIX[3]);
	float s = length(MODEL_MATRIX[0].xyz);
	MODELVIEW_MATRIX = MODELVIEW_MATRIX * mat4(vec4(s, 0.0, 0.0, 0.0), vec4(0.0, s, 0.0, 0.0), vec4(0.0, 0.0, s, 0.0), vec4(0.0, 0.0, 0.0, 1.0));
	MODELVIEW_NORMAL_MATRIX = mat3(MODELVIEW_MATRIX);
}

void fragment() {
	vec2 q = UV * 2.0 - 1.0;
	float n = vn(UV * 4.0 + vSeed * 31.0) * 0.6 + vn(UV * 9.0 - vSeed * 17.0) * 0.4;
	float disc = smoothstep(1.0, 0.25, length(q) + (n - 0.5) * 0.55);
	// soft particles: fade over the last 0.4 m before the puff meets something solid
	float d = textureLod(depth_tex, SCREEN_UV, 0.0).r;
	vec4 p = INV_PROJECTION_MATRIX * vec4(SCREEN_UV * 2.0 - 1.0, d, 1.0);
	float scene_z = -p.z / p.w;
	float soft = clamp((scene_z + VERTEX.z) / 0.4, 0.0, 1.0);
	ALBEDO = vGrey * (0.85 + 0.15 * n);
	// a puff's normal bulges toward the camera at its middle and out at its rim, so the light wraps round it
	NORMAL = normalize(vec3(q.x * 0.7, q.y * 0.7, 1.0));
	ALPHA = clamp(vAlpha * disc * soft, 0.0, 1.0);
}
