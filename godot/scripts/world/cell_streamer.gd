class_name CellStreamer
extends Node
## Loads the built cell scenes (data/built/cell_<id>.tscn) with ResourceLoader.load_threaded_request, nearest to `focus` first,
## adds them under `parent` one per frame, and drives their lod (CellRoot.update_lod).
## Cells farther than `unload_dist` (distance to the cell rectangle) are freed; the default keeps every cell once loaded,
## because every cell also carries the far skyline proxies of the backdrop (see PORT.md).

signal cell_loaded(id: String)
signal all_loaded

var parent: Node
var tod: TimeOfDay
var cells: Array = []
var unload_dist: float = INF
var load_dist: float = INF
var focus: Vector3 = Vector3.ZERO
var loaded: Dictionary = {}          # id -> CellRoot
var _pending: Array = []             # cells still to request
var _loading: Dictionary = {}        # id -> path
var _announced: bool = false
var max_parallel: int = 3

func setup(p_parent: Node, p_cells: Array, p_tod: TimeOfDay) -> void:
	parent = p_parent
	cells = p_cells
	tod = p_tod
	_pending = cells.duplicate()

func path_of(c: Dictionary) -> String:
	return "res://data/built/cell_%s.tscn" % c["id"]

func _dist(c: Dictionary, p: Vector3) -> float:
	var dx := maxf(maxf(float(c["minX"]) - p.x, p.x - float(c["maxX"])), 0.0)
	var dz := maxf(maxf(float(c["minZ"]) - p.z, p.z - float(c["maxZ"])), 0.0)
	return sqrt(dx * dx + dz * dz)

## Blocking: load every cell now (used by the screenshot tool and tests).
func load_all_blocking() -> void:
	for c in _pending.duplicate():
		var ps := load(path_of(c)) as PackedScene
		_add_cell(c, ps)
	_pending.clear()
	_announce()

func _process(_dt: float) -> void:
	if _loading.size() < max_parallel and not _pending.is_empty():
		_pending.sort_custom(func(a, b): return _dist(a, focus) < _dist(b, focus))
		var c: Dictionary = _pending[0]
		if _dist(c, focus) <= load_dist:
			_pending.remove_at(0)
			var p := path_of(c)
			# The headless dummy renderer races RID allocation when crowd meshes and
			# cell scenes are created concurrently. Keep one cell per frame in tests.
			if DisplayServer.get_name() == "headless":
				_add_cell(c, load(p) as PackedScene)
			else:
				ResourceLoader.load_threaded_request(p)
				_loading[c["id"]] = c
	for id in _loading.keys():
		var c: Dictionary = _loading[id]
		var st := ResourceLoader.load_threaded_get_status(path_of(c))
		if st == ResourceLoader.THREAD_LOAD_LOADED:
			var ps := ResourceLoader.load_threaded_get(path_of(c)) as PackedScene
			_loading.erase(id)
			_add_cell(c, ps)
			break          # one instantiate per frame
		elif st == ResourceLoader.THREAD_LOAD_FAILED:
			push_error("[streamer] failed to load " + path_of(c))
			_loading.erase(id)
	for id in loaded.keys():
		var cr: CellRoot = loaded[id]
		cr.update_lod(focus)
		if unload_dist < INF and cr.distance_to(focus) > unload_dist:
			cr.queue_free()
			loaded.erase(id)
			_pending.append(_cell_def(id))
	_announce()

func _cell_def(id: String) -> Dictionary:
	for c in cells:
		if c["id"] == id:
			return c
	return {}

func _add_cell(c: Dictionary, ps: PackedScene) -> void:
	if ps == null:
		push_error("[streamer] null scene for " + String(c["id"]))
		return
	var cr := ps.instantiate() as CellRoot
	parent.add_child(cr)
	cr.set_tod(tod)
	cr.update_lod(focus, true)
	loaded[c["id"]] = cr
	cell_loaded.emit(c["id"])

func _announce() -> void:
	if not _announced and _pending.is_empty() and _loading.is_empty():
		_announced = true
		all_loaded.emit()

func is_complete() -> bool:
	return _announced
