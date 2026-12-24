import test from 'node:test';
import assert from 'node:assert/strict';
import { start } from '../scripts/local/harness.mjs';
import { getPartner } from '../lib/tab/partners.js';

const P = { a: '5550100001', b: '5550100002', c: '5550100003', d: '5550100004', e: '5550100005', f: '5550100006' };
const t = await start();
test.after(() => t.stop());
const tok = {};
for (const [k, p] of Object.entries(P)) tok[k] = await t.login(p, 'Name ' + k);
const seen = []; // everything any partner op returned
const api = async (who, op, args) => { const r = await t.api(tok[who], op, args); seen.push(JSON.stringify(r)); return r; };
const reset = () => t.sql('delete from tab.partner_links');
const ask = (from, to) => api(from, 'partner_request', { phone: P[to] });
const get = async who => (await api(who, 'partner_get')).data;

test('ask, accept, unlink', async () => {
  assert.deepEqual(await get('a'), { partner: null, incoming: [], outgoing: [] });
  assert.deepEqual((await ask('a', 'b')).data, { ok: true });
  assert.deepEqual((await ask('a', 'b')).data, { ok: true }, 'asking twice is harmless');
  const b = await get('b');
  assert.deepEqual(Object.keys(b.incoming[0]).sort(), ['id', 'last4', 'name']); assert.equal(b.incoming[0].last4, '0001');
  assert.deepEqual(Object.keys((await get('a')).outgoing[0]).sort(), ['id', 'name'], 'the digits are for the person asked only');
  assert.equal(b.incoming.length, 1); assert.equal(b.incoming[0].name, 'Name a'); assert.equal(b.partner, null);
  assert.equal(await getPartner(P.a), null, 'nothing is shared before they accept');
  assert.equal((await api('a', 'partner_answer', { id: b.incoming[0].id, accept: true })).status, 404, 'the asker cannot accept');
  assert.equal((await api('c', 'partner_answer', { id: b.incoming[0].id, accept: true })).status, 404, 'nor can a stranger');
  assert.equal((await api('c', 'partner_answer', { id: b.incoming[0].id, accept: false })).status, 404);
  assert.equal((await api('b', 'partner_answer', { id: b.incoming[0].id, accept: 'yes' })).status, 200, 'anything but true declines');
  assert.equal((await get('b')).partner, null);
  await ask('a', 'b');
  assert.equal((await api('b', 'partner_answer', { id: (await get('b')).incoming[0].id, accept: true })).status, 200);
  assert.equal((await get('a')).partner.name, 'Name b'); assert.equal((await get('b')).partner.name, 'Name a');
  assert.equal((await getPartner(P.a)).phone, P.b);
  assert.equal((await api('b', 'partner_unlink')).status, 200);
  assert.equal((await get('a')).partner, null);
});

test('asking back is a yes', async () => {
  await reset(); await ask('a', 'b'); await ask('b', 'a');
  assert.equal((await get('a')).partner.name, 'Name b');
  await reset(); await Promise.all([ask('a', 'b'), ask('b', 'a')]);
  assert.equal((await t.sql('select 1 from tab.partner_links')).length, 1);
});

test('a third person cannot link to someone already linked', async () => {
  await reset(); await ask('c', 'a'); await ask('a', 'b'); await ask('b', 'a');
  assert.deepEqual((await get('a')).incoming, [], 'other requests are cleared once linked');
  assert.deepEqual((await ask('c', 'a')).data, { ok: true }, 'and the answer gives nothing away');
  assert.equal((await t.sql('select 1 from tab.partner_links where requester_phone = $1', [P.c])).length, 0);
  assert.equal((await ask('a', 'c')).error.code, 'already_linked');
  // Even a request that was already waiting cannot be accepted.
  const [r] = await t.sql(`insert into tab.partner_links (requester_phone, partner_phone) values ($1, $2) returning id`, [P.a, P.c]);
  assert.equal((await api('c', 'partner_answer', { id: r.id, accept: true })).error.code, 'already_linked');
});

test('accepting two people at once links at most one', async () => {
  for (let i = 0; i < 5; i++) {
    await reset(); await ask('b', 'a'); await ask('a', 'c');
    const inA = (await get('a')).incoming[0].id, inC = (await get('c')).incoming[0].id;
    await Promise.all([api('a', 'partner_answer', { id: inA, accept: true }), api('c', 'partner_answer', { id: inC, accept: true })]);
    assert.ok((await t.sql(`select 1 from tab.partner_links where status = 'accepted'`)).length <= 1);
  }
});

test('limits and quiet answers', async () => {
  await reset();
  assert.deepEqual((await api('a', 'partner_request', { phone: '5550199999' })).data, { ok: true }, 'no account: same answer');
  assert.equal((await ask('a', 'a')).status, 400);
  assert.equal((await api('a', 'partner_request', { phone: '12' })).status, 400);
  for (const k of ['b', 'c', 'd']) await ask('a', k);
  assert.equal((await ask('a', 'e')).error.code, 'too_many_requests');
  const out = (await get('a')).outgoing;
  assert.equal(out.length, 3);
  assert.equal((await api('a', 'partner_answer', { id: out[0].id, accept: false })).status, 200, 'the asker can cancel');
  assert.equal((await ask('a', 'e')).status, 200);
});

test('no partner op ever returned a whole phone number', () => {
  assert.ok(seen.length > 40);
  for (const s of seen) assert.doesNotMatch(s, /555010\d{4}|\(555\)/);
});
