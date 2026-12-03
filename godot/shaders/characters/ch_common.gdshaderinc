// Shared by the character shaders (ports of the uChFill / uHeroSat / soft-knee blocks of src/characters/retro/mat.js and
// hero_mat.js): the screens' night fill, coloured light tinting a person only part of the way, a soft ceiling on the
// diffuse light so a white tank top under twenty lamps does not bloom.

// luma-preserving desaturation of a light's colour: sat 1 = unchanged, 0 = grey
vec3 ch_desat(vec3 c, float sat) {
	return mix(vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), c, sat);
}

// soft knee: values above `knee` are compressed toward `maxv`
vec3 ch_knee(vec3 c, float knee, float maxv) {
	float m = max(c.r, max(c.g, c.b));
	if (m > knee) {
		float span = maxv - knee;
		float k = (knee + span * (1.0 - exp(-(m - knee) / span))) / m;
		return c * k;
	}
	return c;
}

// the glow of the city's screens as a fill on the people (world normal n)
vec3 ch_fill_light(vec3 fill, vec3 n) {
	return fill * (0.42 + 0.58 * clamp(0.5 + 0.5 * n.y, 0.0, 1.0)) * (vec3(1.0) + 0.22 * n.x * vec3(1.0, -0.15, -1.0));
}

// Direct specular of one light for the hero shaders. A custom light() replaces Godot's built-in lighting, specular
// included, so the shaders that define one add this to SPECULAR_LIGHT themselves. GGX distribution, height-correlated
// Smith visibility and Schlick Fresnel: the BRDF three.js's MeshPhysicalMaterial uses, so the port keeps the web
// build's highlights. Multiply by ATTENUATION * LIGHT_COLOR * SPECULAR_AMOUNT (LIGHT_COLOR already carries the PI that
// the diffuse term divides out). f0 follows three.js: 0.04 * specularIntensity for a dielectric.
vec3 ch_spec_ggx(vec3 n, vec3 l, vec3 v, float rough, vec3 f0) {
	vec3 h = normalize(l + v);
	float nl = max(dot(n, l), 0.0);
	float nv = max(dot(n, v), 1e-4);
	float nh = max(dot(n, h), 0.0);
	float vh = max(dot(v, h), 0.0);
	float a = max(rough * rough, 0.002);
	float a2 = a * a;
	float dd = nh * nh * (a2 - 1.0) + 1.0;
	float d = a2 / (PI * dd * dd);
	float vis = 0.5 / max(nl * sqrt(nv * nv * (1.0 - a2) + a2) + nv * sqrt(nl * nl * (1.0 - a2) + a2), 1e-5);
	vec3 f = f0 + (vec3(1.0) - f0) * pow(1.0 - vh, 5.0);
	return f * (d * vis * nl);
}

// Cloth sheen of one light (three.js sheen: Charlie distribution, Neubelt visibility). Same multiplier as ch_spec_ggx.
vec3 ch_sheen(vec3 n, vec3 l, vec3 v, float sheen_rough, vec3 sheen_col) {
	vec3 h = normalize(l + v);
	float nl = max(dot(n, l), 0.0);
	float nv = max(dot(n, v), 1e-4);
	float nh = max(dot(n, h), 0.0);
	float r = max(sheen_rough, 0.07);
	float inv = 1.0 / r;
	float sin2 = max(1.0 - nh * nh, 0.0078125);
	float d = (2.0 + inv) * pow(sin2, inv * 0.5) / (2.0 * PI);
	float vis = 1.0 / (4.0 * (nl + nv - nl * nv));
	return sheen_col * (d * vis * nl);
}

// soft ceiling of the web build's specular (hero_mat.js SPEC_KNEE 0.55, SPEC_MAX 1.4)
const float CH_SPEC_KNEE = 0.55;
const float CH_SPEC_MAX = 1.4;

// perturbed normal from a tangent-space normal map using screen-space derivatives (the glb carries no tangents)
vec3 ch_perturb(vec3 n, vec3 view_pos, vec2 uv, vec3 map_n, float strength) {
	vec3 dp1 = dFdx(view_pos);
	vec3 dp2 = dFdy(view_pos);
	vec2 duv1 = dFdx(uv);
	vec2 duv2 = dFdy(uv);
	vec3 dp2perp = cross(dp2, n);
	vec3 dp1perp = cross(n, dp1);
	vec3 t = dp2perp * duv1.x + dp1perp * duv2.x;
	vec3 bt = dp2perp * duv1.y + dp1perp * duv2.y;
	float invmax = inversesqrt(max(dot(t, t), dot(bt, bt)) + 1e-12);
	t *= invmax;
	bt *= invmax;
	vec3 m = vec3(map_n.xy * strength, map_n.z);
	return normalize(t * m.x + bt * m.y + n * m.z);
}
