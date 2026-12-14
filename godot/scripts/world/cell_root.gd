class_name CellRoot
extends Node3D
## Root of a built cell scene (data/built/cell_<id>.tscn, written by tools/build_world.gd).
## On ready it assigns materials (WorldMaterials, by the `mat` meta of each chunk node), and from then on:
##  - update_lod(cam) shows `detail` chunks while the camera is within their range of the cell rectangle and `far` chunks
##    otherwise, with the 24 m hysteresis of src/world/lod.js (replaces the JS lod.js; `ground` / `always` are never touched)
##  - set_tod(tod) scales the lights and halos by the time-of-day category gains (light_gain(cat), energy = intensity / PI)

const HYST := 24.0
## Global multiplier on every placed light. 0.35 matches the JS look: the JS lights are pooled (the nearest few dozen) and
## shadowed, ours are all on and unshadowed, so at 1.0 they spill through walls and over-light the road (tuning knob, --lightscale).
static var light_scale: float = 0.35

var cell_id: String = ""
var rect: Rect2 = Rect2()
var cell_range: float = 150.0
var _entries: Array = []          # {node, mode, range, near}
var _lights: Array = []           # Light3D nodes
var _halo_cats: Array = []
var _tod: TimeOfDay
var near: bool = true

func _ready() -> void:
	var c: Dictionary = get_meta("cell", {})
	cell_id = String(c.get("id", name))
	rect = Rect2(float(c.get("minX", 0)), float(c.get("minZ", 0)), float(c.get("maxX", 0)) - float(c.get("minX", 0)), float(c.get("maxZ", 0)) - float(c.get("minZ", 0)))
	cell_range = float(c.get("range", 150.0))
	for ch in get_children():
		if ch.has_meta("mat"):
			_setup_chunk(ch as GeometryInstance3D)
		elif ch.has_meta("halo_cat"):
			var cat: String = ch.get_meta("halo_cat")
			(ch as GeometryInstance3D).material_override = WorldMaterials.halo_material(cat)
			if not _halo_cats.has(cat):
				_halo_cats.append(cat)
		elif ch.name == "Lights":
			for l in ch.get_children():
				l.set_meta("col", (l as Light3D).light_color)
				_lights.append(l)

func _setup_chunk(g: GeometryInstance3D) -> void:
	var mat: Material = WorldMaterials.get_material(String(g.get_meta("mat")), int(g.get_meta("ro", 0)))
	if g.has_meta("inst_tex") and mat is ShaderMaterial:
		# per-chunk instance data texture for the facade shaders (see PORT.md): needs its own material copy
		var itex := load(String(g.get_meta("inst_tex"))) as Texture2D
		if ClassDB.class_exists("Node") and ResourceLoader.exists("res://scripts/materials/custom_materials.gd"):
			mat = CustomMaterials.with_instance_data(mat, itex)
		else:
			mat = mat.duplicate()
			(mat as ShaderMaterial).set_shader_parameter("idata", itex)
	g.material_override = mat
	# Only luminous geometry goes into the LED reflection pass. Keep the normal camera layer too.
	if String(g.get_meta("shader", "")) in ["billboard_screens", "billboard_feature", "bld_sign", "bld_interior"]:
		g.layers |= ScreenLights.REFLECT_LAYER
	if String(g.get_meta("shader", "")) == "billboard_screens":
		ScreenLights.register_chunk(g)
	var lod: String = String(g.get_meta("lod", "always"))
	if lod == "detail" or lod == "far":
		_entries.append({"node": g, "mode": lod, "range": float(g.get_meta("range", cell_range)), "near": null})

## Distance from a point to the cell rectangle on the XZ plane (what lod.js uses).
func distance_to(p: Vector3) -> float:
	var dx := maxf(maxf(rect.position.x - p.x, p.x - rect.end.x), 0.0)
	var dz := maxf(maxf(rect.position.y - p.z, p.z - rect.end.y), 0.0)
	return sqrt(dx * dx + dz * dz)

func update_lod(cam: Vector3, force: bool = false) -> void:
	var d := distance_to(cam)
	near = d < cell_range + (HYST if near else 0.0)
	for e in _entries:
		var was: Variant = e["near"]
		var n: bool = d < float(e["range"]) + (HYST if was == true else 0.0)
		if not force and was != null and n == was:
			continue
		e["near"] = n
		(e["node"] as Node3D).visible = (not n) if e["mode"] == "far" else n

func set_tod(tod: TimeOfDay) -> void:
	if _tod != null and _tod.changed.is_connected(_on_tod):
		_tod.changed.disconnect(_on_tod)
	_tod = tod
	if tod != null:
		tod.changed.connect(_on_tod)
		_apply_gains()

func _on_tod(_n: String, _p: Dictionary) -> void:
	_apply_gains()

func _apply_gains() -> void:
	if _tod == null:
		return
	var gains := {}
	# street lamps: the exported 3000 K colour blended toward the look's white (TodLook street_white / street_white_k)
	var white: Color = _tod.look("street_white", Color.WHITE)
	var wk := float(_tod.look("street_white_k", 0.0))
	for l in _lights:
		var cat: String = l.get_meta("cat")
		if not gains.has(cat):
			gains[cat] = _tod.light_gain(_gain_cat(cat))
		(l as Light3D).light_energy = float(l.get_meta("e")) * gains[cat] * light_scale
		(l as Light3D).visible = gains[cat] > 0.001
		if cat == "street":
			(l as Light3D).light_energy *= float(_tod.look("street_gain", 1.0))
			(l as Light3D).light_color = (l.get_meta("col") as Color).lerp(white, wk)
	for cat in _halo_cats:
		WorldMaterials.set_halo_gain(cat, _tod.light_gain(_gain_cat(cat)))

## TodData lists gains for street, buildings, props, vehicle, billboards; signals and screens follow street / billboards.
static func _gain_cat(cat: String) -> String:
	match cat:
		"signal":
			return "street"
		"screens":
			return "billboards"
	return cat
