class_name Player
extends Node3D
## Port of src/game/player.js (+ the parts of doors.js that matter without a character animation): on-foot movement,
## sprint, jump, third / first person / aiming camera, the chase camera while driving, getting in and out of cars.
## Weapons belong to another phase: firing, reloading and weapon slots are only reported through signals.
##
## Usage (the owner scene orchestrates the frame, as src/main.js does):
##   player.begin_frame(dt)    read input
##   player.update(dt)         movement / car controls
##   vehicle_sys.update(dt)    car physics
##   player.update_camera(dt)  place the Camera3D
##   player.end_frame()
## The character is any node with the interface of PlaceholderCharacter (set_state, play, heading, head_pos, set_motion).

signal prompt_changed(text: String)
## weapons phase: fire pressed / held while live, reload pressed, slot chosen (1..8)
signal shoot(fired: bool, held: bool, aiming: bool)
signal reload_pressed
signal slot_selected(slot: int)
signal entered_vehicle(v: Vehicle)
signal exited_vehicle(v: Vehicle)
signal footstep(pos: Vector3, run: bool)
signal jumped(pos: Vector3)
signal landed(pos: Vector3, impact: float)
signal downed

# The paces, the way his speed and line of travel change and the jump's numbers are Locomotion's (taken from the
# motion-capture clips he is animated with).
const PACE_WALK := Locomotion.PACE_WALK
const PACE_JOG := Locomotion.PACE_JOG
const PACE_SPRINT := Locomotion.PACE_SPRINT
const PACE_AIM := Locomotion.PACE_AIM
const JUMP_STEP := Locomotion.JUMP_STEP
const JUMP_COOL := Locomotion.JUMP_COOL
const HEAD_GAP := 0.5
## seconds the get-in hand-over takes for a character without the door sequence's pose (PlaceholderCharacter)
const XFER_TIME := 0.75
# Getting in and out through the driver's door: a compact form of src/game/doors.js (no walk round to the passenger's
# door, no hand on the handle). Seconds from the key, DESIGN, set against Vehicle.DOOR_MOTIONS: "enter" has the door open
# by 0.45 s and shuts it 1.6..2.0 s, "exit" has it open by 0.4 s and shuts it 1.3..1.7 s.
#   in:  to the door while it opens; the near leg over the sill into the footwell (door..leg1); down into the seat, ducking
#        under the roof (leg1..sit); the other leg in after him (..leg2); he drives from `end`, the door shuts behind him.
#   out: the door opens (..open); the leg by the door out to the ground (open..leg1); up out of the seat over it
#        (leg1..stand); the other leg out beside it (..leg2); he walks from `end`.
const DOOR_IN := {"door": 0.45, "leg1": 0.85, "sit": 1.25, "leg2": 1.4, "end": 1.55}
const DOOR_OUT := {"open": 0.3, "leg1": 0.7, "stand": 1.2, "leg2": 1.4, "end": 1.55}
const DOOR_TURN := 0.3        # rad he is turned toward the seat as he steps in, away from it as he steps out
const DOOR_DUCK := 0.4        # the bend of the trunk (GameCharacter.bend) passing under the roof
const FOOTWELL := Vector3(0.12, 0.24, 0.6)   # m a seated ankle is from the seat's middle: to its side, above the car's origin (doors.js: floor 0.15 + ankle 0.09), ahead
const SILL_LIFT := 0.3        # m a foot is lifted on its way over the sill
const STANCE_HALF := 0.105    # m each ankle stands from his middle (doors.js)
const ANKLE_Y := 0.085        # m of a standing ankle above the ground (the rig's)

# ---- wiring ----------------------------------------------------------------------------------------
var sys: VehicleSys
var collision: CollisionWorld
var input: GameInput
var camera: Camera3D
var character: Node3D
var cam_col: CamCollision
var chase: ChaseCam = ChaseCam.new()
## walkable area (G.level.playable); the full plane unless set
var playable: Rect2 = Rect2(-100000, -100000, 200000, 200000)

# ---- state (the JS `p`) -----------------------------------------------------------------------------
var pos: Vector3 = Vector3.ZERO
var yaw: float = 0.0
var pitch: float = -0.1
var health: float = 100.0
var alive: bool = true
var enabled: bool = true
var mode: String = "foot"   # "foot" | "car"
var vehicle: Vehicle = null
var last_car: Vehicle = null
var aiming: bool = false
var fp: bool = false
var foot: Locomotion.Foot = Locomotion.Foot.new()   # his speed and line of travel (Locomotion steps them)
var speed: float:
	get:
		return foot.speed
	set(v):
		foot.speed = v
var move_heading: float:
	get:
		return foot.move_heading
	set(v):
		foot.move_heading = v
var jog: bool = false
var shift_t: float = 0.0
var step_acc: float = 0.0
var orbit: float = 0.0
var orbit_idle: float = 9.0
var steer_s: float = 0.0
var auto_stop: bool = false
var xfer: Dictionary = {}   # {v, t, dur, from: Vector3, enter: bool}; empty when none
var xfer_cool: float = 0.0
var near_car: Vehicle = null
var car_shake: float = 0.0
var time: float = 0.0
var prompt: String = ""
## weapons phase: the sniper scope. Weapons sets scope_fov (degrees, 0 = off) while scoped: the camera goes first
## person at that field of view and the look speed drops to a fifth (src/game/player.js W.scoped).
var scope_fov: float = 0.0
## settings: multiplier on the look speed (the pause menu's mouse sensitivity)
var sens_scale: float = 1.0

var _jump := {"phase": "", "kind": "stand", "t": 0.0, "dur": 0.0, "u": 0.0, "vy": 0.0, "vy0": 0.0, "vx": 0.0, "vz": 0.0, "run": 0.0, "fall": false, "impact": 0.0, "cool": 0.0, "drop": 0.0, "gy": 0.0, "want": NAN}

# camera state
var _cam_mode: String = ""
var _cam_has: bool = false
var _cam_p: Vector3 = Vector3.ZERO
var _cam_q: Quaternion = Quaternion.IDENTITY
var _cam_ease: float = 0.0
var _fov: float = 55.0
# On foot, framed as GTA V's default (medium) follow camera: its settings (cameras.ymt, DEFAULT_FOLLOW_PED_CAMERA, as
# shipped) put the pivot at 0.85 of the character's height and 0.4 m to his right, and draw the camera back until he
# fills ~0.61 of the screen's height with his feet at its bottom edge, checked against gameplay video (0.58 standing,
# centred at 0.44 of the width). At our 58 degree (vertical) field of view that is 1.75 / (2 x 0.61 x tan 29) = 2.59 m
# back for a 1.75 m lead. (It was 4.0 m behind a pivot at 1.72 m: he filled 0.40 of the screen, GTA V's far view.)
const FOLLOW_DIST := 2.6
const FOLLOW_SIDE := 0.4
const FOLLOW_UP := 1.49
var _cam_dist: float = FOLLOW_DIST
var _cam_side: float = FOLLOW_SIDE
var _cam_up: float = FOLLOW_UP
var _cam_y: float = NAN
var _cam_pull: float = NAN
var _car_pull: float = NAN
var _car_off: Vector3 = Vector3.ZERO
var _car_off_set: bool = false
var _boom_yo: float = 0.0
var _boom_po: float = 0.0
var _fp_dip: float = 0.0
var _f: Vector3 = Vector3.FORWARD
var _right: Vector3 = Vector3.RIGHT

func _init() -> void:
	name = "Player"

## Create the player's pieces. cam may be an existing Camera3D (kept as the current one) or null to create one.
func setup(p_sys: VehicleSys, p_character: Node3D = null, p_camera: Camera3D = null) -> void:
	sys = p_sys
	collision = sys.collision
	input = GameInput.new()
	cam_col = CamCollision.new(collision)
	# the lead (GameCharacter) when the character data is exported, else the capsule stand-in
	character = p_character if p_character != null else (GameCharacter.new("player") if FileAccess.file_exists("res://data/characters/rig.json") else PlaceholderCharacter.new())
	add_child(character)
	if character is GameCharacter:
		character.foot_support = support_y
	camera = p_camera if p_camera != null else Camera3D.new()
	if camera.get_parent() == null:
		add_child(camera)
		camera.current = true
	sys.camera_shake.connect(_on_camera_shake)
	sys.vehicle_hit.connect(_on_vehicle_hit)

func spawn_at(x: float, z: float, heading: float) -> void:
	pos = Vector3(x, collision.ground_height(x, z), z)
	yaw = heading
	move_heading = heading
	character.heading = heading
	character.position = pos
	speed = 0.0
	if character is GameCharacter:
		character.body_yaw = heading
		character.rotation.y = heading
		character.anim.mo = null
		character.anim.spd_s = 0.0
		character.anim.dir_a = 0.0
	snap_camera()

func _input(event: InputEvent) -> void:
	if input != null:
		input.feed(event)

func begin_frame(dt: float) -> void:
	input.begin_frame(dt)

func end_frame() -> void:
	input.end_frame()

# ---- helpers -----------------------------------------------------------------------------------------
static func _damp(a: float, b: float, lambda: float, dt: float) -> float:
	return lerpf(a, b, 1.0 - exp(-lambda * dt))

static func _sstep(a: float, b: float, x: float) -> float:
	var t := clampf((x - a) / (b - a), 0.0, 1.0)
	return t * t * (3.0 - 2.0 * t)

static func _angle_delta(a: float, b: float) -> float:
	return wrapf(b - a, -PI, PI)

static func _view_dir(y: float, p: float) -> Vector3:
	var c := cos(p)
	return Vector3(sin(y) * c, sin(p), cos(y) * c)

func _push_out_of_vehicles() -> void:
	for v in sys.vehicles:
		var fx := sin(v.heading)
		var fz := cos(v.heading)
		var half: float = float(v.dims.length) / 2.0 - 0.7
		for off in [half, 0.0, -half]:
			var cx: float = v.pos.x + fx * off
			var cz: float = v.pos.z + fz * off
			var dx := pos.x - cx
			var dz := pos.z - cz
			var d := sqrt(dx * dx + dz * dz)
			var rr: float = float(v.dims.width) / 2.0 + 0.34
			if d < rr and d > 1e-4:
				pos.x += (dx / d) * (rr - d)
				pos.z += (dz / d) * (rr - d)

func _nearest_enterable() -> Vehicle:
	var best: Vehicle = null
	var bd := 3.4
	for v in sys.vehicles:
		if v.is_police or absf(v.speed) > 2.5:
			continue
		var d := Vector2(v.pos.x - pos.x, v.pos.z - pos.z).length()
		if d < bd:
			bd = d
			best = v
	return best

## The highest thing he could be standing on at (x, z): the ground, or the top of a low solid under his feet that is no
## higher than `reach` (so a wall beside him is never a floor). Moving things and buildings are not floors.
func support_y(x: float, z: float, reach: float) -> float:
	var top := collision.ground_height(x, z)
	var r := 0.14
	for b in collision.near(x, z, 1.0):
		if b.is_box:
			if b.y1 > reach or b.y1 <= top or b.tag == "vehicle" or b.tag == "building":
				continue
			if x > b.minx - r and x < b.maxx + r and z > b.minz - r and z < b.maxz + r:
				top = b.y1
		else:
			if b.y1 > reach or b.y1 <= top or b.r < 0.25:
				continue
			var dx := x - b.x
			var dz := z - b.z
			if dx * dx + dz * dz < (b.r + r * 0.5) * (b.r + r * 0.5):
				top = b.y1
	return top

func _clamp_playable() -> void:
	pos.x = clampf(pos.x, playable.position.x, playable.end.x)
	pos.z = clampf(pos.z, playable.position.y, playable.end.y)

# ---- enter / exit ------------------------------------------------------------------------------------
## Straight into the driver's seat (staged shots and tests call it directly).
func enter_vehicle(v: Vehicle, via_door: bool = false) -> void:
	mode = "car"
	vehicle = v
	last_car = v
	v.parked = false
	v.driver = self
	aiming = false
	character.visible = true
	character.set_state("driving")
	if not via_door:
		character.play("enter_car")
	v.lights({"head": true})
	yaw = v.heading
	orbit = 0.0
	xfer = {}
	entered_vehicle.emit(v)

## Out of the car at once, standing by the driver's door (via_door: the door sequence has already stood him there).
func exit_vehicle(via_door: bool = false) -> void:
	var v := vehicle
	if v == null:
		return
	var d := v.door_pos("L")
	v.controls.throttle = 0.0
	v.controls.steer = 0.0
	v.controls.brake = 1.0
	v.controls.handbrake = true
	v.driver = null
	pos = Vector3(d.x, collision.ground_height(d.x, d.z), d.z)
	var res := collision.resolve_circle(Vector2(pos.x, pos.z), 0.35)
	pos.x = res.pos.x
	pos.z = res.pos.y
	mode = "foot"
	vehicle = null
	character.set_state("hidden" if fp else "normal")
	if not via_door:
		character.play("exit_car")
	yaw = v.heading
	move_heading = v.heading
	speed = 0.0
	xfer = {}
	exited_vehicle.emit(v)

func _start_enter(v: Vehicle) -> void:
	xfer = {"v": v, "t": 0.0, "dur": XFER_TIME, "from": pos, "h0": character.heading, "enter": true}
	v.parked = false
	v.controls.handbrake = true
	if character is GameCharacter:
		v.play_door("L", "enter")
	xfer_cool = time + 0.4

# F in a stopped car: out through the door, or at once for a character without the door sequence's pose
func _leave_car(v: Vehicle) -> void:
	if character is GameCharacter:
		_start_exit(v)
	else:
		exit_vehicle()

func _start_exit(v: Vehicle) -> void:
	xfer = {"v": v, "t": 0.0, "from": pos, "h0": v.heading, "enter": false}
	v.controls.throttle = 0.0
	v.controls.steer = 0.0
	v.controls.brake = 1.0
	v.controls.handbrake = true
	v.play_door("L", "exit")
	xfer_cool = time + 0.4

func _update_xfer(dt: float) -> void:
	var x := xfer
	x.t += dt
	var v: Vehicle = x.v
	var seat := v.seat_pos()
	var sl := v.seat_local()
	var seat_p := Vector3(seat.x, v.pos.y + (sl.y - 1.17), seat.z)
	if not (character is GameCharacter):
		pos = (x.from as Vector3).lerp(seat_p, _sstep(0.0, 1.0, x.t / x.dur))
		character.heading += _angle_delta(character.heading, v.heading) * minf(1.0, dt * 8.0)
		if x.t >= x.dur:
			enter_vehicle(v, true)
			xfer_cool = time + 0.4
		return
	var ch := character as GameCharacter
	var t: float = x.t
	var entering: bool = x.enter
	var K: Dictionary = DOOR_IN if entering else DOOR_OUT
	var door := v.door_pos("L")
	var door_p := Vector3(door.x, collision.ground_height(door.x, door.z), door.z)
	var turn := clampf(_angle_delta(v.heading, atan2(seat.x - door.x, seat.z - door.z)), -DOOR_TURN, DOOR_TURN)
	var p := door_p
	var h := v.heading
	var seated := 0.0   # how far into the seat he is
	var bend := 0.0
	var k_door := 0.0   # each foot's way from the ground to the footwell, 0..1: the one by the door, the one by the car
	var k_car := 0.0
	var feet_w := 0.0
	if entering:
		var a := _sstep(0.0, K.door, t)
		var u := _sstep(K.leg1 - 0.15, K.sit, t)
		p = (x.from as Vector3).lerp(door_p, a).lerp(seat_p, u)
		h = float(x.h0) + _angle_delta(float(x.h0), v.heading + turn) * a
		h += _angle_delta(h, v.heading) * u
		seated = _sstep(K.leg1, K.sit, t)
		bend = DOOR_DUCK * (0.35 * _sstep(K.door, K.leg1, t) + 0.65 * sin(PI * clampf((t - K.leg1) / (K.sit - K.leg1), 0.0, 1.0))) * (1.0 - _sstep(K.sit, K.leg2, t))
		k_car = clampf((t - K.door) / (K.leg1 - K.door), 0.0, 1.0)
		k_door = clampf((t - (K.sit - 0.15)) / (K.leg2 - (K.sit - 0.15)), 0.0, 1.0)
		feet_w = _sstep(K.door - 0.15, K.door, t) * (1.0 - _sstep(K.leg2, K.end, t))
	else:
		var u := _sstep(K.leg1 - 0.1, K.stand, t)
		p = seat_p.lerp(door_p, u)
		h = v.heading - turn * _sstep(K.open, K.leg1, t) * (1.0 - _sstep(K.stand, K.end, t))
		seated = 1.0 - u
		bend = DOOR_DUCK * sin(PI * clampf((t - K.leg1 + 0.1) / (K.stand - K.leg1 + 0.1), 0.0, 1.0))
		k_door = 1.0 - clampf((t - K.open) / (K.leg1 - K.open), 0.0, 1.0)
		k_car = 1.0 - clampf((t - (K.stand - 0.2)) / (K.leg2 - (K.stand - 0.2)), 0.0, 1.0)
		feet_w = _sstep(0.0, 0.15, t) * (1.0 - _sstep(K.leg2, K.end, t))
	# the legs step to his real speed over the ground until the feet are sent to their places
	var vel := (p - pos) / maxf(dt, 1e-4)
	var walk := 1.0 - feet_w
	pos = p
	speed = 0.0
	move_heading = h
	ch.heading = h
	ch.set_motion({"speed": clampf(vel.x * sin(h) + vel.z * cos(h), -3.0, 3.0) * walk, "strafe": clampf(vel.x * cos(h) - vel.z * sin(h), -3.0, 3.0) * walk, "aiming": false, "pitch": 0.0})
	ch.seat_t = seated
	ch.bend = bend
	# each ankle: on the ground either side of where he stands at the door, or on the footwell floor, over the sill between
	var hs := v.heading + (turn if entering else 0.0)
	var feet := {}
	for side in 2:
		var sg := -1.0 if side else 1.0   # (left, right; the driver's door is on the left: his left foot is the one by the door)
		var k := k_car if side else k_door
		var e := _sstep(0.0, 1.0, k)
		var ground := door_p + Vector3(cos(hs), 0.0, -sin(hs)) * (STANCE_HALF * sg) + Vector3(0.0, ANKLE_Y, 0.0)
		var well := v.to_world(sl.x + sg * FOOTWELL.x, FOOTWELL.y, sl.z + FOOTWELL.z)
		var at := ground.lerp(well, e)
		at.y += SILL_LIFT * sin(PI * e)
		var knee_up := _sstep(0.0, 0.3, k)   # (the knee goes up over a sill and seated, not forward)
		feet["R" if side else "L"] = {"w": feet_w, "x": at.x, "y": at.y, "z": at.z, "wyaw": hs + _angle_delta(hs, v.heading) * e, "p": 0.0,
			"up": 2.5 * knee_up, "out": lerpf(0.25, 0.1, knee_up)}
	ch.feet_t = feet
	if t >= float(K.end):
		ch.feet_t = null
		ch.bend = 0.0
		ch.seat_t = -1.0
		if entering:
			enter_vehicle(v, true)
		else:
			exit_vehicle(true)
		xfer_cool = time + 0.4

# ---- the update ------------------------------------------------------------------------------------
func update(dt: float) -> void:
	time += dt
	if character is GameCharacter:
		character.move_intent = -1.0
		character.face_yaw = NAN
		character.stop_remain = NAN
	if not xfer.is_empty():
		yaw -= input.mouse_dx * InputSetup.SENS_FOOT
		pitch = clampf(pitch - input.mouse_dy * InputSetup.SENS_FOOT, -1.1, 1.15)
		aiming = false
		_set_prompt("")
		_update_xfer(dt)
	elif mode == "car":
		_update_car(dt)
	else:
		_update_foot(dt)
	if alive and health < 100.0:
		health = minf(100.0, health + dt * 2.5)
	_sync_character()

func _sync_character() -> void:
	character.position = pos

func _set_prompt(t: String) -> void:
	if t != prompt:
		prompt = t
		prompt_changed.emit(t)

func damage(amount: float) -> void:
	if not alive:
		return
	health -= amount
	if health <= 0.0:
		alive = false
		health = 0.0
		if mode == "foot":
			character.play("die")
		downed.emit()

# ---- jumping ---------------------------------------------------------------------------------------
# Space on foot: one of two captured jumps (Locomotion.JUMP; CharMocap plays the clip). From a stand or a walk he gathers,
# jumps forward off both feet and lands where the captured man did; from a jog or faster he leaps off the foot that is
# coming down and runs on. The flight is free fall at real gravity for the capture's own time in the air, so the body
# and the clip agree. He clears what his feet clear (the clip's tuck) and can land on anything his root reaches; walking
# off an edge more than a step high drops him through the back half of the same flight and its landing.
func _update_jump(dt: float, mh: float) -> bool:
	var J := _jump
	var can_jump: bool = alive and enabled and xfer.is_empty() and mode == "foot" and not input.down("aim") and J.phase == "" and time >= J.cool
	if J.phase == "" and input.pressed("jump") and can_jump:
		J.phase = "pre"
		J.t = 0.0
		J.u = 0.0
		J.kind = Locomotion.jump_kind(speed)
		J.run = clampf(speed / PACE_SPRINT, 0.0, 1.0)
		J.dur = Locomotion.jump_pre_time(J.kind, speed)
		J.fall = false
	if J.phase != "":
		J.t += dt
	if J.phase == "pre":
		J.drop = lerpf(0.13, 0.07, J.run) * _sstep(0.0, 1.0, J.t / J.dur)   # (the first-person eye's dip)
		if J.t >= J.dur:   # take-off
			J.phase = "air"
			J.t = 0.0
			J.vy = Locomotion.jump_takeoff(J.kind)
			J.vy0 = J.vy
			var fly := Locomotion.jump_speed(J.kind, speed)
			J.vx = sin(mh) * fly
			J.vz = cos(mh) * fly
			J.drop = 0.0
			jumped.emit(pos)
	if J.phase == "air":
		# a little steering in the air (a fifth of what he has on the ground), no speed gained
		var want: float = J.want
		var sp := Vector2(J.vx, J.vz).length()
		if alive and enabled and not is_nan(want) and sp > 0.5 and J.kind == "run":
			var k := minf(1.0, dt * 1.2)
			var nx: float = J.vx + (sin(want) * sp - J.vx) * k
			var nz: float = J.vz + (cos(want) * sp - J.vz) * k
			var n := maxf(Vector2(nx, nz).length(), 1e-6)
			J.vx = nx / n * sp
			J.vz = nz / n * sp
		pos.x += J.vx * dt
		pos.z += J.vz * dt
		var tuck := Locomotion.jump_tuck(J.kind, J.u)
		var res := collision.resolve_circle(Vector2(pos.x, pos.z), 0.35, pos.y + tuck, 1.8 - tuck)
		if res.hit:
			var vn: float = J.vx * res.nx + J.vz * res.nz
			if vn < 0.0:
				J.vx -= vn * res.nx
				J.vz -= vn * res.nz
		pos.x = res.pos.x
		pos.z = res.pos.y
		_push_out_of_vehicles()
		_clamp_playable()
		var y0 := pos.y
		pos.y += (J.vy - 0.5 * Locomotion.GRAVITY * dt) * dt
		J.vy -= Locomotion.GRAVITY * dt
		# whatever he was above at the start of this step is what he can land on (so a fast fall cannot pass through a top)
		var sup := support_y(pos.x, pos.z, y0 + 0.02)
		J.gy = minf(0.0, sup - pos.y)
		J.u = Locomotion.jump_progress(J.t, J.vy, pos.y - sup, J.fall)
		if J.vy <= 0.0 and pos.y <= sup:
			J.impact = -J.vy
			pos.y = sup
			J.phase = "land"
			J.t = 0.0
			J.u = 1.0
			J.gy = 0.0
			# from the two-footed jump he lands and stands; from the leap he runs on
			speed = 0.0 if J.kind == "stand" else Vector2(J.vx, J.vz).length() * 0.94
			J.dur = Locomotion.jump_land_time(J.kind, speed)
			if Vector2(J.vx, J.vz).length() > 0.2:
				move_heading = atan2(J.vx, J.vz)
			footstep.emit(pos, true)
			landed.emit(pos, J.impact)
	if J.phase == "land":
		var k2: float = J.t / J.dur
		var amp := clampf(0.05 + J.impact * 0.022, 0.06, 0.2) * lerpf(1.0, 0.55, J.run)   # (the first-person eye's dip)
		J.drop = amp * (_sstep(0.0, 0.3, k2) if k2 < 0.3 else 1.0 - _sstep(0.3, 1.0, k2))
		if J.t >= J.dur:
			J.phase = ""
			J.drop = 0.0
			J.cool = time + JUMP_COOL
	return J.phase == "air"

# off an edge more than a step high: the back half of the flight, without the take-off
func _start_fall(mh: float) -> void:
	var J := _jump
	J.phase = "air"
	J.t = 0.0
	J.u = 0.5
	J.kind = Locomotion.jump_kind(speed)
	J.vy = 0.0
	J.vy0 = 0.0
	J.vx = sin(mh) * speed
	J.vz = cos(mh) * speed
	J.run = clampf(speed / PACE_SPRINT, 0.0, 1.0)
	J.fall = true
	J.drop = 0.0

func cancel_jump() -> void:
	_jump.phase = ""
	_jump.drop = 0.0

func _update_foot(dt: float) -> void:
	var I := input
	var J := _jump
	if I.look_enabled:
		var sens := (InputSetup.SENS_FOOT_SCOPED if scope_fov > 0.0 else InputSetup.SENS_FOOT) * sens_scale
		yaw -= I.mouse_dx * sens
		pitch = clampf(pitch - I.mouse_dy * sens, -1.1, 1.15)
	aiming = alive and (I.down("aim") or fp)
	_f = _view_dir(yaw, 0.0)
	_right = Vector3(-_f.z, 0.0, _f.x)
	var mf := I.strength("move_forward") - I.strength("move_back")
	var ms := I.strength("move_right") - I.strength("move_left")
	# the controller's left stick: how far it is pushed (pad_tilt) sets the pace
	var pad_tilt := 0.0
	if not alive or not enabled:
		mf = 0.0
		ms = 0.0
	var moving := mf != 0.0 or ms != 0.0
	var stick := Vector2(ms, mf).length()
	if moving and stick < 0.999 and not (I.down("move_forward") or I.down("move_back") or I.down("move_left") or I.down("move_right")):
		pad_tilt = stick
	# Paces: W alone is a relaxed city walk, a tap of Shift toggles a jog (until he stops), Shift held sprints.
	var sh := I.down("sprint")
	if sh:
		shift_t += dt
	else:
		if shift_t > 0.0 and shift_t < 0.25 and moving:
			jog = not jog
		shift_t = 0.0
	if not moving and speed < 0.3:
		jog = false
	var walk := PACE_WALK
	if pad_tilt > 0.0:
		walk = PACE_JOG if pad_tilt >= 0.9 else PACE_WALK * (0.4 + 0.6 * pad_tilt / 0.9)
	var top0 := 0.0
	if not moving:
		top0 = 0.0
	elif aiming and not fp:
		top0 = PACE_AIM * (maxf(0.4, minf(1.0, pad_tilt / 0.9)) if pad_tilt > 0.0 else 1.0)
	elif sh and shift_t >= 0.12:
		top0 = PACE_SPRINT
	elif jog or sh:
		top0 = PACE_JOG
	else:
		top0 = walk
	var want_h := NAN
	if moving:
		var dir := (_f * mf + _right * ms).normalized()
		want_h = atan2(dir.x, dir.z)
	J.want = want_h
	# his speed and line of travel (Locomotion). In the air he keeps what he had; gathering for the two-footed jump he
	# stops over his feet; for the first moment after landing from it he stands.
	var airborne: bool = J.phase == "air"
	var top := speed
	if J.phase == "pre":
		if J.kind == "stand":
			speed = maxf(0.0, speed - Locomotion.BRAKE_PLANT * dt)
	elif not airborne:
		var held: bool = J.phase == "land" and J.kind == "stand" and J.t < float(Locomotion.JUMP.stand.still)
		top = Locomotion.steer(foot, NAN if held else want_h, 0.0 if held else top0, J.phase == "land", dt)
	var mh := move_heading
	var flying := _update_jump(dt, mh)
	if airborne or flying:
		mh = atan2(J.vx, J.vz) if flying else move_heading
	if not airborne and not flying and speed > 0.02:
		var start := pos
		pos.x += sin(mh) * speed * dt
		pos.z += cos(mh) * speed * dt
		var res := collision.resolve_circle(Vector2(pos.x, pos.z), 0.35, pos.y, 1.8)
		pos.x = res.pos.x
		pos.z = res.pos.y
		_push_out_of_vehicles()
		_clamp_playable()
		mh = Locomotion.ground_motion(foot, pos.x - start.x, pos.z - start.z, dt)
		step_acc += speed * dt
		var stride := (0.9 + 0.45 * minf(speed, 6.1)) / 2.0
		if step_acc > stride:
			step_acc -= stride
			footstep.emit(pos, speed > 5.0)
	if not flying:
		# standing on the ground, a kerb or something low; an edge more than a step down starts a fall
		var sup := support_y(pos.x, pos.z, pos.y + JUMP_STEP)
		if sup < pos.y - JUMP_STEP and J.phase == "":
			_start_fall(mh)
			_update_jump(0.0, mh)
		else:
			pos.y = _damp(pos.y, sup, 18.0, dt) if sup > pos.y else maxf(sup, _damp(pos.y, sup, 18.0, dt))
	var sp_now := Vector2(J.vx, J.vz).length() if flying else speed
	character.heading = yaw if aiming else (mh if sp_now > 0.04 else move_heading)
	var rel := _angle_delta(character.heading, mh)
	if character is GameCharacter:
		character.move_intent = sp_now if flying else (0.0 if moving and sp_now < 0.02 else top)
		character.face_yaw = character.heading
		character.stop_remain = Locomotion.stop_remaining(foot) if J.phase == "" else NAN
	if character.has_method("set_motion"):
		character.set_motion({"speed": sp_now * cos(rel), "strafe": sp_now * sin(rel), "aiming": aiming, "pitch": pitch})
	character.jump = null if J.phase == "" else {"phase": J.phase, "kind": J.kind, "t": J.t, "dur": J.dur, "u": J.u, "vy": J.vy, "vy0": J.vy0, "run": J.run, "gy": J.gy, "drop": J.drop, "fall": J.fall, "impact": J.impact}
	var live := alive and enabled
	var fire := I.down("fire")
	var fired := I.pressed("fire")
	if live and (fire or fired) and not aiming:
		character.heading = yaw
	if live and (fire or fired):
		shoot.emit(fired, fire, aiming)
	if alive and enabled:
		if I.pressed("reload"):
			reload_pressed.emit()
		for i in range(1, 9):
			if I.pressed("slot_%d" % i):
				slot_selected.emit(i)
		if I.pressed("view"):
			set_first_person(not fp)
		var v := _nearest_enterable()
		near_car = v if (v != null and not aiming) else null
		_set_prompt("F  Enter car" if near_car != null else "")
		if v != null and I.pressed("enter") and time > xfer_cool and J.phase == "":
			_start_enter(v)
	else:
		_set_prompt("")
		near_car = null

func set_first_person(on: bool) -> void:
	fp = on
	if mode == "foot":
		character.set_state("hidden" if on else "normal")

func _update_car(dt: float) -> void:
	var I := input
	var v := vehicle
	var c := v.controls
	near_car = null
	var w := I.strength("throttle")
	var s := I.strength("brake")
	c.throttle = 0.0
	c.brake = 0.0
	c.analog = true
	# F while still rolling (under 15 km/h): the brake goes on by itself and he gets out once the car has stopped
	# (W or S cancels it)
	if auto_stop and (w > 0.0 or s > 0.0 or not alive or not enabled):
		auto_stop = false
	if auto_stop:
		c.brake = 1.0
		c.steer = 0.0
		c.handbrake = false
		if absf(v.speed) < 0.35:
			auto_stop = false
			_leave_car(v)
		_set_prompt("F  Stopping")
		return
	if alive and enabled:
		if w > 0.0:
			if v.speed < -1.5:
				c.brake = w
			else:
				c.throttle = w
		if s > 0.0:
			if v.speed > 1.5:
				c.brake = s
			else:
				c.throttle = -s
		# Keys steer through a rate limit that slows with speed (wave 13): full lock in about 0.17 s at walking pace,
		# 0.28 s at 65 km/h, 0.75 s at 150 km/h, so a tap at speed asks for only a little lock; letting go (or reversing)
		# recentres faster. The physics then limits the angle with speed and turns the rack at its own rate.
		var key_steer := float(I.down("steer_left")) - float(I.down("steer_right"))
		var lx := I.strength("steer_right") - I.strength("steer_left")   # the left stick, + = right
		var want := key_steer if key_steer != 0.0 else -signf(lx) * pow(absf(lx), 1.5)
		var sp := absf(v.speed)
		var cur := steer_s
		var back := want * cur < 0.0 or absf(want) < absf(cur)
		var k_town := 1.0 + 0.4 * exp(-pow(sp / 20.0, 2.0))
		# up to 40% quicker hands at town speeds; on the handbrake 1.35 now that the tyres grip more
		var key_rate := (8.0 / (1.0 + pow(sp / 30.0, 2.0)) if back else 6.0 / (1.0 + pow(sp / 22.0, 2.0))) * k_town * (1.35 if I.down("handbrake") else 1.0)
		steer_s = cur + clampf(want - cur, -key_rate * dt, key_rate * dt)
		c.steer = steer_s
		c.handbrake = I.down("handbrake")
	else:
		c.steer = 0.0
		steer_s = 0.0
		c.brake = 1.0
	# the white lamps come on with reverse gear, before the car moves
	v.lights({"brake": c.brake > 0.0 or c.handbrake, "reverse": c.throttle < 0.0 or v.speed < -0.5})
	var seat := v.seat_pos()
	pos = Vector3(seat.x, v.pos.y + (v.seat_local().y - 1.17), seat.z)
	character.heading = v.heading
	if absf(I.mouse_dx) > 0.5:
		orbit -= I.mouse_dx * InputSetup.SENS_CAR_YAW
		orbit_idle = 0.0
	else:
		orbit_idle += dt
	pitch = clampf(pitch - I.mouse_dy * InputSetup.SENS_CAR_PITCH, -0.5, 0.6)
	# (the chase camera eases the orbit back behind the car once the mouse is left alone)
	orbit = clampf(orbit, -2.8, 2.8)
	var slow := absf(v.speed) < 15.0 / 3.6
	_set_prompt("F  Exit car" if slow else "")
	if enabled and I.pressed("exit") and slow and time > xfer_cool:
		if absf(v.speed) < 0.35:
			_leave_car(v)
		else:
			auto_stop = true

# ---- crashes -------------------------------------------------------------------------------------------
# A hit above 90 km/h of closing speed hurts him in the seat: nothing below, then 1.5 health a km/h over it.
var _hit_frame: int = -1

func _on_vehicle_hit(v: Vehicle, spd: float, other: Vehicle, _p: Vector3, _n: Vector3) -> void:
	if mode != "car" or vehicle == null or (v != vehicle and other != vehicle) or Engine.get_process_frames() == _hit_frame:
		return
	_hit_frame = Engine.get_process_frames()
	var kmh := absf(spd) * 3.6
	if kmh > 90.0:
		damage((kmh - 90.0) * 1.5)

func _on_camera_shake(amount: float, v: Vehicle, _p: Vector3) -> void:
	if mode == "car" and (v == vehicle or v == null):
		car_shake = minf(1.0, maxf(car_shake, amount))

# ---- the camera -------------------------------------------------------------------------------------
func _place_outside(from: Vector3, dir: Vector3, length: float, min_d: float, which: int, dt: float) -> float:
	var t := cam_col.sweep(from, dir, length, CamCollision.CAM_R)
	var free := maxf(min_d, t - 0.03) if t < length else length
	var prev := (_car_pull if which == 1 else _cam_pull)
	if is_nan(prev):
		prev = free
	var res := free if free < prev else minf(free, _damp(prev, free, 2.4, dt))
	if which == 1:
		_car_pull = res
	else:
		_cam_pull = res
	return res

# never inside anything: off thin poles, then back toward the lead until clear
func _settle(cam_pos: Vector3, from: Vector3) -> Vector3:
	cam_pos = cam_col.push_thin(cam_pos, CamCollision.CAM_R)
	for k in 8:
		if not cam_col.inside(cam_pos, CamCollision.CAM_R * 0.9):
			break
		cam_pos = cam_pos.lerp(from, 0.3)
	return cam_pos

# the direction from the shoulder back to the lens: opposite the view, swung by yo (yaw) and po (pitch)
func _boom_dir(y: float, p: float, yo: float, po: float) -> Vector3:
	var c := cos(p + po)
	return Vector3(-sin(y + yo) * c, -sin(p + po), -cos(y + yo) * c)

func _head_point() -> Vector3:
	if character.has_method("head_pos"):
		return character.head_pos()
	return Vector3(pos.x, pos.y + 1.62, pos.z)

# would his head be in the picture with the lens at cam_pos, looking along the view (_f)?
func _head_in_view(cam_pos: Vector3) -> bool:
	var hv := _head_point() - cam_pos
	var fwd := hv.dot(_f)
	if fwd < 0.25:
		return false
	var up := hv.y - _f.y * fwd
	var side_off := hv.dot(_right)
	var tv := tan(deg_to_rad(camera.fov) / 2.0) * 0.85
	var aspect := camera.get_viewport().get_visible_rect().size.aspect() if camera.is_inside_tree() else 1.7778
	return absf(up) < tv * fwd and absf(side_off) < tv * aspect * fwd

# Whatever placed the lens, it never ends up closer than HEAD_GAP to his head bone: it is moved out along the line from
# the head, else raised over the head, else raised and drawn back, taking the first spot that is clear of the world.
func _keep_head_gap(cam_pos: Vector3) -> Vector3:
	var hb := _head_point()
	var hd := cam_pos - hb
	var d := hd.length()
	if d >= HEAD_GAP:
		return cam_pos
	hd = -_f if d < 1e-4 else hd / d
	var horiz := Vector2(cam_pos.x - hb.x, cam_pos.z - hb.z).length()
	var fallback := Vector3.INF
	var tries: Array[Vector3] = [hb + hd * HEAD_GAP,
		Vector3(cam_pos.x, hb.y + sqrt(maxf(0.0, HEAD_GAP * HEAD_GAP - horiz * horiz)) + 0.02, cam_pos.z)]
	for k in [0.35, 0.6, 0.9]:
		var x: float = hb.x - _f.x * k + _right.x * 0.15
		var z: float = hb.z - _f.z * k + _right.z * 0.15
		var h2 := (x - hb.x) * (x - hb.x) + (z - hb.z) * (z - hb.z)
		tries.append(Vector3(x, hb.y + sqrt(maxf(0.01, HEAD_GAP * HEAD_GAP - h2)) + 0.02, z))
	for hc in tries:
		if cam_col.inside(hc, CamCollision.CAM_R * 0.9):
			continue
		if fallback == Vector3.INF:
			fallback = hc
		if not _head_in_view(hc):
			continue
		return hc
	if fallback != Vector3.INF:
		return fallback   # clear of the world, though his head may be at the edge of the picture
	return cam_pos

func _head_seen(pivot: Vector3, dir: Vector3, d: float) -> bool:
	return _head_in_view(pivot + dir * d)

func snap_camera() -> void:
	_cam_has = false
	_cam_y = pos.y
	_cam_pull = NAN
	_car_pull = NAN
	if mode == "car":
		chase.reset(vehicle, vehicle.heading)
		_car_off_set = false
	for i in 30:
		update_camera(1.0 / 30.0)

func update_camera(dt: float) -> void:
	if camera == null:
		return
	var cam_pos := camera.global_position if camera.is_inside_tree() else camera.position
	var look_at_pt := Vector3.ZERO
	var want_fov := 55.0
	var cv: Vehicle = vehicle if mode == "car" else (xfer.v if not xfer.is_empty() else null)
	var cmode := "car" if cv != null else ("fp" if (fp or scope_fov > 0.0) else "foot")
	if cmode != _cam_mode:
		if _cam_mode != "" and _cam_has:
			_cam_ease = 0.7
		if cmode == "car" and cv != null:
			chase.reset(cv, atan2(cv.pos.x - cam_pos.x, cv.pos.z - cam_pos.z))
			_car_pull = NAN
			_car_off_set = false
		if cmode == "foot":
			_cam_pull = NAN
		_cam_mode = cmode
	if cmode == "car":
		# the chase camera: the boom is fixed to the car and every change is sprung, so nothing trails with speed
		var v := cv
		chase.update(v, dt, self, not xfer.is_empty())
		_f = _view_dir(chase.yaw, 0.0)
		var pivot := Vector3(v.pos.x, v.pos.y + chase.pivot_y, v.pos.z)
		var want := pivot - _f * chase.dist
		want.y = chase.cam_y
		var tmp := want - pivot
		var length := tmp.length()
		tmp /= length
		cam_col.gather(v.pos.x, v.pos.z, v)
		var d := _place_outside(pivot, tmp, length, 1.6, 1, dt)
		want = pivot + tmp * d
		want.y = maxf(want.y, v.pos.y + 0.5)
		# a light smoothing in the car's own frame (a pole flicking past the boom), never a lag behind a moving car
		want -= v.pos
		if not _car_off_set:
			_car_off = want
			_car_off_set = true
		else:
			_car_off = _car_off.lerp(want, minf(1.0, dt * 14.0))
		cam_pos = v.pos + _car_off
		cam_pos = _settle(cam_pos, pivot)
		look_at_pt = chase.look
		cam_pos += chase.shake
		# crash shake: short and small (at most 7 cm of jolt and a degree of look, no roll), fading with the car's own
		car_shake = maxf(0.0, car_shake - dt * 2.2)
		var shk := maxf(car_shake, minf(1.0, v.shake))
		if shk > 0.01:
			var a := shk * shk
			var tt := time
			cam_pos.x += 0.07 * a * sin(tt * 61.0)
			cam_pos.y += 0.05 * a * sin(tt * 47.0 + 1.3)
			cam_pos.z += 0.07 * a * sin(tt * 53.0 + 2.1)
			look_at_pt.y += 0.05 * a * sin(tt * 41.0 + 0.7)
		want_fov = chase.fov
		cam_col.fade(cam_pos)
	elif cmode == "fp":
		# first person through a jump: the eye rides the arc, sinks a little with the gather and the landing, so the
		# horizon stays level
		_fp_dip = _damp(_fp_dip, float(_jump.drop) * 0.5, 22.0, dt)
		var piv := pos + Vector3(0, 1.68 - _fp_dip, 0)
		_f = _view_dir(yaw, pitch)
		cam_pos = piv
		look_at_pt = piv + _f
		want_fov = 46.0 if (aiming and input.down("aim")) else 62.0
		if scope_fov > 0.0:
			want_fov = scope_fov
		cam_col.fade(cam_pos)
	else:
		_f = _view_dir(yaw, pitch)
		_right = Vector3(-_f.z, 0.0, _f.x).normalized()
		# Over the shoulder when aiming: the camera sits well out to his right and a little above his head, so he stands
		# low and left of the crosshair and the lens never enters his shoulder or head.
		var aim_t := 1.0 if aiming else 0.0
		_cam_dist = _damp(_cam_dist, 2.3 if aim_t > 0.0 else FOLLOW_DIST, 10.0, dt)
		_cam_side = _damp(_cam_side, 0.9 if aim_t > 0.0 else FOLLOW_SIDE, 12.0, dt)
		_cam_up = _damp(_cam_up, 1.92 if aim_t > 0.0 else FOLLOW_UP, 12.0, dt)
		# the camera follows a jump's height with a little lag (and the landing's give not at all)
		var jp: String = _jump.phase
		if is_nan(_cam_y) or (jp == "" and absf(_cam_y - pos.y) > 1.5):
			_cam_y = pos.y
		else:
			_cam_y = _damp(_cam_y, pos.y, 14.0 if jp == "" else 7.0, dt)
		var head := Vector3(pos.x, _cam_y + _cam_up, pos.z)
		cam_col.gather(pos.x, pos.z, null)
		# a wall beside him brings the shoulder offset in, never through it (and with the lens pulled in close, the
		# shoulder offset shrinks with it, so his head stays in the picture)
		var st := cam_col.sweep(head, _right, _cam_side, CamCollision.CAM_R)
		var pull_lim := 0.6 * (9.0 if is_nan(_cam_pull) else _cam_pull)
		var side := minf(_cam_side, minf(maxf(0.0, st - 0.03), maxf(0.1, pull_lim)))
		var pivot2 := head + _right * side
		# The boom normally runs straight back along the view. When the world stops it short, nearby booms are tried,
		# swung up to 46 degrees to either side and up or down a little, and the one with the most room that still keeps
		# his head in the picture is eased toward; the view direction itself never changes, so aiming is not disturbed.
		var length2 := _cam_dist
		var tmp2 := _boom_dir(yaw, pitch, 0.0, 0.0)
		var straight := cam_col.sweep(pivot2, tmp2, length2, CamCollision.CAM_R)
		var ty := 0.0
		var tp := 0.0
		if straight < length2 * 0.85:
			var best_s := straight - 0.5
			for yo in [0.0, -0.4, 0.4, -0.8, 0.8]:
				for po in [0.0, -0.35, 0.3]:
					if yo == 0.0 and po == 0.0:
						continue
					var td := _boom_dir(yaw, pitch, yo, po)
					var dd := minf(length2, cam_col.sweep(pivot2, td, length2, CamCollision.CAM_R))
					if not _head_seen(pivot2, td, dd):
						continue
					var sc: float = dd - 0.9 * absf(yo) - 0.9 * absf(po)
					if sc > best_s + 0.05:
						best_s = sc
						ty = yo
						tp = po
		_boom_yo = _damp(_boom_yo, ty, 5.0, dt)
		_boom_po = _damp(_boom_po, tp, 5.0, dt)
		tmp2 = _boom_dir(yaw, pitch, _boom_yo, _boom_po)
		var d2 := _place_outside(pivot2, tmp2, length2, 0.3, 0, dt)
		cam_pos = pivot2 + tmp2 * d2
		var gy := collision.ground_height(cam_pos.x, cam_pos.z)
		cam_pos.y = maxf(cam_pos.y, maxf(gy + 0.3, pos.y + 0.25))
		# pulled in close: lift over his shoulder instead of sitting inside his head (unless that lifts it into something,
		# or lifts his head out of the picture)
		if d2 < 1.1:
			var y0 := cam_pos.y
			cam_pos.y += (1.1 - d2) * 0.35
			if cam_col.inside(cam_pos, CamCollision.CAM_R) or not _head_in_view(cam_pos):
				cam_pos.y = y0
		cam_pos = _settle(cam_pos, pivot2)
		cam_pos = _keep_head_gap(cam_pos)
		look_at_pt = cam_pos + _f
		want_fov = 46.0 if aim_t > 0.0 else 56.0 + 5.0 * _sstep(PACE_WALK, PACE_SPRINT, speed)
		cam_col.fade(cam_pos)
	camera.global_position = cam_pos
	camera.look_at(look_at_pt, Vector3.UP)
	# getting in or out of a car hands over between two cameras: the picture is eased across for a moment
	if _cam_ease > 0.0 and _cam_has:
		_cam_ease -= dt
		var k := 1.0 - exp(-dt * 7.0)
		var q := camera.global_transform.basis.get_rotation_quaternion()
		camera.global_position = _cam_p.lerp(cam_pos, k)
		camera.global_transform.basis = Basis(_cam_q.slerp(q, k))
	_cam_p = camera.global_position
	_cam_q = camera.global_transform.basis.get_rotation_quaternion()
	_cam_has = true
	_fov = _damp(_fov, want_fov, 16.0 if _fov < 30.0 else 8.0, dt)
	camera.fov = _fov
