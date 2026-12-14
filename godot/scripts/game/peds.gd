class_name Peds
extends Node3D
## Pedestrians (port of src/game/peds.js and the level-of-detail half of src/characters/index.js update()): people walking the
## sidewalks in both directions, waiting at the kerb for the walk signal and crossing with it, standing in doorways, looking up
## at the screens, taking photographs, sitting on benches, queueing; they run from gunfire and can be hit or run over.
## A level lays out its own crowd (level.peds: lines to walk, single walkers, groups of two to four who keep together, standers,
## a pool of walkers who keep near the player). People far from the camera are stepped every second or fourth frame (with the
## time that has passed). Umbrellas are up in the looks the level names as wet (level.peds.umbrellas) or while it rains.
##
## Level of detail like the JS: within FAR_IN m a skinned GameCharacter (taken from a pool per variant), re-posed less often with
## distance and nobody outside the view posed at all; beyond that one instance of the far crowd (CrowdFar: a MultiMesh of
## baked poses, one draw per variant). A Ped is cheap data; only the near ones have a body.
##
## Usage:
##   var peds := Peds.new(); peds.name = "Peds"; add_child(peds)
##   peds.setup(ctx)                       # a GameCtx (collision, signals, events, sys, player, camera, level, rng)
##   or peds.setup_with({level=..., collision=..., signals=..., camera=...})  # a test without a whole GameCtx
##   each frame: peds.update(dt)
## Ped (the actor interface weapons.gd / wanted.gd / traffic.gd use): kind 'ped', alive, health, pos (feet), damage(amount, from),
## char (a GameCharacter while near, else null).
## Signals: queried through Signals.walk_for(sig, axis) (scripts/world/signals.gd) of the intersection whose centre is within 1 m of the
## kerb crossing; with no Signals object given everybody may cross (the stub: `walk_allowed(x, z, axis)` below, overridable with
## `walk_query: Callable`).

const FAR_IN := 46.0
const FAR_BACK := 41.0
const FAR_OUT := 250.0
const MID_SHADOW := 22.0
const BLOB_DIST := 34.0

class Cross extends RefCounted:
	var at: float = 0.0
	var half: float = 9.0
	var sig: Signals.Light = null
	var sig_known: bool = false
	var x: float = 0.0
	var z: float = 0.0

class Line extends RefCounted:
	var axis: String = "x"
	var lat: float = 0.0
	var k: float = 0.0
	var s0: float = 0.0
	var w: float = 1.0
	var stop: float = NAN
	var min_s: float = -1e9
	var max_s: float = 1e9
	var pool: bool = false
	var cross: Array[Cross] = []
	func lat_at(s: float) -> float:
		return lat + (k * (s - s0) if k != 0.0 else 0.0)

class Ped extends RefCounted:
	var kind: String = "ped"
	var alive: bool = true
	var health: float = 60.0
	var pos: Vector3 = Vector3.ZERO
	var heading: float = 0.0
	var state: String = "walk"      # walk | stand | flee | dead
	var speed: float = 0.0
	var walk: float = 1.2
	var line: Line = null
	var dir: int = 1
	var off: float = 0.0
	var wo: float = 0.0
	var lead: Ped = null
	var lag: float = 0.0
	var flee_until: float = 0.0
	var tier: int = 1
	var acc: float = 0.0
	var i: int = 0
	var v_wet: int = 0
	var v_dry: int = 0
	var variant: int = 0
	var blocked: float = 0.0
	var ghost: float = 0.0
	var at_door: bool = false
	var shop_until: float = 0.0
	var pool: bool = false
	var pose: String = ""
	var seat_h: float = 0.0
	var fixed: bool = false
	var driver: bool = false
	var anim: CharAnim.State
	var char: GameCharacter = null
	var far: bool = true
	var far_frame: int = 0
	var far_vis: bool = false
	var far_phase_dt: float = 0.0
	var scale_y: float = 1.0
	var scale_xz: float = 1.0
	var owner_peds: Peds
	var target: CollisionWorld.Target = null
	var dead_t: float = 0.0
	func damage(amount: float, from: Variant = null) -> void:
		owner_peds.damage_ped(self, amount, from)
	## the JS ped.char.pos (so `ped.char.pos` style code keeps working with the Ped itself)
	var heading_now: float:
		get:
			return heading

var peds: Array[Ped] = []
var ctx: GameCtx = null
var level: Dictionary = {}
var collision: CollisionWorld = null
var signals: Signals = null
var events: GameEvents = null
var sys: VehicleSys = null
var camera: Camera3D = null
var player: Player = null
var crowd: CrowdFar = null
var chars_root: Node3D = null
var walk_query: Callable = Callable()   # (x, z, axis: String) -> int, replaces the Signals lookup
var wet_override: int = -1              # 1 / 0: force the wet / dry look; -1: from rf_rain / the level's wet looks
var tod_name: String = "night"          # set by the owner when the time of day changes (the level's wet looks are named)
var rain: float = 0.0                   # the weather's rain amount (the owner sets it; > 0.2: umbrellas up)
var near_count: int = 0
var far_count: int = 0
var time: float = 0.0

var _rng := RandomNumberGenerator.new()
var _count: int = 50
var _serial: int = 0
var _frame: int = 0
var _umbrellas: Array = []
var _dry: Array = []
var _n_var: int = GameCharacter.PED_BASE
var _lines: Array[Line] = []
var _pool_lines: Array[Line] = []
var _streets: Array = []
var _alleys: Array = []
var _curb_h: float = 0.15
var _start: Vector3 = Vector3.ZERO
var _door: Vector3 = Vector3.ZERO
var _path: Array = []
var _was_wet: bool = false
var _sirens: bool = false
var _fast: Array[Vehicle] = []
var _lp: Dictionary = {}
var _char_pool: Dictionary = {}          # variant -> Array[GameCharacter]
var _dead_chars: Array[Ped] = []
var _last_sim_ms: float = 0.0
var _last_lod_ms: float = 0.0
var _phone_mat: StandardMaterial3D

func setup(p_ctx: GameCtx) -> void:
	ctx = p_ctx
	setup_with({"level": ctx.level, "collision": ctx.collision, "signals": ctx.signals, "events": ctx.events, "sys": ctx.sys, "camera": ctx.camera, "player": ctx.player, "seed": 7})

## opts: level (required), collision, signals, events, sys, camera, player, count, seed
func setup_with(o: Dictionary) -> void:
	level = o["level"]
	collision = o.get("collision", null)
	signals = o.get("signals", null)
	events = o.get("events", null)
	sys = o.get("sys", null)
	camera = o.get("camera", null)
	player = o.get("player", null)
	_rng.seed = int(o.get("seed", 7))
	CharData.ensure()
	_umbrellas = GameCharacter.ped_umbrellas()
	_dry = GameCharacter.ped_dry()
	_streets = level.get("streets", [])
	_alleys = level.get("alleys", [])
	_curb_h = float(level.get("curbH", 0.15))
	var sp: Dictionary = level.get("spawn", {})
	var pl: Dictionary = sp.get("player", {"x": 0, "z": 0})
	_start = Vector3(pl["x"], 0, pl["z"])
	var door: Dictionary = (level.get("store", {}) as Dictionary).get("door", {"x": 1e6, "z": 1e6})
	_door = Vector3(door["x"], 0, door["z"])
	_path = sp.get("robberPath", [])
	_lp = level.get("peds", {})
	_count = int(o.get("count", _lp.get("count", 50)))
	crowd = CrowdFar.new()
	crowd.name = "FarCrowd"
	crowd.capacity_hint = maxi(16, _count / maxi(1, _n_var) * 3)
	add_child(crowd)
	chars_root = Node3D.new()
	chars_root.name = "NearPeople"
	add_child(chars_root)
	_build_lines()
	_layout()
	_was_wet = _rainy()
	if events != null:
		events.shot.connect(_on_shot)
		events.weapon_hit_person.connect(_on_hit_person)

# ---- where people walk -------------------------------------------------------------------------------------
func _build_lines() -> void:
	var z_streets: Array = []
	var x_streets: Array = []
	for s in _streets:
		if s["axis"] == "z":
			z_streets.append(s)
		else:
			x_streets.append(s)
	var P: Dictionary = level.get("playable", {"minX": -1e4, "maxX": 1e4, "minZ": -1e4, "maxZ": 1e4})
	var defs: Array = []
	if _lp.has("lines"):
		defs = _lp["lines"]
	for l: Dictionary in defs:
		var L := Line.new()
		L.axis = l["axis"]
		L.lat = float(l["lat"])
		L.k = float(l.get("k", 0.0))
		L.s0 = float(l.get("s0", 0.0))
		L.w = float(l["w"])
		L.stop = float(l["stop"]) if l.has("stop") and l["stop"] != null else NAN
		L.min_s = float(l.get("min", P["minX"] if L.axis == "x" else P["minZ"]))
		L.max_s = float(l.get("max", P["maxX"] if L.axis == "x" else P["maxZ"]))
		L.pool = bool(l.get("pool", false))
		var at := float(l.get("at", 0.0))
		# (a path in a park crosses no street; a line only crosses the streets that reach it)
		if not l.get("park", false):
			for s: Dictionary in (z_streets if L.axis == "x" else x_streets):
				if at >= float(s["from"]) - 1.0 and at <= float(s["to"]) + 1.0:
					var c := Cross.new()
					c.at = float(s["c"])
					c.half = float(s["half"])
					c.x = float(s["c"]) if L.axis == "x" else at
					c.z = at if L.axis == "x" else float(s["c"])
					L.cross.append(c)
		_lines.append(L)
		if L.pool:
			_pool_lines.append(L)

func _in_road(x: float, z: float) -> bool:
	for s: Dictionary in _streets:
		if absf((z if s["axis"] == "x" else x) - float(s["c"])) <= float(s["half"]):
			return true
	return false

func ground_y(x: float, z: float) -> float:
	if collision != null and collision.terrain != null:
		return collision.ground_height(x, z)
	if _in_road(x, z):
		return 0.0
	for a: Dictionary in _alleys:
		if absf(x - float(a["c"])) <= float(a["half"]) and z >= float(a["from"]) and z <= float(a["to"]):
			return 0.0
	return _curb_h

func _near_path(x: float, z: float) -> float:
	var best := 1e9
	for i in range(_path.size() - 1):
		var ax: float = _path[i][0]
		var az: float = _path[i][1]
		var bx: float = float(_path[i + 1][0]) - ax
		var bz: float = float(_path[i + 1][1]) - az
		var t := clampf(((x - ax) * bx + (z - az) * bz) / (bx * bx + bz * bz if bx * bx + bz * bz != 0.0 else 1.0), 0.0, 1.0)
		best = minf(best, Vector2(x - ax - bx * t, z - az - bz * t).length())
	return best

func _opening_clear(x: float, z: float) -> bool:
	return Vector2(x - _start.x, z - _start.z).length() > 6.5 and Vector2(x - _door.x, z - _door.z).length() > 6.5

func _rainy() -> bool:
	if wet_override >= 0:
		return wet_override == 1
	if rain > 0.2:
		return true
	var wets: Array = _lp.get("umbrellas", [])
	return _lp.is_empty() or not _lp.has("umbrellas") or wets.has(tod_name)

# ---- spawning ------------------------------------------------------------------------------------------------
func _rand() -> float:
	return _rng.randf()

func _spawn(x: float, z: float, heading: float, more: Dictionary = {}) -> Ped:
	if not more.get("force", false) and (peds.size() >= _count or not _opening_clear(x, z)):
		return null
	var cx := x
	var cz := z
	if not more.get("fixed", false) and collision != null:
		var r := collision.resolve_circle(Vector2(x, z), 0.33, ground_y(x, z), 1.8)
		cx = r.pos.x
		cz = r.pos.y
	var i := _serial
	_serial += 1
	var p := Ped.new()
	p.owner_peds = self
	p.i = i
	p.v_wet = _umbrellas[(i / 3) % _umbrellas.size()] if (not _umbrellas.is_empty() and i % 3 == 1) else (i * 7 + 3) % _n_var
	p.v_dry = _dry[p.v_wet]
	p.variant = p.v_wet if _rainy() else p.v_dry
	p.pos = Vector3(cx, ground_y(cx, cz), cz)
	p.heading = heading
	p.walk = 1.2 + 0.45 * _rand()
	p.wo = 1.5 * _rand()
	p.state = more.get("state", "walk")
	p.fixed = more.get("fixed", false)
	p.driver = more.get("driver", false)
	p.line = more.get("line", null)
	p.dir = more.get("dir", 1)
	p.off = more.get("off", 0.0)
	p.anim = CharAnim.new_state(float(i) * 1.618 + p.variant)
	var spec: Dictionary = (CharData.index["specs"]["peds"] as Array)[p.variant]
	var hsc := float(spec.get("build", {}).get("height", 1.0))
	p.scale_y = hsc * (0.965 + 0.07 * GameCharacter._hash1(float(i)))
	p.scale_xz = p.scale_y * (0.95 + 0.1 * GameCharacter._hash1(float(i) + 0.5))
	peds.append(p)
	if collision != null:
		p.target = collision.add_target("character", p, func() -> Dictionary:
			if not p.alive:
				return {}
			return {"x": p.pos.x, "z": p.pos.z, "r": 0.35, "y0": p.pos.y, "y1": p.pos.y + 1.8 * p.scale_y})
	if ctx != null:
		ctx.peds.append(p)
		ctx.register(p)
	return p

func _walker(L: Line, s: float, dir: int, off: Variant = null) -> Ped:
	var o: float = (_rand() * 2.0 - 1.0) * L.w if off == null else float(off)
	var x := s if L.axis == "x" else L.lat_at(s) + o
	var z := L.lat_at(s) + o if L.axis == "x" else s
	var h := dir * PI / 2.0 if L.axis == "x" else (0.0 if dir > 0 else PI)
	var p := _spawn(x, z, h, {"line": L, "dir": dir, "off": o})
	if p != null:
		p.speed = p.walk
		p.anim.speed = p.walk
	return p

func _stander(x: float, z: float, heading: float, pose: String, seat_h: float) -> Ped:
	if _near_path(x, z) < 0.95:
		return null
	var p := _spawn(x, z, heading, {"state": "stand", "fixed": pose == "sit"})
	if p != null:
		p.anim.speed = 0.0
		p.pose = pose
		if seat_h > 0.0:
			p.seat_h = seat_h
	return p

# one of a group of n walking together: two abreast, the third and fourth a pace behind; they keep to the first one's pace
func _member(L: Line, s: float, dir: int, n: int, j: int, st: Dictionary) -> void:
	var lag := (j >> 1) * 0.95
	var o := clampf(float(st["go"]) + (0.06 if (n == 3 and j == 2) else (0.36 if (j & 1) else -0.36)), -L.w, L.w)
	var p := _walker(L, s - dir * lag, dir, o)
	if p == null:
		return
	p.walk = float(st["walk"])
	p.speed = p.walk
	p.anim.speed = p.walk
	if st["lead"] != null:
		p.lead = st["lead"]
		p.lag = lag
	else:
		st["lead"] = p

func _layout() -> void:
	if _lp.is_empty():
		return
	var plan: Array[Callable] = []
	for w: Array in _lp.get("walkers", []):
		plan.append(func() -> void: _walker(_lines[int(w[0])], float(w[1]), int(w[2])))
	for g: Array in _lp.get("groups", []):
		var L := _lines[int(g[0])]
		var st := {"lead": null, "walk": 1.0 + 0.3 * _rand(), "go": (_rand() * 2.0 - 1.0) * maxf(0.0, L.w - 0.5)}
		for j in int(g[3]):
			plan.append(func() -> void: _member(L, float(g[1]), int(g[2]), int(g[3]), j, st))
	for s: Array in _lp.get("standers", []):
		plan.append(func() -> void: _stander(float(s[0]), float(s[1]), float(s[2]), String(s[3]) if s[3] != null else "", float(s[4]) if s[4] != null else 0.0))
	# a smaller population is the same layout thinned evenly, not its first N entries
	var n := plan.size()
	var keep := mini(_count, n)
	for i in n:
		if floori((i + 1) * keep / float(n)) > floori(i * keep / float(n)):
			plan[i].call()
	# a big level's pool: walkers who keep near the player (see update)
	for w: Array in _lp.get("pool", []):
		if _count > n:
			var p := _walker(_lines[int(w[0])], float(w[1]), int(w[2]))
			if p != null:
				p.pool = true

# ---- hits, running away -------------------------------------------------------------------------------------
func damage_ped(p: Ped, amount: float, from: Variant) -> void:
	if not p.alive:
		return
	p.health -= amount
	if p.health <= 0.0:
		_kill(p, from)
		var by_player := false
		if player != null:
			by_player = from == player or (from is Object and (from as Object).get("driver") == player)
		if by_player and events != null:
			events.bystander_hit.emit(p.pos)
	else:
		if p.char != null:
			p.char.play("hit", from)
		else:
			p.anim.hit_t = 0.0
		_flee(p, p.pos.x - sin(p.heading), p.pos.z - cos(p.heading), 14.0)

func _kill(p: Ped, from: Variant) -> void:
	p.alive = false
	p.state = "dead"
	p.far = false
	if p.char == null:
		_acquire(p)
	p.char.play("die", from)
	p.char.set_state("dead")
	_dead_chars.append(p)
	if events != null:
		events.sound.emit("scream", p.pos)

func _flee(p: Ped, from_x: float, from_z: float, seconds: float) -> void:
	p.pose = ""
	if p.char != null:
		p.char.pose = ""
		p.char.set_phone(false)
	p.lead = null   # whatever they were doing, and whoever they were with
	if p.line == null or p.state == "stand":   # someone who was standing joins the nearest sidewalk line and runs along it
		var best: Line = _lines[0]
		var bd := 1e9
		for L in _lines:
			var sL := p.pos.x if L.axis == "x" else p.pos.z
			var d := absf((p.pos.z if L.axis == "x" else p.pos.x) - L.lat_at(sL)) + maxf(0.0, maxf(L.min_s - sL, sL - L.max_s))
			if d < bd:
				bd = d
				best = L
		p.line = best
		var sp := p.pos.x if best.axis == "x" else p.pos.z
		p.off = clampf((p.pos.z if best.axis == "x" else p.pos.x) - best.lat_at(sp), -best.w, best.w)
	var L2 := p.line
	var s := p.pos.x if L2.axis == "x" else p.pos.z
	var fr := from_x if L2.axis == "x" else from_z
	if absf(s - fr) > 0.5:
		p.dir = 1 if s > fr else -1
	p.state = "flee"
	p.flee_until = maxf(p.flee_until, time + seconds)

## the driver of a car the player has just taken: put out beside it, screams, and runs for it along the nearest sidewalk
func driver_out(x: float, z: float, heading: float, from_x: float, from_z: float) -> Ped:
	var p := _spawn(x, z, heading, {"force": true, "state": "stand", "driver": true})
	if p == null:
		return null
	if events != null:
		events.sound.emit("scream", p.pos)
	_flee(p, from_x, from_z, 16.0)
	return p

func _on_hit_person(target: Object, weapon: String) -> void:
	if not (level.get("brand") != null) or (weapon != "fists" and weapon != "knife"):
		return
	var at: Vector3 = target.get("pos") if target.get("pos") is Vector3 else Vector3.ZERO
	for p in peds:
		if p != target and p.alive and not p.driver and Vector2(p.pos.x - at.x, p.pos.z - at.z).length() < 9.0:
			_flee(p, at.x, at.z, 8.0)

func _on_shot(pos: Vector3, _dir: Vector3, _by: String) -> void:
	on_shot(pos)

## gunfire at pos: everybody within 55 m runs
func on_shot(pos: Vector3) -> void:
	var screams := 0
	for p in peds:
		if not p.alive:
			continue
		var d := Vector2(p.pos.x - pos.x, p.pos.z - pos.z).length()
		if d < 55.0:
			if not (level.get("brand") != null) and p.state != "flee" and d < 30.0 and screams < 6:
				screams += 1
				if events != null:
					events.sound.emit("scream", p.pos)
			_flee(p, pos.x, pos.z, 10.0 + _rand() * 6.0)

func _umbrellas_up(wet: bool) -> void:
	_was_wet = wet
	for p in peds:
		if not p.alive:
			continue
		var v: int = p.v_wet if wet else p.v_dry
		if v != p.variant:
			p.variant = v
			if p.char != null:
				p.char.set_variant(v)

# ---- the pool: someone far behind the camera, out of sight, is moved to a pavement ahead of it, out of sight --------------
func _in_sight(x: float, z: float) -> bool:
	if camera == null:
		return true
	var cam := camera.global_position
	var dx := x - cam.x
	var dz := z - cam.z
	var d := Vector2(dx, dz).length()
	if d < 40.0:
		return true
	var fwd := -camera.global_transform.basis.z
	if dx * fwd.x + dz * fwd.z < d * 0.3:
		return false
	if collision == null:
		return true
	return collision.line_of_sight(Vector3(cam.x, maxf(ground_y(cam.x, cam.z) + 1.7, cam.y), cam.z), Vector3(x, ground_y(x, z) + 1.6, z))

func _relocate(p: Ped) -> bool:
	var cam := camera.global_position
	for tries in 10:
		var L: Line = _pool_lines[_rng.randi() % _pool_lines.size()]
		var along := cam.x if L.axis == "x" else cam.z
		var across := cam.z if L.axis == "x" else cam.x
		if absf(L.lat - across) > 200.0:
			continue
		var s := along + (-1.0 if _rand() < 0.5 else 1.0) * (60.0 + _rand() * 150.0)
		if s < L.min_s or s > L.max_s:
			continue
		var o := (_rand() * 2.0 - 1.0) * L.w
		var x := s if L.axis == "x" else L.lat_at(s) + o
		var z := L.lat_at(s) + o if L.axis == "x" else s
		var d := Vector2(x - cam.x, z - cam.z).length()
		if d < 70.0 or d > 230.0 or _in_sight(x, z):
			continue
		p.pos = Vector3(x, ground_y(x, z), z)
		p.line = L
		p.off = o
		p.dir = 1 if _rand() < 0.5 else -1
		p.state = "walk"
		p.lead = null
		p.speed = p.walk
		p.heading = p.dir * PI / 2.0 if L.axis == "x" else (0.0 if p.dir > 0 else PI)
		return true
	return false

# ---- the walk signal -------------------------------------------------------------------------------------
func walk_allowed(x: float, z: float, axis: String) -> int:
	if walk_query.is_valid():
		return int(walk_query.call(x, z, axis))
	if signals == null:
		return 1
	var sig := signals.at(x, z, 1.0)
	return Signals.walk_for(sig, axis) if sig != null else 1

func _walk_state(c: Cross, axis: String) -> int:
	if walk_query.is_valid():
		return int(walk_query.call(c.x, c.z, axis))
	if signals == null:
		return 1
	if not c.sig_known:
		c.sig_known = true
		c.sig = null
		for s in signals.lights:
			if absf(s.x - c.x) < 1.0 and absf(s.z - c.z) < 1.0:
				c.sig = s
				break
	return Signals.walk_for(c.sig, axis) if c.sig != null else 1

# ---- the update ---------------------------------------------------------------------------------------------
func update(dt: float) -> void:
	if dt <= 0.0:
		return
	_frame += 1
	time += dt
	var cam_pos := camera.global_position if camera != null else Vector3.ZERO
	var t0 := Time.get_ticks_usec()
	if _frame % 30 == 7 and _rainy() != _was_wet:
		_umbrellas_up(not _was_wet)
	if not _pool_lines.is_empty() and camera != null and _frame % 6 == 3:   # a few of the pool each time: the far ones, out of sight
		var moved := 0
		var k := (_frame / 6) % 4
		while k < peds.size() and moved < 3:
			var p := peds[k]
			k += 4
			if not p.pool or not p.alive or p.state == "flee":
				continue
			if Vector2(p.pos.x - cam_pos.x, p.pos.z - cam_pos.z).length_squared() < 260.0 * 260.0:
				continue
			if not _in_sight(p.pos.x, p.pos.z):
				if _relocate(p):
					p.anim.has_last = false
				moved += 1
	_fast.clear()
	var pl_foot := false
	if sys != null:
		for v in sys.vehicles:
			if not v.parked and absf(v.speed) >= 4.5:
				_fast.append(v)
		if _frame % 20 == 1:
			_sirens = false
			for v in sys.vehicles:
				if v.is_police and v.light_state.get("siren", false):
					_sirens = true
					break
	if player != null:
		pl_foot = player.mode == "foot"
	var pl_pos := player.pos if player != null else Vector3(1e9, 0, 1e9)
	for k in peds.size():
		var p := peds[k]
		if not p.alive:
			continue
		# too far to be seen: the characters module decides what is drawn; here, how often somebody is stepped
		if (_frame + k) % 16 == 0 and camera != null:
			var d2 := cam_pos.distance_squared_to(p.pos)
			p.tier = 1 if (d2 < 1600.0 or (p.state == "flee" and d2 < 8100.0)) else (2 if d2 < 10000.0 else 4)
		var sdt := dt
		if p.tier > 1:
			p.acc += dt
			if (_frame + k) % p.tier != 0:
				continue
			sdt = p.acc
			p.acc = 0.0
		_sim(p, k, sdt, pl_foot, pl_pos)
	_last_sim_ms = (Time.get_ticks_usec() - t0) / 1000.0
	t0 = Time.get_ticks_usec()
	_lod(dt, cam_pos)
	_last_lod_ms = (Time.get_ticks_usec() - t0) / 1000.0

func _sim(p: Ped, k: int, dt: float, pl_foot: bool, pl_pos: Vector3) -> void:
	var pos := p.pos
	# One glance per encounter. Keep the larger release radius so walking alongside
	# a pedestrian doesn't keep restarting the reaction.
	var a := p.anim
	var delta := pl_pos - pos
	var range_sq := delta.x * delta.x + delta.z * delta.z
	a.look_target = 0.0
	if range_sq > 49.0:
		a.noticed = false
	if p.pose == "" and p.state != "flee" and range_sq > 0.16 and range_sq < (16.0 if pl_foot else 36.0):
		var angle := CharMath.wrap_pi(atan2(delta.x, delta.z) - p.heading)
		if not a.noticed and absf(angle) < 1.45:
			a.noticed = true
			a.glance_end = time + 0.6 + (k % 6) * 0.13
		if a.glance_end > time and absf(angle) < 1.95:
			a.look_target = clampf(angle, -0.89, 0.89)
	if p.state == "flee" and time > p.flee_until:
		p.state = "walk"
	if p.state != "stand" and p.line != null:
		var L := p.line
		var ax := L.axis == "x"
		var s := pos.x if ax else pos.z
		var running := p.state == "flee"
		if s > L.max_s and p.dir > 0:
			p.dir = -1
		elif s < L.min_s and p.dir < 0:
			p.dir = 1
		var top := 4.6 if running else p.walk
		if not running and not is_nan(L.stop) and p.lead == null and p.i % 3 != 0:
			var at_door := absf(s - L.stop - p.off * 2.5) < 0.85
			if at_door and not p.at_door:
				p.shop_until = time + 2.0 + (p.i % 6)
			p.at_door = at_door
			if at_door and time < p.shop_until:
				top = 0.0
		var ld := p.lead   # walking with somebody: their direction, their pace, a place beside or just behind them
		if ld != null and not running:
			if not ld.alive or ld.state != "walk" or ld.line != L:
				p.lead = null
			else:
				var ls := ld.pos.x if ax else ld.pos.z
				p.dir = ld.dir
				top = maxf(0.0, minf(p.walk * 1.6, ld.speed + (ls - p.dir * p.lag - s) * p.dir * 1.5))
		for cr in L.cross:
			var d := (cr.at - s) * p.dir   # to the middle of the street ahead
			if d < -cr.half - 0.5 or d > cr.half + 0.9 + p.wo:
				continue
			var walk := _walk_state(cr, "x" if ax else "z")
			# at the kerb: wait for the walk signal (someone running from gunfire stops there too, rather than run out under the cars)
			if d > cr.half + 0.25:
				if walk != 1 or _sirens:
					top = 0.0
			elif walk != 1 and not running:
				top = p.walk * 1.35   # caught in the road as it changes: hurry
			break
		p.speed += (top - p.speed) * minf(1.0, dt * (7.0 if top == 0.0 else 4.0))
		var la := L.lat_at(s + p.dir * 2.5) + p.off
		var tx := s + p.dir * 2.5 if ax else la
		var tz := la if ax else s + p.dir * 2.5
		p.heading += CharMath.wrap_pi(atan2(tx - pos.x, tz - pos.z) - p.heading) * minf(1.0, dt * (6.0 if p.speed > 0.2 else 2.0))
		if p.speed > 0.03:
			var cx := pos.x + sin(p.heading) * p.speed * dt
			var cz := pos.z + cos(p.heading) * p.speed * dt
			if time < p.ghost:
				pass   # squeezing past a car that stopped across the way
			elif collision != null and (running or (p.tier < 4 and (_frame + k) % (p.tier * 3) == 0)):   # (beyond 100 m nobody is tested against the street furniture)
				var hit := collision.resolve_circle(Vector2(cx, cz), 0.33, pos.y, 1.8)
				cx = hit.pos.x
				cz = hit.pos.y
				if hit.hit and hit.tag == "vehicle" and _in_road(pos.x, pos.z):
					p.blocked += dt if running else 3.0 * dt
					if p.blocked > 0.9:
						p.blocked = 0.0
						p.ghost = time + 2.5
				else:
					p.blocked = 0.0
			if pl_foot:
				var dx := cx - pl_pos.x
				var dz := cz - pl_pos.z
				var d2 := dx * dx + dz * dz
				if d2 < 0.72 and d2 > 1e-4:
					var dd := sqrt(d2)
					var pp := (0.85 - dd) / dd
					cx += dx * pp
					cz += dz * pp
			pos.x = cx
			pos.z = cz
			pos.y += (ground_y(pos.x, pos.z) - pos.y) * minf(1.0, dt * 15.0)
			p.pos = pos
		p.anim.speed = p.speed
	# run over?
	for v in _fast:
		var ddx := p.pos.x - v.pos.x
		var ddz := p.pos.z - v.pos.z
		if ddx * ddx + ddz * ddz > 16.0:
			continue
		var sh := sin(v.heading)
		var ch := cos(v.heading)
		var fwd := ddx * sh + ddz * ch
		var side := ddx * ch - ddz * sh
		if absf(fwd) < float(v.dims["length"]) / 2.0 + 0.2 and absf(side) < float(v.dims["width"]) / 2.0 + 0.2:
			damage_ped(p, 100.0, v)
			if events != null:
				events.sound.emit("crash_light", p.pos)
			break

# ---- level of detail --------------------------------------------------------------------------------------------
func _lod(dt: float, cam_pos: Vector3) -> void:
	near_count = 0
	far_count = 0
	if camera == null:
		return
	crowd.update()
	crowd.begin_frame()
	for k in peds.size():
		var p := peds[k]
		var dist := cam_pos.distance_to(p.pos)
		var dead := not p.alive
		var far := p.far
		if dead:
			far = false
		elif not far and dist > FAR_IN:
			far = true
		elif far and dist < FAR_BACK:
			far = false
		if far != p.far:
			p.far = far
			if far:
				_release(p)
			else:
				_acquire(p)
		if far:
			far_count += 1
			if dist >= FAR_OUT or not crowd.frames_ready(p.variant):
				continue
			p.far_phase_dt += dt
			var in_view := dist < 6.0 or camera.is_position_in_frustum(p.pos + Vector3(0, 0.9, 0))
			var step := 8 if not in_view else (3 if dist > 110.0 else (2 if dist > 70.0 else 1))
			if (_frame + k) % step == 0 or not p.far_vis:
				var a := p.anim
				var spd := absf(a.speed)
				a.spd_s = spd
				if spd > 0.15:
					a.phase += p.far_phase_dt * spd / minf(3.7, 0.9 + 0.45 * spd)
					p.far_frame = int(roundf(CharMath.frac(a.phase) * CrowdFar.WALK_FRAMES)) % CrowdFar.WALK_FRAMES
				else:
					p.far_frame = CrowdFar.FRAME_SIT if p.pose == "sit" else CrowdFar.FRAME_STAND
				p.far_phase_dt = 0.0
				p.far_vis = true
			if in_view or dist < 12.0:
				crowd.place(p.variant, p.pos, p.heading, p.scale_xz, p.scale_y, p.far_frame)
			continue
		# near: a skinned character
		near_count += 1
		var c := p.char
		if c == null:
			continue
		var in_view2 := dist < 6.0 or camera.is_position_in_frustum(p.pos + Vector3(0, 0.9, 0))
		var vis := in_view2 and dist < (140.0 if dead else FAR_OUT)
		if c.visible != vis:
			c.visible = vis
		c.position = p.pos
		c.heading = p.heading
		if not vis:
			continue
		var every := 3 if dist > 30.0 else (2 if dist > 16.0 else 1)
		if p.anim.speed == 0.0 and p.anim.spd_s < 0.05 and p.anim.hit_t > 1.0 and not dead:
			every = 2 if dist < 8.0 else 4
		c.every = every
		c.set_shadow(dist < MID_SHADOW)
		c.set_phone(c.pose == "photo" and dist < 30.0 and absf(p.anim.speed) < 0.2)
		c.update(dt)
	crowd.end_frame()
	# a corpse the camera has long left is put away
	while _dead_chars.size() > 40:
		var old: Ped = _dead_chars.pop_front()
		if old.char != null:
			_release_char(old)

func _acquire(p: Ped) -> void:
	if p.char != null:
		return
	var list: Array = _char_pool.get(p.variant, [])
	var c: GameCharacter = null
	if not list.is_empty():
		c = list.pop_back()
	else:
		c = GameCharacter.new("ped", p.variant)
		c.auto_update = false
	c.attach_anim(p.anim, p.i)
	c.pose = p.pose
	c.seat_h = p.seat_h
	c.state = "dead" if not p.alive else "normal"
	c.visible = true
	c.position = p.pos
	c.heading = p.heading
	c.body_yaw = p.heading
	c.rotation.y = p.heading
	c.snap_yaw()
	chars_root.add_child(c)
	p.char = c

func _release(p: Ped) -> void:
	if p.char != null:
		_release_char(p)

func _release_char(p: Ped) -> void:
	var c := p.char
	p.char = null
	if c.get_parent() != null:
		c.get_parent().remove_child(c)
	c.set_phone(false)
	var list: Array = _char_pool.get(c.variant, [])
	list.append(c)
	_char_pool[c.variant] = list

## Break the reference cycles of the people (a Ped holds its ray target, whose callable holds the Ped; a follower holds its
## leader) so they are freed when the game ends.
func _exit_tree() -> void:
	for p in peds:
		if p.target != null and collision != null:
			collision.remove_target(p.target)
		p.target = null
		p.lead = null
		p.line = null
		p.char = null
	peds.clear()
	# bodies waiting in the pool are not in the tree, so nothing else frees them
	for list: Array in _char_pool.values():
		for c: GameCharacter in list:
			if is_instance_valid(c) and c.get_parent() == null:
				c.free()
	_char_pool.clear()
	if ctx != null:
		ctx.peds.clear()

func stats() -> Dictionary:
	var cs := crowd.stats()
	return {"peds": peds.size(), "near": near_count, "far": far_count, "far_instances": cs["instances"], "far_tris": cs["tris"], "baked": cs["variants"], "sim_ms": _last_sim_ms, "lod_ms": _last_lod_ms}
