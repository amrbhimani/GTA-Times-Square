class_name PlaceholderCharacter
extends Node3D
## Stand-in for the real character (later phase): a capsule body and a box head, about 1.8 m tall, feet at the node origin.
## It implements the interface player.js uses on a character, so the real one can be dropped in: set_state(state),
## play(anim), pos / heading, set_motion(dict), head_pos(), plus the `jump` dictionary the player fills while airborne.
## Anything the Player is given as `character` only needs these members (duck-typed).
##
## states: "normal", "hidden" (first person), "driving" (seated: sunk a little, as in a car)

var heading: float:
	get:
		return rotation.y
	set(h):
		rotation.y = h
var state: String = "normal"
var anim: String = ""
var motion: Dictionary = {}
var jump: Variant = null   # {phase, t, dur, ...} while jumping, else null
var seat_t: float = 0.0
var height: float = 1.8
var radius: float = 0.35
var _body: MeshInstance3D
var _head: MeshInstance3D
var _nose: MeshInstance3D

func _init() -> void:
	name = "Character"
	var skin := StandardMaterial3D.new()
	skin.albedo_color = Color(0.85, 0.62, 0.48)
	var cloth := StandardMaterial3D.new()
	cloth.albedo_color = Color(0.12, 0.25, 0.55)
	_body = MeshInstance3D.new()
	var cap := CapsuleMesh.new()
	cap.radius = 0.27
	cap.height = 1.55
	_body.mesh = cap
	_body.position = Vector3(0, 0.775, 0)
	_body.material_override = cloth
	add_child(_body)
	_head = MeshInstance3D.new()
	var hm := BoxMesh.new()
	hm.size = Vector3(0.24, 0.26, 0.26)
	_head.mesh = hm
	_head.position = Vector3(0, 1.67, 0)
	_head.material_override = skin
	add_child(_head)
	# a nose box so the facing direction (+Z) reads
	_nose = MeshInstance3D.new()
	var nm := BoxMesh.new()
	nm.size = Vector3(0.06, 0.06, 0.1)
	_nose.mesh = nm
	_nose.position = Vector3(0, 1.66, 0.17)
	_nose.material_override = skin
	add_child(_nose)

func set_state(s: String) -> void:
	state = s
	visible = s != "hidden"
	# seated: the whole body sinks 0.5 m so the head sits in the cabin, under the roof
	var sink := -0.5 if s == "driving" else 0.0
	_body.position.y = 0.775 + sink
	_head.position.y = 1.67 + sink
	_nose.position.y = 1.66 + sink

func play(a: String, _arg: Variant = null) -> void:
	anim = a

func set_motion(m: Dictionary) -> void:
	motion = m

## head position in the world (the camera frames this)
func head_pos() -> Vector3:
	return global_position + Vector3(0, 1.62, 0)
