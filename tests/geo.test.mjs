// Distances and pins (js/geo.js), coordinates and occasions in the list, the geocoding script, and the map staying quiet until asked.
import test, { before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { start } from '../scripts/local/harness.mjs';
import { accept, addresses, parse, toSql } from '../scripts/geocode.mjs';
import { build } from '../api/sw.js';

const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const plain = x => JSON.parse(JSON.stringify(x));
function browser(extra = {}) {
  const box = new Map(), localStorage = { getItem: k => box.has(k) ? box.get(k) : null, setItem: (k, v) => box.set(k, String(v)), removeItem: k => box.delete(k) };
  const ctx = vm.createContext({ localStorage, navigator: {}, ...extra });
  vm.runInContext(read('js/geo.js') + ';globalThis.Geo = Geo;', ctx);
  return { Geo: ctx.Geo, box };
}
const { Geo } = browser(), DOWNTOWN = { lat: 28.5384, lng: -81.3789 };
const near = (a, b, by) => assert.ok(Math.abs(a - b) <= by, `${a} is not within ${by} of ${b}`);

test('distances in miles', () => {
  assert.equal(Geo.miles(DOWNTOWN, DOWNTOWN), 0);
  near(Geo.miles({ lat: 0, lng: 0 }, { lat: 1, lng: 0 }), 69.09, 0.05);           // one degree of latitude
  near(Geo.miles(DOWNTOWN, { lat: 27.9506, lng: -82.4572 }), 77.4, 1);            // Orlando to Tampa
  near(Geo.miles({ lat: 0, lng: 179.5 }, { lat: 0, lng: -179.5 }), 69.09, 0.05); // across the date line
  near(Geo.miles({ lat: 0, lng: 0 }, { lat: 0, lng: 180 }), 12437, 2);           // the far side of the world, no NaN
  assert.deepEqual([0, 0.04, 0.1, 0.96, 1.04, 2.34, 9.94, 9.96, 77.4, 1234].map(Geo.label),
    ['Less than 0.1 miles', 'Less than 0.1 miles', '0.1 miles', '1 mile', '1 mile', '2.3 miles', '9.9 miles', '10 miles', '77 miles', '1,234 miles']);
});

test('closest first, by the closest open location; places without coordinates go last in their old order', () => {
  const at = (lat, lng, more = {}) => ({ name: null, lat, lng, been: false, closed: false, ...more });
  const rows = [
    { id: 'none1' }, { id: 'far', spots: [at(29, -81.38)] },
    { id: 'two', spots: [at(29, -81.38, { name: 'North' }), at(28.54, -81.379, { name: 'Center' })] },
    { id: 'none2', lat: null, lng: null, spots: [] }, { id: 'shut', spots: [at(28.5384, -81.3789, { closed: true }), at(28.6, -81.38)] }, { id: 'own', lat: 28.55, lng: -81.38 },
  ];
  assert.deepEqual(plain(Geo.byDistance(rows, DOWNTOWN).map(r => r.id)), ['two', 'own', 'shut', 'far', 'none1', 'none2']);
  assert.equal(Geo.nearest(rows[2], DOWNTOWN).name, 'Center');
  assert.equal(Geo.nearest(rows[0], DOWNTOWN), null);
  assert.equal(rows[0].id, 'none1', 'the list it was given is left alone');
});

test('a refused or missing location is explained; the position is not kept', async () => {
  const { Geo: g, box } = browser();
  await assert.rejects(g.locate(undefined), /cannot tell/);
  await assert.rejects(g.locate({ getCurrentPosition: (ok, no) => no({ code: 1 }) }), /Location is off for Tab/);
  await assert.rejects(g.locate({ getCurrentPosition: (ok, no) => no({ code: 3 }) }), /could not find/);
  assert.deepEqual(plain(await g.locate({ getCurrentPosition: ok => ok({ coords: { latitude: 1, longitude: 2, accuracy: 5 } }) })), { lat: 1, lng: 2 });
  assert.equal(box.size, 0);
  // The list asks for everything and sorts it itself: no position in any request.
  assert.ok(!/\b(lat|lng|here)\s*:/.test(/const query = .*/.exec(read('places.html'))[0]));
});

test('pins: where the pair was, every location of a wanted place', () => {
  const spot = (name, lat, been = false) => ({ name, lat, lng: -81, been, closed: false }), want = { me: true, partner: false }, no = { me: false, partner: false };
  const pins = Geo.pins([
    { id: 'been', visits_count: 2, want, spots: [spot('A', 28.1), spot('B', 28.2, true)] },
    { id: 'want', visits_count: 0, want, spots: [spot('C', 28.3), spot('D', 28.4)] },
    { id: 'door', visits_count: 0, want, spots: [spot(null, 28.2)] },
    { id: 'neither', visits_count: 0, want: no, spots: [spot(null, 28.5)] }, { id: 'nowhere', visits_count: 1, want: no, spots: [] },
  ]);
  assert.deepEqual(plain(pins.map(x => [x.place.id, x.kind, x.where])), [['been', 'been', 'B'], ['want', 'want', 'C'], ['want', 'want', 'D'], ['door', 'want', null]]);
});

test('pins that cover each other become one group; at the closest zoom they are nudged apart instead', () => {
  const at = (...xy) => xy.map(([x, y]) => ({ x, y }));
  const groups = Geo.group(at([0, 0], [10, 5], [300, 0], [20, 0], [300, 41]), 42);
  assert.deepEqual(plain(groups.map(g => g.of.length)).sort(), [2, 3]);
  const many = Array.from({ length: 60 }, (_, i) => ({ x: (i * 37) % 200, y: (i * 53) % 200 })), left = Geo.group(many, 42);
  assert.equal(left.reduce((n, g) => n + g.of.length, 0), 60, 'nobody is lost');
  for (const a of left) for (const b of left) assert.ok(a === b || Math.abs(a.x - b.x) >= 42 || Math.abs(a.y - b.y) >= 42, 'no two groups overlap');
  const door = at([5, 5], [5, 5], [5, 5], [20, 9]), by = Geo.apart(door, 42), now = door.map((p, i) => ({ x: p.x + by[i].dx, y: p.y + by[i].dy }));
  now.forEach((a, i) => now.forEach((b, j) => assert.ok(i === j || Math.abs(a.x - b.x) > 41 || Math.abs(a.y - b.y) > 41, 'still covered')));
  assert.deepEqual(plain(Geo.apart(at([0, 0], [100, 0]), 42)), [{ dx: 0, dy: 0 }, { dx: 0, dy: 0 }], 'pins with room stay where they are');
});

test('the map opens on where most pins are; directions are in words', () => {
  const town = Array.from({ length: 6 }, (_, i) => ({ lat: 28.54 + i / 200, lng: -81.38 })), tampa = { lat: 27.95, lng: -82.45 };
  assert.deepEqual(Geo.core([...town, tampa]), town);
  assert.equal(Geo.core([town[0], tampa]).length, 2, 'two places are both shown');
  assert.deepEqual([[29, -81.3789], [28.5384, -80], [27, -81.3789], [27.95, -82.45]].map(([lat, lng]) => Geo.direction(DOWNTOWN, { lat, lng })), ['north', 'east', 'south', 'southwest']);
});

test('"Where am I" never moves the map there: that would ask OpenStreetMap for the pictures around the person', () => {
  const page = read('map.html'), part = page.slice(page.indexOf('async function whereAmI'), page.indexOf("app.addEventListener('click'"));
  assert.ok(part.length > 100);
  assert.ok(!/setView|flyTo|panTo|fitBounds|Api\.|fetch|localStorage/.test(part));
});

test('occasion names: the guide\'s own win, unknown ones are still readable', () => {
  assert.equal(Geo.occasionLabel('date_night'), 'Date night'); assert.equal(Geo.occasionLabel('first_day_out'), 'First day out');
  assert.equal(Geo.occasions({ work: 'Business' }).work, 'Business'); assert.equal(Geo.occasions([['work', 'Office']]).work, 'Office'); assert.equal(Geo.occasions(undefined).work, 'Work');
});

test('the map is off until asked, remembered, and forgotten on signing out', () => {
  const { Geo: g, box } = browser();
  assert.equal(g.mapAllowed(), false); g.allowMap(true); assert.equal(g.mapAllowed(), true); g.allowMap(false); assert.equal(box.size, 0);
  assert.match(read('js/auth.js'), /drop\('tab_map'\)/);
  const page = read('map.html');
  assert.ok(!/<(script|link|img)[^>]+(leaflet|openstreetmap)/i.test(page), 'nothing of the map is in the page itself');
  assert.match(page, /&copy; <a href="https:\/\/www\.openstreetmap\.org\/copyright"[^>]*>OpenStreetMap<\/a> contributors/);
});

test('the service worker leaves map pictures alone and knows the map page', () => {
  const on = {}, self = { addEventListener: (k, f) => { on[k] = f; } };
  vm.runInContext(build(), vm.createContext({ self, URL, location: new URL('https://tab.test/sw.js'), caches: { open: async () => ({ match: async () => 'kept' }) }, fetch: async () => 'net' }));
  const answers = url => { let hit = false; on.fetch({ request: { url, method: 'GET' }, respondWith: () => { hit = true; } }); return hit; };
  assert.equal(answers('https://tile.openstreetmap.org/12/1123/1706.png'), false);
  assert.equal(answers('https://tab.test/map?city=1'), true); assert.equal(answers('https://tab.test/js/vendor/leaflet-1.9.4.js'), true); assert.equal(answers('https://tab.test/js/vendor/leaflet-1.9.4.css'), true);
});

test('geocoding: only the building itself counts', () => {
  assert.deepEqual(parse('3201 Corrine Dr., #100, Orlando, FL 32803'), { number: '3201', road: 'corrine drive', city: 'Orlando', zip: '32803' });
  assert.equal(parse('480 N. Orlando Ave., Suite C-134, Winter Park, FL').city, 'Winter Park');
  const w = parse('1110 E. Colonial Dr., Orlando, FL 32803'), hit = (address, lat = '28.5531', lon = '-81.3659') => ({ lat, lon, address });
  assert.deepEqual(accept(w, hit({ house_number: '1110', road: 'East Colonial Drive', postcode: '32803' })), { lat: 28.5531, lng: -81.3659 });
  assert.ok(accept(w, hit({ house_number: '1108;1110', road: 'East Colonial Drive', city: 'Orlando', postcode: '32814' })));
  assert.equal(accept(w, hit({ house_number: '1110', road: 'West Colonial Drive', postcode: '32803' })), null);
  assert.equal(accept(w, hit({ house_number: '1110', road: 'East Colonial Drive', city: 'Winter Park', postcode: '32789' })), null, 'the next town');
  assert.equal(parse('7600 Dr. Phillips Blvd., Orlando, FL 32819').road, 'doctor phillips boulevard');
  assert.equal(accept(w, hit({ road: 'East Colonial Drive', postcode: '32803' })), null);
  assert.equal(accept(w, hit({ house_number: '1110', road: 'East Pine Street', postcode: '32803' })), null);
  assert.equal(accept(w, hit({ house_number: '1110', road: 'East Colonial Drive', postcode: '32803' }, '40.7', '-74')), null);
});

test('the saved coordinates belong to places on the list and are around Orlando', () => {
  const rows = JSON.parse(read('scripts/data/place-coords.json')), keys = new Set(addresses().map(a => `${a.name}|${a.location}`));
  assert.ok(rows.length > 100);
  assert.equal(new Set(rows.map(r => `${r.name}|${r.location}`)).size, rows.length);
  for (const r of rows) { assert.ok(keys.has(`${r.name}|${r.location}`), r.name); assert.ok(r.lat > 27.9 && r.lat < 29.1 && r.lng > -82.1 && r.lng < -80.9, r.name); }
});

// ── The server ──────────────────────────────────────────────
const PHONES = { alex: '5550500001', pat: '5550500002' };
let t, T = {}, city;
before(async () => { t = await start({ seed: false }); for (const [k, p] of Object.entries(PHONES)) T[k] = await t.login(p, k); city = (await t.sql(`insert into tab.cities (name, region) values ('Mapville', 'FL') returning id`))[0].id; });
after(() => t.stop());
const good = async (who, op, args) => { const r = await t.api(T[who], op, args); assert.equal(r.status, 200, JSON.stringify(r.error)); return r.data; };
const add = async (name, lat = null, lng = null) => (await t.sql(`insert into tab.restaurants (city_id, name, neighborhood, is_seed, lat, lng) values ($1, $2, 'Center', true, $3, $4) returning id`, [city, name, lat, lng]))[0].id;

test('the list and the place page carry coordinates, and say which location the pair was at', async () => {
  const a = await add('Alpha', 28.5, -81.3), b = await add('Beta');
  const north = (await t.sql(`insert into tab.restaurant_locations (restaurant_id, name, is_seed, lat, lng) values ($1, 'North', true, 28.9, -81.4) returning id`, [a]))[0].id;
  await good('alex', 'visit_save', { restaurant_id: a, visited_on: '2026-05-01', people: ['me'], rating: {}, dishes: [], receipt_paths: [], location: north });
  const list = await good('alex', 'places_search', { city_id: city }), alpha = list.rows.find(r => r.id === a), beta = list.rows.find(r => r.id === b);
  assert.deepEqual([alpha.lat, alpha.lng], [28.5, -81.3]);
  assert.deepEqual(alpha.spots, [{ name: 'Center', lat: 28.5, lng: -81.3, been: false, closed: false }, { name: 'North', lat: 28.9, lng: -81.4, been: true, closed: false }]);
  assert.deepEqual([beta.lat, beta.lng, beta.spots], [null, null, []]);
  assert.deepEqual((await good('alex', 'place_get', { id: a })).locations.map(l => [l.lat, l.lng]), [[28.5, -81.3], [28.9, -81.4]]);
  assert.ok((await good('pat', 'places_search', { city_id: city })).rows.find(r => r.id === a).spots.every(s => !s.been), 'someone else was not there');
});

test('coordinates come in pairs and on this planet', async () => {
  await assert.rejects(add('Half', 28.5, null)); await assert.rejects(add('Off', 128.5, 0));
});

test('all = the whole list in one answer; otherwise pages as before', async () => {
  for (let i = 0; i < 40; i++) await add('Place ' + i);
  const pages = await good('pat', 'places_search', { city_id: city }), all = await good('pat', 'places_search', { city_id: city, all: true });
  assert.equal(pages.rows.length, 30); assert.equal(all.rows.length, all.total); assert.ok(all.total >= 42);
  assert.deepEqual(all.rows.slice(0, 30).map(r => r.id), pages.rows.map(r => r.id));
});

test('occasions: tolerated when visits do not have them, filtered per person when they do', async () => {
  const before = await good('alex', 'places_search', { city_id: city }); // may run before the occasion migration
  assert.deepEqual(before.occasions, []);
  assert.equal((await good('alex', 'places_search', { city_id: city, occasion: 'friends' })).total, 0);
  await t.sql('alter table tab.visits add column if not exists occasion text');
  await t.sql(`update tab.visits set occasion = 'friends'`);
  const r = await good('alex', 'places_search', { city_id: city, occasion: 'friends' });
  assert.deepEqual(r.rows.map(x => x.name), ['Alpha']); assert.deepEqual(r.occasions, ['friends']);
  assert.equal((await good('alex', 'places_search', { city_id: city, occasion: 'work' })).total, 0);
  const other = await good('pat', 'places_search', { city_id: city, occasion: 'friends' });
  assert.equal(other.total, 0); assert.deepEqual(other.occasions, []);
});

test('the printed SQL fills shared places only, by name', async () => {
  const orlando = (await t.sql(`insert into tab.cities (name, region) values ('Orlando', 'FL') on conflict do nothing returning id`))[0]?.id || (await t.sql(`select id from tab.cities where name = 'Orlando'`))[0].id;
  await t.sql(`insert into tab.restaurants (city_id, name, is_seed) values ($1, 'Test O''Brien', true), ($1, 'Private', false)`, [orlando]);
  await t.backend.pg.exec(toSql([{ name: "Test O'Brien", location: null, lat: 28.5, lng: -81.3 }, { name: 'Private', location: null, lat: 28.5, lng: -81.3 }]));
  const rows = await t.sql(`select name, lat from tab.restaurants where city_id = $1 and name in ('Test O''Brien', 'Private') order by name`, [orlando]);
  assert.deepEqual(rows, [{ name: 'Private', lat: null }, { name: "Test O'Brien", lat: 28.5 }]);
});
