shader_type spatial;
render_mode cull_back, diffuse_lambert, specular_schlick_ggx;
// Painted NPC atlases. Use value variation for response of the rough fabric and
// a broad secondary lobe to pick up street lamps on turning shoulders.
// The Blender-painted atlases are filtered as the consoles of the time filtered them: bilinear with mipmaps (crisp = 0);
// `crisp` = 1 draws each texel as a square with a one-pixel soft edge (the code-built atlases of the JS).
#include "res://shaders/characters/ch_common.gdshaderinc"

uniform sampler2D atlas : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform float tex_size = 256.0;
uniform float crisp = 0.0;
uniform float spec = 0.34;
uniform float sat = 0.5;
uniform vec3 ch_fill = vec3(0.0);   // the screens' fill colour, already scaled by FILL * k (set by GameCharacter.set_fill)
uniform float knee = 0.35;
uniform float knee_max = 0.8;

varying vec3 v_world_n;

void vertex() {
	v_world_n = normalize((MODEL_MATRIX * vec4(NORMAL, 0.0)).xyz);
}

void fragment() {
	vec4 c;
	if (crisp > 0.5) {
		vec2 rtS = vec2(tex_size);
		vec2 rtP = UV * rtS;
		vec2 rtW = max(fwidth(rtP), vec2(1e-4));
		vec2 rtI = floor(rtP - 0.5);
		vec2 rtF = rtP - 0.5 - rtI;
		vec2 rtE = clamp((rtF - 0.5) / rtW + 0.5, 0.0, 1.0);
		vec2 rtUv = (rtI + 0.5 + rtE) / rtS;
		rtUv = mix(rtUv, UV, smoothstep(0.6, 1.1, max(rtW.x, rtW.y)));
		c = textureGrad(atlas, rtUv, dFdx(UV), dFdy(UV));
	} else {
		c = texture(atlas, UV);
	}
	ALBEDO = c.rgb;
	float value = dot(c.rgb, vec3(0.2126, 0.7152, 0.0722));
	ROUGHNESS = mix(0.62, 0.83, smoothstep(0.04, 0.52, value));
	METALLIC = 0.0;
	SPECULAR = spec;
	EMISSION += ch_fill_light(ch_fill, normalize(v_world_n)) * ALBEDO;
}

void light() {
	float nl = max((dot(NORMAL, LIGHT) + 0.095) / 1.095, 0.0);
	// coloured light tints people only half as much as it would a wall: under neon a painted face and jacket keep their
	// own colours and stay readable; the light's brightness is kept
	vec3 dl = ch_desat(ATTENUATION * LIGHT_COLOR / PI * nl, sat);
	// soft ceiling on the lit result (the knee is on the diffuse light times the albedo, as in the JS)
	vec3 lit = dl * ALBEDO;
	float m = max(lit.r, max(lit.g, lit.b));
	if (m > knee) {
		float span = knee_max - knee;
		float k = (knee + span * (1.0 - exp(-(m - knee) / span))) / m;
		dl *= k;
	}
	DIFFUSE_LIGHT += dl;
	vec3 lobe = ch_spec_ggx(NORMAL, LIGHT, VIEW, ROUGHNESS, vec3(0.018));
	lobe += ch_sheen(NORMAL, LIGHT, VIEW, 0.8, vec3(0.072, 0.078, 0.09));
	SPECULAR_LIGHT += ch_knee(lobe * ATTENUATION * LIGHT_COLOR * SPECULAR_AMOUNT, 0.2, 0.45);
}
