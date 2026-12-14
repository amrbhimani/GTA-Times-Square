class_name VehicleFx
extends Node3D
## The cars' shared effects: tyre smoke, exhaust vapour, damaged-engine smoke and skid marks. One node per scene tree (made by
## the first car that needs it, see VehicleFx.of()), so every car together costs three draw calls:
##   puffs   one MultiMesh of camera-facing, lit quads (smoke, vapour); a ring of MAX_PUFFS, each puff's position, size and
##           opacity stepped on the CPU every frame (cheap at this count, and nothing to set up per car)
##   marks   one MultiMesh of flat strips on the road, a ring of MAX_MARKS segments that fade after MARK_LIFE seconds
## CarModel.apply_state() feeds it (only for cars within FX_RANGE of the camera):
##   smoke(pos, vel, k)   tyre smoke, k 0..1        vapour(pos, vel, k)   exhaust      engine_smoke(pos, k)   damaged engine
##   mark(id, pos, width, k)   extend skid mark `id` (one per wheel) to `pos`; k = 0 ends it

## design choices: how many of each are alive at once, and how long a mark lies on the road
const MAX_PUFFS := 220
const MAX_MARKS := 1200
const MARK_LIFE := 45.0
const MARK_Y := 0.011            # above the road surface (the street mesh sits at y = 0 on a level road)
const MIN_SEG := 0.25            # a mark segment is laid every this many metres

static var _by_tree: Dictionary = {}     # SceneTree instance id -> VehicleFx

var _puff_mm: MultiMesh
var _mark_mm: MultiMesh
var _mark_mat: ShaderMaterial
var _puffs: Array = []           # [pos: Vector3, vel: Vector3, age, life, size0, size1, alpha, grey]
var _puff_next: int = 0
var _mark_next: int = 0
var _marks_open: Dictionary = {}     # id -> {pos: Vector3, t: last time}
var _time: float = 0.0
var light_level: float = 1.0     # 0 night .. 1 day: smoke takes most of its brightness from the light round it

static func of(n: Node) -> VehicleFx:
	if not n.is_inside_tree():
		return null
	var tree := n.get_tree()
	var key := tree.get_instance_id()
	var fx: VehicleFx = _by_tree.get(key)
	if fx != null and is_instance_valid(fx) and fx.is_inside_tree():
		return fx
	fx = VehicleFx.new()
	fx.name = "VehicleFx"
	var host: Node = tree.current_scene if tree.current_scene != null else tree.root
	host.add_child.call_deferred(fx)
	_by_tree[key] = fx
	return fx

func _ready() -> void:
	top_level = true
	_build_puffs()
	_build_marks()

func _build_puffs() -> void:
	_puff_mm = MultiMesh.new()
	_puff_mm.transform_format = MultiMesh.TRANSFORM_3D
	_puff_mm.use_colors = true
	var q := QuadMesh.new()
	q.size = Vector2(1, 1)
	_puff_mm.mesh = q
	_puff_mm.instance_count = MAX_PUFFS
	_puff_mm.visible_instance_count = 0
	var mi := MultiMeshInstance3D.new()
	mi.name = "puffs"
	mi.multimesh = _puff_mm
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	var m := ShaderMaterial.new()
	m.shader = load("res://shaders/custom/car_smoke.gdshader")
	mi.material_override = m
	mi.custom_aabb = AABB(Vector3(-1e5, -100, -1e5), Vector3(2e5, 400, 2e5))
	add_child(mi)
	_puffs.resize(MAX_PUFFS)
	for i in MAX_PUFFS:
		_puffs[i] = null

func _build_marks() -> void:
	_mark_mm = MultiMesh.new()
	_mark_mm.transform_format = MultiMesh.TRANSFORM_3D
	_mark_mm.use_colors = true
	_mark_mm.use_custom_data = true
	var p := PlaneMesh.new()
	p.size = Vector2(1, 1)          # x across the tyre, z along the mark; scaled per segment
	_mark_mm.mesh = p
	_mark_mm.instance_count = MAX_MARKS
	_mark_mm.visible_instance_count = 0
	var mi := MultiMeshInstance3D.new()
	mi.name = "marks"
	mi.multimesh = _mark_mm
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	_mark_mat = ShaderMaterial.new()
	_mark_mat.shader = load("res://shaders/custom/car_skid.gdshader")
	_mark_mat.set_shader_parameter("life", MARK_LIFE)
	mi.material_override = _mark_mat
	mi.custom_aabb = AABB(Vector3(-1e5, -100, -1e5), Vector3(2e5, 400, 2e5))
	add_child(mi)

# ---- emitters ------------------------------------------------------------------------------------------

func _puff(pos: Vector3, vel: Vector3, life: float, s0: float, s1: float, alpha: float, grey: float) -> void:
	_puffs[_puff_next] = [pos, vel, 0.0, life, s0, s1, alpha, grey]
	_puff_next = (_puff_next + 1) % MAX_PUFFS

## tyre smoke at a wheel's contact patch; vel = the car's velocity there (the smoke is left behind, then drifts)
func smoke(pos: Vector3, vel: Vector3, k: float) -> void:
	var r := Vector3(randf() - 0.5, randf() * 0.6, randf() - 0.5)
	_puff(pos + Vector3(0, 0.15, 0) + r * 0.3, vel * 0.25 + r * 0.9 + Vector3(0, 0.5, 0), 2.2 + randf() * 1.4, 0.5, 3.2 + 1.5 * k,
		0.38 * clampf(k, 0.0, 1.0), 0.82)

## A low, short-lived outward fan. Reuse the smoke MultiMesh so traffic adds no draw calls.
func spray(pos: Vector3, vel: Vector3, side: float, k: float) -> void:
	var outward := Vector3(vel.z, 0.0, -vel.x).normalized() * side
	var drift := vel * 0.14 + outward * (0.55 + k) + Vector3.UP * (0.32 + 0.56 * k)
	_puff(pos, drift, 0.28 + 0.26 * k, 0.15, 0.72 + 0.82 * k, 0.36 * k, 0.92)

## exhaust vapour at the tailpipe (k: 0 idle trickle .. 1 hard throttle / cold night)
func vapour(pos: Vector3, vel: Vector3, k: float) -> void:
	var r := Vector3(randf() - 0.5, randf() - 0.5, randf() - 0.5)
	_puff(pos + r * 0.03, vel * 0.6 + r * 0.25 + Vector3(0, 0.12, 0), 0.9 + randf() * 0.5, 0.08, 0.55 + 0.4 * k,
		0.12 + 0.18 * clampf(k, 0.0, 1.0), 0.9)

## dark smoke out of a badly damaged engine bay (k: 0..1 how bad)
func engine_smoke(pos: Vector3, vel: Vector3, k: float) -> void:
	var r := Vector3(randf() - 0.5, randf() * 0.3, randf() - 0.5)
	_puff(pos + r * 0.4, vel * 0.5 + r * 0.4 + Vector3(0, 1.1 + k, 0), 2.6 + randf(), 0.4, 2.2 + k * 1.5, 0.3 + 0.3 * k,
		lerpf(0.55, 0.12, k))

## extend skid mark `id` (a wheel) to `pos`; k = darkness 0..1, 0 lifts the tyre off
func mark(id: int, pos: Vector3, width: float, k: float) -> void:
	if k <= 0.02:
		_marks_open.erase(id)
		return
	var o: Dictionary = _marks_open.get(id, {})
	if o.is_empty():
		_marks_open[id] = {"pos": pos}
		return
	var a: Vector3 = o.pos
	var d := Vector3(pos.x - a.x, 0.0, pos.z - a.z)
	var l := d.length()
	if l < MIN_SEG:
		return
	if l > 4.0:          # a jump (teleport, respawn): start again
		_marks_open[id] = {"pos": pos}
		return
	var z := d / l
	var x := Vector3(z.z, 0.0, -z.x)
	var mid := (a + pos) * 0.5
	var b := Basis(x * width, Vector3.UP, z * (l + 0.04))
	_mark_mm.set_instance_transform(_mark_next, Transform3D(b, Vector3(mid.x, maxf(a.y, pos.y) + MARK_Y, mid.z)))
	_mark_mm.set_instance_color(_mark_next, Color(1, 1, 1, clampf(k, 0.0, 1.0)))
	_mark_mm.set_instance_custom_data(_mark_next, Color(_time, 0, 0, 0))
	_mark_next = (_mark_next + 1) % MAX_MARKS
	_mark_mm.visible_instance_count = maxi(_mark_mm.visible_instance_count, _mark_next if _mark_next > 0 else MAX_MARKS)
	o.pos = pos

# ---- per frame ------------------------------------------------------------------------------------------

func _process(dt: float) -> void:
	_time += dt
	_mark_mat.set_shader_parameter("now", _time)
	var n := 0
	for i in MAX_PUFFS:
		var p: Variant = _puffs[i]
		if p == null:
			continue
		var a: Array = p
		a[2] += dt
		var age: float = a[2]
		var life: float = a[3]
		if age >= life:
			_puffs[i] = null
			continue
		var v: Vector3 = a[1]
		v *= 1.0 - minf(1.0, dt * 1.6)                 # air drag
		v.y += dt * 0.35                               # warm smoke rises a little
		a[1] = v
		a[0] = (a[0] as Vector3) + v * dt
		var t := age / life
		var size: float = lerpf(a[4], a[5], 1.0 - (1.0 - t) * (1.0 - t))
		var alpha: float = float(a[6]) * smoothstep(0.0, 0.08, t) * (1.0 - t) * (1.0 - t)
		var g: float = a[7]
		_puff_mm.set_instance_transform(n, Transform3D(Basis().scaled(Vector3(size, size, size)), a[0]))
		_puff_mm.set_instance_color(n, Color(g, g, g, alpha))
		n += 1
	_puff_mm.visible_instance_count = n

## how many puffs are alive and mark segments laid (tests)
func counts() -> Dictionary:
	return {"puffs": _puff_mm.visible_instance_count if _puff_mm else 0, "marks": _mark_next}
