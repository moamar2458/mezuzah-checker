// Finding the klaf in a photo (like a document scanner) and cutting it out straight.
// Everything outside the klaf (cloth, case, table) is never checked.
import { estimateSkew } from './imageproc.js';

/** A small grey copy of the picture (longest side = side). */
function smallGray(rgba, w, h, side) {
  const s = Math.min(1, side / Math.max(w, h));
  const sw = Math.max(8, Math.round(w * s)), sh = Math.max(8, Math.round(h * s));
  const g = new Float32Array(sw * sh);
  const fx = w / sw, fy = h / sh;
  const step = Math.max(1, Math.round(Math.min(fx, fy) / 2)); // a few samples per cell are enough
  for (let y = 0; y < sh; y++) {
    const y0 = Math.floor(y * fy), y1 = Math.max(y0 + 1, Math.floor((y + 1) * fy));
    for (let x = 0; x < sw; x++) {
      const x0 = Math.floor(x * fx), x1 = Math.max(x0 + 1, Math.floor((x + 1) * fx));
      let sum = 0, n = 0;
      for (let yy = y0; yy < y1; yy += step) for (let xx = x0; xx < x1; xx += step) {
        const i = (yy * w + xx) * 4;
        sum += 0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]; n++;
      }
      g[y * sw + x] = sum / n;
    }
  }
  return { w: sw, h: sh, d: g, sx: w / sw, sy: h / sh };
}

/** Max (or min) of every pixel's neighbourhood (2r+1 square), in two passes over lines. */
function filter(img, r, useMax) {
  const { w, h, d } = img;
  const tmp = new Float32Array(w * h), out = new Float32Array(w * h);
  const n = Math.max(w, h), K = 2 * r + 1;
  const line = new Float32Array(n), L = new Float32Array(n), R = new Float32Array(n), res = new Float32Array(n);
  const sgn = useMax ? 1 : -1; // a minimum is the maximum of the negated values
  const run = (len) => {
    // running maximum from the left and from the right inside blocks of K (van Herk / Gil-Werman)
    for (let i = 0; i < len; i++) L[i] = i % K === 0 ? line[i] : (line[i] > L[i - 1] ? line[i] : L[i - 1]);
    for (let i = len - 1; i >= 0; i--) R[i] = i === len - 1 || (i + 1) % K === 0 ? line[i] : (line[i] > R[i + 1] ? line[i] : R[i + 1]);
    for (let i = 0; i < len; i++) {
      const a = i - r < 0 ? 0 : i - r, b = i + r > len - 1 ? len - 1 : i + r;
      // the window [a, b] is at most K wide: it lies in one block, or in two neighbouring blocks
      res[i] = ((a / K) | 0) === ((b / K) | 0) && a % K !== 0 ? Math.max(R[a], L[b]) : (a % K === 0 ? L[b] : Math.max(R[a], L[b]));
    }
  };
  for (let y = 0; y < h; y++) {
    const o = y * w;
    for (let x = 0; x < w; x++) line[x] = sgn * d[o + x];
    run(w);
    for (let x = 0; x < w; x++) tmp[o + x] = sgn * res[x];
  }
  for (let x = 0; x < w; x++) {
    for (let y = 0; y < h; y++) line[y] = sgn * tmp[y * w + x];
    run(h);
    for (let y = 0; y < h; y++) out[y * w + x] = sgn * res[y];
  }
  return { ...img, d: out };
}

function otsu(d) {
  const hist = new Float64Array(256);
  for (const v of d) hist[Math.max(0, Math.min(255, v | 0))]++;
  let total = 0, sum = 0;
  for (let i = 0; i < 256; i++) { total += hist[i]; sum += i * hist[i]; }
  let sumB = 0, wB = 0, best = 0, t = 128;
  for (let i = 0; i < 256; i++) {
    wB += hist[i]; if (!wB) continue;
    const wF = total - wB; if (!wF) break;
    sumB += i * hist[i];
    const v = wB * wF * (sumB / wB - (sum - sumB) / wF) ** 2;
    if (v > best) { best = v; t = i; }
  }
  return t;
}

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
function hull(pts) {
  pts.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const lo = [], up = [];
  for (const p of pts) { while (lo.length >= 2 && cross(lo[lo.length - 2], lo[lo.length - 1], p) <= 0) lo.pop(); lo.push(p); }
  for (let i = pts.length - 1; i >= 0; i--) { const p = pts[i]; while (up.length >= 2 && cross(up[up.length - 2], up[up.length - 1], p) <= 0) up.pop(); up.push(p); }
  return lo.slice(0, -1).concat(up.slice(0, -1));
}
const polyArea = (p) => { let a = 0; for (let i = 0; i < p.length; i++) { const q = p[(i + 1) % p.length]; a += p[i][0] * q[1] - q[0] * p[i][1]; } return Math.abs(a) / 2; };

/** Cut a convex outline down to its 4 main corners (drop the corner that changes the area least, again and again). */
function fourCorners(h) {
  const p = h.slice();
  while (p.length > 4) {
    let best = 0, bestA = Infinity;
    for (let i = 0; i < p.length; i++) {
      const a = Math.abs(cross(p[(i - 1 + p.length) % p.length], p[i], p[(i + 1) % p.length]));
      if (a < bestA) { bestA = a; best = i; }
    }
    p.splice(best, 1);
  }
  return p;
}

/** Order as top-left, top-right, bottom-right, bottom-left. */
function order(q) {
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const byAng = q.slice().sort((a, b) => Math.atan2(a[1] - cy, a[0] - cx) - Math.atan2(b[1] - cy, b[0] - cx));
  let k = 0; byAng.forEach((p, i) => { if (p[0] + p[1] < byAng[k][0] + byAng[k][1]) k = i; });
  return [0, 1, 2, 3].map((i) => byAng[(k + i) % 4]);
}

/**
 * A sheet inside a sheet: on a scanner with a glass plate on the klaf, the lid cannot close – the bright "sheet" found
 * is the glass, and the klaf lies inside it (brighter or darker than the glass, with glass all around it).
 * Returns the pixels of the inner sheet, or null when there is none (a klaf on a table, a klaf that fills the picture).
 */
function innerSheet(closed, parent, depth = 0) {
  const { w: W, h: H, d } = closed;
  const inP = new Uint8Array(W * H); for (const p of parent) inP[p] = 1;
  const vals = new Float32Array(parent.length); parent.forEach((p, i) => { vals[i] = d[p]; });
  const t = otsu(vals);
  let lo = 0, hi = 0, nlo = 0, nhi = 0;
  for (const v of vals) if (v > t) { hi += v; nhi++; } else { lo += v; nlo++; }
  if (!nlo || !nhi || hi / nhi - lo / nlo < 12) return null; // one even sheet
  const cls = new Uint8Array(W * H); for (const p of parent) cls[p] = d[p] > t ? 2 : 1;
  const lab = new Int32Array(W * H);
  const cand = []; let core = null; // core: almost all of the outer sheet (its dark edge peeled off) – look inside it again
  for (const s of parent) {
    if (lab[s]) continue;
    const c = cls[s], stack = [s], px = []; lab[s] = s + 1;
    let border = false;
    while (stack.length) {
      const q = stack.pop(); px.push(q);
      const x = q % W, y = (q / W) | 0;
      for (const [nx, ny] of [[x - 1, y], [x + 1, y], [x, y - 1], [x, y + 1]]) {
        if (nx < 0 || ny < 0 || nx >= W || ny >= H) { border = true; continue; }
        const n = ny * W + nx;
        if (!inP[n]) { border = true; continue; } // touches the edge of the outer sheet: that is the glass, not the klaf
        if (!lab[n] && cls[n] === c) { lab[n] = s + 1; stack.push(n); }
      }
    }
    if (px.length > parent.length * 0.92) { if (!core || px.length > core.length) core = px; continue; }
    if (border || px.length < parent.length * 0.15) continue;
    cand.push(px);
  }
  // the biggest part that is a real sheet: it fills its outline (the glass around the klaf is a ring; stains are no sheet)
  cand.sort((a, b) => b.length - a.length);
  for (const px of cand) {
    const left = new Int32Array(H).fill(-1), right = new Int32Array(H).fill(-1);
    for (const p of px) { const x = p % W, y = (p / W) | 0; if (left[y] < 0 || x < left[y]) left[y] = x; if (x > right[y]) right[y] = x; }
    const pts = []; for (let y = 0; y < H; y++) if (left[y] >= 0) pts.push([left[y], y], [right[y] + 1, y], [left[y], y + 1], [right[y] + 1, y + 1]);
    const hl = hull(pts), hA = polyArea(hl);
    if (px.length >= hA * 0.85 && polyArea(fourCorners(hl)) >= hA * 0.9) { px.dark = cls[px[0]] === 1; return px; } // dark: the klaf is darker than the glass
  }
  // glass with a darker edge or shadow: peel the edge and look again (a few layers at most)
  return core && depth < 3 ? innerSheet(closed, core, depth + 1) : null;
}

/**
 * Find the klaf: the large bright sheet in the picture (the letters are erased first, so the sheet is one even area).
 * Returns { quad: [[x,y] ×4] (top-left, top-right, bottom-right, bottom-left, in picture pixels), full, cover } or null.
 * full = the klaf fills the whole picture (or cannot be told apart from what is around it).
 */
export function findKlaf(rgba, w, h, side = 240, fine = 900) {
  const sm = smallGray(rgba, w, h, side);
  const r = Math.max(2, Math.round(Math.max(sm.w, sm.h) / 80));
  const closed = filter(filter(sm, r, true), r, false); // erase thin dark letters
  const t = otsu(closed.d);
  const W = sm.w, H = sm.h, N = W * H;
  const fullQuad = { quad: [[0, 0], [w, 0], [w, h], [0, h]], full: true, cover: 1 };
  let lo = 0, hi = 0, nlo = 0, nhi = 0;
  for (const v of closed.d) if (v > t) { hi += v; nhi++; } else { lo += v; nlo++; }
  if (!nlo || !nhi || hi / nhi - lo / nlo < 25) return fullQuad; // one even surface: the klaf fills the picture
  // bright connected areas; keep the biggest one, preferring the middle of the picture
  const lab = new Int32Array(N);
  let best = null;
  for (let s = 0; s < N; s++) {
    if (lab[s] || closed.d[s] <= t) continue;
    const id = s + 1, stack = [s], px = []; lab[s] = id;
    let edge = 0;
    while (stack.length) {
      const p = stack.pop(); px.push(p);
      const x = p % W, y = (p / W) | 0;
      if (x === 0 || y === 0 || x === W - 1 || y === H - 1) edge++;
      if (x > 0 && !lab[p - 1] && closed.d[p - 1] > t) { lab[p - 1] = id; stack.push(p - 1); }
      if (x < W - 1 && !lab[p + 1] && closed.d[p + 1] > t) { lab[p + 1] = id; stack.push(p + 1); }
      if (y > 0 && !lab[p - W] && closed.d[p - W] > t) { lab[p - W] = id; stack.push(p - W); }
      if (y < H - 1 && !lab[p + W] && closed.d[p + W] > t) { lab[p + W] = id; stack.push(p + W); }
    }
    let cx = 0, cy = 0; for (const p of px) { cx += p % W; cy += (p / W) | 0; }
    cx /= px.length; cy /= px.length;
    const off = Math.hypot(cx / W - 0.5, cy / H - 0.5);
    const score = px.length * (1 - off);
    if (!best || score > best.score) best = { px, score, edge };
  }
  if (!best || best.px.length < N * 0.06) return null;
  // a klaf under a glass plate: the bright sheet is the glass – the klaf is the sheet inside it
  const inner = innerSheet(closed, best.px);
  if (inner) best = { px: inner, score: best.score, edge: 0, glass: true, dark: !!inner.dark };
  // its outline (row ends are enough for a convex outline)
  const left = new Int32Array(H).fill(-1), right = new Int32Array(H).fill(-1);
  for (const p of best.px) { const x = p % W, y = (p / W) | 0; if (left[y] < 0 || x < left[y]) left[y] = x; if (x > right[y]) right[y] = x; }
  const pts = [];
  for (let y = 0; y < H; y++) if (left[y] >= 0) { pts.push([left[y], y], [right[y] + 1, y], [left[y], y + 1], [right[y] + 1, y + 1]); }
  const hl = hull(pts);
  const hullA = polyArea(hl);
  if (hullA > N * 0.9) return fullQuad;
  if (best.px.length < hullA * 0.8) return null; // not a sheet shape (a crumpled cloth, scattered light)
  const q4 = order(fourCorners(hl));
  if (polyArea(q4) < hullA * 0.9) return null;
  const rough = q4.map(([x, y]) => [x * sm.sx, y * sm.sy]);
  // the rough corners come from a small picture: find the real edges of the klaf on a bigger one
  let quad = rough;
  try { quad = refineEdges(rgba, w, h, rough, fine, !!best.glass, !!best.dark) || rough; } catch { /* keep the rough corners */ }
  quad = quad.map(([x, y]) => [Math.min(w, Math.max(0, x)), Math.min(h, Math.max(0, y))]);
  return { quad, full: false, cover: polyArea(quad) / (w * h), refined: quad !== rough, glass: !!best.glass };
}

let EXPAND = 0.004; // the frame is put this much (part of the picture size) outside the found edge
export const setExpand = (v) => { EXPAND = v; };

/** Bilinear value of a small grey picture at (x, y); null outside. */
function at(img, x, y) {
  if (x < 0 || y < 0 || x > img.w - 1.001 || y > img.h - 1.001) return null;
  const x0 = x | 0, y0 = y | 0, fx = x - x0, fy = y - y0, i = y0 * img.w + x0, d = img.d;
  return (d[i] * (1 - fx) + d[i + 1] * fx) * (1 - fy) + (d[i + img.w] * (1 - fx) + d[i + img.w + 1] * fx) * fy;
}

/** Straight line through points (total least squares), dropping points far from it. Returns { px, py, dx, dy } or null. */
function fitLine(pts) {
  let use = pts;
  let L = null;
  for (let it = 0; it < 3; it++) {
    if (use.length < 6) return L;
    let mx = 0, my = 0; for (const [x, y] of use) { mx += x; my += y; } mx /= use.length; my /= use.length;
    let sxx = 0, syy = 0, sxy = 0; for (const [x, y] of use) { sxx += (x - mx) ** 2; syy += (y - my) ** 2; sxy += (x - mx) * (y - my); }
    const ang = 0.5 * Math.atan2(2 * sxy, sxx - syy);
    L = { px: mx, py: my, dx: Math.cos(ang), dy: Math.sin(ang) };
    const res = pts.map(([x, y]) => Math.abs((x - L.px) * L.dy - (y - L.py) * L.dx));
    const sorted = res.slice().sort((a, b) => a - b);
    const lim = Math.max(1.2, sorted[Math.floor(sorted.length / 2)] * 2.5);
    use = pts.filter((p, i) => res[i] <= lim);
  }
  return L;
}
function meet(a, b) {
  const den = a.dx * b.dy - a.dy * b.dx;
  if (Math.abs(den) < 1e-6) return null;
  const t = ((b.px - a.px) * b.dy - (b.py - a.py) * b.dx) / den;
  return [a.px + a.dx * t, a.py + a.dy * t];
}

/**
 * The real edge of the klaf near each rough side: walking across the side, the place where the (letter-free) picture
 * drops most from klaf to background. A straight line is fitted through those places on each side,
 * and the corners are where the lines meet – so a crooked or bumpy outline still gives the true four corners.
 */
function refineEdges(rgba, w, h, rough, fineSide, near = false, dark = false) {
  const fm = smallGray(rgba, w, h, Math.min(Math.max(w, h), fineSide));
  const r = Math.max(2, Math.round(Math.max(fm.w, fm.h) / 150));
  const cl = filter(filter(fm, r, true), r, false); // letters erased, the klaf edge kept
  const q = rough.map(([x, y]) => [x / fm.sx, y / fm.sy]);
  const cx = q.reduce((s, p) => s + p[0], 0) / 4, cy = q.reduce((s, p) => s + p[1], 0) / 4;
  const R = Math.max(6, 0.05 * Math.max(fm.w, fm.h));
  const lines = [];
  for (let i = 0; i < 4; i++) {
    const A = q[i], B = q[(i + 1) % 4];
    const len = Math.hypot(B[0] - A[0], B[1] - A[1]);
    let nx = -(B[1] - A[1]) / len, ny = (B[0] - A[0]) / len;
    const mx = (A[0] + B[0]) / 2, my = (A[1] + B[1]) / 2;
    if ((mx - cx) * nx + (my - cy) * ny < 0) { nx = -nx; ny = -ny; } // point outwards
    const pts = [];
    const N = 60;
    for (let k = 0; k < N; k++) {
      const t = 0.08 + (0.84 * k) / (N - 1);
      const px = A[0] + (B[0] - A[0]) * t, py = A[1] + (B[1] - A[1]) * t;
      let best = 0, bestS = null;
      const drops = [];
      for (let s = -R; s <= R; s += 0.5) {
        const inn = at(cl, px + nx * (s - 2), py + ny * (s - 2)), out = at(cl, px + nx * (s + 2), py + ny * (s + 2));
        // the edge of the klaf: brighter inside – or, a cream klaf on bright glass, darker inside
        drops.push(inn === null || out === null ? null : dark ? out - inn : inn - out);
        if (inn === null || out === null) continue;
        const drop = dark ? out - inn : inn - out;
        if (drop > best) { best = drop; bestS = s; }
      }
      // under a glass plate the glass edge is a stronger edge close by: take the klaf edge nearest the rough line
      if (near) {
        let nb = null;
        drops.forEach((v, j) => {
          if (v === null || v < 14) return;
          const prev = drops[j - 1] ?? -Infinity, next = drops[j + 1] ?? -Infinity;
          if (v < prev || v < next) return; // only the top of an edge
          const sj = -R + j * 0.5;
          if (!nb || Math.abs(sj) < Math.abs(nb.s)) nb = { s: sj, v };
        });
        if (nb) { best = nb.v; bestS = nb.s; }
      }
      if (bestS !== null && best >= 14) pts.push([px + nx * bestS, py + ny * bestS]);
    }
    // a side that runs along the picture border (klaf cut off by the photo) keeps its rough line
    lines.push(pts.length >= 15 ? fitLine(pts) : null);
    if (!lines[i]) lines[i] = { px: A[0], py: A[1], dx: (B[0] - A[0]) / len, dy: (B[1] - A[1]) / len };
  }
  const corners = [];
  for (let i = 0; i < 4; i++) { const c = meet(lines[(i + 3) % 4], lines[i]); if (!c) return null; corners.push(c); }
  // a little outside the edge, so the whole klaf is in the frame
  const ex = corners.map(([x, y]) => { const dx = x - cx, dy = y - cy, L = Math.hypot(dx, dy) || 1; const k = (EXPAND * Math.max(fm.w, fm.h)) / L; return [(x + dx * k) * fm.sx, (y + dy * k) * fm.sy]; });
  // sanity: the refined shape must stay close to the rough one
  const a0 = polyArea(rough), a1 = polyArea(ex), diag = Math.hypot(w, h);
  if (a1 < a0 * 0.8 || a1 > a0 * 1.35) return null;
  if (ex.some((p, i) => Math.hypot(p[0] - rough[i][0], p[1] - rough[i][1]) > 0.08 * diag)) return null;
  if (cross(ex[0], ex[1], ex[2]) <= 0 || cross(ex[1], ex[2], ex[3]) <= 0 || cross(ex[2], ex[3], ex[0]) <= 0 || cross(ex[3], ex[0], ex[1]) <= 0) return null;
  return ex;
}

/** The perspective map from the output rectangle (ow × oh) to the quad in the picture. */
export function homography(quad, ow, oh) {
  const src = [[0, 0], [ow, 0], [ow, oh], [0, oh]];
  const A = [], b = [];
  for (let i = 0; i < 4; i++) {
    const [x, y] = src[i], [u, v] = quad[i];
    A.push([x, y, 1, 0, 0, 0, -u * x, -u * y]); b.push(u);
    A.push([0, 0, 0, x, y, 1, -v * x, -v * y]); b.push(v);
  }
  const n = 8, M = A.map((row, i) => [...row, b[i]]);
  for (let c = 0; c < n; c++) {
    let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(M[r][c]) > Math.abs(M[p][c])) p = r;
    [M[c], M[p]] = [M[p], M[c]];
    for (let r = 0; r < n; r++) if (r !== c) { const f = M[r][c] / M[c][c]; for (let k = c; k <= n; k++) M[r][k] -= f * M[c][k]; }
  }
  return M.map((row, i) => row[n] / row[i]);
}

/**
 * Cut the quad out of the picture and make it a straight, level rectangle – in one step, so the picture is
 * sampled only once and stays sharp.
 *   maxSide  the longest side of the result
 *   opt.angle   the writing is turned by this much (radians): the result is turned back, so the lines are level
 *   opt.border / opt.borderFrac  a band along the edge (pixels / part of the longest side) painted like the klaf (opt.paper, 0..255)
 *   opt.gray    also return the grey picture (Float32Array) used for checking
 * A picture much bigger than the result (a 1200 dpi scan) is averaged down (2×2, 3×3…) instead of skipping pixels,
 * so thin lines do not break up – and the result is the same in every browser.
 * Returns { rgba, w, h, gray?, scale } (scale = result pixels per picture pixel).
 */
export function warpQuad(rgba, w, h, quad, maxSide = 3200, opt = {}) {
  const d = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);
  const qw = Math.max(d(quad[0], quad[1]), d(quad[3], quad[2]));
  const qh = Math.max(d(quad[0], quad[3]), d(quad[1], quad[2]));
  let s = Math.min(1, maxSide / Math.max(qw, qh));
  const f = Math.max(1, Math.ceil(1 / s / 1.25 - 1e-9)); // samples per result pixel, each way
  if (f > 1) s = Math.min(s, 1 / f);
  const ow = Math.max(8, Math.round(qw * s)), oh = Math.max(8, Math.round(qh * s));
  const [a, b, c, dd, e, ff, g, hh] = homography(quad, ow, oh);
  const out = new Uint8ClampedArray(ow * oh * 4);
  const gray = opt.gray ? new Float32Array(ow * oh) : null;
  const ang = opt.angle || 0, cs = Math.cos(ang), sn = Math.sin(ang), cx = ow / 2, cy = oh / 2;
  const B = opt.border || (opt.borderFrac ? Math.max(3, Math.round(Math.max(ow, oh) * opt.borderFrac)) : 0), paper = opt.paper === undefined ? 255 : opt.paper;
  const wm = w - 1.001, hm = h - 1.001, w4 = w * 4;
  const inv = 1 / (f * f);
  const offs = new Float64Array(f); for (let k = 0; k < f; k++) offs[k] = (k + 0.5) / f - 0.5;
  for (let y = 0; y < oh; y++) {
    const o0 = y * ow;
    for (let x = 0; x < ow; x++) {
      // this result pixel, turned around the middle of the result
      const dx = x + 0.5 - cx, dy = y + 0.5 - cy;
      let xc = cx + dx * cs - dy * sn, yc = cy + dx * sn + dy * cs;
      const o = (o0 + x) * 4;
      if (B && (xc < B || yc < B || xc > ow - B || yc > oh - B)) {
        out[o] = out[o + 1] = out[o + 2] = paper; out[o + 3] = 255;
        if (gray) gray[o0 + x] = paper;
        continue;
      }
      if (xc < 0) xc = 0; else if (xc > ow) xc = ow;
      if (yc < 0) yc = 0; else if (yc > oh) yc = oh;
      // where this pixel falls in the picture
      const iz = 1 / (g * xc + hh * yc + 1);
      const U = (a * xc + b * yc + c) * iz, V = (dd * xc + e * yc + ff) * iz;
      let r0 = 0, g0 = 0, b0 = 0;
      if (f === 1) {
        let u = U - 0.5, v = V - 0.5;
        if (u < 0) u = 0; else if (u > wm) u = wm;
        if (v < 0) v = 0; else if (v > hm) v = hm;
        const x0 = u | 0, y0 = v | 0, fx = u - x0, fy = v - y0;
        const i = (y0 * w + x0) * 4, j = i + w4;
        const w00 = (1 - fx) * (1 - fy), w10 = fx * (1 - fy), w01 = (1 - fx) * fy, w11 = fx * fy;
        r0 = rgba[i] * w00 + rgba[i + 4] * w10 + rgba[j] * w01 + rgba[j + 4] * w11;
        g0 = rgba[i + 1] * w00 + rgba[i + 5] * w10 + rgba[j + 1] * w01 + rgba[j + 5] * w11;
        b0 = rgba[i + 2] * w00 + rgba[i + 6] * w10 + rgba[j + 2] * w01 + rgba[j + 6] * w11;
      } else {
        // the average of f × f places inside this result pixel. Inside one pixel the map is (nearly) a straight
        // one: how far the picture moves for one result pixel to the right (Ux, Vx) and one down (Uy, Vy).
        const ax = (a - g * U) * iz, ay = (b - hh * U) * iz, bx = (dd - g * V) * iz, by = (e - hh * V) * iz;
        const Ux = ax * cs + ay * sn, Vx = bx * cs + by * sn, Uy = ay * cs - ax * sn, Vy = by * cs - bx * sn;
        const safe = U > f + 2 && V > f + 2 && U < w - f - 2 && V < h - f - 2;
        for (let sy = 0; sy < f; sy++) {
          const oy = offs[sy], ub = U + oy * Uy, vb = V + oy * Vy;
          for (let sx = 0; sx < f; sx++) {
            const ox = offs[sx];
            let u = (ub + ox * Ux) | 0, v = (vb + ox * Vx) | 0;
            if (!safe) { if (u < 0) u = 0; else if (u > w - 1) u = w - 1; if (v < 0) v = 0; else if (v > h - 1) v = h - 1; }
            const i = (v * w + u) * 4;
            r0 += rgba[i]; g0 += rgba[i + 1]; b0 += rgba[i + 2];
          }
        }
        r0 *= inv; g0 *= inv; b0 *= inv;
      }
      out[o] = r0; out[o + 1] = g0; out[o + 2] = b0; out[o + 3] = 255;
      if (gray) gray[o0 + x] = 0.299 * r0 + 0.587 * g0 + 0.114 * b0;
    }
  }
  return { rgba: out, w: ow, h: oh, gray, scale: s };
}

/**
 * Where the writing is, on a quick low-resolution look at the whole scanner glass: the biggest dense block of ink.
 * It does not need the edge of the klaf, so it also works under a glass plate, on a white or a cream klaf, with the
 * lid closed (white around) or open (black around). Lines (the edge of a glass plate, of the lid) are thin and are
 * not a block. rgba: the picture (w × h); pxPerMm: its pixels per millimetre.
 * Returns { x0, y0, x1, y1 } in pixels, or null.
 */
export function textBlock(rgba, w, h, pxPerMm) {
  const n = w * h, g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = rgba[i * 4] * 0.3 + rgba[i * 4 + 1] * 0.59 + rgba[i * 4 + 2] * 0.11;
  // the local brightness (about 6 mm around): ink is clearly darker than the klaf right around it
  const W1 = w + 1, sum = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += g[y * w + x]; sum[(y + 1) * W1 + x + 1] = sum[y * W1 + x + 1] + row; } }
  const r = Math.max(3, Math.round(6 * pxPerMm));
  const cell = Math.max(2, Math.round(2.5 * pxPerMm)); // a cell of about 2.5 mm
  const cw = Math.ceil(w / cell), ch = Math.ceil(h / cell), dark = new Uint16Array(cw * ch);
  const edge = Math.round(2 * pxPerMm); // the dark rim of the glass itself
  for (let y = edge; y < h - edge; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = edge; x < w - edge; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const mean = (sum[y1 * W1 + x1] - sum[y0 * W1 + x1] - sum[y1 * W1 + x0] + sum[y0 * W1 + x0]) / ((y1 - y0) * (x1 - x0));
      const v = g[y * w + x];
      if (v < mean * 0.72 && mean - v > 25) dark[((y / cell) | 0) * cw + ((x / cell) | 0)]++;
    }
  }
  const ink = new Uint8Array(cw * ch), need = Math.max(2, cell * cell * 0.06);
  for (let i = 0; i < ink.length; i++) ink[i] = dark[i] >= need ? 1 : 0;
  // join the letters of a word, the words of a line and the lines (gaps of a few mm)
  const grow = 2, near = new Uint8Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) {
    if (!ink[y * cw + x]) continue;
    for (let dy = -grow; dy <= grow; dy++) for (let dx = -grow; dx <= grow; dx++) {
      const yy = y + dy, xx = x + dx;
      if (yy >= 0 && yy < ch && xx >= 0 && xx < cw) near[yy * cw + xx] = 1;
    }
  }
  const seen = new Int32Array(cw * ch).fill(-1);
  let best = null;
  for (let s = 0; s < near.length; s++) {
    if (!near[s] || seen[s] >= 0) continue;
    const st = [s]; seen[s] = s;
    let cnt = 0, bx0 = cw, by0 = ch, bx1 = -1, by1 = -1;
    while (st.length) {
      const i = st.pop(), x = i % cw, y = (i / cw) | 0;
      if (ink[i]) { cnt++; if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; }
      for (const j of [i - 1, i + 1, i - cw, i + cw]) {
        if (j < 0 || j >= near.length || seen[j] >= 0 || !near[j]) continue;
        if ((j === i - 1 && x === 0) || (j === i + 1 && x === cw - 1)) continue;
        seen[j] = s; st.push(j);
      }
    }
    if (bx1 < 0) continue;
    const bw = bx1 - bx0 + 1, bh = by1 - by0 + 1, fill = cnt / (bw * bh);
    // writing: at least about 2.5 cm each way, and a block (not a thin line)
    if (bw * cell < 25 * pxPerMm || bh * cell < 25 * pxPerMm || fill < 0.2) continue;
    if (!best || cnt > best.cnt) best = { cnt, x0: bx0 * cell, y0: by0 * cell, x1: Math.min(w, (bx1 + 1) * cell), y1: Math.min(h, (by1 + 1) * cell) };
  }
  return best && { x0: best.x0, y0: best.y0, x1: best.x1, y1: best.y1 };
}

/** Ink: pixels clearly darker than the klaf right around them (a square of radius r). Returns a 0/1 mask. */
function inkMask(g, w, h, r) {
  const W1 = w + 1, sum = new Float64Array(W1 * (h + 1));
  for (let y = 0; y < h; y++) { let row = 0; for (let x = 0; x < w; x++) { row += g[y * w + x]; sum[(y + 1) * W1 + x + 1] = sum[y * W1 + x + 1] + row; } }
  const m = new Uint8Array(w * h);
  for (let y = 0; y < h; y++) {
    const y0 = Math.max(0, y - r), y1 = Math.min(h, y + r + 1);
    for (let x = 0; x < w; x++) {
      const x0 = Math.max(0, x - r), x1 = Math.min(w, x + r + 1);
      const mean = (sum[y1 * W1 + x1] - sum[y0 * W1 + x1] - sum[y1 * W1 + x0] + sum[y0 * W1 + x0]) / ((y1 - y0) * (x1 - x0));
      const v = g[y * w + x];
      if (v < mean * 0.78 && mean - v > 22) m[y * w + x] = 1;
    }
  }
  return m;
}

/** The run of a profile that holds the most (parts above `min`, joined over gaps up to `gap`): [first, last] or null. */
function mainRun(prof, min, gap) {
  let best = null, cur = null;
  for (let i = 0; i <= prof.length; i++) {
    const on = i < prof.length && prof[i] > min;
    if (on) {
      if (cur && i - cur.b - 1 <= gap) { cur.b = i; cur.sum += prof[i]; } else { if (cur && (!best || cur.sum > best.sum)) best = cur; cur = { a: i, b: i, sum: prof[i] }; }
    }
  }
  if (cur && (!best || cur.sum > best.sum)) best = cur;
  return best && [best.a, best.b];
}

/**
 * A scan: where the klaf lies on it, as a turned rectangle – also when it lies crooked on the glass, and under a glass
 * plate, where its edge is too faint for findKlaf. The lines of writing give the angle (they run along the klaf's
 * edges); from the block of writing outward, the klaf's edge is where the brightness changes (the glass plate, the lid,
 * or the shadow of the edge). When no edge is seen, a wide margin is kept – a letter is never cut off.
 * rgba: the scan (w × h; a copy of about 1400 pixels is enough); pxPerMm: its pixels per millimetre.
 * Returns { angle (radians, as estimateSkew), cx, cy, w, h, edges } in its pixels, or null when there is no writing.
 */
export function scanKlafRect(rgba, w, h, pxPerMm) {
  const n = w * h, g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = rgba[i * 4] * 0.299 + rgba[i * 4 + 1] * 0.587 + rgba[i * 4 + 2] * 0.114;
  const tb = textBlock(rgba, w, h, pxPerMm);
  if (!tb) return null;
  const ink = inkMask(g, w, h, Math.max(2, Math.round(1.5 * pxPerMm)));
  // the angle of the lines: only the ink of the block of writing (not the edge of the glass or of the lid)
  const pad = Math.round(3 * pxPerMm);
  const bx0 = Math.max(0, tb.x0 - pad), by0 = Math.max(0, tb.y0 - pad), bx1 = Math.min(w, tb.x1 + pad), by1 = Math.min(h, tb.y1 + pad);
  const m = new Uint8Array(n);
  for (let y = by0; y < by1; y++) for (let x = bx0; x < bx1; x++) m[y * w + x] = ink[y * w + x];
  const mm = { w, h, d: m };
  let a = estimateSkew(mm, 30, 0.5);
  a = estimateSkew(mm, 0.6, 0.1, a);
  a = estimateSkew(mm, 0.12, 0.02, a);
  const cs = Math.cos(a), sn = Math.sin(a), cx = w / 2, cy = h / 2;
  // turned picture (u along the lines, v down the lines), big enough for all of the scan
  const RW = Math.ceil(Math.abs(w * cs) + Math.abs(h * sn)) + 2, RH = Math.ceil(Math.abs(w * sn) + Math.abs(h * cs)) + 2;
  const R = new Float32Array(RW * RH).fill(-1), RI = new Uint8Array(RW * RH);
  for (let j = 0; j < RH; j++) {
    const v = j - RH / 2;
    for (let i = 0; i < RW; i++) {
      const u = i - RW / 2;
      const x = Math.round(cx + u * cs - v * sn), y = Math.round(cy + u * sn + v * cs);
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      R[j * RW + i] = g[y * w + x]; RI[j * RW + i] = m[y * w + x];
    }
  }
  // the block of writing, now level: rows and columns with ink (gaps between lines and words are joined)
  const rows = new Float32Array(RH), cols = new Float32Array(RW);
  for (let j = 0; j < RH; j++) for (let i = 0; i < RW; i++) if (RI[j * RW + i]) { rows[j]++; cols[i]++; }
  const rmax = Math.max(...rows), cmax = Math.max(...cols);
  const gap = Math.round(6 * pxPerMm);
  const rr = mainRun(rows, rmax * 0.05, gap), cc = mainRun(cols, cmax * 0.05, gap);
  if (!rr || !cc) return null;
  let [v0, v1] = rr, [u0, u1] = cc;
  // the klaf's own brightness: inside the writing, most of it is klaf
  const inside = [];
  for (let j = v0; j <= v1; j += 2) for (let i = u0; i <= u1; i += 2) { const val = R[j * RW + i]; if (val >= 0) inside.push(val); }
  inside.sort((p, q) => p - q);
  const paper = inside[Math.floor(inside.length * 0.8)] || 0;
  // from the writing outward: the first place where the brightness is no longer the klaf's (two lines in a row)
  const far = Math.round(25 * pxPerMm), margin = Math.round(1 * pxPerMm), wide = Math.round(8 * pxPerMm);
  const diff = Math.max(9, paper * 0.05);
  const level = (vals) => { const ok = vals.filter((x) => x >= 0); if (ok.length < vals.length * 0.5) return null; ok.sort((p, q) => p - q); return ok[ok.length >> 1]; };
  const lineAt = (side, k) => {
    const out = [];
    if (side === 'top' || side === 'bottom') { const a0 = u0 + Math.round((u1 - u0) * 0.1), a1 = u1 - Math.round((u1 - u0) * 0.1); for (let i = a0; i <= a1; i += 2) out.push(R[k * RW + i]); }
    else { const a0 = v0 + Math.round((v1 - v0) * 0.1), a1 = v1 - Math.round((v1 - v0) * 0.1); for (let j = a0; j <= a1; j += 2) out.push(R[j * RW + k]); }
    return level(out);
  };
  const edges = {};
  const walk = (side, from, step, limit) => {
    let run = 0;
    for (let s = 1; s <= far; s++) {
      const k = from + step * s;
      if (k < 0 || k >= limit) { edges[side] = 'picture'; return from + step * (s - 1); }
      const lv = lineAt(side, k);
      if (lv === null) { edges[side] = 'picture'; return from + step * (s - 1); }
      if (Math.abs(lv - paper) > diff) { if (++run >= 2) { edges[side] = 'found'; return k - step + step * margin; } } else run = 0;
    }
    edges[side] = 'margin'; return from + step * wide;
  };
  const top = walk('top', v0, -1, RH), bottom = walk('bottom', v1, 1, RH), left = walk('left', u0, -1, RW), right = walk('right', u1, 1, RW);
  const uc = (left + right) / 2 - RW / 2, vc = (top + bottom) / 2 - RH / 2;
  return { angle: a, cx: cx + uc * cs - vc * sn, cy: cy + uc * sn + vc * cs, w: right - left + 1, h: bottom - top + 1, edges, paper };
}
