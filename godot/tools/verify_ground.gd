extends SceneTree
## Checks CollisionWorld.ground_height / surface_at against the exported street meshes: casts rays straight down onto the
## built `street` group meshes at random points and compares heights. When the level has a terrain it also reports how
## far the real ground (Terrain) is from those meshes, by surface.
##   godot --headless --path godot --script res://tools/verify_ground.gd -- [--n 400]
func _initialize() -> void:
	var n := 400
	var a := OS.get_cmdline_user_args()
	if a.find("--n") >= 0:
		n = int(a[a.find("--n") + 1])
	var manifest: Dictionary = JSON.parse_string(FileAccess.get_file_as_string("res://data/manifest.json"))
	var level: Dictionary = JSON.parse_string(FileAccess.get_file_as_string("res://data/level.json"))
	var cw := CollisionWorld.new()
	cw.configure_ground_from_level(level)
	if level.has("terrain") and cw.terrain == null:
		quit(1)
		return
	var tris: Array = []   # [TriangleMesh, aabb]
	for ch in manifest["chunks"]:
		if ch["group"] != "street" or ch["instances"] != null:
			continue
		var m := load("res://data/built/meshes/%s.res" % ch["id"]) as ArrayMesh
		tris.append(m.generate_triangle_mesh())
	var rng := RandomNumberGenerator.new()
	rng.seed = 7
	var b: Dictionary = level["playable"]
	var stats := {"hit": 0, "ok": 0, "bad": 0}
	var by_surface := {}
	var real_by_surface := {}   # surface -> [real ground - mesh, ...]
	var worst: Array = []
	for i in n:
		var x := rng.randf_range(float(b["minX"]), float(b["maxX"]))
		var z := rng.randf_range(float(b["minZ"]), float(b["maxZ"]))
		var best := -INF
		for t in tris:
			var h: Dictionary = (t as TriangleMesh).intersect_ray(Vector3(x, 3.0, z), Vector3.DOWN)
			if not h.is_empty():
				best = maxf(best, (h["position"] as Vector3).y)
		if best == -INF:
			continue
		stats.hit += 1
		var gy := cw.ground_height(x, z)
		var surf := cw.surface_at(x, z)
		var d := gy - best
		if cw.terrain != null and not is_nan(cw.terrain.height_at(x, z)):
			if not real_by_surface.has(surf):
				real_by_surface[surf] = []
			real_by_surface[surf].append(cw.terrain.height_at(x, z) - best)
		if not by_surface.has(surf):
			by_surface[surf] = {"n": 0, "sum": 0.0, "max": 0.0}
		var e: Dictionary = by_surface[surf]
		e.n += 1
		e.sum += d
		e.max = maxf(e.max, absf(d))
		if absf(d) <= 0.03:
			stats.ok += 1
		else:
			stats.bad += 1
			worst.append([snappedf(absf(d), 0.001), surf, snappedf(x, 0.1), snappedf(z, 0.1), snappedf(gy, 0.001), snappedf(best, 0.001)])
	worst.sort_custom(func(p, q): return p[0] > q[0])
	print("[ground] samples with a mesh hit: %d  within 3 cm: %d  off: %d" % [stats.hit, stats.ok, stats.bad])
	for s in by_surface:
		var e: Dictionary = by_surface[s]
		print("[ground] %-9s n=%d mean(analytic - mesh)=%.4f max|d|=%.4f" % [s, e.n, e.sum / maxf(e.n, 1), e.max])
	for w in worst.slice(0, 12):
		print("[ground] worst  |d|=%s surface=%s x=%s z=%s analytic=%s mesh=%s" % w)
	for s in real_by_surface:
		var ds: Array = real_by_surface[s]
		ds.sort()
		print("[terrain] %-9s n=%d real ground - mesh: min %.2f  median %.2f  max %.2f m" % [s, ds.size(), ds[0], ds[ds.size() / 2], ds[-1]])
	quit()
