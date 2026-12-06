// Service worker (copied into dist-web by build-web.sh, which fills in the
// version and file list). The app shell is precached on install; the models
// and WASM runtimes are cached the first time they're used. After the first
// visit the app works offline.

const VERSION = '__VERSION__';
const MODELS_VERSION = '__MODELS_VERSION__';
const SHELL = __SHELL__;
const SHELL_CACHE = `shell-${VERSION}`;
const MODELS_CACHE = `models-${MODELS_VERSION}`;
// Large files that rarely change: models and WASM runtimes.
const HEAVY = /\.(onnx|tflite|wasm)$|\/wasm\/|ort-wasm/;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== SHELL_CACHE && k !== MODELS_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

async function cacheFirst(cacheName, request) {
  const cache = await caches.open(cacheName);
  const hit = await cache.match(request, { ignoreSearch: true });
  if (hit) return hit;
  const response = await fetch(request);
  if (response.ok && response.type === 'basic') cache.put(request, response.clone());
  return response;
}

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (request.mode === 'navigate') {
    // The app is a single page: serve it from the cache, so it opens offline.
    event.respondWith(
      caches.open(SHELL_CACHE).then(async (cache) => (await cache.match(new URL('./', self.location).href)) ?? fetch(request)),
    );
    return;
  }
  event.respondWith(cacheFirst(HEAVY.test(url.pathname) ? MODELS_CACHE : SHELL_CACHE, request));
});
