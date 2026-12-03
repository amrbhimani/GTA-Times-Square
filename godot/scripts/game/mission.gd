class_name MissionRunner
extends Node
## Port of src/game/mission.js: the mission runner. It interprets mission data (godot/data_missions/<id>.json, the JSON form of
## src/data/missions/*.js): a cast, steps with entry actions, a completion condition (`until`) and failure conditions (`fail`).
## New condition and action names are added to the two tables (CONDITIONS / ACTIONS below, plus `conditions` / `actions` that a
## mission-specific script can fill in); missions themselves stay pure data.
##
## The game opens in free roam (phase "roam"): the player is live, there is no objective and the mission's steps have not begun.
## start() begins the mission from the title or from free roam.
##   title -> roam -> playing -> complete        (failed from roam, playing or complete)
##
## Wiring (all optional except player):
##   var m := MissionRunner.new(); add_child(m)
##   m.player = player; m.hud = hud; m.wanted = wanted; m.downed = downed; m.events = GameEvents.instance()
##   m.spawn_actor = func(c: Dictionary, at: Dictionary) -> Object: ...   # returns an actor (see weapons.gd's actor interface:
##                                                                      #  alive, active, kind, pos, heading, health, damage())
##   m.spawn_vehicle = func(c: Dictionary, at: Dictionary) -> Vehicle: ...
##   m.load_mission("res://data_missions/free_roam.json"); m.begin()    # begin() builds the cast; then roam() or start()
##   each frame: m.update(dt)
## `live` is what Weapons.live_check / GameCtx.mission_live follow.

signal phase_changed(phase: String, info: Dictionary)
signal step_changed(step_id: String)
signal cue(name: String)
signal restart_requested(into_mission: bool)

var data: Dictionary = {"id": "", "title": "", "cast": [], "steps": [], "failOn": {}, "complete": {"title": "", "sub": ""}}
var phase: String = "title"
var step_index: int = -1
var step_t: float = 0.0
var marked: String = ""
var fail_reason: String = ""
var failed_in: String = ""
var failed_from: String = ""
var used: bool = false
var log: Array[Dictionary] = []
## id -> {actor: Object} or {vehicle: Vehicle}
var cast: Dictionary = {}
var clock: float = 0.0

var player: Player
var hud: Hud
var wanted: Object
var downed: Object
var events: GameEvents
var level: Dictionary = {}
var collision: CollisionWorld
var spawn_actor: Callable = Callable()
var spawn_vehicle: Callable = Callable()
## extra conditions / actions from a mission-specific script: name -> Callable(value_or_dict) -> bool / void
var conditions: Dictionary = {}
var actions: Dictionary = {}
## "retry" pressed this frame (the owner sets it from its input; Enter on the failed screen)
var retry_pressed: bool = false
var markers_provider: Callable = Callable()

var live: bool:
	get:
		return phase == "roam" or phase == "playing" or phase == "complete"

var step: Dictionary:
	get:
		var s: Array = data.steps
		return s[step_index] if step_index >= 0 and step_index < s.size() else {}

func load_mission(path: String) -> bool:
	var f := FileAccess.open(path, FileAccess.READ)
	if f == null:
		push_warning("MissionRunner: cannot open " + path)
		return false
	var parsed: Variant = JSON.parse_string(f.get_as_text())
	if not (parsed is Dictionary):
		push_warning("MissionRunner: bad json " + path)
		return false
	set_data(parsed)
	return true

func set_data(d: Dictionary) -> void:
	data = {"id": "", "title": "", "cast": [], "steps": [], "failOn": {}, "complete": {"title": "", "sub": ""}}
	data.merge(d, true)

## Build the cast that is there from the start (cast entries with onStart appear when the mission starts).
func begin() -> void:
	for c: Dictionary in data.cast:
		if not c.get("onStart", false):
			_spawn_cast(c)

func _emit(info: Dictionary = {}) -> void:
	phase_changed.emit(phase, info)
	if events != null:
		events.mission.emit(phase, String(info.get("reason", "")))

func roam() -> void:
	if phase != "title":
		return
	phase = "roam"
	player.enabled = true
	if hud != null:
		hud.set_shown(true)
		hud.objective("")
	_emit()

func start() -> void:
	if phase != "title" and phase != "roam":
		return
	phase = "playing"
	used = true
	for c: Dictionary in data.cast:
		if c.get("onStart", false):
			_spawn_cast(c)
	player.enabled = true
	if hud != null:
		hud.set_shown(true)
	_goto(0)
	_emit({"id": data.id})

func fail(kind: String) -> void:
	if not live:
		return
	failed_in = "mission" if phase == "playing" else "roam"
	failed_from = phase
	phase = "failed"
	fail_reason = kind
	player.enabled = false
	var again := "Press Enter to try again" if failed_in == "mission" else "Press Enter to continue"
	# killed or arrested: the DOWN / BOOKED screen (downed.gd) takes it from here; in free roam it ends in a respawn
	if (kind == "killed" or kind == "arrested") and downed != null:
		downed.call("start", "down" if kind == "killed" else "booked", failed_in == "mission")
	elif hud != null:
		var fo: Dictionary = data.failOn
		hud.banner(String(fo.get(kind, "MISSION FAILED")), kind if not fo.has(kind) else again, 0.0)
	_emit({"reason": kind})

## Back out in the world after a DOWN or BOOKED in free roam (he has been put back on his feet somewhere else).
func resume() -> void:
	if phase != "failed" or failed_in != "roam":
		return
	phase = "complete" if failed_from == "complete" else "roam"
	fail_reason = ""
	_emit()

## Reload into a clean world (the owner decides how: this only says so). into_mission: back into the mission.
func restart(into_mission: bool = false) -> void:
	restart_requested.emit(into_mission)

func marked_pos() -> Variant:
	if marked == "" or not cast.has(marked):
		return null
	var e: Dictionary = cast[marked]
	if e.has("actor"):
		var a: Object = e.actor
		if not bool(a.get("alive")):
			return null
		return Weapons.actor_pos(a)
	return (e.vehicle as Vehicle).pos

# ---- cast -----------------------------------------------------------------------------------------
func _spawn_cast(c: Dictionary) -> void:
	var at: Dictionary = {}
	var where: Variant = c.get("at")
	if where is String:
		var sp: Dictionary = level.get("spawn", {})
		var an: Dictionary = level.get("anchors", {}) if level.get("anchors") != null else {}
		var v: Variant = sp.get(where, an.get(where))
		at = v if v is Dictionary else {}
	elif where is Dictionary:
		at = where
	if at.is_empty():
		push_warning("MissionRunner: no spawn point for cast " + String(c.get("id", "?")))
		return
	if c.has("vehicle"):
		if spawn_vehicle.is_valid():
			var v: Vehicle = spawn_vehicle.call(c, at)
			cast[c.id] = {"vehicle": v}
	elif spawn_actor.is_valid():
		var actor: Object = spawn_actor.call(c, at)
		actor.set("active", not c.get("hidden", false))
		actor.set_meta("mission_path", [])
		actor.set_meta("mission_path_i", 0)
		actor.set_meta("mission_run_speed", 5.0)
		actor.set_meta("mission_escaped", false)
		cast[c.id] = {"actor": actor}

func _cast_actor(id: String) -> Object:
	return (cast[id] as Dictionary).get("actor")

# ---- conditions -----------------------------------------------------------------------------------
func _cond(name: String, v: Variant) -> bool:
	if conditions.has(name):
		return bool((conditions[name] as Callable).call(v))
	match name:
		"after":
			return step_t >= float(v)
		"down":
			return not bool(_cast_actor(String(v)).get("alive"))
		"escaped":
			return bool(_cast_actor(String(v)).get_meta("mission_escaped", false))
		"driving":
			return player.mode == "car"
		"wanted":
			return wanted != null and int(wanted.get("level")) == int(v)
		"near":
			var e: Dictionary = cast[String(v.id)]
			var p: Vector3 = Weapons.actor_pos(e.actor) if e.has("actor") else (e.vehicle as Vehicle).pos
			return Vector2(p.x - player.pos.x, p.z - player.pos.z).length() < float(v.dist)
	push_warning("MissionRunner: unknown condition " + name)
	return false

func _test(c: Dictionary) -> bool:
	for k: String in c:
		if not _cond(k, c[k]):
			return false
	return true

# ---- actions --------------------------------------------------------------------------------------
func _act(a: Dictionary) -> void:
	var name := String(a["do"])
	if actions.has(name):
		(actions[name] as Callable).call(a)
		return
	match name:
		"cue":
			cue.emit(String(a.name))
			if events != null:
				events.mission_cue.emit(String(a.name))
		"show":
			var ac := _cast_actor(String(a.id))
			ac.set("active", true)
			if ac is Node3D:
				(ac as Node3D).visible = true
		"run_path":
			var ac2 := _cast_actor(String(a.id))
			var sp: Dictionary = level.get("spawn", {})
			ac2.set_meta("mission_path", sp.get(a.path, []))
			ac2.set_meta("mission_path_i", 0)
			ac2.set_meta("mission_run_speed", float(a.get("speed", 5.0)))
		"mark":
			marked = String(a.id)
		"wanted":
			if wanted != null:
				wanted.call("at_least", int(a.atLeast), "mission")
		"banner":
			if hud != null:
				hud.banner(String(a.get("title", "")), String(a.get("sub", "")), float(a.get("seconds", 3.5)))
		"sound":
			pass
		_:
			push_warning("MissionRunner: unknown action " + name)

func _goto(i: int) -> void:
	step_index = i
	step_t = 0.0
	var steps: Array = data.steps
	if i >= steps.size():
		phase = "complete"
		marked = ""
		if hud != null:
			hud.objective("")
			var cmp: Dictionary = data.complete
			hud.banner(String(cmp.get("title", "")), String(cmp.get("sub", "")), 7.0)
		_emit({"id": data.id})
		return
	var s: Dictionary = steps[i]
	if hud != null:
		hud.objective(String(s.get("objective", "")))
	for a: Dictionary in s.get("enter", []):
		_act(a)
	log.append({"step": s.id, "t": clock})
	step_changed.emit(String(s.id))

# ---- per frame ------------------------------------------------------------------------------------
func _update_actor(ac: Object, dt: float) -> void:
	if not bool(ac.get("alive")) or not bool(ac.get("active")):
		return
	var path: Array = ac.get_meta("mission_path", [])
	var i: int = ac.get_meta("mission_path_i", 0)
	var spd: float = ac.get_meta("mission_speed", 0.0)
	var top := 0.0
	var p := Weapons.actor_pos(ac)
	var heading: float = float(ac.get("heading")) if ac.get("heading") != null else 0.0
	if i < path.size():
		var tgt: Array = path[i]
		var dx := float(tgt[0]) - p.x
		var dz := float(tgt[1]) - p.z
		var d := sqrt(dx * dx + dz * dz)
		if d < 1.0:
			i += 1
			ac.set_meta("mission_path_i", i)
			if i >= path.size():
				ac.set_meta("mission_escaped", true)
		else:
			heading += wrapf(atan2(dx, dz) - heading, -PI, PI) * minf(1.0, dt * 9.0)
			top = float(ac.get_meta("mission_run_speed", 5.0))
	spd += (top - spd) * minf(1.0, dt * 5.0)
	ac.set_meta("mission_speed", spd)
	if spd > 0.05:
		var c := Vector2(p.x + sin(heading) * spd * dt, p.z + cos(heading) * spd * dt)
		if collision != null:
			c = collision.resolve_circle(c, 0.34, p.y, 1.8).pos
		var gy := collision.ground_height(c.x, c.y) if collision != null else p.y
		Weapons.set_actor_pos(ac, Vector3(c.x, lerpf(p.y, gy, minf(1.0, dt * 15.0)), c.y))
	if ac.get("heading") != null:
		ac.set("heading", heading)
	if ac is Node3D:
		(ac as Node3D).rotation.y = heading
	if ac.has_method("set_motion"):
		ac.call("set_motion", {"speed": spd, "strafe": 0.0, "aiming": false, "pitch": 0.0})

func update(dt: float) -> void:
	clock += dt
	for e: Dictionary in cast.values():
		if e.has("actor"):
			_update_actor(e.actor, dt)
	if phase == "failed":
		# Enter: try again (once the DOWN / BOOKED screen has had a moment; in free roam that screen ends by itself)
		var dn := downed
		if retry_pressed and (dn == null or not bool(dn.get("active")) or (failed_in == "mission" and float(dn.get("t")) > 1.2)):
			restart(failed_in == "mission")
		retry_pressed = false
		return
	retry_pressed = false
	if phase == "roam" or phase == "complete":
		if not player.alive:
			fail("killed")
		return
	if phase != "playing":
		return
	step_t += dt
	var s := step
	for f: Dictionary in s.get("fail", []):
		if _test(f.when):
			fail(String(f.reason))
			return
	if not player.alive:
		fail("killed")
		return
	if _test(s.get("until", {})):
		_goto(step_index + 1)
