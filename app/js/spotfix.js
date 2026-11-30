// "Before and after the fix": the letter as it was in the check, and a close photo of the same place after the
// sofer fixed it. The app looks at the ink of the letter in the middle: in how many pieces it is, whether it
// is joined to a letter next to it, and how much its shape changed. Only a help – the sofer decides.
import { normalizeMask } from './crop.js';

/** Grey levels of a square picture (canvas) and a threshold between ink and klaf (Otsu). */
function inkMask(cv) {
  const w = cv.width, h = cv.height;
  const d = cv.getContext('2d', { willReadFrequently: true }).getImageData(0, 0, w, h).data;
  const g = new Uint8Array(w * h), hist = new Uint32Array(256);
  for (let i = 0; i < w * h; i++) { const v = (d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11) | 0; g[i] = v; hist[v]++; }
  let sum = 0; for (let i = 0; i < 256; i++) sum += i * hist[i];
  let sB = 0, wB = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++) { wB += hist[i]; if (!wB) continue; const wF = w * h - wB; if (!wF) break; sB += i * hist[i]; const mB = sB / wB, mF = (sum - sB) / wF, v = wB * wF * (mB - mF) ** 2; if (v > best) { best = v; t = i; } }
  const m = new Uint8Array(w * h);
  for (let i = 0; i < w * h; i++) m[i] = g[i] < t ? 1 : 0;
  return { m, w, h };
}
/** The pieces of ink (connected), with their boxes. */
function pieces({ m, w, h }) {
  const lab = new Int32Array(w * h), out = [];
  for (let s = 0; s < w * h; s++) {
    if (!m[s] || lab[s]) continue;
    const id = out.length + 1, st = [s]; lab[s] = id;
    let a = 0, x0 = w, x1 = 0, y0 = h, y1 = 0, cx = 0, cy = 0;
    while (st.length) {
      const p = st.pop(), x = p % w, y = (p / w) | 0; a++; cx += x; cy += y;
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (const q of [x > 0 ? p - 1 : -1, x < w - 1 ? p + 1 : -1, p - w, p + w]) if (q >= 0 && q < w * h && m[q] && !lab[q]) { lab[q] = id; st.push(q); }
    }
    out.push({ id, a, x0, x1, y0, y1, cx: cx / a, cy: cy / a });
  }
  return { lab, list: out };
}

/**
 * Look at the letter in the middle of a square crop (the letter about `lh` pixels high).
 * Returns { parts, joined, mask, box }.
 */
export function letterInfo(cv, lh) {
  const mk = inkMask(cv), { w, h } = mk, { lab, list } = pieces(mk);
  const big = list.filter((p) => p.a > lh * lh * 0.01);
  if (!big.length) return { parts: 0, joined: false, mask: null };
  // the piece nearest the middle is the letter; its near pieces (inside the letter's box) are parts of it
  const c = w / 2, d = (p) => Math.hypot((p.x0 + p.x1) / 2 - c, (p.y0 + p.y1) / 2 - h / 2);
  const main = big.slice().sort((a, b) => d(a) - d(b))[0];
  const box = { x0: main.x0, x1: main.x1, y0: main.y0, y1: main.y1 };
  const grow = lh * 0.15;
  const parts = big.filter((p) => p === main || (p.cx > box.x0 - grow && p.cx < box.x1 + grow && p.cy > box.y0 - grow && p.cy < box.y1 + grow && p.a > lh * lh * 0.02));
  for (const p of parts) { box.x0 = Math.min(box.x0, p.x0); box.x1 = Math.max(box.x1, p.x1); box.y0 = Math.min(box.y0, p.y0); box.y1 = Math.max(box.y1, p.y1); }
  // joined: the letter's ink runs on far wider than one letter (it reaches the next letter)
  const joined = box.x1 - box.x0 > lh * 1.9;
  const bw = box.x1 - box.x0 + 1, bh = box.y1 - box.y0 + 1, ids = new Set(parts.map((p) => p.id));
  const mm = new Uint8Array(bw * bh);
  for (let y = 0; y < bh; y++) for (let x = 0; x < bw; x++) mm[y * bw + x] = ids.has(lab[(box.y0 + y) * w + box.x0 + x]) ? 1 : 0;
  return { parts: parts.length, joined, mask: normalizeMask(mm, bw, bh), box };
}

/** How alike two letter shapes are (0..1). */
export function shapeAlike(a, b) {
  if (!a || !b || a.length !== b.length) return null;
  let both = 0, any = 0;
  for (let i = 0; i < a.length; i++) { const x = a[i] > 0.5, y = b[i] > 0.5; if (x && y) both++; if (x || y) any++; }
  return any ? both / any : null;
}

/** The usual letter height in a close photo (pixels of the canvas): the middle height of the ink pieces. */
export function usualLetterH(cv) {
  const mk = inkMask(cv), { w, h } = mk, { list } = pieces(mk);
  const hs = list.filter((p) => p.a > (w * h) / 5000 && p.x0 > 0 && p.y0 > 0 && p.x1 < w - 1 && p.y1 < h - 1).map((p) => p.y1 - p.y0 + 1).sort((a, b) => a - b);
  if (hs.length < 2) return Math.min(w, h) / 4;
  return hs[Math.floor(hs.length * 0.6)];
}
