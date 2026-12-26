// ============================================================
// TAB - restaurant page extras.
// PlacePicks: what to order again and what to skip, from both people's dish ratings.
// PlaceCard:  one place as a JPG, drawn on the phone with canvas (js/share-image.js). Nothing is uploaded.
// Depends on: js/share-list.js and js/share-image.js (PlaceCard only).
// ============================================================
const PlacePicks = (() => {
  const GOOD = 8, BAD = 4;
  // dishes = place_get's list: each has the latest rating of each person. Order again = everyone who rated it gave 8 or more.
  // Skip = someone gave 4 or less and nobody gave 8 or more (a dish one of them loved is not one to skip). Best first, worst first.
  function of(dishes, partner = true) {
    const again = [], skip = [];
    for (const d of dishes || []) {
      const scores = { me: d.rating?.me?.score ?? null, partner: partner ? d.rating?.partner?.score ?? null : null };
      const said = Object.values(scores).filter(n => n != null).map(Number);
      if (!said.length) continue;
      const low = Math.min(...said), row = { name: d.name, scores, low, mean: said.reduce((a, b) => a + b, 0) / said.length };
      if (low <= BAD) { if (Math.max(...said) < GOOD) skip.push(row); } else if (low >= GOOD) again.push(row);
    }
    again.sort((a, b) => b.mean - a.mean); skip.sort((a, b) => a.low - b.low || a.mean - b.mean);
    return { again: again.map(out), skip: skip.map(out) };
  }
  const out = ({ name, scores }) => ({ name, scores });
  return { of };
})();

const PlaceCard = (() => {
  const W = 1080, H = 1350, TOP = 790, PAD = 64;

  // Only what may be on the picture. Notes, private or not, are left out here, so they cannot end up on it.
  function dataOf(p, names) {
    const by = [names.me === 'You' ? 'Me' : names.me, names.partner].filter(Boolean);
    const pair = r => ({ a: r?.me?.score ?? null, b: names.partner ? r?.partner?.score ?? null : null });
    return {
      by, name: p.name, about: [p.cuisine, p.neighborhood].filter(Boolean).join(', '), michelin: p.michelin || null, photo_url: p.photo_url || null,
      scores: pair(p.rating), dishes: (p.dishes || []).map(d => ({ name: d.name, scores: pair(d.rating) })), blurb: p.blurb || '', want: !!(p.want?.me || p.want?.partner),
    };
  }
  const fileName = name => (String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 50) || 'place') + '.jpg';

  // A copy the page loaded without permission to reuse it cannot be drawn: ask for a fresh one then.
  async function photo(url) {
    const img = url && await ShareDraw.photo(url);
    if (img || !url) return img;
    try {
      const r = await fetch(url, { mode: 'cors', credentials: 'omit', cache: 'reload' }); if (!r.ok) return null;
      const own = URL.createObjectURL(await r.blob()), again = await ShareDraw.photo(own);
      URL.revokeObjectURL(own); return again;
    } catch { return null; }
  }

  async function make(p, names) {
    const D = ShareDraw, C = D.C, v = dataOf(p, names), award = ShareList.meta({ michelin: v.michelin });
    const best = ShareList.pick(v), top = best && v.dishes.find(d => best === ShareList.pick({ dishes: [d] })), said = ShareList.said(v, v.scores);
    await D.fonts(D.words(v) + award + best + 'Rated out of 10 Want to try tab…');
    const img = await photo(v.photo_url), { el, ctx } = D.canvas(W, H), w = W - PAD * 2;

    // Top: the photo (or the initial) with the name on it.
    const name = D.fit(ctx, v.name, w, 2, [168, 144, 122, 104, 88, 74]), lh = name.size * .92;
    const lines = [[v.about, D.font(500, 38), img ? C.white : C.soft], [award, D.font(600, 34), img ? C.glow : C.gold]].filter(l => l[0]);
    const textH = name.lines.length * lh + lines.length * 52 + name.size * .28 + 40;
    if (img) { D.cover(ctx, img, 0, 0, W, TOP); D.shade(ctx, 0, 0, W, TOP, 0, [[0, .12], [Math.max(.05, 1 - (textH + 190) / TOP), .05], [Math.max(.1, 1 - textH / TOP), .66], [1, .93]]); }
    else D.initial(ctx, v.name, 0, 0, W, TOP, 0, Math.min(620, (TOP - textH) * .95), (TOP - textH) / 2 + 24);
    let y = TOP - 44;
    for (const [text, font, color] of [...lines].reverse()) { ctx.font = font; ctx.fillStyle = color; ctx.fillText(D.wrap(ctx, text, w, 1).lines[0], PAD, y); y -= 52; }
    ctx.font = D.font(600, name.size, true); ctx.fillStyle = img ? C.white : C.ink; y -= name.size * .28 - 8;
    for (const line of [...name.lines].reverse()) { ctx.fillText(line, PAD, y); y -= lh; }

    // Below: what each of them gave it, then the dish to get.
    y = TOP + 56;
    if (said.length) {
      const gap = 48, col = said.length > 1 ? (w - gap) / 2 : w;
      said.forEach((s, i) => {
        const x = PAD + i * (col + gap); ctx.fillStyle = s.i ? C.teal : C.gold;
        ctx.fillRect(x, y, col, 6);
        ctx.font = D.font(600, 210, true); const n = String(Number(s.n)), nw = ctx.measureText(n).width; ctx.fillText(n, x - 4, y + 172);
        ctx.fillStyle = C.ink; ctx.font = D.font(600, 40); ctx.fillText(D.wrap(ctx, s.who, col - nw - 24, 1).lines[0] || '', x + nw + 20, y + 172);
      });
      y += 290;
    } else {
      const say = v.blurb || (v.want ? 'Want to try' : '');
      if (say) { const t = D.fit(ctx, say, w, 4, [70, 60, 52]); ctx.fillStyle = C.ink; y += t.size * .8; for (const line of t.lines) { ctx.fillText(line, PAD, y); y += t.size * 1.12; } }
    }
    if (best) {
      const t = D.fit(ctx, best, w, 2, [76, 66, 56]); ctx.fillStyle = C.ink;
      for (const line of t.lines) { ctx.fillText(line, PAD, y + 20); y += t.size; }
      ctx.font = D.font(500, 32); ctx.fillStyle = C.soft; ctx.fillText(ShareList.said(v, top.scores).map(s => `${s.who} ${s.n}`).join(', '), PAD, y + 8);
    }
    ctx.fillStyle = C.gold; ctx.font = D.font(600, 46, true); ctx.textAlign = 'right'; ctx.fillText('tab', W - PAD, H - 52);
    if (said.length) { ctx.textAlign = 'left'; ctx.fillStyle = C.soft; ctx.font = D.font(500, 28); ctx.fillText('Rated out of 10', PAD, H - 52); }
    return D.jpeg(el, .92);
  }
  return { make, dataOf, fileName };
})();
