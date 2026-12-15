class_name Police
extends RefCounted
## Police (src/game/police.js): cruisers that respond, pursue and search, and officers who get out to arrest or shoot.
## A cruiser whose officers are out can be taken (the player gets in like any car): the unit lets go of it, it becomes a
## car like any other, and its officers carry on on foot until the player is far away or the stars are gone.
##   var police := Police.new(); police.setup(ctx); police.update(dt); police.eyes() feeds Wanted.update.
## States of a unit: 'respond' (drive to where the crime was), 'pursue' (the player is in sight), 'search' (prowl the
## nearby crossings), 'leave' (stars gone: lights off, drift away). The siren / light bar is Vehicle.light_state.siren;
## the doors open through Vehicle.set_door. Officers are PlaceholderCharacters (the real character swaps in later):
## each Officer is also registered in ctx.actors (kind 'cop') so weapons can hit it with damage(amount, from).
## Sounds and effects go out as GameEvents signals (sound, shot, tracer, muzzle_flash) instead of G.audio / G.fx calls.
## An arrest or a boxed-in player emits events.fail_requested('arrested') (the mission module / Downed answers it).

## DESIGN: an officer on foot chases at this share of the player's sprint (src/game/police.js: 4.8 m/s, 0.8 of the
## browser's 6.0 sprint), so a sprinting player still gains on him; it follows Locomotion.PACE_SPRINT.
const CHASE_SPRINT := 0.8
## DESIGN: within CLOSE_IN m he closes in at CLOSE_IN_SPEED m/s, a brisk walk between Locomotion.PACE_WALK and PACE_JOG
## (src/game/police.js: 2.4; not a share of the sprint: it is how fast he steps up to make an arrest).
const CLOSE_IN := 6.0
const CLOSE_IN_SPEED := 2.4

class Unit extends RefCounted:
	var v: Vehicle
	var state: String = "respond"
	var officers: Array = []        # Array[Officer]
	var stuck: float = 0.0
	var reverse: float = 0.0
	var search_node: Nav.NavNode = null
	var age: float = 0.0
	var dismounted: bool = false
	var out: bool = false
	var out_t: float = 0.0
	var leave_t: float = 0.0
	var door_target: float = 0.0

class Officer extends RefCounted:
	var kind: String = "cop"
	var char: PlaceholderCharacter
	var unit: Unit
	var alive: bool = true
	var health: float = 100.0
	var fire_at: float = 0.0
	var arrest_t: float = 0.0
	var speed: float = 0.0
	var active: bool = true
	var police: Police
	var pos: Vector3:
		get:
			return char.position
	func damage(a: float, _from: Variant = null) -> void:
		if not alive:
			return
		health -= a
		if health <= 0.0:
			alive = false
			char.play("die")
			char.set_state("dead")
			char.rotation_degrees.x = -90.0
			char.position.y += 0.2
			police.ctx.wanted.at_least(4, "officer down")
		else:
			char.play("hit")
			police.ctx.wanted.at_least(3, "shot at police")

var units: Array[Unit] = []
var officers: Array[Officer] = []
var ctx: GameCtx
var _rng: GameRng
var _spawn_cooldown: float = 0.0
var _arrest_car: float = 0.0
var _seq: int = 0

func setup(p_ctx: GameCtx) -> void:
	ctx = p_ctx
	_rng = ctx.rng.fork("police")

func _pick_spawn() -> Variant:
	var p := ctx.player.pos
	var best: Variant = null
	var bs := -INF
	for s: Dictionary in ctx.level["spawn"]["police"]:
		var d := Vector2(s["x"] - p.x, s["z"] - p.z).length()
		if d < 70.0:
			continue
		var taken := false
		for u in units:
			if Vector2(u.v.pos.x - s["x"], u.v.pos.z - s["z"]).length() < 14.0:
				taken = true
		if taken:
			continue
		var hidden := not ctx.collision.line_of_sight(Vector3(s["x"], ctx.ground_y(s["x"], s["z"]) + 1.4, s["z"]), Vector3(p.x, p.y + 1.4, p.z))
		var score := (60.0 if hidden else 0.0) - absf(d - 130.0) + _rng.next() * 20.0
		if score > bs:
			bs = score
			best = s
	return best

func _spawn_unit() -> Unit:
	var s: Variant = _pick_spawn()
	if s == null:
		return null
	var v := Vehicle.create(ctx.sys, "cruiser", float(s["x"]), float(s["z"]), float(s["heading"]), 13, false)
	ctx.vehicle_root.add_child(v)
	v.lights({"head": true, "siren": true})
	v.crewed = true
	var u := Unit.new()
	u.v = v
	units.append(u)
	return u

func _remove_unit(u: Unit) -> void:
	for o in u.officers.duplicate():
		_remove_officer(o)
	Traffic.despawn(ctx.sys, u.v)
	units.erase(u)

## The player has started getting into this unit's empty cruiser: the unit lets go of it. The car stays where it is as an
## ordinary car, siren off, its other door swung shut. Its officers stay on foot. Taking a police car is a crime: at
## least one star (DESIGN: the same as taking a car from its driver, wanted.gd car_jacked).
func _stolen(u: Unit) -> void:
	var v := u.v
	units.erase(u)
	v.crewed = false
	v.lights({"siren": false})
	if v.door_angle("R") > 0.0:   # (the player gets in by the driver's door, "L": his door sequence has that one)
		v.play_door("R", "shut")
	ctx.wanted.at_least(1, "police car taken")

func _is_stolen_by_player(u: Unit) -> bool:
	var pl := ctx.player
	return pl.vehicle == u.v or (not pl.xfer.is_empty() and pl.xfer.get("v") == u.v)

## Officers whose cruiser was taken have no car to get back into: they go when the stars do, or once the player is further
## off than a unit lets its officers be before they mount up and follow (45 m, _update_unit).
func _carless(o: Officer) -> bool:
	return not units.has(o.unit)

func _remove_officer(o: Officer) -> void:
	ctx.unregister(o)
	if is_instance_valid(o.char):
		if o.char.get_parent() != null:
			o.char.get_parent().remove_child(o.char)
		o.char.queue_free()
	officers.erase(o)
	o.unit.officers.erase(o)

# Officers getting out: both front doors swing open, and the two officers are on their feet in the gap behind each door a
# moment later. The doors stay open while they are out.
func _dismount(u: Unit) -> void:
	u.dismounted = true
	u.out_t = 0.0
	u.out = false
	u.door_target = 1.12
	ctx.events.sound.emit("car_door_open", u.v.pos)

func _shut_doors(u: Unit) -> void:
	u.door_target = 0.0

func _officers_out(u: Unit) -> void:
	u.out = true
	u.v.crewed = false
	for side in ["L", "R"]:
		var d := u.v.door_pos(side)
		var res := ctx.collision.resolve_circle(Vector2(d.x, d.z), 0.35, ctx.ground_y(d.x, d.z))
		var ch := PlaceholderCharacter.new()
		ch.name = "Officer%d" % _seq
		_seq += 1
		ctx.vehicle_root.add_child(ch)
		ch.position = Vector3(res.pos.x, ctx.ground_y(res.pos.x, res.pos.y), res.pos.y)
		ch.heading = u.v.heading
		var o := Officer.new()
		o.char = ch
		o.unit = u
		o.police = self
		o.fire_at = ctx.time + 1.2 + _rng.next()
		officers.append(o)
		u.officers.append(o)
		ctx.register(o)
	ctx.events.sound.emit("police_shout", u.v.pos)

func _animate_doors(u: Unit, dt: float) -> void:
	for side in ["L", "R"]:
		var a := u.v.door_angle(side)
		if a != u.door_target:
			u.v.set_door(side, move_toward(a, u.door_target, 3.6 * dt))

# Aim point for driving from node a to node b: on the right-hand lane, `ahead` metres past the car's own projection onto
# that segment.
func _segment_aim(a: Nav.NavNode, b: Nav.NavNode, pos: Vector3, ahead: float) -> Vector2:
	var sx := b.x - a.x
	var sz := b.z - a.z
	var len := sqrt(sx * sx + sz * sz)
	if len < 0.0001:
		len = 1.0
	var ux := sx / len
	var uz := sz / len
	var t := clampf(((pos.x - a.x) * ux + (pos.z - a.z) * uz + ahead) / len, 0.0, 1.0)
	return ctx.nav.lane_point(a, b, t)

func _drive_toward(u: Unit, goal: Vector2, dt: float, vmax: float, stop_dist: float) -> float:
	var v := u.v
	var c := v.controls
	var nav := ctx.nav
	var aim := goal
	var dist_goal := Vector2(goal.x - v.pos.x, goal.y - v.pos.z).length()
	var direct := dist_goal < 55.0 and ctx.collision.line_of_sight(Vector3(v.pos.x, v.pos.y + 0.7, v.pos.z), Vector3(goal.x, ctx.ground_y(goal.x, goal.y) + 0.7, goal.y))
	if not direct:
		var from := nav.nearest_node(v.pos.x, v.pos.z)
		var to := nav.nearest_node(goal.x, goal.y)
		var path := nav.route(from, to)
		if path.size() > 1:
			# Already past `from` along the first leg? Then skip it.
			var a := path[0]
			var b := path[1]
			var along := (v.pos.x - a.x) * signf(b.x - a.x) + (v.pos.z - a.z) * signf(b.z - a.z)
			var lateral := absf((v.pos.x - a.x) * signf(b.z - a.z)) + absf((v.pos.z - a.z) * signf(b.x - a.x))
			if along > -8.0 and lateral < 12.0:
				aim = _segment_aim(a, b, v.pos, 16.0)
			else:
				aim = Vector2(a.x, a.z)
		else:
			# Same nearest node as the goal but no line of sight: go to the node, then on.
			var n := path[0]
			aim = Vector2(n.x, n.z) if Vector2(n.x - v.pos.x, n.z - v.pos.z).length() > 12.0 else goal
	var want := atan2(aim.x - v.pos.x, aim.y - v.pos.z)
	var err := angle_difference(v.heading, want)
	var steer := clampf(err * 2.2, -1.0, 1.0)
	var target := vmax * (1.0 - 0.72 * clampf(absf(err) / 0.9, 0.0, 1.0))
	if stop_dist > 0.0 and dist_goal < stop_dist + 14.0:
		target = minf(target, maxf(0.0, (dist_goal - stop_dist) * 1.2))
	# Feelers: brake and steer around solid things ahead.
	var fx := sin(v.heading)
	var fz := cos(v.heading)
	var o3 := Vector3(v.pos.x + fx * 1.8, v.pos.y + 0.7, v.pos.z + fz * 1.8)
	var reach := 5.0 + absf(v.speed) * 0.6
	var ahead := _ray(o3, v.heading, reach)
	var left := _ray(o3, v.heading + 0.45, reach)
	var right_d := _ray(o3, v.heading - 0.45, reach)
	if ahead < reach * 0.9 or left < reach * 0.6 or right_d < reach * 0.6:
		steer = clampf(steer + (0.9 if left > right_d else -0.9), -1.0, 1.0)
		target = minf(target, 4.0 + ahead * 1.2)
	# Other cars in the way (parked, other units, and the player unless we mean to ram).
	var ram := ctx.wanted.level >= 3
	for o in ctx.sys.vehicles:
		if o == v or (ram and o == ctx.player.vehicle):
			continue
		var dx := o.pos.x - v.pos.x
		var dz := o.pos.z - v.pos.z
		var fwd := dx * fx + dz * fz
		if fwd < 0.5 or fwd > reach + 6.0:
			continue
		var side := dx * fz - dz * fx   # + = to our left
		if absf(side) > 2.3:
			continue
		steer = clampf(steer + (-1.0 if side > 0.0 else 1.0) * (1.2 - absf(side) / 2.3), -1.0, 1.0)
		target = minf(target, maxf(2.0, (fwd - 4.0) * 1.5 + maxf(0.0, o.speed * (0.0 if o.parked else cos(angle_difference(o.heading, v.heading))))))
	# Stuck: back out.
	if u.reverse > 0.0:
		u.reverse -= dt
		c.throttle = -1.0
		c.brake = 0.0
		c.steer = -steer
		c.handbrake = false
		return dist_goal
	if absf(v.speed) < 0.8 and target > 3.0:
		u.stuck += dt
		if u.stuck > 1.4:
			u.stuck = 0.0
			u.reverse = 1.3
	else:
		u.stuck = 0.0
	c.steer = steer
	c.handbrake = false
	if v.speed < target:
		c.throttle = clampf((target - v.speed) * 0.5, 0.25, 1.0)
		c.brake = 0.0
	else:
		c.throttle = 0.0
		c.brake = clampf((v.speed - target) * 0.25, 0.2, 1.0) if v.speed > target + 2.5 else 0.0
	return dist_goal

func _ray(o: Vector3, heading: float, length: float) -> float:
	var h := ctx.collision.raycast(o, Vector3(sin(heading), 0, cos(heading)), length, {"static_only": true, "no_ground": true})
	return float(h["dist"]) if not h.is_empty() else length

func _update_unit(u: Unit, dt: float) -> void:
	var v := u.v
	var w := ctx.wanted
	var pl := ctx.player
	u.age += dt
	_animate_doors(u, dt)
	if w.level == 0:
		# Stand down: lights off, drift away, disappear once out of the way.
		if u.state != "leave":
			u.state = "leave"
			v.crewed = true
			_shut_doors(u)
			v.lights({"siren": false})
			u.leave_t = 0.0
			for o in u.officers.duplicate():
				_remove_officer(o)
		u.leave_t += dt
		v.controls.throttle = 0.0
		v.controls.brake = 0.5
		v.controls.steer = 0.0
		var d := Vector2(v.pos.x - pl.pos.x, v.pos.z - pl.pos.z).length()
		if u.leave_t > 25.0 or (d > 70.0 and not ctx.collision.line_of_sight(Vector3(v.pos.x, v.pos.y + 1.3, v.pos.z), Vector3(pl.pos.x, pl.pos.y + 1.3, pl.pos.z))):
			_remove_unit(u)
		return
	var on_foot := pl.mode == "foot"
	var goal := Vector2(pl.pos.x, pl.pos.z)
	if w.seen:
		if pl.vehicle != null:
			goal += Vector2(pl.vehicle.vel.x, pl.vehicle.vel.z) * 0.5
	else:
		goal = w.last_known
	var d_player := Vector2(v.pos.x - pl.pos.x, v.pos.z - pl.pos.z).length()
	if u.dismounted:
		# Officers are out. If the player drives away, mount up again.
		v.controls.throttle = 0.0
		v.controls.brake = 1.0
		v.controls.handbrake = true
		v.controls.steer = 0.0
		if not u.out:
			u.out_t += dt
			if u.out_t > 0.32:
				_officers_out(u)
			return
		if d_player > 45.0 or (not on_foot and d_player > 22.0):
			for o in u.officers.duplicate():
				if o.alive:
					_remove_officer(o)
			u.dismounted = false
			u.state = "pursue"
			v.crewed = true
			_shut_doors(u)
		return
	if w.seen:
		u.state = "pursue"
		var tail := goal
		if not on_foot and pl.vehicle != null and w.level <= 2:
			# At low heat police shadow the car rather than ram it: fall in behind; if they meet it head-on they pass
			# alongside and come around.
			var ph := pl.vehicle.heading
			var pfx := sin(ph)
			var pfz := cos(ph)
			var rel := (v.pos.x - pl.pos.x) * pfx + (v.pos.z - pl.pos.z) * pfz
			if rel > 4.0 and absf(pl.vehicle.speed) > 3.0:
				tail = Vector2(pl.pos.x - cos(v.heading) * 3.8, pl.pos.z + sin(v.heading) * 3.8)
			else:
				tail = Vector2(goal.x - pfx * 7.0, goal.y - pfz * 7.0)
		var d := _drive_toward(u, tail, dt, 20.0 if on_foot else 24.0 + w.level * 2.5, 9.0 if on_foot else 0.0)
		if on_foot and d < 13.0 and absf(v.speed) < 5.0:
			_dismount(u)
	else:
		# Search: go to the last known position, then prowl nearby intersections.
		var dl := Vector2(v.pos.x - w.last_known.x, v.pos.z - w.last_known.y).length()
		if u.state != "search" and dl < 22.0:
			u.state = "search"
			u.search_node = null
		if u.state == "search":
			if u.search_node == null or Vector2(v.pos.x - u.search_node.x, v.pos.z - u.search_node.z).length() < 12.0:
				var here := ctx.nav.nearest_node(v.pos.x, v.pos.z)
				u.search_node = _rng.pick(here.edges)["to"]
			_drive_toward(u, Vector2(u.search_node.x, u.search_node.z), dt, 13.0, 0.0)
		else:
			_drive_toward(u, w.last_known, dt, 24.0, 0.0)

func _update_officer(o: Officer, dt: float) -> void:
	if not o.alive:
		return
	var pl := ctx.player
	var c := o.char
	var w := ctx.wanted
	var dx := pl.pos.x - c.position.x
	var dz := pl.pos.z - c.position.z
	var d := sqrt(dx * dx + dz * dz)
	var face := atan2(dx, dz)
	c.heading += angle_difference(c.heading, face) * minf(1.0, dt * 8.0)
	var los := d < 60.0 and ctx.collision.line_of_sight(Vector3(c.position.x, c.position.y + 1.65, c.position.z), Vector3(pl.pos.x, pl.pos.y + 1.55, pl.pos.z))
	var hostile := w.level >= 3 or ctx.time - ctx.last_shot < 6.0
	var stop_at := 10.0 if hostile else 1.6
	var speed := 0.0
	if pl.alive and (d > stop_at or not los):
		speed = Locomotion.PACE_SPRINT * CHASE_SPRINT if d > CLOSE_IN else CLOSE_IN_SPEED
	o.speed += (speed - o.speed) * minf(1.0, dt * 8.0)
	if o.speed > 0.05:
		var np := Vector2(c.position.x + sin(c.heading) * o.speed * dt, c.position.z + cos(c.heading) * o.speed * dt)
		var res := ctx.collision.resolve_circle(np, 0.35, c.position.y, 1.8)
		c.position.x = res.pos.x
		c.position.z = res.pos.y
	c.position.y += (ctx.ground_y(c.position.x, c.position.z) - c.position.y) * minf(1.0, dt * 15.0)
	var aiming := los and d < 30.0
	c.set_motion({"speed": o.speed, "strafe": 0.0, "aiming": aiming, "pitch": atan2(pl.pos.y + 1.2 - (c.position.y + 1.5), maxf(1.0, d))})
	if not pl.alive:
		return
	if hostile and aiming and ctx.time > o.fire_at:
		o.fire_at = ctx.time + 0.7 + _rng.next() * 0.7
		var m := c.position + Vector3(sin(c.heading) * 0.5, 1.45, cos(c.heading) * 0.5)
		var tgt := Vector3(pl.pos.x, pl.pos.y + 1.2, pl.pos.z)
		var hit_chance := 0.12 if pl.mode == "car" else clampf(0.5 - d * 0.012, 0.12, 0.45)
		var hit := _rng.next() < hit_chance
		if not hit:
			tgt += Vector3((_rng.next() - 0.5) * 2.4, (_rng.next() - 0.3) * 1.6, (_rng.next() - 0.5) * 2.4)
		var dir := (tgt - m).normalized()
		c.play("shoot")
		ctx.events.muzzle_flash.emit(m, dir)
		ctx.events.tracer.emit(m, tgt)
		ctx.events.shot.emit(m, dir, "cop")
		if hit:
			pl.damage(14.0)
	# Arrest: an officer right beside a player who is on foot and not fighting.
	if pl.mode == "foot" and not hostile and d < 2.3:
		o.arrest_t += dt
		if o.arrest_t > 1.2:
			_request_arrest()
	else:
		o.arrest_t = maxf(0.0, o.arrest_t - dt)

func _request_arrest() -> void:
	if ctx.downed != null and ctx.downed.active:
		return
	ctx.events.fail_requested.emit("arrested")

## positions of police who could see the player this frame
func eyes() -> Array[Vector3]:
	var e: Array[Vector3] = []
	for u in units:
		if u.state != "leave":
			e.append(Vector3(u.v.pos.x, u.v.pos.y + 1.7, u.v.pos.z))   # (a driver's eyes above the car, on any ground height)
	for o in officers:
		if o.alive:
			e.append(Vector3(o.char.position.x, o.char.position.y + 1.6, o.char.position.z))
	return e

func update(dt: float) -> void:
	var w := ctx.wanted
	if w.level > 0 and ctx.mission_live:
		_spawn_cooldown -= dt
		var active := 0
		for u in units:
			if u.state != "leave":
				active += 1
		if active < w.desired_units() and _spawn_cooldown <= 0.0:
			if _spawn_unit() != null:
				_spawn_cooldown = 2.5 if units.size() <= 1 else 7.0
			else:
				_spawn_cooldown = 1.0
	else:
		_spawn_cooldown = 5.0
	for u in units.duplicate():
		if _is_stolen_by_player(u):
			_stolen(u)
	for u in units.duplicate():
		_update_unit(u, dt)
	for o in officers.duplicate():
		if _carless(o) and (w.level == 0 or Vector2(o.char.position.x - ctx.player.pos.x, o.char.position.z - ctx.player.pos.z).length() > 45.0):
			_remove_officer(o)
	for o in officers.duplicate():
		_update_officer(o, dt)
	# Boxed in: stopped in a car with police right on top of you.
	var pl := ctx.player
	if w.level > 0 and pl.mode == "car" and absf(pl.vehicle.speed) < 1.2:
		var close := false
		for u in units:
			if u.state != "leave" and Vector2(u.v.pos.x - pl.pos.x, u.v.pos.z - pl.pos.z).length() < 5.5 and absf(u.v.speed) < 2.0:
				close = true
		_arrest_car = _arrest_car + dt if (close and w.seen) else maxf(0.0, _arrest_car - dt * 2.0)
		if _arrest_car > 3.5:
			_request_arrest()
	else:
		_arrest_car = 0.0

func clear() -> void:
	for u in units.duplicate():
		_remove_unit(u)
	for o in officers.duplicate():
		_remove_officer(o)
