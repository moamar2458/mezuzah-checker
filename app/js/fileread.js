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

async function openPdf(buf) {
  let pdfjs;
  try { pdfjs = await pdfReader(); } catch { throw problem('The PDF reader could not be loaded. Connect to the internet once, or save the page as JPG.', 'לא ניתן לטעון את קורא ה-PDF. התחבר לאינטרנט פעם אחת, או שמור את הדף כ-JPG.'); }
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
  return { kind: 'pdf', pages: doc.numPages, page: (i) => render(i), thumb: (i, size) => render(i, size), close: () => doc.destroy() };
}

/** A small copy of a picture (for the page list). */
function scaled(img, size) {
  const k = Math.min(1, size / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.max(1, Math.round(img.width * k)); c.height = Math.max(1, Math.round(img.height * k));
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return c;
}
