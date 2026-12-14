extends SceneTree
## Fixed reference views for judging the look (lighting, sky, post) before and after a change: the game scene with the lead
## and a few cars placed at fixed spots, cameras at fixed positions, the billboard clock frozen, every view at every time of day.
##
##   godot --path godot --always-on-top --script res://tools/look_shots.gd -- --nogame --sync --nocars --set before
##         [--tod night,sunset,midday] [--views a,b] [--frames 45] [extra main.gd args, e.g. --lightscale 0.5]
##
## Writes godot/shots/render_overhaul/<set>/<tod>_<view>.png at 1512x982, half of the 3024x1964 panel the game is played on,
## with the 3D drawn at the scale RenderScale picks for that fullscreen panel (so the upscaling softness per pixel is the
## player's). Windowed and on top: a covered or fullscreen-in-another-space window stops drawing and the tool would stall.
## The game systems (traffic, pedestrians, police) are not running (main.gd --nogame): the views stay the same from run to run.

## Views: camera position, look-at target, vertical fov; `player` = [x, z, heading] of the lead; `car` = [type, x, z, heading, colour].
## Positions are in the game frame (7th Avenue runs along z at x ~ 0, 42nd Street at z ~ 194, 47th Street at z ~ -191).
const VIEWS := {
	"foot": {"cam": [1.2, 2.1, -36.0], "target": [-1.5, 3.2, -75.0], "fov": 60, "player": [0.0, -40.0, PI]},
	"chase": {"cam": [-6.0, 2.6, 52.0], "target": [-6.0, 1.4, 30.0], "fov": 62, "car": ["taxi", -6.0, 45.0, PI, 0]},
	"aim": {"cam": [3.6, 1.8, -16.6], "target": [-5.0, 1.5, -45.0], "fov": 50, "player": [2.6, -20.0, PI + 0.3]},
	"avenue": {"shot": "street_wide"},
	"canyon": {"shot": "crowd"},
	"lead_close": {"cam": [0.3, 1.65, -63.6], "target": [0.0, 1.45, -66.0], "fov": 40, "player": [0.0, -66.0, 0.0]},
	"car_close": {"cam": [8.6, 1.3, -89.0], "target": [5.6, 0.8, -94.5], "fov": 45, "car": ["sedan", 5.6, -95.0, 0.0, 2]},
	"skyline": {"cam": [-4.0, 38.0, 300.0], "target": [0.0, 95.0, -200.0], "fov": 62},
}
## Weapon-effect views (only when named in --views): the lead fires at a parked car and the street (muzzle flash, tracers,
## sparks, dust, casings), or a car burns out after a blast. Events are fired over the last frames before the capture.
const FX_VIEWS := {
	"fx_gun": {"cam": [4.2, 1.8, -15.2], "target": [-2.0, 1.2, -32.0], "fov": 50, "player": [2.6, -19.0, PI + 0.25],
		"car": ["sedan", -2.5, -33.0, 1.3, 3], "fx": "gun"},
	"fx_blast": {"cam": [7.0, 2.4, -8.0], "target": [-3.0, 2.2, -38.0], "fov": 58, "car": ["sedan", -6.0, -40.0, 1.2, 1], "fx": "blast"},
}
## The billboard clock (rf_time) for every view: the same adverts in every run.
const FROZEN_TIME := 21.0
## Half the M2 Pro panel; the 3D scale is the one RenderScale uses fullscreen on the full panel.
const SIZE := Vector2i(1512, 982)
const PANEL := Vector2i(3024, 1964)

var _args: Dictionary = {}
var _main: Node
var _cam: Camera3D
var _cars: Array = []
var _fx: WeaponFx

func _initialize() -> void:
	_args = _parse(OS.get_cmdline_user_args())
	var packed := load("res://scenes/main.tscn") as PackedScene
	_main = packed.instantiate()
	root.add_child(_main)
	root.size = SIZE
	DisplayServer.window_set_size(SIZE)
	_run.call_deferred()

func _run() -> void:
	await process_frame
	var tod: TimeOfDay = _main.tod
	_main.set_process(false)
	_main.render_scale.panel_override = PANEL                  # the tool drives the lead, the cars and the streaming focus itself
	_cam = Camera3D.new()
	_cam.far = 3000.0
	_cam.near = 0.1
	root.add_child(_cam)
	_cam.make_current()
	tod.lead_light.target = _main.player.character
	var set_name := String(_args.get("set", "before"))
	var tods: PackedStringArray = String(_args.get("tod", "night,sunset,midday")).split(",")
	var names: Array = VIEWS.keys() if not _args.has("views") else Array(String(_args["views"]).split(","))
	var frames := int(_args.get("frames", 45))
	var out_dir := ProjectSettings.globalize_path("res://shots/render_overhaul/%s" % set_name)
	DirAccess.make_dir_recursive_absolute(out_dir)
	var levels: Dictionary = _main.level.get("shots", {})
	for t in tods:
		tod.set_preset(t)
		for vn in names:
			var v: Dictionary = VIEWS[vn] if VIEWS.has(vn) else FX_VIEWS[vn]
			if v.has("shot"):
				var s: Dictionary = levels[v["shot"]]
				v = {"cam": s["cam"], "target": s["target"], "fov": s.get("fov", 55)}
			_place(v)
			for i in frames:
				_step(tod)
				if v.has("fx"):
					_fx_event(String(v["fx"]), frames - i)
				await process_frame
			await RenderingServer.frame_post_draw
			var path := "%s/%s_%s.png" % [out_dir, t, vn]
			root.get_texture().get_image().save_png(path)
			print("[look] ", path)
	quit(0)

func _place(v: Dictionary) -> void:
	for c in _cars:
		_main.sys.remove(c)
		c.queue_free()
	_cars.clear()
	var c: Array = v["cam"]
	var tg: Array = v["target"]
	var cam_pos := Vector3(c[0], c[1], c[2])
	_cam.fov = float(v.get("fov", 55))
	_cam.look_at_from_position(cam_pos, Vector3(tg[0], tg[1], tg[2]), Vector3.UP)
	var pl: Player = _main.player
	if v.has("player"):
		var p: Array = v["player"]
		pl.spawn_at(float(p[0]), float(p[1]), float(p[2]))
	else:                                     # out of the picture, just behind the camera
		var back := -_cam.global_basis.z * -2.0
		pl.spawn_at(cam_pos.x + back.x, cam_pos.z + back.z, 0.0)
	if v.has("car"):
		var cd: Array = v["car"]
		var car := Vehicle.create(_main.sys, String(cd[0]), float(cd[1]), float(cd[2]), float(cd[3]), int(cd[4]), true)
		_main.add_child(car)
		_cars.append(car)
	_main.streamer.focus = cam_pos

## Fire the view's weapon effects `left` frames before the capture.
func _fx_event(kind: String, left: int) -> void:
	if _fx == null:
		_fx = WeaponFx.new()
		root.add_child(_fx)
		_fx._init_resources()
	var pl: Player = _main.player
	if kind == "gun" and left <= 13 and left % 3 == 1:
		var car: Vehicle = _cars[0]
		var hand := pl.character.global_position + Vector3(0, 1.4, 0)
		var aim := (car.pos + Vector3(0.0, 0.8, 0.0) - hand).normalized()
		var mz := hand + aim * 0.75
		_fx._on_muzzle(mz, aim)
		_fx._on_shot(mz, aim, "rifle", 1.0, 1.0)
		var hits := [car.pos + Vector3(0.6, 0.9, 0.0), car.pos + Vector3(-2.5, 0.02, 2.2), car.pos + Vector3(1.4, 0.02, 3.5)]
		var h: Vector3 = hits[(left / 3) % hits.size()]
		_fx._on_tracer(mz, h)
		if h.y > 0.5:
			_fx._on_impact(h, -aim, "metal")
		else:
			_fx._on_impact(h, Vector3.UP, "asphalt")
	elif kind == "blast":
		if left == 44:
			_fx._on_wreck(_cars[0])
		if left == 8:
			_fx._on_explosion(Vector3(-1.0, 0.3, -30.0), 8.0, "launcher", false)

func _step(tod: TimeOfDay) -> void:
	var dt := 1.0 / 30.0
	tod._time = FROZEN_TIME
	var pl: Player = _main.player
	pl.begin_frame(dt)
	pl.update(dt)
	_main.sys.update(dt)
	pl.end_frame()
	_main.streamer.focus = _cam.global_position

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
