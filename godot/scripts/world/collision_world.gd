class_name CollisionWorld
extends RefCounted
## Port of src/core/collision.js: static world collision and ray queries.
## Static solids are AABBs (buildings, barriers) and vertical cylinders (poles, hydrants, trees) kept in a uniform
## grid (CELL metres). Boxes tagged 'vehicle' move every frame, so they stay out of the grid and are tested every time.
## Dynamic things (people, cars) register as targets so rays and line of sight can find them.
## Coordinates are identical to three.js (Y up, metres). Ground height is pluggable (see ground_height()).

const CELL := 16.0
const MPAD := 3.0

class Solid extends RefCounted:
	var is_box: bool = true
	var minx: float = 0.0
	var maxx: float = 0.0
	var minz: float = 0.0
	var maxz: float = 0.0
	var x: float = 0.0   # circles
	var z: float = 0.0
	var r: float = 0.0
	var y0: float = 0.0
	var y1: float = 100.0
	var tag: String = "building"
	var ref: Variant = null
	var id: int = 0
	var st: int = -1

class Target extends RefCounted:
	var tag: String = ""
	var ref: Variant = null
	var shape: Callable   # () -> Dictionary {x,z,r,y0,y1} or empty

class ResolveResult extends RefCounted:
	var hit: bool = false
	var nx: float = 0.0
	var nz: float = 0.0
	var tag: String = ""
	var depth: float = 0.0
	var pos: Vector2 = Vector2.ZERO   # the circle's centre after being pushed out (x, z)

var boxes: Array[Solid] = []
## number of boxes tagged "building" (CamCollision rebuilds its awning bands when it changes, not when a car comes and goes)
var building_count: int = 0
var circles: Array[Solid] = []
var targets: Array[Target] = []
var moving: Array[Solid] = []
var _seq: int = 0
var _stamp: int = 0
var _grid: Dictionary = {}
var _grid_dirty: bool = true
var _cand: Array[Solid] = []

# ---- ground height (pluggable) --------------------------------------------------------------------
## Kerb height of the level (CURB_H in src/data/levels/times_square.js).
const CURB_H := 0.15
## Optional override: Callable(x: float, z: float) -> float. When set it is the ground height everywhere.
var ground_fn: Callable = Callable()
## Road grade is relative to the survey datum. The curb and alley profiles are local offsets.
var _bounds: Dictionary = {}
var _river: Dictionary = {}
var _curb := CURB_H
var _kerbs: Dictionary = {}
var _streets: Array = []
var _alleys: Array = []
var _shore: float = -INF
var _has_level_ground: bool = false
## Raised areas for tests and special cases: [{minX,maxX,minZ,maxZ,y}], the highest wins.
var ground_rects: Array = []
## Ramps for tests: [{minX,maxX,minZ,maxZ, axis:"z"|"x", y_start, y_end}] linear in z (or x) across the rect.
var ground_ramps: Array = []
## The real ground of the level's region (Terrain, from level.json `terrain`), or null when the level names none.
var terrain: Terrain = null

## Port of surfaceAt() in src/data/city.js and groundY() in src/core/ground.js. `level` is level.json (streets: [{axis,c,half,from,to}], alleys,
## backdrop.west or river shore). Anything missing is skipped, so a partial level still works.
func configure_ground_from_level(level: Dictionary) -> void:
	_streets = level.get("streets", [])
	_alleys = level.get("alleys", [])
	_bounds = level.get("bounds", {})
	_river = level.get("river", {})
	_curb = float(level.get("curbH", CURB_H))
	var bd: Dictionary = level.get("backdrop", {})
	_shore = float(_river.get("shore", bd.get("west", -INF)))
	_has_level_ground = not _streets.is_empty()
	_kerbs.clear()
	# The first terrain-aware export still baked flat streets. It cannot be used with graded collision.
	if level.has("terrain") and not level.has("kerbs"):
		terrain = null
		push_error("Stale level.json without kerb geometry. Run pnpm godot:export --only=world and pnpm godot:build.")
		return
	terrain = Terrain.for_level(level)
	for t: Array in level.get("kerbs", []):
		var x0 := floori(minf(t[0], minf(t[3], t[6])) / 4000.0)
		var x1 := floori(maxf(t[0], maxf(t[3], t[6])) / 4000.0)
		var z0 := floori(minf(t[1], minf(t[4], t[7])) / 4000.0)
		var z1 := floori(maxf(t[1], maxf(t[4], t[7])) / 4000.0)
		for i in range(x0, x1 + 1):
			for j in range(z0, z1 + 1):
				var k := Vector2i(i, j)
				if not _kerbs.has(k):
					_kerbs[k] = []
				_kerbs[k].append(t)

# Barycentric interpolation of the exported kerb ramps, as in src/core/ground.js.
func _kerb_height(x: float, z: float) -> float:
	x *= 1000.0
	z *= 1000.0
	var key := Vector2i(floori(x / 4000.0), floori(z / 4000.0))
	if not _kerbs.has(key):
		return _curb
	for t: Array in _kerbs[key]:
		var ax: float = t[3] - t[0]
		var az: float = t[4] - t[1]
		var bx: float = t[6] - t[0]
		var bz: float = t[7] - t[1]
		var det := ax * bz - az * bx
		if det == 0.0:
			continue
		var u: float = ((x - t[0]) * bz - (z - t[1]) * bx) / det
		var v: float = ((z - t[1]) * ax - (x - t[0]) * az) / det
		if u >= 0.0 and v >= 0.0 and u + v <= 1.0:
			return ((1.0 - u - v) * t[2] + u * t[5] + v * t[8]) / 1000.0
	return _curb

func surface_at(x: float, z: float) -> String:
	if not _has_level_ground:
		return "road"
	if x < _shore:
		for pier: Dictionary in _river.get("piers", []):
			if x >= pier.minX and x <= pier.maxX and z >= pier.minZ and z <= pier.maxZ:
				return "sidewalk"
		return "water"
	for s in _streets:
		var ax: String = s.get("axis", "x")
		var from_v: float = s.get("from", 0.0)
		var to_v: float = s.get("to", 0.0)
		if ax == "x":
			if x < from_v - 0.01 or x > to_v + 0.01:
				continue
		elif z < from_v - 0.01 or z > to_v + 0.01:
			continue
		var d: float = absf(z - float(s["c"])) if ax == "x" else absf(x - float(s["c"]))
		if d <= float(s["half"]):
			return "road"
	for a in _alleys:
		if absf(x - float(a["c"])) <= float(a["half"]) and z >= float(a["from"]) and z <= float(a["to"]):
			return "alley"
	return "sidewalk"

## Matches src/core/ground.js, including continuation across the piers.
func grade_y(x: float, z: float) -> float:
	if terrain == null:
		return 0.0
	if not _bounds.is_empty():
		x = clampf(x, _bounds.minX, _bounds.maxX)
		z = clampf(z, _bounds.minZ, _bounds.maxZ)
	var y := terrain.height_at(x, z)
	if is_nan(y):
		push_error("Missing street grade in %s at %s, %s. Regenerate the terrain." % [terrain.region, x, z])
	return y

const DISH_X := [0.0, 0.28, 1.2, 2.5]
const DISH_Y := [-0.05, -0.034, -0.012, 0.0]

func _alley_offset(x: float, z: float) -> float:
	for a: Dictionary in _alleys:
		if absf(x - a.c) > a.half or z < a.from or z > a.to:
			continue
		var o := absf(x - a.c) * 2.5 / float(a.half)
		var up := maxf(0.0, 1.0 - minf(z - a.from, a.to - z) / 1.7)
		for i in range(1, DISH_X.size()):
			if o <= DISH_X[i]:
				var d := lerpf(DISH_Y[i - 1], DISH_Y[i], inverse_lerp(DISH_X[i - 1], DISH_X[i], o))
				return _curb * smoothstep(0.0, 1.0, up) + d * (1.0 - up)
	return 0.0

func ground_height(x: float, z: float) -> float:
	if ground_fn.is_valid():
		return ground_fn.call(x, z)
	var y := grade_y(x, z)
	if _has_level_ground:
		var s := surface_at(x, z)
		if s == "water":
			y = float(_river.get("waterY", _curb))
		elif s == "alley":
			if terrain != null:
				y += _alley_offset(x, z)
		elif s != "road":
			y += _kerb_height(x, z)
	for g in ground_rects:
		if x >= g.minX and x <= g.maxX and z >= g.minZ and z <= g.maxZ:
			y = maxf(y, float(g.y))
	for rp in ground_ramps:
		if x >= rp.minX and x <= rp.maxX and z >= rp.minZ and z <= rp.maxZ:
			var t: float = (z - rp.minZ) / (rp.maxZ - rp.minZ) if rp.axis == "z" else (x - rp.minX) / (rp.maxX - rp.minX)
			y = maxf(y, lerpf(rp.y_start, rp.y_end, t))
	return y

# ---- building ---------------------------------------------------------------------------------------
## b: {minX,maxX,minZ,maxZ, y0|minY, y1|maxY, tag, ref}. Returns the solid (pass to remove()).
func add_box(b: Dictionary) -> Solid:
	var o := Solid.new()
	o.minx = b.get("minX", 0.0)
	o.maxx = b.get("maxX", 0.0)
	o.minz = b.get("minZ", 0.0)
	o.maxz = b.get("maxZ", 0.0)
	o.y0 = b.get("y0", b.get("minY", 0.0))
	o.y1 = b.get("y1", b.get("maxY", 100.0))
	o.tag = b.get("tag", "building")
	o.ref = b.get("ref", null)
	o.id = _seq
	_seq += 1
	boxes.append(o)
	if o.tag == "building":
		building_count += 1
	if o.tag == "vehicle":
		moving.append(o)
	else:
		_grid_dirty = true
	return o

## c: {x,z,r, y0|minY, y1|maxY, tag, ref}
func add_circle(c: Dictionary) -> Solid:
	var o := Solid.new()
	o.is_box = false
	o.x = c.get("x", 0.0)
	o.z = c.get("z", 0.0)
	o.r = c.get("r", 0.2)
	o.y0 = c.get("y0", c.get("minY", 0.0))
	o.y1 = c.get("y1", c.get("maxY", 4.0))
	o.tag = c.get("tag", "pole")
	o.ref = c.get("ref", null)
	o.id = _seq
	_seq += 1
	circles.append(o)
	_grid_dirty = true
	return o

## Load godot/data/collision.json ({boxes:[{minX,minY,minZ,maxX,maxY,maxZ,tag}], circles:[{x,z,r,y0,y1,tag}]}).
## Returns the number of solids loaded, or -1 if the file is missing or invalid.
func load_json(path: String) -> int:
	if not FileAccess.file_exists(path):
		return -1
	var data: Variant = JSON.parse_string(FileAccess.get_file_as_string(path))
	if typeof(data) != TYPE_DICTIONARY:
		return -1
	var n := 0
	for b in data.get("boxes", []):
		add_box(b)
		n += 1
	for c in data.get("circles", []):
		add_circle(c)
		n += 1
	return n

func add_target(tag: String, ref: Variant, shape: Callable) -> Target:
	var t := Target.new()
	t.tag = tag
	t.ref = ref
	t.shape = shape
	targets.append(t)
	return t

func remove_target(t: Target) -> void:
	targets.erase(t)

func remove(o: Solid) -> void:
	if o.is_box and o.tag == "building" and boxes.has(o):
		building_count -= 1
	boxes.erase(o)
	circles.erase(o)
	if moving.has(o):
		moving.erase(o)
	else:
		_grid_dirty = true

## Once a frame: kept for API parity with src/main.js (moving boxes are not gridded here, so nothing to refile).
func tick() -> void:
	pass

# ---- grid -------------------------------------------------------------------------------------------
static func _key(ix: int, iz: int) -> int:
	return (ix + 32768) * 65536 + (iz + 32768)

func _build() -> void:
	_grid.clear()
	for b in boxes:
		if b.tag != "vehicle":
			_put(b, b.minx, b.maxx, b.minz, b.maxz)
	for c in circles:
		_put(c, c.x - c.r, c.x + c.r, c.z - c.r, c.z + c.r)
	_grid_dirty = false

func _put(o: Solid, x0: float, x1: float, z0: float, z1: float) -> void:
	for ix in range(floori(x0 / CELL), floori(x1 / CELL) + 1):
		for iz in range(floori(z0 / CELL), floori(z1 / CELL) + 1):
			var k := _key(ix, iz)
			var a: Array = _grid.get(k, [])
			if a.is_empty():
				_grid[k] = a
			a.append(o)

func _gather_moving(x0: float, x1: float, z0: float, z1: float) -> void:
	for o in moving:
		if o.maxx < x0 - MPAD or o.minx > x1 + MPAD or o.maxz < z0 - MPAD or o.minz > z1 + MPAD:
			continue
		if o.st != _stamp:
			o.st = _stamp
			_cand.append(o)

# every solid whose footprint may reach the rectangle, each once, in the order it was added
func _gather(x0: float, x1: float, z0: float, z1: float, with_moving: bool = true) -> Array[Solid]:
	if _grid_dirty:
		_build()
	_stamp += 1
	_cand.clear()
	for ix in range(floori(x0 / CELL), floori(x1 / CELL) + 1):
		for iz in range(floori(z0 / CELL), floori(z1 / CELL) + 1):
			var a: Array = _grid.get(_key(ix, iz), [])
			for o: Solid in a:
				if o.st != _stamp:
					o.st = _stamp
					_cand.append(o)
	if with_moving:
		_gather_moving(x0, x1, z0, z1)
	if _cand.size() > 1:
		_cand.sort_custom(func(p: Solid, q: Solid) -> bool: return p.id < q.id)
	return _cand

# the cells a ray crosses in plan (a 2D walk), gathering their solids
func _gather_ray(ox: float, oz: float, dx: float, dz: float, length: float) -> Array[Solid]:
	if _grid_dirty:
		_build()
	_stamp += 1
	_cand.clear()
	var ix := floori(ox / CELL)
	var iz := floori(oz / CELL)
	var ex := floori((ox + dx * length) / CELL)
	var ez := floori((oz + dz * length) / CELL)
	var sx := 1 if dx > 0.0 else -1
	var sz := 1 if dz > 0.0 else -1
	var tdx := CELL / absf(dx) if absf(dx) > 1e-9 else INF
	var tdz := CELL / absf(dz) if absf(dz) > 1e-9 else INF
	var tx := INF
	var tz := INF
	if absf(dx) > 1e-9:
		tx = ((float(ix + 1) * CELL - ox) if dx > 0.0 else (ox - float(ix) * CELL)) / absf(dx)
	if absf(dz) > 1e-9:
		tz = ((float(iz + 1) * CELL - oz) if dz > 0.0 else (oz - float(iz) * CELL)) / absf(dz)
	for n in 100000:
		var a: Array = _grid.get(_key(ix, iz), [])
		for o: Solid in a:
			if o.st != _stamp:
				o.st = _stamp
				_cand.append(o)
		if ix == ex and iz == ez:
			break
		if tx < tz:
			if tx > length:
				break
			tx += tdx
			ix += sx
		else:
			if tz > length:
				break
			tz += tdz
			iz += sz
	# moving boxes: the box round the whole ray (rays are short: bullets, sight lines)
	_gather_moving(minf(ox, ox + dx * length), maxf(ox, ox + dx * length), minf(oz, oz + dz * length), maxf(oz, oz + dz * length))
	return _cand

## The solids whose footprint may reach within r of (x, z), in the order added. The array is reused by the next query.
func near(x: float, z: float, r: float) -> Array[Solid]:
	return _gather(x - r, x + r, z - r, z + r)

## Push a circle (centre `pos` = (x, z), radius) out of all solids overlapping its height span [y+0.25, y+height].
## Returns a ResolveResult: hit, nx, nz (contact normal), tag, depth of the deepest contact, and the new `pos`.
func resolve_circle(pos: Vector2, radius: float, y: float = 0.0, height: float = 1.8) -> ResolveResult:
	var res := ResolveResult.new()
	var px: float = pos.x
	var pz: float = pos.y
	for iter in 2:
		var list := _gather(px - radius - 0.5, px + radius + 0.5, pz - radius - 0.5, pz + radius + 0.5)
		for b: Solid in list:
			if not b.is_box:
				continue
			if b.y1 <= y + 0.25 or b.y0 >= y + height:
				continue
			var cx := maxf(b.minx, minf(px, b.maxx))
			var cz := maxf(b.minz, minf(pz, b.maxz))
			var dx := px - cx
			var dz := pz - cz
			var d2 := dx * dx + dz * dz
			if d2 >= radius * radius:
				continue
			var pen: float
			var ux: float
			var uz: float
			if d2 > 1e-9:
				var d := sqrt(d2)
				pen = radius - d
				ux = dx / d
				uz = dz / d
			else:
				# centre is inside the box: leave by the nearest face
				var l := px - b.minx
				var r := b.maxx - px
				var t := pz - b.minz
				var bt := b.maxz - pz
				var m := minf(minf(l, r), minf(t, bt))
				if m == l:
					ux = -1.0
					uz = 0.0
				elif m == r:
					ux = 1.0
					uz = 0.0
				elif m == t:
					ux = 0.0
					uz = -1.0
				else:
					ux = 0.0
					uz = 1.0
				pen = m + radius
			px += ux * pen
			pz += uz * pen
			res.hit = true
			if pen > res.depth:
				res.depth = pen
				res.nx = ux
				res.nz = uz
				res.tag = b.tag
		# circles after boxes, as in the JS: a pole is pushed out of after the walls
		for c: Solid in list:
			if c.is_box or c.y1 <= y + 0.25 or c.y0 >= y + height:
				continue
			var dx := px - c.x
			var dz := pz - c.z
			var rr := radius + c.r
			var d2 := dx * dx + dz * dz
			if d2 >= rr * rr:
				continue
			var d := sqrt(d2)
			if d == 0.0:
				d = 1e-4
			var pen := rr - d
			px += (dx / d) * pen
			pz += (dz / d) * pen
			res.hit = true
			if pen > res.depth:
				res.depth = pen
				res.nx = dx / d
				res.nz = dz / d
				res.tag = c.tag
	res.pos = Vector2(px, pz)
	return res

# First above-to-below crossing. Use short steps along the ground, then refine
# just the crossing interval. The vertical case needs only one height lookup.
func _ground_distance(o: Vector3, d: Vector3, limit: float) -> float:
	var horizontal := Vector2(d.x, d.z).length()
	if horizontal < 1e-6:
		return (ground_height(o.x, o.z) - o.y) / d.y if d.y < 0.0 else -1.0
	if o.y <= ground_height(o.x, o.z):
		return -1.0
	var stride := minf(2.0, 1.0 / horizontal)
	var lo := 0.0
	while lo < limit:
		var hi := minf(limit, lo + stride)
		if o.y + hi * d.y <= ground_height(o.x + hi * d.x, o.z + hi * d.z):
			for i in 12:
				var t := (lo + hi) * 0.5
				if o.y + t * d.y > ground_height(o.x + t * d.x, o.z + t * d.z):
					lo = t
				else:
					hi = t
			return hi
		lo = hi
	return -1.0

## Ray against the ground, static solids and dynamic targets. dir normalised.
## Returns {} for no hit, else {dist, point, normal, tag, ref, kind: "ground"|"box"|"circle"|"target"}.
## opts: {static_only, no_ground, ignore_ref, ignore: Callable(Solid)->bool}
func raycast(origin: Vector3, dir: Vector3, max_dist: float = 200.0, opts: Dictionary = {}) -> Dictionary:
	var best := max_dist
	var found := false
	var o_n := Vector3.ZERO
	var o_tag := ""
	var o_ref: Variant = null
	var o_kind := ""
	if not opts.get("no_ground", false):
		var t := _ground_distance(origin, dir, best)
		if t > 0.0 and t < best:
			best = t
			found = true
			o_n = Vector3.UP
			o_tag = "ground"
			o_kind = "ground"
	var hl := Vector2(dir.x, dir.z).length()
	var ign: Callable = opts.get("ignore", Callable())
	var list := _gather_ray(origin.x, origin.z, dir.x / hl if hl > 1e-9 else 0.0, dir.z / hl if hl > 1e-9 else 0.0, best * hl + 1.0)
	var o_arr := [origin.x, origin.y, origin.z]
	var d_arr := [dir.x, dir.y, dir.z]
	for b: Solid in list:
		if ign.is_valid() and ign.call(b):
			continue
		if not b.is_box:
			var ct := _cyl_t(origin, dir, b.x, b.z, b.r, b.y0, b.y1, best)
			if ct > 0.0:
				best = ct
				found = true
				var px := origin.x + dir.x * ct - b.x
				var pz := origin.z + dir.z * ct - b.z
				var l := maxf(sqrt(px * px + pz * pz), 1e-9)
				o_n = Vector3(px / l, 0, pz / l)
				o_tag = b.tag
				o_ref = b.ref
				o_kind = "circle"
			continue
		var mins := [b.minx, b.y0, b.minz]
		var maxs := [b.maxx, b.y1, b.maxz]
		var t0 := 0.0
		var t1 := best
		var axis := -1
		var sign_v := 0.0
		var miss := false
		for a in 3:
			if absf(d_arr[a]) < 1e-9:
				if o_arr[a] < mins[a] or o_arr[a] > maxs[a]:
					miss = true
					break
				continue
			var ta: float = (mins[a] - o_arr[a]) / d_arr[a]
			var tb: float = (maxs[a] - o_arr[a]) / d_arr[a]
			var s := -1.0
			if ta > tb:
				var tmp := ta
				ta = tb
				tb = tmp
				s = 1.0
			if ta > t0:
				t0 = ta
				axis = a
				sign_v = s
			if tb < t1:
				t1 = tb
			if t0 > t1:
				miss = true
				break
		if miss or axis < 0 or t0 <= 0.0 or t0 >= best:
			continue
		best = t0
		found = true
		o_n = Vector3(sign_v if axis == 0 else 0.0, sign_v if axis == 1 else 0.0, sign_v if axis == 2 else 0.0)
		o_tag = b.tag
		o_ref = b.ref
		o_kind = "box"
	if not opts.get("static_only", false):
		var ignore_ref: Variant = opts.get("ignore_ref", null)
		for t in targets:
			if ignore_ref != null and t.ref == ignore_ref:
				continue
			var s: Dictionary = t.shape.call()
			if s.is_empty():
				continue
			var ct := _cyl_t(origin, dir, s.x, s.z, s.r, s.y0, s.y1, best)
			if ct > 0.0:
				best = ct
				found = true
				var px: float = origin.x + dir.x * ct - s.x
				var pz: float = origin.z + dir.z * ct - s.z
				var l := maxf(sqrt(px * px + pz * pz), 1e-9)
				o_n = Vector3(px / l, 0, pz / l)
				o_tag = t.tag
				o_ref = t.ref
				o_kind = "target"
	if not found:
		return {}
	return {"dist": best, "point": origin + dir * best, "normal": o_n, "tag": o_tag, "ref": o_ref, "kind": o_kind}

# ray distance to a vertical cylinder, or -1 (no hit nearer than `best`)
static func _cyl_t(origin: Vector3, dir: Vector3, cx: float, cz: float, r: float, y0: float, y1: float, best: float) -> float:
	var ox := origin.x - cx
	var oz := origin.z - cz
	var a := dir.x * dir.x + dir.z * dir.z
	if a < 1e-9:
		return -1.0
	var bq := 2.0 * (ox * dir.x + oz * dir.z)
	var cq := ox * ox + oz * oz - r * r
	var disc := bq * bq - 4.0 * a * cq
	if disc < 0.0:
		return -1.0
	var t := (-bq - sqrt(disc)) / (2.0 * a)
	if t <= 0.0 or t >= best:
		return -1.0
	var y := origin.y + dir.y * t
	if y < y0 or y > y1:
		return -1.0
	return t

## True if nothing static blocks the straight segment a -> b.
func line_of_sight(a: Vector3, b: Vector3) -> bool:
	var d := b - a
	var length := d.length()
	if length < 1e-6:
		return true
	return raycast(a, d / length, length, {"static_only": true, "no_ground": true}).is_empty()
