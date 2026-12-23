// Indirect light from the bake (tools/lightbake): per pixel, how much of the sky a surface sees and
// how much sunlight bounces onto it off the walls around. It replaces "every surface gets the same
// environment map": the environment's diffuse light and reflections are scaled by the sky the
// surface sees, and the bounce is added on top. Like lights.js and atmosphere.js it patches three's
// shader chunks, before anything compiles, so every lit material gets it. The bounce is worked out in
// the shader from the walls each probe sees, so it follows the sun wherever it is.
//
// The probes of the 2 x 2 km around the camera sit in one 3D texture that wraps around: a 256 m tile
// always lands in the same place, so moving only rewrites the tiles that come into range.
//   x, y of the texture: world x, z (8 m a texel)
//   z: layer 0 the ground height under each column, then six layers each of sky, walls and shade
//
// ?bounce=0 leaves it out altogether. ?view=bounce shows the indirect light alone.
import * as THREE from 'three';
import { COLS, LEVELS, TILE_M, LEVEL_A, LEVEL_B, LEVEL_C, BOUNCE_MODEL, SET_COLS, readAsset, unpackTile, widen } from './bounce_format.js';
import { cityOccluders, occluderBytes } from '../world/occluders.js';

const URL_ASSET = '/assets/world/lightbake.bin';
const SLOTS = 8;                        // tiles across the window
const SETS = SET_COLS.length;          // sky, walls, shade
const WIDTH = SLOTS * COLS, DEPTH = 1 + LEVELS * SETS, SPAN_M = SLOTS * TILE_M;
// The window is re-centred by whole tiles, so it always reaches at least SPAN_M / 2 - TILE_M / 2 =
// 896 m from the camera; the effect fades out well inside that.
const FADE_M = [700, 860];
const TOP_FADE_M = [64, 100];           // above the highest probe level the sky opens up
// Design choice: the share of the environment light a surface keeps where the sky is fully hidden.
// The bake follows light off one wall only, and the environment map already darkens the horizon to a
// city tone, so scaling by sky visibility alone crushes the canyons to black. At 0.15 people in a
// shaded street are black silhouettes from mid-afternoon on. ?skyfloor= to tune.
const SKY_FLOOR = 0.4;
// Design choice: the sun bounce is one reflection off walls; this stands in for the further
// reflections and the light off the pavement that one bounce off walls leaves out. ?bouncegain= to tune.
const BOUNCE_GAIN = 2;
const NORMAL_OFFSET_M = 3;              // probes are read this far out from the surface, clear of its wall
const GROUND_MIN = -20, GROUND_STEP = 0.5;   // the ground height layer: one byte, -20 m to 107.5 m
// The colour sunlight takes off a wall. Design choice: a warm masonry, scaled to unit luminance
// (how much it reflects is already in the bake).
const TINT = new THREE.Color(1.18, 0.96, 0.76);
TINT.multiplyScalar(1 / (0.2126 * TINT.r + 0.7152 * TINT.g + 0.0722 * TINT.b));
const UPLOADS_PER_FRAME = 1;          // a tile is about 3 ms of main thread, ground heights included

const fixed = (v) => v.toFixed(5);

function patchChunks(uniforms) {
  const C = THREE.ShaderChunk;
  C.lights_pars_begin += /* glsl */`
uniform highp sampler3D bounceProbes;
uniform vec3 bounceSun;    // the sun's irradiance that the walls throw back (tinted)
uniform vec3 bounceDir;    // unit vector toward the sun
uniform vec4 bounceView;   // xy: camera x, z; z: light kept where the sky is hidden; w: debug view
float bounceSky = 1.0;
vec3 bounceLight = vec3( 0.0 );
// sunlight off the walls onto a surface facing n: wallBounce() of bounce_format.js
float bounceWalls( vec4 walls, vec4 shade, vec3 n, vec3 s ) {
	vec4 facing = max( vec4( - s.x, - s.z, s.x, s.z ), 0.0 );
	float up = max( s.y, 0.0 );
	vec4 sun = up / sqrt( up * up + facing * facing + 1e-6 );
	float horizon = 2.0 * shade.r / max( dot( walls, vec4( 1.0 ) ), 1e-3 );
	vec4 lit = clamp( 0.5 + ( sun - horizon ) / ${fixed(BOUNCE_MODEL.soft)}, 0.0, 1.0 );
	vec4 shape = max( 1.0 + 2.0 * ( ${fixed(BOUNCE_MODEL.out)} * vec4( n.x, n.z, - n.x, - n.z ) + ${fixed(BOUNCE_MODEL.up)} * n.y ), 0.0 );
	return dot( facing * lit * walls, shape ) * ${fixed(0.5 * BOUNCE_MODEL.gain)};
}
`;
  const marker = '#if defined( USE_ENVMAP ) && defined( RE_IndirectSpecular )';
  if (!C.lights_fragment_maps.includes(marker) || !C.opaque_fragment.includes('gl_FragColor')) throw new Error('bounce: three.js light chunks have changed');
  const layer = (n) => fixed((n + 0.5) / DEPTH);
  C.lights_fragment_maps += /* glsl */`
#if defined( USE_ENVMAP ) && defined( RE_IndirectDiffuse ) && ( defined( STANDARD ) || defined( LAMBERT ) || defined( PHONG ) )
{
	vec3 bN = inverseTransformDirection( geometryNormal, viewMatrix );
	// (a row vector times the view matrix undoes its rotation, the mirrored camera's included)
	vec3 bPos = cameraPosition + ( vec4( - vViewPosition, 0.0 ) * viewMatrix ).xyz;
	vec3 bAt = bPos + inverseTransformDirection( nonPerturbedNormal, viewMatrix ) * ${fixed(NORMAL_OFFSET_M)};
	vec2 bUv = bAt.xz / ${fixed(SPAN_M)};
	float bGround = textureLod( bounceProbes, vec3( bUv, ${layer(0)} ), 0.0 ).r * ${fixed(255 * GROUND_STEP)} + ${fixed(GROUND_MIN)};
	float bHeight = bAt.y - bGround;
	float bLevel = clamp( ( sqrt( max( 0.0, ${fixed(LEVEL_B * LEVEL_B)} + ${fixed(4 * LEVEL_C)} * ( bHeight - ${fixed(LEVEL_A)} ) ) ) - ${fixed(LEVEL_B)} ) / ${fixed(2 * LEVEL_C)}, 0.0, ${fixed(LEVELS - 1)} );
	float bFade = ( 1.0 - smoothstep( ${fixed(FADE_M[0])}, ${fixed(FADE_M[1])}, distance( bPos.xz, bounceView.xy ) ) ) * ( 1.0 - smoothstep( ${fixed(TOP_FADE_M[0])}, ${fixed(TOP_FADE_M[1])}, bHeight ) );
	vec4 bSky = textureLod( bounceProbes, vec3( bUv, ( bLevel + 1.5 ) / ${fixed(DEPTH)} ), 0.0 );
	vec4 bWall = textureLod( bounceProbes, vec3( bUv, ( bLevel + ${fixed(1.5 + LEVELS)} ) / ${fixed(DEPTH)} ), 0.0 );
	vec4 bShade = textureLod( bounceProbes, vec3( bUv, ( bLevel + ${fixed(1.5 + 2 * LEVELS)} ) / ${fixed(DEPTH)} ), 0.0 );
	vec3 bSkyDir = ( bSky.gba * 255.0 - 128.0 ) / 254.0;
	bounceSky = mix( 1.0, mix( bounceView.z, 1.0, clamp( bSky.r + dot( bSkyDir, bN ), 0.0, 1.0 ) ), bFade );
	bounceLight = bounceSun * bFade * bounceWalls( bWall, bShade, bN, bounceDir );
	iblIrradiance = iblIrradiance * bounceSky + bounceLight;
	#if defined( RE_IndirectSpecular )
		// a reflection is dimmed by the sky in the direction it looks (the normal's, for rough surfaces)
		vec3 bR = inverseTransformDirection( reflect( - geometryViewDir, geometryNormal ), viewMatrix );
		bR = normalize( mix( bR, bN, material.roughness * material.roughness ) );
		float bSeen = mix( 1.0, mix( bounceView.z, 1.0, clamp( bSky.r + dot( bSkyDir, bR ), 0.0, 1.0 ) ), bFade );
		radiance *= bSeen;
		#ifdef USE_CLEARCOAT
			clearcoatRadiance *= bSeen;
		#endif
	#endif
}
#endif
`;
  C.opaque_fragment = C.opaque_fragment.replace('gl_FragColor', `#if defined( STANDARD ) || defined( LAMBERT ) || defined( PHONG )
if ( bounceView.w > 0.5 ) outgoingLight = vec3( 0.4 * bounceSky ) + 0.05 * bounceLight;
#endif
gl_FragColor`);
  for (const k in THREE.ShaderLib) {
    const lib = THREE.ShaderLib[k];
    if (lib.fragmentShader.includes('#include <lights_fragment_maps>')) Object.assign(lib.uniforms, uniforms);
  }
}

const sha256 = async (bytes) => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map((b) => b.toString(16).padStart(2, '0')).join('');

// Returns null when there is nothing to do: ?bounce=0, or a level without the island and its bake.
export async function createBounce(G, renderer) {
  if (G.params.bounce === '0' || !G.level.island) return null;
  const res = await fetch(URL_ASSET);
  if (!res.ok) throw new Error(`bounce: ${URL_ASSET} answered HTTP ${res.status} (bake it with "node tools/lightbake/bake.mjs")`);
  const { header, tiles } = readAsset(new Uint8Array(await res.arrayBuffer()));
  if (header.columns !== COLS || header.levels !== LEVELS || header.tileM !== TILE_M) throw new Error('bounce: the asset has another probe layout; re-run tools/lightbake');
  const hash = await sha256(occluderBytes(cityOccluders(G.level, G.gradeY)));
  if (hash !== header.occluderSha256) throw new Error(`bounce: ${URL_ASSET} was baked from other buildings or ground than this game draws; re-run "node tools/lightbake/bake.mjs"`);

  // the whole window starts open: all the sky, no walls
  const data = new Uint8Array(WIDTH * WIDTH * DEPTH * 4);
  const openColumn = (out, o, layer, y) => {
    if (layer === 0) { out[o] = Math.max(0, Math.min(255, Math.round((y - GROUND_MIN) / GROUND_STEP))); return; }
    const sky = layer <= LEVELS;
    out[o] = sky ? 255 : 0; out[o + 1] = out[o + 2] = out[o + 3] = sky ? 128 : 0;
  };
  for (let z = 0; z < DEPTH; z++) for (let p = 0; p < WIDTH * WIDTH; p++) openColumn(data, (z * WIDTH * WIDTH + p) * 4, z, 0);
  const texture = new THREE.Data3DTexture(data, WIDTH, WIDTH, DEPTH);
  texture.name = 'bounce_probes';
  texture.minFilter = texture.magFilter = THREE.LinearFilter;
  texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
  texture.unpackAlignment = 1;
  texture.needsUpdate = true;
  texture.clone = () => texture;   // three copies a material's uniforms; they must all share this one
  renderer.initTexture(texture);

  const num = (key, fallback) => (Number.isFinite(Number(G.params[key] ?? NaN)) && G.params[key] !== '' ? Number(G.params[key]) : fallback);
  const floor = num('skyfloor', SKY_FLOOR), bounceGain = num('bouncegain', BOUNCE_GAIN);
  const uniforms = { bounceProbes: { value: texture }, bounceSun: { value: new Float32Array(3) }, bounceDir: { value: new Float32Array([0, 1, 0]) }, bounceView: { value: new Float32Array([0, 0, floor, G.params.view === 'bounce' ? 1 : 0]) } };
  patchChunks(uniforms);

  const staging = new THREE.Data3DTexture(new Uint8Array(COLS * COLS * DEPTH * 4), COLS, COLS, DEPTH);
  staging.unpackAlignment = 1;
  const at = new THREE.Vector3();
  const slots = Array.from({ length: SLOTS * SLOTS }, () => ({ want: null, has: null, busy: false }));
  const ready = [];   // unpacked tiles waiting for their upload
  const stats = { tiles: tiles.size, uploads: 0, worstMs: 0 };

  async function unpack(bytes) {
    const inflated = await new Response(new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer();
    const [sky, walls, shade] = unpackTile(new Uint8Array(inflated), SET_COLS);
    return [sky, widen(walls), widen(shade)];
  }
  async function load(slot, want) {
    slot.busy = true;
    const bytes = tiles.get(want.key);
    const sets = bytes ? await unpack(bytes) : null;
    slot.busy = false;
    if (slot.want === want) ready.push({ slot, want, sets });
  }
  function upload(slot, want, sets) {
    const t0 = performance.now(), out = staging.image.data, N = COLS * COLS;
    for (let j = 0; j < COLS; j++) for (let i = 0; i < COLS; i++) {
      const y = G.gradeY(want.tx * TILE_M + (i + 0.5) * TILE_M / COLS, want.tz * TILE_M + (j + 0.5) * TILE_M / COLS);
      openColumn(out, (j * COLS + i) * 4, 0, y);
    }
    for (let l = 0; l < LEVELS * SETS; l++) {
      const k = l % LEVELS, o = (1 + l) * N * 4;
      if (sets) out.set(sets[Math.floor(l / LEVELS)].subarray(k * N * 4, (k + 1) * N * 4), o);
      else for (let p = 0; p < N; p++) openColumn(out, o + p * 4, 1 + l, 0);
    }
    at.set((slot.index % SLOTS) * COLS, Math.floor(slot.index / SLOTS) * COLS, 0);
    renderer.copyTextureToTexture(staging, texture, null, at);
    slot.has = want;
    stats.uploads++;
    stats.worstMs = Math.max(stats.worstMs, performance.now() - t0);
  }

  let originX = null, originZ = null;
  function retile(x, z) {
    const tx0 = Math.round(x / TILE_M) - SLOTS / 2, tz0 = Math.round(z / TILE_M) - SLOTS / 2;
    if (tx0 === originX && tz0 === originZ) return;
    originX = tx0; originZ = tz0;
    const mod = (v) => ((v % SLOTS) + SLOTS) % SLOTS;
    for (let tz = tz0; tz < tz0 + SLOTS; tz++) for (let tx = tx0; tx < tx0 + SLOTS; tx++) {
      const index = mod(tz) * SLOTS + mod(tx), slot = slots[index], key = tx + ',' + tz;
      slot.index = index;
      if (slot.want?.key !== key) slot.want = { key, tx, tz };
    }
  }

  return {
    uniforms, stats,
    // sun: the shadow-casting light (its colour and strength); sunDir: unit vector toward it
    update(camera, sun, sunDir) {
      const x = camera.position.x, z = camera.position.z;
      retile(x, z);
      uniforms.bounceView.value[0] = x; uniforms.bounceView.value[1] = z;
      const k = sun.intensity * header.wallAlbedo * bounceGain, c = uniforms.bounceSun.value, d = uniforms.bounceDir.value;
      d[0] = sunDir.x; d[1] = sunDir.y; d[2] = sunDir.z;
      c[0] = sun.color.r * TINT.r * k; c[1] = sun.color.g * TINT.g * k; c[2] = sun.color.b * TINT.b * k;

      // nearest first
      let free = 6;
      const cx = x / TILE_M - 0.5, cz = z / TILE_M - 0.5;
      const missing = slots.filter((s) => s.want && !s.busy && s.has?.key !== s.want.key && !ready.some((r) => r.want === s.want));
      missing.sort((a, b) => Math.hypot(a.want.tx - cx, a.want.tz - cz) - Math.hypot(b.want.tx - cx, b.want.tz - cz));
      for (const slot of missing) { if (!free--) break; load(slot, slot.want).catch((e) => { throw new Error(`bounce: tile ${slot.want.key}: ${e.message}`); }); }
      for (let n = 0; n < UPLOADS_PER_FRAME && ready.length; n++) {
        const { slot, want, sets } = ready.shift();
        if (slot.want.key === want.key) upload(slot, slot.want, sets); else n--;
      }
    },
    debug: () => ({ ...stats, pending: ready.length, filled: slots.filter((s) => s.has && s.has.key === s.want?.key).length }),
  };
}
