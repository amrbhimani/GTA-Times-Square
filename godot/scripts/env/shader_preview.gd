extends Node3D
## Shader preview: loads the REAL exported chunks that use the custom shaders (manifest.json + world/*.bin, read directly, following
## PORT.md) near a camera target, builds their materials through CustomMaterials and shows them under TimeOfDay. Render with:
##   godot --path godot --script res://tools/shot.gd -- --scene res://scenes/shader_preview.tscn --tod night --cam x,y,z,tx,ty,tz --out shots/x.png
## Options (shot.gd passes them to shot_ready): --radius <m> chunks whose bbox lies within it of the cam target (default 90),
## --only <shaderIds,...> restrict to shaders whose id starts with one of these, --all-backdrop 1 keeps the backdrop at any distance.

var tod: TimeOfDay
var _man: Dictionary
var _mats: Dictionary
var _texinfo: Dictionary
var _texcache: Dictionary = {}
var _matcache: Dictionary = {}
var _bins: Dictionary = {}
var _root: Node3D
var _ctx: Dictionary

func _ready() -> void:
	tod = TimeOfDay.new()
	tod.name = "TimeOfDay"
	tod.start_preset = "night"
	add_child(tod)
	CustomGlobals.attach(tod)
	_man = _json("res://data/manifest.json")
	_mats = _json("res://data/materials.json")
	_texinfo = _json("res://data/textures.json")
	_ctx = {"textures": Callable(self, "_texture"), "level": _json("res://data/level.json")}
	_root = Node3D.new(); _root.name = "Chunks"; add_child(_root)
	# a wet dark plane so there is something to stand on (the real ground is the rf materials of the world builder)
	var pl := MeshInstance3D.new()
	var pm := PlaneMesh.new(); pm.size = Vector2(4000, 4000)
	pl.mesh = pm
	var sm := StandardMaterial3D.new(); sm.albedo_color = Color(0.02, 0.02, 0.022); sm.roughness = 0.15
	pl.material_override = sm; pl.position.y = -0.05
	add_child(pl)

var _loaded := false
func shot_ready(args: Dictionary) -> void:
	if _loaded:
		return
	_loaded = true
	var c: PackedStringArray = String(args.get("cam", "0,5,0,0,5,-50")).split(",")
	var tgt := Vector3(float(c[3]), float(c[4]), float(c[5])) if c.size() >= 6 else Vector3.ZERO
	var radius := float(args.get("radius", 90.0))
	var only: PackedStringArray = String(args.get("only", "")).split(",", false)
	var n := 0
	for ch in _man["chunks"]:
		var mid: String = ch["material"]
		var d: Dictionary = _mats.get(mid, {})
		var sh: String = str(d.get("shader", ""))
		if sh == "" or d.get("family", "") == "rf" or sh.begins_with("ch_"):
			continue
		if only.size() > 0:
			var ok := false
			for o in only:
				if sh.begins_with(o) or mid.begins_with(o): ok = true
			if not ok: continue
		var bb: Array = ch["bbox"]
		var near := _dist_box(tgt, bb) < radius
		if not near and not (sh.begins_with("backdrop") or sh == "tower_facade") and not sh.begins_with("sky_glow"):
			continue
		if not near and (sh.begins_with("backdrop") or sh == "tower_facade") and not bool(args.get("backdrop", true)):
			continue
		_add_chunk(ch, d, sh)
		n += 1
	print("[preview] chunks loaded: ", n)

func _dist_box(p: Vector3, bb: Array) -> float:
	var dx := maxf(maxf(bb[0] - p.x, p.x - bb[3]), 0.0)
	var dy := maxf(maxf(bb[1] - p.y, p.y - bb[4]), 0.0)
	var dz := maxf(maxf(bb[2] - p.z, p.z - bb[5]), 0.0)
	return Vector3(dx, dy, dz).length()

func _json(p: String) -> Variant:
	return JSON.parse_string(FileAccess.get_file_as_string(p))

func _texture(id: String) -> Texture2D:
	if _texcache.has(id):
		return _texcache[id]
	var t: Dictionary = _texinfo.get(id, {})
	var path := ""
	if t.has("file"):
		path = "res://data/" + String(t["file"])
	elif t.has("src"):
		path = "res://assets/" + String(t["src"]).trim_prefix("/assets/")
	var tex: Texture2D = null
	if path != "":
		var img := Image.load_from_file(ProjectSettings.globalize_path(path))
		if img != null and not img.is_empty():
			img.generate_mipmaps()
			tex = ImageTexture.create_from_image(img)
	_texcache[id] = tex
	return tex

func _bin(file: String) -> PackedByteArray:
	if not _bins.has(file):
		_bins[file] = FileAccess.get_file_as_bytes("res://data/" + file)
	return _bins[file]

func _read(buf: PackedByteArray, a: Dictionary, count: int) -> PackedFloat32Array:
	var sz: int = a["itemSize"]
	var off: int = a["offset"]
	var out := PackedFloat32Array()
	out.resize(count * sz)
	var t: String = a["type"]
	if t == "f32":
		return buf.slice(off, off + count * sz * 4).to_float32_array()
	var w := 1 if (t == "u8" or t == "i8") else 2 if (t == "u16" or t == "i16") else 4
	for i in count * sz:
		var o := off + i * w
		var v := 0.0
		match t:
			"u8": v = buf.decode_u8(o)
			"i8": v = buf.decode_s8(o)
			"u16": v = buf.decode_u16(o)
			"i16": v = buf.decode_s16(o)
			"u32": v = buf.decode_u32(o)
			"i32": v = buf.decode_s32(o)
		if a.get("normalized", false):
			v /= {"u8": 255.0, "i8": 127.0, "u16": 65535.0, "i16": 32767.0}.get(t, 1.0)
		out[i] = v
	return out

func _material(mid: String) -> Material:
	if not _matcache.has(mid):
		_matcache[mid] = CustomMaterials.make(_mats[mid], _ctx)
	return _matcache[mid]

func _add_chunk(ch: Dictionary, desc: Dictionary, sh: String) -> void:
	var buf := _bin(ch["file"])
	var n: int = ch["vertexCount"]
	var at := {}
	for a in ch["attributes"]:
		at[a["name"]] = a
	var arr := []
	arr.resize(Mesh.ARRAY_MAX)
	var P := _read(buf, at["position"], n)
	var pv := PackedVector3Array(); pv.resize(n)
	for i in n: pv[i] = Vector3(P[i * 3], P[i * 3 + 1], P[i * 3 + 2])
	arr[Mesh.ARRAY_VERTEX] = pv
	if at.has("normal"):
		var N := _read(buf, at["normal"], n)
		var nv := PackedVector3Array(); nv.resize(n)
		for i in n: nv[i] = Vector3(N[i * 3], N[i * 3 + 1], N[i * 3 + 2])
		arr[Mesh.ARRAY_NORMAL] = nv
	if at.has("uv"):
		var U := _read(buf, at["uv"], n)
		var uv := PackedVector2Array(); uv.resize(n)
		for i in n: uv[i] = Vector2(U[i * 2], U[i * 2 + 1])
		arr[Mesh.ARRAY_TEX_UV] = uv
	var flags := 0
	var customs := _custom_map(sh, at)
	for k in customs.size():
		var slot = customs[k]            # {names: [attr...]} pack into RGBA floats
		if slot == null: continue
		var data := PackedFloat32Array(); data.resize(n * 4)
		var comps: Array = slot
		for i in n:
			for c in 4:
				var src = comps[c]       # [attrName, component] or constant
				if src is Array:
					data[i * 4 + c] = _cache_attr(buf, at, src[0], n)[i * at[src[0]]["itemSize"] + src[1]]
				else:
					data[i * 4 + c] = float(src)
		arr[Mesh.ARRAY_CUSTOM0 + k] = data
		flags |= Mesh.ARRAY_CUSTOM_RGBA_FLOAT << (Mesh.ARRAY_FORMAT_CUSTOM0_SHIFT + k * Mesh.ARRAY_FORMAT_CUSTOM_BITS)
	# UV2 / COLOR conveniences
	if sh.begins_with("billboard_screens") and at.has("color"):
		var C := _read(buf, at["color"], n)
		var u2 := PackedVector2Array(); u2.resize(n)
		for i in n: u2[i] = Vector2(C[i * at["color"]["itemSize"]], 0.0)
		arr[Mesh.ARRAY_TEX_UV2] = u2
	if (sh == "props_foliage" or sh.begins_with("parked_cars") or sh.begins_with("carpaint") or sh == "car_metal") and at.has("color"):
		var C2 := _read(buf, at["color"], n)
		var s: int = at["color"]["itemSize"]
		var cv := PackedColorArray(); cv.resize(n)
		for i in n: cv[i] = Color(C2[i * s], C2[i * s + 1], C2[i * s + 2], C2[i * s + 3] if s > 3 else 1.0)
		arr[Mesh.ARRAY_COLOR] = cv
	var ib: Dictionary = ch["index"]
	var ic: int = ch["indexCount"]
	var idx := PackedInt32Array(); idx.resize(ic)
	var step := 2 if ib["type"] == "u16" else 4
	for i in ic:
		idx[i] = buf.decode_u16(ib["offset"] + i * 2) if step == 2 else buf.decode_u32(ib["offset"] + i * 4)
	# three.js front faces are counter-clockwise, Godot's clockwise: swap two vertices of every triangle
	for t in ic / 3:
		var tmp := idx[t * 3 + 1]; idx[t * 3 + 1] = idx[t * 3 + 2]; idx[t * 3 + 2] = tmp
	arr[Mesh.ARRAY_INDEX] = idx
	var mesh := ArrayMesh.new()
	mesh.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arr, [], {}, flags)
	var mat := _material(ch["material"])
	if mat == null:
		return
	var inst: Variant = ch.get("instances", null)
	if inst == null:
		mesh.surface_set_material(0, mat)
		var mi := MeshInstance3D.new(); mi.mesh = mesh
		mi.extra_cull_margin = 4000.0
		_root.add_child(mi)
		return
	var cnt: int = inst["count"]
	var mm := MultiMesh.new()
	mm.transform_format = MultiMesh.TRANSFORM_3D
	var ia := {}
	for a in inst["attributes"]: ia[a["name"]] = a
	var is_facade := sh == "backdrop_facade" or sh == "tower_facade"
	mm.use_colors = ia.has("aColor")
	mm.use_custom_data = ia.has("aPlate")
	mm.mesh = mesh
	mm.instance_count = cnt
	var M := buf.slice(inst["matrixOffset"], inst["matrixOffset"] + cnt * 64).to_float32_array()
	for i in cnt:
		var b := i * 16
		var basis := Basis(Vector3(M[b], M[b + 1], M[b + 2]), Vector3(M[b + 4], M[b + 5], M[b + 6]), Vector3(M[b + 8], M[b + 9], M[b + 10]))
		mm.set_instance_transform(i, Transform3D(basis, Vector3(M[b + 12], M[b + 13], M[b + 14])))
	if mm.use_colors:
		var col := _read(buf, ia["aColor"], cnt); var fl := _read(buf, ia["aFlake"], cnt)
		for i in cnt: mm.set_instance_color(i, Color(col[i * 3], col[i * 3 + 1], col[i * 3 + 2], fl[i]))
	if mm.use_custom_data:
		var pl := _read(buf, ia["aPlate"], cnt)
		for i in cnt: mm.set_instance_custom_data(i, Color(pl[i * 2], pl[i * 2 + 1], 0, 0))
	if is_facade:
		var attrs := {}
		for nm in ["iCol", "iPar", "iExt", "iMov"]:
			attrs[nm] = _read(buf, ia[nm], cnt)
		mat = CustomMaterials.with_instance_data(mat, CustomMaterials.instance_data_texture(attrs))
	mesh.surface_set_material(0, mat)
	var mmi := MultiMeshInstance3D.new(); mmi.multimesh = mm
	mmi.extra_cull_margin = 4000.0
	_root.add_child(mmi)

var _acache := {}
func _cache_attr(buf: PackedByteArray, at: Dictionary, name: String, n: int) -> PackedFloat32Array:
	var k := str(buf.size()) + name + str(at[name]["offset"])
	if not _acache.has(k):
		_acache[k] = _read(buf, at[name], n)
	return _acache[k]

## PORT.md "Custom attribute mapping": CUSTOMk channel -> 4 components ([attr, component] or a constant).
func _custom_map(sh: String, at: Dictionary) -> Array:
	var z := [null, null, null, null]
	var full := func(a: String) -> Array: return [[a, 0], [a, 1], [a, 2], [a, 3]]
	if sh == "bld_window_card":
		z[0] = full.call("c1"); z[1] = full.call("c2"); z[2] = full.call("c3")
	elif sh == "bld_sign" or sh == "bld_interior":
		z[0] = [["color", 0], ["color", 1], ["color", 2], 1.0]
	elif sh.begins_with("billboard_screens"):
		z[0] = full.call("aCell"); z[1] = full.call("aAnim"); z[2] = full.call("aFx"); z[3] = full.call("aLed")
	elif sh == "billboard_feature":
		z[0] = full.call("aLed")
	elif sh.begins_with("billboard_veil"):
		z[0] = [["aHalf", 0], ["aHalf", 1], ["aHalf", 2], ["aAnim", 0]]
		z[1] = [["aM0", 0], ["aM0", 1], ["aM0", 2], ["aAnim", 1]]
		z[2] = [["aM1", 0], ["aM1", 1], ["aM1", 2], ["aAnim", 2]]
		z[3] = [["aM2", 0], ["aM2", 1], ["aM2", 2], ["aAnim", 3]]
	while z.size() > 0 and z[z.size() - 1] == null:
		z.pop_back()
	return z
