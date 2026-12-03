class_name GameEvents
extends Node
## The game's event bus (G.events in the JS game) as Godot signals, no autoload needed: GameEvents.instance() makes one
## shared node lazily (it never has to be in the scene tree for signals to work); a test or the main scene may also
## create its own with GameEvents.new() and hand it round in a GameCtx.
## Names mirror the strings of G.events.emit('<name>', payload) in src/; the payload object becomes the arguments.
## The few additions that replace direct calls in the JS (world.mission.fail('arrested'), world.wanted.* from weapons /
## peds / player) are marked "port:".

static var _inst: GameEvents = null

static func instance() -> GameEvents:
	if _inst == null:
		_inst = GameEvents.new()
		_inst.name = "GameEvents"
	return _inst

# wanted.js
signal wanted(level: int, prev: int, reason: String)
# physics.js (VehicleSys.vehicle_hit is forwarded here by GameCtx.attach)
signal vehicle_hit(vehicle: Vehicle, speed: float, other: Vehicle, pos: Vector3, normal: Vector3)
signal camera_shake(amount: float, vehicle: Vehicle)
# weapons / police / peds
signal shot(pos: Vector3, dir: Vector3, by: String)          # by: 'player' | 'cop' | ...
signal explosion(pos: Vector3)
signal weapon_hit_person(target: Object, weapon: String)
signal weapon(id: String)
signal impact(pos: Vector3, normal: Vector3, surface: String)
# player
signal enter_vehicle(vehicle: Vehicle)
signal exit_vehicle(vehicle: Vehicle)
signal footstep(pos: Vector3, run: bool)
signal jump(pos: Vector3)
signal land(pos: Vector3, impact: float)
signal player_down
# mission / downed / hud
signal mission(phase: String, reason: String)
signal mission_cue(cue: String)
signal pause(paused: bool)
signal screen(kind: String)          # downed.js: the DOWN / BOOKED screen has started
signal result_word(kind: String)
# port: world.mission.fail(kind) for kind 'killed' | 'arrested'; downed.gd answers it (a mission module may listen too)
signal fail_requested(kind: String)
# port: crimes that weapons.js / peds.js / player.js pass straight to world.wanted; wanted.gd listens
signal crime(kind: String, pos: Vector3)      # kind: 'gunfire' | 'assault' | 'explosion'
signal bystander_hit(pos: Vector3)            # the player killed a pedestrian: +1 star
signal car_jacked(vehicle: Vehicle)           # the player took a car by force: at least 1 star
# port: things the JS did through G.audio / G.fx, for the audio and fx modules to listen to
signal sound(name: String, pos: Vector3)      # 'car_door_open', 'police_shout', ...
signal tracer(from: Vector3, to: Vector3)
signal muzzle_flash(pos: Vector3, dir: Vector3)
