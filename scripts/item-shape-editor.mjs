import {a, t} from "./i18n.mjs";
import {setArtworkFill} from "./artwork-fit.mjs";
import {CELL} from "./board.mjs";
import {MAX_GRID_SIZE, gridSize, traceCells} from "./container-shape.mjs";
import {clipItemShape, itemShape} from "./item-shape.mjs";

const columns = MAX_GRID_SIZE + 2;
const corners = ["nw", "ne", "sw", "se"];
export const itemShapeEditor = `<div class="sgi-painter-viewport sgi-footprint-viewport" tabindex="0" aria-label="${a("swade-grid-inventory.FootprintEditor.Help")}">
  <div class="sgi-painter-canvas sgi-footprint-canvas">
    <div class="sgi-item sgi-footprint-preview"><img class="sgi-item-art" alt=""></div>
    ${corners.map(corner => `<span class="sgi-footprint-handle" data-corner="${corner}"></span>`).join("")}
  </div>
</div><p class="hint">${t("swade-grid-inventory.FootprintEditor.Help")}</p>`;

export function bindItemShapeEditor(root, item, config) {
  const canvas = root.querySelector(".sgi-footprint-canvas");
  const preview = canvas.querySelector(".sgi-footprint-preview");
  const image = preview.firstElementChild;
  const widthField = root.querySelector('[name="width"]');
  const heightField = root.querySelector('[name="height"]');
  const fill = root.querySelector('[name="fillImage"]');
  const handles = Array.from(canvas.querySelectorAll("[data-corner]"));
  const initial = itemShape(config);
  let box = {x: 2, y: 2, width: initial.width, height: initial.height};
  let pattern = null;
  if (initial.runs) {
    const rows = Array.from({length: box.height}, () => Array(box.width).fill("."));
    for (const {x, y, length} of initial.runs) rows[y].fill("#", x, x + length);
    pattern = rows.map(row => row.join(""));
  }
  let stroke;
  const place = (element, properties) => {
    for (const [key, value] of Object.entries(properties)) element.style[key] = `calc(${value} * var(--sgi-painter-cell))`;
  };
  canvas.style.setProperty("--sgi-painter-size", columns);
  canvas.style.setProperty("--sgi-painter-cell", `${CELL}px`);
  image.src = item.img || "icons/svg/item-bag.svg";

  function render() {
    const {x, y, width, height} = box;
    place(preview, {left: x, top: y, width, height});
    clipItemShape(preview, itemShape({...box, footprint: pattern}), "--sgi-footprint-clip");
    for (const handle of handles) {
      const side = handle.dataset.corner;
      place(handle, {left: x + (side.includes("e") ? width : 0), top: y + (side.includes("s") ? height : 0)});
    }
    widthField.value = width;
    heightField.value = height;
  }

  function resize(source, next, rows) {
    if (next.x === box.x && next.y === box.y && next.width === box.width && next.height === box.height) return;
    box = next;
    if (rows) {
      const scaled = Array.from({length: next.height}, (_, y) => {
        const row = rows[Math.min(source.height - 1, Math.floor((y + 0.5) * source.height / next.height))];
        return Array.from({length: next.width}, (_, x) =>
          row?.[Math.floor((x + 0.5) * source.width / next.width)] === "#" ? "#" : ".").join("");
      });
      if (!scaled.some(row => row.includes("#"))) {
        const y = rows.findIndex(row => row.includes("#"));
        const x = rows[y].indexOf("#");
        const target = Math.min(next.height - 1, Math.floor(y * next.height / source.height));
        const column = Math.min(next.width - 1, Math.floor(x * next.width / source.width));
        scaled[target] = ".".repeat(column) + "#" + ".".repeat(next.width - column - 1);
      }
      pattern = scaled.some(row => row.includes(".")) ? scaled : null;
    }
    render();
  }

  function readDimensions() {
    const width = gridSize(widthField.value), height = gridSize(heightField.value);
    if (width !== box.width || height !== box.height) {
      resize(box, {x: Math.min(box.x, columns - width), y: Math.min(box.y, columns - height), width, height}, pattern);
    } else render();
  }
  for (const field of [widthField, heightField]) field.addEventListener("change", readDimensions);
  const updateFill = () => setArtworkFill(image, fill.checked);
  fill.addEventListener("input", updateFill);
  canvas.addEventListener("contextmenu", event => { event.preventDefault(); event.stopPropagation(); });

  function point(event, corner) {
    const bounds = canvas.getBoundingClientRect();
    const round = corner ? Math.round : Math.floor;
    return {x: round((event.clientX - bounds.left) * columns / bounds.width),
      y: round((event.clientY - bounds.top) * columns / bounds.height)};
  }
  const clamp = (value, low, high) => Math.max(low, Math.min(value, high));

  function update(event) {
    if (event.pointerId !== stroke?.id) return;
    const at = point(event, stroke.corner);
    const start = stroke.box;
    if (stroke.corner) {
      const right = start.x + start.width, bottom = start.y + start.height;
      const left = stroke.corner.includes("w") ? clamp(at.x, Math.max(0, right - MAX_GRID_SIZE), right - 1) : start.x;
      const top = stroke.corner.includes("n") ? clamp(at.y, Math.max(0, bottom - MAX_GRID_SIZE), bottom - 1) : start.y;
      const endX = stroke.corner.includes("e") ? clamp(at.x, left + 1, Math.min(columns, left + MAX_GRID_SIZE)) : right;
      const endY = stroke.corner.includes("s") ? clamp(at.y, top + 1, Math.min(columns, top + MAX_GRID_SIZE)) : bottom;
      resize(start, {x: left, y: top, width: endX - left, height: endY - top}, stroke.pattern);
      return;
    }
    at.x = clamp(at.x, 0, columns - 1);
    at.y = clamp(at.y, 0, columns - 1);
    const previous = stroke.previous;
    if (at.x === previous?.x && at.y === previous?.y) return;
    stroke.previous = at;
    let changed = false;
    for (const {x, y} of traceCells(previous ?? at, at)) {
      const key = y * columns + x;
      if (stroke.erase) {
        if (stroke.cells.size > 1 && stroke.cells.delete(key)) changed = true;
      } else if (!stroke.cells.has(key)) {
        const left = Math.min(box.x, x), top = Math.min(box.y, y);
        if (Math.max(box.x + box.width, x + 1) - left > MAX_GRID_SIZE
          || Math.max(box.y + box.height, y + 1) - top > MAX_GRID_SIZE) continue;
        stroke.cells.add(key);
        changed = true;
        box = {x: left, y: top, width: Math.max(box.x + box.width, x + 1) - left,
          height: Math.max(box.y + box.height, y + 1) - top};
      }
    }
    if (!changed) return;
    let left = columns, top = columns, right = 0, bottom = 0;
    for (const key of stroke.cells) {
      const x = key % columns, y = Math.floor(key / columns);
      left = Math.min(left, x);
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
    }
    box = {x: left, y: top, width: right - left, height: bottom - top};
    pattern = Array.from({length: box.height}, (_, row) => Array.from({length: box.width}, (_, col) =>
      stroke.cells.has((top + row) * columns + left + col) ? "#" : ".").join(""));
    if (pattern.every(row => !row.includes("."))) pattern = null;
    render();
  }

  canvas.addEventListener("pointerdown", event => {
    if (stroke || ![0, 2].includes(event.button)) return;
    event.preventDefault();
    const corner = event.button === 0 ? event.target.dataset.corner : undefined;
    stroke = {id: event.pointerId, corner, box, pattern, erase: event.button === 2, cells: new Set()};
    if (!corner) {
      for (let y = 0; y < box.height; y++) {
        for (let x = 0; x < box.width; x++) {
          if (!pattern || pattern[y]?.[x] === "#") stroke.cells.add((box.y + y) * columns + box.x + x);
        }
      }
    }
    canvas.setPointerCapture(event.pointerId);
    update(event);
  });
  canvas.addEventListener("pointermove", update);
  canvas.addEventListener("pointerup", update);
  canvas.addEventListener("lostpointercapture", () => { stroke = null; });
  updateFill();
  render();
  return () => {
    readDimensions();
    return {width: box.width, height: box.height, footprint: pattern ?? null};
  };
}
