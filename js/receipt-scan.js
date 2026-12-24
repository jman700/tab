// ============================================================
// TAB - receipt scanning, shared by the bill, group and guide pages.
//   ReceiptScan.scan(files, onProgress) -> one combined receipt from ALL photos
//   ReceiptScan.upload({ kind, id, index? }, blob) -> { path, error }
// Depends on: js/api.js, js/utils.js (toNum, compressImage, isTaxLabel); upload also needs js/config.js (db).
// ============================================================
const ReceiptScan = (() => {
  const cents = n => Math.round(toNum(n) * 100);
  const norm  = s => String(s || '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
  const itemKey = i => `${norm(i.name)}|${cents(i.price)}|${i.quantity}`;
  const lineKey = t => `${isTaxLabel(t.label) ? 'tax' : norm(t.label)}|${cents(t.amount)}`;

  // Photos already read are not sent (or paid for) again when another one is added.
  const done = new WeakMap();

  async function parse(file) {
    if (done.has(file)) return done.get(file);
    let image, mediaType = 'image/jpeg';
    try { image = await compressImage(file); }
    catch { image = await fileToBase64(file); mediaType = file.type || mediaType; }
    let res;
    try {
      res = await fetch('/api/parse-receipt', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(await Api.authHeaders()) },
        body: JSON.stringify({ image, mediaType }),
      });
    } catch { throw new Error('No connection. Check your signal and try again.'); }
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.error) throw new Error(data.error || 'The receipt could not be read. Try again or add items by hand.');
    done.set(file, data);
    return data;
  }

  // How many items at the end of `a` are repeated at the start of `b`.
  function overlap(a, b, min) {
    for (let k = Math.min(a.length, b.length); k >= min; k--) {
      if (a.slice(-k).every((x, i) => itemKey(x) === itemKey(b[i]))) return k;
    }
    return 0;
  }

  // Lines seen in several photos count once; the same line twice in ONE photo counts twice.
  function mergeLines(lists) {
    const out = [], have = {};
    for (const list of lists) {
      const seen = {};
      for (const t of list) {
        const k = lineKey(t);
        seen[k] = (seen[k] || 0) + 1;
        if (seen[k] > (have[k] || 0)) { have[k] = seen[k]; out.push(t); }
      }
    }
    return out;
  }

  // Combine what each photo said. Overlapping photos of one long receipt must not double anything;
  // photos of different receipts must add up.
  function combine(photos) {
    const useful = photos.map(p => ({
      ...p,
      items: (p.items || []).map(i => ({ name: i.name || 'Unknown item', price: toNum(i.price), quantity: Math.max(1, Math.round(toNum(i.quantity, 1))), discount: 0, note: i.note || '' })),
      taxes: (p.taxes?.length ? p.taxes : p.tax > 0 ? [{ label: 'Tax', amount: p.tax }] : [])
        .map(t => ({ label: t.label || 'Tax', amount: toNum(t.amount) })).filter(t => t.amount > 0),
      tip: toNum(p.tip), discount: toNum(p.discount),
    })).filter(p => p.items.length || p.taxes.length || p.tip > 0 || p.discount > 0);

    let items = [], repeated = 0;
    const totals = [];
    for (const p of useful) {
      const block = [...p.taxes.map(lineKey).sort(), cents(p.tip), cents(p.discount)].join('/');
      const hasBlock = p.taxes.length > 0 || p.tip > 0 || p.discount > 0;
      // One repeated item could be two people ordering the same thing, so it only counts as an overlap
      // when both photos also show the same totals.
      const min = hasBlock && totals.includes(block) ? 1 : 2;
      const after = overlap(items, p.items, min), before = after ? 0 : overlap(p.items, items, min);
      items = before ? [...p.items, ...items.slice(before)] : [...items, ...p.items.slice(after)];
      repeated += after || before;
      if (hasBlock) totals.push(block);
    }

    const tax_items = mergeLines(useful.map(p => p.taxes));
    const distinct  = key => [...new Set(useful.map(p => cents(p[key])).filter(n => n > 0))].reduce((s, n) => s + n, 0) / 100;
    const tip = distinct('tip'), discount = distinct('discount');
    const subtotal = items.reduce((s, i) => s + i.price * i.quantity, 0);
    const first = useful.find(p => p.items.length) || useful[0] || {};
    return {
      items, tax_items, discount,
      tip: tip > 0 ? { amount: tip, percentage: subtotal > 0 ? Math.round(tip / subtotal * 10000) / 100 : 0 } : null,
      currency:     first.currency || 'USD',
      restaurant:   useful.find(p => p.restaurant)?.restaurant || null,
      date:         useful.find(p => p.date)?.date || null,
      source:       useful.find(p => p.source && p.source !== 'paper')?.source || 'paper',
      // The top half of a long receipt shows no tax line, so a tax line in any photo wins.
      tax_included: useful.some(p => p.tax_included) && !tax_items.some(t => isTaxLabel(t.label)),
      repeated,
    };
  }

  // onProgress(photosFinished, photosTotal). Failed photos never lose what the others said;
  // `failed` counts them, `errors[i]` says why photo i failed (null when it was read).
  async function scan(files, onProgress = () => {}) {
    const list = [...files], results = [], errors = [];
    for (let i = 0; i < list.length; i++) {
      onProgress(i, list.length);
      try { results.push(await parse(list[i])); errors.push(null); }
      catch (e) { console.error('Receipt scan failed', e); errors.push(e.message); }
    }
    onProgress(list.length, list.length);
    return { ...combine(results), failed: errors.filter(Boolean).length, errors };
  }

  // Store one photo in the private bucket. kindArgs are the receipt_upload arguments.
  async function upload(kindArgs, blob) {
    try {
      let body = blob;
      try {
        const bin = atob(await compressImage(blob));
        body = new Blob([Uint8Array.from(bin, c => c.charCodeAt(0))], { type: 'image/jpeg' });
      } catch { /* not decodable here: send it as it is */ }
      const { data: slot, error } = await Api.call('receipt_upload', kindArgs);
      if (error) return { path: null, error };
      await needDb();
      const put = await db.storage.from('receipts').uploadToSignedUrl(slot.path, slot.token, body, { contentType: body.type || 'image/jpeg' });
      return put.error ? { path: null, error: put.error } : { path: slot.path, error: null };
    } catch (error) { return { path: null, error }; }
  }

  return { scan, upload, combine };
})();
