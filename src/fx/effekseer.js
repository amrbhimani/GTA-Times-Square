// Short-lived impact accents. All gameplay and the main particle pool keep
// running during the optional runtime download, and if WebGL setup fails.
const base = (import.meta.env?.BASE_URL ?? '/') + 'vendor/effekseer/';
let runtime;
function loadRuntime() {
  return runtime ??= new Promise((resolve, reject) => {
    const script = document.createElement('script');
    const timeout = setTimeout(() => reject(Error('Effekseer runtime timed out')), 15000);
    const finish = fn => value => { clearTimeout(timeout); fn(value); };
    script.src = base + 'effekseer.js';
    script.onerror = () => finish(reject)(Error('Effekseer script unavailable'));
    script.onload = () => {
      const lib = window.effekseer;
      if (!lib) return finish(reject)(Error('Missing Effekseer runtime'));
      try { lib.initRuntime(base + 'effekseer.wasm', finish(() => resolve(lib)), finish(reject)); }
      catch (err) { finish(reject)(err); }
    };
    document.head.appendChild(script);
  });
}

export function makeAccents(G, limit, load = loadRuntime) {
  const renderer = G.render.renderer;
  const stats = { state:'loading', active:0, played:0, draws:0, limit };
  let lib, ctx, effect, loadingEffect = false;
  const handles = [];
  function release() {
    // An outstanding texture callback still needs its native context.
    if (!ctx || loadingEffect) return;
    if (handles.length) ctx.stopAll();
    if (effect?.isLoaded) ctx.releaseEffect(effect);
    lib.releaseContext(ctx);
    handles.length = stats.active = 0;
    ctx = effect = null;
  }
  function fail(err) {
    if (stats.state === 'disposed' || stats.state === 'fallback') return;
    stats.state = 'fallback';
    stats.error = String(err || 'Effekseer failed to load');
    console.warn('[fx] Using pooled particles alone', stats.error);
    release();
  }
  const ready = load().then(api => {
    if (stats.state !== 'loading') return;
    lib = api;
    ctx = lib.createContext();
    try { ctx.init(renderer.getContext(), { instanceMaxCount:512, squareMaxCount:1024 }); }
    finally { renderer.resetState(); }
    loadingEffect = true;
    return new Promise((resolve,reject) => {
      effect = ctx.loadEffect(base + 'Blow1.efkefc', 1, resolve, reject);
    }).finally(() => {
      loadingEffect = false;
      if (stats.state === 'disposed') release();
    });
  }).then(() => {
    if (stats.state === 'loading') stats.state = 'ready';
  }).catch(fail);
  function burst(x,y,z,scale,seed) {
    if (stats.state !== 'ready' || handles.length >= limit) return;
    try {
      const h = ctx.play(effect,x,y,z);
      if (!h) return;
      h.setRandomSeed(seed);
      // Flatten the radial pulse into a short pressure front.
      h.setScale(scale,scale*.09,scale);
      h.setAllColor(255,210,144,95);
      h.setSpeed(2.1);
      handles.push(h);
      stats.active = handles.length;
      stats.played++;
    } catch (err) { fail(err); }
  }
  function update(dt) {
    if (!handles.length || !(dt>0)) return;
    try {
      ctx.update(60*dt);
      for (let i=handles.length-1;i>=0;i--) if (!handles[i].exists) handles.splice(i,1);
      stats.active = handles.length;
    } catch (err) { fail(err); }
  }
  // The renderer has already copied scene depth to its transient target.
  // Draw once, outside reflections, shadows and temporal history.
  function draw(camera) {
    if (!handles.length) return false;
    try {
      ctx.setProjectionMatrix(camera.projectionMatrix.elements);
      ctx.setCameraMatrix(camera.matrixWorldInverse.elements);
      ctx.draw();
      stats.draws++;
      return true;
    } catch (err) { fail(err); return false; }
    finally { renderer.resetState(); }
  }
  function dispose() {
    stats.state = 'disposed';
    release();
  }
  return { ready, stats, burst, update, draw, dispose };
}
