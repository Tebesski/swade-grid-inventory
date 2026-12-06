import {gridSize} from "./container-shape.mjs";

const shapes = new WeakMap();
const clips = new WeakMap();

export function quarterTurns(rotated) {
  if (rotated === true) return 1;
  return Number.isInteger(rotated) ? ((rotated % 4) + 4) % 4 : 0;
}

// Keep existing 0° and 90° data compatible with boolean placements.
export function turnItem(rotated, step = 0) {
  const turns = quarterTurns(quarterTurns(rotated) + step);
  return turns < 2 ? Boolean(turns) : turns;
}

export function renderItemRotation(element, rotated) {
  const turns = quarterTurns(rotated);
  element.classList.toggle("sgi-rotated", turns !== 0);
  element.classList.toggle("sgi-sideways", turns % 2 === 1);
  if (turns) element.style.setProperty("--sgi-item-angle", `${turns * 90}deg`);
  else element.style.removeProperty("--sgi-item-angle");
}

export function itemShape(config, rotated = false) {
  const width = gridSize(config.width), height = gridSize(config.height);
  const pattern = config.footprint;
  const turns = quarterTurns(rotated);
  if (!Array.isArray(pattern)) return turns % 2 ? {width: height, height: width} : {width, height};
  let cached = shapes.get(pattern);
  if (cached?.width !== width || cached?.height !== height) {
    const rows = Array.from({length: height}, (_, y) =>
      Array.from({length: width}, (_, x) => pattern[y]?.[x] === "#" ? "#" : ".").join(""));
    cached = {width, height, rows, variants: []};
    shapes.set(pattern, cached);
  }
  return cached.variants[turns] ??= compileRotation(cached, turns);
}

function compileRotation({width, height, rows}, turns) {
  if (!turns) return compile(width, height, rows);
  const [w, h] = turns % 2 ? [height, width] : [width, height];
  const read = [
    null,
    (x, y) => rows[height - 1 - x][y],
    (x, y) => rows[height - 1 - y][width - 1 - x],
    (x, y) => rows[x][width - 1 - y]
  ][turns];
  const turned = Array.from({length: h}, (_, y) => Array.from({length: w}, (_, x) => read(x, y)).join(""));
  return compile(w, h, turned);
}

export function fittingRotations(shape, rotated) {
  const count = shape.runs ? 4 : shape.width === shape.height ? 1 : 2;
  return Array.from({length: count}, (_, step) => turnItem(rotated, step));
}

function compile(width, height, pattern) {
  const runs = pattern.flatMap((row, y) => Array.from(row.matchAll(/#+/g),
    match => ({x: match.index, y, length: match[0].length})));
  return {width, height, runs: runs.length && pattern.some(row => row.includes(".")) ? runs : null};
}

// Join each filled run to the origin with a retraced segment. Even-odd
// clipping preserves holes and disconnected cells, including pointer hit tests.
export function clipItemShape(element, shape, property = "clip-path") {
  if (!shape.runs) {
    element.style.removeProperty(property);
    return;
  }
  let clip = clips.get(shape);
  if (!clip) {
    const points = ["0 0"];
    for (const {x, y, length} of shape.runs) {
      const left = `${x / shape.width * 100}%`, right = `${(x + length) / shape.width * 100}%`;
      const top = `${y / shape.height * 100}%`, bottom = `${(y + 1) / shape.height * 100}%`;
      points.push(`${left} ${top}`, `${right} ${top}`, `${right} ${bottom}`, `${left} ${bottom}`, `${left} ${top}`, "0 0");
    }
    clip = `polygon(evenodd, ${points.join(", ")})`;
    clips.set(shape, clip);
  }
  element.style.setProperty(property, clip);
  const top = shape.runs.findLast(run => run.y === shape.runs[0].y);
  const bottom = shape.runs.at(-1);
  element.style.setProperty("--sgi-shape-top", `${top.y / shape.height * 100}%`);
  element.style.setProperty("--sgi-shape-top-right", `${(shape.width - top.x - top.length) / shape.width * 100}%`);
  element.style.setProperty("--sgi-shape-bottom", `${(shape.height - bottom.y - 1) / shape.height * 100}%`);
  element.style.setProperty("--sgi-shape-bottom-right", `${(shape.width - bottom.x - bottom.length) / shape.width * 100}%`);
}
