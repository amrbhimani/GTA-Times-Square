class_name Signals
extends RefCounted
## Traffic signal phases (the timing half of src/world/street/signals.js; the meshes are built by the exporter).
## One controller per intersection of level.json, all on the same 56 s plan, each shifted by a position-based offset (a
## rough green wave along Meridian). Traffic and pedestrians query it; whoever draws the lamps listens to `changed`.
##
##   var sg := Signals.new(); sg.setup(level); sg.update(dt)
##   sg.state_for("seventh_w42", "x")  -> "green" | "amber" | "red"     ('x' = east-west traffic, 'z' = north-south)
##   sg.walk_for(sig, "x")             -> 0 don't walk, 1 walk, 2 flashing don't walk (the pedestrian crossing along 'x')
##   sg.changed(sig)                   a controller moved to a new state (lamp colours, walk lamps)
## Lamp colours: lamp_color(state) / lamp_emission(state) for a lit lamp; bind_lights() maps lights.json 'signal'
## entries to (intersection, axis) so the exported lights can be recoloured on `changed`.

# Signal plan, seconds. EW = the east-west street's traffic.
const G1 := 20.0
const A1 := 3.5
const R1 := 2.0
const G2 := 19.0
const A2 := 3.5
const R2 := 2.0
const CYCLE := G1 + A1 + R1 + G2 + A2 + R2
const WALK_CLEAR := 8.0     # flashing don't-walk before the parallel green ends

# lit-lamp emission (linear rgb, HDR) and the glow light colours, from the JS
const LIT := {"red": Color(11, 0.5, 0.16), "amber": Color(10, 4.4, 0.2), "green": Color(0.3, 9, 4.6)}
const HEX := {"red": 0xff2a14, "amber": 0xffa21e, "green": 0x2cffa4}
const DIM := 0.016

signal changed(sig: Light)

class Light extends RefCounted:
	var id: String = ""
	var x: float = 0.0
	var z: float = 0.0
	var half_x: float = 9.0
	var half_z: float = 9.0
	var terminal: bool = false
	var ew: String = "red"
	var ns: String = "green"
	var walk_ew: int = 0
	var walk_ns: int = 0
	var offset: float = 0.0
	var t: float = 0.0
	var key: int = -1
	## state for traffic travelling along an axis: 'x' (east-west) or 'z' (north-south)
	func state_for(axis: String) -> String:
		return ew if axis == "x" else ns

var lights: Array[Light] = []
var by_id: Dictionary = {}
var time: float = 31.0
var flash: bool = false
var enabled: bool = true

func setup(level: Dictionary) -> void:
	lights.clear()
	by_id.clear()
	for it in level.get("intersections", []):
		var s := Light.new()
		s.id = it["id"]
		s.x = it["x"]
		s.z = it["z"]
		s.half_x = it.get("halfX", 9.0)
		s.half_z = it.get("halfZ", 9.0)
		s.terminal = bool(it.get("terminal", false))
		# a rough green wave along Meridian, half a cycle out of step between neighbours elsewhere
		s.offset = fposmod((s.x / 100.0) * 7.0 + (s.z / 80.0) * 11.0 + 200.0, CYCLE)
		lights.append(s)
		by_id[s.id] = s
	_apply_all(false)

func find(id: String) -> Light:
	return by_id.get(id, null)

func state_for(id: String, axis: String) -> String:
	var s: Light = by_id.get(id, null)
	return s.state_for(axis) if s != null else "green"

## The signalled intersection at or near a point, or null (G.street.signalAt).
func at(x: float, z: float, pad: float = 0.0) -> Light:
	for s in lights:
		if absf(x - s.x) < s.half_x + pad and absf(z - s.z) < s.half_z + pad:
			return s
	return null

## Seconds the lamp for an axis ('x' | 'z') has been red (0 when it is not red).
static func red_age(s: Light, axis: String) -> float:
	if axis == "x":
		return s.t - (G1 + A1) if s.t >= G1 + A1 else 0.0
	if s.t >= G1 + A1 + R1 + G2 + A2:
		return s.t - (G1 + A1 + R1 + G2 + A2)
	if s.t < G1 + A1 + R1:
		return s.t + (CYCLE - (G1 + A1 + R1 + G2 + A2))
	return 0.0

## pedestrians crossing along an axis: 0 don't walk, 1 walk, 2 flashing don't walk
static func walk_for(s: Light, axis: String) -> int:
	return s.walk_ew if axis == "x" else s.walk_ns

# [ew, ns, walkAlongEW, walkAlongNS] at plan time t
static func state_at(t: float) -> Array:
	if t < G1:
		return ["green", "red", 1 if t < G1 - WALK_CLEAR else 2, 0]
	if t < G1 + A1:
		return ["amber", "red", 0, 0]
	if t < G1 + A1 + R1:
		return ["red", "red", 0, 0]
	var u := t - (G1 + A1 + R1)
	if u < G2:
		return ["red", "green", 0, 1 if u < G2 - WALK_CLEAR else 2]
	if u < G2 + A2:
		return ["red", "amber", 0, 0]
	return ["red", "red", 0, 0]

func update(dt: float) -> void:
	if enabled:
		time += dt
	flash = fmod(time, 1.0) < 0.5
	_apply_all(true)

func _apply_all(emit: bool) -> void:
	for s in lights:
		var t := fposmod(time + s.offset, CYCLE)
		var st := state_at(t)
		s.t = t
		s.ew = st[0]
		s.ns = st[1]
		s.walk_ew = st[2]
		s.walk_ns = st[3]
		var key := "rag".find(String(st[0])[0]) + 3 * "rag".find(String(st[1])[0]) + 9 * int(st[2]) + 27 * int(st[3]) \
			+ (81 if (flash and (int(st[2]) == 2 or int(st[3]) == 2)) else 0)
		if key != s.key:
			s.key = key
			if emit:
				changed.emit(s)

## Colour of a lit lamp of this state ('red'|'amber'|'green') as an HDR emission colour; a lamp that is not lit is
## lamp_emission * DIM.
static func lamp_emission(lamp: String, lit: bool) -> Color:
	var c: Color = LIT[lamp]
	var k := 1.0 if lit else DIM
	return Color(c.r * k, c.g * k, c.b * k)

## Colour of the glow lights (the 'signal' lights of lights.json) for a state
static func lamp_color(state: String) -> Color:
	return Color.hex(int(HEX[state]) * 256 + 255)

## Map lights.json entries (cat 'signal') to intersections: returns [{index, id, axis:'x'|'z', type}] where axis is the
## traffic the head faces ('x' = the east-west street's traffic: the head looks along x). 'spot' = a lamp glow,
## 'point' = the coloured wash on the mast; point lights have no dir and are matched to the nearest intersection only
## (their axis is '' and they follow the state of whichever phase their colour matches at export time: not resolvable here,
## so the lamp module should colour them by the axis of the nearest spot light).
func bind_lights(light_list: Array) -> Array:
	var out: Array = []
	for i in light_list.size():
		var l: Dictionary = light_list[i]
		if l.get("cat", "") != "signal":
			continue
		var p: Array = l["pos"]
		var best: Light = null
		var bd := 1e9
		for s in lights:
			var dx := maxf(0.0, absf(float(p[0]) - s.x) - s.half_x)
			var dz := maxf(0.0, absf(float(p[2]) - s.z) - s.half_z)
			var d := dx * dx + dz * dz
			if d < bd:
				bd = d
				best = s
		if best == null or bd > 12.0 * 12.0:
			continue
		var axis := ""
		if l.has("dir"):
			var d: Array = l["dir"]
			axis = "x" if absf(float(d[0])) > absf(float(d[2])) else "z"
		out.append({"index": i, "id": best.id, "axis": axis, "type": l.get("type", "")})
	return out
