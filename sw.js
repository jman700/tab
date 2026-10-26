// ============================================================
// TAB — Service Worker
// Cache-first for the static shell (CSS/JS/icons), network-first
// for pages and everything else. Data (Supabase) is never cached.
// ============================================================

const CACHE = 'tab-shell-v3';
const SHELL = [
  '/css/style.css',
  '/js/vendor/supabase-2.58.0.js',
  '/js/config.js',
  '/js/auth.js',
  '/js/api.js',
  '/js/utils.js',
  '/js/groups.js',
  '/js/balance.js',
  '/js/user-search.js',
  '/icon-192.png',
  '/icon-512.png',
  '/og-image.png',
];

self.addEventListener('install', e => {
  e.waitUntil(caches.open(CACHE).then(c => c.addAll(SHELL)).then(() => self.skipWaiting()));
});

self.addEventListener('activate', e => {
  e.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener('fetch', e => {
  const url = new URL(e.request.url);
  if (e.request.method !== 'GET') return;
  if (url.origin !== self.location.origin) return; // never touch Supabase/API calls

  const isShell = SHELL.includes(url.pathname);
  if (isShell) {
    // Cache-first with background refresh
    e.respondWith(
      caches.match(e.request).then(cached => {
        const fresh = fetch(e.request).then(resp => {
          if (resp.ok) caches.open(CACHE).then(c => c.put(e.request, resp.clone()));
          return resp;
        }).catch(() => cached);
        return cached || fresh;
      })
    );
  } else if (e.request.mode === 'navigate') {
    // Network-first pages with cache fallback so a flaky connection still opens the app
    e.respondWith(
      fetch(e.request).then(resp => {
        if (resp.ok) caches.open(CACHE).then(c => c.put(e.request, resp.clone()));
        return resp;
      }).catch(() => caches.match(e.request))
    );
  }
});
