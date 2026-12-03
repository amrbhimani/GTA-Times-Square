class_name WeaponWheel
extends Control
## Port of src/game/wheel.js, in the Times Square look (round plates, green rim on the picked one, no slot numbers).
## Hold Q (action "wheel"): the world slows to a fifth of its speed (Engine.time_scale, G.timeScale in the JS), the picture
## dims, eight plates come up round the middle of the screen, the mouse picks one by direction (the right stick points at one),
## letting go of Q equips it. 1..8 pick directly, the mouse wheel steps, the D-pad / mouse wheel cycle weapons when it is closed.
## On foot only. While it is open Weapons.blocked is true (no attacks) and the player's look is off.
##
## Add it under the HUD (full rectangle) and call setup(player, weapons). `open`, `sel` are readable; `point(dx, dy)` feeds a
## virtual mouse movement (the bot uses it).

signal opened
signal closed(slot: int)
signal tick

const N := 8
const STEP := TAU / N
const R0 := 164.0
const R1 := 268.0
const GAP := 0.034
const ICON_R := 214.0
const ICON_W := 136.0
const DEAD := 34.0
const MAXV := 130.0
const SLOW := 0.2
const RING_UNITS := 600.0
const RING_EM := 65.0

var player: Player
var weapons: Weapons
var is_open: bool = false
var sel: int = 0
var vx: float = 0.0
var vy: float = 0.0
## false while a DOWN / BOOKED sequence owns the clock
var time_scale_enabled: bool = true
var font: SystemFont
var _alpha: float = 0.0
var _pop: float = 0.0
var _shown_sel: int = -1

func _init() -> void:
	name = "WeaponWheel"
	set_anchors_preset(Control.PRESET_FULL_RECT)
	mouse_filter = Control.MOUSE_FILTER_IGNORE
	process_mode = Node.PROCESS_MODE_PAUSABLE

func setup(p_player: Player, p_weapons: Weapons) -> void:
	player = p_player
	weapons = p_weapons
	font = SystemFont.new()
	font.font_names = PackedStringArray(["Arial Narrow", "Avenir Next Condensed", "Helvetica Neue", "Arial"])
	font.font_weight = 700

func _exit_tree() -> void:
	if Engine.time_scale != 1.0:
		Engine.time_scale = 1.0

## which plate a mouse direction points at (0 = straight up, clockwise)
static func slot_for(dx: float, dy: float) -> int:
	return ((roundi(atan2(dx, -dy) / STEP) % N) + N) % N

func point(dx: float, dy: float) -> void:
	if is_open:
		vx += dx
		vy += dy

func _input(event: InputEvent) -> void:
	if player == null:
		return
	if event is InputEventMouseMotion and is_open and Input.mouse_mode == Input.MOUSE_MODE_CAPTURED:
		point((event as InputEventMouseMotion).relative.x, (event as InputEventMouseMotion).relative.y)
	elif event.is_action_pressed("cycle_next") or event.is_action_pressed("cycle_prev"):
		var step := 1 if event.is_action_pressed("cycle_next") else -1
		if is_open:
			sel = (sel + step + N) % N
			vx = 0.0
			vy = 0.0
			tick.emit()
		elif _can_use():
			weapons.cycle(step)

func _can_use() -> bool:
	return player.mode == "foot" and player.alive and player.enabled and player.xfer.is_empty() and weapons._is_live()

func _process(dt: float) -> void:
	if player == null:
		return
	# the frame's delta is scaled by Engine.time_scale; undo it to get real seconds (also right with --fixed-fps)
	var real_dt := minf(dt / maxf(Engine.time_scale, 0.001), 0.1)
	var can := _can_use()
	var want := can and player.input.down("wheel")
	if want and not is_open:
		is_open = true
		sel = weapons.list.find(weapons.cur)
		vx = 0.0
		vy = 0.0
		weapons.blocked = true
		weapons._set_scoped(false)
		player.input.look_enabled = false
		_pop = 0.0
		opened.emit()
	elif not want and is_open:
		is_open = false
		weapons.blocked = false
		player.input.look_enabled = true
		if can:
			weapons.equip(weapons.list[sel].id)
		closed.emit(sel + 1)
	if is_open:
		var pad := Input.get_vector("look_left", "look_right", "look_up", "look_down", 0.0)
		if pad.length() > 0.5:
			vx = pad.x / pad.length() * MAXV
			vy = pad.y / pad.length() * MAXV
		var ln := Vector2(vx, vy).length()
		if ln > MAXV:
			vx *= MAXV / ln
			vy *= MAXV / ln
			ln = MAXV
		var before := sel
		if ln > DEAD:
			sel = slot_for(vx, vy)
		for k in N:
			if player.input.pressed("slot_%d" % (k + 1)):
				sel = k
				vx = 0.0
				vy = 0.0
		if sel != before:
			tick.emit()
	# the world runs at a fifth of its speed while the wheel is up
	if time_scale_enabled:
		var target := SLOW if is_open else 1.0
		var ts := Engine.time_scale
		Engine.time_scale = target if absf(ts - target) < 0.02 else ts + (target - ts) * (1.0 - exp(-real_dt * 22.0))
	_alpha = move_toward(_alpha, 1.0 if is_open else 0.0, real_dt / 0.14)
	_pop = move_toward(_pop, 1.0, real_dt / 0.24)
	visible = _alpha > 0.001
	if visible:
		queue_redraw()

func _pt(r: float, a: float) -> Vector2:
	return Vector2(sin(a) * r, -cos(a) * r)

func _plate(r0: float, r1: float, a0: float, a1: float, k: float) -> PackedVector2Array:
	var pts := PackedVector2Array()
	var n := 14
	for i in n + 1:
		pts.append(_pt(r1, lerpf(a0, a1, float(i) / n)) * k)
	for i in n + 1:
		pts.append(_pt(r0, lerpf(a1, a0, float(i) / n)) * k)
	return pts

func _draw() -> void:
	if weapons == null:
		return
	var W := size.x
	var H := size.y
	var u := maxf(H / 100.0, 3.0)
	var a := _alpha
	var k := RING_EM * u / RING_UNITS * lerpf(0.9, 1.0, 1.0 - pow(1.0 - _pop, 3.0))
	draw_rect(Rect2(0, 0, W, H), Color(0.02, 0.025, 0.03, 0.5 * a))   # (the JS dims to half and blurs; Godot draws a dark veil)
	draw_set_transform(Vector2(W, H) * 0.5, 0.0, Vector2.ONE)
	var list := weapons.list
	for i in N:
		var on := i == sel
		var ang := i * STEP
		var a0 := ang - STEP * 0.5 + GAP
		var a1 := ang + STEP * 0.5 - GAP
		var poly := _plate(R0, R1, a0, a1, k)
		var fill := Color(0.392, 0.482, 0.376, 0.62) if on else Color(0.141, 0.161, 0.169, 0.69)
		fill.a *= a
		draw_colored_polygon(poly, fill)
		var edge := poly.duplicate()
		edge.append(poly[0])
		draw_polyline(edge, Color(0.894, 0.933, 0.878, a) if on else Color(0.855, 0.875, 0.855, 0.58 * a), maxf(1.0, 1.2 * k * 1.4), true)
		if on:
			var rim := PackedVector2Array()
			for j in 15:
				rim.append(_pt(R1 + 2.0, lerpf(a0, a1, float(j) / 14.0)) * k)
			draw_polyline(rim, Color(0.588, 0.831, 0.518, a), 6.0 * k, true)
		var iw := (ICON_W - 22.0 * pow(absf(sin(ang)), 4.0)) * k
		var ic := _pt(ICON_R - 10.0 * absf(sin(ang)), ang) * k
		var col := Color(0.957, 0.945, 0.918, (0.96 if on else 0.72) * a)
		WeaponIcons.draw(self, list[i].id, Rect2(ic - Vector2(iw, iw * 0.5) * 0.5, Vector2(iw, iw * 0.5)), col)
		# the rounds loaded, in the inner corner
		var cnt: String = weapons.ammo_text(list[i])[0]
		if cnt != "":
			var m := (_pt(R0 + 15.0, ang) + Vector2(cos(ang), sin(ang)) * 40.0) * k
			var fs := roundi(15.0 * k)
			var w := font.get_string_size(cnt, HORIZONTAL_ALIGNMENT_LEFT, -1, fs).x
			draw_string(font, m + Vector2(-w * 0.5, fs * 0.36), cnt, HORIZONTAL_ALIGNMENT_LEFT, -1, fs, Color(0.957, 0.945, 0.918, (1.0 if on else 0.74) * a))
	# the name and the ammunition in the middle
	var w2: Dictionary = list[sel]
	var nfs := roundi(26.0 * k)
	var nw := font.get_string_size(w2.name, HORIZONTAL_ALIGNMENT_LEFT, -1, nfs).x
	_stroked(w2.name, Vector2(-nw * 0.5, -14.0 * k + nfs * 0.34), nfs, Color(0.957, 0.945, 0.918, a), a)
	var txt := ""
	var am := weapons.ammo_text(w2)
	if w2.kind == "gun":
		txt = "%s  %s" % [am[0], am[1]]
	elif w2.kind == "thrown":
		txt = "× %s" % weapons.inv.grenade.mag
	else:
		txt = "—"
	var afs := roundi(19.0 * k)
	var aw := font.get_string_size(txt, HORIZONTAL_ALIGNMENT_LEFT, -1, afs).x
	_stroked(txt, Vector2(-aw * 0.5, 22.0 * k + afs * 0.34), afs, Color(0.957, 0.945, 0.918, a), a)
	# the pointer: a small triangle on the inner rim toward the mouse
	var pa := atan2(vx, -vy) if Vector2(vx, vy).length() > 4.0 else sel * STEP
	var tip := _pt(R0 - 30.0, pa) * k
	var dir := Vector2(sin(pa), -cos(pa))
	var side := Vector2(-dir.y, dir.x)
	draw_colored_polygon(PackedVector2Array([tip + dir * 9.0 * k, tip - dir * 6.0 * k + side * 8.0 * k, tip - dir * 6.0 * k - side * 8.0 * k]), Color(0.588, 0.831, 0.518, 0.8 * a))
	draw_set_transform(Vector2.ZERO, 0.0, Vector2.ONE)

func _stroked(s: String, at: Vector2, fs: int, col: Color, a: float) -> void:
	draw_string_outline(font, at, s, HORIZONTAL_ALIGNMENT_LEFT, -1, fs, 3, Color(0.067, 0.067, 0.067, 0.6 * a))
	draw_string(font, at, s, HORIZONTAL_ALIGNMENT_LEFT, -1, fs, col)
