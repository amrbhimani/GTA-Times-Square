class_name CharHolds
extends RefCounted
## How each weapon is held (HOLDS of src/characters/weapons_geo.js) and simple gun models in the same gun frame
## (+Z forward / muzzle, +Y up, +X left, the pistol's grip and trigger where the right hand's grip fits them all).
## weapons_geo.js's modelling code was not exported; these are box/cylinder models with the same dimensions
## (muzzle, butt and fore-end positions come from HOLDS).

## the right hand in the gun frame (hand -> gun); HAND_M = gun -> hand is where the gun sits in the hand bone
static var HAND_IN_GUN: Transform3D = Transform3D(Basis(Vector3(0.955, 0, 0.296), Vector3(0.296, 0, -0.955), Vector3(0, 1, 0)), Vector3(0.0048, -0.054, -0.1281))
static var HAND_M: Transform3D = HAND_IN_GUN.affine_inverse()
static var LEFT_IN_GUN: Transform3D = Transform3D(Basis(Vector3(0.955, 0, -0.296), Vector3(-0.287, 0.25, -0.924), Vector3(0.074, 0.968, 0.239)), Vector3(0.0262, -0.055, -0.0995))
static var holds: Dictionary = {}

## The left hand under a fore-end whose underside is at height y, z metres ahead of the grip.
static func under_grip(z: float, y: float, clear: float = 0.008) -> Transform3D:
	var yh := Vector3(0.5, -0.45, -0.74).normalized()                       # wrist -> elbow
	var pn := Vector3(-0.42, 0.9, 0.1)
	pn = (pn - yh * pn.dot(yh)).normalized()                                # the palm faces this way
	var xh := -pn
	var zh := xh.cross(yh)
	var wrist := Vector3(0, y, z) + pn * (-0.02 - clear) + yh * 0.062
	return Transform3D(Basis(xh, yh, zh), wrist)

## Per firearm: `aim` = where the grip is held while aiming, from the eyes along the line of sight [ahead, up, to his left] (m);
## a long gun (`two`) is seated by its `butt` in the right shoulder instead and uses only aim[2]. `bladed` = how far the
## chest is turned off the line of fire, left shoulder leading (rad). DESIGN: the pistol is held 10 cm under the line of
## sight in front of the right eye with both elbows a little bent (a turned, Weaver-style hold): with the sights at eye
## level and the arms straight, as it was, both arms stood at head height from behind and hid what he aimed at.
## `kick`: the recoil's size (CharAnim._firearm).
static func get_holds() -> Dictionary:
	if holds.is_empty():
		holds = {
			"fists": {"id": "fists", "melee": true},
			"knife": {"id": "knife", "melee": true, "blade": true},
			"pistol": {"id": "pistol", "firearm": true, "two": false, "bladed": 0.3, "left": LEFT_IN_GUN, "muzzle": [0, 0.0292, 0.119], "aim": [0.44, -0.1, -0.045], "kick": 1.0, "slide": [0.0, 0.09, 0.03], "mag": [0.03, -0.16, -0.06], "butt": [0, -0.02, -0.09]},
			"launcher": {"id": "launcher", "firearm": true, "two": true, "bladed": 0.7, "left": under_grip(0.14, -0.004, 0.025), "muzzle": [0, 0.074, 0.79], "butt": [0, -0.024, -0.17], "aim": [0.22, -0.10, -0.12], "kick": 1.65, "mag": [0.025, 0.075, 0.34]},
			"shotgun": {"id": "shotgun", "firearm": true, "two": true, "bladed": 0.8, "left": under_grip(0.272, -0.0142, 0.012), "muzzle": [0, 0.04, 0.62], "aim": [0.25, -0.105, -0.1], "kick": 2.4, "slide": [0.2, 0.42, 0.07], "pump": true, "mag": [0.045, -0.07, 0.05], "butt": [0, -0.03, -0.46]},
			"rifle": {"id": "rifle", "firearm": true, "two": true, "bladed": 0.72, "left": under_grip(0.275, 0.0128, 0.015), "muzzle": [0, 0.034, 0.641], "aim": [0.225, -0.125, -0.1], "kick": 0.6, "slide": [0.0, 0.06, 0.03], "mag": [0.045, -0.2, 0.1], "butt": [0, -0.02, -0.4]},
			"sniper": {"id": "sniper", "firearm": true, "two": true, "bladed": 0.75, "left": under_grip(0.25, -0.037, 0.022), "muzzle": [0, 0.028, 0.862], "aim": [0.27, -0.125, -0.1], "kick": 2.8, "slide": [0.3, 0.6, 0.06], "scopeY": 0.092, "mag": [0.045, -0.11, 0.09], "butt": [0, -0.02, -0.44]},
			"grenade": {"id": "grenade", "thrown": true},
		}
	return holds

static func weapon_ids() -> Array:
	return get_holds().keys()

static var _mats: Dictionary = {}

static func _mat(name: String) -> StandardMaterial3D:
	if _mats.has(name):
		return _mats[name]
	var m := StandardMaterial3D.new()
	match name:
		"poly":
			m.albedo_color = Color(0.09, 0.095, 0.105)
			m.roughness = 0.78
		"steel":
			m.albedo_color = Color(0.14, 0.15, 0.165)
			m.roughness = 0.5
			m.metallic = 0.7
		"wood":
			m.albedo_color = Color(0.25, 0.14, 0.07)
			m.roughness = 0.5
		"blade":
			m.albedo_color = Color(0.7, 0.72, 0.75)
			m.roughness = 0.34
			m.metallic = 0.8
		"green":
			m.albedo_color = Color(0.16, 0.2, 0.1)
			m.roughness = 0.6
		_:
			m.albedo_color = Color(0.1, 0.1, 0.1)
	m.resource_name = "ch_gun_" + name
	_mats[name] = m
	return m

static func _box(parent: Node3D, size: Vector3, center: Vector3, mat: String, rot: Vector3 = Vector3.ZERO) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	var bm := BoxMesh.new()
	bm.size = size
	mi.mesh = bm
	mi.position = center
	mi.rotation = rot
	mi.material_override = _mat(mat)
	mi.cast_shadow = GeometryInstance3D.SHADOW_CASTING_SETTING_ON
	parent.add_child(mi)
	return mi

static func _tube(parent: Node3D, radius: float, length: float, center: Vector3, mat: String) -> MeshInstance3D:
	var mi := MeshInstance3D.new()
	var cm := CylinderMesh.new()
	cm.top_radius = radius
	cm.bottom_radius = radius
	cm.height = length
	cm.radial_segments = 10
	cm.rings = 1
	mi.mesh = cm
	mi.rotation = Vector3(PI / 2.0, 0, 0)   # along Z
	mi.position = center
	mi.material_override = _mat(mat)
	parent.add_child(mi)
	return mi

## A model in the gun frame (a Node3D). meta "slide" / "mag": the nodes that move when it is fired / reloaded,
## meta "magDir": which way the magazine comes out (Vector3).
static func make_model(id: String) -> Node3D:
	var g := Node3D.new()
	g.name = "weapon_" + id
	var slide := Node3D.new()
	slide.name = "slide"
	var mag := Node3D.new()
	mag.name = "mag"
	match id:
		"pistol":
			_box(g, Vector3(0.024, 0.022, 0.17), Vector3(0, -0.012, 0.01), "poly")
			_box(g, Vector3(0.028, 0.09, 0.046), Vector3(0, -0.085, -0.05), "poly", Vector3(0.2, 0, 0))
			_box(slide, Vector3(0.026, 0.034, 0.19), Vector3(0, 0.012, 0.014), "steel")
			_box(slide, Vector3(0.006, 0.006, 0.008), Vector3(0, 0.032, 0.105), "steel")
			_box(mag, Vector3(0.022, 0.07, 0.036), Vector3(0, -0.125, -0.062), "steel", Vector3(0.2, 0, 0))
			_box(g, Vector3(0.006, 0.02, 0.03), Vector3(0, -0.037, -0.002), "steel")   # trigger guard
		"shotgun":
			_tube(g, 0.013, 0.62, Vector3(0, 0.04, 0.31), "steel")
			_tube(g, 0.011, 0.5, Vector3(0, 0.0, 0.25), "steel")
			_box(g, Vector3(0.04, 0.06, 0.24), Vector3(0, 0.0, -0.05), "steel")
			_box(g, Vector3(0.035, 0.07, 0.34), Vector3(0, -0.012, -0.29), "wood", Vector3(0.12, 0, 0))
			_box(g, Vector3(0.03, 0.085, 0.05), Vector3(0, -0.07, -0.08), "wood", Vector3(0.3, 0, 0))
			_box(slide, Vector3(0.045, 0.04, 0.2), Vector3(0, -0.03, 0.272), "wood")
		"rifle":
			_box(g, Vector3(0.036, 0.055, 0.34), Vector3(0, 0.02, 0.08), "poly")
			_tube(g, 0.009, 0.3, Vector3(0, 0.034, 0.49), "steel")
			_box(g, Vector3(0.04, 0.05, 0.18), Vector3(0, 0.01, 0.275), "poly")
			_box(g, Vector3(0.036, 0.06, 0.3), Vector3(0, 0.0, -0.26), "poly", Vector3(0.08, 0, 0))
			_box(g, Vector3(0.028, 0.085, 0.05), Vector3(0, -0.07, -0.07), "poly", Vector3(0.3, 0, 0))
			_box(slide, Vector3(0.03, 0.02, 0.12), Vector3(0, 0.052, 0.02), "steel")
			_box(mag, Vector3(0.026, 0.12, 0.04), Vector3(0, -0.085, 0.05), "steel", Vector3(0.18, 0, 0))
		"sniper":
			_tube(g, 0.011, 0.86, Vector3(0, 0.028, 0.43), "steel")
			_box(g, Vector3(0.038, 0.06, 0.3), Vector3(0, 0.012, 0.05), "poly")
			_box(g, Vector3(0.036, 0.07, 0.34), Vector3(0, 0.0, -0.28), "wood", Vector3(0.06, 0, 0))
			_box(g, Vector3(0.028, 0.085, 0.05), Vector3(0, -0.07, -0.07), "wood", Vector3(0.3, 0, 0))
			_tube(g, 0.024, 0.24, Vector3(0, 0.092, 0.04), "steel")
			_tube(g, 0.032, 0.05, Vector3(0, 0.092, 0.16), "steel")
			_box(slide, Vector3(0.012, 0.012, 0.07), Vector3(0.035, 0.03, -0.02), "steel")
			_box(mag, Vector3(0.026, 0.08, 0.04), Vector3(0, -0.06, 0.09), "steel")
		"launcher":
			_tube(g, 0.052, 0.95, Vector3(0, 0.074, 0.3), "green")
			_tube(g, 0.062, 0.08, Vector3(0, 0.074, 0.78), "steel")
			_box(g, Vector3(0.035, 0.11, 0.05), Vector3(0, -0.04, -0.06), "poly", Vector3(0.25, 0, 0))
			_box(g, Vector3(0.04, 0.04, 0.12), Vector3(0, 0.02, 0.14), "poly")
			_box(g, Vector3(0.03, 0.05, 0.1), Vector3(0, 0.15, 0.1), "steel")
			_box(mag, Vector3(0.1, 0.1, 0.1), Vector3(0, 0.074, 0.74), "green")
		"knife":
			_box(g, Vector3(0.022, 0.026, 0.11), Vector3(0, -0.054, -0.02), "poly")
			_box(g, Vector3(0.05, 0.012, 0.01), Vector3(0, -0.054, 0.04), "steel")
			_box(g, Vector3(0.004, 0.03, 0.17), Vector3(0, -0.05, 0.13), "blade")
		"grenade":
			var s := MeshInstance3D.new()
			var sm := SphereMesh.new()
			sm.radius = 0.033
			sm.height = 0.07
			sm.radial_segments = 10
			sm.rings = 6
			s.mesh = sm
			s.position = Vector3(0, -0.05, -0.04)
			s.material_override = _mat("green")
			g.add_child(s)
			_box(g, Vector3(0.012, 0.02, 0.012), Vector3(0, -0.012, -0.04), "steel")
		_:
			g.queue_free()
			return null
	g.add_child(slide)
	g.add_child(mag)
	g.set_meta("slide", slide)
	g.set_meta("mag", mag)
	g.set_meta("magDir", Vector3(0, -1, 0))
	if id == "launcher":
		g.set_meta("magDir", Vector3(0, 0, 1))
	return g
