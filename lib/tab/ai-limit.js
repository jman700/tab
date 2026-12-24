// ============================================================
// TAB - daily limits on the paid AI (tab.ai_take, tab.ai_usage). Call it right BEFORE each paid request.
// Returns null when the call may go ahead, or { status, error } to send back. If counting fails, the call is refused.
// ============================================================
import { sb, ok } from './core.js';

const LIMITS = {
  receipt: { account: 40, app: 300, mine: 'You have scanned 40 receipts today, which is the limit. Add the items by hand, or scan again tomorrow.',
    all: 'Tab has reached its limit of receipt scans for today. Add the items by hand, or scan again tomorrow.' },
  expense: { account: 100, app: 1000, mine: 'You have used this 100 times today, which is the limit. Fill in the form instead, or try again tomorrow.',
    all: 'Tab has reached its limit for reading sentences today. Fill in the form instead, or try again tomorrow.' },
};

export async function takeAiCall(phone, kind) {
  const l = LIMITS[kind];
  let result;
  try { result = ok(await sb().rpc('ai_take', { p_phone: phone, p_kind: kind, p_account_max: l.account, p_app_max: l.app }))[0]?.result; }
  catch (e) { console.error('[tab] AI limit check failed', e.message); }
  if (result === 'ok') return null;
  if (result === 'account') return { status: 429, error: l.mine };
  if (result === 'app') return { status: 429, error: l.all };
  return { status: 503, error: 'This is not available right now. Enter it by hand, or try again in a few minutes.' };
}
