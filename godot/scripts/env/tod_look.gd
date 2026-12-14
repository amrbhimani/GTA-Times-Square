class_name TodLook
extends RefCounted
## Godot-side look per time-of-day preset: the settings the JS renderer had no counterpart for (procedural night sky, AgX
## contrast, height fog, screen light spill, street-light white point, the lead's fill light). TodData is generated from the JS
## presets and must not be edited by hand, so these live here and TimeOfDay merges them in as preset["look"].
##
## Every value below is an ART-DIRECTION CHOICE (render overhaul, 2026-12-08), tuned by eye on the fixed views of
## tools/look_shots.gd (godot/shots/render_overhaul/). Units: colours are linear scene radiance unless noted; exposure and
## contrast are multipliers on the preset's own values.

const LOOKS := {
	"night": {
		# procedural light-polluted sky (sky_tod.gdshader night_sky)
		"night_mix": 1.0,
		"night_zenith": Color(0.008, 0.012, 0.034),
		"night_glow": Color(0.052, 0.067, 0.125),
		"cloud_lit": Color(0.24, 0.28, 0.38),
		"cloud_cover": 0.5,
		# the additive light-pollution dome (shaders/custom/sky_glow.gdshader) under the procedural sky
		"sky_glow_k": 0.5,
		"star_k": 1.0,
		"moon_k": 1.0,
		"night_env": 0.55,
		# tone: AgX contrast (Godot default 1.25), exposure multiplier on preset.post.exposure
		"agx_contrast": 1.45,
		# share of the SSAO that also darkens direct light (Environment.ssao_light_affect)
		"ssao_light": 0.4,
		# sky / city ambient (Environment.ambient_light_energy): lower than the JS so the lamp pools and the screen colours
		# carry the picture instead of a flat fill
		"ambient_k": 0.6,
		# streets after rain: match the browser wetness in src/data/tod.js
		"wetness": 0.76,
		"exposure_k": 1.08,
		# white balance on the graded picture (display-linear RGB gains): a camera balanced for the warm LED street lights,
		# so the asphalt reads neutral and the coloured screens carry the colour
		"wb": Color(0.90, 1.0, 1.13),
		# height fog: a denser layer of haze in the street canyon (Environment.fog_height / fog_height_density)
		"fog_height": 18.0,
		"fog_height_density": 0.012,
		"fog_aerial": 0.35,
		# street lights (cat "street"): blend from the exported 3000 K colour toward this white (0 = exported colour)
		"street_white": Color(1.0, 0.90, 0.81),
		"street_white_k": 0.84,
		"street_gain": 0.62,
		"bloom_gain": 1.15,
		# billboard screen light spill (ScreenLights): gain on the spill lights
		"screen_spill": 1.18,
		# the lead's fill / rim light (LeadLight): energy
		"lead_fill": 1.65,
		"lead_rim": 4.5,
	},
	"sunset": {
		"night_mix": 0.0,
		"wetness": 0.33,
		"agx_contrast": 1.39,
		"ssao_light": 0.2,
		"ambient_k": 0.95,
		"exposure_k": 1.0,
		"wb": Color(1.0, 0.99, 1.0),
		"fog_height": 12.0,
		"fog_height_density": 0.006,
		"fog_aerial": 0.25,
		"street_white": Color(1.0, 0.8, 0.62),
		"street_white_k": 0.4,
		"screen_spill": 0.3,
		"lead_fill": 0.35,
		"lead_rim": 0.6,
	},
	"midday": {
		"night_mix": 0.0,
		"agx_contrast": 1.43,
		"ssao_light": 0.12,
		# less sky fill against the sun: shadows read as shadows (the JS look was flat and hazy at noon)
		"ambient_k": 0.69,
		"exposure_k": 0.94,
		"wb": Color(1.0, 1.0, 1.0),
		"fog_height": 0.0,
		"fog_height_density": 0.0,
		"fog_aerial": 0.6,
		"street_white": Color(1.0, 0.8, 0.62),
		"street_white_k": 0.0,
		"screen_spill": 0.0,
		"lead_fill": 0.0,
		"lead_rim": 0.0,
	},
}

## The look for preset `name` (empty when there is none: TimeOfDay then keeps the plain JS look).
static func for_preset(name: String) -> Dictionary:
	return LOOKS.get(name, {})
