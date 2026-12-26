// Links on the restaurant page: what is accepted and returned, the links themselves, what to order again, and the import script.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { start } from '../scripts/local/harness.mjs';
import { cleanInstagram, cleanLink } from '../lib/tab/guide/links.js';
import { plan, toSql } from '../scripts/import-links.mjs';

const read = f => fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8');
const Links = new Function('escHtml', 'icon', read('links.js') + '\nreturn Links;')(s => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;'), () => '');
const { PlacePicks, PlaceCard } = new Function(read('place-card.js') + '\nreturn { PlacePicks, PlaceCard };')();

let t, alex, sam, pat, city;
before(async () => {
  t = await start({ seed: false });
  alex = await t.login('5550400001', 'Alex'); sam = await t.login('5550400002', 'Sam'); pat = await t.login('5550400003', 'Pat');
  await t.sql(`insert into tab.partner_links (requester_phone, partner_phone, status) values ('5550400001', '5550400002', 'accepted')`);
  city = (await t.sql(`insert into tab.cities (name, region) values ('Linktown', 'FL') returning id`))[0].id;
});
after(() => t.stop());
const good = async (who, op, args) => { const r = await t.api(who, op, args); assert.equal(r.status, 200, JSON.stringify(r.error)); return r.data; };

test('links are https only and Instagram is a bare handle', () => {
  assert.equal(cleanLink(' resy.com/x '), 'https://resy.com/x'); assert.equal(cleanLink(''), null); assert.equal(cleanLink(null), null);
  for (const x of ['http://resy.com', 'javascript:alert(1)', 'data:text/html,x', 'https://me:pw@resy.com', 'https://nodots', 'https://x.com/' + 'a'.repeat(500), 'not a link']) assert.equal(cleanLink(x), undefined, x);
  for (const x of ['@Kaya.Orlando', 'kaya.orlando', 'https://www.instagram.com/kaya.orlando/?hl=en', 'instagram.com/kaya.orlando']) assert.equal(cleanInstagram(x), 'kaya.orlando', x);
  for (const x of ['two words', 'a'.repeat(31), 'https://instagram.com/p/abc', 'https://evil.com/kaya', 'x"y']) assert.equal(cleanInstagram(x), undefined, x);
});

test('place_save and location_save keep the links; a form that does not send them changes nothing', async () => {
  const base = { city_id: city, name: 'Kaya' };
  const { id } = await good(alex, 'place_save', { ...base, booking_url: 'https://www.opentable.com/r/kaya', menu_url: 'kaya.com/menu', instagram: '@Kaya' });
  const links = async who => { const p = await good(who, 'place_get', { id }); return [p.booking_url, p.menu_url, p.instagram, p.locations.map(l => l.booking_url)]; };
  assert.deepEqual(await links(sam), ['https://www.opentable.com/r/kaya', 'https://kaya.com/menu', 'kaya', ['https://www.opentable.com/r/kaya']]);
  await good(sam, 'place_save', { id, ...base, cuisine: 'Filipino' });
  assert.equal((await links(alex))[2], 'kaya');
  await good(alex, 'place_save', { id, ...base, menu_url: '', instagram: null });
  assert.deepEqual((await links(alex)).slice(0, 3), ['https://www.opentable.com/r/kaya', null, null]);
  for (const bad of [{ booking_url: 'http://x.com' }, { menu_url: 'javascript:alert(1)' }, { instagram: 'a b' }, { booking_url: { a: 1 } }, { menu_url: 5 }]) {
    const r = await t.api(alex, 'place_save', { id, ...base, ...bad }); assert.equal(r.status, 400); assert.equal(r.error.code, 'bad_link');
  }
  const loc = await good(alex, 'location_save', { restaurant_id: id, name: 'Winter Park', booking_url: 'https://resy.com/kaya-wp' });
  await good(sam, 'location_save', { id: loc.id, name: 'Winter Park', phone: '407 555 0100' });
  assert.deepEqual((await links(alex))[3], ['https://www.opentable.com/r/kaya', 'https://resy.com/kaya-wp']);
  assert.equal((await t.api(alex, 'location_save', { id: loc.id, name: 'Winter Park', booking_url: 'http://x.com' })).error.code, 'bad_link');
  assert.equal((await t.api(pat, 'place_save', { id, ...base, instagram: 'mine' })).status, 404);
  await assert.rejects(t.sql(`update tab.restaurants set booking_url = 'http://x.com' where id = $1`, [id]));
});

const place = { name: "Otto's & Co", city: { name: 'Orlando', region: 'FL' }, website: 'http://otto.com', menu_url: 'https://otto.com/menu', instagram: 'otto' };
const loc = { id: 'first', name: 'Milk District', address: '1 Main St, Orlando, FL', phone: '(407) 555-0100 x12', booking_url: 'https://www.opentable.com/r/otto', closed: false };

test('the links go where they should', () => {
  const by = Object.fromEntries(Links.actions(place, loc, false).map(a => [a.key, a]));
  assert.deepEqual(Object.keys(by), ['reserve', 'directions', 'call', 'website', 'menu', 'ride', 'instagram']);
  assert.equal(by.reserve.label, 'Reserve on OpenTable'); assert.equal(by.call.href, 'tel:4075550100');
  assert.equal(new URL(by.directions.href).searchParams.get('destination'), "Otto's & Co, 1 Main St, Orlando, FL");
  assert.equal(by.website.href, 'http://otto.com/'); assert.equal(by.instagram.href, 'https://www.instagram.com/otto/');
  const [uber, lyft] = by.ride.choose.map(x => new URL(x[1]));
  assert.equal(uber.origin + uber.pathname, 'https://m.uber.com/ul/'); assert.equal(uber.searchParams.get('dropoff[formatted_address]'), loc.address); assert.equal(uber.searchParams.get('pickup'), 'my_location');
  assert.equal(lyft.origin + lyft.pathname, 'https://lyft.com/ride'); assert.equal(lyft.searchParams.get('destination[address]'), loc.address);
  const ios = Links.actions(place, loc, true).find(a => a.key === 'directions').choose.map(x => new URL(x[1]));
  assert.equal(ios[0].searchParams.get('daddr'), loc.address); assert.equal(ios[0].searchParams.get('q'), place.name); assert.equal(ios[1].hostname, 'www.google.com');
});

test('a button shows only when there is something behind it', () => {
  const keys = (p, l) => Links.actions(p, l, false).map(a => a.key);
  const bare = { name: 'X', city: place.city };
  assert.deepEqual(keys(bare, { name: 'Area' }), []); // no address: no Directions either, a name search could land anywhere
  assert.deepEqual(keys(place, { ...loc, closed: true }), ['website', 'menu', 'instagram']);
  assert.deepEqual(keys({ ...bare, website: 'javascript:alert(1)', menu_url: 'http://x.com', instagram: '"><b>' }, { name: 'A', booking_url: 'http://x.com', phone: 'none' }), []);
  const html = Links.rowHtml(Links.actions(place, loc, false));
  assert.ok(!/href="(?!https?:|tel:)/.test(html)); assert.equal((html.match(/_blank/g) || []).length, (html.match(/noopener noreferrer/g) || []).length);
});

test('booking providers and iPads are recognised', () => {
  for (const [u, p] of [['https://www.opentable.com/r/x', 'OpenTable'], ['https://www.opentable.co.uk/r/x', 'OpenTable'], ['https://resy.com/x', 'Resy'], ['https://www.exploretock.com/x', 'Tock'], ['https://notresy.com/x', ''], ['https://opentable.com.evil.example/x', ''], ['https://sevenrooms.com/x', '']]) assert.equal(Links.provider(u), p, u);
  assert.equal(Links.reserveLabel('https://sevenrooms.com/x'), 'Reserve');
  assert.ok(Links.isIOS({ userAgent: 'Mozilla (iPhone; ...)' })); assert.ok(Links.isIOS({ userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 5 }));
  assert.ok(!Links.isIOS({ userAgent: 'Macintosh', platform: 'MacIntel', maxTouchPoints: 0 })); assert.ok(!Links.isIOS({ userAgent: 'Android' }));
});

test('order again and skip next time', () => {
  const d = (name, me, partner) => ({ name, rating: { me: me == null ? null : { score: me }, partner: partner == null ? null : { score: partner } } });
  const list = [d('Both', 8, 8), d('Only me', 9), d('Only them', null, 10), d('Split', 9, 4), d('Meh', 6, 4), d('Fine', 9, 7), d('Zero', 0), d('Unrated')];
  const names = r => [r.again.map(x => x.name), r.skip.map(x => x.name)];
  assert.deepEqual(names(PlacePicks.of(list)), [['Only them', 'Only me', 'Both'], ['Zero', 'Meh']]); // Split: one of them loved it, so it is not one to skip
  assert.deepEqual(PlacePicks.of(list).skip[1].scores, { me: 6, partner: 4 });
  assert.deepEqual(names(PlacePicks.of(list, false)), [['Only me', 'Split', 'Fine', 'Both'], ['Zero']]);
  assert.deepEqual(PlacePicks.of([]), { again: [], skip: [] });
});

test('no note reaches the picture', () => {
  const r = { me: { score: 9, note: 'SECRET1' }, partner: { score: 8, note: 'SECRET2', note_private: true } };
  const v = PlaceCard.dataOf({ name: 'Kaya', rating: r, dishes: [{ name: 'Laing', rating: r }] }, { me: 'Alex', partner: 'Sam' });
  assert.ok(!JSON.stringify(v).includes('SECRET')); assert.deepEqual(v.scores, { a: 9, b: 8 }); assert.equal(PlaceCard.fileName("Ômo by Jônt"), 'omo-by-jont.jpg');
  assert.equal(PlaceCard.dataOf({ name: 'Kaya', rating: r }, { me: 'Alex', partner: null }).scores.b, null);
});

test('the import script updates seeded rows only', async () => {
  const places = [{ name: "Otto's", neighborhood: 'Milk District' }, { name: 'Domu', neighborhood: 'Audubon Park' }], more = [{ restaurant: 'Domu', name: 'Lake Nona' }];
  const e = (name, location, x) => ({ name, location, booking_url: null, booking_provider: null, menu_url: null, instagram: null, source: 'https://x.com', ...x });
  const p = plan([e("Otto's", null, { booking_url: 'https://resy.com/otto', booking_provider: 'resy', instagram: '@otto' }), e('Domu', 'Audubon Park', { menu_url: 'https://domu.com/m' }), e('Domu', 'lake nona', { booking_url: 'https://www.exploretock.com/d', booking_provider: 'resy', instagram: 'domu' })], places, more);
  assert.deepEqual(p.errors, []); assert.equal(p.warnings.length, 1);
  assert.deepEqual(p.places, [{ name: "Otto's", booking_url: 'https://resy.com/otto', menu_url: null, instagram: 'otto' }, { name: 'Domu', booking_url: null, menu_url: 'https://domu.com/m', instagram: 'domu' }]);
  assert.deepEqual(p.locations, [{ restaurant: 'Domu', name: 'Lake Nona', booking_url: 'https://www.exploretock.com/d' }]);
  assert.equal(plan([e('Nope', null), e('Domu', 'Mars'), e('Domu', null, { booking_url: 'http://x.com' })], places, more).errors.length, 3);

  const [orl] = await t.sql(`select id from tab.cities where lower(name) = 'orlando'`);
  for (const n of ["Otto's", 'Domu']) await t.sql(`insert into tab.restaurants (city_id, name, is_seed) values ($1, $2, true) on conflict do nothing`, [orl.id, n]);
  await t.sql(`insert into tab.restaurant_locations (restaurant_id, name, is_seed) select id, 'Lake Nona', true from tab.restaurants where name = 'Domu' and is_seed on conflict do nothing`);
  await t.sql(`insert into tab.restaurants (city_id, name, created_by, menu_url) values ($1, 'Domu', '5550400001', 'https://mine.com/')`, [orl.id]);
  await t.sql(`update tab.restaurants set booking_url = 'https://keep.com/' where name = 'Domu' and is_seed`);
  for (let i = 0; i < 2; i++) await t.backend.pg.exec(toSql(p));
  assert.deepEqual(await t.sql(`select booking_url, menu_url, instagram from tab.restaurants where name = 'Domu' order by is_seed`), [{ booking_url: null, menu_url: 'https://mine.com/', instagram: null }, { booking_url: 'https://keep.com/', menu_url: 'https://domu.com/m', instagram: 'domu' }]);
  assert.equal((await t.sql(`select l.booking_url b from tab.restaurant_locations l join tab.restaurants r on r.id = l.restaurant_id where r.name = 'Domu' and l.name = 'Lake Nona' and l.is_seed`))[0].b, 'https://www.exploretock.com/d');
});
