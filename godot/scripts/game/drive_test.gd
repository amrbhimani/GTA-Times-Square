class_name DriveTest
extends Node3D
## Self-contained test level for the player controller, driving physics and cameras (scenes/drive_test.tscn).
## Flat gridded ground, a kerb strip, a ramp, boxes and poles registered in the CollisionWorld and drawn, parked cars,
## a sun and a ProceduralSky. The player spawns on foot beside a car. WASD / mouse as in the browser game (click to
## capture the mouse, Esc to release, F to get in or out). Run:
##   godot --path godot res://scenes/drive_test.tscn
## With `-- --bot` the scripted bot (tools/drive_bot.gd) plays it and the process exits with the result.

signal frame_done(dt: float)

var collision: CollisionWorld
var sys: VehicleSys
var player: Player
var car: Vehicle
var sim_time: float = 0.0
var hud: Label
var bot_mode: bool = false
var audio: AudioMixer

const GROUND := 600.0

func _ready() -> void:
	InputSetup.register()
	collision = CollisionWorld.new()
	sys = VehicleSys.new(collision)
	sys.set_bounds(-GROUND / 2.0 + 5.0, -GROUND / 2.0 + 5.0, GROUND / 2.0 - 5.0, GROUND / 2.0 - 5.0)
	_build_environment()
	_build_ground()
	_build_obstacles()
	_build_cars()
	player = Player.new()
	add_child(player)
	player.playable = Rect2(-GROUND / 2.0 + 18.0, -GROUND / 2.0 + 18.0, GROUND - 36.0, GROUND - 36.0)
	player.setup(sys)
	player.spawn_at(0.0, 0.0, 0.0)
	_build_hud()
	audio = AudioMixer.new()
	audio.name = "Audio"
	add_child(audio)
	audio.bind_sys(sys)
	audio.bind_player(player)
	audio.bind_events(GameEvents.instance())
	for a in OS.get_cmdline_user_args():
		if a == "--bot" or a == "--phys":
			bot_mode = true
	if bot_mode:
		var bot := DriveBot.new()
		bot.name = "DriveBot"
		add_child(bot)
		bot.start(self, OS.get_cmdline_user_args())
	else:
		InputSetup.capture(false)

func _unhandled_input(event: InputEvent) -> void:
	if bot_mode:
		return
	if event is InputEventMouseButton and event.pressed and Input.mouse_mode != Input.MOUSE_MODE_CAPTURED:
		InputSetup.capture(true)
	elif event.is_action_pressed("pause"):
		InputSetup.capture(false)

func _process(dt: float) -> void:
	dt = minf(dt, 0.1)
	player.begin_frame(dt)
	player.update(dt)
	sys.update(dt)
	player.update_camera(dt)
	player.end_frame()
	sim_time += dt
	_update_hud()
	frame_done.emit(dt)

# ---- the level -----------------------------------------------------------------------------------
func _build_environment() -> void:
	var sky_mat := ProceduralSkyMaterial.new()
	sky_mat.sky_top_color = Color(0.25, 0.45, 0.8)
	sky_mat.sky_horizon_color = Color(0.65, 0.75, 0.85)
	sky_mat.ground_horizon_color = Color(0.6, 0.62, 0.62)
	sky_mat.ground_bottom_color = Color(0.3, 0.32, 0.34)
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
	sun.rotation_degrees = Vector3(-50, -35, 0)
	sun.shadow_enabled = true
	sun.directional_shadow_max_distance = 120.0
	add_child(sun)

static func _grid_texture() -> ImageTexture:
	# a tile of 8 m: 2 m minor lines, darker edge lines, so motion over the ground is readable
	var n := 256
	var img := Image.create(n, n, false, Image.FORMAT_RGB8)
	img.fill(Color(0.42, 0.44, 0.43))
	for i in n:
		for j in n:
			var on_minor := (i % 64) < 2 or (j % 64) < 2
			var on_major := i < 4 or j < 4
			if on_major:
				img.set_pixel(i, j, Color(0.12, 0.13, 0.13))
			elif on_minor:
				img.set_pixel(i, j, Color(0.3, 0.32, 0.31))
			elif ((i / 64) + (j / 64)) % 2 == 0:
				img.set_pixel(i, j, Color(0.46, 0.48, 0.47))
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

func _mat(c: Color) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_color = c
	m.roughness = 0.8
	return m

func _add_box(minx: float, maxx: float, minz: float, maxz: float, y1: float, tag: String, col: Color) -> void:
	collision.add_box({"minX": minx, "maxX": maxx, "minZ": minz, "maxZ": maxz, "y0": 0.0, "y1": y1, "tag": tag})
	var mi := MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = Vector3(maxx - minx, y1, maxz - minz)
	mi.mesh = bm
	mi.position = Vector3((minx + maxx) / 2.0, y1 / 2.0, (minz + maxz) / 2.0)
	mi.material_override = _mat(col)
	add_child(mi)

func _add_pole(x: float, z: float, r: float, y1: float) -> void:
	collision.add_circle({"x": x, "z": z, "r": r, "y0": 0.0, "y1": y1, "tag": "pole"})
	var mi := MeshInstance3D.new()
	var cm := CylinderMesh.new()
	cm.top_radius = r
	cm.bottom_radius = r
	cm.height = y1
	mi.mesh = cm
	mi.position = Vector3(x, y1 / 2.0, z)
	mi.material_override = _mat(Color(0.25, 0.27, 0.3))
	add_child(mi)

func _build_obstacles() -> void:
	# buildings along the east side, a crate wall the bot can hit, a row of poles, a low bench
	_add_box(40.0, 60.0, -20.0, 30.0, 18.0, "building", Color(0.55, 0.35, 0.3))
	_add_box(40.0, 60.0, 50.0, 100.0, 26.0, "building", Color(0.35, 0.4, 0.55))
	_add_box(-3.0, 3.0, 140.0, 144.0, 3.0, "barrier", Color(0.9, 0.55, 0.1))   # the crate wall in the road
	_add_box(-14.0, -12.0, -3.0, 1.0, 0.45, "prop", Color(0.5, 0.35, 0.2))      # a bench he can hop on
	_add_box(-25.0, -20.0, 25.0, 27.0, 1.0, "prop", Color(0.3, 0.5, 0.3))
	for i in 8:
		_add_pole(-20.0, 30.0 + i * 8.0, 0.18, 6.0)
	_add_pole(10.0, 20.0, 0.5, 2.5)
	# kerb strip (ground height 0.15, CURB_H), drawn as a thin box
	collision.ground_rects.append({"minX": -9.0, "maxX": -5.0, "minZ": -GROUND / 2.0, "maxZ": GROUND / 2.0, "y": CollisionWorld.CURB_H})
	var k := MeshInstance3D.new()
	var kb := BoxMesh.new()
	kb.size = Vector3(4.0, CollisionWorld.CURB_H, GROUND)
	k.mesh = kb
	k.position = Vector3(-7.0, CollisionWorld.CURB_H / 2.0, 0.0)
	k.material_override = _mat(Color(0.6, 0.6, 0.58))
	add_child(k)
	# a ramp rising 0.8 m over 10 m along +Z at x 12..18, z 70..80, then a flat top to z 84
	collision.ground_ramps.append({"minX": 12.0, "maxX": 18.0, "minZ": 70.0, "maxZ": 80.0, "axis": "z", "y_start": 0.0, "y_end": 0.8})
	collision.ground_rects.append({"minX": 12.0, "maxX": 18.0, "minZ": 80.0, "maxZ": 84.0, "y": 0.8})
	var r := MeshInstance3D.new()
	var rb := BoxMesh.new()
	var ang := atan2(0.8, 10.0)
	var rl := sqrt(100.0 + 0.64)
	rb.size = Vector3(6.0, 0.1, rl)
	r.mesh = rb
	r.position = Vector3(15.0, 0.4 - 0.05 * cos(ang), 75.0)
	r.rotation.x = -ang
	r.material_override = _mat(Color(0.7, 0.2, 0.2))
	add_child(r)
	var top := MeshInstance3D.new()
	var tb := BoxMesh.new()
	tb.size = Vector3(6.0, 0.8, 4.0)
	top.mesh = tb
	top.position = Vector3(15.0, 0.4, 82.0)
	top.material_override = _mat(Color(0.7, 0.2, 0.2))
	add_child(top)

func _build_cars() -> void:
	# the car he spawns beside: a driveable saloon, at rest
	car = Vehicle.create(sys, "sedan", 3.4, 0.0, 0.0, 5, false)
	add_child(car)
	for spec in [["taxi", -4.0, 12.0, PI / 2.0], ["hatch", 8.0, 14.0, 0.2], ["suv", 25.0, -10.0, 0.0], ["supercar", -30.0, 0.0, 0.0]]:
		var v := Vehicle.create(sys, spec[0], spec[1], spec[2], spec[3], 2, true)
		add_child(v)

func _build_hud() -> void:
	var layer := CanvasLayer.new()
	add_child(layer)
	hud = Label.new()
	hud.position = Vector2(16, 12)
	hud.add_theme_font_size_override("font_size", 20)
	hud.add_theme_color_override("font_color", Color.WHITE)
	hud.add_theme_color_override("font_outline_color", Color.BLACK)
	hud.add_theme_constant_override("outline_size", 6)
	layer.add_child(hud)

func _update_hud() -> void:
	var t := ""
	if player.mode == "car":
		t = "%3d km/h   %s   hdg %5.1f" % [roundi(absf(player.vehicle.speed) * 3.6), player.vehicle.type, rad_to_deg(player.vehicle.heading)]
	else:
		t = "on foot  %.1f m/s" % player.speed
	if player.prompt != "":
		t += "\n" + player.prompt
	t += "\nWASD move/drive  Shift sprint  Space jump/handbrake  F enter/exit  V first person  mouse look (click to capture, Esc)"
	hud.text = t
