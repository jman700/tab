// ============================================================
// TAB - service worker. Served as /sw.js by api/sw.js, which fills in FILES and ROUTES from the deployed files.
//   - Pages, scripts, styles and fonts open from the phone. FILES names the exact content of each, so a deploy changes this
//     worker, the changed files are fetched, and only then do pages move to the new set, all together. Old and new never mix.
//   - Guide photos are kept by their path: their links change every time, the photo behind them does not. Signing out clears them.
//   - Data (/api) never passes through here. js/api.js keeps the last copy of each screen.
// ============================================================
const FILES = {}; // '/js/api.js': 'content hash'
const ROUTES = []; // ['^/place/[^/]+$', '/place.html']
const SHELL = 'tab-files', PHOTOS = 'tab-photos', MAX_PHOTOS = 250;
const PHOTO = /\/storage\/v1\/object\/sign\/receipts\/guide\//;
const keyOf = file => `${file}?h=${FILES[file]}`;

self.addEventListener('install', e => e.waitUntil((async () => {
  const c = await caches.open(SHELL);
  await Promise.all(Object.keys(FILES).map(async f => {
    if (await c.match(keyOf(f))) return;
    const r = await fetch(f, { cache: 'no-cache' });
    if (!r.ok || r.redirected) throw new Error('could not fetch ' + f); // the old worker stays until everything is here
    await c.put(keyOf(f), r);
  }));
})()));
self.addEventListener('activate', e => e.waitUntil((async () => {
  for (const k of await caches.keys()) if (k !== SHELL && k !== PHOTOS) await caches.delete(k);
  const c = await caches.open(SHELL), keep = new Set(Object.keys(FILES).map(f => new URL(keyOf(f), location).href));
  for (const r of await c.keys()) if (!keep.has(r.url)) await c.delete(r);
})()));
// Sent by js/ui.js once a page has all its files, so the switch never lands in the middle of a page.
self.addEventListener('message', e => { if (e.data === 'switch') self.skipWaiting(); });

async function photo(req) {
  const c = await caches.open(PHOTOS), url = new URL(req.url), key = url.origin + url.pathname;
  const hit = await c.match(key);
  if (hit) return hit;
  try {
    const r = await fetch(req.url, { mode: 'cors', credentials: 'omit' });
    if (r.ok) {
      await c.put(key, r.clone());
      const all = await c.keys();
      for (const old of all.slice(0, Math.max(0, all.length - MAX_PHOTOS))) await c.delete(old);
    }
    return r;
  } catch { return fetch(req); }
}
async function file(req, f) {
  return (await (await caches.open(SHELL)).match(keyOf(f))) || fetch(req);
}

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (PHOTO.test(url.pathname)) return e.respondWith(photo(e.request));
  if (url.origin !== location.origin || url.pathname.startsWith('/api/')) return;
  const f = url.pathname === '/' ? '/index.html' : ROUTES.find(([re]) => new RegExp(re).test(url.pathname))?.[1] || url.pathname;
  if (Object.hasOwn(FILES, f)) e.respondWith(file(e.request, f));
});
