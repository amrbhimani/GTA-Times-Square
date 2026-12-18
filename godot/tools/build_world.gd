extends SceneTree
## Builds the Godot world from the exporter's output (res://data/manifest.json + world/*.bin + lights.json).
##
##   godot --headless --path godot --script res://tools/build_world.gd [-- --cell ts --limit 20]
##   pnpm godot:build
##
## Writes res://data/built/:
##   meshes/<chunk>.res        ArrayMesh (one surface, no material; materials are assigned at load by WorldMaterials)
##   mm/<chunk>.res            MultiMesh of an instanced chunk;  inst/<chunk>.res = RGBA32F ImageTexture of the spill-over instance data
##   cell_<id>.tscn            streamable detail and local lights
##   base_<id>.tscn            ground, distant facades, always-visible objects, signal lamps and halos
##
## Conventions (also in PORT.md "Custom attribute mapping"):
##  - positions / normals are copied as is (the export is world space, same axes as Godot); triangle winding is reversed
##    (three.js front faces are counter-clockwise, Godot's are clockwise)
##  - UV  = uv with v flipped (1 - v), so an image loaded top-down reads right. UV2 = uv1 (flipped too)
##  - COLOR = the `color` attribute, LINEAR (no sRGB conversion); materials must read it as linear (vertex_color_is_srgb = false)
##  - ARRAY_CUSTOM0..3 (RGBA_FLOAT): the other attributes, see CUSTOM_LAYOUTS below
##  - polygonOffset decals on non-rf materials: the vertices are pushed out along their normal instead

const DATA := "res://data/"
const OUT := "res://data/built/"
const CELL_ROOT := "res://scripts/world/cell_root.gd"
const STD_ATTRS := ["position", "normal", "uv", "uv1", "color", "tangent"]

## Per custom-shader id: how extra per-vertex attributes are packed (PORT.md "Custom attribute mapping", written by the shader agent).
## slot -> [pieces]; a piece is [attribute, first component, component count]; "one3" = set w to 1 after 3 components.
## Slots: custom0..custom3 (RGBA_FLOAT), uv (replaces UV, NOT flipped), uv2, and "drop_color" (the COLOR array is not written).
## Shaders not listed: every non-standard attribute alphabetically into custom0.., UV flipped when no custom shader is involved.
static func _layout_for(sid: String) -> Dictionary:
	if sid.begins_with("billboard_veil"):
		return {"uv": [["aP", 0, 2]],
			"custom0": [["aHalf", 0, 3], ["aAnim", 0, 1]], "custom1": [["aM0", 0, 3], ["aAnim", 1, 1]],
			"custom2": [["aM1", 0, 3], ["aAnim", 2, 1]], "custom3": [["aM2", 0, 3], ["aAnim", 3, 1]]}
	match sid:
		"bld_sign", "bld_interior":
			return {"custom0": [["color", 0, 3]], "one3": true, "drop_color": true}
		"billboard_screens":
			return {"uv2": [["color", 0, 1]], "custom0": [["aCell", 0, 4]], "custom1": [["aAnim", 0, 4]],
				"custom2": [["aFx", 0, 4]], "custom3": [["aLed", 0, 4]], "drop_color": true}
	return {}

## Instanced chunks: per-instance mapping. Default: instanceColor -> COLOR (rgb, 1).
##  - cars (aColor/aFlake/aPlate): COLOR = (aColor.rgb, aFlake), INSTANCE_CUSTOM = (aPlate.x, aPlate.y, 0, 0)
##  - backdrop_facade / tower_facade: no MultiMesh colour/custom; a 2048-wide RGBAF data texture (texel INSTANCE_ID*4+k,
##    k = iCol iPar iExt iMov) saved to inst/<chunk>.res and bound as `idata` (CustomMaterials.with_instance_data)

var _manifest: Dictionary
var _materials: Dictionary
var _cells: Array
var _opts: Dictionary = {}
var _failed := false
var _stats := {"chunks": 0, "tris": 0, "verts": 0, "lights": 0, "halos": 0, "mm": 0}

func _initialize() -> void:
	var t0 := Time.get_ticks_msec()
	_opts = _parse_args(OS.get_cmdline_user_args())
	_manifest = _read_json(DATA + "manifest.json")
	_materials = _read_json(DATA + "materials.json")
	if _manifest.is_empty() or _materials.is_empty():
		push_error("[build] missing manifest.json / materials.json (run pnpm godot:export)")
		quit(1)
		return
	_cells = _manifest["cells"]
	for d in ["", "meshes/", "mm/", "inst/"]:
		DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(OUT + d))
	var only: String = String(_opts.get("cell", ""))
	var lights: Array = _read_array(DATA + "lights.json")
	var by_cell: Array = []
	for c in _cells:
		by_cell.append([])
	for ch in _manifest["chunks"]:
		by_cell[int(ch["cell"])].append(ch)
	var lights_by_cell: Array = []
	for c in _cells:
		lights_by_cell.append([])
	for l in lights:
		lights_by_cell[_cell_at(l["pos"][0], l["pos"][2])].append(l)
	var limit: int = int(_opts.get("limit", 1 << 30))
	var done := 0
	for c in _cells:
		var i: int = int(c["i"])
		if only != "" and only != c["id"]:
			continue
		_build_cell(c, by_cell[i], lights_by_cell[i], limit)
		done += 1
	print("[build] cells=%d chunks=%d tris=%d verts=%d multimesh=%d lights=%d halos=%d in %.1fs" % [
		done, _stats.chunks, _stats.tris, _stats.verts, _stats.mm, _stats.lights, _stats.halos, (Time.get_ticks_msec() - t0) / 1000.0])
	quit(1 if _failed else 0)

# ---------------------------------------------------------------------------------------------------------
func _build_cell(cell: Dictionary, chunks: Array, lights: Array, limit: int) -> void:
	var t0 := Time.get_ticks_msec()
	var base := _root(cell, "Base_")
	var detail := _root(cell, "Cell_")
	var n := 0
	for ch in chunks:
		if n >= limit:
			break
		var node := _build_chunk(ch, cell)
		if node == null:
			push_error("[build] cannot build " + String(ch["id"]))
			_failed = true
			return
		var root := detail if ch["lod"] == "detail" else base
		root.add_child(node)
		node.owner = root
		n += 1
	# SignalLamps owns references to lens meshes and glows. Keep them together for
	# the lifetime of the world. Halo cards are visible well beyond light fade-out.
	_build_lights(base, cell, lights, true)
	_build_lights(detail, cell, lights, false)
	_save_cell(base, OUT + "base_%s.tscn" % cell["id"])
	_save_cell(detail, OUT + "cell_%s.tscn" % cell["id"])
	print("[build] cell %s: %d chunks, %d lights in %.1fs" % [cell["id"], n, lights.size(), (Time.get_ticks_msec() - t0) / 1000.0])

func _root(cell: Dictionary, prefix: String) -> Node3D:
	var root := Node3D.new()
	root.name = prefix + String(cell["id"])
	root.set_script(load(CELL_ROOT))
	root.set_meta("cell", cell)
	return root

func _save_cell(root: Node3D, path: String) -> void:
	var packed := PackedScene.new()
	var err := packed.pack(root)
	if err == OK:
		err = ResourceSaver.save(packed, path)
	root.free()
	if err != OK:
		push_error("[build] failed to save " + path)
		_failed = true

func _cell_at(x: float, z: float) -> int:
	var best := 0
	var bd := INF
	for c in _cells:
		if x >= c["minX"] and x < c["maxX"] and z >= c["minZ"] and z < c["maxZ"]:
			return int(c["i"])
		var d: float = maxf(maxf(c["minX"] - x, x - c["maxX"]), 0.0) + maxf(maxf(c["minZ"] - z, z - c["maxZ"]), 0.0)
		if d < bd:
			bd = d
			best = int(c["i"])
	return best

# ---------------------------------------------------------------------------------------------------------
# chunks
# ---------------------------------------------------------------------------------------------------------
func _build_chunk(ch: Dictionary, cell: Dictionary) -> Node3D:
	var bytes := FileAccess.get_file_as_bytes(DATA + String(ch["file"]))
	if bytes.is_empty():
		push_error("[build] cannot read " + String(ch["file"]))
		return null
	var mat_id: String = ch["material"]
	var desc: Dictionary = _materials.get(mat_id, {})
	var shader_id: String = String(desc.get("shader", "")) if String(desc.get("family", "")) != "rf" else ""
	var vcount: int = int(ch["vertexCount"])
	var attrs := {}
	for a in ch["attributes"]:
		attrs[a["name"]] = a
	var arrays := []
	arrays.resize(Mesh.ARRAY_MAX)
	var pos := _vec3(bytes, attrs["position"], vcount)
	var nor := PackedVector3Array()
	if attrs.has("normal"):
		nor = _vec3(bytes, attrs["normal"], vcount)
	# decals laid on a surface (polygonOffset on a non-rf material): push out along the normal
	var po: Variant = desc.get("polygonOffset", null)
	if po != null and String(desc.get("family", "")) != "rf" and nor.size() == pos.size():
		var k: float = 0.003 * absf(float(po[0]))
		for i in pos.size():
			pos[i] += nor[i] * k
	arrays[Mesh.ARRAY_VERTEX] = pos
	if nor.size() > 0:
		arrays[Mesh.ARRAY_NORMAL] = nor
	var is_custom := desc.has("shader") and String(desc.get("family", "")) != "rf"
	var layout := _layout_for(shader_id)
	# UV: custom shaders get the exported three.js uv (v up) and flip inside; everything else is flipped here
	if attrs.has("uv"):
		arrays[Mesh.ARRAY_TEX_UV] = _uv(bytes, attrs["uv"], vcount, not is_custom)
	if attrs.has("uv1"):
		arrays[Mesh.ARRAY_TEX_UV2] = _uv(bytes, attrs["uv1"], vcount, not is_custom)
	var fmt_flags := 0
	var allf: Dictionary = {}
	for name in attrs:
		if name != "position" and name != "normal" and name != "uv" and name != "uv1" and name != "tangent":
			allf[name] = _floats(bytes, attrs[name], vcount)
	var color: PackedColorArray = PackedColorArray()
	var custom: Dictionary = {}
	if layout.is_empty():
		var raw := allf.duplicate()
		raw.erase("color")
		custom = _pack_alpha(raw, attrs, vcount)
		if attrs.has("color"):
			color = _colors(bytes, attrs["color"], vcount)
	else:
		for s in 4:
			var k := "custom%d" % s
			if layout.has(k):
				custom[k] = _gather(allf, layout[k], vcount, 3 if layout.get("one3", false) else 0)
		if layout.has("uv"):
			var g := _gather(allf, layout["uv"], vcount, 0)
			var uvs := PackedVector2Array()
			uvs.resize(vcount)
			for i in vcount:
				uvs[i] = Vector2(g[i * 4], g[i * 4 + 1])
			arrays[Mesh.ARRAY_TEX_UV] = uvs
		if layout.has("uv2"):
			var g2 := _gather(allf, layout["uv2"], vcount, 0)
			var uvs2 := PackedVector2Array()
			uvs2.resize(vcount)
			for i in vcount:
				uvs2[i] = Vector2(g2[i * 4], g2[i * 4 + 1])
			arrays[Mesh.ARRAY_TEX_UV2] = uvs2
		if attrs.has("color") and not layout.get("drop_color", false):
			color = _colors(bytes, attrs["color"], vcount)
	if color.size() > 0:
		arrays[Mesh.ARRAY_COLOR] = color
	for s in 4:
		var k := "custom%d" % s
		if custom.has(k):
			arrays[Mesh.ARRAY_CUSTOM0 + s] = custom[k]
			fmt_flags |= (Mesh.ARRAY_CUSTOM_RGBA_FLOAT << (Mesh.ARRAY_FORMAT_CUSTOM0_SHIFT + s * Mesh.ARRAY_FORMAT_CUSTOM_BITS))
	var idx := _indices(bytes, ch["index"], int(ch["indexCount"]))
	arrays[Mesh.ARRAY_INDEX] = idx
	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arrays, [], {}, fmt_flags)
	var bb: Array = ch["bbox"]
	var path := OUT + "meshes/%s.res" % ch["id"]
	mesh.resource_name = ch["id"]
	ResourceSaver.save(mesh, path, ResourceSaver.FLAG_COMPRESS)
	mesh.take_over_path(path)
	_stats.chunks += 1
	_stats.verts += vcount
	var tris := int(ch["indexCount"]) / 3

	var inst: Variant = ch.get("instances", null)
	var node: Node3D
	if inst == null:
		var mi := MeshInstance3D.new()
		mi.mesh = mesh
		mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON if ch.get("castShadow", true) else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		mi.custom_aabb = AABB()
		node = mi
		_stats.tris += tris
	else:
		var mmi := MultiMeshInstance3D.new()
		var mm := _build_multimesh(ch, inst as Dictionary, mesh, bytes, shader_id)
		mmi.multimesh = mm
		mmi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON if ch.get("castShadow", true) else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		if mm.has_meta("inst_tex"):
			mmi.set_meta("inst_tex", mm.get_meta("inst_tex"))
		node = mmi
		_stats.mm += 1
		_stats.tris += tris * int(inst["count"])
	node.name = String(ch["id"])
	node.set_meta("mat", mat_id)
	node.set_meta("ro", int(ch.get("renderOrder", 0)))
	node.set_meta("lod", String(ch["lod"]))
	var rng: float = float(cell["range"])
	if ch.has("range") and ch["range"] != null:
		rng = minf(float(ch["range"]), rng)
	node.set_meta("range", rng)
	node.set_meta("group", String(ch["group"]))
	if shader_id != "":
		node.set_meta("shader", shader_id)
	return node

func _build_multimesh(ch: Dictionary, inst: Dictionary, mesh: Mesh, bytes: PackedByteArray, shader_id: String) -> MultiMesh:
	var count: int = int(inst["count"])
	var mats := bytes.slice(int(inst["matrixOffset"]), int(inst["matrixOffset"]) + count * 64).to_float32_array()
	var iattrs := {}
	for a in inst["attributes"]:
		iattrs[a["name"]] = _floats(bytes, a, count)
	var use_color := false
	var use_custom := false
	var col_pieces: Array = []
	var cus_pieces: Array = []
	var facade: bool = shader_id == "backdrop_facade" or shader_id == "tower_facade"
	if facade:
		pass
	elif iattrs.has("aColor"):
		col_pieces = [["aColor", 0, 3], ["aFlake", 0, 1]]
		cus_pieces = [["aPlate", 0, 2]]
	elif iattrs.has("instanceColor"):
		col_pieces = [["instanceColor", 0, 3]]
	use_color = col_pieces.size() > 0
	use_custom = cus_pieces.size() > 0
	var mm := MultiMesh.new()
	mm.transform_format = MultiMesh.TRANSFORM_3D
	mm.use_colors = use_color
	mm.use_custom_data = use_custom
	mm.mesh = mesh
	mm.instance_count = count
	var stride := 12 + (4 if use_color else 0) + (4 if use_custom else 0)
	var buf := PackedFloat32Array()
	buf.resize(count * stride)
	var col_off := 12
	var cus_off := 12 + (4 if use_color else 0)
	var csrc := _gather(iattrs, col_pieces, count, 3 if col_pieces.size() == 1 else 0)
	var usrc := _gather(iattrs, cus_pieces, count, 0)
	for i in count:
		var m := i * 16
		var o := i * stride
		buf[o + 0] = mats[m + 0]; buf[o + 1] = mats[m + 4]; buf[o + 2] = mats[m + 8]; buf[o + 3] = mats[m + 12]
		buf[o + 4] = mats[m + 1]; buf[o + 5] = mats[m + 5]; buf[o + 6] = mats[m + 9]; buf[o + 7] = mats[m + 13]
		buf[o + 8] = mats[m + 2]; buf[o + 9] = mats[m + 6]; buf[o + 10] = mats[m + 10]; buf[o + 11] = mats[m + 14]
		if use_color:
			for q in 4:
				buf[o + col_off + q] = csrc[i * 4 + q]
		if use_custom:
			for q in 4:
				buf[o + cus_off + q] = usrc[i * 4 + q]
	mm.buffer = buf
	var bb: Array = ch["bbox"]
	mm.custom_aabb = AABB(Vector3(bb[0], bb[1], bb[2]), Vector3(bb[3] - bb[0], bb[4] - bb[1], bb[5] - bb[2]))
	if facade:
		var data := PackedFloat32Array()
		var texels := maxi(count, 1) * 4
		var h := (texels + 2047) / 2048
		data.resize(2048 * h * 4)
		var names := ["iCol", "iPar", "iExt", "iMov"]
		for k in 4:
			var src: PackedFloat32Array = iattrs.get(names[k], PackedFloat32Array())
			for i in count:
				for q in 4:
					data[i * 16 + k * 4 + q] = src[i * 4 + q] if src.size() >= (i + 1) * 4 else 0.0
		var img := Image.create_from_data(2048, h, false, Image.FORMAT_RGBAF, data.to_byte_array())
		var tex := ImageTexture.create_from_image(img)
		var tp := OUT + "inst/%s.res" % ch["id"]
		ResourceSaver.save(tex, tp, ResourceSaver.FLAG_COMPRESS)
		mm.set_meta("inst_tex", tp)
	var path := OUT + "mm/%s.res" % ch["id"]
	mm.resource_name = String(ch["id"])
	ResourceSaver.save(mm, path, ResourceSaver.FLAG_COMPRESS)
	mm.take_over_path(path)
	return mm

## Gather pieces [[attr, first, n], ...] of per-element float data into a flat vec4 array (padding 0; `pad_w` > 0 sets w to 1 at that component).
func _gather(src: Dictionary, pieces: Array, count: int, one_at: int) -> PackedFloat32Array:
	var out := PackedFloat32Array()
	out.resize(count * 4)
	var comp := 0
	for p in pieces:
		var a: PackedFloat32Array = src.get(p[0], PackedFloat32Array())
		var size: int = 4 if not src.has(p[0]) else a.size() / maxi(count, 1)
		for k in int(p[2]):
			if comp >= 4:
				break
			for i in count:
				out[i * 4 + comp] = a[i * size + int(p[1]) + k] if a.size() > 0 else 0.0
			comp += 1
	if one_at > 0 and comp == one_at:
		for i in count:
			out[i * 4 + 3] = 1.0
	return out

## Default packing: non-standard attributes alphabetically into custom0..3, each padded to vec4.
func _pack_alpha(raw: Dictionary, attrs: Dictionary, vcount: int) -> Dictionary:
	var out := {}
	var names: Array = raw.keys()
	names.sort()
	if names.size() > 4:
		push_warning("[build] %d custom attributes, dropping %s" % [names.size(), str(names.slice(4))])
	for i in mini(names.size(), 4):
		var a: Dictionary = attrs[names[i]]
		out["custom%d" % i] = _gather(raw, [[names[i], 0, mini(int(a["itemSize"]), 4)]], vcount, 0)
	return out

func _floats_to_colors(f: PackedFloat32Array) -> PackedColorArray:
	var n := f.size() / 4
	var c := PackedColorArray()
	c.resize(n)
	for i in n:
		c[i] = Color(f[i * 4], f[i * 4 + 1], f[i * 4 + 2], f[i * 4 + 3])
	return c

# ---------------------------------------------------------------------------------------------------------
# lights and halos
# ---------------------------------------------------------------------------------------------------------
func _build_lights(root: Node3D, cell: Dictionary, lights: Array, base: bool) -> void:
	var holder := Node3D.new()
	holder.name = "Lights"
	root.add_child(holder)
	holder.owner = root
	var halos := {}   # cat -> Array of [pos, rgbk, size_signed, dir, angle]
	for l in lights:
		var cat: String = l["cat"]
		var inten: float = float(l["intensity"])
		var col: Array = l["color"]
		if base and bool(l.get("halo", false)) and bool(l.get("on", true)):
			if not halos.has(cat):
				halos[cat] = []
			halos[cat].append(l)
		if base != (cat == "signal"):
			continue
		if bool(l.get("haloOnly", false)) or not bool(l.get("on", true)) or inten <= 0.0:
			continue
		var p: Array = l["pos"]
		var dist: float = float(l["distance"])
		if dist <= 0.0:
			dist = clampf(sqrt(inten / (PI * 0.004)), 8.0, 60.0)
		var light: Light3D
		if l["type"] == "spot":
			var s := SpotLight3D.new()
			var ang: float = float(l.get("angle", 0.8))
			var pen: float = float(l.get("penumbra", 0.3))
			s.spot_angle = rad_to_deg(ang)
			s.spot_range = dist
			s.spot_angle_attenuation = lerpf(1.6, 0.35, clampf(pen, 0.0, 1.0))
			s.spot_attenuation = 1.0
			light = s
			var d: Array = l.get("dir", [0, -1, 0])
			var dv := Vector3(d[0], d[1], d[2]).normalized()
			var up := Vector3.UP if absf(dv.y) < 0.99 else Vector3.RIGHT
			holder.add_child(s)
			s.owner = root
			s.transform = Transform3D(Basis.looking_at(dv, up), Vector3(p[0], p[1], p[2]))
		else:
			var o := OmniLight3D.new()
			o.omni_range = dist
			o.omni_attenuation = 2.0 if float(l.get("decay", 2.0)) >= 2.0 else 1.0
			light = o
			holder.add_child(o)
			o.owner = root
			o.position = Vector3(p[0], p[1], p[2])
		light.light_color = Color(col[0], col[1], col[2]).linear_to_srgb()
		light.light_energy = inten / PI
		light.shadow_enabled = false
		light.light_specular = 0.5
		light.distance_fade_enabled = true
		light.distance_fade_begin = minf(110.0, 35.0 + dist * 2.0)
		light.distance_fade_length = 30.0
		light.distance_fade_shadow = 0.0
		light.set_meta("cat", cat)
		light.set_meta("e", inten / PI)
		light.name = "L%d" % holder.get_child_count()
		_stats.lights += 1
	# halos: one MultiMesh of camera-facing quads per category
	for cat in halos:
		var arr: Array = halos[cat]
		var mm := MultiMesh.new()
		mm.transform_format = MultiMesh.TRANSFORM_3D
		mm.use_colors = true
		mm.use_custom_data = true
		var q := QuadMesh.new()
		q.size = Vector2(2, 2)
		mm.mesh = q
		mm.instance_count = arr.size()
		var mn := Vector3(INF, INF, INF)
		var mx := Vector3(-INF, -INF, -INF)
		for i in arr.size():
			var l: Dictionary = arr[i]
			var p: Array = l["pos"]
			var pv := Vector3(p[0], p[1], p[2])
			mn = mn.min(pv)
			mx = mx.max(pv)
			mm.set_instance_transform(i, Transform3D(Basis.IDENTITY, pv))
			var hi: float = float(l["intensity"])
			var k: float = 0.13 * pow(hi, 0.62)
			var c: Array = l["color"]
			var size: float = float(l.get("haloSize", 1.0))
			if float(l.get("haloCore", 1)) <= 0.5:
				size = -size
			mm.set_instance_color(i, Color(c[0] * k, c[1] * k, c[2] * k, size))
			var d: Array = l.get("dir", [0, 0, 0])
			mm.set_instance_custom_data(i, Color(d[0], d[1], d[2], float(l.get("angle", 0.0)) if l["type"] == "spot" else 0.0))
		mm.custom_aabb = AABB(mn - Vector3(5, 5, 5), mx - mn + Vector3(10, 10, 10))
		var path := OUT + "mm/halo_%s_%s.res" % [cell["id"], cat]
		ResourceSaver.save(mm, path, ResourceSaver.FLAG_COMPRESS)
		mm.take_over_path(path)
		var mmi := MultiMeshInstance3D.new()
		mmi.multimesh = mm
		mmi.name = "Halos_" + cat
		mmi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		mmi.set_meta("halo_cat", cat)
		root.add_child(mmi)
		mmi.owner = root
		_stats.halos += arr.size()

# ---------------------------------------------------------------------------------------------------------
# binary readers (little-endian float32 attribute blocks)
# ---------------------------------------------------------------------------------------------------------
func _vec3(b: PackedByteArray, a: Dictionary, n: int) -> PackedVector3Array:
	var o: int = int(a["offset"])
	return b.slice(o, o + n * 12).to_vector3_array()

func _uv(b: PackedByteArray, a: Dictionary, n: int, flip: bool) -> PackedVector2Array:
	var o: int = int(a["offset"])
	var v := b.slice(o, o + n * 8).to_vector2_array()
	if flip:
		for i in n:
			v[i].y = 1.0 - v[i].y
	return v

func _floats(b: PackedByteArray, a: Dictionary, n: int) -> PackedFloat32Array:
	var o: int = int(a["offset"])
	var sz: int = int(a["itemSize"])
	return b.slice(o, o + n * sz * 4).to_float32_array()

func _colors(b: PackedByteArray, a: Dictionary, n: int) -> PackedColorArray:
	var f := _floats(b, a, n)
	var sz: int = int(a["itemSize"])
	if sz == 4:
		return f.to_byte_array().to_color_array()
	var c := PackedColorArray()
	c.resize(n)
	for i in n:
		c[i] = Color(f[i * 3], f[i * 3 + 1], f[i * 3 + 2], 1.0)
	return c

## Reads the index buffer and reverses every triangle (a, c, b).
func _indices(b: PackedByteArray, ix: Dictionary, n: int) -> PackedInt32Array:
	var o: int = int(ix["offset"])
	var out := PackedInt32Array()
	if String(ix["type"]) == "u32":
		out = b.slice(o, o + n * 4).to_int32_array()
	else:
		out.resize(n)
		for i in n:
			out[i] = b.decode_u16(o + i * 2)
	var t := 0
	while t + 2 < n:
		var tmp := out[t + 1]
		out[t + 1] = out[t + 2]
		out[t + 2] = tmp
		t += 3
	return out

# ---------------------------------------------------------------------------------------------------------
func _read_json(path: String) -> Dictionary:
	var v: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	return v if v is Dictionary else {}

func _read_array(path: String) -> Array:
	var v: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	return v if v is Array else []

func _parse_args(a: PackedStringArray) -> Dictionary:
	var d := {}
	var i := 0
	while i < a.size():
		var k := a[i]
		if k.begins_with("--"):
			k = k.substr(2)
			if i + 1 < a.size() and not a[i + 1].begins_with("--"):
				d[k] = a[i + 1]
				i += 2
				continue
			d[k] = true
		i += 1
	return d
