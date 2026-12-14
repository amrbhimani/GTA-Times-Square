// Street reflection probe for car paint and glass.
//
// The scene's environment map is only the dusk sky, so a wet car had nothing to mirror: no shop
// windows, no signs, no lamps. This keeps ONE small cube map of the real scene, taken at the car
// that matters most to the camera (the one being driven or looked at), filtered once into a
// PMREM and shared by every vehicle material. Refreshes are spread over several frames,
// triggered by travel, changes of hour, and a slower cycle for signs around a parked car.
//
// The capture renders the scene directly (no post chain), with the wet-road mirror uniforms
// switched off for its duration exactly as the planar pass does, and with the focus car hidden.
import * as THREE from 'three';

export function createProbe(G, mats, list) {
  const R = G.render, renderer = G.renderer;
  const api = { texture: null, captures: 0, faces: 0, update() {}, bench: () => 0 };
  if (!renderer || !R || R.kind !== 'full' || G.params.vehprobe === '0') return api;
  const SIZE = Number(G.params.vehprobe) > 1 ? Number(G.params.vehprobe) : 256;
  const rt = new THREE.WebGLCubeRenderTarget(SIZE, { type: THREE.HalfFloatType, generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter });
  rt.texture.name = 'vehicle_probe';
  const cube = new THREE.CubeCamera(1.25, 900, rt);
  cube.coordinateSystem = renderer.coordinateSystem; cube.updateCoordinateSystem();
  const pm = new THREE.PMREMGenerator(renderer);
  let pmrt = null;
  const black = new THREE.DataTexture(new Uint8Array([0, 0, 0, 255]), 1, 1); black.needsUpdate = true;
  const capPos = new THREE.Vector3(0, -999, 0), fp = new THREE.Vector3();
  let has = false, firstFrame = 0, second = false, face = -1, focus = null, hidden = null, spotGroups = null;

  function renderFaces(a, b) {
    const pu = R.planar?.uniforms;
    const prevRT = renderer.getRenderTarget(), prevFace = renderer.getActiveCubeFace(), prevMip = renderer.getActiveMipmapLevel();
    let pT, pOn; if (pu) { pT = pu.tPlanar.value; pOn = pu.uPlanarOn.value; pu.tPlanar.value = black; pu.uPlanarOn.value = 0; }
    const hid = hidden && hidden.built && hidden.group.visible ? hidden.group : null; if (hid) hid.visible = false;
    // The focus car's own tail-lamp glow on the road must not be in its probe: seen from the car's
    // centre that red patch fills the whole lower rear of the cube, and comes back as a red sheen on
    // the doors and wheels. Switch that one pooled light off for the capture.
    const th = hidden && hidden.handles ? hidden.handles.tail : null; let tl = null, ti = 0;
    if (th && th.on) {
      if (!spotGroups) { spotGroups = []; for (const c of G.scene.children) if (c.children && c.children.some((l) => l.isSpotLight)) spotGroups.push(c); }
      for (const g of spotGroups) { for (const l of g.children) if (l.isSpotLight && l.intensity > 0 && l.color.r > l.color.b * 3 && l.position.distanceToSquared(th.pos) < 0.05) { tl = l; ti = l.intensity; l.intensity = 0; break; } if (tl) break; }
    }
    cube.position.copy(capPos); cube.updateMatrixWorld(true);
    // Every face in this capture sees the same transforms.
    const autoUpdate = G.scene.matrixWorldAutoUpdate;
    if (autoUpdate) { G.scene.updateMatrixWorld(); G.scene.matrixWorldAutoUpdate = false; }
    for (let f = a; f < b; f++) { renderer.setRenderTarget(rt, f, 0); renderer.clear(); renderer.render(G.scene, cube.children[f]); api.faces++; }
    G.scene.matrixWorldAutoUpdate = autoUpdate;
    if (tl) tl.intensity = ti;
    if (hid) hid.visible = true;
    if (pu) { pu.tPlanar.value = pT; pu.uPlanarOn.value = pOn; }
    renderer.setRenderTarget(prevRT, prevFace, prevMip);
  }
  function filter() {
    const prevRT = renderer.getRenderTarget();
    pmrt = pm.fromCubemap(rt.texture, pmrt);
    renderer.setRenderTarget(prevRT);
    if (api.texture !== pmrt.texture) { api.texture = pmrt.texture; mats.setEnv(api.texture); }
    api.captures++;
  }
  function begin(v, all) {
    lastCapture = G.time.t; capPos.copy(fp); hidden = v;
    if (all) { renderFaces(0, 6); filter(); face = -1; } else face = 0;
  }

  // Keep a stationary car current as the adverts and hour change. Invalidate
  // incomplete cubes on a cut so a single cube never contains two times of day.
  let lastCapture = 0, hour = null;
  api.update = (cam) => {
    if (hour !== G.tod?.name) {
      hour = G.tod?.name;
      face = -1;
      lastCapture = -Infinity;
    }
    const frame = G.time.frame;
    // the vehicle that matters: nearest to the camera, driven cars preferred, with hysteresis
    let best = null, bs = 1e9;
    for (let i = 0; i < list.length; i++) {
      const v = list[i], d = cam.position.distanceTo(v.pos) + (v.built ? 0 : 8) - (v === focus ? 2.5 : 0);
      if (d < bs) { bs = d; best = v; }
    }
    if (!best || frame < 3) return;
    if (face >= 0) { // a refresh is in flight: one face every third frame, then filter on a frame of its own
      if (frame % 3 === 0) { if (face === 6) { filter(); face = -1; } else { renderFaces(face, face + 1); face++; } }
      return;
    }
    focus = best;
    fp.set(best.pos.x, best.pos.y + (best.built ? 0.95 : 1.55), best.pos.z);
    const sp = Math.abs(best.speed || 0);
    if (best.built && sp > 1) fp.addScaledVector(best.vel, 0.3);
    const moved = fp.distanceTo(capPos);
    if (!has) { begin(best, true); has = true; firstFrame = frame; return; }
    // Keep the last complete reflection while collecting the next six faces, even after a camera cut.
    // Drawing six extra city views on a single driving frame made the car hitch at high speed.
    if (!second && frame - firstFrame >= 16) { second = true; begin(best, false); return; } // once more when the world's textures have arrived
    if (moved > (sp > 3 ? 10 : 1.5) || G.time.t - lastCapture > 7) begin(best, false);
  };
  // cost of one full refresh (six faces + filter), GPU included, in ms
  api.bench = (n = 5) => {
    if (!has) return 0;
    const gl = renderer.getContext(), px = new Uint8Array(4);
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    const t0 = performance.now();
    for (let i = 0; i < n; i++) { renderFaces(0, 6); filter(); }
    gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, px);
    return +((performance.now() - t0) / n).toFixed(2);
  };
  return api;
}
