extends SceneTree
## CPU cost of one GameCharacter.update() (animation, pose, skeleton) for the lead, a police officer and a pedestrian, over a
## fixed script of motions at 60 Hz: standing, walking, jogging, sprinting, aiming a pistol while strafing, punching.
## Headless, so it measures the script and the skeleton work, not skinning or drawing.
##
##   perl -e 'alarm shift; exec @ARGV' 180 godot --headless --path godot --script res://tools/lead_anim_bench.gd

const DT := 1.0 / 60.0
const STEPS := [
	# [seconds, speed, strafe, aiming, weapon, play]
	[2.0, 0.0, 0.0, false, "fists", ""],
	[2.0, Locomotion.PACE_WALK, 0.0, false, "fists", ""],
	[2.0, Locomotion.PACE_JOG, 0.0, false, "fists", ""],
	[2.0, Locomotion.PACE_SPRINT, 0.0, false, "fists", ""],
	[2.0, 0.0, Locomotion.PACE_AIM, true, "pistol", ""],
	[2.0, 0.0, 0.0, false, "fists", "punch"],
]

func _initialize() -> void:
	await process_frame
	for kind: String in ["player", "cop", "ped"]:
		var ch := GameCharacter.new(kind, 1)
		ch.auto_update = false
		root.add_child(ch)
		await process_frame
		var us: Array[float] = []
		for st: Array in STEPS:
			ch.set_weapon(String(st[4]))
			var n := int(float(st[0]) / DT)
			for i in n:
				if String(st[5]) != "" and i % 38 == 0:
					ch.play(String(st[5]))
				ch.set_motion({"speed": st[1], "strafe": st[2], "aiming": st[3], "pitch": 0.0})
				ch.position += Vector3(float(st[2]), 0.0, float(st[1])).rotated(Vector3.UP, ch.body_yaw) * DT
				var t0 := Time.get_ticks_usec()
				ch.update(DT)
				if ch.skeleton != null:
					# the skeleton's update now, not at the end of the frame: its modifiers (LeadPose, LeadFeet and the leg IK)
					# are part of the cost
					ch.skeleton.notification(Skeleton3D.NOTIFICATION_UPDATE_SKELETON)
				us.append(float(Time.get_ticks_usec() - t0))
		us.sort()
		var mean := 0.0
		for u in us:
			mean += u
		mean /= us.size()
		print("[bench] %-6s update: mean %.0f us, median %.0f us, 95th %.0f us, max %.0f us (%d frames)" % [kind, mean, us[us.size() / 2], us[int(us.size() * 0.95)], us[us.size() - 1], us.size()])
		ch.queue_free()
	quit()
