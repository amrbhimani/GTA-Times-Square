class_name WeaponIcons
extends RefCounted
## Flat side-on silhouettes of the eight weapons (the JS draws them from each model's outline; the models are not ported yet,
## so these are drawn by hand on a 100 x 50 grid, muzzle to the right). Used by the HUD's weapon box and the weapon wheel.
## WeaponIcons.draw(canvas_item, "pistol", Rect2(...), color)

const W := 100.0
const H := 50.0

static func _p(a: Array) -> PackedVector2Array:
	var out := PackedVector2Array()
	for i in range(0, a.size(), 2):
		out.append(Vector2(float(a[i]), float(a[i + 1])))
	return out

## each icon: list of shapes. ["p", [x, y, x, y, ...]] polygon, ["c", x, y, r] disc
static func shapes(id: String) -> Array:
	match id:
		"pistol":
			return [["p", [18, 14, 80, 14, 80, 26, 54, 26, 50, 46, 33, 46, 36, 26, 18, 26]], ["p", [42, 26, 54, 26, 52, 33, 44, 33]]]
		"launcher":
			return [["p", [2, 13, 78, 13, 96, 8, 96, 32, 78, 27, 2, 27]], ["p", [34, 27, 46, 27, 42, 46, 31, 46]], ["p", [52, 8, 66, 8, 66, 13, 52, 13]], ["p", [0, 10, 10, 10, 10, 30, 0, 30]]]
		"shotgun":
			return [["p", [0, 20, 22, 22, 36, 22, 36, 31, 12, 42, 0, 38]], ["p", [36, 20, 70, 20, 70, 30, 36, 31]], ["p", [70, 21, 98, 21, 98, 26, 70, 26]], ["p", [56, 28, 78, 28, 78, 34, 56, 34]], ["p", [38, 31, 48, 31, 44, 45, 35, 45]]]
		"rifle":
			return [["p", [0, 18, 24, 20, 38, 20, 38, 30, 14, 42, 0, 38]], ["p", [38, 18, 68, 18, 68, 29, 38, 30]], ["p", [68, 20, 98, 20, 98, 25, 68, 25]], ["p", [46, 29, 58, 29, 60, 46, 49, 46]], ["p", [38, 30, 48, 30, 44, 44, 35, 44]], ["p", [48, 13, 66, 13, 66, 18, 48, 18]]]
		"sniper":
			return [["p", [0, 20, 22, 22, 36, 22, 36, 32, 12, 42, 0, 38]], ["p", [36, 20, 62, 20, 62, 30, 36, 31]], ["p", [62, 22, 99, 22, 99, 26, 62, 26]], ["p", [34, 10, 64, 10, 64, 16, 34, 16]], ["p", [40, 16, 44, 16, 44, 20, 40, 20]], ["p", [56, 16, 60, 16, 60, 20, 56, 20]], ["p", [38, 31, 48, 31, 44, 45, 35, 45]], ["p", [78, 26, 84, 26, 90, 40, 86, 40]]]
		"knife":
			return [["p", [34, 20, 98, 24, 98, 25, 42, 32, 34, 31]], ["p", [4, 21, 34, 20, 34, 31, 4, 30]], ["p", [32, 17, 37, 17, 37, 34, 32, 34]]]
		"fists":
			return [["p", [24, 18, 62, 14, 74, 18, 76, 34, 66, 38, 30, 40, 22, 30]], ["c", 62, 18, 6.0], ["c", 70, 22, 5.5], ["c", 73, 29, 5.5], ["p", [10, 22, 26, 22, 26, 36, 10, 36]]]
		"grenade":
			return [["c", 50, 29, 15.0], ["p", [44, 6, 56, 6, 56, 15, 44, 15]], ["p", [56, 8, 78, 8, 78, 12, 56, 13]], ["p", [34, 10, 44, 10, 44, 14, 34, 14]]]
	return [["p", [20, 15, 80, 15, 80, 35, 20, 35]]]

## Draw the icon inside `r` (it keeps the 2:1 shape, centred) with its colour. `outline` adds a dark edge.
static func draw(ci: CanvasItem, id: String, r: Rect2, color: Color, outline: Color = Color(0, 0, 0, 0)) -> void:
	var s := minf(r.size.x / W, r.size.y / H)
	var org := r.position + (r.size - Vector2(W, H) * s) * 0.5
	for sh: Array in shapes(id):
		if sh[0] == "p":
			var pts := _p(sh[1])
			for i in pts.size():
				pts[i] = org + pts[i] * s
			ci.draw_colored_polygon(pts, color)
			if outline.a > 0.0:
				var e := pts.duplicate()
				e.append(pts[0])
				ci.draw_polyline(e, outline, 1.2, true)
		else:
			var c := org + Vector2(float(sh[1]), float(sh[2])) * s
			ci.draw_circle(c, float(sh[3]) * s, color)
