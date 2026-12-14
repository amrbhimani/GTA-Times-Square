class_name LeadFeet
extends SkeletonModifier3D
## Foot locking for the lead's displayed skeleton, after the AnimationTree and LeadPose. The clips keep a planted foot
## still only while one loop plays at its own stride; cross-fading to the idle (a stop, a slow start) or turning the body
## on the spot moves it over the ground. Here a foot whose sole is on the ground keeps its place and its heading in the
## world, and the leg is bent to it by an engine TwoBoneIK3D per leg; it lets go when the clip lifts it.
##
##   lock     the sole's lowest point comes within LOCK_H of the ground: that point (the pivot; heel, ball or toe tip, as
##            the foot rolls) stays where it is and the foot's heading stays as it was;
##   release  the clip lifts the sole above RELEASE_H: the correction fades out over RELEASE_T as the foot swings;
##   step     the clip does not lift it (idle, the first slow steps, a turn on the spot) but the locked foot is more than
##            STEP_DIST or STEP_YAW from where the clip has it: it steps there over STEP_T, lifted STEP_LIFT at mid-step,
##            one foot at a time. Standing still (`still`, set by LeadAnim) the limits are SETTLE_DIST and SETTLE_YAW, so
##            he ends a stop or a turn in the idle's own stance.
## The correction is a horizontal offset and a turn about the vertical through the ankle, so the clip's height and roll of
## the foot are kept. Each frame: this node (before the IK) works out the corrections and puts the IK targets and poles;
## the TwoBoneIK3D nodes bend the legs; FootTurn (after the IK) turns each foot to its locked heading and refreshes
## LeadPose's posed cache of the feet.

const LOCK_H := 0.02        # m: on the ground (LeadAnim.PLANT_H)
## DESIGN: thresholds and timings of the lock. RELEASE_H clears the clips' standing sway of the sole (under 1 cm in Idle);
## STEP_DIST and STEP_YAW are above what a planted foot drifts in the steady loops (at most 8 cm, a few degrees).
const RELEASE_H := 0.04     # m
const RELEASE_T := 0.08     # s: time constant of the fade
const STEP_DIST := 0.14     # m
const STEP_YAW := 0.6       # rad (34 degrees)
const SETTLE_DIST := 0.05   # m
const SETTLE_YAW := 0.2     # rad (11 degrees)
const STEP_T := 0.24        # s
const STEP_LIFT := 0.07     # m
const JUMP_CUT := 1.0       # m: a move this long in a frame (a teleport) clears the locks

var enabled: bool = true    # (tools turn it off to measure without it)
var weight: float = 0.0     # LeadAnim: 1 standing or moving on his feet, 0 in the air, seated, dead
var ground_y: float = 0.0   # LeadAnim: the ground under him (world y)
var still: bool = false     # LeadAnim: standing (the idle alone, the body not turning)
var pose: LeadPose
var turn: FootTurn

var _sole_off: Array        # LeadAnim's sole points: per side [[bone, offset in the bone's frame], ...]
var _hip := PackedInt32Array()
var _knee := PackedInt32Array()
var _foot := PackedInt32Array()
var _toes := PackedInt32Array()
var _ik: Array[TwoBoneIK3D] = []
var _target: Array[Node3D] = []
var _pole: Array[Node3D] = []
var _locked: Array[bool] = [false, false]
var _pivot := PackedInt32Array([0, 0])
var _anchor: Array[Vector3] = [Vector3.ZERO, Vector3.ZERO]
var _yaw_lock := PackedFloat32Array([0.0, 0.0])
var _dpos: Array[Vector3] = [Vector3.ZERO, Vector3.ZERO]
var _dyaw := PackedFloat32Array([0.0, 0.0])
var _step_t := PackedFloat32Array([-1.0, -1.0])
var _step_pos: Array[Vector3] = [Vector3.ZERO, Vector3.ZERO]
var _step_yaw := PackedFloat32Array([0.0, 0.0])
var _lift := PackedFloat32Array([0.0, 0.0])
var _anim_q: Array[Quaternion] = [Quaternion.IDENTITY, Quaternion.IDENTITY]   # the foot's rotation from the clip, this frame
var _last_root := Vector3.INF

## the foot turned to its locked heading after the IK, and LeadPose's cache of the feet refreshed
class FootTurn extends SkeletonModifier3D:
	var feet: LeadFeet
	func _process_modification_with_delta(_delta: float) -> void:
		feet._turn_feet(get_skeleton())

## builds the chain under `sk`: this node, the two IK nodes, FootTurn (in that order, after what is already there)
func setup(sk: Skeleton3D, p_pose: LeadPose, sole_off: Array) -> void:
	name = "LeadFeet"
	pose = p_pose
	_sole_off = sole_off
	sk.add_child(self)
	for side in 2:
		var s := "Right" if side else "Left"
		_hip.append(sk.find_bone(s + "UpperLeg"))
		_knee.append(sk.find_bone(s + "LowerLeg"))
		_foot.append(sk.find_bone(s + "Foot"))
		_toes.append(sk.find_bone(s + "Toes"))
		var t := Node3D.new()
		t.name = s + "FootTarget"
		add_child(t)
		_target.append(t)
		var p := Node3D.new()
		p.name = s + "KneePole"
		add_child(p)
		_pole.append(p)
		var ik := TwoBoneIK3D.new()
		ik.name = s + "LegIK"
		sk.add_child(ik)
		ik.setting_count = 1
		ik.set_root_bone_name(0, s + "UpperLeg")
		ik.set_middle_bone_name(0, s + "LowerLeg")
		ik.set_end_bone_name(0, s + "Foot")
		# (a pole node: in 4.7.2 a pole direction alone left the leg unsolved; godot/tools/lead_lock_measure.gd measures the result)
		ik.set_target_node(0, ik.get_path_to(t))
		ik.set_pole_node(0, ik.get_path_to(p))
		ik.active = false
		_ik.append(ik)
	turn = FootTurn.new()
	turn.name = "LeadFootTurn"
	turn.feet = self
	sk.add_child(turn)

func _sole(sk: Skeleton3D, side: int) -> Array[Vector3]:
	var m := sk.global_transform
	var out: Array[Vector3] = []
	for e: Array in _sole_off[side]:
		out.append(m * (sk.get_bone_global_pose(e[0]) * (e[1] as Vector3)))
	return out

static func _yaw_of(v: Vector3) -> float:
	return atan2(v.x, v.z)

func _process_modification_with_delta(dt: float) -> void:
	var sk := get_skeleton()
	var m := sk.global_transform
	var w := weight if enabled else 0.0
	if _last_root.distance_to(m.origin) > JUMP_CUT or w <= 0.001:
		for side in 2:
			_locked[side] = false
			_step_t[side] = -1.0
			_dpos[side] = Vector3.ZERO
			_dyaw[side] = 0.0
			_lift[side] = 0.0
	_last_root = m.origin
	var fade := exp(-dt / RELEASE_T)
	for side in 2:
		var other := 1 - side
		var fx := sk.get_bone_global_pose(_foot[side])
		_anim_q[side] = fx.basis.get_rotation_quaternion()
		var ankle := m * fx.origin
		var fwd := m * sk.get_bone_global_pose(_toes[side]).origin - ankle
		var yaw := _yaw_of(fwd)
		var pts := _sole(sk, side)
		var low := 0
		for j in pts.size():
			if pts[j].y < pts[low].y:
				low = j
		var h := pts[low].y - ground_y
		var shown := func(j: int) -> Vector3:   # a sole point as shown, with the correction
			return ankle + (pts[j] - ankle).rotated(Vector3.UP, _dyaw[side]) + _dpos[side]
		if w > 0.001 and _step_t[side] >= 0.0:
			_step_t[side] += dt / STEP_T
			var u := minf(_step_t[side], 1.0)
			var e := CharMath.sstep(0.0, 1.0, u)
			_dpos[side] = _step_pos[side] * (1.0 - e)
			_dyaw[side] = _step_yaw[side] * (1.0 - e)
			_lift[side] = STEP_LIFT * sin(PI * u)
			if u >= 1.0:
				_step_t[side] = -1.0
				_lift[side] = 0.0
		elif w > 0.001 and _locked[side]:
			if h > RELEASE_H:
				_locked[side] = false
			else:
				if low != _pivot[side]:   # the foot rolls onto another point: it is the pivot from here, where it is shown
					_anchor[side] = shown.call(low)
					_pivot[side] = low
				_dyaw[side] = wrapf(_yaw_lock[side] - yaw, -PI, PI)
				var at: Vector3 = ankle + (pts[_pivot[side]] - ankle).rotated(Vector3.UP, _dyaw[side])
				_dpos[side] = Vector3(_anchor[side].x - at.x, 0.0, _anchor[side].z - at.z)
				var far := Vector2(_dpos[side].x, _dpos[side].z).length() > (SETTLE_DIST if still else STEP_DIST) \
					or absf(_dyaw[side]) > (SETTLE_YAW if still else STEP_YAW)
				if far and _step_t[other] < 0.0:
					_locked[side] = false
					_step_t[side] = 0.0
					_step_pos[side] = _dpos[side]
					_step_yaw[side] = _dyaw[side]
		if w > 0.001 and not _locked[side] and _step_t[side] < 0.0:
			_dpos[side] *= fade
			_dyaw[side] *= fade
			if h < LOCK_H:
				_locked[side] = true
				_pivot[side] = low
				_anchor[side] = shown.call(low)
				_yaw_lock[side] = yaw + _dyaw[side]
		var on := w > 0.001 and (_dpos[side].length_squared() > 1e-8 or absf(_dyaw[side]) > 1e-4 or _lift[side] > 0.0)
		_ik[side].active = on
		_ik[side].influence = w
		if not on:
			continue
		_target[side].global_position = ankle + _dpos[side] + Vector3(0.0, _lift[side], 0.0)
		# the knee's side: out of the line hip-ankle in the clip's own leg plane, turned with the foot
		var hip := m * sk.get_bone_global_pose(_hip[side]).origin
		var knee := m * sk.get_bone_global_pose(_knee[side]).origin
		var out := knee - (hip + ankle) * 0.5
		if out.length() < 0.01:   # (a straight leg: the knee is over the toes)
			out = Vector3(fwd.x, 0.0, fwd.z)
		_pole[side].global_position = knee + _dpos[side] + out.normalized().rotated(Vector3.UP, _dyaw[side]) * 0.5

func _turn_feet(sk: Skeleton3D) -> void:
	for side in 2:
		if _ik[side].active:
			# the clip's foot rotation (the IK turned it with the shin), turned to the locked heading; the turn is about the
			# world's vertical, and the skeleton stands upright, so that is its own +Y too
			var f := _foot[side]
			var qp := sk.get_bone_global_pose(sk.get_bone_parent(f)).basis.get_rotation_quaternion()
			var q := sk.get_bone_global_pose(f).basis.get_rotation_quaternion()
			var want := Quaternion(Vector3.UP, _dyaw[side]) * _anim_q[side]
			sk.set_bone_pose_rotation(f, qp.inverse() * q.slerp(want, _ik[side].influence))
		pose.posed[_foot[side]] = sk.get_bone_global_pose(_foot[side])
		pose.posed[_toes[side]] = sk.get_bone_global_pose(_toes[side])
