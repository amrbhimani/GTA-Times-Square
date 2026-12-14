class_name VehicleSpecs
extends RefCounted
## Port of the handling and dimension numbers of src/vehicles/specs.js (body-loft shape parameters are not needed
## here: car visuals come from the exporter). Car faces local +Z, origin on the ground at the centre of the footprint.
## L length, W width, H height, wb wheelbase, fo front overhang, wr wheel radius, tw tyre width, bPillarZ for the door.

const TYPES: Array[String] = ["sedan", "hatch", "suv", "pickup", "taxi", "cruiser", "supercar"]

# Twelve everyday paint colours (index = colour option), then the two liveries (src/vehicles/specs.js COLORS).
const COLORS: Array = [
	{"name": "black", "hex": 0x08090b}, {"name": "white", "hex": 0xd9dbd8}, {"name": "silver", "hex": 0x8d9298},
	{"name": "graphite", "hex": 0x2c2f34}, {"name": "midnight blue", "hex": 0x0d1a33}, {"name": "signal red", "hex": 0x7a0c0e},
	{"name": "burgundy", "hex": 0x35090f}, {"name": "forest green", "hex": 0x0e2217}, {"name": "champagne", "hex": 0x8c8068},
	{"name": "steel blue", "hex": 0x435a6e}, {"name": "bronze brown", "hex": 0x33241a}, {"name": "burnt orange", "hex": 0x8a3410},
	{"name": "taxi yellow", "hex": 0xd69a04}, {"name": "police white", "hex": 0xdcdedc}, {"name": "furia rosso", "hex": 0xb4080f},
]

static var _specs: Dictionary = {}

static func get_spec(type: String) -> Dictionary:
	if _specs.is_empty():
		_build()
	return _specs.get(type, _specs["sedan"])

static func all() -> Dictionary:
	if _specs.is_empty():
		_build()
	return _specs

static func _build() -> void:
	var sedan := {
		"style": "sedan", "L": 4.8, "W": 1.85, "H": 1.45, "wb": 2.85, "fo": 0.93, "wr": 0.335, "tw": 0.235, "yb": 0.17,
		"bPillarZ": -0.03, "doors": 4, "mass": 1550.0,
	}
	_specs["sedan"] = sedan.duplicate()
	var taxi := sedan.duplicate()
	taxi["style"] = "taxi"
	taxi["fixedColor"] = 12
	# the taxi's model is built in Blender (tools/cars/blender/designs/taxi.py: published dimensions of the full-size
	# body-on-frame sedan it copies); these match its export (godot/data/vehicles/taxi.json "spec")
	taxi.merge({"L": 5.385, "W": 1.986, "H": 1.443, "wb": 2.913, "fo": 1.0792, "wr": 0.3382, "tw": 0.225, "bPillarZ": -0.16}, true)
	_specs["taxi"] = taxi
	var cruiser := sedan.duplicate()
	cruiser["style"] = "cruiser"
	cruiser["H"] = 1.46
	cruiser["fixedColor"] = 13
	cruiser["police"] = true
	cruiser["mass"] = 1750.0
	_specs["cruiser"] = cruiser
	_specs["hatch"] = {
		"style": "hatch", "L": 4.25, "W": 1.8, "H": 1.47, "wb": 2.62, "fo": 0.87, "wr": 0.325, "tw": 0.225, "yb": 0.165,
		"bPillarZ": -0.12, "doors": 4, "mass": 1320.0,
	}
	_specs["suv"] = {
		"style": "suv", "L": 4.78, "W": 1.93, "H": 1.72, "wb": 2.8, "fo": 0.9, "wr": 0.385, "tw": 0.26, "yb": 0.235,
		"bPillarZ": -0.05, "doors": 4, "mass": 1950.0,
	}
	_specs["pickup"] = {
		"style": "pickup", "L": 5.45, "W": 1.96, "H": 1.83, "wb": 3.45, "fo": 0.95, "wr": 0.4, "tw": 0.27, "yb": 0.27,
		"bPillarZ": 0.28, "doors": 4, "mass": 2300.0,
	}
	_specs["supercar"] = {
		"style": "supercar", "name": "Orsini Furia", "L": 4.62, "W": 2.04, "H": 1.13, "wb": 2.7, "fo": 0.98, "wr": 0.355,
		"tw": 0.27, "yb": 0.105, "bPillarZ": -0.42, "doors": 2, "mass": 1480.0, "fixedColor": 14, "seats": 2,
		"visLock": 0.6, "bobMin": -0.035,
		"wheelF": {"wr": 0.33, "tw": 0.255}, "wheelR": {"wr": 0.365, "tw": 0.335},
	}
	for k in _specs:
		_specs[k]["type"] = k
