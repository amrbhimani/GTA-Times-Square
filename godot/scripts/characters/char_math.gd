class_name CharMath
extends RefCounted
## Small math helpers for the character animation port (three.js Euler orders, quaternion helpers that never assert
## on a quaternion that has drifted a hair from unit length).

const XYZ := 0
const ZXY := 1
const YXZ := 2
const ZYX := 3
const TAU2 := TAU

static func sstep(a: float, b: float, x: float) -> float:
	var t := clampf((x - a) / (b - a), 0.0, 1.0)
	return t * t * (3.0 - 2.0 * t)

static func frac(x: float) -> float:
	return x - floorf(x)

static func wrap_pi(a: float) -> float:
	a = fmod(a, TAU)
	if a > PI:
		return a - TAU
	if a < -PI:
		return a + TAU
	return a

## three.js Quaternion.setFromEuler(x, y, z, order)
static func euler(x: float, y: float, z: float, order: int = XYZ) -> Quaternion:
	var c1 := cos(x * 0.5)
	var c2 := cos(y * 0.5)
	var c3 := cos(z * 0.5)
	var s1 := sin(x * 0.5)
	var s2 := sin(y * 0.5)
	var s3 := sin(z * 0.5)
	match order:
		ZXY:
			return Quaternion(s1 * c2 * c3 - c1 * s2 * s3, c1 * s2 * c3 + s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3)
		YXZ:
			return Quaternion(s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 - s1 * s2 * c3, c1 * c2 * c3 + s1 * s2 * s3)
		ZYX:
			return Quaternion(s1 * c2 * c3 - c1 * s2 * s3, c1 * s2 * c3 + s1 * c2 * s3, c1 * c2 * s3 - s1 * s2 * c3, c1 * c2 * c3 + s1 * s2 * s3)
		_:
			return Quaternion(s1 * c2 * c3 + c1 * s2 * s3, c1 * s2 * c3 - s1 * c2 * s3, c1 * c2 * s3 + s1 * s2 * c3, c1 * c2 * c3 - s1 * s2 * s3)

static func axis_angle(axis: Vector3, angle: float) -> Quaternion:
	var s := sin(angle * 0.5)
	return Quaternion(axis.x * s, axis.y * s, axis.z * s, cos(angle * 0.5))

static func qinv(q: Quaternion) -> Quaternion:
	return Quaternion(-q.x, -q.y, -q.z, q.w)

static func qnorm(q: Quaternion) -> Quaternion:
	var l := sqrt(q.x * q.x + q.y * q.y + q.z * q.z + q.w * q.w)
	if l < 1e-12:
		return Quaternion(0, 0, 0, 1)
	l = 1.0 / l
	return Quaternion(q.x * l, q.y * l, q.z * l, q.w * l)

## three.js Quaternion.slerp (shortest way round); no unit-length assertion
static func qslerp(a: Quaternion, b: Quaternion, t: float) -> Quaternion:
	if t <= 0.0:
		return a
	if t >= 1.0:
		return b
	var cos_h := a.x * b.x + a.y * b.y + a.z * b.z + a.w * b.w
	var bx := b.x
	var by := b.y
	var bz := b.z
	var bw := b.w
	if cos_h < 0.0:
		bx = -bx
		by = -by
		bz = -bz
		bw = -bw
		cos_h = -cos_h
	if cos_h >= 0.9999:
		return qnorm(Quaternion(a.x + (bx - a.x) * t, a.y + (by - a.y) * t, a.z + (bz - a.z) * t, a.w + (bw - a.w) * t))
	var sin_h := sqrt(1.0 - cos_h * cos_h)
	var half := atan2(sin_h, cos_h)
	var r1 := sin((1.0 - t) * half) / sin_h
	var r2 := sin(t * half) / sin_h
	return Quaternion(a.x * r1 + bx * r2, a.y * r1 + by * r2, a.z * r1 + bz * r2, a.w * r1 + bw * r2)

## three.js Quaternion.setFromUnitVectors
static func from_unit_vectors(a: Vector3, b: Vector3) -> Quaternion:
	var r := a.dot(b) + 1.0
	var q: Quaternion
	if r < 1e-6:
		r = 0.0
		if absf(a.x) > absf(a.z):
			q = Quaternion(-a.y, a.x, 0.0, r)
		else:
			q = Quaternion(0.0, -a.z, a.y, r)
	else:
		var c := a.cross(b)
		q = Quaternion(c.x, c.y, c.z, r)
	return qnorm(q)

## rotation with the given orthonormal columns (three.js setFromRotationMatrix(makeBasis(x, y, z)))
static func basis_quat(x: Vector3, y: Vector3, z: Vector3) -> Quaternion:
	var m11 := x.x
	var m12 := y.x
	var m13 := z.x
	var m21 := x.y
	var m22 := y.y
	var m23 := z.y
	var m31 := x.z
	var m32 := y.z
	var m33 := z.z
	var tr := m11 + m22 + m33
	if tr > 0.0:
		var s := 0.5 / sqrt(tr + 1.0)
		return Quaternion((m32 - m23) * s, (m13 - m31) * s, (m21 - m12) * s, 0.25 / s)
	if m11 > m22 and m11 > m33:
		var s := 2.0 * sqrt(1.0 + m11 - m22 - m33)
		return Quaternion(0.25 * s, (m12 + m21) / s, (m13 + m31) / s, (m32 - m23) / s)
	if m22 > m33:
		var s := 2.0 * sqrt(1.0 + m22 - m11 - m33)
		return Quaternion((m12 + m21) / s, 0.25 * s, (m23 + m32) / s, (m13 - m31) / s)
	var s := 2.0 * sqrt(1.0 + m33 - m11 - m22)
	return Quaternion((m13 + m31) / s, (m23 + m32) / s, 0.25 * s, (m21 - m12) / s)

## a Transform3D's rotation as a quaternion even if its basis is a little off orthonormal
static func rot_of(b: Basis) -> Quaternion:
	return b.orthonormalized().get_rotation_quaternion()
