extends SceneTree
## Heights of terrains at given points, for tools/test/terrain.test.mjs, which compares them with src/core/terrain.js.
##   godot --headless --path godot --script res://tools/terrain_probe.gd -- <cases.json> <out.json>
## cases.json: [{"terrain": <header path>, "points": [[xi, zi], ...]}], coordinates in 1/256 m (integers, so both sides
## start from exactly the same doubles). out.json: [[y or null, ...], ...] in the same order, at full precision; a
## case whose terrain fails to load is null. Exits 1 on bad arguments.
func _initialize() -> void:
	var a := OS.get_cmdline_user_args()
	if a.size() != 2:
		push_error("usage: terrain_probe.gd -- <cases.json> <out.json>")
		quit(1)
		return
	var cases: Variant = JSON.parse_string(FileAccess.get_file_as_string(a[0]))
	if not cases is Array:
		push_error("%s is not a JSON array" % a[0])
		quit(1)
		return
	var out: Array = []
	for c in cases:
		var t := Terrain.from_file(String(c["terrain"]))
		if t == null:
			out.append(null)
			continue
		var ys: Array = []
		for p in c["points"]:
			var y := t.height_at(float(p[0]) / 256.0, float(p[1]) / 256.0)
			ys.append(null if is_nan(y) else y)
		out.append(ys)
	var f := FileAccess.open(a[1], FileAccess.WRITE)
	f.store_string(JSON.stringify(out, "", false, true))
	f.close()
	quit(0)
