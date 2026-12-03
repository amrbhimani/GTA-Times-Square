class_name Downed
extends RefCounted
## What happens when he goes down or is taken in (src/game/downed.js): the DOWN and BOOKED sequence. The HUD side is not
## here: this class runs the clock and emits what to show, in real seconds from the moment it happens:
##   started(kind, text, wasted, in_mission)   text = [class, headline, where-and-when line, what-happens-next line]
##   drain(amount, tint) / wasted_fx(a, b, c)  the colour draining out of the picture (normal / brand 'wasted' variant)
##   audio_level(level)                        the world's sound dropping away (1 = full)
##   beat('band' | 'word' | 'meta' | 'hint')   the dark band and rule, the word, the two small lines, the ENTER hint
##   fade(k)                                   0..1 black while he is moved (free roam only)
##   respawned(info)                           he is back on his feet: {kind, x, z, name}
##   finished                                  the screen is gone, the player is enabled again
## The simulation is slowed through ctx.time_scale (the caller multiplies dt by it); this class runs on real time.
## Free roam: after a few seconds the picture goes to black and he is back at a kerbside release point (spawn.release in
## level.json): DOWN the nearest that is at least 35 m from where he fell, BOOKED the farthest. Mission: the screen stays
## up until restart_after_mission() (the mission module calls it on Enter).
## Triggers: ctx.events.fail_requested('killed' | 'arrested') and Player.downed.

signal started(kind: String, text: Array, wasted: bool, in_mission: bool)
signal drain(amount: float, tint: Color)
signal wasted_fx(a: float, b: float, c: float)
signal audio_level(level: float)
signal beat(name: String)
signal fade(k: float)
signal respawned(info: Dictionary)
signal finished

const SLOW := 0.2
const T_BAND := 1.15
const T_WORD := 1.6
const T_META := 2.3
const T_HINT := 3.0
const HOLD := 5.4
const FADE := 0.9
const BLACK := 0.35
const BACK := 0.9
# PS4 Story Mode capture: two seconds to the title hit, four on screen, 2.5 to black.
const WASTED := {"band": 2.0, "word": 2.0, "hold": 6.0, "fade": 2.5}
const STANDARD := {"band": T_BAND, "word": T_WORD, "hold": HOLD, "fade": FADE}
const TINT := {"down": Color(1.04, 0.97, 0.9), "booked": Color(0.86, 0.95, 1.1)}

var ctx: GameCtx
var active: bool = false
var kind: String = ""
var t: float = 0.0
var in_mission: bool = false
var stage: int = 0
var beat_i: int = 0
var respawn_count: int = 0
var last: Dictionary = {}
var wasted: bool = false
var at: Vector2 = Vector2.ZERO
var text: Array = []

static func ease_(x: float) -> float:
	x = clampf(x, 0.0, 1.0)
	return x * x * (3.0 - 2.0 * x)

func setup(p_ctx: GameCtx) -> void:
	ctx = p_ctx
	ctx.events.fail_requested.connect(func(k: String) -> void:
		if k == "killed":
			start("down", ctx.mission_title != "")
		elif k == "arrested":
			start("booked", ctx.mission_title != ""))
	ctx.player.downed.connect(func() -> void:
		start("down", ctx.mission_title != ""))

func _street(x: float, z: float) -> String:
	var best := "Port Meridian"
	var bd := 1e9
	for s: Dictionary in ctx.level["streets"]:
		var d := absf((z if s["axis"] == "x" else x) - float(s["c"]))
		if d < bd:
			bd = d
			best = s["name"]
	return best

func start(p_kind: String, p_in_mission: bool = false) -> void:
	if active:
		return
	var pl := ctx.player
	active = true
	kind = p_kind
	t = 0.0
	in_mission = p_in_mission
	stage = 0
	beat_i = 0
	at = Vector2(pl.pos.x, pl.pos.z)
	pl.enabled = false
	var brand: bool = ctx.level.get("brand") != null
	wasted = kind == "down" and brand
	if wasted:
		wasted_fx.emit(0.0, 0.0, 0.0)
	if kind == "booked" and pl.mode == "foot":
		pl.character.play("hands_up")
	var where := _street(pl.pos.x, pl.pos.z)
	var hour := ctx.tod_label
	var title := ctx.mission_title
	if kind == "down":
		text = ["down", "DOWN", "%s · %s" % [where, hour], ("%s · failed" % title) if in_mission else "Patched up and put back on the street."]
	else:
		text = ["booked", "BOOKED", "Port Meridian Police · %s" % where, ("%s · failed" % title) if in_mission else "Held, charged and released. Nobody is looking for you now."]
	if brand:
		text[1] = "wasted" if kind == "down" else "busted"
		text[3] = title if in_mission else ""
	started.emit(kind, text, wasted, in_mission)
	ctx.events.screen.emit(kind)

## Where he comes back: kerbside points in the level data (spawn.release). DOWN: the nearest that is at least 35 m from
## where he fell; BOOKED: the farthest (they let him go across town).
func release_point(p_kind: String) -> Dictionary:
	var sp: Dictionary = ctx.level["spawn"]
	var pts: Array = sp.get("release", [sp["player"]])
	var d := func(q: Dictionary) -> float: return Vector2(q["x"] - at.x, q["z"] - at.y).length()
	var sorted := pts.duplicate()
	sorted.sort_custom(func(a: Dictionary, b: Dictionary) -> bool: return d.call(a) < d.call(b))
	if p_kind == "booked":
		return sorted[sorted.size() - 1]
	for q: Dictionary in sorted:
		if d.call(q) >= 35.0:
			return q
	return sorted[sorted.size() - 1]

func _respawn() -> void:
	var pl := ctx.player
	var q := release_point(kind)
	if pl.mode == "car":
		pl.exit_vehicle()
	ctx.wanted.set_level(0, "released")
	ctx.police.clear()
	var res := ctx.collision.resolve_circle(Vector2(q["x"], q["z"]), 0.4, ctx.ground_y(q["x"], q["z"]), 1.8)
	pl.spawn_at(res.pos.x, res.pos.y, float(q.get("heading", 0.0)))
	pl.pitch = -0.1
	pl.speed = 0.0
	pl.orbit = 0.0
	pl.health = 100.0
	pl.alive = true
	ctx.last_shot = -9.0
	pl.character.set_state("hidden" if pl.fp else "normal")
	pl.character.play("hands_down")
	respawn_count += 1
	last = {"kind": kind, "x": q["x"], "z": q["z"], "name": q.get("name", "")}
	respawned.emit(last)

func _restore() -> void:
	ctx.time_scale = 1.0
	drain.emit(0.0, Color.WHITE)
	wasted_fx.emit(0.0, 0.0, 0.0)
	audio_level.emit(1.0)

## Mission mode: Enter on the screen. Puts the player back where the release point is and ends the screen.
func restart_after_mission() -> void:
	if not active or not in_mission:
		return
	_respawn()
	_restore()
	active = false
	kind = ""
	ctx.player.enabled = true
	finished.emit()

## called every frame with real (unscaled) seconds
func update(real_dt: float) -> void:
	if not active:
		return
	t += real_dt
	var timing: Dictionary = WASTED if wasted else STANDARD
	if stage < 2:
		var d := 0.26 * ease_(t / 0.15) + 0.74 * ease_((t - 0.35) / 1.15)
		if wasted:
			ctx.time_scale = 0.2 - 0.125 * ease_((t - float(timing["word"]) + 0.1) / 0.1)
			wasted_fx.emit(1.0, 1.0 - ease_((t - 0.08) / 1.9), ease_((t - float(timing["word"])) / 1.25))
		else:
			ctx.time_scale = 1.0 - 0.4 * ease_(t / 0.15) - (0.6 - SLOW) * ease_((t - 1.1) / 0.5)
			drain.emit(d, TINT[kind])
		audio_level.emit(1.0 - 0.85 * d)
	if beat_i == 0 and t >= float(timing["band"]):
		beat_i = 1
		beat.emit("band")
	if beat_i == 1 and t >= float(timing["word"]):
		beat_i = 2
		beat.emit("word")
		ctx.events.result_word.emit(kind)
	if beat_i == 2 and t >= T_META:
		beat_i = 3
		beat.emit("meta")
	if in_mission:
		if stage == 0 and t > T_HINT:
			stage = 1
			beat.emit("hint")
		return
	if stage == 0 and t >= float(timing["hold"]):
		stage = 1
	if stage == 1:
		var k := minf(1.0, (t - float(timing["hold"])) / float(timing["fade"]))
		fade.emit(ease_(k))
		if k >= 1.0:
			stage = 2
			_respawn()
			_restore()
	elif stage == 2:
		var k := minf(1.0, (t - float(timing["hold"]) - float(timing["fade"]) - BLACK) / BACK)
		fade.emit(1.0 - ease_(k))
		if k >= 1.0:
			fade.emit(0.0)
			active = false
			kind = ""
			ctx.player.enabled = true
			finished.emit()
