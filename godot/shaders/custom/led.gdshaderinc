// The screen as a physical LED wall (src/world/billboards/led.js LED_FRAG): cabinets that never quite match, hairline seams, the lamps
// as discs on a black face (dissolving with distance), off-axis dimming and colour shift, daylight wash and day saturation.
// c = picture colour (linear), luv = 0..1 across the face, led = (width m, height m, normal.x, normal.z) (x < 0: the store's own
// screens), view = camera - fragment (world), seedw = the per-screen seed (aAnim.w), pitch = lamp pitch (m).
vec3 led_wall(vec3 c, vec2 luv, vec4 led, vec3 view, float seedw, float pitch, float sat, vec3 wash) {
	vec2 ledM = luv * abs(led.xy);
	float ledOwn = step(led.x, 0.0);
	float ledMu = clamp(dot(normalize(view), vec3(led.z, 0.0, led.w)), 0.0, 1.0);
	// cabinets: each its own brightness and tint, a hairline between them, one in seventy going dim
	vec2 cq = ledM / 0.96, ci = floor(cq), cf = fract(cq), cw = fwidth(cq);
	float ch = fract(sin(dot(ci + seedw * 31.0, vec2(127.1, 311.7))) * 43758.5453), ch2 = fract(ch * 57.31);
	float cfade = 1.0 - smoothstep(0.25, 0.6, max(cw.x, cw.y));
	c *= 1.0 + cfade * ((ch - 0.5) * 0.10 - step(0.986, ch2) * 0.22);
	c *= 1.0 + cfade * vec3(ch2 - 0.5, 0.0, 0.5 - ch2) * 0.04;
	vec2 ce = min(cf, 1.0 - cf);
	vec2 cs = (1.0 - smoothstep(vec2(0.0016), vec2(0.0016) + cw, ce)) * clamp(0.0045 / max(cw, vec2(1e-5)), 0.0, 1.0);   // a 3 mm gap: by 20 m it is a few percent of a pixel
	c *= 1.0 - 0.6 * max(cs.x, cs.y);
	// the lamps: a disc of light in each cell on a black face, mean 1 so the picture keeps its brightness as they dissolve
	vec2 lq = ledM / pitch, lw = fwidth(lq);
	float lfw = max(lw.x, lw.y), lfade = 1.0 - smoothstep(0.2, 0.5, lfw);
	if (lfade > 0.0) {
		float ld = length(fract(lq) - 0.5), la = max(lfw * 0.6, 0.02);
		float lamp = 1.0 - smoothstep(0.40 - la, 0.40 + la, ld);
		c *= mix(1.0, 0.25 + 1.49 * lamp, lfade);
	}
	// off axis: a third of the light is gone by about 70 degrees and a quarter is left edge on, blue goes first
	float off = (1.0 - ledMu) * (1.0 - 0.75 * ledOwn);
	c *= (0.25 + 0.75 * pow(1.0 - off, 0.5)) * vec3(1.0, 1.0 - 0.10 * off, 1.0 - 0.20 * off);
	c = mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, 1.0 - 0.18 * off * off);
	// by day the wall is driven harder in colour, then daylight lands on its face
	c = max(mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, sat), vec3(0.0));
	c += wash * (1.0 + 1.2 * off * off * off);
	return c;
}
