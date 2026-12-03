extends SceneTree
## Screenshot CLI. Runs windowed (the headless driver has no renderer on macOS), renders N frames so shaders compile and
## SSR / SSAO / glow settle, saves the viewport and quits.
##
##   godot --path godot --script res://tools/shot.gd -- --scene res://scenes/material_preview.tscn \
##         --cam 0,3,12,0,0.5,0 [--fov 55] [--tod dusk|night|sunset|midday] [--frames 30] [--out shots/name.png] [--size 1600x900]
##   pnpm godot:shot -- --scene ... (same)
##
## Options
##   --scene <res://...tscn>   scene to load (default res://scenes/main.tscn)
##   --cam x,y,z,tx,ty,tz      camera position and look-at target (metres)
##   --shot <name>             instead of --cam: a named shot from res://data/level.json "shots" ({cam, target, fov})
##   --fov <deg>               vertical field of view (default 55)
##   --tod <preset>            night | sunset | midday (aliases dusk, day): applies it to the scene's TimeOfDay node
##                             (adds one if the scene has none)
##   --ssr 0|1 --ssao 0|1 --glow 0|1 --fog 0|1 --post 0|1   debug switches for the look
##   --wet <0..1>              override wetness     --rain <0..1>  rain amount (ripples)
##   --frames <n>              frames to wait before capture (default 30)
##   --out <path>              png path; relative paths are under the project dir (default shots/shot.png)
##   --size WxH                window / image size (default 1600x900)
##   --no-camera               keep the scene's own current Camera3D (do not add one)
##   --keep                    do not quit after saving (for looking at the scene)
## A scene may define `func shot_ready(args: Dictionary)` to react to the options (e.g. pick what to show).

var _args: Dictionary = {}
var _frames_left: int = 30
var _out: String = "shots/shot.png"
var _cam: Camera3D
var _scene_root: Node
var _keep := false
var _ready_to_count := false

func _initialize() -> void:
	_args = _parse(OS.get_cmdline_user_args())
	var size := Vector2i(1600, 900)
	if _args.has("size"):
		var p: PackedStringArray = String(_args["size"]).split("x")
		if p.size() == 2:
			size = Vector2i(int(p[0]), int(p[1]))
	root.size = size
	DisplayServer.window_set_size(size)
	_frames_left = int(_args.get("frames", 30))
	_out = String(_args.get("out", "shots/shot.png"))
	_keep = _args.has("keep")

	var scene_path := String(_args.get("scene", "res://scenes/main.tscn"))
	var packed := load(scene_path) as PackedScene
	if packed == null:
		push_error("[shot] cannot load scene " + scene_path)
		quit(1)
		return
	if _args.has("dbg"):
		MaterialLibrary.debug_mode = int(_args["dbg"])
	_scene_root = packed.instantiate()
	root.add_child(_scene_root)
	await process_frame          # let the scene's _ready run (SceneTree has not started yet inside _initialize)

	# time of day
	var tod := _find_tod(_scene_root)
	if _args.has("tod"):
		if tod == null:
			tod = TimeOfDay.new()
			tod.start_preset = String(_args["tod"])
			root.add_child(tod)
		else:
			tod.set_preset(String(_args["tod"]))
	if _args.has("wet") and tod:
		tod.set_wetness_override(float(_args["wet"]))
	elif _args.has("wet"):
		MaterialLibrary.set_wetness(float(_args["wet"]))
	if _args.has("rain"):
		MaterialLibrary.set_rain(float(_args["rain"]))
	if tod and tod.env:
		# debug switches: --ssr 0, --ssao 0, --glow 0, --fog 0, --post 0
		if _args.has("ssr"): tod.env.ssr_enabled = _args["ssr"] != "0"
		if _args.has("ssao"): tod.env.ssao_enabled = _args["ssao"] != "0"
		if _args.has("glow"): tod.env.glow_enabled = _args["glow"] != "0"
		if _args.has("fog"): tod.env.fog_enabled = _args["fog"] != "0"
		if _args.has("post") and tod.post: tod.post.enabled = _args["post"] != "0"
	if _scene_root.has_method("shot_ready"):
		_scene_root.call("shot_ready", _args)

	# camera
	if not _args.has("no-camera"):
		var cam_def := _camera_def()
		if not cam_def.is_empty():
			_cam = Camera3D.new()
			_cam.name = "ShotCamera"
			_cam.fov = float(cam_def.get("fov", _args.get("fov", 55.0)))
			_cam.far = 3000.0
			_cam.near = 0.1
			root.add_child(_cam)
			_cam.look_at_from_position(cam_def["pos"], cam_def["target"], Vector3.UP)
			_cam.make_current()
	_ready_to_count = true
	print("[shot] scene=%s frames=%d out=%s size=%s" % [scene_path, _frames_left, _out, str(size)])

func _process(_dt: float) -> bool:
	if not _ready_to_count:
		return false
	_frames_left -= 1
	if _frames_left > 0:
		return false
	_save()
	if _keep:
		return false
	quit(0)
	return true

func _save() -> void:
	var img := root.get_texture().get_image()
	var path := _out
	if not path.is_absolute_path() and not path.begins_with("res://") and not path.begins_with("user://"):
		path = ProjectSettings.globalize_path("res://").path_join(path)
	DirAccess.make_dir_recursive_absolute(path.get_base_dir())
	var err := img.save_png(path)
	if err == OK:
		print("[shot] saved ", path, " ", img.get_size())
	else:
		push_error("[shot] could not save %s (error %d)" % [path, err])

func _find_tod(n: Node) -> TimeOfDay:
	if n is TimeOfDay:
		return n
	for c in n.get_children():
		var r := _find_tod(c)
		if r:
			return r
	return null

func _camera_def() -> Dictionary:
	if _args.has("cam"):
		var v: PackedStringArray = String(_args["cam"]).split(",")
		if v.size() >= 6:
			return {"pos": Vector3(float(v[0]), float(v[1]), float(v[2])), "target": Vector3(float(v[3]), float(v[4]), float(v[5])), "fov": float(_args.get("fov", 55.0))}
	if _args.has("shot"):
		var f := FileAccess.open("res://data/level.json", FileAccess.READ)
		if f:
			var lvl: Variant = JSON.parse_string(f.get_as_text())
			if lvl is Dictionary and lvl.get("shots", {}).has(_args["shot"]):
				var s: Dictionary = lvl["shots"][_args["shot"]]
				var c: Array = s["cam"]
				var t: Array = s["target"]
				return {"pos": Vector3(c[0], c[1], c[2]), "target": Vector3(t[0], t[1], t[2]), "fov": float(s.get("fov", _args.get("fov", 55.0)))}
		push_warning("[shot] unknown shot " + str(_args["shot"]))
	# nothing asked for: use the scene's own camera if it has one
	return {}

func _parse(a: PackedStringArray) -> Dictionary:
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
