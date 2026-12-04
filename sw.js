const CACHE_NAME = 'ledger-ui-v1.7.2';
const ASSETS_TO_CACHE = [
  './',
  './index.html',
  './css/styles.css',
  './js/db.js',
  './js/xlsx-parser.js',
  './js/sync-engine.js',
  './js/exporter.js',
  './js/app.js',
  './manifest.json',
  './assets/icons/icon.svg',
  'https://cdn.jsdelivr.net/npm/exceljs@4.4.0/dist/exceljs.min.js'
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then(async (cache) => {
      await Promise.all(
        ASSETS_TO_CACHE.map(async (url) => {
          const isCrossOrigin = /^https?:\/\//i.test(url) && !url.startsWith(self.location.origin);
          const req = isCrossOrigin
            ? new Request(url, { mode: 'cors', credentials: 'omit' })
            : new Request(url, { cache: 'reload' });
          const res = await fetch(req);
          if (res && res.ok) {
            await cache.put(url, res);
          }
        })
      );
    })
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.map((key) => (key !== CACHE_NAME ? caches.delete(key) : Promise.resolve())))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener('message', (event) => {
  if (event.data && event.data.type === 'SKIP_WAITING') {
    self.skipWaiting();
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET') return;
  const reqUrl = new URL(event.request.url);
  if (reqUrl.origin === self.location.origin) {
    const isReloadBust = reqUrl.searchParams.has('_reload') || event.request.mode === 'navigate';
    const netReq = isReloadBust
      ? new Request(event.request.url, { method: 'GET', cache: 'reload', credentials: 'same-origin' })
      : event.request;
    let cacheKey = event.request;
    if (reqUrl.searchParams.has('_reload')) {
      const cleanUrl = new URL(reqUrl.href);
      cleanUrl.searchParams.delete('_reload');
      cacheKey = new Request(cleanUrl.href);
    }
    event.respondWith(
      fetch(netReq)
        .then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(cacheKey, copy)).catch(() => {});
          }
          return res;
        })
        .catch(() => caches.match(cacheKey, { ignoreSearch: true }))
    );
    return;
  }
  event.respondWith(
    caches.match(event.request, { ignoreSearch: true }).then((cached) => {
      return cached || fetch(event.request);
    })
  );
});
