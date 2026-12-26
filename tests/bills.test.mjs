import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { start } from '../scripts/local/harness.mjs';
import { mintToken, mintBillToken } from '../lib/tab/core.js';

const OWNER = '5550100001', SAM = '5550100002', PAT = '5550100003', OUT = '5550100009';
const draft = (id, extra = {}) => ({ id, name: 'Dinner', owner_name: 'Alex', currency: 'USD', tip_percentage: 0, tip_split_type: 'proportional', tax_items: [], items: [{ name: 'Soup', price: 10, quantity: 2 }, { name: 'Fish', price: 20, quantity: 1 }], ...extra });

let t, owner, sam, pat, out;
test.before(async () => {
  t = await start();
  [owner, sam, pat, out] = [await t.login(OWNER, 'Alex'), await t.login(SAM, 'Sam'), await t.login(PAT, "Pat O'Brien"), await t.login(OUT, 'Out')];
});
test.after(() => t.stop());

async function make(extra) {
  const id = crypto.randomUUID();
  assert.equal((await t.api(owner, 'bill_save', draft(id, extra))).status, 200);
  await t.api(owner, 'guests_add', { id, guests: [{ name: 'Sam', phone: SAM }, { name: "Pat O'Brien", phone: PAT }] });
  const load = async () => (await t.api(owner, 'bill_load', { id, for_edit: true })).data;
  return { id, load, ...(await load()) };
}
const edited = (b, extra = {}) => ({ ...draft(b.id), edit: true, rev: b.rev, seen_claims: b.claims.map(c => c.id), seen_receipts: b.bill.receipt_urls, receipt_urls: b.bill.receipt_urls, items: b.items, ...extra });

test('a no-tip bill and a fixed tip survive saving and editing', async () => {
  const none = await make({ tip_percentage: 0 });
  assert.equal(none.bill.tip_percentage, 0); assert.equal(none.bill.tip_fixed_amount, 0);
  const fixed = await make({ currency: 'MXN', tip_percentage: 12.3456, tip_fixed_amount: 200 });
  assert.equal(fixed.bill.tip_fixed_amount, 200);
  await t.api(owner, 'bill_save', edited(fixed, { currency: 'MXN', tip_fixed_amount: 200, tax_included: true, tax_items: [{ label: 'Delivery', amount: 5, kind: 'fee' }, { label: 'IVA', amount: 3, kind: 'nonsense' }] }));
  const after = await fixed.load();
  assert.equal(after.bill.tip_fixed_amount, 200);
  assert.deepEqual(after.bill.tax_items, [{ label: 'Delivery', amount: 5, kind: 'fee' }, { label: 'IVA', amount: 3 }]);
});

test('editing keeps claims, drops claims on units that are gone, and never reopens a closed bill', async () => {
  const b = await make(), soup = b.items[0];
  await t.api(sam, 'claim_add', { bill_id: b.id, item_id: soup.id, unit_index: 0, guest_phone: SAM });
  await t.api(pat, 'claim_add', { bill_id: b.id, item_id: soup.id, unit_index: 1, guest_phone: PAT });
  assert.equal((await t.api(owner, 'bill_save', edited(await b.load().then(x => ({ ...b, ...x })), { items: [{ ...soup, quantity: 1 }, b.items[1]] }))).status, 200);
  assert.deepEqual((await b.load()).claims.map(c => c.guest_phone), [SAM]);

  await t.api(owner, 'bill_status', { id: b.id, status: 'closed' });
  const r = await t.api(owner, 'bill_save', edited(b, { name: 'Changed' }));
  assert.equal(r.error.code, 'bill_closed');
  const after = await b.load();
  assert.equal(after.bill.status, 'closed'); assert.equal(after.bill.name, 'Dinner');
});

test('a closed bill refuses changes but still records who paid', async () => {
  const b = await make(), item = b.items[0].id, g = b.guests.find(x => x.phone === SAM);
  const claim = (await t.api(sam, 'claim_add', { bill_id: b.id, item_id: item, unit_index: 0, guest_phone: SAM })).data;
  await t.api(owner, 'bill_status', { id: b.id, status: 'closed' });
  for (const [who, op, args] of [
    [sam, 'claim_add', { bill_id: b.id, item_id: item, unit_index: 1, guest_phone: SAM }], [sam, 'claim_remove', { claim_id: claim.id }],
    [owner, 'guests_add', { id: b.id, guests: [{ name: 'New' }] }], [owner, 'guest_remove', { guest_id: g.id }],
    [owner, 'item_edit', { item_id: item, field: 'name', value: 'X' }], [owner, 'guest_update', { guest_id: g.id, patch: { headcount: 2 } }],
    [owner, 'receipt_upload', { kind: 'bill', id: b.id, index: 0 }],
  ]) assert.equal((await t.api(who, op, args)).error?.code, 'bill_closed', op);
  assert.equal((await t.api(owner, 'guest_update', { guest_id: g.id, patch: { has_paid: true } })).data.has_paid, true);
  assert.equal((await t.api(out, 'bill_join', { id: b.id, name: 'Out' })).data.guest, null);
});

test('a finalized group locks its bills: claims, saves, payers, reopening, deleting and moving', async () => {
  const [g] = await t.sql(`insert into tab.groups (name, created_by) values ('Trip', $1) returning id`, [OWNER]);
  await t.sql(`insert into tab.group_members (group_id, phone, display_name) values ($1, $2, 'Alex'), ($1, $3, 'Sam')`, [g.id, OWNER, SAM]);
  const b = await make({ group_id: g.id, group_participants: [OWNER, SAM] }), item = b.items[0].id;
  const claim = (await t.api(sam, 'claim_add', { bill_id: b.id, item_id: item, unit_index: 0, guest_phone: SAM })).data;
  assert.equal(b.bill.group_finalized, false);
  await t.sql('update tab.groups set closed_at = now() where id = $1', [g.id]);
  assert.equal((await b.load()).bill.group_finalized, true);
  for (const [who, op, args] of [
    [sam, 'claim_add', { bill_id: b.id, item_id: item, unit_index: 1, guest_phone: SAM }], [sam, 'claim_remove', { claim_id: claim.id }],
    [owner, 'bill_save', edited(b)], [owner, 'bill_payers', { id: b.id, payers: [{ phone: OWNER, amount: 40 }] }],
    [owner, 'bill_status', { id: b.id, status: 'active' }], [owner, 'bill_delete', { id: b.id }], [owner, 'bill_group', { id: b.id, group_id: null }],
    [owner, 'guests_add', { id: b.id, guests: [{ name: 'New' }] }], [owner, 'bill_save', draft(crypto.randomUUID(), { group_id: g.id })],
  ]) assert.equal((await t.api(who, op, args)).error?.code, 'group_closed', op);
  assert.equal((await t.api(out, 'bill_join', { id: b.id, name: 'Out' })).data.guest, null);
});

test('payers: no blank rows, only people on the bill, each once', async () => {
  const b = await make(), save = payers => t.api(owner, 'bill_payers', { id: b.id, payers });
  assert.deepEqual((await save([{ phone: '', amount: 5 }, { phone: SAM, amount: 40 }])).data.payers, [{ phone: SAM, amount: 40 }]);
  assert.equal((await save([{ phone: OUT, amount: 5 }])).status, 400);
  assert.equal((await save([{ phone: SAM, amount: 5 }, { phone: SAM, amount: 6 }])).status, 400);
  assert.equal((await t.api(sam, 'bill_payers', { id: b.id, payers: [] })).status, 403);
});

test('covering: no self, no chains', async () => {
  const b = await make(), id = p => b.guests.find(g => g.phone === p).id;
  const cover = (who, by) => t.api(owner, 'guest_update', { guest_id: id(who), patch: { covered_by_phone: by } });
  assert.equal((await cover(SAM, SAM)).status, 400);
  assert.equal((await cover(SAM, PAT)).status, 200);
  assert.equal((await cover(PAT, OWNER)).status, 409);
  assert.equal((await cover(OWNER, SAM)).status, 409);
  assert.equal((await cover(SAM, null)).status, 200);
});

test('changing what someone claimed takes back their "confirmed", and only theirs', async () => {
  const b = await make(), [soup] = b.items, guest = async phone => (await b.load()).guests.find(g => g.phone === phone);
  const confirm = async (who, phone) => assert.equal((await t.api(who, 'guest_update', { guest_id: (await guest(phone)).id, patch: { has_confirmed: true } })).status, 200);
  await confirm(sam, SAM); await confirm(pat, PAT);
  const claim = (await t.api(sam, 'claim_add', { bill_id: b.id, item_id: soup.id, unit_index: 0, guest_phone: SAM })).data;
  assert.equal((await guest(SAM)).has_confirmed, false); assert.equal((await guest(PAT)).has_confirmed, true);
  await confirm(sam, SAM);
  assert.equal((await t.api(owner, 'claim_remove', { claim_id: claim.id })).status, 200); // the owner changing it counts too
  assert.equal((await guest(SAM)).has_confirmed, false); assert.equal((await guest(PAT)).has_confirmed, true);
});

test('names and markup are stored as typed', async () => {
  const b = await make(), name = `<img src=x onerror=alert(1)> "O'Brien"`;
  const [g] = (await t.api(owner, 'guests_add', { id: b.id, guests: [{ name }] })).data;
  assert.equal(g.name, name); assert.match(g.phone, /^@/);
});

test('removing a receipt photo from a bill deletes the file', async () => {
  const b = await make(), paths = [];
  for (const index of [0, 1]) {
    const slot = (await t.api(owner, 'receipt_upload', { kind: 'bill', id: b.id, index })).data;
    await t.upload(slot); paths.push(slot.path);
  }
  await t.api(owner, 'bill_save', edited(b, { receipt_urls: paths }));
  const now = { id: b.id, ...await b.load() }, { bill } = now;
  assert.equal(bill.receipt_urls.length, 2);
  await t.api(owner, 'bill_save', edited(now, { receipt_urls: [bill.receipt_urls[1]] })); // the browser sends signed links back
  assert.deepEqual([...t.backend.files.keys()].filter(k => k.startsWith(b.id)), [paths[1]]);
});

test('strangers cannot edit, close, delete or remove guests', async () => {
  const b = await make(), g = b.guests.find(x => x.phone === SAM);
  for (const [op, args] of [['bill_save', edited(b)], ['bill_status', { id: b.id, status: 'closed' }], ['bill_delete', { id: b.id }], ['guest_remove', { guest_id: g.id }], ['guest_update', { guest_id: g.id, patch: { has_paid: true } }]])
    assert.equal((await t.api(out, op, args)).status, 403, op);
});

// Runs `before` in the gap between an op's own checks and its write, as another request would.
async function meanwhile(fn, before, run) {
  const { client } = t.backend, rpc = client.rpc;
  client.rpc = async (name, args) => { if (name === fn) { client.rpc = rpc; await before(); } return rpc(name, args); };
  try { return await run(); } finally { client.rpc = rpc; }
}

test('nothing is cut off at 1,000 rows', async () => {
  const [g] = await t.sql(`insert into tab.groups (name, created_by) values ('Big', $1) returning id`, [OWNER]);
  await t.sql(`insert into tab.group_members (group_id, phone, display_name) values ($1, $2, 'Alex')`, [g.id, OWNER]);
  const items = Array.from({ length: 3 }, (_, i) => ({ name: 'Skewers ' + i, price: 1, quantity: 999 }));
  const b = await make({ items });
  await t.sql(`insert into tab.claims (bill_id, item_id, unit_index, guest_phone) select bill_id, id, u, $2 from tab.items, generate_series(0, 998) u where bill_id = $1`, [b.id, SAM]);
  assert.equal(new Set((await b.load()).claims.map(c => c.id)).size, 2997);
  assert.equal((await t.api(owner, 'bills_mine')).data.find(x => x.id === b.id).claims.length, 2997);
  await t.api(owner, 'bill_group', { id: b.id, group_id: g.id, participants: [OWNER] });
  assert.equal((await t.api(owner, 'group_bills', { id: g.id })).data.claims.length, 2997);
  await t.sql(`with e as (insert into tab.expenses (group_id, description, amount, paid_by, split_method) select $1, 'E' || n, 1, $2, 'equal' from generate_series(1, 1100) n returning id) insert into tab.expense_splits select id, $2, 1 from e`, [g.id, OWNER]);
  const exp = (await t.api(owner, 'group_expenses', { id: g.id })).data;
  assert.equal(new Set(exp.map(e => e.id)).size, 1100); assert.ok(exp.every(e => e.splits.length === 1));
  // Search finds a co-guest who comes after the first 1,000 people.
  await t.sql(`insert into tab.guests (bill_id, name, phone) select $1, 'G', '7770' || lpad(n::text, 6, '0') from generate_series(1, 1100) n`, [b.id]);
  await t.sql(`insert into tab.users (phone, name) values ('7770000001', 'Zed First'), ('7770001100', 'Zed Last')`);
  assert.deepEqual((await t.api(owner, 'users_search', { q: 'zed' })).data.map(u => u.name), ['Zed First', 'Zed Last']);
  // More than 1,000 bills owned by one person.
  const phone = '5550109100', many = await t.login(phone);
  await t.sql(`insert into tab.bills (name, created_by_phone, created_by_name) select 'B' || n, $1, 'Many' from generate_series(1, 1050) n`, [phone]);
  assert.equal((await t.api(many, 'bills_mine')).data.length, 1050);
});

test('a refused edit changes nothing, and large prices fit', async () => {
  const b = await make(), before = await b.load();
  for (const bad of [
    { items: [{ ...b.items[0], name: 'Changed' }, { ...b.items[1], price: 'x' }] }, { items: [{ name: 'New', price: 1 }, { name: 'New', price: 2e9 }] },
    { items: [{ ...b.items[0], quantity: 1000 }] }, { items: [] }, { discount_amount: -1 }, { tip_percentage: 10001 }, { name: '' },
    { receipt_urls: Array.from({ length: 21 }, (_, i) => `${b.id}/${i}.jpg`) },
  ]) {
    assert.equal((await t.api(owner, 'bill_save', edited(b, { name: 'Changed', ...bad }))).status, 400, JSON.stringify(bad));
    assert.deepEqual(await b.load(), before);
  }
  const big = await make({ currency: 'IDR', items: [{ name: 'Hall', price: 1e9, quantity: 999 }], subtotal: 999e9, grand_total: 999e9 });
  assert.equal(big.items[0].price, 1e9); assert.equal(big.bill.grand_total, 999e9);
  assert.equal((await t.api(owner, 'bill_payers', { id: big.id, payers: [{ phone: OWNER, amount: 999e9 }] })).status, 200);
});

test('a fixed tip is accepted whatever percentage it works out to', async () => {
  const b = await make({ items: [{ name: 'Water', price: 0.01, quantity: 1 }], tip_fixed_amount: 200, tip_percentage: 2000000 });
  assert.equal(b.bill.tip_fixed_amount, 200);
  assert.equal((await t.api(owner, 'bill_save', edited(b, { tip_fixed_amount: 200, tip_percentage: -5 }))).status, 200);
});

test('the id of a deleted bill is never used again', async () => {
  const b = await make();
  assert.equal((await t.api(owner, 'bill_delete', { id: b.id })).status, 200);
  for (const who of [owner, sam]) {
    assert.equal((await t.api(who, 'bill_save', draft(b.id))).error.code, 'bill_deleted');
    assert.equal((await t.api(who, 'bill_save', { ...draft(b.id), edit: true, rev: b.rev })).error.code, 'bill_deleted');
    assert.equal((await t.api(who, 'receipt_upload', { kind: 'bill', id: b.id })).error.code, 'bill_deleted');
  }
  // Deleted directly in the database, or in the moment between the check and the insert.
  const c = await make();
  await t.sql('delete from tab.bills where id = $1', [c.id]);
  assert.equal((await t.api(owner, 'bill_save', draft(c.id))).error.code, 'bill_deleted');
  const id = crypto.randomUUID();
  const r = await meanwhile('bill_create', () => t.sql('insert into tab.deleted_bills (id) values ($1)', [id]), () => t.api(owner, 'bill_save', draft(id)));
  assert.equal(r.error.code, 'bill_deleted');
  assert.equal((await t.sql('select 1 from tab.bills where id = $1', [id])).length, 0);
});

test('a bill that could not be saved completely leaves nothing behind, and its id still works', async () => {
  const id = crypto.randomUUID();
  await t.sql(`create function tab.boom() returns trigger language plpgsql as $$ begin raise exception 'boom'; end $$`);
  await t.sql('create trigger boom before insert on tab.items for each row execute function tab.boom()');
  const log = console.error; console.error = () => {};
  const r = await t.api(owner, 'bill_save', draft(id));
  console.error = log;
  await t.sql('drop trigger boom on tab.items'); await t.sql('drop function tab.boom()');
  assert.equal(r.status, 500);
  assert.equal((await t.sql('select 1 from tab.bills where id = $1', [id])).length, 0);
  assert.equal((await t.api(owner, 'bill_save', draft(id))).status, 200);
});

test('an old edit page cannot undo newer items, notes, claims or photos', async () => {
  const b = await make(), save = extra => t.api(owner, 'bill_save', edited(b, extra)), changed = async (extra, why) => { const r = await save(extra); assert.equal(r.status, 409); assert.equal(r.error.code, 'bill_changed', why); return r.error.message; };
  assert.equal((await t.api(owner, 'bill_save', { ...edited(b), rev: undefined })).status, 400, 'a page that does not say what it loaded');
  // Claims do not block an edit that keeps them, but one the page never saw is not deleted.
  const [soup, fish] = b.items;
  await t.api(sam, 'claim_add', { bill_id: b.id, item_id: soup.id, unit_index: 1, guest_phone: SAM });
  assert.match(await changed({ items: [fish] }), /Someone claimed "Soup"/);
  assert.match(await changed({ items: [{ ...soup, quantity: 1 }, fish] }), /Someone claimed "Soup"/);
  assert.equal((await b.load()).claims.length, 1);
  assert.equal((await save({ name: 'Second' })).status, 200);

  // The page still has the first version: another tab's item, a guest's note and a new photo each count as a change.
  await changed({ name: 'Third' }, 'saved in another tab');
  const fresh = async () => Object.assign(b, await b.load());
  await fresh(); await t.sql(`insert into tab.items (bill_id, name, price) values ($1, 'Late', 5)`, [b.id]); await changed({}, 'a new item');
  await fresh(); await t.api(sam, 'item_edit', { item_id: soup.id, field: 'note', value: 'no onions' }); await changed({}, 'a note');
  await fresh(); await t.sql('update tab.bills set receipt_urls = $2 where id = $1', [b.id, [`${b.id}/new.jpg`]]); await changed({}, 'a photo');
  assert.equal((await b.load()).items.length, 3);
  // A photo that did not load on the page is kept when it saves.
  t.backend.files.set(`${b.id}/new.jpg`, { body: Buffer.from('x'), type: 'image/jpeg' });
  await fresh(); assert.equal((await save({ seen_receipts: [], receipt_urls: [] })).status, 200);
  await fresh(); assert.equal(b.bill.receipt_urls.length, 1);
  // Changed in the moment between the check and the write.
  const r = await meanwhile('bill_edit', () => t.sql(`update tab.items set price = 6 where bill_id = $1 and name = 'Late'`, [b.id]), () => save({ name: 'Race' }));
  assert.equal(r.error.code, 'bill_changed');
});

test('two photo uploads never get the same name', async () => {
  const b = await make(), slot = async () => (await t.api(owner, 'receipt_upload', { kind: 'bill', id: b.id, index: 0 })).data.path;
  assert.notEqual(await slot(), await slot());
});

test('items keep the id the page gave them, and never take one from another bill', async () => {
  const id = crypto.randomUUID(), other = await make(), b = await make({ items: [{ id, name: 'Tea', price: 3, quantity: 1 }, { id, name: 'Twice', price: 3, quantity: 1 }, { id: other.items[0].id, name: 'Not mine', price: 3, quantity: 1 }] });
  assert.equal(b.items[0].id, id); assert.equal(new Set(b.items.map(i => i.id)).size, 3); assert.notEqual(b.items[2].id, other.items[0].id);
  assert.deepEqual((await other.load()).items, other.items);
});

test('no claim lands or disappears once a bill is closed or its group finalized', async () => {
  const [g] = await t.sql(`insert into tab.groups (name, created_by) values ('Trip', $1) returning id`, [OWNER]);
  await t.sql(`insert into tab.group_members (group_id, phone, display_name) values ($1, $2, 'Alex')`, [g.id, OWNER]);
  for (const [code, end] of [['bill_closed', b => t.api(owner, 'bill_status', { id: b.id, status: 'closed' })], ['group_closed', () => t.api(owner, 'group_close', { id: g.id })]]) {
    await t.sql('update tab.groups set closed_at = null');
    const b = await make({ group_id: g.id, group_participants: [OWNER] }), item_id = b.items[0].id, guest = b.guests.find(x => x.phone === SAM);
    const { id: claim_id } = (await t.api(sam, 'claim_add', { bill_id: b.id, item_id, unit_index: 0, guest_phone: SAM })).data;
    for (const [fn, who, args] of [['claim_add', sam, { bill_id: b.id, item_id, unit_index: 1, guest_phone: SAM }], ['claim_remove', sam, { claim_id }], ['guest_remove', owner, { guest_id: guest.id }]]) {
      const r = await meanwhile(fn, () => end(b), () => t.api(who, fn, args));
      assert.equal(r.error?.code, code, fn);
      assert.deepEqual((await b.load()).claims.map(c => c.id), [claim_id], fn);
      await t.sql(`update tab.bills set status = 'active'`); await t.sql('update tab.groups set closed_at = null');
    }
  }
});

test('joining accounts never lists one person twice as a payer', async () => {
  const b = await make(), g = (await t.api(null, 'session_guest', { bill_id: b.id, name: 'Sammy' })).data, from = g.user.phone;
  const pay = () => t.api(owner, 'bill_payers', { id: b.id, payers: [{ phone: SAM, amount: 10 }, { phone: from, amount: 5 }] });
  // The guest becomes a payer after the merge was started.
  assert.deepEqual((await meanwhile('guest_merge', pay, () => t.api(sam, 'guest_merge', { bill_id: b.id, bill_token: g.token }))).data, { merged: false });
  assert.deepEqual((await b.load()).bill.payers, [{ phone: SAM, amount: 10 }, { phone: from, amount: 5 }]);
  await t.api(owner, 'bill_payers', { id: b.id, payers: [{ phone: SAM, amount: 15 }] });
  assert.deepEqual((await t.api(sam, 'guest_merge', { bill_id: b.id, bill_token: g.token })).data, { merged: true });
  const after = await b.load();
  assert.deepEqual(after.bill.payers, [{ phone: SAM, amount: 15 }]); assert.equal(after.guests.filter(x => x.phone === SAM).length, 1);
});

test('receipt scans need a current account session, not an old token or a bill link', async () => {
  const { default: scan } = await import('../api/parse-receipt.js');
  const phone = '5550109001', token = await t.login(phone);
  const status = async tok => {
    let code = 200;
    const res = { setHeader() {}, status(c) { code = c; return this; }, json() { return this; }, end() { return this; } };
    // No image: a session that is let in gets 400 and nothing is ever sent to the paid service.
    await scan({ method: 'POST', headers: { origin: 'http://localhost:3000', ...(tok ? { authorization: 'Bearer ' + tok } : {}) }, body: {} }, res);
    return code;
  };
  assert.equal(await status(token), 400);
  assert.equal(await status(null), 401);
  assert.equal(await status(mintBillToken(phone, crypto.randomUUID())), 401);
  await t.sql('insert into tab.user_secrets (phone, pin_hash, session_version) values ($1, $2, 2)', [phone, 'x']);
  assert.equal(await status(token), 401);
  assert.equal(await status(mintToken(phone, 2)), 400);
});
