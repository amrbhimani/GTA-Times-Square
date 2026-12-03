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

var user_scale: float = 1.0:
	set(v):
		user_scale = clampf(v, 0.1, 1.0)
		apply()

func _ready() -> void:
	name = "RenderScale"
	get_viewport().scaling_3d_mode = Viewport.SCALING_3D_MODE_FSR
	get_viewport().size_changed.connect(apply)
	apply()

## The automatic scale for a window of `size` pixels.
static func auto_scale(size: Vector2i) -> float:
	var px := maxf(float(size.x) * float(size.y), 1.0)
	return clampf(sqrt(PIXEL_BUDGET / px), MIN_SCALE, 1.0)

func apply() -> void:
	if not is_inside_tree():
		return
	var vp := get_viewport()
	vp.scaling_3d_scale = auto_scale(vp.get_visible_rect().size) * user_scale
