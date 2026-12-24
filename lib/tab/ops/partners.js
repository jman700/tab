// ============================================================
// TAB - ops: linking with a partner. Names only, never a phone number. One exception: a request you received shows the
// last 4 digits of the asker's number, because anybody can call themselves by your partner's name.
// ============================================================
import { sb, ok, bad, conflict, notFound, uuid, realPhone } from '../core.js';
import { needRealUser } from '../ctx.js';
import { getPartner } from '../partners.js';

const MAX_PENDING = 3;
const COLS = 'id, requester_phone, partner_phone, status, accepted_at';
// Both numbers are checked digits (session token / realPhone), so they are safe inside a filter string.
const linksOf = async (...phones) => ok(await sb().from('partner_links').select(COLS)
  .or(phones.flatMap(p => [`requester_phone.eq.${p}`, `partner_phone.eq.${p}`]).join(','))) || [];

export async function partner_get(ctx) {
  const me = needRealUser(ctx), links = await linksOf(me);
  const otherOf = l => (l.requester_phone === me ? l.partner_phone : l.requester_phone);
  const users = links.length ? ok(await sb().from('users').select('phone, name').in('phone', links.map(otherOf))) || [] : [];
  const nameOf = l => users.find(u => u.phone === otherOf(l))?.name || 'Someone';
  const linked = links.find(l => l.status === 'accepted'), pending = links.filter(l => l.status === 'pending');
  const list = mine => pending.filter(l => (l.requester_phone === me) === mine).map(l => ({ id: l.id, name: nameOf(l) }));
  const incoming = list(false).map(r => ({ ...r, last4: pending.find(l => l.id === r.id).requester_phone.slice(-4) }));
  return { partner: linked ? { name: nameOf(linked), since: linked.accepted_at } : null, incoming, outgoing: list(true) };
}

// The answer is the same whether or not that number has an account, or a partner already.
export async function partner_request(ctx, a) {
  const me = needRealUser(ctx), other = realPhone(a.phone, 'phone number');
  if (other === me) throw bad('That is your own number. Enter your partner\'s.');
  const mine = await linksOf(me);
  if (mine.some(l => l.status === 'accepted')) throw conflict('You already have a partner. Unlink first to choose someone else.', 'already_linked');
  const between = mine.find(l => l.requester_phone === other || l.partner_phone === other);
  if (between) { // they asked first: asking back is a yes
    if (between.partner_phone === me) await accept(between);
    return { ok: true };
  }
  if (mine.filter(l => l.requester_phone === me).length >= MAX_PENDING) {
    throw conflict(`You have ${MAX_PENDING} requests waiting. Cancel one to send another.`, 'too_many_requests');
  }
  const user = ok(await sb().from('users').select('phone').eq('phone', other).maybeSingle());
  if (!user || await getPartner(other)) return { ok: true };
  const ins = await sb().from('partner_links').insert({ requester_phone: me, partner_phone: other });
  if (ins.error?.code === '23505') { // both asked at the same moment
    const now = (await linksOf(me)).find(l => l.requester_phone === other && l.status === 'pending');
    if (now) await accept(now);
  } else ok(ins);
  return { ok: true };
}

// accept: true / false. The person who asked may only cancel (false).
export async function partner_answer(ctx, a) {
  const me = needRealUser(ctx);
  const link = ok(await sb().from('partner_links').select(COLS).eq('id', uuid(a.id, 'request')).eq('status', 'pending').maybeSingle());
  if (!link || (link.partner_phone !== me && link.requester_phone !== me)) throw notFound('That request is no longer there.');
  if (a.accept !== true) ok(await sb().from('partner_links').delete().eq('id', link.id).eq('status', 'pending'));
  else if (link.partner_phone !== me) throw notFound('That request is no longer there.');
  else await accept(link);
  return { ok: true };
}

export async function partner_unlink(ctx) {
  const me = needRealUser(ctx);
  for (const l of await linksOf(me)) if (l.status === 'accepted') ok(await sb().from('partner_links').delete().eq('id', l.id));
  return { ok: true };
}

async function accept(link) {
  const pair = [link.requester_phone, link.partner_phone], taken = () => conflict('One of you already has a partner in Tab.', 'already_linked');
  const linked = async () => (await linksOf(...pair)).filter(l => l.status === 'accepted');
  if ((await linked()).length) throw taken();
  const res = await sb().from('partner_links').update({ status: 'accepted', accepted_at: new Date().toISOString() }).eq('id', link.id).eq('status', 'pending').select('id');
  if (res.error?.code === '23505') throw taken();
  if (!ok(res).length) throw notFound('That request is no longer there.');
  // The indexes stop most double links; this catches one person accepted as asker here and as answerer elsewhere.
  if ((await linked()).length > 1) {
    ok(await sb().from('partner_links').update({ status: 'pending', accepted_at: null }).eq('id', link.id));
    throw taken();
  }
  const left = (await linksOf(...pair)).filter(l => l.status === 'pending').map(l => l.id);
  if (left.length) ok(await sb().from('partner_links').delete().in('id', left).eq('status', 'pending'));
}
