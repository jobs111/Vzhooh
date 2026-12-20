// Scope the offline cache to this app, even when other projects share the host.
const SITE_FILES = ["air.js","app.js","capture.js","chirp.js","combine.js","core.js","creator.css","decoder-worker.js","index.html","jam.js","landscape.js","lib/ggwave.js","lib/nacl-fast.min.js","longsync.js","mac.js","manifest.json","modem.js","msg-ui.js","music-mic.js","music-ui.js","music-worker.js","music.html","music.js","progress.js","range.html","range.js","relay-180.png","relay-192.png","relay-32.png","relay-512.png","relay-wordmark.svg","relay.svg","rs.js","seal.js","selftest-worker.js","vz-bridge.js","vz-ru.js","vz.css"];
const PREFIX = 'undertone:' + self.registration.scope + ':';
const CACHE = PREFIX + 'vz-8fadfbb00b714e6e';
const FILES = ['./', ...SITE_FILES];

self.addEventListener('install', event => {
  event.waitUntil(caches.open(CACHE).then(cache => cache.addAll(FILES.map(file => new Request(file, { cache: 'reload' })))).then(() => self.skipWaiting()));
});
self.addEventListener('activate', event => {
  event.waitUntil(caches.keys()
    .then(keys => Promise.all(keys.filter(k => k.startsWith(PREFIX) && k !== CACHE).map(k => caches.delete(k))))
    .then(() => self.clients.claim()));
});
self.addEventListener('fetch', event => {
  const req = event.request;
  if (req.method !== 'GET' || !req.url.startsWith(self.registration.scope)) return;
  // A link shared by a messaging app may have extra query parameters.
  event.respondWith(caches.open(CACHE)
    .then(cache => cache.match(req, { ignoreSearch: req.mode === 'navigate' }))
    .then(cached => cached || fetch(req)));
});
