shader_type spatial;
// Port of backdrop_ground (src/world/backdrop/ground.js): the ground outside the level. One ring of four quads; the street grid,
// pavements, centre lines, kerbs, wet sheen, puddles, pools of lamp light and the river are drawn here from world position. The wet
// mirror (planar reflection in the JS) is Godot's SSR + sky radiance: low roughness where it is wet. Haze is Godot's fog.
render_mode cull_back, shadows_disabled;

#include "res://shaders/custom/common.gdshaderinc"

global uniform float rf_time;
uniform vec4 grid = vec4(274.0, 80.0, 0.0, 40.0);    // uGrid: spacing x, z, then the offset of the lines
uniform vec4 road = vec4(9.0, 15.0, 5.0, 9.0);       // uRoad: half road width and half corridor of the N-S streets, then of the E-W streets
uniform vec4 major_ = vec4(0.0);                      // uMajor
uniform vec4 river = vec4(0.0);                       // uRiver: bulkhead x, highway centre, half width, far shore (0: no river)
uniform float wetness = 0.85;

varying vec3 vW;
void vertex() { vW = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz; }

float lampPool(vec2 p, vec2 lamp) { vec2 q = p - lamp; return pow(1.0 + dot(q, q) / 60.0, -1.6); }

void fragment() {
	vec3 camPos = INV_VIEW_MATRIX[3].xyz;
	vec3 toCam = camPos - vW; float dist = length(toCam); vec3 V = toCam / dist;
	float x = vW.x - grid.z, z = vW.z - grid.w;
	bool isRiver = river.w < -1.0;
	if (isRiver && vW.x < river.x && vW.x > river.w) {
		// (the water: the rest of the shader is the land)
		// dark green-grey water roughened by the wind
		vec2 p = vW.xz; float t = rf_time;
		vec2 g = vec2(0.0);
		for (int i = 0; i < 3; i++) {
			float sc = i == 0 ? 0.045 : i == 1 ? 0.21 : 0.9, sp = i == 0 ? 0.35 : i == 1 ? 0.9 : 1.6, a = i == 0 ? 0.55 : i == 1 ? 0.3 : 0.15;
			vec2 q = p * sc + vec2(t * sp * 0.11, t * sp * 0.07);
			float e = 0.15, n0 = vnoise(q), nx = vnoise(q + vec2(e, 0.0)), nz = vnoise(q + vec2(0.0, e));
			g += vec2(nx - n0, nz - n0) / e * a;
		}
		float fade = 1.0 / (1.0 + dist * 0.004);
		vec3 Nn = normalize(vec3(-g.x * 0.09 * fade, 1.0, -g.y * 0.09 * fade));
		ALBEDO = vec3(0.010, 0.014, 0.013);
		ROUGHNESS = 0.06; SPECULAR = 0.5; METALLIC = 0.0;
		NORMAL = normalize(mat3(VIEW_MATRIX) * Nn);
	} else {
	float cx = floor(x / grid.x + 0.5) * grid.x, cz = floor(z / grid.y + 0.5) * grid.y;
	float dx = abs(x - cx), dz = abs(z - cz);
	bool major = major_.x > 0.5 && abs(cz) < 1.0;
	float hx = road.x, wx = road.y;
	if (isRiver && vW.x < river.y + river.z + 5.5) { dx = abs(vW.x - river.y); hx = river.z; wx = river.z + 5.0; if (vW.x < river.y) dz = 1e4; }
	if (isRiver && vW.x <= river.w) { dx = 1e4; dz = 1e4; }
	float hz = major ? 9.0 : road.z, wz = major ? 14.0 : road.w;
	float ax = max(fwidth(x), 0.02), az = max(fwidth(z), 0.02);
	float roadX = 1.0 - smoothstep(hx - ax, hx + ax, dx);
	float roadZ = 1.0 - smoothstep(hz - az, hz + az, dz);
	float rd = max(roadX, roadZ);
	float walk = max(1.0 - smoothstep(wx - ax, wx + ax, dx), 1.0 - smoothstep(wz - az, wz + az, dz)) * (1.0 - rd);

	float n = vnoise(vW.xz * 0.13), n2 = vnoise(vW.xz * 0.8 + 7.0), n3 = vnoise(vW.xz * 0.031 + 3.0);
	vec3 alb = mix(vec3(0.05, 0.048, 0.046), vec3(0.10, 0.097, 0.09), walk);
	alb = mix(alb, vec3(0.018, 0.018, 0.02), rd);
	alb *= 0.62 + 0.5 * n + 0.25 * n2;
	float nearG = 1.0 - smoothstep(0.02, 0.12, max(ax, az));
	vec2 fineTilt = vec2(0.0);
	if (nearG > 0.001) {
		float grain = vnoise(vW.xz * 6.0) * 0.6 + vnoise(vW.xz * 19.0) * 0.4;
		float crack = smoothstep(0.035, 0.0, abs(vnoise(vW.xz * 0.45 + 11.0) - 0.5)) * step(0.45, vnoise(vW.xz * 0.12 + 5.0));
		alb *= mix(1.0, (0.72 + 0.56 * grain) * (1.0 - 0.6 * crack), nearG);
		float patch_ = step(0.72, vnoise(floor(vW.xz / vec2(3.5, 2.2)) * 1.7)) * rd;
		alb *= 1.0 - 0.28 * patch_ * nearG;
		fineTilt = (vec2(vnoise(vW.xz * 7.0 + 3.0), vnoise(vW.xz * 7.0 + 17.0)) - 0.5) * 0.09 * nearG;
	}
	float nr = 1.0 - smoothstep(0.15, 0.6, max(ax, az));
	alb *= 1.0 - 0.25 * walk * nr * step(0.94, fract(max(dx, dz) / 1.5));
	float cl = (1.0 - smoothstep(0.06, 0.06 + az, abs(dz - 0.2))) * roadZ * (1.0 - roadX) + (1.0 - smoothstep(0.06, 0.06 + ax, abs(dx - 0.2))) * roadX * (1.0 - roadZ);
	alb = mix(alb, vec3(0.42, 0.30, 0.05), clamp(cl, 0.0, 1.0) * 0.7 * (0.5 + 0.5 * n2));
	float lane = (1.0 - smoothstep(0.07, 0.07 + az, abs(dz - 3.3))) * step(0.5, fract(x / 9.0)) * step(8.0, hz) * roadZ * (1.0 - roadX);
	alb = mix(alb, vec3(0.5), lane * 0.6);
	float kerb = (1.0 - smoothstep(0.0, 0.25 + az, abs(dz - hz))) * (1.0 - roadX) + (1.0 - smoothstep(0.0, 0.25 + ax, abs(dx - hx))) * (1.0 - roadZ);
	alb = mix(alb, vec3(0.2, 0.195, 0.185), clamp(kerb, 0.0, 1.0) * 0.6);

	// pools of light under the street lamps (same positions as the lamp points)
	float lxa = floor((x - 27.0) / 30.0 + 0.5) * 30.0 + 27.0, lxb = floor((x - 12.0) / 30.0 + 0.5) * 30.0 + 12.0;
	float lza = floor((z - 1.0) / 30.0 + 0.5) * 30.0 + 1.0, lzb = floor((z - 16.0) / 30.0 + 0.5) * 30.0 + 16.0;
	float pe = lampPool(vec2(x, z), vec2(lxa, cz - hz + 0.4)) * step(9.0, abs(lxa - floor(lxa / grid.x + 0.5) * grid.x))
		+ lampPool(vec2(x, z), vec2(lxb, cz + hz - 0.4)) * step(9.0, abs(lxb - floor(lxb / grid.x + 0.5) * grid.x));
	float pn = lampPool(vec2(x, z), vec2(cx - 5.6, lza)) * step(12.0, abs(lza - floor(lza / grid.y + 0.5) * grid.y))
		+ lampPool(vec2(x, z), vec2(cx + 5.6, lzb)) * step(12.0, abs(lzb - floor(lzb / grid.y + 0.5) * grid.y));
	vec3 lamp = vec3(1.0, 0.64, 0.30) * pe * 1.5 + vec3(1.0, 0.76, 0.5) * pn * 1.5;
	float spill = (1.0 - smoothstep(0.0, 7.0, abs(dz - wz))) + (1.0 - smoothstep(0.0, 7.0, abs(dx - wx)));
	lamp += vec3(1.0, 0.74, 0.46) * 0.22 * clamp(spill, 0.0, 1.0) * (0.4 + 0.6 * vnoise(vW.xz * 0.07));

	// wet: water film everywhere, standing water where the noise is high
	float puddle = smoothstep(0.52, 0.7, n3 * 0.6 + n * 0.4);
	vec2 tilt = vec2(n2 - 0.5, vnoise(vW.xz * 0.8 + 31.0) - 0.5) * 0.05 + fineTilt;
	vec3 Nn = normalize(vec3(tilt.x * (1.0 - puddle), 1.0, tilt.y * (1.0 - puddle)));
	ALBEDO = alb;
	EMISSION = alb * lamp + lamp * 0.05 * mix(0.6, 2.0, puddle) * wetness * 0.0;   // (lamp light lands on the surface; the glare smear is the lamp points' job)
	ROUGHNESS = mix(mix(0.55, 0.25, wetness), 0.05, puddle * wetness);
	SPECULAR = 0.5; METALLIC = 0.0;
	NORMAL = normalize(mat3(VIEW_MATRIX) * Nn);
	}
}
