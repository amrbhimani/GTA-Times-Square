class_name LeadLight
extends Node3D
## Character lighting for the lead at night: a soft fill from the camera side and a rim from behind, both lighting only the
## lead (his meshes get render layer LAYER added; the lights' cull mask is that layer alone), so he reads against the street
## without lighting the street. The rim takes the colour of the strongest billboard spill light when there is one.
##
## Cost: two unshadowed lights touching a few thousand pixels. Off switch: `enabled` (pause menu Graphics); the energies are
## TimeOfDay look "lead_fill" / "lead_rim" (0 by day).

## Render layer 20 (bit 19): used by nothing else in the project (layers are only ever left at the default 1).
const LAYER := 1 << 19
const FILL_RANGE := 4.5
const RIM_RANGE := 5.0

var enabled: bool = true:
	set(v):
		enabled = v
		_fill.visible = v and _fill_e > 0.0
		_rim.visible = v and _rim_e > 0.0

## The lead's visual root (Player.character). Found from the current scene's `player` when not set.
var target: Node3D

var _fill := OmniLight3D.new()
var _rim := SpotLight3D.new()
var _fill_e := 0.0
var _rim_e := 0.0
var _tod: TimeOfDay
var _screens: ScreenLights
var _tagged: Dictionary = {}           # instance id -> true: meshes already on LAYER
var _tag_t := 0.0

func setup(tod: TimeOfDay, screens: ScreenLights) -> void:
	_tod = tod
	_screens = screens
	tod.changed.connect(func(_n, _p): _apply())
	_apply()

func _ready() -> void:
	name = "LeadLight"
	for l: Light3D in [_fill, _rim]:
		l.light_cull_mask = LAYER
		l.shadow_enabled = false
		l.light_specular = 0.5
		l.visible = false
		add_child(l)
	_fill.omni_range = FILL_RANGE
	_fill.omni_attenuation = 1.0
	_fill.light_color = Color(0.85, 0.9, 1.0)
	_rim.spot_range = RIM_RANGE
	_rim.spot_angle = 28.0
	_rim.spot_angle_attenuation = 0.6
	_rim.light_specular = 1.0

func _apply() -> void:
	_fill_e = float(_tod.look("lead_fill", 0.0))
	_rim_e = float(_tod.look("lead_rim", 0.0))

func _process(dt: float) -> void:
	if target == null or not is_instance_valid(target):
		var sc := get_tree().current_scene
		var pl: Variant = sc.get("player") if sc != null else null
		target = pl.character if pl != null and is_instance_valid(pl) else null
		_tagged.clear()
	var cam := get_viewport().get_camera_3d()
	var on := enabled and target != null and target.is_visible_in_tree() and cam != null and (_fill_e > 0.0 or _rim_e > 0.0)
	_fill.visible = on and _fill_e > 0.0
	_rim.visible = on and _rim_e > 0.0
	if not on:
		return
	# the lead's meshes can change (weapons, props, outfits): re-tag twice a second
	_tag_t -= dt
	if _tag_t <= 0.0:
		_tag_t = 0.5
		for g in target.find_children("*", "GeometryInstance3D", true, false):
			if not _tagged.has(g.get_instance_id()):
				(g as GeometryInstance3D).layers |= LAYER
				_tagged[g.get_instance_id()] = true
	var chest := target.global_position + Vector3(0, 1.35, 0)
	var to_cam := cam.global_position - chest
	to_cam.y = 0.0
	var dist := to_cam.length()
	if dist < 0.01:
		return
	var side := to_cam.normalized()
	var right := side.cross(Vector3.UP)
	# fill: up and to the right of the camera's line, 2.2 m from the lead (a key-ish fill, not a flat flash)
	_fill.global_position = chest + side * 2.0 + right * 0.9 + Vector3(0, 0.9, 0)
	_fill.light_energy = _fill_e
	# rim: behind the lead, above his head, pointing back at his shoulders and the camera
	var rim_pos := chest - side * 2.2 - right * 0.6 + Vector3(0, 1.3, 0)
	_rim.global_transform = Transform3D(Basis.looking_at(chest + Vector3(0, 0.2, 0) - rim_pos, Vector3.UP), rim_pos)
	_rim.light_energy = _rim_e
	_rim.light_color = _screens.strongest_colour(Color(0.75, 0.85, 1.0)) if _screens != null else Color(0.75, 0.85, 1.0)
