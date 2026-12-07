// Before / after test of the סת"ם library connection, on a real scanned mezuzah, in plain Node.
//   node app/dev/letter-rules-test.mjs ~/מסמכים/מזוזה1.pdf [how many marks, default 10]   (a PDF scan or a photo)
// The engine finds the marks; for each marked letter Qwen is asked the app's own question twice:
//   before – without halachot (as up to version 1.0.14); after – with the letter's halachot from the library.
// Pictures and answers go to app/dev/photos/letter-test/ (git-ignored); answers are saved after each one,
// so a rerun continues where it stopped. Needs Ollama (qwen3.5:4b) and the library (port 8770) running.
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { analyze } from '../js/pipeline.js';
import { parseReference } from '../js/reference.js';
import { spotQuestion, readSpotAnswer } from '../js/spot-prompt.js';

const [pdf, nArg] = process.argv.slice(2);
const N = Number(nArg || 10);
const OUT = path.join(path.dirname(new URL(import.meta.url).pathname), 'photos', 'letter-test', path.basename(pdf).replace(/\.[^.]+$/, ''));
fs.mkdirSync(OUT, { recursive: true });
const OLLAMA = 'http://127.0.0.1:11434', MODEL = process.env.MODEL || 'qwen3.5:4b', STAM = 'http://127.0.0.1:8770';
const KIND_HE = { missing: 'אות חסרה', extra: 'סימן עודף', touch: 'אותיות נוגעות', bridge: 'נגיעה בשורה הבאה', broken: 'אות שבורה', pieces: 'סדק', hole: 'סדק או חסר דיו', thin: 'דיו דק', closed: 'אות סגורה', leg: 'רגל נוגעת בגג', wrong: 'אות שגויה', shape: 'צורה לא רגילה', space: 'רווח', style: 'צורת הכתב', retouch: 'אות מתוקנת', taught: 'דומה לסימון קודם' };
const BASE_SEV = { missing: 3, extra: 3, touch: 3, bridge: 3, broken: 3, pieces: 3, hole: 3, closed: 3, leg: 3, wrong: 3, thin: 2, shape: 2, taught: 2, space: 1, style: 1, retouch: 1 };
const FIN = 'כשאתה מזכיר אות סופית (ך ם ן ף ץ) בפני עצמה, כתוב אחריה "סופית", למשל "ך סופית".';

// 1. the scan → RGBA
const png = path.join(OUT, 'page.png');
if (!fs.existsSync(png)) {
  if (/\.pdf$/i.test(pdf)) execFileSync('pdftoppm', ['-r', '300', '-png', '-singlefile', pdf, png.replace(/\.png$/, '')]);
  else execFileSync('ffmpeg', ['-v', 'error', '-i', pdf, png]); // a photo
}
const [w, h] = execFileSync('ffprobe', ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'csv=p=0', png]).toString().trim().split(',').map(Number);
const rgba = new Uint8ClampedArray(execFileSync('ffmpeg', ['-v', 'error', '-i', png, '-f', 'rawvideo', '-pix_fmt', 'rgba', '-'], { maxBuffer: 1e9 }));

// 2. the engine
let t0 = Date.now();
const res = analyze(rgba, w, h, { ref: parseReference() });
console.log(`engine: ${res.issues.length} marks in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
const lh = res.letterH || (res.quality && res.quality.letterHeightPx) || 40;

// 3. the app's picture of a place: 3.2 letter heights around it, 256×256, four red corners
function spotJpeg(is, file) {
  const S = 256, side = 3.2 * lh, k = side / S, cx = is.px ?? is.x, cy = is.py ?? is.y;
  const buf = Buffer.alloc(S * S * 3, 221);
  for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) {
    const sx = cx + (x - S / 2) * k, sy = cy + (y - S / 2) * k;
    const x0 = Math.floor(sx), y0 = Math.floor(sy);
    if (x0 < 0 || y0 < 0 || x0 + 1 >= res.w || y0 + 1 >= res.h) continue;
    const fx = sx - x0, fy = sy - y0;
    for (let c = 0; c < 3; c++) {
      const p = (yy, xx) => res.rgba[(yy * res.w + xx) * 4 + c];
      buf[(y * S + x) * 3 + c] = Math.round(p(y0, x0) * (1 - fx) * (1 - fy) + p(y0, x0 + 1) * fx * (1 - fy) + p(y0 + 1, x0) * (1 - fx) * fy + p(y0 + 1, x0 + 1) * fx * fy);
    }
  }
  const r = Math.round(S * 0.17), l = Math.round(S * 0.06);
  const dot = (x, y) => { for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) { const i = ((y + a) * S + x + b) * 3; if (i >= 0 && i < buf.length - 2) { buf[i] = 224; buf[i + 1] = 32; buf[i + 2] = 32; } } };
  for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) {
    const X = S / 2 + sx * r, Y = S / 2 + sy * r;
    for (let i = 0; i <= l; i++) { dot(X - sx * i, Y); dot(X, Y - sy * i); }
  }
  execFileSync('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${S}x${S}`, '-i', '-', '-q:v', '3', file], { input: buf });
  return fs.readFileSync(file).toString('base64');
}

// 4. Qwen, with exactly the app's settings
async function ask(p, image) {
  const t = Date.now();
  const r = await fetch(`${OLLAMA}/api/chat`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({
    model: MODEL, stream: false, think: false, keep_alive: '10m', format: p.schema,
    options: { temperature: 0.2, num_predict: p.max, num_ctx: 4096 },
    messages: [{ role: 'system', content: `${p.system}\n${FIN}` }, { role: 'user', content: p.text, images: [image] }] }) });
  const j = await r.json();
  const txt = ((j.message && j.message.content) || '').trim();
  let a; try { a = JSON.parse(txt); } catch { a = JSON.parse((txt.match(/\{[\s\S]*\}/) || ['{}'])[0]); }
  return { a, secs: (Date.now() - t) / 1000, promptTokens: j.prompt_eval_count, outTokens: j.eval_count };
}

// 5. the marks on letters (as the app explains them: the red ones, in order)
const marks = res.issues.map((is, i) => ({ is, i })).filter(({ is }) => (is.expect || is.label) && !is.okLike).slice(0, N);
const saved = path.join(OUT, 'answers.json');
const out = fs.existsSync(saved) ? JSON.parse(fs.readFileSync(saved, 'utf8')) : { marks: res.issues.length, items: {} };
out.marks = res.issues.length; out.kinds = res.issues.reduce((m, is) => ((m[is.kind] = (m[is.kind] || 0) + 1), m), {});
const save = () => fs.writeFileSync(saved, JSON.stringify(out, null, 1));
t0 = Date.now();
try { await ask({ system: 'x', text: 'שלום', max: 5, schema: { type: 'object', properties: { a: { type: 'string' } } } }, spotJpeg(marks[0].is, path.join(OUT, 'warm.jpg'))); } catch { /* only loading the model */ }
console.log(`qwen loaded in ${((Date.now() - t0) / 1000).toFixed(0)}s`);
for (const { is, i } of marks) {
  const letter = is.expect || is.label;
  const key = `m${i}`;
  const rec = out.items[key] || { place: i + 1, letter, kind: is.kind, word: is.word, line: is.line, note: is.why || is.note || '', seen: is.seen || null, img: `spot-${i + 1}.jpg` };
  const image = spotJpeg(is, path.join(OUT, rec.img));
  const place = { letter, word: is.word, line: is.line, seen: is.seen, note: is.why || is.note, kindHe: KIND_HE[is.kind] || is.kind, rules: [], base: Math.round(BASE_SEV[is.kind] ?? 2) };
  if (!rec.before) {
    const r = await ask(spotQuestion(place), image);
    rec.before = { ...readSpotAnswer(r.a), secs: r.secs, promptTokens: r.promptTokens };
    out.items[key] = rec; save();
    console.log(`${key} ${letter} ${is.kind} before ${r.secs.toFixed(0)}s`);
  }
  if (!rec.after) {
    const tl = Date.now();
    const lr = await (await fetch(`${STAM}/api/letter?k=${encodeURIComponent(letter)}&issue=${is.kind}`)).json().catch(() => null);
    const libSecs = (Date.now() - tl) / 1000;
    const halachot = (lr && lr.rules) || [];
    const r = await ask(spotQuestion({ ...place, halachot, like: (lr && lr.like) || [] }), image);
    rec.after = { ...readSpotAnswer(r.a, halachot), halachot, secs: r.secs, libSecs, promptTokens: r.promptTokens };
    out.items[key] = rec; save();
    console.log(`${key} ${letter} ${is.kind} after ${r.secs.toFixed(0)}s (${halachot.length} halachot)`);
  }
}
await fetch(`${OLLAMA}/api/generate`, { method: 'POST', body: JSON.stringify({ model: MODEL, keep_alive: 0 }) }).catch(() => {});
console.log('ALL DONE');
