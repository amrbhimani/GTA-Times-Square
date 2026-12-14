// Lit, soft-edged effect sprite (smoke, dust, debris puffs, blood mist), used by scripts/game/weapon_fx.gd on GPUParticles3D
// draw passes. Camera-facing quads turned by the particle angle; the puff shape is a noise texture inside a round falloff; the
// edge fades where the sprite meets the scene (soft particles, from the depth buffer) so puffs do not cut lines into the ground.
// Lit by the scene lights (the street lamps, the screen spill, the explosion's own light) with a wrapped diffuse, so smoke
// takes the colour of the city around it. Particle colour: rgb = albedo, a = opacity (fades over the life by the colour ramp).
shader_type spatial;
render_mode blend_mix, depth_draw_never, cull_disabled, shadows_disabled, world_vertex_coords, specular_disabled;

uniform sampler2D noise_tex : filter_linear_mipmap, repeat_enable;
uniform sampler2D depth_tex : hint_depth_texture, filter_nearest;
uniform float soft = 0.6;           // metres over which the sprite fades into the geometry behind it
uniform float density = 1.0;
uniform float emissive = 0.0;       // self glow (fire-lit smoke at the core of an explosion), x colour

varying vec2 vUv;
varying float vAge;
varying float vSeed;

void vertex() {
	vec3 c = MODEL_MATRIX[3].xyz;
	vec3 cam = INV_VIEW_MATRIX[3].xyz;
	vec2 l = (UV - 0.5) * vec2(1.0, -1.0);
	float sx = length(MODEL_MATRIX[0].xyz);
	float a = INSTANCE_CUSTOM.x;
	vec3 r = INV_VIEW_MATRIX[0].xyz, u = INV_VIEW_MATRIX[1].xyz;
	vec3 rr = r * cos(a) + u * sin(a), uu = -r * sin(a) + u * cos(a);
	VERTEX = c + (rr * l.x + uu * l.y) * sx;
	NORMAL = normalize(cam - c);
	vUv = l * 2.0;
	vAge = INSTANCE_CUSTOM.y;
	vSeed = fract(c.x * 13.13 + c.z * 7.77 + c.y * 3.31);
}

void fragment() {
	float r = length(vUv);
	float n = texture(noise_tex, vUv * 0.3 + vec2(vSeed * 3.0, vSeed * 5.0 + vAge * 0.15)).r;
	float shape = smoothstep(1.0, 0.25, r + (n - 0.5) * 0.7);
	// soft particles: fade where the scene is just behind the sprite
	float zs = texture(depth_tex, SCREEN_UV).r;
	vec4 sp = INV_PROJECTION_MATRIX * vec4(SCREEN_UV * 2.0 - 1.0, zs, 1.0);
	float scene_d = -sp.z / sp.w;
	float frag_d = -VERTEX.z;
	float fade = clamp((scene_d - frag_d) / soft, 0.0, 1.0);
	ALBEDO = COLOR.rgb;
	EMISSION = COLOR.rgb * emissive * (1.0 - vAge);
	ALPHA = clamp(shape * COLOR.a * density * fade, 0.0, 1.0);
	// smoke is lit from all round: bend the normal toward the camera and let the lighting wrap
	NORMAL = normalize(vec3(vUv * 0.6, 1.0));
}

void light() {
	float w = (dot(NORMAL, LIGHT) + 0.6) / 1.6;
	DIFFUSE_LIGHT += clamp(w, 0.0, 1.0) * ATTENUATION * LIGHT_COLOR / PI;
}
