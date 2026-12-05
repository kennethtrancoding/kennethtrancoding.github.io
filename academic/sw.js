// Offline support: the app shell is cached so the home-screen app opens with no
// network. Academic data is in localStorage, never in this cache.
const VERSION = 'ai-202612051439';
const SHELL = [
  './', 'index.html', 'manifest.webmanifest', 'css/app.css',
  'js/app.js', 'js/state.js', 'js/sync.js', 'js/projection-worker.js', 'js/aeries-capture.js',
  'js/ui/dom.js', 'js/ui/charts.js', 'js/ui/overview.js', 'js/ui/grades.js', 'js/ui/simulate.js', 'js/ui/project.js',
  'js/ui/gpa.js', 'js/ui/catalog.js', 'js/ui/planning.js', 'js/ui/settings.js',
  'js/engine/util.js', 'js/engine/grade.js', 'js/engine/solver.js', 'js/engine/stats.js', 'js/engine/projection.js',
  'js/engine/impact.js', 'js/engine/gpa.js', 'js/engine/scheduler.js', 'js/engine/planner.js', 'js/engine/importers.js', 'js/engine/store.js',
  'data/synthetic-demo.json', 'icons/apple-touch-icon.png', 'icons/icon-192.png', 'icons/icon-512.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== VERSION).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

// Network-first for same-origin GETs (so updates arrive), falling back to cache offline.
self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET' || new URL(req.url).origin !== location.origin) return;
  e.respondWith(
    fetch(req).then((res) => {
      if (res.ok) { const copy = res.clone(); caches.open(VERSION).then((c) => c.put(req, copy)); }
      return res;
    }).catch(() => caches.match(req, { ignoreSearch: true }).then((r) => r ?? caches.match('index.html'))),
  );
});
