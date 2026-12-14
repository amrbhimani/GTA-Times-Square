extends SceneTree
## Bakes the motion-capture clips (godot/data/characters/mocap.json: CMU recordings retargeted to the old 22-bone rig by
## tools/mocap, PORT.md "Characters") into Godot Animations on the lead's humanoid skeleton, for LeadAnim's tree:
## res://data/characters/lead_mocap.res, an AnimationLibrary (generated, git-ignored like the rest of godot/data).
##
##   perl -e 'alarm shift; exec @ARGV' 300 godot --headless --path godot --script res://tools/lead_mocap_bake.gd
##
## pnpm godot:export -- --only=mocap runs it after writing mocap.json (tools/godot-export/run.mjs). It stops with an
## error if mocap.json, the lead's model (pnpm godot:assets) or the finger pose's clip is missing.
##
## Conversion: LeadPose's (scripts/characters/lead_pose.gd). An old-rig bone's model-space rotation D (its rest rotation
## is identity, so D is the product of the clip's local rotations down the chain) becomes the lead bone's global rotation
## D * A * R, and each bone's local rotation is taken against its parent's as baked. The hips' position is the clip's,
## scaled by the ratio of hips heights (HIPS_K: lead.glb against the old rig). The capture has no fingers: they hold the
## pack's Idle hand (FINGER_POSE) in every clip. Bones neither the capture nor the hand covers get no track.
##
## Per clip the library's metadata "clips" keeps what the tree needs besides the pose (distances scaled by HIPS_K):
## kind, frames, fps, length, loop, speed, stride, r_strike, contacts (bit 0 left, bit 1 right, per frame), and for the
## clips that travel root_z (m along the way he faces, per frame), speed_curve, phase, turn, take, land, tuck.

const SRC := "res://data/characters/mocap.json"
const OUT := "res://data/characters/lead_mocap.res"
const FINGER_POSE := ["res://assets/characters/anim/ual1.glb", "Idle"]

func _initialize() -> void:
	var code := _bake()
	quit(code)

func _fail(msg: String) -> int:
	push_error("lead_mocap_bake: " + msg)
	printerr("lead_mocap_bake: " + msg)
	return 1

func _bake() -> int:
	if not FileAccess.file_exists(SRC):
		return _fail("%s is missing: run pnpm godot:export -- --only=mocap" % SRC)
	CharData.ensure()
	if CharData.clips.is_empty():
		return _fail("%s has no clips" % SRC)
	if not ResourceLoader.exists(LeadAnim.LEAD_GLB) or not ResourceLoader.exists(FINGER_POSE[0]):
		return _fail("%s or %s is missing: run pnpm godot:assets" % [LeadAnim.LEAD_GLB, FINGER_POSE[0]])
	var model: Node = (load(LeadAnim.LEAD_GLB) as PackedScene).instantiate()
	var sk := model.get_node_or_null("%GeneralSkeleton") as Skeleton3D
	if sk == null:
		model.free()
		return _fail("%s has no %%GeneralSkeleton: run pnpm godot:assets" % LeadAnim.LEAD_GLB)
	var lp := LeadPose.new()
	lp.setup(sk, null, PackedInt32Array())
	var n := sk.get_bone_count()
	var hips := sk.find_bone("Hips")
	var hips_k: float = lp._hips_k
	# the hand: the pack's Idle, first frame, for every finger bone
	var fingers := {}
	var pack: Node = (load(FINGER_POSE[0]) as PackedScene).instantiate()
	var ap := pack.find_child("AnimationPlayer", true, false) as AnimationPlayer
	var idle: Animation = ap.get_animation(FINGER_POSE[1]) if ap != null and ap.has_animation(FINGER_POSE[1]) else null
	pack.free()
	if idle == null:
		model.free()
		lp.free()
		return _fail("%s has no %s clip for the fingers" % FINGER_POSE)
	for i in n:
		if lp._region[i] == LeadPose.REGION_FINGERS_L or lp._region[i] == LeadPose.REGION_FINGERS_R:
			var t := idle.find_track(NodePath("%GeneralSkeleton:" + sk.get_bone_name(i)), Animation.TYPE_ROTATION_3D)
			if t >= 0:
				fingers[i] = idle.rotation_track_interpolate(t, 0.0)
	# the bones a clip drives, parents first (the skeleton's order is)
	var driven := PackedInt32Array()
	for i in n:
		if (lp._old[i] >= 0 and lp._old[i] < CharData.NB) or fingers.has(i):
			driven.append(i)
	var rest_g: Array[Quaternion] = []
	rest_g.resize(n)
	for i in n:
		rest_g[i] = sk.get_bone_global_rest(i).basis.get_rotation_quaternion()
	var lib := AnimationLibrary.new()
	var meta := {}
	var names: Array = CharData.clips.keys()
	names.sort()
	var d: Array[Quaternion] = []
	d.resize(CharData.NB)
	var g: Array[Quaternion] = []
	g.resize(n)
	for name: String in names:
		var c: CharData.Clip = CharData.clips[name]
		var fps := CharData.clip_fps(c)
		var a := Animation.new()
		a.length = (c.n if c.loop else c.n - 1) / fps
		a.loop_mode = Animation.LOOP_LINEAR if c.loop else Animation.LOOP_NONE
		var tracks := {}
		for i in driven:
			var t := a.add_track(Animation.TYPE_ROTATION_3D)
			a.track_set_path(t, NodePath("%GeneralSkeleton:" + sk.get_bone_name(i)))
			tracks[i] = t
		var tp := a.add_track(Animation.TYPE_POSITION_3D)
		a.track_set_path(tp, NodePath("%GeneralSkeleton:Hips"))
		var last := {}
		for f in c.n:
			for o in CharData.NB:
				var k := (f * CharData.NB + o) * 4
				var q := Quaternion(c.q[k], c.q[k + 1], c.q[k + 2], c.q[k + 3])
				var p := CharData.bone_parent[o]
				d[o] = q if p < 0 else d[p] * q
			for i in n:
				var pi := lp._parent[i]
				var qp := Quaternion.IDENTITY if pi < 0 else g[pi]
				var local: Quaternion
				if fingers.has(i):
					local = fingers[i]
				elif lp._old[i] >= 0 and lp._old[i] < CharData.NB:
					local = (qp.inverse() * (d[lp._old[i]] * lp._c[i])).normalized()
				else:
					local = sk.get_bone_rest(i).basis.get_rotation_quaternion()
				if tracks.has(i):
					if last.has(i) and (last[i] as Quaternion).dot(local) < 0.0:   # (keys on one side: no long way round)
						local = -local
					last[i] = local
					a.rotation_track_insert_key(tracks[i], f / fps, local)
				g[i] = qp * local
			var hp := Vector3(c.p[f * 3], c.p[f * 3 + 1], c.p[f * 3 + 2]) * hips_k - lp._root_rest
			a.position_track_insert_key(tp, f / fps, hp)
		lib.add_animation(name, a)
		var m := {"kind": c.kind, "frames": c.n, "fps": fps, "length": a.length, "loop": c.loop, "contacts": c.c,
			"speed": c.speed * hips_k, "stride": c.stride * hips_k, "r_strike": c.r_strike}
		if c.has_root:
			var rz := PackedFloat32Array()
			for f in c.n:
				rz.append(c.root[f * 3 + 1] * hips_k)
			var sc := PackedFloat32Array()
			for x in c.speed_curve:
				sc.append(x * hips_k)
			m["root_z"] = rz
			m["speed_curve"] = sc
			m["phase"] = c.phase
			m["turn"] = c.turn
		if c.kind == "jump":
			m["take"] = c.take
			m["land"] = c.land
			var tk := PackedFloat32Array()
			for x in c.tuck:
				tk.append(x * hips_k)
			m["tuck"] = tk
		meta[name] = m
	lib.set_meta("clips", meta)
	lib.set_meta("hips_k", hips_k)
	lib.set_meta("source", "%s (%s), baked by tools/lead_mocap_bake.gd" % [SRC, CharData.index.get("mocap", "")])
	model.free()
	lp.free()
	var err := ResourceSaver.save(lib, OUT)
	if err != OK:
		return _fail("could not write %s (error %d)" % [OUT, err])
	print("lead_mocap_bake: %d clips -> %s (hips x %.4f)" % [names.size(), OUT, hips_k])
	for name: String in names:
		var m: Dictionary = meta[name]
		print("  %-11s %-5s %4d frames  %.3f s%s" % [name, m.kind, m.frames, m.length, ("  %.3f m/s, stride %.3f m" % [m.speed, m.stride]) if m.kind == "loop" else ""])
	return 0
