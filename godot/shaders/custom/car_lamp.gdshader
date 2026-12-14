shader_type spatial;
// Lamp lenses and light bars (materials.js lampSet 'lens'): glossy lacquer over a lamp with something inside it. The vertex
// colour shapes the light inside a lamp (a hot core, a dimmer reflector round it): emission = emissive colour x intensity x
// vertex colour x the inner structure:
//   structure 1  light guides: thin horizontal bars with dark gaps (modern LED tail / running lamps), so a lit lamp shows
//                lines and not one flat glowing patch
//   structure 2  reflector: a faceted bowl (rings and spokes round the lamp's centre) that sparkles when off and keeps a
//                bright core with a dimmer surround when on
// side      0 both sides light; +1 only the car's left (+X) half, -1 only the right: the indicators blink one side at a time
// crack     0..1 a smashed lamp: a crack web over the lens, most of the light gone (crack_side: which of the pair)
render_mode cull_back;

uniform vec3 base_color = vec3(0.5);
uniform vec3 emit = vec3(1.0);
uniform float emit_k = 0.0;          // emissiveIntensity (the vehicle sets it per lamp state)
uniform float rough = 0.1;
uniform int structure = 0;
uniform vec3 centre = vec3(0.0);     // structure 2: the lamp centre (car frame, x mirrored per side)
uniform float side = 0.0;
uniform float crack = 0.0;
uniform float crack_side = 0.0;      // which lamp of the pair is smashed: as `side` (0 both)

varying vec3 vO;

float h21(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
// distance to the nearest edge of a jittered cell grid: thin lines where the cells meet (the crack web)
float cracks(vec2 p) {
	vec2 i = floor(p), f = fract(p);
	float d1 = 8.0, d2 = 8.0;
	for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
		vec2 g = vec2(float(x), float(y));
		vec2 o = vec2(h21(i + g), h21(i + g + 17.0));
		float d = length(g + o - f);
		if (d < d1) { d2 = d1; d1 = d; } else if (d < d2) { d2 = d; }
	}
	return d2 - d1;
}

void vertex() { vO = VERTEX; }

void fragment() {
	float s = 1.0;
	if (structure == 1) {
		float b = fract(vO.y * 70.0);
		s = 0.28 + 0.72 * smoothstep(0.15, 0.4, b) * smoothstep(0.95, 0.7, b);
	} else if (structure == 2) {
		vec3 c = vec3(sign(vO.x) * abs(centre.x), centre.y, centre.z);
		vec2 q = vec2(vO.x - c.x, vO.y - c.y);
		float r = length(q) * 28.0;
		float a = atan(q.y, q.x) * 6.0 / 3.14159;
		s = 0.55 + 0.45 * (0.5 + 0.5 * cos(r * 6.2832)) * (0.7 + 0.3 * cos(a * 6.2832));
	}
	float on = 1.0;
	if (side != 0.0) on = step(0.0, vO.x * side);
	float ck = crack * ((crack_side == 0.0) ? 1.0 : step(0.0, vO.x * crack_side));
	float cw = 0.0;
	if (ck > 0.0) cw = smoothstep(0.06, 0.0, cracks(vO.xy * 26.0 + vO.z * 9.0)) * ck;
	ALBEDO = base_color * COLOR.rgb * (0.75 + 0.25 * s) * (1.0 - cw * 0.6) + cw * 0.12;
	ROUGHNESS = mix(rough, 0.5, cw);
	SPECULAR = 0.5;
	CLEARCOAT = 1.0 - cw; CLEARCOAT_ROUGHNESS = 0.04;
	EMISSION = emit * emit_k * COLOR.rgb * s * on * (1.0 - 0.85 * ck) * (1.0 - cw);
}
