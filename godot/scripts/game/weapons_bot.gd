class_name WeaponsBot
extends Node
## Scripted player for scenes/weapons_test.tscn (-- --bot). Goes through the real input path (InputMap actions through GameInput,
## as the keyboard produces them): cycles all 8 weapons, fires each at a target and checks the damage against the JS numbers,
## reloads, throws a grenade, fires a rocket at the parked car, opens the wheel and the pause menu with its map, runs a short
## mission, and shows the WASTED and BUSTED screens. Screenshots (windowed only) go to godot/shots/ui_*.png.
## Prints BOT PASS / BOT FAIL and quits with exit code 0 / 1.

var T: WeaponsTest

func _init() -> void:
	process_mode = Node.PROCESS_MODE_ALWAYS
var fails: Array[String] = []
var checks: int = 0
var _headless: bool = false
var _shots_dir: String = ""
var _crimes: Array[String] = []
var _explosions: Array[Vector3] = []
var _impacts: int = 0
var _destroyed: int = 0
var _tracers: int = 0

func start(t: WeaponsTest) -> void:
	T = t
	_headless = DisplayServer.get_name() == "headless"
	_shots_dir = ProjectSettings.globalize_path("res://shots")
	DirAccess.make_dir_recursive_absolute(_shots_dir)
	T.weapons.crime.connect(func(k: String, _p: Vector3) -> void: _crimes.append(k))
	T.weapons.explosion.connect(func(p: Vector3, _r: float, _w: String, _a: bool) -> void: _explosions.append(p))
	T.weapons.impact.connect(func(_p: Vector3, _n: Vector3, _s: String) -> void: _impacts += 1)
	T.weapons.vehicle_destroyed.connect(func(_v: Vehicle) -> void: _destroyed += 1)
	T.weapons.tracer.connect(func(_a: Vector3, _b: Vector3) -> void: _tracers += 1)
	_run.call_deferred()

func _check(ok: bool, msg: String) -> void:
	checks += 1
	if ok:
		print("  ok    ", msg)
	else:
		fails.append(msg)
		print("  FAIL  ", msg)

func _frames(n: int) -> void:
	for i in n:
		await T.frame_done

func _wait(sec: float) -> void:
	var t := 0.0
	while t < sec:
		var dt: float = await T.frame_done
		t += dt

## while the tree is paused the game's frame_done does not come; count engine frames instead
func _pwait(sec: float) -> void:
	for i in int(sec * 60.0):
		await get_tree().process_frame

func _shot(name: String) -> void:
	if _headless:
		return
	await RenderingServer.frame_post_draw
	var img := T.get_viewport().get_texture().get_image()
	img.save_png("%s/ui_%s.png" % [_shots_dir, name])
	print("  shot  ui_%s.png" % name)

func _finish() -> void:
	for a in InputSetup.BINDINGS:
		Input.action_release(a.action)
	print("BOT %s  (%d checks, %d failed)" % ["PASS" if fails.is_empty() else "FAIL", checks, fails.size()])
	for f in fails:
		print("   - ", f)
	get_tree().quit(0 if fails.is_empty() else 1)

## turn the view so the aim ray from the camera passes through p (the camera sits behind and beside him, so iterate)
func _aim_at(p: Vector3) -> void:
	for i in 5:
		var cam: Vector3 = T.player.camera.global_position
		var d := p - cam
		T.player.yaw = atan2(d.x, d.z)
		T.player.pitch = atan2(d.y, Vector2(d.x, d.z).length())
		await _frames(6)

func _place(i: int, at: Vector3) -> WeaponsTest.TestTarget:
	var t := T.targets[i]
	t.revive(at)
	return t

func _equip(id: String) -> void:
	T.weapons.equip(id, true)
	await _wait(1.4)   # (the next weapon's own interval counts from the last attack, as in the JS)

func _tap(action: String, hold_frames: int = 2) -> void:
	T.player.input.hold(action)
	await _frames(hold_frames)
	T.player.input.release(action)
	await _frames(1)

func _run() -> void:
	await _frames(40)
	var W := T.weapons
	var P := T.player
	for i in T.targets.size():   # park everybody out of the way; each test places the one it needs
		T.targets[i].position = Vector3(200.0, 0, -200.0 + i * 3.0)
	T.targets[T.targets.size() - 1].position = Vector3(10.5, 0, 21.0)
	print("== weapons")
	_check(W.list.size() == 8, "eight weapons")
	_check(W.cur.id == "fists", "starts with fists")
	T.hud.wanted(0)
	T.hud.banner("", "", 0.0)
	T.hud.clear_banner()
	await _shot("01_hud_foot_fists")
	# ---- number keys select every weapon, through InputMap
	var order := ["fists", "knife", "pistol", "launcher", "shotgun", "rifle", "sniper", "grenade"]
	for i in 8:
		await _tap("slot_%d" % (i + 1))
		await _wait(0.1)
		_check(W.cur.id == order[i], "slot %d equips %s" % [i + 1, order[i]])
	# ---- fists: 20 damage, melee reach 1.2
	print("== fists / knife")
	var tg := _place(0, P.pos + Vector3(0, 0, 1.0))
	await _equip("fists")
	await _tap("fire")
	await _wait(0.3)
	_check(is_equal_approx(tg.health, 80.0), "fists hit for 20 (health %.0f)" % tg.health)
	_check("assault" in _crimes, "hurting a bystander is a crime")
	T.wanted.level = 0
	tg.revive(P.pos + Vector3(0, 0, 1.0))
	await _equip("knife")
	await _tap("fire")
	await _wait(0.3)
	_check(is_equal_approx(tg.health, 55.0), "knife hit for 45 (health %.0f)" % tg.health)
	tg.position = Vector3(40, 0, -30)
	# ---- pistol: 50 per shot, 12 in the clip, reload 1.3 s
	print("== pistol")
	tg = _place(0, Vector3(0, 0, 14))
	await _equip("pistol")
	P.input.hold("aim")
	await _frames(20)
	await _aim_at(tg.position + Vector3(0, 1.1, 0))
	await _shot("02_aiming_pistol")
	var n0: int = W.inv.pistol.mag
	await _tap("fire")
	await _wait(0.3)
	_check(W.inv.pistol.mag == n0 - 1, "pistol uses a round (%d -> %d)" % [n0, W.inv.pistol.mag])
	_check(is_equal_approx(tg.health, 50.0), "pistol body shot is 50 (health %.0f)" % tg.health)
	_check(_impacts > 0 and _tracers > 0, "impact and tracer signals fire")
	_check(W.stats.hits >= 1, "hit_person recorded")
	_check(1 in [1] and T.wanted.level >= 1, "gunfire near a bystander raises the wanted level (%s)" % [T.wanted.log])
	await _tap("fire")
	await _wait(0.3)
	_check(not tg.alive, "second shot kills (50 + 50)")
	_check(W.stats.kills >= 1, "kill counted")
	await _tap("reload")
	_check(not W.reloading.is_empty(), "R starts a reload")
	await _wait(1.4)
	_check(W.inv.pistol.mag == 12, "reload refills the clip to 12 (%d)" % W.inv.pistol.mag)
	# ---- rifle: automatic, 34 per shot, 10 shots a second
	print("== rifle")
	tg = _place(1, Vector3(0, 0, 16))
	await _equip("rifle")
	await _aim_at(tg.position + Vector3(0, 1.1, 0))
	var r0: int = W.inv.rifle.mag
	P.input.hold("fire")
	await _wait(0.5)
	P.input.release("fire")
	await _frames(2)
	var fired: int = r0 - int(W.inv.rifle.mag)
	_check(fired >= 4 and fired <= 6, "rifle fires full-auto, about 10 a second (%d rounds in 0.5 s)" % fired)
	_check(not tg.alive, "rifle killed the target (34 x 3)")
	await _shot("03_rifle")
	# ---- shotgun: 8 pellets x 15, falloff 7..32 m
	print("== shotgun")
	tg = _place(2, Vector3(0, 0, 5))
	await _equip("shotgun")
	await _aim_at(tg.position + Vector3(0, 1.1, 0))
	await _tap("fire")
	await _wait(0.2)
	var pellets: int = tg.hurt_log.size()
	_check(pellets >= 3 and pellets <= 8, "shotgun pellets hit at close range (%d of 8)" % pellets)
	_check(is_equal_approx(Weapons.falloff(W.get_def("shotgun"), 7.0), 1.0) and is_equal_approx(Weapons.falloff(W.get_def("shotgun"), 32.0), 0.2) and is_equal_approx(Weapons.falloff(W.get_def("shotgun"), 19.5), 0.6), "shotgun falloff curve (1.0 at 7 m, 0.6 at 19.5 m, 0.2 at 32 m)")
	_check(W.inv.shotgun.mag == 5, "shotgun uses one shell")
	# ---- sniper: scope, 220 damage, head x2
	print("== sniper")
	tg = _place(3, Vector3(60, 0, 130))
	await _equip("sniper")
	P.input.hold("aim")
	await _wait(0.5)
	_check(W.scoped, "aiming the sniper scopes")
	_check(is_equal_approx(P.scope_fov, 11.0), "scope field of view is 11 degrees")
	await _aim_at(tg.position + Vector3(0, 1.1, 0))
	await _wait(0.8)
	_check(absf(P.camera.fov - 11.0) < 2.0, "camera zooms to the scope (fov %.1f)" % P.camera.fov)
	await _shot("04_sniper_scope")
	await _tap("fire")
	await _wait(0.3)
	_check(not tg.alive, "sniper one-shots at 143 m (220 damage)")
	P.input.release("aim")
	await _wait(0.6)
	_check(not W.scoped and is_equal_approx(P.scope_fov, 0.0), "scope off when aim is released")
	tg.position = Vector3(200, 0, 30)
	# ---- headshot multiplier: pistol at head height is 2 x 50
	tg = _place(4, Vector3(0, 0, 14))
	await _equip("pistol")
	P.input.hold("aim")
	await _aim_at(tg.position + Vector3(0, 1.7, 0))
	await _tap("fire")
	await _wait(0.2)
	_check(not tg.alive, "pistol headshot is 2 x 50 = kill in one (health %.0f)" % tg.health)
	P.input.release("aim")
	# ---- rocket at the car: 240 damage, radius 8, flies at 39 m/s
	print("== rocket launcher / explosion")
	var by := T.targets[T.targets.size() - 1]
	by.revive(Vector3(10.5, 0, 21.0))
	var witness := _place(3, Vector3(-25.0, 0, 10.0))   # somebody who hears it (the one beside the car will not survive)
	witness.name = "Witness"
	T.wanted.level = 0
	T.wanted.log.clear()
	_crimes.clear()
	await _equip("launcher")
	_check(T.car.health >= 99.0, "car starts undamaged")
	P.input.hold("aim")
	await _aim_at(Vector3(T.car.pos.x, 0.7, T.car.pos.z))
	var ex0 := _explosions.size()
	await _tap("fire")
	await _wait(0.2)
	_check(W.rockets.active.size() == 1, "a rocket is in flight")
	_check(W.inv.launcher.mag == 0, "the launcher is empty")
	await _shot("05_rocket_flight")
	await _wait(1.6)
	_check(_explosions.size() == ex0 + 1, "the rocket exploded")
	_check(T.car.health <= 0.0, "the explosion wrecked the car (health %.0f)" % T.car.health)
	_check(_destroyed == 1, "vehicle_destroyed emitted")
	_check(by.health < 100.0, "the blast hurt the person next to the car (health %.0f)" % by.health)
	_check("explosion" in _crimes and T.wanted.level >= 2, "an explosion is a two-star crime (level %d)" % T.wanted.level)
	await _shot("06_explosion_wrecked_car")
	await _wait(0.6)
	_check(W.inv.launcher.mag == 1, "the launcher reloaded itself (0.36 s, then 1.55 s)")
	P.input.release("aim")
	# ---- grenade
	print("== grenade")
	await _equip("grenade")
	P.pitch = 0.25
	var gx0 := _explosions.size()
	await _tap("fire")
	await _wait(0.6)
	_check(W.grenades.size() == 1, "a grenade is in the air after the throw")
	await _wait(2.6)
	_check(_explosions.size() == gx0 + 1, "the grenade exploded after its 2.6 s fuse")
	_check(W.grenades.size() == 0, "the grenade is gone")
	await _wait(0.8)
	_check(W.inv.grenade.mag == 1, "a new grenade is ready")
	# ---- the wheel
	print("== weapon wheel")
	T.targets[0].position = Vector3(40, 0, 40)
	await _equip("rifle")
	P.input.hold("wheel")
	await _wait(0.4)
	_check(T.wheel.is_open, "holding Q opens the wheel")
	_check(W.blocked, "attacks are blocked while it is open")
	_check(Engine.time_scale < 0.5, "the world slows down (time scale %.2f)" % Engine.time_scale)
	T.wheel.point(-100.0, 60.0)
	await _wait(0.5)
	_check(T.wheel.sel == WeaponWheel.slot_for(-100.0, 60.0) and T.wheel.sel == 5, "the mouse picks slot 6 by direction")
	T.wheel.vx = 0.0
	T.wheel.vy = 0.0
	T.wheel.point(100.0, 0.0)
	await _wait(0.5)
	_check(T.wheel.sel == 2, "pointing right picks slot 3")
	T.wheel.vx = 0.0
	T.wheel.vy = 0.0
	T.wheel.point(-70.0, 70.0)
	await _wait(0.6)
	await _shot("07_weapon_wheel")
	T.wheel.vx = 0.0
	T.wheel.vy = 0.0
	T.wheel.point(100.0, 0.0)
	await _wait(0.2)
	P.input.release("wheel")
	await _wait(1.0)
	_check(not T.wheel.is_open, "letting go closes it")
	_check(W.cur.id == "pistol", "and equips the chosen weapon (%s)" % W.cur.id)
	_check(is_equal_approx(Engine.time_scale, 1.0), "time returns to normal (%.2f)" % Engine.time_scale)
	# ---- HUD states
	print("== hud")
	T.wanted.level = 3
	T.wanted.evading = false
	T.hud.objective("Reach the finish line")
	T.hud.armour(0.6)
	await _equip("rifle")
	P.input.hold("aim")
	await _wait(0.5)
	await _shot("08_hud_aiming_rifle")
	P.input.release("aim")
	T.wanted.evading = true
	await _wait(0.2)
	T.hud.banner("Short Position", "Mission", 3.0)
	await _wait(0.6)
	await _shot("09_banner_stars_evading")
	T.hud.clear_banner()
	T.hud.objective("")
	T.hud.armour(0.0)
	T.wanted.level = 0
	_check(T.hud.stat_main == str(W.inv.rifle.mag), "HUD shows the rifle's rounds (%s)" % T.hud.stat_main)
	# ---- pause menu
	print("== pause menu")
	P.position = P.position
	var ok := T.pause.open()
	await _pwait(0.2)
	_check(ok and get_tree().paused, "Esc pauses the tree")
	T.pause.zoom = 2.0
	await _pwait(0.5)
	await _shot("10_pause_map")
	T.pause.change_zoom(-1)
	await _pwait(0.2)
	await _shot("11_pause_map_whole_city")
	_check(is_equal_approx(T.pause.zoom, 1.0), "zoom out to the whole city")
	T.pause.set_tab("settings")
	T.pause.sel = 1
	await _pwait(0.2)
	T.pause.adjust("tod", 1)
	T.pause.adjust("mouse_sens", 1)
	_check(T.pause.settings.tod == "sunset" and is_equal_approx(P.sens_scale, 1.25), "settings change and are applied (tod %s, sens %.2f)" % [T.pause.settings.tod, P.sens_scale])
	await _shot("12_pause_settings")
	T.pause.set_tab("controls")
	await _pwait(0.2)
	await _shot("13_pause_controls")
	T.pause.close()
	await _wait(0.2)
	_check(not get_tree().paused, "closing resumes")
	# ---- mission runner
	print("== mission")
	_check(T.mission.phase == "roam" and T.mission.live, "free roam is live")
	var m := T.mission
	m.phase = "title"
	m.set_data({"id": "test", "title": "Test", "cast": [], "steps": [
		{"id": "wait", "objective": "Wait a moment", "enter": [{"do": "banner", "title": "TEST", "sub": "Go", "seconds": 1.0}], "until": {"after": 0.4}, "fail": []},
		{"id": "drive", "objective": "Get in a car", "until": {"driving": true}, "fail": [{"when": {"after": 0.6}, "reason": "too slow"}]}],
		"failOn": {"too slow": "TOO SLOW"}, "complete": {"title": "PASSED", "sub": "Done"}})
	m.roam()
	m.start()
	_check(m.phase == "playing" and T.hud.objective_text == "Wait a moment", "start() shows the first objective")
	await _wait(0.6)
	_check(m.step.get("id", "") == "drive" and T.hud.objective_text == "Get in a car", "the after-0.4 s condition advanced the step")
	await _wait(0.8)
	_check(m.phase == "failed" and m.fail_reason == "too slow", "a fail condition fails the mission")
	_check(T.hud.banner_title == "TOO SLOW", "with its failOn banner")
	m.phase = "roam"
	m.set_data({"id": "free_roam", "steps": []})
	m.start()
	await _frames(2)
	_check(m.phase == "complete", "a mission with no steps completes at once")
	m.phase = "roam"
	T.hud.clear_banner()
	# ---- WASTED and BUSTED
	print("== wasted / busted")
	T.hud.set_shown(false)
	T.hud.end("down", "wasted", "", "Short Position · failed", false)
	await _wait(1.0)
	await _shot("14_wasted")
	T.hud.end_hint("ENTER", "Try again")
	T.hud.end_off()
	await _wait(0.8)
	T.hud.end("booked", "busted", "", "", false)
	T.hud.end_hint("ENTER", "Try again")
	await _wait(1.0)
	await _shot("15_busted")
	T.hud.end_off()
	T.hud.set_shown(true)
	await _wait(0.8)
	# ---- the HUD in a car
	T.hud.stat("99", "km/h")
	T.hud.weapon("", "")
	T.hud.wanted(2, false, "")
	await _wait(0.5)
	_finish()
