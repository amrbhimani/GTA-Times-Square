class_name WeaponsTest
extends Node3D
## Test level for the weapons / HUD / pause / wheel / mission phase (scenes/weapons_test.tscn): flat ground, a row of target
## people that take damage and fall, a parked car that takes damage and burns out, a wall, the Player carrying all eight weapons
## and the HUD. Also the model of how the main game wires these pieces together:
##
##   player.begin_frame(dt); player.update(dt); sys.update(dt); weapons.update(dt); player.update_camera(dt); player.end_frame()
##   weapons.wanted_request -> wanted.at_least      (or pass a GameCtx to Weapons.setup and Wanted.crime does the witnessing)
##   weapons.vehicle_destroyed, explosion, shot, impact ...  -> fx / audio modules (WeaponFx is the placeholder)
##   hud.bind(player, weapons, wanted); hud.connect_downed(downed); wheel.setup(player, weapons); pause.setup(...)
##
## Run:  godot --path godot res://scenes/weapons_test.tscn          (click to capture the mouse; Q wheel, 1-8, R, Esc pause)
## Bot:  godot --path godot --fixed-fps 60 res://scenes/weapons_test.tscn -- --bot     (screenshots to godot/shots/ui_*.png)

signal frame_done(dt: float)

## a person for the weapons to hurt: the actor interface of weapons.gd, a placeholder body that falls over when it dies
class TestTarget extends Node3D:
	var alive: bool = true
	var active: bool = true
	var kind: String = "ped"
	var health: float = 100.0
	var pos: Vector3:
		get:
			return position
		set(v):
			position = v
	var body: PlaceholderCharacter
	var fall: float = 0.0
	var hurt_log: Array[float] = []

	func _init() -> void:
		body = PlaceholderCharacter.new()
		add_child(body)

	func damage(amount: float, _from: Variant = null) -> void:
		if not alive:
			return
		health -= amount
		hurt_log.append(amount)
		if health <= 0.0:
			alive = false
			health = 0.0
			body.play("die")

	func revive(at: Vector3) -> void:
		alive = true
		health = 100.0
		fall = 0.0
		hurt_log.clear()
		position = at
		body.rotation.x = 0.0

	func _process(dt: float) -> void:
		if not alive and fall < 1.0:
			fall = minf(1.0, fall + dt * 3.0)
			body.rotation.x = -fall * PI * 0.5
			body.position.y = fall * 0.25

## the bits of Wanted the weapons touch (replace with Wanted from wanted.gd)
class StubWanted extends RefCounted:
	var level: int = 0
	var evading: bool = false
	var seen: bool = true
	var log: Array[String] = []

	func at_least(n: int, reason: String = "") -> void:
		log.append("%d %s" % [n, reason])
		level = maxi(level, n)

const GROUND := 600.0

var collision: CollisionWorld
var sys: VehicleSys
var player: Player
var weapons: Weapons
var fx: WeaponFx
var hud: Hud
var wheel: WeaponWheel
var pause: PauseMenu
var mission: MissionRunner
var wanted: StubWanted = StubWanted.new()
var targets: Array[TestTarget] = []
var car: Vehicle
var level: Dictionary = {}
var bot_mode: bool = false
var sim_time: float = 0.0

func _ready() -> void:
	InputSetup.register()
	collision = CollisionWorld.new()
	sys = VehicleSys.new(collision)
	sys.set_bounds(-GROUND / 2.0 + 5.0, -GROUND / 2.0 + 5.0, GROUND / 2.0 - 5.0, GROUND / 2.0 - 5.0)
	_build_environment()
	_build_ground()
	player = Player.new()
	add_child(player)
	player.playable = Rect2(-GROUND / 2.0 + 18.0, -GROUND / 2.0 + 18.0, GROUND - 36.0, GROUND - 36.0)
	player.setup(sys)
	player.spawn_at(0.0, 0.0, 0.0)
	_build_targets()
	weapons = Weapons.new()
	add_child(weapons)
	weapons.setup(player, collision, sys)
	weapons.rng.seed = 7
	for t in targets:
		weapons.actors.append(t)
		Weapons.register_actor(collision, t)
	weapons.wanted_request.connect(wanted.at_least)
	fx = WeaponFx.new()
	add_child(fx)
	fx.setup(weapons)
	# the HUD from its scene, with the level (the real city if it has been exported, a small stand-in otherwise)
	hud = (load("res://scenes/ui/hud.tscn") as PackedScene).instantiate()
	add_child(hud)
	var lp := "res://data/level.json"
	if FileAccess.file_exists(lp):
		var parsed: Variant = JSON.parse_string(FileAccess.get_file_as_string(lp))
		if parsed is Dictionary:
			level = parsed
	if level.is_empty():
		level = CityMap.fallback_level()
	hud.set_level(level)
	hud.bind(player, weapons, wanted)
	hud.blips_provider = _blips
	wheel = WeaponWheel.new()
	hud.canvas.add_child(wheel)
	wheel.setup(player, weapons)
	pause = PauseMenu.new()
	add_child(pause)
	pause.setup(player, level, hud.map)
	pause.paused.connect(func(on: bool) -> void: hud.set_shown(not on))
	mission = MissionRunner.new()
	add_child(mission)
	mission.player = player
	mission.hud = hud
	mission.wanted = wanted
	mission.level = level
	mission.collision = collision
	mission.load_mission("res://data_missions/free_roam.json")
	mission.begin()
	mission.roam()
	weapons.live_check = func() -> bool: return mission.live
	for a in OS.get_cmdline_user_args():
		if a == "--bot":
			bot_mode = true
	if bot_mode:
		var bot := WeaponsBot.new()
		bot.name = "WeaponsBot"
		add_child(bot)
		bot.start(self)
	else:
		InputSetup.capture(false)
		hud.say("Test", "Click to capture the mouse. Q wheel, 1-8 weapons, R reload, Esc pause.", 6.0)

func _blips() -> Array:
	var out: Array = []
	if car != null:
		out.append({"x": car.pos.x, "z": car.pos.z, "kind": "car", "heading": car.heading})
	for t in targets:
		if t.alive:
			out.append({"x": t.position.x, "z": t.position.z, "kind": "target"})
	return out

func _unhandled_input(event: InputEvent) -> void:
	if bot_mode:
		return
	if event is InputEventMouseButton and event.pressed and Input.mouse_mode != Input.MOUSE_MODE_CAPTURED and not pause.active:
		InputSetup.capture(true)
	elif event.is_action_pressed("pause") and not pause.active:
		pause.open()

func _process(dt: float) -> void:
	dt = minf(dt, 0.1)
	player.begin_frame(dt)
	player.update(dt)
	sys.update(dt)
	weapons.update(dt)
	mission.update(dt)
	player.update_camera(dt)
	player.end_frame()
	sim_time += dt
	frame_done.emit(dt)

# ---- the level -----------------------------------------------------------------------------------
func _build_environment() -> void:
	var sky_mat := ProceduralSkyMaterial.new()
	sky_mat.sky_top_color = Color(0.12, 0.2, 0.42)
	sky_mat.sky_horizon_color = Color(0.55, 0.6, 0.7)
	sky_mat.ground_horizon_color = Color(0.4, 0.42, 0.45)
	sky_mat.ground_bottom_color = Color(0.2, 0.22, 0.25)
	var sky := Sky.new()
	sky.sky_material = sky_mat
	var env := Environment.new()
	env.background_mode = Environment.BG_SKY
	env.sky = sky
	env.ambient_light_source = Environment.AMBIENT_SOURCE_SKY
	env.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	var we := WorldEnvironment.new()
	we.environment = env
	add_child(we)
	var sun := DirectionalLight3D.new()
	sun.rotation_degrees = Vector3(-35, -35, 0)
	sun.light_energy = 0.9
	sun.shadow_enabled = true
	sun.directional_shadow_max_distance = 120.0
	add_child(sun)

func _grid_texture() -> ImageTexture:
	var n := 256
	var img := Image.create(n, n, false, Image.FORMAT_RGB8)
	img.fill(Color(0.28, 0.29, 0.3))
	for i in n:
		for j in n:
			if (i % 64) < 2 or (j % 64) < 2:
				img.set_pixel(i, j, Color(0.2, 0.21, 0.22))
			elif ((i / 64) + (j / 64)) % 2 == 0:
				img.set_pixel(i, j, Color(0.31, 0.32, 0.33))
	img.generate_mipmaps()
	return ImageTexture.create_from_image(img)

func _build_ground() -> void:
	var m := MeshInstance3D.new()
	var pm := PlaneMesh.new()
	pm.size = Vector2(GROUND, GROUND)
	m.mesh = pm
	var mat := StandardMaterial3D.new()
	mat.albedo_texture = _grid_texture()
	mat.uv1_scale = Vector3(GROUND / 8.0, GROUND / 8.0, 1.0)
	mat.texture_filter = BaseMaterial3D.TEXTURE_FILTER_LINEAR_WITH_MIPMAPS_ANISOTROPIC
	mat.roughness = 0.9
	m.material_override = mat
	m.name = "Ground"
	add_child(m)
	# a wall to shoot at, 60 m ahead
	collision.add_box({"minX": -20.0, "maxX": 20.0, "minZ": 60.0, "maxZ": 64.0, "y0": 0.0, "y1": 12.0, "tag": "building"})
	var w := MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = Vector3(40, 12, 4)
	w.mesh = bm
	w.position = Vector3(0, 6, 62)
	var wm := StandardMaterial3D.new()
	wm.albedo_color = Color(0.45, 0.3, 0.26)
	w.material_override = wm
	add_child(w)

func _build_targets() -> void:
	# a row of people 10 to 16 m ahead, a parked car to the right, one person standing beside the car for the blast
	for i in 5:
		var t := TestTarget.new()
		t.name = "Target%d" % i
		add_child(t)
		t.position = Vector3(-6.0 + i * 3.0, 0, 14.0)
		targets.append(t)
	car = Vehicle.create(sys, "sedan", 14.0, 24.0, 0.3, 5, true)
	add_child(car)
	var bystander := TestTarget.new()
	bystander.name = "Bystander"
	add_child(bystander)
	bystander.position = Vector3(10.5, 0, 21.0)
	targets.append(bystander)
