// ============================================================
// TAB - the buttons on a restaurant page that lead somewhere else: maps, phone, website, booking, menu, rides, Instagram.
// Everything here is a plain link. Nothing is asked of another company until the person taps one.
// Depends on: js/utils.js (escHtml) and js/ui.js (icon), only for the markup at the end.
// ============================================================
const Links = (() => {
  const q = encodeURIComponent;
  // Lucide icons (0.469, ISC licence) only these buttons use.
  if (typeof ICONS !== 'undefined') Object.assign(ICONS, {
    'book-open': '<path d="M12 7v14" /><path d="M3 18a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1h5a4 4 0 0 1 4 4 4 4 0 0 1 4-4h5a1 1 0 0 1 1 1v13a1 1 0 0 1-1 1h-6a3 3 0 0 0-3 3 3 3 0 0 0-3-3z" />',
    car: '<path d="M19 17h2c.6 0 1-.4 1-1v-3c0-.9-.7-1.7-1.5-1.9C18.7 10.6 16 10 16 10s-1.3-1.4-2.2-2.3c-.5-.4-1.1-.7-1.8-.7H5c-.6 0-1.1.4-1.4.9l-1.4 2.9A3.7 3.7 0 0 0 2 12v4c0 .6.4 1 1 1h2" /><circle cx="7" cy="17" r="2" /><path d="M9 17h6" /><circle cx="17" cy="17" r="2" />',
    instagram: '<rect width="20" height="20" x="2" y="2" rx="5" ry="5" /><path d="M16 11.37A4 4 0 1 1 12.63 8 4 4 0 0 1 16 11.37z" /><line x1="17.5" x2="17.51" y1="6.5" y2="6.5" />',
  });
  // Only https leaves this file, whatever is stored. website may be an older http address.
  const safe = (u, http = false) => { try { const x = new URL(u); return x.protocol === 'https:' || (http && x.protocol === 'http:') ? x.href : ''; } catch { return ''; } };
  const tel = p => { const n = String(p || '').split(/x/i)[0].replace(/[^\d+]/g, '').replace(/(?!^)\+/g, ''); return /\d{3}/.test(n) ? 'tel:' + n : ''; }; // an extension is left off

  // An iPad says it is a Mac, but a Mac has no touch screen.
  const isIOS = (nav = navigator) => /iPhone|iPad|iPod/.test(nav.userAgent || '') || (/Mac/.test(nav.platform || '') && nav.maxTouchPoints > 1);
  // Without a street address the maps apps still find it by name, area and city.
  const where = (place, loc) => loc.address || [place.name, loc.name, place.city?.name, place.city?.region].filter(Boolean).join(', ');
  const appleMaps = (place, loc) => `https://maps.apple.com/?daddr=${q(where(place, loc))}` + (loc.address ? `&q=${q(place.name)}` : '');
  const googleMaps = (place, loc) => `https://www.google.com/maps/dir/?api=1&destination=${q(loc.address ? `${place.name}, ${loc.address}` : where(place, loc))}`;
  // Both open the app when it is installed. Uber: developer.uber.com, "deep links". Lyft: its Android SDK (DeepLink.java) names destination[address].
  // Coordinates, when we have them, go along too: an address alone may not fill in the destination.
  const pt = (loc, a, b) => Number.isFinite(loc.lat) && Number.isFinite(loc.lng) ? a + loc.lat + b + loc.lng : "";
  const uber = loc => `https://m.uber.com/ul/?action=setPickup&pickup=my_location&dropoff%5Bformatted_address%5D=${q(loc.address)}${pt(loc,"&dropoff%5Blatitude%5D=","&dropoff%5Blongitude%5D=")}`;
  const lyft = loc => `https://lyft.com/ride?id=lyft&destination%5Baddress%5D=${q(loc.address)}${pt(loc,"&destination%5Blatitude%5D=","&destination%5Blongitude%5D=")}`;
  const instagram = h => /^[a-z0-9._]{1,30}$/i.test(h || '') ? `https://www.instagram.com/${h}/` : '';

  const PROVIDERS = [[/(^|\.)opentable\.(com|[a-z]{2}|com?\.[a-z]{2})$/, 'OpenTable'], [/(^|\.)resy\.com$/, 'Resy'], [/(^|\.)(exploretock|tock)\.com$/, 'Tock']];
  function provider(url) { try { const h = new URL(url).hostname; return PROVIDERS.find(([re]) => re.test(h))?.[1] || ''; } catch { return ''; } }
  const reserveLabel = url => provider(url) ? `Reserve on ${provider(url)}` : 'Reserve';

  // What can be done at one location, in the order shown. choose = two apps to pick from, in a small sheet.
  function actions(place, loc, ios = isIOS()) {
    if (loc.closed) loc = { ...loc, address: null, phone: null, booking_url: null };
    const out = [], add = (key, label, icon, href, more = {}) => { if (href || more.choose) out.push({ key, label, icon, href, ...more }); };
    const book = safe(loc.booking_url), apps = [['Apple Maps', appleMaps(place, loc)], ['Google Maps', googleMaps(place, loc)]];
    add('reserve', reserveLabel(book), 'calendar', book);
    if (!loc.closed && loc.address) add('directions', 'Directions', 'navigation', ios ? '' : googleMaps(place, loc), ios ? { choose: apps } : {});
    add('call', 'Call', 'phone', tel(loc.phone), { here: true });
    add('website', 'Website', 'globe', safe(place.website, true));
    add('menu', 'Menu', 'book-open', safe(place.menu_url));
    if (loc.address) add('ride', 'Ride', 'car', '', { choose: [['Uber', uber(loc)], ['Lyft', lyft(loc)]] });
    add('instagram', 'Instagram', 'instagram', instagram(place.instagram));
    return out;
  }

  const attrs = (href, here) => `href="${escHtml(href)}"${here ? '' : ' target="_blank" rel="noopener noreferrer"'}`;
  // The booking button gets a line of its own; the rest are tiles.
  function rowHtml(list) {
    const one = a => a.choose ? `<button type="button" class="act" data-choose="${a.key}">${icon(a.icon, 22)}<span>${a.label}</span></button>` : `<a class="act" ${attrs(a.href, a.here)}>${icon(a.icon, 22)}<span>${a.label}</span></a>`;
    const book = list.find(a => a.key === 'reserve'), rest = list.filter(a => a !== book);
    return (book ? `<a class="pill soft wide" ${attrs(book.href)}>${icon(book.icon, 19)}${book.label}</a>` : '') + (rest.length ? `<div class="act-tiles" data-n="${rest.length}">${rest.map(one).join('')}</div>` : '');
  }
  // The same actions as small text links, for one card in the list of locations.
  const linksHtml = (list, loc) => list.map(a => {
    const label = `aria-label="${escHtml(`${a.label}, ${loc.name}`)}"`, body = icon(a.icon, 17) + a.label;
    return a.choose ? `<button type="button" class="link" data-choose="${a.key}" data-for="${escHtml(loc.id)}" ${label}>${body}</button>` : `<a class="link" ${attrs(a.href, a.here)} ${label}>${body}</a>`;
  }).join('');
  const chooseHtml = (a, loc) => `${loc.address ? `<p class="muted small">To ${escHtml(loc.address)}</p>` : ''}<div class="sheet-list">${a.choose.map(([name, href]) => `<a class="sheet-row" ${attrs(href)}><span class="grow"><b>${name}</b></span>${icon('external-link', 20)}</a>`).join('')}</div>`;

  return { safe, tel, isIOS, appleMaps, googleMaps, uber, lyft, instagram, provider, reserveLabel, actions, rowHtml, linksHtml, chooseHtml };
})();
