// Managed local lights.
//
// The world registers any number of lamps, signs and headlights. A fixed pool of real PointLights
// and SpotLights (created once, so the shader light counts never change and nothing recompiles) is
// re-pointed every frame at the registered lights that matter most to the camera.
//
// Hand-over is smooth without any timers: each light's strength is scaled by how far inside the
// cut it is (the cut being the score of the best light that did NOT get a slot). A light that is
// about to lose its slot has already faded to zero, and the one replacing it starts from zero, so
// nothing pops, and the result depends only on where the camera is (deterministic screenshots).
//
// halo: true lights also get a camera-facing glow (instanced quads, drawn by the post chain after
// the scene so they can test the scene depth for occlusion): the glare of a lamp in damp air.
import * as THREE from 'three';
import { fogGLSL } from './atmosphere.js';
import { prepareShadowTarget } from './shadows.js';

const MAX_HALOS = 768;

// The light grid. A pixel need not look at every pool light, only at those whose reach can touch it: each light that is
// on is entered, as one bit, in every screen column, screen row and depth slice its reach touches, and a pixel loops over
// the bits its own column, row and slice share. A light that is off, or whose reach is nowhere in view, is in none and
// costs nothing. Culling only, never fewer lights where one reaches. The grid sizes are design choices; the depth slices
// are spaced evenly in log depth between SLICE_NEAR and SLICE_FAR metres (nearer and farther pixels take the end ones).
const COLS = 24, ROWS = 16, SLICES = 16, SLICE_NEAR = 2, SLICE_FAR = 256;
const SLICE_SCALE = SLICES / Math.log2(SLICE_FAR / SLICE_NEAR), SLICE_BIAS = -Math.log2(SLICE_NEAR) * SLICE_SCALE;
// the faintest light the shaders still work out (patchLightFalloff): a light's reach ends where it falls below it
let lightFloor = 0;

// Real lamps and signs have size; a point light's 1/d^2 goes to infinity at a wall right behind
// it and burns a white disc into it. Soften the falloff as if every local source were about
// 0.65 m across. At street-lamp distances the change is far below 1 percent.
export function patchLightFalloff(unrolled = false, fast = true, minLight = 0.045, shadowNoise = false) {
  const C = THREE.ShaderChunk;
  const from = 'float distanceFalloff = 1.0 / max( pow( lightDistance, decayExponent ), 0.01 );';
  if (C.lights_pars_begin.includes(from)) C.lights_pars_begin = C.lights_pars_begin.replace(from, 'float distanceFalloff = 1.0 / ( pow( lightDistance, decayExponent ) + 0.42 );');

  // ?lightfast=0 switches the three things below off, for comparison (tools/perf notes: at 3456x2234 on
  // Times Square the four shadowed pool spots cost 4.4 ms of a 24.5 ms frame before this).
  if (fast) {
    // every pool light has decay 2: a multiply instead of pow()
    C.lights_pars_begin = C.lights_pars_begin.replace('1.0 / ( pow( lightDistance, decayExponent ) + 0.42 )', '1.0 / ( lightDistance * lightDistance + 0.42 )');
    // a light's reach is a hard cut-off: test it first, on the squared distance, before any other work
    for (const k of ['pointLight', 'spotLight']) {
      const at = `vec3 lVector = ${k}.position - geometryPosition;`;
      if (!C.lights_pars_begin.includes('RUNOFF reach ' + k)) C.lights_pars_begin = C.lights_pars_begin.replace(at, at + `
		// RUNOFF reach ${k}
		if ( ${k}.distance > 0.0 && dot( lVector, lVector ) >= ${k}.distance * ${k}.distance ) { light.color = vec3( 0.0 ); light.direction = vec3( 0.0, 0.0, 1.0 ); light.visible = false; return; }`);
    }
    // A pool light is worked out in full wherever it reaches a pixel at all, and much of where it reaches
    // it adds next to nothing: on Times Square 38% of the spot evaluations brought less than 0.1 units
    // (a lamp's own pool is 5 to 8). Below ?lightmin (0.045) a light is left out, fading in to twice that,
    // so the outermost skirt of each pool ends a little sooner and nothing pops.
    if (minLight > 0 && !C.lights_pars_begin.includes('rfPeak')) C.lights_pars_begin = C.lights_pars_begin.split('light.visible = ( light.color != vec3( 0.0 ) );').join(
      `float rfPeak = max( light.color.r, max( light.color.g, light.color.b ) ); light.color *= smoothstep( ${minLight.toFixed(4)}, ${(2 * minLight).toFixed(4)}, rfPeak ); light.visible = rfPeak > ${minLight.toFixed(4)};`);
    lightFloor = Math.max(0, minLight);
    // The soft shadow lookup turns a five-tap disc by a per-pixel angle; stock code works the disc out
    // again (five square roots, sines and cosines) for every shadow map a pixel reads, up to seven
    // times. The angle depends on the pixel only, so work it out once per pixel.
    const sp = C.shadowmap_pars_fragment, a0 = sp.indexOf('float getShadow( sampler2DShadow shadowMap'), a1 = sp.indexOf('return mix( 1.0, shadow, shadowIntensity );', a0);
    if (a0 >= 0 && a1 > a0 && !sp.includes('rfDiskReady')) {
      let body = sp.slice(a0, a1);
      for (let k = 0; k < 5; k++) body = body.replace(`vogelDiskSample( ${k}, 5, phi )`, `rfDisk[ ${k} ]`);
      body = body.replace('float phi = interleavedGradientNoise( gl_FragCoord.xy ) * PI2;', `if ( ! rfDiskReady ) {
					float phi = ${shadowNoise ? 'interleavedGradientNoise( gl_FragCoord.xy ) * PI2' : '0.7'};
					rfDisk[ 0 ] = vogelDiskSample( 0, 5, phi ); rfDisk[ 1 ] = vogelDiskSample( 1, 5, phi ); rfDisk[ 2 ] = vogelDiskSample( 2, 5, phi ); rfDisk[ 3 ] = vogelDiskSample( 3, 5, phi ); rfDisk[ 4 ] = vogelDiskSample( 4, 5, phi );
					rfDiskReady = true;
				}`);
      if (body.includes('rfDisk[ 4 ]')) C.shadowmap_pars_fragment = sp.slice(0, a0) + 'vec2 rfDisk[ 5 ]; bool rfDiskReady = false;\n\t\t' + body + sp.slice(a1);
    }
  }

  // The stock light loop runs the full BRDF for every pool light on every pixel, even where the
  // light is out of range, outside its cone, switched off or behind the surface (measured: about
  // 0.8 ms per pool light at 1080p). Skip those: the cost then follows the number of lights that
  // actually reach a pixel, which is what lets the pool be large.
  //
  // The stock loops are also written out once per light ("unrolled") in every lit shader: 56 copies
  // of the light code in each of about a hundred programs. Here the pool lights run in real loops;
  // only the few spots that carry a shadow map stay written out (a shadow sampler has to be picked
  // by a constant). Same lights, same arithmetic, the same picture to the last bit (compared), and
  // fragment shaders a third shorter (181 k -> 120 k characters for the largest), so each program is
  // quicker to build. ?unroll=1 brings the stock loops back for comparison.
  const src = C.lights_fragment_begin;
  const a = src.indexOf('#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )');
  const b = src.indexOf('#if ( NUM_SUN_LIGHTS > 0 ) && defined( RE_Direct )');
  const call = 'RE_Direct( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );';
  if (a >= 0 && b > a && !src.includes('RUNOFF light cull')) {
    const guarded = `// RUNOFF light cull
		#ifndef USE_CLEARCOAT
		if ( directLight.visible && dot( geometryNormal, directLight.direction ) > 0.0 ) {
		#else
		if ( directLight.visible ) {
		#endif
			${call}
		}`;
    const looped = `
#if ( NUM_POINT_LIGHTS > 0 ) && defined( RE_Direct )

	PointLight pointLight;
	#ifdef RF_LIGHT_GRID
	uvec2 rfSet = rfLightsAt( gl_FragCoord.xy, geometryPosition.z );
	for ( uint rfBits = rfSet.x; rfBits != 0u; rfBits &= rfBits - 1u ) {

		int rfL = RF_LOWEST( rfBits );
	#else
	for ( int rfL = 0; rfL < NUM_POINT_LIGHTS; rfL ++ ) {
	#endif

		pointLight = pointLights[ rfL ];
		getPointLightInfo( pointLight, geometryPosition, directLight );
		${guarded}

	}

#endif

#if ( NUM_SPOT_LIGHTS > 0 ) && defined( RE_Direct )

	SpotLight spotLight;

	#if defined( USE_SHADOWMAP ) && NUM_SPOT_LIGHT_SHADOWS > 0

	// the spots that carry a shadow map come first in the array
	SpotLightShadow spotLightShadow;
	#pragma unroll_loop_start
	for ( int i = 0; i < NUM_SPOT_LIGHT_SHADOWS; i ++ ) {

		spotLight = spotLights[ i ];
		getSpotLightInfo( spotLight, geometryPosition, directLight );
		spotLightShadow = spotLightShadows[ i ];
		${fast ? `// (only where this spot reaches the pixel and faces it: stock code read the shadow map everywhere)
		#ifndef USE_CLEARCOAT
		if ( directLight.visible && receiveShadow && dot( geometryNormal, directLight.direction ) > 0.0 )
		#else
		if ( directLight.visible && receiveShadow )
		#endif
			directLight.color *= getShadow( spotShadowMap[ i ], spotLightShadow.shadowMapSize, spotLightShadow.shadowIntensity, spotLightShadow.shadowBias, spotLightShadow.shadowRadius, vSpotLightCoord[ i ] );` : `directLight.color *= ( directLight.visible && receiveShadow ) ? getShadow( spotShadowMap[ i ], spotLightShadow.shadowMapSize, spotLightShadow.shadowIntensity, spotLightShadow.shadowBias, spotLightShadow.shadowRadius, vSpotLightCoord[ i ] ) : 1.0;`}
		${guarded}

	}
	#pragma unroll_loop_end
	#define RF_SPOT_FIRST NUM_SPOT_LIGHT_SHADOWS

	#else

	#define RF_SPOT_FIRST 0

	#endif

	#ifdef RF_LIGHT_GRID
	for ( uint rfBits = rfSet.y & ~ ( ( 1u << RF_SPOT_FIRST ) - 1u ); rfBits != 0u; rfBits &= rfBits - 1u ) {

		int rfL = RF_LOWEST( rfBits );
	#else
	for ( int rfL = RF_SPOT_FIRST; rfL < NUM_SPOT_LIGHTS; rfL ++ ) {
	#endif

		spotLight = spotLights[ rfL ];
		getSpotLightInfo( spotLight, geometryPosition, directLight );
		${guarded}

	}
	#undef RF_SPOT_FIRST

#endif

`;
    C.lights_fragment_begin = src.slice(0, a) + (unrolled ? src.slice(a, b).split(call).join(guarded) : looped) + src.slice(b);
  }
}

// One uniform buffer for the whole light pool. Stock three.js uploads every light's fields one by one (320 calls for
// 56 lights) into every shader program, again for each camera, because the positions are in view space: a quarter
// of the main thread's frame, with 150 programs and the mirror. Here the lit programs read one std140 block, written
// once per render of the scene. Same values, same picture. ?lightubo=0 for the stock uniforms, for comparison.
// Every program with this block finds it at binding point 0, the default, so programs need no setting up.
const POINT_FLOATS = 12, SPOT_FLOATS = 16;   // std140 sizes of three's PointLight and SpotLight structs
function patchLightBlock() {
  const C = THREE.ShaderChunk;
  const P = 'uniform PointLight pointLights[ NUM_POINT_LIGHTS ];', S = 'uniform SpotLight spotLights[ NUM_SPOT_LIGHTS ];';
  if (!C.lights_pars_begin.includes(P) || !C.lights_pars_begin.includes(S)) return false;
  // (renamed inside the block: three looks active uniforms up by name and would go on uploading a "pointLights")
  C.lights_pars_begin = C.lights_pars_begin.replace(P, '').replace(S, '') + `
#if NUM_POINT_LIGHTS > 0 && NUM_SPOT_LIGHTS > 0
	layout( std140 ) uniform RunoffLights {
		PointLight rfPointLights[ NUM_POINT_LIGHTS ]; SpotLight rfSpotLights[ NUM_SPOT_LIGHTS ];
		uvec4 rfCols[ ${COLS} ]; uvec4 rfRows[ ${ROWS} ]; uvec4 rfSlices[ ${SLICES} ];
		vec4 rfCell;   // columns and rows per pixel, slice = log2( depth ) * z + w
	};
	#define pointLights rfPointLights
	#define spotLights rfSpotLights
	#define RF_LIGHT_GRID
	// the pool lights that may reach a pixel: bit i of x is point light i, of y spot light i
	uvec2 rfLightsAt( vec2 pixel, float viewZ ) {
		ivec2 c = min( ivec2( pixel * rfCell.xy ), ivec2( ${COLS - 1}, ${ROWS - 1} ) );
		int s = int( clamp( log2( - viewZ ) * rfCell.z + rfCell.w, 0.0, ${SLICES - 1}.0 ) );
		return rfCols[ c.x ].xy & rfRows[ c.y ].xy & rfSlices[ s ].xy;
	}
	// the index of the lowest set bit of a word that has one (a lone bit is exact as a float: read its exponent)
	#define RF_LOWEST( bits ) ( int( floatBitsToUint( float( bits & ( ~ bits + 1u ) ) ) >> 23 ) - 127 )
#endif
`;
  return true;
}
function createLightBlock(renderer, scene, pointPool, spotPool) {
  const gl = renderer.getContext();
  const lightFloats = pointPool.length * POINT_FLOATS + spotPool.length * SPOT_FLOATS;
  const colAt = lightFloats, rowAt = colAt + COLS * 4, sliceAt = rowAt + ROWS * 4, cellAt = sliceAt + SLICES * 4;
  const data = new Float32Array(cellAt + 4), bits = new Uint32Array(data.buffer), size = new THREE.Vector2();
  const pos = new THREE.Vector3(), dir = new THREE.Vector3(), RING = 8;   // (a few buffers in turn: the GPU may still be reading the last pass's)
  let buffers = [], next = 0, proj = null, perspective = true;
  renderer.domElement.addEventListener('webglcontextrestored', () => { buffers = []; });

  // Set `bit` of word `word` in every column (or row) the sphere can cover: those whose two boundary planes it is not
  // wholly outside of. v and z are the centre's x (or y) and z in view space; scale and shift come from the projection.
  function span(at, count, scale, shift, v, z, r, word, bit) {
    let e = shift - 1, from = (scale * v + e * z) / Math.hypot(scale, e);
    for (let i = 0; i < count; i++) {
      e = shift - 1 + 2 * (i + 1) / count;
      const to = (scale * v + e * z) / Math.hypot(scale, e);
      if (from >= -r && to <= r) bits[at + i * 4 + word] |= bit;
      from = to;
    }
  }
  const sliceOf = (depth) => (depth > SLICE_NEAR ? Math.min(SLICES - 1, Math.floor(Math.log2(depth) * SLICE_SCALE + SLICE_BIAS)) : 0);
  // How far a light of brightest channel `peak` reaches: its cut-off distance (0: none), or sooner, where it falls
  // below the floor under which the shader leaves it out (patchLightFalloff; it falls off at least as 1 / d^2).
  const reachOf = (distance, peak) => Math.min(distance > 0 ? distance : Infinity, lightFloor > 0 ? Math.sqrt(peak / lightFloor) : Infinity);
  // Enter a sphere in view space that holds everything a light reaches in the grid.
  function enter(word, i, x, y, z, r) {
    if (!perspective) r = Infinity;   // (no such camera draws the game; it would take every light)
    else if (z - r >= 0) return;      // wholly behind the eye
    const bit = 1 << i;
    for (let s = sliceOf(-z - r), last = sliceOf(-z + r); s <= last; s++) bits[sliceAt + s * 4 + word] |= bit;
    span(colAt, COLS, proj[0], proj[8], x, z, r, word, bit);
    span(rowAt, ROWS, proj[5], proj[9], y, z, r, word, bit);
  }

  scene.onBeforeRender = (_renderer, _scene, camera, target) => {
    const view = camera.matrixWorldInverse;
    proj = camera.projectionMatrix.elements; perspective = proj[11] === -1;
    bits.fill(0, colAt, cellAt);
    if (target) size.set(target.viewport.z, target.viewport.w); else renderer.getDrawingBufferSize(size);
    data[cellAt] = COLS / size.x; data[cellAt + 1] = ROWS / size.y; data[cellAt + 2] = SLICE_SCALE; data[cellAt + 3] = SLICE_BIAS;
    let o = 0;
    for (let i = 0; i < pointPool.length; i++) {
      const l = pointPool[i];
      pos.setFromMatrixPosition(l.matrixWorld).applyMatrix4(view);
      data[o] = pos.x; data[o + 1] = pos.y; data[o + 2] = pos.z;
      data[o + 4] = l.color.r * l.intensity; data[o + 5] = l.color.g * l.intensity; data[o + 6] = l.color.b * l.intensity;
      data[o + 7] = l.distance; data[o + 8] = l.decay;
      const peak = Math.max(data[o + 4], data[o + 5], data[o + 6]);
      if (peak > 0) enter(0, i, pos.x, pos.y, pos.z, reachOf(l.distance, peak));
      o += POINT_FLOATS;
    }
    // (three puts the spots that cast shadows first; the pool is already in that order)
    for (let i = 0; i < spotPool.length; i++) {
      const l = spotPool[i];
      pos.setFromMatrixPosition(l.matrixWorld); dir.setFromMatrixPosition(l.target.matrixWorld);
      dir.subVectors(pos, dir).transformDirection(view); pos.applyMatrix4(view);
      const cos = Math.cos(l.angle);
      data[o] = pos.x; data[o + 1] = pos.y; data[o + 2] = pos.z;
      data[o + 4] = dir.x; data[o + 5] = dir.y; data[o + 6] = dir.z;
      data[o + 8] = l.color.r * l.intensity; data[o + 9] = l.color.g * l.intensity; data[o + 10] = l.color.b * l.intensity;
      data[o + 11] = l.distance; data[o + 12] = l.decay; data[o + 13] = cos; data[o + 14] = Math.cos(l.angle * (1 - l.penumbra));
      // The sphere round the lit cone, which is much smaller than the sphere of the light's reach: `along` metres down
      // the beam (dir points back up it), of radius `r`.
      const peak = Math.max(data[o + 8], data[o + 9], data[o + 10]);
      if (peak > 0) {
        const reach = reachOf(l.distance, peak), narrow = cos >= Math.SQRT1_2;
        const along = narrow ? reach / (2 * cos) : reach * cos, r = narrow ? along : reach * Math.sin(l.angle);
        enter(1, i, pos.x - dir.x * along, pos.y - dir.y * along, pos.z - dir.z * along, r);
      }
      o += SPOT_FLOATS;
    }
    next = (next + 1) % RING;
    gl.bindBufferBase(gl.UNIFORM_BUFFER, 0, buffers[next] ??= gl.createBuffer());
    gl.bufferData(gl.UNIFORM_BUFFER, data, gl.DYNAMIC_DRAW);
  };
}

export function createLights(G, scene, { points = 24, spots = 8, fog, shadowSpots = 0, shadowSize = 1024, casterLayer = 30 }) {
  const registered = [];
  const pointPool = [], spotPool = [];
  points = Math.min(points, 32); spots = Math.min(spots, 32);   // (the light grid holds a light as one bit of a word)
  const group = new THREE.Group(); group.name = 'light_pool';
  for (let i = 0; i < points; i++) { const l = new THREE.PointLight(0xffffff, 0, 30, 2); l.position.set(0, -500, 0); group.add(l); pointPool.push(l); }
  for (let i = 0; i < spots; i++) {
    const l = new THREE.SpotLight(0xffffff, 0, 60, 0.5, 0.5, 2); l.position.set(0, -500, 0); l.target.position.set(0, -501, 0);
    // The first few pool spots cast shadows (always, so the shader never changes): they are given
    // to the spots that matter most, and only small casters are drawn into them (cars, people,
    // street furniture), which is what makes a car sit on the road under a street lamp.
    if (i < shadowSpots) {
      l.castShadow = true;
      l.shadow.mapSize.set(shadowSize, shadowSize);
      prepareShadowTarget(G.renderer, l);
      l.shadow.camera.near = 0.8;
      l.shadow.camera.layers.set(casterLayer);
      l.shadow.bias = -0.0004; l.shadow.normalBias = 0.04; l.shadow.radius = 2.2;
      l.shadow.autoUpdate = false; l.shadow.needsUpdate = true;
    }
    group.add(l, l.target); spotPool.push(l);
  }
  scene.add(group);
  if (points > 0 && spots > 0 && G.params.lightubo !== '0' && patchLightBlock()) createLightBlock(G.renderer, scene, pointPool, spotPool);

  // Time of day: every light belongs to a category (the module that registered it, unless the caller
  // names one) and each category has a gain, so "street lamps off at midday" is one number in
  // src/data/tod.js. Categories without a gain run at 1 (signals, vehicle lamps, muzzle flashes).
  const gains = {};
  const api = { cat: 'boot' }, trim = G.params.headtrim !== '0', fwdTerm = G.params.poolfwd === '1';
  const gainOf = (h) => gains[h.cat] ?? 1;
  function addLight(o = {}) {
    const h = {
      cat: o.cat || api.cat, _i: 0,
      type: o.type === 'spot' ? 'spot' : 'point',
      pos: new THREE.Vector3(...(o.pos || [0, 3, 0])),
      dir: new THREE.Vector3(...(o.dir || [0, -1, 0])).normalize(),
      color: new THREE.Color(o.color ?? 0xffd2a0),
      intensity: o.intensity ?? 40, distance: o.distance ?? 30,
      angle: o.angle ?? 0.6, penumbra: o.penumbra ?? 0.6,
      on: o.on ?? true, halo: !!o.halo || !!o.haloOnly, haloSize: o.haloSize ?? 1.2,
      haloOnly: !!o.haloOnly,   // extension: draw the glow but light nothing (an emissive panel that already has its own light)
      haloCore: o.haloCore ?? 1, // extension: 1 = point-like source with a hot centre (lamp, headlight), 0 = soft glow only (a sign panel)
      weight: 0, _s: 0,
      set(p) {
        for (const k in p) {
          if (k === 'pos') h.pos.set(p.pos[0], p.pos[1], p.pos[2]);
          else if (k === 'dir') h.dir.set(p.dir[0], p.dir[1], p.dir[2]).normalize();
          else if (k === 'color') h.color.set(p.color);
          else h[k] = p[k];
        }
        return h;
      },
      remove() { const i = registered.indexOf(h); if (i >= 0) { registered.splice(i, 1); surveyDue = true; } },
    };
    registered.push(h); surveyDue = true;
    return h;
  }

  // ---- slot assignment -----------------------------------------------------------------------
  const pts = [], sps = [], farList = [], FAR_CUT = 260;
  const fwd = new THREE.Vector3(), tmp = new THREE.Vector3();
  const byScore = (a, b) => a._s - b._s;
  function score(h, cp) {
    tmp.subVectors(h.pos, cp);
    const d = tmp.length();
    const along = tmp.dot(fwd);
    // Distance beyond the light's own reach counts fully; distance inside it only a little.
    let s = Math.max(0, d - h.distance) + d * 0.3;
    // Entirely behind the camera: it cannot light anything in view.
    if (fwdTerm && along < -h.distance) s += 200 + (-along - h.distance) * 4;
    // Brighter lights win ties.
    s -= Math.min(6, Math.sqrt(h.intensity) * 0.12);
    return s;
  }
  function weigh(list, n) {
    list.sort(byScore);
    if (list.length <= n) { for (let i = 0; i < list.length; i++) list[i].weight = 1; return; }
    const cut = list[n]._s;
    const band = Math.max(5, Math.abs(cut) * 0.18);
    for (let i = 0; i < list.length; i++) list[i].weight = i < n ? Math.min(1, Math.max(0, (cut - list[i]._s) / band)) : 0;
  }
  // The city registers about 8000 lights and a frame uses the nearest few dozen, plus the nearest MAX_HALOS glows. So
  // the whole list is gone through only now and then (every SURVEY_EVERY frames, after SURVEY_MOVE metres, or when a light comes or
  // goes), keeping those near enough to matter before the next time, and a frame looks at those alone.
  const SURVEY_EVERY = 15, SURVEY_MOVE = 8, SURVEY_MARGIN = 30, HALO_SPARE = 256;
  const nearLights = [], nearHalos = [], surveyPos = new THREE.Vector3();
  let surveyDue = true, surveyAge = 0, haloDist = new Float32Array(0);
  function survey(cp) {
    if (!surveyDue && ++surveyAge < SURVEY_EVERY && surveyPos.distanceToSquared(cp) < SURVEY_MOVE * SURVEY_MOVE) return;
    surveyDue = false; surveyAge = 0; surveyPos.copy(cp);
    nearLights.length = nearHalos.length = 0;
    if (haloDist.length < registered.length) haloDist = new Float32Array(registered.length * 2);
    let n = 0, nPoints = 0, nSpots = 0;
    for (const h of registered) {
      const d2 = h._hd = h.pos.distanceToSquared(cp);
      if (h.halo && h.on && h.intensity * gainOf(h) > 0) haloDist[n++] = d2;
      if (h.haloOnly || score(h, cp) > FAR_CUT + SURVEY_MARGIN) { h.weight = 0; continue; }
      nearLights.push(h);
      if (h.on) { if (h.type === 'spot') nSpots++; else nPoints++; }
    }
    // (few lights about: every one counts, as update() expects)
    if (nPoints <= pointPool.length || nSpots <= spotPool.length) { nearLights.length = 0; for (const h of registered) if (!h.haloOnly) nearLights.push(h); }
    const want = MAX_HALOS + HALO_SPARE, cut = n > want ? haloDist.subarray(0, n).sort()[want] : Infinity;
    for (const h of registered) if (h.halo) { if (h._hd <= cut) nearHalos.push(h); else h._hs = false; }
  }
  function update(camera) {
    const cp = camera.position;
    camera.getWorldDirection(fwd);
    survey(cp);
    pts.length = 0; sps.length = 0;
    // (a light further than FAR_CUT beyond its own reach scores far worse than any of the pool's nearest: it is left
    // out of the sort, unless so few lights are near that every one counts)
    let far = 0;
    for (let i = 0; i < nearLights.length; i++) {
      const h = nearLights[i];
      h._i = h.intensity * gainOf(h);
      if (!h.on || !(h._i > 0) || h.haloOnly) { h.weight = 0; continue; }
      h._s = score(h, cp);
      if (h._s > FAR_CUT) { h.weight = 0; far++; farList.push(h); continue; }
      (h.type === 'spot' ? sps : pts).push(h);
    }
    const needPoints = pts.length <= pointPool.length, needSpots = sps.length <= spotPool.length;
    if (far && (needPoints || needSpots)) for (const h of farList) {
      if (h.type === 'spot') { if (needSpots) sps.push(h); }
      else if (needPoints) pts.push(h);
    }
    farList.length = 0;
    weigh(pts, pointPool.length); weigh(sps, spotPool.length);
    for (let i = 0; i < pointPool.length; i++) {
      const l = pointPool[i], h = pts[i];
      if (!h || h.weight <= 0) { l.intensity = 0; continue; }
      l.position.copy(h.pos); l.color.copy(h.color); l.intensity = h._i * h.weight; l.distance = h.distance;
    }
    for (let i = 0; i < spotPool.length; i++) {
      const l = spotPool[i], h = sps[i];
      if (!h || h.weight <= 0) { l.intensity = 0; continue; }
      l.position.copy(h.pos); l.target.position.copy(h.pos).add(h.dir);
      l.color.copy(h.color); l.intensity = h._i * h.weight; l.distance = h.distance; l.angle = h.angle; l.penumbra = h.penumbra;
      // Headlights: on a street with traffic they were two thirds of all the light work a pixel of road did
      // (5.3 of the 8 spots reaching a typical point downtown), each a 31 degree cone 46 to 70 m long. A dipped
      // beam is narrower and shorter than that: the cone is drawn at 0.82 of its angle and 0.85 of its reach,
      // which more than halves the ground each one covers. (?headtrim=0 for the registered values.)
      if (trim && h.intensity >= 1000 && h.cat === 'vehicle') { l.angle = h.angle * 0.82; l.distance = h.distance * 0.85; }
      if (i < shadowSpots) {
        // the shadow fades out as this spot nears the edge of the shadowed set, so it never pops
        let s = 1;
        if (sps.length > shadowSpots) { const cut = sps[shadowSpots]._s; s = Math.min(1, Math.max(0, (cut - h._s) / Math.max(3, Math.abs(cut) * 0.2))); }
        l.shadow.intensity = s;
        // Each shadowed spot redraws its map every other frame, half of them on each (map and matrix stay a
        // matched pair, so the shadow is always consistent; a moving caster's shadow is one frame late at
        // worst). A slot that was just handed to another light redraws at once.
        const fr = G.time ? G.time.frame | 0 : 0;
        const fresh = l.userData.h !== h; l.userData.h = h;
        l.shadow.needsUpdate = s > 0 && (fresh || fr < 8 || ((fr + i) & 1) === 0);
      }
    }
    updateHalos(cp);
    lastCam.copy(cp);
  }
  const lastCam = new THREE.Vector3();
  // While the wet-road mirror is drawn only the nearest few pool lights stay on (?mirrorlights=<spots>,<points>,
  // default 6,4; "all" keeps every one). The pool is in order of importance, so "the first few" is the right set.
  const mk = (G.params.mirrorlights || '6,4').split(',').map(Number), mirrorAll = G.params.mirrorlights === 'all';
  function mirrorMode(on) {
    if (mirrorAll) return;
    // The tail of each pool goes dark, which leaves it out of the light grid for this pass. The shader layout and
    // all shadow slots are identical in both passes, so a new material can use the same compiled program.
    for (let i = mk[0] | 0; i < spotPool.length; i++) { const l = spotPool[i]; if (on) { l.userData.keep = l.intensity; l.intensity = 0; } else l.intensity = l.userData.keep; }
    for (let i = (mk[1] ?? 4) | 0; i < pointPool.length; i++) { const l = pointPool[i]; if (on) { l.userData.keep = l.intensity; l.intensity = 0; } else l.intensity = l.userData.keep; }
  }
  // What the pool is doing right now (for stats / tuning): [intensity, reach, weight, distance to camera, y, colour]
  function debug() {
    const row = (h) => [Math.round(h.intensity), h.distance, +h.weight.toFixed(2), +h.pos.distanceTo(lastCam).toFixed(1), +h.pos.y.toFixed(1), h.color.getHexString()];
    return { points: pts.length, spots: sps.length, nearPoints: pts.slice(0, 10).map(row), nearSpots: sps.slice(0, 6).map(row) };
  }

  // ---- halos ---------------------------------------------------------------------------------
  const quad = new THREE.InstancedBufferGeometry();
  quad.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 1, -1, 0, 1, 1, 0, -1, 1, 0]), 3));
  quad.setIndex([0, 1, 2, 0, 2, 3]);
  const aPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX_HALOS * 3), 3); aPos.setUsage(THREE.DynamicDrawUsage);
  const aCol = new THREE.InstancedBufferAttribute(new Float32Array(MAX_HALOS * 3), 3); aCol.setUsage(THREE.DynamicDrawUsage);
  const aDir = new THREE.InstancedBufferAttribute(new Float32Array(MAX_HALOS * 4), 4); aDir.setUsage(THREE.DynamicDrawUsage);
  const aSize = new THREE.InstancedBufferAttribute(new Float32Array(MAX_HALOS), 1); aSize.setUsage(THREE.DynamicDrawUsage);
  quad.setAttribute('iPos', aPos); quad.setAttribute('iCol', aCol); quad.setAttribute('iDir', aDir); quad.setAttribute('iSize', aSize);
  quad.instanceCount = 0;
  const haloUniforms = {
    tDepth: { value: null }, uNearFar: { value: new THREE.Vector2(0.1, 2500) },
    uFogColor: { value: new THREE.Color(0x6e6478) }, uFogDensity: { value: 0.004 }, uGain: { value: 1 },
  };
  const haloMat = new THREE.ShaderMaterial({
    uniforms: haloUniforms, transparent: true, depthTest: false, depthWrite: false, blending: THREE.AdditiveBlending, fog: false, toneMapped: false,
    vertexShader: /* glsl */`
      uniform sampler2D tDepth; uniform vec2 uNearFar; uniform vec3 uFogColor; uniform float uFogDensity; uniform float uGain;
      attribute vec3 iPos; attribute vec3 iCol; attribute vec4 iDir; attribute float iSize;
      varying vec2 vUv; varying vec3 vCol; varying float vFog; varying float vCore;
      ${fogGLSL(fog)}
      float linZ( float d ) { float z = d * 2.0 - 1.0; return 2.0 * uNearFar.x * uNearFar.y / ( uNearFar.y + uNearFar.x - z * ( uNearFar.y - uNearFar.x ) ); }
      float visAt( vec2 uv, float z ) {
        // a lamp just outside the frame is tested at the nearest pixel inside it, so a lamp hidden
        // behind a building does not glow in from the edge of the screen
        return step( z, linZ( texture2D( tDepth, clamp( uv, 0.002, 0.998 ) ).x ) );
      }
      void main() {
        vec4 mv = viewMatrix * vec4( iPos, 1.0 );
        float dist = length( mv.xyz );
        float aSz = abs( iSize ); vCore = iSize < 0.0 ? 0.0 : 1.0;
        // (grows only slowly with distance: two headlights 1.4 m apart must still read as two at 60 m)
        float size = aSz * ( 1.0 + dist * 0.012 );
        vUv = position.xy;
        vec4 c = projectionMatrix * mv;
        float vis = 0.0;
        if ( c.w > 0.05 ) {
          vec2 uv = c.xy / c.w * 0.5 + 0.5;
          // the lamp's own lens sits around this point, so test a little nearer the camera
          float z = - mv.z - ( 0.3 + 0.012 * dist + aSz * 0.12 );
          vec2 px = 2.5 / vec2( textureSize( tDepth, 0 ) );
          vis = ( visAt( uv, z ) * 2.0 + visAt( uv + vec2( px.x, 0.0 ), z ) + visAt( uv - vec2( px.x, 0.0 ), z ) + visAt( uv + vec2( 0.0, px.y ), z ) + visAt( uv - vec2( 0.0, px.y ), z ) ) / 6.0;
        }
        vec3 toCam = normalize( cameraPosition - iPos );
        // a spot glares at you when you stand in (or near) its beam; iDir.w is the cone half-angle, 0 for a point
        float facing = 1.0;
        if ( iDir.w > 0.0 ) {
          float dc = dot( iDir.xyz, toCam );
          facing = 0.04 + 0.96 * smoothstep( cos( min( iDir.w * 1.25 + 0.25, 3.1 ) ), cos( iDir.w * 0.6 ), dc );
        }
        vec4 fg = runoffFog( iPos - cameraPosition, cameraPosition.y, uFogColor, uFogDensity );
        vFog = fg.a;
        vCol = iCol * vis * facing * uGain * ( 1.0 - 0.75 * fg.a );
        mv.xy += position.xy * size;
        gl_Position = projectionMatrix * mv;
        if ( vis <= 0.0 || c.w <= 0.05 ) gl_Position = vec4( 2.0, 2.0, 2.0, 1.0 );
      }`,
    fragmentShader: /* glsl */`
      varying vec2 vUv; varying vec3 vCol; varying float vFog; varying float vCore;
      void main() {
        float r2 = dot( vUv, vUv );
        float r = sqrt( r2 );
        // a small hot core, a tight halo, and only a faint veil beyond it
        float core = exp( - r2 * 420.0 ) * 1.5 * vCore;
        float mid = exp( - r2 * 60.0 ) * 0.16;
        float wide = pow( max( 1.0 - r, 0.0 ), 4.0 ) * ( 0.012 + 0.05 * vFog );
        // the very brightest sources (headlights, light bars, a lamp glaring straight at the lens) throw a
        // six-point star, as a stopped-down lens does; dim sources get none
        float star = 0.0;
        float sk = vCore * smoothstep( 3.5, 14.0, max( vCol.r, max( vCol.g, vCol.b ) ) );
        if ( sk > 0.0 ) {
          vec2 p0 = vec2( 0.9659 * vUv.x - 0.2588 * vUv.y, 0.2588 * vUv.x + 0.9659 * vUv.y );
          vec2 p1 = vec2( 0.5 * p0.x - 0.866 * p0.y, 0.866 * p0.x + 0.5 * p0.y );
          vec2 p2 = vec2( 0.5 * p0.x + 0.866 * p0.y, - 0.866 * p0.x + 0.5 * p0.y );
          float fall = exp( - r * 4.5 ) * ( 1.0 - smoothstep( 0.7, 1.0, r ) );
          star = ( exp( - abs( p0.y ) * 220.0 ) + exp( - abs( p1.y ) * 220.0 ) + exp( - abs( p2.y ) * 220.0 ) ) * fall * 0.22 * sk;
        }
        gl_FragColor = vec4( vCol * ( core + mid + wide + star ), 1.0 );
      }`,
  });
  const haloMesh = new THREE.Mesh(quad, haloMat); haloMesh.frustumCulled = false; haloMesh.name = 'light_halos';
  const haloScene = new THREE.Scene(); haloScene.add(haloMesh); haloScene.matrixWorldAutoUpdate = false;

  // More halos than the instance buffer holds (a city): the nearest ones, not the first registered.
  const haloCand = [], byHaloD = (a, b) => a._hd - b._hd;
  function updateHalos(cp) {
    let n = 0;
    const P = aPos.array, C = aCol.array, D = aDir.array, S = aSize.array;
    haloCand.length = 0;
    for (let i = 0; i < nearHalos.length; i++) { const h = nearHalos[i]; if (h.on && h.intensity * gainOf(h) > 0) haloCand.push(h); }
    // (a halo drawn last frame keeps its place against one a little nearer, so lamps on a moving car at the cut do not
    // swap with a static lamp every frame: the choice only changes when distances change by more than a fifth)
    if (haloCand.length > MAX_HALOS) { for (const h of haloCand) h._hd = ((h.pos.x - cp.x) ** 2 + (h.pos.y - cp.y) ** 2 + (h.pos.z - cp.z) ** 2) * (h._hs ? 0.64 : 1); haloCand.sort(byHaloD); for (let i = 0; i < haloCand.length; i++) haloCand[i]._hs = i < MAX_HALOS; }
    for (let i = 0; i < haloCand.length && n < MAX_HALOS; i++) {
      const h = haloCand[i];
      const hi = h.intensity * gainOf(h);
      const k = 0.13 * Math.pow(hi, 0.62);
      P[n * 3] = h.pos.x; P[n * 3 + 1] = h.pos.y; P[n * 3 + 2] = h.pos.z;
      C[n * 3] = h.color.r * k; C[n * 3 + 1] = h.color.g * k; C[n * 3 + 2] = h.color.b * k;
      D[n * 4] = h.dir.x; D[n * 4 + 1] = h.dir.y; D[n * 4 + 2] = h.dir.z; D[n * 4 + 3] = h.type === 'spot' ? h.angle : 0;
      S[n] = h.haloCore > 0.5 ? h.haloSize : -h.haloSize;
      n++;
    }
    quad.instanceCount = n;
    if (n) { aPos.needsUpdate = true; aCol.needsUpdate = true; aDir.needsUpdate = true; aSize.needsUpdate = true; }
  }

  return {
    addLight, lights: registered, update, pointPool, spotPool, debug, gains, state: api, mirrorMode,
    halo: { scene: haloScene, mesh: haloMesh, uniforms: haloUniforms, count: () => quad.instanceCount },
  };
}
