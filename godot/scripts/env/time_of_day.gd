class_name TimeOfDay
extends Node
## Time of day: port of src/core/tod.js (apply / cycle presets), src/data/tod.js (the presets, see TodData), src/core/sky.js
## (sky dome, sun placed from the HDRI) and the look of src/render/index.js + post.js + atmosphere.js + shadows.js.
##
## Add one TimeOfDay node to a scene. It creates (unless you give it your own) a DirectionalLight3D "Sun", a WorldEnvironment
## and a PostFX layer, and applies a preset to all of them:
##   sky      TimeOfDay owns a sky shader (res://shaders/sky_tod.gdshader): the HDRI, turned so its sun sits at the preset's
##            sun azimuth, doubles as background and as the radiance map (street environment) for ambient light + reflections
##   sun      DirectionalLight3D, 4-split PSSM shadows (Godot built-in, replaces the hand-made cascades of shadows.js)
##   fog      Environment exponential fog (density from the preset, colour from the HDRI's horizon, like atmosphere.js)
##   exposure Environment.tonemap_exposure = preset.post.exposure x 0.32 (the composite pre-exposes by 0.32), AgX tone map
##   bloom    Environment glow, thresholds and weights from post.js; SSAO and SSR built in
##   grade    PostFX (vignette, grain, black / pivot / contrast / saturation / tone tint)
##   wetness  MaterialLibrary.set_wetness (shader global rf_wetness); fixture glow -> MaterialLibrary.set_fixture_gain
##
## UNITS. three.js lights are physical: a DirectionalLight of intensity I gives irradiance I, a Lambert surface returns
## albedo * I / PI. Godot (non-physical light units) returns albedo * E for energy E. So for every light Godot energy =
## three intensity / PI (sun: I / PI; point / spot candela: cd / PI with decay 2). Emissive materials and the sky are
## radiance in both engines and carry over unchanged; the 0.32 pre-exposure then makes both land on the same tone curve.

## Emitted after a preset has been applied (also the first time). `preset` is the merged data (see TodData).
signal changed(name: String, preset: Dictionary)

## Which level's look to use: "times_square" (default), "downtown", "times_square_overcast" or "base".
@export var level_id: String = "times_square"
@export var start_preset: String = ""
## Use these instead of creating own ones.
@export var sun: DirectionalLight3D
@export var world_environment: WorldEnvironment
@export var create_post_fx: bool = true
@export var shadow_max_distance: float = 450.0

const PRE_EXPOSURE := 0.32
const BLOOM_W := [0.46, 0.30, 0.16, 0.08]    # post.js BLOOM_W: weight of the four blur levels

var current: String = ""
var preset: Dictionary = {}
var order: Array = TodData.ORDER.duplicate()
var env: Environment
var post: PostFX
var screen_lights: ScreenLights
var lead_light: LeadLight
var rain_fx: RainFx
var sun_dir: Vector3 = Vector3(0, 1, 0)       # unit vector toward the sun
var wetness_override: float = -1.0            # >= 0: rain / weather decides wetness instead of the preset

var _table: Dictionary
var _hdri: Dictionary = {}                    # path -> {img, tex, u, v, elevation}
var _time: float = 0.0

func _ready() -> void:
	add_to_group("time_of_day")
	_table = TodData.TABLES.get(level_id, TodData.TABLES["base"])
	_setup_nodes()
	var name := start_preset if start_preset != "" else TodData.DEFAULT
	if TodData.ALIAS.has(name):
		name = TodData.ALIAS[name]["tod"]
	set_preset(name)
	screen_lights.setup(self)
	lead_light.setup(self, screen_lights)
	set_quality(Graphics.startup())

func _process(dt: float) -> void:
	_time += dt
	RenderingServer.global_shader_parameter_set("rf_time", _time)

# ---------------------------------------------------------------------------------------------------------
# public API (G.tod)
# ---------------------------------------------------------------------------------------------------------

## The shader clock rf_time (seconds): the billboard adverts cycle on it.
func clock() -> float:
	return _time

## Switch preset by name ("night", "sunset", "midday"; aliases "dusk" -> night, "day" -> midday). Returns false if unknown.
func set_preset(name: String) -> bool:
	if TodData.ALIAS.has(name):
		name = TodData.ALIAS[name]["tod"]
	if not _table.has(name):
		push_warning("[tod] unknown preset '%s'" % name)
		return false
	current = name
	preset = (_table[name] as Dictionary).duplicate(true)
	preset["look"] = TodLook.for_preset(name).duplicate(true)
	_apply()
	changed.emit(current, preset)
	return true

## Cycle to the next / previous preset of `order` (night -> sunset -> midday).
func next() -> bool:
	return set_preset(order[(order.find(current) + 1) % order.size()])

func prev() -> bool:
	return set_preset(order[(order.find(current) + order.size() - 1) % order.size()])

## preset.glow[key] (fixtures, windows, windowsOn, signs, neon, interiors, spill, shopGlass, props, skyline, skylineLamps,
## skylineCars, screens): how strongly that class of lit surface glows. Default 1 when the preset does not list it.
func glow(key: String) -> float:
	return float((preset.get("glow", {}) as Dictionary).get(key, 1.0))

## preset.lights[cat] (street, buildings, props, vehicle, billboards): gain on that category of artificial light.
func light_gain(cat: String) -> float:
	return float((preset.get("lights", {}) as Dictionary).get(cat, 1.0))

func headlights_on() -> bool:
	return bool(preset.get("headlights", false))

## preset.look[key] (TodLook: the Godot-side additions), or `def` when the preset has none.
func look(key: String, def: Variant = 0.0) -> Variant:
	return (preset.get("look", {}) as Dictionary).get(key, def)

## Ground mist, steam and drizzle in the air (0..1).
func mist() -> float:
	return float(preset.get("mist", 0.0))

## How strongly upper-floor window glass mirrors the sky.
func glass_sky() -> float:
	return float(preset.get("glassSky", 1.0))

## Wetness the weather wants (>= 0), or -1 to follow the preset again.
func set_wetness_override(v: float) -> void:
	wetness_override = v
	MaterialLibrary.set_wetness(v if v >= 0.0 else _preset_wetness())

## The dry-weather wetness: the look's override (TodLook "wetness") or the JS preset's.
func _preset_wetness() -> float:
	return float(look("wetness", preset.get("wetness", 0.85)))

## Set the cycle order (level.tod.order), e.g. ["night", "sunset", "midday"].
func set_order(o: Array) -> void:
	order = o.filter(func(n): return _table.has(n))

## Graphics preset switches (Graphics.PRESETS): the paid effects on or off. They hold across time-of-day changes.
func set_quality(q: Dictionary) -> void:
	env.ssr_enabled = bool(q.get("ssr", true))
	env.ssao_enabled = bool(q.get("ssao", true))
	env.ssil_enabled = bool(q.get("ssil", false))
	env.volumetric_fog_enabled = bool(q.get("volumetric", false))
	sun.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_4_SPLITS if int(q.get("shadow_cascades", 4)) >= 4 else DirectionalLight3D.SHADOW_PARALLEL_2_SPLITS
	screen_lights.pool_size = int(q.get("screen_lights", 12))
	screen_lights.enabled = screen_lights.pool_size > 0
	screen_lights.reflect_signs = env.ssr_enabled
	screen_lights.mirror_height = 640 if q.get("native", false) else 360
	env.ssr_max_steps = 144 if q.get("native", false) else 96
	env.ssil_radius = 2.6
	env.ssil_intensity = 0.65
	lead_light.enabled = bool(q.get("lead_light", true))
	rain_fx.enabled = bool(q.get("rain", true))

## Adjust one Environment / PostFX knob of the current look without a preset change (debug / tuning).
func apply_post(k: Dictionary) -> void:
	if post:
		post.set_look(k)

# ---------------------------------------------------------------------------------------------------------
# setup
# ---------------------------------------------------------------------------------------------------------

func _setup_nodes() -> void:
	if sun == null:
		sun = DirectionalLight3D.new()
		sun.name = "Sun"
		add_child(sun)
	if world_environment == null:
		world_environment = WorldEnvironment.new()
		world_environment.name = "WorldEnvironment"
		add_child(world_environment)
	env = world_environment.environment
	if env == null:
		env = Environment.new()
		world_environment.environment = env
	# Sun shadows: Godot's parallel-split cascades stand in for createCascades (shadows.js: radii 9, 27, 80, 250, up to 620 m up-sun).
	sun.shadow_enabled = true
	sun.directional_shadow_mode = DirectionalLight3D.SHADOW_PARALLEL_4_SPLITS
	sun.directional_shadow_split_1 = 0.04
	sun.directional_shadow_split_2 = 0.12
	sun.directional_shadow_split_3 = 0.35
	sun.directional_shadow_max_distance = shadow_max_distance
	sun.directional_shadow_blend_splits = true
	sun.directional_shadow_fade_start = 0.9
	sun.shadow_normal_bias = 1.2
	sun.shadow_bias = 0.04
	sun.shadow_blur = 1.0
	sun.light_angular_distance = 0.25            # the sun disc: softens shadow edges with distance from the caster
	# Lighting model of the environment (fixed across presets)
	env.background_mode = Environment.BG_SKY
	env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY
	env.ambient_light_sky_contribution = 1.0
	env.ambient_light_energy = 1.0
	env.reflected_light_source = Environment.REFLECTION_SOURCE_SKY
	env.tonemap_mode = Environment.TONE_MAPPER_AGX
	# SSAO: stands in for post.js's aoMat
	env.ssao_enabled = true
	# (render overhaul: a little tighter and stronger, so feet, wheels and kerbs sit on the ground; at night most light is
	# direct, so the look's "ssao_light" lets the AO darken direct light too)
	env.ssao_radius = 1.2
	env.ssao_intensity = 2.8
	env.ssao_power = 1.7
	env.ssao_detail = 0.8
	env.ssao_light_affect = 0.0
	# SSR replaces the planar mirror (render/planar.js, RF_PLANAR) on wet roads: the shader keeps roughness low where it is wet,
	# SSR reflects what is on screen, the sky radiance cubemap fills in the rest.
	env.ssr_enabled = true
	env.ssr_max_steps = 96
	env.ssr_fade_in = 0.12
	env.ssr_fade_out = 2.0
	env.ssr_depth_tolerance = 0.35
	# Bloom: weights of post.js's four-level blur
	env.glow_enabled = true
	env.glow_blend_mode = Environment.GLOW_BLEND_MODE_ADDITIVE
	env.glow_bloom = 0.0
	env.glow_hdr_scale = 1.0
	env.glow_hdr_luminance_cap = 8.0            # (render overhaul: 12 made car lamps and lamp heads bloom into blobs)
	for i in 7:
		env.set_glow_level(i, BLOOM_W[i] if i < BLOOM_W.size() else 0.0)
	env.fog_enabled = true
	env.fog_mode = Environment.FOG_MODE_EXPONENTIAL
	env.fog_sky_affect = 0.0                      # the dome carries its own horizon haze
	if create_post_fx and post == null:
		post = PostFX.new()
		add_child(post)
	screen_lights = ScreenLights.new()
	add_child(screen_lights)
	lead_light = LeadLight.new()
	add_child(lead_light)
	rain_fx = RainFx.new()
	add_child(rain_fx)

# ---------------------------------------------------------------------------------------------------------
# apply a preset
# ---------------------------------------------------------------------------------------------------------

func _apply() -> void:
	var p := preset
	var sk: Dictionary = p["sky"]
	var po: Dictionary = p["post"]
	var fogp: Dictionary = p["fog"]
	var sp: Dictionary = p["sun"]
	var e := _load_hdri(sk["hdr"])

	# -- sun: direction given outright, or a bearing with the elevation the sky image's own sun has (clamped to the preset)
	if sp.has("dir"):
		var d: Array = sp["dir"]
		sun_dir = Vector3(d[0], d[1], d[2]).normalized()
	else:
		var el := clampf(e["elevation"], float(sp.get("minElevation", 0.05)), float(sp.get("maxElevation", 1.5)))
		var az := float(sp["azimuth"])
		sun_dir = Vector3(cos(az) * cos(el), sin(el), sin(az) * cos(el))
	var sun_az := atan2(sun_dir.z, sun_dir.x)
	var rot: float = sun_az - (float(e["u"]) - 0.5) * TAU        # sky.js use(): image turned so its sun lands at sun_az

	var warm_raw := _sky_patch(e, sun_az, rot)
	var cool_raw := _sky_patch(e, sun_az + PI, rot)
	var gain := float(sk["gain"])

	# -- sky material (one new Sky per preset: the radiance map is rebuilt from the new parameters)
	var m := ShaderMaterial.new()
	m.shader = preload("res://shaders/sky_tod.gdshader")
	m.set_shader_parameter("tPano", e["tex"])
	m.set_shader_parameter("rot", rot)
	m.set_shader_parameter("gain", gain)
	m.set_shader_parameter("sat", float(sk.get("sat", 1.0)))
	m.set_shader_parameter("con", float(sk.get("contrast", 1.0)))
	m.set_shader_parameter("horizon_col", _v3(cool_raw * float(sk["horizon"])))
	m.set_shader_parameter("env_k", float(sk["env"]))
	m.set_shader_parameter("city_col", _v3(cool_raw * float(sk["envCity"]) + warm_raw * float(sk["envCityWarm"])))
	m.set_shader_parameter("ground_col", _v3(cool_raw * float(sk["envGround"]) + warm_raw * float(sk.get("envGroundWarm", 0.0))))
	m.set_shader_parameter("env_floor", float(sk["envFloor"]))
	m.set_shader_parameter("sun_clamp", float(sk["sunClamp"]))
	var night := float(look("night_mix", 0.0))
	m.set_shader_parameter("night_mix", night)
	if night > 0.0:
		for k in ["night_zenith", "night_glow", "cloud_lit"]:
			m.set_shader_parameter(k, _v3(look(k, Color.BLACK)))
		for k in ["cloud_cover", "star_k", "moon_k", "night_env"]:
			m.set_shader_parameter(k, float(look(k, 0.0)))
		m.set_shader_parameter("moon_dir", sun_dir)        # the night preset's "sun" is the moon
	var sky := Sky.new()
	sky.sky_material = m
	sky.radiance_size = Sky.RADIANCE_SIZE_512
	env.sky = sky

	# -- sun light. sun.intensity (three units) / PI = Godot energy.
	var cv := int(sp["color"])
	sun.light_color = Color8((cv >> 16) & 255, (cv >> 8) & 255, cv & 255)
	sun.light_energy = float(sp["intensity"]) / PI
	sun.transform = Transform3D(Basis.looking_at(-sun_dir, Vector3.UP if absf(sun_dir.y) < 0.99 else Vector3.FORWARD), Vector3.ZERO)

	# -- haze: colour from the sky patch above the horizon (cool away from the sun, warm toward it), like atmosphere.js
	var cool := cool_raw * gain * float(fogp["cool"])
	var warm := warm_raw * gain * float(fogp["warm"])
	var fmax := maxf(cool.r, maxf(cool.g, maxf(cool.b, 1e-4)))
	env.fog_light_color = Color(cool.r / fmax, cool.g / fmax, cool.b / fmax)
	env.fog_light_energy = fmax
	env.fog_density = float(fogp["density"])
	# warm in-scatter toward the sun: Godot tints fog toward the sun's colour near the sun direction, scaled by its energy
	env.fog_sun_scatter = clampf(warm.get_luminance() / maxf(sun.light_energy, 0.01) * 0.6, 0.0, 0.6) if p["sun"].get("intensity", 0) > 1.0 else 0.0

	env.ssao_light_affect = float(look("ssao_light", 0.0))
	env.ambient_light_energy = float(look("ambient_k", 1.0))
	env.fog_height = float(look("fog_height", 0.0))
	env.fog_height_density = float(look("fog_height_density", 0.0))
	env.fog_aerial_perspective = float(look("fog_aerial", 0.0))

	# -- exposure, tone map, bloom
	env.tonemap_agx_contrast = float(look("agx_contrast", 1.25))
	var expo := float(po["exposure"]) * float(look("exposure_k", 1.0))
	env.tonemap_exposure = expo * PRE_EXPOSURE
	env.glow_intensity = float(po["bloom"]) * float(look("bloom_gain", 1.0))
	# post.js thresholds the HDR scene colour before the exposure; Godot thresholds after it
	env.glow_hdr_threshold = float(po["bloomThresh"]) * expo * PRE_EXPOSURE
	if post:
		post.set_look(po)
		var wb: Color = look("wb", Color.WHITE)
		post.set_param("wb", Vector3(wb.r, wb.g, wb.b))

	# -- materials follow the hour
	MaterialLibrary.set_wetness(wetness_override if wetness_override >= 0.0 else _preset_wetness())
	MaterialLibrary.set_fixture_gain(glow("fixtures"))

# ---------------------------------------------------------------------------------------------------------
# sky image helpers
# ---------------------------------------------------------------------------------------------------------

func _v3(c: Color) -> Vector3:
	return Vector3(c.r, c.g, c.b)

## Loads an HDRI once: the texture for the shader, and the pixel data to measure the sun and the haze colour from.
func _load_hdri(path: String) -> Dictionary:
	if _hdri.has(path):
		return _hdri[path]
	var img := Image.load_from_file(ProjectSettings.globalize_path(path))
	if img == null or img.is_empty():
		push_error("[tod] cannot read sky image " + path)
		img = Image.create(8, 4, false, Image.FORMAT_RGBF)
		img.fill(Color(0.3, 0.3, 0.3))
	if img.get_format() != Image.FORMAT_RGBF:
		img.convert(Image.FORMAT_RGBF)
	var tex: Texture2D = load(path) if ResourceLoader.exists(path) else null
	if tex == null:
		tex = ImageTexture.create_from_image(img)
	var s := _brightest_uv(img)
	# row 0 is the zenith (HDR files are stored top-down), so v = 0.5 is the horizon
	var entry := {"img": img, "tex": tex, "u": s.x, "v": s.y, "elevation": (0.5 - s.y) * PI}
	_hdri[path] = entry
	return entry

## brightestUV in src/core/assets.js: where the sun is in the image. Centroid (circular mean in u) of the pixels brighter
## than half the maximum luminance.
func _brightest_uv(img: Image) -> Vector2:
	var w := img.get_width()
	var h := img.get_height()
	var data := img.get_data()
	var step := maxi(1, w / 512)
	var best := 0.0
	var y := 0
	while y < h:
		var x := 0
		while x < w:
			best = maxf(best, _lum(data, (y * w + x) * 12))
			x += step
		y += step
	var thresh := best * 0.5
	var cs := 0.0
	var sn := 0.0
	var sv := 0.0
	var sw := 0.0
	y = 0
	while y < h:
		var x := 0
		while x < w:
			var l := _lum(data, (y * w + x) * 12)
			if l >= thresh:
				var a := (float(x) + 0.5) / w * TAU
				cs += cos(a) * l
				sn += sin(a) * l
				sv += (float(y) + 0.5) / h * l
				sw += l
			x += step
		y += step
	var u := atan2(sn, cs) / TAU
	if u < 0.0:
		u += 1.0
	return Vector2(u, sv / maxf(sw, 1e-9))

func _lum(data: PackedByteArray, o: int) -> float:
	return data.decode_float(o) * 0.2126 + data.decode_float(o + 4) * 0.7152 + data.decode_float(o + 8) * 0.0722

## skyPatch in render/index.js: mean sky colour in a patch just above the horizon around azimuth `az` (atan2(z, x)),
## read from the image as it sits on the dome (rotation `rot`), each sample capped at 6.
func _sky_patch(e: Dictionary, az: float, rot: float) -> Color:
	var img: Image = e["img"]
	var w := img.get_width()
	var h := img.get_height()
	var r := 0.0
	var g := 0.0
	var b := 0.0
	var n := 0
	var el := 1.5
	while el <= 9.0:
		var a := -28.0
		while a <= 28.0:
			var u := fposmod((az + deg_to_rad(a) - rot) / TAU + 0.5, 1.0)
			var v := 0.5 - deg_to_rad(el) / PI
			var c := img.get_pixel(mini(w - 1, int(u * w)), mini(h - 1, int(v * h)))
			r += minf(c.r, 6.0)
			g += minf(c.g, 6.0)
			b += minf(c.b, 6.0)
			n += 1
			a += 4.0
		el += 1.5
	return Color(r / n, g / n, b / n)
