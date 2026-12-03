class_name SignalLamps
extends RefCounted
## Draws the state of the traffic signals (Signals, scripts/world/signals.gd) on the world's own signal meshes, the part of
## src/world/street/signals.js that apply() does: the lens discs of the three-light heads, the hand / walk plates of the
## pedestrian heads, the coloured glow lights and their halos. The exporter bakes one state into the geometry, so every
## cell scene is analysed once when it is added (add_cell):
##   * lens mesh: the chunk whose material id starts with "street_signal_lights" (vertex colour = lamp colour). Its
##     triangles are grouped into the separate lens shapes; discs (not 4 vertices) come in threes top to bottom = red,
##     amber, green of one head; quads come in pairs = hand, walk of one pedestrian head (the order the JS adds them in).
##     A head belongs to the intersection whose box it stands next to; the axis it serves follows the way it faces
##     (along x = the east-west street's traffic, like Signals.bind_lights).
##   * glow lights (Light3D with meta cat = "signal") and their halo quads (the "Halos_signal" MultiMesh): a spot light
##     faces its traffic, so its axis comes from its direction; the point lights (the wash on the mast) take the axis of
##     the nearest spot light.
## Nothing is hard-coded about where signals are: the intersections come from level.json through Signals.
## Changes are collected from `Signals.changed` and written once per frame by flush() (a vertex-colour region update per
## cell that changed, a few light colours).
##
##   var lamps := SignalLamps.new(); lamps.setup(signals); lamps.add_cell(cell_root)   (per cell as it loads)
##   each frame: lamps.flush()

const MAX_DIST := 12.0          # a head or light farther than this from every intersection box is left alone (Signals.bind_lights)
const HALO_K := 0.13 * 8.9      # 0.13 * 34 ^ 0.62: the halo gain build_world.gd gives a signal light (intensity 34)
const HEAD_XZ_EPS := 0.02       # heads of one stack share their x, z to within this (metres)

class Lens extends RefCounted:
	var sig: Signals.Light
	var kind: String = "veh"    # veh | hand | walk
	var axis: String = "ew"     # ew | ns
	var lamp: String = ""       # red | amber | green (veh only)
	var verts: PackedInt32Array = PackedInt32Array()
	var pos: Vector3 = Vector3.ZERO      # centre of the lens
	var facing: Vector3 = Vector3.ZERO   # the way it looks
	var last: Color = Color(-1, -1, -1)

class Glow extends RefCounted:
	var light: Light3D
	var sig: Signals.Light
	var axis: String = "ew"

class Halo extends RefCounted:
	var mm: MultiMesh
	var index: int = 0
	var sig: Signals.Light
	var axis: String = "ew"
	var size: float = 1.0
	var pos: Vector3 = Vector3.ZERO

class CellLamps extends RefCounted:
	var holder: MeshInstance3D
	var mesh: ArrayMesh
	var bytes: PackedByteArray
	var stride: int = 12
	var color_off: int = 0
	var lenses: Array[Lens] = []
	var glows: Array[Glow] = []
	var halos: Array[Halo] = []
	var dirty: bool = false

var signals: Signals
var _halo_src: Dictionary = {}   # cell id -> [{pos: Vector3, dir: Vector3, size: float}] in MultiMesh instance order
var cells: Array[CellLamps] = []
var stats: Dictionary = {"cells": 0, "heads": 0, "ped_heads": 0, "lights": 0, "halos": 0, "skipped_heads": 0, "updates": 0}
var _on_changed: Callable
var _pending: Dictionary = {}    # Signals.Light -> true, changed since the last flush

## `lights`: data/lights.json, `cells`: the manifest's cells. A MultiMesh keeps no copy of its data on the CPU (and none
## at all without a renderer), so the halo instances are re-derived from the light list the builder used: the 'signal'
## lights with a halo that are on, in file order, per cell (tools/build_world.gd `_cell_at` picks the cell).
func setup(p_signals: Signals, lights: Array, cells: Array) -> void:
	signals = p_signals
	_on_changed = func(s: Signals.Light) -> void: _pending[s] = true
	signals.changed.connect(_on_changed)
	for l: Dictionary in lights:
		if String(l["cat"]) != "signal" or not bool(l.get("halo", false)) or not bool(l.get("on", true)):
			continue
		var p: Array = l["pos"]
		var id := _cell_at(cells, float(p[0]), float(p[2]))
		if not _halo_src.has(id):
			_halo_src[id] = []
		var d: Array = l.get("dir", [0, 0, 0])
		(_halo_src[id] as Array).append({"pos": Vector3(p[0], p[1], p[2]), "dir": Vector3(d[0], d[1], d[2]), "size": float(l.get("haloSize", 1.0)) * (1.0 if float(l.get("haloCore", 1)) > 0.5 else -1.0)})

static func _cell_at(cells: Array, x: float, z: float) -> String:
	var best := ""
	var bd := INF
	for c: Dictionary in cells:
		if x >= float(c["minX"]) and x < float(c["maxX"]) and z >= float(c["minZ"]) and z < float(c["maxZ"]):
			return String(c["id"])
		var d: float = maxf(maxf(float(c["minX"]) - x, x - float(c["maxX"])), 0.0) + maxf(maxf(float(c["minZ"]) - z, z - float(c["maxZ"])), 0.0)
		if d < bd:
			bd = d
			best = String(c["id"])
	return best

func _nearest(p: Vector3) -> Signals.Light:
	var best: Signals.Light = null
	var bd := MAX_DIST * MAX_DIST
	for s in signals.lights:
		var dx := maxf(0.0, absf(p.x - s.x) - s.half_x)
		var dz := maxf(0.0, absf(p.z - s.z) - s.half_z)
		var d := dx * dx + dz * dz
		if d < bd:
			bd = d
			best = s
	return best

static func _axis_of(dx: float, dz: float) -> String:
	return "ew" if absf(dx) > absf(dz) else "ns"

## Analyse one cell scene (a CellRoot) and paint its lamps with the current signal state.
func add_cell(root: CellRoot) -> void:
	var c := CellLamps.new()
	for ch in root.get_children():
		if ch is MeshInstance3D and ch.has_meta("mat") and String(ch.get_meta("mat")).begins_with("street_signal_lights"):
			_analyse_lens_mesh(c, ch as MeshInstance3D)
		elif ch is MultiMeshInstance3D and ch.has_meta("halo_cat") and String(ch.get_meta("halo_cat")) == "signal":
			_analyse_halos(c, ch as MultiMeshInstance3D, root.cell_id)
		elif ch.name == "Lights":
			for l in ch.get_children():
				if l is Light3D and String(l.get_meta("cat", "")) == "signal":
					_analyse_light(c, l as Light3D)
	_resolve_point_lights(c)
	if c.lenses.is_empty() and c.glows.is_empty() and c.halos.is_empty():
		return
	cells.append(c)
	stats["cells"] += 1
	stats["lights"] += c.glows.size()
	stats["halos"] += c.halos.size()
	_paint_cell(c, true)

# ---- lens mesh -------------------------------------------------------------------------------------------
func _analyse_lens_mesh(c: CellLamps, mi: MeshInstance3D) -> void:
	var src := mi.mesh as ArrayMesh
	if src == null or src.get_surface_count() != 1:
		push_error("[signal_lamps] %s: expected a single-surface ArrayMesh" % mi.name)
		return
	var arr := src.surface_get_arrays(0)
	var pos: PackedVector3Array = arr[Mesh.ARRAY_VERTEX]
	var nor: PackedVector3Array = arr[Mesh.ARRAY_NORMAL]
	var uv: PackedVector2Array = arr[Mesh.ARRAY_TEX_UV]
	var col: PackedColorArray = arr[Mesh.ARRAY_COLOR]
	var idx: PackedInt32Array = arr[Mesh.ARRAY_INDEX]
	var n := pos.size()
	# connected components of the triangle list = the separate lens shapes
	var parent := PackedInt32Array()
	parent.resize(n)
	for i in n:
		parent[i] = i
	for t in range(0, idx.size(), 3):
		_union(parent, idx[t], idx[t + 1])
		_union(parent, idx[t], idx[t + 2])
	var comp := {}     # root -> Array of vertex indices (in vertex order)
	var order: Array = []
	for i in n:
		var r := _find(parent, i)
		if not comp.has(r):
			comp[r] = []
			order.append(r)
		(comp[r] as Array).append(i)
	var discs: Array = []
	var quads: Array = []
	for r in order:
		var vs := PackedInt32Array(comp[r])
		if vs.size() == 4:
			quads.append(vs)
		else:
			discs.append(vs)
	# three-light heads: red, amber, green from the top down
	var i := 0
	while i + 2 < discs.size():
		var trio: Array = discs.slice(i, i + 3)
		i += 3
		var cs: Array[Vector3] = []
		for vs: PackedInt32Array in trio:
			cs.append(_centre(pos, vs))
		var ok := absf(cs[0].x - cs[1].x) < HEAD_XZ_EPS and absf(cs[1].x - cs[2].x) < HEAD_XZ_EPS \
			and absf(cs[0].z - cs[1].z) < HEAD_XZ_EPS and absf(cs[1].z - cs[2].z) < HEAD_XZ_EPS and cs[0].y > cs[1].y and cs[1].y > cs[2].y
		var s := _nearest(cs[1])
		if not ok or s == null:
			stats["skipped_heads"] += 1
			continue
		var nn := _mean_normal(nor, trio[0])
		var axis := _axis_of(nn.x, nn.z)
		for k in 3:
			var l := Lens.new()
			l.sig = s
			l.axis = axis
			l.kind = "veh"
			l.lamp = ["red", "amber", "green"][k]
			l.verts = trio[k]
			l.pos = cs[k]
			l.facing = nn
			c.lenses.append(l)
		stats["heads"] += 1
	# pedestrian heads: the hand plate then the walk plate, at the same place
	i = 0
	while i + 1 < quads.size():
		var a: PackedInt32Array = quads[i]
		var b: PackedInt32Array = quads[i + 1]
		i += 2
		var ca := _centre(pos, a)
		var cb := _centre(pos, b)
		var s2 := _nearest(ca)
		if s2 == null or ca.distance_to(cb) > 0.05:
			stats["skipped_heads"] += 1
			continue
		var nn2 := _mean_normal(nor, a)
		var axis2 := _axis_of(nn2.x, nn2.z)
		for k in 2:
			var l := Lens.new()
			l.sig = s2
			l.axis = axis2
			l.kind = "hand" if k == 0 else "walk"
			l.verts = a if k == 0 else b
			l.pos = ca
			l.facing = nn2
			c.lenses.append(l)
		stats["ped_heads"] += 1
	# a mesh whose colours can be rewritten in place
	var nm := ArrayMesh.new()
	nm.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, arr, [], {}, Mesh.ARRAY_FLAG_USE_DYNAMIC_UPDATE)
	var fmt := nm.surface_get_format(0)
	c.stride = RenderingServer.mesh_surface_get_format_attribute_stride(fmt, n)
	c.color_off = RenderingServer.mesh_surface_get_format_offset(fmt, n, Mesh.ARRAY_COLOR)
	var uv_off := RenderingServer.mesh_surface_get_format_offset(fmt, n, Mesh.ARRAY_TEX_UV)
	if (arr[Mesh.ARRAY_TEX_UV] as PackedVector2Array).size() != n or c.stride < 12:
		push_error("[signal_lamps] %s: unexpected attribute layout (stride %d)" % [mi.name, c.stride])
		c.lenses.clear()
		return
	c.bytes = PackedByteArray()
	c.bytes.resize(c.stride * n)
	for v in n:
		var o := v * c.stride
		_put_color(c.bytes, o + c.color_off, col[v])
		c.bytes.encode_float(o + uv_off, uv[v].x)
		c.bytes.encode_float(o + uv_off + 4, uv[v].y)
	nm.surface_set_material(0, src.surface_get_material(0))
	mi.mesh = nm
	c.holder = mi
	c.mesh = nm

static func _find(p: PackedInt32Array, a: int) -> int:
	while p[a] != a:
		p[a] = p[p[a]]
		a = p[a]
	return a

static func _union(p: PackedInt32Array, a: int, b: int) -> void:
	var ra := _find(p, a)
	var rb := _find(p, b)
	if ra != rb:
		p[maxi(ra, rb)] = mini(ra, rb)

static func _centre(pos: PackedVector3Array, vs: PackedInt32Array) -> Vector3:
	var s := Vector3.ZERO
	for v in vs:
		s += pos[v]
	return s / float(vs.size())

static func _mean_normal(nor: PackedVector3Array, vs: PackedInt32Array) -> Vector3:
	var s := Vector3.ZERO
	for v in vs:
		s += nor[v]
	return s.normalized()

static func _put_color(b: PackedByteArray, o: int, c: Color) -> void:
	b[o] = clampi(roundi(c.r * 255.0), 0, 255)
	b[o + 1] = clampi(roundi(c.g * 255.0), 0, 255)
	b[o + 2] = clampi(roundi(c.b * 255.0), 0, 255)
	b[o + 3] = 255

# ---- lights and halos --------------------------------------------------------------------------------------
func _analyse_light(c: CellLamps, l: Light3D) -> void:
	var g := Glow.new()
	g.light = l
	g.sig = _nearest(l.position)
	if g.sig == null:
		return
	if l is SpotLight3D:
		var fwd := -l.transform.basis.z
		g.axis = _axis_of(fwd.x, fwd.z)
	else:
		g.axis = ""        # resolved below
	c.glows.append(g)

func _resolve_point_lights(c: CellLamps) -> void:
	for g in c.glows:
		if g.axis != "":
			continue
		var best: Glow = null
		var bd := 1e9
		for o in c.glows:
			if o.axis == "" or o.sig != g.sig:
				continue
			var d := o.light.position.distance_squared_to(g.light.position)
			if d < bd:
				bd = d
				best = o
		g.axis = best.axis if best != null else "ew"

func _analyse_halos(c: CellLamps, mmi: MultiMeshInstance3D, cell_id: String) -> void:
	var src: Array = _halo_src.get(cell_id, [])
	if src.size() != mmi.multimesh.instance_count:
		push_error("[signal_lamps] cell %s: %d halo instances but %d signal lights with halos in lights.json (rebuild the world?)" % [cell_id, mmi.multimesh.instance_count, src.size()])
		return
	var with_axis: Array[Halo] = []
	for i in src.size():
		var e: Dictionary = src[i]
		var h := Halo.new()
		h.mm = mmi.multimesh
		h.index = i
		h.sig = _nearest(e["pos"])
		h.size = e["size"]
		h.axis = _axis_of(e["dir"].x, e["dir"].z) if (e["dir"] as Vector3).length() > 0.5 else ""
		h.pos = e["pos"]
		if h.sig != null:
			c.halos.append(h)
			if h.axis != "":
				with_axis.append(h)
	# a halo without a direction (the wash on a mast) follows the nearest one that has a direction
	for h in c.halos:
		if h.axis != "":
			continue
		var best: Halo = null
		var bd := 1e9
		for o in with_axis:
			var d := o.pos.distance_squared_to(h.pos)
			if o.sig == h.sig and d < bd:
				bd = d
				best = o
		h.axis = best.axis if best != null else "ew"

# ---- painting --------------------------------------------------------------------------------------------
## Colours of a lens in the current state (the JS apply()). Lit lamps are drawn at full strength with the hue of the
## HDR lamp colour: the vertex colour of the basic additive material is 8 bit, so only the hue and the on / off ratio count.
func _lens_color(l: Lens) -> Color:
	var s := l.sig
	if l.kind == "veh":
		var st: String = s.ew if l.axis == "ew" else s.ns
		return _norm(Signals.LIT[l.lamp], 1.0 if st == l.lamp else Signals.DIM)
	var w: int = s.walk_ew if l.axis == "ew" else s.walk_ns
	if l.kind == "walk":
		return _norm(Color(4.6, 4.8, 4.6), 1.0 if w == 1 else 0.0)
	return _norm(Color(6.0, 1.9, 0.1), 1.0 if (w == 0 or (w == 2 and signals.flash)) else 0.0)

static func _norm(c: Color, k: float) -> Color:
	var m := maxf(c.r, maxf(c.g, c.b))
	return Color(c.r / m * k, c.g / m * k, c.b / m * k)

func _paint_cell(c: CellLamps, force: bool) -> void:
	var touched := false
	for l in c.lenses:
		if not force and not _pending.has(l.sig):
			continue
		var col := _lens_color(l)
		if col == l.last:
			continue
		l.last = col
		for v in l.verts:
			_put_color(c.bytes, v * c.stride + c.color_off, col)
		touched = true
	if touched and c.mesh != null:
		c.mesh.surface_update_attribute_region(0, 0, c.bytes)
		stats["updates"] += 1
	for g in c.glows:
		if not force and not _pending.has(g.sig):
			continue
		var st: String = g.sig.ew if g.axis == "ew" else g.sig.ns
		g.light.light_color = Signals.lamp_color(st)
	for h in c.halos:
		if not force and not _pending.has(h.sig):
			continue
		var st: String = h.sig.ew if h.axis == "ew" else h.sig.ns
		var lin := Signals.lamp_color(st).srgb_to_linear()
		h.mm.set_instance_color(h.index, Color(lin.r * HALO_K, lin.g * HALO_K, lin.b * HALO_K, h.size))

## Once per frame, after Signals.update: write what changed (Signals.changed also fires when the flashing hand toggles).
func flush() -> void:
	if _pending.is_empty():
		return
	for c in cells:
		_paint_cell(c, false)
	_pending.clear()

## Let go of the signals (the connection holds this object and this object holds the signals).
func dispose() -> void:
	if signals != null and _on_changed.is_valid() and signals.changed.is_connected(_on_changed):
		signals.changed.disconnect(_on_changed)
	_on_changed = Callable()     # (the lambda captures this object)
	_pending.clear()
	cells.clear()
