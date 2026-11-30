// "Photograph in parts": the mezuzah is taken in 3–4 photos, top to bottom, each one with a line or two of the one
// before it. Here they are joined into one picture with plain image code (no AI):
//   1. the top strip of each photo is looked for in the bottom of the photo above it (normalized correlation,
//      a few sizes, because the phone is never at exactly the same height);
//   2. the photos are drawn one under the other, and each join is cut along the emptiest row between two lines,
//      so no letter is cut in half;
//   3. each join gets a score. A weak or doubtful match (it could also fit one line higher or lower) is marked,
//      because that is how a line shows twice or goes missing. Qwen then looks at the joins too (app.js).

const COARSE = 240, FINE = 900;

/** Grey picture of `img` at width W, with the slow light changes taken away (only the ink is left). */
function inkMap(img, W) {
  const w = Math.max(8, Math.round(W)), h = Math.max(8, Math.round((img.height * w) / img.width));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const x = c.getContext('2d', { willReadFrequently: true });
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
  x.drawImage(img, 0, 0, w, h);
  const d = x.getImageData(0, 0, w, h).data, n = w * h, g = new Float32Array(n);
  for (let i = 0; i < n; i++) g[i] = d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11;
  // minus a blurred copy (box of about one letter): the paper and light become 0, the ink stands out
  const R = Math.max(2, Math.round(w / 40)), S = new Float64Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) { let row = 0; for (let xx = 0; xx < w; xx++) { row += g[y * w + xx]; S[(y + 1) * (w + 1) + xx + 1] = S[y * (w + 1) + xx + 1] + row; } }
  const out = new Float32Array(n);
  for (let y = 0; y < h; y++) for (let xx = 0; xx < w; xx++) {
    const x0 = Math.max(0, xx - R), y0 = Math.max(0, y - R), x1 = Math.min(w, xx + R + 1), y1 = Math.min(h, y + R + 1);
    const m = (S[y1 * (w + 1) + x1] - S[y0 * (w + 1) + x1] - S[y1 * (w + 1) + x0] + S[y0 * (w + 1) + x0]) / ((x1 - x0) * (y1 - y0));
    out[y * w + xx] = g[y * w + xx] - m;
  }
  return { g: out, w, h };
}

/** Correlation of template t (tw×th, taken every `st` pixels) with picture a at (x, y). */
function ncc(a, t, x, y, st) {
  let sa = 0, saa = 0, sat = 0, n = 0;
  for (let j = 0; j < t.h; j += st) {
    const ar = (y + j) * a.w + x, tr = j * t.w;
    for (let i = 0; i < t.w; i += st) { const av = a.g[ar + i], tv = t.g[tr + i]; sa += av; saa += av * av; sat += av * tv; n++; }
  }
  const tm = t.mean[st], ts = t.sd[st];
  const am = sa / n, as = Math.sqrt(Math.max(1e-6, saa / n - am * am));
  return (sat / n - am * tm) / (as * ts);
}
function template(b, x0, y0, tw, th) {
  const g = new Float32Array(tw * th);
  for (let j = 0; j < th; j++) for (let i = 0; i < tw; i++) g[j * tw + i] = b.g[(y0 + j) * b.w + x0 + i];
  const t = { g, w: tw, h: th, mean: {}, sd: {} };
  for (const st of [1, 2, 3]) {
    let s = 0, ss = 0, n = 0;
    for (let j = 0; j < th; j += st) for (let i = 0; i < tw; i += st) { const v = g[j * tw + i]; s += v; ss += v * v; n++; }
    t.mean[st] = s / n; t.sd[st] = Math.sqrt(Math.max(1e-6, ss / n - (s / n) ** 2));
  }
  return t;
}

/**
 * Where does the top of `B` sit on `A`? Returns { s, dx, dy, score, second } in A's pixels (A at its own size):
 * B drawn at scale s·(wA/wB) with its top-left corner at (dx, dy) of A.
 */
function matchPair(A, B) {
  const scales = [0.9, 0.93, 0.96, 1, 1.04, 1.07, 1.1];
  const a = inkMap(A, COARSE);
  let best = { score: -2 }; const byY = new Map();
  for (const s of scales) {
    const b = inkMap(B, COARSE * s);
    const tw = Math.round(b.w * 0.8), th = Math.max(12, Math.round(b.h * 0.12));
    const bx0 = Math.round(b.w * 0.1), by0 = Math.max(1, Math.round(b.h * 0.03));
    if (th >= a.h * 0.6 || tw >= a.w) continue;
    const t = template(b, bx0, by0, tw, th);
    const cx = Math.round((a.w - b.w) / 2) + bx0, span = Math.round(a.w * 0.08);
    for (let y = Math.round(a.h * 0.2); y <= a.h - th; y += 1) {
      for (let x = Math.max(0, cx - span); x <= Math.min(a.w - tw, cx + span); x += 2) {
        const v = ncc(a, t, x, y, 2);
        if (v > (byY.get(y) ?? -2)) byY.set(y, v);
        if (v > best.score) best = { score: v, s, x, y, bx0, by0, th };
      }
    }
  }
  if (best.score < -1) return null;
  // the best other place, at least half a strip higher or lower: if it is almost as good, a line may be doubled or missing
  let second = -2;
  for (const [y, v] of byY) if (Math.abs(y - best.y) > best.th * 0.5 && v > second) second = v;
  // finer, around the best place
  const f = FINE / COARSE, a2 = inkMap(A, FINE);
  let fine = { score: -2 };
  for (const ds of [-0.01, 0, 0.01]) {
    const s = best.s + ds, b = inkMap(B, FINE * s);
    const tw = Math.round(b.w * 0.8), th = Math.max(20, Math.round(b.h * 0.12));
    const bx0 = Math.round(b.w * 0.1), by0 = Math.max(1, Math.round(b.h * 0.03));
    const t = template(b, bx0, by0, tw, th);
    const X = Math.round(best.x * f), Y = Math.round(best.y * f);
    for (let y = Math.max(0, Y - 6); y <= Math.min(a2.h - th, Y + 6); y++) for (let x = Math.max(0, X - 6); x <= Math.min(a2.w - tw, X + 6); x++) {
      const v = ncc(a2, t, x, y, 3);
      if (v > fine.score) fine = { score: v, s, x, y, bx0, by0 };
    }
  }
  const use = fine.score > -1 ? fine : null;
  const k = A.width / (use ? FINE : COARSE); // A's pixels per matching pixel
  const m = use || best;
  return { s: m.s, dx: (m.x - m.bx0) * k, dy: (m.y - m.by0) * k, score: Math.max(best.score, use ? use.score : -2), second };
}

/**
 * Join the photos (top to bottom). Returns { canvas, joins: [{ y, score, second, overlap, ok, why }], tops }.
 * `maxSide`: the joined picture is made no longer than this (the check itself uses about 4200).
 */
export function stitchParts(imgs, maxSide = 4200) {
  // where each photo goes, in the pixels of the first photo
  const place = [{ x: 0, y: 0, k: 1 }]; // k = this photo's pixels → first-photo pixels
  const joins = [];
  for (let i = 1; i < imgs.length; i++) {
    const A = imgs[i - 1], B = imgs[i], pa = place[i - 1];
    const m = matchPair(A, B);
    if (!m) { // nothing matched: put it right under the photo above, and say so
      place.push({ x: pa.x, y: pa.y + A.height * pa.k, k: (pa.k * A.width) / B.width });
      joins.push({ score: 0, second: 0, overlap: 0, ok: false, why: 'nomatch' });
      continue;
    }
    const kB = pa.k * m.s * (A.width / B.width);
    const p = { x: pa.x + m.dx * pa.k, y: pa.y + m.dy * pa.k, k: kB };
    place.push(p);
    const overlap = (pa.y + A.height * pa.k - p.y) / (A.height * pa.k); // part of photo A that B covers again
    let ok = true, why = '';
    if (m.score < 0.45) { ok = false; why = 'weak'; }
    else if (m.second > m.score - 0.06) { ok = false; why = 'double'; }
    else if (overlap < 0.03) { ok = false; why = 'small'; }
    else if (overlap > 0.85) { ok = false; why = 'same'; }
    joins.push({ score: Math.round(m.score * 100) / 100, second: Math.round(m.second * 100) / 100, overlap: Math.round(overlap * 100) / 100, ok, why });
  }
  // the size of the joined picture
  let x0 = Infinity, x1 = -Infinity, y1 = 0;
  imgs.forEach((im, i) => { const p = place[i]; x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x + im.width * p.k); y1 = Math.max(y1, p.y + im.height * p.k); });
  let sc = Math.min(1, maxSide / Math.max(x1 - x0, y1));
  if ((x1 - x0) * y1 * sc * sc > 15e6) sc = Math.sqrt(15e6 / ((x1 - x0) * y1)); // phones cannot hold bigger pictures
  const W = Math.round((x1 - x0) * sc), H = Math.round(y1 * sc);
  const c = document.createElement('canvas'); c.width = W; c.height = H;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  const tops = [];
  imgs.forEach((im, i) => {
    const p = place[i], dx = (p.x - x0) * sc, dy = p.y * sc, dw = im.width * p.k * sc, dh = im.height * p.k * sc;
    let cut = dy;
    if (i > 0) {
      // cut along the emptiest (brightest) row in the middle of the overlap, between two lines of writing
      const prev = place[i - 1], aBottom = (prev.y + imgs[i - 1].height * prev.k) * sc;
      const lo = Math.round(dy + (aBottom - dy) * 0.2), hi = Math.round(dy + (aBottom - dy) * 0.8);
      if (hi > lo + 2) {
        const cx0 = Math.round(dx + dw * 0.1), cw = Math.max(1, Math.round(dw * 0.8));
        const band = ctx.getImageData(cx0, lo, cw, hi - lo).data;
        let bestRow = lo, bestV = -1;
        for (let r = 0; r < hi - lo; r++) {
          let v = 0; for (let q = 0; q < cw; q += 3) { const o = (r * cw + q) * 4; v += band[o] + band[o + 1] + band[o + 2]; }
          if (v > bestV) { bestV = v; bestRow = lo + r; }
        }
        cut = bestRow;
      } else cut = Math.round((dy + aBottom) / 2);
      joins[i - 1].y = cut;
    }
    tops.push(cut);
    ctx.save(); ctx.beginPath(); ctx.rect(0, cut, W, H - cut); ctx.clip();
    ctx.drawImage(im, dx, dy, dw, dh);
    ctx.restore();
  });
  return { canvas: c, joins, tops };
}

/** A band of the joined picture around one join (red line on the join), as a JPEG for Qwen. */
export function joinImage(canvas, y, S = 640) {
  const band = Math.round(canvas.width * 0.32);
  const y0 = Math.max(0, Math.round(y - band / 2)), y1 = Math.min(canvas.height, Math.round(y + band / 2));
  const o = document.createElement('canvas'); const k = S / canvas.width; o.width = S; o.height = Math.max(1, Math.round((y1 - y0) * k));
  const x = o.getContext('2d');
  x.drawImage(canvas, 0, y0, canvas.width, y1 - y0, 0, 0, o.width, o.height);
  x.strokeStyle = 'rgba(220,0,0,.8)'; x.lineWidth = 2; x.setLineDash([8, 6]);
  x.beginPath(); x.moveTo(0, (y - y0) * k); x.lineTo(S, (y - y0) * k); x.stroke();
  return o.toDataURL('image/jpeg', 0.85).split(',')[1];
}
