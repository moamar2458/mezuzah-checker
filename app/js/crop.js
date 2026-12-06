// Turn one letter into the fixed 32x32 picture the AI uses.
// The same function is used for real photos, for the library, and for the
// synthetic training letters, so the AI always sees letters the same way.

export const SIZE = 32;

/**
 * mask: Uint8Array of the letter's own ink (1 = ink) of size w*h (already cropped to the letter).
 * Returns Float32Array(32*32), 1 = ink, 0 = klaf. Aspect ratio is kept (letter centered in a square).
 */
export function normalizeMask(mask, w, h) {
  const out = new Float32Array(SIZE * SIZE);
  const side = Math.max(w, h) * 1.15 + 2;
  const ox = (side - w) / 2, oy = (side - h) / 2;
  const sub = 4, step = side / SIZE / sub;
  for (let y = 0; y < SIZE; y++) for (let x = 0; x < SIZE; x++) {
    let s = 0;
    for (let j = 0; j < sub; j++) for (let i = 0; i < sub; i++) {
      const sx = Math.floor(x * sub * step + (i + 0.5) * step - ox);
      const sy = Math.floor(y * sub * step + (j + 0.5) * step - oy);
      if (sx >= 0 && sy >= 0 && sx < w && sy < h) s += mask[sy * w + sx];
    }
    out[y * SIZE + x] = s / (sub * sub);
  }
  return out;
}

/** Cut the ink of the given component ids out of a label image. */
export function maskFromLabels(labels, imgW, box, ids) {
  const w = box.x1 - box.x0 + 1, h = box.y1 - box.y0 + 1;
  const m = new Uint8Array(w * h);
  const a = ids[0], b = ids.length > 1 ? ids[1] : a, c = ids.length > 2 ? ids[2] : a;
  const set = ids.length > 3 ? new Set(ids) : null; // a letter is nearly always one to three pieces
  for (let y = 0; y < h; y++) {
    const r = (box.y0 + y) * imgW + box.x0, o = y * w;
    if (set) { for (let x = 0; x < w; x++) if (set.has(labels[r + x])) m[o + x] = 1; }
    else for (let x = 0; x < w; x++) { const l = labels[r + x]; if (l && (l === a || l === b || l === c)) m[o + x] = 1; }
  }
  return { m, w, h };
}

/** A small grayscale view of the photo around a box, for showing in the review list. */
export function viewCrop(gray, box, size = 48) {
  const out = new Uint8Array(size * size);
  const bw = box.x1 - box.x0 + 1, bh = box.y1 - box.y0 + 1;
  const side = Math.max(bw, bh) * 1.4 + 4;
  const cx = (box.x0 + box.x1) / 2, cy = (box.y0 + box.y1) / 2;
  const gw = gray.w, gh = gray.h, gd = gray.d;
  const SX = new Int32Array(size);
  for (let x = 0; x < size; x++) SX[x] = Math.round(cx - side / 2 + ((x + 0.5) * side) / size);
  for (let y = 0; y < size; y++) {
    const sy = Math.round(cy - side / 2 + ((y + 0.5) * side) / size);
    const rowIn = sy >= 0 && sy < gh, rowFade = sy < box.y0 - 1 || sy > box.y1 + 1, r = sy * gw, o = y * size;
    for (let x = 0; x < size; x++) {
      const sx = SX[x];
      let v = rowIn && sx >= 0 && sx < gw ? gd[r + sx] : 255;
      // fade the neighbouring letters so it is clear which letter is meant
      if (rowFade || sx < box.x0 - 1 || sx > box.x1 + 1) v = 255 - (255 - v) * 0.25;
      out[o + x] = v;
    }
  }
  return out;
}

/** Store a 32x32 float letter compactly as bytes. */
export const toBytes = (f) => { const b = new Uint8Array(f.length); for (let i = 0; i < f.length; i++) b[i] = Math.round(f[i] * 255); return b; };
export const fromBytes = (b) => Float32Array.from(b, (v) => v / 255);
