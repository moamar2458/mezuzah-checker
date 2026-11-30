// The light-through check: the klaf is photographed with light BEHIND it (a window or a lamp).
// Where the klaf has a tiny hole or crack, the light comes through: a dot much brighter than the klaf around it.
// A bright dot inside or touching a letter can be a crack in the ink – the sofer looks at each one.

/**
 * rgba/w/h: the straightened klaf.
 * Returns { spots: [{ x, y, r, area, inInk, gain }], tooBright, letterH }.
 */
export function findLightSpots(rgba, w, h) {
  const n = w * h, g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = rgba[i * 4] * 0.3 + rgba[i * 4 + 1] * 0.59 + rgba[i * 4 + 2] * 0.11;
  // the klaf around each point: an average over a big square (summed-area table)
  const R = Math.max(8, Math.round(Math.max(w, h) / 70));
  const S = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += g[y * w + x]; S[(y + 1) * (w + 1) + x + 1] = S[y * (w + 1) + x + 1] + row; } }
  const bgAt = (x, y) => {
    const x0 = Math.max(0, x - R), y0 = Math.max(0, y - R), x1 = Math.min(w, x + R + 1), y1 = Math.min(h, y + R + 1);
    return (S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
  };
  const bg = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) bg[y * w + x] = bgAt(x, y);
  // ink: much darker than the klaf around it
  const ink = new Uint8Array(n);
  for (let i = 0; i < n; i++) if (g[i] < bg[i] * 0.6) ink[i] = 1;
  // light coming through: much brighter than the klaf around it
  const sorted = Float32Array.from(bg).sort();
  const klafLevel = sorted[n >> 1];
  const tooBright = klafLevel > 238; // the klaf itself is white: a dot cannot be brighter
  const hot = new Uint8Array(n);
  const mx = Math.round(w * 0.015), my = Math.round(h * 0.015);
  for (let y = my; y < h - my; y++) for (let x = mx; x < w - mx; x++) {
    const i = y * w + x, b = bg[i];
    if (g[i] > Math.max(b + Math.max(28, (255 - b) * 0.45), 150)) hot[i] = 1;
  }
  // letter height ≈ the usual height of ink pieces
  const letterH = Math.max(10, Math.round(h / 34));
  const maxA = letterH * letterH * 0.6;
  const spots = [], seen = new Uint8Array(n), stack = [];
  for (let s = 0; s < n; s++) {
    if (!hot[s] || seen[s]) continue;
    let area = 0, sx = 0, sy = 0, gain = 0, inInk = false, x0 = w, x1 = 0, y0 = h, y1 = 0;
    stack.push(s); seen[s] = 1;
    while (stack.length) {
      const p = stack.pop(), x = p % w, y = (p / w) | 0;
      area++; sx += x; sy += y; gain = Math.max(gain, g[p] - bg[p]);
      if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      for (let dy = -2; dy <= 2 && !inInk; dy++) for (let dx = -2; dx <= 2; dx++) { const q = p + dy * w + dx; if (q >= 0 && q < n && ink[q]) { inInk = true; break; } }
      for (const q of [p - 1, p + 1, p - w, p + w]) if (q >= 0 && q < n && hot[q] && !seen[q]) { seen[q] = 1; stack.push(q); }
    }
    if (area > maxA) continue; // a big bright area is the light around the klaf or a glare, not a hole
    if (x1 - x0 > letterH * 2 || y1 - y0 > letterH * 2) continue;
    spots.push({ x: sx / area, y: sy / area, r: Math.max(letterH * 0.6, Math.max(x1 - x0, y1 - y0)), area, inInk, gain: Math.round(gain) });
  }
  // the strongest first; inside a letter before the plain klaf
  spots.sort((a, b) => (b.inInk - a.inInk) || (b.gain * Math.sqrt(b.area) - a.gain * Math.sqrt(a.area)));
  return { spots: spots.slice(0, 80), tooBright, letterH, klafLevel: Math.round(klafLevel) };
}
