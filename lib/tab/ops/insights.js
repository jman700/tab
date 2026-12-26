// ============================================================
// TAB - ops: taste match, spending, places to go back to, and the year in review.
// Read-only. Uses the visits, dishes and scores the caller may see anyway (../guide/data.js); the sums are in ../guide/stats.js.
// Notes are never read into an answer here, private or not.
// ============================================================
import { sb, ok, num, bad, selectIn } from '../core.js';
import { Book, Urls, loosePhotos, scoresOf, viewer, visibleVisits, visitDetails } from '../guide/data.js';
import { missed, spending, tasteMatch, yearInReview } from '../guide/stats.js';

const todayIs = () => new Date().toLocaleDateString('en-CA', { timeZone: 'America/New_York' });

async function load(ctx) {
  const v = await viewer(ctx);
  const [visits, loose, me] = await Promise.all([visibleVisits(v), loosePhotos(v), sb().from('users').select('name').eq('phone', v.me).maybeSingle().then(ok)]);
  const [places, details] = await Promise.all([selectIn('restaurants', 'id', visits.map(x => x.restaurant_id)), visitDetails(visits)]);
  const byId = new Map(places.map(p => [p.id, p]));
  // The scores given on these visits only.
  const bookOf = some => new Book(v, { ...details, visits: some, wants: [], photos: [...details.photos, ...loose] });
  return { v, visits, places, byId, bookOf, urls: new Urls(), who: { me: { name: me?.name ?? '' }, partner: v.partner ? { name: v.partner.name } : null } };
}
// Every restaurant and dish in the book as one item. path stays on the server.
const itemsOf = (places, book) => places.filter(p => book.visits.has(p.id)).flatMap(p => [
  { dish: null, rating: book.place(p.id), path: book.photoPath(p.id) }, ...book.dishes(p.id).map(d => ({ dish: d.name, rating: d.rating, path: d.path || book.photoPath(p.id) })),
].map(({ dish, rating, path }) => ({ restaurant_id: p.id, restaurant: p.name, dish, cuisine: p.cuisine, scores: scoresOf(rating), path })));
const itemOut = (i, urls) => i && urls.add({ restaurant_id: i.restaurant_id, restaurant: i.restaurant, dish: i.dish, cuisine: i.cuisine, scores: i.scores, photo_url: null }, 'photo_url', i.path);
const matchOut = (v, m, urls) => v.partner ? { ...m, agree: itemOut(m.agree, urls), disagree: itemOut(m.disagree, urls) } : null;

// The two extra pieces of the guide home. back = { city id: up to 5 places }.
export async function insights_home(ctx) {
  const { v, visits, places, byId, bookOf, urls, who } = await load(ctx), book = bookOf(visits);
  const m = tasteMatch(itemsOf(places, book)), back = {};
  for (const c of missed(places.map(p => ({ id: p.id, name: p.name, closed: p.closed, scores: scoresOf(book.place(p.id)), last_visited_on: book.visits.get(p.id)[0].visited_on })), todayIs())) {
    const list = back[byId.get(c.id).city_id] ??= [];
    if (list.length < 5) list.push(urls.add({ id: c.id, name: c.name, scores: c.scores, last_visited_on: c.last_visited_on, photo_url: null }, 'photo_url', book.photoPath(c.id)));
  }
  await urls.fill();
  return { ...who, visits: visits.length, match: v.partner ? { percent: m.percent, shared: m.shared, needed: m.needed } : null, back };
}

export async function insights_get(ctx) {
  const { v, visits, places, byId, bookOf, urls, who } = await load(ctx);
  const match = matchOut(v, tasteMatch(itemsOf(places, bookOf(visits))), urls);
  const spend = spending(visits, todayIs()).map(s => ({ ...s, top: s.top.map(t => ({ ...t, name: byId.get(t.restaurant_id).name })) }));
  await urls.fill();
  return { ...who, visits: visits.length, match, spending: spend };
}

export async function review_get(ctx, a) {
  const today = todayIs(), year = num(a.year, { min: 1900, max: 2200, def: Number(today.slice(0, 4)), what: 'year' });
  if (!Number.isInteger(year)) throw bad('Invalid year');
  const { v, visits, places, byId, bookOf, urls, who } = await load(ctx);
  const items = itemsOf(places, bookOf(visits.filter(x => x.visited_on.startsWith(`${year}-`))));
  const r = yearInReview(year, visits, items, id => byId.get(id).cuisine);
  const out = {
    ...who, ...r, years: [...new Set([Number(today.slice(0, 4)), year, ...visits.map(x => Number(x.visited_on.slice(0, 4)))])].sort((x, y) => y - x),
    top_places: r.top_places.map(i => itemOut(i, urls)), top_dishes: r.top_dishes.map(i => itemOut(i, urls)),
    disagreement: v.partner ? itemOut(r.disagreement, urls) : null, match: matchOut(v, r.match, urls),
  };
  await urls.fill();
  return out;
}
