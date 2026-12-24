// ============================================================
// TAB - Balance
// Who owes whom in a group, from expenses, bills and payments.
// Depends on: js/utils.js (currencyScale, splitExact, getExchangeRate). Pure functions, except fetchRates. Works in whole cents so what is owed always equals what is credited,
// and never adds two currencies together without an exchange rate.
// ============================================================

const Balance = (() => {
  const cents = v => Math.round((Number(v) || 0) * 100);

  // Share `total` out by weight in whole cents (or whole yen), adding up exactly (largest remainder).
  // scale = smallest units per 1: 100 for dollars, 1 for yen.
  function splitCents(total, weights, scale = 100) {
    if (scale !== 100 && cents(total) % (100 / scale)) scale = 100; // someone typed a half yen
    const all = Math.round(cents(total) * scale / 100), sum = weights.reduce((s, w) => s + w, 0);
    if (!(sum > 0)) return weights.map(() => 0);
    const exact = weights.map(w => all * w / sum);
    const out = exact.map(Math.floor);
    const left = all - out.reduce((s, x) => s + x, 0);
    exact.map((x, i) => [x - out[i], i]).filter(([, i]) => weights[i] > 0)
      .sort((a, b) => b[0] - a[0] || a[1] - b[1]).slice(0, left).forEach(([, i]) => { out[i]++; });
    return out.map(x => x / scale);
  }

  // What a linked bill means for this group. Payers are credited only for what members owe on claimed items,
  // so a half-claimed bill never shows more owed to the payer than others owe.
  //   shares:    what each member had            unclaimed: on the bill but nobody's yet
  //   outside:   members' shares paid for by someone who is not in the group (kept out of the balances)
  //   memberShares / billPayers: the part that counts towards balances; the two always add up to the same amount.
  function billInGroup(bill, members) {
    const inGroup = new Set(members.map(m => m.phone));
    const all     = (bill.memberShares || []).filter(s => cents(s.amount) > 0);
    const shares  = all.filter(s => inGroup.has(s.phone)).map(s => ({ phone: s.phone, amount: cents(s.amount) / 100 }));
    const total   = shares.reduce((s, x) => s + cents(x.amount), 0);
    const open    = cents(bill.grand_total) - all.reduce((s, x) => s + cents(x.amount), 0);
    const payers  = (bill.billPayers || []).filter(p => p.amount > 0);
    const paid    = payers.reduce((s, p) => s + p.amount, 0);
    const mine    = payers.filter(p => inGroup.has(p.phone));
    const counted = paid > 0 ? Math.round(total * mine.reduce((s, p) => s + p.amount, 0) / paid) : 0;
    const spread  = rows => splitCents(counted / 100, rows.map(r => r.amount), currencyScale(bill.currency)).map((amount, i) => ({ phone: rows[i].phone, amount }));
    return {
      ...bill, shares, total: total / 100,
      unclaimed: open > 2 ? open / 100 : 0,
      outside: (total - counted) / 100,
      memberShares: spread(shares), billPayers: spread(mine),
    };
  }

  // { phone: { currency: net } }. Positive = is owed, negative = owes. Bills must come from billInGroup.
  function computeRaw(expenses, bills, members, settlements) {
    const net = Object.fromEntries(members.map(m => [m.phone, {}]));
    const add = (phone, currency, c) => { const n = net[phone] ||= {}, k = currency || 'USD'; n[k] = (n[k] || 0) + c; };

    for (const e of expenses) {
      add(e.paid_by, e.currency, cents(e.amount));
      for (const s of (e.splits || [])) add(s.phone, e.currency, -cents(s.amount));
    }
    for (const b of bills) {
      for (const p of (b.billPayers || []))   add(p.phone, b.currency, cents(p.amount));
      for (const s of (b.memberShares || [])) add(s.phone, b.currency, -cents(s.amount));
    }
    for (const s of (settlements || [])) {
      add(s.paid_by, s.currency, cents(s.amount));
      add(s.paid_to, s.currency, -cents(s.amount));
    }
    for (const n of Object.values(net)) for (const c of Object.keys(n)) { if (n[c]) n[c] /= 100; else delete n[c]; }
    return net;
  }

  // USD value of one unit of each currency: { MXN: 0.055 }. Currencies with no rate are left out.
  async function fetchRates(currencies) {
    const list = [...new Set(currencies)].filter(c => c && c !== 'USD');
    const got = await Promise.all(list.map(async c => [c, await getExchangeRate(c, 'USD').catch(() => null)]));
    return Object.fromEntries(got.filter(([, r]) => r > 0));
  }

  // One currency: keep it as it is. Several: add them up in USD, leaving out any without a rate.
  // convert() returns null when a currency has to stand on its own.
  function basis(currencies, rates) {
    const used = [...new Set(currencies)];
    const base = used.length === 1 ? used[0] : 'USD';
    const convert = (amount, c) => c === base ? amount : base === 'USD' && rates[c] ? amount * rates[c] : null;
    return { base, convert, converted: used.filter(c => c !== base && convert(1, c) !== null), missing: used.filter(c => convert(1, c) === null).sort() };
  }

  // The whole picture: every member's net, and the fewest payments that settle it.
  // Currencies without a rate get their own payments instead of being dropped.
  function settle(rawNet, members, rates) {
    const { base, convert, converted, missing } = basis(members.flatMap(m => Object.keys(rawNet[m.phone] || {})), rates);
    const rows = members.map(m => {
      const parts = Object.entries(rawNet[m.phone] || {}).map(([currency, amount]) => ({ currency, amount, value: convert(amount, currency) }));
      return { phone: m.phone, display_name: m.display_name, parts, separate: parts.filter(p => p.value === null) };
    });
    // Converted amounts are rounded together, so what is owed still equals what is due.
    const nets = splitExact(rows.map(r => r.parts.reduce((s, p) => s + (p.value ?? 0), 0)));
    rows.forEach((r, i) => { r.net = nets[i]; });
    const transfers = simplify(rows.map(r => ({ ...r, amount: r.net })), base);
    for (const c of missing) transfers.push(...simplify(rows.map(r => ({ ...r, amount: rawNet[r.phone]?.[c] || 0 })), c));
    return { base, rows, transfers, converted, missing };
  }

  // rows: [{ phone, display_name, amount }] in one currency.
  function simplify(rows, currency) {
    const left = rows.map(r => ({ phone: r.phone, name: r.display_name, c: cents(r.amount) }));
    const out = [];
    for (;;) {
      left.sort((a, b) => a.c - b.c);
      const from = left[0], to = left[left.length - 1];
      if (!from || from.c >= 0 || to.c <= 0) return out;
      const c = Math.min(-from.c, to.c);
      out.push({ from: from.phone, fromName: from.name, to: to.phone, toName: to.name, amount: c / 100, currency });
      from.c += c; to.c -= c;
    }
  }

  // What to suggest in the payment form. When the whole debt is in one foreign currency, pay in that currency
  // (only the part this person is owed), so a later rate change cannot reopen it.
  function suggestPayment(transfer, rawNet, rates) {
    const debts = Object.entries(rawNet[transfer.from] || {});
    const [currency, net] = debts[0] || [];
    const whole = Math.abs(cents(net * rates[currency])) / 100;
    if (debts.length !== 1 || currency === transfer.currency || !(whole > 0) || net >= 0) return { amount: transfer.amount, currency: transfer.currency };
    // Within a cent of the whole debt means all of it, so no stray cent is left behind.
    const part = transfer.amount > whole - 0.015 ? 1 : transfer.amount / whole;
    return { amount: cents(-net * part) / 100, currency };
  }

  // null when there is no rate between the two.
  function convertAmount(amount, from, to, rates) {
    const usd = c => c === 'USD' ? 1 : rates[c];
    return from === to ? amount : usd(from) && usd(to) ? cents(amount * usd(from) / usd(to)) / 100 : null;
  }

  return { splitCents, billInGroup, computeRaw, fetchRates, basis, settle, suggestPayment, convertAmount };
})();
