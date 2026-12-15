class_name GameSession
extends Node
## The playable game around the built city (the Godot counterpart of src/game/index.js + the update loop of src/main.js).
## Main creates one after the world, the VehicleSys and the Player exist; this wires every gameplay system to them:
##   GameCtx (events, signals, nav, wanted, traffic, police, downed) + Peds + Weapons / Rockets / WeaponFx + MissionRunner
##   (free roam) + Hud (minimap from level.json) + WeaponWheel + PauseMenu + AudioMixer + SignalLamps (lamp colours on the
##   world's signal meshes).
## Per frame, the order of the JS game: mission, downed (real time), player, peds, traffic, police, wanted, then the vehicle
## physics, the weapons and the camera. `time_scale` of Downed slows the simulation; the weapon wheel slows Engine.time_scale.
## The pause menu pauses the scene tree, so nothing here runs while it is open.

signal frame_done(dt: float)

var main: Node3D
var level: Dictionary
var tod: TimeOfDay
var sys: VehicleSys
var player: Player
var ctx: GameCtx
var peds: Peds
var weapons: Weapons
var fx: WeaponFx
var hud: Hud
var wheel: WeaponWheel
var pause: PauseMenu
var mission: MissionRunner
var audio: AudioMixer
var lamps: SignalLamps
var fps_label: Label
var frame_counter: bool = false
var hud_hidden: bool = false
var prof: Dictionary = {}          # name -> accumulated microseconds, when `profile` is on (frame breakdown)
var prof_max: Dictionary = {}      # name -> the longest single step in microseconds
var profile: bool = false
var last_step_us: int = 0           # duration of the latest step()

var _volume: float = 1.0
var _audio_level: float = 1.0

## Build everything. `main` is the Main scene (owns the level, the streamer, the TimeOfDay, the player and the parked cars).
func setup(p_main: Node3D, p_level: Dictionary, p_tod: TimeOfDay, p_sys: VehicleSys, p_player: Player, streamer: CellStreamer) -> void:
	name = "GameSession"
	main = p_main
	level = p_level
	tod = p_tod
	sys = p_sys
	player = p_player
	ctx = GameCtx.new()
	ctx.events = GameEvents.new()
	add_child(ctx.events)       # (a Node that is not in the tree is never freed)
	ctx.rng = GameRng.new(int(level.get("seed", 1)))
	ctx.attach(sys, player, level, main)
	ctx.build_systems()
	ctx.tod_label = String(tod.preset.get("label", ""))
	_forward_player_events()

	peds = Peds.new()
	peds.name = "Peds"
	add_child(peds)
	peds.setup(ctx)
	peds.tod_name = tod.current

	weapons = Weapons.new()
	add_child(weapons)
	weapons.setup(player, ctx.collision, sys, ctx)
	fx = WeaponFx.new()
	add_child(fx)
	fx.setup(weapons)

	hud = (load("res://scenes/ui/hud.tscn") as PackedScene).instantiate()
	add_child(hud)
	hud.set_level(level)
	hud.bind(player, weapons, ctx.wanted)
	hud.blips_provider = _blips
	hud.connect_downed(ctx.downed)
	wheel = WeaponWheel.new()
	hud.canvas.add_child(wheel)
	wheel.setup(player, weapons)

	mission = MissionRunner.new()
	add_child(mission)
	mission.player = player
	mission.hud = hud
	mission.wanted = ctx.wanted
	mission.downed = ctx.downed
	mission.events = ctx.events
	mission.level = level
	mission.collision = ctx.collision
	if not mission.load_mission("res://data_missions/free_roam.json"):
		push_error("[game] cannot load res://data_missions/free_roam.json")
	mission.begin()
	mission.roam()
	ctx.events.fail_requested.connect(mission.fail)
	ctx.downed.finished.connect(mission.resume)
	ctx.downed.audio_level.connect(func(l: float) -> void:
		_audio_level = l
		_apply_volume())

	audio = AudioMixer.new()
	audio.name = "Audio"
	add_child(audio)
	audio.bind_sys(sys)
	audio.bind_player(player)
	audio.bind_events(ctx.events)
	audio.bind_tod(tod)
	# weapon one-shots (the shot itself reaches the mixer through events.shot)
	weapons.sfx.connect(func(snd: String, pos: Vector3, gain: float, rate: float) -> void:
		if snd != "pistol_shot":
			audio.play(snd, {"pos": pos, "gain": gain, "rate": rate}))

	pause = PauseMenu.new()
	add_child(pause)
	pause.setup(player, level, hud.map)
	pause.settings["tod"] = tod.current
	pause.setting_changed.connect(_on_setting)
	pause.paused.connect(func(on: bool) -> void:
		hud.set_shown(not on and not hud_hidden)
		ctx.events.pause.emit(on))
	pause.quit_requested.connect(func() -> void: get_tree().quit())

	tod.changed.connect(_on_tod)

	lamps = SignalLamps.new()
	var lights_json: Variant = JSON.parse_string(FileAccess.get_file_as_string("res://data/lights.json"))
	assert(lights_json is Array, "res://data/lights.json is missing or not an array")
	lamps.setup(ctx.signals, lights_json, streamer.cells)
	streamer.cell_loaded.connect(func(id: String) -> void:
		lamps.add_cell(streamer.loaded[id] as CellRoot))
	for id in streamer.loaded:
		lamps.add_cell(streamer.loaded[id] as CellRoot)

	fps_label = Label.new()
	fps_label.position = Vector2(12, 8)
	fps_label.add_theme_color_override("font_outline_color", Color.BLACK)
	fps_label.add_theme_constant_override("outline_size", 5)
	fps_label.visible = false
	var layer := CanvasLayer.new()
	layer.layer = 40
	layer.add_child(fps_label)
	add_child(layer)

## Player signals -> the event bus (what the JS player emitted on G.events) and the car-jack of traffic cars.
func _forward_player_events() -> void:
	var ev := ctx.events
	player.entered_vehicle.connect(func(v: Vehicle) -> void:
		ev.enter_vehicle.emit(v)
		if v.is_police:
			hud.toast("E  Siren", 3.0)
		if ctx.traffic.cars.has(v):
			# a driver was in it: out he comes, and the police hear of it (player.js `jacked`)
			var d := v.door_pos("L")
			peds.driver_out(d.x, d.z, v.heading + PI, player.pos.x, player.pos.z)
			ev.car_jacked.emit(v))
	player.exited_vehicle.connect(func(v: Vehicle) -> void: ev.exit_vehicle.emit(v))
	player.footstep.connect(func(p: Vector3, run: bool) -> void: ev.footstep.emit(p, run))
	player.jumped.connect(func(p: Vector3) -> void: ev.jump.emit(p))
	player.landed.connect(func(p: Vector3, i: float) -> void: ev.land.emit(p, i))
	player.downed.connect(func() -> void: ev.player_down.emit())

func _blips() -> Array:
	var out: Array = []
	for u in ctx.police.units:
		if u.state != "leave":
			out.append({"x": u.v.pos.x, "z": u.v.pos.z, "kind": "police"})
	var mp: Variant = mission.marked_pos()
	if mp != null:
		out.append({"x": mp.x, "z": mp.z, "kind": "target"})
	var door: Variant = (level.get("store", {}) as Dictionary).get("door")
	if door != null:
		out.append({"x": door["x"], "z": door["z"], "kind": "store"})
	var lc := player.last_car
	if lc != null and is_instance_valid(lc) and player.mode == "foot" and lc.is_inside_tree():
		out.append({"x": lc.pos.x, "z": lc.pos.z, "heading": lc.heading, "kind": "car"})
	return out

# ---- settings, time of day, weather ------------------------------------------------------------------------------
func _apply_volume() -> void:
	AudioServer.set_bus_volume_db(0, linear_to_db(maxf(_volume * _audio_level, 0.0001)))

func _on_setting(key: String, value: Variant) -> void:
	match key:
		"tod":
			tod.set_preset(String(value))
		"rain":
			set_rain(bool(value))
		"resolution_scale":
			(main as Main).render_scale.user_scale = float(value)
		"volume":
			_volume = float(value)
			_apply_volume()
		"frame_counter":
			set_frame_counter(bool(value))
		"mouse_sens":
			player.sens_scale = float(value)

func _on_tod(name_: String, preset: Dictionary) -> void:
	peds.tod_name = name_
	ctx.tod_label = String(preset.get("label", ""))
	pause.settings["tod"] = name_
	hud.toast(ctx.tod_label)

func set_rain(on: bool) -> void:
	main.set_rain(on)
	peds.rain = 1.0 if on else 0.0
	pause.settings["rain"] = on
	hud.toast("Rain" if on else "Clear")

func set_frame_counter(on: bool) -> void:
	frame_counter = on
	fps_label.visible = on
	pause.settings["frame_counter"] = on

func _unhandled_input(event: InputEvent) -> void:
	if event.is_action_pressed("pause") and not pause.active:
		pause.open()
	elif event.is_action_pressed("fps"):
		set_frame_counter(not frame_counter)
	elif event.is_action_pressed("hud"):
		hud_hidden = not hud_hidden
		hud.set_shown(not hud_hidden)
	elif event.is_action_pressed("retry"):
		mission.retry_pressed = true
	elif event is InputEventMouseButton and event.pressed and Input.mouse_mode != Input.MOUSE_MODE_CAPTURED and not pause.active:
		InputSetup.capture(true)

# ---- the frame ---------------------------------------------------------------------------------------------------
func _p(label: String, t0: int) -> int:
	var t := Time.get_ticks_usec()
	if profile:
		prof[label] = int(prof.get(label, 0)) + t - t0
		prof_max[label] = maxi(int(prof_max.get(label, 0)), t - t0)
	return t

## One simulation step: dt = what the engine says (already scaled by Engine.time_scale from the weapon wheel).
func step(dt: float) -> void:
	dt = minf(dt, 0.1)
	var real_dt := dt / maxf(Engine.time_scale, 0.001)
	var sdt := dt * ctx.time_scale
	var t := Time.get_ticks_usec()
	var step_t0 := t
	ctx.mission_live = mission.live
	mission.update(sdt)
	ctx.downed.update(real_dt)
	t = _p("mission", t)
	player.begin_frame(dt)
	player.update(sdt)
	t = _p("player", t)
	peds.update(sdt)
	t = _p("peds", t)
	ctx.update(sdt)
	t = _p("systems(traffic,police,signals)", t)
	sys.update(sdt)
	t = _p("vehicles", t)
	weapons.update(sdt)
	t = _p("weapons", t)
	player.update_camera(dt)
	player.end_frame()
	t = _p("camera", t)
	lamps.flush()
	t = _p("lamps", t)
	if frame_counter:
		fps_label.text = "%d fps" % Engine.get_frames_per_second()
	last_step_us = Time.get_ticks_usec() - step_t0
	frame_done.emit(dt)

func _exit_tree() -> void:
	lamps.dispose()
	ctx.dispose()
