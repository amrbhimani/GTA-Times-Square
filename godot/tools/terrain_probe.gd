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
		# An optional level exercises the complete gameplay query with this same test asset.
		var world: CollisionWorld
		if c.has("level"):
			world = CollisionWorld.new()
			world.configure_ground_from_level(c.level)
			world.terrain = t
		var ys: Array = []
		for p in c["points"]:
			var x := float(p[0]) / 256.0
			var z := float(p[1]) / 256.0
			var y := world.ground_height(x, z) if world else t.height_at(x, z)
			ys.append(null if is_nan(y) else y)
		out.append(ys)
	var f := FileAccess.open(a[1], FileAccess.WRITE)
	f.store_string(JSON.stringify(out, "", false, true))
	f.close()
	quit(0)
