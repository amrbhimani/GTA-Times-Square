// Wet-road mirror: the scene rendered from the camera mirrored about the local road grade, into a mipmapped linear
// HDR target that road and puddle materials sample (see docs/CONTRACT.md section 5).
//
// The clip plane is done with an oblique near plane on the mirrored camera's projection (as
// three's Reflector does), not with renderer.clippingPlanes, so no shader gets a second variant.
// Layer 2 is skipped. While this pass runs, `rendering` is true and the shared uniforms point at a
// black texture with uPlanarOn = 0, so a road material sampling tPlanar can never read the target
// it is being drawn into.
import * as THREE from 'three';

const CLIP_Y = 0.01;

export function createPlanar(G, renderer) {
  const rt = new THREE.WebGLRenderTarget(4, 4, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, colorSpace: THREE.LinearSRGBColorSpace,
    minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
    depthBuffer: true, stencilBuffer: false, samples: 0,
  });
  rt.texture.name = 'planar_reflection';
  rt.texture.anisotropy = 4;   // the road samples it with long, narrow footprints (streaks): keep them narrow sideways
  const black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); black.needsUpdate = true;
  const textureMatrix = new THREE.Matrix4();
  const uniforms = { tPlanar: { value: rt.texture }, uPlanarMatrix: { value: textureMatrix }, uPlanarOn: { value: 1 } };
  const vcam = new THREE.PerspectiveCamera();
  vcam.layers.set(0); vcam.layers.enable(6); vcam.matrixAutoUpdate = true;   // (6: the transient effects, index.js TRANSIENT_LAYER)

  const normal = new THREE.Vector3(0, 1, 0), camPos = new THREE.Vector3(), rot = new THREE.Matrix4();
  const look = new THREE.Vector3(), target = new THREE.Vector3(), view = new THREE.Vector3();
  const plane = new THREE.Plane(), clip = new THREE.Vector4(), q = new THREE.Vector4(), coplanar = new THREE.Vector3(0, CLIP_Y, 0);

  // What the mirror leaves out. It is a second render of the whole scene and nearly all of its cost is
  // geometry (2.65 M triangles on Times Square, 2.3 ms of a 7.8 ms geometry budget), while the road only
  // ever shows it as a streak or in a puddle. So (?mirrorcull=0 draws everything again):
  //   - anything that lies at road level (the road itself, markings, kerb tops, decals): it is under the
  //     mirror plane or a few centimetres above it, and was drawn only to be clipped away;
  //   - street furniture that does not glow (the props module: bins, hydrants, planters);
  //   - single small unlit meshes far from the camera (as before);
  //   - people beyond 40 m and moving vehicles beyond 160 m;
  //   - whatever a module has marked with G.render.setPassMask(object, { mirror: false }).
  // Everything emissive stays whatever its size: lamps, signals, signs and screens are what a wet road reflects.
  const cullOn = G.params.mirrorcull !== '0';
  const small = [], never = [], blocks = [], hidden = [], masked = new Set(), box = new THREE.Box3(), bc = new THREE.Vector3();
  // Street furniture (src/world/breakables.js) apart from the lamps: thin poles and bins that no blurred reflection shows.
  const furniture = (o) => o.name === 'merged_breakables' || o.name.startsWith('breakable_') && !/lamp/i.test(o.name);
  // Far cells' stand-in buildings beyond this are a few pixels of haze in the mirror, at a draw each.
  const PROXY_RANGE = 320, proxies = [];
  const glows = (m) => !!m && ((m.emissive && m.emissiveIntensity > 0 && (m.emissive.r + m.emissive.g + m.emissive.b) > 0) || m.isShaderMaterial || m.isMeshBasicMaterial || m.isSpriteMaterial || m.isPointsMaterial || m.isLineBasicMaterial);
  const anyGlow = (o) => (Array.isArray(o.material) ? o.material : [o.material]).some(glows);
  function collectSmall(scene) {
    small.length = 0; never.length = 0; blocks.length = 0; proxies.length = 0;
    const props = cullOn && G.props ? G.props.group : null;
    if (props) props.traverse((o) => { if (o.isMesh && o.userData.runoffProp === undefined) o.userData.runoffProp = !anyGlow(o); });
    scene.traverse((o) => {
      if (!o.isMesh || !o.geometry) return;
      if (cullOn && (o.userData.runoffProp || furniture(o))) { never.push(o); return; }
      if (cullOn && o.name.startsWith('backdrop_proxies')) { proxies.push(o); return; }
      // An instanced mesh that covers one neighbourhood (not the whole level) is left out when that
      // neighbourhood is far away. Today's parked cars are one mesh per car type across the level, so this
      // does nothing for them yet: it starts to work the moment they are instanced per block.
      if (cullOn && o.isInstancedMesh && !anyGlow(o)) { if (!o.boundingSphere) o.computeBoundingSphere(); if (o.boundingSphere && o.boundingSphere.radius < 90) blocks.push(o); return; }
      if (o.isInstancedMesh || o.isBatchedMesh || o.isSkinnedMesh || o.children.length) return;
      let r = o.userData.runoffMirrorR;
      if (r === undefined) {
        if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere();
        const bs = o.geometry.boundingSphere;
        // a mesh whose vertices sit far from its own origin (merged geometry) is judged by where it really is: keep it
        r = bs ? (bs.radius + bs.center.length()) * o.matrixWorld.getMaxScaleOnAxis() : 1e9;
        if (anyGlow(o)) r = 1e9;
        o.userData.runoffMirrorR = r;
        if (!o.geometry.boundingBox) o.geometry.computeBoundingBox();
        o.userData.runoffTopY = o.geometry.boundingBox ? topAboveGrade(o) : 1e9;
      }
      if (cullOn && o.userData.runoffTopY <= 0.45 && !anyGlow(o)) never.push(o);
      else if (r < 6) small.push(o);
    });
  }
  // How far a mesh stands above the street under it. On surveyed ground a road climbs with the hill, so its own box says
  // nothing: compare a spread of its vertices with the grade at each.
  const SAMPLES = 160;
  function topAboveGrade(o) {
    const top = box.copy(o.geometry.boundingBox).applyMatrix4(o.matrixWorld).max.y;
    if (!G.terrain) return top;
    const p = o.geometry.attributes.position; if (!p.array) return 1e9;   // (a streamed cell whose buffers are away)
    const step = Math.max(1, Math.floor(p.count / SAMPLES));
    let high = -Infinity;
    for (let i = 0; i < p.count && high <= 0.45; i += step) { bc.fromBufferAttribute(p, i).applyMatrix4(o.matrixWorld); high = Math.max(high, bc.y - G.gradeY(bc.x, bc.z)); }
    return high;
  }
  const hide = (o) => { if (o.visible) { o.visible = false; hidden.push(o); } };

  const api = {
    uniforms, texture: rt.texture, textureMatrix, rendering: false, target: rt, camera: vcam, enabled: true, masked, lightMode: null,
    setSize(w, h) { rt.setSize(Math.max(8, Math.round(w)), Math.max(8, Math.round(h))); },
    render(scene, camera) {
      camPos.setFromMatrixPosition(camera.matrixWorld);
      // Local horizontal approximation to the road under the eye.
      const base = G.gradeY(camPos.x, camPos.z);
      coplanar.y = base + CLIP_Y;
      if (!api.enabled || camPos.y <= coplanar.y + 0.02) { uniforms.uPlanarOn.value = 0; return false; }
      rot.extractRotation(camera.matrixWorld);
      // mirrored eye, look-at point and up vector
      view.copy(camPos); view.y = 2 * base - view.y;
      look.set(0, 0, -1).applyMatrix4(rot).add(camPos);
      target.copy(look); target.y = 2 * base - target.y;
      vcam.position.copy(view);
      vcam.up.set(0, 1, 0).applyMatrix4(rot); vcam.up.y = -vcam.up.y;
      vcam.lookAt(target);
      vcam.near = camera.near; vcam.far = camera.far;
      vcam.updateMatrixWorld();
      vcam.projectionMatrix.copy(camera.projectionMatrix);
      vcam.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
      // world position -> projective UV in the reflection texture
      textureMatrix.set(0.5, 0, 0, 0.5, 0, 0.5, 0, 0.5, 0, 0, 0.5, 0.5, 0, 0, 0, 1);
      textureMatrix.multiply(vcam.projectionMatrix).multiply(vcam.matrixWorldInverse);
      // oblique near plane: clip everything below the local road
      plane.setFromNormalAndCoplanarPoint(normal, coplanar).applyMatrix4(vcam.matrixWorldInverse);
      clip.set(plane.normal.x, plane.normal.y, plane.normal.z, plane.constant);
      const pm = vcam.projectionMatrix.elements;
      q.x = (Math.sign(clip.x) + pm[8]) / pm[0];
      q.y = (Math.sign(clip.y) + pm[9]) / pm[5];
      q.z = -1.0;
      q.w = (1.0 + pm[10]) / pm[14];
      clip.multiplyScalar(2.0 / clip.dot(q));
      pm[2] = clip.x; pm[6] = clip.y; pm[10] = clip.z + 1.0; pm[14] = clip.w;

      // Small unlit things far from the camera cannot be made out in a rough, half-resolution reflection:
      // leave them out of this pass (anything emissive stays, whatever its size: lamps, signals and signs
      // are what the wet road reflects).
      const fr = G.time ? G.time.frame | 0 : 0;
      if (fr < 4 || fr % 30 === 0 || !small.length) collectSmall(scene);
      hidden.length = 0;
      for (let i = 0; i < small.length; i++) {
        const o = small[i]; if (!o.visible) continue;
        const e = o.matrixWorld.elements, dx = e[12] - camPos.x, dz = e[14] - camPos.z;
        const lim = o.userData.runoffMirrorR < 1.3 ? 30 : 110;
        if (dx * dx + dz * dz > lim * lim) { o.visible = false; hidden.push(o); }
      }
      for (let i = 0; i < never.length; i++) hide(never[i]);
      for (const o of proxies) {
        const s = o.boundingSphere ?? o.geometry.boundingSphere; if (!s) continue;
        bc.copy(s.center).applyMatrix4(o.matrixWorld);
        if (Math.hypot(bc.x - camPos.x, bc.z - camPos.z) - s.radius > PROXY_RANGE) hide(o);
      }
      for (let i = 0; i < blocks.length; i++) { const o = blocks[i], lim = 70 + o.boundingSphere.radius; bc.copy(o.boundingSphere.center).applyMatrix4(o.matrixWorld); const dx = bc.x - camPos.x, dz = bc.z - camPos.z; if (dx * dx + dz * dz > lim * lim) hide(o); }
      for (const o of masked) hide(o);
      if (cullOn) {
        const cl = G.characters ? G.characters.list : null, vl = G.vehicles ? G.vehicles.list : null;
        if (cl) for (let i = 0; i < cl.length; i++) { const g = cl[i].group, dx = g.position.x - camPos.x, dz = g.position.z - camPos.z; if (dx * dx + dz * dz > 1600) hide(g); }
        if (vl) for (let i = 0; i < vl.length; i++) { const v = vl[i]; if (v.parked || !v.group) continue; const dx = v.group.position.x - camPos.x, dz = v.group.position.z - camPos.z; if (dx * dx + dz * dz > 25600) hide(v.group); }
      }
      // Pool lights in the mirror: only the nearest few (see lights.js mirrorMode). A lamp-lit wall 80 m
      // off is not what the road reflects; the lamp, the sign and the screen are, and those are emissive.
      if (api.lightMode) api.lightMode(true);

      const prevTarget = renderer.getRenderTarget();
      api.rendering = true;
      uniforms.tPlanar.value = black; uniforms.uPlanarOn.value = 0;
      renderer.setRenderTarget(rt);
      renderer.clear();
      renderer.render(scene, vcam);
      renderer.setRenderTarget(prevTarget);
      for (let i = 0; i < hidden.length; i++) hidden[i].visible = true;
      if (api.lightMode) api.lightMode(false);
      uniforms.tPlanar.value = rt.texture; uniforms.uPlanarOn.value = 1;
      api.rendering = false;
      return true;
    },
  };
  return api;
}

// GLSL a material can paste in to sample the mirror. `wp` world position, `n` world normal (its
// xz tilts the lookup, which is what breaks a reflection up on a rough wet surface), `rough` 0..1.
// Reflections on a wet road smear along the line of sight, so the taps are spread up and down the
// reflected image; a blurrier mip level is used as roughness grows.
export const PLANAR_GLSL = /* glsl */`
uniform sampler2D tPlanar; uniform mat4 uPlanarMatrix; uniform float uPlanarOn;
vec3 samplePlanar( vec3 wp, vec3 n, float rough, float jitter ) {
	vec4 pc = uPlanarMatrix * vec4( wp, 1.0 );
	vec2 uv = pc.xy / pc.w;
	// A rough wet surface smears a reflection along the line of sight: on screen that is a vertical
	// streak whose length depends on roughness, not on distance (it is an angle). Sideways it stays
	// narrow. The tilt of the micro-surface shifts the lookup the same way.
	uv += n.xz * vec2( 0.25, 1.0 );
	float streak = 0.004 + pow( rough, 1.35 ) * 0.62;
	float ty = float( textureSize( tPlanar, 0 ).y );
	float lod = clamp( max( rough * 6.0, log2( max( streak * ty / 11.0, 1.0 ) ) + 0.3 ), 0.0, 6.5 );
	vec3 acc = vec3( 0.0 ); float wsum = 0.0;
	for ( int i = 0; i < 11; i ++ ) {
		float t = ( float( i ) + jitter ) / 11.0 * 2.0 - 1.0;
		float w = exp( - t * t * 2.2 );
		vec2 u = uv + vec2( t * streak * 0.035, t * streak );
		acc += textureLod( tPlanar, clamp( u, 0.001, 0.999 ), lod ).rgb * w; wsum += w;
	}
	return acc / wsum;
}
`;
