class_name ChaseCam
extends RefCounted
## Port of src/game/chasecam.js. Where the lens wants to be behind a driven car, and how fast it may get there.
## The boom is fixed to the car and every change is sprung (critically damped), so nothing trails with speed:
##   - distance and FOV follow an eased, capped curve of speed (an S-curve: almost nothing at town speeds, most of the
##     change between about 80 and 180 km/h, flat beyond), from a speed that is itself smoothed
##   - acceleration lets the car pull away a little (up to +0.3 m), braking closes the lens in (up to -0.5 m) and dips it
##   - the boom swings after the car's heading on a spring, leans toward the way the car is travelling in a slide, and the
##     look point leads into the corner
##   - the lens follows the car's height on a slightly under-damped spring (a kerb or landing gives a small drop and settle)
##   - a faint shake only near top speed (above about 190 km/h, full at 300)
##   - the mouse swings the boom round; once it is let go for a second (and the car is moving) it eases back behind
## Everything depends on the car's dims, so any model frames the same way.
## After update() read: yaw, dist, cam_y, fov, pivot_y, look (x,y,z) and shake (sx,sy,sz).

const FOV := 57.0
const FOV_GAIN := 7.0           # degrees at rest, and added at the top of the curve
const DIST_GAIN := 1.1
const H_GAIN := -0.1            # metres added to the boom and to the height at the top of the curve
const ACCEL_LAG := 0.045
const LAG_MAX := 0.3
const BRAKE_IN := 0.5
const BRAKE_DIP := 0.1
const W_DIST := 2.0
const W_FOV := 1.6
const W_YAW := 4.6
const W_YAW_XFER := 2.4
const W_H := 7.5
const Z_H := 0.6
const RECENTRE_HOLD := 1.0
const W_RECENTRE := 2.2

# the eased, capped share of the speed effect: 0 at rest, 0.12 at 60 km/h, 0.5 at 115 km/h, 0.84 at 200, 0.95 at 300
static func speed_ease(s: float) -> float:
	var x := maxf(0.0, s) / 32.0
	var x3 := x * x * x
	return x3 / (1.0 + x3)

static func _sstep(a: float, b: float, x: float) -> float:
	var t := clampf((x - a) / (b - a), 0.0, 1.0)
	return t * t * (3.0 - 2.0 * t)

static func _angle_delta(a: float, b: float) -> float:
	return wrapf(b - a, -PI, PI)

# state (st in the JS)
var on: bool = false
var v: Vehicle = null
var s_s: float = 0.0     # smoothed speed
var a_s: float = 0.0     # smoothed acceleration
var last_sp: float = 0.0
var last_head: float = 0.0
var r_s: float = 0.0     # smoothed heading rate
var st_yaw: float = 0.0
var yaw_v: float = 0.0
var st_dist: float = 0.0
var dist_v: float = 0.0
var st_fov: float = 57.0
var fov_v: float = 0.0
var h_off: float = 0.0
var h_off_v: float = 0.0
var brk: float = 0.0
var brk_v: float = 0.0
var cam_y_s: float = 0.0
var cam_y_v: float = 0.0
var lead: float = 0.0
var lead_v: float = 0.0
var orbit_v: float = 0.0
var t: float = 0.0

# output
var yaw: float = 0.0
var dist: float = 0.0
var cam_y: float = 0.0
var fov: float = 57.0
var pivot_y: float = 1.0
var look: Vector3 = Vector3.ZERO
var shake: Vector3 = Vector3.ZERO

func _geo(car: Vehicle) -> Dictionary:
	var L: float = car.dims.get("length", 4.6)
	var H: float = car.dims.get("height", 1.45)
	return {"dist": 1.95 + 0.9 * L, "h": H + 0.92, "look": 0.35 + 0.62 * H, "pivot": 0.8 * H, "ahead": 0.55 * L}

func _targets(g: Dictionary, sS: float, aS: float) -> Dictionary:
	var k := speed_ease(sS)
	var lag := clampf(aS * ACCEL_LAG, -BRAKE_IN, LAG_MAX)
	var b := clampf(-aS / 9.0, 0.0, 1.0)
	return {"dist": g.dist + DIST_GAIN * k + lag, "fov": FOV + FOV_GAIN * k, "h": H_GAIN * k - BRAKE_DIP * b, "brk": b}

## one critically damped (z = 1) or under-damped spring step, semi-implicit, sub-stepped for long frames.
## k: which state ("yaw", "dist", ...); returns the new value.
func _spring(pos: float, vel: float, target: float, w: float, z: float, dt: float) -> Vector2:
	var n := maxi(1, ceili(dt * w / 0.25))
	var h := dt / n
	for i in n:
		vel += (-w * w * (pos - target) - 2.0 * z * w * vel) * h
		pos += vel * h
	return Vector2(pos, vel)

## put every spring at rest on its target (entering a car, a restart, a staged shot)
func reset(car: Vehicle, cam_yaw: float = NAN) -> void:
	var g := _geo(car)
	var s := absf(car.speed)
	var tg := _targets(g, s, 0.0)
	v = car
	on = true
	s_s = s
	a_s = 0.0
	last_sp = car.speed
	last_head = car.heading
	r_s = 0.0
	st_yaw = car.heading if is_nan(cam_yaw) else cam_yaw
	yaw_v = 0.0
	st_dist = tg.dist
	dist_v = 0.0
	st_fov = tg.fov
	fov_v = 0.0
	h_off = tg.h
	h_off_v = 0.0
	brk = 0.0
	brk_v = 0.0
	cam_y_s = car.pos.y
	cam_y_v = 0.0
	lead = 0.0
	lead_v = 0.0
	orbit_v = 0.0
	t = 0.0
	# (idle: 9 in the JS is the player's orbit_idle, kept by the caller)

## p: the player (fields orbit, pitch, orbit_idle are written by the mouse and eased back here); xfer: getting in or out
func update(car: Vehicle, dt: float, p: Object, xfer: bool) -> void:
	if not on or v != car:
		reset(car, car.heading)
	var g := _geo(car)
	t += dt
	var spd := car.speed
	var s := absf(spd)
	if dt > 0.0:
		# speed smoothed (0.6 s), and the car's own longitudinal acceleration (0.25 s), heading rate (0.15 s)
		s_s += (s - s_s) * (1.0 - exp(-dt / 0.6))
		var a := (spd - last_sp) / dt * (signf(spd) if spd != 0.0 else 1.0)
		last_sp = spd
		a_s += (clampf(a, -25.0, 25.0) - a_s) * (1.0 - exp(-dt / 0.25))
		var r := _angle_delta(last_head, car.heading) / dt
		last_head = car.heading
		r_s += (clampf(r, -3.0, 3.0) - r_s) * (1.0 - exp(-dt / 0.15))
	var tg := _targets(g, s_s, 0.0 if xfer else a_s)

	# the boom's heading: behind the car, leaning toward the way it is really going in a slide (forward only)
	var want := car.heading
	if spd > 4.0:
		var vy := atan2(car.vel.x, car.vel.z)
		var slip := _angle_delta(car.heading, vy)
		if absf(slip) < 1.4:
			want += clampf(slip, -0.6, 0.6) * 0.55
	# (stiffer at a crawl, where turns are tight: a U-turn keeps the car nearly square in the picture)
	var sp_yaw := _spring(st_yaw, yaw_v, st_yaw + _angle_delta(st_yaw, want), W_YAW_XFER if xfer else W_YAW + 3.0 * (1.0 - _sstep(5.0, 20.0, s)), 1.0, dt)
	st_yaw = sp_yaw.x
	yaw_v = sp_yaw.y

	# the mouse: p.orbit swings the boom; let go for a second while moving, it eases back (and the pitch with it)
	if p != null and not xfer:
		if p.orbit_idle < 0.05:
			orbit_v = 0.0
		var ready: bool = p.orbit_idle > RECENTRE_HOLD and (s > 2.0 or p.orbit_idle > 4.0)
		if ready:
			var w := W_RECENTRE * _sstep(RECENTRE_HOLD, RECENTRE_HOLD + 0.6, p.orbit_idle)   # eased in, never a jolt
			orbit_v += (-w * w * p.orbit - 2.0 * w * orbit_v) * dt
			p.orbit += orbit_v * dt
			p.pitch += (0.0 - p.pitch) * (1.0 - exp(-dt * w * 0.8))
			if absf(p.orbit) < 1e-4 and absf(orbit_v) < 1e-4:
				p.orbit = 0.0
				orbit_v = 0.0

	var sp := _spring(st_dist, dist_v, tg.dist, W_DIST, 1.0, dt)
	st_dist = sp.x
	dist_v = sp.y
	sp = _spring(st_fov, fov_v, tg.fov, W_FOV, 1.0, dt)
	st_fov = sp.x
	fov_v = sp.y
	sp = _spring(h_off, h_off_v, tg.h, 3.2, 1.0, dt)
	h_off = sp.x
	h_off_v = sp.y
	sp = _spring(brk, brk_v, tg.brk, 3.2, 1.0, dt)
	brk = sp.x
	brk_v = sp.y
	sp = _spring(cam_y_s, cam_y_v, car.pos.y, W_H, Z_H, dt)
	cam_y_s = sp.x
	cam_y_v = sp.y
	sp = _spring(lead, lead_v, clampf(r_s * 0.2, -0.13, 0.13) * _sstep(1.0, 6.0, s), 4.0, 1.0, dt)
	lead = sp.x
	lead_v = sp.y

	var pitch: float = 0.0 if (xfer or p == null) else p.pitch
	yaw = st_yaw + (0.0 if (xfer or p == null) else p.orbit)
	dist = st_dist
	fov = st_fov
	pivot_y = g.pivot
	cam_y = cam_y_s + g.h + h_off - pitch * 2.0
	var la := car.heading + lead
	look.x = car.pos.x + sin(la) * g.ahead
	look.z = car.pos.z + cos(la) * g.ahead
	look.y = cam_y_s + g.look - 0.12 * brk
	# a faint shake near top speed: slow, smooth, a centimetre or so, mostly up and down
	var sh := _sstep(52.0, 84.0, s_s)
	var tt := t
	shake.x = sh * 0.006 * (sin(tt * 31.7) + 0.6 * sin(tt * 47.3 + 1.1))
	shake.y = sh * 0.009 * (sin(tt * 37.9 + 0.4) + 0.5 * sin(tt * 59.1 + 2.3))
	shake.z = sh * 0.004 * sin(tt * 27.3 + 0.9)
