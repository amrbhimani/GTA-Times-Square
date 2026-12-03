shader_type spatial;
// Port of mesh_billboard_veil (src/world/billboards/air.js stage 2): the glow round each large screen. One additive card per screen
// face, a little larger than the screen, whose light falls off with distance outside the screen's edge (a tight skirt plus a wide faint
// tail) in the mean colour of what the screen shows (aM0..aM2, one per advert of the cycle).
// Vertex data: UV = aP (metres from the screen centre), CUSTOM0 = (aHalf.xyz, aAnim.x), CUSTOM1 = (aM0.rgb, aAnim.y),
// CUSTOM2 = (aM1.rgb, aAnim.z), CUSTOM3 = (aM2.rgb, aAnim.w).
render_mode unshaded, blend_add, depth_draw_never, cull_back, fog_disabled;

global uniform float rf_time;
uniform float dyn = 1.0;
uniform float veil = 1.0;                 // uVeil: VEIL x level x night
uniform vec3 take0 = vec3(0.675, 0.144, 0.307);
uniform vec3 take1 = vec3(0.559, 0.350, 0.001);

varying vec2 vP;
varying flat vec3 vHalf;
varying vec3 vCol;

void vertex() {
	vP = UV; vHalf = CUSTOM0.xyz;
	vec4 anim = vec4(CUSTOM0.w, CUSTOM1.w, CUSTOM2.w, CUSTOM3.w);
	vec3 m0 = CUSTOM1.rgb, m1 = CUSTOM2.rgb, m2 = CUSTOM3.rgb;
	float fi = dyn > 0.5 ? floor(mod(rf_time / anim.y + anim.z * anim.x, anim.x)) : 0.0;
	vec3 c = fi < 0.5 ? m0 : fi < 1.5 ? m1 : m2;
	vec3 wp = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
	if (dyn > 0.5 && anim.w > 0.5) {
		float tt = rf_time + 60.0 + (anim.w > 1.5 ? 120.0 : 0.0), k = mod(tt, 240.0), dl = (wp.z + 200.0) * 0.004;
		if (k < 6.0) c = mix(c, mod(tt, 480.0) >= 240.0 ? take1 : take0, clamp((k - dl) / 0.6, 0.0, 1.0) - clamp((k - 5.0 - dl) / 0.6, 0.0, 1.0));
	}
	vec4 mv = VIEW_MATRIX * vec4(wp, 1.0);
	vCol = c * exp(mv.z * 0.0012);          // (the air takes some of it back with distance)
}

void fragment() {
	float d = length(max(abs(vP) - vHalf.xy, 0.0)), R = vHalf.z;
	// a tight skirt at the edge and a wide faint tail, both gone by the edge of the card
	float g = 0.16 * exp(-d / (R * 0.07)) + 0.085 * exp(-d / (R * 0.36));
	g *= 1.0 - smoothstep(R * 0.6, R, d);
	// on the screen itself the veil is only a little light over the picture's darks
	vec2 in2 = vHalf.xy - abs(vP); g *= mix(1.0, 0.3, smoothstep(0.0, 0.7, min(in2.x, in2.y)));
	ALBEDO = vCol * (g * veil);
	ALPHA = 1.0;
}
