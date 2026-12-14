class_name LeadPose
extends SkeletonModifier3D
## What the lead's AnimationTree (LeadAnim) cannot do with clips, applied to its output every frame:
##   1. Lower-body yaw. The clips only walk and run forwards. While he aims and moves sideways or backwards LeadAnim turns
##      the hips by `yaw` toward the line of travel and this turns the spine back by as much, in three equal parts, so
##      the chest stays on the aim.
##   2. The procedural pose. CharAnim's pose of the old 52-bone rig (CharRig: rest rotations identity, +X left, +Y up,
##      +Z forward) is retargeted onto this skeleton and cross-faded in per region with the weights LeadAnim sets:
##      `w_full` the whole body (the car door sequences, the seat), `w_upper` the spine and arms (long guns, hands up, the
##      knife guard), `w_fingers[side]` a hand's fingers (a grip on what it holds).
## Retarget: a bone's model-space rotation in the old rig, D, is its turn away from rest. On this skeleton the bone's global
## rotation becomes D * A * R: R its rest global rotation, A the turn that takes its rest direction onto the old rig's rest
## direction for the same bone (the old rig stands in an A-pose, this one in a T-pose). Each bone's local rotation is then
## taken against its parent's rotation as already posed, so a region that starts at the spine keeps the procedural pose's
## orientation in the body's own frame whatever the clip's hips do. The hips' position is scaled by HIPS_K.
## At the end it keeps the posed global transforms of the bones LeadAnim reads (feet, hips).

const OLD_FINGERS := ["Index", "Middle", "Ring", "Little"]
const OLD_JOINTS := ["Proximal", "Intermediate", "Distal"]
const THUMB := ["Metacarpal", "Proximal", "Distal"]
const REGION_LOWER := 0
const REGION_UPPER := 1
const REGION_FINGERS_L := 2
const REGION_FINGERS_R := 3

var rig: CharRig
var yaw: float = 0.0
var w_full: float = 0.0
var w_upper: float = 0.0
var w_fingers: Array[float] = [0.0, 0.0]
## posed global transforms (skeleton space) after this modifier, by bone index; only the bones in `keep`
var posed: Dictionary = {}
var keep: PackedInt32Array = PackedInt32Array()

var _old := PackedInt32Array()          # per bone of this skeleton: the old rig's bone, or -1
var _c: Array[Quaternion] = []          # per bone: A * R
var _region := PackedInt32Array()
var _parent := PackedInt32Array()
var _hips: int = -1
var _twist := PackedInt32Array()        # Spine, Chest, UpperChest
var _hips_k: float = 1.0
var _root_rest := Vector3.ZERO
var _d: Array[Quaternion] = []          # the old rig's model-space rotations, this frame
var _g: Array[Quaternion] = []          # this skeleton's global rotations as posed, this frame

## the old rig's bones -> this skeleton's (humanoid profile names)
static func bone_map() -> Dictionary:
	CharData.ensure()
	var m := {CharData.HIPS: "Hips", CharData.SPINE1: "Spine", CharData.SPINE2: "Chest", CharData.SPINE3: "UpperChest",
		CharData.NECK: "Neck", CharData.HEAD: "Head"}
	for side in ["L", "R"]:
		var s: String = "Left" if side == "L" else "Right"
		var l: bool = side == "L"
		m[CharData.CLAV_L if l else CharData.CLAV_R] = s + "Shoulder"
		m[CharData.UPPERARM_L if l else CharData.UPPERARM_R] = s + "UpperArm"
		m[CharData.FOREARM_L if l else CharData.FOREARM_R] = s + "LowerArm"
		m[CharData.HAND_L if l else CharData.HAND_R] = s + "Hand"
		m[CharData.THIGH_L if l else CharData.THIGH_R] = s + "UpperLeg"
		m[CharData.SHIN_L if l else CharData.SHIN_R] = s + "LowerLeg"
		m[CharData.FOOT_L if l else CharData.FOOT_R] = s + "Foot"
		m[CharData.TOE_L if l else CharData.TOE_R] = s + "Toes"
		for f in 4:
			for k in 3:
				m[CharData.finger_bone(side, f, k)] = s + OLD_FINGERS[f] + OLD_JOINTS[k]
		for k in 3:
			m[CharData.finger_bone(side, 4, k)] = s + "Thumb" + THUMB[k]
	return m

## the old rig's bone whose position gives a bone's rest direction (-1: a bone at the end of a chain)
static func _old_child(o: int) -> int:
	match o:
		CharData.HIPS: return CharData.SPINE1
		CharData.SPINE1: return CharData.SPINE2
		CharData.SPINE2: return CharData.SPINE3
		CharData.SPINE3: return CharData.NECK
		CharData.NECK: return CharData.HEAD
		CharData.CLAV_L: return CharData.UPPERARM_L
		CharData.UPPERARM_L: return CharData.FOREARM_L
		CharData.FOREARM_L: return CharData.HAND_L
		CharData.HAND_L: return CharData.finger_bone("L", 1, 0)
		CharData.CLAV_R: return CharData.UPPERARM_R
		CharData.UPPERARM_R: return CharData.FOREARM_R
		CharData.FOREARM_R: return CharData.HAND_R
		CharData.HAND_R: return CharData.finger_bone("R", 1, 0)
		CharData.THIGH_L: return CharData.SHIN_L
		CharData.SHIN_L: return CharData.FOOT_L
		CharData.FOOT_L: return CharData.TOE_L
		CharData.THIGH_R: return CharData.SHIN_R
		CharData.SHIN_R: return CharData.FOOT_R
		CharData.FOOT_R: return CharData.TOE_R
	if o >= CharData.FINGERS_L:
		var k := (o - CharData.FINGERS_L) % 15
		var j := k % 3 if k < 12 else k - 12
		return o + 1 if j < 2 else -1
	return -1

## the old rig's rest direction of a bone (character space)
static func _old_dir(o: int) -> Vector3:
	var c := _old_child(o)
	if c >= 0:
		return (CharData.bone_rest_global[c] - CharData.bone_rest_global[o]).normalized()
	if o == CharData.HEAD:
		return Vector3.UP
	if o == CharData.TOE_L or o == CharData.TOE_R:
		return Vector3(0, 0, 1)   # (the toes point forward)
	return (CharData.bone_rest_global[o] - CharData.bone_rest_global[CharData.bone_parent[o]]).normalized()   # a finger's last joint

func setup(skel: Skeleton3D, p_rig: CharRig, keep_bones: PackedInt32Array) -> void:
	rig = p_rig
	keep = keep_bones
	var n := skel.get_bone_count()
	_old.resize(n)
	_old.fill(-1)
	_c.resize(n)
	_region.resize(n)
	_parent.resize(n)
	_g.resize(n)
	_d.resize(CharData.NBONES)
	var by_name := {}
	var map := bone_map()
	for o: int in map:
		by_name[map[o]] = o
	var spine := skel.find_bone("Spine")
	for i in n:
		_parent[i] = skel.get_bone_parent(i)
		var nm := skel.get_bone_name(i)
		var r := skel.get_bone_global_rest(i).basis.get_rotation_quaternion()
		_c[i] = r
		_region[i] = REGION_LOWER
		var a := i
		while a >= 0 and a != spine:
			a = skel.get_bone_parent(a)
		if a == spine:
			_region[i] = REGION_UPPER
		var fingers := nm.contains("Index") or nm.contains("Middle") or nm.contains("Ring") or nm.contains("Little") or nm.contains("Thumb")
		if fingers:
			_region[i] = REGION_FINGERS_L if nm.begins_with("Left") else REGION_FINGERS_R
		if not by_name.has(nm):
			continue
		var o: int = by_name[nm]
		_old[i] = o
		# this bone's rest direction: toward the joint of the bone that the old rig's direction is taken to, or along its own +Y
		var oc := _old_child(o)
		var nd := r * Vector3.UP
		if oc >= 0 and map.has(oc) and skel.find_bone(map[oc]) >= 0:
			nd = (skel.get_bone_global_rest(skel.find_bone(map[oc])).origin - skel.get_bone_global_rest(i).origin).normalized()
		_c[i] = Quaternion(nd, _old_dir(o)) * r
	_hips = skel.find_bone("Hips")
	_twist = PackedInt32Array([spine, skel.find_bone("Chest"), skel.find_bone("UpperChest")])
	_hips_k = skel.get_bone_global_rest(_hips).origin.y / CharData.bone_rest_global[CharData.HIPS].y
	_root_rest = skel.get_bone_global_rest(_parent[_hips]).origin if _parent[_hips] >= 0 else Vector3.ZERO

func _weight(i: int) -> float:
	match _region[i]:
		REGION_LOWER:
			return w_full
		REGION_UPPER:
			return maxf(w_full, w_upper)
		REGION_FINGERS_L:
			return maxf(maxf(w_full, w_upper), w_fingers[0])
	return maxf(maxf(w_full, w_upper), w_fingers[1])

func _process_modification_with_delta(_delta: float) -> void:
	var sk := get_skeleton()
	if sk == null:
		return
	if absf(yaw) > 1e-4:
		var turn := Quaternion(Vector3.UP, yaw)
		sk.set_bone_pose_rotation(_hips, turn * sk.get_bone_pose_rotation(_hips))
		sk.set_bone_pose_position(_hips, turn * sk.get_bone_pose_position(_hips))
		for b in _twist:
			var qp := sk.get_bone_global_pose(_parent[b]).basis.get_rotation_quaternion()
			sk.set_bone_pose_rotation(b, qp.inverse() * Quaternion(Vector3.UP, -yaw / _twist.size()) * qp * sk.get_bone_pose_rotation(b))
	if w_full > 0.001 or w_upper > 0.001 or w_fingers[0] > 0.001 or w_fingers[1] > 0.001:
		_overlay(sk)
	for b in keep:
		posed[b] = sk.get_bone_global_pose(b)

func _overlay(sk: Skeleton3D) -> void:
	for o in CharData.NBONES:
		var p := CharData.bone_parent[o]
		_d[o] = rig.q[o] if p < 0 else _d[p] * rig.q[o]
	for i in _old.size():
		var local := sk.get_bone_pose_rotation(i)
		var qp := Quaternion.IDENTITY if _parent[i] < 0 else _g[_parent[i]]
		var w := _weight(i) if _old[i] >= 0 else 0.0
		if w > 0.001:
			var target := qp.inverse() * (_d[_old[i]] * _c[i])
			local = local.slerp(target.normalized(), w)
			sk.set_bone_pose_rotation(i, local)
		_g[i] = qp * local
	if w_full > 0.001:
		var hp := rig.pos[CharData.HIPS] * _hips_k - _root_rest
		sk.set_bone_pose_position(_hips, sk.get_bone_pose_position(_hips).lerp(hp, w_full))
