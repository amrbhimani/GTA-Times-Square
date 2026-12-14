class_name RenderScale
extends Node
## Renders the 3D world at a fixed pixel budget and upscales it to the window with FSR 1; the 2D HUD stays at full resolution.
##
## Why: the GPU cost of the frame grows with the number of 3D pixels. Measured on the M2 Pro (night, `--bot --perf`):
## a 1600x900 window runs ~40 fps uncapped, but fullscreen on the 3024x1964 Retina panel (5.7 M pixels, 4x as many) drops to
## ~19 fps with ~36 ms of rendering. At this budget fullscreen renders 1512x949 and runs ~34 fps uncapped.
##
## scaling_3d_scale = clamp(sqrt(PIXEL_BUDGET / window pixels), MIN_SCALE, 1) * user_scale, recomputed when the window
## changes size (fullscreen toggles). `user_scale` is the pause menu's "Resolution scale" (100 % = the automatic budget).

## Design choice (2026-12-02): 1600x900, the project's window size, which the lighting and post look were tuned at.
const PIXEL_BUDGET := 1600.0 * 900.0
## Below half resolution FSR 1 visibly smears signage and window grids.
const MIN_SCALE := 0.5

## Tools only (tools/look_shots.gd): pick the scale for this panel size instead of the window's, so a small window shows the
## per-pixel softness of the fullscreen game. Zero = the window's own size.
var panel_override: Vector2i = Vector2i.ZERO:
	set(v):
		panel_override = v
		apply()

# Ultra keeps the display resolution at 100%, even on a high-density screen.
# The pause-menu slider still scales relative to that choice.
var native := false
var user_scale: float = 1.0:
	set(v):
		user_scale = clampf(v, 0.1, 1.0)
		apply()

## Upscaler by name (command line `--upscaler <name>` for A/B tests): fsr1 (spatial), fsr2 (temporal, AMD), metalfx_spatial,
## metalfx_temporal (Apple, Metal driver only), bilinear.
const UPSCALERS := {"fsr1": Viewport.SCALING_3D_MODE_FSR, "fsr2": Viewport.SCALING_3D_MODE_FSR2, "metalfx_spatial": Viewport.SCALING_3D_MODE_METALFX_SPATIAL,
	"metalfx_temporal": Viewport.SCALING_3D_MODE_METALFX_TEMPORAL, "bilinear": Viewport.SCALING_3D_MODE_BILINEAR}
## Measured on the M2 Pro (night, --bot --perf, fullscreen, 1514x950 3D, A/B back to back, 2026-12-08): MetalFX temporal costs
## ~0.5-1 ms more than FSR 1 + MSAA 2x and replaces both: steadier edges (window grids, signage, wires stop crawling) for a
## slightly softer still picture, which PostFX's sharpen (TEMPORAL_SHARPEN) offsets. FSR 2 hung the Metal renderer (no frame
## drawn): not offered by the presets.
static var upscaler: String = "fsr1"
const TEMPORAL_SHARPEN := 0.35

func _ready() -> void:
	name = "RenderScale"
	add_to_group("render_scale")
	var args := OS.get_cmdline_user_args()
	native = bool(Graphics.startup().get("native", false))
	var i := args.find("--upscaler")
	set_upscaler(args[i + 1] if i >= 0 and i + 1 < args.size() else String(Graphics.startup().get("upscaler", "fsr1")))
	get_viewport().size_changed.connect(apply)
	apply()

## Switch the upscaler. The temporal ones (fsr2, metalfx_temporal) do their own anti-aliasing: MSAA is turned off with them
## (Godot does not combine MSAA with a temporal upscaler) and back on (project setting) for the spatial ones.
func set_upscaler(n: String) -> void:
	if n.begins_with("metalfx") and RenderingServer.get_current_rendering_driver_name() != "metal":
		n = "fsr1"                               # MetalFX exists only on the Metal driver (e.g. --rendering-driver vulkan)
	if not UPSCALERS.has(n):
		push_warning("[render_scale] unknown upscaler %s (%s)" % [n, ", ".join(UPSCALERS.keys())])
		return
	upscaler = n
	var vp := get_viewport()
	vp.scaling_3d_mode = UPSCALERS[n]
	var temporal := n == "fsr2" or n == "metalfx_temporal"
	vp.msaa_3d = Viewport.MSAA_DISABLED if temporal else int(ProjectSettings.get_setting("rendering/anti_aliasing/quality/msaa_3d", 0)) as Viewport.MSAA
	for tod in get_tree().get_nodes_in_group("time_of_day"):
		if (tod as TimeOfDay).post != null:
			(tod as TimeOfDay).post.set_param("sharpen", TEMPORAL_SHARPEN if temporal else 0.0)
	apply()

## The automatic scale for a window of `size` pixels.
static func auto_scale(size: Vector2i) -> float:
	var px := maxf(float(size.x) * float(size.y), 1.0)
	return clampf(sqrt(PIXEL_BUDGET / px), MIN_SCALE, 1.0)

func apply() -> void:
	if not is_inside_tree():
		return
	var vp := get_viewport()
	var size := Vector2i(vp.get_visible_rect().size) if panel_override == Vector2i.ZERO else panel_override
	vp.scaling_3d_scale = (1.0 if native else auto_scale(size)) * user_scale
