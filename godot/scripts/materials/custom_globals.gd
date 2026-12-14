class_name CustomGlobals
extends Node
## Keeps the time-of-day dependent values of the custom materials (CustomMaterials) in step with TimeOfDay: the window, sign,
## interior and skyline glow gains, the LED wall level (led.js screenLevel), the billboard veil and sky glow, tower glass sky
## reflection, foliage wetness. Add one to a scene (it finds the TimeOfDay node among its siblings / ancestors' children) or
## call CustomGlobals.attach(tod). Time itself comes from the shader global rf_time (TimeOfDay writes it).

@export var tod: TimeOfDay

static var _preset: Dictionary = {}
static var _tod: TimeOfDay = null

static func attach(t: TimeOfDay) -> CustomGlobals:
	var g := CustomGlobals.new()
	g.tod = t
	t.add_child(g)
	return g

func _ready() -> void:
	if tod == null:
		tod = _find_tod(get_tree().root)
	if tod:
		_tod = tod
		tod.changed.connect(_on_changed)
		if not tod.preset.is_empty():
			_on_changed(tod.current, tod.preset)

func _find_tod(n: Node) -> TimeOfDay:
	if n is TimeOfDay:
		return n
	for c in n.get_children():
		var r := _find_tod(c)
		if r:
			return r
	return null

func _on_changed(_name: String, preset: Dictionary) -> void:
	_preset = preset
	for e in CustomMaterials.registered():
		apply_to(e["mat"], e["kind"], e["extra"])

static func _glow(k: String) -> float:
	return float((_preset.get("glow", {}) as Dictionary).get(k, 1.0))

## led.js screenLevel(p): screen white in scene units, how much of a day it is, the daylight wash on the black face.
static func screen_level(p: Dictionary) -> Dictionary:
	var sun: Dictionary = p["sun"]
	var c := int(sun["color"])
	var lum := (((c >> 16) & 255) * 0.2126 + ((c >> 8) & 255) * 0.7152 + (c & 255) * 0.0722) / 255.0
	var env := float((p["sky"] as Dictionary).get("env", 1.0))
	var pre := float((p["post"] as Dictionary).get("exposure", 1.0)) * 0.32
	var sunlit := (float(sun["intensity"]) * 0.255 * lum + env * 0.6) * pre
	var t := clampf(sunlit / 0.6, 0.0, 1.0)
	var day := t * t * (3.0 - 2.0 * t)
	var white := 0.93 + (0.53 - 0.93) * day
	var amb := (float(sun["intensity"]) * 0.3 / PI * lum + env * 0.5) * 0.02
	return {"k": white / pre, "day": day, "wash": Vector3(amb, amb, amb * 1.06)}

static func apply_to(m: Material, kind: String, extra: Dictionary) -> void:
	if _preset.is_empty() or not (m is ShaderMaterial):
		return
	var sm := m as ShaderMaterial
	match kind:
		"windows":
			sm.set_shader_parameter("bld_lit", Vector2(_glow("windows"), _glow("windowsOn")))
		"signs":
			sm.set_shader_parameter("glow", _glow("signs"))
		"interiors":
			sm.set_shader_parameter("glow", _glow("interiors"))
		"foliage":
			sm.set_shader_parameter("rough_wet", 0.95 - 0.53 * minf(1.0, float(_preset.get("wetness", 0.85)) / 0.85))
		"skyline":
			sm.set_shader_parameter("win_gain", _glow("skyline"))
			if extra.get("tower", false):
				_apply_tower_sky(sm)
		"wet":
			sm.set_shader_parameter("wetness", float(_preset.get("wetness", 0.85)))
		"paint":
			sm.set_shader_parameter("wet", clampf(float(_preset.get("wetness", 0.85)) / 0.85, 0.0, 1.0))
		"screens":
			var L := screen_level(_preset)
			var k: float = float(L["k"]) * _glow("screens")
			var kk: float = k * (1.05 if extra.get("feature", false) else 1.0)
			sm.set_shader_parameter("screen_k", kk)
			var w: Vector3 = L["wash"]
			sm.set_shader_parameter("wash", w / maxf(k, 1e-4))
			sm.set_shader_parameter("sat", 1.0 + 0.15 * float(L["day"]))
		"veil":
			var L2 := screen_level(_preset)
			var night := 1.0 - float(L2["day"])
			sm.set_shader_parameter("veil", float(L2["k"]) * _glow("screens") * (0.12 + 0.88 * night))
		"sky_glow":
			var L3 := screen_level(_preset)
			var night3 := 1.0 - float(L3["day"])
			var f := 0.05 * float(L3["k"]) * _glow("screens") * night3
			f *= float((_preset.get("look", {}) as Dictionary).get("sky_glow_k", 1.0))   # TodLook: the procedural night sky carries most of the glow
			# half the colour of the screens (taken as the square's usual mix), half the sodium and tungsten of the rest of the city
			var g := Vector3(0.55, 0.45, 0.40)
			var mx := maxf(g.x, maxf(g.y, g.z))
			sm.set_shader_parameter("sky", Vector3(f * (0.5 * g.x / mx + 0.5), f * (0.5 * g.y / mx + 0.41), f * (0.5 * g.z / mx + 0.32)))

static func _apply_tower_sky(sm: ShaderMaterial) -> void:
	if _tod == null or _tod.env == null or _tod.env.sky == null:
		return
	var skm := _tod.env.sky.sky_material as ShaderMaterial
	if skm == null:
		return
	sm.set_shader_parameter("tower_sky", skm.get_shader_parameter("tPano"))
	sm.set_shader_parameter("tower_rot", skm.get_shader_parameter("rot"))
	sm.set_shader_parameter("tower_sky_gain", float(skm.get_shader_parameter("gain")))
