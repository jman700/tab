// ============================================================
// TAB - draws a shared list as a US Letter PDF, on the phone. Each page is a picture with the same words behind it
// as hidden text, so the file can be searched and copied from.
// SharePdf.make(view) -> Blob. SharePdf.write(pages, title) is the plain file writer (tested in tests/share-pdf.test.mjs).
// Depends on: js/share-list.js, js/share-image.js (ShareDraw).
// ============================================================
const SharePdf = (() => {
  // ── The file ──────────────────────────────────────────────
  const PT = .75; // page is laid out at 816 x 1056 (96 per inch); PDF counts 72 per inch
  const CP1252 = { '€': 128, '‚': 130, 'ƒ': 131, '„': 132, '…': 133, '†': 134, 'ˆ': 136, '‰': 137, 'Š': 138, '‹': 139, 'Œ': 140, 'Ž': 142, '‘': 145, '’': 146, '“': 147, '”': 148, '•': 149, '–': 150, '—': 151, '˜': 152, '™': 153, 'š': 154, '›': 155, 'œ': 156, 'ž': 158, 'Ÿ': 159 };
  const hex = (n, w = 2) => n.toString(16).toUpperCase().padStart(w, '0');
  const code = ch => { const c = ch.codePointAt(0); return CP1252[ch] ?? ((c >= 32 && c < 127) || (c >= 160 && c < 256) ? c : null); };
  const winAnsi = s => [...s].map(ch => { const c = code(ch) ?? code(ch.normalize('NFD')[0]) ?? 63; return hex(c); }).join('');
  const utf16 = s => { let o = 'FEFF'; for (let i = 0; i < s.length; i++) o += hex(s.charCodeAt(i), 4); return o; };
  const f = n => String(Math.round(n * 100) / 100);

  // pages = [{ jpeg: Uint8Array, w, h, text: [{ s, x, y, size }] }] with w/h in pixels and text in page units.
  function write(pages, title = '') {
    const parts = [], at = [0]; let size = 0; const enc = new TextEncoder();
    const put = x => { const b = typeof x === 'string' ? enc.encode(x) : x; parts.push(b); size += b.length; };
    const obj = (body, stream) => { at.push(size); put(`${at.length - 1} 0 obj\n${body}\n`); if (stream) { put('stream\n'); put(stream); put('\nendstream\n'); } put('endobj\n'); };
    put('%PDF-1.4\n'); put(new Uint8Array([37, 226, 227, 207, 211, 10]));
    obj('<< /Type /Catalog /Pages 2 0 R /ViewerPreferences << /DisplayDocTitle true >> >>');
    obj(`<< /Type /Pages /Count ${pages.length} /MediaBox [0 0 612 792] /Kids [${pages.map((_, i) => `${5 + i * 3} 0 R`).join(' ')}] >>`);
    obj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>');
    obj(`<< /Title <${utf16(title)}> /Producer (Tab) >>`);
    pages.forEach((p, i) => {
      const n = 5 + i * 3;
      const words = enc.encode(`q 612 0 0 792 0 0 cm /Im0 Do Q\nBT 3 Tr\n${p.text.map(t => `/F1 ${f(t.size * PT)} Tf 1 0 0 1 ${f(t.x * PT)} ${f(792 - t.y * PT)} Tm <${winAnsi(t.s)}> Tj`).join('\n')}\nET`);
      obj(`<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /CropBox [0 0 612 792] /Resources << /XObject << /Im0 ${n + 1} 0 R >> /Font << /F1 3 0 R >> >> /Contents ${n + 2} 0 R >>`);
      obj(`<< /Type /XObject /Subtype /Image /Width ${p.w} /Height ${p.h} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${p.jpeg.length} >>`, p.jpeg);
      obj(`<< /Length ${words.length} >>`, words);
    });
    const start = size;
    put(`xref\n0 ${at.length}\n0000000000 65535 f \n${at.slice(1).map(o => String(o).padStart(10, '0') + ' 00000 n \n').join('')}trailer\n<< /Size ${at.length} /Root 1 0 R /Info 4 0 R >>\nstartxref\n${start}\n%%EOF\n`);
    const out = new Uint8Array(size); let o = 0;
    for (const b of parts) { out.set(b, o); o += b.length; }
    return out;
  }

  // ── The pages ─────────────────────────────────────────────
  const W = 816, H = 1056, PAD = 40, COL = 32, ROW = 26, FOOT = 1014, SCALE = 2.5;

  // Works out a card's words once; draw(y, imgH) paints it. h = height without the photo.
  function card(ctx, view, p, w) {
    const D = ShareDraw, C = D.C, rows = [], person = i => i ? C.teal : C.gold;
    const said = ShareList.said(view, p.scores), want = !said.length && p.status === 'want';
    const line = (runs, h, gap = 0) => rows.push({ runs, h, gap });
    ctx.font = D.font(600, 13);
    let right = want ? ctx.measureText('Want to try').width : 0;
    const marks = said.map(s => { ctx.font = D.font(600, 32, true); const n = ctx.measureText(s.n).width; ctx.font = D.font(600, 13); const who = D.wrap(ctx, s.who, 90, 1).lines[0] || ''; const m = { ...s, who, nw: n, w: n + 6 + ctx.measureText(who).width }; right += m.w; return m; });
    right += Math.max(0, marks.length - 1) * 18;
    const name = D.fit(ctx, p.name, w - right - 20, 2, [34, 30, 26, 22]);
    name.lines.forEach((s, i) => {
      const runs = [{ s, x: 0, font: D.font(600, name.size, true), size: name.size, color: C.ink }];
      if (i === name.lines.length - 1) {
        let x = w - right;
        for (const m of marks) { runs.push({ s: String(m.n), x, font: D.font(600, 32, true), size: 32, color: person(m.i) }, { s: m.who, x: x + m.nw + 6, font: D.font(600, 13), size: 13, color: person(m.i) }); x += m.w + 18; }
        if (want) runs.push({ s: 'Want to try', x, font: D.font(600, 13), size: 13, color: C.gold });
      }
      line(runs, i || name.lines.length === 1 ? Math.max(30, name.size * .95) : name.size * .95);
    });
    const block = (text, f, size, color, h, max, gap, by) => {
      if (!text) return;
      ctx.font = f; const { lines } = D.wrap(ctx, text, w, max);
      lines.forEach((s, i) => line([{ s, x: 0, font: f, size, color }], h, i ? 0 : gap));
      if (!by) return;
      // The writer's name follows the last word, or drops to its own line.
      ctx.font = f; const end = ctx.measureText(lines[lines.length - 1]).width + 6, bf = D.font(600, 13);
      ctx.font = bf; const who = D.wrap(ctx, by, w, 1).lines[0], run = x => ({ s: who, x, font: bf, size: 13, color: person(by === view.by[0] ? 0 : 1) });
      if (end + ctx.measureText(who).width <= w) rows[rows.length - 1].runs.push(run(end)); else line([run(0)], 20);
    };
    block(ShareList.meta(p), D.font(400, 14), 14, C.soft, 20, 2, 6);
    p.notes.forEach(n => block(n.text, D.font(500, 20, true), 20, C.ink, 25, 5, 8, n.by));
    block(ShareList.dishLine(view, p), D.font(400, 14), 14, C.soft, 20, 6, 9);
    p.dishes.flatMap(d => d.notes.map(n => ({ ...n, text: `${d.name}: ${n.text}` }))).slice(0, 5).forEach(n => block(n.text, D.font(400, 14), 14, C.soft, 20, 2, 5, n.by));
    return { p, w, rows, h: rows.reduce((s, r) => s + r.h + r.gap, 0) };
  }

  function drawCard(ctx, text, c, img, tiles, x, y, imgH) {
    const D = ShareDraw;
    if (tiles) { if (img) D.cover(ctx, img, x, y, c.w, imgH, 12); else D.initial(ctx, c.p.name, x, y, c.w, imgH, 12, imgH * .6); y += imgH + 10; }
    else { ctx.fillStyle = D.C.line; ctx.fillRect(x, y, c.w, 1); y += 14; }
    for (const r of c.rows) {
      y += r.gap + r.h;
      for (const t of r.runs) { ctx.font = t.font; ctx.fillStyle = t.color; ctx.fillText(t.s, x + t.x, y - 6); text.push({ s: t.s, x: x + t.x, y: y - 6, size: t.size }); }
    }
  }

  function drawHero(ctx, text, view, img) {
    const D = ShareDraw, C = D.C, h = img ? 330 : 270;
    if (img) { D.cover(ctx, img, 0, 0, W, h); D.shade(ctx, 0, 0, W, h, 0, [[0, .5], [.3, .05], [.42, .12], [.72, .74], [1, .92]]); }
    else { ctx.fillStyle = C.panel; ctx.fillRect(0, 0, W, h); }
    const month = new Date().toLocaleDateString('en-US', { month: 'long', year: 'numeric' });
    ctx.font = D.font(500, 18);
    const by = D.wrap(ctx, `${ShareList.byline(view)}, ${month}`, W - PAD * 2, 1).lines[0];
    ctx.fillStyle = img ? C.white : C.gold; ctx.fillText(by, PAD, h - 32); text.push({ s: by, x: PAD, y: h - 32, size: 18 });
    const t = D.fit(ctx, view.title, W - PAD * 2, 2, [92, 80, 70, 60, 50]);
    ctx.font = D.font(600, t.size, true); ctx.fillStyle = img ? C.white : C.ink;
    let y = h - 78 - (t.lines.length - 1) * t.size * .86;
    for (const s of t.lines) { ctx.fillText(s, PAD, y); text.push({ s, x: PAD, y, size: t.size }); y += t.size * .86; }
    return h + 30;
  }

  // Rows of two; photos stretch or shrink a little so pages end evenly.
  function paginate(cards, tiles, firstTop) {
    const rows = []; for (let i = 0; i < cards.length; i += 2) rows.push({ cards: cards.slice(i, i + 2), h: Math.max(...cards.slice(i, i + 2).map(c => c.h)) });
    const least = tiles ? 120 : 14, extra = tiles ? 10 : 0, pages = [];
    while (rows.length || !pages.length) {
      const top = pages.length ? 44 : firstTop, room = FOOT - top, take = []; let used = 0;
      while (rows.length && (!take.length || used + ROW + rows[0].h + least + extra <= room)) { used += (take.length ? ROW : 0) + rows[0].h + least + extra; take.push(rows.shift()); }
      const spare = take.length ? (room - used) / take.length : 0;
      pages.push({ top, rows: take, img: tiles ? Math.max(60, least + Math.min(rows.length ? 150 : 50, spare)) : 0 });
    }
    return pages;
  }

  async function make(view, onStep = () => {}) {
    const D = ShareDraw;
    await D.fonts(D.words(view) + new Date().toLocaleDateString('en-US', { month: 'long' }));
    const tiles = ShareList.hasPhotos(view), one = view.places.length === 1;
    const { ctx: ruler } = D.canvas(1, 1), hero = await D.photo(ShareList.hero(view));
    const cards = view.places.map(p => card(ruler, view, p, one ? W - PAD * 2 : (W - PAD * 2 - COL) / 2));
    const pages = paginate(cards, tiles, (hero ? 330 : 270) + 30), done = [];
    if (one && tiles) pages[0].img = Math.max(60, Math.min(400, FOOT - pages[0].top - cards[0].h - 10));
    for (const [i, pg] of pages.entries()) {
      onStep(i + 1, pages.length);
      const { el, ctx } = D.canvas(W, H, SCALE), w = el.width, h = el.height, text = [];
      if (!i) drawHero(ctx, text, view, hero);
      const list = pg.rows.flatMap(r => r.cards), imgs = tiles ? await Promise.all(list.map(c => D.photo(c.p.photo_url))) : [];
      let y = pg.top;
      for (const r of pg.rows) {
        r.cards.forEach((c, k) => drawCard(ctx, text, c, imgs[list.indexOf(c)], tiles, PAD + k * (c.w + COL), y, pg.img));
        y += (tiles ? pg.img + 10 : 14) + r.h + ROW;
      }
      if (pages.length > 1) { const s = `Page ${i + 1} of ${pages.length}`; ctx.font = D.font(500, 12); ctx.fillStyle = D.C.soft; ctx.fillText(s, PAD, 1036); text.push({ s, x: PAD, y: 1036, size: 12 }); }
      done.push({ jpeg: new Uint8Array(await (await D.jpeg(el, .86)).arrayBuffer()), w, h, text });
    }
    return new Blob([write(done, view.title)], { type: 'application/pdf' });
  }
  return { make, write };
})();
if (typeof module !== 'undefined') module.exports = SharePdf;
