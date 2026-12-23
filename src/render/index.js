// RUNOFF render pipeline. Implements the `render` interface of docs/CONTRACT.md section 5.
//
//   every frame:  cascaded sun shadows -> planar mirror of the scene about the local road grade (wet road)
//                 -> scene into an HDR MSAA target with depth -> post chain (post.js) -> canvas
//
// URL parameters for tuning and verification (all optional):
//   view=ao|planar|shadow|depth|bloom|rays|hdr|combine   debug views of single stages
//   exposure= sky= env= fog= tm=agx|aces|neutral|filmic bloom= bthresh= vig= grain= ca= grade=
//   planar=0 ao=0 rays=0 halo=0 smaa=0 sharp= msaa= lights=<points>,<spots>
//   bounce=0 (no baked indirect light), view=bounce (the indirect light alone): bounce.js
import * as THREE from 'three';
import { createSky } from '../core/sky.js';
import { patchShadowChunks, createCascades, DETAIL_LAYER } from './shadows.js';
import { patchFogChunks } from './atmosphere.js';
import { createLights, patchLightFalloff } from './lights.js';
import { createPlanar } from './planar.js';
import { createPost } from './post.js';
import { createVelocity } from './velocity.js';
import { createEnvMix } from './envmix.js';
import { lightDir } from '../core/clock.js';
import { createBounce } from './bounce.js';

// Average sky colour in a patch of the HDRI just above the horizon, so the haze matches the sky
// behind it. az: azimuth (atan2(z, x)) of the patch centre. Returns linear RGB in HDRI units.
function skyPatch(sky, az, out) {
  const img = sky.hdr.image, data = img.data, w = img.width, h = img.height, ch = data.length / (w * h);
  const half = data instanceof Uint16Array;
  const rot = sky.uniforms.uRot.value, flip = sky.uniforms.uFlipV.value > 0.5;
  let r = 0, g = 0, b = 0, n = 0;
  for (let e = 1.5; e <= 9; e += 1.5) for (let a = -28; a <= 28; a += 4) {
    let u = ((az + a * Math.PI / 180 - rot) / (Math.PI * 2) + 0.5) % 1; if (u < 0) u += 1;
    let v = (e * Math.PI / 180) / Math.PI + 0.5; if (flip) v = 1 - v;
    const i = (Math.min(h - 1, Math.floor(v * h)) * w + Math.min(w - 1, Math.floor(u * w))) * ch;
    const px = (k) => { const x = half ? THREE.DataUtils.fromHalfFloat(data[i + k]) : data[i + k]; return Math.min(x, 6); };
    r += px(0); g += px(1); b += px(2); n++;
  }
  return out.setRGB(r / n, g / n, b / n);
}

// Image-based light for a street, not for an open field. The raw sky would light every wall with
// the full western glow, but down in a street canyon a surface sees mostly the strip of sky
// overhead, the facades opposite and the wet ground; only the upper sky is open. So the
// environment map is the same dome with everything below about 25 degrees of elevation faded
// toward a dim "city" tone, the sun disc clamped (the DirectionalLight is the sun) and a dark
// ground. Reflections on glass and car paint then show sky above and dusk-dark city at the horizon.
function buildStreetEnv(renderer, sky, warmRaw, coolRaw, k) {
  const city = coolRaw.clone().multiplyScalar(k.envCity).add(warmRaw.clone().multiplyScalar(k.envCityWarm));
  const ground = coolRaw.clone().multiplyScalar(k.envGround).add(warmRaw.clone().multiplyScalar(k.envGroundWarm || 0));
  const m = new THREE.ShaderMaterial({
    side: THREE.BackSide, depthWrite: false, depthTest: false, fog: false, toneMapped: false,
    uniforms: { uMap: sky.uniforms.uMap, uRot: sky.uniforms.uRot, uFlipV: sky.uniforms.uFlipV, uCity: { value: city }, uGround: { value: ground }, uFloor: { value: k.envFloor }, uClamp: { value: k.sunClamp } },
    vertexShader: /* glsl */`varying vec3 vDir; void main() { vDir = normalize( position ); gl_Position = projectionMatrix * modelViewMatrix * vec4( position, 1.0 ); }`,
    fragmentShader: /* glsl */`
      uniform sampler2D uMap; uniform float uRot; uniform float uFlipV; uniform vec3 uCity; uniform vec3 uGround; uniform float uFloor; uniform float uClamp;
      varying vec3 vDir;
      void main() {
        vec3 d = normalize( vDir );
        float u = ( atan( d.z, d.x ) - uRot ) / 6.28318530718 + 0.5;
        float v = asin( clamp( max( d.y, 0.0 ), -1.0, 1.0 ) ) / 3.14159265359 + 0.5;
        v = mix( v, 1.0 - v, uFlipV );
        vec3 c = min( texture2D( uMap, vec2( u, clamp( v, 0.0, 1.0 ) ) ).rgb, vec3( uClamp ) );
        float open = smoothstep( 0.03, 0.45, d.y );
        c = mix( uCity, c, mix( uFloor, 1.0, open ) );
        c = mix( c, uGround, 1.0 - smoothstep( -0.08, 0.0, d.y ) );
        gl_FragColor = vec4( c, 1.0 );
      }`,
  });
  const s = new THREE.Scene();
  const d = new THREE.Mesh(sky.dome.geometry, m); d.scale.setScalar(50); d.frustumCulled = false; s.add(d);
  const pm = new THREE.PMREMGenerator(renderer);
  const rt = pm.fromScene(s, 0, 0.1, 200);
  pm.dispose(); m.dispose();
  return rt.texture;
}

const UPSCALE_DEFAULT = true;
// Fast transparent effects (rain streaks, spray, muzzle flashes, steam) move without motion vectors, so the
// temporal upscaler cannot gather them: a streak one input pixel wide was rebuilt from whichever output pixels
// happened to sit near this frame's samples and came out as a beaded chain with ghost trails. Under the
// upscaler they are drawn on their own (this layer, into a colour target that shares the scene's depth) and laid
// over the rebuilt picture afterwards, so they never enter the history. Natively they are drawn as before.
export const TRANSIENT_LAYER = 6;
const TRANSIENT_NAMES = new Set(['fx_rain', 'fx_particles', 'fx_ambient', 'fx_stacks']);

export async function create(G, canvas) {
  const P = G.params, q = G.quality, scene = G.scene, camera = G.camera;
  const num = (k, d) => (P[k] !== undefined && P[k] !== '' && !Number.isNaN(Number(P[k])) ? Number(P[k]) : d);

  const renderer = new THREE.WebGLRenderer({ canvas, antialias: false, alpha: false, depth: true, stencil: false, powerPreference: 'high-performance' });
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.shadowMap.autoUpdate = false;
  renderer.info.autoReset = false;
  renderer.debug.onShaderError = (gl, program, vs, fs) => {
    console.error('[shader] ' + (gl.getProgramInfoLog(program) || '') + ' ' + (gl.getShaderInfoLog(vs) || '') + ' ' + (gl.getShaderInfoLog(fs) || ''));
  };
  // Reading a program's log back stops the main thread until the driver has built it (12% of the first half minute of
  // play). Tests keep the check, and so does ?shaderlog=1.
  renderer.debug.checkShaderErrors = G.testMode || P.shaderlog === '1';
  G.renderer = renderer;

  // ---- time of day ------------------------------------------------------------------------------
  // Everything below that depends on the hour comes from the active preset (src/data/tod.js) and is
  // applied by setTod(), which also runs on a live switch. URL parameters still override a preset.
  const tod = G.tod, T0 = tod.cur;
  const sunDir = new THREE.Vector3(...G.level.sun.dir).normalize();
  const sky = await createSky(G, T0.sky.hdr);
  scene.add(sky.dome);
  const warmRaw = new THREE.Color(), coolRaw = new THREE.Color(), warm = new THREE.Color(), cool = new THREE.Color();
  const envCache = new Map();
  let skyGain = 0.32;
  // Direction toward the sun: given outright (dusk), or a compass bearing with the height the sky
  // image's own sun has, held inside the preset's limits so shadows stay a sensible length.
  function aimSun(p, e) {
    if (p.sun.dir) return sunDir.set(...p.sun.dir).normalize();
    const el = Math.min(p.sun.maxElevation ?? 1.5, Math.max(p.sun.minElevation ?? 0.05, e.elevation)), az = p.sun.azimuth;
    return sunDir.set(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
  }
  // The HDRI still has the sun in it and at dusk its western horizon is 30x brighter than the east.
  // With the contract's light units (a street lamp a few hundred candela, emissive signs a few nits)
  // the composite pre-exposes by 0.32; the preset's gains are set at that level.
  async function applySky(p, name) {
    const e = await sky.load(p.sky.hdr);
    aimSun(p, e);
    const sunAz = Math.atan2(sunDir.z, sunDir.x);
    sky.use(e, sunAz);
    skyGain = num('sky', p.sky.gain);
    sky.uniforms.uIntensity.value = skyGain;
    skyPatch(sky, sunAz, warmRaw); skyPatch(sky, sunAz + Math.PI, coolRaw);
    let env = envCache.get(name);
    if (!env) { env = buildStreetEnv(renderer, sky, warmRaw, coolRaw, p.sky); envCache.set(name, env); }
    scene.environment = env;
    scene.environmentIntensity = num('env', p.sky.env);
    warm.copy(warmRaw).multiplyScalar(skyGain * p.fog.warm);
    cool.copy(coolRaw).multiplyScalar(skyGain * p.fog.cool);
    sky.uniforms.uHorizon.value.copy(coolRaw).multiplyScalar(p.sky.horizon);
  }
  await applySky(T0, tod.name);

  // The running clock (src/core/tod.js). Every look's sky image, haze colours and environment map are made once, with
  // the sun at azimuth 0; an hour is then an average of two of them, turned to the sun.
  let clock = null;
  async function startClock(presets) {
    const looks = {};
    for (const n of ['night', 'sunset', 'midday']) {
      const k = presets[n].sky, e = await sky.load(k.hdr), w = new THREE.Color(), c = new THREE.Color();
      sky.use(e, 0); skyPatch(sky, 0, w); skyPatch(sky, Math.PI, c);
      looks[n] = { preset: presets[n], entry: e, warm: w, cool: c, env: buildStreetEnv(renderer, sky, w, c, k) };
    }
    // The night image's bright band stands for the glow of the city, not the sun: it stays where the preset puts it.
    const n = presets.night.sun.dir; looks.night.fixed = Math.atan2(n[2], n[0]);
    clock = { looks, env: createEnvMix(renderer, looks.night.env), pair: null, envAz: 0, azimuth: 0, glow: new THREE.Vector3() };
    scene.environment = clock.env.texture;
  }
  const azimuthOf = (q) => q.fixed ?? clock.azimuth;
  function drawEnv() {
    const { a, b, k } = clock.pair, ea = a.preset.sky.env * (1 - k), eb = b.preset.sky.env * k;
    clock.env.draw(a.env, ea / (ea + eb), azimuthOf(a), b.env, eb / (ea + eb), azimuthOf(b)); clock.envAz = clock.azimuth;
  }
  // p: the mixed preset (src/core/clock.js mixPresets), look: the weights it was mixed with.
  function setHour(p, look) {
    const L = clock.looks, w = look.weights, a = L.sunset, b = w.midday > 0 ? L.midday : L.night, k = 1 - w.sunset;
    clock.pair = { a, b, k };
    skyGain = num('sky', p.sky.gain);
    sky.uniforms.uIntensity.value = skyGain;
    sky.mix(a.entry, a.preset.sky.gain / p.sky.gain, b.entry, b.preset.sky.gain / p.sky.gain, k);
    const add = (out, colour, gain) => out.copy(a[colour]).multiplyScalar((1 - k) * gain(a.preset)).add(_mix.copy(b[colour]).multiplyScalar(k * gain(b.preset)));
    add(warm, 'warm', (q) => q.sky.gain * q.fog.warm); add(cool, 'cool', (q) => q.sky.gain * q.fog.cool);
    add(sky.uniforms.uHorizon.value, 'cool', (q) => q.sky.gain * q.sky.horizon).multiplyScalar(1 / p.sky.gain);
    scene.environmentIntensity = num('env', p.sky.env);
    drawEnv(); sky.turn(clock.azimuth, clock.elevation, azimuthOf(b));
    applyLook(p, true);
  }
  const _mix = new THREE.Color(), _night = new THREE.Vector3(), ENV_TURN = Math.PI / 180;   // (a degree: far below what a filtered map resolves)
  // Every frame: the sun's place. `cut` is a jump to another hour, after which all shadows are drawn afresh.
  function setSun(sun, look, cut) {
    clock.azimuth = sun.azimuth; clock.elevation = sun.elevation; if (clock.pair) sky.turn(sun.azimuth, sun.elevation, azimuthOf(clock.pair.b));
    _night.set(...clock.looks.night.preset.sun.dir).normalize();
    clock.glow.set(...lightDir(sun));
    if (look.up) sunDir.copy(clock.glow); else sunDir.copy(_night);
    cascades.setDir(!cut);
    // the haze is brightest toward the sun, up or not, and by night toward the fill
    clock.glow.lerp(_night, look.weights.night).normalize(); fogU.fogSun.set([clock.glow.x, clock.glow.y, clock.glow.z]);
    if (clock.pair && Math.abs(Math.sin((clock.azimuth - clock.envAz) / 2)) > ENV_TURN / 2) drawEnv();
  }

  // ---- atmosphere (patches the fog chunks; must happen before any material compiles) ------------
  const fogOpts = { sunDir: [sunDir.x, sunDir.y, sunDir.z], warm: [warm.r, warm.g, warm.b], falloff: 0.028, base: 0.32 };
  const fogU = patchFogChunks(fogOpts);
  scene.fog = new THREE.FogExp2(cool.clone(), num('fog', T0.fog.density));

  // ---- indirect light from the bake (patches the light chunks: same rule) ------------------------
  const bounce = await createBounce(G, renderer);

  // ---- sun: cascaded shadows -------------------------------------------------------------------
  const csmOK = patchShadowChunks();
  if (!csmOK) console.warn('[render] could not patch the light chunk; falling back to one shadow cascade');
  const cascades = createCascades(G, scene, sunDir, {
    count: csmOK ? Math.max(1, Math.min(4, num('cascades', q.cascades || 3))) : 1,
    mapSize: q.shadow || 2048, color: T0.sun.color, intensity: num('sun', T0.sun.intensity),
  });

  // ---- managed local lights --------------------------------------------------------------------
  // Pool sizes. With the per-pixel cull in lights.js a pool light costs almost nothing where it
  // does not reach, so the pool can be generous; the world registers far more spots (lamps,
  // shopfront downlights, headlights) than points.
  let nPoints = q.name === 'low' ? 12 : q.name === 'medium' ? 16 : 24, nSpots = q.name === 'low' ? 10 : q.name === 'medium' ? 20 : 32;
  patchLightFalloff(P.unroll === '1', P.lightfast !== '0', num('lightmin', 0.045), P.shadownoise === '1');   // ?unroll=1: the stock written-out light loops, for comparison
  if (P.lights) { const a = P.lights.split(',').map(Number); if (a[0] >= 0) nPoints = a[0]; if (a[1] >= 0) nSpots = a[1]; }
  // Shadowed pool spots: four at ordinary pixel density, two on a dense display. Each one adds a
  // shadow coordinate to every vertex of every lit mesh, and with 7 M triangles a frame that, not the
  // shadow maps themselves, is what they cost (measured with no pixels to fill: 1.9 ms for the four).
  const dense = (window.devicePixelRatio || 1) >= 1.5;
  const shadowSpots = Math.min(nSpots, Math.max(0, num('spotshadows', (G.level.island && renderer.capabilities.maxTextures <= 16) || q.name === 'low' ? 0 : q.name === 'medium' || (dense && q.name !== 'ultra') ? 2 : 4)));
  const lights = createLights(G, scene, { points: nPoints, spots: nSpots, fog: fogOpts, shadowSpots, shadowSize: q.name === 'medium' ? 512 : 1024, casterLayer: DETAIL_LAYER });

  // ---- targets ---------------------------------------------------------------------------------
  const msaaBase = Math.max(0, num('msaa', q.msaa || 0));
  const depthTex = new THREE.DepthTexture(4, 4);
  const sceneRT = new THREE.WebGLRenderTarget(4, 4, {
    type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    depthBuffer: true, stencilBuffer: false, samples: msaaBase, depthTexture: depthTex, generateMipmaps: false,
  });
  sceneRT.texture.name = 'scene_hdr';
  // the transient effects' own target under the upscaler: premultiplied colour + coverage, depth-tested against the scene
  // (its own depth buffer, filled from the scene's depth texture by a copy pass: that works whether or not the scene
  // target is multisampled, so the native path, whose temporal filter smeared fast streaks the same way, uses it too)
  const fxRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, format: THREE.RGBAFormat, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter, depthBuffer: true, stencilBuffer: false, generateMipmaps: false });
  const depthCopy = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), new THREE.ShaderMaterial({
    uniforms: { tDepth: { value: depthTex } }, depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth, colorWrite: false, toneMapped: false, fog: false,
    vertexShader: 'varying vec2 vUv; void main() { vUv = uv; gl_Position = vec4( position.xy, 0.0, 1.0 ); }',
    fragmentShader: 'uniform sampler2D tDepth; varying vec2 vUv; void main() { gl_FragDepthEXT = texture2D( tDepth, vUv ).x; gl_FragColor = vec4( 0.0 ); }',
  }));
  depthCopy.frustumCulled = false; const depthCopyCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  fxRT.texture.name = 'fx_transient';
  camera.layers.enable(TRANSIENT_LAYER);
  const effectScene = new THREE.Scene();
  effectScene.matrixWorldAutoUpdate = false;
  const transient = { roots: [], drawn: false, pixel: null };
  // (the effect meshes are built by modules that load after this one: looked for every half second, cheaply)
  function findTransient() {
    transient.roots.length = 0;
    scene.traverse((o) => {
      if (!TRANSIENT_NAMES.has(o.name) && !o.userData.transient) return;
      for (let p = o.parent; p; p = p.parent) if (transient.roots.includes(p)) return;
      transient.roots.push(o);
      o.traverse((c) => { c.layers.set(TRANSIENT_LAYER); const u = c.material && c.material.uniforms; if (u && u.uPixel) transient.pixel = u.uPixel; });
    });
  }
  const planarOn = (q.planar || 0) > 0 && P.planar !== '0';
  const planar = createPlanar(G, renderer);
  planar.enabled = planarOn;
  if (!planarOn) planar.uniforms.uPlanarOn.value = 0;
  planar.lightMode = lights.mirrorMode;
  // ?velocity=0: moving things reprojected like the standing city, as before (for comparison)
  const velocity = P.velocity === '0' ? null : createVelocity(G, renderer);
  const post = createPost(G, renderer, { fog: fogOpts, sunDir, halo: lights.halo, velocity });
  // The rest of a preset: haze, sun light, local-light gains, exposure and grade.
  function applyLook(p, running = false) {
    if (!running) { fogU.fogSun.set([sunDir.x, sunDir.y, sunDir.z]); cascades.setDir(); }   // (else setSun does)
    fogU.fogWarm.set([warm.r, warm.g, warm.b]);
    scene.fog.color.copy(cool); scene.fog.density = num('fog', p.fog.density);
    cascades.setLight(p.sun.color, num('sun', p.sun.intensity));
    for (const k in lights.gains) delete lights.gains[k];
    Object.assign(lights.gains, p.lights);
    post.setLook(p.post);
    // After dark the haze takes on the glow of what lights the street: the average colour of the registered
    // lights other than vehicles', scaled to sit a little above the night sky's own haze. By day it is nothing.
    {
      const dark = Math.max(0, 1 - (cool.r + cool.g + cool.b) / 0.06), g = post.uniforms.combine.uHazeGlow.value.setRGB(0, 0, 0);
      let n = 0;
      for (const h of lights.lights) { if (h.cat === 'vehicle' || !h.on) continue; const k = h.intensity * (lights.gains[h.cat] ?? 1); g.r += h.color.r * k; g.g += h.color.g * k; g.b += h.color.b * k; n += k; }
      if (n > 0 && dark > 0) g.multiplyScalar(0.06 * dark / n); else g.setRGB(0, 0, 0);
    }
    renderer.toneMappingExposure = post.exposure;
  }
  applyLook(T0);

  // ---- debug: sun + shadows only on white ------------------------------------------------------
  const view = P.view || null;
  const shadowDebugMat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });

  // ---- GPU timer -------------------------------------------------------------------------------
  const gl = renderer.getContext();
  const timerExt = gl.getExtension('EXT_disjoint_timer_query_webgl2');
  let qActive = null, qPending = null, gpuMs = 0, cpuMs = 0;
  function pollTimer() {
    if (!qPending) return;
    if (gl.getQueryParameter(qPending, gl.QUERY_RESULT_AVAILABLE)) {
      if (!gl.getParameter(timerExt.GPU_DISJOINT_EXT)) { const ms = gl.getQueryParameter(qPending, gl.QUERY_RESULT) / 1e6; gpuMs = gpuMs ? gpuMs * 0.9 + ms * 0.1 : ms; }
      gl.deleteQuery(qPending); qPending = null;
    }
  }

  // ---- shader programs are built off the frame -------------------------------------------------
  // A material the renderer has not drawn before needs a shader program (and its textures uploaded),
  // and that work happened inside the frame that first drew it: 80 to 430 ms for the first pistol in
  // the hand and the first bullet hole, measured with tools/perf.mjs. Both existed since loading; they
  // were only hidden. Prepare the initial scene during loading. After that, watch for objects
  // being attached so a new car or character can be prepared without walking the entire city.
  const wu = { on: !G.testMode && P.warm !== '0', registered: [], extras: null, watched: new WeakSet(), seen: new WeakSet(), fresh: [], waiting: [], hidden: [], built: 0, held: 0, primed: false, compileMs: 0, uploaded: 0, gscene: new THREE.Scene(), blank: new THREE.MeshBasicMaterial({ colorWrite: false, depthWrite: false, depthTest: false }) };
  // Compile one representative of each streaming shader during the loading
  // screen, without queuing the distant meshes for upload.
  const programs = [];
  const warmProxy = {
    traverse(fn) {
      for (const o of wu.fresh) fn(o);
      for (const o of programs) fn(o);
    },
    traverseVisible() {},
  };
  const drawable = (o) => (o.isMesh || o.isPoints || o.isLine || o.isSprite) && o.material;
  const progReady = (m) => { const p = renderer.properties.get(m).currentProgram; return !p || p.isReady(); };
  const matsReady = (o) => (Array.isArray(o.material) ? o.material.every(progReady) : progReady(o.material));
  function watchObject(o) {
    if (wu.watched.has(o)) return;
    wu.watched.add(o);
    o.addEventListener('childadded', watchChild);
    if (drawable(o)) wu.registered.push(o);
    for (const child of o.children) watchObject(child);
  }
  function watchChild(event) { watchObject(event.child); }
  function uploadCell(geometries) {
    const previous = renderer.getRenderTarget();
    try {
      for (const geometry of geometries) {
        const m = new THREE.Mesh(geometry, wu.blank);
        m.frustumCulled = false;
        wu.gscene.add(m);
      }
      if (!wu.gscene.children.length) return;
      wu.uploaded += wu.gscene.children.length;
      renderer.setRenderTarget(profRT);
      renderer.render(wu.gscene, profCam);
    } finally {
      wu.gscene.clear();
      renderer.setRenderTarget(previous);
    }
  }
  function warmScan() {
    const before = renderer.info.programs ? renderer.info.programs.length : 0;
    if (!wu.primed && (window.__frames < 3 || G.assets?.pending > 0)) return;
    if (wu.extras) { for (const v of wu.extras) G.vehicles.remove(v); wu.extras = null; }
    if (!wu.primed) { primeExtras(); watchObject(scene); wu.primed = true; }
    wu.fresh.length = 0;
    for (const o of wu.registered) {
      if (!wu.seen.has(o)) { wu.seen.add(o); wu.fresh.push(o); }
    }
    wu.registered.length = 0;
    if (wu.fresh.length) {
      const rt = renderer.getRenderTarget(); renderer.setRenderTarget(sceneRT);
      const t0 = performance.now();
      try {
        const materials = renderer.compile(warmProxy, camera, scene);
        programs.length = 0;
        // their textures too: a canvas drawn at load and first shown in play is otherwise uploaded in that frame
        for (const m of materials) {
          if (!m) continue;
          for (const k in m) { const t = m[k]; if (t && t.isTexture && !t.isRenderTargetTexture && t.image) renderer.initTexture(t); }
          if (m.uniforms) for (const k in m.uniforms) { const t = m.uniforms[k] && m.uniforms[k].value; if (t && t.isTexture && !t.isRenderTargetTexture && t.image && !t.isDepthTexture) renderer.initTexture(t); }
        }
        // ...and their geometry: vertex buffers are uploaded by the first draw that uses them, so every mesh
        // that is hidden right now is drawn once, colourless, into a 4x4 target by a camera that sees nothing
        // (a weapon model built at load used to be uploaded in the frame it was first held).
        const uploaded = new Set();
        for (const o of wu.fresh) {
          if (!o.isMesh || !o.geometry || !o.geometry.attributes || !o.geometry.attributes.position) continue;
          let shown = true; for (let q = o; q; q = q.parent) if (!q.visible) { shown = false; break; }
          if (shown && o.parent) continue;   // (a prewarm() mesh has no parent: draw it too)
          uploaded.add(o.geometry);
        }
        uploadCell(uploaded);
      } catch (e) { /* the frame itself will build them */ }
      wu.compileMs = Math.max(wu.compileMs, performance.now() - t0);
      renderer.setRenderTarget(rt);
      if ((renderer.info.programs ? renderer.info.programs.length : 0) > before) { wu.built += renderer.info.programs.length - before; for (const o of wu.fresh) if (!matsReady(o)) wu.waiting.push({ o, until: window.__frames + 90 }); }
    }
    api.warmed = !wu.extras;
    // anything still waiting for its program sits this frame out
    for (let i = wu.waiting.length - 1; i >= 0; i--) {
      const w = wu.waiting[i];
      if (window.__frames > w.until || matsReady(w.o)) { wu.waiting.splice(i, 1); continue; }
      if (w.o.visible && !w.o.userData.lodCell) { w.o.visible = false; wu.hidden.push(w.o); wu.held++; }
    }
  }
  // Things first drawn in the middle of play that the scene does not hold at load, prepared with the prime:
  //  - one of every vehicle type (police cruisers arrive with the first wanted level; each type is its own model and
  //    materials), spawned parked far off the map for the prime frame and removed the frame after;
  //  - the level's own car for the player built as separate meshes with its doors split, as getting in does (a parked
  //    car is one instanced copy until then: its own paint and carbon programs and the split door geometry were
  //    built in the frame the door first opened, 30 to 90 ms on Times Square);
  //  - anything a module hands to G.render.prewarm(object) (the crash scuff decal).
  function primeExtras() {
    const V = G.vehicles; if (!V || !V.spawn) return;
    wu.extras = [];
    const seen = new Set(V.list.map((v) => v.type));
    for (const t of V.types || []) { if (seen.has(t)) continue; try { const v = V.spawn(t, { x: 4000 + wu.extras.length * 12, z: 4000, heading: 0, parked: true }); if (v) wu.extras.push(v); } catch (e) { /* that type is not available */ } }
    const pc = G.level.anchors?.player_car;
    if (pc) {
      let best = null, bd = 1e9;
      for (const v of V.list) { if (!v.parked || v.isPolice) continue; const d = Math.hypot(v.pos.x - pc.x, v.pos.z - pc.z); if (d < bd) { bd = d; best = v; } }
      /* (past setDoor's 0.001 "open" threshold) */ if (best && bd < 6 && best.setDoor) { try { best.setDoor('L', 0.002); best.setDoor('L', 0); } catch (e) { /* keep it instanced */ } }
    }
  }
  function warmRestore() { for (let i = 0; i < wu.hidden.length; i++) wu.hidden[i].visible = true; wu.hidden.length = 0; }

  // ---- stage profiler (?prof=1, used by tools/perf.mjs --prof) ------------------------------------
  // Stops the GPU after each stage (gl.finish) so the time of a stage is the stage's own, and notes
  // what else happened in the frame: which shadow maps were redrawn and any shader program that was
  // built (with the material and object that needed it). Off, it costs nothing.
  const profOn = !!P.prof;
  const stage = { shadows: 0, mirror: 0, scene: 0, post: 0, tris: null, casc: '', spots: 0, newPrograms: null };
  const px8 = new Uint8Array(4), px16 = new Uint16Array(4);
  const profCam = new THREE.PerspectiveCamera(5, 1, 0.1, 1); profCam.position.set(0, -9000, 0); profCam.lookAt(0, -9500, 0); profCam.updateMatrixWorld();
  const profRT = new THREE.WebGLRenderTarget(4, 4, { type: THREE.HalfFloatType, depthBuffer: true });
  let knownPrograms = 0;
  function profPrograms() {
    const list = renderer.info.programs; if (!list || list.length === knownPrograms) return;
    const fresh = list.slice(knownPrograms).map((p) => ({ id: p.id, type: p.name, users: [] })); knownPrograms = list.length;
    scene.traverse((o) => {
      const ms = o.material ? (Array.isArray(o.material) ? o.material : [o.material]) : [];
      for (const m of ms) { const cp = renderer.properties.get(m).currentProgram; const f = cp && fresh.find((x) => x.id === cp.id); if (f && f.users.length < 3) f.users.push((o.name || o.parent?.name || o.type) + ':' + (m.name || m.type) + (o.isSkinnedMesh ? ':skinned' : '') + (o.isInstancedMesh ? ':instanced' : '')); }
    });
    stage.newPrograms = (stage.newPrograms || []).concat(fresh);
  }
  // (gl.finish does not wait in Chrome; reading a pixel back does)
  const profSync = (target) => { if (target) renderer.readRenderTargetPixels(target, 0, 0, 1, 1, px16); else { renderer.setRenderTarget(null); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px8); } };
  const profMark = (key, t0, target) => { profSync(target); const t = performance.now(); stage[key] = +(t - t0).toFixed(2); stage.tris[key] = renderer.info.render.triangles; stage.tris[key + 'Calls'] = renderer.info.render.calls; return t; };

  // ---- moving casters and the slow cascades --------------------------------------------------------
  // The sun's shadow is the darker of every cascade that covers a point (shadows.js): the tight ones, redrawn every
  // frame, and the wide ones, redrawn every 4th and 8th frame, which also hold every caster. A car driving under
  // the chase camera was therefore drawn three times: where it is, where it was up to 4 frames ago and up to 8 frames
  // ago, and its shadow grew a dark tail behind it that jumped forward each time a wide cascade was redrawn (the
  // flicker at midday, when the shadow is short and the tail is most of it). So moving casters that sit well inside
  // the tight cascades (vehicles that are not parked, every character) are left out of the wide ones: while a frame
  // that redraws a wide map is drawn, their meshes move from layer 0 to a layer the wide shadow cameras do not look
  // at, and the picture, the mirror and the tight cascades do. (A render of its own for the wide maps, with the
  // movers' castShadow off, cost 9 to 10 ms of GPU on each of those frames.) ?movershadow=0 for the old behaviour.
  const MOVER_LAYER = 7, MOVER_UNMIRRORED_LAYER = 8;   // (the second for meshes the mirror did not draw before)
  const MOVER_BITS = 1 << MOVER_LAYER | 1 << MOVER_UNMIRRORED_LAYER;
  camera.layers.mask |= MOVER_BITS; planar.camera.layers.enable(MOVER_LAYER);
  const movers = [], moved = [], masks = [], _mp = new THREE.Vector3();
  function keepMoversOutOfWideShadows() {
    const C = cascades, L = C.lights; if (!C.tightN) return;
    let wideDue = false; for (let i = C.tightN; i < L.length; i++) if (L[i].shadow.needsUpdate) wideDue = true;
    if (!wideDue) return;
    const wide = camera.layers.mask & ~MOVER_BITS;
    for (let i = C.tightN; i < L.length; i++) L[i].shadow.camera.layers.mask = wide;
    movers.length = 0;
    const vl = G.vehicles?.list, cl = G.characters?.list;
    if (vl) for (const v of vl) if (!v.parked && v.group && v.group.visible) movers.push(v.group);
    if (cl) for (const c of cl) if (c.group && c.group.visible) movers.push(c.group);
    for (const g of movers) {
      if (g.userData.runoffPass && g.userData.runoffPass.shadow === false) continue;
      if (!C.inTight(g.getWorldPosition(_mp), 3.5)) continue;
      g.traverse((o) => {
        const m = o.layers.mask;
        if (!o.isMesh || !o.castShadow || !(m & wide)) return;
        moved.push(o); masks.push(m);
        o.layers.mask = (m & 1 << DETAIL_LAYER) | 1 << (m & 1 ? MOVER_LAYER : MOVER_UNMIRRORED_LAYER);
      });
    }
  }
  function restoreMovers() {
    for (let i = 0; i < moved.length; i++) moved[i].layers.mask = masks[i];
    moved.length = masks.length = 0;
  }

  // The transforms of what is shown. Two thirds of the graph is hidden at any time (parked cars drawn by their
  // instanced batch, cells out of range) and the stock update walks all of it. A hidden branch is marked instead, so
  // that it is worked out in full on the frame it comes back.
  const stockUpdate = THREE.Object3D.prototype.updateMatrixWorld;
  function updateShown(o, force) {
    if (o.updateMatrixWorld !== stockUpdate) { o.updateMatrixWorld(force); return; }   // (skinned meshes, cameras: more to do)
    if (o.matrixAutoUpdate) o.updateMatrix();
    if (o.matrixWorldNeedsUpdate || force) {
      if (o.matrixWorldAutoUpdate) { if (o.parent) o.matrixWorld.multiplyMatrices(o.parent.matrixWorld, o.matrix); else o.matrixWorld.copy(o.matrix); }
      o.matrixWorldNeedsUpdate = false; force = true;
    }
    const list = o.children;
    for (let i = 0; i < list.length; i++) { const c = list[i]; if (c.visible) updateShown(c, force); else if (force) c.matrixWorldNeedsUpdate = true; }
  }

  let W = 4, H = 4, Wi = 4, Hi = 4, benchMs = 0;
  // ?upscale=0|1 switches the temporal upscaler (G.render.upscale, G.render.setUpscale(on)); ?upratio=<0.5..0.95> sets its internal scale
  const upFixed = Number(P.upratio) >= 0.5 && Number(P.upratio) <= 0.95 ? Number(P.upratio) : 0;
  let upRatio = upFixed || 0.7;   // (the frame-rate governor in main.js moves it: resize's last argument)
  // The mirror is a second drawing of the street and the road shows it blurred. In play it is redrawn every other
  // frame: the road looks it up through the matrix it was drawn with, so a still street stays exactly in place in
  // between. On the odd frames, because the wide shadow cascades fall on even ones (shadows.js PHASE).
  const mirrorEvery = Math.max(1, num('mirrorevery', G.testMode || q.name === 'ultra' ? 1 : 2) | 0);
  let upOn = P.upscale !== undefined ? P.upscale !== '0' : q.name !== 'ultra' && UPSCALE_DEFAULT, lastSize = [4, 4, 1];
  // Textures are picked for the size they are drawn at, which under the upscaler is smaller than the size they
  // are shown at: they would come out half a mip level soft. The world materials scale their own gradients
  // (mipScale, a uniform they share); stock colour and emissive maps get a fixed bias, set when the page loads.
  const mipScale = { value: 1 };
  // The bias follows the upscaler at run time (G.render.setUpscale from the pause menu): it is a uniform the stock
  // shaders read, shared by reference by every stock material (three copies a plain-object uniform value by
  // reference when it clones a material's uniforms, and uploads a vec2 from any object with x and y), so one
  // write reaches them all without a recompile. Set in resize(): log2(upRatio) while upscaling, else 0.
  const mipBias = { x: 0, y: 0 };
  if ((window.devicePixelRatio || 1) >= 1.5) {
    const C = THREE.ShaderChunk, decl = '\n#ifndef RUNOFF_MIPB\n#define RUNOFF_MIPB\nuniform vec2 runoffMipBias;\n#endif\n';
    C.map_fragment = C.map_fragment.replace('texture2D( map, vMapUv )', 'texture2D( map, vMapUv, runoffMipBias.x )');
    C.emissivemap_fragment = C.emissivemap_fragment.replace('texture2D( emissiveMap, vEmissiveMapUv )', 'texture2D( emissiveMap, vEmissiveMapUv, runoffMipBias.x )');
    C.map_pars_fragment = decl + C.map_pars_fragment; C.emissivemap_pars_fragment = decl + C.emissivemap_pars_fragment;
    for (const k in THREE.ShaderLib) { const L = THREE.ShaderLib[k]; if (L.uniforms && /map_fragment|emissivemap_fragment/.test(L.fragmentShader)) L.uniforms.runoffMipBias = { value: mipBias }; }
  }
  let inCar = false, mirrorDue = true;
  let mirrorBase = [8, 8];
  const mirrorSize = () => { const md = api.upscaling && inCar ? Math.min(1, num('mirrordrive', 0.7)) : 1; planar.setSize(mirrorBase[0] * md, mirrorBase[1] * md); mirrorDue = true; };
  G.events?.on?.('enter_vehicle', () => { inCar = true; mirrorSize(); });
  G.events?.on?.('exit_vehicle', () => { inCar = false; mirrorSize(); });
  const jsign = P.jsign === '-1' ? -1 : 1;
  const _cc = new THREE.Color();
  const halton = (i, b) => { let f = 1, r = 0; while (i > 0) { f /= b; r += f * (i % b); i = Math.floor(i / b); } return r; };
  const api = {
    kind: 'full', renderer, casterLayer: DETAIL_LAYER, sun: cascades.sun, sunDir, sky, cascades, post,
    planar: planarOn ? planar : null,
    addLight: lights.addLight, lights: lights.lights,
    lightState: lights.state,          // .cat: the category given to lights registered from now on
    fogUniforms: fogU.uniforms,        // for custom shaders that include the fog chunks
    // Switch the time of day (called by G.tod.set). Loads the sky image the first time it is used.
    async setTod(p, name) { await applySky(p, name); applyLook(p); },
    // The running clock: startClock(presets) once, then setHour(mixed preset, look) when the look changes and
    // setSun(sun, look, cut) every frame. skyAzimuth: where the sun of the sky is, up or not.
    startClock, setHour, setSun,
    get skyAzimuth() { return clock ? clock.azimuth : Math.atan2(sunDir.z, sunDir.x); },
    bounce,
    // Read the other presets' sky images ahead of time, so the first switch does not wait on a download.
    preloadSkies() { for (const n of tod.order) sky.load(tod.presets[n].sky.hdr).catch(() => {}); },
    resize(width, height, pixelRatio = 1, ratio = upRatio) {
      if (!upFixed) upRatio = ratio;
      renderer.setPixelRatio(pixelRatio);
      renderer.setSize(width, height, false);
      W = Math.max(4, Math.floor(width * pixelRatio)); H = Math.max(4, Math.floor(height * pixelRatio));
      // Temporal upscaling (dense displays only, ?upscale=0 for the native path, ?upscale=<ratio> to tune):
      // the scene, its mirror and the screen-space passes are drawn at `upRatio` of the output's pixel
      // ratio, shifted by a different fraction of a pixel every frame, and post.js gathers those frames
      // into a full-resolution history, so a frame shades only upRatio squared of the output's pixels.
      const up = upOn && pixelRatio >= ((window.devicePixelRatio || 1) >= 1.5 ? 1 : 1.5), ipr = up ? pixelRatio * upRatio : pixelRatio;
      api.upscaling = up; api.upscale = upOn; mipScale.value = up ? upRatio : 1; mipBias.x = up ? Math.log2(upRatio) : 0; lastSize = [width, height, pixelRatio];
      Wi = up ? Math.max(4, Math.floor(width * ipr)) : W; Hi = up ? Math.max(4, Math.floor(height * ipr)) : H;
      // Four samples a pixel at 1x; two once the picture is rendered at 1.75x or more, where a pixel is a
      // third of the size and SMAA still follows (measured at 3456x2234: 1.0 ms a frame), and two under the
      // upscaler, whose own gathering of shifted frames is the better anti-aliasing. ?msaahi=4 keeps four.
      // (under the upscaler: none. Its gathering of shifted frames is the anti-aliasing, and multisampling
      // the smaller picture still cost 2.2 ms of a 17 ms frame at 3456x2234. ?msaaup=2 brings two back.)
      const samples = up ? Math.min(msaaBase, num('msaaup', 0)) : pixelRatio >= 1.7 ? Math.min(msaaBase, num('msaahi', 2)) : msaaBase;
      if (sceneRT.samples !== samples) { sceneRT.samples = samples; sceneRT.dispose(); }
      sceneRT.setSize(Wi, Hi); fxRT.setSize(Wi, Hi); velocity?.setSize(Wi, Hi);
      mirrorDue = true;   // (its target may be new and empty)
      // The wet-road mirror is a second render of the whole scene, and the road only ever shows it
      // blurred by the water film, so it does not follow the picture past 1x.
      const mpr = Math.min(ipr, num('mirrorres', q.name === 'ultra' ? 1.5 : 1.0)) * (q.planar || 0.5);   // (was 1.25: with few lights and little geometry left in it, pixels are what the mirror costs)
      // At the wheel on a dense display the mirror is drawn at 0.7 of that: driving is where the frame rate at
      // 3456x2234 fell short (the chase camera sees the most geometry, and the mirror draws it a second time), and
      // at road speed the reflections are streaks under the car. Interleaved runs with the whole mirror at 0.6:
      // +3 to +4 fps while driving, on a loaded machine. ?mirrordrive=1 keeps the full mirror in the car.
      mirrorBase = [width * mpr, height * mpr]; mirrorSize();
      post.setSize(W, H, pixelRatio, Wi, Hi);
      camera.aspect = width / height; camera.updateProjectionMatrix();
    },
    // Leave an object (and everything under it) out of the wet-road mirror and/or the shadow maps, e.g.
    // pedestrians far from the camera:   G.render.setPassMask(ped.group, { mirror: false, shadow: false })
    // `mirror: false` skips it in the mirror pass; `shadow: false` stops it casting into any shadow map
    // (sun cascades and lamp shadows) while leaving its own castShadow wishes remembered. Call it again
    // with `true` to bring it back; omitted keys are left as they were. It is cheap to call with values
    // that have not changed, so a distance check every frame is fine. The picture pass is never affected.
    setPassMask(object, { mirror, shadow } = {}) {
      if (!object) return;
      const m = object.userData.runoffPass || (object.userData.runoffPass = { mirror: true, shadow: true });
      if (mirror !== undefined && !!mirror !== m.mirror) { m.mirror = !!mirror; if (m.mirror) planar.masked.delete(object); else planar.masked.add(object); }
      if (shadow !== undefined && !!shadow !== m.shadow) {
        m.shadow = !!shadow;
        object.traverse((o) => {
          if (!o.isMesh) return;
          if (!m.shadow) { if (o.castShadow) { o.userData.runoffCast = true; o.castShadow = false; } }
          else if (o.userData.runoffCast) { o.castShadow = true; o.userData.runoffCast = false; }
        });
      }
    },
    // The temporal upscaler: on a dense display (pixel ratio 1.5 or more) the scene is drawn at upRatio of the
    // output resolution and rebuilt to full resolution from several frames (post.js). `upscale` is the wish,
    // `upscaling` whether it is in effect at the current pixel ratio. The HUD is DOM and always native.
    upscale: upOn, upscaling: false, mipScale,
    // false until the load-time prime has run (main.js waits for it before reporting ready); true when there is none
    warmed: !(!G.testMode && P.warm !== '0'),
    // a mesh (not in the scene) whose programs and buffers should be prepared at load with everything else
    uploadCell,
    prepareProgram(object, material) {
      if (wu.on) programs.push(Object.assign(Object.create(object), { material }));
    },
    prewarm(object) { if (object && wu.on) { object.frustumCulled = false; wu.registered.push(object); } },
    async finishWarmup() {
      // Wait once, behind the loading screen, for the submitted uploads and first draws to finish.
      // Compiling a material creates the program, but Three discovers its attributes and
      // uniforms on the first draw. Resolve every prepared program before a new street reveals it.
      const programs = [...renderer.info.programs];
      while (!gl.isContextLost() && programs.some(program => !program.isReady())) {
        await new Promise(requestAnimationFrame);
      }
      if (gl.isContextLost()) return;
      for (const program of programs) program.getUniforms();
      const sync = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
      if (!sync) return;
      gl.flush();
      try {
        while (gl.clientWaitSync(sync, 0, 0) === gl.TIMEOUT_EXPIRED) {
          await new Promise(requestAnimationFrame);
        }
      } finally { gl.deleteSync(sync); }
    },
    setUpscale(on) { upOn = !!on; api.resize(lastSize[0], lastSize[1], lastSize[2]); return upOn; },
    setExposure(v) { post.exposure = v; renderer.toneMappingExposure = v; },
    // 0..1: drain the colour out of the picture toward a monochrome tinted `tint` ([r, g, b]) and close the edges in
    setWasted(active, amber, glare) { post.uniforms.comp.uWasted.value.set(active, amber, glare); },
    setDrain(v, tint) { const u = post.uniforms.comp; u.uDrain.value = Math.max(0, Math.min(1, v)); if (tint) u.uDrainTint.value.set(tint[0], tint[1], tint[2]); },
    setFog(density, colorHex) { scene.fog.density = density; if (colorHex !== undefined) scene.fog.color.set(colorHex); },
    frame() {
      const t0 = performance.now();
      renderer.info.reset();
      if (timerExt) {
        pollTimer();
        // The game clock and resolution use frame intervals. Sample GPU diagnostics once per
        // second in play and every frame only when profiling.
        if (!qPending && (profOn || P.bench || G.time.frame % 60 === 0)) {
          qActive = gl.createQuery(); gl.beginQuery(timerExt.TIME_ELAPSED_EXT, qActive);
        }
      }

      camera.updateMatrixWorld();
      if (wu.on) warmScan();
      sky.dome.position.copy(camera.position);
      cascades.update(camera, G.time.frame);
      lights.update(camera);
      bounce?.update(camera, cascades.lights[0], sunDir);
      // one pass over the scene graph's transforms a frame, not one per render of it (mirror, then picture);
      // after everything above has put its lights and the sky dome where they belong
      const autoMW = scene.matrixWorldAutoUpdate;
      if (autoMW) {
        // (all of it now and then, around the frames on which shadows.js and planar.js measure every mesh)
        const f = G.time.frame % 30;
        if (G.testMode || G.time.frame < 30 || f === 0 || f === 29) scene.updateMatrixWorld(); else updateShown(scene, false);
        scene.matrixWorldAutoUpdate = false;
      }
      renderer.shadowMap.needsUpdate = !api.noShadowRedraw;   // (noShadowRedraw: a measuring aid, see tools/perf.mjs)
      if (!api.noShadowRedraw && P.movershadow !== '0') keepMoversOutOfWideShadows();
      let tp = 0;
      if (profOn) {
        stage.casc = cascades.lights.map((l) => (l.shadow.needsUpdate ? 1 : 0)).join(''); stage.spots = lights.spotPool.filter((l) => l.castShadow && l.shadow.needsUpdate).length;
        stage.newPrograms = null; stage.tris = {}; profSync(sceneRT); tp = performance.now();
        // the shadow maps on their own (they are otherwise drawn inside the first scene render of the frame):
        // a render from a camera that sees nothing still redraws every shadow map that is due
        profCam.layers.mask = (planar.enabled ? planar.camera : camera).layers.mask;
        renderer.setRenderTarget(profRT); renderer.render(scene, profCam);
        tp = profMark('shadows', tp, profRT);
      }

      let prevEnv, prevOverride;
      if (view === 'shadow') {
        prevEnv = scene.environmentIntensity; prevOverride = scene.overrideMaterial;
        scene.environmentIntensity = 0.12; scene.overrideMaterial = shadowDebugMat; sky.dome.visible = false;
        for (const l of lights.pointPool) l.intensity = 0; for (const l of lights.spotPool) l.intensity = 0;
      }
      // the sub-pixel shift of this frame's picture (upscaling only): a 16-step sequence that covers a pixel evenly
      const pm = camera.projectionMatrix.elements, pm8 = pm[8], pm9 = pm[9];
      if (api.upscaling && view !== 'shadow') {
        const k = (G.time.frame % 16) + 1, jx = halton(k, 2) - 0.5, jy = halton(k, 3) - 0.5;
        pm[8] -= jsign * 2 * jx / Wi; pm[9] -= jsign * 2 * jy / Hi; post.jitter.set(jx, jy);
      } else post.jitter.set(0, 0);
      if (view !== 'shadow' && planar.enabled && (mirrorEvery === 1 || mirrorDue || G.time.frame % mirrorEvery === 1)) {
        // The wide shadow maps wait for the picture's own render: the mirror hides kerbs and street furniture while
        // it draws, and a map drawn then would be without their shadows until it was next redrawn.
        const wide = cascades.lights.slice(cascades.tightN).filter((l) => l.shadow.needsUpdate);
        for (const l of wide) l.shadow.needsUpdate = false;
        planar.render(scene, camera); mirrorDue = false;
        for (const l of wide) l.shadow.needsUpdate = true;
        if (wide.length) renderer.shadowMap.needsUpdate = !api.noShadowRedraw;
      }
      if (profOn) tp = profMark('mirror', tp, planar.target);

      if (G.time.frame % 30 === 12 || !transient.roots.length && G.time.frame % 5 === 0) findTransient();
      const split = (api.upscaling || P.taa !== '0') && !view && transient.roots.length > 0 && P.fxsplit !== '0';
      if (split) camera.layers.disable(TRANSIENT_LAYER);
      renderer.setRenderTarget(sceneRT);
      renderer.clear();
      renderer.render(scene, camera);
      restoreMovers();
      if (view === 'shadow') { scene.environmentIntensity = prevEnv; scene.overrideMaterial = prevOverride; sky.dome.visible = true; }
      // (only the temporal filters read it)
      if (velocity && !view && (api.upscaling || P.taa !== '0')) velocity.render(camera, sceneRT.depthTexture, pm8, pm9);
      pm[8] = pm8; pm[9] = pm9;
      transient.drawn = false;
      effectScene.children.length = 0;
      if (split) for (const effect of transient.roots) {
        let parent = effect;
        while (parent && parent !== scene && parent.visible) parent = parent.parent;
        if (parent === scene) effectScene.children.push(effect);
      }
      const accents = view ? null : G.fx?.accents;
      if (effectScene.children.length || accents?.stats.active) {
        // The effects already have world matrices. This draw list borrows the live objects without
        // reparenting them or visiting every building again. Their shaders use their own lighting.
        // the effects alone, unshifted (they are laid over the output, not gathered), over the scene's depth
        const mask = camera.layers.mask, ac = renderer.autoClear, ca = renderer.getClearAlpha();
        renderer.getClearColor(_cc);
        camera.layers.mask = 1 << TRANSIENT_LAYER; renderer.autoClear = false;
        renderer.setRenderTarget(fxRT); renderer.setClearColor(0x000000, 0); renderer.clear(true, true, false);
        depthCopy.material.uniforms.tDepth.value = sceneRT.depthTexture; renderer.render(depthCopy, depthCopyCam);
        // (fx/shared.js keeps streaks at least 0.7 of an output pixel wide, which at the drawing size is half a
        // pixel and rasterises as dashes: for this pass the floor is 0.7 of a drawing pixel, as natively; coverage fades to match)
        const pxU = transient.pixel, px0 = pxU ? pxU.value : 0;
        if (pxU) pxU.value = px0 * Math.max(H / Hi, 1 / 0.7);   // (at least one output pixel on either path: the two now match)
        const c0 = renderer.info.render.calls;
        renderer.render(effectScene, camera);
        if (pxU) pxU.value = px0;
        transient.drawn = renderer.info.render.calls > c0;
        if (accents?.draw(camera)) transient.drawn = true;
        camera.layers.mask = mask; renderer.autoClear = ac; renderer.setClearColor(_cc, ca);
      }
      if (split) camera.layers.enable(TRANSIENT_LAYER);
      if (profOn) tp = profMark('scene', tp, sceneRT);

      if (wu.on) warmRestore();
      scene.matrixWorldAutoUpdate = autoMW;

      post.render(sceneRT, camera, scene, view, planar, transient.drawn ? fxRT.texture : null);
      renderer.setRenderTarget(null);
      if (profOn) { profMark('post', tp, null); profPrograms(); }

      if (qActive) { gl.endQuery(timerExt.TIME_ELAPSED_EXT); qPending = qActive; qActive = null; }
      const ms = performance.now() - t0; cpuMs = cpuMs ? cpuMs * 0.9 + ms * 0.1 : ms;
    },
    // Honest frame cost for tuning: renders n frames back to back, then reads one pixel back so the
    // GPU has to finish, and returns milliseconds per frame (CPU + GPU). Use from the harness:
    //   node tools/shot.mjs --eval "window.__G.render.bench(40)" ...   (the result shows up in stats().benchMs)
    bench(n = 40) {
      const px = new Uint8Array(4);
      api.frame(0); gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      const t0 = performance.now();
      for (let i = 0; i < n; i++) { G.time.frame++; api.frame(1 / 60); }
      gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
      benchMs = +((performance.now() - t0) / n).toFixed(2);
      return benchMs;
    },
    lastStages() { return profOn ? { ...stage } : null; },
    stats() {
      const i = renderer.info;
      return {
        ...(benchMs ? { benchMs } : {}),
        calls: i.render.calls, tris: i.render.triangles, geometries: i.memory.geometries, textures: i.memory.textures, programs: i.programs?.length || 0,
        gpuMs: +gpuMs.toFixed(2), cpuMs: +cpuMs.toFixed(2), movers: velocity?.draws || 0, lights: lights.lights.length, halos: lights.halo.count(),
        warmup: [wu.built, wu.held, +wu.compileMs.toFixed(1), wu.uploaded], pool: [lights.pointPool.length, lights.spotPool.length], cascades: cascades.lights.length, size: [W, H], internal: [Wi, Hi],
        ...(P.lightdebug ? { lightDebug: lights.debug() } : {}),
        fogWarm: warm.toArray().map((v) => +v.toFixed(3)), fogCool: cool.toArray().map((v) => +v.toFixed(3)),
      };
    },
  };
  return api;
}
