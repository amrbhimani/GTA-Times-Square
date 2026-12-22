// Distance + height fog with warm in-scattering toward the sun and cool away from it.
//
// It replaces three's fog shader chunks globally (before anything compiles), so every material with
// fog enabled gets it: opaque, transparent, instanced, and the planar reflection pass too. It keeps
// three's own uniforms (scene.fog = FogExp2: `fogColor` is the cool base colour, `fogDensity` the
// extinction per metre at street level), so it can be tuned at run time. The sun direction and the
// warm in-scatter colour change with the time of day, so in materials they are two extra uniforms,
// `fogSun` and `fogWarm`: shared Float32Arrays added to three's own fog uniform set, which is why
// every built-in material picks them up with no per-material code (a typed array is passed by
// reference when three clones a material's uniforms). A custom ShaderMaterial that includes the
// fog chunks must add them itself from G.render.fogUniforms. The post passes only use the fog
// amount, which does not depend on either, so there they stay constants.
import * as THREE from 'three';

// The glow of the place itself in the air (wave 2): after dark the haze between the eye and anything far
// off is lit from below by whatever lights the street, so distance lifts the blacks toward that colour
// instead of sinking everything into black. One shared array, written by whoever knows the colour (the
// Times Square screens: src/world/billboards/air.js) and read by every fogged material as `fogGlow`.
export const airGlow = new Float32Array(3);

const f3 = (v) => `vec3( ${v[0].toFixed(5)}, ${v[1].toFixed(5)}, ${v[2].toFixed(5)} )`;

// GLSL shared by the material fog and the post passes (halos, AO fade).
// ray: world-space vector from the camera to the point. camY: camera world height (negative for the
// mirrored camera of the planar pass; the maths below is mirror-safe). Returns rgb = in-scattered
// colour, a = fog amount 0..1.
export function fogGLSL({ sunDir, warm, falloff = 0.03, base = 0.3, near = 70 }, dynamic = false) {
  const SUN = dynamic ? 'fogSun' : f3(sunDir), WARM = dynamic ? 'fogWarm' : f3(warm), GLOW = dynamic ? '\tcol += fogGlow;\n' : '';
  return /* glsl */`
vec4 runoffFog( vec3 ray, float camY, vec3 baseCol, float dens ) {
	float d = length( ray );
	vec3 dir = ray / max( d, 1e-4 );
	float y0 = abs( camY );
	float t = ${falloff.toFixed(5)} * ( ( camY + ray.y ) - y0 );
	float hInt = abs( t ) > 1e-3 ? ( 1.0 - exp( - t ) ) / t : 1.0 - 0.5 * t;
	// the air right in front of the lens is clear: haze builds with distance (little over the first
	// 60 m, full strength down the street canyon), so it gives depth without veiling the foreground
	float dEff = d * d / ( d + ${near.toFixed(1)} );
	float tau = dens * dEff * ( ${base.toFixed(4)} + ${(1 - base).toFixed(4)} * exp( - ${falloff.toFixed(5)} * y0 ) * hInt );
	float f = 1.0 - exp( - tau );
	float mu = dot( dir, ${SUN} );
	float w = pow( clamp( mu * 0.5 + 0.5, 0.0, 1.0 ), 3.0 );
	vec3 col = mix( baseCol, ${WARM}, w * 0.9 );
	col += ${WARM} * pow( clamp( mu, 0.0, 1.0 ), 12.0 ) * 0.9;
	// haze low over the street is denser and catches more of the ground lights than haze up high
	col *= 1.0 - 0.25 * clamp( ( camY + ray.y ) / 120.0, 0.0, 1.0 );
${GLOW}	return vec4( col, f );
}
`;
}

export function patchFogChunks(opts) {
  const C = THREE.ShaderChunk;
  // The two time-of-day uniforms, shared by every material (see the note at the top of this file).
  const fogSun = new Float32Array(opts.sunDir), fogWarm = new Float32Array(opts.warm);
  const extra = () => ({ fogSun: { value: fogSun }, fogWarm: { value: fogWarm }, fogGlow: { value: airGlow } });
  Object.assign(THREE.UniformsLib.fog, extra());
  for (const k in THREE.ShaderLib) { const u = THREE.ShaderLib[k].uniforms; if (u && u.fogColor) Object.assign(u, extra()); }
  // (standard materials already hand vViewPosition to the fragment: the ray is worked out from it there. The city draws
  // millions of triangles a frame, and on a tiled GPU everything a vertex passes on is written to memory and read back.)
  C.fog_pars_vertex = /* glsl */`
#if defined( USE_FOG ) && ! defined( STANDARD )
	varying float vFogDepth;
	varying vec3 vFogRay;
#endif
`;
  C.fog_vertex = /* glsl */`
#if defined( USE_FOG ) && ! defined( STANDARD )
	vFogDepth = - mvPosition.z;
	vFogRay = mvPosition.xyz * mat3( viewMatrix );
#endif
`;
  C.fog_pars_fragment = /* glsl */`
#ifdef USE_FOG
	uniform vec3 fogColor;
	#ifdef STANDARD
		#define vFogDepth vViewPosition.z
		#define vFogRay ( - vViewPosition * mat3( viewMatrix ) )
	#else
		varying float vFogDepth;
		varying vec3 vFogRay;
	#endif
	#ifdef FOG_EXP2
		uniform float fogDensity;
	#else
		uniform float fogNear;
		uniform float fogFar;
	#endif
	uniform vec3 fogSun;
	uniform vec3 fogWarm;
	uniform vec3 fogGlow;
	${fogGLSL(opts, true)}
#endif
`;
  C.fog_fragment = /* glsl */`
#ifdef USE_FOG
	#ifdef FOG_EXP2
		vec4 runoffFogV = runoffFog( vFogRay, cameraPosition.y, fogColor, fogDensity );
	#else
		vec4 runoffFogV = runoffFog( vFogRay, cameraPosition.y, fogColor, 3.0 / max( fogFar, 1.0 ) );
	#endif
	gl_FragColor.rgb = mix( gl_FragColor.rgb, runoffFogV.rgb, runoffFogV.a );
#endif
`;
  return { fogSun, fogWarm, uniforms: extra() };
}
