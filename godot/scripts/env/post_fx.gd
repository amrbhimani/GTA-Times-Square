class_name PostFX
extends CanvasLayer
## Full-screen finish (grade, vignette, grain, optional sharpen / chromatic aberration): the part of src/render/post.js
## that Godot lacks. Bloom, AO, tone mapping and fog are Environment features set by TimeOfDay.
## One ColorRect, one shader (res://shaders/post_grade.gdshader), runs on the tone-mapped picture.

const SHADER := preload("res://shaders/post_grade.gdshader")

var enabled: bool = true:
	set(v):
		enabled = v
		if _rect:
			_rect.visible = v

var _rect: ColorRect
var _mat: ShaderMaterial

func _init() -> void:
	layer = 100
	name = "PostFX"
	_rect = ColorRect.new()
	_rect.set_anchors_preset(Control.PRESET_FULL_RECT)
	_rect.mouse_filter = Control.MOUSE_FILTER_IGNORE
	_mat = ShaderMaterial.new()
	_mat.shader = SHADER
	_rect.material = _mat
	add_child(_rect)

func _process(_dt: float) -> void:
	var sz := get_viewport().get_visible_rect().size
	_mat.set_shader_parameter("aspect", sz.x / maxf(sz.y, 1.0))
	_mat.set_shader_parameter("seed", float(Engine.get_process_frames() % 64))

## preset.post block of src/data/tod.js (exposure and bloom are handled by the Environment, not here).
func set_look(k: Dictionary) -> void:
	_mat.set_shader_parameter("vignette", float(k.get("vignette", 0.42)))
	_mat.set_shader_parameter("black", float(k.get("black", 0.002)))
	_mat.set_shader_parameter("pivot", float(k.get("pivot", 0.42)))
	_mat.set_shader_parameter("contrast", float(k.get("contrast", 1.2)))
	_mat.set_shader_parameter("sat", float(k.get("sat", 1.3)))
	_mat.set_shader_parameter("white", float(k.get("white", 1.1)))
	_mat.set_shader_parameter("shoulder", float(k.get("shoulder", 0.0)))
	var t: Array = k.get("tone", [0.95, 1.0, 1.07, 1.04, 1.0, 0.95])
	_mat.set_shader_parameter("tone_lo", Vector3(t[0], t[1], t[2]))
	_mat.set_shader_parameter("tone_hi", Vector3(t[3], t[4], t[5]))

func set_param(param: String, value: Variant) -> void:
	_mat.set_shader_parameter(param, value)
