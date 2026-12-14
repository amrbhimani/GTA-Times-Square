class_name VehicleSys
extends RefCounted
## The vehicle system (port of the parts of src/vehicles/index.js the physics and crash feedback need): the list of cars,
## the fixed-step loop, parked-car shoving, the world the physics queries, and the hit events.
## Create one per level: var sys := VehicleSys.new(collision_world); sys.update(dt) each frame.

signal vehicle_hit(vehicle: Vehicle, speed: float, other: Vehicle, pos: Vector3, normal: Vector3)
## camera_shake(amount 0..1, vehicle, pos): once per hit, for whoever owns the camera (crash.js)
signal camera_shake(amount: float, vehicle: Vehicle, pos: Vector3)

var collision: CollisionWorld
var vehicles: Array[Vehicle] = []
## the closed-off ends of the streets (G.level.playable in JS); off unless set_bounds() is called
var has_bounds: bool = false
var bounds_min: Vector2 = Vector2.ZERO   # (minX, minZ)
var bounds_max: Vector2 = Vector2.ZERO   # (maxX, maxZ)
## G.weather.grip: 1 dry, 0.85 fully wet
var weather_grip: float = 1.0
var _acc: float = 0.0
var _last_frame_pair: Array = []

func _init(world: CollisionWorld = null) -> void:
	collision = world if world != null else CollisionWorld.new()

func set_bounds(min_x: float, min_z: float, max_x: float, max_z: float) -> void:
	has_bounds = true
	bounds_min = Vector2(min_x, min_z)
	bounds_max = Vector2(max_x, max_z)

func ground_y(x: float, z: float) -> float:
	return collision.ground_height(x, z)

func add(v: Vehicle) -> Vehicle:
	if not vehicles.has(v):
		vehicles.append(v)
	return v

func remove(v: Vehicle) -> void:
	vehicles.erase(v)

func emit_hit(v: Vehicle, speed: float, other: Vehicle, pos: Vector3, normal: Vector3) -> void:
	vehicle_hit.emit(v, speed, other, pos, normal)
	_crash_response(v, speed, other, pos)

func parked_near(x: float, z: float, not_v: Vehicle) -> Vehicle:
	var best: Vehicle = null
	var bd := 1e9
	for v in vehicles:
		if not v.parked or v == not_v:
			continue
		var d := (v.pos.x - x) * (v.pos.x - x) + (v.pos.z - z) * (v.pos.z - z)
		var r: float = float(v.spec.L) / 2.0 + 1.3
		if d < bd and d < r * r:
			bd = d
			best = v
	return best

## a parked car is heavy: a hit only shoves it a little, and it slides to rest
func shove_parked(by: Vehicle, x: float, z: float, nx: float, nz: float, impact: float) -> void:
	var o := parked_near(x, z, by)
	if o == null:
		return
	var k := minf(2.6, impact * 0.34 * (by.ph.m / o.ph.m))
	o.shove.x -= nx * k   # (x, y, z) = (vx, w, vz)
	o.shove.z -= nz * k
	var rx := x - o.pos.x
	var rz := z - o.pos.z
	o.shove.y += (rz * -nx - rx * -nz) * k * 0.12
	o.shoving = true
	o.damage(impact, Vector3.ZERO)

# Crash feedback (src/vehicles/crash.js), minus scuff decals: shake, lamp flicker, body bob and rock, scaled by closing
# speed, k = 0 at 2 m/s, 1 at 24 m/s. A car-to-car hit is reported once per car; answer it once per pair per step.
func _crash_response(v: Vehicle, speed: float, other: Vehicle, pos: Vector3) -> void:
	var k := clampf((absf(speed) - 2.0) / 22.0, 0.0, 1.0)
	if k <= 0.0:
		return
	var at := pos
	if at.y < v.pos.y + 0.3:
		at.y = v.pos.y + 0.5
	if other != null and _last_frame_pair.size() == 2 and _last_frame_pair.has(v) and _last_frame_pair.has(other) and Engine.get_process_frames() == _pair_frame:
		return
	_pair_frame = Engine.get_process_frames()
	_last_frame_pair = [v, other]
	_jolt(v, k, at, -_side_of(v, at))
	if other != null and other != v:
		_jolt(other, k * 0.9, at, -_side_of(other, at))
	camera_shake.emit(k, v, at)

var _pair_frame: int = -1

static func _side_of(c: Vehicle, at: Vector3) -> float:
	var dx := at.x - c.pos.x
	var dz := at.z - c.pos.z
	var s := signf(dx * cos(c.heading) - dz * sin(c.heading))
	return s if s != 0.0 else 1.0

static func _jolt(v: Vehicle, k: float, pos: Vector3, side: float) -> void:
	if v.visual != null and v.visual.has_method("add_scuff"):
		v.visual.add_scuff(pos, k)   # light visible damage: a scraped patch on the panel that was hit
	v.shake = maxf(v.shake, k)
	v.flicker = maxf(v.flicker, 0.25 + 0.5 * k if k > 0.2 else 0.0)
	v.bob_v -= 1.4 * k
	v.rock_v += side * 2.6 * k

## Advance every car by dt: fixed H_STEP sub-steps (at most 16 per call), car-to-car collision, parked shoves, then visuals.
func update(dt: float) -> void:
	_acc += minf(dt, 0.1)
	var steps := 0
	while _acc >= VehiclePhysics.H_STEP - 1e-9 and steps < 16:
		_acc -= VehiclePhysics.H_STEP
		steps += 1
		for v in vehicles:
			if not v.parked:
				VehiclePhysics.step_vehicle(v, VehiclePhysics.H_STEP, self)
		for i in vehicles.size():
			if vehicles[i].parked:
				continue
			for j in range(i + 1, vehicles.size()):
				if not vehicles[j].parked:
					VehiclePhysics.collide_pair(vehicles[i], vehicles[j], self)
	collision.tick()
	for v in vehicles:
		v.update_crash_decay(dt)
		v.update_anim(dt)
		if v.parked and v.shoving:
			v.slide_shoved(dt)
		v.update_box()
		v.update_visual(dt)
