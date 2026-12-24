// ============================================================
// TAB - words and markup for a shared list. Used by /share (preview) and /r/<token>, and for the words in the
// picture and the PDF. Input is what share_view returns. No sign-in and no network here.
// Depends on: js/utils.js (escHtml), js/ui.js (icon, photoTile).
// ============================================================
const ShareList = (() => {
  const MICHELIN = { three: 'Michelin Three Stars', two: 'Michelin Two Stars', one: 'Michelin One Star', green: 'Michelin Green Star', bib: 'Bib Gourmand', recommended: 'Michelin recommended' };
  const and = a => a.length < 2 ? (a[0] || '') : a.slice(0, -1).join(', ') + ' and ' + a[a.length - 1];
  // "Chicken inasal" -> "chicken inasal", but "Cacio e Pepe" and "BBQ ribs" stay as typed.
  const lower = s => /\p{Lu}/u.test(s.slice(1)) ? s : s.charAt(0).toLowerCase() + s.slice(1);
  const said = (view, s) => [[s.a, 0], [s.b, 1]].filter(([n]) => n != null).map(([n, i]) => ({ n, who: view.by[i] || '', i }));
  const mean = s => { const v = [s.a, s.b].filter(n => n != null); return v.length ? v.reduce((x, y) => x + y, 0) / v.length : 0; };

  function byline(view) {
    const who = view.by.filter((_, i) => view.places.some(p => [p, ...p.dishes].some(x => said(view, x.scores).some(s => s.i === i))));
    return who.length ? `Rated out of 10 by ${and(who)}` : `Picked by ${and(view.by)}`;
  }
  const hasPhotos = view => view.places.some(p => p.photo_url);
  // Top of the page: a spare photo, or the last place's, so the first place does not appear twice in a row.
  const hero = view => view.cover_url || view.places.filter(p => p.photo_url).pop()?.photo_url || null;
  const meta = (p, michelin = true) => [p.cuisine, p.neighborhood, p.price_level ? '$'.repeat(p.price_level) : '', michelin && MICHELIN[p.michelin]].filter(Boolean).join(', ');
  const scoreLine = (view, p) => said(view, p.scores).map(s => `${s.who} ${s.n}`).join(', ') || (p.status === 'want' ? 'Want to try' : '');
  function price(d) {
    if (d.price == null) return '';
    try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: d.currency || 'USD', minimumFractionDigits: d.price % 1 ? 2 : 0 }).format(d.price); } catch { return `${d.currency} ${d.price}`; }
  }
  // The one thing to order: their best rated dish, if they liked it.
  function pick(p) {
    const best = p.dishes.reduce((a, d) => mean(d.scores) > (a ? mean(a.scores) : 0) ? d : a, null);
    return best && mean(best.scores) >= 7 ? `Get the ${lower(best.name.replace(/^(the|a|an)\s+/i, ''))}` : '';
  }
  // "Chicken inasal ($28) 10 and 9, kinilaw ($19) Sam 4"
  const dishLine = (view, p) => p.dishes.filter(d => mean(d.scores)).map((d, i) => {
    const s = said(view, d.scores), cost = price(d);
    return `${i ? lower(d.name) : d.name}${cost ? ` (${cost})` : ''} ${s.length > 1 ? `${s[0].n} and ${s[1].n}` : view.by.length > 1 ? `${s[0].who} ${s[0].n}` : s[0].n}`;
  }).join(', ');

  const scoresHtml = (view, s) => said(view, s).map(x => `<span class="sh-score ${x.i ? 'b' : 'a'}"><b>${x.n}</b>${escHtml(x.who)}</span>`).join('');
  const noteHtml = (view, n) => `<p class="sh-note">${escHtml(n.text)} <span class="${n.by === view.by[0] ? 'a' : 'b'}">${escHtml(n.by)}</span></p>`;

  function placeHtml(view, p, save) {
    const scores = scoresHtml(view, p.scores), first = escHtml(p.name);
    return `<article class="sh-place" data-id="${escHtml(p.id)}">
      ${hasPhotos(view) ? photoTile(p.photo_url, p.name, 'sh-photo').replace('<img ', '<img crossorigin="anonymous" ') : ''}
      <div class="sh-row"><h2>${first}</h2>${save ? `<button type="button" class="sh-save" data-save="${escHtml(p.id)}" aria-label="Save ${first} to my list">${icon('bookmark')}<span>Save</span></button>` : ''}</div>
      <div class="sh-row base"><span class="sh-scores">${scores || (p.status === 'want' ? '<span class="sh-want">Want to try</span>' : '')}</span><span class="sh-meta">${escHtml(meta(p, false))}</span></div>
      ${MICHELIN[p.michelin] ? `<span class="sh-michelin">${MICHELIN[p.michelin]}</span>` : ''}
      ${p.notes.map(n => noteHtml(view, n)).join('')}
      ${p.dishes.length ? `<ul class="sh-dishes">${p.dishes.map(d => `<li><div class="sh-row base"><span>${escHtml(d.name)}${price(d) ? ` <span class="sh-meta">${escHtml(price(d))}</span>` : ''}</span><span class="sh-scores small">${scoresHtml(view, d.scores)}</span></div>${d.notes.map(n => `<p class="sh-dish-note">${escHtml(n.text)} <span class="${n.by === view.by[0] ? 'a' : 'b'}">${escHtml(n.by)}</span></p>`).join('')}</li>`).join('')}</ul>` : ''}
    </article>`;
  }
  function heroHtml(view, level = 'h1') {
    const url = hero(view);
    return `<header class="sh-hero${url ? '' : ' plain'}">${url ? `<img crossorigin="anonymous" src="${escHtml(url)}" alt=""><span class="sh-shade"></span>` : ''}
      <div class="sh-hero-in"><span class="sh-brand"><svg aria-hidden="true" width="17" height="20" viewBox="0 0 30 36" fill="none"><rect x="1.5" y="1.5" width="27" height="30" rx="3" stroke="currentColor" stroke-width="2"/><path d="M7 12h16M7 18h16M7 24h10" stroke="currentColor" stroke-width="2.4" stroke-linecap="round"/></svg>tab</span>
      <div><${level} class="sh-title">${escHtml(view.title)}</${level}><p>${escHtml(byline(view))}</p></div></div></header>`;
  }
  // A photo that will not load becomes the gold initial.
  function watchPhotos(root) {
    root.querySelectorAll('img').forEach(img => img.addEventListener('error', () => {
      if (img.classList.contains('ph')) img.outerHTML = photoTile(null, img.alt, 'sh-photo');
      else { img.closest('.sh-hero').classList.add('plain'); img.nextElementSibling?.remove(); img.remove(); }
    }));
  }
  return { byline, hasPhotos, hero, meta, scoreLine, pick, dishLine, said, placeHtml, heroHtml, watchPhotos };
})();
