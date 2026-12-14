extends SceneTree
## Writes the humanoid BoneMaps that retarget the lead (tools/lead) and the Quaternius animation packs onto Godot's
## SkeletonProfileHumanoid. tools/godot-sync-assets.mjs points the three glb imports at them. Re-run only when a
## skeleton changes; it reads the glb files directly (GLTFDocument), so import settings do not affect it:
##   godot --headless --path <any project> --script <this file> -- <out_dir> <lead.glb> <ual1.glb> <ual2.glb>
## It fails unless every bone of the lead and every non-leaf bone of the packs is mapped.

## Both skeletons use Unreal Engine mannequin bone names; the packs spell two of them with other capitals
## (root, Head), so names are matched without regard to case. The *_l entries stand for both sides.
const MAP := {"Root": "root", "Hips": "pelvis", "Spine": "spine_01", "Chest": "spine_02", "UpperChest": "spine_03",
	"Neck": "neck_01", "Head": "head",
	"LeftShoulder": "clavicle_l", "LeftUpperArm": "upperarm_l", "LeftLowerArm": "lowerarm_l", "LeftHand": "hand_l",
	"LeftThumbMetacarpal": "thumb_01_l", "LeftThumbProximal": "thumb_02_l", "LeftThumbDistal": "thumb_03_l",
	"LeftIndexProximal": "index_01_l", "LeftIndexIntermediate": "index_02_l", "LeftIndexDistal": "index_03_l",
	"LeftMiddleProximal": "middle_01_l", "LeftMiddleIntermediate": "middle_02_l", "LeftMiddleDistal": "middle_03_l",
	"LeftRingProximal": "ring_01_l", "LeftRingIntermediate": "ring_02_l", "LeftRingDistal": "ring_03_l",
	"LeftLittleProximal": "pinky_01_l", "LeftLittleIntermediate": "pinky_02_l", "LeftLittleDistal": "pinky_03_l",
	"LeftUpperLeg": "thigh_l", "LeftLowerLeg": "calf_l", "LeftFoot": "foot_l", "LeftToes": "ball_l"}
## Pack bones that end a chain (finger tips, toe tips) carry no animation the profile can use.
const LEAF_SUFFIXES := ["_leaf_l", "_leaf_r"]


func _bone_names(glb: String) -> PackedStringArray:
	var doc := GLTFDocument.new()
	var state := GLTFState.new()
	if doc.append_from_file(glb, state) != OK:
		_fail("cannot read " + glb)
		return PackedStringArray()
	var root := doc.generate_scene(state)
	var sk := _find_skeleton(root)
	if sk == null:
		_fail(glb + " has no skeleton")
		root.free()
		return PackedStringArray()
	var names := PackedStringArray()
	for i in sk.get_bone_count():
		names.append(sk.get_bone_name(i))
	root.free()
	return names


func _find_skeleton(n: Node) -> Skeleton3D:
	if n is Skeleton3D:
		return n
	for c in n.get_children():
		var r := _find_skeleton(c)
		if r != null:
			return r
	return null


func _profile_pairs() -> Array:
	var pairs := []
	for k: String in MAP:
		if k.begins_with("Left"):
			var src: String = (MAP[k] as String).trim_suffix("_l")
			pairs.append([k, src + "_l"])
			pairs.append(["Right" + k.substr(4), src + "_r"])
		else:
			pairs.append([k, MAP[k]])
	return pairs


## Builds the map for one skeleton; every bone that is not a leaf must be mapped.
func _bonemap(glb: String) -> BoneMap:
	var names := _bone_names(glb)
	if _failed:
		return null
	var by_lower := {}
	for n in names:
		by_lower[n.to_lower()] = n
	var bm := BoneMap.new()
	bm.profile = SkeletonProfileHumanoid.new()
	var mapped := {}
	for pair: Array in _profile_pairs():
		var src: String = (pair[1] as String).to_lower()
		if not by_lower.has(src):
			_fail("%s has no bone %s for profile bone %s" % [glb, pair[1], pair[0]])
			return null
		bm.set_skeleton_bone_name(pair[0], by_lower[src])
		mapped[by_lower[src]] = true
	var unmapped := []
	for n in names:
		if not mapped.has(n) and not LEAF_SUFFIXES.any(func(s: String) -> bool: return n.ends_with(s)):
			unmapped.append(n)
	if not unmapped.is_empty():
		_fail("%s: bones left out of the map: %s" % [glb, unmapped])
		return null
	print("%s: %d of %d bones mapped" % [glb.get_file(), mapped.size(), names.size()])
	return bm


func _same(a: BoneMap, b: BoneMap) -> bool:
	for pair: Array in _profile_pairs():
		if a.get_skeleton_bone_name(pair[0]) != b.get_skeleton_bone_name(pair[0]):
			return false
	return true


var _failed := false


## Reports the error; callers return at once, and _init writes nothing and exits with status 1.
func _fail(msg: String) -> void:
	push_error("lead_bonemaps: " + msg)
	_failed = true


func _init() -> void:
	var args := OS.get_cmdline_user_args()
	if args.size() < 3:
		_fail("usage: -- <out_dir> <lead.glb> <pack.glb> [<pack.glb> ...]")
		quit(1)
		return
	var lead := _bonemap(args[1])
	var pack := _bonemap(args[2])
	for i in range(3, args.size()):
		var other := _bonemap(args[i])
		if other != null and pack != null and not _same(pack, other):
			_fail(args[i] + " does not share the first pack's skeleton")
	if _failed:
		quit(1)
		return
	for spec: Array in [[lead, "lead_bonemap.tres"], [pack, "ual_bonemap.tres"]]:
		var p := args[0].path_join(spec[1])
		if ResourceSaver.save(spec[0], p) != OK:
			_fail("cannot write " + p)
			quit(1)
			return
		print("wrote ", p)
	quit(0)
