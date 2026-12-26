// ============================================================
// TAB - restaurant guide: who may see what, and how rows become what the browser gets.
//
//   - "The pair" = the caller and their accepted partner (right now).
//   - A visit is visible when someone who was there is in the pair. What each of them may change: see rightsOn().
//   - A place is visible when it is on the shared list, added by the pair, or the pair visited or wants it.
//   - A further location of a place is visible when it is on the shared list, added by the pair, one the pair visited,
//     or added by whoever added the place itself.
//   - Phone numbers never leave this folder: people are 'me' and 'partner'.
// ============================================================
import { sb, ok, notFound, uuid, opaqueId, pages, selectIn } from '../core.js';
import { needRealUser } from '../ctx.js';
import { getPartner } from '../partners.js';
import { BUCKET, sign } from '../storage.js';

// What two names are compared by. A name without letters or digits (an emoji) only equals itself.
export const nameKey = s => words(s) || String(s ?? '').trim();
export const groupBy = (rows, key) => rows.reduce((m, r) => { const k = r[key]; if (m.has(k)) m.get(k).push(r); else m.set(k, [r]); return m; }, new Map());

// "Café O'Brien & Co." -> "cafe obrien and co", for matching and search.
export const words = s => String(s ?? '').normalize('NFKD').replace(/[\p{M}'’`]/gu, '').replace(/&/g, ' and ').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

// ── The caller ──────────────────────────────────────────────
export async function viewer(ctx) {
  const me = needRealUser(ctx);
  const partner = await getPartner(me);
  return { me, partner, pair: partner ? [me, partner.phone] : [me], prefix: photoPrefix(me) };
}
export const photoPrefix = phone => `guide/${opaqueId('u', phone)}/`;

// ── Visits ──────────────────────────────────────────────────
// Adds what the caller needs to read a visit: who was there, and who "partner" means on it.
// That is the current partner; on an older visit with a former partner, it is that person.
function withPeople(v, visit, people) {
  const there = people.map(p => p.phone);
  const linked = v.partner?.phone;
  const others = there.filter(p => p !== v.me && p !== linked);
  const other = linked && (there.includes(linked) || visit.created_by === linked || !others.length) ? linked : others[0] ?? null;
  return { ...visit, there, other, linked: !!other && other === linked, seesOther: !!other && (other === linked || there.includes(v.me)), ...rightsOn(v, visit, there) };
}
// outsiders = people who were there and are not in the pair (a former partner). With one of them on the visit:
// whoever logged it keeps the details, the other attendee only their own ratings, photos and receipts, a new partner just looks,
// and deleting means taking yourself off. Without outsiders the pair may edit everything.
// A visit belongs to who logged it, or to who was there when the logger was not.
function rightsOn(v, visit, there) {
  const outsiders = there.filter(p => !v.pair.includes(p)), attends = there.includes(v.me), creatorThere = there.includes(visit.created_by);
  const owner = visit.created_by === v.me || (!creatorThere && attends), details = !outsiders.length || (visit.created_by === v.me && attends);
  return { outsiders, attends, owner, canEdit: details || attends, canEditDetails: details, canDelete: outsiders.length ? attends : owner };
}
const canSee = (v, x) => x.there.some(p => v.pair.includes(p)) || (!x.there.length && v.pair.includes(x.created_by)); // nobody left: the account was deleted

export async function visibleVisits(v, { restaurantId, billId } = {}) {
  const narrow = q => { if (restaurantId) q = q.eq('restaurant_id', restaurantId); if (billId) q = q.eq('bill_id', billId); return q; };
  const [went, created] = await Promise.all([
    pages(() => sb().from('visit_people').select('visit_id').in('phone', v.pair).order('visit_id').order('phone')),
    pages(() => narrow(sb().from('visits').select('*').in('created_by', v.pair)).order('id')),
  ]);
  const have = new Set(created.map(x => x.id));
  const rest = (await selectIn('visits', 'id', went.map(r => r.visit_id).filter(id => !have.has(id))))
    .filter(x => (!restaurantId || x.restaurant_id === restaurantId) && (!billId || x.bill_id === billId));
  const visits = [...created, ...rest];
  const people = groupBy(await selectIn('visit_people', 'visit_id', visits.map(x => x.id), { order: ['visit_id', 'phone'] }), 'visit_id');
  return visits.map(x => withPeople(v, x, people.get(x.id) || [])).filter(x => canSee(v, x)).sort((a, b) => b.visited_on.localeCompare(a.visited_on) || b.created_at.localeCompare(a.created_at));
}

export async function visibleVisit(v, id) {
  const visit = ok(await sb().from('visits').select('*').eq('id', uuid(id, 'visit id')).maybeSingle());
  const people = visit ? ok(await sb().from('visit_people').select('*').eq('visit_id', visit.id).order('phone')) : [];
  const x = visit && withPeople(v, visit, people);
  if (!x || !canSee(v, x)) throw notFound('Visit not found', 'visit_not_found');
  return x;
}

// Dishes, ratings and photos of these visits.
export async function visitDetails(visits) {
  const ids = visits.map(x => x.id);
  const [dishes, ratings, photos] = await Promise.all(['dishes', 'ratings', 'guide_photos'].map(t => selectIn(t, 'visit_id', ids)));
  dishes.sort((a, b) => a.position - b.position);
  return { dishes, ratings, photos: photos.sort(newest) };
}
const newest = (a, b) => b.created_at.localeCompare(a.created_at) || b.id.localeCompare(a.id);

export const visitPeople = (v, x) => [...(x.there.includes(v.me) ? ['me'] : []), ...(x.other && x.there.includes(x.other) ? ['partner'] : [])];
// Only guide files ever leave: a bill's path contains the bill's id, which opens the bill.
export const receiptsOf = x => (x.receipt_paths || []).filter(p => p.startsWith('guide/'));
// A receipt an outsider uploaded is theirs; someone without the details may only touch their own.
export const mayRemoveReceipt = (v, x, p) => x.canEditDetails ? !x.outsiders.some(o => p.startsWith(photoPrefix(o))) : x.canEdit && p.startsWith(v.prefix);

// { me, partner } for one visit and one dish (dishId null = the restaurant).
export function visitRating(v, x, ratings, dishId) {
  const find = phone => ratings.find(r => r.visit_id === x.id && r.dish_id === dishId && r.phone === phone);
  return { me: ratingOut(find(v.me)), partner: x.seesOther ? ratingOut(find(x.other), !x.linked) : null };
}
export const ratingOut = (r, hidePrivate = false) => r ? {
  score: r.score, note: r.note_private && hidePrivate ? null : r.note, note_private: r.note_private, again: r.again, entered_by_other: r.entered_by !== r.phone,
} : null;

// ── Places ──────────────────────────────────────────────────
export async function visiblePlace(v, id) {
  const place = ok(await sb().from('restaurants').select('*').eq('id', uuid(id, 'restaurant id')).maybeSingle());
  if (place && (place.is_seed || v.pair.includes(place.created_by))) return place;
  if (place) {
    const want = ok(await sb().from('wants').select('phone').eq('restaurant_id', place.id).in('phone', v.pair)) || [];
    if (want.length || (await visibleVisits(v, { restaurantId: place.id })).length) return place;
  }
  throw notFound('Place not found', 'place_not_found');
}

// ── Locations ───────────────────────────────────────────────
// The first location is on the restaurant row itself and is called FIRST; the others are rows in restaurant_locations.
export const FIRST = 'first';
export const firstName = p => p.neighborhood || p.address || 'First location';
// Map: restaurant id -> its further locations this person may see, by name. visits = the visits they can see.
export async function loadLocations(v, places, visits) {
  const used = new Set(visits.map(x => x.location_id).filter(Boolean)), byId = new Map(places.map(p => [p.id, p]));
  const rows = (await selectIn('restaurant_locations', 'restaurant_id', [...byId.keys()])).filter(l => {
    const p = byId.get(l.restaurant_id);
    return used.has(l.id) || (!l.closed && (l.is_seed || v.pair.includes(l.created_by) || (!p.is_seed && !!l.created_by && l.created_by === p.created_by)));
  });
  return groupBy(rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id)), 'restaurant_id');
}
const pointOf = r => ({ lat: r.lat ?? null, lng: r.lng ?? null }); // empty = no pin and no distance
export const locationKey = x => x.location_id || (x.at_first ? FIRST : null);
// Every location of one place, the first one first.
export const locationsOut = (v, p, more = []) => [
  { id: FIRST, name: firstName(p), address: p.address, phone: p.phone, booking_url: p.booking_url, mine: false, closed: false, ...pointOf(p) },
  ...more.map(l => ({ id: l.id, name: l.name, address: l.address, phone: l.phone, booking_url: l.booking_url, mine: v.pair.includes(l.created_by) && !l.is_seed, closed: l.closed, ...pointOf(l) })),
];
// Where a visit was, in words. Says nothing when the place has only one location.
export const visitLocation = (x, list) => list.length > 1 ? list.find(l => l.id === locationKey(x))?.name ?? null : null;

// Every visible place (all cities, or the shared list of one city only) with the pair's visits and wants.
export async function loadPlaces(v, { cityId, cols = '*' } = {}) {
  const seed = () => { const q = sb().from('restaurants').select(cols).eq('is_seed', true); return (cityId ? q.eq('city_id', cityId) : q).order('id'); };
  const [visits, wants, shared, added] = await Promise.all([
    visibleVisits(v), loadWants(v), pages(seed),
    pages(() => sb().from('restaurants').select(cols).in('created_by', v.pair).order('id')),
  ]);
  const places = new Map([...shared, ...added].map(p => [p.id, p]));
  const more = [...visits, ...wants].map(x => x.restaurant_id).filter(id => !places.has(id));
  for (const p of await selectIn('restaurants', 'id', more, { cols })) places.set(p.id, p);
  return { places: [...places.values()], visits, wants };
}
export const loadWants = (v, restaurantId) => pages(() => {
  const q = sb().from('wants').select('*').in('phone', v.pair);
  return (restaurantId ? q.eq('restaurant_id', restaurantId) : q).order('restaurant_id').order('phone');
});
// Photos added to a place without a visit.
export const loosePhotos = (v, restaurantId) => pages(() => {
  const q = sb().from('guide_photos').select('*').is('visit_id', null).in('created_by', v.pair);
  return (restaurantId ? q.eq('restaurant_id', restaurantId) : q).order('id');
});

// The most recent rated visit wins; a note without a score only counts when there is no score at all.
const latest = list => list.reduce((best, r) => {
  if (!best) return r;
  if ((r.score == null) !== (best.score == null)) return r.score == null ? best : r;
  return (r.visited_on.localeCompare(best.visited_on) || r.updated_at.localeCompare(best.updated_at)) > 0 ? r : best;
}, null);

// Everything the pair knows about each place. Scores here belong to the caller and the CURRENT partner only.
export class Book {
  constructor(v, { visits, wants, dishes, ratings, photos, locations = new Map() }) {
    this.v = v;
    this.locations = locations;
    this.visits = groupBy(visits, 'restaurant_id');
    this.wants = groupBy(wants, 'restaurant_id');
    this.photos = groupBy([...photos].sort(newest), 'restaurant_id');
    this.dishRows = groupBy(dishes, 'visit_id');
    const day = new Map(visits.map(x => [x.id, x.visited_on]));
    this.ratings = groupBy(ratings.map(r => ({ ...r, visited_on: day.get(r.visit_id) })), 'visit_id');
  }
  rated(id, test, where = () => true) {
    const rows = (this.visits.get(id) || []).filter(where).flatMap(x => this.ratings.get(x.id) || []).filter(test);
    const of = phone => phone ? latest(rows.filter(r => r.phone === phone)) : null;
    return { me: of(this.v.me), partner: of(this.v.partner?.phone) };
  }
  place(id) { return this.rated(id, r => r.dish_id === null); }
  at(id, location) { return this.rated(id, r => r.dish_id === null, x => locationKey(x) === location); }
  // The same dish on several visits is one entry, newest first.
  dishes(id) {
    const byName = new Map();
    for (const x of this.visits.get(id) || []) for (const d of this.dishRows.get(x.id) || []) {
      const k = nameKey(d.name), e = byName.get(k);
      if (e) { e.ids.add(d.id); e.price ??= d.price; } else byName.set(k, { name: d.name, price: d.price, currency: x.currency, visit_id: x.id, ids: new Set([d.id]) });
    }
    const photos = this.photos.get(id) || [];
    return [...byName.values()].map(({ ids, ...d }) => ({ ...d, path: photos.find(p => ids.has(p.dish_id))?.path, rating: this.rated(id, r => ids.has(r.dish_id)) }));
  }
  photoPath(id) { const p = this.photos.get(id) || []; return (p.find(x => !x.dish_id) || p[0])?.path; }
  // Every location with coordinates, for distances and the map. been = the pair was at this one; a visit that does not say where counts for the first.
  spots(p) {
    const more = this.locations.get(p.id) || [], went = new Set((this.visits.get(p.id) || []).map(x => locationKey(x) || FIRST));
    return [{ ...p, id: FIRST, name: firstName(p), closed: false }, ...more].filter(l => l.lat != null && l.lng != null)
      .map(l => ({ name: more.length ? l.name : null, ...pointOf(l), been: went.has(l.id), closed: l.closed }));
  }
  card(p, urls) {
    const visits = this.visits.get(p.id) || [], want = (this.wants.get(p.id) || []).map(w => w.phone);
    const out = {
      id: p.id, name: p.name, cuisine: p.cuisine, neighborhood: p.neighborhood, more_locations: (this.locations.get(p.id) || []).filter(l => !l.closed).length, price_level: p.price_level, michelin: p.michelin, blurb: p.blurb,
      photo_url: null, scores: scoresOf(this.place(p.id)), visits_count: visits.length, last_visited_on: visits[0]?.visited_on ?? null,
      want: { me: want.includes(this.v.me), partner: !!this.v.partner && want.includes(this.v.partner.phone) }, mine: this.v.pair.includes(p.created_by), ...pointOf(p), spots: this.spots(p),
    };
    urls.add(out, 'photo_url', this.photoPath(p.id));
    return out;
  }
}
export const scoresOf = r => ({ me: r.me?.score ?? null, partner: r.partner?.score ?? null });

export async function loadCity(v, cityId) {
  const all = await loadPlaces(v, { cityId });
  const places = all.places.filter(p => p.city_id === cityId), ids = new Set(places.map(p => p.id));
  const visits = all.visits.filter(x => ids.has(x.restaurant_id));
  const [details, loose, locations] = await Promise.all([visitDetails(visits), loosePhotos(v), loadLocations(v, places, visits)]);
  return { everywhere: all, places, locations, book: new Book(v, { ...details, locations, visits, wants: all.wants, photos: [...details.photos, ...loose] }) };
}

// ── Files ───────────────────────────────────────────────────
// Collects every path a response needs, then signs them in one request.
export class Urls {
  jobs = [];
  add(target, key, path) { if (path) this.jobs.push([target, key, path]); return target; }
  async fill() {
    const paths = [...new Set(this.jobs.map(j => j[2]))], urls = await sign(paths);
    const byPath = new Map(paths.map((p, i) => [p, urls[i]]));
    for (const [target, key, path] of this.jobs) target[key] = byPath.get(path) ?? null;
  }
}
export const photoOut = (v, p, urls) => urls.add({ id: p.id, url: null, mine: p.created_by === v.me, dish_id: p.dish_id }, 'url', p.path);

// Only the guide's own files: a bill's receipts belong to the bill.
export async function removeFiles(paths) {
  const list = paths.filter(p => p.startsWith('guide/'));
  if (!list.length) return;
  const { error } = await sb().storage.from(BUCKET).remove(list);
  if (error) console.error('[tab] storage cleanup failed', error.message);
}

export async function billsImOn(me, ids) {
  const list = [...new Set(ids.filter(Boolean))];
  const [guest, owned] = await Promise.all([
    list.length ? pages(() => sb().from('guests').select('bill_id').eq('phone', me).order('bill_id')) : [],
    selectIn('bills', 'id', list, { cols: 'id, created_by_phone' }),
  ]);
  const mine = new Set([...guest.map(g => g.bill_id), ...owned.filter(b => b.created_by_phone === me).map(b => b.id)]);
  return new Set(list.filter(id => mine.has(id)));
}
