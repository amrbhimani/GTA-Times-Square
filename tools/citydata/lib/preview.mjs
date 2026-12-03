// A plan-view drawing of a built region, for reviewing an import by eye: roadbed, sidewalks, parks, buildings
// shaded by roof height, kerbs, trees, the shoreline, and the legacy level's avenue and street centre lines in
// red for comparison. Drawn in game coordinates (north-north-east up), 1 px = `metresPerPx` metres.
const esc = (s) => String(s).replace(/[<>&"]/g, (c) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;', '"': '&quot;' })[c]);

const ring = (r) => `M${r.map(([x, z]) => `${x} ${z}`).join('L')}Z`;
const polyPath = (polys) => polys.map((p) => [p.outer, ...p.holes].map(ring).join('')).join('');
const linePath = (lines) => lines.map((l) => `M${l.map(([x, z]) => `${x} ${z}`).join('L')}`).join('');

/** Roof height -> fill colour (a perceptually ordered ramp from low warm grey to tall deep blue). */
function heightColour(h) {
  if (h === null) return '#e0218a';                                      // missing height: loud on purpose
  const t = Math.min(1, Math.log1p(h / 10) / Math.log1p(30));            // 0 m .. 300 m on a log scale
  const stops = [[0, [214, 206, 190]], [0.45, [150, 160, 176]], [0.75, [83, 104, 140]], [1, [28, 42, 84]]];
  let k = 1; while (k < stops.length - 1 && t > stops[k][0]) k++;
  const [t0, c0] = stops[k - 1], [t1, c1] = stops[k], u = (t - t0) / (t1 - t0);
  return `rgb(${c0.map((c, n) => Math.round(c + (c1[n] - c) * u)).join(',')})`;
}

export function regionSvg({ tiles, bounds, legacy, title, metresPerPx = 0.5 }) {
  const all = (layer) => tiles.flatMap((t) => t[layer] ?? []);
  const { minX, maxX, minZ, maxZ } = bounds, w = maxX - minX, h = maxZ - minZ;
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w / metresPerPx)}" height="${Math.round(h / metresPerPx) + 40}" viewBox="${minX} ${minZ - 40 * metresPerPx} ${w} ${h + 40 * metresPerPx}">`);
  out.push(`<rect x="${minX}" y="${minZ - 40 * metresPerPx}" width="${w}" height="${h + 40 * metresPerPx}" fill="#e9e4d8"/>`);   // land the layers do not cover (yards, lots)
  out.push(`<text x="${minX + 4}" y="${minZ - 12 * metresPerPx}" font-family="Helvetica" font-size="${18 * metresPerPx}" fill="#102030">${esc(title)}</text>`);
  out.push(`<g fill-rule="evenodd">`);
  out.push(`<path d="${polyPath(all('water').flatMap((f) => f.polygons ?? []))}" fill="#9fc3d6"/>`);
  out.push(`<path d="${polyPath(all('parks').flatMap((f) => f.polygons ?? []))}" fill="#b9d3a2"/>`);
  out.push(`<path d="${polyPath(all('roadbed').flatMap((f) => f.polygons ?? []))}" fill="#4a4d52"/>`);
  out.push(`<path d="${polyPath(all('sidewalks').flatMap((f) => f.polygons ?? []))}" fill="#c9c5bd"/>`);
  for (const b of all('buildings')) out.push(`<path d="${polyPath(b.footprint)}" fill="${heightColour(b.heightM)}" stroke="#2a2a2a" stroke-width="0.15"/>`);
  out.push(`</g>`);
  out.push(`<path d="${linePath(all('curbs').flatMap((f) => f.lines ?? []))}" fill="none" stroke="#f4f1ea" stroke-width="0.25"/>`);
  out.push(`<path d="${linePath(all('shoreline').flatMap((f) => f.lines ?? []))}" fill="none" stroke="#1d5f8a" stroke-width="0.8"/>`);
  out.push(`<g fill="#3f7d32">${all('trees').filter((t) => t.status !== 'Stump').map((t) => `<circle cx="${t.position[0]}" cy="${t.position[1]}" r="1.4"/>`).join('')}</g>`);
  if (legacy) {
    out.push(`<g stroke="#e5262b" stroke-width="0.6" stroke-dasharray="4 3" fill="none">`);
    for (const x of Object.values(legacy.AVE)) out.push(`<line x1="${x}" y1="${minZ}" x2="${x}" y2="${maxZ}"/>`);
    for (const z of Object.values(legacy.ST)) out.push(`<line x1="${minX}" y1="${z}" x2="${maxX}" y2="${z}"/>`);
    out.push(`</g>`);
  }
  out.push(`</svg>`);
  return out.join('\n');
}

/** Renders an SVG file to PNG with the locally installed Chrome (the same browser `pnpm godot:export` uses). */
export async function renderPng(svgFile, pngFile, { width, height }) {
  const { chromium } = await import('playwright-core');
  const browser = await chromium.launch({ channel: 'chrome', headless: true });
  try {
    const page = await browser.newPage({ viewport: { width, height } });
    await page.goto(`file://${svgFile}`);
    await page.screenshot({ path: pngFile });   // the viewport is the drawing's size (fullPage stalls on large SVGs)
  } finally {
    await browser.close();
  }
}
