shader_type spatial;
// Port of billboard_feature (billboards/index.js): the one screen the game draws on (its own canvas), as the same LED wall.
// Vertex data: UV = uv, CUSTOM0 = aLed.
render_mode unshaded, cull_back;

#include "res://shaders/custom/led.gdshaderinc"

uniform sampler2D map : source_color, filter_linear_mipmap_anisotropic, repeat_disable;
uniform float screen_k = 2.7;          // k x 1.05
uniform vec3 wash = vec3(0.0025);
uniform float pitch = 0.02;
uniform float sat = 1.0;

varying flat vec4 vLed;
varying vec3 vView;

void vertex() {
	vLed = CUSTOM0;
	vView = INV_VIEW_MATRIX[3].xyz - (MODEL_MATRIX * vec4(VERTEX, 1.0)).xyz;
}

void fragment() {
	vec3 c = texture(map, vec2(UV.x, 1.0 - UV.y)).rgb;
	c = led_wall(c, UV, vLed, vView, 0.37, pitch, sat, wash);
	ALBEDO = c * screen_k;
}
