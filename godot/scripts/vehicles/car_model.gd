class_name CarModel
extends Node3D
## The real car look: loads the exporter's meshes (godot/data/vehicles/<type>.json + .bin, see PORT.md "Vehicles"), builds the
## body, the two front doors on hinge pivots, four wheels, the supercar's engine and wing, the lamp materials and the real
## lights, and animates them from the Vehicle's state. Port of buildParts / applyLights / ensureHandles / updateVisual /
## setDoor / doorRot of src/vehicles/vehicle.js and of the scuffs of src/vehicles/crash.js.
##
##   var m := CarModel.create(type, color_index)      # null when the type's data is missing (Vehicle then keeps the placeholder)
##   vehicle.set_visual(m)                            # Vehicle.update_visual() calls m.apply_state(vehicle) every frame
##
## Geometry: car frame, +Z forward, +X left (three.js). One single-surface ArrayMesh per exported mesh, cached per type and
## shared by every car of that type. Three.js winding is counter-clockwise, Godot's front face is clockwise: indices are
## swapped on load; uv.v is flipped (v up in three, down in Godot), so image textures sit the way they did.
## Materials: static ones come from WorldMaterials (-> CustomMaterials.make when that exists, else a StandardMaterial3D);
## the per-car ones (paint colour, lamps, number plate, glow, headers) are built here.
## Levels of detail: visibility ranges (near model < 38 m, `lod_mid` beyond, `lod_far` far away), wheels and extras only near.

const DATA := "res://data/vehicles/"
const FAR_MID := 38.0            # the JS switch distance (hi -> lo)
const FAR_FAR := 140.0           # lod_mid -> lod_far (the instanced parked-car model)
const MAX_SCUFFS := 6
const STEER_RATIO := 15.0       # steering wheel turn / road wheel turn
const NEAR_DETAIL := 16.0        # the steering wheel and brake calipers are drawn only this close (design choice)
const FX_RANGE := 45.0           # cars further from the camera than this make no smoke, vapour or skid marks
## Lamp emission per state (emissiveIntensity). Design choice, retuned from the JS table (vehicles/index.json lampStates) for
## Godot's glow: the JS values (head 36, brake 30, reverse 26) blow a lit lamp into one blob of bloom that hides the lamp's
## shape. These keep a lit brake lamp clearly brighter than the tail lamp beside it (about 5x, as on a real car) while the
## lens structure stays readable.
const LAMP_K := {"head": 9.0, "drl": 3.2, "drl_day": 2.4, "park": 2.4, "tail": 1.7, "brake": 8.0, "brake_tail": 1.2,
	"rev": 6.5, "plate": 3.0, "plate_mat": 0.6, "ind": 6.0, "taxi": 2.2}
## In daylight the lamps' real lights (the red pool behind a braking car, reverse light, tail glow) are a few percent of
## the sun's light on the road: scaled to this (design choice; the JS lights them the same day and night)
const DAY_LIGHT := 0.06
## indicator blink: 1.5 Hz, half on (the usual 60-120 flashes a minute)
const BLINK_PERIOD := 0.66
const CUSTOM_PATH := "res://scripts/materials/custom_materials.gd"

# lamp slots and the emissive each takes (vehicles/index.json lampStates)
const LAMP_SLOTS: Array[String] = ["lamp_head", "lamp_drl", "lamp_tail", "lamp_brake", "lamp_rev", "lamp_ind", "lamp_plate",
	"taxi_sign", "lb_red", "lb_red2", "lb_blue", "lb_blue2", "lb_white"]

static var _index: Dictionary = {}
static var _types: Dictionary = {}          # type -> TypeData dictionary
static var _materials: Dictionary = {}      # materials.json
static var _mat_cache: Dictionary = {}      # per-type shared materials, id -> Material
static var _custom: Script = null
static var _custom_checked: bool = false
static var _glare_tex: Texture2D
static var _scuff_tex: Texture2D
static var _tod: Node = null
static var _tod_day: bool = false
static var _tod_vehicle_gain: float = 1.0
static var _tod_search_at: int = 0
static var stats := {"types_loaded": 0, "meshes": 0, "load_ms": 0}

# ---- per car state ----------------------------------------------------------------------------
var type: String = "sedan"
var color_index: int = 0
var plate_index: int = 0
var data: Dictionary                      # the TypeData (json, meshes, ...)
var spec: Dictionary
var chassis: Node3D
var hi: Node3D
var lo: Node3D
var door_piv: Dictionary = {}             # "L"/"R" -> Node3D
var door_ang: Dictionary = {"L": -1.0, "R": -1.0}
var wheel_nodes: Array[Dictionary] = []   # {pivot, spin, base, front, sign, r, hi: Array[MeshInstance3D]}
var extras: Dictionary = {}               # name -> Node3D
var lamp_mats: Dictionary = {}            # slot -> Material (per car; car_lamp ShaderMaterial or StandardMaterial3D)
var plate_mats: Array[StandardMaterial3D] = []
var paint_mat: Material
var _t: float = 0.0
var _last_ms: int = 0
var _siren_t: float = 0.0
var _heat: float = 0.0
var _wing_a: float = 0.0
var _lights: Dictionary = {}              # lazily created light handles
var _glare: Dictionary = {}               # name -> Array[Sprite3D]
var _lit: Dictionary = {}                 # what applyLights decided this frame (head, brake, red, blue, tail, reverse)
var _scuffs: Array[MeshInstance3D] = []
var _anchors: Dictionary
var _has_state: bool = false

static var _seq: int = 0

# ===========================================================================================
# construction
# ===========================================================================================

## The model for a vehicle type, or null if its export is missing.
static func create(p_type: String, p_color_index: int = 0, p_plate: int = -1) -> CarModel:
	var d := _type_data(p_type)
	if d.is_empty():
		return null
	var m := CarModel.new()
	m.name = "CarModel_" + p_type
	m.type = p_type
	m.color_index = p_color_index
	m.plate_index = p_plate if p_plate >= 0 else int(randi() % 64)
	m.data = d
	m._build()
	return m

static func is_available(p_type: String) -> bool:
	return FileAccess.file_exists(DATA + p_type + ".json") and FileAccess.file_exists(DATA + p_type + ".bin")

static func palette() -> Array:
	_ensure_index()
	return _index.get("colors", [])

static func _json(path: String) -> Variant:
	var s := FileAccess.get_file_as_string(path)
	if s == "":
		return null
	return JSON.parse_string(s)

static func _ensure_index() -> void:
	if not _index.is_empty():
		return
	var v: Variant = _json(DATA + "index.json")
	_index = v if v is Dictionary else {"colors": [], "lights": {}, "lampStates": {}}
	var mj: Variant = _json("res://data/materials.json")
	_materials = mj if mj is Dictionary else {}

static func _type_data(t: String) -> Dictionary:
	_ensure_index()
	if _types.has(t):
		return _types[t]
	if not is_available(t):
		_types[t] = {}
		return {}
	var t0 := Time.get_ticks_msec()
	var j: Dictionary = _json(DATA + t + ".json")
	var bin := FileAccess.get_file_as_bytes(DATA + t + ".bin")
	var metas: Array = j["meshes"]
	var built: Array = []     # index -> {mesh: ArrayMesh, slot, material, role...}
	for i in metas.size():
		var mt: Dictionary = metas[i]
		built.append({"mesh": _make_mesh(bin, mt), "slot": String(mt.get("slot", "")), "material": String(mt["material"]),
			"role": String(mt["role"]), "door": String(mt.get("door", "")), "axle": String(mt.get("axle", "")),
			"part": String(mt.get("part", "")), "extra": String(mt.get("extra", ""))})
	# the body with both doors shut, one mesh per material slot: what a car shows unless a door is open (saves the twelve
	# door draws of the split model on every near car)
	var by_slot: Dictionary = {}
	for b in built:
		if b.role == "body" or b.role == "door":
			if not by_slot.has(b.slot):
				by_slot[b.slot] = {"meshes": [], "material": b.material}
			by_slot[b.slot].meshes.append(b.mesh)
	var shut: Array = []
	for slot in by_slot:
		var e: Dictionary = by_slot[slot]
		shut.append({"mesh": _merge(e.meshes), "slot": slot, "material": e.material, "role": "body", "door": "", "axle": "", "part": "", "extra": ""})
	var d := {"json": j, "built": built, "shut": shut}
	_types[t] = d
	stats.types_loaded += 1
	stats.meshes += metas.size()
	stats.load_ms += Time.get_ticks_msec() - t0
	return d

## several single-surface meshes (same vertex format) -> one
static func _merge(list: Array) -> ArrayMesh:
	if list.size() == 1:
		return list[0]
	var out: Array = []
	out.resize(Mesh.ARRAY_MAX)
	var keys := [Mesh.ARRAY_VERTEX, Mesh.ARRAY_NORMAL, Mesh.ARRAY_TEX_UV, Mesh.ARRAY_COLOR]
	var idx := PackedInt32Array()
	var base := 0
	var arrs: Array = []
	var has := {}
	for m in list:
		var a: Array = (m as ArrayMesh).surface_get_arrays(0)
		arrs.append(a)
		for k in keys:
			if a[k] != null:
				has[k] = true
	for a in arrs:
		var n := (a[Mesh.ARRAY_VERTEX] as PackedVector3Array).size()
		for k in keys:
			if not has.has(k):
				continue
			var src: Variant = a[k]
			if src == null:       # a mesh without this attribute: pad it (no uv -> 0, no colour -> white)
				if k == Mesh.ARRAY_TEX_UV:
					src = PackedVector2Array(); src.resize(n)
				else:
					src = PackedColorArray(); src.resize(n); src.fill(Color.WHITE)
			if out[k] == null:
				out[k] = src.duplicate()
			else:
				out[k].append_array(src)
		var ii: PackedInt32Array = a[Mesh.ARRAY_INDEX]
		for i in ii.size():
			idx.append(ii[i] + base)
		base += n
	out[Mesh.ARRAY_INDEX] = idx
	var am := ArrayMesh.new()
	am.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, out)
	return am

## one exported mesh -> a single-surface ArrayMesh (counter-clockwise -> clockwise, uv.v flipped)
static func _make_mesh(bin: PackedByteArray, mt: Dictionary) -> ArrayMesh:
	var n: int = int(mt["vertexCount"])
	var offs := {}
	for a in mt["attributes"]:
		offs[a["name"]] = int(a["offset"])
	var pos := bin.slice(offs["position"], offs["position"] + n * 12).to_vector3_array()
	var nor := bin.slice(offs["normal"], offs["normal"] + n * 12).to_vector3_array()
	var arrays: Array = []
	arrays.resize(Mesh.ARRAY_MAX)
	arrays[Mesh.ARRAY_VERTEX] = pos
	arrays[Mesh.ARRAY_NORMAL] = nor
	if offs.has("uv"):
		var uv := bin.slice(offs["uv"], offs["uv"] + n * 8).to_vector2_array()
		for i in n:
			uv[i].y = 1.0 - uv[i].y
		arrays[Mesh.ARRAY_TEX_UV] = uv
	if offs.has("color"):
		var cf := bin.slice(offs["color"], offs["color"] + n * 12).to_float32_array()
		var col := PackedColorArray()
		col.resize(n)
		for i in n:
			col[i] = Color(cf[i * 3], cf[i * 3 + 1], cf[i * 3 + 2], 1.0)
		arrays[Mesh.ARRAY_COLOR] = col
	var ic: int = int(mt["indexCount"])
	var io: int = int(mt["index"]["offset"])
	var idx := PackedInt32Array()
	idx.resize(ic)
	if String(mt["index"]["type"]) == "u16":
		for t in ic / 3:
			var o := io + t * 6
			idx[t * 3] = bin.decode_u16(o)
			idx[t * 3 + 1] = bin.decode_u16(o + 4)
			idx[t * 3 + 2] = bin.decode_u16(o + 2)
	else:
		for t in ic / 3:
			var o := io + t * 12
			idx[t * 3] = bin.decode_u32(o)
			idx[t * 3 + 1] = bin.decode_u32(o + 8)
			idx[t * 3 + 2] = bin.decode_u32(o + 4)
	arrays[Mesh.ARRAY_INDEX] = idx
	var am := ArrayMesh.new()
	am.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays)
	return am

# ---- materials ------------------------------------------------------------------------------

static func _srgb(a: Array) -> Color:
	return Color(a[0], a[1], a[2]).linear_to_srgb()      # StandardMaterial3D colours are sRGB

static func _desc(id: String) -> Dictionary:
	_ensure_index()
	return _materials.get(id, {})

## a StandardMaterial3D from a descriptor (the per-car materials: lamps, paint, plates, glow)
static func _std(d: Dictionary) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.resource_name = String(d.get("id", ""))
	var alb := _srgb(d.get("color", [1, 1, 1]))
	alb.a = float(d.get("opacity", 1.0))
	m.albedo_color = alb
	if d.get("family", "standard") == "basic":
		m.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	else:
		m.roughness = float(d.get("roughness", 1.0))
		m.metallic = float(d.get("metalness", 0.0))
		var e: Array = d.get("emissive", [0, 0, 0])
		m.emission_enabled = true
		m.emission = _srgb(e)
		m.emission_energy_multiplier = 0.0
		if float(d.get("clearcoat", 0.0)) > 0.0:
			m.clearcoat_enabled = true
			m.clearcoat = float(d["clearcoat"])
			m.clearcoat_roughness = float(d.get("clearcoatRoughness", 0.1))
		m.metallic_specular = clampf(float(d.get("specularIntensity", 1.0)) * 0.5, 0.0, 1.0)
	if d.get("vertexColors", false):
		m.vertex_color_use_as_albedo = true
		m.vertex_color_is_srgb = false
	return m

static func _shared_material(id: String) -> Material:
	if _mat_cache.has(id):
		return _mat_cache[id]
	var m: Material = WorldMaterials.get_material(id)
	_mat_cache[id] = m
	return m

static func _custom_script() -> Script:
	if not _custom_checked:
		_custom_checked = true
		if ResourceLoader.exists(CUSTOM_PATH):
			_custom = load(CUSTOM_PATH) as Script
	return _custom

static func _custom_has(method: String) -> bool:
	var s := _custom_script()
	if s == null:
		return false
	for md in s.get_script_method_list():
		if md["name"] == method:
			return true
	return false

## the paint material of palette colour `idx`: CustomMaterials.car_paint when the shader port provides it, else a
## clear-coated StandardMaterial3D. The colour is the palette's sRGB hex (display colour).
static func make_paint(idx: int) -> Material:
	var pal := palette()
	var e: Dictionary = pal[posmod(idx, pal.size())] if pal.size() > 0 else {"hex": 0x808080, "flake": 0.5}
	var hex: int = int(e["hex"])
	var srgb := Color(((hex >> 16) & 255) / 255.0, ((hex >> 8) & 255) / 255.0, (hex & 255) / 255.0)
	var flake: float = float(e.get("flake", 0.5))
	var candy: bool = bool(e.get("candy", false))
	if _custom_has("car_paint"):
		var cm: Variant = _custom_script().call("car_paint", srgb.srgb_to_linear(), flake, candy)
		if cm is Material:
			return cm
	var m := StandardMaterial3D.new()
	m.resource_name = "paint_" + String(e.get("name", "x"))
	m.albedo_color = srgb
	m.metallic = 0.2 + 0.4 * flake
	m.metallic_specular = 0.6
	m.roughness = 0.4 - 0.12 * flake
	m.clearcoat_enabled = true
	m.clearcoat = 1.0
	m.clearcoat_roughness = 0.07
	m.vertex_color_use_as_albedo = true
	m.vertex_color_is_srgb = false
	return m

func _lamp_material(slot: String, id: String) -> Material:
	var d := _desc(id)
	if slot != "glow" and slot != "hot" and d.get("family", "") == "physical" and _custom_has("car_lamp"):
		var c: Array = d.get("color", [0.5, 0.5, 0.5])
		var e: Array = d.get("emissive", [1, 1, 1])
		var sm: Variant = _custom_script().call("car_lamp", Vector3(c[0], c[1], c[2]), Vector3(e[0], e[1], e[2]), 0.0)
		if sm is ShaderMaterial:
			# the lamp's inner structure (car_lamp.gdshader): light-guide bars in the tail, brake, running, reverse and
			# indicator lamps, a faceted reflector round each headlamp's centre; none for a car whose model has its
			# lamps' insides (the export's lampsModelled: tools/cars)
			var mat := sm as ShaderMaterial
			if _lamps_modelled:
				return mat
			if slot in ["lamp_tail", "lamp_brake", "lamp_drl", "lamp_rev", "lamp_ind"]:
				mat.set_shader_parameter("structure", 1)
			elif slot == "lamp_head":
				var h: Array = _anchors["head"][0]
				mat.set_shader_parameter("structure", 2)
				mat.set_shader_parameter("centre", Vector3(float(h[0]), float(h[1]), float(h[2])))
			return mat
		if sm is Material:
			return sm
	var m := _std(d)
	m.resource_name = slot
	return m

# ---- build ---------------------------------------------------------------------------------

func _build() -> void:
	var j: Dictionary = data["json"]
	spec = j["spec"]
	_anchors = j["anchors"]
	_lamps_modelled = bool(j.get("lampsModelled", false))
	_seq += 1
	_siren_t = _seq * 0.37
	paint_mat = make_paint(color_index)
	chassis = Node3D.new()
	chassis.name = "chassis"
	add_child(chassis)
	hi = Node3D.new()
	hi.name = "hi"
	chassis.add_child(hi)
	lo = Node3D.new()
	lo.name = "lo"
	chassis.add_child(lo)
	var built: Array = data["built"]
	# body, in the car frame: the doors-shut model (one mesh per material), and the split one (body without the doors, the
	# two front doors on hinge pivots) shown only while a door is open
	_dirt = 0.12 + 0.6 * fposmod(plate_index * 0.618034, 1.0)     # how dirty this car is (design choice: 0.12 .. 0.72)
	hi_shut = Node3D.new()
	hi_shut.name = "shut"
	hi.add_child(hi_shut)
	for b in data["shut"]:
		_add_mesh(hi_shut, b, "hi")
	hi_split = Node3D.new()
	hi_split.name = "split"
	hi_split.visible = false
	hi.add_child(hi_split)
	for b in built:
		if b.role == "body":
			_add_mesh(hi_split, b, "hi")
	# the front doors on hinge pivots (the hinge line through (xHinge, yHinge, zHinge))
	var D: Dictionary = _anchors["door"]
	for side in ["L", "R"]:
		var sg := 1.0 if side == "L" else -1.0
		var hinge := Vector3(sg * float(D["xHinge"]), float(D.get("yHinge", 0.0)), float(D["zHinge"]))
		var piv := Node3D.new()
		piv.name = "door_" + side
		piv.position = hinge
		var inner := Node3D.new()
		inner.name = "inner"
		inner.position = -hinge
		piv.add_child(inner)
		hi_split.add_child(piv)
		door_piv[side] = piv
		for b in built:
			if b.role == "door" and b.door == side:
				_add_mesh(inner, b, "hi")
	# extras: the supercar's engine and wing, pivoting where the export says
	for ex in j.get("extras", []):
		var g := Node3D.new()
		g.name = String(ex["name"])
		var pv := Vector3(ex["pivot"][0], ex["pivot"][1], ex["pivot"][2])
		g.position = pv
		hi.add_child(g)
		extras[g.name] = g
		for mi in ex["meshes"]:
			var mesh := _add_mesh(g, built[int(mi)], "cabin" if g.name == "steer" else "hi")
			if mesh:
				mesh.position = -pv
	if extras.has("steer"):
		# the steering wheel turns about its column: the axis tilts back by the column rake (anchors.steer[3])
		var st: Array = _anchors.get("steer", [0, 0, 0, 0.42])
		_steer_axis = Vector3(0.0, sin(float(st[3])), cos(float(st[3]))).normalized()
	# levels of detail
	for lod in j.get("lods", []):
		var is_far := String(lod["name"]) == "lod_far"
		for mi in lod["meshes"]:
			var mesh := _add_mesh(lo, built[int(mi)], "far" if is_far else "mid")
			if mesh:
				mesh.visible = true
	# wheels
	var wm: Dictionary = j["wheelMeshes"]
	var sc: Dictionary = j.get("steer", {})
	for wp in j["wheelPlacements"]:
		var pivot := Node3D.new()
		pivot.name = "wheel"
		var wr: float = float(wp["radius"])
		pivot.position = Vector3(float(wp["x"]), wr, float(wp["z"]))
		var base: float = float(wp["baseYaw"])
		pivot.rotation.y = base
		var spin := Node3D.new()
		pivot.add_child(spin)
		var parts: Dictionary = wm.get(String(wp["axle"]), {})
		var his: Array[MeshInstance3D] = []
		for part in parts:
			var b: Dictionary = built[int(parts[part])]
			var host: Node3D = pivot if part == "caliper" else spin     # the caliper steers but does not spin
			var mi := _add_mesh(host, b, "cabin" if part == "caliper" else "wheel")
			if mi:
				his.append(mi)
		add_child(pivot)
		wheel_nodes.append({"pivot": pivot, "spin": spin, "base": base, "front": bool(wp["front"]), "sign": float(wp["spinSign"]), "r": wr, "meshes": his})
	_vis_lock = float(sc.get("visLock", 1.0))
	# the shadow of the floor pan and the tyres' contact patches on the road (the JS ao blob, reshaped)
	_add_contact_shadow()
	_apply_lamps(0.0)
	_apply_instance_params()

var _vis_lock: float = 1.0
var _lamps_modelled := false     # the model has reflectors and lenses: the lamp shader adds no inner structure
var _steer_axis: Vector3 = Vector3(0, 0.4, 0.9).normalized()
var hi_shut: Node3D
var hi_split: Node3D
var _dirt: float = 0.3
var _dents: Array[Vector4] = []
var _shader_meshes: Array[GeometryInstance3D] = []    # meshes whose shader takes the dirt / dent instance uniforms
var _last_spin := 0.0
var _spray_distance := 0.0

# Design: low amplitude road undulations in metres. Both axles encounter the
# same surface profile. This offsets the sprung body only, never the tyres.
func _road_height(v: Vehicle, axle: float) -> float:
	var pt := v.to_world(0.0, 0.0, axle)
	return 0.009 * sin(pt.x * 0.69 + pt.z * 0.83) + 0.005 * sin(pt.x * 1.36 - pt.z * 1.18)

var _fx_acc: Dictionary = {"smoke": 0.0, "vapour": 0.0, "engine": 0.0}
var _ind_t: float = 0.0

## a MeshInstance3D for exported mesh `b` under `parent`; `tier`: hi | mid | far | wheel (sets the visibility range)
func _add_mesh(parent: Node3D, b: Dictionary, tier: String) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	var slot: String = b.slot
	mi.name = slot if slot != "" else (String(b.part) if b.part != "" else "mesh")
	mi.mesh = b.mesh
	var mat := _material_for(b, tier)
	mi.material_override = mat
	var no_shadow := slot in ["glass", "tint", "decal", "glow", "plate", "plate_r", "clear", "badge", "lens"] or slot.begins_with("lamp") or slot.begins_with("lb_")
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF if no_shadow else GeometryInstance3D.SHADOW_CASTING_SETTING_ON
	if slot == "glass":
		mi.sorting_offset = 0.0
	match tier:
		"hi", "wheel":
			mi.visibility_range_end = FAR_MID
			mi.visibility_range_end_margin = 2.0
		"cabin":
			# the steering wheel and the brake calipers: too small to see beyond a few car lengths, and kept out of the shadow pass
			mi.visibility_range_end = NEAR_DETAIL
			mi.visibility_range_end_margin = 1.0
			mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		"mid":
			mi.visibility_range_begin = FAR_MID
			mi.visibility_range_begin_margin = 2.0
			mi.visibility_range_end = FAR_FAR
			mi.visibility_range_end_margin = 6.0
			mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON if not no_shadow else mi.cast_shadow
		"far":
			mi.visibility_range_begin = FAR_FAR
			mi.visibility_range_begin_margin = 6.0
	parent.add_child(mi)
	if mat is ShaderMaterial and ((mat as ShaderMaterial).shader == _paint_shader() or (mat as ShaderMaterial).shader == _glass_shader()):
		_shader_meshes.append(mi)
	return mi

static func _paint_shader() -> Shader:
	return load("res://shaders/custom/car_paint.gdshader")

static func _glass_shader() -> Shader:
	return load("res://shaders/custom/car_glass.gdshader")

## the per-car instance uniforms of the paint and glass: how dirty, and the dents
func _apply_instance_params() -> void:
	for mi in _shader_meshes:
		mi.set_instance_shader_parameter("dirt", _dirt)
		for i in 4:
			mi.set_instance_shader_parameter("dent%d" % i, _dents[i] if i < _dents.size() else Vector4.ZERO)

func _material_for(b: Dictionary, tier: String) -> Material:
	var id: String = b.material
	var slot: String = b.slot
	if b.part == "caliper" and id.begins_with("carpaint"):
		return _caliper_material()          # (the export falls back to the paint; a caliper is cast iron)
	if id.begins_with("carpaint"):
		return paint_mat
	if slot in LAMP_SLOTS or slot == "glow" or slot == "hot":
		if not lamp_mats.has(slot):
			lamp_mats[slot] = _lamp_material(slot, id)
		return lamp_mats[slot]
	if slot == "plate" or slot == "plate_r" or id.begins_with("veh_plate") or (tier == "far" and slot == "plate"):
		return _plate_material(id, slot == "plate_r")
	return _shared_material(id)

func _plate_material(id: String, lit: bool) -> Material:
	var key := "plate_r" if lit else "plate"
	if lamp_mats.has(key):
		return lamp_mats[key]
	var m := _std(_desc(id))
	var d := _desc(id)
	var maps: Dictionary = d.get("maps", {})
	if maps.has("map"):
		m.albedo_texture = WorldMaterials.texture(String(maps["map"]["tex"]))
		m.texture_filter = BaseMaterial3D.TEXTURE_FILTER_LINEAR_WITH_MIPMAPS_ANISOTROPIC
		m.texture_repeat = false
	# the plate meshes' uv cover one plate of the 8x8 atlas (plateGeometry in src/vehicles/index.js)
	var col := plate_index % 8
	var row := (plate_index / 8) % 8
	m.uv1_scale = Vector3(1.0 / 8.0, 1.0 / 8.0, 1.0)
	m.uv1_offset = Vector3(col / 8.0, row / 8.0, 0.0)
	m.emission_energy_multiplier = 0.0
	lamp_mats[key] = m
	return m

static func _caliper_material() -> Material:
	if not _mat_cache.has("_caliper"):
		var m := StandardMaterial3D.new()
		m.resource_name = "caliper"
		m.albedo_color = Color(0.16, 0.16, 0.17)
		m.vertex_color_use_as_albedo = true
		m.vertex_color_is_srgb = false
		m.metallic = 0.55
		m.roughness = 0.55
		_mat_cache["_caliper"] = m
	return _mat_cache["_caliper"]

func _add_contact_shadow() -> void:
	var key := "_ao_" + type
	var mat: ShaderMaterial = _mat_cache.get(key)
	var W: float = float(spec["W"])
	var L: float = float(spec["L"])
	var size := Vector2(W + 0.7, L + 0.6)
	if mat == null:
		mat = ShaderMaterial.new()
		mat.shader = load("res://shaders/custom/car_ao.gdshader")
		mat.render_priority = -5
		var wp: Array = data["json"]["wheelPlacements"]
		var zf := -1e9
		var zr := 1e9
		var xw := 0.0
		for w in wp:
			zf = maxf(zf, float(w["z"]))
			zr = minf(zr, float(w["z"]))
			xw = maxf(xw, absf(float(w["x"])))
		var tw: float = float(spec.get("tw", 0.23))
		mat.set_shader_parameter("size", size)
		mat.set_shader_parameter("pan", Vector2(W * 0.5 - 0.12, L * 0.5 - 0.3))
		mat.set_shader_parameter("wheels", Vector4(xw, zf, xw, zr))
		mat.set_shader_parameter("tyre", Vector2(tw * 0.5, 0.12))
		_mat_cache[key] = mat
	var mi := MeshInstance3D.new()
	mi.name = "contact_shadow"
	var q := PlaneMesh.new()
	q.size = size
	mi.mesh = q
	mi.material_override = mat
	mi.position.y = 0.014
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	mi.visibility_range_end = 70.0
	add_child(mi)

# ===========================================================================================
# per frame
# ===========================================================================================

static func _find_tod(n: Node, depth: int) -> Node:
	if n is TimeOfDay:
		return n
	if depth <= 0:
		return null
	for c in n.get_children():
		var r := _find_tod(c, depth - 1)
		if r:
			return r
	return null

func _read_tod() -> void:
	if _tod != null and is_instance_valid(_tod):
		var p: Dictionary = (_tod as TimeOfDay).preset
		_tod_day = not bool(p.get("headlights", true)) if not p.is_empty() else false
		_tod_vehicle_gain = float(p.get("lights", {}).get("vehicle", 1.0)) if not p.is_empty() else 1.0
		return
	var now := Time.get_ticks_msec()
	if now < _tod_search_at or not is_inside_tree():
		return
	_tod_search_at = now + 2000
	_tod = _find_tod(get_tree().root, 4)

## Called by Vehicle.update_visual() every frame.
func apply_state(v: Vehicle) -> void:
	var now := Time.get_ticks_msec()
	var dt := 0.0 if _last_ms == 0 else minf(0.1, (now - _last_ms) * 0.001)
	_last_ms = now
	_t = now * 0.001
	var p := v.ph
	# body on its springs
	chassis.rotation.z = v.roll + v.rock
	chassis.rotation.x = v.pitch
	chassis.position.y = v.bob * 0.55
	# doors: the split model only while one is open
	var open := false
	for side in ["L", "R"]:
		var a: float = v.door_a[side]
		open = open or a > 0.0005
		if a != door_ang[side]:
			door_ang[side] = a
			var r := door_rot(side, a)
			(door_piv[side] as Node3D).rotation = Vector3(r.x, r.y, 0.0)
	if hi_split.visible != open:
		hi_split.visible = open
		hi_shut.visible = not open
	# the steering wheel: about 15:1 from the road wheels to the rim (a typical rack ratio), so a full lock is about 1.5 turns
	if extras.has("steer"):
		(extras["steer"] as Node3D).basis = Basis(_steer_axis, -p.steer * STEER_RATIO)     # (+steer = left: the rim turns anticlockwise as the driver sees it)
	# extras: the engine trembles at idle, the wing tips up as an air brake
	if extras.has("engine"):
		var eg: Node3D = extras["engine"]
		var run: bool = (not v.parked) and (v.driver != null or absf(p.vx) > 0.2)
		var rev := 1.0 + minf(1.0, absf(p.vx) / 30.0)
		eg.position.y = 0.0013 * sin(_t * 88.0 * rev) if run else 0.0
		eg.rotation.z = 0.0028 * sin(_t * 61.0 * rev + 1.0) if run else 0.0
	if extras.has("wing"):
		var up := 1.0 if (bool(_lit.get("braking", false)) and not v.controls.handbrake and p.vx > 12.0) else 0.0
		_wing_a += (up - _wing_a) * (1.0 - exp(-dt * 7.0))
		(extras["wing"] as Node3D).rotation.x = _wing_a * 0.5
	# Each wheel travels a different arc in a turn. Use the simulation's integrated
	# travel (also supplied by traffic) so the visual LOD update rate is irrelevant.
	var travel := (p.spin - _last_spin) * float(spec.wr)
	_last_spin = p.spin
	var tangent := tan(p.steer * _vis_lock)
	var flex := smoothstep(1.0, 9.0, absf(p.vx)) * (1.0 - 0.7 * smoothstep(23.0, 50.0, absf(p.vx)))
	if flex > 0.0:
		var front_ride := _road_height(v, v.wheel_pos[0].y) * flex
		var rear_ride := _road_height(v, v.wheel_pos[2].y) * flex
		chassis.rotation.x += (rear_ride - front_ride) / float(spec.wb)
		chassis.position.y += (front_ride + rear_ride) * 0.5
	# wheels: follow the ground, steer, spin
	for i in 4:
		var w: Dictionary = wheel_nodes[i]
		var pivot: Node3D = w.pivot
		pivot.position.y = float(w.r) + (v.gy[i] - v.pos.y)
		var ratio := maxf(0.4, 1.0 - pivot.position.x * tangent / float(spec.wb))
		var turn := atan2(tangent, ratio) if w.front else 0.0
		pivot.rotation.y = float(w.base) + turn
		if w.front or not v.controls.handbrake:
			var step := travel * ratio / (cos(turn) * float(w.r))
			(w.spin as Node3D).rotation.x += float(w.sign) * (step + (0.0 if w.front else p.wheelspin * dt * 60.0))
	_apply_lamps_vehicle(v, dt)
	_effects(v, dt)

## Smoke, vapour and skid marks (VehicleFx), only for cars near the camera:
##   tyre smoke + skid marks   a wheel sliding sideways (slip angle past ~8 degrees at speed), the rear wheels locked by the
##                             handbrake while moving, or the driven wheels spinning up at a launch; hard braking leaves
##                             faint marks (the cars have anti-lock brakes, VehiclePhysics: no locked fronts)
##   exhaust vapour            a trickle at idle, more under throttle; denser at night (cold air)
##   engine smoke              health under 40: grey, then black as it falls
func _effects(v: Vehicle, dt: float) -> void:
	if dt <= 0.0 or not is_inside_tree():
		return
	var cam := get_viewport().get_camera_3d()
	if cam == null or cam.global_position.distance_squared_to(v.pos) > FX_RANGE * FX_RANGE:
		_end_marks()
		return
	var fx := VehicleFx.of(self)
	if fx == null or not fx.is_inside_tree():
		return
	var p := v.ph
	var c := v.controls
	var sp := absf(p.vx)
	var wp: Array = data["json"]["wheelPlacements"]
	var tw: float = float(spec.get("tw", 0.23))
	# Rear-tyre mist is emitted by distance, never by frame count. Use the same
	# puddle field as the asphalt shader. Cars on traffic paths can be "parked".
	var wet := smoothstep(0.35, 0.95, MaterialLibrary.get_wetness())
	if wet > 0.0 and sp > 5.0 and cam.global_position.distance_squared_to(v.pos) < 42.0 * 42.0:
		_spray_distance += sp * dt
		if _spray_distance >= 0.7:
			_spray_distance = fmod(_spray_distance, 0.7)
			for i in [2, 3]:
				var patch := v.to_world(float(wp[i].x), 0.08, float(wp[i].z) - 0.21)
				var depth := MaterialLibrary.puddle_at(patch.x, patch.z)
				var amount := wet * smoothstep(5.0, 23.0, sp) * (0.36 + 0.64 * depth)
				fx.spray(patch, v.vel, signf(float(wp[i].x)), amount)
	var any_smoke := 0.0
	for i in 4:
		var w: Dictionary = wp[i]
		var front: bool = bool(w["front"])
		var k := 0.0
		if v.parked or sp < 1.2:
			k = 0.0
		elif front:
			k = clampf((p.slip_f - 0.14) / 0.25, 0.0, 1.0)
			if c.brake > 0.85 and sp > 12.0:
				k = maxf(k, 0.25)
		else:
			k = clampf((p.slip_r - 0.13) / 0.22, 0.0, 1.0)
			if c.handbrake and sp > 2.5:
				k = maxf(k, clampf(sp / 12.0, 0.4, 1.0))
		if not front and p.wheelspin > 0.15:
			k = maxf(k, clampf(p.wheelspin / 1.5, 0.3, 1.0))
		var at := v.to_world(float(w["x"]), 0.0, float(w["z"]))
		fx.mark(get_instance_id() * 4 + i, at, tw * 0.9, k)
		if k > 0.25 and not front:
			any_smoke = maxf(any_smoke, k)
			_fx_acc.smoke += dt * 22.0 * k
			while _fx_acc.smoke >= 1.0:
				_fx_acc.smoke -= 1.0
				fx.smoke(at, v.vel, k)
	if any_smoke <= 0.0:
		_fx_acc.smoke = 0.0
	# exhaust: the tailpipes sit low at the rear corners of the valance (details.js addFascia)
	# (traffic moves its cars on rails as "parked" ones with their lamps on: a lit car has its engine running)
	if (not v.parked and (v.driver != null or sp > 0.2)) or bool(v.light_state.head):
		var night := not _tod_day
		var load := clampf(c.throttle, 0.0, 1.0)
		var rate := (4.0 if v.driver != null else 2.0) + 14.0 * load
		_fx_acc.vapour += dt * rate
		var px: float = float(_anchors.get("W2", 0.9)) - 0.32
		var pz: float = float(_anchors.get("zR", -2.3)) - 0.05
		while _fx_acc.vapour >= 1.0:
			_fx_acc.vapour -= 1.0
			var sd := 1.0 if randf() < 0.5 else -1.0
			var back := v.to_world(0.0, 0.0, -1.0) - v.pos
			fx.vapour(v.to_world(sd * px, 0.27, pz), v.vel + back * (1.2 + 2.0 * load), (0.25 + 0.6 * load) * (1.0 if night else 0.45))
	# a badly damaged engine smokes from under the bonnet
	if v.health < 40.0:
		var hk := clampf((40.0 - v.health) / 40.0, 0.0, 1.0)
		_fx_acc.engine += dt * (5.0 + 10.0 * hk)
		while _fx_acc.engine >= 1.0:
			_fx_acc.engine -= 1.0
			fx.engine_smoke(v.to_world(0.0, float(spec["H"]) * 0.62, float(_anchors.get("zF", 2.3)) - 0.75), v.vel, hk)

func _end_marks() -> void:
	if not is_inside_tree():
		return
	var fx: VehicleFx = VehicleFx._by_tree.get(get_tree().get_instance_id())
	if fx != null and is_instance_valid(fx):
		for i in 4:
			fx.mark(get_instance_id() * 4 + i, Vector3.ZERO, 0.0, 0.0)

## how a door turns for an opening angle (Vehicle.doorRot): about the upright hinge line, or ('up' hinge, the supercar's)
## mostly upward about the cross axis with a little outward swing
func door_rot(side: String, a: float) -> Vector2:
	var sg := 1.0 if side == "L" else -1.0
	if String(_anchors["door"].get("hinge", "")) == "up":
		return Vector2(a * 1.03, -sg * a * 0.11)
	return Vector2(0.0, -sg * a)

## The anchors the player's seat and the door handles use (car frame).
func anchor(name: String) -> Variant:
	return _anchors.get(name)

func _emis(slot: String, energy: float) -> void:
	var m: Material = lamp_mats.get(slot)
	if m is BaseMaterial3D:
		(m as BaseMaterial3D).emission_energy_multiplier = energy
	elif m is ShaderMaterial:
		(m as ShaderMaterial).set_shader_parameter("emit_k", energy)

func _apply_lamps(dt: float) -> void:
	# all off (a freshly built model)
	for s in lamp_mats:
		if s == "glow":
			(lamp_mats[s] as BaseMaterial3D).albedo_color = Color(0.02, 0.02, 0.02).linear_to_srgb()
		else:
			_emis(s, 0.0)

## applyLights(dt) of the JS: the lamp materials, then the real lights
func _apply_lamps_vehicle(v: Vehicle, dt: float) -> void:
	_read_tod()
	var day := _tod_day
	var ls: Dictionary = v.light_state
	var head: bool = bool(ls.head) and not day
	var park: bool = bool(ls.park) and not day
	var cabin: bool = bool(ls.cabin) and not day
	var hazard: bool = bool(ls.hazard)
	var siren: bool = bool(ls.siren)
	var p := v.ph
	var c := v.controls
	var awake := not v.parked
	var greet := false
	if spec.has("bay") and not day:
		greet = false     # (the show-car greeting needs the player's position: not wired here)
	var brake: bool = bool(ls.brake) or (awake and (c.brake > 0.05 or c.handbrake or (c.throttle * p.vx < 0.0 and absf(p.vx) > 0.6)))
	var reverse: bool = bool(ls.reverse) or (awake and p.vx < -0.3 and c.throttle < 0.0)
	var tail_on := head or park or greet
	var k := 1.0
	if v.flicker > 0.0 and sin(_t * 53.0) + sin(_t * 31.0) < 0.0:
		k = 0.08       # just after a hard hit the lamps flicker
	_emis("lamp_head", (LAMP_K.head if head else 0.0) * k)
	_emis("lamp_drl", ((LAMP_K.drl if head else ((LAMP_K.drl_day if day else LAMP_K.drl) if awake else (LAMP_K.park if (park or greet) else 0.0)))) * k)
	_emis("lamp_tail", (LAMP_K.tail if tail_on else 0.0) * k)
	_emis("lamp_brake", (LAMP_K.brake if brake else (LAMP_K.brake_tail if tail_on else 0.0)) * k)
	_emis("lamp_rev", (LAMP_K.rev if reverse else 0.0) * k)
	_emis("lamp_plate", (LAMP_K.plate if tail_on else 0.0) * k)
	_emis("plate_r", (LAMP_K.plate_mat if tail_on else 0.0) * k)
	_siren_t += dt
	# indicators: hazards blink both sides, a turn signal one side (car_lamp `side`: +1 the car's left, -1 its right)
	var ind_side := 0.0 if hazard else (1.0 if bool(ls.get("left", false)) else (-1.0 if bool(ls.get("right", false)) else 0.0))
	var signalling := hazard or ind_side != 0.0
	_ind_t = _ind_t + dt if signalling else 0.0
	var blink := signalling and fmod(_ind_t, BLINK_PERIOD) < BLINK_PERIOD * 0.5
	_emis("lamp_ind", (LAMP_K.ind if blink else 0.0) * k)
	var im: Material = lamp_mats.get("lamp_ind")
	if im is ShaderMaterial:
		(im as ShaderMaterial).set_shader_parameter("side", ind_side)
	_emis("taxi_sign", (LAMP_K.taxi if ((awake or head) and not day) else 0.0) * k)
	if lamp_mats.has("glow"):
		var gs := 0.3 if (not day and (awake or head or cabin or greet)) else 0.02
		(lamp_mats["glow"] as BaseMaterial3D).albedo_color = Color(gs, gs, gs).linear_to_srgb()
	# the light bar, one-second cycle: the red side fires for half of it, then the blue; within a side the two module groups
	# double-flash one after the other; the white takedown lamps strobe as the sides change over
	var rA := false
	var rB := false
	var bA := false
	var bB := false
	var wh := false
	if siren:
		var t := fmod(_siren_t, 1.0)
		var u := fmod(t, 0.5)
		var a := u < 0.2 and fmod(u, 0.1) < 0.055
		var b := u >= 0.22 and u < 0.42 and fmod(u - 0.22, 0.1) < 0.055
		if t < 0.5:
			rA = a
			rB = b
		else:
			bA = a
			bB = b
		wh = u >= 0.43 and fmod(u - 0.43, 0.035) < 0.02
	var red := rA or rB
	var blue := bA or bB
	_emis("lb_red", (70.0 if rA else 0.0) * k)
	_emis("lb_red2", (70.0 if rB else 0.0) * k)
	_emis("lb_blue", (90.0 if bA else 0.0) * k)
	_emis("lb_blue2", (90.0 if bB else 0.0) * k)
	_emis("lb_white", (50.0 if wh else 0.0) * k)
	_lit = {"head": head, "brake": brake, "braking": brake, "ind": blink, "ind_side": ind_side, "red": red, "blue": blue, "tail": tail_on, "reverse": reverse,
		"park": park, "cabin": cabin, "bay": spec.has("bay") and awake and not day}
	# headers and tail pipes: heat builds under hard throttle at speed and fades slowly
	if lamp_mats.has("hot"):
		var hard := 1.0 if (awake and c.throttle > 0.6 and absf(p.vx) > 14.0) else 0.0
		_heat += (hard - _heat) * minf(1.0, dt * (0.3 if hard > 0.0 else 0.07))
		_emis("hot", _heat * _heat * (1.2 if day else 2.6))
	if head or siren or brake or reverse or park or cabin or bool(_lit.bay):
		_ensure_lights()
	if not _lights.is_empty():
		_update_lights(v)
	_update_glare(v)

# ---- real lights ------------------------------------------------------------------------------

static func _hexcol(h: int) -> Color:
	# the light hexes are three.js colours given as sRGB hex ints; Light3D.light_color is sRGB-interpreted like materials
	return Color(((h >> 16) & 255) / 255.0, ((h >> 8) & 255) / 255.0, (h & 255) / 255.0)

func _mk_spot(name: String, col: Color, intensity: float, dist: float, angle: float, penumbra: float) -> SpotLight3D:
	var s := SpotLight3D.new()
	s.name = name
	s.light_color = col
	s.light_energy = intensity / PI                    # three candela -> Godot energy, see TimeOfDay
	s.spot_range = dist
	s.spot_angle = rad_to_deg(angle)
	s.spot_attenuation = 2.0          # inverse square, like a three.js light with decay 2
	s.spot_angle_attenuation = lerpf(1.0, 0.45, clampf(penumbra, 0.0, 1.0))   # soft edge for a high penumbra
	s.shadow_enabled = false
	s.distance_fade_enabled = true
	s.distance_fade_begin = 70.0
	s.distance_fade_length = 30.0
	s.visible = false
	chassis.add_child(s)
	return s

func _mk_omni(name: String, col: Color, intensity: float, dist: float) -> OmniLight3D:
	var o := OmniLight3D.new()
	o.name = name
	o.light_color = col
	o.light_energy = intensity / PI
	o.omni_range = dist
	o.omni_attenuation = 2.0
	o.shadow_enabled = false
	o.distance_fade_enabled = true
	o.distance_fade_begin = 70.0
	o.distance_fade_length = 30.0
	o.visible = false
	chassis.add_child(o)
	return o

## ensureHandles(): the light handles of vehicles/index.json "lights", made the first time a lamp is needed
func _ensure_lights() -> void:
	if not _lights.is_empty():
		return
	var L: Dictionary = _index.get("lights", {})
	var hs: Dictionary = L.get("headSpots", {})
	var bm: Dictionary = spec.get("beam", hs.get("defaultBeam", {"intensity": 3000, "angle": 0.55, "penumbra": 0.7}))
	_lights["head"] = [] as Array
	for i in 2:
		_lights["head"].append(_mk_spot("head%d" % i, _hexcol(int(hs.get("color", 0xfff0dc))), float(bm["intensity"]), float(hs.get("distance", 70.0)), float(bm["angle"]), float(bm["penumbra"])))
	var th: Dictionary = L.get("tailSpot", {})
	_lights["tail"] = _mk_spot("tail", _hexcol(int(th.get("color", 0xff1c0c))), 7.0, float(th.get("distance", 7.0)), float(th.get("angle", 0.95)), float(th.get("penumbra", 0.9)))
	var rv: Dictionary = L.get("reverseSpot", {})
	_lights["rev"] = _mk_spot("rev", _hexcol(int(rv.get("color", 0xf2f4ff))), float(rv.get("intensity", 90.0)), float(rv.get("distance", 11.0)), float(rv.get("angle", 0.9)), float(rv.get("penumbra", 0.85)))
	var tg: Dictionary = L.get("tailHalo", {})
	_lights["tailglow"] = [] as Array
	for i in 2:
		_lights["tailglow"].append(_mk_omni("tailglow%d" % i, _hexcol(int(tg.get("color", 0xff2410))), 6.0, 2.5))
	var pk: Dictionary = L.get("parkHalo", {})
	_lights["park"] = [] as Array
	for i in 2:
		_lights["park"].append(_mk_omni("park%d" % i, _hexcol(int(pk.get("color", 0xf4f0ff))), 10.0, 1.5))
	var cb: Dictionary = L.get("cabin", {})
	_lights["cabin"] = _mk_omni("cabin", _hexcol(int(cb.get("color", 0xffd9a8))), float(cb.get("intensity", 5.0)), float(cb.get("distance", 2.4)))
	if spec.has("bay"):
		_lights["bay"] = _mk_omni("bay", _hexcol(int(L.get("bay", {}).get("color", 0xffc9a0))), 9.0, 1.7)
	if bool(spec.get("police", false)):
		var lr: Dictionary = L.get("lightBarRed", {})
		var lb: Dictionary = L.get("lightBarBlue", {})
		_lights["red"] = _mk_omni("bar_red", _hexcol(int(lr.get("color", 0xff1408))), float(lr.get("intensity", 520.0)), float(lr.get("distance", 38.0)))
		_lights["blue"] = _mk_omni("bar_blue", _hexcol(int(lb.get("color", 0x1438ff))), float(lb.get("intensity", 700.0)), float(lb.get("distance", 38.0)))

func _update_lights(v: Vehicle) -> void:
	var A := _anchors
	var g := _tod_vehicle_gain * (DAY_LIGHT if _tod_day else 1.0)
	var head: bool = _lit.head
	var brake: bool = _lit.brake
	var tail_on: bool = _lit.tail
	var heads: Array = A["head"]
	var beam: Dictionary = spec.get("beam", {})
	var pitch: float = float(beam.get("pitch", -0.13))
	var hl: Array = _lights["head"]
	for i in 2:
		var s: SpotLight3D = hl[i]
		s.visible = head
		if head:
			var hp: Array = heads[i]
			s.position = Vector3(float(hp[0]) * 0.9, float(hp[1]), float(hp[2]) + 0.05)
			s.basis = Basis.looking_at(Vector3(0, pitch, 1.0).normalized(), Vector3.UP)
			s.light_energy = float((beam if not beam.is_empty() else {"intensity": 3000.0}).get("intensity", 3000.0)) / PI * g
	var tl: SpotLight3D = _lights["tail"]
	tl.visible = head or brake
	if tl.visible:
		var ty: float = float(A["tail"][0][1])
		tl.position = Vector3(0.0, ty, float(A["zR"]) - 0.12)
		tl.basis = Basis.looking_at(Vector3(0, -1.1, -1.0).normalized(), Vector3.UP)
		tl.light_energy = (45.0 if brake else 7.0) / PI * g
	var rl: SpotLight3D = _lights["rev"]
	rl.visible = _lit.reverse
	if rl.visible:
		rl.position = Vector3(0.0, float(A["tail"][0][1]), float(A["zR"]) - 0.15)
		rl.basis = Basis.looking_at(Vector3(0, -0.75, -1.0).normalized(), Vector3.UP)
		rl.light_energy = 90.0 / PI * g
	var gl: Array = _lights["tailglow"]
	for i in 2:
		var o: OmniLight3D = gl[i]
		o.visible = tail_on or brake
		if o.visible:
			var tp: Array = A["tail"][i]
			o.position = Vector3(float(tp[0]), float(tp[1]), float(tp[2]) - 0.03)
			o.light_energy = (60.0 if brake else 6.0) / PI * 0.5 * g
	var pl: Array = _lights["park"]
	for i in 2:
		var o: OmniLight3D = pl[i]
		o.visible = _lit.park and not head
		if o.visible:
			var hp: Array = heads[i]
			o.position = Vector3(float(hp[0]), float(hp[1]) + 0.04, float(hp[2]))
	var cb: OmniLight3D = _lights["cabin"]
	cb.visible = _lit.cabin
	if cb.visible:
		cb.position = Vector3(0.0, 1.12, float(A["zBp"]))
	if _lights.has("bay"):
		var by: OmniLight3D = _lights["bay"]
		by.visible = _lit.bay
		if by.visible:
			by.position = Vector3(0.0, 0.98, -1.55)
	if _lights.has("red"):
		var bar: Array = A.get("bar", [0.0, 1.5, 0.0])
		var r: OmniLight3D = _lights["red"]
		var b: OmniLight3D = _lights["blue"]
		r.visible = _lit.red
		b.visible = _lit.blue
		r.position = Vector3(0.45, float(bar[1]) + 0.09, float(bar[2]))
		b.position = Vector3(-0.45, float(bar[1]) + 0.09, float(bar[2]))
		r.light_energy = 520.0 / PI * 0.5
		b.light_energy = 700.0 / PI * 0.5

# ---- glare cards (the soft bloom where a lamp is, facing only the way it faces) ---------------

static func _glare_texture() -> Texture2D:
	if _glare_tex != null:
		return _glare_tex
	var n := 128
	var img := Image.create(n, n, false, Image.FORMAT_RGBA8)
	for y in n:
		for x in n:
			var r := sqrt(pow((x + 0.5) / n * 2.0 - 1.0, 2.0) + pow((y + 0.5) / n * 2.0 - 1.0, 2.0))
			var a := 0.0
			if r < 1.0:
				# radial gradient stops of the JS: 1 / 0.7 @0.08 / 0.18 @0.25 / 0.04 @0.6 / 0
				if r < 0.08:
					a = lerpf(1.0, 0.7, r / 0.08)
				elif r < 0.25:
					a = lerpf(0.7, 0.18, (r - 0.08) / 0.17)
				elif r < 0.6:
					a = lerpf(0.18, 0.04, (r - 0.25) / 0.35)
				else:
					a = lerpf(0.04, 0.0, (r - 0.6) / 0.4)
			img.set_pixel(x, y, Color(1, 1, 1, a))
	_glare_tex = ImageTexture.create_from_image(img)
	return _glare_tex

func _make_glare(group: String, p: Array, size: float, col: Color) -> Sprite3D:
	var s := Sprite3D.new()
	s.name = "glare_" + group
	s.texture = _glare_texture()
	s.pixel_size = size / 128.0
	s.billboard = BaseMaterial3D.BILLBOARD_ENABLED
	s.shaded = false
	s.double_sided = true
	s.transparent = true
	s.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	s.modulate = Color(col.r, col.g, col.b, 0.0)
	s.set_meta("size", size)
	s.set_meta("col", col)
	s.position = Vector3(float(p[0]), float(p[1]), float(p[2]))
	s.visible = false
	s.material_override = null
	chassis.add_child(s)
	# additive blending needs a material: Sprite3D has no blend flag, so give it one through a geometry override
	var m := StandardMaterial3D.new()
	m.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	m.blend_mode = BaseMaterial3D.BLEND_MODE_ADD
	m.albedo_texture = _glare_texture()
	m.vertex_color_use_as_albedo = true
	m.billboard_mode = BaseMaterial3D.BILLBOARD_ENABLED
	m.billboard_keep_scale = true
	m.disable_fog = true
	m.depth_draw_mode = BaseMaterial3D.DEPTH_DRAW_DISABLED
	m.cull_mode = BaseMaterial3D.CULL_DISABLED
	s.material_override = m
	return s

func _ensure_glare() -> void:
	if not _glare.is_empty():
		return
	var G: Dictionary = _index.get("lights", {}).get("glare", {})
	var gh: Dictionary = G.get("head", {"color": 0xfff2e0, "size": 1.5})
	var gt: Dictionary = G.get("tail", {"color": 0xff2a12, "size": 0.9})
	var gb: Dictionary = G.get("bar", {"red": 0xff1818, "blue": 0x2040ff, "size": 2.2})
	_glare["head"] = []
	_glare["tail"] = []
	_glare["bar"] = []
	for p in _anchors["head"]:
		_glare["head"].append(_make_glare("head", p, float(gh["size"]), _hexcol(int(gh["color"]))))
	for p in _anchors["tail"]:
		_glare["tail"].append(_make_glare("tail", p, float(gt["size"]), _hexcol(int(gt["color"]))))
	if _anchors.has("bar"):
		var b: Array = _anchors["bar"]
		_glare["bar"].append(_make_glare("red", [b[0], b[1], b[2]], float(gb["size"]), _hexcol(int(gb["red"]))))
		_glare["bar"].append(_make_glare("blue", [-float(b[0]), b[1], b[2]], float(gb["size"]), _hexcol(int(gb["blue"]))))

static func _sstep(a: float, b: float, x: float) -> float:
	var t := clampf((x - a) / (b - a), 0.0, 1.0)
	return t * t * (3.0 - 2.0 * t)

func _update_glare(v: Vehicle) -> void:
	var any: bool = _lit.head or _lit.brake or _lit.tail or _lit.red or _lit.blue
	if not any and _glare.is_empty():
		return
	_ensure_glare()
	var cam := get_viewport().get_camera_3d() if is_inside_tree() else null
	if cam == null:
		return
	var cp := cam.global_position
	var dx := cp.x - v.pos.x
	var dz := cp.z - v.pos.z
	var d := maxf(sqrt(dx * dx + dz * dz), 0.001)
	var facing := (dx * sin(v.heading) + dz * cos(v.heading)) / d
	var grow := 1.0 + d * 0.035
	# (in daylight a glare card reads as a stuck-on sprite: almost none; the lamp's own emission carries it)
	var g := 0.12 if _tod_day else 1.0
	var ho := _sstep(0.05, 0.75, facing) * 0.8 if _lit.head else 0.0
	var to := (_sstep(0.05, 0.7, -facing) * 0.42 if _lit.brake else (_sstep(0.05, 0.7, -facing) * 0.2 if _lit.tail else 0.0))
	for s in _glare["head"]:
		_set_glare(s as Sprite3D, ho * g, grow)
	for s in _glare["tail"]:
		_set_glare(s as Sprite3D, to * g, grow * 0.8)
	var bar: Array = _glare["bar"]
	if bar.size() == 2:
		_set_glare(bar[0], 0.9 if _lit.red else 0.0, grow)
		_set_glare(bar[1], 0.95 if _lit.blue else 0.0, grow)

func _set_glare(s: Sprite3D, op: float, grow: float) -> void:
	s.visible = op > 0.01
	if s.visible:
		var c: Color = s.get_meta("col")
		s.modulate = Color(c.r, c.g, c.b, op)
		s.pixel_size = float(s.get_meta("size")) * grow / 128.0

# ===========================================================================================
# crash scuffs (src/vehicles/crash.js): a dark scraped patch on the panel that was hit, at most six per car
# ===========================================================================================

static func _scrape_texture() -> Texture2D:
	if _scuff_tex != null:
		return _scuff_tex
	var w := 128
	var h := 48
	var img := Image.create(w, h, false, Image.FORMAT_RGBA8)
	img.fill(Color(0, 0, 0, 0))
	var rng := RandomNumberGenerator.new()
	rng.seed = 7        # fixed sequence: the same scrape every time
	for k in 4:
		var y0 := 13.0 + k * 6.5 + rng.randf() * 3.0
		var x0 := 10.0 + rng.randf() * 30.0
		var ln := 45.0 + rng.randf() * 60.0
		var n := 6 + int(rng.randf() * 6)
		for i in n:
			var y := y0 + (rng.randf() - 0.5) * 3.5
			var a0 := x0 + rng.randf() * 15.0
			var a1 := minf(125.0, a0 + ln * (0.4 + rng.randf() * 0.6))
			var core := absf(y - y0) < 1.1
			var col := Color(0.85 + rng.randf() * 0.15, 0.85 + rng.randf() * 0.15, 0.86 + rng.randf() * 0.14, 0.55 + rng.randf() * 0.4) if core else Color(0.5, 0.49, 0.46, 0.35 + rng.randf() * 0.4)
			var xx := int(a0)
			while xx < int(a1):
				var yy := clampi(int(y), 0, h - 1)
				img.set_pixel(xx, yy, col)
				xx += 1
	for i in 5:
		var y := 7 + int(rng.randf() * 33)
		var a0 := int(rng.randf() * 60.0)
		for xx in range(a0, mini(w - 1, a0 + 30 + int(rng.randf() * 60.0))):
			img.set_pixel(xx, y, Color(0.1, 0.09, 0.08, 0.7))
	_scuff_tex = ImageTexture.create_from_image(img)
	return _scuff_tex

## Crash damage at a hit (world position of the contact, k = 0..1 hit strength): a scrape on the panel, and from a real hit
## (k > 0.3) a dent there (paint and glass pushed in, up to four per car: the deepest kept) and, at either end of the car, the
## lamps on that side cracked. Depth: 3 cm at k = 0.3 to 11 cm at k = 1 (design choice; a car body yields about that much
## before the structure does).
func add_scuff(world_pos: Vector3, k: float) -> void:
	if k < 0.12 or not is_inside_tree():
		return
	var l := chassis.to_local(world_pos)
	var W2 := float(spec["W"]) / 2.0
	var L2 := float(spec["L"]) / 2.0
	if k > 0.3:
		_damage_at(l, k)
	var q := QuadMesh.new()
	q.size = Vector2(0.34, 0.12)
	var mi := MeshInstance3D.new()
	mi.name = "scuff"
	mi.mesh = q
	var m := StandardMaterial3D.new()
	m.albedo_texture = _scrape_texture()
	m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA_SCISSOR
	m.alpha_scissor_threshold = 0.05
	m.roughness = 0.45
	m.metallic = 0.55
	m.cull_mode = BaseMaterial3D.CULL_DISABLED
	m.render_priority = 2
	mi.material_override = m
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	mi.visibility_range_end = FAR_MID
	if absf(l.x) / W2 > absf(l.z) / L2:
		mi.position = Vector3(signf(l.x) * (W2 + 0.004), 0.48, clampf(l.z, -L2 + 0.4, L2 - 0.4))
		mi.rotation.y = signf(l.x) * PI / 2.0
	else:
		mi.position = Vector3(clampf(l.x, -W2 + 0.3, W2 - 0.3), 0.42, signf(l.z) * (L2 + 0.004))
		mi.rotation.y = 0.0 if l.z > 0.0 else PI
	mi.scale = Vector3(0.6 + k * 0.7, 0.7 + k * 0.5, 1.0)
	mi.rotate_object_local(Vector3(0, 0, 1), 0.12 * _scuffs.size() - 0.2)
	chassis.add_child(mi)
	_scuffs.append(mi)
	if _scuffs.size() > MAX_SCUFFS:
		var old: MeshInstance3D = _scuffs.pop_front()
		old.queue_free()

func _damage_at(l: Vector3, k: float) -> void:
	var W2 := float(spec["W"]) / 2.0
	var L2 := float(spec["L"]) / 2.0
	# the dent sits on the body's skin where the hit came from: pull the contact onto the outline at bumper / door height
	var c := l
	if absf(l.x) / W2 > absf(l.z) / L2:
		c = Vector3(signf(l.x) * W2, 0.55, clampf(l.z, -L2 + 0.3, L2 - 0.3))
	else:
		c = Vector3(clampf(l.x, -W2 + 0.25, W2 - 0.25), 0.5, signf(l.z) * L2)
	var depth := lerpf(0.03, 0.11, (k - 0.3) / 0.7)
	var merged := false
	for i in _dents.size():
		var d := _dents[i]
		if Vector3(d.x, d.y, d.z).distance_to(c) < 0.35:
			_dents[i] = Vector4(d.x, d.y, d.z, minf(0.14, d.w + depth * 0.6))
			merged = true
			break
	if not merged:
		_dents.append(Vector4(c.x, c.y, c.z, depth))
		if _dents.size() > 4:
			_dents.sort_custom(func(a: Vector4, b: Vector4) -> bool: return a.w > b.w)
			_dents.resize(4)
	_apply_instance_params()
	# lamps at the end that was hit crack, on the side of the hit (both if it was near the middle)
	if absf(c.z) > L2 * 0.55 and k > 0.4:
		var side := 0.0 if absf(c.x) < 0.35 else signf(c.x)
		var slots: Array = ["lamp_head", "lamp_drl", "lamp_ind"] if c.z > 0.0 else ["lamp_tail", "lamp_brake", "lamp_rev"]
		for sl in slots:
			var m: Material = lamp_mats.get(sl)
			if m is ShaderMaterial:
				var sm := m as ShaderMaterial
				# (a parameter never set reads back as null: the shader default, 0)
				var pc: Variant = sm.get_shader_parameter("crack")
				var ps: Variant = sm.get_shader_parameter("crack_side")
				var prev: float = float(pc) if pc != null else 0.0
				var prev_side: float = float(ps) if ps != null else 0.0
				sm.set_shader_parameter("crack", clampf(maxf(prev, k), 0.0, 1.0))
				sm.set_shader_parameter("crack_side", side if prev <= 0.0 or prev_side == side else 0.0)

## the dents so far (car frame xyz, w = depth m), for tests
func dents() -> Array[Vector4]:
	return _dents
