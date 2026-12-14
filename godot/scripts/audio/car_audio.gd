class_name CarAudio
extends RefCounted
## The sound of one car, owned by AudioMixer (which keeps one per audible car: the nearest six that are running).
##
## Drivetrain (what the sound follows): an automatic gearbox over the overall ratios of the car's family (rpm per m/s; the top gear
## puts the car's own top speed `ph.vtop` at 90 % of the redline, the other gears are a geometric spread below it). Upshift rpm rises
## with throttle (short shifts when cruising, near the redline flat out), downshift rpm too (kick-down), and earlier under braking so
## the engine is heard braking. Below the first gear's coupling speed the torque converter lets the engine run free: idle off the
## throttle, up to the family's launch rpm on it; wheelspin flares the revs. A shift takes `shift` seconds: the drive is cut (load
## falls to the overrun cells) while the revs drop to the new ratio. Over the limiter the fuel is cut in ~60 ms pulses (the bounce).
## Lifting off from high revs lets sporty families pop on the overrun.
##
## Voices: the engine is ONE AudioStreamPlayer3D playing an AudioStreamSynchronized of all the family's cells (data/audio.json
## "engines": every cell the same length and samples per engine cycle, so they stay sample-locked); pitch_scale = rpm / rpmRef x
## Doppler; the four cells around (log rpm, load) get bilinear weights, the rest are silent. Tyres: one synchronized stream of the
## dry roar grid and the wet hiss grid, weighted by road speed and how wet the road is, pitched by Doppler. Screech: a loop whose
## level follows the tyres' slip (slip angle past the grip peak, wheelspin, a locked rear on the handbrake, ABS braking).

## per engine family: gears, ratio spread (first / top), shift time (s), torque-converter launch rpm, overrun pops (0..1).
## Design choices: a believable automatic for each class (a lazy truck box, a quick police box, a 90 ms supercar box).
const DRIVETRAIN := {
	"i4_small": {"gears": 5, "spread": 3.9, "shift": 0.28, "launch": 2700.0, "pops": 0.0},
	"i4": {"gears": 6, "spread": 4.4, "shift": 0.32, "launch": 2300.0, "pops": 0.0},
	"v8_truck": {"gears": 6, "spread": 4.2, "shift": 0.38, "launch": 1900.0, "pops": 0.0},
	"v8_police": {"gears": 6, "spread": 4.2, "shift": 0.2, "launch": 2600.0, "pops": 0.6},
	"v12": {"gears": 7, "spread": 4.8, "shift": 0.09, "launch": 3800.0, "pops": 1.0},
}
const TOP_GEAR_REDLINE := 0.9       # top speed in top gear lands at this share of the redline
const MIN_GEAR_TIME := 0.6          # s between shifts
const LIMITER_CUT := 0.06           # s of fuel cut per limiter pulse
const IDLE_LOAD := 0.5              # the idle cell mix (a light load, not the overrun)
## the floor of a synchronized cell's volume: at -80 dB AudioStreamSynchronized stops advancing that cell, and when it comes back
## it is out of step with the others (a click, measured); -70 dB keeps every cell running in lock-step and is inaudible
const SILENT_DB := -70.0
## the most a cell's linear weight may move per second. AudioStreamSynchronized applies a new substream volume as a step at the
## next mix block (no ramp), so a cell jumping 0 -> 0.55 in one frame (the rpm flare off idle) was a measured click; 6/s is
## 0.1 a frame at 60 fps, under the steady wide-open waveform's own sample-to-sample change, and faster than a gear change
## moves the weights (about 2/s), so the timbre does not lag the pitch audibly
const WEIGHT_SLEW := 6.0
const LOAD_TAU_UP := 0.07           # s: throttle in
const LOAD_TAU_DOWN := 0.1          # s: throttle off / shift cut
const TYRE_GRID_SPEED := 40.0       # m/s at the top of the dry tyre grid (rate 1)
const WET_GRID_SPEED := 32.0        # m/s at the top of the wet tyre grid (the JS rate)

var v: Vehicle
var fam: String
var fdef: Dictionary              # audio.json engines.families[fam]
var dt_cfg: Dictionary            # DRIVETRAIN[fam]
var ratios: Array[float] = []     # rpm per m/s, first gear first
var gear: int = 1
var rpm: float = 0.0
var load: float = IDLE_LOAD
var shift_left: float = 0.0
var since_shift: float = 10.0
var lim_left: float = 0.0
var pop_left: float = 0.0
var prev_throttle: float = 0.0
var screech: float = 0.0
var weights: Dictionary = {}      # "ri_li" -> weight, the engine cells playing
var gate: float = 1.0             # 0..1: the engine is running (start-up / shut-off fade)
var gate_target: float = 1.0
var att: float = 1.0
var dop: float = 1.0
var last_d: float = -1.0
var last_y: float = NAN
var last_vy: float = 0.0
var stamp: int = 0
var eng: AudioStreamPlayer3D
var tyres: AudioStreamPlayer3D
var skid: AudioStreamPlayer3D
var _sync: AudioStreamSynchronized
var _tsync: AudioStreamSynchronized
var _cells: int = 0
var _loads: int = 0
var _log_step: float = 0.0
var _vol_prev: PackedFloat32Array = []
var _w_now: PackedFloat32Array = []  # the cells' slewed linear weights (WEIGHT_SLEW)
var _dt: float = 0.0                # the last step()'s dt, for the slew in apply()
var _fresh: bool = true             # no step() yet: pick the gear for the current speed
var dry_axis: Array[float] = []   # road-speed axes of the tyre grids (audio.json loops.tires_dry / tires_wet axes.rate)
var wet_axis: Array[float] = []

func _init(p_v: Vehicle, p_fam: String, p_fdef: Dictionary) -> void:
	v = p_v
	fam = p_fam
	fdef = p_fdef
	dt_cfg = DRIVETRAIN[fam]
	var n: int = dt_cfg.gears
	var top := TOP_GEAR_REDLINE * float(fdef.redline) / maxf(10.0, v.ph.vtop)
	for i in n:
		ratios.append(top * pow(float(dt_cfg.spread), float(n - 1 - i) / float(n - 1)))
	rpm = float(fdef.idle)
	_cells = (fdef.rpms as Array).size()
	_log_step = log(float(fdef.rpms[1]) / float(fdef.rpms[0]))

## build the players (mixer: the parent node, streams: key "ri_li" -> looping AudioStreamWAV, tyre_streams: [dry..., wet...])
func build(parent: Node, bus: StringName, road_bus: StringName, streams: Dictionary, loads: int, tyre_streams: Array[AudioStreamWAV], p_dry_axis: Array, p_wet_axis: Array) -> void:
	_loads = loads
	dry_axis.assign(p_dry_axis)
	wet_axis.assign(p_wet_axis)
	_sync = AudioStreamSynchronized.new()
	_sync.stream_count = _cells * loads
	for ri in _cells:
		for li in loads:
			var i := ri * loads + li
			_sync.set_sync_stream(i, streams["%d_%d" % [ri, li]])
			_sync.set_sync_stream_volume(i, SILENT_DB)
	_vol_prev.resize(_cells * loads)
	_vol_prev.fill(SILENT_DB)
	_w_now.resize(_cells * loads)
	_w_now.fill(0.0)
	eng =_player3d(parent, bus, _sync)
	_tsync = AudioStreamSynchronized.new()
	_tsync.stream_count = tyre_streams.size()
	for i in tyre_streams.size():
		_tsync.set_sync_stream(i, tyre_streams[i])
		_tsync.set_sync_stream_volume(i, SILENT_DB)
	tyres = _player3d(parent, road_bus, _tsync)

static func _player3d(parent: Node, bus: StringName, stream: AudioStream) -> AudioStreamPlayer3D:
	var p := AudioStreamPlayer3D.new()
	p.attenuation_model = AudioStreamPlayer3D.ATTENUATION_DISABLED
	p.max_db = 6.0
	p.attenuation_filter_cutoff_hz = 20500.0
	p.stream = stream
	p.bus = bus
	p.volume_db = -80.0
	parent.add_child(p)
	return p

func free_players() -> void:
	for p in [eng, tyres, skid]:
		if p != null and is_instance_valid(p):
			p.queue_free()
	eng = null
	tyres = null
	skid = null

# ---- drivetrain ---------------------------------------------------------------------------------------------------------------

## advance the drivetrain by dt; returns events for the mixer: {"shift_up": bool, "pop": bool}
func step(dt: float, rng: RandomNumberGenerator) -> Dictionary:
	var ev := {"shift_up": false, "pop": false}
	_dt = dt
	var sp := absf(v.speed)
	var c := v.controls
	var th := clampf(absf(c.throttle), 0.0, 1.0)
	var brk := clampf(c.brake, 0.0, 1.0)
	var idle := float(fdef.idle)
	var redline := float(fdef.redline)
	var limiter := float(fdef.limiter)
	var n := ratios.size()
	since_shift += dt
	# gear choice
	var wheel := sp * ratios[gear - 1]
	var up_rpm := lerpf(idle * 2.7, 0.93 * redline, pow(th, 1.4))
	var down_rpm := lerpf(idle * 1.5, 0.5 * redline, th * th)
	if brk > 0.2:
		down_rpm = maxf(down_rpm, idle * 2.2)
	if _fresh:
		# a car that comes into earshot already moving starts in the gear it would be in, not in first (measured on the pass-by:
		# cars entering at 90 / 120 km/h screamed up through three gears in the distance)
		_fresh = false
		while gear < n and sp * ratios[gear - 1] > up_rpm:
			gear += 1
		rpm = maxf(sp * ratios[gear - 1], idle)
	if shift_left <= 0.0 and since_shift > MIN_GEAR_TIME:
		if gear < n and wheel > up_rpm:
			_shift(gear + 1)
			ev.shift_up = true
		elif gear > 1 and wheel < down_rpm and sp * ratios[gear - 2] < 0.9 * redline:
			_shift(gear - 1)
	wheel = sp * ratios[gear - 1]
	# the torque converter: the engine runs above the wheels at low speed (idle, or toward the launch rpm on the throttle)
	var free_rpm := idle + (float(dt_cfg.launch) - idle) * th
	var target := maxf(wheel, free_rpm)
	target += clampf(v.ph.wheelspin, 0.0, 1.5) * 0.25 * redline * th
	# limiter: fuel cut pulses
	var cut := 1.0
	if lim_left > 0.0:
		lim_left -= dt
		cut = 0.05
		target = limiter - 0.07 * redline
	elif target >= limiter and rpm >= limiter - 40.0 and th > 0.5:
		lim_left = LIMITER_CUT
	target = minf(target, limiter)
	# revs: during a shift they fall (or rise) to the new ratio; otherwise they follow the wheels (coupled) or the throttle (free)
	var tau := 0.05
	if shift_left > 0.0:
		shift_left -= dt
		tau = float(dt_cfg.shift) * 0.35
		if shift_left > float(dt_cfg.shift) * 0.4:
			cut = minf(cut, 0.12)
	elif target > wheel + 50.0:
		tau = 0.12 if target > rpm else 0.25     # free revving: quicker up than down
	rpm += (target - rpm) * (1.0 - exp(-dt / tau))
	rpm = clampf(rpm, idle * 0.9, limiter)
	# load: the throttle; at idle a light load; overrun (0) when the throttle is shut above idle
	var idle_k := 1.0 - smoothstep(idle * 1.05, idle * 1.5, rpm)
	var want := maxf(th, IDLE_LOAD * idle_k) * cut
	# (the cells' volumes change once a frame with no ramp inside the mix: a slower load keeps each step inaudible)
	load += (want - load) * (1.0 - exp(-dt / (LOAD_TAU_UP if want > load else LOAD_TAU_DOWN)))
	# overrun pops after lifting off high revs
	var pops := float(dt_cfg.pops)
	if pops > 0.0:
		if prev_throttle > 0.6 and th < 0.1 and rpm > 0.55 * redline:
			pop_left = 1.3
		if ev.shift_up and th > 0.8 and rng.randf() < 0.6 * pops:
			ev.pop = true
		if pop_left > 0.0:
			pop_left -= dt
			if th > 0.2 or rpm < 0.35 * redline:
				pop_left = 0.0
			elif rng.randf() < dt * 5.0 * pops * (pop_left / 1.3):
				ev.pop = true
	prev_throttle = th
	return ev

func _shift(g: int) -> void:
	gear = g
	shift_left = float(dt_cfg.shift)
	since_shift = 0.0

## 0..1 position of the revs between idle and the redline (tests, describe)
func rev_frac() -> float:
	return clampf((rpm - float(fdef.idle)) / (float(fdef.redline) - float(fdef.idle)), 0.0, 1.0)

func firing_hz() -> float:
	return rpm / 60.0 * float(fdef.cylinders) / 2.0

# ---- voices -------------------------------------------------------------------------------------------------------------------

## base: family gain x level x distance attenuation (linear); wet 0..1; slip_gain: the screech loop's level scale
func apply(base_eng: float, base_tyre: float, wet: float) -> void:
	var g := gate
	# engine cells: bilinear in (log rpm, load)
	var x := clampf(log(rpm / float(fdef.rpms[0])) / _log_step, 0.0, float(_cells - 1))
	var ri := mini(int(x), _cells - 2)
	var fr := x - ri
	var w := {}
	weights.clear()
	var lw: Array[float] = [1.0]
	if _loads == 2:
		lw = [1.0 - load, load]
	for a in 2:
		for li in _loads:
			var wt := (fr if a == 1 else 1.0 - fr) * lw[li]
			var key := "%d_%d" % [ri + a, li]
			weights[key] = wt
			w[(ri + a) * _loads + li] = wt
	for i in _cells * _loads:
		# the first apply after a (re)start jumps straight to the target: the engine fades in on the gate, so there is no step
		_w_now[i] = move_toward(_w_now[i], float(w.get(i, 0.0)), WEIGHT_SLEW * _dt) if eng.playing else float(w.get(i, 0.0))
		var db := maxf(linear_to_db(maxf(_w_now[i], 1e-5)), SILENT_DB)
		if absf(db - _vol_prev[i]) > 0.05:
			_sync.set_sync_stream_volume(i, db)
			_vol_prev[i] = db
	eng.pitch_scale = clampf(rpm / float(fdef.rpmRef) * dop, 0.05, 4.0)
	eng.volume_db = linear_to_db(maxf(base_eng * g, 1e-5))
	eng.global_position = v.pos + Vector3(0.0, 0.5, 0.0)
	if not eng.playing and g > 0.0:
		eng.play()
	# tyres: dry grid by road speed, wet grid by road speed, cross-faded by how wet the road is
	var sp := absf(v.speed)
	var roll := smoothstep(0.3, 4.0, sp)
	_grid_vols(_tsync, 0, dry_axis, sp / TYRE_GRID_SPEED, (1.0 - wet) * roll)
	_grid_vols(_tsync, dry_axis.size(), wet_axis, sp / WET_GRID_SPEED, wet * roll * pow(clampf(sp / WET_GRID_SPEED, 0.0, 1.0), 1.25) * 3.0)
	tyres.pitch_scale = dop
	tyres.volume_db = linear_to_db(maxf(base_tyre, 1e-5))
	tyres.global_position = v.pos
	if not tyres.playing and roll > 0.0:
		tyres.play()

func _grid_vols(s: AudioStreamSynchronized, off: int, axis: Array[float], r: float, level: float) -> void:
	r = clampf(r, axis[0], axis[axis.size() - 1])
	var lo := 0
	while lo < axis.size() - 2 and r > axis[lo + 1]:
		lo += 1
	var f := clampf((r - axis[lo]) / (axis[lo + 1] - axis[lo]), 0.0, 1.0)
	for i in axis.size():
		var wt := 0.0
		if i == lo:
			wt = 1.0 - f
		elif i == lo + 1:
			wt = f
		s.set_sync_stream_volume(off + i, maxf(linear_to_db(maxf(wt * level, 1e-5)), SILENT_DB))

## how hard the tyres are scrubbing, 0..1 (slip angle past the grip peak, wheelspin, a locked rear on the handbrake, ABS braking)
func slip_amount() -> float:
	var sp := absf(v.speed)
	var p := v.ph
	var lat := smoothstep(0.1, 0.3, maxf(p.slip_r, p.slip_f)) * smoothstep(2.0, 6.0, sp)
	var spin := smoothstep(0.05, 0.6, p.wheelspin)
	var hb := (0.9 * smoothstep(2.0, 8.0, sp)) if v.controls.handbrake else 0.0
	var abs_k := (0.15 * smoothstep(5.0, 12.0, sp)) if v.controls.brake > 0.85 else 0.0
	return clampf(maxf(maxf(lat, spin), maxf(hb, abs_k)), 0.0, 1.0)
