// Static world geometry casts sun shadows only while there is a sun to speak of.
// In a night preset the directional light is a faint fill (src/data/tod.js: sun.intensity well under 1):
// its shadows cannot be seen, but drawing a whole city into four shadow cascades costs as much as drawing
// it for the picture. followSun(G, group) switches castShadow off on the group's meshes for such presets
// and back on for the others. People and cars are not touched: they keep their shadows under the lamps.
export function followSun(G, group) {
  if (!G.tod || !group) return;
  const meshes = [];
  group.traverse((o) => { if (o.isMesh && o.castShadow) meshes.push(o); });
  if (!meshes.length) return;
  let was = null;
  G.tod.on((p) => { const on = (p.sun?.intensity ?? 1) >= 1; if (on === was) return; was = on; for (const m of meshes) m.castShadow = on; }, 'sun shadows');
}

// Keep a mesh out of the wet-road mirror (the planar reflection draws layer 0 only): for things that lie
// on the road itself or are too small to matter in a reflection, on a level big enough for the second
// pass over them to cost real time. The game camera is given the layer so the picture itself is unchanged.
export const NO_MIRROR_LAYER = 4;
export function offMirror(G, mesh) { mesh.layers.disable(0); mesh.layers.enable(NO_MIRROR_LAYER); G.camera.layers.enable(NO_MIRROR_LAYER); }
