class_name TrafficTest
extends Node3D
## Test scene for the traffic, signals, police and wanted systems (scenes/traffic_test.tscn).
## Loads data/level.json + collision.json, draws a cheap picture of the city (flat road quads, grey blocks and lots, a
## lamp ball per signal head), spawns traffic as the JS does, a Player and a car, and runs the systems.
##   godot --path godot res://scenes/traffic_test.tscn                 play: WASD / F as in the game; Enter raises the wanted level,
##                                                                     Backspace clears it, 1-5 set it; the bar shows what runs
##   godot --path godot res://scenes/traffic_test.tscn -- --bot        scripted run (tools/traffic_bot.gd), prints BOT PASS / FAIL
## Bot options: --steps=N (sim steps per rendered frame, default 1; headless runs go faster with 4+), --shots (windowed,
## save godot/shots/traffic_*.png), --traffic=N.

signal frame_done(dt: float)

var ctx: GameCtx
var collision: CollisionWorld
var sys: VehicleSys
var player: Player
var car: Vehicle
var level: Dictionary
var sim_time: float = 0.0
var bot_mode: bool = false
var steps_per_frame: int = 1
var drive_hook: Callable = Callable()   # called each step after the player update, before the systems (the bot drives with it)
var shot_cam: Camera3D
var hud: Label
var _lamp_mats: Dictionary = {}   # Signals.Light id -> {ew: [StandardMaterial3D], ns: [...]}
var _fixed_dt: float = 1.0 / 60.0
var profile: bool = false
var _prof: Array[int] = [0, 0, 0, 0]
var _prof_n: int = 0

func _ready() -> void:
	InputSetup.register()
	var traffic_n := -1
	for a in OS.get_cmdline_user_args():
		if a == "--bot":
			bot_mode = true
		elif a == "--prof":
			profile = true
		elif a.begins_with("--steps="):
			steps_per_frame = maxi(1, int(a.substr(8)))
		elif a.begins_with("--traffic="):
			traffic_n = int(a.substr(10))
	level = JSON.parse_string(FileAccess.get_file_as_string("res://data/level.json"))
	collision = CollisionWorld.new()
	collision.configure_ground_from_level(level)
	var n := collision.load_json("res://data/collision.json")
	print("collision solids: ", n)
	sys = VehicleSys.new(collision)
	var P: Dictionary = level["playable"]
	sys.set_bounds(P["minX"], P["minZ"], P["maxX"], P["maxZ"])
	_build_environment()
	_build_city()
	player = Player.new()
	add_child(player)
	player.playable = Rect2(P["minX"] + 6.0, P["minZ"] + 6.0, float(P["maxX"]) - float(P["minX"]) - 12.0, float(P["maxZ"]) - float(P["minZ"]) - 12.0)
	player.setup(sys)
	var sp: Dictionary = level["spawn"]["player"]
	player.spawn_at(sp["x"], sp["z"], sp["heading"])
	# a car in the kerb parking lane of 42nd St, just east of 8th Ave, to flee in
	car = Vehicle.create(sys, "sedan", -236.0, 197.2, -PI / 2.0, 5, false)
	add_child(car)
	ctx = GameCtx.new()
	ctx.events = GameEvents.new()
	ctx.rng = GameRng.new(7)
	if traffic_n >= 0:
		ctx.params["traffic"] = traffic_n
	ctx.attach(sys, player, level, self)
	ctx.build_systems()
	_build_signal_lamps()
	ctx.signals.changed.connect(_on_signal_changed)
	ctx.events.wanted.connect(func(l: int, p: int, r: String) -> void: print("[wanted] %d -> %d (%s) t=%.1f" % [p, l, r, ctx.time]))
	_build_hud()
	if bot_mode:
		var bot := TrafficBot.new()
		bot.name = "TrafficBot"
		add_child(bot)
		bot.start(self, OS.get_cmdline_user_args())

func _unhandled_input(event: InputEvent) -> void:
	if bot_mode:
		return
	if event is InputEventMouseButton and event.pressed and Input.mouse_mode != Input.MOUSE_MODE_CAPTURED:
		InputSetup.capture(true)
	elif event.is_action_pressed("pause"):
		InputSetup.capture(false)
	elif event is InputEventKey and event.pressed:
		match event.keycode:
			KEY_ENTER:
				ctx.events.crime.emit("assault", player.pos)
			KEY_BACKSPACE:
				ctx.wanted.set_level(0, "test")
			KEY_1, KEY_2, KEY_3, KEY_4, KEY_5:
				ctx.wanted.set_level(event.keycode - KEY_0, "test")

func _process(dt: float) -> void:
	dt = minf(dt, 0.1)
	if bot_mode and steps_per_frame > 1:
		for i in steps_per_frame:
			step(_fixed_dt)
	elif bot_mode:
		step(_fixed_dt)
	else:
		step(dt)
	_update_hud()

## one simulation step
func step(dt: float) -> void:
	var sdt := dt * ctx.time_scale
	var t0 := Time.get_ticks_usec()
	player.begin_frame(dt)
	player.update(sdt)
	if drive_hook.is_valid():
		drive_hook.call(sdt)
	var t1 := Time.get_ticks_usec()
	ctx.update(sdt)
	var t2 := Time.get_ticks_usec()
	sys.update(sdt)
	var t3 := Time.get_ticks_usec()
	if shot_cam == null or not shot_cam.current:
		player.update_camera(dt)
	player.end_frame()
	ctx.downed.update(dt)
	if profile:
		_prof[0] += t1 - t0
		_prof[1] += t2 - t1
		_prof[2] += t3 - t2
		_prof[3] += Time.get_ticks_usec() - t3
		_prof_n += 1
		if _prof_n == 300:
			print("  [prof us/step] player %d  systems %d  vehicles %d  camera %d" % [_prof[0] / 300, _prof[1] / 300, _prof[2] / 300, _prof[3] / 300])
			_prof = [0, 0, 0, 0]
			_prof_n = 0
	sim_time += dt
	frame_done.emit(dt)

# ---- the picture ---------------------------------------------------------------------------------------
func _mat(c: Color) -> StandardMaterial3D:
	var m := StandardMaterial3D.new()
	m.albedo_color = c
	m.roughness = 0.9
	return m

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
	sun.directional_shadow_max_distance = 160.0
	add_child(sun)

func _box(minx: float, maxx: float, minz: float, maxz: float, y0: float, y1: float, mat: Material, parent: Node) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = Vector3(maxx - minx, y1 - y0, maxz - minz)
	mi.mesh = bm
	mi.position = Vector3((minx + maxx) / 2.0, (y0 + y1) / 2.0, (minz + maxz) / 2.0)
	mi.material_override = mat
	parent.add_child(mi)
	return mi

func _build_city() -> void:
	var city := Node3D.new()
	city.name = "City"
	add_child(city)
	var b: Dictionary = level["bounds"]
	var ground := _mat(Color(0.30, 0.31, 0.30))
	_box(b["minX"] - 400.0, b["maxX"] + 400.0, b["minZ"] - 400.0, b["maxZ"] + 400.0, -0.3, -0.02, ground, city)
	var pave := _mat(Color(0.55, 0.55, 0.53))
	for bl: Dictionary in level["blocks"]:
		_box(bl["minX"], bl["maxX"], bl["minZ"], bl["maxZ"], -0.02, CollisionWorld.CURB_H, pave, city)
	var asphalt := _mat(Color(0.12, 0.12, 0.13))
	var yellow := _mat(Color(0.85, 0.7, 0.1))
	var idx := 0
	for s: Dictionary in level["streets"]:
		var h: float = s["half"]
		var c: float = s["c"]
		var y := 0.002 + 0.0006 * idx
		idx += 1
		if s["axis"] == "x":
			_box(s["from"], s["to"], c - h, c + h, -0.02, y, asphalt, city)
			if not s.get("oneway"):
				_box(s["from"], s["to"], c - 0.12, c + 0.12, y, y + 0.01, yellow, city)
		else:
			_box(c - h, c + h, s["from"], s["to"], -0.02, y, asphalt, city)
			if not s.get("oneway"):
				_box(c - 0.12, c + 0.12, s["from"], s["to"], y, y + 0.01, yellow, city)
	# lots: grey boxes, a little variety by height
	var lot_i := 0
	for lt: Dictionary in level["lots"]:
		var hh := float(lt.get("height", 20.0))
		var g := 0.45 + 0.25 * fposmod(sin(lot_i * 12.9898) * 43758.5, 1.0)
		lot_i += 1
		_box(lt["minX"], lt["maxX"], lt["minZ"], lt["maxZ"], 0.0, hh, _mat(Color(g, g * 0.97, g * 0.92)), city)

func _build_signal_lamps() -> void:
	# one pole and ball per corner: the NE and SW corners show the east-west state, NW and SE the north-south one
	var root := Node3D.new()
	root.name = "SignalLamps"
	add_child(root)
	for s in ctx.signals.lights:
		var mats := {"ew": [], "ns": []}
		for corner in [[1, 1, "ew"], [-1, -1, "ew"], [1, -1, "ns"], [-1, 1, "ns"]]:
			var px: float = s.x + float(corner[0]) * (s.half_x + 1.4)
			var pz: float = s.z + float(corner[1]) * (s.half_z + 1.4)
			var pole := MeshInstance3D.new()
			var cm := CylinderMesh.new()
			cm.top_radius = 0.1
			cm.bottom_radius = 0.1
			cm.height = 5.5
			pole.mesh = cm
			pole.position = Vector3(px, 2.75, pz)
			pole.material_override = _mat(Color(0.2, 0.2, 0.22))
			root.add_child(pole)
			var ball := MeshInstance3D.new()
			var sm := SphereMesh.new()
			sm.radius = 0.55
			sm.height = 1.1
			ball.mesh = sm
			ball.position = Vector3(px, 5.9, pz)
			var m := StandardMaterial3D.new()
			m.emission_enabled = true
			m.emission_energy_multiplier = 3.0
			ball.material_override = m
			root.add_child(ball)
			mats[corner[2]].append(m)
		_lamp_mats[s.id] = mats
		_paint(s)

func _paint(s: Signals.Light) -> void:
	var mats: Dictionary = _lamp_mats[s.id]
	for axis in ["ew", "ns"]:
		var col := Signals.lamp_color(s.ew if axis == "ew" else s.ns)
		for m: StandardMaterial3D in mats[axis]:
			m.albedo_color = col
			m.emission = col

func _on_signal_changed(s: Signals.Light) -> void:
	_paint(s)

func _build_hud() -> void:
	var layer := CanvasLayer.new()
	add_child(layer)
	hud = Label.new()
	hud.position = Vector2(16, 12)
	hud.add_theme_font_size_override("font_size", 18)
	hud.add_theme_color_override("font_color", Color.WHITE)
	hud.add_theme_color_override("font_outline_color", Color.BLACK)
	hud.add_theme_constant_override("outline_size", 6)
	layer.add_child(hud)

func _update_hud() -> void:
	var w := ctx.wanted
	var t := "t %.0f   traffic %d (spawned %d left %d crashed %d)   red-runs %d / %d entries   max stall %.1fs\n" % [
		ctx.time, ctx.traffic.cars.size(), ctx.traffic.info["spawned"], ctx.traffic.info["left"], ctx.traffic.info["crashed"],
		ctx.traffic.info["red_runs"], ctx.traffic.info["entries"], ctx.traffic.info["max_stall"]]
	t += "WANTED %d  %s%s   police units %d  officers %d   unseen %.1fs\n" % [w.level, "SEEN" if w.seen else "unseen", " (evading)" if w.evading else "", ctx.police.units.size(), ctx.police.officers.size(), w.unseen_for]
	if player.mode == "car":
		t += "%3d km/h" % roundi(absf(player.vehicle.speed) * 3.6)
	else:
		t += "on foot"
	if player.prompt != "":
		t += "   " + player.prompt
	if not bot_mode:
		t += "\nWASD, F car   Enter: crime   1-5: set stars   Backspace: clear"
	hud.text = t
