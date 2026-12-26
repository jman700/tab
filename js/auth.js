// ============================================================
// TAB - who is signed in on this device (localStorage).
//   Account session: tab_user + tab_token, after signing in with a PIN. Works everywhere.
//   Bill session:    tab_bill_sessions[billId] = { token, user }, after picking a name on a bill link. Works on that bill only.
// The server decides what a session may do; nothing here is trusted.
// ============================================================

const Auth = (() => {

  const USER_KEY  = 'tab_user';
  const TOKEN_KEY = 'tab_token';
  const BILLS_KEY = 'tab_bill_sessions';
  const FP_KEY    = 'tab_fingerprint';

  const read  = k => { try { return JSON.parse(localStorage.getItem(k)); } catch { return null; } };
  const write = (k, v) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } };
  const drop  = k => { try { localStorage.removeItem(k); } catch { /* ignore */ } };

  // The bill this page is about, or null.
  const pageBillId = () => (/^\/bill\/([0-9a-f-]{36})/i.exec(window.location.pathname)?.[1] || '').toLowerCase() || null;

  // Whoever last used this device, even if they have to sign in again. Only for filling in the sign-in form.
  const lastUser = () => { const u = read(USER_KEY); return u && typeof u.phone === 'string' ? u : null; };
  // Tokens from before PINs start with v1 and no longer work.
  function accountToken() {
    let t = null;
    try { t = localStorage.getItem(TOKEN_KEY); } catch { /* ignore */ }
    const u = lastUser();
    return t && t.startsWith('v2.') && u && !u.phone.startsWith('@') ? t : null;
  }
  const isSignedIn = () => !!accountToken();

  const billSessions   = () => read(BILLS_KEY) || {};
  const getBillSession = id => (id && billSessions()[String(id).toLowerCase()]) || null;
  // session = { token, user } from session_guest / session_pick, or null to forget it.
  function setBillSession(id, session) {
    const all = billSessions(), key = String(id).toLowerCase();
    if (session?.token) all[key] = { token: session.token, user: session.user }; else delete all[key];
    write(BILLS_KEY, all);
  }
  // Joined this bill without an account before PINs existed; Api swaps it for a bill session on first use.
  function legacyGuest() {
    const u = lastUser();
    return pageBillId() && !getBillSession(pageBillId()) && u?.phone.startsWith('@guest_') ? u : null;
  }

  // { name, phone, fingerprint } of the account, or of the bill session when this is a bill page and nobody is signed in.
  function getUser() {
    if (isSignedIn()) return lastUser();
    const s = getBillSession(pageBillId());
    return s ? { ...s.user, fingerprint: getFingerprint() } : legacyGuest();
  }

  function setUser(name, phone) {
    const user = { name: name.trim(), phone: String(phone).startsWith('@') ? String(phone) : normalizePhone(phone), fingerprint: getFingerprint() };
    if (lastUser()?.phone !== user.phone) forgetCopies(); // someone else signs in on this device
    write(USER_KEY, user);
    return user;
  }

  function getFingerprint() {
    let fp = null;
    try { fp = localStorage.getItem(FP_KEY); } catch { /* ignore */ }
    if (!fp) {
      fp = crypto.randomUUID ? crypto.randomUUID() : Array.from(crypto.getRandomValues(new Uint8Array(16)), b => b.toString(16).padStart(2, '0')).join('');
      try { localStorage.setItem(FP_KEY, fp); } catch { /* private mode */ }
    }
    return fp;
  }

  // Copies of screens and photos kept on this device (js/api.js, lib/sw-template.js).
  function forgetCopies() {
    drop('tab_map'); // the choice to load the map (js/geo.js) is this person's, not the next one's
    try { Object.keys(localStorage).filter(k => k.startsWith('tab_kept:')).forEach(drop); } catch { /* ignore */ }
    if (window.caches) caches.delete('tab-photos').catch(() => {});
  }
  function logout() {
    forgetCopies();
    [USER_KEY, TOKEN_KEY, BILLS_KEY, 'tab_admin_key'].forEach(drop);
  }

  // Current page as a same-origin relative URL, minus campaign tags and ad click IDs
  // (utm_*, gclid, fbclid, ...), so they are never written to browser storage.
  function returnUrl() {
    const params = new URLSearchParams(window.location.search);
    for (const k of [...params.keys()]) {
      if (/^utm_/i.test(k) || /^(gclid|gbraid|wbraid|dclid|fbclid|msclkid|ttclid|twclid|li_fat_id|mc_eid|_gl)$/i.test(k)) params.delete(k);
    }
    const q = params.toString();
    return window.location.pathname + (q ? '?' + q : '');
  }

  // A return address is only ever a path on this site: one "/" first, then no second slash, backslash, space or control
  // character, so it can never name another site ("//host", "/\\host", "https:..."). Anything else gives null.
  function safePath(to) {
    if (typeof to !== 'string' || to.length > 500 || !/^\/(?![\/\\])[^\\\s\u0000-\u001f\u007f]*$/.test(to)) return null;
    try { return new URL(to, window.location.origin).origin === window.location.origin ? to : null; } catch { return null; }
  }

  // Sign-in page, then back here. The phone number is kept so it can be filled in.
  function goSignIn() {
    if (window.location.pathname === '/') return;
    try { sessionStorage.setItem('tab_return_url', returnUrl()); } catch { /* ignore */ }
    window.location.replace('/');
  }
  // The server refused the account session (PIN changed, session ended, account removed).
  function sessionEnded() { forgetCopies(); drop(TOKEN_KEY); }

  // Pages that need an account. Returns null while the browser is on its way to the sign-in page.
  function requireAuth() {
    if (isSignedIn()) return lastUser();
    goSignIn();
    return null;
  }

  function normalizePhone(phone) {
    const digits = String(phone ?? '').replace(/\D/g, '');
    // Strip US country code (+1) inserted by iOS autocomplete.
    if (digits.length === 11 && digits[0] === '1') return digits.slice(1);
    return digits;
  }

  function formatPhone(phone) {
    const d = normalizePhone(phone);
    if (d.length === 10) return `(${d.slice(0,3)}) ${d.slice(3,6)}-${d.slice(6)}`;
    return phone;
  }

  function updateLocalUser(fields) {
    if (!isSignedIn()) return null;
    const updated = { ...lastUser(), ...fields };
    write(USER_KEY, updated);
    return updated;
  }

  return {
    getUser, setUser, updateLocalUser, getFingerprint, logout, requireAuth, returnUrl, safePath, normalizePhone, formatPhone,
    isSignedIn, accountToken, lastUser, goSignIn, sessionEnded, pageBillId, billSessions, getBillSession, setBillSession, legacyGuest,
  };

})();
