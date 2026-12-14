extends SceneTree
## Two checks of the CMU clips the lead plays.
##   arms   are his arms held out from his sides by the retarget? For the mocap idle and walk, the upper arm's angle out
##          from the torso (abduction: in the torso's frontal plane, 0 = hanging along it, 90 = straight out to the side)
##          on the source skeleton (the capture's own rig, CharData / CharRig, from mocap.json) and on the lead's (the
##          baked clips played by LeadAnim in the game's tree), sampled over the clip; per side, mean and range.
##   style  the loops come from different people (CMU subjects 35, 39, 9 and 127): per loop on the source rig, the
##          trunk's lean forward (deg, mean), the arms' swing (upper arm's fore-aft arc, deg), the hips' rise and fall
##          (cm) and the cadence (steps/min), so a change of style between neighbouring loops in the blend shows as a jump
##          in these numbers rather than only by eye.
##
##   perl -e 'alarm shift; exec @ARGV' 120 godot --headless --path godot --script res://tools/lead_style_measure.gd

const SAMPLES := 40

func _initialize() -> void:
	await process_frame
	CharData.ensure()
	var ch := GameCharacter.new("player", 1)
	ch.auto_update = false
	root.add_child(ch)
	await process_frame
	for clip in ["idle", "walk"]:
		var c: CharData.Clip = CharData.clips[clip]
		var src := [[], []]
		var rig := CharRig.new()
		var pose := CharData.Pose.new()
		for k in SAMPLES:
			CharData.sample(c, float(k) / SAMPLES * (c.n - 1), pose)
			for b in CharData.NB:
				rig.q[b] = Quaternion(pose.q[b * 4], pose.q[b * 4 + 1], pose.q[b * 4 + 2], pose.q[b * 4 + 3])
			for side in 2:
				src[side].append(_abduction(func(b: int) -> Vector3: rig.fk(b); return rig.fp,
					CharData.HIPS, CharData.NECK, CharData.UPPERARM_R if side else CharData.UPPERARM_L,
					CharData.FOREARM_R if side else CharData.FOREARM_L, side))
		# the lead: the game's tree in the idle, or walking at the walk's own speed
		var lead := [[], []]
		var v := 0.0 if clip == "idle" else float(ch._lead._clip(clip).speed)
		var sk := ch.skeleton
		var dur: float = c.dur
		var steps := int(dur * 60.0)
		for i in 120 + steps:
			ch.set_motion({"speed": v, "strafe": 0.0, "aiming": false, "pitch": 0.0})
			ch.update(1.0 / 60.0)
			if i >= 120 and (i - 120) % maxi(1, steps / SAMPLES) == 0:
				for side in 2:
					var s := "Right" if side else "Left"
					lead[side].append(_abduction(func(b: int) -> Vector3: return sk.get_bone_global_pose(b).origin,
						sk.find_bone("Hips"), sk.find_bone("Neck"), sk.find_bone(s + "UpperArm"), sk.find_bone(s + "LowerArm"), side))
		for side in 2:
			print("[arms] %-5s %-5s source %s | lead %s" % [clip, "right" if side else "left", _stats(src[side]), _stats(lead[side])])
	for clip in LeadAnim.LOOPS:
		var c: CharData.Clip = CharData.clips[clip]
		var rig := CharRig.new()
		var pose := CharData.Pose.new()
		var lean := 0.0
		var swing := Vector2(INF, -INF)
		var hy := Vector2(INF, -INF)
		for k in c.n:
			CharData.sample(c, float(k), pose)
			for b in CharData.NB:
				rig.q[b] = Quaternion(pose.q[b * 4], pose.q[b * 4 + 1], pose.q[b * 4 + 2], pose.q[b * 4 + 3])
			rig.pos[0] = Vector3(pose.p[0], pose.p[1], pose.p[2])
			rig.fk(CharData.NECK)
			var neck := rig.fp
			rig.fk(CharData.HIPS)
			var hips := rig.fp
			lean += rad_to_deg(atan2(neck.z - hips.z, neck.y - hips.y)) / c.n
			hy = Vector2(minf(hy.x, hips.y), maxf(hy.y, hips.y))
			rig.fk(CharData.UPPERARM_L)
			var sh := rig.fp
			rig.fk(CharData.FOREARM_L)
			var a := rad_to_deg(atan2(rig.fp.z - sh.z, sh.y - rig.fp.y))
			swing = Vector2(minf(swing.x, a), maxf(swing.y, a))
		var spm := 2.0 * 60.0 / c.dur   # (a loop is one cycle: two steps)
		print("[style] %-9s %.2f m/s  trunk lean %4.1f deg  arm swing %4.1f deg  hips rise %4.1f cm  %5.1f steps/min" % [
			clip, float(ch._lead._clip(clip).speed), lean, swing.y - swing.x, (hy.y - hy.x) * 100.0, spm])
	quit()

## degrees out from the torso, in its frontal plane (positive: away from the body's midline)
static func _abduction(at: Callable, hips: int, neck: int, upper: int, lower: int, side: int) -> float:
	var up: Vector3 = (at.call(neck) - at.call(hips)).normalized()
	var across: Vector3 = (at.call(upper) - at.call(neck))
	across = (across - up * across.dot(up)).normalized()   # from the midline out to this shoulder
	var arm: Vector3 = (at.call(lower) - at.call(upper)).normalized()
	return rad_to_deg(atan2(arm.dot(across), -arm.dot(up)))

static func _stats(a: Array) -> String:
	var lo := INF
	var hi := -INF
	var sum := 0.0
	for x: float in a:
		lo = minf(lo, x)
		hi = maxf(hi, x)
		sum += x
	return "mean %5.1f deg (%5.1f..%5.1f)" % [sum / a.size(), lo, hi]
