class_name MaterialLibrary
extends RefCounted
## Port of src/materials/index.js (G.mats). All static: call `MaterialLibrary.get_material("brick_red")`.
##
##   MaterialLibrary.get_material(name, {color = 0xRRGGBB | Color, object = true, double_sided = true}) -> Material
##   MaterialLibrary.emissive(color, intensity = 6.0) -> StandardMaterial3D
##   MaterialLibrary.object_space(mat) -> Material           the object-space twin of a material from get_material()
##   MaterialLibrary.puddle_at(x, z, sidewalk = false) -> float   standing water 0..1, same field the shader draws
##   MaterialLibrary.set_streets(level_streets)              [{axis = "x"|"z", c, half}] from level.json (kerb, wheel tracks, ruts)
##   MaterialLibrary.set_wetness(v)                          global rain state 0..1 (TimeOfDay does this from the preset)
##
## The shader (res://shaders/world_surface.gdshader) is compiled once per variant (RF_KIND x object x glass x ...) by
## prepending #defines to its source, the Godot twin of three's `defines` + onBeforeCompile. Materials are cached by
## name + colour + object flag, like G.mats.get. Textures: scanned sets from MaterialDefs.SETS (res://assets/materials,
## copied by `pnpm godot:assets`) and the procedural sets baked by that same command into res://assets/materials/_proc.

const SHADER_PATH := "res://shaders/world_surface.gdshader"
const PROC_DIR := "res://assets/materials/_proc/"
const AVG_CACHE := "res://assets/materials/_avg.json"
const GROUND_KINDS := [1, 2, 4, 5]
## specular anti-aliasing defaults (floor, water floor, near m, far m): ?specaa= in the JS
const SPECAA := [0.34, 0.12, 0.003, 0.03]

static var _shader_src: String = ""
static var _streets: Array = []
static var _terminal: Variant = null            # Vector2 or null
static var _shaders: Dictionary = {}            # variant key -> Shader
static var _cache: Dictionary = {}              # material key -> Material
static var _sets: Dictionary = {}               # set id -> {alb, nor, arm, rough_only, avg: Color(linear), proc}
static var _noise_tex: Texture2D
static var _feat_tex: Texture2D
static var _proc_tex: Dictionary = {}
static var _avg_cache: Dictionary = {}
static var _avg_dirty: bool = false
static var _emissives: Dictionary = {}          # key -> StandardMaterial3D
static var _fixture_gain: float = 1.0
static var _wetness: float = 0.85
## Debug: 1 = albedo only (rough, no wet/spec), 2 = normal only, 3 = roughness as grey. Set before building materials (shot.gd --dbg n).
static var debug_mode: int = 0

# ---------------------------------------------------------------------------------------------------------
# public API
# ---------------------------------------------------------------------------------------------------------

static func names() -> Array:
	return MaterialDefs.DEFS.keys()

## Shared material for `name`; with opts.color / opts.object a cached variant. Mirrors G.mats.get.
static func get_material(name: String, opts: Dictionary = {}) -> Material:
	if not MaterialDefs.DEFS.has(name):
		push_warning("[mats] unknown material: " + name)
		name = "concrete_panel"
	var has_color: bool = opts.has("color") and opts["color"] != null
	var is_obj: bool = opts.get("object", false)
	var dbl: bool = opts.get("double_sided", false)
	var key := name
	if has_color or is_obj or dbl:
		key += "|" + (_color_key(opts["color"]) if has_color else "") + ("|o" if is_obj else "") + ("|d" if dbl else "")
	if _cache.has(key):
		return _cache[key]
	var m := _build(name, opts)
	_cache[key] = m
	return m

## Emissive material for lamps, signs and lit windows. intensity is the HDR multiplier:
## 2..4 a lit window, 6..10 a sign or lamp lens (blooms), 20+ a bare bulb. `color` is 0xRRGGBB (sRGB) or a Color.
static func emissive(color: Variant, intensity: float = 6.0) -> StandardMaterial3D:
	var key := _color_key(color) + ":" + str(intensity)
	if _emissives.has(key):
		return _emissives[key]
	var m := StandardMaterial3D.new()
	m.resource_name = "emissive"
	m.albedo_color = Color.BLACK
	m.roughness = 0.4
	m.emission_enabled = true
	m.emission = _lin(color)
	m.emission_energy_multiplier = intensity * _fixture_gain
	m.set_meta("tod_base", intensity)
	_emissives[key] = m
	return m

## The object-space twin of a library material, for anything that moves (wheels, car trim, props that get knocked over).
static func object_space(mat: Material) -> Material:
	if mat == null or not mat.has_meta("rf_name"):
		return mat
	var o: Dictionary = (mat.get_meta("rf_opts", {}) as Dictionary).duplicate()
	o["object"] = true
	return get_material(mat.get_meta("rf_name"), o)

## Level streets (level.json `streets`): [{axis: "x"|"z", c: float, half: float}]. Rebuilds the ground shaders.
static func set_streets(streets: Array) -> void:
	_streets = streets
	_shaders.clear()
	for k in _cache:
		var m: Material = _cache[k]
		if m is ShaderMaterial and m.has_meta("rf_variant"):
			m.shader = _shader_for(m.get_meta("rf_variant"))

## level.terminalJunction {x, z}: the resurfaced intersection (kinds 1 and 4). Call before building ground materials.
static func set_terminal_junction(x: float, z: float) -> void:
	_terminal = Vector2(x, z)

## Global rain state 0..1 (default 0.85). TimeOfDay writes it from the preset (or the weather).
static func set_wetness(v: float) -> void:
	_wetness = clampf(v, 0.0, 1.0)
	RenderingServer.global_shader_parameter_set("rf_wetness", _wetness)

## The street grade as a texture for the shader's height-above-ground effects (kerb gutters, splash zones, ledge streaks):
## one texel per terrain node, CollisionWorld.grade_y there, as src/materials/index.js makeGradeTexture. Call once the
## level's ground is configured; with no terrain the lookup stays off (rf_grade_rect = 0).
static var _grade_tex: ImageTexture
static func set_grade(world: CollisionWorld) -> void:
	var t := world.terrain
	if t == null:
		RenderingServer.global_shader_parameter_set("rf_grade_rect", Vector4.ZERO)
		return
	var data := PackedFloat32Array()
	data.resize(t.cols * t.rows)
	for r in t.rows:
		for c in t.cols:
			data[r * t.cols + c] = world.grade_y(t.x0 + c * t.cell, t.z0 + r * t.cell)
	_grade_tex = ImageTexture.create_from_image(Image.create_from_data(t.cols, t.rows, false, Image.FORMAT_RF, data.to_byte_array()))
	RenderingServer.global_shader_parameter_set("rf_grade", _grade_tex)
	RenderingServer.global_shader_parameter_set("rf_grade_rect", Vector4(t.x0 - t.cell / 2.0, t.z0 - t.cell / 2.0, 1.0 / (t.cols * t.cell), 1.0 / (t.rows * t.cell)))

static func get_wetness() -> float:
	return _wetness

## How hard it rains now, 0..1: scales the ripples on open water (and the rain bed of AudioMixer, which reads rain_amount).
static var rain_amount: float = 0.0
static func set_rain(v: float) -> void:
	rain_amount = clampf(v, 0.0, 1.0)
	RenderingServer.global_shader_parameter_set("rf_rain", clampf(v, 0.0, 1.0))

## Lamp lenses and fittings follow preset.glow.fixtures.
static func set_fixture_gain(g: float) -> void:
	_fixture_gain = g
	for m in _emissives.values():
		m.emission_energy_multiplier = float(m.get_meta("tod_base")) * g

## Standing water 0..1 at a ground position (0 none, about 0.5 and up open water). Same field the shader draws.
static func puddle_at(x: float, z: float, sidewalk: bool = false) -> float:
	if _wetness <= 0.001:
		return 0.0
	var raw := sidewalk_raw(x, z) if sidewalk else puddle_raw(x, z, street_at(x, z))
	return clampf((raw - puddle_level(_wetness)) / PUDDLE_SPAN, 0.0, 1.0)

# ---- CPU twins of the shader's noise (noise.js: hash2, vnoise, puddleRaw, sidewalkRaw) ----------------------
const PUDDLE_SPAN := 0.10
const OFF := 8192

static func hash2(ix: int, iy: int) -> float:
	var h: int = ((ix + OFF) * 374761393 + (iy + OFF) * 668265263) & 0xFFFFFFFF
	h = ((h ^ (h >> 13)) * 1274126177) & 0xFFFFFFFF
	h = (h ^ (h >> 16)) & 0xFFFFFFFF
	return float(h & 0xFFFF) / 65535.0

static func vnoise(x: float, y: float) -> float:
	var ix := int(floor(x))
	var iy := int(floor(y))
	var fx := x - ix
	var fy := y - iy
	fx = fx * fx * (3.0 - 2.0 * fx)
	fy = fy * fy * (3.0 - 2.0 * fy)
	var a := hash2(ix, iy)
	var b := hash2(ix + 1, iy)
	var c := hash2(ix, iy + 1)
	var d := hash2(ix + 1, iy + 1)
	return (a + (b - a) * fx) + ((c + (d - c) * fx) - (a + (b - a) * fx)) * fy

static func puddle_level(wet: float) -> float:
	return 0.86 + (0.60 - 0.86) * clampf(wet, 0.0, 1.0)

static func puddle_noise(x: float, z: float) -> float:
	return vnoise(x * 0.13 + 3.7, z * 0.13 + 9.1) * 0.5 + vnoise(x * 0.41 + 17.3, z * 0.41 + 4.9) * 0.32 + vnoise(x * 1.27 + 31.0, z * 1.27 + 8.0) * 0.18

static func _sstep(a: float, b: float, x: float) -> float:
	var t := clampf((x - a) / (b - a), 0.0, 1.0)
	return t * t * (3.0 - 2.0 * t)

## {e, d, axis}: e = distance from the kerb line (negative on the roadway), d = distance from the centre line.
static func street_at(x: float, z: float) -> Dictionary:
	var e := 1000.0
	var d := 0.0
	var axis := 0
	for s in _streets:
		var is_x: bool = String(s.get("axis", "x")) == "x"
		var dd := absf((z if is_x else x) - float(s["c"]))
		var ee := dd - float(s["half"])
		if ee < e:
			e = ee
			d = dd
			axis = 0 if is_x else 1
	return {"e": e, "d": d, "axis": axis}

static func puddle_raw(x: float, z: float, st: Dictionary) -> float:
	var n := puddle_noise(x, z)
	var e: float = st["e"]
	var gut := _sstep(-0.9, -0.1, e) if e < 0.0 else 0.0
	var lane := absf(fposmod(float(st["d"]), 3.3) - 1.65)
	var q := (lane - 0.8) / 0.25
	var rut := exp(-q * q) if e < -2.4 else 0.0
	return n * 0.62 + 0.14 + gut * 0.30 + rut * 0.11

static func sidewalk_raw(x: float, z: float) -> float:
	var sx := x / 1.5
	var sz := z / 1.5
	var cx := int(floor(sx))
	var cz := int(floor(sz))
	var fx := sx - cx
	var fz := sz - cz
	var sh1 := hash2(cx, cz)
	var sh2 := hash2(cx + 57, cz + 113)
	var jd := minf(minf(fx, 1.0 - fx), minf(fz, 1.0 - fz)) * 1.5
	var pb := (1.0 - _sstep(0.0, 0.16, jd)) * 0.07 + ((sh1 - 0.5) * (fx - 0.5) + (sh2 - 0.5) * (fz - 0.5)) * 0.30 - 0.13
	return puddle_noise(x * 2.1 + 40.0, z * 2.1 + 11.0) + pb

# ---------------------------------------------------------------------------------------------------------
# internals
# ---------------------------------------------------------------------------------------------------------

static func _color_key(c: Variant) -> String:
	if c is Color:
		return (c as Color).to_html(false)
	return "%06x" % int(c)

## 0xRRGGBB (sRGB) or Color (taken as sRGB) -> linear Color, like new THREE.Color(hex) in a linear working space.
static func _lin(c: Variant) -> Color:
	if c is Color:
		return (c as Color).srgb_to_linear()
	var v := int(c)
	return Color8((v >> 16) & 255, (v >> 8) & 255, v & 255).srgb_to_linear()

static func _load_source() -> String:
	if _shader_src == "":
		_shader_src = FileAccess.get_file_as_string(SHADER_PATH)
		if _shader_src == "":
			push_error("[mats] cannot read " + SHADER_PATH)
	return _shader_src

static func _streets_glsl() -> String:
	var s := "void rfStreet(vec2 xz, out float e, out float d, out float axis) {\n\te = 1000.0; d = 0.0; axis = 0.0; float dd; float ee;\n"
	for st in _streets:
		var is_x: bool = String(st.get("axis", "x")) == "x"
		s += "\tdd = abs(%s - (%.3f)); ee = dd - %.3f; if (ee < e) { e = ee; d = dd; axis = %s; }\n" % [
			"xz.y" if is_x else "xz.x", float(st["c"]), float(st["half"]), "0.0" if is_x else "1.0"]
	return s + "}\n"

static func _shader_for(v: Dictionary) -> Shader:
	var key := JSON.stringify(v)
	if _shaders.has(key):
		return _shaders[key]
	var src := _load_source()
	if not _streets.is_empty():
		var a := src.find("//@STREETS_BEGIN")
		var b := src.find("//@STREETS_END")
		if a >= 0 and b > a:
			src = src.substr(0, a) + _streets_glsl() + src.substr(b)
	var defs := "#define RF_KIND %d\n" % int(v["kind"])
	if debug_mode > 0: defs += "#define RF_DEBUG %d\n" % debug_mode
	if v.get("object", false): defs += "#define RF_OBJECT\n"
	if v.get("see", false): defs += "#define RF_GLASS_T\n"
	if v.get("double", false): defs += "#define RF_DOUBLE\n"
	if v.get("offset", false): defs += "#define RF_OFFSET\n"
	if v.has("terminal"):
		defs += "#define RF_TERMINAL_X %.1f\n#define RF_TERMINAL_Z %.1f\n" % [v["terminal"][0], v["terminal"][1]]
	if v.get("specaa", false):
		defs += "#define RF_SPECAA %.3f\n#define RF_SPECAA_WATER %.3f\n#define RF_SPECAA_NEAR %.4f\n#define RF_SPECAA_FAR %.4f\n" % SPECAA
	# the file's own `#ifndef RF_KIND` default would clash with a prepended define only if both define: it is guarded.
	var nl := src.find("shader_type spatial;")
	src = src.insert(nl + "shader_type spatial;".length(), "\n" + defs)
	var sh := Shader.new()
	sh.code = src
	sh.resource_name = "world_surface " + key
	_shaders[key] = sh
	return sh

static func _tex(path: String, fallback: Color = Color.WHITE) -> Texture2D:
	if ResourceLoader.exists(path):
		var t := load(path)
		if t is Texture2D:
			return t
	push_warning("[mats] missing texture " + path)
	var img := Image.create(4, 4, false, Image.FORMAT_RGBA8)
	img.fill(fallback)
	return ImageTexture.create_from_image(img)

## A baked procedural texture (tools/godot-sync-assets.mjs): read as an Image so the bytes are used exactly as baked
## (no VRAM compression of data textures), mipmapped here.
static func _proc(name: String) -> Texture2D:
	if _proc_tex.has(name):
		return _proc_tex[name]
	var img := Image.load_from_file(ProjectSettings.globalize_path(PROC_DIR + name + ".png"))
	var t: Texture2D
	if img == null or img.is_empty():
		push_warning("[mats] missing procedural texture %s (run pnpm godot:assets)" % name)
		var f := Image.create(4, 4, false, Image.FORMAT_RGBA8)
		f.fill(Color(0.5, 0.5, 0.5, 1))
		t = ImageTexture.create_from_image(f)
	else:
		img.convert(Image.FORMAT_RGBA8)
		img.generate_mipmaps()
		t = ImageTexture.create_from_image(img)
	_proc_tex[name] = t
	return t

## Linear average colour of a (sRGB) scan, from a 16x16 reduction like averageColor() in index.js. Cached on disk.
static func _average_color(res_path: String) -> Color:
	if _avg_cache.is_empty() and FileAccess.file_exists(AVG_CACHE):
		var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(AVG_CACHE))
		if parsed is Dictionary:
			_avg_cache = parsed
	if _avg_cache.has(res_path):
		var a: Array = _avg_cache[res_path]
		return Color(a[0], a[1], a[2])
	var img := Image.load_from_file(ProjectSettings.globalize_path(res_path))
	if img == null or img.is_empty():
		return Color(0.2, 0.2, 0.2)
	img.convert(Image.FORMAT_RGBA8)
	img.generate_mipmaps()
	img.resize(16, 16, Image.INTERPOLATE_TRILINEAR)
	var r := 0.0
	var g := 0.0
	var b := 0.0
	for y in 16:
		for x in 16:
			var c := img.get_pixel(x, y).srgb_to_linear()
			r += c.r
			g += c.g
			b += c.b
	var avg := Color(r / 256.0, g / 256.0, b / 256.0)
	_avg_cache[res_path] = [avg.r, avg.g, avg.b]
	_avg_dirty = true
	return avg

static func _save_avg_cache() -> void:
	if not _avg_dirty:
		return
	_avg_dirty = false
	var f := FileAccess.open(AVG_CACHE, FileAccess.WRITE)
	if f:
		f.store_string(JSON.stringify(_avg_cache))

static func _get_set(id: String) -> Dictionary:
	if _sets.has(id):
		return _sets[id]
	var s: Dictionary
	if MaterialDefs.SETS.has(id):
		var d: Dictionary = MaterialDefs.SETS[id]
		s = {"alb": _tex(d["alb"]), "nor": _tex(d["nor"], Color(0.5, 0.5, 1)), "arm": _tex(d["arm"], Color(1, 0.5, 0)),
			"rough_only": d.get("roughOnly", false), "proc": false, "avg": _average_color(d["alb"])}
		_save_avg_cache()
	else:   # procedural: grain, brushed, weave, tile, speckle, flat
		s = {"alb": _proc(id + "_alb"), "nor": _proc(id + "_nor"), "arm": _proc(id + "_arm"),
			"rough_only": false, "proc": true, "avg": Color(1, 1, 1)}
	_sets[id] = s
	return s

static func _tint_for(def: Dictionary, set: Dictionary, override: Variant) -> Vector3:
	var t := Vector3(1, 1, 1)
	if set["proc"]:
		var c := _lin(override if override != null else def.get("color", 0xffffff))
		t = Vector3(c.r, c.g, c.b)
	else:
		var a: Color = set["avg"]
		var e := 1e-3
		if override != null and not def.get("paint", 0):
			var c := _lin(override)
			t = Vector3(c.r / (a.r + e), c.g / (a.g + e), c.b / (a.b + e))
		elif def.get("recolor", 0) and def.has("color"):
			var c := _lin(def["color"])
			var k: float = def["recolor"]
			t = Vector3(1.0 + (c.r / (a.r + e) - 1.0) * k, 1.0 + (c.g / (a.g + e) - 1.0) * k, 1.0 + (c.b / (a.b + e) - 1.0) * k)
	t *= float(def.get("mul", 1.0))
	return Vector3(clampf(t.x, 0.0, 6.0), clampf(t.y, 0.0, 6.0), clampf(t.z, 0.0, 6.0))

static func _build(name: String, opts: Dictionary) -> Material:
	var def: Dictionary = MaterialDefs.DEFS[name]
	var color: Variant = opts.get("color", null)
	if def.has("emissive"):
		return emissive(color if color != null else def["emissive"], float(def.get("intensity", 6.0)))
	var set := _get_set(def["set"])
	var kind: int = int(def.get("kind", 0))
	var variant := {"kind": kind}
	if opts.get("object", false): variant["object"] = true
	if opts.get("double_sided", false): variant["double"] = true
	if def.get("see", false): variant["see"] = true
	if def.get("offset", false): variant["offset"] = true
	if _terminal != null and (kind == 1 or kind == 4): variant["terminal"] = [snappedf(_terminal.x, 0.1), snappedf(_terminal.y, 0.1)]
	if kind in GROUND_KINDS: variant["specaa"] = true

	var m := ShaderMaterial.new()
	m.resource_name = name
	m.shader = _shader_for(variant)
	m.set_meta("rf_variant", variant)
	m.set_meta("rf_name", name)
	m.set_meta("rf_opts", opts)
	var paint_hex: Variant = color if (color != null and (def.get("paint", 0) or kind == 4)) else def.get("paintColor", 0xffffff)
	var pc := _lin(paint_hex)
	var rough: Array = def.get("rough", [1.0, 0.0])
	var ground: bool = kind in GROUND_KINDS
	var tint := _tint_for(def, set, null if kind == 4 else color)
	m.set_shader_parameter("tAlb", set["alb"])
	m.set_shader_parameter("tNor", set["nor"])
	m.set_shader_parameter("tArm", set["arm"])
	m.set_shader_parameter("tNoise", _noise())
	m.set_shader_parameter("tFeat", _feat())
	m.set_shader_parameter("rfScale", float(def.get("scale", 1.0)))
	m.set_shader_parameter("rfTint", tint)
	m.set_shader_parameter("rfTint2", Vector3(pc.r, pc.g, pc.b))
	m.set_shader_parameter("rfP0", Vector4(float(rough[0]), float(rough[1]), float(def.get("metal", 0.0)), float(def.get("nor", 1.0))))
	m.set_shader_parameter("rfP1", Vector4(float(def.get("por", 0.5)), float(def.get("macro", 0.25)), float(def.get("grime", 0.4)),
		float(def.get("detail", 0.7)) if ground else float(def.get("paint", 0.0))))
	m.set_shader_parameter("rfP2", Vector4(float(def.get("wetHi", 0.5)), float(def.get("wetLo", 0.14)), float(def.get("relief", 0.4)), float(def.get("paintRough", 0.5))))
	m.set_shader_parameter("rfP3", Vector4(1.0 if set["rough_only"] else 0.0, float(def.get("opacity", 1.0)), float(def.get("texMetal", 0.0)), float(def.get("wet", 1.0))))
	if def.get("see", false):
		m.render_priority = 0
	return m

static func _noise() -> Texture2D:
	if _noise_tex == null:
		_noise_tex = _proc("noise")
	return _noise_tex

static func _feat() -> Texture2D:
	if _feat_tex == null:
		_feat_tex = _proc("feat")
	return _feat_tex
