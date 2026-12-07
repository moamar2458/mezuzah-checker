// Real learning from the sofer's own words, with a local AI (Qwen in Ollama on the PC).
//
// When the sofer explains why a place or a letter is kosher / not kosher / a mehudar problem (or why the ktav is
// another style), the words – with a picture of the letter – are sent to Qwen on this PC. Qwen turns them into
// one short clear rule. The rules are kept on this device and used in every later check: a place on a letter
// that a rule speaks about gets the rule written next to it, as a warning to look at.
//
// Nothing goes to the internet: Ollama runs on the PC (http://127.0.0.1:11434). On a phone, the app reaches
// Qwen through the PC program (when paired). If Qwen is not running, everything works as before and the
// explanations wait in a queue until Qwen is connected.
// The AI never decides kosher or not: the rules only point to places for the sofer to check.
import * as db from './db.js';
import { pcRequest, getSettings } from './sync.js';

export const AI_URL = 'http://127.0.0.1:11434';
export const AI_MODEL = 'qwen3.5:4b';
const ON_PC = typeof location !== 'undefined' && ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const DESKTOP = typeof matchMedia !== 'undefined' && matchMedia('(pointer: fine)').matches;

// ---------- one app for every computer: the Qwen size is chosen by how strong the computer is ----------
// Rules and the letter library do not depend on the size: they are plain words and letter pictures, shared by all.
export const QWEN_SIZES = [
  { tag: 'qwen3.5:2b', gb: 2.7, en: 'small', he: 'קטן' },
  { tag: 'qwen3.5:4b', gb: 3.4, en: 'medium', he: 'בינוני' },
  { tag: 'qwen3.5:9b', gb: 6.6, en: 'large', he: 'גדול' },
  { tag: 'qwen3.5:27b', gb: 17, en: 'very large', he: 'גדול מאוד' },
];
const GB = 1024 ** 3;
/** RAM and graphics card memory of the computer Qwen runs on (the PC helper, or the PC program for a phone). */
let hwCache = null;
export async function computerHw(fresh = false) {
  if (hwCache && !fresh) return hwCache;
  let hw = null;
  if (ON_PC || DESKTOP) {
    const t = timed(4000);
    try { const r = await fetch('http://127.0.0.1:17345/hw', { signal: t.signal }); if (r.ok) hw = { ...(await r.json()), from: 'helper' }; } catch { /* no helper */ } finally { t.done(); }
  }
  if (!hw) { try { const ss = await getSettings(); if (ss.code) hw = { ...(await (await pcRequest('/api/hw', { timeout: 6000 })).json()), from: 'pc' }; } catch { /* PC not reachable */ } }
  if (!hw && (ON_PC || DESKTOP) && typeof navigator !== 'undefined') hw = { ram: (navigator.deviceMemory || 4) * GB, gpus: [], from: 'browser' }; // the browser only knows roughly
  if (hw) { hw.vram = Math.max(0, ...(hw.gpus || []).map((g) => g.vram || 0)); hwCache = hw; await db.set('computerHw', hw); }
  return hw || (await db.get('computerHw')) || null;
}
/** Which size fits: in the graphics card when there is one with enough memory, else in the RAM (slower). */
export function sizeFor(hw) {
  if (!hw) return QWEN_SIZES[1];
  const vram = (hw.vram || 0) / GB, ram = (hw.ram || 0) / GB;
  if (vram >= 20) return QWEN_SIZES[3];
  if (vram >= 9 || (!vram && ram >= 48)) return QWEN_SIZES[2];
  if (vram >= 4 || ram >= 12) return QWEN_SIZES[1];
  return QWEN_SIZES[0];
}
export async function aiSettings() {
  const own = (await db.get('aiSettings')) || {};
  return { url: AI_URL, ...own, model: own.manualModel || (status && status.model) || own.autoModel || AI_MODEL };
}
/** Download a Qwen size into Ollama on this computer (only directly on the PC). onPart(done 0..1). */
export async function pullModel(tag, onPart) {
  if ((await reach()) !== 'direct') throw new Error('only on the PC');
  const r = await fetch(AI_URL + '/api/pull', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ model: tag, stream: true }) });
  if (!r.ok || !r.body) throw new Error(`Ollama ${r.status}`);
  const rd = r.body.getReader(), dec = new TextDecoder(); let buf = '';
  for (;;) {
    const { value, done } = await rd.read(); if (done) break;
    buf += dec.decode(value, { stream: true });
    let k; while ((k = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, k); buf = buf.slice(k + 1); try { const j = JSON.parse(line); if (j.error) throw new Error(j.error); if (j.total && onPart) onPart(j.completed / j.total); } catch (e) { if (e.message && !e.message.startsWith('Unexpected')) throw e; } }
  }
  status = null;
}
export async function saveAiSettings(s) { await db.set('aiSettings', { ...(await db.get('aiSettings') || {}), ...s }); status = null; }

const timed = (ms) => { const c = new AbortController(); const t = setTimeout(() => c.abort(), ms); return { signal: c.signal, done: () => clearTimeout(t) }; };

/**
 * Read an answer that arrives piece by piece (one JSON line per piece): onText gets the text so far, again and again.
 * Returns the whole answer, in the shape of an answer that came at once.
 */
async function readPieces(res, onText) {
  const rd = res.body.getReader(), dec = new TextDecoder();
  let buf = '', text = '', last = null;
  for (;;) {
    const { value, done } = await rd.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    let k;
    while ((k = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, k).trim(); buf = buf.slice(k + 1);
      if (!line) continue;
      let j; try { j = JSON.parse(line); } catch { continue; }
      if (j.error) throw new Error(j.error);
      if (j.message && j.message.content) { text += j.message.content; try { onText(text); } catch { /* the screen moved on */ } }
      last = j;
    }
  }
  return { ...(last || {}), message: { role: 'assistant', content: text } };
}

/** Talk to Ollama: directly (on the PC) or through the PC program (phone). onText: show the answer while it is written. */
async function ollama(path, body, ms, onText = null) {
  const s = await aiSettings();
  const route = await reach();
  const live = !!(onText && body && body.stream);
  if (route === 'direct') {
    const t = timed(ms);
    try {
      const r = await fetch(s.url.replace(/\/+$/, '') + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), signal: t.signal } : { signal: t.signal });
      if (!r.ok) throw new Error(`Ollama ${r.status}`);
      return live && r.body ? await readPieces(r, onText) : await r.json();
    } finally { t.done(); }
  }
  if (route === 'pc') {
    const r = await pcRequest('/api/ai' + path, body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), timeout: ms } : { timeout: ms });
    return live && r.body ? readPieces(r, onText) : r.json();
  }
  throw new Error('not connected');
}

/**
 * Get Qwen ready before it is needed: loading it into memory takes about half a minute on a PC without a graphics
 * card, so it is started when a check begins – the first answer after the check then comes that much sooner.
 * (Nothing is asked; when Qwen is not connected, nothing happens.)
 */
let warmAt = 0;
export async function aiWarm() {
  if (Date.now() - warmAt < 5 * 60000 || busy || line.length) return;
  warmAt = Date.now();
  try {
    if ((await aiStatus()).state !== 'ok') return;
    const s = await aiSettings();
    await ollama('/api/chat', { model: s.model, messages: [], stream: false, keep_alive: '10m', options: { num_ctx: NUM_CTX } }, 120000);
  } catch { warmAt = 0; }
}

// ---------- one question at a time ----------
// Ollama answers one question at a time (and slowly on a PC without a graphics card), so all questions wait in one line.
// Questions the sofer is waiting for (help, a question about a place) go before work in the background.
const NUM_CTX = 4096; // always the same (Ollama's usual size), so the model is not loaded again and fits a PC with little memory
const line = [];
let busy = false;
export const aiBusy = () => busy || line.length > 0;
function pump() {
  if (busy || !line.length) return;
  const i = line.findIndex((j) => j.now); const job = line.splice(i >= 0 ? i : 0, 1)[0];
  busy = true;
  job.run().then(job.resolve, job.reject).finally(() => { busy = false; pump(); });
}
/**
 * Ask Qwen. text: the question (Hebrew); images: base64 pictures; schema: JSON answer shape (or null for text);
 * now: true when the sofer is waiting for the answer. Returns the parsed JSON, or the text.
 */
export function ask({ text, images = [], schema = null, max = 200, now = false, timeout = 900000, system = '', onText = null }) {
  return new Promise((resolve, reject) => {
    line.push({ now, resolve, reject, run: async () => {
      await aiStatus();
      const s = await aiSettings();
      const msgs = [];
      const FIN = 'כשאתה מזכיר אות סופית (ך ם ן ף ץ) בפני עצמה, כתוב אחריה "סופית", למשל "ך סופית".';
      msgs.push({ role: 'system', content: system ? `${system}\n${FIN}` : FIN });
      msgs.push({ role: 'user', content: text, ...(images.filter(Boolean).length ? { images: images.filter(Boolean) } : {}) });
      // a plain-text answer the sofer is waiting for is shown while it is written (onText); answers in a fixed shape come at once
      const live = !!onText && !schema;
      const body = { model: s.model, stream: live, think: false, keep_alive: '10m', options: { temperature: 0.2, num_predict: max, num_ctx: NUM_CTX }, messages: msgs, ...(schema ? { format: schema } : {}) };
      warmAt = Date.now();
      const r = await ollama('/api/chat', body, timeout, live ? (t) => onText(t.trim()) : null);
      const txt = ((r && r.message && r.message.content) || '').trim();
      if (!schema) return txt;
      try { return JSON.parse(txt); } catch { return JSON.parse((txt.match(/\{[\s\S]*\}/) || ['{}'])[0]); }
    } });
    pump();
  });
}

let status = null; // { at, state: 'ok'|'nomodel'|'off', route, models, why }
let route = null;
async function tryDirect(url) {
  const t = timed(3000);
  try { const r = await fetch(url.replace(/\/+$/, '') + '/api/tags', { signal: t.signal }); if (!r.ok) return { err: r.status === 403 ? 'origin' : `http ${r.status}` }; return await r.json(); }
  catch { return null; } finally { t.done(); }
}
/** How Qwen can be reached from here: 'direct', 'pc' or null. */
async function reach() {
  if (route && status && Date.now() - status.at < 60000) return route;
  await aiStatus(true);
  return route;
}

/** Is Qwen connected? { state: 'ok' | 'nomodel' | 'off', why, model } */
export async function aiStatus(force = false) {
  if (!force && status && Date.now() - status.at < 30000) return status;
  const s = await aiSettings();
  let tags = null, why = '';
  route = null;
  if (ON_PC || DESKTOP) {
    const r = await tryDirect(s.url);
    if (r && !r.err) { tags = r; route = 'direct'; } else if (r && r.err === 'origin') why = 'origin';
  }
  if (!tags) {
    const ss = await getSettings();
    if (ss.code && ss.role !== 'helper') {
      try { const r = await (await pcRequest('/api/ai/api/tags', { timeout: 5000 })).json(); if (r && r.models) { tags = r; route = 'pc'; } } catch { /* PC not reachable */ }
    }
  }
  const models = tags ? (tags.models || []).map((m) => m.name) : [];
  const have = (t) => models.some((m) => m === t || m === `${t}:latest`);
  // the size that fits this computer; if it is not downloaded yet, the biggest Qwen that is (not bigger than what fits)
  const own = (await db.get('aiSettings')) || {};
  const hw = tags ? await computerHw() : null;
  const want = own.manualModel ? { tag: own.manualModel } : sizeFor(hw);
  let model = want.tag;
  if (tags && !have(model) && !own.manualModel) {
    const i = QWEN_SIZES.findIndex((q) => q.tag === want.tag);
    const got = QWEN_SIZES.slice(0, i + 1).reverse().find((q) => have(q.tag)) || QWEN_SIZES.find((q) => have(q.tag));
    if (got) model = got.tag;
  }
  if (tags && own.autoModel !== model) await db.set('aiSettings', { ...own, autoModel: model });
  status = { at: Date.now(), state: !tags ? 'off' : have(model) ? 'ok' : 'nomodel', route, models, why, model, want: want.tag, hw };
  return status;
}

// ---------- rules ----------
export async function getRules() { return (await db.get('aiRules')) || []; }
async function setRules(r) { await db.set('aiRules', r.slice(-500)); }
export async function deleteRule(id) { await setRules((await getRules()).filter((r) => r.id !== id)); }
/** The sofer fixed a rule by hand (its words, its answer, its letters). */
export async function updateRule(id, patch) {
  const rules = await getRules(); const r = rules.find((x) => x.id === id); if (!r) return null;
  Object.assign(r, patch, { edited: Date.now() }); await setRules(rules); return r;
}
/** Undo of an explanation: it is not learned any more (taken off the waiting line, and its rule deleted). */
export async function forgetKey(key) {
  if (!key) return;
  await db.set('aiQueue', ((await db.get('aiQueue')) || []).filter((x) => x.key !== key));
  await setRules((await getRules()).filter((r) => r.key !== key));
}
/** Put rules back (restore from a backup): the ones with the same id are replaced. */
export async function mergeRules(list) {
  const by = new Map((await getRules()).map((r) => [r.id, r]));
  for (const r of list || []) if (r && r.id && r.rule) by.set(r.id, r);
  await setRules([...by.values()].sort((a, b) => (a.date || 0) - (b.date || 0)));
}
export async function pendingCount() { return ((await db.get('aiQueue')) || []).length; }

const KINDS = ['missing', 'extra', 'touch', 'bridge', 'broken', 'pieces', 'hole', 'thin', 'closed', 'leg', 'wrong', 'shape', 'space', 'style', 'retouch', 'taught'];
const SCHEMA = {
  type: 'object',
  properties: {
    rule: { type: 'string' },
    letters: { type: 'array', items: { type: 'string' } },
    kinds: { type: 'array', items: { type: 'string', enum: KINDS } },
    verdict: { type: 'string', enum: ['pasul', 'kosher', 'mehudar', 'style'] },
    lookAt: { type: 'string' },
  },
  required: ['rule', 'letters', 'kinds', 'verdict', 'lookAt'],
};
const VERDICT_HE = { pasul: 'פסול', kosher: 'כשר', mehudar: 'בעיית הידור' };
const KIND_HE = { missing: 'אות חסרה', extra: 'סימן עודף', touch: 'אותיות נוגעות', bridge: 'נגיעה בשורה הבאה', broken: 'אות שבורה', pieces: 'סדק', hole: 'סדק או חסר דיו', thin: 'דיו דק', closed: 'אות סגורה', leg: 'רגל נוגעת בגג', wrong: 'אות שגויה', shape: 'צורה לא רגילה', space: 'רווח', style: 'צורת הכתב', retouch: 'אות מתוקנת', taught: 'דומה לסימון קודם' };

// Hebrew abbreviations (ה"א, סת"ם) use a quote mark, which cuts the AI's JSON answer short:
// use the Hebrew signs ״ and ׳ instead.
const heQuotes = (t) => String(t || '').replace(/([\u05d0-\u05ea])["\u201c\u201d]([\u05d0-\u05ea])/g, '$1״$2').replace(/([\u05d0-\u05ea])'/g, '$1׳').replace(/"/g, '״');
function prompt(raw) {
  const item = { ...raw, why: heQuotes(raw.why), note: heQuotes(raw.note), fromName: heQuotes(raw.fromName), toName: heQuotes(raw.toName) };
  const head = 'אתה עוזר לסופר סת״ם שבודק מזוזות. הסופר הסביר במילים שלו החלטה שלו. ' +
    'הפוך את ההסבר לכלל אחד שלם, קצר וברור בעברית פשוטה (משפט מלא אחד, 6 עד 25 מילים), שאפשר להשתמש בו כדי להזהיר בבדיקות הבאות. ' +
    'אל תמציא הלכות ואל תוסיף דברים שהסופר לא אמר. אם ההסבר לא ברור, כתוב את הכלל הכי קרוב למילים שלו. ' +
    'בקיצורים כתוב ״ ו־׳ (למשל ה״א) ולעולם לא את התו ".\n';
  if (item.kind === 'conflict') {
    return head + `היו לסופר שני כללים שסותרים זה את זה:\nכלל א: «${heQuotes(item.ruleA)}»\nכלל ב: «${heQuotes(item.ruleB)}»\n` +
      `הסופר הסביר מה נכון: «${item.why}»\nכתוב כלל אחד חדש שמחליף את שניהם, לפי ההסבר של הסופר. verdict = התשובה הנכונה לפי הסופר (pasul / kosher / mehudar). ` +
      `letters = האותיות שהכלל חל עליהן. kinds = מתוך: ${KINDS.map((k) => `${k} = ${KIND_HE[k]}`).join('; ')}. lookAt = על מה להסתכל, במשפט קצר.`;
  }
  if (item.kind === 'style') {
    return head + `האפליקציה חשבה שהכתב הוא «${item.fromName}», והסופר תיקן ל«${item.toName}».\nהנימוק של הסופר: «${item.why}»\n` +
      (item.image ? `מצורפת תמונה: דוגמאות מהמזוזה הזאת${item.shown && item.shown.length ? ` של האותיות ${item.shown.join(', ')}` : ' של כמה אותיות'} – הסתכל בהן כדי להבין על מה הסופר מדבר.\n` : '') +
      'כתוב כלל שמסביר איך מזהים את הכתב שהסופר בחר (באיזו אות ומה בצורה שלה), בלי לכתוב את שם של אף כתב (השם נוסף לבד). verdict = "style". letters = האותיות שהסופר הזכיר (אות עברית אחת בכל פריט). kinds = ["style"]. lookAt = על מה להסתכל, במשפט קצר.';
  }
  return head + `המקום: האות ${item.letter || '?'} (לפי האפליקציה)` + (item.issueKind ? `, סוג החשד: ${KIND_HE[item.issueKind] || item.issueKind}` : '') +
    (item.note ? `, האפליקציה כתבה: «${item.note}»` : '') + '.\n' +
    // the halacha from the סת"ם library that the sofer was asked about (his answer confirms or corrects how it applies here)
    (item.halacha ? `האפליקציה שאלה את הסופר: «${heQuotes(item.asked || '')}», לפי ההלכה: «${heQuotes(item.halacha.text)}» (${heQuotes(item.halacha.title)}, ${heQuotes(String(item.halacha.label || '').replace(/ · /g, ', '))}).\n` : '') +
    `הסופר ענה: ${VERDICT_HE[item.verdict] || item.verdict}.\nההסבר של הסופר: «${item.why}»\n` +
    (item.image ? 'מצורפת תמונה של האות (המקום החשוד באמצע).\n' : '') +
    'verdict = התשובה של הסופר. letters = האותיות שהכלל חל עליהן (אות עברית אחת בכל פריט; אם הכלל על כל האותיות – רשימה ריקה). ' +
    `kinds = סוגי החשד שהכלל מדבר עליהם (אחד או יותר), מתוך הרשימה: ${KINDS.map((k) => `${k} = ${KIND_HE[k]}`).join('; ')}. lookAt = על מה להסתכל, במשפט קצר.`;
}

/** Ask Qwen to turn one explanation into a rule. Slow is fine. */
async function makeRule(item) {
  let j;
  try { j = await ask({ text: prompt(item), images: [item.image], schema: SCHEMA, max: 220 }); }
  catch (e) { if (!item.image) throw e; j = await ask({ text: prompt(item), schema: SCHEMA, max: 220 }); }
  if (!j.rule || String(j.rule).trim().length < 8) throw new Error('no clear rule');
  const heb = (x) => [...String(x || '')].filter((c) => c >= 'א' && c <= 'ת')[0];
  let letters = [...new Set((j.letters || []).map(heb).filter(Boolean))];
  if (item.letter && !letters.length && item.kind !== 'style') letters = [item.letter];
  return {
    id: `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`, date: Date.now(),
    rule: (item.kind === 'style' ? `${heQuotes(item.toName)}: ` : '') + String(j.rule).slice(0, 300), lookAt: String(j.lookAt || '').slice(0, 200),
    // the sofer's own answer (kosher / not kosher / mehudar) decides – Qwen once called a "the shape is fine" answer "style"
    letters, kinds: (j.kinds || []).filter((k) => KINDS.includes(k)), verdict: (item.kind !== 'style' && item.kind !== 'conflict' && item.verdict) || j.verdict || item.verdict || 'style',
    from: { kind: item.kind, why: item.why, letter: item.letter || null, verdict: item.verdict || null, scanUid: item.scanUid || null, style: item.to || null },
    img: item.image || null, // the picture the rule came from (shown when two rules disagree)
    src: item.halacha ? { text: item.halacha.text, title: item.halacha.title, label: item.halacha.label } : null, // the halacha the sofer was asked about
  };
}

let working = null;
/** Add an explanation to the queue and work on the queue (in the background). */
export async function learnFromWords(item, onDone) {
  if (!item || !item.why || !item.why.trim()) return;
  const q = (await db.get('aiQueue')) || [];
  // a new answer on the same place replaces the waiting one
  const key = item.key || `${item.kind}:${item.scanUid}:${item.place ?? ''}`;
  const next = q.filter((x) => x.key !== key); next.push({ ...item, key, added: Date.now() });
  await db.set('aiQueue', next.slice(-200));
  return workQueue(onDone);
}
/** Turn every waiting explanation into a rule (when Qwen is connected). */
export function workQueue(onDone) {
  if (!working) working = (async () => {
    let made = 0;
    try {
      if ((await aiStatus(true)).state !== 'ok') return 0;
      for (;;) {
        const q = (await db.get('aiQueue')) || [];
        if (!q.length) break;
        const item = q[0];
        let rule = null;
        try { rule = await makeRule(item); } catch (e) { item.tries = (item.tries || 0) + 1; if (item.tries < 3 && (await aiStatus(true)).state === 'ok') { await db.set('aiQueue', [...q.slice(1), item]); continue; } if (item.tries < 3) break; }
        const rest = ((await db.get('aiQueue')) || []).filter((x) => x.key !== item.key);
        await db.set('aiQueue', rest);
        if (rule) {
          const gone = new Set(item.replaces || []); // a rule written to settle two rules that disagreed replaces them
          const rules = (await getRules()).filter((r) => !(r.from && item.key && r.key === item.key) && !gone.has(r.id));
          rules.push({ ...rule, key: item.key }); await setRules(rules); made++;
          if (onDone) try { onDone(rule); } catch { /* ignore */ }
        }
      }
    } finally { working = null; }
    return made;
  })();
  return working;
}

/**
 * The rules that speak about a place: the same letter (or every letter) and the same kind of problem (or any).
 * Rules from "kosher" answers say the place may be fine; the others are warnings.
 */
export function rulesFor(rules, is) {
  const L = is.label || null;
  const fit = (rules || []).filter((r) => r.verdict !== 'style'
    && (!r.letters.length || (L && r.letters.includes(L)))
    && (!r.kinds.length || r.kinds.includes(is.kind) || (is.kind === 'taught' && r.from && r.from.kind === 'spot'))
    && (r.letters.length || r.kinds.length));
  // the closest rules first: about this very letter and this very kind of problem, then the newest
  const score = (r) => (L && r.letters.includes(L) ? 2 : 0) + (r.kinds.includes(is.kind) ? 2 : 0) + (r.edited ? 0.5 : 0);
  return fit.map((r, i) => ({ r, i })).sort((a, b) => score(b.r) - score(a.r) || (b.r.date || 0) - (a.r.date || 0) || a.i - b.i).slice(0, 3).map((x) => x.r);
}
/** Rules about telling a ktav style. */
export const styleRules = (rules, style) => (rules || []).filter((r) => r.verdict === 'style' && (!style || (r.from && r.from.style === style)));

/** A letter view (Uint8Array grey, square) as a small JPEG (base64, no prefix) for Qwen. */
export function viewPng(view) {
  if (!view || typeof document === 'undefined') return null;
  const n = Math.round(Math.sqrt(view.length)), S = 224;
  const c = document.createElement('canvas'); c.width = n; c.height = n;
  const x = c.getContext('2d'); const id = x.createImageData(n, n);
  for (let i = 0; i < n * n; i++) { id.data[i * 4] = id.data[i * 4 + 1] = id.data[i * 4 + 2] = view[i]; id.data[i * 4 + 3] = 255; }
  x.putImageData(id, 0, 0);
  const big = document.createElement('canvas'); big.width = big.height = S;
  const bx = big.getContext('2d'); bx.imageSmoothingEnabled = true; bx.drawImage(c, 0, 0, S, S);
  return big.toDataURL('image/jpeg', 0.85).split(',')[1];
}
