// ============================================================
// TAB - the arithmetic behind Insights and the year in review. Nothing here touches the database.
//
//   Item  = one restaurant or one dish, with the score each of the two gives it:
//           { restaurant_id, restaurant, dish (null = the restaurant), cuisine, scores: { me, partner } }
//   Taste match = 100 minus the average gap between the two scores, with the widest possible gap (1 against 10, so 9 points)
//           counting as 0. Same score every time = 100. It needs MIN_SHARED items both of them rated.
// ============================================================
import { words } from './data.js';

export const MIN_SHARED = 5;
const MIN_CUISINE = 2, WIDEST = 9, LOVED = 8, AWAY_DAYS = 90, MONTHS = 12, SHORTEST = 6, TOP = 5;

const mean = list => list.reduce((a, b) => a + b, 0) / list.length;
const cents = n => Math.round((n + Number.EPSILON) * 100) / 100;
const scoresIn = s => [s.me, s.partner].filter(x => x != null);
export const love = s => { const l = scoresIn(s); return l.length ? mean(l) : 0; };
const isShared = i => i.scores.me != null && i.scores.partner != null;
const gapOf = i => Math.abs(i.scores.me - i.scores.partner);
const byName = (a, b) => a.restaurant.localeCompare(b.restaurant) || (a.dish || '').localeCompare(b.dish || '');
const percentOf = items => Math.round(100 * (1 - mean(items.map(gapOf)) / WIDEST));
const tally = (rows, key) => { const m = new Map(); for (const r of rows) { const k = key(r); if (k) m.set(k, [...(m.get(k) || []), r]); } return m; };

// Biggest gap first. The two must differ to disagree.
export const furthest = items => items.filter(i => isShared(i) && gapOf(i) > 0).sort((a, b) => gapOf(b) - gapOf(a) || byName(a, b))[0] ?? null;
// Smallest gap first, and among equals what they both liked most.
export const closest = items => items.filter(isShared).sort((a, b) => gapOf(a) - gapOf(b) || love(b.scores) - love(a.scores) || byName(a, b))[0] ?? null;

export function tasteMatch(items) {
  const both = items.filter(isShared), enough = both.length >= MIN_SHARED;
  const out = { percent: null, shared: both.length, needed: MIN_SHARED, cuisines: [], agree: null, disagree: null, lean: 0 };
  if (!enough) return out;
  const groups = tally(both, i => words(i.cuisine));
  return {
    ...out, percent: percentOf(both),
    cuisines: [...groups.values()].filter(g => g.length >= MIN_CUISINE).map(g => ({ cuisine: g[0].cuisine, percent: percentOf(g), shared: g.length }))
      .sort((a, b) => b.percent - a.percent || b.shared - a.shared || a.cuisine.localeCompare(b.cuisine)),
    agree: closest(both), disagree: furthest(both),
    // Above zero: the caller scores higher. In points, to one decimal.
    lean: Math.round(mean(both.map(i => i.scores.me - i.scores.partner)) * 10) / 10,
  };
}

// ── Months ('YYYY-MM') ──────────────────────────────────────
const monthOf = ymd => String(ymd).slice(0, 7);
const serial = m => Number(m.slice(0, 4)) * 12 + Number(m.slice(5, 7)) - 1;
const monthAt = n => `${Math.floor(n / 12)}-${String(n % 12 + 1).padStart(2, '0')}`;

// Visits with a total, one group per currency, never added together. Each group covers the 12 months up to now, or up to its
// last visit when that is longer ago. Quiet months at the start are left off, down to 6.
export function spending(visits, today) {
  const paid = visits.filter(x => Number(x.total) > 0).map(x => ({ ...x, total: Number(x.total), currency: x.currency || 'USD' }));
  return [...tally(paid, x => x.currency)].map(([currency, all]) => {
    const now = serial(monthOf(today)), last = Math.max(...all.map(x => serial(monthOf(x.visited_on))));
    const end = last > now - MONTHS ? Math.max(last, now) : last;
    const rows = all.filter(x => serial(monthOf(x.visited_on)) > end - MONTHS);
    const start = Math.min(end - SHORTEST + 1, ...rows.map(x => serial(monthOf(x.visited_on))));
    const months = Array.from({ length: end - start + 1 }, (_, i) => ({ month: monthAt(start + i), total: 0, visits: 0 }));
    for (const x of rows) { const m = months[serial(monthOf(x.visited_on)) - start]; m.total = cents(m.total + x.total); m.visits++; }
    const total = cents(rows.reduce((s, x) => s + x.total, 0));
    const top = [...tally(rows, x => x.restaurant_id)].map(([restaurant_id, g]) => ({ restaurant_id, total: cents(g.reduce((s, x) => s + x.total, 0)), visits: g.length }))
      .sort((a, b) => b.total - a.total || b.visits - a.visits || a.restaurant_id.localeCompare(b.restaurant_id)).slice(0, 5);
    return { currency, current: end >= now, total, visits: rows.length, average: cents(total / rows.length), months, top };
  }).sort((a, b) => b.current - a.current || b.visits - a.visits || a.currency.localeCompare(b.currency));
}

// ── Not been back ───────────────────────────────────────────
// cards = { closed, scores, last_visited_on, ... }. Everyone who rated it gave 8 or more, and the last visit is over 90 days ago.
export function missed(cards, today) {
  const before = new Date(Date.parse(today) - AWAY_DAYS * 86400000).toISOString().slice(0, 10);
  return cards.filter(c => !c.closed && c.last_visited_on && c.last_visited_on < before && scoresIn(c.scores).length && scoresIn(c.scores).every(s => s >= LOVED))
    .sort((a, b) => love(b.scores) - love(a.scores) || scoresIn(b.scores).length - scoresIn(a.scores).length || a.last_visited_on.localeCompare(b.last_visited_on) || a.name.localeCompare(b.name));
}

// ── Year in review ──────────────────────────────────────────
// 'date night', 'date_night' and 'Date' all count. Visits without the field do not.
const isDate = x => [x.occasion].flat().some(o => /^date( night)?$/.test(words(o)));

// The favorite of two people is a place they both scored: the best loved one that both gave 8 or so (16 between them) goes
// first, wherever it stands by average. items = most loved first. The page does the same (sharedFirst in js/insights.js).
export function sharedFirst(items) {
  const i = items.findIndex(x => isShared(x) && x.scores.me + x.scores.partner >= LOVED * 2);
  return i > 0 ? [items[i], ...items.slice(0, i), ...items.slice(i + 1)] : items;
}

// visits = all of them (to know what was new that year); items = scores given that year; cuisineOf = restaurant id -> cuisine.
export function yearInReview(year, visits, items, cuisineOf) {
  const mine = visits.filter(x => x.visited_on.startsWith(`${year}-`));
  const firstTime = new Map();
  for (const x of visits) if (!(firstTime.get(x.restaurant_id) <= x.visited_on)) firstTime.set(x.restaurant_id, x.visited_on);
  const places = [...new Set(mine.map(x => x.restaurant_id))];
  const rated = items.filter(i => scoresIn(i.scores).length)
    .sort((a, b) => love(b.scores) - love(a.scores) || scoresIn(b.scores).length - scoresIn(a.scores).length || byName(a, b));
  const months = Array.from({ length: 12 }, (_, i) => mine.filter(x => Number(x.visited_on.slice(5, 7)) === i + 1).length);
  const most = Math.max(...months);
  const liked = k => { const l = rated.filter(i => !i.dish && words(i.cuisine) === k).map(i => love(i.scores)); return l.length ? mean(l) : 0; };
  const cuisine = [...tally(mine, x => words(cuisineOf(x.restaurant_id)))].map(([k, g]) => ({ name: cuisineOf(g[0].restaurant_id), visits: g.length, liked: liked(k) }))
    .sort((a, b) => b.visits - a.visits || b.liked - a.liked || a.name.localeCompare(b.name))[0];
  const sums = tally(mine.filter(x => Number(x.total) > 0), x => x.currency || 'USD');
  return {
    year, visits: mine.length, places: places.length, new_places: places.filter(id => firstTime.get(id).startsWith(`${year}-`)).length,
    date_nights: mine.filter(isDate).length,
    spent: [...sums].map(([currency, g]) => ({ currency, total: cents(g.reduce((s, x) => s + Number(x.total), 0)), visits: g.length })).sort((a, b) => b.visits - a.visits || a.currency.localeCompare(b.currency)),
    top_places: sharedFirst(rated.filter(i => !i.dish)).slice(0, TOP), top_dishes: rated.filter(i => i.dish).slice(0, TOP),
    disagreement: furthest(items), cuisine: cuisine ? { name: cuisine.name, visits: cuisine.visits } : null,
    months, busiest: most ? { month: months.indexOf(most) + 1, visits: most } : null, match: tasteMatch(items),
  };
}
