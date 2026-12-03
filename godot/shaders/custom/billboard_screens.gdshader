shader_type spatial;
// Port of billboard_screens (src/world/billboards/index.js + led.js): every screen on the buildings round the square. One unlit
// material whose colour is well above paper white (so bloom makes it glow and the wet road mirrors it), drawn from one atlas that
// the ad generator fills. Cycling adverts, scrolling tickers, pushes, wipes, digits and takeovers are done here from per-vertex data.
// Vertex data (PORT.md): UV = uv, UV2.x = screen gain, CUSTOM0 = aCell (atlas x, y, w, h; v up), CUSTOM1 = aAnim (scroll, frames, period,
// phase), CUSTOM2 = aFx (mode, speed, group, aspect), CUSTOM3 = aLed (width m, height m, normal.x, normal.z).
render_mode unshaded, cull_back;

#include "res://shaders/custom/common.gdshaderinc"
#include "res://shaders/custom/led.gdshaderinc"

global uniform float rf_time;
uniform sampler2D map : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform float screen_k = 2.58;         // screen white in scene units: led.js screenLevel k x glow.screens
uniform vec3 wash = vec3(0.0025);      // daylight on the black face / k
uniform float pitch = 0.02;
uniform float sat = 1.0;
uniform float dyn = 1.0;               // 0: animation off, every screen shows its first advert
uniform float bias = 1.0;
uniform float far_on = 1.0;
uniform float tick = 1.0;
uniform vec4 digits_cell = vec4(0.0);  // (the JS never set these either: its uniform lines sit inside a // comment)
uniform vec4 take_cell = vec4(0.0);
uniform vec3 kill = vec3(0.0);

varying flat vec4 vCell;
varying flat vec4 vAnim;
varying flat vec4 vFx;
varying flat vec4 vLed;
varying flat float vGain;
varying vec2 vLuv;
varying vec3 vView;
varying float vWz;

void vertex() {
	vCell = CUSTOM0; vAnim = CUSTOM1; vFx = CUSTOM2; vLed = CUSTOM3; vGain = UV2.x;
	vLuv = UV;
	vec3 wp = (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
	vView = INV_VIEW_MATRIX[3].xyz - wp;
	vWz = wp.z;
}

vec4 tex_cell(float frame, vec2 l, vec2 dx, vec2 dy) {
	vec2 a = vec2(vCell.x + (frame + clamp(l.x, 0.002, 0.998)) * vCell.z, vCell.y + clamp(l.y, 0.004, 0.996) * vCell.w);
	return textureGrad(map, vec2(a.x, 1.0 - a.y), vec2(dx.x, -dx.y), vec2(dy.x, -dy.y));
}

void fragment() {
	vec2 bbDx = dFdx(vLuv) * vCell.zw * bias, bbDy = dFdy(vLuv) * vCell.zw * bias;
	// A screen small on screen is a distant screen: prefilter a mip coarser so letters resolve to stable shapes, stop the push-in, and
	// make cuts a crossfade over the last quarter of the advert's time.
	float bbFoot0 = max(length(bbDx), length(bbDy)) * 4096.0 / bias, bbFar = far_on * smoothstep(0.7, 1.4, bbFoot0);
	bbDx *= 1.0 + bbFar; bbDy *= 1.0 + bbFar;
	vec4 bbC;
	if (dyn < 0.5) bbC = tex_cell(0.0, vLuv, bbDx, bbDy);                      // animation off: the first advert, still
	else {
		float bbT = rf_time, bbMode = vFx.x * float(kill.x < 0.5), bbSeed = fract(vAnim.w * 7.31 + 0.137);
		// which advert of the cycle is up, and how far through its time it is
		float bbFt = bbT / vAnim.z + vAnim.w * vAnim.y;
		float bbFi = floor(mod(bbFt, vAnim.y)), bbFn = mod(bbFi + 1.0, vAnim.y), bbFp = fract(bbFt);
		vec2 bbL = vLuv;
		if ((bbMode > 1.5 && bbMode < 2.5) || bbMode > 4.5) bbL = (bbL - 0.5) / (1.0 + 0.3 * bbFp * (1.0 - bbFar)) + 0.5 + vec2(bbSeed - 0.5, 0.0) * 0.16 * bbFp * (1.0 - bbFar);   // a slow push in that drifts sideways and snaps back at the cut
		// a slow pan across a picture framed a little tighter, and at the start of each of its turns the picture slides in over a block of its own edge colour
		float bbIn = 1.0;
		if (bbMode > 2.5 && bbMode < 3.5) { bbL = (bbL - 0.5) / 1.12 + 0.5 + vec2((bbFp - 0.5) * 0.09 * (bbSeed < 0.5 ? 1.0 : -1.0), 0.0); bbIn = mix(smoothstep(0.0, 0.09, bbFp), 1.0, bbFar); }
		if (bbMode > 0.5 && bbMode < 1.5) bbL.x = fract(bbL.x + bbT * vFx.y);                    // the picture runs sideways
		if (bbMode > 3.5 && bbMode < 4.5) bbL.y = fract(bbL.y + bbT * vFx.y);                    // or rolls
		if (vAnim.x != 0.0 && kill.y < 0.5) bbL.x = fract(bbL.x + bbT * vAnim.x);                // a ticker
		bbC = tex_cell(bbFi, bbL, bbDx, bbDy);
		// A ticker's dot-matrix text running past the pixel grid strobes once its dots are about a pixel apart: from there it fades to the same text standing still.
		if (vAnim.x != 0.0) { float bbFoot = max(length(bbDx), length(bbDy)) * 4096.0, bbW = tick * smoothstep(0.35, 0.7, bbFoot); if (bbW > 0.0) bbC = mix(bbC, tex_cell(bbFi, vLuv, bbDx, bbDy), bbW); }
		if (bbIn < 1.0) {
			float e = bbSeed < 0.5 ? vLuv.x : 1.0 - vLuv.x;                                          // the edge it comes in from
			if (e > bbIn) bbC = vec4(tex_cell(bbFi, vec2(bbSeed < 0.5 ? 0.004 : 0.996, 0.5), bbDx, bbDy).rgb * 0.3, 1.0);
		}
		if (vAnim.y > 1.5 && kill.z < 0.5) {
			// the cut to the next advert: a wipe over the last tenth of its time
			float w = smoothstep(0.9, 1.0, bbFp);
			float along = bbSeed < 0.33 ? vLuv.x : bbSeed < 0.66 ? 1.0 - vLuv.y : (vLuv.x + vLuv.y) * 0.5;
			float cf = smoothstep(0.75, 1.0, bbFp);
			if (w > 0.0 || (bbFar > 0.0 && cf > 0.0)) { vec4 bbN = tex_cell(bbFn, vLuv, bbDx, bbDy); bbC = mix(mix(bbN, bbC, smoothstep(w * 1.02 - 0.02, w * 1.02, along)), mix(bbC, bbN, cf), bbFar); }
		}
		if (bbMode > 4.5) {                                                                        // digits: a clock, or ten minutes counting down
			vec2 q = (vLuv - vec2(0.08, 0.29)) / vec2(0.84, 0.44);
			if (q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 1.0) {
				float secs = bbMode < 5.5 ? 70920.0 + bbT : 599.0 - mod(bbT + bbSeed * 600.0, 600.0);
				float slot = floor(q.x * 8.0), fxx = fract(q.x * 8.0);
				float v = slot < 2.0 ? mod(floor(secs / 3600.0), 24.0) : slot < 5.0 ? floor(mod(secs, 3600.0) / 60.0) : floor(mod(secs, 60.0));
				float pos = slot < 2.0 ? slot : slot < 5.0 ? slot - 3.0 : slot - 6.0;
				float g = pos < 0.5 ? floor(v / 10.0) : mod(v, 10.0);
				bool colon = abs(slot - 2.0) < 0.5 || abs(slot - 5.0) < 0.5; if (colon) g = 10.0;
				float d = texture(map, vec2(digits_cell.x + (g + clamp(fxx, 0.03, 0.97)) / 11.0 * digits_cell.z, 1.0 - (digits_cell.y + clamp(q.y, 0.03, 0.97) * digits_cell.w))).r;
				if (colon) d *= step(0.5, fract(bbT));
				bbC.rgb = mix(bbC.rgb * 0.12, vec3(1.0, 0.94, 0.82), d);
			}
		}
		if (vFx.z > 0.5) {                                                                         // a takeover: every screen of the group, the same picture
			// rare and short: every four minutes (the two groups two minutes apart), five seconds, wiped on and off left to right
			float k = mod(bbT + 60.0 + (vFx.z > 1.5 ? 120.0 : 0.0), 240.0);
			if (k < 6.0) {
				float a = max(vFx.w, 0.05), art = step(240.0, mod(bbT + 60.0 + (vFx.z > 1.5 ? 120.0 : 0.0), 480.0));
				vec2 q = (vLuv - 0.5) * vec2(max(a / 2.0, 1.0), max(2.0 / a, 1.0)) + 0.5;
				bool inside = q.x > 0.0 && q.x < 1.0 && q.y > 0.0 && q.y < 1.0;
				vec2 tq = inside ? q : vec2(0.004, 0.5);
				vec3 tk = texture(map, vec2(take_cell.x + (art + clamp(tq.x, 0.004, 0.996)) * take_cell.z, 1.0 - (take_cell.y + clamp(tq.y, 0.006, 0.994) * take_cell.w))).rgb;
				float dl = (vWz + 200.0) * 0.004, ain = clamp((k - dl) / 0.6, 0.0, 1.0), aout = clamp((k - 5.0 - dl) / 0.6, 0.0, 1.0);
				if (vLuv.x < ain && vLuv.x >= aout) bbC.rgb = tk;
			}
		}
	}
	vec3 c = led_wall(bbC.rgb, vLuv, vLed, vView, vAnim.w, pitch, sat, wash);
	ALBEDO = c * screen_k * vGain;
}
