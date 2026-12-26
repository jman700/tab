// Copies kept on the device (js/api.js) and the service worker's file list (api/sw.js).
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import { build } from '../api/sw.js';

const read = f => fs.readFileSync(new URL('../' + f, import.meta.url), 'utf8');
const wait = () => new Promise(r => setTimeout(r, 5));

// The browser files on a stand-in page. answers[op] = data, or an { error, status }.
function device() {
  const box = new Map(), answers = {}, asked = [], toasts = [], cleared = [];
  const localStorage = new Proxy({ getItem: k => box.has(k) ? box.get(k) : null, setItem: (k, v) => { box.set(k, String(v)); }, removeItem: k => { box.delete(k); } }, {
    ownKeys: () => [...box.keys()], getOwnPropertyDescriptor: (_, k) => box.has(k) ? { enumerable: true, configurable: true, value: box.get(k) } : undefined, get: (t, k) => t[k],
  });
  const caches = { delete: async n => { cleared.push(n); } };
  const fetch = async (_, { body }) => {
    const { op, ...args } = JSON.parse(body); asked.push([op, args]);
    let a = answers[op]; if (typeof a === 'function') a = await a(args);
    if (a === 'offline') throw new Error('offline');
    return { ok: !a?.error, status: a?.status || 200, json: async () => a?.error ? { error: { code: a.error, message: 'x' } } : { data: a } };
  };
  const ctx = vm.createContext({ console: { warn() {} }, crypto, URL, URLSearchParams, setTimeout, fetch, localStorage, caches, navigator: {}, document: { hidden: false }, showToast: m => toasts.push(m),
    window: { caches, location: { pathname: '/guide', search: '', replace() {} } }, sessionStorage: { setItem() {} }, location: { reload() {} } });
  vm.runInContext(read('js/auth.js') + read('js/api.js') + ';globalThis.Api = Api; globalThis.Auth = Auth; globalThis.Kept = Kept;', ctx);
  const signIn = (phone = '5550100001') => { ctx.Auth.setUser('Alex', phone); ctx.Api.setToken('v2.' + phone); };
  signIn();
  return { ...ctx, context: ctx, box, answers, asked, toasts, cleared, signIn, kept: () => [...box.keys()].filter(k => k.startsWith('tab_kept:')) };
}
const plain = x => JSON.parse(JSON.stringify(x));

test('a screen draws its kept copy at once, then only again when the answer differs', async () => {
  const d = device(), drawn = [], feed = () => d.Api.feed(([x], kept) => drawn.push([x.n, kept]));
  d.answers.place_get = { n: 1 };
  await feed()([['place_get', { id: 'a' }]]);
  assert.deepEqual(drawn, [[1, false]]);
  const again = feed()([['place_get', { id: 'a' }]]);
  assert.deepEqual(drawn[1], [1, true], 'drawn before the server answered');
  await again;
  assert.equal(drawn.length, 2, 'same answer: nothing is redrawn');
  d.answers.place_get = { n: 2 };
  await feed()([['place_get', { id: 'a' }]]);
  assert.deepEqual(drawn.slice(2), [[1, true], [2, false]]);
});

test('offline keeps the old copy on screen and says so; a refusal is reported and forgotten', async () => {
  const d = device(), drawn = [];
  d.answers.place_get = { n: 1 };
  await d.Api.call('place_get', { id: 'a' });
  d.answers.place_get = 'offline';
  assert.equal(await d.Api.feed(([x]) => drawn.push(x.n))([['place_get', { id: 'a' }]]), null);
  assert.deepEqual(drawn, [1]); assert.equal(d.toasts.length, 1);
  assert.equal((await d.Api.feed(() => {})([['place_get', { id: 'never seen' }]])).code, 'network');
  d.answers.place_get = { error: 'place_not_found', status: 404 };
  assert.equal((await d.Api.feed(() => {})([['place_get', { id: 'a' }]])).code, 'place_not_found');
  assert.equal(d.kept().length, 0);
});

test('a kept copy the page cannot draw falls back to the server', async () => {
  const d = device(), drawn = [];
  d.answers.place_get = { n: 1 };
  await d.Api.call('place_get', { id: 'a' });
  await d.Api.feed(([x], kept) => { if (kept) throw new Error('old shape'); drawn.push(x.n); })([['place_get', { id: 'a' }]]);
  assert.deepEqual(drawn, [1]);
});

test('photo links that still work are reused, and a new link alone is not a change', async () => {
  const d = device(), url = t => `https://x.supabase.co/storage/v1/object/sign/receipts/guide/p.jpg?token=${t}`, drawn = [];
  d.answers.place_get = { photo: url('one') };
  await d.Api.call('place_get', { id: 'a' });
  d.answers.place_get = { photo: url('two') };
  assert.equal((await d.Api.call('place_get', { id: 'a' })).data.photo, url('one'));
  await d.Api.feed(([x]) => drawn.push(x.photo))([['place_get', { id: 'a' }]]);
  assert.deepEqual(drawn, [url('one')]);
  // Three hours on, the old link is about to stop working: the new one is used and drawn.
  const k = d.kept()[0], x = JSON.parse(d.box.get(k)); x.l -= 3 * 3600000; d.box.set(k, JSON.stringify(x));
  drawn.length = 0;
  await d.Api.feed(([x2]) => drawn.push(x2.photo))([['place_get', { id: 'a' }]]);
  assert.deepEqual(drawn, [url('one'), url('two')]);
});

test('changes drop or correct what they make wrong', async () => {
  const d = device();
  Object.assign(d.answers, { place_get: { id: 'a', want: { me: false } }, visit_get: { id: 'v' }, guide_home: { city: { id: 'c' }, want: [{ id: 'a', want: { me: false, partner: true } }] }, bill_load: { bill: {} }, partner_get: { partner: { name: 'Sam' } } });
  for (const [op, a] of [['place_get', { id: 'a' }], ['visit_get', { id: 'v' }], ['guide_home', {}], ['bill_load', { id: 'b' }], ['partner_get', {}]]) await d.Api.call(op, a);
  assert.ok(d.Api.kept('guide_home', { city_id: 'c' }), 'the home city is also found by its id');
  await d.Api.call('place_want', { id: 'a', want: true });
  assert.equal(d.Api.kept('place_get', { id: 'a' }).want.me, true);
  assert.deepEqual(plain(d.Api.kept('guide_home', { city_id: 'c' }).want[0].want), { me: true, partner: true });
  await d.Api.call('claim_add', { bill_id: 'b' });
  assert.equal(d.Api.kept('bill_load', { id: 'b' }), null);
  await d.Api.call('visit_save', {});
  assert.equal(d.Api.kept('place_get', { id: 'a' }), null); assert.ok(d.Api.kept('guide_home', {}));
  Object.assign(d.answers, { insights_home: { back: {} }, insights_get: { spending: [] }, review_get: { year: 2026 } });
  const mine = [['insights_home', {}], ['insights_get', {}], ['review_get', { year: 2026 }]], left = () => mine.map(([op, a]) => !!d.Api.kept(op, a));
  for (const [op, a] of mine) await d.Api.call(op, a);
  await d.Api.call('place_want', { id: 'a', want: true }); assert.deepEqual(left(), [true, true, true]);
  await d.Api.call('visit_save', {}); assert.deepEqual(left(), [true, false, false], 'new sums are never shown old first; the home corrects itself like the rest of it');
  for (const [op, a] of mine) await d.Api.call(op, a);
  await d.Api.call('partner_unlink', {});
  assert.deepEqual(d.kept(), [], 'nothing of a former partner stays');
});

test('an answer that was under way while something changed is not kept', async () => {
  const d = device();
  let go; d.answers.bill_load = () => new Promise(r => { go = () => r({ bill: { old: true } }); });
  const slow = d.Api.call('bill_load', { id: 'b' }); await wait();
  await d.Api.call('claim_add', { bill_id: 'b' });
  go(); assert.ok((await slow).data.bill.old);
  assert.equal(d.Api.kept('bill_load', { id: 'b' }), null);
});

test('typed searches, later pages and edit loads are not kept', async () => {
  const d = device();
  Object.assign(d.answers, { places_search: { rows: [] }, bill_load: { bill: {} }, users_search: [{ phone: '1' }] });
  for (const [op, a] of [['places_search', { city_id: 'c', q: 'ramen' }], ['places_search', { city_id: 'c', offset: 30 }], ['bill_load', { id: 'b', for_edit: true }], ['users_search', { q: 'sam' }]]) await d.Api.call(op, a);
  assert.deepEqual(d.kept(), []);
});

test('copies belong to one account: signing out, being signed out or someone else signing in removes them', async () => {
  for (const leave of [d => d.Auth.logout(), d => d.Auth.sessionEnded(), d => d.signIn('5550100002')]) {
    const d = device(); d.answers.bills_mine = [{ id: 'b' }];
    await d.Api.call('bills_mine', {}); assert.equal(d.kept().length, 1);
    d.cleared.length = 0; leave(d);
    assert.deepEqual(d.kept(), []); assert.deepEqual(d.cleared, ['tab-photos']);
    assert.equal(d.Api.kept('bills_mine', {}), null);
  }
  const d = device(); d.answers.bills_mine = [{ id: 'b' }];
  await d.Api.call('bills_mine', {});
  d.box.set('tab_user', JSON.stringify({ name: 'Sam', phone: '5550100002' }));
  assert.equal(d.Api.kept('bills_mine', {}), null, 'even if one was left behind');
});

test('the worker lists every file the pages use, and its list follows their content', () => {
  const js = build(), files = JSON.parse(/const FILES = (\{.*\});/.exec(js)[1]), routes = JSON.parse(/const ROUTES = (\[.*\]);/.exec(js)[1]);
  const pages = fs.readdirSync(new URL('..', import.meta.url)).filter(f => f.endsWith('.html') && f !== 'waiting-1.html');
  for (const p of pages) {
    assert.ok(files['/' + p], p);
    for (const [, f] of read(p).matchAll(/<(?:script|link)[^>]+(?:src|href)="(\/(?:js|css)\/[^"]+)"/g)) assert.ok(files[f], `${p} uses ${f}`);
  }
  for (const [, f] of (read('css/style.css') + read('css/guide.css')).matchAll(/url\(["']?(\/fonts\/[^"')]+)/g)) assert.ok(files[f], f);
  const to = p => routes.find(([re]) => new RegExp(re).test(p))?.[1];
  assert.equal(to('/place/abc'), '/place.html'); assert.equal(to('/bill/abc'), '/bill.html'); assert.equal(to('/guide'), '/guide.html'); assert.equal(to('/js/api.js'), undefined);
  assert.ok(!Object.keys(files).some(f => /^\/(api|lib|scripts|docs)/.test(f)));
  new vm.Script(js);
});

test('a group opens from its kept copy only when all of it is there', async () => {
  const d = device();
  vm.runInContext(read('js/groups.js') + ';globalThis.Groups = Groups;', d.context);
  Object.assign(d.answers, { group_get: { group: { id: 'g', name: 'Beach' } }, group_members: { members: [{ phone: '5550100001' }], profiles: {} }, group_expenses: [], settlements_get: [] });
  for (const op of ['group_get', 'group_expenses', 'settlements_get']) await d.Api.call(op, { id: 'g' });
  await d.Api.call('group_members', { id: 'g', profiles: true });
  assert.equal(d.context.Groups.kept('g'), null);
});
