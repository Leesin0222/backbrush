/* Backbrush service worker. Generated at build time: vite.config.ts fills in the version and precache list. */
const VERSION = '__VERSION__';
const CACHE = `backbrush-${VERSION}`;
const SHARE_CACHE = 'backbrush-share';
const PRECACHE = __PRECACHE__;

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(CACHE)
      .then((cache) => cache.addAll(PRECACHE.map((url) => new Request(url, { cache: 'reload' }))))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => k.startsWith('backbrush-') && k !== CACHE && k !== SHARE_CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

/** Android share sheet → stash the file, then open the app, which picks it up. */
async function receiveShare(request) {
  const form = await request.formData();
  const file = form.get('media');
  if (file && typeof file !== 'string') {
    const cache = await caches.open(SHARE_CACHE);
    await cache.put(
      'shared-file',
      new Response(file, { headers: { 'content-type': file.type || 'application/octet-stream', 'x-file-name': encodeURIComponent(file.name || 'shared') } }),
    );
  }
  return Response.redirect(new URL('./?shared=1', self.registration.scope).href, 303);
}

self.addEventListener('fetch', (event) => {
  const req = event.request;
  const url = new URL(req.url);
  if (req.method === 'POST' && url.pathname.endsWith('/share-target')) {
    event.respondWith(receiveShare(req));
    return;
  }
  if (req.method !== 'GET' || url.origin !== self.location.origin) return;

  // pages: network first so updates land, cache when offline
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req)
        .then((res) => {
          const copy = res.clone();
          caches.open(CACHE).then((c) => c.put('./', copy));
          return res;
        })
        .catch(() => caches.match('./', { cacheName: CACHE }).then((hit) => hit || Response.error())),
    );
    return;
  }

  // only our own static files go through the cache; everything else is untouched
  const path = new URL('./', self.registration.scope).pathname;
  const rel = url.pathname.startsWith(path) ? url.pathname.slice(path.length) : null;
  if (rel === null || !PRECACHE.includes(rel)) return;

  // hashed assets never change: cache first. Look up and re-fetch by URL (not by the
  // original Request): Firefox rejects re-issuing some worker-script requests.
  event.respondWith(
    (async () => {
      try {
        const hit = await caches.match(url.href, { ignoreSearch: true });
        if (hit) return hit;
      } catch {
        /* cache unavailable: use the network */
      }
      const res = await fetch(url.href, { credentials: 'same-origin' });
      if (res.ok) {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(url.href, copy)).catch(() => {});
      }
      return res;
    })(),
  );
});
