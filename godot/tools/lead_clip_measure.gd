extends SceneTree
## Measures the Universal Animation Library clips the lead still plays (his upper-body actions; his locomotion and jumps
## are the CMU clips baked by tools/lead_mocap_bake.gd, which measures those) on his own skeleton
## (res://assets/characters/hero/lead.glb), the numbers LeadAnim's constants are read from (lead_anim.gd cites this tool):
##   punches when the striking fist is furthest forward (its arrival) and how far it reaches;
##   throw   when the throwing hand is fastest (the release);
##   aims    how far above the horizontal the right forearm points (where the pistol points) in the pistol poses.
##
##   perl -e 'alarm shift; exec @ARGV' 180 godot --headless --path godot --script res://tools/lead_clip_measure.gd

const HZ := 240.0

var sk: Skeleton3D
var ap: AnimationPlayer

func _initialize() -> void:
	var lead: Node3D = (load(LeadAnim.LEAD_GLB) as PackedScene).instantiate()
	root.add_child(lead)
	sk = lead.find_child("GeneralSkeleton", true, false)
	ap = AnimationPlayer.new()
	lead.add_child(ap)
	ap.root_node = ap.get_path_to(lead)
	for f in [LeadAnim.UAL1_GLB, LeadAnim.UAL2_GLB]:
		var u: Node = (load(f) as PackedScene).instantiate()
		var lib: AnimationLibrary = (u.find_child("AnimationPlayer", true, false) as AnimationPlayer).get_animation_library("")
		for n in lib.get_animation_list():
			if not ap.has_animation(n):
				if not ap.has_animation_library(""):
					ap.add_animation_library("", AnimationLibrary.new())
				ap.get_animation_library("").add_animation(n, lib.get_animation(n))
		u.free()
	await process_frame     # (inside _initialize the root is not in the tree yet: nothing would be animated)
	print("hips rest height %.3f m, motion_scale %.3f" % [sk.get_bone_global_rest(sk.find_bone("Hips")).origin.y, sk.motion_scale])
	for n in ["Punch_Jab", "Punch_Cross", "Melee_Hook"]:
		_strike(n)
	_throw("OverhandThrow")
	for n in ["Pistol_Aim_Down", "Pistol_Aim_Neutral", "Pistol_Aim_Up", "Pistol_Idle", "Pistol_Shoot"]:
		_aim(n)
	quit()

func _pose(anim: String, t: float) -> void:
	ap.play(anim)
	ap.seek(t, true)

func _gp(bone: String) -> Vector3:
	return sk.get_bone_global_pose(sk.find_bone(bone)).origin

func _strike(anim: String) -> void:
	var L := ap.get_animation(anim).length
	var best := {"Left": [-INF, 0.0], "Right": [-INF, 0.0]}
	var rest_z := {}
	for i in int(L * HZ) + 1:
		_pose(anim, i / HZ)
		for s: String in best:
			var z := _gp(s + "Hand").z
			if i == 0:
				rest_z[s] = z
			if z > best[s][0]:
				best[s] = [z, i / HZ]
	var s := "Left" if best["Left"][0] - rest_z["Left"] > best["Right"][0] - rest_z["Right"] else "Right"
	print("%-12s length %.3f s: %s fist arrives at %.3f s, %.2f m forward of the hips' line (%.2f m from its start)" % [anim, L, s, best[s][1], best[s][0], best[s][0] - rest_z[s]])

func _throw(anim: String) -> void:
	var L := ap.get_animation(anim).length
	var last := Vector3.ZERO
	var top := 0.0
	var at := 0.0
	for i in int(L * HZ) + 1:
		_pose(anim, i / HZ)
		var h := _gp("RightHand")
		if i > 0 and (h - last).length() * HZ > top:
			top = (h - last).length() * HZ
			at = i / HZ
		last = h
	print("%-12s length %.3f s: right hand fastest (release) at %.3f s, %.1f m/s" % [anim, L, at, top])

func _aim(anim: String) -> void:
	_pose(anim, 0.0)
	var d := _gp("RightHand") - _gp("RightLowerArm")
	print("%-18s right forearm %.1f deg above the horizontal, %.1f deg left of straight ahead" % [anim, rad_to_deg(atan2(d.y, Vector2(d.x, d.z).length())), rad_to_deg(atan2(d.x, d.z))])
