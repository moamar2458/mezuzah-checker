// The four kinds of ktav (writing style) of a mezuzah, and how the app tells them apart.
// Each style has a typical shape for each letter (a "prototype": the average 32x32 letter picture).
// Prototypes come from (1) STaM fonts – only for Beit Yosef (Ashkenaz font) and Sefaradi (Sefarad font) –
// and (2) the sofer's own library: every letter of a mezuzah whose style was confirmed or corrected.
// Arizal and Temani can only be recognised after the sofer has confirmed some mezuzot in that style.
import { T } from './i18n.js';

export const STYLES = [
  { id: 'by', en: 'Beit Yosef', he: 'בית יוסף' },
  { id: 'ari', en: 'Arizal', he: 'האר"י' },
  { id: 'sfd', en: 'Sefaradi (Velish)', he: 'ספרדי (וליש)' },
  { id: 'tmn', en: 'Temani (Yemenite)', he: 'תימני' },
];
export const styleName = (id) => { const s = STYLES.find((x) => x.id === id); return s ? T(s.en, s.he) : T('unknown', 'לא ידוע'); };

const FONT_WEIGHT = 4; // a font letter counts like this many real letters

/** 16x16 average of a 32x32 letter (0..1), so small shifts and stroke widths matter less. */
export function pool(x) {
  const out = new Float32Array(256);
  const k = x instanceof Uint8Array ? 1 / 255 : 1;
  if (x.length === 256) { for (let i = 0; i < 256; i++) out[i] = x[i] * k; return out; } // already 16×16
  for (let y = 0; y < 16; y++) for (let xx = 0; xx < 16; xx++) {
    const i = y * 64 + xx * 2;
    out[y * 16 + xx] = ((x[i] + x[i + 1] + x[i + 32] + x[i + 33]) / 4) * k;
  }
  return out;
}
const dist = (a, b) => { let s = 0; for (let i = 0; i < 256; i++) s += Math.abs(a[i] - b[i]); return s / 256; };

/** Add library letters to the running sums: sums = { style: { letter: { sum: Float32Array(256), n } } }. */
export function addToSums(sums, samples) {
  for (const s of samples) {
    if (!s.style || !s.label || !s.x) continue;
    const st = (sums[s.style] = sums[s.style] || {});
    const e = (st[s.label] = st[s.label] || { sum: new Float32Array(256), n: 0 });
    const v = pool(s.x);
    for (let i = 0; i < 256; i++) e.sum[i] += v[i];
    e.n += 1;
  }
  return sums;
}

/**
 * Build the prototypes. font: { by: { letter: Float32Array(1024) }, sfd: {...} } (may be empty),
 * samples: [{ label, x: Uint8Array(1024), style }] from the library – or their running sums (addToSums).
 * Returns { style: { letter: { p: Float32Array(256), n } } }
 */
export function buildPrototypes(font = {}, samples = []) {
  const sums = Array.isArray(samples) ? addToSums({}, samples) : samples || {};
  const out = {};
  for (const st of new Set([...Object.keys(font || {}), ...Object.keys(sums)])) {
    out[st] = {};
    const fl = (font && font[st]) || {}, sl = sums[st] || {};
    for (const label of new Set([...Object.keys(fl), ...Object.keys(sl)])) {
      const p = new Float32Array(256); let n = 0;
      if (fl[label]) { const v = pool(fl[label]); for (let i = 0; i < 256; i++) p[i] += v[i] * FONT_WEIGHT; n += FONT_WEIGHT; }
      if (sl[label]) { for (let i = 0; i < 256; i++) p[i] += sl[label].sum[i]; n += sl[label].n; }
      for (let i = 0; i < 256; i++) p[i] /= n;
      out[st][label] = { p, n, real: n - (fl[label] ? FONT_WEIGHT : 0) };
    }
  }
  return out;
}

/**
 * Which style is this mezuzah written in? items: [{ label, x }] (the letters matched to the text).
 * Returns { id, conf (0..1), scores: { style: number }, known: [style ids that could be compared] } or null.
 */
export function guessStyle(items, protos) {
  const ids = STYLES.map((s) => s.id).filter((id) => protos[id] && Object.keys(protos[id]).length >= 12);
  if (!ids.length || items.length < 30) return null;
  // compare on the letters every candidate style knows
  const per = {}; for (const id of ids) per[id] = 0;
  let n = 0;
  for (const it of items) {
    if (!ids.every((id) => protos[id][it.label])) continue;
    const v = pool(it.x);
    const ds = ids.map((id) => dist(v, protos[id][it.label].p));
    const lo = Math.min(...ds);
    ids.forEach((id, k) => { per[id] += ds[k] - lo; });
    n++;
  }
  if (n < 30) return null;
  for (const id of ids) per[id] /= n;
  const sorted = ids.slice().sort((a, b) => per[a] - per[b]);
  if (sorted.length === 1) return { id: sorted[0], conf: 0, scores: per, known: ids };
  const best = per[sorted[0]], second = per[sorted[1]];
  // how much better the best style fits, compared with the typical difference between styles
  const conf = Math.max(0, Math.min(1, (second - best) / Math.max(0.01, second)));
  return { id: sorted[0], conf, scores: per, known: ids };
}

/**
 * A letter picture (32×32 or 16×16, 1 = ink) stretched so its ink fills a 16×16 square.
 * A scribe may stretch a letter to fill the line (ד ה ר ת ך…): stretched like this, it looks like the usual letter again,
 * so a long ת is not taken for a strange shape.
 */
export function fit16(x) {
  const N = x.length === 256 ? 16 : 32, k = x instanceof Uint8Array ? 1 / 255 : 1, TH = 0.3;
  let x0 = N, y0 = N, x1 = -1, y1 = -1;
  for (let y = 0; y < N; y++) for (let xx = 0; xx < N; xx++) if (x[y * N + xx] * k > TH) { if (xx < x0) x0 = xx; if (xx > x1) x1 = xx; if (y < y0) y0 = y; if (y > y1) y1 = y; }
  const out = new Float32Array(256);
  if (x1 < 0) return out;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  for (let y = 0; y < 16; y++) for (let xx = 0; xx < 16; xx++) {
    // the average of the part of the picture that falls on this square
    const fx0 = x0 + (xx * bw) / 16, fx1 = x0 + ((xx + 1) * bw) / 16, fy0 = y0 + (y * bh) / 16, fy1 = y0 + ((y + 1) * bh) / 16;
    let sum = 0, area = 0;
    for (let sy = Math.floor(fy0); sy < Math.ceil(fy1); sy++) for (let sx = Math.floor(fx0); sx < Math.ceil(fx1); sx++) {
      const wgt = (Math.min(fx1, sx + 1) - Math.max(fx0, sx)) * (Math.min(fy1, sy + 1) - Math.max(fy0, sy));
      if (wgt > 0) { sum += x[sy * N + sx] * k * wgt; area += wgt; }
    }
    out[y * 16 + xx] = area ? sum / area : 0;
  }
  return out;
}

/**
 * Letters with a strange shape: far from the style's shape AND far from the other copies of the same letter in this
 * mezuzah – much more than those copies are. Stretched letters are compared after being fitted to a square (fit16).
 * items: [{ label, x, i }]. Returns [{ i, d, med }].
 */
export function styleOutliers(items, protos, style, { max = 6 } = {}) {
  const P = protos[style];
  if (!P) return [];
  const byLabel = {};
  for (const it of items) if (P[it.label]) (byLabel[it.label] = byLabel[it.label] || []).push({ ...it, f: fit16(it.x) });
  const out = [];
  const mid = (a) => a[Math.floor(a.length / 2)];
  for (const [label, list] of Object.entries(byLabel)) {
    if (list.length < 5) continue;
    const Pf = fit16(P[label].p);
    // the usual shape of this letter in this mezuzah itself (the middle value of every square)
    const own = new Float32Array(256), col = new Float32Array(list.length);
    for (let p = 0; p < 256; p++) { for (let q = 0; q < list.length; q++) col[q] = list[q].f[p]; own[p] = mid(col.slice().sort()); }
    for (const x of list) { x.d = dist(x.f, Pf); x.o = dist(x.f, own); }
    const ds = list.map((x) => x.d).sort((a, b) => a - b), os = list.map((x) => x.o).sort((a, b) => a - b);
    const med = mid(ds), mad = mid(ds.map((d) => Math.abs(d - med)).sort((a, b) => a - b)) || 0.005;
    const medO = mid(os), madO = mid(os.map((d) => Math.abs(d - medO)).sort((a, b) => a - b)) || 0.005;
    for (const x of list) {
      const farFromStyle = x.d > med + 6 * 1.4826 * mad && x.d > med * 1.8 && x.d > 0.12;
      const farFromOwn = x.o > medO + 5 * 1.4826 * madO && x.o > medO * 1.7 && x.o > 0.1;
      if (farFromStyle && farFromOwn) out.push({ i: x.i, d: x.d, med });
    }
  }
  return out.sort((a, b) => b.d / b.med - a.d / a.med).slice(0, max);
}

// ---------- why a letter is "not as in this ktav": which part of the shape differs from the usual shape ----------
// The letter and the usual shape are both 16×16 (1 = ink). Each part is compared by its length (from where the ink starts
// to where it ends) and by how much ink it has: e.g. "the roof of the ה is shorter than usual", "the left leg is too long".
const ROOF = 'בגדהחטכךמםנןפףקרת', HEADS = 'אטעצץשי', BASE = 'בטכמםסצנ', DOWN = 'ךןףץק';
function partName(L, side) {
  if (side === 'top') return L === 'ל' ? ['the neck', 'הצוואר', 'm'] : HEADS.includes(L) ? ['the heads', 'הראשים', 'p'] : ROOF.includes(L) ? ['the roof', 'הגג', 'm'] : ['the top', 'החלק העליון', 'm'];
  if (side === 'bottom') return DOWN.includes(L) ? ['the leg going down', 'הרגל היורדת', 'f'] : BASE.includes(L) ? ['the base', 'הבסיס', 'm'] : ['the bottom', 'החלק התחתון', 'm'];
  if (side === 'left') return 'הקחת'.includes(L) ? ['the left leg', 'הרגל השמאלית', 'f'] : ['the left side', 'הצד השמאלי', 'm'];
  return 'דהחרךת'.includes(L) ? ['the right leg', 'הרגל הימנית', 'f'] : ['the right side', 'הצד הימני', 'm'];
}
const ADJ = { short: ['shorter', ['קצר', 'קצרה', 'קצרים']], long: ['longer', ['ארוך', 'ארוכה', 'ארוכים']], thin: ['thinner', ['דק', 'דקה', 'דקים']], thick: ['thicker', ['עבה', 'עבה', 'עבים']] };
const adjHe = (a, g) => ADJ[a][1][g === 'f' ? 1 : g === 'p' ? 2 : 0];
/** [{ side, kind: 'short'|'long'|'thin'|'thick', size }] – the clearest differences first. */
function shapeDiffs(xIn, PIn) {
  const a = fit16(xIn), P = fit16(PIn), TH = 0.35; // both fitted to a square: a stretched letter is not "longer"

  const bands = { top: [0, 4, 0, 16, 'h'], bottom: [12, 16, 0, 16, 'h'], left: [3, 16, 0, 4, 'v'], right: [3, 16, 12, 16, 'v'] };
  const out = [];
  for (const [side, [y0, y1, x0, x1, dir]] of Object.entries(bands)) {
    const span = (g) => { // length of the ink along the band
      let lo = 99, hi = -1;
      for (let y = y0; y < y1; y++) for (let xx = x0; xx < x1; xx++) if (g[y * 16 + xx] > TH) { const v = dir === 'h' ? xx : y; lo = Math.min(lo, v); hi = Math.max(hi, v); }
      return hi < 0 ? 0 : hi - lo + 1;
    };
    const inkOf = (g) => { let s = 0; for (let y = y0; y < y1; y++) for (let xx = x0; xx < x1; xx++) s += g[y * 16 + xx]; return s; };
    const sa = span(a), sp = span(P), d = sa - sp;
    if (sp >= 3 && Math.abs(d) >= 2) out.push({ side, kind: d < 0 ? 'short' : 'long', size: Math.abs(d) / 16 + 0.2 });
    const ia = inkOf(a), ip = inkOf(P);
    if (ip > 2 && Math.abs(ia - ip) / ip > 0.45) out.push({ side, kind: ia < ip ? 'thin' : 'thick', size: Math.abs(ia - ip) / ip / 3 });
  }
  return out.sort((p, q) => q.size - p.size);
}
/** A short reason in both languages, e.g. { en: 'the roof of the ה is shorter than usual', he: 'הגג של ה־ה קצר מהרגיל' }, or null. */
export function explainStyle(x, P, L) {
  if (!x || !P) return null;
  const seen = new Set(), parts = [];
  for (const d of shapeDiffs(x, P)) {
    if (seen.has(d.side)) continue; seen.add(d.side);
    const [en, he, g] = partName(L, d.side);
    parts.push({ en: `${en} of the ${L} is ${ADJ[d.kind][0]} than usual`, he: `${he} של ה־${L} ${adjHe(d.kind, g)} מהרגיל` });
    if (parts.length === 2) break;
  }
  if (!parts.length) return { en: `the whole shape of the ${L} is different from the usual ${L}`, he: `הצורה הכללית של ה־${L} שונה מה־${L} הרגילה` };
  return { en: parts.map((p) => p.en).join('; '), he: parts.map((p) => p.he).join('; ') };
}
