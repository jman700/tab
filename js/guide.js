// ============================================================
// TAB - shared pieces of the restaurant guide pages.
// Depends on: auth.js, api.js, utils.js, ui.js. Photo uploads load the storage library themselves (needDb in ui.js).
// Every value from people goes through escHtml; clicks are wired with data-* and addEventListener.
// ============================================================
const G = (() => {
  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const params = new URLSearchParams(location.search);
  // The city last looked at, kept on this phone, so the bottom bar and plain links open the same city again.
  const cityKey = () => 'tab_city:' + (Auth.getUser()?.phone || '');
  const setCity = id => { try { if (id) localStorage.setItem(cityKey(), id); } catch { /* no storage */ } };
  if (params.get('city')) setCity(params.get('city'));
  else if (/^\/(guide|places|log|tonight|map|share)(\.html)?$/.test(location.pathname)) { try { const id = localStorage.getItem(cityKey()); if (id) params.set('city', id); } catch { /* no storage */ } }
  const idFromPath = () => decodeURIComponent(location.pathname.split('/').filter(Boolean)[1] || '');
  const first = name => String(name || '').trim().split(/\s+/)[0];

  // Who is looking, and their partner. Filled by people() or from guide_home.
  const names = { me: '', partner: null };
  function setPeople(d) {
    names.me = first(Auth.getUser()?.name) || 'You';
    names.partner = d?.partner ? first(d.partner.name) : null;
    return names;
  }
  const people = async () => setPeople((await Api.call('partner_get')).data);

  // ── Words ─────────────────────────────────────────────────
  const MICHELIN = { three: 'Michelin Three Stars', two: 'Michelin Two Stars', one: 'Michelin One Star', green: 'Michelin Green Star', bib: 'Bib Gourmand', recommended: 'Michelin Recommended' };
  // Why they went. The server keeps the same list (lib/tab/guide/save.js).
  const OCCASIONS = { date_night: 'Date night', friends: 'With friends', family: 'Family', birthday: 'Birthday', anniversary: 'Anniversary', celebration: 'Celebration', work: 'Work', casual: 'Casual' };
  const award = p => MICHELIN[p.michelin] || '';
  const areas = p => p.more_locations ? [p.neighborhood, `${p.more_locations} more`].filter(Boolean).join(' and ') : p.neighborhood;
  const about = (p, hood = true) => [p.cuisine, hood && areas(p), p.price_level && '$'.repeat(p.price_level)].filter(Boolean).join(', ');
  const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;
  // 'YYYY-MM-DD' is a calendar day, so it is read as local time (never UTC, which can show the day before).
  const day = ymd => { const [y, m, d] = String(ymd).slice(0, 10).split('-').map(Number); return new Date(y, m - 1, d); };
  const date = (ymd, withYear = day(ymd).getFullYear() !== new Date().getFullYear()) => day(ymd).toLocaleDateString('en-US', { month: 'long', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}) });
  const today = () => { const d = new Date(); return [d.getFullYear(), d.getMonth() + 1, d.getDate()].map(n => String(n).padStart(2, '0')).join('-'); };
  const sizeOf = name => name.length > 20 ? 'longer' : name.length > 9 ? 'long' : '';
  const safeUrl = u => { try { const x = new URL(/^https?:/i.test(u) ? u : 'https://' + u); return /^https?:$/.test(x.protocol) ? x.href : ''; } catch { return ''; } };

  // The server's own words when it gave a reason; otherwise what to do next.
  const errText = e => e?.code === 'network' ? 'No connection. Check it and try again.' : (e?.message && e.status >= 400 && e.status < 500) ? e.message : 'Something went wrong. Try again in a moment.';

  // ── Pieces ────────────────────────────────────────────────
  function scores(s, cls = '') {
    const one = who => s?.[who] == null || !names[who] ? '' : `<span class="score c-${who}"><b>${Number(s[who])}</b><span>${escHtml(names[who])}</span></span>`;
    const html = one('me') + one('partner');
    return html ? `<span class="scores ${cls}">${html}</span>` : '';
  }
  const scoreWords = s => ['me', 'partner'].filter(w => s?.[w] != null && names[w]).map(w => `${names[w]} ${s[w]}`).join(', ');

  const wantBtn = p => `<button type="button" class="want fills" data-want="${escHtml(p.id)}" aria-pressed="${!!p.want?.me}" aria-label="Want to try ${escHtml(p.name)}">${icon('bookmark', 24)}</button>`;
  function placeRow(p, { want = true, hood = true } = {}) {
    const alsoWants = !p.want?.me && p.want?.partner && names.partner ? `<span class="row-gap">${escHtml(names.partner)} ${p.visits_count ? 'wants to go back' : 'wants to try it'}</span>` : '';
    return `<div class="row"><a class="row-link" href="/place/${encodeURIComponent(p.id)}">${photoTile(p.photo_url, p.name)}<span class="row-body"><span class="row-name">${escHtml(p.name)}</span>${about(p, hood) ? `<span class="small muted">${escHtml(about(p, hood))}</span>` : ''}${award(p) ? `<span class="row-award">${award(p)}</span>` : ''}${scores(p.scores)}${alsoWants}</span></a>${want ? wantBtn(p) : ''}</div>`;
  }
  // Clicks on any bookmark inside root save straight away and roll back if that fails.
  function wireWants(root, after) {
    root.addEventListener('click', async e => {
      const b = e.target.closest('[data-want]');
      if (!b || b.disabled) return;
      const want = b.getAttribute('aria-pressed') !== 'true';
      b.setAttribute('aria-pressed', want); b.disabled = true;
      const { error } = await Api.call('place_want', { id: b.dataset.want, want });
      b.disabled = false;
      if (error) { b.setAttribute('aria-pressed', !want); showToast(errText(error), 'error'); return; }
      showToast(want ? 'Added to want to try' : 'Taken off want to try');
      after?.(b.dataset.want, want);
    });
  }

  // Photo hero, or a warm panel with the initial when there is no photo. top and text are trusted markup.
  function hero({ photo, name, top, text, cls = '', link = '' }) {
    const body = link ? `<a class="hero-text" href="${escHtml(link)}">${text}</a>` : `<div class="hero-text">${text}</div>`;
    return `<div class="hero ${photo ? '' : 'hero-none'} ${cls}">${photo ? `<img src="${escHtml(photo)}" alt="${escHtml(name)}"><span class="shade"></span>` : `<span class="initial" aria-hidden="true">${escHtml((name || '?').trim().charAt(0).toUpperCase())}</span>`}<div class="hero-in"><div class="hero-top">${top}</div>${body}</div></div>`;
  }
  const back = (href, label) => `<a class="round" data-back href="${escHtml(href)}" aria-label="${escHtml(label)}">${icon('chevron-left', 22)}</a>`;
  const noteBy = (who, r) => r?.note ? `<p class="serif">${escHtml(r.note)} <span class="by c-${who}">${escHtml(names[who])}</span></p>` : '';
  // Who typed a rating, when it was not the person themselves.
  const enteredBy = (who, r) => r?.entered_by_other ? (who === 'me' ? `Entered by ${names.partner || 'your partner'}` : 'Entered by you') : '';
  function againWords(r) {
    const me = r?.me?.again, p = names.partner ? r?.partner?.again : null;
    if (me && p) return 'You both would order it again';
    if (me) return 'You would order it again';
    if (p) return `${names.partner} would order it again`;
    if (me === false && p === false) return 'Neither of you would order it again';
    return '';
  }

  // The same for the restaurant as a whole: would they go back.
  function backWords(r) {
    const me = r?.me?.again, p = names.partner ? r?.partner?.again : null, n = names.partner;
    if (me && p) return 'You both would go back';
    if (me === false && p === false) return 'Neither of you would go back';
    if (me && p === false) return `You would go back, ${n} would not`;
    if (me === false && p) return `${n} would go back, you would not`;
    if (me) return 'You would go back';
    if (p) return `${n} would go back`;
    if (me === false) return 'You would not go back';
    if (p === false) return `${n} would not go back`;
    return '';
  }
  const skeleton = (n = 3) => Array.from({ length: n }, () => '<div class="row" aria-hidden="true"><span class="ph skeleton"></span><span class="row-body"><span class="skeleton" style="height:26px;width:60%"></span><span class="skeleton" style="height:14px;width:80%"></span></span></div>').join('');
  // Plain-words failure with a way forward.
  function fail(el, error, retry) {
    const gone = error?.status === 404 || error?.code === 'not_found' || /^Invalid .* id$/i.test(error?.message || '');
    el.innerHTML = `<main class="g-main"><div class="blank"><h1 class="title long">${gone ? 'We could not find that' : 'This did not load'}</h1><p class="muted">${gone ? 'It may have been deleted, or it belongs to someone else.' : escHtml(errText(error))}</p>${gone ? '' : '<button type="button" class="pill" data-retry>Try again</button>'}<a class="link" href="/guide">Back to your guide</a></div></main>`;
    $('[data-retry]', el)?.addEventListener('click', retry);
  }

  // ── Sheets (native dialog) ────────────────────────────────
  // sheet({ title, body, mount(dialog, close) }) -> promise of the value given to close().
  function sheet({ title, body = '', mount, closable = true }) {
    return new Promise(done => {
      const d = document.createElement('dialog');
      d.className = 'g-sheet g';
      d.setAttribute('aria-label', title);
      d.innerHTML = `<div class="head"><h2>${escHtml(title)}</h2>${closable ? `<button type="button" class="round" data-close aria-label="Close">${icon('x', 20)}</button>` : ''}</div>${body}`;
      let value;
      const close = async v => { if (d.classList.contains('leaving')) return; value = v; await Motion.leave(d); d.close(); };
      d.addEventListener('close', () => { d.remove(); done(value); });
      d.addEventListener('click', e => { if (e.target.closest('[data-close]') || (e.target === d && closable && outside(d, e))) close(); });
      d.addEventListener('cancel', e => { if (e.target !== d) return; e.preventDefault(); if (closable) close(); });
      document.body.appendChild(d); d.showModal(); mount?.(d, close);
    });
  }
  const outside = (d, e) => { const r = d.getBoundingClientRect(); return e.clientY < r.top || e.clientY > r.bottom || e.clientX < r.left || e.clientX > r.right; };
  const ask = ({ title, message, yes, no = 'Cancel', danger = false }) => sheet({
    title, body: `<p class="muted">${escHtml(message)}</p><div class="btns"><button type="button" class="pill plain" data-no>${escHtml(no)}</button><button type="button" class="pill${danger ? ' plain danger' : ''}" data-yes>${escHtml(yes)}</button></div>`,
    mount: (d, close) => { $('[data-no]', d).addEventListener('click', () => close(false)); $('[data-yes]', d).addEventListener('click', () => close(true)); },
  }).then(v => v === true);

  // Full-screen photos. photos: [{ url, alt?, mine?, id? }]; onRemove(photo) -> true when removed.
  function viewer(photos, start = 0, onRemove) {
    const d = document.createElement('dialog');
    d.className = 'viewer g'; d.setAttribute('aria-label', 'Photos');
    d.innerHTML = `<div class="viewer-top"><span data-n aria-live="polite"></span><button type="button" class="round" data-close aria-label="Close photos">${icon('x', 20)}</button></div><div class="viewer-strip" tabindex="0">${photos.map(p => `<img src="${escHtml(p.url)}" alt="${escHtml(p.alt || 'Photo')}">`).join('')}</div><div class="viewer-foot"><button type="button" class="round" data-go="-1" aria-label="Previous photo">${icon('chevron-left', 22)}</button><button type="button" class="link danger" data-rm hidden>${icon('trash-2', 18)}Remove photo</button><button type="button" class="round" data-go="1" aria-label="Next photo">${icon('chevron-right', 22)}</button></div>`;
    document.body.appendChild(d); d.showModal();
    const strip = $('.viewer-strip', d);
    let at = start;
    const shut = () => Motion.leave(d).then(() => d.close());
    const show = () => {
      $('[data-n]', d).textContent = photos.length > 1 ? `${at + 1} of ${photos.length}` : photos[at].alt || '';
      $('[data-rm]', d).hidden = !(onRemove && photos[at].mine);
      $('[data-go="-1"]', d).style.visibility = at > 0 ? '' : 'hidden';
      $('[data-go="1"]', d).style.visibility = at < photos.length - 1 ? '' : 'hidden';
    };
    const go = i => { at = Math.max(0, Math.min(photos.length - 1, i)); strip.scrollTo({ left: at * strip.clientWidth }); show(); };
    strip.addEventListener('scroll', () => { const i = Math.round(strip.scrollLeft / strip.clientWidth); if (i !== at && photos[i]) { at = i; show(); } });
    d.addEventListener('keydown', e => { if (e.key === 'ArrowRight') { e.preventDefault(); go(at + 1); } if (e.key === 'ArrowLeft') { e.preventDefault(); go(at - 1); } });
    d.addEventListener('click', async e => {
      if (e.target.closest('[data-close]')) shut();
      const g = e.target.closest('[data-go]'); if (g) go(at + Number(g.dataset.go));
      if (e.target.closest('[data-rm]') && await ask({ title: 'Remove this photo?', message: 'It is taken out of your guide for good.', yes: 'Remove', no: 'Keep it', danger: true }) && await onRemove(photos[at])) shut();
    });
    d.addEventListener('cancel', e => { e.preventDefault(); shut(); });
    d.addEventListener('close', () => d.remove());
    go(start);
  }

  // ── Photos ────────────────────────────────────────────────
  // Camera or library. Resolves to a list of files (empty when closed).
  const pickPhotos = (title = 'Add photos') => sheet({
    title, body: `<label class="pill wide file-btn">${icon('camera', 20)}Take a photo<input type="file" accept="image/*" capture="environment"></label><label class="pill soft wide file-btn">${icon('image', 20)}Choose from your photos<input type="file" accept="image/*" multiple></label>`,
    mount: (d, close) => $$('input', d).forEach(i => i.addEventListener('change', () => { if (i.files.length) close([...i.files]); })),
  }).then(v => v || []);
  async function toJpeg(file, max = 1600, quality = 0.82) {
    const b64 = await compressImage(file, max, quality), bin = atob(b64), bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new Blob([bytes], { type: 'image/jpeg' });
  }
  // Shrinks and uploads one photo. Returns its path, or throws an Error with a plain message.
  async function upload(file, kind = 'photo') {
    let blob;
    try { blob = await toJpeg(file); } catch { throw Object.assign(new Error('This photo could not be read'), { unreadable: true }); }
    const { data: slot, error } = await Api.call('guide_upload', { kind });
    if (error) throw new Error(errText(error));
    try { await needDb(); } catch { throw new Error('No connection. Check it and try again.'); }
    const put = await db.storage.from('receipts').uploadToSignedUrl(slot.path, slot.token, blob, { contentType: 'image/jpeg' });
    if (put.error) throw new Error('The photo did not upload');
    return slot.path;
  }

  // ── Cities ────────────────────────────────────────────────
  // Pick, add, reorder and remove cities. Resolves to the chosen city id, or undefined when closed.
  async function citySheet(currentId) {
    const { data, error } = await Api.call('cities_list');
    if (error) { showToast(errText(error), 'error'); return undefined; }
    let mine = data.filter(c => c.mine), others = data.filter(c => !c.mine), editing = false, changed = false;
    const picked = await sheet({
      title: 'Your cities',
      body: '<div data-list></div><form class="stack" data-add novalidate><h3 style="font-size:24px">Add a city</h3><div class="chips" data-others></div><div class="f-row"><div class="f"><label for="city-name">City</label><input class="g-input" id="city-name" maxlength="60" autocomplete="off"></div><div class="f"><label for="city-region">State or country</label><input class="g-input" id="city-region" maxlength="60" autocomplete="off"></div></div><p class="tiny">A new city starts empty. You fill it with places you add.</p><p class="f-err" role="alert" hidden></p><button class="pill wide">Add city</button></form>',
      mount: (d, close) => {
        const list = $('[data-list]', d), err = $('.f-err', d);
        const say = m => { err.hidden = !m; err.textContent = m || ''; };
        function draw() {
          list.innerHTML = `<div class="sheet-list">${mine.map((c, i) => {
            const label = `<span class="grow"><b>${escHtml(c.name)}</b><span class="tiny">${escHtml([c.region, plural(c.count || 0, 'place')].filter(Boolean).join(', '))}</span></span>`, n = escHtml(c.name);
            return editing ? `<div class="sheet-row">${label}<button type="button" class="round up" data-mv="-1" data-i="${i}" aria-label="Move ${n} up"${i ? '' : ' disabled'}>${icon('chevron-down', 20)}</button><button type="button" class="round" data-mv="1" data-i="${i}" aria-label="Move ${n} down"${i < mine.length - 1 ? '' : ' disabled'}>${icon('chevron-down', 20)}</button><button type="button" class="round" data-del="${i}" aria-label="Remove ${n}"${mine.length > 1 ? '' : ' disabled'}>${icon('x', 20)}</button></div>`
              : `<button type="button" class="sheet-row" data-pick="${escHtml(c.id)}"${c.id === currentId ? ' aria-current="true"' : ''}>${label}${c.id === currentId ? icon('check', 22) : ''}</button>`;
          }).join('')}</div>${mine.length ? `<button type="button" class="link" data-edit>${editing ? 'Done' : 'Reorder or remove'}</button>` : ''}`;
          const o = $('[data-others]', d);
          o.hidden = !others.length;
          o.innerHTML = others.map(c => `<button type="button" class="g-chip" data-join="${escHtml(c.id)}">${escHtml(c.name)}</button>`).join('');
        }
        async function saveOrder(next) {
          const old = mine; mine = next; draw();
          const { error: e } = await Api.call('cities_set', { ids: mine.map(c => c.id) });
          if (e) { mine = old; draw(); say(errText(e)); return false; }
          changed = true; say(''); return true;
        }
        async function add(name, region, btn) {
          btn.disabled = true;
          const { data: r, error: e } = await Api.call('city_add', { name, region, ...(mine.length ? {} : { keep: currentId }) });
          btn.disabled = false;
          if (e) return say(errText(e));
          changed = true; close(r.id);
        }
        d.addEventListener('click', async e => {
          const t = e.target.closest('button'); if (!t) return;
          if (t.dataset.pick) close(t.dataset.pick);
          else if ('edit' in t.dataset) { editing = !editing; draw(); $('[data-edit]', d).focus(); }
          else if (t.dataset.mv) { const i = +t.dataset.i, j = i + Number(t.dataset.mv), n = [...mine]; [n[i], n[j]] = [n[j], n[i]]; await saveOrder(n); const same = $(`[data-mv="${t.dataset.mv}"][data-i="${j}"]`, d); (same?.disabled ? $('[data-edit]', d) : same)?.focus(); }
          else if (t.dataset.del) { const c = mine[+t.dataset.del]; if (await ask({ title: `Remove ${c.name}?`, message: 'It leaves your list of cities. Your visits and saved places there are kept, and you can add it back.', yes: 'Remove', danger: true }) && await saveOrder(mine.filter(x => x !== c))) { others = [...others, c]; draw(); } }
          else if (t.dataset.join) { const c = others.find(x => x.id === t.dataset.join); add(c.name, c.region, t); }
        });
        $('[data-add]', d).addEventListener('submit', e => {
          e.preventDefault();
          const name = $('#city-name', d).value.trim();
          if (!name) { say('Enter the name of the city.'); $('#city-name', d).focus(); return; }
          add(name, $('#city-region', d).value.trim(), $('[data-add] .pill', d));
        });
        draw();
      },
    });
    if (picked) return picked;
    return changed ? (mine.some(c => c.id === currentId) ? currentId : mine[0]?.id) : undefined;
  }

  // ── Add or edit a place ───────────────────────────────────
  // Lifts a sheet above the phone's keyboard, so what is pinned to its bottom edge stays in reach while typing.
  function aboveKeyboard(d) {
    const vv = window.visualViewport; if (!vv) return;
    const fit = () => {
      const under = vv.scale > 1.01 ? 0 : Math.max(0, Math.round(innerHeight - vv.height - vv.offsetTop));
      d.style.marginBottom = under > 60 ? under + 'px' : ''; d.style.maxHeight = under > 60 ? Math.max(200, vv.height - 8) + 'px' : '';
    };
    vv.addEventListener('resize', fit); vv.addEventListener('scroll', fit);
    d.addEventListener('close', () => { vv.removeEventListener('resize', fit); vv.removeEventListener('scroll', fit); });
  }
  // Short at first: the name, cuisine and area. The rest waits behind "More details"; the save button never leaves the screen.
  // Resolves to { id, name, location? } when saved (location = a new address of a place that was already in the guide),
  // or { deleted: true } when a place the person added was deleted.
  function placeSheet({ city, place = {}, name = '' }) {
    const v = k => escHtml(place[k] ?? '');
    const f = (k, label, opt = true, extra = '') => `<div class="f"><label for="ps-${k}">${label}${opt ? ' <i>optional</i>' : ''}</label><input class="g-input" id="ps-${k}" name="${k}" value="${k === 'name' && !place.id ? escHtml(name) : v(k)}" autocomplete="off" ${extra}></div>`;
    const MORE = ['address', 'phone', 'website', 'booking_url', 'menu_url', 'instagram'];
    let price = place.price_level || null;
    const open = !!place.id && (!!price || MORE.some(k => place[k]));
    return sheet({
      title: place.id ? 'Edit this place' : 'Add a place',
      body: `<form class="stack" style="gap:16px" novalidate><p class="muted">${place.id ? '' : `In ${escHtml(city.name)}. `}Only you${names.partner ? ` and ${escHtml(names.partner)}` : ''} can see places you add.</p>${f('name', 'Name', false, 'maxlength="120"')}<div class="f-row">${f('cuisine', 'Cuisine', true, 'maxlength="60"')}${f('neighborhood', 'Area', true, 'maxlength="60"')}</div>` +
        `<button type="button" class="link more-btn" data-details aria-expanded="${open}" aria-controls="ps-more"><span>More details</span>${icon('chevron-down', 18)}</button>` +
        `<div class="stack" style="gap:16px" id="ps-more"${open ? '' : ' hidden'}><p class="tiny">Address, price, phone and links. All optional.</p>${f('address', 'Address', true, 'maxlength="200"')}<div class="f"><span class="f-label" id="ps-price">Price <i>optional</i></span><div class="segmented" role="group" aria-labelledby="ps-price">${[1, 2, 3, 4].map(n => `<button type="button" data-price="${n}" aria-label="Price level ${n} of 4" aria-pressed="${price === n}">${'$'.repeat(n)}</button>`).join('')}</div></div><div class="f-row">${f('phone', 'Phone', true, 'type="tel" maxlength="30"')}${f('website', 'Website', true, 'type="url" inputmode="url" maxlength="300"')}</div>${f('booking_url', 'Reservation link', true, 'type="url" inputmode="url" maxlength="500" placeholder="https://"')}<div class="f-row">${f('menu_url', 'Menu link', true, 'type="url" inputmode="url" maxlength="500" placeholder="https://"')}${f('instagram', 'Instagram', true, 'maxlength="100" autocapitalize="none" placeholder="@name"')}</div></div>` +
        (place.id && place.mine ? `<button type="button" class="link danger" data-del style="align-self:flex-start">${icon('trash-2', 16)}Delete this place</button>` : '') +
        `<div class="sheet-foot"><p class="f-err" role="alert" hidden></p><button class="pill wide">${place.id ? 'Save' : 'Add place'}</button></div></form>`,
      mount: (d, close) => {
        const form = $('form', d), err = $('.f-err', d), more = $('#ps-more', d), toggle = $('[data-details]', d), del = $('[data-del]', d);
        d.classList.add('has-foot'); aboveKeyboard(d);
        const say = m => { err.textContent = m || ''; err.hidden = !m; };
        const show = on => { more.hidden = !on; toggle.setAttribute('aria-expanded', on); };
        d.addEventListener('click', e => {
          const b = e.target.closest('[data-price]'); if (!b) return;
          price = price === +b.dataset.price ? null : +b.dataset.price;
          $$('[data-price]', d).forEach(x => x.setAttribute('aria-pressed', +x.dataset.price === price));
        });
        toggle.addEventListener('click', () => { show(more.hidden); if (!more.hidden) more.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); });
        form.addEventListener('submit', async e => {
          e.preventDefault();
          const a = Object.fromEntries(['name', 'cuisine', 'neighborhood', ...MORE].map(k => [k, form.elements[k].value.trim()]));
          if (!a.name) { say('Enter the name of the place.'); form.elements.name.focus(); return; }
          if (a.website) { a.website = safeUrl(a.website); if (!a.website) { show(true); say('That website address does not look right.'); form.elements.website.focus(); return; } }
          const btn = $('.sheet-foot .pill', form); btn.disabled = true; say('');
          const { data, error } = await Api.call('place_save', { ...(place.id ? { id: place.id } : {}), city_id: city.id, price_level: price, ...a });
          btn.disabled = false;
          if (error) { if (MORE.some(k => a[k])) show(true); return say(errText(error)); } // the field it is about may be folded away
          close({ id: data.id, name: data.name || a.name, extra: data.new_location });
        });
        del?.addEventListener('click', async () => {
          const n = place.visits?.length || 0, goes = n ? `Its ${plural(n, 'visit')}, ratings and photos go too. ` : place.photos?.length ? 'Its photos go too. ' : '';
          if (!await ask({ title: `Delete ${place.name}?`, message: `${goes}This cannot be undone.`, yes: 'Delete', no: 'Keep it', danger: true })) return;
          del.disabled = true;
          const { error } = await Api.call('place_delete', { id: place.id });
          del.disabled = false;
          if (error) return say(errText(error));
          close({ deleted: true });
        });
        if (!place.id && !name) form.elements.name.focus();
      },
    }).then(async p => {
      if (!p?.extra) return p;
      const { extra, ...known } = p;
      if (!await ask({ title: `${p.name} is already in your guide`, message: `Is ${extra.name} another location of it?`, yes: 'Add location', no: 'No' })) return known;
      const { data, error } = await Api.call('location_save', { restaurant_id: p.id, ...extra });
      if (error) { showToast(errText(error), 'error'); return known; }
      showToast('Location added');
      return { ...known, location: data.id };
    });
  }

  // ── Add, edit or remove a location ────────────────────────
  // Resolves to { id, name }, { removed: true }, or undefined when closed.
  function locationSheet({ place, location = {} }) {
    const f = (k, label, opt, extra) => `<div class="f"><label for="ls-${k}">${label}${opt ? ' <i>optional</i>' : ''}</label><input class="g-input" id="ls-${k}" name="${k}" value="${escHtml(location[k] ?? '')}" autocomplete="off" ${extra}></div>`;
    return sheet({
      title: location.id ? 'Edit this location' : 'Add a location',
      body: `<form class="stack" style="gap:16px" novalidate><p class="muted">${location.id ? '' : `Another address of ${escHtml(place.name)}. `}Only you${names.partner ? ` and ${escHtml(names.partner)}` : ''} can see locations you add.</p>${f('name', 'Area', false, 'maxlength="80" placeholder="Winter Park"')}${f('address', 'Address', true, 'maxlength="200"')}${f('phone', 'Phone', true, 'type="tel" maxlength="30"')}${f('booking_url', 'Reservation link', true, 'type="url" inputmode="url" maxlength="500" placeholder="https://"')}<p class="f-err" role="alert" hidden></p><button class="pill wide">${location.id ? 'Save' : 'Add location'}</button>${location.id ? `<button type="button" class="link danger" data-rm style="align-self:center">${icon('trash-2', 18)}Remove this location</button>` : ''}</form>`,
      mount: (d, close) => {
        const form = $('form', d), err = $('.f-err', d), say = m => { err.textContent = m; err.hidden = false; };
        form.addEventListener('submit', async e => {
          e.preventDefault();
          const a = Object.fromEntries(['name', 'address', 'phone', 'booking_url'].map(k => [k, form.elements[k].value.trim()]));
          if (!a.name) { say('Enter the area, such as the neighborhood or street.'); form.elements.name.focus(); return; }
          const btn = $('.pill', form); btn.disabled = true;
          const { data, error } = await Api.call('location_save', { ...(location.id ? { id: location.id } : { restaurant_id: place.id }), ...a });
          btn.disabled = false;
          if (error) return say(errText(error));
          close({ id: data.id, name: a.name });
        });
        $('[data-rm]', d)?.addEventListener('click', async () => {
          if (!await ask({ title: `Remove ${location.name}?`, message: 'Visits there are kept, but they no longer say which location it was.', yes: 'Remove', no: 'Keep it', danger: true })) return;
          const { error } = await Api.call('location_remove', { id: location.id });
          if (error) return say(errText(error));
          close({ removed: true });
        });
        if (!location.id) form.elements.name.focus();
      },
    });
  }

  return { OCCASIONS, $, $$, params, setCity, idFromPath, first, names, people, setPeople, award, about, plural, day, date, today, sizeOf, safeUrl, errText, scores, scoreWords, wantBtn, placeRow, wireWants, hero, back, noteBy, enteredBy, againWords, backWords, skeleton, fail, sheet, ask, viewer, pickPhotos, toJpeg, upload, citySheet, placeSheet, locationSheet };
})();
