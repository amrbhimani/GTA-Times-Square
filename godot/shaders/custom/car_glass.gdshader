shader_type spatial;
// Port of the vehicle glass (materials.js 'glass' hook): tinted, glossy; see-through where it is dark, but a bright reflection
// covers what is behind it. Godot blends a transparent surface's reflection by its alpha, so the alpha rises toward grazing
// angles (Schlick), where the mirror takes over, and stays at the tint's own opacity face-on.
// Extra over the JS: a faint film of road grime toward the lower edge and dust spots (instance uniform `dirt`, the paint's),
// and dents (dent0..3, see car_paint) so a crushed corner takes its glass with it.
render_mode cull_back, depth_draw_never;

#include "res://shaders/custom/car_reflection.gdshaderinc"

uniform vec3 tint = vec3(0.0073, 0.0113, 0.0137);   // linear
uniform float opacity = 0.8;
uniform float rough = 0.03;
uniform float spec = 1.0;
uniform float grime_k = 0.3;
instance uniform float dirt = 0.3;
instance uniform vec4 dent0 = vec4(0.0);
instance uniform vec4 dent1 = vec4(0.0);
instance uniform vec4 dent2 = vec4(0.0);
instance uniform vec4 dent3 = vec4(0.0);

const float DENT_R = 0.42;

varying vec3 vO;

float h21(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
	return mix(mix(h21(i), h21(i + vec2(1.0, 0.0)), f.x), mix(h21(i + vec2(0.0, 1.0)), h21(i + vec2(1.0, 1.0)), f.x), f.y); }

void dent(vec4 d, inout vec3 v, vec3 n) {
	if (d.w <= 0.0) return;
	v -= n * d.w * smoothstep(DENT_R, 0.0, length(v - d.xyz));
}

void vertex() {
	vec3 v = VERTEX;
	dent(dent0, v, NORMAL); dent(dent1, v, NORMAL); dent(dent2, v, NORMAL); dent(dent3, v, NORMAL);
	VERTEX = v;
	vO = VERTEX;
}

void fragment() {
	float nv = clamp(dot(normalize(NORMAL), normalize(VIEW)), 0.0, 1.0);
	float fr = pow(1.0 - nv, 5.0);
	float d = clamp(dirt, 0.0, 1.0);
	// grime: a dull film rising from the lower edge of each pane, broken up so it reads as spray and not a gradient
	float film = smoothstep(1.25, 0.85, vO.y + vn(vO.zx * 9.0) * 0.18) * (0.25 + 0.75 * d) * grime_k;
	float spots = smoothstep(0.78, 0.95, vn(vO.zy * 60.0 + vO.x * 30.0)) * d * 0.5;
	float g = clamp(film + spots, 0.0, 1.0);
	ALBEDO = mix(tint, vec3(0.16, 0.15, 0.13), g);
	METALLIC = 0.0;
	ROUGHNESS = mix(rough, 0.55, g);
	SPECULAR = 0.65 * spec;
	vec3 ray = mat3(INV_VIEW_MATRIX) * reflect(-VIEW, normalize(NORMAL));
	vec3 origin = (INV_VIEW_MATRIX * vec4(VERTEX, 1.0)).xyz;
	EMISSION = sign_reflection(origin, ray, ROUGHNESS, length(VERTEX)) * (0.10 + 0.65 * fr) * (1.0 - g);
	ALPHA = clamp(opacity * 0.9 + fr * 0.85 + g * 0.35, 0.0, 1.0);
}
