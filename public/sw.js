const CACHE_NAME = 'motiruta-v5';
const ASSETS = [
  './',
  './index.html',
  './styles.css?v=5',
  './manifest.webmanifest',
  './icon.svg',
  './js/app.js?v=5',
  './js/api.js',
  './js/offline.js',
  './js/utils.js',
  './js/views/planillero.js',
  './js/views/rutas.js',
  './js/views/mapa.js',
  './js/views/reportes.js',
  './js/views/datos.js',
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
  if (url.pathname.startsWith('/api/')) {
    return; // API requests handled by offline queue / network
  }
  event.respondWith(
    fetch(event.request, { cache: 'no-store' })
      .then((res) => {
        if (res.ok && event.request.method === 'GET') {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, clone));
        }
        return res;
      })
      .catch(() => caches.match(event.request).then((cached) => cached || caches.match('./index.html')))
  );
});
