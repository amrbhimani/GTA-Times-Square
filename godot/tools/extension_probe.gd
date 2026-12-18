extends SceneTree
## Run after exporting a north extension. Check a vehicle-width corridor along each
## generated road and across the old closures on the connecting avenues.
## godot --headless --path godot --script res://tools/extension_probe.gd

func _initialize() -> void:
	var level: Dictionary = JSON.parse_string(FileAccess.get_file_as_string("res://data/level.json"))
	var world := CollisionWorld.new()
	if world.load_json("res://data/collision.json") <= 0:
		push_error("Export the world before checking collisions")
		quit(1)
		return
	world.configure_ground_from_level(level)
	var seam := INF
	var rows := 0
	for s in level.streets:
		if s.axis == "x":
			if s.has("sourceIds"):
				rows += 1
			else:
				seam = minf(seam, s.c)
	if rows == 0 or not is_finite(seam) or world.terrain == null:
		push_error("Missing grid extension, seam or terrain")
		quit(1)
		return
	var bad := 0
	var samples := 0
	for s in level.streets:
		var across: bool = s.axis == "x"
		if across and not s.has("sourceIds"):
			continue
		var start: float = s.from if across else level.playable.minZ + 5.0
		var end: float = level.playable.maxX - 3.0 if across else seam
		for i in range(ceili(start),floori(end)):
			var x: float = i if across else s.c
			var z: float = s.c if across else i
			var y := world.ground_height(x,z)
			var hit := world.resolve_circle(Vector2(x,z),1.0,y)
			if hit.hit or not is_finite(y) or world.surface_at(x,z) != "road":
				if bad < 8:
					print("Blocked ",s.id," ", x, ", ",z," ",hit.tag)
				bad += 1
			samples += 1
	print("Checked ",samples," road positions, ",bad," blocked")
	quit(1 if bad or samples == 0 else 0)
