// ============================================================
// TAB - ops: restaurant guide. Every export here is callable from the browser.
// Who may see what is decided in ../guide/data.js; saving a visit is in ../guide/save.js.
// ============================================================
import crypto from 'node:crypto';
import { sb, ok, pages, selectIn, bad, conflict, forbidden, notFound, num, str, uuid } from '../core.js';
import { needRealUser, getBill } from '../ctx.js';
import { cleanPaths, signedUpload } from '../storage.js';
import {
  Book, Urls, billsImOn, loadCity, loadLocations, locationKey, locationsOut, visitLocation, mayRemoveReceipt, nameKey, loadPlaces, loadWants, loosePhotos, photoOut, photoPrefix, ratingOut, receiptsOf, removeFiles, scoresOf,
  viewer, visibleVisit, visibleVisits, visiblePlace, visitDetails, visitPeople, visitRating, words,
} from '../guide/data.js';
import { cleanInstagram, cleanLink } from '../guide/links.js';
import { suggestions } from '../guide/night.js';
import { MAX_DISHES, MAX_PHOTOS, ownPaths, saveVisit, visitForBill } from '../guide/save.js';

const cityOut = c => ({ id: c.id, name: c.name, region: c.region });
const getCity = async id => {
  const c = ok(await sb().from('cities').select('*').eq('id', uuid(id, 'city id')).maybeSingle());
  if (!c) throw notFound('City not found', 'city_not_found');
  return c;
};
const myCities = async me => {
  const rows = await pages(() => sb().from('user_cities').select('*').eq('phone', me).order('position').order('city_id'));
  const byId = new Map((await selectIn('cities', 'id', rows.map(r => r.city_id))).map(c => [c.id, c]));
  return rows.map(r => byId.get(r.city_id));
};
const recent = (a, b) => (b.last_visited_on || '').localeCompare(a.last_visited_on || '') || a.name.localeCompare(b.name);

// ── Home ────────────────────────────────────────────────────
export async function guide_home(ctx, a) {
  const v = await viewer(ctx);
  const [me, cities, asked] = await Promise.all([
    sb().from('users').select('name').eq('phone', v.me).maybeSingle().then(ok), myCities(v.me), a.city_id != null ? getCity(a.city_id) : null,
  ]);
  let city = asked || cities[0], loaded = city && await loadCity(v, city.id);
  // Cities the pair has been to or saved places in, even if they were never added by hand.
  const known = loaded?.everywhere || await loadPlaces(v, { cols: 'id, city_id, created_by' });
  const used = new Set([...known.visits, ...known.wants].map(x => x.restaurant_id));
  const cityIds = known.places.filter(p => used.has(p.id) || v.pair.includes(p.created_by)).map(p => p.city_id);
  const extra = (await selectIn('cities', 'id', cityIds.filter(id => !cities.some(c => c.id === id)))).sort((x, y) => x.name.localeCompare(y.name));
  cities.push(...extra);
  if (!city) {
    // A new person starts in the city with the biggest list.
    city = cities[0] || await biggestCity(known.places);
    if (city) loaded = await loadCity(v, city.id);
  }
  const out = { me: { name: me?.name ?? '' }, partner: v.partner ? { name: v.partner.name } : null, city: city ? cityOut(city) : null, cities: (cities.length ? cities : city ? [city] : []).map(cityOut), top: null, been: [], want: [], disagree: [], catalog_count: 0 };
  if (!loaded) return out;

  const { places, book } = loaded, urls = new Urls();
  const cards = places.filter(p => book.visits.has(p.id) || book.wants.has(p.id)).map(p => book.card(p, urls));
  const total = c => { const s = [c.scores.me, c.scores.partner].filter(x => x != null); return s.length ? s.reduce((x, y) => x + y, 0) / s.length : 0; };
  out.been = cards.filter(c => c.visits_count).sort(recent);
  out.top = out.been.filter(total).sort((x, y) => total(y) - total(x) || recent(x, y))[0] ?? null;
  const since = new Map([...book.wants].map(([id, w]) => [id, w.map(x => x.created_at).sort().at(-1)]));
  out.want = cards.filter(c => c.want.me || c.want.partner).sort((x, y) => since.get(y.id).localeCompare(since.get(x.id)) || x.name.localeCompare(y.name));
  out.disagree = v.partner ? disagreements(places, book, urls) : [];
  out.catalog_count = places.filter(p => !p.closed).length;
  await urls.fill();
  return out;
}
async function biggestCity(places) {
  const n = new Map();
  for (const p of places) n.set(p.city_id, (n.get(p.city_id) || 0) + 1);
  const id = [...n].sort((a, b) => b[1] - a[1])[0]?.[0];
  return id ? await getCity(id) : null;
}
// Places and dishes the two scored 3 or more apart, biggest gap first.
function disagreements(places, book, urls) {
  const out = [];
  for (const p of places) {
    if (!book.visits.has(p.id)) continue;
    for (const d of [{ name: null, rating: book.place(p.id) }, ...book.dishes(p.id)]) {
      const scores = scoresOf(d.rating);
      if (scores.me == null || scores.partner == null) continue;
      const gap = Math.abs(scores.me - scores.partner);
      if (gap >= 3) out.push(urls.add({ restaurant_id: p.id, restaurant: p.name, dish: d.name, photo_url: null, scores, gap }, 'photo_url', d.path || book.photoPath(p.id)));
    }
  }
  return out.sort((a, b) => b.gap - a.gap || a.restaurant.localeCompare(b.restaurant) || (a.dish || '').localeCompare(b.dish || ''));
}

// ── Cities ──────────────────────────────────────────────────
export async function cities_list(ctx) {
  const v = await viewer(ctx);
  const [mine, known] = await Promise.all([myCities(v.me), loadPlaces(v, { cols: 'id, city_id, closed' })]);
  const count = new Map();
  for (const p of known.places) if (!p.closed) count.set(p.city_id, (count.get(p.city_id) || 0) + 1);
  const rest = (await selectIn('cities', 'id', [...count.keys()].filter(id => !mine.some(c => c.id === id)))).sort((a, b) => a.name.localeCompare(b.name));
  return [...mine.map(c => [c, true]), ...rest.map(c => [c, false])].map(([c, m]) => ({ ...cityOut(c), mine: m, count: count.get(c.id) || 0 }));
}

const CITY_RE = /^[\p{L}\p{M}\p{N} .,'’()/-]*$/u; // no wildcard characters: the name goes into a pattern match
export async function city_add(ctx, a) {
  const me = needRealUser(ctx);
  const name = str(a.name, { min: 1, max: 60, what: 'city name' }), region = str(a.region ?? '', { max: 40, what: 'state or country' });
  if (!CITY_RE.test(name) || !CITY_RE.test(region)) throw bad('Use letters only for the city and state');
  const mine = await myCities(me);
  if (mine.length >= 50) throw bad('You have 50 cities, the most Tab keeps', 'too_many');
  const find = async () => (ok(await sb().from('cities').select('*').ilike('name', name).ilike('region', region).limit(1)) || [])[0];
  let city = await find();
  if (!city) {
    const res = await sb().from('cities').insert({ name, region }).select().single();
    city = res.error ? await find() : res.data; // someone else may have just added it
    if (!city) ok(res);
  }
  // A first city: the one the person was already looking at (the starting city, never saved) stays on their list.
  let at = mine.length;
  if (!mine.length && a.keep != null) {
    const kept = await getCity(a.keep).catch(() => null);
    if (kept && kept.id !== city.id) { ok(await sb().from('user_cities').upsert({ phone: me, city_id: kept.id, position: 0 }, { onConflict: 'phone,city_id', ignoreDuplicates: true })); at = 1; }
  }
  if (!mine.some(c => c.id === city.id)) ok(await sb().from('user_cities').upsert({ phone: me, city_id: city.id, position: at }, { onConflict: 'phone,city_id', ignoreDuplicates: true }));
  return { id: city.id };
}

export async function cities_set(ctx, a) {
  const me = needRealUser(ctx);
  if (!Array.isArray(a.ids) || a.ids.length > 50) throw bad('Invalid cities');
  const ids = [...new Set(a.ids.map(id => uuid(id, 'city id')))];
  if ((await selectIn('cities', 'id', ids, { cols: 'id' })).length !== ids.length) throw notFound('City not found', 'city_not_found');
  const gone = (await myCities(me)).map(c => c.id).filter(id => !ids.includes(id));
  if (ids.length) ok(await sb().from('user_cities').upsert(ids.map((city_id, position) => ({ phone: me, city_id, position })), { onConflict: 'phone,city_id' }));
  if (gone.length) ok(await sb().from('user_cities').delete().eq('phone', me).in('city_id', gone));
  return { ok: true };
}

// ── Places ──────────────────────────────────────────────────
const STARS = ['three', 'two', 'one', 'green', 'bib', 'recommended'];
const stars = p => p.michelin ? STARS.indexOf(p.michelin) : STARS.length;

export async function places_search(ctx, a) {
  const v = await viewer(ctx);
  const city = await getCity(a.city_id);
  const q = words(str(a.q ?? '', { max: 100, what: 'search' }));
  const cuisine = words(str(a.cuisine ?? '', { max: 60, what: 'cuisine' }));
  const price = Array.isArray(a.price) ? a.price.map(Number) : [];
  if (a.status != null && a.status !== '' && !['been', 'want', 'new'].includes(a.status)) throw bad('Invalid filter');
  const occasion = str(a.occasion ?? '', { max: 40, what: 'occasion' });
  // all = the whole list at once: "Near me" sorts it on the phone, because the position never comes here.
  const offset = Math.floor(num(a.offset, { min: 0, max: 1e6, def: 0, what: 'offset' }));
  const { places, book, locations } = await loadCity(v, city.id);
  const open = places.filter(p => !p.closed || book.visits.has(p.id));
  const name = p => words(p.name), occasionsOf = p => (book.visits.get(p.id) || []).map(x => x.occasion).filter(Boolean);
  const rows = open.filter(p => {
    const text = `${name(p)} ${words(p.cuisine)} ${words(p.neighborhood)} ${(locations.get(p.id) || []).map(l => words(l.name)).join(' ')}`;
    if (q && !q.split(' ').every(w => text.includes(w))) return false;
    if (a.michelin && !p.michelin) return false;
    if (price.length && !price.includes(p.price_level)) return false;
    if (cuisine && words(p.cuisine) !== cuisine) return false;
    if (occasion && !occasionsOf(p).includes(occasion)) return false;
    const been = book.visits.has(p.id), want = book.wants.has(p.id);
    return !a.status || (a.status === 'been' ? been : a.status === 'want' ? want : !been && !want);
  });
  const named = p => q && name(p).startsWith(q) ? 0 : q && name(p).includes(q) ? 1 : 2;
  rows.sort((x, y) => named(x) - named(y) || stars(x) - stars(y) || x.name.localeCompare(y.name) || x.id.localeCompare(y.id));
  const urls = new Urls(), page = (a.all === true ? rows : rows.slice(offset, offset + 30)).map(p => book.card(p, urls));
  await urls.fill();
  return { rows: page, total: rows.length, occasions: [...new Set(open.flatMap(occasionsOf))].sort(), cuisines: [...new Set(open.map(p => p.cuisine).filter(Boolean))].sort((x, y) => x.localeCompare(y)) };
}

export async function place_get(ctx, a) {
  const v = await viewer(ctx);
  const place = await visiblePlace(v, a.id);
  const [visits, wants, loose, city] = await Promise.all([visibleVisits(v, { restaurantId: place.id }), loadWants(v, place.id), loosePhotos(v, place.id), getCity(place.city_id)]);
  const [details, onBill, locations] = await Promise.all([visitDetails(visits), billsImOn(v.me, visits.map(x => x.bill_id)), loadLocations(v, [place], visits)]);
  const book = new Book(v, { ...details, locations, visits, wants, photos: [...details.photos, ...loose] }), urls = new Urls();
  const both = r => ({ me: ratingOut(r.me), partner: ratingOut(r.partner) }), where = locationsOut(v, place, locations.get(place.id)), rated = book.place(place.id);
  const out = Object.assign(book.card(place, urls), {
    address: place.address, phone: place.phone, website: place.website, booking_url: place.booking_url, menu_url: place.menu_url, instagram: place.instagram, city: cityOut(city), source_url: place.source_url, checked_on: place.checked_on,
    rating: both(rated), rated_on: { me: rated.me?.visited_on ?? null, partner: rated.partner?.visited_on ?? null }, // the day of the visit each score is from
    locations: where.map(l => ({ ...l, scores: scoresOf(book.at(place.id, l.id)), visits_count: visits.filter(x => locationKey(x) === l.id).length })),
    dishes: book.dishes(place.id).map(({ path, rating, ...d }) => urls.add({ ...d, photo_url: null, rating: both(rating) }, 'photo_url', path)),
    photos: (book.photos.get(place.id) || []).map(p => photoOut(v, p, urls)),
    visits: visits.map(x => ({
      id: x.id, visited_on: x.visited_on, location: visitLocation(x, where), people: visitPeople(v, x), dishes_count: (book.dishRows.get(x.id) || []).length,
      has_receipt: receiptsOf(x).length > 0, occasion: x.occasion ?? null, bill_id: onBill.has(x.bill_id) ? x.bill_id : null,
    })),
  });
  await urls.fill();
  out.photos = out.photos.filter(p => p.url);
  return out;
}

const phoneOf = s => { if (s && !/^[\d\s()+.x-]+$/i.test(s)) throw bad('That phone number does not look right'); return s || null; };
const link = s => {
  if (!s) return null;
  let u; try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(s) ? s : 'https://' + s); } catch { throw bad('That web address does not look right', 'bad_website'); }
  if (!/^https?:$/.test(u.protocol) || !u.hostname.includes('.')) throw bad('That web address does not look right', 'bad_website');
  return u.href;
};
// Only the links that were sent: a form that does not know about them leaves them as they are.
const LINKS = {
  booking_url: [cleanLink, 'That reservation link does not look right. It should start with https://'],
  menu_url: [cleanLink, 'That menu link does not look right. It should start with https://'],
  instagram: [cleanInstagram, 'That Instagram name does not look right'],
};
function linksIn(a, keys) {
  const out = {};
  for (const k of keys) {
    if (a[k] === undefined) continue;
    const [clean, problem] = LINKS[k], v = a[k] === null || typeof a[k] === 'string' ? clean(a[k]) : undefined;
    if (v === undefined) throw bad(problem, 'bad_link');
    out[k] = v;
  }
  return out;
}
export async function place_save(ctx, a) {
  const v = await viewer(ctx);
  const text = (k, max, what) => str(a[k] ?? '', { max, what });
  const row = {
    city_id: (await getCity(a.city_id)).id, name: str(a.name, { min: 1, max: 120, what: 'name' }), cuisine: text('cuisine', 60, 'cuisine'), neighborhood: text('neighborhood', 80, 'neighborhood'),
    price_level: a.price_level == null || a.price_level === '' ? null : num(a.price_level, { min: 1, max: 4, what: 'price' }),
    address: text('address', 200, 'address') || null, website: link(text('website', 300, 'web address')), phone: phoneOf(text('phone', 40, 'phone')),
    ...linksIn(a, ['booking_url', 'menu_url', 'instagram']),
  };
  if (row.price_level != null && !Number.isInteger(row.price_level)) throw bad('Invalid price');
  if (a.id != null) {
    const place = await visiblePlace(v, a.id);
    if (!v.pair.includes(place.created_by) || place.is_seed) throw forbidden('You can only change places you added', 'not_yours');
    ok(await sb().from('restaurants').update(row).eq('id', place.id));
    return { id: place.id };
  }
  const { places } = await loadPlaces(v, { cityId: row.city_id, cols: 'id, city_id, name, created_by' });
  const twin = places.find(p => p.city_id === row.city_id && nameKey(p.name) === nameKey(row.name));
  // Already in the guide: use that one. The browser asks about new_location, an address the guide does not have yet.
  if (twin) return { id: twin.id, name: twin.name, existing: true, new_location: await newLocation(v, twin.id, row) };
  if (places.filter(p => p.created_by === v.me).length >= 200) throw bad('You have added 200 places, the most Tab keeps', 'too_many');
  return { id: ok(await sb().from('restaurants').insert({ ...row, created_by: v.me }).select('id').single()).id };
}

// A place the pair added goes with everything on it: visits, dishes, ratings, photos, receipts, bookmarks, plans, vetoes
// and further locations (the database removes those rows with the place). A bill linked to a visit there is left alone.
// Someone outside the pair who logged a visit, was at one, or added a photo keeps their records: then the place stays.
export async function place_delete(ctx, a) {
  const v = await viewer(ctx);
  const place = await visiblePlace(v, a.id);
  if (place.is_seed || !v.pair.includes(place.created_by)) throw forbidden('You can only delete places you added', 'not_yours');
  const at = t => pages(() => sb().from(t).select('*').eq('restaurant_id', place.id).order('id'));
  const [visits, photos] = await Promise.all([at('visits'), at('guide_photos')]);
  const people = await selectIn('visit_people', 'visit_id', visits.map(x => x.id), { order: ['visit_id', 'phone'] });
  const theirs = p => !v.pair.includes(p);
  if (visits.some(x => theirs(x.created_by)) || people.some(p => theirs(p.phone))) throw conflict(`Someone else has a visit at ${place.name} in their guide, so it cannot be deleted. You can still delete your own visits there.`, 'place_shared');
  if (photos.some(p => theirs(p.created_by))) throw conflict(`Someone else added photos to ${place.name}, so it cannot be deleted.`, 'place_shared');
  ok(await sb().from('restaurants').delete().eq('id', place.id));
  // Links the pair made that picked this place by hand no longer name it.
  const links = (ok(await sb().from('guide_shares').select('id, options').in('owner_phone', v.pair)) || []).filter(l => Array.isArray(l.options?.ids) && l.options.ids.includes(place.id));
  for (const l of links) ok(await sb().from('guide_shares').update({ options: { ...l.options, ids: l.options.ids.filter(id => id !== place.id) } }).eq('id', l.id));
  await removeFiles([...photos.map(p => p.path), ...visits.flatMap(x => x.receipt_paths || [])]); // last: a row never points at a deleted file
  return { ok: true, visits: visits.length };
}

// ── Locations ───────────────────────────────────────────────
const TOO_MANY_LOCATIONS = 30;
const allLocations = async (v, place) => locationsOut(v, place, (await loadLocations(v, [place], await visibleVisits(v, { restaurantId: place.id }))).get(place.id));
// "12 Main St" and "12 Main St, Orlando, FL 32801" are the same door.
const sameDoor = (a, b) => { const [x, y] = [words(a), words(b)]; return !!x && !!y && (`${x} `.startsWith(`${y} `) || `${y} `.startsWith(`${x} `)); };
async function newLocation(v, id, { neighborhood, address, phone }) {
  if (!neighborhood && !address) return null;
  const known = await allLocations(v, await visiblePlace(v, id));
  if (known.some(l => address && l.address ? sameDoor(address, l.address) : nameKey(l.name) === nameKey(neighborhood || address))) return null;
  // Two branches in one area: the address tells them apart.
  const name = neighborhood && !known.some(l => nameKey(l.name) === nameKey(neighborhood)) ? neighborhood : address;
  return { name: name.slice(0, 80), address, phone };
}

// Anyone may add a location that is missing, also to a place on the shared list; only they and their partner see it.
export async function location_save(ctx, a) {
  const v = await viewer(ctx);
  const text = (k, max, what) => str(a[k] ?? '', { max, what });
  const row = { name: str(a.name, { min: 1, max: 80, what: 'area' }), address: text('address', 200, 'address') || null, phone: phoneOf(text('phone', 40, 'phone')), ...linksIn(a, ['booking_url']) };
  const old = a.id != null ? await myLocation(v, a.id) : null;
  const place = await visiblePlace(v, old ? old.restaurant_id : a.restaurant_id), known = await allLocations(v, place);
  if (known.some(l => l.id !== old?.id && nameKey(l.name) === nameKey(row.name))) throw bad(`${row.name} is already a location of ${place.name}. Give this one another name, such as its street.`, 'location_exists');
  if (old) { ok(await sb().from('restaurant_locations').update(row).eq('id', old.id)); return { id: old.id }; }
  if (known.filter(l => l.mine).length >= TOO_MANY_LOCATIONS) throw bad(`You have added ${TOO_MANY_LOCATIONS} locations here, the most Tab keeps`, 'too_many');
  return { id: ok(await sb().from('restaurant_locations').insert({ ...row, restaurant_id: place.id, created_by: v.me }).select('id').single()).id };
}
async function myLocation(v, id) {
  const l = ok(await sb().from('restaurant_locations').select('*').eq('id', uuid(id, 'location id')).maybeSingle());
  if (!l || l.is_seed || !v.pair.includes(l.created_by)) throw notFound('You can only change locations you added', 'location_not_found');
  return l;
}
// Visits there are kept; they just no longer say where.
export async function location_remove(ctx, a) {
  const l = await myLocation(await viewer(ctx), a.id);
  ok(await sb().from('restaurant_locations').delete().eq('id', l.id));
  return { ok: true };
}

export async function place_want(ctx, a) {
  const v = await viewer(ctx);
  const row = { phone: v.me, restaurant_id: (await visiblePlace(v, a.id)).id };
  if (a.want) ok(await sb().from('wants').upsert(row, { onConflict: 'phone,restaurant_id', ignoreDuplicates: true }));
  else ok(await sb().from('wants').delete().eq('phone', v.me).eq('restaurant_id', row.restaurant_id));
  return { ok: true };
}

const shuffle = list => { for (let i = list.length - 1; i > 0; i--) { const j = crypto.randomInt(i + 1); [list[i], list[j]] = [list[j], list[i]]; } return list; };
// The page asks for tonight_get (ops/tonight.js). This stays for phones that still have the page from before it.
export async function tonight(ctx, a) {
  const v = await viewer(ctx);
  const { places, book } = await loadCity(v, (await getCity(a.city_id)).id), urls = new Urls();
  const picks = suggestions(v, shuffle(places.filter(p => !p.closed && (book.visits.has(p.id) || book.wants.has(p.id)))).map(p => book.card(p, urls)));
  await urls.fill();
  return picks;
}

// ── Visits ──────────────────────────────────────────────────
export async function visit_get(ctx, a) {
  const v = await viewer(ctx);
  const x = await visibleVisit(v, a.id);
  const [{ dishes, ratings, photos }, place, onBill, other] = await Promise.all([
    visitDetails([x]), sb().from('restaurants').select('*').eq('id', x.restaurant_id).single().then(ok), billsImOn(v.me, [x.bill_id]),
    x.other ? sb().from('users').select('name').eq('phone', x.other).maybeSingle().then(ok) : null,
  ]);
  const where = locationsOut(v, place, (await loadLocations(v, [place], [x])).get(place.id));
  const urls = new Urls(), pics = photos.map(p => photoOut(v, p, urls));
  const receipts = receiptsOf(x).map(path => urls.add({ path, url: null, can_remove: mayRemoveReceipt(v, x, path) }, 'url', path));
  await urls.fill();
  const shown = pics.filter(p => p.url);
  return {
    id: x.id, restaurant: { id: place.id, name: place.name }, location: where.length > 1 && where.some(l => l.id === locationKey(x)) ? locationKey(x) : null, location_name: visitLocation(x, where), locations: where, visited_on: x.visited_on, occasion: x.occasion ?? null, people: visitPeople(v, x), partner_name: other?.name ?? null,
    currency: x.currency, subtotal: x.subtotal, tax: x.tax, tip: x.tip, total: x.total, bill_id: onBill.has(x.bill_id) ? x.bill_id : null, receipts,
    rating: visitRating(v, x, ratings, null),
    dishes: dishes.map(d => ({ id: d.id, name: d.name, price: d.price, quantity: d.quantity, photos: shown.filter(p => p.dish_id === d.id), rating: visitRating(v, x, ratings, d.id) })),
    photos: shown.filter(p => !p.dish_id),
    // delete_removes: 'visit', or 'me' when someone outside the pair was there and keeps it.
    can_edit: x.canEdit, can_edit_details: x.canEditDetails, can_edit_people: x.owner && !x.outsiders.length, can_rate_partner: x.linked, can_delete: x.canDelete, delete_removes: x.outsiders.length ? 'me' : 'visit',
  };
}

export async function visit_save(ctx, a) {
  return await saveVisit(await viewer(ctx), a);
}

export async function visit_delete(ctx, a) {
  const v = await viewer(ctx);
  const x = await visibleVisit(v, a.id);
  if (!x.canDelete) throw forbidden(x.outsiders.length ? 'Only the people who were there can do that' : 'Only the person who logged this visit can delete it', 'not_yours');
  if (x.outsiders.length) {
    // Someone else keeps this visit: take off only the caller, and hand it over first if it was theirs.
    if (x.created_by === v.me) ok(await sb().from('visits').update({ created_by: x.outsiders[0] }).eq('id', x.id));
    ok(await sb().from('ratings').delete().eq('visit_id', x.id).eq('phone', v.me));
    const mine = ok(await sb().from('guide_photos').delete().eq('visit_id', x.id).eq('created_by', v.me).select('path')) || [];
    ok(await sb().from('visit_people').delete().eq('visit_id', x.id).eq('phone', v.me));
    await removeFiles(mine.map(p => p.path));
    if ((ok(await sb().from('visit_people').select('phone').eq('visit_id', x.id).limit(1)) || []).length) return { ok: true, removed: 'me' };
    // Both left at the same moment: nobody has it any more.
  }
  const { photos } = await visitDetails([x]);
  ok(await sb().from('visits').delete().eq('id', x.id));
  await removeFiles([...photos.map(p => p.path), ...(x.receipt_paths || [])]);
  return { ok: true, removed: 'visit' };
}

// Same rules as getBillTaxLines / getBillTotals in js/utils.js (a browser script): on a bill with tax already in the prices
// only fees are charged on top. tests/guide.test.mjs compares the two.
const TAX = /(^|[^\p{L}])(tax|taxes|iva|i\.v\.a|vat|gst|hst|pst|qst|igv|itbis|mwst|tva|icms|ieps|impuestos?)(?![\p{L}])/iu;
const FEE = /(^|[^\p{L}])(fees?|deliver(y|ies)|service|servicio|surcharge|gratuity|propina|charges?|cover|cubierto|envio|envío|bags?|corkage|booking|reservation)(?![\p{L}])/iu;
const isFee = t => t.kind ? t.kind === 'fee' : !TAX.test(t.label || '') && FEE.test(t.label || '');
function taxOf(bill) {
  const lines = (Array.isArray(bill.tax_items) ? bill.tax_items : []).filter(t => t?.amount > 0);
  if (!lines.length) return bill.tax_included ? 0 : bill.tax_amount || 0;
  return (bill.tax_included ? lines.filter(isFee) : lines).reduce((s, t) => s + Number(t.amount), 0);
}

const cents = n => Math.round((n + Number.EPSILON) * 100) / 100;
export async function visit_from_bill(ctx, a) {
  const v = await viewer(ctx);
  const bill = await getBill(a.bill_id);
  if (!(await billsImOn(v.me, [bill.id])).has(bill.id)) throw forbidden('You are not on that bill', 'not_on_bill');
  const [items, existing, guess] = await Promise.all([
    pages(() => sb().from('items').select('*').eq('bill_id', bill.id).order('position').order('id')), visitForBill(v, bill.id), guessPlace(v, bill),
  ]);
  const sum = f => items.reduce((s, i) => s + f(i) * (i.quantity || 1), 0);
  const subtotal = cents(sum(i => i.price - (i.discount || 0)) - (bill.discount_amount || 0));
  const tax = cents(taxOf(bill));
  const tip = cents(bill.tip_fixed_amount > 0 ? bill.tip_fixed_amount : sum(i => i.price) * (bill.tip_percentage || 0) / 100);
  // The same line twice is one dish; lines below zero are discounts, not food.
  const dishes = new Map();
  for (const i of items) {
    const price = cents(i.price - (i.discount || 0)), name = i.name.trim().slice(0, 120), k = `${nameKey(name)}|${price}`;
    if (price < 0 || !name) continue;
    if (dishes.has(k)) dishes.get(k).quantity += i.quantity || 1; else dishes.set(k, { name, price, quantity: i.quantity || 1 });
  }
  return {
    existing_visit_id: existing?.id ?? null, restaurant_guess: guess, name: bill.restaurant || bill.name,
    visited_on: new Date(bill.created_at).toLocaleDateString('en-CA', { timeZone: 'America/New_York' }), // the evening it happened, not the UTC day
    currency: bill.currency || 'USD', subtotal, tax, tip, total: cents(subtotal + tax + tip), receipt_paths: cleanPaths(bill.receipt_urls, `${bill.id}/`),
    dishes: [...dishes.values()].slice(0, MAX_DISHES).map(d => ({ ...d, quantity: Math.min(d.quantity, 99) })),
  };
}
// Same name first; otherwise a place named inside the bill's name ("Dinner at Kaya"). The caller's own cities win a tie.
async function guessPlace(v, bill) {
  const [{ places }, cities] = await Promise.all([loadPlaces(v, { cols: 'id, city_id, name' }), myCities(v.me)]);
  const rank = p => { const i = cities.findIndex(c => c.id === p.city_id); return i < 0 ? 99 : i; };
  const bare = s => words(s).replace(/^the /, '');
  const named = places.map(p => ({ p, n: bare(p.name) })).filter(x => x.n).sort((x, y) => y.n.length - x.n.length || rank(x.p) - rank(y.p));
  for (const text of [bill.restaurant, bill.name].filter(Boolean).map(bare)) {
    const hit = named.find(x => x.n === text) || named.find(x => x.n.length >= 4 && ` ${text} `.includes(` ${x.n} `));
    if (hit) return { id: hit.p.id, name: hit.p.name };
  }
  return null;
}

// ── Photos ──────────────────────────────────────────────────
export async function guide_upload(ctx, a) {
  const me = needRealUser(ctx);
  if (a.kind !== 'photo' && a.kind !== 'receipt') throw bad('Invalid kind');
  return await signedUpload(`${photoPrefix(me)}${crypto.randomUUID()}.jpg`);
}

export async function photo_add(ctx, a) {
  const v = await viewer(ctx);
  const place = await visiblePlace(v, a.restaurant_id);
  const paths = ownPaths(v, a.paths);
  if (!paths.length) throw bad('Choose a photo');
  const have = (await loosePhotos(v, place.id)).filter(p => p.created_by === v.me).length;
  if (have + paths.length > MAX_PHOTOS) throw bad(`Too many photos (${MAX_PHOTOS} at most)`, 'too_many');
  ok(await sb().from('guide_photos').upsert(paths.map(path => ({ path, restaurant_id: place.id, created_by: v.me })), { onConflict: 'path', ignoreDuplicates: true }));
  return { ok: true };
}

export async function photo_remove(ctx, a) {
  const me = needRealUser(ctx);
  const [gone] = ok(await sb().from('guide_photos').delete().eq('id', uuid(a.id, 'photo id')).eq('created_by', me).select('path')) || [];
  if (!gone) throw notFound('Photo not found', 'photo_not_found');
  await removeFiles([gone.path]);
  return { ok: true };
}
