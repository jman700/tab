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
  const load = async () => (await t.api(owner, 'bill_load', { id })).data;
  return { id, load, ...(await load()) };
}
const edited = (b, extra = {}) => ({ ...draft(b.id), edit: true, receipt_urls: b.bill.receipt_urls, items: b.items, ...extra });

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
  assert.equal((await t.api(owner, 'bill_save', edited(b, { items: [{ ...soup, quantity: 1 }, b.items[1]] }))).status, 200);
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
  const { bill } = await b.load();
  assert.equal(bill.receipt_urls.length, 2);
  await t.api(owner, 'bill_save', edited(b, { receipt_urls: [bill.receipt_urls[1]] })); // the browser sends signed links back
  assert.deepEqual([...t.backend.files.keys()].filter(k => k.startsWith(b.id)), [paths[1]]);
});

test('strangers cannot edit, close, delete or remove guests', async () => {
  const b = await make(), g = b.guests.find(x => x.phone === SAM);
  for (const [op, args] of [['bill_save', edited(b)], ['bill_status', { id: b.id, status: 'closed' }], ['bill_delete', { id: b.id }], ['guest_remove', { guest_id: g.id }], ['guest_update', { guest_id: g.id, patch: { has_paid: true } }]])
    assert.equal((await t.api(out, op, args)).status, 403, op);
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
