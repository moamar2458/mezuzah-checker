// Reading the pixels of a picture exactly as they are.
//
// Some browsers change a few pixels on purpose every time a web page reads a picture from a canvas, to stop
// websites from tracking people ("fingerprinting protection": Firefox in strict / private mode or with
// resistFingerprinting, Brave, some privacy add-ons). For most sites that does not matter, but a mezuzah check
// looks at single pixels: the changed pixels look like hundreds of tiny cracks and holes, so the check says
// there are far too many problems – while the same photo in Chrome is fine.
//
// So, once, the app draws a small known picture and reads it back:
//   * the same → read the canvas as usual (Chrome, normal Firefox)
//   * changed  → read the pixels through a video frame (WebCodecs), which those protections do not change
//   * changed both ways → the photo cannot be read exactly: the app says so and how to fix it.

const TW = 48, TH = 32;

function testPicture() {
  const c = document.createElement('canvas'); c.width = TW; c.height = TH;
  const x = c.getContext('2d', { willReadFrequently: true });
  for (let y = 0; y < TH; y++) for (let i = 0; i < TW; i += 4) {
    x.fillStyle = `rgb(${(i * 5 + y * 3) % 256},${(i * 11) % 256},${(y * 7 + 40) % 256})`;
    x.fillRect(i, y, 4, 1);
  }
  // text and a drawn picture too: some protections only change pictures that contain them
  x.fillStyle = '#000'; x.font = '10px sans-serif'; x.fillText('אבג', 2, 10);
  return { c, x };
}
/** What the test picture must read as, without the text corner (text drawing differs between computers). */
function expected() {
  const e = new Uint8ClampedArray(TW * TH * 4);
  for (let y = 0; y < TH; y++) for (let i = 0; i < TW; i++) {
    const b = i - (i % 4), k = (y * TW + i) * 4;
    e[k] = (b * 5 + y * 3) % 256; e[k + 1] = (b * 11) % 256; e[k + 2] = (y * 7 + 40) % 256; e[k + 3] = 255;
  }
  return e;
}
const TEXT_ROWS = 14; // rows 0..13 hold the text: not compared
function same(d) {
  const e = expected();
  let bad = 0;
  for (let i = TEXT_ROWS * TW * 4; i < e.length; i++) if (d[i] !== e[i]) bad++;
  return bad === 0;
}

const hasFrames = () => typeof VideoFrame !== 'undefined';
/** Pixels of a canvas part through a video frame. */
async function viaFrame(canvas, x, y, w, h) {
  const vf = new VideoFrame(canvas, { timestamp: 0, visibleRect: { x, y, width: w, height: h }, alpha: 'discard' });
  try {
    const out = new Uint8ClampedArray(w * h * 4);
    try { await vf.copyTo(out, { format: 'RGBA' }); return out; } catch { /* this browser cannot convert: read its own order */ }
    const fmt = vf.format, raw = new Uint8ClampedArray(vf.allocationSize());
    const layout = await vf.copyTo(raw);
    if (!/^(RGB|BGR)[AX]$/.test(fmt)) throw new Error(`frame format ${fmt}`);
    const stride = layout[0].stride, off = layout[0].offset, bgr = fmt.startsWith('BGR');
    for (let yy = 0; yy < h; yy++) for (let xx = 0; xx < w; xx++) {
      const s = off + yy * stride + xx * 4, d = (yy * w + xx) * 4;
      out[d] = raw[s + (bgr ? 2 : 0)]; out[d + 1] = raw[s + 1]; out[d + 2] = raw[s + (bgr ? 0 : 2)]; out[d + 3] = 255;
    }
    return out;
  } finally { vf.close(); }
}

let modeP = null;
/** 'canvas' (reads are exact), 'frame' (the canvas is changed, video frames are exact) or 'bad'. */
export function pixelMode() {
  if (!modeP) modeP = (async () => {
    try {
      const { c, x } = testPicture();
      if (same(x.getImageData(0, 0, TW, TH).data)) return 'canvas';
      if (hasFrames()) { try { if (same(await viaFrame(c, 0, 0, TW, TH))) return 'frame'; } catch { /* no */ } }
      return 'bad';
    } catch { return 'canvas'; }
  })();
  return modeP;
}

/** The exact pixels (RGBA) of a part of a 2D canvas. */
export async function readPixels(ctx, x, y, w, h) {
  if ((await pixelMode()) === 'frame') { try { return await viaFrame(ctx.canvas, x, y, w, h); } catch { /* fall back */ } }
  return ctx.getImageData(x, y, w, h).data;
}

/** Hebrew / English help when the photo cannot be read exactly. */
export function pixelHelp(T) {
  const ff = /firefox/i.test(navigator.userAgent);
  return ff
    ? T('Firefox\'s fingerprint protection changes the photo (it adds tiny dots), so the check would find false problems. Click the shield (or the picture icon) left of the address and turn protection off for this site, or allow "canvas image data". Chrome works without changes.',
      'הגנת "טביעת האצבע" של Firefox משנה את התמונה (מוסיפה נקודות קטנות), ולכן הבדיקה תמצא בעיות שאינן קיימות. לחץ על המגן (או על סמל התמונה) משמאל לכתובת וכבה את ההגנה לאתר הזה, או אשר "נתוני תמונה של קנבס". ב־Chrome זה עובד בלי שינוי.')
    : T('This browser changes the photo on purpose (privacy protection), so the check would find false problems. Turn the protection off for this site, or use Chrome.',
      'הדפדפן הזה משנה את התמונה בכוונה (הגנת פרטיות), ולכן הבדיקה תמצא בעיות שאינן קיימות. כבה את ההגנה לאתר הזה, או השתמש ב־Chrome.');
}
