// ============================================================
// TAB - ops: admin panel. Every op needs a session whose user has
// users.is_admin AND the x-tab-admin header matching env TAB_ADMIN_KEY.
// This is the ONLY place users.is_admin can be changed.
// ============================================================
import { sb, ok, bad, notFound, str, realPhone } from '../core.js';
import { needAdmin } from '../ctx.js';
import { removeFiles } from '../guide/data.js';
import { newCode, codeText, hashSecret, ensureSecrets } from '../secrets.js';

const nowIso = () => new Date().toISOString();

export async function admin_overview(ctx) {
  await needAdmin(ctx);
  const users = ok(await sb().from('users').select('*').order('created_at', { ascending: false })) || [];
  const guests = ok(await sb().from('guests').select('phone, name, joined_at').not('phone', 'like', '@%').order('joined_at', { ascending: false })) || [];
  const secrets = ok(await sb().from('user_secrets').select('phone, pin_set_at, pin_locked_until, qa_locked_until')) || [];
  const by = new Map(secrets.map(s => [s.phone, s])), locked = t => !!t && new Date(t) > new Date();
  return {
    users: users.map(u => {
      const s = by.get(u.phone);
      return { ...u, has_pin: !!s?.pin_set_at, locked: locked(s?.pin_locked_until) || locked(s?.qa_locked_until) };
    }),
    guests,
  };
}

// One-time code for someone who forgot their PIN (or never had one). Shown once: only its hash is kept.
// It also lifts a lock on their security questions, which share the code's attempt limit.
export async function admin_pin_reset(ctx, a) {
  await needAdmin(ctx);
  const phone = realPhone(a.phone);
  if (!ok(await sb().from('users').select('phone').eq('phone', phone).maybeSingle())) throw notFound('No account with that number');
  const code = newCode(), expires_at = new Date(Date.now() + 24 * 3600 * 1000).toISOString();
  await ensureSecrets(phone);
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
  // Their guide rows go with the account (cascade); the photo and receipt files have to be removed by name.
  const photos = ok(await sb().from('guide_photos').select('path').eq('created_by', phone)) || [];
  const visits = ok(await sb().from('visits').select('id, receipt_paths').eq('created_by', phone)) || [];
  const onVisits = [];
  for (let i = 0; i < visits.length; i += 100) onVisits.push(...(ok(await sb().from('guide_photos').select('path').in('visit_id', visits.slice(i, i + 100).map(v => v.id))) || []));
  ok(await sb().from('users').delete().eq('phone', phone));
  await removeFiles([...new Set([...photos, ...onVisits].map(p => p.path).concat(visits.flatMap(v => v.receipt_paths || [])))]);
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
  const owned = ok(await sb().from('bills').select('id, name, created_at, status').eq('created_by_phone', phone).order('created_at', { ascending: false })) || [];
  const guestRows = ok(await sb().from('guests').select('bill_id, joined_at').eq('phone', phone)) || [];
  const claims = ok(await sb().from('claims').select('bill_id, item_id').eq('guest_phone', phone)) || [];
  const ownedIds = new Set(owned.map(b => b.id));
  const others = [...new Set([...guestRows.map(r => r.bill_id), ...claims.map(r => r.bill_id)])].filter(id => !ownedIds.has(id));
  const guestBills = others.length
    ? ok(await sb().from('bills').select('id, name, created_at, status').in('id', others.slice(0, 200)).order('created_at', { ascending: false })) || []
    : [];
  return { owned, guestBills, guestRows, claims };
}
