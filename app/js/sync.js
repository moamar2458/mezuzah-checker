// Sending checks and letters from the phone to the PC program, and getting the newest AI back.
// Everything waits in an "outbox" on the phone, so nothing is lost when there is no connection.
import * as db from './db.js';
import { u8ToB64 } from './library.js';
import { mergeRecords } from './customers.js';
import { T } from './i18n.js';

const uid = () => (crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random().toString(36).slice(2)}`).replace(/[^a-zA-Z0-9-]/g, '');
export const newUid = uid;

export async function getSettings() {
  let s = await db.get('sync');
  if (!s) { s = { url: '', code: '', device: `phone-${uid().slice(0, 8)}` }; await db.set('sync', s); }
  return s;
}
export async function saveSettings(patch) { const s = { ...(await getSettings()), ...patch }; await db.set('sync', s); return s; }

const blobToB64 = (blob) => new Promise((resolve, reject) => {
  const r = new FileReader(); r.onload = () => resolve(String(r.result).split(',')[1]); r.onerror = () => reject(r.error); r.readAsDataURL(blob);
});

/** Put a finished check (photo + results + its sure letters) in the outbox. */
export async function queueScan(scan, photoBlob, sureSamples) {
  await db.add('outbox', {
    kind: 'scan',
    body: {
      uid: scan.uid, date: scan.date, mode: scan.mode, stats: scan.stats, issues: scan.issues, quality: scan.quality, w: scan.w, h: scan.h,
      letters: (scan.letters || []).map((l) => ({ ...l, fp: l.fp ? u8ToB64(l.fp) : null })), letterH: scan.letterH || null,
      printWarnings: scan.printWarnings || [],
      style: scan.style ? scan.style.chosen : null, styleGuess: scan.style || null, level: scan.level || null, metrics: scan.metrics || null,
      customerUid: scan.customerUid || null, itemUid: scan.itemUid || null, customerName: scan.customerName || null, itemName: scan.itemName || null,
      photo: photoBlob ? await blobToB64(photoBlob) : null,
      samples: sureSamples.map((s) => ({ uid: s.uid, label: s.label, x: u8ToB64(s.x), view: u8ToB64(s.view), src: s.src, date: s.date, style: s.style || null })),
    },
  });
}

/** Put letters the sofer confirmed in the review list in the outbox. */
export async function queueSamples(samples) {
  if (!samples.length) return;
  await db.add('outbox', { kind: 'samples', body: { items: samples.map((s) => ({ uid: s.uid, label: s.label, x: u8ToB64(s.x), view: u8ToB64(s.view), src: s.src, scan: s.scanUid, date: s.date, style: s.style || null })) } });
}

/** Places the sofer marked on a letter (an empty list removes them). */
export async function queueMarks(rec) {
  await db.add('outbox', { kind: 'marks', body: { uid: rec.uid, label: rec.label, zoom: rec.zoom ? u8ToB64(rec.zoom) : null, marks: rec.marks || [] } });
}

/** Later changes to a check: the ktav style the sofer chose, the suggested level, the sofer's answers on marked places. */
export async function queueScanUpdate(uid, patch) {
  await db.add('outbox', { kind: 'scanupdate', body: { uid, ...patch } });
}

/** Customers / items that were added or changed. */
export async function queueRecords(customers, items) {
  if (!customers.length && !items.length) return;
  await db.add('outbox', { kind: 'records', body: { customers, items } });
}

/** The sofer's result for a check (and the business details printed on the certificate). */
export async function queueResult(scanUid, result) {
  await db.add('outbox', { kind: 'result', body: { uid: scanUid, result } });
}

/** Ask the PC program for something that is not part of syncing (the scanner, turning a PDF into a picture). */
export async function pcRequest(path, opts = {}) {
  const s = await getSettings();
  if (!s.code) throw new Error(T('Connect to the PC first (Library & AI → PC sync).', 'קודם צריך להתחבר למחשב (ספרייה ובינה ← סנכרון עם המחשב).'));
  const base = (s.url || location.origin).replace(/\/+$/, '');
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), opts.timeout || 300000);
  try {
    const res = await fetch(base + path, { ...opts, signal: ctrl.signal, headers: { 'x-pair-code': s.code, ...(opts.headers || {}) } });
    if (!res.ok) {
      let msg = `${T('PC answered', 'המחשב ענה')} ${res.status}`;
      try { const j = await res.json(); if (j.error) msg = j.error; } catch { /* not json */ }
      throw new Error(msg);
    }
    return res;
  } catch (e) {
    if (e.name === 'AbortError') throw new Error(T('The PC took too long to answer.', 'המחשב לא ענה בזמן.'));
    if (e instanceof TypeError) throw new Error(T('The PC is not reachable now.', 'המחשב לא זמין כרגע.'));
    throw e;
  } finally { clearTimeout(t); }
}

let running = null;
/** Try to sync now. Returns { state: 'off' | 'offline' | 'ok' | 'error', waiting, newModel, message } */
export function syncNow() {
  if (!running) running = doSync().finally(() => { running = null; });
  return running;
}

/** Pack a big message (gzip) so it travels faster – a check with its photo and letters shrinks to about half. */
async function packed(text) {
  if (typeof CompressionStream === 'undefined' || text.length < 20000) return null;
  try { return await new Response(new Blob([text]).stream().pipeThrough(new CompressionStream('gzip'))).blob(); } catch { return null; }
}
let canPack = false; // the PC program says (in its ping) whether it can open packed messages
async function call(base, s, path, opts = {}) {
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), opts.timeout || 20000);
  try {
    const headers = { 'x-pair-code': s.code, 'Content-Type': 'application/json', ...(opts.headers || {}) };
    let body = opts.body;
    if (canPack && typeof body === 'string') { const z = await packed(body); if (z) { body = z; headers['Content-Encoding'] = 'gzip'; } }
    const res = await fetch(base + path, { ...opts, body, signal: ctrl.signal, headers });
    if (res.status === 401) throw Object.assign(new Error(T('The pairing code is wrong', 'קוד הצימוד שגוי')), { auth: true });
    if (!res.ok) throw new Error(T(`PC answered ${res.status}`, `המחשב ענה ${res.status}`));
    return res;
  } finally { clearTimeout(t); }
}

async function doSync() {
  const s = await getSettings();
  const waiting = await db.count('outbox');
  if (!s.code) return { state: 'off', waiting };
  const base = (s.url || location.origin).replace(/\/+$/, '');
  let role = 'owner', spotsVer = null, pcModel, pcRecords = null;
  try {
    const ping = await (await call(base, s, '/api/ping', { timeout: 6000 })).json();
    role = ping.role || 'owner'; spotsVer = ping.spots ?? null;
    canPack = !!ping.gzip; pcModel = ping.model; pcRecords = ping.records ?? null;
    if (role !== s.role) await saveSettings({ role, userName: ping.name || '' });
    if (!!ping.scan !== !!s.scan || !!ping.pdf !== !!s.pdf || !!ping.scanRegion !== !!s.scanRegion) await saveSettings({ scan: !!ping.scan, pdf: !!ping.pdf, scanRegion: !!ping.scanRegion });
  } catch (e) {
    const r = { state: e.auth ? 'error' : 'offline', waiting, message: e.auth ? e.message : T('PC not reachable', 'המחשב לא זמין') };
    await db.set('syncStatus', { ...r, at: Date.now() });
    return r;
  }
  try {
    // 1. send everything that is waiting, oldest first
    const sent = { records: false };
    for (const id of await db.keys('outbox')) { // one at a time: a check with its photo is big
      const item = await db.getOne('outbox', id);
      if (!item) continue;
      if (item.kind === 'records') sent.records = true;
      if (role === 'helper') {
        // a helper shares only letter images with the shared library – never photos, customers or results
        if (item.kind === 'scan' || item.kind === 'samples') {
          const items = item.kind === 'scan' ? item.body.samples : item.body.items;
          const clean = (items || []).map(({ uid, label, x, view, src, date, style }) => ({ uid, label, x, view, src, date, style: style || (item.body.style ?? null) }));
          if (clean.length) await call(base, s, '/api/samples', { method: 'POST', body: JSON.stringify({ items: clean, device: s.device }), timeout: 120000 });
        }
        if (item.kind === 'marks') await call(base, s, '/api/marks', { method: 'POST', body: JSON.stringify({ ...item.body, device: s.device }), timeout: 60000 });
        await db.del('outbox', item.id);
        continue;
      }
      const path = { scan: '/api/scans', samples: '/api/samples', records: '/api/records', marks: '/api/marks', result: `/api/scans/${item.body.uid}/result`, scanupdate: `/api/scans/${item.body.uid}/update` }[item.kind];
      await call(base, s, path, { method: 'POST', body: JSON.stringify({ ...item.body, device: s.device }), timeout: 120000 });
      await db.del('outbox', item.id);
    }
    // 2–4 at the same time, and each only when the PC says (in its ping) that something changed:
    const sentRecords = sent.records;
    // 2. customers and items from the PC (other phones, or a new phone getting everything back)
    const getRecords = async () => {
      if (role === 'helper') return 0;
      if (pcRecords !== null && !sentRecords && pcRecords === (await db.get('pcRecordsRev'))) return 0;
      const n = await mergeRecords(await (await call(base, s, '/api/records')).json());
      if (pcRecords !== null) await db.set('pcRecordsRev', sentRecords ? null : pcRecords); // (after sending our own changes the PC's number moved: ask once more next time)
      return n;
    };
    // 3. places marked on letters (by you on other phones, or by helpers): the shared spot memory
    const getSpots = async () => {
      if (spotsVer === null || spotsVer === (await db.get('pcSpotsVer'))) return false;
      const list = await (await call(base, s, '/api/spots', { timeout: 60000 })).json();
      await db.set('pcSpots', Object.fromEntries(list.map((r) => [r.uid, r])));
      await db.set('pcSpotsVer', spotsVer);
      return true;
    };
    // 4. is there a newer AI on the PC?
    const getModel = async () => {
      let version = pcModel;
      if (version === undefined) version = (await (await call(base, s, '/api/model/meta')).json()).version; // an older PC program
      if (!version || version === (await db.get('modelVersion'))) return null;
      const text = await (await call(base, s, '/api/model', { timeout: 60000 })).text();
      await db.set('model', text); await db.set('modelVersion', version);
      return text;
    };
    const [changed, spotsChanged, newModel] = await Promise.all([getRecords(), getSpots(), getModel()]);
    const r = { state: 'ok', waiting: await db.count('outbox'), newModel: !!newModel, recordsChanged: changed, spotsChanged };
    await db.set('syncStatus', { ...r, at: Date.now() });
    await db.set('lastSync', Date.now());
    return { ...r, modelJson: newModel };
  } catch (e) {
    const r = { state: e.auth ? 'error' : 'offline', waiting: await db.count('outbox'), message: e.message };
    await db.set('syncStatus', { ...r, at: Date.now() });
    return r;
  }
}
