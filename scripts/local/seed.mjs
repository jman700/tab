// LOCAL TESTS ONLY - sample people, a bill and a group. Alex (555) 010-0001 and Sam (555) 010-0002.
import crypto from 'node:crypto';
import fs from 'node:fs';
import { opaqueId } from '../../lib/tab/core.js';
import { seedInsights } from './seed-insights.mjs';

export async function seed(be) {
  await be.pg.exec(`
    insert into tab.users (phone, name, is_admin, venmo_handle, payment_methods) values
      ('5550100001','Alex',true,'alex-demo','[{"type":"venmo","handle":"alex-demo"}]'),('5550100002','Sam',false,null,'[]'),('5550100003','Pat O''Brien',false,null,'[]');
    insert into tab.bills (id,name,restaurant,created_by_phone,created_by_name,status,tip_percentage,subtotal,tax_amount,tax_items,grand_total) values
      ('11111111-1111-4111-8111-111111111111','Kaya','Kaya','5550100001','Alex','active',20,63,4.10,'[{"label":"Tax","amount":4.10}]',79.70);
    insert into tab.items (bill_id,name,price,quantity,position) values
      ('11111111-1111-4111-8111-111111111111','Chicken inasal',28,1,0),('11111111-1111-4111-8111-111111111111','Kinilaw',19,1,1),('11111111-1111-4111-8111-111111111111','Laing',16,1,2);
    insert into tab.guests (bill_id,name,phone,device_fingerprint) values
      ('11111111-1111-4111-8111-111111111111','Alex','5550100001','fp-alex'),('11111111-1111-4111-8111-111111111111','Sam','5550100002','fp-sam'),('11111111-1111-4111-8111-111111111111','Pat O''Brien','5550100003',null);
    insert into tab.groups (id,name,created_by) values ('22222222-2222-4222-8222-222222222222','Beach weekend','5550100001');
    insert into tab.group_members (group_id,phone,display_name) values
      ('22222222-2222-4222-8222-222222222222','5550100001','Alex'),('22222222-2222-4222-8222-222222222222','5550100002','Sam');
  `);
  await seedGuide(be);
}

// A plate of food seen from above, in warm colours.
const plate = (bg, food, accent) => Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="900" height="900" viewBox="0 0 90 90"><rect width="90" height="90" fill="${bg}"/><circle cx="45" cy="47" r="35" fill="#000" opacity=".15"/><circle cx="45" cy="45" r="34" fill="#f7f0e3"/><circle cx="45" cy="45" r="25" fill="#eadfca"/><path d="M27 48c2-16 15-22 27-15s12 25-3 29-26-1-24-14z" fill="${food}"/><path d="M34 47c5-8 15-9 22-3M36 54c6-5 13-5 19-1" stroke="${accent}" stroke-width="3" fill="none" stroke-linecap="round"/><g fill="${accent}"><circle cx="40" cy="38" r="2.5"/><circle cx="53" cy="39" r="2"/><circle cx="47" cy="58" r="2.2"/></g></svg>`);

// Sample restaurant guide: Alex and Sam are partners who often disagree. Reuses the real Orlando list when it is loaded.
async function seedGuide(be) {
  const one = async (sql, args) => (await be.sql(sql, args))[0];
  const A = '5550100001', S = '5550100002';
  await be.sql(`insert into tab.cities (name, region) values ('Orlando', 'FL'), ('Tampa', 'FL') on conflict do nothing`);
  const city = async name => (await one(`select id from tab.cities where lower(name) = lower($1) and region in ('FL', 'Florida') order by created_at limit 1`, [name])).id;
  const orlando = await city('Orlando'), tampa = await city('Tampa');
  await be.sql(`insert into tab.user_cities (phone, city_id, position) values ($1, $3, 0), ($2, $3, 0), ($1, $4, 1) on conflict do nothing`, [A, S, orlando, tampa]);
  await be.sql(`insert into tab.partner_links (requester_phone, partner_phone, status, accepted_at) values ($1, $2, 'accepted', now()) on conflict do nothing`, [A, S]);

  const R = {};
  for (const [name, cuisine, hood, price, michelin, blurb] of [
    ['Kaya', 'Filipino', 'Mills 50', 3, 'green', 'Modern Filipino cooking built on Florida farms.'],
    ['Camille', 'French-Vietnamese', 'Baldwin Park', 4, 'one', 'A counter tasting menu with French technique and Vietnamese flavors.'],
    ['Zaru', 'Japanese', 'Mills 50', 2, 'bib', 'Udon made in house, plus tempura.'],
    ['Prato', 'Italian', 'Winter Park', 3, 'recommended', 'Wood-fired pizza and handmade pasta on Park Avenue.'],
    ['Sorekara', 'Japanese', 'Baldwin Park', 4, 'two', 'A long, seasonal tasting menu served across several rooms.'],
    ['Kadence', 'Sushi', 'Audubon Park', 4, 'one', 'A small sushi counter with sake pairings.'],
    ['Soseki', 'Fusion', 'Winter Park', 4, 'one', 'An omakase that moves between Japan and Florida.'],
    ['Papa Llama', 'Peruvian', 'Curry Ford West', 3, 'one', 'Modern Peruvian plates in a relaxed room.'],
    ['Capa', 'Steakhouse', 'Lake Buena Vista', 4, 'one', 'Spanish-leaning steaks on a rooftop.'],
    ['Domu', 'Ramen', 'Audubon Park', 2, 'bib', 'House noodles and well-known wings.'],
    ['Otto\'s High Dive', 'Cuban', 'Milk District', 2, 'recommended', 'A rum bar with a Cuban kitchen.'],
    ['The Ravenous Pig', 'American', 'Winter Park', 3, 'recommended', 'A gastropub with its own beer garden.'],
    ['Tori Tori', 'Japanese', 'Mills 50', 2, null, 'Skewers over charcoal and late drinks.'],
    ['Se7en Bites', 'Bakery', 'Milk District', 1, null, 'Southern breakfast and big slices of pie.'],
  ]) {
    await be.sql(`insert into tab.restaurants (city_id, name, cuisine, neighborhood, price_level, michelin, blurb, is_seed) values ($1, $2, $3, $4, $5, $6, $7, true) on conflict (city_id, lower(name)) where is_seed do nothing`, [orlando, name, cuisine, hood, price, michelin, blurb]);
    R[name] = (await one(`select id from tab.restaurants where city_id = $1 and lower(name) = lower($2) and is_seed`, [orlando, name])).id;
  }
  await be.sql(`update tab.restaurants set address = '3201 Corrine Dr, Orlando, FL 32803' where id = $1`, [R.Domu]);
  await be.sql(`insert into tab.restaurant_locations (restaurant_id, name, address, phone, is_seed) values ($1, 'Lake Nona', '100 Sample St, Orlando, FL 32827', '(407) 555-0100', true) on conflict do nothing`, [R.Domu]);
  await be.sql(`insert into tab.restaurant_locations (restaurant_id, name, address, created_by) values ($1, 'Thornton Park', '200 Sample Blvd, Orlando, FL 32801', $2)`, [R.Domu, A]);
  // Links on the restaurant page (sample addresses, not real booking pages).
  await be.sql(`update tab.restaurants set booking_url = 'https://www.opentable.com/r/sample-kaya', menu_url = 'https://example.com/kaya/menu', instagram = 'sample.kaya', phone = coalesce(phone, '(407) 555-0111'), website = coalesce(website, 'https://example.com/kaya'), address = coalesce(address, '618 Sample Ave, Orlando, FL 32803') where id = $1`, [R.Kaya]);
  await be.sql(`update tab.restaurants set booking_url = 'https://resy.com/cities/orl/venues/sample-domu', instagram = 'sample.domu' where id = $1`, [R.Domu]);
  await be.sql(`update tab.restaurant_locations set booking_url = 'https://www.exploretock.com/sample-domu-lake-nona' where restaurant_id = $1 and name = 'Lake Nona'`, [R.Domu]);
  await be.sql(`update tab.restaurants set booking_url = 'https://example.com/zaru/book' where id = $1`, [R.Zaru]);
  // Real coordinates of the shared list (scripts/geocode.mjs), so distances and the map have something to show.
  const { toSql } = await import('../geocode.mjs');
  await be.pg.exec(toSql(JSON.parse(fs.readFileSync(new URL('../data/place-coords.json', import.meta.url), 'utf8'))));
  await be.sql(`update tab.restaurants set lat = 28.5527, lng = -81.3681 where id = $1`, [R.Kaya]); // roughly, for the sample only
  await be.sql(`update tab.restaurant_locations set lat = 28.3772, lng = -81.2472 where restaurant_id = $1 and name = 'Lake Nona'`, [R.Domu]);
  R.Lola = (await one(`insert into tab.restaurants (city_id, name, cuisine, neighborhood, price_level, created_by) values ($1, 'Lola''s back porch', 'Supper club', 'College Park', 2, $2) returning id`, [orlando, A])).id;
  await be.sql(`insert into tab.wants (phone, restaurant_id) values ($1, $3), ($2, $3), ($1, $4), ($2, $5), ($1, $6)`, [A, S, R.Sorekara, R.Kadence, R['Papa Llama'], R.Capa]);

  const photo = async (who, restaurant, visit, dish, colours) => {
    const path = `guide/${opaqueId('u', who)}/${crypto.randomUUID()}.jpg`;
    be.files.set(path, { body: plate(...colours), type: 'image/svg+xml' });
    await be.sql(`insert into tab.guide_photos (restaurant_id, visit_id, dish_id, path, created_by) values ($1, $2, $3, $4, $5)`, [restaurant, visit, dish, path, who]);
  };
  // r = { [phone]: [score, note, again?, private?, entered by?] }
  const rate = async (visit, dish, r) => {
    for (const [who, [score, note = null, again = null, priv = false, by = who]] of Object.entries(r)) await be.sql(`insert into tab.ratings (visit_id, dish_id, phone, score, note, again, note_private, entered_by) values ($1, $2, $3, $4, $5, $6, $7, $8)`, [visit, dish, who, score, note, again, priv, by]);
  };
  const visit = async ({ at, by, on, occasion = null, people, money = [], rating, dishes, colours }) => {
    const v = (await one(`insert into tab.visits (restaurant_id, created_by, visited_on, occasion, subtotal, tax, tip, total) values ($1, $2, $3, $4, $5, $6, $7, $8) returning id`, [R[at], by, on, occasion, ...[0, 1, 2, 3].map(i => money[i] ?? null)])).id;
    for (const p of people) await be.sql(`insert into tab.visit_people (visit_id, phone) values ($1, $2)`, [v, p]);
    await rate(v, null, rating);
    let position = 0;
    for (const [name, price, r, pic] of dishes) {
      const d = (await one(`insert into tab.dishes (visit_id, name, price, position) values ($1, $2, $3, $4) returning id`, [v, name, price, position++])).id;
      await rate(v, d, r);
      if (pic) await photo(by, R[at], v, d, pic);
    }
    if (colours) await photo(by, R[at], v, null, colours);
  };
  const both = [A, S];
  await visit({ at: 'Kaya', by: A, on: '2026-11-14', occasion: 'date_night', people: both, money: [79, 5.14, 15.8, 99.94], colours: ['#7a3e1d', '#c9782f', '#7d9a4b'],
    rating: { [A]: [9, 'Sit in the garden. Ask what came in that morning.', true], [S]: [8, 'Lovely room, slow start.', true] },
    dishes: [['Chicken inasal', 28, { [A]: [9, 'Smoky and juicy.', true], [S]: [8] }, ['#5b2f1a', '#d08a3c', '#f0c36a']], ['Kinilaw', 19, { [A]: [9, 'Bright and sharp.', true], [S]: [4, 'Far too sour for me.', false] }, ['#8a5a34', '#e6b39a', '#6f8f45']], ['Laing', 16, { [A]: [7], [S]: [8, null, true] }], ['Ube cake', 16, { [S]: [9, 'Save room for this.', true] }]] });
  await visit({ at: 'Zaru', by: S, on: '2026-10-03', people: both, money: [47, 3.06, 9.4, 59.46], colours: ['#4a3322', '#e3c48f', '#a8552a'],
    rating: { [A]: [9, 'Best noodles in town.', true], [S]: [5, 'Good, but I would not drive for it.', false] },
    dishes: [['Niku udon', 19, { [A]: [10, 'Perfect chew.', true], [S]: [6] }, ['#6d4a2f', '#dcb57a', '#8b3f1f']], ['Shrimp tempura', 14, { [A]: [8], [S]: [7] }], ['Chicken karaage', 14, { [A]: [6], [S]: [8, 'Mine next time.', true] }]] });
  await visit({ at: 'Prato', by: A, on: '2026-08-22', occasion: 'anniversary', people: both, money: [71, 4.62, 14.2, 89.82],
    rating: { [A]: [7, 'Loud on Fridays, book the patio.', true], [S]: [8, 'He was tired and grumpy, I had a great time.', true, true] },
    dishes: [['Shishito peppers', 13, { [A]: [7], [S]: [7] }], ['Mustard spaghetti', 27, { [A]: [6], [S]: [9, null, true] }, ['#8f4a22', '#e7b04a', '#b5432a']], ['Meatballs', 31, { [A]: [8, null, null, false, S] }]] });
  await visit({ at: 'Camille', by: S, on: '2026-09-12', occasion: 'birthday', people: [S], money: [185, 12.03, 37, 234.03], colours: ['#33261c', '#b96f3b', '#dcc06b'],
    rating: { [S]: [10, 'The best meal of my year. Alex has to come.', true] },
    dishes: [['Tasting menu', 185, { [S]: [10, 'The duck course.', true] }, ['#513220', '#9c4a2c', '#e2a65a']]] });
  await visit({ at: 'Domu', by: A, on: '2026-06-12', people: both, rating: { [A]: [9, 'Get the wings.', true], [S]: [8] }, dishes: [['Richie Rich ramen', 17, { [A]: [9], [S]: [8] }]] });
  await visit({ at: 'Domu', by: A, on: '2026-10-20', people: both, rating: { [A]: [7, 'Louder than the first one.', true], [S]: [8] }, dishes: [['Domu wings', 14, { [A]: [9, null, true], [S]: [9, null, true] }]] });
  await be.sql(`update tab.visits set at_first = true where restaurant_id = $1 and visited_on = '2026-06-12'`, [R.Domu]);
  await be.sql(`update tab.visits set location_id = (select id from tab.restaurant_locations where restaurant_id = $1 and name = 'Lake Nona') where restaurant_id = $1 and visited_on = '2026-10-20'`, [R.Domu]);
  await visit({ at: 'Lola', by: A, on: '2026-07-04', occasion: 'friends', people: [A], rating: { [A]: [8, 'Cash only, bring a chair.', true] }, dishes: [['Smoked ribs', 18, { [A]: [9] }]] });

  // Tonight: more to pick from, a night coming up at the second Domu, one that has passed, and Sam's veto for tonight.
  const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toLocaleDateString('en-CA'); }, night = new Date(Date.now() - 4 * 36e5).toLocaleDateString('en-CA');
  for (const [who, name] of [[A, 'Soseki'], [S, 'Soseki'], [S, 'The Ravenous Pig'], [A, 'Tori Tori'], [S, 'Otto\'s High Dive']]) await be.sql(`insert into tab.wants (phone, restaurant_id) values ($1, $2)`, [who, R[name]]);
  await be.sql(`insert into tab.wants (phone, restaurant_id, planned_on, planned_time, planned_location) values ($1, $2, $3, '19:30', (select id::text from tab.restaurant_locations where restaurant_id = $2 and name = 'Lake Nona'))`, [S, R.Domu, day(2)]);
  await be.sql(`update tab.wants set planned_on = $3, planned_time = '18:00' where phone = $1 and restaurant_id = $2`, [A, R.Kadence, day(-3)]);
  await be.sql(`insert into tab.tonight_vetoes (phone, night, restaurant_id) values ($1, $2, $3)`, [S, night, R['Otto\'s High Dive']]);
  await photo(S, R.Soseki, null, null, ['#3d2a1e', '#c86f4a', '#8fa15a']);
  await seedInsights({ be, visit, R, A, S });
}
