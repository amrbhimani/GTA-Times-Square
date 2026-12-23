// Post chain. Input: the HDR scene colour + depth. Output: the canvas.
//
//   scene (HDR, MSAA resolved) + depth
//     -> ambient occlusion (half res, depth only, depth-aware blur)
//     -> sun shafts (quarter res radial blur of the bright sky toward the sun)
//     -> combine: scene * AO + shafts                         -> hdrA
//     -> light halos drawn additively on hdrA (they read depth for occlusion)
//     -> bloom: soft-threshold prefilter, 6-level down/up chain
//     -> composite: + bloom, exposure, tone map, grade, vignette -> LDR
//     -> SMAA (edge detection, blend weights, neighbourhood blend) -> LDR
//     -> light contrast-adaptive sharpen + film grain         -> canvas
//
// Anti-aliasing is 4x multisampling on the HDR scene target plus SMAA on the graded picture. The
// multisample resolve averages scene light, not displayed colour, so an edge between a lamp or a lit
// sign and a dark wall still steps after the tone curve; SMAA finds exactly those edges and blends
// along them with sub-pixel coverage, leaving everything that is not an edge untouched. (It replaced
// FXAA, which softened lettering, brick joints and wires along with the edges.)
import * as THREE from 'three';
import { SMAAPass } from 'three/examples/jsm/postprocessing/SMAAPass.js';
import { fogGLSL } from './atmosphere.js';

const VERT = /* glsl */`varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }`;
const COMMON = /* glsl */`
precision highp float;
varying vec2 vUv;
float ign( vec2 p ) { return fract( 52.9829189 * fract( dot( p, vec2( 0.06711056, 0.00583715 ) ) ) ); }
float luma( vec3 c ) { return dot( c, vec3( 0.2126, 0.7152, 0.0722 ) ); }
`;
// The motion of whatever moves by itself at or beside a point (velocity.js), for the two temporal filters.
// On the mover: its own, or a nearer neighbour's. Beside it: a neighbour's only where what is drawn at the
// point lies well behind the mover, a true silhouette; road at the same depth as a wheel is not taken along,
// nor is a post in front of a passing car. Neighbours above are not asked: the ground seen under a car takes
// nothing from the sill over it (it speckled). xy: uv step back, z: 1 if found. L: the point's own depth.
const MOTION = /* glsl */`
uniform sampler2D tVel; uniform float uHasVel; uniform vec2 uVelTexel;
// cam: how far the camera alone moved the scenery at this pixel. A pixel beside a moving thing borrows its motion only
// where the thing crosses the screen faster than that: whatever the camera follows barely moves on screen, and lending
// that stillness to the road rushing past behind it leaves ripples of stale road around it.
vec3 objectMotion( vec2 uv, float L, vec2 cam ) {
  if ( uHasVel < 0.5 ) return vec3( 0.0 );
  vec4 best = texture2D( tVel, uv );
  bool own = best.a > 0.5;
  if ( ! own ) best.b = 1e9;
  for ( int i = 0; i < 4; i ++ ) {
    vec4 t = texture2D( tVel, uv + uVelTexel * vec2( ( i & 1 ) == 0 ? 1.0 : -1.0, i < 2 ? 0.0 : -1.0 ) );
    if ( t.a > 0.5 && t.b < best.b ) best = t;
  }
  return best.a > 0.5 && ( own || ( L - best.b > 0.5 && length( best.xy ) > length( cam ) ) ) ? vec3( best.xy, 1.0 ) : vec3( 0.0 );
}
`;
const DEPTH = /* glsl */`
uniform sampler2D tDepth; uniform vec2 uNearFar; uniform vec2 uInvProj; uniform vec2 uProjOff;
float linZ( float d ) { float z = d * 2.0 - 1.0; return 2.0 * uNearFar.x * uNearFar.y / ( uNearFar.y + uNearFar.x - z * ( uNearFar.y - uNearFar.x ) ); }
vec3 viewPos( vec2 uv ) { float L = linZ( texture2D( tDepth, uv ).x ); return vec3( ( uv * 2.0 - 1.0 + uProjOff ) * uInvProj * L, - L ); }
`;

function mat(frag, uniforms, extra = {}) {
  return new THREE.ShaderMaterial({ vertexShader: VERT, fragmentShader: COMMON + frag, uniforms, depthTest: false, depthWrite: false, toneMapped: false, fog: false, ...extra });
}
function rt(type = THREE.HalfFloatType, filter = THREE.LinearFilter, format = THREE.RGBAFormat) {
  const t = new THREE.WebGLRenderTarget(4, 4, { type, format, minFilter: filter, magFilter: filter, depthBuffer: false, stencilBuffer: false, generateMipmaps: false });
  t.texture.colorSpace = THREE.NoColorSpace;
  return t;
}

export function createPost(G, renderer, { fog, sunDir, halo, velocity }) {
  const q = G.quality, P = G.params;
  const tri = new THREE.BufferGeometry();
  tri.setAttribute('position', new THREE.BufferAttribute(new Float32Array([-1, -1, 0, 3, -1, 0, -1, 3, 0]), 3));
  tri.setAttribute('uv', new THREE.BufferAttribute(new Float32Array([0, 0, 2, 0, 0, 2]), 2));
  const quad = new THREE.Mesh(tri, null); quad.frustumCulled = false;
  const ocam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  function draw(material, target) { quad.material = material; renderer.setRenderTarget(target); renderer.render(quad, ocam); }

  const shared = {
    tDepth: { value: null }, uNearFar: { value: new THREE.Vector2(0.1, 2500) }, uInvProj: { value: new THREE.Vector2(1, 1) }, uProjOff: { value: new THREE.Vector2(0, 0) },
  };

  const motion = { tVel: { value: velocity ? velocity.texture : null }, uHasVel: { value: 0 }, uVelTexel: { value: new THREE.Vector2() } };

  // ---- ambient occlusion -----------------------------------------------------------------------
  // The occlusion pass stores two values: occlusion and depth. The blur reads those same channels.
  const aoA = rt(THREE.HalfFloatType, THREE.LinearFilter, THREE.RGFormat);
  const aoB = rt(THREE.HalfFloatType, THREE.LinearFilter, THREE.RGFormat);
  // Bake the 14 sample directions once. Each pixel rotates the same ring by its own angle.
  const aoRing = Array.from({ length: 14 }, (_, i) => {
    const radius = (i + 0.5) / 14;
    const angle = radius * 6.2831853 * 3;
    return `vec2(${(Math.cos(angle) * radius).toFixed(9)}, ${(Math.sin(angle) * radius).toFixed(9)})`;
  }).join(', ');
  const aoMat = mat(DEPTH + /* glsl */`
    uniform vec2 uTexel; uniform float uRadius; uniform float uStrength; uniform float uProjScale;
    void main() {
      float d = texture2D( tDepth, vUv ).x;
      if ( d >= 0.99999 ) { gl_FragColor = vec4( 1.0, 2500.0, 0.0, 1.0 ); return; }
      vec3 p = viewPos( vUv );
      vec3 pr = viewPos( vUv + vec2( uTexel.x, 0.0 ) ), pl = viewPos( vUv - vec2( uTexel.x, 0.0 ) );
      vec3 pu = viewPos( vUv + vec2( 0.0, uTexel.y ) ), pd = viewPos( vUv - vec2( 0.0, uTexel.y ) );
      vec3 dx = abs( pr.z - p.z ) < abs( p.z - pl.z ) ? pr - p : p - pl;
      vec3 dy = abs( pu.z - p.z ) < abs( p.z - pd.z ) ? pu - p : p - pd;
      vec3 n = normalize( cross( dx, dy ) );
      float L = - p.z;
      float rPix = min( uRadius * uProjScale / L, 56.0 );
      float R = rPix * L / uProjScale;
      float R2 = R * R;
      // The sample ring is turned by an angle that repeats every 4x4 pixels (an ordered pattern), not by
      // per-pixel noise: the 9-tap blur that follows averages a 4-pixel period away almost completely
      // (0.4% left), where noise left a grain that stayed fixed to the screen while the picture moved under
      // it, so every wall crawled as the camera turned (tools/flicker.mjs pan case: 28% of the measure).
      #ifdef AO_ORDERED
      ivec2 ap = ivec2( gl_FragCoord.xy ) & 3;
      float phi = float( ( ( ap.x ^ ap.y ) & 1 ) * 8 + ( ap.y & 1 ) * 4 + ( ( ( ap.x ^ ap.y ) >> 1 ) & 1 ) * 2 + ( ( ap.y >> 1 ) & 1 ) ) * ( 6.2831853 / 16.0 );
      #else
      float phi = ign( gl_FragCoord.xy ) * 6.2831853;
      #endif
      float bias = 0.015 + 0.004 * L;
      float r0 = 0.03 + 0.007 * L;
      float sum = 0.0;
      const int N = 14;
      const vec2 ring[N] = vec2[N]( ${aoRing} );
      vec2 rotation = vec2( cos( phi ), sin( phi ) );
      for ( int i = 0; i < N; i ++ ) {
        vec2 offset = ring[i].x * rotation + ring[i].y * vec2( -rotation.y, rotation.x );
        vec2 o = offset * rPix * uTexel;
        vec3 v = viewPos( vUv + o ) - p;
        float vv = dot( v, v ), vn = dot( v, n ) - bias - 0.1 * sqrt( vv );
        float f = max( R2 - vv, 0.0 );
        // ignore occluders closer than a few centimetres (more with distance): depth-offset decals
        // such as road paint look like tiny steps in the depth buffer and would get dark outlines
        float nearCut = smoothstep( r0 * r0, 4.0 * r0 * r0, vv );
        sum += f * f * f * max( vn / ( vv + 0.004 ), 0.0 ) * nearCut;
      }
      float ao = max( 0.0, 1.0 - sum * 5.0 * uStrength * R / ( R2 * R2 * R2 * float( N ) + 1e-9 ) );
      ao = mix( 1.0, ao, smoothstep( 0.8, 2.5, rPix ) );
      gl_FragColor = vec4( ao, L, 0.0, 1.0 );
    }`, { ...shared, uTexel: { value: new THREE.Vector2() }, uRadius: { value: Number(P.aorad || 1.8) }, uStrength: { value: Number(P.aostr || 2.6) }, uProjScale: { value: 500 } }, P.aonoise === '1' ? {} : { defines: { AO_ORDERED: '' } });
  const aoBlurMat = mat(/* glsl */`
    uniform sampler2D tAO; uniform vec2 uDir;
    void main() {
      vec2 c = texture2D( tAO, vUv ).xy;
      float sum = c.x * 0.2, w = 0.2;
      for ( int i = 1; i <= 4; i ++ ) {
        float g = exp( - float( i * i ) / 9.0 ) * 0.2;
        for ( int s = -1; s <= 1; s += 2 ) {
          vec2 t = texture2D( tAO, vUv + uDir * float( i * s ) ).xy;
          float k = g * exp( - abs( t.y - c.y ) / ( 0.04 * c.y + 0.03 ) );
          sum += t.x * k; w += k;
        }
      }
      gl_FragColor = vec4( sum / w, c.y, 0.0, 1.0 );
    }`, { tAO: { value: null }, uDir: { value: new THREE.Vector2() } });

  // ---- sun shafts ------------------------------------------------------------------------------
  const raysRT = rt();
  const raysMat = mat(/* glsl */`
    uniform sampler2D tScene; uniform sampler2D tDepth; uniform vec2 uSunUV; uniform float uAspect; uniform float uStrength; uniform float uRayScale;
    void main() {
      if ( uStrength <= 0.0 ) { gl_FragColor = vec4( 0.0, 0.0, 0.0, 1.0 ); return; }
      const int N = 30;
      vec2 stepv = ( uSunUV - vUv ) * ( 0.9 / float( N ) );
      float j = ign( gl_FragCoord.xy );
      vec3 acc = vec3( 0.0 ); float decay = 1.0;
      for ( int i = 0; i < N; i ++ ) {
        vec2 u = vUv + stepv * ( float( i ) + j );
        if ( u.x > 0.0 && u.x < 1.0 && u.y > 0.0 && u.y < 1.0 ) {
          float sky = step( 0.99999, texture2D( tDepth, u ).x );
          vec2 ds = ( u - uSunUV ) * vec2( uAspect, 1.0 ) * uRayScale;
          float m = exp( - dot( ds, ds ) * 5.0 );
          acc += min( texture2D( tScene, u ).rgb, vec3( 12.0 ) ) * sky * m * decay;
        }
        decay *= 0.965;
      }
      gl_FragColor = vec4( acc / float( N ) * uStrength, 1.0 );
    }`, { tScene: { value: null }, tDepth: shared.tDepth, uSunUV: { value: new THREE.Vector2(0.5, 0.5) }, uAspect: { value: 16 / 9 }, uStrength: { value: 0 }, uRayScale: { value: 1 } });

  // ---- combine ---------------------------------------------------------------------------------
  const hdrA = rt();
  // ?horizon=0: the far field as it was before wave 2 (blur from 150 m to 1.4 px over four taps, thinner haze).
  // On: it starts at 120 m, reaches 2.4 px by 420 m over eight taps, and bright taps count for more, so far lit
  // windows spread into soft dots and patches instead of staying a crisp grid.
  const HZ = P.horizon !== '0';
  const FARDEF = HZ ? '#define FAR_A 120.0\n#define FAR_B 420.0\n#define FAR_TAPS 8\n#define FAR_LUM 0.9\n' : '#define FAR_A 150.0\n#define FAR_B 500.0\n#define FAR_TAPS 4\n#define FAR_LUM 0.0\n';
  const combineMat = mat(FARDEF + DEPTH + fogGLSL(fog) + /* glsl */`
    uniform sampler2D tScene; uniform sampler2D tAO; uniform sampler2D tRays; uniform vec2 uAOTexel; uniform vec2 uRaysTexel;
    uniform bool uHasRays; uniform float uAOOn; uniform float uAOPower; uniform vec3 uCamR; uniform vec3 uCamU; uniform vec3 uCamF; uniform float uCamY;
    uniform vec3 uFogColor; uniform float uFogDensity; uniform vec4 uFar; uniform vec3 uHaze; uniform vec3 uHazeGlow;
    void main() {
      vec3 c = texture2D( tScene, vUv ).rgb;
      float d = texture2D( tDepth, vUv ).x;
      if ( uAOOn > 0.5 && d < 0.99999 ) {
        float L = linZ( d );
        // depth-aware upsample of the half-res AO
        vec2 base = vUv - 0.5 * uAOTexel;
        float sum = 0.0, w = 0.0;
        for ( int i = 0; i < 4; i ++ ) {
          vec2 u = base + vec2( float( i & 1 ), float( i >> 1 ) ) * uAOTexel;
          vec2 t = texture2D( tAO, u ).xy;
          float k = 0.02 + exp( - abs( t.y - L ) / ( 0.03 * L + 0.02 ) );
          sum += t.x * k; w += k;
        }
        float ao = pow( sum / w, uAOPower );
        vec2 ndc = vUv * 2.0 - 1.0 + uProjOff;
        vec3 ray = ( uCamF + uCamR * ndc.x * uInvProj.x + uCamU * ndc.y * uInvProj.y ) * L;
        float fogA = runoffFog( ray, uCamY, uFogColor, uFogDensity ).a;
        ao = mix( ao, 1.0, fogA );
        // occlusion belongs to ambient light: let strongly lit and emissive pixels keep more of their light
        ao = mix( ao, 1.0, clamp( luma( c ) * 0.6 - 0.15, 0.0, 0.7 ) );
        c *= ao;
      }
      if ( d < 0.99999 ) {
        float L = linZ( d );
        // Far field (distance looked too crisp; a long lens through city air is not): from 150 m
        // the picture is softened by a small disc, at most uFar.x pixels by 500 m, built only from taps that
        // are themselves far, so nothing near bleeds into the distance. Near and mid field are untouched.
        float fb = smoothstep( FAR_A, FAR_B, L ) * uFar.x;
        if ( fb > 0.05 ) {
          float w = 2.0 * ( 1.0 + FAR_LUM * min( luma( c ), 8.0 ) ); vec3 acc = c * w;
          for ( int i = 0; i < FAR_TAPS; i ++ ) {
            vec2 o = i < 4 ? vec2( ( i & 1 ) == 0 ? 1.0 : -1.0, i < 2 ? 1.0 : -1.0 ) : vec2( i == 4 ? 0.77 : i == 5 ? -0.77 : 0.0, i == 6 ? 0.77 : i == 7 ? -0.77 : 0.0 );
            o *= fb * uFar.zw;
            vec3 s = texture2D( tScene, vUv + o ).rgb;
            float k = step( FAR_A - 30.0, linZ( texture2D( tDepth, vUv + o ).x ) ) * ( 1.0 + FAR_LUM * min( luma( s ), 8.0 ) );
            acc += s * k; w += k;
          }
          c = acc / w;
        }
        // Aerial perspective: beyond 80 m the air itself shows, thickest near the ground and thinning with
        // height, in the colour of the sky's haze for the hour (the fog colour) plus, after dark, the glow
        // of the lit screens and signs (uHazeGlow, from the lights registered around the camera).
        vec2 ndcH = vUv * 2.0 - 1.0 + uProjOff;
        float wy = uCamY + ( uCamF.y + uCamR.y * ndcH.x * uInvProj.x + uCamU.y * ndcH.y * uInvProj.y ) * L;
        float hz = ( 1.0 - exp( - max( L - 80.0, 0.0 ) * uHaze.x ) ) * exp( - max( wy, 0.0 ) * uHaze.y ) * uHaze.z;
        c = mix( c, uFogColor + uHazeGlow, hz );
      }
      vec3 r = vec3( 0.0 );
      if ( uHasRays ) r = ( texture2D( tRays, vUv + uRaysTexel * vec2( 0.5, 0.5 ) ).rgb + texture2D( tRays, vUv + uRaysTexel * vec2( -0.5, 0.5 ) ).rgb
               + texture2D( tRays, vUv + uRaysTexel * vec2( 0.5, -0.5 ) ).rgb + texture2D( tRays, vUv + uRaysTexel * vec2( -0.5, -0.5 ) ).rgb ) * 0.25;
      gl_FragColor = vec4( c + r, 1.0 );
    }`, {
    ...shared, tScene: { value: null }, tAO: { value: aoA.texture }, tRays: { value: raysRT.texture }, uAOTexel: { value: new THREE.Vector2() }, uRaysTexel: { value: new THREE.Vector2() },
    uHasRays: { value: false }, uAOOn: { value: q.ao ? 1 : 0 }, uAOPower: { value: Number(P.aopow || 1.35) },
    uCamR: { value: new THREE.Vector3() }, uCamU: { value: new THREE.Vector3() }, uCamF: { value: new THREE.Vector3() }, uCamY: { value: 1.7 },
    uFogColor: { value: new THREE.Color() }, uFogDensity: { value: 0.004 },
    // ?farblur=<max radius in 1x pixels> (0 off, default 1.4)   ?haze=<density per m>,<height falloff per m>,<most it may cover> (0 off)
    uFar: { value: new THREE.Vector4(P.farblur !== undefined ? Number(P.farblur) : HZ ? 2.4 : 1.4, 0, 0, 0) },
    uHaze: { value: (() => { const a = P.haze === '0' ? [0, 0, 0] : (P.haze || '').split(',').map(Number); return new THREE.Vector3(a[0] >= 0 && P.haze ? a[0] : HZ ? 0.0058 : 0.005, a[1] > 0 ? a[1] : HZ ? 0.011 : 0.012, a[2] > 0 ? a[2] : (P.haze === '0' ? 0 : HZ ? 0.76 : 0.7)); })() },
    uHazeGlow: { value: new THREE.Color(0, 0, 0) },
  });
  const farBlurPx = combineMat.uniforms.uFar.value.x;

  // ---- temporal filter --------------------------------------------------------------------------
  // Detail finer than a pixel (asphalt grain, brick joints, glints on the wet road) lands on the pixel
  // grid differently every time the camera moves a fraction of a pixel, and with nothing carried from
  // frame to frame it shimmered whenever the view turned (tools/flicker.mjs, pan case). Each pixel is
  // now blended with where the same surface point was in the last frame's result (found from depth and
  // the last camera), after that history is clamped to the range of the pixel's own neighbours, so
  // anything that really changed (a car, a person, a light) is not dragged behind. The projection is
  // not jittered: with the camera still, history and picture are identical and the output is exactly
  // the unfiltered picture, so screenshots and the sharpness check are untouched. ?taa=0 turns it off.
  const taaOn = P.taa !== '0', taaAlpha = Number(P.taa > 0 ? P.taa : 0.04);   // (0.05 until wave 2 polish: with the 3x3 range below, 0.04 holds a slow pan 81% steadier than before the filter)
  let histA = rt(), histB = rt(), histValid = false;
  const prevVP = new THREE.Matrix4(), prevPos = new THREE.Vector3();
  const taaMat = mat(`#define TAA_BOX ${(P.taabox !== undefined ? Number(P.taabox) : 1).toFixed(2)}\n` + DEPTH + MOTION + /* glsl */`
    uniform sampler2D tCur; uniform sampler2D tHist; uniform mat4 uPrevVP; uniform vec3 uCamR; uniform vec3 uCamU; uniform vec3 uCamF; uniform vec3 uCamPos; uniform vec2 uTexel; uniform float uAlpha;
    // The history is read with a Catmull-Rom filter (five bilinear taps): a plain bilinear read softens
    // the picture a little more every frame it is carried, and lettering went soft in a slow pan.
    vec3 histSharp( vec2 uv ) {
      vec2 p = uv / uTexel, tc = floor( p - 0.5 ) + 0.5, f = p - tc;
      vec2 w0 = f * ( -0.5 + f * ( 1.0 - 0.5 * f ) ), w1 = 1.0 + f * f * ( -2.5 + 1.5 * f ), w2 = f * ( 0.5 + f * ( 2.0 - 1.5 * f ) ), w3 = f * f * ( -0.5 + 0.5 * f );
      vec2 w12 = w1 + w2, t0 = ( tc - 1.0 ) * uTexel, t3 = ( tc + 2.0 ) * uTexel, t12 = ( tc + w2 / w12 ) * uTexel;
      float a = w12.x * w0.y, b = w0.x * w12.y, m = w12.x * w12.y, e = w3.x * w12.y, g = w12.x * w3.y;
      vec3 r = texture2D( tHist, vec2( t12.x, t0.y ) ).rgb * a + texture2D( tHist, vec2( t0.x, t12.y ) ).rgb * b + texture2D( tHist, t12 ).rgb * m + texture2D( tHist, vec2( t3.x, t12.y ) ).rgb * e + texture2D( tHist, vec2( t12.x, t3.y ) ).rgb * g;
      return max( r / ( a + b + m + e + g ), 0.0 );
    }
    void main() {
      vec3 c = texture2D( tCur, vUv ).rgb;
      gl_FragColor = vec4( c, 1.0 );
      if ( uAlpha >= 1.0 ) return;
      float d = texture2D( tDepth, vUv ).x;
      float L = d >= 0.99999 ? 2400.0 : linZ( d );
      vec2 ndc = vUv * 2.0 - 1.0 + uProjOff;
      vec3 wp = uCamPos + ( uCamF + uCamR * ndc.x * uInvProj.x + uCamU * ndc.y * uInvProj.y ) * L;
      vec4 pc = uPrevVP * vec4( wp, 1.0 );
      vec3 om = objectMotion( vUv, L, pc.xy / max( pc.w, 1e-4 ) * 0.5 + 0.5 - vUv );
      if ( pc.w <= 0.0 && om.z < 0.5 ) return;
      vec2 uv = om.z > 0.5 ? vUv + om.xy : pc.xy / pc.w * 0.5 + 0.5;
      if ( uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 ) return;
      vec3 n1 = texture2D( tCur, vUv + vec2( uTexel.x, 0.0 ) ).rgb, n2 = texture2D( tCur, vUv - vec2( uTexel.x, 0.0 ) ).rgb;
      vec3 n3 = texture2D( tCur, vUv + vec2( 0.0, uTexel.y ) ).rgb, n4 = texture2D( tCur, vUv - vec2( 0.0, uTexel.y ) ).rgb;
      vec3 mn = min( c, min( min( n1, n2 ), min( n3, n4 ) ) ), mx = max( c, max( max( n1, n2 ), max( n3, n4 ) ) );
      // The corners too: the full 3x3 by default (?taabox=0 the cross alone, 0..1 between): a range from the cross alone is
      // too tight for detail finer than a pixel (a brick joint or a glint is often in one corner only), so the
      // history was clamped away on those pixels and they still sparkled in a slow pan (tools/flicker.mjs).
      vec3 n5 = texture2D( tCur, vUv + uTexel ).rgb, n6 = texture2D( tCur, vUv - uTexel ).rgb, n7 = texture2D( tCur, vUv + vec2( uTexel.x, - uTexel.y ) ).rgb, n8 = texture2D( tCur, vUv + vec2( - uTexel.x, uTexel.y ) ).rgb;
      vec3 mn9 = min( mn, min( min( n5, n6 ), min( n7, n8 ) ) ), mx9 = max( mx, max( max( n5, n6 ), max( n7, n8 ) ) );
      mn = mix( mn, mn9, TAA_BOX ); mx = mix( mx, mx9, TAA_BOX );
      vec3 h = clamp( histSharp( uv ), mn, mx );
      // the further the picture moved this frame, the less of the old one is kept (fast motion must not smear)
      float a = mix( uAlpha, 0.5, clamp( length( ( uv - vUv ) / uTexel ) / 40.0, 0.0, 1.0 ) );
      gl_FragColor = vec4( max( mix( h, c, a ), 0.0 ), 1.0 );
    }`, { ...shared, ...motion, tCur: { value: null }, tHist: { value: null }, uPrevVP: { value: new THREE.Matrix4() }, uCamR: { value: new THREE.Vector3() }, uCamU: { value: new THREE.Vector3() }, uCamF: { value: new THREE.Vector3() }, uCamPos: { value: new THREE.Vector3() }, uTexel: { value: new THREE.Vector2() }, uAlpha: { value: 1 } });

  // ---- temporal upscaling ------------------------------------------------------------------------
  // The same idea taken further (render/index.js draws the scene below output resolution and shifts
  // it by a fraction of a pixel each frame). For an output pixel, this frame has one input sample
  // somewhere within half an input pixel of its centre; it counts for more the nearer it is. The
  // history (rgb, and in alpha how much has been gathered so far) is found where the surface was last
  // frame, clamped to the range of the input neighbours, and distrusted where it had to be clamped,
  // so newly uncovered or changed surfaces start over instead of trailing. With the camera at rest and
  // a pixel fully gathered, it is left exactly as it is unless what it shows has changed: a still view
  // does not shimmer.
  const tsrMat = mat(DEPTH + MOTION + /* glsl */`
    uniform sampler2D tCur; uniform sampler2D tHist; uniform mat4 uPrevVP; uniform vec3 uCamR; uniform vec3 uCamU; uniform vec3 uCamF; uniform vec3 uCamPos;
    uniform vec2 uTexel; uniform vec2 uInSize; uniform vec2 uJit; uniform float uReset; uniform float uStill; uniform float uSmax; uniform float uSmove; uniform float uSharpK; uniform float uTol;
    vec3 histSharp( vec2 uv ) {
      vec2 p = uv / uTexel, tc = floor( p - 0.5 ) + 0.5, f = p - tc;
      vec2 w0 = f * ( -0.5 + f * ( 1.0 - 0.5 * f ) ), w1 = 1.0 + f * f * ( -2.5 + 1.5 * f ), w2 = f * ( 0.5 + f * ( 2.0 - 1.5 * f ) ), w3 = f * f * ( -0.5 + 0.5 * f );
      vec2 w12 = w1 + w2, t0 = ( tc - 1.0 ) * uTexel, t3 = ( tc + 2.0 ) * uTexel, t12 = ( tc + w2 / w12 ) * uTexel;
      float a = w12.x * w0.y, b = w0.x * w12.y, m = w12.x * w12.y, e = w3.x * w12.y, g = w12.x * w3.y;
      vec3 r = texture2D( tHist, vec2( t12.x, t0.y ) ).rgb * a + texture2D( tHist, vec2( t0.x, t12.y ) ).rgb * b + texture2D( tHist, t12 ).rgb * m + texture2D( tHist, vec2( t3.x, t12.y ) ).rgb * e + texture2D( tHist, vec2( t12.x, t3.y ) ).rgb * g;
      return max( r / ( a + b + m + e + g ), 0.0 );
    }
    void main() {
      vec2 x = vUv * uInSize;                                    // this output pixel's centre, in input pixels
      vec2 cj = floor( x + uJit ) + 0.5;                         // the input sample nearest to it in this frame's shifted picture
      vec2 dd = cj - uJit - x;                                   // how far that sample lies from the pixel centre
      float w = exp( - dot( dd, dd ) * uSharpK );
      vec2 it = 1.0 / uInSize, cuv = cj * it;
      vec3 cN = texture2D( tCur, cuv ).rgb, cB = texture2D( tCur, ( x + uJit ) * it ).rgb;
      float d = texture2D( tDepth, cuv ).x;
      float L = d >= 0.99999 ? 2400.0 : linZ( d );
      // where the surface under that sample was last frame; the output pixel sits beside the sample by a known
      // step and is taken to have moved with it (using the sample's depth along the pixel's own ray instead put
      // the point at the wrong place on ground seen at a low angle, and the road smeared at walking pace)
      vec2 suv = ( cj - uJit ) * it, ndc = suv * 2.0 - 1.0 + uProjOff;
      vec3 wp = uCamPos + ( uCamF + uCamR * ndc.x * uInvProj.x + uCamU * ndc.y * uInvProj.y ) * L;
      vec4 pc = uPrevVP * vec4( wp, 1.0 );
      vec3 om = objectMotion( cuv, L, pc.xy / max( pc.w, 1e-4 ) * 0.5 + 0.5 - suv );
      bool moving = om.z > 0.5;
      vec2 uv = moving ? vUv + om.xy : pc.xy / max( pc.w, 1e-4 ) * 0.5 + 0.5 + ( vUv - suv );
      if ( uReset > 0.5 || ( pc.w <= 0.0 && ! moving ) || uv.x < 0.0 || uv.x > 1.0 || uv.y < 0.0 || uv.y > 1.0 ) { gl_FragColor = vec4( cB, 0.0 ); return; }
      vec3 n1 = texture2D( tCur, cuv + vec2( it.x, 0.0 ) ).rgb, n2 = texture2D( tCur, cuv - vec2( it.x, 0.0 ) ).rgb;
      vec3 n3 = texture2D( tCur, cuv + vec2( 0.0, it.y ) ).rgb, n4 = texture2D( tCur, cuv - vec2( 0.0, it.y ) ).rgb;
      vec3 mn = min( cN, min( min( n1, n2 ), min( n3, n4 ) ) ), mx = max( cN, max( max( n1, n2 ), max( n3, n4 ) ) );
      // (the full 3x3: the history holds detail finer than one input pixel, and a tighter range clamps it away)
      vec3 n5 = texture2D( tCur, cuv + it ).rgb, n6 = texture2D( tCur, cuv - it ).rgb, n7 = texture2D( tCur, cuv + vec2( it.x, - it.y ) ).rgb, n8 = texture2D( tCur, cuv + vec2( - it.x, it.y ) ).rgb;
      mn = min( mn, min( min( n5, n6 ), min( n7, n8 ) ) ); mx = max( mx, max( max( n5, n6 ), max( n7, n8 ) ) );
      float S = texture2D( tHist, uv ).a;
      float vel = length( ( uv - vUv ) / uTexel );
      vec3 h0 = histSharp( uv ), hc = clamp( h0, mn, mx );
      float off = length( h0 - hc ) / ( length( mx - mn ) + 0.02 );   // how far outside its neighbours' range the history was
      // (far screens flickering at a high pixel ratio: detail finer than an input pixel, far lettering
      // and window grids, is in the history but missed by this frame's nine samples, so it fell a little outside their
      // range every frame, was clamped away and gathered again: a shimmer. Where the point has hardly moved on screen, a
      // small excursion (up to uTol of the range, fading out by three times that) is taken for such detail and kept;
      // a large one, or any on a point in motion, is still a changed surface and starts over.)
      float tol = uTol * ( 1.0 - clamp( vel, 0.0, 1.0 ) ), keep = 1.0 - smoothstep( tol, tol * 3.0 + 1e-4, off );
      vec3 h = mix( hc, h0, keep ); off *= 1.0 - keep;
      S *= 1.0 - clamp( off * 2.0, 0.0, 0.9 );
      // a picture in motion is rebuilt from fewer frames: every frame the history is carried it is resampled, and
      // a long memory of resampled frames is a soft one
      S = min( S, mix( uSmax, uSmove, clamp( vel / 2.0, 0.0, 1.0 ) ) );
      float a = max( w / ( S + w ), mix( 0.05, 0.3, clamp( vel / 40.0, 0.0, 1.0 ) ) * w );
      if ( uStill > 0.5 && ! moving && S >= uSmax - 0.5 && off <= 0.0 ) a = 0.0;
      vec3 cur = mix( cB, cN, clamp( S, 0.0, 1.0 ) );              // with nothing gathered yet: the smooth picture, not one hard sample
      // Moving fast (a quick turn, the road at driving speed) there is no time to gather: each pixel takes the
      // smooth picture at an even weight. Weighting single samples by their distance at that speed left a
      // screen-door pattern, the pitch of the input pixels showing through.
      float fast = clamp( ( vel - 6.0 ) / 14.0, 0.0, 1.0 );
      cur = mix( cur, cB, fast ); a = mix( a, 0.6, fast );
      gl_FragColor = vec4( max( mix( h, cur, a ), 0.0 ), min( S + w, uSmax ) );
    }`, { ...shared, ...motion, tCur: { value: null }, tHist: { value: null }, uPrevVP: { value: new THREE.Matrix4() }, uCamR: { value: new THREE.Vector3() }, uCamU: { value: new THREE.Vector3() }, uCamF: { value: new THREE.Vector3() }, uCamPos: { value: new THREE.Vector3() },
    uTexel: { value: new THREE.Vector2() }, uInSize: { value: new THREE.Vector2(4, 4) }, uJit: { value: new THREE.Vector2() }, uReset: { value: 1 }, uStill: { value: 0 }, uSmax: { value: Number(P.tsrmax || 24) }, uSmove: { value: Number(P.tsrmove || 5) }, uSharpK: { value: Number(P.tsrk || 12) }, uTol: { value: P.tsrtol !== undefined ? Number(P.tsrtol) : 0.35 } });

  // ---- transient effects over the rebuilt picture ------------------------------------------------
  // (render/index.js TRANSIENT_LAYER) premultiplied colour and coverage at the input size, laid over the
  // output-size picture after the temporal rebuild, so rain and spray are never gathered into the history.
  // The coverage is read with a smooth (Catmull-Rom style, clamped) filter so a streak one input pixel wide
  // stays a line at the output size instead of a soft smear.
  const fxOut = rt();
  const fxMat = mat(/* glsl */`
    uniform sampler2D tBase; uniform sampler2D tFx; uniform vec2 uInSize;
    void main() {
      vec2 p = vUv * uInSize - 0.5, f = fract( p ), b = ( floor( p ) + 0.5 ) / uInSize, it = 1.0 / uInSize;
      vec4 s00 = texture2D( tFx, b ), s10 = texture2D( tFx, b + vec2( it.x, 0.0 ) ), s01 = texture2D( tFx, b + vec2( 0.0, it.y ) ), s11 = texture2D( tFx, b + it );
      // a smoothstep weight instead of the linear one: the same four texels, steeper between them
      vec2 g = f * f * ( 3.0 - 2.0 * f );
      vec4 fx = max( mix( mix( s00, s10, g.x ), mix( s01, s11, g.x ), g.y ), 0.0 );
      vec3 c = texture2D( tBase, vUv ).rgb;
      gl_FragColor = vec4( fx.rgb + c * ( 1.0 - clamp( fx.a, 0.0, 1.0 ) ), 1.0 );
    }`, { tBase: { value: null }, tFx: { value: null }, uInSize: { value: new THREE.Vector2(4, 4) } });

  // ---- bloom -----------------------------------------------------------------------------------
  // Four levels (1/2 .. 1/16): a compact glow. The two widest levels used to spread every headlight into
  // a disc and wash the road around it; a camera's veiling glare is far weaker than that.
  const LEVELS = 4;
  const down = [], up = [];
  for (let i = 0; i < LEVELS; i++) { down.push(rt()); up.push(rt()); }
  const downMat = mat(/* glsl */`
    uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uFirst; uniform float uThresh; uniform float uKnee;
    vec3 pre( vec3 c ) {
      c = min( c, vec3( 28.0 ) );
      float br = max( c.r, max( c.g, c.b ) );
      float soft = clamp( br - uThresh + uKnee, 0.0, 2.0 * uKnee );
      soft = soft * soft / ( 4.0 * uKnee + 1e-4 );
      return c * max( soft, br - uThresh ) / max( br, 1e-4 );
    }
    vec3 tap( vec2 o ) { vec3 c = texture2D( tSrc, vUv + o * uTexel ).rgb; return uFirst > 0.5 ? pre( c ) : c; }
    float kw( vec3 c ) { return uFirst > 0.5 ? 1.0 / ( 1.0 + luma( c ) * 0.5 ) : 1.0; }
    void main() {
      vec3 a = tap( vec2( -2.0, 2.0 ) ), b = tap( vec2( 0.0, 2.0 ) ), c = tap( vec2( 2.0, 2.0 ) );
      vec3 d = tap( vec2( -2.0, 0.0 ) ), e = tap( vec2( 0.0, 0.0 ) ), f = tap( vec2( 2.0, 0.0 ) );
      vec3 g = tap( vec2( -2.0, -2.0 ) ), h = tap( vec2( 0.0, -2.0 ) ), i = tap( vec2( 2.0, -2.0 ) );
      vec3 j = tap( vec2( -1.0, 1.0 ) ), k = tap( vec2( 1.0, 1.0 ) ), l = tap( vec2( -1.0, -1.0 ) ), m = tap( vec2( 1.0, -1.0 ) );
      vec3 g0 = ( j + k + l + m ) * 0.25, g1 = ( a + b + d + e ) * 0.25, g2 = ( b + c + e + f ) * 0.25, g3 = ( d + e + g + h ) * 0.25, g4 = ( e + f + h + i ) * 0.25;
      float w0 = 0.5 * kw( g0 ), w1 = 0.125 * kw( g1 ), w2 = 0.125 * kw( g2 ), w3 = 0.125 * kw( g3 ), w4 = 0.125 * kw( g4 );
      gl_FragColor = vec4( ( g0 * w0 + g1 * w1 + g2 * w2 + g3 * w3 + g4 * w4 ) / ( w0 + w1 + w2 + w3 + w4 ), 1.0 );
    }`, { tSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: 0 }, uThresh: { value: Number(P.bthresh || 1.1) }, uKnee: { value: 0.6 } });
  const upMat = mat(/* glsl */`
    uniform sampler2D tLow; uniform sampler2D tHigh; uniform vec2 uTexel; uniform float uWLow; uniform float uWHigh;
    void main() {
      vec2 t = uTexel;
      vec3 s = texture2D( tLow, vUv ).rgb * 4.0;
      s += ( texture2D( tLow, vUv + vec2( t.x, 0.0 ) ).rgb + texture2D( tLow, vUv - vec2( t.x, 0.0 ) ).rgb + texture2D( tLow, vUv + vec2( 0.0, t.y ) ).rgb + texture2D( tLow, vUv - vec2( 0.0, t.y ) ).rgb ) * 2.0;
      s += texture2D( tLow, vUv + t ).rgb + texture2D( tLow, vUv - t ).rgb + texture2D( tLow, vUv + vec2( t.x, - t.y ) ).rgb + texture2D( tLow, vUv + vec2( - t.x, t.y ) ).rgb;
      gl_FragColor = vec4( texture2D( tHigh, vUv ).rgb * uWHigh + s * ( uWLow / 16.0 ), 1.0 );
    }`, { tLow: { value: null }, tHigh: { value: null }, uTexel: { value: new THREE.Vector2() }, uWLow: { value: 1 }, uWHigh: { value: 1 } });
  const BLOOM_W = [0.46, 0.30, 0.16, 0.08];

  // ---- composite -------------------------------------------------------------------------------
  const ldr = rt(THREE.UnsignedByteType);
  const TM = { agx: 0, aces: 1, neutral: 2, filmic: 3 };
  const compMat = mat(/* glsl */`
    uniform sampler2D tScene; uniform sampler2D tBloom; uniform float uExposure; uniform float uBloom; uniform float uCA; uniform int uTM;
    uniform float uVignette; uniform float uGrade; uniform float uAspect; uniform float uDrain; uniform vec3 uDrainTint; uniform vec3 uWasted;
    uniform float uShoulder; uniform float uBlack; uniform float uPivot; uniform float uContrast; uniform float uSat; uniform float uWhite; uniform vec3 uToneLo; uniform vec3 uToneHi;
    vec3 RRTAndODTFit( vec3 v ) { vec3 a = v * ( v + 0.0245786 ) - 0.000090537; vec3 b = v * ( 0.983729 * v + 0.4329510 ) + 0.238081; return a / b; }
    vec3 aces( vec3 color ) {
      const mat3 inM = mat3( vec3( 0.59719, 0.07600, 0.02840 ), vec3( 0.35458, 0.90834, 0.13383 ), vec3( 0.04823, 0.01566, 0.83777 ) );
      const mat3 outM = mat3( vec3( 1.60475, -0.10208, -0.00327 ), vec3( -0.53108, 1.10813, -0.07276 ), vec3( -0.07367, -0.00605, 1.07602 ) );
      color = inM * ( color / 0.6 ); color = RRTAndODTFit( color ); return clamp( outM * color, 0.0, 1.0 );
    }
    vec3 agxContrast( vec3 x ) {
      vec3 x2 = x * x, x4 = x2 * x2;
      return 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
    }
    vec3 agx( vec3 color ) {
      const mat3 inset = mat3( vec3( 0.856627153315983, 0.137318972929847, 0.11189821299995 ), vec3( 0.0951212405381588, 0.761241990602591, 0.0767994186031903 ), vec3( 0.0482516061458583, 0.101439036467562, 0.811302368396859 ) );
      const mat3 outset = mat3( vec3( 1.1271005818144368, -0.1413297634984383, -0.14132976349843826 ), vec3( -0.11060664309660323, 1.157823702216272, -0.11060664309660294 ), vec3( -0.016493938717834573, -0.016493938717834257, 1.2519364065950405 ) );
      const mat3 toRec2020 = mat3( vec3( 0.6274, 0.0691, 0.0164 ), vec3( 0.3293, 0.9195, 0.0880 ), vec3( 0.0433, 0.0113, 0.8956 ) );
      const mat3 fromRec2020 = mat3( vec3( 1.6605, -0.1246, -0.0182 ), vec3( -0.5876, 1.1329, -0.1006 ), vec3( -0.0728, -0.0083, 1.1187 ) );
      color = inset * ( toRec2020 * color );
      color = max( color, 1e-10 );
      color = clamp( ( log2( color ) + 12.47393 ) / ( 4.026069 + 12.47393 ), 0.0, 1.0 );
      color = agxContrast( color );
      // a slightly punchier look than base AgX: more contrast and saturation, as a print would have
      float l = dot( color, vec3( 0.2126, 0.7152, 0.0722 ) );
      color = pow( max( color, 0.0 ), vec3( 1.12 ) );
      color = mix( vec3( dot( color, vec3( 0.2126, 0.7152, 0.0722 ) ) ), color, 1.22 );
      color = outset * color;
      color = pow( max( color, 0.0 ), vec3( 2.2 ) );
      return clamp( fromRec2020 * color, 0.0, 1.0 );
    }
    vec3 neutral( vec3 color ) {
      const float startCompression = 0.8 - 0.04, desaturation = 0.15;
      float x = min( color.r, min( color.g, color.b ) );
      float offset = x < 0.08 ? x - 6.25 * x * x : 0.04;
      color -= offset;
      float peak = max( color.r, max( color.g, color.b ) );
      if ( peak < startCompression ) return color;
      float d = 1.0 - startCompression;
      float newPeak = 1.0 - d * d / ( peak + d - startCompression );
      color *= newPeak / peak;
      float g = 1.0 - 1.0 / ( desaturation * ( peak - newPeak ) + 1.0 );
      return mix( color, vec3( newPeak ), g );
    }
    vec3 filmic( vec3 x ) {
      // Hable-style curve with a long shoulder, applied on luminance-preserving max-channel mix
      const float A = 0.22, B = 0.30, C = 0.10, D = 0.20, E = 0.01, F = 0.30, W = 11.2;
      vec3 c = ( ( x * ( A * x + C * B ) + D * E ) / ( x * ( A * x + B ) + D * F ) ) - E / F;
      float w = ( ( W * ( A * W + C * B ) + D * E ) / ( W * ( A * W + B ) + D * F ) ) - E / F;
      return clamp( c / w, 0.0, 1.0 );
    }
    void main() {
      vec2 cc = vUv - 0.5;
      float r2 = dot( cc * vec2( uAspect, 1.0 ), cc * vec2( uAspect, 1.0 ) );
      // (chromatic aberration is off by default: it smears every edge away from the centre. ?ca=0.0007 brings it back)
      vec3 c = texture2D( tScene, vUv ).rgb;
      vec3 bl = texture2D( tBloom, vUv ).rgb;
      if ( uCA > 0.0 ) {
        vec2 off = cc * r2 * uCA;
        c.r = texture2D( tScene, vUv + off ).r; c.b = texture2D( tScene, vUv - off ).b;
        bl.r = texture2D( tBloom, vUv + off ).r; bl.b = texture2D( tBloom, vUv - off ).b;
      }
      if ( uWasted.x > 0.0 ) {
        vec2 stepUV = cc * (0.009 + 0.009 * r2);
        c = c * 0.42 + texture2D(tScene, vUv - stepUV).rgb * 0.34
                     + texture2D(tScene, vUv - 2.0 * stepUV).rgb * 0.24;
      }
      c += bl * uBloom;
      c *= uExposure * 0.32; // 0.32: scene-referred units (candela, nits-ish emissive) to the tone curve at exposure 1
      // vignette in scene light, before the curve, the way a lens does it
      c *= 1.0 - uVignette * smoothstep( 0.18, 1.25, r2 );
      if ( uTM == 0 ) c = agx( c ); else if ( uTM == 1 ) c = aces( c ); else if ( uTM == 2 ) c = clamp( neutral( c ), 0.0, 1.0 ); else c = filmic( c * 2.0 );
      // grade, in display-linear. A photograph of a wet street at dusk has true blacks, clipped lamps and
      // saturated colour (measured on the reference photos: 1st percentile luma 3..13 of 255, 99th
      // 220..254, mean saturation 0.4..0.6), so: no shadow lift, a set black point, a contrast curve
      // about a low pivot, a white point that lets bright sources clip, and more chroma.
      float l = luma( c );
      vec3 graded = c;
      graded *= mix( uToneLo, uToneHi, smoothstep( 0.02, 0.6, l ) );
      graded = max( graded - uBlack, 0.0 ) / ( 1.0 - uBlack );
      // contrast on luminance in a gamma-like space, hue kept: below the pivot goes down, above goes up
      float gl = sqrt( clamp( luma( graded ), 0.0, 1.0 ) );
      float gp = uPivot;
      // (the upper half is pushed less than the lower: glow around a headlight should stay a glow, not turn into a white sheet)
      float gc = gl < gp ? gp * pow( gl / gp, uContrast ) : 1.0 - ( 1.0 - gp ) * pow( ( 1.0 - gl ) / ( 1.0 - gp ), 1.0 + ( uContrast - 1.0 ) * 0.35 );
      graded *= ( gc * gc ) / max( gl * gl, 1e-5 );
      // chroma: more of it, most in the mid-tones where signs, tail lights and their reflections sit
      float gs = luma( graded );
      graded = max( mix( vec3( gs ), graded, uSat ), 0.0 );
      graded *= uWhite;
      // Roll bright paint, lettering and wet highlights into display white together.
      // Scaling all channels by the peak retains the hue of a red lamp or a blue sign.
      float peak = max(graded.r,max(graded.g,graded.b));
      float excess = max(peak-.68,0.0);
      graded *= 1.0 - uShoulder * excess*excess / max(.01,peak*(.40+excess));
      c = mix( c, graded, uGrade );
      c = clamp( c, 0.0, 1.0 );
      // the picture drained (the DOWN and BOOKED screens): colour goes toward a tinted monochrome, the edges close in
      if ( uDrain > 0.0 ) {
        float dl = luma( c );
        c = mix( c, uDrainTint * dl * ( 0.82 + 0.18 * dl ), uDrain * 0.93 );
        c *= 1.0 - uDrain * 0.78 * smoothstep( 0.12, 1.05, r2 );
      }
      if ( uWasted.x > 0.0 ) {
        float grey = luma(c);
        float contrast = pow(max(grey, 0.0), 1.16) * (1.22 + 0.95 * uWasted.z);
        vec3 amber = vec3(1.65, 0.89, 0.42) * grey + c * 0.30;
        c = mix(vec3(contrast), amber, uWasted.y);
        c *= 1.0 - 0.68 * smoothstep(0.08, 0.88, r2);
      }
      // linear -> sRGB
      c = mix( c * 12.92, 1.055 * pow( c, vec3( 1.0 / 2.4 ) ) - 0.055, step( 0.0031308, c ) );
      gl_FragColor = vec4( c, luma( c ) );
    }`, {
    tScene: { value: hdrA.texture }, tBloom: { value: null }, uExposure: { value: 1 }, uBloom: { value: Number(P.bloom ?? 0.34) }, uCA: { value: Number(P.ca ?? 0) },
    uTM: { value: TM[P.tm] ?? 0 }, uVignette: { value: Number(P.vig ?? 0.42) }, uGrade: { value: Number(P.grade ?? 1) }, uAspect: { value: 16 / 9 }, uDrain: { value: 0 }, uWasted: { value: new THREE.Vector3() }, uDrainTint: { value: new THREE.Vector3(1, 1, 1) },
    uShoulder: {value:0}, uBlack: { value: Number(P.black ?? 0.002) }, uPivot: { value: Number(P.pivot ?? 0.42) }, uContrast: { value: Number(P.con ?? 1.2) },
    uSat: { value: Number(P.sat ?? 1.3) }, uWhite: { value: Number(P.white ?? 1.1) },
    uToneLo: { value: new THREE.Vector3(0.95, 1.0, 1.07) }, uToneHi: { value: new THREE.Vector3(1.04, 1.0, 0.95) },
  });

  // ---- SMAA ------------------------------------------------------------------------------------
  // three's SMAA shaders and lookup textures, driven by this chain's own full-screen triangle.
  const smaaOn = P.smaa !== '0';
  const smaa = smaaOn ? new SMAAPass() : null;
  const ldrB = rt(THREE.UnsignedByteType);
  let smaaEdges = null, smaaWeights = null;
  if (smaa) {
    const o = { depthBuffer: false, stencilBuffer: false, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter };
    // SMAA stores horizontal and vertical edge flags. Its weights texture uses all four channels.
    smaaEdges = new THREE.WebGLRenderTarget(4, 4, { ...o, format: THREE.RGFormat });
    smaaWeights = new THREE.WebGLRenderTarget(4, 4, o);
    smaa._materialEdges.uniforms.tDiffuse.value = ldr.texture;
    smaa._materialWeights.uniforms.tDiffuse.value = smaaEdges.texture;
    smaa._materialBlend.uniforms.tDiffuse.value = smaaWeights.texture;
    smaa._materialBlend.uniforms.tColor.value = ldr.texture;
    for (const m of [smaa._materialEdges, smaa._materialWeights, smaa._materialBlend]) { m.depthTest = false; m.depthWrite = false; m.toneMapped = false; m.fog = false; }
  }

  // ---- sharpen + grain -------------------------------------------------------------------------
  const finalMat = mat(/* glsl */`
    uniform sampler2D tSrc; uniform vec2 uTexel; uniform float uGrain; uniform float uSeed; uniform float uSharp;
    void main() {
      vec3 rgbM = texture2D( tSrc, vUv ).rgb;
      vec3 c = rgbM;
      // contrast-adaptive sharpen (cross neighbours): lifts fine detail (brick courses, twigs, lettering,
      // road aggregate) where local contrast is low and backs off where it is already high, and the
      // result is clamped to the neighbourhood's own range, so hard edges cannot ring
      if ( uSharp > 0.0 ) {
        vec3 sN = texture2D( tSrc, vUv + vec2( 0.0, uTexel.y ) ).rgb, sS = texture2D( tSrc, vUv - vec2( 0.0, uTexel.y ) ).rgb;
        vec3 sE = texture2D( tSrc, vUv + vec2( uTexel.x, 0.0 ) ).rgb, sW = texture2D( tSrc, vUv - vec2( uTexel.x, 0.0 ) ).rgb;
        vec3 mn = min( rgbM, min( min( sN, sS ), min( sE, sW ) ) ), mx = max( rgbM, max( max( sN, sS ), max( sE, sW ) ) );
        vec3 amp = sqrt( clamp( min( mn, 1.0 - mx ) / max( mx, vec3( 1e-3 ) ), 0.0, 1.0 ) );
        vec3 wgt = - amp * ( uSharp * 0.2 );
        c = clamp( ( rgbM + ( sN + sS + sE + sW ) * wgt ) / ( 1.0 + 4.0 * wgt ), mn, mx );
      }
      // fine film grain, strongest in the mid-shadows, plus sub-LSB dither against banding
      vec2 gp = gl_FragCoord.xy + uSeed * vec2( 37.0, 17.0 );
      float n = fract( sin( dot( gp, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ) + fract( sin( dot( gp, vec2( 39.346, 11.135 ) ) ) * 24634.6345 ) - 1.0;
      // a second, two-pixel grain: sensor noise has some size, and the single-pixel layer alone averages away when the frame is scaled down
      vec2 gq = floor( gl_FragCoord.xy * 0.5 ) + uSeed * vec2( 13.0, 53.0 );
      n = n * 0.7 + ( fract( sin( dot( gq, vec2( 12.9898, 78.233 ) ) ) * 43758.5453 ) + fract( sin( dot( gq, vec2( 39.346, 11.135 ) ) ) * 24634.6345 ) - 1.0 ) * 0.7;
      float l = luma( c );
      c += n * uGrain * ( 0.35 + 0.65 * ( 1.0 - l ) ) * smoothstep( 0.0, 0.06, l + 0.02 );
      gl_FragColor = vec4( c, 1.0 );
    }`, { tSrc: { value: ldr.texture }, uTexel: { value: new THREE.Vector2() }, uGrain: { value: Number(P.grain ?? 0.03) }, uSeed: { value: 0 }, uSharp: { value: Number(P.sharp ?? 0.8) } });

  // ---- debug view ------------------------------------------------------------------------------
  const debugMat = mat(DEPTH + /* glsl */`
    uniform sampler2D tSrc; uniform int uMode; uniform float uGain;
    void main() {
      vec3 c = texture2D( tSrc, vUv ).rgb;
      if ( uMode == 1 ) c = vec3( c.r );
      else if ( uMode == 2 ) c = vec3( 1.0 - exp( - linZ( texture2D( tDepth, vUv ).x ) * 0.02 ) );
      else { c *= uGain; c = c / ( 1.0 + c ); }
      c = pow( clamp( c, 0.0, 1.0 ), vec3( 1.0 / 2.2 ) );
      gl_FragColor = vec4( c, 1.0 );
    }`, { ...shared, tSrc: { value: null }, uMode: { value: 0 }, uGain: { value: 1 } });

  let W = 4, H = 4, IW = 4, IH = 4, upscaled = false, stillFor = 0;
  const lastMW = new Float32Array(16);
  // 1.0: only what is already past paper white blooms (lamps, lenses, signs, hot reflections). Lower than
  // that and the lit road in front of a car blooms as a whole and turns into a white sheet.
  let bloomThresh = Number(P.bthresh || 1.35), rayGain = Number(P.raygain ?? 0.55);
  const sunView = new THREE.Vector3(), sunClip = new THREE.Vector4(), fwd = new THREE.Vector3();
  const api = {
    exposure: 1, jitter: new THREE.Vector2(), bloomTexture: up[0].texture, aoTexture: aoA.texture, hdr: hdrA,
    // Exposure and grade for a time of day (the `post` block of a preset in src/data/tod.js).
    // A URL parameter of the same meaning (exposure=, bloom=, vig=, con=, sat= ...) still wins.
    setLook(k) {
      const u = compMat.uniforms, pick = (name, v) => (P[name] !== undefined && P[name] !== '' ? Number(P[name]) : v);
      api.exposure = pick('exposure', k.exposure);
      u.uShoulder.value = k.shoulder ?? 0;
      u.uBloom.value = pick('bloom', k.bloom); u.uVignette.value = pick('vig', k.vignette);
      u.uBlack.value = pick('black', k.black); u.uPivot.value = pick('pivot', k.pivot); u.uContrast.value = pick('con', k.contrast);
      u.uSat.value = pick('sat', k.sat); u.uWhite.value = pick('white', k.white);
      u.uToneLo.value.set(k.tone[0], k.tone[1], k.tone[2]); u.uToneHi.value.set(k.tone[3], k.tone[4], k.tone[5]);
      bloomThresh = pick('bthresh', k.bloomThresh); rayGain = pick('raygain', k.rays);
    },
    uniforms: { comp: compMat.uniforms, combine: combineMat.uniforms, ao: aoMat.uniforms, rays: raysMat.uniforms, final: finalMat.uniforms, down: downMat.uniforms },
    setSize(w, h, pixelRatio = 1, iw = w, ih = h) {
      W = w; H = h; IW = iw; IH = ih; upscaled = iw < w;
      // Sharpen and grain are tuned per output pixel. At 1x the picture is stretched over a dense
      // display and wants the stronger sharpen it always had; at native 2x the detail is really there,
      // so the sharpen is halved (0.4: a light lift, no grit on brick or asphalt) and the grain, now a
      // quarter of the size, is eased a little so dark walls do not look noisy.
      const hi = Math.min(1, Math.max(0, pixelRatio - 1));
      if (P.sharp === undefined) finalMat.uniforms.uSharp.value = upscaled ? Number(P.upsharp || 1.0) : 0.8 - 0.4 * hi;   // (a mild lift after the upscaler's gathering)
      if (P.grain === undefined) finalMat.uniforms.uGrain.value = (G.level.todLevel || G.level.id) === 'times_square' ? .014 - .003*hi : .03 - .006*hi;
      const ihw = Math.max(2, iw >> 1), ihh = Math.max(2, ih >> 1), hw = Math.max(2, w >> 1), hh = Math.max(2, h >> 1);
      aoA.setSize(ihw, ihh); aoB.setSize(ihw, ihh);
      raysRT.setSize(Math.max(2, iw >> 2), Math.max(2, ih >> 2));
      hdrA.setSize(iw, ih); ldr.setSize(w, h);
      motion.uVelTexel.value.set(1 / iw, 1 / ih);
      fxOut.setSize(w, h); fxMat.uniforms.uInSize.value.set(iw, ih);
      if (taaOn || upscaled) { histA.setSize(w, h); histB.setSize(w, h); histValid = false; taaMat.uniforms.uTexel.value.set(1 / w, 1 / h); }
      if (smaa) { ldrB.setSize(w, h); smaaEdges.setSize(w, h); smaaWeights.setSize(w, h); for (const m of [smaa._materialEdges, smaa._materialWeights, smaa._materialBlend]) m.uniforms.resolution.value.set(1 / w, 1 / h); }
      let bw = hw, bh = hh;
      for (let i = 0; i < LEVELS; i++) { down[i].setSize(bw, bh); up[i].setSize(bw, bh); bw = Math.max(2, bw >> 1); bh = Math.max(2, bh >> 1); }
      aoMat.uniforms.uTexel.value.set(1 / ihw, 1 / ihh);
      combineMat.uniforms.uAOTexel.value.set(1 / ihw, 1 / ihh);
      combineMat.uniforms.uRaysTexel.value.set(1 / (iw >> 2), 1 / (ih >> 2));
      combineMat.uniforms.uFar.value.set(farBlurPx * pixelRatio * iw / w, 0, 1 / iw, 1 / ih);
      tsrMat.uniforms.uTexel.value.set(1 / w, 1 / h); tsrMat.uniforms.uInSize.value.set(iw, ih);
      finalMat.uniforms.uTexel.value.set(1 / w, 1 / h);
      compMat.uniforms.uAspect.value = w / h; raysMat.uniforms.uAspect.value = w / h;
    },
    // sceneRT: resolved HDR colour with .depthTexture. view: optional debug view name.
    render(sceneRT, camera, scene, view, planar, fxTex) {
      const pe = camera.projectionMatrix.elements;
      shared.tDepth.value = sceneRT.depthTexture;
      shared.uNearFar.value.set(camera.near, camera.far);
      shared.uInvProj.value.set(1 / pe[0], 1 / pe[5]);
      // (the lens shift of vertical mode, src/core/vertical.js: zero in landscape, where this adds nothing)
      shared.uProjOff.value.set(pe[8], pe[9]);
      const fogC = scene.fog ? scene.fog.color : null, fogD = scene.fog ? (scene.fog.density ?? 0.003) : 0;

      // ambient occlusion
      const aoOn = q.ao && G.params.ao !== '0';
      combineMat.uniforms.uAOOn.value = aoOn ? 1 : 0;
      if (aoOn) {
        aoMat.uniforms.uProjScale.value = pe[5] * 0.5 * (IH >> 1);
        draw(aoMat, aoA);
        aoBlurMat.uniforms.tAO.value = aoA.texture; aoBlurMat.uniforms.uDir.value.set(1 / (IW >> 1), 0); draw(aoBlurMat, aoB);
        aoBlurMat.uniforms.tAO.value = aoB.texture; aoBlurMat.uniforms.uDir.value.set(0, 1 / (IH >> 1)); draw(aoBlurMat, aoA);
      }

      // sun shafts
      camera.getWorldDirection(fwd);
      const facing = fwd.dot(sunDir);
      let rayStrength = 0;
      if (q.volumetric && G.params.rays !== '0' && facing > 0.05) {
        sunView.copy(camera.position).addScaledVector(sunDir, 1000);
        sunClip.set(sunView.x, sunView.y, sunView.z, 1).applyMatrix4(camera.matrixWorldInverse).applyMatrix4(camera.projectionMatrix);
        if (sunClip.w > 0) {
          raysMat.uniforms.uSunUV.value.set(sunClip.x / sunClip.w * 0.5 + 0.5, sunClip.y / sunClip.w * 0.5 + 0.5);
          rayStrength = THREE.MathUtils.smoothstep(facing, 0.1, 0.6) * rayGain;
        }
      }
      raysMat.uniforms.uStrength.value = rayStrength;
      // (vertical mode: the picture spans more of the sky than the fov it was asked for, so the glow round the sun is kept
      // to the same angle as in landscape; 1 in landscape, where userData.vfov is absent)
      raysMat.uniforms.uRayScale.value = camera.userData.vfov ? Math.tan(camera.userData.vfov * Math.PI / 360) / Math.tan(camera.fov * Math.PI / 360) : 1;
      raysMat.uniforms.tScene.value = sceneRT.texture;
      combineMat.uniforms.uHasRays.value = rayStrength > 0;
      if (rayStrength > 0 || view === 'rays') draw(raysMat, raysRT);

      // combine
      const cu = combineMat.uniforms, me = camera.matrixWorld.elements;
      cu.tScene.value = sceneRT.texture;
      cu.uCamR.value.set(me[0], me[1], me[2]); cu.uCamU.value.set(me[4], me[5], me[6]); cu.uCamF.value.set(-me[8], -me[9], -me[10]);
      cu.uCamY.value = camera.position.y;
      if (fogC) cu.uFogColor.value.copy(fogC); cu.uFogDensity.value = fogD;
      draw(combineMat, hdrA);

      // halos
      if (halo && halo.count() > 0 && G.params.halo !== '0') {
        const hu = halo.uniforms;
        hu.tDepth.value = sceneRT.depthTexture; hu.uNearFar.value.set(camera.near, camera.far);
        if (fogC) hu.uFogColor.value.copy(fogC); hu.uFogDensity.value = fogD;
        const ac = renderer.autoClear; renderer.autoClear = false;
        renderer.setRenderTarget(hdrA); renderer.render(halo.scene, camera);
        renderer.autoClear = ac;
      }

      // temporal filter
      motion.uHasVel.value = velocity && velocity.draws ? 1 : 0;
      let lit = hdrA;
      if (upscaled && !view) {
        const tu = tsrMat.uniforms, mw = camera.matrixWorld.elements;
        let same = true; for (let i = 0; i < 16; i++) { if (mw[i] !== lastMW[i]) same = false; lastMW[i] = mw[i]; }
        stillFor = same ? stillFor + 1 : 0;
        tu.tCur.value = hdrA.texture; tu.tHist.value = histA.texture; tu.uJit.value.copy(api.jitter); tu.uStill.value = stillFor >= 2 ? 1 : 0;
        tu.uReset.value = !histValid || camera.position.distanceToSquared(prevPos) > 9 ? 1 : 0;
        tu.uPrevVP.value.copy(prevVP); tu.uCamR.value.copy(cu.uCamR.value); tu.uCamU.value.copy(cu.uCamU.value); tu.uCamF.value.copy(cu.uCamF.value); tu.uCamPos.value.copy(camera.position);
        draw(tsrMat, histB);
        const t = histA; histA = histB; histB = t; histValid = true; lit = histA;
        prevVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); prevPos.copy(camera.position);
      } else if (taaOn && !view) {
        const tu = taaMat.uniforms;
        tu.tCur.value = hdrA.texture; tu.tHist.value = histA.texture;
        tu.uAlpha.value = !histValid || camera.position.distanceToSquared(prevPos) > 9 ? 1 : taaAlpha;   // (a camera cut starts over)
        tu.uPrevVP.value.copy(prevVP); tu.uCamR.value.copy(cu.uCamR.value); tu.uCamU.value.copy(cu.uCamU.value); tu.uCamF.value.copy(cu.uCamF.value); tu.uCamPos.value.copy(camera.position);
        draw(taaMat, histB);
        const t = histA; histA = histB; histB = t; histValid = true; lit = histA;
        prevVP.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse); prevPos.copy(camera.position);
      }
      if (fxTex && !view) {
        fxMat.uniforms.tBase.value = lit.texture; fxMat.uniforms.tFx.value = fxTex;
        draw(fxMat, fxOut); lit = fxOut;
      }
      compMat.uniforms.tScene.value = lit.texture;

      // bloom
      const bloomOn = q.bloom && G.params.bloom !== '0';
      if (bloomOn) {
        const du = downMat.uniforms;
        // the threshold is given in display-referred units (1 = just under paper white before the curve)
        du.uThresh.value = bloomThresh / (api.exposure * 0.32); du.uKnee.value = du.uThresh.value * 0.5;
        for (let i = 0; i < LEVELS; i++) {
          const src = i === 0 ? lit : down[i - 1];
          du.tSrc.value = src.texture; du.uTexel.value.set(1 / src.width, 1 / src.height); du.uFirst.value = i === 0 ? 1 : 0;
          draw(downMat, down[i]);
        }
        const uu = upMat.uniforms;
        for (let i = LEVELS - 2; i >= 0; i--) {
          const low = i === LEVELS - 2 ? down[LEVELS - 1] : up[i + 1];
          uu.tLow.value = low.texture; uu.tHigh.value = down[i].texture; uu.uTexel.value.set(1 / low.width, 1 / low.height);
          uu.uWLow.value = i === LEVELS - 2 ? BLOOM_W[LEVELS - 1] : 1; uu.uWHigh.value = BLOOM_W[i];
          draw(upMat, up[i]);
        }
      }

      // composite
      compMat.uniforms.tBloom.value = up[0].texture;
      compMat.uniforms.uExposure.value = api.exposure;
      const bl = compMat.uniforms.uBloom.value; if (!bloomOn) compMat.uniforms.uBloom.value = 0;
      draw(compMat, ldr);
      compMat.uniforms.uBloom.value = bl;

      if (view) {
        const du = debugMat.uniforms; du.uMode.value = 0; du.uGain.value = api.exposure * 0.5;
        if (view === 'ao') { du.tSrc.value = aoA.texture; du.uMode.value = 1; }
        else if (view === 'depth') { du.tSrc.value = sceneRT.texture; du.uMode.value = 2; }
        else if (view === 'bloom') { du.tSrc.value = up[0].texture; du.uGain.value = api.exposure * 2; }
        else if (view === 'rays') { du.tSrc.value = raysRT.texture; du.uGain.value = api.exposure * 2; }
        else if (view === 'planar' && planar) du.tSrc.value = planar.texture;
        else if (view === 'hdr' || view === 'shadow') du.tSrc.value = sceneRT.texture;
        else du.tSrc.value = hdrA.texture;
        draw(debugMat, null);
        return;
      }
      let src = ldr;
      if (smaa) { draw(smaa._materialEdges, smaaEdges); draw(smaa._materialWeights, smaaWeights); draw(smaa._materialBlend, ldrB); src = ldrB; }
      finalMat.uniforms.tSrc.value = src.texture;
      finalMat.uniforms.uSeed.value = G.time.frame % 64;
      draw(finalMat, null);
    },
  };
  return api;
}
