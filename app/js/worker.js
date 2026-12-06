// Runs the heavy work in the background so the screen does not freeze:
//   'image'  the photo is handed over once and kept here; the klaf is looked for at once (the green frame)
//   'check'  the whole check, on the kept photo, with the frame the sofer chose
//   'lines'  which lines of the klaf look blurry or dark (optional, from Settings)
//   'forget' the photo is not needed any more
import { analyze } from './pipeline.js';
import { parseReference } from './reference.js';
import { deserializeModel } from './nn.js';
import { setLang } from './i18n.js';
import { guessQuad, lineQuality } from './frame.js';

let model = null, modelKey = null;
let photo = null; // { rgba, w, h }

self.onmessage = (e) => {
  const m = e.data, { id } = m;
  try {
    if (m.type === 'image') {
      photo = { rgba: new Uint8ClampedArray(m.rgba), w: m.w, h: m.h };
      self.postMessage({ id, ok: true, res: { quad: guessQuad(photo.rgba, photo.w, photo.h) } });
      return;
    }
    if (m.type === 'forget') { photo = null; self.postMessage({ id, ok: true, res: {} }); return; }
    if (m.type === 'lines') {
      if (!photo) throw new Error('no photo');
      const info = lineQuality(photo.rgba, photo.w, photo.h, m.quad || null);
      const res = { lines: info.lines, weak: info.weak, img: { rgba: info.img.rgba.buffer, w: info.img.w, h: info.img.h } };
      self.postMessage({ id, ok: true, res }, [res.img.rgba]);
      return;
    }
    // the check (an older caller may still send the photo together with the request)
    const { refText, modelJson, sens, lang, spots, maxSide, styleProtos, quad } = m;
    const src = m.rgba ? { rgba: new Uint8ClampedArray(m.rgba), w: m.w, h: m.h } : photo;
    if (!src) throw new Error('no photo');
    setLang(lang);
    if (modelJson && modelJson !== modelKey) { model = deserializeModel(modelJson); modelKey = modelJson; }
    if (!modelJson) { model = null; modelKey = null; }
    const ref = parseReference(refText);
    const res = analyze(src.rgba, src.w, src.h, { ref, model, sens, maxSide: maxSide || 3200, styleProtos: styleProtos || null, spots: spots && spots.length ? spots : null, quad: quad || null });
    const out = { ...res, rgba: res.rgba.buffer };
    self.postMessage({ id, ok: true, res: out }, [out.rgba]);
  } catch (err) {
    self.postMessage({ id, ok: false, error: String(err && err.stack || err) });
  }
};
