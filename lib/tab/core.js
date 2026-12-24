// ============================================================
// TAB - server core: errors, DB client, validation, tokens.
// Server-side only. Never import from browser code.
// ============================================================
import crypto from 'node:crypto';
import { createClient } from '@supabase/supabase-js';

export class ApiError extends Error {
  constructor(status, code, message) {
    super(message || code);
    this.status = status;
    this.code   = code;
  }
}
export const bad       = (m, code = 'bad_request') => new ApiError(400, code, m);
export const unauth    = (m = 'Sign in required', code = 'unauthenticated') => new ApiError(401, code, m);
export const forbidden = (m = 'Not allowed', code = 'forbidden') => new ApiError(403, code, m);
export const notFound  = (m = 'Not found', code = 'not_found') => new ApiError(404, code, m);
export const conflict  = (m, code = 'conflict') => new ApiError(409, code, m);

// ── DB (service role; schema tab) ───────────────────────────
let _sb = null;
export const useClient = client => { _sb = client; }; // local tests only (scripts/local)
export function sb() {
  if (_sb) return _sb;
  const url = process.env.TAB_SUPABASE_URL;
  const key = process.env.TAB_SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new ApiError(503, 'not_configured', 'Server is not configured');
  _sb = createClient(url, key, {
    db:   { schema: 'tab' },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  return _sb;
}

// Unwrap a supabase-js result; log details server-side, keep the client message generic.
export function ok(res) {
  if (res.error) {
    console.error('[tab] db error', res.error.code, res.error.message);
    throw new ApiError(500, 'db_error', 'Database error');
  }
  return res.data;
}

// ── Rows (a query returns at most 1000, so read in pages with a stable order) ──
const PAGE = 1000;
export async function pages(build) {
  const out = [];
  for (;;) {
    const rows = ok(await build().range(out.length, out.length + PAGE - 1)) || [];
    out.push(...rows);
    if (rows.length < PAGE) return out;
  }
}
export async function selectIn(table, col, ids, { cols = '*', order = ['id'] } = {}) {
  const list = [...new Set(ids)], parts = [];
  for (let i = 0; i < list.length; i += 100) parts.push(list.slice(i, i + 100));
  return (await Promise.all(parts.map(part => pages(() => order.reduce((q, c) => q.order(c), sb().from(table).select(cols).in(col, part)))))).flat();
}

// ── Validation helpers ──────────────────────────────────────
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = v => typeof v === 'string' && UUID_RE.test(v);
export function uuid(v, what = 'id') {
  if (!isUuid(v)) throw bad(`Invalid ${what}`);
  return v.toLowerCase();
}

// Text Postgres cannot store: null characters and broken emoji halves.
export const isStorable = s => !s.includes('\0') && s.isWellFormed();

export function str(v, { max = 200, min = 0, what = 'value', allowNull = false } = {}) {
  if (v == null && allowNull) return null;
  if (typeof v !== 'string' || !isStorable(v)) throw bad(`Invalid ${what}`);
  const s = v.trim();
  if (s.length < min || s.length > max) throw bad(`Invalid ${what}`);
  return s;
}

export function num(v, { min = -1e9, max = 1e9, what = 'number', def } = {}) {
  if ((v == null || v === '') && def !== undefined) return def;
  const n = typeof v === 'number' ? v : parseFloat(v);
  if (!Number.isFinite(n) || n < min || n > max) throw bad(`Invalid ${what}`);
  return n;
}

// Same normalisation as the browser (js/auth.js): digits only, strip a US +1.
export function normalizePhone(p) {
  const digits = String(p ?? '').replace(/\D/g, '');
  if (digits.length === 11 && digits[0] === '1') return digits.slice(1);
  return digits;
}
// Real phone (digits) or a kiosk placeholder ('@guest_xxxx' / '@xxxxxxxx').
export function phoneOrPlaceholder(p, what = 'phone') {
  if (typeof p !== 'string') throw bad(`Invalid ${what}`);
  if (p.startsWith('@')) {
    if (!/^@[A-Za-z0-9_-]{4,40}$/.test(p)) throw bad(`Invalid ${what}`);
    return p;
  }
  const d = normalizePhone(p);
  if (d.length < 7 || d.length > 15) throw bad(`Invalid ${what}`);
  return d;
}
export function realPhone(p, what = 'phone') {
  const d = normalizePhone(p);
  if (typeof p !== 'string' || d.length < 10 || d.length > 15) throw bad(`Invalid ${what}`);
  return d;
}

export const randomPlaceholder = () => '@' + crypto.randomBytes(5).toString('hex').slice(0, 8);

// ── Session tokens (HMAC) ───────────────────────────────────
const TOKEN_TTL_S = 60 * 60 * 24 * 30; // 30 days
const b64u = buf => Buffer.from(buf).toString('base64url');

function secret() {
  const s = process.env.TAB_SESSION_SECRET;
  if (!s || s.length < 32) throw new ApiError(503, 'not_configured', 'Server is not configured');
  return s;
}

// Account token: { p: phone, v: session_version }. Bill token: { p: phone or @guest, b: bill id } - good for that bill only.
// g: 1 on a bill token = this device added that guest itself (session_guest), rather than picking a name from the list.
const VERSION = 'v2'; // v1 tokens (before PINs) proved nothing, so they are refused
const mac = body => crypto.createHmac('sha256', secret()).update(VERSION + '.' + body).digest();
function mint(claims) {
  const now  = Math.floor(Date.now() / 1000);
  const body = b64u(JSON.stringify({ ...claims, iat: now, exp: now + TOKEN_TTL_S }));
  return `${VERSION}.${body}.${b64u(mac(body))}`;
}
export const mintToken     = (phone, version = 1) => mint({ p: phone, v: version });
export const mintBillToken = (phone, billId, own = false) => mint({ p: phone, b: billId, ...(own ? { g: 1 } : {}) });

// Checks signature, shape and expiry. The caller still has to compare `v` with the database (ctx.js loadCtx).
export function verifyToken(token) {
  if (typeof token !== 'string') return null;
  const parts = token.split('.');
  if (parts.length !== 3 || parts[0] !== VERSION) return null;
  const want = mac(parts[1]), got = Buffer.from(parts[2], 'base64url');
  if (got.length !== want.length || !crypto.timingSafeEqual(got, want)) return null;
  let t;
  try { t = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8')); } catch { return null; }
  if (!t || typeof t.p !== 'string' || !(t.exp > Date.now() / 1000)) return null;
  if (t.b !== undefined) return isUuid(t.b) && t.v === undefined ? { phone: t.p, bill: t.b, own: t.g === 1 } : null;
  return Number.isInteger(t.v) ? { phone: t.p, version: t.v } : null;
}

// Keyed (HMAC) opaque id: unlike a plain hash, it cannot be brute-forced offline from a public recap.
export function opaqueId(...parts) {
  return 'p' + crypto.createHmac('sha256', secret()).update('opaque:' + parts.join(':')).digest('hex').slice(0, 12);
}

export function safeEqual(a, b) {
  const ba = Buffer.from(String(a ?? '')), bb = Buffer.from(String(b ?? ''));
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}
