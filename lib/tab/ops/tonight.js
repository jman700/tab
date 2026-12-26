// ============================================================
// TAB - ops: Tonight. Picks, planned nights and the veto. Every export here is callable from the browser.
// ============================================================
import { sb, ok, selectIn, bad, conflict, notFound, uuid } from '../core.js';
import { FIRST, Urls, loadCity, loadLocations, locationsOut, viewer, visiblePlace } from '../guide/data.js';
import { clearPlan, dayNear, nightOrder, plansOf, setPlan, suggestions } from '../guide/night.js';

const nightOf = a => dayNear(a.night, -3, 2, 'Check the date on your phone', 'bad_night');
const where = (v, p, more) => locationsOut(v, p, more).filter(l => !l.closed).map(({ id, name, address }) => ({ id, name, address }));

export async function tonight_get(ctx, a) {
  const v = await viewer(ctx), night = nightOf(a), cityId = uuid(a.city_id, 'city id');
  const [city, vetoes] = await Promise.all([
    sb().from('cities').select('id').eq('id', cityId).maybeSingle().then(ok),
    sb().from('tonight_vetoes').select('phone, restaurant_id').in('phone', v.pair).eq('night', night).then(ok),
  ]);
  if (!city) throw notFound('City not found', 'city_not_found');
  const { everywhere, places, book, locations } = await loadCity(v, cityId), urls = new Urls();
  const plans = plansOf(everywhere.wants), said = new Map(vetoes.map(x => [x.phone, x.restaurant_id])), no = new Set(said.values());

  // Planned nights in every city: a dinner is a dinner, whichever list is open.
  const byId = new Map(everywhere.places.map(p => [p.id, p])), been = new Set(everywhere.visits.map(x => x.restaurant_id)), booked = [...plans].map(([id, w]) => [byId.get(id), w]).filter(([p]) => p);
  const [spots, cities] = await Promise.all([loadLocations(v, booked.map(([p]) => p), []), selectIn('cities', 'id', booked.map(([p]) => p.city_id).filter(id => id !== cityId))]);
  const coming = booked.map(([p, w]) => urls.add({
    id: p.id, name: p.name, cuisine: p.cuisine, city: cities.find(c => c.id === p.city_id)?.name ?? null, photo_url: null, been: been.has(p.id),
    planned_on: w.planned_on, planned_time: w.planned_time, location: w.planned_location, locations: where(v, p, spots.get(p.id)),
  }, 'photo_url', book.photoPath(p.id))).sort((x, y) => x.planned_on.localeCompare(y.planned_on) || (x.planned_time || '').localeCompare(y.planned_time || '') || x.name.localeCompare(y.name));

  // A place with a night of its own coming up is not suggested again.
  const open = nightOrder(v, night, places.filter(p => !p.closed && !no.has(p.id) && !(plans.get(p.id)?.planned_on >= night) && (book.visits.has(p.id) || book.wants.has(p.id))));
  const picks = suggestions(v, open.map(p => book.card(p, urls))).map(x => ({ ...x, locations: where(v, byId.get(x.place.id), locations.get(x.place.id)) }));
  await urls.fill();
  const veto = phone => said.has(phone) ? { id: said.get(phone), name: byId.get(said.get(phone))?.name ?? null } : null;
  return { night, partner: v.partner ? { name: v.partner.name } : null, coming, picks, veto: { me: veto(v.me), partner: v.partner ? veto(v.partner.phone) : null } };
}

// { id, on: 'YYYY-MM-DD', time: 'HH:MM' or null, location: 'first', a location id or null }
export async function plan_save(ctx, a) {
  const v = await viewer(ctx);
  const planned_on = dayNear(a.on, -2, 730, 'Choose a day from today on');
  if (a.time != null && !(typeof a.time === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(a.time))) throw bad('Choose a time', 'bad_time');
  const place = await visiblePlace(v, a.id), planned_location = a.location == null ? null : a.location === FIRST ? FIRST : uuid(a.location, 'location');
  if (planned_location && planned_location !== FIRST && !((await loadLocations(v, [place], [])).get(place.id) || []).some(l => l.id === planned_location)) throw notFound('That location is not in the guide any more. Choose another one.', 'location_not_found');
  await setPlan(v, place.id, { planned_on, planned_time: a.time ?? null, planned_location });
  return { ok: true };
}

export async function plan_clear(ctx, a) {
  await clearPlan(await viewer(ctx), uuid(a.id, 'restaurant id'));
  return { ok: true };
}

// { night, id } uses this person's veto for the night; id null takes it back. The other person's veto is theirs alone.
export async function tonight_veto(ctx, a) {
  const v = await viewer(ctx), night = nightOf(a), mine = () => sb().from('tonight_vetoes').delete().eq('phone', v.me);
  if (a.id == null) { ok(await mine().eq('night', night)); return { ok: true }; }
  if (!v.partner) throw bad('Link a partner first', 'no_partner');
  const place = await visiblePlace(v, a.id);
  ok(await mine().lt('night', night)); // earlier nights are of no use to anyone
  ok(await sb().from('tonight_vetoes').upsert({ phone: v.me, night, restaurant_id: place.id }, { onConflict: 'phone,night', ignoreDuplicates: true }));
  const now = ok(await sb().from('tonight_vetoes').select('restaurant_id').eq('phone', v.me).eq('night', night).maybeSingle());
  if (now?.restaurant_id !== place.id) throw conflict('You already used your veto tonight', 'veto_used');
  return { ok: true };
}
