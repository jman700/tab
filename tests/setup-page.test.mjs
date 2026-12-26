// The save button of setup.html: the page's real script on a stand-in document, talking to the real API on the in-memory database.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { start } from '../scripts/local/harness.mjs';

const OWNER = '5550100001', SAM = '5550100002';
const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const script = read('setup.html').split('<script>').map(s => s.split('</script>')[0]).find(s => s.includes('const editId'));
let t, owner, sam;
test.before(async () => { t = await start(); [owner, sam] = [await t.login(OWNER, 'Alex'), await t.login(SAM, 'Sam')]; });
test.after(() => t.stop());

// Any element, with just enough behaviour for the script to run.
function element() {
  const on = {};
  return new Proxy({ on, value: '', style: {}, dataset: {}, files: [], classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    addEventListener: (e, f) => { on[e] = f; }, querySelector: element, querySelectorAll: () => [], closest: () => null }, { get: (o, k) => k in o ? o[k] : () => {}, set: (o, k, v) => { o[k] = v; return true; } });
}
// lose = how many bill_save answers get lost AFTER the server handled them.
async function open(path = '/setup') {
  const els = {}, page = { lose: 0, toasts: [], asked: [], answer: true, went: null };
  const doc = { ...element(), getElementById: id => els[id] ||= element(), createElement: element, querySelector: element, querySelectorAll: () => [], addEventListener() {}, documentElement: element(), body: element() };
  const ctx = vm.createContext({ console, crypto, URL, URLSearchParams, structuredClone, setTimeout, clearTimeout, document: doc, addEventListener() {},
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} }, location: { pathname: path, search: '', href: t.base + path }, navigator: {}, matchMedia: () => ({ matches: false, addEventListener() {} }),
    Auth: { requireAuth: () => ({ name: 'Alex', phone: OWNER }), getUser: () => ({ name: 'Alex', phone: OWNER }), getFingerprint: () => 'fp' },
    Groups: { getMyGroups: async () => ({ data: [] }), getMembers: async () => ({ data: [] }) }, ReceiptScan: {},
    Api: { call: async (op, args) => {
      const r = await t.api(owner, op, JSON.parse(JSON.stringify(args)));
      if (op === 'bill_save' && page.lose-- > 0) return { data: null, error: { code: 'network' } };
      return { data: r.data ?? null, error: r.error ?? null };
    } } });
  ctx.window = ctx;
  vm.runInContext(read('js/utils.js') + '\n' + read('js/ui.js'), ctx);
  Object.assign(ctx, { showToast: m => page.toasts.push(m), confirmDialog: async o => { page.asked.push(o.message); return page.answer; }, navigateTo: u => { page.went = u; } });
  vm.runInContext(script, ctx);
  await new Promise(r => setTimeout(r, 100));
  page.run = code => vm.runInContext(code, ctx);
  page.save = () => els['publish-btn'].on.click();
  page.id = page.run('billId');
  page.load = async () => (await t.api(owner, 'bill_load', { id: page.id, for_edit: true })).data;
  return page;
}
const typed = `S.name = 'Dinner'; S.items = [newItem({ name: 'Soup', price: 10 }), newItem({ name: 'Fish', price: 20 })]; S.tip.pct = 0;`;
const names = d => d.items.map(i => i.name);

test('a new bill whose first answer was lost is saved again as it is now', async () => {
  const p = await open();
  p.run(typed); p.lose = 1;
  await p.save();
  assert.equal(p.went, null); assert.match(p.toasts.at(-1), /offline/);
  p.run(`S.name = 'Late dinner'; S.items[0].price = 12; S.items.push(newItem({ name: 'Tea', price: 3 }));`);
  await p.save();
  assert.equal(p.went, `/bill/${p.id}?new=1`); assert.deepEqual(p.asked, []);
  const d = await p.load();
  assert.equal(d.bill.name, 'Late dinner'); assert.deepEqual(names(d), ['Soup', 'Fish', 'Tea']); assert.equal(d.items[0].price, 12);
});

test('a bill worth nothing is refused, and a missing price is asked about', async () => {
  const p = await open();
  p.run(typed + `S.items.forEach(i => { i.price = 0; });`);
  await p.save();
  assert.equal(p.went, null); assert.match(p.toasts.at(-1), /more than zero/); assert.deepEqual(p.asked, []);
  p.run(`S.items[0].price = 10; S.items.push(newItem({ name: 'Coupon', price: -10 }));`); await p.save();
  assert.equal(p.went, null, 'a discount line may not bring it to zero either');
  p.run(`S.items[2].price = -4;`); p.answer = false; await p.save();
  assert.equal(p.asked.length, 1); assert.equal(p.went, null);
  p.answer = true; await p.save();
  assert.equal(p.went, `/bill/${p.id}?new=1`);
  assert.deepEqual((await p.load()).items.map(i => i.price), [10, 0, -4]);
  // The zero price was meant: editing the bill later does not ask again.
  const e = await open(`/setup/${p.id}`); e.run(`S.name = 'Lunch'`); await e.save();
  assert.deepEqual(e.asked, []); assert.equal(e.went, `/bill/${p.id}`);
});

test('the retry also moves the bill to the group chosen now', async () => {
  const [g] = await t.sql(`insert into tab.groups (name, created_by) values ('Trip', $1) returning id`, [OWNER]);
  await t.sql(`insert into tab.group_members (group_id, phone, display_name) values ($1, $2, 'Alex')`, [g.id, OWNER]);
  const p = await open();
  p.run(typed); p.lose = 1; await p.save();
  p.run(`S.group = '${g.id}'; S.people = ['${OWNER}'];`); await p.save();
  assert.equal(p.went, `/bill/${p.id}?new=1`);
  const { bill } = await p.load();
  assert.equal(bill.group_id, g.id); assert.deepEqual(bill.group_participants, [OWNER]);
});

test('an edit whose answer was lost is not mistaken for someone else’s change', async () => {
  const first = await open(); first.run(typed); await first.save();
  const p = await open(`/setup/${first.id}`);
  p.run(`S.name = 'One'; S.items.push(newItem({ name: 'Tea', price: 3, note: 'hot' }));`); p.lose = 1; await p.save();
  p.run(`S.name = 'Two'`); await p.save();
  assert.deepEqual(p.asked, []); assert.equal(p.went, `/bill/${first.id}`);
  const d = await p.load(); assert.equal(d.bill.name, 'Two'); assert.deepEqual(names(d), ['Soup', 'Fish', 'Tea']);
});

test('a bill changed elsewhere: it asks, keeps what was typed, takes in the rest', async () => {
  const first = await open(); first.run(typed); await first.save();
  const p = await open(`/setup/${first.id}`), was = await p.load(), [soup, fish] = was.items;
  p.run(`S.name = 'Mine'; S.items[0].price = 11; S.items.push(newItem({ name: 'My tea', price: 3 }));`);
  // Another tab: renames the soup, drops the fish, adds a cake, changes the tip.
  const r = await t.api(owner, 'bill_save', { id: first.id, edit: true, rev: was.rev, name: 'Theirs', tip_percentage: 15, currency: 'USD', items: [{ ...soup, name: 'Hot soup' }, { name: 'Cake', price: 8, quantity: 1 }] });
  assert.equal(r.status, 200);
  p.answer = false; await p.save();
  assert.equal(p.asked.length, 1); assert.equal(p.went, null); assert.equal((await p.load()).bill.name, 'Theirs'); assert.equal(p.run('S.items.length'), 3);
  p.answer = true; await p.save();
  assert.equal(p.went, null, 'nothing is saved until they have looked');
  await p.save();
  assert.equal(p.went, `/bill/${first.id}`);
  const d = await p.load();
  assert.deepEqual(d.items.map(i => [i.name, i.price]), [['Hot soup', 11], ['My tea', 3], ['Cake', 8]]);
  assert.equal(d.bill.name, 'Mine'); assert.equal(d.bill.tip_percentage, 15);
  assert.ok(!d.items.some(i => i.id === fish.id));
});

test('removing an item someone just claimed says so first', async () => {
  const first = await open(); first.run(typed); await first.save();
  await t.api(owner, 'guests_add', { id: first.id, guests: [{ name: 'Sam', phone: SAM }] });
  const p = await open(`/setup/${first.id}`), [soup] = (await p.load()).items;
  await t.api(sam, 'claim_add', { bill_id: first.id, item_id: soup.id, unit_index: 0, guest_phone: SAM });
  p.run('S.items.shift()'); await p.save();
  assert.match(p.asked[0], /Someone claimed "Soup"/); assert.equal((await p.load()).claims.length, 1);
  await p.save();
  assert.equal(p.went, `/bill/${first.id}`); assert.deepEqual(names(await p.load()), ['Fish']);
});
