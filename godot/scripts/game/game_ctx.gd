class_name GameCtx
extends RefCounted
## What the JS passed round as (G, world): the shared handles the traffic, police and wanted systems need. The main game
## and the tests fill it in once, then give it to each system's setup(ctx). Only the first four fields are required.
##
## peds: Array of objects with `pos: Vector3` and `alive: bool` (pedestrians; may be empty).
## actors: Array of objects with `kind: String` ('ped' | 'cop'), `alive: bool`, `pos: Vector3`, `damage(amount, from)`;
##         police.gd registers its officers here (world.register) for the weapons module to hit.

var level: Dictionary = {}                 # godot/data/level.json
var collision: CollisionWorld
var sys: VehicleSys
var player: Player
var events: GameEvents
var signals: Signals
var nav: Nav
var wanted: Wanted
var police: Police
var traffic: Traffic
var downed: Downed
var rng: GameRng = GameRng.new(1)
var camera: Camera3D                       # the view traffic must not pop in and out of (defaults to the player's camera)
var vehicle_root: Node                     # new cars / officers are added as children of this
var params: Dictionary = {}                # G.params: {traffic: N, shot: ''}
var peds: Array = []
var actors: Array = []
var time: float = 0.0                      # G.time.t, seconds of game time (the driver advances it)
var frame: int = 0                         # G.time.frame
var time_scale: float = 1.0                # G.timeScale (downed.gd slows the world with it)
var mission_live: bool = true              # world.mission.live: crimes and police only count while true
var last_shot: float = -9.0                # player.lastShot: game time of the player's last shot
var tod_label: String = ""                 # the clock label for the DOWN / BOOKED screen (G.tod.cur.label)
var mission_title: String = ""             # non-empty while a story mission is running (the DOWN screen then waits for Enter)

func ground_y(x: float, z: float) -> float:
	return collision.ground_height(x, z)

func register(a: Object) -> void:
	actors.append(a)

func unregister(a: Object) -> void:
	actors.erase(a)

## Wire the pieces together: forwards the vehicle system's signals onto the event bus and fills the defaults.
func attach(p_sys: VehicleSys, p_player: Player, p_level: Dictionary, p_root: Node) -> void:
	sys = p_sys
	collision = p_sys.collision
	player = p_player
	level = p_level
	vehicle_root = p_root
	if events == null:
		events = GameEvents.instance()
	if camera == null and p_player != null:
		camera = p_player.camera
	sys.vehicle_hit.connect(func(v: Vehicle, s: float, o: Vehicle, p: Vector3, n: Vector3) -> void:
		events.vehicle_hit.emit(v, s, o, p, n))
	sys.camera_shake.connect(func(a: float, v: Vehicle, _p: Vector3) -> void:
		events.camera_shake.emit(a, v))
	events.shot.connect(func(_p: Vector3, _d: Vector3, by: String) -> void:
		if by == "player":
			last_shot = time)

## Create and wire the standard set in the JS order: signals, nav, wanted, traffic, police, downed.
func build_systems() -> void:
	signals = Signals.new()
	signals.setup(level)
	nav = Nav.new()
	nav.build(level)
	wanted = Wanted.new()
	wanted.setup(self)
	police = Police.new()
	police.setup(self)
	traffic = Traffic.new()
	traffic.setup(self)
	downed = Downed.new()
	downed.setup(self)

## One frame of the whole set, the order of src/game/index.js: signals, traffic, police, wanted. dt is already scaled.
func update(dt: float) -> void:
	time += dt
	frame += 1
	signals.update(dt)
	traffic.update(dt)
	police.update(dt)
	wanted.update(dt, police.eyes())

## Drop every reference the context holds so the systems that point back at it (Wanted.ctx, Police.ctx, ...) are not kept alive
## by a reference cycle when the game ends. The owner calls it when the game is torn down.
func dispose() -> void:
	signals = null
	if nav != null:
		nav.dispose()
	nav = null
	wanted = null
	police = null
	traffic = null
	downed = null
	peds.clear()
	actors.clear()
	camera = null
	vehicle_root = null
	player = null
	sys = null
	collision = null
	events = null
