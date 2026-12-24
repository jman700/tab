// ============================================================
// TAB - Service Worker
// Network-first for pages, scripts and styles, so a deploy is never mixed with old code; the cached copy is
// only used when the network fails. Fonts and icons are cache-first. API calls and private pages' data are never cached.
// ============================================================
const CACHE = 'tab-shell-v4';
const FIXED = /^\/(fonts\/|js\/vendor\/|icon-|apple-touch-icon|og-image)/;
const CODE = /^\/(js|css)\//;

self.addEventListener('install', () => self.skipWaiting());
self.addEventListener('activate', e => {
  e.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k)))).then(() => self.clients.claim()));
});

function keep(req, resp) {
  if (!resp.ok || resp.type !== 'basic') return resp;
  const copy = resp.clone(); // clone before the page starts reading the body
  caches.open(CACHE).then(c => c.put(req, copy)).catch(() => {});
  return resp;
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET' || url.origin !== self.location.origin || url.pathname.startsWith('/api/')) return;
  if (FIXED.test(url.pathname)) {
    e.respondWith(caches.match(e.request).then(hit => hit || fetch(e.request).then(r => keep(e.request, r))));
  } else if (e.request.mode === 'navigate' || CODE.test(url.pathname)) {
    e.respondWith(fetch(e.request).then(r => keep(e.request, r)).catch(async () => (await caches.match(e.request, { ignoreSearch: true })) || Response.error()));
  }
});
