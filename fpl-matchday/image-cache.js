const scope = new URL(self.registration.scope);
const cacheName = `matchday-images-v1:${scope.pathname}`;
const imagePath = /^(?:(?:portraits(?:-hd)?\/\d{4}\/[a-z0-9]+-[a-f0-9]{10}|portraits-foil\/\d+-[a-f0-9]{10}|assets\/club-crests-[\w-]+)\.webp|portraits-extra\/\d{4}\/\d+-[a-f0-9]{10}\.(?:webp|png|jpe?g))$/;

self.addEventListener('install', event => event.waitUntil(self.skipWaiting()));
self.addEventListener('activate', event => event.waitUntil(self.clients.claim()));

self.addEventListener('fetch', event => {
  const request = event.request;
  const url = new URL(request.url);
  if (request.method !== 'GET' || request.destination !== 'image' || url.origin !== scope.origin ||
      !url.pathname.startsWith(scope.pathname) || !imagePath.test(url.pathname.slice(scope.pathname.length))) return;

  const result = loadImage(request);
  event.respondWith(result.then(({ response }) => response));
  event.waitUntil(result.then(({ stored }) => stored).catch(() => {}));
});

async function loadImage(request) {
  const cache = await caches.open(cacheName).catch(() => null);
  const hit = await cache?.match(request).catch(() => null);
  if (hit) return { response: hit };
  const response = await fetch(request);
  const stored = cache && response.ok ? cache.put(request, response.clone()).catch(() => {}) : undefined;
  return { response, stored };
}
