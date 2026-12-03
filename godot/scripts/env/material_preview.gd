extends Node3D
## Material preview: a wet asphalt street with a kerb and a sidewalk strip (G.util.stage in src/main.js) and one cube per
## material of MaterialDefs, labelled, under the time-of-day system. Render it with tools/shot.gd:
##   pnpm godot:shot -- --scene res://scenes/material_preview.tscn --tod dusk --cam 0,6,26,0,0.8,8 --out shots/preview_dusk.png
## Options (via shot.gd, or set the vars): --only a,b,c   show just those materials   --cols N   columns (default 10)

const STAGE_W := 80.0
const STAGE_D := 40.0
const KERB_H := 0.15                      # level.curbH
const STREET := {"axis": "x", "c": 4.0, "half": 20.0}   # road z in [-16, 24]: kerb line at z = -16

var only: PackedStringArray = []
var cols: int = 10
var tod: TimeOfDay
var _lamps: Array[OmniLight3D] = []

func _ready() -> void:
	MaterialLibrary.set_streets([STREET])
	tod = TimeOfDay.new()
	tod.name = "TimeOfDay"
	tod.start_preset = "night"
	add_child(tod)
	tod.changed.connect(_on_tod)
	_build_stage()
	_build_items()
	_build_lamps()
	_on_tod(tod.current, tod.preset)

func shot_ready(args: Dictionary) -> void:
	# (called by tools/shot.gd after _ready; rebuilding the items is cheap)
	if args.has("only") or args.has("cols"):
		if args.has("only"):
			only = String(args["only"]).split(",")
		cols = int(args.get("cols", cols))
		for c in $Items.get_children():
			c.queue_free()
		$Items.name = "ItemsOld"
		_build_items()

func _mi(mesh: Mesh, mat: Material, pos: Vector3, shadow := true) -> MeshInstance3D:
	var m := MeshInstance3D.new()
	m.mesh = mesh
	m.material_override = mat
	m.position = pos
	m.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON if shadow else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	return m

func _build_stage() -> void:
	var stage := Node3D.new()
	stage.name = "Stage"
	add_child(stage)
	# road: top face only matters, but a box keeps it a closed mesh for shadows
	var road := PlaneMesh.new()
	road.size = Vector2(STAGE_W, STAGE_D)
	stage.add_child(_mi(road, MaterialLibrary.get_material("asphalt_wet"), Vector3(0, 0, STREET["c"]), false))
	# sidewalk: a slab as deep as the strip, curb-height tall, behind the kerb line
	var sw := BoxMesh.new()
	sw.size = Vector3(STAGE_W, KERB_H, 8.0)
	stage.add_child(_mi(sw, MaterialLibrary.get_material("sidewalk_concrete"), Vector3(0, KERB_H / 2.0, -20.0)))
	# the kerb stone along the roadway edge
	var kb := BoxMesh.new()
	kb.size = Vector3(STAGE_W, KERB_H, 0.25)
	stage.add_child(_mi(kb, MaterialLibrary.get_material("curb"), Vector3(0, KERB_H / 2.0 + 0.001, -15.875)))
	# a road-paint stripe and a patch of each other ground kind, to see them next to the asphalt
	var stripe := PlaneMesh.new()
	stripe.size = Vector2(STAGE_W, 0.15)
	stage.add_child(_mi(stripe, MaterialLibrary.get_material("road_paint_yellow"), Vector3(0, 0.002, 21.5), false))
	var stripe2 := PlaneMesh.new()
	stripe2.size = Vector2(STAGE_W, 0.12)
	stage.add_child(_mi(stripe2, MaterialLibrary.get_material("road_paint_white"), Vector3(0, 0.002, 22.5), false))
	# a wall behind the sidewalk to read the vertical materials
	var wall := BoxMesh.new()
	wall.size = Vector3(STAGE_W, 9.0, 0.3)
	stage.add_child(_mi(wall, MaterialLibrary.get_material("brick_red"), Vector3(0, 4.5 + KERB_H, -24.2)))

func _build_items() -> void:
	var items := Node3D.new()
	items.name = "Items"
	add_child(items)
	var names: Array = MaterialLibrary.names()
	if only.size() > 0:
		names = names.filter(func(n): return n in only)
	var i := 0
	for n in names:
		var col := i % cols
		var row := i / cols
		var x := (col - (cols - 1) / 2.0) * 2.6
		var z := 1.5 + row * 3.0
		var def: Dictionary = MaterialDefs.DEFS[n]
		var kind := int(def.get("kind", 0))
		var mat := MaterialLibrary.get_material(n)
		var mesh: Mesh
		var pos := Vector3(x, 0.0, z)
		if def.has("emissive"):
			var s := SphereMesh.new()
			s.radius = 0.5; s.height = 1.0
			mesh = s; pos.y = 0.5
		elif kind in [1, 2, 4, 5]:
			var b := BoxMesh.new()
			b.size = Vector3(2.2, 0.12, 2.2)
			mesh = b; pos.y = 0.06
		elif kind == 6:
			var b := BoxMesh.new()
			b.size = Vector3(1.6, 1.6, 0.08)
			mesh = b; pos.y = 0.8
		elif n.begins_with("metal") or n == "chrome" or n == "aluminium" or n == "cast_iron" or n.begins_with("plastic") or n == "rubber":
			var s := SphereMesh.new()
			s.radius = 0.8; s.height = 1.6
			mesh = s; pos.y = 0.8
		else:
			var b := BoxMesh.new()
			b.size = Vector3(1.6, 1.6, 1.6)
			mesh = b; pos.y = 0.8
		items.add_child(_mi(mesh, mat, pos))
		var lab := Label3D.new()
		lab.text = n
		lab.font_size = 40
		lab.pixel_size = 0.0055
		lab.billboard = BaseMaterial3D.BILLBOARD_ENABLED
		lab.no_depth_test = true
		lab.modulate = Color(1, 1, 1)
		lab.outline_size = 10
		lab.position = Vector3(x, 2.05 if kind not in [1, 2, 4, 5] else 0.6, z)
		items.add_child(lab)
		i += 1

func _build_lamps() -> void:
	# a few street lamps along the kerb, so the wet road has something to mirror at night
	for x in [-24.0, 0.0, 24.0]:
		var l := OmniLight3D.new()
		l.position = Vector3(x, 6.5, -13.0)
		l.omni_range = 30.0
		l.light_color = Color8(0xff, 0xb0, 0x60)
		l.shadow_enabled = true
		add_child(l)
		_lamps.append(l)
		# the lamp lens
		var s := SphereMesh.new()
		s.radius = 0.18; s.height = 0.36
		add_child(_mi(s, MaterialLibrary.get_material("emissive_sodium"), l.position, false))

func _on_tod(_name: String, p: Dictionary) -> void:
	# 120 cd lamps (three units) -> Godot energy cd / PI; they follow preset.lights.street
	for l in _lamps:
		l.light_energy = 120.0 / PI * tod.light_gain("street")
		l.visible = l.light_energy > 0.01
