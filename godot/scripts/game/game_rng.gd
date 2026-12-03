class_name GameRng
extends RefCounted
## A small seeded random source with the helpers the JS rng had (rng(), .chance, .int, .range, .pick, .fork).

var _r := RandomNumberGenerator.new()

func _init(seed_value: int = 1) -> void:
	_r.seed = seed_value

## a fork with its own stream, named like world.rng.fork('traffic')
func fork(label: String) -> GameRng:
	return GameRng.new(hash(label) ^ int(_r.seed))

func next() -> float:
	return _r.randf()

func chance(p: float) -> bool:
	return _r.randf() < p

## inclusive both ends
func int_in(a: int, b: int) -> int:
	return _r.randi_range(a, b)

func range_f(a: float, b: float) -> float:
	return _r.randf_range(a, b)

func pick(arr: Array) -> Variant:
	return arr[_r.randi() % arr.size()]
