class_name Main
extends Node3D
## The game scene: built city (cell scenes streamed by CellStreamer), time of day, collision, vehicles, player.
##
## Default: the full game (GameSession: player on foot at level.spawn.player, traffic, pedestrians, police, weapons, HUD, pause
## menu, audio, free-roam mission, signal lamps).
## Command line (after `--`): --tod night|sunset|midday   --fly (flyover camera benchmark, no player)   --noplayer
##   --freecam (no player and no game systems: a fly camera, WASD + arrows, Q/E down/up; tools/shot.gd uses its own camera)
##   --nogame (the player and parked cars only, no gameplay systems)   --nocars (no physics parked cars)
##   --sync (load every cell before the first frame)   --bot (scripted playtest, scripts/game/main_bot.gd)
##   --shots (bot: save godot/shots/main_*.png)   --perf (print a frame-time breakdown, see GameSession.prof)
## `--shot` / `--cam` (tools/shot.gd) imply --freecam.
## Keys: T next time of day, Y rain on/off (plus those of InputSetup).

var level: Dictionary = {}
var collision: CollisionWorld
var sys: VehicleSys
var player: Player
var session: GameSession
var bot: MainBot
var tod: TimeOfDay
var streamer: CellStreamer
var render_scale: RenderScale
var load_ms: int = 0
var raining: bool = false
var flying: bool = false
var fly_cam: Camera3D
var fly_t: float = 0.0
var fly_stats: Array = []
var _parked: Dictionary = {}      # index -> Vehicle
var _parked_t: float = 0.0
var _args: PackedStringArray
var _no_player: bool = false
var _no_cars: bool = false
var _freecam: bool = false
var _gameplay: bool = false

const PARKED_SPAWN := 130.0
const PARKED_DESPAWN := 200.0

func _ready() -> void:
	var t0 := Time.get_ticks_msec()
	_args = OS.get_cmdline_user_args()
	_freecam = "--freecam" in _args or "--shot" in _args or "--cam" in _args
	_no_player = "--noplayer" in _args or _freecam or "--fly" in _args
	_gameplay = not _no_player and not "--nogame" in _args
	_no_cars = "--nocars" in _args
	flying = "--fly" in _args
	var sync_load := "--sync" in _args or "--shot" in _args or "--cam" in _args
	if _arg("--lightscale") != "":
		CellRoot.light_scale = float(_arg("--lightscale"))
	InputSetup.register()
	render_scale = RenderScale.new()
	add_child(render_scale)
	level = _read_json("res://data/level.json")
	var manifest := _read_json("res://data/manifest.json")
	MaterialLibrary.set_streets(level.get("streets", []))
	var tj: Dictionary = level.get("terminalJunction", {})
	if not tj.is_empty():
		MaterialLibrary.set_terminal_junction(float(tj["x"]), float(tj["z"]))
	WorldMaterials.ensure_init()

	tod = get_node_or_null("TimeOfDay") as TimeOfDay
	if tod == null:
		tod = TimeOfDay.new()
		tod.name = "TimeOfDay"
		add_child(tod)
	var arg_tod := _arg("--tod")
	if arg_tod != "":
		tod.set_preset(arg_tod)

	CustomGlobals.attach(tod)       # pushes the preset's glow gains into the custom materials
	collision = CollisionWorld.new()
	collision.load_json("res://data/collision.json")
	collision.configure_ground_from_level(level)
	if level.has("terrain") and collision.terrain == null:
		push_error("[main] the level's terrain did not load (the error above says why); stopping")
		get_tree().quit(1)
		return
	tod.screen_lights.ground = collision
	MaterialLibrary.set_grade(collision)
	sys = VehicleSys.new(collision)
	var pl: Dictionary = level.get("playable", {})
	if not pl.is_empty():
		sys.set_bounds(float(pl["minX"]), float(pl["minZ"]), float(pl["maxX"]), float(pl["maxZ"]))

	streamer = CellStreamer.new()
	streamer.name = "CellStreamer"
	add_child(streamer)
	var sp: Dictionary = level["spawn"]["player"]
	streamer.focus = Vector3(float(sp["x"]), 1.0, float(sp["z"]))
	streamer.setup(self, manifest["cells"], tod)
	if sync_load:
		var tl := Time.get_ticks_msec()
		streamer.load_all_blocking()
		print("[main] cells loaded synchronously in %d ms" % (Time.get_ticks_msec() - tl))
	streamer.all_loaded.connect(func(): print("[main] all cells loaded after %d ms" % (Time.get_ticks_msec() - t0)))

	# The game starts with a 60 fps limit, adjustable in the pause menu.
	# The benchmarks (--fly, --bot --perf=...) measure headroom, so they run uncapped.
	if flying or Array(_args).any(func(a: String) -> bool: return a.begins_with("--perf")):
		Engine.max_fps = 0
	if flying:
		fly_cam = Camera3D.new()
		fly_cam.far = 3000.0
		fly_cam.fov = 70.0
		add_child(fly_cam)
		fly_cam.current = true
	elif not _no_player:
		player = Player.new()
		add_child(player)
		if not pl.is_empty():
			player.playable = Rect2(float(pl["minX"]) + 6.0, float(pl["minZ"]) + 6.0, float(pl["maxX"]) - float(pl["minX"]) - 12.0, float(pl["maxZ"]) - float(pl["minZ"]) - 12.0)
		player.setup(sys)
		player.spawn_at(float(sp["x"]), float(sp["z"]), float(sp["heading"]))
		InputSetup.capture(false)
		if _gameplay:
			session = GameSession.new()
			add_child(session)
			session.setup(self, level, tod, sys, player, streamer)
			session.profile = "--perf" in _args
			if "--bot" in _args:
				bot = MainBot.new()
				bot.name = "MainBot"
				add_child(bot)
				bot.start(self, _args)
	elif _freecam and "--shot" not in _args and "--cam" not in _args:
		fly_cam = Camera3D.new()
		fly_cam.far = 3000.0
		fly_cam.position = Vector3(float(sp["x"]), 4.0, float(sp["z"]))
		add_child(fly_cam)
		fly_cam.current = true
	if sync_load:
		_spawn_parked(streamer.focus, 1e9)
	load_ms = Time.get_ticks_msec() - t0
	print("[main] materials: ", WorldMaterials.stats, " fallback shader ids: ", WorldMaterials.fallback_ids)

func _arg(key: String) -> String:
	var i := _args.find(key)
	if i >= 0 and i + 1 < _args.size():
		return _args[i + 1]
	return ""

func _read_json(path: String) -> Dictionary:
	var v: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	return v if v is Dictionary else {}

func _unhandled_input(event: InputEvent) -> void:
	if event is InputEventKey and event.pressed and not event.echo:
		if event.keycode == KEY_T:
			tod.next()
		elif event.keycode == KEY_Y:
			if session != null:
				session.set_rain(not raining)
			else:
				set_rain(not raining)
	if session != null:
		return
	if event is InputEventMouseButton and event.pressed and Input.mouse_mode != Input.MOUSE_MODE_CAPTURED and player != null:
		InputSetup.capture(true)
	elif event.is_action_pressed("pause"):
		InputSetup.capture(false)

func set_rain(on: bool) -> void:
	raining = on
	MaterialLibrary.set_rain(1.0 if on else 0.0)
	tod.set_wetness_override(0.95 if on else -1.0)

func _process(dt: float) -> void:
	dt = minf(dt, 0.1)
	var cam_pos := Vector3.ZERO
	if flying:
		_fly(dt)
		cam_pos = fly_cam.global_position
	elif session != null:
		session.step(dt)
		cam_pos = player.camera.global_position
		_parked_t -= dt
		if _parked_t <= 0.0:
			_parked_t = 0.5
			_spawn_parked(player.pos, PARKED_SPAWN)
	elif player != null:
		player.begin_frame(dt)
		player.update(dt)
		sys.update(dt)
		player.update_camera(dt)
		player.end_frame()
		cam_pos = player.camera.global_position
		_parked_t -= dt
		if _parked_t <= 0.0:
			_parked_t = 0.5
			_spawn_parked(player.pos, PARKED_SPAWN)
	elif fly_cam != null and _freecam:
		_freecam_move(dt)
		cam_pos = fly_cam.global_position
	else:
		var c := get_viewport().get_camera_3d()
		if c != null:
			cam_pos = c.global_position
	if cam_pos != Vector3.ZERO:
		streamer.focus = cam_pos

func _freecam_move(dt: float) -> void:
	var look := Input.get_vector("ui_left", "ui_right", "ui_up", "ui_down")
	fly_cam.rotation.y -= look.x * dt * 1.5
	fly_cam.rotation.x = clampf(fly_cam.rotation.x - look.y * dt * 1.5, -1.5, 1.5)
	var mv := Vector3(float(Input.is_key_pressed(KEY_D)) - float(Input.is_key_pressed(KEY_A)),
		float(Input.is_key_pressed(KEY_E)) - float(Input.is_key_pressed(KEY_Q)),
		float(Input.is_key_pressed(KEY_S)) - float(Input.is_key_pressed(KEY_W)))
	var speed := 40.0 if Input.is_key_pressed(KEY_SHIFT) else 12.0
	fly_cam.translate(mv * speed * dt)

## Parked cars of level.parked as physics vehicles, only near `around` (the hero car at the spawn is already in the
## export as a visual: skipped here).
func _spawn_parked(around: Vector3, radius: float) -> void:
	if _no_cars:
		return
	var list: Array = level.get("parked", [])
	for i in list.size():
		var pc: Dictionary = list[i]
		var dx := float(pc["x"]) - around.x
		var dz := float(pc["z"]) - around.z
		var d2 := dx * dx + dz * dz
		if _parked.has(i):
			var v: Vehicle = _parked[i]
			if not is_instance_valid(v):
				_parked.erase(i)
			elif d2 > PARKED_DESPAWN * PARKED_DESPAWN and v.parked and radius < 1e8:
				sys.remove(v)
				v.queue_free()
				_parked.erase(i)
			continue
		if pc.get("hero", false) or d2 > radius * radius:
			continue
		var v := Vehicle.create(sys, String(pc["type"]), float(pc["x"]), float(pc["z"]), float(pc["heading"]), int(pc.get("color", 0)), true)
		add_child(v)
		_parked[i] = v

# ---- flyover benchmark -----------------------------------------------------------------------------------------
func _fly(dt: float) -> void:
	fly_t += dt
	# a loop down 7th Ave at 12 m, round Times Square, west along 42nd
	var path := [Vector3(0, 6, 300), Vector3(0, 8, 100), Vector3(-2, 10, -60), Vector3(-6, 14, -250), Vector3(-120, 12, -190), Vector3(-200, 10, 0), Vector3(-250, 6, 190), Vector3(-60, 6, 194), Vector3(0, 6, 150)]
	var u := fmod(fly_t * 0.04, 1.0) * path.size()
	var i := int(u)
	var a: Vector3 = path[i % path.size()]
	var b: Vector3 = path[(i + 1) % path.size()]
	var c: Vector3 = path[(i + 2) % path.size()]
	var p := a.lerp(b, u - i)
	var q := b.lerp(c, clampf(u - i, 0.0, 1.0))
	fly_cam.global_position = p
	fly_cam.look_at(p + (b - a).normalized() * 30.0 + Vector3(0, 4, 0), Vector3.UP)
	if int(fly_t * 4.0) != int((fly_t - dt) * 4.0):
		fly_stats.append([Engine.get_frames_per_second(), RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_DRAW_CALLS_IN_FRAME), RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_PRIMITIVES_IN_FRAME)])
	_unused(q)
	if fly_t > 22.0:
		_report_fly()

func _unused(_x: Variant) -> void:
	pass

## Called by tools/shot.gd after the scene is up. Cells were loaded synchronously because of --shot / --cam; the streamer
## drives their lod from the current camera every frame.
func shot_ready(_args_d: Dictionary) -> void:
	pass

func _report_fly() -> void:
	var fps: Array = fly_stats.map(func(r): return float(r[0]))
	var dc: Array = fly_stats.map(func(r): return float(r[1]))
	var prim: Array = fly_stats.map(func(r): return float(r[2]))
	# skip the first 8 samples (2 s): shader compilation / streaming warm-up
	fps = fps.slice(8)
	dc = dc.slice(8)
	prim = prim.slice(8)
	var sorted := fps.duplicate()
	sorted.sort()
	print("[fly] load %d ms | fps avg %.1f min %.0f p5 %.0f | draw calls avg %.0f max %.0f | primitives avg %.2fM max %.2fM" % [
		load_ms, _avg(fps), sorted[0], sorted[int(sorted.size() * 0.05)], _avg(dc), dc.max(), _avg(prim) / 1e6, prim.max() / 1e6])
	get_tree().quit()

func _avg(a: Array) -> float:
	var t := 0.0
	for v in a:
		t += float(v)
	return t / maxf(a.size(), 1)
