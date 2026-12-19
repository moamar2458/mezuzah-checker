// Mezuzah Checker – PC program.
//  * serves the app to the phone (through Tailscale it gets a secure https address)
//  * receives every check and its letters from the phone and keeps them in the data folder
//  * trains the letter AI by itself when enough new letters arrived, and hands the new AI to the phone
//  * shows all checks on the PC screen: http://localhost:8080/pc.html
//
//   node pc/server.js [--port 8080] [--data <folder>] [--lan]
//
// No installs besides Node.js. All data stays on this PC.
import http from 'node:http';
import os from 'node:os';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { Worker } from 'node:worker_threads';
import { execFile, spawn } from 'node:child_process';
import zlib from 'node:zlib';
import { LETTERS, LETTER_INDEX } from '../app/js/reference.js';
import { modelTrusted, MIN_REAL } from '../app/js/pipeline.js';
import { printedCheck } from '../app/js/fraud.js';
import { parseReference } from '../app/js/reference.js';
import * as escl from './escl.js';

const here = path.dirname(fileURLToPath(import.meta.url));
const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? process.argv[i + 1] : def; };
const PORT = Number(arg('--port', process.env.PORT || 8080));
const DATA = path.resolve(arg('--data', process.env.MZ_DATA || path.join(here, '..', 'data')));
const APP = path.join(here, '..', 'app');
const LAN = process.argv.includes('--lan');
const AUTO_MIN = Number(process.env.MZ_MIN_REAL || MIN_REAL); // real letters needed before training starts by itself
const AUTO_EVERY = Number(process.env.MZ_TRAIN_EVERY || 300); // retrain after this many new letters
const OLLAMA = (process.env.OLLAMA_HOST && /^https?:/.test(process.env.OLLAMA_HOST) ? process.env.OLLAMA_HOST : 'http://127.0.0.1:11434').replace(/\/+$/, '');
const STAM = (process.env.STAM_URL && /^https?:/.test(process.env.STAM_URL) ? process.env.STAM_URL : 'http://127.0.0.1:8770').replace(/\/+$/, ''); // the סת"ם library app
const EPOCHS = Number(arg('--epochs', process.env.MZ_EPOCHS || 10));

const types = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8', '.wasm': 'application/wasm', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json', '.svg': 'image/svg+xml',
  '.png': 'image/png', '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.ttf': 'font/ttf', '.txt': 'text/plain; charset=utf-8',
};

// ---------- data folder ----------
fs.mkdirSync(path.join(DATA, 'scans'), { recursive: true });
fs.mkdirSync(path.join(DATA, 'models'), { recursive: true });
const configFile = path.join(DATA, 'config.json');
if (!fs.existsSync(configFile)) {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const code = Array.from(crypto.randomBytes(8), (b) => abc[b % abc.length]).join('');
  fs.writeFileSync(configFile, JSON.stringify({ pairCode: `${code.slice(0, 4)}-${code.slice(4)}`, created: new Date().toISOString() }, null, 2));
}
const config = JSON.parse(fs.readFileSync(configFile, 'utf8'));
const newCode = () => { const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; const c = Array.from(crypto.randomBytes(8), (b) => abc[b % abc.length]).join(''); return `${c.slice(0, 4)}-${c.slice(4)}`; };
// users: the owner (you) and helpers who only share letters
if (!config.users) config.users = [{ id: 'owner', name: 'Me (owner)', code: config.pairCode, role: 'owner', trusted: true, created: Date.now() }];
const saveConfig = () => fs.writeFileSync(configFile, JSON.stringify(config, null, 2));
saveConfig();
const libFile = path.join(DATA, 'library.jsonl');
const recordsFile = path.join(DATA, 'customers.json');
const records = fs.existsSync(recordsFile) ? JSON.parse(fs.readFileSync(recordsFile, 'utf8')) : { customers: {}, items: {} };
// how strong this PC is (RAM, graphics card memory) – the app chooses the Qwen size by it
const runQuiet = (cmd, args) => new Promise((r) => execFile(cmd, args, { timeout: 8000, windowsHide: true }, (e, out) => r(e ? '' : String(out))));
async function hardware() {
  const gpus = [];
  for (const line of (await runQuiet('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits'])).trim().split(/\r?\n/)) {
    const k = line.lastIndexOf(','); if (k > 0) gpus.push({ name: line.slice(0, k).trim(), vram: Math.round(parseFloat(line.slice(k + 1)) * 1048576) });
  }
  if (!gpus.length && process.platform === 'linux') {
    try { for (const d of fs.readdirSync('/sys/class/drm')) { try { const v = Number(fs.readFileSync(`/sys/class/drm/${d}/device/mem_info_vram_total`, 'utf8')); if (v > 536870912 && !gpus.some((g) => g.vram === v)) gpus.push({ name: 'AMD', vram: v }); } catch { /* not a card */ } } } catch { /* no drm */ }
  }
  return { ok: true, ram: os.totalmem(), cpus: os.cpus().length, gpus };
}
// a number that changes whenever the customers / mezuzot change: a phone that already has this number does not ask for the list again
let recordsRev = Date.now();
function mergeRecords(b) {
  let n = 0;
  for (const kind of ['customers', 'items']) {
    for (const r of b[kind] || []) {
      if (!r || !r.uid) continue;
      const mine = records[kind][r.uid];
      if (!mine || (r.updated || 0) > (mine.updated || 0)) { records[kind][r.uid] = r; n++; }
    }
  }
  if (n) { fs.writeFileSync(recordsFile, JSON.stringify(records, null, 1)); recordsRev++; }
  return n;
}
const stateFile = path.join(DATA, 'state.json');
const state = fs.existsSync(stateFile) ? JSON.parse(fs.readFileSync(stateFile, 'utf8')) : { currentModel: null, lettersAtLastTrain: 0 };
const saveState = () => fsp.writeFile(stateFile, JSON.stringify(state, null, 2));

// library in memory: only what training needs (label + 32x32 letter)
const library = []; // { uid, label, x: Buffer(1024), src, scan, device }
const libUids = new Set();
if (fs.existsSync(libFile)) {
  for (const line of fs.readFileSync(libFile, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { const s = JSON.parse(line); libUids.add(s.uid); library.push({ ...s, x: Buffer.from(s.x, 'base64'), view: undefined }); } catch { /* skip bad line */ }
  }
}

// letters from helpers who need the owner's approval wait here
const pendingFile = path.join(DATA, 'pending.jsonl');
let pending = fs.existsSync(pendingFile) ? fs.readFileSync(pendingFile, 'utf8').split('\n').filter(Boolean).map((l) => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean) : [];
for (const p of pending) libUids.add(p.uid);
const savePending = () => fsp.writeFile(pendingFile, pending.map((p) => JSON.stringify(p)).join('\n') + (pending.length ? '\n' : ''));

async function addSamples(items, device, scan, user = config.users[0]) {
  const lines = [];
  const hold = user.role === 'helper' && !user.trusted;
  let added = 0;
  for (const it of items || []) {
    if (!it || !it.uid || libUids.has(it.uid) || !(it.label in LETTER_INDEX) || !it.x) continue;
    const x = Buffer.from(it.x, 'base64');
    if (x.length !== 1024) continue;
    if (it.src !== 'auto' && it.src !== 'confirmed') continue; // only sure or sofer-approved letters
    const rec = { uid: it.uid, label: it.label, x: it.x, view: it.view || null, src: it.src, scan: user.role === 'owner' ? (it.scan || scan || null) : null, device, user: user.id, date: it.date || Date.now(), style: STYLE_IDS.includes(it.style) ? it.style : null };
    libUids.add(it.uid);
    if (hold) { pending.push(rec); added++; continue; }
    lines.push(JSON.stringify(rec));
    library.push({ ...rec, x, view: undefined });
    added++;
  }
  if (hold && added) { await savePending(); return added; }
  if (lines.length) await fsp.appendFile(libFile, lines.join('\n') + '\n');
  if (added) maybeAutoTrain();
  return added;
}

// ---------- ktav style of each check (the sofer may correct it later; the library counts letters per style) ----------
const STYLE_IDS = ['by', 'ari', 'sfd', 'tmn'];
const stylesFile = path.join(DATA, 'styles.json');
const scanStyles = fs.existsSync(stylesFile) ? JSON.parse(fs.readFileSync(stylesFile, 'utf8')) : {};
const setScanStyle = (uid, st) => { if (!uid || !STYLE_IDS.includes(st)) return; scanStyles[uid] = st; fs.writeFileSync(stylesFile, JSON.stringify(scanStyles)); };
const styleOf = (smp) => (smp.scan && scanStyles[smp.scan]) || smp.style || null;

// ---------- spot memory: places marked on letters as good / problem (shared with every phone and helper) ----------
const marksFile = path.join(DATA, 'marks.json');
const marks = fs.existsSync(marksFile) ? JSON.parse(fs.readFileSync(marksFile, 'utf8')) : {};
let spotsVer = Object.keys(marks).length ? Math.max(...Object.values(marks).map((r) => r.date || 0)) : 0;
function setMarks(b, user, device) {
  const uid = String(b.uid || '').replace(/[^a-zA-Z0-9-]/g, '').slice(0, 64);
  if (!uid || !(b.label in LETTER_INDEX)) return { error: 'bad letter' };
  const mine = marks[uid];
  if (mine && mine.user !== user.id && user.role !== 'owner') return { error: 'not yours' };
  const list = (Array.isArray(b.marks) ? b.marks : []).slice(0, 30).map((m) => ({
    u: Math.min(1, Math.max(0, Number(m.u) || 0)), v: Math.min(1, Math.max(0, Number(m.v) || 0)), r: Math.min(0.4, Math.max(0.02, Number(m.r) || 0.08)),
    kind: m.kind === 'good' ? 'good' : m.kind === 'mehudar' ? 'mehudar' : 'problem', note: String(m.note || '').slice(0, 300),
    verdict: ['kosher', 'pasul', 'mehudar'].includes(m.verdict) ? m.verdict : undefined,
  }));
  if (!list.length) { if (!mine) return { ok: true }; delete marks[uid]; }
  else {
    const zoom = typeof b.zoom === 'string' ? Buffer.from(b.zoom, 'base64') : null;
    if (!zoom || (zoom.length !== 96 * 96 && zoom.length !== 48 * 48)) return { error: 'bad picture' };
    marks[uid] = { uid, label: b.label, zoom: zoom.toString('base64'), marks: list, user: mine ? mine.user : user.id, device, date: Date.now(), style: STYLE_IDS.includes(b.style) ? b.style : null };
  }
  spotsVer = Date.now();
  fs.writeFileSync(marksFile, JSON.stringify(marks));
  return { ok: true };
}

// ---------- printed-copy check against every check on this PC ----------
const REF = parseReference();
let printIndex = null; // [{uid, itemUid, date, customerName, itemName, letters}]
const fpLetters = (letters) => (letters || []).map((l) => ({ j: l.j, fp: l.fp ? Buffer.from(l.fp, 'base64') : null }));
async function loadPrintIndex() {
  if (printIndex) return printIndex;
  printIndex = [];
  for (const id of await fsp.readdir(path.join(DATA, 'scans'))) {
    try {
      const mt = JSON.parse(await fsp.readFile(path.join(DATA, 'scans', id, 'meta.json'), 'utf8'));
      if (mt.letters && mt.letters.length) printIndex.push({ uid: mt.uid, itemUid: mt.itemUid, date: mt.date, customerName: mt.customerName, itemName: mt.itemName, letters: fpLetters(mt.letters) });
    } catch { /* skip */ }
  }
  return printIndex;
}

// ---------- AI training ----------
// ---------- scanner (SANE: scanimage) and PDF files (pdftoppm) on this PC ----------
const run = (cmd, args, opts = {}) => new Promise((resolve, reject) => {
  execFile(cmd, args, { encoding: 'buffer', maxBuffer: 400e6, timeout: opts.timeout || 240000 }, (err, out, errOut) => {
    if (err) reject(Object.assign(err, { text: String(errOut || err.message).trim().split('\n').slice(-2).join(' ') })); else resolve(out);
  });
});
const tools = { scan: false, pdf: false };
run('scanimage', ['--version'], { timeout: 8000 }).then(() => { tools.scan = true; }).catch(() => {});
run('pdftoppm', ['-v'], { timeout: 8000 }).then(() => { tools.pdf = true; }).catch((e) => { if (e.code !== 'ENOENT') tools.pdf = true; });
let scannerCache = null; // { at, list }
const scannerFile = path.join(DATA, 'scanners.json'); // Wi-Fi scanners the sofer typed the address of
const savedScanners = () => { try { return JSON.parse(fs.readFileSync(scannerFile, 'utf8')); } catch { return []; } };
/** Wi-Fi scanners (eSCL, built in) + scanners of the SANE program (USB and network), when it is installed. */
async function listScanners(fresh = false) {
  if (!fresh && scannerCache && Date.now() - scannerCache.at < 30000) return scannerCache.list;
  const [wifi, sane, saved] = await Promise.all([
    escl.discover(3000).catch(() => []),
    tools.scan ? run('scanimage', ['-f', '%d|%v %m%n', '-L'], { timeout: 40000 }).then((out) => String(out).split('\n').map((l) => l.trim()).filter((l) => l.includes('|'))
      .map((l) => { const [id, ...n] = l.split('|'); return { id, name: n.join('|').trim() || id }; })).catch(() => []) : [],
    Promise.all(savedScanners().map((a) => escl.probe(a).catch(() => null))),
  ]);
  const list = [];
  for (const d of [...wifi, ...saved.filter(Boolean)]) if (!list.some((x) => x.url === d.url)) list.push(d);
  // the same Wi-Fi scanner through SANE (airscan / escl) is not shown twice
  for (const d of sane) if (!(/^(airscan|escl):/i.test(d.id) && list.length)) list.push(d);
  scannerCache = { at: Date.now(), list };
  return list;
}
let scanning = false;
const glassSize = new Map(); // device → [width, height] of its glass in mm (asked once)
async function glassOf(device) {
  if (glassSize.has(device)) return glassSize.get(device);
  let size = [215.9, 297];
  try {
    const out = String(await run('scanimage', [...(device ? ['-d', device] : []), '-A'], { timeout: 30000 }));
    const x = out.match(/-x\s+[\d.]+\.\.([\d.]+)mm/), y = out.match(/-y\s+[\d.]+\.\.([\d.]+)mm/);
    if (x && y) size = [Number(x[1]), Number(y[1])];
  } catch { /* the usual size */ }
  glassSize.set(device, size);
  return size;
}
/** region: the part of the glass to scan ({ x0, y0, x1, y1 } as parts of its width / height), or nothing for all of it. */
async function scanPage(device, dpi, region = null) {
  if (scanning) throw new Error('The scanner is busy');
  scanning = true;
  try {
    const base = ['--format=png', `--resolution=${dpi}`];
    if (region) { const [gw, gh] = await glassOf(device); base.push('-l', (region.x0 * gw).toFixed(1), '-t', (region.y0 * gh).toFixed(1), '-x', ((region.x1 - region.x0) * gw).toFixed(1), '-y', ((region.y1 - region.y0) * gh).toFixed(1)); }
    if (device) base.unshift('-d', device);
    try { return await run('scanimage', [...base, '--mode', 'Gray']); }
    catch (e) { if (e.killed) throw e; return await run('scanimage', base); } // this scanner has no "Gray" mode
  } finally { scanning = false; }
}
function readRaw(req, limit = 80e6) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
async function pdfPage(buf) {
  const dir = await fsp.mkdtemp(path.join(DATA, 'tmp-'));
  try {
    await fsp.writeFile(path.join(dir, 'in.pdf'), buf);
    await run('pdftoppm', ['-png', '-scale-to', '5000', '-f', '1', '-l', '1', '-singlefile', path.join(dir, 'in.pdf'), path.join(dir, 'out')], { timeout: 120000 });
    return await fsp.readFile(path.join(dir, 'out.png'));
  } finally { fsp.rm(dir, { recursive: true, force: true }).catch(() => {}); }
}

let training = null; // { started, log: [], progress }
const trainLog = [];
function log(msg) { const line = `${new Date().toLocaleString()}  ${msg}`; trainLog.push(line); if (trainLog.length > 200) trainLog.shift(); console.log(line); }

function maybeAutoTrain() {
  if (training) return;
  if (library.length >= AUTO_MIN && library.length - (state.lettersAtLastTrain || 0) >= AUTO_EVERY) startTraining('automatic');
}

function currentModelMeta() {
  if (!state.currentModel) return null;
  try { return JSON.parse(fs.readFileSync(path.join(DATA, 'models', `${state.currentModel}.json`), 'utf8')).meta; } catch { return null; }
}

function startTraining(why) {
  if (training) return false;
  const n = library.length;
  if (n < 100) { log('Not enough letters to train yet.'); return false; }
  const data = new Uint8Array(n * 1024), labels = new Int32Array(n), real = new Uint8Array(n).fill(1);
  library.forEach((s, i) => { data.set(s.x, i * 1024); labels[i] = LETTER_INDEX[s.label]; });
  training = { started: Date.now(), progress: 0, why, letters: n };
  log(`Training started (${why}) on ${n} real letters…`);
  const worker = new Worker(path.join(here, 'trainer.js'), { workerData: { data, labels, real, epochs: EPOCHS } });
  worker.on('message', async (m) => {
    if (m.type === 'progress') training.progress = (m.epoch - 1 + m.done) / m.epochs;
    if (m.type === 'epoch') log(`  round ${m.epoch}/${m.epochs}: ${(m.valAcc * 100).toFixed(1)}% correct on real test letters`);
    if (m.type === 'done') {
      state.lettersAtLastTrain = n;
      const old = currentModelMeta();
      const ok = modelTrusted({ meta: m.meta });
      const better = !old || m.valAcc >= (old.valAcc || 0) - 0.005;
      if (ok && better) {
        const version = new Date().toISOString().replace(/[:.]/g, '-');
        const meta = { ...m.meta, version };
        const json = JSON.parse(m.model); json.meta = meta;
        await fsp.writeFile(path.join(DATA, 'models', `${version}.json`), JSON.stringify(json));
        state.currentModel = version;
        log(`New AI published (${(m.valAcc * 100).toFixed(1)}% correct). Phones get it at their next sync.`);
      } else {
        log(`AI trained (${(m.valAcc * 100).toFixed(1)}% correct) but NOT sent to phones: ${!ok ? `it needs ${MIN_REAL} real letters and 97% correct` : 'the current AI is better'}.`);
      }
      await saveState();
      training = null;
    }
  });
  worker.on('error', (e) => { log('Training failed: ' + e.message); training = null; });
  return true;
}

// ---------- HTTP ----------
function send(res, code, body, type = 'application/json') {
  res.writeHead(code, { 'Content-Type': type, 'Cache-Control': 'no-store' });
  res.end(typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body));
}
function readBody(req, limit = 80e6) {
  return new Promise((resolve, reject) => {
    const chunks = []; let size = 0;
    req.on('data', (c) => { size += c.length; if (size > limit) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
    req.on('end', () => {
      try {
        let buf = Buffer.concat(chunks);
        // the phone packs big messages (a check with its photo and letters) so they travel faster
        if (/gzip/i.test(req.headers['content-encoding'] || '')) buf = zlib.gunzipSync(buf, { maxOutputLength: 400e6 });
        resolve(JSON.parse(buf.toString('utf8') || '{}'));
      } catch (e) { reject(e); }
    });
    req.on('error', reject);
  });
}
const safeId = (s) => String(s || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 80);

async function api(req, res, p) {
  const user = config.users.find((u) => u.code === String(req.headers['x-pair-code'] || '').toUpperCase());
  if (!user) return send(res, 401, { error: 'Wrong or missing pairing code' });
  const m = req.method;
  if (p === '/api/ping') return send(res, 200, { ok: true, server: 'mezuzah-pc', letters: library.length, model: state.currentModel, role: user.role, name: user.name, spots: spotsVer, scan: user.role === 'owner', pdf: tools.pdf && user.role === 'owner', gzip: true, records: recordsRev, scanRegion: true });
  if (p === '/api/marks' && m === 'POST') { const b = await readBody(req, 2e6); const r = setMarks(b, user, safeId(b.device)); return send(res, r.error ? 400 : 200, r); }
  if (p === '/api/spots' && m === 'GET') return send(res, 200, Object.values(marks).map(({ uid, label, zoom, marks: mk }) => ({ uid, label, zoom, marks: mk })));

  // helpers share letters and get the AI back – nothing else (no photos, customers or results)
  if (user.role === 'helper') {
    if (p === '/api/samples' && m === 'POST') { const b = await readBody(req); return send(res, 200, { ok: true, added: await addSamples(b.items, safeId(b.device), null, user) }); }
    if (p === '/api/scans' && m === 'POST') { const b = await readBody(req); return send(res, 200, { ok: true, added: await addSamples(b.samples, safeId(b.device), null, user) }); }
    if (p !== '/api/model/meta' && p !== '/api/model') return send(res, 403, { error: 'This pairing code can only share letters' });
  }

  // automatic backup of the phone's library and rules into a folder of this PC (a USB stick, another drive…) – owner only
  if (p === '/api/backup' && m === 'POST' && user.role === 'owner') {
    const b = await readBody(req, 300e6);
    const dir = String(b.dir || '').trim(), name = String(b.name || '');
    if (!dir || !path.isAbsolute(dir)) return send(res, 400, { error: 'The folder must be a full path, like /media/usb/backup or E:\\backup' });
    if (!/^mezuzah-backup-[0-9-]+\.json$/.test(name)) return send(res, 400, { error: 'bad file name' });
    try {
      await fsp.mkdir(dir, { recursive: true });
      await fsp.writeFile(path.join(dir, name), typeof b.data === 'string' ? b.data : JSON.stringify(b.data));
      log(`Backup saved: ${path.join(dir, name)}`);
      return send(res, 200, { ok: true, file: path.join(dir, name) });
    } catch (e) { return send(res, 500, { error: `The backup could not be written there: ${e.message}` }); }
  }
  // the scanner connected to this PC, and PDF files (first page) – for the owner only
  if (p === '/api/scanners' && m === 'GET' && user.role === 'owner') {
    const q = new URL(req.url, 'http://x').searchParams;
    try { return send(res, 200, { ok: true, list: await listScanners(q.has('fresh')), sane: tools.scan }); } catch (e) { return send(res, 200, { ok: false, error: e.text || e.message }); }
  }
  if (p === '/api/scanners' && m === 'POST' && user.role === 'owner') {
    // the sofer typed the scanner's address (shown on the printer's screen / its network page)
    const b = await readBody(req, 1e4);
    const addr = String(b.address || '').trim();
    if (!/^[\w.:\/\-\[\]]{3,120}$/.test(addr)) return send(res, 400, { error: 'bad address' });
    const d = await escl.probe(addr).catch(() => null);
    if (!d) return send(res, 200, { ok: false, error: 'no-scanner' });
    const list = savedScanners().filter((a) => a !== addr); list.push(addr);
    fs.writeFileSync(scannerFile, JSON.stringify(list.slice(-10)));
    scannerCache = null;
    return send(res, 200, { ok: true, device: d });
  }
  if (p === '/api/scan' && m === 'POST' && user.role === 'owner') {
    const b = await readBody(req, 1e4);
    const dpi = [75, 100, 150, 200, 300, 400, 600, 800, 1200].includes(Number(b.dpi)) ? Number(b.dpi) : 600;
    // a part of the glass (after a quick look found where the klaf lies): parts of the width / height, 0..1
    const f = (v) => Math.min(1, Math.max(0, Number(v)));
    const rg = b.region && [b.region.x0, b.region.y0, b.region.x1, b.region.y1].every((v) => Number.isFinite(Number(v))) ? { x0: f(b.region.x0), y0: f(b.region.y0), x1: f(b.region.x1), y1: f(b.region.y1) } : null;
    const region = rg && rg.x1 - rg.x0 > 0.03 && rg.y1 - rg.y0 > 0.03 ? rg : null;
    const dev = typeof b.device === 'string' && /^[\w:.\-\/@%=?&+,\[\] ]{1,200}$/.test(b.device) ? b.device : '';
    if (dev.startsWith('escl:')) {
      // only a scanner that was found or typed in – never any address a page sends
      const known = (scannerCache ? scannerCache.list : await listScanners()).find((d) => d.id === dev);
      if (!known) return send(res, 400, { error: 'Unknown scanner – look for scanners again' });
      if (scanning) return send(res, 409, { error: 'The scanner is busy' });
      scanning = true;
      try { const r = await escl.scan(known.url, dpi, region); log(`Scanned ${region ? 'the klaf area' : 'a page'} over Wi-Fi (${r.dpi} dpi).`); return send(res, 200, r.data, r.type); }
      catch (e) { return send(res, 500, { error: e.message }); }
      finally { scanning = false; }
    }
    if (!tools.scan) return send(res, 400, { error: 'no-sane' });
    try { const png = await scanPage(dev, dpi, region); log(`Scanned ${region ? 'the klaf area' : 'a page'} (${dpi} dpi).`); return send(res, 200, png, 'image/png'); }
    catch (e) { return send(res, 500, { error: e.killed ? 'The scanner took too long' : (e.text || e.message) }); }
  }
  // the local AI (Ollama + Qwen on this PC), for the phone: only these two calls are passed on
  if ((p === '/api/ai/api/tags' && m === 'GET') || (p === '/api/ai/api/chat' && m === 'POST')) {
    if (user.role !== 'owner') return send(res, 403, { error: 'owner only' });
    const body = m === 'POST' ? JSON.stringify(await readBody(req, 20e6)) : null;
    try {
      const r = await fetch(`${OLLAMA}${p.slice(7)}`, { method: m, headers: body ? { 'Content-Type': 'application/json' } : {}, body, signal: AbortSignal.timeout(m === 'POST' ? 900000 : 4000) });
      // passed on piece by piece, so an answer the sofer waits for appears on the phone while Qwen writes it
      res.writeHead(r.status, { 'Content-Type': r.headers.get('content-type') || 'application/json', 'Cache-Control': 'no-store', 'X-Accel-Buffering': 'no' });
      if (r.body) for await (const chunk of r.body) res.write(chunk);
      return res.end();
    } catch { return send(res, 502, { error: 'The local AI (Ollama) is not running on the PC' }); }
  }
  // the סת"ם library (a separate app on this PC, ~/sofer-library): the halachot of one letter, for the phone
  if (p === '/api/stam/letter' && m === 'GET') {
    if (user.role !== 'owner') return send(res, 403, { error: 'owner only' });
    const q = new URL(req.url, 'http://x').searchParams;
    const k = String(q.get('k') || '').slice(0, 2), issue = String(q.get('issue') || '').replace(/[^a-z]/g, '').slice(0, 20);
    try {
      const r = await fetch(`${STAM}/api/letter?k=${encodeURIComponent(k)}&issue=${issue}`, { signal: AbortSignal.timeout(4000) });
      return send(res, r.status, await r.text());
    } catch { return send(res, 502, { error: 'The סת"ם library is not running on the PC' }); }
  }
  if (p === '/api/pdf' && m === 'POST') {
    if (!tools.pdf) return send(res, 400, { error: 'no-pdftoppm' });
    const buf = await readRaw(req, 80e6);
    if (buf.subarray(0, 5).toString('latin1') !== '%PDF-') return send(res, 400, { error: 'Not a PDF file' });
    try { return send(res, 200, await pdfPage(buf), 'image/png'); } catch (e) { return send(res, 500, { error: e.text || e.message }); }
  }

  if (p === '/api/users' && m === 'GET') {
    const by = {}; for (const s of library) by[s.user || 'owner'] = (by[s.user || 'owner'] || 0) + 1;
    const pend = {}; for (const s of pending) pend[s.user] = (pend[s.user] || 0) + 1;
    return send(res, 200, config.users.map((u) => ({ id: u.id, name: u.name, code: u.code, role: u.role, trusted: u.trusted, letters: by[u.id] || 0, pending: pend[u.id] || 0 })));
  }
  if (p === '/api/users' && m === 'POST') {
    const b = await readBody(req);
    const u = { id: `h${crypto.randomBytes(4).toString('hex')}`, name: String(b.name || 'Helper').slice(0, 60), code: newCode(), role: 'helper', trusted: b.trusted !== false, created: Date.now() };
    config.users.push(u); saveConfig();
    return send(res, 200, u);
  }
  const um = p.match(/^\/api\/users\/([a-z0-9]+)$/);
  if (um && m === 'POST') {
    const b = await readBody(req);
    const u = config.users.find((x) => x.id === um[1] && x.role === 'helper');
    if (!u) return send(res, 404, { error: 'not found' });
    if (b.remove) config.users = config.users.filter((x) => x !== u);
    if (typeof b.trusted === 'boolean') u.trusted = b.trusted;
    saveConfig();
    return send(res, 200, { ok: true });
  }
  if (p === '/api/pending' && m === 'GET') {
    return send(res, 200, { total: pending.length, items: pending.slice(0, 300).map((s) => ({ uid: s.uid, label: s.label, view: s.view, user: s.user })) });
  }
  if (p === '/api/pending' && m === 'POST') {
    const b = await readBody(req);
    const pick = pending.filter((s) => (!b.user || s.user === b.user) && (!b.uids || b.uids.includes(s.uid)));
    const keep = new Set(pick.map((s) => s.uid));
    pending = pending.filter((s) => !keep.has(s.uid));
    if (b.action === 'approve' && pick.length) {
      await fsp.appendFile(libFile, pick.map((s) => JSON.stringify({ ...s, approved: Date.now() })).join('\n') + '\n');
      for (const s of pick) library.push({ ...s, x: Buffer.from(s.x, 'base64'), view: undefined });
      maybeAutoTrain();
    }
    await savePending();
    return send(res, 200, { ok: true, moved: pick.length });
  }

  if (p === '/api/scans' && m === 'POST') {
    const b = await readBody(req);
    const uid = safeId(b.uid);
    if (!uid) return send(res, 400, { error: 'missing uid' });
    const dir = path.join(DATA, 'scans', uid);
    await fsp.mkdir(dir, { recursive: true });
    if (b.photo) await fsp.writeFile(path.join(dir, 'photo.jpg'), Buffer.from(b.photo, 'base64'));
    const meta = {
      uid, device: safeId(b.device), date: b.date, mode: b.mode, stats: b.stats, issues: b.issues, quality: b.quality, w: b.w, h: b.h, received: Date.now(),
      customerUid: b.customerUid || null, itemUid: b.itemUid || null, customerName: b.customerName || null, itemName: b.itemName || null,
      letters: Array.isArray(b.letters) ? b.letters : [], letterH: b.letterH || null, printWarnings: b.printWarnings || [],
      style: STYLE_IDS.includes(b.style) ? b.style : null, styleGuess: b.styleGuess || null, level: b.level || null, metrics: b.metrics || null,
    };
    if (meta.style) setScanStyle(uid, meta.style);
    if (meta.letters.length) {
      const idx = await loadPrintIndex();
      const me = { uid, itemUid: meta.itemUid, date: meta.date, customerName: meta.customerName, itemName: meta.itemName, letters: fpLetters(meta.letters) };
      const pc = printedCheck(me, idx, REF);
      meta.printWarningsPC = pc.warnings.map((w) => ({ kind: w.kind, note: w.note, score: w.score, other: w.other || null }));
      if (pc.warnings.length) log(`Printed-copy warning for check ${uid}: ${pc.warnings.map((w) => w.kind).join(', ')}`);
      if (!idx.some((x) => x.uid === uid)) idx.push(me);
    }
    await fsp.writeFile(path.join(dir, 'meta.json'), JSON.stringify(meta));
    const added = await addSamples(b.samples, meta.device, uid, user);
    return send(res, 200, { ok: true, added });
  }
  if (p === '/api/scans' && m === 'GET') {
    const out = [];
    for (const id of await fsp.readdir(path.join(DATA, 'scans'))) {
      try { const mt = JSON.parse(await fsp.readFile(path.join(DATA, 'scans', id, 'meta.json'), 'utf8')); out.push({ uid: mt.uid, date: mt.date, device: mt.device, mode: mt.mode, stats: mt.stats, nIssues: (mt.issues || []).length, style: mt.style || null, level: mt.level ? mt.level.level : null, customerName: mt.customerName, itemName: mt.itemName, customerUid: mt.customerUid, itemUid: mt.itemUid, printed: !!((mt.printWarningsPC || []).length || (mt.printWarnings || []).length), verdict: mt.result ? mt.result.verdict : null, scribe: mt.scribe || null, receipt: mt.receipt || null }); } catch { /* skip */ }
    }
    out.sort((a, b) => b.date - a.date);
    return send(res, 200, out);
  }
  const rm = p.match(/^\/api\/scans\/([a-zA-Z0-9_-]+)\/result$/);
  if (rm && m === 'POST') {
    const b = await readBody(req);
    const f = path.join(DATA, 'scans', safeId(rm[1]), 'meta.json');
    try {
      const mt = JSON.parse(await fsp.readFile(f, 'utf8'));
      mt.result = b.result || null;
      await fsp.writeFile(f, JSON.stringify(mt));
      return send(res, 200, { ok: true });
    } catch { return send(res, 404, { error: 'check not found' }); }
  }
  const upm = p.match(/^\/api\/scans\/([a-zA-Z0-9_-]+)\/update$/);
  if (upm && m === 'POST') {
    // later changes from the phone: the chosen ktav style, the suggested level, the sofer's answers on the marked places
    const b = await readBody(req, 4e6);
    const uid = safeId(upm[1]);
    const f = path.join(DATA, 'scans', uid, 'meta.json');
    try {
      const mt = JSON.parse(await fsp.readFile(f, 'utf8'));
      if (STYLE_IDS.includes(b.style)) { mt.style = b.style; setScanStyle(uid, b.style); }
      if (typeof b.styleWhy === 'string') { mt.styleWhy = b.styleWhy.slice(0, 600); mt.styleFrom = STYLE_IDS.includes(b.styleFrom) ? b.styleFrom : null; }
      if (b.level) mt.level = b.level;
      if (Array.isArray(b.issues)) mt.issues = b.issues.slice(0, 500);
      if (typeof b.scribe === 'string') mt.scribe = b.scribe.slice(0, 80);
      if (typeof b.customerUid === 'string' && typeof b.itemUid === 'string') { mt.customerUid = safeId(b.customerUid); mt.itemUid = safeId(b.itemUid); mt.customerName = String(b.customerName || '').slice(0, 120); mt.itemName = String(b.itemName || '').slice(0, 120); }
      if (b.receipt && typeof b.receipt === 'object') mt.receipt = { no: Number(b.receipt.no) || 0, total: Number(b.receipt.total) || 0, date: Number(b.receipt.date) || Date.now() };
      if (Array.isArray(b.aiChanges)) mt.aiChanges = b.aiChanges.slice(0, 20).map((x) => String(x || '').slice(0, 200));
      await fsp.writeFile(f, JSON.stringify(mt));
      return send(res, 200, { ok: true });
    } catch { return send(res, 404, { error: 'check not found' }); }
  }
  let mm = p.match(/^\/api\/scans\/([a-zA-Z0-9_-]+)(\/photo)?$/);
  if (mm && m === 'GET') {
    const dir = path.join(DATA, 'scans', safeId(mm[1]));
    try {
      if (mm[2]) return send(res, 200, await fsp.readFile(path.join(dir, 'photo.jpg')), 'image/jpeg');
      return send(res, 200, await fsp.readFile(path.join(dir, 'meta.json'), 'utf8'));
    } catch { return send(res, 404, { error: 'not found' }); }
  }
  if (p === '/api/records' && m === 'POST') return send(res, 200, { ok: true, changed: mergeRecords(await readBody(req)) });
  if (p === '/api/hw' && m === 'GET') return send(res, 200, await hardware());
  if (p === '/api/records' && m === 'GET') return send(res, 200, { customers: Object.values(records.customers), items: Object.values(records.items) });
  if (p === '/api/export.csv') {
    // every check, one line each – for Excel or for importing into another app (e.g. Melechet Sofer)
    const V = { kosher: 'כשרה', 'kosher-repaired': 'כשרה לאחר תיקון', 'needs-repair': 'צריכה תיקון', pasul: 'פסולה' };
    const q = (v) => `"${String(v ?? '').replace(/"/g, '""')}"`;
    const rows = [['Date', 'Customer', 'Phone', 'Address', 'Mezuzah', 'Result', 'Notes / fixed', 'Places marked', 'What the app marked', 'Printed-copy warning', 'Check id']];
    const list = [];
    for (const id of await fsp.readdir(path.join(DATA, 'scans'))) {
      try { list.push(JSON.parse(await fsp.readFile(path.join(DATA, 'scans', id, 'meta.json'), 'utf8'))); } catch { /* skip */ }
    }
    list.sort((a, b) => a.date - b.date);
    for (const mt of list) {
      if (mt.mode !== 'check') continue;
      const c = (mt.customerUid && records.customers[mt.customerUid]) || {};
      const kinds = {}; for (const i of mt.issues || []) kinds[i.kind] = (kinds[i.kind] || 0) + 1;
      rows.push([new Date(mt.date).toISOString().slice(0, 10), mt.customerName || '', c.phone || '', c.address || '', mt.itemName || '',
        mt.result ? V[mt.result.verdict] || mt.result.verdict : '', mt.result ? mt.result.notes || '' : '', (mt.issues || []).length,
        Object.entries(kinds).map(([k, n]) => `${k} ${n}`).join('; '), ((mt.printWarningsPC || mt.printWarnings || []).length ? 'yes' : ''), mt.uid]);
    }
    res.writeHead(200, { 'Content-Type': 'text/csv; charset=utf-8', 'Content-Disposition': 'attachment; filename="mezuzah-checks.csv"', 'Cache-Control': 'no-store' });
    return res.end('\ufeff' + rows.map((r) => r.map(q).join(',')).join('\r\n') + '\r\n');
  }
  if (p === '/api/samples' && m === 'POST') {
    const b = await readBody(req);
    return send(res, 200, { ok: true, added: await addSamples(b.items, safeId(b.device), null, user) });
  }
  if (p === '/api/library/stats') {
    const counts = Object.fromEntries(LETTERS.map((l) => [l, 0]));
    const byStyle = Object.fromEntries(STYLE_IDS.map((x) => [x, 0])); let noStyle = 0;
    for (const s of library) { counts[s.label]++; const st = styleOf(s); if (st) byStyle[st]++; else noStyle++; }
    return send(res, 200, { byStyle, noStyle, spots: Object.keys(marks).length, total: library.length, counts, sinceTrain: library.length - (state.lettersAtLastTrain || 0), autoMin: AUTO_MIN, autoEvery: AUTO_EVERY });
  }
  if (p === '/api/model/meta') {
    const meta = currentModelMeta();
    return send(res, 200, { version: state.currentModel, meta, trusted: meta ? modelTrusted({ meta }) : false });
  }
  if (p === '/api/model') {
    if (!state.currentModel) return send(res, 404, { error: 'no model yet' });
    return send(res, 200, await fsp.readFile(path.join(DATA, 'models', `${state.currentModel}.json`), 'utf8'));
  }
  if (p === '/api/train' && m === 'POST') return send(res, 200, { started: startTraining('started on the PC') });
  if (p === '/api/train/status') return send(res, 200, { running: training, log: trainLog.slice(-40) });
  return send(res, 404, { error: 'unknown' });
}

// ---------- the סת"ם library on this PC: opened with the PC program and closed with it (one program to open) ----------
// When it already runs by itself (the installer makes it start with the computer), it is used and left running.
const STAM_DIR = [process.env.STAM_DIR, path.join(os.homedir(), 'sofer-library'), path.join(os.homedir(), '.local', 'share', 'stam-library'),
  process.env.LOCALAPPDATA && path.join(process.env.LOCALAPPDATA, 'StamLibrary')].find((d) => d && fs.existsSync(path.join(d, 'app', 'server.py')));
let stamChild = null;
async function startStam() {
  if (!STAM_DIR || !/^http:\/\/(127\.0\.0\.1|localhost):/.test(STAM)) return;
  try { if ((await fetch(`${STAM}/api/status`, { signal: AbortSignal.timeout(1500) })).ok) { console.log('  STaM library:   already running (left running when this closes)'); return; } } catch { /* not running */ }
  const py = process.platform === 'win32' ? 'python' : 'python3';
  stamChild = spawn(py, ['-I', path.join(STAM_DIR, 'app', 'server.py')], { stdio: 'ignore', windowsHide: true });
  stamChild.on('error', (e) => { console.log(`  STaM library could not start: ${e.message}`); stamChild = null; });
  stamChild.on('exit', () => { stamChild = null; });
  for (let i = 0; i < 20 && stamChild; i++) {
    try { if ((await fetch(`${STAM}/api/status`, { signal: AbortSignal.timeout(1000) })).ok) { console.log(`  STaM library:   started (${STAM_DIR}), closes with this window`); return; } } catch { /* starting */ }
    await new Promise((r) => setTimeout(r, 300));
  }
}
// every 30 seconds: if the library stopped (closed by someone, or the copy that was running went away), open it again
setInterval(async () => {
  if (stamChild || !STAM_DIR) return;
  try { if ((await fetch(`${STAM}/api/status`, { signal: AbortSignal.timeout(2000) })).ok) return; } catch { /* not running */ }
  startStam();
}, 30000).unref();
function stopStam() { if (stamChild) { try { stamChild.kill(); } catch { /* gone */ } stamChild = null; } }
process.on('exit', stopStam);
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => { stopStam(); process.exit(0); });

// ---------- the desktop program (pc/desktop.js): what runs, and a clean way to close ----------
// Only from this computer, and only yes/no answers – no customer data.
const fromThisPc = (req) => ['127.0.0.1', '::1', '::ffff:127.0.0.1'].includes(req.socket.remoteAddress);
function ollamaInstalled() {
  const list = process.platform === 'win32'
    ? [path.join(process.env.LOCALAPPDATA || '', 'Programs', 'Ollama', 'ollama.exe')]
    : ['/usr/local/bin/ollama', '/usr/bin/ollama', '/snap/bin/ollama', path.join(os.homedir(), '.local', 'bin', 'ollama')];
  return list.some((f) => fs.existsSync(f));
}
async function desktopStatus() {
  const out = { server: true, version: null, os: process.platform, ollama: 'missing', qwen: false, library: STAM_DIR ? 'off' : 'missing' };
  try { out.version = (fs.readFileSync(path.join(APP, 'js', 'version.js'), 'utf8').match(/APP_VERSION = '([\d.]+)'/) || [])[1] || null; } catch { /* no version file */ }
  try {
    const r = await fetch(`${OLLAMA}/api/tags`, { signal: AbortSignal.timeout(2500) });
    const j = await r.json(); out.ollama = 'ok'; out.qwen = (j.models || []).some((m) => /^qwen3\.5/.test(m.name || ''));
  } catch { out.ollama = ollamaInstalled() ? 'off' : 'missing'; }
  if (STAM_DIR) {
    try { if ((await fetch(`${STAM}/api/status`, { signal: AbortSignal.timeout(2000) })).ok) out.library = 'ok'; } catch { /* not answering */ }
    if (out.library !== 'ok' && stamChild) out.library = 'starting';
  }
  return out;
}

const server = http.createServer(async (req, res) => {
  try {
    const p = decodeURIComponent(req.url.split('?')[0]);
    if (p === '/desktop/status' && fromThisPc(req)) return send(res, 200, await desktopStatus());
    // the app and the PC screen opened on this computer pair by themselves (the owner's code; nobody has to type it).
    // Only a page of this program itself: from this computer, addressed as localhost (not a strange name that points
    // here), and not asked by another web site.
    if (p === '/desktop/pair' && fromThisPc(req)) {
      const hosts = [`localhost:${PORT}`, `127.0.0.1:${PORT}`, `[::1]:${PORT}`];
      const site = req.headers['sec-fetch-site'];
      if (!hosts.includes(String(req.headers.host || '')) || (site && site !== 'same-origin') || req.headers.origin) return send(res, 403, { error: 'Only the app on this computer' });
      return send(res, 200, { code: config.users[0].code });
    }
    if (p === '/desktop/quit' && req.method === 'POST' && fromThisPc(req)) {
      // the app window was closed: close the library with this program, then end (works the same on Windows)
      send(res, 200, { ok: true }); stopStam(); setTimeout(() => process.exit(0), 200); return;
    }
    if (p.startsWith('/api/')) {
      // the phone app may also be opened from GitHub Pages; only that page may talk to this PC (and only with a pairing code)
      if (req.headers.origin === 'https://moamar2458.github.io') {
        res.setHeader('Access-Control-Allow-Origin', req.headers.origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Headers', 'x-pair-code, content-type, content-encoding');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Max-Age', '86400');
        // Chrome asks before a web page may talk to a program on this computer (Private / Local Network Access)
        if (req.headers['access-control-request-private-network']) res.setHeader('Access-Control-Allow-Private-Network', 'true');
        if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
      }
      return await api(req, res, p);
    }
    let file = path.normalize(path.join(APP, p.endsWith('/') ? p + 'index.html' : p));
    if (!file.startsWith(APP)) return send(res, 403, 'forbidden', 'text/plain');
    fs.readFile(file, (err, data) => {
      if (err) return send(res, 404, 'Not found', 'text/plain');
      res.writeHead(200, { 'Content-Type': types[path.extname(file)] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
      res.end(data);
    });
  } catch (e) {
    send(res, 500, { error: String(e.message || e) });
  }
});
server.on('error', (e) => {
  if (e.code === 'EADDRINUSE') console.error(`\n  Port ${PORT} is already in use – is the PC program already open in another window?\n`);
  else console.error(e);
  process.exit(1);
});
server.listen(PORT, LAN ? '0.0.0.0' : '127.0.0.1', () => {
  console.log('\n  Mezuzah Checker – PC program');
  console.log(`  Check a mezuzah: http://localhost:${PORT}/   (camera, scanner or a saved file)`);
  console.log(`  PC screen:       http://localhost:${PORT}/pc.html   (all checks, customers, training)`);
  console.log(`  Pairing code:   ${config.users[0].code}   (type it into your phone once)`);
  if (config.users.length > 1) console.log(`  Helpers:        ${config.users.length - 1} (manage them on the PC screen → Library & AI)`);
  console.log(`  Data folder:    ${DATA}`);
  startStam();
  console.log(`  Letters:        ${library.length} in the library, AI: ${state.currentModel || 'none yet'}`);
  console.log(LAN ? '  Open to the home network (no https: the phone uses its own camera app).' : `  For the phone (once, private to your tailnet):  sudo tailscale serve --bg --https=8443 ${PORT}`);
  console.log('');
});
