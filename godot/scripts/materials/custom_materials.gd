class_name CustomMaterials
extends RefCounted
## Factory for the special materials (descriptors with family != "rf"): ports of the onBeforeCompile patches and ShaderMaterials of
## the three.js game. Shaders: res://shaders/custom/*.gdshader. Per-shader mesh/instance attribute mapping: PORT.md, "Custom
## attribute mapping".
##
##   CustomMaterials.make(desc, ctx) -> Material | null      ctx: {textures: Callable(texId) -> Texture2D, rf_shared: Dictionary,
##                                                                 level: Dictionary (optional, level.json)}
##   CustomMaterials.instance_data_texture({iCol, iPar, iExt, iMov}) -> ImageTexture   (facades: one row per instance)
##   CustomMaterials.with_instance_data(mat, tex) -> Material     per-chunk copy of a facade material
##   CustomMaterials.car_paint(color, flake, candy) / car_glass() / car_metal() / car_lamp(color, emissive, k)   for driven cars
## Materials register themselves for the time-of-day updates of CustomGlobals.

const DIR := "res://shaders/custom/"

static var _shaders: Dictionary = {}
static var _registry: Array = []            # [{ref: WeakRef(material), kind: String, extra: Dictionary}]

static func _shader(name: String) -> Shader:
	if not _shaders.has(name):
		_shaders[name] = load(DIR + name + ".gdshader")
	return _shaders[name]

static func _sm(shader_name: String) -> ShaderMaterial:
	var m := ShaderMaterial.new()
	m.shader = _shader(shader_name)
	return m

static func register(m: Material, kind: String, extra: Dictionary = {}) -> void:
	_registry.append({"ref": weakref(m), "kind": kind, "extra": extra})
	CustomGlobals.apply_to(m, kind, extra)

## Live registered materials of one kind (used by CustomGlobals).
static func registered() -> Array:
	var out: Array = []
	var keep: Array = []
	for e in _registry:
		var m = e["ref"].get_ref()
		if m != null:
			keep.append(e)
			out.append({"mat": m, "kind": e["kind"], "extra": e["extra"]})
	_registry = keep
	return out

# ---- helpers ---------------------------------------------------------------------------------------------------------

static func _v3(a: Variant, d: Vector3 = Vector3.ZERO) -> Vector3:
	if a is Array and (a as Array).size() >= 3:
		return Vector3(a[0], a[1], a[2])
	return d

static func _v4(a: Variant) -> Vector4:
	if a is Array and (a as Array).size() >= 4:
		return Vector4(a[0], a[1], a[2], a[3])
	return Vector4.ZERO

static func _map(desc: Dictionary, key: String, ctx: Dictionary) -> Texture2D:
	var maps: Variant = desc.get("maps", null)
	if maps is Dictionary and (maps as Dictionary).has(key) and ctx.has("textures"):
		return (ctx["textures"] as Callable).call(maps[key]["tex"])
	return null

static func _utex(desc: Dictionary, key: String, ctx: Dictionary) -> Texture2D:
	var u: Variant = (desc.get("uniforms", {}) as Dictionary).get(key, null)
	if u is Dictionary and u.get("texture", null) != null and ctx.has("textures"):
		return (ctx["textures"] as Callable).call(u["texture"])
	return null

static func _uf(desc: Dictionary, key: String, d: float) -> float:
	var u: Variant = (desc.get("uniforms", {}) as Dictionary).get(key, d)
	return float(u) if (u is float or u is int) else d

static func _finish(m: Material, desc: Dictionary) -> Material:
	var ud: Variant = desc.get("userData", {})
	if ud is Dictionary and (ud as Dictionary).has("renderOrder"):
		m.render_priority = clampi(int(ud["renderOrder"]), -128, 127)
	return m

# ---- the factory -----------------------------------------------------------------------------------------------------

static func make(desc: Dictionary, ctx: Dictionary) -> Material:
	var s: String = str(desc.get("shader", ""))
	if s == "":
		return null
	var m: ShaderMaterial = null
	var u: Dictionary = desc.get("uniforms", {})
	if s == "bld_window_card":
		m = _sm("bld_window_card")
		m.set_shader_parameter("env_k", float(desc.get("envMapIntensity", 0.6)))
		register(m, "windows")
	elif s == "bld_sign":
		m = _sm("bld_sign")
		m.set_shader_parameter("map", _map(desc, "map", ctx))
		m.set_shader_parameter("roughness_k", float(desc.get("roughness", 0.55)))
		register(m, "signs")
	elif s == "bld_interior":
		m = _sm("bld_interior")
		m.set_shader_parameter("map", _map(desc, "emissiveMap", ctx))
		register(m, "interiors")
	elif s == "props_foliage":
		m = _sm("props_foliage")
		m.set_shader_parameter("map", _map(desc, "map", ctx))
		m.set_shader_parameter("tint", _v3(desc.get("color"), Vector3.ONE))
		m.set_shader_parameter("alpha_cut", float(desc.get("alphaTest", 0.22)))
		m.set_shader_parameter("env_k", float(desc.get("envMapIntensity", 0.3)))
		register(m, "foliage")
	elif s == "billboard_screens" or s == "billboard_feature":
		m = _sm(s)
		m.set_shader_parameter("map", _map(desc, "map", ctx))
		m.set_shader_parameter("pitch", _uf(desc, "uPitch", 0.02))
		m.set_shader_parameter("sat", _uf(desc, "uSat", 1.0))
		if s == "billboard_screens":
			m.set_shader_parameter("dyn", _uf(desc, "uDyn", 1.0))
			m.set_shader_parameter("bias", _uf(desc, "uBias", 1.0))
			m.set_shader_parameter("far_on", _uf(desc, "uFar", 1.0))
			m.set_shader_parameter("tick", _uf(desc, "uTick", 1.0))
		register(m, "screens", {"feature": s == "billboard_feature"})
	elif s.begins_with("billboard_veil"):
		m = _sm("billboard_veil")
		var tk: Variant = u.get("uTake", null)
		if tk is Array and tk.size() >= 2:
			m.set_shader_parameter("take0", _v3(tk[0]))
			m.set_shader_parameter("take1", _v3(tk[1]))
		register(m, "veil")
	elif s.begins_with("sky_glow"):
		m = _sm("sky_glow")
		register(m, "sky_glow")
	elif s.begins_with("street_wet"):
		m = _sm("street_wet_w1n")
	elif s == "backdrop_facade" or s == "tower_facade":
		m = _sm("backdrop_facade")
		var tw := s == "tower_facade"
		m.set_shader_parameter("tower", 1.0 if tw else 0.0)
		if tw:
			m.set_shader_parameter("city_heights", _utex(desc, "uCityHeights", ctx))
		register(m, "skyline", {"tower": tw})
	elif s == "backdrop_ground":
		m = _sm("backdrop_ground")
		m.set_shader_parameter("grid", _v4(u.get("uGrid")))
		m.set_shader_parameter("road", _v4(u.get("uRoad")))
		m.set_shader_parameter("major_", _v4(u.get("uMajor")))
		m.set_shader_parameter("river", _v4(u.get("uRiver")))
		register(m, "wet")
	elif s.begins_with("carrier_"):
		m = _sm("carrier")
		m.set_shader_parameter("base_color", _v3(desc.get("color"), Vector3(0.1, 0.1, 0.1)))
		m.set_shader_parameter("rough", float(desc.get("roughness", 0.85)))
		m.set_shader_parameter("metal", float(desc.get("metalness", 0.03)))
		var key := s.substr(8)
		var params := {"grey": [Vector2(7.5, 2.3), 1.0, 0.0, 1.0], "island": [Vector2(3.2, 2.6), 0.6, 0.0, 0.0], "deck": [Vector2(6.0, 4.0), 0.0, 1.0, 0.0]}
		if params.has(key):
			var p: Array = params[key]
			m.set_shader_parameter("plate", p[0]); m.set_shader_parameter("streaks", p[1])
			m.set_shader_parameter("deck", p[2]); m.set_shader_parameter("boot", p[3])
		m.set_shader_parameter("to_local", _carrier_to_local(ctx))
	elif s.begins_with("carpaint_"):
		# carpaint_z9hh = the instanced parked-car paint; the others are per-colour driven-car paints (uFlake)
		var inst: bool = bool((desc.get("userData", {}) as Dictionary).has("uFlake")) and u.has("uFlake") and str(desc.get("id", "")).begins_with("carpaint_inst")
		m = _paint(Color.WHITE if inst else Color(0, 0, 0), _uf(desc, "uFlake", 0.5), false, inst)
		if not inst:
			m.set_shader_parameter("tint", _v3(desc.get("color"), Vector3.ONE))
		else:
			m.set_shader_parameter("tint", Vector3.ONE)
	elif s.begins_with("parked_cars_"):
		if desc.get("maps", null) != null:
			m = _plate(desc, ctx)
		else:
			m = _glass(_v3(desc.get("color")), float(desc.get("opacity", 0.8)), float(desc.get("roughness", 0.03)), float(desc.get("specularIntensity", 1.0)))
	elif s == "car_glass" or s == "car_glass_hi":
		m = _glass(_v3(desc.get("color")), float(desc.get("opacity", 0.8)), float(desc.get("roughness", 0.03)), float(desc.get("specularIntensity", 1.0)))
	elif s.begins_with("car_lamp") or s.begins_with("mesh_veh_"):
		m = car_lamp(_v3(desc.get("color"), Vector3(0.5, 0.5, 0.5)), _v3(desc.get("emissive"), Vector3.ONE), float(desc.get("emissiveIntensity", 0.0)))
	elif s == "car_carbon":
		m = _sm("car_carbon")
		m.set_shader_parameter("weave", _map(desc, "map", ctx))
		m.set_shader_parameter("tint", _v3(desc.get("color"), Vector3(0.1, 0.1, 0.1)))
	elif s == "car_metal":
		return car_metal()
	else:
		return null
	return _finish(m, desc)

# ---- driven-car materials (vehicles phase) ----------------------------------------------------------------------------

static func _paint(color: Color, flake: float, candy: bool, inst: bool) -> ShaderMaterial:
	var m := _sm("car_paint")
	m.set_shader_parameter("tint", Vector3(color.r, color.g, color.b))     # linear
	m.set_shader_parameter("flake_u", flake)
	m.set_shader_parameter("use_inst_flake", 1.0 if inst else 0.0)
	m.set_shader_parameter("candy", 1.0 if candy else 0.0)
	register(m, "paint")
	return m

## Clear-coat paint of one driven car. `color` is LINEAR (descriptor colours already are; for a game colour 0xRRGGBB use
## Color.from_rgba8(...).srgb_to_linear()). Vertex COLOR multiplies, like vertexColors in three.
static func car_paint(color: Color, flake: float = 0.5, candy: bool = false) -> ShaderMaterial:
	return _paint(color, flake, candy, false)

static func _glass(tint: Vector3, opacity: float, rough: float, spec: float) -> ShaderMaterial:
	var m := _sm("car_glass")
	m.set_shader_parameter("tint", tint); m.set_shader_parameter("opacity", opacity)
	m.set_shader_parameter("rough", rough); m.set_shader_parameter("spec", spec)
	return m

static func car_glass(tint: Color = Color(0.0073, 0.0113, 0.0137), opacity: float = 0.8) -> ShaderMaterial:
	return _glass(Vector3(tint.r, tint.g, tint.b), opacity, 0.03, 1.0)

static func car_metal() -> Material:
	var m := StandardMaterial3D.new()
	m.vertex_color_use_as_albedo = true
	m.metallic = 1.0
	m.roughness = 0.28
	return m

static func car_lamp(color: Vector3, emissive: Vector3, k: float = 0.0) -> ShaderMaterial:
	var m := _sm("car_lamp")
	m.set_shader_parameter("base_color", color); m.set_shader_parameter("emit", emissive); m.set_shader_parameter("emit_k", k)
	return m

static func _plate(desc: Dictionary, ctx: Dictionary) -> ShaderMaterial:
	var m := _sm("car_plate")
	m.set_shader_parameter("map", _map(desc, "map", ctx))
	m.set_shader_parameter("rough", float(desc.get("roughness", 0.42)))
	m.set_shader_parameter("metal", float(desc.get("metalness", 0.1)))
	return m

# ---- facades: per-instance data texture --------------------------------------------------------------------------------

## attrs: {iCol, iPar, iExt, iMov: PackedFloat32Array (count * 4)}. Texel 0..3 of row i = iCol, iPar, iExt, iMov of instance i.
static func instance_data_texture(attrs: Dictionary) -> ImageTexture:
	var first: PackedFloat32Array = attrs.get("iCol", PackedFloat32Array())
	var count := first.size() / 4
	var data := PackedFloat32Array()
	data.resize(count * 16)   # (resized again below to a 2048-wide image)
	var names := ["iCol", "iPar", "iExt", "iMov"]
	for k in 4:
		var src: PackedFloat32Array = attrs.get(names[k], PackedFloat32Array())
		for i in count:
			for c in 4:
				data[i * 16 + k * 4 + c] = src[i * 4 + c] if src.size() >= (i + 1) * 4 else 0.0
	# texel (i * 4 + k) lives at x = t % 2048, y = t / 2048 (a long row would exceed the texture size limit)
	var texels := maxi(count, 1) * 4
	var h := (texels + 2047) / 2048
	data.resize(2048 * h * 4)
	var img := Image.create_from_data(2048, h, false, Image.FORMAT_RGBAF, data.to_byte_array())
	return ImageTexture.create_from_image(img)

static func with_instance_data(mat: Material, tex: Texture2D) -> Material:
	var m := mat.duplicate() as ShaderMaterial
	m.set_shader_parameter("idata", tex)
	for e in registered():
		if e["mat"] == mat:
			register(m, e["kind"], e["extra"])
			break
	return m

static func _carrier_to_local(ctx: Dictionary) -> Transform3D:
	var lvl: Dictionary = ctx.get("level", {})
	if lvl.is_empty() and FileAccess.file_exists("res://data/level.json"):
		var j: Variant = JSON.parse_string(FileAccess.get_file_as_string("res://data/level.json"))
		if j is Dictionary:
			lvl = j
	var r: Dictionary = lvl.get("river", {})
	var k: Dictionary = r.get("carrier", {})
	if k.is_empty():
		return Transform3D.IDENTITY
	var heading: float = float(k.get("heading", -PI / 2.0))
	var t := Transform3D(Basis(Vector3.UP, heading + PI / 2.0), Vector3(float(k["x"]), float(r.get("waterY", 0.0)), float(k["z"])))
	return t.affine_inverse()
