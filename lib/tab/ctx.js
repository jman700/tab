// ============================================================
// TAB - per-request context + authorization helpers.
// ============================================================
import { sb, ok, pages, selectIn, ApiError, unauth, forbidden, notFound, uuid, verifyToken, safeEqual } from './core.js';

// Reads the token only, no database. Bill-scoped tokens count as "not signed in" here, so the paid scan endpoints refuse
// them. Everything else must use loadCtx, which also refuses signed-out sessions and deleted accounts.
export function makeCtx(req) {
  const auth = String(req.headers['authorization'] || '');
  const tok  = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  const t    = tok ? verifyToken(tok) : null;
  return {
    req,
    phone: t && !t.bill ? t.phone : null,
    billScope: null,
    hadToken: !!tok,
    adminHeader: String(req.headers['x-tab-admin'] || ''),
    _admin: undefined,
    _token: t,
  };
}

export async function loadCtx(req) {
  const ctx = makeCtx(req), t = ctx._token;
  if (t?.bill) { ctx.phone = t.phone; ctx.billScope = t.bill.toLowerCase(); }
  else if (t && !(await sessionIsCurrent(t))) ctx.phone = null;
  return ctx;
}

// A PIN change or reset bumps session_version. No secrets row = no PIN yet = version 1, as long as the account still exists.
async function sessionIsCurrent({ phone, version }) {
  const s = ok(await sb().from('user_secrets').select('session_version').eq('phone', phone).maybeSingle());
  if (s) return s.session_version === version;
  return version === 1 && !!ok(await sb().from('users').select('phone').eq('phone', phone).maybeSingle());
}

export function needUser(ctx) {
  if (!ctx.phone) throw unauth(ctx.hadToken ? 'Please sign in again' : 'Sign in required');
  return ctx.phone;
}
// Account-level ops: not for kiosk placeholders, not for someone who only picked a name on a bill.
export function needRealUser(ctx) {
  needUser(ctx);
  if (ctx.billScope || ctx.phone.startsWith('@')) throw forbidden('Sign in with your phone number to do that', 'needs_account');
  return ctx.phone;
}

// Admin = session phone has users.is_admin AND the x-tab-admin header matches env TAB_ADMIN_KEY.
// Fails closed when the env var is not set. Bill-scoped sessions never have admin, owner or group powers.
export async function isAdmin(ctx) {
  if (ctx._admin !== undefined) return ctx._admin;
  const key = process.env.TAB_ADMIN_KEY || '';
  let yes = false;
  if (key && ctx.phone && !ctx.billScope && !ctx.phone.startsWith('@') && safeEqual(ctx.adminHeader, key)) {
    const u = ok(await sb().from('users').select('is_admin').eq('phone', ctx.phone).maybeSingle());
    yes = !!u?.is_admin;
  }
  ctx._admin = yes;
  return yes;
}

export async function needAdmin(ctx) {
  needRealUser(ctx);
  if (await isAdmin(ctx)) return;
  if (!process.env.TAB_ADMIN_KEY) throw new ApiError(503, 'admin_not_configured', 'Admin is not configured');
  const u = ok(await sb().from('users').select('is_admin').eq('phone', ctx.phone).maybeSingle());
  if (!u?.is_admin) throw forbidden('Admins only', 'not_admin');
  throw forbidden('Admin key required', 'admin_key_required');
}

// ── Rows ────────────────────────────────────────────────────
export async function getBill(id, cols = '*') {
  const row = ok(await sb().from('bills').select(cols).eq('id', uuid(id, 'bill id')).maybeSingle());
  if (!row) throw notFound('Bill not found', 'bill_not_found');
  return row;
}
export async function isBillOwner(ctx, bill) {
  if (ctx.billScope) return false;
  return ctx.phone === bill.created_by_phone || await isAdmin(ctx);
}
export async function needBillOwner(ctx, bill) {
  needUser(ctx);
  if (!(await isBillOwner(ctx, bill))) throw forbidden('Only the bill owner can do that', 'not_owner');
}
// Closed, or settled with its group: who is on the bill and what they claimed may no longer change.
export async function isBillLocked(bill) {
  if (bill.status === 'closed') return true;
  return !!bill.group_id && !!ok(await sb().from('groups').select('closed_at').eq('id', bill.group_id).maybeSingle())?.closed_at;
}
export async function getGuestByPhone(billId, phone) {
  return ok(await sb().from('guests').select('*').eq('bill_id', billId).eq('phone', phone).maybeSingle());
}

export async function getGroup(id, cols = '*') {
  const row = ok(await sb().from('groups').select(cols).eq('id', uuid(id, 'group id')).maybeSingle());
  if (!row) throw notFound('Group not found', 'group_not_found');
  return row;
}
export async function isGroupMember(groupId, phone) {
  if (!phone) return false;
  const r = ok(await sb().from('group_members').select('phone').eq('group_id', groupId).eq('phone', phone).maybeSingle());
  return !!r;
}
export async function needGroupMember(ctx, groupId) {
  needUser(ctx);
  if (ctx.billScope || !(await isGroupMember(groupId, ctx.phone))) throw forbidden('Not a member of this group', 'not_member');
}
export async function needGroupCreator(ctx, group) {
  needUser(ctx);
  if (ctx.billScope || (ctx.phone !== group.created_by && !(await isAdmin(ctx)))) throw forbidden('Only the group owner can do that', 'not_owner');
}

// Phones a profile lookup may reveal for a bill: owner, guests, payers.
export async function billPhoneSet(bill) {
  const guests = await pages(() => sb().from('guests').select('phone').eq('bill_id', bill.id).order('id'));
  const set = new Set(guests.map(g => g.phone));
  set.add(bill.created_by_phone);
  if (bill.paid_by_phone) set.add(bill.paid_by_phone);
  for (const p of (Array.isArray(bill.payers) ? bill.payers : [])) if (p?.phone) set.add(p.phone);
  return set;
}

export const PROFILE_COLS = 'phone, name, venmo_handle, payment_methods';
export async function profilesFor(phones) {
  // Only well-formed phone numbers ever reach a filter string.
  const list = [...new Set(phones)].filter(p => typeof p === 'string' && /^\d{7,15}$/.test(p));
  if (!list.length) return {};
  return Object.fromEntries((await selectIn('users', 'phone', list, { cols: PROFILE_COLS, order: ['phone'] })).map(r => [r.phone, r]));
}

// Guest rows never leave the server with the device id.
export const guestOut = g => { if (!g) return g; const { device_fingerprint, ...rest } = g; return rest; };
