// ============================================================
// TAB - ops: admin panel. Every op needs a session whose user has
// users.is_admin AND the x-tab-admin header matching env TAB_ADMIN_KEY.
// This is the ONLY place users.is_admin can be changed.
// ============================================================
import { sb, ok, pages, selectIn, bad, notFound, str, realPhone } from '../core.js';
import { needAdmin } from '../ctx.js';
import { removeFiles } from '../guide/data.js';
import { newCode, codeText, hashSecret, ensureSecrets, getSecrets } from '../secrets.js';

const nowIso = () => new Date().toISOString();

export async function admin_overview(ctx) {
  await needAdmin(ctx);
  const users = await pages(() => sb().from('users').select('*').order('created_at', { ascending: false }).order('phone'));
  const guests = await pages(() => sb().from('guests').select('phone, name, joined_at').not('phone', 'like', '@%').order('joined_at', { ascending: false }).order('id'));
  // Someone whose account was deleted can still own bills without being on any.
  const owners = await pages(() => sb().from('bills').select('created_by_phone, created_by_name, created_at').order('created_at', { ascending: false }).order('id'));
  for (const b of owners) if (/^\d+$/.test(b.created_by_phone)) guests.push({ phone: b.created_by_phone, name: b.created_by_name, joined_at: b.created_at, owns_bills: true });
  const secrets = await pages(() => sb().from('user_secrets').select('phone, pin_set_at, pin_locked_until, qa_locked_until').order('phone'));
  const by = new Map(secrets.map(s => [s.phone, s])), locked = t => !!t && new Date(t) > new Date();
  return {
    users: users.map(u => {
      const s = by.get(u.phone);
      return { ...u, has_pin: !!s?.pin_set_at, locked: locked(s?.pin_locked_until) || locked(s?.qa_locked_until) };
    }),
    guests,
  };
}

// One-time code: 24 hours for a forgotten PIN, 7 days for someone who never had one. Shown once: only its hash is kept.
// It also lifts a lock on their security questions, which share the code's attempt limit.
export async function admin_pin_reset(ctx, a) {
  await needAdmin(ctx);
  const phone = realPhone(a.phone);
  if (!ok(await sb().from('users').select('phone').eq('phone', phone).maybeSingle())) throw notFound('No account with that number');
  await ensureSecrets(phone);
  const days = (await getSecrets(phone))?.pin_hash ? 1 : 7;
  const code = newCode(), expires_at = new Date(Date.now() + days * 864e5).toISOString();
  ok(await sb().from('user_secrets').update({
    reset_code_hash: await hashSecret(codeText(code)), reset_expires_at: expires_at, qa_fails: 0, qa_locked_until: null, updated_at: nowIso(),
  }).eq('phone', phone));
  return { code, expires_at };
}

export async function admin_user_save(ctx, a) {
  await needAdmin(ctx);
  const phone = realPhone(a.phone);
  const name = str(a.name, { min: 1, max: 100, what: 'name' });
  const venmo = typeof a.venmo_handle === 'string' && a.venmo_handle.trim() ? a.venmo_handle.trim().replace(/^@/, '').slice(0, 100) : null;
  if (typeof a.is_admin !== 'boolean') throw bad('Invalid admin flag');
  // Never let the last admin lock everyone out of the panel by accident.
  if (!a.is_admin) {
    const admins = ok(await sb().from('users').select('phone').eq('is_admin', true)) || [];
    if (admins.length === 1 && admins[0].phone === phone) throw bad('At least one admin is required');
  }
  ok(await sb().from('users').update({ name, venmo_handle: venmo, is_admin: a.is_admin, updated_at: nowIso() }).eq('phone', phone));
  ok(await sb().from('guests').update({ name }).eq('phone', phone));
  return { ok: true };
}

export async function admin_guest_rename(ctx, a) {
  await needAdmin(ctx);
  ok(await sb().from('guests').update({ name: str(a.name, { min: 1, max: 100, what: 'name' }) }).eq('phone', realPhone(a.phone)));
  return { ok: true };
}

export async function admin_user_create(ctx, a) {
  await needAdmin(ctx);
  ok(await sb().from('users').upsert(
    { phone: realPhone(a.phone), name: str(a.name, { min: 1, max: 100, what: 'name' }), updated_at: nowIso() },
    { onConflict: 'phone', ignoreDuplicates: false }
  ));
  return { ok: true };
}

export async function admin_user_delete(ctx, a) {
  await needAdmin(ctx);
  const phone = realPhone(a.phone);
  if (phone === ctx.phone) throw bad('You cannot delete your own account');
  // A visit someone else was at too becomes that person's; only the leaver's own ratings and photos go from it.
  const visits = await selectIn('visits', 'created_by', [phone], { cols: 'id, receipt_paths' });
  const others = (await selectIn('visit_people', 'visit_id', visits.map(v => v.id), { order: ['visit_id', 'phone'] })).filter(p => p.phone !== phone);
  const heir = new Map(others.map(p => [p.visit_id, p.phone]));
  for (const [id, created_by] of heir) ok(await sb().from('visits').update({ created_by }).eq('id', id));
  // Rows go with the account (cascade); photo and receipt files have to be removed by name.
  const solo = visits.filter(v => !heir.has(v.id));
  const photos = [...await selectIn('guide_photos', 'created_by', [phone]), ...await selectIn('guide_photos', 'visit_id', solo.map(v => v.id))];
  ok(await sb().from('users').delete().eq('phone', phone));
  await removeFiles([...new Set([...photos.map(p => p.path), ...solo.flatMap(v => v.receipt_paths || [])])]);
  return { ok: true };
}

export async function admin_guest_delete(ctx, a) {
  await needAdmin(ctx);
  const phone = realPhone(a.phone);
  ok(await sb().from('claims').delete().eq('guest_phone', phone));
  ok(await sb().from('guests').delete().eq('phone', phone));
  return { ok: true };
}

// Bills a person owns / appears on, for the admin profile sheet.
export async function admin_user_bills(ctx, a) {
  await needAdmin(ctx);
  const phone = realPhone(a.phone);
  const owned = await pages(() => sb().from('bills').select('id, name, created_at, status').eq('created_by_phone', phone).order('created_at', { ascending: false }).order('id'));
  const guestRows = await pages(() => sb().from('guests').select('bill_id, joined_at').eq('phone', phone).order('bill_id'));
  const claims = await pages(() => sb().from('claims').select('bill_id, item_id').eq('guest_phone', phone).order('id'));
  const ownedIds = new Set(owned.map(b => b.id));
  const others = [...new Set([...guestRows.map(r => r.bill_id), ...claims.map(r => r.bill_id)])].filter(id => !ownedIds.has(id));
  const guestBills = (await selectIn('bills', 'id', others, { cols: 'id, name, created_at, status' })).sort((x, y) => new Date(y.created_at) - new Date(x.created_at));
  return { owned, guestBills, guestRows, claims };
}
