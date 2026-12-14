extends SceneTree
## Record two short gameplay takes, through the normal player input and chase camera.
## godot --path godot --fixed-fps 30 --script res://tools/motion_review.gd -- --sync --graphics ultra
## ffmpeg -framerate 30 -i godot/shots/motion/frame_%04d.jpg -c:v libx264 -crf 16 -pix_fmt yuv420p review.mp4

const SIZE := Vector2i(1440, 810)
const DIR := "res://shots/motion"
var game: Main
var frame := 0

func _initialize() -> void:
	game = (load("res://scenes/main.tscn") as PackedScene).instantiate()
	root.add_child(game)
	root.size = SIZE
	DisplayServer.window_set_size(SIZE)
	_record.call_deferred()

func _record() -> void:
	DirAccess.make_dir_recursive_absolute(ProjectSettings.globalize_path(DIR))
	await process_frame
	var player := game.player
	var input := player.input
	# Use the existing foot and chase test locations. Leave the crowd and traffic active.
	player.pitch = -0.10
	player.spawn_at(0, -40, PI)
	input.tap("slot_1")
	for i in 35:
		await process_frame
	for i in 135:
		if i == 6:
			input.hold("move_forward")
		if i == 51:
			input.hold("sprint")
		if i == 91:
			input.hold("move_right")
		if i == 105:
			input.clear()
		await _write_frame()
	print("[motion] foot end ", player.pos)
	var car := Vehicle.create(game.sys, "taxi", -6, 45, PI, 0, true)
	game.add_child(car)
	game.session.set_rain(true)
	player.enter_vehicle(car)
	player.snap_camera()
	for i in 20:
		await process_frame
	for i in 150:
		if i == 5:
			input.hold("throttle")
		if i == 101:
			input.release("throttle")
			input.hold("brake")
		await _write_frame()
	print("[motion] car end ", car.pos, " frames ", frame)
	quit()

func _write_frame() -> void:
	await process_frame
	await RenderingServer.frame_post_draw
	var path := DIR + "/frame_%04d.jpg" % frame
	var err := root.get_texture().get_image().save_jpg(path, 0.96)
	if err != OK:
		push_error("Cannot write %s (%s)" % [path, error_string(err)])
		quit(1)
	frame += 1
