class_name VehiclePhysics
extends RefCounted
## Port of src/vehicles/physics.js: arcade driving physics on a wet road. A bicycle model with separate front and rear
## tyre grip, load transfer, speed-sensitive steering, a handbrake that breaks rear grip, and collision of three circles
## along the car against the static world, parked cars and other cars. Fixed sub-steps (H_STEP), no randomness: the
## same inputs always give the same motion. Every constant is the JS one. Not VehicleBody3D on purpose: the feel must match.
##
## Wave 13 notes from the JS: the engine is power limited (full thrust a0 at low speed, then pw / speed, soft limiter over
## the last 8% below vtop); aero drag per style; at speed driving force eats less of the rear tyres' cornering grip (a
## stability aid fading in from 36 to 108 km/h) and an unwanted slide is eased back toward the direction of travel.

const H_STEP := 1.0 / 120.0
const G_ACC := 9.81

## Driver inputs, written by the player or by AI. throttle -1..1, brake 0..1, steer -1..1 (+ = left, as in JS).
class Controls extends RefCounted:
	var throttle: float = 0.0
	var brake: float = 0.0
	var steer: float = 0.0
	var handbrake: bool = false
	## set for the player's car: the throttle is a share of what the tyres can take (half a trigger, half the push)
	var analog: bool = false

## Physics state of one car (the JS `v.ph`). Body frame: x forward, y left.
class Ph extends RefCounted:
	var grip_k: float
	var brake_k: float
	var m: float
	var a: float   # CG to front axle
	var b: float   # CG to rear axle
	var izz: float
	var hcg: float
	var a0: float
	var pw: float
	var cd_a: float
	var vtop: float
	var vrev: float = 11.0
	var rad: float
	var offs: Array[float] = [0.0, 0.0, 0.0]
	var vx: float = 0.0
	var vy: float = 0.0
	var r: float = 0.0
	var steer: float = 0.0
	var ax: float = 0.0
	var ay: float = 0.0
	var spin: float = 0.0
	var slip_r: float = 0.0
	var slip_f: float = 0.0
	var hit_cool: float = 0.0
	var last_impact: float = 0.0
	var wheelspin: float = 0.0

static func _clamp(v: float, a: float, b: float) -> float:
	return a if v < a else (b if v > b else v)

static func _tyre(alpha: float, peak: float) -> float:
	return peak * sin(1.4 * atan(14.0 * alpha))

static func init_physics(v: Vehicle) -> void:
	var s: Dictionary = v.spec
	var style: String = s.style
	var sc: bool = style == "supercar"
	var police: bool = s.get("police", false)
	var p := Ph.new()
	p.grip_k = 1.5 if sc else 1.12
	p.brake_k = 1.2 if sc else 1.0
	p.m = s.mass
	p.a = s.wb * (0.53 if sc else 0.47)
	p.b = s.wb * (0.47 if sc else 0.53)
	p.izz = s.mass * (s.L * s.L + s.W * s.W) / 12.0 * 1.05
	p.hcg = 0.52 + (s.H - 1.45) * 0.5
	if sc:
		p.a0 = 9.4
	elif style == "suv":
		p.a0 = 4.3
	elif style == "pickup":
		p.a0 = 4.1
	elif style == "hatch":
		p.a0 = 4.5
	elif police:
		p.a0 = 5.6
	else:
		p.a0 = 4.6
	if s.has("pw"):
		p.pw = s.pw
	elif sc:
		p.pw = 330.0
	elif style == "suv":
		p.pw = 100.0
	elif style == "pickup":
		p.pw = 98.0
	elif style == "hatch":
		p.pw = 92.0
	elif police:
		p.pw = 128.0
	else:
		p.pw = 100.0
	if s.has("cdA"):
		p.cd_a = s.cdA
	elif sc:
		p.cd_a = 0.00045
	elif style == "suv" or style == "pickup":
		p.cd_a = 0.00068
	else:
		p.cd_a = 0.0006
	if s.has("vtop"):
		p.vtop = s.vtop
	elif sc:
		p.vtop = 88.0
	elif style == "pickup":
		p.vtop = 44.0
	elif style == "suv":
		p.vtop = 45.5
	elif style == "hatch":
		p.vtop = 47.0
	elif police:
		p.vtop = 55.0
	else:
		p.vtop = 49.5
	p.rad = s.W / 2.0 + 0.03
	var o: float = s.L / 2.0 - s.W / 2.0 - 0.03
	p.offs = [o, 0.0, -o]
	v.ph = p

## One fixed step of the driving model. `sys` is the VehicleSys (collision world, bounds, weather grip, hit reporting).
static func step_vehicle(v: Vehicle, h: float, sys: VehicleSys) -> void:
	var p: Ph = v.ph
	var c: Controls = v.controls
	var thr := _clamp(c.throttle, -1.0, 1.0)
	var brk := _clamp(c.brake, 0.0, 1.0)
	var steer_in := _clamp(c.steer, -1.0, 1.0)
	var hb: bool = c.handbrake
	var sp := absf(p.vx)
	# throttle against the direction of travel is braking first
	if thr * p.vx < 0.0 and sp > 0.6:
		brk = maxf(brk, absf(thr))
		thr = 0.0

	# speed-sensitive steering with a finite rack rate (on the handbrake the wheel may turn further at speed: the flick into a slide)
	var dmax: float
	if hb:
		dmax = 0.58 / (1.0 + (sp * sp) / 300.0)
	else:
		dmax = 0.6 / (1.0 + (sp * sp) / 150.0) * (1.0 + 0.35 * exp(-pow(sp / 24.0, 2.0)))
	var target := steer_in * dmax
	var rate := (4.2 if absf(target) < absf(p.steer) else 2.8) * (0.45 + 0.55 / (1.0 + sp / 25.0))
	p.steer += _clamp(target - p.steer, -rate * h, rate * h)
	var cd := cos(p.steer)
	var sd := sin(p.steer)

	# axle loads with longitudinal transfer
	var L := p.a + p.b
	var d_f := _clamp((p.m * p.ax * p.hcg) / L, -0.35 * p.m * G_ACC, 0.35 * p.m * G_ACC)
	var fzf := (p.m * G_ACC * p.b) / L - d_f
	var fzr := (p.m * G_ACC * p.a) / L + d_f
	# a soaked road in the rain gives less grip (weather grip: 1 dry, 0.85 fully wet)
	var wg := sys.weather_grip
	var mu_f := 1.16 * p.grip_k * wg
	var mu_r := (0.4 if hb else 1.24) * p.grip_k * wg

	# longitudinal forces
	var f_drive := 0.0
	if thr > 0.0 and p.vx < p.vtop:
		var vf := maxf(0.0, p.vx)
		f_drive = thr * p.m * minf(p.a0, p.pw / maxf(1.0, vf)) * minf(1.0, (p.vtop - vf) / (0.08 * p.vtop))
	elif thr < 0.0 and p.vx > -p.vrev:
		f_drive = thr * p.m * 3.6 * (1.0 - pow(maxf(0.0, -p.vx) / p.vrev, 2.0))
	var grip := mu_r * fzr * 0.97
	p.wheelspin = maxf(0.0, absf(f_drive) - grip) / (p.m * 4.0)
	# analog: the throttle is a share of what the tyres can take (traffic, which does not set it, drives as before)
	var share := absf(thr) if c.analog else 1.0
	f_drive = _clamp(f_drive, -grip * share, grip * share)
	# traction control while sliding (no handbrake): power is cut back as the body slip grows past 7 degrees
	if not hb and sp > 2.0:
		var b0 := absf(atan2(p.vy, maxf(absf(p.vx), 2.0)))
		f_drive *= 1.0 - 0.65 * _clamp((b0 - 0.12) / 0.3, 0.0, 1.0)
	var dirx := 1.0 if p.vx > 0.05 else (-1.0 if p.vx < -0.05 else 0.0)
	var f_brake_f := minf(brk * p.m * 13.5 * p.brake_k * 0.64, mu_f * fzf * 1.22)
	var f_brake_r := minf(brk * p.m * 13.5 * p.brake_k * 0.36, mu_r * fzr * 1.22)
	if hb:
		f_brake_r = maxf(f_brake_r, 0.95 * p.grip_k * wg * fzr)
		f_brake_f = maxf(f_brake_f, 0.3 * mu_f * fzf)
	var f_res := p.m * (0.22 + (1.1 if thr == 0.0 else 0.0) + p.cd_a * p.vx * p.vx)
	var fx := f_drive - dirx * (f_brake_f + f_brake_r + f_res)

	# slip angles (valid forward and in reverse) and lateral tyre forces
	var vmin := 2.5
	var vfl := p.vy + p.a * p.r
	var vlong_f := p.vx * cd + vfl * sd
	var vlat_f := -p.vx * sd + vfl * cd
	var af := atan2(vlat_f, maxf(absf(vlong_f), vmin))
	var ar := atan2(p.vy - p.b * p.r, maxf(sp, vmin))
	# the rear shares its grip between driving/braking and cornering
	var assist := 0.0 if hb else _clamp((sp - 10.0) / 20.0, 0.0, 1.0)
	# anti-lock brakes: braking takes only 30% as much of the rear cornering grip as locked
	var used_r: float
	if hb:
		used_r = 0.6
	else:
		used_r = _clamp(absf(f_drive - dirx * f_brake_r * 0.3) / maxf(1.0, mu_r * fzr), 0.0, 0.92) * (1.0 - 0.55 * assist)
	# the front tyres share their grip too: hard braking into a corner pushes wide
	var used_f := _clamp(f_brake_f / maxf(1.0, mu_f * fzf * 1.22), 0.0, 1.0)
	var fyf := -_tyre(af, mu_f * fzf) * sqrt(1.0 - 0.55 * used_f * used_f)
	var fyr := -_tyre(ar, mu_r * fzr) * sqrt(1.0 - used_r * used_r * 0.8)
	# at walking pace the tyres just hold the car
	var low_k := _clamp(sp / 4.0, 0.25, 1.0)
	p.slip_f = absf(af) * low_k
	p.slip_r = absf(ar) * low_k

	var ax_b := (fx - fyf * sd) / p.m
	var ay_b := (fyf * cd + fyr) / p.m
	var rdot := (p.a * fyf * cd - p.b * fyr) / p.izz
	# stability: yaw damping, stronger when the driver is not asking for a slide
	rdot -= p.r * (0.3 if hb else 1.2)
	# a slide nobody is asking for is eased back toward the way the car is going (body slip beyond 5 degrees)
	if not hb and sp > 3.0:
		var beta := atan2(p.vy, maxf(absf(p.vx), 3.0))
		var ex := signf(beta) * maxf(0.0, absf(beta) - 0.09)
		var sgn := signf(p.vx) if p.vx != 0.0 else 1.0
		rdot += 5.0 * ex * _clamp(sp / 10.0, 0.0, 1.0) * sgn
	p.vx += (ax_b + p.vy * p.r) * h
	p.vy += (ay_b - p.vx * p.r) * h
	p.r += rdot * h
	if not hb:
		p.vy -= p.vy * minf(1.0, 0.9 * h)
	p.r = _clamp(p.r, -2.6, 2.6)
	# braking must stop the car, never reverse it
	if dirx != 0.0 and f_drive == 0.0 and p.vx * dirx < 0.0:
		p.vx = 0.0
	if sp < 0.25 and thr == 0.0:
		p.vx *= 1.0 - minf(1.0, 6.0 * h)
		p.vy *= 1.0 - minf(1.0, 10.0 * h)
		p.r *= 1.0 - minf(1.0, 10.0 * h)
		if absf(p.vx) < 0.03:
			p.vx = 0.0
	p.ax += (ax_b - p.ax) * minf(1.0, 12.0 * h)
	p.ay += (ay_b - p.ay) * minf(1.0, 12.0 * h)

	# integrate pose
	v.heading += p.r * h
	var sh := sin(v.heading)
	var ch := cos(v.heading)
	var wx := sh * p.vx + ch * p.vy
	var wz := ch * p.vx - sh * p.vy
	v.pos.x += wx * h
	v.pos.z += wz * h
	p.spin += (p.vx * h) / float(v.spec.wr)

	# ---- collisions: static world and parked cars ------------------------------------------------
	var col: CollisionWorld = sys.collision
	var impact := 0.0
	var hit_tag := ""
	var hnx := 0.0
	var hnz := 0.0
	var hx := 0.0
	var hz := 0.0
	for pass_i in 2:
		for k in 3:
			var off: float = p.offs[k]
			var cx := v.pos.x + sh * off
			var cz := v.pos.z + ch * off
			var res := col.resolve_circle(Vector2(cx, cz), p.rad, v.pos.y, 1.3)
			var q := res.pos
			var nx := res.nx
			var nz := res.nz
			var hit := res.hit
			var tag := res.tag
			if sys.has_bounds:
				# the closed-off ends of the streets
				if q.x > sys.bounds_max.x - p.rad:
					q.x = sys.bounds_max.x - p.rad
					nx = -1.0
					nz = 0.0
					hit = true
					tag = "barrier"
				if q.x < sys.bounds_min.x + p.rad:
					q.x = sys.bounds_min.x + p.rad
					nx = 1.0
					nz = 0.0
					hit = true
					tag = "barrier"
				if q.y > sys.bounds_max.y - p.rad:
					q.y = sys.bounds_max.y - p.rad
					nx = 0.0
					nz = -1.0
					hit = true
					tag = "barrier"
				if q.y < sys.bounds_min.y + p.rad:
					q.y = sys.bounds_min.y + p.rad
					nx = 0.0
					nz = 1.0
					hit = true
					tag = "barrier"
			if not hit:
				continue
			var dx := q.x - cx
			var dz := q.y - cz
			v.pos.x += dx
			v.pos.z += dz
			# velocity of the contact point, and an impulse with the yaw lever arm
			var rx := sh * off
			var rz := ch * off
			var vcx := wx + p.r * off * ch
			var vcz := wz - p.r * off * sh
			var vn := vcx * nx + vcz * nz
			if vn < 0.0:
				var rn := rz * nx - rx * nz
				var e := 0.12
				var J := (-(1.0 + e) * vn) / (1.0 / p.m + (rn * rn) / p.izz)
				wx += (J / p.m) * nx
				wz += (J / p.m) * nz
				p.r += (J * rn) / p.izz
				# scrape along the wall: lose a little speed along it, in proportion to how hard we hit
				var tx := -nz
				var tz := nx
				var vt := wx * tx + wz * tz
				var dv := minf(absf(vt), (0.12 * J) / p.m) * signf(vt)
				wx -= tx * dv
				wz -= tz * dv
				if -vn > impact:
					impact = -vn
					hit_tag = tag
					hnx = nx
					hnz = nz
					hx = q.x - nx * p.rad
					hz = q.y - nz * p.rad
	if impact > 0.0:
		p.vx = sh * wx + ch * wz
		p.vy = ch * wx - sh * wz
		var other: Vehicle = null
		if hit_tag == "vehicle":
			sys.shove_parked(v, hx, hz, hnx, hnz, impact)
			other = sys.parked_near(hx, hz, v)
		report_hit(v, sys, impact, hnx, hnz, hx, hz, other)
	p.hit_cool -= h
	v.speed = p.vx
	v.vel = Vector3(sh * p.vx + ch * p.vy, 0.0, ch * p.vx - sh * p.vy)

static func report_hit(v: Vehicle, sys: VehicleSys, impact: float, nx: float, nz: float, x: float, z: float, other: Vehicle) -> void:
	var p: Ph = v.ph
	if impact < 1.2 or p.hit_cool > 0.0:
		return
	p.hit_cool = 0.22
	p.last_impact = impact
	var at := Vector3(x, v.pos.y + 0.5, z)
	v.damage(impact * 1.5, at)
	var n := Vector3(nx, 0.0, nz)
	if v.on_hit.is_valid():
		v.on_hit.call({"speed": impact, "normal": n, "other": other})
	sys.emit_hit(v, impact, other, at, n)

## Moving car against moving car: circles against circles, pushed apart by mass share.
static func collide_pair(a: Vehicle, b: Vehicle, sys: VehicleSys) -> void:
	var pa: Ph = a.ph
	var pb: Ph = b.ph
	var dx0 := b.pos.x - a.pos.x
	var dz0 := b.pos.z - a.pos.z
	var reach: float = (float(a.spec.L) + float(b.spec.L)) / 2.0 + 0.2
	if dx0 * dx0 + dz0 * dz0 > reach * reach:
		return
	var sa := sin(a.heading)
	var ca := cos(a.heading)
	var sb := sin(b.heading)
	var cb := cos(b.heading)
	var wa := pb.m / (pa.m + pb.m)
	var wb := 1.0 - wa
	var impact := 0.0
	var nxm := 0.0
	var nzm := 0.0
	var hx := 0.0
	var hz := 0.0
	for i in 3:
		for j in 3:
			var ax: float = a.pos.x + sa * pa.offs[i]
			var az: float = a.pos.z + ca * pa.offs[i]
			var bx: float = b.pos.x + sb * pb.offs[j]
			var bz: float = b.pos.z + cb * pb.offs[j]
			var dx := bx - ax
			var dz := bz - az
			var rr := pa.rad + pb.rad
			var d2 := dx * dx + dz * dz
			if d2 >= rr * rr:
				continue
			var d := sqrt(d2)
			if d == 0.0:
				d = 1e-3
			var nx := dx / d
			var nz := dz / d
			var pen := rr - d
			a.pos.x -= nx * pen * wa
			a.pos.z -= nz * pen * wa
			b.pos.x += nx * pen * wb
			b.pos.z += nz * pen * wb
			var rel := (b.vel.x - a.vel.x) * nx + (b.vel.z - a.vel.z) * nz
			if rel < 0.0:
				var J := (-1.2 * rel) / (1.0 / pa.m + 1.0 / pb.m)
				a.vel.x -= (J / pa.m) * nx
				a.vel.z -= (J / pa.m) * nz
				b.vel.x += (J / pb.m) * nx
				b.vel.z += (J / pb.m) * nz
				pa.r -= (J * (ca * pa.offs[i] * nx - sa * pa.offs[i] * nz)) / pa.izz * 0.6
				pb.r += (J * (cb * pb.offs[j] * nx - sb * pb.offs[j] * nz)) / pb.izz * 0.6
				pa.vx = sa * a.vel.x + ca * a.vel.z
				pa.vy = ca * a.vel.x - sa * a.vel.z
				pb.vx = sb * b.vel.x + cb * b.vel.z
				pb.vy = cb * b.vel.x - sb * b.vel.z
				if -rel > impact:
					impact = -rel
					nxm = nx
					nzm = nz
					hx = ax + nx * pa.rad
					hz = az + nz * pa.rad
	if impact > 0.0:
		report_hit(a, sys, impact, -nxm, -nzm, hx, hz, b)
		report_hit(b, sys, impact, nxm, nzm, hx, hz, a)
