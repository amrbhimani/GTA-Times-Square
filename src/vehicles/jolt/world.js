// The Jolt world behind the vehicles: collision layers, shapes, bodies and the scratch values the other files write
// through. One per game. `J` is an initialised JoltPhysics.js module (load.js in the browser, the wasm-compat build in
// tests). Every shape maker returns a shape holding one reference of its own: release it once a body has taken it.

export const STATIC = 0, VEHICLE = 1, PARKED = 2, TRAFFIC = 3, PROP = 4;
// Traffic cars are kinematic and static solids never move, so neither needs to meet the other.
const MEETS = [
  [VEHICLE, STATIC], [VEHICLE, VEHICLE], [VEHICLE, PARKED], [VEHICLE, TRAFFIC], [VEHICLE, PROP],
  [PARKED, STATIC], [PARKED, PARKED], [PARKED, TRAFFIC], [PARKED, PROP],
  [PROP, STATIC], [PROP, PROP],
];
// design choices: room for every parked and moving car of the city plus the static patches near the live ones
const MAX_BODIES = 8192, MAX_BODY_PAIRS = 16384, MAX_CONTACTS = 4096;
const CONVEX_RADIUS = 0.05;   // Jolt's default rounding on convex edges

export function createWorld(J) {
  const settings = new J.JoltSettings();
  settings.mMaxBodies = MAX_BODIES; settings.mMaxBodyPairs = MAX_BODY_PAIRS; settings.mMaxContactConstraints = MAX_CONTACTS;
  const pairs = new J.ObjectLayerPairFilterTable(5);
  for (const [a, b] of MEETS) pairs.EnableCollision(a, b);
  const broad = new J.BroadPhaseLayerInterfaceTable(5, 2);
  const still = new J.BroadPhaseLayer(0), moving = new J.BroadPhaseLayer(1);
  broad.MapObjectToBroadPhaseLayer(STATIC, still);
  for (const layer of [VEHICLE, PARKED, TRAFFIC, PROP]) broad.MapObjectToBroadPhaseLayer(layer, moving);
  settings.mObjectLayerPairFilter = pairs;
  settings.mBroadPhaseLayerInterface = broad;
  settings.mObjectVsBroadPhaseLayerFilter = new J.ObjectVsBroadPhaseLayerFilterTable(broad, 2, pairs, 5);
  const jolt = new J.JoltInterface(settings);   // (owns the filters from here)
  J.destroy(settings); J.destroy(still); J.destroy(moving);
  const system = jolt.GetPhysicsSystem(), bodies = system.GetBodyInterface();

  const a = new J.Vec3(), b = new J.Vec3(), p = new J.RVec3(), q = new J.Quat();
  const vec = (x, y, z) => { a.Set(x, y, z); return a; };
  const vec2 = (x, y, z) => { b.Set(x, y, z); return b; };
  const point = (x, y, z) => { p.Set(x, y, z); return p; };
  const quat = (x, y, z, w) => { q.Set(x, y, z, w); return q; };
  const yawQuat = (yaw) => quat(0, Math.sin(yaw / 2), 0, Math.cos(yaw / 2));
  const held = (shape) => { shape.AddRef(); return shape; };

  function fromSettings(shapeSettings, what) {
    const result = shapeSettings.Create();
    if (result.HasError()) { const why = result.GetError().c_str(); J.destroy(shapeSettings); throw new Error(`jolt: cannot build ${what}: ${why}`); }
    const shape = held(result.Get()); J.destroy(shapeSettings); return shape;
  }

  return {
    J, system, bodies, vec, vec2, point, quat, yawQuat,
    step(h) { jolt.Step(h, 1); },
    box(hx, hy, hz) { return held(new J.BoxShape(vec(hx, hy, hz), Math.min(CONVEX_RADIUS, Math.min(hx, hy, hz) / 2))); },
    cylinder(halfHeight, radius) { return held(new J.CylinderShape(halfHeight, radius, Math.min(CONVEX_RADIUS, radius / 2, halfHeight / 2))); },
    hull(points, what) {
      const s = new J.ConvexHullShapeSettings();
      for (const [x, y, z] of points) s.mPoints.push_back(vec(x, y, z));
      return fromSettings(s, what);
    },
    // the same shape with its centre of mass moved to (x, y, z) in its own frame
    withCentreOfMass(shape, x, y, z) {
      const c = shape.GetCenterOfMass();
      const out = held(new J.OffsetCenterOfMassShape(shape, vec(x - c.GetX(), y - c.GetY(), z - c.GetZ())));
      shape.Release(); return out;
    },
    // samples x samples heights, `spacing` apart from (x0, z0)
    heightField(x0, z0, spacing, samples, heightAt) {
      const s = new J.HeightFieldShapeSettings();
      s.mOffset = vec(x0, 0, z0); s.mScale = vec2(spacing, 1, spacing); s.mSampleCount = samples; s.mBlockSize = 2;
      s.mHeightSamples.resize(samples * samples);
      const heights = new Float32Array(J.HEAPF32.buffer, J.getPointer(s.mHeightSamples.data()), samples * samples);
      for (let j = 0; j < samples; j++) for (let i = 0; i < samples; i++) heights[j * samples + i] = heightAt(x0 + i * spacing, z0 + j * spacing);
      return fromSettings(s, 'a ground patch');
    },
    // a fixed solid; takes over the shape's reference
    addStatic(shape, x, y, z, friction, yaw = 0) {
      const s = new J.BodyCreationSettings(shape, point(x, y, z), yawQuat(yaw), J.EMotionType_Static, STATIC);
      s.mFriction = friction;
      const body = bodies.CreateBody(s); J.destroy(s); shape.Release();
      bodies.AddBody(body.GetID(), J.EActivation_DontActivate);
      return body;
    },
    destroyBody(body) { const id = body.GetID(); bodies.RemoveBody(id); bodies.DestroyBody(id); },
    memory() {
      return { heapBytes: J.HEAP8.buffer.byteLength, usedBytes: J.JoltInterface.prototype.sGetTotalMemory() - J.JoltInterface.prototype.sGetFreeMemory() };
    },
    dispose() { J.destroy(jolt); J.destroy(a); J.destroy(b); J.destroy(p); J.destroy(q); },
  };
}
