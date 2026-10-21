// ============================================================
// TAB - ops: sessions, profile, people search.
// ============================================================
import { sb, ok, bad, notFound, str, uuid, realPhone, phoneOrPlaceholder, normalizePhone, mintToken } from '../core.js';
import { needUser, needRealUser, getBill, isAdmin } from '../ctx.js';

const nowIso = () => new Date().toISOString();

// Sign in with name + phone (the app's identity model: the phone number).
// Upserts the profile row and refreshes the device id / display name on open bills.
export async function session_login(ctx, a) {
  const name  = str(a.name, { min: 1, max: 100, what: 'name' });
  const phone = realPhone(a.phone, 'phone');
  const fp    = typeof a.fingerprint === 'string' ? a.fingerprint.slice(0, 80) : null;

  ok(await sb().from('users').upsert({ phone, name, updated_at: nowIso() }, { onConflict: 'phone', ignoreDuplicates: false }));

  const rows = ok(await sb().from('guests').select('id, bill_id').eq('phone', phone)) || [];
  if (rows.length) {
    if (fp) ok(await sb().from('guests').update({ device_fingerprint: fp }).eq('phone', phone));
    // Rename only on OPEN bills - closed bills are historical records.
    const billIds = [...new Set(rows.map(r => r.bill_id))];
    const open = ok(await sb().from('bills').select('id').in('id', billIds).neq('status', 'closed')) || [];
    const openIds = open.map(b => b.id);
    if (openIds.length) ok(await sb().from('guests').update({ name }).eq('phone', phone).in('bill_id', openIds));
  }
  return { token: mintToken(phone), user: { name, phone } };
}

// A browser that already has a stored identity but no token yet (existing sessions,
// expired token). No DB writes. Same trust as before: the phone the browser asserts.
export async function session_resume(ctx, a) {
  const phone = phoneOrPlaceholder(a.phone, 'phone');
  if (phone.startsWith('@') && !phone.startsWith('@guest_')) throw bad('Invalid phone');
  const name = typeof a.name === 'string' ? a.name.trim().slice(0, 100) : '';
  return { token: mintToken(phone), user: { name, phone } };
}

// Zero-login picker: link holder picks a guest on the bill; the phone never reaches the browser
// before this point.
export async function session_pick(ctx, a) {
  const billId = uuid(a.bill_id, 'bill id');
  const guest = ok(await sb().from('guests').select('id, name, phone').eq('id', uuid(a.guest_id, 'guest id')).eq('bill_id', billId).maybeSingle());
  if (!guest) throw notFound('Guest not found');
  return { token: mintToken(guest.phone), user: { name: guest.name, phone: guest.phone } };
}

// What someone with only the share link may see before joining: bill name + guest names.
export async function bill_peek(ctx, a) {
  const bill = await getBill(a.id, 'id, name, status, created_by_name');
  const guests = ok(await sb().from('guests').select('id, name').eq('bill_id', bill.id).order('joined_at')) || [];
  return { bill, guests };
}

export async function me(ctx) {
  needUser(ctx);
  if (ctx.phone.startsWith('@')) return { phone: ctx.phone, is_admin: false, profile: null };
  const u = ok(await sb().from('users').select('name, venmo_handle, payment_methods, is_admin').eq('phone', ctx.phone).maybeSingle());
  return {
    phone: ctx.phone,
    is_admin: !!u?.is_admin,
    admin_unlocked: u?.is_admin ? await isAdmin(ctx) : false,
    profile: u ? { name: u.name, venmo_handle: u.venmo_handle, payment_methods: u.payment_methods } : null,
  };
}

const METHOD_TYPES = new Set(['venmo', 'cashapp', 'paypal', 'zelle', 'applepay']);

// Profile page. Only the caller's own row; is_admin is never writable here.
export async function profile_save(ctx, a) {
  const phone = needRealUser(ctx);
  const name  = str(a.name, { min: 1, max: 100, what: 'name' });
  const methods = (Array.isArray(a.payment_methods) ? a.payment_methods : [])
    .slice(0, 10)
    .map(m => {
      const type = String(m?.type || '');
      let handle = String(m?.handle || '').trim().slice(0, 100);
      if (type === 'venmo') handle = handle.replace(/^@/, '');
      if (type === 'cashapp') handle = handle.replace(/^\$/, '');
      return { type, handle };
    })
    .filter(m => METHOD_TYPES.has(m.type) && m.handle);
  const venmo = methods.find(m => m.type === 'venmo')?.handle || null;
  ok(await sb().from('users').upsert(
    { phone, name, venmo_handle: venmo, payment_methods: methods, updated_at: nowIso() },
    { onConflict: 'phone' }
  ));
  ok(await sb().from('guests').update({ name }).eq('phone', phone));
  return { ok: true };
}

// Autocomplete for adding people. Name search only covers people you already share a bill or
// group with; an exact phone lookup returns that one account (name + phone you typed).
export async function users_search(ctx, a) {
  const me_ = needRealUser(ctx);
  if (typeof a.phone === 'string' && a.phone) {
    const phone = normalizePhone(a.phone);
    if (phone.length < 10 || phone.length > 15) return [];
    const r = ok(await sb().from('users').select('name, phone').eq('phone', phone).limit(1));
    return r || [];
  }
  const q = typeof a.q === 'string' ? a.q.trim().slice(0, 60) : '';
  if (q.length < 2) return [];

  const mine = ok(await sb().from('guests').select('bill_id').eq('phone', me_)) || [];
  const owned = ok(await sb().from('bills').select('id').eq('created_by_phone', me_)) || [];
  const billIds = [...new Set([...mine.map(r => r.bill_id), ...owned.map(r => r.id)])].slice(0, 500);
  const myGroups = ok(await sb().from('group_members').select('group_id').eq('phone', me_)) || [];
  const groupIds = myGroups.map(r => r.group_id).slice(0, 200);

  const phones = new Set();
  if (billIds.length) {
    const g = ok(await sb().from('guests').select('phone').in('bill_id', billIds).limit(3000)) || [];
    g.forEach(r => phones.add(r.phone));
  }
  if (groupIds.length) {
    const m = ok(await sb().from('group_members').select('phone').in('group_id', groupIds).limit(3000)) || [];
    m.forEach(r => phones.add(r.phone));
  }
  const list = [...phones].filter(p => p && !p.startsWith('@')).slice(0, 1000);
  if (!list.length) return [];
  const like = '%' + q.replace(/[\\%_]/g, c => '\\' + c) + '%';
  const rows = ok(await sb().from('users').select('name, phone').in('phone', list).ilike('name', like).order('name').limit(5));
  return rows || [];
}
