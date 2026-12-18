class_name CityMap
extends RefCounted
## Port of drawMap() in src/game/hud.js: the whole city drawn once into a picture (MAP_PPM pixels a metre) that the radar and the
## pause map lay under their plates. Streets, alleys, lots (buildings), the river and piers, in the Times Square brand colours.
## Build it once: `var map := CityMap.new(); map.build(host_node, level_dict)`; `map.texture` is ready a frame later.
## x0 / z0 / w / h are the picture's rectangle in world metres.

const MAP_PPM := 2.0
const PAD := 120.0

var texture: Texture2D
var x0: float = 0.0
var z0: float = 0.0
var w: float = 1.0
var h: float = 1.0
var level: Dictionary = {}
var viewport: SubViewport

class Painter extends Control:
	var level: Dictionary
	var x0: float
	var z0: float
	var x1: float
	var z1: float

	func _draw() -> void:
		var L := level
		var B: Dictionary = L.bounds
		var R: Variant = L.get("river")
		draw_set_transform(Vector2(-x0 * CityMap.MAP_PPM, -z0 * CityMap.MAP_PPM), 0.0, Vector2(CityMap.MAP_PPM, CityMap.MAP_PPM))
		draw_rect(Rect2(B.minX, B.minZ, B.maxX - B.minX, B.maxZ - B.minZ), Color("#34383a"))
		if R != null:
			draw_rect(Rect2(x0, z0, float(R.shore) - x0, z1 - z0), Color("#293c48"))
		var road := Color("#909697")
		var streets: Array = L.streets
		for s: Dictionary in streets:
			var lw: float = float(s.half) * 2.0 + float(s.get("sidewalk", 0.0)) * 0.8
			if s.axis == "x":
				draw_line(Vector2(s.from, s.c), Vector2(s.to, s.c), road, lw)
			else:
				draw_line(Vector2(s.c, s.from), Vector2(s.c, s.to), road, lw)
		# the streets go on beyond the level a little (the backdrop's city), but not into the river
		for s: Dictionary in streets:
			var lw2: float = float(s.half) * 2.0
			if s.axis == "z":
				draw_line(Vector2(s.c, z0), Vector2(s.c, B.minZ), road, lw2)
				draw_line(Vector2(s.c, B.maxZ), Vector2(s.c, z1), road, lw2)
			elif float(s.to) >= float(B.maxX) - 1.0:
				draw_line(Vector2(B.maxX, s.c), Vector2(x1, s.c), road, lw2)
		# Broadway: the diagonal (the JS draws bw.mid(-400) -> bw.mid(400); the exporter gives a line if it could)
		var bw: Variant = L.get("broadway")
		if bw is Dictionary and (bw as Dictionary).has("from") and (bw as Dictionary).has("to"):
			var a: Array = bw.from
			var b: Array = bw.to
			draw_line(Vector2(a[0], a[1]), Vector2(b[0], b[1]), road, 16.0)
		if R != null:
			for p: Dictionary in R.piers:
				draw_rect(Rect2(p.minX, p.minZ, float(p.maxX) - float(p.minX), float(p.maxZ) - float(p.minZ)), Color(0.957, 0.945, 0.918, 0.30))
			var park: Dictionary = R.park
			draw_rect(Rect2(park.minX, park.minZ, float(park.maxX) - float(park.minX), float(park.maxZ) - float(park.minZ)), Color(0.957, 0.945, 0.918, 0.16))
		for p: Dictionary in L.get("parks", []):
			draw_rect(Rect2(p.minX, p.minZ, float(p.maxX) - float(p.minX), float(p.maxZ) - float(p.minZ)), Color("#45604e"))
		var alley := Color(0.957, 0.945, 0.918, 0.18)
		for a: Dictionary in L.get("alleys", []):
			draw_line(Vector2(a.c, a.from), Vector2(a.c, a.to), alley, float(a.half) * 2.0)
		var lot_fill := Color("#44484a")
		var lot_edge := Color("#292d2f")
		for l: Dictionary in L.lots:
			var pts := PackedVector2Array()
			if l.has("poly"):
				for q: Array in l.poly:
					pts.append(Vector2(q[0], q[1]))
			else:
				pts = PackedVector2Array([Vector2(l.minX, l.minZ), Vector2(l.maxX, l.minZ), Vector2(l.maxX, l.maxZ), Vector2(l.minX, l.maxZ)])
			if pts.size() >= 3:
				draw_colored_polygon(pts, lot_fill)
				var edge := pts.duplicate()
				edge.append(pts[0])
				draw_polyline(edge, lot_edge, 0.6)
		if R != null and (R as Dictionary).get("carrier") != null:
			var k: Dictionary = R.carrier
			draw_rect(Rect2(float(k.x) - float(k.length) / 2.0, float(k.z) - float(k.beam) / 2.0, k.length, k.beam), Color(0.588, 0.612, 0.635, 0.95))

func build(host: Node, p_level: Dictionary) -> void:
	level = p_level
	var B: Dictionary = level.bounds
	var R: Variant = level.get("river")
	var minx := float(B.minX)
	if R != null:
		for p: Dictionary in R.piers:
			minx = minf(minx, float(p.minX))
	x0 = minx - PAD
	var x1 := float(B.maxX) + PAD
	z0 = float(B.minZ) - PAD
	var z1 := float(B.maxZ) + PAD
	w = x1 - x0
	h = z1 - z0
	viewport = SubViewport.new()
	viewport.name = "CityMapViewport"
	viewport.size = Vector2i(ceili(w * MAP_PPM), ceili(h * MAP_PPM))
	viewport.transparent_bg = false
	viewport.disable_3d = true
	viewport.render_target_update_mode = SubViewport.UPDATE_ONCE
	var painter := Painter.new()
	painter.level = level
	painter.x0 = x0
	painter.z0 = z0
	painter.x1 = x1
	painter.z1 = z1
	painter.size = Vector2(viewport.size)
	viewport.add_child(painter)
	host.add_child(viewport)
	texture = viewport.get_texture()

## A small stand-in level (a few streets and blocks) for scenes without godot/data/level.json
static func fallback_level() -> Dictionary:
	var streets: Array = []
	var lots: Array = []
	for i in 5:
		streets.append({"name": "%dth Ave" % (7 + i), "axis": "z", "c": -400.0 + i * 130.0, "half": 9.0, "sidewalk": 6.0, "from": -300.0, "to": 300.0})
	for j in 6:
		streets.append({"name": "W %dnd St" % (38 + j * 2), "axis": "x", "c": -250.0 + j * 100.0, "half": 8.0, "sidewalk": 5.0, "from": -460.0, "to": 140.0})
	for i in 4:
		for j in 5:
			lots.append({"minX": -380.0 + i * 130.0, "maxX": -300.0 + i * 130.0, "minZ": -235.0 + j * 100.0, "maxZ": -165.0 + j * 100.0})
	return {"name": "Test City", "bounds": {"minX": -470.0, "maxX": 150.0, "minZ": -310.0, "maxZ": 310.0}, "streets": streets, "lots": lots, "alleys": [], "trueNorth": [0, -1], "spawn": {}}
