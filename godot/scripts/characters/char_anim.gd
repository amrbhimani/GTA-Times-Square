class_name CharAnim
extends RefCounted
## Procedural animation (port of src/characters/anim.js). Every frame the pose is rebuilt from scratch: locomotion (gait
## with leg IK so a planted foot never slides), idle, then layers for aiming, one-shots and states. The lead (and any
## character with use_mocap set) takes his locomotion from the motion-capture clips (char_mocap.gd) laid over the
## procedural pose, which then only feeds the layers below. Writes ch.rig (a CharRig); GameCharacter copies it to the
## Skeleton3D.

const HIPS := CharData.HIPS
const SPINE1 := CharData.SPINE1
const SPINE2 := CharData.SPINE2
const SPINE3 := CharData.SPINE3
const NECK := CharData.NECK
const HEAD := CharData.HEAD
const CLAV_L := CharData.CLAV_L
const UPPERARM_L := CharData.UPPERARM_L
const FOREARM_L := CharData.FOREARM_L
const HAND_L := CharData.HAND_L
const THIGH_L := CharData.THIGH_L
const SHIN_L := CharData.SHIN_L
const FOOT_L := CharData.FOOT_L
const TOE_L := CharData.TOE_L
const CLAV_R := CharData.CLAV_R
const UPPERARM_R := CharData.UPPERARM_R
const FOREARM_R := CharData.FOREARM_R
const HAND_R := CharData.HAND_R
const THIGH_R := CharData.THIGH_R
const SHIN_R := CharData.SHIN_R
const FOOT_R := CharData.FOOT_R
const TOE_R := CharData.TOE_R

const XYZ := CharMath.XYZ
const ZXY := CharMath.ZXY
const YXZ := CharMath.YXZ
const ZYX := CharMath.ZYX
const GRENADE_RELEASE := 0.39
# ---- aiming a firearm (DESIGN values, judged on the strips of character_test.gd --seq and main_bot.gd --anim)
const AIM_LEAN := 0.07       # rad the trunk leans into the gun, shared along the spine (he stood bolt upright, 3 degrees back)
const AIM_LEAD := 0.7        # rad the gun may point off the body's facing while the body is still turning to the view
const RECOIL_RISE := 0.025   # s for the kick to reach its peak
const RECOIL_SNAP := 0.055   # s time constant of the sharp part's return
const RECOIL_PUSH := 0.34    # s the slower push through arms and trunk lasts
const MAG_DOWN := Vector3(0, -1, 0)
const UMB := Vector3(0.17, 1.3, 0.2)   # where the umbrella handle is gripped, in rest-pose character space (x mirrored for the right hand)
const XA := Vector3(1, 0, 0)

class Foot extends RefCounted:
	var lock: bool = false
	var wx: float = 0.0
	var wz: float = 0.0
	var wyaw: float = 0.0
	var step: float = -1.0
	var sx: float = 0.0
	var sz: float = 0.0
	var syaw: float = 0.0
	var ox: float = 0.0
	var oz: float = 0.0
	var oyaw: float = 0.0
	var lx: float = 0.0
	var lz: float = 0.0
	var lyaw: float = 0.0
	var sw: bool = false
	var pf: float = 0.0
	var force: int = 0
	var sD: float = 0.0
	var z0: float = NAN
	var p0: float = NAN
	var air: bool = false
	var sy: float = 0.0
	var sp: float = 0.0
	var ly: float = 0.0
	var lp: float = 0.0
	var tb: float = 0.0

class JumpSt extends RefCounted:
	var ph: String = ""
	var flew: bool = false
	var last: Array[Vector3] = [Vector3.ZERO, Vector3.ZERO]
	var n: int = 0

class State extends RefCounted:
	var speed: float = 0.0
	var strafe: float = 0.0
	var aiming: bool = false
	var pitch: float = 0.0
	var crouch: float = 0.0
	var spd: float = 0.0
	var vx: float = 0.0
	var vz: float = 0.0
	var phase: float = 0.0
	var t: float = 0.0
	var seed: float = 0.0
	var aim_w: float = 0.0
	var aim_hold: float = 0.0
	var act: String = ""
	var act_t: float = 0.0
	var shoot_t: float = 9.0
	var hit_t: float = 9.0
	var hands_w: float = 0.0
	var hands_up: bool = false
	var seat_w: float = 0.0
	var die_t: float = -1.0
	var turn: float = 0.0
	var settled: bool = false
	var feet: Array[Foot] = [Foot.new(), Foot.new()]
	var ws: float = 0.0
	var lean: float = 0.0
	var surge := 0.0
	var follow := 0.0
	var look_target := 0.0
	var glance := 0.0
	var glance_chest := 0.0
	var noticed := false
	var glance_end := 0.0
	var grip_w: float = 0.0
	var hit_x: float = 0.0
	var hit_z: float = 1.0
	var has_last: bool = false
	var last_x: float = 0.0
	var last_z: float = 0.0
	var step_cool: float = 0.0
	var prone: bool = false
	var carry_w: float = 0.0
	var gun_hold: Dictionary = {}
	var reload_t: float = 9.0
	var reload_dur: float = 1.0
	var guard_w: float = 0.0
	var guard_hold: float = 0.0
	var punch_t: float = 9.0
	var punch_side: int = 0
	var throw_t: float = 9.0
	# set later by animate
	var spd_s: float = 0.0
	var dir_a: float = 0.0
	var sign_s: float = 1.0
	var tread_t: float = 0.0
	var tread: bool = false
	var step_drop: float = 0.0
	var step_drop_t: float = 0.0
	var g_y: float = NAN
	var leg_len: float = 0.0
	var mv_s: float = 0.0
	var pose_w: float = 1.0
	var last_weapon: String = ""
	var has_last_weapon: bool = false
	var draw_t: float = 9.0
	var jump: JumpSt = null
	var mo: CharMocap.MoState = null
	var mo_ms: float = 0.0
	var mo_n: int = 0

	func _init(p_seed: float = 0.0) -> void:
		seed = p_seed
		phase = p_seed * 0.37
		t = p_seed * 10.0

static func new_state(seed: float) -> State:
	return State.new(seed)

# ---- throw timing (throw_motion.js) -----------------------------------------------------------------
static func _ease(a: float, b: float, t: float) -> float:
	var u := clampf((t - a) / (b - a), 0.0, 1.0)
	return u * u * (3.0 - 2.0 * u)

static func throw_weight(t: float) -> float:
	return _ease(0.0, 0.09, t) * (1.0 - _ease(0.55, 0.87, t))

static func throw_wind(t: float) -> float:
	return _ease(0.03, 0.23, t)

static func throw_cast(t: float) -> float:
	return _ease(0.28, GRENADE_RELEASE + 0.035, t)

static func throw_follow(t: float) -> float:
	return _ease(GRENADE_RELEASE, 0.55, t)

static func _lerp(a: float, b: float, t: float) -> float:
	return a + (b - a) * t

# ---- the pose ---------------------------------------------------------------------------------------
static func animate(ch: GameCharacter, dt: float) -> void:
	var s: State = ch.anim
	var b: CharRig = ch.rig
	var H: Dictionary = CharHolds.get_holds()["fists"] if ch.stowed else ch.hold
	var gun: bool = H.has("firearm")
	var armed: bool = ch.armed
	var holding: bool = gun or H.has("blade") or (H.has("thrown") and ch.held_shown)
	if gun:
		s.gun_hold = H
	if s.settled:
		return
	s.t += dt
	# ---- smoothed inputs
	var k := 1.0 - exp(-dt * 13.0)
	var hlag := CharMath.wrap_pi(ch.heading - ch.body_yaw)
	var cl := cos(hlag)
	var sl := sin(hlag)
	var tvz := s.speed * cl - s.strafe * sl
	var tvx := s.speed * sl + s.strafe * cl
	var tm := Vector2(tvz, tvx).length()
	s.spd_s += (tm - s.spd_s) * k
	if tm > 0.05:
		var da := CharMath.wrap_pi(atan2(tvx, tvz) - s.dir_a)
		s.dir_a = atan2(tvx, tvz) if s.spd_s < 0.3 else s.dir_a + da * (1.0 - exp(-dt * 11.0))
	s.vz = s.spd_s * cos(s.dir_a)
	s.vx = s.spd_s * sin(s.dir_a)
	var spd := s.spd_s
	var stopping := tm < 0.3 and spd > 0.12
	var sign_t := -1.0 if (s.vz < -0.05 and absf(s.vz) > absf(s.vx)) else 1.0
	s.sign_s += (sign_t - s.sign_s) * (1.0 - exp(-dt * 8.0))
	var sign := s.sign_s
	var move := CharMath.sstep(0.05, 0.7, spd)
	var run := CharMath.sstep(2.6, 4.6, spd)
	var L := clampf(0.9 + 0.45 * spd, 0.9, 3.7)
	var D := clampf(_lerp(0.95, 0.8, minf(1.0, run * 1.6)) / L, 0.2, 0.6)   # a foot stays down for at most 95 cm of travel
	var mo: bool = ch.use_mocap and CharData.mocap_ready
	if not mo:
		s.phase += dt * spd / L
		if spd < 0.12 and s.die_t < 0.0:
			s.phase = floorf(s.phase) + (0.12 if s.ws > 0.0 else 0.62)   # standing: ready to set off, the free leg just about to swing
	var ph := s.phase
	var dead := s.die_t >= 0.0
	s.aim_hold = maxf(0.0, s.aim_hold - dt)
	var want_aim: bool = (s.aiming or s.aim_hold > 0.0) and gun and not dead and ch.state == "normal"
	s.aim_w += ((1.0 if want_aim else 0.0) - s.aim_w) * (1.0 - exp(-dt * 8.5))
	s.hands_w += ((1.0 if (s.hands_up and not dead) else 0.0) - s.hands_w) * (1.0 - exp(-dt * 7.0))
	var seat_target := 1.0 if (ch.state == "driving" or s.act == "enter_car" or ch.seat_t > 0.5) else 0.0
	if ch.seat_t >= 0.0:
		s.seat_w = ch.seat_t
	else:
		s.seat_w += (seat_target - s.seat_w) * (1.0 - exp(-dt * 6.0))
	var aim_w := s.aim_w
	var seat := s.seat_w
	s.carry_w += ((1.0 if (gun and H.get("two", false) and not dead and ch.state == "normal" and seat_target == 0.0) else 0.0) - s.carry_w) * (1.0 - exp(-dt * 9.0))
	s.guard_hold = maxf(0.0, s.guard_hold - dt)
	s.guard_w += ((1.0 if (H.has("melee") and (s.aiming or s.guard_hold > 0.0) and not dead and ch.state == "normal" and seat_target == 0.0) else 0.0) - s.guard_w) * (1.0 - exp(-dt * 11.0))
	s.shoot_t += dt
	s.hit_t += dt
	s.step_cool -= dt
	s.reload_t += dt
	s.punch_t += dt
	s.throw_t += dt
	# flinch: how hard (0..1.5), and from where in the body's own frame
	var hq := s.hit_t / 0.55
	var hit_h := sin(PI * pow(hq, 0.6)) * (1.0 - hq) * 1.5 if (hq < 1.0 and not dead) else 0.0
	var hx := s.hit_x
	var hz := s.hit_z
	# is he really moving over the ground, or walking on the spot (a showcase)? Only real movement can plant a foot in the world
	var tread := false
	var pos2 := Vector2(ch.position.x, ch.position.z)
	if s.has_last and dt > 1e-3:
		s.tread_t = s.tread_t + dt if (spd > 0.5 and pos2.distance_to(Vector2(s.last_x, s.last_z)) / dt < 0.05) else 0.0
	tread = s.tread_t > 0.2
	s.tread = tread
	s.last_x = pos2.x
	s.last_z = pos2.y
	s.has_last = true
	# ---- reset to the rest pose
	b.reset(CharData.NBONES if ch.has_fingers else CharData.NB)
	# ---- pelvis
	var idle := 1.0 - move
	var t := s.t
	var sd := s.seed
	var wst := (1.0 if posmod(int(floorf(sd * 7.3)), 2) != 0 else -1.0) * (1.0 if sin(t * 0.21 + sd * 3.0) > -0.25 else -1.0)
	if s.ws == 0.0:
		s.ws = wst
	s.ws += (wst - s.ws) * (1.0 - exp(-dt * 1.3))
	var ws := s.ws
	var stand := idle * (1.0 - aim_w * 0.65) * (1.0 - minf(1.0, s.crouch))
	var lz := ws * stand
	var sway := sin(t * 0.45 + sd)
	var off := _lerp(0.05, D / 2.0, run)
	var swing_k := 1.0 - aim_w * 0.6
	var drop0 := _lerp(0.046, 0.08, minf(1.0, run * 1.6)) * move
	var drop := drop0 + s.crouch * 0.28 + 0.004 * idle + aim_w * 0.03 * idle + 0.012 * aim_w * move
	var bob := _lerp(0.03, 0.045, run) * move * cos(2.0 * TAU * (ph - off))
	var yaw := -_lerp(0.1, 0.17, run) * move * cos(TAU * ph) * swing_k * sign
	var roll_i := 0.115 * lz + 0.014 * idle * sway   # pelvis tilt while standing
	var roll_w := _lerp(0.055, 0.04, run) * move * cos(TAU * (ph - D / 2.0))   # pelvis drops toward the swinging leg
	# Posture is personal. Nobody with a gun in hand slouches; everybody else walks with their own forward lean
	var civ := 0.0 if (armed or gun) else 1.0
	var h1 := CharMath.frac(sd * 3.71 + 0.13)
	var h2 := CharMath.frac(sd * 5.37 + 0.41)
	var h3 := CharMath.frac(sd * 7.93 + 0.27)
	var pockets := 1.0 if (civ > 0.0 and ch.umbrella == 0 and h2 < 0.55) else 0.0
	var hunch := civ * (1.0 - seat_target) * (0.0 if dead else 1.0) * minf(1.1, 0.25 + 0.5 * h1 + (0.4 if ch.umbrella != 0 else 0.0) + (0.35 if ch.hood_up else 0.0) + pockets * 0.25)
	var lean := (_lerp(0.06 + 0.07 * h1 * civ, 0.26, run) * move * sign + s.crouch * 0.25) + 0.035 * hunch * idle
	# going into a turn the body banks toward the inside of it and the chest and head lead
	s.lean += (clampf(-s.turn * 0.05, -0.26, 0.26) * minf(1.0, spd / 3.2) - s.lean) * (1.0 - exp(-dt * 6.0))
	var lead_t := clampf(s.turn * 0.04, -0.3, 0.3) * (0.4 + 0.6 * move) * (1.0 - aim_w)
	s.step_drop = s.step_drop + (s.step_drop_t - s.step_drop) * (1.0 - exp(-dt * 18.0))   # a long step needs the hips lower to reach it
	s.step_drop_t = 0.0
	# Walking, the hips ride over the supporting leg like an inverted pendulum
	var wv := move * (1.0 - CharMath.sstep(1.9, 2.9, spd))
	var gait := drop0 + bob
	var hips_rest_y := CharData.bone_rest[HIPS].y
	if wv > 0.001:
		if s.leg_len == 0.0:
			s.leg_len = CharData.bone_len[SHIN_L] + CharData.bone_len[FOOT_L]
		var LEG := s.leg_len * 0.986
		var St0 := D * L
		var zf0 := _lerp(0.35, 0.27, run) * St0
		var hj := 9.0
		for side in 2:
			var f := CharMath.frac(ph + side * 0.5)
			if f >= D:
				continue
			var u := f / D
			var pp := (-0.32 * (1.0 - u / 0.14) * (1.0 - run) if u < 0.14 else _lerp(1.0, 1.15, run) * pow(CharMath.sstep(_lerp(0.55, 0.2, run), 1.0, u), 1.3)) * move
			var ay := 0.127 * sin(pp) - 0.055 * (1.0 - cos(pp)) if pp >= 0.0 else -0.07 * sin(pp) - 0.085 * (1.0 - cos(pp))
			var zp := 0.127 * (1.0 - cos(pp)) + 0.055 * sin(pp) if pp >= 0.0 else 0.07 * (cos(pp) - 1.0) + 0.085 * sin(pp)
			var z := (zf0 - u * St0) * move + zp - 0.012
			hj = minf(hj, 0.085 + ay + sqrt(maxf(0.0, LEG * LEG - z * z)) + 0.12 * CharMath.sstep(0.74, 1.0, u))   # (pushing off, the trailing knee bends)
		var hip_j := CharData.bone_rest[THIGH_L].y   # (the hip joint sits this far below the hips bone)
		if hj < 9.0:
			s.g_y = (hj - hip_j) if (is_nan(s.g_y) or wv < 0.05) else s.g_y + (hj - hip_j - s.g_y) * (1.0 - exp(-dt * 30.0))
		gait = _lerp(gait, maxf(0.0, hips_rest_y - (hips_rest_y if is_nan(s.g_y) else s.g_y)), wv)
	var hp := b.pos[HIPS]
	hp.y = hips_rest_y - (gait + drop - drop0 + s.step_drop)
	if hit_h != 0.0:
		hp.x -= 0.035 * hit_h * hx
		hp.z -= 0.05 * hit_h * hz
	hp.x += 0.022 * move * (1.0 - run * 0.6) * cos(TAU * (ph - D / 2.0)) + 0.012 * idle * sway + 0.062 * lz
	b.pos[HIPS] = hp
	b.set_e(HIPS, lean * 0.3, yaw + 0.16 * lz, roll_w + roll_i + s.lean)
	var breath := sin(t * 1.55 + sd * 3.0)
	# the trunk leans over the supporting leg and the shoulders counter the pelvis
	b.set_e(SPINE1, lean * 0.25 + 0.03 * hunch, -yaw * 0.55 - 0.07 * lz, -roll_w * 0.5 - roll_i * 0.55)
	b.set_e(SPINE2, lean * 0.25 + 0.01 * breath * idle + 0.03 * stand + 0.07 * hunch, -yaw * 0.65 - 0.07 * lz, -roll_w * 0.55 - roll_i * 0.55)
	b.set_e(SPINE3, lean * 0.2 - 0.024 * breath + 0.035 * stand + 0.1 * hunch, -yaw * 0.7 - 0.06 * lz, -roll_w * 0.45 - roll_i * 0.5)
	b.set_e(NECK, -lean * 0.3 + 0.01 * breath - 0.03 * stand + 0.1 * hunch, yaw * 0.4, roll_w * 0.25 + roll_i * 0.35)
	b.set_e(HEAD, -lean * 0.4 - 0.03 * idle - 0.1 * hunch + 0.22 * civ * CharMath.sstep(0.72, 0.9, h3), yaw * 0.45 + (0.14 * sin(t * 0.23 + sd * 2.0) - 0.24 * ws) * idle * (1.0 - aim_w) + 0.16 * (h3 - 0.5) * move * civ, roll_w * 0.2 + roll_i * 0.3 + 0.02 * idle * sin(t * 0.31 + sd) + 0.05 * ws * stand)
	b.add_e(SPINE2, 0, lead_t * 0.5, 0.3 * s.lean)
	b.add_e(NECK, 0, lead_t * 0.5, -0.5 * s.lean)
	b.add_e(HEAD, -clampf(s.pitch, -0.6, 0.6) * 0.3 * (1.0 - aim_w) * (1.0 if (armed or gun) else 0.0), lead_t, -0.4 * s.lean)   # and he looks where the view looks, up or down
	# shoulders
	var cs := cos(TAU * ph)
	b.set_e(CLAV_L, 0, 0.05 * move * cs * sign, 0.025 * breath + 0.02 - 0.03 * lz)
	b.set_e(CLAV_R, 0, 0.05 * move * cs * sign, -0.025 * breath - 0.02 - 0.03 * lz)
	# ---- arms
	var S := _lerp(0.27, 0.8, run) * move * sign
	var elb := _lerp(0.24, 1.5, CharMath.sstep(1.6, 3.6, spd)) * move
	var hang := (roll_i * 0.6 + roll_w * 0.5) * (1.0 - run)
	var gk := 0.6 if holding else 1.0
	var lag := cos(TAU * (ph - 0.04 + 0.27 * CharMath.sstep(1.6, 5.2, spd)))
	var out_arm: float = ch.arm_out
	b.set_e(UPPERARM_L, S * lag + (0.1 + 0.15 * ws + 0.03 * sin(t * 0.5 + sd)) * idle, 0.05, -0.035 * idle + 0.02 * move + 0.07 * run * move + hang + 0.05 * maxf(0.0, lz) + out_arm, ZXY)
	b.set_e(UPPERARM_R, -S * lag * gk + (0.1 - 0.15 * ws + 0.03 * sin(t * 0.5 + sd + 2.0)) * idle + (0.06 * move * (1.0 - run) if holding else 0.0), -0.05, 0.035 * idle - 0.02 * move - 0.07 * run * move + hang - 0.05 * maxf(0.0, -lz) - out_arm, ZXY)
	b.set_e(FOREARM_L, -(elb + (0.36 + 0.26 * ws) * idle + _lerp(0.34, 0.35, run) * move * maxf(0.0, -lag)), 0, 0)
	b.set_e(FOREARM_R, -(elb * (0.8 if holding else 1.0) + ((0.3 - 0.12 * ws) if holding else (0.36 - 0.26 * ws)) * idle + (0.22 * move * (1.0 - run) if holding else 0.0) + _lerp(0.34, 0.35, run) * move * maxf(0.0, lag) * gk), 0, 0)
	b.set_e(HAND_L, 0, -0.25, 0)
	b.set_e(HAND_R, -0.12 if holding else 0.0, 0.1 if holding else 0.25, 0)
	# civilians: a free hand goes into a coat pocket; a hand that carries a bag or a case holds it at its own height
	if civ > 0.0 and not dead and seat < 0.5 and s.hands_w < 0.5:
		var cs0: int = ch.carry_side
		var open: int = ch.umbrella
		for side in 2:
			var sg := -1 if side else 1
			var up := UPPERARM_R if side else UPPERARM_L
			var fo := FOREARM_R if side else FOREARM_L
			var cl_b := CLAV_R if side else CLAV_L
			if sg == open:
				continue
			if sg == cs0:
				b.blend_e(up, 0.05, sg * 0.05, sg * -0.03, 0.55, ZXY)
				b.add_e(fo, -(0.08 + 0.62 * h3 * h3), 0, 0)
				continue
			if pockets == 0.0 or (h2 > 0.3 and side == (0 if h1 < 0.5 else 1)):
				continue   # some keep only one hand in a pocket
			b.blend_e(up, 0.24, sg * -0.3, sg * 0.03, 0.85, ZXY)
			b.set_e(fo, -0.6, 0, 0)
			b.add_e(cl_b, 0, 0, sg * 0.07)
	# ---- seated / dying root motion before the legs are solved
	var dk1 := 0.0
	var dk2 := 0.0
	if dead:
		s.die_t += dt
		dk1 = CharMath.sstep(0.0, 0.42, s.die_t)
		dk2 = CharMath.sstep(0.28, 1.05, s.die_t)
	root_states(b, s, sd, dk1, dk2, seat, ch.bend, dead, 0.0)
	if dead and s.die_t > 1.5:
		s.settled = true
	# ---- legs
	var St := D * L
	var zf := _lerp(0.35, 0.27, run) * St
	var p_end := _lerp(1.0, 1.15, run)
	var dirx := s.vx / spd if spd > 0.05 else 0.0
	var dirz := s.vz / spd if spd > 0.05 else 1.0
	s.mv_s += (move - s.mv_s) * (1.0 - exp(-dt * 10.0))
	var mv := move
	var sc: float = ch.sc
	var ry := ch.body_yaw
	var cy := cos(ry)
	var sy := sin(ry)
	var gx: float = ch.position.x
	var gz: float = ch.position.z
	for side in 2:
		var sg := -1.0 if side else 1.0
		var thigh := THIGH_R if side else THIGH_L
		var shin := SHIN_R if side else SHIN_L
		var foot := FOOT_R if side else FOOT_L
		var toe := TOE_R if side else TOE_L
		var f := CharMath.frac(ph + side * 0.5)
		var Fs: Foot = s.feet[side]
		# a foot that has left the ground stays in its swing until that swing ends
		if Fs.sw and f < Fs.pf - 0.3:
			Fs.sw = false
		if Fs.force != 0:
			if not Fs.sw and (not s.feet[1 - side].sw or Fs.force > 1):
				Fs.sw = true
				Fs.sD = minf(f, 0.9)
			Fs.force = 0
		if not Fs.sw and f >= D:
			Fs.sw = true
			Fs.sD = minf(f, 0.9)
			Fs.z0 = zf - St
		Fs.pf = f
		var free := maxf(0.0, -lz * sg)
		var aim_s := aim_w * idle
		var lat := sg * (_lerp(0.105, 0.075, move) + 0.035 * free + 0.025 * aim_s)
		var lz0 := idle * sg * 0.012 + 0.07 * free - 0.03 * maxf(0.0, lz * sg) + aim_s * (0.07 if sg > 0.0 else -0.09)
		if Fs.sw and Fs.lock and move >= 0.3 and not stopping:
			var dx := (Fs.wx - gx) / sc
			var dz := (Fs.wz - gz) / sc
			Fs.z0 = clampf(((dx * cy - dz * sy - lat) * dirx + (dx * sy + dz * cy - lz0) * dirz) / maxf(move, 0.3), zf - St - 0.15, zf - 0.05)
			Fs.sD = minf(f, 0.9)
		var z := 0.0
		var y := 0.0
		var p := 0.0
		var toe_bend := 0.0
		var zpv := 0.0
		var st := true
		var su := 0.0
		if not Fs.sw:
			var u := minf(1.0, f / D)
			var kk := pow(CharMath.sstep(_lerp(0.55, 0.2, run), 1.0, u), 1.3)
			p = p_end * kk
			z = zf - u * St
			y = 0.0
			if u < 0.14:
				p = -0.32 * (1.0 - u / 0.14) * (1.0 - run)
			Fs.p0 = p   # (a foot picked up early, to step round a turn, starts its swing from the pitch it had)
		else:
			var u := clampf((f - Fs.sD) / (1.0 - Fs.sD), 0.0, 1.0)
			var z0 := (zf - St) if is_nan(Fs.z0) else Fs.z0
			# the swing leaves the ground and meets it again at the ground's own speed
			var gs := St * (1.0 - Fs.sD) / D
			var m0 := -minf(gs, _lerp(1.7, 1.0, run))
			var m1 := -minf(gs, 2.7)
			var u2 := u * u
			var u3 := u2 * u
			z = (2.0 * u3 - 3.0 * u2 + 1.0) * z0 + (u3 - 2.0 * u2 + u) * m0 + (-2.0 * u3 + 3.0 * u2) * zf + (u3 - u2) * m1
			y = 0.045 * pow(sin(PI * u), 0.6) + _lerp(0.06, 0.3, run) * pow(sin(PI * pow(u, _lerp(1.0, 0.8, run))), 1.2)
			var p0 := p_end if is_nan(Fs.p0) else Fs.p0
			p = _lerp(p0, -0.32 * (1.0 - run), CharMath.sstep(0.0, 1.0, u)) + run * 0.7 * sin(PI * u)
			st = false
			su = u
			toe_bend = -maxf(0.0, p0) * 0.9 * (1.0 - CharMath.sstep(0.0, 0.3, u))   # the toes uncurl through the first of the swing
		z *= mv
		y *= mv
		p *= mv
		if stopping:
			z = 0.0
			y = 0.0
			p = 0.0   # told to stop: the feet go straight for where he will stand
		# standing: the free leg is set a little forward and out, knee eased, heel barely raised
		var pf := 0.16 * free
		p += pf
		# the foot turns about whatever part of it is on the ground: the heel while the toes are up, the ball once the heel is
		if p >= 0.0:
			zpv = 0.127 * (1.0 - cos(p)) + 0.055 * sin(p)
			y += 0.127 * sin(p) - 0.055 * (1.0 - cos(p))
		else:
			zpv = 0.07 * (cos(p) - 1.0) + 0.085 * sin(p)
			y += -0.07 * sin(p) - 0.085 * (1.0 - cos(p))
		toe_bend = -maxf(0.0, p) if st else toe_bend * move - pf
		var bx := lat + dirx * z
		var bz := lz0 + dirz * z
		var leg_ik := (1.0 - dk2) * (1.0 - seat)
		var F: Foot = Fs
		var lift := 0.0
		var fyaw := 0.0
		var p_add := 0.0
		# A foot on the ground stays where it was put down, in the world, whatever the body above it does.
		if leg_ik > 0.5 and not tread and dt > 2e-4:
			var wx := gx + (bx * cy + bz * sy) * sc
			var wz := gz + (-bx * sy + bz * cy) * sc
			if st or move < 0.3 or stopping:
				var tx := wx
				var tz := wz
				var ty := ry
				if not F.lock and F.step < 0.0 and F.air and not st:   # stopping with a foot in the air: it comes down as a step
					F.sy = F.ly
					F.sp = F.lp
					F.step = 0.0
					F.sx = gx + (F.lx * cy + F.lz * sy) * sc
					F.sz = gz + (-F.lx * sy + F.lz * cy) * sc
					F.syaw = ry + F.lyaw
				F.air = false
				if F.step >= 0.0:   # mid-step
					F.step += dt / 0.24
					var q := minf(1.0, F.step)
					var e := q * q * (3.0 - 2.0 * q)
					var sd2 := Vector2(F.sx - wx, F.sz - wz).length() / sc
					var hump := sin(PI * q)
					tx = lerpf(F.sx, wx, e)
					tz = lerpf(F.sz, wz, e)
					ty = ry + CharMath.wrap_pi(F.syaw - ry) * (1.0 - e)
					lift = (0.04 + 0.1 * sd2) * hump + F.sy * (1.0 - e)
					p_add = F.sp * (1.0 - e)
					s.step_drop_t = maxf(s.step_drop_t, 0.14 * sd2 * hump)   # (it comes down from whatever height and pitch it had)
					if q >= 1.0:
						F.step = -1.0
						F.lock = true
						F.wx = wx
						F.wz = wz
						F.wyaw = ry
						s.step_cool = 0.1
						F.sy = 0.0
						F.sp = 0.0
				elif not F.lock:
					F.lock = true
					F.wx = wx
					F.wz = wz
					F.wyaw = ry
				else:
					var dev := Vector2(F.wx - wx, F.wz - wz).length()
					var dy := absf(CharMath.wrap_pi(ry - F.wyaw))
					if dev > 0.7:
						F.wx = wx
						F.wz = wz
						F.wyaw = ry   # he was put somewhere else
					elif (move < 0.3 and tm < 0.3) or stopping:
						var far := Vector2(F.wx - gx - (sg * 0.092 * cy) * sc, F.wz - gz + (sg * 0.092 * sy) * sc).length() > 0.56 * sc   # the body has run on past it
						if (dev > 0.085 or dy > 0.5) and ((s.feet[1 - side].step < 0.0 and s.step_cool <= 0.0) or far):
							F.step = 0.0
							F.sx = F.wx
							F.sz = F.wz
							F.syaw = F.wyaw
							F.sy = 0.0
							F.sp = 0.0
					else:   # moving: it stays put for as long as the leg can reach it and the ankle can take the twist
						var hx0 := gx + ((sg * 0.092 + b.pos[HIPS].x) * cy + b.pos[HIPS].z * sy) * sc
						var hz0 := gz + (-(sg * 0.092 + b.pos[HIPS].x) * sy + b.pos[HIPS].z * cy) * sc
						var rr := Vector2(F.wx - hx0, F.wz - hz0).length()
						var mx := 0.66 * sc
						if rr > mx or dy > 0.6:
							F.force = 2 if (rr > mx * 1.04 or dy > 0.85) else 1   # about to be out of reach, or twisted too far: pick it up and step
						if rr > mx:
							F.wx = hx0 + (F.wx - hx0) * mx / rr
							F.wz = hz0 + (F.wz - hz0) * mx / rr
						if dy > 0.9:
							F.wyaw = ry - signf(CharMath.wrap_pi(ry - F.wyaw)) * 0.9
					tx = F.wx
					tz = F.wz
					ty = F.wyaw
				var dx2 := (tx - gx) / sc
				var dz2 := (tz - gz) / sc
				bx = dx2 * cy - dz2 * sy
				bz = dx2 * sy + dz2 * cy
				fyaw = CharMath.wrap_pi(ty - ry)
			else:
				F.air = true
				if F.lock:
					var dx3 := (F.wx - gx) / sc
					var dz3 := (F.wz - gz) / sc
					F.ox = dx3 * cy - dz3 * sy - bx
					F.oz = dx3 * sy + dz3 * cy - bz
					F.oyaw = CharMath.wrap_pi(F.wyaw - ry)
					F.lock = false   # it leaves from exactly where it stood
				elif F.step >= 0.0:
					F.step = -1.0
					F.ox = F.lx - (bx + dirx * zpv)
					F.oz = F.lz - (bz + dirz * zpv)
					F.oyaw = F.lyaw
				var fade := 1.0 - CharMath.sstep(0.0, 0.55, su)
				bx += F.ox * fade
				bz += F.oz * fade
				fyaw = F.oyaw * fade
		else:
			F.lock = false
			F.step = -1.0
			F.ox = 0.0
			F.oz = 0.0
			F.oyaw = 0.0
		var tgx := bx + dirx * zpv
		var tgz := bz + dirz * zpv
		F.lx = tgx
		F.lz = tgz
		F.lyaw = fyaw
		F.ly = y + lift
		F.lp = p + p_add
		F.tb = toe_bend if (st and F.lock) else F.tb + (toe_bend - F.tb) * (1.0 - exp(-dt * 28.0))   # the toes follow, they do not flick
		if leg_ik > 0.001:
			var ql := b.ik2(thigh, shin, foot, Vector3(tgx, 0.085 + y + lift, tgz - 0.012), Vector3(sg * (0.14 + 0.3 * free), 0, 1).normalized(), -1.0, _lerp(0.965, 0.993, wv))
			b.q[foot] = CharMath.qinv(ql) * CharMath.euler(p + p_add, sg * (0.16 + 0.2 * free) * (1.0 - move * 0.6) + fyaw, 0, YXZ)
			b.set_e(toe, F.tb, 0, 0)
		leg_states(b, s, side, dk2, seat)
	# The eyes/head lead a glance and the shoulders follow, then ease back more slowly.
	if not mo and not dead and (s.look_target != 0.0 or absf(s.glance) + absf(s.glance_chest) > 0.001):
		s.glance += (s.look_target - s.glance) * (1.0 - exp(-dt * (11.0 if s.look_target != 0.0 else 5.0)))
		s.glance_chest += (s.glance - s.glance_chest) * (1.0 - exp(-dt * 4.0))
		b.add_e(SPINE3, 0, 0.16 * s.glance_chest, 0)
		b.add_e(NECK, 0, 0.32 * s.glance, -0.045 * s.glance)
		b.add_e(HEAD, 0, 0.52 * s.glance, 0)
	# ---- the lead: motion capture over the procedural pose (which then only feeds the layers below)
	if mo:
		var t0 := Time.get_ticks_usec()
		CharMocap.lead_pose(ch, s, {"dt": dt, "sc": sc, "spd": spd, "aim_w": aim_w, "guard_w": s.guard_w, "dir_a": s.dir_a, "intent": ch.move_intent if ch.move_intent >= 0.0 else (spd if tm > 0.05 else 0.0)})
		# Upper-body inertia over the capture, leaving the foot solver and turn bank intact.
		var weight := 0.0 if dead or ch.jump != null or ch.bend != 0.0 or ch.reach != null else (1.0 - seat) * (1.0 - aim_w) * (1.0 - s.guard_w)
		var push := clampf((tvz - s.vz) * 0.105, -0.135, 0.18)
		s.surge += (push - s.surge) * (1.0 - exp(-dt * 14.0))
		s.follow += (s.surge - s.follow) * (1.0 - exp(-dt * 6.0))
		var tilt := weight * (1.55 * s.surge - 0.55 * s.follow)
		b.add_e(SPINE1, tilt * 0.48, 0, 0)
		b.add_e(SPINE2, tilt * 0.34, 0, 0)
		b.add_e(SPINE3, tilt * 0.18, 0, 0)
		b.add_e(NECK, -0.42 * tilt, 0, 0)
		b.add_e(HEAD, -0.38 * tilt, 0, 0)
		_lead_arms(ch, b, CharMath.sstep(1.8, 3.2, spd) if (holding and not H.get("two", false) and not dead) else 0.0)
		root_states(b, s, sd, dk1, dk2, seat, ch.bend, dead, ch.bend_side)
		if ch.mocap_feet:
			CharMocap.lead_feet(ch, s, dt, (1.0 - dk2) * (1.0 - seat))
		for side in 2:
			leg_states(b, s, side, dk2, seat)
		s.mo_ms += (Time.get_ticks_usec() - t0) / 1000.0
		s.mo_n += 1
	# ---- feet sent to points in the world (getting into and out of a car)
	if ch.feet_t != null:
		for side in 2:
			var T: Variant = ch.feet_t.get("R" if side else "L", null)
			if T == null or not (float(T.get("w", 0.0)) > 0.001):
				continue
			var sg := -1.0 if side else 1.0
			var thigh := THIGH_R if side else THIGH_L
			var shin := SHIN_R if side else SHIN_L
			var foot := FOOT_R if side else FOOT_L
			var toe := TOE_R if side else TOE_L
			var dx := (float(T["x"]) - gx) / sc
			var dz := (float(T["z"]) - gz) / sc
			var ft := Vector3(dx * cy - dz * sy, (float(T["y"]) - ch.position.y) / sc, dx * sy + dz * cy)
			var q2 := b.q[thigh]
			var q3 := b.q[shin]
			var qs := b.q[foot]
			var qa := b.q[toe]
			var ql := b.ik2(thigh, shin, foot, ft, Vector3(sg * float(T.get("out", 0.25)), float(T.get("up", 0.0)), 1).normalized(), -1.0, 0.99)
			var fy: float = (float(T["wyaw"]) - ry) if T.has("wyaw") else float(T.get("yaw", 0.0))
			b.q[foot] = CharMath.qinv(ql) * CharMath.euler(float(T.get("p", 0.0)), fy, 0, YXZ)
			b.set_e(toe, -maxf(0.0, float(T.get("p", 0.0))) * 0.6, 0, 0)
			var w := minf(1.0, float(T["w"]))
			if w < 0.999:
				b.q[thigh] = CharMath.qslerp(q2, b.q[thigh], w)
				b.q[shin] = CharMath.qslerp(q3, b.q[shin], w)
				b.q[foot] = CharMath.qslerp(qs, b.q[foot], w)
				b.q[toe] = CharMath.qslerp(qa, b.q[toe], w)
	# ---- jump
	if ch.jump != null and not dead and seat < 0.5:
		if not mo:
			jump_layer(ch, s, b, dt)   # (the lead's jump is the captured clip: CharMocap.lead_pose)
		elif String(ch.jump["phase"]) == "air":
			var jm: Dictionary = ch.jump
			var m := -minf(0.0, float(jm.get("vy", 0.0))) * dt * 1.2
			CharMocap.lead_ground(ch, (minf(0.0, float(jm.get("gy", 0.0))) + m) / sc + 0.002, jm.get("from", null), m)   # (the body moves after it is posed: the next frame's ground too)
	elif s.jump != null:
		s.jump = null
	# ---- hands up
	if s.hands_w > 0.001:
		var w := s.hands_w
		var sw := 0.04 * sin(t * 2.1)
		b.blend_e(UPPERARM_L, 0, PI / 2.0, 1.75 + sw, w, ZYX)
		b.blend_e(UPPERARM_R, 0, -PI / 2.0, -1.75 + sw, w, ZYX)
		b.blend_e(FOREARM_L, -1.35, 0, 0, w)
		b.blend_e(FOREARM_R, -1.35, 0, 0, w)
		b.blend_e(HAND_L, 0, 0.2, 0, w)
		b.blend_e(HAND_R, 0, -0.2, 0, w)
		b.blend_e(CLAV_L, 0, 0, 0.25, w)
		b.blend_e(CLAV_R, 0, 0, -0.25, w)
	# ---- a firearm in the hands
	var arm_w := maxf(aim_w, s.carry_w)
	if arm_w > 0.001:
		_firearm(ch, s, b, H, gun, aim_w, arm_w, run, move, ph, ch.one_handed)
	# ---- fists and knife: a guard, a straight punch from either hand, a slash; and the overarm throw of a grenade
	var gw := s.guard_w
	var thw := throw_weight(s.throw_t) if (H.has("thrown") and not dead) else 0.0
	if (gw > 0.001 or thw > 0.001) and seat < 0.5:
		_melee_throw(s, b, H, gw, thw)
	# ---- open umbrella: it rides on the chest, the hand goes to its handle
	if ch.umbrella != 0 and not dead and seat < 0.5:
		var sg := float(ch.umbrella)
		var up := UPPERARM_L if sg > 0.0 else UPPERARM_R
		var fo := FOREARM_L if sg > 0.0 else FOREARM_R
		var ha := HAND_L if sg > 0.0 else HAND_R
		b.fk(SPINE3)
		var a := b.fp
		var q3 := b.fq
		var hp2 := q3 * Vector3(sg * (UMB.x - 0.01), UMB.y - 1.34, UMB.z - 0.08 + 0.018) + a
		var hq2 := q3 * CharMath.euler(-PI / 2.0, 0, 0)
		var ql2 := b.ik2(up, fo, ha, hp2, Vector3(sg * 0.45, -1, -0.35).normalized(), 1.0)
		b.q[ha] = CharMath.qinv(ql2) * hq2
	# ---- seated arms on the wheel
	if seat > 0.001:
		for side in 2:
			var sg := -1.0 if side else 1.0
			var up := UPPERARM_R if side else UPPERARM_L
			var fo := FOREARM_R if side else FOREARM_L
			var ha := HAND_R if side else HAND_L
			var q2 := b.q[up]
			var q3 := b.q[fo]
			b.ik2(up, fo, ha, Vector3(sg * 0.17, 0.9, 0.42), Vector3(sg * 0.6, -1, -0.2).normalized(), 1.0)
			var ww := seat * ch.wheel_w
			b.q[up] = CharMath.qslerp(q2, b.q[up], ww)
			b.q[fo] = CharMath.qslerp(q3, b.q[fo], ww)
			b.blend_e(ha, -0.5, sg * 0.3, 0, ww)
	# ---- a hand sent to a point in the world (a door handle, the pull inside a door)
	if ch.reach != null:
		for side in 2:
			var R: Variant = ch.reach.get("R" if side else "L", null)
			if R == null or not (float(R.get("w", 0.0)) > 0.001):
				continue
			var sg := -1.0 if side else 1.0
			var up := UPPERARM_R if side else UPPERARM_L
			var fo := FOREARM_R if side else FOREARM_L
			var ha := HAND_R if side else HAND_L
			var dx := (float(R["x"]) - gx) / sc
			var dz := (float(R["z"]) - gz) / sc
			var hp3 := Vector3(dx * cy - dz * sy, (float(R["y"]) - ch.position.y) / sc, dx * sy + dz * cy)
			# (the point is for the palm, 7 cm past the wrist along the hand: solved twice)
			var gp := hp3
			b.fk(up)
			var tdir := (hp3 - b.fp).normalized()
			hp3 -= tdir * 0.07
			var q2 := b.q[up]
			var q3 := b.q[fo]
			var qs := b.q[ha]
			for it in 2:
				b.ik2(up, fo, ha, hp3, Vector3(sg * 0.7, -0.6, -0.5).normalized(), 1.0)
				b.set_e(ha, 0, sg * 0.35, 0)
				if it == 0:
					b.fk(ha)
					var cp := b.fp + b.fq * Vector3(0, -0.07, 0)
					hp3 += gp - cp
			var w := minf(1.0, float(R["w"]))
			if w < 0.999:
				b.q[up] = CharMath.qslerp(q2, b.q[up], w)
				b.q[fo] = CharMath.qslerp(q3, b.q[fo], w)
				b.q[ha] = CharMath.qslerp(qs, b.q[ha], w)
	# ---- drawing a weapon: the right hand goes back to the hip for it and comes up with it in the hand
	if ch.weapon_id != s.last_weapon or not s.has_last_weapon:
		if s.has_last_weapon:
			s.draw_t = 0.0
		s.last_weapon = ch.weapon_id
		s.has_last_weapon = true
	if s.draw_t < 0.45 and not dead and seat < 0.5 and ch.state == "normal":
		s.draw_t += dt
		var u := s.draw_t / 0.45
		var w := pow(sin(PI * minf(1.0, u)), 0.8)
		ch.draw_hide = u < 0.42
		b.fk(HIPS)
		var hp4 := b.fp + b.fq * Vector3(-0.21, 0.02, -0.1)
		var q2 := b.q[UPPERARM_R]
		var q3 := b.q[FOREARM_R]
		b.ik2(UPPERARM_R, FOREARM_R, HAND_R, hp4, Vector3(-0.5, 0.1, -1).normalized(), 1.0)
		b.q[UPPERARM_R] = CharMath.qslerp(q2, b.q[UPPERARM_R], w)
		b.q[FOREARM_R] = CharMath.qslerp(q3, b.q[FOREARM_R], w)
	else:
		ch.draw_hide = false
	# ---- fingers (only the lead has finger bones)
	if ch.has_fingers:
		_fingers(ch, s, b, H, gun, holding, aim_w, seat)
	# ---- somebody standing about (ch.pose): looking up at the screens, taking a photograph, sitting on a bench
	if ch.pose != "" and not dead:
		_stand_pose(ch, s, b, move, sd)
	# ---- flinch
	if hit_h != 0.0:   # the body gives away from the blow
		var h := hit_h
		var sdn := 1 if hx >= 0.0 else -1
		b.add_e(SPINE1, -0.1 * h * hz, 0.08 * h * hx, 0.07 * h * hx)
		b.add_e(SPINE2, -0.13 * h * hz, 0.12 * h * hx, 0.09 * h * hx)
		b.add_e(SPINE3, -0.1 * h * hz, 0.14 * h * hx, 0.06 * h * hx)
		b.add_e(NECK, 0.1 * h * hz, 0, -0.05 * h * hx)
		b.add_e(HEAD, 0.24 * h * hz, -0.1 * h * hx, -0.08 * h * hx)
		b.add_e(CLAV_L, 0, 0, 0.14 * h)
		b.add_e(CLAV_R, 0, 0, -0.14 * h)
		b.add_e(UPPERARM_L if sdn > 0 else UPPERARM_R, -0.22 * h, 0, 0.18 * h * sdn)
	# ---- collapse
	if dead:
		var e1 := dk1 * (1.0 - dk2)
		var e2 := dk2
		b.blend_e(SPINE1, 0.25, 0, 0, e1)
		b.blend_e(SPINE2, 0.25, 0, 0, e1)
		b.blend_e(HEAD, 0.4, 0, 0, e1)
		b.blend_e(SPINE1, -0.04, 0.05, 0.04, e2)
		b.blend_e(SPINE2, -0.05, 0.1, 0.06, e2)
		b.blend_e(SPINE3, -0.05, 0.08, 0.03, e2)
		if s.prone:
			b.blend_e(NECK, 0.12, 0.35, 0, e2)
			b.blend_e(HEAD, 0.1, 0.75, 0, e2)
		else:
			b.blend_e(NECK, -0.1, 0.25, 0, e2)
			b.blend_e(HEAD, -0.12, 0.6, 0.1, e2)
		b.blend_e(CLAV_L, 0, 0, 0.1, e2)
		b.blend_e(CLAV_R, 0, 0, -0.05, e2)
		b.blend_e(UPPERARM_L, 0.16, PI / 2.0, 1.15, e2, ZYX)
		b.blend_e(FOREARM_L, -1.25, 0, 0, e2)
		b.blend_e(HAND_L, 0.2, 0.3, 0, e2)
		b.blend_e(UPPERARM_R, 0.2, -0.5, -0.62, e2, ZYX)
		b.blend_e(FOREARM_R, -0.45, 0, 0, e2)
		b.blend_e(HAND_R, 0, -0.9, 0.2, e2)
		if e1 > 0.0:
			b.blend_e(UPPERARM_L, -0.4, 0, 0.5, e1 * 0.8, ZXY)
			b.blend_e(UPPERARM_R, -0.3, 0, -0.5, e1 * 0.8, ZXY)

# ---- layers kept out of animate() to keep it readable -------------------------------------------------------

static func _firearm(ch: GameCharacter, s: State, b: CharRig, H: Dictionary, gun: bool, aim_w: float, arm_w: float, run: float, move: float, ph: float, one_handed: bool) -> void:
	var HG: Dictionary = H if gun else (s.gun_hold if not s.gun_hold.is_empty() else CharHolds.get_holds()["pistol"])
	var two: float = 1.0 if HG.get("two", false) else 0.0
	var kick: float = float(HG.get("kick", 1.0))
	var pitch := clampf(s.pitch, -1.1, 1.1)
	# he leans into the gun (AIM_LEAN, shared along the trunk; the lead's pelvis and knees add theirs in
	# CharMocap._combat_stance) and the head stays level
	b.add_e(SPINE1, AIM_LEAN * 0.27 * aim_w, 0, 0)
	b.add_e(SPINE2, (AIM_LEAN * 0.33 - pitch * 0.25) * aim_w, 0, 0)
	b.add_e(SPINE3, (AIM_LEAN * 0.4 - pitch * 0.25) * aim_w, 0, 0)
	b.blend_e(CLAV_L, 0, -0.18, 0.12, aim_w)
	b.blend_e(CLAV_R, 0, 0.18, -0.12, aim_w)
	var tw := 0.0
	if aim_w > 0.001:
		var want := float(HG.get("bladed", 0.66)) * aim_w
		for it in 2:
			b.fk(UPPERARM_L)
			var pa := b.fp
			b.fk(UPPERARM_R)
			var pb := b.fp
			var dy := clampf(atan2(pa.z - pb.z, pa.x - pb.x) - want, -0.8, 0.8)
			b.add_e(SPINE2, 0, dy * 0.45, 0)
			b.add_e(SPINE3, 0, dy * 0.55, 0)
			tw += dy
	b.add_e(NECK, (-pitch * 0.2 - AIM_LEAN * 0.45 + 0.12 * two) * aim_w, -tw * 0.47, -0.08 * aim_w * two)
	b.add_e(HEAD, (-pitch * 0.2 - AIM_LEAN * 0.45 + 0.1 * two) * aim_w, -tw * 0.47, (-0.2 * two - 0.06 * (1.0 - two)) * aim_w)
	# The kick. A sharp blow that is over in a tenth of a second (the gun driven back and its muzzle up) and a slower
	# push that the arms, shoulders and trunk take and give back over a third of a second (RECOIL_*).
	var st := s.shoot_t
	var rk := minf(1.0, st / RECOIL_RISE) * exp(-maxf(0.0, st - RECOIL_RISE) / RECOIL_SNAP) if st < 0.6 else 0.0
	var rk_slow := sin(PI * minf(1.0, st / RECOIL_PUSH)) * exp(-st / (RECOIL_PUSH * 0.45)) if st < RECOIL_PUSH else 0.0
	var rk_a := rk * minf(kick, 1.7)
	var rk_b := rk_slow * minf(kick, 2.4)
	var rk_p := (rk_a * 0.2 + rk_b * 0.05) * (0.5 if two > 0.0 else 1.0)
	var cp_ := cos(pitch + rk_p)
	var sp_ := sin(pitch + rk_p)
	# The body turns toward the view at a limited rate; the arms do not wait for it: the gun points where he looks at
	# once, up to AIM_LEAD off the body's own facing.
	var lag := clampf(CharMath.wrap_pi(ch.heading - ch.body_yaw), -AIM_LEAD, AIM_LEAD) * aim_w
	var cl_ := cos(lag)
	var sl_ := sin(lag)
	var gdir := Vector3(sl_ * cp_, sp_, cl_ * cp_)   # gun forward
	var gup := Vector3(-sl_ * sp_, cp_, -cl_ * sp_)   # gun up
	var gside := Vector3(cl_, 0, -sl_)   # gun left
	var gp: Vector3
	var aim: Array = HG["aim"]
	if two > 0.0 and not one_handed:
		# A long gun is built into the shoulder: the middle of its butt plate sits in the pocket in front of the right shoulder
		var bt: Array = HG["butt"]
		b.fk(SPINE3)
		var q3 := b.fq
		b.fk(UPPERARM_R)
		gp = b.fp
		gp += q3 * Vector3(0.05, 0.005, 0.085)
		gp += gdir * (-float(bt[2]) - rk_a * 0.022 - rk_b * 0.03) + gup * (-float(bt[1]) + rk_a * 0.006) - gside * float(bt[0])
	else:
		b.fk(HEAD)
		var eye := b.fp + b.fq * Vector3(-0.012, 0.09, 0.07)
		gp = eye + gdir * (float(aim[0]) - rk_a * 0.045 - rk_b * 0.035) + gup * (float(aim[1]) + rk_a * 0.02 + rk_b * 0.012)
		gp += gside * (-0.1 if one_handed else float(aim[2]))
	var gq := CharMath.basis_quat(gside, gup, gdir)
	if two > 0.0 and aim_w < 0.999:
		# carried: the grip at the right of the waist, the gun across the body to the left
		b.fk(SPINE3)
		var cq := b.fq
		var cpos := b.fp
		var cz := Vector3(_lerp(0.5, 0.56, run), _lerp(-0.36, 0.36, run), 0.84).normalized()
		var cx := Vector3(-0.25, 1, 0.1).cross(cz).normalized()
		var cy := cz.cross(cx)
		var cq2 := cq * CharMath.basis_quat(cx, cy, cz)
		cpos += cq * Vector3(-0.18 + 0.012 * move * sin(TAU * ph), -0.21 + 0.04 * run + 0.012 * move * cos(2.0 * TAU * ph), 0.14)
		gp = cpos.lerp(gp, aim_w)
		gq = CharMath.qslerp(cq2, gq, aim_w)
	# reloading: the gun tips up and rolls its magazine toward the left hand, which leaves it for the magazine and comes back
	var ru := s.reload_t / s.reload_dur
	var rw := CharMath.sstep(0.0, 0.16, ru) * (1.0 - CharMath.sstep(0.84, 1.0, ru)) if ru < 1.0 else 0.0
	if rw != 0.0:
		gq = gq * CharMath.euler(-0.32 * rw, 0, 0.42 * rw)
		gp.y -= 0.045 * aim_w * rw
	# the magazine leaves the gun along its well, is changed out of sight, and goes back
	var held: Node3D = ch.held
	var mag_o: Node3D = held.get_meta("mag") if (gun and held != null and held.has_meta("mag")) else null
	var md: Vector3 = held.get_meta("magDir") if (gun and held != null and held.has_meta("magDir")) else MAG_DOWN
	var mo := CharMath.sstep(0.16, 0.36, ru) * (1.0 - CharMath.sstep(0.6, 0.8, ru)) * (0.15 if HG.get("pump", false) else 0.22) if rw != 0.0 else 0.0
	if mag_o != null:
		mag_o.position = md * mo
		if HG["id"] == "launcher":
			mag_o.visible = ch.launcher_loaded or (rw != 0.0 and ru > 0.52)
		else:
			mag_o.visible = rw == 0.0 or ((ru > 0.42) if HG.get("pump", false) else not (ru > 0.42 and ru < 0.54))
	var gun_m := Transform3D(Basis(gq), gp)
	var slide: Variant = HG.get("slide", null)
	var sv := 0.0
	if slide != null:
		var sl0: float = float(slide[0])
		var sl1: float = float(slide[1])
		if s.shoot_t > sl0 and s.shoot_t < sl0 + sl1:
			sv = sin((s.shoot_t - sl0) / sl1 * PI)
	for side in (1 if one_handed else 2):
		var up := UPPERARM_L if side else UPPERARM_R
		var fo := FOREARM_L if side else FOREARM_R
		var ha := HAND_L if side else HAND_R
		var hm: Transform3D
		if side:
			var lm: Transform3D = HG.get("left", CharHolds.LEFT_IN_GUN)
			var org := lm.origin
			if HG.get("pump", false) and sv != 0.0:
				org.z -= float(slide[2]) * sv   # the left hand works the pump
			if rw != 0.0 and HG.has("mag"):
				var m1 := CharMath.sstep(0.04, 0.16, ru) * (1.0 - CharMath.sstep(0.82, 0.97, ru))
				var mg: Array = HG["mag"]
				org.x = _lerp(org.x, float(mg[0]), m1) + md.x * mo
				org.y = _lerp(org.y, float(mg[1]), m1) + md.y * mo
				org.z = _lerp(org.z, float(mg[2]), m1) + md.z * mo
			lm.origin = org
			hm = gun_m * lm
		else:
			hm = gun_m * CharHolds.HAND_IN_GUN
		var hq := CharMath.rot_of(hm.basis)
		var q2 := b.q[up]
		var q3 := b.q[fo]
		var qs := b.q[ha]
		var pole: Vector3
		if side:
			pole = Vector3(0.75, -1, -0.15)
		else:
			pole = Vector3(-0.7, -1, -0.15).lerp(Vector3(-0.22, -0.25, -1), two * (1.0 - aim_w))   # carried, the right elbow is back and out
		var ql := b.ik2(up, fo, ha, hm.origin, pole.normalized(), 1.0)
		b.q[ha] = CharMath.qinv(ql) * hq
		if arm_w < 0.999:
			b.q[up] = CharMath.qslerp(q2, b.q[up], arm_w)
			b.q[fo] = CharMath.qslerp(q3, b.q[fo], arm_w)
			b.q[ha] = CharMath.qslerp(qs, b.q[ha], arm_w)
	if rk != 0.0 or rk_slow != 0.0:   # the kick runs up the arms into the shoulders and rocks the trunk back
		b.add_e(SPINE1, -0.022 * rk_b, 0, 0)
		b.add_e(SPINE2, -0.03 * rk_b, 0.02 * rk_b * two, 0)
		b.add_e(SPINE3, -0.02 * rk_a - 0.03 * rk_b, 0.03 * rk_b * two, 0)
		b.add_e(HEAD, 0.02 * rk_a + 0.04 * rk_b, 0, 0)
		b.add_e(CLAV_R, 0, 0, -0.05 * rk_a - 0.04 * rk_b)
	if ch.slide != null and gun and slide != null:
		ch.slide.position.z = -float(slide[2]) * sv

# s from the punch to the fist's arrival: the fists' hit_at (weapons.gd, weapons.js), when the blow lands
const PUNCH_HIT := 0.09
# The fists' guard and blows (DESIGN, against a trained fighter's orthodox guard; measured by the character test's GUARD
# report): the wrists, in the chest's (spine3) frame, put the lead (left) fist at cheek height and the rear one at the
# chin, a forearm's width apart, the lead further out; the elbows hang down and in by the ribs (GUARD_POLE, x towards
# the midline); the trunk stands up over the stance (CharMocap._combat_stance) with the shoulders down. A jab or a cross
# drives the fist straight out from the shoulder at chin height (the arm then straight) while the shoulders turn through
# (JAB_TURN, CROSS_TURN; the rear hand's blow turns them further, as a cross does), and both come back to the guard.
const GUARD_LEAD := Vector3(0.09, 0.195, 0.35)
const GUARD_REAR := Vector3(-0.08, 0.205, 0.26)
const GUARD_POLE := Vector3(-0.15, -1.0, 0.1)
const GUARD_BLADE := -0.14       # rad the shoulders stand turned, the left ahead
const GUARD_SHRUG := 0.08        # rad the collarbones are drawn down
const JAB_REACH := Vector3(-0.07, 0.11, 0.38)    # added to the lead wrist at full extension (x: towards the midline)
const CROSS_REACH := Vector3(0.1, 0.1, 0.46)
const JAB_TURN := 0.3
const CROSS_TURN := 0.7

static func _melee_throw(s: State, b: CharRig, H: Dictionary, gw: float, thw: float) -> void:
	var knife: bool = H.has("blade")
	var pt := s.punch_t
	var pe := 0.0 if knife else (CharMath.sstep(0.0, PUNCH_HIT, pt) if pt < PUNCH_HIT else 1.0 - CharMath.sstep(0.1, 0.36, pt))
	var psg := -1 if s.punch_side != 0 else 1
	var sq := CharMath.sstep(0.0, 0.22, pt) if knife else 0.0
	var sa := ((CharMath.sstep(0.0, 0.05, pt) if pt < 0.24 else 1.0 - CharMath.sstep(0.24, 0.46, pt)) if knife else 0.0)
	var tt := s.throw_t
	var wind := throw_wind(tt)
	var cast := throw_cast(tt)
	var follow := throw_follow(tt)
	# the shoulders go with the blow: the punching side comes forward; a throw winds back, then through
	var turn := (JAB_TURN if s.punch_side != 0 else CROSS_TURN) * pe * psg
	var tw := gw * (GUARD_BLADE + turn + 0.3 * sa * (sq - 0.35)) + thw * _lerp(-0.66 * wind, 0.64, cast)
	b.add_e(SPINE1, thw * (-0.14 * wind + 0.35 * follow), tw * 0.25, thw * (0.09 * wind - 0.14 * follow))
	b.add_e(SPINE2, 0, tw * 0.35, 0)
	b.add_e(SPINE3, 0, tw * 0.4, 0)
	b.add_e(NECK, 0, -tw * 0.5, 0)
	b.add_e(HEAD, 0, -tw * 0.5, 0)
	b.add_e(CLAV_L, 0, 0, -GUARD_SHRUG * gw)
	b.add_e(CLAV_R, 0, 0, GUARD_SHRUG * gw)
	b.fk(SPINE3)
	var cp := b.fp
	var cq := b.fq
	for side in 2:   # 0 right, 1 left
		var sg := 1.0 if side else -1.0
		var up := UPPERARM_L if side else UPPERARM_R
		var fo := FOREARM_L if side else FOREARM_R
		var ha := HAND_L if side else HAND_R
		var w := gw
		var hp: Vector3
		if knife:
			hp = Vector3(0.1, 0.0, 0.23) if side else Vector3(-0.12, -0.07, 0.3)
		else:
			hp = GUARD_LEAD if side else GUARD_REAR
		var mine := pe if (not knife and pe > 0.0 and s.punch_side == side) else 0.0
		if mine != 0.0:
			var r := JAB_REACH if side else CROSS_REACH
			hp += Vector3(-sg * absf(r.x), r.y, r.z) * mine
		if knife and side == 0 and sa > 0.0:
			var kt := Vector3(_lerp(-0.36, 0.2, sq), _lerp(0.13, -0.15, sq), 0.3 + 0.2 * sin(PI * sq))
			hp = hp.lerp(kt, sa)
		if side == 0 and thw > 0.001:   # the throwing arm: back and up behind the shoulder, then over the top
			var tv := Vector3(_lerp(-0.22, -0.38, wind), _lerp(0.08, 0.38, wind), _lerp(0.21, -0.27, wind))
			var bv := Vector3(-0.12 + 0.22 * follow, 0.49 - 0.55 * follow, 0.46 - 0.10 * follow)
			tv = tv.lerp(bv, cast)
			if gw > 0.001:
				hp = hp.lerp(tv, thw / maxf(thw, gw))
			else:
				hp = tv
			w = maxf(w, thw)
		if side == 1 and thw > 0.001:
			var tv2 := Vector3(0.19 + 0.13 * wind, 0.06 + 0.1 * wind - 0.21 * cast, 0.23 + 0.23 * wind - 0.47 * cast)
			hp = hp.lerp(tv2, thw / maxf(thw, gw))
			w = maxf(w, thw)
		if w < 0.001:
			continue
		hp = cq * hp + cp
		var q2 := b.q[up]
		var q3 := b.q[fo]
		var qs := b.q[ha]
		var pole := Vector3(sg * 0.62, -1, -0.25) if knife else Vector3(sg * GUARD_POLE.x, GUARD_POLE.y, GUARD_POLE.z)
		b.ik2(up, fo, ha, hp, pole.normalized(), 1.0)   # (elbows down and in to guard the ribs)
		var hy := 0.5 if (knife and side == 0) else 0.2 - (0.0 if knife else 1.3 * mine)
		b.set_e(ha, 0, sg * hy, 0)   # the fist in line with the forearm, palm in; punching, it turns palm down
		if w < 0.999:
			b.q[up] = CharMath.qslerp(q2, b.q[up], w)
			b.q[fo] = CharMath.qslerp(q3, b.q[fo], w)
			b.q[ha] = CharMath.qslerp(qs, b.q[ha], w)

## The lead's arms from motion capture, held as the procedural arms hold them: hanging ch.arm_out clear of the ribs (the
## spec's armOut, which the clips do not carry: at the clips' own angle the jacket's sleeves sank 1.0-1.4 cm into its
## sides at the waist, measured on the rest pose 2026-12-02), and the hands nearer the forearm's line. Standing, the
## idle clip bends the wrists back 20-33 degrees, cocking the hands out from the thighs; CMU tracks each hand with two
## wrist markers and one finger marker, so the wrist is the clips' least certain rotation, and the procedural arms hold
## the hand in line. The forearm's twist that the hand bone carries is kept.
const LEAD_WRIST_KEEP := 0.35   # DESIGN: the part of the clip's wrist bend kept (some give in the wrist as he walks)

# Running with a gun in one hand. A runner's elbow is bent 100 to 140 degrees (the jog and run clips; character_test GAIT
# "elbow"), which carries a pistol up beside his jaw, pointing at the sky. The gun hand runs lower and swings less
# (DESIGN): the elbow keeps GUN_RUN_ELBOW of the clip's bend and the upper arm GUN_RUN_SWING of its swing about a hang a
# little behind the hip, so the pistol rides at the waist pointing ahead and down.
const GUN_RUN_ELBOW := 0.55
const GUN_RUN_SWING := 0.6

static func _lead_arms(ch: GameCharacter, b: CharRig, gun_run: float = 0.0) -> void:
	for side in 2:
		var sg := -1.0 if side else 1.0
		var up := UPPERARM_R if side else UPPERARM_L
		var ha := HAND_R if side else HAND_L
		b.q[up] = CharMath.axis_angle(Vector3(0, 0, 1), sg * ch.arm_out) * b.q[up]   # as set_e(..., ZXY): about the parent's Z
		var q: Quaternion = b.q[ha]
		var twist := CharMath.qnorm(Quaternion(0, q.y, 0, q.w))   # about the hand bone's own axis (Y)
		b.q[ha] = CharMath.qslerp(Quaternion.IDENTITY, q * CharMath.qinv(twist), LEAD_WRIST_KEEP) * twist
	if gun_run > 0.001:
		var hang := CharMath.euler(0.12, -0.05, -ch.arm_out - 0.06, ZXY)
		b.q[UPPERARM_R] = CharMath.qslerp(b.q[UPPERARM_R], CharMath.qslerp(hang, b.q[UPPERARM_R], GUN_RUN_SWING), gun_run)
		b.q[FOREARM_R] = CharMath.qslerp(b.q[FOREARM_R], CharMath.qslerp(Quaternion.IDENTITY, b.q[FOREARM_R], GUN_RUN_ELBOW), gun_run)

static func _fingers(ch: GameCharacter, s: State, b: CharRig, H: Dictionary, gun: bool, holding: bool, aim_w: float, seat: float) -> void:
	var dead := s.die_t >= 0.0
	s.grip_w += ((1.0 if (holding and not dead) else 0.0) - s.grip_w) * (1.0 - exp(-ch.last_dt * 9.0))
	var reach_r := 0.0
	var reach_l := 0.0
	if ch.reach != null:
		if ch.reach.get("R", null) != null:
			reach_r = minf(1.0, float(ch.reach["R"].get("w", 0.0)))
		if ch.reach.get("L", null) != null:
			reach_l = minf(1.0, float(ch.reach["L"].get("w", 0.0)))
	var gr := maxf(s.grip_w * (1.0 - seat), reach_r)
	var su := (maxf(aim_w if gun else 0.0, s.carry_w) * (1.0 - seat)) if not ch.one_handed else 0.0
	var fi := s.guard_w * (1.0 - seat)
	var fi_r := 0.0 if H.has("blade") else fi
	var curl := 0.0
	if not holding and ch.reach == null and s.die_t < 0.0:
		curl = (0.18 + 0.49 * CharMath.sstep(2.6, 4.6, s.spd_s)) * (1.0 - seat) * (1.0 - s.hands_w)
	var qr: Array = CharFingers.finger_quats("relaxed", -1.0)
	var ql: Array = CharFingers.finger_quats("relaxed", 1.0)
	for i in 15:
		var r: Quaternion = qr[i]
		var l: Quaternion = ql[i]
		if curl > 0.0:
			r = CharMath.qslerp(r, CharFingers.finger_quats("fist", -1.0)[i], curl)
			l = CharMath.qslerp(l, CharFingers.finger_quats("fist", 1.0)[i], curl)
		if gr > 0.001:
			r = CharMath.qslerp(r, CharFingers.finger_quats("grip", -1.0)[i], gr)
		if fi_r > 0.001:
			r = CharMath.qslerp(r, CharFingers.finger_quats("fist", -1.0)[i], fi_r)
		if seat > 0.001:
			r = CharMath.qslerp(r, CharFingers.finger_quats("wheel", -1.0)[i], seat)
		if su > 0.001:
			l = CharMath.qslerp(l, CharFingers.finger_quats("support", 1.0)[i], su)
		if reach_l > 0.001:
			l = CharMath.qslerp(l, CharFingers.finger_quats("grip", 1.0)[i], reach_l)
		if fi > 0.001:
			l = CharMath.qslerp(l, CharFingers.finger_quats("fist", 1.0)[i], fi)
		if seat > 0.001:
			l = CharMath.qslerp(l, CharFingers.finger_quats("wheel", 1.0)[i], seat)
		b.q[CharData.FINGERS_R + i] = r
		b.q[CharData.FINGERS_L + i] = l

static func _stand_pose(ch: GameCharacter, s: State, b: CharRig, move: float, sd: float) -> void:
	s.pose_w = s.pose_w + ((1.0 if move < 0.15 else 0.0) - s.pose_w) * (1.0 - exp(-ch.last_dt * 7.0))
	var pw := s.pose_w
	if pw <= 0.01:
		return
	if ch.pose == "sit":
		var hp := b.pos[HIPS]
		hp.x = lerpf(hp.x, 0.0, pw)
		hp.y = lerpf(hp.y, (ch.seat_h + 0.095) / ch.scale_y, pw)
		hp.z = lerpf(hp.z, -0.03, pw)
		b.pos[HIPS] = hp
		b.q[HIPS] = CharMath.qslerp(b.q[HIPS], CharMath.euler(0.05, 0, 0), pw)
		var lean := 0.1 + 0.16 * CharMath.frac(sd * 3.7)
		b.blend_e(SPINE1, lean, 0, 0, pw)
		b.blend_e(SPINE2, lean * 0.8, 0, 0, pw)
		b.blend_e(SPINE3, lean * 0.5, 0, 0, pw)
		b.blend_e(NECK, -0.1, 0, 0, pw)
		b.blend_e(HEAD, -0.12, 0.25 * sin(s.t * 0.13 + sd), 0, pw)
		for side in 2:
			var sg := -1 if side else 1
			var k := CharMath.frac(sd * (5.3 if side else 2.9))
			var th := THIGH_R if side else THIGH_L
			var sh := SHIN_R if side else SHIN_L
			var ft := FOOT_R if side else FOOT_L
			var tt := TOE_R if side else TOE_L
			b.blend_e(th, -1.4 + 0.06 * k, 0, sg * (0.07 + 0.1 * k), pw, ZXY)
			b.blend_e(sh, 1.32 - 0.3 * k, 0, 0, pw)
			b.blend_e(ft, 0.08 + 0.2 * k, 0, 0, pw)
			b.blend_e(tt, 0, 0, 0, pw)
			if ch.umbrella != sg:
				var ua := UPPERARM_R if side else UPPERARM_L
				var fa := FOREARM_R if side else FOREARM_L
				var ha := HAND_R if side else HAND_L
				b.blend_e(ua, -0.42 - 0.2 * k, 0, sg * 0.1, pw)
				b.blend_e(fa, -0.85 - 0.3 * k, 0, -sg * 0.25, pw)
				b.blend_e(ha, -0.2, 0, 0, pw)
	else:
		var ph2: bool = ch.pose == "photo"
		var up := (0.22 if ph2 else 0.4 + 0.25 * CharMath.frac(sd * 1.7)) * pw
		var yw := (0.0 if ph2 else 0.3 * sin(s.t * 0.11 + sd * 5.0)) * pw
		b.add_e(SPINE2, -0.05 * up, 0, 0)
		b.add_e(SPINE3, -0.14 * up, yw * 0.3, 0)
		b.add_e(NECK, -0.42 * up, yw * 0.4, 0)
		b.add_e(HEAD, -0.5 * up, yw * 0.5, 0)
		if ph2:   # both hands bring the phone up in front of the face
			for side in 2:
				var sg := -1 if side else 1
				var ua := UPPERARM_R if side else UPPERARM_L
				var fo := FOREARM_R if side else FOREARM_L
				var ha := HAND_R if side else HAND_L
				if ch.umbrella == sg:
					continue
				var q2 := b.q[ua]
				var q3 := b.q[fo]
				var qs := b.q[ha]
				b.ik2(ua, fo, ha, Vector3(sg * 0.085, 1.5, 0.33), Vector3(sg * 0.8, -0.6, -0.2).normalized(), 1.0)
				b.set_e(ha, 0, sg * 0.5, 0)
				if pw < 0.999:
					b.q[ua] = CharMath.qslerp(q2, b.q[ua], pw)
					b.q[fo] = CharMath.qslerp(q3, b.q[fo], pw)
					b.q[ha] = CharMath.qslerp(qs, b.q[ha], pw)

# the hips and trunk while dying, seated (blend seat) or bent forward (ch.bend): laid over whatever the gait posed
static func root_states(b: CharRig, s: State, sd: float, dk1: float, dk2: float, seat: float, bend: float, dead: bool, bend_side: float) -> void:
	if bend_side != 0.0:
		b.add_e(SPINE1, 0, 0, -bend_side * 0.25)
		b.add_e(SPINE2, 0, 0, -bend_side * 0.35)
		b.add_e(SPINE3, 0, 0, -bend_side * 0.35)
		b.add_e(NECK, 0, 0, bend_side * 0.3)
	var hp := b.pos[HIPS]
	if dead:
		var e2 := dk2 * dk2 * (3.0 - 2.0 * dk2)
		var pr := -1.0 if s.prone else 1.0
		hp.y = _lerp(_lerp(hp.y, 0.62, dk1), 0.125 if s.prone else 0.118, e2)
		hp.z = _lerp(-0.1 * dk1 * pr, -0.8 * pr, e2)
		hp.x += 0.05 * e2
		b.pos[HIPS] = hp
		var q1 := CharMath.qslerp(b.q[HIPS], CharMath.euler(-0.2 * pr, 0, 0.05), dk1)
		b.q[HIPS] = CharMath.qslerp(q1, CharMath.euler((-PI / 2.0 + 0.03) * pr, 0.1 + 0.4 * sin(sd * 4.1) + 0.35 * s.hit_x, 0.06, YXZ), e2)
	if seat > 0.001:
		hp = b.pos[HIPS]
		hp.y = _lerp(hp.y, 0.5, seat)
		hp.z = _lerp(hp.z, -0.06, seat)
		b.pos[HIPS] = hp
		b.q[HIPS] = CharMath.qslerp(b.q[HIPS], CharMath.euler(-0.26, 0, 0), seat)
		b.blend_e(SPINE1, 0.06, 0, 0, seat)
		b.blend_e(SPINE2, 0.08, 0, 0, seat)
		b.blend_e(SPINE3, 0.06, 0, 0, seat)
		b.blend_e(NECK, 0.06, 0, 0, seat)
		b.blend_e(HEAD, 0.0, 0, 0, seat)
	if bend != 0.0:
		b.add_e(SPINE1, bend * 0.3, 0, 0)
		b.add_e(SPINE2, bend * 0.35, 0, 0)
		b.add_e(SPINE3, bend * 0.35, 0, 0)
		b.add_e(NECK, -bend * 0.3, 0, 0)
		hp = b.pos[HIPS]
		hp.y -= minf(0.2, 0.18 * absf(bend)) * (1.0 - seat)   # leaning forward from the hips, the knees eased
		b.pos[HIPS] = hp

# the legs lying (dying) or seated
static func leg_states(b: CharRig, s: State, side: int, dk2: float, seat: float) -> void:
	var sg := -1.0 if side else 1.0
	var thigh := THIGH_R if side else THIGH_L
	var shin := SHIN_R if side else SHIN_L
	var foot := FOOT_R if side else FOOT_L
	var toe := TOE_R if side else TOE_L
	if dk2 > 0.0:   # lying: one knee fallen outward, the other leg nearly straight
		if s.prone:
			b.blend_e(thigh, 0.04, sg * 0.3, sg * (0.1 if side else 0.22), dk2, ZXY)
			b.blend_e(shin, 0.1 if side else 0.34, 0, 0, dk2)
			b.blend_e(foot, 0.95, sg * 0.25, 0, dk2)
		elif side == 0:
			b.blend_e(thigh, 0.1, 1.25, 0.62, dk2, ZXY)
			b.blend_e(shin, 1.35, 0, 0, dk2)
			b.blend_e(foot, 0.5, 0, 0, dk2)
		else:
			b.blend_e(thigh, 0.06, -0.35, -0.2, dk2, ZXY)
			b.blend_e(shin, 0.12, 0, 0, dk2)
			b.blend_e(foot, 0.55, -0.3, 0, dk2)
		b.blend_e(toe, 0, 0, 0, dk2)
	if seat > 0.001:
		b.blend_e(thigh, -1.38, 0, sg * 0.12, seat, ZXY)
		b.blend_e(shin, 1.0 if side else 1.15, 0, 0, seat)
		b.blend_e(foot, -0.5 if side else -0.25, 0, 0, seat)
		b.blend_e(toe, 0, 0, 0, seat)

# ---- the jump ---------------------------------------------------------------------------------------------
# Laid over the gait after the legs are solved. The game drives it through ch.jump (Player): { phase: 'pre' | 'air' | 'land',
# t, dur, vy, vy0, run, gy, drop, fall, impact }. The flight is posed by where he is on his arc, u: 0 leaving the ground,
# 0.5 at the top, 1 back at the height he left (from the vertical speed, so it holds for any height and gravity), and
# pulled on to 1 when ground comes up under him sooner. Two jumps are blended by how fast he was going (JUMP_LEAP_*):
#   the hop, standing: a crouch with the arms drawn back, a push to full stretch with the arms thrown up, the knees
#     drawn up at the top, the legs let down to meet the ground, a deep bend on landing;
#   the leap, running: off the right foot, the left knee driven up and through, the right arm with it, the trailing leg
#     brought under him on the way down, landing on the left foot and running on.
# Each curve is [u, value, u, value, ...], eased between its keys (_curve). DESIGN values, judged on the review strips
# (character_test.gd --seq: jump_stand, jump_jog, jump_sprint; main_bot.gd --anim).
const JUMP_LEAP_FROM := 0.12   # the share of sprinting speed (Player's `run`) below which it is a hop
const JUMP_LEAP_FULL := 0.5    # ... and from which it is the full leap (about a jog)
# ankle below the hips bone (m; 0.895 is a straight leg), ahead of it (m), toes pointed down (rad)
const HOP_DY: Array[float] = [0.0, 0.885, 0.2, 0.8, 0.5, 0.63, 0.8, 0.74, 1.0, 0.85]
const HOP_DZ: Array[float] = [0.0, -0.04, 0.5, 0.11, 1.0, 0.05]
const HOP_POINT: Array[float] = [0.0, 0.8, 0.3, 0.45, 0.8, 0.12, 1.0, -0.05]
const LEAP_DY: Array = [[0.0, 0.62, 0.3, 0.5, 0.65, 0.6, 1.0, 0.84], [0.0, 0.84, 0.3, 0.66, 0.65, 0.6, 1.0, 0.68]]
const LEAP_DZ: Array = [[0.0, 0.2, 0.3, 0.42, 0.65, 0.44, 1.0, 0.3], [0.0, -0.3, 0.3, -0.5, 0.65, -0.28, 1.0, -0.06]]
const LEAP_POINT: Array = [[0.0, 0.3, 0.5, 0.1, 1.0, -0.2], [0.0, 0.8, 0.4, 0.6, 1.0, 0.2]]
# upper arms about the shoulder (rad, - = forward and up), elbows (rad, - = bent), arms out from the sides (rad)
const HOP_ARM: Array[float] = [0.0, -0.5, 0.18, -1.05, 0.5, -0.7, 1.0, -0.4]
const HOP_ELBOW: Array[float] = [0.0, -0.45, 0.2, -0.6, 0.5, -1.1, 1.0, -0.7]
const HOP_OUT: Array[float] = [0.0, 0.1, 0.5, 0.16, 1.0, 0.34]
const LEAP_ARM: Array = [[0.0, 0.25, 0.3, 0.7, 1.0, -0.3], [0.0, -0.45, 0.3, -1.1, 1.0, -0.35]]
const LEAP_ELBOW: Array[float] = [0.0, -1.25, 0.5, -1.15, 1.0, -0.8]
const LEAP_OUT: Array[float] = [0.0, 0.12, 1.0, 0.35]
# the trunk's lean forward (rad, shared between the pelvis and the spine)
const HOP_LEAN: Array[float] = [0.0, 0.14, 0.2, -0.06, 0.5, 0.1, 1.0, 0.24]
const LEAP_LEAN: Array[float] = [0.0, 0.2, 0.5, 0.15, 1.0, 0.26]
const PRE_DROP: Array[float] = [0.22, 0.07]    # m the hips sink in the gather: hop, leap
const PRE_LEAN: Array[float] = [0.6, 0.14]     # rad the trunk folds forward over the knees in it
const LAND_GIVE := 0.2                         # the share of the landing by which the knees have bent their deepest

static func _curve(k: Array, u: float) -> float:
	if u <= float(k[0]):
		return k[1]
	for i in range(2, k.size(), 2):
		if u <= float(k[i]):
			return lerpf(k[i - 1], k[i + 1], CharMath.sstep(k[i - 2], k[i], u))
	return k[k.size() - 1]

static func jump_layer(ch: GameCharacter, s: State, b: CharRig, dt: float) -> void:
	var J: Dictionary = ch.jump
	var sc: float = ch.sc
	var run := clampf(float(J.get("run", 0.0)), 0.0, 1.0)
	var leap := CharMath.sstep(JUMP_LEAP_FROM, JUMP_LEAP_FULL, run)
	var gy := minf(0.0, float(J.get("gy", 0.0))) / sc
	var legs := [[THIGH_L, SHIN_L, FOOT_L, TOE_L], [THIGH_R, SHIN_R, FOOT_R, TOE_R]]
	if s.jump == null:
		s.jump = JumpSt.new()
	var st: JumpSt = s.jump
	var phase: String = J["phase"]
	var enter := st.ph != phase
	st.ph = phase
	var jp: Array[Vector3] = [Vector3.ZERO, Vector3.ZERO]
	var jq: Array[Quaternion] = [Quaternion.IDENTITY, Quaternion.IDENTITY]
	for i in 2:
		b.fk(legs[i][2])   # the ankles where the gait put them, in character space
		jp[i] = b.fp
		jq[i] = b.fq
	var t := float(J.get("t", 0.0))
	var k := t / maxf(0.01, float(J.get("dur", 0.2)))
	var vy := float(J.get("vy", 0.0))
	var fall: bool = J.get("fall", false)
	# ---- where he is in the jump
	var u := 0.0
	var ta := 0.0     # out of the gait's legs and arms, into the jump's
	var near := 0.0   # the ground is close under falling feet
	var drop := 0.0
	var lean := 0.0
	var give := 0.0
	if phase == "pre":
		var e := CharMath.sstep(0.0, 1.0, k)
		drop = _lerp(PRE_DROP[0], PRE_DROP[1], leap) * e
		lean = _lerp(PRE_LEAN[0], PRE_LEAN[1], leap) * e
	elif phase == "air":
		var vy0 := float(J.get("vy0", 0.0))
		u = clampf((vy0 - vy) / (2.0 * vy0), 0.0, 1.0) if (vy0 > 0.1 and not fall) else 0.55 + 0.45 * CharMath.sstep(0.0, 6.0, -vy)
		ta = CharMath.sstep(0.0, 0.25 if fall else 0.1, t)
		if vy < 0.0:
			near = 1.0 - CharMath.sstep(0.1, 0.55, maxf(0.0, -gy))
			u = _lerp(u, 1.0, near)
		lean = _lerp(_curve(HOP_LEAN, u), _curve(LEAP_LEAN, u), leap) * ta
	elif phase == "land":
		give = CharMath.sstep(0.0, LAND_GIVE, k) if k < LAND_GIVE else 1.0 - CharMath.sstep(LAND_GIVE, 1.0, k)
		drop = clampf(0.05 + 0.03 * float(J.get("impact", 4.0)), 0.1, 0.32) * _lerp(1.0, 0.4, leap) * give
		lean = _lerp(HOP_LEAN[HOP_LEAN.size() - 1], LEAP_LEAN[LEAP_LEAN.size() - 1], leap) * (1.0 - CharMath.sstep(0.0, 1.0, k)) + drop * _lerp(1.5, 0.6, leap)
	# ---- the hips: down into the bend, tipped forward with the trunk; then the legs from them
	var hp := b.pos[HIPS]
	hp.y -= drop / sc
	hp.z -= 0.3 * drop / sc * (1.0 - leap)
	b.pos[HIPS] = hp
	b.q[HIPS] = b.q[HIPS] * CharMath.euler(lean * 0.25, 0, 0)
	if phase == "pre":
		for i in 2:
			var jt := jp[i]
			jt.y = maxf(jt.y, gy + 0.085)
			_leg_ik(b, legs[i], jt, jq[i], true, i, 0.0)
	elif phase == "air":
		for i in 2:
			var sg := -1.0 if i else 1.0
			var jo := Vector3(sg * 0.105 + hp.x,
				hp.y - _lerp(_curve(HOP_DY, u), _curve(LEAP_DY[i], u), leap),
				hp.z + _lerp(_curve(HOP_DZ, u), _curve(LEAP_DZ[i], u), leap))
			# a hop comes down where the feet stand
			var home := near * (1.0 - leap)
			jo.x = _lerp(jo.x, jp[i].x, maxf(home, 1.0 - leap))
			jo.z = _lerp(jo.z, jp[i].z, home)
			var jt := jp[i].lerp(jo, ta)
			# an ankle is never below the ground under him, nor below where the ground will be when he has fallen one more step
			jt.y = maxf(jt.y, gy + 0.085 + 0.03 * (1.0 - near) - minf(0.0, vy) * dt * 1.2 / sc)
			st.last[i] = jt
			st.flew = true
			_leg_ik(b, legs[i], jt, Quaternion.IDENTITY, false, i, _lerp(_curve(HOP_POINT, u), _curve(LEAP_POINT[i], u), leap) * ta)
		# the gait waits in the air with the left foot about to come down, so on landing it runs on from that step
		if leap > 0.5:
			if enter:
				st.n = int(floorf(s.phase))
			s.phase = st.n + 0.96
	elif phase == "land":
		for i in 2:
			# the feet come from where the flight put them down onto the gait's own over the first third of the landing
			var jt := jp[i].lerp(st.last[i], 1.0 - CharMath.sstep(0.0, 0.35, k)) if st.flew else jp[i]
			jt.y = maxf(jt.y, maxf(jp[i].y, gy + 0.085))   # (the foot keeps the gait's own tilt, so it keeps the gait's height too)
			_leg_ik(b, legs[i], jt, jq[i], true, i, 0.0)
	# ---- the trunk and the head
	b.add_e(SPINE1, lean * 0.3, 0, 0)
	b.add_e(SPINE2, lean * 0.3, 0, 0)
	b.add_e(SPINE3, lean * 0.15, 0, 0)
	b.add_e(NECK, -lean * 0.45, 0, 0)
	b.add_e(HEAD, -lean * 0.4, 0, 0)
	# ---- the arms
	var arm_w := 0.0
	var arm: Array[float] = [0.0, 0.0]
	var elbow := 0.0
	var out := 0.0
	if phase == "pre":   # drawn back for the throw upward (a runner's arms keep running)
		arm_w = CharMath.sstep(0.0, 0.7, k) * (1.0 - leap)
		arm = [0.75, 0.75]
		elbow = -0.3
		out = 0.12
	elif phase == "air":
		arm_w = ta
		for i in 2:
			arm[i] = _lerp(_curve(HOP_ARM, u), _curve(LEAP_ARM[i], u), leap)
		elbow = _lerp(_curve(HOP_ELBOW, u), _curve(LEAP_ELBOW, u), leap)
		out = _lerp(_curve(HOP_OUT, u), _curve(LEAP_OUT, u), leap)
	elif phase == "land":   # forward and out for balance as the knees give, then down
		arm_w = 1.0 - CharMath.sstep(_lerp(0.3, 0.0, leap), _lerp(1.0, 0.6, leap), k)
		for i in 2:
			arm[i] = _lerp(HOP_ARM[HOP_ARM.size() - 1] - 0.25 * give, (LEAP_ARM[i] as Array)[(LEAP_ARM[i] as Array).size() - 1], leap)
		elbow = _lerp(-0.7, -0.8, leap)
		out = _lerp(0.5, 0.3, leap)
	if arm_w > 0.001:
		b.blend_e(UPPERARM_L, arm[0], 0.05, 0.08 + out, arm_w, ZXY)
		b.blend_e(UPPERARM_R, arm[1], -0.05, -0.08 - out, arm_w, ZXY)
		b.blend_e(FOREARM_L, elbow, 0, 0, arm_w)
		b.blend_e(FOREARM_R, elbow, 0, 0, arm_w)

# one leg to an ankle target in character space; keep_q: keep that character-space orientation of the foot, else the foot
# follows the hips' facing with its toes pointed down by `point` radians
static func _leg_ik(b: CharRig, leg: Array, target: Vector3, foot_q: Quaternion, keep_q: bool, side: int, point: float) -> void:
	var sg := -1.0 if side else 1.0
	var ql := b.ik2(leg[0], leg[1], leg[2], target, Vector3(sg * 0.14, 0, 1).normalized(), -1.0)
	if keep_q:
		b.q[leg[2]] = CharMath.qinv(ql) * foot_q
	else:
		b.q[leg[2]] = CharMath.qinv(ql) * CharMath.euler(point, sg * 0.1, 0, YXZ)
		b.q[leg[3]] = Quaternion.IDENTITY
