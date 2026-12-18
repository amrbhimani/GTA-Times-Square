// Coarse lookup for static rectangles in game metres. Bucket order is input order,
// including on exact edges. Callers apply their own inclusive or half-open test.
export function rectangleIndex(rectangles, size) {
  const bins = new Map(), empty = [];
  const bin = x => Math.floor(x / size);
  for (const r of rectangles) {
    for (let i = bin(r.minX); i <= bin(r.maxX); i++) {
      if (!bins.has(i)) bins.set(i, new Map());
      const column = bins.get(i);
      for (let j = bin(r.minZ); j <= bin(r.maxZ); j++) {
        if (!column.has(j)) column.set(j, []);
        column.get(j).push(r);
      }
    }
  }
  return (x, z) => bins.get(bin(x))?.get(bin(z)) ?? empty;
}
