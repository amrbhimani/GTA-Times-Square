class_name GameCharacter
extends Node3D
## A person: the lead, the robber, a police officer or a pedestrian (port of src/characters/index.js spawn()). Loads the skinned
## .glb of a variant (Skeleton3D + MeshInstance3D, joints named after rig.json), dresses it in the retro console material
## (ch_ps2_retro) or, for the lead, the hero materials (skin / cloth / jacket / hair / fur / eye shaders), and animates it every
## frame by writing bone poses directly (CharAnim: procedural, and for characters with use_mocap the lead's motion-capture
## locomotion with foot planting).
##
## Drop-in for PlaceholderCharacter (what Player / police / downed.gd / weapons.gd call):
##   heading (r/w, the way he should face: the body turns to it), position / rotation (the node), set_state(name), play(name, arg),
##   set_motion({speed, strafe, aiming, pitch, crouch}), head_pos(), jump (Dictionary or null), visible.
## Beyond that (the JS character object):
##   kind ('player' | 'robber' | 'cop' | 'ped'), variant, state ('normal' | 'hidden' | 'driving' | 'dead'),
##   set_weapon(id) / weapon_id / has_gun, muzzle() -> Vector3, set_jacket(on), set_prop(name, on, side), set_variant(v),
##   pose ('' | 'look' | 'photo' | 'sit') + seat_h, bend / bend_side / seat_t / reach / feet_t (door sequences), move_intent,
##   stop_remain, stowed, use_mocap, update(dt) (called by _process unless auto_update is false), radius, height.
## play(): 'shoot' 'hit' (arg: where from) 'die' 'hands_up' 'hands_down' 'enter_car' 'exit_car' 'reload' (arg: seconds)
##   'punch' (arg 'L' | 'R') 'slash' 'throw' 'idle'.

const SHADER_RETRO := preload("res://shaders/characters/ch_ps2_retro.gdshader")
const SHADER_SKIN := preload("res://shaders/characters/ch_hero_skin.gdshader")
const SHADER_CLOTH := preload("res://shaders/characters/ch_hero_cloth.gdshader")
const SHADER_HAIR := preload("res://shaders/characters/ch_hero_hair.gdshader")
const SHADER_EYE := preload("res://shaders/characters/ch_hero_eye.gdshader")
const HERO_DIR := "res://assets/characters/hero/"
const PED_BASE := 56
const FILL := 2.1
const BLOB_W := 1.0
const BLOB_D := 0.78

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
static var debug_plain: bool = false
static var _phone_mat: StandardMaterial3D = null

# ---- the interface -----------------------------------------------------------------------------------------
var kind: String = "player"
var variant: int = 0
var heading: float = 0.0
var body_yaw: float = 0.0
var state: String = "normal"
var jump: Variant = null            # {phase, kind, t, dur, u, vy, run, gy, drop, fall, from} while jumping (Player._jump), else null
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
var use_mocap: bool = false
var mocap_feet: bool = true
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
var bend_side: float = 0.0
var reach: Variant = null           # {L: {w, x, y, z}, R: {...}} hands sent to world points
var feet_t: Variant = null          # {L: {w, x, y, z, p, yaw | wyaw, out, up}, R: ...}
var move_intent: float = -1.0
var foot_support: Callable
var stop_remain: float = NAN
var face_yaw: float = NAN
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
var jacket: bool = false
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
var _hero: bool = false
var wear_outerwear := false
var _head_wear: Node3D
var _hood: Node3D
var _hero_lods: Array = [{}, {}, {}]
var _hero_mats: Dictionary = {}
var _eye_mat: ShaderMaterial
var _breath: float = 0.0
var _breath_rate: float = 0.24
var _breath_p: float = 0.0
var _blink_t: float = 2.0
var _blink: float = 0.0
var _sac_t: float = 0.6
var _sac: Vector2 = Vector2.ZERO
var _gaze: Vector2 = Vector2.ZERO
var _life_t: float = 0.0
var _morphs: Array = []             # [{mesh, blink, expression}]
var _mats_of_char: Array = []
var _shadow_on: bool = true
var _has_blob: bool = true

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
			_model_key = "kofi"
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
	_hero = is_lead and bool(opts.get("hero", true)) and ResourceLoader.exists(HERO_DIR + "kofi.glb")
	use_mocap = bool(opts.get("mocap", is_lead))
	mocap_feet = bool(opts.get("mocap_feet", true))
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
	model.scale = Vector3(scale_xz, scale_y, scale_xz)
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
	if _hero:
		return HERO_DIR + "kofi.glb"
	return "res://assets/characters/%s.glb" % _model_key

func _load_model() -> void:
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
	if _hero:
		_dress_hero()
	else:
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
		if String(mi.name).contains("jacket"):
			mi.visible = false

static func _tex(file: String) -> Texture2D:
	var p := HERO_DIR + file
	if ResourceLoader.exists(p):
		return load(p)
	return null

func _hero_mat(part: String) -> Material:
	if _mats.has("hero_" + part):
		return _mats["hero_" + part]
	var m := ShaderMaterial.new()
	match part:
		"head", "body":
			m.shader = SHADER_SKIN
			m.set_shader_parameter("albedo_tex", _tex("kofi_%s_albedo.jpg" % part))
			m.set_shader_parameter("normal_tex", _tex("kofi_%s_normal.jpg" % part))
			m.set_shader_parameter("rough_tex", _tex("kofi_%s_rough.jpg" % part))
		"cloth", "jacket":
			m.shader = SHADER_CLOTH
			m.set_shader_parameter("albedo_tex", _tex("kofi_%s_albedo.jpg" % part))
			m.set_shader_parameter("normal_tex", _tex("kofi_%s_normal.jpg" % part))
			m.set_shader_parameter("orm_tex", _tex("kofi_%s_orm.jpg" % part))
			if part == "jacket":
				m.set_shader_parameter("clearcoat", 0.15)
				m.set_shader_parameter("sheen", 0.0)
		"hair":
			m.shader = SHADER_HAIR
			m.set_shader_parameter("hair_tex", _tex("kofi_hair.png"))
		"fur":
			m.shader = SHADER_HAIR
			m.set_shader_parameter("hair_tex", _tex("kofi_fur.jpg"))
			m.set_shader_parameter("fur", 1.0)
			m.set_shader_parameter("alpha_cut", 0.25)
			m.set_shader_parameter("fur_tile", 6.0)
		_:
			return null
	m.set_shader_parameter("ch_fill", _fill_now)
	m.resource_name = "ch_hero_kofi_" + part
	_mats["hero_" + part] = m
	_fill_mats.append(m)
	return m

func _attach_wardrobe() -> void:
	var hat_path := HERO_DIR + "head_wear.glb"
	var hood_path := HERO_DIR + "spine3_wear.glb"
	if not ResourceLoader.exists(hat_path) or not ResourceLoader.exists(hood_path):
		return
	_head_wear = (load(hat_path) as PackedScene).instantiate()
	_hood = (load(hood_path) as PackedScene).instantiate()
	model.add_child(_head_wear)
	model.add_child(_hood)
	for piece: Node3D in [_head_wear, _hood]:
		for mesh: MeshInstance3D in piece.find_children("*", "MeshInstance3D", true, false):
			var material := mesh.get_active_material(0) as StandardMaterial3D
			if material and (mesh.mesh as ArrayMesh).surface_get_format(0) & Mesh.ARRAY_FORMAT_COLOR:
				material.vertex_color_use_as_albedo = true
				material.vertex_color_is_srgb = false

func _dress_hero() -> void:
	if wear_outerwear:
		_attach_wardrobe()
	var re := RegEx.new()
	re.compile("^kofi_([a-z0-9]+)(?:_(\\d))?")
	_eye_mat = ShaderMaterial.new()
	_eye_mat.shader = SHADER_EYE
	_eye_mat.set_shader_parameter("eye_tex", _tex("kofi_eye.jpg"))
	_eye_mat.set_shader_parameter("ch_fill", _fill_now)
	_fill_mats.append(_eye_mat)
	for mi in meshes:
		_clean_mesh(mi)
		var m := re.search(String(mi.name))
		if m == null:
			continue
		var part := m.get_string(1)
		var lod := int(m.get_string(2)) if m.get_string(2) != "" else 0
		(_hero_lods[lod] as Dictionary)[part] = mi
		var mat: Material = _eye_mat if part == "eyes" else _hero_mat(part)
		if mat != null and not debug_plain:
			mi.material_override = mat
		var casts := not (part in ["eyes", "optics", "lids", "curls", "brows", "lashes", "lens", "hair"])
		mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON if casts else GeometryInstance3D.SHADOW_CASTING_SETTING_OFF
		# the three levels of detail (about 30k, 8k and 2.5k triangles): full detail within 9 m, the middle model to 24 m
		mi.visibility_range_fade_mode = GeometryInstance3D.VISIBILITY_RANGE_FADE_DISABLED
		match lod:
			0:
				mi.visibility_range_end = 9.0
				mi.visibility_range_end_margin = 1.5
			1:
				mi.visibility_range_begin = 9.0
				mi.visibility_range_begin_margin = 1.5
				mi.visibility_range_end = 24.0
				mi.visibility_range_end_margin = 1.5
			_:
				mi.visibility_range_begin = 24.0
				mi.visibility_range_begin_margin = 1.5
		if part == "jacket":
			mi.visible = false
		var bi := mi.find_blend_shape_by_name("blink")
		var ex := mi.find_blend_shape_by_name("expression")
		if lod == 0 and (bi >= 0 or ex >= 0):
			_morphs.append({"mesh": mi, "blink": bi, "expression": ex})

## The lead's cloth meshes carry a few dozen padding vertices at about 1e7 m (three.js never draws them: its bounding sphere is
## set by hand). In Godot they blow up the mesh AABB, which quantises every other vertex into a mess, so the triangles that use
## them are dropped once per mesh and the cleaned mesh is shared.
static var _clean: Dictionary = {}

func _clean_mesh(mi: MeshInstance3D) -> void:
	var src: Mesh = mi.mesh
	var cloth := String(mi.name).begins_with("kofi_cloth")
	if src == null or (not cloth and src.get_aabb().size.length() < 20.0):
		return
	var key := src.get_rid()
	if not _clean.has(key):
		var a := src.surface_get_arrays(0)
		var v: PackedVector3Array = a[Mesh.ARRAY_VERTEX]
		var idx: PackedInt32Array = a[Mesh.ARRAY_INDEX]
		var out := PackedInt32Array()
		for t in range(0, idx.size(), 3):
			if v[idx[t]].length() < 5.0 and v[idx[t + 1]].length() < 5.0 and v[idx[t + 2]].length() < 5.0:
				out.append(idx[t])
				out.append(idx[t + 1])
				out.append(idx[t + 2])
		for i in v.size():
			if v[i].length() >= 5.0:
				v[i] = Vector3.ZERO
		# Preserve the garment's cut across skinning. Shader VERTEX is already posed.
		if cloth:
			var pattern := PackedVector2Array()
			pattern.resize(v.size())
			for i in v.size():
				pattern[i] = Vector2(v[i].x, v[i].y)
			a[Mesh.ARRAY_TEX_UV2] = pattern
		a[Mesh.ARRAY_VERTEX] = v
		a[Mesh.ARRAY_INDEX] = out
		var nm := ArrayMesh.new()
		nm.add_surface_from_arrays(Mesh.PRIMITIVE_TRIANGLES, a)
		nm.custom_aabb = AABB(Vector3(-1.2, -0.1, -1.2), Vector3(2.4, 2.4, 2.4))
		_clean[key] = nm
	mi.mesh = _clean[key]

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
	rig.fk(CharData.HEAD)
	var p := rig.fp + rig.fq * Vector3(0, 0.09, 0.03)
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
			model.add_child(m)
			_held_cache[id] = m
	if m != null:
		m.visible = anim.has_last_weapon == false
	held = m
	slide = m.get_meta("slide") if m != null else null

## the lead's black leather jacket, on or off
func set_jacket(on: bool) -> void:
	jacket = on
	if _hero:
		for lod in _hero_lods:
			if (lod as Dictionary).has("jacket"):
				((lod as Dictionary)["jacket"] as MeshInstance3D).visible = on
	else:
		for mi in meshes:
			if String(mi.name).contains("jacket"):
				mi.visible = on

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
	_apply_pose()
	if _hero:
		_update_hero(adt)
	if held != null:
		held.visible = held_shown and not draw_hide and anim.seat_w < 0.5 and not stowed
	if _blob != null:
		var hp := rig.pos[CharData.HIPS]
		var lying := 1.0 - minf(1.0, maxf(0.0, (hp.y - 0.2) / 0.6))
		_blob.position = Vector3(hp.x * scale_xz, 0.03, hp.z * (1.0 - lying * 0.35) * scale_xz)
		_blob.scale = Vector3(BLOB_W + lying * 0.5, 1.0, BLOB_D + lying * 1.5)
		_blob.visible = _has_blob and state != "driving"

## copy the pose model to the skeleton, the held weapon to the hand
func _apply_pose() -> void:
	if skeleton == null:
		return
	var n := CharData.NBONES if has_fingers else CharData.NB
	for i in n:
		var si := _skel_idx[i]
		if si >= 0:
			skeleton.set_bone_pose_rotation(si, rig.q[i])
	skeleton.set_bone_pose_position(_skel_idx[0], rig.pos[CharData.HIPS])
	if _head_wear != null:
		rig.fk(CharData.HEAD)
		_head_wear.transform = Transform3D(Basis(rig.fq), rig.fp)
		rig.fk(CharData.SPINE3)
		_hood.transform = Transform3D(Basis(rig.fq), rig.fp)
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
		if _hero:
			var nm := String(mi.name)
			if nm.contains("eyes") or nm.contains("hair"):
				continue
		mi.cast_shadow = s

# ---- the lead's life: blinks, eyes that look at the camera, breathing ------------------------------------------
func _update_hero(dt: float) -> void:
	_life_t += dt
	var spd := absf(anim.spd_s)
	_breath_rate += ((0.55 if spd > 3.0 else (0.33 if spd > 1.0 else 0.24)) - _breath_rate) * (1.0 - exp(-dt * 0.4))
	_breath_p += dt * _breath_rate * TAU
	var br := 0.0 if state == "dead" else (0.5 + 0.5 * sin(_breath_p)) * (0.75 + 1.1 * (_breath_rate - 0.24))
	for k in ["head", "body", "cloth", "jacket"]:
		var m: ShaderMaterial = _mats.get("hero_" + k, null)
		if m != null:
			m.set_shader_parameter("breath", br)
	# blink: every 2 to 6 s, now and then a double blink; dead men do not blink
	_blink_t -= dt
	if _blink_t <= 0.0 and _blink <= 0.0:
		_blink = 0.0001
		_blink_t = 1.8 + randf() * 4.2
		if randf() < 0.12:
			_blink_t = 0.32
	var bw := 0.0
	if _blink > 0.0:
		_blink += dt
		var b := _blink
		bw = b / 0.06 if b < 0.06 else (1.0 if b < 0.1 else (1.0 - (b - 0.1) / 0.12 if b < 0.22 else 0.0))
		if b >= 0.22:
			_blink = 0.0
	if state == "dead":
		bw = 0.85
	for mm in _morphs:
		var mesh: MeshInstance3D = mm["mesh"]
		if mm["blink"] >= 0:
			mesh.set_blend_shape_value(mm["blink"], bw)
	# gaze: at the camera when it is near and in front of the face, otherwise ahead; small saccades
	_sac_t -= dt
	if _sac_t <= 0.0:
		_sac_t = 0.35 + randf() * 1.9
		_sac = Vector2((randf() - 0.5) * 0.09, (randf() - 0.5) * 0.05)
	var yaw := _sac.x
	var pitch := _sac.y
	var cam := get_viewport().get_camera_3d() if is_inside_tree() else null
	if cam != null and state != "dead":
		rig.fk(CharData.HEAD)
		var head_tf := model.global_transform * Transform3D(Basis(rig.fq), rig.fp)
		var lc := head_tf.affine_inverse() * cam.global_position   # the camera in the head's frame (rest: +Z forward)
		var hp := Vector3(0, 0.04, 0.08)
		var to_cam := lc - hp
		var dcam := to_cam.length()
		to_cam = to_cam.normalized()
		if dcam < 4.5 and to_cam.z > 0.55:
			yaw += atan2(to_cam.x, to_cam.z)
			pitch += asin(clampf(to_cam.y, -1.0, 1.0))
	yaw = clampf(yaw, -0.45, 0.45)
	pitch = clampf(pitch, -0.3, 0.25)
	var kk := 1.0 - exp(-dt * 28.0)
	_gaze += (Vector2(yaw, pitch) - _gaze) * kk
	_eye_mat.set_shader_parameter("gaze", _gaze)
	_eye_mat.set_shader_parameter("blink", bw)

# ---- tools ---------------------------------------------------------------------------------------------------
## world position of the lowest sole point of a foot (0 left, 1 right), for foot-slide measurements
func sole_world(side: int) -> Vector3:
	var foot := CharData.FOOT_R if side else CharData.FOOT_L
	var toe := CharData.TOE_R if side else CharData.TOE_L
	rig.fk(foot)
	var a := rig.fp
	var qf := rig.fq
	rig.fk(toe)
	var t := rig.fp
	var qt := rig.fq
	var pts: Array[Vector3] = [qf * Vector3(0, -0.085, -0.07) + a, qt * Vector3(0, -0.03, 0) + t, qt * Vector3(0, -0.03, 0.075) + t]
	var best := pts[0]
	last_sole_k = 0
	for j in 3:
		if pts[j].y < best.y:
			best = pts[j]
			last_sole_k = j
	return model.global_transform * best

func is_foot_planted(side: int) -> bool:
	if anim.mo == null:
		return false
	var f: CharMocap.MoFoot = anim.mo.feet[side]
	return f.lock and f.step < 0.0
