shader_type spatial;
render_mode cull_back, diffuse_lambert, specular_disabled, shadows_disabled;
// The far crowd (src/characters/crowd.js): one MultiMesh per pedestrian variant, whose vertices are read from a baked pose
// table: texel (vertex id, pose) of `poses` is the position of that vertex in that pose (eight frames of the walk cycle,
// standing, sitting); INSTANCE_CUSTOM.x picks the pose. Flat colours (the cluster's average atlas colour, in COLOR) and
// faceted shading from the screen-space derivatives, in the retro look: diffuse only.
#include "res://shaders/characters/ch_common.gdshaderinc"

uniform sampler2D poses : filter_nearest, repeat_disable;
uniform vec3 ch_fill = vec3(0.0);
uniform float sat = 0.5;

varying vec3 v_col;

void vertex() {
	int pose = int(INSTANCE_CUSTOM.x + 0.5);
	vec3 p = texelFetch(poses, ivec2(VERTEX_ID, pose), 0).xyz;
	VERTEX = p;
	v_col = COLOR.rgb;
}

void fragment() {
	vec3 n = normalize(cross(dFdx(VERTEX), dFdy(VERTEX)));
	if (dot(n, VERTEX) > 0.0) {
		n = -n;
	}
	NORMAL = n;
	ALBEDO = v_col;
	ROUGHNESS = 0.92;
	METALLIC = 0.0;
	EMISSION += ch_fill * ALBEDO * 0.6;
}

void light() {
	float nl = max(dot(NORMAL, LIGHT), 0.0);
	DIFFUSE_LIGHT += ch_desat(ATTENUATION * LIGHT_COLOR / PI * nl, sat);
}
