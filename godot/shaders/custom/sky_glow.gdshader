shader_type spatial;
// Port of mesh_sky_glow (air.js stage 3): the sky over the square, a faint dome of light pollution, brightest low over the roofs and
// toward the square when seen from outside it. Additive, drawn on the inside of a big sphere; the direction is taken from the view ray
// (the JS dome followed the camera, so its vertex direction was the view direction).
render_mode unshaded, blend_add, depth_draw_never, cull_front, fog_disabled;

uniform vec3 sky = vec3(0.111, 0.092, 0.078);   // uSky: the colour of the glow
uniform vec3 to_sq = vec3(0.8, -0.6, 0.75);     // uToSq: xy = unit direction (x, z) toward the square, z = how far outside it we are

varying vec3 vWorld;
void vertex() { vWorld = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz; }

void fragment() {
	vec3 d = normalize(vWorld - INV_VIEW_MATRIX[3].xyz);
	float e = max(d.y, 0.0);
	float g = (0.65 * exp(-e * 5.0) + 0.35 * exp(-e * 1.3)) * smoothstep(-0.12, 0.02, d.y);
	g *= 1.0 + to_sq.z * (dot(normalize(d.xz + 1e-5), to_sq.xy) * 0.5 - 0.3);
	ALBEDO = sky * g;
	ALPHA = 1.0;
}
