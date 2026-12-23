// The hour on the display, above the map. It lives inside the map's box, so it shows and hides with it.
export function makeClockFace(G) {
  const map = G.hud.querySelector('#h-map');
  if (!map || !G.tod?.clock) return () => {};
  const el = document.createElement('div'); el.id = 'h-clock';
  el.style.cssText = 'position:absolute;left:0;bottom:100%;margin-bottom:.25em;font-size:max(15px,2.4vh);line-height:1;font-variant-numeric:tabular-nums;color:#fff;text-shadow:0 1px 3px rgba(0,0,0,.85)';
  map.prepend(el);
  let shown = '';
  return () => { const text = G.tod.clock.text; if (text !== shown) el.textContent = shown = text; };
}
