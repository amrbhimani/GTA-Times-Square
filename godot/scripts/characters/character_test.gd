class_name CharacterTest
extends Node3D
## Test scene for the characters, their animation and the pedestrian crowd (scenes/character_test.tscn).
##   godot --path godot res://scenes/character_test.tscn                       watch: the lead (WASD / Shift / RMB aim / LMB shoot / F punch / G throw),
##                                                                              a cop and a few pedestrians on a street strip under TimeOfDay
##   godot --path godot res://scenes/character_test.tscn -- --bot [--tod=sunset] [--out=shots]
##                                                                              scripted run: walks / jogs / runs / sprints / turns / stops / aims /
##                                                                              shoots / punches / throws / sits / falls / drives the lead, records foot sliding
##                                                                              (planted foot drift while its contact holds) and posture (planted knee bend,
##                                                                              hips height, ankle spacing, chest bank, per segment), saves godot/shots/char_*.png
##                                                                              (windowed), prints the numbers and exits
##   godot --path godot res://scenes/character_test.tscn -- --crowd=500 [--frames=600] [--nocol] [--mocap]
##                                                                              the level's whole crowd (level.json peds, N people) around Times Square,
##                                                                              a camera moving through it; prints FPS and the per-part costs
##   godot --path godot res://scenes/character_test.tscn -- --lineup            the lead, the cop and a row of pedestrian variants, one picture

signal frame_done(dt: float)

var args: Dictionary = {}
var tod: TimeOfDay
var cam: Camera3D
var lead: GameCharacter
var cop: GameCharacter
var peds: Peds
var level: Dictionary = {}
var collision: CollisionWorld
var bot: bool = false
var shots_dir: String = "shots"
var _t: float = 0.0
var _shots_taken: Array = []
var _hud: Label
var _lamps: Array[OmniLight3D] = []

# the lead's movement, as Player does it
var b_pos: Vector3 = Vector3.ZERO
var b_speed: float = 0.0
var b_move_heading: float = 0.0
var b_top: float = 0.0
var b_want_heading: float = 0.0
var b_moving: bool = false
var b_aim: bool = false
var b_yaw: float = 0.0           # where he looks while aiming
var _jump: Dictionary = {"phase": "", "t": 0.0, "dur": 0.0, "vy": 0.0, "vx": 0.0, "vz": 0.0, "run": 0.0, "gy": 0.0, "drop": 0.0, "fall": false}
var _jump_cmd: bool = false

# foot sliding
var _feet: Array = [{}, {}]
var _contacts: Array = []   # {seg, max_cm, frames}
var _seg: String = ""
# posture, per segment: sums of the planted knees' bend, the hips' height, the ankles' spacing standing, the chest's bank
var _pose_stats: Dictionary = {}

# the cameras of the bot
var cam_mode: String = "follow"
var cam_target: Vector3 = Vector3.ZERO

func _ready() -> void:
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--"):
			var kv := a.substr(2).split("=", true, 1)
			args[kv[0]] = kv[1] if kv.size() > 1 else "1"
	bot = args.has("bot")
	GameCharacter.debug_plain = args.has("plain")
	shots_dir = String(args.get("out", "shots"))
	level = JSON.parse_string(FileAccess.get_file_as_string("res://data/level.json"))
	if args.has("crowd"):
		_build_crowd_test()
		return
	_build_strip()
	_build_people()
	if args.has("lineup"):
		_lineup()
		return
	if bot:
		_bot_start()

func _build_env() -> void:
	tod = TimeOfDay.new()
	tod.name = "TimeOfDay"
	tod.level_id = "times_square"
	tod.start_preset = String(args.get("tod", "sunset"))
	add_child(tod)
	cam = Camera3D.new()
	cam.name = "Camera"
	cam.fov = 50.0
	cam.near = 0.05
	cam.far = 1500.0
	add_child(cam)
	cam.current = true
	tod.changed.connect(_on_tod)

func _on_tod(_n: String, _p: Dictionary) -> void:
	var g := tod.light_gain("street")
	for l in _lamps:
		l.light_energy = 120.0 / PI * g
		l.visible = l.light_energy > 0.01

func _mi(mesh: Mesh, mat: Material, pos: Vector3, shadow: bool = true) -> MeshInstance3D:
	var m := MeshInstance3D.new()
	m.mesh = mesh
	m.material_override = mat
	m.position = pos
	m.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON if shadow else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	return m

func _mat(name: String, fallback: Color) -> Material:
	if MaterialDefs.DEFS.has(name):
		return MaterialLibrary.get_material(name)
	var m := StandardMaterial3D.new()
	m.albedo_color = fallback
	return m

func _build_strip() -> void:
	_build_env()
	var st := {"axis": "x", "c": 0.0, "half": 9.0}
	MaterialLibrary.set_streets([st])
	var stage := Node3D.new()
	stage.name = "Stage"
	add_child(stage)
	var road := PlaneMesh.new()
	road.size = Vector2(900.0, 18.0)
	stage.add_child(_mi(road, _mat("asphalt_wet", Color(0.1, 0.1, 0.11)), Vector3(0, 0, 0), false))
	for sgn in [-1.0, 1.0]:
		var sw := BoxMesh.new()
		sw.size = Vector3(900.0, 0.15, 14.0)
		stage.add_child(_mi(sw, _mat("sidewalk_concrete", Color(0.45, 0.45, 0.43)), Vector3(0, 0.075, sgn * (9.0 + 7.0))))
		var kb := BoxMesh.new()
		kb.size = Vector3(900.0, 0.15, 0.25)
		stage.add_child(_mi(kb, _mat("curb", Color(0.5, 0.5, 0.5)), Vector3(0, 0.076, sgn * 9.125)))
		var wall := BoxMesh.new()
		wall.size = Vector3(900.0, 9.0, 0.3)
		stage.add_child(_mi(wall, _mat("brick_red", Color(0.4, 0.2, 0.15)), Vector3(0, 4.5, sgn * 23.2)))
	for x in range(-120, 121, 24):
		var l := OmniLight3D.new()
		l.position = Vector3(x, 6.5, -9.0)
		l.omni_range = 30.0
		l.light_color = Color8(0xff, 0xb0, 0x60)
		add_child(l)
		_lamps.append(l)
	_on_tod("", {})

func _build_people() -> void:
	lead = GameCharacter.new("player")
	lead.name = "Lead"
	add_child(lead)
	lead.auto_update = false
	if args.has("nomocap"):
		lead.use_mocap = false
	if args.has("retrolead"):
		lead.queue_free()
		lead = GameCharacter.new("player", 0, {"hero": false})
		add_child(lead)
		lead.auto_update = false
	lead.position = Vector3(0, 0, 0)
	lead.heading = PI / 2.0
	b_move_heading = PI / 2.0
	b_want_heading = PI / 2.0
	b_pos = Vector3(0, 0, 0)
	cop = GameCharacter.new("cop", 1)
	cop.name = "Cop"
	add_child(cop)
	cop.position = Vector3(5.0, 0, 3.0)
	cop.heading = -PI / 2.0 - 0.5
	cop.set_motion({"speed": 0.0})
	cop.auto_update = true
	# a few pedestrians standing on the sidewalk, one with an umbrella, one sitting, one photographing
	var spots := [[8.0, 0.15, -12.0, 0.4, 0, "", 0.0], [10.5, 0.15, -12.5, -0.3, 7, "", 0.0], [13.0, 0.15, -13.0, 3.0, 12, "photo", 0.0], [16.0, 0.15, -11.5, 0.0, 21, "look", 0.0], [-6.0, 0.15, -12.0, 1.0, 30, "", 0.0], [-9.0, 0.15, -13.0, 2.5, 41, "", 0.0], [-3.0, 0.15, -14.5, 0.0, 3, "sit", 0.52]]
	var i := 0
	for s in spots:
		var p := GameCharacter.new("ped", int(s[4]))
		p.name = "Ped%d" % i
		add_child(p)
		p.position = Vector3(s[0], s[1], s[2])
		p.heading = s[3]
		p.pose = s[5]
		p.seat_h = s[6]
		p.set_phone(s[5] == "photo")
		i += 1
	# two walkers going past
	for k in 3:
		var w := GameCharacter.new("ped", 5 + k * 9)
		w.name = "Walker%d" % k
		add_child(w)
		w.position = Vector3(-30.0 + k * 3.0, 0.15, 12.5 - k * 0.6)
		w.heading = PI / 2.0
		w.set_motion({"speed": 1.2 + 0.3 * k})
		w.set_meta("walk", true)
	hud_setup()

func hud_setup() -> void:
	var cl := CanvasLayer.new()
	add_child(cl)
	_hud = Label.new()
	_hud.position = Vector2(12, 8)
	_hud.add_theme_color_override("font_color", Color.WHITE)
	_hud.add_theme_color_override("font_outline_color", Color.BLACK)
	_hud.add_theme_constant_override("outline_size", 6)
	cl.add_child(_hud)

# ---- frame ---------------------------------------------------------------------------------------------------
func _process(dt: float) -> void:
	dt = minf(dt, 0.1)
	if args.has("crowd"):
		_crowd_frame(dt)
		return
	_t += dt
	if bot:
		_bot_frame(dt)
	else:
		_manual_frame(dt)
	_lead_step(dt)
	lead.update(dt)
	for c in get_children():
		if c is GameCharacter and c != lead and c.has_meta("walk"):
			c.position.x += float((c as GameCharacter).motion.get("speed", 1.2)) * dt
			if c.position.x > 60.0:
				c.position.x = -60.0
	_foot_slide()
	_posture()
	_follow_camera(dt)
	GameCharacter.update_fill_for(tod.current, cam.global_position)
	if _hud != null:
		_hud.text = "%s  t=%.1f  speed %.2f  seg %s  fps %d" % [lead.state, _t, b_speed, _seg, Engine.get_frames_per_second()]
	frame_done.emit(dt)

# the lead, the way Player moves him (src/game/player.js)
func _lead_step(dt: float) -> void:
	var moving := b_moving
	var top := b_top if moving else 0.0
	var turn_err := absf(CharMath.wrap_pi(b_want_heading - b_move_heading)) if moving else 0.0
	var tp := top * (clampf(1.25 - turn_err / 2.2, 0.25, 1.0) if b_speed > 0.4 else 1.0)
	if _jump["phase"] != "air" and _jump["phase"] != "pre":
		var dv := tp - b_speed
		var acc := 0.0
		if dv > 0.0:
			acc = 3.6 if b_speed < 1.5 else 8.5
		else:
			acc = 5.0 if _jump["phase"] == "land" else (8.0 if b_speed > 3.4 else 5.0)
		b_speed += clampf(dv * 7.0 * dt, -acc * dt, acc * dt)
		if moving:
			var d := CharMath.wrap_pi(b_want_heading - b_move_heading)
			var w := lerpf(4.2, 2.6, clampf(b_speed / 6.4, 0.0, 1.0)) * dt
			b_move_heading = b_want_heading if b_speed < 0.12 else b_move_heading + signf(d) * minf(absf(d) * minf(1.0, dt * 8.0), w)
	var flying := _jump_step(dt)
	if not flying and b_speed > 0.02:
		b_pos.x += sin(b_move_heading) * b_speed * dt
		b_pos.z += cos(b_move_heading) * b_speed * dt
	var face := b_yaw if b_aim else b_move_heading
	if _jump["phase"] == "air" and Vector2(_jump["vx"], _jump["vz"]).length() > 0.5:
		face = atan2(_jump["vx"], _jump["vz"])
	lead.heading += CharMath.wrap_pi(face - lead.heading) * minf(1.0, dt * (18.0 if b_aim else 10.0))
	var rel := CharMath.wrap_pi(lead.heading - b_move_heading)
	rel = -rel   # (Player's _angle_delta(character.heading, mh) = mh - heading)
	var sp_now := Vector2(_jump["vx"], _jump["vz"]).length() if _jump["phase"] == "air" else b_speed
	lead.set_motion({"speed": sp_now * cos(rel), "strafe": sp_now * sin(rel), "aiming": b_aim, "pitch": 0.0})
	lead.position = b_pos
	lead.jump = null if _jump["phase"] == "" else _jump.duplicate()

func _jump_step(dt: float) -> bool:
	var J := _jump
	const GRAV := 24.0
	if _jump_cmd and J["phase"] == "":
		_jump_cmd = false
		J["phase"] = "pre"
		J["t"] = 0.0
		J["dur"] = 0.1
		J["run"] = clampf(b_speed / 6.4, 0.0, 1.0)
		J["drop"] = 0.0
		J["fall"] = false
	if J["phase"] != "":
		J["t"] = float(J["t"]) + dt
	if J["phase"] == "pre":
		var k := float(J["t"]) / float(J["dur"])
		J["drop"] = 0.08 * CharMath.sstep(0.0, 1.0, k)
		if float(J["t"]) >= float(J["dur"]):
			var moving := 1.0 if b_speed > 0.5 else 0.0
			J["phase"] = "air"
			J["t"] = 0.0
			J["vy"] = sqrt(2.0 * GRAV * lerpf(0.5, 1.0, moving))
			J["vx"] = sin(b_move_heading) * b_speed
			J["vz"] = cos(b_move_heading) * b_speed
			J["drop"] = 0.0
	if J["phase"] == "air":
		b_pos.x += float(J["vx"]) * dt
		b_pos.z += float(J["vz"]) * dt
		J["vy"] = float(J["vy"]) - GRAV * dt
		b_pos.y += float(J["vy"]) * dt
		J["gy"] = minf(0.0, -b_pos.y)
		if float(J["vy"]) <= 0.0 and b_pos.y <= 0.0:
			b_pos.y = 0.0
			J["phase"] = "land"
			J["t"] = 0.0
			J["gy"] = 0.0
			J["dur"] = lerpf(0.3, 0.2, float(J["run"]))
			b_speed = Vector2(J["vx"], J["vz"]).length() * 0.94
			if b_speed > 0.2:
				b_move_heading = atan2(J["vx"], J["vz"])
	if J["phase"] == "land":
		var k2 := float(J["t"]) / float(J["dur"])
		var amp := 0.1 * lerpf(1.0, 0.55, float(J["run"]))
		J["drop"] = amp * (CharMath.sstep(0.0, 0.3, k2) if k2 < 0.3 else 1.0 - CharMath.sstep(0.3, 1.0, k2))
		if float(J["t"]) >= float(J["dur"]):
			J["phase"] = ""
			J["drop"] = 0.0
	return J["phase"] == "air"

func _manual_frame(_dt: float) -> void:
	var mf := Input.get_axis("ui_down", "ui_up")
	var ms := Input.get_axis("ui_left", "ui_right")
	b_moving = mf != 0.0 or ms != 0.0
	if b_moving:
		b_want_heading = atan2(ms, -mf) + PI / 2.0
	b_top = 6.4 if Input.is_key_pressed(KEY_SHIFT) else 1.5
	b_aim = Input.is_mouse_button_pressed(MOUSE_BUTTON_RIGHT)
	if Input.is_key_pressed(KEY_SPACE):
		_jump_cmd = true

func _follow_camera(_dt: float) -> void:
	match cam_mode:
		"follow":
			var behind := Vector3(-sin(lead.heading), 0, -cos(lead.heading)) * 3.6
			var side := Vector3(cos(lead.heading), 0, -sin(lead.heading)) * 0.9
			var target := b_pos + Vector3(0, 1.35, 0)
			cam.global_position = cam.global_position.lerp(target + behind + side + Vector3(0, 0.6, 0), 0.12)
			cam.look_at(target + Vector3(sin(lead.heading), 0, cos(lead.heading)) * 1.5, Vector3.UP)
		"front":
			var fwd := Vector3(sin(lead.heading), 0, cos(lead.heading))
			cam.global_position = b_pos + fwd * 3.2 + Vector3(0, 1.45, 0) + Vector3(cos(lead.heading), 0, -sin(lead.heading)) * 0.7
			cam.look_at(b_pos + Vector3(0, 1.15, 0), Vector3.UP)
		"side":
			var rgt := Vector3(cos(lead.heading), 0, -sin(lead.heading))
			cam.global_position = b_pos + rgt * 3.4 + Vector3(0, 1.2, 0)
			cam.look_at(b_pos + Vector3(0, 0.95, 0) + Vector3(sin(lead.heading), 0, cos(lead.heading)) * 0.3, Vector3.UP)
		"close":
			var fwd2 := Vector3(sin(lead.heading), 0, cos(lead.heading))
			cam.global_position = b_pos + fwd2 * 1.5 + Vector3(0, 1.62, 0) + Vector3(cos(lead.heading), 0, -sin(lead.heading)) * 0.3
			cam.look_at(b_pos + Vector3(0, 1.6, 0), Vector3.UP)
		"high":
			cam.global_position = b_pos + Vector3(-4.0, 3.5, 4.0)
			cam.look_at(b_pos + Vector3(0, 0.8, 0), Vector3.UP)
		"fixed":
			cam.global_position = cam_target + Vector3(0, 1.6, 6.0)
			cam.look_at(cam_target + Vector3(0, 1.0, 0), Vector3.UP)
	cam.global_position.y = maxf(cam.global_position.y, 0.4)

# ---- foot sliding --------------------------------------------------------------------------------------------
func _foot_slide() -> void:
	for side in 2:
		var f: Dictionary = _feet[side]
		var planted := lead.is_foot_planted(side)
		var p := lead.sole_world(side)
		planted = planted and p.y < 0.03 + lead.position.y
		if planted:
			if f.get("on", false) and int(f.get("k", -1)) != lead.last_sole_k:
				f["anchor"] = p   # the weight rolls onto another point of the sole (heel, ball, toe): the pivot moves
			f["k"] = lead.last_sole_k
			if not f.get("on", false):
				f["on"] = true
				f["anchor"] = p
				f["max"] = 0.0
				f["frames"] = 0
				f["seg"] = _seg
			else:
				var d := Vector2(p.x - (f["anchor"] as Vector3).x, p.z - (f["anchor"] as Vector3).z).length()
				f["max"] = maxf(float(f["max"]), d)
			f["frames"] = int(f.get("frames", 0)) + 1
		elif f.get("on", false):
			f["on"] = false
			if int(f["frames"]) >= 3:
				_contacts.append({"seg": f["seg"], "max_cm": float(f["max"]) * 100.0, "frames": f["frames"], "side": side})

func _foot_report() -> void:
	var by_seg: Dictionary = {}
	var all: Array = []
	for c in _contacts:
		var s: String = c["seg"]
		if not by_seg.has(s):
			by_seg[s] = []
		(by_seg[s] as Array).append(float(c["max_cm"]))
		all.append(float(c["max_cm"]))
	print("FOOT SLIDE (planted foot: drift of the lowest sole point while its contact holds, cm; %d contacts)" % all.size())
	for s in by_seg:
		var a: Array = by_seg[s]
		a.sort()
		var mean := 0.0
		for v in a:
			mean += v
		mean /= a.size()
		print("  %-14s n=%3d  mean %5.2f  p95 %5.2f  max %5.2f" % [s, a.size(), mean, a[mini(a.size() - 1, int(a.size() * 0.95))], a[a.size() - 1]])
	if all.size() > 0:
		all.sort()
		var mean2 := 0.0
		for v in all:
			mean2 += v
		print("  ALL            n=%3d  mean %5.2f  p95 %5.2f  max %5.2f   (target < 2 cm)" % [all.size(), mean2 / all.size(), all[mini(all.size() - 1, int(all.size() * 0.95))], all[all.size() - 1]])

# ---- posture: is he standing and walking like a person? --------------------------------------------------------
func _posture() -> void:
	var b := lead.rig
	if _seg == "" or b == null:
		return
	var st: Dictionary = _pose_stats.get(_seg, {"n": 0, "hips": 0.0, "knee": 0.0, "kn": 0, "sep": 0.0, "bank": 0.0,
		"sway": Vector2(INF, -INF), "obl": Vector2(INF, -INF), "rot": Vector2(INF, -INF)})
	st["n"] = int(st["n"]) + 1
	b.fk(CharData.HIPS)
	st["hips"] = float(st["hips"]) + b.fp.y * lead.sc
	# the pelvis's side-to-side travel (character frame, x to his side) and, from the line through the two hip joints,
	# its list (one hip dropping) and its turn about the vertical; real walking: about 4.5 cm, 8 and 8 to 10 degrees.
	# Measured once the segment has settled (PELVIS_SETTLE s in), so the change from the last segment does not count.
	if _st < PELVIS_SETTLE:
		_pose_stats[_seg] = st
		_posture_legs(b, st)
		return
	st["sway"] = _span(st["sway"], b.fp.x * lead.sc)
	var hj: Array[Vector3] = []
	for side in 2:
		b.fk(CharData.THIGH_R if side else CharData.THIGH_L)
		hj.append(b.fp)
	var across := hj[0] - hj[1]
	st["obl"] = _span(st["obl"], rad_to_deg(atan2(across.y, Vector2(across.x, across.z).length())))
	st["rot"] = _span(st["rot"], rad_to_deg(atan2(across.z, across.x)))
	_gait(b, st, rad_to_deg(atan2(across.z, across.x)))
	_posture_legs(b, st)
	_pose_stats[_seg] = st

func _posture_legs(b: CharRig, st: Dictionary) -> void:
	var ank: Array[Vector3] = []
	for side in 2:
		b.fk(CharData.THIGH_R if side else CharData.THIGH_L)
		var h := b.fp
		b.fk(CharData.SHIN_R if side else CharData.SHIN_L)
		var k := b.fp
		b.fk(CharData.FOOT_R if side else CharData.FOOT_L)
		ank.append(b.fp)
		if lead.is_foot_planted(side):
			st["knee"] = float(st["knee"]) + rad_to_deg(PI - (h - k).angle_to(b.fp - k))
			st["kn"] = int(st["kn"]) + 1
	st["sep"] = float(st["sep"]) + Vector2(ank[0].x - ank[1].x, ank[0].z - ank[1].z).length()
	b.fk(CharData.SPINE3)
	var up := b.fq * Vector3(0, 1, 0)
	st["bank"] = maxf(float(st["bank"]), absf(rad_to_deg(atan2(up.x, up.y))))

const PELVIS_SETTLE := 1.5   # s

# The walk, as a gait lab measures it (character frame, after PELVIS_SETTLE): the knees' bend (its peak is the swing),
# each thigh's and upper arm's arc front to back, the elbows' bend, the shoulders' turn against the pelvis, the hips'
# and the head's rise and fall, and the steps (feet put down) per minute and their length.
func _gait(b: CharRig, st: Dictionary, pelvis_yaw: float) -> void:
	for side in 2:
		var ids: Array = [CharData.THIGH_L, CharData.SHIN_L, CharData.FOOT_L, CharData.UPPERARM_L, CharData.FOREARM_L, CharData.HAND_L] if side == 0 \
			else [CharData.THIGH_R, CharData.SHIN_R, CharData.FOOT_R, CharData.UPPERARM_R, CharData.FOREARM_R, CharData.HAND_R]
		var p: Array[Vector3] = []
		for i in ids:
			b.fk(i)
			p.append(b.fp)
		var knee := rad_to_deg(PI - (p[0] - p[1]).angle_to(p[2] - p[1]))
		var elbow := rad_to_deg(PI - (p[3] - p[4]).angle_to(p[5] - p[4]))
		var thigh := rad_to_deg(atan2((p[1] - p[0]).z, -(p[1] - p[0]).y))
		var arm := rad_to_deg(atan2((p[4] - p[3]).z, -(p[4] - p[3]).y))
		var k := str(side)
		st["knee" + k] = _span(st.get("knee" + k, Vector2(INF, -INF)), knee)
		st["elb" + k] = _span(st.get("elb" + k, Vector2(INF, -INF)), elbow)
		st["thigh" + k] = _span(st.get("thigh" + k, Vector2(INF, -INF)), thigh)
		st["arm" + k] = _span(st.get("arm" + k, Vector2(INF, -INF)), arm)
		var down := lead.is_foot_planted(side)
		if down and not st.get("was" + k, true):
			st["steps"] = int(st.get("steps", 0)) + 1
		st["was" + k] = down
	b.fk(CharData.UPPERARM_L)
	var sl := b.fp
	b.fk(CharData.UPPERARM_R)
	var sh := sl - b.fp
	st["chest"] = _span(st.get("chest", Vector2(INF, -INF)), wrapf(rad_to_deg(atan2(sh.z, sh.x)) - pelvis_yaw, -180.0, 180.0))
	b.fk(CharData.HIPS)
	st["bob"] = _span(st.get("bob", Vector2(INF, -INF)), b.fp.y * lead.sc)
	b.fk(CharData.HEAD)
	st["hbob"] = _span(st.get("hbob", Vector2(INF, -INF)), b.fp.y * lead.sc)
	var here := Vector2(lead.position.x, lead.position.z)
	if st.has("at"):
		st["dist"] = float(st.get("dist", 0.0)) + here.distance_to(st["at"])
		st["time"] = float(st.get("time", 0.0)) + get_process_delta_time()
	st["at"] = here

static func _pp(st: Dictionary, key: String) -> float:
	var a: Vector2 = st.get(key + "0", Vector2.ZERO)
	var c: Vector2 = st.get(key + "1", Vector2.ZERO)
	return 0.5 * ((a.y - a.x) + (c.y - c.x))

static func _mx(st: Dictionary, key: String) -> float:
	return 0.5 * ((st.get(key + "0", Vector2.ZERO) as Vector2).y + (st.get(key + "1", Vector2.ZERO) as Vector2).y)

static func _span(r: Vector2, v: float) -> Vector2:
	return Vector2(minf(r.x, v), maxf(r.y, v))

func _posture_report() -> void:
	print("POSTURE (per segment: planted knee bend deg mean, hips height m mean, ankle spacing m mean, chest bank deg max;")
	print("         pelvis side-to-side travel m, list deg and turn deg, each peak to peak)")
	for s in _pose_stats:
		var st: Dictionary = _pose_stats[s]
		var n := maxf(1.0, float(st["n"]))
		var kn := int(st["kn"])
		var sw: Vector2 = st["sway"]
		var ob: Vector2 = st["obl"]
		var ro: Vector2 = st["rot"]
		var pel := ("sway %.3f  list %4.1f  turn %4.1f" % [sw.y - sw.x, ob.y - ob.x, ro.y - ro.x]) if sw.x < INF else "(too short for the pelvis)"
		print("  %-14s knee %s  hips %.3f  ankles %.3f  bank %4.1f  %s" % [s, ("%5.1f" % (float(st["knee"]) / kn)) if kn > 0 else "    -", float(st["hips"]) / n, float(st["sep"]) / n, float(st["bank"]), pel])
	# real walking at ~1.4 m/s (Perry & Burnfield 2010; Murray 1967 for the arms; Stokes 1989 for the shoulders' turn)
	print("GAIT (peak to peak unless noted; real walking ~1.4 m/s: knee peak 60, thigh arc 40-45, arm arc 30-40,")
	print("      elbow 15-45 (min-max), shoulders against pelvis 10-15, hips rise 4-5 cm, 105-120 steps/min of ~0.7 m)")
	for s in _pose_stats:
		var st: Dictionary = _pose_stats[s]
		if not st.has("bob") or float(st.get("time", 0.0)) < 1.0:
			continue
		var t := float(st["time"])
		var spm := 60.0 * float(st.get("steps", 0)) / t
		var e0: Vector2 = st.get("elb0", Vector2.ZERO)
		var ch: Vector2 = st["chest"]
		var bo: Vector2 = st["bob"]
		var hb: Vector2 = st["hbob"]
		print("  %-14s %.2f m/s  knee peak %4.1f  thigh %4.1f  arm %4.1f  elbow %4.1f-%4.1f  shoulders %4.1f  hips %4.1f cm  head %4.1f cm  %5.1f steps/min  %s" % [
			s, float(st["dist"]) / t, _mx(st, "knee"), _pp(st, "thigh"), _pp(st, "arm"), e0.x, e0.y, ch.y - ch.x,
			(bo.y - bo.x) * 100.0, (hb.y - hb.x) * 100.0, spm, ("%.2f m" % (float(st["dist"]) / t / (spm / 60.0))) if spm > 0.0 else "-"])

# ---- the bot -------------------------------------------------------------------------------------------------
var _script: Array = []
var _si: int = -1
var _st: float = 0.0
var _shot_pending: String = ""
var _shot_frames: int = 0

func _bot_start() -> void:
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path("res://" + shots_dir))
	# each step: name, seconds, then the commands: top (speed), head (heading), aim, cam, shot (a picture at the end), do (a callable key)
	var H0 := PI / 2.0
	_script = [
		{"n": "idle", "d": 3.0, "cam": "front", "shot": "01_idle"},
		{"n": "walk", "d": 5.0, "top": 1.5, "head": H0, "cam": "side", "shot": "02_walk"},
		{"n": "stop_walk", "d": 2.0, "top": 0.0},
		{"n": "jog", "d": 5.0, "top": 3.4, "head": H0, "cam": "side", "shot": "03_jog"},
		{"n": "run", "d": 5.0, "top": 5.0, "head": H0, "cam": "follow", "shot": "04_run"},
		{"n": "turn_run", "d": 0.75, "top": 5.0, "head": 0.0, "cam": "follow", "shot": "04b_run_turn"},
		{"n": "turn_run", "d": 1.25},
		{"n": "turn_run_b", "d": 2.5, "top": 5.0, "head": H0},
		{"n": "sprint", "d": 5.0, "top": 6.4, "head": H0, "cam": "high", "shot": "05_sprint"},
		{"n": "stop_run", "d": 2.5, "top": 0.0, "cam": "front"},
		{"n": "walk2", "d": 3.0, "top": 1.5, "head": H0, "cam": "follow"},
		{"n": "turn90_walk", "d": 3.0, "top": 1.5, "head": 0.0},
		{"n": "turn90_walk_b", "d": 3.0, "top": 1.5, "head": -H0},
		{"n": "stop2", "d": 1.5, "top": 0.0},
		{"n": "turn_standing", "d": 2.5, "head": H0 + 0.0, "face": true},
		{"n": "turn180", "d": 2.5, "head": -H0, "face": true, "cam": "front"},
		{"n": "aim_idle", "d": 2.5, "aim": true, "yaw": -H0, "cam": "side", "shot": "06_aim"},
		{"n": "shoot", "d": 2.4, "aim": true, "yaw": -H0, "fire": true, "cam": "side", "shot": "07_shoot"},
		{"n": "strafe", "d": 5.0, "aim": true, "yaw": 0.0, "top": 1.3, "head": H0, "cam": "follow", "shot": "08_strafe"},
		{"n": "strafe_back", "d": 4.0, "aim": true, "yaw": 0.0, "top": 1.3, "head": -H0},
		{"n": "aim_stop", "d": 1.5, "aim": true, "yaw": 0.0, "top": 0.0},
		{"n": "shotgun", "d": 2.5, "aim": true, "yaw": 0.0, "weapon": "shotgun", "fire": true, "cam": "side", "shot": "09_shotgun"},
		{"n": "rifle", "d": 2.0, "aim": true, "yaw": 0.0, "weapon": "rifle", "cam": "side"},
		{"n": "punch", "d": 3.0, "aim": true, "yaw": 0.0, "weapon": "fists", "punch": true, "cam": "side", "shot": "10_punch"},
		{"n": "throw", "d": 2.5, "aim": false, "weapon": "grenade", "throw": true, "cam": "side", "shot": "11_throw"},
		{"n": "jump", "d": 2.0, "weapon": "pistol", "jump": true, "cam": "side", "shot": "12_jump"},
		{"n": "run_jump", "d": 3.0, "top": 5.0, "head": H0, "jump": true, "cam": "side"},
		{"n": "stop3", "d": 2.0, "top": 0.0, "cam": "front"},
		{"n": "sit", "d": 3.0, "pose": "sit", "cam": "side", "shot": "13_sit"},
		{"n": "stand_up", "d": 2.0, "pose": ""},
		{"n": "hands_up", "d": 2.5, "handsup": true, "cam": "front", "shot": "14_hands_up"},
		{"n": "driving", "d": 2.5, "state": "driving", "cam": "side", "shot": "15_driving"},
		{"n": "exit_car", "d": 2.0, "state": "normal", "exitcar": true},
		{"n": "dead", "d": 3.5, "die": true, "cam": "high", "shot": "16_dead"},
		{"n": "get_up", "d": 2.0, "state": "normal", "cam": "front"},
		{"n": "jacket", "d": 2.0, "jacket": true, "cam": "close", "shot": "17_jacket_closeup"},
	]
	_si = -1
	cam_mode = "front"
	_next_step()

func _next_step() -> void:
	_si += 1
	_st = 0.0
	if _si >= _script.size():
		_bot_finish()
		return
	var s: Dictionary = _script[_si]
	_seg = String(s["n"]).trim_suffix("_b")
	if s.has("top"):
		b_top = float(s["top"])
		b_moving = b_top > 0.0
	if s.has("head"):
		b_want_heading = float(s["head"])
		if s.get("face", false):
			# a standing turn: the way he faces is asked for with the heading; he is not moving
			b_moving = false
			b_move_heading = float(s["head"])
	if s.has("aim"):
		b_aim = bool(s["aim"])
	if s.has("yaw"):
		b_yaw = float(s["yaw"])
	if s.has("cam"):
		cam_mode = String(s["cam"])
	if s.has("weapon"):
		lead.set_weapon(String(s["weapon"]))
	if s.has("pose"):
		lead.pose = String(s["pose"])
		lead.seat_h = 0.52
	if s.has("handsup"):
		lead.play("hands_up")
	if s.has("state"):
		lead.set_state(String(s["state"]))
		if s.get("exitcar", false):
			lead.play("exit_car")
	if s.has("die"):
		lead.play("die")
	if s.has("jacket"):
		lead.set_jacket(true)
	if s.has("jump"):
		_jump_cmd = true
	if s.get("throw", false):
		lead.play("throw")
	if s.has("top") and float(s["top"]) == 0.0:
		pass
	if not s.has("aim") and s["n"] != "handsup":
		pass
	if _seg == "get_up" or _seg == "walk2":
		lead.play("hands_down")

func _bot_frame(dt: float) -> void:
	if _si < 0 or _si >= _script.size():
		return
	var s: Dictionary = _script[_si]
	_st += dt
	if s.get("fire", false) and fmod(_st, 0.55) < dt:
		lead.play("shoot")
	if s.get("punch", false) and fmod(_st, 0.6) < dt:
		lead.play("punch")
	if s.get("throw", false) and _st < dt * 1.5:
		lead.play("throw")
	if s.get("jump", false) and _st > 1.0 and not s.get("jumped2", false) and b_speed > 3.0:
		pass
	if _shot_pending == "" and s.has("shot") and _st >= float(s["d"]) - 0.35 and not s.get("shot_done", false):
		s["shot_done"] = true
		_shot_pending = String(s["shot"])
		_shot_frames = 2
	if _shot_pending != "":
		_shot_frames -= 1
		if _shot_frames <= 0:
			_save_shot(_shot_pending)
			_shot_pending = ""
	if _st >= float(s["d"]):
		_next_step()

func _save_shot(n: String) -> void:
	var img := get_viewport().get_texture().get_image()
	var path := "res://%s/char_%s.png" % [shots_dir, n]
	img.save_png(ProjectSettings.globalize_path(path))
	_shots_taken.append(path)
	print("[shot] ", path)

func _bot_finish() -> void:
	_foot_report()
	_posture_report()
	var mo := lead.anim.mo_ms / maxf(1.0, lead.anim.mo_n)
	print("mocap pose cost: %.3f ms / frame (%d frames)" % [mo, lead.anim.mo_n])
	print("BOT DONE: %d shots" % _shots_taken.size())
	get_tree().quit()

# ---- lineup -------------------------------------------------------------------------------------------------
func _lineup() -> void:
	# the lead and the cop in front, a row of variants behind, one close picture of each of the first few
	lead.position = Vector3(-1.2, 0, 0)
	b_pos = lead.position
	lead.heading = 0.0
	b_move_heading = 0.0
	b_want_heading = 0.0
	cop.position = Vector3(1.2, 0, 0)
	cop.heading = 0.0
	for c in get_children():
		if c is GameCharacter and c != lead and c != cop:
			c.queue_free()
	var vs := [0, 3, 5, 9, 12, 20, 33, 47]
	for i in vs.size():
		var p := GameCharacter.new("ped", vs[i])
		add_child(p)
		p.position = Vector3(-7.0 + i * 2.0, 0, -4.0)
		p.heading = 0.0
	cam.global_position = Vector3(0, 1.7, 6.0)
	cam.look_at(Vector3(0, 1.0, -1.0), Vector3.UP)
	cam_mode = "none"
	if bot:
		await get_tree().create_timer(2.0).timeout
		_save_shot("lineup")
		get_tree().quit()

# ---- the crowd stress test ------------------------------------------------------------------------------------
var _crowd_t: float = 0.0
var _crowd_frames: int = 0
var _crowd_target: int = 600
var _ft: Array[float] = []
var _warm: int = 90
var _cam_path_z: float = 160.0

func _build_crowd_test() -> void:
	DisplayServer.window_set_vsync_mode(DisplayServer.VSYNC_DISABLED)
	Engine.max_fps = 0
	_build_env()
	var P: Dictionary = level["playable"]
	var ground := PlaneMesh.new()
	ground.size = Vector2(4000, 1200)
	var gm := StandardMaterial3D.new()
	gm.albedo_color = Color(0.2, 0.2, 0.22)
	gm.roughness = 0.9
	add_child(_mi(ground, gm, Vector3(-700, 0, 0), false))
	collision = CollisionWorld.new()
	collision.configure_ground_from_level(level)
	if not args.has("nocol"):
		collision.load_json("res://data/collision.json")
	var sigs := Signals.new()
	sigs.setup(level)
	var count := int(args.get("crowd", "500"))
	_crowd_target = int(args.get("frames", "600"))
	peds = Peds.new()
	peds.name = "Peds"
	add_child(peds)
	peds.setup_with({"level": level, "collision": collision, "signals": sigs, "camera": cam, "count": count, "seed": 11})
	peds.tod_name = tod.current
	_signals = sigs
	for k in peds.peds.size():
		var p := peds.peds[k]
		if args.has("mocap"):
			pass
	hud_setup()
	print("[crowd] %d peds spawned (asked %d); far-crowd variants bake lazily" % [peds.peds.size(), count])
	# bake everything the layout uses up front, like a loading screen would
	if not args.has("nobake"):
		var t0 := Time.get_ticks_msec()
		var used: Dictionary = {}
		for p in peds.peds:
			used[p.variant] = true
		peds.crowd.bake_all(used.keys())
		print("[crowd] baked %d variants in %d ms (%d tris per pose avg)" % [used.size(), Time.get_ticks_msec() - t0, int(peds.crowd.stats()["tris"] / maxf(1.0, float(peds.peds.size())))])
	cam.global_position = Vector3(0, 5.0, _cam_path_z)
	cam.look_at(Vector3(0, 1.5, _cam_path_z - 30.0), Vector3.UP)

var _signals: Signals

func _crowd_frame(dt: float) -> void:
	_crowd_t += dt
	_signals.update(dt)
	# the camera walks up 7th Ave through the middle of the crowd, at 5 m/s, a little above the street
	_cam_path_z -= 5.0 * dt
	if _cam_path_z < -280.0:
		_cam_path_z = 160.0
	cam.global_position = Vector3(2.0 + 3.0 * sin(_crowd_t * 0.2), 2.6, _cam_path_z)
	cam.look_at(Vector3(0, 1.5, _cam_path_z - 25.0), Vector3.UP)
	var t0 := Time.get_ticks_usec()
	peds.update(dt)
	var ms := (Time.get_ticks_usec() - t0) / 1000.0
	GameCharacter.update_fill_for(tod.current, cam.global_position)
	_crowd_frames += 1
	if _crowd_frames > _warm:
		_ft.append(dt * 1000.0)
		if _crowd_frames == _warm + 1 or _crowd_frames % 120 == 0:
			var s := peds.stats()
			print("[crowd] frame %d  fps %d  peds.update %.2f ms (sim %.2f lod %.2f)  near %d far %d  far tris %d" % [_crowd_frames, Engine.get_frames_per_second(), ms, s["sim_ms"], s["lod_ms"], s["near"], s["far"], s["far_tris"]])
	if _hud != null:
		_hud.text = "fps %d  near %d far %d  %.1f ms" % [Engine.get_frames_per_second(), peds.near_count, peds.far_count, ms]
	if _crowd_frames == _warm + 200 and bot:
		_save_shot("crowd_street")
	if _crowd_frames >= _warm + _crowd_target:
		var sum := 0.0
		var worst := 0.0
		for f in _ft:
			sum += f
			worst = maxf(worst, f)
		_ft.sort()
		var s2 := peds.stats()
		print("CROWD RESULT: %d peds, avg frame %.2f ms = %.1f fps, p99 %.2f ms, worst %.2f ms; last near %d far %d" % [peds.peds.size(), sum / _ft.size(), 1000.0 * _ft.size() / sum, _ft[int(_ft.size() * 0.99)], worst, s2["near"], s2["far"]])
		get_tree().quit()
