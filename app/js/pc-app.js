// PC screen: all checks sent from the phone, the learning library, and AI training.
import { LETTERS } from './reference.js';
import { paintIssues } from './report.js';
import { nextDue, dueState, calendarFile } from './customers.js';
import { VERDICTS, certificateHTML, CERT_CSS, printCertificate } from './certificate.js';
import { T, dateStr, dateTimeStr, translatePage, watchFinals } from './i18n.js';
import './panzoom.js';
import { HE_PC } from './lang-he.js';
import { styleName, STYLES } from './styles.js';
import { LEVELS } from './level.js';
translatePage(HE_PC);
watchFinals();
{ const st = document.createElement('style'); st.textContent = CERT_CSS; document.head.appendChild(st); }

const $ = (id) => document.getElementById(id);
let code = '';
try { code = localStorage.getItem('pairCode') || ''; } catch { /* private mode */ }

// The ‹ button: exactly one page back – to the page of the app this page was opened from (or the app, when opened by itself).
$('backBtn').addEventListener('click', (e) => {
  let fromApp = false;
  try { fromApp = !!document.referrer && new URL(document.referrer).origin === location.origin; } catch { /* no referrer */ }
  if (fromApp && history.length > 1) { e.preventDefault(); history.back(); }
});

async function api(path, opts = {}) {
  const res = await fetch(path, { ...opts, headers: { 'x-pair-code': code, ...(opts.headers || {}) } });
  if (res.status === 401) throw Object.assign(new Error('wrong code'), { auth: true });
  if (!res.ok) throw new Error(`error ${res.status}`);
  return res;
}

/** On this computer the code is filled in by itself (the PC program gives it only to its own pages). */
async function pairHere() {
  try {
    const r = await fetch('/desktop/pair', { cache: 'no-store' });
    if (!r.ok) return false;
    const c = String((await r.json()).code || '');
    if (!c || c === code) return false;
    code = c; try { localStorage.setItem('pairCode', code); } catch { /* ignore */ }
    return true;
  } catch { return false; }
}
async function start() {
  try { await api('/api/ping'); } catch {
    if (await pairHere()) { start(); return; }
    $('pair').hidden = false; $('ui').hidden = true; return;
  }
  $('pair').hidden = true; $('ui').hidden = false;
  loadChecks();
  setInterval(loadChecks, 15000); // new checks from the phone appear by themselves
}
$('codeBtn').onclick = async () => {
  code = $('code').value.trim().toUpperCase();
  try { await api('/api/ping'); try { localStorage.setItem('pairCode', code); } catch { /* ignore */ } start(); }
  catch { $('codeMsg').textContent = T('That code is not right.', 'הקוד לא נכון.'); }
};

// ---------- tabs ----------
function tab(name) {
  for (const [t, sec] of [['tabChecks', 'checks'], ['tabCust', 'cust'], ['tabLib', 'lib']]) { $(t).classList.toggle('on', sec === name); $(sec).hidden = sec !== name; }
  document.body.dataset.tab = name; // the checks page is one screen high (pc.html), the other pages scroll
  if (name === 'checks' && cur) { setZoom(zoom); if (selK >= 0 && zoom > 1) centerOn(cur.meta.issues[selK]); }
  if (name === 'lib') loadLib();
  if (name === 'cust') loadCustomers();
}
$('tabChecks').onclick = () => tab('checks');
$('tabCust').onclick = () => tab('cust');
$('tabLib').onclick = () => tab('lib');

// ---------- customers ----------
async function loadCustomers() {
  const r = await (await api('/api/records')).json();
  const cs = new Map(r.customers.filter((c) => !c.deleted).map((c) => [c.uid, c]));
  const items = r.items.filter((i) => !i.deleted && cs.has(i.customerUid));
  const due = items.map((item) => ({ item, customer: cs.get(item.customerUid), due: nextDue(item), state: dueState(item) }))
    .filter((d) => d.state === 'overdue' || d.state === 'soon').sort((a, b) => a.due - b.due);
  const box = $('pcDue');
  box.innerHTML = due.length ? `<h2>${T('Due for a check (next 30 days)', 'הגיע זמן בדיקה (30 הימים הקרובים)')}</h2><table class="cust-table"><tbody id="pcDueBody"></tbody></table><div class="row" style="max-width:420px"><button id="pcCal">📅 ${T('Download calendar reminders', 'הורד תזכורות ליומן')}</button></div>` : `<p class="small">${T('Nothing is due in the next 30 days.', 'אין בדיקות ב־30 הימים הקרובים.')}</p>`;
  for (const d of due) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td></td><td></td><td></td>';
    tr.children[0].textContent = d.customer.name; tr.children[1].textContent = d.customer.phone || '';
    tr.children[2].textContent = d.item.name;
    tr.children[3].textContent = `${d.state === 'overdue' ? T('overdue since', 'באיחור מאז') : T('due', 'מועד')} ${dateStr(d.due)}`;
    tr.children[3].className = `due-${d.state}`;
    $('pcDueBody').appendChild(tr);
  }
  if (due.length) $('pcCal').onclick = () => {
    const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([calendarFile(due)], { type: 'text/calendar' })); a.download = 'mezuzah-checks-due.ics'; a.click();
  };
  const q = $('pcCustFilter').value.trim().toLowerCase();
  const body = $('pcCustBody'); body.innerHTML = '';
  const sorted = [...cs.values()].sort((a, b) => a.name.localeCompare(b.name, 'he'));
  for (const c of sorted) {
    if (q && !c.name.toLowerCase().includes(q) && !(c.phone || '').includes(q)) continue;
    const its = items.filter((i) => i.customerUid === c.uid);
    for (const [k, it] of (its.length ? its : [null]).entries()) {
      const tr = document.createElement('tr');
      tr.innerHTML = '<td></td><td></td><td></td><td></td><td></td>';
      if (k === 0) { tr.children[0].textContent = c.name; tr.children[1].textContent = c.phone || ''; }
      if (it) {
        tr.children[2].textContent = it.name;
        tr.children[3].textContent = it.lastCheck ? dateStr(it.lastCheck) : '—';
        const nd = nextDue(it);
        tr.children[4].textContent = nd ? dateStr(nd) : '—';
        tr.children[4].className = `due-${dueState(it)}`;
      }
      body.appendChild(tr);
    }
  }
}
$('pcCustFilter').oninput = loadCustomers;

// ---------- checks ----------
// The list of checks, the klaf picture always in view (the whole klaf at 100%), a numbered button for every place under it
// (coloured by the sofer's answer), and the list of places beside it. A click on a place, its button or its mark on the picture
// brings the picture to it. This screen only shows – the answers are given in the app.
let selected = null, shown = '';
let zoom = 1, cur = null, selK = -1; // cur: { meta, bmp } of the open check; selK: the chosen place
const verdictOf = (is) => (is.answer && is.answer.verdict) || '';
const VCLS = { kosher: 'k', pasul: 'p', mehudar: 'm' }, VSIGN = { kosher: '✓', pasul: '✗', mehudar: '★' };
const RESULT_CLS = { kosher: 'k', 'kosher-repaired': 'k', 'needs-repair': 'w', pasul: 'p' };

async function loadChecks() {
  const list = await (await api('/api/scans')).json();
  const key = list.map((s) => `${s.uid}:${s.verdict || ''}`).join();
  if (key === shown) return;
  shown = key;
  $('scanCount').textContent = T(`${list.length} checks`, `${list.length} בדיקות`);
  $('viewerEmpty').hidden = !!list.length && !!cur;
  if (!list.length) $('viewerEmpty').textContent = T('No checks yet. A check made in the app appears here by itself.', 'עדיין אין בדיקות. בדיקה שנעשית באפליקציה מופיעה כאן לבד.');
  const ul = $('scanList'); ul.innerHTML = '';
  for (const s of list) {
    const li = document.createElement('li'); li.dataset.uid = s.uid;
    const st = s.stats;
    li.innerHTML = '<span class="rc-txt"><b></b><span class="small"></span></span><span class="rc-st"></span>';
    li.querySelector('b').textContent = `${s.printed ? '🖨 ' : ''}${s.customerName ? `${s.customerName} · ${s.itemName}` : T('Check without a customer', 'בדיקה בלי לקוח')}`;
    li.querySelector('.small').textContent = `${s.mode === 'learn' ? `${T('learn', 'למידה')} · ` : ''}${T(`${s.nIssues} places`, `${s.nIssues} מקומות`)} · ${dateTimeStr(s.date)}${st ? ` · ${T(`${st.matched}/${st.expected} letters`, `${st.matched}/${st.expected} אותיות`)}` : ''}`;
    li.title = li.querySelector('b').textContent;
    const vv = s.verdict && VERDICTS.find((x) => x.id === s.verdict);
    if (vv) { const c = li.querySelector('.rc-st'); c.textContent = T(vv.en, vv.he); c.classList.add(RESULT_CLS[vv.id] || 'w'); }
    li.classList.toggle('sel', s.uid === selected);
    li.onclick = () => openCheck(s.uid);
    ul.appendChild(li);
  }
  if (!selected && list.length) openCheck(list[0].uid);
}

function draw() {
  const cv = $('cv'), { bmp, meta } = cur; cv.width = bmp.width; cv.height = bmp.height;
  const ctx = cv.getContext('2d'); ctx.drawImage(bmp, 0, 0);
  paintIssues(ctx, bmp.width, meta.issues, selK);
}
/** 100% = the whole klaf fits in its box (width and height); more = zoomed in (the wheel, +, a place). */
function setZoom(z) {
  zoom = Math.max(1, Math.min(8, z));
  const wrap = $('wrap'), cv = $('cv');
  const W = wrap.clientWidth, H = wrap.clientHeight, a = cv.width / cv.height;
  const fit = W && H ? Math.min(W, H * a) : 0;
  cv.style.width = fit ? `${Math.round(fit * zoom)}px` : `${zoom * 100}%`;
  wrap.classList.toggle('zoomed', zoom > 1.001);
  $('zl').textContent = `${Math.round(zoom * 100)}%`;
}
function centerOn(is) {
  const wrap = $('wrap'), cv = $('cv');
  wrap.scrollLeft = (is.x / cur.bmp.width) * cv.clientWidth - wrap.clientWidth / 2;
  wrap.scrollTop = (is.y / cur.bmp.height) * cv.clientHeight - wrap.clientHeight / 2;
}
/** The chosen place: its line, its button, its mark on the picture, and where we are. */
function syncPlaces() {
  const issues = cur.meta.issues || [];
  for (const [i, li] of [...$('il').children].entries()) li.classList.toggle('sel', i === selK && !!issues.length);
  for (const [i, b] of [...$('pills').children].entries()) { b.classList.toggle('on', i === selK); b.setAttribute('aria-selected', i === selK ? 'true' : 'false'); }
  const left = issues.filter((is) => !is.answer && !is.okLike).length;
  $('pp').innerHTML = issues.length ? `<b>${selK >= 0 ? `${selK + 1} / ${issues.length}` : T(`${issues.length} places`, `${issues.length} מקומות`)}</b><span>${left ? T(`${left} without an answer`, `${left} בלי תשובה`) : T('all answered', 'הכול נענה')}</span>` : '';
  $('pv').disabled = selK <= 0; $('nx').disabled = selK >= issues.length - 1;
}
function focusPlace(k) {
  const issues = cur.meta.issues || []; if (!issues[k]) return;
  selK = k; draw(); setZoom(Math.max(zoom, 3)); centerOn(issues[k]); syncPlaces();
  const li = $('il').children[k]; if (li) li.scrollIntoView({ block: 'nearest' });
  const on = $('pills').children[k]; if (on) on.scrollIntoView({ block: 'nearest', inline: 'nearest' });
}
$('zi').onclick = () => { if (cur) setZoom(zoom * 1.5); };
$('zo').onclick = () => { if (cur) setZoom(zoom / 1.5); };
$('za').onclick = () => { if (cur) setZoom(1); };
$('pv').onclick = () => { if (cur) focusPlace(selK - 1); };
$('nx').onclick = () => { if (cur) focusPlace(selK < 0 ? 0 : selK + 1); };
// the wheel zooms around the mouse; a zoomed picture is moved by dragging; a click on a mark chooses its place
$('wrap').addEventListener('wheel', (e) => {
  if (!cur || e.ctrlKey) return;
  e.preventDefault();
  const wrap = $('wrap'), cv = $('cv'), r = cv.getBoundingClientRect(), wr = wrap.getBoundingClientRect();
  const fx = (e.clientX - r.left) / r.width, fy = (e.clientY - r.top) / r.height;
  setZoom(zoom * (e.deltaY < 0 ? 1.25 : 0.8));
  wrap.scrollLeft = fx * cv.clientWidth - (e.clientX - wr.left); wrap.scrollTop = fy * cv.clientHeight - (e.clientY - wr.top);
}, { passive: false });
let pan = null, panMoved = false;
$('wrap').addEventListener('pointerdown', (e) => {
  if (e.pointerType === 'touch' || e.button !== 0) return;
  const w = $('wrap'); pan = { x: e.clientX, y: e.clientY, sl: w.scrollLeft, st: w.scrollTop, id: e.pointerId }; panMoved = false;
});
window.addEventListener('pointermove', (e) => {
  if (!pan || e.pointerId !== pan.id) return;
  const dx = e.clientX - pan.x, dy = e.clientY - pan.y;
  if (!panMoved && Math.hypot(dx, dy) < 5) return;
  panMoved = true; const w = $('wrap'); w.classList.add('dragging'); w.scrollLeft = pan.sl - dx; w.scrollTop = pan.st - dy;
});
window.addEventListener('pointerup', () => { pan = null; $('wrap').classList.remove('dragging'); });
$('cv').addEventListener('click', (e) => {
  if (panMoved || !cur) return; // that was a drag, not a click
  const r = e.currentTarget.getBoundingClientRect(), f = cur.bmp.width / r.width, x = (e.clientX - r.left) * f, y = (e.clientY - r.top) * f;
  let best = -1, bd = Infinity;
  (cur.meta.issues || []).forEach((is, k) => {
    const d = Math.min(Math.hypot(x - is.x, y - is.y) - is.r, Math.hypot(x - (is.px ?? is.x), y - (is.py ?? is.y)), Math.hypot(x - (is.x + is.r * 0.9), y - (is.y - is.r * 0.9)));
    if (d < 22 * f && d < bd) { bd = d; best = k; }
  });
  if (best >= 0) focusPlace(best);
});
// the picture's box changed size (the window, the row of buttons under it): fit the klaf again and keep the chosen place in the middle
new ResizeObserver(() => { if (cur && !$('checks').hidden) { setZoom(zoom); if (selK >= 0 && zoom > 1) centerOn(cur.meta.issues[selK]); } }).observe($('wrap'));
window.addEventListener('keydown', (e) => { // the arrows walk through the places (right = previous in Hebrew)
  if (!cur || $('checks').hidden || /^(INPUT|TEXTAREA|SELECT)$/.test((e.target.tagName || '')) || e.ctrlKey || e.altKey || e.metaKey) return;
  const rtl = document.documentElement.dir === 'rtl';
  if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') { e.preventDefault(); const fwd = (e.key === 'ArrowLeft') === rtl; if (fwd) $('nx').click(); else $('pv').click(); }
});

let opening = 0;
async function openCheck(uid) {
  selected = uid; const my = ++opening;
  for (const li of $('scanList').children) li.classList.toggle('sel', li.dataset.uid === uid);
  const meta = await (await api(`/api/scans/${uid}`)).json();
  const bmp = await createImageBitmap(await (await api(`/api/scans/${uid}/photo`)).blob());
  if (my !== opening) return; // another check was chosen meanwhile
  cur = { meta, bmp }; selK = -1;
  $('viewerEmpty').hidden = true; $('pcv').hidden = false;
  // printed-copy warnings: the PC's (compared with every check on the PC) or else the phone's
  const pw = (meta.printWarningsPC && meta.printWarningsPC.length ? meta.printWarningsPC : meta.printWarnings) || [];
  const notes = [...pw.map((w) => ({ bad: true, text: '🖨 ' + w.note })), ...((meta.quality && meta.quality.warnings) || []).filter((w) => w.kind !== 'print').map((w) => ({ bad: false, text: '⚠ ' + w.note }))];
  $('q').innerHTML = '';
  for (const n of notes) { const d = document.createElement('div'); d.className = `note ${n.bad ? 'bad' : 'warn'}`; d.textContent = n.text; $('q').appendChild(d); }
  draw(); setZoom(1); $('wrap').scrollLeft = $('wrap').scrollTop = 0;
  // the sofer's result and certificate
  const verdict = meta.result && VERDICTS.find((x) => x.id === meta.result.verdict);
  $('res').innerHTML = '';
  { const who = document.createElement('b'); who.textContent = meta.customerName ? `${meta.customerName} · ${meta.itemName}` : dateTimeStr(meta.date); $('res').appendChild(who); }
  if (verdict) {
    const c = document.createElement('span'); c.className = `rc-st ${RESULT_CLS[verdict.id] || 'w'}`; c.textContent = T(verdict.en, verdict.he);
    const t = document.createElement('span'); t.className = 'small'; t.textContent = meta.result.notes || '';
    const b = document.createElement('button'); b.type = 'button'; b.textContent = T('🖨 Print certificate', '🖨 הדפס תעודה'); b.style.marginInlineStart = 'auto';
    b.onclick = () => printCertificate(certificateHTML({
      business: meta.result.business || {}, customerName: meta.customerName, itemName: meta.itemName, date: meta.date,
      verdict: meta.result.verdict, notes: meta.result.notes, number: meta.uid.slice(0, 8).toUpperCase(),
    }));
    $('res').append(c, t, b);
  } else if (meta.mode === 'check') { const t = document.createElement('span'); t.className = 'small'; t.textContent = T('No result saved by the sofer yet.', 'הסופר עוד לא שמר תוצאה.'); $('res').appendChild(t); }
  // ktav style and the suggested level (only a suggestion – the sofer decides)
  const lv = meta.level && LEVELS[meta.level.level];
  $('lvl').innerHTML = '';
  if (meta.style || lv) {
    const d = document.createElement('div'); d.className = `level-box ${meta.level ? meta.level.level : ''}`;
    d.innerHTML = `<div class="small"></div><div class="lv"></div><ul></ul><div class="small">${T('Only a suggestion from the photo. The decision is always the sofer\'s.', 'זו רק הצעה לפי התמונה. ההחלטה תמיד של הסופר.')}</div>`;
    d.querySelector('.small').textContent = `${T('Ktav', 'כתב')}: ${meta.style ? styleName(meta.style) : T('not chosen', 'לא נבחר')}`;
    d.querySelector('.lv').textContent = lv ? `${T('Suggested level', 'הצעת רמה')}: ${lv.icon} ${T(lv.en, lv.he)}` : '';
    for (const r of (meta.level && meta.level.reasons) || []) { const li = document.createElement('li'); li.textContent = r; d.querySelector('ul').appendChild(li); }
    $('lvl').appendChild(d);
  }
  const il = $('il'), pills = $('pills'), issues = meta.issues || [];
  il.innerHTML = ''; pills.innerHTML = ''; pills.hidden = $('pnav').hidden = !issues.length;
  if (!issues.length) il.innerHTML = `<li class="empty">${T('No places were marked. The sofer should still check the whole mezuzah.', 'לא סומנו מקומות. הסופר צריך בכל זאת לבדוק את כל המזוזה.')}</li>`;
  issues.forEach((is, k) => {
    const v = verdictOf(is);
    const li = document.createElement('li');
    if (VCLS[v]) li.classList.add(`ans-${VCLS[v]}`);
    li.innerHTML = `<span class="num">${k + 1}</span><span class="body"><span class="why"></span><span class="full"></span><span class="saved-note" hidden></span></span>`;
    li.querySelector('.why').textContent = is.why || '';
    li.querySelector('.full').textContent = is.note;
    if (is.answer) {
      const vt = { kosher: T('✓ Kosher', '✓ כשר'), pasul: T('✗ Not kosher', '✗ פסול'), mehudar: T('★ Mehudar problem', '★ בעיית הידור') }[v] || '';
      const sn = li.querySelector('.saved-note'); sn.hidden = false; sn.textContent = `${T("Sofer's answer", 'תשובת הסופר')}: ${vt}${is.answer.why ? ` – "${is.answer.why}"` : ''}`;
    }
    li.onclick = () => focusPlace(k);
    il.appendChild(li);
    const b = document.createElement('button'); b.type = 'button';
    b.className = `pill${VCLS[v] ? ` ${VCLS[v]}` : is.okLike ? ' okl' : ''}`;
    b.textContent = `${k + 1}${VSIGN[v] || ''}`;
    b.setAttribute('role', 'tab'); b.setAttribute('aria-label', `${T('Place', 'מקום')} ${k + 1}`);
    b.onclick = () => focusPlace(k);
    pills.appendChild(b);
  });
  $('pside').scrollTop = 0;
  syncPlaces();
  setZoom(1); // again, now that the buttons under the picture are in place
}

// ---------- library & AI ----------
let poll = null;
async function loadLib() {
  loadUsers();
  const st = await (await api('/api/library/stats')).json();
  $('libInfo').textContent = T(`${st.total} sure letters from real mezuzot. The AI trains by itself after ${st.autoMin} letters, and again every ${st.autoEvery} new letters (${st.sinceTrain} new since the last training).`, `${st.total} אותיות בטוחות ממזוזות אמיתיות. הבינה מתאמנת לבד אחרי ${st.autoMin} אותיות, ושוב כל ${st.autoEvery} אותיות חדשות (${st.sinceTrain} חדשות מאז האימון האחרון).`)
    + T(` Marked places (good / problem) on ${st.spots || 0} letters – shared with every phone.`, ` מקומות מסומנים (תקין / בעיה) על ${st.spots || 0} אותיות – משותפים לכל הטלפונים.`);
  if (st.byStyle) $('libInfo').textContent += ` · ${STYLES.map((x) => `${T(x.en, x.he)}: ${st.byStyle[x.id] || 0}`).join(' · ')}${st.noStyle ? ` · ${T('no style', 'ללא כתב')}: ${st.noStyle}` : ''}`;
  $('libCounts').innerHTML = LETTERS.map((L) => `<div class="${st.counts[L] < 30 ? 'low' : ''}"><b>${L}</b>${st.counts[L]}</div>`).join('');
  const m = await (await api('/api/model/meta')).json();
  $('modelInfo').textContent = m.version
    ? T(`Current AI: trained ${dateTimeStr(m.meta.trained)} on ${m.meta.realSamples} real letters, ${(m.meta.valAcc * 100).toFixed(1)}% correct on real test letters. ${m.trusted ? 'Phones use it.' : ''}`, `הבינה הנוכחית: אומנה ${dateTimeStr(m.meta.trained)} על ${m.meta.realSamples} אותיות אמיתיות, ${(m.meta.valAcc * 100).toFixed(1)}% נכון על אותיות בדיקה אמיתיות. ${m.trusted ? 'הטלפונים משתמשים בה.' : ''}`)
    : T('No AI has been published yet. The phone checks with the known text and letter shapes until then.', 'עוד לא פורסמה בינה. עד אז הטלפון בודק לפי הנוסח הידוע וצורות האותיות.');
  const t = await (await api('/api/train/status')).json();
  $('trainLog').textContent = t.log.join('\n') || T('No training yet.', 'עוד לא היה אימון.');
  $('trainBtn').disabled = !!t.running;
  $('trainProg').hidden = !t.running;
  if (t.running) $('trainProg').value = t.running.progress || 0;
  clearTimeout(poll);
  if (t.running) poll = setTimeout(loadLib, 3000);
}
// ---------- helpers (shared library) ----------
const b64u8 = (b) => { const t = atob(b); const u = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) u[i] = t.charCodeAt(i); return u; };
async function loadUsers() {
  const users = await (await api('/api/users')).json();
  const body = $('usersBody'); body.innerHTML = '';
  for (const u of users) {
    const tr = document.createElement('tr');
    tr.innerHTML = '<td></td><td><code></code></td><td></td><td></td><td></td>';
    tr.children[0].textContent = u.name === 'Me (owner)' ? T(u.name, 'אני (בעלים)') : u.name;
    tr.querySelector('code').textContent = u.code;
    tr.children[2].textContent = `${u.letters}${u.pending ? T(` (+${u.pending} waiting)`, ` (+${u.pending} ממתינות)`) : ''}`;
    if (u.role === 'helper') {
      const cb = document.createElement('input'); cb.type = 'checkbox'; cb.checked = !u.trusted;
      cb.onchange = async () => { await api(`/api/users/${u.id}`, { method: 'POST', body: JSON.stringify({ trusted: !cb.checked }) }); loadUsers(); };
      tr.children[3].appendChild(cb);
      const rm = document.createElement('button'); rm.textContent = T('Remove', 'הסר'); rm.className = 'danger';
      rm.onclick = async () => { if (!confirm(T(`Remove ${u.name}? Their pairing code stops working. Letters already in the library stay.`, `להסיר את ${u.name}? קוד הצימוד שלו יפסיק לעבוד. אותיות שכבר בספרייה נשארות.`))) return; await api(`/api/users/${u.id}`, { method: 'POST', body: JSON.stringify({ remove: true }) }); loadUsers(); };
      tr.children[4].appendChild(rm);
    } else tr.children[3].textContent = '—';
    body.appendChild(tr);
  }
  // letters waiting for approval
  const pend = await (await api('/api/pending')).json();
  const box = $('pendBox'); box.innerHTML = '';
  if (pend.total) {
    const names = Object.fromEntries(users.map((u) => [u.id, u.name]));
    box.innerHTML = `<h2>${T('Letters waiting for your approval', 'אותיות שממתינות לאישורך')} (${pend.total})</h2><p class="small">${T('Check that each letter is labelled right (blue letter). Approve adds them to the shared library.', 'בדוק שכל אות מסומנת נכון (האות הכחולה). אישור מוסיף אותן לספרייה המשותפת.')}</p><div class="pend-grid" id="pendGrid"></div><div class="row" style="max-width:520px"><button class="primary" id="pendOk">${T('✓ Approve all shown', '✓ אשר את כל המוצגות')}</button><button class="danger" id="pendNo">${T('✗ Discard all shown', '✗ מחק את כל המוצגות')}</button></div>`;
    for (const it of pend.items) {
      const d = document.createElement('div'); d.title = names[it.user] || '';
      const cv = document.createElement('canvas'); cv.width = 48; cv.height = 48;
      if (it.view) { const v = b64u8(it.view); const im = cv.getContext('2d').createImageData(48, 48); for (let i = 0; i < v.length; i++) { im.data[i * 4] = im.data[i * 4 + 1] = im.data[i * 4 + 2] = v[i]; im.data[i * 4 + 3] = 255; } cv.getContext('2d').putImageData(im, 0, 0); }
      const sp = document.createElement('span'); sp.textContent = it.label;
      d.append(cv, sp); $('pendGrid').appendChild(d);
    }
    const uids = pend.items.map((i) => i.uid);
    $('pendOk').onclick = async () => { await api('/api/pending', { method: 'POST', body: JSON.stringify({ action: 'approve', uids }) }); loadLib(); };
    $('pendNo').onclick = async () => { if (!confirm(T('Discard these letters?', 'למחוק את האותיות האלה?'))) return; await api('/api/pending', { method: 'POST', body: JSON.stringify({ action: 'discard', uids }) }); loadLib(); };
  }
}
$('addHelper').onclick = async () => {
  const name = $('helperName').value.trim(); if (!name) return;
  const u = await (await api('/api/users', { method: 'POST', body: JSON.stringify({ name }) })).json();
  $('helperName').value = '';
  alert(T(`${u.name}'s pairing code: ${u.code}\nThey type it in their app: Library & AI → PC sync.`, `קוד הצימוד של ${u.name}: ${u.code}\nמקלידים אותו באפליקציה: ספרייה ובינה ← סנכרון עם המחשב.`));
  loadUsers();
};

$('trainBtn').onclick = async () => { await api('/api/train', { method: 'POST' }); loadLib(); };

if (!code) $('pair').hidden = false;
start();

$('csvBtn').onclick = async () => {
  const blob = await (await api('/api/export.csv')).blob();
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = 'mezuzah-checks.csv'; a.click();
};
