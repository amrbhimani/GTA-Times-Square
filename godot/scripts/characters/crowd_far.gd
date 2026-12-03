class_name CrowdFar
extends Node3D
## The far crowd (port of src/characters/crowd.js). Beyond about 45 m a pedestrian is not a skinned character: it is one
## instance of a MultiMesh showing one of ten baked poses of that variant: eight frames of the walk cycle, standing, sitting.
## Each variant is baked once: the skinned mesh is posed on the CPU by the real procedural animation (CharAnim), then simplified
## by vertex clustering (cells finer across than up, and never across bones, so limbs keep their thickness) to a few hundred
## triangles. Every pose of a variant shares one clustered mesh; the pose is a row of a float texture the vertex shader reads
## (texel (vertex id, pose)), picked per instance by INSTANCE_CUSTOM.x. No skeleton, no per-frame animation code for these
## people; one draw call per variant, no shadows.
##   crowd.begin_frame(); crowd.place(variant, pos, heading, scale_xz, scale_y, frame); crowd.end_frame()
##   crowd.frames_ready(variant) -> bool (false: queued for baking, one variant per update() call)

const WALK_FRAMES := 8
const FRAME_STAND := WALK_FRAMES
const FRAME_SIT := WALK_FRAMES + 1
const NPOSE := WALK_FRAMES + 2
const CELL_XZ := 0.075
const CELL_Y := 0.165
const SHADER := preload("res://shaders/characters/ch_far_crowd.gdshader")

class Batch extends RefCounted:
	var variant: int = 0
	var inst: MultiMeshInstance3D
	var mm: MultiMesh
	var mat: ShaderMaterial
	var cap: int = 0
	var count: int = 0
	var buf: PackedFloat32Array = PackedFloat32Array()
	var tris: int = 0
	var verts: int = 0
	var lo: Vector3 = Vector3(1e9, 1e9, 1e9)
	var hi: Vector3 = Vector3(-1e9, -1e9, -1e9)

var batches: Dictionary = {}          # variant -> Batch
var _queue: Array[int] = []
var _queued: Dictionary = {}
var capacity_hint: int = 64
var bake_ms: float = 0.0
var baked: int = 0

func frames_ready(v: int) -> bool:
	if batches.has(v):
		return true
	if not _queued.has(v):
		_queued[v] = true
		_queue.append(v)
	return false

## bake one queued variant (call once per frame)
func update() -> void:
	if _queue.is_empty():
		return
	var v: int = _queue.pop_front()
	var t0 := Time.get_ticks_usec()
	_bake(v)
	bake_ms += (Time.get_ticks_usec() - t0) / 1000.0
	baked += 1

func bake_all(variants: Array) -> void:
	for v in variants:
		if not batches.has(v):
			_bake(v)

func begin_frame() -> void:
	for k in batches:
		var b: Batch = batches[k]
		b.count = 0
		b.lo = Vector3(1e9, 1e9, 1e9)
		b.hi = Vector3(-1e9, -1e9, -1e9)

func place(v: int, pos: Vector3, heading: float, sxz: float, sy: float, frame: int) -> void:
	var b: Batch = batches.get(v, null)
	if b == null:
		return
	if b.count >= b.cap:
		_grow(b)
	var o := b.count * 16
	var sn := sin(heading)
	var cs := cos(heading)
	var buf := b.buf
	# Godot's 3D multimesh row layout: x.x y.x z.x o.x | x.y y.y z.y o.y | x.z y.z z.z o.z | custom (4)
	buf[o] = cs * sxz
	buf[o + 1] = 0.0
	buf[o + 2] = sn * sxz
	buf[o + 3] = pos.x
	buf[o + 4] = 0.0
	buf[o + 5] = sy
	buf[o + 6] = 0.0
	buf[o + 7] = pos.y
	buf[o + 8] = -sn * sxz
	buf[o + 9] = 0.0
	buf[o + 10] = cs * sxz
	buf[o + 11] = pos.z
	buf[o + 12] = float(frame)
	b.buf = buf
	b.count += 1
	if pos.x < b.lo.x:
		b.lo.x = pos.x
	if pos.x > b.hi.x:
		b.hi.x = pos.x
	if pos.z < b.lo.z:
		b.lo.z = pos.z
	if pos.z > b.hi.z:
		b.hi.z = pos.z
	if pos.y < b.lo.y:
		b.lo.y = pos.y
	if pos.y > b.hi.y:
		b.hi.y = pos.y

func end_frame() -> void:
	for k in batches:
		var b: Batch = batches[k]
		b.mm.visible_instance_count = b.count
		if b.count > 0:
			b.mm.buffer = b.buf
			b.inst.visible = true
			b.mm.custom_aabb = AABB(b.lo - Vector3(2, 0.5, 2), (b.hi - b.lo) + Vector3(4, 3.5, 4))
		else:
			b.inst.visible = false

func _grow(b: Batch) -> void:
	b.cap = maxi(b.cap * 2, 16)
	b.buf.resize(b.cap * 16)
	b.mm.instance_count = b.cap
	b.mm.visible_instance_count = 0

func stats() -> Dictionary:
	var inst := 0
	var tris := 0
	for k in batches:
		inst += (batches[k] as Batch).count
		tris += (batches[k] as Batch).count * (batches[k] as Batch).tris
	return {"variants": batches.size(), "instances": inst, "tris": tris, "bake_ms": bake_ms}

# ---- baking --------------------------------------------------------------------------------------------------
static func _globals(rig: CharRig) -> Array[Transform3D]:
	var g: Array[Transform3D] = []
	g.resize(CharData.NBONES)
	for i in CharData.NBONES:
		var local := Transform3D(Basis(rig.q[i]), rig.pos[i])
		var p := CharData.bone_parent[i]
		g[i] = local if p < 0 else g[p] * local
	return g

func _bake(v: int) -> void:
	_queued.erase(v)
	if batches.has(v):
		return
	var mq := GameCharacter.new("ped", v, {"seed": v * 1.618})
	var mi: MeshInstance3D = mq.meshes[0] if not mq.meshes.is_empty() else null
	if mi == null or mi.mesh == null or mi.skin == null:
		push_warning("CrowdFar: no skinned mesh for variant %d" % v)
		mq.free()
		return
	var arrays := (mi.mesh as ArrayMesh).surface_get_arrays(0) if mi.mesh is ArrayMesh else mi.mesh.surface_get_arrays(0)
	var P: PackedVector3Array = arrays[Mesh.ARRAY_VERTEX]
	var UV: PackedVector2Array = arrays[Mesh.ARRAY_TEX_UV]
	var BONES: PackedInt32Array = arrays[Mesh.ARRAY_BONES]
	var WEIGHTS: PackedFloat32Array = arrays[Mesh.ARRAY_WEIGHTS]
	var IDX: PackedInt32Array = arrays[Mesh.ARRAY_INDEX]
	var nv := P.size()
	var per := BONES.size() / maxi(nv, 1)
	var skin := mi.skin
	var nb := skin.get_bind_count()
	var bind_map := PackedInt32Array()
	var bind_pose: Array[Transform3D] = []
	for i in nb:
		bind_map.append(CharData.bone_index(String(skin.get_bind_name(i))))
		bind_pose.append(skin.get_bind_pose(i))
	var atlas_img: Image = null
	var m0 := mi.mesh.surface_get_material(0)
	if m0 is BaseMaterial3D and (m0 as BaseMaterial3D).albedo_texture != null:
		atlas_img = (m0 as BaseMaterial3D).albedo_texture.get_image()
		if atlas_img != null and atlas_img.is_compressed():
			atlas_img.decompress()
	# poses: the mannequin is animated into each of the ten
	var poses: Array[Array] = []
	# stand
	var s := mq.anim
	s.speed = 0.0
	for i in 4:
		CharAnim.animate(mq, 0.4)
	poses.append(_snapshot(mq))   # index 0 = stand (moved to FRAME_STAND below)
	mq.pose = "sit"
	for i in 3:
		CharAnim.animate(mq, 0.4)
	poses.append(_snapshot(mq))   # index 1 = sit
	mq.pose = ""
	s.speed = 1.35
	for i in 6:
		CharAnim.animate(mq, 0.25)
	var walk: Array[Array] = []
	for f in WALK_FRAMES:
		s.phase = float(f) / WALK_FRAMES
		CharAnim.animate(mq, 0.002)
		walk.append(_snapshot(mq))
	var ordered: Array[Array] = []
	ordered.append_array(walk)
	ordered.append(poses[0])
	ordered.append(poses[1])
	# cluster in the stand pose
	var stand_g := _globals_of(ordered[FRAME_STAND])
	var cell_of: Dictionary = {}
	var cluster_of := PackedInt32Array()
	cluster_of.resize(nv)
	var reps := PackedInt32Array()
	var col_acc := PackedColorArray()
	var col_n := PackedInt32Array()
	var stand_pos := PackedVector3Array()
	for i in nv:
		var p := _skin_vertex(P[i], BONES, WEIGHTS, per, i, bind_map, bind_pose, stand_g)
		# the bone that moves it most is part of the key: an arm hanging beside a thigh stays two clusters
		var best_b := 0
		var best_w := -1.0
		for k in per:
			if WEIGHTS[i * per + k] > best_w:
				best_w = WEIGHTS[i * per + k]
				best_b = BONES[i * per + k]
		var key := (((int(floorf(p.x / CELL_XZ)) + 512) * 1024 + int(floorf(p.y / CELL_Y)) + 64) * 1024 + int(floorf(p.z / CELL_XZ)) + 512) * 64 + best_b
		var c: int = cell_of.get(key, -1)
		if c < 0:
			c = reps.size()
			cell_of[key] = c
			reps.append(i)
			col_acc.append(Color(0, 0, 0, 0))
			col_n.append(0)
			stand_pos.append(Vector3.ZERO)
		cluster_of[i] = c
		var col := Color(0.5, 0.5, 0.5)
		if atlas_img != null and i < UV.size():
			var u := UV[i]
			col = atlas_img.get_pixel(clampi(int(u.x * atlas_img.get_width()), 0, atlas_img.get_width() - 1), clampi(int(u.y * atlas_img.get_height()), 0, atlas_img.get_height() - 1))
		var acc := col_acc[c]
		col_acc[c] = Color(acc.r + col.r, acc.g + col.g, acc.b + col.b, 1.0)
		col_n[c] += 1
		stand_pos[c] += p
	var ncl := reps.size()
	var colors := PackedColorArray()
	var base_pos := PackedVector3Array()
	colors.resize(ncl)
	base_pos.resize(ncl)
	for c in ncl:
		var a := col_acc[c]
		var k := 1.0 / col_n[c]
		colors[c] = Color(a.r * k, a.g * k, a.b * k, 1.0).srgb_to_linear()
		base_pos[c] = stand_pos[c] * k
	# triangles between clusters, once each
	var seen: Dictionary = {}
	var tri := PackedInt32Array()
	var t := 0
	while t < IDX.size():
		var a := cluster_of[IDX[t]]
		var b := cluster_of[IDX[t + 1]]
		var c := cluster_of[IDX[t + 2]]
		t += 3
		if a == b or b == c or a == c:
			continue
		var lo := mini(a, mini(b, c))
		var hi := maxi(a, maxi(b, c))
		var key := (lo * 8192 + (a + b + c - lo - hi)) * 8192 + hi
		if seen.has(key):
			continue
		seen[key] = true
		tri.append(a)
		tri.append(b)
		tri.append(c)
	# the pose table: texel (cluster, pose) = the representative vertex skinned in that pose, nudged to the cluster's centre
	var img := Image.create(ncl, NPOSE, false, Image.FORMAT_RGBAF)
	for pi in NPOSE:
		var g := _globals_of(ordered[pi])
		for c in ncl:
			var rv := reps[c]
			var p := _skin_vertex(P[rv], BONES, WEIGHTS, per, rv, bind_map, bind_pose, g)
			var rest_p := _skin_vertex(P[rv], BONES, WEIGHTS, per, rv, bind_map, bind_pose, stand_g)
			# keep the cluster's mean offset from its representative (so a cluster is centred, not hanging off one vertex)
			var off := (base_pos[c] - rest_p)
			p += _rotate_offset(off, g, BONES, WEIGHTS, per, rv, bind_map, stand_g)
			img.set_pixel(c, pi, Color(p.x, p.y, p.z, 1.0))
	var tex := ImageTexture.create_from_image(img)
	# the shared mesh: colours per cluster, positions of the stand pose (the real ones come from the texture)
	var marr: Array = []
	marr.resize(Mesh.ARRAY_MAX)
	marr[Mesh.ARRAY_VERTEX] = base_pos
	marr[Mesh.ARRAY_COLOR] = colors
	marr[Mesh.ARRAY_INDEX] = tri
	var am := ArrayMesh.new()
	am.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, marr)
	am.custom_aabb = AABB(Vector3(-1.2, -0.1, -1.2), Vector3(2.4, 2.4, 2.4))
	var b := Batch.new()
	b.variant = v
	b.tris = tri.size() / 3
	b.verts = ncl
	b.mm = MultiMesh.new()
	b.mm.transform_format = MultiMesh.TRANSFORM_3D
	b.mm.use_custom_data = true
	b.mm.mesh = am
	b.cap = capacity_hint
	b.buf.resize(b.cap * 16)
	b.mm.instance_count = b.cap
	b.mm.visible_instance_count = 0
	b.mat = ShaderMaterial.new()
	b.mat.shader = SHADER
	b.mat.set_shader_parameter("poses", tex)
	b.mat.set_shader_parameter("ch_fill", GameCharacter._fill_now)
	GameCharacter._fill_mats.append(b.mat)
	b.inst = MultiMeshInstance3D.new()
	b.inst.name = "Crowd%d" % v
	b.inst.multimesh = b.mm
	b.inst.material_override = b.mat
	b.inst.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	b.inst.extra_cull_margin = 4.0
	add_child(b.inst)
	batches[v] = b
	mq.free()

# the pose (rotations + hips position) of the mannequin right now
static func _snapshot(ch: GameCharacter) -> Array:
	var q: Array[Quaternion] = []
	q.assign(ch.rig.q)
	return [q, ch.rig.pos.duplicate()]

static func _globals_of(snap: Array) -> Array[Transform3D]:
	var q: Array = snap[0]
	var pos: PackedVector3Array = snap[1]
	var g: Array[Transform3D] = []
	g.resize(CharData.NBONES)
	for i in CharData.NBONES:
		var local := Transform3D(Basis(q[i]), pos[i])
		var p := CharData.bone_parent[i]
		g[i] = local if p < 0 else g[p] * local
	return g

static func _skin_vertex(v: Vector3, bones: PackedInt32Array, weights: PackedFloat32Array, per: int, i: int, bind_map: PackedInt32Array, bind_pose: Array[Transform3D], g: Array[Transform3D]) -> Vector3:
	var out := Vector3.ZERO
	var wsum := 0.0
	for k in per:
		var w := weights[i * per + k]
		if w <= 0.0:
			continue
		var bi := bones[i * per + k]
		var ri := bind_map[bi]
		if ri < 0:
			continue
		out += (g[ri] * (bind_pose[bi] * v)) * w
		wsum += w
	if wsum > 0.0 and absf(wsum - 1.0) > 0.001:
		out /= wsum
	return out

# an offset from the representative vertex, carried with the vertex's dominant bone from the stand pose into this pose
static func _rotate_offset(off: Vector3, g: Array[Transform3D], bones: PackedInt32Array, weights: PackedFloat32Array, per: int, rv: int, bind_map: PackedInt32Array, stand_g: Array[Transform3D]) -> Vector3:
	var best_b := 0
	var best_w := -1.0
	for k in per:
		if weights[rv * per + k] > best_w:
			best_w = weights[rv * per + k]
			best_b = bones[rv * per + k]
	var ri := bind_map[best_b]
	if ri < 0:
		return off
	return g[ri].basis * (stand_g[ri].basis.inverse() * off)
