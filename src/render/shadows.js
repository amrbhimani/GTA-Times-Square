// Cascaded sun shadows that work with every lit built-in material, including ones other modules
// extend through onBeforeCompile, without touching those materials.
//
// How: the sun is N real DirectionalLights (one per cascade, identical direction and colour), each
// with its own shadow map. The stock shader would add all N lights together, so the directional
// block of THREE.ShaderChunk.lights_fragment_begin is replaced, once, globally, before anything
// compiles: it lights the surface ONCE (with directionalLights[0]) and combines the cascades
// itself. No extra uniforms, so no per-material setup.
//
// The cascades are light-space squares centred a little ahead of the camera and snapped to whole
// shadow texels (stable under camera motion). They come in two kinds:
//   - the two widest ("full") draw every caster. The last one reaches 620 m up-sun, because a sun
//     6 degrees above the horizon lets a tower 300 m away shade this street.
//   - the tight ones near the camera draw only SMALL casters (cars, people, street furniture:
//     anything whose bounds are under 25 m), found by tagging them onto DETAIL_LAYER. The level's
//     big merged meshes were costing about 2 million triangles per cascade per frame, and their
//     shadows are large and soft anyway.
// A fragment's shadow is the darkest of: the tight chain, the mid cascade, the far cascade.
import * as THREE from 'three';

export const DETAIL_LAYER = 30;

const one = (idx, out) => /* glsl */`
			{
				vec3 csmP = ( directionalShadowMatrix[ ${idx} ] * vec4( csmWp + csmWn * directionalLightShadows[ ${idx} ].shadowNormalBias, 1.0 ) ).xyz;   // (orthographic: w is 1)
				vec2 csmE = abs( csmP.xy * 2.0 - 1.0 );
				float csmW = ( 1.0 - smoothstep( 0.84, 0.97, max( csmE.x, csmE.y ) ) ) * step( csmP.z, 1.0 ) * step( 0.0, csmP.z );
				if ( csmW > 0.0 ) {
					directionalLightShadow = directionalLightShadows[ ${idx} ];
					float csmS = getShadow( directionalShadowMap[ ${idx} ], directionalLightShadow.shadowMapSize, directionalLightShadow.shadowIntensity, directionalLightShadow.shadowBias, directionalLightShadow.shadowRadius, vec4( csmP, 1.0 ) );
					${out}
				}
			}`;

const CSM_BLOCK = /* glsl */`
#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )

	// RUNOFF cascades: every directional light is one cascade of the single sun.
	DirectionalLight directionalLight;
	directionalLight = directionalLights[ 0 ];
	getDirectionalLightInfo( directionalLight, directLight );

	#if defined( USE_SHADOWMAP ) && NUM_DIR_LIGHT_SHADOWS > 0

	#ifdef USE_CLEARCOAT
	if ( receiveShadow ) {
	#else
	if ( receiveShadow && dot( geometryNormal, directLight.direction ) > 0.0 ) {
	#endif

		DirectionalLightShadow directionalLightShadow;
		float csmLit = 1.0;
		// the surface point and its normal, in the world (three hands on one coordinate per cascade from every vertex instead)
		vec3 csmWp = ( geometryPosition - viewMatrix[ 3 ].xyz ) * mat3( viewMatrix );
		vec3 csmWn = transformNormalByInverseViewMatrix( nonPerturbedNormal, viewMatrix );

		// far cascade: every caster
		${one('NUM_DIR_LIGHT_SHADOWS - 1', 'csmLit = mix( 1.0, csmS, csmW );')}

		#if NUM_DIR_LIGHT_SHADOWS > 1
		// mid cascade: every caster, finer
		if ( csmLit > 0.01 ) {
			${one('NUM_DIR_LIGHT_SHADOWS - 2', 'csmLit = min( csmLit, mix( 1.0, csmS, csmW ) );')}
		}
		#endif

		#if NUM_DIR_LIGHT_SHADOWS > 2
		// tight cascades: small casters only, crisp, cross-faded from the tightest outward
		if ( csmLit > 0.01 ) {

			float csmDark = 0.0;
			float csmRemain = 1.0;

			#pragma unroll_loop_start
			for ( int i = 0; i < NUM_DIR_LIGHT_SHADOWS; i ++ ) {

				#if UNROLLED_LOOP_INDEX < ( NUM_DIR_LIGHT_SHADOWS - 2 )
				if ( csmRemain > 0.002 ) {
					${one('i', 'csmDark += csmRemain * csmW * ( 1.0 - csmS ); csmRemain *= 1.0 - csmW;')}
				}
				#endif

			}
			#pragma unroll_loop_end

			csmLit = min( csmLit, 1.0 - csmDark );

		}
		#endif

		directLight.color *= csmLit;

	}

	#endif

	RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );

#endif

`;

// Returns true if the chunk was patched (cascades usable), false if the engine's chunk no longer
// looks the way this expects (then the caller must fall back to a single shadowed light).
export function patchShadowChunks() {
  const src = THREE.ShaderChunk.lights_fragment_begin;
  if (src.includes('RUNOFF cascades')) return true;
  const start = src.indexOf('#if ( NUM_DIR_LIGHTS > 0 ) && defined( RE_Direct )');
  const end = src.indexOf('#if ( NUM_RECT_AREA_LIGHTS > 0 )');
  if (start < 0 || end < 0 || end < start) return false;
  // the per-vertex shadow coordinates go; the fragment has the matrices instead
  const C = THREE.ShaderChunk, uniform = 'uniform mat4 directionalShadowMatrix[ NUM_DIR_LIGHT_SHADOWS ];', coord = 'varying vec4 vDirectionalShadowCoord[ NUM_DIR_LIGHT_SHADOWS ];';
  const perVertex = 'vDirectionalShadowCoord[ i ] = directionalShadowMatrix[ i ] * shadowWorldPosition;';
  if (!C.shadowmap_pars_vertex.includes(uniform) || !C.shadowmap_pars_vertex.includes(coord) || !C.shadowmap_pars_fragment.includes(coord) || !C.shadowmap_vertex.includes(perVertex)) return false;
  C.shadowmap_pars_vertex = C.shadowmap_pars_vertex.replace(uniform, '').replace(coord, '');
  C.shadowmap_vertex = C.shadowmap_vertex.replace(perVertex, '');
  C.shadowmap_pars_fragment = C.shadowmap_pars_fragment.replace(coord, uniform);
  THREE.ShaderChunk.lights_fragment_begin = src.slice(0, start) + CSM_BLOCK + src.slice(end);
  return true;
}

// Put every small shadow caster on DETAIL_LAYER (in addition to its own layers), so the tight sun
// cascades and the local-light shadows can draw just those. Cheap: each mesh is measured once.
export function tagSmallCasters(scene, maxRadius = 25) {
  scene.traverse((o) => {
    if (!o.isMesh || !o.castShadow || o.userData.runoffCaster) return;
    let r = Infinity;
    if (o.isInstancedMesh) { if (!o.boundingSphere) o.computeBoundingSphere(); if (o.boundingSphere) r = o.boundingSphere.radius; }
    else if (o.geometry) { if (!o.geometry.boundingSphere) o.geometry.computeBoundingSphere(); if (o.geometry.boundingSphere) r = o.geometry.boundingSphere.radius; }
    r *= o.matrixWorld.getMaxScaleOnAxis();
    if (r < maxRadius) { o.layers.enable(DETAIL_LAYER); o.userData.runoffCaster = 1; } else o.userData.runoffCaster = 2;
  });
}

const RADII = { 1: [70], 2: [30, 190], 3: [11, 60, 230], 4: [9, 27, 80, 250] };
// Re-render cascade i every EVERY[i] frames, on frame % EVERY[i] === PHASE[i], so the slow ones
// never land on the same frame. A cascade that is not re-rendered keeps its old matrix, so it
// stays correct for static geometry; only moving objects update their shadow at the lower rate.
const EVERY = [1, 2, 4, 8];
const PHASE = [0, 1, 2, 4];
const LIGHT_DIST = 620;           // metres from the cascade centre back toward the sun (last cascade)
const DEPTH_RANGE = 1400;         // last cascade's far plane: casters and receivers along a raking sun

// PCF samples only depth. Use a one-channel color attachment instead of allocating four
// unused channels at shadow resolution. Keep the same depth format, comparison and filtering.
export function prepareShadowTarget(renderer, light) {
  const size = Math.min(light.shadow.mapSize.x, renderer.capabilities.maxTextureSize);
  const depth = new THREE.DepthTexture(size, size, THREE.UnsignedIntType);
  depth.name = light.name + '.shadowMap';
  depth.compareFunction = renderer.capabilities.reversedDepthBuffer ? THREE.GreaterEqualCompare : THREE.LessEqualCompare;
  depth.minFilter = depth.magFilter = THREE.LinearFilter;
  light.shadow.map = new THREE.WebGLRenderTarget(size, size, { format: THREE.RedFormat, depthTexture: depth });
  // The wide cascade pass can sample the other PCF maps before their first draw.
  // Allocate comparison textures up front so the sampler never sees a colour fallback.
  renderer.initRenderTarget(light.shadow.map);
}

export function createCascades(G, scene, sunDir, { count, mapSize, color, intensity }) {
  const radii = RADII[count] || RADII[3];
  const n = radii.length;
  const group = new THREE.Group(); group.name = 'sun_cascades';
  const lights = [];
  const right = new THREE.Vector3().crossVectors(new THREE.Vector3(0, 1, 0), sunDir).normalize();
  const up = new THREE.Vector3().crossVectors(sunDir, right).normalize();
  for (let i = 0; i < n; i++) {
    const r = radii[i];
    const l = new THREE.DirectionalLight(color, intensity);
    l.name = 'sun_cascade_' + i;
    l.castShadow = true;
    const size = mapSize;
    l.shadow.mapSize.set(size, size);
    prepareShadowTarget(G.renderer, l);
    // How far up-sun this cascade looks for casters, and how far down-sun it covers receivers.
    const last = i === n - 1, tight = i < n - 2;
    const dist = last ? LIGHT_DIST : Math.min(LIGHT_DIST, 45 + r * 3);
    const range = last ? DEPTH_RANGE : dist + 40 + r * 3;
    const c = l.shadow.camera; c.left = -r; c.right = r; c.top = r; c.bottom = -r; c.near = 1; c.far = range; c.updateProjectionMatrix();
    if (tight) c.layers.set(DETAIL_LAYER);
    const texel = (2 * r) / size;
    // A sun 6 degrees above the horizon rakes the ground, so the normal offset does the real work
    // (it moves the lookup downstream, where the stored depth is far greater); the constant bias
    // only has to cover depth quantisation.
    l.shadow.normalBias = Math.max(0.012, texel * 2.2);
    l.shadow.bias = -Math.max(0.03, texel * 2.5) / range;
    // A soft edge of roughly constant width on the ground: wider (in texels) in the sharp near cascade.
    l.shadow.radius = Math.min(3.2, Math.max(1.1, 0.02 / texel));
    l.shadow.autoUpdate = false; l.shadow.needsUpdate = true;
    l.userData.r = r; l.userData.texel = texel; l.userData.done = 0; l.userData.dist = dist;
    // update-rate slot: tightest every frame, next tight every 2nd, mid every 4th, far every 8th
    l.userData.slot = n === 1 ? 0 : last ? 3 : i === n - 2 ? (n === 2 ? 0 : 2) : Math.min(i, 1);
    group.add(l, l.target);
    lights.push(l);
  }
  scene.add(group);

  const fwd = new THREE.Vector3(), c = new THREE.Vector3(), everyFrame = G.params.shadowevery === '1';
  function update(camera, frame) {
    if (frame < 4 || frame % 30 === 0) tagSmallCasters(scene);
    camera.getWorldDirection(fwd); fwd.y = 0;
    if (fwd.lengthSq() > 1e-6) fwd.normalize(); else fwd.set(0, 0, -1);
    for (let i = 0; i < lights.length; i++) {
      const l = lights[i];
      const k = l.userData.slot;
      if (l.userData.done >= 2 && !everyFrame && frame % EVERY[k] !== PHASE[k]) continue;
      l.userData.done++;
      const r = l.userData.r, texel = l.userData.texel;
      c.copy(camera.position).addScaledVector(fwd, r * 0.62);
      c.y = Math.min(c.y, 30) * 0.5;
      const x = c.dot(right), y = c.dot(up);
      c.addScaledVector(right, Math.round(x / texel) * texel - x).addScaledVector(up, Math.round(y / texel) * texel - y);
      l.target.position.copy(c);
      l.position.copy(c).addScaledVector(sunDir, l.userData.dist);
      l.target.updateMatrixWorld(); l.updateMatrixWorld();
      l.shadow.needsUpdate = true;
    }
  }
  function setLight(colorHex, inten) { for (const l of lights) { l.color.set(colorHex); l.intensity = inten; } }
  // The sun moved (time of day): sunDir is the shared vector, already updated by the caller.
  // Re-derive the light-space axes and redraw every cascade on the next frames. A sun that only drifts (the running
  // clock, thousandths of a degree a frame) leaves each cascade to its turn: it keeps the direction it was drawn with.
  function setDir(drift = false) {
    right.crossVectors(new THREE.Vector3(0, 1, 0), sunDir).normalize();
    up.crossVectors(sunDir, right).normalize();
    if (!drift) for (const l of lights) l.userData.done = 0;
  }
  // Whether a point lies inside the widest tight cascade (the ones redrawn every frame or every other frame), with a
  // margin, in light space: render/index.js keeps moving casters there out of the slow wide cascades.
  const tightN = Math.max(0, n - 2), _d = new THREE.Vector3();
  function inTight(p, margin) {
    if (!tightN) return false;
    const l = lights[tightN - 1], r = l.userData.r - margin; if (r <= 0) return false;
    _d.subVectors(p, l.target.position);
    return Math.abs(_d.dot(right)) < r && Math.abs(_d.dot(up)) < r;
  }
  return { group, lights, sun: lights[0], update, setLight, setDir, radii, tightN, inTight };
}
