// Occasions, planned nights, the picks and the veto, and the calendar file.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { start } from '../scripts/local/harness.mjs';
import { OCCASIONS } from '../lib/tab/guide/save.js';

const PHONES = { alex: '5550400001', sam: '5550400002', pat: '5550400003' };
const day = n => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10), night = day(0);
let t, T = {}, city, tampa, P = {}, nona;
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');

before(async () => {
  t = await start({ seed: false });
  for (const [k, p] of Object.entries(PHONES)) T[k] = await t.login(p, k[0].toUpperCase() + k.slice(1));
  [city, tampa] = (await t.sql(`insert into tab.cities (name, region) values ('Testville', 'FL'), ('Bay', 'FL') returning id`)).map(c => c.id);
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
async function fresh({ linked = true } = {}) {
  for (const x of ['tonight_vetoes', 'visits', 'restaurants', 'partner_links', 'wants']) await t.sql(`delete from tab.${x}`);
  P = {};
  for (const [name, c] of [['Kaya', city], ['Zaru', city], ['Capa', city], ['Domu', city], ['Bern', tampa]]) P[name] = (await t.sql(`insert into tab.restaurants (city_id, name, cuisine, neighborhood, address, is_seed) values ($1, $2, 'Food', 'Center', '1 Main St', true) returning id`, [c, name]))[0].id;
  nona = (await t.sql(`insert into tab.restaurant_locations (restaurant_id, name, address, is_seed) values ($1, 'Lake Nona', '9 Lake St', true) returning id`, [P.Domu]))[0].id;
  if (linked) await t.sql(`insert into tab.partner_links (requester_phone, partner_phone, status) values ($1, $2, 'accepted')`, [PHONES.alex, PHONES.sam]);
}
const visit = (extra = {}) => ({ restaurant_id: P.Kaya, visited_on: '2026-05-01', people: ['me'], rating: {}, dishes: [], receipt_paths: [], ...extra });
const board = (who, args = {}) => good(who, 'tonight_get', { city_id: city, night, ...args });
const want = (who, ...names) => Promise.all(names.map(n => good(who, 'place_want', { id: P[n], want: true })));
const namesOf = b => b.picks.map(x => x.place.name);

test('the new ops need an account', async () => {
  for (const op of ['tonight_get', 'plan_save', 'plan_clear', 'tonight_veto']) assert.equal((await t.api(null, op)).status, 401, op);
});

test('occasion: saved, returned with the visit and the place, changed, taken off, checked', async () => {
  await fresh();
  const { id } = await good('alex', 'visit_save', visit({ occasion: 'date_night' }));
  assert.equal((await good('sam', 'visit_get', { id })).occasion, 'date_night');
  assert.equal((await good('alex', 'place_get', { id: P.Kaya })).visits[0].occasion, 'date_night');
  await good('alex', 'visit_save', { id, rating: { me: { score: 8 } } });
  assert.equal((await good('alex', 'visit_get', { id })).occasion, 'date_night', 'an edit that does not mention it keeps it');
  await fails(400, 'bad_occasion', 'alex', 'visit_save', { id, occasion: 'party' });
  await fails(400, 'bad_occasion', 'alex', 'visit_save', visit({ occasion: '' }));
  await good('alex', 'visit_save', { id, occasion: null });
  assert.equal((await good('alex', 'visit_get', { id })).occasion, null);
  for (const occasion of OCCASIONS) await good('alex', 'visit_save', { id, occasion });
  await assert.rejects(t.sql(`update tab.visits set occasion = 'party'`));
});

test('occasion belongs to the details: a former partner who was there cannot change it', async () => {
  await fresh();
  const { id } = await good('alex', 'visit_save', visit({ people: ['me', 'partner'], occasion: 'work' }));
  await t.sql('delete from tab.partner_links');
  await fails(403, 'details_locked', 'sam', 'visit_save', { id, occasion: 'casual' });
  await fails(404, null, 'pat', 'visit_get', { id });
});

test('the browser, the server and the database know the same occasions', () => {
  const words = vm.runInNewContext('(' + /const OCCASIONS = (\{.*?\});/.exec(read('js/guide.js'))[1] + ')');
  assert.deepEqual(Object.keys(words), OCCASIONS);
  const sql = /occasion in \(([^)]*)\)/.exec(read('supabase/migrations/20261226b_plans_occasions.sql'))[1];
  assert.deepEqual(sql.match(/\w+/g), OCCASIONS);
});

test('a planned night shows on both phones, and either of them may change or clear it', async () => {
  await fresh();
  await want('alex', 'Domu', 'Kaya');
  await good('alex', 'plan_save', { id: P.Domu, on: day(3), time: '19:30', location: nona });
  for (const who of ['alex', 'sam']) {
    const b = await board(who);
    assert.deepEqual(b.coming.map(c => [c.name, c.planned_on, c.planned_time, c.location]), [['Domu', day(3), '19:30', nona]]);
    assert.deepEqual(b.coming[0].locations.map(l => [l.id, l.address]), [['first', '1 Main St'], [nona, '9 Lake St']]);
    assert.deepEqual(namesOf(b), ['Kaya'], 'a planned place is not suggested as well');
  }
  await good('sam', 'plan_save', { id: P.Domu, on: day(5), time: null, location: 'first' });
  const b = await board('alex');
  assert.deepEqual(b.coming.map(c => [c.planned_on, c.planned_time, c.location]), [[day(5), null, 'first']]);
  assert.equal((await t.sql('select 1 from tab.wants where planned_on is not null')).length, 1, 'one plan, not two');
  assert.equal((await good('sam', 'place_get', { id: P.Domu })).want.me, false, 'changing a date saves nothing to the other list');
  await good('sam', 'plan_clear', { id: P.Domu });
  assert.equal((await board('alex')).coming.length, 0);
  assert.equal((await good('alex', 'place_get', { id: P.Domu })).want.me, true, 'still wanted');
});

test('a stranger neither sees nor touches a plan; unlinking ends the sharing', async () => {
  await fresh();
  await good('alex', 'plan_save', { id: P.Kaya, on: day(1) });
  assert.equal((await good('alex', 'place_get', { id: P.Kaya })).want.me, true, 'planning puts it on Want to try');
  await good('pat', 'plan_clear', { id: P.Kaya });
  await good('pat', 'plan_save', { id: P.Kaya, on: day(9) });
  assert.deepEqual((await board('alex')).coming.map(c => c.planned_on), [day(1)]);
  assert.deepEqual((await board('pat')).coming.map(c => c.planned_on), [day(9)]);
  await t.sql('delete from tab.partner_links');
  assert.equal((await board('sam')).coming.length, 0);
  const secret = (await good('alex', 'place_save', { city_id: city, name: 'Secret' })).id;
  await fails(404, 'place_not_found', 'pat', 'plan_save', { id: secret, on: day(1) });
  assert.ok(!JSON.stringify(await board('pat')).includes('Secret'));
});

test('bad dates, times and locations are refused', async () => {
  await fresh();
  const plan = extra => ({ id: P.Domu, on: day(1), ...extra });
  for (const on of [undefined, null, 5, '', '2026-02-30', 'tomorrow', day(-5), '2999-01-01']) await fails(400, 'bad_date', 'alex', 'plan_save', plan({ on }));
  for (const time of ['25:00', '7pm', 19, '19:00:00']) await fails(400, 'bad_time', 'alex', 'plan_save', plan({ time }));
  await fails(400, null, 'alex', 'plan_save', plan({ location: 'x' }));
  await fails(404, 'location_not_found', 'alex', 'plan_save', plan({ id: P.Kaya, location: nona }));
  for (const n of [undefined, 'x', day(-9), day(9)]) await fails(400, 'bad_night', 'alex', 'tonight_get', { city_id: city, night: n });
  await fails(404, 'city_not_found', 'alex', 'tonight_get', { city_id: P.Kaya, night });
});

test('plans in another city show too, soonest first', async () => {
  await fresh();
  await good('alex', 'plan_save', { id: P.Bern, on: day(4) });
  await good('sam', 'plan_save', { id: P.Kaya, on: day(6) });
  await good('sam', 'plan_save', { id: P.Zaru, on: day(4), time: '18:00' });
  assert.deepEqual((await board('alex')).coming.map(c => [c.name, c.city]), [['Bern', 'Bay'], ['Zaru', null], ['Kaya', null]]);
});

test('logging the visit ends the plan for that night, whoever made it; a later plan stays', async () => {
  await fresh();
  await good('sam', 'plan_save', { id: P.Kaya, on: day(-1) });
  assert.deepEqual(namesOf(await board('alex')), ['Kaya'], 'a night that has passed can be picked again');
  await good('alex', 'visit_save', visit({ visited_on: day(-1), people: ['me', 'partner'] }));
  assert.equal((await board('sam')).coming.length, 0); assert.equal((await good('sam', 'place_get', { id: P.Kaya })).want.me, false);
  // Alone, on a plan the other person made: the plan is done, their bookmark is theirs.
  await good('sam', 'plan_save', { id: P.Zaru, on: day(-1), time: '19:00', location: 'first' });
  await good('alex', 'visit_save', visit({ restaurant_id: P.Zaru, visited_on: day(-1) }));
  assert.equal((await board('alex')).coming.length, 0); assert.equal((await good('sam', 'place_get', { id: P.Zaru })).want.me, true);
  // Writing up an old dinner does not cancel next week.
  await good('alex', 'plan_save', { id: P.Capa, on: day(6) });
  await good('alex', 'visit_save', visit({ restaurant_id: P.Capa, visited_on: '2025-01-01' }));
  assert.deepEqual((await board('alex')).coming.map(c => c.name), ['Capa']);
});

test('the picks come in the same order on both phones, all night', async () => {
  await fresh();
  await want('alex', 'Kaya', 'Zaru', 'Capa', 'Domu'); await want('sam', 'Zaru');
  const a = namesOf(await board('alex'));
  assert.equal(a.length, 4);
  assert.deepEqual(namesOf(await board('sam')), a); assert.deepEqual(namesOf(await board('alex')), a);
  assert.ok((await board('sam')).picks.some(x => x.reason === 'Alex wants to try it'));
});

test('one veto each per night: both phones drop the place, it can be taken back, a second one is refused', async () => {
  await fresh();
  await want('alex', 'Kaya', 'Zaru', 'Capa', 'Domu');
  const [one, two, three] = (await board('alex')).picks.map(x => x.place);
  await good('sam', 'tonight_veto', { night, id: one.id });
  await good('sam', 'tonight_veto', { night, id: one.id }); // sent twice
  const a = await board('alex'), s = await board('sam');
  assert.equal(a.picks[0].place.id, two.id, 'the next one moves up'); assert.deepEqual(namesOf(s), namesOf(a));
  assert.deepEqual(a.veto, { me: null, partner: { id: one.id, name: one.name } }); assert.deepEqual(s.veto, { me: { id: one.id, name: one.name }, partner: null });
  await fails(409, 'veto_used', 'sam', 'tonight_veto', { night, id: two.id });
  await good('alex', 'tonight_veto', { night, id: two.id });
  assert.equal((await board('sam')).picks[0].place.id, three.id);
  // Taking it back only touches your own.
  await good('alex', 'tonight_veto', { night, id: null });
  assert.deepEqual(namesOf(await board('alex')), namesOf(a));
  // Another night starts clean.
  assert.equal((await board('alex', { night: day(1) })).picks.length, 4);
  assert.equal((await board('pat')).veto.partner, null);
});

test('a place they have been to is never one they "want to try", also after its plan is taken away', async () => {
  await fresh();
  await good('alex', 'visit_save', visit({ people: ['me', 'partner'], rating: { me: { score: 9 }, partner: { score: 8 } } }));
  const reason = async who => (await board(who)).picks.find(x => x.place.id === P.Kaya)?.reason;
  assert.equal(await reason('alex'), 'You both loved it: 9 and 8');
  await good('alex', 'plan_save', { id: P.Kaya, on: night, time: null, location: null });
  assert.equal((await board('alex')).coming[0].been, true);
  await good('alex', 'plan_clear', { id: P.Kaya });
  assert.equal(await reason('alex'), 'You both loved it: 9 and 8'); assert.equal(await reason('sam'), 'You both loved it: 8 and 9');
  const domu = Object.keys(P).find(n => n !== 'Kaya');
  await good('alex', 'visit_save', visit({ restaurant_id: P[domu], rating: { me: { score: 6 } } })); await want('alex', domu);
  assert.equal((await board('alex')).picks.find(x => x.place.id === P[domu]).reason, 'You want to go back');
  await good('alex', 'plan_save', { id: P[Object.keys(P).at(-1)], on: day(1), time: null, location: null });
  assert.equal((await board('alex')).coming[0].been, false);
});

test('a veto needs a partner and a place you can see', async () => {
  await fresh({ linked: false });
  await want('pat', 'Kaya');
  await fails(400, 'no_partner', 'pat', 'tonight_veto', { night, id: P.Kaya });
  await fails(400, 'bad_night', 'pat', 'tonight_veto', { night: 'x', id: P.Kaya });
  assert.deepEqual(namesOf(await board('pat')), ['Kaya']);
});

// ── The calendar file ───────────────────────────────────────
const Cal = vm.runInNewContext(read('js/calendar.js') + ';Cal', { URL, URLSearchParams, TextEncoder, Blob });
const ev = { id: 'abc', name: 'Domu', address: '100 Sample St, Orlando, FL 32827', day: '2026-12-31', time: '23:00', url: 'https://tab.example/place/abc' };
const lines = s => s.replace(/\r\n /g, '').split('\r\n');

test('calendar: a two hour event at local time, with the address and the link', () => {
  const l = lines(Cal.ics(ev, new Date('2026-12-26T10:05:00Z')));
  assert.equal(l[0], 'BEGIN:VCALENDAR'); assert.equal(l.at(-2), 'END:VCALENDAR'); assert.equal(l.at(-1), '');
  for (const x of ['VERSION:2.0', 'DTSTAMP:20261226T100500Z', 'DTSTART:20261231T230000', 'DTEND:20270101T010000', 'SUMMARY:Domu', 'LOCATION:Domu\\, 100 Sample St\\, Orlando\\, FL 32827', 'URL:https://tab.example/place/abc', 'UID:abc-2026-12-31@tab']) assert.ok(l.includes(x), x);
});

test('calendar: no time means the whole day', () => {
  const s = Cal.ics({ ...ev, time: null });
  assert.ok(s.includes('DTSTART;VALUE=DATE:20261231\r\n')); assert.ok(s.includes('DTEND;VALUE=DATE:20270101\r\n'));
});

test('calendar: names cannot break the file, and long lines are folded without splitting a letter', () => {
  const name = 'Café; "Ñandú"\\, 日本\r\nEND:VCALENDAR ' + 'é'.repeat(90), s = Cal.ics({ ...ev, name });
  assert.equal(s.match(/^END:VCALENDAR/gm).length, 1);
  for (const l of s.split('\r\n')) assert.ok(Buffer.byteLength(l) <= 75, l);
  assert.ok(!/[^\r]\n/.test(s));
  assert.ok(lines(s).includes('SUMMARY:Café\\; "Ñandú"\\\\\\, 日本\\nEND:VCALENDAR ' + 'é'.repeat(90)));
});

test('calendar: the Google link carries the same event, and the file has a plain name', () => {
  const u = new URL(Cal.google({ ...ev, name: 'Otto\'s & Co' }));
  assert.equal(u.origin + u.pathname, 'https://calendar.google.com/calendar/render');
  assert.deepEqual([...u.searchParams.entries()].slice(0, 4), [['action', 'TEMPLATE'], ['text', 'Otto\'s & Co'], ['dates', '20261231T230000/20270101T010000'], ['location', 'Otto\'s & Co, 100 Sample St, Orlando, FL 32827']]);
  assert.equal(new URL(Cal.google({ ...ev, time: null })).searchParams.get('dates'), '20261231/20270101');
  assert.equal(Cal.fileName({ name: 'Otto\'s High Dive' }), 'otto-s-high-dive.ics'); assert.equal(Cal.fileName({ name: '日本' }), 'dinner.ics');
});

test('kept copies of Tonight go when something on it changes', async () => {
  const box = new Map(), answers = { tonight_get: { picks: [] } };
  const localStorage = new Proxy({ getItem: k => box.get(k) ?? null, setItem: (k, v) => { box.set(k, String(v)); }, removeItem: k => { box.delete(k); } }, { ownKeys: () => [...box.keys()], getOwnPropertyDescriptor: (_, k) => box.has(k) ? { enumerable: true, configurable: true, value: box.get(k) } : undefined, get: (o, k) => o[k] });
  const fetch = async (_, { body }) => ({ ok: true, status: 200, json: async () => ({ data: answers[JSON.parse(body).op] ?? {} }) });
  const ctx = vm.createContext({ console, crypto, URL, URLSearchParams, setTimeout, fetch, localStorage, navigator: {}, document: { hidden: false }, window: { location: { pathname: '/tonight', search: '' } }, sessionStorage: { setItem() {} }, location: {} });
  vm.runInContext(read('js/auth.js') + read('js/api.js') + ';globalThis.Api = Api; globalThis.Auth = Auth;', ctx);
  ctx.Auth.setUser('Alex', '5550100001'); ctx.Api.setToken('v2.x');
  const args = { city_id: 'c', night };
  for (const op of ['plan_save', 'plan_clear', 'tonight_veto', 'place_want', 'visit_save', 'visit_delete', 'partner_unlink', 'location_save']) {
    await ctx.Api.call('tonight_get', args);
    assert.ok(ctx.Api.kept('tonight_get', args), 'kept before ' + op);
    await ctx.Api.call(op, { id: 'a' });
    assert.equal(ctx.Api.kept('tonight_get', args), null, op);
  }
});
