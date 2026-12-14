// Analytic reflection of the current LED panels, including those behind the
// camera. The cone widens with lacquer roughness. SSR handles detailed on-screen
// reflections, this supplies the soft bands of colour across curved panels.
global uniform sampler2D rf_panels : filter_nearest, repeat_disable;
global uniform int rf_panel_count;

vec3 sign_reflection(vec3 origin, vec3 ray, float roughness, float dist) {
	vec3 radiance = vec3(0.0);
	if (dist < 35.0 && ray.y > -0.05) {
		for (int i = 0; i < rf_panel_count; i++) {
			vec4 panel = texelFetch(rf_panels, ivec2(0, i), 0);
			vec3 side = texelFetch(rf_panels, ivec2(1, i), 0).xyz;
			float facing = -dot(ray.xz, side.xy);
			if (facing < 0.035) continue;
			float t = dot(origin.xz - panel.xz, side.xy) / facing;
			if (t <= 0.0 || t > 100.0) continue;
			vec3 delta = origin + t * ray - panel.xyz;
			vec2 xy = vec2(dot(delta.xz, vec2(side.y, -side.x)), delta.y);
			vec2 extent = vec2(panel.w, side.z);
			float blur = 0.12 + (0.015 + roughness * roughness) * t;
			vec2 edge = abs(xy) - extent;
			float mask = 1.0 - smoothstep(-blur, blur, max(edge.x, edge.y));
			mask *= smoothstep(0.0, 0.38, facing) * (1.0 - smoothstep(55.0, 100.0, t));
			radiance += texelFetch(rf_panels, ivec2(2, i), 0).rgb * mask;
		}
	}
	return radiance * (1.0 - smoothstep(18.0, 35.0, dist));
}
