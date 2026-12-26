// ============================================================
// TAB - ops: bills, items, guests, claims, receipts, activity.
//
// Authority model (see docs/security-model.md):
//   - holder of the bill UUID (the share link) + a session may read the bill and join it;
//   - guests may change their own claims / confirmation / party size;
//   - only the owner (created_by_phone) or an unlocked admin may do the rest.
// ============================================================
import crypto from 'node:crypto';
import { ApiError, sb, ok, pages, selectIn, bad, conflict, forbidden, notFound, str, num, uuid, isUuid, normalizePhone, phoneOrPlaceholder, randomPlaceholder } from '../core.js';
import {
  needUser, needRealUser, getBill, isBillOwner, needBillOwner, getGuestByPhone, billPhoneSet,
  profilesFor, guestOut, isGroupMember, getGroup, needGroupMember,
} from '../ctx.js';
import { BUCKET, sign, cleanPaths, signedUpload, removeFolder } from '../storage.js';
import { notifyBill, notifyGroup } from '../realtime.js';

const LOCKED = {
  bill_not_found: () => notFound('Bill not found', 'bill_not_found'),
  bill_closed:    () => conflict('This bill is closed. The owner can reopen it.', 'bill_closed'),
  group_closed:   () => conflict('This bill is in a finalized group. Reopen the group to change it.', 'group_closed'),
};
// Runs a database function that locks the bill while it checks and writes, so nothing lands after a close or finalize.
async function locked(fn, args) {
  const [r] = ok(await sb().rpc(fn, args));
  if (LOCKED[r.result]) throw LOCKED[r.result]();
  return r;
}

// The database does not have this column or function yet (the code went live before its migration).
const MISSING = new Set(['PGRST202', 'PGRST204', '42703', '42883']);
const isMissing = error => !!error && MISSING.has(error.code);
const notReady = () => new ApiError(503, 'not_ready', 'Not available yet. Try again in a minute.');
// Like locked(), for functions from a migration that may not be applied yet.
async function lockedNew(fn, args) {
  const res = await sb().rpc(fn, args);
  if (isMissing(res.error)) throw notReady();
  const [r] = ok(res);
  if (LOCKED[r.result]) throw LOCKED[r.result]();
  return r;
}

// A finalized group is settled: nothing on its bills may change any more.
async function inFinalizedGroup(bill) {
  if (!bill.group_id) return false;
  const g = ok(await sb().from('groups').select('closed_at').eq('id', bill.group_id).maybeSingle());
  return !!g?.closed_at;
}
async function needGroupOpen(bill) {
  if (await inFinalizedGroup(bill)) throw LOCKED.group_closed();
}
async function needOpen(bill) {
  if (bill.status === 'closed') throw LOCKED.bill_closed();
  await needGroupOpen(bill);
}

// Bill row as the browser sees it: receipt paths -> short-lived signed URLs (own prefix only).
// The group link is only shown to members of that group (the group id is a read key for its public recap).
async function shapeBill(bill, ctx) {
  const paths = (Array.isArray(bill.receipt_urls) ? bill.receipt_urls : []);
  const urls  = await sign(cleanPaths(paths, `${bill.id}/`));
  const out = { ...bill, receipt_urls: urls.filter(Boolean), group_finalized: await inFinalizedGroup(bill) };
  if (bill.group_id && !(await isGroupMember(bill.group_id, ctx.phone))) { out.group_id = null; out.group_participants = []; }
  return out;
}

// ── Dashboard ───────────────────────────────────────────────
export async function bills_mine(ctx) {
  const phone = needRealUser(ctx);
  const owned = await pages(() => sb().from('bills').select('*').eq('created_by_phone', phone).is('group_id', null).order('id'));
  const guestRows = await pages(() => sb().from('guests').select('bill_id').eq('phone', phone).order('bill_id'));
  const ownedIds = new Set(owned.map(b => b.id));
  const foreign = [...new Set(guestRows.map(r => r.bill_id))].filter(id => !ownedIds.has(id));
  const joined = foreign.length ? (await selectIn('bills', 'id', foreign)).filter(b => !b.group_id) : [];
  const bills = [...owned, ...joined].sort((a, b) => new Date(b.created_at) - new Date(a.created_at));
  const ids = bills.map(b => b.id);
  const [claims, items, guests] = ids.length
    ? await Promise.all([selectIn('claims', 'bill_id', ids), selectIn('items', 'bill_id', ids, { order: ['position', 'id'] }), selectIn('guests', 'bill_id', ids, { order: ['joined_at', 'id'] })])
    : [[], [], []];
  const by = (rows) => rows.reduce((m, r) => ((m[r.bill_id] ||= []).push(r), m), {});
  const c = by(claims), i = by(items), g = by(guests);
  return bills.map(b => ({
    ...b, receipt_urls: [], _owned: ownedIds.has(b.id),
    claims: c[b.id] || [], items: i[b.id] || [], guests: (g[b.id] || []).map(guestOut),
  }));
}

// ── Bill page ───────────────────────────────────────────────
export async function bill_load(ctx, a) {
  needUser(ctx);
  // For the edit page: what it is about to show, read first so a change made meanwhile is noticed when it saves.
  const rev = a.for_edit ? ok(await sb().rpc('bill_rev', { p_bill: uuid(a.id, 'bill id') }))[0]?.rev : undefined;
  const bill = await getBill(a.id);
  const parts = Array.isArray(a.parts) && a.parts.length ? a.parts : ['bill', 'items', 'guests', 'claims'];
  const out = { rev };
  const payerPhones = [bill.created_by_phone, bill.paid_by_phone, ...(Array.isArray(bill.payers) ? bill.payers.map(p => p?.phone) : [])];
  await Promise.all([
    parts.includes('bill') && shapeBill(bill, ctx).then(x => { out.bill = x; }),
    parts.includes('items') && pages(() => sb().from('items').select('*').eq('bill_id', bill.id).order('position').order('id')).then(x => { out.items = x; }),
    parts.includes('guests') && pages(() => sb().from('guests').select('*').eq('bill_id', bill.id).order('joined_at').order('id')).then(x => { out.guests = x.map(guestOut); }),
    parts.includes('claims') && pages(() => sb().from('claims').select('*').eq('bill_id', bill.id).order('id')).then(x => { out.claims = x; }),
    (parts.includes('bill') || a.profiles) && profilesFor(payerPhones).then(x => { out.profiles = x; }),
  ]);
  return out;
}

export async function bill_profiles(ctx, a) {
  needUser(ctx);
  const bill = await getBill(a.id);
  const allowed = await billPhoneSet(bill);
  const wanted = (Array.isArray(a.phones) ? a.phones : []).filter(p => typeof p === 'string' && allowed.has(p)).slice(0, 50);
  return await profilesFor(wanted);
}

// Visiting the share link joins you as a guest (unless the bill is closed).
export async function bill_join(ctx, a) {
  const phone = needUser(ctx);
  const bill  = await getBill(a.id);
  // Someone who only picked a name on this bill never marks the device as theirs.
  const fp    = typeof a.fingerprint === 'string' && !ctx.billScope ? a.fingerprint.slice(0, 80) : null;
  const existing = await getGuestByPhone(bill.id, phone);
  if (existing) {
    if (fp && existing.device_fingerprint !== fp) ok(await sb().from('guests').update({ device_fingerprint: fp }).eq('id', existing.id));
    return { guest: guestOut(existing), created: false };
  }
  if (bill.status === 'closed' || await inFinalizedGroup(bill)) return { guest: null, created: false };
  const name = str(a.name, { min: 1, max: 120, what: 'name' });
  const ins = await sb().from('guests').insert({ bill_id: bill.id, name, phone, device_fingerprint: fp }).select().single();
  if (ins.error) {
    // Lost a join race (two tabs) - the row exists now.
    const again = await getGuestByPhone(bill.id, phone);
    if (again) return { guest: guestOut(again), created: false };
    ok(ins);
  }
  await notifyBill(bill.id, ['guests']);
  return { guest: guestOut(ins.data), created: true };
}

// ── Create / edit (setup page) ──────────────────────────────
// Prices go up to a billion (rupiah, pesos). Columns are plain numeric, so totals have room to spare.
const MAX_PRICE = 1e9, MAX_TOTAL = 1e15, MAX_PHOTOS = 20;
function billFields(a) {
  const taxItems = (Array.isArray(a.tax_items) ? a.tax_items : []).slice(0, 20).map(t => ({
    label: str(String(t?.label ?? 'Tax'), { max: 80, what: 'tax label' }) || 'Tax',
    amount: num(t?.amount, { min: 0, max: 1e9, what: 'tax amount', def: 0 }),
    ...(t?.kind === 'fee' || t?.kind === 'tax' ? { kind: t.kind } : {}),
  }));
  const tip_fixed_amount = num(a.tip_fixed_amount, { min: 0, max: MAX_PRICE, def: 0, what: 'tip' });
  return {
    name:            str(a.name, { min: 1, max: 200, what: 'bill name' }),
    currency:        typeof a.currency === 'string' && /^[A-Z]{3}$/.test(a.currency) ? a.currency : 'USD',
    // With a fixed tip the percentage is only informative, and on a small bill it can be any size.
    tip_percentage:  tip_fixed_amount > 0 ? Math.min(Math.max(Number(a.tip_percentage) || 0, 0), MAX_PRICE) : num(a.tip_percentage, { min: 0, max: 10000, def: 0, what: 'tip' }),
    tip_split_type:  a.tip_split_type === 'equal' ? 'equal' : 'proportional',
    tip_fixed_amount,
    tip_usd_amount:  num(a.tip_usd_amount, { min: 0, max: 1e9, def: 0, what: 'tip' }),
    subtotal:        num(a.subtotal, { min: -MAX_TOTAL, max: MAX_TOTAL, def: 0, what: 'subtotal' }),
    tax_amount:      num(a.tax_amount, { min: 0, max: MAX_TOTAL, def: 0, what: 'tax' }),
    tax_items:       taxItems,
    tax_included:    !!a.tax_included,
    discount_amount: num(a.discount_amount, { min: 0, max: MAX_TOTAL, def: 0, what: 'discount' }),
    grand_total:     num(a.grand_total, { min: -MAX_TOTAL, max: MAX_TOTAL, def: 0, what: 'total' }),
  };
}
function itemFields(it, idx) {
  return {
    name:     str(typeof it?.name === 'string' && it.name.trim() ? it.name : 'Unnamed Item', { max: 200, what: 'item name' }),
    price:    num(it?.price, { min: -MAX_PRICE, max: MAX_PRICE, what: 'price' }),
    quantity: Math.round(num(it?.quantity, { min: 1, max: 999, def: 1, what: 'quantity' })),
    note:     typeof it?.note === 'string' && it.note.trim() ? it.note.trim().slice(0, 500) : null,
    position: idx,
    discount: num(it?.discount, { min: 0, max: MAX_PRICE, def: 0, what: 'discount' }),
  };
}

export async function bill_save(ctx, a) {
  const phone = needRealUser(ctx);
  const id = uuid(a.id, 'bill id');
  // Everything is checked before the first write.
  const fields = billFields(a);
  if (!Array.isArray(a.items) || a.items.length === 0 || a.items.length > 300) throw bad('Add at least one item');
  const used = new Set();
  const items = a.items.map((it, i) => {
    const own = isUuid(it?.id) ? it.id.toLowerCase() : null, fresh = own && !used.has(own);
    if (fresh) used.add(own);
    return { id: fresh ? own : null, ...itemFields(it, i) };
  });
  const receipts = [...new Set(cleanPaths(a.receipt_urls, `${id}/`))];
  if (receipts.length > MAX_PHOTOS) throw bad(`A bill can have ${MAX_PHOTOS} photos. Remove some first.`);
  const existing = ok(await sb().from('bills').select('id, created_by_phone, group_id').eq('id', id).maybeSingle());

  // ── Edit ──
  if (existing) {
    if (!a.edit) throw conflict('Bill already exists');
    await needBillOwner(ctx, existing);
    // rev, seen_claims and seen_receipts say what the page had loaded, so an old tab cannot undo what others did since.
    if (typeof a.rev !== 'string') throw bad('This page is out of date. Reload it, then make your change again.');
    const r = await locked('bill_edit', {
      p_id: id, p_bill: { ...fields, receipt_urls: receipts }, p_items: items, p_rev: a.rev,
      p_seen_claims: (Array.isArray(a.seen_claims) ? a.seen_claims : []).filter(isUuid), p_seen_receipts: cleanPaths(a.seen_receipts, `${id}/`),
    });
    if (r.result === 'changed') throw conflict('This bill was changed somewhere else after you opened it.', 'bill_changed');
    if (r.result === 'claimed') throw conflict(`Someone claimed "${r.detail}" after you opened this bill.`, 'bill_changed');
    if (r.dropped?.length) await sb().storage.from(BUCKET).remove(r.dropped);
    await notifyBill(id, ['bill', 'items', 'claims', 'guests']); // guests: a changed item takes back "confirmed"
    if (existing.group_id) await notifyGroup(existing.group_id, ['bills']);
    return { id };
  }

  // ── Create ──
  await needUnusedId(id);
  if (a.edit) throw notFound('Bill not found', 'bill_not_found');
  const ownerName = str(a.owner_name, { min: 1, max: 120, what: 'name' });
  let groupId = null, participants = [];
  if (a.group_id) {
    groupId = uuid(a.group_id, 'group id');
    if ((await getGroup(groupId)).closed_at) throw conflict('This group is finalized', 'group_closed');
    if (!(await isGroupMember(groupId, phone))) throw forbidden('Not a member of that group', 'not_member');
    participants = (Array.isArray(a.group_participants) ? a.group_participants : [])
      .filter(p => typeof p === 'string').slice(0, 100);
  }
  const made = await sb().rpc('bill_create', {
    p_bill: { id, ...fields, receipt_urls: receipts, created_by_phone: phone, created_by_name: ownerName, group_id: groupId, group_participants: participants },
    p_items: items, p_fingerprint: typeof a.fingerprint === 'string' ? a.fingerprint.slice(0, 80) : null,
  });
  if (made.error?.code === 'TB410') throw deleted();
  if (ok(made)[0].result === 'conflict') throw conflict('Bill already exists');
  if (groupId) await notifyGroup(groupId, ['bills']);
  return { id };
}

// The browser picks a new bill's id. One that belonged to a deleted bill stays dead, so an old link never opens a new bill.
const deleted = () => conflict('This bill was deleted.', 'bill_deleted');
async function needUnusedId(id) {
  if (ok(await sb().from('deleted_bills').select('id').eq('id', id).maybeSingle())) throw deleted();
}

// ── Owner actions ───────────────────────────────────────────
export async function bill_status(ctx, a) {
  const bill = await getBill(a.id);
  await needBillOwner(ctx, bill);
  if (a.status !== 'active' && a.status !== 'closed') throw bad('Invalid status');
  if (a.status === 'active') await needGroupOpen(bill);
  const patch = a.status === 'closed' ? { status: 'closed', closed_at: new Date().toISOString() } : { status: 'active', closed_at: null };
  ok(await sb().from('bills').update(patch).eq('id', bill.id));
  await notifyBill(bill.id, ['bill']);
  if (bill.group_id) await notifyGroup(bill.group_id, ['bills']);
  return patch;
}

export async function bill_payers(ctx, a) {
  const bill = await getBill(a.id);
  await needBillOwner(ctx, bill);
  if (!Array.isArray(a.payers) || a.payers.length > 30) throw bad('Invalid payers');
  await needGroupOpen(bill);
  // A row without a person is not a payer.
  const payers = a.payers.filter(p => p?.phone).map(p => ({
    phone: phoneOrPlaceholder(p.phone, 'payer'),
    amount: p.amount == null ? null : num(p.amount, { min: 0, max: MAX_TOTAL, what: 'amount' }),
  }));
  const allowed = await billPhoneSet(bill);
  if (payers.some(p => !allowed.has(p.phone))) throw bad('That person is not on this bill');
  if (new Set(payers.map(p => p.phone)).size !== payers.length) throw bad('Each person can only be listed once');
  ok(await sb().from('bills').update({ payers }).eq('id', bill.id));
  await notifyBill(bill.id, ['bill']);
  if (bill.group_id) await notifyGroup(bill.group_id, ['bills']);
  return { payers };
}

export async function bill_delete(ctx, a) {
  const bill = await getBill(a.id);
  await needBillOwner(ctx, bill);
  await needGroupOpen(bill);
  ok(await sb().from('bills').delete().eq('id', bill.id));
  await sb().from('activity').delete().eq('bill_id', bill.id);
  await removeFolder(bill.id);
  await notifyBill(bill.id, ['bill']);
  if (bill.group_id) await notifyGroup(bill.group_id, ['bills']);
  return { ok: true };
}

// Link a bill to a group (owner, and must belong to the group) or unlink it
// (owner, or any member of the group it is currently in).
export async function bill_group(ctx, a) {
  const phone = needUser(ctx);
  const bill = await getBill(a.id);
  const owner = await isBillOwner(ctx, bill);
  if (a.group_id) {
    const groupId = uuid(a.group_id, 'group id');
    const target = await getGroup(groupId);
    if (target.closed_at) throw conflict('This group is finalized', 'group_closed');
    if (!owner) throw forbidden('Only the bill owner can do that', 'not_owner');
    if (!(await isGroupMember(groupId, phone))) throw forbidden('Not a member of that group', 'not_member');
    await needGroupOpen(bill);
    const participants = (Array.isArray(a.participants) ? a.participants : []).filter(p => typeof p === 'string').slice(0, 100);
    ok(await sb().from('bills').update({ group_id: groupId, group_participants: participants }).eq('id', bill.id));
    await notifyGroup(groupId, ['bills']);
    if (bill.group_id && bill.group_id !== groupId) await notifyGroup(bill.group_id, ['bills']);
  } else {
    if (bill.group_id) {
      const cur = await getGroup(bill.group_id);
      if (cur.closed_at) throw conflict('This group is finalized', 'group_closed');
      if (!owner && cur.created_by !== phone) throw forbidden('Only the bill owner can do that', 'not_owner');
    } else if (!owner) throw forbidden('Only the bill owner can do that', 'not_owner');
    ok(await sb().from('bills').update({ group_id: null, group_participants: [] }).eq('id', bill.id));
    if (bill.group_id) await notifyGroup(bill.group_id, ['bills']);
  }
  await notifyBill(bill.id, ['bill']);
  return { ok: true };
}

// ── Guests ──────────────────────────────────────────────────
export async function guests_add(ctx, a) {
  const bill = await getBill(a.id);
  await needBillOwner(ctx, bill);
  await needOpen(bill);
  const list = Array.isArray(a.guests) ? a.guests.slice(0, 50) : [];
  if (!list.length) throw bad('No guests');
  const existing = await pages(() => sb().from('guests').select('phone').eq('bill_id', bill.id).order('id'));
  const have = new Set(existing.map(g => g.phone));
  const cleaned = [];
  for (const g of list) {
    const name = str(g?.name, { min: 1, max: 120, what: 'name' });
    let phone = null;
    if (typeof g?.phone === 'string' && g.phone.trim()) {
      phone = g.phone.trim().startsWith('@') ? null : normalizePhone(g.phone);
      if (phone != null && (phone.length < 7 || phone.length > 15)) throw bad('Invalid phone');
    }
    if (phone && have.has(phone)) continue;
    if (phone) have.add(phone);
    cleaned.push({ name, phone });
  }
  // Registered accounts keep their own display name.
  const profiles = await profilesFor(cleaned.map(g => g.phone));
  const rows = cleaned.map(g => ({
    bill_id: bill.id,
    name:    (g.phone && profiles[g.phone]?.name) || g.name,
    phone:   g.phone || randomPlaceholder(),
  }));
  if (!rows.length) return [];
  const inserted = ok(await sb().from('guests').insert(rows).select()) || [];
  await notifyBill(bill.id, ['guests']);
  return inserted.map(guestOut);
}

// Who may change what on a guest row:
//   the guest: has_confirmed, name, headcount, says_paid ("I paid": true = now, false = taken back)
//   the owner: has_paid (the final word), covered_by_phone, has_confirmed, name, headcount
// Paid and "I paid" can still change on a closed bill: that is when people pay.
const PAID_KEYS = new Set(['has_paid', 'says_paid']);

export async function guest_update(ctx, a) {
  const phone = needUser(ctx);
  const guest = ok(await sb().from('guests').select('*').eq('id', uuid(a.guest_id, 'guest id')).maybeSingle());
  if (!guest) throw notFound('Guest not found');
  const bill  = await getBill(guest.bill_id);
  const owner = await isBillOwner(ctx, bill);
  const self  = guest.phone === phone;
  const keys  = Object.keys(a.patch || {});
  if (!keys.length) throw bad('Nothing to update');

  const patch = {};
  for (const k of keys) {
    const v = a.patch[k];
    if (k === 'has_confirmed') {
      if (!self && !owner) throw forbidden();
      patch.has_confirmed = !!v;
    } else if (k === 'has_paid') {
      if (!owner) throw forbidden('Only the bill owner can do that', 'not_owner');
      patch.has_paid = !!v;
    } else if (k === 'says_paid') {
      if (!self) throw forbidden('Only that person can say they paid', 'forbidden');
      patch.says_paid_at = v ? new Date().toISOString() : null;
    } else if (k === 'covered_by_phone') {
      if (!owner) throw forbidden('Only the bill owner can do that', 'not_owner');
      if (v == null) patch.covered_by_phone = null;
      else {
        const cover = await getGuestByPhone(bill.id, String(v));
        if (!cover) throw bad('Covering guest is not on this bill');
        if (cover.id === guest.id) throw bad('Someone cannot cover themselves');
        // One step only: whoever covers someone pays their own share too.
        if (cover.covered_by_phone) throw conflict(`${cover.name} is already covered by someone else`);
        const mine = ok(await sb().from('guests').select('id').eq('bill_id', bill.id).eq('covered_by_phone', guest.phone).limit(1));
        if (mine?.length) throw conflict(`${guest.name} is covering someone else. Undo that first.`);
        patch.covered_by_phone = cover.phone;
      }
    } else if (k === 'name') {
      if (!self && !owner) throw forbidden();
      patch.name = str(v, { min: 1, max: 120, what: 'name' });
    } else if (k === 'headcount') {
      if (!self && !owner) throw forbidden();
      patch.headcount = Math.round(num(v, { min: 1, max: 2, what: 'party size' }));
    } else {
      throw bad(`Cannot update ${k}`);
    }
  }
  // "Not paid" from the owner also takes back what the guest said.
  if (patch.has_paid === false && !keys.includes('says_paid')) patch.says_paid_at = null;
  if (!keys.every(k => PAID_KEYS.has(k))) await needOpen(bill);
  const save = p => sb().from('guests').update(p).eq('id', guest.id).select().single();
  let res = await save(patch);
  if (isMissing(res.error) && 'says_paid_at' in patch) {
    if (keys.includes('says_paid')) throw notReady();
    const { says_paid_at, ...rest } = patch;
    res = await save(rest);
  }
  const row = ok(res);
  await notifyBill(bill.id, ['guests']);
  return guestOut(row);
}

export async function guest_remove(ctx, a) {
  const guest = ok(await sb().from('guests').select('*').eq('id', uuid(a.guest_id, 'guest id')).maybeSingle());
  if (!guest) throw notFound('Guest not found');
  const bill = await getBill(guest.bill_id);
  await needBillOwner(ctx, bill);
  if (guest.phone === bill.created_by_phone) throw forbidden('The owner cannot be removed', 'forbidden');
  await locked('guest_remove', { p_bill: bill.id, p_guest: guest.id });
  await notifyBill(bill.id, ['guests', 'claims']);
  return { ok: true };
}

// ── Claims ──────────────────────────────────────────────────
// "Confirmed" was about the items someone had then. When those change, they are asked to confirm again.
const unconfirm = async (billId, phone) => ok(await sb().from('guests').update({ has_confirmed: false }).eq('bill_id', billId).eq('phone', phone).eq('has_confirmed', true));

export async function claim_add(ctx, a) {
  const phone = needUser(ctx);
  const bill = await getBill(a.bill_id);
  const itemId = uuid(a.item_id, 'item id');
  const unit = Math.round(num(a.unit_index, { min: 0, max: 998, what: 'unit' }));
  const target = str(a.guest_phone, { min: 1, max: 40, what: 'guest' });
  if (target !== phone && !(await isBillOwner(ctx, bill))) throw forbidden('You can only claim for yourself', 'forbidden');
  const r = await locked('claim_add', { p_bill: bill.id, p_item: itemId, p_unit: unit, p_phone: target }); // a double tap returns the first claim
  if (r.result === 'no_item') throw notFound('Item not found');
  if (r.result === 'bad_unit') throw bad('Invalid unit');
  if (r.result === 'no_guest') throw bad('That person has not joined this bill');
  await unconfirm(bill.id, target);
  await notifyBill(bill.id, ['claims', 'guests']);
  return r.claim;
}

export async function claim_remove(ctx, a) {
  const phone = needUser(ctx);
  const claim = ok(await sb().from('claims').select('*').eq('id', uuid(a.claim_id, 'claim id')).maybeSingle());
  if (!claim) return { ok: true }; // already gone
  const bill = await getBill(claim.bill_id);
  if (claim.guest_phone !== phone && !(await isBillOwner(ctx, bill))) throw forbidden('You can only change your own claims', 'forbidden');
  await locked('claim_remove', { p_bill: bill.id, p_claim: claim.id });
  await unconfirm(bill.id, claim.guest_phone);
  await notifyBill(bill.id, ['claims', 'guests']);
  return { ok: true };
}

// The owner shares out what nobody claimed: every unclaimed unit is claimed by everyone on the bill, all at once.
// Returns the new claims, so the page can offer Undo.
export async function claim_split_rest(ctx, a) {
  const bill = await getBill(a.id);
  await needBillOwner(ctx, bill);
  const r = await lockedNew('claims_split_rest', { p_bill: bill.id });
  const claims = Array.isArray(r.added) ? r.added : [];
  if (claims.length) await notifyBill(bill.id, ['claims', 'guests']);
  return { claims, units: new Set(claims.map(c => `${c.item_id}-${c.unit_index}`)).size };
}

// Undo of the split: takes back the claims it made (whatever is still there of them).
export async function claim_split_undo(ctx, a) {
  const bill = await getBill(a.id);
  await needBillOwner(ctx, bill);
  const ids = [...new Set((Array.isArray(a.claim_ids) ? a.claim_ids : []).filter(isUuid).map(x => x.toLowerCase()))].slice(0, 20000);
  const r = await lockedNew('claims_remove_many', { p_bill: bill.id, p_claims: ids });
  if (r.removed) await notifyBill(bill.id, ['claims', 'guests']);
  return { removed: r.removed };
}

// Owner edits item name/note; a guest may edit the note on an item they claimed.
export async function item_edit(ctx, a) {
  const phone = needUser(ctx);
  const item = ok(await sb().from('items').select('*').eq('id', uuid(a.item_id, 'item id')).maybeSingle());
  if (!item) throw notFound('Item not found');
  const bill = await getBill(item.bill_id);
  await needOpen(bill);
  const owner = await isBillOwner(ctx, bill);
  let patch;
  if (a.field === 'name') {
    if (!owner) throw forbidden('Only the bill owner can do that', 'not_owner');
    patch = { name: str(typeof a.value === 'string' && a.value.trim() ? a.value : 'Unnamed Item', { max: 200, what: 'item name' }) };
  } else if (a.field === 'note') {
    if (!owner) {
      const mine = ok(await sb().from('claims').select('id').eq('item_id', item.id).eq('guest_phone', phone).limit(1));
      if (!mine?.length) throw forbidden('Claim this item to add a note', 'forbidden');
    }
    patch = { note: typeof a.value === 'string' && a.value.trim() ? a.value.trim().slice(0, 500) : null };
  } else throw bad('Invalid field');
  ok(await sb().from('items').update(patch).eq('id', item.id));
  await notifyBill(bill.id, ['items']);
  return patch;
}

// ── Receipt photo uploads (signed upload URL; bucket is private) ──
export async function receipt_upload(ctx, a) {
  const phone = needRealUser(ctx);
  if (a.kind === 'bill') {
    const id = uuid(a.id, 'bill id');
    const bill = ok(await sb().from('bills').select('id, created_by_phone, status, group_id').eq('id', id).maybeSingle());
    if (bill) { await needBillOwner(ctx, bill); await needOpen(bill); }
    else await needUnusedId(id); // not saved yet (create flow)
    return await signedUpload(`${id}/${crypto.randomUUID()}.jpg`); // never the name of a photo someone else just added
  }
  if (a.kind === 'expense') {
    const groupId = uuid(a.id, 'group id');
    await needGroupMember(ctx, groupId);
    return await signedUpload(`expenses/${groupId}/${Date.now()}.jpg`);
  }
  throw bad('Invalid upload');
}

// ── Activity log ────────────────────────────────────────────
export async function activity_add(ctx, a) {
  const phone = needUser(ctx);
  const verb = str(a.verb, { min: 1, max: 40, what: 'verb' });
  let detail = a.detail && typeof a.detail === 'object' && !Array.isArray(a.detail) ? a.detail : {};
  if (JSON.stringify(detail).length > 2000) detail = {};
  const row = { actor_phone: phone, actor_name: str(a.actor_name || '', { max: 120 }) || 'Someone', verb, detail, bill_id: null, group_id: null };
  if (a.bill_id) {
    const bill = await getBill(a.bill_id);
    const guest = await getGuestByPhone(bill.id, phone);
    if (!guest && !(await isBillOwner(ctx, bill))) throw forbidden();
    if (guest) row.actor_name = guest.name;   // never trust a client-supplied name over the roster
    row.bill_id = bill.id;
  }
  if (a.group_id) {
    const gid = uuid(a.group_id, 'group id');
    await needGroupMember(ctx, gid);
    const m = ok(await sb().from('group_members').select('display_name').eq('group_id', gid).eq('phone', phone).maybeSingle());
    if (m) row.actor_name = m.display_name;
    row.group_id = gid;
  }
  if (!row.bill_id && !row.group_id) throw bad('Nothing to log');
  ok(await sb().from('activity').insert(row));
  return { ok: true };
}

export async function activity_list(ctx, a) {
  const phone = needUser(ctx);
  if (a.bill_id) {
    const bill = await getBill(a.bill_id);
    if (!(await getGuestByPhone(bill.id, phone)) && !(await isBillOwner(ctx, bill))) throw forbidden();
    return ok(await sb().from('activity').select('*').eq('bill_id', bill.id).order('created_at', { ascending: false }).limit(50)) || [];
  }
  const gid = uuid(a.group_id, 'group id');
  await needGroupMember(ctx, gid);
  return ok(await sb().from('activity').select('*').eq('group_id', gid).order('created_at', { ascending: false }).limit(80)) || [];
}
