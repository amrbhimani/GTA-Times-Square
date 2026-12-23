// Motion of the things that move by themselves (vehicles, people, the first-person arms), for the
// temporal filters in post.js. Those find last frame's position of a pixel from its depth and the last
// camera, which is right for the standing city and wrong for anything with a motion of its own.
//
// Each frame the movers are drawn once more, alone, into a half-float target the size of the scene:
// rg = step in uv to where that surface point was last frame, b = its distance, a = 1. Everything else
// stays 0 and keeps the camera reprojection, so a still city renders exactly as before.
//
// - Motion is rigid per mesh: a skinned character is drawn in this frame's pose at last frame's place.
// - A car is one draw: its merged far model (vehicle.lo / the parked batch's), wheels included.
// - No depth buffer: a fragment is kept only where it agrees with the scene's own depth.
// - Spawns, reappearances and teleports have no last position: they are skipped for one frame.
import * as THREE from 'three';

// design choices
const CAR_RANGE = 90, PERSON_RANGE = 50;   // metres (people: all that are still skinned; further ones are the batched far crowd)
const MOVED = 1e-3;                        // largest change of a matrix term in a frame that still counts as standing
const TELEPORT = 3;                        // metres in one frame (180 m/s at 60 fps): placed, not moved
const BEHIND = 0.35;                       // metres the far model may lie behind the drawn surface
const SILL = 0.9;                          // metres above a mover's origin where windows start: above it, whatever is seen
                                           // behind it (cabin, street through the glass) goes with it; below, the road must not

const VERT = /* glsl */`
uniform mat4 uCurMVP; uniform mat4 uPrevMVP;
varying vec4 vCur; varying vec4 vPrev; varying float vDist; varying float vY;
#include <skinning_pars_vertex>
void main() {
  #include <skinbase_vertex>
  vec3 transformed = position;
  #include <skinning_vertex>
  vec4 mv = modelViewMatrix * vec4( transformed, 1.0 );
  gl_Position = projectionMatrix * mv;
  vDist = - mv.z;
  vY = position.y;
  vCur = uCurMVP * vec4( transformed, 1.0 );
  vPrev = uPrevMVP * vec4( transformed, 1.0 );
}`;
const FRAG = /* glsl */`
precision highp float;
uniform sampler2D tDepth; uniform vec2 uNearFar; uniform vec2 uSize;
varying vec4 vCur; varying vec4 vPrev; varying float vDist; varying float vY;
void main() {
  float d = texture2D( tDepth, gl_FragCoord.xy / uSize ).x;
  float z = uNearFar.x * uNearFar.y / ( uNearFar.y - d * ( uNearFar.y - uNearFar.x ) ) - vDist;
  if ( z < - ${BEHIND.toFixed(2)} || ( z > ${BEHIND.toFixed(2)} && vY < ${SILL.toFixed(2)} ) || vPrev.w <= 0.0 ) discard;
  gl_FragColor = vec4( ( vPrev.xy / vPrev.w - vCur.xy / vCur.w ) * 0.5, vDist, 1.0 );
}`;

export function createVelocity(G, renderer) {
  const target = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter, depthBuffer: false, stencilBuffer: false, generateMipmaps: false });
  target.texture.name = 'velocity';
  const shared = { tDepth: { value: null }, uNearFar: { value: new THREE.Vector2() }, uSize: { value: new THREE.Vector2(4, 4) } };
  const material = () => new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, depthTest: false, depthWrite: false, fog: false, toneMapped: false,
    uniforms: { ...shared, uCurMVP: { value: new THREE.Matrix4() }, uPrevMVP: { value: new THREE.Matrix4() } },
  });
  const rigid = material(), skinned = material();   // (two, so three.js does not switch one material's program back and forth)

  const list = new THREE.Scene(); list.matrixWorldAutoUpdate = false;
  const records = new WeakMap();   // mover -> { proxy, last: matrixWorld of the previous frame, seen: frame number }
  const curVP = new THREE.Matrix4(), prevVP = new THREE.Matrix4(), _proj = new THREE.Matrix4();
  const frustum = new THREE.Frustum(), sphere = new THREE.Sphere(), _m = new THREE.Matrix4(), _q = new THREE.Quaternion(), _e = new THREE.Euler(), _one = new THREE.Vector3(1, 1, 1), _clear = new THREE.Color();
  let frame = 0, camera = null;

  function proxyFor(source, geometry) {
    let proxy;
    if (source && source.isSkinnedMesh) {
      proxy = new THREE.SkinnedMesh(geometry, skinned);
      proxy.skeleton = source.skeleton; proxy.bindMode = source.bindMode;
    } else proxy = new THREE.Mesh(geometry, rigid);
    proxy.matrixAutoUpdate = false; proxy.matrixWorldAutoUpdate = false; proxy.frustumCulled = false;
    const cur = new THREE.Matrix4(), prev = new THREE.Matrix4();
    proxy.onBeforeRender = () => {
      const u = proxy.material.uniforms;
      u.uCurMVP.value.copy(cur); u.uPrevMVP.value.copy(prev);
      proxy.material.uniformsNeedUpdate = true;
    };
    return { proxy, cur, prev, last: new THREE.Matrix4(), seen: -1 };
  }

  // Draw `key` with `geometry` at `world` if it has moved since the frame before.
  function consider(key, source, geometry, world) {
    let r = records.get(key);
    if (!r || r.proxy.geometry !== geometry) records.set(key, (r = proxyFor(source, geometry)));
    const a = world.elements, b = r.last.elements;
    let moved = false;
    if (r.seen === frame - 1 && (a[12] - b[12]) ** 2 + (a[13] - b[13]) ** 2 + (a[14] - b[14]) ** 2 < TELEPORT * TELEPORT) {
      for (let i = 0; i < 16 && !moved; i++) moved = Math.abs(a[i] - b[i]) > MOVED;
    }
    if (moved) {
      r.proxy.matrixWorld.copy(world);
      if (r.proxy.isSkinnedMesh) { r.proxy.bindMatrix.copy(source.bindMatrix); r.proxy.bindMatrixInverse.copy(source.bindMatrixInverse); }
      r.cur.multiplyMatrices(curVP, world); r.prev.multiplyMatrices(prevVP, r.last);
      list.children.push(r.proxy);
    }
    r.last.copy(world); r.seen = frame;
  }
  const near = (p, range, radius) => p.distanceToSquared(camera.position) < range * range && frustum.intersectsSphere(sphere.set(p, radius));
  function considerMeshes(object) {
    if (!object.visible) return;
    if (object.isMesh && object.material.depthWrite !== false && !object.material.transparent) consider(object, object, object.geometry, object.matrixWorld);
    for (const child of object.children) considerMeshes(child);
  }

  function collect() {
    for (const v of G.vehicles?.list || []) {
      if (v.built && v.group.visible) {
        if (v.lo && near(v.pos, CAR_RANGE, 4)) consider(v, null, v.lo.geometry, v.chassis.matrixWorld);
      } else if (v.batch?.lo && near(v.pos, CAR_RANGE, 4)) {   // parked cars are instances: one shoved along is drawn too
        if (v.quat) _q.copy(v.quat); else _q.setFromEuler(_e.set(0, v.heading, 0));
        consider(v, null, v.batch.lo.geometry, _m.compose(v.pos, _q, _one));
      }
    }
    // (people beyond the crowd's near range are taken out of the scene and drawn as one batch: they are not tracked)
    // The lead on foot is left out: followed by the camera they hardly move on screen, their swinging limbs are not
    // covered by one motion per body, and tracking them showed no sharper picture but left ripples on the road beside
    // their legs. In a car they are tracked, so they stay with it.
    const player = G.game?.world?.player, followed = player?.mode === 'foot' ? player.char : null;
    for (const c of G.characters?.list || []) if (c !== followed && c.group?.parent && c.group.visible && near(c.group.position, PERSON_RANGE, 2)) considerMeshes(c.group);
    for (const child of camera.children) considerMeshes(child);   // the first-person arms
  }

  // compile both programs now, not on the first frame something moves
  {
    const bone = new THREE.Bone(), sk = new THREE.SkinnedMesh(new THREE.BufferGeometry(), skinned);
    sk.bind(new THREE.Skeleton([bone]));
    list.add(new THREE.Mesh(new THREE.BufferGeometry(), rigid), sk);
    renderer.compile(list, G.camera);
    list.clear();
  }

  return {
    texture: target.texture,
    draws: 0,   // movers drawn this frame: post.js takes the plain path when there are none
    setSize(w, h) { target.setSize(w, h); shared.uSize.value.set(w, h); },
    // Call with the camera still shifted by this frame's jitter, after the scene (whose depth it reads);
    // p8, p9 are the unshifted terms of the projection.
    render(cam, depth, p8, p9) {
      camera = cam; frame++;
      _proj.copy(cam.projectionMatrix); _proj.elements[8] = p8; _proj.elements[9] = p9;
      curVP.multiplyMatrices(_proj, cam.matrixWorldInverse);
      frustum.setFromProjectionMatrix(curVP);
      list.children.length = 0;
      collect();
      prevVP.copy(curVP);
      this.draws = list.children.length;
      if (!this.draws) return;
      shared.tDepth.value = depth; shared.uNearFar.value.set(cam.near, cam.far);
      const alpha = renderer.getClearAlpha(), auto = renderer.autoClear;
      renderer.getClearColor(_clear);
      renderer.setRenderTarget(target); renderer.setClearColor(0x000000, 0); renderer.clear(true, false, false);
      renderer.autoClear = false;
      renderer.render(list, cam);
      renderer.autoClear = auto; renderer.setClearColor(_clear, alpha);
    },
  };
}
