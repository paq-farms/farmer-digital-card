// Service worker: caches the application shell so field staff can open the app offline.
// API calls are never cached here — offline records live in IndexedDB (js/offline.js).
const VERSION = 'mdp-shell-v2';
const SHELL = [
  '/', '/index.html', '/css/app.css', '/vendor/chart.umd.js', '/manifest.webmanifest', '/img/icon.svg', '/img/sapl-logo.png', '/img/banas-dairy-logo.png',
  '/js/app.js', '/js/api.js', '/js/ui.js', '/js/i18n.js', '/js/offline.js', '/js/charts.js',
  '/js/views/collect.js', '/js/views/samples.js', '/js/views/testing.js', '/js/views/sync.js', '/js/views/dashboard.js', '/js/views/account.js',
];
self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => Promise.all(SHELL.map((u) => c.add(u).catch(() => null)))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});
self.addEventListener('fetch', (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  // network first (always fresh when online), cache fallback when offline
  e.respondWith(fetch(e.request).then((res) => {
    if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(e.request, copy)); }
    return res;
  }).catch(() => caches.match(e.request).then((r) => r || caches.match('/index.html'))));
});
