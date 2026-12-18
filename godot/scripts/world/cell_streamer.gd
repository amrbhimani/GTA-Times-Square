class_name CellStreamer
extends Node
## Base scenes keep distant facades, street surfaces and signals continuous.
## Only the working set of high-detail scenes has live nodes and mesh resources.

signal cell_loaded(id: String)
signal all_loaded # initial neighbourhood ready, including prefetch

# Design distances in metres beyond each cell's own full-detail range.
const PREFETCH := 155.0
const RELEASE := 240.0
const LOOK_SECONDS := 3.0
const LOOK_LIMIT := 180.0
const BUCKET := 256.0
const RECOVERY_SEC := 0.35
const MAX_PARALLEL := 3
## A cell evicted within this many seconds of being installed counts as churn (probe metric).
const CHURN_SEC := 2.0
## Design budget: chunk nodes (and their meshes) freed per frame when a detail cell is retired.
## Freeing a whole cell (~100 chunks) at once cost one 40-50 ms frame on an M2 Pro.
const RETIRE_PER_FRAME := 8

var parent: Node
var tod: TimeOfDay
var cells: Array = []
var focus := Vector3.ZERO
var bases := {} # id -> lightweight CellRoot
var loaded := {} # id -> detail CellRoot
var _bins := {}
var _loading := {}
var _retry := {}
var _ready_fraction := {}
var _announced := false
var _complete := false
var _pinned := false
var _previous := Vector3.ZERO
var _velocity := Vector3.ZERO
var evictions := 0
var discards := 0 # finished loads thrown away because the cell was no longer kept
var churn := 0 # evictions of cells installed less than CHURN_SEC earlier
var _installed_at := {}
var _retiring: Array[Node] = [] # evicted detail roots, out of the tree, freed a few chunks per frame
var reads := 0
var peak_install_us := 0
var peak_step_us := 0

func setup(p_parent: Node, p_cells: Array, p_tod: TimeOfDay) -> void:
	parent = p_parent
	cells = p_cells
	tod = p_tod
	_previous = focus
	for c in cells:
		var id: String = c.id
		var path := "res://data/built/base_%s.tscn" % id
		if not ResourceLoader.exists(path):
			push_error("Missing %s. Rebuild the streaming scenes with pnpm godot:build." % path)
			get_tree().quit(1)
			return
		var base := _instantiate(load(path) as PackedScene)
		bases[id] = base
		base.update_lod(INF, 0.0)
		var area := base.rect.grow(base.cell_range + PREFETCH)
		for x in range(floori(area.position.x / BUCKET), floori(area.end.x / BUCKET) + 1):
			for z in range(floori(area.position.y / BUCKET), floori(area.end.y / BUCKET) + 1):
				var key := Vector2i(x,z)
				if not _bins.has(key):
					_bins[key] = []
				_bins[key].append(id)

func _instantiate(ps: PackedScene) -> CellRoot:
	var root := ps.instantiate() as CellRoot
	parent.add_child(root)
	root.set_tod(tod)
	return root

func _path(id: String) -> String:
	return "res://data/built/cell_%s.tscn" % id

## Called once before presenting the initial frame. Capture tools can pin all details.
func prime(pin_all: bool = false) -> void:
	_pinned = pin_all
	for id in bases:
		var base: CellRoot = bases[id]
		if pin_all or base.distance_to(focus) <= base.cell_range + CellRoot.FADE_M:
			_install(id, load(_path(id)) as PackedScene, 1.0)
	if pin_all:
		_announce(loaded.size() == cells.size())

func _install(id: String, ps: PackedScene, coverage: float) -> void:
	if ps == null:
		_failed(id)
		return
	var started := Time.get_ticks_usec()
	var root := _instantiate(ps)
	loaded[id] = root
	_ready_fraction[id] = coverage
	_installed_at[id] = Time.get_ticks_msec()
	reads += 1
	var d := root.distance_to(focus)
	root.update_lod(d, coverage)
	bases[id].update_lod(d, coverage)
	cell_loaded.emit(id)
	if coverage == 0.0:
		peak_install_us = maxi(peak_install_us, Time.get_ticks_usec()-started)

func _failed(id: String) -> void:
	push_error("[streamer] failed to load %s, keeping base and retrying" % _path(id))
	_retry[id] = Time.get_ticks_msec() + 2000

func _candidates(point: Vector3, wanted: Dictionary) -> void:
	var key := Vector2i(floori(point.x/BUCKET), floori(point.z/BUCKET))
	for id in _bins.get(key, []):
		var base: CellRoot = bases[id]
		if base.distance_to(point) <= base.cell_range + PREFETCH:
			wanted[id] = true

## Loads start inside PREFETCH of the camera or of the look-ahead point; a cell is kept until it is
## RELEASE beyond its range from both. RELEASE > PREFETCH, so a cell loaded for the look-ahead point
## is not released when that point moves with the velocity estimate.
func _keep(base: CellRoot, ahead: Vector3) -> bool:
	return minf(base.distance_to(focus), base.distance_to(ahead)) <= base.cell_range + RELEASE

func _poll(wanted: Dictionary, ahead: Vector3) -> void:
	for id in _loading.keys():
		var path := _path(id)
		var status := ResourceLoader.load_threaded_get_status(path)
		if status == ResourceLoader.THREAD_LOAD_IN_PROGRESS:
			continue
		_loading.erase(id)
		if status != ResourceLoader.THREAD_LOAD_LOADED:
			if status == ResourceLoader.THREAD_LOAD_FAILED:
				ResourceLoader.load_threaded_get(path)
			_failed(id)
			continue
		# Drain obsolete reads too, otherwise ResourceLoader holds their resources.
		var ps := ResourceLoader.load_threaded_get(path) as PackedScene
		if wanted.has(id) or _keep(bases[id], ahead):
			_install(id, ps, 0.0)
			return
		discards += 1

func _request(wanted: Dictionary, ahead: Vector3) -> void:
	if _loading.size() >= MAX_PARALLEL:
		return
	var best := INF
	var next := ""
	for id in wanted:
		if loaded.has(id) or _loading.has(id) or _retry.get(id, 0) > Time.get_ticks_msec():
			continue
		var base: CellRoot = bases[id]
		var gap := base.distance_to(focus) - base.cell_range
		var score := minf(gap, base.distance_to(ahead) - base.cell_range + CellRoot.FADE_M)
		if score < best:
			best = score
			next = id
	if next.is_empty():
		return
	_retry.erase(next)
	if DisplayServer.get_name() == "headless":
		# The dummy renderer cannot allocate concurrent mesh RIDs safely.
		_install(next, load(_path(next)) as PackedScene, 0.0)
	elif ResourceLoader.load_threaded_request(_path(next)) == OK:
		_loading[next] = true
	else:
		_failed(next)

func _process(dt: float) -> void:
	var started := Time.get_ticks_usec()
	_retire()
	var delta := focus - _previous
	_previous = focus
	delta.y = 0.0
	# Ignore camera cuts and smooth chase-camera vibration.
	if delta.length() > 12.0:
		_velocity = Vector3.ZERO
	elif dt > 0.0:
		_velocity = _velocity.lerp(delta / dt, 1.0 - exp(-6.0 * dt))
	var ahead := focus + (_velocity * LOOK_SECONDS).limit_length(LOOK_LIMIT)
	var wanted := {}
	if not _pinned:
		_candidates(focus, wanted)
		_candidates(ahead, wanted)
		_poll(wanted, ahead)
		_request(wanted, ahead)
	for id in loaded.keys():
		var root: CellRoot = loaded[id]
		var d := root.distance_to(focus)
		if not _pinned and not wanted.has(id) and not _keep(root, ahead):
			bases[id].update_lod(d, 0.0)
			parent.remove_child(root)
			_retiring.append(root)
			loaded.erase(id)
			_ready_fraction.erase(id)
			evictions += 1
			if Time.get_ticks_msec() - int(_installed_at[id]) < CHURN_SEC * 1000.0:
				churn += 1
			_installed_at.erase(id)
			continue
		var coverage := minf(1.0, float(_ready_fraction[id]) + dt / RECOVERY_SEC)
		_ready_fraction[id] = coverage
		root.update_lod(d, coverage)
		bases[id].update_lod(d, coverage)
	_announce(loaded.size() == cells.size() if _pinned else loaded.has_all(wanted.keys()))
	peak_step_us = maxi(peak_step_us, Time.get_ticks_usec()-started)

func _retire() -> void:
	var budget := RETIRE_PER_FRAME
	while budget > 0 and not _retiring.is_empty():
		var root: Node = _retiring[0]
		if root.get_child_count() == 0:
			root.free()
			_retiring.pop_front()
			continue
		root.get_child(root.get_child_count() - 1).free()
		budget -= 1

func _exit_tree() -> void:
	for root in _retiring:
		root.free()
	_retiring.clear()

func _announce(done: bool) -> void:
	_complete = done
	if done and not _announced:
		_announced = true
		all_loaded.emit()

func is_complete() -> bool:
	return _complete
