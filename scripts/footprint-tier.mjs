const outlines = new WeakMap();

export function footprintOutlineMasks(shape) {
  const cached = outlines.get(shape);
  if (cached) return cached;
  const {width, height, runs} = shape;
  const occupied = new Uint8Array(width * height);
  for (const {x, y, length} of runs) occupied.fill(1, y * width + x, y * width + x + length);
  const edges = [];
  for (const {x, y, length} of runs) {
    edges.push(`M${x} ${y}v1 M${x + length} ${y}v1`);
    for (let column = x; column < x + length; column++) {
      if (!y || !occupied[(y - 1) * width + column]) edges.push(`M${column} ${y}h1`);
      if (y + 1 === height || !occupied[(y + 1) * width + column]) edges.push(`M${column} ${y + 1}h1`);
    }
  }
  const path = edges.join(" ");
  const mask = thickness => {
    // The item clip trims the outside half of the stroke.
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" preserveAspectRatio="none"><path d="${path}" fill="none" stroke="white" stroke-width="${thickness * 2}" stroke-linecap="square" vector-effect="non-scaling-stroke"/></svg>`;
    return `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
  };
  const masks = {thin: mask(1), thick: mask(2)};
  outlines.set(shape, masks);
  return masks;
}

export function shapeTierFrame(tile, shape) {
  const frame = tile.querySelector(":scope > .bm-tier-frame");
  if (!frame || !shape.runs) return;
  const {thin, thick} = footprintOutlineMasks(shape);
  frame.classList.add("sgi-footprint-tier");
  frame.style.setProperty("--sgi-tier-thin-outline", thin);
  frame.style.setProperty("--sgi-tier-thick-outline", thick);
}
