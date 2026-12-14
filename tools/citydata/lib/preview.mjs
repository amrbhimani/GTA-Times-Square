// A plan-view drawing of a built region, for reviewing an import by eye: roadbed, sidewalks, parks, buildings
// shaded by roof height, kerbs, trees, the shoreline, and the legacy level's avenue and street centre lines in
// red for comparison; and a second drawing of the terrain (terrainSvg). Drawn in game coordinates
// (north-north-east up), 1 px = `metresPerPx` metres.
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

const BAND_CM = 50;   // the terrain drawing's colour bands: every band edge is a 0.5 m contour

/** A height in [lo, hi] -> colour: low deep teal, through green and sand, to high rust. Odd bands are a shade darker. */
function gradeColour(yCm, lo, hi) {
  const t = hi > lo ? (yCm - lo) / (hi - lo) : 0, band = Math.floor(yCm / BAND_CM);
  const stops = [[0, [32, 92, 110]], [0.35, [96, 150, 104]], [0.7, [214, 196, 132]], [1, [176, 92, 58]]];
  let k = 1; while (k < stops.length - 1 && t > stops[k][0]) k++;
  const [t0, c0] = stops[k - 1], [t1, c1] = stops[k], u = Math.max(0, Math.min(1, (t - t0) / (t1 - t0))), shade = band % 2 ? 0.9 : 1;
  return `rgb(${c0.map((c, n) => Math.round((c + (c1[n] - c) * u) * shade)).join(',')})`;
}

/**
 * The terrain of a region in plan view: the grade surface in 0.5 m colour bands, water and kerbs for orientation,
 * and every spot elevation by how the terrain used it.
 */
export function terrainSvg({ tiles, bounds, title, metresPerPx = 0.5 }) {
  const all = (layer) => tiles.flatMap((t) => t[layer] ?? []);
  const { minX, maxX, minZ, maxZ } = bounds, w = maxX - minX, h = maxZ - minZ, top = 40 * metresPerPx;
  let lo = Infinity, hi = -Infinity;
  for (const t of tiles) for (const y of t.terrain.grid.yCm) if (y !== null) { lo = Math.min(lo, y); hi = Math.max(hi, y); }
  const out = [];
  out.push(`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w / metresPerPx)}" height="${Math.round(h / metresPerPx) + 40}" viewBox="${minX} ${minZ - top} ${w} ${h + top}">`);
  out.push(`<rect x="${minX}" y="${minZ - top}" width="${w}" height="${h + top}" fill="#f4f1ea"/>`);
  out.push('<g shape-rendering="crispEdges">');
  for (const t of tiles) {
    // one rectangle per run of nodes in the same band along a row; each node covers the cell centred on it
    const g = t.terrain.grid, c2 = g.cellM / 2;
    for (let r = 0; r < g.rows; r++) {
      for (let c = 0; c < g.cols;) {
        const y = g.yCm[r * g.cols + c];
        let e = c + 1;
        if (y !== null) while (e < g.cols && g.yCm[r * g.cols + e] !== null && Math.floor(g.yCm[r * g.cols + e] / BAND_CM) === Math.floor(y / BAND_CM)) e++;
        if (y !== null) out.push(`<rect x="${g.x0 + c * g.cellM - c2}" y="${g.z0 + r * g.cellM - c2}" width="${(e - c) * g.cellM}" height="${g.cellM}" fill="${gradeColour(y, lo, hi)}"/>`);
        c = e;
      }
    }
  }
  out.push('</g>');
  out.push(`<path d="${polyPath(all('water').flatMap((f) => f.polygons ?? []))}" fill="#9fc3d6" fill-opacity="0.85" fill-rule="evenodd"/>`);
  out.push(`<path d="${linePath(all('curbs').flatMap((f) => f.lines ?? []))}" fill="none" stroke="#2b2b2b" stroke-opacity="0.45" stroke-width="0.3"/>`);
  const position = new Map(all('elevation').map((e) => [e.id, e.position]));
  const mark = {
    grade: ([x, z]) => `<circle cx="${x}" cy="${z}" r="1.6" fill="#111"/>`,
    inconsistent: ([x, z]) => `<circle cx="${x}" cy="${z}" r="5" fill="none" stroke="#d7191c" stroke-width="1.6"/>`,
    off_grade: ([x, z]) => `<rect x="${x - 3}" y="${z - 3}" width="6" height="6" fill="none" stroke="#f08a24" stroke-width="1.4"/>`,
    off_centreline: ([x, z]) => `<circle cx="${x}" cy="${z}" r="2" fill="#888"/>`,
  };
  for (const s of tiles.flatMap((t) => t.terrain.spots)) out.push(mark[s.use](position.get(s.id)));
  out.push(`<text x="${minX + 4}" y="${minZ - 12 * metresPerPx}" font-family="Helvetica" font-size="${18 * metresPerPx}" fill="#102030">${esc(title)}`
    + ` | y ${(lo / 100).toFixed(1)} m (teal) to ${(hi / 100).toFixed(1)} m (rust), ${BAND_CM / 100} m bands</text>`);
  out.push('</svg>');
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

// Applied height changes only. Group cells by colour to keep the SVG small and the
// outlines of the published kerbs legible at the full-region scale.
export function lidarSvg({ tiles, bounds, title, metresPerPx }) {
  const { minX, maxX, minZ, maxZ } = bounds, w = maxX - minX, h = maxZ - minZ, top = 40 * metresPerPx;
  const colours = ['#163567', '#3568a3', '#6ba6cb', '#b4d7e8', '#f7f4ed', '#fcdbac', '#f6a358', '#d96632', '#a33126'];
  const bands = colours.map(() => []);
  for (const t of tiles) {
    const { grid: g, lidar } = t.terrain;
    const c = g.cellM;
    lidar.deltaCm.forEach((delta, i) => {
      if (!delta) return;
      const x = g.x0 + i % g.cols * c, z = g.z0 + Math.floor(i / g.cols) * c;
      const band = Math.min(4, Math.ceil(Math.abs(delta) / 20));
      bands[4 + Math.sign(delta) * band].push(`M${x - c / 2} ${z - c / 2}h${c}v${c}h-${c}Z`);
    });
  }
  const out = [`<svg xmlns="http://www.w3.org/2000/svg" width="${Math.round(w / metresPerPx)}" height="${Math.round(h / metresPerPx) + 40}" viewBox="${minX} ${minZ - top} ${w} ${h + top}" font-family="Helvetica" font-size="${18 * metresPerPx}">`,
    `<svg x="${minX}" y="${minZ}" width="${w}" height="${h}" viewBox="${minX} ${minZ} ${w} ${h}">`,
    `<rect x="${minX}" y="${minZ}" width="${w}" height="${h}" fill="${colours[4]}"/>`];
  bands.forEach((cells, i) => {
    if (cells.length) out.push(`<path fill="${colours[i]}" shape-rendering="crispEdges" d="${cells.join('')}"/>`);
  });
  out.push(`<path d="${polyPath(tiles.flatMap(t => t.water.flatMap(f => f.polygons)))}" fill="#cad3d9" fill-rule="evenodd"/>`,
    `<path d="${linePath(tiles.flatMap(t => t.curbs.flatMap(f => f.lines)))}" fill="none" stroke="#172c3c" stroke-opacity=".6" stroke-width=".5"/>`,
    `</svg><rect x="${minX}" y="${minZ - top}" width="${w}" height="${top}" fill="#162b3d"/>`,
    `<text x="${minX + 6}" y="${minZ - top / 3}" fill="white" font-weight="bold">LiDAR height change  ·  ${esc(title)}</text>`);
  const labels = ['&lt; −60','−60 to −41','−40 to −21','−20 to −1','0 cm','+1 to +20','+21 to +40','+41 to +60','&gt; +60'];
  colours.forEach((fill, i) => out.push(`<g transform="translate(${maxX - (9 - i) * 138 * metresPerPx},${minZ - top / 2})"><rect x="0" y="-5" width="10" height="10" fill="${fill}"/><text x="14" y="3" fill="white">${labels[i]}</text></g>`));
  return out.join('\n') + '</svg>';
}
