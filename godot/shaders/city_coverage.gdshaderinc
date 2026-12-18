// Both silhouettes use the same stable pixel threshold. Values [0,1] cover
// detail, [1,2] the complementary proxy. At 1 the ordinary material is unchanged.
instance uniform float city_coverage = 1.0;
bool city_hidden(vec2 pixel) {
	if (city_coverage == 1.0) return false;
	float h = fract(52.9829189 * fract(dot(floor(pixel), vec2(0.06711056, 0.00583715))));
	return city_coverage < 1.0 ? h >= city_coverage : h < city_coverage - 1.0;
}
