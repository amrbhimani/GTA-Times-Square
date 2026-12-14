extends SceneTree
## Foot slide of the lead in the moments that cross-fade or turn rather than walk a steady loop: stopping from each pace,
## starting from a stand, turning on the spot. Speed comes from Locomotion.steer as in the game (60 Hz, headless).
## Per frame and foot, the sole point that was lowest the frame before is followed over the ground while the sole is
## within CONTACT of the lowest it gets in that scenario; per scenario the slide per contact (cm, mean and max) and in all.
## --nolock measures with LeadAnim's foot locking off (the before).
##
##   perl -e 'alarm shift; exec @ARGV' 300 godot --headless --path godot --script res://tools/lead_lock_measure.gd [-- --nolock]

const DT := 1.0 / 60.0
const CONTACT := 0.01   # m

var ch: GameCharacter

func _initialize() -> void:
	await process_frame
	ch = GameCharacter.new("player", 1)
	ch.auto_update = false
	root.add_child(ch)
	await process_frame
	if OS.get_cmdline_user_args().has("--nolock"):
		ch._lead.feet.enabled = false
	# [name, pace before (m/s), seconds before, pace after, seconds after (measured), heading change (rad), heading rate (rad/s, 0: at once), aiming]
	var cases := [
		["stop_walk", Locomotion.PACE_WALK, 2.5, 0.0, 1.5, 0.0, 0.0, false],
		["stop_jog", Locomotion.PACE_JOG, 2.5, 0.0, 1.5, 0.0, 0.0, false],
		["stop_sprint", Locomotion.PACE_SPRINT, 3.0, 0.0, 2.0, 0.0, 0.0, false],
		["start_walk", 0.0, 1.0, Locomotion.PACE_WALK, 1.0, 0.0, 0.0, false],
		["turn_90", 0.0, 1.0, 0.0, 1.5, PI / 2.0, 0.0, false],
		["turn_180", 0.0, 1.0, 0.0, 1.5, PI, 0.0, false],
		["turn_aim", 0.0, 1.0, 0.0, 2.0, 3.0, 1.5, true],
	]
	for c: Array in cases:
		await _case(c)
	quit()

func _case(c: Array) -> void:
	var foot := Locomotion.Foot.new()
	ch.position = Vector3.ZERO
	ch.heading = 0.0
	ch.snap_yaw()
	foot.move_heading = 0.0
	var rows: Array = []   # [side, y, slip]
	var prev: Array = [[], []]
	var low: Array[int] = [0, 0]
	var n0 := int(float(c[2]) / DT)
	var n := n0 + int(float(c[4]) / DT)
	var h0 := 0.0
	for i in n:
		var after := i >= n0
		var pace: float = c[3] if after else c[1]
		if after and float(c[5]) != 0.0:
			var want: float = c[5] if float(c[6]) == 0.0 else minf(float(c[5]), float(c[6]) * (i - n0) * DT)
			ch.heading = h0 + want
		Locomotion.steer(foot, NAN if pace <= 0.0 else ch.heading, pace, false, DT)
		if pace > 0.0:
			foot.move_heading = ch.heading
		ch.position += Vector3(sin(foot.move_heading), 0.0, cos(foot.move_heading)) * foot.speed * DT
		var rel := CharMath.wrap_pi(ch.heading - foot.move_heading)
		ch.set_motion({"speed": foot.speed * cos(rel), "strafe": foot.speed * sin(rel), "aiming": bool(c[7]), "pitch": 0.0})
		ch.update(DT)
		await process_frame
		for side in 2:
			var pts: Array[Vector3] = ch.sole_points(side)
			if after and not (prev[side] as Array).is_empty():
				var d: Vector3 = pts[low[side]] - (prev[side] as Array)[low[side]]
				var k := 0
				for j in pts.size():
					if pts[j].y < pts[k].y:
						k = j
				rows.append([side, pts[k].y - ch.position.y, Vector2(d.x, d.z).length()])
			var lo := 0
			for j in pts.size():
				if pts[j].y < pts[lo].y:
					lo = j
			low[side] = lo
			prev[side] = pts
	var slides: Array[float] = []
	for side in 2:
		var ymin := INF
		for r: Array in rows:
			if r[0] == side:
				ymin = minf(ymin, r[1])
		var run := -1.0
		for r: Array in rows + [[side, INF, 0.0]]:
			if r[0] != side:
				continue
			if r[1] < ymin + CONTACT:
				run = maxf(run, 0.0) + float(r[2])
			elif run >= 0.0:
				slides.append(run)
				run = -1.0
	var total := 0.0
	var top := 0.0
	for s in slides:
		total += s
		top = maxf(top, s)
	print("[lock] %-11s %2d contacts, slide mean %5.1f cm, max %5.1f cm, total %5.1f cm" % [c[0], slides.size(), 100.0 * total / maxf(1, slides.size()), 100.0 * top, 100.0 * total])
