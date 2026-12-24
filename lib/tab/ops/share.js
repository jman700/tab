// ============================================================
// TAB - lists people send to friends: /r/<token> links, and the data behind the picture and the PDF.
// A link is live: it is rebuilt on every view from what the owner (and their partner, while linked) has now.
// Everything a stranger can see is built field by field in buildList(). Never add a phone, a bill, a receipt,
// a total, a visit date or a private note there.
// ============================================================
import crypto from 'node:crypto';
import { sb, ok, bad, notFound, str, uuid, isUuid } from '../core.js';
import { needRealUser } from '../ctx.js';
import { getPartner } from '../partners.js';
import { sign } from '../storage.js';

const MAX_LINKS = 50;
const TOKEN_RE = /^[A-Za-z0-9_-]{22}$/;

function cleanOptions(o) {
  if (!o || typeof o !== 'object' || Array.isArray(o)) throw bad('Choose what to share');
  const oneOf = (v, list) => { if (!list.includes(v)) throw bad('Choose what to share'); return v; };
  const out = {
    include: oneOf(o.include, ['been', 'want', 'both']), whose: oneOf(o.whose, ['both', 'me']),
    dishes: o.dishes === true, photos: o.photos === true, prices: o.prices === true, notes: o.notes === true,
  };
  if (o.ids != null) {
    if (!Array.isArray(o.ids) || !o.ids.length || o.ids.length > 500) throw bad('Pick at least one place');
    out.ids = [...new Set(o.ids.map(i => uuid(i, 'place')))];
  }
  return out;
}

// ── Reading ─────────────────────────────────────────────────
// `in` lists travel in the URL and answers stop at 1000 rows, so ask in small pieces.
async function rowsIn(table, cols, col, ids, tune = q => q) {
  const list = [...new Set(ids)], out = [];
  for (let i = 0; i < list.length; i += 100) {
    for (let from = 0; ; from += 1000) {
      const rows = ok(await tune(sb().from(table).select(cols).in(col, list.slice(i, i + 100))).range(from, from + 999)) || [];
      out.push(...rows);
      if (rows.length < 1000) break;
    }
  }
  return out;
}
const groupBy = (rows, key) => { const m = new Map(); for (const r of rows) { const k = key(r); if (!m.has(k)) m.set(k, []); m.get(k).push(r); } return m; };
const dishKey = name => name.trim().toLowerCase();

async function buildList(ownerPhone, cityId, title, opt) {
  const db = sb();
  const [owner, partner, city] = await Promise.all([
    db.from('users').select('phone, name').eq('phone', ownerPhone).maybeSingle().then(ok),
    getPartner(ownerPhone),
    db.from('cities').select('id, name').eq('id', cityId).maybeSingle().then(ok),
  ]);
  if (!owner || !city) throw notFound('City not found', 'city_not_found');
  const people = opt.whose === 'both' && partner ? [owner, partner] : [owner];
  const phones = people.map(p => p.phone);

  const [went, made, wants] = await Promise.all([
    rowsIn('visit_people', 'visit_id', 'phone', phones, q => q.order('visit_id')),
    rowsIn('visits', 'id', 'created_by', phones, q => q.order('id')),
    rowsIn('wants', 'restaurant_id', 'phone', phones, q => q.order('restaurant_id')),
  ]);
  const visits = (await rowsIn('visits', 'id, restaurant_id, visited_on, created_at, currency', 'id', [...went.map(v => v.visit_id), ...made.map(v => v.id)], q => q.order('id')))
    .sort((a, b) => b.visited_on.localeCompare(a.visited_on) || b.created_at.localeCompare(a.created_at)); // newest first
  const been = new Set(visits.map(v => v.restaurant_id)), want = new Set(wants.map(w => w.restaurant_id));
  let ids = [...new Set([...(opt.include === 'want' ? [] : been), ...(opt.include === 'been' ? [] : want)])];
  if (opt.ids) ids = ids.filter(id => opt.ids.includes(id));
  const places = (await rowsIn('restaurants', 'id, city_id, name, cuisine, neighborhood, price_level, michelin', 'id', ids)).filter(r => r.city_id === city.id);

  const shown = new Set(places.map(p => p.id));
  const mine = visits.filter(v => shown.has(v.restaurant_id)), rank = new Map(mine.map((v, i) => [v.id, i]));
  const vids = mine.map(v => v.id), byVisit = q => q.in('phone', phones).order('id');
  const [ratings, dishes, photos] = await Promise.all([
    rowsIn('ratings', 'visit_id, dish_id, phone, score, note, note_private', 'visit_id', vids, byVisit),
    opt.dishes ? rowsIn('dishes', 'id, visit_id, name, price, position', 'visit_id', vids, q => q.order('id')) : [],
    opt.photos ? rowsIn('guide_photos', 'restaurant_id, dish_id, path, created_at', 'restaurant_id', ids, q => q.in('created_by', phones).order('created_at', { ascending: false }).order('id')) : [],
  ]);

  // Each person's word on something is their most recent rated visit.
  ratings.sort((a, b) => rank.get(a.visit_id) - rank.get(b.visit_id));
  const latest = rows => people.map(p => rows.find(r => r.phone === p.phone && r.score != null) || rows.find(r => r.phone === p.phone && r.note) || null);
  const scores = said => ({ a: said[0]?.score ?? null, b: said[1]?.score ?? null });
  const notes = said => opt.notes ? said.flatMap((r, i) => r?.note && !r.note_private ? [{ by: people[i].name, text: r.note }] : []) : [];
  const avg = s => { const n = [s.a, s.b].filter(x => x != null); return n.length ? n.reduce((x, y) => x + y, 0) / n.length : 0; };

  const visitOf = new Map(mine.map(v => [v.id, v]));
  const overall = groupBy(ratings.filter(r => !r.dish_id), r => visitOf.get(r.visit_id).restaurant_id);
  const ofDish = groupBy(ratings.filter(r => r.dish_id), r => r.dish_id);
  const dishesAt = groupBy(dishes, d => visitOf.get(d.visit_id).restaurant_id);
  const photosAt = groupBy(photos, p => p.restaurant_id);

  const list = places.map(r => {
    const said = latest(overall.get(r.id) || []);
    const same = [...groupBy(dishesAt.get(r.id) || [], d => dishKey(d.name)).values()].map(rows => {
      rows.sort((a, b) => rank.get(a.visit_id) - rank.get(b.visit_id) || a.position - b.position);
      const about = latest(rows.flatMap(d => ofDish.get(d.id) || [])), priced = rows.find(d => d.price != null);
      return { name: rows[0].name, price: opt.prices ? priced?.price ?? null : null, currency: opt.prices && priced ? visitOf.get(priced.visit_id).currency : null, scores: scores(about), notes: notes(about) };
    }).filter(d => avg(d.scores) || d.notes.length).sort((a, b) => avg(b.scores) - avg(a.scores) || a.name.localeCompare(b.name));
    return {
      id: r.id, name: r.name, cuisine: r.cuisine, neighborhood: r.neighborhood, price_level: opt.prices ? r.price_level : null, michelin: r.michelin,
      status: been.has(r.id) ? 'been' : 'want', photo_url: null, scores: scores(said), notes: notes(said), dishes: same,
    };
  }).sort((a, b) => (a.status === 'want') - (b.status === 'want') || avg(b.scores) - avg(a.scores) || a.name.localeCompare(b.name));

  // One photo per place (the place itself before a dish), plus a different one for the top of the page when there is one.
  let cover = null;
  if (opt.photos) {
    const pick = list.map(p => { const all = photosAt.get(p.id) || []; return all.find(x => !x.dish_id) || all[0] || null; });
    const spare = list.flatMap(p => photosAt.get(p.id) || []).find(x => !pick.includes(x)) || null;
    const urls = await sign([...pick, spare].map(x => x?.path || ''));
    const signed = new Map(); let i = 0;
    for (const x of [...pick, spare]) if (x) signed.set(x, urls[i++]);
    list.forEach((p, n) => { p.photo_url = signed.get(pick[n]) || null; });
    cover = signed.get(spare) || null;
  }
  return { title, by: people.map(p => p.name), city: city.name, cover_url: cover, places: list };
}

// ── The owner's side ────────────────────────────────────────
// Same data as the finished link, before there is one: feeds the preview, the picture and the PDF.
export async function share_preview(ctx, a) {
  const me = needRealUser(ctx);
  const partner = await getPartner(me);
  return { ...(await buildList(me, uuid(a.city_id, 'city'), str(a.title, { max: 80, min: 1, what: 'title' }), cleanOptions(a.options))), partner: partner?.name ?? null };
}

export async function share_create(ctx, a) {
  const me = needRealUser(ctx);
  const title = str(a.title, { max: 80, min: 1, what: 'title' }), options = cleanOptions(a.options), city_id = uuid(a.city_id, 'city');
  if (!ok(await sb().from('cities').select('id').eq('id', city_id).maybeSingle())) throw notFound('City not found', 'city_not_found');
  const live = ok(await sb().from('guide_shares').select('id').eq('owner_phone', me).is('revoked_at', null)) || [];
  if (live.length >= MAX_LINKS) throw bad(`You have ${MAX_LINKS} links on. Turn one off to make another.`, 'too_many_links');
  const token = crypto.randomBytes(16).toString('base64url');
  return ok(await sb().from('guide_shares').insert({ token, owner_phone: me, city_id, title, options }).select('id, token').single());
}

export async function share_mine(ctx) {
  const me = needRealUser(ctx);
  return ok(await sb().from('guide_shares').select('id, token, title, created_at').eq('owner_phone', me).is('revoked_at', null).order('created_at', { ascending: false })) || [];
}

export async function share_revoke(ctx, a) {
  const me = needRealUser(ctx);
  const rows = ok(await sb().from('guide_shares').update({ revoked_at: new Date().toISOString() }).eq('id', uuid(a.id)).eq('owner_phone', me).is('revoked_at', null).select('id')) || [];
  if (!rows.length) throw notFound('That link is already off');
  return { ok: true };
}

// ── The friend's side ───────────────────────────────────────
async function byToken(token) {
  const row = typeof token === 'string' && TOKEN_RE.test(token)
    ? ok(await sb().from('guide_shares').select('owner_phone, city_id, title, options').eq('token', token).is('revoked_at', null).maybeSingle()) : null;
  if (!row || !row.city_id) throw notFound('This list is not available');
  return { row, view: await buildList(row.owner_phone, row.city_id, row.title, row.options) };
}

export async function share_view(ctx, a) {
  return (await byToken(a.token)).view;
}

export async function share_save(ctx, a) {
  const me = needRealUser(ctx);
  const { row, view } = await byToken(a.token);
  let ids = view.places.map(p => p.id);
  if (a.restaurant_id != null) ids = ids.filter(id => isUuid(a.restaurant_id) && id === a.restaurant_id.toLowerCase());
  if (!ids.length) throw notFound('That place is not in this list');
  const added = ok(await sb().from('wants').upsert(ids.map(restaurant_id => ({ phone: me, restaurant_id })), { onConflict: 'phone,restaurant_id', ignoreDuplicates: true }).select('restaurant_id')) || [];
  // So the saved places have a city to show up under.
  const cities = ok(await sb().from('user_cities').select('city_id').eq('phone', me)) || [];
  if (!cities.some(c => c.city_id === row.city_id)) ok(await sb().from('user_cities').upsert({ phone: me, city_id: row.city_id, position: cities.length }, { onConflict: 'phone,city_id', ignoreDuplicates: true }));
  return { added: added.length };
}
