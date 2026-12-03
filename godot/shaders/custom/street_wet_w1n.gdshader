shader_type spatial;
// Port of mesh_street_wet_w1n (src/world/street/wear.js makeWaterFilm): standing water for the alley drains. The three.js one
// sampled the renderer's planar reflection; here the film is a near-opaque dark water surface with a mirror finish and Godot's
// SSR + sky radiance (Environment.ssr_enabled) supply the reflection with the Fresnel falloff of the original (0.03 + 0.97 (1-V.y)^5).
render_mode cull_back, depth_draw_opaque;

uniform vec3 water = vec3(0.012, 0.011, 0.010);   // the body colour of the water

void vertex() {
	// polygonOffset -2/-6 in the three.js material: lift the film a hair so it never z-fights the road under it
	VERTEX.y += 0.004;
}

void fragment() {
	ALBEDO = water;
	METALLIC = 0.0;
	ROUGHNESS = 0.03;
	SPECULAR = 0.5;
}
