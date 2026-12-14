class_name Traffic
extends RefCounted
## Civilian traffic (src/game/traffic.js): ordinary cars driving the streets with their lights on.
##   var traffic := Traffic.new(); traffic.setup(ctx); traffic.update(dt)
## traffic.cars is the list of Vehicles it controls (read by the police AI and the bots).
##
## Each car follows a lane (a line along one street, right-hand side), plans a move at every intersection (straight,
## right from the kerb lane, left from the centre lane), obeys the signal at the stop bar, keeps a gap to whatever is
## ahead (cars, people), pulls aside and stops for sirens and for the player's car coming up fast, and leaves by the road
## closures. The cars are moved on rails by this file rather than by the driving physics. To the vehicles module they are
## "parked" cars that happen to move (so they are solid, and everything else collides with them); the moment one is
## struck it is handed to the physics and becomes an ordinary car that brakes to a stop.
## ctx.params.traffic sets the population (0 = none). Not ported (visual, belongs to the car look): the hi/lo model swap,
## per-lamp culling and the headlamp spot distances.

const TYPES0: Array = ["sedan", "hatch", "suv", "sedan", "taxi", "sedan", "pickup", "hatch", "suv", "taxi", "sedan"]
const COLORS: Array = [3, 0, 7, 1, 5, 9, 2, 10, 4, 6, 8, 11]
const STOP_BACK := 5.35 + 0.7      # the stop bar is 5.35 m behind the cross street's kerb line; stop 0.7 m short of it
const R_RIGHT := 5.5
const R_LEFT := 8.5                # turn radii
const FAR_GONE := 330.0

class LaneIt extends RefCounted:
	var i_id: String = ""
	var at: float = 0.0
	var half: float = 0.0
	var sig: Variant = null            # Signals.Light, or false when the junction has none, or null until looked up
	var has_cross: bool = false
	var cross: Dictionary = {}

class Lane extends RefCounted:
	var st: Dictionary
	var st_id: String = ""
	var ax: String = "x"
	var dir: float = 1.0
	var off: float = 0.0
	var lat: float = 0.0
	var multi: bool = false
	var outer: bool = false
	var inner: bool = false
	var heading: float = 0.0
	var ux: float = 0.0
	var uz: float = 0.0
	var start: float = 0.0
	var end: float = 0.0
	var vmax: float = 9.5
	var dead_start: bool = false
	var dead_end: bool = false
	var its: Array[LaneIt] = []

class Plan extends RefCounted:
	var it: LaneIt
	var turn: String = "S"
	var to: Lane
	var cx: float = 0.0
	var cz: float = 0.0
	var ax: float = 0.0
	var az: float = 0.0
	var bx: float = 0.0
	var bz: float = 0.0
	var sA: float = 0.0
	var vt: float = 0.0
	var kTo: int = 0

class Rec extends RefCounted:
	var v: Vehicle
	var id: int = 0
	var lane: Lane
	var k: int = 0
	var plan: Plan = null
	var turn: Plan = null
	var u: float = 0.0
	var pull: float = 0.0
	var yield_t: float = 0.0
	var wait: float = 0.0
	var block: float = 0.0
	var ghost: float = 0.0
	var seen_t: float = 0.0
	var exit_seen: bool = false
	var vf: float = 1.0
	var straight: int = 0
	var l2: float = 2.4
	var speed: float = 0.0
	var h: float = 0.0
	var brake: bool = false
	var brake_t: float = 0.0
	var steer: float = 0.0
	var wb: float = 2.8
	var wr: float = 0.34
	var last_k: int = -1
	var last_dstop: float = 1e9
	var stall: float = 0.0          # seconds standing with nothing red ahead (a deadlock detector)

class Wreck extends RefCounted:
	var v: Vehicle
	var t: float = 0.0
	var rest: bool = false

var cars: Array[Vehicle] = []
var recs: Array[Rec] = []
var wrecks: Array[Wreck] = []
## debugging and test counters: spawned, left, crashed, entries (cars crossing a stop bar), red_runs (crossing on a red
## that had been red for more than 1.2 s), max_stall, warn
var info: Dictionary = {"spawned": 0, "left": 0, "crashed": 0, "entries": 0, "red_runs": 0, "max_stall": 0.0, "warn": ""}

var ctx: GameCtx
var _rng: GameRng
var _lanes: Array[Lane] = []
var _lt: Dictionary = {}
var _types: Array = []
var _want: int = 0
var _roam: bool = false
var _serial: int = 0
var _spawn_t: float = 1.5
var _movers: Array[Vehicle] = []
var _sirens: Array[Vehicle] = []
var _people: PackedFloat32Array = PackedFloat32Array()   # x, z, standoff, how far to the side still counts
var _pcar: Vehicle = null
var _by_v: Dictionary = {}   # Vehicle -> Rec
var _enabled: bool = false

static func stop_speed(d: float) -> float:
	return 0.0 if d <= 0.15 else minf(sqrt(4.4 * d), d * 1.4 + 0.3)

## Take a car off the road for good (also drops its collision box / target, which Vehicle leaves to its owner).
static func despawn(sys: VehicleSys, v: Vehicle) -> void:
	if v.box != null:
		sys.collision.remove(v.box)
		v.box = null
	if v.target != null:
		sys.collision.remove_target(v.target)
		v.target = null
	sys.remove(v)
	if v.get_parent() != null:
		v.get_parent().remove_child(v)
	v.queue_free()

func setup(p_ctx: GameCtx) -> void:
	ctx = p_ctx
	var level := ctx.level
	_lt = level.get("traffic", {})
	_types = _lt.get("types", TYPES0)
	_want = int(ctx.params["traffic"]) if ctx.params.has("traffic") else int(_lt.get("count", 15))
	if _want <= 0 or not level.has("streets"):
		return
	_enabled = true
	_roam = bool(_lt.get("roam", false))
	_rng = ctx.rng.fork("traffic")
	_build_lanes(level)
	_opening(level)

# ---- lanes -------------------------------------------------------------------------------------------
func _build_lanes(level: Dictionary) -> void:
	var P: Dictionary = level["playable"]
	var streets: Array = level["streets"]
	for st: Dictionary in streets:
		# (a street may end inside the level, at a T-junction: a lane that starts there is no place for cars to arrive,
		# and one that ends there must turn.)
		var ax: String = st["axis"]
		var lo0: float = (float(P["minX"]) if ax == "x" else float(P["minZ"])) + 6.0
		var hi0: float = (float(P["maxX"]) if ax == "x" else float(P["maxZ"])) - 6.0
		var dead_lo: bool = float(st["from"]) > lo0
		var dead_hi: bool = float(st["to"]) < hi0
		var lo := maxf(lo0, float(st["from"]))
		var hi := minf(hi0, float(st["to"]))
		var its_src: Array = []
		for I: Dictionary in level["intersections"]:
			if absf((float(I["z"]) if ax == "x" else float(I["x"])) - float(st["c"])) < 0.5:
				var o := LaneIt.new()
				o.i_id = I["id"]
				o.at = float(I["x"]) if ax == "x" else float(I["z"])
				o.half = float(I["halfX"]) if ax == "x" else float(I["halfZ"])
				for o2: Dictionary in streets:
					if o2["axis"] != ax and absf(float(o2["c"]) - o.at) < 0.5:
						o.cross = o2
						o.has_cross = true
						break
				its_src.append(o)
		var offs: Array[float] = []
		for o in st["lanes"]:
			offs.append(absf(float(o)))
		var max_off: float = offs.max()
		var min_off: float = offs.min()
		var lanes_of_st: Array[Lane] = []
		for off_v in st["lanes"]:
			var off: float = float(off_v)
			var ow: Variant = st.get("oneway")
			var dir: float = float(ow) if (ow != null and float(ow) != 0.0) else ((signf(off) if ax == "x" else -signf(off)))
			var ln := Lane.new()
			ln.st = st
			ln.st_id = st["id"]
			ln.ax = ax
			ln.dir = dir
			ln.off = off
			ln.lat = float(st["c"]) + off
			ln.multi = (st["lanes"] as Array).size() > 2
			ln.outer = absf(off) == max_off
			ln.inner = absf(off) == min_off
			ln.heading = ((PI / 2.0 if dir > 0.0 else -PI / 2.0) if ax == "x" else (0.0 if dir > 0.0 else PI))
			ln.ux = dir if ax == "x" else 0.0
			ln.uz = dir if ax == "z" else 0.0
			ln.start = lo if dir > 0.0 else hi
			ln.end = hi if dir > 0.0 else lo
			ln.vmax = 14.0 if st.get("highway", false) else (11.5 if st.get("major", false) else 9.5)
			ln.dead_start = dead_lo if dir > 0.0 else dead_hi
			ln.dead_end = dead_hi if dir > 0.0 else dead_lo
			for o: LaneIt in its_src:
				var c := LaneIt.new()
				c.i_id = o.i_id
				c.at = o.at
				c.half = o.half
				c.has_cross = o.has_cross
				c.cross = o.cross
				ln.its.append(c)
			var d := dir
			ln.its.sort_custom(func(a: LaneIt, b: LaneIt) -> bool: return (a.at - b.at) * d < 0.0)
			lanes_of_st.append(ln)
			_lanes.append(ln)
		# on a one-way street the kerb lane for turning right is the one furthest to the right of travel, whichever side of the centre line it is
		var ow2: Variant = st.get("oneway")
		if ow2 != null and float(ow2) != 0.0:
			var rights: Array[float] = []
			for l in lanes_of_st:
				rights.append(_right_of(l))
			var rhi: float = rights.max()
			var rlo: float = rights.min()
			for l in lanes_of_st:
				l.outer = _right_of(l) == rhi
				l.inner = _right_of(l) == rlo

static func _right_of(l: Lane) -> float:
	return l.off * l.dir if l.ax == "x" else -l.off * l.dir

func lane_of(id: String, off: float) -> Lane:
	for l in _lanes:
		if l.st_id == id and absf(l.off - off) < 0.01:
			return l
	return null

func _sig_state(it: LaneIt, ax: String) -> String:
	if it.sig == null:
		var s: Signals.Light = ctx.signals.find(it.i_id) if ctx.signals != null else null
		it.sig = s if s != null else false
	if it.sig is Signals.Light:
		return (it.sig as Signals.Light).state_for(ax)
	return "green"

static func _next_index(ln: Lane, s: float) -> int:
	var k := 0
	while k < ln.its.size() and (ln.its[k].at - s) * ln.dir < ln.its[k].half + 2.0:
		k += 1
	return k

# ---- adding and removing cars ------------------------------------------------------------------------
func _add(ln: Lane, s: float, speed: float, straight: int = 0, vehicle_type: String = "") -> Rec:
	var x := s if ln.ax == "x" else ln.lat
	var z := ln.lat if ln.ax == "x" else s
	var zone: Variant = _lt.get("taxiZone")
	var near_terminal: bool = zone != null and absf(x - float(zone["x"])) < float(zone["range"]) and absf(z - float(zone["z"])) < float(zone["range"])
	var type := vehicle_type
	if type == "":
		type = "taxi" if (near_terminal and _serial % 3 == 1) else String(_types[_serial % _types.size()])
	var v := Vehicle.create(ctx.sys, type, x, z, ln.heading, COLORS[(_serial * 5 + 2) % COLORS.size()], true)
	ctx.vehicle_root.add_child(v)
	v.lights({"head": true, "brake": not (speed > 0.0)})
	var t := Rec.new()
	t.v = v
	t.id = _serial
	t.lane = ln
	t.k = _next_index(ln, s)
	t.vf = 0.86 + 0.22 * _rng.next()
	t.straight = straight
	t.l2 = float(v.dims["length"]) / 2.0
	t.speed = speed
	t.h = ln.heading
	t.brake = not (speed > 0.0)
	t.wb = float(v.dims["wheelbase"])
	t.wr = float(v.spec.get("wr", 0.34))
	cars.append(v)
	recs.append(t)
	_by_v[v] = t
	_serial += 1
	return t

func _remove_at(i: int) -> void:
	var t := recs[i]
	recs.remove_at(i)
	cars.erase(t.v)
	_movers.erase(t.v)
	_by_v.erase(t.v)
	despawn(ctx.sys, t.v)

func _cam_pos() -> Vector3:
	return ctx.camera.global_position if ctx.camera != null and ctx.camera.is_inside_tree() else ctx.player.pos

func _cam_dir() -> Vector3:
	return -ctx.camera.global_transform.basis.z if ctx.camera != null and ctx.camera.is_inside_tree() else Vector3(0, 0, -1)

## Could the camera see a car here? (Used to keep cars from appearing and vanishing in view.)
func seen(x: float, z: float) -> bool:
	var cam := _cam_pos()
	var dx := x - cam.x
	var dz := z - cam.z
	var d := sqrt(dx * dx + dz * dz)
	if d > 150.0:
		return false
	if d < 25.0:
		return true
	var dir := _cam_dir()
	if dx * dir.x + dz * dir.z < d * 0.25:
		return false
	return ctx.collision.line_of_sight(Vector3(cam.x, maxf(ctx.collision.grade_y(cam.x, cam.z) + 2.3, cam.y), cam.z), Vector3(x, ctx.collision.grade_y(x, z) + 2.3, z))   # over the car roofs

## (the roaming population: a car may only come or go where the camera cannot see it at any distance)
func seen_far(x: float, z: float) -> bool:
	var cam := _cam_pos()
	var dx := x - cam.x
	var dz := z - cam.z
	var d := sqrt(dx * dx + dz * dz)
	if d < 25.0:
		return true
	if d > 600.0:
		return false
	var dir := _cam_dir()
	if dx * dir.x + dz * dir.z < d * 0.25:
		return false
	return ctx.collision.line_of_sight(Vector3(cam.x, maxf(ctx.collision.grade_y(cam.x, cam.z) + 2.3, cam.y), cam.z), Vector3(x, ctx.collision.grade_y(x, z) + 2.3, z))

# ---- the opening scene -------------------------------------------------------------------------------
# [street, lane offset, position along, speed, forced-straight count, (type)], listed in order of importance; trimmed
# to the population asked for. A level may supply its own (level.traffic.opening).
func _opening(level: Dictionary) -> void:
	var a_ := 6.0 + STOP_BACK + 2.4
	var m_ := 9.0 + STOP_BACK + 2.4
	var opening: Array = _lt.get("opening", [])
	if opening.is_empty():
		opening = [
			["meridian", -4.95, a_, 0], ["meridian", -1.65, a_ - 0.1, 0], ["meridian", -4.95, a_ + 6.7, 0], ["meridian", 4.95, -a_, 0], ["meridian", 4.95, -a_ - 6.6, 0],
			["fourth", 1.75, 8, 8, 1], ["fourth", -1.75, -13, 8.5, 1],
			["meridian", -1.65, a_ + 6.3, 0], ["meridian", 1.65, 22, 10, 0], ["meridian", 1.65, -52, 10, 0], ["meridian", -1.65, -38, 10.5, 0],
			["meridian", 1.65, -a_ + 0.1, 0], ["meridian", -4.95, a_ + 13.6, 0], ["fourth", 1.75, 40, 9, 1], ["fourth", -1.75, -40, 9, 1],
			["meridian", 4.95, -66, 10.5, 0], ["meridian", 4.95, 100 - a_, 0], ["meridian", -4.95, -100 + a_, 0], ["third", 1.75, m_, 0, 0], ["fifth", -1.75, -45, 9, 0],
			["alder", 1.75, -40, 9, 0], ["cask", 1.75, -50, 9, 0]]
	var shot: String = ctx.params.get("shot", "")
	var shots: Dictionary = level.get("shots", {})
	var fixed_cam: Variant = shots[shot].get("cam") if (shot != "" and shots.has(shot)) else null
	for e: Array in opening:
		if recs.size() >= _want:
			break
		var ln := lane_of(String(e[0]), float(e[1]))
		if ln == null:
			continue
		var s := float(e[2])
		var x := s if ln.ax == "x" else ln.lat
		var z := ln.lat if ln.ax == "x" else s
		if fixed_cam != null and float(fixed_cam[1]) < 2.6 and absf(x - float(fixed_cam[0])) < (10.0 if ln.ax == "x" else 1.7) and absf(z - float(fixed_cam[2])) < (1.7 if ln.ax == "x" else 10.0):
			continue   # not on top of a fixed camera
		_add(ln, s, float(e[3]), int(e[4]) if e.size() > 4 else 0, String(e[5]) if e.size() > 5 else "")

# ---- intersections -----------------------------------------------------------------------------------
func _find_it(l: Lane, id: String) -> int:
	for i in l.its.size():
		if l.its[i].i_id == id:
			return i
	return -1

func _choose(t: Rec, it: LaneIt) -> Plan:
	var ln := t.lane
	var turn := "S"
	if t.straight > 0:
		t.straight -= 1
	else:
		var r := _rng.next()
		var last := t.k == ln.its.size() - 1
		if ln.multi:
			turn = ("R" if r < 0.14 else "S") if ln.outer else (("L" if r < 0.1 else "S") if ln.inner else "S")
		elif it.has_cross and bool(it.cross.get("major", false)):
			turn = "R" if r < 0.34 else ("L" if r < 0.56 else "S")
		elif last:
			turn = "R" if r < 0.45 else ("L" if r < 0.7 else "S")   # mostly stay in the level rather than run out of it
		else:
			turn = "R" if r < 0.22 else ("L" if r < 0.36 else "S")
	# the street ends at this junction (a T): it has to turn, whichever way there is a lane to take
	var tee := ln.dead_end and t.k == ln.its.size() - 1
	if tee and turn == "S":
		turn = "R" if _rng.next() < 0.6 else "L"
	var plan := Plan.new()
	plan.it = it
	plan.turn = "S"
	if turn == "S" or not it.has_cross:
		return plan
	var to := _lane_to(ln, it, turn)
	if to == null and tee:
		turn = "L" if turn == "R" else "R"
		to = _lane_to(ln, it, turn)
	if to == null:
		return plan
	var ux := -ln.uz if turn == "R" else ln.uz
	var uz := ln.ux if turn == "R" else -ln.ux
	var R := R_RIGHT if turn == "R" else R_LEFT
	var cx := to.lat if ln.ax == "x" else ln.lat
	var cz := ln.lat if ln.ax == "x" else to.lat
	plan.turn = turn
	plan.to = to
	plan.cx = cx
	plan.cz = cz
	plan.ax = cx - ln.ux * R
	plan.az = cz - ln.uz * R
	plan.bx = cx + ux * R
	plan.bz = cz + uz * R
	plan.sA = plan.ax if ln.ax == "x" else plan.az
	plan.vt = 4.2 if turn == "R" else 5.2
	plan.kTo = _find_it(to, it.i_id) + 1
	return plan

# (never onto a street that ends at this very junction: there is no road that way)
func _lane_to(ln: Lane, it: LaneIt, tn: String) -> Lane:
	var ux := -ln.uz if tn == "R" else ln.uz
	var uz := ln.ux if tn == "R" else -ln.ux
	for l in _lanes:
		if l.st_id != String(it.cross["id"]) or l.ux != ux or l.uz != uz:
			continue
		if l.multi and not (l.outer if tn == "R" else l.inner):
			continue
		if l.dead_end and _find_it(l, it.i_id) == l.its.size() - 1:
			continue
		return l
	return null

## A left turn gives way to traffic coming the other way.
func _oncoming(t: Rec, it: LaneIt) -> bool:
	var ln := t.lane
	for o in recs:
		if o == t or o.lane.st_id != ln.st_id or o.lane.dir == ln.dir:
			continue
		if o.turn != null:   # someone is turning across this junction right now
			if o.turn.it.i_id == it.i_id:
				return true
			continue
		var d := (it.at - (o.v.pos.x if ln.ax == "x" else o.v.pos.z)) * o.lane.dir
		if d < -it.half or d > 32.0:
			continue
		# two left turns facing each other: the paths cross, so they go one at a time, the earlier car first
		if o.plan != null and o.plan.it.i_id == it.i_id and o.plan.turn == "L":
			if o.id < t.id and d < it.half + STOP_BACK + 9.0:
				return true
			continue
		if o.speed > 1.5 or d < it.half + 14.0:
			return true
	return false

# ---- per-frame ---------------------------------------------------------------------------------------
func _road_band(x: float, z: float) -> bool:
	for s: Dictionary in ctx.level["streets"]:
		if absf((z if s["axis"] == "x" else x) - float(s["c"])) < float(s["half"]) + 0.2:
			return true
	return false

func _threatened(t: Rec, fx: float, fz: float) -> bool:
	var v := t.v
	for o in _sirens:
		var dx := o.pos.x - v.pos.x
		var dz := o.pos.z - v.pos.z
		if dx * dx + dz * dz < 55.0 * 55.0:
			return true
	if _pcar != null:
		var dx := _pcar.pos.x - v.pos.x
		var dz := _pcar.pos.z - v.pos.z
		var d2 := dx * dx + dz * dz
		if d2 < 60.0 * 60.0:
			var d := sqrt(d2)
			if d < 0.001:
				d = 1.0
			var closing := -(_pcar.vel.x * dx + _pcar.vel.z * dz) / d + t.speed * (fx * dx + fz * dz) / d
			if closing > 6.0 and absf(dx * fz - dz * fx) < 9.0:
				return true
	return false

# Struck by something: hand the car to the driving physics with the velocity it was given, brakes on.
func _crash(t: Rec) -> void:
	var v := t.v
	var sh := sin(t.h)
	var ch := cos(t.h)
	var wx := sh * t.speed + v.shove.x
	var wz := ch * t.speed + v.shove.z
	var w := v.shove.y
	v.shove = Vector3.ZERO
	v.shoving = false
	v.parked = false
	v.ph.vx = sh * wx + ch * wz
	v.ph.vy = ch * wx - sh * wz
	v.ph.r = w
	v.controls.throttle = 0.0
	v.controls.steer = 0.0
	v.controls.brake = 0.8
	v.controls.handbrake = false
	v.lights({"brake": true, "hazard": true})
	var wr := Wreck.new()
	wr.v = v
	wrecks.append(wr)

## false: the car has left the map
func _drive(t: Rec, dt: float) -> bool:
	var v := t.v
	var pos := v.pos
	var fx := sin(t.h)
	var fz := cos(t.h)
	var sp := t.speed
	var ln := t.lane
	var target := ln.vmax * t.vf
	var cx := 0.0
	var cz := 0.0
	var in_box := false
	var d_stop := 1e9
	var hold := false
	var red_ahead := false
	var look := clampf(2.6 + sp * 0.6, 3.6, 9.0)

	if _threatened(t, fx, fz):
		t.yield_t = 2.5
	elif t.yield_t > 0.0:
		t.yield_t -= dt
	var yielding := t.yield_t > 0.0

	if t.turn != null:
		var p := t.turn
		var l2 := minf(look, 4.2) * minf(look, 4.2)
		var px := p.ax
		var pz := p.az
		for i in 30:
			var u := t.u
			var w := 1.0 - u
			px = w * w * p.ax + 2.0 * u * w * p.cx + u * u * p.bx
			pz = w * w * p.az + 2.0 * u * w * p.cz + u * u * p.bz
			if u >= 1.0 or (px - pos.x) * (px - pos.x) + (pz - pos.z) * (pz - pos.z) > l2:
				break
			t.u = minf(1.0, u + 0.04)
		cx = px
		cz = pz
		target = minf(target, p.vt)
		in_box = true
		if t.u >= 1.0 and (px - pos.x) * (px - pos.x) + (pz - pos.z) * (pz - pos.z) < l2:
			t.lane = p.to
			t.k = p.kTo
			t.turn = null
			t.plan = null
			t.wait = 0.0
	else:
		var s := pos.x if ln.ax == "x" else pos.z
		var it: LaneIt = ln.its[t.k] if t.k < ln.its.size() else null
		if it != null and (it.at - s) * ln.dir < -it.half:
			t.k += 1
			t.plan = null
			t.wait = 0.0
			it = ln.its[t.k] if t.k < ln.its.size() else null
		if it != null:
			d_stop = (it.at - s) * ln.dir - it.half - STOP_BACK - t.l2
			if t.plan == null and d_stop < 55.0:
				t.plan = _choose(t, it)
			var p := t.plan
			var sig_state := _sig_state(it, ln.ax)
			if d_stop > -1.5:
				if sig_state == "red":
					hold = true
					red_ahead = true
				elif sig_state == "amber":
					hold = d_stop > sp * sp / 7.0
					red_ahead = true
				elif p != null and p.turn == "L" and d_stop < 12.0 and _oncoming(t, it):
					t.wait += dt
					hold = t.wait < 9.0
				if hold:
					target = minf(target, stop_speed(d_stop))
			else:
				in_box = true
			# test counters: a car crossing the stop bar while the lamp has been red for a good while
			if t.last_k == t.k and t.last_dstop > -1.5 and d_stop <= -1.5:
				info["entries"] += 1
				if it.sig is Signals.Light and Signals.red_age(it.sig as Signals.Light, ln.ax) > 1.2:
					info["red_runs"] += 1
			t.last_k = t.k
			t.last_dstop = d_stop
			if p != null and p.turn != "S":
				var d_turn := (p.sA - s) * ln.dir
				target = minf(target, sqrt(p.vt * p.vt + 3.6 * maxf(0.0, d_turn)))
				if d_turn <= 0.0:
					t.turn = p
					t.u = 0.0
		else:
			# the last block: run out to the road closure and leave, unless someone is watching
			var d_exit := (ln.end - s) * ln.dir
			if d_exit < 34.0:
				t.seen_t -= dt
				if t.seen_t <= 0.0:
					t.seen_t = 0.4
					t.exit_seen = seen(pos.x, pos.z)
				if d_exit <= 0.0 and not t.exit_seen:
					return false
				if t.exit_seen:
					target = minf(target, stop_speed(d_exit - 1.0))
		# aim at a point further along the lane; when giving way, the lane line moves toward the kerb
		# (or, in the centre lane of the avenue, toward the centre line, which opens a corridor between the two)
		var pull_to := 0.0
		if yielding and not in_box:
			pull_to = -0.65 if (ln.multi and ln.inner) else 0.95
		t.pull += clampf(pull_to - t.pull, -0.9 * dt, 0.9 * dt)
		var s_c := s + ln.dir * look
		if ln.ax == "x":
			cx = s_c
			cz = ln.lat + ln.dir * t.pull
		else:
			cx = ln.lat - ln.dir * t.pull
			cz = s_c
	if yielding:
		target = minf(target, 6.0) if in_box else minf(target, maxf(0.0, sp - 1.2))

	# ---- whatever is ahead: cars, people ----
	var gap := 1e9
	var vl := 0.0
	var crossed := false
	var reach := 10.0 + sp * 3.2
	if t.ghost > 0.0:
		t.ghost -= dt
	else:
		for o in _movers:
			if o == v:
				continue
			var dx := o.pos.x - pos.x
			var dz := o.pos.z - pos.z
			var fwd := dx * fx + dz * fz
			if fwd < 0.5 or fwd > reach:
				continue
			var cosr := sin(o.heading) * fx + cos(o.heading) * fz
			var across := absf(cosr) < 0.8
			if cosr < -0.8 and _by_v.has(o):
				continue   # a car coming the other way is in its own lane
			if absf(dx * fz - dz * fx) > (2.6 if across else 1.5):
				continue
			var g := fwd - t.l2 - (1.3 if across else float(o.dims["length"]) / 2.0)
			if g < gap:
				gap = g
				vl = 0.0 if across else maxf(0.0, o.speed * cosr)
				crossed = across
	var i := 0
	while i < _people.size():
		var dx := _people[i] - pos.x
		var dz := _people[i + 1] - pos.z
		var fwd := dx * fx + dz * fz
		i += 4
		if fwd < 0.0 or fwd > reach * 0.7 + 4.0:
			continue
		# anyone on the roadway ahead and near the car's line, not only someone straight in front of the bumper
		var side := absf(dx * fz - dz * fx)
		if side > _people[i - 4 + 3] or (side > 1.5 and fwd < t.l2):
			continue
		var g := fwd - t.l2 - _people[i - 4 + 2] + 1.7
		if g < gap:
			gap = g
			vl = 0.0
			crossed = false
	if gap < 1e8:
		target = minf(target, minf(sqrt(vl * vl + 5.0 * maxf(0.0, gap - 2.2)), maxf(0.0, (gap - 2.2) / 0.8)))
	# two cars each waiting for the other across a junction: one of them goes
	if crossed and sp < 0.2 and gap < 4.0:
		t.block += dt
		if t.block > 6.0 + t.vf * 4.0:
			t.block = 0.0
			t.ghost = 2.5
	elif t.block > 0.0:
		t.block -= dt

	# ---- move ----
	var dv := target - sp
	var acc := minf(2.3, dv * 2.5) if dv > 0.0 else maxf(-7.5, dv * 3.2)
	t.speed = maxf(0.0, sp + acc * dt)
	if target < 0.1 and t.speed < 0.3:
		t.speed = 0.0
	var ex := cx - pos.x
	var ez := cz - pos.z
	var ed := sqrt(ex * ex + ez * ez)
	if ed < 0.0001:
		ed = 1.0
	var curv := clampf(2.0 * sin(angle_difference(t.h, atan2(ex, ez))) / ed, -0.21, 0.21)   # pure pursuit, 4.8 m minimum radius
	t.h += curv * t.speed * dt
	var sh := sin(t.h)
	var ch := cos(t.h)
	pos.x += sh * t.speed * dt
	pos.z += ch * t.speed * dt
	v.pos = pos
	v.heading = t.h
	v.speed = t.speed
	v.vel = Vector3(sh * t.speed, 0.0, ch * t.speed)
	var ph := v.ph
	# what the car model animates from: wheel spin, steering angle, dive and roll
	ph.vx = t.speed
	ph.spin += t.speed * dt / t.wr
	t.steer += (atan(t.wb * curv) - t.steer) * minf(1.0, dt * 8.0)
	ph.steer = t.steer
	ph.ax += (acc - ph.ax) * minf(1.0, dt * 6.0)
	ph.ay += (t.speed * t.speed * curv - ph.ay) * minf(1.0, dt * 6.0)
	v.update_box()
	# brake lamps: on while slowing and while standing
	var braking := acc < -0.7 or t.speed < 0.15
	if braking != t.brake:
		t.brake_t += dt
		if t.brake_t > 0.12:
			t.brake = braking
			t.brake_t = 0.0
			v.lights({"brake": braking})
	else:
		t.brake_t = 0.0
	# the deadlock detector: standing, with no red or amber ahead to explain it
	if t.speed < 0.1 and not red_ahead:
		t.stall += dt
		if t.stall > float(info["max_stall"]):
			info["max_stall"] = t.stall
			info["stall_at"] = "car %d (%s) at (%.0f, %.0f) t=%.0f" % [t.id, v.type, v.pos.x, v.pos.z, ctx.time]
	else:
		t.stall = 0.0
	return true

# ---- new arrivals at the road closures ----------------------------------------------------------------
func _movers_within(x: float, z: float, r: float) -> bool:
	for o in _movers:
		if (o.pos.x - x) * (o.pos.x - x) + (o.pos.z - z) * (o.pos.z - z) < r * r:
			return true
	return false

func _try_spawn() -> void:
	var e := 0
	var w := 0
	for t in recs:
		if t.lane.multi:
			if t.lane.dir > 0.0:
				e += 1
			else:
				w += 1
	var share := maxi(3, roundi(_want * 0.3))
	var pl := ctx.player.pos
	var order: Array[Lane] = []
	if e < share and e <= w:
		for l in _lanes:
			if l.multi and l.dir > 0.0:
				order.append(l)
	if w < share:
		for l in _lanes:
			if l.multi and l.dir < 0.0:
				order.append(l)
	if order.size() > 1 and _rng.chance(0.5):
		var o := order[0]
		order[0] = order[1]
		order[1] = o
	var side: Array[Lane] = []
	for l in _lanes:
		if not l.multi:
			side.append(l)
	if not side.is_empty():
		var k0 := _rng.int_in(0, side.size() - 1)
		for i in side.size():
			order.append(side[(k0 + i) % side.size()])
	for ln in order:
		if ln.dead_start:
			continue
		var x := ln.start if ln.ax == "x" else ln.lat
		var z := ln.lat if ln.ax == "x" else ln.start
		if Vector2(x - pl.x, z - pl.z).length() < 60.0 or seen(x, z):
			continue
		if _movers_within(x, z, 18.0):
			continue
		_add(ln, ln.start, ln.vmax * 0.85)
		info["spawned"] += 1
		return

# A big level (level.traffic.roam): the population is kept round the player. A car far behind him, out of sight,
# leaves; new ones join a lane part-way along it, 90 to 250 m away and out of sight.
func _try_spawn_near() -> bool:
	var pl := ctx.player.pos
	for tries in 14:
		var ln := _lanes[_rng.int_in(0, _lanes.size() - 1)]
		var lat := ln.lat
		var along := pl.x if ln.ax == "x" else pl.z
		var across := pl.z if ln.ax == "x" else pl.x
		var d_lat := absf(lat - across)
		if d_lat > 250.0:
			continue
		var reach := sqrt(maxf(0.0, 250.0 * 250.0 - d_lat * d_lat))
		var s := along + _rng.range_f(-reach, reach)
		var lo := minf(ln.start, ln.end) + 20.0
		var hi := maxf(ln.start, ln.end) - 20.0
		if s < lo or s > hi:
			continue
		var x := s if ln.ax == "x" else lat
		var z := lat if ln.ax == "x" else s
		var d := Vector2(x - pl.x, z - pl.z).length()
		if d < 90.0 or d > 250.0 or seen_far(x, z):
			continue
		var blocked := false
		for o in ln.its:
			if absf(o.at - s) < o.half + 14.0:
				blocked = true
				break
		if blocked or _movers_within(x, z, 22.0) or ctx.sys.parked_near(x, z, null) != null:
			continue
		_add(ln, s, ln.vmax * 0.8)
		info["spawned"] += 1
		return true
	return false

func update(dt: float) -> void:
	if not _enabled or not (dt > 0.0):
		return
	_movers.clear()
	_sirens.clear()
	_people.clear()
	var pl := ctx.player
	for o in ctx.sys.vehicles:
		if o.parked:
			continue
		_movers.append(o)
		if o.is_police and o.light_state.get("siren", false):
			_sirens.append(o)
	for c in cars:
		_movers.append(c)
	for w in wrecks:
		if w.rest:
			_movers.append(w.v)
	_pcar = pl.vehicle if (pl.mode == "car" and pl.vehicle != null and absf(pl.vehicle.speed) > 12.0) else null
	if pl.mode == "foot" and pl.alive:
		_people.append_array([pl.pos.x, pl.pos.z, 1.4, 2.3])
	for p in ctx.peds:
		if not p.alive:
			continue
		if _road_band(p.pos.x, p.pos.z):
			_people.append_array([p.pos.x, p.pos.z, 1.2, 2.9])
	for a in ctx.actors:
		if a.get("kind") == "cop" and a.alive:
			_people.append_array([a.pos.x, a.pos.z, 1.2, 2.3])

	for i in range(recs.size() - 1, -1, -1):
		var t := recs[i]
		var v := t.v
		# the player has taken this car: it is theirs now
		if v.driver != null or pl.vehicle == v or not v.parked:
			_by_v.erase(v)
			recs.remove_at(i)
			cars.erase(v)
			continue
		# struck: a nudge is shrugged off, anything harder ends the journey
		if v.shoving:
			if Vector2(v.shove.x, v.shove.z).length() > 0.5:
				_crash(t)
				info["crashed"] += 1
				_by_v.erase(v)
				recs.remove_at(i)
				cars.erase(v)
				continue
			v.shove = Vector3.ZERO
			v.shoving = false
		if not _drive(t, dt):
			_remove_at(i)
			info["left"] += 1
	# struck cars stand where they stopped with their hazard lights on, and are cleared away unseen
	for i in range(wrecks.size() - 1, -1, -1):
		var w := wrecks[i]
		w.t += dt
		if w.v.driver != null or pl.vehicle == w.v:
			wrecks.remove_at(i)
			continue
		if not w.rest and w.t > 1.5 and absf(w.v.speed) < 0.15:
			w.v.parked = true   # at rest: no longer simulated
			w.rest = true
		if w.t > 12.0 and int(w.t * 2.0) != int((w.t - dt) * 2.0) and Vector2(w.v.pos.x - pl.pos.x, w.v.pos.z - pl.pos.z).length() > 50.0 and not seen(w.v.pos.x, w.v.pos.z):
			despawn(ctx.sys, w.v)
			wrecks.remove_at(i)
	if _roam and (ctx.frame % 30) == 11:
		for i in range(recs.size() - 1, -1, -1):
			var v := recs[i].v
			if recs[i].turn != null:
				continue
			if Vector2(v.pos.x - pl.pos.x, v.pos.z - pl.pos.z).length() > FAR_GONE and not seen_far(v.pos.x, v.pos.z):
				_remove_at(i)
				info["left"] += 1
				break
	_spawn_t -= dt
	if _spawn_t <= 0.0:
		_spawn_t = 0.7
		if recs.size() < _want:
			if not (_roam and _rng.chance(0.75) and _try_spawn_near()):
				_try_spawn()
