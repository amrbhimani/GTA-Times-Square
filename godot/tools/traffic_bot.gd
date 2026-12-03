class_name TrafficBot
extends Node
## Scripted run for scenes/traffic_test.tscn (started by the scene with `-- --bot`). Phases:
##   A  120 s of traffic with the player standing still: no car runs a red light (the traffic's own counter and an
##      independent position check), no two rail cars overlap, no car stands for more than 30 s with nothing red ahead,
##      cars keep moving and cross intersections
##   B  a crime is raised (assault, then a bystander hit = two stars): police spawn, drive toward the player (distance
##      falls), see him, switch to pursue
##   C  the player flees in the car (driving with the police's own steering code along the road graph) and gets out of
##      sight: stars hold while seen and drop on the JS timers (first drop 9 s after last seen, the next 6 s later),
##      cruisers stand down and disappear
##   E  on foot with one star: officers get out of a cruiser and arrest him (BOOKED screen, release point, stars gone)
##   D  killed: the DOWN screen runs and he is back on his feet
## Prints BOT PASS / BOT FAIL and quits with 0 / 1. Options: --a=SECONDS (phase A length), --shots (windowed: png files in
## godot/shots/traffic_*.png), --skip=B,C,E,D
## Run: godot --headless --path godot --fixed-fps 60 res://scenes/traffic_test.tscn -- --bot --steps=8
##      godot --path godot --fixed-fps 60 res://scenes/traffic_test.tscn -- --bot --shots

var T: TrafficTest
var fails: Array[String] = []
var checks: int = 0
var _headless: bool = false
var _shots: bool = false
var _shots_dir: String = ""
var _a_secs: float = 120.0
var _skip: PackedStringArray = []
var _dist: Dictionary = {}       # traffic car id -> [last pos, total metres]
var _overlaps: int = 0
var _overlap_pairs: Dictionary = {}
var _viol: int = 0
var _viol_log: Array[String] = []
var _step_n: int = 0
var _fake: Police.Unit = null
var _flee_goal: Vector2 = Vector2.ZERO
var _fleeing: bool = false
var _wanted_log: Array = []      # [time, level, prev, reason, seen_at_that_time]
var _t_last_seen: float = 0.0

func start(t: TrafficTest, args: PackedStringArray) -> void:
	T = t
	_headless = DisplayServer.get_name() == "headless"
	_shots = not _headless and args.has("--shots")
	_shots_dir = ProjectSettings.globalize_path("res://shots")
	DirAccess.make_dir_recursive_absolute(_shots_dir)
	for a in args:
		if a.begins_with("--a="):
			_a_secs = float(a.substr(4))
		elif a.begins_with("--skip="):
			_skip = a.substr(7).split(",")
	T.frame_done.connect(_on_step)
	T.ctx.events.wanted.connect(_on_wanted)
	_run()

# ---- helpers -------------------------------------------------------------------------------------------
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
	print("BOT %s  (%d checks, %d failed)" % ["PASS" if fails.is_empty() else "FAIL", checks, fails.size()])
	for f in fails:
		print("   - ", f)
	get_tree().quit(0 if fails.is_empty() else 1)

func _secs(s: float) -> void:
	var t_end := T.sim_time + s
	while T.sim_time < t_end:
		await T.frame_done

func _until(cond: Callable, timeout: float) -> bool:
	var t_end := T.sim_time + timeout
	while T.sim_time < t_end:
		if cond.call():
			return true
		await T.frame_done
	return cond.call()

func _shot(shot_name: String) -> void:
	if not _shots:
		return
	await RenderingServer.frame_post_draw
	var img := get_viewport().get_texture().get_image()
	var path := "%s/traffic_%s.png" % [_shots_dir, shot_name]
	img.save_png(path)
	print("  shot  ", path)

func _nearest_unit() -> Police.Unit:
	var best: Police.Unit = null
	var bd := INF
	for u in T.ctx.police.units:
		var d := _dist_to_player(u.v.pos)
		if d < bd:
			bd = d
			best = u
	return best

func _dist_to_player(p: Vector3) -> float:
	return Vector2(p.x - T.player.pos.x, p.z - T.player.pos.z).length()

# ---- monitors, once per simulation step -----------------------------------------------------------------
func _on_step(_dt: float) -> void:
	_step_n += 1
	var traffic := T.ctx.traffic
	# distance driven per car
	for t in traffic.recs:
		var v := t.v
		if not _dist.has(t.id):
			_dist[t.id] = [v.pos, 0.0]
		else:
			var e: Array = _dist[t.id]
			e[1] += (v.pos - (e[0] as Vector3)).length()
			e[0] = v.pos
	if _step_n % 6 == 0:
		_check_red_independent()
	if _step_n % 15 == 0:
		_check_overlaps()
	if T.ctx.wanted.seen:
		_t_last_seen = T.sim_time

# A car (not the player's) inside an intersection box, aligned with an axis, moving, while the lamp for that axis has
# been red for a good while: it ran the light.
func _check_red_independent() -> void:
	for t in T.ctx.traffic.recs:
		var v := t.v
		if v.speed < 3.0 or t.turn != null:
			continue
		var s := T.ctx.signals.at(v.pos.x, v.pos.z, -1.0)
		if s == null:
			continue
		var along_x := absf(sin(v.heading)) > 0.97
		var along_z := absf(cos(v.heading)) > 0.97
		if not (along_x or along_z):
			continue
		if t.k >= t.lane.its.size() or t.lane.its[t.k].i_id != s.id:
			continue   # just came out of a turn onto the cross street: it entered on its own green
		var axis := "x" if along_x else "z"
		# deep inside the box: more than 3 m past the edge
		var inside := absf(v.pos.x - s.x) < s.half_x - 3.0 and absf(v.pos.z - s.z) < s.half_z - 3.0
		if inside and Signals.red_age(s, axis) > 3.0:
			_viol += 1
			if _viol_log.size() < 5:
				_viol_log.append("car %d in %s on %s red for %.1fs at t=%.1f" % [t.id, s.id, axis, Signals.red_age(s, axis), T.ctx.time])

static func _obb_overlap(a: Vehicle, b: Vehicle, shrink: float) -> bool:
	var ha: Array[float] = [float(a.dims["width"]) / 2.0 - shrink, float(a.dims["length"]) / 2.0 - shrink]
	var hb: Array[float] = [float(b.dims["width"]) / 2.0 - shrink, float(b.dims["length"]) / 2.0 - shrink]
	var fa := Vector2(sin(a.heading), cos(a.heading))
	var ra := Vector2(cos(a.heading), -sin(a.heading))
	var fb := Vector2(sin(b.heading), cos(b.heading))
	var rb := Vector2(cos(b.heading), -sin(b.heading))
	var d := Vector2(b.pos.x - a.pos.x, b.pos.z - a.pos.z)
	for axis: Vector2 in [fa, ra, fb, rb]:
		var pa: float = absf(fa.dot(axis)) * ha[1] + absf(ra.dot(axis)) * ha[0]
		var pb: float = absf(fb.dot(axis)) * hb[1] + absf(rb.dot(axis)) * hb[0]
		if absf(d.dot(axis)) > pa + pb:
			return false
	return true

func _check_overlaps() -> void:
	var recs := T.ctx.traffic.recs
	for i in recs.size():
		for j in range(i + 1, recs.size()):
			var a := recs[i].v
			var b := recs[j].v
			if absf(a.pos.x - b.pos.x) > 6.0 or absf(a.pos.z - b.pos.z) > 6.0:
				continue
			if _obb_overlap(a, b, 0.1):
				var key := "%d-%d" % [recs[i].id, recs[j].id]
				if not _overlap_pairs.has(key):
					_overlap_pairs[key] = T.ctx.time
					_overlaps += 1
					print("  overlap: cars %s at (%.1f, %.1f) t=%.1f speeds %.1f %.1f" % [key, a.pos.x, a.pos.z, T.ctx.time, a.speed, b.speed])

func _on_wanted(level: int, prev: int, reason: String) -> void:
	_wanted_log.append([T.sim_time, level, prev, reason, T.ctx.wanted.seen, T.sim_time - _t_last_seen])

# ---- the player's car drives with the police steering code ------------------------------------------------
func _flee_hook(dt: float) -> void:
	var pl := T.player
	if not _fleeing or pl.mode != "car" or pl.vehicle == null:
		return
	if _fake == null:
		_fake = Police.Unit.new()
	_fake.v = pl.vehicle
	var d := T.ctx.police._drive_toward(_fake, _flee_goal, dt, 36.0, 12.0)
	if d < 14.0:
		pl.vehicle.controls.throttle = 0.0
		pl.vehicle.controls.brake = 1.0
		pl.vehicle.controls.handbrake = true

## the road-graph node far from every cruiser and 450 to 1100 m from the player
func _pick_flee_goal() -> Vector2:
	var best := Vector2.ZERO
	var bs := -INF
	for n in T.ctx.nav.nodes:
		var dp := Vector2(n.x - T.player.pos.x, n.z - T.player.pos.z).length()
		if dp < 450.0 or dp > 1100.0:
			continue
		var dmin := 1e9
		for u in T.ctx.police.units:
			dmin = minf(dmin, Vector2(n.x - u.v.pos.x, n.z - u.v.pos.z).length())
		var s := minf(dmin, 800.0) - dp * 0.2
		if s > bs:
			bs = s
			best = Vector2(n.x, n.z)
	return best

# ---- the run ----------------------------------------------------------------------------------------------
func _run() -> void:
	var ctx := T.ctx
	T.drive_hook = _flee_hook
	await _secs(0.5)
	print("-- A: traffic for %.0f s" % _a_secs)
	_check(ctx.traffic.cars.size() > 5, "opening scene placed %d cars" % ctx.traffic.cars.size())
	var shot_done := false
	var t_end := T.sim_time + _a_secs
	while T.sim_time < t_end:
		await T.frame_done
		if not shot_done and T.sim_time > 40.0 and _shots:
			shot_done = true
			await _intersection_shot()
	var moved := 0
	var best_m := 0.0
	for k in _dist:
		var m: float = _dist[k][1]
		if m > 40.0:
			moved += 1
		best_m = maxf(best_m, m)
	var info := ctx.traffic.info
	print("  traffic: spawned %d, left %d, crashed %d, cars now %d, tracked %d, moved >40 m: %d, best %.0f m" % [info["spawned"], info["left"], info["crashed"], ctx.traffic.cars.size(), _dist.size(), moved, best_m])
	print("  stop-bar entries %d, red runs (traffic counter) %d, red runs (bot position check) %d, overlaps %d, longest stall %.1f s" % [info["entries"], info["red_runs"], _viol, _overlaps, info["max_stall"]])
	print("  longest stall: ", info.get("stall_at", "-"))
	for l in _viol_log:
		print("    ", l)
	_check(int(info["entries"]) > 10, "cars cross stop bars (%d entries)" % int(info["entries"]))
	_check(int(info["red_runs"]) == 0, "no car crossed a stop bar on a red (%d)" % int(info["red_runs"]))
	_check(_viol == 0, "no car in an intersection long after its light turned red (%d)" % _viol)
	_check(_overlaps == 0, "no two rail cars overlap (%d overlaps)" % _overlaps)
	_check(float(info["max_stall"]) < 30.0, "no deadlock: longest stall with nothing red ahead %.1f s" % float(info["max_stall"]))
	_check(moved >= 8, "cars keep moving: %d of %d drove more than 40 m" % [moved, _dist.size()])
	_check(ctx.traffic.cars.size() >= 8, "population held at %d (want %d)" % [ctx.traffic.cars.size(), int(ctx.level["traffic"]["count"])])
	_check(info["warn"] == "", "no traffic warnings")

	if not _skip.has("B"):
		await _phase_b()
	if not _skip.has("B") and not _skip.has("C"):
		await _phase_c()
	if not _skip.has("E"):
		await _phase_e()
	if not _skip.has("D"):
		await _phase_d()
	_finish()

func _intersection_shot() -> void:
	var ctx := T.ctx
	var s := ctx.signals.find("w42_eighth")
	if s == null:
		s = ctx.signals.at(T.player.pos.x, T.player.pos.z, 40.0)
	if s == null:
		return
	if T.shot_cam == null:
		T.shot_cam = Camera3D.new()
		T.shot_cam.fov = 65.0
		T.add_child(T.shot_cam)
	T.shot_cam.global_position = Vector3(s.x + 24.0, 11.0, s.z + 30.0)
	T.shot_cam.look_at(Vector3(s.x - 4.0, 0.5, s.z - 2.0), Vector3.UP)
	T.shot_cam.make_current()
	await _secs(0.3)
	await _shot("intersection")
	# a second one a few seconds later, the other phase
	await _secs(18.0)
	await _shot("intersection2")
	T.player.camera.current = true

func _put_player_in_car() -> void:
	var p := T.player
	if p.mode == "car":
		return
	T.car.pos = Vector3(-236.0, 0.0, 197.2)
	T.car.heading = -PI / 2.0
	T.car.speed = 0.0
	T.car.ph.vx = 0.0
	p.enter_vehicle(T.car, true)

func _phase_b() -> void:
	var ctx := T.ctx
	print("-- B: crime and the police response")
	_put_player_in_car()
	await _secs(1.0)
	ctx.events.crime.emit("assault", T.player.pos)
	_check(ctx.wanted.level == 1, "assault: one star (level %d)" % ctx.wanted.level)
	ctx.events.bystander_hit.emit(T.player.pos)
	_check(ctx.wanted.level == 2, "bystander hit: two stars (level %d)" % ctx.wanted.level)
	var spawned := await _until(func() -> bool: return ctx.police.units.size() >= 1, 20.0)
	_check(spawned, "a cruiser spawned (%d units)" % ctx.police.units.size())
	if not spawned:
		return
	var u0 := _nearest_unit()
	var d0 := _dist_to_player(u0.v.pos)
	var t0 := T.sim_time
	print("  first cruiser at %.0f m, state %s, siren %s" % [d0, u0.state, str(u0.v.light_state.get("siren"))])
	_check(bool(u0.v.light_state.get("siren")), "cruiser siren on")
	await _secs(8.0)
	var u1 := _nearest_unit()
	var d1 := _dist_to_player(u1.v.pos)
	print("  after %.0f s: nearest cruiser %.0f m (state %s, speed %.1f m/s)" % [T.sim_time - t0, d1, u1.state, u1.v.speed])
	_check(d1 < d0 - 25.0, "police drive toward the player: %.0f m -> %.0f m in 8 s" % [d0, d1])
	var near := await _until(func() -> bool:
		var u := _nearest_unit()
		return u != null and _dist_to_player(u.v.pos) < 75.0, 60.0)
	_check(near, "a cruiser reached within 75 m")
	var seen := await _until(func() -> bool: return ctx.wanted.seen, 25.0)
	_check(seen, "the police see the player (wanted.seen)")
	var pursuing := false
	for u in ctx.police.units:
		if u.state == "pursue":
			pursuing = true
	_check(pursuing, "a cruiser is in the pursue state")
	await _secs(1.0)
	await _shot("pursuit_approach")

func _phase_c() -> void:
	var ctx := T.ctx
	print("-- C: flee and evade")
	if ctx.wanted.level == 0 or ctx.police.units.is_empty():
		print("  (skipped: no pursuit)")
		return
	_wanted_log.clear()
	_flee_goal = _pick_flee_goal()
	_fleeing = true
	print("  fleeing to (%.0f, %.0f)" % [_flee_goal.x, _flee_goal.y])
	var shot_taken := false
	var t_start := T.sim_time
	var last_goal_t := T.sim_time
	var cleared := false
	var seen_after_flee := false
	while T.sim_time - t_start < 220.0:
		await T.frame_done
		var w := ctx.wanted
		if w.seen:
			seen_after_flee = true
		if not shot_taken and _shots and T.sim_time - t_start > 4.0:
			var u := _nearest_unit()
			if u != null and _dist_to_player(u.v.pos) < 45.0:
				shot_taken = true
				await _shot("pursuit")
		if _fleeing and Vector2(T.player.pos.x - _flee_goal.x, T.player.pos.z - _flee_goal.y).length() < 20.0 and T.sim_time - last_goal_t > 5.0:
			if w.seen and w.level > 0:
				_flee_goal = _pick_flee_goal()   # run again
				last_goal_t = T.sim_time
		if w.level == 0 and ctx.police.units.is_empty():
			cleared = true
			break
	_fleeing = false
	T.player.vehicle.controls.handbrake = true
	print("  wanted events:")
	for e in _wanted_log:
		print("    t=%.1f  %d -> %d  %s   (seen then: %s, since last seen %.2f s)" % [e[0], e[2], e[1], e[3], str(e[4]), e[5]])
	var drops: Array = []
	for e in _wanted_log:
		if e[3] == "evaded":
			drops.append(e)
	_check(drops.size() >= 1, "stars dropped by evading (%d drops)" % drops.size())
	var timing_ok := true
	var prev_t := -1.0
	for e in drops:
		var since_seen: float = e[5]
		var expect: float = 9.0 if prev_t < 0.0 or e[0] - prev_t > 7.0 else 6.0
		# the first drop of a stretch is 9 s after the last sighting; a second drop in the same stretch comes 6 s after the first
		var gap: float = e[0] - prev_t if prev_t >= 0.0 else since_seen
		if absf((gap if prev_t >= 0.0 and gap < 8.0 else since_seen) - expect) > 0.4:
			timing_ok = false
			print("    timing off: since_seen %.2f gap %.2f expected %.1f" % [since_seen, gap, expect])
		if bool(e[4]):
			timing_ok = false
		prev_t = e[0]
	_check(timing_ok, "star drops on the JS timers (9 s after the last sighting, then every 6 s) and never while seen")
	_check(cleared, "wanted level 0 and every cruiser gone (level %d, %d units)" % [ctx.wanted.level, ctx.police.units.size()])
	_check(ctx.police.officers.is_empty(), "no officers left")

func _phase_e() -> void:
	var ctx := T.ctx
	print("-- E: on foot, one star: arrest")
	_fleeing = false
	var p := T.player
	ctx.wanted.set_level(0, "bot reset")
	ctx.police.clear()
	if p.mode == "car":
		p.vehicle.controls.handbrake = true
		p.exit_vehicle()
	await _secs(1.0)
	var booked := [false]
	var screen_cb := func(kind: String) -> void:
		if kind == "booked":
			booked[0] = true
	ctx.events.screen.connect(screen_cb)
	ctx.wanted.set_level(1, "bot")
	var diag_t := [T.sim_time]
	var out := await _until(func() -> bool:
		if T.sim_time - diag_t[0] > 5.0:
			diag_t[0] = T.sim_time
			for u in ctx.police.units:
				print("    unit %s at (%.0f, %.0f) %.1f m/s, %.0f m from player, seen %s, level %d, dismounted %s" % [u.state, u.v.pos.x, u.v.pos.z, u.v.speed, _dist_to_player(u.v.pos), str(ctx.wanted.seen), ctx.wanted.level, str(u.dismounted)])
		ctx.wanted.at_least(1, "bot keeps the heat on")   # (the crime goes on: a star must not time out before they arrive)
		return not ctx.police.officers.is_empty(), 120.0)
	_check(out, "officers got out of a cruiser (%d officers)" % ctx.police.officers.size())
	if out:
		await _secs(0.5)
		await _shot("officers")
	var arrested := await _until(func() -> bool: return booked[0], 40.0)
	_check(arrested, "officers arrested him: BOOKED screen (downed.kind=%s)" % ctx.downed.kind)
	ctx.events.screen.disconnect(screen_cb)
	if arrested:
		await _wait_downed_end()

func _wait_downed_end() -> void:
	var ctx := T.ctx
	var beats: Array[String] = []
	var cb := func(n: String) -> void: beats.append(n)
	ctx.downed.beat.connect(cb)
	var done := await _until(func() -> bool: return not ctx.downed.active, 30.0)
	ctx.downed.beat.disconnect(cb)
	_check(done, "the downed sequence ended (%s)" % ", ".join(beats))
	_check(T.player.alive and T.player.enabled and ctx.wanted.level == 0 and ctx.police.units.is_empty(), "back on his feet, no stars, no police (respawn %s)" % str(ctx.downed.last))
	_check(absf(ctx.time_scale - 1.0) < 0.001, "time scale restored (%.2f)" % ctx.time_scale)

func _phase_d() -> void:
	var ctx := T.ctx
	print("-- D: killed")
	T.player.health = 0.0
	T.player.damage(1.0)
	await _secs(0.2)
	_check(ctx.downed.active and ctx.downed.kind == "down", "player.damage to zero starts the DOWN screen (%s)" % ctx.downed.kind)
	await _wait_downed_end()
