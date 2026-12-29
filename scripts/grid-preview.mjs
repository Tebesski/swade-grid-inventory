import {MAX_GRID_SIZE, cellKey} from "./container-shape.mjs";
import {clipItemShape, itemShape} from "./item-shape.mjs";
import {footprintOutlineMasks} from "./footprint-tier.mjs";
import {dimensions, replacementFits, replacementPlacements, settings} from "./model.mjs";

export function gridTarget(surface, point, item, rotated, offset = {x: 0, y: 0}) {
  const [width, height] = dimensions(item, rotated);
  return {kind: "grid", container: surface.dataset.sgiGrid, rotated,
    x: point.x - Math.min(offset.x, width - 1), y: point.y - Math.min(offset.y, height - 1)};
}

export function previewGridSwap(state, item, replaced, placement, rotated) {
  if (placement?.kind !== "grid") return undefined;
  return replacementPlacements(item, placement, placement, rotated)
    .find(target => replacementFits(state, item, replaced, target));
}

export function lootGridOccupancy(id, grid, items) {
  const cells = new Uint16Array(grid.width * grid.height);
  const entries = [];
  for (const item of items) {
    if (!item.footprint) continue;
    const {x, y, width, height, runs} = item.footprint;
    const occupant = {id: item.id ?? Symbol()};
    entries.push({item: occupant});
    for (let i = 0; i < (runs?.length ?? height); i++) {
      const run = runs?.[i];
      const start = (y + (run?.y ?? i)) * grid.width + x + (run?.x ?? 0);
      cells.fill(entries.length, start, start + (run?.length ?? width));
    }
  }
  return {grids: new Map([[id, {...grid, cells, item: {id}}]]), gridItems: new Map([[id, entries]])};
}

export function createGridPreview() {
  const patternCells = new WeakMap();
  let surface, overlay, current;
  let painted = new Set();
  function clear() {
    surface?.classList.remove("sgi-drop-invalid");
    overlay?.remove();
    for (const cell of painted) cell.classList.remove("sgi-pattern-preview");
    painted.clear();
    surface = overlay = current = undefined;
  }
  return {clear, show(next, item, position, invalid) {
    if (surface !== next) clear();
    surface = next;
    const {x, y, rotated} = position;
    surface.classList.toggle("sgi-drop-invalid", invalid);
    if (current?.x === x && current.y === y && current.item === item && current.rotated === rotated) return;
    current = {x, y, item, rotated};
    const shape = itemShape(settings(item), rotated);
    const {width, height, runs} = shape;
    if (surface.classList.contains("sgi-pattern-grid")) {
      let cells = patternCells.get(surface);
      if (!cells) {
        cells = new Map([...surface.querySelectorAll(".sgi-pattern-cell")].map(cell =>
          [cellKey(Number(cell.dataset.sgiCellX), Number(cell.dataset.sgiCellY)), cell]));
        patternCells.set(surface, cells);
      }
      const nextCells = new Set();
      for (let i = 0; i < (runs?.length ?? height); i++) {
        const run = runs?.[i];
        const row = y + (run?.y ?? i);
        const start = x + (run?.x ?? 0);
        for (let col = Math.max(0, start); col < Math.min(MAX_GRID_SIZE, start + (run?.length ?? width)); col++) {
          const cell = cells.get(cellKey(col, row));
          if (!cell) continue;
          if (!painted.has(cell)) cell.classList.add("sgi-pattern-preview");
          nextCells.add(cell);
        }
      }
      for (const cell of painted) if (!nextCells.has(cell)) cell.classList.remove("sgi-pattern-preview");
      painted = nextCells;
      return;
    }
    if (!overlay?.isConnected) {
      overlay = surface.ownerDocument.createElement("span");
      overlay.className = "sgi-placement-preview";
      surface.append(overlay);
    }
    overlay.style.setProperty("--sgi-preview-x", x - Number(surface.dataset.sgiGridLeft));
    overlay.style.setProperty("--sgi-preview-y", y - Number(surface.dataset.sgiGridTop));
    overlay.style.setProperty("--sgi-preview-width", width);
    overlay.style.setProperty("--sgi-preview-height", height);
    clipItemShape(overlay, shape);
    if (runs) overlay.style.setProperty("--sgi-preview-outline", footprintOutlineMasks(shape).thick);
    else overlay.style.removeProperty("--sgi-preview-outline");
    overlay.classList.toggle("sgi-shaped-preview", !!runs);
  }};
}
