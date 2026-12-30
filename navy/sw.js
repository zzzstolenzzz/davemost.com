// Service worker: caches the app's own files so it installs and works offline. It never sees or stores your data
// (that lives in your folder or IndexedDB) and only handles same-origin GET requests for app files.
const VERSION = 'navy-tracker-v12';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/backup.js', 'js/charts.js', 'js/dates.js', 'js/demo.js', 'js/les-match.js', 'js/les-parse.js', 'js/schema.js',
  'js/navy.js', 'js/orders-parse.js', 'js/pdftext.js', 'js/storage.js',
  'js/ui.js', 'js/views.js', 'js/auto-backup.js', 'js/doc-kind.js', 'js/eval-parse.js', 'js/funeral-parse.js', 'js/sig-parse.js',
  'vendor/pdfjs/pdf.min.mjs', 'vendor/pdfjs/pdf.worker.min.mjs', 'vendor/chartjs/chart.umd.min.js', 'vendor/jszip/jszip.min.js',
  'fonts/cinzel-latin-500-normal.woff2', 'fonts/cinzel-latin-700-normal.woff2', 'fonts/rajdhani-latin-400-normal.woff2', 'fonts/rajdhani-latin-500-normal.woff2',
  'fonts/rajdhani-latin-600-normal.woff2', 'fonts/jetbrains-mono-latin-400-normal.woff2', 'fonts/jetbrains-mono-latin-600-normal.woff2',
  'icons/icon.svg', 'icons/icon-192.png', 'icons/icon-512.png',
  'demo/LES-demo-2026-08.pdf', 'demo/LES-demo-2026-11.pdf', 'demo/Orders-demo-ADT-school.pdf',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(VERSION).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(ks => Promise.all(ks.filter(k => k !== VERSION).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});
// Network first (so updates show up), cache as the offline fallback.
self.addEventListener('fetch', e => {
  const u = new URL(e.request.url);
  if (e.request.method !== 'GET' || u.origin !== location.origin) return;
  e.respondWith(fetch(e.request).then(r => {
    if (r.ok) { const copy = r.clone(); caches.open(VERSION).then(c => c.put(e.request, copy)); }
    return r;
  }).catch(() => caches.match(e.request, { ignoreSearch: true }).then(r => r || caches.match('index.html'))));
});
