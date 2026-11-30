// Main screen logic of the phone app.
import * as db from './db.js';
import { Camera } from './camera.js';
import { MEZUZAH_TEXT, referenceStats, LETTERS, LETTER_NAMES } from './reference.js';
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
import { b64ToU8 } from './library.js';
import { T, dateStr, dateTimeStr, translatePage, getLang } from './i18n.js';
import { HE_APP } from './lang-he.js';
import { STYLES, buildPrototypes, styleName } from './styles.js';
import { suggestLevel, LEVELS } from './level.js';
import { loadFonts } from './synth.js';
import { normalizeMask } from './crop.js';
import { queueScanUpdate } from './sync.js';
import { openImageFile, FileProblem } from './fileread.js';
import { homography } from './klaf.js';
import { readPixels, pixelMode, pixelHelp } from './pixels.js';
import { aiStatus, learnFromWords as aiLearn, workQueue, getRules, deleteRule, pendingCount, rulesFor, styleRules, viewPng } from './ai-local.js';
import { explainSpot, askSpot, guessLetter, customerSummary, reminderText, findConflicts, whichCustomer, helpAnswer } from './ai-features.js';
import { KIND_WORDS } from './level.js';
translatePage(HE_APP);

const $ = (id) => document.getElementById(id);
const ANALYSIS_MAX = 3200; // longest side of the klaf picture used for checking
const INPUT_MAX = 4200;    // the photo is sent this big, so the klaf keeps its detail after it is cut out
const TITLES = {
  home: T('Mezuzah Checker', 'בודק מזוזות'), camera: T('Take a photo', 'צילום'), busy: T('Checking…', 'בודק…'), report: T('Places to check', 'מקומות לבדיקה'),
  learned: T('Learned', 'נלמד'), retake: T('Take the photo again', 'צלם שוב'), review: T('Review unsure letters', 'אותיות לבדיקה'), library: T('Library & AI', 'ספרייה ובינה'), reference: T('Reference text', 'נוסח המזוזה'), history: T('History', 'היסטוריה'),
  who: T('Who is this check for?', 'עבור מי הבדיקה?'), customers: T('Customers & reminders', 'לקוחות ותזכורות'), customer: T('Customer', 'לקוח'), compare: T('Before / after', 'לפני / אחרי'), cert: T('Result & certificate', 'תוצאה ותעודה'),
};

let state = { mode: 'check', refText: MEZUZAH_TEXT, refConfirmed: false, modelJson: null, sens: 0.15, target: null };
let camera = null;
// opened on the PC itself (the PC program serves the app at http://localhost:8080/)
const ON_PC = ['localhost', '127.0.0.1', '[::1]'].includes(location.hostname);
const DESKTOP = typeof matchMedia !== 'undefined' && matchMedia('(pointer: fine)').matches;
const stack = [];

// ---------- navigation ----------
function show(id, push = true) {
  const cur = document.querySelector('.screen:not([hidden])');
  if (cur && cur.id === 'camera' && id !== 'camera') stopCamera();
  if (push && cur && cur.id !== id && cur.id !== 'busy') stack.push(cur.id);
  for (const s of document.querySelectorAll('.screen')) s.hidden = s.id !== id;
  if ($('pageBar') && !['report', 'learned', 'retake', 'cert', 'compare'].includes(id)) $('pageBar').hidden = true;
  if ($('spotBox') && !$('spotBox').hidden) closeSpot();
  $('title').textContent = TITLES[id] || '';
  $('backBtn').hidden = id === 'home';
  window.scrollTo(0, 0);
  const enter = { home: refreshHome, review: openReview, library: openLibrary, reference: openReference, history: openHistory, customers: openCustomers, who: openWho }[id];
  if (enter) enter();
}
$('backBtn').onclick = () => show(stack.pop() || 'home', false);
$('appVer').textContent = `${T('Version', 'גרסה')} ${self.APP_VERSION || ''}`;
document.addEventListener('click', (e) => {
  const go = e.target.closest('[data-go]');
  if (go) { e.preventDefault(); if (go.dataset.go === 'home') stack.length = 0; show(go.dataset.go, go.dataset.go !== 'home'); }
});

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
    if (!s.code && code) await saveSettings({ code, url: '' });
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('sw.js').catch(() => {});
  if (navigator.storage && navigator.storage.persist) navigator.storage.persist().catch(() => {});
  show('home', false);
  runSync();
  setInterval(() => { if (document.visibilityState === 'visible') runSync(); }, 60000);
  // explanations that waited for Qwen are learned as soon as it is connected
  const aiWork = () => workQueue(ruleMade).then(showAiLine).catch(() => {});
  setTimeout(aiWork, 4000); setInterval(aiWork, 5 * 60000);
  window.addEventListener('online', runSync);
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
$('newCustBtn').onclick = async () => {
  const c = await C.saveCustomer({ name: $('custSearch').value });
  await queueRecords([c], []);
  $('custSearch').value = c.name; pickCustomer(c);
};
async function pickCustomer(c) {
  whoCust = c; state.target = null; $('whoGo').hidden = true;
  await fillCustPick();
  $('itemBox').hidden = false;
  $('itemTitle').textContent = T(`Which mezuzah of ${c.name}?`, `איזו מזוזה של ${c.name}?`);
  const items = await C.itemsOf(c.uid);
  const ul = $('itemPick'); ul.innerHTML = '';
  for (const it of items) {
    const li = document.createElement('li');
    li.innerHTML = '<span></span><span class="sub"></span>';
    li.firstChild.textContent = it.name;
    li.lastChild.textContent = it.lastCheck ? T(`last ${dateStr(it.lastCheck)}`, `נבדקה ${dateStr(it.lastCheck)}`) : T('not checked yet', 'עוד לא נבדקה');
    li.onclick = () => { state.target = { customer: c, item: it }; for (const x of ul.children) x.classList.toggle('sel', x === li); $('whoGo').hidden = false; };
    ul.appendChild(li);
  }
  if (items.length === 1) ul.firstChild.click();
  if (!items.length) $('newItemName').value = T('Front door', 'דלת כניסה');
}
$('newItemBtn').onclick = async () => {
  if (!whoCust || !$('newItemName').value.trim()) return;
  const it = await C.saveItem({ customerUid: whoCust.uid, name: $('newItemName').value });
  await queueRecords([], [it]);
  $('newItemName').value = '';
  await pickCustomer(whoCust);
  [...$('itemPick').children].at(-1).click();
};
$('whoGo').onclick = () => startCapture('check', true);
$('whoSkip').onclick = () => { state.target = null; startCapture('check', true); };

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
  $('cName').value = curCust.name; $('cPhone').value = curCust.phone || ''; $('cAddress').value = curCust.address || ''; $('cNotes').value = curCust.notes || '';
  const box = $('cItems'); box.innerHTML = '';
  const items = await C.itemsOf(cuid);
  if (!items.length) box.innerHTML = `<p class="small">${T('No mezuzot yet.', 'אין עדיין מזוזות.')}</p>`;
  for (const it of items) {
    const due = C.nextDue(it), st = C.dueState(it);
    const card = document.createElement('div'); card.className = 'item-card';
    card.innerHTML = `<b></b><div class="small last"></div><div class="small due"></div>
      <div class="row"><label class="small">${T('Check every', 'בדיקה כל')} <input type="number" min="1" max="120" class="months"> ${T('months', 'חודשים')}</label></div>
      <div class="row"><button class="primary go">📷 ${T('Check now', 'בדוק עכשיו')}</button><button class="cal">📅 ${T('Reminder', 'תזכורת')}</button><button class="del danger">${T('Remove', 'הסר')}</button></div>`;
    card.querySelector('b').textContent = it.name;
    card.querySelector('.last').textContent = it.lastCheck ? `${T('Last checked', 'נבדקה לאחרונה')} ${dateStr(it.lastCheck)}` : T('Not checked yet', 'עוד לא נבדקה');
    const dueEl = card.querySelector('.due');
    dueEl.textContent = due ? `${st === 'overdue' ? T('Overdue since', 'באיחור מאז') : T('Next check', 'הבדיקה הבאה')} ${dateStr(due)}` : '';
    dueEl.className = `small due due-${st}`;
    const mi = card.querySelector('.months'); mi.value = it.months || C.DEFAULT_MONTHS;
    mi.onchange = async () => { const r = await C.saveItem({ ...it, months: mi.value }); await queueRecords([], [r]); openCustomer(cuid); };
    card.querySelector('.go').onclick = () => { state.target = { customer: curCust, item: it }; startCapture('check', true); };
    card.querySelector('.cal').disabled = !due;
    card.querySelector('.cal').onclick = () => downloadCalendar([{ item: it, customer: curCust, due }], `mezuzah-${curCust.name}-${it.name}`);
    card.querySelector('.del').onclick = async () => { if (!confirm(T(`Remove "${it.name}"?`, `להסיר את "${it.name}"?`))) return; const r = await C.saveItem({ ...it, deleted: true }); await queueRecords([], [r]); openCustomer(cuid); };
    box.appendChild(card);
  }
}
$('cSave').onclick = async () => {
  if (!$('cName').value.trim()) { alert(T('Please enter a name.', 'נא להזין שם.')); return; }
  curCust = await C.saveCustomer({ ...curCust, name: $('cName').value, phone: $('cPhone').value, address: $('cAddress').value, notes: $('cNotes').value });
  await queueRecords([curCust], []); runSync();
  $('title').textContent = curCust.name;
};
$('cDelete').onclick = async () => {
  if (!confirm(T(`Delete ${curCust.name}? Their past checks stay in the history.`, `למחוק את ${curCust.name}? הבדיקות הקודמות נשארות בהיסטוריה.`))) return;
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
  if (!s.code) return T('PC sync is off (Library & AI → PC sync).', 'הסנכרון עם המחשב כבוי (ספרייה ובינה ← סנכרון עם המחשב).');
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
  $('refWarn').hidden = state.refConfirmed;
  const [nSamples, nReview, nScans] = await Promise.all([db.count('samples'), db.count('review'), db.count('scans')]);
  $('reviewCount').textContent = nReview;
  $('reviewCount').hidden = !nReview;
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
  showAiLine(); showDaily();
  $('homeStatus').innerHTML = `${T(`Library: <b>${nSamples}</b> sure letters · <b>${nReview}</b> to review · <b>${nScans}</b> mezuzot checked`, `ספרייה: <b>${nSamples}</b> אותיות בטוחות · <b>${nReview}</b> לבדיקה · <b>${nScans}</b> מזוזות נבדקו`)}<br>${model}<br><span id="syncLine"></span>`;
  showSyncStatus();
}

// ---------- camera ----------
$('checkBtn').onclick = () => { state.target = null; show('who'); };
$('learnBtn').onclick = () => startCapture('learn');
$('learnAgain').onclick = () => startCapture('learn');
$('retakeBtn').onclick = () => startCapture(state.mode, true);

async function startCapture(mode, keepTarget = false) {
  if (!keepTarget) state.target = null;
  if (!state.refConfirmed) {
    if (!confirm(T('The reference text has not been confirmed yet. Open it now?\n(Press Cancel to continue anyway.)', 'נוסח המזוזה עוד לא אושר. לפתוח אותו עכשיו?\n(לחץ ביטול כדי להמשיך בכל זאת.)'))) { /* continue */ } else { show('reference'); return; }
  }
  state.mode = mode;
  show('camera');
  $('title').textContent = mode === 'learn' ? T('Learn: take a photo', 'למידה: צלם') : T('Check: take a photo', 'בדיקה: צלם');
  $('noCam').hidden = true; $('camPick').hidden = true;
  const ss = await getSettings();
  $('scanBtn').hidden = $('scanBtn2').hidden = !(ss.code && ss.scan);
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
  autoShoot = (await db.get('autoShoot')) ?? true;
  showAuto();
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
  if (!k) tips.unshift(T('Put the whole klaf in the picture, on a dark plain cloth.', 'הכנס את כל הקלף לתמונה, על בד כהה וחלק.'));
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
async function cropToKlaf(img) {
  const W = img.width, H = img.height, k = Math.min(1, 700 / Math.max(W, H));
  const w = Math.max(1, Math.round(W * k)), h = Math.max(1, Math.round(H * k));
  const c = document.createElement('canvas'); c.width = w; c.height = h;
  const cx = c.getContext('2d', { willReadFrequently: true }); cx.drawImage(img, 0, 0, w, h);
  const d = await readPixels(cx, 0, 0, w, h);
  const g = new Uint8Array(w * h), hist = new Uint32Array(256);
  for (let i = 0; i < w * h; i++) { const v = (d[i * 4] * 0.3 + d[i * 4 + 1] * 0.59 + d[i * 4 + 2] * 0.11) | 0; g[i] = v; hist[v]++; }
  let acc = 0, white = 0;
  for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= w * h * 0.1) { white = v; break; } }
  if (white < 170) return img; // no white glass / lid around it
  const bx = Math.round(w * 0.015), by = Math.round(h * 0.015); // ignore the dark edge of the scanner glass
  const rows = new Uint32Array(h), cols = new Uint32Array(w);
  for (let y = by; y < h - by; y++) for (let x = bx; x < w - bx; x++) {
    const i = y * w + x;
    if (g[i] < white - 22 || d[i * 4] - d[i * 4 + 2] > 22) { rows[y]++; cols[x]++; } // darker than the lid, or the yellow of the klaf
  }
  const span = (arr, n, other) => { let a = -1, b = -1; for (let i = 0; i < n; i++) if (arr[i] > other * 0.04) { if (a < 0) a = i; b = i; } return [a, b]; };
  const [y0, y1] = span(rows, h, w), [x0, x1] = span(cols, w, h);
  if (y0 < 0 || x0 < 0) return img;
  const bw = x1 - x0 + 1, bh = y1 - y0 + 1;
  if (bw * bh > w * h * 0.85 || bw * bh < w * h * 0.02) return img;
  const m = 0.03 * Math.max(bw, bh);
  const X0 = Math.max(0, (x0 - m) / k), Y0 = Math.max(0, (y0 - m) / k), X1 = Math.min(W, (x1 + 1 + m) / k), Y1 = Math.min(H, (y1 + 1 + m) / k);
  const out = document.createElement('canvas'); out.width = Math.round(X1 - X0); out.height = Math.round(Y1 - Y0);
  out.getContext('2d').drawImage(img, X0, Y0, X1 - X0, Y1 - Y0, 0, 0, out.width, out.height);
  return out;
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
$('scanClose').onclick = () => { $('scanBox').hidden = true; };
$('scanFind').onclick = () => findScanners(true);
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
async function openScanner() {
  $('scanBox').hidden = false;
  $('scanDpi').value = String((await db.get('scanDpi')) || 600);
  if (!$('scanDev').options.length) await findScanners();
}
async function findScanners(fresh = false) {
  const sel = $('scanDev'); sel.innerHTML = ''; $('scanGo').disabled = true;
  $('scanMsg').textContent = T('Looking for scanners…', 'מחפש סורקים…');
  try {
    const r = await (await pcRequest(`/api/scanners${fresh ? '?fresh=1' : ''}`, { timeout: 60000 })).json();
    if (!r.ok) throw new Error(r.error);
    if (!r.list.length) { $('scanAddrBox').open = true; $('scanMsg').textContent = T('No scanner was found. Check that it is on and on the same Wi-Fi as the PC (or connected by USB), then press "Look for scanners again" – or type its address below.', 'לא נמצא סורק. בדוק שהוא דלוק ובאותה רשת Wi-Fi כמו המחשב (או מחובר ב־USB), ולחץ "חפש סורקים שוב" – או הקלד את הכתובת שלו למטה.'); return; }
    const last = await db.get('scanDevice');
    for (const d of r.list) { const o = document.createElement('option'); o.value = d.id; o.textContent = d.name; sel.appendChild(o); }
    if (last && r.list.some((d) => d.id === last)) sel.value = last;
    $('scanGo').disabled = false; $('scanMsg').textContent = '';
  } catch (e) { $('scanMsg').textContent = e.message; }
}
$('scanGo').onclick = async () => {
  const device = $('scanDev').value, dpi = Number($('scanDpi').value);
  await db.set('scanDevice', device); await db.set('scanDpi', dpi);
  $('scanGo').disabled = true;
  $('scanMsg').textContent = T('Scanning… (this can take a minute)', 'סורק… (זה יכול לקחת דקה)');
  try {
    const res = await pcRequest('/api/scan', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ device, dpi }), timeout: 300000 });
    const img = await createImageBitmap(await res.blob());
    $('scanBox').hidden = true; $('scanMsg').textContent = '';
    stopCamera();
    process(await cropToKlaf(img));
  } catch (e) { $('scanMsg').textContent = T('Scanning failed: ', 'הסריקה נכשלה: ') + e.message; }
  finally { $('scanGo').disabled = false; }
};

// ---------- ktav style: the typical shape of each letter in each style ----------
let fontProtosP = null;
/** Letter shapes of the STaM fonts: Ashkenaz ≈ Beit Yosef, Sefarad ≈ Sefaradi (Velish). */
function fontProtos() {
  if (!fontProtosP) fontProtosP = (async () => {
    try { await loadFonts(); } catch { return {}; }
    const out = {}, S = 160;
    const cv = document.createElement('canvas'); cv.width = cv.height = S;
    const ctx = cv.getContext('2d', { willReadFrequently: true });
    for (const [st, fam] of [['by', 'StamAshkenaz'], ['sfd', 'StamSefarad']]) {
      out[st] = {};
      for (const ch of LETTERS) {
        ctx.fillStyle = '#fff'; ctx.fillRect(0, 0, S, S);
        ctx.fillStyle = '#000'; ctx.font = `64px ${fam}`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(ch, S / 2, S / 2);
        const d = await readPixels(ctx, 0, 0, S, S);
        let x0 = S, y0 = S, x1 = -1, y1 = -1;
        for (let y = 0; y < S; y++) for (let x = 0; x < S; x++) if (d[(y * S + x) * 4] < 128) { if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        if (x1 < 0) continue;
        const w = x1 - x0 + 1, h = y1 - y0 + 1, m = new Uint8Array(w * h);
        for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) m[y * w + x] = d[((y0 + y) * S + x0 + x) * 4] < 128 ? 1 : 0;
        out[st][ch] = normalizeMask(m, w, h);
      }
    }
    return out;
  })();
  return fontProtosP;
}
/** Font shapes + every library letter whose mezuzah style was confirmed (so all four styles are learned from your own mezuzot). */
async function styleProtos() {
  const samples = (await db.all('samples')).filter((x) => x.style);
  return buildPrototypes(await fontProtos(), samples);
}

// ---------- running the check ----------
const worker = new Worker(new URL('./worker.js', import.meta.url), { type: 'module' });
let jobId = 0; const jobs = new Map();
worker.onmessage = (e) => { const j = jobs.get(e.data.id); if (j) { jobs.delete(e.data.id); e.data.ok ? j.resolve(e.data.res) : j.reject(new Error(e.data.error)); } };
const runJob = (msg, transfer) => new Promise((resolve, reject) => { const id = ++jobId; jobs.set(id, { resolve, reject }); worker.postMessage({ ...msg, id }, transfer); });

async function process(img) {
  show('busy', false);
  $('busyMsg').textContent = state.mode === 'learn' ? T('Finding and learning the letters…', 'מחפש ולומד את האותיות…') : T('Finding the letters and comparing with the text…', 'מחפש את האותיות ומשווה לנוסח…');
  const iw = img.width, ih = img.height;
  const scale = Math.min(1, INPUT_MAX / Math.max(iw, ih));
  const w = Math.round(iw * scale), h = Math.round(ih * scale);
  const c = $('work'); c.width = w; c.height = h;
  const ctx = c.getContext('2d', { willReadFrequently: true });
  ctx.drawImage(img, 0, 0, w, h);
  // read the photo exactly (some browsers change canvas pixels for privacy – see pixels.js)
  if ((await pixelMode()) === 'bad' && !confirm(`${pixelHelp(T)}\n\n${T('Check anyway?', 'לבדוק בכל זאת?')}`)) { show('home', false); return; }
  const data = await readPixels(ctx, 0, 0, w, h);
  let res;
  try {
    res = await runJob({ rgba: data.buffer, w, h, maxSide: ANALYSIS_MAX, refText: state.refText, modelJson: state.modelJson, sens: state.sens, lang: getLang(), spots: await spotMemory(), styleProtos: await styleProtos() }, [data.buffer]);
  } catch (err) {
    alert(T('Something went wrong while checking:\n', 'משהו השתבש בבדיקה:\n') + err.message);
    show('home', false); return;
  }
  res.rgba = new Uint8ClampedArray(res.rgba);
  // the full-resolution photo, for the big zoom of a marked place
  res.src = { img, scale, w, h };
  // not good enough to check (too blurry, too dark, no klaf, far too many unclear places): say so, save nothing
  if (res.retake) { showRetake(res); return; }
  sortIssues(res.issues || [], (res.quality && res.quality.letterHeightPx) || 40);
  await addRuleNotes(res.issues || []);
  drawReport(res);
  // keep the clean (straightened) photo; the circles are drawn again when it is shown
  const clean = document.createElement('canvas'); clean.width = res.w; clean.height = res.h;
  clean.getContext('2d').putImageData(new ImageData(res.rgba, res.w, res.h), 0, 0);
  const photo = await new Promise((r) => clean.toBlob(r, 'image/jpeg', 0.85));
  const t = state.mode === 'check' ? state.target : null;
  const scan = {
    uid: newUid(), date: Date.now(), mode: state.mode, stats: res.stats || null, issues: res.issues || [],
    quality: res.quality || null, w: res.w, h: res.h, photo,
    customerUid: t ? t.customer.uid : null, itemUid: t ? t.item.uid : null,
    customerName: t ? t.customer.name : null, itemName: t ? t.item.name : null,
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
  const scanId = await db.add('scans', scan);
  scan.id = scanId; state.lastScan = scan;
  state.compare = null;
  if (t && res.ok) {
    // the item was checked today: the next check is due in N months
    const it = await C.recordCheck(t.item.uid, scan.uid, scan.date);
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
  if (res.ok) learned = await addScanLetters(scanId, res.samples, scan.uid, scan.style.chosen);
  // and is sent to the PC (now, or as soon as the PC can be reached)
  await queueScan(scan, photo, learned.sureSamples);
  runSync();
  if (state.mode === 'learn') showLearned(res, learned); else showReport(res, learned);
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
  certPreview();
}
$('certBtn').onclick = openCert;
async function saveResult() {
  const d = await certData();
  if (!d.verdict) { alert(T('Please choose the result first.', 'נא לבחור קודם את התוצאה.')); return false; }
  const scan = state.lastScan;
  scan.result = { verdict: d.verdict, notes: d.notes, date: Date.now(), business: d.business };
  await db.put('scans', scan);
  await queueResult(scan.uid, scan.result);
  runSync();
  $('certMsg').textContent = `${T('Saved', 'נשמר')} ${dateTimeStr(scan.result.date)}`;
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
function drawReport(res, sel = -1) {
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
const shownIdx = () => current.issues.map((is, k) => (inCat(is) ? k : -1)).filter((k) => k >= 0);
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
  fillCatBar(); drawReport(current);
  for (const [k, li] of [...$('issueList').children].entries()) if (current.issues[k]) li.hidden = !inCat(current.issues[k]);
}

function showReport(res, learned) {
  current = res;
  show('report', false);
  const t = state.target;
  $('forLine').innerHTML = '';
  if (t) {
    const it = t.item;
    $('forLine').textContent = `${T('For', 'עבור')}: ${t.customer.name} – ${it.name} · ${dateStr(Date.now())} · ${T('next check about', 'הבדיקה הבאה בערך')} ${dateStr(C.addMonths(Date.now(), it.months || C.DEFAULT_MONTHS))}`;
  }
  stack.length = 0; stack.push('home');
  const q = res.quality || { warnings: [] };
  $('qualityBox').innerHTML = '';
  for (const w of q.warnings) {
    const d = document.createElement('div');
    d.className = `note ${w.kind === 'notext' || w.kind === 'print' ? 'bad' : 'warn'}`;
    d.textContent = `${w.kind === 'print' ? '🖨' : '⚠'} ${w.note}`;
    $('qualityBox').appendChild(d);
  }
  const cmp = state.compare;
  $('cmpBtn').hidden = !cmp;
  if (cmp) $('cmpBtn').textContent = cmp.result.ok
    ? `🔍 ${T('Before / after', 'לפני / אחרי')}: ${cmp.result.changes.length ? T(`${cmp.result.changes.length} letter${cmp.result.changes.length > 1 ? 's' : ''} changed`, `${cmp.result.changes.length} אותיות השתנו`) : T('no clear change', 'אין שינוי ברור')} ${T('since', 'מאז')} ${dateStr(cmp.prev.date)}`
    : `🔍 ${T('Before / after', 'לפני / אחרי')} (${dateStr(cmp.prev.date)})`;
  if (!res.ok) { $('summary').innerHTML = ''; $('issueList').innerHTML = ''; setZoom(1); updatePageBar(); return; }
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
  explainSpots(res); showLevelBox(); fillIssueList(); fillCatBar();
  setZoom(1);
  updatePageBar();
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
  learnFromWords({ kind: 'style', from, to, fromName: heName(from), toName: heName(to), why: scan.style.why, scanUid: scan.uid, key: `style:${scan.uid}` });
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
    for (const it of await db.all(store)) if (it.scanUid === scan.uid && it.style !== id) { it.style = id; await db.put(store, it); }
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
  if (!res.issues.length) list.innerHTML = `<li>${T('No places were marked. The sofer should still check the whole mezuzah.', 'לא סומנו מקומות. הסופר צריך בכל זאת לבדוק את כל המזוזה.')}</li>`;
  res.issues.forEach((is, k) => {
    const li = document.createElement('li');
    li.innerHTML = `<span class="num">${k + 1}</span><span class="body"><span class="why"></span><span class="full"></span><span class="saved-note" hidden></span></span>
      <div class="answer"></div>`;
    li.querySelector('.why').textContent = is.why || '';
    li.querySelector('.full').textContent = is.note;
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
      rn.textContent = `${r.verdict === 'kosher' ? '✓' : '📏'} ${T('Your rule', 'כלל שלך')}${r.verdict === 'kosher' ? T(' (kosher)', ' (כשר)') : ''}: ${r.rule}${r.lookAt ? ` – ${r.lookAt}` : ''}`;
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
    li.hidden = !inCat(is);
    list.appendChild(li);
  });
}
/** Hebrew dictation into the explanation box (where the browser has speech recognition). */
let rec = null;
const SILENCE_MS = 4000; // the microphone stops only after this much silence (or when 🎤 is pressed again)
let recStop = null;
function listen(inp, btn, done) {
  if (rec) { recStop(); return; }
  let stopped = false, timer = 0, lastHeard = Date.now(), before = inp.value ? inp.value + ' ' : '';
  const finish = () => { btn.classList.remove('rec'); rec = null; recStop = null; clearTimeout(timer); done(); };
  const heard = () => { lastHeard = Date.now(); clearTimeout(timer); timer = setTimeout(() => recStop(), SILENCE_MS); };
  recStop = () => { stopped = true; clearTimeout(timer); try { rec.stop(); } catch { finish(); } };
  const start = () => {
    const r = new Speech(); r.lang = 'he-IL'; r.interimResults = true; r.continuous = true;
    r.onresult = (e) => { inp.value = before + [...e.results].map((x) => x[0].transcript).join(' '); heard(); };
    r.onspeechstart = heard; r.onsoundstart = heard;
    r.onerror = (e) => {
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') { stopped = true; alert(T('The microphone is not allowed. You can also use the microphone of the keyboard.', 'אין הרשאה למיקרופון. אפשר גם להשתמש במיקרופון של המקלדת.')); }
    };
    // the browser sometimes stops by itself in the middle: go on listening until 4 seconds of silence
    r.onend = () => {
      if (!stopped && Date.now() - lastHeard < SILENCE_MS) { before = inp.value ? inp.value + ' ' : ''; try { start(); return; } catch { /* could not go on */ } }
      finish();
    };
    rec = r; r.start();
  };
  btn.classList.add('rec');
  try { start(); heard(); } catch { finish(); }
}
/** The sofer's answer on one place: kept with the check, in the spot memory (with the picture of the place), and as a training letter. */
async function saveAnswer(is, k, verdict, li, why) {
  const inp = li.querySelector('.answer input');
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
  if (is.answer.why && scan) learnFromWords({ kind: 'spot', letter: label || null, verdict, why: is.answer.why, issueKind: is.kind, note: is.why || is.note || '', image: spotImage(current, is) || (sv ? viewPng(sv.zoom) : null), scanUid: scan.uid, place: k });
  // kosher = the letter is a good example of itself: it goes into the letter library (training the letter AI)
  if (verdict === 'kosher' && scan && is.li !== undefined && current.boxes && current.boxes[is.li]) {
    const b = current.boxes[is.li].b;
    const item = (await db.all('review')).find((r) => r.scanUid === scan.uid && r.box && r.box.join() === b.join());
    if (item && (item.guess || label)) { const smp = await resolveReview(item, item.guess || label); if (smp) await queueSamples([{ ...smp, scanUid: scan.uid }]); }
  }
  drawReport(current, k);
  const okm = li.querySelector('.ok-msg'); okm.textContent = T('Saved ✓', 'נשמר ✓');
  await refreshLevel();
}

function setZoom(z) {
  zoom = Math.max(1, Math.min(8, z));
  $('reportCanvas').style.width = `${zoom * 100}%`;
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
$('zoomIn').onclick = () => setZoom(zoom * 1.5);
$('zoomOut').onclick = () => setZoom(zoom / 1.5);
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
function focusIssue(k) {
  const is = current.issues[k];
  drawReport(current, k);
  for (const [i, li] of [...$('issueList').children].entries()) li.classList.toggle('sel', i === k);
  setZoom(Math.max(zoom, 3));
  centerOn(is.x / current.w, is.y / current.h);
  $('canvasWrap').scrollIntoView({ behavior: 'smooth', block: 'center' });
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
function openSpot(k) {
  if (!current || !current.issues[k]) return;
  spot.k = k; spot.dx = spot.dy = 0;
  $('spotBox').hidden = false; document.body.classList.add('no-scroll');
  drawSpot();
}
function closeSpot() { $('spotBox').hidden = true; document.body.classList.remove('no-scroll'); }
function drawSpot() {
  const res = current, is = res.issues[spot.k];
  const n = res.issues.length, ids = shownIdx(), at = ids.indexOf(spot.k);
  const cat = catFilter && [...CATS, ['other', [], 'other', 'אחר']].find((c) => c[0] === catFilter);
  $('spotTitle').textContent = cat && at >= 0
    ? `${T('Place', 'מקום')} ${spot.k + 1} · ${at + 1} ${T('of', 'מתוך')} ${ids.length} ${T(cat[2], cat[3])}`
    : `${T('Place', 'מקום')} ${spot.k + 1} ${T('of', 'מתוך')} ${n}`;
  $('spotWhy').textContent = (is.why || is.note || '') + (is.aiWhy ? `\n🤖 ${is.aiWhy}` : '');
  if (spotQFor !== is) { spotQFor = is; $('spotQ').value = ''; $('spotQA').hidden = true; }
  $('spotWhy').classList.toggle('ok', !!is.okLike && (!is.answer || is.answer.verdict === 'kosher'));
  const okNote = is.okLike ? [...(is.rules || []).filter((r) => r.verdict === 'kosher').map((r) => r.rule), ...((is.prevKind ?? is.taughtKind) === 'good' && (is.prevNote ?? is.taughtNote) ? [is.prevNote ?? is.taughtNote] : [])] : [];
  $('spotOk').hidden = !okNote.length;
  $('spotOk').textContent = okNote.length ? `✓ ${T('You said a place like this is kosher', 'אמרת שמקום כזה כשר')}: ${okNote.join(' · ')}` : '';
  $('spotMarks').textContent = spot.marks ? T('🙈 Hide the mark', '🙈 הסתר את הסימון') : T('👁 Show the mark', '👁 הצג את הסימון');
  $('spotMarks').setAttribute('aria-pressed', spot.marks ? 'false' : 'true');
  $('spotPrev').disabled = at <= 0; $('spotNext').disabled = at < 0 || at >= ids.length - 1;
  const cv = $('spotCanvas');
  const css = cv.clientWidth || 360;
  const S = Math.min(2048, Math.round(css * (window.devicePixelRatio || 1)));
  if (cv.width !== S) { cv.width = S; cv.height = S; }
  const ctx = cv.getContext('2d');
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.fillStyle = '#ddd'; ctx.fillRect(0, 0, S, S);
  const px = (is.px ?? is.x) + (spot.dx || 0), py = (is.py ?? is.y) + (spot.dy || 0);
  const lh = res.letterH || (res.quality && res.quality.letterHeightPx) || 40;
  const side = Math.max(4 * lh, SPOT_LETTERS * lh * spot.size); // report pixels shown across the box
  const k = S / side; // canvas pixels per report pixel
  const toC = (x, y) => [(x - px) * k + S / 2, (y - py) * k + S / 2];
  paintAround(ctx, S, res, px, py, side);
  $('spotScale').textContent = T(`≈ ${Math.round(3 * spot.size * 10) / 10} cm of the klaf`, `≈ ${Math.round(3 * spot.size * 10) / 10} ס״מ מהקלף`);
  if (spot.marks) paintSpotMarks(ctx, res.issues, spot.k, toC, k, S);
  spot.k2 = k / S * cv.clientWidth; // screen pixels per report pixel (for dragging)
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
$('spotCanvas').addEventListener('pointerup', endSpotDrag); $('spotCanvas').addEventListener('pointercancel', endSpotDrag);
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
  drawReport(current, k);
  for (const [i, li] of [...$('issueList').children].entries()) li.classList.toggle('sel', i === k);
  openSpot(k);
});
$('spotClose').onclick = closeSpot;
/** Close the big zoom and go back to this place's line in the list of places. */
$('spotToLine').onclick = () => {
  const k = spot.k;
  closeSpot();
  const li = $('issueList').children[k];
  if (!li) return;
  if (li.hidden) { catFilter = null; applyCat(); }
  for (const [i, x] of [...$('issueList').children].entries()) x.classList.toggle('sel', i === k);
  li.scrollIntoView({ behavior: 'smooth', block: 'center' });
  li.classList.add('flash'); setTimeout(() => li.classList.remove('flash'), 1600);
};
$('spotClose2').onclick = closeSpot;
$('spotBox').addEventListener('click', (e) => { if (e.target === $('spotBox')) closeSpot(); });
$('spotMarks').onclick = () => { spot.marks = !spot.marks; drawSpot(); };
/** The next / previous place of the kind shown now. */
function stepSpot(dir) {
  const ids = shownIdx(), at = ids.indexOf(spot.k), j = at + dir;
  if (at < 0 || j < 0 || j >= ids.length) return;
  spot.k = ids[j]; spot.dx = spot.dy = 0;
  drawReport(current, spot.k);
  for (const [i, li] of [...$('issueList').children].entries()) li.classList.toggle('sel', i === spot.k);
  drawSpot();
}
$('spotPrev').onclick = () => stepSpot(-1);
$('spotNext').onclick = () => stepSpot(1);
$('spotIn').onclick = () => { spot.size = Math.max(0.34, spot.size / 1.5); drawSpot(); };
$('spotOut').onclick = () => { spot.size = Math.min(3, spot.size * 1.5); drawSpot(); };
document.addEventListener('keydown', (e) => {
  if ($('spotBox').hidden) return;
  if (e.key === 'Escape') closeSpot();
  else if (e.key === 'ArrowLeft') $('spotNext').click(); // Hebrew: the next one is to the left
  else if (e.key === 'ArrowRight') $('spotPrev').click();
  else if (e.key === ' ' || e.key === 'm') { e.preventDefault(); $('spotMarks').click(); }
});
window.addEventListener('resize', () => { if (!$('spotBox').hidden) drawSpot(); });

function showRetake(res) {
  show('retake', false);
  updatePageBar();
  stack.length = 0; stack.push('home');
  const w = (res.quality && res.quality.warnings && res.quality.warnings[0]) || {};
  $('retakeMsg').textContent = `📷 ${w.note || T('Please take the photo again.', 'נא לצלם שוב.')}`;
  const cv = $('retakeCanvas'); cv.width = res.w; cv.height = res.h;
  cv.getContext('2d').putImageData(new ImageData(res.rgba, res.w, res.h), 0, 0);
}
$('retakeGo').onclick = () => startCapture(state.mode, true);

function showLearned(res, learned) {
  show('learned', false);
  updatePageBar();
  stack.length = 0; stack.push('home');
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
    const g = document.createElement('span'); g.className = 'guess'; g.textContent = it.guess || '?'; cell.appendChild(g);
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
  const sample = await resolveReview(it, label);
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
    sel.onchange = () => { m.kind = sel.value; saveReviewMarks(); drawZoom(); };
    inp.oninput = () => { m.note = inp.value.trim(); saveReviewMarks(); };
    del.onclick = () => { it.marks.splice(k, 1); saveReviewMarks(); drawZoom(); };
    box.appendChild(row);
  });
}
const zoomPos = (e) => { const r = $('zoomCanvas').getBoundingClientRect(); return { u: (e.clientX - r.left) / r.width, v: (e.clientY - r.top) / r.height }; };
const clampR = (r) => Math.min(0.25, Math.max(0.04, r));
$('zoomCanvas').addEventListener('pointerdown', (e) => {
  e.preventDefault(); $('zoomCanvas').setPointerCapture(e.pointerId);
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
  reviewSel.it.marks.push(m); saveReviewMarks(); drawZoom();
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
    if (rr.length) is.rules = rr.map((r) => ({ id: r.id, rule: r.rule, lookAt: r.lookAt, verdict: r.verdict }));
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
  $('aiLine').innerHTML = `🤖 ${T('Local AI (Qwen)', 'בינה מקומית (Qwen)')}: ${aiStateHtml(st)} · ${T(`${n} rules learned`, `${n} כללים נלמדו`)}${wait ? ` · ${T(`${wait} explanations waiting`, `${wait} הסברים ממתינים`)}` : ''}${nc ? ` · <button class="link" data-go="library">⚠ ${T(`${nc} rules disagree`, `${nc} סתירות בין כללים`)}</button>` : ''}`;
}
async function showAiReport() {
  const el = $('aiReportLine'); if (!el) return;
  const st = await aiStatus();
  const n = ((current && current.issues) || []).filter((is) => is.rules && is.rules.length).length;
  el.innerHTML = `🤖 ${T('Local AI', 'בינה מקומית')}: ${aiStateHtml(st)}${n ? ` · ${T(`${n} places match your rules (📏)`, `${n} מקומות מתאימים לכללים שלך (📏)`)}` : ''}${st.state === 'ok' ? '' : ` · ${T('your explanations are kept and learned when it is connected', 'ההסברים שלך נשמרים וייּלמדו כשהיא תתחבר')}`}`;
}
async function showAiSection() {
  const st = await aiStatus(true);
  const wait = await pendingCount();
  const why = st.state === 'ok' ? T(`Qwen (${st.model}) is running on ${st.route === 'pc' ? 'the PC (through the PC program)' : 'this computer'}. When you explain an answer, Qwen turns your words into a short rule, and later checks write the rule next to similar places.`, `Qwen (${st.model}) פועל ${st.route === 'pc' ? 'במחשב (דרך תוכנת המחשב)' : 'במחשב הזה'}. כשאתה מסביר תשובה, Qwen הופך את המילים שלך לכלל קצר, ובבדיקות הבאות הכלל נכתב ליד מקומות דומים.`)
    : st.state === 'nomodel' ? T(`Ollama is running but the model ${st.model} is not downloaded. Press "Install the AI".`, `Ollama פועל אבל המודל ${st.model} לא הורד. לחץ "התקן בינה מלאכותית".`)
      : st.why === 'origin' ? T('Ollama is running but does not allow this site yet. Press "Install the AI" and open the file once (it sets OLLAMA_ORIGINS).', 'Ollama פועל אבל עוד לא מרשה לאתר הזה להתחבר. לחץ "התקן בינה מלאכותית" ופתח את הקובץ פעם אחת (הוא מגדיר את OLLAMA_ORIGINS).')
        : T('Not connected: the app works as before. Your explanations are kept and turned into rules when Qwen is connected.', 'לא מחובר: האפליקציה עובדת כרגיל. ההסברים שלך נשמרים ויהפכו לכללים כש־Qwen יתחבר.');
  $('aiInfo').innerHTML = `${aiStateHtml(st)} ${escapeHtml(why)}${wait ? `<br>${T(`${wait} explanations are waiting for Qwen.`, `${wait} הסברים ממתינים ל־Qwen.`)}` : ''}`;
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
    d.querySelector('button').onclick = async () => { if (confirm(T('Delete this rule?', 'למחוק את הכלל?'))) { await deleteRule(r.id); showAiSection(); showAiLine(); } };
    box.appendChild(d);
  }
}
$('aiCheck').onclick = async () => { await showAiSection(); showAiLine(); workQueue(ruleMade).then(() => { showAiSection(); showAiLine(); }); };
$('aiInstall').onclick = () => {
  const win = /windows/i.test(navigator.userAgent);
  const file = win ? 'install-ai-windows.bat' : 'install-ai-ubuntu.sh';
  const a = document.createElement('a'); a.href = `install/${file}`; a.download = file; document.body.appendChild(a); a.click(); a.remove();
  const help = $('aiInstallHelp'); help.hidden = false;
  help.innerHTML = win
    ? T(`<b>1.</b> Open the file <b>${file}</b> from your downloads (double-click). If Windows asks, press "More info" → "Run anyway".<br><b>2.</b> Wait until it says "All done" (Qwen is about 3.4 GB).<br><b>3.</b> Come back here and press "Check connection again" – it shows <b>connected</b>.`,
      `<b>1.</b> פתח את הקובץ <b>${file}</b> מההורדות (לחיצה כפולה). אם Windows שואל, לחץ "מידע נוסף" ← "הפעל בכל זאת".<br><b>2.</b> חכה עד שכתוב "הכול מוכן" (Qwen שוקל בערך 3.4GB).<br><b>3.</b> חזור לכאן ולחץ "בדוק חיבור שוב" – יופיע <b>מחובר</b>.`)
    : T(`<b>1.</b> Open the Terminal (Ctrl+Alt+T), paste this and press Enter:<br><code dir="ltr">bash ~/Downloads/${file}</code><br>(it asks for your computer password once)<br><b>2.</b> Wait until it says "All done" (Qwen is about 3.4 GB).<br><b>3.</b> Come back here and press "Check connection again" – it shows <b>connected</b>.`,
      `<b>1.</b> פתח את הטרמינל (Ctrl+Alt+T), הדבק את זה ולחץ Enter:<br><code dir="ltr">bash ~/Downloads/${file}</code><br>(הוא שואל פעם אחת את הסיסמה של המחשב)<br><b>2.</b> חכה עד שכתוב "הכול מוכן" (Qwen שוקל בערך 3.4GB).<br><b>3.</b> חזור לכאן ולחץ "בדוק חיבור שוב" – יופיע <b>מחובר</b>.`);
};

async function openLibrary() {
  const counts = await db.labelCounts();
  $('libCounts').innerHTML = LETTERS.map((L) => `<div class="${(counts[L] || 0) < 20 ? 'low' : ''}"><b>${L}</b>${counts[L] || 0}</div>`).join('');
  // the four ktav styles are kept apart in the library
  const bySt = {}; let none = 0;
  for (const x of await db.all('samples')) { if (x.style) bySt[x.style] = (bySt[x.style] || 0) + 1; else none++; }
  $('libStyles').textContent = `${T('Letters by ktav', 'אותיות לפי כתב')}: ${STYLES.map((x) => `${T(x.en, x.he)} ${bySt[x.id] || 0}`).join(' · ')}${none ? ` · ${T('no style', 'ללא כתב')} ${none}` : ''}`;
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
$('removeModel').onclick = async () => { if (!confirm(T('Remove the AI model from this phone?', 'להסיר את מודל הבינה מהטלפון?'))) return; state.modelJson = null; await db.set('model', null); openLibrary(); };
$('clearLib').onclick = async () => { if (!confirm(T('Delete ALL letters in the library? This cannot be undone.', 'למחוק את כל האותיות בספרייה? אי אפשר לבטל.'))) return; await db.clear('samples'); openLibrary(); };
$('clearReview').onclick = async () => { if (!confirm(T('Delete all letters waiting for review?', 'למחוק את כל האותיות שממתינות לבדיקה?'))) return; await db.clear('review'); openLibrary(); };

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
  show('home', false); stack.length = 0;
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
}
const isRed = (is) => !is.answer && !is.okLike;
async function explainSpots(res) {
  const job = ++explainJob;
  if (!res || !res.issues || !(await aiOk())) return;
  const todo = res.issues.filter((is) => isRed(is) && !is.aiWhy);
  if (!todo.length) return;
  const rules = await getRules();
  const scan = state.lastScan;
  let n = 0;
  for (const is of todo) {
    if (job !== explainJob || current !== res) return; // another check was opened
    if (!isRed(is) || is.aiWhy) continue;
    if (current === res) $('aiReportLine').textContent = `🤖 ${T(`Qwen is explaining the red places: ${n + 1} of ${todo.length} (slow – you can keep working)`, `Qwen מסביר את המקומות האדומים: ${n + 1} מתוך ${todo.length} (לאט – אפשר להמשיך לעבוד)`)}`;
    try {
      const r = await explainSpot({ image: spotImage(res, is), letter: is.label || '', note: is.why || is.note, kindHe: kindHe(is.kind), rules: rulesFor(rules, is), base: Math.round(BASE_SEV[is.kind] ?? 2) });
      is.aiWhy = r.why; is.aiLevel = r.level;
    } catch { if (!(await aiOk())) break; }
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
  drawReport(current); fillIssueList(); applyCat();
}
$('sortSel').onchange = async () => { sortMode = $('sortSel').value; await db.set('sortMode', sortMode); applySort(); };

// ---------- 8: ask Qwen about a place, in your own words ----------
let spotQFor = null;
$('spotQ').placeholder = T('e.g. Is this letter touching?', 'למשל: האם האות הזאת נוגעת?');
$('spotQMic').hidden = !Speech;
$('spotQMic').onclick = () => listen($('spotQ'), $('spotQMic'), () => {});
$('spotQ').addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); $('spotQGo').click(); } e.stopPropagation(); });
$('spotQGo').onclick = async () => {
  const question = $('spotQ').value.trim(); if (!question || !current) return;
  const is = current.issues[spot.k], out = $('spotQA');
  out.hidden = false; out.textContent = thinking();
  if (!(await aiOk())) { out.textContent = T('Qwen is not connected (Library & AI → Local AI).', 'Qwen לא מחובר (ספרייה ובינה ← בינה מקומית).'); return; }
  try {
    const all = await getRules();
    const near = rulesFor(all, is);
    const rules = [...near, ...all.filter((r) => !near.includes(r) && r.verdict !== 'style')].slice(0, 12);
    const a = await askSpot({ image: spotImage(current, is), question, letter: is.label || '', note: is.why || is.note, rules });
    if (current.issues[spot.k] === is) out.textContent = `🤖 ${a}`;
  } catch (e) { out.textContent = qwenErr(e); }
};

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
    });
    $('sumText').value = text; $('sumBox').hidden = false; $('sumMsg').textContent = T('You can change the text before sending.', 'אפשר לשנות את הטקסט לפני השליחה.');
    scan.aiSummary = text; await db.put('scans', scan);
  } catch (e) { $('sumMsg').textContent = qwenErr(e); }
  finally { $('sumGo').disabled = false; }
};
$('sumCopy').onclick = () => copyText($('sumText').value, $('sumMsg'));
$('sumWa').onclick = async () => {
  const scan = state.lastScan, c = scan && scan.customerUid ? await C.getCustomer(scan.customerUid) : null;
  const text = $('sumText').value;
  if (c && c.phone) window.open(waLink(c.phone, text), '_blank');
  else window.open(`https://wa.me/?text=${encodeURIComponent(text)}`, '_blank');
};
$('sumPrint').onclick = () => {
  const w = window.open('', '_blank'); if (!w) return;
  w.document.write(`<!doctype html><html dir="rtl" lang="he"><meta charset="utf-8"><title>${T('Mezuzah check', 'בדיקת מזוזה')}</title><body style="font:18px/1.6 system-ui,sans-serif;max-width:640px;margin:40px auto;white-space:pre-wrap">${escapeHtml($('sumText').value)}</body></html>`);
  w.document.close(); w.focus(); w.print();
};
$('sumToCert').onclick = () => { const n = $('certNotes'); n.value = (n.value ? n.value + '\n' : '') + $('sumText').value; certPreview(); $('sumMsg').textContent = T('Added to the notes ✓', 'נוסף להערות ✓'); };

// ---------- 9: Qwen goes through the unsure letters first ----------
let guessJob = 0;
function showAiGuess(cell, it) {
  const el = cell.querySelector('.ai-guess'); if (!el) return;
  el.textContent = it.aiGuess ? `🤖${it.aiGuess === 'none' ? '✗' : it.aiGuess}` : '';
}
function showAiGuessPanel(it) {
  const row = $('reviewAiRow'), ok = $('reviewAiOk');
  if (!it.aiGuess) { row.hidden = ok.hidden = true; return; }
  row.hidden = ok.hidden = false;
  if (it.aiGuess === 'none') { row.textContent = T('🤖 Qwen thinks: not a letter', '🤖 Qwen חושב: זו לא אות'); ok.textContent = T('✓ OK – not a letter', '✓ אישור – לא אות'); ok.onclick = () => decide(null); }
  else {
    const agree = it.guess === it.aiGuess;
    row.textContent = `🤖 ${T('Qwen thinks', 'Qwen חושב')}: ${it.aiGuess}${agree ? T(' – like the app', ' – כמו האפליקציה') : it.guess ? T(` (the app thought ${it.guess})`, ` (האפליקציה חשבה ${it.guess})`) : ''}`;
    ok.textContent = T(`✓ OK, it is ${it.aiGuess}`, `✓ אישור, זו ${it.aiGuess}`); ok.onclick = () => decide(it.aiGuess);
    if (agree) $('reviewYes').hidden = true; // one button is enough
  }
}
async function guessReview() {
  const job = ++guessJob;
  const todo = reviewItems.filter((it) => !it.aiGuess);
  if (!todo.length || !(await aiOk())) { $('reviewAi').textContent = ''; return; }
  let n = 0;
  for (const it of todo) {
    if (job !== guessJob || $('review').hidden) break;
    if (!reviewItems.includes(it)) continue;
    $('reviewAi').textContent = `🤖 ${T(`Qwen is going through the letters: ${n + 1} of ${todo.length}. Tap OK or fix.`, `Qwen עובר על האותיות: ${n + 1} מתוך ${todo.length}. לחץ אישור או תקן.`)}`;
    try { it.aiGuess = await guessLetter({ image: viewPng(it.zoom || it.view) }); } catch { if (!(await aiOk())) break; continue; }
    n++;
    if (reviewItems.includes(it)) { await db.put('review', it); for (const c of $('reviewGrid').children) if (c._it === it) showAiGuess(c, it); if (reviewSel && reviewSel.it === it) showAiGuessPanel(it); }
  }
  if (job === guessJob) $('reviewAi').textContent = n ? T('🤖 Qwen suggested a letter for each one (🤖 next to the letter).', '🤖 Qwen הציע אות לכל אחת (🤖 ליד האות).') : '';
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
    d.querySelector('button').onclick = async () => { await deleteRule(r.id); d.remove(); showAiLine(); };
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
    try { const a = await helpAnswer(question); out.hidden = false; out.textContent = a; st.textContent = ''; }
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

// for automatic testing only (open index.html?dev)
if (location.search.includes('dev')) window.__checkImage = (img, mode = 'check') => { state.mode = mode; if (mode !== 'check') state.target = null; return process(img); };

init();
