// ============================================================
// TAB - op router. POST /api/tab  { op, ...args }
// Responses: 200 { data } | 4xx/5xx { error: { code, message } }
// ============================================================
import { ApiError, bad, forbidden, sb, ok, isUuid, isStorable } from './core.js';
import { loadCtx } from './ctx.js';
import * as session from './ops/session.js';
import * as bills from './ops/bills.js';
import * as groups from './ops/groups.js';
import * as admin from './ops/admin.js';
import * as partners from './ops/partners.js';
import * as guide from './ops/guide.js';
import * as share from './ops/share.js';
import * as tonight from './ops/tonight.js';
import * as insights from './ops/insights.js';

// Callable without a session (needed before login / from a share link).
const PUBLIC_OPS = new Set([
  'session_check', 'session_login', 'session_signup', 'session_resume', 'session_guest', 'session_pick',
  'questions_list', 'pin_questions', 'pin_reset', 'bill_peek', 'group_recap', 'share_view',
]);

// The only ops open to someone who joined from a bill link without signing in, each with how to find the bill it touches.
// Anything not listed is refused, so a new op is closed to them until it is added here.
const billOfRow = (table, key) => async a =>
  isUuid(a[key]) ? ok(await sb().from(table).select('bill_id').eq('id', a[key]).maybeSingle())?.bill_id : undefined;
const BILL_OPS = {
  bill_load:     a => a.id,
  bill_join:     a => a.id,
  bill_profiles: a => a.id,
  claim_add:     a => a.bill_id,
  activity_add:  a => a.bill_id,
  activity_list: a => a.bill_id,
  claim_remove:  billOfRow('claims', 'claim_id'),
  guest_update:  billOfRow('guests', 'guest_id'),
  item_edit:     billOfRow('items', 'item_id'),
};
async function runBillScoped(ctx, op, fn, body) {
  if (op === 'me') return await fn(ctx, body); // answers with no profile for these sessions
  if (!Object.hasOwn(BILL_OPS, op)) throw forbidden('Sign in with your phone number to do that', 'needs_account');
  const billId = await BILL_OPS[op](body);
  if (op === 'claim_remove' && !billId && isUuid(body.claim_id)) return { ok: true }; // already gone
  if (String(billId).toLowerCase() !== ctx.billScope) throw forbidden('This link only works for its own bill', 'wrong_bill');
  // Picking a name proves nothing about whose device this is, so the device id is never recorded.
  const out = await fn(ctx, { ...body, fingerprint: undefined, group_id: undefined });
  if (out?.bill) out.bill = { ...out.bill, group_id: null, group_participants: [] }; // the group belongs to signed-in members
  return out;
}

const OPS = {};
for (const mod of [session, bills, groups, admin, partners, guide, share, tonight, insights]) {
  for (const [name, fn] of Object.entries(mod)) if (typeof fn === 'function') OPS[name] = fn;
}

// Checked once for every op, however deep the text sits (device ids, activity details, ...).
function allStorable(body) {
  const todo = [body];
  while (todo.length) {
    const v = todo.pop();
    if (typeof v === 'string') { if (!isStorable(v)) return false; }
    else if (v && typeof v === 'object') for (const [k, x] of Object.entries(v)) todo.push(k, x);
  }
  return true;
}

export const opNames = () => Object.keys(OPS);

export async function handleOp(req) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const op = typeof body.op === 'string' ? body.op : '';
  const fn = Object.prototype.hasOwnProperty.call(OPS, op) ? OPS[op] : null;
  if (!fn) throw bad('Unknown operation', 'unknown_op');
  if (!allStorable(body)) throw bad('That text has characters Tab cannot save.');
  const ctx = await loadCtx(req);
  // Non-public ops always need a valid session; each op then enforces its own relationship checks.
  if (PUBLIC_OPS.has(op)) return await fn(ctx.billScope ? { ...ctx, phone: null, billScope: null } : ctx, body);
  if (!ctx.phone) throw new ApiError(401, 'unauthenticated', ctx.hadToken ? 'Please sign in again' : 'Sign in required');
  if (ctx.billScope) return await runBillScoped(ctx, op, fn, body);
  return await fn(ctx, body);
}
