class_name LeadAnim
extends Node
## The lead's body (GameCharacter of kind "player"): the model res://assets/characters/hero/lead.glb (one humanoid
## Skeleton3D, %GeneralSkeleton) animated through an AnimationTree built here. His motion is motion capture: the CMU
## recordings of tools/mocap (walks, jog, run, starts, stops, turns; the idle and the jumps are authored on the same rig),
## baked onto this skeleton by tools/lead_mocap_bake.gd (res://data/characters/lead_mocap.res). The pistol, the fists,
## the grenade, a hit and the death are the Quaternius Universal Animation Library's (CC0). Where no clip fits (long
## guns, hands up, the car door sequences and the seat, the knife's guard, the grip of a held thing) CharAnim's
## procedural pose is retargeted onto the same skeleton and cross-faded in by LeadPose. GameCharacter keeps its interface
## and its CharAnim state; for the lead it calls update() here instead of writing bones itself.
##
## He follows Player's Locomotion state (character.foot): the speed decides the loops, and the start, stop or turn on the
## spot it is following is played from its own clip at the frame Locomotion has reached (by distance for a start or a
## stop, so the planted feet stay planted; by its own clock for a turn). Nothing here decides how he moves.
##
## The tree, bottom up. Every layer is a Blend2 (Add2 for the pistol's kick) whose weight is set here each frame from
## the game's own state; a clip of a transition or a one-shot layer is placed in time by a TimeSeek, so nothing waits on
## a clip.
##   move     the idle | the loops: a BlendSpace1D of walk_slow, walk, jog and run at their own speeds, each stretched
##            over one normalised cycle from the left heel's strike so they stay in step whatever the blend; the cycle is
##            placed by a TimeSeek and advanced at ground speed / stride, the stride blended as the loops are, so the
##            planted foot moves back exactly as fast as the ground passes (negative: walking backwards)
##   trans_a, trans_b   two slots for a start, a stop or a turn (start_walk, start_run, stop_walk, stop_run, turn_l90,
##            turn_r90, turn_l180, turn_r180), so one can fade out under the next
##   jump     jump_stand, or jump_run / jump_run_m (off the left foot / the right) by the foot that is down
##   aim      Pistol_Aim_Down / Neutral / Up by the view's pitch                            upper body
##   kick     Pistol_Shoot minus Pistol_Aim_Neutral, added                                  upper body
##   reload   Pistol_Reload                                                                 upper body
##   guard    Punch_Jab's first frame while the fists are up                                upper body
##   jab      Punch_Jab, cross Punch_Cross, throw OverhandThrow, hit Hit_Chest | Hit_Head   whole body standing,
##                                                                                           upper body on the move
##   death    Death01
## After the tree, on the skeleton: LeadPose (CharAnim's poses where no clip fits) and LeadFeet (a planted foot holds its
## place; a turn past its limit takes a step).

const LEAD_GLB := "res://assets/characters/hero/lead.glb"
const UAL1_GLB := "res://assets/characters/anim/ual1.glb"
const UAL2_GLB := "res://assets/characters/anim/ual2.glb"
const MOCAP := "res://data/characters/lead_mocap.res"
const FIX := "pnpm godot:assets"
const MOCAP_FIX := "pnpm godot:export -- --only=mocap"

## The motion-capture clips the tree plays (lead_mocap.res: their speeds, strides, contacts and root motion are its
## metadata). The loops slowest first; each starts at the left heel's strike.
const LOOPS := ["walk_slow", "walk", "jog", "run"]
const TRANSITIONS := ["start_walk", "start_run", "stop_walk", "stop_run", "turn_l90", "turn_r90", "turn_l180", "turn_r180"]
const JUMPS := ["jump_stand", "jump_run", "jump_run_m"]

# ---- measured: the pack's clips on this skeleton (godot/tools/lead_clip_measure.gd) ---------------------------------
const JAB_HIT := 0.200        # s: Punch_Jab's left fist furthest forward
const CROSS_HIT := 0.300      # s: Punch_Cross's right fist furthest forward
const THROW_RELEASE := 0.271  # s: OverhandThrow's right hand at its fastest (25.5 m/s)
const AIM_DOWN := -1.271      # rad: the right forearm's elevation in Pistol_Aim_Down, Neutral and Up
const AIM_LEVEL := 0.077
const AIM_UP := 1.217

# ---- design ---------------------------------------------------------------------------------------------------------
## DESIGN: the most the spine turns the chest back to the aim while the hips face the line of travel (a standing man
## turns his chest about 60-80 degrees on his hips); beyond it the legs walk a little crabwise.
const TWIST_MAX := deg_to_rad(70.0)
## DESIGN: aiming, he walks backwards (the walk clip played in reverse) once the line of travel is more than BACK_FROM off
## his facing, and forwards again under BACK_TO (no flicker at the side).
const BACK_FROM := deg_to_rad(110.0)
const BACK_TO := deg_to_rad(80.0)
## lead.glb's soles (tools/lead_sole_measure.gd): per foot (left, right) three underside points, the heel in the foot
## bone's frame, the ball and the toe in the toes bone's, picked with his feet flat in the pack's Idle.
const SOLE := [
	[Vector3(-0.0462, 0.0363, -0.0646), Vector3(0.0506, 0.0060, 0.0061), Vector3(0.0288, 0.0447, -0.0212)],
	[Vector3(-0.0362, 0.0714, -0.0468), Vector3(0.0505, 0.0057, 0.0106), Vector3(-0.0288, 0.0447, -0.0212)],
]
## The capture stands the old rig's soles on y = 0; on this skeleton his planted soles (SOLE, the points the game's contacts
## use) stand this far under the ground in the mocap idle: median of the planted frames, left 2.1 cm, right 1.9 cm
## (character_test.gd --video CSVs, before this lift), so the model is raised by as much. (tools/lead_sole_measure.gd's
## lowest skinned vertex, with the feet's own placement off, is 4.6 cm down: the heel of a boot that rolls onto it.)
const LIFT := 0.020
const MOVE_FROM := 0.05       # m/s: below this he stands (the idle), the slowest loop fully in at its own speed
const MOVE_FULL := 0.6        # m/s: from this the hips turn fully to the line of travel (aiming, TWIST_MAX)
## DESIGN: below this turn rate (rad/s) standing he counts as still, and LeadFeet settles his feet into the idle's stance.
const STILL_TURN := 0.3
## DESIGN: cross-fade rates (1/s, exponential) of a start, stop or turn coming in and going out.
const TRANS_IN := 9.0
const TRANS_OUT := 7.0
## DESIGN: a stop's clip is placed by the distance he still has to go, but never run on faster than this many times its
## own rate: the clip's tail settles the arms while the hips hardly move, and placing by distance alone jumped that tail
## in one frame when Locomotion ended the stop (character_test --video: the forearm at 1300 deg/s, 2.4x the run's own).
const STOP_CATCH := 2.0
## DESIGN: the jump. A running jump comes in over JUMP_PRE_IN of its gather, a fall off an edge (no gather) in JUMP_IN;
## a standing landing is let go over its last JUMP_OUT_STAND s, a running one over the last JUMP_OUT_RUN of it, from
## where the run cycle takes over at the clip's landing foot's strike.
const JUMP_PRE_IN := 0.13     # s
const JUMP_IN := 0.05         # s
const JUMP_OUT_STAND := 0.25  # s
const JUMP_OUT_RUN := 0.45    # share of the landing
## DESIGN: cross-fade times (s) of the one-shot layers in and out, and of a blow handing over to the next.
const SHOT_IN := 0.08
const SHOT_HANDOVER := 0.12
const HIT_IN := 0.04
const HIT_OUT := 0.18
## DESIGN: OverhandThrow ends in a long bent-over follow-through (about 1.2 s after the release); he is upright and
## free again this long after the release, fading out over THROW_OUT.
const THROW_RECOVER := 0.75
const THROW_OUT := 0.35

static var _libs: Dictionary = {}

var ch: GameCharacter
var root: Node3D
var skeleton: Skeleton3D
var meshes: Array[MeshInstance3D] = []
var fill_materials: Array[ShaderMaterial] = []
var pose: LeadPose
var feet: LeadFeet
var tree: AnimationTree
var bt: AnimationNodeBlendTree
var _grip: Dictionary = {}           # old rig bone -> Node3D in that bone's old frame (CharRig: the hand's grip frame)
var _sole_off: Array = [[], []]      # per foot: [bone, offset] for heel, ball, toe tip
var _hips_bone: int = -1
var _head_off := Vector3.ZERO
var _mo: Dictionary = {}             # the motion-capture clips' metadata (lead_mocap.res)
var _upper := PackedStringArray()    # track paths of the upper body (the Spine and everything on it)
# state
var _move_w: float = 0.0
var _yaw: float = 0.0
var _back: bool = false
var _fingers: Array[float] = [0.0, 0.0]
var _jab: Array[float] = [9.0, -1.0]      # [s since it started, s since it was handed over (-1: not)]
var _cross: Array[float] = [9.0, -1.0]
var _last_punch: float = 9.0
var _last_throw: float = 9.0
var _throw_t: float = 9.0
var _last_hit: float = 9.0
var _hit_kind: int = 0
var _dead_t: float = -1.0
var _phase: float = 0.0              # the locomotion cycle (cycles from the left heel's strike; played by seeking)
var _slots: Array[Dictionary] = [{}, {}]   # trans_a, trans_b: {clip, x (frame), w, want, kind, dist}
var _jump := {}                      # a jump under way: {clip, x, w, phase}

## "" when the lead's model and clips are installed, else what is missing and the command that installs them
static func missing() -> String:
	for p in [LEAD_GLB, UAL1_GLB, UAL2_GLB]:
		if not ResourceLoader.exists(p):
			return "%s is missing: run `%s`" % [p, FIX]
	if not ResourceLoader.exists(MOCAP):
		return "%s is missing: run `%s`" % [MOCAP, MOCAP_FIX]
	return ""

func _init(p_ch: GameCharacter) -> void:
	name = "LeadAnim"
	ch = p_ch
	root = (load(LEAD_GLB) as PackedScene).instantiate()
	ch.model.add_child(root)
	root.position.y = LIFT
	skeleton = root.get_node_or_null("%GeneralSkeleton")
	if skeleton == null:
		push_error("LeadAnim: %s has no %%GeneralSkeleton (the humanoid retarget of its .import): run `%s`" % [LEAD_GLB, FIX])
		return
	for mi: MeshInstance3D in root.find_children("*", "MeshInstance3D", true, false):
		meshes.append(mi)
		_add_fill(mi)
	skeleton.modifier_callback_mode_process = Skeleton3D.MODIFIER_CALLBACK_MODE_PROCESS_MANUAL
	_hips_bone = skeleton.find_bone("Hips")
	pose = LeadPose.new()
	pose.name = "LeadPose"
	var keep := PackedInt32Array([_hips_bone])
	for side in ["Left", "Right"]:
		keep.append(skeleton.find_bone(side + "Foot"))
		keep.append(skeleton.find_bone(side + "Toes"))
	pose.setup(skeleton, ch.rig, keep)
	skeleton.add_child(pose)
	_attachments()
	_soles()
	feet = LeadFeet.new()
	feet.setup(skeleton, pose, _sole_off)
	_build_tree()

# ---- the city screens' fill light -----------------------------------------------------------------------------------
## The other characters' shaders add the screens' glow themselves (ch_fill). The lead keeps the imported materials and
## gets the same term from a second, additive pass per surface (shaders/characters/ch_fill_pass.gdshader).
func _add_fill(mi: MeshInstance3D) -> void:
	for s in mi.mesh.get_surface_count():
		var src := mi.get_active_material(s) as BaseMaterial3D
		if src == null:
			continue
		var m := src.duplicate() as BaseMaterial3D
		var pass_m := ShaderMaterial.new()
		pass_m.shader = preload("res://shaders/characters/ch_fill_pass.gdshader")
		pass_m.set_shader_parameter("albedo_color", src.albedo_color)
		if src.albedo_texture != null:
			pass_m.set_shader_parameter("albedo_tex", src.albedo_texture)
		# DESIGN: the cut-out surfaces (hair, beard, brows, lashes) are alpha-hashed rather than scissored: in a head close-up
		# at midday (main_bot --anim-only=portrait) the scissored beard edge broke into hard clumps, the hashed one is soft
		var hashed := src.transparency == BaseMaterial3D.TRANSPARENCY_ALPHA_SCISSOR
		if hashed:
			m.transparency = BaseMaterial3D.TRANSPARENCY_ALPHA_HASH
		pass_m.set_shader_parameter("coverage", hashed)
		m.next_pass = pass_m
		mi.set_surface_override_material(s, m)
		fill_materials.append(pass_m)

# ---- what follows the displayed skeleton ----------------------------------------------------------------------------
## A BoneAttachment3D per bone that carries something, and under it a node in the old rig's frame of that bone (what
## CharHolds' grips and GameCharacter's offsets are written in): global = D * A * R of LeadPose, times (A * R)^-1 = D.
func _attachments() -> void:
	var map := LeadPose.bone_map()
	for o in [CharData.HAND_R, CharData.HAND_L, CharData.HEAD, CharData.SPINE3]:
		var b := skeleton.find_bone(map[o])
		var at := BoneAttachment3D.new()
		at.name = "At" + String(map[o])
		at.bone_name = map[o]
		skeleton.add_child(at)
		var g := Node3D.new()
		g.name = "OldFrame"
		g.basis = Basis(pose._c[b].inverse())
		at.add_child(g)
		_grip[o] = g
	# the point the camera frames: where GameCharacter.HEAD_POINT put it on the old model at rest, so the framing is unchanged
	var old_pt := (CharData.bone_rest_global[CharData.HEAD] + GameCharacter.HEAD_POINT) * ch.sc
	_head_off = old_pt - skeleton.get_bone_global_rest(skeleton.find_bone("Head")).origin   # (at rest the old frame is the model's)

## where a held weapon or prop goes: a node in the old rig's frame of that bone (CharData.HAND_R, HAND_L, SPINE3)
func grip(old_bone: int) -> Node3D:
	return _grip[old_bone]

## the point the camera frames (GameCharacter.head_pos)
func head_point() -> Vector3:
	return (_grip[CharData.HEAD] as Node3D).global_transform * _head_off

## the three points of a sole that can touch the ground (heel, ball, toe tip), in their bones' frames (SOLE)
func _soles() -> void:
	for side in 2:
		var s := "Right" if side else "Left"
		var foot := skeleton.find_bone(s + "Foot")
		var toes := skeleton.find_bone(s + "Toes")
		_sole_off[side] = [[foot, SOLE[side][0]], [toes, SOLE[side][1]], [toes, SOLE[side][2]]]

func sole_points(side: int) -> Array[Vector3]:
	var out: Array[Vector3] = []
	var m := skeleton.global_transform
	for e: Array in _sole_off[side]:
		var b: int = e[0]
		var xf: Transform3D = pose.posed.get(b, skeleton.get_bone_global_pose(b))
		out.append(m * (xf * (e[1] as Vector3)))
	return out

## a foot is on the ground while the lowest point of its sole is within PLANT_H of the ground he stands on
const PLANT_H := 0.02
func is_foot_planted(side: int) -> bool:
	var lo := INF
	for p in sole_points(side):
		lo = minf(lo, p.y)
	return lo - ch.global_position.y < PLANT_H

## the hips in the character's own frame (the contact shadow follows them)
func hips_local() -> Vector3:
	var xf: Transform3D = pose.posed.get(_hips_bone, skeleton.get_bone_global_pose(_hips_bone))
	return ch.to_local(skeleton.global_transform * xf.origin)

# ---- the tree -------------------------------------------------------------------------------------------------------
static func _library(path: String) -> AnimationLibrary:
	if not _libs.has(path):
		var n: Node = (load(path) as PackedScene).instantiate()
		var ap := n.find_child("AnimationPlayer", true, false) as AnimationPlayer
		_libs[path] = ap.get_animation_library("") if ap != null else null
		n.free()
		if _libs[path] == null:
			push_error("LeadAnim: %s has no animations: run `%s`" % [path, FIX])
	return _libs[path]

func _anim(clip: String) -> AnimationNodeAnimation:
	var a := AnimationNodeAnimation.new()
	a.animation = clip
	return a

## a clip placed in time from outside: parameters/<node>/seek_request
func _seek(node: String, clip: String) -> String:
	bt.add_node(node + "_clip", _anim(clip))
	bt.add_node(node, AnimationNodeTimeSeek.new())
	bt.connect_node(node, 0, node + "_clip")
	return node

## a Blend2 (or Add2) layer: `top` over `below`, upper body only when `upper` (or only the bones in `only`)
func _layer(node: String, below: String, top: String, upper: bool, add: bool = false, only: PackedStringArray = []) -> String:
	var n: AnimationNode = AnimationNodeAdd2.new() if add else AnimationNodeBlend2.new()
	for p in (only if not only.is_empty() else _upper):
		n.set_filter_path(NodePath(p), true)
	n.filter_enabled = upper or not only.is_empty()
	bt.add_node(node, n)
	bt.connect_node(node, 0, below)
	bt.connect_node(node, 1, top)
	return node

func _build_tree() -> void:
	tree = AnimationTree.new()
	tree.name = "AnimationTree"
	tree.callback_mode_process = AnimationMixer.ANIMATION_CALLBACK_MODE_PROCESS_MANUAL
	var mo := load(MOCAP) as AnimationLibrary
	if mo == null:
		push_error("LeadAnim: %s is missing: run `%s`" % [MOCAP, MOCAP_FIX])
		return
	_mo = mo.get_meta("clips", {})
	for name: String in LOOPS + TRANSITIONS + JUMPS + ["idle"]:
		if not mo.has_animation(name) or not _mo.has(name):
			push_error("LeadAnim: %s has no clip %s: run `%s`" % [MOCAP, name, MOCAP_FIX])
			return
	for e in [[Locomotion.PACE_WALK, "walk"], [Locomotion.PACE_JOG, "jog"], [Locomotion.PACE_RUN, "run"]]:
		if absf(float(e[0]) - float(_clip(e[1]).speed)) > 0.01:
			push_error("LeadAnim: Locomotion's pace %.3f m/s is not the %s clip's own %.3f on this skeleton: update it" % [e[0], e[1], _clip(e[1]).speed])
	tree.add_animation_library("mocap", mo)
	tree.add_animation_library("ual1", _library(UAL1_GLB))
	tree.add_animation_library("ual2", _library(UAL2_GLB))
	tree.add_animation_library("lead", _kick_library())
	var spine := skeleton.find_bone("Spine")
	var shoulders := [skeleton.find_bone("LeftShoulder"), skeleton.find_bone("RightShoulder")]
	var arms := PackedStringArray()
	for i in skeleton.get_bone_count():
		var a := i
		while a >= 0 and a != spine:
			if a in shoulders:
				arms.append("%GeneralSkeleton:" + skeleton.get_bone_name(i))
			a = skeleton.get_bone_parent(a)
		if a == spine:
			_upper.append("%GeneralSkeleton:" + skeleton.get_bone_name(i))
	bt = AnimationNodeBlendTree.new()
	# locomotion: the loops at their own speeds, in step
	var bs := AnimationNodeBlendSpace1D.new()
	bs.sync = true
	for name: String in LOOPS:
		var a := _anim("mocap/" + name)
		a.use_custom_timeline = true
		a.timeline_length = 1.0
		a.stretch_time_scale = true
		a.loop_mode = Animation.LOOP_LINEAR
		bs.add_blend_point(a, float(_clip(name).speed), -1, name)
	bs.min_space = float(_clip(LOOPS[0]).speed)
	bs.max_space = float(_clip(LOOPS[-1]).speed)
	bt.add_node("loco", bs)
	bt.add_node("loco_seek", AnimationNodeTimeSeek.new())
	bt.connect_node("loco_seek", 0, "loco")
	bt.add_node("idle", _anim("mocap/idle"))
	var top := _layer("move", "idle", "loco_seek", false)
	# a start, a stop or a turn: two slots, so one fades out under the next
	for k in 2:
		var pick := AnimationNodeTransition.new()
		pick.xfade_time = 0.0
		var node := "trans_%s" % ["a", "b"][k]
		bt.add_node(node + "_pick", pick)
		for name: String in TRANSITIONS:
			pick.add_input(name)
			bt.connect_node(node + "_pick", pick.get_input_count() - 1, _seek("%s_%s" % [node, name], "mocap/" + name))
		top = _layer(node, top, node + "_pick", false)
	# the jump
	var jpick := AnimationNodeTransition.new()
	jpick.xfade_time = 0.0
	bt.add_node("jump_pick", jpick)
	for name: String in JUMPS:
		jpick.add_input(name)
		bt.connect_node("jump_pick", jpick.get_input_count() - 1, _seek("jump_" + name, "mocap/" + name))
	top = _layer("jump", top, "jump_pick", false)
	# the pistol
	var aim := AnimationNodeBlendSpace1D.new()
	aim.min_space = AIM_DOWN
	aim.max_space = AIM_UP
	aim.add_blend_point(_anim("ual1/Pistol_Aim_Down"), AIM_DOWN, -1, "down")
	aim.add_blend_point(_anim("ual1/Pistol_Aim_Neutral"), AIM_LEVEL, -1, "level")
	aim.add_blend_point(_anim("ual1/Pistol_Aim_Up"), AIM_UP, -1, "up")
	bt.add_node("aim_pose", aim)
	top = _layer("aim", top, "aim_pose", true)
	top = _layer("kick", top, _seek("kick_t", "lead/Pistol_Kick"), true, true)
	top = _layer("reload", top, _seek("reload_t", "ual1/Pistol_Reload"), true)
	# the fists, the grenade, a hit
	top = _layer("guard", top, _seek("guard_t", "ual1/Punch_Jab"), true)
	top = _layer("jab", top, _seek("jab_t", "ual1/Punch_Jab"), false)
	top = _layer("cross", top, _seek("cross_t", "ual1/Punch_Cross"), false)
	top = _layer("throw", top, _seek("throw_t", "ual2/OverhandThrow"), false)
	_seek("hit_chest", "ual1/Hit_Chest")
	_seek("hit_head", "ual1/Hit_Head")
	_layer("hit_pose", "hit_chest", "hit_head", false)
	top = _layer("hit", top, "hit_pose", false)
	top = _layer("death", top, _seek("death_t", "ual1/Death01"), false)
	bt.connect_node("output", 0, top)
	tree.tree_root = bt
	root.add_child(tree)   # (root_node is "..": the glb's root, which owns %GeneralSkeleton)
	tree.active = true

## Pistol_Shoot is Pistol_Aim_Neutral with the kick: kept as the kick alone (a rest-relative delta, which is what an Add2
## layer adds), so it adds to whatever the arms are doing, the aim up or down included.
func _kick_library() -> AnimationLibrary:
	var shoot := _library(UAL1_GLB).get_animation("Pistol_Shoot")
	var level := _library(UAL1_GLB).get_animation("Pistol_Aim_Neutral")
	var kick := Animation.new()
	kick.length = shoot.length
	for t in shoot.get_track_count():
		if shoot.track_get_type(t) != Animation.TYPE_ROTATION_3D:
			continue
		var path := shoot.track_get_path(t)
		var bone := skeleton.find_bone(path.get_concatenated_subnames())
		var lt := level.find_track(path, Animation.TYPE_ROTATION_3D)
		if bone < 0 or lt < 0:
			continue
		var rest := skeleton.get_bone_rest(bone).basis.get_rotation_quaternion()
		var base := level.rotation_track_interpolate(lt, 0.0).inverse()
		var k := kick.add_track(Animation.TYPE_ROTATION_3D)
		kick.track_set_path(k, path)
		for j in shoot.track_get_key_count(t):
			var q: Quaternion = shoot.track_get_key_value(t, j)
			kick.rotation_track_insert_key(k, shoot.track_get_key_time(t, j), (rest * base * q).normalized())
	var lib := AnimationLibrary.new()
	lib.add_animation("Pistol_Kick", kick)
	return lib

func _param(p: String, v: Variant) -> void:
	tree.set("parameters/" + p, v)

# ---- the frame ------------------------------------------------------------------------------------------------------
## a motion-capture clip's metadata (lead_mocap.res): kind, frames, fps, length, speed, stride, contacts, root_z, ...
func _clip(name: String) -> Dictionary:
	return _mo[name]

## The stride (m of ground per cycle) of the loops blended at speed v, as the BlendSpace1D blends them: the cycle is
## advanced at v / this, so the planted foot keeps its place. Below the slowest loop it is that loop's, slowed (the idle
## comes in under it); above the run the run's, quickened (Locomotion.SPRINT_OVER at most).
func _stride_at(v: float) -> float:
	for k in LOOPS.size() - 1:
		var a := _clip(LOOPS[k])
		var b := _clip(LOOPS[k + 1])
		if v <= float(b.speed):
			var u := clampf((v - float(a.speed)) / (float(b.speed) - float(a.speed)), 0.0, 1.0)
			return lerpf(float(a.stride), float(b.stride), u)
	return float(_clip(LOOPS[-1]).stride)

## a clip's value of a per-frame curve at frame x (fractional)
static func _curve(arr: PackedFloat32Array, x: float) -> float:
	var n := arr.size()
	x = clampf(x, 0.0, float(n - 1))
	var i := mini(int(x), n - 2)
	return lerpf(arr[i], arr[i + 1], x - i)

## the frame of a clip at which its root has come `d` m along from frame x0 (its root_z only grows)
static func _frame_at(z: PackedFloat32Array, z0: float, d: float, from: float) -> float:
	var i := int(from)
	var n := z.size()
	while i < n - 1 and z[i + 1] - z0 < d:
		i += 1
	if i >= n - 1:
		return float(n - 1)
	var span := z[i + 1] - z[i]
	return i + (clampf((d - (z[i] - z0)) / span, 0.0, 1.0) if span > 1e-6 else 0.0)

## a one-shot layer's weight: in over `fin`, out between `out0` and `out1`, and handed over (cut >= 0 s ago) in SHOT_HANDOVER
static func _env(t: float, fin: float, out0: float, out1: float, cut: float = -1.0) -> float:
	var w := minf(CharMath.sstep(0.0, fin, t), 1.0 - CharMath.sstep(out0, out1, t))
	if cut >= 0.0:
		w *= 1.0 - CharMath.sstep(0.0, SHOT_HANDOVER, cut)
	return w

func update(dt: float) -> void:
	if tree == null or not tree.is_inside_tree():
		return
	var s := ch.anim
	var H: Dictionary = CharHolds.get_holds()["fists"] if ch.stowed else ch.hold
	var gun: bool = H.has("firearm")
	var two: bool = gun and bool(H.get("two", false))
	var pistol := gun and not two
	var fists := H.has("melee") and not H.has("blade")
	var dead := s.die_t >= 0.0
	var k10 := 1.0 - exp(-dt * 10.0)
	# ---- locomotion: speed, direction, how the legs face
	var v := Vector2(s.speed, s.strafe).length()
	var moving := v > 0.5
	var travel := CharMath.wrap_pi(ch.heading + atan2(s.strafe, s.speed) - ch.body_yaw) if v > MOVE_FROM else 0.0
	if not s.aiming or v <= MOVE_FROM:
		_back = false
	elif absf(travel) > BACK_FROM:
		_back = true
	elif absf(travel) < BACK_TO:
		_back = false
	if _back:
		travel = CharMath.wrap_pi(travel - PI)
	_yaw += (clampf(travel, -TWIST_MAX, TWIST_MAX) * CharMath.sstep(0.1, MOVE_FULL, v) * (0.0 if dead else 1.0) - _yaw) * k10
	pose.yaw = _yaw
	var slow := float(_clip(LOOPS[0]).speed)
	_move_w = CharMath.sstep(MOVE_FROM, slow, v)
	_param("loco/blend_position", clampf(v, slow, float(_clip(LOOPS[-1]).speed)))
	_param("move/blend_amount", _move_w)
	var cycles := v / _stride_at(v) * (-1.0 if _back else 1.0)
	if _move_w < 0.01 and _trans_w() < 0.01:
		_phase = 0.0   # (he sets off from the left heel's strike: the right foot swings first)
	_phase += dt * cycles
	_transitions(dt, v, cycles)
	_jump_step(dt)
	_param("loco_seek/seek_request", fposmod(_phase, 1.0))
	if ch.foot != null:
		ch.foot.gait_phase = fposmod(_phase, 1.0) if _move_w > 0.5 else -1.0
	# ---- the pistol
	var alive_w := 0.0 if dead else 1.0
	_param("aim/blend_amount", s.aim_w * alive_w if pistol else 0.0)
	_param("aim_pose/blend_position", clampf(s.pitch, AIM_DOWN, AIM_UP))
	var kick_len := tree.get_animation("lead/Pistol_Kick").length
	_param("kick/add_amount", _env(s.shoot_t, 0.02, kick_len - 0.2, kick_len) * alive_w if pistol else 0.0)
	_param("kick_t/seek_request", minf(s.shoot_t, kick_len))
	var rl := tree.get_animation("ual1/Pistol_Reload").length
	_param("reload/blend_amount", _env(s.reload_t, 0.15, s.reload_dur - 0.2, s.reload_dur) * alive_w if pistol else 0.0)
	_param("reload_t/seek_request", minf(s.reload_t * rl / maxf(s.reload_dur, 0.1), rl))
	# ---- the fists: guard, then a jab or a cross timed so the fist arrives at weapons.gd's hit_at
	_param("guard/blend_amount", s.guard_w * alive_w if fists else 0.0)
	_param("guard_t/seek_request", 0.0)
	if fists and s.punch_t < _last_punch:
		var jab := s.punch_side == 1
		var start: Array[float] = _jab if jab else _cross
		var other: Array[float] = _cross if jab else _jab
		start[0] = 0.0
		start[1] = -1.0
		if other[0] < 2.0 and other[1] < 0.0:
			other[1] = 0.0
		(bt.get_node("jab" if jab else "cross") as AnimationNodeBlend2).filter_enabled = moving
	_last_punch = s.punch_t
	var hit_at := _hit_at()
	for e in [[_jab, "jab", hit_at - JAB_HIT, 1.0, "ual1/Punch_Jab"], [_cross, "cross", 0.0, CROSS_HIT / hit_at, "ual1/Punch_Cross"]]:
		var st: Array[float] = e[0]
		var delay: float = e[2]
		var rate: float = e[3]
		var clip_len: float = tree.get_animation(e[4]).length
		st[0] += dt
		if st[1] >= 0.0:
			st[1] += dt
		var end := delay + clip_len / rate
		_param(e[1] + "/blend_amount", _env(st[0], SHOT_IN, end - 0.35, end, st[1]) * alive_w if fists else 0.0)
		_param(e[1] + "_t/seek_request", clampf((st[0] - delay) * rate, 0.0, clip_len))
	# ---- the grenade: released at weapons.gd's GRENADE_RELEASE
	if s.throw_t < _last_throw:
		_throw_t = 0.0
		(bt.get_node("throw") as AnimationNodeBlend2).filter_enabled = moving
	_last_throw = s.throw_t
	_throw_t += dt
	var tl := tree.get_animation("ual2/OverhandThrow").length
	var t_delay := Weapons.GRENADE_RELEASE - THROW_RELEASE
	var t_free := minf(Weapons.GRENADE_RELEASE + THROW_RECOVER, t_delay + tl)
	_param("throw/blend_amount", _env(_throw_t, SHOT_IN, t_free - THROW_OUT, t_free) * alive_w)
	_param("throw_t/seek_request", clampf(_throw_t - t_delay, 0.0, tl))
	# ---- a hit: the chest and the head by turns
	if s.hit_t < _last_hit:
		_hit_kind = 1 - _hit_kind
		(bt.get_node("hit") as AnimationNodeBlend2).filter_enabled = moving
	_last_hit = s.hit_t
	var hl := tree.get_animation("ual1/Hit_Head" if _hit_kind else "ual1/Hit_Chest").length
	_param("hit/blend_amount", _env(s.hit_t, HIT_IN, hl, hl + HIT_OUT) * alive_w)
	_param("hit_pose/blend_amount", float(_hit_kind))
	_param("hit_chest/seek_request", minf(s.hit_t, hl))
	_param("hit_head/seek_request", minf(s.hit_t, hl))
	# ---- the death
	_dead_t = -1.0 if not dead else (10.0 if (_dead_t < 0.0 and s.die_t >= 5.0) else maxf(_dead_t, 0.0) + dt)
	_param("death/blend_amount", CharMath.sstep(0.0, 0.2, _dead_t) if dead else 0.0)
	_param("death_t/seek_request", maxf(_dead_t, 0.0))
	# ---- the procedural pose where no clip fits
	var feet_w := 0.0
	if ch.feet_t != null:
		for side: String in ch.feet_t:
			feet_w = maxf(feet_w, float((ch.feet_t[side] as Dictionary).get("w", 0.0)))
	pose.w_full = 0.0 if dead else maxf(s.seat_w, feet_w)
	# the feet lock while he stands or moves on them (not in a jump, seated or in a door sequence, dead)
	var on_feet := not dead and (ch.jump == null or String(ch.jump["phase"]) != "air") and pose.w_full < 0.01
	feet.weight += ((1.0 if on_feet else 0.0) - feet.weight) * k10
	feet.ground_y = ch.global_position.y
	feet.still = _move_w < 0.01 and absf(s.turn) < STILL_TURN
	pose.w_upper = 0.0 if dead else maxf(s.hands_w, maxf(maxf(s.carry_w, s.aim_w) if two else 0.0, s.guard_w if H.has("blade") else 0.0))
	var holds_r := (gun or H.has("blade") or (H.has("thrown") and ch.held_shown)) and not dead
	var holds_l: bool = ch.props.has("sack") and (ch.props["sack"] as Node3D).visible and not dead
	_fingers[0] += ((1.0 if holds_l else 0.0) - _fingers[0]) * k10
	_fingers[1] += ((1.0 if holds_r else 0.0) - _fingers[1]) * k10
	pose.w_fingers = _fingers
	tree.advance(dt)
	skeleton.advance(dt)

static var _fists_hit_at: float = -1.0
static func _hit_at() -> float:
	if _fists_hit_at < 0.0:
		for d: Dictionary in Weapons.DEFS:
			if d["id"] == "fists":
				_fists_hit_at = float(d["hit_at"])
	return _fists_hit_at

## The start, stop or turn Locomotion is following (character.foot), each in a slot of its own that fades in while it is
## wanted and out after. A start is played at the frame where its root has come as far from the entry frame as he has
## (Foot.start_d), a stop where it has as far still to go (Foot.stop_rem), a turn at Locomotion's frame (Foot.turn_x);
## once Locomotion has let one go it runs on by its own distance (a start), its own clock (a stop settling, a turn) until
## it has faded. Through a start the cycle is drawn to the clip's own phase, so the loops take over in step.
func _transitions(dt: float, v: float, cycles: float) -> void:
	var F: Locomotion.Foot = ch.foot
	var want := ""
	if F != null and ch.jump == null:
		want = F.turn_clip if F.turn_clip != "" else (F.start_clip if F.start_clip != "" else F.stop_clip)
	if want != "" and not _playing(want):
		var k := 0 if float(_slots[0].get("w", 0.0)) <= float(_slots[1].get("w", 0.0)) else 1
		for j in 2:
			if not _slots[j].is_empty():
				_slots[j]["want"] = false
		var c := _clip(want)
		var x := 0.0
		if want.begins_with("start"):
			x = Locomotion.start_frame(want)
		elif want.begins_with("stop"):   # (entered where Locomotion matched it: as far from its end as he is from stopping)
			x = _frame_at(c.root_z, 0.0, c.root_z[c.root_z.size() - 1] - F.stop_rem, 0.0)
		_slots[k] = {"clip": want, "x": x, "w": 0.0, "want": true, "z0": _curve(c.root_z, x), "dist": 0.0}
		var node := "trans_%s" % ["a", "b"][k]
		_param(node + "_pick/transition_request", want)
	for k in 2:
		var S := _slots[k]
		if S.is_empty():
			continue
		var name: String = S.clip
		var c := _clip(name)
		var n := float(c.frames) - 1.0
		var fps := float(c.fps)
		var rz: PackedFloat32Array = c.root_z
		var x: float = S.x
		S.want = S.want and F != null and ch.jump == null
		if name.begins_with("start"):
			if S.want and F.start_clip == name:
				S.dist = F.start_d
			else:
				S.want = false
				S.dist = float(S.dist) + v * dt
			x = maxf(x, _frame_at(rz, float(S.z0), float(S.dist), x))
			# the loops follow the clip's stride, so the hand-over is in step
			var cp := _curve(c.phase, roundf(x))
			if cp >= 0.0:
				var corr := wrapf(cp - fposmod(_phase, 1.0), -0.5, 0.5)
				_phase += clampf(corr * float(S.w), -dt * absf(cycles) * 0.65, dt * 0.9)
		elif name.begins_with("stop"):
			if S.want and F.stop_clip == name:
				var z_end := rz[rz.size() - 1]
				x = minf(maxf(x, _frame_at(rz, 0.0, z_end - F.stop_rem, x)), x + dt * fps * STOP_CATCH)
			else:
				x += dt * fps
				S.want = S.want and F.start_clip == "" and F.turn_clip == "" and F.speed < 0.3
		else:
			if S.want and F.turn_clip == name:
				x = maxf(x, F.turn_x)
			else:
				S.want = false
				x += dt * fps * Locomotion.TURN_RATE
		if x >= n:
			x = n
			S.want = false
		S.x = x
		S.w = float(S.w) + ((1.0 if S.want else 0.0) - float(S.w)) * (1.0 - exp(-dt * (TRANS_IN if S.want else TRANS_OUT)))
		var node := "trans_%s" % ["a", "b"][k]
		_param("%s_%s/seek_request" % [node, name], x / fps)
		_param(node + "/blend_amount", float(S.w))
		if not S.want and float(S.w) < 0.01:
			_slots[k] = {}
			_param(node + "/blend_amount", 0.0)

func _playing(name: String) -> bool:
	for S in _slots:
		if not S.is_empty() and S.clip == name and bool(S.want):
			return true
	return false

func _trans_w() -> float:
	return maxf(float(_slots[0].get("w", 0.0)), float(_slots[1].get("w", 0.0)))

## Player's jump (character.jump): pre (the gather), air, land, each with its own clock. The clip is placed on the jump's
## own timing (Locomotion.JUMP): its gather over pre, its flight from take-off to landing by the flight's progress u, its
## landing over land (a running one by the share of it done, a standing one by the clock). A running jump goes off the
## foot that is down: jump_run off the left (it lands on the right), jump_run_m off the right; from the landing the
## cycle runs on from that foot's strike.
func _jump_step(dt: float) -> void:
	var J: Variant = ch.jump
	if J == null:
		_jump = {}
		_param("jump/blend_amount", 0.0)
		return
	var ph := String(J["phase"])
	var run := String(J["kind"]) == "run"
	if _jump.is_empty():
		var mirror := run and absf(fposmod(_phase, 1.0) - 0.5) < 0.25   # (the right foot is down through the middle of the cycle)
		var name := ("jump_run_m" if mirror else "jump_run") if run else "jump_stand"
		_jump = {"clip": name, "x": 0.0, "w": 0.0, "phase": "", "mirror": mirror}
		_param("jump_pick/transition_request", name)
	var c := _clip(_jump.clip)
	var take := float(c.take)
	var land := float(c.land)
	var n := float(c.frames) - 1.0
	var t := float(J["t"])
	var dur := maxf(0.01, float(J["dur"]))
	var w := 1.0
	var x: float
	if ph == "pre":
		x = take * clampf(t / dur, 0.0, 1.0)
		w = CharMath.sstep(0.0, minf(JUMP_PRE_IN, dur), t)
	elif ph == "air":
		x = take + (land - take) * clampf(float(J.get("u", 0.0)), 0.0, 1.0)
		w = 1.0 if not bool(J.get("fall", false)) else float(_jump.w) + (1.0 - float(_jump.w)) * (1.0 - exp(-dt / JUMP_IN))
	else:
		x = land + ((n - land) * clampf(t / dur, 0.0, 1.0) if run else minf(n - land, t * float(c.fps)))
		w = 1.0 - CharMath.sstep(dur * (1.0 - JUMP_OUT_RUN) if run else dur - JUMP_OUT_STAND, dur, t)
		if _jump.phase != "land" and run:
			# the landing foot's strike: the right's (jump_run) or the left's (jump_run_m)
			_phase = floorf(_phase) + (0.0 if _jump.mirror else float(_clip(LOOPS[-1]).r_strike))
	_jump.phase = ph
	_jump.x = x
	_jump.w = w
	_param("jump_%s/seek_request" % _jump.clip, x / float(c.fps))
	_param("jump/blend_amount", w)
