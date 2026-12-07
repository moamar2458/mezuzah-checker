// Hebrew / English. Hebrew is the default. The choice is kept on this device; switching reloads the page.
let lang = 'he';
try { if (typeof document !== 'undefined') lang = localStorage.getItem('lang') === 'en' ? 'en' : 'he'; } catch { /* worker or no storage: Hebrew */ }

export const getLang = () => lang;
export const setLang = (l) => { lang = l === 'en' ? 'en' : 'he'; };
/** T('English', 'עברית') → the text in the current language. */
export const T = (en, he) => (lang === 'he' ? he : en);
export const locale = () => (lang === 'he' ? 'he-IL' : 'en-GB');
/** The date in the Hebrew calendar, e.g. "ט׳ בכסלו תשפ״ז" (empty where the browser cannot). */
let hebFmt = null;
function gematria(n) {
  const ones = ['', 'א', 'ב', 'ג', 'ד', 'ה', 'ו', 'ז', 'ח', 'ט'], tens = ['', 'י', 'כ', 'ל', 'מ', 'נ', 'ס', 'ע', 'פ', 'צ'], hund = ['', 'ק', 'ר', 'ש', 'ת', 'תק', 'תר', 'תש', 'תת', 'תתק'];
  let t = hund[Math.floor(n / 100)] + tens[Math.floor((n % 100) / 10)] + ones[n % 10];
  t = t.replace('יה', 'טו').replace('יו', 'טז');
  return t.length > 1 ? `${t.slice(0, -1)}״${t.slice(-1)}` : `${t}׳`;
}
export function hebDate(d) {
  try {
    if (!hebFmt) hebFmt = new Intl.DateTimeFormat('he-IL-u-ca-hebrew', { day: 'numeric', month: 'long', year: 'numeric' });
    // some browsers write the numbers in digits ("20 בכסלו 5787"): write them in Hebrew letters ("כ׳ בכסלו תשפ״ז")
    return hebFmt.format(new Date(d)).replace(/\d+/g, (m) => gematria(Number(m) % 1000));
  } catch { return ''; }
}
const withHeb = (t, d) => { const h = hebDate(d); return h ? `${t} (${h})` : t; };
/** The regular date, and next to it the Hebrew date. */
export const dateStr = (d) => withHeb(new Date(d).toLocaleDateString(locale()), d);
export const dateTimeStr = (d) => withHeb(new Date(d).toLocaleString(locale(), { dateStyle: 'short', timeStyle: 'short' }), d);
/** Only the regular date (for narrow places and files). */
export const plainDate = (d) => new Date(d).toLocaleDateString(locale());

/**
 * Translate the fixed texts of a page. `dict` maps the English text (trimmed) to Hebrew.
 * Elements with data-he get their whole inner HTML replaced (for sentences with bold words or links inside).
 * Also adds the language button (top left) and turns the page right-to-left.
 */
export function translatePage(dict, buttonParent = document.querySelector('header')) {
  document.documentElement.lang = lang;
  document.documentElement.dir = lang === 'he' ? 'rtl' : 'ltr';
  if (buttonParent) {
    const b = document.createElement('button');
    b.id = 'langBtn'; b.className = 'lang-btn'; b.type = 'button';
    b.textContent = lang === 'he' ? 'English' : 'עברית';
    b.setAttribute('aria-label', lang === 'he' ? 'Switch to English' : 'החלף לעברית');
    b.onclick = () => { try { localStorage.setItem('lang', lang === 'he' ? 'en' : 'he'); } catch { /* ignore */ } location.reload(); };
    buttonParent.appendChild(b);
  }
  if (lang !== 'he') return;
  for (const el of document.querySelectorAll('[data-he]')) el.innerHTML = el.dataset.he;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) nodes.push(walker.currentNode);
  for (const n of nodes) {
    const k = n.nodeValue.trim().replace(/\s+/g, ' ');
    if (k && dict[k]) n.nodeValue = n.nodeValue.replace(n.nodeValue.trim(), dict[k]);
  }
  for (const attr of ['placeholder', 'aria-label', 'title']) {
    for (const el of document.querySelectorAll(`[${attr}]`)) {
      const k = el.getAttribute(attr).trim();
      if (dict[k]) el.setAttribute(attr, dict[k]);
    }
  }
  if (dict[document.title]) document.title = dict[document.title];
}

// ---------- final letters: a lone ך ם ן ף ץ is written "ך סופית", so it is clear the app means the final letter ----------
const HEB = '\\u0591-\\u05BD\\u05BF-\\u05C7\\u05D0-\\u05EA\\u05F3\\u05F4';
// (a final letter right after a Hebrew letter and a quote mark ends an abbreviation, like נו"ן or האלפי"ן – not a lone letter)
const FINAL_RE = new RegExp(`(^|[^${HEB}])(?<![${HEB}]["'])([ךםןףץ])(?![${HEB}]|\\s*סופית)`, 'g');
/** "אמורה להיות ך" → "אמורה להיות ך סופית" (words that end in a final letter are left as they are). */
export const finals = (s) => (lang === 'he' && s && /[ךםןףץ]/.test(s) ? String(s).replace(FINAL_RE, '$1$2 סופית') : s);
/** Keep doing it for every text the page shows (also Qwen's answers and texts saved earlier). Not inside .no-finals. */
export function watchFinals(root = document.body) {
  if (lang !== 'he' || typeof MutationObserver === 'undefined') return;
  const skip = (n) => { const p = n.parentElement; return !p || p.closest('.no-finals, script, style, textarea'); };
  const fix = (n) => { if (n.nodeType === 3 && !skip(n)) { const v = finals(n.nodeValue); if (v !== n.nodeValue) n.nodeValue = v; } };
  const walk = (el) => { if (el.nodeType === 3) return fix(el); if (el.nodeType !== 1) return; const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); while (w.nextNode()) fix(w.currentNode); };
  walk(root);
  new MutationObserver((list) => { for (const m of list) { if (m.type === 'characterData') fix(m.target); else m.addedNodes.forEach(walk); } })
    .observe(root, { subtree: true, childList: true, characterData: true });
}
