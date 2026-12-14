class_name RainFx
extends GPUParticles3D
## Falling rain round the camera while it rains (MaterialLibrary.rain_amount > 0, set by Y / the pause menu): thin streaks
## aligned to their velocity, emitted from a box above the camera that follows it, so the drops keep their own world motion.
## The wet roads, puddle ripples and the darker grade are the existing rain look (rf_rain, rf_wetness); this adds the drops.
##
## Cost: one GPU particle system of AMOUNT streaks (additive quads, ~1-2 px wide at the game's resolution). Off switch:
## `enabled` (Graphics preset), and it does nothing while it is dry.

const AMOUNT := 7000                     # design choice: dense enough to read as rain at 1600x900-equivalent, not a curtain
const BOX := Vector3(22.0, 1.0, 22.0)    # emission half-extents round the point above the camera (m)
const FALL := 13.0                       # m/s: a typical raindrop's terminal speed is ~9 m/s; faster reads better on screen

var enabled: bool = true

func _ready() -> void:
	name = "RainFx"
	amount = AMOUNT
	lifetime = 1.6
	preprocess = 1.0
	local_coords = false
	emitting = false
	cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	visibility_aabb = AABB(Vector3(-30, -30, -30), Vector3(60, 45, 60))
	var pm := ParticleProcessMaterial.new()
	pm.emission_shape = ParticleProcessMaterial.EMISSION_SHAPE_BOX
	pm.emission_box_extents = BOX
	pm.direction = Vector3(0.08, -1.0, 0.03)
	pm.spread = 3.0
	pm.initial_velocity_min = FALL * 0.9
	pm.initial_velocity_max = FALL * 1.1
	pm.gravity = Vector3.ZERO
	pm.particle_flag_align_y = true
	pm.scale_min = 0.006
	pm.scale_max = 0.009
	pm.color = Color(0.75, 0.8, 0.9, 1.0)
	process_material = pm
	var q := QuadMesh.new()
	q.size = Vector2(1.0, 1.0)
	draw_pass_1 = q
	var m := ShaderMaterial.new()
	m.shader = preload("res://shaders/fx_glow.gdshader")
	m.set_shader_parameter("shape", 2)
	m.set_shader_parameter("stretch", 1.0)
	m.set_shader_parameter("hdr", 0.22)
	m.set_shader_parameter("stretch_len", 75.0)       # ~0.55 m streaks over a ~7 mm width
	material_override = m

func _process(_dt: float) -> void:
	var r := MaterialLibrary.rain_amount if enabled else 0.0
	var on := r > 0.01
	if on != emitting:
		emitting = on
	if not on:
		return
	amount_ratio = r
	var cam := get_viewport().get_camera_3d()
	if cam != null:
		global_position = cam.global_position + Vector3(0, 11.0, 0) + (-cam.global_basis.z * Vector3(1, 0, 1)) * 8.0
