class_name VehicleVisual
extends Node3D
## Placeholder car look, built from boxes and cylinders from the spec dimensions: lower body, cabin, four wheels that
## steer and spin, emissive head / brake / reverse lamps. The exporter's real meshes (a later phase) replace this node
## through Vehicle.set_visual(); they only need an `apply_state(vehicle)` method like the one below.
## Car faces local +Z; +X is the car's left (three.js convention, see Vehicle.to_world).

var chassis: Node3D
var wheels: Array[Node3D] = []        # pivots (steer about Y, height follows the ground)
var spins: Array[Node3D] = []         # spin about X inside each pivot
var wheel_front: Array[bool] = []
var _wr: float = 0.33
var _vis_lock: float = 1.0
var _head_mat: StandardMaterial3D
var _brake_mat: StandardMaterial3D
var _rev_mat: StandardMaterial3D
var _body_mat: StandardMaterial3D

static func _box(parent: Node3D, size: Vector3, pos: Vector3, mat: Material) -> MeshInstance3D:
	var m := MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = size
	m.mesh = bm
	m.position = pos
	m.material_override = mat
	parent.add_child(m)
	return m

static func _mat(col: Color, rough: float = 0.5, metal: float = 0.0) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_color = col
	m.roughness = rough
	m.metallic = metal
	return m

func build(spec: Dictionary, color_index: int) -> void:
	var L: float = spec.L
	var W: float = spec.W
	var H: float = spec.H
	var yb: float = spec.yb
	_wr = spec.wr
	_vis_lock = spec.get("visLock", 1.0)
	chassis = Node3D.new()
	chassis.name = "chassis"
	add_child(chassis)
	var hex: int = VehicleSpecs.COLORS[color_index % VehicleSpecs.COLORS.size()].hex
	var col := Color.html("%06x" % hex)
	# the JS colours are linear floats; these hexes are display colours, so lift them a little to read in sun
	col = col.lerp(Color.WHITE, 0.08)
	_body_mat = _mat(col, 0.35, 0.3)
	var glass := _mat(Color(0.05, 0.07, 0.09), 0.1, 0.0)
	var dark := _mat(Color(0.03, 0.03, 0.035), 0.8)
	# lower body: from just over the ground clearance to the belt line
	var belt := H * 0.62
	var body_h := belt - yb
	_box(chassis, Vector3(W, body_h, L), Vector3(0, yb + body_h / 2.0, 0), _body_mat)
	# cabin: glass greenhouse over the middle, a little to the rear (sedan proportions)
	var cab_h := H - belt
	var cab_len := L * (0.46 if spec.style != "supercar" else 0.4)
	var cab_z := -L * 0.06
	_box(chassis, Vector3(W * 0.88, cab_h, cab_len), Vector3(0, belt + cab_h / 2.0, cab_z), glass)
	_box(chassis, Vector3(W * 0.84, 0.04, cab_len * 0.92), Vector3(0, H - 0.01, cab_z), _body_mat)   # roof panel
	# bumpers
	_box(chassis, Vector3(W * 0.98, 0.18, 0.12), Vector3(0, yb + 0.16, L / 2.0 - 0.02), dark)
	_box(chassis, Vector3(W * 0.98, 0.18, 0.12), Vector3(0, yb + 0.16, -L / 2.0 + 0.02), dark)
	# lamps
	_head_mat = _mat(Color(0.9, 0.9, 0.85), 0.2)
	_head_mat.emission_enabled = true
	_head_mat.emission = Color(1.0, 0.95, 0.8)
	_head_mat.emission_energy_multiplier = 0.0
	_brake_mat = _mat(Color(0.35, 0.02, 0.02), 0.3)
	_brake_mat.emission_enabled = true
	_brake_mat.emission = Color(1.0, 0.05, 0.03)
	_brake_mat.emission_energy_multiplier = 0.4
	_rev_mat = _mat(Color(0.8, 0.8, 0.8), 0.3)
	_rev_mat.emission_enabled = true
	_rev_mat.emission = Color(1, 1, 1)
	_rev_mat.emission_energy_multiplier = 0.0
	var ly := belt - 0.14
	for sx in [-1.0, 1.0]:
		_box(chassis, Vector3(0.36, 0.12, 0.05), Vector3(sx * (W / 2.0 - 0.26), ly, L / 2.0 + 0.005), _head_mat)
		_box(chassis, Vector3(0.36, 0.1, 0.05), Vector3(sx * (W / 2.0 - 0.26), ly, -L / 2.0 - 0.005), _brake_mat)
		_box(chassis, Vector3(0.14, 0.07, 0.05), Vector3(sx * (W / 2.0 - 0.62), ly - 0.02, -L / 2.0 - 0.005), _rev_mat)
	# wheels: tyre cylinder (axis along X) with a pale spoke bar so the spin reads
	var zf: float = L / 2.0 - float(spec.fo)
	var tyre_mat := _mat(Color(0.02, 0.02, 0.02), 0.9)
	var rim_mat := _mat(Color(0.7, 0.7, 0.72), 0.3, 0.8)
	for i in 4:
		var front := i < 2
		var wspec: Dictionary = spec.get("wheelF" if front else "wheelR", {})
		var wr: float = wspec.get("wr", spec.wr)
		var tw: float = wspec.get("tw", spec.tw)
		var side := 1.0 if (i % 2 == 0) else -1.0
		var wz := zf if front else zf - float(spec.wb)
		var wx := side * (W / 2.0 - tw / 2.0)
		var pivot := Node3D.new()
		pivot.position = Vector3(wx, wr, wz)
		pivot.set_meta("wr", wr)
		var spin := Node3D.new()
		var tyre := MeshInstance3D.new()
		var cm := CylinderMesh.new()
		cm.top_radius = wr
		cm.bottom_radius = wr
		cm.height = tw
		cm.radial_segments = 20
		cm.rings = 1
		tyre.mesh = cm
		tyre.rotation.z = PI / 2.0
		tyre.material_override = tyre_mat
		spin.add_child(tyre)
		_box(spin, Vector3(tw + 0.01, wr * 1.5, wr * 0.22), Vector3.ZERO, rim_mat)
		_box(spin, Vector3(tw + 0.01, wr * 0.22, wr * 1.5), Vector3.ZERO, rim_mat)
		pivot.add_child(spin)
		add_child(pivot)
		wheels.append(pivot)
		spins.append(spin)
		wheel_front.append(front)

## Called by Vehicle.update_visual every frame: ground-following body motion, wheel steer and spin, lamps.
func apply_state(v: Vehicle) -> void:
	var p := v.ph
	chassis.rotation.z = v.roll + v.rock
	chassis.rotation.x = v.pitch
	chassis.position.y = v.bob * 0.55
	var t := Time.get_ticks_msec() * 0.001
	for i in 4:
		var pivot := wheels[i]
		pivot.position.y = float(pivot.get_meta("wr")) + (v.gy[i] - v.pos.y)
		pivot.rotation.y = p.steer * _vis_lock if wheel_front[i] else 0.0
		var locked := (not wheel_front[i]) and v.controls.handbrake
		if not locked:
			spins[i].rotation.x = p.spin + (0.0 if wheel_front[i] else p.wheelspin * t * 20.0)
	# lamps (a lamp is far brighter than anything it lights: emission well above 1)
	var lit := v.lit
	_head_mat.emission_energy_multiplier = 6.0 if lit.head else 0.0
	_brake_mat.emission_energy_multiplier = 8.0 if lit.brake else (1.5 if lit.tail else 0.4)
	_rev_mat.emission_energy_multiplier = 6.0 if lit.reverse else 0.0
	if v.flicker > 0.0 and sin(t * 53.0) + sin(t * 31.0) < 0.0:
		_head_mat.emission_energy_multiplier *= 0.08
		_brake_mat.emission_energy_multiplier *= 0.08
