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

  const getToken   = () => Auth.accountToken();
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

  // The account session, or on /bill/<id> the session for that bill.
  async function sessionToken() {
    if (getToken()) return getToken();
    const billId = Auth.pageBillId(), had = Auth.getBillSession(billId);
    if (had) return had.token;
    const old = Auth.legacyGuest();
    if (!old) return null;
    const r = await raw('session_resume', { bill_id: billId, phone: old.phone });
    if (!r.data?.token) {
      // They were never on this bill (or were removed): forget the old id and show the name picker.
      if (r.error?.code !== 'network') { Auth.logout(); location.reload(); }
      return null;
    }
    Auth.setBillSession(billId, r.data);
    return r.data.token;
  }

  // Authenticated operation. When a session has ended: account pages go to the sign-in page, a bill page
  // starts over (its name picker). An op refused with needs_account means "sign in for this".
  async function call(op, args = {}) {
    const token = await sessionToken();
    let r = await raw(op, args, token);
    if (r.error?.code === 'unauthenticated') {
      const now = await sessionToken();
      if (now && now !== token) r = await raw(op, args, now); // another tab just signed in or changed the PIN
      else if (token) {
        const billId = Auth.pageBillId();
        if (getToken()) Auth.sessionEnded(); else Auth.setBillSession(billId, null);
        if (billId) location.reload(); else Auth.goSignIn();
      }
    }
    return { data: r.data, error: r.error };
  }

  // Operation that works before sign-in (login, picker, public peek/recap).
  async function pub(op, args = {}) {
    const r = await raw(op, args, null);
    return { data: r.data, error: r.error };
  }

  // Headers for the scan endpoints. They need an account: a bill session is refused there.
  async function authHeaders() {
    const token = getToken();
    return token ? { Authorization: `Bearer ${token}` } : {};
  }

  return {
    call, pub, authHeaders,
    getToken, setToken, clearToken,
    setBillSession: Auth.setBillSession, // (billId, { token, user }) after session_guest / session_pick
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
