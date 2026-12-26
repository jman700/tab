// ============================================================
// TAB - API client.
// The browser no longer talks to the database. Every read/write is a named
// operation on POST /api/tab, authorized on the server (lib/tab).
// Depends on: Auth (js/auth.js). Results mimic supabase-js: { data, error }.
//
// The last copy of each screen is kept on this device (Kept), so a page can draw at once and correct itself when the
// server answers: see feed(). Only for a signed-in account, only its own copies; signing out removes them.
// ============================================================

const Kept = (() => {
  const PRE = 'tab_kept:', DAY = 86400000, LINKS_OK = 2 * 3600000; // photo links work for 4 hours
  // The reads worth keeping. A typed search or a later page of a list is not one of them.
  const OPS = new Set(['guide_home', 'places_search', 'place_get', 'visit_get', 'tonight_get', 'insights_home', 'insights_get', 'review_get', 'partner_get', 'bills_mine', 'groups_mine', 'me', 'bill_load', 'group_get', 'group_members', 'group_expenses', 'group_bills', 'settlements_get']);
  const wanted = (op, a) => OPS.has(op) && !a.q && !a.offset && !a.for_edit;
  // What a change makes wrong enough that the old copy should not be shown, even for a moment.
  const SPOILS = [
    [/^(visit_(save|delete)|photo_|place_save|location_|share_save)/, ['place_get', 'visit_get', 'tonight_get']],
    [/^(visit_(save|delete)|place_save)/, ['insights_get', 'review_get']],
    [/^(plan_|tonight_veto)/, ['tonight_get', 'place_get']],
    [/^place_delete/, ['guide_home', 'places_search', 'place_get', 'visit_get', 'tonight_get', 'insights_home', 'insights_get', 'review_get']],
    [/^(partner_(request|answer|unlink)|cit(y_add|ies_set)|profile_save)/, ['guide_home', 'places_search', 'place_get', 'visit_get', 'tonight_get', 'partner_get', 'me', 'insights_home', 'insights_get', 'review_get']],
    [/^(bill_(?!load|peek|profiles|join)|claim_|item_|guest_|session_)/, ['bill_load']],
    [/^(expense_|settlement_|group_(?!get|members$|expenses|bills|recap)|bill_(group|save|status|delete))/, ['group_get', 'group_members', 'group_expenses', 'group_bills', 'settlements_get']],
  ];
  const keyOf = (op, a) => PRE + op + ':' + JSON.stringify(a);
  const who = () => Auth.accountToken() && Auth.lastUser().phone;
  const keys = (pre = PRE) => { try { return Object.keys(localStorage).filter(k => k.startsWith(pre)); } catch { return []; } };
  const drop = k => { try { localStorage.removeItem(k); } catch { /* ignore */ } };
  const plain = text => text.replace(/\?token=[^"]*/g, ''); // links to the same photo differ each time
  let changes = 0;

  // { data, age, links } or null. age in ms; links = whether its photo links still work.
  function get(op, args = {}) {
    if (!wanted(op, args) || !who()) return null;
    try {
      const x = JSON.parse(localStorage.getItem(keyOf(op, args)));
      return x && x.p === who() && Date.now() - x.t < 14 * DAY ? { data: x.d, age: Date.now() - x.t, links: Date.now() - x.l < LINKS_OK, l: x.l } : null;
    } catch { return null; }
  }
  // Saves a fresh answer and returns it, with photo links that still work reused so the photos do not load again.
  function put(op, args, data) {
    if (!wanted(op, args) || !who() || data == null) return data;
    const old = get(op, args), now = Date.now();
    let l = now;
    if (old?.links) {
      const links = new Map((JSON.stringify(old.data).match(/https?:[^"]+\?token=[^"]*/g) || []).map(u => [u.split('?')[0], u]));
      if (links.size) { l = old.l; data = JSON.parse(JSON.stringify(data).replace(/https?:[^"]+\?token=[^"]*/g, u => links.get(u.split('?')[0]) || u)); }
    }
    const save = a => localStorage.setItem(keyOf(op, a), JSON.stringify({ p: who(), t: now, l, d: data }));
    try {
      save(args);
      if (op === 'guide_home' && !args.city_id && data.city) save({ city_id: data.city.id });
    } catch { keys().slice(0, 40).forEach(drop); } // full: make room, the next answer is kept
    return data;
  }
  function changed(op, args) {
    changes++;
    if (op === 'place_want') { keys(PRE + 'tonight_get:').forEach(drop); return wants(args.id, args.want); } // the picks follow the bookmarks
    for (const [re, ops] of SPOILS) if (re.test(op)) ops.forEach(o => keys(PRE + o + ':').forEach(drop));
  }
  // A bookmark is set in every kept screen that shows the place.
  function wants(id, on) {
    const walk = v => { if (v && typeof v === 'object') { if (v.id === id && v.want && 'me' in v.want) v.want.me = on; Object.values(v).forEach(walk); } };
    for (const k of keys()) try { const t = localStorage.getItem(k); if (t.includes(id)) { const x = JSON.parse(t); walk(x.d); localStorage.setItem(k, JSON.stringify(x)); } } catch { /* leave it */ }
  }
  const tidy = () => { const all = keys(); if (all.length > 150) all.map(k => { try { return [JSON.parse(localStorage.getItem(k)).t, k]; } catch { return [0, k]; } }).sort((a, b) => a[0] - b[0]).slice(0, all.length - 100).forEach(x => drop(x[1])); };
  const forget = (op, a) => drop(keyOf(op, a));
  return { get, put, changed, forget, plain, tidy, reads: op => OPS.has(op), count: () => changes };
})();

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
    const read = Kept.reads(op), before = Kept.count();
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
    if (!read) Kept.changed(op, args); // also after an error: it may have been saved all the same
    else if (r.error && r.status >= 400 && r.status < 500) Kept.forget(op, args); // gone, or no longer theirs to see
    // Not kept when something was changed meanwhile, or when it was only meant for a bill link.
    else if (!r.error && token === getToken() && before === Kept.count()) r.data = Kept.put(op, args, r.data);
    return { data: r.data, error: r.error };
  }

  // A screen fed by one or more reads. load([[op, args], ...]) calls draw([data, ...], kept) at once when everything is on this
  // device, then again when the server's answer is different. Resolves to the first error, which is not drawn, or null.
  function feed(draw) {
    let shown = null, run = 0;
    const text = d => Kept.plain(JSON.stringify(d));
    const load = async calls => {
      const mine = ++run;
      let old = false;
      if (shown === null) {
        const k = calls.map(([op, a]) => Kept.get(op, a));
        if (k.every(Boolean)) try {
          const t = text(k.map(x => x.data)); // before drawing: a page may adjust what it was given
          draw(k.map(x => x.data), true); shown = t; old = k.some(x => !x.links);
        } catch (e) { console.warn('kept copy not usable', e); }
      }
      const r = await Promise.all(calls.map(([op, a]) => call(op, a)));
      if (mine !== run) return null; // a newer load is on its way
      const error = r.find(x => x.error)?.error;
      if (error) {
        if (shown !== null && (error.code === 'network' || error.status >= 500)) { if (load.kept) showToast(error.code === 'network' ? 'You are offline. This is what you saw last.' : 'Could not refresh just now.', 'error'); return null; }
        shown = null;
        return error;
      }
      load.kept = false;
      const data = r.map(x => x.data), t = text(data);
      if (t !== shown || old) { draw(data, false); shown = t; }
      return null;
    };
    load.kept = true; // nothing from the server on screen yet
    return load;
  }

  // Fetches likely next screens while nothing else is going on, two at a time. Skips what is recent.
  function warm(calls) {
    if (!getToken() || navigator.connection?.saveData) return;
    const todo = calls.filter(([op, a]) => !(Kept.get(op, a)?.age < 600000));
    const next = async () => { while (todo.length && !document.hidden) await call(...todo.shift()); };
    setTimeout(() => { next(); next(); Kept.tidy(); }, 900);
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
    call, pub, feed, warm, authHeaders,
    kept: (op, args) => Kept.get(op, args)?.data ?? null, // the last copy on this device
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
