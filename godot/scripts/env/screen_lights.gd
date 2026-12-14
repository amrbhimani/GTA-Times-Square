class_name ScreenLights
extends Node3D
## Coloured light from the billboard screens onto the street, the cars and the people (Times Square is lit by its screens).
##
## The screens are one unlit material (shaders/custom/billboard_screens.gdshader): they glow but light nothing. Here every
## screen quad of the built cells is read once (position, size, facing, atlas cell, advert cycle: the vertex data documented in
## PORT.md), quads are merged into panels, and each frame the panels that light the area round the camera most get one of a
## small pool of SpotLight3D. A panel is a rectangle source; a spot set back behind the panel by half its width (a virtual
## point source whose cone just covers the panel) falls off like the rectangle a few metres out and stays soft close in.
## (AreaLight3D, new in 4.7, was tried first: the look was right, but the engine hung on exit with them in the scene.)
## A light's colour is the mean colour of the advert the
## panel shows right now (the same cycle maths as the shader, read from a small copy of the advert atlas), so the street
## changes colour when the adverts change.
##
## Cost: `pool_size` unshadowed spot lights (Forward+ clustered), chosen on the CPU in well under 0.1 ms. Off switch:
## `enabled` (pause menu Graphics, TimeOfDay look "screen_spill" = 0 by day).
##
## Energy: a Lambertian panel of radiance L and area A has intensity L * A along its normal; Godot energy = intensity / PI
## (see TimeOfDay, UNITS). `spill_k` scales that: the in-game screens are far dimmer relative to the street lamps than real
## LED walls (~1000 nit at night against a few nit of lit asphalt), so a physical L * A under-lights the street.
## spill_k is an ART-DIRECTION CHOICE (2026-12-08), tuned on tools/look_shots.gd.

# Render the light sources which SSR loses above the frame. The reflected camera
# shares the world and existing ad materials. No duplicate meshes or second city.
const REFLECT_LAYER := 1 << 18
var reflect_signs := true
var mirror_height := 360
var ground: CollisionWorld
var _mirror: SubViewport
var _eye: Camera3D

# Small floating-point data texture shared by all car materials. Each row stores
# a vertical rectangle and its current scene-linear radiance. The same selection
# and crossfades as the spill lights, without six additional scene renders.
const MAX_PANELS := 18
var _rects := Image.create(3, MAX_PANELS, false, Image.FORMAT_RGBAF)
var _rect_tex: ImageTexture

func _upload_panels(count: int) -> void:
	if _rect_tex == null:
		_rect_tex = ImageTexture.create_from_image(_rects)
		RenderingServer.global_shader_parameter_set("rf_panels", _rect_tex)
	else:
		_rect_tex.update(_rects)
	RenderingServer.global_shader_parameter_set("rf_panel_count", count)

func _sync_mirror(cam: Camera3D) -> void:
	var strength := smoothstep(0.23, 0.75, MaterialLibrary.get_wetness()) if reflect_signs and cam != null else 0.0
	RenderingServer.global_shader_parameter_set("rf_sign_gain", strength)
	if strength <= 0.0:
		if _mirror != null:
			_mirror.render_target_update_mode = SubViewport.UPDATE_DISABLED
		return
	if _mirror == null:
		_mirror = SubViewport.new()
		_mirror.name = "ReflectedSigns"
		_mirror.positional_shadow_atlas_size = 0
		add_child(_mirror)
		_eye = Camera3D.new()
		_eye.cull_mask = REFLECT_LAYER
		_eye.environment = Environment.new()
		_eye.environment.background_mode = Environment.BG_COLOR
		_eye.environment.background_color = Color.BLACK
		_eye.environment.ambient_light_source = Environment.AMBIENT_SOURCE_DISABLED
		_eye.environment.reflected_light_source = Environment.REFLECTION_SOURCE_DISABLED
		_mirror.add_child(_eye)
		RenderingServer.global_shader_parameter_set("rf_sign_map", _mirror.get_texture())
	_mirror.render_target_update_mode = SubViewport.UPDATE_ALWAYS
	var aspect := get_viewport().get_visible_rect().size.aspect()
	var size := Vector2i(maxi(1, roundi(mirror_height * aspect)), mirror_height)
	if _mirror.size != size:
		_mirror.size = size
	_eye.keep_aspect = cam.keep_aspect
	_eye.set_perspective(cam.fov, 0.1, 155.0)
	# Reflect position and forward, then reverse the local vertical for a right-handed basis.
	var flip := Vector3(1, -1, 1)
	var b := cam.global_basis
	var eye := cam.global_position * flip
	if ground != null:
		eye.y += 2.0 * ground.grade_y(eye.x, eye.z)
	_eye.global_transform = Transform3D(Basis(b.x * flip, -b.y * flip, b.z * flip), eye)

func _exit_tree() -> void:
	RenderingServer.global_shader_parameter_set("rf_panel_count", 0)
	RenderingServer.global_shader_parameter_set("rf_panels", null)
	RenderingServer.global_shader_parameter_set("rf_sign_gain", 0.0)
	RenderingServer.global_shader_parameter_set("rf_sign_map", null)

const ATLAS_SIZE := 256                  # the advert atlas is averaged from a copy this many pixels wide
const MERGE_GRID := 9.0                  # quads whose centres fall in the same 9 m cell and face the same way are one panel
const MAX_DIST := 110.0                  # panels farther than this from the camera are never lit
const FADE_RATE := 2.5                   # light energy fades in / out at this rate (1/s) when a light changes panel
const SPOT_ANGLE := 70.0                 # half-angle of the cone (deg): a screen lights a wide fan in front of it
const SATURATE := 1.6                   # see _process: how far a light's colour is pushed from grey toward the advert's hue
const TILT := 0.35                       # the cone points this much (tan) below the screen's normal: toward the street

static var _chunks: Array = []           # GeometryInstance3D of billboard_screens chunks, registered by CellRoot
static var _dirty := false

var enabled: bool = true:
	set(v):
		enabled = v
		for l in _pool:
			(l["light"] as Light3D).visible = v and l["panel"] >= 0
var pool_size: int = 10:
	set(v):
		pool_size = v
		_build_pool()
var spill_k: float = 0.55
var gain: float = 1.0                    # TimeOfDay look "screen_spill" x glow("screens")

var _panels: Array = []                  # {pos, n, w, h, area, quads: [[cell Vector4, anim Vector4, k]], col}
var _atlas: Image
var _cell_col: Dictionary = {}           # "x,y,w,h,frame" -> linear Color
var _pool: Array = []                    # {light, panel, e}
var _tod: TimeOfDay
## Screen white in scene units at glow.screens = 1 (the billboard_screens material's screen_k, led.js screenLevel).
var _screen_k: float = 2.58

static func register_chunk(g: GeometryInstance3D) -> void:
	_chunks.append(g)
	_dirty = true

func setup(tod: TimeOfDay) -> void:
	_tod = tod
	tod.changed.connect(_on_tod)
	_on_tod(tod.current, tod.preset)

func _ready() -> void:
	name = "ScreenLights"
	process_priority = 80  # after the gameplay camera
	_build_pool()

func _on_tod(_n: String, _p: Dictionary) -> void:
	gain = float(_tod.look("screen_spill", 0.0)) * _tod.glow("screens")
	set_process(true)

func _build_pool() -> void:
	if not is_inside_tree():
		return
	for l in _pool:
		(l["light"] as Node).queue_free()
	_pool.clear()
	for i in pool_size:
		var a := SpotLight3D.new()
		a.shadow_enabled = false
		a.light_specular = 0.6
		a.spot_angle = SPOT_ANGLE
		a.spot_angle_attenuation = 0.8
		a.visible = false
		add_child(a)
		_pool.append({"light": a, "panel": -1, "e": 0.0, "target": 0.0})

func _process(dt: float) -> void:
	if _dirty:
		_dirty = false
		_ingest()
	var cam := get_viewport().get_camera_3d()
	if DisplayServer.get_name() != "headless":
		_sync_mirror(cam)
	var draw_panels := reflect_signs and gain > 0.0 and enabled and cam != null and not _panels.is_empty() and DisplayServer.get_name() != "headless"
	if not draw_panels:
		RenderingServer.global_shader_parameter_set("rf_panel_count", 0)
	if cam == null or _panels.is_empty() or not enabled:
		return
	if gain <= 0.0:
		for l in _pool:
			(l["light"] as Light3D).visible = false
			l["panel"] = -1
			l["e"] = 0.0
		return
	var t := _tod.clock()
	var cp := cam.global_position
	var focus := cp + (-cam.global_basis.z * Vector3(1, 0, 1)).normalized() * 12.0   # a little ahead: what is in view matters
	# score every panel by the irradiance it would give at the focus point
	var scored: Array = []
	for i in _panels.size():
		var p: Dictionary = _panels[i]
		var d: Vector3 = focus - p["pos"]
		var dl := d.length()
		if dl > MAX_DIST:
			continue
		var facing := maxf(d.dot(p["n"]) / maxf(dl, 0.01), 0.0)
		if facing <= 0.02:
			continue
		scored.append([float(p["area"]) * float(p["lum"]) * facing / maxf(dl * dl, 64.0), i])
	scored.sort_custom(func(a, b): return a[0] > b[0])
	var want := {}
	for j in mini(pool_size, scored.size()):
		want[int(scored[j][1])] = true
	# keep lights on panels still wanted; free the others (they fade out first)
	var taken := {}
	for l in _pool:
		var pi: int = l["panel"]
		if pi >= 0 and want.has(pi):
			taken[pi] = true
			l["target"] = 1.0
		else:
			l["target"] = 0.0
	for pi in want:
		if taken.has(pi):
			continue
		for l in _pool:
			if l["target"] == 0.0 and float(l["e"]) <= 0.001:
				_assign(l, pi)
				taken[pi] = true
				break
	var count := 0
	for l in _pool:
		var a: SpotLight3D = l["light"]
		l["e"] = move_toward(float(l["e"]), float(l["target"]), dt * FADE_RATE)
		if int(l["panel"]) < 0 or float(l["e"]) <= 0.0:
			a.visible = false
			continue
		var p: Dictionary = _panels[int(l["panel"])]
		var col := _panel_colour(p, t)
		if draw_panels and count < MAX_PANELS:
			var center: Vector3 = p["pos"]
			var facing: Vector3 = p["n"]
			var power := col * (gain * float(l.e))
			_rects.set_pixel(0, count, Color(center.x, center.y, center.z, float(p.w) * 0.5))
			_rects.set_pixel(1, count, Color(facing.x, facing.z, float(p.h) * 0.5, 0.0))
			_rects.set_pixel(2, count, power)
			count += 1
		var lum := maxf(col.get_luminance(), 1e-4)
		# a light's colour is the advert's mean pushed a little toward its hue (SATURATE): a mean over a whole advert is
		# greyer than the colour the eye picks out of it
		var hue := Color(col.r / lum, col.g / lum, col.b / lum)
		hue = Color(1, 1, 1).lerp(hue, SATURATE)
		hue = Color(maxf(hue.r, 0.0), maxf(hue.g, 0.0), maxf(hue.b, 0.0))
		a.visible = true
		a.light_color = (hue / maxf(hue.get_luminance(), 1e-4)).linear_to_srgb()
		# the set-back source is `back` metres farther from everything: scale up so it lights the street as the panel would
		var b2 := 1.0 + float(l.get("back", 0.0)) / 12.0
		a.light_energy = lum * float(p["area"]) / PI * spill_k * gain * float(l["e"]) * b2 * b2

	if draw_panels:
		_upload_panels(count)

## The colour (sRGB, unit luminance) of the brightest spill light, half way to `fallback`; `fallback` when none is on.
func strongest_colour(fallback: Color) -> Color:
	var best: Light3D = null
	for l in _pool:
		var a: Light3D = l["light"]
		if a.visible and (best == null or a.light_energy > best.light_energy):
			best = a
	return fallback if best == null else best.light_color.lerp(fallback, 0.5)

func _assign(l: Dictionary, pi: int) -> void:
	var p: Dictionary = _panels[pi]
	var a: SpotLight3D = l["light"]
	l["panel"] = pi
	l["target"] = 1.0
	var n: Vector3 = p["n"]
	# aim out of the screen and down toward the street; set back so the cone starts as wide as the panel
	var aim := (n + Vector3(0, -TILT, 0)).normalized()
	var back := 0.5 * maxf(float(p["w"]), float(p["h"])) / tan(deg_to_rad(SPOT_ANGLE))
	var src: Vector3 = (p["pos"] as Vector3) - n * back
	a.global_transform = Transform3D(Basis.looking_at(aim, Vector3.UP), src)
	a.spot_range = back + clampf(sqrt(float(p["area"])) * 4.0, 25.0, 70.0)
	l["back"] = back

## Mean colour of what the panel shows at time t (linear, scene radiance).
func _panel_colour(p: Dictionary, t: float) -> Color:
	var acc := Color(0, 0, 0)
	var wsum := 0.0
	for q in p["quads"]:
		var cell: Vector4 = q[0]
		var anim: Vector4 = q[1]
		var frames := maxf(anim.y, 1.0)
		var ft := t / maxf(anim.z, 0.01) + anim.w * frames
		var fi := floorf(fposmod(ft, frames))
		var c := _cell_mean(cell, fi)
		acc += c * float(q[2])
		wsum += float(q[2])
	return acc * (_screen_k / maxf(wsum, 1e-4))

func _cell_mean(cell: Vector4, frame: float) -> Color:
	var key := "%.4f,%.4f,%.4f,%.4f,%d" % [cell.x, cell.y, cell.z, cell.w, int(frame)]
	if _cell_col.has(key):
		return _cell_col[key]
	var c := Color(0, 0, 0)
	if _atlas != null:
		var n := 0
		var sz := _atlas.get_size()
		for iy in 4:
			for ix in 6:
				var u := cell.x + (frame + (ix + 0.5) / 6.0) * cell.z
				var v := 1.0 - (cell.y + (iy + 0.5) / 4.0 * cell.w)
				var px := _atlas.get_pixel(clampi(int(u * sz.x), 0, sz.x - 1), clampi(int(v * sz.y), 0, sz.y - 1)).srgb_to_linear()
				c += px
				n += 1
		c = c / float(n)
	_cell_col[key] = c
	return c

## Reads the newly registered screen chunks into panels.
func _ingest() -> void:
	var quads: Array = []
	for g in _chunks:
		if not is_instance_valid(g):
			continue
		var mi := g as MeshInstance3D
		if mi == null or mi.mesh == null:
			continue
		if _atlas == null:
			_load_atlas(mi)
		var a := mi.mesh.surface_get_arrays(0)
		var xf := mi.global_transform
		var v: PackedVector3Array = a[Mesh.ARRAY_VERTEX]
		var c0: PackedFloat32Array = a[Mesh.ARRAY_CUSTOM0]
		var c1: PackedFloat32Array = a[Mesh.ARRAY_CUSTOM1]
		var c3: PackedFloat32Array = a[Mesh.ARRAY_CUSTOM3]
		var uv2: PackedVector2Array = a[Mesh.ARRAY_TEX_UV2]
		var qn := v.size() / 4
		for q in qn:
			var i := q * 4
			var p0 := xf * v[i]
			var p1 := xf * v[i + 1]
			var p2 := xf * v[i + 2]
			var w := p0.distance_to(p1)
			var h := p1.distance_to(p2)
			var n := (xf.basis * Vector3(c3[i * 4 + 2], 0.0, c3[i * 4 + 3])).normalized()
			if w * h < 1.0 or n.length() < 0.5:
				continue
			quads.append({"pos": (p0 + p2) * 0.5, "n": n, "w": w, "h": h,
				"cell": Vector4(c0[i * 4], c0[i * 4 + 1], c0[i * 4 + 2], c0[i * 4 + 3]),
				"anim": Vector4(c1[i * 4], c1[i * 4 + 1], c1[i * 4 + 2], c1[i * 4 + 3]),
				"k": uv2[i].x if uv2.size() > i else 1.0})
	_chunks = _chunks.filter(func(g): return is_instance_valid(g))
	# merge into panels (rebuilt from all registered chunks)
	var groups := {}
	for q in quads:
		var pos: Vector3 = q["pos"]
		var n: Vector3 = q["n"]
		var key := "%d,%d,%d,%d,%d" % [roundi(pos.x / MERGE_GRID), roundi(pos.y / MERGE_GRID), roundi(pos.z / MERGE_GRID), roundi(n.x * 2.0), roundi(n.z * 2.0)]
		if not groups.has(key):
			groups[key] = []
		groups[key].append(q)
	_panels.clear()
	for key in groups:
		var arr: Array = groups[key]
		var area := 0.0
		var pos := Vector3.ZERO
		var n := Vector3.ZERO
		var lo := Vector3(INF, INF, INF)
		var hi := -lo
		var ql: Array = []
		for q in arr:
			var a: float = q["w"] * q["h"]
			area += a
			pos += (q["pos"] as Vector3) * a
			n += (q["n"] as Vector3) * a
			lo = lo.min(q["pos"])
			hi = hi.max(q["pos"])
			ql.append([q["cell"], q["anim"], a * float(q["k"])])
		pos /= area
		n = n.normalized()
		var side := n.cross(Vector3.UP).normalized()
		var hmax := 0.0
		var wspan := absf((hi - lo).dot(side))
		for q in arr:
			hmax = maxf(hmax, q["h"])
		var wq := area / maxf(hmax, 0.5)
		var panel := {"pos": pos, "n": n, "area": area, "w": clampf(maxf(wspan, wq * 0.5), 1.0, 40.0), "h": clampf(hmax, 1.0, 30.0), "quads": ql}
		panel["lum"] = _panel_colour(panel, 0.0).get_luminance() + 0.05
		_panels.append(panel)
	for l in _pool:
		l["panel"] = -1
		l["e"] = 0.0
		l["target"] = 0.0
	print("[screen_lights] %d screen quads -> %d panels" % [quads.size(), _panels.size()])

func _load_atlas(mi: MeshInstance3D) -> void:
	var m := mi.material_override as ShaderMaterial
	if m == null:
		return
	var tex := m.get_shader_parameter("map") as Texture2D
	if tex == null:
		push_warning("[screen_lights] billboard_screens material has no atlas: the spill lights stay white")
		return
	var img := tex.get_image()
	if img == null:
		return
	img = img.duplicate()
	if img.is_compressed():
		img.decompress()
	img.clear_mipmaps()
	img.resize(ATLAS_SIZE, maxi(1, ATLAS_SIZE * img.get_height() / img.get_width()), Image.INTERPOLATE_BILINEAR)
	_atlas = img
