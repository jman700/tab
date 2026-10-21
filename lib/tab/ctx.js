// ============================================================
// TAB - per-request context + authorization helpers.
// ============================================================
import { sb, ok, ApiError, unauth, forbidden, notFound, uuid, verifyToken, safeEqual } from './core.js';

export function makeCtx(req) {
  const auth = String(req.headers['authorization'] || '');
  const tok  = auth.startsWith('Bearer ') ? auth.slice(7).trim() : '';
  return {
    req,
    phone: tok ? verifyToken(tok) : null,
    hadToken: !!tok,
    adminHeader: String(req.headers['x-tab-admin'] || ''),
    _admin: undefined,
  };
}

export function needUser(ctx) {
  if (!ctx.phone) throw unauth(ctx.hadToken ? 'Session expired' : 'Sign in required');
  return ctx.phone;
}
// Account-level ops are for real phone numbers, not kiosk placeholders.
export function needRealUser(ctx) {
  needUser(ctx);
  if (ctx.phone.startsWith('@')) throw forbidden('Sign in with your phone number to do that', 'needs_account');
  return ctx.phone;
}

// Admin = session phone has users.is_admin AND the x-tab-admin header matches env TAB_ADMIN_KEY.
// Fails closed when the env var is not set.
export async function isAdmin(ctx) {
  if (ctx._admin !== undefined) return ctx._admin;
  const key = process.env.TAB_ADMIN_KEY || '';
  let yes = false;
  if (key && ctx.phone && !ctx.phone.startsWith('@') && safeEqual(ctx.adminHeader, key)) {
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
  return ctx.phone === bill.created_by_phone || await isAdmin(ctx);
}
export async function needBillOwner(ctx, bill) {
  needUser(ctx);
  if (!(await isBillOwner(ctx, bill))) throw forbidden('Only the bill owner can do that', 'not_owner');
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
  if (!(await isGroupMember(groupId, ctx.phone))) throw forbidden('Not a member of this group', 'not_member');
}
export async function needGroupCreator(ctx, group) {
  needUser(ctx);
  if (ctx.phone !== group.created_by && !(await isAdmin(ctx))) throw forbidden('Only the group owner can do that', 'not_owner');
}

// Phones a profile lookup may reveal for a bill: owner, guests, payers.
export async function billPhoneSet(bill) {
  const guests = ok(await sb().from('guests').select('phone').eq('bill_id', bill.id));
  const set = new Set((guests || []).map(g => g.phone));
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
  const rows = ok(await sb().from('users').select(PROFILE_COLS).in('phone', list));
  return Object.fromEntries((rows || []).map(r => [r.phone, r]));
}

// Guest rows never leave the server with the device id.
export const guestOut = g => { if (!g) return g; const { device_fingerprint, ...rest } = g; return rest; };
