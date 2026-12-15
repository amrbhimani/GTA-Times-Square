class_name InputSetup
extends RefCounted
## Port of src/game/bindings.js (the controls table) and the registering half of src/core/input.js.
## project.godot is not edited: InputSetup.register() adds every action to the InputMap at runtime (idempotent).
## Keys are the same as the browser game; pad buttons are the same Xbox layout input.js maps.
## Mouse: look is captured pointer movement, 0.0024 rad/px on foot, 0.003 / 0.002 orbiting the car (see Player).
## Gamepad: left stick moves / steers, right stick looks (curve and speed from input.js PAD), triggers throttle / brake,
## buttons as the table's `pad` entries. The phone controller (src/phone/) is not ported.

const PAD_DEAD := 0.16
const PAD_TRIG := 0.06
const PAD_TRIG_ON := 0.3
const PAD_LOOK := 1000.0   # mouse pixels a second at full tilt
const PAD_LOOK_Y := 0.68
const PAD_EXPO := 1.8
## radians per mouse pixel
const SENS_FOOT := 0.0024
const SENS_FOOT_SCOPED := 0.0024 * 0.2
const SENS_CAR_YAW := 0.003
const SENS_CAR_PITCH := 0.002

# The table. keys: Godot key / mouse button names ("Mouse0" left, "Mouse2" right in the JS, "Wheel"), pad: pad button names.
# action: the InputMap action name; `hold` actions last while held.
const BINDINGS: Array = [
	{"action": "move_forward", "group": "On foot", "keys": ["W"], "pad": [], "label": "Walk forward"},
	{"action": "move_left", "group": "On foot", "keys": ["A"], "pad": [], "label": "Walk left"},
	{"action": "move_back", "group": "On foot", "keys": ["S"], "pad": [], "label": "Walk back"},
	{"action": "move_right", "group": "On foot", "keys": ["D"], "pad": [], "label": "Walk right (the left stick: tilt further to go faster)"},
	{"action": "sprint", "group": "On foot", "keys": ["Shift"], "pad": ["A"], "hold": true, "label": "Sprint (hold), jog (tap)"},
	{"action": "jump", "group": "On foot", "keys": ["Space"], "pad": ["X"], "label": "Jump (a hop standing, a leap on the move)"},
	{"action": "enter", "group": "On foot", "keys": ["F"], "pad": ["Y"], "label": "Get in a car"},
	{"action": "throttle", "group": "In a car", "keys": ["W"], "pad": ["RT"], "label": "Accelerate"},
	{"action": "brake", "group": "In a car", "keys": ["S"], "pad": ["LT"], "label": "Brake, then reverse"},
	{"action": "steer_left", "group": "In a car", "keys": ["A"], "pad": ["LStickL"], "label": "Steer left"},
	{"action": "steer_right", "group": "In a car", "keys": ["D"], "pad": ["LStickR"], "label": "Steer right"},
	{"action": "handbrake", "group": "In a car", "keys": ["Space"], "pad": ["B"], "hold": true, "label": "Handbrake"},
	{"action": "exit", "group": "In a car", "keys": ["F"], "pad": ["Y"], "label": "Get out (when nearly stopped)"},
	{"action": "siren", "group": "In a car", "keys": ["E"], "pad": ["L3"], "label": "Siren and lights on or off (in a police car)"},
	{"action": "aim", "group": "Weapons", "keys": ["Mouse2"], "pad": ["LT"], "hold": true, "label": "Aim (the sniper rifle: scope)"},
	{"action": "fire", "group": "Weapons", "keys": ["Mouse0"], "pad": ["RT"], "label": "Fire, punch, slash, throw"},
	{"action": "reload", "group": "Weapons", "keys": ["R"], "pad": ["B"], "label": "Reload"},
	{"action": "wheel", "group": "Weapons", "keys": ["Q"], "pad": ["LB"], "hold": true, "label": "Weapon wheel"},
	{"action": "slot_1", "group": "Weapons", "keys": ["1"], "pad": [], "label": "Fists"},
	{"action": "slot_2", "group": "Weapons", "keys": ["2"], "pad": [], "label": "Knife"},
	{"action": "slot_3", "group": "Weapons", "keys": ["3"], "pad": [], "label": "Pistol"},
	{"action": "slot_4", "group": "Weapons", "keys": ["4"], "pad": [], "label": "Rocket launcher"},
	{"action": "slot_5", "group": "Weapons", "keys": ["5"], "pad": [], "label": "Shotgun"},
	{"action": "slot_6", "group": "Weapons", "keys": ["6"], "pad": [], "label": "Rifle"},
	{"action": "slot_7", "group": "Weapons", "keys": ["7"], "pad": [], "label": "Sniper"},
	{"action": "slot_8", "group": "Weapons", "keys": ["8"], "pad": [], "label": "Grenades"},
	{"action": "cycle_next", "group": "Weapons", "keys": ["WheelDown"], "pad": ["Right"], "label": "Next weapon"},
	{"action": "cycle_prev", "group": "Weapons", "keys": ["WheelUp"], "pad": ["Left"], "label": "Previous weapon"},
	{"action": "look_left", "group": "Camera", "keys": [], "pad": ["RStickL"], "label": "Look (mouse motion is read directly)"},
	{"action": "look_right", "group": "Camera", "keys": [], "pad": ["RStickR"], "label": "Look right"},
	{"action": "look_up", "group": "Camera", "keys": [], "pad": ["RStickU"], "label": "Look up"},
	{"action": "look_down", "group": "Camera", "keys": [], "pad": ["RStickD"], "label": "Look down"},
	{"action": "view", "group": "Camera", "keys": ["V"], "pad": ["R3"], "label": "First or third person"},
	{"action": "tod", "group": "Time of day and display", "keys": ["T"], "pad": [], "label": "Next time of day"},
	{"action": "resolution", "group": "Time of day and display", "keys": ["P"], "pad": [], "label": "Picture resolution"},
	{"action": "fps", "group": "Time of day and display", "keys": ["G"], "pad": [], "label": "Frame rate counter"},
	{"action": "hud", "group": "Time of day and display", "keys": ["H"], "pad": ["Back"], "label": "Hide or show the display"},
	{"action": "retry", "group": "Game", "keys": ["Enter"], "pad": ["A"], "label": "Continue"},
	{"action": "pause", "group": "Game", "keys": ["Escape"], "pad": ["Start"], "label": "Pause"},
	{"action": "menu_up", "group": "Game", "keys": ["Up"], "pad": ["Up"], "label": "Menu up"},
	{"action": "menu_down", "group": "Game", "keys": ["Down"], "pad": ["Down"], "label": "Menu down"},
	{"action": "adjust_left", "group": "Game", "keys": ["Left"], "pad": ["LB"], "label": "Menu left"},
	{"action": "adjust_right", "group": "Game", "keys": ["Right"], "pad": ["RB"], "label": "Menu right"},
	{"action": "zoom_in", "group": "Game", "keys": ["Equal"], "pad": [], "label": "Pause map: zoom in"},
	{"action": "zoom_out", "group": "Game", "keys": ["Minus"], "pad": [], "label": "Pause map: zoom out"},
	{"action": "rain", "group": "Game", "keys": ["Y"], "pad": [], "label": "Rain on or off"},
	{"action": "phone", "group": "Game", "keys": ["K"], "pad": [], "label": "Phone controller"},
]

const _PAD_BUTTON := {
	"A": JOY_BUTTON_A, "B": JOY_BUTTON_B, "X": JOY_BUTTON_X, "Y": JOY_BUTTON_Y, "LB": JOY_BUTTON_LEFT_SHOULDER,
	"RB": JOY_BUTTON_RIGHT_SHOULDER, "Back": JOY_BUTTON_BACK, "Start": JOY_BUTTON_START, "L3": JOY_BUTTON_LEFT_STICK,
	"R3": JOY_BUTTON_RIGHT_STICK, "Up": JOY_BUTTON_DPAD_UP, "Down": JOY_BUTTON_DPAD_DOWN, "Left": JOY_BUTTON_DPAD_LEFT,
	"Right": JOY_BUTTON_DPAD_RIGHT,
}
# pad axes: name -> [axis, direction]
const _PAD_AXIS := {
	"LT": [JOY_AXIS_TRIGGER_LEFT, 1.0], "RT": [JOY_AXIS_TRIGGER_RIGHT, 1.0],
	"LStickL": [JOY_AXIS_LEFT_X, -1.0], "LStickR": [JOY_AXIS_LEFT_X, 1.0],
	"RStickL": [JOY_AXIS_RIGHT_X, -1.0], "RStickR": [JOY_AXIS_RIGHT_X, 1.0],
	"RStickU": [JOY_AXIS_RIGHT_Y, -1.0], "RStickD": [JOY_AXIS_RIGHT_Y, 1.0],
}

static var _done: bool = false

## Add every action of the table to the InputMap. Safe to call more than once. Actions that already exist (a later
## project.godot edit) are left alone.
static func register() -> void:
	if _done:
		return
	_done = true
	for b: Dictionary in BINDINGS:
		var action: String = b.action
		if InputMap.has_action(action):
			continue
		var uses_trigger: bool = false
		for pb in b.pad:
			if pb == "LT" or pb == "RT":
				uses_trigger = true
		var dz := PAD_DEAD
		if uses_trigger:
			dz = PAD_TRIG if (action == "throttle" or action == "brake") else PAD_TRIG_ON
		InputMap.add_action(action, dz)
		for k: String in b.keys:
			var ev := _key_event(k)
			if ev != null:
				InputMap.action_add_event(action, ev)
		for pb: String in b.pad:
			if _PAD_BUTTON.has(pb):
				var jb := InputEventJoypadButton.new()
				jb.button_index = _PAD_BUTTON[pb]
				InputMap.action_add_event(action, jb)
			elif _PAD_AXIS.has(pb):
				var jm := InputEventJoypadMotion.new()
				jm.axis = _PAD_AXIS[pb][0]
				jm.axis_value = _PAD_AXIS[pb][1]
				InputMap.action_add_event(action, jm)

static func _key_event(k: String) -> InputEvent:
	match k:
		"Mouse0", "Mouse2":
			var m := InputEventMouseButton.new()
			m.button_index = MOUSE_BUTTON_LEFT if k == "Mouse0" else MOUSE_BUTTON_RIGHT
			return m
		"WheelDown", "WheelUp":
			var w := InputEventMouseButton.new()
			w.button_index = MOUSE_BUTTON_WHEEL_DOWN if k == "WheelDown" else MOUSE_BUTTON_WHEEL_UP
			return w
	var e := InputEventKey.new()
	var code := OS.find_keycode_from_string(k)
	if code == KEY_NONE:
		push_warning("InputSetup: unknown key " + k)
		return null
	e.physical_keycode = code as Key
	return e

## Capture the mouse for look (input.js lock()), release it for menus.
static func capture(on: bool) -> void:
	Input.mouse_mode = Input.MOUSE_MODE_CAPTURED if on else Input.MOUSE_MODE_VISIBLE
