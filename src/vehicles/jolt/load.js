// Lazy browser loader for the prebuilt single-threaded JoltPhysics.js WebAssembly bundle.
// Imported dynamically by vehicles/index.js only when Jolt is requested, so legacy mode never loads it.
import initJolt from 'jolt-physics/wasm';
import wasmUrl from 'jolt-physics/jolt-physics.wasm.wasm?url';

let cached = null;

export function loadJolt() {
  if (!cached) {
    const url = new URL(wasmUrl, window.location.href).href;
    cached = initJolt({ locateFile: () => url }).catch((err) => {
      cached = null;
      throw err;
    });
  }
  return cached;
}
