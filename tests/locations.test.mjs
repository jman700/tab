// Restaurants with several locations: who sees which, where a visit was, and what sharing says.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import { start } from '../scripts/local/harness.mjs';

const PHONES = { alex: '5550300001', sam: '5550300002', pat: '5550300003' };
let t, T = {}, city, domu, zaru, nona;
const sql1 = async (q, a) => (await t.sql(q, a))[0];

before(async () => {
  t = await start({ seed: false });
  for (const [k, p] of Object.entries(PHONES)) T[k] = await t.login(p, k[0].toUpperCase() + k.slice(1));
  city = (await sql1(`insert into tab.cities (name, region) values ('Testville', 'FL') returning id`)).id;
});
after(() => t.stop());

async function call(who, op, args = {}) {
  const r = await t.api(T[who], op, args), text = JSON.stringify([r.data, r.error]);
  for (const p of Object.values(PHONES)) assert.ok(!text.includes(p), `${op} returned a phone number`);
  assert.ok(!/created_by|_phone/.test(text), `${op} returned an internal field`);
  return r;
}
const good = async (...a) => { const r = await call(...a); assert.equal(r.status, 200, `${a[1]}: ${JSON.stringify(r.error)}`); return r.data; };
const fails = async (status, code, ...a) => { const r = await call(...a); assert.equal(r.status, status, `${a[1]}: ${JSON.stringify(r.data)}`); if (code) assert.equal(r.error.code, code); };
async function fresh() {
  for (const x of ['visits', 'restaurants', 'partner_links', 'wants', 'guide_shares']) await t.sql(`delete from tab.${x}`);
  const add = async (name, hood, address) => (await sql1(`insert into tab.restaurants (city_id, name, neighborhood, address, is_seed) values ($1, $2, $3, $4, true) returning id`, [city, name, hood, address])).id;
  domu = await add('Domu', 'Audubon Park', '3201 Corrine Dr, Testville, FL 32803'); zaru = await add('Zaru', 'Mills 50', null);
  nona = (await sql1(`insert into tab.restaurant_locations (restaurant_id, name, address, phone, is_seed) values ($1, 'Lake Nona', '1 Lake St, Testville, FL 32827', '(407) 555-0100', true) returning id`, [domu])).id;
  await t.sql(`insert into tab.partner_links (requester_phone, partner_phone, status) values ($1, $2, 'accepted')`, [PHONES.alex, PHONES.sam]);
}
const visit = (extra = {}) => ({ restaurant_id: domu, visited_on: '2026-05-01', people: ['me'], rating: {}, dishes: [], receipt_paths: [], ...extra });
const place = (who, id = domu) => good(who, 'place_get', { id });

test('a place lists all its locations, and search finds it by any of them', async () => {
  await fresh();
  const p = await place('pat');
  assert.deepEqual(p.locations.map(l => [l.id, l.name, l.mine]), [['first', 'Audubon Park', false], [nona, 'Lake Nona', false]]);
  assert.equal(p.locations[1].address, '1 Lake St, Testville, FL 32827'); assert.equal(p.more_locations, 1);
  const found = await good('pat', 'places_search', { city_id: city, q: 'domu nona' });
  assert.deepEqual(found.rows.map(r => [r.name, r.more_locations]), [['Domu', 1]]);
  assert.equal((await place('pat', zaru)).locations.length, 1);
});

test('each visit keeps its location; the overall score covers all, each location has its own', async () => {
  await fresh();
  const a = await good('alex', 'visit_save', visit({ location: 'first', visited_on: '2026-01-01', rating: { me: { score: 9 } } }));
  const b = await good('alex', 'visit_save', visit({ location: nona, visited_on: '2026-02-01', rating: { me: { score: 5 } } }));
  const c = await good('alex', 'visit_save', visit({ visited_on: '2025-01-01' }));
  const p = await place('sam');
  assert.equal(p.scores.partner, 5);
  assert.deepEqual(p.locations.map(l => [l.name, l.scores.partner, l.visits_count]), [['Audubon Park', 9, 1], ['Lake Nona', 5, 1]]);
  assert.deepEqual(p.visits.map(v => v.location), ['Lake Nona', 'Audubon Park', null]);
  const v = await good('alex', 'visit_get', { id: b.id });
  assert.equal(v.location, nona); assert.equal(v.location_name, 'Lake Nona'); assert.equal(v.locations.length, 2);
  assert.equal((await good('alex', 'visit_get', { id: c.id })).location, null);
  // An edit that says nothing about it changes nothing; one that does, does.
  await good('alex', 'visit_save', { id: b.id, rating: { me: { score: 6 } } });
  assert.equal((await good('alex', 'visit_get', { id: b.id })).location, nona);
  await good('alex', 'visit_save', { id: b.id, location: 'first' });
  assert.equal((await good('alex', 'visit_get', { id: b.id })).location, 'first');
  await good('alex', 'visit_save', { id: a.id, location: nona });
  await good('alex', 'visit_save', { id: a.id, location: null });
  assert.equal((await good('alex', 'visit_get', { id: a.id })).location, null);
});

test('a location of another restaurant is refused, and moving a visit forgets the old one', async () => {
  await fresh();
  await fails(404, 'location_not_found', 'alex', 'visit_save', visit({ restaurant_id: zaru, location: nona }));
  await fails(400, null, 'alex', 'visit_save', visit({ location: 'x' }));
  const { id } = await good('alex', 'visit_save', visit({ location: nona }));
  await fails(404, 'location_not_found', 'alex', 'visit_save', { id, restaurant_id: zaru, location: nona });
  await good('alex', 'visit_save', { id, restaurant_id: zaru });
  assert.deepEqual(await sql1('select location_id, at_first from tab.visits where id = $1', [id]), { location_id: null, at_first: false });
  await assert.rejects(t.sql('update tab.visits set location_id = $2 where id = $1', [id, nona]));
});

test('added locations: mine and my partner\'s only; edit, remove, limits', async () => {
  await fresh();
  const { id } = await good('alex', 'location_save', { restaurant_id: domu, name: 'Dr. Phillips', address: '7600 Dr Phillips Blvd', phone: '407 555 0199' });
  assert.equal((await place('sam')).locations.find(l => l.id === id).mine, true);
  assert.equal((await place('pat')).locations.length, 2);
  await fails(404, 'location_not_found', 'pat', 'visit_save', visit({ location: id }));
  await fails(404, 'location_not_found', 'pat', 'location_save', { id, name: 'Mine now' });
  await fails(404, 'location_not_found', 'pat', 'location_remove', { id });
  for (const op of ['location_save', 'location_remove']) await fails(404, 'location_not_found', 'alex', op, { id: nona, name: 'x' });
  await fails(400, 'location_exists', 'sam', 'location_save', { restaurant_id: domu, name: 'dr phillips' });
  await fails(400, 'location_exists', 'sam', 'location_save', { restaurant_id: domu, name: 'audubon park' });
  await fails(400, null, 'sam', 'location_save', { restaurant_id: domu, name: '' });
  await fails(400, null, 'sam', 'location_save', { restaurant_id: domu, name: 'A', phone: 'call me' });
  await good('sam', 'location_save', { id, name: 'Dr. Phillips', address: 'New address' });
  assert.equal((await place('alex')).locations.find(l => l.id === id).address, 'New address');
  const v = await good('alex', 'visit_save', visit({ location: id, rating: { me: { score: 8 } } }));
  // A former partner who was not there loses it; removing it keeps the visit.
  await t.sql('delete from tab.partner_links');
  assert.equal((await place('sam')).locations.length, 2);
  await good('alex', 'location_remove', { id });
  const after = await good('alex', 'visit_get', { id: v.id });
  assert.equal(after.location, null); assert.equal(after.rating.me.score, 8);
});

test('someone who was there keeps seeing where, after unlinking', async () => {
  await fresh();
  const { id } = await good('alex', 'location_save', { restaurant_id: domu, name: 'Secret branch' });
  const v = await good('alex', 'visit_save', visit({ location: id, people: ['me', 'partner'] }));
  await t.sql('delete from tab.partner_links');
  assert.equal((await good('sam', 'visit_get', { id: v.id })).location_name, 'Secret branch');
  await fails(403, 'details_locked', 'sam', 'visit_save', { id: v.id, location: 'first' });
});

test('a closed location is only kept where it was visited', async () => {
  await fresh();
  await good('alex', 'visit_save', visit({ location: nona }));
  await t.sql('update tab.restaurant_locations set closed = true where id = $1', [nona]);
  const p = await place('alex');
  assert.equal(p.locations[1].closed, true); assert.equal(p.more_locations, 0); assert.equal(p.visits[0].location, 'Lake Nona');
  assert.equal((await place('pat')).locations.length, 1);
});

test('adding a place that is there already offers the new address as a location', async () => {
  await fresh();
  const add = x => good('alex', 'place_save', { city_id: city, name: 'DOMU', ...x });
  assert.deepEqual(await add({ neighborhood: 'Dr. Phillips', address: '7600 Dr Phillips Blvd' }), { id: domu, name: 'Domu', existing: true, new_location: { name: 'Dr. Phillips', address: '7600 Dr Phillips Blvd', phone: null } });
  for (const same of [{}, { neighborhood: 'lake nona' }, { address: '3201 Corrine Dr' }, { neighborhood: 'Corrine', address: '3201 Corrine Dr, Testville' }]) assert.equal((await add(same)).new_location, null);
  assert.equal((await add({ neighborhood: 'Lake Nona', address: '99 Other St' })).new_location.name, '99 Other St');
  assert.equal((await place('alex')).locations.length, 2); // nothing is added without asking
});

test('a shared list says where to go', async () => {
  await fresh();
  const preview = async () => (await good('alex', 'share_preview', { city_id: city, title: 'x', options: { whose: 'me', include: 'both', dishes: true, prices: true, photos: false, notes: true } })).places[0].neighborhood;
  await good('alex', 'visit_save', visit({ location: nona }));
  assert.equal(await preview(), 'Lake Nona and 1 more');
  await good('alex', 'visit_save', visit({ location: 'first' }));
  assert.equal(await preview(), 'Audubon Park and 1 more');
});

test('every location on the Orlando list found its restaurant', async () => {
  const list = JSON.parse((await import('node:fs')).readFileSync(new URL('../data/orlando-locations.json', import.meta.url), 'utf8'));
  const f = await start({ seed: false });
  try {
    const rows = await f.sql(`select r.name || '|' || l.name as k from tab.restaurant_locations l join tab.restaurants r on r.id = l.restaurant_id where l.is_seed`);
    assert.deepEqual(rows.map(r => r.k).sort(), list.map(l => `${l.restaurant}|${l.name}`).sort());
  } finally { await f.stop(); }
});
