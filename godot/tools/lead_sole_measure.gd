extends SceneTree
## Where lead.glb's soles are, for LeadAnim's sole points (SOLE) and its lift (LIFT). The lead stands in the Idle (his feet
## flat), every skinned vertex whose heaviest bone is a foot or a toe bone is put where the skeleton has it (bone pose x
## bind pose, by weight), and per foot three underside points are picked, over the sole's length (the vertices within
## SOLE_BAND of the lowest): the lowest vertex in its rearmost HEEL_SPAN (the heel), the lowest within BALL_SPAN of the ball joint along the foot (the ball), the lowest in the
## foremost TIP_SPAN (the toe). Printed: each point in its bone's frame (the heel in the foot's, the ball and the toe in
## the toes'), as LeadAnim.SOLE takes them, and how far the lowest of them is below the ground in the Idle without lift.
## No mesh names are used: every MeshInstance3D under the model counts.
##
##   perl -e 'alarm shift; exec @ARGV' 120 godot --headless --path godot --script res://tools/lead_sole_measure.gd

const HEEL_SPAN := 0.04
const BALL_SPAN := 0.015
const TIP_SPAN := 0.03
const SOLE_BAND := 0.025

func _initialize() -> void:
	await process_frame
	var ch := GameCharacter.new("player", 1)
	ch.auto_update = false
	root.add_child(ch)
	await process_frame
	var L: LeadAnim = ch._lead
	L.feet.enabled = false
	L.root.position.y = 0.0
	for i in 60:
		ch.set_motion({"speed": 0.0, "strafe": 0.0, "aiming": false, "pitch": 0.0})
		ch.update(1.0 / 60.0)
		await process_frame
	var sk := L.skeleton
	var m := sk.global_transform
	var foot := {}
	for side in 2:
		var s := "Right" if side else "Left"
		foot[sk.find_bone(s + "Foot")] = side
		foot[sk.find_bone(s + "Toes")] = side
	var pts: Array = [[], []]   # [world position, heaviest bone]
	for mi: MeshInstance3D in L.root.find_children("*", "MeshInstance3D", true, false):
		if mi.skin == null:
			continue
		var bone: Array[int] = []
		var bx: Array[Transform3D] = []
		for i in mi.skin.get_bind_count():
			var b := mi.skin.get_bind_bone(i)
			if b < 0:
				b = sk.find_bone(mi.skin.get_bind_name(i))
			bone.append(b)
			bx.append(m * sk.get_bone_global_pose(b) * mi.skin.get_bind_pose(i))
		for s in mi.mesh.get_surface_count():
			var arr := mi.mesh.surface_get_arrays(s)
			var V: PackedVector3Array = arr[Mesh.ARRAY_VERTEX]
			var B: PackedInt32Array = arr[Mesh.ARRAY_BONES]
			var W: PackedFloat32Array = arr[Mesh.ARRAY_WEIGHTS]
			var k := B.size() / V.size()
			for i in V.size():
				var top := 0
				for j in k:
					if W[i * k + j] > W[i * k + top]:
						top = j
				var side: Variant = foot.get(bone[B[i * k + top]])
				if side == null:
					continue
				var p := Vector3.ZERO
				for j in k:
					p += (bx[B[i * k + j]] * V[i]) * W[i * k + j]
				(pts[side] as Array).append(p)
	var lowest := INF
	for side in 2:
		var s := "Right" if side else "Left"
		var fb := sk.find_bone(s + "Foot")
		var tb := sk.find_bone(s + "Toes")
		var ft := m * sk.get_bone_global_pose(fb)
		var tt := m * sk.get_bone_global_pose(tb)
		var fwd := Vector3(tt.origin.x - ft.origin.x, 0.0, tt.origin.z - ft.origin.z).normalized()
		var along := func(p: Vector3) -> float: return (p - tt.origin).dot(fwd)
		# the sole's extent along the foot: the vertices within SOLE_BAND of its lowest (not a trouser hem over the heel)
		var ymin := INF
		for p: Vector3 in pts[side]:
			ymin = minf(ymin, p.y)
		var lo := INF
		var hi := -INF
		for p: Vector3 in pts[side]:
			if p.y < ymin + SOLE_BAND:
				lo = minf(lo, along.call(p))
				hi = maxf(hi, along.call(p))
		var pick := func(a: float, b: float) -> Vector3:
			var best := Vector3(0, INF, 0)
			for p: Vector3 in pts[side]:
				var u: float = along.call(p)
				if u >= a and u <= b and p.y < best.y:
					best = p
			return best
		var heel: Vector3 = pick.call(lo, lo + HEEL_SPAN)
		var ball: Vector3 = pick.call(-BALL_SPAN, BALL_SPAN)
		var tip: Vector3 = pick.call(hi - TIP_SPAN, hi)
		lowest = minf(lowest, minf(heel.y, minf(ball.y, tip.y)))
		print("[soles] %s: %d vertices; in the Idle heel %.4f, ball %.4f, toe %.4f m above the ground" % [s, (pts[side] as Array).size(), heel.y, ball.y, tip.y])
		print("[soles]   SOLE[%d] = [Vector3%s, Vector3%s, Vector3%s]   # heel in the foot's frame, ball and toe in the toes'" % [side,
			_v(ft.affine_inverse() * heel), _v(tt.affine_inverse() * ball), _v(tt.affine_inverse() * tip)])
	print("[soles] lowest sole point in the Idle %.4f m: LIFT %.4f" % [lowest, -lowest])
	quit()

static func _v(p: Vector3) -> String:
	return "(%.4f, %.4f, %.4f)" % [p.x, p.y, p.z]
