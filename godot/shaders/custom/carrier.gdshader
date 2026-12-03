shader_type spatial;
// Port of carrier_grey / carrier_island / carrier_deck (src/world/river/carrier.js plateTone): the plating of a steel ship drawn from
// the mesh's own (the carrier's local) position: plates in strakes with dark weld seams between them, each plate a shade off its
// neighbours; rust and grime streaks running down from fittings and scuppers; at the waterline the black boot-top with a rusty,
// weedy fringe at its foot; on the deck non-skid panels, tyre-darkened strips and tie-down dots. The exported chunks are in world
// space, so `to_local` takes a world position into the carrier's frame (CustomMaterials computes it from level.river.carrier).
render_mode cull_disabled;

uniform vec3 base_color = vec3(0.068, 0.0595, 0.0513);   // material colour (linear)
uniform float rough = 0.85;
uniform float metal = 0.03;
uniform vec2 plate = vec2(7.5, 2.3);
uniform float streaks = 1.0;
uniform float deck = 0.0;
uniform float boot = 1.0;
uniform mat4 to_local = mat4(1.0);

varying vec3 vShipP;

float shH1(float n) { return fract(sin(n * 127.1) * 43758.5453); }
float shH2(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float shNoise(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f); return mix(mix(shH2(i), shH2(i + vec2(1.0, 0.0)), f.x), mix(shH2(i + vec2(0.0, 1.0)), shH2(i + vec2(1.0, 1.0)), f.x), f.y); }

vec3 shipTone(vec3 p) {
	vec2 pl = plate;
	// along the hull use x; on faces square to it (bow head, transom, island ends) use z
	float u = p.x + p.z * 0.6;
	vec2 q = vec2(u / pl.x + floor(p.y / pl.y) * 0.37, p.y / pl.y), c = floor(q), f = fract(q);
	float tone = 1.0 + (shH2(c) - 0.5) * 0.10;
	float d = min(min(f.x, 1.0 - f.x) * pl.x, min(f.y, 1.0 - f.y) * pl.y);
	tone *= mix(0.80, 1.0, smoothstep(0.015, 0.06, d));
	// large soft blotches of repaint and weathering
	tone *= 0.9 + 0.2 * shNoise(vec2(u, p.y) * 0.07);
	vec3 col = vec3(tone);
	// streaks running down: rust under some fittings, dark grime under others
	float sx = floor(u / 2.6), sh = shH1(sx + floor(p.y / 9.0) * 17.0), fx = abs(fract(u / 2.6) - 0.5) * 2.6;
	float len = 2.0 + 7.0 * shH1(sx * 3.1), top = (floor(p.y / 9.0) + 1.0) * 9.0 - 0.6;
	float st = step(0.62, sh) * (1.0 - smoothstep(0.05, 0.25 + 0.2 * shH1(sx + 5.0), fx)) * smoothstep(top - len, top, p.y) * step(p.y, top);
	st *= 0.6 + 0.4 * shNoise(vec2(u * 3.0, p.y * 0.6));
	vec3 streak = shH1(sx + 2.0) > 0.5 ? vec3(0.78, 0.55, 0.40) : vec3(0.62, 0.63, 0.64);
	col = mix(col, col * streak, st * streaks);
	if (deck > 0.5) {
		// the deck: non-skid in panels, tyre-darkened down the middle and the landing area, tie-down dots
		col *= 0.92 + 0.16 * shNoise(p.xz * 0.15);
		col *= 1.0 - 0.18 * exp(-pow(p.z / 6.0, 2.0)) * (0.6 + 0.4 * shNoise(p.xz * vec2(0.05, 0.8)));
		vec2 td = fract(p.xz / 4.5) - 0.5; col *= 1.0 - 0.35 * (1.0 - smoothstep(0.03, 0.06, length(td)));
	}
	if (boot > 0.5) {
		// boot-top: black from below the waterline to 3.2 m (a museum ship rides high), its lower edge fouled with rust and weed
		float bt = 1.0 - smoothstep(3.1, 3.2, p.y + (shNoise(vec2(u * 0.5, 0.0)) - 0.5) * 0.06);
		col = mix(col, vec3(0.16, 0.16, 0.17), bt);
		float foul = (1.0 - smoothstep(0.0, 0.55 + 0.5 * shNoise(vec2(u * 0.4, 3.0)), p.y)) * step(-0.4, p.y);
		col = mix(col, vec3(0.30, 0.26, 0.15), foul * 0.7);
		float rust = smoothstep(0.55, 0.8, shNoise(vec2(u * 0.9, p.y * 2.0))) * bt * (1.0 - smoothstep(0.3, 2.4, p.y));
		col = mix(col, vec3(0.42, 0.20, 0.10), rust * 0.8);
	}
	return col;
}

void vertex() {
	vShipP = (to_local * MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

void fragment() {
	ALBEDO = base_color * shipTone(vShipP);
	ROUGHNESS = rough;
	METALLIC = metal;
}
