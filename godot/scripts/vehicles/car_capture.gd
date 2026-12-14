class_name CarCapture
extends Node
## Visual review of the cars (started by scenes/car_showroom.tscn when `--capture <dir>` is among the user args). Saves PNGs of
## the views a player actually sees, frame sequences of one car being driven, and a draw-call / primitive / CPU count:
##
##   godot --path godot --fixed-fps 30 res://scenes/car_showroom.tscn -- --capture shots/vehicle_overhaul/after \
##         --tod midday [--cars taxi,sedan] [--views] [--seq] [--perf] [--size 1280x720]
##
## --views  per car type: chase (rear three-quarter, 6.5 m), side, front three-quarter, wheel close-up, cabin through the
##          side glass, and a traffic distance view (30 m). Files <dir>/<tod>_<type>_<view>.png
## --seq    one car (the first of --cars) driven by a fixed script on a test strip with a kerb and a wall: door open and close
##          (getting in), launch, hard braking, a corner, a handbrake turn, a kerb strike, a crash into the wall, getting out.
##          A chase camera follows; frames every 0.25 s go to <dir>/<tod>_seq_<type>_<nnn>.png with the phase printed.
## --perf   24 driven cars spread 6..90 m in front of the camera (the traffic case of the frame budget): prints draw calls,
##          primitives and the mean CPU time of VehicleSys.update over 120 frames.
## The driving sequence steps the cars itself (1/30 s per captured frame), so it is the same however slow the machine is.

const VIEWS := {
	# name: [camera offset in the car frame (+X left, +Z forward), look-at in the car frame, fov]
	"chase": [Vector3(1.6, 2.05, -6.4), Vector3(0.0, 0.85, 0.6), 57.0],
	"side": [Vector3(-5.6, 1.15, 0.2), Vector3(0.0, 0.7, 0.0), 50.0],
	"front": [Vector3(-3.4, 1.35, 4.6), Vector3(0.0, 0.7, 0.2), 50.0],
	"wheel": [Vector3(-2.2, 0.55, 2.6), Vector3(-0.9, 0.38, 1.4), 40.0],
	"cabin": [Vector3(-1.75, 1.45, 0.9), Vector3(0.2, 0.95, 0.4), 55.0],
	"rear": [Vector3(-2.4, 1.2, -4.6), Vector3(0.0, 0.75, -1.8), 45.0],
	"traffic": [Vector3(-7.0, 2.6, 30.0), Vector3(0.0, 0.8, 0.0), 45.0],
}

## the showroom's paint per type (palette index)
const COLOR_OF := {"sedan": 5, "hatch": 9, "suv": 4, "pickup": 7, "taxi": 12, "cruiser": 13, "supercar": 14}

var host: Node3D
var sys: VehicleSys
var tod: TimeOfDay
var cam: Camera3D
var out_dir: String = "shots/vehicle_overhaul"
var tod_name: String = "midday"
var types: Array = []
var _args: Dictionary = {}

func start(p_host: Node3D, p_sys: VehicleSys, p_tod: TimeOfDay, args: PackedStringArray) -> void:
	host = p_host
	sys = p_sys
	tod = p_tod
	_args = _parse(args)
	out_dir = String(_args.get("capture", out_dir))
	tod_name = String(_args.get("tod", "midday"))
	types = String(_args.get("cars", "sedan,hatch,suv,pickup,taxi,cruiser,supercar")).split(",")
	if _args.has("size"):
		var p := String(_args["size"]).split("x")
		get_window().size = Vector2i(int(p[0]), int(p[1]))
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path("res://" + out_dir))
	tod.set_preset(tod_name)
	cam = Camera3D.new()
	cam.name = "CaptureCam"
	host.add_child(cam)
	cam.make_current()
	_run.call_deferred()

static func _parse(a: PackedStringArray) -> Dictionary:
	var d := {}
	var i := 0
	while i < a.size():
		var k := a[i]
		if k.begins_with("--"):
			k = k.substr(2)
			if i + 1 < a.size() and not a[i + 1].begins_with("--"):
				d[k] = a[i + 1]
				i += 1
			else:
				d[k] = true
		i += 1
	return d

func _frames(n: int) -> void:
	for i in n:
		await get_tree().process_frame

func _save(name: String) -> void:
	await RenderingServer.frame_post_draw
	var img := get_viewport().get_texture().get_image()
	var path := ProjectSettings.globalize_path("res://" + out_dir + "/" + name + ".png")
	img.save_png(path)

func _clear() -> void:
	# (a parked car leaves a collision box and a target behind unless they are taken out with it)
	for v in sys.vehicles.duplicate():
		if v.box != null:
			sys.collision.remove(v.box)
			v.box = null
		if v.target != null:
			sys.collision.remove_target(v.target)
			v.target = null
		sys.remove(v)
		v.queue_free()

func _run() -> void:
	await _frames(3)
	_clear()
	if _args.has("views"):
		await _views()
	if _args.has("seq"):
		await _seq(String(types[0]))
	if _args.has("perf"):
		await _perf()
	print("[capture] done")
	get_tree().quit()

# ---- still views -------------------------------------------------------------------------------------

func _place_cam(v: Vehicle, view: Array) -> void:
	var o: Vector3 = view[0]
	var t: Vector3 = view[1]
	cam.fov = float(view[2])
	cam.look_at_from_position(v.to_world(o.x, o.y, o.z), v.to_world(t.x, t.y, t.z))

func _views() -> void:
	for t in types:
		var v := Vehicle.create(sys, t, 0.0, 0.0, 0.0, int(COLOR_OF.get(t, 0)), false)
		host.add_child(v)
		v.lights({"head": true})
		v.controls.handbrake = true
		# a little steering lock so the front wheels show they turn
		v.controls.steer = 0.35
		await _frames(20)
		for view in VIEWS:
			_place_cam(v, VIEWS[view])
			await _frames(8)
			await _save("%s_%s_%s" % [tod_name, t, view])
		_clear()
		await _frames(2)

# ---- driving sequence --------------------------------------------------------------------------------

## the test strip: the car starts at z = 0 facing +Z; a kerb runs under its left wheels from z = 150, a wall stands at z = 230
const KERB := {"minX": 0.15, "maxX": 6.0, "minZ": 150.0, "maxZ": 175.0, "y": 0.15}
const WALL_Z := 232.0

func _strip() -> void:
	sys.collision.ground_rects.append(KERB)
	var kerb := MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = Vector3(KERB.maxX - KERB.minX, KERB.y, KERB.maxZ - KERB.minZ)
	kerb.mesh = bm
	kerb.position = Vector3((KERB.minX + KERB.maxX) / 2.0, KERB.y / 2.0, (KERB.minZ + KERB.maxZ) / 2.0)
	var km := StandardMaterial3D.new()
	km.albedo_color = Color(0.55, 0.55, 0.53)
	km.roughness = 0.9
	kerb.material_override = km
	host.add_child(kerb)
	sys.collision.add_box({"minX": -8.0, "maxX": 8.0, "minZ": WALL_Z, "maxZ": WALL_Z + 1.0, "y0": 0.0, "y1": 2.0, "tag": "building"})
	var wall := MeshInstance3D.new()
	var wm := BoxMesh.new()
	wm.size = Vector3(16.0, 2.0, 1.0)
	wall.mesh = wm
	wall.position = Vector3(0.0, 1.0, WALL_Z + 0.5)
	var wmat := StandardMaterial3D.new()
	wmat.albedo_color = Color(0.4, 0.33, 0.25)
	wall.material_override = wmat
	host.add_child(wall)
	var road := PlaneMesh.new()
	road.size = Vector2(60, 400)
	var r := MeshInstance3D.new()
	r.mesh = road
	r.material_override = MaterialLibrary.get_material("asphalt_wet")
	r.position = Vector3(0, -0.001, 120)
	host.add_child(r)

## [until t, throttle, brake, steer, handbrake, phase] (the controls hold until `t` seconds)
const SCRIPT := [
	[1.6, 0.0, 0.0, 0.0, true, "get in"],
	[5.6, 1.0, 0.0, 0.0, false, "launch"],
	[7.4, 0.0, 1.0, 0.0, false, "hard brake"],
	[9.4, 0.7, 0.0, 0.7, false, "corner left"],
	[11.0, 0.5, 0.0, -0.6, false, "corner right"],
	[12.6, 0.3, 0.0, 0.9, true, "handbrake"],
	[13.6, 0.0, 1.0, 0.0, false, "stop"],
	[16.0, 0.6, 0.0, 0.0, false, "kerb run-up"],
	[19.5, 0.6, 0.0, 0.0, false, "kerb strike"],
	[23.0, 0.8, 0.0, 0.0, false, "to the wall"],
	[25.0, 0.0, 1.0, 0.0, true, "after the crash"],
	[27.0, 0.0, 1.0, 0.0, true, "get out"],
]

func _seq(t: String) -> void:
	_strip()
	sys.vehicle_hit.connect(func(v: Vehicle, speed: float, other: Vehicle, pos: Vector3, _n: Vector3) -> void:
		print("[capture] hit %s at %.1f m/s, other %s, at (%.1f, %.1f, %.1f)" % [v.type, speed, other.type if other else "-", pos.x, pos.y, pos.z]))
	var v := Vehicle.create(sys, t, 0.0, 0.0, 0.0, int(COLOR_OF.get(t, 0)), false)
	host.add_child(v)
	v.lights({"head": true})
	var ch := Vector3.ZERO
	var time := 0.0
	var frame := 0
	var next_shot := 0.0
	var dt := 1.0 / 30.0             # (run with --fixed-fps 30)
	var row := 0
	var kerb_reset := false
	host.set("manual_update", true)
	var dummy := Node.new()          # stands in for a driver (Vehicle.driver only needs an Object)
	host.add_child(dummy)
	if v.has_method("play_door"):
		v.call("play_door", "L", "enter")     # getting in: open, he climbs in, it swings shut
	v.driver = dummy
	var cam_yaw := v.heading
	while row < SCRIPT.size():
		var s: Array = SCRIPT[row]
		if time >= float(s[0]):
			row += 1
			if row < SCRIPT.size() and String(SCRIPT[row][5]) == "kerb run-up" and not kerb_reset:
				# line the car up for the kerb strike: straight down the strip at x = 0, 25 m short of the kerb
				kerb_reset = true
				v.pos = Vector3(-0.4, 0.0, KERB.minZ - 45.0)
				v.heading = 0.0
				v.ph.vx = 0.0
				v.ph.vy = 0.0
				v.ph.r = 0.0
				cam_yaw = 0.0
			if row < SCRIPT.size() and String(SCRIPT[row][5]) == "get out":
				v.driver = null
			continue
		v.controls.throttle = float(s[1])
		v.controls.brake = float(s[2])
		v.controls.steer = float(s[3])
		v.controls.handbrake = bool(s[4])
		v.lights({"brake": float(s[2]) > 0.0 or bool(s[4])})
		# chase camera: behind the car on a damped boom
		cam_yaw = lerp_angle(cam_yaw, v.heading, 1.0 - exp(-dt * 4.0))
		var back := Vector3(sin(cam_yaw), 0.0, cos(cam_yaw))
		var want := v.pos - back * 6.2 + Vector3(0.0, 2.0, 0.0)
		ch = want if frame == 0 else ch.lerp(want, 1.0 - exp(-dt * 8.0))
		cam.fov = 57.0
		cam.look_at_from_position(ch, v.pos + back * 1.2 + Vector3(0.0, 0.9, 0.0))
		sys.update(dt)                    # (stepped here, not by the showroom: a slow PNG save must not let the car run on)
		await get_tree().process_frame
		time += dt
		frame += 1
		if time >= next_shot:
			next_shot += float(_args.get("every", 0.25))
			print("[capture] seq %03d t=%5.2f %-15s z %6.1f %5.1f km/h steer %5.2f pitch %6.3f roll %6.3f door %.2f" % [
				frame, time, s[5], v.pos.z, v.speed * 3.6, v.ph.steer, v.pitch, v.roll + v.rock, v.door_a["L"]])
			if not _args.has("nosave"):
				await _save("%s_seq_%s_%03d" % [tod_name, t, int(round(time * 4.0))])
	host.set("manual_update", false)
	await _frames(2)

# ---- performance -------------------------------------------------------------------------------------

func _perf() -> void:
	cam.fov = 55.0
	cam.look_at_from_position(Vector3(0, 2.2, -8), Vector3(0, 1.0, 30))
	var n := 0
	var rng := RandomNumberGenerator.new()
	rng.seed = 11
	while n < 24:
		var t: String = ["sedan", "hatch", "suv", "pickup", "taxi", "cruiser", "sedan", "taxi"][n % 8]
		var z := 6.0 + n * 3.6
		var x := (float(n % 4) - 1.5) * 3.4
		var v := Vehicle.create(sys, t, x, z, 0.0, n % 12, false)
		host.add_child(v)
		v.lights({"head": true})
		v.controls.throttle = 0.0
		v.ph.vx = 0.0
		n += 1
	host.set("manual_update", true)        # this loop steps the cars and times it
	await _frames(40)
	var us := 0
	var frames := 120
	var dc := 0
	var prims := 0
	for i in frames:
		var t0 := Time.get_ticks_usec()
		sys.update(1.0 / 60.0)
		us += Time.get_ticks_usec() - t0
		await get_tree().process_frame
		dc += RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_DRAW_CALLS_IN_FRAME)
		prims += RenderingServer.get_rendering_info(RenderingServer.RENDERING_INFO_TOTAL_PRIMITIVES_IN_FRAME)
	print("[capture] perf 24 cars: draw calls %d  primitives %d  VehicleSys.update %.3f ms (mean of %d frames)" % [
		dc / frames, prims / frames, us / 1000.0 / frames, frames])
	await _save("%s_perf" % tod_name)
