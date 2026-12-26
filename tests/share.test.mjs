import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { start } from '../scripts/local/harness.mjs';

const ALEX = '5550100001', SAM = '5550100002', PAT = '5550100003', KIM = '5550100004';
const ALL = { include: 'both', dishes: true, photos: true, prices: true, notes: true, whose: 'both' };
let t, alex, sam, pat, city, other, R, n = 0;

const one = async (sql, p) => (await t.sql(sql, p))[0];
const share = async (options = {}, token = alex) => { const r = await t.api(token, 'share_create', { city_id: city, title: 'Where to eat', options: { ...ALL, ...options } }); assert.equal(r.status, 200, JSON.stringify(r.error)); return r.data; };
const view = async token => { const r = await t.api(null, 'share_view', { token }); assert.equal(r.status, 200, JSON.stringify(r.error)); return r.data; };
const seen = async (options, token) => view((await share(options, token)).token);
const at = (v, name) => v.places.find(p => p.name === name);
const names = v => v.places.map(p => p.name);

async function place(name, by = null, where = city) { return (await one(`insert into tab.restaurants (city_id, name, cuisine, neighborhood, price_level, created_by, is_seed, phone) values ($1, $2, 'Italian', 'Mills 50', 3, $3, $4, '4075551234') returning id`, [where, name, by, !by])).id; }
async function visit(at, by, on, people) {
  const v = (await one(`insert into tab.visits (restaurant_id, created_by, visited_on, subtotal, tax, tip, total, receipt_paths, bill_id) values ($1, $2, $3, 77177.11, 77277.22, 77377.33, 77477.44, '{guide/secret-receipt.jpg}', '99999999-9999-4999-8999-999999999999') returning id`, [at, by, on])).id;
  for (const p of people) await t.sql('insert into tab.visit_people values ($1, $2)', [v, p]);
  return v;
}
const dish = async (v, name, price) => (await one('insert into tab.dishes (visit_id, name, price) values ($1, $2, $3) returning id', [v, name, price])).id;
const rate = (v, d, who, score, note = null, priv = false) => t.sql('insert into tab.ratings (visit_id, dish_id, phone, score, note, note_private, entered_by) values ($1, $2, $3, $4, $5, $6, $3)', [v, d, who, score, note, priv]);
async function photo(at, v, d, by) { const path = `guide/u${++n}/${n}.jpg`; t.backend.files.set(path, { body: Buffer.from('x'), type: 'image/jpeg' }); await t.sql('insert into tab.guide_photos (restaurant_id, visit_id, dish_id, path, created_by) values ($1, $2, $3, $4, $5)', [at, v, d, path, by]); return path; }
const unlink = () => t.sql('delete from tab.partner_links');

test.beforeEach(async () => {
  t = await start({ seed: false });
  [alex, sam, pat] = [await t.login(ALEX, 'Alex'), await t.login(SAM, 'Sam'), await t.login(PAT, "Pat O'Brien")];
  await t.login(KIM, 'Kim');
  city = (await one(`insert into tab.cities (name, region) values ('Testville', 'TS') returning id`)).id;
  other = (await one(`insert into tab.cities (name, region) values ('Elsewhere', 'TS') returning id`)).id;
  await t.sql(`insert into tab.partner_links (requester_phone, partner_phone, status, accepted_at) values ($1, $2, 'accepted', now())`, [SAM, ALEX]);
  await t.sql(`insert into tab.bills (id, name, created_by_phone, created_by_name) values ('99999999-9999-4999-8999-999999999999', 'Secret bill', $1, 'Alex')`, [ALEX]);
  R = { kaya: await place('Kaya'), camille: await place('Camille'), lola: await place("Lola's", SAM), want: await place('Capa'), far: await place('Far', null, other), none: await place('Nobody went') };
  const old = await visit(R.kaya, ALEX, '2026-01-01', [ALEX, SAM]), now = await visit(R.kaya, ALEX, '2026-05-05', [ALEX, SAM]);
  await rate(old, null, ALEX, 3, 'old words'); await rate(now, null, ALEX, 9, 'Sit outside'); await rate(old, null, SAM, 8, 'Sam was here'); await rate(now, null, SAM, null);
  const d0 = await dish(old, 'chicken inasal', 20), d1 = await dish(now, 'Chicken inasal', 28.5), d2 = await dish(now, 'Kinilaw', 19); await dish(now, 'Tap water', 1);
  await rate(old, d0, ALEX, 2); await rate(now, d1, ALEX, 10, 'Smoky'); await rate(now, d2, SAM, 4, 'SECRET-DISH-NOTE', true);
  await photo(R.kaya, now, null, ALEX); await photo(R.kaya, now, d1, SAM);
  const c = await visit(R.camille, SAM, '2026-03-03', [SAM]);
  await rate(c, null, SAM, 10, 'SECRET-NOTE', true); await photo(R.camille, c, null, SAM);
  await visit(R.lola, SAM, '2026-04-04', [SAM]);
  await visit(R.far, ALEX, '2026-04-04', [ALEX]);
  await t.sql('insert into tab.wants (phone, restaurant_id) values ($1, $2)', [ALEX, R.want]);
});
test.afterEach(() => t.stop());

test('a link shows the latest rated visit, both names and one row per dish', async () => {
  const v = await seen();
  assert.deepEqual([v.title, v.by, v.city], ['Where to eat', ['Alex', 'Sam'], 'Testville']);
  assert.deepEqual(names(v), ['Camille', 'Kaya', "Lola's", 'Capa']);
  const k = at(v, 'Kaya');
  assert.deepEqual(k.scores, { a: 9, b: 8 }, 'an unrated newer visit does not hide the older score');
  assert.deepEqual(k.notes, [{ by: 'Alex', text: 'Sit outside' }, { by: 'Sam', text: 'Sam was here' }]);
  assert.deepEqual(k.dishes.map(d => [d.name, d.price, d.currency, d.scores.a, d.scores.b]), [['Chicken inasal', 28.5, 'USD', 10, null], ['Kinilaw', 19, 'USD', null, 4]]);
  assert.equal(at(v, 'Capa').status, 'want');
});

test('never returned: phones, bills, receipts, totals, dates, private notes', async () => {
  const { token } = await share();
  const preview = (await t.api(alex, 'share_preview', { city_id: city, title: 'x', options: ALL })).data;
  for (const raw of [JSON.stringify(await view(token)), JSON.stringify(preview)]) {
    for (const bad of [ALEX, SAM, '4075551234', 'SECRET', '99999999-9999', 'receipt.jpg', '77177.11', '77277.22', '77377.33', '77477.44', 'visit', 'phone', 'created', 'entered', 'private', 'visited']) assert.ok(!raw.includes(bad), `leaks ${bad}`); // none of these fit in a random id
    assert.doesNotMatch(raw, /2026-0\d-\d\d/, 'leaks a date');
  }
});

test('notes, prices, photos and dishes only when turned on', async () => {
  const v = await seen({ notes: false, prices: false, photos: false });
  const raw = JSON.stringify(v);
  assert.ok(!raw.includes('Sit outside') && !raw.includes('Smoky') && !raw.includes('28.5') && !raw.includes('/storage/'));
  assert.ok(v.places.every(p => p.price_level === null && p.photo_url === null) && v.cover_url === null);
  assert.ok((await seen({ dishes: false })).places.every(p => !p.dishes.length));
  const sneaky = await seen({ notes: 'true', prices: 1 });
  assert.ok(sneaky.places.every(p => !p.notes.length && p.price_level === null), 'only a real true turns something on');
  const on = await seen();
  assert.ok(at(on, 'Kaya').photo_url && on.cover_url && on.cover_url !== at(on, 'Kaya').photo_url);
});

test('whose = me leaves out everything of the partner', async () => {
  const v = await seen({ whose: 'me' });
  assert.deepEqual(v.by, ['Alex']);
  assert.deepEqual(names(v), ['Kaya', 'Capa']);
  assert.ok(!JSON.stringify(v).includes('Sam'));
  assert.deepEqual(at(v, 'Kaya').scores, { a: 9, b: null });
});

test('the link is live, and unlinking takes the partner out of it', async () => {
  const { token } = await share();
  await t.sql(`insert into tab.wants (phone, restaurant_id) values ($1, $2)`, [ALEX, R.none]);
  assert.ok(names(await view(token)).includes('Nobody went'));
  const photos = async () => [...new Set((JSON.stringify(await view(token)).match(/guide\/u\d+/g)))].length;
  assert.equal(await photos(), 3);
  await unlink();
  const v = await view(token);
  assert.deepEqual(v.by, ['Alex']);
  assert.deepEqual(names(v), ['Kaya', 'Capa', 'Nobody went']);
  assert.ok(!JSON.stringify(v).includes('Sam'));
  assert.deepEqual(at(v, 'Kaya').dishes.map(d => d.name), ['Chicken inasal']);
  assert.equal(await photos(), 1);
});

test('include and ids narrow the list, and ids cannot reach past what the owner can see', async () => {
  assert.deepEqual(names(await seen({ include: 'want' })), ['Capa']);
  assert.ok(!names(await seen({ include: 'been' })).includes('Capa'));
  const priv = await place('Pat only', PAT);
  await visit(priv, PAT, '2026-04-04', [PAT]);
  assert.deepEqual(names(await seen({ ids: [R.kaya, priv, R.far, R.none] })), ['Kaya']);
});

test('bad, turned-off and guessed links all give the same answer', async () => {
  const s = await share();
  assert.match(s.token, /^[A-Za-z0-9_-]{22}$/);
  assert.equal((await t.api(pat, 'share_revoke', { id: s.id })).status, 404, 'a stranger cannot turn it off');
  assert.equal((await t.api(alex, 'share_revoke', { id: s.id })).status, 200);
  const answers = [];
  for (const token of [s.token, 'A'.repeat(22), s.token.slice(0, 21), '', null, { a: 1 }, '%', s.id]) { const r = await t.api(null, 'share_view', { token }); answers.push([r.status, r.error]); }
  for (const a of answers) assert.deepEqual(a, answers[0]);
  assert.equal(answers[0][0], 404);
  assert.equal((await t.api(pat, 'share_save', { token: s.token })).status, 404);
});

test('my links: only mine, and 50 at most', async () => {
  const s = await share();
  assert.deepEqual((await t.api(pat, 'share_mine')).data, []);
  const mine = (await t.api(alex, 'share_mine')).data;
  assert.deepEqual(Object.keys(mine[0]).sort(), ['both', 'by', 'city', 'count', 'created_at', 'dishes', 'id', 'include', 'notes', 'photos', 'picked', 'prices', 'title', 'token']);
  await t.sql(`insert into tab.guide_shares (token, owner_phone, city_id, title) select 'x' || g, $1, $2, 'x' from generate_series(1, 49) g`, [ALEX, city]);
  const full = await t.api(alex, 'share_create', { city_id: city, title: 'x', options: ALL });
  assert.equal(full.error.code, 'too_many_links');
  assert.equal((await share()).token, s.token, 'a link that is already on can still be sent');
  await t.api(alex, 'share_revoke', { id: s.id });
  assert.equal((await t.api(alex, 'share_create', { city_id: city, title: 'x', options: ALL })).status, 200);
});

test('the same choices give the same link; any other choice, or a link turned off, a new one', async () => {
  const first = await share(), again = await share();
  assert.deepEqual(again, first);
  const some = await share({ ids: [R.kaya, R.camille] });
  assert.equal((await share({ ids: [R.camille, R.kaya] })).token, some.token, 'the order of the ticks does not matter');
  const others = [some, await share({ notes: false }), await share({ include: 'want' }), await share({ whose: 'me' }), await share({ ids: [R.kaya] }), await share({}, sam),
    (await t.api(alex, 'share_create', { city_id: city, title: 'Another title', options: ALL })).data, (await t.api(alex, 'share_create', { city_id: other, title: 'Where to eat', options: ALL })).data];
  assert.equal(new Set([first, ...others].map(l => l.token)).size, others.length + 1);
  await t.api(alex, 'share_revoke', { id: first.id });
  assert.notEqual((await share()).token, first.token);
});

test('my links say what each one shows, with the number of places a friend would see', async () => {
  const made = [await share(), await share({ include: 'want', notes: false, photos: false }), await share({ whose: 'me' }), await share({ ids: [R.kaya, R.far] })];
  const check = async () => { for (const l of (await t.api(alex, 'share_mine')).data) assert.equal(l.count, (await view(l.token)).places.length, l.title); };
  await check();
  const mine = (await t.api(alex, 'share_mine')).data, row = i => mine.find(l => l.id === made[i].id);
  assert.deepEqual([row(0).count, row(0).city, row(0).both, row(0).picked, row(0).notes], [4, 'Testville', true, false, true]);
  assert.deepEqual([row(1).count, row(1).include, row(1).notes, row(1).photos], [1, 'want', false, false]);
  assert.equal(row(2).both, false); assert.deepEqual([row(3).count, row(3).picked], [1, true]);
  assert.ok(!JSON.stringify(mine).includes(SAM));
  const hers = (await t.api(sam, 'share_mine')).data;
  assert.equal(hers.length, 3, 'not the one with only his ratings'); assert.ok(hers.every(l => l.by === 'Alex' && l.both)); assert.equal(hers.find(l => l.id === made[0].id).count, 4);
  await t.sql('update tab.restaurants set closed = true where id = $1', [R.kaya]); await check();
  await unlink(); await check();
});

test('saving: accounts only, only what the list holds, once', async () => {
  const { token } = await share({ include: 'been' });
  assert.equal((await t.api(null, 'share_save', { token })).status, 401);
  const guest = await t.login('@guest_abcd1234', 'Guest');
  assert.equal((await t.api(guest, 'share_save', { token })).status, 403);
  assert.equal((await t.api(pat, 'share_save', { token, restaurant_id: R.none })).status, 404);
  assert.equal((await t.api(pat, 'share_save', { token, restaurant_id: 'nope' })).status, 404);
  assert.deepEqual((await t.api(pat, 'share_save', { token, restaurant_id: R.kaya })).data, { added: 1, city_id: city });
  assert.deepEqual((await t.api(pat, 'share_save', { token })).data, { added: 2, city_id: city });
  assert.deepEqual((await t.api(pat, 'share_save', { token })).data, { added: 0, city_id: city });
  assert.equal((await t.sql('select 1 from tab.wants where phone = $1', [PAT])).length, 3);
  assert.equal((await t.sql('select 1 from tab.user_cities where phone = $1 and city_id = $2', [PAT, city])).length, 1);
});

test('bad input is refused', async () => {
  for (const a of [{ options: ALL, title: '' , city_id: city }, { options: ALL, title: 'x'.repeat(81), city_id: city }, { options: { ...ALL, include: 'all' }, title: 'x', city_id: city }, { options: { ...ALL, ids: [] }, title: 'x', city_id: city }, { title: 'x', city_id: city }, { options: ALL, title: 'x', city_id: 'x' }]) {
    assert.equal((await t.api(alex, 'share_create', a)).status, 400);
  }
  assert.equal((await t.api(null, 'share_preview', { city_id: city, title: 'x', options: ALL })).status, 401);
});

test('a long guide (over 1,000 ratings) is complete', async () => {
  await t.sql(`with r as (insert into tab.restaurants (city_id, name, is_seed) select $1, 'Place ' || g, true from generate_series(1, 230) g returning id),
    v as (insert into tab.visits (restaurant_id, created_by, visited_on) select id, $2, date '2025-01-01' + k from r, generate_series(1, 5) k returning id),
    p as (insert into tab.visit_people select id, $2 from v)
    insert into tab.ratings (visit_id, phone, score, entered_by) select id, $2, 7, $2 from v`, [city, ALEX]);
  const v = await seen({ include: 'been' });
  assert.equal(v.places.filter(p => p.name.startsWith('Place ') && p.scores.a === 7).length, 230);
});

test('a former partner’s photo on a shared visit is not sent, and closed places are left out', async () => {
  const { token } = await share();
  await unlink();
  const theirs = (await t.sql('select path from tab.guide_photos where created_by = $1', [SAM])).map(r => r.path);
  assert.ok(theirs.length);
  const raw = JSON.stringify(await view(token));
  for (const p of theirs) assert.ok(!raw.includes(p));
  await t.sql('update tab.restaurants set closed = true where id = $1', [R.kaya]);
  assert.deepEqual(names(await view(token)), ['Capa']);
});

test('a partner linked after the link was made never appears in it', async () => {
  const link = who => t.sql(`insert into tab.partner_links (requester_phone, partner_phone, status, accepted_at) values ($1, $2, 'accepted', now())`, [ALEX, who]);
  const withSam = (await share()).token;
  await unlink();
  const single = (await share()).token, before = await view(single);
  await link(SAM);
  assert.deepEqual(await view(single), before, 'made while single: linking changes nothing');
  assert.deepEqual(before.by, ['Alex']);
  assert.ok(names(await view(withSam)).includes('Camille'), 'back with the same partner');
  const saved = (await t.api(pat, 'share_save', { token: single, restaurant_id: R.camille }));
  assert.equal(saved.status, 404);
  assert.deepEqual((await t.api(sam, 'share_mine')).data.map(l => l.token), [withSam]);
  await unlink(); await link(KIM);
  const kims = await place('Kim place', KIM); await visit(kims, KIM, '2026-04-04', [KIM]);
  for (const token of [withSam, single]) { const v = await view(token); assert.deepEqual(v.by, ['Alex']); assert.ok(!names(v).includes('Kim place') && !names(v).includes('Camille')); }
  assert.equal((await t.api(pat, 'share_save', { token: withSam, restaurant_id: kims })).status, 404);
});

test('the included partner sees the link, without a phone, and can turn it off', async () => {
  const both = await share(), mine = await share({ whose: 'me' });
  const list = (await t.api(sam, 'share_mine')).data;
  assert.deepEqual(list.map(l => [l.id, l.by]), [[both.id, 'Alex']]);
  for (const raw of [JSON.stringify(list), JSON.stringify((await t.api(alex, 'share_mine')).data), JSON.stringify(both), JSON.stringify(await view(both.token))]) assert.ok(!raw.includes(ALEX) && !raw.includes(SAM) && !raw.includes('options'));
  assert.equal((await t.api(sam, 'share_revoke', { id: mine.id })).status, 404, 'not one without their data');
  assert.equal((await t.api(sam, 'share_revoke', { id: both.id })).status, 200);
  assert.equal((await t.api(null, 'share_view', { token: both.token })).status, 404);
  assert.deepEqual((await t.api(alex, 'share_mine')).data.map(l => [l.id, l.by]), [[mine.id, null]]);
});

test('dish names stay as typed in the words for a picture or a PDF', () => {
  const List = vm.runInNewContext(fs.readFileSync(new URL('../js/share-list.js', import.meta.url), 'utf8') + ';ShareList', {});
  const d = (name, a) => ({ name, price: null, scores: { a, b: null } }), p = { dishes: [d('Kinilaw', 7), d('Cuban sandwich', 9)] };
  assert.equal(List.pick(p), 'Get the Cuban sandwich');
  assert.equal(List.pick({ dishes: [d('The Dirty Martini', 9)] }), 'Get the Dirty Martini');
  assert.equal(List.dishLine({ by: ['Alex'] }, p), 'Kinilaw 7, Cuban sandwich 9');
});
