class_name Hud
extends CanvasLayer
## Port of src/game/hud.js + the Times Square story HUD of src/game/times-square.css: the minimap with the health bar under it
## (bottom left), the weapon box and ammunition or speed (top right), wanted stars under it, the street name in script type
## (bottom right), the objective (bottom centre), key prompts (top left), the crosshair, the sniper scope, banners, the
## damage vignette and the WASTED / BUSTED screens. Everything is drawn in code (one canvas + the radar), in units of 1 % of the
## window's height like the CSS (`u`), so it is the same picture at any resolution.
##
## API (same names as the JS `hud`, snake_cased):
##   set_shown(v)  objective(text)  wanted(level, evading, sub)  stat(main, small)  weapon(name, id)  scope(on)  health(f)
##   armour(f)  prompt(key, text)  say(speaker, text, seconds)  crosshair(on)  hit_marker()  damage_flash(intensity)
##   banner(title, sub, seconds)  clear_banner()  toast(text, seconds)  end(kind, word, label, line, staged)  end_word()
##   end_meta()  end_hint(key, text)  end_off()  fade(v)  radar(cx, cz, map_yaw, blips)  set_level(level_dict)
## bind(player, weapons, wanted) makes it follow the game by itself (health, ammo or speed, prompts, crosshair, scope, stars,
## radar); the radar blips come from the `blips_provider` Callable: [{x, z, kind: "police"|"target"|"store"|"car", heading}].

signal shown_changed(on: bool)

const RADAR_HALF := 116.0
const INK := Color("#f4f1ea")
const DIM := Color(0.957, 0.945, 0.918, 0.62)
const PLATE := Color(0.063, 0.063, 0.063, 0.85)
const GREEN := Color("#b5d99d")
const ALERT := Color("#e55c52")
const STAR_PTS: Array[float] = [12, 1.8, 15.1, 8.1, 22.1, 9, 17, 14, 18.2, 21, 12, 17.6, 5.8, 21, 7, 14, 2, 9, 9, 8.1]

var player: Player
var weapons: Weapons
var wanted_src: Object
var level: Dictionary = {}
var blips_provider: Callable = Callable()
var map: CityMap
var map_texture: Texture2D

# state (what the JS keeps in closures)
var shown: bool = true
var clock: float = 0.0
var objective_text: String = ""
var stars: int = 0
var evading: bool = false
var wanted_sub: String = ""
var stat_main: String = ""
var stat_small: String = ""
var weapon_name: String = ""
var weapon_id: String = ""
var in_car: bool = false
var armed: bool = false
var health_f: float = 1.0
var armour_f: float = 0.0
var prompt_key: String = ""
var prompt_text: String = ""
var say_who: String = ""
var say_text: String = ""
var say_until: float = 0.0
var cross_on: bool = false
var hit_until: float = 0.0
var scope_on: bool = false
var dmg: float = 0.0
var banner_title: String = ""
var banner_sub: String = ""
var banner_until: float = 0.0
var banner_a: float = 0.0
var fade_v: float = 0.0
var location_street: String = ""
var location_district: String = ""
var location_until: float = 0.0
var location_check: float = 0.0
var location_a: float = 0.0
var stat_a: float = 0.0
var obj_a: float = 0.0
var prompt_a: float = 0.0
var say_a: float = 0.0
var stars_a: float = 0.0
# the WASTED / BUSTED screen
var end_kind: String = ""
var end_word_text: String = ""
var end_label: String = ""
var end_line: String = ""
var end_on: bool = false
var end_w: bool = false
var end_m: bool = false
var end_hint_on: bool = false
var end_hint_key: String = ""
var end_hint_text: String = ""
var end_band_a: float = 0.0
var end_word_a: float = 0.0
var end_meta_a: float = 0.0
var end_hint_a: float = 0.0

var u: float = 9.0   # 1 % of the window's height, in pixels
var canvas: Control
var radar_view: Control
var radar_args: Dictionary = {"cx": 0.0, "cz": 0.0, "yaw": 0.0, "blips": []}
var radar_view_info: Dictionary = {}
var font_ui: SystemFont
var font_script: SystemFont
var font_changa: Font
var wasted_tex: Texture2D
var vignette_tex: GradientTexture2D
var _fonts: Dictionary = {}
var _last_health: float = 100.0

func _init() -> void:
	name = "Hud"
	layer = 10

func _ready() -> void:
	font_ui = SystemFont.new()
	font_ui.font_names = PackedStringArray(["Arial Narrow", "Avenir Next Condensed", "DIN Condensed", "Helvetica Neue", "Arial"])
	font_ui.font_weight = 700
	font_script = SystemFont.new()
	font_script.font_names = PackedStringArray(["SignPainter", "Snell Roundhand", "Brush Script MT", "Georgia"])
	font_script.font_italic = true
	if ResourceLoader.exists("res://assets/ui/fonts/ChangaOne-Regular.ttf"):
		font_changa = load("res://assets/ui/fonts/ChangaOne-Regular.ttf")
	else:
		font_changa = font_ui
	if ResourceLoader.exists("res://assets/ui/wasted.svg"):
		wasted_tex = load("res://assets/ui/wasted.svg")
	var g := Gradient.new()
	g.offsets = PackedFloat32Array([0.0, 0.55, 1.0])
	g.colors = PackedColorArray([Color(0.63, 0.04, 0.0, 0.0), Color(0.63, 0.04, 0.0, 0.0), Color(0.63, 0.04, 0.0, 0.55)])
	vignette_tex = GradientTexture2D.new()
	vignette_tex.gradient = g
	vignette_tex.fill = GradientTexture2D.FILL_RADIAL
	vignette_tex.fill_from = Vector2(0.5, 0.5)
	vignette_tex.fill_to = Vector2(1.0, 0.5)
	vignette_tex.width = 128
	vignette_tex.height = 128
	canvas = Control.new()
	canvas.name = "Canvas"
	canvas.set_anchors_preset(Control.PRESET_FULL_RECT)
	canvas.mouse_filter = Control.MOUSE_FILTER_IGNORE
	canvas.draw.connect(_paint)
	add_child(canvas)
	radar_view = Control.new()
	radar_view.name = "Radar"
	radar_view.clip_contents = true
	radar_view.mouse_filter = Control.MOUSE_FILTER_IGNORE
	radar_view.draw.connect(_paint_radar)
	canvas.add_child(radar_view)
	canvas.resized.connect(_relayout)
	_relayout()

func _relayout() -> void:
	if canvas == null:
		return
	u = maxf(canvas.size.y / 100.0, 3.0)
	radar_view.position = _radar_rect().position
	radar_view.size = _radar_rect().size

func _radar_rect() -> Rect2:
	var mx := canvas.size.x * 0.035
	var my := 4.2 * u
	var hp_h := 1.08 * u
	return Rect2(mx, canvas.size.y - my - hp_h - 15.0 * u, 24.0 * u, 15.0 * u)

# ---- API ------------------------------------------------------------------------------------------
func set_shown(v: bool) -> void:
	shown = v
	if radar_view != null:
		radar_view.visible = v
		canvas.queue_redraw()
	if v:
		location_until = clock + 5.0
	else:
		say("", "", 0.0)
	shown_changed.emit(v)

func set_level(l: Dictionary) -> void:
	level = l
	if map == null and l.has("lots"):
		map = CityMap.new()
		map.build(self, l)
		_mipmap_map()

func _mipmap_map() -> void:
	if DisplayServer.get_name() == "headless":
		return   # (no renderer: nothing to read back)
	# the viewport renders on the next frames; then copy it to a mipmapped texture so the radar (a strong downscale) is clean
	await get_tree().process_frame
	await get_tree().process_frame
	await get_tree().process_frame
	var img := map.texture.get_image()
	if img != null:
		img.generate_mipmaps()
		map_texture = ImageTexture.create_from_image(img)
		map.texture = map_texture
		map.viewport.queue_free()
		map.viewport = null

func objective(text: String) -> void:
	objective_text = text

func wanted(lv: int, p_evading: bool = false, sub: String = "") -> void:
	stars = lv
	evading = p_evading and lv > 0
	wanted_sub = sub

func stat(main: String, small: String = "") -> void:
	stat_main = main
	stat_small = small
	in_car = small == "km/h"

## what is in the hands (blank in a car)
func weapon(p_name: String, id: String = "") -> void:
	weapon_name = p_name
	weapon_id = id
	armed = p_name != "" and p_name.to_lower() != "fists"

func scope(on: bool) -> void:
	scope_on = on

func health(f: float) -> void:
	health_f = clampf(f, 0.0, 1.0)

func armour(f: float) -> void:
	armour_f = clampf(f, 0.0, 1.0)

func prompt(key: String, text: String) -> void:
	prompt_key = key
	prompt_text = text

## A line of dialogue: who is speaking over what they say. seconds <= 0: long enough to read (about three words a second).
func say(speaker: String, text: String, seconds: float = 0.0) -> float:
	if text == "":
		say_until = 0.0
		say_text = ""
		return 0.0
	var words := text.strip_edges().split(" ", false).size()
	var s := seconds if seconds > 0.0 else minf(8.0, maxf(2.2, 1.2 + words * 0.34))
	say_who = speaker
	say_text = text
	say_until = clock + s
	return s

func crosshair(on: bool) -> void:
	cross_on = on

func hit_marker() -> void:
	hit_until = clock + 0.15

func damage_flash(intensity: float = 1.0) -> void:
	dmg = maxf(dmg, intensity)

func banner(title: String, sub: String = "", seconds: float = 4.0) -> void:
	banner_title = title
	banner_sub = sub
	banner_until = clock + seconds if seconds > 0.0 else INF

func clear_banner() -> void:
	banner_until = 0.0
	banner_title = ""
	banner_sub = ""

## a short one-line notice; never replaces a banner that is waiting for a key
func toast(text: String, seconds: float = 1.6) -> void:
	if is_inf(banner_until):
		return
	banner("", text, seconds)

## The DOWN / BOOKED screen. kind: "down" | "booked". With staged left out all three beats (band, word, small lines) start at once.
func end(kind: String, word: String, label: String = "", line: String = "", staged: bool = false) -> void:
	end_kind = kind
	end_word_text = word
	end_label = label
	end_line = line
	end_hint_on = false
	end_on = true
	end_w = false
	end_m = false
	if not staged:
		end_w = true
		end_m = true

func end_word() -> void:
	end_w = true

func end_meta() -> void:
	end_m = true

func end_hint(key: String, text: String) -> void:
	end_hint_key = key
	end_hint_text = text
	end_hint_on = true

func end_off() -> void:
	end_on = false
	end_w = false
	end_m = false
	end_hint_on = false

func fade(v: float) -> void:
	fade_v = v

## Where the map is looking: world position, the map's rotation (PI + view yaw keeps ahead up) and the blips.
func radar(cx: float, cz: float, map_yaw: float, blips: Array = []) -> void:
	radar_args = {"cx": cx, "cz": cz, "yaw": map_yaw, "blips": blips}
	_update_location(cx, cz)

# ---- following the game ---------------------------------------------------------------------------
## Follow a Player / Weapons (and optionally a Wanted) on its own every frame.
func bind(p_player: Player, p_weapons: Weapons = null, p_wanted: Object = null) -> void:
	player = p_player
	weapons = p_weapons
	wanted_src = p_wanted
	_last_health = player.health
	player.prompt_changed.connect(_on_prompt)
	if weapons != null:
		weapons.hit_marker.connect(hit_marker)

## Show the DOWN / BOOKED screen from a Downed (scripts/game/downed.gd) sequence: its started / beat / fade / respawned signals.
func connect_downed(d: Object) -> void:
	d.connect("started", _on_downed_started)
	d.connect("beat", _on_downed_beat)
	d.connect("fade", fade)
	d.connect("respawned", _on_downed_respawned)
	d.connect("finished", _on_downed_finished)

var _downed_text: Array = ["down", "wasted", "", ""]

func _on_downed_started(_kind: String, text: Array, _wasted: bool, _in_mission: bool) -> void:
	_downed_text = text
	clear_banner()
	set_shown(false)
	prompt("", "")
	crosshair(false)
	scope(false)

func _on_downed_beat(n: String) -> void:
	var t := _downed_text
	if n == "band":
		end(String(t[0]), String(t[1]), String(t[2]), String(t[3]), true)
	elif n == "word":
		end_word()
	elif n == "meta":
		end_meta()
	elif n == "hint":
		end_hint("ENTER", "Try again")

func _on_downed_respawned(_info: Dictionary) -> void:
	end_off()
	set_shown(true)

func _on_downed_finished() -> void:
	fade(0.0)

func _on_prompt(text: String) -> void:
	if text == "":
		prompt("", "")
		return
	var parts := text.split("  ", false, 1)
	if parts.size() == 2:
		prompt(parts[0], parts[1])
	else:
		prompt("", text)

func _follow() -> void:
	if player == null:
		return
	health(player.health / 100.0)
	if player.health < _last_health:
		damage_flash(clampf((_last_health - player.health) / 25.0 + 0.35, 0.0, 1.0))
	_last_health = player.health
	if player.mode == "car" and player.vehicle != null:
		stat(str(roundi(absf(player.vehicle.speed) * 3.6)), "km/h")
		weapon("", "")
	elif weapons != null:
		var a := weapons.ammo_text()
		stat(a[0], a[1])
		weapon(weapons.cur.name, weapons.cur.id)
	var wheel_open: bool = weapons != null and weapons.blocked
	crosshair(player.mode == "foot" and player.aiming and player.enabled and not (weapons != null and weapons.scoped) and not wheel_open)
	scope(weapons != null and weapons.scoped)
	if wanted_src != null:
		wanted(int(wanted_src.get("level")), bool(wanted_src.get("evading")) and not bool(wanted_src.get("seen")))
	var blips: Array = []
	if blips_provider.is_valid():
		blips = blips_provider.call()
	radar(player.pos.x, player.pos.z, player.yaw + PI, blips)

func _update_location(x: float, z: float) -> void:
	if level.is_empty() or not shown or clock < location_check:
		return
	location_check = clock + 0.35
	var best: Dictionary = {}
	var bd := INF
	for s: Dictionary in level.get("streets", []):
		var along: float = x if s.axis == "x" else z
		var across: float = z if s.axis == "x" else x
		var d := Vector2(across - float(s.c), maxf(maxf(float(s.from) - along, 0.0), along - float(s.to))).length()
		if d < bd:
			bd = d
			best = s
	var district: String = String(level.get("name", ""))
	for dd: Dictionary in level.get("districts", []):
		var a: Dictionary = dd.area
		if x >= float(a.minX) and x <= float(a.maxX) and z >= float(a.minZ) and z <= float(a.maxZ):
			district = String(dd.name)
			break
	var label: String = String(best.get("name", district))
	if label != location_street or district != location_district:
		location_street = label
		location_district = district
		location_until = clock + 5.0

func _process(dt: float) -> void:
	clock += dt
	_follow()
	if banner_until != 0.0 and clock > banner_until:
		clear_banner()
	if say_until != 0.0 and clock > say_until:
		say("", "")
	dmg = maxf(0.0, dmg - dt * 1.5)
	var k := 1.0 - exp(-dt * 8.0)
	banner_a = lerpf(banner_a, 1.0 if (banner_title != "" or banner_sub != "") else 0.0, k)
	stat_a = lerpf(stat_a, 1.0 if (shown and (armed or in_car)) else 0.0, 1.0 - exp(-dt * 6.0))
	obj_a = lerpf(obj_a, 1.0 if (shown and objective_text != "") else 0.0, k)
	prompt_a = lerpf(prompt_a, 1.0 if (shown and prompt_text != "") else 0.0, k)
	say_a = lerpf(say_a, 1.0 if say_text != "" else 0.0, 1.0 - exp(-dt * 12.0))
	stars_a = lerpf(stars_a, 1.0 if (shown and stars > 0) else 0.0, k)
	location_a = lerpf(location_a, 1.0 if (shown and clock < location_until) else 0.0, 1.0 - exp(-dt * 4.0))
	end_band_a = move_toward(end_band_a, 1.0 if end_on else 0.0, dt / 0.6)
	end_word_a = move_toward(end_word_a, 1.0 if (end_on and end_w) else 0.0, dt / 0.3)
	end_meta_a = move_toward(end_meta_a, 1.0 if (end_on and end_m) else 0.0, dt / 0.5)
	end_hint_a = move_toward(end_hint_a, 1.0 if (end_on and end_hint_on) else 0.0, dt / 0.5)
	if canvas != null:
		canvas.queue_redraw()
		radar_view.visible = shown
		radar_view.queue_redraw()

# ---- drawing helpers ------------------------------------------------------------------------------
func _lfont(base: Font, spacing: float, size: int) -> Font:
	var key := "%d_%d_%d" % [base.get_instance_id(), int(spacing * 100.0), size]
	if not _fonts.has(key):
		var fv := FontVariation.new()
		fv.base_font = base
		fv.spacing_glyph = roundi(spacing * size)
		_fonts[key] = fv
	return _fonts[key]

## draw text with its top-left (or top-centre / top-right, by align) at `at`; returns the width
func _text(c: Control, font: Font, s: String, at: Vector2, size: int, col: Color, align: int = 0, shadow: float = 0.0, stroke: float = 0.0) -> float:
	var w := font.get_string_size(s, HORIZONTAL_ALIGNMENT_LEFT, -1, size).x
	var x := at.x - (w * 0.5 if align == 1 else (w if align == 2 else 0.0))
	var p := Vector2(x, at.y + font.get_ascent(size))
	if shadow > 0.0:
		for off: Vector2 in [Vector2(0, shadow), Vector2(shadow * 0.6, shadow), Vector2(-shadow * 0.6, shadow)]:
			c.draw_string(font, p + off, s, HORIZONTAL_ALIGNMENT_LEFT, -1, size, Color(0, 0, 0, 0.55 * col.a))
	if stroke > 0.0:
		c.draw_string_outline(font, p, s, HORIZONTAL_ALIGNMENT_LEFT, -1, size, maxi(1, roundi(stroke)), Color(0.075, 0.075, 0.075, col.a))
	c.draw_string(font, p, s, HORIZONTAL_ALIGNMENT_LEFT, -1, size, col)
	return w

func _fs(em: float) -> int:
	return maxi(8, roundi(em * u))

func _vgrad(c: Control, r: Rect2, offs: Array, cols: Array) -> void:
	for i in range(offs.size() - 1):
		var y0 := r.position.y + r.size.y * float(offs[i])
		var y1 := r.position.y + r.size.y * float(offs[i + 1])
		c.draw_polygon(PackedVector2Array([Vector2(r.position.x, y0), Vector2(r.end.x, y0), Vector2(r.end.x, y1), Vector2(r.position.x, y1)]),
			PackedColorArray([cols[i], cols[i], cols[i + 1], cols[i + 1]]))

func _star(c: Control, center: Vector2, size: float, fill: Color, edge: Color) -> void:
	var pts := PackedVector2Array()
	for i in range(0, STAR_PTS.size(), 2):
		pts.append(center + (Vector2(STAR_PTS[i], STAR_PTS[i + 1]) - Vector2(12, 12)) * (size / 24.0))
	c.draw_colored_polygon(pts, fill)
	var e := pts.duplicate()
	e.append(pts[0])
	c.draw_polyline(e, edge, maxf(1.0, size * 1.6 / 24.0), true)

# ---- the canvas -----------------------------------------------------------------------------------
func _paint() -> void:
	var c := canvas
	var W := c.size.x
	var H := c.size.y
	if W < 8.0:
		return
	var mx := W * 0.035
	var my := 4.2 * u
	# damage vignette
	if dmg > 0.01:
		c.draw_texture_rect(vignette_tex, Rect2(0, 0, W, H), false, Color(1, 1, 1, clampf(dmg, 0.0, 1.0)))
	if scope_on:
		_paint_scope(c, W, H)
	if shown:
		_paint_bars(c, W, H, mx, my)
		_paint_stat(c, W, mx, my)
		_paint_stars(c, W, mx, my)
		_paint_location(c, W, H, mx, my)
		_paint_objective(c, W, H)
		_paint_prompt(c, mx, my)
		if cross_on:
			_paint_cross(c, W, H)
		_paint_say(c, W, H)
	if shown:
		_paint_banner(c, W, H)
	_paint_end(c, W, H)
	if fade_v > 0.001:
		c.draw_rect(Rect2(0, 0, W, H), Color(0, 0, 0, fade_v))

func _paint_bars(c: Control, _W: float, H: float, mx: float, my: float) -> void:
	var w := 24.0 * u
	var pad := 0.18 * u
	var bh := 0.72 * u
	var y := H - my - (bh + pad * 2.0)
	c.draw_rect(Rect2(mx, y, w, bh + pad * 2.0), Color("#101315"))
	var track := Rect2(mx + pad, y + pad, w - pad * 2.0, bh)
	c.draw_rect(track, Color("#29452a"))
	c.draw_rect(Rect2(track.position, Vector2(track.size.x * health_f, track.size.y)), ALERT if health_f < 0.35 else Color("#80c674"))
	if armour_f > 0.0:
		var ay := y - 0.5 * u - 0.3 * u
		c.draw_rect(Rect2(mx, ay, w, 0.5 * u + pad * 2.0), Color("#101315"))
		var at := Rect2(mx + pad, ay + pad, w - pad * 2.0, 0.5 * u)
		c.draw_rect(at, Color("#233447"))
		c.draw_rect(Rect2(at.position, Vector2(at.size.x * armour_f, at.size.y)), Color("#6fa8e6"))

func _paint_stat(c: Control, W: float, mx: float, my: float) -> void:
	if stat_a < 0.01:
		return
	var right := W - mx
	var big := _fs(3.4)
	var small := _fs(3.4 * 0.56)
	var col := Color(INK.r, INK.g, INK.b, stat_a)
	var dim := Color(0.84, 0.84, 0.84, stat_a)
	var f := _lfont(font_ui, 0.02, big)
	var sw := f.get_string_size(stat_small, HORIZONTAL_ALIGNMENT_LEFT, -1, small).x if stat_small != "" else 0.0
	var mw := f.get_string_size(stat_main, HORIZONTAL_ALIGNMENT_LEFT, -1, big).x
	var gap := 0.4 * u * 0.56 if stat_small != "" else 0.0
	var x := right - sw - gap
	if stat_small != "":
		_text(c, _lfont(font_ui, 0.06, small), stat_small, Vector2(right, my + (big - small) * 0.62), small, dim, 2, 0.0, 0.0)
	_text(c, f, stat_main, Vector2(x, my), big, col, 2, 0.0, 0.055 * big)
	# the weapon outline beside the ammunition
	if weapon_id != "" and weapon_id != "fists" and not in_car:
		var ir := Rect2(right - sw - gap - mw - 0.6 * u - 5.1 * u, my + 0.4 * u, 5.1 * u, 2.6 * u)
		WeaponIcons.draw(c, weapon_id, ir, Color(0.96, 0.96, 0.96, stat_a), Color(0.07, 0.07, 0.07, stat_a * 0.9))

func _paint_stars(c: Control, W: float, mx: float, my: float) -> void:
	if stars_a < 0.01:
		return
	var size := 2.5 * u
	var gap := 0.22 * u + 0.1 * u
	var y := my + 4.4 * u + size * 0.5
	var blink_off := evading and (int(floor(clock / 0.325)) % 2 == 1)
	for i in 5:
		var cx := W - mx - size * 0.5 - (4 - i) * (size + gap)
		var on := i < stars
		var fill := Color("#393939")
		if on:
			fill = Color("#848484") if blink_off else Color("#f8f8f8")
		fill.a *= stars_a
		_star(c, Vector2(cx, y), size, fill, Color(0.09, 0.09, 0.09, stars_a))

func _paint_location(c: Control, W: float, H: float, mx: float, my: float) -> void:
	if location_a < 0.01 or location_street == "":
		return
	var f := 3.8 * u
	var small := f * 0.81
	var a := location_a
	var y1 := H - my - small * 1.09 - f * 1.09 * 0.9
	_text(c, font_script, location_street, Vector2(W - mx, y1), roundi(f), Color(1, 1, 1, a), 2, 0.1 * f)
	_text(c, font_script, location_district, Vector2(W - mx, y1 + f * 1.05), roundi(small), Color(0.847, 0.914, 0.788, a), 2, 0.1 * small)

func _paint_objective(c: Control, W: float, H: float) -> void:
	if obj_a < 0.01:
		return
	var s := _fs(2.4)
	_text(c, font_ui, objective_text, Vector2(W * 0.5, H - 9.0 * u - s), s, Color(1, 1, 1, obj_a), 1, 2.0)

func _paint_prompt(c: Control, mx: float, my: float) -> void:
	if prompt_a < 0.01:
		return
	var s := _fs(2.0)
	var f := font_ui
	var pad_x := 0.8 * u
	var pad_y := 0.5 * u
	var kw := 0.0
	var kfs := s
	if prompt_key != "":
		kw = f.get_string_size(prompt_key, HORIZONTAL_ALIGNMENT_LEFT, -1, kfs).x + 0.6 * u
	var tw := f.get_string_size(prompt_text, HORIZONTAL_ALIGNMENT_LEFT, -1, s).x
	var h := s * 1.2 + pad_y * 2.0
	var r := Rect2(mx, my, pad_x * 2.0 + kw + (0.55 * u if kw > 0.0 else 0.0) + tw, h)
	c.draw_rect(r, Color(PLATE.r, PLATE.g, PLATE.b, PLATE.a * prompt_a))
	var x := r.position.x + pad_x
	if prompt_key != "":
		var kr := Rect2(x - 0.3 * u, r.position.y + pad_y * 0.7, kw, h - pad_y * 1.4)
		c.draw_rect(kr, Color(1, 1, 1, prompt_a))
		_text(c, f, prompt_key, Vector2(kr.position.x + kr.size.x * 0.5, kr.position.y + (kr.size.y - s * 1.2) * 0.5), kfs, Color(0.07, 0.07, 0.07, prompt_a), 1)
		x += kw + 0.25 * u
	_text(c, f, prompt_text, Vector2(x, r.position.y + pad_y), s, Color(INK.r, INK.g, INK.b, prompt_a))

func _paint_cross(c: Control, W: float, H: float) -> void:
	var cen := Vector2(W, H) * 0.5
	var s := maxf(2.6 * u, 22.0)
	var tw := maxf(2.0, 0.2 * u)
	var col := GREEN if clock < hit_until else INK
	col.a = 0.9
	var sh := Color(0, 0, 0, 0.7)
	for d: Vector2 in [Vector2(0, -1), Vector2(0, 1), Vector2(-1, 0), Vector2(1, 0)]:
		var a := cen + d * s * 0.5
		var b := cen + d * s * (0.5 - 0.28)
		c.draw_line(a + Vector2(1, 1), b + Vector2(1, 1), sh, tw + 1.0)
		c.draw_line(a, b, col, tw)

func _paint_say(c: Control, W: float, H: float) -> void:
	if say_a < 0.01:
		return
	var s := _fs(2.25)
	var who := _fs(1.7)
	var y := H - 5.8 * u - s * 1.4
	var wl := font_ui.get_string_size(say_text, HORIZONTAL_ALIGNMENT_LEFT, -1, s).x
	var ww := 0.0
	if say_who != "":
		ww = font_ui.get_string_size(say_who, HORIZONTAL_ALIGNMENT_LEFT, -1, who).x + 0.7 * u
	var total := wl + ww
	var x := (W - total) * 0.5
	c.draw_rect(Rect2(x - 0.5 * u, y - 0.2 * u, total + 1.0 * u, s * 1.4 + 0.4 * u), Color(0.03, 0.04, 0.055, 0.58 * say_a))
	if say_who != "":
		_text(c, font_ui, say_who, Vector2(x, y + (s - who) * 0.5), who, Color(GREEN.r, GREEN.g, GREEN.b, say_a), 0, 1.0)
	_text(c, font_ui, say_text, Vector2(x + ww, y), s, Color(1, 1, 1, say_a), 0, 1.5)

func _paint_scope(c: Control, W: float, H: float) -> void:
	var cen := Vector2(W, H) * 0.5
	var r := 45.2 * u
	var far := maxf(W, H) * 1.5
	var n := 96
	for i in n:
		var a0 := TAU * i / n
		var a1 := TAU * (i + 1) / n
		var d0 := Vector2(cos(a0), sin(a0))
		var d1 := Vector2(cos(a1), sin(a1))
		c.draw_polygon(PackedVector2Array([cen + d0 * r, cen + d0 * far, cen + d1 * far, cen + d1 * r]), PackedColorArray([Color.BLACK, Color.BLACK, Color.BLACK, Color.BLACK]))
	# the soft inner rim: transparent to 43.2, 60 % black at 44, black at 45.2
	for i in 12:
		var f := float(i) / 11.0
		var rad := lerpf(43.2 * u, r, f)
		c.draw_arc(cen, rad, 0.0, TAU, 128, Color(0, 0, 0, lerpf(0.0, 1.0, f * f * 0.8 + f * 0.2)), 0.25 * u + 1.0, true)
	# the reticle (viewBox -100..100 over 90 vh)
	var k := 0.45 * u
	var ink := Color("#0b0b0c")
	var amb := Color("#ff9a36")
	var thin := maxf(1.0, 0.45 * k)
	var fat := 1.6 * k
	for ln: Array in [[-96, 0, -34, 0, true], [34, 0, 96, 0, true], [0, 34, 0, 96, true], [-34, 0, -5, 0, false], [5, 0, 34, 0, false], [0, 5, 0, 34, false],
			[-3, 10, 3, 10, false], [-4.5, 18, 4.5, 18, false], [-6, 26, 6, 26, false], [-14, -2, -14, 2, false], [-24, -2, -24, 2, false], [14, -2, 14, 2, false], [24, -2, 24, 2, false]]:
		c.draw_line(cen + Vector2(float(ln[0]), float(ln[1])) * k, cen + Vector2(float(ln[2]), float(ln[3])) * k, ink, fat if ln[4] else thin)
	c.draw_polyline(PackedVector2Array([cen + Vector2(-3.2, 3.2) * k, cen, cen + Vector2(3.2, 3.2) * k]), amb, maxf(1.0, 0.5 * k))
	c.draw_arc(cen, 96.0 * k, 0.0, TAU, 128, ink, thin, true)

func _paint_banner(c: Control, W: float, H: float) -> void:
	if banner_a < 0.01:
		return
	var a := banner_a
	var ts := _fs(9.0) if banner_title != "" else 0
	var ss := _fs(1.7)
	var top := 0.26 * H
	var band_h := (3.4 + 3.2) * u + float(ts) * 1.0 + (1.3 * u + ss * 1.6 + 0.9 * u if banner_sub != "" else 0.0)
	var dark := Color(0.031, 0.039, 0.055, 0.64 * a)
	if banner_title != "":
		_vgrad(c, Rect2(0, top, W, band_h), [0.0, 0.26, 0.74, 1.0], [Color(dark.r, dark.g, dark.b, 0), dark, dark, Color(dark.r, dark.g, dark.b, 0)])
	var y := top + 3.4 * u
	if banner_title != "":
		var f := _lfont(font_ui, 0.14, ts)
		var w := _text(c, f, banner_title, Vector2(W * 0.5, y), ts, Color(1, 1, 1, a), 1, 0.2 * u)
		c.draw_rect(Rect2(W * 0.5 - w * 0.5, y + ts * 1.02, w, 0.035 * ts), Color(GREEN.r, GREEN.g, GREEN.b, a))
		y += ts + 1.3 * u + 0.6 * u
	if banner_sub != "":
		var f2 := _lfont(font_ui, 0.2, ss)
		var s := banner_sub.to_upper()
		var w2 := f2.get_string_size(s, HORIZONTAL_ALIGNMENT_LEFT, -1, ss).x
		var r := Rect2(W * 0.5 - w2 * 0.5 - 1.0 * u, y, w2 + 2.0 * u, ss * 1.6)
		c.draw_rect(r, Color(PLATE.r, PLATE.g, PLATE.b, PLATE.a * a))
		c.draw_rect(Rect2(r.position, Vector2(0.18 * u, r.size.y)), Color(GREEN.r, GREEN.g, GREEN.b, a))
		_text(c, f2, s, Vector2(W * 0.5, y + ss * 0.3), ss, Color(INK.r, INK.g, INK.b, a), 1)

func _paint_end(c: Control, W: float, H: float) -> void:
	if end_band_a < 0.01 and end_word_a < 0.01:
		return
	var booked := end_kind == "booked"
	var acc := Color("#82a9c8") if booked else Color("#cb4545")
	if booked:
		var by := 0.49 * H
		var dk := Color(0.027, 0.027, 0.027, 0.61 * end_band_a)
		_vgrad(c, Rect2(0, by, W, 19.0 * u), [0.0, 0.19, 0.81, 1.0], [Color(dk.r, dk.g, dk.b, 0), dk, dk, Color(dk.r, dk.g, dk.b, 0)])
		if end_word_a > 0.01:
			var fs := roundi(10.8 * u)
			var f := _lfont(font_changa, -0.045, fs)
			var sc := lerpf(1.08, 1.0, end_word_a)
			c.draw_set_transform(Vector2(W * 0.5, by + 9.5 * u), 0.0, Vector2(sc, sc))
			var w := f.get_string_size(end_word_text.to_lower(), HORIZONTAL_ALIGNMENT_LEFT, -1, fs).x
			var p := Vector2(-w * 0.5, f.get_ascent(fs) * 0.5 - f.get_descent(fs) * 0.3)
			c.draw_string(f, p + Vector2(0, 0.035 * fs), end_word_text.to_lower(), HORIZONTAL_ALIGNMENT_LEFT, -1, fs, Color(0.07, 0.07, 0.07, 0.8 * end_word_a))
			c.draw_string(f, p, end_word_text.to_lower(), HORIZONTAL_ALIGNMENT_LEFT, -1, fs, Color(acc.r, acc.g, acc.b, end_word_a))
			c.draw_set_transform(Vector2.ZERO, 0.0, Vector2.ONE)
	else:
		# the tapered band: the title and the band arrive together at their final size
		var y := 0.368 * H
		var h := 0.245 * H
		var al := 0.533 * end_word_a
		var xs := [0.0, 0.23, 0.77, 1.0]
		var als := [0.0, al, al, 0.0]
		for i in range(3):
			var xa: float = W * float(xs[i])
			var xb: float = W * float(xs[i + 1])
			var ta := y + h * 0.16 * (1.0 - float(xs[i]))
			var tb := y + h * 0.16 * (1.0 - float(xs[i + 1]))
			var ba := y + h - h * 0.16 * (1.0 - float(xs[i]))
			var bb := y + h - h * 0.16 * (1.0 - float(xs[i + 1]))
			var ca := Color(0, 0, 0, float(als[i]))
			var cb := Color(0, 0, 0, float(als[i + 1]))
			c.draw_polygon(PackedVector2Array([Vector2(xa, ta), Vector2(xb, tb), Vector2(xb, bb), Vector2(xa, ba)]), PackedColorArray([ca, cb, cb, ca]))
		if wasted_tex != null and end_word_a > 0.01:
			var wd := minf(42.6 * u, W * 0.88)
			var ht := wd * 108.0 / 460.0
			var sc2 := lerpf(1.08, 1.0, end_word_a)
			var cen := Vector2(W * 0.5, 0.4815 * H)
			c.draw_set_transform(cen, 0.0, Vector2(sc2, sc2))
			# a soft shadow under the word, then the word
			c.draw_texture_rect(wasted_tex, Rect2(-wd * 0.5 + 0.0, -ht * 0.5 + 0.035 * ht, wd, ht), false, Color(0, 0, 0, 0.5 * end_word_a))
			c.draw_texture_rect(wasted_tex, Rect2(-wd * 0.5, -ht * 0.5, wd, ht), false, Color(1, 1, 1, end_word_a))
			c.draw_set_transform(Vector2.ZERO, 0.0, Vector2.ONE)
		elif end_word_a > 0.01:
			var fs2 := roundi(10.8 * u)
			_text(c, font_changa, end_word_text.to_upper(), Vector2(W * 0.5, 0.4815 * H - fs2 * 0.6), fs2, Color(acc.r, acc.g, acc.b, end_word_a), 1)
	if end_meta_a > 0.01 and end_line != "":
		var ls := _fs(1.8)
		_text(c, font_ui, end_line, Vector2(W * 0.5, 0.59 * H), ls, Color(0.87, 0.87, 0.87, end_meta_a), 1, 1.0)
	if end_hint_a > 0.01:
		var hs := _fs(1.7)
		var f3 := _lfont(font_ui, 0.2, hs)
		var t := end_hint_text.to_upper()
		var tw := f3.get_string_size(t, HORIZONTAL_ALIGNMENT_LEFT, -1, hs).x
		var kw := f3.get_string_size(end_hint_key.to_upper(), HORIZONTAL_ALIGNMENT_LEFT, -1, hs).x + 1.0 * u
		var right := W - 0.04 * W
		var y2 := H - 5.0 * u - hs * 1.2
		_text(c, f3, t, Vector2(right, y2), hs, Color(1, 1, 1, end_hint_a), 2, 1.0)
		var kr := Rect2(right - tw - 0.7 * u - kw, y2 - 0.1 * u, kw, hs * 1.4)
		c.draw_rect(kr, Color(INK.r, INK.g, INK.b, end_hint_a))
		_text(c, f3, end_hint_key.to_upper(), Vector2(kr.position.x + kw * 0.5, y2), hs, Color(0.063, 0.071, 0.086, end_hint_a), 1)

# ---- the radar ------------------------------------------------------------------------------------
func _paint_radar() -> void:
	var c := radar_view
	var sz := c.size
	var hw := sz.x * 0.5
	var hh := sz.y * 0.5
	var uu := maxf(sz.y / 228.0, 0.8)
	var scale := hh / RADAR_HALF
	var cx: float = radar_args.cx
	var cz: float = radar_args.cz
	var yaw: float = radar_args.yaw
	c.draw_rect(Rect2(Vector2.ZERO, sz), Color(0.118, 0.129, 0.157, 0.86))
	var cs := cos(yaw)
	var sn := sin(yaw)
	if map != null and map.texture != null:
		var t := Transform2D(yaw, Vector2(hw, hh))
		t = t.scaled_local(Vector2(scale, scale))
		t = t.translated_local(Vector2(-cx, -cz))
		c.draw_set_transform_matrix(t)
		c.draw_texture_rect(map.texture, Rect2(map.x0, map.z0, map.w, map.h), false)
		c.draw_set_transform_matrix(Transform2D.IDENTITY)
	# blips, in the map's own frame; one that is off the map waits on the rim in its direction
	var order := {"store": 0, "car": 1, "target": 2, "police": 3}
	var blips: Array = (radar_args.blips as Array).duplicate()
	blips.sort_custom(func(a: Dictionary, b: Dictionary) -> bool: return int(order.get(a.kind, 9)) < int(order.get(b.kind, 9)))
	var cen := Vector2(hw, hh)
	for b: Dictionary in blips:
		var dx := (float(b.x) - cx) * scale
		var dz := (float(b.z) - cz) * scale
		var p := Vector2(dx * cs - dz * sn, dx * sn + dz * cs)
		var d := maxf(p.length(), 0.001)
		var lim := _reach(Vector2(p.x / d, p.y / d), 13.0 * uu, hw, hh)
		var edge := d > lim
		if edge:
			p *= lim / d
		var pos := cen + p
		match String(b.kind):
			"target":
				var r := 9.0 * uu
				var pts := PackedVector2Array([pos + Vector2(0, -r), pos + Vector2(r * 0.86, 0), pos + Vector2(0, r), pos + Vector2(-r * 0.86, 0)])
				c.draw_colored_polygon(pts, Color("#ffb056"))
				c.draw_polyline(PackedVector2Array([pts[0], pts[1], pts[2], pts[3], pts[0]]), Color(0.03, 0.04, 0.055, 0.9), 2.0 * uu)
			"store":
				var r2 := 8.5 * uu
				c.draw_rect(Rect2(pos.x - r2, pos.y - r2 * 0.55, r2 * 2.0, r2 * 1.6), Color(0.03, 0.04, 0.055, 0.92))
				c.draw_rect(Rect2(pos.x - r2, pos.y - r2 * 0.55, r2 * 2.0, r2 * 1.6), Color("#ffb056"), false, 1.8 * uu)
			"car":
				var dc := p.length()
				var clash := dc < 22.0 * uu
				var scl := 0.62 if clash else 1.0
				if clash:
					var ux := p.x / dc if dc > 0.5 else 0.7
					var uy := p.y / dc if dc > 0.5 else 0.7
					pos = cen + Vector2(ux, uy) * 22.0 * uu
				var rot := 0.0 if edge else PI - float(b.get("heading", 0.0)) + yaw
				c.draw_set_transform(pos, rot, Vector2.ONE)
				var wv := 6.0 * uu * scl
				var lv := 10.5 * uu * scl
				c.draw_rect(Rect2(-wv, -lv, wv * 2.0, lv * 2.0), Color(0.03, 0.04, 0.055, 0.92))
				c.draw_rect(Rect2(-wv, -lv, wv * 2.0, lv * 2.0), INK, false, 2.2 * uu)
				c.draw_rect(Rect2(-wv * 0.55, -lv * 0.5, wv * 1.1, lv * 0.32), INK)
				c.draw_set_transform(Vector2.ZERO, 0.0, Vector2.ONE)
			_:
				var col := INK
				if b.kind == "police":
					col = Color("#ff5a45") if int(floor(clock * 4.0)) % 2 == 1 else Color("#7fb0ff")
				c.draw_circle(pos, 6.0 * uu + 1.6 * uu * 0.5, Color(0.03, 0.04, 0.055, 0.9))
				c.draw_circle(pos, 6.0 * uu, col)
	# true north: the level may give it as a direction on the ground
	var tn: Array = level.get("trueNorth", [0, -1])
	var nsx := float(tn[0]) * cs - float(tn[1]) * sn
	var nsy := float(tn[0]) * sn + float(tn[1]) * cs
	var nd := _reach(Vector2(nsx, nsy), 15.0 * uu, hw, hh)
	var np := cen + Vector2(nsx, nsy) * nd
	c.draw_circle(np, 10.5 * uu, Color(0.03, 0.04, 0.055, 0.88))
	var nf := roundi(17.0 * uu)
	var nw := font_ui.get_string_size("N", HORIZONTAL_ALIGNMENT_LEFT, -1, nf).x
	c.draw_string(font_ui, np + Vector2(-nw * 0.5, nf * 0.36), "N", HORIZONTAL_ALIGNMENT_LEFT, -1, nf, Color.WHITE)
	# he is the arrow in the middle, always pointing ahead
	var arrow := PackedVector2Array([cen + Vector2(0, -12) * uu, cen + Vector2(8, 9) * uu, cen + Vector2(0, 4) * uu, cen + Vector2(-8, 9) * uu])
	c.draw_colored_polygon(arrow, INK)
	c.draw_polyline(PackedVector2Array([arrow[0], arrow[1], arrow[2], arrow[3], arrow[0]]), Color(0.03, 0.04, 0.055, 0.9), 2.0 * uu, true)
	# the frame
	c.draw_rect(Rect2(Vector2.ZERO, sz), Color("#131719"), false, 0.28 * u * 2.0)
	radar_view_info = {"cx": cx, "cz": cz, "yaw": yaw, "half": RADAR_HALF}

## how far the plate's rim is from the centre in a direction (inset from the edge)
func _reach(dir: Vector2, inset: float, hw: float, hh: float) -> float:
	return minf((hw - inset) / (absf(dir.x) + 1e-6), (hh - inset) / (absf(dir.y) + 1e-6))
