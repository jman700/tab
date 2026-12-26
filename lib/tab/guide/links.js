// ============================================================
// TAB - restaurant guide: cleaning the links people (and scripts/import-links.mjs) give for a place.
// Each returns the value to store, null for "nothing", or undefined when it is not acceptable.
// ============================================================
export const MAX_LINK = 500;

// https only. A bare "resy.com/x" is taken as https; http, other schemes and links with a sign-in in them are refused.
export function cleanLink(s) {
  const t = String(s ?? '').trim();
  if (!t) return null;
  if (t.length > MAX_LINK) return undefined;
  let u; try { u = new URL(/^[a-z][a-z0-9+.-]*:/i.test(t) ? t : 'https://' + t); } catch { return undefined; }
  return u.protocol === 'https:' && /[^.]\.[^.]/.test(u.hostname) && !u.username && !u.password && u.href.length <= MAX_LINK ? u.href : undefined;
}

// "@kaya.orlando", "kaya.orlando" or a link to the profile -> "kaya.orlando".
const NOT_PEOPLE = new Set(['p', 'reel', 'reels', 'explore', 'stories', 'accounts', 'tv', 'direct']);
export function cleanInstagram(s) {
  const t = String(s ?? '').trim();
  if (!t) return null;
  const link = /^(?:https?:\/\/)?(?:www\.|m\.)?instagram\.com\/([^/?#]+)/i.exec(t);
  const handle = (link ? link[1] : t).replace(/^@/, '').toLowerCase();
  return /^[a-z0-9._]{1,30}$/.test(handle) && !(link && NOT_PEOPLE.has(handle)) ? handle : undefined;
}
