// End-to-end API test against a running dev server and the REAL database, using clearly fake
// data (names "ZZ ...", phones 555010xxxx). Cleans up after itself.
//   node scripts/dev-server.mjs 3100   (other terminal)
//   node scripts/smoke-test.mjs http://localhost:3100
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createClient } from '@supabase/supabase-js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
for (const line of fs.readFileSync(path.join(root, '.env.local'), 'utf8').split(/\r?\n/)) {
  const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim()); if (m && !(m[1] in process.env)) process.env[m[1]] = m[2];
}
const BASE = process.argv[2] || 'http://localhost:3100';
const SB_URL = process.env.TAB_SUPABASE_URL;
const ANON = fs.readFileSync(path.join(root, 'js/config.js'), 'utf8').match(/SUPABASE_ANON_KEY\s*=\s*'([^']+)'/)[1];
const svc = createClient(SB_URL, process.env.TAB_SUPABASE_SERVICE_KEY, { db: { schema: 'tab' }, auth: { persistSession: false } });
const anon = createClient(SB_URL, ANON, { auth: { persistSession: false } });

let pass = 0, fail = 0;
const check = (name, cond, extra = '') => { if (cond) { pass++; console.log('  ok  ', name); } else { fail++; console.log('  FAIL', name, extra); } };

async function api(token, op, args = {}, headers = {}) {
  const r = await fetch(BASE + '/api/tab', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: 'Bearer ' + token } : {}), ...headers },
    body: JSON.stringify({ op, ...args }),
  });
  const j = await r.json().catch(() => ({}));
  return { status: r.status, data: j.data, error: j.error };
}

const PH = { a: '5550100001', b: '5550100002', c: '5550100003', d: '5550100004' };
const created = { bills: [], groups: [] };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==', 'base64');

async function cleanup() {
  for (const g of created.groups) { const l = await svc.storage.from('receipts').list('expenses/' + g); if (l.data?.length) await svc.storage.from('receipts').remove(l.data.map(o => 'expenses/' + g + '/' + o.name)); await svc.from('activity').delete().eq('group_id', g); await svc.from('groups').delete().eq('id', g); }
  for (const b of created.bills) { await svc.from('activity').delete().eq('bill_id', b); await svc.from('bills').delete().eq('id', b); }
  await svc.from('guests').delete().in('phone', Object.values(PH));
  await svc.from('users').delete().in('phone', Object.values(PH));
  const { data } = await svc.storage.from('receipts').list(created.bills[0] || 'none');
  for (const b of created.bills) { const l = await svc.storage.from('receipts').list(b); if (l.data?.length) await svc.storage.from('receipts').remove(l.data.map(o => `${b}/${o.name}`)); }
}

try {
  console.log('auth gate');
  let r = await api(null, 'bill_load', { id: crypto.randomUUID() });
  check('no token -> 401', r.status === 401, JSON.stringify(r));
  r = await api('v1.bogus.bogus', 'bill_load', { id: crypto.randomUUID() });
  check('forged token -> 401', r.status === 401);
  r = await api(null, 'nope');
  check('unknown op -> 400', r.status === 400);

  console.log('sessions');
  const tok = {};
  for (const [k, p] of Object.entries(PH)) {
    r = await api(null, 'session_login', { name: 'ZZ ' + k.toUpperCase(), phone: p, fingerprint: 'zz-fp-' + k });
    check(`login ${k}`, r.status === 200 && r.data.token, JSON.stringify(r));
    tok[k] = r.data?.token;
  }

  console.log('bill create + owner rules');
  const billId = crypto.randomUUID(); created.bills.push(billId);
  r = await api(tok.a, 'bill_save', {
    id: billId, edit: false, name: 'ZZ Test Dinner', currency: 'USD', tip_percentage: 20, tip_split_type: 'proportional',
    subtotal: 40, tax_amount: 3, tax_items: [{ label: 'Tax', amount: 3 }], tax_included: false, discount_amount: 0, grand_total: 51,
    owner_name: 'ZZ A', fingerprint: 'zz-fp-a',
    items: [{ name: 'Burger', price: 15, quantity: 2 }, { name: 'Salad', price: 10, quantity: 1 }],
  });
  check('bill_save create', r.status === 200, JSON.stringify(r));
  r = await api(tok.b, 'bill_save', { id: billId, edit: true, name: 'hijack', items: [{ name: 'x', price: 1, quantity: 1 }] });
  check('non-owner cannot edit bill', r.status === 403, JSON.stringify(r));
  r = await api(tok.b, 'bill_save', { id: billId, edit: false, name: 'hijack', owner_name: 'B', items: [{ name: 'x', price: 1, quantity: 1 }] });
  check('cannot re-create existing id', r.status === 409, JSON.stringify(r));

  r = await api(null, 'bill_peek', { id: billId });
  check('bill_peek public: name + guest names, no phones', r.status === 200 && r.data.bill.name === 'ZZ Test Dinner' && !JSON.stringify(r.data).includes(PH.a), JSON.stringify(r));

  r = await api(tok.b, 'bill_load', { id: billId });
  check('guest-to-be can load via link', r.status === 200 && r.data.items.length === 2, JSON.stringify(r));
  check('guests carry no device fingerprint', !JSON.stringify(r.data.guests).includes('device_fingerprint'));
  const items = r.data.items; const burger = items.find(i => i.name === 'Burger'); const salad = items.find(i => i.name === 'Salad');

  r = await api(tok.b, 'bill_join', { id: billId, name: 'ZZ B', fingerprint: 'zz-fp-b' });
  check('bill_join creates guest', r.status === 200 && r.data.created === true, JSON.stringify(r));
  r = await api(tok.b, 'bill_join', { id: billId, name: 'ZZ B', fingerprint: 'zz-fp-b' });
  check('bill_join idempotent', r.status === 200 && r.data.created === false);

  console.log('claims');
  r = await api(tok.b, 'claim_add', { bill_id: billId, item_id: burger.id, unit_index: 0, guest_phone: PH.b });
  check('guest claims own unit', r.status === 200, JSON.stringify(r));
  const myClaim = r.data;
  r = await api(tok.b, 'claim_add', { bill_id: billId, item_id: burger.id, unit_index: 0, guest_phone: PH.b });
  check('double claim is idempotent', r.status === 200 && r.data.id === myClaim.id);
  r = await api(tok.b, 'claim_add', { bill_id: billId, item_id: burger.id, unit_index: 1, guest_phone: PH.a });
  check('guest cannot claim for someone else', r.status === 403, JSON.stringify(r));
  r = await api(tok.a, 'claim_add', { bill_id: billId, item_id: burger.id, unit_index: 1, guest_phone: PH.b });
  check('owner can claim for a guest (kiosk)', r.status === 200, JSON.stringify(r));
  r = await api(tok.c, 'claim_add', { bill_id: billId, item_id: salad.id, unit_index: 0, guest_phone: PH.c });
  check('non-guest cannot claim', r.status === 400, JSON.stringify(r));
  r = await api(tok.b, 'claim_add', { bill_id: billId, item_id: salad.id, unit_index: 5, guest_phone: PH.b });
  check('bad unit index rejected', r.status === 400);
  r = await api(tok.c, 'claim_remove', { claim_id: myClaim.id });
  check("stranger cannot remove someone's claim", r.status === 403, JSON.stringify(r));

  console.log('guest + item rules');
  const g = (await api(tok.a, 'bill_load', { id: billId, parts: ['guests'] })).data.guests;
  const gB = g.find(x => x.phone === PH.b), gA = g.find(x => x.phone === PH.a);
  r = await api(tok.b, 'guest_update', { guest_id: gB.id, patch: { has_confirmed: true } });
  check('guest confirms self', r.status === 200);
  r = await api(tok.b, 'guest_update', { guest_id: gB.id, patch: { has_paid: true } });
  check('guest cannot mark paid', r.status === 403);
  r = await api(tok.b, 'guest_update', { guest_id: gA.id, patch: { has_confirmed: true } });
  check("guest cannot confirm someone else's", r.status === 403);
  r = await api(tok.b, 'guest_update', { guest_id: gB.id, patch: { phone: PH.a } });
  check('cannot change guest phone', r.status === 400);
  r = await api(tok.b, 'guest_update', { guest_id: gB.id, patch: { is_admin: true } });
  check('unknown patch key rejected', r.status === 400);
  r = await api(tok.a, 'guest_update', { guest_id: gB.id, patch: { has_paid: true } });
  check('owner marks paid', r.status === 200);
  r = await api(tok.b, 'guest_remove', { guest_id: gA.id });
  check('guest cannot remove owner/guests', r.status === 403);
  r = await api(tok.b, 'item_edit', { item_id: burger.id, field: 'name', value: 'Hacked' });
  check('guest cannot rename item', r.status === 403);
  r = await api(tok.b, 'item_edit', { item_id: burger.id, field: 'note', value: 'no onions' });
  check('claimant can add note', r.status === 200);
  r = await api(tok.b, 'item_edit', { item_id: salad.id, field: 'note', value: 'x' });
  check('non-claimant cannot add note', r.status === 403);
  r = await api(tok.a, 'guests_add', { id: billId, guests: [{ name: 'ZZ C', phone: PH.c }, { name: 'ZZ Kiosk' }] });
  check('owner adds guests (+ phoneless kiosk)', r.status === 200 && r.data.length === 2 && r.data.some(x => x.phone.startsWith('@')), JSON.stringify(r));
  r = await api(tok.b, 'guests_add', { id: billId, guests: [{ name: 'ZZ Evil', phone: PH.d }] });
  check('guest cannot add guests', r.status === 403);
  r = await api(tok.b, 'bill_payers', { id: billId, payers: [{ phone: PH.b, amount: 1 }] });
  check('guest cannot set payers', r.status === 403);
  r = await api(tok.a, 'bill_payers', { id: billId, payers: [{ phone: PH.a, amount: 51 }] });
  check('owner sets payers', r.status === 200);
  r = await api(tok.b, 'bill_profiles', { id: billId, phones: [PH.a, PH.d, PH.c] });
  check('profiles only for people on the bill', r.status === 200 && r.data[PH.a] && !r.data[PH.d], JSON.stringify(r));

  console.log('zero-login picker + kiosk placeholder');
  const peek = await api(null, 'bill_peek', { id: billId });
  const bobGuest = peek.data.guests.find(x => x.name === 'ZZ B');
  r = await api(null, 'session_pick', { bill_id: billId, guest_id: bobGuest.id });
  check('session_pick returns that guest session', r.status === 200 && r.data.user.phone === PH.b && r.data.token, JSON.stringify(r));
  const pickTok = r.data?.token;
  r = await api(pickTok, 'claim_add', { bill_id: billId, item_id: salad.id, unit_index: 0, guest_phone: PH.b });
  check('picked session can claim as that guest', r.status === 200, JSON.stringify(r));
  r = await api(pickTok, 'claim_remove', { claim_id: r.data.id });
  check('...and unclaim', r.status === 200);
  r = await api(null, 'session_pick', { bill_id: crypto.randomUUID(), guest_id: bobGuest.id });
  check('session_pick needs the guest to be on THAT bill', r.status === 404, JSON.stringify(r));
  const ph = '@guest_' + crypto.randomBytes(4).toString('hex');
  r = await api(null, 'session_resume', { phone: ph, name: 'ZZ Walkup' });
  check('placeholder session mints', r.status === 200 && r.data.token);
  const phTok = r.data?.token;
  r = await api(null, 'session_resume', { phone: '@evil_abcd1234' });
  check('arbitrary @ identity refused', r.status === 400);
  r = await api(phTok, 'bill_join', { id: billId, name: 'ZZ Walkup' });
  check('placeholder joins bill', r.status === 200 && r.data.created === true, JSON.stringify(r));
  r = await api(phTok, 'claim_add', { bill_id: billId, item_id: salad.id, unit_index: 0, guest_phone: ph });
  check('placeholder claims', r.status === 200, JSON.stringify(r));
  for (const op of ['bills_mine', 'groups_mine', 'users_search']) {
    r = await api(phTok, op, { q: 'ZZ' });
    check(`placeholder cannot ${op}`, r.status === 403 && r.error.code === 'needs_account', JSON.stringify(r));
  }
  r = await api(phTok, 'bill_save', { id: crypto.randomUUID(), name: 'x', owner_name: 'x', items: [{ name: 'x', price: 1, quantity: 1 }] });
  check('placeholder cannot create bills', r.status === 403);
  await svc.from('claims').delete().eq('guest_phone', ph);
  await svc.from('guests').delete().eq('phone', ph);
  r = await fetch(BASE + '/api/parse-receipt', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' }, body: JSON.stringify({ image: 'x' }) });
  check('OCR endpoint refuses without a session', r.status === 401, String(r.status));
  r = await fetch(BASE + '/api/parse-expense', { method: 'POST', headers: { 'Content-Type': 'application/json', Origin: 'http://localhost:3000' }, body: JSON.stringify({ text: 'x' }) });
  check('expense-parse endpoint refuses without a session', r.status === 401, String(r.status));

  console.log('close / reopen');
  r = await api(tok.b, 'bill_status', { id: billId, status: 'closed' });
  check('guest cannot close', r.status === 403);
  r = await api(tok.a, 'bill_status', { id: billId, status: 'closed' });
  check('owner closes', r.status === 200);
  r = await api(tok.b, 'claim_remove', { claim_id: myClaim.id });
  check('claims locked when closed', r.status === 409, JSON.stringify(r));
  r = await api(tok.a, 'bill_status', { id: billId, status: 'active' });
  check('owner reopens', r.status === 200);
  r = await api(tok.b, 'claim_remove', { claim_id: myClaim.id });
  check('guest unclaims own', r.status === 200);

  console.log('activity');
  r = await api(tok.b, 'activity_add', { bill_id: billId, verb: 'claimed', detail: { item: 'Burger' }, actor_name: 'ZZ B' });
  check('guest logs activity', r.status === 200);
  r = await api(tok.d, 'activity_list', { bill_id: billId });
  check('stranger cannot read activity', r.status === 403);
  r = await api(tok.b, 'activity_list', { bill_id: billId });
  check('guest reads activity', r.status === 200 && r.data.length >= 1);

  console.log('dashboard + search');
  r = await api(tok.b, 'bills_mine');
  check('bills_mine shows joined bill with data', r.status === 200 && r.data.some(b => b.id === billId && b.items.length === 2 && b.guests.length >= 2), JSON.stringify(r).slice(0, 300));
  r = await api(tok.d, 'bills_mine');
  check('stranger sees none of it', r.status === 200 && !r.data.some(b => b.id === billId));
  r = await api(tok.b, 'users_search', { q: 'ZZ' });
  check('name search finds bill-mates only', r.status === 200 && r.data.some(u => u.phone === PH.a) && !r.data.some(u => u.phone === PH.d), JSON.stringify(r));
  r = await api(tok.d, 'users_search', { q: 'ZZ' });
  check('name search is empty for a stranger', r.status === 200 && r.data.length === 0, JSON.stringify(r));
  r = await api(tok.d, 'users_search', { phone: PH.a });
  check('exact phone lookup works', r.status === 200 && r.data[0]?.name === 'ZZ A');

  console.log('admin');
  r = await api(tok.a, 'admin_overview');
  check('non-admin blocked', r.status === 403 || r.status === 503, JSON.stringify(r));
  r = await api(tok.a, 'admin_user_save', { phone: PH.a, name: 'ZZ A', is_admin: true }, { 'x-tab-admin': process.env.TAB_ADMIN_KEY });
  check('non-admin cannot self-promote even with the key', r.status === 403, JSON.stringify(r));
  r = await api(tok.a, 'profile_save', { name: 'ZZ A', is_admin: true, payment_methods: [{ type: 'venmo', handle: '@zz-a' }] });
  check('profile_save ok', r.status === 200);
  const u = (await svc.from('users').select('is_admin, venmo_handle').eq('phone', PH.a).single()).data;
  check('profile_save cannot set is_admin', u.is_admin === false && u.venmo_handle === 'zz-a', JSON.stringify(u));
  // read-only check of the real admin path (no writes): resume as an existing admin
  const adminRow = (await svc.from('users').select('phone').eq('is_admin', true).limit(1)).data?.[0];
  const rr = await api(null, 'session_resume', { phone: adminRow.phone });
  r = await api(rr.data.token, 'admin_overview');
  check('real admin without key is refused', r.status === 403 && r.error.code === 'admin_key_required', JSON.stringify(r.error));
  r = await api(rr.data.token, 'admin_overview', {}, { 'x-tab-admin': 'wrong' });
  check('real admin with wrong key is refused', r.status === 403);
  r = await api(rr.data.token, 'admin_overview', {}, { 'x-tab-admin': process.env.TAB_ADMIN_KEY });
  check('real admin with key can list', r.status === 200 && r.data.users.length > 0);

  console.log('receipts');
  r = await api(tok.b, 'receipt_upload', { kind: 'bill', id: billId, index: 0 });
  check('guest cannot get upload url for owner bill', r.status === 403, JSON.stringify(r));
  r = await api(tok.a, 'receipt_upload', { kind: 'bill', id: billId, index: 0 });
  check('owner gets signed upload', r.status === 200 && r.data.token, JSON.stringify(r));
  const up = await anon.storage.from('receipts').uploadToSignedUrl(r.data.path, r.data.token, new Blob([png], { type: 'image/jpeg' }), { contentType: 'image/jpeg' });
  check('browser can upload with the signed token (anon key)', !up.error, JSON.stringify(up.error));
  r = await api(tok.a, 'bill_save', {
    id: billId, edit: true, name: 'ZZ Test Dinner', currency: 'USD', tip_percentage: 20, subtotal: 40, grand_total: 51, receipt_urls: [r.data.path, `${crypto.randomUUID()}/0.jpg`, 'https://evil.example/x.jpg'],
    items: [{ id: burger.id, name: 'Burger', price: 15, quantity: 2 }, { id: salad.id, name: 'Salad', price: 10, quantity: 1 }, { name: 'Fries', price: 5, quantity: 1 }],
  });
  check('bill edit saves (items kept + new)', r.status === 200, JSON.stringify(r));
  r = await api(tok.b, 'bill_load', { id: billId });
  check('only own-prefix receipt paths survive', r.data.bill.receipt_urls.length === 1, JSON.stringify(r.data.bill.receipt_urls));
  check('claims survived edit', r.data.claims.length >= 1 && r.data.items.length === 3);
  const img = await fetch(r.data.bill.receipt_urls[0]);
  check('signed receipt URL serves the file', img.status === 200, String(img.status));
  const unsigned = await fetch(`${SB_URL}/storage/v1/object/public/receipts/${billId}/0.jpg`);
  check('(info) public URL status', true, String(unsigned.status));

  console.log('realtime broadcast');
  const got = new Promise(res => {
    const ch = anon.channel('bill-' + billId);
    const t = setTimeout(() => res(null), 8000);
    ch.on('broadcast', { event: 'changed' }, p => { clearTimeout(t); res(p); }).subscribe(async s => {
      if (s === 'SUBSCRIBED') await api(tok.b, 'claim_add', { bill_id: billId, item_id: salad.id, unit_index: 0, guest_phone: PH.b });
    });
  });
  const ev = await got;
  check('broadcast ping received by anon subscriber', !!ev && ev.payload?.t?.includes('claims'), JSON.stringify(ev));
  await anon.removeAllChannels();

  console.log('groups');
  r = await api(tok.a, 'group_create', { name: 'ZZ Test Trip', display_name: 'ZZ A' });
  check('group_create', r.status === 200 && r.data.invite_token, JSON.stringify(r).slice(0, 200));
  const grp = r.data; created.groups.push(grp.id);
  r = await api(tok.b, 'group_join', { id: grp.id, token: 'wrong', display_name: 'ZZ B' });
  check('wrong invite token refused', r.status === 403);
  r = await api(tok.b, 'group_join', { id: grp.id, token: grp.invite_token, display_name: 'ZZ B' });
  check('join with token', r.status === 200);
  r = await api(tok.c, 'group_get', { id: grp.id });
  check('non-member gets stub (no token/name)', r.status === 200 && r.data.is_member === false && !r.data.group.invite_token && r.data.group.name === 'Private group', JSON.stringify(r));
  r = await api(tok.c, 'group_members', { id: grp.id });
  check('non-member sees no members', r.status === 200 && r.data.members.length === 0);
  r = await api(tok.c, 'group_expenses', { id: grp.id });
  check('non-member cannot read expenses', r.status === 403);
  r = await api(tok.c, 'expense_save', { group_id: grp.id, expense: { description: 'x', amount: 1, paid_by: PH.c }, splits: [] });
  check('non-member cannot add expense', r.status === 403);
  r = await api(tok.b, 'expense_save', { group_id: grp.id, expense: { description: 'ZZ Taxi', amount: 30, currency: 'USD', paid_by: PH.b, split_method: 'equal', expense_date: '2026-10-21', category: 'transport' }, splits: [{ phone: PH.a, amount: 15 }, { phone: PH.b, amount: 15 }] });
  check('member adds expense', r.status === 200, JSON.stringify(r));
  const exp = r.data;
  r = await api(tok.b, 'group_expenses', { id: grp.id });
  check('expense + splits read back', r.status === 200 && r.data[0].splits.length === 2);
  r = await api(tok.b, 'expense_save', { group_id: grp.id, expense_id: exp.id, expense: { description: 'ZZ Taxi 2', amount: 40, paid_by: PH.b }, splits: [{ phone: PH.a, amount: 20 }, { phone: PH.b, amount: 20 }] });
  check('member edits expense', r.status === 200, JSON.stringify(r));
  r = await api(tok.b, 'settlement_add', { group_id: grp.id, settlement: { paid_by: PH.a, paid_to: PH.b, amount: 20, method: 'venmo' } });
  check('member records settlement', r.status === 200);
  r = await api(tok.a, 'bill_group', { id: billId, group_id: grp.id, participants: [PH.a, PH.b] });
  check('owner links bill into group', r.status === 200, JSON.stringify(r));
  r = await api(tok.b, 'group_bills', { id: grp.id });
  check('group_bills returns linked bill raw rows', r.status === 200 && r.data.bills.length === 1 && r.data.claims.length >= 1, JSON.stringify(r).slice(0, 200));
  r = await api(null, 'group_recap', { id: grp.id });
  const recapText = JSON.stringify(r.data);
  check('recap is public and masks every phone', r.status === 200 && !recapText.includes(PH.a) && !recapText.includes(PH.b) && !recapText.includes(grp.invite_token) && r.data.expenses.length === 1, recapText.slice(0, 200));
  r = await api(tok.b, 'group_close', { id: grp.id });
  check('non-creator cannot finalize', r.status === 403);
  r = await api(tok.b, 'group_member_remove', { id: grp.id, phone: PH.a });
  check('non-creator cannot remove member', r.status === 403);
  r = await api(tok.a, 'group_member_remove', { id: grp.id, phone: PH.b });
  check('member with activity cannot be removed', r.status === 409, JSON.stringify(r));
  r = await api(tok.b, 'bill_group', { id: billId, group_id: null });
  check('plain group member cannot unlink someone else\'s bill', r.status === 403, JSON.stringify(r));
  r = await api(tok.c, 'bill_load', { id: billId, parts: ['bill'] });
  check('bill link holder outside the group does not learn the group id', r.status === 200 && r.data.bill.group_id === null && r.data.bill.group_participants.length === 0, JSON.stringify(r.data?.bill?.group_id));
  r = await api(tok.b, 'bill_load', { id: billId, parts: ['bill'] });
  check('group member does see the group id', r.data.bill.group_id === grp.id);
  r = await api(tok.a, 'bill_payers', { id: billId, payers: [{ phone: 'a","b', amount: 1 }] });
  check('payer phone is validated', r.status === 400, JSON.stringify(r));
  // expense receipts must line up with their own expense (first one has none)
  const slot = (await api(tok.a, 'receipt_upload', { kind: 'expense', id: grp.id })).data;
  await anon.storage.from('receipts').uploadToSignedUrl(slot.path, slot.token, new Blob([png], { type: 'image/jpeg' }), { contentType: 'image/jpeg' });
  r = await api(tok.a, 'expense_save', { group_id: grp.id, expense: { description: 'ZZ Hotel', amount: 100, paid_by: PH.a, expense_date: '2026-10-22', receipt_url: slot.path }, splits: [{ phone: PH.a, amount: 50 }, { phone: PH.b, amount: 50 }] });
  check('expense with receipt saves', r.status === 200, JSON.stringify(r));
  r = await api(tok.a, 'expense_save', { group_id: grp.id, expense: { description: 'ZZ Bad', amount: 5, paid_by: PH.a }, splits: 'nope' });
  check('bad splits rejected before anything is written', r.status === 400);
  r = await api(tok.b, 'group_expenses', { id: grp.id });
  const hotel = r.data.find(e => e.description === 'ZZ Hotel'), taxi = r.data.find(e => e.description === 'ZZ Taxi 2');
  check('receipt belongs to the right expense', !!hotel?.receipt_url && taxi && taxi.receipt_url === null && !r.data.some(e => e.description === 'ZZ Bad'), JSON.stringify(r.data.map(e => [e.description, !!e.receipt_url])));
  r = await api(tok.b, 'expense_save', { group_id: grp.id, expense_id: hotel.id, expense: { description: 'ZZ Hotel', amount: 1, paid_by: PH.a }, splits: [{ phone: PH.a, amount: 1 }] });
  check('non-payer member cannot edit someone else\'s expense', r.status === 403, JSON.stringify(r));
  r = await api(tok.b, 'expense_delete', { expense_id: hotel.id });
  check('non-payer member cannot delete it', r.status === 403);
  r = await api(tok.a, 'group_close', { id: grp.id });
  check('creator finalizes group', r.status === 200);
  r = await api(tok.b, 'expense_save', { group_id: grp.id, expense: { description: 'ZZ Late', amount: 1, paid_by: PH.b }, splits: [{ phone: PH.b, amount: 1 }] });
  check('finalized group refuses new expenses', r.status === 409 && r.error.code === 'group_closed', JSON.stringify(r));
  r = await api(tok.b, 'settlement_add', { group_id: grp.id, settlement: { paid_by: PH.b, paid_to: PH.a, amount: 5, method: 'cash' } });
  check('...but settling up still works', r.status === 200, JSON.stringify(r));
  r = await api(tok.b, 'group_member_add', { id: grp.id, phone: PH.d, name: 'ZZ D' });
  check('finalized group refuses new members', r.status === 409);
  r = await api(tok.a, 'group_close', { id: grp.id, reopen: true });
  check('creator reopens group', r.status === 200);
  r = await api(tok.a, 'bill_group', { id: billId, group_id: null });
  check('bill owner unlinks', r.status === 200);
  r = await api(tok.b, 'group_delete', { id: grp.id });
  check('non-creator cannot delete group', r.status === 403);
  r = await api(tok.a, 'group_delete', { id: grp.id });
  check('creator deletes group', r.status === 200);
  created.groups = [];

  console.log('delete');
  r = await api(tok.b, 'bill_delete', { id: billId });
  check('guest cannot delete bill', r.status === 403);
  r = await api(tok.a, 'bill_delete', { id: billId });
  check('owner deletes bill', r.status === 200);
} catch (e) {
  fail++; console.log('EXCEPTION', e);
} finally {
  await cleanup();
  const left = await svc.from('users').select('phone').in('phone', Object.values(PH));
  console.log(`cleanup: ${left.data?.length || 0} test users left`);
  console.log(`\n${pass} passed, ${fail} failed`);
  process.exit(fail ? 1 : 0);
}
