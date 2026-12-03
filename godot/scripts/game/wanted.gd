class_name Wanted
extends RefCounted
## Wanted level (src/game/wanted.js). Stars hold while any police unit can see the player (or is very close). Out of
## sight, a timer runs: the stars blink, then drop one at a time. Crimes push the level back up.
## Crimes arrive as GameEvents signals: vehicle_hit (ramming police), crime ('gunfire' | 'assault' | 'explosion', the
## rules of weapons.js crime()), bystander_hit (+1), car_jacked (at least 1). Police call at_least() / add_level() directly
## (officer shot / down). Level changes are announced with events.wanted(level, prev, reason).

var level: int = 0
var seen: bool = false
var ever_seen: bool = false
var unseen_for: float = 0.0
var since_raised: float = 0.0
var evading: bool = false
var last_known: Vector2 = Vector2.ZERO   # (x, z) where the player was last seen
var peak: int = 0
const HIDE_FIRST := 9.0
const HIDE_NEXT := 6.0
const SIGHT := 65.0
var ctx: GameCtx

func setup(p_ctx: GameCtx) -> void:
	ctx = p_ctx
	var ev := ctx.events
	ev.vehicle_hit.connect(_on_vehicle_hit)
	ev.crime.connect(crime)
	ev.bystander_hit.connect(func(_p: Vector3) -> void: add_level(1, "bystander hit"))
	ev.car_jacked.connect(func(_v: Vehicle) -> void: at_least(1, "car taken"))

func set_level(n: int, reason: String = "") -> void:
	n = clampi(n, 0, 5)
	if n == level:
		return
	var prev := level
	level = n
	peak = maxi(peak, n)
	if n > prev:
		unseen_for = 0.0
		since_raised = 0.0
		last_known = Vector2(ctx.player.pos.x, ctx.player.pos.z)
	if n == 0:
		seen = false
		ever_seen = false
		evading = false
	ctx.events.wanted.emit(n, prev, reason)

func at_least(n: int, reason: String = "") -> void:
	if level < n:
		set_level(n, reason)
	elif n > 0:
		unseen_for = minf(unseen_for, 2.0)

func add_level(n: int, reason: String = "") -> void:
	set_level(level + n, reason)

func desired_units() -> int:
	return [0, 1, 2, 3, 4, 5][level]

## weapons.js crime(): what using a weapon in public does. A witness is a bystander or officer near enough to hear it.
func crime(kind: String, pos: Vector3) -> void:
	if not ctx.mission_live:
		return
	if kind == "gunfire":
		if _witness(pos, 45.0):
			at_least(1, "shots fired")
	elif kind == "assault":
		at_least(1, "assault")
	elif kind == "explosion":
		if _witness(pos, 70.0):
			at_least(2, "explosion")

func _witness(pos: Vector3, radius: float) -> bool:
	for list: Array in [ctx.actors, ctx.peds]:
		for a in list:
			if not a.alive or (a.get("active") != null and a.active == false):
				continue
			var k: Variant = a.get("kind")
			if k != null and k != "ped" and k != "cop":
				continue
			if Vector2(a.pos.x - pos.x, a.pos.z - pos.z).length() < radius:
				return true
	return false

## eyes: Array[Vector3] positions of police who could see the player this frame
func update(dt: float, eyes: Array) -> void:
	if level == 0:
		seen = false
		evading = false
		return
	var p := ctx.player.pos
	var py := p.y + 1.55   # above car roofs, so parked cars do not hide a standing player
	var sight := false
	for e: Vector3 in eyes:
		var d := Vector2(e.x - p.x, e.z - p.z).length()
		if d < 11.0 or (d < SIGHT and ctx.collision.line_of_sight(e, Vector3(p.x, py, p.z))):
			sight = true
			break
	seen = sight
	since_raised += dt
	if sight:
		ever_seen = true
		unseen_for = 0.0
		last_known = Vector2(p.x, p.z)
		evading = false
		return
	# Police have not found the player yet: the clock only starts once someone has responded, or after a grace period,
	# so standing still at the crime scene does not clear the stars.
	if not ever_seen and since_raised < 30.0:
		return
	unseen_for += dt
	evading = unseen_for > 1.5
	if unseen_for > HIDE_FIRST:   # time for the next star to drop
		set_level(level - 1, "evaded")
		unseen_for = HIDE_FIRST - HIDE_NEXT

func _on_vehicle_hit(v: Vehicle, speed: float, other: Vehicle, _pos: Vector3, _n: Vector3) -> void:
	var pv := ctx.player.vehicle
	if pv == null or level == 0:
		return
	if (v == pv and other != null and other.is_police) or (v.is_police and other == pv):
		if speed > 7.0:
			at_least(3, "rammed police")
