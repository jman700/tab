// Taste match, spending, places to go back to, year in review: the arithmetic, then who sees what over HTTP.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { MIN_SHARED, missed, spending, tasteMatch, yearInReview } from '../lib/tab/guide/stats.js';
import { start } from '../scripts/local/harness.mjs';

let n = 0;
const item = (me, partner, cuisine = '', restaurant = 'P' + ++n, dish = null) => ({ restaurant_id: restaurant, restaurant, dish, cuisine, scores: { me, partner } });
const visit = (visited_on, restaurant_id, total = null, currency = 'USD', extra = {}) => ({ visited_on, restaurant_id, total, currency, ...extra });

test('taste match: identical is 100, as far apart as possible is 0, one point of average gap costs 11', () => {
  const of = pairs => tasteMatch(pairs.map(p => item(...p))).percent;
  assert.equal(of(Array(5).fill([8, 8])), 100);
  assert.equal(of(Array(5).fill([1, 10])), 0);
  assert.equal(of(Array(5).fill([7, 8])), 89);
  assert.equal(of([[9, 9], [9, 9], [9, 9], [9, 9], [10, 1]]), 80);
});

test('taste match: needs enough shared scores; what only one of them rated never counts', () => {
  const few = [...Array(MIN_SHARED - 1).fill([5, 5]), [9, null], [null, 2], [null, null]].map(p => item(...p));
  assert.deepEqual(tasteMatch(few), { percent: null, shared: MIN_SHARED - 1, needed: MIN_SHARED, cuisines: [], agree: null, disagree: null, lean: 0 });
  assert.equal(tasteMatch([]).percent, null);
  const m = tasteMatch([...few, item(5, 5)]);
  assert.equal(m.percent, 100); assert.equal(m.shared, MIN_SHARED); assert.equal(m.disagree, null, 'nothing to disagree about');
});

test('taste match: cuisines, closest, furthest, who scores higher', () => {
  const m = tasteMatch([item(9, 9, 'Sushi', 'A'), item(6, 6, 'sushi', 'B'), item(9, 3, 'Italian', 'C', 'Ragu'), item(8, 5, 'Italian', 'D'), item(4, 5, 'Cuban', 'E'), item(7, 7, '', 'F')]);
  assert.deepEqual(m.cuisines, [{ cuisine: 'Sushi', percent: 100, shared: 2 }, { cuisine: 'Italian', percent: 50, shared: 2 }]);
  assert.equal(m.agree.restaurant, 'A', 'the one both liked most'); assert.equal(m.disagree.dish, 'Ragu');
  assert.equal(m.lean, 1.3);
});

test('spending: currencies stay apart, months without a visit are zero, no total means not counted', () => {
  const s = spending([visit('2026-12-01', 'a', 10.1), visit('2026-12-20', 'a', '20.2'), visit('2026-08-01', 'b', 100), visit('2026-09-01', 'c', 50, 'CAD'), visit('2026-12-02', 'a'), visit('2026-12-03', 'a', 0), visit('2025-12-31', 'z', 999)], '2026-12-26');
  assert.deepEqual(s.map(x => [x.currency, x.total, x.visits, x.average]), [['USD', 130.3, 3, 43.43], ['CAD', 50, 1, 50]]);
  assert.deepEqual(s[0].months.map(m => [m.month, m.total]), [['2026-07', 0], ['2026-08', 100], ['2026-09', 0], ['2026-10', 0], ['2026-11', 0], ['2026-12', 30.3]]);
  assert.deepEqual(s[0].top, [{ restaurant_id: 'b', total: 100, visits: 1 }, { restaurant_id: 'a', total: 30.3, visits: 2 }]);
  assert.deepEqual(spending([], '2026-12-26'), []); assert.deepEqual(spending([visit('2026-12-02', 'a')], '2026-12-26'), []);
});

test('spending: 12 months across a new year, and an old currency shows its own last months', () => {
  const [usd, eur] = spending([visit('2025-02-10', 'a', 5), visit('2026-01-10', 'a', 7), visit('2025-01-31', 'a', 1000), visit('2023-06-01', 'a', 40, 'EUR')], '2026-01-15');
  assert.deepEqual([usd.months.length, usd.months[0].month, usd.months.at(-1).month, usd.total, usd.current], [12, '2025-02', '2026-01', 12, true]);
  assert.deepEqual([eur.current, eur.months.at(-1).month, eur.months.length, eur.total], [false, '2023-06', 6, 40]);
});

test('not been back: over 90 days, 8 or more from everyone who rated it, most loved first', () => {
  const c = (name, me, partner, last, closed = false) => ({ name, scores: { me, partner }, last_visited_on: last, closed });
  const got = missed([c('both', 8, 9, '2026-01-01'), c('one rater', null, 10, '2026-01-01'), c('one says 7', 7, 10, '2026-01-01'), c('day 90', 10, 10, '2026-09-27'), c('day 91', 9, 9, '2026-09-26'), c('closed', 10, 10, '2026-01-01', true), c('unrated', null, null, '2026-01-01')], '2026-12-26');
  assert.deepEqual(got.map(x => x.name), ['one rater', 'day 91', 'both']);
});

test('review: counts, new places, date nights, currencies, ties', () => {
  const visits = [visit('2025-05-01', 'a', 10), visit('2026-05-01', 'a', 20, 'USD', { occasion: 'date_night' }), visit('2026-05-09', 'b', 30, 'CAD', { occasion: 'birthday' }), visit('2026-07-01', 'b', null, 'USD', { occasion: null }), visit('2026-07-02', 'c', 5)];
  const items = [item(9, 9, 'Thai', 'a'), item(null, 10, 'Cuban', 'b'), item(8, 2, 'Thai', 'c', 'Soup'), item(null, null, 'Thai', 'c')];
  const r = yearInReview(2026, visits, items, id => ({ a: 'Thai', b: 'Cuban', c: 'Thai' })[id]);
  assert.deepEqual([r.visits, r.places, r.new_places, r.date_nights], [4, 3, 2, 1]);
  assert.deepEqual(r.spent, [{ currency: 'USD', total: 25, visits: 2 }, { currency: 'CAD', total: 30, visits: 1 }]);
  assert.deepEqual(r.top_places.map(i => i.restaurant), ['a', 'b'], 'the place both scored goes before the one only one of them did'); assert.deepEqual(r.top_dishes.map(i => i.dish), ['Soup']);
  assert.equal(r.disagreement.dish, 'Soup');
  assert.deepEqual(r.cuisine, { name: 'Cuban', visits: 2 }, 'as many visits as Thai, but liked more');
  assert.deepEqual(r.busiest, { month: 5, visits: 2 }, 'the earlier of two equal months');
  assert.equal(r.match.percent, null);
});

test('review: the top favorite is a place both scored, looked for among all places and not only the best five', () => {
  const solo = ['s1', 's2', 's3', 's4', 's5', 's6'].map(name => item(10, null, 'Thai', name));
  const r = yearInReview(2026, [], [...solo, item(8, 8, 'Cuban', 'both'), item(10, 9, 'Cuban', 'both', 'Flan')], () => '');
  assert.deepEqual(r.top_places.map(i => i.restaurant), ['both', 's1', 's2', 's3', 's4'], 'seventh by average, first as the favorite of two');
  assert.deepEqual(r.top_dishes.map(i => i.dish), ['Flan']);
  const best = yearInReview(2026, [], [...solo, item(8, 8, 'Cuban', 'ok'), item(9, 10, 'Cuban', 'loved')], () => '');
  assert.equal(best.top_places[0].restaurant, 'loved', 'the best loved of the shared ones');
  const low = yearInReview(2026, [], [...solo, item(8, 7, 'Cuban', 'fine')], () => '');
  assert.deepEqual(low.top_places.map(i => i.restaurant), ['s1', 's2', 's3', 's4', 's5'], 'both scored it, but not highly enough to lead');
  const alone = yearInReview(2026, [], solo, () => '');
  assert.equal(alone.top_places[0].restaurant, 's1'); assert.equal(alone.top_places.length, 5);
});

test('review: an empty year', () => {
  const r = yearInReview(2024, [visit('2026-01-01', 'a', 9)], [], () => '');
  assert.deepEqual([r.visits, r.places, r.new_places, r.spent, r.top_places, r.top_dishes, r.disagreement, r.cuisine, r.busiest, r.match.percent], [0, 0, 0, [], [], [], null, null, null, null]);
});

// ── Over HTTP ───────────────────────────────────────────────
const PHONES = { alex: '5550300001', sam: '5550300002', pat: '5550300003' }, T = {};
let t, city, kaya, zaru;
before(async () => {
  t = await start({ seed: false });
  for (const [k, p] of Object.entries(PHONES)) T[k] = await t.login(p, k[0].toUpperCase() + k.slice(1));
  city = (await t.sql(`insert into tab.cities (name, region) values ('Testville', 'FL') returning id`))[0].id;
  [kaya, zaru] = await Promise.all(['Kaya', 'Zaru'].map(async name => (await t.sql(`insert into tab.restaurants (city_id, name, is_seed, cuisine) values ($1, $2, true, 'Filipino') returning id`, [city, name]))[0].id));
});
after(() => t.stop());
const good = async (who, op, a) => { const r = await t.api(T[who], op, a), text = JSON.stringify(r); assert.equal(r.status, 200, text); assert.ok(!/555030|created_by|"path"|secret/.test(text), op); return r.data; };
const dish = (name, me, partner) => ({ name, price: 10, quantity: 1, rating: { ...(me && { me: { score: me, note: 'secret', note_private: true } }), ...(partner && { partner: { score: partner } }) } });
const link = () => t.sql(`insert into tab.partner_links (requester_phone, partner_phone, status) values ($1, $2, 'accepted')`, [PHONES.alex, PHONES.sam]);

test('ops need an account, and a year has to be a year', async () => {
  for (const op of ['insights_home', 'insights_get', 'review_get']) assert.equal((await t.api(null, op)).status, 401);
  for (const year of ['x', 2026.5, 1, {}]) assert.equal((await t.api(T.alex, 'review_get', { year })).status, 400);
});

test('nothing logged, no partner, partner, then unlinked: each sees only what is theirs', async () => {
  let h = await good('alex', 'insights_home');
  assert.deepEqual([h.visits, h.match, h.back, h.partner], [0, null, {}, null]);
  assert.deepEqual((await good('alex', 'insights_get')).spending, []);
  assert.equal((await good('alex', 'review_get', { year: 2019 })).visits, 0);

  await link();
  await good('alex', 'visit_save', { restaurant_id: kaya, visited_on: '2026-01-05', people: ['me', 'partner'], currency: 'USD', total: 80, receipt_paths: [], rating: { me: { score: 9, note: 'secret', note_private: true }, partner: { score: 8 } }, dishes: [dish('Laing', 9, 9), dish('Kinilaw', 9, 3), dish('Ube', 7, 7)] });
  await good('sam', 'visit_save', { restaurant_id: zaru, visited_on: '2026-02-05', people: ['me'], currency: 'CAD', total: 20, receipt_paths: [], rating: { me: { score: 10 } }, dishes: [] });
  h = await good('alex', 'insights_home');
  assert.deepEqual(h.match, { percent: null, shared: 4, needed: 5 });
  assert.deepEqual(h.back[city].map(x => [x.name, x.scores]), [['Zaru', { me: null, partner: 10 }], ['Kaya', { me: 9, partner: 8 }]]);
  await good('alex', 'visit_save', { restaurant_id: zaru, visited_on: '2026-02-06', people: ['me'], currency: 'USD', receipt_paths: [], rating: { me: { score: 10 } }, dishes: [] });

  const mine = await good('alex', 'insights_get'), theirs = await good('sam', 'insights_get');
  assert.equal(mine.match.shared, 5); assert.equal(mine.match.percent, 84); assert.equal(theirs.match.percent, 84);
  assert.deepEqual([mine.match.disagree.dish, mine.match.disagree.scores, theirs.match.disagree.scores], ['Kinilaw', { me: 9, partner: 3 }, { me: 3, partner: 9 }]);
  assert.equal(mine.match.lean, -theirs.match.lean);
  assert.deepEqual(mine.spending.map(s => [s.currency, s.total, s.top[0].name]).sort(), [['CAD', 20, 'Zaru'], ['USD', 80, 'Kaya']]);
  const y = await good('sam', 'review_get', { year: 2026 });
  assert.deepEqual([y.visits, y.places, y.new_places, y.date_nights, y.match.percent, y.top_places[0].restaurant], [3, 2, 2, 0, 84, 'Zaru']);
  assert.ok(y.years.includes(2026));

  assert.equal((await good('pat', 'insights_get')).visits, 0);
  await t.sql('delete from tab.partner_links');
  const solo = await good('sam', 'insights_get');
  assert.equal(solo.match, null); assert.equal(solo.partner, null);
  const r = await good('sam', 'review_get', { year: 2026 });
  assert.deepEqual([r.disagreement, r.match], [null, null]);
  assert.ok(!JSON.stringify(r).includes('Alex'));
});
