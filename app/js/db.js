// Local storage on the phone (IndexedDB). Nothing leaves the phone except to your own PC (when paired) or when you export it.
//   samples: letters the app is sure about (used to train the AI)
//   review:  letters the app was not sure about, waiting for the sofer
//   scans:   history of checked mezuzot
//   kv:      settings, confirmed reference text, the AI model
//   outbox:  checks and letters waiting to be sent to the PC
//   customers, items: who owns which mezuzah, and when it is due to be checked again
const DB_NAME = 'mezuzah-checker';
let dbp = null;

function open() {
  if (dbp) return dbp;
  dbp = new Promise((resolve, reject) => {
    const req = indexedDB.open(DB_NAME, 4);
    req.onupgradeneeded = (e) => {
      const db = req.result;
      if (e.oldVersion < 1) {
        const s = db.createObjectStore('samples', { keyPath: 'id', autoIncrement: true });
        s.createIndex('label', 'label');
        db.createObjectStore('review', { keyPath: 'id', autoIncrement: true });
        db.createObjectStore('scans', { keyPath: 'id', autoIncrement: true });
        db.createObjectStore('kv');
      }
      // version 2: things waiting to be sent to the PC
      if (e.oldVersion < 2) db.createObjectStore('outbox', { keyPath: 'id', autoIncrement: true });
      // version 3: customers and the items (mezuzot) they own
      if (e.oldVersion < 3) {
        db.createObjectStore('customers', { keyPath: 'uid' });
        const it = db.createObjectStore('items', { keyPath: 'uid' });
        it.createIndex('customer', 'customerUid');
      }
      // version 4: the recycle bin – everything the sofer deletes, kept for a while
      if (e.oldVersion < 4) db.createObjectStore('trash', { keyPath: 'id', autoIncrement: true });
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
  return dbp;
}

const done = (req) => new Promise((res, rej) => { req.onsuccess = () => res(req.result); req.onerror = () => rej(req.error); });

async function store(name, mode = 'readonly') { return (await open()).transaction(name, mode).objectStore(name); }

export async function get(key) { return done((await store('kv')).get(key)); }
export async function set(key, value) { return done((await store('kv', 'readwrite')).put(value, key)); }

// Every change of the letter library raises a counter, so summaries of the library (the letter shapes of each ktav)
// are worked out again only when the library really changed – not from the whole library at every check.
const touched = async (name) => { if (name === 'samples') await set('samplesRev', ((await get('samplesRev')) || 0) + 1); };
export const samplesRev = async () => (await get('samplesRev')) || 0;

export async function addMany(name, items) {
  const db = await open();
  const n = await new Promise((resolve, reject) => {
    const tx = db.transaction(name, 'readwrite');
    const st = tx.objectStore(name);
    for (const it of items) st.add(it);
    tx.oncomplete = () => resolve(items.length);
    tx.onerror = () => reject(tx.error);
  });
  if (items.length) await touched(name);
  return n;
}
/** Save many changed records at once (one step, so it is fast). */
export async function putMany(name, items) {
  if (!items.length) return 0;
  const db = await open();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(name, 'readwrite');
    const st = tx.objectStore(name);
    for (const it of items) st.put(it);
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
  });
  await touched(name);
  return items.length;
}
export async function add(name, item) { const r = await done((await store(name, 'readwrite')).add(item)); await touched(name); return r; }
export async function put(name, item) { const r = await done((await store(name, 'readwrite')).put(item)); await touched(name); return r; }
export async function del(name, id) { const r = await done((await store(name, 'readwrite')).delete(id)); await touched(name); return r; }
export async function count(name) { return done((await store(name)).count()); }
/** The keys of a table (to go over big records one at a time, each loaded only when its turn comes). */
export async function keys(name) { return done((await store(name)).getAllKeys()); }
export async function all(name, limit) { return done((await store(name)).getAll(null, limit)); }
export async function clear(name) { const r = await done((await store(name, 'readwrite')).clear()); await touched(name); return r; }

/** Go over a whole table one record at a time (little memory, also for a big library). fn may return false to stop. */
export async function each(name, fn) {
  const st = await store(name);
  return new Promise((resolve, reject) => {
    const req = st.openCursor();
    req.onsuccess = () => { const c = req.result; if (!c) return resolve(); if (fn(c.value) === false) return resolve(); c.continue(); };
    req.onerror = () => reject(req.error);
  });
}
/** The first record that fits, or null (without loading the whole table). */
export async function find(name, fits) { let hit = null; await each(name, (v) => { if (fits(v)) { hit = v; return false; } return true; }); return hit; }

/** Count of sure letters per label. */
export async function labelCounts() {
  const st = await store('samples');
  const counts = {};
  await new Promise((resolve, reject) => {
    const req = st.index('label').openKeyCursor();
    req.onsuccess = () => { const c = req.result; if (!c) return resolve(); counts[c.key] = (counts[c.key] || 0) + 1; c.continue(); };
    req.onerror = () => reject(req.error);
  });
  return counts;
}

export async function byIndex(name, index, key) { return done((await store(name)).index(index).getAll(key)); }
export async function getOne(name, key) { return done((await store(name)).get(key)); }

/** Erase everything this app saved on the device (all its databases) – for "start from zero". */
export async function eraseEverything() {
  if (dbp) { try { (await dbp).close(); } catch { /* ignore */ } dbp = null; }
  let names = [DB_NAME, 'tensorflowjs'];
  try { if (indexedDB.databases) names = [...new Set([...names, ...(await indexedDB.databases()).map((d) => d.name).filter(Boolean)])]; } catch { /* older browsers */ }
  await Promise.all(names.map((n) => new Promise((res) => {
    const r = indexedDB.deleteDatabase(n);
    r.onsuccess = r.onerror = () => res();
    r.onblocked = () => setTimeout(res, 400); // another part of the app still has it open: it is deleted when the page reloads
  })));
}
