// Basic image processing on plain typed arrays. No dependencies.
// A "gray" image is { w, h, d: Float32Array } with values 0..255.

export function rgbaToGray(rgba, w, h) {
  const d = new Float32Array(w * h);
  for (let i = 0, j = 0; i < d.length; i++, j += 4) {
    d[i] = 0.299 * rgba[j] + 0.587 * rgba[j + 1] + 0.114 * rgba[j + 2];
  }
  return { w, h, d };
}

/** Box blur with radius r using an integral image. */
export function boxBlur(img, r) {
  const { w, h, d } = img;
  const W = w + 1;
  const integ = new Float64Array(W * (h + 1));
  for (let y = 0; y < h; y++) {
    let row = 0;
    for (let x = 0; x < w; x++) {
      row += d[y * w + x];
      integ[(y + 1) * W + x + 1] = integ[y * W + x + 1] + row;
    }
  }
  const out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const s = integ[y1 * W + x1] - integ[y0 * W + x1] - integ[y1 * W + x0] + integ[y0 * W + x0];
      out[y * w + x] = s / ((y1 - y0) * (x1 - x0));
    }
  }
  return { w, h, d: out };
}

/** Downscale by an integer factor (area average). */
export function shrink(img, f) {
  const w = Math.floor(img.w / f), h = Math.floor(img.h / f);
  const d = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let s = 0;
    for (let yy = 0; yy < f; yy++) for (let xx = 0; xx < f; xx++) s += img.d[(y * f + yy) * img.w + x * f + xx];
    d[y * w + x] = s / (f * f);
  }
  return { w, h, d };
}

function maxFilter(img, r) {
  const { w, h, d } = img;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = -Infinity;
    for (let k = Math.max(0, x - r); k <= Math.min(w - 1, x + r); k++) m = Math.max(m, d[y * w + k]);
    tmp[y * w + x] = m;
  }
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    let m = -Infinity;
    for (let k = Math.max(0, y - r); k <= Math.min(h - 1, y + r); k++) m = Math.max(m, tmp[k * w + x]);
    out[y * w + x] = m;
  }
  return { w, h, d: out };
}

/** Bilinear sample of a small image at full-size coordinates. */
function sampleUp(small, f, x, y) {
  const sx = Math.min(small.w - 1.001, Math.max(0, x / f - 0.5));
  const sy = Math.min(small.h - 1.001, Math.max(0, y / f - 0.5));
  const x0 = Math.floor(sx), y0 = Math.floor(sy), ax = sx - x0, ay = sy - y0;
  const i = y0 * small.w + x0;
  return (small.d[i] * (1 - ax) + small.d[i + 1] * ax) * (1 - ay) +
         (small.d[i + small.w] * (1 - ax) + small.d[i + small.w + 1] * ax) * ay;
}

/**
 * Even out lighting: estimate the parchment brightness (ink is dark, so a
 * local max filter removes it) and divide by it. Result: 0 = ink, ~255 = klaf.
 */
export function normalizeLight(gray, letterSize = 40) {
  const f = Math.max(2, Math.round(letterSize / 4));
  const small = shrink(gray, f);
  const bg = boxBlur(maxFilter(small, 3), 3);
  const W = gray.w, H = gray.h, sw = bg.w, bd = bg.d, gd = gray.d;
  const out = new Float32Array(W * H);
  // where each column falls in the small picture (the same for every row)
  const X0 = new Int32Array(W), AX = new Float64Array(W);
  for (let x = 0; x < W; x++) { const sx = Math.min(bg.w - 1.001, Math.max(0, x / f - 0.5)); const x0 = Math.floor(sx); X0[x] = x0; AX[x] = sx - x0; }
  for (let y = 0; y < H; y++) {
    const sy = Math.min(bg.h - 1.001, Math.max(0, y / f - 0.5));
    const y0 = Math.floor(sy), ay = sy - y0, r0 = y0 * sw, r1 = r0 + sw, o = y * W;
    for (let x = 0; x < W; x++) {
      const i = r0 + X0[x], j = r1 + X0[x], ax = AX[x];
      const v = (bd[i] * (1 - ax) + bd[i + 1] * ax) * (1 - ay) + (bd[j] * (1 - ax) + bd[j + 1] * ax) * ay;
      const b = v > 8 ? v : 8;
      const n = (gd[o + x] / b) * 235;
      out[o + x] = n < 255 ? n : 255;
    }
  }
  return { w: W, h: H, d: out };
}

export function otsu(img, step = 1) {
  const hist = new Float64Array(256);
  for (let i = 0; i < img.d.length; i += step) hist[Math.max(0, Math.min(255, img.d[i] | 0))]++;
  let total = 0, sum = 0;
  for (let i = 0; i < 256; i++) { total += hist[i]; sum += i * hist[i]; }
  let sumB = 0, wB = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += i * hist[i];
    const mB = sumB / wB, mF = (sum - sumB) / wF;
    const v = wB * wF * (mB - mF) ** 2;
    if (v > best) { best = v; t = i; }
  }
  return t;
}

/** Binary ink mask: 1 where darker than threshold. */
export function binarize(img, t) {
  const m = new Uint8Array(img.w * img.h);
  for (let i = 0; i < m.length; i++) m[i] = img.d[i] < t ? 1 : 0;
  return { w: img.w, h: img.h, d: m };
}

/**
 * 8-connected component labeling.
 * Returns { labels: Int32Array (0 = background), comps: [{id, x0,y0,x1,y1, area, sx, sy}] }
 */
export function components(mask) {
  const { w, h, d } = mask;
  const labels = new Int32Array(w * h);
  let parent = new Int32Array(1 << 16);
  let next = 1;
  const find = (a) => { while (parent[a] !== a) { parent[a] = parent[parent[a]]; a = parent[a]; } return a; };
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (!d[i]) continue;
      // the neighbours already seen: left, up, up-left, up-right
      const a = x > 0 ? labels[i - 1] : 0;
      let b = 0, c = 0, e = 0;
      if (y > 0) { b = labels[i - w]; if (x > 0) c = labels[i - w - 1]; if (x < w - 1) e = labels[i - w + 1]; }
      if (!(a | b | c | e)) {
        if (next === parent.length) { const p2 = new Int32Array(parent.length * 2); p2.set(parent); parent = p2; }
        labels[i] = next; parent[next] = next; next++;
        continue;
      }
      let m = 0x7fffffff;
      if (a && a < m) m = a; if (b && b < m) m = b; if (c && c < m) m = c; if (e && e < m) m = e;
      labels[i] = m;
      // join the groups of all the neighbours
      const rm = find(m);
      let root = rm;
      if (a && a !== m) { const r = find(a); if (r !== root) { if (r < root) { parent[root] = r; root = r; } else parent[r] = root; } }
      if (b && b !== m) { const r = find(b); if (r !== root) { if (r < root) { parent[root] = r; root = r; } else parent[r] = root; } }
      if (c && c !== m) { const r = find(c); if (r !== root) { if (r < root) { parent[root] = r; root = r; } else parent[r] = root; } }
      if (e && e !== m) { const r = find(e); if (r !== root) { if (r < root) { parent[root] = r; root = r; } else parent[r] = root; } }
    }
  }
  const remap = new Int32Array(next);
  const comps = [];
  for (let l = 1; l < next; l++) {
    const r = find(l);
    if (!remap[r]) { comps.push({ id: comps.length + 1, x0: w, y0: h, x1: -1, y1: -1, area: 0, sx: 0, sy: 0 }); remap[r] = comps.length; }
    remap[l] = remap[r];
  }
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      const i = row + x;
      if (!labels[i]) continue;
      const id = remap[labels[i]];
      labels[i] = id;
      const c = comps[id - 1];
      if (x < c.x0) c.x0 = x; if (x > c.x1) c.x1 = x;
      if (y < c.y0) c.y0 = y; if (y > c.y1) c.y1 = y;
      c.area++; c.sx += x; c.sy += y;
    }
  }
  for (const c of comps) { c.cx = c.sx / c.area; c.cy = c.sy / c.area; c.w = c.x1 - c.x0 + 1; c.h = c.y1 - c.y0 + 1; }
  return { labels, comps };
}

/** Sharpness: variance of the Laplacian (higher = sharper). */
export function sharpness(gray) {
  const { w, h, d } = gray;
  let s = 0, s2 = 0, n = 0;
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const i = y * w + x;
    const l = 4 * d[i] - d[i - 1] - d[i + 1] - d[i - w] - d[i + w];
    s += l; s2 += l * l; n++;
  }
  const m = s / n;
  return s2 / n - m * m;
}

export function brightness(gray) {
  let s = 0, bright = 0;
  for (let i = 0; i < gray.d.length; i++) { s += gray.d[i]; if (gray.d[i] > 250) bright++; }
  return { mean: s / gray.d.length, glare: bright / gray.d.length };
}

/**
 * Estimate text skew (radians) from ink pixel positions: the angle that gives the sharpest row profile.
 * Looks from (around - maxDeg) to (around + maxDeg) in steps of stepDeg.
 */
export function estimateSkew(mask, maxDeg = 6, stepDeg = 0.2, around = 0) {
  const { w, h, d } = mask;
  const stride = Math.max(1, Math.floor(Math.sqrt((w * h) / 400000)));
  let n = 0;
  for (let y = 0; y < h; y += stride) for (let x = 0; x < w; x += stride) if (d[y * w + x]) n++;
  if (n < 100) return around;
  const px = new Float32Array(n), py = new Float32Array(n);
  n = 0;
  for (let y = 0; y < h; y += stride) for (let x = 0; x < w; x += stride) if (d[y * w + x]) { px[n] = x - w / 2; py[n] = y - h / 2; n++; }
  // bins as wide as the sampling step, so the sampling grid itself does not create fake "lines"
  const size = Math.ceil(Math.hypot(w, h) / stride) + 4;
  const hist = new Float64Array(size);
  const c0 = (around * 180) / Math.PI;
  let best = -1, bestA = around;
  for (let deg = c0 - maxDeg; deg <= c0 + maxDeg + 1e-9; deg += stepDeg) {
    const a = (deg * Math.PI) / 180, sn = Math.sin(a) / stride, cs = Math.cos(a) / stride, half = size / 2;
    hist.fill(0);
    for (let i = 0; i < n; i++) hist[Math.round(py[i] * cs - px[i] * sn + half)]++;
    let v = 0;
    for (let i = 1; i < size; i++) { const dd = hist[i] - hist[i - 1]; v += dd * dd; }
    if (v > best) { best = v; bestA = a; }
  }
  return bestA;
}

/**
 * Rotate an RGBA image by -angle around its center (so text skewed by `angle` becomes level).
 * Bilinear; outside pixels are filled with the edge color.
 */
export function rotateRGBA(rgba, w, h, angle) {
  const out = new Uint8ClampedArray(w * h * 4);
  const cs = Math.cos(angle), sn = Math.sin(angle), cx = w / 2, cy = h / 2;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const dx = x - cx, dy = y - cy;
    let sx = cx + dx * cs - dy * sn, sy = cy + dx * sn + dy * cs;
    sx = Math.min(w - 1.001, Math.max(0, sx)); sy = Math.min(h - 1.001, Math.max(0, sy));
    const x0 = sx | 0, y0 = sy | 0, ax = sx - x0, ay = sy - y0;
    const i00 = (y0 * w + x0) * 4, i10 = i00 + 4, i01 = i00 + w * 4, i11 = i01 + 4, o = (y * w + x) * 4;
    for (let c = 0; c < 4; c++) {
      out[o + c] = (rgba[i00 + c] * (1 - ax) + rgba[i10 + c] * ax) * (1 - ay) + (rgba[i01 + c] * (1 - ax) + rgba[i11 + c] * ax) * ay;
    }
  }
  return out;
}

/** Chamfer (3-4) distance transform of a binary mask: distance of each ink pixel to the nearest background, in pixels. */
export function distanceTransform(mask, w, h) {
  const INF = 1e9, W = w + 2;
  const p = new Float32Array(W * (h + 2)); // one pixel of background all around
  for (let y = 0; y < h; y++) { const o = (y + 1) * W + 1, r = y * w; for (let x = 0; x < w; x++) if (mask[r + x]) p[o + x] = INF; }
  for (let y = 1; y <= h; y++) {
    const o = y * W;
    for (let x = 1; x <= w; x++) {
      const i = o + x; let v = p[i]; if (!v) continue;
      let t = p[i - 1] + 3; if (t < v) v = t;
      t = p[i - W] + 3; if (t < v) v = t;
      t = p[i - W - 1] + 4; if (t < v) v = t;
      t = p[i - W + 1] + 4; if (t < v) v = t;
      p[i] = v;
    }
  }
  for (let y = h; y >= 1; y--) {
    const o = y * W;
    for (let x = w; x >= 1; x--) {
      const i = o + x; let v = p[i]; if (!v) continue;
      let t = p[i + 1] + 3; if (t < v) v = t;
      t = p[i + W] + 3; if (t < v) v = t;
      t = p[i + W + 1] + 4; if (t < v) v = t;
      t = p[i + W - 1] + 4; if (t < v) v = t;
      p[i] = v;
    }
  }
  const d = new Float32Array(w * h);
  for (let y = 0; y < h; y++) { const o = (y + 1) * W + 1, r = y * w; for (let x = 0; x < w; x++) d[r + x] = p[o + x] / 3; }
  return d;
}

/** Zhang-Suen thinning. Returns a new Uint8Array skeleton. */
export function skeletonize(mask, w, h) {
  const W = w + 2;
  const s = new Uint8Array(W * (h + 2)); // one pixel of background all around: no edge tests
  let n = 0;
  for (let i = 0; i < w * h; i++) if (mask[i]) n++;
  let live = new Int32Array(n), del = new Int32Array(n);
  n = 0;
  for (let y = 0; y < h; y++) { const o = (y + 1) * W + 1, r = y * w; for (let x = 0; x < w; x++) if (mask[r + x]) { s[o + x] = 1; live[n++] = o + x; } }
  let changed = true;
  while (changed) {
    changed = false;
    for (let pass = 0; pass < 2; pass++) {
      let nd = 0;
      for (let k = 0; k < n; k++) {
        const i = live[k];
        const p2 = s[i - W], p3 = s[i - W + 1], p4 = s[i + 1], p5 = s[i + W + 1];
        const p6 = s[i + W], p7 = s[i + W - 1], p8 = s[i - 1], p9 = s[i - W - 1];
        const B = p2 + p3 + p4 + p5 + p6 + p7 + p8 + p9;
        if (B < 2 || B > 6) continue;
        const A = (p3 & ~p2) + (p4 & ~p3) + (p5 & ~p4) + (p6 & ~p5) + (p7 & ~p6) + (p8 & ~p7) + (p9 & ~p8) + (p2 & ~p9);
        if (A !== 1) continue;
        if (pass === 0 ? ((p2 & p4 & p6) | (p4 & p6 & p8)) : ((p2 & p4 & p8) | (p2 & p6 & p8))) continue;
        del[nd++] = i;
      }
      if (nd) {
        changed = true;
        for (let k = 0; k < nd; k++) s[del[k]] = 0;
        let m = 0; for (let k = 0; k < n; k++) if (s[live[k]]) live[m++] = live[k];
        n = m;
      }
    }
  }
  const out = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) { const o = (y + 1) * W + 1, r = y * w; for (let x = 0; x < w; x++) out[r + x] = s[o + x]; }
  return out;
}

export function median(arr) {
  if (!arr.length) return 0;
  const a = Float64Array.from(arr).sort();
  return a[a.length >> 1];
}
