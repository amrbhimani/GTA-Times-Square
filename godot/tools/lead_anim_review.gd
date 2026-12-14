extends SceneTree
## Side-on frame strips of the lead (GameCharacter "player", LeadAnim) going through each motion on a gridded floor, for
## judging the animation: one PNG per motion in --out (default shots/lead_anim/review), frames left to right, top to bottom.
## The game's own camera strips come from the bot (scenes/main.tscn -- --bot --anim=DIR); this is the side and front view.
## He is driven as Player drives him (set_motion, heading, jump phases, play()), at 60 Hz.
##
##   godot --path godot --script res://tools/lead_anim_review.gd -- [--out=shots/lead_anim/review] [--only=walk,jog] [--jogs=3.45,4.2]
## The running jump: --only=leap_jog,leap_sprint (every frame, side and behind; prints the take-off and landing foot and
## the fastest joint turn against the steady run's), leap_jog_timing / leap_sprint_timing (the jump pressed at 14 points
## of the cycle). Each recorded loop at its own speed: natural_walk_slow, natural_walk, natural_jog, natural_run. Starts,
## stops and turns need Locomotion's state (Player's Foot): their videos come from character_test.gd --video.
##
## Windowed only (the headless driver does not render).

const DT := 1.0 / 60.0

var ch: GameCharacter
var cam: Camera3D
var out_dir := "shots/lead_anim/review"
var only := PackedStringArray()
var jogs := PackedStringArray()   # --jogs=3.45,3.8: the jog at each of these speeds (m/s), side on, for choosing its pace
var yaw := 0.0

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--out="):
			out_dir = a.substr(6)
		elif a.begins_with("--only="):
			only = a.substr(7).split(",", false)
		elif a.begins_with("--jogs="):
			jogs = a.substr(7).split(",", false)
	root.size = Vector2i(1280, 720)
	DisplayServer.window_set_size(root.size)
	_stage()
	ch = GameCharacter.new("player")
	ch.auto_update = false
	root.add_child(ch)
	cam = Camera3D.new()
	cam.fov = 32.0
	root.add_child(cam)
	cam.current = true
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(out_dir))
	await process_frame
	_run()

func _stage() -> void:
	var env := WorldEnvironment.new()
	env.environment = Environment.new()
	env.environment.background_mode = Environment.BG_COLOR
	env.environment.background_color = Color(0.55, 0.6, 0.66)
	env.environment.ambient_light_source = Environment.AMBIENT_SOURCE_COLOR
	env.environment.ambient_light_color = Color(0.5, 0.52, 0.56)
	env.environment.tonemap_mode = Environment.TONE_MAPPER_FILMIC
	root.add_child(env)
	var sun := DirectionalLight3D.new()
	sun.rotation = Vector3(deg_to_rad(-50), deg_to_rad(-30), 0)
	sun.shadow_enabled = true
	root.add_child(sun)
	var floor_mi := MeshInstance3D.new()
	var pm := PlaneMesh.new()
	pm.size = Vector2(400, 400)
	floor_mi.mesh = pm
	var img := Image.create(64, 64, false, Image.FORMAT_RGB8)
	img.fill(Color(0.42, 0.42, 0.42))
	for i in 64:
		img.set_pixel(i, 0, Color(0.15, 0.15, 0.15))
		img.set_pixel(0, i, Color(0.15, 0.15, 0.15))
	var m := StandardMaterial3D.new()
	m.albedo_texture = ImageTexture.create_from_image(img)
	m.uv1_scale = Vector3(800, 800, 1)   # (a line every 0.5 m)
	m.texture_filter = BaseMaterial3D.TEXTURE_FILTER_LINEAR_WITH_MIPMAPS_ANISOTROPIC
	floor_mi.material_override = m
	root.add_child(floor_mi)

# ---- one step of the game: speed / strafe relative to heading, heading, an optional jump state -------------------------
func _step(speed: float, strafe: float, aiming: bool, pitch: float = 0.0, jump: Variant = null) -> void:
	ch.heading = yaw
	ch.set_motion({"speed": speed, "strafe": strafe, "aiming": aiming, "pitch": pitch})
	ch.jump = jump
	var dir := Vector3(strafe, 0.0, speed).rotated(Vector3.UP, yaw)
	ch.position += Vector3(dir.x, 0.0, dir.z) * DT
	ch.update(DT)

## camera: side (from his left), front or three-quarter, following him
func _frame(view: String) -> void:
	var c := ch.global_position + Vector3(0, 0.95, 0)
	var off := Vector3(5.2, 0.35, 0.0)
	match view:
		"feet":   # the boots from the side at ground level, 2.4 m away
			c = ch.global_position + Vector3(0.0, 0.2, 0.15)
			off = Vector3(2.4, 0.0, 0.0)
		"front":
			off = Vector3(0.0, 0.35, 5.2)
		"three":
			off = Vector3(3.7, 0.6, 3.7)
		"back":
			off = Vector3(0.0, 0.6, -5.2)
	cam.global_position = c + off.rotated(Vector3.UP, yaw)
	cam.look_at(c)

## run `frames` game frames calling `drive` each one, taking a picture every `every`
func _record(motion: String, view: String, frames: int, every: int, drive: Callable) -> void:
	var pics: Array[Image] = []
	for f in frames:
		drive.call(f)
		_frame(view)
		await process_frame
		if f % every == 0:
			RenderingServer.force_draw(false)
			var img := root.get_texture().get_image()
			var h := img.get_height()
			var w := h * 5 / 8
			img = img.get_region(Rect2i((img.get_width() - w) / 2, 0, w, h))
			img.resize(225, 360, Image.INTERPOLATE_LANCZOS)
			pics.append(img)
	var cols := mini(pics.size(), 10)
	var rows := (pics.size() + cols - 1) / cols
	var sheet := Image.create(225 * cols, 360 * rows, false, Image.FORMAT_RGB8)
	for i in pics.size():
		sheet.blit_rect(pics[i].convert_to(Image.FORMAT_RGB8) if pics[i].get_format() != Image.FORMAT_RGB8 else pics[i], Rect2i(0, 0, 225, 360), Vector2i((i % cols) * 225, (i / cols) * 360))
	sheet.save_png(ProjectSettings.globalize_path("%s/%s.png" % [out_dir, motion]))
	print("[review] %s: %d frames" % [motion, pics.size()])

func _reset(weapon: String = "fists") -> void:
	ch.set_state("normal")
	ch.set_weapon(weapon)
	ch.position = Vector3.ZERO
	yaw = 0.0
	ch.snap_yaw()
	for i in 30:
		_step(0.0, 0.0, false)
		await process_frame

func _want(m: String) -> bool:
	return only.is_empty() or only.has(m)

func _run() -> void:
	var ramp := func(f: int, top: float, accel: float) -> float: return minf(top, f * DT * accel)
	if _want("idle"):
		await _reset()
		await _record("idle", "three", 150, 15, func(_f: int) -> void: _step(0.0, 0.0, false))
	for g in [["walk", Locomotion.PACE_WALK, 4], ["jog", Locomotion.PACE_JOG, 3], ["sprint", Locomotion.PACE_SPRINT, 2]]:
		if not _want(g[0]):
			continue
		await _reset()
		for i in 120:
			_step(ramp.call(i, g[1], Locomotion.ACCEL), 0.0, false)
			await process_frame
		await _record(g[0], "side", 40, g[2], func(_f: int) -> void: _step(g[1], 0.0, false))
	for g in [["feet_idle", 0.0, 15], ["feet_walk", Locomotion.PACE_WALK, 3], ["feet_jog", Locomotion.PACE_JOG, 2]]:
		if not _want(g[0]):
			continue
		await _reset()
		for i in 120:
			_step(ramp.call(i, g[1], Locomotion.ACCEL), 0.0, false)
			await process_frame
		await _record(g[0], "feet", 40 if g[1] > 0.0 else 150, g[2], func(_f: int) -> void: _step(g[1], 0.0, false))
	for j in jogs:
		var v := float(j)
		await _reset()
		for i in 150:
			_step(ramp.call(i, v, Locomotion.ACCEL), 0.0, false)
			await process_frame
		await _record("jog_" + j, "side", 40, 2, func(_f: int) -> void: _step(v, 0.0, false))
	# each loop alone at the speed it was recorded at (the bake's root motion)
	for loop: String in LeadAnim.LOOPS:
		var motion := "natural_" + loop
		if not _want(motion):
			continue
		var v := float(ch._lead._clip(loop).speed)
		await _reset()
		for k in 150:
			_step(ramp.call(k, v, Locomotion.ACCEL), 0.0, false)
			await process_frame
		await _record(motion, "side", 40, 2, func(_f: int) -> void: _step(v, 0.0, false))
		print("[review] %s at %.2f m/s" % [motion, v])
	if _want("start_stop"):
		await _reset()
		var sp := [0.0]
		await _record("start_stop", "side", 150, 5, func(f: int) -> void:
			var target := Locomotion.PACE_JOG if f < 70 else 0.0
			sp[0] = move_toward(sp[0], target, (Locomotion.ACCEL if target > sp[0] else Locomotion.BRAKE_PLANT) * DT)
			_step(sp[0], 0.0, false))
	if _want("turn"):
		await _reset()
		await _record("turn", "three", 80, 4, func(f: int) -> void:
			if f > 10:
				yaw = PI * 0.9
			_step(0.0, 0.0, false))
	if _want("punch"):
		await _reset()
		await _record("punch", "side", 90, 3, func(f: int) -> void:
			if f == 6 or f == 6 + 38:
				ch.play("punch")
			_step(0.0, 0.0, false))
	if _want("punch_front"):
		await _reset()
		await _record("punch_front", "front", 90, 3, func(f: int) -> void:
			if f == 6 or f == 6 + 38:
				ch.play("punch")
			_step(0.0, 0.0, false))
	if _want("pistol"):
		await _reset("pistol")
		await _record("pistol", "three", 120, 4, func(f: int) -> void:
			var pitch := 0.0 if f < 50 else (0.6 if f < 80 else -0.6)
			if f == 30 or f == 40:
				ch.play("shoot")
			_step(0.0, 0.0, f > 8, pitch))
	if _want("pistol_reload"):
		await _reset("pistol")
		await _record("pistol_reload", "three", 100, 5, func(f: int) -> void:
			if f == 10:
				ch.play("reload", 1.3)
			_step(0.0, 0.0, true))
	if _want("strafe"):
		await _reset("pistol")
		await _record("strafe", "back", 120, 4, func(f: int) -> void:
			var a := 0.0 if f < 40 else (PI / 2.0 if f < 80 else PI)
			_step(Locomotion.PACE_AIM * cos(a), Locomotion.PACE_AIM * sin(a), true))
	if _want("rifle"):
		await _reset("rifle")
		await _record("rifle", "three", 100, 5, func(f: int) -> void: _step(0.0 if f < 50 else 1.3, 0.0, f > 10))
	if _want("throw"):
		ch.set_weapon("grenade")
		await _reset("grenade")
		await _record("throw", "side", 90, 3, func(f: int) -> void:
			if f == 6:
				ch.play("throw")
			_step(0.0, 0.0, false))
	if _want("hit"):
		await _reset()
		await _record("hit", "side", 60, 2, func(f: int) -> void:
			if f == 4 or f == 34:
				ch.play("hit", ch.position + Vector3(0, 0, 3))
			_step(0.0, 0.0, false))
	if _want("hands_up"):
		await _reset()
		await _record("hands_up", "three", 90, 6, func(f: int) -> void:
			if f == 4:
				ch.play("hands_up")
			if f == 60:
				ch.play("hands_down")
			_step(0.0, 0.0, false))
	if _want("jump_stand"):
		await _reset()
		await _jump("jump_stand", 0.0)
	if _want("jump_run"):
		await _reset()
		await _jump("jump_run", Locomotion.PACE_JOG)
	# the running leap frame by frame, from three frames before he leaves the ground to six after he lands, side on and
	# from behind, with the take-off and landing foot and the fastest joint turn against the steady run's
	for g in [["leap_jog", Locomotion.PACE_JOG], ["leap_sprint", Locomotion.PACE_SPRINT]]:
		for view in ["side", "back"]:
			if _want(g[0]):
				await _reset()
				await _jump("%s_%s" % [g[0], view], g[1], view, true)
		# (and the jump pressed at other points of the cycle: every 4th frame over one cycle, side on)
		if _want(g[0] + "_timing"):
			for late in range(4, 60, 4):
				await _reset()
				await _jump("%s_late%02d" % [g[0], late], g[1], "side", true, late)
	if _want("seat"):
		await _reset()
		await _record("seat", "side", 100, 5, func(f: int) -> void:
			ch.seat_t = clampf((f - 10) / 40.0, 0.0, 1.0) if f < 70 else clampf(1.0 - (f - 70) / 25.0, 0.0, 1.0)
			_step(0.0, 0.0, false))
		ch.seat_t = -1.0
	if _want("death"):
		await _reset()
		await _record("death", "side", 120, 6, func(f: int) -> void:
			if f == 6:
				ch.play("die")
			_step(0.0, 0.0, false))
	quit()

## a jump as Player makes one (Locomotion's timings and gravity), from standing or at a run. close: every frame, from
## three before he leaves the ground to six after he lands, and the leap's feet and joint speeds printed
func _jump(motion: String, speed: float, view: String = "side", close: bool = false, late: int = 0) -> void:
	var kind := Locomotion.jump_kind(speed)
	var pre := Locomotion.jump_pre_time(kind, speed)
	var vy0 := Locomotion.jump_takeoff(kind)
	var land := Locomotion.jump_land_time(kind, speed)
	var pre_n := int(round(pre / DT))
	var last: Array = []
	var fastest := func(into: Array) -> void:   # [deg/s, bone] of the fastest-turning bone since the last frame
		var sk := ch.skeleton
		var now: Array = []
		for b in sk.get_bone_count():
			now.append(sk.get_bone_global_pose(b).basis.get_rotation_quaternion())
		if not last.is_empty():
			var top := [0.0, ""]
			for b in now.size():
				var a := rad_to_deg((last[b] as Quaternion).angle_to(now[b])) / DT
				if a > top[0]:
					top = [a, sk.get_bone_name(b)]
			into.append(top)
		last.assign(now)
	var steady: Array = []
	for i in 150:
		_step(minf(speed, i * DT * Locomotion.ACCEL), 0.0, false)
		await process_frame
		if close and i >= 90:
			fastest.call(steady)
	if close:   # (run on until the take-off frame comes three frames into the strip; `late` frames more)
		for i in maxi(0, 3 - pre_n) + late:
			_step(speed, 0.0, false)
			await process_frame
	var st := {"ph": "pre", "t": 0.0, "y": 0.0, "vy": 0.0}
	var trace: Array = []   # per frame: [phase, fastest]
	var feet := ["", ""]
	var skip := maxi(0, pre_n - 3) if close else 0
	for f in skip:
		st.t += DT
		if st.t >= pre:
			break
		_step(speed, 0.0, false, 0.0, {"phase": "pre", "kind": kind, "t": st.t, "dur": pre, "u": 0.0, "vy": 0.0, "vy0": vy0, "run": speed, "gy": 0.0, "drop": 0.0, "fall": false, "impact": 0.0})
		await process_frame
		if close:
			fastest.call([])
	var air_n := int(ceil(2.0 * vy0 / Locomotion.GRAVITY / DT)) + 1
	var frames := (3 + air_n + 6) if close else 100
	await _record(motion, view, frames, 1 if close else 3, func(_f: int) -> void:
		st.t += DT
		var J := {"phase": st.ph, "kind": kind, "t": st.t, "dur": 0.0, "u": 0.0, "vy": st.vy, "vy0": vy0, "run": speed, "gy": 0.0, "drop": 0.0, "fall": false, "impact": 0.0}
		match st.ph:
			"pre":
				J.dur = pre
				if st.t >= pre:
					st.ph = "air"
					st.t = 0.0
					st.vy = vy0
			"air":
				st.vy -= Locomotion.GRAVITY * DT
				st.y += st.vy * DT
				J.u = Locomotion.jump_progress(st.t, st.vy, st.y, false)
				if st.y <= 0.0:
					st.y = 0.0
					st.ph = "land"
					st.t = 0.0
			"land":
				J.dur = land
				if st.t >= land:
					st.ph = ""
		ch.position.y = st.y
		_step(speed, 0.0, false, 0.0, null if st.ph == "" else J)
		if close:
			var L: LeadAnim = ch._lead
			if L._jump.has("mirror"):   # (jump_run goes off the left foot and lands on the right; its mirror the other way)
				feet[0] = "right" if bool(L._jump["mirror"]) else "left"   # (assigned in place: a lambda's locals are copies)
				feet[1] = "left" if bool(L._jump["mirror"]) else "right"
			var top: Array = []
			fastest.call(top)
			trace.append([J.phase, top[0] if not top.is_empty() else [0.0, ""]]))
	if close:
		var run_top := [0.0, ""]
		for e: Array in steady:
			if e[0] > run_top[0]:
				run_top = e
		var jump_top := [0.0, "", ""]
		for e: Array in trace:
			if e[1][0] > jump_top[0]:
				jump_top = [e[1][0], e[1][1], e[0]]
		print("[review] %s at %.2f m/s: takes off from the %s foot, lands on the %s; fastest joint turn %.0f deg/s (%s, %s) against %.0f deg/s in the steady run (%s)" % [motion, speed, feet[0], feet[1], jump_top[0], jump_top[1], jump_top[2], run_top[0], run_top[1]])
