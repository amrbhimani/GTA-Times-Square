class_name AudioMixer
extends Node
## The game's audio (port of src/audio/index.js + engine.js; the sounds are the exporter's baked renders, data/audio.json).
## Add one AudioMixer to the scene (it creates its buses and listens to the active Camera3D), then:
##
##   mixer.play("crash_heavy", {pos = Vector3, gain = 1.0, rate = 1.0, delay = 0.0})   one-shot, positional if pos is given
##   var h := mixer.loop("siren_wail", {pos = v.pos, gain = 1.0, rate = 1.0})          -> AudioMixer.Loop
##   h.set_gain(g) / h.set_rate(r) / h.set_pos(p) / h.set_load(l) / h.stop()           (set_rate = revs 0..1 for "engine",
##                                                                                     road speed 0..1 for "tires_wet",
##                                                                                     pitch multiplier for sirens)
##   mixer.set_mix({master = 1.0, music = 0.5, sfx = 1.0, ambience = 0.7})             bus levels (linear)
##   mixer.set_intensity(0..1)   music intensity       mixer.on_wanted(level, prev)   wanted 0..5 -> intensity 0, .4 .. 1
##   mixer.set_rain(0..1)        rain bed              mixer.sounds / mixer.loop_names   what exists
## Hooks (all optional, call what the scene has): bind_events(GameEvents) bind_player(Player) bind_sys(VehicleSys) bind_tod(TimeOfDay).
##   events   shot, impact, vehicle_hit, wanted, enter_vehicle, exit_vehicle, footstep, jump, land, mission, weapon_hit_person, sound
##   player   footstep / jumped / landed / entered_vehicle / exited_vehicle (when not already coming through GameEvents)
##   sys      engine + tyre loops for the nearest six moving cars (revs from road speed through five gears, load from throttle),
##            sirens (with Doppler) and radio on police cars, tyre skid on handbrake / hard braking, VehicleSys.vehicle_hit
## Buses: Master (compressor + limiter) <- Music, Ambience (<- Rain, a low-pass that closes in a car), SFX (a street reverb),
## SFXWet (sounds with a big reverb send, a wetter reverb). Godot has no convolution reverb, so the street IR
## (street_ir.wav) is approximated with AudioEffectReverb. Spatial rules are the JS ones (engine.js spatial()): inverse
## distance with the 0.85 factor, extra fall-off beyond 60 m, speed-of-sound delay beyond 12 m, a low-pass beyond 20 m;
## Godot's own attenuation is switched off and the volume is set here, Godot still does the panning.
## Verification: describe() lists what is playing (voices, loop layers with weights and dB); bus_peaks() the bus meters.

const DATA := "res://data/"
const MAX_VOICES := 28
const SPEED_OF_SOUND := 343.0
const WANTED_INTENSITY: Array[float] = [0.0, 0.4, 0.58, 0.72, 0.86, 1.0]
const GEARS: Array[float] = [9.0, 17.0, 27.0, 39.0, 60.0]
const BUS_MUSIC := "Music"
const BUS_SFX := "SFX"
const BUS_WET := "SFXWet"
const BUS_AMB := "Ambience"
const BUS_RAIN := "Rain"
const ALIAS := {
	"gunshot": "pistol_shot", "shot": "pistol_shot", "pistol": "pistol_shot", "dry_fire": "pistol_dry", "casing": "shell_casing",
	"shell": "shell_casing", "footstep": "footstep_wet", "step": "footstep_wet", "door_open": "car_door_open",
	"door_close": "car_door_close", "crash": "crash_light", "skid": "tire_skid", "objective": "ui_objective",
	"star_up": "ui_star_up", "star_down": "ui_star_down", "complete": "mission_complete", "failed": "mission_failed",
	"impact": "impact_concrete", "impact_asphalt": "impact_concrete", "impact_water": "splash", "impact_wood": "impact_concrete",
	"siren": "siren_wail", "ambience": "ambience_city", "ambient": "ambience_city", "city": "ambience_city",
	"tires": "tires_wet", "tyres": "tires_wet", "radio": "police_radio", "steam": "steam_hiss", "drips": "rain_drips",
	"rain": "rain_bed", "engine_loop": "engine",
}

var cfg: Dictionary = {}
var oneshots: Dictionary = {}
var loops_def: Dictionary = {}
var sounds: Array = []
var loop_names: Array = []
var intensity: float = 0.0
var intensity_target: float = 0.0
var manual_intensity: bool = false
var wanted: int = 0
var rain: float = 0.0
var in_car: bool = false
## false: no automatic ambience / music / vehicle audio (tests)
var auto_ambience: bool = true
var auto_music: bool = true
var auto_vehicles: bool = true
var stats := {"played": 0, "skipped": 0, "capped": 0, "stolen": 0, "far": 0}

var _streams: Dictionary = {}
var _loop_streams: Dictionary = {}
var _voices: Array[Dictionary] = []
var _rr: Dictionary = {}
var _last_play: Dictionary = {}
var _loops: Array[Loop] = []
var _dying: Array[Loop] = []
var _music: Array[AudioStreamPlayer] = []
var _music_w: Array[float] = [0.0, 0.0, 0.0, 0.0]
var _bed: Loop = null
var _rain_bed: Loop = null
var _rain_in: float = 0.0
var _sys: VehicleSys = null
var _cars: Dictionary = {}          # Vehicle -> {eng, tires, siren, radio, rate, load, dop, last_d, stamp, idx}
var _car_seq: int = 0
var _events: GameEvents = null
var _player: Player = null
var _events_foot: bool = false
var _tod: TimeOfDay = null
var _rain_poll: float = 0.0
var _listener_pos: Vector3 = Vector3.ZERO
var _listener_right: Vector3 = Vector3.RIGHT
var _ready_done: bool = false
var _volume_log: Array = []

# ===========================================================================================
# setup
# ===========================================================================================

func _ready() -> void:
	var v: Variant = JSON.parse_string(FileAccess.get_file_as_string(DATA + "audio.json"))
	cfg = v if v is Dictionary else {}
	oneshots = cfg.get("oneshots", {})
	loops_def = cfg.get("loops", {})
	sounds = oneshots.keys()
	loop_names = loops_def.keys()
	_setup_buses()
	_ready_done = true
	if auto_ambience:
		_bed = loop("ambience_city", {"gain": 1.0})
	if auto_music:
		_start_music()
	set_process(true)

func _setup_buses() -> void:
	var mix: Dictionary = cfg.get("mix", {}).get("busLevels", {"sfx": 1.0, "ambience": 0.7, "music": 0.5})
	_ensure_bus(BUS_MUSIC, "Master", float(mix.get("music", 0.5)))
	_ensure_bus(BUS_AMB, "Master", float(mix.get("ambience", 0.7)))
	_ensure_bus(BUS_SFX, "Master", float(mix.get("sfx", 1.0)))
	_ensure_bus(BUS_WET, "Master", float(mix.get("sfx", 1.0)))
	_ensure_bus(BUS_RAIN, BUS_AMB, 1.0)
	# master chain (the JS: compressor -2 / limiter; the web compressors' make-up gain nets to unity, so no trim here)
	var m := AudioServer.get_bus_index("Master")
	if AudioServer.get_bus_effect_count(m) == 0:
		var comp := AudioEffectCompressor.new()
		comp.threshold = -14.0
		comp.ratio = 2.5
		comp.attack_us = 30000.0
		comp.release_ms = 250.0
		AudioServer.add_bus_effect(m, comp)
		var lim := AudioEffectHardLimiter.new()
		lim.ceiling_db = -0.5
		lim.pre_gain_db = 0.0
		AudioServer.add_bus_effect(m, lim)
	# street reverb on the sfx buses (approximates street_ir.wav: slap-backs between facades 28 m apart, a darkening tail < 1.5 s)
	_add_reverb(BUS_SFX, 0.14)
	_add_reverb(BUS_WET, 0.36)
	var r := AudioServer.get_bus_index(BUS_RAIN)
	if AudioServer.get_bus_effect_count(r) == 0:
		var lp := AudioEffectLowPassFilter.new()
		lp.cutoff_hz = 20500.0
		AudioServer.add_bus_effect(r, lp)

func _ensure_bus(bus: String, send: String, linear: float) -> void:
	var i := AudioServer.get_bus_index(bus)
	if i < 0:
		AudioServer.add_bus()
		i = AudioServer.bus_count - 1
		AudioServer.set_bus_name(i, bus)
		AudioServer.set_bus_send(i, send)
		AudioServer.set_bus_volume_db(i, linear_to_db(maxf(linear, 1e-4)))

func _add_reverb(bus: String, wet: float) -> void:
	var i := AudioServer.get_bus_index(bus)
	if AudioServer.get_bus_effect_count(i) > 0:
		return
	var rv := AudioEffectReverb.new()
	rv.room_size = 0.42
	rv.damping = 0.65
	rv.spread = 1.0
	rv.hipass = 0.12
	rv.predelay_msec = 28.0
	rv.predelay_feedback = 0.3
	rv.dry = 1.0
	rv.wet = wet
	AudioServer.add_bus_effect(i, rv)

## bus levels, linear 0..1
func set_mix(m: Dictionary) -> void:
	if m.has("master"):
		AudioServer.set_bus_volume_db(0, linear_to_db(maxf(float(m["master"]), 1e-4)))
	if m.has("music"):
		AudioServer.set_bus_volume_db(AudioServer.get_bus_index(BUS_MUSIC), linear_to_db(maxf(float(m["music"]), 1e-4)))
	if m.has("sfx"):
		for b in [BUS_SFX, BUS_WET]:
			AudioServer.set_bus_volume_db(AudioServer.get_bus_index(b), linear_to_db(maxf(float(m["sfx"]), 1e-4)))
	if m.has("ambience"):
		AudioServer.set_bus_volume_db(AudioServer.get_bus_index(BUS_AMB), linear_to_db(maxf(float(m["ambience"]), 1e-4)))

## peak of a bus meter in dB (-80 = silent); bus is one of Master, Music, SFX, SFXWet, Ambience, Rain
func bus_peak_db(bus: String) -> float:
	var i := AudioServer.get_bus_index(bus)
	if i < 0:
		return -80.0
	return maxf(AudioServer.get_bus_peak_volume_left_db(i, 0), AudioServer.get_bus_peak_volume_right_db(i, 0))

func bus_peaks() -> Dictionary:
	var d := {}
	for b in ["Master", BUS_MUSIC, BUS_SFX, BUS_WET, BUS_AMB, BUS_RAIN]:
		d[b] = snappedf(bus_peak_db(b), 0.1)
	return d

# ===========================================================================================
# streams
# ===========================================================================================

func _stream(file: String) -> AudioStreamWAV:
	if _streams.has(file):
		return _streams[file]
	var s := load(DATA + file) as AudioStreamWAV
	if s == null:
		push_warning("[audio] cannot load " + file)
	_streams[file] = s
	return s

## a looping copy (imported WAVs have no loop points: the export's loops are cut to loopEnd and cross-faded into themselves)
func _loop_stream(file: String) -> AudioStreamWAV:
	if _loop_streams.has(file):
		return _loop_streams[file]
	var base := _stream(file)
	if base == null:
		return null
	var s := base.duplicate() as AudioStreamWAV
	s.loop_mode = AudioStreamWAV.LOOP_FORWARD
	s.loop_begin = 0
	s.loop_end = int(round(base.get_length() * base.mix_rate))
	_loop_streams[file] = s
	return s

func _resolve(name: String, table: Dictionary) -> String:
	if table.has(name):
		return name
	var a: String = ALIAS.get(name, "")
	if a != "" and table.has(a):
		return a
	return ""

# ===========================================================================================
# listener and spatial rules (engine.js spatial())
# ===========================================================================================

func _update_listener() -> void:
	var cam := get_viewport().get_camera_3d() if is_inside_tree() else null
	if cam != null:
		_listener_pos = cam.global_position
		_listener_right = cam.global_basis.x

## attenuation for distance d with reference distance ref
static func attenuation(d: float, ref: float) -> float:
	var a := 1.0 if d <= ref else ref / (ref + 0.85 * (d - ref))
	if d > 60.0:
		a *= exp(-(d - 60.0) / 70.0)      # beyond 60 m sounds fall away faster than the inverse law: walls, traffic, air
	return a

func _now() -> float:
	return Time.get_ticks_msec() * 0.001

# ===========================================================================================
# one-shots
# ===========================================================================================

## One-shot. opts: {pos: Vector3, gain, rate, delay}. Returns the player (AudioStreamPlayer / AudioStreamPlayer3D) or null.
func play(name: String, opts: Dictionary = {}) -> Node:
	var n := _resolve(name, oneshots)
	if n == "" or not _ready_done:
		return null
	var def: Dictionary = oneshots[n]
	var now := _now()
	var gap: float = float(def.get("minGapSeconds", 0.0))
	if gap > 0.0 and _last_play.has(n) and now - float(_last_play[n]) < gap:
		stats.skipped += 1
		return null
	_prune(now)
	# voice limiting: per-sound cap, then a global cap (oldest goes first)
	var same := 0
	var oldest_same: Dictionary = {}
	var oldest: Dictionary = {}
	for v in _voices:
		if oldest.is_empty() or v.t0 < oldest.t0:
			oldest = v
		if v.name == n:
			same += 1
			if oldest_same.is_empty() or v.t0 < oldest_same.t0:
				oldest_same = v
	var cap: int = int(def.get("maxVoices", 4))
	if same >= cap and not oldest_same.is_empty():
		if now - float(oldest_same.t0) < 0.08:
			stats.skipped += 1
			stats.capped += 1
			return null
		_steal(oldest_same)
	elif _voices.size() >= MAX_VOICES and not oldest.is_empty():
		if now - float(oldest.t0) < 0.08:
			stats.skipped += 1
			return null
		_steal(oldest)
	_last_play[n] = now
	var vars: Array = def["variations"]
	var vi: int = (int(_rr.get(n, -1)) + 1) % vars.size()
	_rr[n] = vi
	var stream := _stream(String(vars[vi]["file"]))
	if stream == null:
		return null
	_update_listener()
	var gain: float = float(opts.get("gain", 1.0))
	var delay: float = float(opts.get("delay", 0.0))
	var send: float = float(def.get("reverbSend", 0.2))
	var lp := 0.0
	var has_pos := opts.has("pos") and not bool(def.get("ui", false))
	var node: Node
	if has_pos:
		var p: Vector3 = opts["pos"]
		var d := _listener_pos.distance_to(p)
		var att := attenuation(d, float(def.get("refDistance", 4.0)))
		if att < 0.004:
			stats.skipped += 1
			stats.far += 1
			return null
		gain *= att
		send = minf(2.5, send / sqrt(att))     # far sounds are mostly reflection
		if d > 12.0:
			delay += minf(0.6, d / SPEED_OF_SOUND)
		if d > 20.0:
			lp = maxf(1400.0, 17000.0 * exp(-d / 75.0))
		var p3 := AudioStreamPlayer3D.new()
		p3.attenuation_model = AudioStreamPlayer3D.ATTENUATION_DISABLED
		p3.max_db = 6.0
		p3.attenuation_filter_cutoff_hz = lp if lp > 0.0 else 20500.0
		node = p3
	else:
		node = AudioStreamPlayer.new()
	var pl := node
	var jitter := 0.0 if bool(def.get("ui", false)) else (randf() * 2.0 - 1.0) * float(def.get("rateJitter", 0.035))
	var rate: float = float(opts.get("rate", 1.0)) * (1.0 + jitter)
	# identical sounds landing within a few hundredths of a second stack up: turn each extra one down
	for v in _voices:
		if v.name == n and absf(float(v.t0) - (now + delay)) < 0.03:
			gain *= 0.6
	pl.set("stream", stream)
	pl.set("pitch_scale", rate)
	pl.set("volume_db", linear_to_db(maxf(gain, 1e-5)))
	pl.set("bus", BUS_WET if send >= 0.3 else BUS_SFX)
	add_child(pl)
	if has_pos:
		(pl as Node3D).global_position = opts["pos"]
	var dur := stream.get_length() / maxf(rate, 0.05)
	var voice := {"name": n, "player": pl, "t0": now + delay, "end": now + delay + dur + 0.02, "gain": gain, "db": linear_to_db(maxf(gain, 1e-5))}
	_voices.append(voice)
	stats.played += 1
	if delay > 0.001:
		# (captures the id, not the node: a voice that was stolen or pruned meanwhile is freed, and Godot logs an error for a
		# lambda whose captured object is gone even when the lambda checks it)
		var pid := pl.get_instance_id()
		get_tree().create_timer(delay).timeout.connect(func() -> void:
			var q := instance_from_id(pid)
			if q != null:
				q.call("play"))
	else:
		pl.call("play")
	pl.connect("finished", pl.queue_free)
	return pl

func _prune(now: float) -> void:
	for i in range(_voices.size() - 1, -1, -1):
		var v := _voices[i]
		if not is_instance_valid(v.player) or float(v.end) <= now:
			_voices.remove_at(i)

func _steal(v: Dictionary) -> void:
	if is_instance_valid(v.player):
		(v.player as Node).queue_free()
	_voices.erase(v)
	stats.stolen += 1

# ===========================================================================================
# loops
# ===========================================================================================

## A running loop (siren, radio, ambience, rain, engine grid, tyre grid). See the header for the handle's methods.
func loop(name: String, opts: Dictionary = {}) -> Loop:
	var n := _resolve(name, loops_def)
	if n == "":
		push_warning("[audio] unknown loop: " + name)
		return Loop.new()      # a stopped, inert handle
	if n == "ambience_city" and _bed != null and not _bed.stopped:
		if opts.has("gain"):
			_bed.set_gain(float(opts["gain"]))
		return _bed
	var l := Loop.new()
	l.mixer = self
	l.name = n
	l.def = loops_def[n]
	l.kind = String(l.def.get("kind", "static"))
	l.positional = bool(l.def.get("positional", false))
	l.gain = float(opts.get("gain", 1.0))
	l.rate = float(opts.get("rate", 0.0 if n in ["engine", "tires_wet"] else 1.0))
	l.rate_s = l.rate
	if opts.has("pos"):
		l.set_pos(opts["pos"])
	l.fade = 0.0 if not opts.has("fade") else float(opts["fade"])
	_loops.append(l)
	return l

# ---- music: four layers in sync, cross-faded by intensity ----------------------------------------

func _start_music() -> void:
	var m: Dictionary = cfg.get("music", {})
	if m.is_empty():
		return
	for lay in m["layers"]:
		var s := _loop_stream(String(lay["file"]))
		var p := AudioStreamPlayer.new()
		p.stream = s
		p.bus = BUS_MUSIC
		p.volume_db = -80.0
		add_child(p)
		_music.append(p)
	for p in _music:
		p.play()      # all four start in the same frame, so they stay in sync

func _music_weights(i: float) -> Array[float]:
	var pts: Array[float] = [0.0, 0.45, 0.75, 1.0]
	var w: Array[float] = [0.0, 0.0, 0.0, 0.0]
	if i <= pts[0]:
		w[0] = 1.0
		return w
	for k in 3:
		if i <= pts[k + 1]:
			var f := (i - pts[k]) / (pts[k + 1] - pts[k])
			w[k] = 1.0 - f
			w[k + 1] = f
			return w
	w[3] = 1.0
	return w

## music intensity 0..1; once called, the wanted level no longer drives the score
func set_intensity(v: float, immediate: bool = false) -> void:
	manual_intensity = true
	intensity_target = clampf(v, 0.0, 1.0)
	if immediate:
		intensity = intensity_target

## wanted 0..5: star sounds and (unless set_intensity was used) the score
func on_wanted(level: int, prev: int = -1) -> void:
	level = clampi(level, 0, 5)
	var pv := wanted if prev < 0 else prev
	if level > pv:
		play("ui_star_up")
	elif level < pv:
		play("ui_star_down")
	wanted = level
	if not manual_intensity:
		intensity_target = WANTED_INTENSITY[level]

## rain 0..1 (a stereo bed that follows how hard it falls; starts the first time it rains)
func set_rain(r: float) -> void:
	rain = clampf(r, 0.0, 1.0)

# ===========================================================================================
# per frame
# ===========================================================================================

func _process(dt: float) -> void:
	dt = minf(dt, 0.1)
	_update_listener()
	# music
	if not _music.is_empty():
		var d := intensity_target - intensity
		var step := dt * 0.35      # a full swing takes about three seconds
		intensity += d if absf(d) <= step else signf(d) * step
		_music_w = _music_weights(intensity)
		var g := float(cfg["music"].get("gain", 1.0))
		for i in _music.size():
			_music[i].volume_db = linear_to_db(maxf(_music_w[i] * g, 1e-5))
	# rain
	_rain_poll -= dt
	if _rain_poll <= 0.0:
		_rain_poll = 0.25
		if not _rain_forced:
			rain = MaterialLibrary.rain_amount
	_update_rain(dt)
	if _sys != null and auto_vehicles:
		_update_cars(dt)
	for l in _loops:
		l.update(dt)
	for i in range(_dying.size() - 1, -1, -1):
		var l := _dying[i]
		l.update(dt)
		if l.fade_out <= 0.0:
			l.free_players()
			_dying.remove_at(i)
	for i in range(_loops.size() - 1, -1, -1):
		if _loops[i].stopped:
			_dying.append(_loops[i])
			_loops.remove_at(i)

var _rain_forced: bool = false

## force the rain amount instead of following MaterialLibrary.rain_amount
func force_rain(r: float) -> void:
	_rain_forced = true
	rain = clampf(r, 0.0, 1.0)

func _update_rain(dt: float) -> void:
	if _rain_bed == null and rain > 0.01:
		_rain_bed = loop("rain_bed", {"gain": 0.0})
	if _rain_bed == null:
		return
	_rain_in += ((1.0 if in_car else 0.0) - _rain_in) * (1.0 - exp(-dt * 4.8))
	_rain_bed.set_gain(rain * (1.0 - 0.45 * _rain_in))
	# inside a car the bed is muffled to a drumming on the roof: the Rain bus low-pass closes
	var r := AudioServer.get_bus_index(BUS_RAIN)
	var fx := AudioServer.get_bus_effect(r, 0) as AudioEffectLowPassFilter
	if fx != null:
		fx.cutoff_hz = lerpf(20500.0, 900.0, _rain_in)

# ---- automatic vehicle audio -----------------------------------------------------------------

static func engine_rate(v: Vehicle) -> float:
	var s := absf(v.speed)
	var th := absf(v.controls.throttle)
	if s < 0.4:
		return 0.05 + 0.3 * th
	var i := 0
	while i < GEARS.size() - 1 and s > GEARS[i] * 0.93:
		i += 1
	return minf(1.0, 0.12 + 0.72 * (s / GEARS[i]) + 0.12 * th)

func bind_sys(sys: VehicleSys) -> void:
	_sys = sys
	if not sys.vehicle_hit.is_connected(_on_vehicle_hit):
		sys.vehicle_hit.connect(_on_vehicle_hit)

func _update_cars(dt: float) -> void:
	var stamp := Engine.get_process_frames()
	var n_eng := 0
	var sirens_on := wanted > 0
	# (the six nearest moving cars get an engine; the list is walked in order like the JS)
	var near: Array = []
	for v in _sys.vehicles:
		if is_instance_valid(v):
			near.append(v)
	near.sort_custom(func(a: Vehicle, b: Vehicle) -> bool:
		return _listener_pos.distance_squared_to(a.pos) < _listener_pos.distance_squared_to(b.pos))
	for v: Vehicle in near:
		var moving := (not v.parked) or absf(v.speed) > 0.15
		var d2 := _listener_pos.distance_squared_to(v.pos)
		var want_eng := moving and d2 < 80.0 * 80.0 and n_eng < 6
		var want_siren := v.is_police and (sirens_on or bool(v.light_state.siren)) and d2 < 260.0 * 260.0
		var want_radio := v.is_police and d2 < 28.0 * 28.0 and absf(v.speed) < 3.0
		var c: Dictionary = _cars.get(v, {})
		if c.is_empty():
			if not want_eng and not want_siren and not want_radio:
				continue
			c = {"eng": null, "tires": null, "siren": null, "radio": null, "rate": 0.06, "load": 0.3, "dop": 1.0, "last_d": -1.0, "idx": _car_seq}
			_car_seq += 1
			_cars[v] = c
		c["stamp"] = stamp
		var d := sqrt(d2)
		var vr := (d - float(c.last_d)) / dt if (float(c.last_d) >= 0.0 and dt > 1e-4) else 0.0
		c.last_d = d
		var dtgt := clampf(SPEED_OF_SOUND / (SPEED_OF_SOUND + clampf(vr, -60.0, 60.0)), 0.88, 1.12)
		c.dop = float(c.dop) + (dtgt - float(c.dop)) * (1.0 - pow(1.0 - 0.12, dt * 60.0))
		if want_eng:
			n_eng += 1
			if c.eng == null:
				c.eng = loop("engine", {"pos": v.pos, "gain": 1.0})
				c.tires = loop("tires_wet", {"pos": v.pos, "gain": 1.0, "rate": 0.0})
			var sp := absf(v.speed)
			var th := absf(v.controls.throttle)
			(c.eng as Loop).set_pos(v.pos)
			c.rate = float(c.rate) + (engine_rate(v) - float(c.rate)) * (1.0 - pow(1.0 - 0.18, dt * 60.0))
			c.load = float(c.load) + (th - float(c.load)) * (1.0 - pow(1.0 - 0.2, dt * 60.0))
			(c.eng as Loop).set_rate(float(c.rate))
			(c.eng as Loop).set_load(0.15 + 0.85 * float(c.load))
			(c.tires as Loop).set_pos(v.pos)
			(c.tires as Loop).set_rate(minf(1.0, sp / 32.0))
			# locked or sliding wheels
			if sp > 8.0 and (v.controls.handbrake or v.controls.brake > 0.85):
				play("tire_skid", {"pos": v.pos, "gain": minf(1.0, 0.5 + sp / 40.0)})
		elif c.eng != null:
			(c.eng as Loop).stop()
			(c.tires as Loop).stop()
			c.eng = null
			c.tires = null
		if want_siren:
			if c.siren == null:
				c.siren = loop("siren_yelp" if int(c.idx) % 2 == 1 else "siren_wail", {"pos": v.pos, "gain": 1.0})
			(c.siren as Loop).set_pos(v.pos)
			(c.siren as Loop).set_rate(float(c.dop))
		elif c.siren != null:
			(c.siren as Loop).stop()
			c.siren = null
		if want_radio:
			if c.radio == null:
				c.radio = loop("police_radio", {"pos": v.pos, "gain": 1.0})
			(c.radio as Loop).set_pos(v.pos)
		elif c.radio != null:
			(c.radio as Loop).stop()
			c.radio = null
	# sweep cars that were not visited this frame (gone)
	for v in _cars.keys():
		var c: Dictionary = _cars[v]
		if int(c.stamp) != stamp or not is_instance_valid(v):
			for k in ["eng", "tires", "siren", "radio"]:
				if c[k] != null:
					(c[k] as Loop).stop()
			_cars.erase(v)

# ===========================================================================================
# game events
# ===========================================================================================

func bind_tod(t: TimeOfDay) -> void:
	_tod = t

func bind_events(ev: GameEvents) -> void:
	if ev == null or ev == _events:
		return
	_events = ev
	ev.shot.connect(func(pos: Vector3, _dir: Vector3, _by: String) -> void:
		play("pistol_shot", {"pos": pos})
		play("shell_casing", {"pos": pos, "delay": 0.38, "gain": 0.9}))
	ev.impact.connect(func(pos: Vector3, _n: Vector3, surface: String) -> void:
		var nm := "impact_metal" if surface == "metal" else ("impact_glass" if surface == "glass" else ("impact_body" if surface == "body" else ("splash" if surface == "water" else "impact_concrete")))
		play(nm, {"pos": pos, "gain": 0.6 if surface == "water" else 1.0}))
	ev.vehicle_hit.connect(func(v: Vehicle, speed: float, _o: Vehicle, pos: Vector3, _n: Vector3) -> void:
		_on_vehicle_hit(v, speed, _o, pos, _n))
	ev.wanted.connect(func(level: int, prev: int, _reason: String) -> void:
		on_wanted(level, prev))
	ev.enter_vehicle.connect(_on_enter)
	ev.exit_vehicle.connect(_on_exit)
	ev.footstep.connect(_on_footstep)
	ev.jump.connect(func(pos: Vector3) -> void:
		if not _dup("jump", 0.1):
			play("footstep_dry", {"pos": pos, "gain": 0.5}))
	ev.land.connect(func(pos: Vector3, _imp: float) -> void:
		if not _dup("land", 0.1):
			play("footstep_wet", {"pos": pos, "gain": 1.18}))
	ev.weapon_hit_person.connect(func(target: Object, _w: String) -> void:
		if target != null and "pos" in target:
			play("person_hit_voice", {"pos": target.pos, "gain": 1.2}))
	ev.mission.connect(func(phase: String, _r: String) -> void:
		if phase.findn("fail") >= 0 or phase.findn("dead") >= 0 or phase.findn("busted") >= 0 or phase.findn("wasted") >= 0:
			play("mission_failed")
		elif phase.findn("complete") >= 0 or phase.findn("success") >= 0 or phase.findn("passed") >= 0:
			play("mission_complete")
		elif phase != "":
			play("ui_objective"))
	ev.sound.connect(func(nm: String, pos: Vector3) -> void:
		play(nm, {"pos": pos}))

func bind_player(p: Player) -> void:
	_player = p
	if not p.footstep.is_connected(_on_footstep):
		p.footstep.connect(_on_footstep)
	p.jumped.connect(func(pos: Vector3) -> void:
		if not _dup("jump", 0.1):
			play("footstep_dry", {"pos": pos, "gain": 0.5}))
	p.landed.connect(func(pos: Vector3, _imp: float) -> void:
		if not _dup("land", 0.1):
			play("footstep_wet", {"pos": pos, "gain": 1.18}))
	p.entered_vehicle.connect(func(v: Vehicle) -> void:
		in_car = true
		_on_enter(v))
	p.exited_vehicle.connect(func(v: Vehicle) -> void:
		in_car = false
		_on_exit(v))

## true when the same event already came in the last `window` s (a scene may bind both the Player and the GameEvents bus)
func _dup(key: String, window: float) -> bool:
	var now := _now()
	if _recent.has(key) and now - float(_recent[key]) < window:
		return true
	_recent[key] = now
	return false

var _recent: Dictionary = {}

func _on_footstep(pos: Vector3, run: bool) -> void:
	if _dup("foot", 0.08):
		return
	play("footstep_wet", {"pos": pos, "gain": 1.0 if run else 0.7})

func _on_enter(v: Vehicle) -> void:
	if _dup("enter", 0.3):
		return
	var p := v.pos
	play("car_door_open", {"pos": p})
	get_tree().create_timer(0.55).timeout.connect(func() -> void:
		play("car_door_close", {"pos": p}))
	get_tree().create_timer(0.8).timeout.connect(func() -> void:
		play("engine_start", {"pos": p}))

func _on_exit(v: Vehicle) -> void:
	if _dup("exit", 0.3):
		return
	var p := v.pos
	play("car_door_open", {"pos": p})
	get_tree().create_timer(0.7).timeout.connect(func() -> void:
		play("car_door_close", {"pos": p}))

func _on_vehicle_hit(v: Vehicle, speed: float, _other: Vehicle, pos: Vector3, _normal: Vector3) -> void:
	var sp := absf(speed)
	if sp < 1.0:
		return
	var at := v.pos if v != null else pos
	if sp > 9.0:
		play("crash_heavy", {"pos": at, "gain": minf(1.0, 0.6 + sp / 40.0)})
	else:
		play("crash_light", {"pos": at, "gain": minf(1.0, 0.35 + sp / 12.0)})
	var k := clampf((sp - 2.0) / 22.0, 0.0, 1.0)
	if k > 0.25:
		play("impact_metal", {"pos": pos, "gain": minf(1.0, 0.4 + 0.6 * k)})

# ===========================================================================================
# introspection (tests)
# ===========================================================================================

## everything audible right now, one line each
func describe() -> String:
	var out: PackedStringArray = []
	out.append("voices %d  loops %d  music w=%s  intensity %.2f  rain %.2f" % [_voices.size(), _loops.size(), str(_music_w.map(func(x: float) -> float: return snappedf(x, 0.01))), intensity, rain])
	for v in _voices:
		if is_instance_valid(v.player):
			out.append("  shot %-14s %6.1f dB" % [v.name, float(v.db)])
	for l in _loops:
		out.append("  " + l.describe())
	return "\n".join(out)

## the engine loops: [{rate, load, weights: {key: w}, sum, db}] for the assertions of the tests
func engine_loops() -> Array:
	var a: Array = []
	for l in _loops:
		if l.name == "engine":
			a.append({"rate": l.rate_s, "load": l.load_s, "weights": l.weights.duplicate(), "sum": l.weight_sum(), "att": l.att})
	return a

func loop_count(name: String) -> int:
	var n := 0
	for l in _loops:
		if l.name == name and not l.stopped:
			n += 1
	return n

# ===========================================================================================
# the loop handle
# ===========================================================================================

class Loop extends RefCounted:
	var mixer: AudioMixer
	var name: String = ""
	var def: Dictionary = {}
	var kind: String = "static"
	var positional: bool = false
	var gain: float = 1.0
	var rate: float = 1.0
	var load: float = 0.0
	var rate_s: float = 0.0       # smoothed (engine: tau 70 ms like the game)
	var load_s: float = 0.0
	var pos: Vector3 = Vector3.ZERO
	var has_pos: bool = false
	var stopped: bool = false
	var fade: float = 0.0
	var fade_out: float = 0.3
	var att: float = 1.0
	var clock: float = 0.0
	var players: Dictionary = {}       # key -> AudioStreamPlayer(3D)
	var weights: Dictionary = {}       # key -> weight, what the grid plays
	var _vol: float = 0.0
	var _fade_in: float = 0.0

	func set_gain(g: float) -> Loop:
		gain = g
		return self

	## engine: revs 0..1; tires_wet: road speed 0..1; sirens: pitch multiplier
	func set_rate(r: float) -> Loop:
		rate = r
		return self

	## engine only: throttle 0..1
	func set_load(l: float) -> Loop:
		load = l
		return self

	func set_pos(p: Vector3) -> Loop:
		pos = p
		has_pos = true
		return self

	func stop() -> void:
		stopped = true

	func weight_sum() -> float:
		var s := 0.0
		for k in weights:
			s += float(weights[k])
		return s

	func _player(key: String, file: String, start_at: float) -> Node:
		if players.has(key) and is_instance_valid(players[key]):
			return players[key]
		var stream := mixer._loop_stream(file)
		var p: Node
		if positional and has_pos:
			var p3 := AudioStreamPlayer3D.new()
			p3.attenuation_model = AudioStreamPlayer3D.ATTENUATION_DISABLED
			p3.max_db = 6.0
			p3.attenuation_filter_cutoff_hz = 20500.0
			p = p3
		else:
			p = AudioStreamPlayer.new()
		p.set("stream", stream)
		p.set("volume_db", -80.0)
		var bus := String(def.get("bus", "sfx"))
		var bname := AudioMixer.BUS_AMB if bus == "ambience" else AudioMixer.BUS_SFX
		if name == "rain_bed":
			bname = AudioMixer.BUS_RAIN
		p.set("bus", bname)
		mixer.add_child(p)
		if p is Node3D:
			(p as Node3D).global_position = pos
		p.call("play", start_at)
		players[key] = p
		return p

	func _set_db(p: Node, lin: float) -> void:
		p.set("volume_db", linear_to_db(maxf(lin, 1e-5)))
		if p is Node3D:
			(p as Node3D).global_position = pos

	func free_players() -> void:
		for k in players:
			if is_instance_valid(players[k]):
				(players[k] as Node).queue_free()
		players.clear()

	func update(dt: float) -> void:
		if stopped:
			fade_out = maxf(0.0, fade_out - dt)
			for k in players:
				if is_instance_valid(players[k]):
					var pp: Node = players[k]
					pp.set("volume_db", float(pp.get("volume_db")) - 120.0 * dt)
			return
		_fade_in = minf(1.0, _fade_in + dt / 0.08)
		clock += dt
		var refd := float(def.get("refDistance", 4.0))
		att = 1.0
		if positional and has_pos:
			att = AudioMixer.attenuation(mixer._listener_pos.distance_to(pos), refd)
		var base := float(def.get("gain", 1.0)) * float(def.get("level", 1.0)) * gain * att * _fade_in
		match kind:
			"grid":
				if name == "engine":
					_update_engine(dt, base)
				else:
					_update_tires(base)
			_:
				var file := String(def.get("file", ""))
				var p := _player("main", file, 0.0)
				if name.begins_with("siren"):
					p.set("pitch_scale", clampf(rate, 0.5, 2.0))
				weights = {"main": 1.0}
				_set_db(p, base)

	func _update_engine(dt: float, base: float) -> void:
		var k := 1.0 - exp(-dt / 0.07)
		rate_s += (clampf(rate, 0.0, 1.0) - rate_s) * k
		load_s += (clampf(load, 0.0, 1.0) - load_s) * k
		var rx := rate_s * 8.0
		var ri := mini(int(floor(rx)), 7)
		var fr := rx - ri
		var lx := load_s * 2.0
		var li := mini(int(floor(lx)), 1)
		var fl := lx - li
		var files: Dictionary = def["files"]
		var w := {}
		for a in 2:
			for b in 2:
				var wt := (fr if a == 1 else 1.0 - fr) * (fl if b == 1 else 1.0 - fl)
				w["%d_%d" % [ri + a, li + b]] = wt
		weights = {}
		for key in w:
			var wt: float = w[key]
			if wt > 0.002:
				weights[key] = wt
				var p := _player(key, String(files[key]["file"]), fmod(clock, 2.0))
				_set_db(p, base * wt)
		# layers that fell out of the neighbourhood fade to nothing and stop
		for key in players.keys():
			if not weights.has(key):
				var p: Node = players[key]
				if is_instance_valid(p):
					p.call("stop")
					p.queue_free()
				players.erase(key)

	func _update_tires(base: float) -> void:
		var files: Dictionary = def["files"]
		var axis: Array = def["axes"]["rate"]
		var r := clampf(rate, 0.0, 1.0)
		var lo := 0
		while lo < axis.size() - 2 and r > float(axis[lo + 1]):
			lo += 1
		var f := clampf((r - float(axis[lo])) / (float(axis[lo + 1]) - float(axis[lo])), 0.0, 1.0)
		var level := pow(r, 1.25)      # the game fades the loop volume as rate^1.25
		weights = {}
		var want := {str(lo): 1.0 - f, str(lo + 1): f}
		for key in want:
			var wt: float = want[key]
			if wt > 0.002:
				weights[key] = wt
				var p := _player(key, String(files[key]["file"]), fmod(clock, 4.0))
				_set_db(p, base * wt * level)
		for key in players.keys():
			if not weights.has(key):
				var p: Node = players[key]
				if is_instance_valid(p):
					p.call("stop")
					p.queue_free()
				players.erase(key)

	func describe() -> String:
		var parts: PackedStringArray = []
		for k in players:
			if is_instance_valid(players[k]):
				parts.append("%s %.2f/%.0fdB" % [k, float(weights.get(k, 0.0)), float((players[k] as Node).get("volume_db"))])
		return "%-13s rate %.2f load %.2f att %.2f %s" % [name, rate_s if kind == "grid" else rate, load_s, att, " ".join(parts)]
