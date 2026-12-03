class_name Nav
extends RefCounted
## Navigation derived from level data (src/game/nav.js): a graph with a node at every crossing of an x-axis street and a
## z-axis street, edges along each street between neighbouring crossings, and sidewalk loops round each block for
## pedestrians. Nothing here is specific to one level.

class NavNode extends RefCounted:
	var id: int = 0
	var x: float = 0.0
	var z: float = 0.0
	var sx: Dictionary   # the z-axis street (constant x)
	var sz: Dictionary   # the x-axis street (constant z)
	var edges: Array = []   # [{to: NavNode, street: Dictionary, len: float}]

var nodes: Array[NavNode] = []
## [{block: String, pts: Array[Vector2]}] (x, z)
var loops: Array = []

## The graph's edges point at neighbouring nodes in both directions (reference cycles): cut them when the game ends.
func dispose() -> void:
	for n in nodes:
		n.edges.clear()
	nodes.clear()
	loops.clear()

func build(level: Dictionary) -> void:
	nodes.clear()
	loops.clear()
	var xs: Array = []
	var zs: Array = []
	for s in level["streets"]:
		if s["axis"] == "z":
			xs.append(s)
		else:
			zs.append(s)
	var by_key: Dictionary = {}
	for sx in xs:
		for sz in zs:
			var n := NavNode.new()
			n.id = nodes.size()
			n.x = sx["c"]
			n.z = sz["c"]
			n.sx = sx
			n.sz = sz
			nodes.append(n)
			by_key[str(sx["id"], "|", sz["id"])] = n
	var sorted_x := xs.duplicate()
	var sorted_z := zs.duplicate()
	sorted_x.sort_custom(func(a: Dictionary, b: Dictionary) -> bool: return a["c"] < b["c"])
	sorted_z.sort_custom(func(a: Dictionary, b: Dictionary) -> bool: return a["c"] < b["c"])
	for sz in sorted_z:
		for i in sorted_x.size() - 1:
			_link(by_key[str(sorted_x[i]["id"], "|", sz["id"])], by_key[str(sorted_x[i + 1]["id"], "|", sz["id"])], sz)
	for sx in sorted_x:
		for i in sorted_z.size() - 1:
			_link(by_key[str(sx["id"], "|", sorted_z[i]["id"])], by_key[str(sx["id"], "|", sorted_z[i + 1]["id"])], sx)
	# Sidewalk centre-line loops around each block, for pedestrians.
	var pl: Dictionary = level["playable"]
	var m := 2.2   # metres out from the building line
	for b in level.get("blocks", []):
		var x0: float = b["minX"] - m
		var x1: float = b["maxX"] + m
		var z0: float = b["minZ"] - m
		var z1: float = b["maxZ"] + m
		var pts: Array[Vector2] = [Vector2(x0, z0), Vector2(x1, z0), Vector2(x1, z1), Vector2(x0, z1)]
		var ok := true
		for p in pts:
			if not (p.x > pl["minX"] + 4 and p.x < pl["maxX"] - 4 and p.y > pl["minZ"] + 4 and p.y < pl["maxZ"] - 4):
				ok = false
		if ok:
			loops.append({"block": b["id"], "pts": pts})

func _link(a: NavNode, b: NavNode, street: Dictionary) -> void:
	var len := Vector2(a.x - b.x, a.z - b.z).length()
	a.edges.append({"to": b, "street": street, "len": len})
	b.edges.append({"to": a, "street": street, "len": len})

func nearest_node(x: float, z: float) -> NavNode:
	var best: NavNode = null
	var bd := INF
	for n in nodes:
		var d := (n.x - x) * (n.x - x) + (n.z - z) * (n.z - z)
		if d < bd:
			bd = d
			best = n
	return best

## Shortest node path (Dijkstra; the graph is tiny). Returns [from, ..., to], or [from, to] when unreachable.
func route(from: NavNode, to: NavNode) -> Array[NavNode]:
	var dist: Dictionary = {}
	var prev: Dictionary = {}
	var open: Array[NavNode] = []
	for n in nodes:
		dist[n] = INF
		open.append(n)
	dist[from] = 0.0
	while not open.is_empty():
		var u: NavNode = null
		var ud := INF
		for n in open:
			var d: float = dist[n]
			if d < ud:
				ud = d
				u = n
		if u == null or u == to:
			break
		open.erase(u)
		for e in u.edges:
			var nd: float = ud + float(e["len"])
			if nd < float(dist[e["to"]]):
				dist[e["to"]] = nd
				prev[e["to"]] = u
	var path: Array[NavNode] = []
	var c: NavNode = to
	while c != null:
		path.push_front(c)
		c = prev.get(c, null)
	if path[0] == from:
		return path
	var fallback: Array[NavNode] = [from, to]
	return fallback

## The point a car should aim for when driving from node a toward node b: on the right-hand lane of the connecting
## street, fraction t of the way along. Returns Vector2 (x, z).
func lane_point(a: NavNode, b: NavNode, t: float) -> Vector2:
	var dx := signf(b.x - a.x)
	var dz := signf(b.z - a.z)
	var street: Variant = null
	for e in a.edges:
		if e["to"] == b:
			street = e["street"]
			break
	var off := 1.75
	if street != null:
		var lanes: Array = street["lanes"]
		off = 1.65 if absf(float(lanes[lanes.size() - 1])) > 3.0 else 1.75
	# right-hand side of travel direction (dx, dz) is (-dz, dx) in x/z with +Z south
	return Vector2(a.x + (b.x - a.x) * t - dz * off, a.z + (b.z - a.z) * t + dx * off)
