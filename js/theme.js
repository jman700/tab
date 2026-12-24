// Runs in <head> before first paint so the page never flashes the wrong theme.
// Preference: 'auto' (default) | 'light' | 'dark', shared key with the other JSL/JSE tools.
const Theme = (() => {
  const KEY = 'jse-theme';
  const mq = window.matchMedia('(prefers-color-scheme: dark)');
  const get = () => { try { const v = localStorage.getItem(KEY); return v === 'light' || v === 'dark' ? v : 'auto'; } catch { return 'auto'; } };
  function apply() {
    const p = get(), t = p === 'auto' ? (mq.matches ? 'dark' : 'light') : p;
    document.documentElement.setAttribute('data-theme', t);
    document.querySelector('meta[name="theme-color"]')?.setAttribute('content', t === 'dark' ? '#191813' : '#F6F5F0');
  }
  function set(v) { try { localStorage.setItem(KEY, v); } catch { /* private mode */ } apply(); }
  mq.addEventListener('change', apply);
  window.addEventListener('storage', e => { if (e.key === KEY) apply(); });
  apply();
  return { get, set, apply };
})();
