class_name CharRig
extends RefCounted
## The pose model of one character: a local rotation per bone and the hips' position, in the character's own space
## (feet on y = 0, +Z forward, +X left; every rest rotation is identity). The animation code writes this; GameCharacter
## copies it to its Skeleton3D. It is a port of the THREE.Bone arrays of rig.js, so anim.js / mocap/lead.js port over
## one to one (fk = forward kinematics in character space, ik2 = the two-bone IK of anim.js).

var q: Array[Quaternion] = []
var pos: PackedVector3Array = PackedVector3Array()
## last fk() result
var fp: Vector3 = Vector3.ZERO
var fq: Quaternion = Quaternion.IDENTITY

const _XA := Vector3(1, 0, 0)
var _a := Vector3.ZERO
var _qp := Quaternion.IDENTITY

func _init() -> void:
	CharData.ensure()
	q.resize(CharData.NBONES)
	pos = CharData.bone_rest.duplicate()
	reset()

## every bone to its rest pose
func reset(n: int = CharData.NBONES) -> void:
	for i in n:
		q[i] = Quaternion.IDENTITY
	pos[0] = CharData.bone_rest[0]

## position and orientation of a bone in character space -> fp, fq
func fk(bone: int) -> void:
	var p := Vector3.ZERO
	var r := Quaternion.IDENTITY
	if bone >= 0:
		for b in CharData.chain[bone]:
			p += r * pos[b]
			r = r * q[b]
	fp = p
	fq = r

func set_e(bone: int, x: float, y: float, z: float, order: int = 0) -> void:
	q[bone] = CharMath.euler(x, y, z, order)

func add_e(bone: int, x: float, y: float, z: float) -> void:
	q[bone] = q[bone] * CharMath.euler(x, y, z, 0)

func blend_e(bone: int, x: float, y: float, z: float, w: float, order: int = 0) -> void:
	q[bone] = CharMath.qslerp(q[bone], CharMath.euler(x, y, z, order), w)

## quaternion whose -Y axis lies along d and whose X axis is as close to x as possible
static func frame(d: Vector3, x: Vector3) -> Quaternion:
	var y := -d
	var xx := x - y * x.dot(y)
	if xx.length_squared() < 1e-8:
		xx = Vector3(1, 0, 0) - y * y.x
	xx = xx.normalized()
	var z := xx.cross(y)
	return CharMath.basis_quat(xx, y, z)

## Two-bone IK in character space (anim.js ik2). Writes the upper and lower bones' local rotations and returns the lower
## bone's character-space orientation (the JS leaves it in _ql).
func ik2(upper: int, lower: int, end: int, target: Vector3, pole: Vector3, hinge_sign: float, soft: float = 0.965) -> Quaternion:
	fk(CharData.bone_parent[upper])
	var qp := fq
	var a0 := fp + qp * pos[upper]
	var a := CharData.bone_len[lower]
	var b := CharData.bone_len[end]
	var bv := target - a0
	var dist := maxf(bv.length(), absf(a - b) + 1e-3)
	var full := a + b
	var r0 := full * soft
	if dist > r0:
		dist = r0 + (full * 0.9995 - r0) * (1.0 - exp(-(dist - r0) / (full - r0)))
	bv = bv.normalized()
	var ang := acos(clampf((a * a + dist * dist - b * b) / (2.0 * a * dist), -1.0, 1.0))
	var c := bv.cross(pole)
	if c.length_squared() < 1e-8:
		c = Vector3(1, 0, 0)
	c = c.normalized()
	var d := bv.rotated(c, ang)
	var e := a0 + d * a
	var f := (a0 + bv * dist - e).normalized()
	c *= hinge_sign
	var qu := frame(d, c) * CharMath.qinv(frame(pos[lower].normalized(), _XA))
	var ql := frame(f, c) * CharMath.qinv(frame(pos[end].normalized(), _XA))
	q[upper] = CharMath.qinv(qp) * qu
	q[lower] = CharMath.qinv(qu) * ql
	return ql
