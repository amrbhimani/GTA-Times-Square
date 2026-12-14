extends SceneTree
## Scripted drives for measuring the AudioMixer's output (no player, no input: the car's controls are set directly, a camera is the
## listener). Record the master mix with Godot's movie writer and analyse the WAV (tools/audio_analyse.py):
##   godot --path godot --resolution 320x180 --write-movie /tmp/x.avi --script res://tools/audio_rec.gd -- --scn=drive [--log=/tmp/x.csv] [--music]
## Scenarios (all deterministic: --write-movie runs at a fixed 60 fps):
##   drive    sedan, chase camera 6 m behind: 3 s idle, full throttle 14 s, lift-off 5 s, throttle 4 s, hard brake 3 s, idle 3 s,
##            then hold 50 km/h for 8 s
##   classes  hatch, sedan, suv, pickup, cruiser, supercar in turn: 2 s idle, 8 s full throttle, 3 s lift-off (chase camera)
##   passby   listener at the kerb 4 m from the lane: a sedan passes at 50 km/h, then an suv at 90 km/h, then a supercar at 120 km/h
##   events   the mix: 3 s of bed alone, a run to 80 km/h, a handbrake turn, a stop, door open / close, impacts at 3 / 8 / 15 / 25 m/s,
##            pistol shots at 8 m and 40 m, footsteps, the player's rifle, a rocket blast 40 m away; music on
##   voices   every variation of the recorded one-shots (tools/audio-recorded: police shouts, hurt voices, screams, crashes, skids)
##            in round-robin order, one every VOICE_STEP s, 6 m in front of the listener
## The log is one CSV line per frame: t, speed m/s, throttle, brake, handbrake, engine revs 0..1, load, attenuation, firing Hz, rpm,
## gear, rear / front slip angle (rad), screech level, the mixer's smoothed car-audio cost (us per frame).

const DT := 1.0 / 60.0
const VOICE_SOUNDS := ["police_shout", "person_hit_voice", "scream", "crash_heavy", "crash_light", "tire_skid"]
const VOICE_STEP := 2.4     # s between two sounds of the voices scenario (the longest recording is 3.0 s with its tail)

var scn := "drive"
var log_path := ""
var world: Node3D
var cam: Camera3D
var col: CollisionWorld
var sys: VehicleSys
var mixer: AudioMixer
var car: Vehicle = null
var t := 0.0
var rows: PackedStringArray = []
var script_end := 40.0
var _cls_i := -1
var _fired := {}
var solo := ""     # --solo=Engines|Road|Ambience|...: mute every other leaf bus (stems for the loudness balance)

func _initialize() -> void:
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--scn="):
			scn = a.substr(6)
		elif a.begins_with("--log="):
			log_path = a.substr(6)
		elif a.begins_with("--solo="):
			solo = a.substr(7)
	Vehicle.use_car_model = false
	world = Node3D.new()
	root.add_child(world)
	col = CollisionWorld.new()
	sys = VehicleSys.new(col)
	sys.set_bounds(-2000.0, -2000.0, 2000.0, 2000.0)
	cam = Camera3D.new()
	world.add_child(cam)
	cam.current = true
	mixer = AudioMixer.new()
	mixer.auto_music = "--music" in OS.get_cmdline_user_args()
	world.add_child(mixer)
	mixer.bind_sys(sys)
	mixer.bind_events(GameEvents.instance())
	match scn:
		"drive":
			script_end = 40.0
			_spawn("sedan", 0.0, 0.0)
			mixer.in_car = true
		"classes":
			script_end = 6 * 13.0
		"passby":
			script_end = 30.0
		"events":
			script_end = 35.0
			_spawn("sedan", 0.0, 0.0)
			mixer.in_car = true
		"voices":
			script_end = 1.0 + VOICE_STEP * _voice_list().size() + 2.0
	rows.append("t,speed,throttle,brake,handbrake,rate,load,att,firing_hz,rpm,gear,slip_r,slip_f,screech,car_usec")

func _spawn(type: String, x: float, z: float, speed: float = 0.0) -> Vehicle:
	if car != null:
		sys.remove(car)
		car.queue_free()
	car = Vehicle.create(sys, type, x, z, 0.0, 2, false)
	world.add_child(car)
	car.ph.vx = speed
	car.speed = speed
	mixer.focus_vehicle = car if scn != "passby" else null
	return car

func _hold(v: Vehicle, kmh: float) -> void:
	var err := kmh / 3.6 - v.speed
	v.controls.throttle = clampf(0.25 + err * 0.4, 0.0, 1.0)
	v.controls.brake = clampf(-err * 0.3, 0.0, 1.0)

func _once(key: String) -> bool:
	if _fired.has(key):
		return false
	_fired[key] = true
	return true

func _process(_delta: float) -> bool:
	var dt := DT
	if solo != "" and t == 0.0:
		# every leaf bus but the solo one is muted (one-shots straight on SFX still play: the drive scenarios have almost none)
		for bus in ["Engines", "Road", "Ambience", "Music", "SFXWet"]:
			if bus != solo:
				var i := AudioServer.get_bus_index(bus)
				if i < 0:
					push_error("no bus " + bus)
				AudioServer.set_bus_mute(i, true)
	match scn:
		"drive":
			var c := car.controls
			c.throttle = 0.0
			c.brake = 0.0
			if t >= 3.0 and t < 17.0:
				c.throttle = 1.0
			elif t >= 22.0 and t < 26.0:
				c.throttle = 1.0
			elif t >= 26.0 and t < 29.0:
				c.brake = 1.0
			elif t >= 32.0:
				_hold(car, 50.0)
			_chase()
		"classes":
			var types := ["hatch", "sedan", "suv", "pickup", "cruiser", "supercar"]
			var i := int(t / 13.0)
			if i != _cls_i and i < types.size():
				_cls_i = i
				_spawn(types[i], 0.0, 0.0)
				mixer.in_car = true
			var u := fmod(t, 13.0)
			car.controls.throttle = 1.0 if (u >= 2.0 and u < 10.0) else 0.0
			_chase()
		"passby":
			# lane along +z at x = 0, listener at the kerb x = 4 m, ear height 1.6 m, looking across the road
			cam.global_position = Vector3(4.0, 1.6, 0.0)
			cam.look_at(Vector3(0.0, 1.0, 0.0))
			if t < 0.02 and _once("p1"):
				_spawn("sedan", 0.0, -110.0, 50.0 / 3.6)
			elif t >= 10.0 and _once("p2"):
				_spawn("suv", 0.0, -190.0, 90.0 / 3.6)
			elif t >= 19.0 and _once("p3"):
				_spawn("supercar", 0.0, -260.0, 120.0 / 3.6)
			_hold(car, 50.0 if t < 10.0 else (90.0 if t < 19.0 else 120.0))
		"events":
			var c := car.controls
			c.throttle = 0.0
			c.brake = 0.0
			c.handbrake = false
			c.steer = 0.0
			if t < 3.0:
				car.parked = true      # bed alone: a parked car makes no engine sound
			elif t < 3.1:
				car.parked = false
			if t >= 3.5 and t < 10.0:
				c.throttle = 1.0
			elif t >= 10.0 and t < 11.8:
				c.handbrake = true
				c.steer = 0.7
			elif t >= 11.8 and t < 14.0:
				c.brake = 1.0
			if t >= 3.0 and t < 15.0:
				_chase()
			else:
				cam.global_position = car.pos + Vector3(6.0, 1.6, 0.0)
				cam.look_at(car.pos + Vector3(0, 1, 0))
			var p := car.pos
			if t >= 15.0 and _once("door"):
				car.parked = true
				mixer._on_exit(car)
			var hits := [[17.0, 3.0], [18.5, 8.0], [20.0, 15.0], [21.5, 25.0]]
			for h in hits:
				if t >= h[0] and _once("hit%s" % h[0]):
					sys.emit_hit(car, h[1], null, p + Vector3(0, 0.5, 2.0), Vector3.BACK)
			if t >= 23.5 and _once("shot8"):
				GameEvents.instance().shot.emit(cam.global_position + Vector3(0, 0, 8.0), Vector3.FORWARD, "cop")
			if t >= 25.0 and _once("shot40"):
				GameEvents.instance().shot.emit(cam.global_position + Vector3(0, 0, 40.0), Vector3.FORWARD, "cop")
			for k in 6:
				if t >= 26.5 + k * 0.5 and _once("step%d" % k):
					GameEvents.instance().footstep.emit(cam.global_position + Vector3(0.3, -1.6, 0.5), false)
			if t >= 30.0 and _once("rifle"):
				GameEvents.instance().weapon.emit("rifle")
				GameEvents.instance().shot.emit(cam.global_position + Vector3(0.3, 0.0, 0.6), Vector3.FORWARD, "player")
			if t >= 31.5 and _once("blast"):
				# (game_session forwards weapons.sfx: a rocket's blast is "blast_outdoor" at gain 7.5)
				mixer.play("blast_outdoor", {"pos": cam.global_position + Vector3(0.0, 0.0, 40.0), "gain": 7.5})
		"voices":
			cam.global_position = Vector3(0.0, 1.6, 0.0)
			cam.look_at(Vector3(0.0, 1.6, -6.0))
			var list := _voice_list()
			var k := int((t - 1.0) / VOICE_STEP)
			if t >= 1.0 and k < list.size() and _once("voice%d" % k):
				print("[voices] %.2f s %s" % [t, list[k]])
				mixer.play(list[k], {"pos": Vector3(0.0, 1.6, -6.0)})
	sys.update(dt)
	_log()
	t += dt
	if t >= script_end:
		_save()
		return true
	return false

## every variation of every recorded sound, in the order the mixer's round robin plays them
## (read from audio.json: the mixer loads it in its own _ready, after this scenario is set up)
func _voice_list() -> Array[String]:
	var idx: Dictionary = JSON.parse_string(FileAccess.get_file_as_string(AudioMixer.DATA + "audio.json"))
	var out: Array[String] = []
	for n in VOICE_SOUNDS:
		for i in (idx["oneshots"][n]["variations"] as Array).size():
			out.append(n)
	return out

func _chase() -> void:
	var f := Vector3(sin(car.heading), 0.0, cos(car.heading))
	cam.global_position = car.pos - f * 6.0 + Vector3(0.0, 2.2, 0.0)
	cam.look_at(car.pos + f * 3.0 + Vector3(0.0, 1.0, 0.0))

func _log() -> void:
	if car == null:
		return
	var e := {}
	var best := -1.0
	for l in mixer.engine_loops():
		if float(l.att) > best:
			best = float(l.att)
			e = l
	var rate := float(e.get("rate", -1.0))
	var hz := float(e.get("firing_hz", -1.0))
	rows.append("%.4f,%.3f,%.3f,%.3f,%d,%.4f,%.4f,%.4f,%.2f,%.0f,%d,%.3f,%.3f,%.3f,%.1f" % [t, car.speed, car.controls.throttle, car.controls.brake,
		1 if car.controls.handbrake else 0, rate, float(e.get("load", -1.0)), float(e.get("att", 0.0)), hz, float(e.get("rpm", -1.0)),
		int(e.get("gear", 0)), car.ph.slip_r, car.ph.slip_f, float(e.get("screech", 0.0)), mixer.car_usec])

func _save() -> void:
	if log_path == "":
		return
	var f := FileAccess.open(log_path, FileAccess.WRITE)
	f.store_string("\n".join(rows) + "\n")
	f.close()
