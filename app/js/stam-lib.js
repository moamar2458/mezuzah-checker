// The סת"ם library (a separate app on the PC: ~/sofer-library, http://127.0.0.1:8770) knows the halachot of every
// letter, word for word from the books (קסת הסופר, משנת סופרים, לשכת הסופר, ביאור הלכה, שולחן ערוך).
// When the checker marks a place on a letter, it asks the library for that letter's rules that fit the kind of mark,
// and Qwen asks the sofer about the place with the halacha, its book and siman.
//
// On the PC the library is asked directly; on a phone, through the PC program (/api/stam/letter, when paired).
// The answers are kept on this device, so a letter asked once works without the library too.
// If the library is not running, nothing changes: Qwen explains the place as before.
import * as db from './db.js';
import { pcRequest, getSettings } from './sync.js';

export const STAM_URL = 'http://127.0.0.1:8770';
const ON_PC = typeof location !== 'undefined' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const DESKTOP = typeof matchMedia !== 'undefined' && matchMedia('(pointer: fine)').matches;

const mem = new Map();
let offUntil = 0; // the library did not answer: do not ask again for a minute (each mark would wait for it)

async function fromLibrary(letter, issue) {
  const q = `?k=${encodeURIComponent(letter)}&issue=${encodeURIComponent(issue || '')}`;
  if (ON_PC || DESKTOP) {
    const c = new AbortController(); const t = setTimeout(() => c.abort(), 3000);
    try { const r = await fetch(`${STAM_URL}/api/letter${q}`, { signal: c.signal }); if (r.ok) return await r.json(); } catch { /* not on this computer */ } finally { clearTimeout(t); }
  }
  const s = await getSettings();
  if (s.code && s.role !== 'helper') { try { return await (await pcRequest(`/api/stam/letter${q}`, { timeout: 5000 })).json(); } catch { /* PC or library off */ } }
  return null;
}

/**
 * The halachot of this letter for this kind of mark: { letter, name, like: [letters], rules: [{ text, title, label, kind }] },
 * or null when the library cannot be reached and was never asked about it.
 */
export async function letterRules(letter, issue) {
  if (!letter) return null;
  const key = `${letter}|${issue || ''}`;
  if (mem.has(key)) return mem.get(key);
  let r = null;
  if (Date.now() > offUntil) {
    r = await fromLibrary(letter, issue);
    if (r && Array.isArray(r.rules)) { const all = (await db.get('stamRules')) || {}; all[key] = { ...r, at: Date.now() }; await db.set('stamRules', all); }
    else { r = null; offUntil = Date.now() + 60000; }
  }
  if (!r) r = ((await db.get('stamRules')) || {})[key] || null;
  if (r) mem.set(key, r);
  return r;
}

/** Can the library be reached now (directly on the PC, or through the PC program)? */
export async function stamOnline() {
  if (Date.now() < offUntil) return false;
  if (ON_PC || DESKTOP) {
    const c = new AbortController(); const t = setTimeout(() => c.abort(), 3000);
    try { if ((await fetch(`${STAM_URL}/api/status`, { signal: c.signal, cache: 'no-store' })).ok) return true; } catch { /* not on this computer */ } finally { clearTimeout(t); }
  }
  const s = await getSettings();
  if (s.code && s.role !== 'helper') { try { return !!(await (await pcRequest('/api/stam/letter?k=%D7%90', { timeout: 5000 })).json()).letter; } catch { /* PC or library off */ } }
  return false;
}

/** "קסת הסופר, סימן ה' סעיף ב'" */
export const sourceText = (h) => (h ? `${h.title}, ${String(h.label || '').replace(/ · /g, ', ')}` : '');
