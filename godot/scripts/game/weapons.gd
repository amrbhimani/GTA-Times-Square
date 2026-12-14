class_name Weapons
extends Node3D
## Port of src/game/weapons.js (+ the gun data of src/characters/guns.js, models excluded): the eight weapons, the ammunition
## the player carries, firing, blows, the thrown grenade and its explosion, reloading, the sniper scope and the crimes
## that come with using them in public. Rockets are in rockets.gd, the weapon wheel in weapon_wheel.gd, the placeholder
## visuals (gun boxes, tracers, muzzle light, explosion flash) in weapon_fx.gd, which only listens to the signals below.
##
## Wiring (the owner scene runs the frame; see scenes/weapons_test.tscn / scripts/game/weapons_test.gd):
##   var w := Weapons.new(); add_child(w); w.setup(player, collision, sys)
##   w.actors.append(ped)                   # anything with the actor interface below; also Weapons.register_actor()
##   each frame, after player.update(dt):   w.update(dt)
## It connects itself to Player.shoot / reload_pressed / slot_selected.
##
## Actor interface (duck typed, the GameCtx.actors one: peds, cops and the test targets all satisfy it): an Object with its feet at
## `pos: Vector3` (or, for a bare Node3D, global_position), `alive: bool`, `kind: String` ("ped" | "cop" | ...), `health: float`,
## `damage(amount: float, from: Variant)`, optionally `active: bool` and `visible`. Register it as a ray target with
## Weapons.register_actor() so bullets can hit it (tag "character"); put it in `actors` (GameCtx.actors when ctx is given).
##
## With a GameCtx (setup(..., ctx)): `actors` IS ctx.actors, live_check follows ctx.mission_live, and the signals below are
## forwarded to ctx.events (shot, explosion, weapon_hit_person, weapon, impact, tracer, muzzle_flash, crime, camera_shake) and
## ctx.last_shot is kept. Crimes then go to Wanted through events.crime, so wanted_request is not used.
##
## Everything the JS sent to G.events / G.fx / G.audio / world.wanted / world.hud is a signal here:
##   impact, blood, tracer, muzzle_flash, explosion, shot (gunfire people react to), sfx (name, pos, gain, rate), hit_marker,
##   hit_person, wanted_request (stars, reason: wire to Wanted.at_least), crime (kind, pos), vehicle_destroyed, weapon_changed,
##   scope_changed, reload_started / reload_finished, camera_shake.

signal weapon_changed(id: String)
signal scope_changed(on: bool)
signal reload_started(id: String, seconds: float)
signal reload_finished(id: String)
signal dry_fire(id: String)
signal shot(pos: Vector3, dir: Vector3, weapon: String, rate: float, gain: float)
signal tracer(from: Vector3, to: Vector3)
signal muzzle_flash(pos: Vector3, dir: Vector3)
signal impact(pos: Vector3, normal: Vector3, surface: String)
signal blood(pos: Vector3, dir: Vector3)
signal explosion(pos: Vector3, radius: float, weapon: String, airborne: bool)
signal hit_marker
signal hit_person(target: Object, weapon: String, amount: float)
signal sfx(sound: String, pos: Vector3, gain: float, rate: float)
signal wanted_request(level: int, reason: String)
signal crime(kind: String, pos: Vector3)
signal vehicle_destroyed(v: Vehicle)
signal camera_shake(amount: float)
signal swung(id: String)
signal grenade_released(pos: Vector3)

const GRENADE_RELEASE := 0.39
const GRAVITY := 9.81
const GR_RADIUS := 0.04

## Distances in metres, times in seconds, angles in radians (the JS table, key names snake_cased).
##   interval: least time between attacks.  spread / spread_aim: half-angle of the cone, from the hip and aimed.
##   falloff: [full damage out to, least damage from, that least as a fraction].  range: the round goes no further.
##   climb: how far each shot lifts the view for good; kick: the part of the recoil that settles back.
##   scope: the sight's field of view in degrees.  sound: [one-shot, playback rate, gain].
const DEFS: Array[Dictionary] = [
	{"id": "fists", "name": "Fists", "kind": "melee", "damage": 20.0, "reach": 1.2, "arc": 0.95, "interval": 0.42, "hit_at": 0.09, "knock": 6.0},
	{"id": "knife", "name": "Knife", "kind": "melee", "damage": 45.0, "reach": 1.35, "arc": 0.95, "interval": 0.3, "hit_at": 0.13, "knock": 1.5},
	{"id": "pistol", "name": "Pistol", "kind": "gun", "auto": false, "interval": 0.17, "damage": 50.0, "head": 2.0, "pellets": 1, "spread": 0.012, "spread_aim": 0.0, "range": 160.0, "falloff": [], "mag": 12, "reload": 1.3, "climb": 0.014, "kick": 0.0, "sound": ["pistol_shot", 1.0, 1.0]},
	{"id": "launcher", "name": "Rocket launcher", "kind": "gun", "interval": 1.2, "mag": 1, "reload": 1.55, "speed": 39.0, "range": 165.0, "radius": 8.0, "damage": 240.0},
	{"id": "shotgun", "name": "Pump shotgun", "kind": "gun", "auto": false, "interval": 0.9, "damage": 15.0, "head": 1.0, "pellets": 8, "spread": 0.075, "spread_aim": 0.06, "range": 45.0, "falloff": [7.0, 32.0, 0.2], "mag": 6, "reload": 2.0, "climb": 0.02, "kick": 0.06, "sound": ["pistol_shot", 0.58, 1.35]},
	{"id": "rifle", "name": "Assault rifle", "kind": "gun", "auto": true, "interval": 0.1, "damage": 34.0, "head": 1.8, "pellets": 1, "spread": 0.024, "spread_aim": 0.006, "range": 220.0, "falloff": [60.0, 200.0, 0.6], "mag": 30, "reload": 1.9, "climb": 0.005, "kick": 0.01, "sound": ["pistol_shot", 0.85, 1.05]},
	{"id": "sniper", "name": "Sniper rifle", "kind": "gun", "auto": false, "interval": 1.3, "damage": 220.0, "head": 2.0, "pellets": 1, "spread": 0.06, "spread_aim": 0.06, "range": 420.0, "falloff": [], "mag": 5, "reload": 2.4, "climb": 0.012, "kick": 0.07, "scope": 11.0, "sound": ["pistol_shot", 0.46, 1.6]},
	{"id": "grenade", "name": "Grenades", "kind": "thrown", "interval": 1.0, "mag": 1, "fuse": 2.6, "radius": 7.5, "damage": 240.0, "speed": 15.0, "release_at": GRENADE_RELEASE},
]
const SURFACE_BY_TAG := {"character": "body", "building": "concrete", "barrier": "concrete", "prop": "metal", "pole": "metal", "vehicle": "metal", "ground": "asphalt", "person": "body", "tree": "concrete"}

var player: Player
var collision: CollisionWorld
var sys: VehicleSys
## a GameCtx (duck typed here so this file parses without the police / traffic scripts)
var ctx: RefCounted
## emit wanted_request for crimes (off when a GameCtx / Wanted is wired: Wanted.crime does the witnessing)
var use_wanted_requests: bool = true
var rockets: Rockets
var rng: RandomNumberGenerator = RandomNumberGenerator.new()

## every living thing a blow, a bullet or a blast can hurt (see the actor interface above)
var actors: Array = []
## the owner clears this when the mission is not live (title screen etc.): no crimes, no firing
var live_check: Callable = Callable()
## mission.isDefensiveHit(victim): shooting only at people who are attacking him is not a crime (default: always a crime)
var defensive_check: Callable = Callable()
## set by the weapon wheel / pause menu while it is up: no attacks
var blocked: bool = false

var list: Array[Dictionary] = DEFS
var by_id: Dictionary = {}
var inv: Dictionary = {}
var cur: Dictionary = DEFS[0]
var is_drawn: bool = false
var reloading: Dictionary = {}
var reload_until: float = 0.0
var last_attack: float = -9.0
var draw_until: float = 0.0
var scoped: bool = false
var kick: float = 0.0
var shake: float = 0.0
var t: float = 0.0
var shots_fired: int = 0
var last_shot: float = -9.0
var grenades: Array[Dictionary] = []
## fixed bookkeeping for the test bot
## the last bullet ray: {start, dir, hit} (debug / tests)
var last_ray: Dictionary = {}
var stats: Dictionary = {"explosions": 0, "hits": 0, "kills": 0}

var _pending: Array[Dictionary] = []
var _knocks: Array[Dictionary] = []
var _fire_trigger: bool = false
var _fire_pressed: bool = false
var _grenade_mesh: Mesh

func _init() -> void:
	name = "Weapons"
	for w in DEFS:
		by_id[w.id] = w
		inv[w.id] = {"mag": int(w.get("mag", 0)), "reserve": INF if w.kind != "melee" else 0.0}
	rng.randomize()

func setup(p_player: Player, p_collision: CollisionWorld, p_sys: VehicleSys, p_ctx: RefCounted = null) -> void:
	player = p_player
	collision = p_collision
	sys = p_sys
	rockets = Rockets.new()
	rockets.name = "Rockets"
	add_child(rockets)
	rockets.setup(self)
	player.shoot.connect(_on_shoot)
	player.reload_pressed.connect(func() -> void: reload())
	player.slot_selected.connect(func(slot: int) -> void: if not blocked: equip(DEFS[slot - 1].id))
	if p_ctx != null:
		_attach_ctx(p_ctx)
	equip("fists", true)

func _attach_ctx(c: RefCounted) -> void:
	ctx = c
	actors = c.get("actors")
	use_wanted_requests = false
	live_check = func() -> bool: return bool(c.get("mission_live"))
	var ev: GameEvents = c.get("events") if c.get("events") != null else GameEvents.instance()
	shot.connect(func(pos: Vector3, dir: Vector3, _w: String, _r: float, _g: float) -> void: ev.shot.emit(pos, dir, "player"))
	explosion.connect(func(pos: Vector3, _r: float, _w: String, _a: bool) -> void: ev.explosion.emit(pos))
	hit_person.connect(func(target: Object, w: String, _a: float) -> void: ev.weapon_hit_person.emit(target, w))
	weapon_changed.connect(func(id: String) -> void: ev.weapon.emit(id))
	impact.connect(func(pos: Vector3, n: Vector3, surf: String) -> void: ev.impact.emit(pos, n, surf))
	tracer.connect(func(a: Vector3, b: Vector3) -> void: ev.tracer.emit(a, b))
	muzzle_flash.connect(func(pos: Vector3, dir: Vector3) -> void: ev.muzzle_flash.emit(pos, dir))
	crime.connect(func(kind: String, pos: Vector3) -> void: ev.crime.emit(kind, pos))
	camera_shake.connect(func(amount: float) -> void: ev.camera_shake.emit(amount, null))

## Register an actor as a bullet / rocket target (tag "character"). Returns the target so it can be removed on death.
static func register_actor(world: CollisionWorld, actor: Object, radius: float = 0.33, height: float = 1.8) -> CollisionWorld.Target:
	return world.add_target("character", actor, func() -> Dictionary:
		if not is_instance_valid(actor) or not bool(actor.get("alive")):
			return {}
		var p := actor_pos(actor)
		return {"x": p.x, "z": p.z, "r": radius, "y0": p.y, "y1": p.y + height})

# ---- selection ------------------------------------------------------------------------------------
## Put a weapon in the hands (and put the last one away). Cancels a reload in progress.
func equip(id: String, quiet: bool = false) -> bool:
	if not by_id.has(id):
		return false
	var d: Dictionary = by_id[id]
	if d == cur and is_drawn:
		return false
	for i in range(_pending.size() - 1, -1, -1):
		if _pending[i].kind in ["release", "launch", "reload_launcher"]:
			_pending.remove_at(i)
	cur = d
	is_drawn = true
	reloading = {}
	reload_until = 0.0
	draw_until = t + 0.22
	_set_scoped(false)
	if not quiet:
		sfx.emit("pistol_dry", _player_pos(), 0.35, 0.8 if d.kind == "gun" else 1.5)
	_show_on_lead(id)
	weapon_changed.emit(id)
	return true

# ---- the lead's animation ----------------------------------------------------------------------------
# The character holds the weapon's model in his hands and plays the draw, the shot's kick, the reload, the blow and the
# throw (GameCharacter.set_weapon / play / muzzle). A stand-in character without them is left alone.
func _lead() -> GameCharacter:
	return player.character as GameCharacter if player != null else null

func _show_on_lead(id: String) -> void:
	var ch := _lead()
	if ch == null:
		return
	ch.set_weapon(id)
	ch.held_shown = true
	ch.launcher_loaded = id != "launcher" or int(inv.launcher.mag) > 0

func _lead_play(what: String, arg: Variant = null) -> void:
	var ch := _lead()
	if ch != null:
		ch.play(what, arg)

func get_def(id: String) -> Dictionary:
	return by_id.get(id, {})

func cycle(n: int) -> void:
	var i := DEFS.find(cur)
	equip(DEFS[(i + n + DEFS.size() * 8) % DEFS.size()].id)

## text for the HUD: [main, small]
func ammo_text(d: Dictionary = {}) -> Array[String]:
	if d.is_empty():
		d = cur
	if d.kind == "gun":
		return [str(inv[d.id].mag), "/ ∞"]
	return ["∞" if d.kind == "thrown" else "", ""]

func reload() -> bool:
	var d := cur
	var a: Dictionary = inv[d.id]
	if d.kind != "gun" or a.mag >= d.mag or not reloading.is_empty():
		return false
	reloading = d
	reload_until = t + float(d.reload)
	_set_scoped(false)
	_lead_play("reload", float(d.reload))
	reload_started.emit(d.id, float(d.reload))
	sfx.emit("reload", _player_pos(), 0.5, 0.7)
	sfx.emit("reload", _player_pos(), 0.6, 0.9)
	return true

# ---- helpers --------------------------------------------------------------------------------------
func _mark_shot() -> void:
	last_shot = t
	if ctx != null:
		ctx.set("last_shot", ctx.get("time"))

func _player_pos() -> Vector3:
	return player.pos if player != null else Vector3.ZERO

static func view_dir(yaw: float, pitch: float) -> Vector3:
	var c := cos(pitch)
	return Vector3(sin(yaw) * c, sin(pitch), cos(yaw) * c)

func _is_live() -> bool:
	return not live_check.is_valid() or bool(live_check.call())

func _cam_pos() -> Vector3:
	return player.camera.global_position if player.camera != null else player.pos + Vector3(0, 1.7, 0)

## Where bullets leave: the muzzle of the gun in the lead's hands once it is up (GameCharacter.muzzle()). Before that
## (the first shot from the hip leaves while the gun is still rising) and for a stand-in character: a point a little
## ahead of and to the right of the body, where the raised gun will be.
const MUZZLE_UP := 0.6   # the share of the aim pose from which the model's own muzzle is used

func muzzle_pos() -> Vector3:
	var ch := _lead()
	if ch != null and ch.visible and ch.has_gun and ch.anim.aim_w > MUZZLE_UP:
		return ch.muzzle()
	var f := view_dir(player.yaw, 0.0)
	var right := Vector3(-f.z, 0.0, f.x)
	var h := 1.3 if not player.aiming else 1.42
	return player.pos + Vector3(0, h, 0) + f * 0.75 - right * 0.24

func _jitter(d: Vector3, s: float) -> Vector3:
	# turn d by up to s radians, evenly over the cone
	var th := s * sqrt(rng.randf())
	var ph := rng.randf() * TAU
	var st := sin(th)
	var t1 := Vector3(-d.z, 0.0, d.x)
	if t1.length_squared() < 1e-8:
		t1 = Vector3(1, 0, 0)
	t1 = t1.normalized()
	var t2 := d.cross(t1)
	return (d * cos(th) + t1 * (cos(ph) * st) + t2 * (sin(ph) * st)).normalized()

static func falloff(d: Dictionary, dist: float) -> float:
	var fo: Array = d.get("falloff", [])
	if fo.is_empty() or dist <= float(fo[0]):
		return 1.0
	if dist >= float(fo[1]):
		return float(fo[2])
	return 1.0 - (1.0 - float(fo[2])) * (dist - float(fo[0])) / (float(fo[1]) - float(fo[0]))

func _alive(a: Object) -> bool:
	return is_instance_valid(a) and bool(a.get("alive")) and (a.get("active") == null or bool(a.get("active")))

## feet position of an actor: its `pos` property, else its node position
static func actor_pos(a: Object) -> Vector3:
	var p: Variant = a.get("pos")
	if p is Vector3:
		return p
	return (a as Node3D).global_position if a is Node3D else Vector3.ZERO

static func set_actor_pos(a: Object, v: Vector3) -> void:
	if a.get("pos") is Vector3:
		a.set("pos", v)
	if a is Node3D:
		(a as Node3D).global_position = v

func _apos(a: Object) -> Vector3:
	return actor_pos(a)

func _is_actor(ref: Variant) -> bool:
	return ref is Object and (ref as Object).has_method("damage") and not (ref is Vehicle) and actors.has(ref)

func _damage_person(target: Object, amount: float, weapon: String) -> void:
	var health: float = float(target.get("health"))
	var was_alive := bool(target.get("alive"))
	target.call("damage", amount, player)
	var now: float = float(target.get("health"))
	if now < health:
		hit_person.emit(target, weapon, amount)
		stats.hits += 1
		if was_alive and not bool(target.get("alive")):
			stats.kills += 1

func _damage_vehicle(v: Vehicle, amount: float, point: Vector3) -> void:
	var before := v.health
	v.damage(amount, point)
	if before > 0.0 and v.health <= 0.0 and not v.has_meta("wrecked"):
		v.set_meta("wrecked", true)
		vehicle_destroyed.emit(v)

# ---- crimes: what using a weapon in public does to the wanted level -------------------------------
# Gunfire heard by anybody is one star; hurting a bystander with anything is one star; an explosion heard by anybody
# is two. (The rules for a bystander killed and for officers hurt live in wanted.)
func _witness(pos: Vector3, radius: float) -> bool:
	for a: Object in actors:
		if not _alive(a):
			continue
		var k := String(a.get("kind"))
		if k != "ped" and k != "cop":
			continue
		var c := _apos(a)
		if Vector2(c.x - pos.x, c.z - pos.z).length() < radius:
			return true
	return false

func _crime(kind: String, pos: Vector3) -> void:
	if not _is_live():
		return
	crime.emit(kind, pos)
	if not use_wanted_requests:
		return
	if kind == "gunfire":
		if _witness(pos, 45.0):
			wanted_request.emit(1, "shots fired")
	elif kind == "assault":
		wanted_request.emit(1, "assault")
	elif kind == "explosion":
		if _witness(pos, 70.0):
			wanted_request.emit(2, "explosion")

# ---- firearms -------------------------------------------------------------------------------------
func _fire_gun(d: Dictionary) -> void:
	var a: Dictionary = inv[d.id]
	if a.mag <= 0:
		dry_fire.emit(d.id)
		sfx.emit("pistol_dry", _player_pos(), 1.0, 1.0)
		last_attack = t
		reload()
		return
	last_attack = t
	_mark_shot()
	a.mag -= 1
	shots_fired += 1
	var f := view_dir(player.yaw, player.pitch + kick)
	var fp_view: bool = player.fp or scoped
	var cam := _cam_pos()
	var boom: float = clampf(cam.distance_to(player.pos + Vector3(0, 1.6, 0)), 0.3, 6.0)
	# aim ray from the camera, starting past the player's own body
	var start := cam + f * (0.3 if fp_view else boom + 0.4)
	var mz := muzzle_pos()
	if scoped:
		mz = cam + f * 0.9 + Vector3.UP * -0.09
	var spread := 0.0 if scoped else (float(d.spread_aim) if player.aiming else float(d.spread))
	var shown := 0
	var hurt_ped := false
	var only_attackers := true
	for i in int(d.pellets):
		var dir := f
		if spread > 0.0:
			dir = _jitter(f, spread)
		var hit: Dictionary = collision.raycast(start, dir, float(d.range))
		last_ray = {"start": start, "dir": dir, "hit": hit}
		var end: Vector3 = hit.point if not hit.is_empty() else start + dir * minf(float(d.range), 160.0)
		if i % 3 == 0:
			tracer.emit(mz, end)
		if hit.is_empty():
			only_attackers = false
			continue
		var victim: Variant = hit.ref if hit.kind == "target" and _is_actor(hit.ref) else null
		if victim == null or not _alive(victim) or not defensive_check.is_valid() or not bool(defensive_check.call(victim)):
			only_attackers = false
		var surface: String = "body" if victim != null else String(SURFACE_BY_TAG.get(hit.tag, "concrete"))
		shown += 1
		if shown <= 4:
			impact.emit(hit.point, hit.normal, surface)
		var dmg := float(d.damage) * falloff(d, float(hit.dist))
		if victim != null:
			var vn: Object = victim
			if hit.point.y - _apos(vn).y > 1.5:
				dmg *= float(d.head)
			_damage_person(vn, dmg, d.id)
			if String(vn.get("kind")) == "ped":
				hurt_ped = true
			blood.emit(hit.point, dir)
			hit_marker.emit()
		elif hit.ref is Vehicle:
			_damage_vehicle(hit.ref, dmg * 0.16, hit.point)
	var muzzle_dir := (start - mz + f * 30.0).normalized()
	_lead_play("shoot")
	muzzle_flash.emit(mz, muzzle_dir)
	var snd: Array = d.sound
	shot.emit(mz, muzzle_dir, d.id, float(snd[1]), float(snd[2]))
	sfx.emit(String(snd[0]), mz, float(snd[2]), float(snd[1]))
	if int(d.pellets) > 1:
		sfx.emit("crash_light", _player_pos(), 0.5, 0.7)
	player.pitch = clampf(player.pitch + float(d.climb), -1.1, 1.15)
	kick += float(d.kick)
	player.yaw += (rng.randf() - 0.5) * (0.008 + float(d.kick) * 0.25)
	if not only_attackers:
		_crime("gunfire", player.pos)
	if hurt_ped:
		_crime("assault", player.pos)
	if a.mag == 0:
		reload()

func _prepare_launch(d: Dictionary) -> void:
	last_attack = t
	if int(inv.launcher.mag) == 0:
		if not reload():
			sfx.emit("pistol_dry", _player_pos(), 1.0, 1.0)
		return
	if not player.aiming and not player.fp:
		_pending.append({"kind": "launch", "d": d, "at": t + 0.16})
	else:
		_fire_rocket(d)

func _fire_rocket(d: Dictionary) -> void:
	var mz := muzzle_pos()
	var f := view_dir(player.yaw, player.pitch)
	var cam := _cam_pos()
	var boom: float = clampf(cam.distance_to(player.pos + Vector3(0, 1.6, 0)), 0.3, 6.0)
	var start := cam + f * (0.16 if player.fp else boom + 0.25)
	var sight := collision.raycast(start, f, float(d.range))
	var aim: Vector3 = sight.point if not sight.is_empty() else start + f * float(d.range)
	rockets.launch(mz, player.pos + Vector3(0, 1.38, 0), aim, d)
	inv.launcher.mag -= 1
	_mark_shot()
	shots_fired += 1
	kick += 0.055
	shake = maxf(shake, 0.23)
	sfx.emit("rocket_launch", mz, 1.2, 1.0)
	_lead_play("shoot")
	if _lead() != null:
		_lead().launcher_loaded = false
	shot.emit(mz, f, "launcher", 1.0, 1.0)
	_crime("gunfire", player.pos)
	_pending.append({"kind": "reload_launcher", "d": d, "at": t + 0.36})

# ---- fists and knife ------------------------------------------------------------------------------
func _swing(d: Dictionary) -> void:
	last_attack = t
	player.character.play("slash" if d.id == "knife" else "punch")
	swung.emit(d.id)
	_pending.append({"at": t + float(d.hit_at), "kind": "blow", "d": d})

## The blow lands on the nearest living person within reach, in the arc in front of the view.
func _land(d: Dictionary) -> void:
	var fx := sin(player.yaw)
	var fz := cos(player.yaw)
	var best: Object = null
	var bd := float(d.reach)
	var bx := 0.0
	var bz := 1.0
	for a: Object in actors:
		if not _alive(a) or (a.get("visible") != null and not bool(a.get("visible"))):
			continue
		var c := _apos(a)
		var dx := c.x - player.pos.x
		var dz := c.z - player.pos.z
		var dist := sqrt(dx * dx + dz * dz)
		if dist > bd or absf(c.y - player.pos.y) > 1.0:
			continue
		if dist > 0.25 and (dx * fx + dz * fz) / dist < cos(float(d.arc)):
			continue
		bd = dist
		best = a
		bx = dx / dist if dist > 0.01 else fx
		bz = dz / dist if dist > 0.01 else fz
	if best == null:
		return
	var c2 := _apos(best)
	var at := Vector3(c2.x - bx * 0.3, c2.y + 1.35, c2.z - bz * 0.3)
	_damage_person(best, float(d.damage), d.id)
	_knocks.append({"a": best, "vx": bx * float(d.knock), "vz": bz * float(d.knock)})
	sfx.emit("impact_body", at, 0.9, 1.35 if d.id == "knife" else 0.95)
	if d.id == "knife":
		blood.emit(at, Vector3(bx, 0, bz))
	hit_marker.emit()
	if String(best.get("kind")) == "ped":
		_crime("assault", player.pos)

# ---- grenades -------------------------------------------------------------------------------------
func _throw_grenade(d: Dictionary) -> void:
	if int(inv.grenade.mag) <= 0:
		return
	last_attack = t
	sfx.emit("grenade_handle", _player_pos(), 1.0, 1.0)
	player.character.play("throw")
	_pending.append({"at": t + float(d.release_at), "kind": "release", "d": d})

func _release(d: Dictionary) -> void:
	if int(inv.grenade.mag) <= 0:
		return
	var mz := muzzle_pos()
	inv.grenade.mag = 0
	_pending.append({"at": t + 0.60, "kind": "rearm", "d": d})
	var f := view_dir(player.yaw, player.pitch + 0.19)
	if _grenade_mesh == null:
		var sm := SphereMesh.new()
		sm.radius = 0.035 * 1.45
		sm.height = sm.radius * 2.0
		sm.radial_segments = 12
		sm.rings = 6
		_grenade_mesh = sm
	var mi := MeshInstance3D.new()
	mi.mesh = _grenade_mesh
	var mat := StandardMaterial3D.new()
	mat.albedo_color = Color(0.22, 0.3, 0.16)
	mat.roughness = 0.5
	mat.metallic = 0.4
	mi.material_override = mat
	mi.name = "grenade_thrown"
	add_child(mi)
	var vel := f * float(d.speed)
	vel.x += sin(player.move_heading) * player.speed
	vel.z += cos(player.move_heading) * player.speed
	var g := {"mesh": mi, "pos": mz, "vel": vel, "t": 0.0, "d": d, "spin": Vector3(7.0 + rng.randf() * 6.0, rng.randf() * 4.0, 3.0)}
	mi.position = mz
	grenades.append(g)
	sfx.emit("grenade_release", mz, 1.14, 1.0)
	if _lead() != null:
		_lead().held_shown = false   # (it has left his hand; the next one is in it when he has re-armed)
	grenade_released.emit(mz)
	_mark_shot()

## returns true when the fuse has run out
func _step_grenade(g: Dictionary, dt: float) -> bool:
	g.t += dt
	var n := maxi(1, ceili(dt / (1.0 / 120.0)))
	var h := dt / float(n)
	var pos: Vector3 = g.pos
	var vel: Vector3 = g.vel
	var spin: Vector3 = g.spin
	for i in n:
		vel.y -= GRAVITY * h
		var length := vel.length() * h
		if length > 1e-6:
			var dir := vel.normalized()
			var hit: Dictionary = collision.raycast(pos, dir, length + GR_RADIUS, {"no_ground": true})
			if not hit.is_empty():   # bounce off walls, cars and people
				var vn := vel.dot(hit.normal)
				if vn < 0.0:
					vel += hit.normal * (-(1.0 + (0.1 if hit.kind == "target" else 0.4)) * vn)
					vel *= 0.72
					if -vn > 2.0:
						sfx.emit("impact_metal", pos, 0.25, 1.7)
				pos += dir * maxf(0.0, float(hit.dist) - GR_RADIUS)
			else:
				pos += dir * length
		var gy := collision.ground_height(pos.x, pos.z) + GR_RADIUS
		if pos.y < gy:
			pos.y = gy
			if vel.y < 0.0:
				if vel.y < -1.5:
					sfx.emit("impact_metal", pos, 0.3, 1.5)
				vel.y = -vel.y * 0.36 if vel.y < -1.1 else 0.0
				vel.x *= 0.72
				vel.z *= 0.72
				spin *= 0.6
			var k := exp(-h * 1.6)   # rolling to rest
			vel.x *= k
			vel.z *= k
	g.pos = pos
	g.vel = vel
	g.spin = spin
	var mi: MeshInstance3D = g.mesh
	mi.position = pos
	mi.rotation += spin * dt
	return float(g.t) >= float(g.d.fuse)

## Explosion of a grenade or a rocket (d is its definition). People in range are hurt by distance and line of sight, cars are
## damaged and shoved, the camera shakes, and it is a crime if anybody heard it.
func explode(pos: Vector3, d: Dictionary) -> void:
	var is_rocket: bool = d.id == "launcher"
	var airborne: bool = is_rocket and pos.y - collision.ground_height(pos.x, pos.z) > 3.0
	stats.explosions += 1
	explosion.emit(pos, float(d.radius), d.id, airborne)
	sfx.emit("blast_outdoor" if is_rocket else "explosion", pos, 7.5 if is_rocket else 1.5, 1.0)
	shot.emit(pos, Vector3.UP, d.id, 1.0, 1.0)   # people run from it as from gunfire
	var hurt_ped := false
	for a: Object in actors.duplicate():
		if not _alive(a):
			continue
		var c := _apos(a)
		var dist := Vector3(c.x - pos.x, c.y + 1.0 - pos.y, c.z - pos.z).length()
		if dist >= float(d.radius):
			continue
		if dist > 1.5 and not collision.line_of_sight(Vector3(pos.x, pos.y + 0.4, pos.z), Vector3(c.x, c.y + 1.2, c.z)):
			continue   # behind a wall
		var dmg := float(d.damage) * (1.0 - dist / float(d.radius))
		var hd := Vector2(c.x - pos.x, c.z - pos.z).length()
		if hd < 0.001:
			hd = 1.0
		_damage_person(a, dmg, d.id)
		if String(a.get("kind")) == "ped":
			hurt_ped = true
		var kk := 9.0 * (1.0 - dist / float(d.radius))
		_knocks.append({"a": a, "vx": (c.x - pos.x) / hd * kk, "vz": (c.z - pos.z) / hd * kk})
	# the player himself (70 per cent of what a bystander would take)
	var pd := Vector3(player.pos.x - pos.x, player.pos.y + 1.0 - pos.y, player.pos.z - pos.z).length()
	if player.alive and pd < float(d.radius) and (pd < 1.5 or collision.line_of_sight(Vector3(pos.x, pos.y + 0.4, pos.z), player.pos + Vector3(0, 1.2, 0))):
		player.damage(float(d.damage) * (1.0 - pd / float(d.radius)) * 0.7)
	for v: Vehicle in sys.vehicles.duplicate():   # cars are damaged and shoved away
		var dx := v.pos.x - pos.x
		var dz := v.pos.z - pos.z
		var dist := sqrt(dx * dx + dz * dz)
		var reach := float(d.radius) + 1.5
		if dist >= reach:
			continue
		var k := 1.0 - dist / reach
		var inv_d := 1.0 / maxf(dist, 1e-6) if dist > 0.0 else 1.0
		var nx := dx * inv_d if dist > 0.0 else 1.0
		var nz := dz * inv_d if dist > 0.0 else 0.0
		_damage_vehicle(v, 150.0 * k, pos)
		if v.parked:
			v.shove += Vector3(nx * 5.0 * k, (rng.randf() - 0.5) * 1.6 * k, nz * 5.0 * k)
			v.shoving = true
		else:
			v.vel.x += nx * 6.0 * k
			v.vel.z += nz * 6.0 * k
			var sh := sin(v.heading)
			var ch := cos(v.heading)
			v.ph.vx = sh * v.vel.x + ch * v.vel.z
			v.ph.vy = ch * v.vel.x - sh * v.vel.z
			v.ph.r += (rng.randf() - 0.5) * 2.0 * k
	var cs := clampf(1.0 - _cam_pos().distance_to(pos) / 45.0, 0.0, 1.0)
	shake = maxf(shake, cs)
	camera_shake.emit(cs)
	_crime("explosion", pos)
	if hurt_ped:
		_crime("assault", pos)

## a grenade-sized blast anywhere (JS W.explode)
func explode_at(pos: Vector3) -> void:
	explode(pos, by_id.grenade)

# ---- scope ----------------------------------------------------------------------------------------
func _set_scoped(on: bool) -> void:
	if on == scoped:
		return
	scoped = on
	if player != null:
		player.scope_fov = float(cur.get("scope", 0.0)) if on else 0.0
		if player.mode == "foot":
			player.character.set_state("hidden" if (on or player.fp) else "normal")
	scope_changed.emit(on)

# ---- every frame ----------------------------------------------------------------------------------
func _on_shoot(fired: bool, held: bool, _aiming: bool) -> void:
	_fire_pressed = _fire_pressed or fired
	_fire_trigger = _fire_trigger or held

## Call once a frame after player.update(dt), with the game's (time-scaled) dt.
func update(dt: float) -> void:
	t += dt
	var trigger := _fire_trigger
	var pressed := _fire_pressed
	_fire_trigger = false
	_fire_pressed = false
	var live: bool = player.alive and player.enabled and player.mode == "foot" and player.xfer.is_empty() and not blocked and _is_live()
	var d := cur
	kick *= exp(-dt * 9.0)
	shake *= exp(-dt * 5.0)
	# the sniper rifle's sight: aiming with it looks through the scope
	_set_scoped(d.has("scope") and live and player.input.down("aim") and reloading.is_empty())
	if not reloading.is_empty() and t >= reload_until:
		var r := reloading
		inv[r.id].mag = int(r.mag)
		reloading = {}
		if _lead() != null and r.id == "launcher":
			_lead().launcher_loaded = true
		reload_finished.emit(r.id)
	for i in range(_pending.size() - 1, -1, -1):
		var q := _pending[i]
		if t < float(q.at):
			continue
		_pending.remove_at(i)
		if not player.alive and q.kind != "rearm":
			continue
		match String(q.kind):
			"blow":
				_land(q.d)
			"release":
				if live:
					_release(q.d)
			"launch":
				if live:
					_fire_rocket(q.d)
			"reload_launcher":
				if d == q.d:
					reload()
			"rearm":
				inv.grenade.mag = 1
				if _lead() != null and cur.id == "grenade":
					_lead().held_shown = true
	for i in range(_knocks.size() - 1, -1, -1):   # people shoved by a blow or a blast slide to rest
		var k := _knocks[i]
		var a: Object = k.a
		if not is_instance_valid(a):
			_knocks.remove_at(i)
			continue
		var p := _apos(a)
		var c := Vector2(p.x + float(k.vx) * dt, p.z + float(k.vz) * dt)
		var rr := collision.resolve_circle(c, 0.33, p.y, 1.8)
		set_actor_pos(a, Vector3(rr.pos.x, p.y, rr.pos.y))
		var e := exp(-dt * 7.0)
		k.vx = float(k.vx) * e
		k.vz = float(k.vz) * e
		if Vector2(k.vx, k.vz).length() < 0.25:
			_knocks.remove_at(i)
	for i in range(grenades.size() - 1, -1, -1):
		var g := grenades[i]
		if _step_grenade(g, dt):
			grenades.remove_at(i)
			(g.mesh as MeshInstance3D).queue_free()
			explode(g.pos, g.d)
	rockets.update(dt)
	if not live:
		return
	var can_act := t >= draw_until and reloading.is_empty() and t - last_attack >= float(d.interval)
	var want := pressed or (trigger and (bool(d.get("auto", false)) or t - last_attack >= float(d.interval) + 0.05))
	if not want or not can_act:
		return
	if d.id == "launcher":
		if pressed:
			_prepare_launch(d)
	elif d.kind == "gun":
		_fire_gun(d)
	elif d.kind == "melee":
		_swing(d)
	else:
		_throw_grenade(d)
