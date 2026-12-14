class_name Locomotion
extends RefCounted
## How the lead moves on foot (the same module as src/game/locomotion.js): his paces, how his speed and line of travel
## change, and his jump. Player and the character test both step it, so what the test measures is what the game does.
##
## The numbers are taken from the motion-capture clips he is animated with (tools/mocap/README.md, "The game's motion";
## `pnpm mocap:bake` prints them), so the body moves over the ground as the captured men moved:
##   paces    the walk, jog and run clips' own speeds;
##   starts   from a stand his speed is the start clip's own speed at each distance covered, so the clip plays evenly
##            and its planted feet stay planted (CharMocap plays it by distance);
##   stops    letting go, his speed is the stop clip's own at each distance still to go;
##   turning  the line of travel turns no faster than a runner's shoes hold (TURN_ACCEL);
##   jumps    real gravity, in the air for as long as the captured jump was, leaving the ground when its feet do.

const PACE_WALK := 1.5      # m/s: the walk clip's own 1.48 (CMU 39_14)
const PACE_JOG := 3.45      # the jog clip's own (CMU 09_02)
# DESIGN: 1.23 x the run clip's 4.87 m/s (CMU 127_08, the fastest steady run in the capture volume). Above the clip's own
# speed CharMocap shortens its ground contacts; much further than this the stride outruns the legs (it was 6.4 on a
# 4.08 m/s clip, 1.57 x: he sat back on bent knees, review strips 13 Dec 2026).
const PACE_SPRINT := 6.0
const PACE_AIM := 1.3
const RUN_FROM := 2.6       # m/s from which a start or a stop is the running clip's (CharMocap's own threshold)

# DESIGN: how much faster than captured each start and stop is played. The men in the captures were in no hurry (the walk's
# start takes 2 s to reach 1.35 m/s, its stop 1.7 m from a slow walk); a player's are a brisker man's. A clip played k
# times faster is the same steps over the same ground with k x k the acceleration: the running stop's hardest 3.5 m/s2
# becomes 7.9, about what shoes hold on dry asphalt.
const RATE := {"start_walk": 1.6, "start_run": 1.35, "stop_walk": 2.0, "stop_run": 1.5}
const START_FLOOR := CharMocap.START_FLOOR   # m/s: a start is entered where its clip first moves this fast, not at its lean-in
const ACCEL := 4.5          # m/s2 gaining pace while already moving: the hardest of the running start (CMU 127_03)
const BRAKE := 4.5          # m/s2 dropping to a slower pace while moving. DESIGN: as ACCEL
const BRAKE_PLANT := 7.0    # m/s2 braking to reverse. DESIGN: 1.5 x the hardest of the captured quick stop (CMU 127_05, 4.7)
const LAND_ACCEL := 8.0     # m/s2 in the steps after a landing (as before)
# DESIGN: 0.8 g sideways. The line of travel turns at TURN_ACCEL / speed: all but at once at a walk (4.7 rad/s is capped
# by TURN_MAX only below 0.84 m/s), 2.3 rad/s at a jog, 1.3 at a sprint (a 4.5 m arc). It was 3.6 rad/s at a sprint, 2.3 g.
const TURN_ACCEL := 8.0
const TURN_MAX := 9.5       # rad/s

# ---- the jump ------------------------------------------------------------------------------------------------------
# Two captured jumps (CharMocap plays their clips): from a stand or a walk, a two-footed jump forward (CMU 105_39); from
# a jog or faster, a leap off one foot (CMU 127_25). Each number below is the clip's own; check() fails loudly if a
# re-baked clip no longer agrees.
const GRAVITY := 9.81
const JUMP_RUN_FROM := 2.2                          # m/s from which it is the leap. DESIGN: between the walk and the jog
const JUMP := {
	# pre: s of gather. flight: s in the air (so he leaves the ground at GRAVITY x flight / 2 = 2.37 m/s and his hips
	# rise 0.29 m). travel: m he lands ahead of where he stood. land: s the landing holds him (the clip has 0.83 s of it,
	# the rest is blended out as he moves off), still: s of it before he can step away.
	"stand": {"clip": "jump_stand", "pre": 0.217, "flight": 0.483, "travel": 1.34, "land": 0.6, "still": 0.3},
	# pre_d: m he covers from the take-off foot's touch-down to leaving the ground (0.217 s in the capture, at 2.6 m/s;
	# faster, he covers it sooner). flight: 0.55 s, off at 2.70 m/s, the hips rising 0.37 m. land_d: m the landing step covers.
	"run": {"clip": "jump_run", "pre_d": 0.57, "pre_max": 0.217, "pre_min": 0.09, "flight": 0.55, "land_d": 0.57, "land_max": 0.267, "land_min": 0.12},
}
const JUMP_STEP := 0.3      # m: a drop of more than this is a fall, not a step
const JUMP_COOL := 0.18     # s after a landing before the next jump

## The state the steps below move.
class Foot extends RefCounted:
	var speed: float = 0.0
	var move_heading: float = 0.0
	var start_clip: String = ""     # the start he is following, if any, and how far along it he is (m of its root)
	var start_d: float = 0.0
	var stop_clip: String = ""      # the stop he is following, if any, and how far it has still to go (m)
	var stop_rem: float = 0.0

static var _profiles: Dictionary = {}
static var _checked: bool = false

static func _damp(a: float, b: float, lambda: float, dt: float) -> float:
	return lerpf(a, b, 1.0 - exp(-lambda * dt))

# A start or stop clip's speed over its own ground: per frame the root's distance (from the entry frame for a start, to
# the end for a stop) and speed, the speed made to fall steadily in a stop (a step's ripple must not speed him up).
static func _profile(name: String) -> Dictionary:
	if _profiles.has(name):
		return _profiles[name]
	CharData.ensure()
	var c: CharData.Clip = CharData.clips.get(name, null)
	var out := {}
	if c != null and c.has_root:
		var d := PackedFloat32Array()
		var v := PackedFloat32Array()
		var stop := name.begins_with("stop")
		var i0 := 0 if stop else int(CharMocap.start_frame(name))
		var z_end := c.root[(c.n - 1) * 3 + 1]
		var low := INF
		for i in range(i0, c.n):
			var s := c.speed_curve[i]
			if stop:
				low = minf(low, s)
				s = low
			d.append((z_end - c.root[i * 3 + 1]) if stop else (c.root[i * 3 + 1] - c.root[i0 * 3 + 1]))
			v.append(s)
		out = {"d": d, "v": v, "rate": float(RATE[name])}
	_profiles[name] = out
	return out

# the profile's speed (already RATE times the capture's) at a distance; d runs up through a start and down through a stop
static func _speed_at(P: Dictionary, dist: float, rising: bool) -> float:
	var d: PackedFloat32Array = P.d
	var v: PackedFloat32Array = P.v
	var n := d.size()
	var i := 0
	if rising:
		while i < n - 1 and d[i + 1] < dist:
			i += 1
	else:
		while i < n - 1 and d[i + 1] > dist:
			i += 1
	var j := mini(n - 1, i + 1)
	var span := d[j] - d[i]
	var u := clampf((dist - d[i]) / span, 0.0, 1.0) if absf(span) > 1e-6 else 0.0
	return lerpf(v[i], v[j], u) * float(P.rate)

## Metres he still travels if he lets go now (what CharMocap plays the stop clip by), NAN when he is not stopping.
static func stop_remaining(st: Foot) -> float:
	return st.stop_rem if st.stop_clip != "" else NAN

## One step of speed and line of travel. want: the heading asked for (NAN: none). pace: the speed asked for. landing: in
## the steps after a jump. Returns the speed he is heading for (what CharMocap takes as his intent).
static func steer(st: Foot, want: float, pace: float, landing: bool, dt: float) -> float:
	var target := pace
	var reversing := false
	if not is_nan(want):
		var angle := wrapf(want - st.move_heading, -PI, PI)
		var error := absf(angle)
		# Brake into a reversal before pivoting. A tight turn from rest takes a step around the supporting leg instead of
		# accelerating backwards.
		if error > 2.2 and st.speed > 0.45:
			target = 0.0
			reversing = true
		else:
			var limit := minf(TURN_MAX, TURN_ACCEL / maxf(st.speed, 0.01)) * dt
			st.move_heading += clampf(angle, -limit, limit)
			target *= clampf(1.24 - error * 0.53, 0.04, 1.0)
	if target <= 0.0 and not reversing:
		_stop(st, dt)
		return 0.0
	st.stop_clip = ""
	if reversing:
		st.start_clip = ""
		st.speed = maxf(0.0, st.speed - BRAKE_PLANT * dt)
		return 0.0
	# from a stand: along the start clip, until it has him at his pace
	if st.start_clip == "" and st.speed < START_FLOOR and pace > st.speed and not landing:
		var name := "start_run" if pace > RUN_FROM else "start_walk"
		if not _profile(name).is_empty():
			st.start_clip = name
			st.start_d = 0.0
	if st.start_clip != "":
		var P := _profile(st.start_clip)
		var v := _speed_at(P, st.start_d, true)
		var d: PackedFloat32Array = P.d
		if v >= pace or st.start_d >= d[d.size() - 1] or landing:
			st.start_clip = ""
		else:
			st.speed = minf(target, maxf(v, START_FLOOR))
			st.start_d += st.speed * dt
			return target
	var accel := LAND_ACCEL if landing else (BRAKE if target < st.speed else ACCEL)
	st.speed += clampf(_damp(0.0, target - st.speed, 16.0, dt), -accel * dt, accel * dt)
	return target

# letting go: down the stop clip's own speeds
static func _stop(st: Foot, dt: float) -> void:
	st.start_clip = ""
	if st.speed <= 0.0:
		st.speed = 0.0
		st.stop_clip = ""
		return
	if st.stop_clip == "":
		var name := "stop_run" if st.speed > RUN_FROM else "stop_walk"
		var P := _profile(name)
		if P.is_empty():   # (no clips: the capsule stand-in)
			st.speed = maxf(0.0, st.speed - BRAKE * dt)
			return
		# where the clip is going as fast as he is: from there it has stop_rem to go
		var d: PackedFloat32Array = P.d
		var v: PackedFloat32Array = P.v
		var i := 0
		while i < v.size() - 1 and v[i] * float(P.rate) > st.speed:
			i += 1
		st.stop_clip = name
		st.stop_rem = d[i]
		if i == 0 and v[0] * float(P.rate) < st.speed:   # faster than the clip ever is: braked down to it first
			st.stop_rem += (st.speed * st.speed - pow(v[0] * float(P.rate), 2.0)) / (2.0 * BRAKE_PLANT)
	var Q := _profile(st.stop_clip)
	var dq: PackedFloat32Array = Q.d
	var vq: PackedFloat32Array = Q.v
	var top := vq[0] * float(Q.rate)
	var want := _speed_at(Q, st.stop_rem, false) if st.stop_rem <= dq[0] else sqrt(top * top + 2.0 * BRAKE_PLANT * (st.stop_rem - dq[0]))
	st.speed = minf(st.speed, want)
	st.stop_rem -= st.speed * dt
	if st.stop_rem <= 0.004 or st.speed < 0.04:
		st.speed = 0.0
		st.stop_rem = 0.0

## Take the direction and distance the collider actually travelled. External pushes (passing cars, depenetration)
## cannot give the runner extra speed. Returns the heading he travelled along.
static func ground_motion(st: Foot, dx: float, dz: float, dt: float) -> float:
	var distance := Vector2(dx, dz).length()
	var speed := minf(st.speed, distance / maxf(dt, 1e-6))
	var heading := atan2(dx, dz) if speed > 0.04 else st.move_heading
	st.speed = 0.0 if speed < 0.02 else speed
	return heading

# ---- the jump's numbers ------------------------------------------------------------------------------------------
static func jump_kind(speed: float) -> String:
	return "run" if speed >= JUMP_RUN_FROM else "stand"

## seconds of gather before he leaves the ground
static func jump_pre_time(kind: String, speed: float) -> float:
	var K: Dictionary = JUMP[kind]
	return float(K.pre) if kind == "stand" else clampf(float(K.pre_d) / maxf(speed, 0.1), float(K.pre_min), float(K.pre_max))

## vertical speed he leaves the ground with: free fall brings him back to the height he left after the clip's own flight
static func jump_takeoff(kind: String) -> float:
	return GRAVITY * float(JUMP[kind].flight) / 2.0

## speed over the ground he flies with: his own, or from a stand the captured jump's
static func jump_speed(kind: String, speed: float) -> float:
	return float(JUMP.stand.travel) / float(JUMP.stand.flight) if kind == "stand" else speed

## seconds the landing takes
static func jump_land_time(kind: String, speed: float) -> float:
	var K: Dictionary = JUMP[kind]
	return float(K.land) if kind == "stand" else clampf(float(K.land_d) / maxf(speed, 0.1), float(K.land_min), float(K.land_max))

## How far through the flight he is, 0 leaving the ground .. 1 landing, from how long he has flown and how long until he
## reaches the ground under him (h below, falling at vy); a fall off an edge starts at the top of the arc.
static func jump_progress(t: float, vy: float, h: float, fall: bool) -> float:
	var left := (vy + sqrt(maxf(0.0, vy * vy + 2.0 * GRAVITY * maxf(h, 0.0)))) / GRAVITY
	var u := t / maxf(t + left, 1e-4)
	return 0.5 + 0.5 * u if fall else u

## How far his soles are above his root at this point of the flight (m): with it he clears what his feet clear.
static func jump_tuck(kind: String, u: float) -> float:
	CharData.ensure()
	var c: CharData.Clip = CharData.clips.get(String(JUMP[kind].clip), null)
	if c == null:
		return 0.0
	return CharData.curve_at(c.tuck, c.take + (c.land - c.take) * clampf(u, 0.0, 1.0))

## The constants above against the clips they were read from (once, when the clips are loaded).
static func check() -> void:
	if _checked:
		return
	_checked = true
	for kind: String in JUMP:
		var K: Dictionary = JUMP[kind]
		var c: CharData.Clip = CharData.clips.get(String(K.clip), null)
		if c == null:
			push_error("Locomotion: no clip %s in mocap.json; run pnpm mocap:bake and pnpm godot:export -- --only=mocap" % K.clip)
			continue
		var fps := (c.n - 1) / c.dur
		var flight := (c.land - c.take) / fps
		var z := func(i: int) -> float: return c.root[i * 3 + 1]
		var bad := absf(flight - float(K.flight)) > 0.02
		if kind == "stand":
			bad = bad or absf(c.take / fps - float(K.pre)) > 0.02 or absf(z.call(c.land) - z.call(c.take) - float(K.travel)) > 0.03
		else:
			bad = bad or absf(z.call(c.take) - float(K.pre_d)) > 0.03 or absf(c.take / fps - float(K.pre_max)) > 0.02 or absf(z.call(c.n - 1) - z.call(c.land) - float(K.land_d)) > 0.03
		if bad:
			push_error("Locomotion.JUMP.%s no longer matches clip %s (flight %.3f s, gather %.3f s over %.2f m, %.2f m in the air, landing over %.2f m): update the constants from pnpm mocap:bake" % [kind, K.clip, flight, c.take / fps, z.call(c.take), z.call(c.land) - z.call(c.take), z.call(c.n - 1) - z.call(c.land)])
	for name: String in RATE:
		if not CharData.clips.has(name):
			push_error("Locomotion: no clip %s in mocap.json" % name)
