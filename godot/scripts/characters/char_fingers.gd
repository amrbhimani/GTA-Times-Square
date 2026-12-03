class_name CharFingers
extends RefCounted
## Finger poses of the lead's hands (src/characters/fingers.js fingerQuats): the local rotations of the fifteen finger
## bones of a hand (index mcp, pip, dip ... little finger, thumb 0, 1, 2) for each named pose.

const D := PI / 180.0
const FSPREAD := [7.0, 1.0, -4.0, -10.0]
const TDIR := [0.3, -0.5, 0.8]
const POSES := {
	"relaxed": {"f": [[14, 24, 12], [20, 30, 15], [26, 34, 17], [32, 38, 19]], "td": [0.42, -0.66, 0.62], "tc": [8, 14, 14], "sp": 0.8},
	"open": {"f": [[4, 8, 5], [3, 8, 5], [5, 9, 6], [9, 12, 8]], "td": [0.3, -0.5, 0.8], "tc": [2, 6, 6], "sp": 1.0},
	"grip": {"f": [[50, 50, 16], [80, 96, 34], [82, 98, 36], [84, 100, 40]], "td": [0.6, -0.76, 0.25], "tc": [4, 12, 10], "sp": 0.15},
	"fist": {"f": [[72, 88, 40], [74, 90, 42], [76, 92, 42], [78, 94, 44]], "td": [0.66, -0.6, 0.45], "tc": [20, 30, 30], "sp": 0.15},
	"support": {"f": [[46, 66, 28], [50, 70, 28], [54, 72, 30], [58, 76, 32]], "td": [0.5, -0.8, 0.33], "tc": [4, 8, 8], "sp": 0.15},
	"wheel": {"f": [[58, 70, 30], [62, 74, 32], [64, 76, 34], [66, 78, 36]], "td": [0.62, -0.7, 0.36], "tc": [10, 18, 16], "sp": 0.2},
}
static var _cache: Dictionary = {}

static func _tdir(td: Array) -> Vector3:
	return Vector3(td[0], td[1], td[2]).normalized()

static func _taxis(td: Array) -> Vector3:
	return _tdir(td).cross(Vector3(1, 0, 0)).normalized()

## s = +1 left hand, -1 right hand
static func finger_quats(pose: String, s: float) -> Array[Quaternion]:
	var key := pose + ("L" if s > 0.0 else "R")
	if _cache.has(key):
		return _cache[key]
	var P: Dictionary = POSES[pose]
	var out: Array[Quaternion] = []
	var Z := Vector3(0, 0, 1)
	var X := Vector3(1, 0, 0)
	for i in 4:
		var c: Array = P["f"][i]
		out.append(CharMath.axis_angle(Z, float(c[0]) * D) * CharMath.axis_angle(X, float(FSPREAD[i]) * D * (1.0 - float(P["sp"]))))
		out.append(CharMath.axis_angle(Z, float(c[1]) * D))
		out.append(CharMath.axis_angle(Z, float(c[2]) * D))
	var ta0 := _taxis(TDIR)
	var td0 := _tdir(TDIR)
	var ta1 := _taxis(P["td"])
	var td1 := _tdir(P["td"])
	var fb := CharMath.basis_quat(ta0, td0, ta0.cross(td0))
	var fp := CharMath.basis_quat(ta1, td1, ta1.cross(td1))
	var base := fp * CharMath.qinv(fb)
	var tc: Array = P["tc"]
	out.append(CharMath.axis_angle(ta1, float(tc[0]) * D) * base)
	out.append(CharMath.axis_angle(ta0, float(tc[1]) * D))
	out.append(CharMath.axis_angle(ta0, float(tc[2]) * D))
	if s > 0.0:
		for i in out.size():
			var o := out[i]
			out[i] = Quaternion(o.x, -o.y, -o.z, o.w)
	_cache[key] = out
	return out
