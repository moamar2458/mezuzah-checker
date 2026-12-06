// The whole check, from photo pixels to a list of places for the sofer to look at.
import { segment, quickLook } from './segment.js';
import { align } from './align.js';
import { inspectLetter, gapBrightness, gapKind, klafAround } from './problems.js';
import { normalizeMask, maskFromLabels, viewCrop, toBytes } from './crop.js';
import { predict } from './nn.js';
import { LETTERS, LETTER_INDEX, LETTER_NAMES } from './reference.js';
import { median } from './imageproc.js';
import { T } from './i18n.js';
import { ZOOM, viewSquare, findTaught, goodLike, similarMark } from './spots.js';
import { findKlaf, warpQuad } from './klaf.js';
import { STYLES, guessStyle, styleOutliers, styleName, explainStyle } from './styles.js';

const name = (ch) => T(`${ch} (${LETTER_NAMES[ch]})`, ch);

/** 16x16 summary of a 32x32 letter (0..255). */
export function fingerprint(x) {
  const out = new Uint8Array(256);
  for (let y = 0; y < 16; y++) for (let xx = 0; xx < 16; xx++) {
    const i = y * 64 + xx * 2;
    out[y * 16 + xx] = Math.round(((x[i] + x[i + 1] + x[i + 32] + x[i + 33]) / 4) * 255);
  }
  return out;
}

export const MIN_REAL = 1500, MIN_ACC = 0.97;
export function modelTrusted(model) {
  const m = (model && model.meta) || {};
  return !!(m.valFromReal && (m.realSamples || 0) >= MIN_REAL && (m.valAcc || 0) >= MIN_ACC);
}

export function photoQuality(seg) {
  const warnings = [];
  const { norm, mask, gray } = seg;
  let ink = 0, mid = 0, sum = 0;
  for (let i = 0; i < norm.d.length; i++) {
    sum += gray.d[i];
    if (mask.d[i]) ink++;
    else if (norm.d[i] < 190) mid++;
  }
  const blurRatio = ink ? mid / ink : 0;
  const blurPx = edgeBlur(norm);
  const mean = sum / gray.d.length;
  if (mean < 70) warnings.push({ kind: 'dark', note: T('Photo is dark. Add light (no direct flash glare) and take it again.', 'התמונה חשוכה. הוסף אור (בלי ברק ישיר של פלאש) וצלם שוב.') });
  if (blurRatio > 0.9) warnings.push({ kind: 'blur', note: T('Photo looks blurry. Hold the phone still, tap to focus, and take it again.', 'התמונה מטושטשת. החזק את הטלפון יציב, גע במסך למיקוד וצלם שוב.') });
  const deg = (seg.angle * 180) / Math.PI;
  if (Math.abs(deg) > 3) warnings.push({ kind: 'turn', note: T(`The klaf was turned ${deg.toFixed(1)}°. The app straightened it, but a straight photo is better.`, `הקלף היה מסובב ${deg.toFixed(1)}°. האפליקציה יישרה אותו, אבל עדיף לצלם ישר.`) });
  if (seg.lines && seg.lines.length >= 6) {
    const hs = seg.lines.map((L) => median(L.letters.map((g) => g.lineBot - g.lineTop)));
    const k = Math.max(2, Math.floor(hs.length / 4));
    const top = median(hs.slice(0, k)), bot = median(hs.slice(-k));
    const lefts = [], rights = [];
    const midX = seg.w / 2;
    for (const g of seg.letters) (g.x1 < midX ? lefts : rights).push(g.lineBot - g.lineTop);
    const lr = median(lefts) / Math.max(1, median(rights));
    if (top / bot > 1.12 || bot / top > 1.12 || lr > 1.12 || lr < 1 / 1.12) {
      warnings.push({ kind: 'tilt', note: T('The phone was tilted (letters are bigger on one side). Hold the phone flat, straight above the klaf.', 'הטלפון היה נטוי (האותיות גדולות יותר בצד אחד). החזק את הטלפון שטוח, ישר מעל הקלף.') });
    }
  }
  if (seg.H < 18) warnings.push({ kind: 'small', note: T('Letters are small in the photo. Move the phone closer so the klaf fills the screen.', 'האותיות קטנות בתמונה. קרב את הטלפון כך שהקלף ימלא את המסך.') });
  return { warnings, blurRatio, blurPx, blurRel: blurPx / Math.max(1, seg.H), brightness: mean, angleDeg: deg, letterHeightPx: seg.H };
}

const BLUR_RETAKE = 0.065;  // edge blur (as part of the letter height) above this: too blurry to check (calibrated on test photos)
const MAX_ISSUES = 120;  // more marks than this means a bad photo, not a bad mezuzah

/**
 * How soft the edges of the ink are, in pixels (about the blur radius).
 * A sharp edge goes from ink to klaf in a step; a blurred one slowly. Measured on the strongest edges.
 */
function edgeBlur(norm) {
  const { w, h, d } = norm;
  const hist = new Uint32Array(512), lv = new Uint32Array(256);
  let n = 0;
  for (let y = 1; y < h - 1; y += 2) for (let x = 1; x < w - 1; x += 1) {
    const i = y * w + x;
    const gx = (d[i + 1] - d[i - 1]) / 2, gy = (d[i + w] - d[i - w]) / 2;
    hist[Math.min(511, Math.hypot(gx, gy) | 0)]++; lv[Math.max(0, Math.min(255, d[i] | 0))]++; n++;
  }
  const pct = (hs, q) => { let s = 0; for (let v = 0; v < hs.length; v++) { s += hs[v]; if (s >= n * q) return v; } return hs.length - 1; };
  const g = Math.max(1, pct(hist, 0.995));
  const contrast = Math.max(20, pct(lv, 0.9) - pct(lv, 0.02));
  return contrast / (2.5 * g);
}

/** By the text: which part of the gaps between neighbouring letters are gaps between words (about 1 in 5 in a mezuzah). */
function wordGapShare(ref) {
  if (!ref || ref.length < 50) return 0;
  const words = ref.filter((r) => r.wordStart).length;
  return Math.max(0.05, Math.min(0.6, (words - 22) / (ref.length - 22)));
}

/** Brightness of the klaf (85% of the picture is darker than this). */
function paperLevel(rgba) {
  const hist = new Uint32Array(256);
  let n = 0;
  for (let i = 0; i < rgba.length; i += 4 * 7) { hist[(0.299 * rgba[i] + 0.587 * rgba[i + 1] + 0.114 * rgba[i + 2]) | 0]++; n++; }
  let s = 0; for (let v = 0; v < 256; v++) { s += hist[v]; if (s >= n * 0.85) return v; }
  return 255;
}

/**
 * rgba/w/h: the photo, already scaled to analysis size.
 * opts: { ref (parsed reference), model (optional), sens (crack sensitivity 0.2..0.5) }
 */
export function analyze(rgbaIn, wIn, hIn, opts) {
  const { ref, sens = 0.15, spots = null, maxSide = 3200 } = opts;
  // 0. find the klaf and cut it out straight: nothing outside it (cloth, case, table) is checked
  // the frame the sofer set by hand (or the whole photo) comes first
  const found = opts.quad ? (opts.quad.whole ? { full: true, quad: null, cover: 1 } : { quad: opts.quad, full: false, cover: null }) : opts.noKlaf ? null : findKlaf(rgbaIn, wIn, hIn);
  const whole = [[0, 0], [wIn, 0], [wIn, hIn], [0, hIn]];
  const src = found && !found.full ? found.quad : whole;
  const klaf = { found: !!(found && !found.full), quad: found && !found.full ? found.quad : null, cover: found ? found.cover : null };
  // a quick look at a small copy: how bright the klaf is, how much the writing is turned, how tall the letters are
  let small = warpQuad(rgbaIn, wIn, hIn, src, 1200, { gray: true });
  let look = quickLook(small.gray, small.w, small.h);
  if ((!look.H || look.H < 10) && Math.max(wIn, hIn) > 1800) { // tiny letters in the small copy (the klaf is far away): look at a bigger one
    small = warpQuad(rgbaIn, wIn, hIn, src, 2400, { gray: true });
    look = quickLook(small.gray, small.w, small.h);
  }
  const paper = paperLevel(small.rgba);
  let rgba = small.rgba, w = small.w, h = small.h;
  let qbase = {};
  const retake = (kind, note, extra = {}) => ({ ok: false, retake: kind, rgba, w, h, issues: [], klaf, quality: { ...qbase, warnings: [{ kind, note }] }, ...extra });
  // too dark to see the ink well
  if (paper < 60) return retake('dark', T('The photo is too dark. Add light (no direct flash glare on the klaf) and take it again.', 'התמונה חשוכה מדי. הוסף אור (בלי ברק ישיר של פלאש על הקלף) וצלם שוב.'));

  // the klaf itself, cut out straight and level in one step. The frame sits just outside the klaf edge:
  // that thin border is painted like the klaf, so no cloth or table is checked.
  const full = warpQuad(rgbaIn, wIn, hIn, src, maxSide, { gray: true, angle: opts.noDeskew ? 0 : look.angle, borderFrac: klaf.found ? 0.006 : 0, paper });
  ({ rgba, w, h } = full);
  const seg = segment({ w, h, d: full.gray }, w, h, { wordFrac: wordGapShare(ref), edgeBand: klaf.found ? 0.02 : 0, rgba, angle: opts.noDeskew ? 0 : look.angle, letterGuess: look.H ? (look.H * full.scale) / small.scale : 0 });
  if (!seg.ok) return retake('notext', T('The klaf or its letters could not be found. Lay the klaf flat on a dark plain cloth, fill the frame with it, and take the photo again.', 'לא נמצאו הקלף או האותיות. הנח את הקלף שטוח על בד כהה וחלק, מלא איתו את המסגרת וצלם שוב.'));
  const quality = photoQuality(seg);
  quality.klaf = klaf; qbase = { blurRatio: quality.blurRatio, blurPx: quality.blurPx, blurRel: quality.blurRel, letterHeightPx: seg.H };
  // a mezuzah has about 22 lines: a handful of short "lines" means letters were not found (no klaf, or far away)
  if (seg.lines.length < 12 || seg.H < 14) return retake('noklaf', T('The klaf could not be found in the photo. Lay the klaf flat, fill the frame with it (the green frame shows what was found) and take the photo again.', 'הקלף לא נמצא בתמונה. הנח את הקלף שטוח, מלא איתו את המסגרת (המסגרת הירוקה מראה מה נמצא) וצלם שוב.'), { rgba: seg.rgba });
  if (quality.blurRel > BLUR_RETAKE) return retake('blur', T('The photo is too blurry to check. Hold the phone still, tap the klaf to focus, and take it again.', 'התמונה מטושטשת מדי לבדיקה. החזק את הטלפון יציב, גע בקלף למיקוד וצלם שוב.'), { rgba: seg.rgba });
  // An AI that has only seen font letters is wrong on real handwriting, so it is used
  // only after it learned from enough real letters and was tested on real letters.
  let model = opts.model || null;
  if (model && !modelTrusted(model) && !opts.forceModel) {
    const m = model.meta || {};
    quality.warnings.push({ kind: 'model', note: T(`The AI model was not used: it has learned from ${m.realSamples || 0} real letters (it needs ${MIN_REAL} real letters, tested at least ${MIN_ACC * 100}% correct). Until then the check uses the known text and letter shapes, and "wrong letter" cannot be detected.`, `מודל הבינה לא שימש: הוא למד מ־${m.realSamples || 0} אותיות אמיתיות (צריך ${MIN_REAL} אותיות אמיתיות ולפחות ${MIN_ACC * 100}% נכון בבדיקה). עד אז הבדיקה משתמשת בנוסח הידוע ובצורות האותיות, ואי אפשר לזהות "אות שגויה".`) });
    model = null;
  }
  if (!opts.model) quality.warnings.push({ kind: 'model', note: T('No AI model yet: the check uses the known text and letter shapes. A wrong letter (for example ד written as ר) cannot be detected until the AI has learned from your mezuzot.', 'אין עדיין מודל בינה: הבדיקה משתמשת בנוסח הידוע ובצורות האותיות. אות שגויה (למשל ד שנכתבה כמו ר) לא תזוהה עד שהבינה תלמד מהמזוזות שלך.') });
  const { letters, W, H, A } = seg;

  // 1. cut out each letter, ask the AI (if there is one)
  for (const g of letters) {
    const { m, w: mw, h: mh } = maskFromLabels(seg.labels, seg.w, g, g.ids);
    g.x = normalizeMask(m, mw, mh);
    g.tiny = g.mainArea < 0.12 * A;
    // how much ink, and how dark it is (for comparing with the next check of the same mezuzah)
    let ink = 0, dark = 0;
    for (let yy = 0; yy < mh; yy++) for (let xx = 0; xx < mw; xx++) {
      if (!m[yy * mw + xx]) continue;
      ink++; dark += seg.norm.d[(g.y0 + yy) * seg.w + g.x0 + xx];
    }
    g.ink = ink; g.dark = ink ? dark / ink : 0;
    if (model) g.probs = predict(model, g.x);
  }

  // 2. line up with the text
  const steps = align(letters, ref, W);
  const issues = [];
  const add = (x, y, r, note, kind, extra = {}) => issues.push({ x, y, r: Math.max(r, H * 0.6), note, kind, ...extra });
  const LI = new Map(letters.map((g, i) => [g, i]));
  const center = (g) => [(g.x0 + g.x1) / 2, (g.y0 + g.y1) / 2, Math.max(g.x1 - g.x0, g.y1 - g.y0) * 0.75];

  const lineEdits = new Map();
  const bump = (li) => lineEdits.set(li, (lineEdits.get(li) || 0) + 1);
  steps.forEach((s, k) => {
    for (const i of s.i) { letters[i].step = k; letters[i].op = s.op; }
    if (s.op === 'M') { letters[s.i[0]].ref = s.j[0]; }
    if (s.op !== 'M') {
      const li = s.i.length ? letters[s.i[0]].line : null;
      if (li !== null) bump(li);
    }
  });

  const word = (j) => ref[j].wordText;
  steps.forEach((s, k) => {
    if (s.op === 'D') {
      // place the mark between the neighbouring letters
      let prev = null, next = null;
      for (let q = k - 1; q >= 0 && !prev; q--) if (steps[q].i.length) prev = letters[steps[q].i[steps[q].i.length - 1]];
      for (let q = k + 1; q < steps.length && !next; q++) if (steps[q].i.length) next = letters[steps[q].i[0]];
      let x, y;
      if (prev && next && prev.line === next.line) { x = (prev.x0 + next.x1) / 2; y = (prev.lineTop + prev.lineBot) / 2; }
      else if (prev) { x = prev.x0 - W * 0.6; y = (prev.lineTop + prev.lineBot) / 2; }
      else if (next) { x = next.x1 + W * 0.6; y = (next.lineTop + next.lineBot) / 2; }
      else { x = w / 2; y = h / 2; }
      if (prev) bump(prev.line);
      add(x, y, W * 0.8, T(`Missing letter? Expected ${name(ref[s.j[0]].ch)} in the word ${word(s.j[0])}`, `אות חסרה? צריכה להיות ${name(ref[s.j[0]].ch)} במילה ${word(s.j[0])}`), 'missing', { refIndex: s.j[0], label: ref[s.j[0]].ch, px: x, py: y });
    } else if (s.op === 'I') {
      const g = letters[s.i[0]];
      const [x, y, r] = center(g);
      add(x, y, r, g.tiny ? T('Extra small mark (ink spot?) - check', 'סימן קטן עודף (כתם דיו?) - לבדוק') : T('Extra letter or mark that is not in the text - check', 'אות או סימן עודף שאינו בנוסח - לבדוק'), 'extra', { li: s.i[0] });
    } else if (s.op === 'T') {
      const g = letters[s.i[0]];
      const [x, y, r] = center(g);
      const chs = s.j.map((j) => ref[j].ch);
      const a = chs.slice(0, -1).join(', '), b = chs[chs.length - 1];
      add(x, y, r, T(`Letters ${a} and ${b} seem to touch or are very close (word ${word(s.j[0])}) - check`, `האותיות ${a} ו־${b} נראות נוגעות או קרובות מאוד (מילה ${word(s.j[0])}) - לבדוק`), 'touch', { refIndex: s.j[0], li: s.i[0], label: chs[0], ...joinPoint(seg, g) });
    } else if (s.op === 'B') {
      const [g1, g2] = s.i.map((i) => letters[i]);
      const x = (Math.min(g1.x0, g2.x0) + Math.max(g1.x1, g2.x1)) / 2, y = (Math.min(g1.y0, g2.y0) + Math.max(g1.y1, g2.y1)) / 2;
      // two pieces for one letter of the text: a break only where the klaf shows between them.
      // Thin pale ink that the black/white cut split is not a break (a light mark when it is very pale).
      const both = { x0: Math.min(g1.x0, g2.x0), y0: Math.min(g1.y0, g2.y0), x1: Math.max(g1.x1, g2.x1), y1: Math.max(g1.y1, g2.y1) };
      const gap = gapBrightness(seg, both, g1.ids, g2.ids, klafAround(seg, both)), gk = gapKind(gap, H, sens);
      const extra = { refIndex: s.j[0], li: s.i[0], label: ref[s.j[0]].ch, gap: gap.v, gapW: gap.width, ...gapPoint(seg, g1.ids, g2.ids, g1, g2) };
      if (gk === 'break') add(x, y, Math.max(g1.x1, g2.x1) - Math.min(g1.x0, g2.x0), T(`Letter ${name(ref[s.j[0]].ch)} seems broken into two pieces (word ${word(s.j[0])}) - check`, `האות ${name(ref[s.j[0]].ch)} נראית שבורה לשני חלקים (מילה ${word(s.j[0])}) - לבדוק`), 'broken', extra);
      else if (gk === 'pale') add(x, y, Math.max(g1.x1, g2.x1) - Math.min(g1.x0, g2.x0), T(`The ink of ${name(ref[s.j[0]].ch)} is very thin and pale in one place (word ${word(s.j[0])}) - check that the letter is not broken`, `הדיו של ה־${ref[s.j[0]].ch} דק ובהיר מאוד במקום אחד (מילה ${word(s.j[0])}) - לבדוק שהאות לא נפסקת`), 'thin', extra);
    } else if (s.op === 'M') {
      const g = letters[s.i[0]], r = ref[s.j[0]];
      const [x, y, rr] = center(g);
      if (g.probs) {
        let top = 0; g.probs.forEach((p, c) => { if (p > g.probs[top]) top = c; });
        const cc = (model.meta && model.meta.classCounts) || null;
        const knows = (c) => !cc || cc[c] >= 30; // only judge shapes the AI has seen often in real mezuzot
        // the text says which letter must be here; when the letter AI clearly sees another letter, that is a red place
        if (LETTERS[top] !== r.ch && g.probs[top] > 0.65 && g.probs[LETTER_INDEX[r.ch]] < 0.2 && knows(top) && knows(LETTER_INDEX[r.ch])) {
          g.wrong = true; g.seen = LETTERS[top];
          add(x, y, rr, T(`Should be ${name(r.ch)}, looks like ${name(LETTERS[top])} (word ${r.wordText}) - check`, `אמורה להיות ${r.ch}, נראית כמו ${LETTERS[top]} (מילה ${r.wordText}) - לבדוק`), 'wrong', { refIndex: r.index, li: s.i[0], label: r.ch, seen: LETTERS[top],
            why: T(`should be ${r.ch}, looks like ${LETTERS[top]}`, `אמורה להיות ${r.ch}, נראית כמו ${LETTERS[top]}`) });
        } else if (LETTERS[top] !== r.ch && g.probs[top] > 0.5) g.seen = LETTERS[top];
      } else if (s.score < -3) {
        add(x, y, rr, T(`Shape looks unusual for ${name(r.ch)} (word ${r.wordText}) - check`, `צורה לא רגילה ל־${name(r.ch)} (מילה ${r.wordText}) - לבדוק`), 'shape', { refIndex: r.index, li: s.i[0], label: r.ch });
      }
      if (r.wordStart && !g.wordStart && g.gapBefore !== undefined && g.gapBefore < 0.5 * seg.wordGap) add(g.x1 + W * 0.15, y, W * 0.5, T(`Space between words looks too small before ${r.wordText} - check`, `הרווח בין המילים נראה קטן מדי לפני ${r.wordText} - לבדוק`), 'space', { li: s.i[0], label: r.ch, px: g.x1 + W * 0.15, py: y });
      if (!r.wordStart && g.wordStart && g.gapBefore !== undefined && g.gapBefore > 1.3 * seg.wordGap) add(g.x1 + W * 0.15, y, W * 0.5, T(`Big space inside the word ${r.wordText} - check`, `רווח גדול בתוך המילה ${r.wordText} - לבדוק`), 'space', { li: s.i[0], label: r.ch, px: g.x1 + W * 0.15, py: y });
    }
  });

  // Dozens of spacing marks mean the word spacing could not be measured in this photo – not dozens of problems.
  { const sp = issues.filter((is) => is.kind === 'space');
    if (sp.length > 8) {
      for (const is of sp) issues.splice(issues.indexOf(is), 1);
      quality.warnings.push({ kind: 'spacing', note: T('The spaces between words could not be measured well in this photo, so spacing was not checked.', 'לא ניתן היה למדוד היטב את הרווחים בין המילים בתמונה הזאת, ולכן הריווח לא נבדק.') });
    } }

  // the big view of each letter (for spots the sofer marked, and for the review list)
  for (const g of letters) if (!(g.op === 'I' && g.tiny)) g.zoom = viewCrop(seg.gray, g, ZOOM);
  const toView = (g, x, y) => { const q = viewSquare(g); return [(x - q.left) / q.side, (y - q.top) / q.side]; };

  // 3. look inside the letters for cracks, white spots, thin ink, touching legs
  let lowRes = 0, inspected = 0;
  for (const [gi, g] of letters.entries()) {
    if (g.op === 'I' && g.tiny) continue;
    const ch = g.op === 'M' ? ref[g.ref].ch : g.op === 'T' ? steps[g.step].j.map((j) => ref[j].ch).join('') : null;
    const res = inspectLetter(seg, g, ch, sens);
    g.spots = res.spots;
    inspected++; if (res.strokeW < 6) lowRes++;
    for (const sp of res.spots) {
      let note = sp.note + (g.op === 'M' ? T(` (${ch}, word ${ref[g.ref].wordText})`, ` (${ch}, מילה ${ref[g.ref].wordText})`) : '');
      const at = sp.pid ? piecePoint(seg, g, sp.pid) : { px: sp.x, py: sp.y };
      add(sp.x, sp.y, H * 0.35, note, sp.kind, { li: gi, label: ch ? [...ch][0] : null, ...at, ...(sp.gap !== undefined ? { gap: sp.gap, gapW: sp.gapW } : {}) });
    }
  }

  // 3b. places that look like a problem the sofer marked before (on this letter or on another one)
  let taughtCount = 0;
  if (spots && spots.some((m) => m.kind === 'problem' || m.kind === 'mehudar')) {
    const ms = letters.filter((g) => g.op === 'M' && g.zoom);
    const hits = findTaught(ms.map((g) => ({ label: ref[g.ref].ch, zoom: g.zoom })), spots);
    for (const hit of hits) {
      const g = ms[hit.li], r = ref[g.ref], q = viewSquare(g);
      g.taught = true; taughtCount++;
      const mk = hit.mark;
      const where = T(`(${r.ch}, word ${r.wordText})`, `(${r.ch}, מילה ${r.wordText})`);
      const as = markWord(mk);
      const note = mk.note
        ? T(`Looks like a place you marked as ${as.en} on ${mk.label}: "${mk.note}" ${where} - check`, `דומה למקום שסימנת כ${as.he} באות ${mk.label}: "${mk.note}" ${where} - לבדוק`)
        : T(`Looks like a place you marked as ${as.en} on ${mk.label} ${where} - check`, `דומה למקום שסימנת כ${as.he} באות ${mk.label} ${where} - לבדוק`);
      const x = q.left + hit.u * q.side, y = q.top + hit.v * q.side;
      // the app already circled this place: add the note to that circle instead of a second circle
      const same = issues.find((is) => Math.hypot((is.px ?? is.x) - x, (is.py ?? is.y) - y) < H * 0.4);
      if (same) { same.note += T(` · looks like a place you marked as ${as.en}${mk.note ? `: "${mk.note}"` : ''}`, ` · דומה למקום שסימנת כ${as.he}${mk.note ? `: "${mk.note}"` : ''}`); same.taughtNote = mk.note || ''; same.taughtKind = mk.kind; continue; }
      issues.push({ x, y, r: Math.max(hit.r * q.side * 1.3, H * 0.3), note, kind: 'taught', li: LI.get(g), label: r.ch, px: x, py: y, taughtNote: mk.note || '', taughtKind: mk.kind });
    }
  }
  // 3c. the ktav style, and letters whose shape is far from that style
  const items = letters.map((g, i) => ({ g, i })).filter(({ g }) => g.op === 'M').map(({ g, i }) => ({ label: ref[g.ref].ch, x: g.x, i }));
  const protos = opts.styleProtos || null;
  const style = protos ? guessStyle(items, protos) : null;
  const styleIssues = {};
  if (protos) {
    for (const st of STYLES) {
      if (!protos[st.id]) continue;
      styleIssues[st.id] = styleOutliers(items, protos, st.id).map((o) => {
        const g = letters[o.i], r = ref[g.ref];
        const [x, y, rr] = center(g);
        const it = items.find((q) => q.i === o.i), P = protos[st.id][r.ch];
        const ex = it && P ? explainStyle(it.x, P.p, r.ch) : null;
        return { x, y, r: Math.max(rr, H * 0.6), px: x, py: y, li: o.i, label: r.ch, refIndex: r.index, kind: 'style', style: st.id,
          why: ex ? T(`Not as in ${st.en} ktav: ${ex.en}`, `לא לפי כתב ${st.he}: ${ex.he}`) : undefined,
          note: T(`The shape of ${name(r.ch)} is far from ${st.en} ktav, and from the other ${name(r.ch)} letters here (word ${r.wordText}) - check`, `צורת ה־${r.ch} רחוקה מכתב ${st.he} ומשאר ה־${r.ch} במזוזה (מילה ${r.wordText}) - לבדוק`) };
      });
    }
  }
  const useStyle = opts.style || (style && style.id) || null;
  if (useStyle && styleIssues[useStyle]) for (const is of styleIssues[useStyle]) if (!issues.some((o) => o.li === is.li)) issues.push(is);

  // 3d. a letter written with clearly different ink (darker or lighter than all the others) may have been corrected
  const ms = letters.filter((g) => g.op === 'M' && !g.tiny && g.ink > 0.3 * A);
  if (ms.length > 100) {
    const ds = ms.map((g) => g.dark).sort((a, b) => a - b);
    const med = ds[ds.length >> 1];
    const mad = ds.map((d) => Math.abs(d - med)).sort((a, b) => a - b)[ds.length >> 1] || 1;
    const odd = ms.filter((g) => Math.abs(g.dark - med) > Math.max(28, 6 * 1.4826 * mad)).sort((a, b) => Math.abs(b.dark - med) - Math.abs(a.dark - med)).slice(0, 3);
    for (const g of odd) {
      const r = ref[g.ref], [x, y, rr] = center(g);
      if (issues.some((o) => o.li === LI.get(g))) continue;
      add(x, y, rr, T(`The ink of ${name(r.ch)} looks different from the other letters – maybe a corrected letter (word ${r.wordText}) - check`, `הדיו של ה־${r.ch} נראה שונה משאר האותיות – אולי אות מתוקנת (מילה ${r.wordText}) - לבדוק`), 'retouch', { li: LI.get(g), label: r.ch, refIndex: r.index, px: x, py: y });
    }
  }

  // 3e. a place the sofer answered before (kosher / not kosher / mehudar) that looks like this place: show the sofer's own words
  const allIssues = [...issues, ...Object.values(styleIssues).flat()];
  for (const is of allIssues) {
    if (is.px === undefined) { is.px = is.x; is.py = is.y; }
    is.why = is.why || WHY(is);
    const g = is.li !== undefined && is.li !== null ? letters[is.li] : null;
    if (spots && g && g.zoom) {
      const [u, v] = toView(g, is.px, is.py);
      const mk = is.taughtNote === undefined ? similarMark({ label: is.label, zoom: g.zoom }, spots, u, v) : null;
      if (mk) {
        const as = markWord(mk);
        is.prevNote = mk.note || ''; is.prevKind = mk.kind;
        is.note += T(` · looks like a place you marked as ${as.en}${mk.note ? `: "${mk.note}"` : ''}`, ` · דומה למקום שסימנת כ${as.he}${mk.note ? `: "${mk.note}"` : ''}`);
      }
    }
  }
  // the small picture of each place, for the sofer's answer (kosher / not kosher / mehudar) and the spot memory
  const spotViews = [];
  for (const is of allIssues) {
    const g = is.li !== undefined && is.li !== null ? letters[is.li] : null;
    const box = g && g.zoom ? g : { x0: is.px - H * 0.6, x1: is.px + H * 0.6, y0: is.py - H * 0.6, y1: is.py + H * 0.6 };
    const zoom = g && g.zoom ? g.zoom : viewCrop(seg.gray, box, ZOOM);
    const q = viewSquare(box);
    is.sv = spotViews.length;
    spotViews.push({ zoom, u: (is.px - q.left) / q.side, v: (is.py - q.top) / q.side, r: Math.min(0.25, Math.max(0.05, (H * 0.3) / q.side)), label: is.label || null });
  }
  const metrics = spacingMetrics(seg, letters, H);

  if (lowRes > inspected * 0.5) quality.warnings.push({ kind: 'lowres', note: T('Some strokes are too thin in the photo to check for cracks. Move closer or take the klaf in two halves.', 'חלק מהקווים דקים מדי בתמונה לבדיקת סדקים. התקרב או צלם את הקלף בשני חצאים.') });

  // 4. decide which letters are sure enough to teach the AI
  const wordOk = new Map();
  for (const s of steps) for (const j of s.j) {
    const wd = ref[j].word;
    if (!wordOk.has(wd)) wordOk.set(wd, true);
    if (s.op !== 'M') wordOk.set(wd, false);
    else {
      const g = letters[s.i[0]];
      if (g.wordStart !== ref[j].wordStart || g.wrong) wordOk.set(wd, false);
    }
  }
  const samples = [];
  for (const g of letters) {
    const view = viewCrop(seg.gray, g);
    const base = { x: toBytes(g.x), view, zoom: g.zoom, box: [g.x0, g.y0, g.x1, g.y1] };
    if (g.op === 'M') {
      const r = ref[g.ref];
      // Sure = its whole word lines up exactly with the text, the line is clean,
      // no problem was found in the letter, and the AI (if any) does not disagree.
      let sure = wordOk.get(r.word) && !(g.spots && g.spots.length) && !g.taught && (lineEdits.get(g.line) || 0) <= 1 && steps[g.step].score > -2;
      let modelP = null;
      if (g.probs) {
        modelP = g.probs[LETTER_INDEX[r.ch]];
        let top = 0; g.probs.forEach((p, c) => { if (p > g.probs[top]) top = c; });
        if (LETTERS[top] !== r.ch && modelP < 0.25) sure = false;
      }
      samples.push({ ...base, ...(sure ? { zoom: null } : {}), label: r.ch, sure: !!sure, modelP, why: sure ? '' : 'not sure' });
    } else if (g.op === 'I' && !g.tiny) {
      let guess = null;
      if (g.probs) { let top = 0; g.probs.forEach((p, c) => { if (p > g.probs[top]) top = c; }); guess = LETTERS[top]; }
      samples.push({ ...base, label: guess, sure: false, why: 'extra' });
    }
  }

  const matched = steps.filter((s) => s.op === 'M').length;
  // hundreds of marks or most of the text not found = the photo is not good enough, not a hundred problems
  if (matched < ref.length * 0.45) return retake('notfound', T(`Only ${matched} of ${ref.length} letters could be read. Make sure the whole klaf is in the photo, flat, sharp and well lit, and take it again.`, `רק ${matched} מתוך ${ref.length} אותיות נקראו. ודא שכל הקלף בתמונה, שטוח, חד ומואר היטב, וצלם שוב.`), { rgba: seg.rgba });
  // where each place is, in words: line number (from the top) and the word of the text (for the voice read-out)
  const placeOf = (is) => {
    let g = is.li !== undefined && is.li !== null ? letters[is.li] : null;
    if (!g || g.line === undefined) { let bd = Infinity; for (const o of letters) { if (o.line === undefined) continue; const d = Math.abs((o.y0 + o.y1) / 2 - is.y) * 3 + Math.abs((o.x0 + o.x1) / 2 - is.x); if (d < bd) { bd = d; g = o; } } }
    if (g && g.line !== undefined) is.line = g.line + 1;
    const j = is.refIndex ?? (g && g.op === 'M' ? g.ref : null);
    if (j !== null && j !== undefined && ref[j]) {
      is.word = ref[j].wordText;
      // the letter that must be here by the text of the mezuzah – Qwen is told it, and never guesses it
      if (is.kind !== 'space') is.expect = ref[j].ch;
    }
    if (!is.seen && g && g.seen && is.expect && g.seen !== is.expect) is.seen = g.seen;
  };
  for (const is of issues) placeOf(is);
  for (const list of Object.values(styleIssues || {})) for (const is of list) placeOf(is);
  if (issues.length > MAX_ISSUES) return retake('unclear', T(`The photo gave ${issues.length} unclear places – too many to be real. Take the photo again: klaf flat, even light, phone straight above it, and only the klaf in the frame.`, `התמונה נתנה ${issues.length} מקומות לא ברורים – יותר מדי מכדי שיהיו אמיתיים. צלם שוב: קלף שטוח, אור אחיד, טלפון ישר מעליו, ורק הקלף במסגרת.`), { rgba: seg.rgba });
  return {
    ok: true, rgba: seg.rgba, w, h, issues, quality, samples, klaf, style, styleIssues, spotViews, metrics,
    stats: {
      found: letters.length, expected: ref.length, matched, lines: seg.lines.length,
      missing: steps.filter((s) => s.op === 'D').length, extra: steps.filter((s) => s.op === 'I').length,
      touching: steps.filter((s) => s.op === 'T').length, broken: steps.filter((s) => s.op === 'B').length,
      sure: samples.filter((s) => s.sure).length, usedModel: !!model, taught: taughtCount,
    },
    boxes: letters.map((g) => ({ b: [g.x0, g.y0, g.x1, g.y1], op: g.op, ch: g.op === 'M' ? ref[g.ref].ch : null })),
    // one entry per letter of the text that was found on its own: used for before/after and the printed-copy check
    letters: letters.filter((g) => g.op === 'M').map((g) => ({
      j: g.ref, b: [g.x0, g.y0, g.x1, g.y1], ink: g.ink, dark: Math.round(g.dark * 10) / 10,
      spots: (g.spots || []).length, fp: fingerprint(g.x),
    })),
    letterH: H,
  };
}


/** Words for the kind of a place the sofer marked. */
function markWord(mk) {
  if (mk.kind === 'mehudar') return { en: 'a mehudar problem', he: 'בעיית הידור' };
  if (mk.kind === 'good') return { en: 'kosher', he: 'כשר' };
  return { en: 'not kosher', he: 'פסול' };
}

/** A few words: why this place is marked. */
function WHY(is) {
  const k = is.kind;
  const w = {
    missing: ['maybe a missing letter', 'אולי חסרה אות'],
    extra: ['maybe an extra mark or ink spot', 'אולי סימן עודף או כתם'],
    touch: ['maybe touching the next letter', 'אולי נוגעת באות הסמוכה'],
    bridge: ['maybe touching a letter of the next line', 'אולי נוגעת באות בשורה הבאה'],
    broken: ['maybe a broken letter', 'אולי אות שבורה'],
    pieces: ['maybe a crack (letter in pieces)', 'אולי סדק (האות בחלקים)'],
    hole: ['maybe a crack or missing ink', 'אולי סדק או חסר דיו'],
    thin: ['maybe a crack (very thin ink)', 'אולי סדק (דיו דק מאוד)'],
    closed: ['maybe a closed letter', 'אולי אות סגורה'],
    leg: ['maybe the leg touches the roof', 'אולי הרגל נוגעת בגג'],
    wrong: ['maybe a wrong letter', 'אולי אות שגויה'],
    shape: ['unusual letter shape', 'צורת אות לא רגילה'],
    style: ['shape not as in this ktav', 'צורה לא לפי הכתב'],
    space: ['spacing between words', 'ריווח בין מילים'],
    retouch: ['maybe a corrected letter', 'אולי אות מתוקנת'],
    taught: [is.taughtKind === 'mehudar' ? 'like a mehudar problem you marked' : 'like a problem you marked', is.taughtKind === 'mehudar' ? 'דומה לבעיית הידור שסימנת' : 'דומה לבעיה שסימנת'],
  }[k] || ['check here', 'לבדוק כאן'];
  return T(w[0], w[1]);
}

/** Ink pixels of some components inside a box (every `step`-th pixel). */
function inkPoints(seg, box, ids, step = 1) {
  const set = new Set(ids), pts = [];
  for (let y = box.y0; y <= box.y1; y += step) for (let x = box.x0; x <= box.x1; x += step) if (set.has(seg.labels[y * seg.w + x])) pts.push([x, y]);
  return pts;
}
/** The middle between the two closest ink points of two groups of pieces (where a letter is broken). */
function gapPoint(seg, idsA, idsB, boxA, boxB) {
  const sA = Math.max(1, Math.round(Math.sqrt(((boxA.x1 - boxA.x0 + 1) * (boxA.y1 - boxA.y0 + 1)) / 900)));
  const sB = Math.max(1, Math.round(Math.sqrt(((boxB.x1 - boxB.x0 + 1) * (boxB.y1 - boxB.y0 + 1)) / 900)));
  const a = inkPoints(seg, boxA, idsA, sA), b = inkPoints(seg, boxB, idsB, sB);
  let best = Infinity, p = null;
  for (const [x1, y1] of a) for (const [x2, y2] of b) { const d = (x1 - x2) ** 2 + (y1 - y2) ** 2; if (d < best) { best = d; p = [(x1 + x2) / 2, (y1 + y2) / 2]; } }
  return p ? { px: p[0], py: p[1] } : {};
}
/** Where a letter made of several pieces is split: between the piece `pid` and the rest of the letter. */
function piecePoint(seg, g, pid) {
  const rest = (g.ids || []).filter((i) => i !== pid);
  if (!rest.length) return { px: (g.x0 + g.x1) / 2, py: (g.y0 + g.y1) / 2 };
  const p = gapPoint(seg, rest, [pid], g, g);
  return p.px === undefined ? { px: (g.x0 + g.x1) / 2, py: (g.y0 + g.y1) / 2 } : p;
}
/** Where two letters that are one blob of ink join: the narrowest column in the middle part of the blob. */
function joinPoint(seg, g) {
  const set = new Set(g.ids), w = g.x1 - g.x0 + 1;
  let best = Infinity, bx = null, by = null;
  for (let x = g.x0 + Math.round(w * 0.2); x <= g.x1 - Math.round(w * 0.2); x++) {
    let n = 0, sy = 0;
    for (let y = g.y0; y <= g.y1; y++) if (set.has(seg.labels[y * seg.w + x])) { n++; sy += y; }
    if (n > 0 && n < best) { best = n; bx = x; by = sy / n; }
  }
  return bx === null ? {} : { px: bx, py: by };
}

/** How even the writing is: spaces between letters and words, letter heights, line distances (CV = spread / average). */
function spacingMetrics(seg, letters, H) {
  const cv = (a) => { if (a.length < 8) return null; const m = a.reduce((s, v) => s + v, 0) / a.length; const sd = Math.sqrt(a.reduce((s, v) => s + (v - m) ** 2, 0) / a.length); return m > 0 ? sd / m : null; };
  // drop the most extreme 5% (a stretched letter at the line end, a parasha break)
  const trim = (a) => { const b = a.slice().sort((x, y) => x - y); const k = Math.floor(b.length * 0.05); return b.slice(k, b.length - k); };
  const inWord = [], between = [];
  for (const g of letters) {
    if (g.op !== 'M' || g.gapBefore === undefined) continue;
    (g.wordStart ? between : inWord).push(Math.max(0, g.gapBefore) / H);
  }
  const lineH = (seg.lines || []).map((L) => median(L.letters.map((g) => g.lineBot - g.lineTop)) / H);
  const cy = (seg.lines || []).map((L) => median(L.letters.map((g) => (g.lineTop + g.lineBot) / 2)));
  const pitch = cy.slice(1).map((v, i) => (v - cy[i]) / H);
  return { letterGapCV: cv(trim(inWord)), wordGapCV: cv(trim(between)), lineHeightCV: cv(lineH), linePitchCV: cv(trim(pitch)) };
}
