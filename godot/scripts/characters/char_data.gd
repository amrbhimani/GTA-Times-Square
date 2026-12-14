class_name CharData
extends RefCounted
## Loads godot/data/characters/{rig,mocap,index}.json once and exposes the procedural skeleton (CharRig, CharAnim), the
## motion-capture clips (CMU, decoded by the exporter; Locomotion's jump is checked against them) and the character
## specs. The first 22 bones of the rig are the mocap bones, in the same order.

const NB := 22                 # mocap bones
const NBONES := 52             # whole rig (fingers included)
const HIPS := 0
const SPINE1 := 1
const SPINE2 := 2
const SPINE3 := 3
const NECK := 4
const HEAD := 5
const CLAV_L := 6
const UPPERARM_L := 7
const FOREARM_L := 8
const HAND_L := 9
const THIGH_L := 10
const SHIN_L := 11
const FOOT_L := 12
const TOE_L := 13
const CLAV_R := 14
const UPPERARM_R := 15
const FOREARM_R := 16
const HAND_R := 17
const THIGH_R := 18
const SHIN_R := 19
const FOOT_R := 20
const TOE_R := 21
const FINGERS_L := 22          # fL00..fL32, tL0..tL2 (15 bones)
const FINGERS_R := 37

class Clip extends RefCounted:
	var name: String = ""
	var kind: String = ""
	var n: int = 0
	var dur: float = 0.0
	var q: PackedFloat32Array
	var p: PackedFloat32Array
	var c: PackedByteArray
	var speed: float = 0.0
	var stride: float = 0.0
	var r_strike: float = 0.0
	var root: PackedFloat32Array        # [x, z, yaw] per frame (moves and turns)
	var phase: PackedFloat32Array
	var speed_curve: PackedFloat32Array
	var turn: float = 0.0
	var loop: bool = false
	var has_root: bool = false
	var take: int = 0                   # jumps: the frame he leaves the ground at, the frame he lands at
	var land: int = 0
	var tuck: PackedFloat32Array        # jumps: per frame, how far his soles are above the root in the air (m)

class Pose extends RefCounted:
	var q: PackedFloat32Array = PackedFloat32Array()
	var p: PackedFloat32Array = PackedFloat32Array()
	var c: PackedFloat32Array = PackedFloat32Array()
	func _init() -> void:
		q.resize(CharData.NB * 4)
		p.resize(3)
		c.resize(2)
		for i in CharData.NB:
			q[i * 4 + 3] = 1.0
	func copy_from(o: Pose) -> void:
		q = o.q.duplicate()
		p = o.p.duplicate()
		c = o.c.duplicate()

static var loaded: bool = false
static var bone_names: PackedStringArray = PackedStringArray()
static var bone_parent: PackedInt32Array = PackedInt32Array()
static var bone_rest: PackedVector3Array = PackedVector3Array()      # local offset from the parent (the JS bone.position at rest)
static var bone_rest_global: PackedVector3Array = PackedVector3Array()
static var bone_len: PackedFloat32Array = PackedFloat32Array()       # |local offset|
static var chain: Array = []                  # per bone: PackedInt32Array root -> bone
static var clips: Dictionary = {}
static var loops: Array = []
static var index: Dictionary = {}
static var mocap_ready: bool = false

static func ensure() -> void:
	if loaded:
		return
	loaded = true
	var rig: Dictionary = _read_json("res://data/characters/rig.json")
	for b in rig.get("bones", []):
		bone_names.append(String(b["name"]))
		bone_parent.append(int(b["parentIndex"]))
		var l: Array = b["local"]
		bone_rest.append(Vector3(l[0], l[1], l[2]))
		var r: Array = b["rest"]
		bone_rest_global.append(Vector3(r[0], r[1], r[2]))
		bone_len.append(Vector3(l[0], l[1], l[2]).length())
	for i in bone_names.size():
		var ch := PackedInt32Array()
		var x := i
		while x >= 0:
			ch.append(x)
			x = bone_parent[x]
		ch.reverse()
		chain.append(ch)
	index = _read_json("res://data/characters/index.json")
	var mc: Dictionary = _read_json("res://data/characters/mocap.json")
	var cd: Dictionary = mc.get("clips", {})
	for name in cd:
		var c: Dictionary = cd[name]
		var o := Clip.new()
		o.name = name
		o.kind = c["kind"]
		o.n = int(c["frames"])
		o.dur = float(c["duration"])
		o.q = PackedFloat32Array(c["quats"])
		o.p = PackedFloat32Array(c["hipsPos"])
		o.c = PackedByteArray()
		o.c.resize(o.n)
		var cc: Array = c["contacts"]
		for i in o.n:
			o.c[i] = int(cc[i])
		o.speed = float(c.get("speed", 0.0))
		o.stride = float(c.get("stride", o.speed * o.dur))
		o.r_strike = float(c.get("rightStrikePhase", 0.0))
		o.loop = o.kind == "loop" or o.kind == "idle"
		if c.has("rootMotion"):
			o.has_root = true
			o.root = PackedFloat32Array(c["rootMotion"])
			o.phase = PackedFloat32Array(c.get("phase", []))
			o.speed_curve = PackedFloat32Array(c["speedCurve"])
			o.turn = float(c.get("turn", 0.0))
		if o.kind == "jump":
			o.take = int(c["take"])
			o.land = int(c["land"])
			o.tuck = PackedFloat32Array(c["tuck"])
		clips[name] = o
	var order := ["walk_slow", "walk", "jog", "run"]
	for k in order:
		if clips.has(k):
			loops.append(clips[k])
	loops.sort_custom(func(a: Clip, b: Clip) -> bool: return a.speed < b.speed)
	mocap_ready = loops.size() >= 3 and clips.has("idle")
	if mocap_ready:
		Locomotion.check()

## A clip's frames a second: the bake's loops, starts, stops and jumps are 60 (a loop's last frame wraps to its first, so
## its duration is frames / 60; the others' is (frames - 1) / 60), the authored idle and the legacy turns 30 (frames / 30).
static func clip_fps(c: Clip) -> float:
	var fa := c.n / c.dur
	var fb := (c.n - 1) / c.dur
	return roundf(fa if c.loop or absf(fa - roundf(fa)) < absf(fb - roundf(fb)) else fb)

static func _read_json(path: String) -> Dictionary:
	var f := FileAccess.open(path, FileAccess.READ)
	if f == null:
		push_error("CharData: cannot open " + path)
		return {}
	var d: Variant = JSON.parse_string(f.get_as_text())
	return d if d is Dictionary else {}

static func bone_index(name: String) -> int:
	ensure()
	return bone_names.find(name)

static func finger_bone(side: String, i: int, k: int) -> int:
	return (FINGERS_L if side == "L" else FINGERS_R) + (12 + k if i == 4 else i * 3 + k)

# ---- mocap sampling (src/characters/mocap/index.js) --------------------------------------------------------

## pose of a clip at frame x (fractional; loops wrap), contacts as 0..1
static func sample(clip: Clip, x: float, out: Pose) -> Pose:
	var n := clip.n
	if clip.loop:
		x = fposmod(x, float(n))
	else:
		x = clampf(x, 0.0, float(n - 1))
	var i0 := int(floorf(x))
	var i1 := (i0 + 1) % n if clip.loop else mini(n - 1, i0 + 1)
	var t := x - i0
	var q := clip.q
	var oq := out.q
	var a := i0 * NB * 4
	var c := i1 * NB * 4
	for b in NB:
		var ao := a + b * 4
		var co := c + b * 4
		var x1 := q[co]
		var y1 := q[co + 1]
		var z1 := q[co + 2]
		var w1 := q[co + 3]
		var ax := q[ao]
		var ay := q[ao + 1]
		var az := q[ao + 2]
		var aw := q[ao + 3]
		if ax * x1 + ay * y1 + az * z1 + aw * w1 < 0.0:
			x1 = -x1
			y1 = -y1
			z1 = -z1
			w1 = -w1
		var X := ax + (x1 - ax) * t
		var Y := ay + (y1 - ay) * t
		var Z := az + (z1 - az) * t
		var W := aw + (w1 - aw) * t
		var l := 1.0 / sqrt(X * X + Y * Y + Z * Z + W * W)
		var oo := b * 4
		oq[oo] = X * l
		oq[oo + 1] = Y * l
		oq[oo + 2] = Z * l
		oq[oo + 3] = W * l
	var P := clip.p
	for k in 3:
		out.p[k] = P[i0 * 3 + k] + (P[i1 * 3 + k] - P[i0 * 3 + k]) * t
	var ca: int = clip.c[i0]
	var cb: int = clip.c[i1]
	out.c[0] = (ca & 1) * (1.0 - t) + (cb & 1) * t
	out.c[1] = ((ca >> 1) & 1) * (1.0 - t) + ((cb >> 1) & 1) * t
	return out

## root motion of a travelling clip at frame x: [x, z, yaw] relative to its first frame
static func root_at(clip: Clip, x: float) -> Vector3:
	var n := clip.n
	x = clampf(x, 0.0, float(n - 1))
	var i0 := int(floorf(x))
	var i1 := mini(n - 1, i0 + 1)
	var t := x - i0
	var r := clip.root
	return Vector3(r[i0 * 3] + (r[i1 * 3] - r[i0 * 3]) * t, r[i0 * 3 + 1] + (r[i1 * 3 + 1] - r[i0 * 3 + 1]) * t, r[i0 * 3 + 2] + (r[i1 * 3 + 2] - r[i0 * 3 + 2]) * t)

static func curve_at(arr: PackedFloat32Array, x: float) -> float:
	var n := arr.size()
	x = clampf(x, 0.0, float(n - 1))
	var i := int(floorf(x))
	var j := mini(n - 1, i + 1)
	return arr[i] + (arr[j] - arr[i]) * (x - i)

## out = a blended toward b by w (nlerp per bone, shortest way round)
static func blend(a: Pose, b: Pose, w: float, out: Pose) -> Pose:
	if w <= 0.0:
		if out != a:
			out.copy_from(a)
		return out
	if w >= 1.0:
		if out != b:
			out.copy_from(b)
		return out
	var A := a.q
	var B := b.q
	var O := out.q
	var u := 1.0 - w
	for i in range(0, NB * 4, 4):
		var s := -w if (A[i] * B[i] + A[i + 1] * B[i + 1] + A[i + 2] * B[i + 2] + A[i + 3] * B[i + 3]) < 0.0 else w
		var X := A[i] * u + B[i] * s
		var Y := A[i + 1] * u + B[i + 1] * s
		var Z := A[i + 2] * u + B[i + 2] * s
		var W := A[i + 3] * u + B[i + 3] * s
		var l := 1.0 / sqrt(X * X + Y * Y + Z * Z + W * W)
		O[i] = X * l
		O[i + 1] = Y * l
		O[i + 2] = Z * l
		O[i + 3] = W * l
	for k in 3:
		out.p[k] = a.p[k] + (b.p[k] - a.p[k]) * w
	for k in 2:
		out.c[k] = a.c[k] + (b.c[k] - a.c[k]) * w
	return out
