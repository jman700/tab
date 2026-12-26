// ============================================================
// TAB - distances, "Near me", occasions, and the choice to show the map. Used by places.html and map.html.
// Where someone is stays in this page's memory: never saved, never sent to the server or anyone else.
// Depends on: utils.js (escHtml), ui.js (icon, ICONS), guide.js (G) when a row is drawn.
// ============================================================
const Geo = (() => {
  if (typeof ICONS !== 'undefined') ICONS.map ||= '<path d="M14.106 5.553a2 2 0 0 0 1.788 0l3.659-1.83A1 1 0 0 1 21 4.619v12.764a1 1 0 0 1-.553.894l-4.553 2.277a2 2 0 0 1-1.788 0l-4.212-2.106a2 2 0 0 0-1.788 0l-3.659 1.83A1 1 0 0 1 3 19.381V6.618a1 1 0 0 1 .553-.894l4.553-2.277a2 2 0 0 1 1.788 0z" /><path d="M15 5.764v15" /><path d="M9 3.236v15" />';

  // ── Distance ──────────────────────────────────────────────
  const has = p => Number.isFinite(p?.lat) && Number.isFinite(p?.lng);
  // Miles in a straight line between two { lat, lng }.
  function miles(a, b) {
    const rad = d => d * Math.PI / 180, dLat = rad(b.lat - a.lat), dLng = rad(b.lng - a.lng);
    const h = Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
    return 3958.7613 * 2 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  const label = m => m < 0.1 ? 'Less than 0.1 miles' : m < 9.95 ? `${m.toFixed(1).replace(/\.0$/, '')} ${m.toFixed(1) === '1.0' ? 'mile' : 'miles'}` : `${Math.round(m).toLocaleString('en-US')} miles`;
  // Every point of a place: its locations, or just itself.
  const spots = p => p.spots?.length ? p.spots.filter(has) : has(p) ? [{ name: null, lat: p.lat, lng: p.lng, been: false }] : [];
  // The closest open location: { miles, name }, or null without coordinates. name only when the place has several.
  function nearest(p, here) {
    let best = null;
    for (const s of spots(p)) { if (s.closed) continue; const m = miles(here, s); if (!best || m < best.miles) best = { miles: m, name: s.name || null }; }
    return best;
  }
  // Closest first. Places without coordinates keep their order, at the end.
  const byDistance = (rows, here) => rows.map((p, i) => [p, nearest(p, here)?.miles ?? Infinity, i]).sort((x, y) => (x[1] === y[1] ? 0 : x[1] - y[1]) || x[2] - y[2]).map(x => x[0]);

  // Asks the phone where it is. Resolves to { lat, lng }, or throws an Error with a plain message.
  function locate(geo = navigator.geolocation) {
    return new Promise((ok, no) => {
      if (!geo) return no(new Error('This browser cannot tell where you are.'));
      geo.getCurrentPosition(r => ok({ lat: r.coords.latitude, lng: r.coords.longitude }),
        e => no(new Error(e.code === 1 ? 'Location is off for Tab. Allow it in your browser settings, then try again.' : 'We could not find where you are. Try again in a moment.')),
        { enableHighAccuracy: false, timeout: 15000, maximumAge: 300000 });
    });
  }

  // A normal restaurant row with the distance under the name.
  function row(p, here) {
    const at = here && nearest(p, here), html = G.placeRow(p);
    if (!at) return html;
    const t = document.createElement('template'); t.innerHTML = html;
    t.content.querySelector('.row-name').insertAdjacentHTML('afterend', `<span class="row-away">${icon('navigation', 14)}<span>${label(at.miles)}${at.name ? ', ' + escHtml(at.name) : ''}</span></span>`);
    return t.innerHTML;
  }

  // ── Occasions ─────────────────────────────────────────────
  const OCCASIONS = { date_night: 'Date night', friends: 'Friends', family: 'Family', birthday: 'Birthday', anniversary: 'Anniversary', celebration: 'Celebration', work: 'Work', casual: 'Casual' };
  // The guide's own names win when it has them, as { key: label } or [[key, label]].
  function occasions(own = typeof G !== 'undefined' ? G.OCCASIONS : null) {
    const map = Array.isArray(own) ? Object.fromEntries(own.filter(x => Array.isArray(x) && x.length > 1)) : own && typeof own === 'object' ? own : {};
    return { ...OCCASIONS, ...Object.fromEntries(Object.entries(map).filter(([, l]) => typeof l === 'string')) };
  }
  const occasionLabel = k => { const w = String(k).replace(/_/g, ' '); return occasions()[k] || w.charAt(0).toUpperCase() + w.slice(1); };

  // ── The map ───────────────────────────────────────────────
  // Map pictures come from OpenStreetMap, so nothing is asked of it until the person says so. Forgotten on signing out (auth.js).
  const KEY = 'tab_map';
  const mapAllowed = () => { try { return localStorage.getItem(KEY) === 'yes'; } catch { return false; } };
  const allowMap = on => { try { if (on) localStorage.setItem(KEY, 'yes'); else localStorage.removeItem(KEY); } catch { /* private mode: asked again next time */ } };
  // One pin for each place the pair has been to (where they were) and each location of a place they want to try.
  function pins(places) {
    const out = [];
    for (const p of places) {
      const kind = p.visits_count ? 'been' : p.want?.me || p.want?.partner ? 'want' : null, all = spots(p);
      if (!kind || !all.length) continue;
      const went = all.filter(s => s.been);
      for (const s of kind === 'want' ? all : went.length ? went : all.slice(0, 1)) out.push({ kind, place: p, lat: s.lat, lng: s.lng, where: s.name || null });
    }
    return out;
  }
  // Points { x, y } on the screen that would cover each other, as lists. Two groups whose middles are closer than size become one.
  function group(points, size) {
    let all = points.map(p => ({ x: p.x, y: p.y, of: [p] }));
    for (let again = true; again;) {
      again = false;
      const next = [];
      for (const g of all) {
        const near = next.find(o => Math.abs(o.x - g.x) < size && Math.abs(o.y - g.y) < size);
        if (!near) { next.push(g); continue; }
        const a = near.of.length, b = g.of.length;
        near.x = (near.x * a + g.x * b) / (a + b); near.y = (near.y * a + g.y * b) / (a + b); near.of.push(...g.of); again = true;
      }
      all = next;
    }
    return all;
  }
  // As close as the map goes, nothing is left to zoom into: points are nudged apart instead, until none covers another.
  // Returns { dx, dy } for each point. Points at the same door end up side by side.
  function apart(points, size) {
    const at = points.map(p => ({ x: p.x, y: p.y }));
    for (let round = 0, moved = true; moved && round < 200; round++) {
      moved = false;
      for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) {
        const a = at[i], b = at[j], dx = b.x - a.x, dy = b.y - a.y, ox = size - Math.abs(dx), oy = size - Math.abs(dy);
        if (ox < .5 || oy < .5) continue;
        moved = true;
        if (ox <= oy) { const by = (dx < 0 ? -ox : ox) / 2; a.x -= by; b.x += by; } else { const by = (dy < 0 ? -oy : oy) / 2; a.y -= by; b.y += by; }
      }
    }
    return at.map((p, i) => ({ dx: p.x - points[i].x, dy: p.y - points[i].y }));
  }
  // The pins worth opening the map on: a place far outside where the rest are does not shrink everything to one dot.
  function core(all) {
    if (all.length < 3) return all;
    const mid = list => [...list].sort((a, b) => a - b)[list.length >> 1], from = { lat: mid(all.map(p => p.lat)), lng: mid(all.map(p => p.lng)) };
    const far = all.map(p => miles(from, p)), limit = Math.max(4, 2.5 * mid(far));
    return all.filter((_, i) => far[i] <= limit);
  }
  // "north", "southwest": which way b lies from a.
  function direction(a, b) {
    const x = (b.lng - a.lng) * Math.cos((a.lat + b.lat) / 2 * Math.PI / 180), y = b.lat - a.lat;
    return ['east', 'northeast', 'north', 'northwest', 'west', 'southwest', 'south', 'southeast'][(Math.round(Math.atan2(y, x) / (Math.PI / 4)) + 8) % 8];
  }

  return { has, miles, label, nearest, byDistance, locate, row, occasions, occasionLabel, mapAllowed, allowMap, pins, group, apart, core, direction };
})();
