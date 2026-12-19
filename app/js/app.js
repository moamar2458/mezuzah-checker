// Main screen logic of the phone app.
import * as db from './db.js';
import './panzoom.js';
import { toTrash, trashList, forget as trashForget, emptyTrash, purgeTrash, trashDays, setTrashDays } from './trash.js';
import { Camera } from './camera.js';
import { MEZUZAH_TEXT, referenceStats, LETTERS, LETTER_NAMES } from './reference.js';
import { scanHelperStatus, helperRequest, helperSpeech } from './scanhelper.js';
import { splitBadCuts, addBadCut, removeBadCut, badCutCount, clearBadCuts } from './badcuts.js';
import { addScanLetters, resolveReview, exportLibrary, saveSpot, getSpots, allSpotRecords } from './library.js';
import { prepareMemory } from './spots.js';
import { deserializeModel } from './nn.js';
import { modelTrusted, MIN_REAL } from './pipeline.js';
import { sortIssues, paintIssues, paintBoxes, markColor } from './report.js';
import { getSettings, saveSettings, queueScan, queueSamples, queueRecords, syncNow, newUid } from './sync.js';
import * as C from './customers.js';
import { compareScans } from './compare.js';
import { printedCheck } from './fraud.js';
import { VERDICTS, certificateHTML, CERT_CSS, printCertificate, checkSummaryText } from './certificate.js';
import { queueResult, queueMarks, pcRequest } from './sync.js';
import { parseReference } from './reference.js';
import { b64ToU8, u8ToB64 } from './library.js';
import { T, dateStr, dateTimeStr, translatePage, getLang, watchFinals } from './i18n.js';
import { HE_APP } from './lang-he.js';
import { STYLES, buildPrototypes, addToSums, styleName } from './styles.js';
import { FONT_SHAPES } from './fontshapes.js';
import { suggestLevel, LEVELS } from './level.js';
import { queueScanUpdate } from './sync.js';
import { openImageFile, FileProblem } from './fileread.js';
import { homography, findKlaf, textBlock, scanKlafRect } from './klaf.js';
import { readPixels, pixelMode, pixelHelp } from './pixels.js';
import { aiStatus, learnFromWords as aiLearn, workQueue, getRules, deleteRule, pendingCount, rulesFor, styleRules, viewPng, aiWarm } from './ai-local.js';
import { checkShape, joinCheck } from './ai-features.js';
import { stitchParts, joinImage } from './stitch.js';
import { explainSpot, askSpot, guessLetter, customerSummary, reminderText, findConflicts, whichCustomer, helpAnswer } from './ai-features.js';
import { letterRules, sourceText, stamOnline } from './stam-lib.js';
import { KIND_WORDS } from './level.js';
import { guessQuad, partImage } from './frame.js';
import { findLightSpots } from './lightcheck.js';
import { letterInfo, shapeAlike, usualLetterH } from './spotfix.js';
import { warpQuad } from './klaf.js';
import { similarity } from './fraud.js';
import { partProblem, fixLooksGood, whatChanged, sameHand, teachStudent } from './ai-features.js';
import { updateRule, forgetKey, mergeRules, QWEN_SIZES, computerHw, pullModel } from './ai-local.js';
import { plainDate, hebDate } from './i18n.js';
translatePage(HE_APP);
watchFinals();


const $ = (id) => document.getElementById(id);
const ANALYSIS_MAX = 3200; // longest side of the klaf picture used for checking
// The photo goes to the check as it is, pixel for pixel (the check itself cuts the klaf out and brings it to its
// working size – once, the same way in every browser). Only a picture bigger than this is made smaller first.
const INPUT_PIXELS = typeof navigator !== 'undefined' && (/iPhone|iPad|iPod|Android/.test(navigator.userAgent) || (navigator.deviceMemory && navigator.deviceMemory <= 4)) ? 16e6 : 26e6;
const TITLES = {
  home: T('Mezuzah Checker', 'בודק מזוזות'), camera: T('Take a photo', 'צילום'), busy: T('Checking…', 'בודק…'), report: T('Places to check', 'מקומות לבדיקה'),
  learned: T('Learned', 'נלמד'), retake: T('Take the photo again', 'צלם שוב'), review: T('Review unsure letters', 'אותיות לבדיקה'), library: T('Library & AI', 'ספרייה ובינה'), reference: T('Reference text', 'נוסח המזוזה'), history: T('History', 'היסטוריה'),
  who: T('Who is this check for?', 'עבור מי הבדיקה?'), customers: T('Customers & reminders', 'לקוחות ותזכורות'), customer: T('Customer', 'לקוח'), compare: T('Before / after', 'לפני / אחרי'), cert: T('Result & certificate', 'תוצאה ותעודה'),
  frame: T('Check the frame', 'בדיקת המסגרת'), spotfix: T('Spot check after a fix', 'בדיקת מזוזה נקודתית'), light: T('Light-through check', 'בדיקה מול האור'),
  kind: T('Which check?', 'איזו בדיקה?'), trash: T('Recycle bin', 'פח אשפה'),
  rules: T('Rules Qwen learned', 'הכללים ש־Qwen למד'), settings: T('More', 'עוד'), parts: T('Photograph in parts', 'צילום בחלקים'), student: T('Student learning', 'לימוד לתלמיד'), stats: T('Statistics', 'סטטיסטיקה'), jobs: T('Jobs', 'עבודות'),
};

let state = { mode: 'check', refText: MEZUZAH_TEXT, refConfirmed: false, modelJson: null, sens: 0.15, target: null };
let camera = null;
// opened on the PC itself (the PC program serves the app at http://localhost:8080/)
const ON_PC = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const DESKTOP = typeof matchMedia !== 'undefined' && matchMedia('(pointer: fine)').matches;
const stack = [];

// ---------- navigation ----------
// "Back" always goes exactly one page back: the ‹ button of the app, the back button of the browser or the phone,
// and the back swipe of the iPhone all do the same thing. An open box (big zoom, question box…) is closed first.
const NO_RETURN = new Set(['busy', 'frame', 'retake', 'learned']); // pages nobody goes back to
// pages that can be opened again after the browser reloads the app (coming back from the trainer or the PC page)
const RESTORE = new Set(['who', 'kind', 'customers', 'review', 'library', 'reference', 'history', 'settings', 'rules', 'stats', 'jobs', 'trash', 'student', 'light', 'spotfix']);
let lastReal = 'home';
let frameLeave = null; // set while the frame page waits for the sofer: called when he leaves it with "back"
const curScreen = () => { const c = document.querySelector('.screen:not([hidden])'); return c ? c.id : ''; };
const ENTER = () => ({ home: refreshHome, review: openReview, library: openLibrary, reference: openReference, history: openHistory, customers: openCustomers, who: openWho, kind: openKind, trash: openTrash, rules: openRules, student: openStudent, stats: openStats, jobs: openJobs, spotfix: openSpotFix, light: openLight, settings: () => { refreshHome(); openLibrary(); showQwenSize(); } });
function show(id, push = true) {
  const cur = curScreen();
  if (cur === 'camera' && id !== 'camera') stopCamera();
  if (cur === 'frame' && id !== 'frame' && id !== 'busy' && frameLeave) { const f = frameLeave; frameLeave = null; f(); }
  if (id === 'home') stack.length = 0;
  else if (id !== 'busy') {
    const from = NO_RETURN.has(cur) ? lastReal : cur;
    const at = stack.lastIndexOf(id);
    if (at >= 0) stack.length = at; // a page that is already behind us: we are going back to it
    else if ((push || NO_RETURN.has(cur)) && from && from !== id && stack[stack.length - 1] !== from) stack.push(from);
  }
  if (!NO_RETURN.has(id)) lastReal = id;
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  if ($('pageBar') && !['report', 'learned', 'retake', 'cert', 'compare'].includes(id)) $('pageBar').hidden = true;
  if ($('spotBox') && !$('spotBox').hidden) closeSpot();
  if (id !== 'report') voiceStop();
  $('title').textContent = TITLES[id] || '';
  document.body.dataset.screen = id;
  syncTabs(id);
  if (id === 'settings') openGrp(setGrp, false);
  $('backBtn').hidden = id === 'home';
  window.scrollTo(0, 0);
  const enter = ENTER()[id];
  if (enter) enter();
  saveNav(); syncGuard();
  if (id === 'home' && versionWaiting && !openBox()) loadNewVersion();
}
function saveNav() { try { sessionStorage.setItem('mzNav', JSON.stringify({ id: curScreen(), stack })); } catch { /* private mode */ } }
/** The box that is open on top of the page (the last one opened), if any. */
const BOX_CLOSE = { spotBox: 'spotClose', klafBox: 'klafClose', zoomBox: 'zoomClose', scanBox: 'scanClose', askBox: 'askClose', whyBox: 'whyClose' };
const openBox = () => Object.keys(BOX_CLOSE).map((b) => $(b)).filter((b) => b && !b.hidden).pop() || null;
/** One step back: close the open box, or else go to the page before this one. */
function goBack() {
  const box = openBox();
  if (box) { $(BOX_CLOSE[box.id]).click(); if (!box.hidden) box.hidden = true; syncGuard(); return; }
  if (curScreen() === 'home') return;
  if (curScreen() === 'settings' && setGrp) { openGrp(null); return; }
  if (curScreen() === 'retake' && lastInput) { backToFrame(); return; } // the same picture with its frame again
  show(stack.pop() || 'home', false);
}
// ---------- the bottom buttons row (בדיקה · עבודות · לקוחות · עוד) ----------
// shown on the main pages; hidden in the middle of a check (camera, frame, places, result…), where it would be in the way
const TAB_PAGES = { home: 'home', jobs: 'jobs', customers: 'customers', customer: 'customers', settings: 'settings', history: 'settings', review: 'settings', library: 'settings', reference: 'settings', rules: 'settings', stats: 'settings', student: 'settings', trash: 'settings' };
function syncTabs(id) {
  const tab = TAB_PAGES[id] || '';
  $('tabBar').hidden = !tab;
  document.body.classList.toggle('has-tabs', !!tab);
  for (const b of $('tabBar').children) { const on = b.dataset.tab === tab; b.classList.toggle('on', on); if (on) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current'); }
}
$('tabBar').addEventListener('click', (e) => {
  const b = e.target.closest('[data-tab]'); if (!b) return;
  const id = b.dataset.tab;
  for (const x of Object.keys(BOX_CLOSE)) if (!$(x).hidden) { $(BOX_CLOSE[x]).click(); $(x).hidden = true; }
  if (id === 'settings') setGrp = null; // "עוד" always opens on its short list
  if (id === 'home') { show('home', false); return; }
  stack.length = 0; show(id, false);
  stack.length = 0; stack.push('home'); saveNav(); // a main page: "back" goes to the home page
});
// ---------- "עוד": a short list of pages and of setting groups; each group opens as its own page ----------
let setGrp = null;
const GRP_NAMES = { check: ['Checking', 'בדיקה'], cust: ['Customers and business', 'לקוחות ועסק'], pc: ['The PC, the scanner and Qwen', 'המחשב, הסורק ו־Qwen'], backup: ['Backup', 'גיבוי'], general: ['General', 'כללי'], trash: ['Recycle bin and starting again', 'פח אשפה והתחלה מחדש'] };
function openGrp(g, scroll = true) {
  setGrp = g && GRP_NAMES[g] ? g : null;
  $('moreMenu').hidden = !!setGrp;
  for (const d of document.querySelectorAll('#settings .set-grp')) d.hidden = d.dataset.grp !== setGrp;
  if (curScreen() !== 'settings') return;
  $('title').textContent = setGrp ? T(...GRP_NAMES[setGrp]) : TITLES.settings;
  if (setGrp === 'pc') showScanInfo();
  if (scroll) window.scrollTo(0, 0);
}
$('moreMenu').addEventListener('click', (e) => { const b = e.target.closest('[data-grp]'); if (b) { openGrp(b.dataset.grp); syncGuard(); } });
// The browser's own back button: while a page other than the main page (or a box) is open, one extra entry is kept in
// the browser history. Pressing back takes that entry away, and the app goes one page back instead of leaving.
let guard = !!(history.state && history.state.mz);
function syncGuard() {
  if (guard || (curScreen() === 'home' && !openBox())) return;
  try { history.pushState({ mz: 1 }, ''); guard = true; } catch { /* not allowed here */ }
}
window.addEventListener('popstate', (e) => {
  if (e.state && e.state.mz) { guard = true; return; } // "forward" in the browser: nothing to do
  guard = false;
  if ($('lockBox') && !$('lockBox').hidden) { syncGuard(); return; }
  if (curScreen() === 'home' && !openBox()) { history.back(); return; } // back on the main page: leave the app, as asked
  goBack(); syncGuard();
});
for (const b of Object.keys(BOX_CLOSE)) new MutationObserver(syncGuard).observe($(b), { attributes: true, attributeFilter: ['hidden'] });
// coming back to the app from the trainer or the PC page, when the browser kept the page as it was: show fresh numbers
window.addEventListener('pageshow', (e) => { if (e.persisted) { const f = ENTER()[curScreen()]; if (f) f(); } });
$('backBtn').onclick = goBack;
// "ראשי": from any page straight to the main page (closes any open box on the way)
$('homeTop').onclick = () => {
  for (const b of Object.keys(BOX_CLOSE)) if (!$(b).hidden) { $(BOX_CLOSE[b]).click(); $(b).hidden = true; }
  document.body.classList.remove('no-scroll');
  show('home', false);
};
$('appVer').textContent = `${T('Version', 'גרסה')} ${self.APP_VERSION || ''}`;
$('homeHelp').onclick = () => $('helpBtn').click();
document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go) { e.preventDefault(); show(go.dataset.go, go.dataset.go !== 'home'); }
});

// ---------- a new version of the app ----------
// The app opens from its saved copy at once; a new version is fetched in the background. When it is ready it is loaded
// right away if nothing is open (the main page), otherwise a line offers it – and it loads when the sofer is back on the main page.
let versionWaiting = false, versionLoaded = false;
function loadNewVersion() { if (versionLoaded) return; versionLoaded = true; location.reload(); }
function newVersionReady() {
  versionWaiting = true;
  if (curScreen() === 'home' && !openBox() && $('lockBox').hidden) { loadNewVersion(); return; }
  if ($('newVer')) return;
  const b = document.createElement('button'); b.id = 'newVer'; b.type = 'button'; b.className = 'update-bar';
  b.textContent = T('🔄 A new version of the app is ready – tap to load it', '🔄 גרסה חדשה של האפליקציה מוכנה – גע כדי לטעון אותה');
  b.onclick = loadNewVersion; document.body.appendChild(b);
}

// ---------- startup ----------
async function init() {
  state.refText = (await db.get('refText')) || MEZUZAH_TEXT;
  state.refConfirmed = !!(await db.get('refConfirmed'));
  state.modelJson = (await db.get('model')) || null;
  state.sens = (await db.get('sens')) ?? 0.15;
  showOk = (await db.get('showOk')) ?? true;
  sortMode = (await db.get('sortMode')) || 'order';
  if (ON_PC) {
    // the PC screen and this app share the pairing code, so a check made on the PC goes straight into the PC program
    const s = await getSettings();
    let code = ''; try { code = localStorage.getItem('pairCode') || ''; } catch { /* private mode */ }
    if (!s.code && !code) { // the PC program gives the code to its own pages: nobody has to type it on this computer
      try { const r = await fetch('desktop/pair', { cache: 'no-store' }); if (r.ok) { code = String((await r.json()).code || ''); if (code) localStorage.setItem('pairCode', code); } } catch { /* an older PC program */ }
    }
    if (!s.code && code) await saveSettings({ code, url: '' });
  }
  setts = { ...SETT_DEFAULT, ...((await db.get('setts')) || {}) };
  if ('serviceWorker' in navigator) {
    const had = !!navigator.serviceWorker.controller; // (the very first visit also "changes": that is not a new version)
    navigator.serviceWorker.register('sw.js').catch(() => {});
    navigator.serviceWorker.addEventListener('controllerchange', () => { if (had) newVersionReady(); });
  }
  await pinGate();
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  // back from the trainer or the PC page (or the browser loaded the app again): open the page the sofer was on
  let back = null;
  try {
    const nav = (performance.getEntriesByType('navigation')[0] || {}).type, hash = location.hash.slice(1);
    if (RESTORE.has(hash)) { back = { id: hash, stack: [] }; history.replaceState(history.state, '', location.pathname + location.search); }
    else if ((nav === 'back_forward' || nav === 'reload') && guard) back = JSON.parse(sessionStorage.getItem('mzNav') || 'null');
  } catch { /* start at the main page */ }
  show('home', false);
  const pages = back ? [...(back.stack || []), back.id].filter((x) => RESTORE.has(x)) : [];
  if (pages.length) { stack.push('home', ...pages.slice(0, -1)); show(pages[pages.length - 1], false); }
  runSync();
  setInterval(() => { if (document.visibilityState === 'visible') runSync(); }, 60000);
  // explanations that waited for Qwen are learned as soon as it is connected
  const aiWork = () => workQueue(ruleMade).then(showAiLine).catch(() => {});
  setTimeout(aiWork, 4000); setInterval(aiWork, 5 * 60000);
  window.addEventListener('online', runSync);
  setTimeout(autoBackup, 8000); setInterval(autoBackup, 3 * 3600e3);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') runSync(); });
}

// ---------- who is the check for ----------
let whoCust = null;
async function openWho() {
  whoCust = null; $('custSearch').value = ''; $('itemBox').hidden = true; $('whoGo').hidden = true;
  await fillCustPick();
}
async function fillCustPick() {
  const q = $('custSearch').value.trim();
  const all = await C.customers();
  const list = q ? all.filter((c) => c.name.toLowerCase().includes(q.toLowerCase()) || (c.phone || '').includes(q)) : all.slice(0, 30);
  const ul = $('custPick'); ul.innerHTML = '';
  for (const c of list) {
    const li = document.createElement('li');
    li.innerHTML = '<span></span><span class="sub"></span>';
    li.firstChild.textContent = c.name; li.lastChild.textContent = c.phone || '';
    li.classList.toggle('sel', whoCust && whoCust.uid === c.uid);
    li.onclick = () => pickCustomer(c);
    ul.appendChild(li);
  }
  const exact = all.some((c) => c.name === q);
  $('newCustBtn').hidden = !q || exact;
  $('newCustBtn').textContent = T(`+ New customer: ${q}`, `+ לקוח חדש: ${q}`);
}
$('custSearch').oninput = () => { whoCust = null; $('itemBox').hidden = true; $('whoGo').hidden = true; fillCustPick(); };
$('custSearch').addEventListener('keydown', async (e) => {
  if (e.key !== 'Enter' || e.isComposing) return;
  e.preventDefault();
  await fillCustPick(); // the list for exactly what is typed now
  if (!$('newCustBtn').hidden) { $('newCustBtn').click(); return; } // a new name: the same as pressing "+ New customer"
  const q = $('custSearch').value.trim(), all = await C.customers();
  const same = all.find((c) => c.name === q) || (all.filter((c) => c.name.toLowerCase().includes(q.toLowerCase())).length === 1 ? all.find((c) => c.name.toLowerCase().includes(q.toLowerCase())) : null);
  if (same) pickCustomer(same);
});
$('newCustBtn').onclick = async () => {
  const c = await C.saveCustomer({ name: $('custSearch').value });
  await queueRecords([c], []);
  $('custSearch').value = c.name; pickCustomer(c);
};
async function pickCustomer(c) {
  whoCust = c; state.target = null;
  await fillCustPick();
  $('itemBox').hidden = false;
  $('whoGo').hidden = false; // the door / room is optional: the photo can be taken right away
  $('itemTitle').textContent = T(`Which mezuzah of ${c.name}?`, `איזו מזוזה של ${c.name}?`);
  const items = await C.itemsOf(c.uid);
  const ul = $('itemPick'); ul.innerHTML = '';
  for (const it of items) {
    const li = document.createElement('li');
    li.innerHTML = '<span></span><span class="sub"></span>';
    li.firstChild.textContent = itemLabel(it);
    li.lastChild.textContent = it.lastCheck ? T(`last ${dateStr(it.lastCheck)}`, `נבדקה ${dateStr(it.lastCheck)}`) : T('not checked yet', 'עוד לא נבדקה');
    li.dataset.name = it.name;
    li.onclick = () => { state.target = { customer: c, item: it }; for (const x of ul.children) x.classList.toggle('sel', x === li); $('whoGo').hidden = false; showRoomBox(it); };
    ul.appendChild(li);
  }
  if (items.length === 1) ul.firstChild.click();
  if (!items.length) $('newItemName').value = '';
}
$('newItemBtn').onclick = async () => {
  if (!whoCust || !$('newItemName').value.trim()) return;
  const it = await C.saveItem({ customerUid: whoCust.uid, name: $('newItemName').value });
  await queueRecords([], [it]);
  $('newItemName').value = '';
  await pickCustomer(whoCust);
  [...$('itemPick').children].at(-1).click();
};
$('whoGo').onclick = async () => {
  // no door / room chosen: the mezuzah is kept under the name typed in "new", or just "מזוזה" (a check needs a mezuzah record)
  if (whoCust && (!state.target || !state.target.item)) {
    const items = await C.itemsOf(whoCust.uid);
    const name = $('newItemName').value.trim() || T('Mezuzah', 'מזוזה');
    let it = items.find((x) => x.name === name);
    if (!it) { it = await C.saveItem({ customerUid: whoCust.uid, name }); await queueRecords([], [it]); }
    state.target = { customer: whoCust, item: it };
  }
  await saveRoomBox(); show('kind');
};
$('whoSkip').onclick = () => { state.target = null; $('roomBox').hidden = true; show('kind'); };

// ---------- which check: a regular check (scanner / file / photo), in parts, a spot check, or against the light ----------
async function openKind() {
  partsReset();
  const t = state.target;
  $('kindFor').textContent = t ? `${T('For', 'עבור')}: ${t.customer.name}${t.item ? ` – ${t.item.name}` : ''}` : T('Check without a customer', 'בדיקה בלי לקוח');
  $('kindSrc').hidden = false;
  $('kindCamBtn').hidden = DESKTOP; // on a phone: its own camera app (full quality); on the PC: the camera button above
  const ss = await getSettings();
  $('kindScan').hidden = !(DESKTOP || (ss.code && ss.scan));
  scanHelperStatus().then((h) => { if (h.ok) $('kindScan').hidden = false; });
}
$('kindCam').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f && refGate()) { partsReset(); state.mode = 'check'; openFile(f, true); } }; // the phone's own camera app
$('kindPhoto').onclick = () => { partsReset(); startCapture('check', true); };
$('kindScan').onclick = () => { if (!refGate()) return; partsReset(); state.mode = 'check'; openScanner(); };
$('kindFile').onchange = (e) => { const f = e.target.files[0]; e.target.value = ''; if (f && refGate()) { partsReset(); state.mode = 'check'; openFile(f, true); } };

// ---------- customers & reminders ----------
async function openCustomers() {
  const due = await C.dueList();
  const box = $('dueBox'); box.innerHTML = '';
  if (due.length) {
    box.innerHTML = `<h2>${T('Due for a check', 'הגיע זמן בדיקה')}</h2><ul class="pick-list" id="dueUl"></ul><button id="dueCal" class="big">📅 ${T('Add these reminders to my calendar', 'הוסף את התזכורות ליומן')}</button>`;
    for (const d of due) {
      const li = document.createElement('li');
      li.innerHTML = '<span></span><span class="sub"></span>';
      li.firstChild.textContent = `${d.customer.name} – ${d.item.name}`;
      li.lastChild.textContent = `${d.state === 'overdue' ? T('overdue since', 'באיחור מאז') : T('due', 'מועד')} ${dateStr(d.due)}`;
      li.lastChild.className = `sub due-${d.state}`;
      li.onclick = () => openCustomer(d.customer.uid);
      $('dueUl').appendChild(li);
    }
    showReminders(due);
    $('dueCal').onclick = () => downloadCalendar(due, 'mezuzah-checks-due');
  } else box.innerHTML = `<p class="small">${T('Nothing is due in the next 30 days.', 'אין בדיקות ב־30 הימים הקרובים.')}</p>`;
  await fillCustList();
}
async function fillCustList() {
  const q = $('custFilter').value.trim().toLowerCase();
  const ul = $('custList'); ul.innerHTML = '';
  for (const c of await C.customers()) {
    if (q && !c.name.toLowerCase().includes(q) && !(c.phone || '').includes(q)) continue;
    const items = await C.itemsOf(c.uid);
    const dues = items.map(C.nextDue).filter(Boolean).sort((a, b) => a - b);
    const li = document.createElement('li');
    li.innerHTML = '<span></span><span class="sub"></span>';
    li.firstChild.textContent = c.name;
    li.lastChild.textContent = `${T(`${items.length} mezuz${items.length === 1 ? 'ah' : 'ot'}`, items.length === 1 ? 'מזוזה אחת' : `${items.length} מזוזות`)}${dues.length ? ` · ${T('next', 'הבאה')} ${dateStr(dues[0])}` : ''}`;
    li.onclick = () => openCustomer(c.uid);
    ul.appendChild(li);
  }
  if (!ul.children.length) ul.innerHTML = `<li class="small">${T('No customers yet. They are added when you start a check.', 'אין עדיין לקוחות. הם נוספים כשמתחילים בדיקה.')}</li>`;
}
$('custFilter').oninput = fillCustList;
$('addCustBtn').onclick = async () => {
  const name = prompt(T('Customer name', 'שם הלקוח')); if (!name || !name.trim()) return;
  const c = await C.saveCustomer({ name }); await queueRecords([c], []); openCustomer(c.uid);
};

function downloadCalendar(entries, name) {
  const file = new File([C.calendarFile(entries)], `${name}.ics`, { type: 'text/calendar' });
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 10000);
}

let curCust = null;
async function openCustomer(cuid) {
  curCust = await C.getCustomer(cuid);
  if (!curCust) return;
  show('customer');
  $('title').textContent = curCust.name;
  $('cName').value = curCust.name; $('cPhone').value = curCust.phone || ''; $('cAddress').value = curCust.address || ''; $('cNotes').value = curCust.notes || ''; $('cEmail').value = curCust.email || '';
  const box = $('cItems'); box.innerHTML = '';
  const items = await C.itemsOf(cuid);
  if (!items.length) box.innerHTML = `<p class="small">${T('No mezuzot yet.', 'אין עדיין מזוזות.')}</p>`;
  for (const it of items) {
    const due = C.nextDue(it), st = C.dueState(it);
    const card = document.createElement('div'); card.className = 'item-card';
    card.innerHTML = `<b></b><div class="small last"></div><div class="small due"></div>
      <div class="row"><label class="small">${T('Check every', 'בדיקה כל')} <input type="number" min="1" max="120" class="months"> ${T('months', 'חודשים')}</label></div>
      ${setts.room ? `<div class="row"><input class="room" placeholder="${T('Door / room, e.g. kitchen', 'דלת / חדר, למשל: מטבח')}"><input class="mark" placeholder="${T('Mark to tell it apart', 'סימן זיהוי, למשל: בית מזוזה כסוף')}"></div>` : ''}
      <div class="small job-st"></div>
      <div class="row wrap"><button class="primary go">📷 ${T('Check now', 'בדוק עכשיו')}</button><button class="job">📥 ${T('With me now', 'התקבלה אצלי')}</button><button class="cal">📅 ${T('Reminder', 'תזכורת')}</button><button class="del danger">${T('Remove', 'הסר')}</button></div>`;
    card.querySelector('b').textContent = itemLabel(it);
    if (setts.room) {
      const ri = card.querySelector('.room'), mk = card.querySelector('.mark'); ri.value = it.room || ''; mk.value = it.mark || '';
      const keep = async () => { const r = await C.saveItem({ ...it, room: ri.value, mark: mk.value }); Object.assign(it, r); await queueRecords([], [r]); card.querySelector('b').textContent = itemLabel(r); };
      ri.onchange = keep; mk.onchange = keep;
    }
    const jst = card.querySelector('.job-st'), jb = card.querySelector('.job');
    jst.textContent = it.job && it.job.state !== 'returned' ? `📋 ${JOB_NAMES[it.job.state]()} ${T('since', 'מאז')} ${dateStr(it.job.since)}` : '';
    jb.hidden = !!(it.job && it.job.state !== 'returned');
    jb.onclick = async () => { await setJob(it, 'here'); openCustomer(cuid); };
    card.querySelector('.last').textContent = it.lastCheck ? `${T('Last checked', 'נבדקה לאחרונה')} ${dateStr(it.lastCheck)}` : T('Not checked yet', 'עוד לא נבדקה');
    const dueEl = card.querySelector('.due');
    dueEl.textContent = due ? `${st === 'overdue' ? T('Overdue since', 'באיחור מאז') : T('Next check', 'הבדיקה הבאה')} ${dateStr(due)}` : '';
    dueEl.className = `small due due-${st}`;
    const mi = card.querySelector('.months'); mi.value = it.months || C.DEFAULT_MONTHS;
    mi.onchange = async () => { const r = await C.saveItem({ ...it, months: mi.value }); await queueRecords([], [r]); openCustomer(cuid); };
    card.querySelector('.go').onclick = () => { state.target = { customer: curCust, item: it }; startCapture('check', true); };
    card.querySelector('.cal').disabled = !due;
    card.querySelector('.cal').onclick = () => downloadCalendar([{ item: it, customer: curCust, due }], `mezuzah-${curCust.name}-${it.name}`);
    card.querySelector('.del').onclick = async () => { if (!confirm(T(`Remove "${it.name}"?`, `להסיר את "${it.name}"?`))) return; await toTrash('item', `${curCust.name} – ${it.name}`, it); const r = await C.saveItem({ ...it, deleted: true }); await queueRecords([], [r]); openCustomer(cuid); };
    box.appendChild(card);
  }
}
$('cSave').onclick = async () => {
  if (!$('cName').value.trim()) { alert(T('Please enter a name.', 'נא להזין שם.')); return; }
  curCust = await C.saveCustomer({ ...curCust, name: $('cName').value, phone: $('cPhone').value, address: $('cAddress').value, email: $('cEmail').value, notes: $('cNotes').value });
  await queueRecords([curCust], []); runSync();
  $('title').textContent = curCust.name;
};
$('cDelete').onclick = async () => {
  if (!confirm(T(`Delete ${curCust.name}? Their past checks stay in the history.`, `למחוק את ${curCust.name}? הבדיקות הקודמות נשארות בהיסטוריה.`))) return;
  await toTrash('customer', curCust.name, curCust);
  const c = await C.saveCustomer({ ...curCust, deleted: true }); await queueRecords([c], []); runSync();
  show('customers', false);
};
$('cAddItem').onclick = async () => {
  if (!$('cNewItem').value.trim()) return;
  const it = await C.saveItem({ customerUid: curCust.uid, name: $('cNewItem').value });
  await queueRecords([], [it]); $('cNewItem').value = ''; openCustomer(curCust.uid);
};

// ---------- PC sync ----------
// places the sofer marked on letters, ready for the checker (rebuilt when marks change)
let spotMem = null;
async function spotMemory() {
  if (!spotMem) { try { spotMem = prepareMemory(await allSpotRecords()); } catch { spotMem = []; } }
  return spotMem;
}
const spotsChanged = () => { spotMem = null; };

async function runSync() {
  const r = await syncNow();
  if (r.spotsChanged) spotsChanged();
  if (r.modelJson) state.modelJson = r.modelJson;
  if (r.recordsChanged && !$('home').hidden) refreshHome();
  showSyncStatus();
  return r;
}
async function syncText() {
  const s = await getSettings();
  const st = (await db.get('syncStatus')) || {};
  const waiting = await db.count('outbox');
  if (!s.code) return T('PC sync is off (More → The PC, the scanner and Qwen).', 'הסנכרון עם המחשב כבוי (עוד ← המחשב, הסורק ו־Qwen).');
  const ago = (t) => { const m = Math.round((Date.now() - t) / 60000); return m < 1 ? T('just now', 'עכשיו') : m < 60 ? T(`${m} min ago`, `לפני ${m} דק׳`) : T(`${Math.round(m / 60)} h ago`, `לפני ${Math.round(m / 60)} שע׳`); };
  const last = await db.get('lastSync');
  let txt = st.state === 'ok' ? `${T('PC: synced', 'מחשב: סונכרן')} ${ago(st.at)}${s.role === 'helper' ? T(' (helper: only letters are shared)', ' (עוזר: רק אותיות משותפות)') : ''}` : st.state === 'error' ? `${T('PC', 'מחשב')}: ${st.message}` : `${T('PC: not reachable now', 'מחשב: לא זמין כרגע')}${last ? ` (${T('last sync', 'סנכרון אחרון')} ${ago(last)})` : ''}`;
  if (waiting) txt += T(` · ${waiting} waiting to send`, ` · ${waiting} ממתינים לשליחה`);
  return txt;
}
async function showSyncStatus() {
  const t = await syncText();
  if ($('syncLine')) $('syncLine').textContent = t;
  if ($('syncInfo')) $('syncInfo').textContent = t;
}

async function refreshHome() {
  if (!parts.joined) partsReset();
  $('refWarn').hidden = state.refConfirmed;
  const [nSamples, nReview, nScans] = await Promise.all([db.count('samples'), db.count('review'), db.count('scans')]);
  $('reviewCount').textContent = nReview;
  $('reviewCount').hidden = !nReview;
  $('moreCount').textContent = nReview; $('moreCount').hidden = !nReview; // letters waiting in "אותיות לבדיקה", inside "עוד"
  let model = T('No AI model yet: checks use the known text and letter shapes.', 'אין עדיין מודל בינה: הבדיקות משתמשות בנוסח הידוע ובצורות האותיות.');
  if (state.modelJson) {
    try {
      const m = JSON.parse(state.modelJson).meta || {};
      model = modelTrusted({ meta: m })
        ? T(`AI in use (trained ${m.trained ? dateStr(m.trained) : '?'} on ${m.realSamples} real letters, ${(m.valAcc * 100).toFixed(1)}% correct on real letters).`, `הבינה בשימוש (אומנה ${m.trained ? dateStr(m.trained) : '?'} על ${m.realSamples} אותיות אמיתיות, ${(m.valAcc * 100).toFixed(1)}% נכון על אותיות אמיתיות).`)
        : T(`AI loaded but NOT used yet: it learned from ${m.realSamples || 0} real letters, needs ${MIN_REAL}.`, `הבינה נטענה אבל עוד לא בשימוש: למדה מ־${m.realSamples || 0} אותיות אמיתיות, צריכה ${MIN_REAL}.`);
    } catch { /* ignore */ }
  }
  const due = await C.dueList();
  const over = due.filter((d) => d.state === 'overdue').length;
  $('dueCount').textContent = due.length; $('dueCount').hidden = !due.length;
  $('dueBanner').hidden = !due.length;
  $('dueBanner').textContent = due.length ? `🔔 ${T(`${due.length} mezuzah check${due.length > 1 ? 's are' : ' is'} due${over ? ` (${over} overdue)` : ' soon'}`, `${due.length} בדיקות מזוזה ${over ? `(${over} באיחור)` : 'בקרוב'}`)}: ${due.slice(0, 3).map((d) => d.customer.name).join(', ')}${due.length > 3 ? '…' : ''}` : '';
  $('dueBanner').onclick = () => show('customers');
  $('pcLink').hidden = location.hostname === 'moamar2458.github.io';
  { const now = Date.now(), h = hebDate(now); $('homeDate').innerHTML = `${h ? `${escapeHtml(h.replace(/^(\S+) ב/, '$1 '))}<br>` : ''}${plainDate(now)}`; }
  showAiLine(); showDaily(); showResume().then(showRecent); showJobBanner(); showBackupNote();
  $('homeStatus').innerHTML = `${T(`Library: <b>${nSamples}</b> sure letters · <b>${nReview}</b> to review · <b>${nScans}</b> mezuzot checked`, `ספרייה: <b>${nSamples}</b> אותיות בטוחות · <b>${nReview}</b> לבדיקה · <b>${nScans}</b> מזוזות נבדקו`)}<br>${model}<br><span id="syncLine"></span>`;
  showSyncStatus();
}

// ---------- camera ----------
$('checkBtn').onclick = () => { state.target = null; partsReset(); show('who'); aiWarm(); };
$('learnBtn').onclick = () => startCapture('learn');
$('learnAgain').onclick = () => startCapture('learn');
$('retakeBtn').onclick = () => startCapture(state.mode, true);

/** Before a check: the reference text should be confirmed (the sofer may open it, or go on anyway). */
function refGate() {
  if (state.refConfirmed) return true;
  if (!confirm(T('The reference text has not been confirmed yet. Open it now?\n(Press Cancel to continue anyway.)', 'נוסח המזוזה עוד לא אושר. לפתוח אותו עכשיו?\n(לחץ ביטול כדי להמשיך בכל זאת.)'))) return true;
  show('reference'); return false;
}
async function startCapture(mode, keepTarget = false) {
  if (!keepTarget) state.target = null;
  if (!refGate()) return;
  state.mode = mode;
  show('camera'); showPartsCam();
  $('title').textContent = mode === 'learn' ? T('Learn: take a photo', 'למידה: צלם') : T('Check: take a photo', 'בדיקה: צלם');
  $('noCam').hidden = true; $('camPick').hidden = true;
  const ss = await getSettings();
  // "סרוק": through the scanner helper on this computer, or the paired PC program; on a computer always (it says how to connect)
  $('scanBtn').hidden = $('scanBtn2').hidden = !(DESKTOP || (ss.code && ss.scan));
  scanHelperStatus().then((h) => { if (h.ok) $('scanBtn').hidden = $('scanBtn2').hidden = false; });
  const noCam = () => {
    $('noCam').hidden = false; document.querySelector('.cam-wrap').hidden = true; document.querySelector('.cam-buttons').hidden = true;
    if (DESKTOP) {
      $('noCamMsg').textContent = T('No camera was found on this computer (or it was not allowed). You can scan with the scanner, or choose a saved photo or PDF – or drag the file here:', 'לא נמצאה מצלמה במחשב הזה (או שלא ניתנה הרשאה). אפשר לסרוק מהסורק, או לבחור תמונה או PDF שמורים – או לגרור את הקובץ לכאן:');
      $('nativeCam').parentElement.hidden = true;
    }
  };
  if (!Camera.supported()) { noCam(); return; }
  document.querySelector('.cam-wrap').hidden = false; document.querySelector('.cam-buttons').hidden = false;
  shooting = false; smoothQuad = null; $('camFlash').hidden = true;
  autoShoot = parts.on ? false : ((await db.get('autoShoot')) ?? true);
  showAuto(); showPartsCam();
  camera = new Camera($('video'), camStatus);
  try {
    await camera.start(await db.get('camDevice')); fillCamPick();
    // a phone that cannot take a full photo from the live picture (iPhone): offer its own camera app for full quality too
    $('phoneCamBtn').hidden = DESKTOP || camera.canTakePhoto();
  } catch (err) { camera = null; noCam(); }
}

// ---------- automatic photo: the moment light, sharpness and level are all good ----------
let autoShoot = true, shooting = false, smoothQuad = null;
function showAuto() {
  $('autoBtn').classList.toggle('on', autoShoot);
  $('autoBtn').title = $('autoBtn').ariaLabel = autoShoot ? T('Automatic photo: on', 'צילום אוטומטי: פועל') : T('Automatic photo: off', 'צילום אוטומטי: כבוי');
}
$('autoBtn').onclick = async () => { autoShoot = !autoShoot; await db.set('autoShoot', autoShoot); showAuto(); };
async function shoot(auto = false) {
  if (!camera || shooting) return;
  shooting = true;
  $('camFlash').hidden = false;
  $('camTip').textContent = auto ? T('📸 Taken automatically', '📸 צולם אוטומטית') : T('📸 Taking the photo…', '📸 מצלם…');
  try {
    const img = await camera.capture();
    stopCamera();
    process(img);
  } catch (err) {
    shooting = false; $('camFlash').hidden = true;
    alert(T('The photo could not be taken: ', 'לא ניתן היה לצלם: ') + err.message);
  }
}

// a PC can have more than one camera (built-in and an external USB camera): let the sofer choose, and remember it
async function fillCamPick() {
  const list = await Camera.list();
  const sel = $('camPick');
  if (list.length < 2 || !camera) { sel.hidden = true; return; }
  sel.innerHTML = '';
  list.forEach((d, i) => { const o = document.createElement('option'); o.value = d.deviceId; o.textContent = `📷 ${d.label || `${T('Camera', 'מצלמה')} ${i + 1}`}`; sel.appendChild(o); });
  sel.value = camera.deviceId || list[0].deviceId;
  sel.hidden = false;
}
$('camPick').onchange = async (e) => {
  const id = e.target.value;
  await db.set('camDevice', id);
  if (!camera) return;
  camera.stop();
  camera = new Camera($('video'), camStatus);
  try { await camera.start(id); } catch (err) { alert(T('This camera could not be opened: ', 'לא ניתן לפתוח את המצלמה הזו: ') + err.message); }
};
function stopCamera() { if (camera) { camera.stop(); camera = null; } }

function camStatus(s) {
  const set = (el, ok, txt) => { el.className = `chip ${ok === null ? '' : ok ? 'ok' : 'bad'}`; el.textContent = txt; };
  set($('stLight'), s.light === 'ok', s.light === 'dark' ? T('Too dark', 'חשוך מדי') : s.light === 'glare' ? T('Glare', 'ברק') : T('Light ✓', 'תאורה ✓'));
  set($('stSharp'), s.sharp === 'ok', s.sharp === 'ok' ? T('Sharp ✓', 'חד ✓') : T('Blurry', 'מטושטש'));
  set($('stLevel'), s.level === 'unknown' ? null : s.level === 'ok', s.level === 'unknown' ? T('Level ?', 'ישר ?') : s.level === 'ok' ? T('Level ✓', 'ישר ✓') : T(`Tilted ${Math.round(s.tiltDeg)}°`, `נטוי ${Math.round(s.tiltDeg)}°`));
  const tips = [];
  if (s.light === 'dark') tips.push(T('Add more light.', 'הוסף אור.'));
  if (s.light === 'glare') tips.push(T('Move the light to avoid shine on the klaf.', 'הזז את האור כדי שלא יהיה ברק על הקלף.'));
  if (s.sharp !== 'ok') tips.push(T('Hold still, tap the screen to focus.', 'החזק יציב, גע במסך למיקוד.'));
  if (s.level === 'tilted') tips.push(T('Hold the phone flat, straight above the klaf.', 'החזק את הטלפון שטוח, ישר מעל הקלף.'));
  // the klaf found in the picture: a green frame around it (and only it)
  const k = s.klaf, found = k && !k.full;
  set($('stKlaf'), k ? true : false, found ? T('Klaf ✓', 'קלף ✓') : k ? T('Klaf fills the frame', 'הקלף ממלא את המסגרת') : T('No klaf', 'אין קלף'));
  if (!k && !parts.on) tips.unshift(T('Put the whole klaf in the picture, on a dark plain cloth.', 'הכנס את כל הקלף לתמונה, על בד כהה וחלק.'));
  if (found) {
    const area = Math.abs(k.quad.reduce((a, p, i) => { const q = k.quad[(i + 1) % 4]; return a + p[0] * q[1] - q[0] * p[1]; }, 0)) / 2;
    if (area < 0.3) tips.push(T('Move closer: let the klaf fill most of the frame.', 'התקרב: שהקלף ימלא את רוב המסגרת.'));
  }
  if (shooting) return;
  // steady frame: small moves of the found corners are averaged, so the frame does not shake
  if (found) {
    const near = smoothQuad && k.quad.every((p, i) => Math.hypot(p[0] - smoothQuad[i][0], p[1] - smoothQuad[i][1]) < 0.04);
    smoothQuad = near ? k.quad.map((p, i) => [0.5 * p[0] + 0.5 * smoothQuad[i][0], 0.5 * p[1] + 0.5 * smoothQuad[i][1]]) : k.quad;
  } else smoothQuad = null;
  drawCamFrame(smoothQuad);
  const allGood = s.light === 'ok' && s.sharp === 'ok' && s.level !== 'tilted' && !!k;
  if (autoShoot && allGood && camera && Date.now() - camera.started > 1200) { shoot(true); return; }
  $('camTip').textContent = tips.join(' ') || (autoShoot ? T('Looks good — taking the photo…', 'נראה טוב — מצלם…') : T('Looks good — take the photo.', 'נראה טוב — צלם.'));
}
function drawCamFrame(quad) {
  const cv = $('camFrame'), wrap = cv.parentElement, v = $('video');
  const cw = wrap.clientWidth, ch = wrap.clientHeight;
  if (cv.width !== cw || cv.height !== ch) { cv.width = cw; cv.height = ch; }
  const ctx = cv.getContext('2d');
  ctx.clearRect(0, 0, cw, ch);
  wrap.classList.toggle('has-klaf', !!quad);
  if (!quad || !v.videoWidth) return;
  // the video is shown whole (object-fit: contain): where does it sit on the screen?
  const sc = Math.min(cw / v.videoWidth, ch / v.videoHeight);
  const ox = (cw - v.videoWidth * sc) / 2, oy = (ch - v.videoHeight * sc) / 2;
  const pts = quad.map(([x, y]) => [ox + x * v.videoWidth * sc, oy + y * v.videoHeight * sc]);
  ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
  // darken everything outside the klaf, and outline the klaf
  ctx.save(); ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fillRect(0, 0, cw, ch); ctx.globalCompositeOperation = 'destination-out'; ctx.fill(); ctx.restore();
  ctx.lineWidth = 3; ctx.strokeStyle = '#3ddc84'; ctx.stroke();
  ctx.fillStyle = '#3ddc84'; for (const [x, y] of pts) { ctx.beginPath(); ctx.arc(x, y, 6, 0, Math.PI * 2); ctx.fill(); }
}
let torchOn = false;
$('torchBtn').onclick = async () => { torchOn = !torchOn; if (camera && !(await camera.torch(torchOn))) { torchOn = false; alert(T('This phone does not allow the light to be turned on from the app.', 'הטלפון הזה לא מאפשר להדליק את הפנס מהאפליקציה.')); } };
$('shootBtn').onclick = () => shoot(false);
for (const id of ['pickFile', 'pickFile2', 'nativeCam', 'nativeCam3']) {
  $(id).onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = '';
    if (f) openFile(f, !id.startsWith('nativeCam'));
  };
}

/** Any picture file or PDF: one page is checked at once; a file with many pages first shows its pages. */
let pageJob = null; // { doc, name, crop, next } – checking every page of a file, one after the other
async function openFile(f, crop = true) {
  stopCamera();
  if (pageJob) { try { pageJob.doc.close(); } catch { /* ignore */ } pageJob = null; }
  show('busy', false);
  $('busyMsg').textContent = T('Opening the file…', 'פותח את הקובץ…');
  let doc;
  try { doc = await openImageFile(f); } catch (err) { fileProblem(f, err); return; }
  if (doc.pages > 1) { showPages(doc, f.name || '', crop); return; }
  checkPage(doc, 0, crop, f);
}
async function checkPage(doc, i, crop, f = null) {
  show('busy', false);
  $('busyMsg').textContent = doc.pages > 1 ? T(`Opening page ${i + 1} of ${doc.pages}…`, `פותח עמוד ${i + 1} מתוך ${doc.pages}…`) : T('Opening the file…', 'פותח את הקובץ…');
  let img;
  try { img = await doc.page(i); } catch (err) { fileProblem(f || { name: pageJob ? pageJob.name : '' }, err); return; }
  process(crop ? await cropToKlaf(img) : img);
}
function fileProblem(f, err) {
  const why = err instanceof FileProblem ? err.message
    : T('The file could not be opened (it may be damaged, or too big for this device).', 'לא ניתן לפתוח את הקובץ (ייתכן שהוא פגום, או גדול מדי למכשיר הזה).');
  alert(`${T('Cannot open', 'לא ניתן לפתוח את')} "${(f && f.name) || T('the file', 'הקובץ')}":\n${why}`);
  startCapture(state.mode, true);
}

// ---------- a file with many pages (PDF, TIFF): choose a page, or check every page ----------
async function showPages(doc, name, crop) {
  show('pages', false);
  $('title').textContent = T('Choose a page', 'בחר עמוד');
  $('pagesInfo').textContent = T(`"${name}" has ${doc.pages} pages. Choose the page with the mezuzah, or check every page one after the other.`, `בקובץ "${name}" יש ${doc.pages} עמודים. בחר את העמוד עם המזוזה, או בדוק את כל העמודים אחד אחרי השני.`);
  $('pagesAll').textContent = T(`Check all ${doc.pages} pages`, `בדוק את כל ${doc.pages} העמודים`);
  $('pagesAll').onclick = () => { pageJob = { doc, name, crop, next: 1 }; checkPage(doc, 0, crop); };
  const grid = $('pagesGrid'); grid.innerHTML = '';
  const cells = [];
  for (let i = 0; i < doc.pages; i++) {
    const cell = document.createElement('button'); cell.type = 'button'; cell.className = 'page-cell';
    cell.innerHTML = `<div class="ph">…</div><span></span>`;
    cell.querySelector('span').textContent = T(`Check page ${i + 1}`, `בדוק עמוד ${i + 1}`);
    cell.onclick = () => { pageJob = null; checkPage(doc, i, crop); };
    grid.appendChild(cell); cells.push(cell);
  }
  // small pictures of the pages, one after the other (so a long file does not freeze the phone)
  for (let i = 0; i < Math.min(doc.pages, 60); i++) {
    if ($('pages').hidden) break;
    try { const c = await doc.thumb(i, 260); c.className = 'thumb'; cells[i].querySelector('.ph').replaceWith(c); } catch { cells[i].querySelector('.ph').textContent = '?'; }
  }
}
/** While checking every page: a button to the next page under each result. */
function updatePageBar() {
  const bar = $('pageBar');
  if (!pageJob) { bar.hidden = true; return; }
  const { doc, next } = pageJob;
  if (next >= doc.pages) { bar.hidden = false; bar.querySelector('span').textContent = T(`That was the last page (${doc.pages} of ${doc.pages}).`, `זה היה העמוד האחרון (${doc.pages} מתוך ${doc.pages}).`); bar.querySelector('button').hidden = true; return; }
  bar.hidden = false; bar.querySelector('button').hidden = false;
  bar.querySelector('span').textContent = T(`Page ${next} of ${doc.pages} checked.`, `נבדק עמוד ${next} מתוך ${doc.pages}.`);
  bar.querySelector('button').textContent = T(`Next page (${next + 1}) ›`, `לעמוד הבא (${next + 1}) ›`);
  bar.querySelector('button').onclick = () => { const i = pageJob.next++; checkPage(doc, i, pageJob.crop); };
}

/**
 * A scan (or a saved scan) shows the whole scanner glass: cut away the white around the klaf,
 * so the letters keep their full detail. Photos without a white border stay as they are.
 */
async function cropToKlaf(img, opt = {}) {
  const W = img.width, H = img.height, k = Math.min(1, 1400 / Math.max(W, H));
  const sw = Math.max(1, Math.round(W * k)), sh = Math.max(1, Math.round(H * k));
  const sc = document.createElement('canvas'); sc.width = sw; sc.height = sh;
  const sx = sc.getContext('2d', { willReadFrequently: true }); sx.drawImage(img, 0, 0, sw, sh);
  const d = await readPixels(sx, 0, 0, sw, sh);
  // a scan is flat: turn the klaf straight and cut out its rectangle
  const cut = (cx, cy, cw, ch, ang) => {
    const out = document.createElement('canvas'); out.width = Math.max(1, Math.round(cw)); out.height = Math.max(1, Math.round(ch));
    const o = out.getContext('2d'); o.fillStyle = '#fff'; o.fillRect(0, 0, out.width, out.height);
    o.imageSmoothingQuality = 'high';
    o.translate(out.width / 2, out.height / 2); o.rotate(-ang); o.translate(-cx, -cy);
    o.drawImage(img, 0, 0);
    return out;
  };
  // from the scanner (its dpi is known): the angle of the lines of writing, and the klaf's edges around them.
  // This finds also a klaf lying crooked under a glass plate, where the klaf's own edge is hard to see.
  if (opt.dpi) {
    const r = scanKlafRect(d, sw, sh, (opt.dpi / 25.4) * k);
    if (r) { lap(`scan rect ${(r.angle * 180 / Math.PI).toFixed(1)}° ${JSON.stringify(r.edges)}`); return cut(r.cx / k, r.cy / k, r.w / k, r.h / k, r.angle); }
  }
  // the klaf's four corners (the same finder as the check). Only a true rectangle is used: a scan is flat, and a
  // crooked four-sided shape means part of the edge was not found (it would cut off the ends of lines).
  const f = findKlaf(d, sw, sh);
  if (f && !f.full && f.cover > 0.04 && f.cover < 0.95 && rectLike(f.quad)) {
    const q = f.quad.map(([x, y]) => [x / k, y / k]);
    const ang = (Math.atan2(q[1][1] - q[0][1], q[1][0] - q[0][0]) + Math.atan2(q[2][1] - q[3][1], q[2][0] - q[3][0])) / 2;
    const cw = (Math.hypot(q[1][0] - q[0][0], q[1][1] - q[0][1]) + Math.hypot(q[2][0] - q[3][0], q[2][1] - q[3][1])) / 2;
    const ch = (Math.hypot(q[3][0] - q[0][0], q[3][1] - q[0][1]) + Math.hypot(q[2][0] - q[1][0], q[2][1] - q[1][1])) / 2;
    const cx = q.reduce((s2, p2) => s2 + p2[0], 0) / 4, cy = q.reduce((s2, p2) => s2 + p2[1], 0) / 4;
    return cut(cx, cy, cw, ch, ang);
  }
  const box = await klafBoxOf(img);
  if (!box) return img;
  const X0 = box.x0 * W, Y0 = box.y0 * H, X1 = box.x1 * W, Y1 = box.y1 * H;
  const out = document.createElement('canvas'); out.width = Math.round(X1 - X0); out.height = Math.round(Y1 - Y0);
  out.getContext('2d').drawImage(img, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, out.width, out.height);
  return out;
}
/** Four corners that make a rectangle: opposite sides of about the same length, every corner near a right angle. */
function rectLike(q) {
  const len = (a, b) => Math.hypot(b[0] - a[0], b[1] - a[1]);
  const t = len(q[0], q[1]), b = len(q[3], q[2]), l = len(q[0], q[3]), r = len(q[1], q[2]);
  if (Math.min(t, b) / Math.max(t, b) < 0.92 || Math.min(l, r) / Math.max(l, r) < 0.92) return false;
  for (let i = 0; i < 4; i++) {
    const p = q[(i + 3) % 4], c = q[i], n = q[(i + 1) % 4];
    const ax = p[0] - c[0], ay = p[1] - c[1], bx = n[0] - c[0], by = n[1] - c[1];
    const cos = (ax * bx + ay * by) / (Math.hypot(ax, ay) * Math.hypot(bx, by) || 1);
    if (Math.abs(cos) > 0.1) return false; // more than about 6° from a right angle
  }
  return true;
}
/**
 * Where the klaf lies on a scan of the scanner glass: { x0, y0, x1, y1 } as parts of the picture (0..1), with a small
 * margin – or null when there is no white glass / lid around it (a photo), or nothing was found.
 */
async function klafBoxOf(img, opt = {}) {
  const W = img.width, H = img.height, k = Math.min(1, 700 / Math.max(W, H));
  const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const cx = c.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0, w, h);
  const d = await readPixels(cx, 0, 0, w, h);
  // a quick look at the whole glass (its width in mm is known): the block of writing, with room for the klaf around it.
  // It is found also when the edge of the klaf is not (under a glass plate, a white klaf on a white lid).
  if (opt.glassMm) {
    const ppm = w / opt.glassMm, t = textBlock(d, w, h, ppm);
    if (t) {
      const m = 12 * ppm; // the klaf's margin around the writing (it is never this wide) – the frame page finds its edge
      return { x0: Math.max(0, (t.x0 - m) / w), y0: Math.max(0, (t.y0 - m) / h), x1: Math.min(1, (t.x1 + m) / w), y1: Math.min(1, (t.y1 + m) / h) };
    }
  }
  // the klaf finder first: it also finds a klaf under a glass plate (lid open, black around the glass)
  const f = findKlaf(d, w, h);
  if (f && !f.full && f.cover > 0.02 && f.cover < 0.9) {
    const xs = f.quad.map((p2) => p2[0]), ys = f.quad.map((p2) => p2[1]);
    const bx0 = Math.min(...xs), bx1 = Math.max(...xs), by0 = Math.min(...ys), by1 = Math.max(...ys), m = 0.03 * Math.max(bx1 - bx0, by1 - by0);
    return { x0: Math.max(0, (bx0 - m) / w), y0: Math.max(0, (by0 - m) / h), x1: Math.min(1, (bx1 + m) / w), y1: Math.min(1, (by1 + m) / h) };
  }
  const g = new Uint8Array(w * h), hist = new Uint32Array(256);
  for (let i = 0; i < w * h; i++) { const v = (d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11) | 0; g[i] = v; hist[v]++; }
  let acc = 0, white = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= w * h * 0.1) { white = v; break; } }
  if (white < 170) return null; // no white glass / lid around it
  const bx = Math.round(w * 0.015), by = Math.round(h * 0.015); // ignore the dark edge of the scanner glass
  const rows = new Uint32Array(h), cols = new Uint32Array(w);
  for (let y = by; y < h - by; y++) for (let x = bx; x < w - bx; x++) {
    const i = y * w + x;
    if (g[i] < white - 22 || d[i * 4] - d[i * 4 + 2] > 22) { rows[y]++; cols[x]++; } // darker than the lid, or the yellow of the klaf
  }
  const span = (arr, n, other) => { let a = -1, b = -1; for (let i = 0; i < n; i++) if (arr[i] > other * 0.04) { if (a < 0) a = i; b = i; } return [a, b]; };
  const [y0, y1] = span(rows, h, w), [x0, x1] = span(cols, w, h);
  if (y0 < 0 || x0 < 0) return null;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  if (bw * bh > w * h * 0.85 || bw * bh < w * h * 0.02) return null;
  const m = 0.03 * Math.max(bw, bh);
  return { x0: Math.max(0, (x0 - m) / w), y0: Math.max(0, (y0 - m) / h), x1: Math.min(1, (x1 + 1 + m) / w), y1: Math.min(1, (y1 + 1 + m) / h) };
}

// drag a saved photo / scan / PDF onto the camera screen (on the PC)
const dragFiles = (e) => e.dataTransfer && [...e.dataTransfer.types].includes('Files');
document.addEventListener('dragover', (e) => { if (!dragFiles(e)) return; e.preventDefault(); if (!$('camera').hidden) document.body.classList.add('drop-on'); });
document.addEventListener('dragleave', (e) => { if (!e.relatedTarget) document.body.classList.remove('drop-on'); });
document.addEventListener('drop', (e) => {
  if (!dragFiles(e)) return;
  e.preventDefault(); document.body.classList.remove('drop-on');
  const f = e.dataTransfer.files[0];
  if (f && !$('camera').hidden) openFile(f);
});

// ---------- the scanner connected to the PC ----------
for (const id of ['scanBtn', 'scanBtn2']) $(id).onclick = () => openScanner();
$('scanLine').onclick = () => openScanner();
$('scanClose').onclick = () => { $('scanBox').hidden = true; };
$('scanFind').onclick = () => findScanners(true);
$('scanInstall').onclick = () => {
  const win = /Windows/i.test(navigator.userAgent);
  const a = document.createElement('a');
  a.href = win ? 'install/install-ai-windows.bat' : 'install/install-ai-ubuntu.sh';
  a.download = win ? 'install-scanner-windows.bat' : 'install-ai-ubuntu.sh'; // on Windows this name installs only the scanner helper
  document.body.appendChild(a); a.click(); a.remove();
  const help = $('scanInstallHelp'); help.hidden = false;
  if (win) help.innerHTML = T('1. Open the file <b>install-scanner-windows.bat</b> from your downloads (double-click). If Windows asks, press "More info" → "Run anyway". 2. Wait until it says "All done". 3. Come back here and press "Check connection again".', '1. פתח את הקובץ <b>install-scanner-windows.bat</b> מההורדות (לחיצה כפולה). אם Windows שואל, לחץ "מידע נוסף" ← "הפעל בכל זאת". 2. חכה עד שכתוב "הכול מוכן". 3. חזור לכאן ולחץ "בדוק חיבור שוב".');
};
$('scanRecheck').onclick = () => openScanner();
$('scanAddrGo').onclick = async () => {
  const address = $('scanAddr').value.trim(); if (!address) return;
  $('scanMsg').textContent = T('Looking for the scanner at this address…', 'מחפש את הסורק בכתובת הזאת…');
  try {
    const r = await (await pcRequest('/api/scanners', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ address }), timeout: 30000 })).json();
    if (!r.ok) { $('scanMsg').textContent = T('No scanner answered at this address. Check the address, and that the scanner is on and on the same Wi-Fi as the PC.', 'אף סורק לא ענה בכתובת הזאת. בדוק את הכתובת, ושהסורק דלוק ובאותה רשת Wi-Fi כמו המחשב.'); return; }
    await db.set('scanDevice', r.device.id); $('scanAddrBox').open = false;
    await findScanners(true);
  } catch (e) { $('scanMsg').textContent = e.message; }
};
const GLASS_MM = 215.9, GLASS_H_MM = 297; // the glass of a usual flatbed scanner (A4 / Letter; the HP 5200 too)
/** Where scanning goes: the scanner helper on this computer, else the paired PC program, else nowhere. */
async function scanRoute(fresh = false) {
  const h = await scanHelperStatus(fresh);
  if (h.ok) return { kind: 'helper', req: helperRequest, sane: h.sane, region: h.region };
  const ss = await getSettings();
  if (ss.code && ss.scan) return { kind: 'pc', req: (p, o) => pcRequest('/api' + p, o), region: !!ss.scanRegion };
  return null;
}
async function showScanHelper(route) {
  const line = $('scanHelperLine');
  $('scanSetup').hidden = !!route;
  $('scanAddrBox').hidden = !route || route.kind !== 'pc'; // a typed address: only the PC program knows it
  line.innerHTML = route && route.kind === 'helper'
    ? `<span class="ai-dot"></span>${route.sane ? T('Scanner helper connected', 'עוזר הסורק מחובר') : T('Scanner helper connected, but SANE is missing – run the installer again', 'עוזר הסורק מחובר, אבל SANE חסר – הפעל שוב את המתקין')}`
    : route ? `<span class="ai-dot"></span>${T('Scanning through the PC program', 'סורק דרך תוכנת המחשב')}`
      : `<span class="ai-dot off"></span>${T('Scanner helper not connected', 'עוזר הסורק לא מחובר')}`;
}
/** More → The PC, the scanner and Qwen: is the scanner there, its name, and is it reached by the USB cable or Wi-Fi. */
let scanInfoRun = 0;
async function showScanInfo(fresh = false) {
  const el = $('scanInfo'), my = ++scanInfoRun;
  const line = (ok, text, name = '') => {
    const d = document.createElement('div'); d.innerHTML = `<span class="ai-dot${ok ? '' : ' off'}"></span><span><bdi></bdi><span></span></span>`;
    d.querySelector('bdi').textContent = name; d.lastChild.lastChild.textContent = name && text ? ` · ${text}` : text; return d;
  };
  el.replaceChildren(line(false, T('Looking for the scanner… (up to a minute)', 'מחפש את הסורק… (עד דקה)')));
  const route = await scanRoute(true);
  if (my !== scanInfoRun) return;
  if (!route) { el.replaceChildren(line(false, T('The scanner helper is not connected. It is installed with the one installer below.', 'עוזר הסורק לא מחובר. הוא מותקן בהתקנה האחת שלמטה.'))); return; }
  const how = route.kind === 'pc' ? T('Scanning through the PC program.', 'הסריקה עוברת דרך תוכנת המחשב.') : route.sane === false ? T('Scanner helper connected, but SANE is missing – run the installer again.', 'עוזר הסורק מחובר, אבל SANE חסר – הפעל שוב את המתקין.') : T('Scanner helper connected.', 'עוזר הסורק מחובר.');
  try {
    const r = await (await route.req(`/scanners${fresh ? '?fresh=1' : ''}`, { timeout: 90000 })).json();
    if (my !== scanInfoRun) return;
    if (!r.ok) throw new Error(r.error || '');
    const rows = r.list.map((d) => line(true, d.via === 'usb' ? T('by the USB cable', 'בכבל USB') : d.via === 'wifi' ? T('over Wi-Fi', 'ב־Wi-Fi') : '', String(d.name || d.id).replace(/\s*\(USB\)\s*$/, '')));
    el.replaceChildren(...(rows.length ? rows : [line(false, T('No scanner was found. Check that it is on, and connected by USB or on the same Wi-Fi.', 'לא נמצא סורק. בדוק שהוא דלוק, ומחובר ב־USB או באותה רשת Wi-Fi.'))]), line(route.sane !== false, how));
  } catch (e) { if (my === scanInfoRun) el.replaceChildren(line(false, `${how} ${T('The scanners could not be listed: ', 'לא ניתן היה למצוא סורקים: ')}${e.message}`)); }
}
$('scanInfoAgain').onclick = () => showScanInfo(true);
async function openScanner() {
  $('scanBox').hidden = false; $('scanMsg').textContent = '';
  $('scanDpi').value = String((await db.get('scanDpi')) || 600);
  const route = await scanRoute(true);
  await showScanHelper(route);
  if (!route) { $('scanDev').innerHTML = ''; $('scanGo').disabled = true; return; }
  if (!$('scanDev').options.length || $('scanDev').dataset.route !== route.kind) await findScanners();
}
async function findScanners(fresh = false) {
  const sel = $('scanDev'); sel.innerHTML = ''; $('scanGo').disabled = true;
  const route = await scanRoute(fresh); await showScanHelper(route);
  if (!route) return;
  sel.dataset.route = route.kind;
  $('scanMsg').textContent = T('Looking for scanners… (up to a minute)', 'מחפש סורקים… (עד דקה)');
  try {
    const r = await (await route.req(`/scanners${fresh ? '?fresh=1' : ''}`, { timeout: 90000 })).json();
    if (!r.ok) throw new Error(r.error);
    if (!r.list.length) { if (route.kind === 'pc') $('scanAddrBox').open = true; $('scanMsg').textContent = T('No scanner was found. Check that it is on and on the same Wi-Fi as the PC (or connected by USB), then press "Look for scanners again".', 'לא נמצא סורק. בדוק שהוא דלוק ובאותה רשת Wi-Fi כמו המחשב (או מחובר ב־USB), ולחץ "חפש סורקים שוב".'); return; }
    const lastDev = await db.get('scanDevice');
    for (const d of r.list) { const o = document.createElement('option'); o.value = d.id; o.textContent = d.name; sel.appendChild(o); }
    if (lastDev && r.list.some((d) => d.id === lastDev)) sel.value = lastDev;
    $('scanGo').disabled = false; $('scanMsg').textContent = '';
  } catch (e) { $('scanMsg').textContent = e.message; }
}
$('scanGo').onclick = async () => {
  const device = $('scanDev').value, dpi = Number($('scanDpi').value);
  await db.set('scanDevice', device); await db.set('scanDpi', dpi);
  $('scanGo').disabled = true;
  const say = (en, he) => { $('scanMsg').textContent = T(en, he); };
  const t0 = Date.now();
  // the moving scanner and the seconds, while it scans
  $('scanAnim').hidden = false;
  const tick = () => { $('scanAnimTxt').textContent = T(`Scanning… ${Math.round((Date.now() - t0) / 1000)} s`, `סורק… ${Math.round((Date.now() - t0) / 1000)} שניות`); };
  tick(); const animT = setInterval(tick, 1000);
  try {
    const route = await scanRoute();
    if (!route) throw new Error(T('The scanner helper is not connected', 'עוזר הסורק לא מחובר'));
    const scanOnce = async (body) => createImageBitmap(await (await route.req('/scan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body), timeout: 300000 })).blob());
    let img = null;
    // Two steps, like a scanning program: a quick low-resolution look at the whole glass (a few seconds) to find where
    // the klaf lies, then only that rectangle at full quality. The scanner head moves slowly at a high resolution
    // (about 1 second for every millimetre at 1200 dpi), so the whole glass at 1200 dpi takes over 4 minutes, and the
    // klaf alone about a third of that. Works the same through the USB cable and over Wi-Fi.
    if (route.region && dpi >= 300) {
      let look = null;
      try {
        say('A quick look to find the klaf on the glass…', 'מבט מהיר כדי למצוא את הקלף על הזכוכית…');
        look = await scanOnce({ device, dpi: 75 });
      } catch { look = null; }
      const box = look ? await klafBoxOf(look, { glassMm: GLASS_MM }) : null;
      if (box) {
        const mm = Math.round((box.y1 - box.y0) * GLASS_H_MM);
        say(`Scanning only the klaf at full quality (${mm} mm)…`, `סורק רק את הקלף באיכות מלאה (${mm} מ״מ)…`);
        try { img = await scanOnce({ device, dpi, region: box }); } catch { img = null; }
      } else if (look) say('The klaf was not found on the quick look – scanning the whole glass…', 'הקלף לא נמצא במבט המהיר – סורק את כל הזכוכית…');
    }
    if (!img) {
      if (!$('scanMsg').textContent.includes('–')) say('Scanning… (this can take a minute)', 'סורק… (זה יכול לקחת דקה)');
      img = await scanOnce({ device, dpi });
    }
    lap(`scanned in ${Date.now() - t0} ms`);
    $('scanBox').hidden = true; $('scanMsg').textContent = '';
    stopCamera();
    state.rawScan = img; state.rawDpi = dpi; // kept as it came from the scanner, so the klaf can be cut out of it again later
    process(await cropToKlaf(img, { dpi }));
  } catch (e) { $('scanMsg').textContent = T('Scanning failed: ', 'הסריקה נכשלה: ') + e.message; }
  finally { $('scanGo').disabled = false; clearInterval(animT); $('scanAnim').hidden = true; }
};

// ---------- ktav style: the typical shape of each letter in each style ----------
/** Letter shapes of the STaM fonts: Ashkenaz ≈ Beit Yosef, Sefarad ≈ Sefaradi (Velish). Kept as numbers (fontshapes.js). */
const fontProtos = async () => FONT_SHAPES;
/** Font shapes + every library letter whose mezuzah style was confirmed (so all four styles are learned from your own mezuzot). */
async function styleProtos() { return buildPrototypes(await fontProtos(), await styleSums()); }
// The sums of the library letters of each ktav are kept (and saved), and worked out again from the library only when
// the library changed in another way than by a new check – so a check does not load the whole library into memory.
let sumsMem = null; // { rev, sums }
async function styleSums() {
  const rev = await db.samplesRev();
  if (!sumsMem) sumsMem = (await db.get('styleSums')) || null;
  if (sumsMem && sumsMem.rev === rev) return sumsMem.sums;
  const sums = {};
  await db.each('samples', (s) => { if (s.style) addToSums(sums, [s]); return true; });
  sumsMem = { rev, sums }; await db.set('styleSums', sumsMem);
  return sums;
}
/** Letters were just added to the library (one change): add them to the sums, instead of reading the library again. */
async function styleSumsAdd(samples) {
  const rev = await db.samplesRev();
  if (!sumsMem) sumsMem = (await db.get('styleSums')) || null;
  if (!sumsMem || sumsMem.rev !== rev - 1) return; // not up to date: worked out from the library next time
  addToSums(sumsMem.sums, samples); sumsMem.rev = rev;
  await db.set('styleSums', sumsMem);
}

// ---------- running the check ----------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let jobId = 0; const jobs = new Map();
worker.onmessage = (e) => { const j = jobs.get(e.data.id); if (j) { jobs.delete(e.data.id); e.data.ok ? j.resolve(e.data.res) : j.reject(new Error(e.data.error)); } };
const runJob = (msg, transfer) => new Promise((resolve, reject) => { const id = ++jobId; jobs.set(id, { resolve, reject }); worker.postMessage({ ...msg, id }, transfer); });

// a stopwatch of the steps of the last check (for measuring speed; window.__timing)
const lap = (name) => { try { (window.__timing = window.__timing || []).push([name, Math.round(performance.now())]); } catch { /* ignore */ } };
const ZOOM_MAX_PIXELS = 30e6; // a bigger picture (a whole scanner glass at 1200 dpi: 143 million) comes out black on a weak graphics card
let lastInput = null; // the last picture checked (and the scan it was cut from): "back" on the retake page shows its frame again
async function process(img) {
  if (parts.on && !parts.joined) { addPart(img); return; }
  const raw = state.rawScan || null; state.rawScan = null; // the scan as it came from the scanner (only for a scan)
  const fromScan = !!raw;
  lastInput = { img, raw, dpi: state.rawDpi || 0 }; state.rawDpi = 0;
  try { window.__timing = []; } catch { /* ignore */ }
  lap('start');
  show('busy', false);
  $('busyMsg').textContent = state.mode === 'learn' ? T('Finding and learning the letters…', 'מחפש ולומד את האותיות…') : T('Finding the letters and comparing with the text…', 'מחפש את האותיות ומשווה לנוסח…');
  const iw = img.width, ih = img.height;
  const scale = Math.min(1, Math.sqrt(INPUT_PIXELS / (iw * ih)));
  const w = Math.round(iw * scale), h = Math.round(ih * scale);
  const c = $('work'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  // read the photo exactly (some browsers change canvas pixels for privacy – see pixels.js)
  if ((await pixelMode()) === 'bad' && !confirm(`${pixelHelp(T)}\n\n${T('Check anyway?', 'לבדוק בכל זאת?')}`)) { show('home', false); return; }
  const data = await readPixels(ctx, 0, 0, w, h);
  lap('pixels read');
  // The photo is handed to the background worker once. It finds the klaf at once, and the check itself starts right
  // away with that frame – while the sofer looks at the frame page. When he presses "continue" without moving the
  // frame, the result is already there (or nearly). If he moves the frame, the check runs again with his frame.
  const forget = () => runJob({ type: 'forget' }).catch(() => {});
  let found = null;
  try { found = (await runJob({ type: 'image', rgba: data.buffer, w, h }, [data.buffer])).quad; } catch { found = null; }
  lap('klaf found');
  const job = { w, h, maxSide: ANALYSIS_MAX, refText: state.refText, modelJson: state.modelJson, sens: state.sens, lang: getLang(), spots: await spotMemory(), styleProtos: await styleProtos() };
  const keyOf = (q) => (q && !q.whole ? q.map((p) => `${Math.round(p[0])},${Math.round(p[1])}`).join(' ') : 'whole');
  const lines = (q) => runJob({ type: 'lines', quad: q }).then((r) => ({ ...r, img: { ...r.img, rgba: new Uint8ClampedArray(r.img.rgba) } }));
  const firstQuad = found ? found.map((p) => [...p]) : { whole: true };
  const startEarly = () => { const j = runJob({ type: 'check', ...job, quad: firstQuad }); j.catch(() => {}); return { key: keyOf(firstQuad), job: j }; };
  // (with the "blurry part" look switched on, that look comes first: the sofer is waiting for it on the frame page)
  let early = setts.parts ? null : startEarly();
  // the photo first, with the green frame: the sofer moves it if it is wrong (and sees a blurry or dark part)
  const quad = await chooseFrame(img, w, h, { found, scan: fromScan, lines: (q) => { const p = lines(q); if (!early) early = startEarly(); return p; } });
  if (quad === 'back') { forget(); return; }
  if (!quad) { forget(); retakeAgain(fromScan); return; }
  show('busy', false);
  lap('frame chosen');
  let res;
  try {
    res = await (early && keyOf(quad) === early.key ? early.job : runJob({ type: 'check', ...job, quad }));
  } catch (err) {
    forget();
    alert(T('Something went wrong while checking:\n', 'משהו השתבש בבדיקה:\n') + err.message);
    show('home', false); return;
  }
  forget();
  lap('checked');
  res.rgba = new Uint8ClampedArray(res.rgba);
  // the full-resolution photo, for the big zoom of a marked place. A huge one (a whole scanner glass at 1200 dpi) is kept
  // at most about 30 million pixels: drawn whole, a weak graphics card shows it black.
  res.src = { img, scale, w, h };
  if (iw * ih > ZOOM_MAX_PIXELS) {
    const f = Math.sqrt(ZOOM_MAX_PIXELS / (iw * ih));
    const z = document.createElement('canvas'); z.width = Math.round(iw * f); z.height = Math.round(ih * f);
    const zx = z.getContext('2d'); zx.imageSmoothingQuality = 'high'; zx.drawImage(img, 0, 0, z.width, z.height);
    res.src = { img: z, scale: scale / f, w, h };
  }
  if (fromScan) scanNotes(res, lastInput.dpi); // the notes speak of the scanner, not of a phone
  // not good enough to check (too blurry, too dark, no klaf, far too many unclear places): say so, save nothing
  if (res.retake) { showRetake(res, fromScan); return; }
  sortIssues(res.issues || [], (res.quality && res.quality.letterHeightPx) || 40);
  await addRuleNotes(res.issues || []);
  drawReport(res);
  // pieces that look like the bad cuts / unclear pictures the sofer showed: not to the review list; many of them → retake
  if (res.ok && res.samples) {
    const sp = await splitBadCuts(res.samples);
    res.samples = sp.samples; res.badCuts = sp.bad;
    if (sp.bad) {
      res.quality = res.quality || { warnings: [] }; res.quality.warnings = res.quality.warnings || [];
      const many = sp.bad >= Math.max(8, Math.round((res.stats ? res.stats.expected : 713) * 0.012));
      if (many) res.quality.warnings.unshift({ kind: 'badcut', note: T(`${sp.bad} pieces look like the bad cuts / unclear pictures you marked before. Part of the ${fromScan ? 'scan' : 'photo'} is probably not clear (blur, shadow, glare or a fold). It is better to ${fromScan ? 'scan it' : 'take the photo'} again.`, `${sp.bad} חלקים נראים כמו החיתוכים השגויים / התמונות הלא ברורות שסימנת בעבר. כנראה חלק ${fromScan ? 'מהסריקה' : 'מהתמונה'} לא ברור (טשטוש, צל, בוהק או קפל). עדיף ${fromScan ? 'לסרוק' : 'לצלם'} שוב.`) });
      else res.quality.warnings.push({ kind: 'badcut-few', note: T(`${sp.bad} pieces looked like bad cuts you marked before, so they were not added to "letters to check".`, `${sp.bad} חלקים נראו כמו חיתוכים שגויים שסימנת בעבר, ולכן לא נוספו ל"אותיות לבדיקה".`) });
    }
  }
  // keep the clean (straightened) photo; the circles are drawn again when it is shown
  const clean = document.createElement('canvas'); clean.width = res.w; clean.height = res.h;
  clean.getContext('2d').putImageData(new ImageData(res.rgba, res.w, res.h), 0, 0);
  const photo = await new Promise((r) => clean.toBlob(r, 'image/jpeg', 0.85));
  lap('photo packed');
  const t = state.mode === 'check' ? state.target : null;
  const scan = {
    uid: newUid(), date: Date.now(), mode: state.mode, stats: res.stats || null, issues: res.issues || [],
    quality: res.quality || null, w: res.w, h: res.h, photo,
    customerUid: t ? t.customer.uid : null, itemUid: t ? t.item.uid : null,
    customerName: t ? t.customer.name : null, itemName: t ? itemLabel(t.item) : null,
    letters: res.letters || [], letterH: res.letterH || null,
    style: { guess: res.style ? res.style.id : null, conf: res.style ? res.style.conf : 0, known: res.style ? res.style.known : [], chosen: res.style ? res.style.id : null },
    styleIssues: res.styleIssues || {}, metrics: res.metrics || null,
  };
  state.spotViews = res.spotViews || [];
  scan.level = levelOf(scan);
  const prevUid = t ? t.item.lastScanUid : null; // the last check of this same mezuzah
  // printed-copy warning: compare with earlier checks of other mezuzot on this phone (the PC compares with all)
  if (res.ok && scan.letters.length) {
    const others = (await db.all('scans')).filter((o) => o.letters && o.letters.length);
    const pc = printedCheck(scan, others, parseReference(state.refText));
    scan.printWarnings = pc.warnings.map((w) => ({ kind: w.kind, note: w.note, score: w.score }));
    res.quality = res.quality || { warnings: [] };
    for (const w of pc.warnings) res.quality.warnings.unshift({ kind: 'print', note: w.note });
  }
  lap('print check');
  const scanId = await db.add('scans', scan);
  scan.id = scanId; state.lastScan = scan;
  if (raw) keepRawScan(scan.uid, raw);
  lap('check saved');
  state.compare = null;
  if (t && res.ok) {
    // the item was checked today: the next check is due in N months
    let it = await C.recordCheck(t.item.uid, scan.uid, scan.date);
    // the job list: a mezuzah that is with the sofer is now checked
    if (it && it.job && it.job.state === 'here') it = await setJob(it, 'checked', false);
    t.item = it;
    await queueRecords([t.customer], [it]);
    // before / after: compare with the last check of the same mezuzah
    if (prevUid && prevUid !== scan.uid) {
      const prev = await loadScan(prevUid);
      if (prev && prev.letters) state.compare = { prev, cur: scan, result: compareScans(prev, scan, parseReference(state.refText)) };
    }
  }
  pruneHistory();
  // every checked photo adds its letters to the library automatically
  let learned = { sure: 0, unsure: 0, sureSamples: [] };
  if (res.ok) { learned = await addScanLetters(scanId, res.samples, scan.uid, scan.style.chosen); if (learned.sure) await styleSumsAdd(learned.sureSamples); }
  lap('letters saved');
  // the report first; the copy for the PC is prepared and sent right after it (now, or as soon as the PC can be reached)
  if (state.mode === 'learn') showLearned(res, learned);
  else { showReport(res, learned); if (res.ok) keepOpenCheck(scan, img, res, learned); }
  lap('report shown');
  queueScan(scan, photo, learned.sureSamples).then(() => { lap('queued for the PC'); runSync(); }).catch(() => {});
}

async function pruneHistory() {
  // keep the last 40 checks, and always the last check of every customer's mezuzah (for before / after)
  const keep = new Set((await db.all('items')).map((i) => i.lastScanUid).filter(Boolean));
  const scans = await db.all('scans');
  for (const s of scans.slice(0, Math.max(0, scans.length - 40))) if (!keep.has(s.uid)) await db.del('scans', s.id);
}

/** A past check: from this phone, or else from the PC. */
async function loadScan(uid) {
  const local = (await db.all('scans')).find((s) => s.uid === uid);
  if (local && local.photo) return local;
  try {
    const ss = await getSettings();
    if (!ss.code) return null;
    const base = (ss.url || location.origin).replace(/\/+$/, '');
    const h = { headers: { 'x-pair-code': ss.code } };
    const meta = await (await fetch(`${base}/api/scans/${uid}`, h)).json();
    const photo = await (await fetch(`${base}/api/scans/${uid}/photo`, h)).blob();
    meta.letters = (meta.letters || []).map((l) => ({ ...l, fp: typeof l.fp === 'string' ? b64ToU8(l.fp) : l.fp }));
    return { ...meta, photo };
  } catch { return null; }
}

// ---------- result & certificate ----------
{ const st = document.createElement('style'); st.textContent = CERT_CSS; document.head.appendChild(st); }
for (const v of VERDICTS) {
  const l = document.createElement('label');
  l.innerHTML = `<input type="radio" name="verdict" value="${v.id}"><span><b dir="rtl"></b><br><span class="small"></span></span>`;
  l.querySelector('b').textContent = v.he; l.querySelector('.small').textContent = T(v.en, '');
  l.querySelector('input').onchange = certPreview;
  $('verdicts').appendChild(l);
}
$('certNotes').oninput = certPreview;
async function certData() {
  const scan = state.lastScan;
  const business = (await db.get('business')) || {};
  const verdict = (document.querySelector('input[name=verdict]:checked') || {}).value || null;
  let nextDate = null;
  if (scan.itemUid) { const it = await C.getItem(scan.itemUid); if (it) nextDate = C.nextDue(it); }
  return {
    business, customerName: scan.customerName || '', itemName: scan.itemName || '', date: scan.date, verdict,
    notes: $('certNotes').value.trim(), nextDate, number: scan.uid.slice(0, 8).toUpperCase(),
  };
}
async function certPreview() {
  const d = await certData();
  $('certPreview').innerHTML = certificateHTML(d);
  $('certNeedBiz').hidden = !!(d.business && d.business.name);
}
async function openCert() {
  const scan = state.lastScan; if (!scan) return;
  show('cert');
  $('certFor').textContent = `${scan.customerName ? `${scan.customerName} – ${scan.itemName}` : T('No customer', 'בלי לקוח')} · ${dateStr(scan.date)}`;
  for (const r of document.querySelectorAll('input[name=verdict]')) r.checked = !!(scan.result && scan.result.verdict === r.value);
  $('certNotes').value = (scan.result && scan.result.notes) || '';
  $('certMsg').textContent = scan.result ? `${T('Saved', 'נשמר')} ${dateTimeStr(scan.result.date)}` : '';
  $('sumBox').hidden = !scan.aiSummary; $('sumText').value = scan.aiSummary || ''; $('sumMsg').textContent = '';
  certPreview(); showReceipt();
}
$('certBtn').onclick = openCert;
/** The second bar on top of the report: the customer of this check, or "add to a new customer" for a check without one. */
function showCustBar() {
  const t = state.mode === 'check' ? state.target : null, b = $('custBar');
  b.hidden = state.mode !== 'check';
  b.classList.toggle('add', !t);
  b.textContent = t ? `👤 ${t.customer.name}${t.item ? ` – ${itemLabel(t.item)}` : ''}` : `➕ ${T('Add to a new customer', 'הוסף ללקוח חדש')}`;
}
$('custBar').onclick = async () => {
  const t = state.target;
  if (t) { openCustomer(t.customer.uid); return; }
  const scan = state.lastScan; if (!scan) return;
  const name = (prompt(T('Name of the new customer:', 'שם הלקוח החדש:'), '') || '').trim(); if (!name) return;
  const itemName = (prompt(T('Which mezuzah / door? (e.g. Front door)', 'איזו מזוזה / דלת? (למשל דלת כניסה)'), T('Front door', 'דלת כניסה')) || '').trim() || T('Mezuzah', 'מזוזה');
  const c = await C.saveCustomer({ name });
  let it = await C.saveItem({ customerUid: c.uid, name: itemName });
  // this check now belongs to the new customer: it counts as the mezuzah's check of today
  Object.assign(scan, { customerUid: c.uid, itemUid: it.uid, customerName: c.name, itemName: itemLabel(it) });
  await db.put('scans', scan);
  if (scan.stats) it = (await C.recordCheck(it.uid, scan.uid, scan.date)) || it;
  state.target = { customer: c, item: it };
  await queueRecords([c], [it]);
  await queueScanUpdate(scan.uid, { customerUid: c.uid, itemUid: it.uid, customerName: c.name, itemName: scan.itemName });
  runSync();
  showCustBar();
  $('forLine').textContent = `${T('For', 'עבור')}: ${c.name} – ${it.name} · ${dateStr(scan.date)}`;
};
async function saveResult() {
  const d = await certData();
  if (!d.verdict) { alert(T('Please choose the result first.', 'נא לבחור קודם את התוצאה.')); return false; }
  const scan = state.lastScan;
  scan.result = { verdict: d.verdict, notes: d.notes, date: Date.now(), business: d.business };
  await db.put('scans', scan);
  await queueResult(scan.uid, scan.result);
  runSync();
  $('certMsg').textContent = `${T('Saved', 'נשמר')} ${dateTimeStr(scan.result.date)}`;
  if (scan.itemUid) { const it = await C.getItem(scan.itemUid); if (it && it.job && ['here', 'checked'].includes(it.job.state)) await setJob(it, 'ready', false); }
  await finishOpenCheck(scan);
  return true;
}
$('certSave').onclick = saveResult;
$('certPrint').onclick = async () => { if (!(await saveResult())) return; printCertificate(certificateHTML(await certData())); };

// Melechet Sofer (and any other app): share a ready text, or copy it.
$('certShare').onclick = async () => {
  const scan = state.lastScan, d = await certData();
  const text = checkSummaryText({ ...scan, result: scan.result || (d.verdict ? { verdict: d.verdict, notes: d.notes } : null), nextDate: d.nextDate, business: d.business });
  try {
    if (navigator.share) { await navigator.share({ title: T('Mezuzah check', 'בדיקת מזוזה'), text }); $('certMsg').textContent = T('Shared.', 'שותף.'); return; }
  } catch (e) { if (e && e.name === 'AbortError') return; }
  try { await navigator.clipboard.writeText(text); $('certMsg').textContent = T('Copied – paste it into the customer card in Melechet Sofer.', 'הועתק – הדבק בכרטיס הלקוח במלאכת סופר.'); }
  catch { prompt(T('Copy this text:', 'העתק את הטקסט:'), text); }
};

$('bizSave').onclick = async () => {
  await db.set('business', { name: $('bizName').value.trim(), sofer: $('bizSofer').value.trim(), phone: $('bizPhone').value.trim(), address: $('bizAddress').value.trim(), extra: $('bizExtra').value.trim() });
  $('bizSave').textContent = T('Saved ✓', 'נשמר ✓'); setTimeout(() => { $('bizSave').textContent = T('Save business details', 'שמור פרטי עסק'); }, 1500);
};

// ---------- before / after ----------
async function openCompare() {
  const cmp = state.compare; if (!cmp) return;
  show('compare');
  const { prev, cur, result } = cmp;
  $('cmpHead').textContent = T(`Last check ${dateStr(prev.date)} → this check ${dateStr(cur.date)}`, `בדיקה קודמת ${dateStr(prev.date)} ← בדיקה זו ${dateStr(cur.date)}`);
  const [pb, cb] = await Promise.all([createImageBitmap(prev.photo), createImageBitmap(cur.photo)]);
  const whole = (cv, bmp, scan) => { cv.width = bmp.width; cv.height = bmp.height; const x = cv.getContext('2d'); x.drawImage(bmp, 0, 0); paintIssues(x, bmp.width, scan.issues || []); };
  whole($('cmpOld'), pb, prev); whole($('cmpNew'), cb, cur);
  const list = $('cmpList'); list.innerHTML = '';
  if (!result.ok) { list.innerHTML = `<p class="small">${T('Too few letters were found in both photos to compare.', 'נמצאו מעט מדי אותיות בשתי התמונות כדי להשוות.')}</p>`; return; }
  if (!result.changes.length) list.innerHTML = `<p>${T(`No letter changed clearly since the last check (${result.common} letters compared). The sofer should still check the whole mezuzah.`, `אף אות לא השתנתה בבירור מאז הבדיקה הקודמת (הושוו ${result.common} אותיות). הסופר צריך בכל זאת לבדוק את כל המזוזה.`)}</p>`;
  const crop = (bmp, b) => {
    const c = document.createElement('canvas'); c.width = 120; c.height = 120;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, 120, 120);
    if (b) { const side = Math.max(b[2] - b[0], b[3] - b[1]) * 1.8 + 6, cx = (b[0] + b[2]) / 2, cy = (b[1] + b[3]) / 2; x.drawImage(bmp, cx - side / 2, cy - side / 2, side, side, 0, 0, 120, 120); }
    return c;
  };
  for (const ch of result.changes) {
    const row = document.createElement('div'); row.className = 'cmp-row';
    const pair = document.createElement('div'); pair.className = 'cmp-pair';
    const a = crop(pb, ch.old && ch.old.b), b = crop(cb, ch.now && ch.now.b);
    a.title = T('before', 'לפני'); b.title = T('now', 'עכשיו');
    pair.append(a, b);
    const note = document.createElement('div'); note.className = 'small'; note.textContent = ch.note;
    row.append(pair, note); list.appendChild(row);
  }
}
$('cmpBtn').onclick = openCompare;

// ---------- report ----------
let zoom = 1, current = null;
const WIDE = matchMedia('(min-width: 900px)'); // the places page: picture beside the list (a PC) or above one place (a phone)
function drawReport(res, sel = selK) {
  const cv = $('reportCanvas');
  cv.width = res.w; cv.height = res.h;
  const ctx = cv.getContext('2d');
  ctx.putImageData(new ImageData(res.rgba, res.w, res.h), 0, 0);
  if ($('showBoxes').checked) paintBoxes(ctx, res.w, res.boxes);
  paintIssues(ctx, res.w, res.issues, sel, catFilter ? inCat : null);
  return cv;
}

// ---------- kinds of places: tap a box under the picture to see only that kind ----------
const CATS = [
  ['missing', ['missing'], 'missing', 'חסרות'],
  ['extra', ['extra'], 'extra', 'עודפות'],
  ['touch', ['touch', 'bridge', 'leg', 'closed'], 'touching', 'נוגעות'],
  ['broken', ['broken', 'pieces', 'hole', 'thin'], 'broken / cracks', 'שבורות / סדקים'],
  ['shape', ['wrong', 'shape', 'style', 'retouch'], 'shape', 'צורה'],
  ['space', ['space'], 'spaces', 'רווחים'],
  ['taught', ['taught', 'rule'], 'like your answers', 'דומה לתשובות שלך'],
];
const catOf = (is) => (CATS.find((c) => c[1].includes(is.kind)) || ['other'])[0];
let catFilter = null;
const inCat = (is) => !okHidden(is) && (!catFilter || catOf(is) === catFilter);
/** The places shown now (all, or only the chosen kind), as indexes into current.issues. */
const shownIdx = () => (current && current.issues ? current.issues.map((is, k) => (inCat(is) ? k : -1)).filter((k) => k >= 0) : []);
function fillCatBar() {
  const bar = $('catBar'); bar.innerHTML = '';
  const issues = (current && current.issues) || [];
  const count = {}; for (const is of issues) { if (okHidden(is)) continue; const c = catOf(is); count[c] = (count[c] || 0) + 1; }
  if (catFilter && !count[catFilter]) catFilter = null;
  const cats = [...CATS, ['other', [], 'other', 'אחר']].filter((c) => count[c[0]]);
  bar.hidden = !cats.length; bar.classList.toggle('filtering', !!catFilter);
  for (const [id, , en, he] of cats) {
    const b = document.createElement('button'); b.type = 'button'; b.className = catFilter === id ? 'on' : '';
    b.innerHTML = `<b>${count[id]}</b><span></span>`; b.querySelector('span').textContent = T(en, he);
    b.setAttribute('aria-pressed', catFilter === id ? 'true' : 'false');
    b.onclick = () => { catFilter = catFilter === id ? null : id; applyCat(); };
    bar.appendChild(b);
  }
}
function applyCat() {
  fillCatBar();
  for (const [k, li] of [...$('issueList').children].entries()) if (current.issues[k]) li.hidden = !inCat(current.issues[k]);
  syncPlaces(); drawReport(current);
}

function showReport(res, learned) {
  current = res;
  show('report', false);
  showRecrop();
  const t = state.target;
  $('forLine').innerHTML = '';
  if (t) {
    const it = t.item;
    $('forLine').textContent = `${T('For', 'עבור')}: ${t.customer.name} – ${it.name} · ${dateStr(Date.now())} · ${T('next check about', 'הבדיקה הבאה בערך')} ${dateStr(C.addMonths(Date.now(), it.months || C.DEFAULT_MONTHS))}`;
  }
  showCustBar();
  stack.length = 0; stack.push('home'); saveNav();
  const q = res.quality || { warnings: [] };
  $('qualityBox').innerHTML = '';
  for (const w of q.warnings) {
    const d = document.createElement('div');
    d.className = `note ${w.kind === 'notext' || w.kind === 'print' ? 'bad' : 'warn'}`;
    d.textContent = `${w.kind === 'print' ? '🖨' : '⚠'} ${w.note}`;
    if (w.kind === 'badcut') { const b = document.createElement('button'); b.type = 'button'; b.className = 'primary'; b.textContent = T('📷 Take the photo again', '📷 צלם שוב'); b.onclick = () => startCapture(state.mode, true); d.appendChild(document.createElement('br')); d.appendChild(b); }
    $('qualityBox').appendChild(d);
  }
  const cmp = state.compare;
  $('cmpBtn').hidden = !cmp;
  if (cmp) $('cmpBtn').textContent = cmp.result.ok
    ? `🔍 ${T('Before / after', 'לפני / אחרי')}: ${cmp.result.changes.length ? T(`${cmp.result.changes.length} letter${cmp.result.changes.length > 1 ? 's' : ''} changed`, `${cmp.result.changes.length} אותיות השתנו`) : T('no clear change', 'אין שינוי ברור')} ${T('since', 'מאז')} ${dateStr(cmp.prev.date)}`
    : `🔍 ${T('Before / after', 'לפני / אחרי')} (${dateStr(cmp.prev.date)})`;
  if (!res.ok) { $('summary').innerHTML = ''; $('issueList').innerHTML = ''; selK = -1; syncPlaces(); updatePageBar(); setZoom(1); return; }
  const s = res.stats;
  const cell = (n, label, bad) => `<div class="${bad && n ? 'bad' : ''}"><b>${n}</b>${label}</div>`;
  $('summary').innerHTML = [
    cell(`${s.matched}/${s.expected}`, T('letters matched', 'אותיות הותאמו')), cell(res.issues.length, T('places to check', 'מקומות לבדיקה'), true),
    cell(s.missing, T('missing?', 'חסרות?'), true), cell(s.extra, T('extra?', 'עודפות?'), true), cell(s.touching, T('touching?', 'נוגעות?'), true), cell(s.broken, T('broken?', 'שבורות?'), true),
  ].join('') + `<div><b>${learned.sure}</b>${T(`learned (+${learned.unsure} to review)`, `נלמדו · ${learned.unsure} לבדיקה`)}</div>`;
  catFilter = null;
  $('showOk').checked = showOk;
  for (const is of res.issues || []) markOkLike(is);
  $('sortSel').value = sortMode;
  if (sortMode !== 'order') sortBy(res.issues || [], res);
  const nOk = (res.issues || []).filter((is) => is.okLike).length;
  $('showOkRow').hidden = !nOk;
  $('showOkN').textContent = nOk;
  showAiReport();
  showStyleBox();
  selK = -1; clearTimeout(nextTimer);
  $('repMore').open = false;
  explainSpots(res); showLevelBox(); fillIssueList(); fillCatBar();
  voiceStop(); showScribeBox(); showChanges();
  drawReport(res); // the klaf picture right away (also for a check opened again from the list)
  updatePageBar();
  setZoom(1);
  $('report').querySelector('.rep-side').scrollTop = 0;
}

// ---------- the suggested level (only a suggestion: the sofer decides) ----------
function levelOf(scan) {
  return suggestLevel({ issues: scan.issues || [], metrics: scan.metrics, ok: !!scan.stats, matched: scan.stats ? scan.stats.matched : 0, expected: scan.stats ? scan.stats.expected : 713, warnings: (scan.quality && scan.quality.warnings) || [] });
}
function showLevelBox() {
  const scan = state.lastScan, box = $('levelBox');
  if (!scan || !scan.level) { box.hidden = true; return; }
  const L = scan.level, lv = LEVELS[L.level];
  box.className = `level-box ${L.level}`; box.hidden = false;
  box.innerHTML = `<div class="small">${T('Suggested level', 'הצעת רמה')}</div><div class="lv"></div><ul></ul><div class="small good"></div>
    <div class="small">${T('Only a suggestion from the photo. The decision is always yours.', 'זו רק הצעה לפי התמונה. ההחלטה תמיד שלך.')}</div>`;
  box.querySelector('.lv').textContent = `${lv.icon} ${T(lv.en, lv.he)}`;
  const ul = box.querySelector('ul');
  for (const r of L.reasons) { const li = document.createElement('li'); li.textContent = r; ul.appendChild(li); }
  if (!L.reasons.length) ul.remove();
  box.querySelector('.good').textContent = L.good.length ? `✓ ${L.good.join(' · ')}` : '';
}
async function refreshLevel() {
  const scan = state.lastScan; if (!scan) return;
  scan.level = levelOf(scan);
  showLevelBox();
  await db.put('scans', scan);
  await queueScanUpdate(scan.uid, { level: scan.level, issues: scan.issues });
  runSync();
}

// ---------- ktav style: the app's guess, and the sofer's correction ----------
function showStyleBox() {
  const scan = state.lastScan, box = $('styleBox');
  if (!scan || !scan.style) { box.hidden = true; return; }
  box.hidden = false;
  const st = scan.style;
  const sure = st.chosen !== st.guess ? T('chosen by you', 'נבחר על ידך')
    : !st.guess ? T('could not be recognised yet – please choose', 'עוד לא ניתן לזהות – בחר בבקשה')
      : st.conf >= 0.7 ? T('the app is fairly sure', 'האפליקציה די בטוחה') : st.conf >= 0.35 ? T('a guess', 'ניחוש') : T('a weak guess – please check', 'ניחוש חלש – בדוק בבקשה');
  box.innerHTML = `<label>${T('Ktav', 'כתב')}: <select id="styleSel"></select></label> <span class="small"></span>
    <div class="small">${T('If the guess is wrong, choose the right style: the letters are then checked by that style and kept under it in the library.', 'אם הניחוש שגוי, בחר את הכתב הנכון: האותיות ייבדקו לפי הכתב הזה ויישמרו תחתיו בספרייה.')}${(st.known || []).length < 4 ? ' ' + T('Styles the app cannot tell yet are learned from the mezuzot you confirm.', 'כתבים שהאפליקציה עוד לא מזהה נלמדים מהמזוזות שאתה מאשר.') : ''}</div>`;
  box.querySelector('span.small').textContent = `(${sure})`;
  const sel = box.querySelector('select');
  if (!st.chosen) sel.innerHTML = `<option value="">${T('— choose —', '— בחר —')}</option>`;
  for (const x of STYLES) { const o = document.createElement('option'); o.value = x.id; o.textContent = T(x.en, x.he); sel.appendChild(o); }
  sel.value = st.chosen || '';
  sel.onchange = async () => {
    const id = sel.value; if (!id) return;
    const changed = st.guess && id !== st.guess;
    await setStyle(id);
    if (changed) askStyleWhy(scan, st.guess, id);
  };
  if (st.why) { const d = document.createElement('div'); d.className = 'small'; d.textContent = `💬 ${T('Your reason', 'הנימוק שלך')}: "${st.why}"`; box.appendChild(d); }
  getRules().then((rules) => {
    const rr = styleRules(rules, st.chosen || st.guess).slice(-3);
    if (!rr.length || box.hidden) return;
    const d = document.createElement('div'); d.className = 'small';
    d.textContent = `📏 ${T('Your rules for this ktav', 'הכללים שלך לכתב הזה')}: ${rr.map((r) => r.rule).join(' · ')}`;
    box.appendChild(d);
  });
  // what the sofer said before about this style
  styleNotes().then((notes) => {
    const mine = notes.filter((n) => n.style === (st.chosen || st.guess) && n.why && n.scanUid !== scan.uid).slice(-2);
    if (!mine.length || box.hidden) return;
    const d = document.createElement('div'); d.className = 'small';
    d.textContent = `📚 ${T('You explained before what makes it', 'הסברת בעבר מה הופך כתב ל')}${styleName(mine[0].style)}: ${mine.map((n) => `"${n.why}"`).join(' · ')}`;
    box.appendChild(d);
  });
}

// ---------- the sofer's own explanation (typing or voice), in a small box ----------
/** Opens the box; resolves with the text, or null when skipped. */
function askWhy({ title, text, past = '', value = '' }) {
  return new Promise((resolve) => {
    $('whyTitle').textContent = title; $('whyText').textContent = text;
    $('whyPast').hidden = !past; $('whyPast').textContent = past;
    const inp = $('whyInput'); inp.value = value; inp.placeholder = T('In your own words…', 'במילים שלך…');
    $('whyMic').hidden = !Speech;
    $('whyBox').hidden = false; setTimeout(() => inp.focus(), 50);
    const end = (v) => { if (rec && recStop) recStop(); $('whyBox').hidden = true; resolve(v); };
    $('whySave').onclick = () => end(inp.value.trim() || null);
    $('whySkip').onclick = $('whyClose').onclick = () => end(null);
    $('whyMic').onclick = () => listen(inp, $('whyMic'), () => {});
  });
}
const styleNotes = async () => (await db.get('styleNotes')) || [];
/** The sofer changed the app's ktav guess: ask what makes it his choice, keep it, and learn from it. */
async function askStyleWhy(scan, from, to) {
  const why = await askWhy({
    title: T(`Why ${styleName(to)} and not ${styleName(from)}?`, `למה ${styleName(to)} ולא ${styleName(from)}?`),
    text: T(`The app thought this is ${styleName(from)}. What in the letters shows that it is ${styleName(to)}? (for example: the shape of the shin, the tzadi, the alef…) Your words are saved and used to learn.`,
      `האפליקציה חשבה שזה ${styleName(from)}. מה באותיות מראה שזה ${styleName(to)}? (למשל: צורת השי"ן, הצד"י, האל"ף…) המילים שלך נשמרות ומשמשות ללמידה.`),
    value: (scan.style && scan.style.why) || '',
  });
  if (!why) return;
  scan.style.why = why.slice(0, 600);
  const notes = (await styleNotes()).filter((n) => n.scanUid !== scan.uid);
  notes.push({ scanUid: scan.uid, from, style: to, why: scan.style.why, date: Date.now() });
  await db.set('styleNotes', notes.slice(-300));
  await db.put('scans', scan);
  await queueScanUpdate(scan.uid, { style: to, styleWhy: scan.style.why, styleFrom: from });
  runSync();
  showStyleBox();
  const heName = (id) => (STYLES.find((x) => x.id === id) || {}).he || id;
  // Qwen gets the picture too: the letters the sofer spoke about, as they are written in this mezuzah
  const said = lettersSaid(scan.style.why);
  learnFromWords({ kind: 'style', from, to, fromName: heName(from), toName: heName(to), why: scan.style.why, scanUid: scan.uid, key: `style:${scan.uid}`,
    image: lettersImage(current, said.length ? said : ['א', 'ש', 'צ', 'ע', 'ל', 'מ'], said.length ? 2 : 1), shown: said });
}
/** The letters a sentence speaks about: by their names (שי״ן, צדי, אלף…) or as a single letter ("ה־ש", "האות ל"). */
function lettersSaid(text) {
  const NAMES = { אלף: 'א', בית: 'ב', גימל: 'ג', דלת: 'ד', הא: 'ה', הי: 'ה', וו: 'ו', ואו: 'ו', זין: 'ז', חית: 'ח', טית: 'ט', יוד: 'י', כף: 'כ', למד: 'ל', מם: 'מ', נון: 'נ', סמך: 'ס', עין: 'ע', פא: 'פ', פה: 'פ', צדי: 'צ', צדיק: 'צ', קוף: 'ק', ריש: 'ר', שין: 'ש', תו: 'ת', תיו: 'ת' };
  const out = [];
  const words = String(text || '').replace(/["״׳'`]/g, '').split(/[^\u05d0-\u05ea]+/).filter(Boolean);
  for (const w0 of words) {
    const w = w0.replace(/^(וה|שה|וב|ול|ה|ו|ב|ל|ש|כ|מ)(?=.{2,})/, ''); // "השין", "ובצדי"
    const L = NAMES[w0] || NAMES[w] || (w0.length === 1 ? w0 : w0.length === 2 && 'הבלו'.includes(w0[0]) ? w0[1] : null);
    if (L && !out.includes(L)) out.push(L);
  }
  return out.slice(0, 4);
}
/** A small sheet with examples of some letters as they are written in this check (a picture for Qwen). */
function lettersImage(res, letters, per = 2, S = 96) {
  try {
    if (!res || !res.boxes || !res.boxes.length || !res.rgba) return null;
    if (!res.cleanCv) { res.cleanCv = document.createElement('canvas'); res.cleanCv.width = res.w; res.cleanCv.height = res.h; res.cleanCv.getContext('2d').putImageData(new ImageData(res.rgba, res.w, res.h), 0, 0); }
    const picks = [];
    for (const L of letters) { const all = res.boxes.filter((b) => b.op === 'M' && b.ch === L); for (let k = 0; k < Math.min(per, all.length); k++) picks.push(all[Math.floor(((k + 0.5) * all.length) / per)]); }
    if (!picks.length) return null;
    const cols = Math.min(picks.length, 4), rows = Math.ceil(picks.length / cols);
    const c = document.createElement('canvas'); c.width = cols * S; c.height = rows * S;
    const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, c.width, c.height);
    picks.forEach((p, i) => { const [x0, y0, x1, y1] = p.b, side = Math.max(x1 - x0, y1 - y0) * 1.5 + 6; x.drawImage(cropSquare(res.cleanCv, (x0 + x1) / 2, (y0 + y1) / 2, side, S), (i % cols) * S, Math.floor(i / cols) * S); });
    return jpeg64(c);
  } catch { return null; }
}
async function setStyle(id) {
  const scan = state.lastScan; if (!scan || !id) return;
  scan.style.chosen = id;
  // the letters are checked by the chosen style's shapes
  const keep = scan.issues.filter((is) => is.kind !== 'style');
  const add = ((scan.styleIssues || {})[id] || []).filter((is) => !keep.some((o) => o.li === is.li));
  scan.issues.length = 0; scan.issues.push(...keep, ...add);
  sortIssues(scan.issues, scan.letterH || 40);
  if (current) current.issues = scan.issues;
  // the library keeps every style apart: re-label this mezuzah's letters
  for (const store of ['samples', 'review']) {
    const mine = [];
    await db.each(store, (it) => { if (it.scanUid === scan.uid && it.style !== id) { it.style = id; mine.push(it); } return true; });
    await db.putMany(store, mine);
  }
  await queueScanUpdate(scan.uid, { style: id });
  showStyleBox(); drawReport(current); fillIssueList();
  await refreshLevel();
}

// ---------- the list of marked places, with the sofer's answer on each ----------
const VERDICT_BTNS = [['kosher', 'k', () => T('✓ Kosher', '✓ כשר')], ['pasul', 'p', () => T('✗ Not kosher', '✗ פסול')], ['mehudar', 'm', () => T('★ Mehudar problem', '★ בעיית הידור')]];
const Speech = typeof window !== 'undefined' ? (window.SpeechRecognition || window.webkitSpeechRecognition) : null;
function fillIssueList() {
  const res = current, list = $('issueList');
  list.innerHTML = '';
  $('answerHint').hidden = !res.issues.length;
  if (!res.issues.length) list.innerHTML = `<li class="empty">${T('No places were marked. The sofer should still check the whole mezuzah.', 'לא סומנו מקומות. הסופר צריך בכל זאת לבדוק את כל המזוזה.')}</li>`;
  res.issues.forEach((is, k) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="num">${k + 1}</span><span class="body"><span class="why"></span><span class="full"></span><span class="saved-note" hidden></span></span>
      <div class="answer"></div>`;
    li.querySelector('.why').textContent = is.why || '';
    li.querySelector('.full').textContent = is.note;
    { // where it is, by the text: line, the letter that must be here, the word
      const where = [is.line ? T(`line ${is.line}`, `שורה ${is.line}`) : '', is.expect && is.word ? T(`${is.expect} in "${is.word}"`, `ה־${is.expect} ב״${is.word}״`) : is.word || ''].filter(Boolean).join(' · ');
      if (where) { const w = document.createElement('span'); w.className = 'where'; w.textContent = where; li.querySelector('.body').prepend(w); }
      if (is.seen && is.expect) { li.classList.add('expect-miss'); const t = document.createElement('span'); t.className = 'expect-tag'; t.textContent = T(`should be ${is.expect}, looks like ${is.seen}`, `אמורה להיות ${is.expect}, נראית כמו ${is.seen}`); li.querySelector('.why').after(t); }
    }
    const prev = is.prevNote ?? is.taughtNote;
    const prevKind = is.prevKind ?? is.taughtKind;
    if (prev !== undefined) {
      const sn = li.querySelector('.saved-note'); sn.hidden = false;
      const kindTxt = prevKind === 'good' ? T('kosher', 'כשר') : prevKind === 'mehudar' ? T('mehudar problem', 'בעיית הידור') : T('not kosher', 'פסול');
      sn.textContent = `💬 ${T('You answered a similar place before', 'ענית על מקום דומה בעבר')}: ${kindTxt}${prev ? ` – "${prev}"` : ''}`;
    }
    if (is.okLike) li.classList.add('ok-like');
    li._is = is;
    const aw = document.createElement('span'); aw.className = 'ai-why'; li.querySelector('.body').appendChild(aw);
    showAiWhy(li, is);
    for (const r of is.rules || []) {
      const rn = document.createElement('span'); rn.className = `rule-note${r.verdict === 'kosher' ? ' ok' : ''}`;
      rn.textContent = `${r.verdict === 'kosher' ? '✓' : '📏'} ${T('Your rule', 'כלל שלך')}${r.verdict === 'kosher' ? T(' (kosher)', ' (כשר)') : ''}: ${r.rule}${r.lookAt ? ` – ${r.lookAt}` : ''}${r.src ? ` (📖 ${sourceText(r.src)})` : ''}`;
      li.querySelector('.body').appendChild(rn);
    }
    li.querySelector('.body').onclick = () => focusIssue(k);
    li.querySelector('.num').onclick = () => focusIssue(k);
    const ans = li.querySelector('.answer');
    const a = is.answer || {};
    for (const [v, cls, label] of VERDICT_BTNS) {
      const b = document.createElement('button'); b.type = 'button'; b.className = `${cls}${a.verdict === v ? ' on' : ''}`; b.textContent = label();
      b.onclick = (e) => { e.stopPropagation(); saveAnswer(is, k, v, li); };
      ans.appendChild(b);
    }
    const inp = document.createElement('input'); inp.placeholder = T('Why? (in your own words)', 'למה? (במילים שלך)'); inp.value = a.why || ''; inp.maxLength = 280;
    inp.onclick = (e) => e.stopPropagation();
    inp.onchange = () => { if (is.answer) saveAnswer(is, k, is.answer.verdict, li, inp.value); };
    ans.appendChild(inp);
    if (Speech) {
      const mic = document.createElement('button'); mic.type = 'button'; mic.className = 'mic'; mic.textContent = '🎤'; mic.title = T('Speak (Hebrew)', 'דבר (עברית)');
      mic.onclick = (e) => { e.stopPropagation(); listen(inp, mic, () => { if (is.answer) saveAnswer(is, k, is.answer.verdict, li, inp.value); }); };
      ans.appendChild(mic);
    }
    const ok = document.createElement('span'); ok.className = 'ok-msg'; ans.appendChild(ok);
    { // the place big and sharp (the same box a second tap on the mark opens)
      const z = document.createElement('button'); z.type = 'button'; z.className = 'zoom-spot'; z.textContent = T('🔍 Big', '🔍 הגדלה');
      z.title = T('See this place big and sharp', 'לראות את המקום מוגדל וחד');
      z.onclick = (e) => { e.stopPropagation(); selK = k; syncPlaces(); drawReport(current); openSpot(k); };
      li.querySelector('.body').after(z);
    }
    for (const el of ans.querySelectorAll('input, .mic')) for (const ev of ['focus', 'pointerdown', 'input']) el.addEventListener(ev, () => clearTimeout(nextTimer)); // writing why: stay on this place
    li.hidden = !inCat(is);
    list.appendChild(li);
  });
  syncPlaces();
}
/**
 * The chosen place: its line in the list, its numbered button under the picture, the bottom bar.
 * On a phone only the chosen place is shown under the picture, so there is always one chosen (the first without an answer).
 */
function syncPlaces() {
  const issues = (current && current.issues) || [], ids = issues.length ? shownIdx() : [];
  if (!ids.includes(selK)) selK = ids.length ? (ids.find((k) => isRed(issues[k])) ?? ids[0]) : -1;
  for (const [i, li] of [...$('issueList').children].entries()) {
    li.classList.toggle('sel', i === selK && !!issues.length);
    const v = issues[i] && issues[i].answer && issues[i].answer.verdict;
    li.classList.toggle('ans-k', v === 'kosher'); li.classList.toggle('ans-p', v === 'pasul'); li.classList.toggle('ans-m', v === 'mehudar');
  }
  const bar = $('pillBar'); bar.innerHTML = ''; bar.hidden = !ids.length;
  for (const k of ids) {
    const is = issues[k], v = is.answer && is.answer.verdict;
    const b = document.createElement('button'); b.type = 'button';
    b.className = `pill${v ? ` ${v === 'kosher' ? 'k' : v === 'pasul' ? 'p' : 'm'}` : is.okLike ? ' okl' : ''}${k === selK ? ' on' : ''}`;
    b.textContent = `${k + 1}${v ? (v === 'kosher' ? '✓' : v === 'pasul' ? '✗' : '★') : ''}`;
    b.setAttribute('role', 'tab'); b.setAttribute('aria-selected', k === selK ? 'true' : 'false');
    b.setAttribute('aria-label', `${T('Place', 'מקום')} ${k + 1}${v ? `: ${VERDICT_HE[v]}` : ''}`);
    b.onclick = () => focusIssue(k);
    bar.appendChild(b);
  }
  const on = bar.querySelector('.on');
  if (on) { const r = on.getBoundingClientRect(), br = bar.getBoundingClientRect(); if (r.left < br.left || r.right > br.right || r.top < br.top || r.bottom > br.bottom) on.scrollIntoView({ block: 'nearest', inline: 'center' }); }
  const left = ids.filter((k) => isRed(issues[k])).length;
  const done = $('repDone'); done.hidden = !ids.length || left > 0;
  if (!done.hidden) done.textContent = T('✓ Every place has an answer. Now you can go to the result.', '✓ כל המקומות נענו. עכשיו אפשר לעבור לתוצאה.');
  showProblemPos();
}
/** After an answer: on to the next place that has no answer yet (a short moment later, so the saved answer is seen). */
let nextTimer = 0;
function nextUnanswered(k) {
  clearTimeout(nextTimer);
  const ids = shownIdx(), at = ids.indexOf(k);
  const j = [...ids.slice(at + 1), ...ids.slice(0, Math.max(0, at))].find((x) => isRed(current.issues[x]));
  if (j === undefined) return;
  const res = current;
  nextTimer = setTimeout(() => { if (current === res && !$('report').hidden && $('spotBox').hidden && selK === k && !rec) focusIssue(j); }, 900);
}
/**
 * Hebrew dictation into a text box (where the browser has speech recognition).
 * The microphone keeps listening until 4 seconds of silence (or until 🎤 is pressed again):
 *  - the clock starts only when the microphone is really open (not while the browser still asks for permission);
 *  - before the first word there are 10 seconds to start speaking;
 *  - when the browser closes the microphone by itself in the middle (a pause, a network hiccup, the iPhone), it is opened again.
 */
let rec = null;
const SILENCE_MS = 4000; // the microphone stops only after this much silence (or when 🎤 is pressed again)
const FIRST_MS = 10000;  // time to start speaking after the microphone opened
let recStop = null;
function listen(inp, btn, done) {
  if (rec) { recStop(); return; }
  let stopped = false, opened = 0, lastSound = 0, spoke = false, watch = 0, fails = 0;
  let before = inp.value ? `${inp.value.replace(/\s+$/, '')} ` : '';
  const st = document.createElement('span'); st.className = 'mic-st small'; st.setAttribute('aria-live', 'polite'); btn.after(st);
  const say = (t) => { st.textContent = t; };
  const finish = () => { clearInterval(watch); btn.classList.remove('rec'); st.remove(); rec = null; recStop = null; inp.value = inp.value.replace(/\s+$/, ''); done(); };
  recStop = () => { stopped = true; clearInterval(watch); try { rec.stop(); } catch { finish(); } };
  const sound = () => { lastSound = Date.now(); };
  // every quarter second: has it been quiet long enough?
  watch = setInterval(() => {
    if (stopped || !opened) return; // not open yet: the clock has not started
    const now = Date.now();
    if (spoke ? now - lastSound >= SILENCE_MS : now - opened >= FIRST_MS) recStop();
  }, 250);
  const start = () => {
    const r = new Speech(); r.lang = 'he-IL'; r.interimResults = true; r.continuous = true;
    r.onaudiostart = () => { if (!opened) { opened = Date.now(); lastSound = opened; say(T('Listening… (stops after 4 seconds of silence)', 'מקשיב… (נעצר אחרי 4 שניות שקט)')); } };
    r.onresult = (e) => {
      const t = [...e.results].map((x) => x[0].transcript.trim()).filter(Boolean).join(' ');
      if (t) { inp.value = before + t; spoke = true; fails = 0; }
      sound();
    };
    r.onspeechstart = sound; r.onsoundstart = sound;
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        stopped = true;
        alert(T('The microphone is not allowed here. Allow the microphone for this site – or use the microphone of the keyboard (on an iPhone app from the home screen, only the keyboard microphone works).',
          'אין כאן הרשאה למיקרופון. אשר את המיקרופון לאתר הזה – או השתמש במיקרופון של המקלדת (באייפון, באפליקציה ממסך הבית, עובד רק המיקרופון של המקלדת).'));
      } else if (e.error === 'audio-capture') { stopped = true; alert(T('No microphone was found on this device.', 'לא נמצא מיקרופון במכשיר הזה.')); }
      else if (e.error === 'network') { fails += 2; say(T('No internet for speech – trying again…', 'אין אינטרנט לזיהוי הדיבור – מנסה שוב…')); }
    };
    // the browser closed the microphone by itself: open it again, until there were 4 seconds of silence
    r.onend = () => {
      const now = Date.now();
      const more = !stopped && fails < 6 && (!opened || (spoke ? now - lastSound < SILENCE_MS : now - opened < FIRST_MS));
      if (!more) { finish(); return; }
      fails++;
      before = inp.value ? `${inp.value.replace(/\s+$/, '')} ` : '';
      const again = () => { if (stopped) { finish(); return; } try { start(); } catch { finish(); } };
      setTimeout(again, 120); // a short breath: some browsers refuse to open again at once
    };
    rec = r; r.start();
  };
  btn.classList.add('rec'); say(T('Opening the microphone…', 'פותח את המיקרופון…'));
  try { start(); } catch { finish(); }
}
/** The sofer's answer on one place: kept with the check, in the spot memory (with the picture of the place), and as a training letter. */
async function saveAnswer(is, k, verdict, li, why, fromUndo = false) {
  const inp = li.querySelector('.answer input');
  const before = is.answer ? { ...is.answer } : null;
  is.answer = { verdict, why: (why ?? inp.value ?? '').trim().slice(0, 280), date: Date.now() };
  for (const b of li.querySelectorAll('.answer button:not(.mic)')) b.classList.toggle('on', b.className.split(' ')[0] === VERDICT_BTNS.find((x) => x[0] === verdict)[1]);
  const scan = state.lastScan;
  // the picture of the place + the answer → spot memory (next time a similar place is found, this explanation is shown)
  const sv = state.spotViews && is.sv !== undefined ? state.spotViews[is.sv] : null;
  const label = is.label || (sv && sv.label);
  if (sv && label && scan) {
    const rec = { uid: `${scan.uid}-${is.sv}`, label, zoom: sv.zoom, date: Date.now(), style: scan.style && scan.style.chosen,
      marks: [{ u: sv.u, v: sv.v, r: sv.r, kind: verdict === 'kosher' ? 'good' : verdict === 'pasul' ? 'problem' : 'mehudar', note: is.answer.why, verdict }] };
    await saveSpot(rec); await queueMarks(rec); spotsChanged();
  }
  // the words → the local AI, which makes a rule of them for later checks
  const key = scan ? `spot:${scan.uid}:${is.sv ?? `${Math.round(is.x)},${Math.round(is.y)}`}` : null;
  if (!fromUndo) { const after = { ...is.answer }; pushUndo({ label: T('answer', 'תשובה'), undo: () => restoreAnswer(is, before, key), redo: () => restoreAnswer(is, after, key) }); }
  if (!is.answer.why && fromUndo && key) await forgetKey(key);
  if (is.answer.why && scan) learnFromWords({ key, kind: 'spot', letter: label || null, verdict, why: is.answer.why, issueKind: is.kind, note: is.why || is.note || '', image: spotImage(current, is) || (sv ? viewPng(sv.zoom) : null), scanUid: scan.uid, place: k, halacha: is.aiSrc || null, asked: is.aiSrc ? is.aiWhy : null });
  // kosher = the letter is a good example of itself: it goes into the letter library (training the letter AI)
  if (verdict === 'kosher' && scan && is.li !== undefined && current.boxes && current.boxes[is.li]) {
    const b = current.boxes[is.li].b;
    const item = await db.find('review', (r) => r.scanUid === scan.uid && r.box && r.box.join() === b.join());
    if (item && (item.guess || label)) { const smp = await resolveReview(item, item.guess || label); if (smp) { is._lib = { uid: smp.uid, item }; await queueSamples([{ ...smp, scanUid: scan.uid }]); } }
  }
  drawReport(current, k);
  const okm = li.querySelector('.ok-msg'); okm.textContent = T('Saved ✓', 'נשמר ✓');
  syncPlaces();
  if (why === undefined && !fromUndo && !voice && k === selK) nextUnanswered(k); // a tap on an answer (not the words, not undo, not the voice reading)
  await refreshLevel();
}

function setZoom(z) {
  zoom = Math.max(1, Math.min(8, z));
  // 100% = the whole klaf fits in its box (width and height), no scrollbars; more = zoomed in (wheel, +, a place)
  const wrap = $('canvasWrap'), cv = $('reportCanvas');
  const W = wrap.clientWidth, H = wrap.clientHeight, a = cv.width / cv.height;
  const fit = W && H && cv.width > 300 ? Math.min(W, H * a) : 0;
  cv.style.width = fit ? `${Math.round(fit * zoom)}px` : `${zoom * 100}%`;
  wrap.classList.toggle('zoomed', zoom > 1.001);
  $('zoomLbl').textContent = `${Math.round(zoom * 100)}%`;
  $('canvasWrap').classList.toggle('can-drag', zoom > 1);
}
// drag the zoomed picture with the mouse (a finger scrolls it by itself)
let panDrag = null, panMoved = false;
$('canvasWrap').addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch' || e.button !== 0) return;
  const w = $('canvasWrap');
  panDrag = { x: e.clientX, y: e.clientY, sl: w.scrollLeft, st: w.scrollTop, id: e.pointerId }; panMoved = false;
});
window.addEventListener('pointermove', (e) => {
  if (!panDrag || e.pointerId !== panDrag.id) return;
  const dx = e.clientX - panDrag.x, dy = e.clientY - panDrag.y;
  if (!panMoved && Math.hypot(dx, dy) < 5) return;
  const w = $('canvasWrap');
  if (!panMoved) { panMoved = true; w.classList.add('dragging'); try { w.setPointerCapture(e.pointerId); } catch { /* ignore */ } }
  w.scrollLeft = panDrag.sl - dx; w.scrollTop = panDrag.st - dy;
  e.preventDefault();
});
const endPan = () => { if (!panDrag) return; panDrag = null; $('canvasWrap').classList.remove('dragging'); setTimeout(() => { panMoved = false; }, 0); };
window.addEventListener('pointerup', endPan); window.addEventListener('pointercancel', endPan);
$('canvasWrap').addEventListener('dragstart', (e) => e.preventDefault());
// the mouse wheel zooms the report picture in and out, around the point under the mouse
$('canvasWrap').addEventListener('wheel', (e) => {
  if (e.ctrlKey) return;
  e.preventDefault();
  const wrap = $('canvasWrap'), cv = $('reportCanvas'), r = cv.getBoundingClientRect();
  const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
  const mx = e.clientX - wrap.getBoundingClientRect().left, my = e.clientY - wrap.getBoundingClientRect().top;
  const step = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY;
  setZoom(zoom * Math.exp(-step * 0.002));
  wrap.scrollLeft = fx * cv.clientWidth - mx; wrap.scrollTop = fy * cv.clientHeight - my;
}, { passive: false });
$('zoomIn').onclick = () => setZoom(zoom * 1.5);
window.addEventListener('resize', () => { // still fits after the window changes, and the chosen place stays in the middle
  if ($('report').hidden) return;
  setZoom(zoom);
  const is = current && current.issues && current.issues[selK];
  if (is && zoom > 1) centerOn(is.x / current.w, is.y / current.h);
});
$('zoomOut').onclick = () => setZoom(zoom / 1.5);
$('zoomAll').onclick = () => setZoom(1);
$('showBoxes').onchange = () => current && drawReport(current);
$('showOk').onchange = async () => {
  showOk = $('showOk').checked; await db.set('showOk', showOk);
  if (current && current.issues) { if (catFilter) fillCatBar(); applyCat(); }
};
$('reportCanvas').addEventListener('dblclick', (e) => {
  const r = e.target.getBoundingClientRect(); const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
  setZoom(zoom >= 4 ? 1 : zoom * 2); centerOn(fx, fy);
});
function centerOn(fx, fy) {
  const wrap = $('canvasWrap'), cv = $('reportCanvas');
  wrap.scrollLeft = fx * cv.clientWidth - wrap.clientWidth / 2;
  wrap.scrollTop = fy * cv.clientHeight - wrap.clientHeight / 2;
}
// next / previous problem the app found (in the order of the list, only the kinds shown now)
function stepProblem(d) {
  if (!current || !current.issues) return;
  const ids = shownIdx(); if (!ids.length) return;
  const at = ids.indexOf(selK);
  const j = at < 0 ? (d > 0 ? 0 : ids.length - 1) : (at + d + ids.length) % ids.length;
  focusIssue(ids[j]);
}
function showProblemPos() {
  const ids = current && current.issues ? shownIdx() : [];
  const at = ids.indexOf(selK);
  const left = ids.filter((k) => isRed(current.issues[k])).length;
  $('probPos').innerHTML = ids.length ? `<b>${at >= 0 ? `${at + 1} / ${ids.length}` : T(`${ids.length} places`, `${ids.length} מקומות`)}</b><span>${left ? T(`${left} left`, left === 1 ? 'נשאר אחד' : `נשארו ${left}`) : T('all answered', 'הכול נענה')}</span>` : '';
  $('probPrev').disabled = $('probNext').disabled = ids.length < 2;
}
$('probNext').onclick = () => stepProblem(1);
$('probPrev').onclick = () => stepProblem(-1);
function focusIssue(k) {
  const is = current.issues[k];
  clearTimeout(nextTimer);
  selK = k; markPos(k);
  syncPlaces();
  drawReport(current, k);
  setZoom(Math.max(zoom, 3));
  centerOn(is.x / current.w, is.y / current.h);
  { // the line of this place: on a phone it is the only one shown (from its top); on a PC the list moves to it
    const side = $('report').querySelector('.rep-side'), li = $('issueList').children[k];
    if (WIDE.matches) { if (li) li.scrollIntoView({ block: 'nearest' }); } else side.scrollTop = 0;
  }
  if (is && isRed(is) && (!is.aiWhy || !is.aiLib) && !is.aiTried) explainSpots(current); // Qwen explains this place next
}

// ---------- big zoom of one marked place, from the full-resolution photo ----------
/** Where a point of the report picture (straightened klaf) is in the original full-resolution photo. */
function photoMap(res) {
  const src = res.src;
  if (!src || !src.img) return null;
  const q = res.quality || {}, klaf = q.klaf || {};
  const quad = klaf.quad || (res.w === src.w && res.h === src.h ? null : [[0, 0], [src.w, 0], [src.w, src.h], [0, src.h]]);
  const H = quad ? homography(quad, res.w, res.h) : null;
  const ang = ((q.angleDeg || 0) * Math.PI) / 180;
  const rot = Math.abs(ang) > 0.002, cs = Math.cos(ang), sn = Math.sin(ang), cx = res.w / 2, cy = res.h / 2;
  return (x, y) => {
    // 1. the letters were turned straight after the cut-out
    if (rot) { const dx = x - cx, dy = y - cy; x = cx + dx * cs - dy * sn; y = cy + dx * sn + dy * cs; }
    // 2. the cut-out (perspective) back to the photo as it was sent for checking
    if (H) { const [a, b, c, d, e, f, g, hh] = H, z = g * x + hh * y + 1; [x, y] = [(a * x + b * y + c) / z, (d * x + e * y + f) / z]; }
    // 3. that photo was made smaller from the original
    return [x / src.scale, y / src.scale];
  };
}
const spot = { k: -1, marks: true, size: 1 };
const SPOT_LETTERS = 8.5; // about 3 cm of a usual mezuzah klaf is this many letter heights
const SPOT_MIN_LETTERS = 0.5; // the deepest zoom: half a letter across the box (about 2 mm of the klaf)
const SPOT_MIN_SIZE = SPOT_MIN_LETTERS / SPOT_LETTERS;
function openSpot(k) {
  if (!current || !current.issues[k]) return;
  spot.k = k; spot.dx = spot.dy = 0; selK = k; markPos(k); clearTimeout(nextTimer);
  $('spotBox').hidden = false; document.body.classList.add('no-scroll');
  spot.fitK = -1;
  drawSpot();
}
function closeSpot() { $('spotBox').hidden = true; document.body.classList.remove('no-scroll'); }
/**
 * The big zoom keeps its old look (a box: title, the picture, the buttons under it), and everything fits on the screen
 * at once: the picture is as big as the height left by the texts and buttons allows, and the box is as wide as it.
 */
function fitSpot() {
  const box = $('spotBox'), card = box.firstElementChild, cv = $('spotCanvas');
  if (box.hidden) return;
  const bs = getComputedStyle(box), cs = getComputedStyle(card);
  const padY = parseFloat(bs.paddingTop) + parseFloat(bs.paddingBottom);
  const padX = parseFloat(bs.paddingLeft) + parseFloat(bs.paddingRight);
  const cardX = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + parseFloat(cs.borderLeftWidth) + parseFloat(cs.borderRightWidth);
  const maxW = Math.min(760, window.innerWidth - padX - 12) - cardX; // 12: the double frame around the box
  for (let i = 0; i < 3; i++) { // the buttons may wrap to another line when the box gets narrower: measure again
    const other = card.offsetHeight - cv.offsetHeight;
    const w = Math.floor(Math.max(150, Math.min(maxW, window.innerHeight - padY - 12 - other)));
    cv.style.width = cv.style.height = `${w}px`;
    card.style.width = `${Math.min(maxW, Math.max(w, 340)) + cardX}px`;
    card.style.maxWidth = '100%';
  }
}
window.addEventListener('resize', () => { if (!$('spotBox').hidden) { fitSpot(); drawSpot(); } });
function drawSpot() {
  const res = current, is = res.issues[spot.k];
  const n = res.issues.length, ids = shownIdx(), at = ids.indexOf(spot.k);
  const cat = catFilter && [...CATS, ['other', [], 'other', 'אחר']].find((c) => c[0] === catFilter);
  $('spotTitle').textContent = cat && at >= 0
    ? `${T('Place', 'מקום')} ${spot.k + 1} · ${at + 1} ${T('of', 'מתוך')} ${ids.length} ${T(cat[2], cat[3])}`
    : `${T('Place', 'מקום')} ${spot.k + 1} ${T('of', 'מתוך')} ${n}`;
  $('spotWhy').textContent = (is.why || is.note || '') + (is.aiWhy ? `\n🤖 ${is.aiWhy}` : '');
  $('spotSrc').hidden = !(is.aiWhy && is.aiSrc); // the book's words, in their own place (no-finals: never changed)
  $('spotSrc').textContent = is.aiWhy && is.aiSrc ? `📖 ${sourceText(is.aiSrc)}: «${is.aiSrc.text}»` : '';
  $('spotWhy').classList.toggle('ok', !!is.okLike && (!is.answer || is.answer.verdict === 'kosher'));
  const okNote = is.okLike ? [...(is.rules || []).filter((r) => r.verdict === 'kosher').map((r) => r.rule), ...((is.prevKind ?? is.taughtKind) === 'good' && (is.prevNote ?? is.taughtNote) ? [is.prevNote ?? is.taughtNote] : [])] : [];
  $('spotOk').hidden = !okNote.length;
  $('spotOk').textContent = okNote.length ? `✓ ${T('You said a place like this is kosher', 'אמרת שמקום כזה כשר')}: ${okNote.join(' · ')}` : '';
  $('spotMarks').textContent = spot.marks ? T('🙈 Hide the mark', '🙈 הסתר את הסימון') : T('👁 Show the mark', '👁 הצג את הסימון');
  $('spotMarks').setAttribute('aria-pressed', spot.marks ? 'false' : 'true');
  $('spotPrev').disabled = at <= 0; $('spotNext').disabled = at < 0 || at >= ids.length - 1;
  if (spot.fitK !== spot.k) { spot.fitK = spot.k; fitSpot(); } // another place: other texts above the picture
  const cv = $('spotCanvas');
  const css = cv.clientWidth || 360;
  const S = Math.min(2048, Math.round(css * (window.devicePixelRatio || 1)));
  if (cv.width !== S) { cv.width = S; cv.height = S; }
  const ctx = cv.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#ddd'; ctx.fillRect(0, 0, S, S);
  const px = (is.px ?? is.x) + (spot.dx || 0), py = (is.py ?? is.y) + (spot.dy || 0);
  const lh = res.letterH || (res.quality && res.quality.letterHeightPx) || 40;
  const side = Math.max(SPOT_MIN_LETTERS * lh, SPOT_LETTERS * lh * spot.size); // report pixels shown across the box
  const k = S / side; // canvas pixels per report pixel
  const toC = (x, y) => [(x - px) * k + S / 2, (y - py) * k + S / 2];
  paintAround(ctx, S, res, px, py, side);
  { const cm = 3 * spot.size, txt = cm < 1 ? [`${Math.round(cm * 10)} mm`, `${Math.round(cm * 10)} מ״מ`] : [`${Math.round(cm * 10) / 10} cm`, `${Math.round(cm * 10) / 10} ס״מ`]; $('spotScale').textContent = T(`≈ ${txt[0]} of the klaf`, `≈ ${txt[1]} מהקלף`); }
  if (spot.marks) paintSpotMarks(ctx, res.issues, spot.k, toC, k, S);
  spot.k2 = k / S * cv.clientWidth; // screen pixels per report pixel (for dragging)
  spot.cx = px; spot.cy = py; // the report point in the middle of the box (for tapping another circle)
  cv.classList.add('can-drag');
}
// drag the big zoom with the mouse or a finger, to look around the place
let spotDrag = null;
$('spotCanvas').addEventListener('pointerdown', (e) => {
  if (e.button !== 0 && e.pointerType === 'mouse') return;
  spotDrag = { x: e.clientX, y: e.clientY, dx: spot.dx || 0, dy: spot.dy || 0, id: e.pointerId };
  try { $('spotCanvas').setPointerCapture(e.pointerId); } catch { /* ignore */ }
  $('spotCanvas').classList.add('dragging'); e.preventDefault();
});
$('spotCanvas').addEventListener('pointermove', (e) => {
  if (!spotDrag || e.pointerId !== spotDrag.id || !spot.k2) return;
  spot.dx = spotDrag.dx - (e.clientX - spotDrag.x) / spot.k2;
  spot.dy = spotDrag.dy - (e.clientY - spotDrag.y) / spot.k2;
  if (!spotDrag.raf) spotDrag.raf = requestAnimationFrame(() => { if (spotDrag) spotDrag.raf = 0; drawSpot(); });
});
const endSpotDrag = () => { spotDrag = null; $('spotCanvas').classList.remove('dragging'); };
/** Another place's circle seen inside the big zoom (or -1) at a tap. */
function spotIssueAt(e) {
  if (!spot.marks || !spot.k2 || !current) return -1;
  const r = $('spotCanvas').getBoundingClientRect();
  const x = spot.cx + (e.clientX - r.left - r.width / 2) / spot.k2, y = spot.cy + (e.clientY - r.top - r.height / 2) / spot.k2;
  const tol = 16 / spot.k2; // a finger's width, in report pixels
  let best = -1, bd = Infinity;
  current.issues.forEach((is, i) => {
    if (i === spot.k || !inCat(is)) return;
    const c = Math.hypot(x - is.x, y - is.y);
    const d = Math.min(c < is.r ? 0 : c - is.r, Math.hypot(x - (is.px ?? is.x), y - (is.py ?? is.y)));
    if (d < tol && d < bd) { bd = d; best = i; }
  });
  return best;
}
$('spotCanvas').addEventListener('pointerup', (e) => {
  const d = spotDrag; endSpotDrag();
  if (!d || Math.hypot(e.clientX - d.x, e.clientY - d.y) > 6) return; // a drag, not a tap
  const k = spotIssueAt(e);
  if (k >= 0) jumpSpot(k);
});
$('spotCanvas').addEventListener('pointermove', (e) => { if (!spotDrag && e.pointerType === 'mouse') $('spotCanvas').classList.toggle('on-mark', spotIssueAt(e) >= 0); });
$('spotCanvas').addEventListener('pointercancel', endSpotDrag);
/** Paint the photo around (px, py) of the report picture onto a square canvas of S pixels that shows `side` report pixels. */
function paintAround(ctx, S, res, px, py, side) {
  const lh = res.letterH || (res.quality && res.quality.letterHeightPx) || 40;
  const k = S / side;
  const map = photoMap(res);
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  if (map) {
    // the full-resolution photo, straightened around this place (the perspective is almost flat in 3 cm)
    const [ox, oy] = map(px, py), e = lh;
    const [ax, ay] = map(px + e, py), [bx, by] = map(px, py + e);
    const j = [(ax - ox) / e, (ay - oy) / e, (bx - ox) / e, (by - oy) / e]; // photo pixels per report pixel
    const det = j[0] * j[3] - j[1] * j[2];
    const m = [j[3] / det * k, -j[1] / det * k, -j[2] / det * k, j[0] / det * k]; // photo → canvas
    ctx.setTransform(m[0], m[1], m[2], m[3], S / 2 - (m[0] * ox + m[2] * oy), S / 2 - (m[1] * ox + m[3] * oy));
    ctx.drawImage(res.src.img, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);
  } else {
    // an older check: only the saved klaf picture is left
    if (!res.cleanCv) { res.cleanCv = document.createElement('canvas'); res.cleanCv.width = res.w; res.cleanCv.height = res.h; res.cleanCv.getContext('2d').putImageData(new ImageData(res.rgba, res.w, res.h), 0, 0); }
    const [x0, y0] = [px - side / 2, py - side / 2];
    ctx.drawImage(res.cleanCv, x0, y0, side, side, 0, 0, S, S);
  }
}
/**
 * A small sharp picture of a marked place (the letter and its neighbours, the place in the middle) from the full photo,
 * as base64 JPEG for Qwen – so Qwen sees the letter itself, not only the words.
 */
function spotImage(res, is, S = 256) {
  try {
    const lh = res.letterH || (res.quality && res.quality.letterHeightPx) || 40;
    const c = document.createElement('canvas'); c.width = c.height = S;
    const ctx = c.getContext('2d'); ctx.fillStyle = '#ddd'; ctx.fillRect(0, 0, S, S);
    paintAround(ctx, S, res, is.px ?? is.x, is.py ?? is.y, 3.2 * lh);
    // four small red corners around the exact place (the middle): they show Qwen where to look, without covering the ink
    { const r = S * 0.17, l = S * 0.06; ctx.strokeStyle = '#e02020'; ctx.lineWidth = Math.max(2, S / 128); ctx.beginPath();
      for (const [sx, sy] of [[-1, -1], [1, -1], [1, 1], [-1, 1]]) { const x = S / 2 + sx * r, y = S / 2 + sy * r; ctx.moveTo(x - sx * l, y); ctx.lineTo(x, y); ctx.lineTo(x, y - sy * l); }
      ctx.stroke(); }
    return c.toDataURL('image/jpeg', 0.88).split(',')[1];
  } catch { return null; }
}
/** Thin marks for the big zoom: the letter, the exact place with an arrow, and the number. */
function paintSpotMarks(ctx, issues, sel, toC, k, S) {
  const u = S / 360; // about one screen pixel
  issues.forEach((is, i) => {
    if (!inCat(is)) return;
    const [cx, cy] = toC(is.x, is.y), r = is.r * k;
    if (cx < -r || cy < -r || cx > S + r || cy > S + r) return;
    const on = i === sel;
    const col = markColor(is);
    ctx.strokeStyle = col; ctx.fillStyle = col; ctx.globalAlpha = on ? 1 : 0.5;
    const [qx, qy] = toC(is.px ?? is.x, is.py ?? is.y);
    const exact = Math.hypot(qx - cx, qy - cy) > 1 || is.kind === 'hole' || is.kind === 'thin';
    ctx.lineWidth = (exact ? 1.2 : 2) * u; ctx.setLineDash(exact ? [5 * u, 4 * u] : []);
    ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke(); ctx.setLineDash([]);
    let tx = cx + r * 0.75, ty = cy - r * 0.75;
    if (exact) {
      const sr = Math.max(7 * u, r * 0.22);
      ctx.lineWidth = 2 * u; ctx.beginPath(); ctx.arc(qx, qy, sr, 0, Math.PI * 2); ctx.stroke();
      const L = Math.max(40 * u, r * 1.2), ax = qx + L * 0.7, ay = qy - L * 0.7, ex = qx + sr * 0.75, ey = qy - sr * 0.75;
      ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ex, ey); ctx.stroke();
      const hl = 9 * u, ang = Math.atan2(ey - ay, ex - ax);
      ctx.beginPath(); ctx.moveTo(ex, ey);
      ctx.lineTo(ex - hl * Math.cos(ang - 0.45), ey - hl * Math.sin(ang - 0.45));
      ctx.lineTo(ex - hl * Math.cos(ang + 0.45), ey - hl * Math.sin(ang + 0.45));
      ctx.closePath(); ctx.fill();
      tx = ax + 2 * u; ty = ay - 2 * u;
    }
    ctx.font = `bold ${16 * u}px system-ui, sans-serif`;
    ctx.lineWidth = 4 * u; ctx.strokeStyle = '#fff'; ctx.strokeText(String(i + 1), tx, ty);
    ctx.fillText(String(i + 1), tx, ty);
    ctx.globalAlpha = 1;
  });
}
/** Which marked place was tapped on the report picture (or -1). */
function issueAt(e) {
  const cv = $('reportCanvas'), r = cv.getBoundingClientRect();
  const f = current.w / r.width, x = (e.clientX - r.left) * f, y = (e.clientY - r.top) * f;
  const tol = 22 * f; // a finger's width
  let best = -1, bd = Infinity;
  current.issues.forEach((is, k) => {
    if (!inCat(is)) return;
    const d = Math.min(Math.hypot(x - is.x, y - is.y) - is.r, Math.hypot(x - (is.px ?? is.x), y - (is.py ?? is.y)), Math.hypot(x - (is.x + is.r * 0.9), y - (is.y - is.r * 0.9)));
    if (d < tol && d < bd) { bd = d; best = k; }
  });
  return best;
}
$('reportCanvas').addEventListener('click', (e) => {
  if (panMoved) return; // that was a drag, not a tap
  if (!current || !current.issues || !current.issues.length) return;
  const k = issueAt(e);
  if (k < 0) return;
  if (k === selK) openSpot(k); else focusIssue(k);
});
$('spotClose').onclick = closeSpot;
/** Close the big zoom and go back to this place's line in the list of places. */
$('spotToLine').onclick = () => {
  const k = spot.k;
  closeSpot();
  const li = $('issueList').children[k];
  if (!li) return;
  if (li.hidden) { catFilter = null; applyCat(); }
  selK = k; syncPlaces(); drawReport(current);
  li.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
  li.classList.add('flash'); setTimeout(() => li.classList.remove('flash'), 1600);
};
$('spotClose2').onclick = closeSpot;
$('spotBox').addEventListener('click', (e) => { if (e.target === $('spotBox')) closeSpot(); });
$('spotMarks').onclick = () => { spot.marks = !spot.marks; drawSpot(); };
/** The next / previous place of the kind shown now. */
function stepSpot(dir) {
  const ids = shownIdx(), at = ids.indexOf(spot.k), j = at + dir;
  if (at < 0 || j < 0 || j >= ids.length) return;
  jumpSpot(ids[j]);
}
/** Show another place in the big zoom (keeps the zoom size). */
function jumpSpot(k) {
  spot.k = k; spot.dx = spot.dy = 0; selK = spot.k; markPos(spot.k);
  syncPlaces(); drawReport(current, spot.k);
  drawSpot();
}
$('spotPrev').onclick = () => stepSpot(-1);
$('spotNext').onclick = () => stepSpot(1);
$('spotIn').onclick = () => { spot.size = Math.max(SPOT_MIN_SIZE, spot.size / 1.5); drawSpot(); };
$('spotOut').onclick = () => { spot.size = Math.min(3, spot.size * 1.5); drawSpot(); };
// the mouse wheel zooms in and out of the big zoom, around the point under the mouse
$('spotCanvas').addEventListener('wheel', (e) => {
  if (!current || !current.issues[spot.k]) return;
  e.preventDefault();
  const lh = current.letterH || (current.quality && current.quality.letterHeightPx) || 40;
  const sideOf = (sz) => Math.max(SPOT_MIN_LETTERS * lh, SPOT_LETTERS * lh * sz);
  const old = sideOf(spot.size);
  const step = e.deltaMode === 1 ? e.deltaY * 33 : e.deltaY; // lines → pixels
  spot.size = Math.min(3, Math.max(SPOT_MIN_SIZE, spot.size * Math.exp(step * 0.002)));
  const now = sideOf(spot.size);
  const r = e.currentTarget.getBoundingClientRect();
  const fx = (e.clientX - r.left) / r.width - 0.5, fy = (e.clientY - r.top) / r.height - 0.5;
  spot.dx = (spot.dx || 0) + fx * (old - now); spot.dy = (spot.dy || 0) + fy * (old - now);
  if (!spot.wheelRaf) spot.wheelRaf = requestAnimationFrame(() => { spot.wheelRaf = 0; drawSpot(); });
}, { passive: false });
document.addEventListener('keydown', (e) => {
  if ($('spotBox').hidden) return;
  if (e.key === 'Escape') closeSpot();
  else if (e.key === 'ArrowLeft') $('spotNext').click(); // Hebrew: the next one is to the left
  else if (e.key === 'ArrowRight') $('spotPrev').click();
  else if (e.key === ' ' || e.key === 'm') { e.preventDefault(); $('spotMarks').click(); }
});
window.addEventListener('resize', () => { if (!$('spotBox').hidden) drawSpot(); });

let retakeScan = false;
function showRetake(res, scan = false) {
  show('retake', false);
  updatePageBar();
  stack.length = 0; stack.push('home'); saveNav();
  retakeScan = scan;
  const w = (res.quality && res.quality.warnings && res.quality.warnings[0]) || {};
  $('retakeMsg').textContent = scan ? `🖨 ${w.note || T('Please scan again.', 'נא לסרוק שוב.')}` : `📷 ${w.note || T('Please take the photo again.', 'נא לצלם שוב.')}`;
  $('retakeTips').textContent = scan
    ? T('Nothing in this scan was checked or saved. Tips: the klaf flat on the glass with the writing facing down, the lid closed (or a white sheet over it). You can also go back to the frame and drag its corners to the corners of the klaf.', 'לא נבדק דבר בסריקה הזאת, וגם לא נשמר. טיפים: הקלף שטוח על הזכוכית והכתב פונה למטה, המכסה סגור (או דף לבן מעליו). אפשר גם לחזור למסגרת ולגרור את פינותיה לפינות הקלף.')
    : T('Nothing in this photo was checked or saved. Tips: klaf flat on a dark plain cloth, even light without glare, the phone straight above it, and the green frame around the klaf only.', 'לא נבדק דבר בתמונה הזאת, וגם לא נשמר. טיפים: קלף שטוח על בד כהה וחלק, אור אחיד בלי ברק, הטלפון ישר מעל הקלף, והמסגרת הירוקה סביב הקלף בלבד.');
  $('retakeGo').textContent = scan ? T('🖨 Scan again', '🖨 סרוק שוב') : T('📷 Take the photo again', '📷 צלם שוב');
  $('retakeFrame').hidden = !lastInput;
  const cv = $('retakeCanvas'); cv.width = res.w; cv.height = res.h;
  cv.getContext('2d').putImageData(new ImageData(res.rgba, res.w, res.h), 0, 0);
}
$('retakeGo').onclick = () => retakeAgain(retakeScan);
$('retakeFrame').onclick = () => backToFrame();
/** The same picture again, on the frame page (the sofer can drag the frame's corners to the klaf). */
function backToFrame() {
  const l = lastInput;
  if (!l) { show('home', false); return; }
  state.rawScan = l.raw; state.rawDpi = l.dpi;
  process(l.img);
}
/** "Again": the camera – or, after a scan, the scanner window again (the klaf is still on the glass). */
async function retakeAgain(scan) {
  if (!scan) { startCapture(state.mode, true); return; }
  if (state.mode === 'check') show('kind', false);
  else await startCapture(state.mode, true);
  openScanner();
}
/** The notes of a scan speak of the scanner: the phone notes (hold it still, add light, come closer) do not fit. */
function scanNotes(res, dpi) {
  const ws = res.quality && res.quality.warnings;
  if (!ws) return;
  const nums = (t) => (String(t || '').match(/\d+/g) || []).map(Number);
  const say = {
    dark: () => T('The scan is too dark. Close the scanner lid (or put a white sheet over the klaf) and scan again.', 'הסריקה חשוכה מדי. סגור את מכסה הסורק (או שים דף לבן מעל הקלף) וסרוק שוב.'),
    blur: () => T('The scan is too blurry to check. Lay the klaf flat against the glass, do not move the scanner while it scans, and scan again (600 dpi).', 'הסריקה מטושטשת מדי לבדיקה. הצמד את הקלף לזכוכית, אל תזיז את הסורק בזמן הסריקה, וסרוק שוב (600 dpi).'),
    turn: (w) => { const d = (String(w.note).match(/\d+(\.\d+)?/) || ['0'])[0]; return T(`The klaf lay turned ${d}° on the glass. It was straightened.`, `הקלף היה מסובב ${d}° על הזכוכית. הוא יושר.`); },
    tilt: () => T('The letters are bigger on one side: maybe the klaf is not flat against the glass. Press it flat and scan again.', 'האותיות גדולות יותר בצד אחד: אולי הקלף לא צמוד לזכוכית. הצמד אותו וסרוק שוב.'),
    small: () => T('The letters are small in the scan. Scan at 600 dpi.', 'האותיות קטנות בסריקה. סרוק ב־600 dpi.'),
    notext: () => T('No klaf or letters were found in the scan. Check that the klaf is on the glass with the writing facing down, and scan again.', 'לא נמצאו קלף או אותיות בסריקה. בדוק שהקלף על הזכוכית והכתב פונה למטה, וסרוק שוב.'),
    noklaf: () => T('The klaf was not found in the scan. Check that the whole klaf is on the glass with the writing facing down and scan again – or go back to the frame and drag its corners to the corners of the klaf.', 'הקלף לא נמצא בסריקה. בדוק שכל הקלף על הזכוכית והכתב פונה למטה וסרוק שוב – או חזור למסגרת וגרור את פינותיה לפינות הקלף.'),
    lowres: () => (dpi && dpi < 600
      ? T('Some strokes are too thin in this scan to check for cracks. Scan at 600 dpi.', 'חלק מהקווים דקים מדי בסריקה הזאת לבדיקת סדקים. סרוק ב־600 dpi.')
      : T('Some strokes are too thin to check for cracks by themselves. Look at them in the big zoom.', 'חלק מהקווים דקים מדי לבדיקת סדקים אוטומטית. הסתכל עליהם בהגדלה.')),
    notfound: (w) => { const [a, b] = nums(w.note); return T(`Only ${a} of ${b} letters could be read. Check that the whole klaf is on the glass, flat against it, and scan again – or go back to the frame and drag its corners to the klaf.`, `רק ${a} מתוך ${b} אותיות נקראו. בדוק שכל הקלף על הזכוכית וצמוד אליה, וסרוק שוב – או חזור למסגרת וגרור את פינותיה לקלף.`); },
    unclear: (w) => { const [n] = nums(w.note); return T(`The scan gave ${n} unclear places – too many to be real. Check that the klaf is flat against the glass and that only the klaf is inside the frame, and scan again.`, `הסריקה נתנה ${n} מקומות לא ברורים – יותר מדי מכדי שיהיו אמיתיים. בדוק שהקלף צמוד לזכוכית ושרק הקלף בתוך המסגרת, וסרוק שוב.`); },
  };
  for (const w of ws) if (say[w.kind]) w.note = say[w.kind](w);
}

function showLearned(res, learned) {
  show('learned', false);
  updatePageBar();
  stack.length = 0; stack.push('home'); saveNav();
  const q = (res.quality && res.quality.warnings) || [];
  $('learnSummary').innerHTML = (res.ok
    ? T(`<p><b>${learned.sure}</b> letters were matched to the text with high certainty and added to the library.</p>
       <p><b>${learned.unsure}</b> letters were not certain and wait in the review list.</p>`, `<p><b>${learned.sure}</b> אותיות הותאמו לנוסח בוודאות גבוהה ונוספו לספרייה.</p>
       <p><b>${learned.unsure}</b> אותיות לא היו ודאיות ומחכות ברשימת הבדיקה.</p>`)
    : `<p>${T('No letters could be read from this photo.', 'לא ניתן היה לקרוא אותיות מהתמונה הזאת.')}</p>`)
    + q.map((w) => `<div class="note warn">⚠ ${w.note}</div>`).join('');
}

// ---------- review ----------
let reviewItems = [], reviewSel = null, reviewLimit = 120;
function drawCrop(canvas, view) {
  const n = Math.round(Math.sqrt(view.length));
  canvas.width = n; canvas.height = n;
  const ctx = canvas.getContext('2d'); const im = ctx.createImageData(n, n);
  for (let i = 0; i < view.length; i++) { im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = view[i]; im.data[i * 4 + 3] = 255; }
  ctx.putImageData(im, 0, 0);
}
async function openReview() {
  reviewItems = await db.all('review', reviewLimit);
  const grid = $('reviewGrid'); grid.innerHTML = '';
  $('reviewPanel').hidden = true; reviewSel = null;
  if (!reviewItems.length) grid.innerHTML = `<p class="small">${T('Nothing to review. 👍', 'אין מה לבדוק. 👍')}</p>`;
  for (const it of reviewItems) {
    const cell = document.createElement('div'); cell.className = 'cell';
    const cv = document.createElement('canvas'); drawCrop(cv, it.view); cell.appendChild(cv);
    const g = document.createElement('span'); g.className = 'guess'; g.textContent = it.guess || '?'; if (/[ךםןףץ]/.test(it.guess || '')) g.classList.add('fin'); cell.appendChild(g);
    const ag = document.createElement('span'); ag.className = 'ai-guess'; cell.appendChild(ag); showAiGuess(cell, it);
    cell._it = it;
    cell.onclick = () => selectReview(it, cell);
    grid.appendChild(cell);
  }
  $('reviewMore').hidden = reviewItems.length < reviewLimit;
  guessReview();
}
$('reviewMore').onclick = () => { reviewLimit += 120; openReview(); };
function selectReview(it, cell) {
  reviewSel = { it, cell };
  for (const c of document.querySelectorAll('.review-grid .cell')) c.classList.toggle('sel', c === cell);
  showMarkCount();
  $('reviewGuess').textContent = it.guess ? (getLang() === 'he' ? it.guess : `${it.guess} (${LETTER_NAMES[it.guess]})`) : T('unknown', 'לא ידוע');
  $('reviewYesL').textContent = it.guess || '';
  $('reviewYes').hidden = !it.guess;
  showAiGuessPanel(it);
  $('reviewPanel').hidden = false;
}
async function decide(label) {
  if (!reviewSel) return;
  const { it, cell } = reviewSel;
  if (!label && it.marks && it.marks.length && !confirm(T('This letter has marked places. They are kept only when the letter is confirmed. Remove it anyway?', 'באות הזאת יש מקומות מסומנים. הם נשמרים רק כשמאשרים את האות. להסיר בכל זאת?'))) return;
  if (it.aiGuess) { const st = (await db.get('aiGuessStats')) || {}; const L = label || 'none'; st[L] = st[L] || { n: 0, wrong: 0 }; st[L].n++; if (it.aiGuess !== L) st[L].wrong++; await db.set('aiGuessStats', st); }
  const sample = await resolveReview(it, label);
  // "not a letter / bad cut": kept as an example, so later checks catch such pieces by themselves
  const bad = { uid: label ? null : await addBadCut(it) };
  pushUndo({ label: T('letter decision', 'החלטה על אות'), undo: async () => { await removeBadCut(bad.uid); bad.uid = null; await unResolve(it, sample); }, redo: async () => { const again = await resolveReview(it, label); if (again) Object.assign(sample || {}, again); if (!label) bad.uid = await addBadCut(it); if (!$('review').hidden) openReview(); } });
  if (sample) {
    await queueSamples([sample]);
    if (sample.spot) { await queueMarks(sample.spot); spotsChanged(); }
    clearTimeout(decide.t); decide.t = setTimeout(runSync, 5000);
  }
  const next = cell.nextElementSibling;
  cell.remove();
  reviewItems = reviewItems.filter((x) => x !== it);
  const nextItem = next && reviewItems.find((x, i) => $('reviewGrid').children[i] === next);
  if (next && nextItem) selectReview(nextItem, next); else { $('reviewPanel').hidden = true; reviewSel = null; }
}
// ---------- big letter view: mark places as good / problem ----------
let zoomKind = 'problem', zoomDrag = null;
function showMarkCount() {
  const n = (reviewSel && reviewSel.it.marks && reviewSel.it.marks.length) || 0;
  $('reviewMarkN').textContent = n; $('reviewMarkN').hidden = !n;
  if (reviewSel) { const c = $('reviewBig'); c.width = c.height = 192; paintMarks(c, reviewSel.it.zoom || reviewSel.it.view, reviewSel.it.marks || []); }
}
/** Draw a letter view big, with its marked places (numbered circles: red = problem, green = good). */
function paintMarks(canvas, view, marks, extra = null) {
  const n = Math.round(Math.sqrt(view.length));
  const small = document.createElement('canvas'); drawCrop(small, view);
  const W = canvas.width, ctx = canvas.getContext('2d');
  ctx.imageSmoothingEnabled = true; ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(small, 0, 0, n, n, 0, 0, W, W);
  const all = extra ? [...marks, extra] : marks;
  ctx.font = `bold ${Math.round(W / 20)}px system-ui, sans-serif`;
  all.forEach((m, k) => {
    const col = m.kind === 'good' ? '#138a13' : '#d00000';
    ctx.lineWidth = Math.max(2, W / 120); ctx.strokeStyle = col;
    ctx.beginPath(); ctx.arc(m.u * W, m.v * W, m.r * W, 0, Math.PI * 2); ctx.stroke();
    if (m === extra) return;
    const tx = m.u * W + m.r * W * 0.75, ty = m.v * W - m.r * W * 0.75;
    ctx.lineWidth = 4; ctx.strokeStyle = '#fff'; ctx.strokeText(String(k + 1), tx, ty);
    ctx.fillStyle = col; ctx.fillText(String(k + 1), tx, ty);
  });
}
function openZoom() {
  if (!reviewSel) return;
  const it = reviewSel.it;
  it.marks = it.marks || [];
  $('zoomTitle').textContent = it.guess ? T(`Letter ${it.guess} – mark places`, `האות ${it.guess} – סימון מקומות`) : T('Mark places', 'סימון מקומות');
  setZoomKind(zoomKind);
  drawZoom(); $('zoomBox').hidden = false;
}
function drawZoom(extra = null) { const it = reviewSel.it; paintMarks($('zoomCanvas'), it.zoom || it.view, it.marks, extra); renderZoomList(); }
function setZoomKind(k) { zoomKind = k; $('zkProblem').classList.toggle('sel', k === 'problem'); $('zkGood').classList.toggle('sel', k === 'good'); }
async function saveReviewMarks() { const it = reviewSel.it; await db.put('review', it); showMarkCount(); }
function renderZoomList() {
  const it = reviewSel.it, box = $('zoomList'); box.innerHTML = '';
  if (!it.marks.length) { box.innerHTML = `<div class="small">${T('No places marked yet.', 'עוד לא סומנו מקומות.')}</div>`; return; }
  it.marks.forEach((m, k) => {
    const row = document.createElement('div');
    row.innerHTML = `<span class="num ${m.kind}">${k + 1}</span>
      <select aria-label="${T('Kind', 'סוג')}"><option value="problem">⚠ ${T('Problem', 'בעיה')}</option><option value="good">✓ ${T('Good', 'תקין')}</option></select>
      <input maxlength="120" placeholder="${T('Note (optional), e.g. crack in the roof', 'הערה (לא חובה), למשל סדק בגג')}">
      <button type="button" aria-label="${T('Remove', 'הסר')}">🗑</button>`;
    const [sel, inp, del] = [row.querySelector('select'), row.querySelector('input'), row.querySelector('button')];
    sel.value = m.kind; inp.value = m.note || '';
    sel.onchange = () => { const was = m.kind, now = sel.value; m.kind = now; saveReviewMarks(); drawZoom(); pushUndo({ label: T('mark', 'סימון'), undo: () => markEdit(it, () => { m.kind = was; }), redo: () => markEdit(it, () => { m.kind = now; }) }); };
    inp.oninput = () => { m.note = inp.value.trim(); saveReviewMarks(); };
    del.onclick = () => { it.marks.splice(k, 1); saveReviewMarks(); drawZoom(); pushUndo({ label: T('mark', 'סימון'), undo: () => markEdit(it, () => { it.marks.splice(k, 0, m); }), redo: () => markEdit(it, () => { const i = it.marks.indexOf(m); if (i >= 0) it.marks.splice(i, 1); }) }); };
    box.appendChild(row);
  });
}
const zoomPos = (e) => { const r = $('zoomCanvas').getBoundingClientRect(); return { u: (e.clientX - r.left) / r.width, v: (e.clientY - r.top) / r.height }; };
const clampR = (r) => Math.min(0.25, Math.max(0.04, r));
$('zoomCanvas').addEventListener('pointerdown', (e) => {
  e.preventDefault(); try { $('zoomCanvas').setPointerCapture(e.pointerId); } catch { /* this pointer cannot be held: marking still works */ }
  const p = zoomPos(e); zoomDrag = { u: p.u, v: p.v, r: 0.07, moved: false, kind: zoomKind };
  drawZoom(zoomDrag);
});
$('zoomCanvas').addEventListener('pointermove', (e) => {
  if (!zoomDrag) return;
  const p = zoomPos(e); const d = Math.hypot(p.u - zoomDrag.u, p.v - zoomDrag.v);
  if (d > 0.03) { zoomDrag.moved = true; zoomDrag.r = clampR(d); }
  drawZoom(zoomDrag);
});
const endDrag = () => {
  if (!zoomDrag) return;
  const m = { u: Math.min(1, Math.max(0, zoomDrag.u)), v: Math.min(1, Math.max(0, zoomDrag.v)), r: zoomDrag.moved ? zoomDrag.r : 0.07, kind: zoomDrag.kind, note: '' };
  zoomDrag = null;
  const it = reviewSel.it;
  it.marks.push(m); saveReviewMarks(); drawZoom();
  pushUndo({ label: T('mark', 'סימון'), undo: () => markEdit(it, () => { const i = it.marks.indexOf(m); if (i >= 0) it.marks.splice(i, 1); }), redo: () => markEdit(it, () => { if (!it.marks.includes(m)) it.marks.push(m); }) });
};
$('zoomCanvas').addEventListener('pointerup', endDrag);
$('zoomCanvas').addEventListener('pointercancel', () => { zoomDrag = null; drawZoom(); });
$('reviewZoom').onclick = openZoom;
$('zkProblem').onclick = () => setZoomKind('problem');
$('zkGood').onclick = () => setZoomKind('good');
const closeZoom = () => { document.activeElement && document.activeElement.blur && document.activeElement.blur(); $('zoomBox').hidden = true; };
$('zoomClose').onclick = closeZoom; $('zoomDone').onclick = closeZoom;
$('zoomBox').onclick = (e) => { if (e.target === $('zoomBox')) closeZoom(); };

$('reviewYes').onclick = () => decide(reviewSel && reviewSel.it.guess);
$('reviewNot').onclick = () => decide(null);

// ---------- the full klaf this letter was taken from, with the letter marked ----------
async function openKlafOf(it) {
  const box = $('klafBox'), info = $('klafInfo'), msg = $('klafMsg'), near = $('klafNear'), full = $('klafFull');
  info.innerHTML = ''; msg.textContent = T('Loading the photo…', 'טוען את התמונה…'); near.hidden = full.hidden = true;
  box.hidden = false; document.body.classList.add('no-scroll'); box.scrollTop = 0;
  let scan = null;
  if (it.scanUid) scan = await loadScan(it.scanUid);
  if (!scan && it.scan != null) { const s = await db.getOne('scans', it.scan).catch(() => null); if (s && s.photo) scan = s; }
  const when = (scan && scan.date) || it.date;
  const rows = [];
  if (scan && scan.customerName) rows.push([T('Customer', 'לקוח'), scan.customerName]);
  else rows.push([T('Customer', 'לקוח'), scan && scan.mode === 'learn' ? T('none (learning photo)', 'אין (צילום למידה)') : T('not noted', 'לא נרשם')]);
  if (scan && scan.itemName) rows.push([T('Mezuzah', 'מזוזה'), scan.itemName]);
  const item = scan && scan.itemUid ? await C.getItem(scan.itemUid).catch(() => null) : null;
  const room = item ? [item.room, item.mark].filter(Boolean).join(' · ') : '';
  if (room) rows.push([T('Door / room', 'דלת / חדר'), room]);
  if (when) rows.push([T('Scanned', 'נסרק'), dateTimeStr(when)]);
  info.innerHTML = rows.map(([k, v]) => `<div><span>${escapeHtml(k)}</span><b>${escapeHtml(v)}</b></div>`).join('');
  if (!scan || !scan.photo) {
    msg.textContent = T('The photo of this klaf is no longer kept on this phone (the last 40 checks are kept), and it was not found on the PC.', 'התמונה של הקלף הזה כבר לא שמורה בטלפון (נשמרות 40 הבדיקות האחרונות), והיא לא נמצאה במחשב.');
    return;
  }
  const bmp = await createImageBitmap(scan.photo);
  const W = bmp.width, H = bmp.height;
  full.width = W; full.height = H;
  const ctx = full.getContext('2d'); ctx.drawImage(bmp, 0, 0);
  const b = it.box;
  if (!b) {
    msg.textContent = T('The place of this letter was not saved in this check, so it cannot be marked.', 'המקום של האות לא נשמר בבדיקה הזאת, ולכן אי אפשר לסמן אותה.');
    full.hidden = false; return;
  }
  // scale: the box is in the pixels of the straightened klaf; the photo may have been saved smaller (from the PC)
  const k = scan.w ? W / scan.w : 1;
  const cx = ((b[0] + b[2]) / 2) * k, cy = ((b[1] + b[3]) / 2) * k;
  const lh = Math.max(b[2] - b[0], b[3] - b[1], scan.letterH || 0) * k;
  const r = lh * 0.95, lw = Math.max(4, W / 220);
  // the rest of the klaf a little darker, the letter in a thick red circle with a pointer
  ctx.save(); ctx.fillStyle = 'rgba(30,25,20,.35)'; ctx.beginPath(); ctx.rect(0, 0, W, H); ctx.arc(cx, cy, r, 0, Math.PI * 2, true); ctx.fill('evenodd'); ctx.restore();
  ctx.strokeStyle = '#B3261E'; ctx.lineWidth = lw; ctx.beginPath(); ctx.arc(cx, cy, r, 0, Math.PI * 2); ctx.stroke();
  ctx.lineWidth = lw * 0.6; ctx.beginPath(); ctx.arc(cx, cy, r + lw * 2.2, 0, Math.PI * 2); ctx.stroke();
  const dir = cx > W / 2 ? -1 : 1, ax = cx + dir * (r + lw * 3), ay = cy;
  ctx.lineWidth = lw; ctx.beginPath(); ctx.moveTo(ax + dir * W * 0.12, ay); ctx.lineTo(ax, ay); ctx.stroke();
  ctx.fillStyle = '#B3261E'; ctx.beginPath(); ctx.moveTo(ax, ay); ctx.lineTo(ax + dir * lw * 4, ay - lw * 2.5); ctx.lineTo(ax + dir * lw * 4, ay + lw * 2.5); ctx.fill();
  // close-up: the letter with the letters around it
  const half = Math.max(lh * 3.2, 40), sx = Math.max(0, cx - half * 1.4), sy = Math.max(0, cy - half), sw = Math.min(W - sx, half * 2.8), sh = Math.min(H - sy, half * 2);
  const S = 560; near.width = S; near.height = Math.round((S * sh) / sw);
  const nx = near.getContext('2d'); nx.drawImage(bmp, sx, sy, sw, sh, 0, 0, near.width, near.height);
  const q = S / sw; nx.strokeStyle = '#B3261E'; nx.lineWidth = 3; nx.beginPath(); nx.arc((cx - sx) * q, (cy - sy) * q, r * q, 0, Math.PI * 2); nx.stroke();
  msg.textContent = T('Above: the letter with the letters around it. Below: the whole klaf – the letter is in the red circle.', 'למעלה: האות עם האותיות שסביבה. למטה: כל הקלף – האות בעיגול האדום.');
  near.hidden = full.hidden = false;
}
function closeKlaf() { $('klafBox').hidden = true; document.body.classList.remove('no-scroll'); }
$('reviewKlaf').onclick = () => { if (reviewSel) openKlafOf(reviewSel.it); };
$('klafClose').onclick = closeKlaf;
$('klafDone').onclick = closeKlaf;
$('klafBox').onclick = (e) => { if (e.target === $('klafBox')) closeKlaf(); };
document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !$('klafBox').hidden) closeKlaf(); });
for (const L of LETTERS) {
  const b = document.createElement('button'); b.textContent = L; b.title = LETTER_NAMES[L];
  b.onclick = () => decide(L);
  $('letterKeys').appendChild(b);
}

// ---------- library & model ----------
// ---------- the local AI (Qwen in Ollama): rules from the sofer's words ----------
/** Write the sofer's own rules next to the places they speak about (a warning to look at; the sofer decides). */
async function addRuleNotes(issues) {
  const rules = await getRules();
  for (const is of issues) {
    const rr = rulesFor(rules, is);
    if (rr.length) is.rules = rr.map((r) => ({ id: r.id, rule: r.rule, lookAt: r.lookAt, verdict: r.verdict, src: r.src || null }));
    markOkLike(is);
  }
}
/**
 * "Already kosher": the place matches only rules you made from a KOSHER answer, or looks like a place you answered kosher.
 * It is drawn green (not red), with your note. A rule or answer of not kosher / mehudar keeps it red.
 */
function markOkLike(is) {
  const rr = is.rules || [];
  const prev = is.prevKind ?? (is.kind === 'taught' ? is.taughtKind : undefined);
  const byRule = rr.length > 0 && rr.every((r) => r.verdict === 'kosher');
  const byPrev = prev === 'good' && !rr.some((r) => r.verdict !== 'kosher');
  is.okLike = byRule || byPrev;
}
let showOk = true; // the switch: show the green "already kosher" places, or hide them
const okHidden = (is) => !showOk && is.okLike && (!is.answer || is.answer.verdict === 'kosher');
function ruleMade(rule) {
  showAiLine(); if (!$('library').hidden) showAiSection();
  // a rule made now also speaks about the places of the check on the screen
  if (current && current.issues && !$('report').hidden) { addRuleNotes(current.issues).then(() => { fillIssueList(); applyCat(); showAiReport(); }); }
  toast(`📏 ${T('New rule learned', 'נלמד כלל חדש')}: ${rule.rule}`);
  if (rule.verdict !== 'style') checkConflicts(rule.id);
}
function learnFromWords(item) { aiLearn(item, ruleMade).then(showAiLine).catch(() => {}); showAiLine(); }
function toast(text) {
  let t = $('toast');
  if (!t) { t = document.createElement('div'); t.id = 'toast'; t.className = 'toast'; document.body.appendChild(t); }
  t.textContent = text; t.hidden = false; clearTimeout(t.timer); t.timer = setTimeout(() => { t.hidden = true; }, 6000);
}
const aiStateHtml = (st) => st.state === 'ok' ? `<span class="ai-state ok">✓ ${T('connected', 'מחובר')}</span>`
  : `<span class="ai-state off">${st.state === 'nomodel' ? T('Qwen is not downloaded', 'Qwen לא הורד') : T('not connected', 'לא מחובר')}</span>`;
async function showAiLine() {
  const [st, n, wait] = await Promise.all([aiStatus(), getRules().then((r) => r.length), pendingCount()]);
  const nc = ((await db.get('aiConflicts')) || []).length;
  $('aiLine').innerHTML = `<span class="ai-dot${st.state === 'ok' ? '' : ' off'}"></span>${st.state === 'ok' ? T('Qwen connected', 'Qwen מחובר') : st.state === 'nomodel' ? T('Qwen is not downloaded', 'Qwen לא הורד') : T('Qwen not connected', 'Qwen לא מחובר')} · ${T(`${n} rules learned`, `${n} כללים נלמדו`)}${wait ? ` · ${T(`${wait} explanations waiting`, `${wait} הסברים ממתינים`)}` : ''}${nc ? ` · <button class="link" data-go="library">⚠ ${T(`${nc} rules disagree`, `${nc} סתירות בין כללים`)}</button>` : ''}`;
  scanHelperStatus(true).then((h) => {
    const el = $('scanLine'); el.hidden = !(h.ok || DESKTOP);
    el.innerHTML = `<span class="ai-dot${h.ok ? '' : ' off'}"></span>${h.ok ? T('Scanner connected', 'סורק מחובר') : T('Scanner helper not connected', 'עוזר הסורק לא מחובר')}`;
  });
}
// Opened from the internet (GitHub) on the PC: the browser does not let a website reach programs on this computer
// (Qwen, the סת"ם library) – the checker must be opened through the PC program, at http://localhost:8080
const FROM_WEB_ON_PC = typeof location !== 'undefined' && location.protocol === 'https:' && !/\.ts\.net$/.test(location.hostname) && matchMedia('(pointer: fine)').matches;
const LOCAL_URL = 'http://localhost:8080/';
const localHint = (st) => (st.state === 'off' && FROM_WEB_ON_PC
  ? ` · ${T(`To use Qwen and the STaM library from the website: More → The PC, the scanner and Qwen → "🔓 Connect the website to this computer" (the browser asks once). Or open the checker from the PC program: <a href="${LOCAL_URL}">${LOCAL_URL}</a>`, `כדי להשתמש ב־Qwen ובספריית סת״ם מהאתר: עוד ← המחשב, הסורק ו־Qwen ← "🔓 חבר את האתר למחשב הזה" (הדפדפן שואל פעם אחת). או פתח את הבודק דרך תוכנת המחשב: <a href="${LOCAL_URL}">${LOCAL_URL}</a>`)}`
  : '');
async function showAiReport() {
  const el = $('aiReportLine'); if (!el) return;
  const st = await aiStatus();
  const n = ((current && current.issues) || []).filter((is) => is.rules && is.rules.length).length;
  el.innerHTML = `🤖 ${T('Local AI', 'בינה מקומית')}: ${aiStateHtml(st)}${n ? ` · ${T(`${n} places match your rules (📏)`, `${n} מקומות מתאימים לכללים שלך (📏)`)}` : ''}${st.state === 'ok' ? '' : ` · ${T('your explanations are kept and learned when it is connected', 'ההסברים שלך נשמרים וייּלמדו כשהיא תתחבר')}`}${localHint(st)}`;
}
async function showAiSection() {
  const st = await aiStatus(true);
  const wait = await pendingCount();
  const why = st.state === 'ok' ? T(`Qwen (${st.model}) is running on ${st.route === 'pc' ? 'the PC (through the PC program)' : 'this computer'}. When you explain an answer, Qwen turns your words into a short rule, and later checks write the rule next to similar places.`, `Qwen (${st.model}) פועל ${st.route === 'pc' ? 'במחשב (דרך תוכנת המחשב)' : 'במחשב הזה'}. כשאתה מסביר תשובה, Qwen הופך את המילים שלך לכלל קצר, ובבדיקות הבאות הכלל נכתב ליד מקומות דומים.`)
    : st.state === 'nomodel' ? T(`Ollama is running but the model ${st.model} is not downloaded. Press "Install the AI".`, `Ollama פועל אבל המודל ${st.model} לא הורד. לחץ "התקן בינה מלאכותית".`)
      : st.why === 'origin' ? T('Ollama is running but does not allow this site yet. Press "Install the AI" and open the file once (it sets OLLAMA_ORIGINS).', 'Ollama פועל אבל עוד לא מרשה לאתר הזה להתחבר. לחץ "התקן בינה מלאכותית" ופתח את הקובץ פעם אחת (הוא מגדיר את OLLAMA_ORIGINS).')
        : T('Not connected: the app works as before. Your explanations are kept and turned into rules when Qwen is connected.', 'לא מחובר: האפליקציה עובדת כרגיל. ההסברים שלך נשמרים ויהפכו לכללים כש־Qwen יתחבר.');
  $('aiInfo').innerHTML = `${aiStateHtml(st)} ${escapeHtml(why)}${localHint(st)}${wait ? `<br>${T(`${wait} explanations are waiting for Qwen.`, `${wait} הסברים ממתינים ל־Qwen.`)}` : ''}`;
  $('aiInstall').hidden = st.state === 'ok';
  const rules = await getRules();
  const box = $('aiRules'); box.innerHTML = '';
  if (!rules.length) box.innerHTML = `<div class="small">${T('No rules yet. Explain an answer on a marked place (typing or 🎤) and Qwen will make a rule of it.', 'עוד אין כללים. הסבר תשובה על מקום מסומן (בהקלדה או ב־🎤) ו־Qwen יהפוך אותה לכלל.')}</div>`;
  for (const r of rules.slice().reverse()) {
    const d = document.createElement('div');
    d.innerHTML = '<span><b></b><br><span class="small"></span></span><button type="button">🗑</button>';
    d.querySelector('b').textContent = `${r.letters.length ? r.letters.join(' ') + ' · ' : ''}${r.rule}`;
    d.querySelector('.small').textContent = `${T('From your words', 'מהמילים שלך')}: "${(r.from && r.from.why) || ''}" · ${dateStr(r.date)}`;
    d.querySelector('button').title = T('Delete this rule', 'מחק את הכלל');
    d.querySelector('button').onclick = async () => { if (confirm(T('Delete this rule?', 'למחוק את הכלל?'))) { await toTrash('rule', r.rule, r); await deleteRule(r.id); showAiSection(); showAiLine(); } };
    box.appendChild(d);
  }
}
$('aiCheck').onclick = async () => { await showAiSection(); showAiLine(); workQueue(ruleMade).then(() => { showAiSection(); showAiLine(); }); };
/** Download the one installer for this computer (Ollama + Qwen + the STaM library + the scanner helper) and say how to open it. */
function downloadInstaller(help) {
  const win = /windows/i.test(navigator.userAgent);
  const file = win ? 'install-ai-windows.bat' : 'install-ai-ubuntu.sh';
  const a = document.createElement('a'); a.href = `install/${file}`; a.download = file; document.body.appendChild(a); a.click(); a.remove();
  help.hidden = false;
  help.innerHTML = win
    ? T(`<b>1.</b> Open the file <b>${file}</b> from your downloads (double-click). If Windows asks, press "More info" → "Run anyway".<br><b>2.</b> Wait until it says "All done" – it installs Ollama, Qwen (about 3.4 GB), the STaM library (its books come from Sefaria) and the scanner helper.<br><b>3.</b> Come back here and press "Connect the website to this computer" – it shows <b>connected</b>.`,
      `<b>1.</b> פתח את הקובץ <b>${file}</b> מההורדות (לחיצה כפולה). אם Windows שואל, לחץ "מידע נוסף" ← "הפעל בכל זאת".<br><b>2.</b> חכה עד שכתוב "הכול מוכן" – הוא מתקין את Ollama, את Qwen (בערך 3.4GB), את ספריית סת״ם (הספרים יורדים מספריא) ואת עוזר הסורק.<br><b>3.</b> חזור לכאן ולחץ "חבר את האתר למחשב הזה" – יופיע <b>מחובר</b>.`)
    : T(`<b>1.</b> Open the Terminal (Ctrl+Alt+T), paste this and press Enter:<br><code dir="ltr">bash ~/Downloads/${file}</code><br>(it asks for your computer password once)<br><b>2.</b> Wait until it says "All done" – it installs Ollama, Qwen (about 3.4 GB), the STaM library (its books come from Sefaria) and the scanner helper.<br><b>3.</b> Come back here and press "Connect the website to this computer" – it shows <b>connected</b>.`,
      `<b>1.</b> פתח את הטרמינל (Ctrl+Alt+T), הדבק את זה ולחץ Enter:<br><code dir="ltr">bash ~/Downloads/${file}</code><br>(הוא שואל פעם אחת את הסיסמה של המחשב)<br><b>2.</b> חכה עד שכתוב "הכול מוכן" – הוא מתקין את Ollama, את Qwen (בערך 3.4GB), את ספריית סת״ם (הספרים יורדים מספריא) ואת עוזר הסורק.<br><b>3.</b> חזור לכאן ולחץ "חבר את האתר למחשב הזה" – יופיע <b>מחובר</b>.`);
}
$('aiInstall').onclick = () => downloadInstaller($('aiInstallHelp'));
$('setupAll').onclick = () => downloadInstaller($('setupHelp'));

/**
 * The website (GitHub) and the programs on this computer: the browser lets a website reach Qwen and the STaM library
 * on this computer only after asking once ("access to other apps and devices on this computer / the local network").
 * This button makes the browser ask, and says what is connected.
 */
async function connectPc() {
  const info = $('pcConnectInfo');
  info.textContent = T('Asking the browser… If it asks to allow access to apps and devices on this computer (local network) – press Allow.', 'שואל את הדפדפן… אם הוא שואל אם לאפשר גישה לאפליקציות ולמכשירים במחשב הזה (רשת מקומית) – לחץ "אפשר".');
  const probe = async (url) => { const c = new AbortController(); const t = setTimeout(() => c.abort(), 60000); try { return (await fetch(url, { cache: 'no-store', signal: c.signal })).ok ? 'ok' : 'off'; } catch { return 'blocked'; } finally { clearTimeout(t); } };
  const qwen = await probe('http://127.0.0.1:11434/api/tags');
  const lib = await probe('http://127.0.0.1:8770/api/status');
  let perm = '';
  for (const name of ['local-network-access', 'loopback-network', 'local-network']) { try { perm = (await navigator.permissions.query({ name })).state; break; } catch { /* this browser does not know this name */ } }
  const okTxt = (x) => (x === 'ok' ? T('connected ✓', 'מחובר ✓') : T('not connected', 'לא מחובר'));
  let h = `Qwen: <b>${okTxt(qwen)}</b> · ${T('STaM library', 'ספריית סת״ם')}: <b>${okTxt(lib)}</b>.`;
  if (qwen !== 'ok' || lib !== 'ok') {
    if (perm === 'denied') h += ` ${T('The browser was told not to let this site reach this computer. To change it: press the icon left of the address (🔒 / ⚙) → "Local network access" (or "Apps on this device") → Allow, then press this button again.', 'נאמר לדפדפן לא לתת לאתר להתחבר למחשב הזה. כדי לשנות: לחץ על הסמל שמשמאל לכתובת (🔒 / ⚙) ← "גישה לרשת המקומית" (או "אפליקציות במכשיר הזה") ← אפשר, ואז לחץ שוב על הכפתור הזה.')}`;
    else {
      // Firefox does not tell the page whether it was blocked: say both
      if (perm !== 'granted') h += ` ${T('If the browser asked and you pressed Block: press the icon left of the address → permissions → "Local network" / "devices on this computer" → Allow, then press this button again.', 'אם הדפדפן שאל ולחצת "חסום": לחץ על הסמל שמשמאל לכתובת ← הרשאות ← "רשת מקומית" / "מכשירים במחשב הזה" ← אפשר, ואז לחץ שוב על הכפתור הזה.')}`;
      h += ` ${T('If you allowed it, the programs are not running on this computer: press "Download & install all" (once). On the PC you can also open the checker from the PC program:', 'אם אישרת, התוכנות לא פועלות במחשב הזה: לחץ "הורד והתקן הכול" (פעם אחת). במחשב אפשר גם לפתוח את הבודק דרך תוכנת המחשב:')} <a href="${LOCAL_URL}">${LOCAL_URL}</a>`;
    }
  }
  info.innerHTML = h;
  await aiStatus(true); showAiLine();
}
$('pcConnect').onclick = connectPc;

async function openLibrary() {
  const counts = await db.labelCounts();
  $('libCounts').innerHTML = LETTERS.map((L) => `<div class="${(counts[L] || 0) < 20 ? 'low' : ''}"><b>${L}</b>${counts[L] || 0}</div>`).join('');
  // the four ktav styles are kept apart in the library
  const bySt = {}; let styled = 0;
  for (const [st, letters] of Object.entries(await styleSums())) { bySt[st] = Object.values(letters).reduce((a, e) => a + e.n, 0); styled += bySt[st]; }
  const none = Math.max(0, Object.values(counts).reduce((a, n) => a + n, 0) - styled);
  $('libStyles').textContent = `${T('Letters by ktav', 'אותיות לפי כתב')}: ${STYLES.map((x) => `${T(x.en, x.he)} ${bySt[x.id] || 0}`).join(' · ')}${none ? ` · ${T('no style', 'ללא כתב')} ${none}` : ''}`;
  { const nb = await badCutCount(); $('libBad').innerHTML = `${T(`Bad cut / unclear examples: <b>${nb}</b>`, `דוגמאות של חיתוך שגוי / תמונה לא ברורה: <b>${nb}</b>`)} ${nb < 3 ? T('(from 3 examples the app starts catching such pieces by itself)', '(מ־3 דוגמאות האפליקציה מתחילה לזהות חלקים כאלה לבד)') : ''}`; $('clearBad').hidden = !nb; }
  let info = T('No model loaded. The app still works using letter shapes and the known text. Train a model on your PC (or here) to make it better.', 'לא נטען מודל. האפליקציה עובדת בכל זאת לפי צורות האותיות והנוסח הידוע. אמן מודל במחשב (או כאן) כדי לשפר.');
  if (state.modelJson) {
    try {
      const m = JSON.parse(state.modelJson).meta || {};
      info = T(`Model loaded. Trained ${m.trained ? dateTimeStr(m.trained) : '?'} on ${m.realSamples ?? '?'} real + ${m.synthSamples ?? '?'} font letters, ${m.valAcc ? `${(m.valAcc * 100).toFixed(1)}% correct on ${m.valFromReal ? 'real' : 'font'} test letters` : ''}. `,
          `מודל נטען. אומן ${m.trained ? dateTimeStr(m.trained) : '?'} על ${m.realSamples ?? '?'} אותיות אמיתיות + ${m.synthSamples ?? '?'} אותיות גופן, ${m.valAcc ? `${(m.valAcc * 100).toFixed(1)}% נכון על אותיות בדיקה ${m.valFromReal ? 'אמיתיות' : 'מגופן'}` : ''}. `)
        + (modelTrusted({ meta: m }) ? T('It is used in checks.', 'הוא בשימוש בבדיקות.') : T(`It is NOT used in checks until it is trained on at least ${MIN_REAL} real letters (a font-only AI makes many mistakes on real handwriting).`, `הוא לא בשימוש בבדיקות עד שיאומן על לפחות ${MIN_REAL} אותיות אמיתיות (בינה שלמדה רק מגופן טועה הרבה בכתב יד אמיתי).`));
    } catch { /* ignore */ }
  }
  $('modelInfo').textContent = info;
  showSpotList(); showAiSection(); showConflicts();
  $('aiDaily').checked = !!(await db.get('aiDaily')); $('aiRemind').checked = !!(await db.get('aiRemind'));
  showSettings();
  $('sens').value = state.sens; $('sensLbl').textContent = state.sens;
  const ss = await getSettings();
  $('pairCode').value = ss.code; $('pcUrl').value = ss.url;
  const biz = (await db.get('business')) || {};
  $('bizName').value = biz.name || ''; $('bizSofer').value = biz.sofer || ''; $('bizPhone').value = biz.phone || ''; $('bizAddress').value = biz.address || ''; $('bizExtra').value = biz.extra || '';
  showSyncStatus();
}
async function showSpotList() {
  const recs = await allSpotRecords();
  const nP = recs.reduce((a, r) => a + r.marks.filter((m) => m.kind === 'problem').length, 0);
  const nG = recs.reduce((a, r) => a + r.marks.filter((m) => m.kind === 'good').length, 0);
  $('spotInfo').textContent = recs.length
    ? T(`${nP} problem places and ${nG} good places on ${recs.length} letters. In every check, similar places on letters of the same kind are circled with your note.`, `${nP} מקומות בעיה ו־${nG} מקומות תקינים על ${recs.length} אותיות. בכל בדיקה, מקומות דומים באותיות מאותו סוג מסומנים בעיגול עם ההערה שלך.`)
    : T('None yet. In "Review unsure letters", tap the letter picture to see it big and mark places as good or problem.', 'עדיין אין. ב"אותיות לבדיקה" לחץ על תמונת האות כדי לראות אותה גדולה ולסמן מקומות כתקינים או כבעיה.');
  const list = $('spotList'); list.innerHTML = '';
  for (const r of recs.sort((a, b) => (b.date || 0) - (a.date || 0))) {
    const row = document.createElement('div'); row.className = 'spot';
    const cv = document.createElement('canvas'); cv.width = 192; cv.height = 192; paintMarks(cv, r.zoom, r.marks);
    const txt = document.createElement('div');
    txt.innerHTML = `<b>${r.label}</b>${r.fromPC ? ` <span class="small">${T('(from the PC)', '(מהמחשב)')}</span>` : ''}<div class="small">${r.marks.map((m, k) => `${k + 1}. ${m.kind === 'good' ? T('✓ good', '✓ תקין') : T('⚠ problem', '⚠ בעיה')}${m.note ? ` – ${escapeHtml(m.note)}` : ''}`).join('<br>')}</div>`;
    const del = document.createElement('button'); del.textContent = '🗑'; del.setAttribute('aria-label', T('Forget these marks', 'שכח את הסימונים האלה'));
    del.onclick = async () => {
      if (!confirm(T('Forget the marked places on this letter? (The letter stays in the library.)', 'לשכוח את המקומות שסומנו באות הזאת? (האות נשארת בספרייה.)'))) return;
      await toTrash('marks', `${T('Marked places on the letter', 'מקומות מסומנים באות')} ${r.label}`, r);
      const empty = { uid: r.uid, label: r.label, zoom: null, marks: [] };
      const pc = (await db.get('pcSpots')) || {}; delete pc[r.uid]; await db.set('pcSpots', pc);
      if (!r.fromPC) await saveSpot(empty);
      await queueMarks(empty); spotsChanged(); runSync(); showSpotList();
    };
    row.append(cv, txt, del); list.appendChild(row);
  }
}
const escapeHtml = (t) => String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

$('syncSave').onclick = async () => {
  await saveSettings({ code: $('pairCode').value.trim().toUpperCase(), url: $('pcUrl').value.trim() });
  if (ON_PC) { try { localStorage.setItem('pairCode', $('pairCode').value.trim().toUpperCase()); } catch { /* ignore */ } }
  $('syncInfo').textContent = T('Connecting…', 'מתחבר…');
  const r = await runSync();
  if (r.state === 'ok') $('syncInfo').textContent = `${T('Connected to the PC ✓', 'מחובר למחשב ✓')}${r.newModel ? T(' – new AI received', ' – התקבלה בינה חדשה') : ''}`;
  openLibrary();
};
$('sens').oninput = async (e) => { state.sens = Number(e.target.value); $('sensLbl').textContent = state.sens; await db.set('sens', state.sens); };
$('exportLib').onclick = async () => {
  const text = await exportLibrary();
  const name = `mezuzah-library-${new Date().toISOString().slice(0, 10)}.json`;
  const file = new File([text], name, { type: 'application/json' });
  if (navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], title: name }); return; } catch { /* fall back to download */ }
  }
  const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 5000);
};
$('loadModel').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  const text = await f.text();
  try { deserializeModel(text); } catch (err) { alert(err.message); return; }
  state.modelJson = text; await db.set('model', text);
  alert(T('Model loaded. It will be used from the next check.', 'המודל נטען. הוא ישמש מהבדיקה הבאה.'));
  openLibrary();
};
$('removeModel').onclick = async () => { if (!confirm(T('Remove the AI model from this phone?', 'להסיר את מודל הבינה מהטלפון?'))) return; if (state.modelJson) await toTrash('model', T('The letter AI model', 'מודל הבינה של האותיות'), state.modelJson); state.modelJson = null; await db.set('model', null); openLibrary(); };
// ---------- the recycle bin ----------
const TRASH_KINDS = {
  scan: ['📷', 'Check', 'בדיקה'], customer: ['👤', 'Customer', 'לקוח'], item: ['🚪', 'Mezuzah', 'מזוזה'], rule: ['📏', 'Rule', 'כלל'],
  samples: ['🔤', 'Library letters', 'אותיות מהספרייה'], review: ['❓', 'Letters to review', 'אותיות לבדיקה'], badcuts: ['✂', 'Bad cuts', 'חיתוך שגוי'],
  model: ['🧠', 'AI model', 'מודל בינה'], marks: ['⭕', 'Marked places', 'מקומות מסומנים'],
};
async function restoreTrash(t) {
  const d = t.data;
  if (t.kind === 'scan') { await db.put('scans', d); }
  else if (t.kind === 'customer') { const c = await C.saveCustomer({ ...d, deleted: false }); await queueRecords([c], []); runSync(); }
  else if (t.kind === 'item') { const it = await C.saveItem({ ...d, deleted: false }); await queueRecords([], [it]); runSync(); }
  else if (t.kind === 'rule') { await mergeRules([d]); showAiLine(); }
  else if (t.kind === 'samples' || t.kind === 'review') { for (const x of d) await db.put(t.kind, x); }
  else if (t.kind === 'badcuts') { const now = (await db.get('badCuts')) || []; const have = new Set(now.map((x) => x.uid)); await db.set('badCuts', [...now, ...d.filter((x) => !have.has(x.uid))]); }
  else if (t.kind === 'model') { state.modelJson = d; await db.set('model', d); }
  else if (t.kind === 'marks') { if (!d.fromPC) await saveSpot(d); await queueMarks(d); spotsChanged(); runSync(); }
  await trashForget(t.id);
}
async function openTrash() {
  await purgeTrash();
  const list = await trashList(), days = await trashDays();
  $('trashInfo').textContent = list.length
    ? T(`Deleted things are kept for ${days} days, then deleted forever by themselves.`, `דברים שנמחקו נשמרים ${days} ימים, ואחר כך נמחקים לצמיתות מעצמם.`)
    : T('The bin is empty.', 'הפח ריק.');
  $('trashEmpty').hidden = !list.length;
  const ul = $('trashList'); ul.innerHTML = '';
  for (const t of list) {
    const k = TRASH_KINDS[t.kind] || ['🗑', t.kind, t.kind];
    const left = Math.max(0, Math.ceil((t.date + days * 864e5 - Date.now()) / 864e5));
    const li = document.createElement('li');
    li.innerHTML = `<div class="tr-what"><b></b><div class="small"></div></div><div class="row"><button type="button" class="primary back">↩ ${T('Restore', 'שחזר')}</button><button type="button" class="danger gone">✕ ${T('Delete forever', 'מחק לצמיתות')}</button></div>`;
    li.querySelector('b').textContent = `${k[0]} ${T(k[1], k[2])}: ${t.label}`;
    li.querySelector('.small').textContent = `${T('Deleted', 'נמחק')} ${dateTimeStr(t.date)} · ${T(`deleted forever in ${left} days`, `יימחק לצמיתות בעוד ${left} ימים`)}`;
    li.querySelector('.back').onclick = async () => { try { await restoreTrash(t); } catch (e) { alert(T('Could not restore: ', 'לא ניתן לשחזר: ') + e.message); } openTrash(); };
    li.querySelector('.gone').onclick = async () => { if (!confirm(T('Delete this forever? This cannot be undone.', 'למחוק לצמיתות? אי אפשר לבטל.'))) return; await trashForget(t.id); openTrash(); };
    ul.appendChild(li);
  }
}
$('trashEmpty').onclick = async () => { if (!confirm(T('Delete everything in the bin forever? This cannot be undone.', 'למחוק את כל מה שבפח לצמיתות? אי אפשר לבטל.'))) return; await emptyTrash(); openTrash(); };
$('trashDays').onchange = () => setTrashDays($('trashDays').value);
trashDays().then((d) => { $('trashDays').value = String(d); });
setTimeout(() => purgeTrash().catch(() => {}), 5000);

// ---------- Qwen size: chosen by how strong the computer is; shown in Settings ----------
async function showQwenSize(fresh = false) {
  const el = $('qwenSize'), pull = $('qwenPull');
  if (!el) return;
  el.textContent = T('Checking the computer…', 'בודק את המחשב…'); pull.hidden = true;
  if (fresh) await computerHw(true);
  const st = await aiStatus(true), hw = st.hw || (await computerHw());
  const sz = (tag) => QWEN_SIZES.find((q) => q.tag === tag);
  const gb = (b) => `${Math.round(b / 1024 ** 3)}GB`;
  const pc = hw ? `${T('RAM', 'זיכרון')} ${gb(hw.ram || 0)}${hw.vram ? ` · ${T('graphics card', 'כרטיס גרפי')} ${(hw.gpus[0] && hw.gpus[0].name) || ''} ${gb(hw.vram)}` : ` · ${T('no graphics card for AI', 'אין כרטיס גרפי לבינה')}`}${hw.from === 'browser' ? ` (${T('rough – the browser only', 'הערכה – רק לפי הדפדפן')})` : ''}` : T('unknown', 'לא ידוע');
  const used = sz(st.model), want = sz(st.want);
  el.textContent = st.state === 'off'
    ? `${T('Qwen is not connected.', 'Qwen לא מחובר.')} ${T('Computer', 'המחשב')}: ${pc}.`
    : `${T('In use', 'בשימוש')}: ${st.model}${used ? ` (${T(used.en, used.he)})` : ''} · ${T('Computer', 'המחשב')}: ${pc}.`
      + (want && st.want !== st.model ? ` ${T(`The size that fits this computer is ${want.tag} (${want.en}${used && want.gb < used.gb ? ', faster here' : ''}) – it is not downloaded yet, so ${st.model} is used meanwhile.`, `הגודל שמתאים למחשב הזה הוא ${want.tag} (${want.he}${used && want.gb < used.gb ? ', מהיר יותר כאן' : ''}) – הוא עוד לא הורד, ולכן בינתיים משתמשים ב־${st.model}.`)}` : '')
      + ` ${T('Rules and letters are the same for every Qwen size, so they move between computers.', 'הכללים והאותיות זהים לכל גודל של Qwen, ולכן עוברים בין מחשבים.')}`;
  if (want && st.state !== 'off' && st.want !== st.model && st.route === 'direct') {
    pull.hidden = false; pull.disabled = false;
    pull.textContent = T(`⬇ Download Qwen ${want.tag} (${want.gb}GB)`, `⬇ הורד את Qwen ${want.tag} (${want.gb}GB)`);
    pull.onclick = async () => {
      pull.disabled = true;
      try { await pullModel(want.tag, (f) => { pull.textContent = `${T('Downloading', 'מוריד')}… ${Math.round(f * 100)}%`; }); showQwenSize(); showAiLine(); }
      catch (e) { pull.disabled = false; alert(T('The download did not work: ', 'ההורדה לא הצליחה: ') + e.message); }
    };
  }
}
$('qwenRecheck').onclick = () => showQwenSize(true);

$('resetAll').onclick = async () => {
  if (!confirm(T('Are you sure? This erases EVERYTHING saved on this device (letter library, learned letters, Qwen\'s rules, checks, customers, settings) and the app starts from zero. This cannot be undone.',
    'האם אתה בטוח? זה ימחק את כל מה שנשמר במכשיר הזה (ספריית האותיות, האותיות שנלמדו, הכללים של Qwen, הבדיקות, הלקוחות, ההגדרות) והאפליקציה תתחיל מאפס. אי אפשר לבטל.'))) return;
  $('resetAll').disabled = true; $('resetAll').textContent = T('Erasing…', 'מוחק…');
  let keepLang = null;
  try { keepLang = localStorage.getItem('lang'); localStorage.clear(); sessionStorage.clear(); if (keepLang) localStorage.setItem('lang', keepLang); } catch { /* ignore */ }
  await db.eraseEverything();
  location.href = location.pathname;
};
$('clearLib').onclick = async () => { if (!confirm(T('Delete ALL letters in the library? (They go to the recycle bin.)', 'למחוק את כל האותיות בספרייה? (הן עוברות לפח האשפה.)'))) return; { const all = await db.all('samples'); if (all.length) await toTrash('samples', T(`${all.length} letters of the library`, `${all.length} אותיות מהספרייה`), all); } await db.clear('samples'); openLibrary(); };
$('clearBad').onclick = async () => { if (!confirm(T('Delete all the bad-cut examples? The app will stop catching such pieces by itself.', 'למחוק את כל הדוגמאות של חיתוך שגוי? האפליקציה תפסיק לזהות חלקים כאלה לבד.'))) return; { const all = (await db.get('badCuts')) || []; if (all.length) await toTrash('badcuts', T(`${all.length} bad-cut examples`, `${all.length} דוגמאות של חיתוך שגוי`), all); } await clearBadCuts(); openLibrary(); };
$('clearReview').onclick = async () => { if (!confirm(T('Delete all letters waiting for review?', 'למחוק את כל האותיות שממתינות לבדיקה?'))) return; { const all = await db.all('review'); if (all.length) await toTrash('review', T(`${all.length} letters waiting for review`, `${all.length} אותיות שממתינות לבדיקה`), all); } await db.clear('review'); openLibrary(); };

// ---------- reference text ----------
function refStatsText() {
  const s = referenceStats($('refText').value);
  const ok = s.letters === 713 && s.words === 170;
  $('refStats').innerHTML = `${T(`${s.letters} letters, ${s.words} words`, `${s.letters} אותיות, ${s.words} מילים`)} ${ok ? T('✓ (713 / 170 as expected)', '✓ (713 / 170 כמצופה)') : `<b style="color:var(--red)">${T('— expected 713 letters and 170 words', '— מצופה 713 אותיות ו־170 מילים')}</b>`}${s.invalid.length ? `<br><b style="color:var(--red)">${T('Not allowed characters', 'תווים לא מותרים')}: ${s.invalid.join(' ')}</b>` : ''}`;
}
function openReference() { $('refText').value = state.refText.trim(); refStatsText(); }
$('refText').oninput = refStatsText;
$('refReset').onclick = () => { $('refText').value = MEZUZAH_TEXT.trim(); refStatsText(); };
$('refConfirm').onclick = async () => {
  const s = referenceStats($('refText').value);
  if (s.invalid.length) { alert(T('Please remove the characters that are not letters: ', 'נא להסיר את התווים שאינם אותיות: ') + s.invalid.join(' ')); return; }
  if ((s.letters !== 713 || s.words !== 170) && !confirm(T(`The text has ${s.letters} letters and ${s.words} words (expected 713 and 170). Save anyway?`, `בנוסח יש ${s.letters} אותיות ו־${s.words} מילים (מצופה 713 ו־170). לשמור בכל זאת?`))) return;
  state.refText = $('refText').value; state.refConfirmed = true;
  await db.set('refText', state.refText); await db.set('refConfirmed', true);
  show('home', false);
};

// ---------- history ----------
async function openHistory() {
  const scans = (await db.all('scans')).reverse();
  const ul = $('historyList'); ul.innerHTML = ''; $('historyImg').hidden = true;
  if (!scans.length) ul.innerHTML = `<li class="small">${T('No mezuzot checked yet.', 'עוד לא נבדקו מזוזות.')}</li>`;
  for (const s of scans) {
    const li = document.createElement('li');
    const st = s.stats;
    li.textContent = `${dateTimeStr(s.date)} — ${s.customerName ? `${s.customerName} – ${s.itemName}` : s.mode === 'learn' ? T('learn', 'למידה') : T('check', 'בדיקה')} — ${st ? T(`${st.matched}/${st.expected} letters, ${s.issues.length} places to check`, `${st.matched}/${st.expected} אותיות, ${s.issues.length} מקומות לבדיקה`) : T('no letters found', 'לא נמצאו אותיות')}`;
    const del = document.createElement('button'); del.type = 'button'; del.className = 'hist-del'; del.textContent = '🗑';
    del.setAttribute('aria-label', T('Delete this check', 'מחק את הבדיקה הזאת'));
    del.onclick = async (e) => {
      e.stopPropagation();
      if (!confirm(T('Delete this check? (It goes to the recycle bin.)', 'למחוק את הבדיקה הזאת? (היא עוברת לפח האשפה.)'))) return;
      await toTrash('scan', li.firstChild.textContent, s); await db.del('scans', s.id); await finishOpenCheck(s);
      openHistory();
    };
    li.appendChild(del);
    li.onclick = async () => {
      const cv = $('historyImg');
      if (s.photo) {
        const bmp = await createImageBitmap(s.photo);
        cv.width = bmp.width; cv.height = bmp.height;
        const ctx = cv.getContext('2d'); ctx.drawImage(bmp, 0, 0);
        paintIssues(ctx, bmp.width, s.issues);
      } else if (s.image) { // checks saved by the first version
        const bmp = await createImageBitmap(s.image);
        cv.width = bmp.width; cv.height = bmp.height; cv.getContext('2d').drawImage(bmp, 0, 0);
      }
      cv.hidden = false; cv.scrollIntoView({ behavior: 'smooth' });
    };
    ul.appendChild(li);
  }
}


// =====================================================================================================
// The local AI (Qwen) helping in the app. Everything waits in one line (ai-local.js) and runs in the background;
// when Qwen is not connected, nothing changes. Qwen only helps: the sofer decides.
// =====================================================================================================
const aiOk = async () => (await aiStatus()).state === 'ok';
const kindHe = (k) => (KIND_WORDS[k] || ['', ''])[1] || k;
const thinking = () => T('🤖 Qwen is thinking… (on this PC it can take a minute or two)', '🤖 Qwen חושב… (במחשב הזה זה יכול לקחת דקה-שתיים)');
const qwenErr = (e) => `${T('Qwen could not answer', 'Qwen לא הצליח לענות')}: ${e && e.message === 'not connected' ? T('not connected', 'לא מחובר') : (e && e.message) || ''}`;
const waLink = (phone, text) => {
  let d = String(phone || '').replace(/\D/g, '');
  if (d.startsWith('0')) d = '972' + d.slice(1);
  return `https://wa.me/${d}?text=${encodeURIComponent(text)}`;
};
async function copyText(text, msgEl) {
  try { await navigator.clipboard.writeText(text); if (msgEl) msgEl.textContent = T('Copied ✓', 'הועתק ✓'); }
  catch { prompt(T('Copy this text:', 'העתק את הטקסט:'), text); }
}

// ---------- 6 + 11: Qwen explains every red place, and how serious it looks ----------
let explainJob = 0;
function showAiWhy(li, is) {
  const el = li.querySelector('.ai-why'); if (!el) return;
  el.textContent = is.aiWhy ? `🤖 ${is.aiWhy}${is.aiLevel ? ` · ${[, T('light', 'קל'), T('not clear', 'לא ברור'), T('serious', 'חמור')][is.aiLevel]}` : ''}` : '';
  if (is.aiWhy && is.aiSrc) { const s = document.createElement('span'); s.className = 'ai-src no-finals'; s.textContent = `📖 ${sourceText(is.aiSrc)}: «${is.aiSrc.text}»`; el.appendChild(s); }
}
const isRed = (is) => !is.answer && !is.okLike;
const EXPLAIN_AUTO = 6; // Qwen explains this many red places by itself after a check; any other one when the sofer opens it
async function explainSpots(res) {
  const job = ++explainJob;
  if (!res || !res.issues || !(await aiOk())) return;
  // a place Qwen explained while the סת"ם library was not reachable is asked again (with the halachot) once it is
  const libOn = await stamOnline();
  const waiting = (is) => isRed(is) && !is.aiTried && (!is.aiWhy || (libOn && !is.aiLib && (is.expect || is.label)));
  const todo = res.issues.filter(waiting);
  if (!todo.length) return;
  const rules = await getRules();
  const scan = state.lastScan;
  const total = Math.min(todo.length, EXPLAIN_AUTO);
  let n = res.issues.filter((is) => is.aiWhy || is.aiTried).length;
  for (;;) {
    if (job !== explainJob || current !== res) return; // another check was opened
    // the place the sofer is looking at now comes first; then the next ones in order (a few, so the PC is not busy for minutes)
    const sel = res.issues[selK];
    const is = sel && waiting(sel) ? sel : n < EXPLAIN_AUTO ? res.issues.find(waiting) : null;
    if (!is) break;
    if (current === res) $('aiReportLine').textContent = `🤖 ${T(`Qwen is explaining the red places (${Math.min(n + 1, total)} of ${total}; tap any place and it explains that one next)`, `Qwen מסביר את המקומות האדומים (${Math.min(n + 1, total)} מתוך ${total}; גע במקום כלשהו והוא יסביר אותו מיד אחר כך)`)}`;
    try {
      // the halachot of this letter for this kind of mark, from the סת"ם library (when it runs on the PC)
      const letter = is.expect || is.label || '';
      const lr = await letterRules(letter, is.kind).catch(() => null);
      const r = await explainSpot({ image: spotImage(res, is), letter, word: is.word, line: is.line, seen: is.seen, kind: is.kind, note: is.why || is.note, kindHe: kindHe(is.kind), rules: rulesFor(rules, is), base: Math.round(BASE_SEV[is.kind] ?? 2),
        halachot: (lr && lr.rules) || [], like: (lr && lr.like) || [] });
      is.aiWhy = r.why; is.aiLevel = r.level;
      is.aiSrc = r.halacha ? { text: r.halacha.text, title: r.halacha.title, label: r.halacha.label } : null;
      is.aiLib = !!lr; // asked with the library's halachot (or the library had none for this kind)
    } catch { is.aiTried = true; if (!(await aiOk())) break; }
    n++;
    for (const li of $('issueList').children) if (li._is === is) showAiWhy(li, is);
    if (!$('spotBox').hidden && current.issues[spot.k] === is) drawSpot();
  }
  if (job !== explainJob) return;
  if (scan && scan.issues === res.issues) { await db.put('scans', scan); await queueScanUpdate(scan.uid, { issues: scan.issues }); runSync(); }
  if (current === res) { showAiReport(); if (sortMode !== 'order' && $('spotBox').hidden) applySort(); }
}

// ---------- 11: the order of the places ----------
let sortMode = 'order';
const BASE_SEV = { missing: 3, extra: 3, touch: 3, bridge: 3, broken: 3, pieces: 3, hole: 3, closed: 3, leg: 3, wrong: 3, thin: 2, shape: 2, taught: 2, space: 1, style: 1, retouch: 1 };
function severity(is) {
  if (is.answer) return is.answer.verdict === 'pasul' ? 3.5 : is.answer.verdict === 'mehudar' ? 1 : 0;
  if (is.okLike) return 0.5;
  return is.aiLevel ?? BASE_SEV[is.kind] ?? 2;
}
function sortBy(issues, res) {
  sortIssues(issues, res.letterH || (res.quality && res.quality.letterHeightPx) || 40);
  if (sortMode === 'order') return;
  const pos = new Map(issues.map((is, i) => [is, i]));
  const dir = sortMode === 'serious' ? -1 : 1;
  issues.sort((a, b) => dir * (severity(a) - severity(b)) || pos.get(a) - pos.get(b));
}
function applySort() {
  if (!current || !current.issues) return;
  closeSpot();
  sortBy(current.issues, current);
  selK = -1; fillIssueList(); applyCat();
}
$('sortSel').onchange = async () => { sortMode = $('sortSel').value; await db.set('sortMode', sortMode); applySort(); };

// ---------- 7: a short summary for the customer ----------
const VERDICT_HE = { kosher: 'כשר', pasul: 'פסול', mehudar: 'בעיית הידור' };
$('sumGo').onclick = async () => {
  const scan = state.lastScan; if (!scan) return;
  if (!(await aiOk())) { $('sumMsg').textContent = T('Qwen is not connected (Library & AI → Local AI).', 'Qwen לא מחובר (ספרייה ובינה ← בינה מקומית).'); return; }
  const d = await certData();
  const v = VERDICTS.find((x) => x.id === d.verdict);
  const answers = (scan.issues || []).filter((is) => is.answer).map((is) => `${VERDICT_HE[is.answer.verdict] || ''}${is.label ? ` (אות ${is.label})` : ''}${is.answer.why ? `: ${is.answer.why}` : ''}`).join('; ');
  $('sumMsg').textContent = thinking(); $('sumGo').disabled = true;
  try {
    const text = await customerSummary({
      customer: scan.customerName || '', item: scan.itemName || '', date: dateStr(scan.date), verdict: v ? v.he : '', notes: d.notes,
      answers, business: [d.business.sofer, d.business.name].filter(Boolean).join(' – '), nextDate: d.nextDate ? dateStr(d.nextDate) : '',
      onText: (t) => { $('sumText').value = t; $('sumBox').hidden = false; },
    });
    $('sumText').value = text; $('sumBox').hidden = false; $('sumMsg').textContent = T('You can change the text before sending.', 'אפשר לשנות את הטקסט לפני השליחה.');
    scan.aiSummary = text; await db.put('scans', scan);
  } catch (e) { $('sumMsg').textContent = qwenErr(e); }
  finally { $('sumGo').disabled = false; }
};
$('sumCopy').onclick = () => copyText($('sumText').value, $('sumMsg'));
$('sumToCert').onclick = () => { const n = $('certNotes'); n.value = (n.value ? n.value + '\n' : '') + $('sumText').value; certPreview(); $('sumMsg').textContent = T('Added to the notes ✓', 'נוסף להערות ✓'); };

// ---------- 9: Qwen goes through the unsure letters first ----------
// The app knows from the text which letter each one must be; Qwen does not guess the letter – it says whether the shape
// fits that letter (by the sofer's rules). A mark that is not in the text: Qwen says only whether it is a letter at all.
let guessJob = 0;
const expectOf = (it) => (it.why !== 'extra' && it.guess ? it.guess : null);
function showAiGuess(cell, it) {
  const el = cell.querySelector('.ai-guess'); if (!el) return;
  const a = it.aiShape;
  el.textContent = !a ? '' : a.fits === null ? (a.letter ? '🤖?' : '🤖✗') : a.fits ? '🤖✓' : '🤖!';
}
function showAiGuessPanel(it) {
  const row = $('reviewAiRow'), ok = $('reviewAiOk'), a = it.aiShape, ex = expectOf(it);
  $('reviewAiFix').hidden = true;
  $('reviewAiFixBtn').hidden = !a;
  if (!a) { row.hidden = ok.hidden = true; return; }
  row.hidden = false; ok.hidden = true;
  if (a.fixed) { row.textContent = `✏ ${T('You corrected Qwen', 'תיקנת את Qwen')}: ${a.why} (${a.fits ? T('the shape is fine', 'הצורה תקינה') : T('the shape is not fine', 'הצורה לא תקינה')}) – ${T('saved as a rule', 'נשמר ככלל')}`; return; }
  if (a.fits === null) {
    row.textContent = a.letter ? `🤖 ${T('Qwen: it looks like a written letter, not a spot – choose which one.', 'Qwen: זה נראה כמו אות כתובה ולא כתם – בחר איזו.')}${a.why ? ` ${a.why}` : ''}`
      : `🤖 ${T('Qwen: it looks like an ink spot, not a letter.', 'Qwen: זה נראה כמו כתם ולא אות.')}${a.why ? ` ${a.why}` : ''}`;
    if (!a.letter) { ok.hidden = false; ok.textContent = T('✓ OK – not a letter', '✓ אישור – לא אות'); ok.onclick = () => decide(null); }
  } else if (a.fits) {
    row.textContent = `🤖 ${T(`Qwen: by the text this is ${ex}, and the shape fits ${ex}.`, `Qwen: לפי הנוסח זו ${ex}, והצורה מתאימה ל־${ex}.`)}${a.why ? ` ${a.why}` : ''}`;
  } else {
    row.textContent = `🤖 ${T(`Qwen: by the text this must be ${ex}, but something in the shape does not fit:`, `Qwen: לפי הנוסח זו אמורה להיות ${ex}, אבל משהו בצורה לא מתאים:`)} ${a.why || ''}`;
  }
}
// The sofer corrects Qwen's comment on a letter: his words become a rule (as his answers on marked places do)
$('reviewAiFixBtn').onclick = () => {
  const box = $('reviewAiFix'); box.hidden = !box.hidden;
  if (!box.hidden) { $('reviewAiFixText').value = ''; $('reviewAiFixText').focus(); }
};
async function fixAiComment(fine) {
  const it = reviewSel && reviewSel.it; if (!it || !it.aiShape) return;
  const why = $('reviewAiFixText').value.trim();
  if (!why) { $('reviewAiFixText').focus(); toast(T('Write what is right first', 'כתוב קודם מה נכון')); return; }
  const ex = expectOf(it), before = { ...it.aiShape }, beforeGuess = it.aiGuess;
  const key = `reviewfix:${it.uid || it.id}`;
  const item = { key, kind: 'spot', letter: ex || null, verdict: fine ? 'kosher' : 'pasul', why, issueKind: 'shape',
    note: before.why ? `Qwen כתב: «${before.why}»` : '', image: viewPng(it.zoom || it.view) };
  const apply = async (shape, guess, learn) => {
    it.aiShape = shape; it.aiGuess = guess; await db.put('review', it);
    for (const c of $('reviewGrid').children) if (c._it === it) showAiGuess(c, it);
    if (reviewSel && reviewSel.it === it) showAiGuessPanel(it);
    if (learn) learnFromWords(item); else await forgetKey(key);
  };
  const after = { fits: fine, letter: true, why, fixed: true };
  await apply(after, fine ? ex : 'nofit', true);
  pushUndo({ label: T('correction of Qwen', 'תיקון של Qwen'), undo: () => apply(before, beforeGuess, false), redo: () => apply(after, fine ? ex : 'nofit', true) });
  toast(`📏 ${T('Saved – Qwen makes it a rule', 'נשמר – Qwen הופך את זה לכלל')}`);
}
$('reviewAiFixOk').onclick = () => fixAiComment(true);
$('reviewAiFixBad').onclick = () => fixAiComment(false);
$('reviewAiFixText').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.isComposing) { e.preventDefault(); fixAiComment(true); } });

async function guessReview() {
  const job = ++guessJob;
  const todo = reviewItems.filter((it) => !it.aiShape);
  if (!todo.length || !(await aiOk())) { $('reviewAi').textContent = ''; return; }
  const rules = await getRules().catch(() => []);
  let n = 0;
  for (const it of todo) {
    if (job !== guessJob || $('review').hidden) break;
    if (!reviewItems.includes(it)) continue;
    $('reviewAi').textContent = `🤖 ${T(`Qwen is going through the letters: ${n + 1} of ${todo.length}. Tap OK or fix.`, `Qwen עובר על האותיות: ${n + 1} מתוך ${todo.length}. לחץ אישור או תקן.`)}`;
    const ex = expectOf(it);
    try {
      it.aiShape = await checkShape({ image: viewPng(it.zoom || it.view), expect: ex, rules: ex ? rules.filter((r) => (r.letters || []).includes(ex)) : [] });
      it.aiGuess = it.aiShape.fits === null ? (it.aiShape.letter ? '' : 'none') : it.aiShape.fits ? ex : 'nofit';
    } catch { if (!(await aiOk())) break; continue; }
    n++;
    if (reviewItems.includes(it)) { await db.put('review', it); for (const c of $('reviewGrid').children) if (c._it === it) showAiGuess(c, it); if (reviewSel && reviewSel.it === it) showAiGuessPanel(it); }
  }
  if (job === guessJob) $('reviewAi').textContent = n ? T('🤖 Qwen looked at each shape (🤖✓ fits the letter of the text, 🤖! something does not fit).', '🤖 Qwen בדק כל צורה (🤖✓ מתאימה לאות שבנוסח, 🤖! משהו לא מתאים).') : '';
}

// ---------- 10: rules that disagree ----------
const conflictsOf = async () => (await db.get('aiConflicts')) || [];
async function checkConflicts(onlyId = null) {
  if (!(await aiOk())) return 0;
  const rules = await getRules();
  let found;
  try { found = await findConflicts(rules, onlyId); } catch { return 0; }
  const ids = new Set(rules.map((r) => r.id));
  const dismissed = new Set((await db.get('aiConflictsOk')) || []);
  const key = (c) => [c.a, c.b].sort().join('|');
  const list = (await conflictsOf()).filter((c) => ids.has(c.a) && ids.has(c.b));
  let added = 0;
  for (const c of found) if (!dismissed.has(key(c)) && !list.some((o) => key(o) === key(c))) { list.push(c); added++; }
  await db.set('aiConflicts', list);
  if (added) toast(`⚠ ${T('Two of your rules disagree – see Library & AI', 'שניים מהכללים שלך סותרים – ראה ספרייה ובינה')}`);
  showAiLine(); if (!$('library').hidden) showConflicts();
  return added;
}
$('aiConflictsGo').onclick = async () => {
  const box = $('aiConflicts');
  if (!(await aiOk())) { box.innerHTML = `<p class="small">${T('Qwen is not connected.', 'Qwen לא מחובר.')}</p>`; return; }
  $('aiConflictsGo').disabled = true; box.innerHTML = `<p class="small">${thinking()}</p>`;
  const added = await checkConflicts();
  $('aiConflictsGo').disabled = false;
  await showConflicts();
  if (!added && !(await conflictsOf()).length) box.innerHTML = `<p class="small">✓ ${T('No disagreements were found between your rules.', 'לא נמצאו סתירות בין הכללים שלך.')}</p>`;
};
async function showConflicts() {
  const box = $('aiConflicts'); box.innerHTML = '';
  const rules = await getRules(), by = new Map(rules.map((r) => [r.id, r]));
  const list = (await conflictsOf()).filter((c) => by.has(c.a) && by.has(c.b));
  for (const c of list) {
    const A = by.get(c.a), B = by.get(c.b);
    const card = document.createElement('div'); card.className = 'conflict';
    card.innerHTML = `<div class="conflict-why"><b>⚠ ${T('These two rules disagree', 'שני הכללים האלה סותרים')}</b><br><span></span></div><div class="conflict-pair"></div>
      <div class="row wrap"><button type="button" class="explain">🎤 ${T('I will explain in my own words', 'אסביר במילים שלי')}</button><button type="button" class="dismiss">${T('They do not disagree', 'הם לא סותרים')}</button></div>`;
    card.querySelector('.conflict-why span').textContent = c.why;
    for (const [R, O] of [[A, B], [B, A]]) {
      const side = document.createElement('div'); side.className = 'conflict-side';
      side.innerHTML = `${R.img ? '<img alt="">' : `<div class="noimg">${T('no picture', 'אין תמונה')}</div>`}<b></b><div class="small"></div><button type="button" class="primary">✓ ${T('This rule is right', 'הכלל הזה נכון')}</button>`;
      if (R.img) side.querySelector('img').src = `data:image/jpeg;base64,${R.img}`;
      side.querySelector('b').textContent = `${R.verdict === 'kosher' ? '✓ ' + T('kosher', 'כשר') : R.verdict === 'mehudar' ? '★ ' + T('mehudar', 'הידור') : '✗ ' + T('not kosher', 'פסול')}: ${R.rule}`;
      side.querySelector('.small').textContent = `${T('From your words', 'מהמילים שלך')}: "${(R.from && R.from.why) || ''}" · ${dateStr(R.date)}`;
      side.querySelector('button').onclick = async () => {
        if (!confirm(T(`Keep this rule and delete the other one?\n"${O.rule}"`, `להשאיר את הכלל הזה ולמחוק את השני?\n"${O.rule}"`))) return;
        await deleteRule(O.id); await db.set('aiConflicts', (await conflictsOf()).filter((x) => x !== c && x.a !== O.id && x.b !== O.id));
        showConflicts(); showAiSection(); showAiLine();
      };
      card.querySelector('.conflict-pair').appendChild(side);
    }
    card.querySelector('.explain').onclick = async () => {
      const why = await askWhy({ title: T('Which is right, and when?', 'מה נכון, ומתי?'), text: T(`Rule 1: "${A.rule}"\nRule 2: "${B.rule}"\nExplain what is right. Qwen will write one rule instead of both.`, `כלל 1: "${A.rule}"\nכלל 2: "${B.rule}"\nהסבר מה נכון. Qwen יכתוב כלל אחד במקום שניהם.`) });
      if (!why) return;
      await db.set('aiConflicts', (await conflictsOf()).filter((x) => x !== c));
      learnFromWords({ kind: 'conflict', why, ruleA: A.rule, ruleB: B.rule, image: A.img || B.img, replaces: [A.id, B.id], key: `conflict:${A.id}:${B.id}`, letter: (A.letters || [])[0] || null });
      card.innerHTML = `<p class="small">${T('Saved. Qwen is writing the new rule…', 'נשמר. Qwen כותב את הכלל החדש…')}</p>`;
    };
    card.querySelector('.dismiss').onclick = async () => {
      const ok = (await db.get('aiConflictsOk')) || []; ok.push([c.a, c.b].sort().join('|')); await db.set('aiConflictsOk', ok.slice(-500));
      await db.set('aiConflicts', (await conflictsOf()).filter((x) => x !== c)); showConflicts(); showAiLine();
    };
    box.appendChild(card);
  }
}

// ---------- 12: a daily summary of what Qwen learned ----------
$('aiDaily').onchange = async () => { await db.set('aiDaily', $('aiDaily').checked); if ($('aiDaily').checked && !(await db.get('aiDailySeen'))) await db.set('aiDailySeen', Date.now() - 864e5); };
async function showDaily() {
  const box = $('aiDailyBox'); box.hidden = true;
  if (!(await db.get('aiDaily'))) return;
  const seen = (await db.get('aiDailySeen')) || 0;
  if (new Date(seen).toDateString() === new Date().toDateString()) return; // once a day
  const fresh = (await getRules()).filter((r) => r.date > seen);
  if (!fresh.length) return;
  box.hidden = false;
  box.innerHTML = `<b>🤖 ${T(`What Qwen learned since ${dateStr(seen)} (${fresh.length} new rules)`, `מה ש־Qwen למד מאז ${dateStr(seen)} (${fresh.length} כללים חדשים)`)}</b>
    <div class="small">${T('Check that it understood you. 🗑 deletes a rule that is wrong.', 'בדוק שהוא הבין אותך. 🗑 מוחק כלל שגוי.')}</div><div class="ai-rules"></div>
    <div class="row"><button type="button" class="primary">${T('I checked ✓', 'בדקתי ✓')}</button></div>`;
  const list = box.querySelector('.ai-rules');
  for (const r of fresh) {
    const d = document.createElement('div');
    d.innerHTML = '<span><b></b><br><span class="small"></span></span><button type="button">🗑</button>';
    d.querySelector('b').textContent = r.rule;
    d.querySelector('.small').textContent = `${T('From your words', 'מהמילים שלך')}: "${(r.from && r.from.why) || ''}"`;
    d.querySelector('button').onclick = async () => { await toTrash('rule', r.rule, r); await deleteRule(r.id); d.remove(); showAiLine(); };
    list.appendChild(d);
  }
  box.querySelector('.row button').onclick = async () => { await db.set('aiDailySeen', Date.now()); box.hidden = true; };
}

// ---------- 14: polite WhatsApp reminders for customers who are due ----------
$('aiRemind').onchange = async () => { await db.set('aiRemind', $('aiRemind').checked); };
async function showReminders(due) {
  const auto = !!(await db.get('aiRemind'));
  const cache = (await db.get('aiReminders')) || {};
  const business = (await db.get('business')) || {};
  const byCust = new Map();
  for (const d of due) { if (!byCust.has(d.customer.uid)) byCust.set(d.customer.uid, { customer: d.customer, items: [], due: d.due }); byCust.get(d.customer.uid).items.push(d.item); }
  const box = document.createElement('div'); box.className = 'reminders';
  $('dueBox').appendChild(box);
  const todo = [];
  for (const g of byCust.values()) {
    const key = `${g.customer.uid}:${new Date(g.due).toDateString()}`;
    const row = document.createElement('div'); row.className = 'reminder';
    row.innerHTML = `<b></b> <button type="button" class="make">🤖 ${T('WhatsApp reminder', 'תזכורת לוואטסאפ')}</button><div class="out" hidden><textarea rows="3" dir="rtl"></textarea><div class="row wrap"><button type="button" class="wa primary">💬 ${T('Send on WhatsApp', 'שלח בוואטסאפ')}</button><button type="button" class="cp">📋 ${T('Copy', 'העתק')}</button></div></div><div class="small msg"></div>`;
    row.querySelector('b').textContent = g.customer.name;
    const ta = row.querySelector('textarea'), msg = row.querySelector('.msg');
    const showText = (t) => { ta.value = t; row.querySelector('.out').hidden = false; row.querySelector('.make').hidden = true; msg.textContent = g.customer.phone ? '' : T('No phone number for this customer – add it in the customer card, or send from WhatsApp yourself.', 'אין מספר טלפון ללקוח הזה – הוסף אותו בכרטיס הלקוח, או שלח בעצמך מוואטסאפ.'); };
    const make = async (now) => {
      if (!(await aiOk())) { msg.textContent = T('Qwen is not connected.', 'Qwen לא מחובר.'); return; }
      msg.textContent = thinking();
      try {
        const t = await reminderText({ customer: g.customer.name, items: g.items.map((it) => ({ name: it.name, last: it.lastCheck ? dateStr(it.lastCheck) : '' })), business: [business.sofer, business.name].filter(Boolean).join(' – '), now });
        const c = (await db.get('aiReminders')) || {}; c[key] = t; await db.set('aiReminders', c);
        showText(t);
      } catch (e) { msg.textContent = qwenErr(e); }
    };
    row.querySelector('.make').onclick = () => make(true);
    row.querySelector('.wa').onclick = () => window.open(g.customer.phone ? waLink(g.customer.phone, ta.value) : `https://wa.me/?text=${encodeURIComponent(ta.value)}`, '_blank');
    row.querySelector('.cp').onclick = () => copyText(ta.value, msg);
    if (cache[key]) showText(cache[key]); else if (auto) todo.push(() => make(false));
    box.appendChild(row);
  }
  for (const f of todo) { if ($('customers').hidden) break; await f(); }
}

// ---------- the "ask Qwen" box (help, a customer) ----------
function openAsk({ title, text, placeholder, run }) {
  $('askTitle').textContent = title; $('askText').textContent = text;
  const inp = $('askInput'); inp.value = ''; inp.placeholder = placeholder;
  $('askStatus').replaceChildren(); $('askAnswer').replaceChildren(); $('askGo').disabled = false;
  $('askMic').hidden = !Speech;
  $('askBox').hidden = false; setTimeout(() => inp.focus(), 50);
  $('askMic').onclick = () => listen(inp, $('askMic'), () => {});
  $('askGo').onclick = async () => {
    const question = inp.value.trim(); if (!question) return;
    if (rec && recStop) recStop();
    // fresh places for this answer: a late answer to an earlier question goes nowhere
    const out = document.createElement('div'), st = document.createElement('div');
    $('askAnswer').replaceChildren(out); $('askStatus').replaceChildren(st);
    $('askGo').disabled = true;
    try { await run(question, out, st); } finally { if ($('askStatus').firstChild === st) $('askGo').disabled = false; }
  };
}
$('askInput').addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('askGo').click(); } });
$('askClose').onclick = () => { if (rec && recStop) recStop(); $('askBox').hidden = true; };
$('askBox').addEventListener('click', (e) => { if (e.target === $('askBox')) $('askClose').click(); });

// ---------- 15: help – ask Qwen how to do anything in the app ----------
$('helpBtn').setAttribute('aria-label', T('Help', 'עזרה')); $('helpBtn').title = T('Help: ask how to do something', 'עזרה: שאל איך עושים משהו');
$('helpBtn').onclick = () => openAsk({
  title: T('Help – ask how to do something', 'עזרה – שאל איך עושים משהו'),
  text: T('Ask in your own words, for example: "How do I get the pairing code?" Qwen knows every page and button of the app.', 'שאל במילים שלך, למשל: "איך מקבלים את קוד הצימוד?" Qwen מכיר כל דף וכל כפתור באפליקציה.'),
  placeholder: T('How do I…?', 'איך…?'),
  run: async (question, out, st) => {
    if (!(await aiOk())) { st.textContent = T('Qwen is not connected, so it cannot answer. Library & AI → "Install the AI".', 'Qwen לא מחובר ולכן לא יכול לענות. ספרייה ובינה ← "התקן בינה מלאכותית".'); return; }
    st.textContent = thinking();
    try { const a = await helpAnswer(question, (t) => { out.hidden = false; out.textContent = t; }); out.hidden = false; out.textContent = a; st.textContent = ''; }
    catch (e) { st.textContent = qwenErr(e); }
  },
});

// ---------- 13: ask about a customer – everything you did for him, with dates ----------
$('askCustBtn').onclick = () => openAsk({
  title: T('Ask about a customer', 'שאל על לקוח'),
  text: T('For example: "Show me Mr. Cohen\'s stuff". You get everything you did for him: checks, photos, notes and certificates, with dates.', 'למשל: "תראה לי את הדברים של מר כהן". תקבל כל מה שעשית ללקוח: בדיקות, תמונות, הערות ותעודות, עם תאריכים.'),
  placeholder: T('Which customer?', 'על איזה לקוח?'),
  run: async (question, out, st) => {
    const list = await C.customers();
    if (!list.length) { st.textContent = T('There are no customers yet.', 'עוד אין לקוחות.'); return; }
    // a name written exactly in the question needs no AI
    const norm = (t) => String(t).replace(/["'״׳.,]/g, '').trim();
    const qn = norm(question);
    let hits = list.filter((c) => c.name && qn.includes(norm(c.name)));
    if (hits.length !== 1) hits = list.filter((c) => norm(c.name).split(/\s+/).filter((w) => w.length > 1).some((w) => qn.split(/\s+/).includes(w)));
    let cust = hits.length === 1 ? hits[0] : null;
    if (!cust) {
      if (!(await aiOk())) { st.textContent = T('No customer with this name was found (and Qwen is not connected).', 'לא נמצא לקוח בשם הזה (ו־Qwen לא מחובר).'); return; }
      st.textContent = thinking();
      try { const i = await whichCustomer(question, list.map((c) => c.name)); cust = i >= 0 ? list[i] : null; } catch (e) { st.textContent = qwenErr(e); return; }
    }
    if (!cust) { st.textContent = T('I did not find this customer. Try writing the name as it is in the list.', 'לא מצאתי את הלקוח הזה. נסה לכתוב את השם כמו ברשימה.'); return; }
    st.textContent = '';
    await customerFile(cust, out);
  },
});
async function customerFile(c, out) {
  out.hidden = false; out.innerHTML = '';
  const h = document.createElement('div'); h.className = 'cust-file';
  const items = await C.itemsOf(c.uid);
  h.innerHTML = `<h3></h3><div class="small det"></div><div class="row"><button type="button" class="open">👤 ${T('Open the customer card', 'פתח את כרטיס הלקוח')}</button></div><h4>${T('Items', 'פריטים')}</h4><ul class="its"></ul><h4>${T('What you did, by date', 'מה עשית, לפי תאריך')}</h4><div class="evs small">…</div>`;
  h.querySelector('h3').textContent = c.name;
  h.querySelector('.det').textContent = [c.phone && `${T('Phone', 'טלפון')}: ${c.phone}`, c.address && `${T('Address', 'כתובת')}: ${c.address}`, c.notes && `${T('Notes', 'הערות')}: ${c.notes}`, c.created && `${T('Customer since', 'לקוח מאז')} ${dateStr(c.created)}`].filter(Boolean).join(' · ');
  h.querySelector('.open').onclick = () => { $('askBox').hidden = true; openCustomer(c.uid); };
  const ul = h.querySelector('.its');
  for (const it of items) {
    const li = document.createElement('li'); const due = C.nextDue(it);
    li.textContent = `${it.name}${it.kind && it.kind !== 'mezuzah' ? ` (${it.kind})` : ''} – ${it.lastCheck ? `${T('last checked', 'נבדק לאחרונה')} ${dateStr(it.lastCheck)}` : T('not checked yet', 'עוד לא נבדק')}${due ? ` · ${T('next', 'הבא')} ${dateStr(due)}` : ''}`;
    ul.appendChild(li);
  }
  if (!items.length) ul.innerHTML = `<li>${T('none', 'אין')}</li>`;
  out.appendChild(h);
  // the checks: on this device, and every check the PC keeps
  const local = (await db.all('scans')).filter((s) => s.customerUid === c.uid);
  const map = new Map(local.map((s) => [s.uid, { ...s, here: true }]));
  try {
    const pc = await (await pcRequest('/api/scans', { timeout: 8000 })).json();
    for (const s of pc || []) if (s.customerUid === c.uid && !map.has(s.uid)) map.set(s.uid, { ...s, pc: true });
  } catch { /* the PC is not reachable: only this device */ }
  const evs = [...map.values()].sort((a, b) => b.date - a.date);
  const box = h.querySelector('.evs'); box.innerHTML = '';
  if (!evs.length) box.textContent = T('No checks saved yet.', 'עוד אין בדיקות שמורות.');
  for (const s of evs) {
    const v = s.result ? VERDICTS.find((x) => x.id === s.result.verdict) : s.verdict ? VERDICTS.find((x) => x.id === s.verdict) : null;
    const ev = document.createElement('div'); ev.className = 'cust-ev';
    ev.innerHTML = '<div class="ph"></div><div class="tx"><b></b><div class="lines"></div><div class="row wrap"></div></div>';
    ev.querySelector('b').textContent = `${dateTimeStr(s.date)} · ${s.itemName || ''}`;
    const lines = [];
    lines.push(`${T('Check', 'בדיקה')}: ${s.stats ? T(`${s.stats.matched}/${s.stats.expected} letters, ${(s.issues || []).length || s.nIssues || 0} places marked`, `${s.stats.matched}/${s.stats.expected} אותיות, ${(s.issues || []).length || s.nIssues || 0} מקומות סומנו`) : ''}`);
    if (v) lines.push(`📜 ${T('Result / certificate', 'תוצאה / תעודה')}: ${T(v.en, v.he)}${s.result && s.result.notes ? ` – ${s.result.notes}` : ''}`);
    const ans = (s.issues || []).filter((is) => is.answer);
    if (ans.length) lines.push(`${T('Your answers', 'התשובות שלך')}: ${ans.map((is) => `${VERDICT_HE[is.answer.verdict] || ''}${is.answer.why ? ` ("${is.answer.why}")` : ''}`).join(' · ')}`);
    if (s.style && (s.style.chosen || typeof s.style === 'string')) lines.push(`${T('Ktav', 'כתב')}: ${styleName(s.style.chosen || s.style)}${s.style.why ? ` – "${s.style.why}"` : ''}`);
    if (s.aiSummary) lines.push(`🤖 ${T('Summary sent', 'סיכום ללקוח')}: ${s.aiSummary}`);
    for (const t of lines) { const d = document.createElement('div'); d.textContent = t; ev.querySelector('.lines').appendChild(d); }
    const btns = ev.querySelector('.row');
    if (v) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = `🖨 ${T('Certificate', 'תעודה')}`;
      b.onclick = async () => printCertificate(certificateHTML({ business: (s.result && s.result.business) || (await db.get('business')) || {}, customerName: s.customerName || c.name, itemName: s.itemName || '', date: s.date, verdict: v.id, notes: (s.result && s.result.notes) || '', number: s.uid.slice(0, 8).toUpperCase() }));
      btns.appendChild(b);
    }
    box.appendChild(ev);
    // the photo (from this device, or from the PC)
    (async () => {
      let blob = s.photo || null;
      if (!blob && s.pc) { try { blob = await (await pcRequest(`/api/scans/${s.uid}/photo`, { timeout: 20000 })).blob(); } catch { /* none */ } }
      if (!blob) return;
      const img = document.createElement('img'); img.alt = ''; img.src = URL.createObjectURL(blob);
      img.onclick = () => window.open(img.src, '_blank');
      ev.querySelector('.ph').appendChild(img);
    })();
  }
}


// =====================================================================================================
// Version 1.0.4: framing, light-through check, spot check after a fix, voice read-out, undo, jobs, prices,
// statistics, student page, rules page, scribe, PIN, dark mode, backups.
// =====================================================================================================

// ---------- settings with an on/off switch ----------
const SETT_DEFAULT = { parts: false, room: false, jobRemind: false, jobDays: 7, prices: false };
let setts = { ...SETT_DEFAULT };
async function saveSetts(p) { Object.assign(setts, p); await db.set('setts', setts); }
const HE_LETTER = { א: 'אלף', ב: 'בית', ג: 'גימל', ד: 'דלת', ה: 'הא', ו: 'וו', ז: 'זין', ח: 'חית', ט: 'טית', י: 'יוד', כ: 'כף', ך: 'כף סופית', ל: 'למד', מ: 'מם', ם: 'מם סופית', נ: 'נון', ן: 'נון סופית', ס: 'סמך', ע: 'עין', פ: 'פא', ף: 'פא סופית', צ: 'צדי', ץ: 'צדי סופית', ק: 'קוף', ר: 'ריש', ש: 'שין', ת: 'תו' };
const tick = () => new Promise((r) => setTimeout(r, 30));
const jpeg64 = (cv, q = 0.85) => cv.toDataURL('image/jpeg', q).split(',')[1];
/** A square crop (size S) of a picture around (cx, cy), `side` picture pixels across. */
function cropSquare(src, cx, cy, side, S = 160) {
  const c = document.createElement('canvas'); c.width = c.height = S;
  const x = c.getContext('2d'); x.fillStyle = '#fff'; x.fillRect(0, 0, S, S);
  x.imageSmoothingEnabled = true; x.imageSmoothingQuality = 'high';
  x.drawImage(src, cx - side / 2, cy - side / 2, side, side, 0, 0, S, S);
  return c;
}
/** Pairs of pictures side by side (left | right), one pair under the other – one picture for Qwen. */
function pairsImage(pairs, S = 150) {
  const c = document.createElement('canvas'); c.width = S * 2 + 6; c.height = pairs.length * (S + 6) - 6;
  const x = c.getContext('2d'); x.fillStyle = '#888'; x.fillRect(0, 0, c.width, c.height);
  pairs.forEach(([a, b], i) => { x.drawImage(a, 0, i * (S + 6), S, S); x.drawImage(b, S + 6, i * (S + 6), S, S); });
  return c;
}

// ---------- 1 + 2: the photo with the green frame, before the check ----------
let partsJob = 0;
function chooseFrame(img, w, h, opt = {}) {
  return new Promise((resolve) => {
    show('frame', false);
    const found = opt.found || null; // where the klaf was found (null = the whole photo)
    const whole = [[0, 0], [w, 0], [w, h], [0, h]];
    let quad = (found || whole).map((p) => [...p]);
    const cv = $('frameCanvas'), sc = Math.min(1, 1400 / Math.max(w, h));
    cv.width = Math.max(1, Math.round(w * sc)); cv.height = Math.max(1, Math.round(h * sc));
    const base = document.createElement('canvas'); base.width = cv.width; base.height = cv.height;
    base.getContext('2d').drawImage(img, 0, 0, base.width, base.height);
    const fit = () => { const ww = $('frameWrap').clientWidth || 360; cv.style.width = `${Math.min(ww, (Math.max(220, window.innerHeight - 350) * cv.width) / cv.height)}px`; }; // the picture and its buttons fit the window
    fit();
    const ctx = cv.getContext('2d');
    const u = () => cv.width / (cv.clientWidth || cv.width);
    const draw = () => {
      ctx.drawImage(base, 0, 0);
      const pts = quad.map(([x, y]) => [x * sc, y * sc]);
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, cv.width, cv.height);
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
      ctx.fillStyle = 'rgba(0,0,0,.45)'; ctx.fill('evenodd'); ctx.restore();
      ctx.beginPath(); pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y))); ctx.closePath();
      ctx.lineWidth = 3 * u(); ctx.strokeStyle = '#3ddc84'; ctx.stroke();
      for (const [x, y] of pts) { ctx.beginPath(); ctx.arc(x, y, 14 * u(), 0, Math.PI * 2); ctx.fillStyle = 'rgba(61,220,132,.35)'; ctx.fill(); ctx.lineWidth = 3 * u(); ctx.stroke(); }
    };
    draw();
    let drag = -1;
    const pos = (e) => { const r = cv.getBoundingClientRect(); return [((e.clientX - r.left) * cv.width) / r.width / sc, ((e.clientY - r.top) * cv.height) / r.height / sc]; };
    cv.onpointerdown = (e) => {
      const [x, y] = pos(e); let best = -1, bd = (48 * u()) / sc;
      quad.forEach(([qx, qy], i) => { const d = Math.hypot(qx - x, qy - y); if (d < bd) { bd = d; best = i; } });
      if (best < 0) return;
      drag = best; try { cv.setPointerCapture(e.pointerId); } catch { /* ignore */ } e.preventDefault();
    };
    cv.onpointermove = (e) => { if (drag < 0) return; const [x, y] = pos(e); quad[drag] = [Math.min(w, Math.max(0, x)), Math.min(h, Math.max(0, y))]; draw(); };
    cv.onpointerup = cv.onpointercancel = () => { if (drag >= 0) { drag = -1; runParts(); } };
    window.addEventListener('resize', fit);
    const isWhole = () => quad.every((p, i) => Math.hypot(p[0] - whole[i][0], p[1] - whole[i][1]) < 2);
    const done = (v) => { frameLeave = null; partsJob++; window.removeEventListener('resize', fit); cv.onpointerdown = cv.onpointermove = cv.onpointerup = null; resolve(v); };
    frameLeave = () => done('back'); // the sofer pressed "back" on the frame page: nothing is checked
    $('frameGo').onclick = () => done(isWhole() ? { whole: true } : quad.map((p) => [...p]));
    $('frameRetake').onclick = () => done(null);
    $('frameRetake').textContent = opt.scan ? T('🖨 Scan again', '🖨 סרוק שוב') : T('📷 Retake', '📷 צלם שוב');
    $('frameReset').onclick = () => { quad = (found || whole).map((p) => [...p]); draw(); runParts(); };
    $('frameWhole').onclick = () => { quad = whole.map((p) => [...p]); draw(); runParts(); };
    $('frameReset').hidden = !found;
    const box = $('frameParts'); box.hidden = true;
    // 2: which lines look blurry or dark (measured here; Qwen looks at that part and says it in words)
    const runParts = async () => {
      if (!setts.parts || opt.parts === false || !opt.lines) return;
      const my = ++partsJob;
      box.hidden = false; box.className = 'note'; box.textContent = T('Looking at every part of the photo…', 'בודק כל חלק בתמונה…');
      await tick();
      let info; try { info = await opt.lines(isWhole() ? null : quad.map((p) => [...p])); } catch { box.hidden = true; return; }
      if (my !== partsJob) return;
      if (!info.weak.length) { box.textContent = `✓ ${T('Every part of the photo looks sharp and bright enough.', 'כל חלקי התמונה נראים חדים ומוארים מספיק.')}`; return; }
      const say = (x) => (x.from === x.to ? T(`line ${x.from} looks ${x.why === 'dark' ? 'dark' : 'blurry'}`, `שורה ${x.from} ${x.why === 'dark' ? 'חשוכה' : 'מטושטשת'}`) : T(`lines ${x.from}–${x.to} look ${x.why === 'dark' ? 'dark' : 'blurry'}`, `שורות ${x.from}–${x.to} ${x.why === 'dark' ? 'חשוכות' : 'מטושטשות'}`));
      box.className = 'note warn';
      box.innerHTML = `<b></b><div class="small">${opt.scan ? T('Scan the klaf again – or press "It\'s okay" to go on.', 'סרוק שוב את הקלף – או לחץ "זה בסדר" כדי להמשיך.') : T('Photograph this part again (or the whole klaf) – or press "It\'s okay" to go on.', 'צלם שוב את החלק הזה (או את כל הקלף) – או לחץ "זה בסדר" כדי להמשיך.')}</div><div class="ai small"></div>
        <div class="row"><button type="button" class="primary ok">✓ ${T('It\'s okay, continue', 'זה בסדר, המשך')}</button><button type="button" class="again">${opt.scan ? `🖨 ${T('Scan again', 'סרוק שוב')}` : `📷 ${T('Retake', 'צלם שוב')}`}</button></div>`;
      box.querySelector('b').textContent = `⚠ ${info.weak.map(say).join(' · ')}`;
      box.querySelector('.ok').onclick = () => $('frameGo').click();
      box.querySelector('.again').onclick = () => $('frameRetake').click();
      if (!(await aiOk())) return;
      const ai = box.querySelector('.ai');
      for (const x of info.weak.slice(0, 2)) {
        if (my !== partsJob) return;
        ai.textContent = thinking();
        try { const r = await partProblem({ image: partImage(info, x.from, x.to), from: x.from, to: x.to, why: x.why }); if (my !== partsJob) return; const d = document.createElement('div'); d.textContent = `🤖 ${r.say}`; ai.before(d); } catch { break; }
      }
      if (my === partsJob) ai.textContent = '';
    };
    runParts();
  });
}

// ---------- 15: the door / room of each mezuzah ----------
// the sofer's own list of doors / rooms (he can add to it); a room typed in the box is used only for this mezuzah
const ROOMS = ['דלת כניסה', 'מטבח', 'חדר שינה', 'ממ״ד', 'חדר הורים'];
const roomList = async () => (await db.get('roomList')) || ROOMS;
function itemLabel(it) {
  if (!it) return '';
  const extra = setts.room ? [it.room && it.room !== it.name ? it.room : '', it.mark].filter(Boolean) : [];
  return extra.length ? `${it.name} (${extra.join(' · ')})` : it.name;
}
let roomSel = '';
function showRoomBox(it) {
  const box = $('roomBox');
  if (!setts.room || !it) { box.hidden = true; return; }
  box.hidden = false; roomSel = it.room || '';
  $('roomInput').value = roomSel;
  $('roomList').hidden = true;
  $('roomMark').value = it.mark || '';
}
/**
 * The list of doors / rooms under a box: "➕ add to the list" first, then the sofer's list (✕ takes one off it).
 * onPick(room) is called with the room chosen. A room typed in the box itself is not added to the list.
 */
async function fillRoomMenu(input, ul, onPick, current) {
  const seq = (ul._seq = (ul._seq || 0) + 1);
  const list = await roomList();
  if (seq !== ul._seq) return; // a newer call (a click right after the focus) fills it
  ul.innerHTML = '';
  const add = document.createElement('li'); add.className = 'room-add'; add.tabIndex = 0;
  add.textContent = `➕ ${T('Add to the list', 'הוסף לרשימה')}`;
  const addNew = async () => {
    const v = (prompt(T('New door / room for the list:', 'דלת / חדר חדש לרשימה:'), input.value.trim()) || '').trim();
    if (!v) return;
    const l = await roomList(); if (!l.includes(v)) await db.set('roomList', [...l, v]);
    onPick(v);
  };
  add.onclick = addNew;
  add.onkeydown = (e) => { if (e.key === 'Enter') addNew(); };
  ul.appendChild(add);
  for (const r of list) {
    const li = document.createElement('li'); li.tabIndex = 0; li.classList.toggle('on', r === current);
    const n = document.createElement('span'); n.textContent = r; li.appendChild(n);
    const x = document.createElement('button'); x.type = 'button'; x.className = 'room-x'; x.textContent = '✕'; x.setAttribute('aria-label', T('Remove from the list', 'הסר מהרשימה'));
    x.onclick = async (e) => { e.stopPropagation(); if (!confirm(T(`Remove "${r}" from the list?`, `להסיר את "${r}" מהרשימה?`))) return; await db.set('roomList', (await roomList()).filter((y) => y !== r)); fillRoomMenu(input, ul, onPick, current); };
    li.appendChild(x);
    li.onclick = () => onPick(r);
    li.onkeydown = (e) => { if (e.key === 'Enter') onPick(r); };
    ul.appendChild(li);
  }
  ul.hidden = false;
}
const fillRoomList = () => fillRoomMenu($('roomInput'), $('roomList'), pickRoom, roomSel);
function pickRoom(v) { roomSel = v; $('roomInput').value = v; $('roomList').hidden = true; }
$('roomInput').onclick = fillRoomList;
$('roomInput').onfocus = fillRoomList;
$('roomInput').oninput = () => { roomSel = $('roomInput').value.trim(); }; // typed: only for this mezuzah, not added to the list
$('roomInput').onkeydown = (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); $('roomList').hidden = true; } };
// "which mezuzah of the customer": the same list of doors / rooms. A room chosen that the customer already has selects
// that mezuzah; any other (chosen or typed) becomes his new mezuzah when the photo is taken – typed ones are not added
// to the list.
function itemTyped() {
  state.target = null; $('roomBox').hidden = true;
  for (const x of $('itemPick').children) x.classList.remove('sel');
}
function pickItemRoom(v) {
  $('newItemName').value = v; $('newItemList').hidden = true;
  const li = [...$('itemPick').children].find((x) => x.dataset.name === v);
  if (li) li.click(); else itemTyped();
}
const fillItemRooms = () => fillRoomMenu($('newItemName'), $('newItemList'), pickItemRoom, $('newItemName').value.trim());
$('newItemName').onclick = fillItemRooms;
$('newItemName').onfocus = fillItemRooms;
$('newItemName').oninput = itemTyped;
$('newItemName').onkeydown = (e) => { if (e.key === 'Enter' || e.key === 'Escape') { e.preventDefault(); $('newItemList').hidden = true; } };
document.addEventListener('pointerdown', (e) => {
  for (const ul of document.querySelectorAll('.room-list:not([hidden])')) if (!ul.parentElement.contains(e.target)) ul.hidden = true;
});
async function saveRoomBox() {
  const t = state.target;
  if (!setts.room || !t || !t.item) return;
  const mark = $('roomMark').value.trim();
  if ((t.item.room || '') === roomSel && (t.item.mark || '') === mark) return;
  const r = await C.saveItem({ ...t.item, room: roomSel, mark });
  t.item = r; await queueRecords([], [r]);
}

// ---------- 17: jobs – which mezuzot are with me ----------
const JOB_NAMES = { here: () => T('With me – not checked yet', 'אצלי – עוד לא נבדקה'), checked: () => T('Checked', 'נבדקה'), ready: () => T('Ready to return', 'מוכנה להחזרה'), returned: () => T('Returned', 'הוחזרה') };
async function setJob(it, st, sync = true) {
  const now = Date.now(), old = it.job && it.job.state !== 'returned' ? it.job : null;
  const job = { ...(old || {}), state: st, since: st === 'here' && !old ? now : (old && old.since) || now, [`${st}At`]: now };
  const r = await C.saveItem({ ...it, job });
  await queueRecords([], [r]); if (sync) runSync();
  showJobBanner();
  return r;
}
const daysWith = (job) => Math.floor((Date.now() - (job.since || Date.now())) / 864e5);
async function activeJobs() {
  const items = (await db.all('items')).filter((i) => !i.deleted && i.job && i.job.state !== 'returned');
  const cs = new Map((await C.customers()).map((c) => [c.uid, c]));
  return items.map((it) => ({ it, c: cs.get(it.customerUid) })).filter((x) => x.c);
}
async function showJobBanner() {
  const jobs = await activeJobs();
  $('jobCount').textContent = jobs.length; $('jobCount').hidden = !jobs.length;
  const late = setts.jobRemind ? jobs.filter((j) => daysWith(j.it.job) > setts.jobDays) : [];
  const b = $('jobBanner'); b.hidden = !late.length;
  if (late.length) {
    b.textContent = `⏰ ${T(`${late.length} mezuzot have been with you more than ${setts.jobDays} days`, `${late.length} מזוזות אצלך יותר מ־${setts.jobDays} ימים`)}: ${[...new Set(late.map((j) => j.c.name))].slice(0, 4).join(', ')}`;
    b.onclick = () => show('jobs');
  }
}
async function openJobs() {
  const jobs = await activeJobs();
  const body = $('jobsBody'); body.innerHTML = '';
  const secs = [['here', T('📥 With me – not checked yet', '📥 אצלי – עוד לא נבדקו')], ['checked', T('🔍 Checked – waiting for the result', '🔍 נבדקו – מחכות לתוצאה')], ['ready', T('✅ Ready to return', '✅ מוכנות להחזרה')]];
  const biz = (await db.get('business')) || {};
  { // three counts at the top: with me now · checked · ready to return
    const n = (st) => jobs.filter((j) => j.it.job.state === st).length;
    const top = document.createElement('div'); top.className = 'job-sum';
    top.innerHTML = `<div class="dark"><b>${n('here')}</b>${T('with me now', 'אצלי עכשיו')}</div><div><b>${n('checked')}</b>${T('checked', 'נבדקו')}</div><div class="ready"><b>${n('ready')}</b>${T('ready to return', 'מוכנות להחזרה')}</div>`;
    body.appendChild(top);
  }
  for (const [st, title] of secs) {
    const list = jobs.filter((j) => j.it.job.state === st).sort((a, b) => a.it.job.since - b.it.job.since);
    const sec = document.createElement('div'); sec.className = 'job-sec';
    sec.innerHTML = `<h2></h2>`; sec.querySelector('h2').textContent = `${title} (${list.length})`;
    if (!list.length) { const p = document.createElement('p'); p.className = 'small'; p.textContent = T('None.', 'אין.'); sec.appendChild(p); }
    for (const { it, c } of list) {
      const d = daysWith(it.job), late = d > setts.jobDays;
      const row = document.createElement('div'); row.className = 'job-row';
      row.innerHTML = '<span class="who"><b></b><br><span class="small"></span></span>';
      row.querySelector('b').textContent = `${c.name} – ${itemLabel(it)}`;
      const sm = row.querySelector('.small');
      sm.textContent = `${T('with me since', 'אצלי מאז')} ${dateStr(it.job.since)} · ${T(`${d} days`, `${d} ימים`)}`;
      if (late) sm.classList.add('late');
      const btn = (txt, fn, cls = '') => { const b = document.createElement('button'); b.type = 'button'; b.textContent = txt; if (cls) b.className = cls; b.onclick = fn; row.appendChild(b); };
      if (st === 'here') { btn(`📷 ${T('Check now', 'בדוק עכשיו')}`, () => { state.target = { customer: c, item: it }; startCapture('check', true); }, 'primary'); btn(`✓ ${T('Checked', 'נבדקה')}`, async () => { await setJob(it, 'checked'); openJobs(); }); }
      if (st === 'checked') btn(`✓ ${T('Ready to return', 'מוכנה להחזרה')}`, async () => { await setJob(it, 'ready'); openJobs(); }, 'primary');
      if (st === 'ready') {
        btn(`↩ ${T('Returned to the customer', 'הוחזרה ללקוח')}`, async () => { await setJob(it, 'returned'); openJobs(); }, 'primary');
        if (c.phone) btn(`💬 ${T('Tell the customer', 'הודע ללקוח')}`, () => window.open(waLink(c.phone, `שלום ${c.name}, המזוזות שלך (${list.filter((x) => x.c === c).map((x) => x.it.name).join(', ')}) מוכנות ואפשר לאסוף אותן.${biz.name || biz.sofer ? `\n${[biz.sofer, biz.name].filter(Boolean).join(' – ')}` : ''}`), '_blank'));
      }
      btn('✕', async () => { if (confirm(T('Take it off the job list?', 'להוריד מרשימת העבודות?'))) { await setJob(it, 'returned'); openJobs(); } });
      sec.appendChild(row);
    }
    body.appendChild(sec);
  }
  fillJobAdd();
}
$('jobCust').oninput = fillJobAdd;
async function fillJobAdd() {
  const q = $('jobCust').value.trim().toLowerCase(), box = $('jobCustItems'); box.innerHTML = '';
  if (!q) return;
  for (const c of (await C.customers()).filter((x) => x.name.toLowerCase().includes(q)).slice(0, 8)) {
    const h = document.createElement('b'); h.textContent = c.name; box.appendChild(h);
    for (const it of await C.itemsOf(c.uid)) {
      const row = document.createElement('div'); row.className = 'job-it';
      const on = it.job && it.job.state !== 'returned';
      row.innerHTML = `<span></span><button type="button" ${on ? 'disabled' : ''}>${on ? JOB_NAMES[it.job.state]() : `📥 ${T('With me', 'אצלי')}`}</button>`;
      row.querySelector('span').textContent = itemLabel(it);
      row.querySelector('button').onclick = async () => { await setJob(it, 'here'); openJobs(); };
      box.appendChild(row);
    }
    const add = document.createElement('div'); add.className = 'job-it';
    add.innerHTML = `<input placeholder="${T('New mezuzah, e.g. Kitchen', 'מזוזה חדשה, למשל: מטבח')}"><button type="button">+ 📥</button>`;
    add.querySelector('button').onclick = async () => { const n = add.querySelector('input').value.trim(); if (!n) return; const it = await C.saveItem({ customerUid: c.uid, name: n }); await queueRecords([], [it]); await setJob(it, 'here'); openJobs(); };
    box.appendChild(add);
  }
  if (!box.children.length) {
    const b = document.createElement('button'); b.type = 'button'; b.className = 'big'; b.textContent = T(`+ New customer: ${$('jobCust').value}`, `+ לקוח חדש: ${$('jobCust').value}`);
    b.onclick = async () => { const c = await C.saveCustomer({ name: $('jobCust').value }); await queueRecords([c], []); fillJobAdd(); };
    box.appendChild(b);
  }
}

// ---------- 10: unfinished checks are kept (several), and opened again at the same place ----------
const OPEN_MAX = 8;
/** The unfinished checks, newest first (an older version kept only one, as 'openCheck'). */
async function openChecks() {
  let list = (await db.get('openChecks')) || [];
  const old = await db.get('openCheck');
  if (old) { list = [old, ...list.filter((o) => o.scanUid !== old.scanUid)]; await db.set('openChecks', list); await db.set('openCheck', null); }
  return list;
}
async function keepOpenCheck(scan, img, res, learned) {
  try {
    const zimg = (res.src && res.src.img) || img; // the zoom's own picture (a huge scan is kept smaller – see ZOOM_MAX_PIXELS)
    const c = document.createElement('canvas'); c.width = zimg.width; c.height = zimg.height;
    c.getContext('2d').drawImage(zimg, 0, 0);
    const src = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
    const oc = { scanUid: scan.uid, k: -1, src, scale: res.src.scale, sw: res.src.w, sh: res.src.h, spotViews: state.spotViews || [], learned: { sure: learned.sure, unsure: learned.unsure }, date: Date.now() };
    await db.set('openChecks', [oc, ...(await openChecks()).filter((o) => o.scanUid !== scan.uid)].slice(0, OPEN_MAX));
  } catch { /* too big for this device: the check itself is saved anyway */ }
}
let posTimer = 0;
function markPos(k) {
  clearTimeout(posTimer);
  posTimer = setTimeout(async () => {
    if (!state.lastScan) return;
    const list = await openChecks(), oc = list.find((o) => o.scanUid === state.lastScan.uid);
    if (oc) { oc.k = k; await db.set('openChecks', list); }
  }, 400);
}
async function finishOpenCheck(scan) { if (!scan) return; const list = await openChecks(); if (list.some((o) => o.scanUid === scan.uid)) await db.set('openChecks', list.filter((o) => o.scanUid !== scan.uid)); }
/** Done: the check counts as finished when every red place has an answer, or the result was saved. */
$('reportDone').addEventListener('click', () => {
  const scan = state.lastScan;
  if (scan && (scan.result || (scan.issues || []).every((is) => is.answer || is.okLike))) finishOpenCheck(scan);
});
async function showResume() {
  const box = $('resumeBox'), wrap = $('resumeWrap');
  box.innerHTML = ''; wrap.hidden = true;
  const all = await db.all('scans'), list = [];
  for (const oc of await openChecks()) { const scan = all.find((x) => x.uid === oc.scanUid); if (scan && scan.photo) list.push({ oc, scan }); }
  if (list.length !== (await openChecks()).length) await db.set('openChecks', list.map((x) => x.oc));
  if (!list.length) return;
  wrap.hidden = false;
  const fold = !!(await db.get('resumeFold')); $('resumeFold').checked = fold;
  // one closed line per unfinished check; opening it shows "continue" and "I finished with it"
  const line = ({ oc, scan }) => {
    const d = document.createElement('details'); d.className = 'resume-one';
    const left = (scan.issues || []).filter((is) => !is.answer && !is.okLike).length;
    d.innerHTML = `<summary><b></b> <span class="small"></span></summary><div class="row"><button type="button" class="primary go">▶ ${T('Continue from the same place', 'המשך מאותו מקום')}</button><button type="button" class="end">✓ ${T('I finished with it', 'סיימתי איתה')}</button></div>`;
    d.querySelector('b').textContent = scan.customerName ? `${scan.customerName} – ${scan.itemName}` : T('Check without a customer', 'בדיקה בלי לקוח');
    d.querySelector('.small').textContent = `· ${dateTimeStr(scan.date)} · ${oc.k >= 0 ? `${T('place', 'מקום')} ${oc.k + 1} · ` : ''}${T(`${left} without an answer`, `${left} בלי תשובה`)}`;
    d.querySelector('.go').onclick = () => resumeCheck(oc, scan);
    d.querySelector('.end').onclick = async () => { await finishOpenCheck(scan); showResume(); };
    return d;
  };
  if (fold) {
    const all1 = document.createElement('details'); all1.className = 'resume-all';
    all1.innerHTML = `<summary><b>▶ ${T(`Checks that were not finished (${list.length})`, `בדיקות שלא הסתיימו (${list.length})`)}</b></summary>`;
    for (const x of list) all1.appendChild(line(x));
    box.appendChild(all1);
  } else {
    const h = document.createElement('b'); h.className = 'resume-head'; h.textContent = `▶ ${list.length > 1 ? T(`Checks that were not finished (${list.length})`, `בדיקות שלא הסתיימו (${list.length})`) : T('A check that was not finished', 'בדיקה שלא הסתיימה')}`;
    box.appendChild(h);
    for (const x of list) box.appendChild(line(x));
  }
}
$('resumeFold').onchange = async () => { await db.set('resumeFold', $('resumeFold').checked); showResume(); };
/** The last checks, on the home page: a tap opens the check again (the unfinished ones are in the box above). */
const RECENT_N = 5;
async function showRecent() {
  const ul = $('recentList'), wrap = $('recentWrap');
  const open = new Set((await openChecks()).map((o) => o.scanUid));
  const scans = (await db.all('scans')).filter((x) => x.mode !== 'learn' && x.photo && x.w && x.h && !open.has(x.uid)).slice(-RECENT_N).reverse();
  ul.innerHTML = ''; wrap.hidden = !scans.length;
  for (const scan of scans) {
    const issues = scan.issues || [];
    const left = issues.filter((is) => !is.answer && !is.okLike).length;
    const v = scan.result && VERDICTS.find((x) => x.id === scan.result.verdict);
    const li = document.createElement('li');
    const b = document.createElement('button'); b.type = 'button'; b.className = 'recent-row';
    b.innerHTML = '<span class="rc-txt"><b></b><span class="small"></span></span><span class="rc-st"></span><i class="chev" aria-hidden="true">›</i>';
    b.querySelector('b').textContent = scan.customerName ? `${scan.customerName} – ${scan.itemName}` : T('Check without a customer', 'בדיקה בלי לקוח');
    b.querySelector('.small').textContent = `${T(`${issues.length} places`, issues.length === 1 ? 'מקום אחד' : `${issues.length} מקומות`)} · ${dateTimeStr(scan.date)}`;
    const st = b.querySelector('.rc-st');
    if (v) { st.textContent = T(v.en, v.he); st.classList.add(v.id === 'pasul' ? 'p' : v.id === 'needs-repair' ? 'm' : 'k'); }
    else if (left) { st.textContent = T(`${left} left`, left === 1 ? 'נשאר מקום אחד' : `נשארו ${left}`); st.classList.add('w'); }
    else st.textContent = issues.length ? T('all answered', 'הכול נענה') : '';
    b.onclick = () => resumeCheck({ scanUid: scan.uid, k: -1 }, scan);
    li.appendChild(b); ul.appendChild(li);
  }
}
/** A picture that is (almost) all black – a huge scan that the graphics card could not draw when it was saved. */
function blackPicture(img) {
  try {
    const c = document.createElement('canvas'); c.width = 64; c.height = 64;
    const x = c.getContext('2d', { willReadFrequently: true }); x.drawImage(img, 0, 0, 64, 64);
    const d = x.getImageData(0, 0, 64, 64).data; let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += d[i] + d[i + 1] + d[i + 2];
    return sum / (64 * 64 * 3) < 8;
  } catch { return false; }
}
// ---------- the raw scan: kept, so the klaf can be cut out of it again later ----------
const RAW_KEEP = 10; // the last 10 scans (a scan at 1200 dpi is a few MB)
async function keepRawScan(uid, img) {
  try {
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
    c.getContext('2d').drawImage(img, 0, 0);
    const blob = await new Promise((r) => c.toBlob(r, 'image/jpeg', 0.92));
    c.width = c.height = 0;
    if (!blob || blob.size < 1000) return;
    await db.set(`raw:${uid}`, blob);
    const list = ((await db.get('rawScans')) || []).filter((u) => u !== uid);
    list.push(uid);
    while (list.length > RAW_KEEP) await db.del('kv', `raw:${list.shift()}`);
    await db.set('rawScans', list);
    if (state.lastScan && state.lastScan.uid === uid && !$('report').hidden) $('recropBtn').hidden = false;
  } catch { /* not kept: the check itself is saved */ }
}
async function showRecrop() {
  const uid = state.lastScan && state.lastScan.uid;
  $('recropBtn').hidden = true;
  if (uid && ((await db.get('rawScans')) || []).includes(uid)) $('recropBtn').hidden = false;
}
$('recropBtn').onclick = async () => {
  const sc = state.lastScan; if (!sc) return;
  const blob = await db.get(`raw:${sc.uid}`);
  if (!blob) { $('recropBtn').hidden = true; return; }
  let img;
  try { img = await createImageBitmap(blob); } catch { alert(T('The raw scan could not be opened.', 'לא ניתן לפתוח את הסריקה המקורית.')); return; }
  // a new check of the same mezuzah, from the scan as it came from the scanner: the frame page shows all of it
  state.mode = 'check'; partsReset();
  state.rawScan = img;
  process(img);
};
async function resumeCheck(oc, scan) {
  show('busy', false); $('busyMsg').textContent = T('Opening the check…', 'פותח את הבדיקה…');
  try {
    const bmp = await createImageBitmap(scan.photo);
    const c = $('work'); c.width = scan.w; c.height = scan.h;
    const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(bmp, 0, 0, scan.w, scan.h);
    const rgba = new Uint8ClampedArray(await readPixels(ctx, 0, 0, scan.w, scan.h));
    let srcImg = null; try { if (oc.src) srcImg = await createImageBitmap(oc.src); } catch { /* the big zoom uses the klaf picture */ }
    if (srcImg && blackPicture(srcImg)) srcImg = null; // saved from a picture too big for the graphics card: black – use the klaf picture
    const res = { ok: true, rgba, w: scan.w, h: scan.h, issues: scan.issues || [], quality: scan.quality || { warnings: [] }, stats: scan.stats, letterH: scan.letterH, boxes: [], src: srcImg ? { img: srcImg, scale: oc.scale, w: oc.sw, h: oc.sh } : null };
    state.lastScan = scan; state.spotViews = oc.spotViews || []; state.mode = 'check'; state.compare = null;
    state.target = null;
    if (scan.customerUid && scan.itemUid) { const cu = await C.getCustomer(scan.customerUid), it = await C.getItem(scan.itemUid); if (cu && it) state.target = { customer: cu, item: it }; }
    showReport(res, oc.learned || { sure: 0, unsure: 0 });
    if (oc.k >= 0 && res.issues[oc.k]) setTimeout(() => focusIssue(oc.k), 150);
  } catch (e) { alert(T('The check could not be opened: ', 'לא ניתן לפתוח את הבדיקה: ') + e.message); show('home', false); }
}

// ---------- 8: undo / redo (as many steps as you like) ----------
const undoSt = [], redoSt = [];
function pushUndo(a) { undoSt.push(a); redoSt.length = 0; showUndo(); }
function showUndo() {
  // always shown, on every page (grey when there is nothing to undo / redo)
  $('undoBtn').hidden = $('redoBtn').hidden = false;
  $('undoBtn').disabled = $('homeUndo').disabled = !undoSt.length; $('redoBtn').disabled = $('homeRedo').disabled = !redoSt.length;
  $('undoBtn').title = undoSt.length ? `${T('Undo', 'ביטול')}: ${undoSt[undoSt.length - 1].label} (Ctrl+Z)` : T('Undo', 'ביטול');
  $('redoBtn').title = redoSt.length ? `${T('Redo', 'חזרה על הפעולה')}: ${redoSt[redoSt.length - 1].label} (Ctrl+Y)` : T('Redo', 'חזרה על הפעולה');
  $('homeUndo').title = $('undoBtn').title; $('homeRedo').title = $('redoBtn').title;
}
let undoBusy = false;
async function runUndo(redo = false) {
  if (undoBusy) return;
  const a = (redo ? redoSt : undoSt).pop(); if (!a) return;
  undoBusy = true;
  try { await (redo ? a.redo() : a.undo()); (redo ? undoSt : redoSt).push(a); toast(`${redo ? '↷' : '↶'} ${redo ? T('Done again', 'בוצע שוב') : T('Undone', 'בוטל')}: ${a.label}`); }
  catch (e) { toast(`${T('Could not', 'לא הצליח')}: ${e.message}`); }
  finally { undoBusy = false; showUndo(); }
}
showUndo();
$('undoBtn').onclick = () => runUndo(false);
$('homeUndo').onclick = () => runUndo(false);
$('homeRedo').onclick = () => runUndo(true);
$('redoBtn').onclick = () => runUndo(true);
document.addEventListener('keydown', (e) => {
  if (!(e.ctrlKey || e.metaKey) || /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName)) return;
  const k = e.key.toLowerCase();
  if (k === 'z' && !e.shiftKey) { e.preventDefault(); runUndo(false); }
  else if (k === 'y' || (k === 'z' && e.shiftKey)) { e.preventDefault(); runUndo(true); }
});
/** Put an answer on a place back as it was (null = no answer). */
async function restoreAnswer(is, ans, key) {
  const scan = state.lastScan;
  const k = current ? current.issues.indexOf(is) : -1;
  const li = k >= 0 ? $('issueList').children[k] : null;
  if (ans && li) { li.querySelector('.answer input').value = ans.why || ''; await saveAnswer(is, k, ans.verdict, li, ans.why, true); return; }
  delete is.answer;
  // a "kosher" answer had put the letter into the library: take it out again
  if (is._lib) { const s = await db.find('samples', (x) => x.uid === is._lib.uid); if (s) await db.del('samples', s.id); if (is._lib.item) await db.put('review', is._lib.item); is._lib = null; }
  const sv = state.spotViews && is.sv !== undefined ? state.spotViews[is.sv] : null;
  if (sv && scan) { const rec = { uid: `${scan.uid}-${is.sv}`, label: is.label || sv.label, zoom: null, marks: [] }; await saveSpot(rec); await queueMarks(rec); spotsChanged(); }
  await forgetKey(key);
  if (scan) await db.put('scans', scan);
  if (current && k >= 0) { fillIssueList(); applyCat(); drawReport(current, k); }
  await refreshLevel();
}
/** Undo of "this is the letter X" in the review list: the letter goes back to the list. */
async function unResolve(it, sample) {
  if (sample) {
    const s = await db.find('samples', (x) => x.uid === sample.uid); if (s) await db.del('samples', s.id);
    if (sample.spot) { const empty = { uid: sample.uid, label: sample.label, zoom: null, marks: [] }; await saveSpot(empty); await queueMarks(empty); spotsChanged(); }
  }
  await db.put('review', it);
  if (!$('review').hidden) openReview();
}
async function markEdit(it, fn) {
  fn(); await db.put('review', it);
  if (reviewSel && reviewSel.it === it) { showMarkCount(); if (!$('zoomBox').hidden) drawZoom(); }
}

// ---------- 9: arrow keys move between the places (on the PC) ----------
let selK = -1;
document.addEventListener('keydown', (e) => {
  if ($('report').hidden || !$('spotBox').hidden || !current || !current.issues || !current.issues.length) return;
  if (/^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName) || !$('whyBox').hidden || !$('askBox').hidden || e.ctrlKey || e.metaKey || e.altKey) return;
  const ids = shownIdx(); if (!ids.length) return;
  let at = ids.indexOf(selK);
  if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') at = Math.min(ids.length - 1, at + 1); // Hebrew: the next one is to the left
  else if (e.key === 'ArrowRight' || e.key === 'ArrowUp') at = Math.max(0, at - 1);
  else if (e.key === 'Enter' && selK >= 0) { e.preventDefault(); openSpot(selK); return; }
  else return;
  e.preventDefault();
  focusIssue(ids[at]);
  const li = $('issueList').children[ids[at]]; if (li) li.scrollIntoView({ block: 'nearest' });
});

// ---------- 5: brightness and contrast in the big zoom ----------
function spotFilter() {
  const b = Number($('spotBright').value), c = Number($('spotContrast').value);
  $('spotCanvas').style.filter = b === 1 && c === 1 ? '' : `brightness(${b}) contrast(${c})`;
}
$('spotBright').oninput = $('spotContrast').oninput = spotFilter;
$('spotLightReset').onclick = () => { $('spotBright').value = 1; $('spotContrast').value = 1; spotFilter(); };
for (const id of ['spotBright', 'spotContrast']) $(id).addEventListener('keydown', (e) => e.stopPropagation());

// ---------- 7: voice read-out: place after place, waits for "next", answers questions ----------
let voice = null;
const SpeechOut = typeof window !== 'undefined' && 'speechSynthesis' in window;
const heVoice = () => (SpeechOut ? speechSynthesis.getVoices().find((v) => /^(he|iw)/i.test(v.lang)) : null);
// the read-out: on the PC the helper's clear Hebrew voice (Piper "noa", offline); otherwise the browser's own voice
let sayAudio = null, sayJob = 0;
function sayCancel() {
  sayJob++;
  if (sayAudio) { try { sayAudio.pause(); } catch { /* ignore */ } if (sayAudio._end) sayAudio._end(); sayAudio = null; }
  if (SpeechOut) speechSynthesis.cancel();
}
async function sayText(t) {
  const text = String(t).replace(/[–-]\s*לבדוק/g, '').replace(/[()«»"]/g, ' ').replace(/\s+/g, ' ').trim();
  sayCancel(); const job = sayJob;
  const blob = await helperSpeech(text, 1);
  if (job !== sayJob) return;
  if (blob) {
    const url = URL.createObjectURL(blob), a = new Audio(url);
    await new Promise((res) => {
      let ended = false; const end = () => { if (!ended) { ended = true; URL.revokeObjectURL(url); if (sayAudio === a) sayAudio = null; res(); } };
      a._end = end; a.onended = end; a.onerror = end; sayAudio = a;
      a.play().catch(end);
    });
    return;
  }
  await new Promise((res) => {
    if (!SpeechOut) { res(); return; }
    const u = new SpeechSynthesisUtterance(text);
    u.lang = 'he-IL'; const v = heVoice(); if (v) u.voice = v; u.rate = 0.95;
    let ended = false; const end = () => { if (!ended) { ended = true; res(); } };
    u.onend = end; u.onerror = end; setTimeout(end, 30000);
    speechSynthesis.speak(u);
  });
}
function placeWords(is, k, n) {
  const where = [];
  if (is.line) where.push(`שורה ${is.line}`);
  if (is.label) where.push(`האות ${HE_LETTER[is.label] || is.label}`);
  if (is.word) where.push(`במילה ${is.word}`);
  const out = [`מקום ${k + 1} מתוך ${n}.`, where.length ? `${where.join(', ')}.` : '', `${is.why || ''}.`];
  if (is.aiWhy) out.push(is.aiWhy + (is.aiSrc ? ` לפי ${sourceText(is.aiSrc)}.` : '.'));
  if (is.okLike) out.push('אמרת בעבר שמקום כזה כשר.');
  if (is.answer) out.push(`כבר ענית: ${VERDICT_HE[is.answer.verdict] || ''}.`);
  return out.filter(Boolean).join(' ');
}
$('voiceBtn').onclick = () => (voice ? voiceStop() : voiceStart());
async function voiceStart() {
  const ids = shownIdx(); if (!ids.length) return;
  if (!SpeechOut && !(await scanHelperStatus()).voice) { $('voiceSt').textContent = T('This browser cannot speak.', 'הדפדפן הזה לא יכול לדבר.'); return; }
  voice = { pos: Math.max(0, ids.indexOf(selK)), rec: null, busy: false };
  $('voiceBtn').classList.add('on'); $('voiceBtn').textContent = T('⏹ Stop reading', '⏹ עצור הקראה');
  let nb = $('voiceNext');
  if (!nb) { nb = document.createElement('button'); nb.id = 'voiceNext'; nb.type = 'button'; nb.textContent = T('Next ←', 'הבא ←'); $('voiceBtn').after(nb); nb.onclick = () => { if (voice) { voice.pos++; voiceSay(); } }; }
  nb.hidden = false;
  await voiceSay();
}
async function voiceSay() {
  if (!voice) return;
  const ids = shownIdx();
  voiceListenStop();
  if (voice.pos >= ids.length) { await sayText('זה היה המקום האחרון.'); voiceStop(); return; }
  const k = ids[voice.pos];
  focusIssue(k); const li = $('issueList').children[k]; if (li) li.scrollIntoView({ block: 'nearest' });
  $('voiceSt').textContent = `🔊 ${T('place', 'מקום')} ${k + 1}…${heVoice() ? '' : ` (${T('no Hebrew voice on this device – it may not sound clear', 'אין במכשיר הזה קול עברי – ייתכן שלא יישמע ברור')})`}`;
  await sayText(placeWords(current.issues[k], k, current.issues.length));
  if (!voice) return;
  $('voiceSt').textContent = Speech ? T('Say "next", "back", "again", "kosher" / "not kosher", or ask a question', 'אמור "הבא", "חזור", "שוב", "כשר" / "פסול", או שאל שאלה') : T('Press "Next" (this browser cannot hear)', 'לחץ "הבא" (הדפדפן הזה לא שומע)');
  voiceListen();
}
function voiceListen() {
  if (!voice || !Speech || voice.busy) return;
  const r = new Speech(); r.lang = 'he-IL'; r.continuous = false; r.interimResults = false;
  r.onresult = (e) => { const t = ((e.results[0] || [])[0] || {}).transcript || ''; if (t.trim()) voiceHeard(t.trim()); };
  r.onerror = (e) => { if (e.error === 'not-allowed' && voice) $('voiceSt').textContent = T('The microphone is not allowed – press "Next".', 'אין הרשאה למיקרופון – לחץ "הבא".'); };
  r.onend = () => { if (voice && voice.rec === r && !voice.busy) { try { r.start(); } catch { /* ended */ } } };
  voice.rec = r;
  try { r.start(); } catch { /* not now */ }
}
function voiceListenStop() { if (voice && voice.rec) { const r = voice.rec; voice.rec = null; try { r.abort(); } catch { /* ignore */ } } }
async function voiceHeard(t) {
  if (!voice) return;
  const w = t.replace(/[.,!?״"']/g, '').trim();
  const k = shownIdx()[voice.pos];
  if (/^(הבא|הבאה|הלאה|תמשיך|המשך|next)$/i.test(w)) { voice.pos++; voiceSay(); return; }
  if (/^(חזור|הקודם|הקודמת|אחורה|back)$/i.test(w)) { voice.pos = Math.max(0, voice.pos - 1); voiceSay(); return; }
  if (/^(שוב|עוד פעם|תחזור על זה|again)$/i.test(w)) { voiceSay(); return; }
  if (/^(עצור|סטופ|די|stop)$/i.test(w)) { voiceStop(); return; }
  const v = /^כשר/.test(w) ? 'kosher' : /^פסול/.test(w) ? 'pasul' : /הידור/.test(w) && w.split(' ').length <= 3 ? 'mehudar' : null;
  voice.busy = true; voiceListenStop();
  if (v && k !== undefined) {
    const li = $('issueList').children[k];
    if (li) await saveAnswer(current.issues[k], k, v, li);
    await sayText(`נשמר: ${VERDICT_HE[v]}. אמור הבא כדי להמשיך.`);
  } else {
    $('voiceSt').textContent = `❓ "${t}" – ${thinking()}`;
    if (!(await aiOk())) await sayText('Qwen לא מחובר, ולכן אי אפשר לענות על שאלות.');
    else {
      try {
        const is = current.issues[k], all = await getRules(), near = rulesFor(all, is);
        const a = await askSpot({ image: spotImage(current, is), question: t, letter: is.expect || is.label || '', word: is.word, line: is.line, seen: is.seen, note: is.why || is.note, rules: [...near, ...all.filter((r) => !near.includes(r) && r.verdict !== 'style')].slice(0, 12) });
        if (!voice) return;
        $('voiceSt').textContent = `🤖 ${a}`;
        await sayText(a);
      } catch (e) { await sayText('Qwen לא הצליח לענות.'); }
    }
  }
  if (!voice) return;
  voice.busy = false; voiceListen();
}
function voiceStop() {
  if (!voice) return;
  voiceListenStop(); sayCancel();
  voice = null;
  $('voiceBtn').classList.remove('on'); $('voiceBtn').textContent = T('🔊 Read aloud', '🔊 הקראה קולית');
  $('voiceSt').textContent = ''; if ($('voiceNext')) $('voiceNext').hidden = true;
}

// ---------- 6: Qwen compares with the last check of the same mezuzah ----------
async function showChanges() {
  const box = $('aiChanges'); box.hidden = true; box.innerHTML = '';
  const cmp = state.compare, scan = state.lastScan;
  if (!cmp || !cmp.result.ok || !cmp.result.changes.length || !scan) return;
  box.hidden = false;
  box.innerHTML = `<b>🔍 ${T(`What changed since the last check (${dateStr(cmp.prev.date)})`, `מה השתנה מאז הבדיקה הקודמת (${dateStr(cmp.prev.date)})`)}</b><div class="small st"></div><div class="list"></div>`;
  let pb, cb;
  try { [pb, cb] = await Promise.all([createImageBitmap(cmp.prev.photo), createImageBitmap(cmp.cur.photo)]); } catch { return; }
  const ref = parseReference(state.refText);
  const items = cmp.result.changes.slice(0, 6);
  const side = (b) => (b ? Math.max(b[2] - b[0], b[3] - b[1]) * 2.2 + 8 : 60);
  const rows = items.map((ch) => {
    const a = ch.old && ch.old.b ? cropSquare(pb, (ch.old.b[0] + ch.old.b[2]) / 2, (ch.old.b[1] + ch.old.b[3]) / 2, side(ch.old.b), 150) : cropSquare(pb, 0, 0, 1, 150);
    const b = ch.now && ch.now.b ? cropSquare(cb, (ch.now.b[0] + ch.now.b[2]) / 2, (ch.now.b[1] + ch.now.b[3]) / 2, side(ch.now.b), 150) : cropSquare(cb, 0, 0, 1, 150);
    const pair = pairsImage([[a, b]], 150);
    const row = document.createElement('div'); row.className = 'chg';
    row.innerHTML = '<img alt=""><span></span>';
    row.querySelector('img').src = pair.toDataURL('image/jpeg', 0.85);
    const tx = row.querySelector('span');
    const L = ref[ch.j] ? ref[ch.j].ch : '';
    const ai = (scan.aiChanges || [])[items.indexOf(ch)];
    tx.textContent = ai ? `🤖 ${ai}` : ch.note;
    if (ai && /^!/.test(ai)) { tx.textContent = `🤖 ${ai.slice(1)}`; tx.classList.add('worse'); }
    box.querySelector('.list').appendChild(row);
    return { ch, pair, tx, L };
  });
  if (scan.aiChanges || !(await aiOk())) return;
  const out = [], st = box.querySelector('.st');
  for (const [i, r] of rows.entries()) {
    if (state.lastScan !== scan || $('report').hidden) return;
    st.textContent = `🤖 ${T(`Qwen compares with last time: ${i + 1} of ${rows.length}…`, `Qwen משווה לפעם הקודמת: ${i + 1} מתוך ${rows.length}…`)}`;
    try {
      const a = await whatChanged({ image: jpeg64(r.pair), letter: r.L, then: dateStr(cmp.prev.date), note: r.ch.note });
      out[i] = (a.worse ? '!' : '') + a.change;
      r.tx.textContent = `🤖 ${a.change} · ${r.ch.note}`; r.tx.classList.toggle('worse', a.worse);
    } catch { out[i] = ''; if (!(await aiOk())) break; }
  }
  st.textContent = '';
  scan.aiChanges = out; await db.put('scans', scan); await queueScanUpdate(scan.uid, { aiChanges: out }); runSync();
}

// ---------- 13: the scribe who wrote the mezuzah, and Qwen's guess ----------
async function scribeNames() {
  const set = new Set((await db.get('scribes')) || []);
  for (const s of await db.all('scans')) if (s.scribe) set.add(s.scribe);
  return [...set].sort((a, b) => a.localeCompare(b, 'he'));
}
async function setScribe(scan, name) {
  scan.scribe = String(name || '').trim().slice(0, 80);
  await db.put('scans', scan);
  if (scan.scribe) { const l = (await db.get('scribes')) || []; if (!l.includes(scan.scribe)) { l.push(scan.scribe); await db.set('scribes', l); } }
  await queueScanUpdate(scan.uid, { scribe: scan.scribe }); runSync();
}
async function showScribeBox() {
  const scan = state.lastScan, box = $('scribeBox');
  box.innerHTML = '';
  if (!scan || !current || !current.ok) return;
  box.innerHTML = `<label class="small">✍ ${T('The scribe who wrote this mezuzah', 'הסופר שכתב את המזוזה')}: <input list="scribeList" maxlength="80" autocomplete="off"></label><datalist id="scribeList"></datalist><div class="scribe-guess small"></div>`;
  const inp = box.querySelector('input'); inp.value = scan.scribe || ''; inp.placeholder = T('e.g. Moshe', 'למשל: משה');
  for (const n of await scribeNames()) { const o = document.createElement('option'); o.value = n; box.querySelector('datalist').appendChild(o); }
  inp.onchange = () => setScribe(scan, inp.value);
  if (!scan.scribe) guessScribe(scan, box.querySelector('.scribe-guess'), inp);
}
async function guessScribe(scan, el, inp) {
  if (!scan.letters || scan.letters.length < 200) return;
  const tagged = (await db.all('scans')).filter((s) => s.scribe && s.uid !== scan.uid && s.letters && s.letters.length && s.photo);
  if (!tagged.length) return;
  const by = {};
  for (const s of tagged) {
    const r = similarity(s.letters, scan.letters);
    if (r.score === null || r.score > 0.93) continue; // that alike is a printed copy, not a hand
    if (!by[s.scribe] || r.score > by[s.scribe].score) by[s.scribe] = { score: r.score, scan: s };
  }
  const list = Object.entries(by).sort((a, b) => b[1].score - a[1].score);
  if (!list.length) return;
  const [name, best] = list[0], second = list[1] ? list[1][1].score : 0;
  if (best.score < 0.5 || (list.length > 1 && best.score - second < 0.03) || scan.scribeNo === name) return;
  el.innerHTML = `<span class="t"></span> <span class="q"></span><div class="row"><button type="button" class="primary yes"></button><button type="button" class="no">${T('No', 'לא')}</button></div>`;
  el.querySelector('.t').textContent = `🤖 ${T(`Maybe ${name}'s handwriting (letters ${Math.round(best.score * 100)}% alike with a mezuzah you tagged). Only a guess.`, `אולי כתב היד של ${name} (האותיות דומות ב־${Math.round(best.score * 100)}% למזוזה שתייגת). זה רק ניחוש.`)}`;
  el.querySelector('.yes').textContent = T(`✓ Yes, it is ${name}`, `✓ כן, זה ${name}`);
  el.querySelector('.yes').onclick = async () => { inp.value = name; await setScribe(scan, name); el.innerHTML = ''; };
  el.querySelector('.no').onclick = async () => { scan.scribeNo = name; await db.put('scans', scan); el.innerHTML = ''; };
  if (!(await aiOk())) return;
  // Qwen looks at the same letters side by side
  try {
    const ref = parseReference(state.refText);
    const [ob, nb] = await Promise.all([createImageBitmap(best.scan.photo), createImageBitmap(scan.photo)]);
    const oBy = new Map(best.scan.letters.map((l) => [l.j, l]));
    const want = ['ש', 'א', 'צ', 'ל', 'ק', 'ט', 'ג', 'ם'];
    const pairs = [], used = new Set();
    for (const l of scan.letters) {
      const o = oBy.get(l.j), ch = ref[l.j] && ref[l.j].ch;
      if (!o || !want.includes(ch) || used.has(ch)) continue;
      used.add(ch);
      const sq = (bmp, b) => cropSquare(bmp, (b[0] + b[2]) / 2, (b[1] + b[3]) / 2, Math.max(b[2] - b[0], b[3] - b[1]) * 1.5 + 6, 120);
      pairs.push([sq(ob, o.b), sq(nb, l.b)]);
      if (pairs.length >= 4) break;
    }
    if (pairs.length < 2) return;
    const q = el.querySelector('.q'); q.textContent = thinking();
    const r = await sameHand({ image: jpeg64(pairsImage(pairs, 120)), scribe: name });
    q.textContent = `· Qwen: ${r.same === 'yes' ? T('looks like the same hand', 'נראה כמו אותה יד') : r.same === 'no' ? T('looks like a different hand', 'נראה כמו יד אחרת') : T('not sure', 'לא בטוח')} – ${r.why}`;
  } catch { /* the number above is enough */ }
}

// ---------- 3: spot check after a fix (before / after of one place) ----------
let sf = null;
$('spotFixBtn').onclick = () => show('spotfix');
async function openSpotFix() {
  const scans = (await db.all('scans')).filter((s) => s.mode !== 'learn' && s.photo && (s.issues || []).length).reverse();
  const sel = $('sfScan'); sel.innerHTML = '';
  $('sfStep2').hidden = $('sfStep3').hidden = $('sfResult').hidden = true;
  if (!scans.length) { $('sfPlaces').innerHTML = `<p class="small">${T('There is no check with marked places yet. Check a mezuzah first.', 'עוד אין בדיקה עם מקומות מסומנים. בדוק קודם מזוזה.')}</p>`; return; }
  for (const s of scans) { const o = document.createElement('option'); o.value = s.uid; o.textContent = `${dateTimeStr(s.date)} — ${s.customerName ? `${s.customerName} – ${s.itemName}` : T('no customer', 'בלי לקוח')}`; sel.appendChild(o); }
  sel.value = state.lastScan && scans.some((s) => s.uid === state.lastScan.uid) ? state.lastScan.uid : scans[0].uid;
  sel.onchange = () => sfPick(sel.value);
  await sfPick(sel.value);
}
async function sfPick(uid) {
  const scan = (await db.all('scans')).find((s) => s.uid === uid); if (!scan) return;
  const bmp = await createImageBitmap(scan.photo);
  sf = { scan, bmp, is: null, after: null };
  $('sfStep2').hidden = $('sfStep3').hidden = $('sfResult').hidden = true;
  const box = $('sfPlaces'); box.innerHTML = '';
  const lh = scan.letterH || 40;
  const rank = (is) => (is.answer ? (is.answer.verdict === 'pasul' ? 0 : is.answer.verdict === 'mehudar' ? 1 : 3) : 2);
  const list = scan.issues.map((is, k) => ({ is, k })).sort((a, b) => rank(a.is) - rank(b.is) || a.k - b.k);
  for (const { is, k } of list) {
    const b = document.createElement('button'); b.type = 'button';
    const cv = cropSquare(bmp, is.px ?? is.x, is.py ?? is.y, lh * 3.2, 96);
    const sp = document.createElement('span');
    sp.textContent = `${T('Place', 'מקום')} ${k + 1}${is.label ? ` · ${is.label}` : ''}${is.answer ? ` · ${VERDICT_HE[is.answer.verdict]}` : ''}${is.fix ? ' · ✓' : ''}`;
    b.append(cv, sp);
    b.onclick = () => { sf.is = is; sf.k = k; for (const x of box.children) x.classList.toggle('sel', x === b); $('sfStep2').hidden = false; $('sfResult').hidden = true; $('sfStep3').hidden = true; $('sfStep2').scrollIntoView({ behavior: 'smooth', block: 'start' }); };
    box.appendChild(b);
  }
}
for (const id of ['sfCam', 'sfFile']) {
  $(id).onchange = async (e) => {
    const f = e.target.files[0]; e.target.value = ''; if (!f || !sf || !sf.is) return;
    try { const doc = await openImageFile(f); const img = await doc.page(0); sfAfter(img); } catch (err) { alert(err.message); }
  };
}
/** The letter height in a close photo: the usual height of the ink pieces. */
function guessLetterH(img) {
  const S = 700, k = Math.min(1, S / Math.max(img.width, img.height));
  const c = document.createElement('canvas'); c.width = Math.round(img.width * k); c.height = Math.round(img.height * k);
  c.getContext('2d').drawImage(img, 0, 0, c.width, c.height);
  return usualLetterH(c) / k;
}
function sfAfter(img) {
  sf.after = { img, cx: img.width / 2, cy: img.height / 2, lh: guessLetterH(img) };
  $('sfSize').value = 1;
  $('sfStep3').hidden = false;
  const cv = $('sfAfter'), sc = Math.min(1, 1000 / Math.max(img.width, img.height));
  cv.width = Math.round(img.width * sc); cv.height = Math.round(img.height * sc);
  sf.after.sc = sc;
  sfDrawAfter();
  cv.onclick = (e) => { const r = cv.getBoundingClientRect(); sf.after.cx = ((e.clientX - r.left) / r.width) * img.width; sf.after.cy = ((e.clientY - r.top) / r.height) * img.height; sfDrawAfter(); sfCompare(); };
  sfCompare();
}
$('sfSize').oninput = () => { if (sf && sf.after) { sfDrawAfter(); clearTimeout(sfAfter.t); sfAfter.t = setTimeout(sfCompare, 400); } };
const sfSide = () => sf.after.lh * 3.2 * Number($('sfSize').value);
function sfDrawAfter() {
  const a = sf.after, cv = $('sfAfter'), x = cv.getContext('2d');
  x.drawImage(a.img, 0, 0, cv.width, cv.height);
  const s = sfSide() * a.sc;
  x.lineWidth = Math.max(2, cv.width / 300); x.strokeStyle = '#3ddc84';
  x.strokeRect(a.cx * a.sc - s / 2, a.cy * a.sc - s / 2, s, s);
}
async function sfCompare() {
  const { scan, bmp, is, after } = sf; if (!is || !after) return;
  const lh = scan.letterH || 40;
  const B = cropSquare(bmp, is.px ?? is.x, is.py ?? is.y, lh * 3.2, 240);
  const A = cropSquare(after.img, after.cx, after.cy, sfSide(), 240);
  $('sfBeforeCv').getContext('2d').drawImage(B, 0, 0); $('sfAfterCv').getContext('2d').drawImage(A, 0, 0);
  const ib = letterInfo(B, 75), ia = letterInfo(A, 75);
  const alike = shapeAlike(ib.mask, ia.mask);
  const desc = (i) => (i.parts === 0 ? T('no letter found', 'לא נמצאה אות') : `${i.parts === 1 ? T('one piece', 'בחלק אחד') : T(`${i.parts} pieces`, `ב־${i.parts} חלקים`)}${i.joined ? T(', joined to a letter next to it', ', מחוברת לאות שלידה') : ''}`);
  const good = ia.parts === 1 && !ia.joined;
  const facts = `${T('Before', 'לפני')}: ${desc(ib)} · ${T('After', 'אחרי')}: ${desc(ia)}${alike !== null ? ` · ${T('shape', 'הצורה')} ${Math.round(alike * 100)}% ${T('like before', 'כמו לפני')}` : ''}`;
  $('sfResult').hidden = false;
  $('sfFacts').innerHTML = `<b></b><div class="small"></div><div class="small">${T('Only a help from the photo – you decide.', 'זו רק עזרה לפי התמונה – ההחלטה שלך.')}</div>`;
  $('sfFacts').querySelector('b').textContent = good ? `✓ ${T('The letter looks whole and apart now', 'האות נראית עכשיו שלמה ונפרדת')}` : `⚠ ${T('Look again: the letter still looks', 'כדאי לבדוק שוב: האות עדיין נראית')} ${desc(ia)}`;
  $('sfFacts').querySelector('.small').textContent = facts;
  $('sfFacts').className = `note ${good ? '' : 'warn'}`;
  sf.result = { date: Date.now(), good, facts, img: jpeg64(cropSquare(A, 120, 120, 240, 120)) };
  const out = $('sfAi'); out.hidden = true;
  const my = (sfCompare.n = (sfCompare.n || 0) + 1);
  if (!(await aiOk())) return;
  out.hidden = false; out.textContent = thinking();
  try {
    const r = await fixLooksGood({ image: jpeg64(pairsImage([[B, A]], 240)), letter: is.label || '', problem: is.why || is.note, facts });
    if (my !== sfCompare.n) return;
    out.textContent = `🤖 ${r.good === 'yes' ? T('Looks good now', 'נראית טובה עכשיו') : r.good === 'no' ? T('Still a problem', 'עדיין יש בעיה') : T('Not sure', 'לא בטוח')}: ${r.say}`;
    sf.result.ai = r.say; sf.result.aiGood = r.good;
  } catch (e) { if (my === sfCompare.n) out.textContent = qwenErr(e); }
}
$('sfSave').onclick = async () => {
  if (!sf || !sf.is || !sf.result) return;
  sf.is.fix = sf.result;
  await db.put('scans', sf.scan); await queueScanUpdate(sf.scan.uid, { issues: sf.scan.issues }); runSync();
  $('sfMsg').textContent = T('Saved with the check ✓', 'נשמר עם הבדיקה ✓');
};
$('sfAgain').onclick = () => $('sfCam').click();

// ---------- 4: light-through check ----------
$('lightBtn').onclick = () => show('light');
function openLight() { /* the last result stays on the screen */ }
for (const id of ['lightCam', 'lightFile']) {
  $(id).onchange = async (e) => { const f = e.target.files[0]; e.target.value = ''; if (f) lightProcess(f); };
}
async function lightProcess(f) {
  show('busy', false); $('busyMsg').textContent = T('Opening the photo…', 'פותח את התמונה…');
  let img;
  try { img = await (await openImageFile(f)).page(0); } catch (err) { alert(err.message); show('light', false); return; }
  const scale = Math.min(1, 3000 / Math.max(img.width, img.height));
  const w = Math.round(img.width * scale), h = Math.round(img.height * scale);
  const c = $('work'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true }); ctx.drawImage(img, 0, 0, w, h);
  const data = await readPixels(ctx, 0, 0, w, h);
  const quad = await chooseFrame(img, w, h, { found: guessQuad(data, w, h), parts: false });
  if (quad === 'back') return;
  if (!quad) { show('light', false); return; }
  show('busy', false); $('busyMsg').textContent = T('Looking for light coming through…', 'מחפש אור שעובר דרך הקלף…');
  await tick();
  const k = warpQuad(data, w, h, quad.whole ? [[0, 0], [w, 0], [w, h], [0, h]] : quad, 2400);
  const r = findLightSpots(k.rgba, k.w, k.h);
  show('light', false);
  drawLight(k, r);
}
function drawLight(k, r) {
  $('lightRes').hidden = false;
  const cv = $('lightCanvas'); cv.width = k.w; cv.height = k.h;
  const x = cv.getContext('2d'); x.putImageData(new ImageData(k.rgba, k.w, k.h), 0, 0);
  const base = document.createElement('canvas'); base.width = k.w; base.height = k.h; base.getContext('2d').putImageData(new ImageData(k.rgba, k.w, k.h), 0, 0);
  const lw = Math.max(2, k.w / 400);
  r.spots.forEach((s, i) => {
    x.lineWidth = lw; x.strokeStyle = s.inInk ? '#e00000' : '#ff9800';
    x.beginPath(); x.arc(s.x, s.y, s.r * 1.2, 0, Math.PI * 2); x.stroke();
    x.font = `bold ${Math.max(14, k.w / 70)}px system-ui`; x.fillStyle = x.strokeStyle; x.fillText(String(i + 1), s.x + s.r * 1.3, s.y - s.r * 1.3);
  });
  const nInk = r.spots.filter((s) => s.inInk).length, nKlaf = r.spots.length - nInk;
  const sum = $('lightSum');
  sum.className = `note ${r.tooBright || nInk ? 'warn' : ''}`;
  sum.textContent = r.tooBright
    ? T('The klaf is all white in the photo, so a hole cannot be seen. Move the light a little further away (or turn it lower) and photograph again.', 'הקלף כולו לבן בתמונה, ולכן אי אפשר לראות חור. הרחק מעט את האור (או הנמך אותו) וצלם שוב.')
    : r.spots.length ? T(`${nInk} bright dots in or touching a letter (red) and ${nKlaf} in the klaf (orange). Look at each one – a bright dot can also be a reflection.`, `${nInk} נקודות אור בתוך אות או נוגעות בה (אדום), ו־${nKlaf} בקלף עצמו (כתום). הסתכל על כל אחת – נקודה בהירה יכולה להיות גם השתקפות.`)
      : T('No dots of light were found. Holes smaller than the photo can show may still be there – the sofer checks.', 'לא נמצאו נקודות אור. חורים קטנים ממה שהתמונה יכולה להראות עדיין יכולים להיות – הסופר בודק.');
  const list = $('lightList'); list.innerHTML = '';
  r.spots.forEach((s, i) => {
    const b = document.createElement('button'); b.type = 'button'; b.className = s.inInk ? 'ink' : 'klaf';
    const crop = (S) => { const c = cropSquare(base, s.x, s.y, r.letterH * 3, S); const cx = c.getContext('2d'); cx.strokeStyle = b.className === 'ink' ? '#e00000' : '#ff9800'; cx.lineWidth = 2; cx.beginPath(); cx.arc(S / 2, S / 2, Math.max(6, (s.r * 1.2 * S) / (r.letterH * 3)), 0, Math.PI * 2); cx.stroke(); return c; };
    const sp = document.createElement('span'); sp.textContent = `${i + 1} · ${s.inInk ? T('in a letter', 'בתוך אות') : T('in the klaf', 'בקלף')}`;
    b.append(crop(130), sp);
    b.onclick = () => { const big = b.classList.toggle('big-on'); b.firstChild.replaceWith(crop(big ? 360 : 130)); b.firstChild.style.width = big ? 'min(90vw, 360px)' : ''; b.firstChild.style.height = big ? 'auto' : ''; b.style.gridColumn = big ? '1 / -1' : ''; };
    list.appendChild(b);
  });
}

// ---------- 11 + 12: every rule Qwen learned (read, fix, delete), and what it does not know well yet ----------
async function openRules() { await showWeak($('weakBox')); await fillRules(); }
$('rulesFilter').oninput = () => fillRules();
async function weakLetters() {
  const counts = await db.labelCounts(), rules = await getRules(), st = (await db.get('aiGuessStats')) || {};
  return LETTERS.map((L) => {
    const n = counts[L] || 0, nr = rules.filter((r) => r.letters.includes(L)).length, g = st[L] || { n: 0, wrong: 0 };
    const why = [];
    if (n < 20) why.push(T(`only ${n} examples in the library`, n ? `רק ${n} דוגמאות בספרייה` : 'אין דוגמאות בספרייה'));
    if (g.n >= 2 && g.wrong / g.n > 0.25) why.push(T(`I was wrong on ${g.wrong} of ${g.n}`, `טעיתי ב־${g.wrong} מתוך ${g.n}`));
    if (!nr) why.push(T('no rule about it yet', 'עוד אין לי כלל עליה'));
    const score = (n < 20 ? (20 - n) / 20 : 0) * 2 + (g.n ? (g.wrong / g.n) * 2.5 : 0) + (nr ? 0 : 0.3);
    return { L, score, why };
  }).filter((x) => x.score > 0.35).sort((a, b) => b.score - a.score);
}
async function showWeak(box) {
  const list = await weakLetters();
  box.innerHTML = `<b>🤖 ${T('Qwen: letters I do not know well yet', 'Qwen: אותיות שאני עוד לא מכיר טוב')}</b>`;
  if (!list.length) { box.innerHTML += `<div class="small">✓ ${T('I have enough examples of every letter.', 'יש לי מספיק דוגמאות מכל אות.')}</div>`; return; }
  const ul = document.createElement('ul'); ul.className = 'weak-list';
  for (const x of list.slice(0, 8)) { const li = document.createElement('li'); li.textContent = `${x.L} – ${x.why.join(' · ')}`; ul.appendChild(li); }
  box.appendChild(ul);
  const p = document.createElement('div'); p.className = 'small';
  p.textContent = T('To teach me: photograph more mezuzot ("Learn from a mezuzah" in More), confirm letters in "Review unsure letters", and explain your answers on places with these letters.', 'כדי ללמד אותי: צלם עוד מזוזות ("לימוד ממזוזה" ב"עוד"), אשר אותיות ב"אותיות לבדיקה", והסבר את התשובות שלך על מקומות עם האותיות האלה.');
  box.appendChild(p);
}
async function fillRules() {
  const q = $('rulesFilter').value.trim();
  const all = (await getRules()).slice().reverse();
  const rules = q ? all.filter((r) => `${r.rule} ${r.lookAt || ''} ${(r.letters || []).join(' ')} ${(r.from && r.from.why) || ''}`.includes(q)) : all;
  const box = $('rulesList'); box.innerHTML = '';
  if (!rules.length) box.innerHTML = `<p class="small">${all.length ? T('No rule matches.', 'אין כלל שמתאים.') : T('No rules yet. Explain an answer on a marked place (typing or 🎤) and Qwen will make a rule of it.', 'עוד אין כללים. הסבר תשובה על מקום מסומן (בהקלדה או ב־🎤) ו־Qwen יהפוך אותה לכלל.')}</p>`;
  for (const r of rules) {
    const d = document.createElement('div');
    d.innerHTML = `${r.img ? '<img alt="">' : ''}<textarea rows="2" class="rt" dir="rtl"></textarea>
      <div class="r-row"><label class="small">${T('Answer', 'תשובה')} <select class="rv"><option value="kosher">${T('kosher', 'כשר')}</option><option value="pasul">${T('not kosher', 'פסול')}</option><option value="mehudar">${T('mehudar', 'הידור')}</option><option value="style">${T('ktav', 'כתב')}</option></select></label>
      <label class="small">${T('Letters', 'אותיות')} <input class="rl" dir="rtl"></label><label class="small">${T('Look at', 'על מה להסתכל')} <input class="rk" dir="rtl"></label></div>
      <div class="small from"></div><div class="row"><button type="button" class="primary sv">💾 ${T('Save', 'שמור')}</button><button type="button" class="danger dl">🗑 ${T('Delete', 'מחק')}</button></div>`;
    if (r.img) d.querySelector('img').src = `data:image/jpeg;base64,${r.img}`;
    d.querySelector('.rt').value = r.rule; d.querySelector('.rv').value = r.verdict; d.querySelector('.rl').value = (r.letters || []).join(' '); d.querySelector('.rk').value = r.lookAt || '';
    d.querySelector('.from').textContent = `${T('From your words', 'מהמילים שלך')}: "${(r.from && r.from.why) || ''}" · ${dateStr(r.date)}${r.edited ? ` · ${T('fixed by you', 'תוקן על ידך')} ${dateStr(r.edited)}` : ''}${r.src ? ` · 📖 ${sourceText(r.src)}` : ''}`;
    d.querySelector('.sv').onclick = async () => {
      const before = { rule: r.rule, verdict: r.verdict, letters: r.letters, lookAt: r.lookAt };
      const patch = { rule: d.querySelector('.rt').value.trim().slice(0, 300), verdict: d.querySelector('.rv').value, letters: [...new Set([...d.querySelector('.rl').value].filter((c) => c >= 'א' && c <= 'ת'))], lookAt: d.querySelector('.rk').value.trim().slice(0, 200) };
      if (patch.rule.length < 3) { alert(T('The rule is empty.', 'הכלל ריק.')); return; }
      await updateRule(r.id, patch);
      pushUndo({ label: T('rule fix', 'תיקון כלל'), undo: async () => { await updateRule(r.id, before); if (!$('rules').hidden) fillRules(); }, redo: async () => { await updateRule(r.id, patch); if (!$('rules').hidden) fillRules(); } });
      toast(`📏 ${T('Rule saved', 'הכלל נשמר')}`); showAiLine(); fillRules();
    };
    d.querySelector('.dl').onclick = async () => {
      if (!confirm(T('Delete this rule?', 'למחוק את הכלל?'))) return;
      await toTrash('rule', r.rule, r); await deleteRule(r.id);
      pushUndo({ label: T('deleted rule', 'מחיקת כלל'), undo: async () => { await mergeRules([r]); if (!$('rules').hidden) fillRules(); }, redo: async () => { await deleteRule(r.id); if (!$('rules').hidden) fillRules(); } });
      showAiLine(); fillRules();
    };
    box.appendChild(d);
  }
}

// ---------- 14: the student page (opened from Settings) ----------
let stQs = [], stI = 0, stScore = { right: 0, all: 0 };
$('studentGo').onclick = () => show('student');
async function openStudent() {
  const qs = [];
  for (const r of await allSpotRecords()) {
    if (!r.zoom) continue;
    r.marks.forEach((m, i) => qs.push({ view: r.zoom, mark: m, label: r.label, answer: m.kind === 'good' ? 'kosher' : m.kind === 'mehudar' ? 'mehudar' : 'pasul', note: m.note || '', key: `${r.uid}:${i}` }));
  }
  for (const it of await db.all('review', 80)) qs.push({ view: it.zoom || it.view, mark: null, label: it.guess || null, answer: null, key: `rev:${it.id}`, unsure: true });
  for (let i = qs.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [qs[i], qs[j]] = [qs[j], qs[i]]; }
  // the places with a known answer first
  stQs = [...qs.filter((x) => x.answer), ...qs.filter((x) => !x.answer)]; stI = 0; stScore = { right: 0, all: 0 };
  stShow();
}
function stPaint(cv, qq) {
  paintMarks(cv, qq.view, []);
  if (!qq.mark) return;
  const W = cv.width, x = cv.getContext('2d');
  x.lineWidth = Math.max(3, W / 90); x.strokeStyle = '#1565c0';
  x.beginPath(); x.arc(qq.mark.u * W, qq.mark.v * W, qq.mark.r * W, 0, Math.PI * 2); x.stroke();
}
function stShow() {
  $('stScore').textContent = stScore.all ? T(`${stScore.right} right of ${stScore.all}`, `${stScore.right} נכונות מתוך ${stScore.all}`) : '';
  $('stAns').hidden = $('stAi').hidden = $('stExplain').hidden = true;
  const btns = $('stBtns'); btns.innerHTML = '';
  if (!stQs.length) { $('stQ').textContent = T('No questions yet: answer places in your checks (kosher / not kosher / mehudar) or mark places on letters, and they appear here.', 'עוד אין שאלות: ענה על מקומות בבדיקות (כשר / פסול / הידור) או סמן מקומות באותיות, והם יופיעו כאן.'); $('stCanvas').hidden = true; return; }
  $('stCanvas').hidden = false;
  const qq = stQs[stI % stQs.length];
  stPaint($('stCanvas'), qq);
  $('stQ').textContent = qq.unsure ? T(`The app was not sure about this letter${qq.label ? ` (it thought ${qq.label})` : ''}. Is it kosher?`, `האפליקציה לא הייתה בטוחה באות הזאת${qq.label ? ` (חשבה: ${qq.label})` : ''}. האם היא כשרה?`)
    : T(`The letter ${qq.label || ''}: the place in the blue circle – kosher or not?`, `האות ${qq.label || ''}: המקום בעיגול הכחול – כשר או לא?`);
  for (const [v, txt] of [['kosher', T('✓ Kosher', '✓ כשר')], ['pasul', T('✗ Not kosher', '✗ פסול')], ['mehudar', T('★ Mehudar problem', '★ בעיית הידור')], ['?', T('I don\'t know', 'לא יודע')]]) {
    const b = document.createElement('button'); b.type = 'button'; b.textContent = txt;
    b.onclick = () => {
      for (const x of btns.children) x.disabled = true;
      const a = $('stAns'); a.hidden = false;
      if (qq.answer) {
        if (v !== '?') { stScore.all++; if (v === qq.answer) stScore.right++; }
        a.className = `note ${v === qq.answer ? '' : 'warn'}`;
        a.textContent = `${v === qq.answer ? T('✓ Right!', '✓ נכון!') : v === '?' ? '' : T('✗ Not quite.', '✗ לא בדיוק.')} ${T('The sofer answered', 'הסופר ענה')}: ${VERDICT_HE[qq.answer]}${qq.note ? ` – "${qq.note}"` : ''}`;
      } else { a.className = 'note'; a.textContent = T('The sofer has not answered this letter yet.', 'הסופר עוד לא ענה על האות הזאת.'); }
      $('stScore').textContent = stScore.all ? T(`${stScore.right} right of ${stScore.all}`, `${stScore.right} נכונות מתוך ${stScore.all}`) : '';
      $('stExplain').hidden = false;
    };
    btns.appendChild(b);
  }
}
$('stNext').onclick = () => { stI++; stShow(); };
$('stExplain').onclick = async () => {
  const qq = stQs[stI % stQs.length], out = $('stAi'); out.hidden = false;
  const cache = (await db.get('studentAi')) || {};
  if (cache[qq.key]) { out.textContent = `🤖 ${cache[qq.key]}`; return; }
  if (!(await aiOk())) { out.textContent = T('Qwen is not connected.', 'Qwen לא מחובר.'); return; }
  out.textContent = thinking(); $('stExplain').disabled = true;
  try {
    const cv = document.createElement('canvas'); cv.width = cv.height = 256; stPaint(cv, qq);
    const rules = (await getRules()).filter((r) => r.verdict !== 'style' && (!r.letters.length || (qq.label && r.letters.includes(qq.label))));
    const a = await teachStudent({ image: jpeg64(cv), letter: qq.label || '', answer: qq.answer ? VERDICT_HE[qq.answer] : '', note: qq.note, rules, onText: (t) => { out.textContent = `🤖 ${t}`; } });
    out.textContent = `🤖 ${a}`;
    cache[qq.key] = a; await db.set('studentAi', cache);
  } catch (e) { out.textContent = qwenErr(e); }
  finally { $('stExplain').disabled = false; }
};

// ---------- 20: statistics ----------
async function openStats() {
  const body = $('statsBody'); body.innerHTML = `<p class="small">${T('Counting…', 'סופר…')}</p>`;
  const local = await db.all('scans');
  const by = new Map(local.map((s) => [s.uid, s]));
  try { for (const s of (await (await pcRequest('/api/scans', { timeout: 8000 })).json()) || []) if (!by.has(s.uid)) by.set(s.uid, s); } catch { /* only this device */ }
  const all = [...by.values()].filter((s) => s.mode !== 'learn' && s.stats);
  const now = new Date(), m0 = new Date(now.getFullYear(), now.getMonth(), 1).getTime(), m1 = new Date(now.getFullYear(), now.getMonth() - 1, 1).getTime(), y0 = new Date(now.getFullYear(), 0, 1).getTime();
  const cnt = (a, b = Infinity) => all.filter((s) => s.date >= a && s.date < b).length;
  const months = [];
  for (let i = 5; i >= 0; i--) { const a = new Date(now.getFullYear(), now.getMonth() - i, 1), b = new Date(now.getFullYear(), now.getMonth() - i + 1, 1); months.push([a.toLocaleDateString('he-IL', { month: 'long' }), cnt(a.getTime(), b.getTime())]); }
  const kinds = {}, pasulKinds = {}, letters = {}, verdicts = {};
  for (const s of local) for (const is of s.issues || []) {
    const c = catOf(is); kinds[c] = (kinds[c] || 0) + 1;
    if (is.answer && is.answer.verdict !== 'kosher') { pasulKinds[c] = (pasulKinds[c] || 0) + 1; if (is.label) letters[is.label] = (letters[is.label] || 0) + 1; }
  }
  for (const s of all) { const v = (s.result && s.result.verdict) || s.verdict; if (v) verdicts[v] = (verdicts[v] || 0) + 1; }
  const catName = (id) => { const c = [...CATS, ['other', [], 'other', 'אחר']].find((x) => x[0] === id); return c ? T(c[2], c[3]) : id; };
  const bars = (obj, name, n = 6) => { const e = Object.entries(obj).sort((a, b) => b[1] - a[1]).slice(0, n); const mx = Math.max(1, ...e.map((x) => x[1])); return e.length ? `<div class="bars">${e.map(([k, v]) => `<div class="bar"><span>${escapeHtml(name(k))}</span><i style="width:${Math.round((v / mx) * 55)}%"></i><b>${v}</b></div>`).join('')}</div>` : `<p class="small">${T('None yet.', 'עוד אין.')}</p>`; };
  let money = '';
  if (setts.prices) { const sum = (a) => all.filter((s) => s.receipt && s.receipt.date >= a).reduce((t, s) => t + (s.receipt.total || 0), 0); money = `<div><b>₪${sum(m0)}</b>${T('receipts this month', 'קבלות החודש')}</div>`; }
  const mx = Math.max(1, ...months.map((m) => m[1]));
  body.innerHTML = `<div class="stats-grid"><div><b>${cnt(m0)}</b>${T('mezuzot checked this month', 'מזוזות נבדקו החודש')}</div><div><b>${cnt(m1, m0)}</b>${T('last month', 'בחודש שעבר')}</div><div><b>${cnt(y0)}</b>${T('this year', 'השנה')}</div><div><b>${all.length}</b>${T('in all', 'בסך הכול')}</div><div><b>${(await C.customers()).length}</b>${T('customers', 'לקוחות')}</div>${money}</div>
    <h2>${T('Checks by month', 'בדיקות לפי חודש')}</h2><div class="bars">${months.map(([k, v]) => `<div class="bar"><span>${k}</span><i style="width:${Math.round((v / mx) * 55)}%"></i><b>${v}</b></div>`).join('')}</div>
    <h2>${T('Most common problems you answered (not kosher / mehudar)', 'הבעיות הנפוצות שענית עליהן (פסול / הידור)')}</h2>${bars(pasulKinds, catName)}
    <h2>${T('Letters with the most problems', 'האותיות עם הכי הרבה בעיות')}</h2>${bars(letters, (x) => x)}
    <h2>${T('Places the app marked, by kind', 'מקומות שהאפליקציה סימנה, לפי סוג')}</h2>${bars(kinds, catName)}
    <h2>${T('Results', 'תוצאות')}</h2>${bars(verdicts, (id) => { const v = VERDICTS.find((x) => x.id === id); return v ? T(v.en, v.he) : id; })}
    <p class="small">${T(`The kinds of problems are counted from the ${local.length} checks kept on this device; the numbers of checks include the PC.`, `סוגי הבעיות נספרים מ־${local.length} הבדיקות ששמורות במכשיר הזה; מספרי הבדיקות כוללים גם את המחשב.`)}</p>`;
}

// ---------- 16: send the summary with the photo: WhatsApp, email or printer ----------
async function summaryFile() {
  const scan = state.lastScan;
  if (!scan || !scan.photo || !$('sumPhoto').checked) return null;
  return new File([scan.photo], `mezuzah-${plainDate(scan.date).replace(/[^\d]+/g, '-')}.jpg`, { type: 'image/jpeg' });
}
async function shareFile(text, file, title) {
  if (file && navigator.canShare && navigator.canShare({ files: [file] })) {
    try { await navigator.share({ files: [file], text, title }); return 'ok'; } catch (e) { if (e && e.name === 'AbortError') return 'abort'; }
  }
  return null;
}
function downloadFile(file) { const a = document.createElement('a'); a.href = URL.createObjectURL(file); a.download = file.name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 10000); }
async function copyImage(file) {
  try {
    const bmp = await createImageBitmap(file); const c = document.createElement('canvas'); c.width = bmp.width; c.height = bmp.height; c.getContext('2d').drawImage(bmp, 0, 0);
    const png = await new Promise((r) => c.toBlob(r, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]); return true;
  } catch { return false; }
}
async function sumCustomer() { const scan = state.lastScan; return scan && scan.customerUid ? C.getCustomer(scan.customerUid) : null; }
$('sumWa').onclick = async () => {
  const text = $('sumText').value, file = await summaryFile(), c = await sumCustomer();
  if (await shareFile(text, file, T('Mezuzah check', 'בדיקת מזוזה'))) return; // the phone: choose WhatsApp in the list
  if (file) $('sumMsg').textContent = (await copyImage(file)) ? T('The photo was copied – in the WhatsApp chat press Ctrl+V to paste it.', 'התמונה הועתקה – בצ׳אט של וואטסאפ לחץ Ctrl+V כדי להדביק אותה.') : (downloadFile(file), T('The photo was downloaded – attach it in WhatsApp (📎).', 'התמונה הורדה – צרף אותה בוואטסאפ (📎).'));
  window.open(c && c.phone ? waLink(c.phone, text) : `https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
};
$('sumMail').onclick = async () => {
  const text = $('sumText').value, file = await summaryFile(), c = await sumCustomer(), scan = state.lastScan;
  const subject = `${T('Mezuzah check', 'בדיקת מזוזה')}${scan && scan.itemName ? ` – ${scan.itemName}` : ''} · ${plainDate(scan ? scan.date : Date.now())}`;
  if (await shareFile(text, file, subject)) return;
  if (file) { downloadFile(file); $('sumMsg').textContent = T('The photo was downloaded – attach it to the email (📎).', 'התמונה הורדה – צרף אותה למייל (📎).'); }
  location.href = `mailto:${encodeURIComponent((c && c.email) || '')}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(text)}`;
};
$('sumPrint').onclick = async () => {
  const file = await summaryFile();
  const w = window.open('', '_blank'); if (!w) return;
  const src = file ? URL.createObjectURL(file) : '';
  w.document.write(`<!doctype html><html dir="rtl" lang="he"><meta charset="utf-8"><title>${T('Mezuzah check', 'בדיקת מזוזה')}</title><body style="font:18px/1.6 system-ui,sans-serif;max-width:680px;margin:30px auto"><div style="white-space:pre-wrap">${escapeHtml($('sumText').value)}</div>${src ? `<img src="${src}" style="max-width:100%;max-height:60vh;margin-top:16px;border:1px solid #ccc">` : ''}</body></html>`);
  w.document.close();
  const go = () => { w.focus(); w.print(); };
  const im = w.document.querySelector('img'); if (im && !im.complete) im.onload = go; else setTimeout(go, 100);
};

// ---------- 18: price list and receipt ----------
const PRICE_DEFAULT = [{ name: 'בדיקת מזוזה', price: 0, check: true }, { name: 'תיקון אות', price: 0 }, { name: 'החלפת מזוזה', price: 0 }, { name: 'בית מזוזה', price: 0 }];
async function getPrices() { return (await db.get('prices')) || PRICE_DEFAULT.map((p) => ({ ...p })); }
async function fillPriceEditor() {
  const list = $('priceList'); list.innerHTML = '';
  for (const p of await getPrices()) addPriceRow(p);
}
function addPriceRow(p = { name: '', price: 0 }) {
  const row = document.createElement('div'); row.className = 'pr';
  row.innerHTML = `<input class="nm" placeholder="${T('e.g. Letter fix', 'למשל: תיקון אות')}"><input class="pc" type="number" min="0" step="1" inputmode="decimal"><span>₪</span><button type="button">🗑</button>`;
  row.querySelector('.nm').value = p.name; row.querySelector('.pc').value = p.price || 0; row._check = !!p.check;
  row.querySelector('button').onclick = () => row.remove();
  $('priceList').appendChild(row);
}
$('priceAdd').onclick = () => addPriceRow();
$('priceSave').onclick = async () => {
  const list = [...$('priceList').children].map((r) => ({ name: r.querySelector('.nm').value.trim(), price: Number(r.querySelector('.pc').value) || 0, check: r._check })).filter((p) => p.name);
  if (list.length && !list.some((p) => p.check)) list[0].check = true;
  await db.set('prices', list); $('priceSave').textContent = T('Saved ✓', 'נשמר ✓'); setTimeout(() => { $('priceSave').textContent = T('Save price list', 'שמור מחירון'); }, 1500);
};
/** The checks of this customer that are not on a receipt yet (today and the last days). */
async function unbilled(scan) {
  if (!scan.customerUid) return [scan];
  const since = Date.now() - 3 * 864e5;
  const list = (await db.all('scans')).filter((s) => s.customerUid === scan.customerUid && s.mode !== 'learn' && !s.receipt && s.date >= since);
  return list.some((s) => s.uid === scan.uid) ? list : [...list, scan];
}
async function showReceipt() {
  const box = $('receiptBox'), scan = state.lastScan;
  box.hidden = !setts.prices || !scan; if (box.hidden) return;
  const prices = await getPrices(), bill = await unbilled(scan);
  $('receiptFor').textContent = scan.receipt ? T(`Receipt no. ${scan.receipt.no} was made for this check (₪${scan.receipt.total}).`, `לבדיקה הזאת הופקה קבלה מספר ${scan.receipt.no} (₪${scan.receipt.total}).`)
    : `${scan.customerName || T('No customer', 'בלי לקוח')}: ${bill.map((s) => s.itemName || T('mezuzah', 'מזוזה')).join(', ')}`;
  const lines = $('receiptLines'); lines.innerHTML = '';
  for (const p of prices) {
    const row = document.createElement('div'); row.className = 'rl';
    row.innerHTML = '<span></span><input type="number" min="0" step="1" inputmode="numeric"> × <b></b>';
    row.querySelector('span').textContent = p.name; row.querySelector('b').textContent = `₪${p.price}`;
    row.querySelector('input').value = p.check ? bill.length : 0;
    row.querySelector('input').oninput = sumReceipt;
    row._p = p; lines.appendChild(row);
  }
  sumReceipt();
  $('receiptGo').onclick = async () => {
    const items = [...lines.children].map((r) => ({ name: r._p.name, price: r._p.price, qty: Number(r.querySelector('input').value) || 0 })).filter((x) => x.qty > 0);
    if (!items.length) { alert(T('Nothing to bill.', 'אין מה לחייב.')); return; }
    const total = items.reduce((t, x) => t + x.qty * x.price, 0);
    const no = ((await db.get('receiptNo')) || 0) + 1; await db.set('receiptNo', no);
    const rc = { no, total, date: Date.now() };
    for (const s of bill) { s.receipt = rc; await db.put('scans', s); await queueScanUpdate(s.uid, { receipt: rc }); }
    if (state.lastScan) state.lastScan.receipt = rc;
    runSync();
    printReceipt({ no, date: rc.date, items, total, customer: scan.customerName || '', mezuzot: bill.map((s) => s.itemName).filter(Boolean), business: (await db.get('business')) || {} });
    $('receiptMsg').textContent = T(`Receipt no. ${no} saved ✓`, `קבלה מספר ${no} נשמרה ✓`);
    showReceipt();
  };
}
function sumReceipt() { const t = [...$('receiptLines').children].reduce((a, r) => a + (Number(r.querySelector('input').value) || 0) * r._p.price, 0); $('receiptTotal').textContent = `₪${t}`; }
function printReceipt(r) {
  const b = r.business, esc = escapeHtml;
  const w = window.open('', '_blank'); if (!w) return;
  w.document.write(`<!doctype html><html dir="rtl" lang="he"><meta charset="utf-8"><title>קבלה ${r.no}</title><body style="font:16px/1.6 system-ui,sans-serif;max-width:600px;margin:30px auto">
    <h2 style="margin:0">${esc(b.name || '')}</h2><div>${[b.sofer, b.phone, b.address].filter(Boolean).map(esc).join(' · ')}</div>${b.extra ? `<div>${esc(b.extra)}</div>` : ''}
    <h1 style="text-align:center">קבלה מספר ${r.no}</h1>
    <p>תאריך: ${esc(dateStr(r.date))}<br>לכבוד: ${esc(r.customer || '')}${r.mezuzot.length ? `<br>המזוזות: ${esc(r.mezuzot.join(', '))}` : ''}</p>
    <table style="width:100%;border-collapse:collapse" border="1" cellpadding="6"><tr><th>פריט</th><th>כמות</th><th>מחיר</th><th>סה״כ</th></tr>
    ${r.items.map((x) => `<tr><td>${esc(x.name)}</td><td>${x.qty}</td><td>₪${x.price}</td><td>₪${x.qty * x.price}</td></tr>`).join('')}
    <tr><th colspan="3" style="text-align:start">סה״כ לתשלום</th><th>₪${r.total}</th></tr></table>
    <p style="margin-top:40px">חתימה: ____________________</p></body></html>`);
  w.document.close(); setTimeout(() => { w.focus(); w.print(); }, 150);
}

// ---------- 21 + 22 + 2 + 15 + 17 + 18: the switches in Settings ----------
async function showSettings() {
  $('setParts').checked = setts.parts; $('setRoom').checked = setts.room; $('setJobRemind').checked = setts.jobRemind; $('setJobDays').value = setts.jobDays; $('setPrices').checked = setts.prices;
  $('priceBox').hidden = !setts.prices; if (setts.prices) fillPriceEditor();
  const th = document.documentElement.dataset.theme;
  $('setDark').checked = th ? th === 'dark' : matchMedia('(prefers-color-scheme: dark)').matches;
  $('setPin').checked = !!(await db.get('pin'));
  showLook();
  showBackupInfo();
}
$('setParts').onchange = () => saveSetts({ parts: $('setParts').checked });
$('setRoom').onchange = () => saveSetts({ room: $('setRoom').checked });
$('setJobRemind').onchange = async () => { await saveSetts({ jobRemind: $('setJobRemind').checked }); showJobBanner(); };
$('setJobDays').onchange = async () => { await saveSetts({ jobDays: Math.max(1, Math.min(90, Number($('setJobDays').value) || 7)) }); showJobBanner(); };
$('setPrices').onchange = async () => { await saveSetts({ prices: $('setPrices').checked }); $('priceBox').hidden = !setts.prices; if (setts.prices) fillPriceEditor(); };
$('setDark').onchange = () => {
  const t = $('setDark').checked ? 'dark' : 'light';
  document.documentElement.dataset.theme = t; try { localStorage.setItem('theme', t); } catch { /* ignore */ }
  showLook();
};
// ---------- the look of the app: dark and gold (when nothing was chosen), klaf, light and clean ----------
const curLook = () => { const l = document.documentElement.dataset.look; return l === 'dark' || l === 'light' ? l : 'klaf'; };
function showLook() {
  const look = curLook();
  for (const b of $('lookPick').children) { const on = b.dataset.look === look; b.classList.toggle('on', on); b.setAttribute('aria-checked', on ? 'true' : 'false'); }
  $('setDarkRow').hidden = look !== 'klaf'; // dark mode belongs to the klaf look; the two other looks have their own colours
  // the colour of the phone's top bar follows the look
  const m = document.querySelector('meta[name="theme-color"]');
  if (m) { const bg = getComputedStyle(document.documentElement).getPropertyValue('--bg').trim(); if (bg) m.content = bg; }
}
$('lookPick').addEventListener('click', (e) => {
  const b = e.target.closest('[data-look]'); if (!b) return;
  const look = b.dataset.look;
  if (look === 'klaf') delete document.documentElement.dataset.look; else document.documentElement.dataset.look = look;
  try { localStorage.setItem('look', look); } catch { /* ignore */ } // no choice = the dark look (theme.js), so the klaf look is kept by name
  showLook();
});
showLook();

// ---------- 22: PIN code ----------
async function pinHash(pin, salt) {
  const text = `${salt}:${pin}`;
  try { const b = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text)); return [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join(''); }
  catch { let h = 2166136261; for (const c of text) { h ^= c.charCodeAt(0); h = Math.imul(h, 16777619); } return `f${(h >>> 0).toString(16)}`; }
}
/** The lock screen. mode 'check' resolves when the right code is typed; mode 'set' resolves with a new code (or null). */
function lockScreen(mode = 'check', p = null, cancel = false) {
  return new Promise((resolve) => {
    const box = $('lockBox'), inp = $('lockInput'), msg = $('lockMsg');
    let first = null, wrong = 0;
    box.hidden = false; inp.value = ''; msg.textContent = '';
    $('lockTitle').textContent = mode === 'set' ? T('🔒 Choose a code (4–8 digits)', '🔒 בחר קוד (4–8 ספרות)') : T('🔒 Type the code', '🔒 הקש את הקוד');
    const pad = $('lockPad'); pad.innerHTML = '';
    const finish = (v) => { box.hidden = true; resolve(v); };
    const submit = async () => {
      const v = inp.value.replace(/\D/g, '');
      if (mode === 'set') {
        if (v.length < 4) { msg.textContent = T('At least 4 digits.', 'לפחות 4 ספרות.'); return; }
        if (!first) { first = v; inp.value = ''; $('lockTitle').textContent = T('🔒 Type it again', '🔒 הקש שוב את הקוד'); return; }
        if (first !== v) { first = null; inp.value = ''; $('lockTitle').textContent = T('🔒 Choose a code (4–8 digits)', '🔒 בחר קוד (4–8 ספרות)'); msg.textContent = T('The two codes were not the same. Try again.', 'שני הקודים לא היו זהים. נסה שוב.'); return; }
        finish(v); return;
      }
      if ((await pinHash(v, p.salt)) === p.hash) { finish(true); return; }
      wrong++; inp.value = ''; msg.textContent = T('Wrong code.', 'קוד שגוי.');
      if (wrong >= 5) { inp.disabled = true; msg.textContent = T('Wrong 5 times – wait 30 seconds.', 'שגוי 5 פעמים – חכה 30 שניות.'); setTimeout(() => { inp.disabled = false; wrong = 0; msg.textContent = ''; }, 30000); }
    };
    for (const k of ['1', '2', '3', '4', '5', '6', '7', '8', '9', '⌫', '0', '✓']) {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = k;
      b.onclick = () => { if (inp.disabled) return; if (k === '⌫') inp.value = inp.value.slice(0, -1); else if (k === '✓') submit(); else if (inp.value.length < 8) { inp.value += k; if (mode === 'check' && inp.value.length >= 4) submit(); } };
      pad.appendChild(b);
    }
    if (cancel) { const b = document.createElement('button'); b.type = 'button'; b.className = 'link'; b.textContent = T('Cancel', 'ביטול'); b.onclick = () => finish(null); msg.after(b); box._cancel = b; }
    inp.onkeydown = (e) => { if (e.key === 'Enter') submit(); };
    inp.oninput = () => { inp.value = inp.value.replace(/\D/g, '').slice(0, 8); if (mode === 'check' && inp.value.length >= 4) submit(); };
    setTimeout(() => inp.focus(), 50);
  }).finally(() => { const b = $('lockBox')._cancel; if (b) { b.remove(); $('lockBox')._cancel = null; } });
}
async function pinGate() { const p = await db.get('pin'); if (p && p.hash) await lockScreen('check', p); }
let hiddenAt = 0;
document.addEventListener('visibilitychange', async () => {
  if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
  if (hiddenAt && Date.now() - hiddenAt > 10 * 60000 && $('lockBox').hidden) { const p = await db.get('pin'); if (p && p.hash) await lockScreen('check', p); }
});
$('setPin').onchange = async () => {
  const on = $('setPin').checked, p = await db.get('pin');
  if (on) {
    const v = await lockScreen('set', null, true);
    if (!v) { $('setPin').checked = false; return; }
    const salt = Math.random().toString(36).slice(2);
    await db.set('pin', { salt, hash: await pinHash(v, salt) });
    toast(T('🔒 From now on the app opens with the code. (If you forget it, the app has to be deleted and installed again.)', '🔒 מעכשיו האפליקציה נפתחת עם הקוד. (אם שוכחים אותו צריך למחוק את האפליקציה ולהתקין מחדש.)'));
  } else if (p && p.hash) {
    const ok = await lockScreen('check', p, true);
    if (!ok) { $('setPin').checked = true; return; }
    await db.set('pin', null); toast(T('The code was removed.', 'הקוד הוסר.'));
  }
};

// ---------- 23: automatic backup of the library and Qwen's rules ----------
const enc = (k, v) => (v instanceof Uint8Array ? { __u8: u8ToB64(v) } : v instanceof Float32Array ? { __f32: u8ToB64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) } : v instanceof Uint8ClampedArray ? { __u8: u8ToB64(new Uint8Array(v.buffer, v.byteOffset, v.byteLength)) } : v);
const dec = (k, v) => (v && typeof v === 'object' && typeof v.__u8 === 'string' ? b64ToU8(v.__u8) : v && typeof v === 'object' && typeof v.__f32 === 'string' ? new Float32Array(b64ToU8(v.__f32).buffer) : v);
async function backupText() {
  const keys = ['aiRules', 'aiConflicts', 'aiConflictsOk', 'aiQueue', 'spots', 'pcSpots', 'styleNotes', 'prices', 'business', 'setts', 'aiGuessStats', 'scribes', 'refText', 'refConfirmed'];
  const kv = {}; for (const k of keys) kv[k] = await db.get(k);
  const samples = (await db.all('samples')).map(({ id, ...s }) => s);
  return JSON.stringify({ format: 'mezuzah-checker-backup', version: 1, app: self.APP_VERSION, date: Date.now(), kv, samples }, enc);
}
const backupName = () => `mezuzah-backup-${new Date().toISOString().slice(0, 10)}.json`;
async function backupDest() { return { dir: await db.get('backupDir'), pc: await db.get('backupPcDir') }; }
async function doBackup(byHand = false) {
  const d = await backupDest();
  if (!d.dir && !d.pc) {
    if (byHand) { downloadFile(new File([await backupText()], backupName(), { type: 'application/json' })); await db.set('backupLast', Date.now()); showBackupInfo(); }
    return false;
  }
  try {
    const text = await backupText();
    if (d.dir) {
      let perm = await d.dir.queryPermission({ mode: 'readwrite' });
      if (perm !== 'granted' && byHand) perm = await d.dir.requestPermission({ mode: 'readwrite' });
      if (perm !== 'granted') { await db.set('backupNeedsOk', true); showBackupNote(); return false; }
      const fh = await d.dir.getFileHandle(backupName(), { create: true });
      const wr = await fh.createWritable(); await wr.write(text); await wr.close();
    } else {
      const r = await (await pcRequest('/api/backup', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ dir: d.pc, name: backupName(), data: text }), timeout: 120000 })).json();
      if (!r.ok) throw new Error(r.error || 'failed');
    }
    await db.set('backupLast', Date.now()); await db.set('backupNeedsOk', false); await db.set('backupError', null);
    showBackupInfo(); showBackupNote();
    if (byHand) toast(`💾 ${T('Backup saved', 'הגיבוי נשמר')}: ${backupName()}`);
    return true;
  } catch (e) { await db.set('backupError', e.message); showBackupInfo(); if (byHand) alert(T('The backup failed: ', 'הגיבוי נכשל: ') + e.message); return false; }
}
async function autoBackup() {
  const d = await backupDest(); if (!d.dir && !d.pc) return;
  const last = (await db.get('backupLast')) || 0;
  if (Date.now() - last > 20 * 3600e3) doBackup(false);
}
async function showBackupInfo() {
  const d = await backupDest(), last = await db.get('backupLast'), err = await db.get('backupError');
  const where = d.dir ? `📁 ${d.dir.name}` : d.pc ? `🖥 ${d.pc}` : T('no folder chosen yet', 'עוד לא נבחרה תיקייה');
  $('backupInfo').textContent = `${T('Backup to', 'גיבוי אל')}: ${where}${last ? ` · ${T('last backup', 'גיבוי אחרון')} ${dateTimeStr(last)}` : ''}${err ? ` · ⚠ ${err}` : ''}`;
  const ss = await getSettings();
  $('backupPcRow').hidden = !!window.showDirectoryPicker || !(ss.code || ON_PC);
  $('backupPcDir').value = d.pc || '';
}
async function showBackupNote() {
  const n = $('backupNote'); n.hidden = !(await db.get('backupNeedsOk')); if (n.hidden) return;
  const d = await backupDest();
  n.textContent = `💾 ${T(`Tap here to allow the daily backup to the folder "${d.dir ? d.dir.name : ''}"`, `לחץ כאן כדי לאשר את הגיבוי היומי לתיקייה "${d.dir ? d.dir.name : ''}"`)}`;
  n.onclick = () => doBackup(true);
}
$('backupPick').onclick = async () => {
  if (window.showDirectoryPicker) {
    try { const h = await window.showDirectoryPicker({ id: 'mezuzah-backup', mode: 'readwrite' }); await db.set('backupDir', h); await db.set('backupPcDir', null); await doBackup(true); } catch (e) { if (e.name !== 'AbortError') alert(e.message); }
    return;
  }
  const ss = await getSettings();
  if (ss.code || ON_PC) { $('backupPcRow').hidden = false; $('backupPcDir').focus(); alert(T('This browser cannot choose a folder. Type a folder on the PC (for example a USB stick) – the PC program saves the backup there every day.', 'הדפדפן הזה לא יכול לבחור תיקייה. הקלד תיקייה במחשב (למשל דיסק און קי) – תוכנת המחשב תשמור שם את הגיבוי כל יום.')); return; }
  alert(T('This browser cannot choose a folder. Use Chrome or Edge on the computer, or press "Back up now" to download the backup file and copy it yourself.', 'הדפדפן הזה לא יכול לבחור תיקייה. השתמש ב־Chrome או Edge במחשב, או לחץ "גבה עכשיו" כדי להוריד את קובץ הגיבוי ולהעתיק אותו בעצמך.'));
};
$('backupPcSave').onclick = async () => { const v = $('backupPcDir').value.trim(); await db.set('backupPcDir', v || null); if (v) await db.set('backupDir', null); if (v) await doBackup(true); else showBackupInfo(); };
$('backupNow').onclick = () => doBackup(true);
$('backupRestore').onchange = async (e) => {
  const f = e.target.files[0]; e.target.value = ''; if (!f) return;
  let o; try { o = JSON.parse(await f.text(), dec); } catch { alert(T('This is not a backup file.', 'זה לא קובץ גיבוי.')); return; }
  if (!o || o.format !== 'mezuzah-checker-backup') { alert(T('This is not a backup file.', 'זה לא קובץ גיבוי.')); return; }
  const kv = o.kv || {};
  if (!confirm(T(`Restore the backup of ${dateTimeStr(o.date)}? (${(o.samples || []).length} letters, ${(kv.aiRules || []).length} rules). What is on this device now stays – the backup is added to it.`, `לשחזר את הגיבוי מ־${dateTimeStr(o.date)}? (${(o.samples || []).length} אותיות, ${(kv.aiRules || []).length} כללים). מה שיש עכשיו במכשיר נשאר – הגיבוי מתווסף אליו.`))) return;
  const have = new Set((await db.all('samples')).map((s) => s.uid));
  await db.addMany('samples', (o.samples || []).filter((s) => s && s.label && s.x && !have.has(s.uid)));
  await mergeRules(kv.aiRules || []);
  if (kv.spots) await db.set('spots', { ...kv.spots, ...((await db.get('spots')) || {}) });
  if (kv.styleNotes) { const now = (await db.get('styleNotes')) || []; await db.set('styleNotes', [...kv.styleNotes.filter((n) => !now.some((m) => m.scanUid === n.scanUid)), ...now]); }
  for (const k of ['prices', 'business', 'aiGuessStats', 'scribes', 'aiConflictsOk']) if (kv[k] && !(await db.get(k))) await db.set(k, kv[k]);
  spotsChanged(); toast(T('The backup was restored ✓', 'הגיבוי שוחזר ✓')); openLibrary();
};

// ---------- photograph in parts: 3–4 photos, each with a line or two of the one before, joined into one picture ----------
const parts = { on: false, list: [], replace: -1, joined: null, joins: [] };
const partThumb = (img, W = 160) => { const c = document.createElement('canvas'); c.width = W; c.height = Math.round((img.height * W) / img.width); c.getContext('2d').drawImage(img, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', 0.7); };
function partsReset() { parts.on = false; parts.list = []; parts.replace = -1; parts.joined = null; parts.joins = []; }
function showPartsCam() {
  const on = parts.on && !$('camera').hidden;
  $('partsBar').hidden = !parts.on; $('partsShootBtn').classList.toggle('on', parts.on);
  if (!parts.on) { $('partsGhost').hidden = true; return; }
  const n = parts.list.length, at = parts.replace >= 0 ? parts.replace : n;
  $('partsCamTitle').textContent = parts.replace >= 0
    ? `צילום בחלקים – מצלם שוב את חלק ${at + 1}`
    : n ? `חלק ${n + 1}: צלם את ההמשך, עם שורה או שתיים מהחלק הקודם (למעלה רואים את סוף החלק הקודם)` : 'חלק 1: צלם את החלק העליון של המזוזה';
  $('partsCamStrip').innerHTML = parts.list.map((p, i) => `<figure><img src="${p.thumb}" alt=""><figcaption>${i + 1}</figcaption></figure>`).join('');
  $('partsJoin').hidden = n < 2 || parts.replace >= 0;
  $('partsJoin').textContent = `חבר את ${n} החלקים לתמונה אחת ←`;
  // the end of the part above, faint at the top of the camera: so the next photo starts a line or two before it ends
  const prev = parts.list[at - 1];
  $('partsGhost').hidden = !prev || !on; if (prev) $('partsGhost').src = prev.tail;
}
function partTail(img) { // the bottom 18% of a photo, for the faint guide at the top of the camera
  const W = 480, h = Math.round((img.height * W) / img.width), t = Math.round(h * 0.18);
  const c = document.createElement('canvas'); c.width = W; c.height = t;
  c.getContext('2d').drawImage(img, 0, img.height * (1 - t / h), img.width, img.height * (t / h), 0, 0, W, t);
  return c.toDataURL('image/jpeg', 0.7);
}
/** A photo (from the camera, a file or the scanner) while photographing in parts. */
function addPart(img) {
  const p = { img, thumb: partThumb(img), tail: partTail(img) };
  if (parts.replace >= 0) { parts.list[parts.replace] = p; parts.replace = -1; joinParts(); return; }
  parts.list.push(p);
  if (parts.list.length >= 6) { joinParts(); return; }
  startCapture(state.mode, true);
}
$('partsShootBtn').onclick = async () => {
  parts.on = !parts.on; if (!parts.on) partsReset();
  autoShoot = parts.on ? false : ((await db.get('autoShoot')) ?? true); showAuto(); showPartsCam();
  if (parts.on) toast('צילום בחלקים: צלם 3–4 תמונות מלמעלה למטה. כל תמונה צריכה להכיל שורה או שתיים מהתמונה הקודמת.');
};
$('partsCancel').onclick = async () => { partsReset(); autoShoot = (await db.get('autoShoot')) ?? true; showAuto(); showPartsCam(); };
$('partsJoin').onclick = () => { stopCamera(); joinParts(); };
$('partsHomeBtn').onclick = () => { partsReset(); parts.on = true; startCapture('check', true); };
$('partsMore').onclick = () => { parts.joined = null; startCapture(state.mode, true); };
$('partsRestart').onclick = () => { parts.list = []; parts.replace = -1; parts.joined = null; startCapture(state.mode, true); };
$('partsOk').onclick = () => { const c = parts.joined; if (!c) return; partsReset(); process(c); };
async function joinParts() {
  stopCamera();
  show('busy', false);
  $('busyMsg').textContent = `מחבר ${parts.list.length} תמונות לתמונה אחת…`;
  await new Promise((r) => setTimeout(r, 30));
  let out;
  try { out = stitchParts(parts.list.map((p) => p.img)); } catch (e) { alert(`לא הצלחתי לחבר את התמונות: ${e.message}`); startCapture(state.mode, true); return; }
  parts.joined = out.canvas; parts.joins = out.joins;
  show('parts', false);
  $('title').textContent = TITLES.parts;
  const pc = $('partsCanvas'); pc.width = Math.min(1200, out.canvas.width); pc.height = Math.round((out.canvas.height * pc.width) / out.canvas.width);
  const k = pc.width / out.canvas.width, x = pc.getContext('2d');
  x.drawImage(out.canvas, 0, 0, pc.width, pc.height);
  x.setLineDash([12, 8]); x.lineWidth = 3;
  out.joins.forEach((j, i) => { x.strokeStyle = j.ok ? 'rgba(47,107,58,.9)' : 'rgba(179,38,30,.95)'; x.beginPath(); x.moveTo(0, j.y * k); x.lineTo(pc.width, j.y * k); x.stroke(); x.setLineDash([]); x.fillStyle = j.ok ? '#2F6B3A' : '#B3261E'; x.fillRect(4, j.y * k - 13, 30, 26); x.fillStyle = '#fff'; x.font = 'bold 16px Assistant, sans-serif'; x.fillText(`${i + 1}`, 14, j.y * k + 6); x.setLineDash([12, 8]); });
  const bad = new Set(out.joins.map((j, i) => (j.ok ? -1 : i)).filter((i) => i >= 0));
  $('partsStrip').innerHTML = parts.list.map((p, i) => `<figure class="${bad.has(i - 1) ? 'bad' : ''}"><img src="${p.thumb}" alt=""><figcaption>${i + 1}</figcaption><button type="button" data-redo="${i}">צלם שוב</button></figure>`).join('');
  for (const b of $('partsStrip').querySelectorAll('[data-redo]')) b.onclick = () => redoPart(Number(b.dataset.redo));
  const WHY = { nomatch: 'לא מצאתי את אותן שורות בשתי התמונות – אולי אין חפיפה ביניהן (חסרה שורה).', weak: 'ההתאמה בין התמונות חלשה – ייתכן ששורה מופיעה פעמיים או חסרה.', double: 'החיבור יכול להתאים גם שורה אחת למעלה או למטה – ייתכן ששורה מופיעה פעמיים או חסרה.', small: 'החפיפה בין התמונות קטנה מאוד – ייתכן שחסרה שורה.', same: 'שתי התמונות כמעט זהות – אולי צולם אותו חלק פעמיים.' };
  $('partsNotes').innerHTML = out.joins.map((j, i) => `<div class="note parts-note ${j.ok ? 'good' : 'bad'}" data-j="${i}"><b>חיבור ${i + 1} (בין חלק ${i + 1} לחלק ${i + 2}):</b> ${j.ok ? 'נראה טוב' : WHY[j.why] || 'לא בטוח'}<div class="ai small"></div><div class="row"${j.ok ? ' hidden' : ''}><button type="button" data-redo="${i + 1}">📷 צלם שוב את חלק ${i + 2}</button><button type="button" data-fine="${i}">זה בסדר</button></div></div>`).join('');
  for (const b of $('partsNotes').querySelectorAll('[data-redo]')) b.onclick = () => redoPart(Number(b.dataset.redo));
  for (const b of $('partsNotes').querySelectorAll('[data-fine]')) b.onclick = () => { const n = b.closest('.parts-note'); n.classList.remove('bad'); n.classList.add('good'); b.parentElement.hidden = true; };
  checkJoinsWithQwen(out);
}
function redoPart(i) { parts.on = true; parts.replace = i; parts.joined = null; startCapture(state.mode, true); }
let joinJob = 0;
async function checkJoinsWithQwen(out) {
  const my = ++joinJob;
  if (!(await aiOk())) return;
  for (const [i, j] of out.joins.entries()) {
    if (my !== joinJob || $('parts').hidden) return;
    const el = $('partsNotes').querySelector(`[data-j="${i}"]`); if (!el) continue;
    const ai = el.querySelector('.ai'); ai.textContent = '🤖 Qwen בודק את החיבור…';
    try {
      const r = await joinCheck({ image: joinImage(out.canvas, j.y), n: i + 1 });
      if (my !== joinJob) return;
      // the app's own match is measured exactly; when it is very strong, Qwen's doubt is a note to look at, not a red join
      const sure = j.ok && j.score >= 0.8;
      ai.textContent = `🤖 Qwen: ${r.say}${r.bad ? (sure ? ' (ההתאמה שהאפליקציה מדדה חזקה מאוד – הסתכל בעין על הקו האדום.)' : ` – כדאי לצלם שוב את חלק ${i + 2}.`) : ''}`;
      if (r.bad && !sure) { el.classList.remove('good'); el.classList.add('bad'); el.querySelector('.row').hidden = false; }
    } catch { ai.textContent = ''; if (!(await aiOk())) return; }
  }
}

// for automatic testing only (open index.html?dev)
if (location.search.includes('dev')) window.__stitch = (imgs) => stitchParts(imgs);
if (location.search.includes('dev')) window.__cropToKlaf = cropToKlaf; // tests: the crop right after a scan
if (location.search.includes('dev')) window.__checkImage = (img, mode = 'check') => { state.mode = mode; if (mode !== 'check') state.target = null; return process(img); };

init();
