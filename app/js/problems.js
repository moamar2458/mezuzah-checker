// Look inside each letter for spots the sofer should check:
// white spots / cracks in the ink, very thin places, closed shapes, extra pieces.
import { distanceTransform, skeletonize, median } from './imageproc.js';
import { maskFromLabels } from './crop.js';
import { T } from './i18n.js';

const EXPECTED_PARTS = { 'ה': 2, 'ק': 2 };
const HAS_HOLE = new Set(['ם', 'ס', 'ט']);

function backgroundHoles(m, w, h) {
  // 4-connected background regions that do not touch the border
  const n = w * h;
  const lab = new Uint8Array(n), q = new Int32Array(n);
  const holes = [];
  for (let s = 0; s < n; s++) {
    if (m[s] || lab[s]) continue;
    let head = 0, tail = 0;
    q[tail++] = s; lab[s] = 1;
    let border = false, sx = 0, sy = 0;
    while (head < tail) {
      const p = q[head++]; const x = p % w, y = (p / w) | 0;
      sx += x; sy += y;
      if (x === 0 || y === 0 || x === w - 1 || y === h - 1) border = true;
      if (x > 0 && !m[p - 1] && !lab[p - 1]) { lab[p - 1] = 1; q[tail++] = p - 1; }
      if (x < w - 1 && !m[p + 1] && !lab[p + 1]) { lab[p + 1] = 1; q[tail++] = p + 1; }
      if (y > 0 && !m[p - w] && !lab[p - w]) { lab[p - w] = 1; q[tail++] = p - w; }
      if (y < h - 1 && !m[p + w] && !lab[p + w]) { lab[p + w] = 1; q[tail++] = p + w; }
    }
    if (!border) holes.push({ area: tail, x: sx / tail, y: sy / tail, px: q.slice(0, tail) });
  }
  return holes.sort((a, b) => b.area - a.area);
}

/**
 * When is a gap between two pieces a break? (v: 0 = joined by ink, 1 = the klaf shows through – see gapBrightness)
 *  'no'    the ink goes on (a thin grey stroke that the black/white cut split): nothing is marked
 *  'pale'  very thin, pale ink: a light mark
 *  'break' the klaf shows between the pieces: a break
 * A gap whose two sides are wide is a crack through a thick stroke: there a paler line is already a break.
 * A higher crack sensitivity (Settings) marks paler gaps too.
 */
export function gapKind(gap, H, sens = 0.15) {
  const thick = gap.width >= Math.max(4, 0.16 * H);
  const shift = sens - 0.15;
  const pale = thick ? 0.1 - shift * 0.3 : 0.3 - shift, brk = thick ? 0.2 - shift * 0.3 : 0.5 - shift * 0.5;
  return gap.v >= Math.max(0.06, brk) ? 'break' : gap.v >= Math.max(0.04, pale) ? 'pale' : 'no';
}

export const HOLE_MIN = 0.06;    // smallest white spot: this part of the letter height, squared
export const HOLE_BRIGHT = 0.8;  // and at least this bright compared with the klaf
export const HOLE_WIDE = 0.8;    // and narrower than this part of the stroke width

/** Brightness of the klaf just around a letter (from the normalised picture). */
export function klafAround(seg, b) {
  const pad = Math.round(seg.H * 0.4);
  const x0 = Math.max(0, b.x0 - pad), x1 = Math.min(seg.w - 1, b.x1 + pad), y0 = Math.max(0, b.y0 - pad), y1 = Math.min(seg.h - 1, b.y1 + pad);
  const step = Math.max(1, Math.round(seg.H / 12));
  const vals = new Float32Array((Math.floor((y1 - y0) / step) + 1) * (Math.floor((x1 - x0) / step) + 1));
  let n = 0;
  for (let y = y0; y <= y1; y += step) for (let x = x0; x <= x1; x += step) vals[n++] = seg.norm.d[y * seg.w + x];
  vals.sort(); // ascending: the value 20% from the brightest end
  return Math.max(60, vals[n - 1 - Math.floor(n * 0.2)] || 235);
}

/**
 * The gap between two groups of pieces of ink: how bright it is at its darkest way across, and how wide the two
 * sides face each other there.
 * Thin strokes come out grey in a photo, and the black/white cut can split them although the ink goes on.
 * A real break shows the klaf itself between the pieces; a crack through a thick stroke has two wide sides.
 * Returns { v, width }: v = 0..1 (0 = joined by ink as dark as the cut level, 1 = as bright as the klaf around),
 * width = how many edge pixels of each side lie at the gap (about the stroke width there; the smaller of the two sides).
 */
export function gapBrightness(seg, box, idsA, idsB, paper) {
  const pad = 2;
  const x0 = Math.max(0, box.x0 - pad), y0 = Math.max(0, box.y0 - pad), x1 = Math.min(seg.w - 1, box.x1 + pad), y1 = Math.min(seg.h - 1, box.y1 + pad);
  const w = x1 - x0 + 1, h = y1 - y0 + 1, n = w * h;
  const A = new Set(idsA), Bs = new Set(idsB);
  const val = new Float32Array(n), isB = new Uint8Array(n), seen = new Uint8Array(n);
  const q = new Int32Array(n);
  let tail = 0, anyB = false;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const i = y * w + x, g = (y0 + y) * seg.w + x0 + x, l = seg.labels[g];
    val[i] = seg.norm.d[g];
    if (l && A.has(l)) { seen[i] = 1; q[tail++] = i; } else if (l && Bs.has(l)) { isB[i] = 1; anyB = true; }
  }
  if (!tail || !anyB) return { v: 1, width: 0 };
  // the edge pixels of both sides, and how many of them face the other side at (nearly) the smallest distance
  const edge = (m) => { const e = []; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const i = y * w + x; if (m[i] && (x === 0 || y === 0 || x === w - 1 || y === h - 1 || !m[i - 1] || !m[i + 1] || !m[i - w] || !m[i + w])) e.push(x, y); } return e; };
  const eA = edge(seen), eB = edge(isB);
  const near = (P, Q) => { const d = new Float32Array(P.length / 2); for (let a = 0; a < P.length; a += 2) { let best = Infinity; for (let b = 0; b < Q.length; b += 2) { const dx = P[a] - Q[b], dy = P[a + 1] - Q[b + 1], dd = dx * dx + dy * dy; if (dd < best) best = dd; } d[a / 2] = Math.sqrt(best); } return d; };
  const dA = near(eA, eB), dB = near(eB, eA);
  let dmin = Infinity; for (const v of dA) if (v < dmin) dmin = v;
  let nA = 0, nB = 0; for (const v of dA) if (v <= dmin + 1.2) nA++; for (const v of dB) if (v <= dmin + 1.2) nB++;
  const width = Math.min(nA, nB);
  const t = seg.inkT, top = Math.max(t + 10, paper);
  // let the ink spread through brighter and brighter pixels, until it reaches the other pieces
  let wait = [];
  for (let level = t + 4; ; level += 4) {
    if (wait.length) { const later = []; for (const i of wait) { if (val[i] < level) q[tail++] = i; else later.push(i); } wait = later; }
    for (let head = 0; head < tail; head++) {
      const p = q[head], px = p % w, py = (p / w) | 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = px + dx, yy = py + dy;
        if ((!dx && !dy) || xx < 0 || yy < 0 || xx >= w || yy >= h) continue;
        const i = yy * w + xx;
        if (seen[i]) continue;
        if (isB[i]) return { v: Math.max(0, Math.min(1, (level - 2 - t) / (top - t))), width, dist: dmin };
        seen[i] = 1;
        if (val[i] < level) q[tail++] = i; else wait.push(i);
      }
    }
    tail = 0;
    if (!wait.length || level > top + 8) return { v: 1, width, dist: dmin };
  }
}

/**
 * Returns a list of { kind, x, y, note } in image coordinates.
 * ch: the letter of the text this blob was matched to (or null).
 */
export function inspectLetter(seg, g, ch, sens = 0.15) {
  const out = [];
  const pad = 1;
  const box = {
    x0: Math.max(0, g.x0 - pad), y0: Math.max(0, g.y0 - pad),
    x1: Math.min(seg.w - 1, g.x1 + pad), y1: Math.min(seg.h - 1, g.y1 + pad),
  };
  const { m, w, h } = maskFromLabels(seg.labels, seg.w, box, g.ids);
  let ink = 0; for (const v of m) ink += v;

  const dt = distanceTransform(m, w, h);
  const sk = skeletonize(m, w, h);
  const widths = [];
  for (let i = 0; i < sk.length; i++) if (sk[i]) widths.push(2 * dt[i]);
  const strokeW = median(widths);

  // holes = white spots inside the ink (possible crack / missing ink), or a closed shape
  const holes = backgroundHoles(m, w, h);
  // A real gap shows the klaf through the ink: big enough to see, and nearly as bright as the klaf around the letter.
  // Tiny or greyish specks are klaf texture, light and photo noise – not checked.
  const minHole = Math.max(6, (seg.H * HOLE_MIN) ** 2);
  const paper = klafAround(seg, box);
  let nHoles = 0;
  holes.forEach((hole, k) => {
    if (k === 0 && ch && [...ch].some((c) => HAS_HOLE.has(c))) return; // the natural inside of ם ס ט
    if (hole.area < minHole) return;
    const big = hole.area > 0.06 * w * h;
    if (!big) {
      // the brightest part of the spot, compared with the klaf (0 = like the ink, 1 = like the klaf)
      const vals = new Float32Array(hole.px.length);
      for (let q = 0; q < vals.length; q++) { const p = hole.px[q]; vals[q] = seg.norm.d[(box.y0 + ((p / w) | 0)) * seg.w + box.x0 + (p % w)]; }
      vals.sort();
      const top = vals[vals.length - 1 - Math.floor(vals.length * 0.25)];
      if (top < paper * HOLE_BRIGHT) return;
      // a gap inside a stroke is narrower than the stroke; a wider one is the space between two strokes (closed by a crown or blur)
      const hm = new Uint8Array(w * h); for (const p of hole.px) hm[p] = 1;
      const hd = distanceTransform(hm, w, h);
      let wide = 0; for (const p of hole.px) if (hd[p] > wide) wide = hd[p];
      if (2 * wide > HOLE_WIDE * Math.max(2, strokeW)) return;
      if (++nHoles > 2) return; // a letter full of spots is a noisy photo, not many cracks
    }
    out.push({
      kind: big ? 'closed' : 'hole', x: box.x0 + hole.x, y: box.y0 + hole.y,
      note: big ? T('Shape looks closed here - check that the letter is not closed', 'הצורה נראית סגורה כאן - לבדוק שהאות לא סגורה') : T('White spot inside the ink - check for a crack or missing ink', 'נקודה לבנה בתוך הדיו - לבדוק סדק או חסר דיו'),
    });
  });

  // thin places along the strokes
  if (strokeW >= 6) {
    const nb = (x, y) => {
      let c = 0;
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        if (!dx && !dy) continue;
        const xx = x + dx, yy = y + dy;
        if (xx >= 0 && yy >= 0 && xx < w && yy < h && sk[yy * w + xx]) c++;
      }
      return c;
    };
    const ends = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (sk[y * w + x] && nb(x, y) === 1) ends.push([x, y]);
    const nearEnd = (x, y) => ends.some(([ex, ey]) => Math.abs(ex - x) + Math.abs(ey - y) <= strokeW * 1.2);
    const lim = sens * strokeW;
    // how thick does the stroke get on each side of this point (walking along the skeleton)?
    const sidesThick = (x0, y0) => {
      const seen = new Set([y0 * w + x0]);
      const starts = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x0 + dx, yy = y0 + dy;
        if ((dx || dy) && xx >= 0 && yy >= 0 && xx < w && yy < h && sk[yy * w + xx]) starts.push(yy * w + xx);
      }
      if (starts.length !== 2) return false;
      starts.forEach((s) => seen.add(s));
      const reach = Math.ceil(strokeW * 2.5);
      const need = Math.max(3 * Math.max(0.5, dt[y0 * w + x0]), 0.35 * strokeW);
      return starts.every((s) => {
        let front = [s], best = dt[s];
        for (let step = 0; step < reach && front.length; step++) {
          const nf = [];
          for (const p of front) {
            const px = p % w, py = (p / w) | 0;
            for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
              const xx = px + dx, yy = py + dy, q = yy * w + xx;
              if (xx < 0 || yy < 0 || xx >= w || yy >= h || !sk[q] || seen.has(q)) continue;
              seen.add(q); nf.push(q); if (dt[q] > best) best = dt[q];
            }
          }
          front = nf;
        }
        return best >= need;
      });
    };
    const spots = [];
    for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
      const i = y * w + x;
      if (!sk[i] || 2 * dt[i] > lim || nb(x, y) !== 2 || nearEnd(x, y) || !sidesThick(x, y)) continue;
      const s = spots.find((p) => Math.abs(p.x - x) + Math.abs(p.y - y) <= strokeW);
      if (s) { s.n++; } else spots.push({ x, y, n: 1 });
    }
    for (const s of spots.slice(0, 2)) {
      out.push({ kind: 'thin', x: box.x0 + s.x, y: box.y0 + s.y, note: T('Ink is very thin here - check for a crack or break', 'הדיו דק מאוד כאן - לבדוק סדק או שבר') });
    }
  }

  // ch can be several letters when they are joined in one blob
  const expParts = ch ? [...ch].reduce((n, c) => n + (EXPECTED_PARTS[c] || 1), 0) : 1;
  if (g.parts > expParts) {
    // A thin stroke comes out grey in a photo and the black/white cut can split it, although the ink goes on.
    // So each piece is judged by the gap that separates it: only where the klaf itself shows through is it a break.
    const pids = g.pids || g.ids;
    const gaps = pids.slice(1).map((id) => { const q = gapBrightness(seg, box, pids.filter((p) => p !== id), [id], paper); return { id, ...q, kind: gapKind(q, seg.H, sens) }; });
    const breaks = gaps.filter((q) => q.kind === 'break'), weak = gaps.filter((q) => q.kind === 'pale');
    const real = 1 + breaks.length;
    const at = (q) => ({ x: (g.x0 + g.x1) / 2, y: (g.y0 + g.y1) / 2, pid: q.id, gap: q.v, gapW: q.width });
    if (real > expParts) {
      // (ה and ק have a leg that stands apart: the mark goes to the other gap, the less bright one)
      const worst = breaks.sort((a, b) => b.v - a.v)[expParts > 1 ? breaks.length - 1 : 0];
      out.push({ kind: 'pieces', ...at(worst), note: T(`Letter is made of ${real} separate pieces - check for a break`, `האות בנויה מ־${real} חלקים נפרדים - לבדוק שבר`) });
    } else if (real + weak.length > expParts) {
      const worst = weak.sort((a, b) => b.v - a.v)[0];
      out.push({ kind: 'thin', ...at(worst), note: T('The ink is very thin and pale here - check that the letter is not broken', 'הדיו כאן דק ובהיר מאוד - לבדוק שהאות לא נפסקת') });
    }
  }
  if (ch === 'ה' || ch === 'ק') {
    if (g.parts < 2) out.push({ kind: 'leg', x: g.x0 + (g.x1 - g.x0) * 0.2, y: (g.y0 + g.y1) / 2, note: T(`The left leg of ${ch} seems to touch the roof - check`, `הרגל השמאלית של ${ch} נראית נוגעת בגג - לבדוק`) });
  }
  if (g.bridge) {
    const at = g.bridgeAt || { x: (g.x0 + g.x1) / 2, y: g.y1 };
    out.push({ kind: 'bridge', x: at.x, y: at.y, note: T('Letter seems to touch a letter (or crown) in the next line', 'האות נראית נוגעת באות (או בתג) בשורה הבאה') });
  }
  return { spots: out, strokeW, ink };
}
