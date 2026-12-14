extends SceneTree
## The lead's foot slide against ground speed, outside the game: he walks a straight line at each speed for SETTLE s and
## then RECORD s at 60 Hz. Per frame and foot it writes the height of the sole's lowest point and how far the sole point
## that was lowest the frame before moved over the ground (the same columns as main_bot.gd's feel probe). Steps and their
## slide are counted from the CSV by tools/feel_slide.py --sweep. --nolock turns LeadAnim's foot locking off (the clips'
## own matching of stride to speed, alone).
##
##   perl -e 'alarm shift; exec @ARGV' 300 godot --headless --path godot --script res://tools/lead_slide_sweep.gd -- --out=shots/lead_anim/sweep.csv [--nolock]
##   python3 godot/tools/feel_slide.py --sweep godot/shots/lead_anim/sweep.csv

const DT := 1.0 / 60.0
const SETTLE := 2.0
const RECORD := 4.0
const SPEEDS := [0.0, 0.6, 1.0, 1.3, 1.5, 2.2, 3.0, 3.45, 3.8, 4.2, 4.5, 5.4, 6.0, 7.0, 8.5]

func _initialize() -> void:
	var out := "shots/lead_anim/sweep.csv"
	for a in OS.get_cmdline_user_args():
		if a.begins_with("--out="):
			out = a.substr(6)
	await process_frame
	var ch := GameCharacter.new("player", 1)
	ch.auto_update = false
	root.add_child(ch)
	await process_frame
	if OS.get_cmdline_user_args().has("--nolock"):
		ch._lead.feet.enabled = false
	var f := FileAccess.open("res://" + out, FileAccess.WRITE)
	f.store_line("speed,t,side,y,dx,dz")
	for v: float in SPEEDS:
		ch.position = Vector3.ZERO
		var prev: Array = [[], []]
		var low: Array[int] = [0, 0]
		var n := int((SETTLE + RECORD) / DT)
		for i in n:
			ch.set_motion({"speed": v, "strafe": 0.0, "aiming": false, "pitch": 0.0})
			ch.position.z += v * DT
			ch.update(DT)
			await process_frame   # (the skeleton runs its modifiers, LeadPose among them, in its deferred update)
			for side in 2:
				var pts: Array[Vector3] = ch.sole_points(side)
				var k := 0
				for j in pts.size():
					if pts[j].y < pts[k].y:
						k = j
				if i * DT >= SETTLE and not (prev[side] as Array).is_empty():
					var d: Vector3 = pts[low[side]] - (prev[side] as Array)[low[side]]
					f.store_line("%.2f,%.4f,%d,%.4f,%.4f,%.4f" % [v, i * DT, side, pts[k].y - ch.position.y, d.x, d.z])
				low[side] = k
				prev[side] = pts
	f.close()
	print("[sweep] wrote ", out)
	quit()
