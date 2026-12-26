// Restaurant guide API: who sees what, and that nobody's rating is ever lost.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import { start } from '../scripts/local/harness.mjs';

const PHONES = { alex: '5550200001', sam: '5550200002', pat: '5550200003', kim: '5550200004' };
let t, T = {}, city, shared;

before(async () => {
  t = await start({ seed: false });
  for (const [k, p] of Object.entries(PHONES)) T[k] = await t.login(p, k[0].toUpperCase() + k.slice(1));
  city = (await t.sql(`insert into tab.cities (name, region) values ('Testville', 'FL') returning id`))[0].id;
});
after(() => t.stop());

// Every response is searched for phone numbers.
async function call(who, op, args = {}) {
  const r = await t.api(T[who], op, args), text = JSON.stringify([r.data, r.error]);
  for (const p of Object.values(PHONES)) assert.ok(!text.includes(p), `${op} returned a phone number`);
  assert.ok(!/created_by|entered_by"|_phone/.test(text), `${op} returned an internal field`);
  return r;
}
const good = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[1]}: ${JSON.stringify(r.error)}`); return r.data; };
const fails = async (status, code, ...a) => { const r = await call(...a); assert.equal(r.status, status, `${a[1]} should fail: ${JSON.stringify(r.data)}`); if (code) assert.equal(r.error.code, code); };

const link = (a = 'alex', b = 'sam') => t.sql(`insert into tab.partner_links (requester_phone, partner_phone, status) values ($1, $2, 'accepted')`, [PHONES[a], PHONES[b]]);
const unlink = () => t.sql('delete from tab.partner_links');
const seedPlace = async (name, extra = {}) => (await t.sql(`insert into tab.restaurants (city_id, name, is_seed, cuisine, michelin, price_level, closed) values ($1, $2, true, $3, $4, $5, $6) returning id`, [city, name, extra.cuisine || '', extra.michelin || null, extra.price || null, !!extra.closed]))[0].id;
// Each test starts with no visits, no links, one shared place.
async function fresh({ linked = true } = {}) {
  for (const x of ['visits', 'restaurants', 'partner_links', 'wants', 'bills', 'user_cities']) await t.sql(`delete from tab.${x}`);
  t.backend.files.clear();
  shared = await seedPlace('Kaya');
  if (linked) await link();
}
const visit = (extra = {}) => ({ restaurant_id: shared, visited_on: '2026-05-01', people: ['me', 'partner'], currency: 'USD', rating: {}, dishes: [], receipt_paths: [], ...extra });
const dish = (name, rating = {}, extra = {}) => ({ name, price: 10, quantity: 1, rating, ...extra });
async function upload(who, kind = 'photo') { const slot = await good(who, 'guide_upload', { kind }); assert.equal((await t.upload(slot)).status, 200); return slot.path; }
async function makeBill(owner, guests = [], extra = {}) {
  const b = { name: 'Kaya', tip_percentage: 20, tax_items: '[{"label":"Tax","amount":4.1}]', ...extra };
  const cols = Object.keys(b);
  const id = (await t.sql(`insert into tab.bills (created_by_phone, created_by_name, ${cols}) values ($1, 'x', ${cols.map((_, i) => '$' + (i + 2))}) returning id`, [PHONES[owner], ...Object.values(b)]))[0].id;
  for (const g of guests) await t.sql(`insert into tab.guests (bill_id, name, phone) values ($1, 'x', $2)`, [id, PHONES[g]]);
  await t.sql(`insert into tab.items (bill_id, name, price, quantity, discount, position) values ($1, 'Inasal', 28, 1, 3, 0), ($1, 'Beer', 6, 1, 0, 1), ($1, 'Beer', 6, 2, 0, 2)`, [id]);
  await t.sql(`update tab.bills set receipt_urls = $2 where id = $1`, [id, [`${id}/1.jpg`]]);
  t.backend.files.set(`${id}/1.jpg`, { body: 'x', type: 'image/jpeg' });
  return id;
}

test('every op needs an account', async () => {
  for (const op of ['guide_home', 'cities_list', 'city_add', 'cities_set', 'places_search', 'place_get', 'place_save', 'place_want', 'location_save', 'location_remove', 'place_delete', 'visit_get', 'visit_save', 'visit_delete', 'visit_from_bill', 'guide_upload', 'photo_add', 'photo_remove', 'tonight']) {
    assert.equal((await t.api(null, op)).status, 401, op);
  }
});

test('partner sees everything from their own side; a stranger sees and changes nothing', async () => {
  await fresh();
  const photo = await upload('alex');
  const { id } = await good('alex', 'visit_save', visit({ people: ['me'], rating: { me: { score: 9, note: 'secret spot', note_private: true, again: true } }, dishes: [dish('Laing', { me: { score: 7 } }, { photo_paths_add: [photo] })] }));
  const seen = await good('sam', 'visit_get', { id });
  assert.deepEqual(seen.people, ['partner']);
  assert.deepEqual(seen.rating, { me: null, partner: { score: 9, note: 'secret spot', note_private: true, again: true, entered_by_other: false } });
  assert.equal(seen.can_delete, false); assert.equal(seen.dishes[0].photos[0].mine, false);
  const place = await good('sam', 'place_get', { id: shared });
  assert.equal(place.scores.partner, 9); assert.equal(place.dishes[0].rating.partner.score, 7); assert.equal(place.visits.length, 1);

  const stranger = await good('pat', 'place_get', { id: shared });
  assert.deepEqual([stranger.visits, stranger.photos, stranger.dishes, stranger.scores], [[], [], [], { me: null, partner: null }]);
  assert.equal((await good('pat', 'guide_home', { city_id: city })).been.length, 0);
  await fails(404, 'visit_not_found', 'pat', 'visit_get', { id });
  await fails(404, 'visit_not_found', 'pat', 'visit_save', { ...visit(), id, people: ['me'] });
  await fails(404, 'visit_not_found', 'pat', 'visit_delete', { id });
  await fails(403, 'not_yours', 'sam', 'visit_delete', { id });
  await fails(404, null, 'pat', 'photo_remove', { id: seen.dishes[0].photos[0].id });
  await fails(404, null, 'sam', 'photo_remove', { id: seen.dishes[0].photos[0].id });
});

test('unlinking: shared visits stay with both, solo visits go, private notes close', async () => {
  await fresh();
  const both = (await good('alex', 'visit_save', visit({ rating: { me: { score: 9, note: 'mine only', note_private: true } }, dishes: [dish('Laing', { me: { score: 8 } })] }))).id;
  const laing = (await good('sam', 'visit_get', { id: both })).dishes[0].id;
  await good('sam', 'visit_save', { id: both, rating: { me: { score: 4 } }, dishes: [{ id: laing, name: 'Laing', price: 10, quantity: 1 }] });
  const solo = (await good('sam', 'visit_save', visit({ people: ['me'], visited_on: '2026-06-01', rating: { me: { score: 10 } } }))).id;
  await unlink();
  await fails(404, null, 'alex', 'visit_get', { id: solo });
  const a = await good('alex', 'visit_get', { id: both }), s = await good('sam', 'visit_get', { id: both });
  assert.equal(a.rating.me.score, 9); assert.equal(a.rating.partner.score, 4); assert.deepEqual(a.people, ['me', 'partner']);
  assert.equal(s.rating.partner.score, 9); assert.equal(s.rating.partner.note, null);
  assert.equal(s.dishes[0].rating.partner.score, 8);
  assert.equal((await good('alex', 'place_get', { id: shared })).visits.length, 1);
  // Still editable by who logged it, but no longer able to rate for the other or take them off.
  const r = await good('alex', 'visit_save', { id: both, rating: { me: { score: 3 }, partner: { score: 1 } } });
  assert.deepEqual(r.skipped, ['restaurant']);
  await good('alex', 'visit_save', { id: both, people: ['me'] });
  assert.deepEqual((await good('sam', 'visit_get', { id: both })).people, ['me', 'partner']);
  assert.equal((await good('sam', 'visit_get', { id: both })).rating.me.score, 4);
  await fails(400, 'no_partner', 'alex', 'visit_save', visit());

  // A new partner of Alex sees Alex's side only, and never Sam's rating.
  await link('alex', 'kim');
  const k = await good('kim', 'visit_get', { id: both });
  assert.deepEqual([k.people, k.rating.me, k.rating.partner.score], [['partner'], null, 3]);
  assert.equal((await good('alex', 'guide_home', { city_id: city })).been[0].scores.partner, null);
  assert.equal((await good('alex', 'visit_get', { id: both })).partner_name, 'Sam');
  // Saving what was read does not add Kim to an evening with Sam.
  await good('alex', 'visit_save', { id: both, people: ['me', 'partner'] });
  assert.equal((await t.sql('select count(*)::int n from tab.visit_people where visit_id = $1', [both]))[0].n, 2);
});

test('rating for a partner: labelled, replaced by their own, never written over it', async () => {
  await fresh();
  const { id, skipped } = await good('alex', 'visit_save', visit({ rating: { me: { score: 9 }, partner: { score: 6, note: 'I think' } }, dishes: [dish('Laing', { partner: { score: 5 } })] }));
  assert.deepEqual(skipped, []);
  let s = await good('sam', 'visit_get', { id });
  assert.equal(s.rating.me.entered_by_other, true); assert.equal(s.rating.me.score, 6);
  const laing = s.dishes[0].id, keep = extra => [{ id: laing, name: 'Laing', price: 10, quantity: 1, ...extra }];
  assert.deepEqual((await good('alex', 'visit_save', { id, rating: { partner: { score: 7 } } })).skipped, []); // still Alex's guess
  await good('sam', 'visit_save', { id, rating: { me: { score: 4 } }, dishes: keep({ rating: { me: { score: 2 } } }) });
  s = await good('sam', 'visit_get', { id });
  assert.deepEqual([s.rating.me.score, s.rating.me.note, s.rating.me.entered_by_other], [4, 'I think', false]);
  const again = await good('alex', 'visit_save', { id, rating: { partner: { score: 10 } }, dishes: keep({ rating: { partner: { score: 10 } } }) });
  assert.deepEqual(again.skipped, ['restaurant', 'Laing']);
  // Clearing it is not possible either, and sending it back unchanged is not reported.
  assert.deepEqual((await good('alex', 'visit_save', { id, rating: { partner: { score: null, note: null, again: null } } })).skipped, ['restaurant']);
  assert.deepEqual((await good('alex', 'visit_save', { id, rating: { partner: s.rating.me } })).skipped, []);
  s = await good('sam', 'visit_get', { id });
  assert.deepEqual([s.rating.me.score, s.dishes[0].rating.me.score, s.rating.partner.score], [4, 2, 9]);
});

test('omitted ratings stay, an empty one deletes only my own row', async () => {
  await fresh();
  const { id } = await good('alex', 'visit_save', visit({ rating: { me: { score: 9, note: 'x' }, partner: { score: 5 } } }));
  await good('alex', 'visit_save', { id, visited_on: '2026-05-02' });
  await good('alex', 'visit_save', { id, rating: { me: null } });
  assert.equal((await good('alex', 'visit_get', { id })).rating.me.score, 9);
  await good('alex', 'visit_save', { id, rating: { me: { score: null, note: '', again: null } } });
  const x = await good('alex', 'visit_get', { id });
  assert.equal(x.rating.me, null); assert.equal(x.rating.partner.score, 5); assert.equal(x.visited_on, '2026-05-02');
});

test('partner edits a visit they were not at: "partner" is the one who was', async () => {
  await fresh();
  const { id } = await good('alex', 'visit_save', visit({ people: ['me'], rating: { me: { score: 9 } } }));
  await good('sam', 'visit_save', { id, people: ['partner'], total: 50, dishes: [dish('Halo-halo', { partner: { score: 8 } })] });
  let a = await good('alex', 'visit_get', { id });
  assert.deepEqual([a.people, a.total, a.rating.me.score, a.dishes[0].rating.me.score, a.dishes[0].rating.me.entered_by_other], [['me'], 50, 9, 8, true]);
  await fails(400, 'not_there', 'sam', 'visit_save', { id, people: ['partner'], rating: { me: { score: 5 } } });
  await fails(403, 'not_creator', 'sam', 'visit_save', { id, people: ['me', 'partner'], rating: { me: { score: 5 } } });
  assert.equal((await good('sam', 'visit_get', { id })).can_edit_people, false);
  await good('alex', 'visit_save', { id, people: ['me', 'partner'] });
  await good('sam', 'visit_save', { id, rating: { me: { score: 5 } } });
  a = await good('alex', 'visit_get', { id });
  assert.deepEqual([a.people, a.rating.partner.score], [['me', 'partner'], 5]);
  // Alex cannot take Sam off now that Sam rated it; Sam can.
  assert.deepEqual((await good('alex', 'visit_save', { id, people: ['me'] })).kept, ['partner']);
  assert.deepEqual((await good('alex', 'visit_get', { id })).people, ['me', 'partner']);
  await good('sam', 'visit_save', { id, people: ['partner'] });
  a = await good('alex', 'visit_get', { id });
  assert.deepEqual([a.people, a.rating.partner], [['me'], null]);
});

test('two people saving the same visit at once both survive', async () => {
  await fresh();
  const { id } = await good('alex', 'visit_save', visit({ dishes: [dish('Laing'), dish('Kinilaw')] }));
  for (let round = 1; round <= 8; round++) {
    const dishes = (await good('alex', 'visit_get', { id })).dishes, s = who => (round + who) % 10 + 1;
    const body = (me, partner) => ({ id, rating: { me: { score: me }, partner: { score: partner } }, dishes: dishes.map(d => ({ id: d.id, name: d.name, price: 1, quantity: 1, rating: { me: { score: me } } })) });
    await Promise.all([good('alex', 'visit_save', body(s(0), 1)), good('sam', 'visit_save', body(s(4), 1))]);
    const x = await good('alex', 'visit_get', { id });
    assert.deepEqual([x.rating.me.score, x.rating.partner.score], [s(0), s(4)]);
    for (const d of x.dishes) assert.deepEqual([d.rating.me.score, d.rating.partner.score], [s(0), s(4)]);
  }
});

test('dishes left out are removed, unless the other person rated or photographed them', async () => {
  await fresh();
  const mine = await upload('alex'), theirs = await upload('sam');
  const { id } = await good('alex', 'visit_save', visit({ dishes: [dish('One', {}, { photo_paths_add: [mine] }), dish('Two'), dish('Three'), dish('Four', { partner: { score: 3 } })] }));
  const d = (await good('sam', 'visit_get', { id })).dishes, back = x => ({ id: x.id, name: x.name, price: 10, quantity: 1 });
  await good('sam', 'visit_save', { id, dishes: [back(d[0]), { ...back(d[1]), rating: { me: { score: 6 } } }, { ...back(d[2]), photo_paths_add: [theirs] }, back(d[3])] });
  assert.deepEqual((await good('alex', 'visit_save', { id, dishes: [dish('Five')] })).kept.sort(), ['Three', 'Two']);
  assert.deepEqual((await good('alex', 'visit_get', { id })).dishes.map(x => x.name).sort(), ['Five', 'Three', 'Two']);
  assert.ok(!t.backend.files.has(mine)); assert.ok(t.backend.files.has(theirs));
  // Leaving dishes out of the request changes none; a dish id from another visit makes a new dish.
  await good('alex', 'visit_save', { id, tip: 1 });
  assert.equal((await good('alex', 'visit_get', { id })).dishes.length, 3);
  const other = (await good('alex', 'visit_save', visit({ people: ['me'], dishes: [{ ...dish('Stolen'), id: d[1].id }] }))).id;
  assert.notEqual((await good('alex', 'visit_get', { id: other })).dishes[0].id, d[1].id);
});

test('photos and receipts: only my own uploads or the linked bill; files are cleaned up', async () => {
  await fresh();
  const p1 = await upload('alex'), p2 = await upload('alex'), r1 = await upload('alex', 'receipt'), foreign = await upload('pat'), sams = await upload('sam');
  assert.match(p1, /^guide\/p[0-9a-f]{12}\/[0-9a-f-]{36}\.jpg$/);
  const billId = await makeBill('pat');
  for (const path of [foreign, sams, `${billId}/1.jpg`, p1.replace(/[^/]+$/, '../' + foreign.split('/').slice(1).join('/')), p1 + '/x.jpg', 'guide/x.jpg', 7, null]) {
    await fails(400, 'bad_path', 'alex', 'visit_save', visit({ photo_paths_add: [path] }));
    await fails(400, 'bad_path', 'alex', 'visit_save', visit({ receipt_paths: [path] }));
    await fails(400, 'bad_path', 'alex', 'visit_save', visit({ dishes: [dish('x', {}, { photo_paths_add: [path] })] }));
    await fails(400, 'bad_path', 'alex', 'photo_add', { restaurant_id: shared, paths: [path] });
  }
  assert.equal((await t.sql('select count(*)::int n from tab.visits'))[0].n, 0);
  const { id } = await good('alex', 'visit_save', visit({ photo_paths_add: [p1, p1], receipt_paths: [r1] }));
  let x = await good('sam', 'visit_get', { id });
  assert.equal(x.photos.length, 1); assert.equal(x.receipts[0].path, r1); assert.match(x.receipts[0].url, /^http/);
  // Sam saves with the receipt already there, plus one of their own; cannot remove Alex's photo.
  await good('sam', 'visit_save', { id, receipt_paths: [r1, sams], photo_ids_remove: [x.photos[0].id] });
  x = await good('alex', 'visit_get', { id });
  assert.equal(x.receipts.length, 2); assert.equal(x.photos.length, 1);
  await good('alex', 'visit_save', { id, receipt_paths: [r1], receipt_paths_remove: [sams], photo_ids_remove: [x.photos[0].id], photo_paths_add: [p2] });
  assert.ok(!t.backend.files.has(sams)); assert.ok(!t.backend.files.has(p1));
  await good('alex', 'photo_add', { restaurant_id: shared, paths: [await upload('alex')] });
  const place = await good('sam', 'place_get', { id: shared });
  assert.equal(place.photos.length, 2); assert.ok(place.photo_url);
  const loose = (await good('alex', 'place_get', { id: shared })).photos.find(p => p.mine);
  await good('alex', 'photo_remove', { id: loose.id });
  await good('alex', 'visit_delete', { id });
  assert.ok(!t.backend.files.has(p2)); assert.ok(!t.backend.files.has(r1));
  await fails(404, null, 'alex', 'visit_get', { id });
  await fails(404, null, 'alex', 'photo_add', { restaurant_id: crypto.randomUUID(), paths: [await upload('alex')] });
});

test('a visit from a bill: money, dishes, guess, one visit per bill', async () => {
  await fresh();
  const bill = await makeBill('alex', ['sam'], { name: 'Dinner at Kayá', discount_amount: 2 });
  await fails(403, 'not_on_bill', 'pat', 'visit_from_bill', { bill_id: bill });
  await fails(403, 'not_on_bill', 'pat', 'visit_save', visit({ people: ['me'], bill_id: bill }));
  const f = await good('sam', 'visit_from_bill', { bill_id: bill });
  assert.deepEqual([f.subtotal, f.tax, f.tip, f.total], [41, 4.1, 9.2, 54.3]);
  assert.deepEqual(f.dishes, [{ name: 'Inasal', price: 25, quantity: 1 }, { name: 'Beer', price: 6, quantity: 3 }]);
  assert.equal(f.restaurant_guess.id, shared); assert.equal(f.existing_visit_id, null);
  await t.sql('update tab.bills set tax_included = true where id = $1', [bill]);
  assert.equal((await good('alex', 'visit_from_bill', { bill_id: bill })).tax, 0);

  // Both save it at the same moment: one visit, both ratings.
  const save = score => visit({ bill_id: bill, receipt_paths: f.receipt_paths, rating: { me: { score } }, dishes: f.dishes.map(d => ({ ...d, rating: { me: { score } } })) });
  const [a, s] = await Promise.all([good('alex', 'visit_save', save(9)), good('sam', 'visit_save', save(4))]);
  assert.equal(a.id, s.id);
  const x = await good('alex', 'visit_get', { id: a.id });
  assert.deepEqual([x.rating.me.score, x.rating.partner.score, x.dishes.length, x.bill_id], [9, 4, 2, bill]);
  for (const d of x.dishes) assert.deepEqual([d.rating.me.score, d.rating.partner.score], [9, 4]);
  assert.equal((await good('alex', 'visit_save', save(8))).id, a.id);
  assert.equal((await good('sam', 'visit_from_bill', { bill_id: bill })).existing_visit_id, a.id);
  assert.equal((await t.sql('select count(*)::int n from tab.visits'))[0].n, 1);
  await good('alex', 'visit_delete', { id: x.id }).catch(() => good('sam', 'visit_delete', { id: x.id }));
  assert.ok(t.backend.files.has(`${bill}/1.jpg`)); // the bill keeps its receipt
});

test('bill amounts match the bill page (fees, tax in prices, fixed tip)', async () => {
  await fresh();
  const page = vm.createContext({ console, Intl, setTimeout, clearTimeout });
  vm.runInContext(fs.readFileSync(new URL('../js/utils.js', import.meta.url), 'utf8') + '\n;globalThis.__t = getBillTotals;', page);
  for (const extra of [
    {}, { tip_fixed_amount: 7.5 }, { tax_items: '[]', tax_amount: 3 }, { tax_items: '[]', tax_amount: 3, tax_included: true }, { discount_amount: 5 },
    { tax_included: true, tax_items: JSON.stringify([{ label: 'IVA', amount: 4 }, { label: 'Delivery', amount: 2 }, { label: 'Service tax', amount: 1 }, { label: 'Misc', amount: 1 }, { label: 'Misc', amount: 3, kind: 'fee' }]) },
  ]) {
    const id = await makeBill('alex', [], extra);
    const [bill] = await t.sql('select * from tab.bills where id = $1', [id]), items = await t.sql('select * from tab.items where bill_id = $1', [id]);
    const want = page.__t(items, bill), got = await good('alex', 'visit_from_bill', { bill_id: id });
    for (const k of ['tax', 'tip', 'total']) assert.ok(Math.abs(want[k] - got[k]) < 0.006, `${k} ${JSON.stringify(extra)}: ${want[k]} vs ${got[k]}`);
  }
});

test('a visit never gives the bill away: receipts are copies in the guide', async () => {
  await fresh();
  const bill = await makeBill('alex', ['pat']);
  await t.sql('update tab.bills set receipt_urls = $2 where id = $1', [bill, [`${bill}/1.jpg`, `${bill}/lost.jpg`]]);
  const log = console.error; console.error = () => {};
  const saved = await good('alex', 'visit_save', visit({ people: ['me'], bill_id: bill, receipt_paths: [`${bill}/1.jpg`, `${bill}/lost.jpg`] }));
  console.error = log;
  assert.equal(saved.receipts_failed, 1);
  const { id } = saved, x = await good('sam', 'visit_get', { id });
  assert.ok(!JSON.stringify([x, await good('sam', 'place_get', { id: shared }), await good('sam', 'guide_home')]).includes(bill));
  assert.equal(x.bill_id, null); assert.equal(x.receipts.length, 1); assert.match(x.receipts[0].path, /^guide\//); assert.ok(x.receipts[0].url);
  await good('sam', 'visit_save', { id, bill_id: null, receipt_paths: x.receipts.map(r => r.path), tip: 3 });
  // Sending the bill's photo again makes no second copy.
  assert.equal((await good('alex', 'visit_save', { id, receipt_paths: [`${bill}/1.jpg`] })).receipts_failed, 0);
  const y = await good('alex', 'visit_get', { id });
  assert.deepEqual([y.bill_id, y.receipts.length, y.tip], [bill, 1, 3]);
  await fails(403, 'not_on_bill', 'sam', 'visit_save', visit({ people: ['me'], bill_id: bill }));
  // An old row with a bill path is never shown, and the receipt outlives the bill.
  await t.sql('update tab.visits set receipt_paths = receipt_paths || $2 where id = $1', [id, [`${bill}/1.jpg`]]);
  assert.ok(!JSON.stringify(await good('sam', 'visit_get', { id })).includes(bill));
  await t.sql('delete from tab.bills where id = $1', [bill]); t.backend.files.delete(`${bill}/1.jpg`);
  const after = await good('alex', 'visit_get', { id });
  assert.equal(after.receipts.length, 1); assert.ok(after.receipts[0].url);
});

test('nobody puts themselves on a partner\'s solo visit, not even through a shared bill', async () => {
  await fresh();
  const bill = await makeBill('alex', ['sam']);
  const { id } = await good('alex', 'visit_save', visit({ people: ['me'], bill_id: bill, rating: { me: { score: 9 } } }));
  await fails(403, 'not_creator', 'sam', 'visit_save', { id, people: ['me', 'partner'] });
  await fails(403, 'not_creator', 'sam', 'visit_save', { id, people: ['me'] });
  assert.equal((await good('sam', 'visit_from_bill', { bill_id: bill })).existing_visit_id, null);
  const own = await good('sam', 'visit_save', visit({ people: ['me'], bill_id: bill, rating: { me: { score: 5 } } }));
  assert.notEqual(own.id, id);
  assert.deepEqual((await good('alex', 'visit_get', { id })).people, ['me']);
  await unlink();
  await fails(404, 'visit_not_found', 'sam', 'visit_get', { id });
  // Who logged a visit cannot be taken off it by the other person.
  await link();
  const both = (await good('alex', 'visit_save', visit())).id;
  assert.deepEqual((await good('sam', 'visit_save', { id: both, people: ['me'] })).kept, ['partner']);
});

test('after unlinking neither can damage the other\'s part of a shared visit', async () => {
  await fresh();
  const [pa, ps] = [await upload('alex'), await upload('sam')];
  const { id } = await good('alex', 'visit_save', visit({ total: 50, rating: { me: { score: 9 } }, photo_paths_add: [pa], dishes: [dish('Laing', { me: { score: 8 }, partner: { score: 6 } }), dish('Plain')] }));
  await good('sam', 'visit_save', { id, rating: { me: { score: 4 } }, photo_paths_add: [ps] });
  assert.equal((await good('sam', 'visit_get', { id })).can_delete, false);
  await unlink(); await link('sam', 'pat');

  // The former partner: own ratings and photos only.
  let s = await good('sam', 'visit_get', { id });
  assert.deepEqual([s.can_edit, s.can_edit_details, s.can_edit_people, s.can_delete, s.delete_removes], [true, false, false, true, 'me']);
  for (const x of [{ visited_on: '2026-01-01' }, { restaurant_id: shared }, { total: 1 }, { tip: null }, { currency: 'EUR' }, { people: ['me'] }, { bill_id: null }, { dishes: [dish('Mine')] }]) await fails(403, 'details_locked', 'sam', 'visit_save', { id, ...x });
  const own = await upload('sam');
  await good('sam', 'visit_save', { id, rating: { me: { score: 5 } }, dishes: [{ id: s.dishes[0].id, name: 'Renamed', price: 99, quantity: 9, rating: { me: { score: 7 } }, photo_paths_add: [own] }] });
  let a = await good('alex', 'visit_get', { id });
  assert.deepEqual(a.dishes.map(d => [d.name, d.price, d.quantity]), [['Laing', 10, 1], ['Plain', 10, 1]]);
  assert.deepEqual([a.total, a.rating.partner.score, a.dishes[0].rating.partner.score], [50, 5, 7]);

  // Sam's new partner looks but does not touch.
  const p = await good('pat', 'visit_get', { id });
  assert.deepEqual([p.can_edit, p.can_edit_details, p.can_delete, p.rating.me], [false, false, false, null]);
  await fails(403, 'view_only', 'pat', 'visit_save', { id, rating: { partner: { score: 1 } } });
  await fails(403, 'not_yours', 'pat', 'visit_delete', { id });

  // Who logged it edits the details, but a dish the other has a rating on stays.
  assert.deepEqual([a.can_edit_details, a.can_edit_people, a.can_rate_partner, a.delete_removes], [true, false, false, 'me']);
  assert.deepEqual((await good('alex', 'visit_save', { id, total: 60, dishes: [] })).kept, ['Laing']);
  await fails(400, 'use_delete', 'alex', 'visit_save', { id, people: ['partner'] });

  // Alex leaves: only Alex's part goes and the visit is Sam's.
  assert.equal((await good('alex', 'visit_delete', { id })).removed, 'me');
  await fails(404, 'visit_not_found', 'alex', 'visit_get', { id });
  s = await good('sam', 'visit_get', { id });
  assert.deepEqual([s.people, s.rating.me.score, s.total, s.photos.length, s.dishes[0].rating.me.score], [['me'], 5, 60, 1, 7]);
  assert.deepEqual([s.can_edit_details, s.can_delete, s.delete_removes], [true, true, 'visit']);
  assert.ok(!t.backend.files.has(pa)); assert.ok(t.backend.files.has(ps));
  assert.equal((await good('sam', 'visit_delete', { id })).removed, 'visit');
  assert.equal((await t.sql('select count(*)::int n from tab.visits'))[0].n, 0); assert.ok(!t.backend.files.has(ps));

  // The one who did not log it leaves; and both leaving at once leaves nothing.
  await unlink(); await link();
  const [v1, v2] = [(await good('alex', 'visit_save', visit())).id, (await good('alex', 'visit_save', visit())).id];
  await unlink();
  await good('sam', 'visit_delete', { id: v1 });
  assert.deepEqual((await good('alex', 'visit_get', { id: v1 })).people, ['me']);
  await Promise.all([good('alex', 'visit_delete', { id: v2 }), good('sam', 'visit_delete', { id: v2 })]);
  assert.equal((await t.sql('select count(*)::int n from tab.visits where id = $1', [v2]))[0].n, 0);
});

test('a visit logged for the partner alone is theirs once unlinked', async () => {
  await fresh();
  const { id } = await good('alex', 'visit_save', visit({ people: ['partner'], rating: { partner: { score: 7 } } }));
  assert.equal((await good('alex', 'visit_get', { id })).can_edit_details, true);
  await unlink();
  await fails(404, 'visit_not_found', 'alex', 'visit_get', { id });
  await fails(404, 'visit_not_found', 'alex', 'visit_save', { id, total: 1 });
  await fails(404, 'visit_not_found', 'alex', 'visit_delete', { id });
  assert.equal((await good('alex', 'place_get', { id: shared })).visits.length, 0);
  const s = await good('sam', 'visit_get', { id });
  assert.deepEqual([s.people, s.can_edit_details, s.can_delete], [['me'], true, true]);
  await good('sam', 'visit_delete', { id });
});

test('names without letters only match themselves', async () => {
  await fresh();
  const place = name => good('alex', 'place_save', { city_id: city, name });
  const [a, b] = [await place('🍕'), await place('🍣')];
  assert.notEqual(a.id, b.id); assert.equal((await place('🍕')).id, a.id);
  await good('alex', 'visit_save', visit({ dishes: [dish('🍜', { me: { score: 9 } }), dish('🍰', { me: { score: 2 } })] }));
  assert.deepEqual((await good('alex', 'place_get', { id: shared })).dishes.map(d => [d.name, d.rating.me.score]), [['🍜', 9], ['🍰', 2]]);
  const bill = await makeBill('alex', [], { name: '🎉' });
  assert.equal((await good('alex', 'visit_from_bill', { bill_id: bill })).restaurant_guess, null);
});

test('added places: mine and my partner\'s only, edits, reuse, web address', async () => {
  await fresh();
  const body = { city_id: city, name: "Lola's", cuisine: 'Home', neighborhood: '', price_level: 2, address: '', website: 'lolas.example', phone: '' };
  const { id } = await good('alex', 'place_save', body);
  assert.equal((await good('sam', 'place_get', { id })).website, 'https://lolas.example/');
  assert.equal((await good('sam', 'places_search', { city_id: city, q: 'lolas' })).rows[0].mine, true);
  await good('sam', 'place_save', { ...body, id, cuisine: 'Filipino' });
  assert.equal((await good('sam', 'place_save', { ...body, name: 'LOLAS' })).id, id);
  await fails(404, null, 'pat', 'place_get', { id });
  await fails(404, null, 'pat', 'place_want', { id, want: true });
  await fails(404, null, 'pat', 'place_save', { ...body, id });
  await fails(404, null, 'pat', 'visit_save', visit({ people: ['me'], restaurant_id: id }));
  await fails(403, 'not_yours', 'alex', 'place_save', { ...body, id: shared });
  await fails(400, 'bad_website', 'alex', 'place_save', { ...body, name: 'x', website: 'javascript:alert(1)' });
  assert.equal((await good('pat', 'places_search', { city_id: city })).total, 1);
  // Saved from a shared list = a want row: then it is visible.
  await t.sql('insert into tab.wants (phone, restaurant_id) values ($1, $2)', [PHONES.pat, id]);
  assert.equal((await good('pat', 'place_get', { id })).mine, false);
  await unlink();
  await fails(404, null, 'sam', 'place_get', { id });
  await t.sql(`insert into tab.restaurants (city_id, name, created_by) select $1, 'P' || n, $2 from generate_series(1, 199) n`, [city, PHONES.alex]);
  await fails(400, 'too_many', 'alex', 'place_save', { ...body, name: 'One more' });
});

test('home: disagreements, latest score wins, wants, top', async () => {
  await fresh();
  const zaru = await seedPlace('Zaru'), capa = await seedPlace('Capa', { michelin: 'one' });
  await seedPlace('Gone', { closed: true });
  await good('alex', 'visit_save', visit({ visited_on: '2026-01-01', rating: { me: { score: 2 }, partner: { score: 9 } }, dishes: [dish('Kinilaw', { me: { score: 9 }, partner: { score: 3 } }), dish('Laing', { me: { score: 7 }, partner: { score: 5 } })] }));
  await good('alex', 'visit_save', visit({ visited_on: '2026-03-01', rating: { me: { score: 8 } }, dishes: [dish('KINILAW', { me: { note: 'again' } })] }));
  await good('sam', 'visit_save', visit({ restaurant_id: zaru, rating: { me: { score: 5 }, partner: { score: 8 } } }));
  await good('sam', 'place_want', { id: capa, want: true });
  const h = await good('alex', 'guide_home');
  assert.equal(h.city.id, city); assert.equal(h.partner.name, 'Sam');
  assert.deepEqual(h.disagree.map(d => [d.restaurant, d.dish, d.scores.me, d.scores.partner, d.gap]), [['Kaya', 'KINILAW', 9, 3, 6], ['Zaru', null, 8, 5, 3]]);
  assert.equal(h.top.name, 'Kaya'); assert.deepEqual(h.top.scores, { me: 8, partner: 9 }); assert.equal(h.top.visits_count, 2);
  assert.deepEqual(h.been.map(b => b.name), ['Zaru', 'Kaya']);
  assert.deepEqual(h.want.map(b => [b.name, b.want]), [['Capa', { me: false, partner: true }]]);
  assert.equal(h.catalog_count, 3);
  const night = await good('alex', 'tonight', { city_id: city });
  assert.deepEqual(night.map(n => [n.place.name, n.reason]), [['Capa', 'Sam wants to try it'], ['Kaya', 'You both loved it: 8 and 9']]);
  // Going there takes it off the list.
  await good('sam', 'visit_save', visit({ restaurant_id: capa, people: ['me'] }));
  assert.equal((await good('sam', 'guide_home')).want.length, 0);
  // Someone brand new still gets a city to look at.
  assert.equal((await good('pat', 'guide_home')).city.id, city);
});

test('search: filters, accents, pages', async () => {
  await fresh();
  await seedPlace('Café Ólé & Co.', { cuisine: 'Spanish', price: 2, michelin: 'bib' });
  await t.sql(`insert into tab.restaurants (city_id, name, is_seed, price_level) select $1, 'Spot ' || lpad(n::text, 4, '0'), true, 1 from generate_series(1, 1200) n`, [city]);
  const find = async a => await good('alex', 'places_search', { city_id: city, ...a });
  assert.deepEqual((await find({ q: 'cafe ole and' })).rows.map(r => r.name), ['Café Ólé & Co.']);
  assert.equal((await find({ michelin: true })).total, 1); assert.equal((await find({ price: [2, 3] })).total, 1);
  assert.equal((await find({ cuisine: 'spanish' })).total, 1); assert.deepEqual((await find({})).cuisines, ['Spanish']);
  const [p1, p2] = [await find({ q: 'spot' }), await find({ q: 'spot', offset: 30 })];
  assert.equal(p1.total, 1200); assert.equal(p1.rows.length, 30); assert.equal(p2.rows[0].name, 'Spot 0031');
  await good('alex', 'place_want', { id: shared, want: true });
  assert.equal((await find({ status: 'want' })).total, 1); assert.equal((await find({ status: 'new' })).total, 1201);
  await good('alex', 'place_want', { id: shared, want: false });
  assert.equal((await find({ status: 'want' })).total, 0);
  assert.equal((await good('alex', 'cities_list'))[0].count, 1202);
});

test('cities: reuse, order, private until used', async () => {
  await fresh();
  assert.equal((await good('alex', 'city_add', { name: 'testville', region: 'fl' })).id, city);
  const both = await Promise.all([good('alex', 'city_add', { name: 'São Paulo', region: 'Brazil' }), good('alex', 'city_add', { name: 'são paulo', region: 'brazil' })]);
  assert.equal(both[0].id, both[1].id);
  await good('alex', 'cities_set', { ids: [both[0].id, city] });
  assert.deepEqual((await good('alex', 'cities_list')).map(c => [c.name, c.mine]), [['São Paulo', true], ['Testville', true]]);
  assert.deepEqual((await good('pat', 'cities_list')).map(c => [c.name, c.mine]), [['Testville', false]]);
  // A first city added by hand keeps the starting city the person was looking at, ahead of it.
  await good('pat', 'city_add', { name: 'Boise', region: 'ID', keep: city });
  assert.deepEqual((await good('pat', 'cities_list')).filter(c => c.mine).map(c => c.name), ['Testville', 'Boise']);
  await good('pat', 'city_add', { name: 'Reno', region: 'NV', keep: both[0].id }); // only for a first city
  assert.deepEqual((await good('pat', 'cities_list')).filter(c => c.mine).map(c => c.name), ['Testville', 'Boise', 'Reno']);
  await good('alex', 'cities_set', { ids: [city] });
  assert.deepEqual((await good('alex', 'guide_home')).cities.map(c => c.name), ['Testville']);
  await fails(400, null, 'alex', 'city_add', { name: '%' });
  await fails(404, null, 'alex', 'cities_set', { ids: [crypto.randomUUID()] });
});

test('bad input is refused and leaves nothing behind', async () => {
  await fresh();
  const bads = [
    { visited_on: '2026-02-30' }, { visited_on: '2999-01-01' }, { visited_on: null }, { people: [] }, { people: ['alex'] }, { people: undefined }, { currency: 'usd' }, { total: -1 },
    { rating: { me: { score: 11 } } }, { rating: { me: { score: 5.5 } } }, { rating: { me: { score: '5' } } }, { rating: { me: { note: 'x'.repeat(1001) } } }, { rating: { me: [] } },
    { dishes: Array(41).fill(dish('x')) }, { dishes: [dish('')] }, { dishes: 'x' }, { people: ['me'], rating: { partner: { score: 5 } } }, { restaurant_id: 'x' }, { bill_id: 'x' },
  ];
  for (const b of bads) await fails(400, null, 'alex', 'visit_save', visit(b));
  await fails(404, null, 'alex', 'visit_save', visit({ restaurant_id: crypto.randomUUID() }));
  assert.equal((await t.sql('select count(*)::int n from tab.visits'))[0].n, 0);
  await good('alex', 'visit_save', visit({ rating: { me: { note: "O'Brien <b>é</b>" } }, dishes: Array.from({ length: 40 }, (_, i) => dish('d' + i, { me: { score: 5 } })) }));
});

test('a long history is read in full (more than 1000 rows)', async () => {
  await fresh();
  await t.sql(`with v as (insert into tab.visits (restaurant_id, created_by, visited_on) select $1, $2, date '2020-01-01' + n from generate_series(1, 130) n returning id),
    p as (insert into tab.visit_people select id, $2 from v), d as (insert into tab.dishes (visit_id, name) select id, 'Dish ' || n from v, generate_series(1, 12) n returning id, visit_id)
    insert into tab.ratings (visit_id, dish_id, phone, score, entered_by) select d.visit_id, d.id, $2, 6, $2 from d`, [shared, PHONES.alex]);
  const p = await good('sam', 'place_get', { id: shared });
  assert.equal(p.visits.length, 130); assert.ok(p.visits.every(x => x.dishes_count === 12)); assert.equal(p.dishes.length, 12);
});

test('receipts are only added, or removed by name, even when both save at once', async () => {
  await fresh();
  const bill = await makeBill('alex'), onBill = `${bill}/1.jpg`, first = await upload('alex', 'receipt');
  const { id, kept } = await good('alex', 'visit_save', visit({ bill_id: bill, receipt_paths: [onBill, first] }));
  const copy = (await good('alex', 'visit_get', { id })).receipts.map(r => r.path).find(p => p !== first);
  assert.deepEqual(kept, []);
  const paths = async () => (await good('alex', 'visit_get', { id })).receipts.map(r => r.path);
  for (let i = 0; i < 4; i++) {
    const [a, s] = [await upload('alex', 'receipt'), await upload('sam', 'receipt')];
    await Promise.all([good('alex', 'visit_save', { id, receipt_paths: [a] }), good('sam', 'visit_save', { id, receipt_paths: [first, s] })]);
    const now = await paths(); for (const p of [a, s, first, copy]) assert.ok(now.includes(p));
  }
  assert.equal((await paths()).length, 10);
  const foreign = await upload('pat', 'receipt');
  await good('sam', 'visit_save', { id, receipt_paths: [], receipt_paths_remove: [first, copy, foreign] });
  assert.equal((await paths()).length, 8);
  assert.ok(!t.backend.files.has(first)); assert.ok(!t.backend.files.has(copy)); assert.ok(t.backend.files.has(onBill)); assert.ok(t.backend.files.has(foreign));
  // A former partner's receipts stay, whoever logged the visit.
  await unlink();
  const all = await paths(), alexs = all.filter(p => p.split('/')[1] === first.split('/')[1]), sams = all.filter(p => !alexs.includes(p));
  await fails(403, 'not_yours', 'alex', 'visit_save', { id, receipt_paths_remove: all });
  await fails(403, 'not_yours', 'sam', 'visit_save', { id, receipt_paths_remove: [alexs[0]] });
  const seen = (await good('alex', 'visit_get', { id })).receipts;
  assert.ok(seen.every(x => x.can_remove === alexs.includes(x.path)));
  await good('alex', 'visit_save', { id, receipt_paths_remove: alexs });
  assert.deepEqual(await paths(), sams);
  for (const p of all) assert.equal(t.backend.files.has(p), sams.includes(p));
});

test('a write that fails part-way loses nothing stored, and trying again finishes the edit', async () => {
  const from = t.backend.client.from, rpc = t.backend.client.rpc, log = console.error;
  let writes = 0, failAt = 0;
  const failing = () => { writes++; return writes === failAt ? { data: null, error: { code: 'TEST', message: 'made to fail' } } : null; };
  t.backend.client.from = name => { const q = from(name), run = q.run.bind(q); q.run = async () => (q.op !== 'select' && failing()) || run(); return q; };
  t.backend.client.rpc = async (...a) => failing() || rpc.call(t.backend.client, ...a);
  try {
    let done = false;
    for (let k = 1; !done; k++) {
      assert.ok(k < 40);
      failAt = 0; await fresh();
      const [p1, p2, p3, r1, r2] = await Promise.all([1, 2, 3, 4, 5].map(() => upload('alex'))), sams = await upload('sam');
      const { id } = await good('alex', 'visit_save', visit({ rating: { me: { score: 9 } }, photo_paths_add: [p1], receipt_paths: [r1], dishes: [dish('Stay', { me: { score: 8 }, partner: { score: 3 } }), dish('Go', { me: { score: 2 } })] }));
      const old = await good('sam', 'visit_get', { id });
      await good('sam', 'visit_save', { id, rating: { me: { score: 4 } }, photo_paths_add: [sams] });
      const pic = (await good('alex', 'visit_get', { id })).photos.find(p => p.mine).id;
      const edit = {
        id, tip: 5, people: ['me', 'partner'], rating: { me: { score: 7 } }, receipt_paths: [r2], receipt_paths_remove: [r1], photo_ids_remove: [pic],
        dishes: [{ id: old.dishes[0].id, name: 'Stay', price: 1, quantity: 1, rating: { me: { score: null }, partner: { score: null } }, photo_paths_add: [p2] }, dish('New', { me: { score: 10 }, partner: { score: 6 } }, { photo_paths_add: [p3] })],
      };
      writes = 0; failAt = k; console.error = () => {};
      const r = await call('alex', 'visit_save', edit);
      console.error = log; failAt = 0;
      done = r.status === 200 && writes < k; // every write has had its turn
      const x = await good('alex', 'visit_get', { id });
      // Whatever failed: Sam's side, both people, a score for Alex and every file behind a row are still there.
      assert.deepEqual([x.people, x.rating.partner.score, x.photos.some(p => !p.mine)], [['me', 'partner'], 4, true], `write ${k}`);
      assert.ok([7, 9].includes(x.rating.me.score)); assert.ok(x.dishes.some(d => d.name === 'Stay'));
      assert.ok(x.receipts.length && x.receipts.every(f => f.url)); assert.ok([p2, p3, r2, sams].every(p => t.backend.files.has(p)));
      const [{ n }] = await t.sql('select count(*)::int n from tab.guide_photos where visit_id = $1', [id]);
      assert.equal(x.photos.length + x.dishes.flatMap(d => d.photos).length, n);
      if (r.status !== 200) {
        assert.equal(r.error.code, 'db_error');
        const still = x.dishes.some(d => d.name === 'New' && d.rating.me?.score === 10);
        if (!still) assert.ok(x.dishes.some(d => d.name === 'Go') && t.backend.files.has(p1) && x.receipts.some(f => f.path === r1), `write ${k} removed something before the new data was in`);
        await good('alex', 'visit_save', edit);
      }
      const y = await good('alex', 'visit_get', { id });
      assert.deepEqual(y.dishes.map(d => [d.name, d.rating.me?.score ?? null, d.rating.partner?.score ?? null, d.photos.length]), [['Stay', null, null, 1], ['New', 10, 6, 1]], `write ${k}`);
      assert.deepEqual([y.tip, y.rating.me.score, y.receipts.map(f => f.path), y.photos.length], [5, 7, [r2], 1]);
      assert.ok(t.backend.files.has(p2) && t.backend.files.has(p3) && !t.backend.files.has(r1));
    }
  } finally { t.backend.client.from = from; t.backend.client.rpc = rpc; console.error = log; }
});

test('deleting a place: only one I or my partner added, with everything on it; never someone else\'s records', async () => {
  await fresh();
  const add = (who, name) => good(who, 'place_save', { city_id: city, name }).then(r => r.id);
  const gone = async id => assert.equal((await t.sql('select 1 from tab.restaurants where id = $1', [id])).length, 0);
  assert.equal((await t.api(null, 'place_delete')).status, 401);

  // The owner, with nothing on it.
  const a = await add('alex', 'Ottos');
  await fails(404, 'place_not_found', 'pat', 'place_delete', { id: a });
  assert.deepEqual(await good('alex', 'place_delete', { id: a }), { ok: true, visits: 0 });
  await gone(a);
  await fails(404, 'place_not_found', 'alex', 'place_delete', { id: a });

  // The shared list is nobody's to delete.
  await fails(403, 'not_yours', 'alex', 'place_delete', { id: shared });

  // The partner, with visits, dishes, ratings, photos, receipts, wants, a plan, a veto, a location and a place in a shared link.
  const b = await add('alex', 'Bar Kim'), other = await add('alex', 'Stays');
  const [photo, loose, receipt, keep] = [await upload('alex'), await upload('sam'), await upload('alex', 'receipt'), await upload('alex')];
  const bill = await makeBill('alex', ['sam']);
  const v1 = (await good('alex', 'visit_save', visit({ restaurant_id: b, bill_id: bill, receipt_paths: [receipt, `${bill}/1.jpg`], rating: { me: { score: 8 }, partner: { score: 6 } }, dishes: [dish('Laing', { me: { score: 7 } }, { photo_paths_add: [photo] })] }))).id;
  await good('sam', 'visit_save', visit({ restaurant_id: b, people: ['me'], visited_on: '2026-05-02' }));
  const stays = (await good('alex', 'visit_save', visit({ restaurant_id: other, photo_paths_add: [keep] }))).id;
  await good('sam', 'photo_add', { restaurant_id: b, paths: [loose] });
  await good('sam', 'place_want', { id: b, want: true });
  await good('alex', 'location_save', { restaurant_id: b, name: 'Second door' });
  await t.sql(`update tab.wants set planned_on = '2027-01-05' where restaurant_id = $1`, [b]);
  await t.sql(`insert into tab.tonight_vetoes (phone, night, restaurant_id) values ($1, '2026-05-03', $2)`, [PHONES.alex, b]);
  await t.sql(`insert into tab.wants (phone, restaurant_id) values ($1, $2)`, [PHONES.pat, b]); // a friend saved it from a shared list
  await t.sql(`insert into tab.guide_shares (token, owner_phone, city_id, title, options) values ('tok-del', $1, $2, 'Mine', $3)`, [PHONES.alex, city, JSON.stringify({ include: 'both', whose: 'me', ids: [b, other] })]);
  const copies = [...t.backend.files.keys()].filter(k => k.startsWith('guide/') && ![photo, loose, receipt, keep].includes(k)); // the bill's receipt, copied for the visit
  assert.equal(copies.length, 1);
  await fails(403, 'not_yours', 'pat', 'place_delete', { id: b }); // seeing it is not owning it
  assert.deepEqual(await good('sam', 'place_delete', { id: b }), { ok: true, visits: 2 });
  await gone(b);
  for (const [table, col] of [['visits', 'restaurant_id'], ['wants', 'restaurant_id'], ['guide_photos', 'restaurant_id'], ['restaurant_locations', 'restaurant_id'], ['tonight_vetoes', 'restaurant_id']]) assert.equal((await t.sql(`select 1 from tab.${table} where ${col} = $1`, [b])).length, 0, table);
  for (const table of ['visit_people', 'dishes', 'ratings']) assert.equal((await t.sql(`select 1 from tab.${table} where visit_id = $1`, [v1])).length, 0, table);
  for (const f of [photo, loose, receipt, ...copies]) assert.ok(!t.backend.files.has(f), 'file removed');
  // What was not at that place is untouched: the bill and its receipt, the other place and its visit, the link's other pick.
  assert.ok(t.backend.files.has(`${bill}/1.jpg`) && t.backend.files.has(keep));
  assert.equal((await t.sql('select 1 from tab.bills where id = $1', [bill])).length, 1);
  assert.equal((await good('alex', 'visit_get', { id: stays })).photos.length, 1);
  assert.deepEqual((await t.sql(`select options from tab.guide_shares where token = 'tok-del'`))[0].options.ids, [other]);
  assert.ok(!(await good('alex', 'places_search', { city_id: city })).rows.some(p => p.id === b));
  await fails(404, 'visit_not_found', 'alex', 'visit_get', { id: v1 });

  // Someone outside the pair was at a visit there, or logged one: their records stay, so the place stays.
  await unlink(); await link('alex', 'kim');
  const c = await add('alex', 'Old Haunt');
  const withKim = (await good('alex', 'visit_save', visit({ restaurant_id: c }))).id;
  await unlink(); await link();
  await fails(409, 'place_shared', 'alex', 'place_delete', { id: c });
  await fails(409, 'place_shared', 'sam', 'place_delete', { id: c });
  assert.equal((await good('alex', 'place_get', { id: c })).visits.length, 1);
  assert.equal((await good('kim', 'visit_get', { id: withKim })).id, withKim);
  await t.sql('delete from tab.visits where id = $1', [withKim]);
  await t.sql(`insert into tab.visits (restaurant_id, created_by, visited_on) values ($1, $2, '2026-04-01')`, [c, PHONES.kim]); // logged by them, nobody on it
  await fails(409, 'place_shared', 'alex', 'place_delete', { id: c });
  await t.sql('delete from tab.visits where restaurant_id = $1', [c]);
  // A photo someone else added there is theirs too.
  await t.sql('insert into tab.wants (phone, restaurant_id) values ($1, $2)', [PHONES.kim, c]);
  await good('kim', 'photo_add', { restaurant_id: c, paths: [await upload('kim')] });
  await fails(409, 'place_shared', 'alex', 'place_delete', { id: c });
  await t.sql('delete from tab.guide_photos where restaurant_id = $1', [c]);
  await good('alex', 'place_delete', { id: c });

  // Unlinked: the former partner cannot delete it any more.
  const d = await add('alex', 'Solo');
  await unlink();
  await fails(404, 'place_not_found', 'sam', 'place_delete', { id: d });
  await good('alex', 'place_delete', { id: d });
});

test('a place says which visit each score is from', async () => {
  await fresh();
  await good('alex', 'visit_save', visit({ visited_on: '2026-03-01', rating: { me: { score: 9 }, partner: { score: 4 } } }));
  await good('alex', 'visit_save', visit({ visited_on: '2026-04-01', rating: { me: { score: 6 } } }));
  const p = await good('alex', 'place_get', { id: shared });
  assert.deepEqual([p.scores, p.rated_on], [{ me: 6, partner: 4 }, { me: '2026-04-01', partner: '2026-03-01' }]);
  assert.deepEqual((await good('pat', 'place_get', { id: shared })).rated_on, { me: null, partner: null });
});
