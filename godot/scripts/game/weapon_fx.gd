class_name WeaponFx
extends Node3D
## Placeholder visuals for the weapons phase: a box for the gun in the hand, tracer lines, a muzzle flash light, bullet
## sparks, a blood puff, an explosion flash (sphere + light) and a burnt-out car. Everything is driven by Weapons / Rockets
## signals only, so the fx / audio phase replaces this one node with the real particles and sounds.
##   var fx := WeaponFx.new(); add_child(fx); fx.setup(weapons)

var weapons: Weapons
var _fx: Array[Dictionary] = []   # {node, t, life, kind, ...}
var _gun: MeshInstance3D
var _mats: Dictionary = {}

## gun box size (x width, y height, z length) and colour per weapon
const GUN_BOX := {
	"pistol": [Vector3(0.05, 0.13, 0.22), Color(0.12, 0.12, 0.13)],
	"launcher": [Vector3(0.14, 0.14, 0.95), Color(0.28, 0.32, 0.2)],
	"shotgun": [Vector3(0.06, 0.1, 0.9), Color(0.3, 0.2, 0.12)],
	"rifle": [Vector3(0.06, 0.14, 0.8), Color(0.15, 0.16, 0.17)],
	"sniper": [Vector3(0.06, 0.12, 1.15), Color(0.2, 0.22, 0.2)],
	"knife": [Vector3(0.025, 0.04, 0.26), Color(0.7, 0.72, 0.75)],
	"grenade": [Vector3(0.07, 0.09, 0.07), Color(0.22, 0.3, 0.16)],
}

func setup(w: Weapons) -> void:
	weapons = w
	name = "WeaponFx"
	_gun = MeshInstance3D.new()
	_gun.name = "HeldGun"
	var p := w.player
	p.character.add_child(_gun)
	_gun.position = Vector3(-0.24, 1.22, 0.48)
	w.weapon_changed.connect(_on_weapon)
	w.tracer.connect(_on_tracer)
	w.muzzle_flash.connect(_on_muzzle)
	w.impact.connect(_on_impact)
	w.blood.connect(_on_blood)
	w.explosion.connect(_on_explosion)
	w.vehicle_destroyed.connect(_on_wreck)
	w.scope_changed.connect(func(on: bool) -> void: _gun.visible = not on and not p.fp)
	w.rockets.trail.connect(_on_trail)
	w.grenade_released.connect(func(_pos: Vector3) -> void: _gun.visible = false)
	_on_weapon(w.cur.id)

func _mat(c: Color, unshaded: bool = false, alpha: float = 1.0) -> StandardMaterial3D:
	var key := "%s%s%s" % [c.to_html(), unshaded, alpha]
	if _mats.has(key):
		return _mats[key]
	var m := StandardMaterial3D.new()
	m.albedo_color = Color(c.r, c.g, c.b, alpha)
	if unshaded:
		m.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
		m.emission_enabled = true
		m.emission = c
	if alpha < 1.0:
		m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
	_mats[key] = m
	return m

func _on_weapon(id: String) -> void:
	_gun.visible = GUN_BOX.has(id) and id != "grenade"
	if GUN_BOX.has(id):
		var bm := BoxMesh.new()
		bm.size = GUN_BOX[id][0]
		_gun.mesh = bm
		_gun.material_override = _mat(GUN_BOX[id][1])
		_gun.position.z = 0.28 + bm.size.z * 0.5

func _spawn(n: Node3D, life: float, kind: String, extra: Dictionary = {}) -> void:
	add_child(n)
	var d := {"node": n, "t": 0.0, "life": life, "kind": kind}
	d.merge(extra)
	_fx.append(d)

func _on_muzzle(pos: Vector3, dir: Vector3) -> void:
	var l := OmniLight3D.new()
	l.light_color = Color(1.0, 0.75, 0.4)
	l.light_energy = 4.0
	l.omni_range = 7.0
	l.position = pos
	var mi := MeshInstance3D.new()
	var sm := SphereMesh.new()
	sm.radius = 0.07
	sm.height = 0.14
	mi.mesh = sm
	mi.material_override = _mat(Color(1.0, 0.85, 0.5), true)
	mi.position = dir * 0.12
	l.add_child(mi)
	_spawn(l, 0.05, "flash")

func _on_tracer(from: Vector3, to: Vector3) -> void:
	var len := from.distance_to(to)
	if len < 0.5:
		return
	var mi := MeshInstance3D.new()
	var bm := BoxMesh.new()
	var seg := minf(len, 24.0)
	bm.size = Vector3(0.018, 0.018, seg)
	mi.mesh = bm
	mi.material_override = _mat(Color(1.0, 0.9, 0.55), true)
	var dir := (to - from) / len
	mi.position = from + dir * (seg * 0.5 + 0.4)
	if absf(dir.y) < 0.999:
		mi.look_at_from_position(mi.position, mi.position + dir, Vector3.UP)
	_spawn(mi, 0.07, "fade")

func _on_impact(pos: Vector3, normal: Vector3, surface: String) -> void:
	var mi := MeshInstance3D.new()
	var sm := SphereMesh.new()
	sm.radius = 0.06
	sm.height = 0.12
	mi.mesh = sm
	mi.material_override = _mat(Color(1.0, 0.8, 0.4) if surface == "metal" else Color(0.7, 0.7, 0.68), true)
	mi.position = pos + normal * 0.03
	_spawn(mi, 0.14, "shrink")

func _on_blood(pos: Vector3, _dir: Vector3) -> void:
	var mi := MeshInstance3D.new()
	var sm := SphereMesh.new()
	sm.radius = 0.12
	sm.height = 0.24
	mi.mesh = sm
	mi.material_override = _mat(Color(0.55, 0.02, 0.02), false)
	mi.position = pos
	_spawn(mi, 0.25, "shrink")

func _on_trail(pos: Vector3) -> void:
	var mi := MeshInstance3D.new()
	var sm := SphereMesh.new()
	sm.radius = 0.2
	sm.height = 0.4
	mi.mesh = sm
	mi.material_override = _mat(Color(0.7, 0.7, 0.7), false, 0.5)
	mi.position = pos
	_spawn(mi, 0.9, "grow_fade")

func _on_explosion(pos: Vector3, radius: float, _w: String, _air: bool) -> void:
	var root := Node3D.new()
	root.position = pos
	var mi := MeshInstance3D.new()
	var sm := SphereMesh.new()
	sm.radius = 1.0
	sm.height = 2.0
	mi.mesh = sm
	mi.material_override = _mat(Color(1.0, 0.55, 0.15), true, 0.9).duplicate()
	root.add_child(mi)
	var l := OmniLight3D.new()
	l.light_color = Color(1.0, 0.6, 0.25)
	l.light_energy = 14.0
	l.omni_range = radius * 3.0
	root.add_child(l)
	_spawn(root, 0.55, "blast", {"radius": radius * 0.7, "mesh": mi, "light": l})

func _on_wreck(v: Vehicle) -> void:
	# the car burns out: a second, smaller fireball and a black body
	_on_explosion(v.pos + Vector3(0, 0.8, 0), 4.0, "car", false)
	if v.visual != null:
		for n in v.visual.find_children("*", "MeshInstance3D", true, false):
			(n as MeshInstance3D).material_override = _mat(Color(0.03, 0.03, 0.03))

func _process(dt: float) -> void:
	for i in range(_fx.size() - 1, -1, -1):
		var f := _fx[i]
		f.t += dt
		var n: Node3D = f.node
		var k: float = clampf(float(f.t) / float(f.life), 0.0, 1.0)
		match String(f.kind):
			"shrink":
				n.scale = Vector3.ONE * (1.0 - k)
			"grow_fade":
				n.scale = Vector3.ONE * (1.0 + k * 2.5)
			"blast":
				var r: float = f.radius
				var s := r * (1.0 - pow(1.0 - minf(k * 2.0, 1.0), 3.0))
				(f.mesh as Node3D).scale = Vector3.ONE * maxf(s, 0.01)
				(f.light as OmniLight3D).light_energy = 14.0 * (1.0 - k)
				var m := (f.mesh as MeshInstance3D).material_override as StandardMaterial3D
				m.albedo_color.a = 0.9 * (1.0 - k)
		if k >= 1.0:
			n.queue_free()
			_fx.remove_at(i)
