// Offline support: after the first visit, every file of the app is kept on the phone.
importScripts('js/version.js');
const VERSION = 'v' + self.APP_VERSION;
const FILES = [
  './', 'index.html', 'js/version.js', 'train.html', 'pc.html', 'style.css', 'manifest.webmanifest', 'icon.svg', 'icon-192.png',
  'fonts/StamAshkenazCLM.ttf', 'fonts/StamSefaradCLM.ttf', 'fonts/FrankRuhlLibre-he.woff2', 'fonts/FrankRuhlLibre-lat.woff2', 'fonts/Assistant-he.woff2', 'fonts/Assistant-lat.woff2',
  'js/app.js', 'js/align.js', 'js/camera.js', 'js/crop.js', 'js/db.js', 'js/imageproc.js', 'js/library.js',
  'js/nn.js', 'js/pipeline.js', 'js/problems.js', 'js/reference.js', 'js/segment.js', 'js/synth.js',
  'js/train-app.js', 'js/train-worker.js', 'js/worker.js', 'js/train-core.js', 'js/report.js', 'js/sync.js', 'js/pc-app.js', 'js/customers.js', 'js/compare.js', 'js/fraud.js', 'js/certificate.js', 'js/i18n.js', 'js/lang-he.js', 'js/spots.js', 'js/klaf.js', 'js/styles.js', 'js/level.js', 'js/fileread.js', 'js/pixels.js', 'js/ai-local.js', 'js/ai-features.js', 'js/spot-prompt.js', 'js/stam-lib.js', 'js/help-guide.js', 'js/theme.js', 'js/frame.js', 'js/lightcheck.js', 'js/spotfix.js', 'js/stitch.js', 'js/badcuts.js', 'js/scanhelper.js', 'js/panzoom.js', 'js/trash.js', 'js/fontshapes.js',
  'vendor/pdf.min.mjs', 'vendor/pdf.worker.min.mjs', 'vendor/UTIF.js', 'vendor/pako_inflate.min.js', 'vendor/libheif-bundle.mjs',
];

self.addEventListener('install', (e) => {
  // a new version: every file is fetched fresh (not from the browser's own short-lived copy) into a new cache
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(FILES.map((f) => new Request(f, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
// The saved copy first, so the app opens at once – also on a slow or broken connection, and with no internet at all.
// In the background the file is fetched again and the saved copy is refreshed. A new version of the app arrives as a new
// offline helper (this file sees a new version number): it saves all the files, takes over, and the app loads it.
self.addEventListener('fetch', (e) => {
  if (e.request.method !== 'GET') return;
  const url = new URL(e.request.url);
  if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return; // talking to the PC: never from the cache
  e.respondWith((async () => {
    const cache = await caches.open(VERSION);
    const saved = await cache.match(e.request, { ignoreSearch: true });
    const fresh = fetch(e.request).then((res) => { if (res.ok) cache.put(e.request, res.clone()).catch(() => {}); return res; });
    if (saved) { e.waitUntil(fresh.catch(() => {})); return saved; }
    return fresh; // not saved yet
  })());
});
