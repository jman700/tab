import test from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import { start } from '../scripts/local/harness.mjs';

const OWNER = '5550100001', SAM = '5550100002', PAT = '5550100003', OUT = '5550100009';
const draft = (id, extra = {}) => ({ id, name: 'Dinner', owner_name: 'Alex', currency: 'USD', tip_percentage: 0, tip_split_type: 'proportional', tax_items: [], items: [{ name: 'Soup', price: 10, quantity: 2 }, { name: 'Fish', price: 20, quantity: 1 }], ...extra });

let t, owner, sam, pat, out;
test.before(async () => {
  t = await start();
  [owner, sam, pat, out] = [await t.login(OWNER, 'Alex'), await t.login(SAM, 'Sam'), await t.login(PAT, 'Pat'), await t.login(OUT, 'Out')];
});
test.after(() => t.stop());

async function make(extra) {
  const id = crypto.randomUUID();
  assert.equal((await t.api(owner, 'bill_save', draft(id, extra))).status, 200);
  await t.api(owner, 'guests_add', { id, guests: [{ name: 'Sam', phone: SAM }, { name: 'Pat', phone: PAT }] });
  const load = async () => (await t.api(owner, 'bill_load', { id, for_edit: true })).data;
  const guest = async phone => (await load()).guests.find(g => g.phone === phone);
  const confirm = async (who, phone) => assert.equal((await t.api(who, 'guest_update', { guest_id: (await guest(phone)).id, patch: { has_confirmed: true } })).status, 200);
  return { id, load, guest, confirm, ...(await load()) };
}
const edited = (b, extra = {}) => ({ ...draft(b.id), edit: true, rev: b.rev, seen_claims: b.claims.map(c => c.id), seen_receipts: [], receipt_urls: [], items: b.items, ...extra });
const quiet = async run => { const log = console.error; console.error = () => {}; try { return await run(); } finally { console.error = log; } };

// ── "I paid" ────────────────────────────────────────────────
test('a guest can say they paid and take it back, but never mark themself paid', async () => {
  const b = await make(), g = await b.guest(SAM), say = (who, on, id = g.id) => t.api(who, 'guest_update', { guest_id: id, patch: { says_paid: on } });
  assert.equal(g.says_paid_at, null);
  const said = await say(sam, true);
  assert.equal(said.status, 200);
  assert.ok(Math.abs(new Date(said.data.says_paid_at) - Date.now()) < 60000);
  assert.equal(said.data.has_paid, false);
  assert.equal((await say(sam, false)).data.says_paid_at, null);

  assert.equal((await t.api(sam, 'guest_update', { guest_id: g.id, patch: { has_paid: true } })).status, 403);
  assert.equal((await t.api(sam, 'guest_update', { guest_id: g.id, patch: { says_paid_at: '2020-01-01T00:00:00Z' } })).status, 400);
  // Only for yourself: not another guest, not the owner for someone else, not a stranger.
  assert.equal((await say(pat, true)).status, 403);
  assert.equal((await say(owner, true)).status, 403);
  assert.equal((await say(out, true)).status, 403);
  assert.equal((await b.guest(SAM)).says_paid_at, null);
});

test('the owner has the final word on paid; taking paid back also clears what the guest said', async () => {
  const b = await make(), g = await b.guest(SAM), paid = on => t.api(owner, 'guest_update', { guest_id: g.id, patch: { has_paid: on } });
  await t.api(sam, 'guest_update', { guest_id: g.id, patch: { says_paid: true } });
  const yes = (await paid(true)).data;
  assert.equal(yes.has_paid, true); assert.ok(yes.says_paid_at);
  const no = (await paid(false)).data;
  assert.equal(no.has_paid, false); assert.equal(no.says_paid_at, null);
  assert.equal((await b.guest(SAM)).says_paid_at, null);
});

test('saying you paid works on a closed bill and from a bill link, for that guest only', async () => {
  const b = await make();
  const link = (await t.api(null, 'session_guest', { bill_id: b.id, name: 'Walk-in' })).data, me = await b.guest(link.user.phone), sam_ = await b.guest(SAM);
  await t.api(owner, 'bill_status', { id: b.id, status: 'closed' });
  assert.ok((await t.api(link.token, 'guest_update', { guest_id: me.id, patch: { says_paid: true } })).data.says_paid_at);
  assert.equal((await t.api(link.token, 'guest_update', { guest_id: sam_.id, patch: { says_paid: true } })).status, 403);
  assert.ok((await t.api(sam, 'guest_update', { guest_id: sam_.id, patch: { says_paid: true } })).data.says_paid_at);
  // Still nothing else on a closed bill.
  assert.equal((await t.api(sam, 'guest_update', { guest_id: sam_.id, patch: { says_paid: false, headcount: 2 } })).error.code, 'bill_closed');
  // A link for another bill does not reach this one.
  const other = await make(), far = (await t.api(null, 'session_guest', { bill_id: other.id, name: 'Far' })).data;
  assert.equal((await t.api(far.token, 'guest_update', { guest_id: me.id, patch: { says_paid: true } })).error.code, 'wrong_bill');
});

// ── Split what's left ───────────────────────────────────────
test('split what is left: every unclaimed unit goes to everyone, claimed ones stay as they are', async () => {
  const b = await make(), [soup, fish] = b.items;
  await t.api(sam, 'claim_add', { bill_id: b.id, item_id: soup.id, unit_index: 0, guest_phone: SAM });
  await b.confirm(sam, SAM); await b.confirm(pat, PAT);
  const r = await t.api(owner, 'claim_split_rest', { id: b.id });
  assert.equal(r.status, 200);
  assert.equal(r.data.units, 2); assert.equal(r.data.claims.length, 6);
  const after = await b.load(), who = (item, unit) => after.claims.filter(c => c.item_id === item && c.unit_index === unit).map(c => c.guest_phone).sort();
  assert.deepEqual(who(soup.id, 0), [SAM]);
  assert.deepEqual(who(soup.id, 1), [OWNER, SAM, PAT]);
  assert.deepEqual(who(fish.id, 0), [OWNER, SAM, PAT]);
  assert.deepEqual(after.claims.map(c => c.id).sort(), [...r.data.claims.map(c => c.id), after.claims.find(c => c.item_id === soup.id && c.unit_index === 0).id].sort());
  // Everyone's items changed, so everyone is asked to confirm again.
  assert.ok(after.guests.every(g => !g.has_confirmed));
  // Nothing left: a second tap adds nothing and leaves "confirmed" alone.
  await b.confirm(sam, SAM);
  const again = await t.api(owner, 'claim_split_rest', { id: b.id });
  assert.deepEqual([again.data.units, again.data.claims.length], [0, 0]);
  assert.equal((await b.guest(SAM)).has_confirmed, true);
});

test('split what is left can be undone, and only takes back claims of that bill', async () => {
  const b = await make(), other = await make(), [soup] = b.items;
  const mine = (await t.api(sam, 'claim_add', { bill_id: b.id, item_id: soup.id, unit_index: 0, guest_phone: SAM })).data;
  const far = (await t.api(sam, 'claim_add', { bill_id: other.id, item_id: other.items[0].id, unit_index: 0, guest_phone: SAM })).data;
  const made = (await t.api(owner, 'claim_split_rest', { id: b.id })).data.claims.map(c => c.id);
  await b.confirm(pat, PAT); await b.confirm(owner, OWNER);
  // Pat already let go of one part; undo still works for the rest.
  await t.api(pat, 'claim_remove', { claim_id: (await b.load()).claims.find(c => c.guest_phone === PAT).id });
  await b.confirm(pat, PAT);
  assert.equal((await t.api(sam, 'claim_split_undo', { id: b.id, claim_ids: made })).status, 403);
  const r = await t.api(owner, 'claim_split_undo', { id: b.id, claim_ids: [...made, far.id, 'nonsense'] });
  assert.equal(r.status, 200); assert.equal(r.data.removed, made.length - 1);
  assert.deepEqual((await b.load()).claims.map(c => c.id), [mine.id]);
  assert.equal((await other.load()).claims.length, 1);
  assert.ok((await b.load()).guests.every(g => !g.has_confirmed));
});

test('split what is left is for the owner, on an open bill', async () => {
  const b = await make();
  for (const who of [sam, out]) assert.equal((await t.api(who, 'claim_split_rest', { id: b.id })).status, 403);
  const link = (await t.api(null, 'session_guest', { bill_id: b.id, name: 'Walk-in' })).data;
  assert.equal((await t.api(link.token, 'claim_split_rest', { id: b.id })).error.code, 'needs_account');
  assert.equal((await t.api(link.token, 'claim_split_undo', { id: b.id, claim_ids: [] })).error.code, 'needs_account');
  await t.api(owner, 'bill_status', { id: b.id, status: 'closed' });
  assert.equal((await t.api(owner, 'claim_split_rest', { id: b.id })).error.code, 'bill_closed');
  assert.equal((await t.api(owner, 'claim_split_undo', { id: b.id, claim_ids: [] })).error.code, 'bill_closed');
  assert.equal((await b.load()).claims.length, 0);
});

// ── Editing a bill ──────────────────────────────────────────
test('editing an item someone claimed takes back their "confirmed", and only theirs', async () => {
  const b = await make({ items: [{ name: 'Soup', price: 10, quantity: 2 }, { name: 'Fish', price: 20, quantity: 1 }, { name: 'Rice', price: 4, quantity: 1 }] }), [soup, fish, rice] = b.items;
  await t.api(sam, 'claim_add', { bill_id: b.id, item_id: soup.id, unit_index: 0, guest_phone: SAM });
  await t.api(pat, 'claim_add', { bill_id: b.id, item_id: fish.id, unit_index: 0, guest_phone: PAT });
  await t.api(owner, 'claim_add', { bill_id: b.id, item_id: rice.id, unit_index: 0, guest_phone: OWNER });
  const all = async () => { for (const [who, phone] of [[sam, SAM], [pat, PAT], [owner, OWNER]]) await b.confirm(who, phone); };
  const save = async items => assert.equal((await t.api(owner, 'bill_save', edited({ id: b.id, ...await b.load() }, { items }))).status, 200);
  const confirmed = async () => (await b.load()).guests.filter(g => g.has_confirmed).map(g => g.phone).sort();

  await all(); await save([soup, fish, rice]);                                   // nothing changed
  assert.deepEqual(await confirmed(), [OWNER, SAM, PAT]);
  await save([{ ...soup, name: 'Miso soup', note: 'hot' }, fish, rice]);         // a name or note is not a different order
  assert.deepEqual(await confirmed(), [OWNER, SAM, PAT]);
  await save([{ ...soup, name: 'Miso soup', note: 'hot', price: 12 }, fish, rice]); // price
  assert.deepEqual(await confirmed(), [OWNER, PAT]);
  await all(); await save([{ ...soup, name: 'Miso soup', note: 'hot', price: 12 }, { ...fish, discount: 5 }, rice]); // discount
  assert.deepEqual(await confirmed(), [OWNER, SAM]);
  await all(); await save([{ ...soup, name: 'Miso soup', note: 'hot', price: 12, quantity: 3 }, { ...fish, discount: 5 }, rice]); // quantity
  assert.deepEqual(await confirmed(), [OWNER, PAT]);
  await all(); await save([{ ...soup, name: 'Miso soup', note: 'hot', price: 12, quantity: 3 }, { ...fish, discount: 5 }]);   // removed
  assert.deepEqual(await confirmed(), [SAM, PAT]);
  await all(); await save([{ ...soup, name: 'Miso soup', note: 'hot', price: 12, quantity: 3 }, { ...fish, discount: 5 }, { name: 'Tea', price: 3, quantity: 1 }]); // a new item nobody has
  assert.deepEqual(await confirmed(), [OWNER, SAM, PAT]);
});

// ── Before the migration is applied ─────────────────────────
// Last in this file: it takes the new column and functions away, as on a database that does not have them yet.
test('without the new column and functions nothing crashes', async () => {
  const b = await make(), g = await b.guest(SAM);
  await t.sql('alter table tab.guests drop column says_paid_at');
  await t.sql('drop function tab.claims_split_rest(uuid)'); await t.sql('drop function tab.claims_remove_many(uuid, uuid[])');
  await quiet(async () => {
    const said = await t.api(sam, 'guest_update', { guest_id: g.id, patch: { says_paid: true } });
    assert.equal(said.error.code, 'not_ready'); assert.equal(said.error.message, 'Not available yet. Try again in a minute.');
    // The owner can still mark paid and take it back.
    assert.equal((await t.api(owner, 'guest_update', { guest_id: g.id, patch: { has_paid: true } })).data.has_paid, true);
    assert.equal((await t.api(owner, 'guest_update', { guest_id: g.id, patch: { has_paid: false } })).data.has_paid, false);
    assert.equal((await t.api(owner, 'guest_update', { guest_id: g.id, patch: { has_paid: true, headcount: 2 } })).data.headcount, 2);
    for (const [op, args] of [['claim_split_rest', { id: b.id }], ['claim_split_undo', { id: b.id, claim_ids: [crypto.randomUUID()] }]])
      assert.equal((await t.api(owner, op, args)).error.code, 'not_ready', op);
  });
  assert.equal((await b.load()).guests.find(x => x.phone === SAM).says_paid_at, undefined);
});
