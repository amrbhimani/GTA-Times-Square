class_name CharMocap
extends RefCounted
## The lead's locomotion from motion capture (port of src/characters/mocap/lead.js). Loops (walk_slow ... sprint) are
## blended by speed on one gait phase (0 = left heel strike, 0.5 = right), idle mixed in below the slowest walk,
## starts / stops / turns on the spot and the jump laid over them, legs and hips turned toward the travel direction when strafing,
## the upper body held near the idle pose while aiming, and a foot-planting pass: each clip says when a foot is down,
## the lowest point of a planted sole is held where it touched the world and stood on the ground (two-bone IK) until the
## clip lifts the foot. Any GameCharacter with use_mocap = true uses it (the lead does; peds and cops may).

const HIPS := CharData.HIPS
const SPINE1 := CharData.SPINE1
const SPINE2 := CharData.SPINE2
const SPINE3 := CharData.SPINE3
const NECK := CharData.NECK
const HEAD := CharData.HEAD
const THIGH_L := CharData.THIGH_L
const THIGH_R := CharData.THIGH_R
const SHIN_L := CharData.SHIN_L
const SHIN_R := CharData.SHIN_R
const FOOT_L := CharData.FOOT_L
const FOOT_R := CharData.FOOT_R
const TOE_L := CharData.TOE_L
const TOE_R := CharData.TOE_R
const UPPER_BONES: Array[int] = [1, 2, 3, 4, 5, 6, 14, 7, 15, 8, 16, 9, 17]   # spine1..head, clavs, arms, forearms, hands

# Standing taller than the captured man (see _stand_tall). Measured on the clip (forward kinematics on rig.json): the idle
# (CMU 139_02) stands on knees bent 22 degrees on average (up to 34), ankles 33 cm apart and 12 cm behind the hip joints;
# relaxed standing is 0 to 5 degrees at the knee.
# Walking is left as captured (tools/mocap/README.md). The walking clips (CMU 35_05, 39_14) support on a knee bent 28
# degrees on average in the game (character test POSTURE "knee"; an ordinary walk averages about 12 to 15), but raising
# the hips to straighten it drags the planted foot with these clips: 1 cm of lift took the walk's foot slide p95 from
# 0.38 to 0.62 cm and 2 cm to 0.67 (FOOT SLIDE, two runs each, 2 Dec 2026). Nor do they need the list and arm-swing
# scaling the earlier clips (CMU 16_15, 16_21) had: they list 7.3 degrees and swing the arms 33 (GAIT "arm"), where
# people walking list about 8 (Perry & Burnfield, Gait Analysis) and swing the arms 30 to 40 (Murray, Sepic & Barnard 1967).
const STAND_KNEE := 0.10         # DESIGN: rad (6 degrees) of knee bend standing: straight, not locked
const STAND_FEET := 0.22         # DESIGN: m between the ankles standing (the rig's rest pose has 0.20, hip joints 0.184 apart)
const STAND_AHEAD := 0.03        # DESIGN: m the hip joints stand ahead of the ankles (weight over the middle of the feet)
const STAND_LIFT := 0.05         # m the hips may be raised standing (enough for the idle's deepest bend; a bound, not a target)
# Into a turn (CharAnim sets s.lean from the body's rate of turn, as for every other character): the whole body banks
# toward the inside of it from the feet, the chest a little more, the head brought back toward level, and the chest and
# head lead the turn. The shares are CharAnim's procedural ones (char_anim.gd, "going into a turn").
# Aiming a gun or with his guard up he stands like someone ready to move (_combat_stance): knees bent, the left foot
# ahead and the right behind, the pelvis tipped forward under a trunk that leans into the gun (CharAnim.AIM_LEAN). The
# idle clip alone left him bolt upright on straight legs with his feet together (review strips, 8 Dec 2026).
const STANCE_DROP := 0.05        # DESIGN: m the hips sink standing (with the stagger the planted knees bend 37 degrees: POSTURE "knee", pistol_fire)
const STANCE_DROP_MOVING := 0.03 # DESIGN: m they sink while he walks with the gun up
const STANCE_DROP_GUARD := 0.03  # DESIGN: m they sink standing with the fists up: a boxer's stance is springier than a shooter's (GUARD report)
const STANCE_STAGGER := 0.12     # DESIGN: m the left foot stands ahead of where the clip has it, the right as far behind
const STANCE_WIDE := 0.04        # DESIGN: m each foot stands further out
const STANCE_PITCH := 0.04       # DESIGN: rad the pelvis tips forward
const STANCE_BACK := 0.02        # DESIGN: m the hips sit back, the weight over the middle of the stance
const OVER_RATE := 40.0          # 1/s the playing rate follows foot contact above the run clip's speed (25 ms: no jump in the legs' speed)
const SPRINT_LEAN := 0.045       # DESIGN: rad per m/s above the run clip's speed the trunk leans further forward (3 degrees at the 6.0 m/s sprint)
const SPRINT_ARMS := 0.15        # DESIGN: per m/s above it the upper arms swing wider about their middle (a sixth wider at the sprint)
# A start is entered where its clip first moves at START_FLOOR, less START_LEAD of its lean into the step: the clips begin
# with up to 0.4 s of a man shifting his weight before he goes (Locomotion follows the clip's speed from the same frame).
const START_FLOOR := 0.3         # m/s
const START_LEAD := 0.1          # s. DESIGN
# The jump (the captured clips Locomotion.JUMP names; Player flies the body, this plays the clip): eased in over
# JUMP_IN from whatever he was doing, held through the flight, eased out over the end of the landing into his stand or
# his run, whose loops are put in step with the foot he lands on.
const JUMP_IN := 0.05            # s (time constant). DESIGN: the leap's gather is as short as 0.09 s at a sprint
const JUMP_OUT_STAND := 0.25     # s at the end of a standing landing over which the clip is let go. DESIGN
const JUMP_OUT_RUN := 0.45       # the share of a running landing over which it is. DESIGN
const JUMP_LAND_PHASE := 0.95    # the gait phase the leap lands at: it comes down on the left foot (phase 0), a hair before
const BANK_CHEST := 0.3
const BANK_NECK := -0.5
const BANK_HEAD := -0.4

class Trans extends RefCounted:
	var c: CharData.Clip
	var kind: String = ""
	var x: float = 0.0
	var w: float = 0.0
	var want: int = 1
	var y0: float = 0.0
	var dY: float = 0.0
	var z0: float = NAN
	var dist: float = 0.0

class MoFoot extends RefCounted:
	var pin: float = 0.0
	var lock: bool = false
	var wx: float = 0.0
	var wz: float = 0.0
	var ox: float = 0.0
	var oz: float = 0.0
	var ox0: float = 0.0
	var oz0: float = 0.0
	var step: float = -1.0
	var sx: float = 0.0
	var sz: float = 0.0
	var k: int = 0
	var rt: float = 1.0
	var lift: bool = false
	var dy: float = 0.0
	var ex: float = 0.0
	var ez: float = 0.0
	var ey: float = 0.0
	var has_pp: bool = false
	var ppx: float = 0.0
	var ppz: float = 0.0
	var has_pay: bool = false
	var pay: float = 0.0

class MoState extends RefCounted:
	var idle_t: float = 0.0
	var still: float = 0.0
	var tr: Trans = null
	var leg_yaw: float = 0.0
	var back: float = 0.0
	var yaw_off: float = 0.0
	var yaw_off_last: float = 0.0
	var cw: Array[float] = [1.0, 1.0]
	var over: float = 1.0   # how much faster than captured the fastest loop is being played (1 below its speed)
	var feet: Array[MoFoot] = [MoFoot.new(), MoFoot.new()]
	var prev_face: float = NAN
	var standing: bool = true
	var ik_w: float = 0.0
	var ch_p: float = NAN
	var gz_p: float = NAN
	var gz_t: float = 3.0
	var gz_y: float = 0.0
	var gz_ys: float = 0.0
	var lift: float = 0.0
	var jump_w: float = 0.0          # how much of the pose is the jump clip's
	var jump_clip: CharData.Clip = null
	var jump_x: float = 0.0          # its frame
	var jump_ph: String = ""         # the phase of the jump it was last posed for ("" = none)
	var jump_mirror: bool = false    # the leap off the right foot
	var pJ: CharData.Pose = CharData.Pose.new()
	var pL: CharData.Pose = CharData.Pose.new()
	var pA: CharData.Pose = CharData.Pose.new()
	var pB: CharData.Pose = CharData.Pose.new()
	var pT: CharData.Pose = CharData.Pose.new()
	var pI: CharData.Pose = CharData.Pose.new()

static var _start_x: Dictionary = {}
static var _arm_mid: Array[Quaternion] = []   # the upper arms' middle pose over the fastest loop (left, right), for the sprint

# the middle of a bone's swing over a loop: its mean rotation
static func _mean_quat(c: CharData.Clip, bone: int, tmp: CharData.Pose) -> Quaternion:
	var m := Quaternion(0, 0, 0, 0)
	for f in c.n:
		CharData.sample(c, float(f), tmp)
		var q := Quaternion(tmp.q[bone * 4], tmp.q[bone * 4 + 1], tmp.q[bone * 4 + 2], tmp.q[bone * 4 + 3])
		m += q if m.dot(q) >= 0.0 else -q
	return m.normalized()

# a rotation taken k times as far from the middle of its swing
static func _wider(mid: Quaternion, q: Quaternion, k: float) -> Quaternion:
	var d := CharMath.qinv(mid) * q
	if d.w < 0.0:
		d = -d
	var ax := Vector3(d.x, d.y, d.z)
	if ax.length_squared() < 1e-10:
		return q
	return mid * CharMath.axis_angle(ax.normalized(), 2.0 * acos(minf(1.0, d.w)) * k)

## the frame a start clip is entered at (constants above)
static func start_frame(k: String) -> float:
	if _start_x.has(k):
		return _start_x[k]
	var c: CharData.Clip = CharData.clips.get(k, null)
	var out := 0.0
	if c != null:
		var fps := (c.n - 1) / c.dur
		var idx := 0
		for i in c.n:
			if c.speed_curve[i] > START_FLOOR:
				idx = i
				break
		out = maxf(0.0, floorf(idx - START_LEAD * fps))
	_start_x[k] = out
	return out

# clip frame where a transition should begin: the speed and the gait phase closest to now
static func _entry_frame(c: CharData.Clip, v: float, ph: float, up_to: float) -> int:
	var best := 0
	var bc := 1e9
	var n := int(floorf(c.n * up_to))
	for i in n:
		var p := c.phase[i]
		var dp := 0.5 if p < 0.0 else absf(CharMath.wrap_pi((p - ph) * TAU)) / TAU
		var cost := absf(c.speed_curve[i] - v) / maxf(v, 1.0) + 2.0 * dp
		if cost < bc:
			bc = cost
			best = i
	return best

## Poses the body for this frame. ctx: dt, sc, spd, aim_w, guard_w, dir_a, intent
static func lead_pose(ch: GameCharacter, s: CharAnim.State, ctx: Dictionary) -> MoState:
	var b: CharRig = ch.rig
	var dt: float = ctx["dt"]
	var sc: float = ctx["sc"]
	if s.mo == null:
		s.mo = MoState.new()
		s.mo.idle_t = s.seed * 2.3
	var M: MoState = s.mo
	var v: float = float(ctx["spd"]) / sc
	if ch.move_intent >= 0.0:
		v = Vector2(s.speed, s.strafe).length() / sc
	var was_still := M.still > 0.2
	var intent: float = float(ctx["intent"]) / sc
	var aim_w: float = ctx["aim_w"]
	M.idle_t += dt
	if v < 0.12:
		M.still += dt
	else:
		M.still = 0.0
	# ---- travel direction against facing: the legs turn toward it, or run backwards
	var moving := v > 0.15
	var da := CharMath.wrap_pi(ctx["dir_a"])
	var back_t := 1.0 if (moving and absf(da) > 1.9) else 0.0
	M.back += (back_t - M.back) * (1.0 - exp(-dt * 10.0))
	var free := aim_w < 0.1 and ch.move_intent >= 0.0
	var back := not free and M.back > 0.5
	var ly_t := 0.0 if not moving else (CharMath.wrap_pi(da - PI) if back else clampf(da, -1.6, 1.6))
	if free:
		ly_t = clampf(ly_t, -0.46, 0.46)
	M.leg_yaw += (ly_t - M.leg_yaw) * (1.0 - exp(-dt * 9.0))
	# ---- loops by speed, one phase
	var L: Array = CharData.loops
	var L0: CharData.Clip = L[0]
	var i := 0
	while i < L.size() - 1 and v > (L[i + 1] as CharData.Clip).speed:
		i += 1
	var w_idle := 0.0
	var w := 0.0
	var stride := 0.0
	if v <= L0.speed:
		w_idle = 1.0 - v / L0.speed
		w_idle = w_idle * w_idle * (3.0 - 2.0 * w_idle)
		stride = L0.stride
		i = 0
		w = 0.0
	elif i >= L.size() - 1:
		i = L.size() - 2
		w = 1.0
		# Faster than the fastest clip (the run, 4.87 m/s at 189 steps a minute): as a runner does it. The time in the air is
		# the body's fall and does not change with speed, the time a foot is on the ground shrinks with it. So the clip is
		# played at its own rate while both feet are off the ground and v / its speed faster while one is down (which also
		# keeps that foot from sliding).
		var top: CharData.Clip = L[i + 1]
		var down := 1.0 if ((M.feet[0] as MoFoot).lock or (M.feet[1] as MoFoot).lock) else clampf(maxf(M.cw[0], M.cw[1]) * 2.0, 0.0, 1.0)
		M.over += (lerpf(1.0, v / top.speed, down) - M.over) * (1.0 - exp(-dt * OVER_RATE))
		stride = top.stride * (v / top.speed) / M.over
	else:
		var ci: CharData.Clip = L[i]
		var cj: CharData.Clip = L[i + 1]
		w = (v - ci.speed) / (cj.speed - ci.speed)
		stride = ci.stride + (cj.stride - ci.stride) * w
		M.over = 1.0
	s.phase += dt * v / stride * (-1.0 if back else 1.0)
	var ph := CharMath.frac(s.phase)
	var ca: CharData.Clip = L[i]
	var cb: CharData.Clip = L[i + 1]
	CharData.sample(ca, ph * ca.n, M.pA)
	CharData.sample(cb, ph * cb.n, M.pB)
	var pL := CharData.blend(M.pA, M.pB, w, M.pL)
	var idle_clip: CharData.Clip = CharData.clips["idle"]
	CharData.sample(idle_clip, M.idle_t / idle_clip.dur * idle_clip.n, M.pI)
	if w_idle > 0.0:
		CharData.blend(pL, M.pI, w_idle, pL)
	# ---- transitions
	var T: Trans = M.tr
	var still_yaw := not moving and aim_w < 0.3
	# a turn on the spot is asked for when the way he should face jumps; a heading set from outside moves the body with it
	var face: float = ch.face_yaw if not is_nan(ch.face_yaw) else ch.heading
	var jump := absf(CharMath.wrap_pi(face - (M.prev_face if not is_nan(M.prev_face) else face))) > 0.3
	M.prev_face = face
	if (T == null or T.want == 0) and ch.jump == null:
		var d_y := CharMath.wrap_pi(face - ch.body_yaw - (M.yaw_off_last if (T != null and T.kind == "turn") else 0.0))
		if still_yaw and jump and absf(d_y) > 0.6 and v < 0.5:
			var big := absf(d_y) > 2.0
			var c: CharData.Clip = CharData.clips.get(("turn_l" if d_y > 0.0 else "turn_r") + ("180" if big else "90"), null)
			if c != null:
				T = Trans.new()
				T.c = c
				T.kind = "turn"
				T.x = 0.0
				T.w = M.tr.w if M.tr != null else 0.0
				T.want = 1
				T.y0 = ch.body_yaw + (M.yaw_off_last if (M.tr != null and M.tr.kind == "turn") else 0.0)
				T.dY = d_y
				M.tr = T
		elif was_still and intent > 0.3 and aim_w < 0.3 and v < 0.55:
			var k := "start_run" if intent > 2.6 else "start_walk"
			var c2: CharData.Clip = CharData.clips.get(k, null)
			if c2 != null:
				var T2 := Trans.new()
				T2.c = c2
				T2.kind = "start"
				T2.x = start_frame(k)
				T2.w = M.tr.w if M.tr != null else 0.0
				T2.want = 1
				T = T2
				M.tr = T2
		elif intent < 0.05 and v > 0.6 and aim_w < 0.3 and not back and absf(M.leg_yaw) < 0.5:
			var c3: CharData.Clip = CharData.clips.get("stop_run" if v > 2.6 else "stop_walk", null)
			if c3 != null:
				var x0 := _entry_frame(c3, v, ph, 0.7)
				var R := c3.root
				var z_e := R[(c3.n - 1) * 3 + 1]
				if not is_nan(ch.stop_remain):
					var rem: float = ch.stop_remain / sc
					x0 = 0
					while x0 < c3.n - 1 and z_e - R[x0 * 3 + 1] > rem:
						x0 += 1
				var T3 := Trans.new()
				T3.c = c3
				T3.kind = "stop"
				T3.x = float(x0)
				T3.w = M.tr.w if M.tr != null else 0.0
				T3.want = 1
				T = T3
				M.tr = T3
	M.yaw_off_last = M.yaw_off
	M.yaw_off = 0.0
	if T != null:
		var c: CharData.Clip = T.c
		var fps := (c.n - 1) / c.dur
		if T.kind == "turn":
			var rate := 1.8 if v > 0.3 else (1.35 if absf(T.dY) > 2.0 else 1.25)   # a quick turn: the game has already swung the view round
			T.x += dt * fps * rate
			if T.x >= c.n - 1 or v > 0.9 or aim_w > 0.3:
				T.want = 0
			var r := CharData.root_at(c, T.x)
			var f := r.z / c.turn if c.turn != 0.0 else 1.0
			M.yaw_off = CharMath.wrap_pi(T.y0 + T.dY * clampf(f, 0.0, 1.0) - ch.body_yaw) * (1.0 if T.want != 0 else T.w)
		else:
			# played by distance: the clip is at the frame where its own root has travelled as far as he has since the start
			# (or, stopping, where it has as far still to go as he has), so its planted feet stay planted under him.
			var R := c.root
			if is_nan(T.z0):
				T.z0 = R[int(floorf(T.x)) * 3 + 1]
			var z_end := R[(c.n - 1) * 3 + 1]
			T.dist += v * dt
			var has_rem := not is_nan(ch.stop_remain)
			var remain: float = ch.stop_remain / sc if has_rem else 0.0
			var x2 := int(floorf(T.x))
			if T.kind == "start":
				while x2 < c.n - 1 and R[x2 * 3 + 1] - T.z0 < T.dist:
					x2 += 1
			elif has_rem:
				while x2 < c.n - 1 and z_end - R[x2 * 3 + 1] > remain:
					x2 += 1
			else:
				while x2 < c.n - 1 and c.speed_curve[x2] > v:
					x2 += 1
			T.x = clampf(maxf(T.x + dt * fps * (0.5 if T.kind == "stop" else 0.0), float(x2)), T.x, T.x + dt * fps * 2.5)
			if T.x >= c.n - 1:
				T.want = 0
			# a start ends when he lets go, or is up to the pace he asked for (or to the clip's own, at its end)
			if T.kind == "start" and (intent < 0.05 or (v > CharData.curve_at(c.speed_curve, c.n - 1) * 0.92 and T.x > c.n * 0.6) or (v >= intent * 0.97 and T.x > c.n * 0.3)):
				T.want = 0
			if T.kind == "stop" and intent > 0.3:
				T.want = 0
			# the loops follow the clip's stride (its phase), so the hand-over is in step
			var cp := c.phase[mini(c.n - 1, roundi(T.x))] if T.want != 0 else -1.0
			if cp >= 0.0 and T.kind == "start":
				var correction := CharMath.wrap_pi((cp - CharMath.frac(s.phase)) * TAU) / TAU
				s.phase += clampf(correction * T.w, -dt * v / stride * 0.65, dt * 0.9)
		T.w += ((1.0 if T.want != 0 else 0.0) - T.w) * (1.0 - exp(-dt * (9.0 if T.want != 0 else 7.0)))
		CharData.sample(c, T.x, M.pT)
		CharData.blend(pL, M.pT, T.w, pL)
		if T.want == 0 and T.w < 0.01:
			M.tr = null
	# ---- the jump: the captured clip over all of the above
	if ch.jump != null:
		var J: Dictionary = ch.jump
		var jph: String = J["phase"]
		if M.jump_ph == "":   # it begins: the leap goes off the foot that is coming down
			var leap: bool = J.get("kind", "stand") == "run"
			M.jump_mirror = leap and absf(CharMath.frac(s.phase) - 0.5) < 0.25
			M.jump_clip = CharData.clips.get(("jump_run_m" if M.jump_mirror else "jump_run") if leap else "jump_stand", null)
			if M.tr != null:
				M.tr.want = 0
		var jc := M.jump_clip
		var w_t := 0.0
		if jc != null:
			var jt: float = J["t"]
			var jd := maxf(0.01, float(J["dur"]))
			var leap2 := jc.name != "jump_stand"
			w_t = 1.0
			if jph == "pre":
				M.jump_x = jc.take * clampf(jt / jd, 0.0, 1.0)
			elif jph == "air":
				M.jump_x = jc.take + (jc.land - jc.take) * clampf(float(J.get("u", 0.0)), 0.0, 1.0)
			else:
				# the landing: the leap's step by the share of it he has covered, the stand's by the clock
				var tail := float(jc.n - 1 - jc.land)
				M.jump_x = jc.land + (tail * clampf(jt / jd, 0.0, 1.0) if leap2 else minf(tail, jt * (jc.n - 1) / jc.dur))
				w_t = 1.0 - CharMath.sstep(jd * (1.0 - JUMP_OUT_RUN) if leap2 else jd - JUMP_OUT_STAND, jd, jt)
				if M.jump_ph != "land" and leap2:
					s.phase = JUMP_LAND_PHASE + (0.5 if M.jump_mirror else 0.0)
		M.jump_ph = jph
		M.jump_w += (w_t - M.jump_w) * (1.0 - exp(-dt / JUMP_IN))
	else:
		M.jump_ph = ""
		M.jump_w += (0.0 - M.jump_w) * (1.0 - exp(-dt * 8.0))
	if M.jump_w > 0.005 and M.jump_clip != null:
		CharData.sample(M.jump_clip, M.jump_x, M.pJ)
		CharData.blend(pL, M.pJ, M.jump_w, pL)
	else:
		M.jump_w = 0.0
	# ---- aiming: the upper body is held near the idle pose (the aim layer then raises the arms)
	var hold_w := maxf(aim_w, float(ctx["guard_w"]))   # (a raised guard too: fists and knife)
	if hold_w > 0.001:
		var kk := 0.85 * hold_w
		var Q := pL.q
		var I := M.pI.q
		var u := 1.0 - kk
		for bi in UPPER_BONES:
			var o := bi * 4
			var sg := -kk if (Q[o] * I[o] + Q[o + 1] * I[o + 1] + Q[o + 2] * I[o + 2] + Q[o + 3] * I[o + 3]) < 0.0 else kk
			var X := Q[o] * u + I[o] * sg
			var Y := Q[o + 1] * u + I[o + 1] * sg
			var Z := Q[o + 2] * u + I[o + 2] * sg
			var W := Q[o + 3] * u + I[o + 3] * sg
			var l := 1.0 / sqrt(X * X + Y * Y + Z * Z + W * W)
			Q[o] = X * l
			Q[o + 1] = Y * l
			Q[o + 2] = Z * l
			Q[o + 3] = W * l
		pL.q = Q
	# ---- write the bones
	for k in CharData.NB:
		b.q[k] = Quaternion(pL.q[k * 4], pL.q[k * 4 + 1], pL.q[k * 4 + 2], pL.q[k * 4 + 3])
	b.pos[HIPS] = Vector3(pL.p[0], pL.p[1], pL.p[2])
	_stand_tall(M, b, pL, dt, w_idle * ((1.0 - M.tr.w) if M.tr != null else 1.0) * (1.0 - M.jump_w))
	# posture: the captured walker carries his chest a little back of his hips; walking, the trunk is brought forward
	var pw := (1.0 - w_idle) * (1.0 - minf(1.0, maxf(0.0, (v - 2.0) / 1.2))) * (1.0 - hold_w)
	# standing, the captured man hangs his head and chest forward a little; the lead stands taller
	var iw := w_idle * (1.0 - hold_w) * ((1.0 - M.tr.w) if M.tr != null else 1.0) * (1.0 - M.jump_w)
	if iw > 0.01:
		b.q[SPINE1] = b.q[SPINE1] * CharMath.axis_angle(Vector3(1, 0, 0), -0.04 * iw)
		b.q[SPINE2] = b.q[SPINE2] * CharMath.axis_angle(Vector3(1, 0, 0), -0.05 * iw)
	if pw > 0.01:
		b.q[SPINE1] = b.q[SPINE1] * CharMath.axis_angle(Vector3(1, 0, 0), 0.05 * pw)
		b.q[SPINE2] = b.q[SPINE2] * CharMath.axis_angle(Vector3(1, 0, 0), 0.04 * pw)
	# sprinting: further into it than the captured run (the head stays up)
	var sl := maxf(0.0, v - (L[L.size() - 1] as CharData.Clip).speed) * SPRINT_LEAN * (1.0 - hold_w)
	if sl > 0.001:
		b.q[SPINE1] = b.q[SPINE1] * CharMath.axis_angle(Vector3(1, 0, 0), 0.5 * sl)
		b.q[SPINE2] = b.q[SPINE2] * CharMath.axis_angle(Vector3(1, 0, 0), 0.5 * sl)
		b.q[HEAD] = b.q[HEAD] * CharMath.axis_angle(Vector3(1, 0, 0), -0.6 * sl)
		if _arm_mid.is_empty():
			_arm_mid = [_mean_quat(L[L.size() - 1], CharData.UPPERARM_L, M.pT), _mean_quat(L[L.size() - 1], CharData.UPPERARM_R, M.pT)]
		var wide := 1.0 + sl / SPRINT_LEAN * SPRINT_ARMS
		b.q[CharData.UPPERARM_L] = _wider(_arm_mid[0], b.q[CharData.UPPERARM_L], wide)
		b.q[CharData.UPPERARM_R] = _wider(_arm_mid[1], b.q[CharData.UPPERARM_R], wide)
	_gaze(M, b, dt, w_idle, v, hold_w)
	if hold_w > 0.01:
		_combat_stance(b, hold_w, w_idle * ((1.0 - M.tr.w) if M.tr != null else 1.0), float(ctx["guard_w"]) > aim_w)
	var yb := M.yaw_off + M.leg_yaw
	if absf(yb) > 1e-4:
		var qy := CharMath.axis_angle(Vector3(0, 1, 0), yb)
		b.q[HIPS] = qy * b.q[HIPS]
		b.pos[HIPS] = b.pos[HIPS].rotated(Vector3(0, 1, 0), yb)
		if absf(M.leg_yaw) > 1e-4:
			var l2 := M.leg_yaw
			b.q[SPINE1] = CharMath.axis_angle(Vector3(0, 1, 0), -0.45 * l2) * b.q[SPINE1]
			b.q[SPINE2] = CharMath.axis_angle(Vector3(0, 1, 0), -0.3 * l2) * b.q[SPINE2]
			b.q[SPINE3] = CharMath.axis_angle(Vector3(0, 1, 0), -0.25 * l2) * b.q[SPINE3]
	_into_turn(s, b, 1.0 - w_idle, hold_w)
	M.cw[0] = pL.c[0]
	M.cw[1] = pL.c[1]
	M.standing = not moving and (M.tr == null or M.tr.kind != "start")
	return M

# Standing taller than the captured man (the measurements are with the constants above). The hips are raised until no
# supporting knee is bent more than STAND_KNEE, up to STAND_LIFT; the supporting feet are held where the clip has them on
# the ground (two-bone IK), the swinging ones ride up with the hips. The feet are also brought in to STAND_FEET apart (the
# clip's shifts of weight from foot to foot are kept, scaled) and under the hips. sw: how much he is standing (only below
# the slowest walking clip's speed, so never at a jog or a run).
static func _stand_tall(M: MoState, b: CharRig, pL: CharData.Pose, dt: float, sw: float) -> void:
	var a := CharData.bone_len[SHIN_L]   # hip joint to knee
	var c := CharData.bone_len[FOOT_L]   # knee to ankle
	var A: Array[Vector3] = [Vector3.ZERO, Vector3.ZERO]
	var Hj: Array[Vector3] = [Vector3.ZERO, Vector3.ZERO]
	for side in 2:
		b.fk(FOOT_R if side else FOOT_L)
		A[side] = b.fp
		b.fk(THIGH_R if side else THIGH_L)
		Hj[side] = b.fp
	var T: Array[Vector3] = [A[0], A[1]]
	if sw > 0.001:
		var mid := (A[0] + A[1]) * 0.5
		var k := minf(1.0, STAND_FEET / maxf(absf(A[0].x - A[1].x), 1e-3))
		var dz := (Hj[0].z + Hj[1].z) * 0.5 - STAND_AHEAD - mid.z
		for side in 2:
			var to := Vector3(mid.x + (A[side].x - mid.x) * k, A[side].y, A[side].z + dz)
			T[side] = A[side] + (to - A[side]) * sw
	# how far the hips may rise: each foot on the ground (softly, by the clip's contact weight) bounds it
	var reach := sqrt(a * a + c * c + 2.0 * a * c * cos(STAND_KNEE))
	var cap := STAND_LIFT * sw
	var lift_t := cap
	var cw: Array[float] = [0.0, 0.0]
	for side in 2:
		cw[side] = CharMath.sstep(0.2, 0.8, pL.c[side])
		var h := Vector2(Hj[side].x - T[side].x, Hj[side].z - T[side].z).length()
		var need := sqrt(maxf(0.0, reach * reach - h * h)) - (Hj[side].y - T[side].y)
		lift_t = minf(lift_t, cap + (maxf(0.0, need) - cap) * cw[side])
	M.lift += (maxf(0.0, lift_t) - M.lift) * (1.0 - exp(-dt * 20.0))
	if M.lift < 1e-4 and sw < 0.001:
		return
	b.pos[HIPS] = b.pos[HIPS] + Vector3(0, M.lift, 0)
	for side in 2:
		if cw[side] < 0.001 and sw < 0.001:
			continue   # a swinging foot rides up with the hips
		var tgt := T[side] + Vector3(0, M.lift * (1.0 - cw[side]), 0)
		_leg_swing(b, THIGH_R if side else THIGH_L, SHIN_R if side else SHIN_L, FOOT_R if side else FOOT_L, tgt, -1.0 if side else 1.0)

# The ready stance (constants above). w: how far the gun or the guard is up; standing: how much he is standing still.
# The feet go to their new places as the clip's feet do: the foot pass below steps them there one at a time.
static func _combat_stance(b: CharRig, w: float, standing: float, guard: bool) -> void:
	var A: Array[Vector3] = [Vector3.ZERO, Vector3.ZERO]
	var Qf: Array[Quaternion] = [Quaternion.IDENTITY, Quaternion.IDENTITY]
	for side in 2:
		b.fk(FOOT_R if side else FOOT_L)
		A[side] = b.fp
		Qf[side] = b.fq
	var hp := b.pos[HIPS]
	hp.y -= lerpf(STANCE_DROP_MOVING, STANCE_DROP_GUARD if guard else STANCE_DROP, standing) * w
	hp.z -= STANCE_BACK * w * standing
	b.pos[HIPS] = hp
	var X := Vector3(1, 0, 0)
	b.q[HIPS] = b.q[HIPS] * CharMath.axis_angle(X, STANCE_PITCH * w)
	b.q[NECK] = b.q[NECK] * CharMath.axis_angle(X, -0.5 * STANCE_PITCH * w)   # (the head stays level)
	b.q[HEAD] = b.q[HEAD] * CharMath.axis_angle(X, -0.5 * STANCE_PITCH * w)
	for side in 2:
		var sg := -1.0 if side else 1.0
		var shin := SHIN_R if side else SHIN_L
		var foot := FOOT_R if side else FOOT_L
		var to := A[side] + Vector3(sg * STANCE_WIDE, 0, sg * STANCE_STAGGER) * (w * standing)
		_leg_swing(b, THIGH_R if side else THIGH_L, shin, foot, to, sg)
		b.fk(shin)
		b.q[foot] = CharMath.qinv(b.fq) * Qf[side]   # the feet stay as flat as the clip has them

# Into a turn: the bank and the lead (constants above). move: how much he is moving; hold_w: aiming or guarding, when
# the body is held square to the aim.
static func _into_turn(s: CharAnim.State, b: CharRig, move: float, hold_w: float) -> void:
	var bank := s.lean * (1.0 - hold_w)
	var lead := clampf(s.turn * 0.04, -0.3, 0.3) * (0.4 + 0.6 * move) * (1.0 - hold_w)   # (CharAnim's lead_t)
	if absf(bank) < 1e-4 and absf(lead) < 1e-4:
		return
	var Z := Vector3(0, 0, 1)
	var Y := Vector3(0, 1, 0)
	# the whole body about the ground under him, so planted feet stay planted (the foot pass holds them after this)
	b.q[HIPS] = CharMath.axis_angle(Z, bank) * b.q[HIPS]
	b.pos[HIPS] = b.pos[HIPS].rotated(Z, bank)
	_turn_in_body(b, SPINE2, SPINE1, Z, BANK_CHEST * bank)
	_turn_in_body(b, NECK, SPINE3, Z, BANK_NECK * bank)
	_turn_in_body(b, HEAD, NECK, Z, BANK_HEAD * bank)
	_turn_in_body(b, SPINE2, SPINE1, Y, 0.5 * lead)
	_turn_in_body(b, NECK, SPINE3, Y, 0.5 * lead)
	_turn_in_body(b, HEAD, NECK, Y, lead)

# turns a bone about an axis of the body's own frame (character space), whatever the clip has its parent doing
static func _turn_in_body(b: CharRig, bone: int, parent: int, axis: Vector3, angle: float) -> void:
	b.fk(parent)
	b.q[bone] = CharMath.axis_angle(CharMath.qinv(b.fq) * axis, angle) * b.q[bone]

# The gaze. Where a captured head points says little: the lead looks ahead: the slow part of the clip's head pitch is taken
# out and replaced by a level gaze (a few degrees down walking), half the quick part is kept; standing he looks about now and
# then. Shared between the neck (40%) and the head.
static func _gaze(M: MoState, b: CharRig, dt: float, w_idle: float, v: float, hold_w: float) -> void:
	# the chest first: the captured men stand and walk with the upper back rounded 9 to 10 degrees forward of their hips
	var up := (1.0 - 0.5 * hold_w) * (1.0 - minf(1.0, maxf(0.0, (v - 2.0) / 1.2)))
	var X := Vector3(1, 0, 0)
	var Y := Vector3(0, 1, 0)
	if up > 0.01:
		var qc := b.q[HIPS] * b.q[SPINE1] * b.q[SPINE2] * b.q[SPINE3]
		var fw := qc * Y
		var lean := atan2(fw.z, fw.y)
		M.ch_p = lean if is_nan(M.ch_p) else M.ch_p + (lean - M.ch_p) * (1.0 - exp(-dt / 1.1))
		var c := clampf(0.04 + 0.03 * (1.0 - w_idle) - M.ch_p, -0.25, 0.1) * up
		qc = b.q[HIPS] * b.q[SPINE1]
		var ax := CharMath.qinv(qc) * X
		b.q[SPINE2] = CharMath.axis_angle(ax, 0.5 * c) * b.q[SPINE2]
		qc = qc * b.q[SPINE2]
		ax = CharMath.qinv(qc) * X
		b.q[SPINE3] = CharMath.axis_angle(ax, 0.5 * c) * b.q[SPINE3]
	var qc2 := b.q[HIPS] * b.q[SPINE1] * b.q[SPINE2] * b.q[SPINE3]   # the neck's parent, in the body's frame
	var qn := qc2 * b.q[NECK] * b.q[HEAD]
	var fw2 := qn * Vector3(0, 0, 1)
	var pitch := atan2(-fw2.y, Vector2(fw2.x, fw2.z).length())   # (+ = chin down)
	M.gz_p = pitch if is_nan(M.gz_p) else M.gz_p + (pitch - M.gz_p) * (1.0 - exp(-dt / 1.1))
	# standing: now and then a look to one side or the other, held, then back
	M.gz_t -= dt
	if M.gz_t <= 0.0:
		var r := sin(M.idle_t * 12.9898) * 43758.5453
		var u := r - floorf(r)
		M.gz_y = 0.0 if absf(M.gz_y) > 0.05 else (u - 0.5) * 0.9
		M.gz_t = (1.2 + 1.5 * u) if M.gz_y != 0.0 else (2.5 + 3.0 * u)
	M.gz_ys += (M.gz_y * w_idle * (1.0 - hold_w) - M.gz_ys) * (1.0 - exp(-dt * 3.5))
	var want := 0.07 * w_idle + 0.12 * (1.0 - w_idle) * minf(1.0, v / 1.5) + 0.04 * (1.0 - w_idle) * (1.0 - minf(1.0, v / 1.5))
	var c2 := clampf(want * (1.0 - hold_w) + 0.02 * hold_w - M.gz_p - 0.5 * (1.0 - hold_w) * (pitch - M.gz_p), -0.8, 0.8) + 0.015 * (1.0 - hold_w) * sin(M.idle_t * 0.37) * w_idle   # (and a slight drift of its own)
	# about the body's left-right axis, in each bone's parent frame
	var ax2 := CharMath.qinv(qc2) * X
	b.q[NECK] = CharMath.axis_angle(ax2, 0.4 * c2) * b.q[NECK]
	qc2 = qc2 * b.q[NECK]
	ax2 = CharMath.qinv(qc2) * X
	b.q[HEAD] = CharMath.axis_angle(ax2, 0.6 * c2) * b.q[HEAD]
	if absf(M.gz_ys) > 1e-4:
		var axy := CharMath.qinv(qc2) * Y
		b.q[HEAD] = CharMath.axis_angle(axy, 0.7 * M.gz_ys) * b.q[HEAD]
		var axn := CharMath.qinv(qc2 * CharMath.qinv(b.q[NECK])) * Y
		b.q[NECK] = CharMath.axis_angle(axn, 0.3 * M.gz_ys) * b.q[NECK]

## Hands a foot that something else has been placing (getting out of a car) back to the foot holding below, planted where
## it stands: its heel at the ankle's point less the heel's reach behind it (side 0 left, 1 right; x, z: the ankle in the
## world; h: the foot's heading in the world)
static func plant_foot(s: CharAnim.State, side: int, x: float, z: float, h: float, sc: float = 1.0) -> void:
	var M: MoState = s.mo
	if M == null:
		return
	var F: MoFoot = M.feet[side]
	F.lock = true
	F.step = -1.0
	F.k = 0
	F.ox = 0.0
	F.oz = 0.0
	F.ox0 = 0.0
	F.oz0 = 0.0
	F.rt = 1.0
	F.wx = x - 0.07 * sc * sin(h)
	F.wz = z - 0.07 * sc * cos(h)

## Holds planted feet in the world (called after the hips have been finally placed).
static func lead_feet(ch: GameCharacter, s: CharAnim.State, dt: float, leg_ik: float) -> void:
	var M: MoState = s.mo
	if M == null:
		return
	var b: CharRig = ch.rig
	var sc: float = ch.sc
	var on := leg_ik > 0.02 and (ch.jump == null or String(ch.jump["phase"]) != "air") and dt > 2e-4 and not s.tread   # (in the air the jump clip has the legs)
	# how much the feet are held at all: eased in and out (a fall, a car seat, a jump take the legs over gradually)
	var hold := minf(1.0, leg_ik * 1.5) if on else 0.0
	if on and ch.jump != null and String(ch.jump["phase"]) == "land":
		M.ik_w = hold   # touchdown: the feet take the ground where they meet it, at once (eased in, they slid 2 to 4 cm)
	else:
		M.ik_w += (hold - M.ik_w) * (1.0 - exp(-dt * 14.0))
	var W := M.ik_w
	var ry := ch.body_yaw
	var cy := cos(ry)
	var sy := sin(ry)
	var gx: float = ch.position.x
	var gz: float = ch.position.z
	var sp: Array[Vector3] = [Vector3.ZERO, Vector3.ZERO, Vector3.ZERO]
	for side in 2:
		var F: MoFoot = M.feet[side]
		var sgn := -1.0 if side else 1.0
		var thigh := THIGH_R if side else THIGH_L
		var shin := SHIN_R if side else SHIN_L
		var foot := FOOT_R if side else FOOT_L
		var toe := TOE_R if side else TOE_L
		if not on and W < 0.02:
			F.lock = false
			F.step = -1.0
			F.ox = 0.0
			F.oz = 0.0
			F.dy = 0.0
			continue
		b.fk(foot)
		var a := b.fp
		var qf := b.fq
		b.fk(toe)
		var t := b.fp
		var qt := b.fq   # the clip's ankle, foot and toes, in character space
		# the sole: heel, ball and toe tip; whichever is lowest is the point the foot stands on
		sp[0] = qf * Vector3(0, -0.085, -0.07) + a
		sp[1] = qt * Vector3(0, -0.03, 0) + t
		sp[2] = qt * Vector3(0, -0.03, 0.075) + t
		var k := 0
		for j in range(1, 3):
			if sp[j].y < sp[k].y:
				k = j
		var P := sp[k]
		var pwx := gx + (P.x * cy + P.z * sy) * sc
		var pwz := gz + (-P.x * sy + P.z * cy) * sc
		# down when the clips say so and the sole is at the ground, or while a held foot is still on it
		var awx := gx + (a.x * cy + a.z * sy) * sc
		var awz := gz + (-a.x * sy + a.z * cy) * sc
		var fv := 0.0
		if F.has_pp:
			fv = Vector2(awx - F.ppx, awz - F.ppz).length() / maxf(dt, 1e-3)
		F.has_pp = true
		F.ppx = awx
		F.ppz = awz
		var descending := a.y < (F.pay if F.has_pay else a.y)   # (only a foot coming down to land, never one just lifted off)
		F.has_pay = true
		F.pay = a.y
		# (a heel that touches and has all but stopped is down from that moment, even a frame or two before the clip says so)
		var down := on and ((M.cw[side] >= 0.5 and (F.lock or P.y < 0.03)) or (F.lock and P.y < 0.012) or ((not F.lock) and P.y < 0.012 and descending and fv < 1.2 and F.rt > 0.25))
		var tx := a.x
		var tz := a.z
		var lift := 0.0
		if down:
			if not F.lock:   # put down where it is shown now (the clip's place plus whatever offset it is still easing off)
				F.lock = true
				F.wx = pwx + (F.ox * cy + F.oz * sy) * sc
				F.wz = pwz + (-F.ox * sy + F.oz * cy) * sc
				F.ox = 0.0
				F.oz = 0.0
				F.ox0 = 0.0
				F.oz0 = 0.0
				F.k = k
				F.step = -1.0
			elif F.step >= 0.0:
				F.k = k   # (mid-step the anchor is being carried anyway)
			elif k != F.k:   # the weight rolls onto another point of the sole: the anchor moves by the distance between them
				var ox := P.x - sp[F.k].x
				var oz := P.z - sp[F.k].z
				F.wx += (ox * cy + oz * sy) * sc
				F.wz += (-ox * sy + oz * cy) * sc
				F.k = k
			var dx := (F.wx - gx) / sc
			var dz := (F.wz - gz) / sc
			tx = dx * cy - dz * sy - (P.x - a.x)
			tz = dx * sy + dz * cy - (P.z - a.z)
			if F.step >= 0.0:   # standing: a step, the ankle carried from where it stood to where the clip has it now
				F.step += dt / 0.26
				var q := minf(1.0, F.step)
				var e := q * q * (3.0 - 2.0 * q)
				var awx0 := gx + (a.x * cy + a.z * sy) * sc
				var awz0 := gz + (-a.x * sy + a.z * cy) * sc
				dx = (F.sx + (awx0 - F.sx) * e - gx) / sc
				dz = (F.sz + (awz0 - F.sz) * e - gz) / sc
				tx = dx * cy - dz * sy
				tz = dx * sy + dz * cy
				lift = 0.05 * sin(PI * q) / sc
				if q >= 1.0:
					F.step = -1.0
					F.wx = pwx
					F.wz = pwz
					F.k = k
			var dev := Vector2(tx - a.x, tz - a.z).length()
			var other: MoFoot = M.feet[1 - side]
			if F.step < 0.0 and M.standing and dev > 0.09 and not other.lift and other.step < 0.0:
				F.step = 0.0
				F.sx = gx + (tx * cy + tz * sy) * sc
				F.sz = gz + (-tx * sy + tz * cy) * sc
			elif F.step < 0.0 and dev > 0.32:   # too far to hold: let go, it slides back onto the clip
				F.lock = false
				F.ox = tx - a.x
				F.ox0 = F.ox
				F.oz = tz - a.z
				F.oz0 = F.oz
				F.rt = 0.0
		elif F.lock:
			F.lock = false
			F.step = -1.0
			var dx2 := (F.wx - gx) / sc
			var dz2 := (F.wz - gz) / sc
			var Pk := sp[F.k]   # (the anchor is of the point it last stood on)
			F.ox = dx2 * cy - dz2 * sy - Pk.x
			F.ox0 = F.ox
			F.oz = dx2 * sy + dz2 * cy - Pk.z
			F.oz0 = F.oz
			F.rt = 0.0
		F.lift = lift > 0.0
		# a foot let go eases back onto the clip over 0.22 s, starting gently (an abrupt start reads as a kick at the knee)
		if not F.lock:
			F.rt += dt
			var q2 := minf(1.0, F.rt / 0.22)
			var kk := 1.0 - q2 * q2 * (3.0 - 2.0 * q2)
			F.ox = F.ox0 * kk
			F.oz = F.oz0 * kk
			tx = a.x + F.ox
			tz = a.z + F.oz
		# the ground: a planted foot stands on it, and no foot goes into it
		F.pin = 1.0 if (F.lock and F.step < 0.0) else 0.0
		# and a foot still swinging fast over the ground is held a little clear of it until it slows to land
		var clear := 0.0 if (F.lock or not descending or F.rt < 0.15) else minf(0.02, maxf(0.0, fv - 0.8) * 0.01) / sc
		var floor_offset := 0.0
		if on and ch.foot_support.is_valid() and ch.feet_t == null and P.y < 0.28:
			var floor_y: float = ch.foot_support.call(F.wx if F.pin > 0.0 else pwx, F.wz if F.pin > 0.0 else pwz, ch.position.y + 0.22)
			if absf(floor_y - ch.position.y) < 0.23:
				floor_offset = (floor_y - ch.position.y) / sc
		var dy_t := (floor_offset - P.y if F.pin > 0.0 else maxf(0.0, floor_offset + clear - P.y)) + lift
		F.dy = dy_t if F.lock else F.dy + (dy_t - F.dy) * (1.0 - exp(-dt * 30.0))   # (planted: on the ground at once)
		var ex := (tx - a.x) * W
		var ez := (tz - a.z) * W
		var ey := F.dy * W
		F.ex = ex
		F.ez = ez
		F.ey = ey
		if Vector3(ex, ez, ey).length() < 1e-5:
			continue   # the clip's own leg
		_leg_swing(b, thigh, shin, foot, Vector3(a.x + ex, a.y + ey, a.z + ez), sgn)

## Two-bone IK that only swings the thigh and the shin (their twist stays the clip's, so the correction fades to nothing as
## the target comes back to the clip's ankle); the knee stays on the side of the hip-ankle line the clip has it, the foot
## keeps its angle to the ground.
static func _leg_swing(b: CharRig, thigh: int, shin: int, foot: int, T: Vector3, sgn: float) -> void:
	b.fk(thigh)
	var Hp := b.fp
	var qth := b.fq
	b.fk(shin)
	var K0 := b.fp
	var qsh := b.fq
	b.fk(foot)
	var A0 := b.fp
	var qft := b.fq
	var qp := qth * CharMath.qinv(b.q[thigh])   # (the hips' orientation)
	var a := K0.distance_to(Hp)
	var c := A0.distance_to(K0)
	var u := T - Hp
	var L := u.length()
	u = u / maxf(L, 1e-6)
	L = clampf(L, absf(a - c) + 1e-3, (a + c) * 0.9995)
	# the knee's side: off the clip's own hip-ankle line (and a little forward, so a straight leg has one), then off the new line
	var d1 := (A0 - Hp).normalized()
	var pole := K0 - Hp
	pole -= d1 * pole.dot(d1)
	var d2 := (qp * Vector3(sgn * 0.14, 0, 1)).normalized()
	pole += d2 * 0.02
	pole -= u * pole.dot(u)
	if pole.length_squared() < 1e-10:
		pole = d2 - u * u.dot(d2)
	pole = pole.normalized()
	var x := (a * a - c * c + L * L) / (2.0 * L)
	var h := sqrt(maxf(0.0, a * a - x * x))
	var K := Hp + u * x + pole * h
	var D1 := CharMath.from_unit_vectors((K0 - Hp).normalized(), (K - Hp).normalized())
	b.q[thigh] = CharMath.qinv(qp) * D1 * qth   # local = hips^-1 * D1 * thigh
	var qth2 := D1 * qth   # the thigh's new orientation
	var e1 := (D1 * (A0 - K0)).normalized()
	var e2 := (Hp + u * L - K).normalized()
	var D2 := CharMath.from_unit_vectors(e1, e2)
	b.q[shin] = CharMath.qinv(qth2) * D2 * D1 * qsh
	var qsh2 := D2 * D1 * qsh
	b.q[foot] = CharMath.qinv(qsh2) * qft   # the foot keeps the clip's angle to the ground

## Through a jump the jump layer has the legs; after it no sole point may be below the ground under him (gy: the ground's
## height in character space).
static func lead_ground(ch: GameCharacter, gy: float, from: Variant, margin: float = 0.0) -> void:
	var b: CharRig = ch.rig
	var sc: float = ch.sc
	var ry := ch.body_yaw
	var cy := cos(ry)
	var sy := sin(ry)
	for side in 2:
		var thigh := THIGH_R if side else THIGH_L
		var shin := SHIN_R if side else SHIN_L
		var foot := FOOT_R if side else FOOT_L
		var toe := TOE_R if side else TOE_L
		b.fk(foot)
		var a := b.fp
		var qf := b.fq
		b.fk(toe)
		var t := b.fp
		var qt := b.fq
		var sp: Array[Vector3] = [qf * Vector3(0, -0.085, -0.07) + a, qt * Vector3(0, -0.03, 0) + t, qt * Vector3(0, -0.03, 0.075) + t]
		# each sole point over its own ground: walked off an edge, a point still behind it is over the top he left
		var need := 0.0
		var dxf := 0.0
		var dzf := 0.0
		var dl := 1.0
		var has_from: bool = from is Vector3
		if has_from:
			dxf = ch.position.x - (from as Vector3).x
			dzf = ch.position.z - (from as Vector3).z
			dl = maxf(Vector2(dxf, dzf).length(), 1e-9)
		for j in 3:
			var gj := gy
			if has_from:
				var wx: float = ch.position.x + (sp[j].x * cy + sp[j].z * sy) * sc
				var wz: float = ch.position.z + (-sp[j].x * sy + sp[j].z * cy) * sc
				if ((wx - (from as Vector3).x) * dxf + (wz - (from as Vector3).z) * dzf) / dl < 0.06:
					gj = maxf(gj, ((from as Vector3).y - ch.position.y + margin) / sc + 0.002)
			need = maxf(need, gj - sp[j].y)
		if need > 0.0:
			_leg_swing(b, thigh, shin, foot, Vector3(a.x, a.y + need, a.z), -1.0 if side else 1.0)
