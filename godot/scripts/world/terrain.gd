class_name Terrain
extends RefCounted
## The street-grade terrain: the height of the real ground anywhere in a level's region.
## Port of src/core/terrain.js (parseTerrain, gridHeight) with the same arithmetic in the same order, so the browser
## and Godot put the ground at the same height: tools/test/terrain.test.mjs runs both on the same points.
## The asset is made by `pnpm city:generate` (tools/citydata/README.md, "The terrain asset") into
## public/assets/world/terrain and copied to res://assets/world/terrain by `pnpm godot:assets`.

const SCHEMA := 1

var region: String
var x0: float
var z0: float
var cell: float
var cols: int
var rows: int
var max_x: float
var max_z: float
var _no_data: int
var _bytes: PackedByteArray   # int16 little-endian centimetres, row-major (x fastest)

## The terrain a level names (level.json `terrain.src`, its browser path under /assets/), or null when it names none.
## When it names one that cannot be loaded this reports why (push_error) and returns null: the caller must stop.
static func for_level(level: Dictionary) -> Terrain:
	var t: Dictionary = level.get("terrain", {})
	if t.is_empty():
		return null
	var src := String(t.get("src", ""))
	if not src.begins_with("/assets/"):
		return _fail("level.json terrain.src \"%s\" is not under /assets/" % src)
	return from_file("res://" + src.trim_prefix("/"))

## A terrain from its header (.json) and the heights file it names beside it. Checks everything parseTerrain checks,
## and the heights' SHA-256 against the header. Returns null after push_error on any failure.
static func from_file(header_path: String) -> Terrain:
	if not FileAccess.file_exists(header_path):
		return _fail("%s is missing (run \"pnpm city:generate\" and \"pnpm godot:assets\")" % header_path)
	var h: Variant = JSON.parse_string(FileAccess.get_file_as_string(header_path))
	if not h is Dictionary:
		return _fail("%s is not a JSON object" % header_path)
	if int(h.get("schemaVersion", -1)) != SCHEMA:
		return _fail("%s: schema %s, this game reads %d (regenerate it with \"pnpm city:generate\")" % [header_path, h.get("schemaVersion"), SCHEMA])
	if h.get("encoding") != "int16le-cm":
		return _fail("%s: unknown encoding \"%s\"" % [header_path, h.get("encoding")])
	for k in ["x0", "z0", "cellM", "cols", "rows", "noData"]:
		if not (h.get(k) is float or h.get(k) is int):
			return _fail("%s: no number \"%s\"" % [header_path, k])
	var o := Terrain.new()
	o.region = String(h.get("region", "?"))
	o.x0 = float(h.x0)
	o.z0 = float(h.z0)
	o.cell = float(h.cellM)
	o.cols = int(h.cols)
	o.rows = int(h.rows)
	o._no_data = int(h.noData)
	if not (o.cell > 0.0 and o.cols >= 2 and o.rows >= 2 and float(o.cols) == float(h.cols) and float(o.rows) == float(h.rows) and float(o._no_data) == float(h.noData)):
		return _fail("%s: bad grid cellM=%s cols=%s rows=%s noData=%s" % [header_path, h.cellM, h.cols, h.rows, h.noData])
	var bin_path := header_path.get_base_dir().path_join(String(h.get("bin", "")))
	if not FileAccess.file_exists(bin_path):
		return _fail("%s is missing (run \"pnpm city:generate\" and \"pnpm godot:assets\")" % bin_path)
	if FileAccess.get_sha256(bin_path) != String(h.get("binSha256", "")):
		return _fail("%s does not match its header %s (regenerate both with \"pnpm city:generate\", then \"pnpm godot:assets\")" % [bin_path, header_path])
	o._bytes = FileAccess.get_file_as_bytes(bin_path)
	if o._bytes.size() != o.cols * o.rows * 2:
		return _fail("%s: %d bytes of heights, the header needs %d" % [bin_path, o._bytes.size(), o.cols * o.rows * 2])
	o.max_x = o.x0 + (o.cols - 1) * o.cell
	o.max_z = o.z0 + (o.rows - 1) * o.cell
	return o

## The game y of the ground at (x, z) in metres (bilinear between the 4 grid nodes around it), or NAN where the survey
## does not reach: outside the grid, or in a cell with a node without data. Test with is_nan().
func height_at(x: float, z: float) -> float:
	var fx := (x - x0) / cell
	var fz := (z - z0) / cell
	if not (fx >= 0.0 and fz >= 0.0 and fx <= cols - 1 and fz <= rows - 1):
		return NAN
	var c := mini(int(floor(fx)), cols - 2)
	var r := mini(int(floor(fz)), rows - 2)
	var u := fx - c
	var v := fz - r
	var k := 2 * (r * cols + c)
	var y00 := _bytes.decode_s16(k)
	var y10 := _bytes.decode_s16(k + 2)
	var y01 := _bytes.decode_s16(k + 2 * cols)
	var y11 := _bytes.decode_s16(k + 2 * cols + 2)
	if y00 == _no_data or y10 == _no_data or y01 == _no_data or y11 == _no_data:
		return NAN
	return ((1.0 - v) * ((1.0 - u) * y00 + u * y10) + v * ((1.0 - u) * y01 + u * y11)) / 100.0

static func _fail(msg: String) -> Terrain:
	push_error("[terrain] " + msg)
	return null
