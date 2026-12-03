shader_type spatial;
render_mode cull_back, diffuse_lambert, specular_schlick_ggx;
// ch_hero_kofi_eye (src/characters/hero_mat.js eyeMaterial): the eyeball with a wet clear coat, the lids' shadow over its top
// and corners, and a small catch-light so the eyes are never dead. The JS turns the eyeball about its centre in the vertex
// shader; Godot skins before the vertex stage, so here the iris is moved by shifting the texture lookup by the gaze
// (yaw, pitch), the same angles for both eyes.
uniform sampler2D eye_tex : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform vec2 gaze = vec2(0.0);     // radians: x yaw (+ = his left), y pitch (+ = up)
uniform float gaze_scale = 0.075;  // uv per radian
uniform float blink = 0.0;
uniform vec3 ch_fill = vec3(0.0);

varying vec3 v_world_n;

void vertex() {
	v_world_n = normalize((MODEL_MATRIX * vec4(NORMAL, 0.0)).xyz);
}

void fragment() {
	vec2 uv = UV + vec2(-gaze.x, gaze.y) * gaze_scale;
	vec4 a = texture(eye_tex, uv);
	// position on the eyeball in eye radii, from the unshifted UV (the glb maps the front of each eye planar:
	// u = 0.5 + 0.5 x, v = 0.5 - 0.5 y, fitted to the mesh to 0.005 rms); the lids do not move with the gaze
	vec2 e = vec2(UV.x - 0.5, 0.5 - UV.y) * 2.0;
	float ez = sqrt(max(1.0 - dot(e, e), 0.0));
	// the lids shade the top of the eye and its corners (hero_mat.js eyeMaterial fragMap)
	float lids = (1.0 - 0.6 * smoothstep(0.0, 0.55, e.y)) * (1.0 - 0.35 * smoothstep(0.5, 0.85, abs(e.x)))
		* (1.0 - 0.25 * (1.0 - smoothstep(-0.6, -0.2, e.y)));
	ALBEDO = a.rgb * 0.85 * lids * (1.0 - 0.35 * blink);
	// a small catch-light fixed to the view, on the front of the eye only, so the eyes are never dead
	vec3 r = reflect(-VIEW, NORMAL);
	EMISSION += vec3(1.6) * pow(max(dot(r, normalize(vec3(0.28, 0.42, 1.0))), 0.0), 1400.0) * smoothstep(-0.1, 0.4, ez);
	ROUGHNESS = 0.3;
	SPECULAR = 0.6;
	CLEARCOAT = 1.0;
	CLEARCOAT_ROUGHNESS = 0.03;
	EMISSION += ch_fill * ALBEDO * 0.5;
}
