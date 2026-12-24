// ============================================================
// TAB - ops: groups, members, expenses, settlements, recap.
// Membership (group_members.phone = session phone) is the read/write gate;
// the invite token is the only way in; recap is a deliberately shareable
// read-only view (phones replaced by opaque ids).
// ============================================================
import { sb, ok, bad, conflict, forbidden, notFound, str, num, uuid, phoneOrPlaceholder, realPhone, safeEqual, opaqueId } from '../core.js';
import {
  needUser, needRealUser, getGroup, isGroupMember, needGroupMember, needGroupCreator, profilesFor, guestOut, isAdmin,
} from '../ctx.js';
import { sign, cleanPaths, removeFolder } from '../storage.js';
import { notifyGroup } from '../realtime.js';

const chunk = (arr, n = 100) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };
async function selectIn(table, col, ids, cols = '*') {
  const out = [];
  for (const part of chunk(ids)) out.push(...(ok(await sb().from(table).select(cols).in(col, part)) || []));
  return out;
}

export async function groups_mine(ctx) {
  const phone = needRealUser(ctx);
  const rows = ok(await sb().from('group_members').select('group_id, joined_at').eq('phone', phone).order('joined_at', { ascending: false })) || [];
  if (!rows.length) return [];
  const groups = await selectIn('groups', 'id', rows.map(r => r.group_id));
  const order = Object.fromEntries(rows.map((r, i) => [r.group_id, i]));
  return groups.sort((a, b) => (order[a.id] ?? 999) - (order[b.id] ?? 999));
}

export async function group_create(ctx, a) {
  const phone = needRealUser(ctx);
  const name = str(a.name, { min: 1, max: 120, what: 'group name' });
  const display = str(a.display_name, { min: 1, max: 120, what: 'name' });
  const group = ok(await sb().from('groups').insert({ name, created_by: phone }).select().single());
  const ins = await sb().from('group_members').insert({ group_id: group.id, phone, display_name: display });
  if (ins.error) {
    await sb().from('groups').delete().eq('id', group.id);
    ok(ins);
  }
  return group;
}

// Non-members get a stub: enough for the page to say "private group", nothing else.
export async function group_get(ctx, a) {
  needUser(ctx);
  const group = await getGroup(a.id);
  if (!(await isGroupMember(group.id, ctx.phone))) {
    return { group: { id: group.id, name: 'Private group', created_by: null, invite_token: null, closed_at: null, created_at: group.created_at }, is_member: false };
  }
  return { group, is_member: true };
}

export async function group_members(ctx, a) {
  needUser(ctx);
  const group = await getGroup(a.id);
  if (!(await isGroupMember(group.id, ctx.phone))) return { members: [], profiles: {} };
  const members = ok(await sb().from('group_members').select('*').eq('group_id', group.id).order('joined_at')) || [];
  const profiles = a.profiles ? await profilesFor(members.map(m => m.phone)) : {};
  return { members, profiles };
}

export async function group_join(ctx, a) {
  const phone = needRealUser(ctx);
  const group = await getGroup(a.id);
  const token = typeof a.token === 'string' ? a.token : '';
  if (!token || !safeEqual(token, group.invite_token)) throw forbidden('Invalid invite link', 'bad_invite');
  if (await isGroupMember(group.id, phone)) return { group, alreadyMember: true };
  if (group.closed_at) throw conflict('This group has been finalized - invites are closed', 'group_closed');
  const name = str(a.display_name, { min: 1, max: 120, what: 'name' });
  ok(await sb().from('group_members').insert({ group_id: group.id, phone, display_name: name }));
  await notifyGroup(group.id, ['members']);
  return { group };
}

export async function group_member_add(ctx, a) {
  const group = await getGroup(a.id);
  await needGroupMember(ctx, group.id);
  if (group.closed_at) throw conflict('This group is finalized', 'group_closed');
  const phone = realPhone(a.phone);
  const name = str(a.name, { min: 1, max: 120, what: 'name' });
  ok(await sb().from('group_members').upsert({ group_id: group.id, phone, display_name: name }, { onConflict: 'group_id,phone', ignoreDuplicates: true })); // never renames someone already here
  await notifyGroup(group.id, ['members']);
  return { ok: true };
}

export async function group_member_remove(ctx, a) {
  const group = await getGroup(a.id);
  await needGroupCreator(ctx, group);
  if (group.closed_at) throw conflict('This group is finalized', 'group_closed');
  const phone = phoneOrPlaceholder(a.phone);
  if (phone === group.created_by) throw conflict('The group owner cannot be removed', 'is_owner');
  // Only members with no money in the group may be removed - balances would silently change.
  const why = await memberActivity(group.id, phone);
  if (why) throw conflict(`They cannot be removed: ${why}`, 'has_activity');
  ok(await sb().from('group_members').delete().eq('group_id', group.id).eq('phone', phone));
  await notifyGroup(group.id, ['members']);
  return { ok: true };
}

// Why a member cannot be removed, in words, or null when nothing in the group involves them.
async function memberActivity(groupId, phone) {
  const expenses = ok(await sb().from('expenses').select('id, description, paid_by').eq('group_id', groupId)) || [];
  const splits = await selectIn('expense_splits', 'expense_id', expenses.map(e => e.id));
  const mine = new Set(splits.filter(s => s.phone === phone).map(s => s.expense_id));
  const exp = expenses.find(e => e.paid_by === phone || mine.has(e.id));
  if (exp) return `they are part of the expense "${exp.description}".`;
  const paid = ok(await sb().from('settlements').select('paid_by, paid_to').eq('group_id', groupId)) || [];
  if (paid.some(s => s.paid_by === phone || s.paid_to === phone)) return 'they have a recorded payment in this group.';
  const { bills, claims, guests } = await billsOf(groupId);
  for (const b of bills) {
    const on = (rows, col) => rows.some(r => r.bill_id === b.id && r[col] === phone);
    const payers = Array.isArray(b.payers) ? b.payers.map(p => p?.phone) : [];
    if ([b.created_by_phone, b.paid_by_phone, ...payers].includes(phone)) return `they created or paid for the bill "${b.name}".`;
    if (on(claims, 'guest_phone')) return `they claimed items on the bill "${b.name}".`;
    if (on(guests, 'phone') || (b.group_participants || []).includes(phone)) return `they are on the bill "${b.name}".`;
  }
  return null;
}

async function expensesOf(groupId) {
  const expenses = ok(await sb().from('expenses').select('*').eq('group_id', groupId)
    .order('expense_date', { ascending: false, nullsFirst: false }).order('created_at', { ascending: false })) || [];
  if (!expenses.length) return [];
  const splits = await selectIn('expense_splits', 'expense_id', expenses.map(e => e.id));
  const by = {};
  splits.forEach(s => (by[s.expense_id] ||= []).push(s));
  // receipts: own-group prefix only, matched back to their expense by path
  const own = e => cleanPaths([e.receipt_url], `expenses/${groupId}/`)[0] || null;
  const paths = [...new Set(expenses.map(own).filter(Boolean))];
  const signed = await sign(paths);
  const byPath = new Map(paths.map((p, i) => [p, signed[i]]));
  return expenses.map(e => ({ ...e, receipt_url: byPath.get(own(e)) || null, splits: by[e.id] || [] }));
}
export async function group_expenses(ctx, a) {
  const group = await getGroup(a.id);
  await needGroupMember(ctx, group.id);
  return await expensesOf(group.id);
}

const SPLIT_METHODS = ['equal', 'percentage', 'exact', 'shares', 'adjustment', 'claim'];
function expenseFields(e, groupId) {
  const f = {
    description: str(e?.description, { min: 1, max: 200, what: 'description' }),
    amount:      num(e?.amount, { min: 0.01, max: 1e9, what: 'amount' }),
    currency:    typeof e?.currency === 'string' && /^[A-Z]{3}$/.test(e.currency) ? e.currency : 'USD',
    paid_by:     phoneOrPlaceholder(e?.paid_by, 'payer'),
    split_method: SPLIT_METHODS.includes(e?.split_method) ? e.split_method : 'equal',
    note:        typeof e?.note === 'string' && e.note.trim() ? e.note.trim().slice(0, 1000) : null,
    expense_date: typeof e?.expense_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(e.expense_date) ? e.expense_date : null,
    category:    typeof e?.category === 'string' ? e.category.slice(0, 30) : null,
  };
  if (e && 'receipt_url' in e) {
    const p = cleanPaths([e.receipt_url], `expenses/${groupId}/`)[0];
    f.receipt_url = p || null;
  }
  return f;
}
// The splits must add up to the expense and name people in the group (or already on the expense being edited),
// otherwise what is owed and what is credited stop matching.
async function splitRows(list, fields, group, already = []) {
  if (!Array.isArray(list) || !list.length || list.length > 100) throw bad('Invalid splits');
  const rows = list.map(s => ({
    phone:  phoneOrPlaceholder(s?.phone, 'phone'),
    amount: num(s?.amount, { min: -1e9, max: 1e9, what: 'split amount' }),
  }));
  if (new Set(rows.map(r => r.phone)).size !== rows.length) throw bad('Someone is listed twice in the split');
  if (Math.abs(rows.reduce((s, r) => s + r.amount, 0) - fields.amount) > 0.005) throw bad('The split does not add up to the amount', 'split_mismatch');
  const members = ok(await sb().from('group_members').select('phone').eq('group_id', group.id)) || [];
  const allowed = new Set([...members.map(m => m.phone), ...already]);
  if (![fields.paid_by, ...rows.map(r => r.phone)].every(p => allowed.has(p))) throw bad('Everyone on an expense must be in the group', 'not_member');
  return rows;
}

// Payer or group creator may change/delete an expense (same rule the UI uses); anyone in the group may add one.
async function needExpenseManager(ctx, group, expense) {
  if (ctx.phone !== expense.paid_by && ctx.phone !== group.created_by && !(await isAdmin(ctx))) {
    throw forbidden('Only the person who paid or the group owner can change this expense', 'forbidden');
  }
}

export async function expense_save(ctx, a) {
  const group = await getGroup(a.group_id);
  await needGroupMember(ctx, group.id);
  if (group.closed_at) throw conflict('This group is finalized', 'group_closed');
  const fields = expenseFields(a.expense, group.id);

  if (!a.expense_id) {
    const rows = await splitRows(a.splits, fields, group);  // validate everything BEFORE writing
    const exp = ok(await sb().from('expenses').insert({ group_id: group.id, ...fields }).select().single());
    const ins = await sb().from('expense_splits').insert(rows.map(r => ({ ...r, expense_id: exp.id })));
    if (ins.error) {
      await sb().from('expenses').delete().eq('id', exp.id);
      ok(ins);
    }
    await notifyGroup(group.id, ['expenses']);
    return exp;
  }

  const expenseId = uuid(a.expense_id, 'expense id');
  const cur = ok(await sb().from('expenses').select('id, paid_by').eq('id', expenseId).eq('group_id', group.id).maybeSingle());
  if (!cur) throw notFound('Expense not found');
  await needExpenseManager(ctx, group, cur);
  const old = ok(await sb().from('expense_splits').select('*').eq('expense_id', expenseId)) || [];
  const rows = (await splitRows(a.splits, fields, group, [cur.paid_by, ...old.map(s => s.phone)])).map(r => ({ ...r, expense_id: expenseId }));
  ok(await sb().from('expenses').update(fields).eq('id', expenseId));
  ok(await sb().from('expense_splits').delete().eq('expense_id', expenseId));
  const ins = await sb().from('expense_splits').insert(rows);
  if (ins.error) {
    if (old.length) await sb().from('expense_splits').insert(old); // put the previous splits back
    ok(ins);
  }
  await notifyGroup(group.id, ['expenses']);
  return { id: expenseId };
}

export async function expense_delete(ctx, a) {
  const exp = ok(await sb().from('expenses').select('id, group_id, paid_by').eq('id', uuid(a.expense_id, 'expense id')).maybeSingle());
  if (!exp) return { ok: true };
  await needGroupMember(ctx, exp.group_id);
  const group = await getGroup(exp.group_id);
  if (group.closed_at) throw conflict('This group is finalized', 'group_closed');
  await needExpenseManager(ctx, group, exp);
  ok(await sb().from('expenses').delete().eq('id', exp.id));
  await notifyGroup(exp.group_id, ['expenses']);
  return { ok: true };
}

// Raw rows; the browser computes shares/payers (Groups.buildBills).
async function billsOf(groupId) {
  const bills = ok(await sb().from('bills').select('*').eq('group_id', groupId).order('created_at', { ascending: false })) || [];
  if (!bills.length) return { bills: [], claims: [], items: [], guests: [] };
  const ids = bills.map(b => b.id);
  const [claims, items, guests] = await Promise.all([selectIn('claims', 'bill_id', ids), selectIn('items', 'bill_id', ids), selectIn('guests', 'bill_id', ids)]);
  return { bills: bills.map(b => ({ ...b, receipt_urls: [] })), claims, items, guests: guests.map(guestOut) };
}
export async function group_bills(ctx, a) {
  const group = await getGroup(a.id);
  await needGroupMember(ctx, group.id);
  return await billsOf(group.id);
}

export async function settlements_get(ctx, a) {
  const group = await getGroup(a.id);
  await needGroupMember(ctx, group.id);
  return ok(await sb().from('settlements').select('*').eq('group_id', group.id).order('settled_at', { ascending: false })) || [];
}

// Payments can be recorded and deleted on a finalized group: settling up is what happens after finalizing.
export async function settlement_add(ctx, a) {
  const group = await getGroup(a.group_id);
  await needGroupMember(ctx, group.id);
  const s = a.settlement || {};
  const row = {
    group_id: group.id,
    paid_by:  phoneOrPlaceholder(s.paid_by, 'payer'),
    paid_to:  phoneOrPlaceholder(s.paid_to, 'recipient'),
    amount:   num(s.amount, { min: 0.01, max: 1e9, what: 'amount' }),
    currency: typeof s.currency === 'string' && /^[A-Z]{3}$/.test(s.currency) ? s.currency : 'USD',
    method:   ['venmo', 'cash', 'other'].includes(s.method) ? s.method : 'other',
    note:     typeof s.note === 'string' && s.note.trim() ? s.note.trim().slice(0, 500) : null,
  };
  if (row.paid_by === row.paid_to) throw bad('Choose two different people');
  if (!(await isGroupMember(group.id, row.paid_by)) || !(await isGroupMember(group.id, row.paid_to))) throw bad('Both people must be in the group', 'not_member');
  if (![row.paid_by, row.paid_to, group.created_by].includes(ctx.phone) && !(await isAdmin(ctx))) {
    throw forbidden('Only the two people involved or the group owner can record this payment');
  }
  const data = ok(await sb().from('settlements').insert(row).select().single());
  await notifyGroup(group.id, ['settlements']);
  return data;
}

export async function settlement_delete(ctx, a) {
  needRealUser(ctx);
  const s = ok(await sb().from('settlements').select('*').eq('id', uuid(a.settlement_id, 'payment id')).maybeSingle());
  if (!s) throw notFound('That payment was already deleted', 'settlement_not_found');
  const group = await getGroup(s.group_id);
  if (![s.paid_by, s.paid_to, group.created_by].includes(ctx.phone) && !(await isAdmin(ctx))) {
    throw forbidden('Only the two people involved or the group owner can delete this payment');
  }
  ok(await sb().from('settlements').delete().eq('id', s.id));
  await notifyGroup(group.id, ['settlements']);
  return { ok: true };
}

export async function group_close(ctx, a) {
  const group = await getGroup(a.id);
  await needGroupCreator(ctx, group);
  ok(await sb().from('groups').update({ closed_at: a.reopen ? null : new Date().toISOString() }).eq('id', group.id));
  await notifyGroup(group.id, ['group']);
  return { ok: true };
}

export async function group_delete(ctx, a) {
  const group = await getGroup(a.id);
  await needGroupCreator(ctx, group);
  // Bills keep their data but lose the group link (FK is ON DELETE SET NULL; be explicit).
  ok(await sb().from('bills').update({ group_id: null }).eq('group_id', group.id));
  ok(await sb().from('groups').delete().eq('id', group.id)); // cascades members, expenses, splits, settlements
  await sb().from('activity').delete().eq('group_id', group.id);
  await removeFolder(`expenses/${group.id}`);
  await notifyGroup(group.id, ['group']);
  return { ok: true };
}

// ── Shareable recap (no sign-in; group UUID is the link) ─────
// Phones are replaced by opaque ids so a forwarded recap does not hand out numbers.
export async function group_recap(ctx, a) {
  const group = await getGroup(a.id);
  const members = ok(await sb().from('group_members').select('*').eq('group_id', group.id).order('joined_at')) || [];
  const expenses = (await expensesOf(group.id)).map(e => ({ ...e, receipt_url: null }));
  const settlements = ok(await sb().from('settlements').select('*').eq('group_id', group.id).order('settled_at', { ascending: false })) || [];
  const billData = await billsOf(group.id);

  const known = new Set(members.map(m => m.phone));
  billData.guests.forEach(g => known.add(g.phone));
  expenses.forEach(e => { known.add(e.paid_by); e.splits.forEach(s => known.add(s.phone)); });
  settlements.forEach(s => { known.add(s.paid_by); known.add(s.paid_to); });
  billData.bills.forEach(b => {
    known.add(b.created_by_phone); if (b.paid_by_phone) known.add(b.paid_by_phone);
    (b.group_participants || []).forEach(p => known.add(p));
    (Array.isArray(b.payers) ? b.payers : []).forEach(p => p?.phone && known.add(p.phone));
  });
  billData.claims.forEach(c => known.add(c.guest_phone));
  billData.guests.forEach(g => g.covered_by_phone && known.add(g.covered_by_phone));
  const ids = new Map();
  for (const p of known) if (typeof p === 'string' && p) ids.set(p, opaqueId(group.id, p));
  billData.bills.forEach(b => ids.set(b.id, opaqueId(group.id, b.id))); // a bill id opens that bill, so it stays private too
  const mask = (v) => {
    if (typeof v === 'string') return ids.get(v) ?? v;
    if (Array.isArray(v)) return v.map(mask);
    if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, mask(x)]));
    return v;
  };
  return mask({
    group: { id: group.id, name: group.name, closed_at: group.closed_at, created_at: group.created_at },
    members, expenses, settlements, ...billData,
  });
}
