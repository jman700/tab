// ============================================================
// TAB - restaurant guide: saving a visit.
// Two people may save the same visit at once, so every write touches only what the caller sent.
// ============================================================
import crypto from 'node:crypto';
import { sb, ok, selectIn, bad, forbidden, notFound, isUuid, num, str, uuid } from '../core.js';
import { wentThere } from './night.js';
import { BUCKET, toPath } from '../storage.js';
import { billsImOn, FIRST, loadLocations, mayRemoveReceipt, nameKey, photoPrefix, removeFiles, visibleVisit, visibleVisits, visiblePlace, visitDetails } from './data.js';

// The same list as in js/guide.js (its words) and in migration 20261226b.
export const OCCASIONS = ['date_night', 'friends', 'family', 'birthday', 'anniversary', 'celebration', 'work', 'casual'];
export const MAX_DISHES = 40, MAX_PHOTOS = 60, MAX_RECEIPTS = 20, MAX_NOTE = 1000;
const FILE_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/;

// ── Reading what the browser sent ───────────────────────────
export const list = (v, max, what) => {
  if (v == null) return [];
  if (!Array.isArray(v) || v.length > max) throw bad(`Too many ${what} (${max} at most)`, 'too_many');
  return v;
};
// Photos may only be files the caller uploaded for the guide.
export function ownPaths(v, paths, what = 'photos') {
  return [...new Set(list(paths, MAX_PHOTOS, what).map(x => {
    const p = toPath(x);
    if (!p || !p.startsWith(v.prefix) || !FILE_RE.test(p.slice(v.prefix.length))) throw bad('That photo was not uploaded by you', 'bad_path');
    return p;
  }))];
}
function day(s) {
  const d = /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + 'T00:00:00Z') : null;
  if (!d || isNaN(d) || d.toISOString().slice(0, 10) !== s || s < '1950-01-01') throw bad('Choose the date of the visit', 'bad_date');
  if (d > Date.now() + 864e5) throw bad('That date is in the future', 'bad_date');
  return s;
}
const money = (x, what) => x == null || x === '' ? null : num(x, { min: 0, max: 1e9, what });
const flag = (x, what) => { if (x != null && typeof x !== 'boolean') throw bad(`Invalid ${what}`); return x ?? null; };

// Only the fields that were sent; null when there is nothing to change.
function rating(r) {
  if (r == null) return null;
  if (typeof r !== 'object' || Array.isArray(r)) throw bad('Invalid rating');
  const out = {};
  if (r.score !== undefined) {
    if (r.score !== null && !(Number.isInteger(r.score) && r.score >= 1 && r.score <= 10)) throw bad('Scores are whole numbers from 1 to 10', 'bad_score');
    out.score = r.score;
  }
  if (r.note !== undefined) out.note = str(r.note, { max: MAX_NOTE, what: `note (${MAX_NOTE} characters at most)`, allowNull: true }) || null;
  if (r.note_private !== undefined) out.note_private = !!flag(r.note_private, 'note setting');
  if (r.again !== undefined) out.again = flag(r.again, 'answer');
  return Object.keys(out).length ? out : null;
}
const ratings = r => ({ me: rating(r?.me), partner: rating(r?.partner) });

function readVisit(v, a, isNew) {
  const out = { fields: {} }, f = out.fields, sent = k => isNew || a[k] !== undefined;
  if (sent('visited_on')) f.visited_on = day(a.visited_on);
  if (a.currency != null) { if (!/^[A-Z]{3}$/.test(a.currency)) throw bad('Invalid currency'); f.currency = a.currency; }
  if (a.occasion !== undefined) {
    if (a.occasion !== null && !OCCASIONS.includes(a.occasion)) throw bad('Choose an occasion from the list', 'bad_occasion');
    f.occasion = a.occasion;
  }
  for (const k of ['subtotal', 'tax', 'tip', 'total']) if (sent(k)) f[k] = money(a[k], k);
  if (sent('people')) {
    if (!Array.isArray(a.people) || !a.people.length || a.people.some(p => p !== 'me' && p !== 'partner')) throw bad('Choose who was there', 'bad_people');
    out.people = new Set(a.people);
  }
  out.rating = ratings(a.rating);
  if (sent('dishes')) out.dishes = list(a.dishes, MAX_DISHES, 'dishes').map(d => ({
    id: isUuid(d?.id) ? d.id.toLowerCase() : null,
    name: str(d?.name, { min: 1, max: 120, what: 'dish name' }), price: money(d.price, 'price'),
    quantity: Math.round(num(d.quantity, { min: 1, max: 99, def: 1, what: 'quantity' })),
    rating: ratings(d.rating), photos: ownPaths(v, d.photo_paths_add),
  }));
  out.photos = ownPaths(v, a.photo_paths_add);
  out.removePhotos = list(a.photo_ids_remove, MAX_PHOTOS, 'photos').map(id => uuid(id, 'photo id'));
  return out;
}

// Receipts to add: uploaded by the caller, or on the linked bill when the caller is on that bill. Stored ones may be sent again.
// Receipts to take off: only what is on the visit now.
function readReceipts(v, a, visit, billId, onBill) {
  const have = new Set(visit?.receipt_paths || []);
  const remove = [...new Set(list(a.receipt_paths_remove, 100, 'receipts').map(toPath))].filter(p => have.has(p));
  if (remove.some(p => !mayRemoveReceipt(v, visit, p))) throw forbidden('You can only remove receipts you added', 'not_yours');
  const add = [...new Set(list(a.receipt_paths, 100, 'receipts').map(x => {
    const p = toPath(x);
    if (p && (have.has(p) || (onBill && p.startsWith(`${billId}/`)))) return p;
    return ownPaths(v, [x], 'receipts')[0];
  }))].filter(p => !have.has(p) && !(a.receipt_paths_remove || []).includes(p));
  if (add.length && have.size - remove.length + add.length > MAX_RECEIPTS) throw bad(`Too many receipts (${MAX_RECEIPTS} at most)`, 'too_many');
  return { add, remove };
}

// ── Saving ──────────────────────────────────────────────────
const DETAILS = ['restaurant_id', 'location', 'visited_on', 'occasion', 'people', 'currency', 'subtotal', 'tax', 'tip', 'total', 'bill_id'];
const locked = () => forbidden('You can change your own ratings, notes and photos on this visit. The rest belongs to the person who logged it.', 'details_locked');

export async function saveVisit(v, a) {
  let visit = a.id != null ? await visibleVisit(v, a.id) : null;
  if (visit && !visit.canEdit) throw forbidden('Only the people who were there can change this visit', 'view_only');
  if (visit && !visit.canEditDetails && DETAILS.some(k => a[k] !== undefined)) throw locked();
  const input = readVisit(v, a, !visit);
  const moves = !visit || (a.restaurant_id !== undefined && a.restaurant_id !== visit.restaurant_id);
  const place = moves || a.location ? await visiblePlace(v, moves ? a.restaurant_id : visit.restaurant_id) : null;
  if (moves) input.fields.restaurant_id = place.id;
  // Which location: another restaurant's never carries over.
  if (moves || a.location !== undefined) {
    const id = a.location == null || a.location === FIRST ? null : uuid(a.location, 'location');
    if (id && !((await loadLocations(v, [place], visit ? [visit] : [])).get(place.id) || []).some(l => l.id === id)) throw notFound('That location is not in the guide any more. Choose another one.', 'location_not_found');
    Object.assign(input.fields, { location_id: id, at_first: a.location === FIRST });
  }

  // The bill: the caller must be on it, unless it was already there.
  const billId = a.bill_id == null ? null : uuid(a.bill_id, 'bill id');
  const on = await billsImOn(v.me, [billId, visit?.bill_id]);
  if (billId && billId !== visit?.bill_id && !on.has(billId)) throw forbidden('You are not on that bill', 'not_on_bill');
  if (!visit) input.fields.bill_id = billId;
  else if (a.bill_id !== undefined && (billId || on.has(visit.bill_id))) input.fields.bill_id = billId; // someone who cannot see the link cannot drop it

  const linkedBill = input.fields.bill_id !== undefined ? input.fields.bill_id : visit?.bill_id;
  input.receipts = readReceipts(v, a, visit, linkedBill, on.has(linkedBill));

  if (visit) return await write(v, visit, input);

  if (input.people.has('partner') && !v.partner) throw bad('Link a partner first', 'no_partner');
  checkRaters(v, input, input.people.has('me'), input.people.has('partner'));
  const there = [...(input.people.has('me') ? [v.me] : []), ...(input.people.has('partner') ? [v.partner.phone] : [])];
  // One visit per bill: if it was saved before, or by the other person a moment ago, this one's ratings go there.
  const [made] = ok(await sb().rpc('visit_create', { p_visit: { ...input.fields, created_by: v.me }, p_people: there }));
  if (!made.out_created) return await write(v, await visibleVisit(v, made.out_id), onlyAdd(input));
  let res;
  try {
    res = await write(v, await visibleVisit(v, made.out_id), input);
  } catch (e) {
    await sb().from('visits').delete().eq('id', made.out_id); // do not leave half a visit behind
    throw e;
  }
  // Been there now. The visit is saved, so a failure here must not look like a failed save.
  const error = await wentThere(v, input.fields.restaurant_id, there, input.fields.visited_on);
  if (error) console.error('[tab] want list cleanup failed', error.message);
  return res;
}

// The visit this person already has for a bill. A visit their partner logged alone is not theirs.
export async function visitForBill(v, billId) {
  const all = (await visibleVisits(v, { billId })).filter(x => x.attends || x.created_by === v.me);
  return all.sort((a, b) => a.created_at.localeCompare(b.created_at) || a.id.localeCompare(b.id))[0] ?? null;
}
// Bill photos are copied into the caller's folder: the bill's own path would give the bill away, and the visit keeps its
// receipts when the bill is deleted. The name depends only on the visit and the photo, so a second save makes no second copy.
async function copyReceipts(v, visit, paths) {
  const name = p => { const h = crypto.createHash('sha256').update(visit.id + '|' + p).digest('hex'); return [h.slice(0, 8), h.slice(8, 12), h.slice(12, 16), h.slice(16, 20), h.slice(20, 32)].join('-') + '.jpg'; };
  const out = await Promise.all(paths.map(async from => {
    const file = name(from), to = v.prefix + file;
    if ((visit.receipt_paths || []).some(p => p.endsWith('/' + file))) return { done: true };
    const { error } = await sb().storage.from(BUCKET).copy(from, to);
    if (error && String(error.statusCode) !== '409' && !/exist/i.test(error.message)) { console.error('[tab] receipt copy failed', error.message); return { done: false }; }
    return { done: true, to };
  }));
  return { copied: out.map(o => o.to).filter(Boolean), failed: out.filter(o => !o.done).length };
}
// Saving a bill that already has a visit adds to it and changes nothing else.
const onlyAdd = input => ({ ...input, fields: {}, add: true });

function checkRaters(v, input, me, partner) {
  const all = [input.rating, ...(input.dishes || []).map(d => d.rating)];
  if ((!me && all.some(r => filled(r.me))) || (!partner && all.some(r => filled(r.partner)))) throw bad('Only people who were there can have a rating', 'not_there');
}
const filled = r => !!r && (r.score != null || !!r.note || r.again != null);

// Order matters: everything new goes in first and removals come last, so a failure part-way loses nothing that was stored,
// and sending the same request again finishes the job.
async function write(v, visit, input) {
  const { dishes: oldDishes, ratings: oldRatings, photos: oldPhotos } = await visitDetails([visit]);
  const other = visit.other, mayEditOther = visit.linked, addOnly = input.add || !visit.canEditDetails, there = new Set(visit.there);

  // Who was there. A former partner can be neither added nor removed.
  const add = [], drop = [], kept = [];
  if (input.people) {
    const want = input.people;
    if (want.has('partner') && !other) throw bad('Link a partner first', 'no_partner');
    if (want.has('me') && !there.has(v.me)) add.push(v.me);
    if (mayEditOther && want.has('partner') && !there.has(other)) add.push(other);
    // Being on a visit is permanent access to it, so only its owner puts people on.
    if (add.length && !visit.owner) {
      if (!input.add) throw forbidden('Only the person who logged this visit can add people to it', 'not_creator');
      add.length = 0;
    }
    if (!addOnly && !want.has('me') && there.has(v.me)) {
      if (visit.outsiders.length) throw bad('Delete this visit to take yourself off it', 'use_delete');
      drop.push(v.me);
    }
    // Someone who rated the visit or added photos was there: only they can take themselves off. Same for who logged it.
    if (!addOnly && mayEditOther && !want.has('partner') && there.has(other)) {
      const own = !visit.owner || oldRatings.some(r => r.phone === other && r.entered_by === other) || oldPhotos.some(p => p.created_by === other);
      if (own) kept.push('partner'); else drop.push(other);
    }
  }
  for (const p of add) there.add(p);
  for (const p of drop) there.delete(p);
  checkRaters(v, input, there.has(v.me), !!other && there.has(other));

  // Dishes: match by id, or by name when adding to a visit that was already saved.
  const free = new Map(oldDishes.map(d => [d.id, d]));
  const dishes = (input.dishes || []).map((d, position) => {
    const old = free.get(d.id) || (input.add ? [...free.values()].find(o => nameKey(o.name) === nameKey(d.name)) : null);
    if (old) free.delete(old.id);
    if (!old && !visit.canEditDetails) throw locked();
    return { ...d, id: old?.id ?? crypto.randomUUID(), old, position: input.add ? oldDishes.length + position : position };
  });
  const theirs = (rows, dishId) => rows.some(r => r.dish_id === dishId && (r.created_by ? r.created_by !== v.me : r.phone !== v.me && (r.entered_by === r.phone || visit.outsiders.includes(r.phone))));
  let gone = input.dishes && !addOnly ? [...free.keys()].filter(id => !theirs(oldRatings, id) && !theirs(oldPhotos, id)) : [];
  if (dishes.length + (input.dishes ? free.size - gone.length : 0) > MAX_DISHES) throw bad(`Too many dishes (${MAX_DISHES} at most)`, 'too_many');

  const removed = oldPhotos.filter(p => p.created_by === v.me && input.removePhotos.includes(p.id));
  const newPhotos = [...input.photos.map(path => ({ path, dish_id: null })), ...dishes.flatMap(d => d.photos.map(path => ({ path, dish_id: d.id })))]
    .filter(p => !oldPhotos.some(o => o.path === p.path));
  // A photo saved by an earlier try that failed half-way moves to the dish it is sent with now.
  const wanted = new Map(dishes.flatMap(d => d.photos.map(path => [path, d.id])));
  const moved = oldPhotos.filter(p => p.created_by === v.me && wanted.has(p.path) && wanted.get(p.path) !== p.dish_id);
  if (oldPhotos.length - removed.length + newPhotos.length > MAX_PHOTOS) throw bad(`Too many photos (${MAX_PHOTOS} at most)`, 'too_many');

  // ── Writes: additions and changes ──
  const restaurantId = input.fields.restaurant_id ?? visit.restaurant_id;
  if (add.length) ok(await sb().from('visit_people').upsert(add.map(phone => ({ visit_id: visit.id, phone })), { onConflict: 'visit_id,phone', ignoreDuplicates: true }));
  const rows = dishes.filter(d => !(d.old && addOnly)).map(d => ({ id: d.id, visit_id: visit.id, name: d.name, price: d.price, quantity: d.quantity, position: d.position }));
  if (rows.length) ok(await sb().from('dishes').upsert(rows, { onConflict: 'id' }));
  if (newPhotos.length) ok(await sb().from('guide_photos').upsert(newPhotos.map(p => ({ ...p, restaurant_id: restaurantId, visit_id: visit.id, created_by: v.me })), { onConflict: 'path', ignoreDuplicates: true }));
  for (const p of moved) ok(await sb().from('guide_photos').update({ dish_id: wanted.get(p.path) }).eq('id', p.id));
  const receipts = (p_add, p_remove) => sb().rpc('visit_receipts', { p_visit: visit.id, p_add, p_remove }).then(ok);
  const fromBill = input.receipts.add.filter(p => !p.startsWith('guide/')), { copied, failed } = await copyReceipts(v, visit, fromBill);
  const addReceipts = [...input.receipts.add.filter(p => p.startsWith('guide/')), ...copied];
  if (addReceipts.length) await receipts(addReceipts, []);

  const targets = [{ dish_id: null, label: 'restaurant', rating: input.rating }, ...dishes.map(d => ({ dish_id: d.id, label: d.name, rating: d.rating }))];
  const mine = changes(visit, v.me, v.me, targets, 'me', oldRatings), keep = mine.filter(c => !c.empty);
  if (keep.length) ok(await sb().from('ratings').upsert(keep.map(c => c.row), { onConflict: 'visit_id,dish_id,phone' }));
  const { skipped, emptied } = await saveTheirs(v, visit, other, mayEditOther, targets, oldRatings);

  ok(await sb().from('visits').update({ ...input.fields, updated_at: new Date().toISOString() }).eq('id', visit.id));
  if (restaurantId !== visit.restaurant_id) ok(await sb().from('guide_photos').update({ restaurant_id: restaurantId }).eq('visit_id', visit.id));

  // ── Writes: removals ──
  await deleteRatings(visit, v.me, mine.filter(c => c.empty && c.before).map(c => c.row.dish_id));
  await deleteRatings(visit, other, emptied, q => q.neq('entered_by', other));
  if (drop.length) {
    ok(await sb().from('ratings').delete().eq('visit_id', visit.id).in('phone', drop));
    ok(await sb().from('visit_people').delete().eq('visit_id', visit.id).in('phone', drop));
  }
  const files = removed.map(p => p.path);
  if (removed.length) ok(await sb().from('guide_photos').delete().in('id', removed.map(p => p.id)));
  if (gone.length) {
    // Look again right before deleting: the other person may have just rated one of these.
    const [now, pics] = await Promise.all([selectIn('ratings', 'dish_id', gone), selectIn('guide_photos', 'dish_id', gone)]);
    gone = gone.filter(id => !theirs(now, id) && !theirs(pics, id));
    files.push(...pics.filter(p => gone.includes(p.dish_id)).map(p => p.path));
    if (gone.length) ok(await sb().from('dishes').delete().eq('visit_id', visit.id).in('id', gone));
  }
  if (input.receipts.remove.length) {
    await receipts([], input.receipts.remove);
    const prefixes = v.pair.map(photoPrefix);
    files.push(...input.receipts.remove.filter(p => prefixes.some(x => p.startsWith(x))));
  }
  if (copied.length) {
    // The other person may have copied the same photo first.
    const now = ok(await sb().from('visits').select('receipt_paths').eq('id', visit.id).maybeSingle())?.receipt_paths || copied;
    files.push(...copied.filter(p => !now.includes(p)));
  }
  await removeFiles(files); // last: a row never points at a deleted file
  if (input.dishes && !addOnly) kept.push(...[...free.values()].filter(d => !gone.includes(d.id)).map(d => d.name));
  return { id: visit.id, skipped, kept, receipts_failed: failed };
}

const EMPTY = { score: null, note: null, note_private: false, again: null };
const FIELDS = Object.keys(EMPTY);
const same = (a, b) => FIELDS.every(k => a[k] === b[k]);
// What each rating would become: the stored one with the sent fields on top.
const changes = (visit, phone, by, targets, key, old) => targets.filter(t => t.rating[key]).map(t => {
  const before = old.find(r => r.dish_id === t.dish_id && r.phone === phone);
  const after = { ...EMPTY, ...(before && Object.fromEntries(FIELDS.map(k => [k, before[k]]))), ...t.rating[key] };
  return { label: t.label, before, after, empty: !filled(after), row: { visit_id: visit.id, dish_id: t.dish_id, phone, ...after, entered_by: by, updated_at: new Date().toISOString() } };
});
const deleteRatings = async (visit, phone, dishIds, narrow = q => q) => {
  const base = () => narrow(sb().from('ratings').delete().eq('visit_id', visit.id).eq('phone', phone));
  const ids = dishIds.filter(Boolean);
  if (dishIds.includes(null)) ok(await base().is('dish_id', null));
  if (ids.length) ok(await base().in('dish_id', ids));
};

// Rating for the other person: never over one they entered themselves, even if they do so right now.
async function saveTheirs(v, visit, other, allowed, targets, old) {
  if (!other) return { skipped: [], emptied: [] };
  const all = changes(visit, other, v.me, targets, 'partner', old).filter(c => c.before ? !same(c.before, c.after) : !c.empty);
  const [open, taken] = [[], []];
  for (const c of all) (allowed && c.before?.entered_by !== other ? open : taken).push(c);
  const notOwn = q => q.neq('entered_by', other);
  await Promise.all(open.filter(c => c.before && !c.empty).map(async c => {
    const q = notOwn(sb().from('ratings').update(c.row).eq('id', c.before.id));
    if (!(ok(await q.select('id')) || []).length) taken.push(c);
  }));
  const fresh = open.filter(c => !c.before && !c.empty);
  if (fresh.length) {
    const done = ok(await sb().from('ratings').upsert(fresh.map(c => c.row), { onConflict: 'visit_id,dish_id,phone', ignoreDuplicates: true }).select('dish_id')) || [];
    taken.push(...fresh.filter(c => !done.some(d => d.dish_id === c.row.dish_id)));
  }
  return { skipped: targets.map(t => taken.find(c => c.row.dish_id === t.dish_id)?.label).filter(Boolean), emptied: open.filter(c => c.empty).map(c => c.row.dish_id) };
}
