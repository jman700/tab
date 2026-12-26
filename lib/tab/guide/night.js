// ============================================================
// TAB - restaurant guide: what to suggest tonight, and planned nights.
// A plan belongs to the pair: it sits on the want row of whoever made it, and either of them may change or clear it.
// ============================================================
import crypto from 'node:crypto';
import { sb, ok, bad } from '../core.js';

// A real calendar day between `from` and `to` days from now. The phone says which day it is there, hence the slack around midnight.
export function dayNear(s, from, to, message, code = 'bad_date') {
  const d = typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) ? new Date(s + 'T00:00:00Z') : null;
  if (!d || isNaN(d) || d.toISOString().slice(0, 10) !== s) throw bad(message, code);
  const days = (d - Date.now()) / 864e5;
  if (days < from || days > to) throw bad(message, code);
  return s;
}

// Everything worth suggesting: want to try first, then what both loved, then one the other person loved.
// Nobody "wants to try" a place they have been to: there the reason is how much they liked it, or else that they want to go back.
export function suggestions(v, cards) {
  const want = [], loved = [], theirs = [], them = v.partner?.name;
  for (const place of cards) {
    const { me, partner } = place.scores, wants = place.want.me || place.want.partner, verb = place.visits_count ? 'go back' : 'try it';
    const both = me >= 8 && (!v.partner || partner >= 8);
    const liked = both && v.partner ? `You both loved it: ${me} and ${partner}` : me >= 8 ? `You gave it ${me}` : partner >= 8 ? `${them} gave it ${partner}` : null;
    if (wants) want.push({ place, reason: liked || (place.want.me && place.want.partner ? `You both want to ${verb}` : place.want.me ? `You want to ${verb}` : `${them} wants to ${verb}`) });
    else if (both) loved.push({ place, reason: liked });
    else if (partner >= 8) theirs.push({ place, reason: `${them} gave it ${partner}` });
  }
  return [...want, ...loved, ...theirs.slice(0, 1)];
}

// A shuffle that stays the same all night and is the same on both phones.
export function nightOrder(v, night, places) {
  const pair = [...v.pair].sort().join('|');
  const key = p => crypto.createHash('sha256').update(`${night}|${pair}|${p.id}`).digest('hex');
  return places.map(p => [key(p), p]).sort((a, b) => a[0].localeCompare(b[0])).map(x => x[1]);
}

// One plan per place, also when both made one at the same moment (rows come ordered by phone, so both phones pick the same).
export function plansOf(wants) {
  const out = new Map();
  for (const w of wants) if (w.planned_on && !out.has(w.restaurant_id)) out.set(w.restaurant_id, w);
  return out;
}

const NO_PLAN = { planned_on: null, planned_time: null, planned_location: null };
const planned = (v, id, patch) => sb().from('wants').update(patch).in('phone', v.pair).eq('restaurant_id', id).not('planned_on', 'is', null);
export async function setPlan(v, id, plan) {
  if ((ok(await planned(v, id, plan).select('phone')) || []).length) return;
  ok(await sb().from('wants').upsert({ phone: v.me, restaurant_id: id, ...plan }, { onConflict: 'phone,restaurant_id' }));
}
export const clearPlan = async (v, id) => { ok(await planned(v, id, NO_PLAN)); };

// After a visit is logged: whoever was there has now been, and the plan for that night is done. A later plan stays.
export async function wentThere(v, id, there, day) {
  const gone = await sb().from('wants').delete().eq('restaurant_id', id).in('phone', there).or(`planned_on.is.null,planned_on.lte.${day}`);
  const done = await planned(v, id, NO_PLAN).lte('planned_on', day);
  return gone.error || done.error;
}
