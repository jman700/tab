// ============================================================
// TAB - API client.
// The browser no longer talks to the database. Every read/write is a named
// operation on POST /api/tab, authorized on the server (lib/tab).
// Depends on: Auth (js/auth.js). Results mimic supabase-js: { data, error }.
// ============================================================

const Api = (() => {
  const TOKEN_KEY = 'tab_token';
  const ADMIN_KEY = 'tab_admin_key';

  const lsGet = k => { try { return localStorage.getItem(k); } catch { return null; } };
  const lsSet = (k, v) => { try { localStorage.setItem(k, v); } catch { /* private mode */ } };
  const lsDel = k => { try { localStorage.removeItem(k); } catch { /* ignore */ } };

  const getToken   = () => lsGet(TOKEN_KEY);
  const setToken   = t => lsSet(TOKEN_KEY, t);
  const clearToken = () => lsDel(TOKEN_KEY);

  async function raw(op, args, token) {
    const headers = { 'Content-Type': 'application/json' };
    if (token) headers.Authorization = `Bearer ${token}`;
    const adminKey = lsGet(ADMIN_KEY);
    if (adminKey) headers['x-tab-admin'] = adminKey;
    let res;
    try {
      res = await fetch('/api/tab', { method: 'POST', headers, body: JSON.stringify({ op, ...args }) });
    } catch {
      return { status: 0, data: null, error: { code: 'network', message: 'Network error - check your connection' } };
    }
    let body = {};
    try { body = await res.json(); } catch { /* non-JSON error page */ }
    if (!res.ok || body.error) {
      const e = body.error || { code: 'http_' + res.status, message: 'Request failed' };
      return { status: res.status, data: null, error: { ...e, status: res.status } };
    }
    return { status: res.status, data: body.data ?? null, error: null };
  }

  // Existing browsers (and expired tokens) re-establish a session from the stored identity.
  let minting = null;
  function mint() {
    const u = Auth.getUser();
    if (!u) return Promise.resolve(null);
    if (!minting) {
      minting = raw('session_resume', { phone: u.phone, name: u.name })
        .then(r => { if (r.data?.token) { setToken(r.data.token); return r.data.token; } return null; })
        .finally(() => { minting = null; });
    }
    return minting;
  }

  // Authenticated operation.
  async function call(op, args = {}) {
    let token = getToken() || await mint();
    let r = await raw(op, args, token);
    if (r.status === 401 && Auth.getUser()) {
      clearToken();
      token = await mint();
      if (token) r = await raw(op, args, token);
      if (r.status === 401) {
        // The stored identity cannot be re-established (e.g. a kiosk placeholder from an old picker).
        Auth.logout();
        if (!location.pathname.startsWith('/bill/')) location.replace('/');
        else location.reload();
      }
    }
    return { data: r.data, error: r.error };
  }

  // Operation that works before sign-in (login, picker, public peek/recap).
  async function pub(op, args = {}) {
    const r = await raw(op, args, null);
    return { data: r.data, error: r.error };
  }

  // Headers for the OCR endpoints, which also require a session.
  async function authHeaders() {
    const token = getToken() || await mint();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  return {
    call, pub, authHeaders,
    getToken, setToken, clearToken,
    setAdminKey: k => (k ? lsSet(ADMIN_KEY, k) : lsDel(ADMIN_KEY)),
    hasAdminKey: () => !!lsGet(ADMIN_KEY),
    clearAdminKey: () => lsDel(ADMIN_KEY),
  };
})();

// Realtime: the server sends a Broadcast ping { t: [tables] } on topic `bill-<id>` / `group-<id>`
// after each write. The ping carries no data - listeners refetch through Api.call.
function subscribeTopic(topic, onPing) {
  if (!window.supabase || typeof db === 'undefined') return null;
  return db.channel(topic)
    .on('broadcast', { event: 'changed' }, msg => onPing((msg && msg.payload && msg.payload.t) || []))
    .subscribe();
}
