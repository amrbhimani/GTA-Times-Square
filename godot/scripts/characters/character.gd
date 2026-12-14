class_name GameCharacter
extends Node3D
## A person: the lead, the robber, a police officer or a pedestrian (port of src/characters/index.js spawn()). Loads the skinned
## .glb of a variant (Skeleton3D + MeshInstance3D, joints named after rig.json), dresses it in the retro console material
## (ch_ps2_retro) and animates it every frame by writing bone poses directly (CharAnim: procedural).
## The lead (kind "player") is LeadAnim's instead: his own model, animated by motion clips through an AnimationTree, with
## CharAnim's pose (still computed here every frame) retargeted in where no clip fits.
##
## Drop-in for PlaceholderCharacter (what Player / police / downed.gd / weapons.gd call):
##   heading (r/w, the way he should face: the body turns to it), position / rotation (the node), set_state(name), play(name, arg),
##   set_motion({speed, strafe, aiming, pitch, crouch}), head_pos(), jump (Dictionary or null), visible.
## Beyond that (the JS character object):
##   kind ('player' | 'robber' | 'cop' | 'ped'), variant, state ('normal' | 'hidden' | 'driving' | 'dead'),
##   set_weapon(id) / weapon_id / has_gun, muzzle() -> Vector3, set_prop(name, on, side), set_variant(v),
##   pose ('' | 'look' | 'photo' | 'sit') + seat_h, bend / seat_t / reach / feet_t (door sequences), stowed,
##   update(dt) (called by _process unless auto_update is false), radius, height.
## play(): 'shoot' 'hit' (arg: where from) 'die' 'hands_up' 'hands_down' 'enter_car' 'exit_car' 'reload' (arg: seconds)
##   'punch' (arg 'L' | 'R') 'slash' 'throw' 'idle'.

const SHADER_RETRO := preload("res://shaders/characters/ch_ps2_retro.gdshader")
const PED_BASE := 56
const FILL := 2.1
const BLOB_W := 1.0
const BLOB_D := 0.78
const HEAD_POINT := Vector3(0, 0.09, 0.03)   # the point head_pos() gives, from the head joint in the head's frame

static var _serial: int = 0
static var _scenes: Dictionary = {}
static var _mats: Dictionary = {}
static var _fill_mats: Array = []
static var _blob_mesh: Mesh = null
static var _blob_mat: Material = null
static var fill_base: Color = Color(0.92, 0.98, 1.12)
static var _fill_now: Vector3 = Vector3.ZERO
static var _ped_umbrellas: Array = []
static var _ped_dry: Array = []
static var _phone_mat: StandardMaterial3D = null

# ---- the interface -----------------------------------------------------------------------------------------
var kind: String = "player"
var variant: int = 0
var heading: float = 0.0
var body_yaw: float = 0.0
var state: String = "normal"
var jump: Variant = null            # {phase, kind, t, dur, u, vy, run, gy, drop, fall, from} while jumping (Player._jump), else null
var foot: Locomotion.Foot = null    # the lead: his steps (Player's Locomotion state: the start or stop clip he follows)
var motion: Dictionary = {}
var height: float = 1.8
var radius: float = 0.35
var auto_update: bool = true
var every: int = 1                  # animate every n-th update (distance stepping; the manager sets it)
var seed_i: int = 0

# ---- animation inputs ---------------------------------------------------------------------------------------
var anim: CharAnim.State
var rig: CharRig
var spec: Dictionary = {}
var is_lead: bool = false
var armed: bool = false
var sc: float = 1.0                 # spec.build.height (the JS `sc` of the foot maths)
var scale_y: float = 1.0
var scale_xz: float = 1.0
var arm_out: float = 0.0
var hood_up: bool = false
var umbrella: int = 0               # +1 open umbrella in the left hand, -1 in the right
var carry_side: int = 0
var one_handed: bool = false
var has_fingers: bool = false
var pose: String = ""
var seat_h: float = 0.5
var seat_t: float = -1.0            # >= 0: how far into the seated pose he is (the game drives it in a car door sequence)
var bend: float = 0.0
var reach: Variant = null           # {L: {w, x, y, z}, R: {...}} hands sent to world points
var feet_t: Variant = null          # {L: {w, x, y, z, p, yaw | wyaw, out, up}, R: ...}
var wheel_w: float = 1.0
var stowed: bool = false
var held_shown: bool = true
var draw_hide: bool = false
var launcher_loaded: bool = true
var last_dt: float = 0.016
var hold: Dictionary = {}
var weapon_id: String = "fists"
var held: Node3D = null
var slide: Node3D = null
var props: Dictionary = {}
var last_sole_k: int = 0           # which sole point (heel, ball, toe tip) sole_world() returned

# ---- nodes ---------------------------------------------------------------------------------------------------
var model: Node3D
var skeleton: Skeleton3D
var meshes: Array[MeshInstance3D] = []
var _skel_idx: PackedInt32Array = PackedInt32Array()
var _glb: Node
var _held_cache: Dictionary = {}
var _blob: MeshInstance3D
var _acc: float = 0.0
var _frame: int = 0
var _yaw_init: bool = false
var _model_key: String = ""
var _shadow_on: bool = true
var _has_blob: bool = true
var _lead: LeadAnim = null

func _init(p_kind: String = "player", p_variant: int = 0, p_opts: Dictionary = {}) -> void:
	name = "Character"
	kind = p_kind
	variant = p_variant
	_build(p_opts)

## the retro twin of an umbrella variant on a dry evening, and the list of umbrella variants (PED_UMBRELLAS / PED_DRY)
static func ped_umbrellas() -> Array:
	_ped_tables()
	return _ped_umbrellas

static func ped_dry() -> Array:
	_ped_tables()
	return _ped_dry

static func _ped_tables() -> void:
	if not _ped_dry.is_empty():
		return
	CharData.ensure()
	var peds: Array = CharData.index["specs"]["peds"]
	for i in peds.size():
		_ped_dry.append(i)
	var k := PED_BASE
	for i in PED_BASE:
		var c: Variant = (peds[i] as Dictionary).get("carry", null)
		if c != null and c.get("type", "") == "umbrella_open":
			_ped_umbrellas.append(i)
			_ped_dry[i] = k
			k += 1

static func ped_variant_count() -> int:
	return PED_BASE

func _spec_for(p_kind: String, p_variant: int) -> Dictionary:
	var specs: Dictionary = CharData.index["specs"]
	match p_kind:
		"player":
			return specs["player"]
		"robber":
			return specs["robber"]
		"cop":
			return (specs["cops"] as Array)[posmod(p_variant, 5)]
	return (specs["peds"] as Array)[posmod(p_variant, (specs["peds"] as Array).size())]

func _build(opts: Dictionary) -> void:
	CharData.ensure()
	spec = _spec_for(kind, variant)
	match kind:
		"player":
			pass   # (the lead: LeadAnim loads his model)
		"robber":
			_model_key = "robber"
		"cop":
			variant = posmod(variant, 5)
			_model_key = "cop%d" % variant
		_:
			kind = "ped"
			variant = posmod(variant, (CharData.index["specs"]["peds"] as Array).size())
			_model_key = "ped%d" % variant
	is_lead = bool(spec.get("lead", false))
	has_fingers = is_lead
	_serial += 1
	seed_i = _serial
	var build: Dictionary = spec.get("build", {})
	sc = float(build.get("height", 1.0))
	var is_ped := kind == "ped"
	var lod_ped: bool = is_ped
	scale_y = sc * (0.965 + 0.07 * _hash1(seed_i) if lod_ped else 1.0)
	scale_xz = scale_y * (0.95 + 0.1 * _hash1(seed_i + 0.5) if lod_ped else 1.0)
	height = 1.8 * scale_y
	_read_spec()
	anim = CharAnim.new_state(float(opts.get("seed", (seed_i - 1) * 1.618 + (variant if is_ped else 0))))
	rig = CharRig.new()
	model = Node3D.new()
	model.name = "Model"
	model.scale = Vector3.ONE if is_lead else Vector3(scale_xz, scale_y, scale_xz)   # (the lead's model is built to his height)
	add_child(model)
	_load_model()
	hold = CharHolds.get_holds()["fists"]
	if spec.get("gun", false):
		set_weapon("pistol")
	var p: Variant = spec.get("prop", null)
	if p != null:
		set_prop(String(p), true, String((spec.get("carry", {}) as Dictionary).get("side", "L")))
	_make_blob()
	CharAnim.animate(self, 0.0001)
	_apply_pose()

func _read_spec() -> void:
	arm_out = float(spec.get("armOut", 0.0))
	hood_up = bool((spec.get("top", {}) as Dictionary).get("hoodUp", false))
	armed = bool(spec.get("gun", false))
	var carry: Variant = spec.get("carry", null)
	umbrella = 0
	carry_side = 0
	one_handed = false
	if carry != null:
		carry_side = -1 if carry.get("side", "L") == "R" else 1
		one_handed = carry.get("side", "L") == "L"   # (a hand that carries something: the gun is held in the other)
		if carry.get("type", "") == "umbrella_open":
			umbrella = carry_side

static func _hash1(n: float) -> float:
	var x := sin(n * 12.9898 + 4.1) * 43758.5453
	return x - floorf(x)

# ---- model, skeleton, materials ------------------------------------------------------------------------------
func _glb_path() -> String:
	return "res://assets/characters/%s.glb" % _model_key

func _load_model() -> void:
	if is_lead:
		var why := LeadAnim.missing()
		if why != "":
			push_error("GameCharacter: the lead cannot be built: " + why)
			return
		_lead = LeadAnim.new(self)
		add_child(_lead)
		skeleton = _lead.skeleton
		meshes = _lead.meshes
		_fill_mats.append_array(_lead.fill_materials)
		return
	var path := _glb_path()
	var ps: PackedScene = _scenes.get(path, null)
	if ps == null:
		ps = load(path)
		_scenes[path] = ps
	_glb = ps.instantiate()
	model.add_child(_glb)
	skeleton = _glb.find_child("Skeleton3D", true, false) as Skeleton3D
	if skeleton == null:
		push_error("GameCharacter: no Skeleton3D in " + path)
		return
	_skel_idx.resize(CharData.NBONES)
	for i in CharData.NBONES:
		_skel_idx[i] = skeleton.find_bone(CharData.bone_names[i])
	for c in skeleton.get_children():
		if c is MeshInstance3D:
			meshes.append(c as MeshInstance3D)
	_dress_retro()

static func _retro_material(path: String, atlas: Texture2D) -> ShaderMaterial:
	if _mats.has(path):
		return _mats[path]
	var m := ShaderMaterial.new()
	m.shader = SHADER_RETRO
	m.set_shader_parameter("atlas", atlas)
	m.set_shader_parameter("tex_size", float(atlas.get_width()) if atlas != null else 256.0)
	m.set_shader_parameter("ch_fill", _fill_now)
	m.resource_name = "ch_ps2_" + path.get_file().get_basename()
	_mats[path] = m
	_fill_mats.append(m)
	return m

func _dress_retro() -> void:
	for mi in meshes:
		var src := mi.get_active_material(0)
		var tex: Texture2D = null
		if src is BaseMaterial3D:
			tex = (src as BaseMaterial3D).albedo_texture
		if tex == null:
			continue
		mi.material_override = _retro_material(_glb_path() + ":" + mi.name, tex)
		mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON

func _make_blob() -> void:
	if _blob_mesh == null:
		var img := Image.create(64, 64, false, Image.FORMAT_RGBA8)
		for y in 64:
			for x in 64:
				var d := Vector2(x - 31.5, y - 31.5).length() / 32.0
				var a := 0.0
				if d < 0.3:
					a = 1.0 - d / 0.3 * 0.14
				elif d < 0.55:
					a = 0.86 - (d - 0.3) / 0.25 * 0.41
				elif d < 0.8:
					a = 0.45 - (d - 0.55) / 0.25 * 0.32
				elif d < 1.0:
					a = 0.13 * (1.0 - (d - 0.8) / 0.2)
				img.set_pixel(x, y, Color(0, 0, 0, a))
		var tex := ImageTexture.create_from_image(img)
		var pm := PlaneMesh.new()
		pm.size = Vector2(1, 1)
		_blob_mesh = pm
		var bm := StandardMaterial3D.new()
		bm.shading_mode = BaseMaterial3D.SHADING_MODE_UNSHADED
		bm.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA
		bm.albedo_texture = tex
		bm.albedo_color = Color(0, 0, 0, 0.85)
		bm.no_depth_test = false
		bm.depth_draw_mode = BaseMaterial3D.DEPTH_DRAW_DISABLED
		bm.render_priority = 1
		_blob_mat = bm
	_blob = MeshInstance3D.new()
	_blob.name = "ContactShadow"
	_blob.mesh = _blob_mesh
	_blob.material_override = _blob_mat
	_blob.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	_blob.position.y = 0.03
	_blob.scale = Vector3(BLOB_W, 1, BLOB_D)
	_blob.visible = false
	add_child(_blob)

# ---- the fill light (the city screens' glow on the people) ---------------------------------------------------
## k: 0..1 (how much of the screens' glow reaches here), colour: the lights' average colour (default a cool white)
static func set_fill(k: float, color: Color = Color(-1, -1, -1)) -> void:
	var c := fill_base if color.r < 0.0 else color
	var v := Vector3(c.r, c.g, c.b) * (FILL * k)
	_fill_now = _fill_now.lerp(v, 0.08) if k > 0.0 or _fill_now.length() > 0.01 else Vector3.ZERO
	for m: ShaderMaterial in _fill_mats:
		m.set_shader_parameter("ch_fill", _fill_now)

## the JS updateFill(): night (and the rainy dusk) at Times Square, strongest in the middle of it
static func update_fill_for(tod_name: String, cam: Vector3) -> void:
	var k := 0.0
	if tod_name == "night":
		k = 1.0
	elif tod_name == "dusk":
		k = 0.8
	k *= (1.0 - smoothstep(60.0, 150.0, absf(cam.x))) * (1.0 - smoothstep(250.0, 320.0, absf(cam.z)))
	set_fill(maxf(k, 0.32 if tod_name == "night" else (0.14 if tod_name == "sunset" else 0.0)))

# ---- state and one-shots --------------------------------------------------------------------------------------
func set_motion(m: Dictionary) -> void:
	motion = m
	var a := anim
	if m.has("speed"):
		a.speed = float(m["speed"])
	if m.has("strafe"):
		a.strafe = float(m["strafe"])
	if m.has("aiming"):
		a.aiming = bool(m["aiming"])
	if m.has("pitch"):
		a.pitch = float(m["pitch"])
	if m.has("crouch"):
		var cr: Variant = m["crouch"]
		a.crouch = 1.0 if cr is bool and cr else (0.0 if cr is bool else float(cr))

func play(anim_name: String, from: Variant = null) -> void:
	var a := anim
	match anim_name:
		"shoot":
			a.shoot_t = 0.0
			a.aim_hold = maxf(a.aim_hold, 0.7)
			a.hands_up = false
		"hit":
			a.hit_t = 0.0
			a.hit_x = 0.0
			a.hit_z = 1.0
			var fp: Variant = _pos_of(from)
			if fp != null:
				var p: Vector3 = fp
				var ang := atan2(p.x - position.x, p.z - position.z) - body_yaw
				a.hit_x = sin(ang)
				a.hit_z = cos(ang)
		"die":
			if a.die_t < 0.0:
				a.die_t = 0.0
				a.settled = false
				a.prone = a.hit_t < 2.0 and a.hit_z < -0.35
			state = "dead"
		"hands_up":
			a.hands_up = true
		"enter_car":
			a.act = "enter_car"
			a.hands_up = false
		"exit_car":
			a.act = ""
			a.seat_w = 1.0
			if state == "driving":
				state = "normal"
		"reload":
			a.reload_t = 0.0
			a.reload_dur = float(from) if (from is float or from is int) else 1.3
			if not hold.get("two", false):
				a.aim_hold = maxf(a.aim_hold, a.reload_dur)
		"punch":
			a.punch_t = 0.0
			a.punch_side = 1 if from == "L" else (0 if from == "R" else 1 - a.punch_side)
			a.guard_hold = maxf(a.guard_hold, 0.56)
		"slash":
			a.punch_t = 0.0
			a.punch_side = 0
			a.guard_hold = maxf(a.guard_hold, 1.2)
		"throw":
			a.throw_t = 0.0
		"idle", "hands_down":
			a.hands_up = false

static func _pos_of(from: Variant) -> Variant:
	if from is Vector3:
		return from
	if from is GameCharacter:
		return (from as GameCharacter).position
	if from is Node3D:
		return (from as Node3D).global_position
	if from is Object and (from as Object).get("pos") is Vector3:
		return (from as Object).get("pos")
	return null

func set_state(s: String) -> void:
	state = s
	visible = s != "hidden"
	var a := anim
	a.settled = false
	if s == "dead":
		if a.die_t < 0.0:
			a.die_t = 5.0
	else:
		a.die_t = -1.0
	if s == "driving" or s == "normal":
		a.act = ""

## the head's position in the world (the camera frames this)
func head_pos() -> Vector3:
	if _lead != null:
		return _lead.head_point()
	rig.fk(CharData.HEAD)
	var p := rig.fp + rig.fq * HEAD_POINT
	return model.global_transform * p

func get_pos() -> Vector3:
	return position

var has_gun: bool:
	get:
		return hold.has("firearm")
	set(v):
		if v != hold.has("firearm"):
			set_weapon("pistol" if v else "fists")

## world position of the muzzle (or, unarmed, a point below the right hand)
func muzzle() -> Vector3:
	if held != null and hold.has("muzzle"):
		var mz: Array = hold["muzzle"]
		return held.global_transform * Vector3(mz[0], mz[1], mz[2])
	if _lead != null:
		return _lead.grip(CharData.HAND_R).global_transform * Vector3(0, -0.1, 0)
	rig.fk(CharData.HAND_R)
	return model.global_transform * (rig.fp + rig.fq * Vector3(0, -0.1, 0))

func set_weapon(id: String) -> void:
	var hs := CharHolds.get_holds()
	if not hs.has(id):
		return
	for k in _held_cache:
		(_held_cache[k] as Node3D).visible = false
	weapon_id = id
	hold = hs[id]
	held_shown = true
	var m: Node3D = _held_cache.get(id, null)
	if m == null and id != "fists":
		m = CharHolds.make_model(id)
		if m != null:
			if _lead != null:   # (it rides on the displayed hand)
				_lead.grip(CharData.HAND_R).add_child(m)
				m.transform = CharHolds.HAND_M
			else:
				model.add_child(m)
			_held_cache[id] = m
	if m != null:
		m.visible = anim.has_last_weapon == false
	held = m
	slide = m.get_meta("slide") if m != null else null

## something carried in a hand: 'sack' or 'gpu_boxes' (one at a time per hand; on = false puts it down)
func set_prop(prop_name: String, on: bool = true, side: String = "L") -> void:
	for k in props:
		if k != "phone":
			(props[k] as Node3D).visible = false if (k != prop_name or not on) else (props[k] as Node3D).visible
	if prop_name == "" or not on:
		return
	var m: Node3D = props.get(prop_name, null)
	if m == null:
		m = Node3D.new()
		m.name = "prop_" + prop_name
		var mi := MeshInstance3D.new()
		var mat := StandardMaterial3D.new()
		if prop_name == "sack":
			var sm := SphereMesh.new()
			sm.radius = 0.16
			sm.height = 0.34
			mi.mesh = sm
			mi.position = Vector3(0, -0.2, 0)
			mat.albedo_color = Color(0.32, 0.27, 0.18)
		else:
			var bm := BoxMesh.new()
			bm.size = Vector3(0.32, 0.22, 0.4)
			mi.mesh = bm
			mat.albedo_color = Color(0.75, 0.55, 0.2)
		mat.roughness = 0.9
		mi.material_override = mat
		m.add_child(mi)
		m.set_meta("side", 1 if side == "L" else -1)
		m.set_meta("prop", prop_name)
		if _lead != null:   # (it rides on the displayed hand or chest)
			_lead.grip(CharData.HAND_L if prop_name == "sack" else CharData.SPINE3).add_child(m)
			if prop_name != "sack":
				m.position = Vector3(0.0, -0.1, 0.3)
		else:
			model.add_child(m)
		props[prop_name] = m
	m.visible = true

## a pedestrian becomes another variant (the same person without the umbrella, when the rain has stopped)
func set_variant(v: int) -> void:
	if kind != "ped":
		return
	v = posmod(v, (CharData.index["specs"]["peds"] as Array).size())
	if v == variant:
		return
	var old_h: float = sc
	for c in model.get_children():
		if c != null and c != held:
			c.queue_free()
	_held_cache.clear()
	held = null
	slide = null
	meshes.clear()
	props.clear()
	variant = v
	spec = _spec_for(kind, v)
	_model_key = "ped%d" % v
	sc = float(spec.get("build", {}).get("height", 1.0))
	var k := sc / old_h
	scale_y *= k
	scale_xz *= k
	model.scale = Vector3(scale_xz, scale_y, scale_xz)
	height = 1.8 * scale_y
	_read_spec()
	_load_model()
	set_weapon("fists")

# ---- the update ---------------------------------------------------------------------------------------------
func _process(dt: float) -> void:
	if auto_update:
		update(dt)

## turn the body toward `heading`, then pose it (every `every`-th call, with the time that has passed)
func update(dt: float) -> void:
	if not (dt > 0.0):
		return
	_frame += 1
	if state == "hidden":
		return
	if not _yaw_init:
		body_yaw = heading
		_yaw_init = true
	var d := CharMath.wrap_pi(heading - body_yaw)
	var turn_by := d * (1.0 - exp(-dt * (19.0 if is_lead else 12.0)))
	if is_lead:
		var mx := (7.5 if anim.aiming else (7.0 if absf(anim.speed) + absf(anim.strafe) > 0.5 else 5.5)) * dt
		turn_by = clampf(turn_by, -mx, mx)
	body_yaw += turn_by
	rotation.y = body_yaw
	anim.turn = turn_by / dt
	_acc += dt
	if every > 1 and (_frame + seed_i) % every != 0:
		return
	var adt := _acc
	_acc = 0.0
	CharAnim.animate(self, adt)
	if _lead != null:
		_lead.update(adt)
	else:
		_apply_pose()
	if held != null:
		held.visible = held_shown and not draw_hide and anim.seat_w < 0.5 and not stowed
	if _blob != null:
		var hp := rig.pos[CharData.HIPS] * Vector3(scale_xz, 1.0, scale_xz)
		if _lead != null:
			hp = _lead.hips_local()
		var lying := 1.0 - minf(1.0, maxf(0.0, (hp.y - 0.2) / 0.6))
		_blob.position = Vector3(hp.x, 0.03, hp.z * (1.0 - lying * 0.35))
		_blob.scale = Vector3(BLOB_W + lying * 0.5, 1.0, BLOB_D + lying * 1.5)
		_blob.visible = _has_blob and state != "driving"

## copy the pose model to the skeleton, the held weapon to the hand
func _apply_pose() -> void:
	if skeleton == null or _lead != null:
		return
	var n := CharData.NBONES if has_fingers else CharData.NB
	for i in n:
		var si := _skel_idx[i]
		if si >= 0:
			skeleton.set_bone_pose_rotation(si, rig.q[i])
	skeleton.set_bone_pose_position(_skel_idx[0], rig.pos[CharData.HIPS])
	if held != null:
		rig.fk(CharData.HAND_R)
		held.transform = Transform3D(Basis(rig.fq), rig.fp) * CharHolds.HAND_M
	if props.has("sack") and (props["sack"] as Node3D).visible:
		rig.fk(CharData.HAND_L)
		(props["sack"] as Node3D).transform = Transform3D(Basis(rig.fq), rig.fp)
	if props.has("gpu_boxes") and (props["gpu_boxes"] as Node3D).visible:
		rig.fk(CharData.SPINE3)
		(props["gpu_boxes"] as Node3D).transform = Transform3D(Basis(rig.fq), rig.fp + rig.fq * Vector3(0.0, -0.1, 0.3))


## Pedestrian pooling: a body taken from the pool takes over a person's animation state and size.
func attach_anim(a: CharAnim.State, ped_index: int) -> void:
	anim = a
	seed_i = ped_index
	sc = float(spec.get("build", {}).get("height", 1.0))
	scale_y = sc * (0.965 + 0.07 * _hash1(float(ped_index)))
	scale_xz = scale_y * (0.95 + 0.1 * _hash1(float(ped_index) + 0.5))
	model.scale = Vector3(scale_xz, scale_y, scale_xz)
	height = 1.8 * scale_y
	_acc = 0.0
	_yaw_init = false

## the body takes `heading` at once (no turn)
func snap_yaw() -> void:
	body_yaw = heading
	rotation.y = heading
	_yaw_init = true

## the phone a photographer holds up (a flat box in front of the face)
func set_phone(on: bool) -> void:
	var m: MeshInstance3D = props.get("phone", null)
	if m == null:
		if not on:
			return
		m = MeshInstance3D.new()
		m.name = "phone"
		var bm := BoxMesh.new()
		bm.size = Vector3(0.15, 0.074, 0.008)
		m.mesh = bm
		if _phone_mat == null:
			_phone_mat = StandardMaterial3D.new()
			_phone_mat.albedo_color = Color(0.012, 0.012, 0.012)
			_phone_mat.emission_enabled = true
			_phone_mat.emission = Color(0.4, 0.5, 0.6)
			_phone_mat.emission_energy_multiplier = 0.4
		m.material_override = _phone_mat
		m.position = Vector3(0, 1.5, 0.345)
		m.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		model.add_child(m)
		props["phone"] = m
	m.visible = on

## near / far shadow and contact shadow settings (the manager calls this as people come and go)
func set_shadow(on: bool) -> void:
	if on == _shadow_on:
		return
	_shadow_on = on
	var s := GeometryInstance3D.SHADOW_CASTING_SETTING_ON if on else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
	for mi in meshes:
		mi.cast_shadow = s

# ---- tools ---------------------------------------------------------------------------------------------------
## world positions of the three points of a foot's sole that can touch the ground: heel, ball, toe tip (0 left, 1 right)
func sole_points(side: int) -> Array[Vector3]:
	if _lead != null:
		return _lead.sole_points(side)
	var foot := CharData.FOOT_R if side else CharData.FOOT_L
	var toe := CharData.TOE_R if side else CharData.TOE_L
	rig.fk(foot)
	var a := rig.fp
	var qf := rig.fq
	rig.fk(toe)
	var t := rig.fp
	var qt := rig.fq
	var m := model.global_transform
	return [m * (qf * Vector3(0, -0.085, -0.07) + a), m * (qt * Vector3(0, -0.03, 0) + t), m * (qt * Vector3(0, -0.03, 0.075) + t)]

## world position of the lowest sole point of a foot (0 left, 1 right), for foot-slide measurements
func sole_world(side: int) -> Vector3:
	var pts := sole_points(side)
	var best := pts[0]
	last_sole_k = 0
	for j in 3:
		if pts[j].y < best.y:
			best = pts[j]
			last_sole_k = j
	return best

## the lead's foot is on the ground (LeadAnim); the procedural people report none
func is_foot_planted(side: int) -> bool:
	return _lead != null and _lead.is_foot_planted(side)
