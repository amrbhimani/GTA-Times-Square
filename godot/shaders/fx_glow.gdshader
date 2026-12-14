// Additive, self-lit effect sprite (muzzle flash, tracer, sparks, fire, explosion core). Used by scripts/game/weapon_fx.gd on
// GPUParticles3D draw passes (one QuadMesh per particle) and on plain MeshInstance3D quads.
//   billboard (stretch = 0): a camera-facing quad of the node's x scale, turned by the particle angle (INSTANCE_CUSTOM.x)
//   stretched (stretch = 1): the quad's long axis is the node's / particle's Y axis (its length = the Y scale: sparks with
//            align-Y-to-velocity, tracers), turned about that axis to face the camera
// Shapes: 0 a soft round glow, 1 a four-petal flash star, 2 a soft streak (bright core along the long axis),
// 3 flame (glow broken up by noise that scrolls with the particle's age).
// The colour is the particle / instance colour times `hdr`, well above 1 so bloom picks it up.
shader_type spatial;
render_mode blend_add, unshaded, depth_draw_never, cull_disabled, shadows_disabled, fog_disabled, world_vertex_coords;

uniform float hdr = 6.0;
uniform int shape = 0;
uniform float stretch = 0.0;
uniform float stretch_len = 1.0;    // stretched: long axis = Y axis x this (particles with align-Y have Y = scale only)
uniform sampler2D noise_tex : filter_linear_mipmap, repeat_enable;

varying vec2 vUv;
varying float vAge;
varying float vSeed;

void vertex() {
	vec3 c = MODEL_MATRIX[3].xyz;
	vec3 cam = INV_VIEW_MATRIX[3].xyz;
	vec2 l = (UV - 0.5) * vec2(1.0, -1.0);
	float sx = length(MODEL_MATRIX[0].xyz);
	vec3 wp;
	if (stretch > 0.5) {
		vec3 ay = MODEL_MATRIX[1].xyz * stretch_len;
		vec3 ax = normalize(cross(normalize(ay), normalize(cam - c))) * sx;
		wp = c + ax * l.x + ay * l.y;
	} else {
		float a = INSTANCE_CUSTOM.x;
		vec3 r = INV_VIEW_MATRIX[0].xyz, u = INV_VIEW_MATRIX[1].xyz;
		vec3 rr = r * cos(a) + u * sin(a), uu = -r * sin(a) + u * cos(a);
		wp = c + (rr * l.x + uu * l.y) * sx;
	}
	VERTEX = wp;
	NORMAL = normalize(cam - c);
	vUv = l * 2.0;
	vAge = INSTANCE_CUSTOM.y;
	vSeed = fract(c.x * 13.13 + c.z * 7.77 + c.y * 3.31);
}

void fragment() {
	float r = length(vUv);
	float k;
	if (shape == 1) {
		float ang = atan(vUv.y, vUv.x);
		float petals = pow(abs(cos(ang * 2.0 + vSeed * 6.28)), 6.0);
		k = exp(-r * r * 14.0) * 1.4 + exp(-r * (5.0 - 3.5 * petals)) * smoothstep(1.0, 0.3, r) * 0.9;
	} else if (shape == 2) {
		k = exp(-vUv.x * vUv.x * 18.0) * smoothstep(1.0, 0.6, abs(vUv.y));
	} else if (shape == 3) {
		float n = texture(noise_tex, vUv * 0.35 + vec2(vSeed, vSeed * 1.7 - vAge * 0.8)).r;
		k = smoothstep(1.0, 0.0, r) * smoothstep(0.25, 0.75, n * 1.3 - r * 0.45 + 0.25);
	} else {
		k = exp(-r * r * 5.0) * smoothstep(1.0, 0.7, r);
	}
	ALBEDO = COLOR.rgb * COLOR.a * hdr * k;
}
