// Before a photo is checked: where the klaf is (the green frame the sofer can move), and which lines of the
// klaf look blurry or dark (so only that part is photographed again).
import { findKlaf, warpQuad } from './klaf.js';

/** The four corners of the klaf in the photo (top-left, top-right, bottom-right, bottom-left), or null (the whole photo). */
export function guessQuad(rgba, w, h) {
  try { const f = findKlaf(rgba, w, h); return f && !f.full ? f.quad.map(([x, y]) => [x, y]) : null; } catch { return null; }
}

const grayOf = (d, n) => { const g = new Float32Array(n); for (let i = 0; i < n; i++) g[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11; return g; };
const pct = (arr, p) => { const a = Float32Array.from(arr).sort(); return a.length ? a[Math.min(a.length - 1, Math.floor(p * a.length))] : 0; };

/**
 * The lines of writing inside the frame, each with how sharp and how bright it is compared with the others.
 * Returns { lines: [{ n, y0, y1, sharp, bright }], weak: [{ from, to, why: 'blur'|'dark' }], img: { rgba, w, h } }.
 */
export function lineQuality(rgba, w, h, quad) {
  const q = quad || [[0, 0], [w, 0], [w, h], [0, h]];
  const k = warpQuad(rgba, w, h, q, 1600);
  const W = k.w, H = k.h, g = grayOf(k.rgba, W * H);
  const paper = pct(g, 0.9);
  const dark = paper * 0.62;
  // rows with ink → lines of writing
  const mx = Math.round(W * 0.04), my = Math.round(H * 0.02);
  const rowInk = new Float32Array(H);
  for (let y = my; y < H - my; y++) { let c = 0; for (let x = mx; x < W - mx; x++) if (g[y * W + x] < dark) c++; rowInk[y] = c / (W - 2 * mx); }
  const sm = new Float32Array(H);
  for (let y = 0; y < H; y++) { let s = 0, n = 0; for (let t = -2; t <= 2; t++) { const v = rowInk[y + t]; if (v !== undefined) { s += v; n++; } } sm[y] = s / n; }
  const peak = pct(sm.filter((v) => v > 0.005), 0.8) || 0.02;
  let runs = [], start = -1;
  for (let y = 0; y < H; y++) {
    const on = sm[y] > peak * 0.25;
    if (on && start < 0) start = y;
    if ((!on || y === H - 1) && start >= 0) { if (y - start > 3) runs.push([start, y]); start = -1; }
  }
  // a mezuzah has 22 lines: when the rows did not split well, use 22 even bands over the writing
  if (runs.length < 14 || runs.length > 32) {
    const a = runs.length ? runs[0][0] : my, b = runs.length ? runs[runs.length - 1][1] : H - my;
    runs = []; for (let i = 0; i < 22; i++) runs.push([Math.round(a + ((b - a) * i) / 22), Math.round(a + ((b - a) * (i + 1)) / 22)]);
  }
  const lines = runs.map(([y0, y1], i) => {
    let edge = 0, n = 0, b = [];
    for (let y = Math.max(1, y0); y < Math.min(H - 1, y1); y++) for (let x = mx; x < W - mx; x += 2) {
      const i0 = y * W + x, v = g[i0];
      b.push(v);
      const gx = g[i0 + 1] - g[i0 - 1], gy = g[i0 + W] - g[i0 - W], m = Math.abs(gx) + Math.abs(gy);
      if (m > 12) { edge += m; n++; }
    }
    const contrast = Math.max(10, pct(b, 0.9) - pct(b, 0.05));
    return { n: i + 1, y0, y1, sharp: n ? edge / n / contrast : 0, bright: pct(b, 0.9), ink: n };
  });
  const sMed = pct(lines.filter((l) => l.ink > 20).map((l) => l.sharp), 0.5) || 1;
  const bMed = pct(lines.map((l) => l.bright), 0.5) || 1;
  const bad = lines.map((l) => (l.ink > 20 && l.sharp < sMed * 0.62 ? 'blur' : l.bright < bMed * 0.7 ? 'dark' : null));
  const weak = [];
  for (let i = 0; i < bad.length; i++) {
    if (!bad[i]) continue;
    const last = weak[weak.length - 1];
    if (last && last.to === i && last.why === bad[i]) last.to = i + 1; else weak.push({ from: i + 1, to: i + 1, why: bad[i] });
  }
  // the whole photo is blurry the same way: that is the photo, not one part (the check itself says so)
  if (weak.reduce((a, x) => a + x.to - x.from + 1, 0) > lines.length * 0.6) weak.length = 0;
  return { lines, weak, img: k };
}

/** A part of the straightened klaf (lines from..to) as a JPEG for Qwen. */
export function partImage(info, from, to, S = 640) {
  const { img, lines } = info;
  const a = lines[from - 1], b = lines[to - 1];
  if (!a || !b) return null;
  const y0 = Math.max(0, a.y0 - (a.y1 - a.y0)), y1 = Math.min(img.h, b.y1 + (b.y1 - b.y0));
  const c = document.createElement('canvas'); c.width = img.w; c.height = img.h;
  c.getContext('2d').putImageData(new ImageData(img.rgba, img.w, img.h), 0, 0);
  const o = document.createElement('canvas'); const sc = S / img.w; o.width = S; o.height = Math.max(1, Math.round((y1 - y0) * sc));
  o.getContext('2d').drawImage(c, 0, y0, img.w, y1 - y0, 0, 0, o.width, o.height);
  return o.toDataURL('image/jpeg', 0.85).split(',')[1];
}
