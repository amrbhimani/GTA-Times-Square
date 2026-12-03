class_name Rockets
extends Node3D
## Port of src/game/rockets.js: rockets in flight. The crosshair chooses the destination; the projectile starts on the
## launcher's muzzle, flies straight at `speed` m/s up to `range`, and explodes on the first thing a ray finds
## (Weapons.explode). Smoke trail / light are the fx phase's (the `trail` signal is emitted every 0.8 m).

signal trail(pos: Vector3)
signal launched(pos: Vector3, dir: Vector3)

var weapons: Weapons
## in flight: [{ mesh: Node3D, dir: Vector3, distance: float, next_puff: float, def: Dictionary }]
var active: Array[Dictionary] = []
var _model: Node3D

func setup(w: Weapons) -> void:
	weapons = w

func _mat(c: Color, lit: bool) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_color = c
	if lit:
		m.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
	else:
		m.roughness = 0.64
	return m

## one cylinder section along the rocket's axis (nose towards -Z, as Godot's look_at expects)
func _section(parent: Node3D, radius: float, tip: float, length: float, z: float, c: Color, lit: bool = false) -> void:
	var cm := CylinderMesh.new()
	cm.bottom_radius = radius
	cm.top_radius = tip
	cm.height = length
	cm.radial_segments = 12
	var mi := MeshInstance3D.new()
	mi.mesh = cm
	mi.material_override = _mat(c, lit)
	mi.rotation.x = -PI / 2.0   # the cylinder's +Y (top = tip) now points at -Z
	mi.position.z = -z
	parent.add_child(mi)

func _rocket_model() -> Node3D:
	var g := Node3D.new()
	g.name = "rocket_in_flight"
	_section(g, 0.055, 0.07, 0.28, -0.035, Color8(0x54, 0x5a, 0x3d))
	_section(g, 0.07, 0.004, 0.16, 0.185, Color8(0x81, 0x79, 0x47))
	_section(g, 0.064, 0.067, 0.026, 0.084, Color8(0xe3, 0xac, 0x44))
	_section(g, 0.002, 0.052, 0.55, -0.443, Color8(0xff, 0x8d, 0x21), true)
	_section(g, 0.006, 0.035, 0.30, -0.317, Color8(0xff, 0xed, 0xaf), true)
	return g

func launch(origin: Vector3, body: Vector3, aim: Vector3, def: Dictionary) -> void:
	# Test the short distance from the avatar too, in case the model overlaps a wall.
	var seg := origin - body
	var arm := seg.length()
	var wall: Dictionary = {}
	if arm > 0.001:
		wall = weapons.collision.raycast(body, seg / arm, arm)
	var mesh := _rocket_model()
	add_child(mesh)
	var start := body if not wall.is_empty() else origin
	if not wall.is_empty():
		start += seg / arm * maxf(0.0, float(wall.dist) - 0.04)
	var dir := (aim - start).normalized()
	mesh.position = start
	if absf(dir.dot(Vector3.UP)) < 0.999:
		mesh.look_at(start + dir, Vector3.UP)
	active.append({"mesh": mesh, "dir": dir, "distance": 0.0, "next_puff": 0.4, "def": def})
	launched.emit(start, dir)
	weapons.muzzle_flash.emit(start, dir)

func update(dt: float) -> void:
	for i in range(active.size() - 1, -1, -1):
		var r := active[i]
		var mesh: Node3D = r.mesh
		var def: Dictionary = r.def
		var pos := mesh.position
		var step := minf(float(def.speed) * dt, float(def.range) - float(r.distance))
		if step <= 0.0:
			continue
		var hit: Dictionary = weapons.collision.raycast(pos, r.dir, step)
		var travel: float = float(hit.dist) if not hit.is_empty() else step
		while float(r.next_puff) <= float(r.distance) + travel:
			trail.emit(pos + (r.dir as Vector3) * (float(r.next_puff) - float(r.distance)))
			r.next_puff = float(r.next_puff) + 0.8
		pos += (r.dir as Vector3) * travel
		r.distance = float(r.distance) + travel
		mesh.position = pos
		if not hit.is_empty() or float(r.distance) >= float(def.range) - 0.001:
			active.remove_at(i)
			mesh.queue_free()
			if not hit.is_empty():
				pos += (hit.normal as Vector3) * 0.06
			weapons.explode(pos, def)
