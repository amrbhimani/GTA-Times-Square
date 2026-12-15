class_name Vehicle
extends Node3D
## One vehicle: the object the game drives (port of the state side of src/vehicles/vehicle.js). Holds the contract
## fields (pos, heading, speed, vel, controls, dims, lamps, doors, health), runs the physics through VehiclePhysics and
## follows the ground / leans the body in update_visual(). The look is a child `visual` node (placeholder boxes now,
## the exporter's meshes later): anything with `apply_state(vehicle: Vehicle)` can replace it via set_visual().
##
## pos is a plain Vector3 (the physics reads/writes it 120 times a second); the Node3D transform follows it in
## update_visual(). heading is rotation about +Y, the same value as three.js.

signal damaged(amount: float)
signal door_changed(side: String, angle: float)

var sys: VehicleSys
var type: String = "sedan"
var spec: Dictionary
var is_police: bool = false
## officers are inside it (Police keeps this): nobody else can get in
var crewed: bool = false
var pos: Vector3 = Vector3.ZERO
var heading: float = 0.0
var speed: float = 0.0   # signed forward speed, m/s
var vel: Vector3 = Vector3.ZERO   # world velocity, m/s
## { length, width, height, wheelbase }
var dims: Dictionary
var controls: VehiclePhysics.Controls = VehiclePhysics.Controls.new()
var ph: VehiclePhysics.Ph
var health: float = 100.0
var color_index: int = 0
var on_hit: Callable = Callable()   # ({speed, normal, other})
## who drives it (null: nobody). Setting it swings the driver's door: someone getting in pulls it shut after him, someone
## getting out opens it and shuts it behind him (play_door "enter_late" / "exit"), unless a door motion is already running.
var driver: Object:
	get:
		return _driver
	set(d):
		var was := _driver
		_driver = d
		if was == null and d != null and not door_busy("L"):
			play_door("L", "enter_late")
		elif was != null and d == null and not door_busy("L"):
			play_door("L", "exit")
var _driver: Object = null
## lamps: head, brake, reverse, siren, hazard, park, cabin, left / right (turn signals) (set with lights())
var light_state: Dictionary = {"head": false, "brake": false, "reverse": false, "siren": false, "hazard": false, "park": false, "cabin": false,
	"left": false, "right": false}
## nobody drives it but it moves (traffic, which moves its cars on rails as "parked" ones): the turn signals follow the
## steering through a turn (_auto_indicate)
var auto_indicate: bool = true
## the lamps as drawn this frame (brake and reverse follow the controls and the motion, like applyLights in the JS)
var lit: Dictionary = {"head": false, "brake": false, "reverse": false, "tail": false}

# body motion (springs) and crash feedback
var roll: float = 0.0
var roll_v: float = 0.0
var pitch: float = 0.0
var pitch_v: float = 0.0
var bob: float = 0.0
var bob_v: float = 0.0
var rock: float = 0.0
var rock_v: float = 0.0
var shake: float = 0.0
var flicker: float = 0.0
var gy: Array[float] = [0.0, 0.0, 0.0, 0.0]
var wheel_pos: Array[Vector2] = []   # (x, z) of FL, FR, RL, RR in the car frame
var shove: Vector3 = Vector3.ZERO   # a shoved parked car's slide: (vx, yaw rate, vz)
var shoving: bool = false

var door_a: Dictionary = {"L": 0.0, "R": 0.0}
## Door motions (play_door). Each is a list of [time s, angle rad] keys, eased between (smoothstep); the character side times
## its get-in / get-out animation against these:
##   enter       the door opens (0..0.45 s), stays open while he climbs in, swings shut 1.6..2.0 s (the JS doors.js sequence
##               is 2.6..2.9 s in all, the rest is the walk to the door)
##   enter_late  he is already in the seat: reach out, pull it shut (0.3 s open to 0.8 rad, shut by 0.75 s)
##   exit        open 0..0.4 s, he steps out, shut 1.3..1.7 s
## A door that shuts gives the body a small rock (the slam).
const DOOR_MOTIONS := {
	"enter": [[0.0, 0.0], [0.45, 1.05], [1.6, 1.05], [2.0, 0.0]],
	"enter_late": [[0.0, 0.0], [0.3, 0.8], [0.4, 0.8], [0.75, 0.0]],
	"exit": [[0.0, 0.0], [0.4, 1.05], [1.3, 1.05], [1.7, 0.0]],
	"shut": [[0.0, 0.0], [0.4, 0.0]],
}
var _door_anim: Dictionary = {}      # side -> {keys, t}
var _ind_hold: float = 0.0
var visual: Node3D
var box: CollisionWorld.Solid = null
var target: CollisionWorld.Target = null
var _acc: float = 0.0
## false: always use the placeholder boxes (tests that do not need the real meshes)
static var use_car_model: bool = true

## parked: never simulated, a static collider. Flipping it wakes the car up or puts it to sleep.
var parked: bool:
	get:
		return _parked
	set(p):
		_set_parked(p)
var _parked: bool = false

static func create(p_sys: VehicleSys, p_type: String, x: float, z: float, p_heading: float = 0.0, p_color: int = 0, p_parked: bool = false) -> Vehicle:
	var v := Vehicle.new()
	v.setup(p_sys, p_type, x, z, p_heading, p_color)
	v.parked = p_parked
	return v

func setup(p_sys: VehicleSys, p_type: String, x: float, z: float, p_heading: float = 0.0, p_color: int = 0) -> void:
	sys = p_sys
	spec = VehicleSpecs.get_spec(p_type)
	type = spec.type
	name = "vehicle_" + type
	is_police = spec.get("police", false)
	pos = Vector3(x, sys.ground_y(x, z), z)
	heading = p_heading
	dims = {"length": spec.L, "width": spec.W, "height": spec.H, "wheelbase": spec.wb}
	color_index = spec.fixedColor if spec.has("fixedColor") else posmod(p_color, 12)
	var zf: float = float(spec.L) / 2.0 - float(spec.fo)
	var xw: float = float(spec.W) / 2.0 - float(spec.tw) / 2.0
	wheel_pos = [Vector2(xw, zf), Vector2(-xw, zf), Vector2(xw, zf - float(spec.wb)), Vector2(-xw, zf - float(spec.wb))]
	for i in 4:
		gy[i] = pos.y
	VehiclePhysics.init_physics(self)
	sys.add(self)
	var model: CarModel = CarModel.create(type, color_index) if use_car_model else null
	if model != null:
		set_visual(model)
	else:
		var vis := VehicleVisual.new()   # placeholder boxes when the export is missing
		vis.build(spec, color_index)
		set_visual(vis)
	position = pos
	rotation.y = heading

func set_visual(node: Node3D) -> void:
	if visual != null:
		visual.queue_free()
	visual = node
	add_child(visual)

func _set_parked(p: bool) -> void:
	_parked = p
	if sys == null:
		return
	if p and box == null:
		box = sys.collision.add_box({"minX": 0, "maxX": 0, "minZ": 0, "maxZ": 0, "y0": 0.0, "y1": spec.H, "tag": "vehicle", "ref": self})
		update_box()
	if not p and box != null:
		sys.collision.remove(box)
		box = null
	if not p and target == null:
		target = sys.collision.add_target("vehicle", self, func() -> Dictionary:
			return {"x": pos.x, "z": pos.z, "r": 1.15, "y0": pos.y, "y1": pos.y + float(spec.H)})
	if p and target != null:
		sys.collision.remove_target(target)
		target = null
	if p:
		ph.vx = 0.0
		ph.vy = 0.0
		ph.r = 0.0
		speed = 0.0
		vel = Vector3.ZERO

## keep the parked car's collision box (axis-aligned bound of the rotated footprint) on the car
func update_box() -> void:
	if box == null:
		return
	var c := absf(cos(heading))
	var s := absf(sin(heading))
	var w2: float = float(spec.W) / 2.0
	var l2: float = float(spec.L) / 2.0
	var hx := w2 * c + l2 * s
	var hz := w2 * s + l2 * c
	box.minx = pos.x - hx
	box.maxx = pos.x + hx
	box.minz = pos.z - hz
	box.maxz = pos.z + hz
	box.y0 = pos.y
	box.y1 = pos.y + float(spec.H)

# ---- contract methods ------------------------------------------------------------------------------
## lights({head: true, ...}): set lamps on or off
func lights(o: Dictionary) -> void:
	for k in o:
		light_state[k] = bool(o[k])

## car-local (x right... as in JS: +x is the left side, +z forward) to world
func to_world(lx: float, ly: float, lz: float) -> Vector3:
	var sh := sin(heading)
	var ch := cos(heading)
	return Vector3(pos.x + lx * ch + lz * sh, pos.y + ly, pos.z - lx * sh + lz * ch)

func to_local_xz(x: float, z: float) -> Vector2:
	var dx := x - pos.x
	var dz := z - pos.z
	var sh := sin(heading)
	var ch := cos(heading)
	return Vector2(dx * ch - dz * sh, dx * sh + dz * ch)

## where he stands to get in or out: beside the driver's door ('L') or passenger's ('R')
func door_pos(side: String = "L") -> Vector3:
	var sg := -1.0 if side == "R" else 1.0
	return to_world(sg * (float(spec.W) / 2.0 + 0.55), 0.0, float(spec.bPillarZ) + 0.45)

## the seat anchor in the car frame (placeholder: until the exporter provides anchors)
func seat_local(side: String = "L") -> Vector3:
	var sx := 0.37 if float(spec.W) < 1.95 else 0.4
	return Vector3(-sx if side == "R" else sx, 1.17 + (float(spec.H) - 1.45) * 0.3, float(spec.bPillarZ) + 0.25)

func seat_pos() -> Vector3:
	var s := seat_local()
	return to_world(s.x, s.y, s.z)

## the front doors: 0 shut .. about 1.1 fully open (radians)
func set_door(side: String, angle: float) -> void:
	angle = clampf(angle, 0.0, 1.35)
	if door_a[side] == angle:
		return
	door_a[side] = angle
	door_changed.emit(side, angle)

func door_angle(side: String) -> float:
	return door_a[side]

## run a door motion (DOOR_MOTIONS key) on the front door of `side`; returns its length in seconds. It starts from where the
## door is (a door left open, as officers leave theirs, is not snapped shut first).
func play_door(side: String, kind: String) -> float:
	var keys: Array = (DOOR_MOTIONS[kind] as Array).duplicate(true)
	keys[0] = [0.0, door_a[side]]
	_door_anim[side] = {"keys": keys, "t": 0.0}
	return float(keys[keys.size() - 1][0])

func door_busy(side: String) -> bool:
	return _door_anim.has(side)

func _step_doors(dt: float) -> void:
	for side in _door_anim.keys():
		var a: Dictionary = _door_anim[side]
		a.t += dt
		var keys: Array = a.keys
		var t: float = a.t
		var ang: float = keys[keys.size() - 1][1]
		for i in range(1, keys.size()):
			if t <= float(keys[i][0]):
				var k0: Array = keys[i - 1]
				var k1: Array = keys[i]
				var u := clampf((t - float(k0[0])) / maxf(1e-3, float(k1[0]) - float(k0[0])), 0.0, 1.0)
				ang = lerpf(float(k0[1]), float(k1[1]), u * u * (3.0 - 2.0 * u))
				break
		var before: float = door_a[side]
		set_door(side, ang)
		if before > 0.05 and ang <= 0.0:
			rock_v += (1.0 if side == "L" else -1.0) * 0.35     # the slam
			bob_v -= 0.12
		if t >= float(keys[keys.size() - 1][0]):
			_door_anim.erase(side)

## turn signals of a car nobody drives: on while it steers into a turn at town speed, held a little after it straightens
func _auto_indicate(dt: float) -> void:
	if not auto_indicate or _driver != null:
		return
	var st := ph.steer
	if absf(st) > 0.12 and absf(ph.vx) > 0.3 and absf(ph.vx) < 11.0:
		_ind_hold = 1.2
		light_state.left = st > 0.0
		light_state.right = st < 0.0
	elif _ind_hold > 0.0:
		_ind_hold -= dt
		if _ind_hold <= 0.0:
			light_state.left = false
			light_state.right = false

func damage(amount: float, _point: Vector3 = Vector3.ZERO) -> void:
	health = maxf(0.0, health - amount)
	if visual != null:
		bob_v -= minf(1.2, amount * 0.05)
	damaged.emit(amount)

## a shoved parked car slides to rest
func slide_shoved(dt: float) -> void:
	var sp := Vector2(shove.x, shove.z).length()
	pos.x += shove.x * dt
	pos.z += shove.z * dt
	heading += shove.y * dt
	var f := maxf(0.0, 1.0 - (7.0 * dt) / maxf(sp, 0.2))
	shove.x *= f
	shove.z *= f
	shove.y *= maxf(0.0, 1.0 - 6.0 * dt)
	if sp < 0.03 and absf(shove.y) < 0.01:
		shove = Vector3.ZERO
		shoving = false

func update_crash_decay(dt: float) -> void:
	if shake != 0.0:
		shake = maxf(0.0, shake - dt * 2.0)
	if flicker != 0.0:
		flicker = maxf(0.0, flicker - dt)
	if rock_v != 0.0 or rock != 0.0:
		rock_v += (-rock * 140.0 - rock_v * 9.0) * dt
		rock += rock_v * dt
		rock = clampf(rock, -0.08, 0.08)
		if absf(rock) < 1e-4 and absf(rock_v) < 1e-3:
			rock = 0.0
			rock_v = 0.0

## Standalone stepping for one car (no car-to-car collision): fixed H_STEP sub-steps, then the visual update.
## With a VehicleSys managing several cars call sys.update(dt) instead.
func update(dt: float) -> void:
	if not parked:
		_acc += minf(dt, 0.1)
		var steps := 0
		while _acc >= VehiclePhysics.H_STEP - 1e-9 and steps < 16:
			_acc -= VehiclePhysics.H_STEP
			steps += 1
			VehiclePhysics.step_vehicle(self, VehiclePhysics.H_STEP, sys)
	update_crash_decay(dt)
	update_anim(dt)
	update_box()
	update_visual(dt)

## doors and turn signals (VehicleSys.update and update() call it once per frame)
func update_anim(dt: float) -> void:
	if not _door_anim.is_empty():
		_step_doors(dt)
	_auto_indicate(dt)

## dt: frame time. Follows the ground (kerbs), leans the body, turns the wheels, runs the lamps (updateVisual in the JS).
func update_visual(dt: float) -> void:
	var p := ph
	var s := spec
	var k := 1.0 - exp(-dt * 16.0)
	var sum := 0.0
	var bump := 0
	for i in 4:
		var w := wheel_pos[i]
		var wp := to_world(w.x, 0.0, w.y)
		var g := sys.ground_y(wp.x, wp.z)
		if absf(g - gy[i]) > 0.05 and dt > 0.0:
			bump += 1
		gy[i] = g
		sum += g
	var tgt := sum / 4.0
	if bump > 0 and absf(p.vx) > 0.5:
		bob_v += 0.9 * bump
		p.vx *= 1.0 - 0.012 * bump
	if parked:
		pos.y = tgt
	else:
		pos.y += (tgt - pos.y) * k
	var gp := atan2((gy[0] + gy[1] - gy[2] - gy[3]) / 2.0, float(s.wb))
	var gr := atan2((gy[0] + gy[2] - gy[1] - gy[3]) / 2.0, float(s.W) - float(s.tw))
	# body: roll out of the corner, squat and dive, on springs that overshoot a little and settle (wave 13: weight)
	var rk := 0.0026 + 0.0058 * maxf(0.0, float(s.H) - 1.0)
	var pk := 0.0026 + 0.0028 * maxf(0.0, float(s.H) - 1.0)
	var roll_t := clampf(p.ay * rk, -0.085, 0.085) + gr
	var pitch_t := clampf(-p.ax * pk, -0.055, 0.055) - gp
	if dt > 0.0:
		var n := ceili(dt / 0.02)
		var h := dt / n
		for i in n:
			roll_v += (-90.0 * (roll - roll_t) - 2.0 * 0.55 * 9.5 * roll_v) * h
			roll += roll_v * h
			pitch_v += (-72.0 * (pitch - pitch_t) - 2.0 * 0.6 * 8.5 * pitch_v) * h
			pitch += pitch_v * h
	bob_v += (-bob * 90.0 - bob_v * 11.0) * dt
	bob += bob_v * dt
	bob = clampf(bob, float(s.get("bobMin", -0.07)), 0.09)
	# lamps: brake and reverse follow the controls and the motion
	var c := controls
	var awake := not parked
	var brake: bool = light_state.brake or (awake and (c.brake > 0.05 or c.handbrake or (c.throttle * p.vx < 0.0 and absf(p.vx) > 0.6)))
	var reverse: bool = light_state.reverse or (awake and p.vx < -0.3 and c.throttle < 0.0)
	var tail: bool = light_state.head or light_state.park
	lit = {"head": light_state.head, "brake": brake, "reverse": reverse, "tail": tail}
	position = pos
	rotation.y = heading
	if visual != null and visual.has_method("apply_state"):
		visual.apply_state(self)
