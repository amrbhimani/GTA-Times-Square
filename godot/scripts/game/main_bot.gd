class_name MainBot
extends Node
## Playtest of the whole game in the real city (scenes/main.tscn, started by `-- --bot`). It plays like a person would, through
## the same inputs (GameInput's virtual layer, key events for T / Y / Esc), and watches the systems:
##   spawn on the ground at level.spawn.player, walk, pedestrians walk, traffic moves and stops at red lights (the traffic's own
##   counter and an independent position check), a shot at a pedestrian raises the wanted level, police spawn and close in,
##   the booking / respawn sequence completes with the stars cleared, get into the nearest parked car, drive 100 m along its
##   street without falling through, get out; T and Y change the time of day and the rain; the pause menu opens, its settings
##   apply, it closes and the world is frozen meanwhile; the minimap is built from the real level.json and tracks the player;
##   the signal lamp analysis found the heads and the vertex colours follow the signal state; no script / engine errors.
## Prints `BOT PASS (n checks, 0 failed)` or `BOT FAIL` and quits with 0 / 1. If the simulation stops stepping for
## STALL_SECONDS of real time it prints `BOT FAIL (stalled)` with the section and quits with 1.
## Options: --shots (windowed only: godot/shots/main_*.png), --perf=SECONDS (measure the frame time instead of playing:
## prints average / 1 % low fps and the GameSession.prof breakdown; use windowed with --disable-vsync),
## --feel=CSV_PATH (on-foot movement and camera probe: a fixed input script, one CSV row per frame; see _feel()),
## --anim=DIR (animation review in the real game: a fixed input script, each motion saved as a strip of frames from the
## game's own camera; see _anim()), --police-car (only the spawn checks and the police-car section: a cruiser whose officers
## are out is taken, driven, its siren worked; see _police_car()).
## Run: godot --headless --path godot --fixed-fps 60 res://scenes/main.tscn -- --bot
##      godot --path godot --fixed-fps 60 res://scenes/main.tscn -- --bot --shots

## counts engine / script errors (OS.add_logger): the log must stay clean
class ErrorLog extends Logger:
	var errors: Array[String] = []
	var warnings: int = 0
	## RID errors of the headless dummy renderer while the cell scenes are still being loaded on the loader thread (its RID
	## owner is not thread safe; the real renderers are): counted apart, and only in headless mode
	var streaming: bool = true
	var headless_race: int = 0
	func _log_error(function: String, file: String, line: int, code: String, rationale: String, _editor_notify: bool, error_type: int, _backtraces: Array[ScriptBacktrace]) -> void:
		if error_type == Logger.ERROR_TYPE_WARNING:
			warnings += 1
		elif streaming and DisplayServer.get_name() == "headless" and (file.ends_with("rid_owner.h") or file.ends_with("mesh_storage.h")):
			headless_race += 1
		elif errors.size() < 20:
			errors.append("%s:%d %s %s" % [file.get_file(), line, code, rationale])
		else:
			errors.append("")

const RED_ENTRY_LIMIT := 3.5   # seconds a lamp has been red when a car reaches the intersection box (all-red clearance is 2 s)

var M: Main
var S: GameSession
var ctx: GameCtx
var P: Player
var fails: Array[String] = []
var checks: int = 0
var sim: float = 0.0
# Every wait below counts simulated time, which only moves when the session steps. If the step stops (seen once when an
# export rewrote godot/data under a running bot), nothing would end the run, so real time is watched too.
const STALL_SECONDS := 30.0   # DESIGN: real seconds without a simulation step before the run is declared stuck (a clean run steps every frame; the pause-menu section holds the step for 20 frames)
var _section: String = ""
var _step_at_ms: int = 0
var _shots: bool = false
var _shots_dir: String = ""
var _log := ErrorLog.new()
var _perf_secs: float = 0.0
var _feel_path: String = ""
var _feel_rows: PackedStringArray = []
var _feel_phase: String = ""
var _anim_dir: String = ""
var _police_car_only: bool = false
var _anim_video: bool = false   # --anim-video: every frame of each motion whole (DIR/<motion>_city/f00000.jpg), for ffmpeg
var _feel_sole: Array = [[], []]       # each foot's sole points last frame (heel, ball, toe tip) and which was lowest
var _feel_low: Array[int] = [0, 0]
# monitors
var _red_viol: int = 0
var _red_log: Array[String] = []
var _waited_at_red: int = 0
var _entered: Dictionary = {}          # "car:intersection" -> seconds the lamp had been red when the car entered
var _traffic_steps: int = 0
var _hook: Callable = Callable()      # called every simulation step before the systems (a driver)
var _min_ground_gap: float = 1e9      # player y minus ground, lowest seen
var _max_below: float = 0.0
var _pol_first: float = -1.0          # distance of the nearest police unit when the first one appeared
var _pol_min: float = 1e9
var _pol_pursued: bool = false

func start(m: Main, args: PackedStringArray) -> void:
	M = m
	S = m.session
	ctx = S.ctx
	P = m.player
	process_mode = Node.PROCESS_MODE_ALWAYS
	_shots = "--shots" in args and DisplayServer.get_name() != "headless"
	_shots_dir = ProjectSettings.globalize_path("res://shots")
	DirAccess.make_dir_recursive_absolute(_shots_dir)
	for a in args:
		if a.begins_with("--perf="):
			_perf_secs = float(a.substr(7))
		if a.begins_with("--feel="):
			_feel_path = a.substr(7)
		if a.begins_with("--anim="):
			_anim_dir = a.substr(7)
		if a == "--anim-video":
			_anim_video = true
		if a == "--police-car":
			_police_car_only = true
	OS.add_logger(_log)
	S.frame_done.connect(_on_step)
	_run()

# ---- helpers -------------------------------------------------------------------------------------------------
func _check(ok: bool, msg: String) -> void:
	checks += 1
	if ok:
		print("  ok    ", msg)
	else:
		fails.append(msg)
		print("  FAIL  ", msg)

func _finish() -> void:
	for a in InputSetup.BINDINGS:
		Input.action_release(a.action)
	var errs := _log.errors.filter(func(e: String) -> bool: return e != "")
	_check(errs.is_empty(), "no engine or script errors in the log (%d warnings ignored, %d headless RID-race errors while streaming ignored): %s" % [_log.warnings, _log.headless_race, errs.slice(0, 5)])
	print("BOT %s (%d checks, %d failed)" % ["PASS" if fails.is_empty() else "FAIL", checks, fails.size()])
	for f in fails:
		print("   - ", f)
	get_tree().quit(0 if fails.is_empty() else 1)

func _frames(n: int) -> void:
	for i in n:
		await get_tree().process_frame

## a named part of the run: printed, and named by the stall watchdog
func _begin(section: String) -> void:
	_section = section
	print("== ", section)

## the simulation has not stepped for STALL_SECONDS of real time: fail loudly and quit, since no simulated-time wait can end
func _stalled() -> void:
	set_process(false)
	print("BOT FAIL (stalled): no simulation step for %.0f s of real time in section '%s' at simulated time %.1f s. Was godot/data or the project changed while the bot ran (an export, an import, a second Godot)?" % [STALL_SECONDS, _section, sim])
	get_tree().quit(1)

## simulated seconds (frames of the session), not real time
func _secs(s: float) -> void:
	var t_end := sim + s
	while sim < t_end:
		await S.frame_done

func _until(cond: Callable, timeout: float) -> bool:
	var t_end := sim + timeout
	while sim < t_end:
		if cond.call():
			return true
		await S.frame_done
	return cond.call()

func _shot(shot_name: String) -> void:
	if not _shots:
		return
	await RenderingServer.frame_post_draw
	var img := get_viewport().get_texture().get_image()
	var path := "%s/main_%s.png" % [_shots_dir, shot_name]
	img.save_png(path)
	print("  shot  ", path)

func _key(code: Key, pressed: bool = true) -> void:
	var e := InputEventKey.new()
	e.keycode = code
	e.physical_keycode = code
	e.pressed = pressed
	Input.parse_input_event(e)

func _tap_key(code: Key) -> void:
	_key(code, true)
	await _frames(2)
	_key(code, false)
	await _frames(2)

func _ground(p: Vector3) -> float:
	return ctx.collision.ground_height(p.x, p.z)

func _dist2(a: Vector3, b: Vector3) -> float:
	return Vector2(a.x - b.x, a.z - b.z).length()

# ---- monitors, once per simulation step ------------------------------------------------------------------------
func _on_step(dt: float) -> void:
	sim += dt
	_step_at_ms = Time.get_ticks_msec()
	if _hook.is_valid():
		_hook.call(dt)
	if P.mode == "foot" and P.enabled and P.alive and P.xfer.is_empty():
		var gap := P.pos.y - _ground(P.pos)
		_min_ground_gap = minf(_min_ground_gap, gap)
		_max_below = maxf(_max_below, -gap)
	if ctx.wanted.level > 0 and not ctx.police.units.is_empty():
		var nd := 1e9
		for u in ctx.police.units:
			nd = minf(nd, _dist2(u.v.pos, P.pos))
			if u.state == "pursue":
				_pol_pursued = true
		if _pol_first < 0.0:
			_pol_first = nd
		_pol_min = minf(_pol_min, nd)
	_traffic_steps += 1
	if _traffic_steps % 6 == 0:
		_watch_traffic()

func _watch_traffic() -> void:
	for t in ctx.traffic.recs:
		var v := t.v
		var s := ctx.signals.at(v.pos.x, v.pos.z, -1.0)
		if s != null and v.speed >= 3.0 and t.turn == null:
			var along_x := absf(sin(v.heading)) > 0.97
			var along_z := absf(cos(v.heading)) > 0.97
			if (along_x or along_z) and t.k < t.lane.its.size() and t.lane.its[t.k].i_id == s.id:
				# a car that enters the box on a lamp that has been red for more than RED_ENTRY_LIMIT ran it (a car
				# that passed the stop bar on amber needs up to two seconds more to reach the box at walking pace)
				var axis := "x" if along_x else "z"
				var key := "%d:%s" % [t.id, s.id]
				if not _entered.has(key):
					_entered[key] = Signals.red_age(s, axis)
					if float(_entered[key]) > RED_ENTRY_LIMIT:
						_red_viol += 1
						if _red_log.size() < 5:
							_red_log.append("car %d entered %s on %s red for %.1f s (section '%s', %.0f s in)" % [t.id, s.id, axis, float(_entered[key]), _section, sim])
		# waiting at a red: stopped within 14 m of the box of a signal showing red for its axis
		if absf(v.speed) < 0.3 and t.k < t.lane.its.size():
			var it := t.lane.its[t.k]
			var sg: Signals.Light = ctx.signals.find(it.i_id)
			if sg != null and sg.state_for(t.lane.ax) == "red" and absf((v.pos.x if t.lane.ax == "x" else v.pos.z) - it.at) < it.half + 14.0:
				_waited_at_red += 1

# ---- the run -------------------------------------------------------------------------------------------------------
func _run() -> void:
	await _frames(5)
	M.tod.set_preset("night")     # (a stray T key from the keyboard must not change the run)
	if _perf_secs > 0.0:
		await _perf()
		return
	if _feel_path != "":
		await _feel()
		return
	if _anim_dir != "":
		await _anim()
		return
	var level := M.level
	var sp: Dictionary = level["spawn"]["player"]
	_begin("spawn")
	await _secs(1.5)
	var spawn_v := Vector3(float(sp["x"]), 0.0, float(sp["z"]))
	_check(P.mode == "foot" and P.alive, "the player starts on foot and alive")
	_check(_dist2(P.pos, spawn_v) < 3.0, "at the spawn point of level.json (%.1f m off)" % _dist2(P.pos, spawn_v))
	_check(absf(P.pos.y - _ground(P.pos)) < 0.2, "standing on the ground (y %.2f, ground %.2f)" % [P.pos.y, _ground(P.pos)])
	_check(P.camera.current and P.camera.is_inside_tree(), "the chase camera is the current camera")
	_check(S.mission.phase == "roam" and S.mission.live, "free roam is live")
	await _until(func() -> bool: return M.streamer.is_complete(), 90.0)
	_log.streaming = false
	var cells_total: int = M.streamer.cells.size()
	_check(M.streamer.bases.size() == cells_total and M.streamer.is_complete(), "all %d bases and %d local cells loaded" % [cells_total, M.streamer.loaded.size()])
	_check(not M.streamer.loaded.is_empty() and M.get("_parked") != null, "parked cars are spawned around the player (%d)" % M._parked.size())
	await _shot("01_spawn_foot")
	if _police_car_only:
		_begin("police car")
		await _police_car()
		_finish()
		return

	_begin("signal lamps on the world meshes")
	var st := S.lamps.stats
	_check(int(st["heads"]) > 20 and int(st["ped_heads"]) > 20, "signal heads found in the exported meshes (%d vehicle, %d pedestrian heads, %d skipped)" % [st["heads"], st["ped_heads"], st["skipped_heads"]])
	_check(int(st["skipped_heads"]) <= int(st["heads"]) / 20 + 1, "few heads the analysis could not place (%d)" % st["skipped_heads"])
	_check(int(st["lights"]) > 0 and int(st["halos"]) > 0, "glow lights and halos recoloured (%d lights, %d halos)" % [st["lights"], st["halos"]])
	var sync_ok := 0
	var sync_n := 0
	for c in S.lamps.cells:
		for l in c.lenses:
			if l.kind != "veh":
				continue
			sync_n += 1
			var col := S.lamps._lens_color(l)
			var o: int = l.verts[0] * c.stride + c.color_off
			if absi(int(c.bytes[o]) - clampi(roundi(col.r * 255.0), 0, 255)) <= 1 and absi(int(c.bytes[o + 1]) - clampi(roundi(col.g * 255.0), 0, 255)) <= 1:
				sync_ok += 1
	_check(sync_n > 0 and sync_ok == sync_n, "lens vertex colours follow the signal state (%d / %d)" % [sync_ok, sync_n])
	var lit := 0
	for c in S.lamps.cells:
		for l in c.lenses:
			if l.kind == "veh" and l.last.r + l.last.g + l.last.b > 0.5:
				lit += 1
	_check(lit > 0 and lit < sync_n, "some lamps lit, most dark (%d of %d)" % [lit, sync_n])

	_begin("walking")
	var p0 := P.pos
	P.input.hold("move_forward")
	await _secs(2.0)
	P.input.release("move_forward")
	_check(_dist2(P.pos, p0) > 2.0, "walks forward (%.1f m in 2 s)" % _dist2(P.pos, p0))
	_check(absf(P.pos.y - _ground(P.pos)) < 0.5, "still on the ground after walking (y %.2f, ground %.2f)" % [P.pos.y, _ground(P.pos)])

	_begin("pedestrians and traffic")
	var peds_at: Array = []
	for p in ctx.peds.slice(0, 40):
		peds_at.append([p, p.pos])
	var cars_at: Array = []
	for v in ctx.traffic.cars:
		cars_at.append([v, v.pos])
	_check(ctx.peds.size() > 100, "pedestrians exist (%d)" % ctx.peds.size())
	_check(ctx.traffic.cars.size() >= 8, "traffic cars exist (%d)" % ctx.traffic.cars.size())
	await _secs(12.0)
	var walked := 0
	for e in peds_at:
		if e[0].alive and _dist2(e[0].pos, e[1]) > 2.0:
			walked += 1
	_check(walked >= 10, "pedestrians walk (%d of %d moved more than 2 m in 12 s)" % [walked, peds_at.size()])
	var drove := 0
	for e in cars_at:
		if is_instance_valid(e[0]) and _dist2(e[0].pos, e[1]) > 8.0:
			drove += 1
	_check(drove >= cars_at.size() / 3, "traffic cars move (%d of %d moved more than 8 m in 12 s)" % [drove, cars_at.size()])
	await _shot("02_street_foot")

	if _shots:     # the lamps of a head that faces him, 15 to 45 m away, a few seconds apart (lit lamps in two states)
		var look: SignalLamps.Lens = null
		var best := 1e9
		for c in S.lamps.cells:
			for l in c.lenses:
				if l.kind != "veh" or l.lamp != "red":
					continue
				var to := P.pos + Vector3(0, 1.5, 0) - l.pos
				var d := to.length()
				if d > 15.0 and d < 45.0 and l.facing.dot(to / d) > 0.8 and d < best and ctx.collision.line_of_sight(l.pos, P.pos + Vector3(0, 1.5, 0)):
					best = d
					look = l
		if look != null:
			for i in 4:
				_aim_at(look.pos)
				await _secs(0.3)
			await _shot("09_signals_a")
			await _secs(10.0)
			for i in 4:
				_aim_at(look.pos)
				await _secs(0.3)
			await _shot("09_signals_b")
			P.yaw = float(sp["heading"])
			P.pitch = -0.1
		else:
			print("  (no signal head faces the spawn within 45 m: no signal shot)")

	_begin("keys T and Y")
	var tod0 := M.tod.current
	await _tap_key(KEY_T)
	_check(M.tod.current != tod0, "T switches the time of day (%s -> %s)" % [tod0, M.tod.current])
	_check(S.peds.tod_name == M.tod.current and S.pause.settings["tod"] == M.tod.current, "peds and the pause menu follow it")
	await _tap_key(KEY_Y)
	_check(M.raining and MaterialLibrary.rain_amount > 0.5 and S.peds.rain > 0.5, "Y turns rain on (rain_amount %.2f)" % MaterialLibrary.rain_amount)
	await _tap_key(KEY_Y)
	_check(not M.raining and MaterialLibrary.rain_amount < 0.01, "Y turns it off again")
	M.tod.set_preset("night")

	_begin("pause menu")
	var t_before := ctx.time
	await _tap_key(KEY_ESCAPE)
	_check(S.pause.active and get_tree().paused, "Esc opens the pause menu and pauses the tree")
	t_before = ctx.time
	await _frames(20)
	_check(is_equal_approx(ctx.time, t_before), "the game clock stands still while paused (%.3f -> %.3f)" % [t_before, ctx.time])
	S.pause.set_setting("tod", "sunset")
	_check(M.tod.current == "sunset", "pause setting tod applies")
	S.pause.set_setting("rain", true)
	_check(M.raining and MaterialLibrary.rain_amount > 0.5, "pause setting rain applies")
	S.pause.set_setting("rain", false)
	S.pause.set_setting("volume", 0.5)
	_check(absf(AudioServer.get_bus_volume_db(0) - linear_to_db(0.5)) < 0.1, "pause setting volume applies (%.1f dB)" % AudioServer.get_bus_volume_db(0))
	S.pause.set_setting("volume", 1.0)
	S.pause.set_setting("mouse_sens", 2.0)
	_check(is_equal_approx(P.sens_scale, 2.0), "pause setting mouse sensitivity applies")
	S.pause.set_setting("mouse_sens", 1.0)
	S.pause.set_setting("resolution_scale", 0.8)
	_check(is_equal_approx(get_viewport().scaling_3d_scale, RenderScale.auto_scale(get_viewport().get_visible_rect().size) * 0.8), "pause setting resolution scale applies")
	S.pause.set_setting("resolution_scale", 1.0)
	S.pause.set_setting("frame_counter", true)
	_check(S.fps_label.visible, "pause setting frame counter applies")
	S.pause.set_setting("frame_counter", false)
	S.pause.set_setting("tod", "night")
	await _shot("06_pause_menu")
	await _tap_key(KEY_ESCAPE)
	await _frames(3)
	_check(not S.pause.active and not get_tree().paused, "Esc closes it and the game runs again")
	await _secs(0.5)
	_check(ctx.time > t_before + 0.3, "the game clock runs again")

	_begin("HUD minimap with the real level.json")
	var map := S.hud.map
	_check(map != null and map.level.get("streets", []).size() == level["streets"].size() and map.level.get("lots", []).size() == level["lots"].size(), "the map is built from the real level (%d streets, %d lots)" % [level["streets"].size(), level["lots"].size()])
	_check(map != null and map.w > 1000.0 and map.h > 400.0, "map covers the city (%.0f x %.0f m)" % [map.w, map.h])
	_check(absf(float(S.hud.radar_args["cx"]) - P.pos.x) < 1.0 and absf(float(S.hud.radar_args["cz"]) - P.pos.z) < 1.0, "the radar is centred on the player")
	_check(S.hud.location_street != "", "the HUD names the street (%s, %s)" % [S.hud.location_street, S.hud.location_district])
	if DisplayServer.get_name() != "headless":
		await _frames(8)
		var img := map.texture.get_image()
		var seen := {}
		for i in 400:
			seen[img.get_pixel((i * 7919) % img.get_width(), (i * 104729) % img.get_height()).to_html()] = true
		_check(seen.size() > 4, "the map texture has content (%d distinct colours in 400 samples, %dx%d)" % [seen.size(), img.get_width(), img.get_height()])
	await _shot("05_hud")

	_begin("shooting a pedestrian")
	await _shoot_ped()
	_begin("police")
	await _police()
	_begin("driving")
	await _drive()
	_begin("police car")
	await _police_car()
	_begin("traffic and signals over the whole run")
	if _waited_at_red == 0:
		await _secs(40.0)
	_check(_waited_at_red > 0, "traffic cars were seen waiting at red lights (%d samples)" % _waited_at_red)
	_check(_red_viol == 0 and int(ctx.traffic.info["red_runs"]) == 0, "no car ran a red light (independent check %d %s, traffic counter %d of %d entries)" % [_red_viol, _red_log, ctx.traffic.info["red_runs"], ctx.traffic.info["entries"]])
	_check(_max_below < 0.3, "the player never sank under the ground on foot (lowest %.2f m below)" % _max_below)
	_finish()

# ---- shooting ----------------------------------------------------------------------------------------------------
func _aim_at(p: Vector3) -> void:
	var d := p - P.camera.global_position
	P.yaw = atan2(d.x, d.z)
	P.pitch = atan2(d.y, Vector2(d.x, d.z).length())

## the nearest living pedestrian between 4 and 30 m that he has a clear line to, or null
func _pick_ped() -> Peds.Ped:
	var best := 1e9
	var target: Peds.Ped = null
	for p in ctx.peds:
		if not p.alive or p.driver:
			continue
		var d := _dist2(p.pos, P.pos)
		if d < 4.0 or d > 30.0 or d >= best:
			continue
		if ctx.collision.line_of_sight(P.pos + Vector3(0, 1.5, 0), p.pos + Vector3(0, 1.2, 0)):
			best = d
			target = p
	return target

func _shoot_ped() -> void:
	S.weapons.equip("rifle", true)
	await _secs(1.5)
	var target := _pick_ped()
	for attempt in 6:      # none in sight: stand 6 m from the nearest person
		if target != null:
			break
		var near: Peds.Ped = null
		var nd := 1e9
		for p in ctx.peds:
			var d := _dist2(p.pos, P.pos)
			if p.alive and d < nd and d > 4.0:
				nd = d
				near = p
		var o := near.pos + Vector3(near.pos.x - P.pos.x, 0, near.pos.z - P.pos.z).normalized() * -6.0
		P.spawn_at(o.x, o.z, P.yaw)
		await _secs(1.0)
		target = _pick_ped()
	_check(target != null, "found a pedestrian in line of sight")
	if target == null:
		return
	var w0: int = ctx.wanted.level
	var kills0: int = S.weapons.stats["kills"]
	var hits0: int = S.weapons.stats["hits"]
	var T := {"target": target}
	# the aim follows the person every step (a person who is hit runs; the next one in sight is the target then)
	_hook = func(_dt: float) -> void:
		var tg: Peds.Ped = T["target"]
		if tg == null or not tg.alive or _dist2(tg.pos, P.pos) > 30.0:
			tg = _pick_ped()
			T["target"] = tg
		if tg == null:
			P.input.release("fire")
			return
		_aim_at(tg.pos + Vector3(0, 1.1, 0))
		if int(S.weapons.inv.rifle.mag) == 0:
			P.input.tap("reload")
		P.input.hold("aim")
		P.input.hold("fire")
	await _secs(1.2)
	await _shot("07_shooting")
	await _until(func() -> bool: return int(S.weapons.stats["kills"]) > kills0, 20.0)
	_hook = Callable()
	P.input.release("fire")
	P.input.release("aim")
	_check(int(S.weapons.stats["hits"]) > hits0 and int(S.weapons.stats["kills"]) > kills0, "the rifle hits and kills a pedestrian (%s)" % [S.weapons.stats])
	await _secs(0.5)
	_check(ctx.wanted.level >= 1 and w0 == 0, "a bystander hit raises the wanted level (%d stars)" % ctx.wanted.level)
	await _secs(1.0)
	_check(S.hud.stars == ctx.wanted.level, "the HUD shows the stars (%d)" % S.hud.stars)

# ---- police ------------------------------------------------------------------------------------------------------
func _police() -> void:
	var ok := await _until(func() -> bool: return ctx.police.units.size() > 0, 60.0)
	_check(ok, "police units spawn (%d)" % ctx.police.units.size())
	if not ok:
		return
	var seen_blip := [false]
	await _until(func() -> bool:
		for b in S._blips():
			if b.kind == "police":
				seen_blip[0] = true
		return _pol_pursued and seen_blip[0], 90.0)
	_check(_pol_pursued and _pol_first > 30.0 and _pol_min < _pol_first - 20.0, "police spawn away from him and close in (%.0f m -> %.0f m, a unit in pursuit: %s)" % [_pol_first, _pol_min, _pol_pursued])
	_check(seen_blip[0], "police show on the minimap blips")
	if _shots:     # the picture is of a cruiser in view
		await _until(func() -> bool: return _pol_min < 28.0, 40.0)
	await _shot("03_wanted_chase")
	var respawned := [false]
	ctx.downed.respawned.connect(func(_i: Dictionary) -> void: respawned[0] = true)
	var wanted_start := ctx.wanted.level
	var resolved := await _until(func() -> bool: return ctx.wanted.level == 0 or respawned[0], 240.0)
	_check(resolved, "the chase ends: stars %d -> %d, booked screen shown %s" % [wanted_start, ctx.wanted.level, respawned[0]])
	if respawned[0] or ctx.downed.active:
		await _until(func() -> bool: return not ctx.downed.active, 30.0)
		_check(ctx.wanted.level == 0 and P.enabled and P.alive and P.health > 99.0, "after the booking: stars cleared, player back on his feet and enabled")
		_check(absf(P.pos.y - _ground(P.pos)) < 0.3, "released onto the ground (y %.2f, ground %.2f)" % [P.pos.y, _ground(P.pos)])
		_check(S.mission.phase == "roam", "free roam resumes (%s)" % S.mission.phase)
	await _until(func() -> bool: return ctx.police.units.is_empty(), 60.0)
	_check(ctx.police.units.is_empty(), "police units stand down")

# ---- a police car ----------------------------------------------------------------------------------------------
## At the level's spawn point (police reach it: the police section is played there), two stars, standing still: a cruiser comes, its officers get out; he gets into it by the driver's door (F), the unit lets
## go of it, the siren is off and E works it, he drives off, the officers stay behind on foot and go once the stars do.
## (Through the section he counts as having just fired, so officers keep their distance instead of arresting him, and his
## health is held up; until the officers are out the stars are held, so they cannot run out while a unit is still on its
## way: what is tested is the car, not the fight or the search.)
func _police_car() -> void:
	if P.mode == "car":
		P.exit_vehicle()
	var sp: Dictionary = M.level["spawn"]["player"]
	ctx.wanted.set_level(0, "bot")   # (stars left from earlier in the run would keep their old last-known place)
	P.spawn_at(float(sp["x"]), float(sp["z"]), float(sp["heading"]))
	await _secs(1.0)
	var hold_stars := [true]
	_hook = func(_dt: float) -> void:
		ctx.last_shot = ctx.time
		P.health = 100.0
		if hold_stars[0]:
			ctx.wanted.at_least(2, "bot")
	ctx.wanted.set_level(2, "bot")
	var crew_seen := [false]
	var ok := await _until(func() -> bool:
		for u in ctx.police.units:
			if not u.dismounted and u.v.crewed:
				crew_seen[0] = true
			if u.out:
				return true
		return false, 120.0)
	hold_stars[0] = false
	_check(crew_seen[0], "a cruiser with its officers inside cannot be taken (crewed while it drives)")
	var seen_units := []
	for u in ctx.police.units:
		seen_units.append("%s %.0f m %.1f m/s" % [u.state, _dist2(u.v.pos, P.pos), u.v.speed])
	_check(ok, "a cruiser stops and its officers get out (stars %d, seen %s, units %s)" % [ctx.wanted.level, ctx.wanted.seen, seen_units])
	if not ok:
		_hook = Callable()
		return
	var unit: Police.Unit = null
	for u in ctx.police.units:
		if u.out:
			unit = u
	var car := unit.v
	_check(not car.crewed and unit.officers.size() == 2, "with its officers out it is empty (%d officers on foot)" % unit.officers.size())
	var door := car.door_pos("L")
	P.spawn_at(door.x - sin(car.heading) * 3.0, door.z - cos(car.heading) * 3.0, car.heading)
	await _secs(0.3)
	await _shot("10_police_car_empty")
	P.spawn_at(door.x, door.z, car.heading)
	await _secs(0.2)
	_check(P.near_car == car, "standing at its driver's door, F would get him into the police car")
	P.input.tap("enter")
	var inside := await _until(func() -> bool: return P.mode == "car" and P.vehicle == car, 5.0)
	_check(inside, "F gets him into the police car (%s)" % P.mode)
	_check(not ctx.police.units.has(unit), "the unit lets go of its car")
	_check(not bool(car.light_state.siren), "its siren is off when he takes it")
	_check(ctx.wanted.level >= 2, "the stars stay (%d)" % ctx.wanted.level)
	_check(ctx.police.officers.size() >= 2, "its officers stay on foot (%d)" % ctx.police.officers.size())
	await _secs(0.2)
	P.input.tap("siren")
	await _secs(0.2)
	_check(bool(car.light_state.siren), "E puts the siren on")
	await _shot("11_police_car_siren")
	P.input.tap("siren")
	await _secs(0.2)
	_check(not bool(car.light_state.siren), "E again puts it off")
	var from := car.pos
	P.input.hold("throttle")
	await _secs(3.0)
	P.input.release("throttle")
	_check(_dist2(car.pos, from) > 8.0, "he drives it (%.0f m in 3 s)" % _dist2(car.pos, from))
	ctx.wanted.set_level(0, "bot")
	await _secs(0.5)
	_check(ctx.police.officers.is_empty(), "the carless officers go when the stars do (%d left)" % ctx.police.officers.size())
	_check(S.sys.vehicles.has(car) and P.vehicle == car, "the police car stays his")
	_hook = Callable()
	P.input.hold("brake")
	await _until(func() -> bool: return absf(car.speed) < 0.5, 6.0)
	P.input.release("brake")
	P.input.tap("exit")
	await _until(func() -> bool: return P.mode == "foot", 5.0)
	_check(P.mode == "foot", "F gets him out of it again")
	await _secs(0.5)
	_check(P.near_car == car, "the empty police car can be got into again")

# ---- driving -----------------------------------------------------------------------------------------------------
func _drive() -> void:
	ctx.wanted.set_level(0, "bot")
	await _secs(1.0)
	# parked cars of level.parked (the game spawns them as the player comes within range) with a free road ahead, nearest first
	var cands: Array[Dictionary] = []
	for pc: Dictionary in M.level["parked"]:
		if pc.get("hero", false):
			continue
		var cd := _dist2(Vector3(float(pc["x"]), 0.0, float(pc["z"])), P.pos)
		if cd < 400.0 and _road_clear_at(float(pc["x"]), float(pc["z"]), float(pc["heading"])):
			pc["_d"] = cd
			cands.append(pc)
	cands.sort_custom(func(a: Dictionary, b: Dictionary) -> bool: return float(a["_d"]) < float(b["_d"]))
	_check(not cands.is_empty(), "parked cars with a clear road ahead within 400 m (%d, nearest %.0f m)" % [cands.size(), float(cands[0]["_d"]) if not cands.is_empty() else -1.0])
	if cands.is_empty():
		return
	var R: Dictionary = {}
	var tries := 0
	for pc in cands.slice(0, 4):
		tries += 1
		# go there; the car is spawned as he comes near
		var spot := Vector3(float(pc["x"]), 0.0, float(pc["z"]))
		P.spawn_at(spot.x - sin(float(pc["heading"])) * 6.0, spot.z - cos(float(pc["heading"])) * 6.0, float(pc["heading"]))
		await _secs(1.5)
		var car: Vehicle = null
		for v in S.sys.vehicles:
			if not v.is_police and absf(v.pos.x - spot.x) < 0.8 and absf(v.pos.z - spot.z) < 0.8:
				car = v
		if car == null:
			print("  (attempt %d: no car appeared at %s)" % [tries, spot])
			continue
		R = await _drive_one(car)
		if bool(R["entered"]) and float(R["net"]) > 90.0:
			break
		print("  (attempt %d with %s %s: entered %s, %.0f m)" % [tries, car.type, car.pos, R["entered"], R["net"]])
		if P.mode == "car":
			P.exit_vehicle()
		await _secs(0.5)
	if R.is_empty():
		_check(false, "no parked car could be driven (%d tried)" % tries)
		return
	_check(bool(R["entered"]), "F gets him into the car (%s)" % R.get("type", "?"))
	_check(float(R["net"]) > 90.0, "drove %.0f m along the street (path %.0f m, attempt %d)" % [R["net"], R["path"], tries])
	_check(float(R["min_gap"]) > -0.6 and float(R["max_gap"]) < 2.0, "stayed on the ground while driving (car y relative to ground %.2f .. %.2f)" % [R["min_gap"], R["max_gap"]])
	var last: Vector3 = R["last"]
	var pl: Dictionary = M.level["playable"]
	_check(last.x > pl["minX"] and last.x < pl["maxX"] and last.z > pl["minZ"] and last.z < pl["maxZ"], "still inside the playable area")
	_check(S.hud.in_car, "the HUD shows the speed in a car")
	await _secs(0.3)
	P.input.tap("exit")
	await _until(func() -> bool: return P.mode == "foot", 4.0)
	_check(P.mode == "foot" and P.vehicle == null, "F gets him out again")
	await _secs(0.5)
	_check(absf(P.pos.y - _ground(P.pos)) < 0.5, "back on the ground on foot (y %.2f, ground %.2f)" % [P.pos.y, _ground(P.pos)])

## Walk to the car, get in (F), drive 100 m down its street keeping the lane, stop. Leaves him in the car.
func _drive_one(best: Vehicle) -> Dictionary:
	var door := best.door_pos("L")
	P.spawn_at(door.x, door.z, best.heading)
	await _secs(0.4)
	await _until(func() -> bool: return P.near_car != null, 1.5)
	_check(P.near_car != null, "the prompt offers the car (%s)" % P.prompt)
	P.input.tap("enter")
	await _until(func() -> bool: return P.mode == "car", 3.0)
	var D := {"entered": P.mode == "car" and P.vehicle == best, "type": best.type, "net": 0.0, "path": 0.0, "last": best.pos, "min_gap": 1e9, "max_gap": -1e9, "stuck": 0.0}
	if not D["entered"]:
		return D
	await _secs(0.6)
	await _shot("08_in_car")
	var start := best.pos
	var h := best.heading
	var fwd := Vector2(sin(h), cos(h))
	var lat0 := start.x * fwd.y - start.z * fwd.x
	_hook = func(dt: float) -> void:
		var v := P.vehicle
		if v == null:
			return
		# keep the lane: aim at the point 14 m ahead along the street, on the line the car started on
		var along := (v.pos.x - start.x) * fwd.x + (v.pos.z - start.z) * fwd.y
		var tgt := Vector2(start.x, start.z) + fwd * (along + 14.0)
		var lat := v.pos.x * fwd.y - v.pos.z * fwd.x - lat0
		tgt += Vector2(fwd.y, -fwd.x) * (-lat * 0.6)
		var want := atan2(tgt.x - v.pos.x, tgt.y - v.pos.z)
		var err := wrapf(want - v.heading, -PI, PI)
		P.input.release("steer_left")
		P.input.release("steer_right")
		if err > 0.02:
			P.input.hold("steer_left", clampf(err * 2.0, 0.0, 1.0))
		elif err < -0.02:
			P.input.hold("steer_right", clampf(-err * 2.0, 0.0, 1.0))
		if absf(v.speed) < 9.0 and along < 100.0:
			P.input.hold("throttle", 0.7)
		else:
			P.input.release("throttle")
		D["path"] += Vector2(v.pos.x - D["last"].x, v.pos.z - D["last"].z).length()
		D["last"] = v.pos
		var g := v.pos.y - _ground(v.pos)
		D["min_gap"] = minf(D["min_gap"], g)
		D["max_gap"] = maxf(D["max_gap"], g)
		D["stuck"] = D["stuck"] + dt if absf(v.speed) < 0.3 else 0.0
	await _until(func() -> bool: return (D["last"] - start).length() > 100.0 or D["stuck"] > 4.0, 40.0)
	_hook = Callable()
	await _shot("02b_driving")
	P.input.release("throttle")
	P.input.release("steer_left")
	P.input.release("steer_right")
	P.input.hold("brake")
	await _until(func() -> bool: return absf(P.vehicle.speed) < 0.3, 8.0)
	P.input.release("brake")
	D["net"] = ((D["last"] as Vector3) - start).length()
	return D

## no building and no other parked car in the 4 m wide corridor 110 m ahead of a parked car (a straight street)
func _road_clear_at(x: float, z: float, heading: float) -> bool:
	var f := Vector3(sin(heading), 0, cos(heading))
	var at := Vector3(x, 0.0, z)
	for off: float in [-1.2, 0.0, 1.2]:
		var o := at + Vector3(f.z, 0, -f.x) * off + Vector3(0, 0.7, 0) + f * 3.2
		var hit := ctx.collision.raycast(o, f, 110.0, {})
		if not hit.is_empty():
			return false
	# every other car of level.parked
	for pc: Dictionary in M.level["parked"]:
		var rel := Vector3(float(pc["x"]), 0.0, float(pc["z"])) - at
		if rel.length() > 0.5:
			var ahead := rel.x * f.x + rel.z * f.z
			var side := absf(rel.x * f.z - rel.z * f.x)
			if ahead > 0.0 and ahead < 110.0 and side < 4.0:
				return false
	return true

# ---- animation review ----------------------------------------------------------------------------------------
## The lead's motions in the real game, through the real inputs and the game's own camera: each motion is a few set-up
## inputs and then a strip of pictures (DIR/<motion>_game_NN.jpg, every `every` frames; tile them with ffmpeg). Stills
## hide animation faults; strips do not. Then the car (car_*), a head close-up with the hair and beard in alpha scissor and
## alpha hash (portrait_*) and a night still beside a pedestrian (night_beside_ped); --anim-only=a,b picks motions by name.
## Run at 60: godot --path godot --fixed-fps 60 res://scenes/main.tscn -- --bot --anim=DIR
## --anim-video: instead of strips, every frame whole at 1280x720 (DIR/<motion>_city/f00000.jpg) for an ffmpeg video
func _anim() -> void:
	await _until(func() -> bool: return M.streamer.is_complete(), 90.0)
	M.tod.set_preset("midday")
	await _secs(1.0)
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(_anim_dir))
	var I := P.input
	var home := P.pos
	var home_yaw := P.yaw
	# [name, [[seconds, inputs], ...] set-up, inputs at the first picture, frames between pictures, pictures]
	var motions: Array = [
		["walk", [[2.5, func(): I.hold("move_forward")]], func(): pass, 6, 10],
		# from a stand: walk off, walk, stop (the start and stop clips); turn back on the spot and walk towards the camera
		["walk_start_stop", [[1.0, func(): pass]], func(): I.hold("move_forward"); get_tree().create_timer(2.5).timeout.connect(func(): I.clear()), 6, 40],
		["turn_spot", [[1.0, func(): pass]], func(): I.hold("move_back"); get_tree().create_timer(1.6).timeout.connect(func(): I.clear()), 6, 30],
		["sprint_start_stop", [[1.0, func(): pass]], func(): I.hold("move_forward"); I.hold("sprint"); get_tree().create_timer(3.0).timeout.connect(func(): I.clear()), 6, 45],
		["jog", [[0.5, func(): I.hold("move_forward")], [2.5, func(): I.tap("sprint")]], func(): pass, 4, 10],
		["sprint", [[3.0, func(): I.hold("move_forward"); I.hold("sprint")]], func(): pass, 3, 10],
		["stop_sprint", [[3.0, func(): I.hold("move_forward"); I.hold("sprint")]], func(): I.clear(), 7, 10],
		["jump_stand", [[1.0, func(): pass]], func(): I.tap("jump"), 5, 12],
		["jump_walk", [[2.5, func(): I.hold("move_forward")]], func(): I.tap("jump"), 5, 12],
		["jump_jog", [[0.5, func(): I.hold("move_forward")], [2.5, func(): I.tap("sprint")]], func(): I.tap("jump"), 5, 12],
		["jump_sprint", [[3.0, func(): I.hold("move_forward"); I.hold("sprint")]], func(): I.tap("jump"), 5, 12],
		["pistol_jog", [[0.3, func(): I.tap("slot_3")], [0.5, func(): I.hold("move_forward")], [2.0, func(): I.tap("sprint")]], func(): pass, 4, 10],
		["pistol_aim_fire", [[0.3, func(): I.tap("slot_3")], [1.0, func(): I.hold("aim")]], func(): I.tap("fire"), 2, 10],
		["pistol_hip_fire", [[1.0, func(): I.tap("slot_3")]], func(): I.tap("fire"), 3, 10],
		["pistol_strafe", [[0.3, func(): I.tap("slot_3")], [2.0, func(): I.hold("aim"); I.hold("move_left")]], func(): pass, 6, 10],
		["pistol_reload", [[0.3, func(): I.tap("slot_3")], [0.3, func(): I.tap("fire")], [0.8, func(): I.hold("aim")]], func(): I.tap("reload"), 8, 10],
		["rifle_aim_fire", [[0.3, func(): I.tap("slot_6")], [1.2, func(): I.hold("aim")]], func(): I.hold("fire"), 3, 10],
		["rifle_jog", [[0.3, func(): I.tap("slot_6")], [0.5, func(): I.hold("move_forward")], [2.0, func(): I.tap("sprint")]], func(): pass, 4, 10],
		["shotgun_aim_fire", [[0.3, func(): I.tap("slot_5")], [1.2, func(): I.hold("aim")]], func(): I.tap("fire"), 4, 10],
		["launcher_aim", [[0.3, func(): I.tap("slot_4")], [0.3, func(): pass]], func(): I.hold("aim"), 4, 10],
		["punch", [[0.8, func(): I.tap("slot_1")]], func(): I.tap("fire"), 3, 10],
		# a jab and then a cross, one fists interval apart (weapons.gd "interval" 0.42 s), the guard up (aim held)
		["jab_cross", [[0.8, func(): I.tap("slot_1")], [0.8, func(): I.hold("aim")]], func(): I.tap("fire"); get_tree().create_timer(0.45).timeout.connect(func(): I.tap("fire")), 3, 16],
		["grenade", [[0.8, func(): I.tap("slot_8")]], func(): I.tap("fire"), 5, 10],
	]
	var only := PackedStringArray()
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--anim-only="):
			only = a.substr(12).split(",", false)
	for m in motions:
		if not only.is_empty() and not only.has(String(m[0])):
			continue
		I.clear()
		ctx.wanted.set_level(0, "animation review")   # (the shots below are not a chase)
		P.cancel_jump()
		P.pos = home
		P.yaw = home_yaw
		P.pitch = -0.1
		P.move_heading = home_yaw
		P.speed = 0.0
		P.character.heading = home_yaw
		P.snap_camera()
		await _secs(0.4)
		for st in m[1]:
			(st[1] as Callable).call()
			await _secs(float(st[0]))
		(m[2] as Callable).call()
		await _anim_strip(String(m[0]), int(m[3]), int(m[4]))
		I.clear()
		await _secs(0.3)
		I.tap("slot_1")
	if only.is_empty() or only.has("car"):
		await _anim_car()
	if only.is_empty() or only.has("portrait"):
		await _anim_portrait()
	if only.is_empty() or only.has("night"):
		await _anim_night()
	print("animation review: %d motions -> %s" % [motions.size(), _anim_dir])
	get_tree().quit(0)

# pictures of him, `between` frames apart, starting with the next frame (tall: the share of the screen's height in each)
func _anim_strip(motion: String, between: int, count: int, tall: float = 0.8) -> void:
	if _anim_video:
		var dir := "%s/%s_city" % [_anim_dir, motion]
		DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(dir))
		for k in maxi(between * count, 150):   # (at least 2.5 s)
			await _frames(1)
			RenderingServer.force_draw(false)
			var frame := get_viewport().get_texture().get_image()
			frame.resize(1280, 720, Image.INTERPOLATE_LANCZOS)
			frame.save_jpg(ProjectSettings.globalize_path("%s/f%05d.jpg" % [dir, k]), 0.92)
		return
	for k in count:
		await _frames(1)   # (the picture is of the frame the inputs before it have been through)
		RenderingServer.force_draw(false)
		var img := get_viewport().get_texture().get_image()
		if k == 2:   # one whole picture per motion: the framing, the crosshair, the HUD
			var whole: Image = img.duplicate()
			whole.resize(960, 540, Image.INTERPOLATE_LANCZOS)
			whole.save_jpg(ProjectSettings.globalize_path("%s/full_%s.jpg" % [_anim_dir, motion]), 0.88)
		# the part of the picture he is in: 3:4, centred on his chest
		var c := P.camera.unproject_position((P.character as Node3D).global_position + Vector3(0, 1.0, 0)) * (Vector2(img.get_size()) / get_viewport().get_visible_rect().size)
		var h := int(img.get_height() * tall)
		var w := h * 3 / 4
		var x0 := clampi(int(c.x) - w / 2, 0, img.get_width() - w)
		var y0 := clampi(int(c.y) - h / 2, 0, img.get_height() - h)
		img = img.get_region(Rect2i(x0, y0, w, h))
		img.resize(300, 400, Image.INTERPOLATE_LANCZOS)
		img.save_jpg(ProjectSettings.globalize_path("%s/%s_game_%02d.jpg" % [_anim_dir, motion, k]), 0.9)
		for f in between - 1:
			await S.frame_done

# getting into the nearest parked car, sitting in it, getting out (the same way in as the drive test)
func _anim_car() -> void:
	var spot: Dictionary = {}
	for pc: Dictionary in M.level["parked"]:
		if not pc.get("hero", false) and (spot.is_empty() or _dist2(Vector3(float(pc["x"]), 0.0, float(pc["z"])), P.pos) < _dist2(Vector3(float(spot["x"]), 0.0, float(spot["z"])), P.pos)):
			spot = pc
	var car: Vehicle = null
	if not spot.is_empty():   # (the game spawns the car as he comes near)
		P.spawn_at(float(spot["x"]) - sin(float(spot["heading"])) * 6.0, float(spot["z"]) - cos(float(spot["heading"])) * 6.0, float(spot["heading"]))
		await _secs(1.5)
		for v in S.sys.vehicles:
			if not v.is_police and absf(v.pos.x - float(spot["x"])) < 0.8 and absf(v.pos.z - float(spot["z"])) < 0.8:
				car = v
	if car == null:
		print("animation review: no parked car near him")
		return
	var door := car.door_pos("L")
	P.spawn_at(door.x, door.z, car.heading)
	P.snap_camera()
	await _secs(0.8)   # (his feet settle after the move)
	P.input.tap("enter")
	await _anim_strip("car_enter", 6, 16, 0.45)
	await _until(func() -> bool: return P.mode == "car", 3.0)
	await _secs(1.0)
	await _anim_strip("car_seated", 10, 2, 0.45)
	P.input.tap("exit")
	await _anim_strip("car_exit", 6, 18, 0.45)

# a still from a camera of the bot's own (the player's camera is left where it is): DIR/<name>.jpg at the window's size
func _still(name: String, eye: Vector3, at: Vector3, fov: float) -> void:
	var cam := Camera3D.new()
	cam.fov = fov
	get_tree().current_scene.add_child(cam)
	cam.global_position = eye
	cam.look_at(at)
	cam.current = true
	await _frames(3)
	RenderingServer.force_draw(false)
	get_viewport().get_texture().get_image().save_jpg(ProjectSettings.globalize_path("%s/%s.jpg" % [_anim_dir, name]), 0.92)
	cam.queue_free()
	P.camera.current = true

# the lead's head close up at midday, front and three-quarter, with his cut-out materials (hair, beard, brows, lashes)
# in alpha scissor and in alpha hash, for choosing between them; they are left as they were
func _anim_portrait() -> void:
	M.tod.set_preset("midday")
	P.input.clear()
	await _secs(1.0)
	var ch: GameCharacter = P.character
	var fwd := ch.global_basis.z
	var side := ch.global_basis.x
	var head := ch.head_pos()
	var mats: Array[BaseMaterial3D] = []
	for mi in ch.meshes:
		for k in mi.mesh.get_surface_count():
			var m := mi.get_active_material(k) as BaseMaterial3D
			if m != null and m.transparency in [BaseMaterial3D.TRANSPARENCY_ALPHA_SCISSOR, BaseMaterial3D.TRANSPARENCY_ALPHA_HASH]:
				mats.append(m)
	var was := mats.map(func(m: BaseMaterial3D) -> int: return m.transparency)
	for mode in ["scissor", "hash"]:
		for m in mats:
			m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA_SCISSOR if mode == "scissor" else BaseMaterial3D.TRANSPARENCY_ALPHA_HASH
		await _still("portrait_front_" + mode, head + fwd * 0.7 + Vector3(0, 0.02, 0), head, 30.0)
		await _still("portrait_three_" + mode, head + (fwd + side).normalized() * 0.7 + Vector3(0, 0.05, 0), head, 30.0)
	for i in mats.size():
		mats[i].transparency = was[i]

# at night in Times Square beside the pedestrian on the pavement (kerb height: not crossing among the cars, not on the
# steps) nearest the level's red steps (Duffy Square), both lit by the screens: is the lead lit as they are?
func _anim_night() -> void:
	M.tod.set_preset("night")
	var rs: Dictionary = M.level["redSteps"]
	P.spawn_at((float(rs["minX"]) + float(rs["maxX"])) * 0.5, (float(rs["minZ"]) + float(rs["maxZ"])) * 0.5, P.yaw)
	P.input.clear()
	await _secs(8.0)
	var kerb := float(M.level["curbH"]) * 0.5
	var best: Variant = null
	for p in ctx.peds:
		if p.alive and p.state in ["stand", "walk"]:
			if _ground(p.pos) > kerb and _ground(p.pos) < kerb * 4.0 and (best == null or _dist2(p.pos, P.pos) < _dist2(best.pos, P.pos)):
				best = p
	if best == null:
		print("animation review: no pedestrian on the pavement near the spawn")
		return
	var side := Vector3(cos(best.heading), 0.0, -sin(best.heading))
	var at: Vector3 = best.pos + side * 1.2
	if absf(_ground(at) - _ground(best.pos)) > 0.01:
		at = best.pos - side * 1.2
	P.spawn_at(at.x, at.z, best.heading)
	P.snap_camera()
	await _secs(0.4)   # (pedestrians this far from the spawn are drawn once he is near)
	if best.char == null or not best.char.visible:
		print("animation review: the pedestrian beside him is not drawn")
		return
	var mid: Vector3 = (P.character.global_position + best.char.global_position) * 0.5 + Vector3(0, 0.95, 0)
	var fwd := Vector3(sin(best.heading), 0.0, cos(best.heading))
	await _still("night_beside_ped", mid + fwd * 3.5 + Vector3(0, 0.2, 0), mid, 45.0)

# ---- performance ---------------------------------------------------------------------------------------------
## On-foot feel probe: plays a fixed input script (walk, jog, sprint, a diagonal, a reversal, a 90-degree mouse turn, a
## stop, then a full camera orbit and a walk beside a building wall) and writes one row per frame: the player's position,
## speed and headings, the camera's position and angles, the lens-to-head distance, the collision pull-in and boom swing,
## and both soles (ly / ry: height above the ground he stands on; lslip / rslip: how far the sole point that was lowest
## the frame before moved over the ground since). Rows are taken in _process at a late priority, after the character has posed, so the soles belong to
## the same frame as the position. Run it at the frame rate being judged (--fixed-fps 30).
func _feel() -> void:
	await _until(func() -> bool: return M.streamer.is_complete(), 90.0)
	await _secs(1.0)
	_feel_rows.append("t,phase,px,py,pz,speed,move_h,char_h,yaw,pitch,cx,cy,cz,cam_yaw,cam_pitch,cam_head,pull,boom_yo,lx,lz,rx,rz,plant_l,plant_r,ly,ry,lslip,rslip")
	process_priority = 1000
	var I := P.input
	var steps: Array = [
		["stand", 1.0, func(): pass, 0.0],
		["walk", 3.0, func(): I.hold("move_forward"), 0.0],
		["jog", 3.0, func(): I.tap("sprint"), 0.0],
		["sprint", 3.0, func(): I.hold("sprint"), 0.0],
		["diag_left", 1.5, func(): I.hold("move_left"), 0.0],
		["straight", 1.5, func(): I.release("move_left"), 0.0],
		["reverse", 2.5, func(): I.release("move_forward"); I.hold("move_back"), 0.0],
		["look_turn", 0.5, func(): I.release("move_back"); I.hold("move_forward"), PI / 2.0],
		["after_turn", 2.0, func(): pass, 0.0],
		["stop", 2.0, func(): I.clear(), 0.0],
		["wall_stand", 1.0, func(): _feel_to_wall(), 0.0],
		["wall_orbit", 6.0, func(): pass, TAU],
		["wall_walk", 3.0, func(): I.hold("move_forward"), 0.0],
		["wall_jog", 3.0, func(): I.tap("sprint"), 0.0],
	]
	for s in steps:
		_feel_phase = s[0]
		(s[2] as Callable).call()
		var turn: float = s[3]
		var dur: float = s[1]
		var t_end: float = sim + dur
		var dt := 1.0 / 30.0
		while sim < t_end - 1e-6:
			if turn != 0.0:
				I.look(turn / dur * dt / InputSetup.SENS_FOOT, 0.0)
			dt = await S.frame_done
	_feel_phase = ""
	var f := FileAccess.open(_feel_path, FileAccess.WRITE)
	f.store_string("\n".join(_feel_rows) + "\n")
	f.close()
	print("feel probe: %d frames -> %s" % [_feel_rows.size() - 1, _feel_path])
	get_tree().quit(0)

## Stand 1.2 m out from the east face of the nearest large building, facing along it (the shoulder offset is on the
## wall's side), the camera snapped behind.
func _feel_to_wall() -> void:
	var best := Vector3.INF
	var bd := 1e9
	for o: CollisionWorld.Solid in P.collision.near(P.pos.x, P.pos.z, 150.0).duplicate():   # (near() reuses its array)
		if not o.is_box or o.tag != "building" or o.maxz - o.minz < 20.0:
			continue
		var x := o.maxx + 1.2
		for z in [o.minz + 4.0, (o.minz + o.maxz) / 2.0]:
			if P.collision.resolve_circle(Vector2(x, z), 0.35).hit or P.collision.resolve_circle(Vector2(x, z + 12.0), 0.35).hit:
				continue
			var d := Vector2(x - P.pos.x, z - P.pos.z).length()
			if d < bd:
				bd = d
				best = Vector3(x, 0.0, z)
	if best == Vector3.INF:
		push_error("feel probe: no clear building wall within 150 m of the player")
		return
	print("feel probe: wall stand at (%.1f, %.1f), %.0f m from the player" % [best.x, best.z, bd])
	P.pos = Vector3(best.x, P.collision.ground_height(best.x, best.z), best.z)
	P.yaw = 0.0
	P.move_heading = 0.0
	P.speed = 0.0
	P.snap_camera()

func _process(_dt: float) -> void:
	if _step_at_ms > 0 and Time.get_ticks_msec() - _step_at_ms > int(STALL_SECONDS * 1000.0):
		_stalled()
		return
	if _feel_phase == "":
		return
	var cam := P.camera.global_transform
	var fwd := -cam.basis.z
	var head: Vector3 = P._head_point()
	var ch: Node = P.character
	var l := Vector3.ZERO
	var r := Vector3.ZERO
	var pl := false
	var pr := false
	var slip: Array[float] = [0.0, 0.0]
	if ch.has_method("sole_world"):
		l = ch.sole_world(0)
		r = ch.sole_world(1)
		pl = ch.is_foot_planted(0)
		pr = ch.is_foot_planted(1)
		for side in 2:   # how far the point of the sole that was lowest last frame has moved over the ground since
			var pts: Array[Vector3] = ch.sole_points(side)
			if _feel_sole[side].size() == 3:
				var was: Vector3 = _feel_sole[side][_feel_low[side]]
				slip[side] = Vector2(pts[_feel_low[side]].x - was.x, pts[_feel_low[side]].z - was.z).length()
			_feel_sole[side] = pts
			_feel_low[side] = 0
			for j in 3:
				if pts[j].y < pts[_feel_low[side]].y:
					_feel_low[side] = j
	_feel_rows.append(",".join(PackedStringArray([
		"%.4f" % sim, _feel_phase, "%.4f" % P.pos.x, "%.4f" % P.pos.y, "%.4f" % P.pos.z, "%.4f" % P.speed,
		"%.5f" % P.move_heading, "%.5f" % float(ch.heading), "%.5f" % P.yaw, "%.5f" % P.pitch,
		"%.4f" % cam.origin.x, "%.4f" % cam.origin.y, "%.4f" % cam.origin.z,
		"%.5f" % atan2(fwd.x, fwd.z), "%.5f" % asin(clampf(fwd.y, -1.0, 1.0)), "%.4f" % cam.origin.distance_to(head),
		"%.4f" % (-1.0 if is_nan(P._cam_pull) else P._cam_pull), "%.4f" % P._boom_yo,
		"%.4f" % l.x, "%.4f" % l.z, "%.4f" % r.x, "%.4f" % r.z, str(int(pl)), str(int(pr)), "%.4f" % (l.y - P.pos.y), "%.4f" % (r.y - P.pos.y), "%.4f" % slip[0], "%.4f" % slip[1]])))

func _perf() -> void:
	print("== performance run %.0f s (%s)" % [_perf_secs, DisplayServer.get_name()])
	S.profile = true
	await _until(func() -> bool: return M.streamer.is_complete(), 90.0)
	await _secs(6.0)       # shaders, first cells
	S.prof.clear()
	S.prof_max.clear()
	var frames: Array[float] = []
	var dcs: Array[float] = []
	var t_end := sim + _perf_secs
	var prims: Array[float] = []
	var last := Time.get_ticks_usec()
	var n := 0
	var steps: Array[float] = []
	while sim < t_end:
		await get_tree().process_frame
		var now := Time.get_ticks_usec()
		frames.append(float(now - last) / 1000.0)
		steps.append(float(S.last_step_us) / 1000.0)
		last = now
		n += 1
		if n % 10 == 0:
			dcs.append(float(RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_DRAW_CALLS_IN_FRAME)))
			prims.append(float(RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_PRIMITIVES_IN_FRAME)))
	var sorted := frames.duplicate()
	sorted.sort()
	var avg := 0.0
	for f in frames:
		avg += f
	avg /= frames.size()
	var worst := sorted.slice(int(sorted.size() * 0.99))
	var low := 0.0
	for f in worst:
		low += f
	low /= worst.size()
	var dc := 0.0
	for d in dcs:
		dc += d
	var pr := 0.0
	for d in prims:
		pr += d
	print("[perf] frames %d  avg %.2f ms (%.1f fps)  median %.2f ms  1%% low %.2f ms (%.1f fps)  worst %.1f ms" % [frames.size(), avg, 1000.0 / avg, sorted[sorted.size() / 2], low, 1000.0 / low, sorted[sorted.size() - 1]])
	var worst_i: Array = range(frames.size())
	worst_i.sort_custom(func(a: int, b: int) -> bool: return frames[a] > frames[b])
	var line := ""
	for i in worst_i.slice(0, 8):
		line += " #%d: frame %.1f ms (sim step %.1f ms)," % [i, frames[i], steps[i]]
	print("[perf] worst frames:", line)
	var st := 0.0
	for x in steps:
		st += x
	print("[perf] sim step avg %.2f ms, the rest of the frame (render, loader, engine) %.2f ms" % [st / steps.size(), avg - st / steps.size()])
	print("[perf] draw calls avg %.0f  primitives avg %.2fM" % [dc / maxf(dcs.size(), 1), pr / maxf(prims.size(), 1) / 1e6])
	var px := get_viewport().get_texture().get_size()
	print("[perf] 3D render size %dx%d of %dx%d (scaling_3d_scale %.2f)" % [px.x * get_viewport().scaling_3d_scale, px.y * get_viewport().scaling_3d_scale, px.x, px.y, get_viewport().scaling_3d_scale])
	for k in S.prof:
		print("[perf]   %-34s %.2f ms/frame, longest %.1f ms" % [k, float(S.prof[k]) / 1000.0 / n, float(S.prof_max[k]) / 1000.0])
	print("[perf] peds %s  traffic cars %d  cells %d" % [S.peds.stats(), ctx.traffic.cars.size(), M.streamer.loaded.size()])
	get_tree().quit(0)
