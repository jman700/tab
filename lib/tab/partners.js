// ============================================================
// TAB - who is linked to whom. One accepted partner at a time.
// ============================================================
import { sb, ok } from './core.js';

// Accepted partner of `phone`, or null. Server-side only: the phone must never reach the browser.
export async function getPartner(phone) {
  const cols = 'requester_phone, partner_phone';
  const link = ok(await sb().from('partner_links').select(cols).eq('requester_phone', phone).eq('status', 'accepted').maybeSingle())
    || ok(await sb().from('partner_links').select(cols).eq('partner_phone', phone).eq('status', 'accepted').maybeSingle());
  if (!link) return null;
  const other = link.requester_phone === phone ? link.partner_phone : link.requester_phone;
  return ok(await sb().from('users').select('phone, name').eq('phone', other).maybeSingle());
}
