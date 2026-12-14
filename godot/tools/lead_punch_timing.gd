extends SceneTree
## When the lead's fist lands, against weapons.gd's fists hit_at: he throws two punches (the first a jab with the left,
## the second a cross with the right, as Player alternates them) standing still, at 120 Hz, and the striking hand's
## forward reach (along his facing, from his root) is traced; the time of its furthest reach after play("punch") is printed.
##
##   perl -e 'alarm shift; exec @ARGV' 120 godot --headless --path godot --script res://tools/lead_punch_timing.gd

const DT := 1.0 / 120.0

func _initialize() -> void:
	await process_frame
	var ch := GameCharacter.new("player", 1)
	ch.auto_update = false
	root.add_child(ch)
	await process_frame
	ch.set_weapon("fists")
	var hand := {1: ch._lead.grip(CharData.HAND_L), 0: ch._lead.grip(CharData.HAND_R)}
	for i in 60:
		ch.set_motion({"speed": 0.0, "strafe": 0.0, "aiming": false, "pitch": 0.0})
		ch.update(DT)
		await process_frame
	for k in 2:
		ch.play("punch")
		var side := int(ch.anim.punch_side)
		var best := -INF
		var best_t := 0.0
		for i in int(0.9 / DT):
			ch.set_motion({"speed": 0.0, "strafe": 0.0, "aiming": false, "pitch": 0.0})
			ch.update(DT)
			await process_frame
			var reach := ((hand[side] as Node3D).global_position - ch.global_position).dot(ch.global_basis.z)
			if reach > best:
				best = reach
				best_t = (i + 1) * DT
		print("[punch] %s: furthest reach %.3f m at %.3f s after the press (fists hit_at %.2f s)" % ["jab (left)" if side == 1 else "cross (right)", best, best_t, LeadAnim._hit_at()])
	quit()
