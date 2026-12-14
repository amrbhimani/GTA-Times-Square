extends Node3D
## Car showroom: all seven car types in a row on a wet street under TimeOfDay (scenes/car_showroom.tscn).
## The sedan has its driver's door open, the cruiser its light bar on, the hatch its hazards; every car has its headlamps
## lit (they only show at night: in daylight nobody drives with lamps on). Render with tools/shot.gd:
##   godot --path godot --script res://tools/shot.gd -- --scene res://scenes/car_showroom.tscn --tod night \
##         --cam -6,2.2,16,0,0.8,0 --out shots/cars_night.png
## `--cars a,b,c` limits the row, `--rev` shows the rear (brake lamps on).
## `-- --capture <dir> ...` runs CarCapture (scripts/vehicles/car_capture.gd): review views, a driving sequence, a perf count.

const STREET := {"axis": "x", "c": 4.0, "half": 20.0}
const TYPES := ["sedan", "hatch", "suv", "pickup", "taxi", "cruiser", "supercar"]
const COLORS := {"sedan": 5, "hatch": 9, "suv": 4, "pickup": 7, "taxi": 12, "cruiser": 13, "supercar": 14}

var tod: TimeOfDay
var sys: VehicleSys
var cars: Array[Vehicle] = []
var spacing: float = 6.2
var audio: AudioMixer
var _check_frames: int = -1
var _stage2: bool = false
## true while CarCapture steps the cars itself (its --perf timing)
var manual_update: bool = false

func _ready() -> void:
	MaterialLibrary.set_streets([STREET])
	tod = TimeOfDay.new()
	tod.name = "TimeOfDay"
	tod.start_preset = "night"
	add_child(tod)
	sys = VehicleSys.new(CollisionWorld.new())
	var road := PlaneMesh.new()
	road.size = Vector2(120, 40)
	var m := MeshInstance3D.new()
	m.mesh = road
	m.material_override = MaterialLibrary.get_material("asphalt_wet")
	m.position = Vector3(0, 0, 4)
	m.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	add_child(m)
	_spawn(TYPES, false)
	var cam := Camera3D.new()      # (also the audio listener; tools/shot.gd brings its own and takes over)
	cam.name = "Cam"
	add_child(cam)
	cam.look_at_from_position(Vector3(0, 6, 40), Vector3(0, 0.7, 0))
	cam.fov = 40.0
	cam.make_current()
	# audio: the cruiser's siren (Doppler-free, it is parked) and radio; `-- --audio-check` prints what plays and quits
	audio = AudioMixer.new()
	audio.name = "Audio"
	add_child(audio)
	audio.bind_sys(sys)
	if "--audio-check" in OS.get_cmdline_user_args():
		_check_frames = 150
	if "--capture" in OS.get_cmdline_user_args():
		var cc: Node = preload("res://scripts/vehicles/car_capture.gd").new()
		cc.name = "Capture"
		add_child(cc)
		cc.start(self, sys, tod, OS.get_cmdline_user_args())

func _spawn(types: Array, rear: bool) -> void:
	for c in cars:
		sys.remove(c)
		c.queue_free()
	cars.clear()
	var x0 := -(types.size() - 1) * spacing / 2.0
	for i in types.size():
		var t: String = types[i]
		var v := Vehicle.create(sys, t, x0 + i * spacing, 0.0, (PI if rear else 0.0) + 0.5, COLORS.get(t, 0), true)
		add_child(v)
		v.lights({"head": true})
		if rear:
			v.lights({"brake": true})
		if t == "sedan":
			v.set_door("L", 1.0)
		if t == "cruiser":
			v.lights({"siren": true})
		if t == "hatch":
			v.lights({"hazard": true})
		cars.append(v)

func shot_ready(args: Dictionary) -> void:
	if args.has("cars") or args.has("rev"):
		var ty: Array = String(args.get("cars", ",".join(TYPES))).split(",") if args.has("cars") else TYPES
		_spawn(ty, args.has("rev"))

func _process(dt: float) -> void:
	if not manual_update:
		sys.update(dt)
	if _check_frames > 0:
		_check_frames -= 1
		if _check_frames == 0:
			print(audio.describe())
			print("bus peaks (dB): ", audio.bus_peaks())
			if not _stage2:
				_stage2 = true
				print("-- wanted 5 + rain")
				audio.on_wanted(5, 0)
				audio.force_rain(1.0)
				_check_frames = 300
				return
			get_tree().quit()
