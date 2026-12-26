// ============================================================
// TAB - lists people send to friends: /r/<token> links, and the data behind the picture and the PDF.
// A link is live: it is rebuilt on every view from what the owner (and their partner, while linked) has now.
// Everything a stranger can see is built field by field in buildList(). Never add a phone, a bill, a receipt,
// a total, a visit date or a private note there.
// ============================================================
import crypto from 'node:crypto';
import { sb, ok, selectIn, bad, notFound, str, uuid, isUuid } from '../core.js';
import { needRealUser } from '../ctx.js';
import { getPartner } from '../partners.js';
import { Book, FIRST, Urls, loadLocations, locationKey, loadWants, loosePhotos, visibleVisits, visitDetails } from '../guide/data.js';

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

// The same choices, whatever order they were made or stored in.
const sameKey = o => JSON.stringify([o.include, o.whose, o.partner ?? null, o.dishes, o.photos, o.prices, o.notes, o.ids ? [...o.ids].sort() : null]);

// The restaurants a link is about, before the city is looked at. been and want are sets of ids.
function chosenIds(opt, been, want) {
  const ids = [...new Set([...(opt.include === 'want' ? [] : been), ...(opt.include === 'been' ? [] : want)])];
  return opt.ids ? ids.filter(id => opt.ids.includes(id)) : ids;
}

// The area a friend should go to: the one location that was visited, else the first one; "and 2 more" for the rest.
function areas(r, more = [], visits) {
  const open = [{ id: FIRST, name: r.neighborhood }, ...more.filter(l => !l.closed)], went = new Set(visits.filter(x => x.restaurant_id === r.id).map(locationKey));
  const main = (went.size === 1 && open.find(l => went.has(l.id))) || open[0];
  return open.length > 1 ? [main.name, `${open.length - 1} more`].filter(Boolean).join(' and ') : main.name;
}

// ── Reading ─────────────────────────────────────────────────
// What the owner sees in one city (rules in ../guide/data.js), cut down to the choices saved with the link.
async function buildList(ownerPhone, cityId, title, opt) {
  const db = sb();
  const [owner, linked, city] = await Promise.all([
    db.from('users').select('phone, name').eq('phone', ownerPhone).maybeSingle().then(ok),
    getPartner(ownerPhone),
    db.from('cities').select('id, name').eq('id', cityId).maybeSingle().then(ok),
  ]);
  if (!owner || !city) throw notFound('City not found', 'city_not_found');
  // Only the partner the link was made with: someone linked later never agreed to be in it.
  const partner = opt.whose === 'both' && linked && linked.phone === opt.partner ? linked : null;
  const v = { me: owner.phone, partner, pair: partner ? [owner.phone, partner.phone] : [owner.phone] };
  const names = [owner.name, ...(partner ? [partner.name] : [])];

  const [visits, wants] = await Promise.all([visibleVisits(v), loadWants(v)]);
  const been = new Set(visits.map(x => x.restaurant_id)), want = new Set(wants.map(w => w.restaurant_id));
  const places = (await selectIn('restaurants', 'id', chosenIds(opt, been, want))).filter(r => r.city_id === city.id && !r.closed), shown = new Set(places.map(p => p.id));
  const here = visits.filter(x => shown.has(x.restaurant_id));
  const [details, loose, locations] = await Promise.all([visitDetails(here), opt.photos ? loosePhotos(v) : [], loadLocations(v, places, here)]);
  // A shared visit can hold photos from someone who is no longer the partner.
  const photos = opt.photos ? [...details.photos, ...loose].filter(p => v.pair.includes(p.created_by)) : [];
  const book = new Book(v, { ...details, visits: here, wants, photos });

  const scores = r => ({ a: r.me?.score ?? null, b: r.partner?.score ?? null });
  const notes = r => opt.notes ? [r.me, r.partner].flatMap((x, i) => x?.note && !x.note_private ? [{ by: names[i], text: x.note }] : []) : [];
  const avg = s => { const n = [s.a, s.b].filter(x => x != null); return n.length ? n.reduce((x, y) => x + y, 0) / n.length : 0; };
  const best = (x, y) => avg(y.scores) - avg(x.scores) || x.name.localeCompare(y.name);

  const urls = new Urls(), used = new Set();
  const list = places.map(r => {
    const said = book.place(r.id), path = book.photoPath(r.id);
    const out = {
      id: r.id, name: r.name, cuisine: r.cuisine, neighborhood: areas(r, locations.get(r.id), here), price_level: opt.prices ? r.price_level : null, michelin: r.michelin,
      status: been.has(r.id) ? 'been' : 'want', photo_url: null, scores: scores(said), notes: notes(said),
      // Only dishes someone has an opinion on: a glass of water from the bill is no recommendation.
      dishes: !opt.dishes ? [] : book.dishes(r.id).map(d => ({ name: d.name, price: opt.prices ? d.price : null, currency: opt.prices && d.price != null ? d.currency : null, scores: scores(d.rating), notes: notes(d.rating) }))
        .filter(d => avg(d.scores) || d.notes.length).sort(best),
    };
    urls.add(out, 'photo_url', path); used.add(path);
    return out;
  }).sort((a, b) => (a.status === 'want') - (b.status === 'want') || best(a, b));

  // The top of the page gets a photo that is not already on a card, when there is one.
  const view = { title, by: names, city: city.name, cover_url: null, places: list };
  urls.add(view, 'cover_url', list.flatMap(p => book.photos.get(p.id) || []).find(p => !used.has(p.path))?.path);
  await urls.fill();
  return view;
}

// ── The owner's side ────────────────────────────────────────
// Same data as the finished link, before there is one: feeds the preview, the picture and the PDF.
export async function share_preview(ctx, a) {
  const me = needRealUser(ctx);
  const partner = await getPartner(me);
  return { ...(await buildList(me, uuid(a.city_id, 'city'), str(a.title, { max: 80, min: 1, what: 'title' }), { ...cleanOptions(a.options), partner: partner?.phone })), partner: partner?.name ?? null };
}

// Asking for exactly what an active link already shows gives that link again.
export async function share_create(ctx, a) {
  const me = needRealUser(ctx);
  const title = str(a.title, { max: 80, min: 1, what: 'title' }), options = cleanOptions(a.options), city_id = uuid(a.city_id, 'city');
  if (!ok(await sb().from('cities').select('id').eq('id', city_id).maybeSingle())) throw notFound('City not found', 'city_not_found');
  // options.partner is a phone: it stays on the server, no op returns the saved options.
  const partner = options.whose === 'both' ? await getPartner(me) : null;
  if (partner) options.partner = partner.phone; else options.whose = 'me';
  const live = ok(await sb().from('guide_shares').select('id, token, city_id, title, options').eq('owner_phone', me).is('revoked_at', null).order('created_at', { ascending: false })) || [];
  const same = live.find(l => l.city_id === city_id && l.title === title && sameKey(l.options) === sameKey(options));
  if (same) return { id: same.id, token: same.token };
  if (live.length >= MAX_LINKS) throw bad(`You have ${MAX_LINKS} links on. Turn one off to make another.`, 'too_many_links');
  const token = crypto.randomBytes(16).toString('base64url');
  return ok(await sb().from('guide_shares').insert({ token, owner_phone: me, city_id, title, options }).select('id, token').single());
}

// Links that are on and show my things: my own, and my partner's that include me (by = their name).
async function linksWithMe(me, partner) {
  const cols = 'id, token, title, created_at, owner_phone, city_id, options';
  const rows = ok(await sb().from('guide_shares').select(cols).in('owner_phone', partner ? [me, partner.phone] : [me]).is('revoked_at', null).order('created_at', { ascending: false })) || [];
  return rows.filter(r => r.owner_phone === me || (r.options.whose === 'both' && r.options.partner === me));
}

// With what each one shows and how many places it holds right now, so two links with the same title can be told apart.
export async function share_mine(ctx) {
  const me = needRealUser(ctx), partner = await getPartner(me), links = await linksWithMe(me, partner);
  if (!links.length) return [];
  // The same view as buildList: both people while the link's partner is still the partner, else the owner alone.
  const both = l => l.options.whose === 'both' && !!partner && (l.owner_phone === me ? l.options.partner === partner.phone : true);
  const seen = new Map(), sets = l => {
    const key = both(l) ? 'both' : 'me';
    if (!seen.has(key)) seen.set(key, (async () => {
      const v = key === 'both' ? { me, partner, pair: [me, partner.phone] } : { me, partner: null, pair: [me] };
      return (await Promise.all([visibleVisits(v), loadWants(v)])).map(rows => new Set(rows.map(x => x.restaurant_id)));
    })());
    return seen.get(key);
  };
  const chosen = await Promise.all(links.map(async l => chosenIds(l.options, ...await sets(l))));
  const [places, cities] = await Promise.all([selectIn('restaurants', 'id', [...new Set(chosen.flat())], { cols: 'id, city_id, closed' }), selectIn('cities', 'id', [...new Set(links.map(l => l.city_id).filter(Boolean))])]);
  const cityOf = new Map(places.filter(p => !p.closed).map(p => [p.id, p.city_id]));
  // Field by field: options.partner is a phone.
  return links.map((l, i) => ({
    id: l.id, token: l.token, title: l.title, created_at: l.created_at, by: l.owner_phone === me ? null : partner.name,
    city: cities.find(c => c.id === l.city_id)?.name ?? null, count: chosen[i].filter(id => cityOf.get(id) === l.city_id).length, picked: !!l.options.ids,
    include: l.options.include, both: both(l), dishes: l.options.dishes === true, photos: l.options.photos === true, prices: l.options.prices === true, notes: l.options.notes === true,
  }));
}

export async function share_revoke(ctx, a) {
  const me = needRealUser(ctx), id = uuid(a.id);
  if (!(await linksWithMe(me, await getPartner(me))).some(l => l.id === id)) throw notFound('That link is already off');
  ok(await sb().from('guide_shares').update({ revoked_at: new Date().toISOString() }).eq('id', id).is('revoked_at', null));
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
  return { added: added.length, city_id: row.city_id };
}
