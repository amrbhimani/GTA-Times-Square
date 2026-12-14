class_name CamCollision
extends RefCounted
## Port of src/game/camcol.js. The third-person and chase cameras are kept out of the world with a swept sphere
## (radius CAM_R, larger than the corner of the near plane, so the near plane can never cut a surface), tested against
## the colliders the world already registers plus camera-only volumes:
##   awnings, marquees and shop signs: a band 1.5 m deep along every building face, 2.3 to 3.6 m up
##   hedges and low clutter: props lower than a metre count 0.9 m taller for the camera
## Poles, hydrants and other thin uprights (radius under 0.3 m) do not pull the camera in when they pass between it
## and the lead; the camera is only pushed off them if it would end up inside one.
## Works on axis-aligned boxes and vertical cylinders; only the solids near the lens are looked at (the CollisionWorld grid).
## Fading characters that the lens enters (fade()) waits for the characters phase: it calls the `hide_near` Callable if set.

const CAM_R := 0.24
const FADE_D := 0.6
const THIN := 0.3
const NEAR_R := 14.0

class Box extends RefCounted:
	var minx: float
	var maxx: float
	var minz: float
	var maxz: float
	var y0: float
	var y1: float

var world: CollisionWorld
var bands_world: CollisionWorld = null
var _built_for: int = -1
var boxes: Array[Box] = []
var cyl: Array[CollisionWorld.Solid] = []
var thin: Array[CollisionWorld.Solid] = []
## optional: Callable(cam_pos: Vector3) called every frame so the characters module can hide people the lens enters
var hide_near: Callable = Callable()

func _init(p_world: CollisionWorld) -> void:
	world = p_world

# camera-only bands in front of every building face (built once, and again if the world gained or lost buildings)
func _build_bands() -> void:
	bands_world = CollisionWorld.new()
	var d := 1.5
	for b in world.boxes:
		if b.tag != "building" or b.y1 - b.y0 < 5.0:
			continue
		var base := world.grade_y((b.minx + b.maxx) / 2.0, (b.minz + b.maxz) / 2.0)
		var y0 := base + 2.3
		var y1 := base + 3.6
		for r in [[b.minx, b.maxx, b.minz - d, b.minz], [b.minx, b.maxx, b.maxz, b.maxz + d],
				[b.minx - d, b.minx, b.minz, b.maxz], [b.maxx, b.maxx + d, b.minz, b.maxz]]:
			bands_world.add_box({"minX": r[0], "maxX": r[1], "minZ": r[2], "maxZ": r[3], "y0": y0, "y1": y1, "tag": "band"})
	_built_for = world.building_count

func _add_box(minx: float, maxx: float, minz: float, maxz: float, y0: float, y1: float) -> void:
	var o := Box.new()
	o.minx = minx
	o.maxx = maxx
	o.minz = minz
	o.maxz = maxz
	o.y0 = y0
	o.y1 = y1
	boxes.append(o)

## the solids within NEAR_R of a point, as the camera sees them. ignore_ref: a collider's ref to leave out (the car being followed)
func gather(x: float, z: float, ignore_ref: Variant = null) -> void:
	if _built_for != world.building_count:
		_build_bands()
	boxes.clear()
	cyl.clear()
	thin.clear()
	for b in world.near(x, z, NEAR_R + 4.0):
		if b.is_box:
			if not (x > b.minx - NEAR_R and x < b.maxx + NEAR_R and z > b.minz - NEAR_R and z < b.maxz + NEAR_R):
				continue
			if ignore_ref != null and b.ref == ignore_ref:
				continue
			var low: bool = b.y1 - b.y0 < 1.0 and b.maxx - b.minx < 3.2 and b.maxz - b.minz < 3.2 and b.tag != "vehicle"
			_add_box(b.minx, b.maxx, b.minz, b.maxz, b.y0, b.y1 + 0.9 if low else b.y1)
		else:
			if absf(b.x - x) > NEAR_R or absf(b.z - z) > NEAR_R:
				continue
			if b.r < THIN:
				thin.append(b)
			else:
				cyl.append(b)
	for b in bands_world.near(x, z, NEAR_R + 4.0):
		_add_box(b.minx, b.maxx, b.minz, b.maxz, b.y0, b.y1)

## first contact of a sphere of radius r moving from o along unit d, within length (INF if none). A box or cylinder that
## already holds the start is ignored (the start is the lead's head or shoulder, outside by construction).
func sweep(o: Vector3, d: Vector3, length: float, r: float) -> float:
	var best := length
	var oa := [o.x, o.y, o.z]
	var da := [d.x, d.y, d.z]
	for b in boxes:
		var mn := [b.minx - r, b.y0 - r, b.minz - r]
		var mx := [b.maxx + r, b.y1 + r, b.maxz + r]
		var t0 := 0.0
		var t1 := best
		var axis := -1
		var miss := false
		for a in 3:
			if absf(da[a]) < 1e-9:
				if oa[a] < mn[a] or oa[a] > mx[a]:
					miss = true
					break
				continue
			var ta: float = (mn[a] - oa[a]) / da[a]
			var tb: float = (mx[a] - oa[a]) / da[a]
			if ta > tb:
				var q := ta
				ta = tb
				tb = q
			if ta > t0:
				t0 = ta
				axis = a
			if tb < t1:
				t1 = tb
			if t0 > t1:
				miss = true
				break
		if not miss and axis >= 0 and t0 > 0.0 and t0 < best:
			best = t0
	for c in cyl:
		var ox := o.x - c.x
		var oz := o.z - c.z
		var a2 := d.x * d.x + d.z * d.z
		var rr := c.r + r
		if a2 < 1e-9:
			continue
		var bq := 2.0 * (ox * d.x + oz * d.z)
		var cq := ox * ox + oz * oz - rr * rr
		if cq < 0.0:
			continue
		var disc := bq * bq - 4.0 * a2 * cq
		if disc < 0.0:
			continue
		var t := (-bq - sqrt(disc)) / (2.0 * a2)
		if t <= 0.0 or t >= best:
			continue
		var y := o.y + d.y * t
		if y < c.y0 - r or y > c.y1 + r:
			continue
		best = t
	return best

## push a camera position off thin uprights it would sit inside (horizontally); returns the new position
func push_thin(p: Vector3, r: float) -> Vector3:
	for c in thin:
		if p.y < c.y0 - r or p.y > c.y1 + r:
			continue
		var dx := p.x - c.x
		var dz := p.z - c.z
		var d := sqrt(dx * dx + dz * dz)
		var rr := c.r + r
		if d < rr:
			var k := rr / d if d > 1e-4 else 0.0
			p.x = c.x + (dx * k if d > 1e-4 else rr)
			p.z = c.z + (dz * k if d > 1e-4 else 0.0)
	return p

## is a point inside any gathered solid (inflated by r)?
func inside(p: Vector3, r: float) -> bool:
	for b in boxes:
		if p.x > b.minx - r and p.x < b.maxx + r and p.z > b.minz - r and p.z < b.maxz + r and p.y > b.y0 - r and p.y < b.y1 + r:
			return true
	for c in cyl:
		if p.y > c.y0 - r and p.y < c.y1 + r and Vector2(p.x - c.x, p.z - c.z).length() < c.r + r:
			return true
	return false

## hide people the lens is about to enter (characters phase hooks in through hide_near)
func fade(cam_pos: Vector3) -> void:
	if hide_near.is_valid():
		hide_near.call(cam_pos)
