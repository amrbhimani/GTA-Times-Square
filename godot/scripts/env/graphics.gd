class_name Graphics
extends RefCounted
## Graphics quality presets (pause menu "Graphics": Low / Medium / High / Ultra). Each preset is a set of switches on the paid
## effects of the render overhaul; the measured costs are in godot/PORT.md (Look and render cost). High is the default the
## look was tuned at.
##
## Nodes find each other by group: TimeOfDay is in "time_of_day", WeaponFx in "weapon_fx".

const NAMES := ["low", "medium", "high", "ultra"]
const DEFAULT := "high"

const PRESETS := {
	"low": {"ssr": false, "ssao": false, "ssil": false, "volumetric": false, "screen_lights": 4, "lead_light": true, "fx": 0, "shadow_cascades": 2, "rain": true, "upscaler": "fsr1"},
	"medium": {"ssr": true, "ssao": true, "ssil": false, "volumetric": false, "screen_lights": 8, "lead_light": true, "fx": 1, "shadow_cascades": 4, "rain": true, "upscaler": "metalfx_temporal"},
	"ultra": {"ssr": true, "ssao": true, "ssil": true, "volumetric": false, "screen_lights": 18, "lead_light": true, "fx": 1, "shadow_cascades": 4, "rain": true, "upscaler": "bilinear", "native": true},
	"high": {"ssr": true, "ssao": true, "ssil": false, "volumetric": false, "screen_lights": 12, "lead_light": true, "fx": 1, "shadow_cascades": 4, "rain": true, "upscaler": "metalfx_temporal"},
}

static var current: String = DEFAULT

## The switches to start with: the current preset, overridden from the command line (A/B cost measurements):
##   --graphics low|medium|high|ultra       --gfx key=value,key=value   (e.g. --gfx screen_lights=0,lead_light=false,ssil=true)
static var _startup_printed := false
static func startup() -> Dictionary:
	var args := OS.get_cmdline_user_args()
	var i := args.find("--graphics")
	if i >= 0 and i + 1 < args.size() and PRESETS.has(args[i + 1]):
		current = args[i + 1]
	var p: Dictionary = (PRESETS[current] as Dictionary).duplicate()
	i = args.find("--gfx")
	if i >= 0 and i + 1 < args.size():
		for kv in args[i + 1].split(","):
			var a := kv.split("=")
			if a.size() == 2:
				p[a[0]] = str_to_var(a[1])
	if i >= 0 and not _startup_printed:
		_startup_printed = true
		print("[graphics] %s %s" % [current, p])
	return p

## Apply preset `name` to everything in `tree` that has a switch.
static func apply(tree: SceneTree, name: String) -> void:
	if not PRESETS.has(name):
		push_warning("[graphics] unknown preset " + name)
		return
	current = name
	var p: Dictionary = PRESETS[name]
	for tod: TimeOfDay in tree.get_nodes_in_group("time_of_day"):
		tod.set_quality(p)
	for fx in tree.get_nodes_in_group("weapon_fx"):
		fx.set("quality", int(p["fx"]))
	for rs: RenderScale in tree.get_nodes_in_group("render_scale"):
		rs.native = bool(p.get("native", false))
		rs.set_upscaler(String(p["upscaler"]))
