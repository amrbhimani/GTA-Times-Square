shader_type spatial;
// Port of car_carbon (materials.js carbonMat): carbon fibre under gloss lacquer, the weave mapped triplanar in object space.
render_mode cull_back;

uniform sampler2D weave : source_color, filter_linear_mipmap_anisotropic, repeat_enable;
uniform vec3 tint = vec3(0.1);        // colour 0x5a5a5a linear
varying vec3 vCP;
varying vec3 vCN;
void vertex() { vCP = VERTEX * 28.0; vCN = abs(NORMAL); }
void fragment() {
	vec3 wq = pow(vCN, vec3(4.0)); wq /= (wq.x + wq.y + wq.z);
	vec3 cw = texture(weave, vCP.yz).rgb * wq.x + texture(weave, vCP.xz).rgb * wq.y + texture(weave, vCP.xy).rgb * wq.z;
	ALBEDO = cw * tint * COLOR.rgb;
	ROUGHNESS = 0.5; METALLIC = 0.0;
	CLEARCOAT = 0.6; CLEARCOAT_ROUGHNESS = 0.3;
}
