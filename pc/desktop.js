// Mezuzah Checker – the desktop program: one click on the icon starts everything the checker needs on this PC,
// opens the checker in its own window, and closing the window shuts everything down.
//
//   1. the PC program (pc/server.js) – it also opens the סת"ם library, and closes it with itself;
//   2. the checker in its own app window (Chrome / Chromium / Edge "app" mode, with its own small profile:
//      no address bar, and the window can be watched – when it closes, this program knows);
//   3. a first page (desktop.html) that says in Hebrew what is missing (Ollama, Qwen, the library) and what to do;
//   4. when the window closes: the PC program and the library are closed, and Qwen is taken out of memory.
// Light on memory: no Electron – the browser already on the PC is used.
// If the PC program already runs (e.g. from start-ubuntu.sh), only a window is opened and nothing is closed later.
import { spawn, execFile } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const here = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(here, '..');
const PORT = Number(process.env.PORT || 8080);
const BASE = `http://localhost:${PORT}`;
const OLLAMA = 'http://127.0.0.1:11434';
const WIN = process.platform === 'win32';
const HOME = WIN ? path.join(process.env.LOCALAPPDATA || os.homedir(), 'MezuzahChecker') : path.join(os.homedir(), '.local', 'share', 'mezuzah-checker');
const PROFILE = path.join(HOME, 'app-window'); // the window's own small browser profile (camera permission etc. are kept here)
const LOG = path.join(HOME, 'desktop.log');
fs.mkdirSync(HOME, { recursive: true });
const log = (m) => { try { fs.appendFileSync(LOG, `${new Date().toISOString()}  ${m}\n`); } catch { /* no log */ } };

/** A Hebrew message box before there is a window (zenity on Ubuntu, a message box on Windows). */
function message(text, kind = 'error') {
  return new Promise((resolve) => {
    if (WIN) {
      const ps = `Add-Type -AssemblyName PresentationFramework; [System.Windows.MessageBox]::Show(${JSON.stringify(text)}, 'בודק מזוזות') | Out-Null`;
      execFile('powershell', ['-NoProfile', '-Command', ps], () => resolve());
    } else execFile('zenity', [kind === 'error' ? '--error' : '--info', '--title=בודק מזוזות', '--width=420', `--text=${text}`], () => resolve());
  });
}

async function status() {
  try { const r = await fetch(`${BASE}/desktop/status`, { signal: AbortSignal.timeout(2000) }); if (r.ok) return await r.json(); } catch { /* not running */ }
  return null;
}
async function portTaken() {
  try { await fetch(`${BASE}/`, { signal: AbortSignal.timeout(1500) }); return true; } catch { return false; }
}

/** A browser that can open the checker in its own app window. */
function findBrowser() {
  const list = WIN
    ? ['ProgramFiles', 'ProgramFiles(x86)', 'LOCALAPPDATA'].flatMap((v) => process.env[v] ? [
      path.join(process.env[v], 'Google', 'Chrome', 'Application', 'chrome.exe'),
      path.join(process.env[v], 'Microsoft', 'Edge', 'Application', 'msedge.exe'),
      path.join(process.env[v], 'Chromium', 'Application', 'chrome.exe')] : [])
    : ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser', '/snap/bin/chromium', '/usr/bin/microsoft-edge'];
  return list.find((f) => fs.existsSync(f)) || null;
}

let server = null;  // the PC program, when this launcher started it
let closing = false;
async function shutDown(code = 0) {
  if (closing) return; closing = true;
  if (server) {
    log('window closed: closing the PC program and the library');
    try { await fetch(`${BASE}/desktop/quit`, { method: 'POST', signal: AbortSignal.timeout(3000) }); } catch { /* already gone */ }
    await new Promise((r) => { if (!server || server.exitCode !== null) return r(); const t = setTimeout(() => { try { server.kill(); } catch { /* gone */ } r(); }, 4000); server.once('exit', () => { clearTimeout(t); r(); }); });
    // Qwen out of memory (this PC has little): every model Ollama holds is let go
    try {
      const ps = await (await fetch(`${OLLAMA}/api/ps`, { signal: AbortSignal.timeout(2000) })).json();
      for (const m of ps.models || []) await fetch(`${OLLAMA}/api/generate`, { method: 'POST', body: JSON.stringify({ model: m.name, keep_alive: 0 }), signal: AbortSignal.timeout(10000) }).catch(() => {});
    } catch { /* Ollama not running */ }
  }
  log('closed'); process.exit(code);
}
for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(sig, () => shutDown(0));

async function main() {
  log(`start (node ${process.version})`);
  // 1. the PC program
  if (!(await status())) {
    if (await portTaken()) { await message(`פורט ${PORT} תפוס על ידי תוכנה אחרת, ולכן אי אפשר לפתוח את הבודק.\nסגור את התוכנה האחרת (או הפעל מחדש את המחשב) ונסה שוב.`); process.exit(1); }
    const out = fs.openSync(path.join(HOME, 'pc-program.log'), 'a');
    server = spawn(process.execPath, [path.join(ROOT, 'pc', 'server.js'), '--port', String(PORT)], { cwd: ROOT, stdio: ['ignore', out, out], windowsHide: true });
    server.on('exit', (c) => { log(`PC program ended (${c})`); if (!closing) { server = null; } });
    let ok = false;
    for (let i = 0; i < 60 && server && server.exitCode === null; i++) { if (await status()) { ok = true; break; } await new Promise((r) => setTimeout(r, 300)); }
    if (!ok) { await message(`תוכנת המחשב של הבודק לא עלתה.\nפרטים בקובץ: ${path.join(HOME, 'pc-program.log')}`); await shutDown(1); }
    log('PC program started');
  } else log('PC program already running: opening a window only');

  // 2. the window
  const browser = findBrowser();
  const url = `${BASE}/desktop.html`;
  if (!browser) {
    // no Chrome / Chromium / Edge: the usual browser, and a small window to close everything with
    log('no app browser: using the default browser');
    execFile(WIN ? 'explorer' : 'xdg-open', [url]);
    if (server) { await message('הבודק נפתח בדפדפן.\n(לא נמצא Google Chrome, ולכן אין לו חלון משלו.)\n\nכשתסיים – לחץ "אישור" כאן, וזה יסגור את הבודק ואת ספריית סת״ם.', 'info'); await shutDown(0); }
    return;
  }
  const args = [`--app=${url}`, `--user-data-dir=${PROFILE}`, '--class=MezuzahChecker', '--window-size=1200,880',
    '--no-first-run', '--no-default-browser-check', '--disable-default-apps', '--disable-extensions', '--disable-sync',
    '--disable-background-networking', '--disable-component-update', '--password-store=basic',
    '--disable-features=Translate,OptimizationHints,MediaRouter,DialMediaRouteProvider,msEdgeStartupBoost'];
  log(`window: ${browser}`);
  const t0 = Date.now();
  const w = spawn(browser, args, { stdio: 'ignore', windowsHide: false });
  w.on('error', async (e) => { log(`window failed: ${e.message}`); await message('לא הצלחתי לפתוח את חלון הבודק.'); shutDown(1); });
  w.on('exit', () => {
    // a second click while the window is open: the browser hands the new window to the open one and ends at once –
    // then only this launcher ends, and the open one keeps everything running
    if (!server) { log('window handed to the open one'); process.exit(0); }
    log(`window closed after ${Math.round((Date.now() - t0) / 1000)}s`); shutDown(0);
  });
}
main().catch(async (e) => { log(`error: ${e.stack || e}`); await message(`משהו השתבש בפתיחת הבודק:\n${e.message}`); shutDown(1); });
