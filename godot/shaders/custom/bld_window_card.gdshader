shader_type spatial;
// Port of src/world/buildings/windows.js makeCardMaterial: one opaque card per upper-floor pane. It is the glass (glossy mirror of
// the sky: Godot's own radiance reflection) and, when lit, a parallax-mapped room behind it. Vertex data (PORT.md, "Custom attribute
// mapping"): UV = uv, CUSTOM0 = c1 (light rgb x intensity, kind), CUSTOM1 = c2 (w, h, blind, seed), CUSTOM2 = c3 (divX, curtain, sill, rail).
render_mode cull_back;

#include "res://shaders/custom/common.gdshaderinc"

global uniform float rf_time;
uniform vec2 bld_lit = vec2(1.0, 1.0);     // time of day: (brightness, fraction of the lit rooms that are on) = glow.windows, glow.windowsOn
uniform float env_k = 0.6;                  // envMapIntensity of the three material

varying vec2 vWUv;
varying flat vec4 vC1;
varying flat vec4 vC2;
varying flat vec4 vC3;
varying vec3 vTV;

void vertex() {
	vec3 wp = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
	vec3 wN = normalize(mat3(MODEL_MATRIX) * NORMAL);
	vec3 wT = normalize(cross(vec3(0.0, 1.0, 0.0), wN));
	vec3 Vw = wp - INV_VIEW_MATRIX[3].xyz;
	vTV = vec3(dot(Vw, wT), Vw.y, -dot(Vw, wN));
	vWUv = UV;
	vC1 = CUSTOM0; vC2 = CUSTOM1; vC3 = CUSTOM2;
}

void windowCard(out vec3 alb, out vec3 em, out float rough, out float metal) {
	vec2 uv = vWUv; vec2 size = vC2.xy; float blind = vC2.z; float seed = vC2.w;
	vec3 lit = vC1.rgb * bld_lit.x * step(bh11(seed + 31.0), bld_lit.y); float kind = vC1.a;
	float isLit = step(0.001, lit.r + lit.g + lit.b);
	if (kind > 1.5) lit *= 0.55 + 0.45 * bh11(floor(rf_time * 7.0) + seed);
	alb = vec3(0.15, 0.17, 0.2); rough = 0.06; em = vec3(0.0); metal = 1.0;
	vec3 d = normalize(vTV); d.z = max(d.z, 0.06);
	// Guard axis-aligned camera rays when tracing the room box.
	d.xy = mix(vec2(-1.0), vec2(1.0), step(vec2(0.0), d.xy)) * max(abs(d.xy), vec2(0.00001));
	float ex = 0.6 + 1.6 * bh11(seed + 1.0);
	float D = 2.8 + 2.6 * bh11(seed + 2.0);
	vec3 p0 = vec3(uv.x * size.x, uv.y * size.y, 0.0);
	vec3 bmin = vec3(-ex, -vC3.z, 0.0), bmax = vec3(size.x + ex, size.y + 0.4, D);
	vec3 tM = max((bmin - p0) / d, (bmax - p0) / d);
	float t = min(tM.x, min(tM.y, tM.z));
	vec3 hp = p0 + d * t;
	vec3 tintW = mix(vec3(0.78, 0.73, 0.64), vec3(bh11(seed + 3.0), bh11(seed + 4.0), bh11(seed + 5.0)), 0.28);
	vec3 a; float tube = 0.0;
	if (t >= tM.z - 1e-4) {
		a = tintW; vec2 q = hp.xy - bmin.xy;
		float doorX = 0.7 + bh11(seed + 7.0) * (bmax.x - bmin.x - 1.4);
		a = mix(a, a * 0.32, step(abs(q.x - doorX), 0.44) * step(q.y, 2.05));
		float picX = 0.7 + bh11(seed + 8.0) * (bmax.x - bmin.x - 1.4);
		a = mix(a, vec3(bh11(seed + 9.0), bh11(seed + 10.0), bh11(seed + 11.0)) * 0.6, step(abs(q.x - picX), 0.38) * step(abs(q.y - 1.65), 0.27));
		if (kind > 0.5 && kind < 1.5) a *= 0.8 + 0.2 * step(0.12, fract(q.y * 2.4));
		// furniture against the back wall: dark blocks of different heights (sofa, shelves, wardrobe, desks)
		float fc = floor(q.x / 0.85); float fh = bh11(seed + fc * 7.13) * 2.1 * step(0.42, bh11(seed + fc * 3.31));
		a *= 1.0 - 0.8 * step(q.y, fh);
		// a table or standing lamp: a small shade that glows
		float lx = 0.5 + bh11(seed + 16.0) * (bmax.x - bmin.x - 1.0);
		float shade = step(abs(q.x - lx), 0.17) * step(abs(q.y - 1.28), 0.14) * step(kind, 0.5) * step(0.45, bh11(seed + 17.0));
		tube += shade * 2.2;
	} else if (t >= tM.y - 1e-4) {
		if (d.y > 0.0) {
			a = vec3(0.86, 0.85, 0.82);
			if (kind > 0.5 && kind < 1.5) tube = step(abs(fract(hp.x / 1.5) - 0.5), 0.07) * step(abs(fract(hp.z / 2.2) - 0.5), 0.36) * 2.4;
		} else a = mix(vec3(0.22, 0.17, 0.12), vec3(0.2, 0.22, 0.25), step(0.5, kind) * step(kind, 1.5));
	} else a = tintW * 0.88;
	vec3 L = vec3(size.x * 0.5 + (bh11(seed + 6.0) - 0.5) * 2.0, bmax.y - 0.55, D * 0.45);
	vec3 dl = hp - L; float fall = 1.7 / (1.0 + 0.5 * dot(dl, dl)) + 0.2;
	// the ceiling fitting itself: the hottest thing in a room seen from the street below
	if (kind < 0.5 && d.y > 0.0 && t >= tM.y - 1e-4 && t < tM.z - 1e-4) tube += smoothstep(0.34, 0.16, length(hp.xz - L.xz)) * 3.0;
	vec3 room = (a * lit * fall + lit * tube * 1.6) * 3.4;
	// Room depth. A second plane sits behind the glazing so the desks, monitors
	// and occupants shift against the far wall as the camera travels down the block.
	float layerZ = 0.85 + 1.2 * bh11(seed + 34.0);
	vec2 inside = p0.xy + d.xy * (layerZ / d.z);
	float pixel = clamp(max(fwidth(inside.x), fwidth(inside.y)), 0.018, 0.22);
	float visibleRoom = step(layerZ, hp.z) * (1.0 - smoothstep(0.14, 0.22, pixel));
	if (visibleRoom > 0.0 && isLit > 0.0) {
	    float center = size.x * bh11(seed + 36.0);
	    float height = inside.y + vC3.z;
	    if (kind > 0.5 && kind < 1.5) {
	        vec2 desk = vec2(abs(inside.x - center), height);
	        float top = 1.0 - smoothstep(0.0, pixel, max(desk.x - 0.85, abs(desk.y - 0.75) - 0.05));
	        float stand = 1.0 - smoothstep(0.0, pixel, max(desk.x - 0.045, abs(desk.y - 0.87) - 0.13));
	        float display = max(desk.x - 0.29, abs(desk.y - 1.12) - 0.18);
	        float monitor = 1.0 - smoothstep(0.0, pixel, display);
	        room *= 1.0 - 0.84 * visibleRoom * max(max(top, stand), monitor);
	        room += vec3(0.08,0.18,0.31) * (1.0 - smoothstep(-0.045,0.0,display)) * visibleRoom;
	    } else if (bh11(seed + 40.0) < 0.19) {
	        // Phase and period belong to the apartment. Most of the time the occupant is out of view.
	        float cycle = fract(rf_time / (13.0 + 14.0 * bh11(seed + 42.0)) + bh11(seed + 44.0));
	        float x = inside.x + ex + 1.0 - cycle * (size.x + 2.0 * ex + 2.0) * 3.1;
	        float y = height + 0.018 * sin(rf_time * 10.0 + seed);
	        float head = length(vec2(x - 0.025, (y - 1.61) * 0.8)) - 0.105;
	        float torso = length(vec2(x, (y - 1.12) * 0.44)) - 0.18;
	        room *= 1.0 - 0.82 * visibleRoom * (1.0 - smoothstep(0.0, pixel, min(head,torso)));
	    }
	}
	// blinds and curtains
	float bl = step(1.0 - min(blind, 0.88 + 0.1 * bh11(seed + 19.0)), uv.y);
	float sf = uv.y * size.y * 16.0;
	float slat = mix(0.86, 0.72 + 0.28 * step(0.5, fract(sf)), clamp(1.0 - fwidth(sf) * 1.5, 0.0, 1.0));
	vec3 blindCol = mix(vec3(0.84, 0.8, 0.72), vec3(0.7, 0.74, 0.76), step(0.6, bh11(seed + 12.0))) * slat;
	float cw = vC3.y;
	float cur = cw > 0.001 ? max(step(uv.x, cw), step(1.0 - cw, uv.x)) * (1.0 - bl) : 0.0;
	float fold = 0.72 + 0.28 * sin(uv.x * size.x * 38.0);
	vec3 curCol = mix(vec3(0.62, 0.52, 0.42), vec3(bh11(seed + 13.0), bh11(seed + 14.0), bh11(seed + 15.0)), 0.45) * fold;
	em = room;
	// a drawn blind or curtain glows unevenly: hot where the lamp is behind it, dim towards the sill and corners
	vec2 bq = p0.xy - vec2(L.x, size.y * (0.35 + 0.6 * bh11(seed + 18.0)));
	float glowB = 0.07 + 0.85 * exp(-2.6 * dot(bq, bq));
	em = mix(em, lit * blindCol * glowB, bl);
	em = mix(em, lit * curCol * 0.8 * glowB, cur);
	// things standing on the sill against the light: plants, bottles, a stack of books
	float sc = floor(uv.x * size.x / 0.21);
	float sil = step(0.5, bh11(seed + sc * 5.7)) * step(uv.y * size.y, 0.08 + 0.34 * bh11(seed + sc * 2.3)) * step(0.5, sc);
	em *= 1.0 - 0.9 * sil;
	// Recessed panes pick up occlusion and dirt near the frame.
	vec2 reveal = min(uv, 1.0 - uv) * size;
	float seal = 1.0 - smoothstep(0.01, 0.09, min(reveal.x, reveal.y));
	em *= isLit * (1.0 - 0.46 * seal);
	alb *= mix(vec3(0.87, 0.95, 1.06), vec3(1.09, 1.01, 0.9), bh11(seed + 55.0));
	rough += 0.14 * seal + 0.035 * bh11(seed + 57.0);
	alb = mix(alb, blindCol * 0.3, bl); alb = mix(alb, curCol * 0.16, cur); metal = 1.0 - max(bl, cur) * 0.85;
	rough = mix(rough, 0.16, max(bl, cur) * 0.5);
	// glazing bars
	float divX = vC3.x; float rail = vC3.w; float bar = 0.0;
	if (divX > 1.5) { float f = fract(uv.x * divX); float dm = min(f, 1.0 - f) / divX * size.x; bar = step(dm, 0.028) * step(0.03, uv.x * size.x) * step(0.03, (1.0 - uv.x) * size.x); }
	if (rail > 0.0) bar = max(bar, step(abs(uv.y - rail) * size.y, 0.028));
	float aa = clamp(1.0 - fwidth(uv.x * size.x) * 6.0, 0.0, 1.0);
	bar *= aa;
	alb = mix(alb, vec3(0.05, 0.05, 0.055), bar); em = mix(em, em * 0.04, bar); rough = mix(rough, 0.55, bar); metal = mix(metal, 0.0, bar);
}

#include "res://shaders/city_coverage.gdshaderinc"

void fragment() {
	if (city_hidden(FRAGCOORD.xy)) discard;
	vec3 alb; vec3 em; float rough; float metal;
	windowCard(alb, em, rough, metal);
	ALBEDO = alb * mix(1.0, env_k, metal);   // (the mirror's tint carries the env intensity; the room is emission)
	ROUGHNESS = rough;
	METALLIC = metal;
	SPECULAR = 0.5;
	EMISSION = em;
}
