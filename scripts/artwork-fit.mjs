const views = new Map();
const MAX_PIXELS = 4_000_000;

export function setArtworkFill(image, enabled) {
  image.classList.toggle("sgi-fill-image", enabled);
  if (!enabled) {
    image.style.removeProperty("object-view-box");
    return;
  }
  const win = image.ownerDocument.defaultView;
  const src = image.src;
  if (!src || !win.CSS.supports("object-view-box", "inset(0%)")
    || /^(?:data:image\/(?:gif|apng)[;,])|\.(?:gif|apng)(?:[?#]|$)/i.test(src)) return;

  let view = views.get(src);
  if (!view) {
    // Reuse the alpha scan for the editor, tiles, and drag previews.
    view = image.decode().then(() => new Promise(resolve => {
      if (win.requestIdleCallback) win.requestIdleCallback(resolve, {timeout: 250});
      else win.setTimeout(resolve, 0);
    })).then(() => image.src === src ? artworkViewBox(image) : null).catch(() => null);
    if (views.size >= 128) views.delete(views.keys().next().value);
    views.set(src, view);
  }
  void view.then(box => {
    if (box && image.src === src && image.classList.contains("sgi-fill-image")) {
      image.style.setProperty("object-view-box", box);
    }
  });
}

function artworkViewBox(image) {
  const {naturalWidth: width, naturalHeight: height} = image;
  if (!width || !height || width * height > MAX_PIXELS) return null;
  const canvas = image.ownerDocument.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  context.drawImage(image, 0, 0);
  const {data} = context.getImageData(0, 0, width, height);
  let top = height, right = 0, bottom = 0, left = width;
  let alpha = 3;
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++, alpha += 4) {
      if (!data[alpha]) continue;
      top = Math.min(top, y);
      right = Math.max(right, x + 1);
      bottom = Math.max(bottom, y + 1);
      left = Math.min(left, x);
    }
  }
  if (left >= right || (left === 0 && top === 0 && right === width && bottom === height)) return null;
  return `inset(${top / height * 100}% ${(width - right) / width * 100}% ${(height - bottom) / height * 100}% ${left / width * 100}%)`;
}
