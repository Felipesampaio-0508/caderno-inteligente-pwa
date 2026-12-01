// web-pwa/sw.js — Service Worker Offline para o Caderno Inteligente PWA (v2.1.0)
const CACHE_NAME = 'qci-pwa-cache-v2.1.0';
const ASSETS = [
  './',
  './index.html',
  './manifest.webmanifest',
  './assets/icons/icon128.png',
  './assets/icons/icon192.png',
  './assets/icons/icon512.png',
  './src/dashboard/dashboard.css',
  './src/dashboard/dashboard.js',
  './src/db/database.js',
  './src/core/analytics-engine.js',
  './src/core/calibration.js',
  './src/core/exporters.js',
  './src/core/flashcard-builder.js',
  './src/core/interleaving.js',
  './src/core/ooxml-zip.js',
  './src/core/security.js',
  './src/core/session-planner.js',
  './src/core/srs-engine.js',
  './src/core/supabase-sync.js',
  './src/core/taxonomy.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(ASSETS)).then(() => self.skipWaiting())
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', (event) => {
  const url = new URL(event.request.url);
  // Nunca interceptar chamadas de API do Supabase
  if (url.hostname.endsWith('supabase.co')) return;
  if (event.request.method !== 'GET') return;

  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request)
        .then((resp) => {
          if (resp && resp.status === 200 && resp.type === 'basic') {
            const clone = resp.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
          }
          return resp;
        })
        .catch(() => cached);
      return cached || networkFetch;
    })
  );
});
