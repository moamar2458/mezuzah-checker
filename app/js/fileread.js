// Opening any picture file: JPG, PNG, WEBP, GIF, BMP (by the browser), HEIC/HEIF (iPhone), TIFF and PDF (also many pages).
// Every page becomes one full-resolution picture (a canvas or ImageBitmap) for the normal check.
// The readers for PDF, TIFF and HEIC are part of the app (folder vendor/), so they work offline, on the iPhone and on the PC.
import { T } from './i18n.js';

/** A Hebrew/English message the sofer can understand, for a file that cannot be opened. */
export class FileProblem extends Error {}
const problem = (en, he) => new FileProblem(T(en, he));

// how big a picture the device can hold (iPhone Safari stops at about 16 million pixels per canvas)
const IOS = typeof navigator !== 'undefined' && (/iPhone|iPad|iPod/.test(navigator.userAgent) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1));
export const MAX_PIXELS = IOS ? 16e6 : 50e6;

/** What kind of file this is, from its first bytes (the name can be wrong). */
export function sniff(head, name = '') {
  const s = (a, b) => String.fromCharCode(...head.subarray(a, b));
  if (s(0, 5) === '%PDF-') return 'pdf';
  if ((head[0] === 0x49 && head[1] === 0x49 && head[2] === 0x2a && head[3] === 0) || (head[0] === 0x4d && head[1] === 0x4d && head[2] === 0 && head[3] === 0x2a)) return 'tiff';
  if (s(4, 8) === 'ftyp') {
    const brand = s(8, 12);
    if (['avif', 'avis'].includes(brand)) return 'avif';
    if (['heic', 'heix', 'hevc', 'hevx', 'heim', 'heis', 'mif1', 'msf1', 'mif2'].includes(brand)) return 'heic';
  }
  if (head[0] === 0xff && head[1] === 0xd8) return 'jpeg';
  if (head[0] === 0x89 && s(1, 4) === 'PNG') return 'png';
  if (s(0, 4) === 'GIF8') return 'gif';
  if (s(0, 2) === 'BM') return 'bmp';
  if (s(0, 4) === 'RIFF' && s(8, 12) === 'WEBP') return 'webp';
  const ext = (name.split('.').pop() || '').toLowerCase();
  return { jpg: 'jpeg', jpeg: 'jpeg', png: 'png', gif: 'gif', bmp: 'bmp', webp: 'webp', tif: 'tiff', tiff: 'tiff', heic: 'heic', heif: 'heic', pdf: 'pdf' }[ext] || 'unknown';
}

/** The browser's own reader (all common types; on the iPhone also HEIC and TIFF). */
async function nativeImage(blob) {
  try { return await createImageBitmap(blob, { imageOrientation: 'from-image' }); } catch { /* try the next way */ }
  try { return await createImageBitmap(blob); } catch { /* try the next way */ }
  // an <img> can read more types than createImageBitmap in some browsers (Safari: TIFF, HEIC)
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    if (!img.naturalWidth) throw new Error('empty');
    const c = document.createElement('canvas'); c.width = img.naturalWidth; c.height = img.naturalHeight;
    c.getContext('2d').drawImage(img, 0, 0);
    return c;
  } finally { URL.revokeObjectURL(url); }
}

const rgbaCanvas = (rgba, w, h) => {
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  c.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(rgba.buffer, rgba.byteOffset, w * h * 4), w, h), 0, 0);
  return c;
};

let scriptsP = null;
/** The TIFF reader (UTIF) and its unzip helper are plain scripts: load them once, when first needed. */
function tiffReader() {
  if (!scriptsP) scriptsP = (async () => {
    for (const src of ['vendor/pako_inflate.min.js', 'vendor/UTIF.js']) {
      await new Promise((resolve, reject) => {
        const el = document.createElement('script'); el.src = src; el.onload = resolve; el.onerror = () => reject(new Error(src));
        document.head.appendChild(el);
      });
    }
    return self.UTIF;
  })();
  return scriptsP;
}

let heifP = null;
const heifReader = () => (heifP = heifP || import('../vendor/libheif-bundle.mjs').then((m) => m.default()));
let pdfP = null;
const pdfReader = () => (pdfP = pdfP || import('../vendor/pdf.min.mjs').then((m) => {
  m.GlobalWorkerOptions.workerSrc = new URL('../vendor/pdf.worker.min.mjs', import.meta.url).href;
  return m;
}));

/**
 * Open a file. Returns { kind, pages, page(i) → Promise<canvas|ImageBitmap>, thumb(i, size) → Promise<canvas>, close() }.
 * Throws FileProblem with a clear message when it cannot be opened.
 */
export async function openImageFile(file) {
  if (!file || !file.size) throw problem('The file is empty.', 'הקובץ ריק.');
  const buf = new Uint8Array(await file.arrayBuffer());
  const kind = sniff(buf.subarray(0, 16), file.name || '');
  const single = (img) => ({ kind, pages: 1, page: async () => img, thumb: async (i, size) => scaled(img, size), close() {} });

  if (kind === 'pdf') return openPdf(buf);

  if (kind === 'tiff') {
    // Safari reads TIFF by itself; everywhere else the TIFF reader of the app
    if (IOS) { try { return single(await nativeImage(file)); } catch { /* use the app's reader */ } }
    let UTIF;
    try { UTIF = await tiffReader(); } catch { throw problem('The TIFF reader could not be loaded. Connect to the internet once, or save the scan as PDF / JPG.', 'לא ניתן לטעון את קורא ה-TIFF. התחבר לאינטרנט פעם אחת, או שמור את הסריקה כ-PDF או JPG.'); }
    let ifds;
    try { ifds = UTIF.decode(buf.buffer).filter((f) => f.t256 && f.t257); } catch { ifds = []; }
    if (!ifds.length) throw problem('This TIFF file is damaged or of an unknown kind.', 'קובץ ה-TIFF הזה פגום או מסוג לא מוכר.');
    const pageImg = async (i) => {
      const ifd = ifds[i];
      try { UTIF.decodeImage(buf.buffer, ifd, ifds); } catch { throw problem(`Page ${i + 1} of the TIFF file could not be read (unknown compression).`, `לא ניתן לקרוא את עמוד ${i + 1} בקובץ ה-TIFF (דחיסה לא מוכרת).`); }
      const w = ifd.width, h = ifd.height;
      if (w * h > MAX_PIXELS) throw problem(`The picture is too big for this device (${w}×${h}). Scan at 600 dpi or less.`, `התמונה גדולה מדי למכשיר הזה (${w}×${h}). סרוק ב־600 dpi או פחות.`);
      return rgbaCanvas(UTIF.toRGBA8(ifd), w, h);
    };
    return { kind, pages: ifds.length, page: pageImg, thumb: async (i, size) => scaled(await pageImg(i), size), close() {} };
  }

  if (kind === 'heic' || kind === 'avif') {
    // the iPhone reads its own photos by itself; on the PC the app's HEIC reader
    try { return single(await nativeImage(file)); } catch { /* use the app's reader */ }
    if (kind === 'avif') throw problem('This browser cannot open AVIF pictures. Save it as JPG or PNG.', 'הדפדפן הזה לא יכול לפתוח תמונות AVIF. שמור אותה כ-JPG או PNG.');
    let lib;
    try { lib = await heifReader(); } catch { throw problem('The HEIC reader could not be loaded. Connect to the internet once, or send the photo as JPG.', 'לא ניתן לטעון את קורא ה-HEIC. התחבר לאינטרנט פעם אחת, או שלח את התמונה כ-JPG.'); }
    let imgs;
    try { imgs = new lib.HeifDecoder().decode(buf); } catch { imgs = []; }
    if (!imgs || !imgs.length) throw problem('This HEIC photo is damaged or of an unknown kind.', 'תמונת ה-HEIC הזאת פגומה או מסוג לא מוכר.');
    const im = imgs[0];
    const w = im.get_width(), h = im.get_height();
    if (w * h > MAX_PIXELS) throw problem(`The picture is too big for this device (${w}×${h}).`, `התמונה גדולה מדי למכשיר הזה (${w}×${h}).`);
    const data = new ImageData(w, h);
    await new Promise((resolve, reject) => im.display(data, (d) => (d ? resolve() : reject(new Error('heic')))))
      .catch(() => { throw problem('This HEIC photo could not be read.', 'לא ניתן לקרוא את תמונת ה-HEIC הזאת.'); });
    const c = document.createElement('canvas'); c.width = w; c.height = h; c.getContext('2d').putImageData(data, 0, 0);
    return single(c);
  }

  // JPG, PNG, WEBP, GIF (first frame), BMP – and anything else the browser happens to know
  try { return single(await nativeImage(file)); } catch {
    if (kind === 'unknown') throw problem('This is not a picture or PDF file the app knows. Use JPG, PNG, HEIC, WEBP, TIFF, BMP, GIF or PDF.', 'זה לא קובץ תמונה או PDF שהאפליקציה מכירה. השתמש ב-JPG, PNG, HEIC, WEBP, TIFF, BMP, GIF או PDF.');
    throw problem('The picture file is damaged or could not be read.', 'קובץ התמונה פגום או שלא ניתן לקרוא אותו.');
  }
}

// ---------- PDF ----------
// A scanned page is one picture inside the PDF. Drawing the page again would shrink or stretch that picture, a little
// differently in every browser – so the picture itself is taken out, at its full size:
//   1. a JPEG picture is read straight from the file, exactly like a .jpg file (the same pixels in every browser);
//   2. any other single picture is taken as the PDF reader decoded it;
//   3. a page that is not one picture (text, drawings, a turned page) is drawn, as before.

const ascii = (s) => Uint8Array.from(s, (c) => c.charCodeAt(0));
function indexOfBytes(buf, pat, from = 0, to = buf.length) {
  outer: for (let i = from; i <= to - pat.length; i++) { for (let k = 0; k < pat.length; k++) if (buf[i + k] !== pat[k]) continue outer; return i; }
  return -1;
}
function countBytes(buf, pat) { let n = 0, i = -1; while ((i = indexOfBytes(buf, pat, i + 1)) >= 0) n++; return n; }
function lastIndexOfBytes(buf, pat, from) {
  outer: for (let i = Math.min(from, buf.length - pat.length); i >= 0; i--) { for (let k = 0; k < pat.length; k++) if (buf[i + k] !== pat[k]) continue outer; return i; }
  return -1;
}
/** Width and height of a JPEG from its header, or null. */
function jpegSize(b) {
  if (b[0] !== 0xff || b[1] !== 0xd8) return null;
  let i = 2;
  while (i + 9 < b.length) {
    if (b[i] !== 0xff) return null;
    const m = b[i + 1];
    if (m === 0xff) { i++; continue; }
    if (m >= 0xd0 && m <= 0xd9) { i += 2; continue; }
    const len = (b[i + 2] << 8) | b[i + 3];
    if (m >= 0xc0 && m <= 0xcf && m !== 0xc4 && m !== 0xc8 && m !== 0xcc) return { h: (b[i + 5] << 8) | b[i + 6], w: (b[i + 7] << 8) | b[i + 8], parts: b[i + 9] };
    i += 2 + len;
  }
  return null;
}
/** Every plain JPEG picture stored in the PDF file, in file order: [{ start, end, w, h }]. */
export function findJpegStreams(buf) {
  const out = [], DCT = ascii('/DCTDecode'), STREAM = ascii('stream'), END = ascii('endstream'), OBJ = ascii(' obj');
  if (indexOfBytes(buf, ascii('/Encrypt')) >= 0) return out; // a locked file: the pictures inside are scrambled
  let at = 0;
  for (;;) {
    const k = indexOfBytes(buf, DCT, at);
    if (k < 0) break;
    at = k + DCT.length;
    const st = indexOfBytes(buf, STREAM, k, Math.min(buf.length, k + 2000));
    const ob = lastIndexOfBytes(buf, OBJ, k);
    if (st < 0 || ob < 0 || k - ob > 4000) continue;
    const dict = String.fromCharCode(...buf.subarray(ob, st));
    if (!/\/Subtype\s*\/Image/.test(dict) || /\/DeviceCMYK|\/Decode\s*\[|\/ImageMask\s+true/.test(dict)) continue;
    if (!/\/Filter\s*(\/DCTDecode|\[\s*\/DCTDecode\s*\])/.test(dict)) continue; // packed again in another way: not a plain JPEG
    let start = st + STREAM.length;
    if (buf[start] === 0x0d) start++;
    if (buf[start] === 0x0a) start++;
    const len = /\/Length\s+(\d+)(?!\s+\d+\s+R)/.exec(dict);
    let end = len ? start + Number(len[1]) : -1;
    if (end < 0 || end > buf.length || indexOfBytes(buf, END, end, Math.min(buf.length, end + 12)) < 0) {
      end = indexOfBytes(buf, END, start);
      if (end < 0) continue;
      while (end > start && (buf[end - 1] === 0x0a || buf[end - 1] === 0x0d)) end--;
    }
    const size = jpegSize(buf.subarray(start, Math.min(end, start + 65536 * 4)));
    if (!size || !size.w || !size.h) continue;
    out.push({ start, end, w: size.w, h: size.h });
    at = end;
  }
  return out;
}

/** Is this page just one upright picture that covers it? → { id, w, h } of that picture, else null. */
async function onePicture(pdfjs, page) {
  if (page.rotate % 360) return null;
  const O = pdfjs.OPS, ops = await page.getOperatorList();
  const no = new Set([O.showText, O.showSpacedText, O.nextLineShowText, O.nextLineSetSpacingShowText, O.paintInlineImageXObject, O.paintImageMaskXObject,
    O.paintImageXObjectRepeat, O.paintFormXObjectBegin, O.shadingFill, O.fill, O.eoFill, O.stroke, O.fillStroke, O.eoFillStroke, O.closeStroke, O.closeFillStroke, O.closeEOFillStroke].filter((v) => v !== undefined));
  const mul = (m, a) => [m[0] * a[0] + m[2] * a[1], m[1] * a[0] + m[3] * a[1], m[0] * a[2] + m[2] * a[3], m[1] * a[2] + m[3] * a[3], m[0] * a[4] + m[2] * a[5] + m[4], m[1] * a[4] + m[3] * a[5] + m[5]];
  let m = [1, 0, 0, 1, 0, 0], pic = null, n = 0;
  const st = [];
  for (let i = 0; i < ops.fnArray.length; i++) {
    const fn = ops.fnArray[i], a = ops.argsArray[i];
    if (no.has(fn)) return null;
    if (fn === O.save) st.push(m);
    else if (fn === O.restore) m = st.pop() || m;
    else if (fn === O.transform) m = mul(m, a);
    else if (fn === O.paintImageXObject) { n++; pic = { id: a[0], w: a[1], h: a[2], m }; }
  }
  if (n !== 1 || !pic || !pic.w || !pic.h) return null;
  const [x0, y0, x1, y1] = page.view, pw = x1 - x0, ph = y1 - y0, k = pic.m;
  // upright, not mirrored, not squeezed, and covering (almost) the whole page
  if (k[0] <= 0 || k[3] <= 0 || Math.abs(k[1]) > 0.002 * k[0] || Math.abs(k[2]) > 0.002 * k[3]) return null;
  if (k[0] * k[3] < 0.85 * pw * ph) return null;
  const sx = pic.w / k[0], sy = pic.h / k[3];
  if (Math.abs(sx / sy - 1) > 0.02) return null;
  return pic;
}

async function openPdf(buf) {
  let pdfjs;
  try { pdfjs = await pdfReader(); } catch { throw problem('The PDF reader could not be loaded. Connect to the internet once, or save the page as JPG.', 'לא ניתן לטעון את קורא ה-PDF. התחבר לאינטרנט פעם אחת, או שמור את הדף כ-JPG.'); }
  // the JPEG pictures inside the file (looked for before the PDF reader takes the file's bytes)
  let jpegs = [], plainScan = false;
  try {
    jpegs = findJpegStreams(buf).map((j) => ({ w: j.w, h: j.h, bytes: buf.slice(j.start, j.end) }));
    // no fonts (so no writing) and no other pictures in the file
    plainScan = jpegs.length === 1 && indexOfBytes(buf, ascii('/Font')) < 0 && countBytes(buf, ascii('/Subtype/Image')) + countBytes(buf, ascii('/Subtype /Image')) === 1;
  } catch { jpegs = []; plainScan = false; }
  let doc;
  try {
    doc = await pdfjs.getDocument({ data: buf, isEvalSupported: false, enableXfa: false }).promise;
  } catch (e) {
    if (e && e.name === 'PasswordException') throw problem('This PDF is locked with a password. Save it again without a password.', 'קובץ ה-PDF נעול בסיסמה. שמור אותו שוב בלי סיסמה.');
    throw problem('This PDF file is damaged or could not be read.', 'קובץ ה-PDF פגום או שלא ניתן לקרוא אותו.');
  }
  const render = async (i, longSide) => {
    const page = await doc.getPage(i + 1);
    const v1 = page.getViewport({ scale: 1 });
    // full detail: up to 600 dpi (PDF units are 1/72 inch), as big as this device can hold
    let scale = longSide ? longSide / Math.max(v1.width, v1.height) : 600 / 72;
    scale = Math.min(scale, Math.sqrt(MAX_PIXELS / (v1.width * v1.height)));
    const vp = page.getViewport({ scale });
    const c = document.createElement('canvas'); c.width = Math.floor(vp.width); c.height = Math.floor(vp.height);
    const ctx = c.getContext('2d');
    ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, c.width, c.height);
    try { await page.render({ canvasContext: ctx, viewport: vp }).promise; } catch { throw problem(`Page ${i + 1} of the PDF could not be drawn.`, `לא ניתן לצייר את עמוד ${i + 1} בקובץ ה-PDF.`); }
    page.cleanup();
    return c;
  };
  const jpegImage = async (j) => { const im = await nativeImage(new Blob([j.bytes], { type: 'image/jpeg' })); return im.width === j.w && im.height === j.h ? im : null; };
  /** The picture of a scanned page itself (see above), or null when the page is not one picture. */
  const picture = async (i) => {
    const page = await doc.getPage(i + 1);
    // The usual scan: a file of one page that holds one JPEG picture and no writing, the page upright and shaped
    // like the picture. Then the picture is the page – no need to let the PDF reader unpack it first (slow for a big scan).
    if (doc.numPages === 1 && jpegs.length === 1 && plainScan && !(page.rotate % 360) && jpegs[0].w * jpegs[0].h <= MAX_PIXELS) {
      const [x0, y0, x1, y1] = page.view, pa = (x1 - x0) / (y1 - y0), ja = jpegs[0].w / jpegs[0].h;
      // (a nearly square picture could lie turned on the page without changing the shape: that is checked the long way)
      if (Math.abs(pa / ja - 1) < 0.01 && Math.abs(ja - 1) > 0.025) { try { const im = await jpegImage(jpegs[0]); if (im) return im; } catch { /* the long way */ } }
    }
    const pic = await onePicture(pdfjs, page);
    if (!pic || pic.w * pic.h > MAX_PIXELS) return null;
    // 1. the JPEG file inside the PDF
    const j = jpegs.length === doc.numPages ? jpegs[i] : jpegs.length === 1 && doc.numPages === 1 ? jpegs[0] : null;
    if (j && j.w === pic.w && j.h === pic.h) { try { const im = await jpegImage(j); if (im) return im; } catch { /* the next way */ } }
    // 2. the picture as the PDF reader decoded it
    const obj = await new Promise((res) => { try { (String(pic.id).startsWith('g_') ? page.commonObjs : page.objs).get(pic.id, res); } catch { res(null); } });
    if (!obj) return null;
    const c = document.createElement('canvas'); c.width = obj.width; c.height = obj.height;
    const ctx = c.getContext('2d');
    if (obj.bitmap) { ctx.drawImage(obj.bitmap, 0, 0); return c; }
    if (!obj.data) return null;
    const px = obj.width * obj.height, id = ctx.createImageData(obj.width, obj.height), o = id.data, d = obj.data;
    if (d.length === px * 4) o.set(d);
    else if (d.length === px * 3) for (let p = 0, q = 0; p < px * 3; p += 3, q += 4) { o[q] = d[p]; o[q + 1] = d[p + 1]; o[q + 2] = d[p + 2]; o[q + 3] = 255; }
    else if (d.length === px) for (let p = 0, q = 0; p < px; p++, q += 4) { o[q] = o[q + 1] = o[q + 2] = d[p]; o[q + 3] = 255; }
    else return null; // (1 bit per pixel and other packings: draw the page)
    ctx.putImageData(id, 0, 0);
    return c;
  };
  const pageImage = async (i) => { let im = null; try { im = await picture(i); } catch { im = null; } return im || render(i); };
  return { kind: 'pdf', pages: doc.numPages, page: pageImage, thumb: (i, size) => render(i, size), close: () => doc.destroy() };
}

/** A small copy of a picture (for the page list). */
function scaled(img, size) {
  const k = Math.min(1, size / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}
