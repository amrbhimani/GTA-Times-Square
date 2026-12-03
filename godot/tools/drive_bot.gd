class_name DriveBot
extends Node
## Scripted player for scenes/drive_test.tscn. Two modes, both started by the scene from command-line user args:
##   -- --bot            full run through the real input path (InputMap actions, as the keyboard produces): walk, sprint, kerb,
##                       jump, walk to the car, F to get in, accelerate to 100 km/h, turn, brake, handbrake slide, hit the crate
##                       wall, reverse, F to get out. Logs every 0.5 s, asserts, saves screenshots to godot/shots/drive_*.png,
##                       prints BOT PASS / BOT FAIL and quits with exit code 0 / 1.
##   -- --phys [--ref=path.json] [--out=path.json]
##                       the driving model alone (no player, no scene), the same scenarios as godot/tools/physics_ref.mjs run
##                       on src/vehicles/physics.js; prints the numbers and compares with the reference.
## Run windowed for screenshots:  godot --path godot --fixed-fps 60 res://scenes/drive_test.tscn -- --bot
## Headless works too (no screenshots):  godot --headless --path godot --fixed-fps 60 res://scenes/drive_test.tscn -- --bot

var T: DriveTest
var fails: Array[String] = []
var checks: int = 0
var _next_log: float = 0.0
var _headless: bool = false
var _shots_dir: String = ""
var _orphans: Array[Node] = []
# audio verification (the mixer is on the scene): engine layer weights must sum to 1, the engine must follow the car's speed,
# and every bus meter must have left silence at some point
var _aud_frames: int = 0
var _aud_bad_sum: int = 0
var _aud_peak := {"Master": -80.0, "Music": -80.0, "SFX": -80.0, "SFXWet": -80.0, "Ambience": -80.0}
var _aud_rate_idle: float = -1.0
var _aud_rate_fast: float = 0.0
var _aud_max_eng_loops: int = 0

func start(t: DriveTest, args: PackedStringArray) -> void:
	T = t
	_headless = DisplayServer.get_name() == "headless"
	_shots_dir = ProjectSettings.globalize_path("res://shots")
	DirAccess.make_dir_recursive_absolute(_shots_dir)
	var phys := false
	var ref_path := ""
	var out_path := ""
	for a in args:
		if a == "--phys":
			phys = true
		elif a.begins_with("--ref="):
			ref_path = a.substr(6)
		elif a.begins_with("--out="):
			out_path = a.substr(6)
	if phys:
		_run_phys(ref_path, out_path)
	else:
		T.frame_done.connect(_on_frame)
		_run_full()

# ---- helpers ---------------------------------------------------------------------------------------
func _check(ok: bool, msg: String) -> void:
	checks += 1
	if ok:
		print("  ok    ", msg)
	else:
		fails.append(msg)
		print("  FAIL  ", msg)

func _finish() -> void:
	for o in _orphans:
		o.free()
	_orphans.clear()
	for a in InputSetup.BINDINGS:
		Input.action_release(a.action)
	if T.audio != null:
		print("AUDIO frames=%d  engine loops max %d  bad weight sums %d  engine rate idle %.2f -> fast %.2f" % [_aud_frames, _aud_max_eng_loops, _aud_bad_sum, _aud_rate_idle, _aud_rate_fast])
		print("AUDIO bus peaks (dB) ", _aud_peak, "  mixer stats ", T.audio.stats)
		_check(_aud_max_eng_loops >= 1, "an engine loop played for the cars")
		_check(_aud_bad_sum == 0, "engine layer weights sum to 1 on every frame (%d frames)" % _aud_frames)
		_check(_aud_rate_fast > _aud_rate_idle + 0.3, "engine rate follows speed: idle %.2f -> 80+ km/h %.2f" % [_aud_rate_idle, _aud_rate_fast])
		if _headless:
			print("AUDIO (headless dummy driver: bus meters %s)" % ("work" if _aud_peak["Master"] > -79.0 else "stay at -80 dB, not asserted"))
		if not _headless or _aud_peak["Master"] > -79.0:
			for b in _aud_peak:
				if b != "SFXWet":
					_check(_aud_peak[b] > -60.0, "bus %s left silence (peak %.1f dB)" % [b, _aud_peak[b]])
		_check(T.audio.stats.played > 0, "one-shots played (%d)" % T.audio.stats.played)
	print("BOT %s  (%d checks, %d failed)" % ["PASS" if fails.is_empty() else "FAIL", checks, fails.size()])
	for f in fails:
		print("   - ", f)
	get_tree().quit(0 if fails.is_empty() else 1)

func _audio_frame() -> void:
	var a: AudioMixer = T.audio
	if a == null:
		return
	_aud_frames += 1
	var engs := a.engine_loops()
	_aud_max_eng_loops = maxi(_aud_max_eng_loops, engs.size())
	for e in engs:
		if absf(float(e.sum) - 1.0) > 0.01:
			_aud_bad_sum += 1
	for b in _aud_peak:
		_aud_peak[b] = maxf(_aud_peak[b], a.bus_peak_db(b))
	var p := T.player
	if p.mode == "car" and not engs.is_empty():
		# the player's car is the nearest: its loop is the one with the highest attenuation factor
		var best: Dictionary = engs[0]
		for e in engs:
			if float(e.att) > float(best.att):
				best = e
		var kmh := absf(p.vehicle.speed) * 3.6
		if kmh < 3.0 and _aud_rate_idle < 0.0:
			_aud_rate_idle = float(best.rate)
		if kmh > 80.0:
			_aud_rate_fast = maxf(_aud_rate_fast, float(best.rate))

func _on_frame(_dt: float) -> void:
	_audio_frame()
	if T.sim_time < _next_log:
		return
	_next_log = T.sim_time + 0.5
	var p := T.player
	var v: Vehicle = p.vehicle if p.mode == "car" else T.car
	print("t=%6.2f %-4s  pos(%7.2f %5.2f %7.2f)  player %5.2f m/s  car %6.1f km/h hdg %6.1f deg  steer %5.2f" % [
		T.sim_time, p.mode, p.pos.x, p.pos.y, p.pos.z, p.speed, v.speed * 3.6, rad_to_deg(v.heading), v.ph.steer])
	if T.audio != null:
		print("      audio  ", T.audio.describe().replace("\n", "\n      audio  "))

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

func _press(action: String, frames: int = 4) -> void:
	Input.action_press(action)
	for i in frames:
		await T.frame_done
	Input.action_release(action)
	await T.frame_done

func _shot(shot_name: String) -> void:
	if _headless:
		return
	await RenderingServer.frame_post_draw
	var img := get_viewport().get_texture().get_image()
	var path := "%s/drive_%s.png" % [_shots_dir, shot_name]
	img.save_png(path)
	print("  shot  ", path)

func _teleport(v: Vehicle, x: float, z: float, heading: float) -> void:
	v.pos = Vector3(x, T.collision.ground_height(x, z), z)
	v.heading = heading
	v.speed = 0.0
	v.vel = Vector3.ZERO
	v.ph.vx = 0.0
	v.ph.vy = 0.0
	v.ph.r = 0.0
	v.ph.steer = 0.0

# ---- the full run ----------------------------------------------------------------------------------
func _run_full() -> void:
	var p := T.player
	var car := T.car
	await _secs(0.5)
	print("-- on foot")
	await _shot("01_foot")
	_check(p.mode == "foot", "starts on foot")

	# sprint toward the kerb strip (x -9..-5) at the left of the view: 'move_right' is -X when facing +Z
	Input.action_press("move_right")
	Input.action_press("sprint")
	await _secs(1.4)
	_check(p.speed > 5.5 and p.speed < 6.6, "sprint pace %.2f m/s (JS PACE.sprint 6.4)" % p.speed)
	Input.action_release("move_right")
	Input.action_release("sprint")
	await _secs(1.2)
	_check(p.pos.x < -5.0 and p.pos.x > -9.0, "ended up on the kerb strip, x = %.2f" % p.pos.x)
	_check(absf(p.pos.y - CollisionWorld.CURB_H) < 0.02, "stands at kerb height %.3f (CURB_H %.2f)" % [p.pos.y, CollisionWorld.CURB_H])
	await _shot("02_foot_kerb")
	# first person (V): the eye is at the head, 1.68 m up, the body hidden
	await _press("view")
	await _secs(0.8)
	await _shot("02b_first_person")
	_check(p.fp and not p.character.visible, "V switched to first person, body hidden")
	_check(absf(p.camera.global_position.y - (p.pos.y + 1.68)) < 0.05, "first-person eye height %.2f m above the feet" % (p.camera.global_position.y - p.pos.y))
	await _press("view")
	await _secs(0.8)
	_check(not p.fp and p.character.visible, "V back to third person")
	# a standing jump: a hop of about half a metre
	var y_max := 0.0
	Input.action_press("jump")
	for i in 3:
		await T.frame_done
	Input.action_release("jump")
	var t_end := T.sim_time + 1.0
	while T.sim_time < t_end:
		y_max = maxf(y_max, p.pos.y - CollisionWorld.CURB_H)
		await T.frame_done
	_check(y_max > 0.3 and y_max < 0.7, "standing hop height %.2f m (JS 0.5)" % y_max)
	# a running leap onto the bench (0.45 m, at x -14..-12, z -3..1)
	# walk back to the car: left (+X) until F would work
	print("-- walk to the car")
	Input.action_press("move_left")
	var near := await _until(func() -> bool: return p.near_car != null and p.pos.x > 1.8, 8.0)
	Input.action_release("move_left")
	_check(near, "near_car set, prompt '%s'" % p.prompt)
	await _secs(0.6)
	await _press("enter")
	var seated := await _until(func() -> bool: return p.mode == "car", 4.0)
	_check(seated and p.vehicle == car, "F got him into the car")
	await _shot("03_seated")

	print("-- 0 to 100 km/h")
	await _secs(0.5)
	var t0 := T.sim_time
	var z0 := car.pos.z
	Input.action_press("throttle")
	var got := await _until(func() -> bool: return car.speed >= 27.78, 30.0)
	var t100 := T.sim_time - t0
	_check(got, "reached 100 km/h in %.2f s over %.0f m" % [t100, car.pos.z - z0])
	print("RESULT zero_to_100_s=%.2f" % t100)
	await _secs(0.8)
	await _shot("04_100kmh")
	print("-- turn left, then brake")
	var h0 := car.heading
	Input.action_press("steer_left")
	await _secs(1.5)
	await _shot("05_turning")
	Input.action_release("steer_left")
	var dh := rad_to_deg(car.heading - h0)
	_check(dh > 15.0 and dh < 120.0, "left turn changed heading by %.0f deg" % dh)
	Input.action_release("throttle")
	Input.action_press("brake")
	var bpos := car.pos
	var bspeed := car.speed
	var stopped := await _until(func() -> bool: return absf(car.speed) < 0.05, 12.0)
	var bdist := Vector2(car.pos.x - bpos.x, car.pos.z - bpos.z).length()
	_check(stopped, "braked to a stop from %.0f km/h in %.1f m" % [bspeed * 3.6, bdist])
	print("RESULT brake_dist_m=%.1f from_kmh=%.0f" % [bdist, bspeed * 3.6])
	Input.action_release("brake")

	print("-- handbrake slide")
	_teleport(car, -60.0, -150.0, 0.0)
	Input.action_press("throttle")
	await _until(func() -> bool: return car.speed >= 17.0, 15.0)
	Input.action_release("throttle")
	var slip_max := 0.0
	var hh0 := car.heading
	Input.action_press("steer_left")
	Input.action_press("handbrake")
	t_end = T.sim_time + 1.3
	var shot_taken := false
	while T.sim_time < t_end:
		slip_max = maxf(slip_max, absf(atan2(car.ph.vy, absf(car.ph.vx) + 0.01)))
		if not shot_taken and T.sim_time > t_end - 0.8:
			shot_taken = true
			await _shot("06_handbrake")
		await T.frame_done
	Input.action_release("steer_left")
	Input.action_release("handbrake")
	_check(rad_to_deg(slip_max) > 12.0, "handbrake broke the rear loose: max body slip %.1f deg" % rad_to_deg(slip_max))
	_check(absf(rad_to_deg(car.heading - hh0)) > 25.0, "and turned the car %.0f deg" % rad_to_deg(car.heading - hh0))
	Input.action_press("brake")
	await _until(func() -> bool: return absf(car.speed) < 0.05, 12.0)
	Input.action_release("brake")

	print("-- hit the crate wall")
	_teleport(car, 0.0, 40.0, 0.0)
	var impact := [0.0]
	var cb := func(_v: Vehicle, spd: float, _o: Vehicle, _p: Vector3, _n: Vector3) -> void:
		impact[0] = maxf(impact[0], spd)
	T.sys.vehicle_hit.connect(cb)
	var hp0 := p.health
	Input.action_press("throttle")
	await _until(func() -> bool: return impact[0] > 0.0, 12.0)
	await _shot("07_crash")
	Input.action_release("throttle")
	await _secs(0.4)
	var nose := car.pos.z + float(car.spec.L) / 2.0
	_check(impact[0] > 5.0, "hit the crate wall at %.1f m/s (%.0f km/h)" % [impact[0], impact[0] * 3.6])
	_check(nose <= 140.05, "did not go through: nose z = %.2f (wall face 140)" % nose)
	_check(car.health < 100.0, "car health %.0f after the hit" % car.health)
	print("RESULT crash_impact_ms=%.1f player_health=%.0f" % [impact[0], p.health])
	T.sys.vehicle_hit.disconnect(cb)
	_check(hp0 >= p.health, "player health did not go up")

	print("-- reverse")
	Input.action_press("brake")
	var rev := await _until(func() -> bool: return car.speed < -3.0, 8.0)
	_check(rev, "reversing at %.1f m/s" % car.speed)
	Input.action_release("brake")

	print("-- get out")
	var slow := await _until(func() -> bool: return absf(car.speed) < 3.9, 8.0)
	_check(slow, "slowed to %.1f m/s (exit allowed under 15 km/h)" % car.speed)
	await _press("exit")
	var out := await _until(func() -> bool: return p.mode == "foot", 6.0)
	_check(out, "F got him out of the car (auto-stop first if still rolling)")
	await _secs(1.0)
	await _shot("08_exit")
	_check(Vector2(p.pos.x - car.pos.x, p.pos.z - car.pos.z).length() < 4.0, "standing beside the car")
	_finish()

# ---- the driving model alone: same scenarios as physics_ref.mjs ----------------------------------------
const H := VehiclePhysics.H_STEP

func _fresh(type: String, x: float, z: float, heading: float = 0.0) -> Vehicle:
	var s := VehicleSys.new(CollisionWorld.new())
	var v := Vehicle.create(s, type, x, z, heading, 0, false)
	_orphans.append(v)
	return v

func _step(v: Vehicle) -> void:
	VehiclePhysics.step_vehicle(v, H, v.sys)

func _r2(x: float) -> float:
	return snappedf(x, 0.01)

func _scn_straight(type: String) -> Dictionary:
	var v := _fresh(type, 400.0, 0.0)
	var out := {}
	v.controls.throttle = 1.0
	var t100 := -1.0
	var v10 := 0.0
	for i in 4800:
		var t := i * H
		if t100 < 0.0 and v.speed >= 27.78:
			t100 = t
		if i == 1200:
			v10 = v.speed
		_step(v)
	out["zeroTo100"] = _r2(t100)
	out["speedAt10s"] = _r2(v10)
	out["topSpeed"] = _r2(v.speed)
	# braking from the top speed to a stop
	var z0 := v.pos.z
	v.controls.throttle = 0.0
	v.controls.brake = 1.0
	var tb := 12.0
	for i in 1440:
		if v.speed <= 0.02:
			tb = i * H
			break
		_step(v)
	out["brakeTime"] = _r2(tb)
	out["brakeDist"] = _r2(v.pos.z - z0)
	v.controls.brake = 0.0
	v.controls.throttle = -1.0
	for i in 720:
		_step(v)
	out["reverseSpeed"] = _r2(v.speed)
	return out

func _scn_brake100(type: String) -> Dictionary:
	var v := _fresh(type, 400.0, 0.0)
	v.controls.throttle = 1.0
	for i in 6000:
		if v.speed >= 27.78:
			break
		_step(v)
	var z0 := v.pos.z
	v.controls.throttle = 0.0
	v.controls.brake = 1.0
	var n := 0
	for i in 1440:
		if v.speed <= 0.02:
			break
		_step(v)
		n += 1
	return {"dist": _r2(v.pos.z - z0), "time": _r2(n * H)}

func _scn_corner() -> Dictionary:
	var v := _fresh("sedan", 800.0, 0.0)
	v.controls.throttle = 1.0
	for i in int(round(4.2 / H)):
		_step(v)
	var sp0 := v.speed
	v.controls.steer = 1.0
	v.controls.throttle = 0.5
	var max_slip := 0.0
	var max_yaw := 0.0
	var max_lat := 0.0
	var h0 := v.heading
	for i in int(round(3.0 / H)):
		max_slip = maxf(max_slip, absf(atan2(v.ph.vy, absf(v.ph.vx))))
		max_yaw = maxf(max_yaw, absf(v.ph.r))
		max_lat = maxf(max_lat, absf(v.ph.ay))
		_step(v)
	return {"entry": _r2(sp0), "exit": _r2(v.speed), "headingChange": _r2(v.heading - h0), "maxSlipDeg": _r2(rad_to_deg(max_slip)),
		"maxYawRate": _r2(max_yaw), "maxLatG": _r2(max_lat / 9.81)}

func _scn_handbrake() -> Dictionary:
	var v := _fresh("sedan", 1000.0, 0.0)
	v.controls.throttle = 1.0
	for i in int(round(4.0 / H)):
		_step(v)
	v.controls.throttle = 0.0
	v.controls.steer = 1.0
	v.controls.handbrake = true
	var slip := 0.0
	var h0 := v.heading
	for i in int(round(1.2 / H)):
		slip = maxf(slip, absf(atan2(v.ph.vy, absf(v.ph.vx) + 0.01)))
		_step(v)
	var turned := v.heading - h0
	v.controls.handbrake = false
	v.controls.steer = 0.0
	v.controls.throttle = 0.6
	for i in int(round(2.5 / H)):
		_step(v)
	return {"maxSlipDeg": _r2(rad_to_deg(slip)), "headingChange": _r2(turned),
		"slipAfterRecoveryDeg": _r2(rad_to_deg(absf(atan2(v.ph.vy, absf(v.ph.vx) + 0.01)))), "speedAfter": _r2(v.speed)}

func _scn_wall() -> Dictionary:
	var v := _fresh("sedan", 1200.0, 0.0)
	v.sys.collision.add_box({"minX": 1180.0, "maxX": 1220.0, "minZ": 80.0, "maxZ": 84.0, "tag": "barrier"})
	var hits := [0, 0.0]
	v.on_hit = func(e: Dictionary) -> void:
		hits[0] += 1
		hits[1] = maxf(hits[1], e.speed)
	v.controls.throttle = 1.0
	var max_z := 0.0
	for i in int(round(8.0 / H)):
		max_z = maxf(max_z, v.pos.z + float(v.spec.L) / 2.0)
		_step(v)
	return {"noseMaxZ": _r2(max_z), "onHitCalls": hits[0], "hitSpeed": _r2(hits[1]), "speedAfter": _r2(v.speed)}

func _run_phys(ref_path: String, out_path: String) -> void:
	var res := {}
	for t in ["sedan", "hatch", "suv", "pickup", "cruiser", "supercar"]:
		res["straight_" + t] = _scn_straight(t)
		res["brake100_" + t] = _scn_brake100(t)
	res["corner"] = _scn_corner()
	res["handbrake"] = _scn_handbrake()
	res["wall"] = _scn_wall()
	print("PHYS ", JSON.stringify(res))
	if out_path != "":
		var f := FileAccess.open(out_path, FileAccess.WRITE)
		f.store_string(JSON.stringify(res, "  "))
		f.close()
	if ref_path != "" and FileAccess.file_exists(ref_path):
		var ref: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(ref_path))
		var worst := 0.0
		for sc in ref:
			for k in ref[sc]:
				var r: float = ref[sc][k]
				var g: float = res[sc][k]
				var err := absf(g - r)
				var rel := err / maxf(absf(r), 1e-6)
				var tol := maxf(0.1 * absf(r), 0.05)
				var ok := err <= tol
				worst = maxf(worst, rel if absf(r) > 0.5 else 0.0)
				_check(ok, "%s.%s: JS %.2f  Godot %.2f  (%.2f%%)" % [sc, k, r, g, rel * 100.0])
		print("worst relative deviation (|ref|>0.5): %.3f%%" % (worst * 100.0))
	else:
		print("(no reference file: pass --ref=path/to/ref.json)")
	_finish()
