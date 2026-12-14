class_name WeaponFx
extends Node3D
## Weapon visuals, driven only by Weapons / Rockets signals:
##   gun in hand   the lead's own gun model (GameCharacter.set_weapon); a plain box only for the capsule stand-in
##   muzzle flash  a star sprite + a forward flare + a 1-frame light; a puff of gun smoke
##   tracers       a bright streak that runs from the muzzle to the hit in ~60 ms
##   impacts       per surface: metal = sparks (+ a tiny flash), concrete / asphalt = dust puff + chips, body = blood mist + drops
##   casings       a brass casing per shot, thrown right, bouncing on the ground
##   rockets       a smoke trail puff per Rockets.trail
##   explosions    flash light, fireball (flame sprites), sparks / debris, a ground shock ring of dust, a rising smoke column
##   wrecks        the burnt-out car smoulders: flames + a smoke column + a flickering light, dying down over WRECK_BURN s
## Sprites: shaders/fx_glow.gdshader (additive, self-lit), shaders/fx_smoke.gdshader (lit, soft-edged). Particles are one-shot
## GPUParticles3D sharing cached process / draw materials, freed when done.
##
## Cost: the particle counts below are small (an explosion is ~150 sprites); every light is unshadowed and lives < 0.6 s
## except one per burning wreck (at most MAX_WRECK_FIRES). Off switch for the heavy parts: `quality` (0 low: no smoke
## columns, shock ring or casings; 1 full), set by the pause menu Graphics preset.
##   var fx := WeaponFx.new(); add_child(fx); fx.setup(weapons)

const GLOW := preload("res://shaders/fx_glow.gdshader")
const SMOKE := preload("res://shaders/fx_smoke.gdshader")

## gun box size (x width, y height, z length) and colour per weapon: only for a character without gun models
const GUN_BOX := {
	"pistol": [Vector3(0.05, 0.13, 0.22), Color(0.12, 0.12, 0.13)],
	"launcher": [Vector3(0.14, 0.14, 0.95), Color(0.28, 0.32, 0.2)],
	"shotgun": [Vector3(0.06, 0.1, 0.9), Color(0.3, 0.2, 0.12)],
	"rifle": [Vector3(0.06, 0.14, 0.8), Color(0.15, 0.16, 0.17)],
	"sniper": [Vector3(0.06, 0.12, 1.15), Color(0.2, 0.22, 0.2)],
	"knife": [Vector3(0.025, 0.04, 0.26), Color(0.7, 0.72, 0.75)],
	"grenade": [Vector3(0.07, 0.09, 0.07), Color(0.22, 0.3, 0.16)],
}
## Seconds a wreck burns (flames die down over the last third), and how many burn at once (the oldest goes out first).
const WRECK_BURN := 40.0
const MAX_WRECK_FIRES := 3
const MAX_CASINGS := 24
const TRACER_SPEED := 420.0              # m/s the streak travels (design choice: readable, not a real muzzle velocity)
const GUNS := ["pistol", "rifle", "shotgun", "sniper"]

var weapons: Weapons
var quality: int = 1

var _gun: MeshInstance3D
var _mats: Dictionary = {}
var _fx: Array[Dictionary] = []          # timed nodes: {node, t, life, kind, ...}
var _casings: Array[Dictionary] = []
var _wrecks: Array[Dictionary] = []
var _noise: NoiseTexture2D
var _quad: QuadMesh
var _proc: Dictionary = {}               # cached ParticleProcessMaterial by name
var _draw: Dictionary = {}               # cached draw materials by name
var _casing_mesh: CylinderMesh
var _casing_mat: StandardMaterial3D

func setup(w: Weapons) -> void:
	weapons = w
	name = "WeaponFx"
	add_to_group("weapon_fx")
	quality = int(Graphics.PRESETS[Graphics.current]["fx"])
	_init_resources()
	var p := w.player
	if not p.character.has_method("set_weapon"):
		_gun = MeshInstance3D.new()
		_gun.name = "HeldGun"
		p.character.add_child(_gun)
		_gun.position = Vector3(-0.24, 1.22, 0.48)
	w.weapon_changed.connect(_on_weapon)
	w.tracer.connect(_on_tracer)
	w.muzzle_flash.connect(_on_muzzle)
	w.impact.connect(_on_impact)
	w.blood.connect(_on_blood)
	w.explosion.connect(_on_explosion)
	w.vehicle_destroyed.connect(_on_wreck)
	w.shot.connect(_on_shot)
	w.scope_changed.connect(func(on: bool) -> void: _show_gun(not on and not p.fp))
	w.rockets.trail.connect(_on_trail)
	w.grenade_released.connect(func(_pos: Vector3) -> void: _show_gun(false))
	_on_weapon(w.cur.id)

# ---------------------------------------------------------------------------------------------------------
# resources
# ---------------------------------------------------------------------------------------------------------

func _init_resources() -> void:
	_noise = NoiseTexture2D.new()
	_noise.width = 128
	_noise.height = 128
	_noise.seamless = true
	var fn := FastNoiseLite.new()
	fn.seed = 7
	fn.frequency = 0.035
	fn.fractal_octaves = 4
	_noise.noise = fn
	_quad = QuadMesh.new()
	_quad.size = Vector2(1, 1)
	_casing_mesh = CylinderMesh.new()
	_casing_mesh.top_radius = 0.0045
	_casing_mesh.bottom_radius = 0.0045
	_casing_mesh.height = 0.019
	_casing_mesh.radial_segments = 6
	_casing_mesh.rings = 1
	_casing_mat = StandardMaterial3D.new()
	_casing_mat.albedo_color = Color(0.78, 0.56, 0.24)
	_casing_mat.metallic = 1.0
	_casing_mat.roughness = 0.3

## `stretch_len`: particles aligned to their velocity are stretched to this many times their width (sparks).
func _glow_mat(key: String, shape: int, hdr: float, stretch: bool, stretch_len: float = 1.0) -> ShaderMaterial:
	if _draw.has(key):
		return _draw[key]
	var m := ShaderMaterial.new()
	m.shader = GLOW
	m.set_shader_parameter("shape", shape)
	m.set_shader_parameter("hdr", hdr)
	m.set_shader_parameter("stretch", 1.0 if stretch else 0.0)
	m.set_shader_parameter("stretch_len", stretch_len)
	m.set_shader_parameter("noise_tex", _noise)
	_draw[key] = m
	return m

func _smoke_mat(key: String, emissive: float = 0.0, soft: float = 0.6) -> ShaderMaterial:
	if _draw.has(key):
		return _draw[key]
	var m := ShaderMaterial.new()
	m.shader = SMOKE
	m.set_shader_parameter("noise_tex", _noise)
	m.set_shader_parameter("emissive", emissive)
	m.set_shader_parameter("soft", soft)
	_draw[key] = m
	return m

func _ramp(stops: Array) -> GradientTexture1D:
	var g := Gradient.new()
	g.offsets = PackedFloat32Array(stops.map(func(s): return float(s[0])))
	g.colors = PackedColorArray(stops.map(func(s): return s[1] as Color))
	var t := GradientTexture1D.new()
	t.gradient = g
	return t

func _curve(points: Array) -> CurveTexture:
	var c := Curve.new()
	for p in points:
		c.add_point(Vector2(p[0], p[1]))
	var t := CurveTexture.new()
	t.curve = c
	return t

## A cached process material. `o`: dir, spread, v (min, max), g (gravity y), damp, scale (min, max), grow (curve points),
## ramp (colour stops), spin, box (emission box extents), ring (radius: emit on a ring in the xz plane), align.
func _process_mat(key: String, o: Dictionary) -> ParticleProcessMaterial:
	if _proc.has(key):
		return _proc[key]
	var m := ParticleProcessMaterial.new()
	m.direction = o.get("dir", Vector3.UP)
	m.spread = float(o.get("spread", 180.0))
	var v: Vector2 = o.get("v", Vector2(0, 0))
	m.initial_velocity_min = v.x
	m.initial_velocity_max = v.y
	m.gravity = Vector3(0, float(o.get("g", 0.0)), 0)
	m.damping_min = float(o.get("damp", 0.0))
	m.damping_max = float(o.get("damp", 0.0)) * 1.3
	var s: Vector2 = o.get("scale", Vector2(1, 1))
	m.scale_min = s.x
	m.scale_max = s.y
	if o.has("grow"):
		m.scale_curve = _curve(o["grow"])
	if o.has("ramp"):
		m.color_ramp = _ramp(o["ramp"])
	if o.get("spin", false):
		m.angle_min = 0.0
		m.angle_max = 360.0
		m.angular_velocity_min = -40.0
		m.angular_velocity_max = 40.0
	if o.has("box"):
		m.emission_shape = ParticleProcessMaterial.EMISSION_SHAPE_BOX
		m.emission_box_extents = o["box"]
	if o.has("ring"):
		m.emission_shape = ParticleProcessMaterial.EMISSION_SHAPE_RING
		m.emission_ring_axis = Vector3.UP
		m.emission_ring_radius = float(o["ring"])
		m.emission_ring_inner_radius = float(o["ring"]) * 0.6
		m.emission_ring_height = 0.2
		m.radial_velocity_min = v.x
		m.radial_velocity_max = v.y
		m.initial_velocity_min = 0.0
		m.initial_velocity_max = 0.0
	m.particle_flag_align_y = bool(o.get("align", false))
	_proc[key] = m
	return m

## One burst of `amount` particles at `pos`, emitted along `basis` (its +Y is the process material's UP), freed after `life`.
func _burst(pos: Vector3, basis: Basis, amount: int, life: float, proc: ParticleProcessMaterial, draw: Material, parent: Node = null) -> GPUParticles3D:
	var p := GPUParticles3D.new()
	p.one_shot = true
	p.explosiveness = 0.95
	p.amount = maxi(amount, 1)
	p.lifetime = life
	p.randomness = 0.4
	p.process_material = proc
	p.draw_pass_1 = _quad
	p.material_override = draw
	p.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	p.visibility_aabb = AABB(Vector3(-12, -4, -12), Vector3(24, 30, 24))
	p.local_coords = false
	(parent if parent != null else self).add_child(p)
	p.global_transform = Transform3D(basis, pos)
	p.emitting = true
	_track(p, life + 0.2, "free")
	return p

func _track(n: Node3D, life: float, kind: String, extra: Dictionary = {}) -> void:
	var d := {"node": n, "t": 0.0, "life": life, "kind": kind}
	d.merge(extra)
	_fx.append(d)

func _flash_light(pos: Vector3, col: Color, energy: float, rng: float, life: float) -> void:
	var l := OmniLight3D.new()
	l.light_color = col
	l.light_energy = energy
	l.omni_range = rng
	l.shadow_enabled = false
	add_child(l)
	l.global_position = pos
	_track(l, life, "light", {"e": energy})

static func _basis_up(dir: Vector3) -> Basis:
	var y := dir.normalized()
	var ref := Vector3.FORWARD if absf(y.y) > 0.95 else Vector3.UP
	var x := ref.cross(y).normalized()
	return Basis(x, y, x.cross(y)).orthonormalized()

# ---------------------------------------------------------------------------------------------------------
# gun in hand
# ---------------------------------------------------------------------------------------------------------

func _on_weapon(id: String) -> void:
	var ch: Node3D = weapons.player.character
	if ch.has_method("set_weapon"):
		ch.call("set_weapon", id)
		return
	_gun.visible = GUN_BOX.has(id) and id != "grenade"
	if GUN_BOX.has(id):
		var bm := BoxMesh.new()
		bm.size = GUN_BOX[id][0]
		_gun.mesh = bm
		var m := StandardMaterial3D.new()
		m.albedo_color = GUN_BOX[id][1]
		_gun.material_override = m
		_gun.position.z = 0.28 + bm.size.z * 0.5

func _show_gun(on: bool) -> void:
	if _gun != null:
		_gun.visible = on
		return
	var held: Variant = weapons.player.character.get("held")
	if held is Node3D:
		(held as Node3D).visible = on

# ---------------------------------------------------------------------------------------------------------
# shots
# ---------------------------------------------------------------------------------------------------------

func _on_muzzle(pos: Vector3, dir: Vector3) -> void:
	var d := dir.normalized()
	# star flash facing the camera, and a short forward flare along the barrel
	var star := MeshInstance3D.new()
	star.mesh = _quad
	star.material_override = _glow_mat("flash", 1, 9.0, false)
	star.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	add_child(star)
	star.global_transform = Transform3D(Basis.from_scale(Vector3.ONE * randf_range(0.28, 0.4)), pos + d * 0.05)
	_track(star, 0.045, "free")
	var flare := MeshInstance3D.new()
	flare.mesh = _quad
	flare.material_override = _glow_mat("flare", 2, 7.0, true)
	flare.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	add_child(flare)
	var len := randf_range(0.35, 0.55)
	var b := _basis_up(d)
	flare.global_transform = Transform3D(Basis(b.x * 0.16, b.y * len, b.z), pos + d * (len * 0.5 + 0.03))
	_track(flare, 0.04, "free")
	_flash_light(pos + d * 0.3, Color(1.0, 0.72, 0.38), 6.0, 9.0, 0.06)
	# a wisp of gun smoke
	if quality > 0:
		_burst(pos + d * 0.15, _basis_up(d), 3, 1.1, _process_mat("gunsmoke", {"spread": 25.0, "v": Vector2(0.4, 1.2), "g": 0.25, "damp": 1.5,
			"scale": Vector2(0.18, 0.3), "grow": [[0.0, 0.5], [1.0, 2.2]], "spin": true,
			"ramp": [[0.0, Color(0.75, 0.74, 0.72, 0.35)], [1.0, Color(0.7, 0.7, 0.7, 0.0)]]}), _smoke_mat("smoke"))

func _on_shot(pos: Vector3, dir: Vector3, weapon: String, _rate: float, _gain: float) -> void:
	if quality <= 0 or not GUNS.has(weapon):
		return
	# a casing thrown out to the right and a little back and up
	var right := dir.cross(Vector3.UP).normalized()
	var c := MeshInstance3D.new()
	c.mesh = _casing_mesh
	c.material_override = _casing_mat
	c.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	add_child(c)
	c.global_position = pos - dir * 0.25
	var v := right * randf_range(1.6, 2.4) + Vector3.UP * randf_range(1.2, 2.0) - dir * 0.4
	_casings.append({"node": c, "v": v, "spin": Vector3(randf_range(-20, 20), randf_range(-20, 20), randf_range(-20, 20)), "t": 0.0, "rest": false})
	if _casings.size() > MAX_CASINGS:
		(_casings[0]["node"] as Node).queue_free()
		_casings.remove_at(0)

func _on_tracer(from: Vector3, to: Vector3) -> void:
	var len := from.distance_to(to)
	if len < 1.0:
		return
	var mi := MeshInstance3D.new()
	mi.mesh = _quad
	mi.material_override = _glow_mat("tracer", 2, 5.0, true)
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	add_child(mi)
	var seg := minf(len * 0.5, 7.0)
	var travel := maxf(len - seg, 0.0) / TRACER_SPEED
	_track(mi, maxf(travel, 0.03) + 0.02, "tracer", {"from": from + (to - from) / len * 0.6, "dir": (to - from) / len, "len": len - 0.6, "seg": seg})

func _on_impact(pos: Vector3, normal: Vector3, surface: String) -> void:
	var n := normal.normalized() if normal.length() > 0.1 else Vector3.UP
	var b := _basis_up(n)
	var p := pos + n * 0.03
	match surface:
		"metal":
			_burst(p, b, 14, 0.45, _process_mat("sparks", {"spread": 55.0, "v": Vector2(3.0, 9.0), "g": -9.8, "damp": 1.0, "scale": Vector2(0.02, 0.035),
				"align": true, "ramp": [[0.0, Color(1.0, 0.9, 0.6)], [0.5, Color(1.0, 0.55, 0.15)], [1.0, Color(0.6, 0.15, 0.02, 0.0)]]}),
				_glow_mat("spark", 2, 10.0, true, 9.0))
			_flash_light(p + n * 0.2, Color(1.0, 0.7, 0.4), 2.0, 3.0, 0.05)
			if quality > 0:
				_burst(p, b, 2, 0.7, _process_mat("metal_smoke", {"spread": 40.0, "v": Vector2(0.3, 0.8), "g": 0.2, "damp": 1.0, "scale": Vector2(0.15, 0.25),
					"grow": [[0.0, 0.6], [1.0, 1.8]], "spin": true, "ramp": [[0.0, Color(0.5, 0.5, 0.5, 0.35)], [1.0, Color(0.5, 0.5, 0.5, 0.0)]]}), _smoke_mat("smoke"))
		"body":
			_on_blood(pos, -n)
		_:
			var dust := Color(0.62, 0.58, 0.52) if surface == "concrete" else Color(0.38, 0.36, 0.34)
			_burst(p, b, 5, 1.2, _process_mat("dust_" + surface, {"spread": 35.0, "v": Vector2(0.8, 2.4), "g": -0.6, "damp": 2.5, "scale": Vector2(0.25, 0.45),
				"grow": [[0.0, 0.4], [1.0, 2.0]], "spin": true, "ramp": [[0.0, Color(dust, 0.7)], [0.3, Color(dust, 0.45)], [1.0, Color(dust, 0.0)]]}), _smoke_mat("dust", 0.0, 0.3))
			_burst(p, b, 8, 0.6, _process_mat("chips_" + surface, {"spread": 50.0, "v": Vector2(2.0, 5.0), "g": -9.8, "scale": Vector2(0.025, 0.05),
				"spin": true, "ramp": [[0.0, Color(dust * 0.7, 1.0)], [1.0, Color(dust * 0.7, 1.0)]]}), _smoke_mat("chips", 0.0, 0.05))
			_burst(p, b, 4, 0.12, _process_mat("hitspark", {"spread": 40.0, "v": Vector2(2.0, 5.0), "scale": Vector2(0.015, 0.025), "align": true,
				"ramp": [[0.0, Color(1.0, 0.85, 0.6)], [1.0, Color(1.0, 0.5, 0.2, 0.0)]]}), _glow_mat("spark", 2, 10.0, true, 9.0))

func _on_blood(pos: Vector3, dir: Vector3) -> void:
	var b := _basis_up(dir if dir.length() > 0.1 else Vector3.UP)
	_burst(pos, b, 4, 0.5, _process_mat("blood_mist", {"spread": 40.0, "v": Vector2(0.6, 1.8), "g": -1.0, "damp": 3.0, "scale": Vector2(0.12, 0.22),
		"grow": [[0.0, 0.5], [1.0, 1.6]], "spin": true, "ramp": [[0.0, Color(0.42, 0.02, 0.02, 0.85)], [1.0, Color(0.3, 0.01, 0.01, 0.0)]]}), _smoke_mat("blood", 0.0, 0.2))
	_burst(pos, b, 10, 0.6, _process_mat("blood_drops", {"spread": 35.0, "v": Vector2(1.5, 4.0), "g": -9.8, "scale": Vector2(0.015, 0.03),
		"ramp": [[0.0, Color(0.35, 0.01, 0.01, 1.0)], [1.0, Color(0.3, 0.01, 0.01, 1.0)]]}), _smoke_mat("chips", 0.0, 0.05))

func _on_trail(pos: Vector3) -> void:
	_burst(pos, Basis.IDENTITY, 2, 2.2, _process_mat("rocket_trail", {"spread": 180.0, "v": Vector2(0.1, 0.5), "g": 0.35, "damp": 0.6, "scale": Vector2(0.35, 0.55),
		"grow": [[0.0, 0.5], [1.0, 2.6]], "spin": true, "ramp": [[0.0, Color(0.85, 0.82, 0.78, 0.6)], [1.0, Color(0.6, 0.6, 0.6, 0.0)]]}), _smoke_mat("smoke"))
	_burst(pos, Basis.IDENTITY, 1, 0.08, _process_mat("rocket_glow", {"scale": Vector2(0.5, 0.6), "ramp": [[0.0, Color(1.0, 0.7, 0.35)], [1.0, Color(1.0, 0.4, 0.1, 0.0)]]}),
		_glow_mat("glow", 0, 6.0, false))

# ---------------------------------------------------------------------------------------------------------
# explosions and wrecks
# ---------------------------------------------------------------------------------------------------------

func _on_explosion(pos: Vector3, radius: float, _w: String, air: bool) -> void:
	var r := maxf(radius, 2.0)
	var k := r / 8.0                                  # 8 m = the rocket's radius: the reference size of the effect
	_flash_light(pos + Vector3(0, 1.5, 0), Color(1.0, 0.62, 0.3), 26.0, r * 4.0, 0.6)
	# fireball: flame sprites thrown out and rising, burning out through orange to dark red
	_burst(pos, Basis.IDENTITY, int(28 * k) + 8, 0.9, _process_mat("fireball", {"spread": 180.0, "v": Vector2(2.0, 7.0), "g": 2.5, "damp": 5.0,
		"scale": Vector2(1.4, 2.4), "grow": [[0.0, 0.6], [0.25, 1.0], [1.0, 1.4]], "spin": true,
		"ramp": [[0.0, Color(1.0, 0.95, 0.8)], [0.15, Color(1.0, 0.62, 0.22)], [0.55, Color(0.75, 0.2, 0.04, 0.8)], [1.0, Color(0.2, 0.04, 0.01, 0.0)]]}),
		_glow_mat("flame", 3, 5.0, false))
	# sparks and burning debris
	_burst(pos + Vector3(0, 0.5, 0), Basis.IDENTITY, int(30 * k) + 10, 1.4, _process_mat("blast_sparks", {"dir": Vector3.UP, "spread": 80.0, "v": Vector2(8.0, 22.0),
		"g": -9.8, "damp": 0.5, "scale": Vector2(0.04, 0.07), "align": true,
		"ramp": [[0.0, Color(1.0, 0.85, 0.5)], [0.6, Color(1.0, 0.45, 0.1)], [1.0, Color(0.5, 0.1, 0.0, 0.0)]]}), _glow_mat("spark", 2, 10.0, true, 9.0))
	if quality > 0:
		# smoke column: dark, slow, lit by the flash and the street
		_burst(pos + Vector3(0, 1.0, 0), Basis.IDENTITY, int(16 * k) + 6, 5.5, _process_mat("blast_smoke", {"spread": 60.0, "v": Vector2(1.5, 4.5), "g": 1.2, "damp": 1.2,
			"scale": Vector2(1.8, 3.0), "grow": [[0.0, 0.4], [1.0, 2.2]], "spin": true, "box": Vector3(1.2, 0.6, 1.2),
			"ramp": [[0.0, Color(0.12, 0.1, 0.09, 0.0)], [0.08, Color(0.14, 0.12, 0.1, 0.85)], [0.6, Color(0.2, 0.19, 0.18, 0.55)], [1.0, Color(0.25, 0.25, 0.25, 0.0)]]}),
			_smoke_mat("blast_smoke", 0.8, 1.2))
		if not air:
			# shock ring: dust kicked out along the ground
			_burst(pos + Vector3(0, 0.15, 0), Basis.IDENTITY, int(26 * k) + 10, 1.6, _process_mat("shock_ring", {"ring": 0.8 * k, "v": Vector2(9.0, 14.0), "g": 0.0, "damp": 7.0,
				"scale": Vector2(0.9, 1.4), "grow": [[0.0, 0.5], [1.0, 2.4]], "spin": true,
				"ramp": [[0.0, Color(0.55, 0.5, 0.45, 0.75)], [1.0, Color(0.5, 0.48, 0.45, 0.0)]]}), _smoke_mat("dust", 0.0, 0.4))

func _on_wreck(v: Vehicle) -> void:
	# the car burns out: a second, smaller blast, a blackened body, then flames and smoke that die down
	_on_explosion(v.pos + Vector3(0, 0.8, 0), 4.0, "car", false)
	if v.visual != null:
		var burnt := StandardMaterial3D.new()
		burnt.albedo_color = Color(0.035, 0.032, 0.03)
		burnt.roughness = 0.85
		for n in v.visual.find_children("*", "MeshInstance3D", true, false):
			(n as MeshInstance3D).material_override = burnt
	var root := Node3D.new()
	root.name = "WreckFire"
	v.add_child(root)
	root.position = Vector3(0, 0.9, 0)
	var fire := _emitter(_process_mat("wreck_fire", {"spread": 20.0, "v": Vector2(0.8, 2.0), "g": 1.5, "damp": 1.0, "scale": Vector2(0.6, 1.1),
		"grow": [[0.0, 0.6], [0.4, 1.0], [1.0, 0.3]], "spin": true, "box": Vector3(0.8, 0.2, 1.4),
		"ramp": [[0.0, Color(1.0, 0.8, 0.45, 0.0)], [0.1, Color(1.0, 0.6, 0.2)], [0.6, Color(0.8, 0.22, 0.04, 0.7)], [1.0, Color(0.2, 0.03, 0.0, 0.0)]]}),
		_glow_mat("flame", 3, 5.0, false), 24, 0.9)
	root.add_child(fire)
	var smoke: GPUParticles3D = null
	if quality > 0:
		smoke = _emitter(_process_mat("wreck_smoke", {"spread": 15.0, "v": Vector2(1.5, 2.8), "g": 0.6, "damp": 0.4, "scale": Vector2(1.0, 1.8),
			"grow": [[0.0, 0.5], [1.0, 3.0]], "spin": true, "box": Vector3(0.6, 0.2, 1.0),
			"ramp": [[0.0, Color(0.1, 0.09, 0.08, 0.0)], [0.1, Color(0.1, 0.09, 0.08, 0.75)], [1.0, Color(0.22, 0.22, 0.22, 0.0)]]}),
			_smoke_mat("wreck_smoke", 0.0, 1.0), 26, 6.0)
		smoke.position = Vector3(0, 0.8, 0)
		root.add_child(smoke)
	var light := OmniLight3D.new()
	light.light_color = Color(1.0, 0.55, 0.22)
	light.omni_range = 9.0
	light.shadow_enabled = false
	light.position = Vector3(0, 1.0, 0)
	root.add_child(light)
	_wrecks.append({"root": root, "fire": fire, "smoke": smoke, "light": light, "t": 0.0})
	if _wrecks.size() > MAX_WRECK_FIRES:
		(_wrecks[0]["root"] as Node).queue_free()
		_wrecks.remove_at(0)

## A continuous emitter (for the wreck fires).
func _emitter(proc: ParticleProcessMaterial, draw: Material, amount: int, life: float) -> GPUParticles3D:
	var p := GPUParticles3D.new()
	p.amount = amount
	p.lifetime = life
	p.randomness = 0.3
	p.process_material = proc
	p.draw_pass_1 = _quad
	p.material_override = draw
	p.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	p.visibility_aabb = AABB(Vector3(-6, -2, -6), Vector3(12, 24, 12))
	p.local_coords = false
	p.emitting = true
	return p

# ---------------------------------------------------------------------------------------------------------
# per frame
# ---------------------------------------------------------------------------------------------------------

func _process(dt: float) -> void:
	for i in range(_fx.size() - 1, -1, -1):
		var f := _fx[i]
		f.t += dt
		var n: Node3D = f.node
		if not is_instance_valid(n):
			_fx.remove_at(i)
			continue
		var k: float = clampf(float(f.t) / float(f.life), 0.0, 1.0)
		match String(f.kind):
			"light":
				(n as OmniLight3D).light_energy = float(f.e) * (1.0 - k) * (1.0 - k)
			"tracer":
				var seg: float = f.seg
				var head: float = minf(float(f.t) * TRACER_SPEED + seg, float(f.len))
				var dir: Vector3 = f.dir
				var b := _basis_up(dir)
				n.global_transform = Transform3D(Basis(b.x * 0.035, dir * seg, b.z), (f.from as Vector3) + dir * (head - seg * 0.5))
		if k >= 1.0:
			n.queue_free()
			_fx.remove_at(i)
	_step_casings(dt)
	_step_wrecks(dt)

func _step_casings(dt: float) -> void:
	var col := weapons.collision if weapons != null else null
	for c in _casings:
		if c.rest:
			continue
		var n: Node3D = c.node
		c.t += dt
		var v: Vector3 = c.v
		v.y -= 9.8 * dt
		var p := n.global_position + v * dt
		var gy := col.ground_height(p.x, p.z) + 0.005 if col != null else 0.005
		if p.y < gy:
			p.y = gy
			if absf(v.y) < 0.6:
				c.rest = true
			v = Vector3(v.x * 0.5, -v.y * 0.35, v.z * 0.5)
			c.spin = (c.spin as Vector3) * 0.5
		c.v = v
		n.global_position = p
		n.rotation += (c.spin as Vector3) * dt
		if c.t > 6.0:
			c.rest = true

func _step_wrecks(dt: float) -> void:
	for i in range(_wrecks.size() - 1, -1, -1):
		var w := _wrecks[i]
		if not is_instance_valid(w.root):
			_wrecks.remove_at(i)
			continue
		w.t += dt
		var life := clampf(1.0 - (float(w.t) - WRECK_BURN * 0.66) / (WRECK_BURN * 0.34), 0.0, 1.0)
		var fire: GPUParticles3D = w.fire
		fire.amount_ratio = life
		var flick := 0.75 + 0.25 * sin(float(w.t) * 23.0) * sin(float(w.t) * 7.3 + 1.0)
		(w.light as OmniLight3D).light_energy = 3.2 * life * flick
		if w.smoke != null:
			(w.smoke as GPUParticles3D).amount_ratio = maxf(life, 0.35)
		if float(w.t) > WRECK_BURN + 8.0:
			(w.root as Node).queue_free()
			_wrecks.remove_at(i)
