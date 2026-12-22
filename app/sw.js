const BUILD = { version: 'dev', files: [] };
const CACHE = `mullo-${BUILD.version}`;
const PAGE = new URL('./', self.location).href;

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    if (BUILD.files.length) {
      const cache = await caches.open(CACHE);
      await Promise.all([PAGE, ...BUILD.files.map((f) => new URL(f, self.location).href)].map(async (url) => {
        try {
          const res = await fetch(url, { cache: 'reload' });
          if (res.ok) await cache.put(url, res);
        } catch {  }
      }));
    }
    await self.skipWaiting();
  })());
});

self.addEventListener('activate', (event) => event.waitUntil((async () => {
  for (const name of await caches.keys()) if (name.startsWith('mullo-') && name !== CACHE) await caches.delete(name);
  await self.clients.claim();
})()));

const fromCache = async (url) => (await caches.open(CACHE)).match(url, { ignoreSearch: true });

self.addEventListener('fetch', (event) => {
  const req = event.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.mode === 'navigate') {
    event.respondWith(fetch(req).catch(async () => (await fromCache(PAGE)) ?? Response.error()));
    return;
  }
  if (url.pathname.endsWith('/version.txt')) return;
  event.respondWith(fetch(req).catch(async () => (await fromCache(url.href)) ?? Response.error()));
});
