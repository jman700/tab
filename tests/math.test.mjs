// js/utils.js and js/receipt-scan.js are browser scripts, so they are run in a bare vm context.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';

function load(files, names, globals = {}) {
  const ctx = vm.createContext({ console, Intl, setTimeout, clearTimeout, ...globals });
  vm.runInContext(files.map(f => fs.readFileSync(new URL('../js/' + f, import.meta.url), 'utf8')).join('\n') + `\n;globalThis.__x = { ${names} };`, ctx);
  return ctx.__x;
}
const plain = v => JSON.parse(JSON.stringify(v));
const { getBillShares, getPersonShare, getBillTotals, getBillTaxLines, splitExact } = load(['utils.js'], 'getBillShares, getPersonShare, getBillTotals, getBillTaxLines, splitExact');

const item = (id, price, quantity = 1, discount = 0) => ({ id, name: id, price, quantity, discount });
const guest = (phone, extra = {}) => ({ id: phone, phone, name: phone, headcount: 1, covered_by_phone: null, ...extra });
const claim = (item_id, guest_phone, unit_index = 0) => ({ item_id, unit_index, guest_phone });
const bill = (extra = {}) => ({ currency: 'USD', tip_percentage: 0, tip_split_type: 'proportional', tax_items: [], tax_amount: 0, tax_included: false, discount_amount: 0, tip_fixed_amount: 0, ...extra });
const sum = o => Math.round(Object.values(o).reduce((s, n) => s + n, 0) * 100) / 100;
const adds = (s, msg) => assert.equal(Math.round((sum(s.owes) + s.unclaimed) * 100), Math.round(s.total * 100), msg);

test('three people splitting $10 add up to $10', () => {
  const s = getBillShares([claim('a', '1'), claim('a', '2'), claim('a', '3')], [item('a', 10)], [guest('1'), guest('2'), guest('3')], bill());
  assert.deepEqual(plain(s.owes), { 1: 3.34, 2: 3.33, 3: 3.33 });
  assert.equal(s.total, 10); assert.equal(s.unclaimed, 0); assert.ok(s.allClaimed);
});

test('unclaimed items stay unclaimed, with their part of tax and tip', () => {
  const s = getBillShares([claim('a', '1')], [item('a', 30), item('b', 10)], [guest('1'), guest('2')], bill({ tax_items: [{ label: 'Tax', amount: 4 }], tip_percentage: 20 }));
  assert.equal(s.owes[1], 39); assert.equal(s.owes[2], 0); assert.equal(s.unclaimed, 13); assert.equal(s.total, 52);
  assert.equal(s.unclaimedUnits, 1); assert.equal(s.units, 2); assert.equal(s.allClaimed, false);
});

test('nobody has claimed: everything is unclaimed', () => {
  const s = getBillShares([], [item('a', 30)], [guest('1')], bill({ tip_percentage: 20, tip_split_type: 'equal' }));
  assert.equal(s.unclaimed, 36); assert.equal(s.total, 36);
});

test('tax-included bills charge fees, never the tax line again', () => {
  const items = [item('a', 100)], claims = [claim('a', '1')], g = [guest('1')];
  const total = tax_items => getBillShares(claims, items, g, bill({ tax_included: true, tax_items, tax_amount: 16 })).total;
  assert.equal(total([]), 100);
  for (const label of ['Tax', 'IVA', 'IVA 16%', 'VAT (20%)', 'GST', 'Sales Tax', 'Service Tax', 'Local 6.5%', 'ISR']) assert.equal(total([{ label, amount: 16 }]), 100, label);
  for (const label of ['Delivery Fee', 'Service charge', 'Propina', 'Bag fee']) assert.equal(total([{ label, amount: 5 }]), 105, label);
  assert.equal(total([{ label: 'IVA', amount: 16 }, { label: 'Delivery Fee', amount: 5 }]), 105);
  assert.equal(total([{ label: 'Karaoke', amount: 5, kind: 'fee' }]), 105);
  assert.deepEqual(plain(getBillTaxLines(bill({ tax_amount: 3 }))), [{ label: 'Tax', amount: 3 }]);
});

test('a party of two pays two parts of a shared item and of an equal tip', () => {
  const g = [guest('1', { headcount: 2 }), guest('2')];
  const s = getBillShares([claim('a', '1'), claim('a', '2')], [item('a', 30)], g, bill({ tip_fixed_amount: 9, tip_split_type: 'equal' }));
  assert.deepEqual(plain(s.owes), { 1: 26, 2: 13 });
  assert.equal(s.lines[1][0].amount, 20); assert.equal(s.lines[1][0].split, 2);
});

test('covered guests pay nothing and whoever covers them pays both, even in a chain or a circle', () => {
  const items = [item('a', 10), item('b', 20), item('c', 30)], claims = [claim('a', '1'), claim('b', '2'), claim('c', '3')];
  const chain = getBillShares(claims, items, [guest('1', { covered_by_phone: '2' }), guest('2', { covered_by_phone: '3' }), guest('3')], bill());
  assert.deepEqual(plain(chain.owes), { 1: 0, 2: 0, 3: 60 }); assert.equal(chain.own[1], 10);
  const circle = getBillShares(claims, items, [guest('1', { covered_by_phone: '2' }), guest('2', { covered_by_phone: '1' }), guest('3')], bill());
  adds(circle); assert.equal(circle.total, 60);
  const gone = getBillShares(claims, items, [guest('1', { covered_by_phone: 'left' }), guest('2'), guest('3')], bill());
  assert.equal(gone.owes[1], 10); adds(gone);
});

test('fixed tips keep their amount; percentages are of the price before discounts', () => {
  const items = [item('a', 57.89, 1, 7.89)];
  assert.equal(getBillTotals(items, bill({ tip_fixed_amount: 12.34, tip_percentage: 99 })).tip, 12.34);
  assert.equal(getBillShares([claim('a', '1')], items, [guest('1')], bill({ tip_percentage: 10 })).total, 55.79);
});

test('free food with a tip or tax still adds up', () => {
  const s = getBillShares([claim('a', '1'), claim('b', '2')], [item('a', 10, 1, 10), item('b', 30, 1, 30)], [guest('1'), guest('2')], bill({ tip_fixed_amount: 8 }));
  assert.deepEqual(plain(s.owes), { 1: 2, 2: 6 }); adds(s);
  const equal = getBillShares([claim('a', '1'), claim('b', '2')], [item('a', 0), item('b', 30)], [guest('1'), guest('2')], bill({ tip_fixed_amount: 8, tip_split_type: 'equal' }));
  assert.deepEqual(plain(equal.owes), { 1: 4, 2: 34 });
});

test('yen has no cents; a converted bill adds up in dollars', () => {
  const g = [guest('1'), guest('2'), guest('3')], c = g.map(x => claim('a', x.phone));
  const yen = getBillShares(c, [item('a', 1000)], g, bill({ currency: 'JPY' }));
  assert.deepEqual(plain(yen.owes), { 1: 334, 2: 333, 3: 333 });
  const usd = getBillShares(c, [item('a', 1000)], g, bill({ currency: 'JPY' }), 0.0067);
  assert.equal(usd.total, 6.7); adds(usd);
});

test('claims from someone no longer on the list still count', () => {
  const s = getBillShares([claim('a', '1'), claim('a', 'gone')], [item('a', 10)], [guest('1')], bill());
  assert.equal(s.owes[1], 5); assert.equal(s.owes.gone, 5);
});

test('4000 random bills: everyone plus unclaimed is exactly the total', () => {
  let seed = 7; const rnd = n => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed % n; };
  for (let n = 0; n < 4000; n++) {
    const guests = Array.from({ length: 1 + rnd(6) }, (_, i) => guest('g' + i, { headcount: 1 + rnd(2) }));
    if (guests.length > 2 && rnd(2)) guests[1].covered_by_phone = 'g0';
    const items = Array.from({ length: 1 + rnd(6) }, (_, i) => { const p = rnd(9000) / 100; return item('i' + i, p, 1 + rnd(3), rnd(3) ? 0 : Math.min(p, rnd(500) / 100)); });
    const claims = [], full = rnd(2);
    for (const it of items) for (let u = 0; u < it.quantity; u++) for (const g of guests) if (rnd(3) === 0 || (full && g.phone === 'g0')) claims.push(claim(it.id, g.phone, u));
    const b = bill({ tip_percentage: rnd(30), tip_fixed_amount: rnd(3) ? 0 : rnd(3000) / 100, tip_split_type: rnd(2) ? 'equal' : 'proportional', discount_amount: rnd(2) ? 0 : rnd(300) / 100,
      tax_included: !rnd(4), tax_items: [{ label: 'Tax', amount: rnd(900) / 100 }, { label: 'Delivery fee', amount: rnd(500) / 100 }] });
    const s = getBillShares(claims, items, guests, b);
    adds(s, JSON.stringify({ b, items, claims, guests }));
    assert.ok(Math.abs(s.total - getBillTotals(items, b).total) < 0.00501);
    if (full) assert.equal(s.unclaimed, 0);
    assert.equal(getPersonShare('g0', claims, items, guests, b), s.owes.g0);
  }
});

test('splitExact hands spare cents to the largest remainders', () => {
  assert.deepEqual(plain(splitExact([1.006, 1.002, 1.002])), [1.01, 1, 1]);
  assert.deepEqual(plain(splitExact([])), []);
});

// ── Several photos of a receipt ──
const calls = [], answers = {};
const { ReceiptScan } = load(['utils.js', 'receipt-scan.js'], 'ReceiptScan', {
  Api: { authHeaders: async () => ({}) }, FileReader: class { readAsDataURL(f) { this.result = 'data:x,' + f.id; this.onload(); } },
  fetch: async (_u, o) => { calls.push(1); const r = answers[JSON.parse(o.body).image]; return { ok: !r.error, json: async () => r }; },
});

const row = (name, price, quantity = 1) => ({ name, price, quantity, note: null });
const TOTALS = { taxes: [{ label: 'Tax', amount: 4 }, { label: 'Service Fee', amount: 2 }], tip: 7.5, discount: 5 };

test('scan: two receipts add up; overlapping photos of one receipt do not', () => {
  const two = ReceiptScan.combine([
    { items: [row('Soup', 8)], taxes: [{ label: 'Tax', amount: 1 }], tip: 2, discount: 1 },
    { items: [row('Beer', 6)], taxes: [{ label: 'Alcohol tax', amount: 2 }], tip: 3, discount: 0 }]);
  assert.equal(two.items.length, 2); assert.deepEqual(plain(two.tax_items.map(t => t.amount)), [1, 2]);
  assert.deepEqual(plain(two.tip), { amount: 5, percentage: 35.71 }); assert.equal(two.discount, 1);

  const long = ReceiptScan.combine([
    { items: [row('Soup', 8), row('Beer', 6), row('Fish', 20)], taxes: [], tax_included: true, tip: 0, discount: 0 },
    { items: [row('Beer', 6), row('FISH ', 20), row('Cake', 9)], ...TOTALS }, { items: [], ...TOTALS }]);
  assert.deepEqual(plain(long.items.map(i => i.name)), ['Soup', 'Beer', 'Fish', 'Cake']);
  assert.equal(long.repeated, 2); assert.equal(long.tax_items.length, 2); assert.equal(long.tip.amount, 7.5); assert.equal(long.discount, 5);
  assert.equal(long.tax_included, false, 'the top half shows no tax line, the bottom does');
});

test('scan: same photo twice, bottom before top, and a repeated dish that is not an overlap', () => {
  const p = { items: [row('Soup', 8)], ...TOTALS };
  assert.equal(ReceiptScan.combine([p, p]).items.length, 1); assert.equal(ReceiptScan.combine([p, p]).tax_items.length, 2);
  assert.deepEqual(plain(ReceiptScan.combine([{ items: [row('B', 2), row('C', 3), row('D', 4)] }, { items: [row('A', 1), row('B', 2), row('C', 3)] }]).items.map(i => i.name)), ['A', 'B', 'C', 'D']);
  assert.equal(ReceiptScan.combine([{ items: [row('Soup', 8), row('Beer', 6)] }, { items: [row('Beer', 6), row('Cake', 9)] }]).items.length, 4);
  assert.equal(ReceiptScan.combine([{ items: [row('A', 1)], taxes: [{ label: 'Tax', amount: 1 }, { label: 'Tax', amount: 1 }] }]).tax_items.length, 2);
  assert.equal(ReceiptScan.combine([]).items.length, 0);
});

test('scan: one failed photo keeps the rest, and photos are only read once', async () => {
  answers.a = { items: [row('Soup', 8)], taxes: [], tip: 0, discount: 0, currency: 'EUR', restaurant: 'Kaya' };
  answers.b = { error: 'Too long' };
  const a = { id: 'a' }, b = { id: 'b' }, steps = [];
  const r = await ReceiptScan.scan([a, b], (n, of) => steps.push(`${n}/${of}`));
  assert.equal(r.failed, 1); assert.deepEqual(plain(r.errors), [null, 'Too long']); assert.equal(r.items.length, 1); assert.equal(r.currency, 'EUR'); assert.equal(r.tip, null);
  assert.deepEqual(steps, ['0/2', '1/2', '2/2']);
  answers.b = { items: [row('Beer', 6)] };
  const again = await ReceiptScan.scan([a, b]);
  assert.equal(again.items.length, 2); assert.equal(again.failed, 0); assert.equal(calls.length, 3);
});
