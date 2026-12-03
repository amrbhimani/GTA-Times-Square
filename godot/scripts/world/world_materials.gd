class_name WorldMaterials
extends RefCounted
## Material cache for the built world: turns the exporter's descriptors (data/materials.json) into Godot materials at load
## time, so shader and material changes need no rebuild.
##
##   WorldMaterials.get_material(mat_id, render_order = 0) -> Material
##   WorldMaterials.texture(tex_id) -> Texture2D
##   WorldMaterials.halo_material(cat) -> ShaderMaterial        additive light halos (cat gain via set_halo_gain)
##
## rf descriptors -> MaterialLibrary.get_material(rf.name, {color, object, double_sided}).
## Descriptors with a custom shader (family "shader", or a `shader` id on standard / physical / basic) -> CustomMaterials.make()
## (scripts/materials/custom_materials.gd) when it exists and handles the id; otherwise a StandardMaterial3D built from the descriptor.
## `emissive` standard materials -> MaterialLibrary.emissive (follows the time of day's fixture glow).

const DATA := "res://data/"
const CUSTOM_PATH := "res://scripts/materials/custom_materials.gd"

static var _materials: Dictionary = {}
static var _textures: Dictionary = {}       # tex id -> descriptor
static var _rf_shared: Dictionary = {}
static var _tex_cache: Dictionary = {}
static var _cache: Dictionary = {}
static var _inited: bool = false
static var _custom: Script = null
static var _halo: Dictionary = {}
static var _halo_shader: Shader
static var fallback_ids: Array = []
static var stats := {"rf": 0, "custom": 0, "fallback": 0, "std": 0}

static func ensure_init() -> void:
	if _inited:
		return
	_inited = true
	_materials = _json(DATA + "materials.json")
	_textures = _json(DATA + "textures.json")
	var man := _json(DATA + "manifest.json")
	_rf_shared = man.get("rfShared", {})
	if ResourceLoader.exists(CUSTOM_PATH):
		_custom = load(CUSTOM_PATH) as Script

static func _json(path: String) -> Dictionary:
	var v: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	return v if v is Dictionary else {}

static func has_material(id: String) -> bool:
	ensure_init()
	return _materials.has(id)

static func get_material(id: String, render_order: int = 0) -> Material:
	ensure_init()
	var key := "%s|%d" % [id, render_order]
	if _cache.has(key):
		return _cache[key]
	var base: Material
	if render_order != 0 and _cache.has(id + "|0"):
		base = _cache[id + "|0"]
	else:
		base = _make(id)
		_cache[id + "|0"] = base
	var m := base
	if render_order != 0 and base != null:
		m = base.duplicate()
		m.render_priority = clampi(render_order, -128, 127)
	_cache[key] = m
	return m

static func _make(id: String) -> Material:
	var d: Dictionary = _materials.get(id, {})
	if d.is_empty():
		push_warning("[worldmat] unknown material " + id)
		return _missing()
	var fam: String = d["family"]
	if fam == "rf":
		stats.rf += 1
		var rf: Dictionary = d["rf"]
		var opts := {}
		var o: Variant = rf.get("opts", null)
		if o is Dictionary:
			if o.has("color"):
				opts["color"] = int(o["color"])
			if o.get("object", false):
				opts["object"] = true
		if d["side"] == "double":
			opts["double_sided"] = true
		return MaterialLibrary.get_material(rf["name"], opts)
	if d.get("name", "") == "emissive" and fam == "standard" and not d.has("shader"):
		var e: Array = d["emissive"]
		var c := Color(e[0], e[1], e[2]).linear_to_srgb()
		return MaterialLibrary.emissive(c, float(d.get("userData", {}).get("todBase", d.get("emissiveIntensity", 1.0))))
	if d.has("shader") and _custom != null:
		var ctx := {"textures": Callable(WorldMaterials, "texture"), "rf_shared": _rf_shared}
		var cm: Variant = _custom.call("make", d, ctx)
		if cm is Material:
			stats.custom += 1
			return cm
	if d.has("shader"):
		stats.fallback += 1
		fallback_ids.append(id)
	else:
		stats.std += 1
	return _standard(d)

static func _missing() -> Material:
	var m := StandardMaterial3D.new()
	m.albedo_color = Color(1, 0, 1)
	return m

static func _col(a: Array) -> Color:
	return Color(a[0], a[1], a[2]).linear_to_srgb()      # StandardMaterial3D colours are sRGB

static func _standard(d: Dictionary) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.resource_name = String(d.get("id", ""))
	var fam: String = d["family"]
	var maps: Dictionary = d.get("maps", {})
	var alb := _col(d["color"])
	alb.a = float(d.get("opacity", 1.0))
	m.albedo_color = alb
	if fam == "basic":
		m.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	else:
		m.roughness = float(d.get("roughness", 1.0))
		m.metallic = float(d.get("metalness", 0.0))
		var e: Array = d.get("emissive", [0, 0, 0])
		var ei: float = float(d.get("emissiveIntensity", 1.0))
		if e[0] + e[1] + e[2] > 0.0 and ei > 0.0:
			m.emission_enabled = true
			m.emission = _col(e)
			m.emission_energy_multiplier = ei
		if fam == "physical":
			if float(d.get("clearcoat", 0.0)) > 0.0:
				m.clearcoat_enabled = true
				m.clearcoat = float(d["clearcoat"])
				m.clearcoat_roughness = float(d.get("clearcoatRoughness", 0.1))
			m.metallic_specular = clampf(float(d.get("specularIntensity", 1.0)) * 0.5, 0.0, 1.0)
	if d.get("vertexColors", false):
		m.vertex_color_use_as_albedo = true
		m.vertex_color_is_srgb = false
	m.cull_mode = BaseMaterial3D.CULL_DISABLED if d.get("side", "front") == "double" else (BaseMaterial3D.CULL_FRONT if d.get("side") == "back" else BaseMaterial3D.CULL_BACK)
	var blend: String = d.get("blending", "normal")
	if d.has("customBlend"):
		m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
		m.blend_mode = BaseMaterial3D.BLEND_MODE_MIX
	elif blend == "additive":
		m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
		m.blend_mode = BaseMaterial3D.BLEND_MODE_ADD
	elif blend == "multiply":
		m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
		m.blend_mode = BaseMaterial3D.BLEND_MODE_MUL
	elif float(d.get("alphaTest", 0.0)) > 0.0:
		m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA_SCISSOR
		m.alpha_scissor_threshold = float(d["alphaTest"])
	elif d.get("transparent", false) or float(d.get("opacity", 1.0)) < 1.0:
		m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	if not d.get("depthWrite", true):
		m.depth_draw_mode = BaseMaterial3D.DEPTH_DRAW_DISABLED
	if not d.get("depthTest", true):
		m.no_depth_test = true
	if not d.get("fog", true):
		m.disable_fog = true
	for k in maps:
		var mp: Dictionary = maps[k]
		var t := texture(String(mp["tex"]))
		if t == null:
			continue
		match k:
			"map":
				m.albedo_texture = t
				var rep: Array = mp.get("repeat", [1, 1])
				var off: Array = mp.get("offset", [0, 0])
				m.uv1_scale = Vector3(rep[0], rep[1], 1)
				m.uv1_offset = Vector3(off[0], off[1], 0)
				if d.has("shader"):
					# chunks of custom-shader materials keep three.js uvs (v up): flip here for the fallback
					m.uv1_scale = Vector3(rep[0], -float(rep[1]), 1)
					m.uv1_offset = Vector3(off[0], 1.0 - float(off[1]), 0)
				var wr: Array = mp.get("wrap", ["repeat", "repeat"])
				m.texture_repeat = wr[0] != "clamp" or wr[1] != "clamp"
				if mp.get("filter", "linear") == "nearest":
					m.texture_filter = BaseMaterial3D.TEXTURE_FILTER_NEAREST_WITH_MIPMAPS
				else:
					m.texture_filter = BaseMaterial3D.TEXTURE_FILTER_LINEAR_WITH_MIPMAPS_ANISOTROPIC
			"emissiveMap":
				m.emission_enabled = true
				m.emission_texture = t
				if m.emission == Color.BLACK:
					m.emission = Color.WHITE
			"normalMap":
				m.normal_enabled = true
				m.normal_texture = t
				var ns: Array = d.get("normalScale", [1, 1])
				m.normal_scale = float(ns[0])
			"roughnessMap":
				m.roughness_texture = t
				m.roughness_texture_channel = BaseMaterial3D.TEXTURE_CHANNEL_GREEN
			"metalnessMap":
				m.metallic_texture = t
				m.metallic_texture_channel = BaseMaterial3D.TEXTURE_CHANNEL_BLUE
			"aoMap":
				m.ao_enabled = true
				m.ao_texture = t
				m.ao_texture_channel = BaseMaterial3D.TEXTURE_CHANNEL_RED
	return m

## Texture by exporter id. res:// imported resource when there is one, else the file read directly.
static func texture(id: String) -> Texture2D:
	ensure_init()
	if _tex_cache.has(id):
		return _tex_cache[id]
	var t: Texture2D = null
	var d: Dictionary = _textures.get(id, {})
	if not d.is_empty():
		var rel: String = ""
		if d.has("file"):
			rel = DATA + String(d["file"])
		elif d.has("src"):
			rel = "res://" + String(d["src"]).trim_prefix("/")
		if rel != "":
			if ResourceLoader.exists(rel):
				t = load(rel) as Texture2D
			if t == null:
				var img := Image.load_from_file(ProjectSettings.globalize_path(rel))
				if img != null and not img.is_empty():
					img.generate_mipmaps()
					t = ImageTexture.create_from_image(img)
	if t == null and not d.is_empty():
		push_warning("[worldmat] texture not found: " + id)
	_tex_cache[id] = t
	return t

## Additive light halos (shaders/halo.gdshader). One material per light category, so the time-of-day gain can differ.
static func halo_material(cat: String) -> ShaderMaterial:
	if _halo.has(cat):
		return _halo[cat]
	if _halo_shader == null:
		_halo_shader = load("res://shaders/halo.gdshader") as Shader
	var m := ShaderMaterial.new()
	m.shader = _halo_shader
	_halo[cat] = m
	return m

## gain on halo brightness for a category; the JS scales the halo colour by 0.13 * (intensity * gain)^0.62
static func set_halo_gain(cat: String, light_gain: float) -> void:
	if _halo.has(cat):
		(_halo[cat] as ShaderMaterial).set_shader_parameter("gain", pow(maxf(light_gain, 0.0), 0.62))
