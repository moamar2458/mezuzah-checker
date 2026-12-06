// The scanner helper: a small program on this PC (install/scan-helper.py, started with the computer by the installer)
// that talks to the scanner with SANE – a web page cannot reach a scanner by itself. The app talks to it the same way
// it talks to Ollama: http://127.0.0.1 on this same computer. When it is not there, the PC program (paired) is used.
import { T } from './i18n.js';

export const SCAN_URL = 'http://127.0.0.1:17345';
let last = null; // { at, ok, sane }

const timed = (ms) => { const c = new AbortController(); const t = setTimeout(() => c.abort(), ms); return { signal: c.signal, done: () => clearTimeout(t) }; };

/** Is the helper running on this computer? { ok, sane } (remembered for 15 seconds). */
export async function scanHelperStatus(fresh = false) {
  if (!fresh && last && Date.now() - last.at < 15000) return last;
  const t = timed(2500);
  try {
    const r = await fetch(SCAN_URL + '/status', { signal: t.signal, cache: 'no-store' });
    const j = await r.json();
    last = { at: Date.now(), ok: !!(j && j.ok && j.app === 'mezuzah-scan-helper'), sane: !!(j && j.sane), voice: !!(j && j.voice), region: !!(j && j.region) };
  } catch { last = { at: Date.now(), ok: false, sane: false, voice: false }; }
  finally { t.done(); }
  return last;
}

/** A request to the helper (same shape as pcRequest: throws with a readable message, returns the Response). */
export async function helperRequest(path, opts = {}) {
  const t = timed(opts.timeout || 300000);
  try {
    const res = await fetch(SCAN_URL + path, { ...opts, signal: t.signal, cache: 'no-store' });
    if (!res.ok) {
      let msg = `${T('The scanner helper answered', 'עוזר הסורק ענה')} ${res.status}`;
      try { const j = await res.json(); if (j.error) msg = j.error; } catch { /* not json */ }
      throw new Error(msg);
    }
    return res;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(T('The scanner did not answer in time', 'הסורק לא ענה בזמן'));
    if (e instanceof TypeError) { last = null; throw new Error(T('The scanner helper is not running on this computer', 'עוזר הסורק לא פועל במחשב הזה')); }
    throw e;
  } finally { t.done(); }
}

/** Hebrew speech from the helper (the Piper "noa" voice) as a playable sound, or null when it is not there. */
export async function helperSpeech(text, rate = 1) {
  const st = await scanHelperStatus();
  if (!st.ok || !st.voice) return null;
  try {
    const r = await helperRequest('/speak', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, rate }), timeout: 60000 });
    return await r.blob();
  } catch { return null; }
}
