class_name GameInput
extends RefCounted
## What src/core/input.js gives the game each frame, over the InputMap actions of InputSetup:
## down(action), pressed(action) (true only on the frame it went down), strength(action) (analog 0..1), mouse_dx / mouse_dy
## (look delta this frame, pixels, mouse plus right stick), and a virtual layer (hold / release / tap / look) that tests and
## the drive bot use. begin_frame(dt) once per frame before reading; end_frame() after.
## `Input.action_press()` from a script is read like a key, so a bot may use either layer.

var mouse_dx: float = 0.0
var mouse_dy: float = 0.0
var mouse_wheel: int = 0
## when false, raw mouse motion is ignored (menus, mouse not captured)
var look_enabled: bool = true

var _acc_x: float = 0.0
var _acc_y: float = 0.0
var _prev: Dictionary = {}
var _now: Dictionary = {}
var _virt_hold: Dictionary = {}
var _virt_tap: Dictionary = {}
var _virt_dx: float = 0.0
var _virt_dy: float = 0.0

func _init() -> void:
	InputSetup.register()

## Feed from the owner's _input(event): mouse motion while captured.
func feed(event: InputEvent) -> void:
	if event is InputEventMouseMotion and look_enabled and Input.mouse_mode == Input.MOUSE_MODE_CAPTURED:
		var mm := event as InputEventMouseMotion
		_acc_x += mm.relative.x
		_acc_y += mm.relative.y

func begin_frame(dt: float) -> void:
	_now.clear()
	for b: Dictionary in InputSetup.BINDINGS:
		var a: String = b.action
		_now[a] = Input.is_action_pressed(a) or _virt_hold.has(a) or _virt_tap.has(a)
	var dx := _acc_x + _virt_dx
	var dy := _acc_y + _virt_dy
	# right stick: curved so a small tilt aims finely, pixels per second like input.js PAD.LOOK
	var rs := Input.get_vector("look_left", "look_right", "look_up", "look_down", InputSetup.PAD_DEAD)
	var m := rs.length()
	if m > 0.0:
		var k := pow(m, InputSetup.PAD_EXPO) / m * InputSetup.PAD_LOOK * minf(dt, 0.1)
		dx += rs.x * k
		dy += rs.y * k * InputSetup.PAD_LOOK_Y
	mouse_dx = dx
	mouse_dy = dy
	_acc_x = 0.0
	_acc_y = 0.0
	_virt_dx = 0.0
	_virt_dy = 0.0

func end_frame() -> void:
	_prev = _now.duplicate()
	_virt_tap.clear()

func down(action: String) -> bool:
	return _now.get(action, false)

func pressed(action: String) -> bool:
	return _now.get(action, false) and not _prev.get(action, false)

## analog value 0..1 (a trigger's pull, a stick's tilt; keys give 0 or 1)
func strength(action: String) -> float:
	if _virt_hold.has(action):
		return float(_virt_hold[action])
	return maxf(Input.get_action_strength(action), 1.0 if _virt_tap.has(action) else 0.0)

# ---- virtual input for automated play ----------------------------------------------------------------
func hold(action: String, amount: float = 1.0) -> void:
	_virt_hold[action] = amount

func release(action: String) -> void:
	_virt_hold.erase(action)

func tap(action: String) -> void:
	_virt_tap[action] = true

func look(dx: float, dy: float) -> void:
	_virt_dx += dx
	_virt_dy += dy

func clear() -> void:
	_virt_hold.clear()
	_virt_tap.clear()
