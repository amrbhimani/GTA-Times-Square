class_name PauseMenu
extends CanvasLayer
## Port of src/game/pause.js + pause-map.js in the Times Square layout: Esc stops the world (the scene tree is paused; this
## node keeps running), a dimmed picture, the title logo, three tabs (MAP, SETTINGS, CONTROLS) and a footer of key hints.
##
##   MAP        the city drawn from level.json (CityMap), the player arrow, street names, the district in script type,
##              zoom 1x (whole city) / 2x / 4x centred on the player (+ / - keys, buttons, mouse wheel) and drag to pan
##   SETTINGS   Time of day, Rain, Resolution scale, Mouse sensitivity, Volume, Frame counter: change with the arrows or
##              click; every change is reported through `setting_changed(key, value)` and kept in `settings`
##   CONTROLS   every binding of InputSetup.BINDINGS, grouped
## Keys: Esc / Start resumes; A D / LB RB switch tabs; up / down choose a setting; left / right change it; Enter selects (resume
## on the other tabs); Q quits to the title (quit_requested).
##
## Wiring: var pause := PauseMenu.new(); add_child(pause); pause.setup(player, level_dict, city_map_or_null); pause.open() on the
## "pause" action. Connect setting_changed -> TimeOfDay.set_preset (key "tod"), rain, 3D resolution (key "resolution_scale",
## RenderScale.user_scale: 100 % = the automatic pixel budget), Player.sens_scale (key "mouse_sens", also applied to player.sens_scale here), AudioServer master
## volume (key "volume", applied here to bus 0), the frame counter. Graphics (key "graphics": low / medium / high / ultra) is applied
## here (Graphics.apply).

signal setting_changed(key: String, value: Variant)
signal paused(on: bool)
signal resume_requested
signal quit_requested

const TABS := ["map", "settings", "controls"]
const INK := Color("#f4f1ea")
const GREEN := Color("#a4d883")
const GROUP_COLUMNS := [["On foot", "In a car", "Camera"], ["Weapons"], ["Time of day and display", "Game"]]

## what the pause menu changes (read these, or listen to setting_changed)
var settings: Dictionary = {"tod": "night", "rain": false, "graphics": Graphics.current, "resolution_scale": 1.0, "mouse_sens": 1.0, "volume": 1.0, "frame_counter": false, "frame_limit": Engine.max_fps}
var tod_names: Array = TodData.ORDER.duplicate()
var active: bool = false
var tab: String = "map"
var sel: int = 0
var zoom: float = 2.0
var pan: Vector2 = Vector2.ZERO
var player: Player
var level: Dictionary = {}
var map: CityMap
var map_tex_provider: Callable = Callable()

var root: Control
var font: SystemFont
var font_script: SystemFont
var logo: Texture2D
var _was_captured: bool = false
var _opened_frame: int = -10
var _hover: String = ""
var _drag: bool = false
var _rects: Dictionary = {}
var _fonts: Dictionary = {}
var _items: Array[Dictionary] = []

func _init() -> void:
	name = "PauseMenu"
	layer = 30
	process_mode = Node.PROCESS_MODE_ALWAYS

func _ready() -> void:
	font = SystemFont.new()
	font.font_names = PackedStringArray(["Helvetica Neue", "Arial", "Arial Narrow"])
	font.font_weight = 700
	font_script = SystemFont.new()
	font_script.font_names = PackedStringArray(["SignPainter", "Snell Roundhand", "Brush Script MT", "Georgia"])
	font_script.font_italic = true
	if ResourceLoader.exists("res://assets/ui/times-square-title.webp"):
		logo = load("res://assets/ui/times-square-title.webp")
	root = Control.new()
	root.name = "Root"
	root.set_anchors_preset(Control.PRESET_FULL_RECT)
	root.mouse_filter = Control.MOUSE_FILTER_STOP
	root.draw.connect(_paint)
	root.gui_input.connect(_gui_input_root)
	root.visible = false
	add_child(root)
	_build_items()

func setup(p_player: Player, p_level: Dictionary, p_map: CityMap = null) -> void:
	player = p_player
	level = p_level
	map = p_map
	if map == null and level.has("lots"):
		map = CityMap.new()
		map.build(self, level)
		var m := map
		if DisplayServer.get_name() != "headless":
			(func() -> void:
				await get_tree().process_frame
				await get_tree().process_frame
				await get_tree().process_frame
				if m.viewport == null:
					return
				var img := m.texture.get_image()
				img.generate_mipmaps()
				m.texture = ImageTexture.create_from_image(img)
				m.viewport.queue_free()
				m.viewport = null).call()

func _build_items() -> void:
	_items = [
		{"id": "resume", "label": "Resume"},
		{"id": "tod", "label": "Time of day"},
		{"id": "rain", "label": "Rain"},
		{"id": "graphics", "label": "Graphics"},
		{"id": "resolution_scale", "label": "Resolution scale"},
		{"id": "mouse_sens", "label": "Mouse sensitivity"},
		{"id": "volume", "label": "Volume"},
		{"id": "frame_limit", "label": "Frame rate limit"},
		{"id": "frame_counter", "label": "Frame rate counter"},
	]

func _value_text(id: String) -> String:
	match id:
		"tod":
			return String(settings.tod).capitalize()
		"rain":
			return "On" if settings.rain else "Off"
		"graphics":
			return String(settings.graphics).capitalize()
		"resolution_scale":
			return "%d%%" % roundi(float(settings.resolution_scale) * 100.0)
		"mouse_sens":
			return "%d%%" % roundi(float(settings.mouse_sens) * 100.0)
		"volume":
			return "%d%%" % roundi(float(settings.volume) * 100.0)
		"frame_limit":
			return "%d FPS" % settings.frame_limit if settings.frame_limit > 0 else "Off"
		"frame_counter":
			return "On" if settings.frame_counter else "Off"
	return ""

## change a setting by hand (dir -1 / +1) as the left and right arrows do
func adjust(id: String, dir: int) -> void:
	var v: Variant = settings.get(id)
	match id:
		"tod":
			var i := tod_names.find(settings.tod)
			v = tod_names[(i + dir + tod_names.size()) % tod_names.size()]
		"frame_limit":
			var limits := [30, 60, 120, 0]
			v = limits[clampi(limits.find(v) + dir, 0, limits.size() - 1)]
		"rain", "frame_counter":
			v = not bool(v)
		"graphics":
			var gi := Graphics.NAMES.find(settings.graphics)
			v = Graphics.NAMES[clampi(gi + dir, 0, Graphics.NAMES.size() - 1)]
		"resolution_scale":
			v = clampf(snappedf(float(v) + 0.1 * dir, 0.1), 0.3, 1.0)
		"mouse_sens":
			v = clampf(snappedf(float(v) + 0.25 * dir, 0.05), 0.25, 3.0)
		"volume":
			v = clampf(snappedf(float(v) + 0.1 * dir, 0.1), 0.0, 1.0)
		_:
			return
	set_setting(id, v)

func set_setting(id: String, v: Variant) -> void:
	settings[id] = v
	if id == "frame_limit":
		Engine.max_fps = int(v)
	if id == "mouse_sens" and player != null:
		player.sens_scale = float(v)
	if id == "graphics" and is_inside_tree():
		Graphics.apply(get_tree(), String(v))
	if id == "volume":
		AudioServer.set_bus_volume_db(0, linear_to_db(maxf(float(v), 0.0001)))
	setting_changed.emit(id, v)

# ---- open / close ---------------------------------------------------------------------------------
func open() -> bool:
	if active:
		return false
	active = true
	_opened_frame = Engine.get_process_frames()
	_was_captured = Input.mouse_mode == Input.MOUSE_MODE_CAPTURED
	InputSetup.capture(false)
	get_tree().paused = true
	Engine.time_scale = 1.0
	tab = "map"
	sel = 0
	zoom = 2.0
	pan = Vector2.ZERO
	root.visible = true
	paused.emit(true)
	return true

func close() -> bool:
	if not active:
		return false
	active = false
	root.visible = false
	get_tree().paused = false
	if _was_captured:
		InputSetup.capture(true)
	paused.emit(false)
	resume_requested.emit()
	return true

func set_tab(t: String) -> void:
	tab = t
	if t == "map":
		pan = Vector2.ZERO

func change_zoom(dir: int) -> void:
	zoom = clampf(zoom * (2.0 if dir > 0 else 0.5), 1.0, 4.0)
	if zoom <= 1.0:
		pan = Vector2.ZERO

func _process(_dt: float) -> void:
	if active:
		root.queue_redraw()

func _input(event: InputEvent) -> void:
	if not active or Engine.get_process_frames() == _opened_frame:
		return
	if event.is_action_pressed("pause"):
		close()
		get_viewport().set_input_as_handled()
		return
	if event is InputEventKey and (event as InputEventKey).pressed and not (event as InputEventKey).echo:
		var k := event as InputEventKey
		match k.physical_keycode:
			KEY_Q:
				quit_requested.emit()
				return
			KEY_A:
				_step_tab(-1)
			KEY_D:
				_step_tab(1)
			KEY_LEFT:
				_arrow(-1)
			KEY_RIGHT:
				_arrow(1)
			KEY_UP:
				_vertical(-1)
			KEY_DOWN:
				_vertical(1)
			KEY_W:
				_vertical(-1)
			KEY_S:
				_vertical(1)
			KEY_ENTER, KEY_KP_ENTER, KEY_SPACE:
				_activate()
			KEY_EQUAL:
				if tab == "map":
					change_zoom(1)
			KEY_MINUS:
				if tab == "map":
					change_zoom(-1)
		get_viewport().set_input_as_handled()
	elif event is InputEventJoypadButton and (event as InputEventJoypadButton).pressed:
		match (event as InputEventJoypadButton).button_index:
			JOY_BUTTON_LEFT_SHOULDER:
				_step_tab(-1)
			JOY_BUTTON_RIGHT_SHOULDER:
				_step_tab(1)
			JOY_BUTTON_DPAD_UP:
				_vertical(-1)
			JOY_BUTTON_DPAD_DOWN:
				_vertical(1)
			JOY_BUTTON_DPAD_LEFT:
				_arrow(-1)
			JOY_BUTTON_DPAD_RIGHT:
				_arrow(1)
			JOY_BUTTON_A:
				_activate()
			JOY_BUTTON_B:
				close()

func _step_tab(d: int) -> void:
	set_tab(TABS[(TABS.find(tab) + d + 3) % 3])

func _arrow(d: int) -> void:
	if tab == "settings" and _items[sel].id != "resume":
		adjust(_items[sel].id, d)
	else:
		_step_tab(d)

func _vertical(d: int) -> void:
	if tab != "settings":
		set_tab("settings")
	sel = (sel + d + _items.size()) % _items.size()

func _activate() -> void:
	if tab != "settings" or _items[sel].id == "resume":
		close()
	else:
		adjust(_items[sel].id, 1)

# ---- mouse ----------------------------------------------------------------------------------------
func _gui_input_root(event: InputEvent) -> void:
	if event is InputEventMouseMotion:
		var m := event as InputEventMouseMotion
		if _drag and tab == "map" and zoom > 1.0:
			pan -= m.relative / _map_scale()
		_hover = _hit(m.position)
	elif event is InputEventMouseButton:
		var b := event as InputEventMouseButton
		if b.button_index == MOUSE_BUTTON_LEFT:
			_drag = b.pressed and _hit(b.position) == "map"
			if b.pressed:
				_click(_hit(b.position))
		elif b.pressed and tab == "map" and _hit(b.position) == "map":
			if b.button_index == MOUSE_BUTTON_WHEEL_UP:
				change_zoom(1)
			elif b.button_index == MOUSE_BUTTON_WHEEL_DOWN:
				change_zoom(-1)

func _hit(p: Vector2) -> String:
	for k: String in _rects:
		if (_rects[k] as Rect2).has_point(p):
			if k.begins_with("row") and tab != "settings":
				continue
			if k == "map" and tab != "map":
				continue
			if (k == "zoom_in" or k == "zoom_out") and tab != "map":
				continue
			return k
	return ""

func _click(k: String) -> void:
	if k.begins_with("tab_"):
		set_tab(k.substr(4))
	elif k == "zoom_in":
		change_zoom(1)
	elif k == "zoom_out":
		change_zoom(-1)
	elif k.begins_with("row_"):
		sel = int(k.substr(4))
		_activate()
	elif k == "resume":
		close()
	elif k == "quit":
		quit_requested.emit()

# ---- drawing --------------------------------------------------------------------------------------
func _lf(spacing: float, size: int) -> Font:
	var key := "%d_%d" % [int(spacing * 100.0), size]
	if not _fonts.has(key):
		var fv := FontVariation.new()
		fv.base_font = font
		fv.spacing_glyph = roundi(spacing * size)
		_fonts[key] = fv
	return _fonts[key]

func _t(c: Control, f: Font, s: String, at: Vector2, size: int, col: Color, align: int = 0, shadow: float = 0.0) -> float:
	var w := f.get_string_size(s, HORIZONTAL_ALIGNMENT_LEFT, -1, size).x
	var x := at.x - (w * 0.5 if align == 1 else (w if align == 2 else 0.0))
	var p := Vector2(x, at.y + f.get_ascent(size))
	if shadow > 0.0:
		c.draw_string(f, p + Vector2(0, shadow), s, HORIZONTAL_ALIGNMENT_LEFT, -1, size, Color(0, 0, 0, 0.7 * col.a))
	c.draw_string(f, p, s, HORIZONTAL_ALIGNMENT_LEFT, -1, size, col)
	return w

func _map_scale() -> float:
	var r: Rect2 = _rects.get("map", Rect2(0, 0, 100, 100))
	if map == null:
		return 1.0
	return minf(r.size.x / map.w, r.size.y / map.h) * zoom

func _kbd(c: Control, x: float, y: float, s: String, size: int) -> float:
	var w := font.get_string_size(s, HORIZONTAL_ALIGNMENT_LEFT, -1, size).x + size * 0.76
	c.draw_rect(Rect2(x, y, w, size * 1.4), Color("#eeeeee"))
	_t(c, font, s, Vector2(x + w * 0.5, y + size * 0.1), size, Color("#161818"), 1)
	return w

func _paint() -> void:
	var c := root
	var W := c.size.x
	var H := c.size.y
	var u := maxf(H / 100.0, 3.0)
	_rects.clear()
	# the dimmed picture behind
	c.draw_rect(Rect2(0, 0, W, H), Color(0.063, 0.082, 0.11, 0.6))
	c.draw_rect(Rect2(0, H * 0.5, W, H * 0.5), Color(0.063, 0.082, 0.11, 0.2))
	var shell := minf(0.78 * W, 1.25 * H)
	var x0 := (W - shell) * 0.5
	var top := 5.5 * u
	# header: the logo and the place
	var hh := 11.8 * u
	if logo != null:
		var lh := hh - 1.4 * u
		var lw := lh * float(logo.get_width()) / float(logo.get_height())
		c.draw_texture_rect(logo, Rect2(x0, top, lw, lh), false)
	var place := _place()
	_t(c, font_script, place, Vector2(x0 + shell, top + hh - 1.4 * u - 3.5 * u), roundi(3.5 * u), Color.WHITE, 2, 0.2 * u)
	# the tabs
	var ny := top + hh
	var nh := 4.9 * u
	var tw := (shell - 0.8 * u) / 3.0
	for i in 3:
		var r := Rect2(x0 + i * (tw + 0.4 * u), ny, tw, nh)
		_rects["tab_" + TABS[i]] = r
		var on: bool = TABS[i] == tab
		c.draw_rect(r, Color("#f0f0ed") if on else Color(0.063, 0.071, 0.078, 0.79 if _hover != "tab_" + TABS[i] else 0.95))
		c.draw_rect(Rect2(r.position, Vector2(r.size.x, 0.48 * u)), Color("#83b878") if on else Color(0, 0, 0, 0))
		_t(c, font, String(TABS[i]).to_upper(), Vector2(r.position.x + r.size.x * 0.5, r.position.y + 1.4 * u), roundi(2.0 * u), Color("#191d1d") if on else Color.WHITE, 1)
	var py := ny + nh + 1.2 * u
	var ph := 58.0 * u
	var panel := Rect2(x0, py, shell, ph)
	match tab:
		"map":
			_paint_map(c, panel, u)
		"settings":
			_paint_settings(c, panel, u)
		"controls":
			_paint_controls(c, panel, u)
	# footer
	var fy := py + ph + 1.2 * u
	var fs := roundi(1.7 * u)
	var x := x0 + shell
	var parts := [["Esc", "Back to game", "resume"], ["Q", "Quit to title", "quit"], ["← →", "Change", ""], ["↑ ↓", "Settings", ""], ["A D", "Tabs", ""]]
	for p: Array in parts:
		var tw2 := font.get_string_size(p[1], HORIZONTAL_ALIGNMENT_LEFT, -1, fs).x
		var kw := font.get_string_size(p[0], HORIZONTAL_ALIGNMENT_LEFT, -1, fs).x + fs * 0.76
		var total := kw + 0.6 * u + tw2 + 1.8 * u
		var r := Rect2(x - total, fy, total - 0.9 * u, fs * 1.4 + 1.3 * u)
		c.draw_rect(r, Color(0.047, 0.051, 0.051, 0.85))
		var kx := r.position.x + 0.9 * u
		_kbd(c, kx, fy + 0.65 * u, p[0], fs)
		_t(c, font, p[1], Vector2(kx + kw + 0.6 * u, fy + 0.65 * u + fs * 0.1), fs, Color("#eeeeee"))
		if p[2] != "":
			_rects[p[2]] = r
		x -= total + 0.9 * u

func _place() -> String:
	if player == null or level.is_empty():
		return String(level.get("name", ""))
	for dd: Dictionary in level.get("districts", []):
		var a: Dictionary = dd.area
		if player.pos.x >= float(a.minX) and player.pos.x <= float(a.maxX) and player.pos.z >= float(a.minZ) and player.pos.z <= float(a.maxZ):
			return String(dd.name)
	return String(level.get("name", ""))

func _paint_map(c: Control, panel: Rect2, u: float) -> void:
	_rects["map"] = panel
	c.draw_rect(panel, Color("#24282a"))
	var px := Vector2.ZERO
	if map != null and map.texture != null and player != null:
		var scale := _map_scale()
		var center := Vector2(map.x0 + map.w * 0.5, map.z0 + map.h * 0.5) if zoom <= 1.0 else Vector2(player.pos.x, player.pos.z) + pan
		var mid := panel.position + panel.size * 0.5
		var to_s := func(wx: float, wz: float) -> Vector2: return mid + (Vector2(wx, wz) - center) * scale
		var tl: Vector2 = to_s.call(map.x0, map.z0)
		var src_clip := panel.intersection(Rect2(tl, Vector2(map.w, map.h) * scale))
		if src_clip.size.x > 0.0 and src_clip.size.y > 0.0:
			var uv0 := (src_clip.position - tl) / scale
			var uv1 := uv0 + src_clip.size / scale
			c.draw_texture_rect_region(map.texture, src_clip, Rect2(uv0 * map.texture.get_size() / Vector2(map.w, map.h), (uv1 - uv0) * map.texture.get_size() / Vector2(map.w, map.h)), Color.WHITE)
		_paint_street_names(c, panel, to_s, u)
		px = to_s.call(player.pos.x, player.pos.z)
		if panel.has_point(px):
			c.draw_set_transform(px, PI - player.yaw, Vector2.ONE)
			var arrow := PackedVector2Array([Vector2(0, -10), Vector2(7, 7), Vector2(0, 4), Vector2(-7, 7)])
			c.draw_colored_polygon(arrow, GREEN)
			c.draw_polyline(PackedVector2Array([arrow[0], arrow[1], arrow[2], arrow[3], arrow[0]]), Color.WHITE, 1.8, true)
			c.draw_set_transform(Vector2.ZERO, 0.0, Vector2.ONE)
	else:
		_t(c, font, "No map data", panel.get_center() - Vector2(0, u), roundi(2.0 * u), Color(1, 1, 1, 0.5), 1)
	c.draw_rect(panel, Color("#d8ddde"), false, 0.3 * u)
	_t(c, font_script, _place(), Vector2(panel.position.x + 1.6 * u, panel.end.y - 1.7 * u - 3.5 * u), roundi(3.5 * u), Color.WHITE, 0, 0.2 * u)
	# legend and zoom buttons
	var lf := roundi(1.8 * u)
	var lr := Rect2(panel.end.x - 1.4 * u - 12.0 * u, panel.position.y + 1.4 * u, 12.0 * u, lf * 1.4 + 1.3 * u)
	c.draw_rect(lr, Color(0.075, 0.082, 0.09, 0.87))
	c.draw_colored_polygon(PackedVector2Array([lr.position + Vector2(1.2 * u + 0.75 * u, 0.7 * u + 0.1 * u), lr.position + Vector2(1.2 * u + 1.5 * u, 0.7 * u + 1.6 * u), lr.position + Vector2(1.2 * u + 0.75 * u, 0.7 * u + 1.25 * u), lr.position + Vector2(1.2 * u, 0.7 * u + 1.6 * u)]), GREEN)
	_t(c, font, "Player", lr.position + Vector2(1.2 * u + 2.2 * u, 0.65 * u), lf, Color.WHITE)
	var zb := 4.8 * u
	for i in 2:
		var id := "zoom_in" if i == 1 else "zoom_out"
		var r := Rect2(panel.end.x - 1.4 * u - zb * (2 - i) - 0.7 * u * (1 - i), panel.end.y - 1.5 * u - zb, zb, zb)
		_rects[id] = r
		var disabled := (i == 1 and zoom >= 4.0) or (i == 0 and zoom <= 1.0)
		c.draw_rect(r, Color(0.07, 0.086, 0.082, 0.87 if _hover != id else 1.0))
		_t(c, font, "+" if i == 1 else "−", Vector2(r.get_center().x, r.position.y + zb * 0.1), roundi(3.0 * u), Color(1, 1, 1, 0.45 if disabled else 1.0), 1)

func _paint_street_names(c: Control, panel: Rect2, to_s: Callable, u: float) -> void:
	var fs := maxi(10, roundi(1.35 * u))
	var streets: Array = level.get("streets", [])
	var sorted := streets.duplicate()
	sorted.sort_custom(func(a: Dictionary, b: Dictionary) -> bool: return float(a.c) < float(b.c))
	var last_x := -INF
	var last_y := -INF
	for s: Dictionary in sorted:
		var vertical: bool = s.axis == "z"
		var p: Vector2 = to_s.call(float(s.c), float(s.c))
		var pos: float = p.x if vertical else p.y
		var lx := pos - panel.position.x
		var ly := pos - panel.position.y
		if vertical:
			if lx < 38.0 or lx > panel.size.x - 40.0 or pos - last_x < 86.0:
				continue
			last_x = pos
		else:
			if ly < 42.0 or ly > panel.size.y - 20.0 or pos - last_y < 38.0:
				continue
			last_y = pos
		var a: Vector2 = to_s.call(float(s.from), float(s.from))
		var b: Vector2 = to_s.call(float(s.to), float(s.to))
		var f0: float = a.y if vertical else a.x
		var t0: float = b.y if vertical else b.x
		var ext: float = panel.size.y if vertical else panel.size.x
		var off: float = panel.position.y if vertical else panel.position.x
		var lo := f0 - off
		var hi := t0 - off
		if hi < 22.0 or lo > ext - 22.0:
			continue
		var anchor := maxf(maxf(22.0, lo), minf(minf(ext - 22.0, hi), ext * (0.25 if vertical else 0.77)))
		var at := Vector2(pos, off + anchor) if vertical else Vector2(off + anchor, pos)
		var nm := String(s.name)
		var w := font.get_string_size(nm, HORIZONTAL_ALIGNMENT_LEFT, -1, fs).x
		if vertical:
			c.draw_set_transform(at, -PI * 0.5, Vector2.ONE)
		else:
			c.draw_set_transform(at, 0.0, Vector2.ONE)
		var bp := Vector2(-w * 0.5, fs * 0.35)
		c.draw_string_outline(font, bp, nm, HORIZONTAL_ALIGNMENT_LEFT, -1, fs, 3, Color("#191c1e"))
		c.draw_string(font, bp, nm, HORIZONTAL_ALIGNMENT_LEFT, -1, fs, Color("#e0e4e4"))
		c.draw_set_transform(Vector2.ZERO, 0.0, Vector2.ONE)

func _paint_settings(c: Control, panel: Rect2, u: float) -> void:
	c.draw_rect(panel, Color(0.063, 0.071, 0.078, 0.85))
	var rh := 2.35 * u + 1.6 * u
	var rx := panel.position.x + 2.4 * u
	var rw := minf(72.0 * u, panel.size.x - 4.8 * u)
	var fs := roundi(2.35 * u)
	for i in _items.size():
		var it: Dictionary = _items[i]
		var r := Rect2(rx, panel.position.y + 2.4 * u + i * rh, rw, rh)
		_rects["row_%d" % i] = r
		var on := i == sel
		if on:
			c.draw_rect(r, Color("#eeeeee"))
		elif _hover == "row_%d" % i:
			c.draw_rect(r, Color(1, 1, 1, 0.08))
		c.draw_line(Vector2(r.position.x, r.end.y), Vector2(r.end.x, r.end.y), Color(1, 1, 1, 0.21), 1.0)
		var col := Color("#141616") if on else Color("#eeeeee")
		_t(c, font, String(it.label), Vector2(r.position.x + 1.4 * u, r.position.y + 0.8 * u), fs, col)
		var val := _value_text(it.id)
		if val != "":
			_t(c, _lf(0.1, fs), val.to_upper(), Vector2(r.end.x - 1.4 * u, r.position.y + 0.8 * u + fs * 0.1), roundi(fs * 0.7), Color("#353a37") if on else Color(0.93, 0.93, 0.93, 0.62), 2)
	var hy := panel.position.y + 2.4 * u + _items.size() * rh + 1.7 * u
	_t(c, font, "Left and right change the chosen setting. Resolution scale and mouse sensitivity apply at once.", Vector2(rx, hy), roundi(1.7 * u), Color(0.93, 0.93, 0.93, 0.5))

func _control_rows() -> Dictionary:
	var rows: Dictionary = {}
	for b: Dictionary in InputSetup.BINDINGS:
		var act := String(b.action)
		if act.begins_with("slot_") and act != "slot_1":
			continue
		if act in ["look_right", "look_up", "look_down", "cycle_prev"]:
			continue
		var keys: Array = b.keys
		var label := String(b.label).split(" (")[0]
		var cap := ""
		if act == "slot_1":
			cap = "1 - 8"
			label = "Choose a weapon"
		elif act == "look_left":
			cap = "Mouse"
			label = "Look"
		elif act == "cycle_next":
			cap = "Wheel"
			label = "Next / previous weapon"
		else:
			var names: Array[String] = []
			for k in keys:
				names.append(_cap(String(k)))
			cap = " / ".join(names)
		if cap == "":
			continue
		if not rows.has(b.group):
			rows[b.group] = []
		rows[b.group].append([cap, label])
	return rows

static func _cap(k: String) -> String:
	match k:
		"Mouse0":
			return "Mouse L"
		"Mouse2":
			return "Mouse R"
		"Escape":
			return "Esc"
		"Equal":
			return "+"
		"Minus":
			return "-"
	return k

func _paint_controls(c: Control, panel: Rect2, u: float) -> void:
	c.draw_rect(panel, Color(0.063, 0.071, 0.078, 0.85))
	var rows := _control_rows()
	var pad := 2.4 * u
	var colw := (panel.size.x - pad * 2.0 - 4.0 * u * 2.0) / 3.0
	var fs := roundi(1.7 * u)
	for ci in GROUP_COLUMNS.size():
		var x := panel.position.x + pad + ci * (colw + 4.0 * u)
		var y := panel.position.y + pad * 0.8
		for g: String in GROUP_COLUMNS[ci]:
			_t(c, _lf(0.06, fs), g.to_upper(), Vector2(x, y), fs, Color("#adcaa9"))
			y += fs * 1.6
			for r: Array in rows.get(g, []):
				var kw := _kbd(c, x, y - 0.1 * u, String(r[0]), int(fs * 0.82))
				_t(c, font, String(r[1]), Vector2(x + maxf(kw, 8.0 * u) + 1.0 * u, y), fs, Color(0.93, 0.93, 0.93, 0.9))
				y += fs * 1.55
			y += fs * 0.9
