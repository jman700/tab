// ============================================================
// TAB - op router. POST /api/tab  { op, ...args }
// Responses: 200 { data } | 4xx/5xx { error: { code, message } }
// ============================================================
import { ApiError, bad } from './core.js';
import { makeCtx } from './ctx.js';
import * as session from './ops/session.js';
import * as bills from './ops/bills.js';
import * as groups from './ops/groups.js';
import * as admin from './ops/admin.js';
import * as partners from './ops/partners.js';
import * as guide from './ops/guide.js';
import * as share from './ops/share.js';

// Callable without a session (needed before login / from a share link).
const PUBLIC_OPS = new Set(['session_login', 'session_resume', 'session_pick', 'bill_peek', 'group_recap', 'share_view']);

const OPS = {};
for (const mod of [session, bills, groups, admin, partners, guide, share]) {
  for (const [name, fn] of Object.entries(mod)) if (typeof fn === 'function') OPS[name] = fn;
}

export const opNames = () => Object.keys(OPS);

export async function handleOp(req) {
  const body = req.body && typeof req.body === 'object' ? req.body : {};
  const op = typeof body.op === 'string' ? body.op : '';
  const fn = Object.prototype.hasOwnProperty.call(OPS, op) ? OPS[op] : null;
  if (!fn) throw bad('Unknown operation', 'unknown_op');
  const ctx = makeCtx(req);
  // Non-public ops always need a valid session; each op then enforces its own relationship checks.
  if (!PUBLIC_OPS.has(op) && !ctx.phone) {
    throw new ApiError(401, 'unauthenticated', ctx.hadToken ? 'Session expired' : 'Sign in required');
  }
  return await fn(ctx, body);
}
