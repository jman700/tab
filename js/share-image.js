// ============================================================
// TAB - draws a shared list as JPG pictures, on the phone, with canvas. Nothing is uploaded.
// ShareDraw = small canvas helpers (also used by js/share-pdf.js). ShareImage.make(view) -> { blobs, left }.
// These pictures always use the light look, whatever the theme of the person sending them.
// Depends on: js/share-list.js.
// ============================================================
const ShareDraw = (() => {
  const C = { bg: '#F6F5F0', ink: '#0C0C0A', soft: '#4A4A42', gold: '#8A6418', teal: '#1F6F78', panel: '#F3EAD8', line: '#C8C7BC', white: '#FFFFFF', glow: '#FFE1A3' };
  const DISPLAY = "'Cormorant Lining', 'Cormorant Garamond', Georgia, serif", BODY = "'DM Sans', system-ui, sans-serif";
  const font = (weight, size, display) => `${weight} ${size}px ${display ? DISPLAY : BODY}`;

  // Fonts arrive in pieces by alphabet: ask for the pieces these exact words need.
  async function fonts(words) {
    if (!document.fonts) return;
    const text = [...new Set(words + '0123456789 $,.()')].join('');
    await Promise.all([font(600, 40, true), font(500, 40, true), font(500, 20), font(600, 20), font(700, 20)].map(f => document.fonts.load(f, text).catch(() => {})));
    await document.fonts.ready;
  }
  // Resolves to null when a photo cannot be read; the caller draws the initial instead.
  function photo(url) {
    if (!url) return Promise.resolve(null);
    return new Promise(done => {
      const img = new Image(), late = setTimeout(() => done(null), 15000);
      img.crossOrigin = 'anonymous';
      img.onload = () => { clearTimeout(late); done(img.naturalWidth ? img : null); };
      img.onerror = () => { clearTimeout(late); done(null); };
      img.src = url;
    });
  }
  function canvas(w, h, scale = 1) {
    const el = document.createElement('canvas'); el.width = Math.round(w * scale); el.height = Math.round(h * scale);
    const ctx = el.getContext('2d'); if (!ctx) throw new Error('no canvas');
    ctx.scale(scale, scale); ctx.fillStyle = C.bg; ctx.fillRect(0, 0, w, h); ctx.imageSmoothingQuality = 'high';
    return { el, ctx };
  }
  // Frees the memory straight away: phones allow only so much canvas.
  const jpeg = (el, q) => new Promise((ok, no) => el.toBlob(b => { el.width = el.height = 0; b ? ok(b) : no(new Error('could not make the picture')); }, 'image/jpeg', q));

  // Word wrap; a word wider than the line is broken. Past `max` lines the last one ends in "...".
  function wrap(ctx, text, width, max = 99) {
    const out = []; let line = '', broke = false;
    for (let word of String(text).trim().split(/\s+/)) {
      if (line && ctx.measureText(`${line} ${word}`).width > width) { out.push(line); line = ''; }
      while (!line && ctx.measureText(word).width > width && word.length > 1) {
        const ch = [...word]; let n = ch.length - 1;
        while (n > 1 && ctx.measureText(ch.slice(0, n).join('')).width > width) n--;
        out.push(ch.slice(0, n).join('')); word = ch.slice(n).join(''); broke = true;
      }
      line = line ? `${line} ${word}` : word;
    }
    if (line) out.push(line);
    const cut = out.length > max;
    if (cut) {
      out.length = max; let last = out[max - 1];
      while (last && ctx.measureText(last + '…').width > width) last = last.slice(0, -1);
      out[max - 1] = last.replace(/[\s,.]+$/, '') + '…';
    }
    return { lines: out, tight: cut || broke };
  }
  // Largest of `sizes` that fits in `max` lines without cutting anything.
  function fit(ctx, text, width, max, sizes, weight = 600) {
    for (const size of sizes) {
      ctx.font = font(weight, size, true);
      const w = wrap(ctx, text, width, max);
      if (!w.tight || size === sizes[sizes.length - 1]) return { size, lines: w.lines };
    }
  }
  function box(ctx, x, y, w, h, r) {
    ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath();
  }
  function cover(ctx, img, x, y, w, h, r = 0) {
    const k = Math.max(w / img.naturalWidth, h / img.naturalHeight), sw = w / k, sh = h / k;
    ctx.save(); box(ctx, x, y, w, h, r); ctx.clip();
    ctx.drawImage(img, (img.naturalWidth - sw) / 2, (img.naturalHeight - sh) / 2, sw, sh, x, y, w, h); ctx.restore();
  }
  // Gold initial where there is no photo. cy = where its middle sits.
  function initial(ctx, name, x, y, w, h, r, size, cy = y + h / 2) {
    ctx.save(); ctx.fillStyle = C.panel; box(ctx, x, y, w, h, r); ctx.fill();
    const ch = [...(name || '?').trim()][0].toUpperCase();
    ctx.fillStyle = C.gold; ctx.font = font(600, size, true); ctx.textAlign = 'center';
    const m = ctx.measureText(ch);
    ctx.fillText(ch, x + w / 2, cy + (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2); ctx.restore();
  }
  function shade(ctx, x, y, w, h, r, stops) {
    const g = ctx.createLinearGradient(0, y, 0, y + h); stops.forEach(([at, a]) => g.addColorStop(at, `rgba(28,16,6,${a})`));
    ctx.save(); ctx.fillStyle = g; box(ctx, x, y, w, h, r); ctx.fill(); ctx.restore();
  }
  const words = view => JSON.stringify(view, (k, v) => k.endsWith('_url') ? undefined : v);
  return { C, font, fonts, photo, canvas, jpeg, wrap, fit, box, cover, initial, shade, words };
})();

const ShareImage = (() => {
  const D = ShareDraw, C = D.C, W = 1080, H = 1350, PAD = 52, GAP = 24, PER = 4, MAX = 10;

  function tile(ctx, view, p, img, x, y, w, h) {
    const big = w > 700, dark = !!img, pad = 28, tw = w - pad * 2;
    // Words first, from the bottom up, so the photo or initial can use what is left.
    const rows = [];
    const scores = ShareList.scoreLine(view, p);
    if (scores) rows.push({ text: scores, font: D.font(700, 28), h: 38, color: dark ? C.glow : C.gold });
    const tip = ShareList.pick(p) || [p.cuisine, p.neighborhood].filter(Boolean).join(', ');
    if (tip) rows.push({ text: tip, font: D.font(500, 28), h: 38, color: dark ? C.white : C.soft });
    ctx.save();
    const name = D.fit(ctx, p.name, tw, 2, big ? [84, 72, 60, 50] : [58, 50, 44, 38]);
    const textH = rows.reduce((s, r) => s + r.h, 0) + name.lines.length * name.size + 10;
    if (img) {
      D.cover(ctx, img, x, y, w, h, 28);
      D.shade(ctx, x, y, w, h, 28, [[0, 0], [Math.max(.05, 1 - (textH + 150) / h), 0], [Math.max(.1, 1 - (textH + 30) / h), .72], [1, .95]]);
    } else D.initial(ctx, p.name, x, y, w, h, 28, Math.min(big ? 460 : 260, (h - textH) * .8), y + (h - textH) / 2);
    let base = y + h - 34;
    for (const r of rows) { ctx.font = r.font; ctx.fillStyle = r.color; ctx.fillText(D.wrap(ctx, r.text, tw, 1).lines[0], x + pad, base); base -= r.h; }
    ctx.font = D.font(600, name.size, true); ctx.fillStyle = dark ? C.white : C.ink;
    base -= 2;
    for (const line of [...name.lines].reverse()) { ctx.fillText(line, x + pad, base); base -= name.size; }
    ctx.restore();
  }

  async function sheet(view, places, n, total) {
    const { el, ctx } = D.canvas(W, H);
    const imgs = await Promise.all(places.map(p => D.photo(p.photo_url)));
    const title = D.fit(ctx, view.title, W - PAD * 2, 2, [120, 108, 96, 84, 72, 60]), lh = title.size * .88;
    let y = PAD + title.size * .74;
    ctx.fillStyle = C.ink; ctx.font = D.font(600, title.size, true);
    for (const line of title.lines) { ctx.fillText(line, PAD, y); y += lh; }
    y += 62 - lh;
    ctx.fillStyle = C.gold; ctx.font = D.font(500, 30);
    ctx.fillText(D.wrap(ctx, ShareList.byline(view) + (total > 1 ? `. Part ${n} of ${total}` : ''), W - PAD * 2, 1).lines[0], PAD, y);
    const top = y + 40, gh = H - PAD - top, w = W - PAD * 2, half = (w - GAP) / 2, row = (gh - GAP) / 2, low = top + row + GAP;
    const at = [[[PAD, top, w, gh]], [[PAD, top, w, row], [PAD, low, w, row]], [[PAD, top, w, row], [PAD, low, half, row], [PAD + half + GAP, low, half, row]],
      [[PAD, top, half, row], [PAD + half + GAP, top, half, row], [PAD, low, half, row], [PAD + half + GAP, low, half, row]]][places.length - 1];
    places.forEach((p, i) => tile(ctx, view, p, imgs[i], ...at[i]));
    return D.jpeg(el, .9);
  }

  // Four places to a picture, ten pictures at most. left = places that did not fit.
  async function make(view, onStep = () => {}) {
    await D.fonts(D.words(view));
    const places = view.places.slice(0, PER * MAX), total = Math.ceil(places.length / PER), blobs = [];
    // Spread evenly: nine places make 3 + 3 + 3, not 4 + 4 + 1.
    for (let i = 0, from = 0; i < total; i++) {
      const n = Math.ceil((places.length - from) / (total - i));
      onStep(i + 1, total); blobs.push(await sheet(view, places.slice(from, from += n), i + 1, total));
    }
    return { blobs, left: view.places.length - places.length };
  }
  return { make, LIMIT: PER * MAX };
})();
