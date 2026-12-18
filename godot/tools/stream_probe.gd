extends SceneTree
## godot --path godot --script res://tools/stream_probe.gd -- --freecam
## Drive the camera down a two-way road, turn around and repeat in reverse.
## Fails when detail is missing or late, when a facade has neither version drawn, when cells load and
## unload within seconds of each other (churn) or a finished load is thrown away, or when memory is unbounded.
## Windowed runs also print every frame longer than LONG_MS with the pipelines compiled and cells installed
## or evicted since the previous long frame (frame times from --headless runs are not meaningful).
var game: Main
var frames := 0
var misses := 0
var gaps := 0
var peak := 0
var worst_ms := 0
var blends := 0
var late := 0
## Design threshold: a frame this long is a visible hitch at the 60 fps target (more than three missed vsyncs).
## Override with --long-ms=N to list shorter frames.
var LONG_MS := 60
var _pipes_seen := 0
var _reads_seen := 0
var _evict_seen := 0

## pipeline (shader variant) compilations so far: a first-time draw of a material / vertex format compiles one
func _pipelines() -> int:
	return int(Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_DRAW) + Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_SPECIALIZATION) + Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_SURFACE) + Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_MESH))

## Only DRAW compilations block the frame that needs them; the other kinds compile in the background
## while the ubershader draws.
func _pipeline_kinds() -> String:
	return "draw %d, specialization %d, surface %d, mesh %d" % [Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_DRAW),
		Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_SPECIALIZATION), Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_SURFACE),
		Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_MESH)]

func _mem() -> String:
	return "static %.0f MB, video %.0f MB" % [Performance.get_monitor(Performance.MEMORY_STATIC) / 1048576.0, Performance.get_monitor(Performance.RENDER_VIDEO_MEM_USED) / 1048576.0]

func _initialize() -> void:
	_run.call_deferred()

func _run() -> void:
	for arg in OS.get_cmdline_user_args():
		if arg.begins_with("--long-ms="):
			LONG_MS = int(arg.get_slice("=", 1))
	game = load("res://scenes/main.tscn").instantiate()
	root.add_child(game)
	var stream := game.streamer
	var road: Dictionary
	for s in game.level.streets:
		if s.axis == "x" and s.major and not s.get("oneway", 0):
			road = s
			break
	assert(not road.is_empty() and game.fly_cam != null)
	var x := float(game.level.spawn.player.x)
	var z := float(road.c)
	var start := x
	var pinned := "--sync" in OS.get_cmdline_user_args()
	var headless := DisplayServer.get_name() == "headless"
	game.fly_cam.position = Vector3(x, game.collision.grade_y(x,z)+2.0, z)
	for i in 600:
		await process_frame
		if stream.is_complete():
			break
	assert(stream.is_complete())
	# Start facing down the road. Count first-view setup separately from driving.
	game.fly_cam.look_at(game.fly_cam.position + Vector3.LEFT)
	var warmup := Time.get_ticks_msec()
	for i in 30:
		await process_frame
	print("[route] stationary warmup 30 frames in ",Time.get_ticks_msec()-warmup," ms")
	if not headless and "--capture" in OS.get_cmdline_user_args():
		DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path("res://shots"))
		root.get_texture().get_image().save_png("res://shots/stream_start.png")
	print("[route] memory at start: ", _mem(), "; pipelines before driving: ", _pipeline_kinds())
	_pipes_seen = _pipelines()
	var last := Time.get_ticks_msec()
	var times: Array[int] = []
	var spikes := 0
	var pipes_start := _pipelines()
	var draw_seen := int(Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_DRAW))
	for goal in [float(road.from)+10.0, start]:
		var direction := signf(goal-x)
		while absf(goal-x) > 0.001:
			var now := Time.get_ticks_msec()
			var elapsed := now-last
			last = now
			times.append(elapsed)
			var pipes := _pipelines()
			if elapsed > LONG_MS:
				spikes += 1
				var draws := int(Performance.get_monitor(Performance.PIPELINE_COMPILATIONS_DRAW))
				print("[route] long frame %d at x=%.0f ms=%d draw_compiles=%d new_pipelines=%d loaded=%d installs=%d evictions=%d" % [frames, x, elapsed, draws - draw_seen, pipes - _pipes_seen, stream.loaded.size(), stream.reads - _reads_seen, stream.evictions - _evict_seen])
				draw_seen = draws
			_reads_seen = stream.reads
			_evict_seen = stream.evictions
			_pipes_seen = pipes
			worst_ms = maxi(worst_ms, elapsed)
			var dt := 0.05 if headless else clampf(elapsed/1000.0, 0.001, 0.1)
			x = move_toward(x, goal, 45.0*dt)
			var eye := Vector3(x, game.collision.grade_y(x,z)+2.0, z)
			game.fly_cam.look_at_from_position(eye, eye+Vector3(direction,0,0))
			await process_frame
			frames += 1
			peak = maxi(peak, stream.loaded.size())
			for id in stream.bases:
				var base: CellRoot = stream.bases[id]
				var detail: CellRoot = stream.loaded.get(id)
				var d := base.distance_to(eye)
				if d < base.cell_range + CellRoot.FADE_M and not detail:
					misses += 1
				if d <= base.cell_range and stream._ready_fraction.get(id, 0.0) < 1.0:
					late += 1
				if base._entries.is_empty():
					continue
				var far: bool = base._entries[0].node.visible
				var near_visible := false
				if detail:
					for entry in detail._entries:
						if entry.node.get_meta("group") == "buildings" and entry.node.visible:
							near_visible = true
							break
				if not far and not near_visible:
					gaps += 1
				if far and near_visible:
					blends += 1
	print("[route] memory at end: ", _mem())
	print("[route] pipelines compiled while driving: ", _pipelines() - pipes_start, " (", _pipeline_kinds(), " since launch)")
	if not headless and "--capture" in OS.get_cmdline_user_args():
		root.get_texture().get_image().save_png("res://shots/stream_return.png")
	times.sort()
	print("[route] median_ms=", times[times.size()/2], " p99_ms=", times[int(times.size()*0.99)], " frames_above_%dms=" % LONG_MS,spikes," peak_install_us=",stream.peak_install_us," peak_step_us=",stream.peak_step_us)
	print("[route] frames=%d misses=%d late=%d gaps=%d blends=%d peak=%d/%d reads=%d evictions=%d churn=%d discards=%d worst_ms=%d" % [
		frames,misses,late,gaps,blends,peak,stream.cells.size(),stream.reads,stream.evictions,stream.churn,stream.discards,worst_ms])
	var unbounded := not pinned and (not stream.evictions or peak >= stream.cells.size())
	quit(1 if misses or late or gaps or not blends or unbounded or stream.churn or stream.discards else 0)
