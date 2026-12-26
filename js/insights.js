// ============================================================
// TAB - pieces shared by the guide home, /insights and /review: the taste match circles, the bar chart, money, and the
// summary picture of a year (drawn on the phone; nothing is uploaded).
// Depends on: utils.js, ui.js, guide.js. The picture also needs share-image.js (ShareDraw).
// ============================================================
const Insights = (() => {
  const { names, plural } = G;
  const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;
  const MONTH = ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December'];
  const pair = d => d.partner ? `${G.first(d.me.name)} and ${G.first(d.partner.name)}` : G.first(d.me.name);
  const setNames = d => { names.me = G.first(d.me.name); names.partner = d.partner ? G.first(d.partner.name) : null; };

  // The favorite of two people is a place they both scored: the best loved one of those goes first, when there is one.
  function sharedFirst(items) {
    const i = items.findIndex(({ scores: s }) => s.me != null && s.partner != null && s.me + s.partner >= 16);
    return i > 0 ? [items[i], ...items.slice(0, i), ...items.slice(i + 1)] : items;
  }

  // Whole amounts from 100 up, cents below.
  function money(n, code) {
    try { return new Intl.NumberFormat('en-US', { style: 'currency', currency: code, ...(n >= 100 || n % 1 === 0 ? { maximumFractionDigits: 0, minimumFractionDigits: 0 } : {}) }).format(n); } catch { return fmtCurrency(n, code); }
  }

  // ── Taste match ───────────────────────────────────────────
  // One circle each, in their colours. The more they agree, the more the circles overlap: at 100 they are one.
  function circles(percent, cls = '') {
    const apart = percent == null ? 108 : 100 - percent;
    return `<span class="venn ${cls}" aria-hidden="true"><svg viewBox="0 0 220 112"><circle class="v-me" cx="110" cy="56" r="52" style="--x:${-apart / 2}px"/><circle class="v-partner" cx="110" cy="56" r="52" style="--x:${apart / 2}px"/></svg>${percent == null ? '' : `<b>${percent}<i>%</i></b>`}</span>`;
  }
  const matchWords = p => p >= 90 ? 'You two share one palate' : p >= 80 ? 'You agree on most things' : p >= 65 ? 'Close, with a few arguments' : p >= 50 ? 'You agree about half the time' : 'You like very different things';
  const moreWords = m => `Rate ${plural(m.needed - m.shared, 'more place or dish', 'more places or dishes')} together to see it.`;
  function matchCard(d) {
    if (!d.visits) return '';
    if (!d.match) return `<a class="match-card" href="/insights"><span class="match-ic">${icon('wallet', 24)}</span><span class="row-body"><b class="row-name">Your numbers</b><span class="small muted">What you spend, and your year in review</span></span>${icon('chevron-right', 22)}</a>`;
    const m = d.match;
    return `<a class="match-card" href="/insights">${circles(m.percent, 'small')}<span class="row-body"><b class="row-name">Taste match</b><span class="small muted">${m.percent == null ? escHtml(moreWords(m)) : matchWords(m.percent)}</span></span>${icon('chevron-right', 22)}</a>`;
  }
  // The circles slide in from the sides, once.
  function slideIn(root) {
    if (calm() || !Element.prototype.animate) return;
    for (const c of root.querySelectorAll('.venn circle')) c.animate([{ transform: `translateX(${c.matches('.v-me') ? -62 : 62}px)`, opacity: 0 }, { transform: getComputedStyle(c).transform, opacity: 1 }], { duration: 1100, easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'backwards' });
    for (const b of root.querySelectorAll('.venn b')) b.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 400, delay: 550, fill: 'backwards' });
  }

  // ── Bars ──────────────────────────────────────────────────
  // rows = [{ short, label, value, text, note? }]. One bar is always picked; its amount is written above. Tap, point or use the keyboard.
  function chart(rows, name, start = rows.findLastIndex(r => r.value > 0)) {
    const max = Math.max(...rows.map(r => r.value), 0) || 1;
    const line = r => [r.label, r.note].filter(Boolean).join(', ');
    const bars = rows.map((r, i) => `<button type="button" data-bar="${i}" data-text="${escHtml(r.text)}" data-note="${escHtml(line(r))}" aria-label="${escHtml(`${r.text}, ${line(r)}`)}"${i === start ? ' aria-current="true"' : ''}><span class="bar-room"><i style="height:${r.value ? Math.max(3, r.value / max * 100).toFixed(1) : 0}%"></i></span><span aria-hidden="true">${escHtml(r.short)}</span></button>`).join('');
    const on = rows[start] || rows[0];
    return `<div class="chart" role="group" aria-label="${escHtml(name)}"><p class="chart-read" aria-live="polite"><b>${escHtml(on.text)}</b><span>${escHtml(line(on))}</span></p><div class="chart-bars">${bars}</div></div>`;
  }
  function wireCharts(root) {
    const pick = b => {
      const c = b.closest('.chart'); if (b.getAttribute('aria-current')) return;
      c.querySelector('[aria-current]')?.removeAttribute('aria-current'); b.setAttribute('aria-current', 'true');
      c.querySelector('.chart-read b').textContent = b.dataset.text; c.querySelector('.chart-read span').textContent = b.dataset.note;
    };
    for (const type of ['click', 'focusin', 'pointerover']) root.addEventListener(type, e => { const b = e.target.closest?.('[data-bar]'); if (b && (type !== 'pointerover' || e.pointerType === 'mouse')) pick(b); });
  }
  function growBars(root) {
    if (calm() || !Element.prototype.animate) return;
    root.querySelectorAll('.bar-room i').forEach((b, i) => b.animate([{ scale: '1 0' }, { scale: '1 1' }], { duration: 650, delay: 120 + i * 28, easing: 'cubic-bezier(.22, 1, .36, 1)', fill: 'backwards' }));
  }
  const monthRow = (ym, value, text, visits) => { const [y, m] = ym.split('-').map(Number); return { short: MONTH[m - 1][0], label: `${MONTH[m - 1]} ${y}`, value, text, note: visits ? plural(visits, 'visit') : 'no visits' }; };

  // One place or dish with both scores.
  const itemRow = (i, small = '') => `<a class="row" href="/place/${encodeURIComponent(i.restaurant_id)}">${photoTile(i.photo_url, i.dish || i.restaurant)}<span class="row-body">${small ? `<span class="row-award">${escHtml(small)}</span>` : ''}<span class="row-name">${escHtml(i.dish || i.restaurant)}</span>${i.dish ? `<span class="small muted">at ${escHtml(i.restaurant)}</span>` : i.cuisine ? `<span class="small muted">${escHtml(i.cuisine)}</span>` : ''}${G.scores(i.scores)}</span></a>`;

  // ── The year as one tall picture ──────────────────────────
  // Always the light look. What was spent is only drawn when asked for; notes and dates are never in the data.
  async function picture(d, { spent = false } = {}) {
    const D = ShareDraw, C = D.C, W = 1080, PAD = 72, IN = W - PAD * 2, title = pair(d);
    await D.fonts(D.words(d) + title + 'Our year at the table places visits new to us date nights Favorite restaurants dishes Taste match % Busiest month Made with Tab ' + MONTH.join(''));
    const star = d.top_places.find(p => p.photo_url), img = await D.photo(star?.photo_url), us = !!d.partner;
    const { el, ctx } = D.canvas(W, 3400);
    const say = (text, x, y, font, color, align = 'left') => { ctx.font = font; ctx.fillStyle = color; ctx.textAlign = align; ctx.fillText(text, x, y); };
    const rule = y => { ctx.fillStyle = 'rgba(184,135,42,.45)'; ctx.fillRect(PAD, y, IN, 2); };

    // Top: the best place of the year
    const TOP = 820;
    if (img) { D.cover(ctx, img, 0, 0, W, TOP); D.shade(ctx, 0, 0, W, TOP, 0, [[0, .35], [.35, .08], [.62, .55], [1, .92]]); }
    else {
      const g = ctx.createLinearGradient(0, 0, W, TOP); g.addColorStop(0, '#FBF6EA'); g.addColorStop(1, '#EBDCBD'); ctx.fillStyle = g; ctx.fillRect(0, 0, W, TOP);
      const glow = ctx.createRadialGradient(W * .88, 60, 0, W * .88, 60, 760); glow.addColorStop(0, '#F0D9AC'); glow.addColorStop(1, 'rgba(240,217,172,0)'); ctx.fillStyle = glow; ctx.fillRect(0, 0, W, TOP);
    }
    const ink = img ? C.white : C.ink;
    say(String(d.year), PAD - 10, TOP - 192, D.font(600, 330, true), ink);
    const who = D.fit(ctx, title, IN, 1, [76, 64, 54, 44]);
    say(who.lines[0], PAD, TOP - 98, D.font(600, who.size, true), ink);
    say(us ? 'Our year at the table' : 'My year at the table', PAD, TOP - 48, D.font(500, 32), img ? C.glow : C.gold);

    // Counts
    let y = TOP + 170;
    const counts = [[d.places, d.places === 1 ? 'place' : 'places'], [d.visits, d.visits === 1 ? 'visit' : 'visits'], [d.new_places, us ? 'new to us' : 'new to me'], ...(d.date_nights ? [[d.date_nights, d.date_nights === 1 ? 'date night' : 'date nights']] : [])];
    counts.forEach(([n, label], i) => { const x = PAD + i * IN / counts.length; say(String(n), x, y, D.font(600, 140, true), C.ink); say(label, x, y + 50, D.font(500, 30), C.soft); });
    y += 112;

    const list = (head, items) => {
      if (!items.length) return;
      rule(y); y += 84; say(head, PAD, y, D.font(600, 54, true), C.ink);
      const X = [W - PAD - 130, W - PAD];
      if (us) { ctx.font = D.font(700, 26); say(D.wrap(ctx, names.me, 118, 1).lines[0], X[0], y, D.font(700, 26), C.gold, 'right'); say(D.wrap(ctx, names.partner, 118, 1).lines[0], X[1], y, D.font(700, 26), C.teal, 'right'); }
      y += 26;
      for (const i of items) {
        y += 66;
        const room = IN - (us ? 300 : 150);
        ctx.font = D.font(600, 48, true); say(D.wrap(ctx, i.dish || i.restaurant, room, 1).lines[0], PAD, y, ctx.font, C.ink);
        if (i.dish) { ctx.font = D.font(500, 26); y += 38; say(D.wrap(ctx, `at ${i.restaurant}`, room, 1).lines[0], PAD, y, ctx.font, C.soft); }
        const at = i.dish ? y - 16 : y;
        if (us) { if (i.scores.me != null) say(String(i.scores.me), X[0], at, D.font(600, 60, true), C.gold, 'right'); if (i.scores.partner != null) say(String(i.scores.partner), X[1], at, D.font(600, 60, true), C.teal, 'right'); }
        else if (i.scores.me != null) say(String(i.scores.me), X[1], at, D.font(600, 60, true), C.gold, 'right');
        y += 14;
      }
      y += 46;
    };
    list(us ? 'Our favorite restaurants' : 'My favorite restaurants', d.top_places.slice(0, 5));
    list(us ? 'Our favorite dishes' : 'My favorite dishes', d.top_dishes.slice(0, 3));

    // Facts, two to a row
    const facts = [];
    if (d.cuisine) facts.push(['Favorite cuisine', d.cuisine.name]);
    if (d.busiest) facts.push(['Busiest month', MONTH[d.busiest.month - 1]]);
    const gap = gapOf(d);
    if (gap >= 2) facts.push(['Biggest argument', d.disagreement.dish || d.disagreement.restaurant]);
    if (spent && d.spent.length) facts.push(['Spent', d.spent.slice(0, 3).map(s => money(s.total, s.currency)).join(' and ')]);
    for (let i = 0; i < facts.length; i += 2) {
      if (!i) { rule(y); y += 20; }
      const row = facts.slice(i, i + 2), w = row.length > 1 ? IN / 2 - 24 : IN; let tall = 0;
      row.forEach(([label, text], j) => {
        const x = PAD + j * IN / 2; say(label, x, y + 52, D.font(500, 28), C.soft);
        const f = D.fit(ctx, text, w, 2, [60, 52, 44]);
        f.lines.forEach((l, k) => say(l, x, y + 112 + k * f.size, D.font(600, f.size, true), C.ink));
        tall = Math.max(tall, 150 + (f.lines.length - 1) * f.size);
      });
      y += tall;
    }
    if (facts.length) y += 24;

    if (d.match?.percent != null) {
      rule(y); y += 60;
      const r = 150, apart = r * 2 * (1 - d.match.percent / 100) * .96, cx = PAD + r + 78, cy = y + r;
      ctx.save(); ctx.globalCompositeOperation = 'multiply';
      for (const [x, color] of [[cx - apart / 2, 'rgba(184,135,42,.42)'], [cx + apart / 2, 'rgba(31,111,120,.38)']]) { ctx.fillStyle = color; ctx.beginPath(); ctx.arc(x, cy, r, 0, Math.PI * 2); ctx.fill(); }
      ctx.restore();
      say(`${d.match.percent}%`, cx, cy + 36, D.font(600, 110, true), C.ink, 'center');
      const x = PAD + 500, f = D.fit(ctx, matchWords(d.match.percent).replace(/^You two/, 'We').replace(/^You/, 'We'), W - PAD - x, 3, [56, 48]);
      say('Taste match', x, cy - 62, D.font(500, 30), C.gold);
      f.lines.forEach((l, k) => say(l, x, cy + k * f.size, D.font(600, f.size, true), C.ink));
      y += r * 2 + 64;
    }
    rule(y); y += 66; say('Made with Tab', W / 2, y, D.font(600, 28), C.gold, 'center'); y += 48;

    const out = D.canvas(W, Math.ceil(y)); out.ctx.drawImage(el, 0, 0); el.width = el.height = 0;
    return await D.jpeg(out.el, .9);
  }
  const gapOf = d => d.disagreement ? Math.abs(d.disagreement.scores.me - d.disagreement.scores.partner) : 0;

  return { MONTH, pair, setNames, sharedFirst, money, circles, matchWords, moreWords, matchCard, slideIn, chart, wireCharts, growBars, monthRow, itemRow, picture, gapOf, calm };
})();
